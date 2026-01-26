import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
// import { findDefinitionInFile } from '../Provider/defProv';
// import { roles } from '../activate';
// import { loadCommentContent } from './storage';
import { CommentThreadData } from './types';
import { hoverRangesMap } from '../Provider/hoverProvider';
import { getFileUuid } from '../utils/tracker/globalFileTracking';

/**
 * Comment Definition Jump Provider
 * Identifies character names in comment content and provides jump functionality to character definitions.
 */
export class CommentDefinitionProvider implements vscode.DefinitionProvider {
  private threadsByDoc = new Map<string, CommentThreadData[]>();

  constructor() {
    // Listen for character data changes
    vscode.workspace.onDidChangeTextDocument(this.onDocumentChange, this);
  }

  updateThreads(docUri: string, threads: CommentThreadData[]) {
    this.threadsByDoc.set(docUri, threads);
  }

  private onDocumentChange(event: vscode.TextDocumentChangeEvent) {
    // When document content changes, consider updating cache
    // Currently no processing needed as comment content is stored independently
  }

  async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken
  ): Promise<vscode.Definition | undefined> {
    console.log('CommentDefinitionProvider: provideDefinition called', {
      uri: document.uri.toString(),
      position: { line: position.line, character: position.character }
    });

    const docUri = document.uri.toString();
    const threads = this.threadsByDoc.get(docUri);

    console.log('CommentDefinitionProvider: threads found', threads?.length || 0);

    if (!threads || threads.length === 0) {
      console.log('CommentDefinitionProvider: no threads found');
      return undefined;
    }

    // Find thread at current position
    const currentThread = this.findThreadAtPosition(threads, position);
    console.log('CommentDefinitionProvider: thread at position', currentThread?.id || 'none');
    if (!currentThread) {
      console.log('CommentDefinitionProvider: no thread at current position');
      return undefined;
    }

    // If current position hits a character name (provided by hoverRangesMap), let character DefinitionProvider handle it
    // This allows using the same jump logic for character names in comments as in main text
    {
      try {
        const hits = hoverRangesMap.get(docUri) || [];
        const roleHit = hits.find(h => h.range.contains(position));
        if (roleHit) {
          return undefined; // Let character defProv take over
        }
      } catch {
        // Ignore any exceptions and continue processing comment jump
      }
    }

    // Get document UUID
    const docUuid = this.getDocUuidFromUri(docUri);
    console.log('CommentDefinitionProvider: docUuid', docUuid);
    if (!docUuid) {
      console.log('CommentDefinitionProvider: no docUuid found');
      return undefined;
    }

    // Build MD file path
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) {
      console.log('CommentDefinitionProvider: no workspace root');
      return undefined;
    }

    const mdFilePath = path.join(root, 'novel-helper', 'comments', 'content', `${docUuid}.md`);
    console.log('CommentDefinitionProvider: mdFilePath', mdFilePath);

    // Check if MD file exists
    try {
      if (!fs.existsSync(mdFilePath)) {
        console.log('CommentDefinitionProvider: MD file does not exist');
        return undefined;
      }
    } catch (error) {
      console.log('CommentDefinitionProvider: error checking MD file', error);
      return undefined;
    }

    // Read MD file content and find position of corresponding thread
    try {
      const mdContent = fs.readFileSync(mdFilePath, 'utf8');
      console.log('CommentDefinitionProvider: MD content length', mdContent.length);
      const threadPosition = this.findThreadPositionInMd(mdContent, currentThread.id);
      console.log('CommentDefinitionProvider: thread position in MD', threadPosition);

      if (threadPosition !== undefined) {
        const mdUri = vscode.Uri.file(mdFilePath);
        const targetPosition = new vscode.Position(threadPosition, 0);
        console.log('CommentDefinitionProvider: returning location', { file: mdFilePath, line: threadPosition });
        return new vscode.Location(mdUri, targetPosition);
      } else {
        console.log('CommentDefinitionProvider: thread not found in MD file');
      }
    } catch (error) {
      console.error('CommentDefinitionProvider: Error reading MD file:', error);
    }

    console.log('CommentDefinitionProvider: returning undefined');
    return undefined;
  }

  private findThreadAtPosition(threads: CommentThreadData[], position: vscode.Position): CommentThreadData | undefined {
    for (const thread of threads) {
      // Check if position is within any range
      for (const range of thread.anchor.ranges) {
        const vscodeRange = new vscode.Range(
          new vscode.Position(range.start.line, range.start.ch),
          new vscode.Position(range.end.line, range.end.ch)
        );
        if (vscodeRange.contains(position)) {
          return thread;
        }
      }
    }
    return undefined;
  }

  private getDocUuidFromUri(docUri: string): string | undefined {
    try {
      const uri = vscode.Uri.parse(docUri);
      return getFileUuid(uri.fsPath);
    } catch {
      return undefined;
    }
  }

  private findThreadPositionInMd(mdContent: string, threadId: string): number | undefined {
    const lines = mdContent.split('\n');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();

      // Look for thread title line, format: "## Comment Thread {threadId}" or "## {threadId}"
      if (line.startsWith('## ')) {
        const titleContent = line.substring(3).trim();

        // Check if matching current thread ID
        if (titleContent === `注解线程 ${threadId}` || titleContent === `Comment Thread ${threadId}` || titleContent === threadId) {
          return i;
        }

        // Handle cases potentially containing "Comment Thread" or "注解线程" prefix
        if (titleContent.startsWith('注解线程 ') || titleContent.startsWith('Comment Thread ')) {
          const prefix = titleContent.startsWith('注解线程 ') ? '注解线程 ' : 'Comment Thread ';
          const extractedId = titleContent.substring(prefix.length).trim();
          if (extractedId === threadId) {
            return i;
          }
        }
      }
    }

    return undefined;
  }
}

/**
 * Register Comment Definition Jump Provider
 */
export function registerCommentDefinitionProvider(context: vscode.ExtensionContext): CommentDefinitionProvider {
  const provider = new CommentDefinitionProvider();

  const disposable = vscode.languages.registerDefinitionProvider(
    { scheme: 'file' },
    provider
  );

  context.subscriptions.push(disposable);
  return provider;
}
