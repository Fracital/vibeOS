// Regression test for the OPFS "InvalidStateError" session-start failure.
//
//   node wasm/vibeos-kernel/conformance/opfs-invalid-state-regression.mjs
//
// Runs in Node, no browser: transpiles src/dom/guestFs.ts and drives
// createGuestFsBackend over a small in-memory stand-in for OPFS whose file
// snapshots can be made to fault, the way a real OPFS File snapshot faults
// when another realm (a reloading tab's unwaited pagehide flush) rewrites the
// file after getFile () captured it.
//
// Chromium throws DOMException InvalidStateError ("An operation that depends
// on state cached in an interface object was made but the state had changed
// since it was read from disk.") from File.text ()/arrayBuffer () in that
// case, and NotReadableError when the bytes are gone mid-swap. Before the fix
// the very first journal read in session start (guestFs.ts refresh () ->
// readText (.vibeos-inodes.gen/.json)) rethrew the raw DOMException, which
// escaped through nativeFs.ts applySkel () to the session's top-level catch
// and aborted the whole session.
//
// Checks:
//   1. a byte read whose snapshot faults a few times then succeeds returns
//      the bytes (readSnapshot re-fetches the handle and retries);
//   2. a byte read that faults past the bound surfaces a translated EIO, not
//      a raw DOMException;
//   3. refresh () never adopts a torn journal pair: when .gen is seen new but
//      .json still holds the old generation, refresh () re-reads until the two
//      agree, so a newly written path becomes visible and no stale cache is
//      kept.
// Exit status 0 when every check passes.

import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const kernelDir = resolve(here, '..');
const repo = resolve(kernelDir, '../..');
const modulesDir = () => {
	const own = join(repo, 'node_modules');
	if (existsSync(join(own, 'typescript'))) return own;
	const common = execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
		encoding: 'utf8',
	}).trim();
	return join(dirname(common), 'node_modules');
};
const modules = modulesDir();
const ts = createRequire(import.meta.url)(join(modules, 'typescript/lib/typescript.js'));

// ---- the source, as a module
const out = join(kernelDir, 'build/opfs-invalid-state-' + process.pid);
mkdirSync(out, { recursive: true });
const { outputText } = ts.transpileModule(readFileSync(join(repo, 'src/dom/guestFs.ts'), 'utf8'), {
	compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
	fileName: 'guestFs.ts',
});
writeFileSync(join(out, 'guestFs.mjs'), outputText);

// ---- what the browser has and Node does not: window, Web Locks, OPFS
globalThis.window ??= globalThis;
window.addEventListener ??= () => {};
if (!globalThis.navigator?.locks) {
	Object.defineProperty(globalThis.navigator, 'locks', {
		configurable: true,
		value: { request: async (name, options, fn) => (fn ?? options)({ name, mode: options?.mode ?? 'exclusive' }) },
	});
}

let clock = Date.now();
const tick = () => (clock = Math.max(Date.now(), clock + 1));
const notFound = (name) => new DOMException(name + ' not found', 'NotFoundError');
const invalidState = () =>
	new DOMException(
		'An operation that depends on state cached in an interface object was made but the state had changed since it was read from disk.',
		'InvalidStateError'
	);

