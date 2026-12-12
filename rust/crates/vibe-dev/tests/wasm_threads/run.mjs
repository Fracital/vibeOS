// node run.mjs <wasm> <threads>: instantiates the threaded module on a shared memory, starts
// rayon's pool on worker_threads (vibe_dev::pool protocol), renders 1080p frames.
import fs from 'node:fs';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
if (!isMainThread) {
	const { module, memory, handle, stackTop, tls } = workerData;
	const inst = await WebAssembly.instantiate(module, { env: { memory, vibe_spawn_worker: () => { throw new Error('nested spawn'); } } });
	inst.exports.__stack_pointer.value = stackTop;
	inst.exports.__wasm_init_tls(tls);
	parentPort.postMessage('ready');
	inst.exports.vd_worker(handle);
} else {
	const [wasmPath, threadsArg] = process.argv.slice(2);
	const threads = Number(threadsArg);
	const module = await WebAssembly.compile(fs.readFileSync(wasmPath));
	const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
	let inst;
	const workers = [];
	let ready = 0;
	const allReady = new Promise((resolve) => {
		globalThis.onReady = () => { if (++ready === threads) resolve(); };
	});
	const env = {
		memory,
		vibe_spawn_worker: (handle) => {
			const ex = inst.exports;
			const stack = 1 << 20;
			const stackTop = ex.vd_alloc(stack, 16) + stack;
			const tls = ex.vd_alloc(Math.max(ex.__tls_size.value, 1), Math.max(ex.__tls_align.value, 1));
			const w = new Worker(self, { workerData: { module, memory, handle, stackTop, tls } });
			w.on('message', () => globalThis.onReady());
			w.on('error', (e) => { console.error('worker', e); process.exit(1); });
			w.unref();
			workers.push(w);
		},
	};
	inst = await WebAssembly.instantiate(module, { env });
	if (threads > 0) {
		if (inst.exports.vd_pool_init(threads) !== 0) throw new Error('pool init failed');
		await allReady;
	}
	inst.exports.vd_setup();
	inst.exports.vd_render(2);
	const n = 30;
	const t = performance.now();
	const h = inst.exports.vd_render(n);
	const ms = (performance.now() - t) / n;
	console.log(JSON.stringify({ threads: inst.exports.vd_threads(), msPerFrame: +ms.toFixed(3), hash: h >>> 0 }));
	process.exit(0);
}
