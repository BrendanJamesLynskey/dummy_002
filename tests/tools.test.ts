/**
 * Unit tests for core utility functions.
 *
 * Covers: isPathSafe, clip, compressMessages, WorkspaceContext, SessionStore.
 */

import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { HumanMessage, AIMessage } from "@langchain/core/messages";
import { isPathSafe } from "../src/tools.js";
import { clip, compressMessages } from "../src/context.js";
import { WorkspaceContext } from "../src/workspace.js";
import { SessionStore } from "../src/session.js";

// ── isPathSafe ────────────────────────────────────────────────────────

describe("isPathSafe", () => {
  it("allows paths within workspace", () => {
    expect(isPathSafe("src/main.ts", "/workspace")).toBe(true);
  });

  it("allows the workspace root itself", () => {
    expect(isPathSafe(".", "/workspace")).toBe(true);
  });

  it("rejects path traversal with ..", () => {
    expect(isPathSafe("../../etc/passwd", "/workspace")).toBe(false);
  });

  it("rejects absolute paths outside workspace", () => {
    expect(isPathSafe("/etc/passwd", "/workspace")).toBe(false);
  });

  it("allows nested relative paths", () => {
    expect(isPathSafe("src/lib/utils.ts", "/workspace")).toBe(true);
  });
});

// ── clip ──────────────────────────────────────────────────────────────

describe("clip", () => {
  it("returns short text unchanged", () => {
    expect(clip("hello")).toBe("hello");
  });

  it("truncates long text with clipped marker", () => {
    const text = "A".repeat(10_000);
    const result = clip(text, 100);
    expect(result).toContain("[…clipped…]");
    expect(result.length).toBeLessThan(10_000);
  });

  it("preserves text at exact limit", () => {
    const text = "B".repeat(4000);
    expect(clip(text, 4000)).toBe(text);
  });

  it("keeps start and end of clipped text", () => {
    const text = "START" + "x".repeat(10_000) + "END";
    const result = clip(text, 200);
    expect(result.startsWith("START")).toBe(true);
    expect(result.endsWith("END")).toBe(true);
  });
});

// ── compressMessages ──────────────────────────────────────────────────

describe("compressMessages", () => {
  it("returns messages unchanged when under limit", () => {
    const msgs = [new HumanMessage("hi"), new AIMessage("hello")];
    expect(compressMessages(msgs, 20)).toHaveLength(2);
  });

  it("compresses messages when over limit", () => {
    const msgs = Array.from({ length: 30 }, (_, i) =>
      i % 2 === 0 ? new HumanMessage(`msg ${i}`) : new AIMessage(`reply ${i}`),
    );
    const compressed = compressMessages(msgs, 20, 10);
    // Should be 1 summary + 10 recent = 11
    expect(compressed.length).toBe(11);
    expect(compressed[0].content).toContain("Earlier conversation");
  });
});

// ── WorkspaceContext ──────────────────────────────────────────────────

describe("WorkspaceContext", () => {
  it("snapshot returns a string with workspace root", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-test-"));
    try {
      const ctx = new WorkspaceContext(tmpDir);
      const snap = ctx.snapshot();
      expect(typeof snap).toBe("string");
      expect(snap).toContain("Workspace root:");
    } finally {
      fs.rmSync(tmpDir, { recursive: true });
    }
  });

  it("snapshot includes files in the tree", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-test-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "hello.ts"), "console.log('hi')");
      const ctx = new WorkspaceContext(tmpDir);
      const snap = ctx.snapshot();
      expect(snap).toContain("hello.ts");
    } finally {
      fs.rmSync(tmpDir, { recursive: true });
    }
  });
});

// ── SessionStore ──────────────────────────────────────────────────────

describe("SessionStore", () => {
  it("newId matches YYYYMMDD-HHMMSS-hex format", () => {
    const id = SessionStore.newId();
    expect(id).toMatch(/^\d{8}-\d{6}-[a-f0-9]{6}$/);
  });

  it("memoryText formats notes as bullet points", () => {
    expect(SessionStore.memoryText(["note1", "note2"])).toBe(
      "- note1\n- note2",
    );
  });

  it("memoryText returns empty string for no notes", () => {
    expect(SessionStore.memoryText([])).toBe("");
  });

  it("round-trips save and load", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-test-"));
    try {
      const store = new SessionStore(tmpDir);
      const id = SessionStore.newId();
      const data = {
        id,
        startedAt: id.split("-").slice(0, 2).join("-"),
        workspaceRoot: tmpDir,
        history: [{ role: "user", content: "hello" }],
        memoryNotes: ["test note"],
        model: "qwen3.5:4b",
      };
      store.save(data);
      const loaded = store.load(id);
      expect(loaded.id).toBe(id);
      expect(loaded.history).toEqual(data.history);
      expect(loaded.memoryNotes).toEqual(data.memoryNotes);
    } finally {
      fs.rmSync(tmpDir, { recursive: true });
    }
  });

  it("latest returns the most recent session id", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-test-"));
    try {
      const store = new SessionStore(tmpDir);
      const id1 = "20250101-100000-aaaaaa";
      const id2 = "20250102-100000-bbbbbb";
      for (const id of [id1, id2]) {
        store.save({
          id,
          startedAt: id.split("-").slice(0, 2).join("-"),
          workspaceRoot: tmpDir,
          history: [],
          memoryNotes: [],
          model: "test",
        });
      }
      expect(store.latest()).toBe(id2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true });
    }
  });
});
