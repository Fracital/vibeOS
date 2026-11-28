// The guest filesystem of src/dom/guestFs.ts and src/dom/guestVfs.ts under
// Dusk's real mount table, for node:test. The persistent store runs on an
// in-memory stand-in for the OPFS directory handles guestFs.ts uses, so no
// browser profile or user file is touched. Import this module before any
// src/ TypeScript module: it resolves their extensionless sibling imports.
import { registerHooks } from 'node:module';

// src/ imports its siblings without the .ts extension (Astro resolves them).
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
				chunks.push(
					typeof data === 'string'
						? new TextEncoder().encode(data)
						: new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength)
				);
			},
			close: async () => {
				const next = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
				let at = 0;
				for (const chunk of chunks) {
					next.set(chunk, at);
					at += chunk.length;
				}
				this.data = next;
				this.lastModified = Date.now();
			},
			abort: async () => {},
		};
	}
}
export class FakeDirectory {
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
// pid 42 is the guest process (uid 1000), child of pid 1.
export const bootGuest = async () => {
	const root = new FakeDirectory('');
	const persistent = await createGuestFsBackend({ root, lockName: 'guest-vfs-fixture-' + ++lockCount });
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
	return { root, persistent, layout, vfs, manager };
};
