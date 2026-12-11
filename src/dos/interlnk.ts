// INTERLNK and INTERSVR for the vibeDOS kernel. A client drive letter resolves to a drive on a
// server: a host directory tree (node fs in tooling, a FileSystemDirectoryHandle in the browser)
// or another VM's DosKernel. Redirected letters live in the kernel drive table like any other
// drive, so INT 21h file, directory and FindFirst calls reach the server with no guest driver.

import {
	DOS_ATTR_ARCHIVE,
	DOS_ATTR_DIRECTORY,
	DOS_ATTR_READONLY,
	type DosFileStat,
	type DosFsLike,
	type DosKernel,
} from './dosKernel';

export interface InterlnkServerDrive {
	letter: string;
	fs: DosFsLike;
	sizeBytes?: number;
	label?: string;
}

export interface InterlnkServer {
	readonly name: string;
	drives(): InterlnkServerDrive[];
}

// another VM's kernel, served drive for drive the way INTERSVR serves the machine it runs on
export class DosKernelServer implements InterlnkServer {
	constructor(readonly kernel: DosKernel, readonly name = 'vibeDOS') {}

	drives(): InterlnkServerDrive[] {
		const out: InterlnkServerDrive[] = [];
		for (const [idx, fs] of [...this.kernel.drives.entries()].sort((a, b) => a[0] - b[0])) {
			out.push({ letter: String.fromCharCode(65 + idx), fs });
		}
		return out;
	}
}

export interface HostDirEntry {
	name: string;
	isDir: boolean;
	size: number;
	mtimeMs: number;
	readOnly?: boolean;
}

// paths are '/'-separated and relative to the served root, '' being the root itself
export interface HostFsBackend {
	list(path: string): HostDirEntry[] | null;
	read(path: string): Uint8Array | null;
	write?(path: string, data: Uint8Array): boolean;
	remove?(path: string): boolean;
	mkdir?(path: string): boolean;
	rmdir?(path: string): boolean;
	rename?(from: string, to: string): boolean;
}

