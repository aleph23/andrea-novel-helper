/**
 * Retrieve full FileMetadata for a file (prioritizes cache, integrates with GitGuard to determine usability, refreshes automatically on change).
 * Returns FileMetadata or null.
 */

import { fileTrackingDatabase } from '../tracker/fileTrackingData';
import { Worker } from 'worker_threads';
import * as os from 'os';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { countAndAnalyze } from '../utils';
import { TextStats } from './wordCountCore';
import { GitGuard } from '../Git/gitGuard';
import path from 'path';
interface Pending { resolve: (v: RichCountResult) => void; reject: (e: any) => void; }

// "Rich result" type returned by the counter
type RichCountResult = {
  stats: TextStats;
  mtime?: number;
  size?: number;
  hash?: string; // sha256 (reused from FileMetadata.hash if unchanged; returned by worker on recalculation)
};

let theContext: vscode.ExtensionContext | undefined;

export let persistentCacheClientObject: PersistentCacheClient | undefined = undefined;

interface WorkerInfo {
  worker: Worker;
  ready: boolean;
  queue: Array<{ id: number; filePath: string }>;
}

import { FileMetadata } from '../tracker/fileTrackingData';
type PCMeta = (FileMetadata & {
  /** Runtime overlay: Content hash (from statistics worker) */
  contentHash?: string;
  /** Runtime overlay: File size (from stat or worker) */
  size?: number;
}) | null;

/** Paths that bypass GitGuard (validated using mtime/size only) */
function shouldBypassGitGuard(filePath: string): boolean {
  const parts = path.resolve(filePath).split(path.sep).map(s => s.toLowerCase());
  // Any file within a .git directory
  if (parts.includes('.git')) { return true; }
  // Any file within the novel-helper/.anh-fsdb directory
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] === 'novel-helper' && parts[i + 1] === '.anh-fsdb') { return true; }
  }
  return false;
}

/** Normalize case (Windows is case-insensitive) */
function normCase(p: string) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/** Robust check for "located within current workspace" (safe for case and separators) */
function isUnderWorkspace(absPath: string): boolean {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (!folders.length) { return false; }
  const target = normCase(path.resolve(absPath));
  return folders.some(f => {
    const root = normCase(path.resolve(f.uri.fsPath));
    return target === root || target.startsWith(root + path.sep);
  });
}

export async function getFileMetadataFromCache(filePath: string): Promise<FileMetadata | null> {
  // Check if file is in current workspace
  const abs = path.resolve(filePath);
  if (!isUnderWorkspace(abs)) { return null; }
  filePath = abs;

  if (!persistentCacheClientObject) { return null; }
  let meta: PCMeta = null;
  try { meta = persistentCacheClientObject.getMetaFromCache(filePath); } catch { meta = null; }

  const asyncWordCounter = getAsyncWordCounter();
  // Check if cache can be used directly when GitGuard is present
  // if ((asyncWordCounter as any).gitGuard) {
  //   let needRecount = true;
  //   try { needRecount = await (asyncWordCounter as any).gitGuard.shouldCountByGitOnly(vscode.Uri.file(filePath)); }
  //   catch { needRecount = true; }
  //   if (!needRecount && meta) {
  //     return meta;
  //   }
  //    // Git determines recalculation is needed or cache has no data, go to worker (re-read shard)
  //   meta = await persistentCacheClientObject.getMeta(filePath);
  //   if (meta) {
  //     return meta;
  //   }
  //   return null;
  // }
  if ((asyncWordCounter as any).gitGuard && !shouldBypassGitGuard(filePath)) {
    let needRecount = true;
    const uri = vscode.Uri.file(filePath);
    const guard = (asyncWordCounter as any).gitGuard as GitGuard;

    try { needRecount = await guard.shouldCountByGitOnly(uri); }
    catch { needRecount = true; }

    if (!needRecount && meta) {
      // Unchanged: return if memory hit; otherwise read from shard, validating mtime/size
      if (meta) { return meta; }
      const fromShard = await persistentCacheClientObject.getMeta(filePath);
      if (fromShard) {
        const st = await fs.promises.stat(filePath).catch(() => null);
        if (st && fromShard.mtime === st.mtimeMs && (fromShard.size === undefined || fromShard.size === st.size)) {
          return fromShard;
        }
      }
      return null; // Force recalculation if validation fails
    }

    // Recalculation needed: do not return stale shard; trigger recalculation upstream
    return null;
  }

  // No GitGuard: continue with mtime validation
  if (meta?.mtime !== undefined) {
    try {
      const st = await fs.promises.stat(filePath);
      if (st && st.mtimeMs === meta.mtime) { return meta; }
    } catch { /* ignore */ }
  }

  // No cache or redesign needed: go to shard
  meta = await persistentCacheClientObject.getMeta(filePath);
  if (meta) {
    return meta;
  }
  return null;
}

