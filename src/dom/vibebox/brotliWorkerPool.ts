// Off-main-thread Brotli decoding for extent packs. Up to POOL_MAX workers
// decode in parallel while other downloads continue; without Worker support
// (node tests, a failed worker start) it decodes inline.
import { brotliDecode } from '../../dos/brotliDecode';

interface DecodeReply {
	id: number;
	bytes?: ArrayBuffer;
	byteOffset?: number;
	byteLength?: number;
	error?: string;
}

interface PoolWorker {
	worker: Worker;
	busy: number;
}

// a resume working set arrives from CacheStorage all at once: winxp's 41 packs (88 MB in,
// 289 MB out) decode in 645 ms on 3 workers, 410 ms on 6 and 355 ms on 8, where the largest
// packs become the long pole (16 workers: 386 ms)
const POOL_MAX = 8;
const pending = new Map<number, { resolve: (b: Uint8Array) => void; reject: (e: Error) => void; owner: PoolWorker }>();
const pool: PoolWorker[] = [];
let nextId = 1;
let workersBroken = typeof Worker === 'undefined';

function poolSize(): number {
	const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
	return Math.max(1, Math.min(POOL_MAX, cores - 2));
}

function spawn(): PoolWorker | null {
	try {
		// keep new URL(...) inline inside new Worker(...) so Vite bundles the worker
		const worker = new Worker(new URL('./brotliDecodeWorker.ts', import.meta.url), { type: 'module' });
		const entry: PoolWorker = { worker, busy: 0 };
		worker.onmessage = (event: MessageEvent<DecodeReply>) => {
			const reply = event.data;
			const job = pending.get(reply.id);
			if (!job) return;
			pending.delete(reply.id);
			job.owner.busy--;
			if (reply.error !== undefined || !reply.bytes) {
				job.reject(new Error(reply.error ?? 'Brotli worker returned no data'));
				return;
			}
			job.resolve(new Uint8Array(reply.bytes, reply.byteOffset ?? 0, reply.byteLength));
		};
		worker.onerror = () => {
			// a worker that cannot load (CSP, missing chunk) sends every job back inline
			workersBroken = true;
			const at = pool.indexOf(entry);
			if (at >= 0) pool.splice(at, 1);
			for (const [id, job] of pending) {
				if (job.owner !== entry) continue;
				pending.delete(id);
				job.reject(new Error('Brotli worker failed'));
			}
			worker.terminate();
		};
		pool.push(entry);
		return entry;
	} catch {
		workersBroken = true;
		return null;
	}
}

function pick(): PoolWorker | null {
	let best: PoolWorker | null = null;
	for (const entry of pool) if (!best || entry.busy < best.busy) best = entry;
	if ((!best || best.busy > 0) && pool.length < poolSize()) return spawn() ?? best;
	return best;
}

// decodes BYTES; the worker gets a copy, so a worker that dies mid-job still
// leaves the input for the inline fallback
export async function decodeBrotliOffThread(bytes: Uint8Array): Promise<Uint8Array> {
	if (!workersBroken) {
		const entry = pick();
		if (entry) {
			const id = nextId++;
			entry.busy++;
			try {
				return await new Promise<Uint8Array>((resolve, reject) => {
					pending.set(id, { resolve, reject, owner: entry });
					const copy = bytes.slice();
					entry.worker.postMessage(
						{ id, bytes: copy.buffer, byteOffset: 0, byteLength: copy.byteLength },
						[copy.buffer]
					);
				});
			} catch {
				// decode inline below
			}
		}
	}
	return brotliDecode(bytes);
}
