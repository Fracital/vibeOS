// open(2) create mode through src/dom/guestFs.ts and src/dom/guestVfs.ts:
// O_CREAT applies the requested mode less the caller's umask in the same
// step that creates the name (mkstemp's O_CREAT|O_EXCL 0600). The guest
// filesystem runs here on an in-memory stand-in for the OPFS directory
// handles it uses, under Dusk's real mount table, so no browser profile or
// user file is touched. Expected modes come from real Linux open(2) in a
// temporary directory on this host.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { mkdtempSync, openSync, closeSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// src/dom imports its siblings without the .ts extension (Astro resolves them).
registerHooks({
	resolve(specifier, context, next) {
		if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/.test(specifier) && context.parentURL?.endsWith('.ts'))
			return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});
const { createGuestFsBackend } = await import('../src/dom/guestFs.ts');
const { installGuestVfs } = await import('../src/dom/guestVfs.ts');
const { createLayoutBackend, createMemoryBackend } = await import('@nightnetwork/dusk');

const O_RDONLY = 0, O_WRONLY = 1, O_RDWR = 2, O_CREAT = 64, O_EXCL = 128, O_TRUNC = 512;

// The subset of FileSystemDirectoryHandle and FileSystemFileHandle that
// guestFs.ts calls, with the DOMException names Chromium raises.
const domError = (name) => new DOMException(name, name);
class FakeFile {
	kind = 'file';
	constructor(name) {
		this.name = name;
		this.data = new Uint8Array(0);
		this.lastModified = Date.now();
	}
	async getFile() {
		return new File([this.data], this.name, { lastModified: this.lastModified });
	}
	async createWritable() {
		const chunks = [];
		return {
			write: async (data) => {
				chunks.push(typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength));
			},
			close: async () => {
				const size = chunks.reduce((total, chunk) => total + chunk.length, 0);
				const next = new Uint8Array(size);
				let at = 0;
				for (const chunk of chunks) next.set(chunk, (at += chunk.length) - chunk.length);
				this.data = next;
				this.lastModified = Date.now();
			},
			abort: async () => {},
		};
	}
}
class FakeDirectory {
	kind = 'directory';
	constructor(name) {
		this.name = name;
		this.children = new Map();
	}
	async getDirectoryHandle(name, options = {}) {
		const child = this.children.get(name);
		if (child?.kind === 'directory') return child;
		if (child) throw domError('TypeMismatchError');
		if (!options.create) throw domError('NotFoundError');
		const made = new FakeDirectory(name);
		this.children.set(name, made);
		return made;
	}
	async getFileHandle(name, options = {}) {
		const child = this.children.get(name);
		if (child?.kind === 'file') return child;
		if (child) throw domError('TypeMismatchError');
		if (!options.create) throw domError('NotFoundError');
		const made = new FakeFile(name);
		this.children.set(name, made);
		return made;
	}
	async removeEntry(name, options = {}) {
		const child = this.children.get(name);
		if (!child) throw domError('NotFoundError');
		if (child.kind === 'directory' && child.children.size && !options.recursive)
			throw domError('InvalidModificationError');
		this.children.delete(name);
	}
	async *entries() {
		for (const entry of [...this.children]) yield entry;
	}
	async *keys() {
		for (const name of [...this.children.keys()]) yield name;
	}
}

let lockCount = 0;
const boot = async () => {
	const root = new FakeDirectory('');
	const persistent = await createGuestFsBackend({ root, lockName: 'guest-open-mode-' + ++lockCount });
	const records = new Map([
		[1, { ppid: 1, cwd: '/', env: {} }],
		[42, { ppid: 1, cwd: '/home/user', env: {} }],
	]);
	const manager = {
		getProcessRecord: (pid) => records.get(pid),
		getBinarySource: () => undefined,
		loadBinarySource: async () => undefined,
		hasBinary: () => false,
		// installGuestVfs extends the guest IPC table Dusk builds per process
		buildFuncs: () => ({}),
	};
	const layout = await createLayoutBackend({
		ephemeral: createMemoryBackend(),
		persistent,
		processManager: manager,
		user: 'user',
		hostname: 'vibeos',
	});
	const vfs = installGuestVfs(manager, layout, persistent);
	// counted after installGuestVfs wrapped the store: a create mode must
	// never be applied by a later chmod
	let chmods = 0;
	const chmod = persistent.chmod;
	persistent.chmod = (...args) => (chmods++, chmod(...args));
	await layout.mkdir('/home/user/t', {}, { pid: 42 });
	await layout.mkdir('/tmp/t', {}, { pid: 42 });
	return { root, persistent, layout, vfs, chmods: () => chmods };
};
const caller = { pid: 42 };
const permissions = (stat) => stat.mode & 0o7777;

// Real Linux answers for open(path, flags, mode) under a umask.
const scratch = mkdtempSync(join(tmpdir(), 'vibe-open-mode-'));
let serial = 0;
// existing is the mode of a file already at the path before the O_CREAT open.
const linuxMode = (umask, mode, existing) => {
	const path = join(scratch, String(serial++));
	const previous = process.umask(0);
	try {
		if (existing !== undefined) closeSync(openSync(path, 'wx', existing));
		process.umask(umask);
		closeSync(openSync(path, existing !== undefined ? 'a' : 'wx+', mode));
	} finally {
		process.umask(previous);
	}
	return statSync(path).mode & 0o7777;
};
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const cases = [
	{ umask: 0o022, mode: 0o600 },
	{ umask: 0o077, mode: 0o600 },
	{ umask: 0o077, mode: 0o666 },
	{ umask: 0o022, mode: 0o640 },
	{ umask: 0o027, mode: 0o777 },
	{ umask: 0o022, mode: 0o400 },
];

