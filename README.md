# Coding Assistant

A minimal coding assistant CLI powered by [LangGraph](https://github.com/langchain-ai/langgraphjs), [Ollama](https://ollama.com/), and TypeScript. Inspired by [Sebastian Raschka's mini-coding-agent](https://github.com/rasbt/mini-coding-agent) and the Python implementation in [dummy_001](https://github.com/BrendanJamesLynskey/dummy_001).

This project is designed for learning and experimentation with agentic coding patterns. It uses LangGraph for the agent loop and Ollama for local model inference.

## Requirements

- **Node.js 18+**
- **Ollama** installed and running locally

## Setup

```bash
# 1. Clone the repo
git clone https://github.com/BrendanJamesLynskey/dummy_002.git
cd dummy_002

# 2. Install dependencies
npm install

# 3. Install Ollama (see https://ollama.com/download)
# 4. Pull a model
ollama pull qwen3.5:4b

# 5. Start Ollama (if not already running)
ollama serve
```

## Usage

```bash
# Basic usage — runs in the current directory
npx tsx src/index.ts

# Specify a workspace and model
npx tsx src/index.ts --cwd /path/to/project --model llama3.2:3b

# Auto-approve risky tool calls (for trusted workspaces)
npx tsx src/index.ts --approval auto

# Resume the most recent session
npx tsx src/index.ts --resume

# Resume a specific session by ID
npx tsx src/index.ts --resume 20250401-143022-a1b2c3
```

## CLI Flags

| Flag             | Default                    | Description                              |
|------------------|----------------------------|------------------------------------------|
| `--cwd`          | `.`                        | Workspace directory                      |
| `--model`        | `qwen3.5:4b`               | Ollama model name                        |
| `--host`         | `http://127.0.0.1:11434`   | Ollama server URL                        |
| `--timeout`      | `300`                      | Request timeout in seconds               |
| `--resume`       | —                          | Resume session by ID or `latest`         |
| `--approval`     | `ask`                      | Tool approval mode: `ask`, `auto`, `never` |
| `--max-steps`    | `8`                        | Max tool turns per user request          |
| `--max-tokens`   | `512`                      | Max model output tokens per step         |
| `--temperature`  | `0.2`                      | Sampling temperature                     |

## Interactive Commands

| Command    | Description                    |
|------------|--------------------------------|
| `/help`    | List available commands        |
| `/memory`  | Show distilled memory notes    |
| `/session` | Show session info              |
| `/reset`   | Clear history and memory       |
| `/exit`    | Exit the assistant             |

## Architecture

The assistant is built around **6 core components** ported from the Python original to TypeScript with LangGraph:

1. **Live Repo Context** (`WorkspaceContext` — `src/workspace.ts`) — Collects git info, file tree, and guide files (README, AGENTS.md, CLAUDE.md) to give the model workspace awareness.

2. **Prompt Shape & Cache Reuse** (`buildSystemPrompt` — `src/graph.ts`) — Builds a stable system message from workspace snapshot + memory notes, injected at the start of every LLM call.

3. **Structured Tools with Validation & Permissions** (`src/tools.ts`) — Seven LangChain tools (`list_files`, `read_file`, `search`, `write_file`, `shell`, `note`, `delegate`) with Zod schemas, path-safety checks, and configurable approval for risky operations.

4. **Context Reduction & Output Management** (`clip` / `compressMessages` — `src/context.ts`) — Truncates long outputs and compresses message history to stay within context limits.

5. **Transcripts, Memory & Session Resumption** (`SessionStore` — `src/session.ts`) — Persists sessions as JSON for resumption. Maintains distilled memory notes (auto-generated and user-added) separate from raw history.

6. **Delegation & Bounded Subagents** (`delegate` tool — `src/graph.ts`) — Spawns a sub-agent LangGraph with restricted tools (no recursive delegation) and a 4-turn step limit.

### LangGraph Agent Loop

The agent loop is implemented as a LangGraph `StateGraph`:

```
START → callModel → [tool calls?] → tools → callModel → …
                   → [no tool calls] → END
```

The graph uses `MessagesAnnotation` for state and `ToolNode` from LangGraph prebuilt for automatic tool execution. The `recursionLimit` config enforces the max-steps limit.

## Running Tests

```bash
npm test
```

## License

This project is licensed under the Apache License 2.0 — see the [LICENSE](LICENSE) file for details.

## Acknowledgements

- Inspired by [Sebastian Raschka's mini-coding-agent](https://github.com/rasbt/mini-coding-agent)
- Python implementation: [dummy_001](https://github.com/BrendanJamesLynskey/dummy_001)
