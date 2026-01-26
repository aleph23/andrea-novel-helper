import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { v4 as uuidv4 } from 'uuid';
import { CommentDocumentIndex, CommentThreadData, CommentMetadata, vscodeRangeToAnchorRange } from './types';
import { getFileUuid } from '../utils/tracker/globalFileTracking';
import { MdCommentStorage } from './mdStorage';

const VERSION = '2.0'; // Upgrade version number

type SaveState = { timer?: NodeJS.Timeout; last?: string };
const saveStateByDoc = new Map<string, SaveState>();
const saveStateByComment = new Map<string, SaveState>();

function getWsRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function ensureDir(p: string) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

function commentsDir(): string | undefined {
  const ws = getWsRoot();
  if (!ws) return undefined;
  const dir = path.join(ws, 'novel-helper', 'comments');
  ensureDir(dir);
  return dir;
}

function commentsDataDir(): string | undefined {
  const dir = commentsDir();
  if (!dir) return undefined;
  const dataDir = path.join(dir, 'data');
  ensureDir(dataDir);
  return dataDir;
}

function commentsContentDir(): string | undefined {
  const dir = commentsDir();
  if (!dir) return undefined;
  const contentDir = path.join(dir, 'content');
  ensureDir(contentDir);
  return contentDir;
}

export function getDocUuidForDocument(doc: vscode.TextDocument): string | undefined {
  try {
    const filePath = doc.uri.fsPath;
    const uuid = getFileUuid(filePath);
    return uuid || undefined;
  } catch {
    return undefined;
  }
}

// Document index file path
function indexFilePathForUuid(docUuid: string): string | undefined {
  const dir = commentsDir();
  if (!dir) return undefined;
  return path.join(dir, `${docUuid}.json`);
}

// Comment metadata file path
function metadataFilePathForComment(commentId: string): string | undefined {
  const dir = commentsDataDir();
  if (!dir) return undefined;
  return path.join(dir, `${commentId}.json`);
}

// Comment content file path
function contentFilePathForComment(commentId: string): string | undefined {
  const dir = commentsContentDir();
  if (!dir) return undefined;
  return path.join(dir, `${commentId}.md`);
}

// Get the corresponding md file path for the document
function mdFilePathForDocument(docUuid: string): string | undefined {
  const dir = commentsContentDir();
  if (!dir) return undefined;
  return path.join(dir, `${docUuid}.md`);
}

// Load comment index for document
export async function loadCommentIndex(docUuid: string): Promise<CommentDocumentIndex> {
  const fp = indexFilePathForUuid(docUuid);
  if (!fp) { throw new Error('No workspace'); }
  if (!fs.existsSync(fp)) {
    return { version: VERSION, docUuid, threadIds: [] };
  }
  try {
    const txt = fs.readFileSync(fp, 'utf8');
    const data = JSON.parse(txt) as CommentDocumentIndex;
    if (!data.version) data.version = VERSION;
    if (!Array.isArray(data.threadIds)) data.threadIds = [];
    return data;
  } catch {
    return { version: VERSION, docUuid, threadIds: [] };
  }
}

// Load metadata for a single comment
export async function loadCommentMetadata(commentId: string): Promise<CommentMetadata | null> {
  const fp = metadataFilePathForComment(commentId);
  if (!fp || !fs.existsSync(fp)) return null;
  try {
    const txt = fs.readFileSync(fp, 'utf8');
    const data = JSON.parse(txt) as CommentMetadata;
    if (!data.version) data.version = VERSION;
    return data;
  } catch {
    return null;
  }
}

// Load comment content
export async function loadCommentContent(commentId: string): Promise<string> {
  const fp = contentFilePathForComment(commentId);
  if (!fp || !fs.existsSync(fp)) return '';
  try {
    return fs.readFileSync(fp, 'utf8');
  } catch {
    return '';
  }
}

