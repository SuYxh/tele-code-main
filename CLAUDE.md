# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Run Commands

```bash
npm run build        # Compile TypeScript (tsc)
npm start            # Run compiled output (node dist/index.js)
npm run dev          # Dev mode with hot reload (tsx watch)
npm run typecheck    # Type-check only, no emit
```

No test framework is configured. There is no linter or formatter configured.

## Environment

Requires a `.env` file (copy from `.env.example`). Only `TELEGRAM_BOT_TOKEN` is required. OpenCode port auto-discovers if not set. Proxy env vars (`HTTP_PROXY`/`HTTPS_PROXY`) are used for Telegram API access.

## Architecture

Tele-Code is a bridge that connects a Telegram bot to a local [OpenCode](https://github.com/opencode-ai/opencode) AI coding assistant. Users chat via Telegram; messages are forwarded to OpenCode sessions, and streaming responses are relayed back.

### Data Flow

```
Telegram (long-polling) → handlers/message.ts → opencode service → OpenCode API
OpenCode SSE events     → opencode service    → telegram service → Telegram chat
```

### Key Services (all singletons exported from their modules)

- **`services/opencode.ts`** — Wraps `@opencode-ai/sdk`. Manages connection (auto-discovers port or starts its own server), CRUD for sessions, prompt sending, provider/model listing, and SSE event stream with custom event emitter (`on`/`off`/`emit` pattern, supports `'*'` wildcard).
- **`services/telegram.ts`** — Wraps Telegraf. Handles bot lifecycle, proxy setup, auth middleware (user allowlist), and message/callback-query dispatch.
- **`services/session.ts`** — In-memory `Map<chatId, SessionState>` mapping Telegram chats to OpenCode sessions. Tracks processing state, current bot message ID (for in-place edits), selected model, and pending messages. No persistence — recovers mappings on startup via session title convention.

### Session Title Convention

OpenCode session titles encode the Telegram chatId: `[tg:<chatId>] <description>`. This is how the bot recovers chatId→sessionId mappings after restart. Utilities in `utils/formatter.ts`: `buildSessionTitle`, `parseChatIdFromTitle`, `getDescriptionFromTitle`.

### Message Handler (`handlers/message.ts`)

This is the largest file and contains all bot logic:
- **Command handlers**: `/start`, `/new`, `/status`, `/abort`, `/sessions`, `/clear`, `/models`, `/model`
- **Text message handler**: Auto-creates sessions or shows a session picker (inline keyboard) if history exists
- **Callback query handler**: Dispatches `session:`, `switch:`, `cleanup:`, `model:` callback data from inline keyboards
- **SSE event handlers** (`setupEventHandlers`): Listens to `message.part.updated` (streaming text updates with 1s throttle), `session.idle` (task completion + auto-naming), `session.status` (retry detection, auto-abort after 3 retries)

### OpenCode SDK Notes

Uses `@opencode-ai/sdk` v1 API (`dist/gen/`). The SDK has two type definition versions — v1 (actually used) and v2 (`dist/v2/gen/`, not used). Session methods use `Options<DataType>` pattern with nested `body`, `path`, `query` fields. The event stream uses SSE with structure `{ type: string, properties: { ... } }`.

## ESM Project

This is a pure ESM project (`"type": "module"` in package.json). All internal imports use `.js` extensions (e.g., `import { config } from '../config.js'`). TypeScript target is ES2022 with `moduleResolution: "bundler"`.
