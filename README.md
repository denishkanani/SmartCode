# SMARTCODE — Autonomous AI Software Development Platform

SmartCode is a local-first autonomous software development platform engineered for Windows 10 and Windows 11. All project source code remains strictly on your local computer while persistent SQLite project memory, AI session transcripts, and pre-change backup snapshots live in an isolated application data directory that survives upgrades.

## Project Architecture

```text
/
├── .github/workflows/
│   └── windows-build.yml       # Automated Windows x64 CI (tests, Electron NSIS .exe, VS Code .vsix)
├── build/
│   ├── icon.ico / icon.png     # Multi-resolution Windows app icon (16/32/64/256px)
│   └── installer.nsh           # NSIS custom hooks preserving %APPDATA%\SmartCode & user workspaces
├── electron/
│   ├── main.ts                 # Electron main process (single-instance, crash recovery, bounds, IPC)
│   ├── lifecycle.ts            # CoreServerSupervisor (ELECTRON_RUN_AS_NODE), health polling, settings store
│   ├── ipc.ts                  # Whitelisted, input-validated Electron IPC channel handlers
│   ├── preload.ts              # Strictly isolated contextBridge preload API
│   └── tsconfig.json           # Electron TypeScript compiler config
├── electron-builder.yml        # Windows 10/11 x64 NSIS installer configuration
├── scripts/
│   ├── generate-icons.mjs      # Generates build/icon.svg, build/icon.png, build/icon.ico
│   └── package-vsix.mjs        # Compiles, bundles, and builds release/smartcode-vscode-bridge-1.1.0.vsix
├── vscode-extension/
│   ├── package.json            # VS Code Extension v1.1.0 manifest & 9 SmartCode commands
│   ├── src/bridgeClient.ts     # Multi-root workspace-confined, token-authenticated WebSocket bridge
│   └── src/extension.ts        # VS Code Extension entrypoint
├── server/
│   ├── aiEngine.ts             # Streaming AI coding engine + staged inspect-before-accept workflow
│   ├── auth.ts                 # Local SmartCode account auth (scrypt + Bearer sessions)
│   ├── backups.ts              # Isolated snapshots, line diffs, conflict-protected recovery
│   ├── codex.ts                # Official OpenAI Codex CLI & OAuth status/logout adapter
│   ├── contextEngine.ts        # Project Context Engine (manifests, frameworks, entry points, secret exclusions)
│   ├── db.ts                   # Local SQLite database (node:sqlite), workspace settings, sync history, staged changes
│   ├── fileIndex.ts            # Metadata-only incremental workspace index, .gitignore & secret filtering
│   ├── files.ts                # Sandboxed workspace explorer, SHA-256 conflict protection, file comparison
│   ├── git.ts                  # Local Git operations + official GitHub REST API client
│   ├── integrations.ts         # Real-time integration capability & status reporter
│   ├── memory.ts               # Persistent project memory & selective context retrieval
│   ├── oauthHelpers.ts         # Official OAuth 2.0 browser-bound CSRF state & session helpers
│   ├── security.ts             # Path confinement, secret redaction, dangerous command classifier
│   ├── setupProbe.ts           # First-run host probe (Node, Git, VS Code, Codex CLI/Auth, workspaces)
│   ├── streamHub.ts            # SSE stream hub with Last-Event-ID replay, heartbeats & cancellation
│   ├── terminal.ts             # Live SSE PowerShell / Bash terminal agent with approval gating
│   ├── vscodeBridge.ts         # Authenticated WebSocket IPC server (/ws/vscode) + multi-root sync
│   ├── windowsCompat.ts        # Windows path/device-name guards, binary resolution, taskkill tree kill
│   └── workspaceSync.ts        # Bidirectional VS Code <-> SmartCode file sync & command router
├── server.ts                   # Express + WebSocket + SSE core server (Vite dev / standalone CJS prod)
├── src/
│   ├── App.tsx                 # Desktop workbench shell (12 navigation sections incl. Setup Wizard)
│   ├── lib/api.ts              # In-memory Bearer token API client with typed ApiError
│   ├── lib/sse.ts              # Authenticated fetch SSE reader with automatic Last-Event-ID reconnect
│   ├── types/smartcode.ts      # Shared domain TypeScript interfaces
│   └── components/             # Modular views (Dashboard, Projects, Assistant, Workspace, Context, Settings, Sessions, Memory, GitHub, Tasks, Terminal, Backups, Setup Wizard)
└── tests/                      # 36 automated tests (security, storage, SSE, terminal, Electron IPC, Windows compat, VS Code bridge, sync, context engine, large repos)
```

## Windows 10 & Windows 11 Installation & Build

### Prerequisites
- **Node.js 22.x LTS+** (required for built-in `node:sqlite`)
- **Git for Windows** (`winget install --id Git.Git -e`)
- **Visual Studio Code** with `code` on PATH (`winget install --id Microsoft.VisualStudioCode -e`)
- Optional: Official **OpenAI Codex CLI** (`npm install -g @openai/codex`, then `codex login`)