// Load all comment data for a document (compatibility interface)
export async function loadComments(docUuid: string): Promise<CommentThreadData[]> {
  // Try loading from md file first
  const mdFilePath = mdFilePathForDocument(docUuid);
  if (mdFilePath && fs.existsSync(mdFilePath)) {
    return loadCommentsFromMd(docUuid);
  }

  // Fallback to original JSON format loading
  const index = await loadCommentIndex(docUuid);
  const threads: CommentThreadData[] = [];

  for (const threadId of index.threadIds) {
    const metadata = await loadCommentMetadata(threadId);
    if (metadata && !metadata.deleted) { // Filter out deleted comments
      const thread: CommentThreadData = {
        id: metadata.id,
        status: metadata.status,
        createdAt: metadata.createdAt,
        updatedAt: metadata.updatedAt,
        docUuid: metadata.docUuid,
        anchor: metadata.anchor,
        contentFile: metadata.contentFile,
        messages: metadata.messages
      };
      threads.push(thread);
    }
  }

  return threads;
}

// Load comments from md file
export async function loadCommentsFromMd(docUuid: string): Promise<CommentThreadData[]> {
  const mdFilePath = mdFilePathForDocument(docUuid);
  if (!mdFilePath) return [];

  const parsed = MdCommentStorage.readMdFile(mdFilePath);
  const threads: CommentThreadData[] = [];

  for (const mdThread of parsed.threads) {
    // Try to load full information from JSON metadata file
    const metadata = await loadCommentMetadata(mdThread.threadId);
    if (metadata) {
      const thread: CommentThreadData = {
        id: metadata.id,
        status: metadata.status,
        createdAt: metadata.createdAt,
        updatedAt: metadata.updatedAt,
        docUuid: metadata.docUuid,
        anchor: metadata.anchor,
        contentFile: metadata.contentFile,
        messages: MdCommentStorage.toCommentMessages(mdThread)
      };
      threads.push(thread);
    }
  }

  return threads;
}

// Save document index
export async function saveCommentIndex(index: CommentDocumentIndex): Promise<void> {
  const fp = indexFilePathForUuid(index.docUuid);
  if (!fp) return;
  const key = index.docUuid;
  let st = saveStateByDoc.get(key);
  if (!st) { st = {}; saveStateByDoc.set(key, st); }
  const text = JSON.stringify(index, null, 2);
  if (st.last === text) return; // skip identical writes
  st.last = text;
  if (st.timer) clearTimeout(st.timer);

  // Save immediately without delay
  try {
    fs.writeFileSync(fp, text, 'utf8');
  } catch (err) {
    console.error('Failed to save comment index:', err);
  }
}

// Save comment metadata
export async function saveCommentMetadata(metadata: CommentMetadata): Promise<void> {
  const fp = metadataFilePathForComment(metadata.id);
  if (!fp) return;
  const key = metadata.id;
  let st = saveStateByComment.get(key);
  if (!st) { st = {}; saveStateByComment.set(key, st); }
  const text = JSON.stringify(metadata, null, 2);
  if (st.last === text) return; // skip identical writes
  st.last = text;
  if (st.timer) clearTimeout(st.timer);

  // Save immediately without delay
  try {
    fs.writeFileSync(fp, text, 'utf8');
  } catch (err) {
    console.error('Failed to save comment metadata:', err);
  }
}

// Save comment content
export async function saveCommentContent(commentId: string, content: string): Promise<void> {
  const fp = contentFilePathForComment(commentId);
  if (!fp) return;
  try {
    fs.writeFileSync(fp, content, 'utf8');
  } catch { /* ignore */ }
}

// Save annotation to md file
export async function saveCommentToMd(docUuid: string, threadId: string, message: { id: string; author: string; createdAt: number; content: string }): Promise<void> {
  const mdFilePath = mdFilePathForDocument(docUuid);
  if (!mdFilePath) return;

  try {
    MdCommentStorage.addOrUpdateMessage(mdFilePath, threadId, message);
  } catch (error) {
    console.error('Failed to save comment to md file:', error);
  }
}