// entry: { bytes, modified, faults?, lag? }
//   faults: number of InvalidStateError to throw on byte reads (text/arrayBuffer)
//   lag: { reads, old } -> getFile () captures `old` for the first `reads`
//        snapshots, then the live bytes (the writer's second commit lands late)
const fileHandle = (name, entry) => ({
	kind: 'file',
	name,
	getFile: async () => {
		let bytes = entry.bytes.slice();
		if (entry.lag && entry.lag.reads > 0) {
			entry.lag.reads--;
			bytes = entry.lag.old.slice();
		}
		const faultHere = () => {
			if (entry.faults && entry.faults > 0) {
				entry.faults--;
				throw invalidState();
			}
		};
		return {
			size: bytes.length,
			lastModified: entry.modified,
			arrayBuffer: async () => {
				faultHere();
				return bytes.buffer;
			},
			text: async () => {
				faultHere();
				return new TextDecoder().decode(bytes);
			},
		};
	},
	createWritable: async () => {
		let next = new Uint8Array(0);
		return {
			write: async (data) => {
				const add =
					typeof data === 'string'
						? new TextEncoder().encode(data)
						: data instanceof Uint8Array
							? data
							: new Uint8Array(data.buffer ?? data);
				const joined = new Uint8Array(next.length + add.length);
				joined.set(next);
				joined.set(add, next.length);
				next = joined;
			},
			truncate: async (n) => {
				next = next.slice(0, n);
			},
			close: async () => {
				entry.bytes = next;
				entry.modified = tick();
			},
			abort: async () => {},
		};
	},
});
const dirHandle = (name, dir) => ({
	kind: 'directory',
	name,
	getDirectoryHandle: async (child, options) => {
		let entry = dir.get(child);
		if (!entry) {
			if (!options?.create) throw notFound(child);
			entry = { dir: new Map() };
			dir.set(child, entry);
		}
		if (!entry.dir) throw new DOMException(child + ' is a file', 'TypeMismatchError');
		return dirHandle(child, entry.dir);
	},
	getFileHandle: async (child, options) => {
		let entry = dir.get(child);
		if (!entry) {
			if (!options?.create) throw notFound(child);
			entry = { bytes: new Uint8Array(0), modified: tick() };
			dir.set(child, entry);
		}
		if (entry.dir) throw new DOMException(child + ' is a directory', 'TypeMismatchError');
		// a createWritable swap can make a present entry resolve to NotFound for
		// a few tries while it exists before and after; model that here
		if (entry.misses && entry.misses > 0) {
			entry.misses--;
			throw notFound(child);
		}
		return fileHandle(child, entry);
	},
	removeEntry: async (child, options) => {
		const entry = dir.get(child);
		if (!entry) throw notFound(child);
		if (entry.dir && entry.dir.size && !options?.recursive)
			throw new DOMException(child + ' is not empty', 'InvalidModificationError');
		dir.delete(child);
	},
	async *entries() {
		for (const [child, entry] of [...dir]) yield [child, entry.dir ? dirHandle(child, entry.dir) : fileHandle(child, entry)];
	},
	async *keys() {
		for (const child of [...dir.keys()]) yield child;
	},
	async *values() {
		for (const [child, entry] of [...dir]) yield entry.dir ? dirHandle(child, entry.dir) : fileHandle(child, entry);
	},
});
const entryOf = (store, name) => store.get(name);

const { createGuestFsBackend } = await import(pathToFileURL(join(out, 'guestFs.mjs')).href);

let failures = 0;
const check = (name, ok, detail) => {
	console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? ': ' + detail : ''));
	if (!ok) failures++;
};

// ---- check 1: a snapshot that faults a few times then succeeds reads through
{
	const store = new Map();
	const backend = await createGuestFsBackend({ root: dirHandle('', store), lockName: 'opfs-invalid-1' });
	const payload = new TextEncoder().encode('the file survives the race');
	await backend.writeFileBytes('/race', payload);
	// the next three byte reads of /race fault before the snapshot settles
	entryOf(store, 'race').faults = 3;
	let bytes = null;
	let error = null;
	try {
		bytes = await backend.readFileBytes('/race');
	} catch (err) {
		error = err;
	}
	check('retry reads through a faulting snapshot', error === null && bytes != null && new TextDecoder().decode(bytes) === 'the file survives the race', error ? String(error) : 'bytes=' + (bytes && new TextDecoder().decode(bytes)));
	check('faults were actually consumed', entryOf(store, 'race').faults === 0, 'remaining=' + entryOf(store, 'race').faults);
}

// ---- check 2: a snapshot that faults past the bound surfaces translated EIO
{
	const store = new Map();
	const backend = await createGuestFsBackend({ root: dirHandle('', store), lockName: 'opfs-invalid-2' });
	await backend.writeFileBytes('/stuck', new TextEncoder().encode('x'));
	entryOf(store, 'stuck').faults = 999;
	let error = null;
	try {
		await backend.readFileBytes('/stuck');
	} catch (err) {
		error = err;
	}
	const raw = error instanceof DOMException;
	check('exhausted retry does not throw a raw DOMException', !raw, raw ? 'raw ' + error.name : 'translated');
	check('exhausted retry surfaces EIO', !!error && error.code === 'EIO', error ? 'code=' + error.code : 'no error');
}