class PersistentCacheClient {
  // Cache buckets, UUID set for read shards
  private loadedUuidSet = new Set<string>();
  private totalCacheCount = 0;

  private worker: Worker | null = null;
  private ready = false;
  private seq = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();

  // --- Index/Cache State (managed by manager) ---
  private WORKSPACE_ROOT = '';
  private DB_DIR = '';
  private INDEX_PATH = '';
  private NORMALIZE_CASE = process.platform === 'win32';

  // Only read once (even on failure)
  private indexLoadOnce: Promise<void> | null = null;

  private pathToUuid = new Map<string, string>();     // normPath -> uuid
  private metaCache = new Map<string, PCMeta>();      // 'meta:'+normPath -> meta
  private inflight = new Map<string, Promise<PCMeta>>();

  public allCacheLoaded: boolean = false; // Flag set to true after all shards are loaded

  constructor(private ctx: vscode.ExtensionContext) { }
  private runtimeOverlay = new Map<string, { contentHash?: string; size?: number }>();

  public injectRuntimeOverlay(filePath: string, overlay: { contentHash?: string; size?: number }) {
    const norm = this.normFs(filePath);
    const prev = this.runtimeOverlay.get(norm) || {};
    const merged = { ...prev, ...overlay };
    this.runtimeOverlay.set(norm, merged);

    // Merge overlay and update metaCache if entry exists
    const cacheKey = 'meta:' + norm;
    const base = this.metaCache.get(cacheKey);
    if (base) {
      this.metaCache.set(cacheKey, { ...(base as FileMetadata), ...merged } as PCMeta);
    }
  }


  // --- Basic Worker Communication ---
  private waitForReady(): Promise<void> {
    if (this.ready) { return Promise.resolve(); }
    return new Promise((resolve) => {
      const tick = () => (this.ready ? resolve() : setTimeout(tick, 10));
      tick();
    });
  }

  private async ensureWorker(): Promise<void> {
    if (this.worker) { return; }
    const wpath = vscode.Uri.joinPath(this.ctx.extensionUri, 'out', 'workers', 'persistentCache.worker.js');
    const w = new Worker(wpath.fsPath);
    this.worker = w;

    w.on('message', (m: any) => {
      if (m?.type === 'ready') { this.ready = true; return; }
      const id = m?.id;
      if (!id || !this.pending.has(id)) { return; }
      const { resolve, reject } = this.pending.get(id)!;
      this.pending.delete(id);

      if (m.type === 'readJsonResult') { resolve(m.result ?? null); }
      else if (m.type === 'statResult') { resolve(m.stat ?? null); }
      else if (m.type === 'error') { reject(new Error(String(m.error || 'pcache worker error'))); }
      else { resolve(m); }
    });

    w.on('error', () => { this.ready = false; });

    w.postMessage({ type: 'init' });
    await this.waitForReady();
  }