// Remove annotation message from md file
export async function removeCommentFromMd(docUuid: string, threadId: string, messageId: string): Promise<void> {
  const mdFilePath = mdFilePathForDocument(docUuid);
  if (!mdFilePath) return;

  try {
    MdCommentStorage.removeMessage(mdFilePath, threadId, messageId);
  } catch (error) {
    console.error('Failed to remove comment from md file:', error);
  }
}

// Remove all entries of a thread from md file
export async function removeThreadFromMd(docUuid: string, threadId: string): Promise<void> {
  const mdFilePath = mdFilePathForDocument(docUuid);
  if (!mdFilePath) return;

  try {
    MdCommentStorage.removeThread(mdFilePath, threadId);
  } catch (error) {
    console.error('Failed to remove thread from md file:', error);
  }
}

/**
 * Bind the specified comment thread to a new document (by overwriting docUuid)
 * - Remove the thread from the old document index
 * - Add the thread to the new document index
 * - Update docUuid in the thread metadata
 * - Migrate Markdown content from the old document file to the new document file
 */
export async function rebindThreadToDocument(threadId: string, newDocUuid: string): Promise<{ success: boolean; oldDocUuid?: string }>
{
  const metadata = await loadCommentMetadata(threadId);
  if (!metadata) {
    return { success: false };
  }

  const oldDocUuid = metadata.docUuid;
  if (!newDocUuid || oldDocUuid === newDocUuid) {
    return { success: false, oldDocUuid };
  }

  try {
    // 1) Remove from old index
    try {
      const oldIndex = await loadCommentIndex(oldDocUuid);
      oldIndex.threadIds = (oldIndex.threadIds || []).filter(id => id !== threadId);
      await saveCommentIndex(oldIndex);
    } catch {/* ignore */}

    // 2) Add to new index
    try {
      const newIndex = await loadCommentIndex(newDocUuid);
      const set = new Set(newIndex.threadIds || []);
      set.add(threadId);
      newIndex.docUuid = newDocUuid;
      newIndex.threadIds = Array.from(set);
      await saveCommentIndex(newIndex);
    } catch {/* ignore */}

    // 3) Migrate MD content: remove the thread from the old document first, then write all messages to the new document
    try {
      // Remove thread from old document
      await removeThreadFromMd(oldDocUuid, threadId);

      // Write all messages of the thread to the new document
      const msgs = metadata.messages || [];
      for (const m of msgs) {
        await saveCommentToMd(newDocUuid, threadId, {
          id: m.id || threadId,
          author: m.author || 'Unknown',
          createdAt: m.createdAt || metadata.createdAt,
          content: m.body || ''
        });
      }
    } catch {/* ignore */}

    // 4) Update docUuid in metadata
    metadata.docUuid = newDocUuid;
    metadata.updatedAt = Date.now();
    await saveCommentMetadata(metadata);

    return { success: true, oldDocUuid };
  } catch (err) {
    console.error('rebindThreadToDocument failed:', err);
    return { success: false, oldDocUuid };
  }
}

/**
 * Migrate all comments under a document to another document (overwriting docUuid for all threads)
 * - Merge indices: old -> new
 * - Update docUuid in all thread metadata
 * - Merge/rename MD content files
 */