### 1. Run Locally in Development
```powershell
npm install
npm run dev
```
Open `http://localhost:3000` in your browser, or run the full Electron Windows desktop shell below.

### 2. Build & Run the Electron Desktop Shell on Windows 10/11
```powershell
npm install
npm --prefix electron install
npm run build
npm run server:bundle
npm run electron:compile
npx --prefix electron electron electron/dist/main.js
```

### 3. Generate the Windows x64 NSIS Installer (`.exe`)
Run on Windows 10/11 (or trigger `.github/workflows/windows-build.yml` on `windows-latest`):
```powershell
npm install
npm --prefix electron install
npm --prefix vscode-extension install
npm install --no-save electron-builder
npm run build
npm run server:bundle
npm run electron:compile
npm run vscode:package
npm run electron:package:win
```
Artifacts are written to `release/`:
- `SmartCode-Setup-1.0.0-x64.exe` (Windows NSIS installer with directory picker, Desktop & Start Menu shortcuts, upgrade data preservation, and clean uninstaller)
- `smartcode-vscode-bridge-1.1.0.vsix` (Installable VS Code extension package with all 9 commands & multi-root sync)

### 4. Install the VS Code Extension (`.vsix`)
```powershell
code --install-extension release/smartcode-vscode-bridge-1.1.0.vsix
```
Copy the **Local IPC Pairing Token** from SmartCode (`VS Code Workspace -> VS Code Bridge`) into VS Code setting `smartcode.bridgeToken`, then run **SmartCode: Connect Workspace** from the Command Palette.

## VS Code Integration & Workspace Automation

- **9 Native VS Code Commands**: `Connect Workspace`, `Disconnect Workspace`, `Open SmartCode`, `Analyze Current Project`, `Explain Selected Code`, `Fix Selected Code`, `Send Selection to SmartCode AI`, `Continue Current Task`, and `View Project Memory`.
- **Bidirectional File Synchronization & Conflict Protection**: Real-time file create/modify/delete/rename and folder notifications between VS Code and SmartCode over authenticated WebSocket + SSE, backed by SHA-256 optimistic concurrency (HTTP `409` conflict guard) and persistent SQLite modification history.
- **Inspect-Before-Accept AI Workflow**: Enable **"Inspect diffs before applying"** in the AI Coding Assistant to stage proposed edits with line-by-line diffs before accepting, creating a pre-change backup, and syncing directly to VS Code.
- **Project Context Engine & Large Repo Performance**: Metadata-only incremental workspace index handles repositories with thousands of files without loading contents into memory, respects `.gitignore` and per-workspace exclusions, and strictly excludes `.env*` and private key files from AI context and content search.
- **Multi-Workspace Isolation**: Every registered project maintains strictly isolated SQLite memory, AI sessions, tasks, backups, staged edits, file modification history, and workspace settings.

## Real-Time Streaming & Safe Recovery

- **AI Execution SSE**: Streams genuine execution steps, live provider output chunks, modified file notifications, live terminal verification output, session identification, mid-run cancellation (`POST /api/agent/runs/:runId/cancel`), and `Last-Event-ID` reconnection recovery.
- **Terminal SSE**: Streams live `stdout`, `stderr`, running status, elapsed duration, exit code, and immediate process-tree cancellation (`taskkill.exe /PID <pid> /T /F` on Windows).
- **Backup Conflict Protection & Startup Recovery**: Restoring a snapshot automatically checks whether workspace files were modified after the snapshot was taken and returns HTTP `409` requiring explicit user approval before overwriting newer files. On startup, SmartCode automatically marks orphaned running commands and interrupted tasks for safe resumption.

## Strict Local-First Execution Modes

- **LOCAL MODE (Default)**: All project files, SQLite memory, terminal commands, local Git operations, backups, and VS Code IPC stay strictly on your machine. Outbound calls to external AI APIs are blocked.
- **CLOUD AI MODE (Explicit Consent)**: Requires explicit authorization in SmartCode (`AI Coding Assistant` or `Settings`). Before sending any turn, SmartCode discloses exact workspace file excerpts, token estimates, and destination provider host.

## Running Automated Tests

```bash
npm test
```

## Platform Verification Notes (Linux Preview vs Windows 10/11)
- Inside a Linux container, Node.js, Git, TypeScript compilation (web, server, Electron, VS Code extension), standalone server bundling (`dist-server/server.cjs`), `.vsix` packaging (`release/smartcode-vscode-bridge-1.1.0.vsix`), and all 36 automated tests run natively.
- Generating and executing the Windows `.exe` NSIS installer (`electron-builder --win nsis --x64`), running native Electron GUI + Windows DPAPI `safeStorage`, running live `powershell.exe` / `wt.exe`, and running live VS Code Extension Host GUI require a Windows 10/11 host or the included GitHub Actions `windows-latest` workflow (`.github/workflows/windows-build.yml`).
