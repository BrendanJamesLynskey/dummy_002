/**
 * LangGraph Agent Graph
 *
 * Implements the core agent loop as a LangGraph StateGraph:
 *
 *   ┌─────────┐     tool calls?     ┌───────┐
 *   │callModel├──────── yes ────────►│ tools │
 *   └────▲────┘                      └───┬───┘
 *        │                               │
 *        └───────────────────────────────┘
 *        │
 *        └──── no ────► END
 *
 * Components covered:
 *   2 — Prompt shape (system message built from workspace snapshot + memory)
 *   6 — Delegation (sub-graph with restricted tools and limited steps)
 */

import {
  StateGraph,
  MessagesAnnotation,
  START,
  END,
} from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { ChatOllama } from "@langchain/ollama";
import {
  SystemMessage,
  HumanMessage,
  AIMessage,
} from "@langchain/core/messages";
import type { BaseMessage } from "@langchain/core/messages";
import { createTools } from "./tools.js";
import type { ToolsConfig } from "./tools.js";
import { WorkspaceContext } from "./workspace.js";
import { SessionStore } from "./session.js";

// ── Configuration ─────────────────────────────────────────────────────

export interface GraphConfig {
  model: string;
  host: string;
  workspaceRoot: string;
  memoryNotes: string[];
  approvalMode: string;
  maxSteps: number;
  maxTokens: number;
  temperature: number;
  askApproval: (
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<boolean>;
}

// ── Prompt builder (Component 2) ──────────────────────────────────────

function buildSystemPrompt(
  snapshot: string,
  memoryNotes: string[],
): string {
  let prompt = `You are a coding assistant operating inside a workspace.
You have access to tools for reading, writing, and searching files, running shell commands, and delegating tasks.
Prefer reading files and searching before making changes.
Explain what you are doing before acting.

--- Workspace Context ---
${snapshot}`;

  const mem = SessionStore.memoryText(memoryNotes);
  if (mem) {
    prompt += `\n\n--- Memory Notes ---\n${mem}`;
  }

  return prompt;
}

// ── Graph factory ─────────────────────────────────────────────────────

export function createAgentGraph(config: GraphConfig) {
  const workspace = new WorkspaceContext(config.workspaceRoot);
  const snapshot = workspace.snapshot();

  const llm = new ChatOllama({
    model: config.model,
    baseUrl: config.host,
    temperature: config.temperature,
    numPredict: config.maxTokens,
  });

  // -- Sub-graph runner for the delegate tool (Component 6) -----------

  const createSubGraphRunner = async (task: string): Promise<string> => {
    const subToolsCfg: ToolsConfig = {
      workspaceRoot: config.workspaceRoot,
      memoryNotes: config.memoryNotes,
      askApproval: config.askApproval,
      // No createSubGraph → prevents recursive delegation
    };

    const subTools = createTools(subToolsCfg).filter(
      (t) => t.name !== "delegate",
    );
    const subModel = llm.bindTools(subTools);
    const subToolNode = new ToolNode(subTools);
    const subSystemPrompt = buildSystemPrompt(snapshot, config.memoryNotes);

    async function subCallModel(
      state: typeof MessagesAnnotation.State,
    ) {
      const messages: BaseMessage[] = [
        new SystemMessage(subSystemPrompt),
        ...state.messages,
      ];
      const response = await subModel.invoke(messages);
      return { messages: [response] };
    }

    function subShouldContinue(
      state: typeof MessagesAnnotation.State,
    ): string {
      const last = state.messages[state.messages.length - 1];
      if (
        last instanceof AIMessage &&
        last.tool_calls &&
        last.tool_calls.length > 0
      ) {
        return "tools";
      }
      return END;
    }

    const subGraph = new StateGraph(MessagesAnnotation)
      .addNode("callModel", subCallModel)
      .addNode("tools", subToolNode)
      .addEdge(START, "callModel")
      .addConditionalEdges("callModel", subShouldContinue, {
        tools: "tools",
        [END]: END,
      })
      .addEdge("tools", "callModel")
      .compile();

    const result = await subGraph.invoke(
      { messages: [new HumanMessage(task)] },
      { recursionLimit: 9 }, // ~4 tool turns
    );

    const lastMsg = result.messages[result.messages.length - 1];
    const content = lastMsg.content;
    return typeof content === "string" ? content : JSON.stringify(content);
  };

  // -- Main tools + model binding -------------------------------------

  const toolsCfg: ToolsConfig = {
    workspaceRoot: config.workspaceRoot,
    memoryNotes: config.memoryNotes,
    askApproval: config.askApproval,
    createSubGraph: createSubGraphRunner,
  };

  const tools = createTools(toolsCfg);
  const modelWithTools = llm.bindTools(tools);
  const toolNode = new ToolNode(tools);

  const systemPrompt = buildSystemPrompt(snapshot, config.memoryNotes);

  // -- Graph nodes ----------------------------------------------------

  async function callModel(
    state: typeof MessagesAnnotation.State,
  ) {
    const messages: BaseMessage[] = [
      new SystemMessage(systemPrompt),
      ...state.messages,
    ];
    const response = await modelWithTools.invoke(messages);
    return { messages: [response] };
  }

  function shouldContinue(
    state: typeof MessagesAnnotation.State,
  ): string {
    const last = state.messages[state.messages.length - 1];
    if (
      last instanceof AIMessage &&
      last.tool_calls &&
      last.tool_calls.length > 0
    ) {
      return "tools";
    }
    return END;
  }

  // -- Compile --------------------------------------------------------

  const graph = new StateGraph(MessagesAnnotation)
    .addNode("callModel", callModel)
    .addNode("tools", toolNode)
    .addEdge(START, "callModel")
    .addConditionalEdges("callModel", shouldContinue, {
      tools: "tools",
      [END]: END,
    })
    .addEdge("tools", "callModel")
    .compile();

  return { graph, workspace, snapshot };
}
