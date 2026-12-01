// Differential runs of a corpus under a staged session directory's real
// ProcKernel and KernelFs (../oracle/node-kernel.mjs): the same kernel and
// root file system, with the busybox program either busybox.wasm (the
// reference) or the JS image (src/xfce/busybox/busybox.ts, loaded the way
// proc-worker.js loads a program script). Everything a case depends on is
// in the corpus: argv, path, stdin bytes, environment, working directory,
// home skeleton, and a frozen wall clock (Date.now () at CLOCK), so the
// recorded bytes are reproducible. Nothing in the output is normalized.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startKernel, freezeClock } from '../oracle/node-kernel.mjs';

export const CLOCK = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
export const HOME = '/home/user';
export const ENV = ['HOME=/home/user', 'PATH=/usr/bin:/bin', 'LANG=C.UTF-8', 'TERM=xterm-256color', 'USER=user', 'LOGNAME=user'];
const image = new URL('../../busybox.ts', import.meta.url).pathname;

export const artifacts = [
	{ name: 'ref-aefc3ef', root: '/home/dev/src/vibeos/.parity/ref-aefc3ef/native/session' },
	{ name: 'native-current', root: '/home/dev/.cache/vibeos-coord/native-current/session-www' },
];

const enc = new TextEncoder();
const bytes = (v) => (v == null ? null : typeof v === 'string' ? Array.from(enc.encode(v)) : v);

// the skeleton of a corpus: { dirs: [...], files: { rel: text } } below HOME
function skelOf(corpus) {
	const files = {};
	for (const [rel, text] of Object.entries(corpus.skel?.files || {})) files[rel] = enc.encode(text);
	return { dirs: corpus.skel?.dirs || [], files };
}

// runs every case of CORPUS in one kernel, in order; MODE 'wasm' or 'js'
export async function runCorpus(root, mode, corpus) {
	process.env.TZ = 'UTC';
	freezeClock(CLOCK);
	const opts = { clock: CLOCK, skel: skelOf(corpus), home: HOME };
	if (mode === 'js') {
		opts.programs = { busybox: { script: 'busybox-js.ts', factory: 'create_busybox_js' } };
		opts.extra = { 'busybox-js.ts': image };
	}
	const k = await startKernel(root, opts);
	const out = [];
	try {
		for (const c of corpus.cases) {
			const argv = c.argv;
			const r = await k.run({
				argv, path: c.path ?? '/bin/' + argv[0], env: c.env ?? ENV, cwd: c.cwd ?? HOME,
				input: bytes(c.input), timeout: c.timeout ?? 20000, tty: c.tty ?? null,
			});
			const result = { argv, status: r.status, stdout: Array.from(r.stdout), stderr: Array.from(r.stderr) };
			if (c.inspectFiles) {
				result.files = {};
				for (const path of c.inspectFiles) {
					try {
						const contents = await k.files.page('read', path.startsWith('/') ? path : HOME + '/' + path);
						if (!(contents instanceof Uint8Array)) throw Error('Expected file bytes: ' + path);
						result.files[path] = Array.from(contents);
					} catch (error) {
						if (error.errno !== 44 && error.errno !== 54) throw error;
						result.files[path] = null;
					}
				}
			}
			if (c.inspectModes) {
				result.modes = {};
				for (const path of c.inspectModes) {
					const absolute = path.startsWith('/') ? path : HOME + '/' + path;
					try {
						const info = await k.files.page('stat', absolute);
						result.modes[path] = info.mode;
					} catch (error) {
						if (error.errno !== 44 && error.errno !== 54) throw error;
						result.modes[path] = null;
					}
				}
			}
			out.push(result);
		}
	} finally {
		await k.stop();
	}
	return out;
}

export function loadCorpus(file) {
	return JSON.parse(readFileSync(file, 'utf8'));
}

export const show = (r) => JSON.stringify({ argv: r.argv, status: r.status, stdout: Buffer.from(r.stdout).toString('latin1'), stderr: Buffer.from(r.stderr).toString('latin1') });

export { join };