  private callRaw(type: string, payload: any): Promise<any> {
    if (!this.worker) { throw new Error('pcache worker not inited'); }
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ type, id, ...payload });
    });
  }

  private readJsonViaWorker(file: string): Promise<FileMetadata | null> {
    return this.callRaw('readJson', { file }) as Promise<FileMetadata | null>;
  }

  // --- Normalization/Path Utilities ---
  private normFs(p: string): string {
    const abs = path.resolve(p).replace(/\\/g, '/');
    return this.NORMALIZE_CASE ? abs.toLowerCase() : abs;
  }

  private absFromIndexKey(p: string): string {
    const localish = p.replace(/\//g, path.sep);
    // Use absolute path (including Windows drive or UNC) directly
    if (path.isAbsolute(localish) || /^[a-z]:[\\/]/i.test(localish) || localish.startsWith('\\\\')) {
      return path.resolve(localish);
    }
    // Relative key: construct absolute path from WORKSPACE_ROOT
    return path.resolve(path.join(this.WORKSPACE_ROOT, localish));
  }

  private shardPathOfUuid(uuid: string): string {
    const prefix = uuid.slice(0, 2);
    return path.join(this.DB_DIR, prefix, `${uuid}.json`);
  }

  // --- Index Management: Read Only Once ---
  private async ensureInited(): Promise<void> {
    await this.ensureWorker();

    if (!this.WORKSPACE_ROOT) {
      this.WORKSPACE_ROOT = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
      this.DB_DIR = path.join(this.WORKSPACE_ROOT, 'novel-helper', '.anh-fsdb');
      this.INDEX_PATH = path.join(this.DB_DIR, 'index.json');
      this.NORMALIZE_CASE = process.platform === 'win32';
    }

    if (!this.indexLoadOnce) {
      this.indexLoadOnce = this.loadIndexOnce();
    }
    await this.indexLoadOnce;

    // Count total cached entries (shards)
    this.totalCacheCount = this.pathToUuid.size;
  }

  private async loadIndexOnce(): Promise<void> {
    try {
      const buf = await fs.promises.readFile(this.INDEX_PATH);
      const idx = JSON.parse(buf.toString('utf8'));
      const entries = idx?.entries || idx?.files || [];
      if (Array.isArray(entries)) {
        for (const ent of entries) {
          if (!ent || typeof ent !== 'object') { continue; }
          const u = (ent as any).u; const p = (ent as any).p;
          if (typeof u === 'string' && typeof p === 'string') {
            const abs = this.absFromIndexKey(p);
            this.pathToUuid.set(this.normFs(abs), u);
          }
        }
      }
      // On success, flag is complete; no retry needed
    } catch {
      // index.json missing or parse failed: accept empty mapping, no retry
    }
  }

  // --- Read Shard Meta (file read by worker; full caching) ---
  // Prioritize cache hits before shard reads
  private async readMetaByUuid(uuid: string): Promise<PCMeta> {
    // Check cache first
    for (const [key, meta] of this.metaCache.entries()) {
      if (meta && meta.uuid === uuid) {
        return meta;
      }
    }
    // Read shard if not cached
    const p = this.shardPathOfUuid(uuid);
    const j = await this.readJsonViaWorker(p).catch(() => null);
    if (!j) { return null; }
    // Record read shard UUID for deduplication
    if (!this.loadedUuidSet.has(uuid)) {
      this.loadedUuidSet.add(uuid);
    }
    // Shard storage uses relative keys: convert to absolute on load (cross-platform safe)
    if (j && typeof j.filePath === 'string') {
      j.filePath = this.absFromIndexKey(j.filePath);
    }

    return j;
  }

  // Fetch directly from cache (without shard read)
  public getMetaFromCache(filePath: string): PCMeta {
    const norm = this.normFs(filePath);
    const cacheKey = 'meta:' + norm;
    let base = this.metaCache.get(cacheKey) ?? null;
    // Legacy cache might use relative keys: convert on read for consistency
    if (base && typeof (base as FileMetadata).filePath === 'string') {
      const fp = (base as FileMetadata).filePath;
      if (!path.isAbsolute(fp) && !/^[a-z]:[\\/]/i.test(fp)) {
        (base as FileMetadata).filePath = this.absFromIndexKey(fp);
      }
    }

    const ovr = this.runtimeOverlay.get(norm);
    return base && ovr ? ({ ...(base as FileMetadata), ...ovr } as PCMeta) : base;
  }

  // Check if all cache entries have been loaded
  public isAllCacheLoaded(): boolean {
    return this.loadedUuidSet.size >= this.totalCacheCount && this.totalCacheCount > 0;
  }


  // --- Public API: filePath -> Meta (cache + deduplication; miss returns null without scanning) ---
  async getMeta(filePath: string): Promise<PCMeta> {
    await this.ensureInited();

    const norm = this.normFs(filePath);
    const cacheKey = 'meta:' + norm;

    if (this.metaCache.has(cacheKey)) { return this.metaCache.get(cacheKey)!; }
    if (this.inflight.has(norm)) { return this.inflight.get(norm)!; }

    const work = (async () => {
      const uuid = this.pathToUuid.get(norm);
      if (!uuid) {
        this.metaCache.set(cacheKey, null);
        return null;
      }
      const meta = await this.readMetaByUuid(uuid);
      this.metaCache.set(cacheKey, meta);
      return meta;
    })();

    this.inflight.set(norm, work);
    try { return await work; } finally { this.inflight.delete(norm); }
  }

  dispose(): void {
    const w = this.worker;
    if (w) { try { w.terminate(); } catch { /* ignore */ } }
    this.worker = null;
    this.pending.forEach(p => p.reject(new Error('pcache disposed')));
    this.pending.clear();
    this.ready = false;

    this.metaCache.clear();
    this.pathToUuid.clear();
    this.loadedUuidSet.clear();
    this.totalCacheCount = 0;
    // Do not reset indexLoadOnce, maintaining "read only once" semantics
  }
}



