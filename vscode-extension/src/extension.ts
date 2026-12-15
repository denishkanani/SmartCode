import * as vscode from 'vscode';
import { SmartCodeVSCodeController, type VSCodeApiLike } from './bridgeClient';

let controller: SmartCodeVSCodeController | null = null;

export function activate(context: vscode.ExtensionContext): void {
  controller = new SmartCodeVSCodeController(vscode as unknown as VSCodeApiLike);
  controller.activate(context);
}

export function deactivate(): void {
  controller?.deactivate();
  controller = null;
}
