# Security Summary

## Scope
This security audit reviewed and hardened the SmartCode local-first autonomous software development platform across its Node.js/Express core server, SQLite persistence layer, WebSocket VS Code bridge, Git/GitHub workflows, Electron desktop shell, and React frontend.

### Reviewed Files
- `/server/security.ts`
- `/server/db.ts`
- `/server/codex.ts`
- `/server/aiEngine.ts`
- `/server/vscodeBridge.ts`
- `/server/git.ts`
- `/server/terminal.ts`
- `/server/integrations.ts`
- `/server.ts`
- `/electron/main.ts`
- `/electron/preload.ts`
- `/vscode-extension/src/extension.ts`
- `/vscode-extension/package.json`

### Issues Resolved

| Issue | Severity | Where | Fix |
| --- | --- | --- | --- |
| Unauthenticated local WebSocket IPC bridge & Cross-Site WebSocket Hijacking exposure | High | `/server/vscodeBridge.ts`, `/vscode-extension/src/extension.ts` | Required a server-generated cryptographic pairing token (`smartcode.bridgeToken`) verified with constant-time comparison on upgrade, rejected any connection carrying a browser `Origin` header, and enforced a strict allowlist of permitted bridge commands. |
| Multi-level nested symlink ancestor escape when creating new files | High | `/server/security.ts` | Updated `resolveSafeWorkspacePath` to walk up the directory chain to the deepest existing ancestor and verify `fs.realpathSync` stays strictly inside the authorized workspace root. |
| Silent cloud source-code transmission without explicit local/cloud mode consent | High | `/server/db.ts`, `/server/aiEngine.ts`, `/server.ts` | Implemented strict default `LOCAL MODE` persisted in SQLite `app_settings` that blocks outbound AI provider calls unless the user explicitly switches to `CLOUD AI MODE` with confirmed consent (`cloudAiAuthorized: true`) and full payload disclosure. |
| Mass assignment & unvalidated enum updates on project memory, tasks, and sessions | Medium | `/server.ts` | Replaced raw `req.body` pass-through on `PUT /api/projects/:id/memory`, `PATCH /api/tasks/:taskId`, and `PATCH /api/sessions/:sessionId` with strict field whitelisting, length caps, and enum validation. |
| GitHub repository clone URL injection & SSRF risk | High | `/server/security.ts`, `/server/git.ts`, `/server.ts` | Added `validateGitHubCloneUrl` allowing only `https://github.com/<owner>/<repo>` (or `owner/repo`), rejecting `file://`, `ssh://`, arbitrary hosts, embedded credentials, and CLI flags starting with `-`, and passing GitHub OAuth credentials strictly via transient HTTP header rather than `.git/config`. |
| Flag-bypassed Git push and missing Windows/disk hazards in terminal risk classifier | Medium | `/server/security.ts` | Expanded `DANGEROUS_COMMAND_RULES` to detect Git commands with intermediate flags (e.g., `git -C ... push`), `dd if=`, `mkfs`, `chmod -R`, `Set-ExecutionPolicy`, `Invoke-Expression`/`iex`, `Stop-Process`, and `Clear-Content`. |
| Renderer navigation escape & unvalidated workspace path launch in Electron shell | Medium | `/electron/main.ts` | Added `will-navigate` handler restricting the main window to `CORE_URL`, verified target directory existence before spawning VS Code with `shell: false` and `windowsHide: true`, and paired `encrypt-secret` with `decrypt-secret` via `safeStorage`. |
| Missing `Origin` verification on cookie-bearing GitHub mutation routes | Medium | `/server.ts` | Added `isAllowedRequestOrigin` verification on `POST /api/github/repos`, `POST /api/github/clone`, `POST /api/projects/:id/github/fix-issue`, and `github_pr` resolution in `POST /api/approvals/:id/resolve`. |
| False "ready" reporting for installed-but-unauthenticated OpenAI Codex CLI | Medium | `/server/codex.ts`, `/server/integrations.ts` | Verified `codex login status` explicitly instead of treating `codex --version` alone as authenticated, ensuring SmartCode never falsely reports ChatGPT OAuth as connected. |

### Safeguards Verified

