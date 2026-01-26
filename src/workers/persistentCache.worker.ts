// 🏷️ Worker: PersistentCacheWorker - Persistent cache and file state management
import { parentPort } from 'worker_threads';

// Set Worker name identifier for debugger recognition
const WORKER_NAME = 'PersistentCacheWorker';
console.log(`🚀 [${WORKER_NAME}] Started - Persistent cache manager`);
import * as fs from 'fs';

parentPort!.on('message', async (msg: any) => {
    try {
        if (!msg || typeof msg !== 'object') { return; }
        const { type, id, file, encoding } = msg;

        if (type === 'init') {
            // Just indicate worker is ready; no longer loads index or maintains any state
            parentPort!.postMessage({ type: 'ready' });
            console.log(`✅ [${WORKER_NAME}] Ready - Cache system initialized`);
            return;
        }

        if (type === 'readJson') {
            const buf = await fs.promises.readFile(file);
            const text = encoding ? buf.toString(encoding) : buf.toString('utf8');
            const json = JSON.parse(text);
            parentPort!.postMessage({ type: 'readJsonResult', id, result: json });
            return;
        }

        if (type === 'stat') {
            const st = await fs.promises.stat(file);
            parentPort!.postMessage({
                type: 'statResult',
                id,
                stat: { mtimeMs: st.mtimeMs, size: st.size, isFile: st.isFile() },
            });
            return;
        }
    } catch (e: any) {
        parentPort!.postMessage({ type: 'error', id: msg?.id, error: String(e?.message ?? e) });
    }
});
