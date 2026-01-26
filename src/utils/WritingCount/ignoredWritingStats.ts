import * as fs from 'fs';
import * as path from 'path';

/**
 * Lightweight ignored file writing statistics shards:
 * Records only total duration and character increment, written in append mode.
 * Creates a new shard when a size threshold is exceeded.
 */
export interface IgnoredWritingStatEntry {
  id: string;            // Fixed as "__IGNORED__"
  totalMillis: number;   // Aggregated writing duration for all ignored files
  charsAdded: number;    // Aggregated additions
  charsDeleted: number;  // Aggregated deletions
  lastActiveTime: number;
}

export class IgnoredWritingStatsManager {
  private shardDir: string;
  private maxShardSize = 200 * 1024; // 200KB threshold (adjustable)
  private currentShardPath: string | null = null;
  private pending: IgnoredWritingStatEntry | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly FLUSH_DEBOUNCE = 1500;

  constructor(workspaceRoot: string) {
    this.shardDir = path.join(workspaceRoot, 'novel-helper', '.anh-fsdb', 'ignored-writing');
    if (!fs.existsSync(this.shardDir)) { fs.mkdirSync(this.shardDir, { recursive: true }); }
  }

  private pickShard(): string {
    if (this.currentShardPath && fs.existsSync(this.currentShardPath)) {
      const size = fs.statSync(this.currentShardPath).size;
      if (size < this.maxShardSize) { return this.currentShardPath; }
    }
    // Create new shard
    const shardName = `ignored-${Date.now()}.log`;
    this.currentShardPath = path.join(this.shardDir, shardName);
    fs.writeFileSync(this.currentShardPath, '');
    return this.currentShardPath;
  }

  update(entry: { deltaMillis: number; deltaAdded: number; deltaDeleted: number; timestamp: number; }) {
    const base: IgnoredWritingStatEntry = this.pending || {
      id: '__IGNORED__',
      totalMillis: 0,
      charsAdded: 0,
      charsDeleted: 0,
      lastActiveTime: entry.timestamp
    };
    base.totalMillis += entry.deltaMillis;
    if (entry.deltaAdded > 0) { base.charsAdded += entry.deltaAdded; }
    if (entry.deltaDeleted > 0) { base.charsDeleted += entry.deltaDeleted; }
    base.lastActiveTime = entry.timestamp;
    this.pending = base;
    this.scheduleFlush();
  }

  private scheduleFlush() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); }
    this.flushTimer = setTimeout(() => this.flush(), this.FLUSH_DEBOUNCE);
  }

  private flush() {
  if (!this.pending) { return; }
    const shard = this.pickShard();
  fs.appendFileSync(shard, JSON.stringify(this.pending) + '\n', 'utf8');
  this.pending = null;
  }

  dispose() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); }
    this.flush();
  }
}

// Global singleton cache (by workspaceRoot)
const managers = new Map<string, IgnoredWritingStatsManager>();
export function getIgnoredWritingStatsManager(workspaceRoot: string | undefined): IgnoredWritingStatsManager | undefined {
  if (!workspaceRoot) { return undefined; }
  let m = managers.get(workspaceRoot);
  if (!m) {
    m = new IgnoredWritingStatsManager(workspaceRoot);
    managers.set(workspaceRoot, m);
  }
  return m;
}
export function disposeIgnoredManagers() {
  for (const m of managers.values()) { m.dispose(); }
  managers.clear();
}
