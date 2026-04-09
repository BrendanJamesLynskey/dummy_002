/**
 * Component 4: Context Reduction & Output Management
 *
 * Utilities for truncating long outputs and compressing conversation
 * history to stay within context limits.
 */

import type { BaseMessage } from "@langchain/core/messages";
import {
  HumanMessage,
  AIMessage,
  SystemMessage,
} from "@langchain/core/messages";

/**
 * Truncate long text, keeping the first and last portions with a clipped marker.
 */
export function clip(text: string, maxChars = 4000): string {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  return text.slice(0, half) + "\n[…clipped…]\n" + text.slice(-half);
}

/**
 * Compress a message array when it exceeds maxEntries.
 *
 * Keeps the most recent `keep` messages verbatim and summarises older
 * ones into a single SystemMessage bullet list.
 */
export function compressMessages(
  messages: BaseMessage[],
  maxEntries = 20,
  keep = 10,
): BaseMessage[] {
  if (messages.length <= maxEntries) return messages;

  const old = messages.slice(0, -keep);
  const recent = messages.slice(-keep);

  const summaryLines = old.map((m) => {
    const role =
      m instanceof HumanMessage
        ? "user"
        : m instanceof AIMessage
          ? "assistant"
          : "system";
    const text =
      typeof m.content === "string"
        ? m.content.slice(0, 120)
        : JSON.stringify(m.content).slice(0, 120);
    return `- [${role}] ${text}`;
  });

  const summary = new SystemMessage(
    "Earlier conversation (summarised):\n" + summaryLines.join("\n"),
  );
  return [summary, ...recent];
}