class AsyncWordCounter {
  private workers: WorkerInfo[] = [];
  private maxWorkers = 1;
  private id = 0;
  private pending = new Map<number, Pending>();

  // pcache + gitGuard + concurrent deduplication
  private gitGuard?: GitGuard;
  private inflightByPath = new Map<string, Promise<RichCountResult>>();

  /** Inject context externally (called during activation) */
  setContext(ctx: vscode.ExtensionContext) {
    theContext = ctx;
    persistentCacheClientObject = new PersistentCacheClient(ctx);
  }
  /** Inject GitGuard externally */
  setGitGuard(guard: GitGuard) { this.gitGuard = guard; }


  private ensurePool() {
    if (this.workers.length) { return; }
    try {
      const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
      const user = cfg.get<number>('wordCount.maxWorkers', 0);
      const upper = cfg.get<number>('wordCount.maxWorkersUpperLimit', 8);
      const upperClamped = Math.max(1, Math.min(128, upper || 8));
      if (typeof user === 'number' && user > 0) {
        this.maxWorkers = Math.min(upperClamped, Math.max(1, user));
      } else {
        const auto = Math.max(1, Math.floor(os.cpus().length / 2) || 1);
        this.maxWorkers = Math.min(upperClamped, Math.min(4, auto));
      }
    } catch { this.maxWorkers = 1; }
    for (let i = 0; i < this.maxWorkers; i++) { this.spawnOne(i); }
  }

  private spawnOne(index: number) {
    if (theContext === undefined) {
      throw new Error('AsyncWordCounter context not set');
    }
    const workerPath = vscode.Uri.joinPath(theContext.extensionUri, 'out', 'workers', 'wordCountWorker.js');
    try {
      const worker = new Worker(workerPath.fsPath);
      const info: WorkerInfo = { worker, ready: false, queue: [] };
      worker.on('message', (msg: any) => this.onMessage(msg, info));
      worker.on('error', err => {
        console.warn('[AsyncWordCounter] worker error', index, err);
        info.ready = false;
        const rebound = info.queue.splice(0, info.queue.length);
        for (const t of rebound) { this.dispatchExisting(t.id, t.filePath); }
        try { worker.terminate(); } catch { /* ignore */ }
        setTimeout(() => this.spawnOne(index), 1000);
      });
      worker.on('exit', code => {
        info.ready = false;
        if (code !== 0) {
          console.warn('[AsyncWordCounter] worker exit code', code, 'respawn');
          setTimeout(() => this.spawnOne(index), 800);
        }
      });
      this.workers.push(info);
    } catch (e) {
      console.warn('[AsyncWordCounter] spawn failed', e);
    }
  }

