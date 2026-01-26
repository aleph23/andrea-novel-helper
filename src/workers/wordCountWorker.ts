// 🏷️ Worker: WordCountWorker - File word count statistics and analysis engine
import { parentPort } from 'worker_threads';

// Set Worker name identifier for debugger recognition
const WORKER_NAME = 'WordCountWorker';
console.log(`🚀 [${WORKER_NAME}] Started - Word count engine`);
import * as fs from 'fs';
import { createHash } from 'crypto';
import { countAndAnalyzeRaw } from '../utils/WordCount/wordCountCore';

interface Task { id: number; filePath: string }
const queue: Task[] = [];
let running = false;

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => h.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

async function loop() {
  if (running) { return; }
  running = true;
  while (queue.length) {
    const { id, filePath } = queue.shift()!;
    try {
      // 1) Statistics
      const stats = await countAndAnalyzeRaw(filePath);
      // 2) File info (avoid duplicate stat calls on main thread)
      const st = await fs.promises.stat(filePath).catch(() => null);
      // 3) sha256 (computed by worker only during recalculation)
      const hash = await sha256File(filePath).catch(() => undefined);

      parentPort?.postMessage({
        type: 'countResult',
        id,
        stats,
        mtime: st?.mtimeMs,
        size: st?.size,
        hash, // ✅ Added: sha256
      });
    } catch (e: any) {
      parentPort?.postMessage({
        type: 'countResult',
        id,
        error: String(e?.message || String(e)),
      });
    }
  }
  running = false;
}

parentPort?.on('message', (msg: any) => {
  if (!msg) {return;}
  if (msg.type === 'count' && msg.filePath && typeof msg.id === 'number') {
    queue.push({ id: msg.id, filePath: msg.filePath });
    loop();
  }
});

parentPort?.postMessage({ type: 'ready' });
console.log(`✅ [${WORKER_NAME}] Ready - Waiting for word count tasks`);