| Area | Safeguard |
| --- | --- |
| Workspace isolation | All file reads, writes, renames, deletes, and diffs pass through `resolveSafeWorkspacePath`; internal SQLite DB and backups are enforced outside user workspaces via `assertNotInsideWorkspace` and `validateExistingWorkspacePath`. |
| Authentication & sessions | Local SmartCode passwords hashed with `crypto.scryptSync` + per-user random salt and compared with `crypto.timingSafeEqual`; Bearer session tokens stored as SHA-256 hashes in SQLite and kept in React memory only (never `localStorage`). |
| Database access | All SQLite queries use parameterized prepared statements via `node:sqlite`. |
| OAuth & cookies | GitHub OAuth 2.0 uses single-use CSRF `state` bound to a browser cookie nonce, and stores session cookies with `HttpOnly`, `Secure`, and `SameSite=None`. |
| Terminal & destructive approvals | Dangerous commands, file deletions, Git pushes, and GitHub Pull Requests pause in the approval queue until explicitly approved; subprocess environments strip server API keys and secrets; terminal logs run through `redactSecrets`. |

---

## PoC Verification

### 1. VS Code WebSocket Pairing Token & CSWSH Origin Blocking
- **Attack scenario**: A malicious webpage or unauthenticated local script attempts to open a WebSocket to `ws://127.0.0.1:<port>/ws/vscode` without a token, with an invalid token, or with a valid token from a browser `Origin: https://malicious.example`.
- **Verification**: Executed automated test `tests/vscode_bridge.test.ts`:
  - Unauthenticated upgrade request -> rejected with HTTP `401`.
  - Wrong Bearer token upgrade request -> rejected with HTTP `401`.
  - Valid Bearer token with `Origin: https://malicious.example` -> rejected with HTTP `403`.
  - Valid Bearer token without browser Origin -> accepted; workspace registration, diagnostics streaming, `list_files`/`write_file`/`read_file`/`delete_file` RPC round-trips, and reconnect recovery all succeeded.
  - Unlisted RPC command `arbitrary_exec` -> rejected with `Unsupported VS Code bridge action`.

### 2. Nested Symlink Ancestor Escape Prevention
- **Attack scenario**: A symlink directory `workspace/linked-out` points to an outside directory `/tmp/.../outside`. An attacker requests writing to a deeply nested non-existent path `linked-out/new-sub1/new-sub2/escape.txt`.
- **Verification**: Executed automated test `tests/api_security_and_github.test.ts` (`resolveSafeWorkspacePath`):
  - Before fix: checking only immediate parent (`linked-out/new-sub1/new-sub2`) missed the symlink because that directory did not yet exist.
  - After fix: walking up ancestors resolved `linked-out` via `fs.realpathSync` outside `realRoot` and threw `Access denied: symbolic link escapes authorized workspace root`.

### 3. Strict LOCAL MODE Source-Code Transmission Blocking
- **Attack scenario**: A coding turn is triggered against Gemini or OpenAI while SmartCode is in default `LOCAL MODE`, or an API caller tries to switch to `cloud_ai` without setting `cloudAiAuthorized: true`.
- **Verification**: Executed automated tests `tests/memory_persistence_and_local_mode.test.ts` and `tests/api_security_and_github.test.ts`:
  - `runAutonomousCodingTurn` immediately rejected with `LOCAL MODE active` before invoking any external HTTP or SDK call.
  - `PUT /api/settings/execution-mode` with `{ executionMode: "cloud_ai", cloudAiAuthorized: false }` returned HTTP `400`.
  - `buildTransmissionDisclosure` reported exact file paths, byte counts, destination host, and `smartcodeHostedServerUpload: false`.

### 4. GitHub Clone SSRF / Protocol / Flag Injection Defense
- **Attack scenario**: Caller submits `file:///etc/passwd`, `ssh://git@github.com/a/b`, `https://evil.example/a/b`, `https://user:secret@github.com/a/b`, or `--upload-pack=sh` to `POST /api/github/clone`.
- **Verification**: Executed automated test `tests/api_security_and_github.test.ts`:
  - Every malicious input threw a validation error in `validateGitHubCloneUrl` and returned HTTP `400` from `/api/github/clone` without spawning `git`.

### 5. Mass Assignment & Unauthenticated API Protection
- **Attack scenario**: Unauthenticated client requests `/api/dashboard` or `/api/vscode/token`; authenticated client sends `{ status: "hacked_status" }` to `PATCH /api/tasks/:taskId`.
- **Verification**: Executed automated test `tests/api_security_and_github.test.ts`:
  - Unauthenticated requests returned HTTP `401`.
  - Invalid enum value returned HTTP `400` (`Invalid task status value.`).
  - Git push and GitHub PR endpoints returned HTTP `202` with pending approval records rather than executing remote writes directly.
