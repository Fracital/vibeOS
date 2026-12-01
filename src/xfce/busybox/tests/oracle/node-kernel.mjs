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

// A frozen wall clock (Date.now () and new Date () without arguments), so
// two runs stamp files and print dates alike; performance.now () keeps
// running, so sleeps and timeouts still pass.
const frozenClock = `
function freezeClock(clock) {
	const Real = Date;
	class Frozen extends Real {
		constructor(...a) { if (a.length) super(...a); else super(clock); }
		static now() { return clock; }
	}
	globalThis.Date = Frozen;
}
`;
export function freezeClock(clock) {
	new Function(frozenClock + 'freezeClock(' + JSON.stringify(clock) + ');')();
}

// the worker side: maps URLs under BASE to files of ROOT, synchronously
const shim = `
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const { root, base, url, name, extra, clock } = workerData;
${frozenClock}
if (clock != null) freezeClock(clock);
const toFile = (u) => path.join(root, new URL(u, base).pathname);
// a script outside the session directory (the JS BusyBox image as its
// TypeScript entry module, which Node strips and loads synchronously)
const extraFile = (u) => extra[new URL(u, base).pathname.slice(1)];
globalThis.self = globalThis;
globalThis.name = name;
globalThis.WorkerGlobalScope = function () {};
globalThis.location = new URL(url, base);
globalThis.importScripts = (...urls) => {
	for (const u of urls) {
		const href = new URL(u, location.href).href;
		const own = extraFile(href);
		if (own) { require(own); continue; }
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

// kernelDir: load proc-kernel.mjs and kernel-fs.mjs from this directory
// (the worktree's wasm/xfce/session-wasm/www) instead of ROOT, to test a
// kernel change against the artifact's programs. programImages: as the
// ProcKernel option of that name.
export async function startKernel(root, { home = '/home/user', programs: override = null, extra = {}, clock = null, skel = [], kernelDir = root, programImages = null } = {}) {
	const workers = new Set();
	const workerFactory = (url, options = {}) => {
		const w = new Worker(shim, { eval: true, workerData: { root, base, url: new URL(url, base).href, name: options.name || '', extra, clock } });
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
	const { ProcKernel } = await import(pathToFileURL(join(kernelDir, 'proc-kernel.mjs')).href);
	const { KernelFs } = await import(pathToFileURL(join(kernelDir, 'kernel-fs.mjs')).href);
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
	await files.start({ skel });
	const kernel = new ProcKernel({
		programs, rootfs: { index, buffer }, fs: files, resolve, log: (s) => logs.push(s),
		workerUrl: base + 'proc-worker.js', pthreadUrl: base + 'pthread-port.js', workerFactory,
		...(programImages ? { programImages } : {})
	});
	// one invocation with separate stdin, stdout and stderr pipes; INPUT is
	// written to stdin and then closed. Returns raw bytes and the encoded
	// wait status.
	const run = async ({ argv, path = '/bin/' + argv[0], env = ['HOME=' + home, 'PATH=/usr/bin:/bin', 'LANG=C.UTF-8'], cwd = home, input = null, timeout = 20000, tty = null }) => {
		if (tty) return runTty({ argv, path, env, cwd, timeout, tty });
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
	// one invocation on a pseudo-terminal of the kernel, as a terminal
	// emulator starts a shell: the slave is fds 0, 1 and 2 and the
	// controlling terminal (foreground), the page holds the master.
	// TTY: { rows, cols, steps }; a step writes bytes to the master
	// ({ write }), waits for output to contain a string ({ until }), waits
	// a while ({ sleep }) or resizes the terminal ({ resize: [rows, cols] },
	// with SIGWINCH to the foreground group as a terminal emulator sends it).
	// stdout is everything the master read; stderr stays empty.
	const runTty = async ({ argv, path, env, cwd, timeout, tty }) => {
		const out = [];
		const pty = kernel.openpt({ onData: (b) => out.push(...b), onEnd: () => {} });
		const master = pty.m.id;
		pty.winsize = { rows: tty.rows ?? 24, cols: tty.cols ?? 80, xpixel: 0, ypixel: 0 };
		const slave = kernel.openSlave(kernel.page, pty, 2 | 256);
		const pid = kernel.spawn({ path, program: 'busybox', argv, envp: env, cwd, foreground: true,
			fds: [{ fd: 0, id: slave, flags: 2 }, { fd: 1, id: slave, flags: 2 }, { fd: 2, id: slave, flags: 2 }] });
		kernel.pageClose(slave);
		if (pid < 0) throw new Error('spawn ' + pid);
		let ended = false;
		const exited = kernel.exited(pid).then((s) => { ended = true; return s; });
		const text = () => Buffer.from(out).toString('latin1');
		// performance.now (): Date.now () is frozen when the corpus freezes the clock
		const deadline = performance.now() + timeout;
		// output length at the last write or resize: { until, since: 'write' }
		// waits for output the program produced after it, so an interactive
		// program has handled one keystroke before the next arrives (vi skips
		// its screen update while input is pending)
		let written = 0;
		for (const step of tty.steps || []) {
			if (step.write != null) {
				const bytes = typeof step.write === 'string' ? Buffer.from(step.write, 'latin1') : Uint8Array.from(step.write);
				written = out.length;
				kernel.pageWrite(master, bytes);
			} else if (step.until != null) {
				const from = step.since === 'write' ? written : step.from ?? 0;
				while (!text().slice(from).includes(step.until) && !ended && performance.now() < deadline) await new Promise((r) => setTimeout(r, 10));
			} else if (step.sleep != null) {
				await new Promise((r) => setTimeout(r, step.sleep));
			} else if (step.resize) {
				const b = new Uint8Array(Uint16Array.from([step.resize[0], step.resize[1], 0, 0]).buffer);
				written = out.length;
				kernel.pageIoctl(master, 0x5414, 0, b);
			}
		}
		let timer;
		const status = await Promise.race([exited, new Promise((r) => { timer = setTimeout(() => r('timeout'), Math.max(0, deadline - performance.now())); })]);
		clearTimeout(timer);
		// what the last write left in the line discipline reaches the master first
		await new Promise((r) => setTimeout(r, 50));
		kernel.pageClose(master);
		return { argv, status, stdout: Uint8Array.from(out), stderr: new Uint8Array(0) };
	};
	const stop = async () => { await Promise.all([...workers].map((w) => w.terminate())); };
	return { kernel, files, run, logs, stop };
}
