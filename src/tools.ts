/**
 * Component 3: Structured Tools with Validation & Permissions
 *
 * Seven LangChain tools that the agent can invoke:
 *   list_files, read_file, search, write_file (risky), shell (risky),
 *   note, and delegate.
 *
 * Risky tools go through an approval callback before executing.
 * All file-path tools enforce workspace-root containment.
 */

import { tool } from "@langchain/core/tools";
import { z } from "zod";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { clip } from "./context.js";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  ".coding-assistant",
  "dist",
]);

/** Check that a relative path resolves inside the workspace root. */
export function isPathSafe(filePath: string, workspaceRoot: string): boolean {
  const resolved = path.resolve(workspaceRoot, filePath);
  const wsReal = path.resolve(workspaceRoot);
  return resolved === wsReal || resolved.startsWith(wsReal + path.sep);
}

export interface ToolsConfig {
  workspaceRoot: string;
  memoryNotes: string[];
  askApproval: (
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<boolean>;
  /** Factory that runs a sub-agent graph. Omit to disable delegation. */
  createSubGraph?: (task: string) => Promise<string>;
}

export function createTools(config: ToolsConfig) {
  const root = path.resolve(config.workspaceRoot);

  // ── safe tools ──────────────────────────────────────────────────────

  const listFiles = tool(
    async ({ dirPath }) => {
      if (!isPathSafe(dirPath, root)) return "Error: path escapes workspace";
      const target = path.resolve(root, dirPath);
      try {
        const entries = fs.readdirSync(target).sort();
        return entries.join("\n") || "(empty directory)";
      } catch (e: unknown) {
        return `Error: ${(e as Error).message}`;
      }
    },
    {
      name: "list_files",
      description: "List files in a directory.",
      schema: z.object({
        dirPath: z.string().describe("Relative path to directory"),
      }),
    },
  );

  const readFile = tool(
    async ({ filePath }) => {
      if (!isPathSafe(filePath, root)) return "Error: path escapes workspace";
      const target = path.resolve(root, filePath);
      try {
        return clip(fs.readFileSync(target, "utf-8"));
      } catch (e: unknown) {
        return `Error: ${(e as Error).message}`;
      }
    },
    {
      name: "read_file",
      description: "Read the contents of a file.",
      schema: z.object({
        filePath: z.string().describe("Relative path to file"),
      }),
    },
  );

  const search = tool(
    async ({ pattern, searchPath }) => {
      const base = searchPath ?? ".";
      if (!isPathSafe(base, root)) return "Error: path escapes workspace";
      const searchRoot = path.resolve(root, base);

      let regex: RegExp;
      try {
        regex = new RegExp(pattern, "i");
      } catch (e: unknown) {
        return `Invalid regex: ${(e as Error).message}`;
      }

      const results: string[] = [];

      const walk = (dir: string) => {
        if (results.length >= 200) return;
        let entries: string[];
        try {
          entries = fs.readdirSync(dir);
        } catch {
          return;
        }
        for (const entry of entries) {
          if (results.length >= 200) break;
          const fullPath = path.join(dir, entry);
          let stat: fs.Stats | undefined;
          try {
            stat = fs.statSync(fullPath);
          } catch {
            continue;
          }
          if (stat.isDirectory()) {
            if (!SKIP_DIRS.has(entry)) walk(fullPath);
          } else {
            try {
              const content = fs.readFileSync(fullPath, "utf-8");
              const lines = content.split("\n");
              for (let i = 0; i < lines.length && results.length < 200; i++) {
                if (regex.test(lines[i])) {
                  const rel = path.relative(root, fullPath);
                  results.push(`${rel}:${i + 1}: ${lines[i]}`);
                }
              }
            } catch {
              /* skip binary / unreadable files */
            }
          }
        }
      };

      walk(searchRoot);
      return results.join("\n") || "(no matches)";
    },
    {
      name: "search",
      description: "Grep-like regex search across files.",
      schema: z.object({
        pattern: z.string().describe("Regex pattern to search for"),
        searchPath: z
          .string()
          .optional()
          .describe("Relative path to search in (default: .)"),
      }),
    },
  );

  const note = tool(
    async ({ text }) => {
      config.memoryNotes.push(text);
      return `Noted: ${text}`;
    },
    {
      name: "note",
      description: "Add a note to session memory.",
      schema: z.object({
        text: z.string().describe("Note text to remember"),
      }),
    },
  );

  // ── risky tools (require approval) ──────────────────────────────────

  const writeFile = tool(
    async ({ filePath, content }) => {
      if (!isPathSafe(filePath, root)) return "Error: path escapes workspace";

      const approved = await config.askApproval("write_file", {
        path: filePath,
        content: content.length > 200 ? content.slice(0, 200) + "…" : content,
      });
      if (!approved) return "Tool call denied by user.";

      const target = path.resolve(root, filePath);
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, "utf-8");
        config.memoryNotes.push(`Wrote file: ${filePath}`);
        return `Wrote ${content.length} bytes to ${filePath}`;
      } catch (e: unknown) {
        return `Error: ${(e as Error).message}`;
      }
    },
    {
      name: "write_file",
      description:
        "Write or overwrite a file. [RISKY — requires approval]",
      schema: z.object({
        filePath: z.string().describe("Relative path to file"),
        content: z.string().describe("File content to write"),
      }),
    },
  );

  const shell = tool(
    async ({ command }) => {
      const approved = await config.askApproval("shell", { command });
      if (!approved) return "Tool call denied by user.";

      try {
        const result = execSync(command, {
          cwd: root,
          encoding: "utf-8",
          timeout: 60_000,
          stdio: ["pipe", "pipe", "pipe"],
          maxBuffer: 1024 * 1024,
        });
        config.memoryNotes.push(`Ran command: ${command}`);
        return clip(result.trim() || "(no output)");
      } catch (e: unknown) {
        const err = e as {
          stdout?: string;
          stderr?: string;
          status?: number;
          message: string;
        };
        config.memoryNotes.push(`Ran command: ${command} (failed)`);
        let output = "";
        if (err.stdout) output += err.stdout;
        if (err.stderr) output += "\n[stderr]\n" + err.stderr;
        if (err.status != null) output += `\n[exit code ${err.status}]`;
        return clip(output.trim() || `Error: ${err.message}`);
      }
    },
    {
      name: "shell",
      description:
        "Run a shell command. [RISKY — requires approval]",
      schema: z.object({
        command: z.string().describe("Shell command to execute"),
      }),
    },
  );

  // ── delegation ──────────────────────────────────────────────────────

  const delegate = tool(
    async ({ task }) => {
      if (!config.createSubGraph) return "Error: delegation not available";
      try {
        return await config.createSubGraph(task);
      } catch (e: unknown) {
        return `Delegation error: ${(e as Error).message}`;
      }
    },
    {
      name: "delegate",
      description:
        "Spawn a bounded sub-agent to handle a task (max 4 tool turns).",
      schema: z.object({
        task: z.string().describe("The task to delegate to the sub-agent"),
      }),
    },
  );

  return [listFiles, readFile, search, writeFile, shell, note, delegate];
}
