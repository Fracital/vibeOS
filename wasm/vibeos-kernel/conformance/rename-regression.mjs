// Regression test for the RENAME of src/dom/nativeFs.ts: a renamed path
// keeps its inode number, and a file open across the rename stays linked,
// so what is written through it after the rename reaches the new path.
//
//   node wasm/vibeos-kernel/conformance/rename-regression.mjs [--native-fs PATH] [--typescript PATH]
//
// Runs in Node, no browser: transpiles src/dom/guestFs.ts, guestVfs.ts and
// nativeFs.ts (or the nativeFs.ts given with --native-fs, for example the
// one before the fix: git show a85d5e0:src/dom/nativeFs.ts) and builds the
// stack the desktop builds, Dusk's createLayoutBackend with installGuestVfs
// and createNativeFs, over a small in-memory stand-in for OPFS. Drives it
// with conformance/client.mjs on /home/user (guestFs) and /tmp (memory).
// Exit status 0 when every check passes.
//
// Before the fix, the layout's change event for the server's own rename
// moved the numbers and the open file, and the RENAME's own moves then
// dropped the number and unlinked the open file: a new number, fstat nlink
// 0, and the second write lost.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const kernelDir = resolve(here, '..');
const repo = resolve(kernelDir, '../..');
const argValue = (name, fallback) => {
	const i = process.argv.indexOf(name);
	return i > 0 ? process.argv[i + 1] : fallback;
};
const modulesDir = () => {
	const own = join(repo, 'node_modules');
	if (existsSync(join(own, '@nightnetwork/dusk'))) return own;
	const common = execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
		encoding: 'utf8',
	}).trim();
	return join(dirname(common), 'node_modules');
};
const modules = modulesDir();
const ts = createRequire(import.meta.url)(argValue('--typescript', join(modules, 'typescript/lib/typescript.js')));
const nativeFsSource = resolve(argValue('--native-fs', join(repo, 'src/dom/nativeFs.ts')));
const duskUrl = pathToFileURL(join(modules, '@nightnetwork/dusk/lib/duskjs.js')).href;

// ---- the sources, as modules
const out = join(kernelDir, 'build/regression-' + process.pid);
mkdirSync(out, { recursive: true });
const sources = {
	guestFs: join(repo, 'src/dom/guestFs.ts'),
	guestVfs: join(repo, 'src/dom/guestVfs.ts'),
	nativeFs: nativeFsSource,
};
for (const [name, file] of Object.entries(sources)) {
	const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
		fileName: name + '.ts',
	});
	const text = outputText
		.replace(/from '(\.\/[A-Za-z]+)'/g, "from '$1.mjs'")
		.replace(/from '@nightnetwork\/dusk'/g, "from '" + duskUrl + "'");
	writeFileSync(join(out, name + '.mjs'), text);
}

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
const fileHandle = (name, entry) => ({
	kind: 'file',
	name,
	getFile: async () => {
		const bytes = entry.bytes.slice();
		return {
			size: bytes.length,
			lastModified: entry.modified,
			arrayBuffer: async () => bytes.buffer,
			text: async () => new TextDecoder().decode(bytes),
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

// ---- the stack
const { createGuestFsBackend } = await import(pathToFileURL(join(out, 'guestFs.mjs')).href);
const { installGuestVfs } = await import(pathToFileURL(join(out, 'guestVfs.mjs')).href);
const { createNativeFs } = await import(pathToFileURL(join(out, 'nativeFs.mjs')).href);
const { createLayoutBackend, createMemoryBackend } = await import(duskUrl);
const { createClient, O } = await import(pathToFileURL(join(here, 'client.mjs')).href);

const manager = {
	buildFuncs: () => ({}),
	getProcessRecord: () => undefined,
	activePids: () => [],
	getBinarySource: () => undefined,
	loadBinarySource: async () => undefined,
	hasBinary: () => false,
	listBinaries: () => [],
};
const persistent = await createGuestFsBackend({ root: dirHandle('', new Map()), lockName: 'rename-regression' });
const layout = await createLayoutBackend({
	ephemeral: createMemoryBackend(),
	persistent,
	processManager: manager,
	user: 'user',
	hostname: 'vibeos',
});
const vfs = installGuestVfs(manager, layout, persistent);
const server = createNativeFs({ fs: layout, vfs }, () => {});
const mounts = Object.fromEntries(server.mounts());
const { api } = createClient({
	request: (pid, op, a, b, payload) => server.request(pid, op, a, b, payload),
	homeIno: mounts['/home/user'],
	tmpIno: mounts['/tmp'],
	bins: [],
});

// ---- the checks
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const failures = [];
let checks = 0;
const check = (what, got, want) => {
	checks++;
	const same = JSON.stringify(got) === JSON.stringify(want);
	console.log((same ? 'ok   ' : 'FAIL ') + what + (same ? '' : ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)));
	if (!same) failures.push(what);
};
const contentOf = async (path) => {
	const fd = (await api.open(path, O.RDONLY, 0)).value;
	if (fd < 0) return fd;
	const r = await api.pread(fd, 4096, 0);
	await api.close(fd);
	return r.value < 0 ? r.value : decoder.decode(r.bytes);
};

for (const base of ['/home/user', '/tmp']) {
	const dir = base + '/rename-regression';
	await api.mkdir(dir, 0o755);

	// a file open across its rename
	const fd = (await api.open(dir + '/a', O.RDWR | O.CREAT | O.TRUNC, 0o644)).value;
	check(base + ': open', fd >= 3, true);
	await api.write(fd, encoder.encode('before'));
	const ino = (await api.fstat(fd)).attr.ino;
	check(base + ': rename open file', (await api.rename(dir + '/a', dir + '/b')).value, 0);
	check(base + ': same inode at the new path', (await api.stat(dir + '/b')).attr?.ino, ino);
	check(base + ': open file still linked (fstat nlink)', (await api.fstat(fd)).attr.nlink, 1);
	await api.write(fd, encoder.encode('-after'));
	check(base + ': close', (await api.close(fd)).value, 0);
	await server.flush();
	check(base + ': both writes at the new path', await contentOf(dir + '/b'), 'before-after');
	check(base + ': old path gone', (await api.stat(dir + '/a')).value < 0, true);

	// a closed file renamed onto an existing one keeps its own number
	await api.close((await api.open(dir + '/c', O.WRONLY | O.CREAT, 0o644)).value);
	const cIno = (await api.stat(dir + '/c')).attr.ino;
	check(base + ': rename over existing file', (await api.rename(dir + '/c', dir + '/b')).value, 0);
	check(base + ': replacing file keeps its inode', (await api.stat(dir + '/b')).attr?.ino, cIno);

	// a directory renamed keeps its number
	await api.mkdir(dir + '/d', 0o755);
	const dIno = (await api.stat(dir + '/d')).attr.ino;
	check(base + ': rename directory', (await api.rename(dir + '/d', dir + '/e')).value, 0);
	check(base + ': directory keeps its inode', (await api.stat(dir + '/e')).attr?.ino, dIno);
}

await server.flush();
rmSync(out, { recursive: true, force: true });
console.log(
	'rename-regression: ' +
		(checks - failures.length) +
		'/' +
		checks +
		' checks pass (' +
		(nativeFsSource === join(repo, 'src/dom/nativeFs.ts') ? 'src/dom/nativeFs.ts' : nativeFsSource) +
		')'
);
process.exit(failures.length ? 1 : 0);
