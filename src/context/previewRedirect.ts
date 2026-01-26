import * as vscode from 'vscode';

const _emitter = new vscode.EventEmitter<string | undefined>();
let activePreviewSourceUri: string | undefined;

/**
 * Sync getter: returns TextDocument only if the source document is already open in memory,
 * avoiding making the caller async.
 */
export function getEffectiveDocumentSync(): vscode.TextDocument | undefined {
  if (activePreviewSourceUri) {
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === activePreviewSourceUri);
    if (doc) { return doc; }
  }
  return vscode.window.activeTextEditor?.document;
}

/**
 * Async getter: if the source document is not open, try to open it and return.
 */
export async function getEffectiveDocument(): Promise<vscode.TextDocument | undefined> {
  if (activePreviewSourceUri) {
    try {
      const uri = vscode.Uri.parse(activePreviewSourceUri);
      const opened = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
      if (opened) { return opened; }
      return await vscode.workspace.openTextDocument(uri);
    } catch { /* ignore */ }
  }
  return vscode.window.activeTextEditor?.document;
}

/**
 * Set the source document for the current active preview (pass undefined to clear).
 */
export function setActivePreview(sourceUri?: string) {
  const prev = activePreviewSourceUri;
  activePreviewSourceUri = sourceUri;
  if (prev !== activePreviewSourceUri) {
    _emitter.fire(activePreviewSourceUri);
  }
}

/**
 * Event subscription: triggered when the effective document changes.
 */
export function onDidChangeEffectiveDocument(listener: (uri?: string) => void): vscode.Disposable {
  return _emitter.event(listener);
}
