import * as vscode from 'vscode';

const _emitter = new vscode.EventEmitter<string | undefined>();
let activeCommentPanelSourceUri: string | undefined;

/**
 * Sync getter: detection if any comment panel is active
 */
export function isAnyCommentPanelActive(): boolean {
  return !!activeCommentPanelSourceUri;
}

/**
 * Get the document corresponding to the currently active comment panel
 */
export function getEffectiveCommentDocumentSync(): vscode.TextDocument | undefined {
  if (activeCommentPanelSourceUri) {
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === activeCommentPanelSourceUri);
    if (doc) { return doc; }
  }
  return vscode.window.activeTextEditor?.document;
}

/**
 * Async getter: try to open and return the source document if it's not open
 */
export async function getEffectiveCommentDocument(): Promise<vscode.TextDocument | undefined> {
  if (activeCommentPanelSourceUri) {
    try {
      const uri = vscode.Uri.parse(activeCommentPanelSourceUri);
      const opened = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
      if (opened) { return opened; }
      return await vscode.workspace.openTextDocument(uri);
    } catch { /* ignore */ }
  }
  return vscode.window.activeTextEditor?.document;
}

/**
 * Set the source document for the currently active comment panel (pass undefined to clear)
 */
export function setActiveCommentPanel(sourceUri?: string) {
  const prev = activeCommentPanelSourceUri;
  activeCommentPanelSourceUri = sourceUri;
  if (prev !== activeCommentPanelSourceUri) {
    _emitter.fire(activeCommentPanelSourceUri);
  }
}

/**
 * Event subscription: triggered when the active comment panel changes
 */
export function onDidChangeActiveCommentPanel(listener: (uri?: string) => void): vscode.Disposable {
  return _emitter.event(listener);
}