// ---- check 3: refresh () never adopts a torn journal pair
{
	const store = new Map();
	const backend = await createGuestFsBackend({ root: dirHandle('', store), lockName: 'opfs-invalid-3' });
	// a first consistent publish: /old exists, generation Ta recorded in both
	await backend.writeFileBytes('/old', new TextEncoder().encode('old'));
	const beforeJson = new TextDecoder().decode(entryOf(store, '.vibeos-inodes.json').bytes);

	// another realm writes /new: it commits .gen (new token Tb) first, then
	// .json. Reproduce the window between the two commits by advancing .gen to
	// Tb now and making .json lag: its first two snapshots still return the old
	// (generation Ta) journal, then the real new journal.
	const parsed = JSON.parse(beforeJson);
	const tokenB = 'tb-' + '0123456789abcdef';
	const newJson = JSON.stringify({
		format: 1,
		generation: tokenB,
		used: parsed.used,
		entries: { ...parsed.entries, '/new': { mtimeMs: tick() } },
	});
	// .gen already advanced to Tb
	entryOf(store, '.vibeos-inodes.gen').bytes = new TextEncoder().encode(tokenB);
	entryOf(store, '.vibeos-inodes.gen').modified = tick();
	// .json: live bytes are the new journal, but the first two snapshots lag to
	// the old journal (still generation Ta), i.e. the torn window
	const jsonEntry = entryOf(store, '.vibeos-inodes.json');
	jsonEntry.lag = { reads: 2, old: new TextEncoder().encode(beforeJson) };
	jsonEntry.bytes = new TextEncoder().encode(newJson);
	jsonEntry.modified = tick();

	// inodes () forces a refresh (); it must wait out the torn window and adopt
	// the Tb journal (which records /new), never the Tb token paired with the
	// stale Ta journal (which would cache /new away and, since the token then
	// matches, never re-read it). The journal, not the directory, is where
	// refresh () writes the adopted entries, so the inode map is the observable.
	let seen = false;
	let error = null;
	try {
		seen = (await backend.inodes()).has('/new');
	} catch (err) {
		error = err;
	}
	check('torn pair resolves to the new consistent journal', error === null && seen === true, error ? String(error) : 'inodes.has(/new)=' + seen);
	// a second read is stable and does not lose the adopted entry
	check('adopted journal is cached, not re-torn', (await backend.inodes()).has('/new'), 'inodes.has(/new) on reread false');
	check('journal lag was consumed (both commits observed)', jsonEntry.lag.reads === 0, 'remaining lag=' + jsonEntry.lag.reads);
}

// ---- check 4: a read survives a transient NotFound from a createWritable
// swap (the file exists before and after), then still errors when truly gone
{
	const store = new Map();
	const backend = await createGuestFsBackend({ root: dirHandle('', store), lockName: 'opfs-invalid-4' });
	await backend.writeFileBytes('/swapped', new TextEncoder().encode('present before and after'));
	// the next four name resolutions of /swapped report NotFound, as the swap
	// window does under load, though the entry exists
	entryOf(store, 'swapped').misses = 4;
	let bytes = null;
	let error = null;
	try {
		bytes = await backend.readFileBytes('/swapped');
	} catch (err) {
		error = err;
	}
	check('read retries through a transient NotFound swap', error === null && bytes != null && new TextDecoder().decode(bytes) === 'present before and after', error ? String(error) : 'bytes=' + (bytes && new TextDecoder().decode(bytes)));
	check('transient misses were consumed', entryOf(store, 'swapped').misses === 0, 'remaining=' + entryOf(store, 'swapped').misses);
	// a genuinely missing file still reports ENOENT after the bounded retry
	let missErr = null;
	try {
		await backend.readFileBytes('/never-written');
	} catch (err) {
		missErr = err;
	}
	check('a genuinely missing file still errors ENOENT', !!missErr && missErr.code === 'ENOENT', missErr ? 'code=' + missErr.code : 'no error');
}

// ---- check 5: the journal of a provisioned store that goes briefly missing
// during a swap is retried, not read as an empty/fresh store
{
	const store = new Map();
	const backend = await createGuestFsBackend({ root: dirHandle('', store), lockName: 'opfs-invalid-5' });
	await backend.writeFileBytes('/keep', new TextEncoder().encode('keep'));
	const keepInodes = (await backend.inodes()).size;
	// the next few resolutions of the journal report NotFound (its swap window)
	entryOf(store, '.vibeos-inodes.json').misses = 3;
	entryOf(store, '.vibeos-inodes.gen').misses = 2;
	let after = null;
	let error = null;
	try {
		after = (await backend.inodes()).size;
	} catch (err) {
		error = err;
	}
	check('a provisioned journal missing mid-swap is retried, not wiped', error === null && after === keepInodes, error ? String(error) : 'size ' + after + ' vs ' + keepInodes);
}

rmSync(out, { recursive: true, force: true });
console.log(failures === 0 ? '\nall checks passed' : '\n' + failures + ' check(s) failed');
process.exit(failures === 0 ? 0 : 1);