for (const area of ['/home/user/t', '/tmp/t']) {
	test('O_CREAT|O_EXCL mode less umask in ' + area + ', matching Linux', async () => {
		const { layout, vfs, chmods } = await boot();
		for (const [index, { umask, mode }] of cases.entries()) {
			vfs.umask(42, umask);
			const path = area + '/excl' + index;
			const expected = linuxMode(umask, mode);
			// the creator may open O_RDWR even when the new mode denies it
			const opened = await layout.openHandle(path, O_RDWR | O_CREAT | O_EXCL, caller, mode);
			assert.equal(permissions(await vfs.lstat(path, caller)), expected, path);
			await layout.writeHandle(opened.handle, new TextEncoder().encode('bytes'), 0, caller);
			await layout.closeHandle(opened.handle, caller);
			assert.equal(permissions(await vfs.lstat(path, caller)), expected, path + ' after close');
			await assert.rejects(layout.openHandle(path, O_RDWR | O_CREAT | O_EXCL, caller, mode), { code: 'EEXIST' });
			assert.equal(permissions(await vfs.lstat(path, caller)), expected, path + ' after EEXIST');
		}
		assert.equal(chmods(), 0);
	});

	test('non-exclusive O_CREAT keeps an existing mode in ' + area + ', creates with the mode otherwise', async () => {
		const { layout, vfs, chmods } = await boot();
		vfs.umask(42, 0o022);
		await layout.writeFile(area + '/old', 'old', caller);
		const before = permissions(await vfs.lstat(area + '/old', caller));
		assert.equal(before, linuxMode(0o022, 0o666));
		for (const flags of [O_WRONLY | O_CREAT, O_WRONLY | O_CREAT | O_TRUNC, O_RDONLY | O_CREAT]) {
			const opened = await layout.openHandle(area + '/old', flags, caller, 0o600);
			await layout.closeHandle(opened.handle, caller);
			assert.equal(permissions(await vfs.lstat(area + '/old', caller)), linuxMode(0o022, 0o600, before));
		}
		vfs.umask(42, 0o027);
		const opened = await layout.openHandle(area + '/new', O_WRONLY | O_CREAT | O_TRUNC, caller, 0o600);
		assert.equal(permissions(await vfs.lstat(area + '/new', caller)), linuxMode(0o027, 0o600));
		await layout.closeHandle(opened.handle, caller);
		// without O_CREAT the mode argument is ignored, as open(2) does
		await assert.rejects(layout.openHandle(area + '/missing', O_WRONLY, caller, 0o600), { code: 'ENOENT' });
		assert.equal(chmods(), 0);
	});

	test('the new name never shows another mode while the create runs in ' + area, async () => {
		const { layout, vfs } = await boot();
		vfs.umask(42, 0o022);
		const path = area + '/raced';
		const seen = [];
		const poll = async () => {
			for (let round = 0; round < 40; round++) {
				try {
					seen.push(permissions(await vfs.lstat(path, caller)));
				} catch (error) {
					assert.equal(error.code, 'ENOENT');
				}
				await new Promise((resolve) => setImmediate(resolve));
			}
		};
		const create = (async () => {
			await new Promise((resolve) => setImmediate(resolve));
			const opened = await layout.openHandle(path, O_RDWR | O_CREAT | O_EXCL, caller, 0o600);
			await layout.closeHandle(opened.handle, caller);
		})();
		await Promise.all([poll(), poll(), create]);
		assert.ok(seen.length > 0);
		assert.deepEqual([...new Set(seen)], [0o600]);
	});
}

test('existing callers without a mode keep the umask default', async () => {
	const { layout, vfs } = await boot();
	for (const area of ['/home/user/t', '/tmp/t']) {
		for (const umask of [0o022, 0o077]) {
			vfs.umask(42, umask);
			const path = area + '/plain' + umask.toString(8);
			const opened = await layout.openHandle(path, O_WRONLY | O_CREAT | O_EXCL, caller);
			await layout.closeHandle(opened.handle, caller);
			assert.equal(permissions(await vfs.lstat(path, caller)), linuxMode(umask, 0o666), path);
		}
	}
});

test('the persistent store records the mode in the publish that creates the name', async () => {
	const { root, persistent } = await boot();
	const journals = [];
	const meta = await root.getFileHandle('.vibeos-inodes.json');
	const writable = meta.createWritable.bind(meta);
	meta.createWritable = async () => {
		const stream = await writable();
		const close = stream.close;
		stream.close = async () => {
			await close();
			journals.push(JSON.parse(await (await meta.getFile()).text()).entries);
		};
		return stream;
	};
	const opened = await persistent.openHandle('/store', O_RDWR | O_CREAT | O_EXCL, undefined, 0o600);
	await persistent.closeHandle(opened.handle);
	const published = journals.filter((entries) => '/store' in entries);
	assert.ok(published.length > 0);
	for (const entries of published) assert.equal(entries['/store'].mode, 0o600);
	assert.equal(permissions(await persistent.lstat('/store')), 0o600);
	await assert.rejects(persistent.openHandle('/store', O_RDWR | O_CREAT | O_EXCL, undefined, 0o600), { code: 'EEXIST' });
	await assert.rejects(persistent.openHandle('/bad', O_RDWR | O_CREAT, undefined, -1), { code: 'EINVAL' });
});