const SHORT_NAME_CHARS = /^[A-Z0-9!#$%&'()\-@^_`{}~]+$/;

function isShortName(upper: string): boolean {
	if (upper === '.' || upper === '..') return false;
	const dot = upper.indexOf('.');
	const base = dot < 0 ? upper : upper.slice(0, dot);
	const ext = dot < 0 ? '' : upper.slice(dot + 1);
	if (base.length < 1 || base.length > 8 || ext.length > 3 || ext.includes('.')) return false;
	return SHORT_NAME_CHARS.test(base) && (ext === '' || SHORT_NAME_CHARS.test(ext));
}

function shortPart(s: string, max: number): string {
	return s.toUpperCase().replace(/[^A-Z0-9!#$%&'()\-@^_`{}~]/g, '').slice(0, max);
}

// host names that are not valid 8.3 get BASE~N.EXT aliases, numbered in sorted order so the same
// tree always yields the same aliases
export function buildShortNames(names: string[]): Map<string, string> {
	const out = new Map<string, string>();
	const taken = new Set<string>();
	const sorted = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	for (const n of sorted) {
		const up = n.toUpperCase();
		if (isShortName(up) && !taken.has(up)) {
			out.set(up, n);
			taken.add(up);
		}
	}
	for (const n of sorted) {
		const up = n.toUpperCase();
		if (out.get(up) === n) continue;
		const dot = n.lastIndexOf('.');
		const base = shortPart(dot > 0 ? n.slice(0, dot) : n, 8) || 'FILE';
		const ext = dot > 0 ? shortPart(n.slice(dot + 1), 3) : '';
		for (let i = 1; i < 1_000_000; i++) {
			const tail = `~${i}`;
			const alias = base.slice(0, 8 - tail.length) + tail + (ext ? `.${ext}` : '');
			if (!taken.has(alias)) {
				out.set(alias, n);
				taken.add(alias);
				break;
			}
		}
	}
	return out;
}

function splitDosPath(relPath: string): string[] {
	return relPath.replace(/\\/g, '/').split('/').filter((s) => s.length > 0 && s !== '.').map((s) => s.toUpperCase());
}

export class HostTreeFs implements DosFsLike {
	private readonly dirCache = new Map<string, { byShort: Map<string, HostDirEntry>; shortOf: Map<string, string> }>();

	constructor(readonly backend: HostFsBackend, readonly readOnly = false) {}

	private dir(hostPath: string): { byShort: Map<string, HostDirEntry>; shortOf: Map<string, string> } | null {
		const hit = this.dirCache.get(hostPath);
		if (hit) return hit;
		const list = this.backend.list(hostPath);
		if (!list) return null;
		const byName = new Map(list.map((e) => [e.name, e]));
		const aliases = buildShortNames(list.map((e) => e.name));
		const byShort = new Map<string, HostDirEntry>();
		const shortOf = new Map<string, string>();
		for (const [alias, name] of aliases) {
			const e = byName.get(name);
			if (!e) continue;
			byShort.set(alias, e);
			shortOf.set(name, alias);
		}
		const d = { byShort, shortOf };
		this.dirCache.set(hostPath, d);
		return d;
	}

	private invalidate(hostDir: string): void {
		this.dirCache.delete(hostDir);
	}

	// maps a DOS path to the host path; the last component may be missing (create, mkdir)
	private resolve(relPath: string): { hostPath: string; parent: string; entry: HostDirEntry | null; leaf: string } | null {
		const parts = splitDosPath(relPath);
		let host = '';
		for (let i = 0; i < parts.length; i++) {
			const d = this.dir(host);
			if (!d) return null;
			const e = d.byShort.get(parts[i]);
			const last = i === parts.length - 1;
			if (!e) {
				if (!last) return null;
				return { hostPath: host ? `${host}/${parts[i]}` : parts[i], parent: host, entry: null, leaf: parts[i] };
			}
			if (!last && !e.isDir) return null;
			const next = host ? `${host}/${e.name}` : e.name;
			if (last) return { hostPath: next, parent: host, entry: e, leaf: parts[i] };
			host = next;
		}
		return { hostPath: '', parent: '', entry: { name: '', isDir: true, size: 0, mtimeMs: 0 }, leaf: '' };
	}

	private toStat(alias: string, e: HostDirEntry): DosFileStat {
		let attributes = e.isDir ? DOS_ATTR_DIRECTORY : DOS_ATTR_ARCHIVE;
		if (e.readOnly || this.readOnly) attributes |= DOS_ATTR_READONLY;
		return { name: alias, size: e.isDir ? 0 : e.size, attributes, mtime: new Date(e.mtimeMs) };
	}

	stat(relPath: string): DosFileStat | null {
		const r = this.resolve(relPath);
		if (!r || !r.entry) return null;
		return this.toStat(r.leaf, r.entry);
	}

	readFile(relPath: string): Uint8Array | null {
		const r = this.resolve(relPath);
		if (!r || !r.entry || r.entry.isDir) return null;
		return this.backend.read(r.hostPath);
	}

	writeFile(relPath: string, data: Uint8Array): boolean {
		if (this.readOnly || !this.backend.write) return false;
		const r = this.resolve(relPath);
		if (!r || !r.leaf || r.entry?.isDir) return false;
		const ok = this.backend.write(r.hostPath, data);
		this.invalidate(r.parent);
		return ok;
	}

	deleteFile(relPath: string): boolean {
		if (this.readOnly || !this.backend.remove) return false;
		const r = this.resolve(relPath);
		if (!r || !r.entry || r.entry.isDir) return false;
		const ok = this.backend.remove(r.hostPath);
		this.invalidate(r.parent);
		return ok;
	}

	mkdir(relPath: string): boolean {
		if (this.readOnly || !this.backend.mkdir) return false;
		const r = this.resolve(relPath);
		if (!r || !r.leaf || r.entry) return false;
		const ok = this.backend.mkdir(r.hostPath);
		this.invalidate(r.parent);
		return ok;
	}

	rmdir(relPath: string): boolean {
		if (this.readOnly || !this.backend.rmdir) return false;
		const r = this.resolve(relPath);
		if (!r || !r.leaf || !r.entry?.isDir) return false;
		const ok = this.backend.rmdir(r.hostPath);
		this.invalidate(r.parent);
		this.invalidate(r.hostPath);
		return ok;
	}

	rename(oldRelPath: string, newRelPath: string): boolean {
		if (this.readOnly || !this.backend.rename) return false;
		const a = this.resolve(oldRelPath);
		const b = this.resolve(newRelPath);
		if (!a || !a.entry || !a.leaf || !b || b.entry || !b.leaf) return false;
		const ok = this.backend.rename(a.hostPath, b.hostPath);
		this.invalidate(a.parent);
		this.invalidate(b.parent);
		if (a.entry.isDir) this.dirCache.clear();
		return ok;
	}

	listDir(relPath: string): DosFileStat[] | null {
		const r = this.resolve(relPath);
		if (!r || !r.entry?.isDir) return null;
		const d = this.dir(r.hostPath);
		if (!d) return null;
		const out: DosFileStat[] = [];
		for (const [alias, e] of d.byShort) out.push(this.toStat(alias, e));
		return out;
	}

	setAttributes(relPath: string): boolean {
		return this.stat(relPath) !== null && !this.readOnly;
	}

	// total bytes of regular files, for the size column of the INTERLNK table
	sizeBytes(): number {
		let total = 0;
		const walk = (host: string, depth: number): void => {
			if (depth > 32) return;
			for (const e of this.backend.list(host) ?? []) {
				const p = host ? `${host}/${e.name}` : e.name;
				if (e.isDir) walk(p, depth + 1);
				else total += e.size;
			}
		};
		walk('', 0);
		return total;
	}
}

interface NodeFsLike {
	readdirSync(p: string, o: { withFileTypes: true }): Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
	statSync(p: string): { size: number; mtimeMs: number; mode: number };
	readFileSync(p: string): Uint8Array;
	writeFileSync(p: string, d: Uint8Array): void;
	unlinkSync(p: string): void;
	mkdirSync(p: string): unknown;
	rmdirSync(p: string): void;
	renameSync(a: string, b: string): void;
}

// tooling side: the node fs module is passed in so this file stays importable in the browser
export function nodeHostBackend(fs: NodeFsLike, root: string, readOnly = false): HostFsBackend {
	const abs = (p: string): string => (p ? `${root.replace(/\/+$/, '')}/${p}` : root);
	const guard = <T>(fn: () => T, fail: T): T => {
		try {
			return fn();
		} catch {
			return fail;
		}
	};
	const backend: HostFsBackend = {
		list: (p) => guard(() => fs.readdirSync(abs(p), { withFileTypes: true })
			.filter((d) => d.isDirectory() || d.isFile())
			.map((d) => {
				const st = fs.statSync(abs(p ? `${p}/${d.name}` : d.name));
				return { name: d.name, isDir: d.isDirectory(), size: st.size, mtimeMs: st.mtimeMs, readOnly: (st.mode & 0o200) === 0 };
			}), null),
		read: (p) => guard(() => new Uint8Array(fs.readFileSync(abs(p))), null),
	};
	if (!readOnly) {
		backend.write = (p, d) => guard(() => (fs.writeFileSync(abs(p), d), true), false);
		backend.remove = (p) => guard(() => (fs.unlinkSync(abs(p)), true), false);
		backend.mkdir = (p) => guard(() => (fs.mkdirSync(abs(p)), true), false);
		backend.rmdir = (p) => guard(() => (fs.rmdirSync(abs(p)), true), false);
		backend.rename = (a, b) => guard(() => (fs.renameSync(abs(a), abs(b)), true), false);
	}
	return backend;
}

interface DirHandleLike {
	kind: 'directory';
	name: string;
	entries(): AsyncIterable<[string, DirHandleLike | FileHandleLike]>;
	getFileHandle(name: string, o?: { create?: boolean }): Promise<FileHandleLike>;
	getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<DirHandleLike>;
	removeEntry(name: string, o?: { recursive?: boolean }): Promise<void>;
}

interface FileHandleLike {
	kind: 'file';
	name: string;
	getFile(): Promise<{ size: number; lastModified: number; arrayBuffer(): Promise<ArrayBuffer> }>;
	createWritable?(): Promise<{ write(d: Uint8Array): Promise<void>; close(): Promise<void> }>;
}

// browser side: DOS file calls are synchronous and the File System Access API is not, so the tree
// is read once into memory and guest writes go back to the handle in the background, in order
export async function loadDirectoryHandle(root: DirHandleLike, readOnly = false): Promise<HostFsBackend & { flushed(): Promise<void> }> {
	const files = new Map<string, { data: Uint8Array; mtimeMs: number }>();
	const dirs = new Set<string>(['']);
	const walk = async (h: DirHandleLike, prefix: string): Promise<void> => {
		for await (const [name, child] of h.entries()) {
			const p = prefix ? `${prefix}/${name}` : name;
			if (child.kind === 'directory') {
				dirs.add(p);
				await walk(child, p);
			} else {
				const f = await child.getFile();
				files.set(p, { data: new Uint8Array(await f.arrayBuffer()), mtimeMs: f.lastModified });
			}
		}
	};
	await walk(root, '');

	let queue: Promise<void> = Promise.resolve();
	const enqueue = (job: () => Promise<void>): void => {
		queue = queue.then(job).catch(() => undefined);
	};
	const dirHandle = async (path: string, create: boolean): Promise<DirHandleLike> => {
		let h = root;
		for (const part of path.split('/').filter(Boolean)) h = await h.getDirectoryHandle(part, { create });
		return h;
	};
	const split = (p: string): [string, string] => {
		const i = p.lastIndexOf('/');
		return i < 0 ? ['', p] : [p.slice(0, i), p.slice(i + 1)];
	};
	const writeOut = (p: string, data: Uint8Array): void => enqueue(async () => {
		const [dir, name] = split(p);
		const fh = await (await dirHandle(dir, true)).getFileHandle(name, { create: true });
		const w = await fh.createWritable?.();
		if (!w) return;
		await w.write(data);
		await w.close();
	});
	const removeOut = (p: string): void => enqueue(async () => {
		const [dir, name] = split(p);
		await (await dirHandle(dir, false)).removeEntry(name, { recursive: true });
	});

	const backend: HostFsBackend & { flushed(): Promise<void> } = {
		list: (p) => {
			if (!dirs.has(p)) return null;
			const out: HostDirEntry[] = [];
			const prefix = p ? `${p}/` : '';
			for (const d of dirs) {
				if (d && d.startsWith(prefix) && !d.slice(prefix.length).includes('/')) {
					out.push({ name: d.slice(prefix.length), isDir: true, size: 0, mtimeMs: 0 });
				}
			}
			for (const [f, v] of files) {
				if (f.startsWith(prefix) && !f.slice(prefix.length).includes('/')) {
					out.push({ name: f.slice(prefix.length), isDir: false, size: v.data.length, mtimeMs: v.mtimeMs });
				}
			}
			return out;
		},
		read: (p) => {
			const f = files.get(p);
			return f ? new Uint8Array(f.data) : null;
		},
		flushed: () => queue,
	};
	if (readOnly) return backend;
	backend.write = (p, d) => {
		if (!dirs.has(split(p)[0])) return false;
		files.set(p, { data: new Uint8Array(d), mtimeMs: Date.now() });
		writeOut(p, d);
		return true;
	};
	backend.remove = (p) => {
		if (!files.delete(p)) return false;
		removeOut(p);
		return true;
	};
	backend.mkdir = (p) => {
		if (dirs.has(p) || !dirs.has(split(p)[0])) return false;
		dirs.add(p);
		enqueue(async () => {
			await dirHandle(p, true);
		});
		return true;
	};
	backend.rmdir = (p) => {
		if (!dirs.has(p) || p === '') return false;
		const prefix = `${p}/`;
		for (const k of [...files.keys(), ...dirs]) if (k.startsWith(prefix)) return false;
		dirs.delete(p);
		removeOut(p);
		return true;
	};
	backend.rename = (a, b) => {
		const f = files.get(a);
		if (!f || files.has(b) || !dirs.has(split(b)[0])) return false;
		files.delete(a);
		files.set(b, f);
		writeOut(b, f.data);
		removeOut(a);
		return true;
	};
	return backend;
}

interface Redirection {
	server: InterlnkServer;
	serverLetter: string;
}

// a client letter's view of one server drive; looked up on every call so INTERSVR side remounts
// and a dropped link show up at once, as "not ready" rather than stale data
class RedirectedFs implements DosFsLike {
	constructor(private readonly link: Redirection) {}

	private target(): DosFsLike | null {
		const d = this.link.server.drives().find((x) => x.letter === this.link.serverLetter);
		return d ? d.fs : null;
	}

	stat(p: string): DosFileStat | null { return this.target()?.stat(p) ?? null; }
	readFile(p: string): Uint8Array | null { return this.target()?.readFile(p) ?? null; }
	writeFile(p: string, d: Uint8Array, a?: number): boolean { return this.target()?.writeFile(p, d, a) ?? false; }
	deleteFile(p: string): boolean { return this.target()?.deleteFile(p) ?? false; }
	mkdir(p: string): boolean { return this.target()?.mkdir(p) ?? false; }
	rmdir(p: string): boolean { return this.target()?.rmdir(p) ?? false; }
	rename(a: string, b: string): boolean { return this.target()?.rename(a, b) ?? false; }
	listDir(p: string): DosFileStat[] | null { return this.target()?.listDir(p) ?? null; }
	setAttributes(p: string, a: number): boolean { return this.target()?.setAttributes(p, a) ?? false; }
}

export interface InterlnkOptions {
	// client letters the driver reserves (DEVICE=INTERLNK.EXE /DRIVES:n, default 3)
	driveCount?: number;
	// first letter after the client's own drives, as the driver picks it at load time
	firstLetter?: string;
	port?: string;
}

function formatSize(bytes: number | undefined): string {
	if (bytes == null) return '';
	return `(${Math.max(1, Math.round(bytes / (1024 * 1024)))}Mb)`;
}

function letterOf(arg: string): string | null {
	const m = /^([A-Za-z]):?$/.exec(arg.trim());
	return m ? m[1].toUpperCase() : null;
}

export class Interlnk {
	readonly letters: string[];
	readonly port: string;
	private server: InterlnkServer | null = null;
	private readonly links = new Map<string, Redirection>();

	constructor(readonly kernel: DosKernel, options: InterlnkOptions = {}) {
		const count = Math.max(0, Math.min(26, options.driveCount ?? 3));
		let first = (options.firstLetter ?? '').toUpperCase().charCodeAt(0) - 65;
		if (!(first >= 0 && first < 26)) {
			first = 2;
			while (first < 26 && kernel.drives.has(first)) first++;
		}
		this.letters = [];
		for (let i = first; i < 26 && this.letters.length < count; i++) this.letters.push(String.fromCharCode(65 + i));
		this.port = options.port ?? 'LPT1';
		kernel.hostPrograms.set('INTERLNK', (args) => this.command(args));
	}

	// connecting maps the client letters to the server's drives in order, as the driver does when
	// it first finds INTERSVR on the port
	connect(server: InterlnkServer): void {
		this.disconnect();
		this.server = server;
		const drives = server.drives();
		for (let i = 0; i < this.letters.length && i < drives.length; i++) {
			this.map(this.letters[i], drives[i].letter);
		}
	}

	disconnect(): void {
		for (const l of [...this.links.keys()]) this.unmap(l);
		this.server = null;
	}

	map(clientLetter: string, serverLetter: string): boolean {
		const c = clientLetter.toUpperCase();
		const s = serverLetter.toUpperCase();
		if (!this.server || !this.letters.includes(c)) return false;
		if (!this.server.drives().some((d) => d.letter === s)) return false;
		const link = { server: this.server, serverLetter: s };
		this.links.set(c, link);
		this.kernel.mountDrive(c, new RedirectedFs(link));
		return true;
	}

	unmap(clientLetter: string): boolean {
		const c = clientLetter.toUpperCase();
		if (!this.links.delete(c)) return false;
		this.kernel.unmountDrive(c);
		return true;
	}

	redirections(): Array<{ client: string; server: string }> {
		return [...this.links.entries()].map(([client, l]) => ({ client, server: l.serverLetter }));
	}

	statusText(): string {
		const rows: string[] = [
			`Port=${this.port}`,
			'',
			'     This Computer            Other Computer',
			'        (Client)                 (Server)',
			'     -----------------        -----------------',
		];
		const drives = this.server?.drives() ?? [];
		for (const l of this.letters) {
			const link = this.links.get(l);
			if (!link) {
				rows.push(`          ${l}:`);
				continue;
			}
			const d = drives.find((x) => x.letter === link.serverLetter);
			const size = d ? formatSize(d.sizeBytes ?? (d.fs instanceof HostTreeFs ? d.fs.sizeBytes() : undefined)) : '';
			const label = d?.label ? ` ${d.label}` : '';
			rows.push(`          ${l}:          equals      ${link.serverLetter}: ${size}${label}`.trimEnd());
		}
		return `${rows.join('\n')}\n`;
	}

	// INTERLNK [client:[=][server:]]
	command(args: string): number {
		const a = args.trim();
		if (a === '' ) {
			this.kernel.writeConsole(this.statusText());
			return 0;
		}
		if (/^\/\?$/.test(a)) {
			this.kernel.writeConsole(
				'Redirects drives on an Interlnk client to drives on an Interlnk server.\n\n' +
				'INTERLNK [client[:]=[server][:]]\n\n' +
				'  client  Specifies the letter of a client drive that is redirected to a drive\n' +
				'          on the Interlnk server.\n' +
				'  server  Specifies the letter of a drive on the Interlnk server that will be\n' +
				'          redirected. If no letter is specified, the client drive is no longer\n' +
				'          redirected.\n\n' +
				'Type INTERLNK with no parameters to display the status of Interlnk.\n',
			);
			return 0;
		}
		if (!this.server) {
			this.kernel.writeConsole('Connection NOT established. Make sure INTERSVR is running on the server.\n');
			return 1;
		}
		const eq = a.indexOf('=');
		const client = letterOf(eq < 0 ? a : a.slice(0, eq));
		const serverArg = eq < 0 ? '' : a.slice(eq + 1).trim();
		if (!client || !this.letters.includes(client)) {
			this.kernel.writeConsole(`Invalid drive letter.\n`);
			return 1;
		}
		if (serverArg === '') {
			this.unmap(client);
		} else {
			const server = letterOf(serverArg);
			if (!server || !this.map(client, server)) {
				this.kernel.writeConsole(`Invalid drive letter.\n`);
				return 1;
			}
		}
		this.kernel.writeConsole(this.statusText());
		return 0;
	}
}
