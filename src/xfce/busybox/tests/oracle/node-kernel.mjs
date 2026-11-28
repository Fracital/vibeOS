// Runs a staged session directory's real ProcKernel and KernelFs in Node.
// Each kernel Worker (proc-worker.js, pthread-port.js) becomes a
// worker_threads Worker that sees the classic Web Worker globals the
// Emscripten glue and proc-worker.js test for: self, importScripts,
// location, WorkerGlobalScope, name, postMessage and onmessage. process is
// hidden inside the worker so the glue takes its worker path, not its Node
// path. No source of the session directory is modified.
import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const base = 'http://vibeos.invalid/';

// the worker side: maps URLs under BASE to files of ROOT, synchronously
const shim = `
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const { root, base, url, name } = workerData;
const toFile = (u) => path.join(root, new URL(u, base).pathname);
globalThis.self = globalThis;
globalThis.name = name;
globalThis.WorkerGlobalScope = function () {};
globalThis.location = new URL(url, base);
globalThis.importScripts = (...urls) => {
	for (const u of urls) {
		const href = new URL(u, location.href).href;
		vm.runInThisContext(fs.readFileSync(toFile(href), 'utf8'), { filename: href });
	}
};
globalThis.fetch = async (u) => new Response(fs.readFileSync(toFile(String(u))), {
	headers: { 'content-type': String(u).endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' }
});
globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
globalThis.close = () => process.exit(0);
let handler = null;
Object.defineProperty(globalThis, 'onmessage', { configurable: true, get: () => handler, set: (h) => { handler = h; } });
const queue = [];
parentPort.on('message', (data) => { if (handler) handler({ data }); else queue.push(data); });
Object.defineProperty(globalThis, 'process', { value: undefined, configurable: true, writable: true });
importScripts(url);
for (const data of queue.splice(0)) if (handler) handler({ data });
`;

export async function startKernel(root, { home = '/home/user', programs: override = null } = {}) {
	const workers = new Set();
	const workerFactory = (url, options = {}) => {
		const w = new Worker(shim, { eval: true, workerData: { root, base, url: new URL(url, base).href, name: options.name || '' } });
		workers.add(w);
		w.on('exit', () => workers.delete(w));
		const wrap = { onmessage: null, onerror: null, postMessage: (m, t) => w.postMessage(m, t), terminate: () => w.terminate() };
		w.on('message', (data) => wrap.onmessage?.({ data }));
		w.on('error', (e) => wrap.onerror?.({ message: String(e?.stack || e), preventDefault() {} }));
		return wrap;
	};
	// the ref-aefc3ef kernel predates the workerFactory option and calls new Worker ()
	globalThis.Worker = function (url, options) { return workerFactory(url, options); };
	globalThis.fetch = async (u) => new Response(readFileSync(join(root, new URL(u, base).pathname)), { headers: { 'content-type': 'application/wasm' } });
	const { ProcKernel } = await import(pathToFileURL(join(root, 'proc-kernel.mjs')).href);
	const { KernelFs } = await import(pathToFileURL(join(root, 'kernel-fs.mjs')).href);
	const index = JSON.parse(readFileSync(join(root, 'rootfs.json')));
	const data = readFileSync(join(root, 'rootfs.data'));
	const buffer = new SharedArrayBuffer(data.byteLength);
	new Uint8Array(buffer).set(data);
	const programs = { ...JSON.parse(readFileSync(join(root, 'programs.json'))), ...(override || {}) };
	const byPath = new Map(index.files.map((f) => [f[0], f]));
	const resolve = (p) => {
		const f = byPath.get(p);
		return f ? /^#!\s*vibeos-wasm\s+(\S+)/.exec(Buffer.from(buffer, f[2], Math.min(256, f[3] - f[2])).toString())?.[1] ?? null : null;
	};
	const logs = [];
	const files = new KernelFs({ log: (s) => logs.push(s), db: null, home });
	await files.start({ skel: [] });
	const kernel = new ProcKernel({
		programs, rootfs: { index, buffer }, fs: files, resolve, log: (s) => logs.push(s),
		workerUrl: base + 'proc-worker.js', pthreadUrl: base + 'pthread-port.js', workerFactory
	});
	// one invocation with separate stdin, stdout and stderr pipes; INPUT is
	// written to stdin and then closed. Returns raw bytes and the encoded
	// wait status.
	const run = async ({ argv, path = '/bin/' + argv[0], env = ['HOME=' + home, 'PATH=/usr/bin:/bin', 'LANG=C.UTF-8'], cwd = home, input = null, timeout = 20000 }) => {
		const out = [], err = [];
		const o = kernel.openPipe({ onData: (b) => out.push(...b) });
		const e = kernel.openPipe({ onData: (b) => err.push(...b) });
		const i = kernel.openPipe();
		const pid = kernel.spawn({ path, program: 'busybox', argv, envp: env, cwd, fds: [{ fd: 0, id: i.r, flags: 0 }, { fd: 1, id: o.w, flags: 1 }, { fd: 2, id: e.w, flags: 1 }] });
		kernel.pageClose(i.r); kernel.pageClose(o.w); kernel.pageClose(e.w);
		if (pid < 0) throw new Error('spawn ' + pid);
		// a pipe takes what fits; the rest waits for the reader to drain it
		if (input != null) {
			let rest = Uint8Array.from(input);
			while (rest.length) {
				const n = kernel.pageWrite(i.w, rest);
				if (n > 0) rest = rest.subarray(n);
				// -6 is EAGAIN in the kernel's (WASI) errno numbering
				else if (n === -6) { if (!(await kernel.pageWaitWritable(i.w))) break; }
				else break;
			}
		}
		kernel.pageClose(i.w);
		let timer;
		const status = await Promise.race([kernel.exited(pid), new Promise((r) => { timer = setTimeout(() => r('timeout'), timeout); })]);
		clearTimeout(timer);
		return { argv, status, stdout: Uint8Array.from(out), stderr: Uint8Array.from(err) };
	};
	const stop = async () => { await Promise.all([...workers].map((w) => w.terminate())); };
	return { kernel, files, run, logs, stop };
}
