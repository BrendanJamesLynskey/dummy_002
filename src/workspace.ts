/**
 * Component 1: Live Repo Context
 *
 * Collects workspace metadata (git info, file tree, guide files) for
 * injection into the system prompt so the model has workspace awareness.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  ".coding-assistant",
  "dist",
]);

export class WorkspaceContext {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private runGit(...args: string[]): string {
    try {
      return execSync(`git ${args.join(" ")}`, {
        cwd: this.root,
        encoding: "utf-8",
        timeout: 10_000,
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();
    } catch {
      return "";
    }
  }

  private fileTree(maxDepth = 2): string {
    const lines: string[] = [];

    const walk = (dir: string, prefix: string, depth: number) => {
      if (depth > maxDepth) return;
      let entries: string[];
      try {
        entries = fs.readdirSync(dir).sort();
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path.join(dir, entry);
        let stat: fs.Stats | undefined;
        try {
          stat = fs.statSync(fullPath);
        } catch {
          continue;
        }
        if (stat.isDirectory()) {
          if (!SKIP_DIRS.has(entry)) {
            lines.push(`${prefix}${entry}/`);
            walk(fullPath, prefix + "  ", depth + 1);
          }
        } else {
          lines.push(`${prefix}${entry}`);
        }
      }
    };

    walk(this.root, "", 0);
    return lines.join("\n");
  }

  private readGuide(name: string, maxLines = 200): string | null {
    const filePath = path.join(this.root, name);
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      return content.split("\n").slice(0, maxLines).join("\n");
    } catch {
      return null;
    }
  }

  snapshot(): string {
    const parts: string[] = [];
    parts.push(`Workspace root: ${this.root}`);

    const branch = this.runGit("rev-parse", "--abbrev-ref", "HEAD");
    if (branch) parts.push(`Git branch: ${branch}`);

    const status = this.runGit("status", "--short");
    if (status) parts.push(`Git status:\n${status}`);

    parts.push(`File tree:\n${this.fileTree()}`);

    for (const guide of ["README.md", "AGENTS.md", "CLAUDE.md"]) {
      const content = this.readGuide(guide);
      if (content) parts.push(`--- ${guide} ---\n${content}`);
    }

    return parts.join("\n\n");
  }
}
