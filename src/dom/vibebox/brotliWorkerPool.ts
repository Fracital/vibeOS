// Off-main-thread Brotli decoding for extent packs. Up to POOL_MAX workers
// decode in parallel while other downloads continue; without Worker support
// (node tests, a failed worker start) it decodes inline.
import { brotliDecode } from './core/brotliDecode';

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
let nativeBrotliSupported: boolean | null = null;

export interface DecodeBrotliOptions {
	// Transfer bytes.buffer directly to the worker instead of copying when
	// bytes spans the entire backing buffer. Avoids duplicating large inputs
	// (such as 100+ MB snapshots), but detaches bytes if the worker fails.
	transfer?: boolean;
}

async function tryNativeBrotliDecode(bytes: Uint8Array): Promise<Uint8Array | null> {
	if (nativeBrotliSupported === false) return null;
	let ds: DecompressionStream;
	if (nativeBrotliSupported === null) {
		if (
			typeof DecompressionStream === 'undefined' ||
			typeof Blob === 'undefined' ||
			typeof Response === 'undefined'
		) {
			nativeBrotliSupported = false;
			return null;
		}
		try {
			ds = new DecompressionStream('brotli' as CompressionFormat);
			nativeBrotliSupported = true;
		} catch {
			nativeBrotliSupported = false;
			return null;
		}
	} else {
		try {
			ds = new DecompressionStream('brotli' as CompressionFormat);
		} catch {
			return null;
		}
	}
	try {
		const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
		return new Uint8Array(await new Response(stream).arrayBuffer());
	} catch {
		return null;
	}
}

function poolSize(): number {
	const memGb = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined;
	if (typeof memGb === 'number' && memGb <= 2) return 1;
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

// Decodes BYTES using native DecompressionStream('brotli') when supported,
// then the worker pool, then inline brotliDecode. By default the worker gets
// a copy so a worker that dies mid-job leaves input intact for fallback.
export async function decodeBrotliOffThread(
	bytes: Uint8Array,
	options?: DecodeBrotliOptions
): Promise<Uint8Array> {
	const native = await tryNativeBrotliDecode(bytes);
	if (native) return native;
	if (!workersBroken) {
		const entry = pick();
		if (entry) {
			const id = nextId++;
			entry.busy++;
			const canTransfer =
				Boolean(options?.transfer) &&
				bytes.byteOffset === 0 &&
				bytes.byteLength === bytes.buffer.byteLength;
			try {
				return await new Promise<Uint8Array>((resolve, reject) => {
					pending.set(id, { resolve, reject, owner: entry });
					if (canTransfer) {
						const buffer = bytes.buffer as ArrayBuffer;
						entry.worker.postMessage(
							{ id, bytes: buffer, byteOffset: 0, byteLength: bytes.byteLength },
							[buffer]
						);
					} else {
						const copy = bytes.slice();
						entry.worker.postMessage(
							{ id, bytes: copy.buffer, byteOffset: 0, byteLength: copy.byteLength },
							[copy.buffer]
						);
					}
				});
			} catch {
				// decode inline below
			}
		}
	}
	return brotliDecode(bytes);
}