export async function rebindAllThreadsToDocument(oldDocUuid: string, newDocUuid: string): Promise<{ success: boolean; moved: number }>
{
  if (!oldDocUuid || !newDocUuid || oldDocUuid === newDocUuid) {
    return { success: false, moved: 0 };
  }

  try {
    const oldIndex = await loadCommentIndex(oldDocUuid);
    const newIndex = await loadCommentIndex(newDocUuid);

    const oldIds = Array.isArray(oldIndex.threadIds) ? oldIndex.threadIds.slice() : [];
    const newSet = new Set<string>(Array.isArray(newIndex.threadIds) ? newIndex.threadIds : []);

    // 1) Update metadata docUuid and save for each thread
    for (const tid of oldIds) {
      const meta = await loadCommentMetadata(tid);
      if (!meta) continue;
      meta.docUuid = newDocUuid;
      meta.updatedAt = Date.now();
      await saveCommentMetadata(meta);
      newSet.add(tid);
    }

    // 2) Save new/old index
    newIndex.docUuid = newDocUuid;
    newIndex.threadIds = Array.from(newSet);
    await saveCommentIndex(newIndex);

    oldIndex.threadIds = [];
    await saveCommentIndex(oldIndex);
    // If the old document has no more threads, clean up its index file to avoid "residual empty files"
    try {
      const oldIdxPath = indexFilePathForUuid(oldDocUuid);
      if (oldIdxPath && fs.existsSync(oldIdxPath)) {
        fs.unlinkSync(oldIdxPath);
      }
    } catch { /* ignore */ }

    // 3) Merge/transfer MD files
    try {
      const oldMd = mdFilePathForDocument(oldDocUuid);
      const newMd = mdFilePathForDocument(newDocUuid);
      if (oldMd && newMd) {
        const oldExists = fs.existsSync(oldMd);
        if (oldExists) {
          const newExists = fs.existsSync(newMd);
          if (!newExists) {
            // Faster migration by direct renaming
            try { fs.renameSync(oldMd, newMd); }
            catch {
              // Fallback: read/write copy
              try {
                const parsed = MdCommentStorage.readMdFile(oldMd);
                MdCommentStorage.writeMdFile(newMd, parsed.preamble, parsed.threads, parsed.otherSections);
                fs.unlinkSync(oldMd);
              } catch {/* ignore */}
            }
          } else {
            // Merge threads from both files
            try {
              const oldParsed = MdCommentStorage.readMdFile(oldMd);
              const newParsed = MdCommentStorage.readMdFile(newMd);
              const existing = new Set(newParsed.threads.map(t => t.threadId));
              for (const t of oldParsed.threads) {
                if (!existing.has(t.threadId)) {
                  newParsed.threads.push(t);
                }
              }
              MdCommentStorage.writeMdFile(newMd, newParsed.preamble || oldParsed.preamble, newParsed.threads, newParsed.otherSections);
              try { fs.unlinkSync(oldMd); } catch {/* ignore */}
            } catch {/* ignore */}
          }
        }
      }
    } catch {/* ignore */}

    return { success: true, moved: oldIds.length };
  } catch (err) {
    console.error('rebindAllThreadsToDocument failed:', err);
    return { success: false, moved: 0 };
  }
}

