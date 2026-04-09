#!/usr/bin/env node
/**
 * CLI entry-point & interactive REPL for the coding assistant.
 *
 * Parses CLI arguments, creates the LangGraph agent, and runs a
 * read-eval-print loop that feeds user input into the graph and
 * displays the model's responses.
 */

import * as readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { HumanMessage, AIMessage } from "@langchain/core/messages";
import type { BaseMessage } from "@langchain/core/messages";
import { createAgentGraph } from "./graph.js";
import type { GraphConfig } from "./graph.js";
import { SessionStore } from "./session.js";
import { compressMessages } from "./context.js";

// ── CLI argument parsing ──────────────────────────────────────────────

interface CLIOptions {
  cwd: string;
  model: string;
  host: string;
  timeout: number;
  resume: string | undefined;
  approval: string;
  maxSteps: number;
  maxTokens: number;
  temperature: number;
}

function parseArgs(): CLIOptions {
  const args = process.argv.slice(2);
  const opts: Record<string, string> = {};

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--help" || args[i] === "-h") {
      console.log(`Usage: coding-assistant [options]

Options:
  --cwd <dir>          Workspace directory (default: .)
  --model <name>       Ollama model name (default: qwen3.5:4b)
  --host <url>         Ollama server URL (default: http://127.0.0.1:11434)
  --timeout <secs>     Request timeout in seconds (default: 300)
  --resume [id]        Resume session by ID or latest
  --approval <mode>    Tool approval mode: ask, auto, never (default: ask)
  --max-steps <n>      Max tool turns per request (default: 8)
  --max-tokens <n>     Max model output tokens (default: 512)
  --temperature <n>    Sampling temperature (default: 0.2)
  --help               Show this help message`);
      process.exit(0);
    }
    if (args[i].startsWith("--")) {
      const key = args[i].slice(2);
      const value =
        args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : "true";
      opts[key] = value;
      if (value !== "true") i++;
    }
  }

  return {
    cwd: opts["cwd"] ?? ".",
    model: opts["model"] ?? "qwen3.5:4b",
    host: opts["host"] ?? "http://127.0.0.1:11434",
    timeout: parseInt(opts["timeout"] ?? "300", 10),
    resume: opts["resume"],
    approval: opts["approval"] ?? "ask",
    maxSteps: parseInt(opts["max-steps"] ?? "8", 10),
    maxTokens: parseInt(opts["max-tokens"] ?? "512", 10),
    temperature: parseFloat(opts["temperature"] ?? "0.2"),
  };
}

// ── Main REPL ─────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs();
  const rl = readline.createInterface({ input: stdin, output: stdout });

  // Approval callback shared by all tools
  const askApproval = async (
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<boolean> => {
    if (opts.approval === "auto") return true;
    if (opts.approval === "never") return false;
    const answer = await rl.question(
      `\n[approval required] ${toolName}(${JSON.stringify(args, null, 2)})\nAllow? [y/N] `,
    );
    return ["y", "yes"].includes(answer.trim().toLowerCase());
  };

  // Session management (Component 5)
  const store = new SessionStore(opts.cwd);
  let sessionId: string;
  let memoryNotes: string[] = [];
  let messageHistory: Array<{ role: string; content: string }> = [];

  if (opts.resume) {
    const sid = opts.resume === "true" ? store.latest() : opts.resume;
    if (sid) {
      const data = store.load(sid);
      sessionId = data.id;
      memoryNotes = data.memoryNotes ?? [];
      messageHistory = data.history ?? [];
      console.log(
        `Resumed session ${sessionId} (${messageHistory.length} history entries)`,
      );
    } else {
      console.log("No sessions found to resume.");
      sessionId = SessionStore.newId();
    }
  } else {
    sessionId = SessionStore.newId();
  }

  // Build the LangGraph agent
  const graphConfig: GraphConfig = {
    model: opts.model,
    host: opts.host,
    workspaceRoot: opts.cwd,
    memoryNotes,
    approvalMode: opts.approval,
    maxSteps: opts.maxSteps,
    maxTokens: opts.maxTokens,
    temperature: opts.temperature,
    askApproval,
  };

  const { graph } = createAgentGraph(graphConfig);

  console.log(
    `Coding Assistant (model=${opts.model}, session=${sessionId})`,
  );
  console.log("Type /help for commands.\n");

  // REPL loop
  while (true) {
    let userInput: string;
    try {
      userInput = await rl.question("you> ");
    } catch {
      break;
    }

    userInput = userInput.trim();
    if (!userInput) continue;

    // Slash commands
    if (userInput.startsWith("/")) {
      const cmd = userInput.toLowerCase().split(/\s+/)[0];
      if (cmd === "/exit" || cmd === "/quit") break;
      if (cmd === "/help") {
        console.log("  /help    — show this help");
        console.log("  /memory  — show distilled memory");
        console.log("  /session — show session info");
        console.log("  /reset   — clear history and memory");
        console.log("  /exit    — exit");
        continue;
      }
      if (cmd === "/memory") {
        const mem = SessionStore.memoryText(memoryNotes);
        console.log(mem || "(no memory notes)");
        continue;
      }
      if (cmd === "/session") {
        console.log(`Session: ${sessionId}`);
        continue;
      }
      if (cmd === "/reset") {
        memoryNotes.length = 0;
        messageHistory = [];
        console.log("History and memory cleared.");
        continue;
      }
      console.log(`Unknown command: ${cmd}`);
      continue;
    }

    // Rebuild messages from persisted history + new input
    let messages: BaseMessage[] = messageHistory.map((m) =>
      m.role === "user"
        ? new HumanMessage(m.content)
        : new AIMessage(m.content),
    );
    messages = compressMessages(messages);
    messages.push(new HumanMessage(userInput));

    // Invoke the LangGraph agent
    try {
      const result = await graph.invoke(
        { messages },
        { recursionLimit: opts.maxSteps * 2 + 1 },
      );

      const resultMessages: BaseMessage[] = result.messages;
      const lastAiMsg = [...resultMessages]
        .reverse()
        .find((m) => m instanceof AIMessage);

      if (lastAiMsg) {
        const content =
          typeof lastAiMsg.content === "string"
            ? lastAiMsg.content
            : JSON.stringify(lastAiMsg.content);
        console.log(`\nassistant> ${content}\n`);
        messageHistory.push({ role: "user", content: userInput });
        messageHistory.push({ role: "assistant", content });
      } else {
        console.log("\nassistant> (no response)\n");
      }
    } catch (e: unknown) {
      const err = e as Error;
      if (err.message?.includes("recursion")) {
        console.log(
          "\nassistant> (max steps reached — no final answer from model)\n",
        );
        messageHistory.push({ role: "user", content: userInput });
      } else {
        console.error(`\nError: ${err.message}\n`);
      }
    }

    // Auto-save session
    store.save({
      id: sessionId,
      startedAt: sessionId.split("-").slice(0, 2).join("-"),
      workspaceRoot: opts.cwd,
      history: messageHistory,
      memoryNotes,
      model: opts.model,
    });
  }

  rl.close();
  console.log("Goodbye!");
}

main().catch(console.error);
