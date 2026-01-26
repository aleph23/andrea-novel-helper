/*
 * @Author: AndreaFrederica andreafrederica@outlook.com
 * @Date: 2025-09-12 07:34:04
 * @LastEditors: AndreaFrederica andreafrederica@outlook.com
 * @LastEditTime: 2025-09-12 09:26:34
 * @FilePath: \andrea-novel-helper\src\comments\types.ts
 * @Description:This is the default setting, please set `customMade`, Open the koro file header to view the configuration Make settings: https://github.com/OBKoro1/koro1FileHeader/wiki/%E9%85%8D%E7%BD%AE
 */
import * as vscode from 'vscode';

export type CommentStatus = 'open' | 'resolved';

export interface CommentMessage {
  id: string;
  author: string;
  body: string;
  createdAt: number; // epoch ms
}

// Anchor supporting multi-line ranges
export interface CommentAnchor {
  // Support multiple ranges to achieve a many-to-one relationship
  ranges: { start: { line: number; ch: number }; end: { line: number; ch: number } }[];
  // Paragraph helper indices (best-effort)
  para?: { startIndex: number; endIndex: number }[];
  // Raw selected text at creation time (used for precise relocation)
  selTexts: string[];
  // Context window around selection for fuzzy rebind
  contexts: { before: string; after: string }[];
}

// New comment data structure, supports independent file storage
export interface CommentThreadData {
  id: string;
  status: CommentStatus;
  createdAt: number;
  updatedAt: number;
  docUuid: string; // Associated document UUID
  anchor: CommentAnchor;
  // Comment content is now stored in independent MD files
  contentFile: string; // Relative path to the MD file
  messages: CommentMessage[];
}

// Document-level comment index
export interface CommentDocumentIndex {
  version: string;
  docUuid: string;
  threadIds: string[]; // List of comment IDs associated with this document
}

// Independent comment metadata file
export interface CommentMetadata {
  version: string;
  id: string;
  status: CommentStatus;
  createdAt: number;
  updatedAt: number;
  docUuid: string;
  anchor: CommentAnchor;
  contentFile: string; // Corresponding MD file name
  messages: CommentMessage[];
  deleted?: boolean; // Soft delete flag, true means deleted
}

export function rangeToVSCodeRange(r: { start: { line: number; ch: number }; end: { line: number; ch: number } }): vscode.Range {
  return new vscode.Range(new vscode.Position(r.start.line, r.start.ch), new vscode.Position(r.end.line, r.end.ch));
}

export function vscodeRangeToAnchorRange(r: vscode.Range): CommentAnchor['ranges'][0] {
  return {
    start: { line: r.start.line, ch: r.start.character },
    end: { line: r.end.line, ch: r.end.character },
  };
}