// addThread function supporting multiple selection ranges
export async function addThread(
  doc: vscode.TextDocument,
  selections: vscode.Selection[],
  initialBody: string,
  author: string
): Promise<CommentThreadData | undefined> {
  const docUuid = getDocUuidForDocument(doc);
  if (!docUuid) {
    vscode.window.showWarningMessage(vscode.l10n.t('Current file has no UUID (may not be tracked).'));
    return undefined;
  }

  const fullText = doc.getText();
  const ranges = [];
  const selTexts = [];
  const contexts = [];
  const paras = [];

  // Handle multiple selection ranges
  for (const selection of selections) {
    const beforeCtx = (() => {
      const startOffset = doc.offsetAt(selection.start);
      return fullText.slice(Math.max(0, startOffset - 64), startOffset);
    })();
    const afterCtx = (() => {
      const endOffset = doc.offsetAt(selection.end);
      return fullText.slice(endOffset, Math.min(fullText.length, endOffset + 64));
    })();
    const selText = doc.getText(selection);

    ranges.push(vscodeRangeToAnchorRange(new vscode.Range(selection.start, selection.end)));
    selTexts.push(selText);
    contexts.push({ before: beforeCtx, after: afterCtx });
    paras.push(paragraphIndexOfRange(doc, selection));
  }

  const now = Date.now();
  const commentId = uuidv4();
  const contentFile = `${commentId}.md`;

  // Create comment metadata
  const metadata: CommentMetadata = {
    version: VERSION,
    id: commentId,
    status: 'open',
    createdAt: now,
    updatedAt: now,
    docUuid,
    anchor: {
      ranges,
      para: paras,
      selTexts,
      contexts
    },
    contentFile,
    messages: [{ id: uuidv4(), author, body: initialBody, createdAt: now }]
  };

  // Create comment thread data
  const thread: CommentThreadData = {
    id: commentId,
    status: 'open',
    createdAt: now,
    updatedAt: now,
    docUuid,
    anchor: metadata.anchor,
    contentFile,
    messages: metadata.messages
  };

  // Save comment metadata and content
  await saveCommentMetadata(metadata);
  await saveCommentContent(commentId, initialBody);

  // Also save to md file
  await saveCommentToMd(docUuid, commentId, {
    id: commentId,
    author: author,
    createdAt: now,
    content: initialBody
  });

  // Update document index
  const index = await loadCommentIndex(docUuid);
  index.threadIds.push(commentId);
  await saveCommentIndex(index);

  return thread;
}

// addThread function compatible with single selection
export async function addSingleThread(
  doc: vscode.TextDocument,
  selection: vscode.Selection,
  initialBody: string,
  author: string
): Promise<CommentThreadData | undefined> {
  return addThread(doc, [selection], initialBody, author);
}

// Update comment thread
export async function updateThread(commentId: string, updater: (metadata: CommentMetadata) => void): Promise<CommentMetadata | null> {
  const metadata = await loadCommentMetadata(commentId);
  if (!metadata) return null;

  const oldMessages = [...(metadata.messages || [])];
  updater(metadata);
  metadata.updatedAt = Date.now();
  await saveCommentMetadata(metadata);

  // If message content changes, update md file as well
  const newMessages = metadata.messages || [];
  if (newMessages.length > 0 && JSON.stringify(oldMessages) !== JSON.stringify(newMessages)) {
    const latestMessage = newMessages[newMessages.length - 1];
    await saveCommentToMd(metadata.docUuid, commentId, {
      id: latestMessage.id || commentId,
      author: latestMessage.author || 'Unknown',
      createdAt: latestMessage.createdAt || metadata.createdAt,
      content: latestMessage.body || ''
    });
  }

  return metadata;
}

// Delete comment
export async function deleteThread(commentId: string): Promise<void> {
  const metadata = await loadCommentMetadata(commentId);
  if (!metadata) return;

  // Soft delete: mark as deleted instead of physical deletion
  metadata.deleted = true;
  metadata.updatedAt = Date.now();
  await saveCommentMetadata(metadata);

  // Remove annotation from md file (maintains original behavior)
  await removeThreadFromMd(metadata.docUuid, commentId);
}

// Physically delete comments marked as deleted (garbage collection)
export async function permanentlyDeleteThread(commentId: string): Promise<void> {
  const metadata = await loadCommentMetadata(commentId);
  if (!metadata || !metadata.deleted) return;

  // Remove from document index
  const index = await loadCommentIndex(metadata.docUuid);
  index.threadIds = index.threadIds.filter(id => id !== commentId);
  await saveCommentIndex(index);

  // Delete metadata and content files
  const metadataPath = metadataFilePathForComment(commentId);
  const contentPath = contentFilePathForComment(commentId);

  try {
    if (metadataPath && fs.existsSync(metadataPath)) {
      fs.unlinkSync(metadataPath);
    }
    if (contentPath && fs.existsSync(contentPath)) {
      fs.unlinkSync(contentPath);
    }
  } catch { /* ignore */ }
}

