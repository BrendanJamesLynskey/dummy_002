/**
 * Component 5: Transcripts, Memory & Session Resumption
 *
 * Persists sessions as JSON files so they can be resumed later.
 * Maintains distilled memory notes separate from raw message history.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";

export interface SessionData {
  id: string;
  startedAt: string;
  workspaceRoot: string;
  history: Array<{ role: string; content: string }>;
  memoryNotes: string[];
  model: string;
}

export class SessionStore {
  private baseDir: string;

  constructor(workspaceRoot: string) {
    this.baseDir = path.join(
      workspaceRoot,
      ".coding-assistant",
      "sessions",
    );
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  static newId(): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const rand = crypto.randomBytes(3).toString("hex");
    return `${date}-${time}-${rand}`;
  }

  private filePath(sessionId: string): string {
    return path.join(this.baseDir, `${sessionId}.json`);
  }

  save(data: SessionData): void {
    fs.writeFileSync(
      this.filePath(data.id),
      JSON.stringify(data, null, 2),
      "utf-8",
    );
  }

  load(sessionId: string): SessionData {
    return JSON.parse(
      fs.readFileSync(this.filePath(sessionId), "utf-8"),
    );
  }

  latest(): string | null {
    try {
      const files = fs
        .readdirSync(this.baseDir)
        .filter((f) => f.endsWith(".json"))
        .sort();
      if (files.length === 0) return null;
      return files[files.length - 1].replace(".json", "");
    } catch {
      return null;
    }
  }

  static memoryText(notes: string[]): string {
    if (notes.length === 0) return "";
    return notes.map((n) => `- ${n}`).join("\n");
  }
}
