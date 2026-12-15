# SmartCode Workspace Bridge (VS Code Extension)

Connects your local Visual Studio Code workspace to the SmartCode desktop application over an authenticated localhost WebSocket bridge.

## Features
- Pairing-token authenticated local IPC (`smartcode.bridgeToken`).
- Strictly confined workspace file operations (`list_files`, `read_file`, `write_file`, `create_folder`, `rename_file`, `delete_file` with confirmation).
- Real-time compiler/linter diagnostics sync (`smartcode.syncDiagnostics`).
- File system change notifications and automatic reconnect with exponential backoff.

## Setup
1. Install this VSIX in VS Code (`code --install-extension smartcode-vscode-bridge-1.0.0.vsix`).
2. In SmartCode, open **VS Code Workspace -> Extension Bridge** and copy your **Local IPC Pairing Token**.
3. Open VS Code Settings, search `smartcode.bridgeToken`, and paste the token.
4. Run **SmartCode: Connect to Desktop App** from the Command Palette.