// Garbage collection: clean up all comments marked as deleted
export async function garbageCollectDeletedComments(docUuid?: string): Promise<{ deletedCount: number; commentIds: string[] }> {
  const deletedComments: string[] = [];

  if (docUuid) {
    // Clean up deleted comments for specified document
    const index = await loadCommentIndex(docUuid);
    for (const threadId of index.threadIds) {
      const metadata = await loadCommentMetadata(threadId);
      if (metadata && metadata.deleted) {
        await permanentlyDeleteThread(threadId);
        deletedComments.push(threadId);
      }
    }
  } else {
    // Clean up deleted comments for all documents
    const dataDir = commentsDataDir();
    if (!dataDir || !fs.existsSync(dataDir)) {
      return { deletedCount: 0, commentIds: [] };
    }

    const files = fs.readdirSync(dataDir);
    for (const file of files) {
      if (file.endsWith('.json')) {
        const commentId = file.replace('.json', '');
        const metadata = await loadCommentMetadata(commentId);
        if (metadata && metadata.deleted) {
          await permanentlyDeleteThread(commentId);
          deletedComments.push(commentId);
        }
      }
    }
  }

  return { deletedCount: deletedComments.length, commentIds: deletedComments };
}

// Restore deleted comment
export async function restoreDeletedThread(commentId: string): Promise<boolean> {
  const metadata = await loadCommentMetadata(commentId);
  if (!metadata || !metadata.deleted) return false;

  // Remove delete flag
  metadata.deleted = false;
  metadata.updatedAt = Date.now();
  await saveCommentMetadata(metadata);

  return true;
}

// updateThread function compatible with old interface
export async function updateThreadsByDoc(docUuid: string, updater: (threads: CommentThreadData[]) => void): Promise<CommentThreadData[]> {
  const threads = await loadComments(docUuid);
  const oldThreads = JSON.parse(JSON.stringify(threads)); // deep copy to save original state
  updater(threads);

  // Save all updated threads
  for (const thread of threads) {
    const metadata = await loadCommentMetadata(thread.id);
    if (metadata) {
      const oldThread = oldThreads.find((t: CommentThreadData) => t.id === thread.id);
      metadata.status = thread.status;
      metadata.updatedAt = thread.updatedAt;
      metadata.messages = thread.messages || [];
      metadata.anchor = thread.anchor;
      await saveCommentMetadata(metadata);

      // If message content changes, update md file as well
      if (oldThread && JSON.stringify(oldThread.messages) !== JSON.stringify(thread.messages)) {
        // First delete all old entries of the thread
        await removeThreadFromMd(docUuid, thread.id);

        const messages = thread.messages || [];
        // Save all messages to md file
        for (const message of messages) {
          await saveCommentToMd(docUuid, thread.id, {
            id: message.id || thread.id,
            author: message.author || 'Unknown',
            createdAt: message.createdAt || thread.createdAt,
            content: message.body || ''
          });
        }
      }
    }
  }

  // Update document index
  const index = await loadCommentIndex(docUuid);
  index.threadIds = threads.map(t => t.id);
  await saveCommentIndex(index);

  return threads;
}

export function paragraphIndexOfRange(doc: vscode.TextDocument, sel: vscode.Selection): { startIndex: number; endIndex: number } {
  // Simple paragraph splitting: split by empty lines
  const lines = new Array<number>();
  for (let i = 0; i < doc.lineCount; i++) lines.push(i);
  const paraBreak = (ln: number) => /^[\s\t]*$/.test(doc.lineAt(ln).text);
  const toParaIdx = (ln: number) => {
    let idx = 0;
    for (let i = 0; i <= ln && i < doc.lineCount; i++) {
      if (i === 0) { idx = 0; continue; }
      if (paraBreak(i - 1)) idx++;
    }
    return idx;
  };
  const s = toParaIdx(sel.start.line);
  const e = toParaIdx(sel.end.line);
  return { startIndex: s, endIndex: e };
}
