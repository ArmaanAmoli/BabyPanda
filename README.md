# BabyPanda

Sample video
https://github.com/user-attachments/assets/f33d2ca2-b69f-4e02-8051-39f175446ae0

Exit banner

<img width="885" height="475" alt="image" src="https://github.com/user-attachments/assets/4558bdb1-2623-4d44-9741-4d6d06eec82b" />

> **Only the NVIDIA NIM provider is currently supported.** Other providers are
> not ready for use, even though provider data is stored in the database.

BabyPanda combines a terminal UI, a WebSocket server, a streaming LLM agent,
native tools for the filesystem, the shell and the web, persistent conversation history, and lightweight long-term memory.
It is organized as a Bun workspace monorepo written in TypeScript.

## Contents

- [BabyPanda](#babypanda)
  - [Contents](#contents)
  - [Requirements](#requirements)
  - [Quick start](#quick-start)
  - [Environment variables](#environment-variables)
  - [Running the project](#running-the-project)
    - [Terminal application (recommended)](#terminal-application-recommended)
    - [Server only](#server-only)
  - [System commands](#system-commands)
  - [How a request flows](#how-a-request-flows)
  - [Architecture](#architecture)
    - [System overview](#system-overview)
    - [Internal package relationships](#internal-package-relationships)
    - [Persistent data](#persistent-data)
  - [Workspace packages](#workspace-packages)
  - [HTTP and WebSocket endpoints](#http-and-websocket-endpoints)
  - [Database and migrations](#database-and-migrations)
  - [Development commands](#development-commands)
  - [Known limitations](#known-limitations)

## Requirements

- [Bun](https://bun.sh/) with workspace support
- A valid [NVIDIA API key](https://build.nvidia.com/)
- A terminal that supports the interactive Ink UI
- Linux or macOS is recommended for development; Windows support has not been
  verified

Check the Bun installation with:

```bash
bun --version
```

## Quick start

From the repository root:

```bash
# 1. Install all workspace dependencies
bun install

# 2. Create the local environment file
cp .env.example .env

# 3. Edit .env and replace the placeholder with your NVIDIA key
$EDITOR .env

# 4. Apply the local SQLite migrations
bun run --filter @baby-panda/db migrate-production

# 5. Start the terminal application
bun run --filter @baby-panda/cli dev
```

The CLI starts the local Hono server and opens the BabyPanda terminal
interface. The server listens on `http://localhost:3000`. To continue an
existing session, pass its session ID as the first CLI argument:

```bash
bun run --filter @baby-panda/cli dev -- SESSION_ID
```

Once the command is registered (see [System commands](#system-commands)),
`babypanda list` shows the sessions belonging to a directory and
`babypanda open <session-id>` resumes one. A bare `babypanda` in a directory
that already has sessions opens a picker instead of starting a new one: it
lists each session's name, id and when it was last active, filters as you
type, and `Ctrl+N` starts a new session. `babypanda new` skips the picker.

Provider API keys are stored in the local BabyPanda database. Configure a
provider from the setup prompt when the CLI starts, or use `/provider` later.
Change a saved key at any time with `/api-key` — it covers the Nvidia provider
key and the Exa web-search key (`/web-api-keys` also reaches the Exa key).
Do not paste provider keys into source code, logs, issues, or pull requests.

Use `/model` to select a model and `/efforts` to select its reasoning effort.
The portable reasoning levels are `none`, `low`, `medium`, and `high`. The
selected model and reasoning effort are stored on the session row, so
reopening a session (`babypanda open <session-id>`) restores the settings you
last used.

Every session also carries a name. A new one starts as `untitled-<n>`, numbered
per directory, and `/rename-session <name>` changes it — the name is unique
inside a directory and appears next to the session id in the status bar and in
the `NAME` column of `babypanda list`.

## Install the binary (Ubuntu / WSL)

For a pre-built binary on Ubuntu or WSL (x86_64):

```bash
curl -fsSL --connect-timeout 5 --retry 3 https://raw.githubusercontent.com/ArmaanAmoli/BabyPanda/main/install.sh | bash
```

This downloads and runs [`install.sh`](./install.sh), which verifies the checksum, installs `babypanda` to `~/.local/bin`, and adds it to your PATH automatically (appends to `~/.bashrc`, `~/.zshrc`, or `~/.profile`). Pin a version with:

```bash
BABY_PANDA_VERSION=v0.1.0 bash install.sh
```

Then run `babypanda help` (you may need to restart your terminal or `source` your shell config first).

## Environment variables

Copy `.env.example` to `.env` before running the application if you need to
configure database mode or the server port:

| Variable          | Required | Default   | Description                                                                                                              |
| ----------------- | -------- | --------- | ------------------------------------------------------------------------------------------------------------------------ |
| `IN_DEV_MODE`     | No       | `false`   | When `true`, uses `~/.babypanda/db/db.test.db`; otherwise uses `~/.babypanda/db/db.db`.                                  |
| `BABY_PANDA_PORT` | No       | Automatic | Optional fixed local HTTP and WebSocket port. Without it, BabyPanda selects the first available port from `3500` upward. |

The current server uses the configured provider endpoint, defaulting to:

```text
https://integrate.api.nvidia.com/v1/chat/completions
```

The environment file does not currently configure provider selection, model
selection, or database path.

## Running the project

### Terminal application (recommended)

The CLI is the primary end-user entry point. It starts the server in-process,
creates a session when one is not supplied, and renders the interactive
terminal UI:

```bash
bun run --filter @baby-panda/cli dev
```

To run multiple instances, start the same command in each terminal. BabyPanda
automatically selects ports starting at `3500` and moves to the next available
port:

```bash
# Terminal 1
bun run --filter @baby-panda/cli dev

# Terminal 2
bun run --filter @baby-panda/cli dev
```

The selected port is used by both the in-process HTTP server and the CLI
WebSocket client. Set `BABY_PANDA_PORT` only when a specific fixed port is
required.

### Server only

For server-side development, run the Hono server directly:

```bash
bun run --filter @baby-panda/server dev
```

The standalone server exposes the HTTP and WebSocket interfaces, but the CLI
is still required for the intended interactive experience.

## System commands

BabyPanda also installs a set of commands that run outside the terminal UI and
talk to the same local database:

| Command                            | What it does                                          |
| ---------------------------------- | ----------------------------------------------------- |
| `babypanda`                        | Pick a session in this directory, or start a new one  |
| `babypanda new`                    | Start a new session without picking one               |
| `babypanda <session-id>`           | Open an existing session                              |
| `babypanda open <session-id>`      | Open an existing session (explicit form)              |
| `babypanda open`                   | Pick a session in this directory                      |
| `babypanda list`                   | List the sessions in the current directory            |
| `babypanda delete <session-id>...` | Delete sessions in the current directory              |
| `babypanda mcp ...`                | Manage external MCP servers (`add`, `remove`, `list`) |
| `babypanda install`                | Register `babypanda` on this computer                 |
| `babypanda uninstall`              | Remove that registration                              |
| `babypanda help`                   | Show the usage summary                                |

Register the command once, then use it from any directory:

```bash
babypanda install          # put `babypanda` on PATH
babypanda list             # sessions belonging to this directory
babypanda open 01M77HW     # resume one (a unique prefix is enough)
babypanda new              # start a fresh one, skipping the picker
babypanda delete 01M77HW   # remove one, after confirmation
```

See [docs/commands.md](./docs/commands.md) for the full reference, including
install-directory selection, `--json` output, and the confirmation rules.

## How a request flows

The following sequence shows the normal path from a user prompt to a streamed
response. Permission prompts are sent back to the CLI before a tool is
allowed to run.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant CLI as Ink CLI
    participant WS as Hono WebSocket
    participant Agent as BabyPandaAgent
    participant Tools as Native tool executor
    participant DB as SQLite / Drizzle
    participant NIM as NVIDIA NIM

    User->>CLI: Enter prompt
    CLI->>WS: WebSocket message(sessionId, prompt)
    WS->>Agent: Queue user message
    Agent->>DB: Load history and compaction summary
    Agent->>Agent: Build system instructions and context
    Agent->>NIM: Stream chat completion request
    NIM-->>Agent: Thought / answer chunks
    Agent-->>WS: Stream assistant chunks
    WS-->>CLI: WebSocket message events
    CLI-->>User: Render streamed response

    opt Model requests a tool
        Agent->>WS: Permission event
        WS-->>CLI: Ask for permission
        User->>CLI: Allow once / always / deny
        CLI->>WS: Permission decision
        WS->>Agent: Resolve permission waiter
        Agent->>Tools: Run filesystem, shell, or web tool
        Tools-->>Agent: Tool result
        Agent->>DB: Persist tool messages
        Agent->>NIM: Continue with tool result
    end
```

## Architecture

### System overview

```mermaid
flowchart LR
    User([Developer])
    CLI["packages/cli<br/>Ink terminal UI"]
    Server["packages/server<br/>Hono + WebSocket"]
    Agent["packages/agent<br/>Agent loop + streaming client"]
    NIM["NVIDIA NIM<br/>OpenAI-compatible API"]
    Tools["Native tools<br/>filesystem / shell / web"]
    DB["packages/db<br/>Drizzle + SQLite"]
    Types["packages/types<br/>Schemas and shared types"]
    Utils["packages/utils<br/>Logging and project helpers"]
    Memory["Agent memory<br/>instructions, notes, compaction"]

    User --> CLI
    CLI <-->|HTTP + WebSocket| Server
    Server --> Agent
    Agent <-->|streaming chat completions| NIM
    Agent -->|in-process| Tools
    Agent <--> DB
    Agent --> Memory
    CLI -.-> Types
    Server -.-> Types
    Agent -.-> Types
    DB -.-> Types
    Server -.-> Utils
    Agent -.-> Utils

    classDef app fill:#172554,stroke:#60a5fa,color:#eff6ff
    classDef infra fill:#172e24,stroke:#4ade80,color:#f0fdf4
    classDef external fill:#3b1d2a,stroke:#fb7185,color:#fff1f2
    class CLI,Server,Agent app
    class DB,Tools,Memory infra
    class NIM,User external
```

### Internal package relationships

```mermaid
flowchart TB
    subgraph Workspace["Bun workspace"]
        CLI["@baby-panda/cli<br/>Interactive application"]
        Server["@baby-panda/server<br/>Routes and WebSocket lifecycle"]
        Agent["@baby-panda/agent<br/>LLM orchestration"]
        DB["@baby-panda/db<br/>Sessions, messages, providers"]
        Types["@baby-panda/types<br/>Roles, events, Zod schemas"]
        Utils["@baby-panda/utils<br/>Logging and filesystem helpers"]
    end

    CLI -->|starts and consumes| Server
    CLI -->|renders shared events| Types
    Server --> Agent
    Server --> DB
    Server --> Types
    Server --> Utils
    Agent --> DB
    Agent --> Types
    Agent --> Utils
    DB --> Types
```

### Persistent data

```mermaid
erDiagram
    SESSION ||--o{ MESSAGE : contains
    SESSION ||--o{ COMPACTION_RESULTS : summarizes
    API_KEYS {
        string key PK
        string provider
        string endpoint
    }
    SESSION {
        string session_id PK
        number created_at
        string parent_session_id
        number messages_count
        number tokens_in_context_window
        string project_directory
        string name
        string provider
        string model
        string reasoning_effort
    }
    MESSAGE {
        number message_index PK
        string session_id PK
        number created_at
        string content
        string role
        boolean is_tool_result
    }
    COMPACTION_RESULTS {
        string session_id PK
        number created_at PK
        string content
    }
```

By default, the database is created at
`~/.babypanda/db/db.db`. Development mode uses the separate
`~/.babypanda/db/db.test.db` file to reduce the chance of contaminating local
development data.

## Workspace packages

| Package                                | Responsibility                                                                                                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [`packages/cli`](./packages/cli)       | Ink/React terminal interface, session startup, WebSocket client, permissions, and streamed message rendering.          |
| [`packages/server`](./packages/server) | Hono HTTP routes, WebSocket upgrade handling, agent lifecycle, and event forwarding.                                   |
| [`packages/agent`](./packages/agent)   | NVIDIA chat client, agent loop, context construction, native tool execution, memory, compaction, and tool permissions. |
| [`packages/db`](./packages/db)         | Drizzle schema, SQLite connection, migrations, and persistence methods.                                                |
| [`packages/types`](./packages/types)   | Shared TypeScript types, enums, and Zod validation schemas.                                                            |
| [`packages/utils`](./packages/utils)   | Cross-package helpers such as project naming and log writing.                                                          |
| [`packages/web`](./packages/web)       | Landing page: React + Vite + Tailwind CSS single-page app (package name `web`).                                        |

## HTTP and WebSocket endpoints

The local server currently provides:

| Method | Path                | Purpose                                                                                                                  |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `POST` | `/start-session`    | Create and return a new session ID.                                                                                      |
| `POST` | `/get-session`      | List sessions for the current project directory.                                                                         |
| `POST` | `/get-session-name` | Return a session's name; requires a `sessionId` JSON field.                                                              |
| `POST` | `/rename-session`   | Rename a session; requires `sessionId` and `name` JSON fields.                                                           |
| `POST` | `/get-messages`     | Return cleaned message history; requires a `sessionId` JSON field.                                                       |
| `POST` | `/add-provider`     | Store provider data; requires `key`, `provider`, and `endpoint`. NVIDIA NIM remains the only supported runtime provider. |
| `GET`  | `/ws?sessionId=...` | Upgrade to a WebSocket for streamed messages, tool events, and permission events.                                        |

These endpoints are experimental and do not currently provide authentication
or a production deployment contract.

## Database and migrations

Migration files live in [`packages/db/drizzle`](./packages/db/drizzle).

```bash
# Generate a migration after changing the Drizzle schema
bun run --filter @baby-panda/db generate

# Apply migrations to the normal local database
bun run --filter @baby-panda/db migrate-production

# Apply migrations to the isolated test database
bun run --filter @baby-panda/db migrate-dev
```

## Development commands

Run these from the repository root:

```bash
# Type-check every workspace package
bun run type-check

# Lint the complete repository
bun run lint

# Format supported files
bun run format

# Type-check one package
bun run --filter @baby-panda/agent type-check
bun run --filter @baby-panda/server type-check
bun run --filter @baby-panda/cli type-check
bun run --filter @baby-panda/db type-check

# Landing page (packages/web)
bun run --filter web dev
bun run --filter web build
bun run --filter web preview
```

## Known limitations

- **NVIDIA NIM only:** the runtime endpoint and API key are hard-coded to the
  NVIDIA integration path; OpenAI, Anthropic, local models, and other
  providers are not currently supported.
- **Experimental persistence:** migrations and schema are still evolving.
- **Local-first operation:** the application assumes a local filesystem,
  local SQLite database, and a local terminal.
- **Limited operational safeguards:** there is no production authentication,
  multi-user isolation, or deployment guide yet.

If you report a bug, include the command you ran, operating system, Bun
version, whether `IN_DEV_MODE` was enabled, and a redacted error log. Never
include provider API keys.

## Disclaimer

BabyPanda is an AI coding agent that can read and modify files and run shell
commands on your machine. Its actions are driven by language-model output,
which can be wrong or unpredictable.

- Use it at your own risk, and review what it does before approving actions.
- Work inside a git repository or keep backups of important files.
- Do not run it on systems or data you can't afford to lose.
- You are responsible for how you use this software and for complying with
  all applicable laws. Do not use it for unlawful or harmful purposes.
- Your API keys stay on your machine. Use only keys and model providers
  you are permitted to use, and follow their terms.

This software is provided "as is" without warranty of any kind. See the
LICENSE file for full terms. The author is not liable for any damage or
loss arising from its use.