  private onMessage(msg: any, info: WorkerInfo) {
    if (!msg) { return; }
    if (msg.type === 'ready') {
      info.ready = true;
      for (const q of info.queue.splice(0, info.queue.length)) {
        info.worker.postMessage({ type: 'count', id: q.id, filePath: q.filePath });
      }
    } else if (msg.type === 'countResult') {
      const p = this.pending.get(msg.id);
      if (!p) { return; }
      this.pending.delete(msg.id);
      if (msg.error) { p.reject(new Error(msg.error)); }
      else {
        // Support two worker payloads:
        // 1) Legacy: { stats }
        // 2) Modern: { stats, mtime, size, hash }
        const r: RichCountResult =
          (msg && typeof msg === 'object' && 'stats' in msg)
            ? { stats: msg.stats as TextStats, mtime: msg.mtime, size: msg.size, hash: msg.hash }
            : { stats: msg as TextStats };
        p.resolve(r);
      }
    }

  }

  private pickWorker(): WorkerInfo | null {
    if (!this.workers.length) { return null; }
    let best = this.workers[0];
    for (const w of this.workers) { if (w.queue.length < best.queue.length) { best = w; } }
    return best;
  }

  private dispatchExisting(id: number, filePath: string) {
    const w = this.pickWorker();
    if (!w) { return; }
    if (w.ready) { w.worker.postMessage({ type: 'count', id, filePath }); }
    else { w.queue.push({ id, filePath }); }
  }

  /** Optimization: read cache first, use Git to validate, otherwise dispatch to statistics worker */
  async countFile(filePath: string, knownStats?: { mtime: number; size: number }): Promise<RichCountResult> {
    // 新增：判断文件是否在当前工作区 Are we in the correct workspace?
    // 新：
    // 新：
    const abs = path.resolve(filePath);
    if (!isUnderWorkspace(abs)) {
      return { stats: { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 } };
    }
    filePath = abs;

    // Concurrent deduplication
    if (this.inflightByPath.has(filePath)) { return this.inflightByPath.get(filePath)!; }

    const work = (async () => {
      // Prioritize cache hits
      let meta: PCMeta = null;
      try { meta = persistentCacheClientObject ? persistentCacheClientObject.getMetaFromCache(filePath) : null; } catch { meta = null; }

      // // Inject meta into database on first read (write to files[uuid], sync pathToUuid)
      // if (meta && fileTrackingDatabase && meta.uuid) {
      //   try {
      //     // Only write if meta.uuid exists
      //     let uuid = fileTrackingDatabase.pathToUuid[filePath];
      //     if (!uuid) {
      //       uuid = meta.uuid;
      //       fileTrackingDatabase.pathToUuid[filePath] = uuid;
      //     }
      //     fileTrackingDatabase.files[uuid] = meta;
      //     fileTrackingDatabase.lastUpdated = Date.now();
      //   } catch { /* ignore */ }
      //   // Fallback: call setFileMetadata
      //   console.error('Data file corrupted, cannot inject into database');
      // }

      // Check if cache can be used directly when GitGuard is present
      if (this.gitGuard && !shouldBypassGitGuard(filePath)) {
        let needRecount = true;
        const uri = vscode.Uri.file(filePath);
        try { needRecount = await this.gitGuard.shouldCountByGitOnly(uri); }
        catch { needRecount = true; }

        // If Git indicates "unchanged," only trust cache if mtime/size also match
        if (!needRecount && meta?.wordCountStats) {
          let currentMtime = knownStats?.mtime;
          let currentSize = knownStats?.size;

          if (currentMtime === undefined || currentSize === undefined) {
             const st = await fs.promises.stat(filePath).catch(() => null);
             if (st) { currentMtime = st.mtimeMs; currentSize = st.size; }
          }

          if (currentMtime !== undefined && meta.mtime === currentMtime && (meta.size === undefined || meta.size === currentSize)) {
            return { stats: meta.wordCountStats, mtime: meta.mtime, size: meta.size, hash: meta.hash };
          }
          // File system out of sync -> enforce recalculation
          return this.recountViaWorkerOrFallback(filePath);
        }

        // Git requires recalculation or cache is insufficient: must dispatch worker, avoid pcache meta reuse
        const res = await this.recountViaWorkerOrFallback(filePath);
        // Sync size/hash back to pcache memory view using runtime overlay to avoid stale reads
        persistentCacheClientObject?.injectRuntimeOverlay(filePath, { size: res.size, contentHash: res.hash });
        return res;
      }


      // No GitGuard: continue using mtime validation
      if (meta?.mtime !== undefined && meta.wordCountStats) {
        try {
          let currentMtime = knownStats?.mtime;
          if (currentMtime === undefined) {
             const st = await fs.promises.stat(filePath);
             if (st) { currentMtime = st.mtimeMs; }
          }

          if (currentMtime === meta.mtime) { return { stats: meta.wordCountStats, mtime: meta.mtime, size: meta.size, hash: meta.hash }; }
          // mtime mismatch: cache stale
          console.log('[AsyncWordCounter] pcache stale (mtime mismatch):', filePath, { diskMtime: currentMtime, cacheMtime: meta.mtime });
        } catch { /* ignore */ }
      }

      // Miss or stale: go to worker
      meta = persistentCacheClientObject ? await persistentCacheClientObject.getMeta(filePath) : null;
      if (meta?.wordCountStats) {
        return { stats: meta.wordCountStats, mtime: meta.mtime, size: meta.size, hash: meta.hash };
      }
      console.log('[AsyncWordCounter] pcache miss or need recount:', filePath, meta ? { mtime: meta?.mtime } : null);
      return this.recountViaWorkerOrFallback(filePath);
    })();

    this.inflightByPath.set(filePath, work);
    try { return await work; } finally { this.inflightByPath.delete(filePath); }
  }

  /** Utility: dispatch to statistics worker; fallback to main-thread countAndAnalyze on failure */
  private recountViaWorkerOrFallback(filePath: string): Promise<RichCountResult> {
    this.ensurePool();
    if (!this.workers.length) {
      // Main thread fallback: only calculate stats to avoid hash calculations blocking main thread
      return (async () => {
        const stats = await countAndAnalyze(filePath);
        const st = await fs.promises.stat(filePath).catch(() => null);
        return { stats, mtime: st?.mtimeMs, size: st?.size } as RichCountResult;
      })();
    }
    const id = ++this.id;
    return new Promise<RichCountResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.dispatchExisting(id, filePath);
    }).catch(async (e) => {
      // Same fallback logic
      const stats = await countAndAnalyze(filePath);
      const st = await fs.promises.stat(filePath).catch(() => null);
      return { stats, mtime: st?.mtimeMs, size: st?.size } as RichCountResult;
    });
  }


  dispose() {
    for (const w of this.workers) { try { w.worker.terminate(); } catch { /* ignore */ } }
    this.workers = [];
    for (const [, p] of this.pending) { p.reject(new Error('disposed')); }
    this.pending.clear();
    try { persistentCacheClientObject?.dispose(); } catch { /* ignore */ }
  }
}

let singleton: AsyncWordCounter | undefined;
export function getAsyncWordCounter(): AsyncWordCounter {
  if (!singleton) { singleton = new AsyncWordCounter(); }
  return singleton;
}

export async function countAndAnalyzeOffThread(filePath: string, knownStats?: { mtime: number; size: number }): Promise<RichCountResult> {
  return getAsyncWordCounter().countFile(filePath, knownStats);
}

// --- External Injections --- //
export function setWordCounterContext(context: vscode.ExtensionContext) {
  theContext = context;
  getAsyncWordCounter().setContext(context);
}
export function setWordCounterGitGuard(guard: GitGuard) {
  getAsyncWordCounter().setGitGuard(guard);
}
