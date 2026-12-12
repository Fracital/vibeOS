// Direct VFS access for kernel32 and shell32 file calls in the Win32 HLE.
//
// CreateFile used to go through NtKernel.NtCreateFile (exists, a case-insensitive
// walk, stat, an object manager handle), and every ReadFile and WriteFile through
// NtReadFile/NtWriteFile, which looked the handle up and re-read the whole file from
// the fs (exists plus readFileBytes) on each call; WriteFile then wrote it all back.
// FindFirstFile did readdir plus one awaited stat per entry, in series. Explorer's
// folder views and every app's file access paid that per call.
//
// Here a path resolves once to a DirectFile kept in the kernel32 handle. Reads come
// from the file's bytes in memory (loaded with one fs read, reloaded only when the fs
// write generation shows another writer touched the fs), writes update those bytes
// and store them with one writeFileBytes, and directory listings take one call
// (listDirWithStats when the fs has it, otherwise readdir plus stats in parallel).
// Results are cached per fs write generation, so the stats a listing returns answer
// the GetFileAttributes and FindNextFile calls that follow without touching the fs,
// and the HLE serves those on its synchronous dispatch path with no Promise.
//
// NtCreateFile and friends stay for code that calls ntdll directly.

import type { NtFsLike, NtFsStat } from '../types';
import { changedSince, fsWriteState, normalizeLogPath, writesSince, type FsWriteState } from './fileReadCache';

export interface DirectVfsEntry {
	name: string;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

// an fs that lists a directory with sizes and times in one call (CatalogShadowFs)
export interface DirectListingFs {
	listDirWithStats(posixDir: string): Promise<DirectVfsEntry[]>;
}

export interface DirectFile {
	readonly posixPath: string;
	readonly isDirectory: boolean;
	// file contents; null until the first read or write loads them
	bytes: Uint8Array | null;
	size: number;
	mtimeMs: number;
	// fs write generation the bytes are current for
	gen: number;
	refs: number;
}

// CreateFile dwCreationDisposition values
export const CREATE_NEW = 1;
export const CREATE_ALWAYS = 2;
export const OPEN_EXISTING = 3;
export const OPEN_ALWAYS = 4;
export const TRUNCATE_EXISTING = 5;

export const ERROR_FILE_NOT_FOUND = 2;
export const ERROR_PATH_NOT_FOUND = 3;
export const ERROR_ACCESS_DENIED = 5;
export const ERROR_FILE_EXISTS = 80;
export const ERROR_ALREADY_EXISTS = 183;

export type DirectOpenResult =
	| { file: DirectFile; existed: boolean; posixPath: string }
	| { error: number };

const hasListing = (fs: NtFsLike): fs is NtFsLike & DirectListingFs =>
	typeof (fs as Partial<DirectListingFs>).listDirWithStats === 'function';

const parentOf = (p: string): string => {
	const i = p.lastIndexOf('/');
	return i > 0 ? p.slice(0, i) : '/';
};

const childOf = (dir: string, name: string): string => (dir === '/' ? `/${name}` : `${dir}/${name}`);

// entries kept across generations at most; a listing of System32 is about 3,000
const MAX_CACHED_PATHS = 50_000;

// a cached listing at least this long gets a lowercased name index for the case-insensitive
// walk; a 10,000 entry directory cost 135 us per component match by linear scan
const NAME_INDEX_MIN_ENTRIES = 32;

export class DirectVfs {
	private readonly fs: NtFsLike;
	private readonly state: FsWriteState;
	private readonly openFiles = new Map<string, DirectFile>();
	// hits keyed by lowercased path with the stored spelling; misses keyed by lowercased path
	// with each exact spelling known missing, since another spelling of a missing path may
	// still exist
	private readonly statCache = new Map<string, { posixPath: string; stat: NtFsStat }>();
	private readonly missCache = new Map<string, Set<string>>();
	private missCount = 0;
	private readonly listCache = new Map<string, DirectVfsEntry[] | null>();
	// lowercased name -> entry for a cached listing, keyed by the cached array so a listing that
	// is replaced or evicted takes its index with it
	private readonly nameIndex = new WeakMap<DirectVfsEntry[], Map<string, DirectVfsEntry>>();
	private cacheGen: number;

	constructor(fs: NtFsLike) {
		this.fs = fs;
		this.state = fsWriteState(fs);
		this.cacheGen = this.state.gen;
	}

	private clearCaches(): void {
		this.statCache.clear();
		this.missCache.clear();
		this.missCount = 0;
		this.listCache.clear();
	}

	// drop what a mutation of `written` (lowercased) may have changed: the path and every parent
	// up to the root (their listings and stats), and for rm and rename everything under it.
	// Clearing all caches on every write made one log line written by an app re-list System32
	// (10,000 fs calls in a 10,000 entry directory) on its next open there.
	private evictRelated(written: string, recursive: boolean): void {
		if (written === '/' && recursive) {
			this.clearCaches();
			return;
		}
		for (let p = written; ; p = parentOf(p)) {
			this.statCache.delete(p);
			const misses = this.missCache.get(p);
			if (misses) {
				this.missCount -= misses.size;
				this.missCache.delete(p);
			}
			this.listCache.delete(p);
			if (p === '/') break;
		}
		if (!recursive) return;
		const under = written + '/';
		for (const k of this.statCache.keys()) if (k.startsWith(under)) this.statCache.delete(k);
		for (const [k, misses] of this.missCache) {
			if (!k.startsWith(under)) continue;
			this.missCount -= misses.size;
			this.missCache.delete(k);
		}
		for (const k of this.listCache.keys()) if (k.startsWith(under)) this.listCache.delete(k);
	}

	private syncCaches(): void {
		if (this.state.gen === this.cacheGen) return;
		const writes = writesSince(this.state, this.cacheGen);
		if (writes === null || writes.some((w) => w.paths === null)) {
			this.clearCaches();
		} else {
			for (const w of writes) for (const p of w.paths!) this.evictRelated(p, w.recursive);
		}
		this.cacheGen = this.state.gen;
	}

	private remember(posixPath: string, st: NtFsStat | null): void {
		if (this.statCache.size + this.missCount >= MAX_CACHED_PATHS) {
			this.statCache.clear();
			this.missCache.clear();
			this.missCount = 0;
		}
		const key = posixPath.toLowerCase();
		if (st) {
			this.statCache.set(key, { posixPath, stat: st });
			return;
		}
		let misses = this.missCache.get(key);
		if (!misses) {
			misses = new Set();
			this.missCache.set(key, misses);
		}
		if (!misses.has(posixPath)) {
			misses.add(posixPath);
			this.missCount++;
		}
	}

	// the cached entry named `lowerName` in a listing, through the name index for long listings
	private findChild(posixDir: string, entries: DirectVfsEntry[], lowerName: string): DirectVfsEntry | undefined {
		const raw = this.listCache.get(posixDir.toLowerCase());
		if (!raw || raw.length < NAME_INDEX_MIN_ENTRIES) return entries.find((e) => e.name.toLowerCase() === lowerName);
		let index = this.nameIndex.get(raw);
		if (!index) {
			index = new Map();
			// the first spelling wins, as the linear scan returned it
			for (const e of raw) {
				const k = e.name.toLowerCase();
				if (!index.has(k)) index.set(k, e);
			}
			this.nameIndex.set(raw, index);
		}
		return index.get(lowerName);
	}

	// size and time of a file open for writing, which the fs may lag behind
	private overlayOpen(posixPath: string, st: NtFsStat | null): NtFsStat | null {
		const open = this.openFiles.get(posixPath.toLowerCase());
		if (!open || open.isDirectory || open.bytes === null) return st;
		return { isFile: true, isDirectory: false, size: open.size, mtimeMs: open.mtimeMs };
	}

	// cached stat: undefined when not cached, null when known missing
	// a cached hit matches any spelling, so this answers case-insensitively
	statSync(posixPath: string): NtFsStat | null | undefined {
		this.syncCaches();
		const hit = this.statCache.get(posixPath.toLowerCase());
		if (hit) return this.overlayOpen(hit.posixPath, hit.stat);
		return this.missCache.get(posixPath.toLowerCase())?.has(posixPath) ? null : undefined;
	}

	// a result read at generation `gen` may be cached: nothing touching the path changed since,
	// and the spelling is normalized, so the write log's paths can find it again for eviction
	private cacheable(posixPath: string, gen: number): boolean {
		return normalizeLogPath(posixPath) === posixPath.toLowerCase() && !changedSince(this.state, gen, posixPath);
	}

	async stat(posixPath: string): Promise<NtFsStat | null> {
		const cached = this.statSync(posixPath);
		if (cached !== undefined) return cached;
		const gen = this.state.gen;
		let st: NtFsStat | null;
		try {
			st = await this.fs.stat(posixPath);
		} catch {
			st = null;
		}
		if (this.cacheable(posixPath, gen)) this.remember(posixPath, st);
		return this.overlayOpen(posixPath, st);
	}

	listSync(posixDir: string): DirectVfsEntry[] | null | undefined {
		this.syncCaches();
		return this.listCache.get(posixDir.toLowerCase());
	}

	// every entry of a directory with its size and time; null when it is not a directory
	async list(posixDir: string): Promise<DirectVfsEntry[] | null> {
		const cached = this.listSync(posixDir);
		if (cached !== undefined) return cached;
		const gen = this.state.gen;
		let entries: DirectVfsEntry[] | null;
		try {
			if (hasListing(this.fs)) {
				entries = await this.fs.listDirWithStats(posixDir);
			} else {
				const names = await this.fs.readdir(posixDir);
				entries = await Promise.all(
					names.map(async (name) => {
						try {
							const st = await this.fs.stat(childOf(posixDir, name));
							return { name, isDirectory: st.isDirectory, size: st.size, mtimeMs: st.mtimeMs ?? 0 };
						} catch {
							return { name, isDirectory: false, size: 0, mtimeMs: 0 };
						}
					}),
				);
			}
		} catch {
			entries = null;
		}
		if (this.cacheable(posixDir, gen)) {
			if (this.listCache.size >= 4096) this.listCache.clear();
			this.listCache.set(posixDir.toLowerCase(), entries);
			if (entries) {
				this.remember(posixDir, { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 });
				for (const e of entries) {
					this.remember(childOf(posixDir, e.name), {
						isFile: !e.isDirectory,
						isDirectory: e.isDirectory,
						size: e.size,
						mtimeMs: e.mtimeMs,
					});
				}
			}
		}
		if (!entries) return null;
		// open files written through a handle report their current size
		return entries.map((e) => {
			const open = this.openFiles.get(childOf(posixDir, e.name).toLowerCase());
			return open && open.bytes !== null && !open.isDirectory ? { ...e, size: open.size, mtimeMs: open.mtimeMs } : e;
		});
	}

	// the stored spelling of a path matched case-insensitively, as NTFS opens it;
	// null when some component does not exist
	async resolve(posixPath: string): Promise<{ posixPath: string; stat: NtFsStat } | null> {
		this.syncCaches();
		const cached = this.statCache.get(posixPath.toLowerCase());
		if (cached) return { posixPath: cached.posixPath, stat: this.overlayOpen(cached.posixPath, cached.stat)! };
		const direct = await this.stat(posixPath);
		if (direct) return { posixPath, stat: direct };
		const parts = posixPath.split('/').filter(Boolean);
		let cur = '';
		let i = 0;
		// longest prefix that exists as spelled; the walk then matches the rest by listing
		for (let n = parts.length - 1; n > 0; n--) {
			const prefix = `/${parts.slice(0, n).join('/')}`;
			const st = await this.stat(prefix);
			if (st?.isDirectory) {
				cur = prefix;
				i = n;
				break;
			}
		}
		if (!cur) cur = '/';
		for (; i < parts.length; i++) {
			const entries = await this.list(cur);
			const want = parts[i].toLowerCase();
			const hit = entries ? this.findChild(cur, entries, want) : undefined;
			if (!hit) return null;
			cur = childOf(cur, hit.name);
		}
		const st = await this.stat(cur);
		return st ? { posixPath: cur, stat: st } : null;
	}

	// CreateFile: one resolve, then the file object every handle on the path shares
	async open(posixPath: string, write: boolean, disposition: number): Promise<DirectOpenResult> {
		const found = await this.resolve(posixPath);
		if (found) {
			if (disposition === CREATE_NEW) return { error: ERROR_FILE_EXISTS };
			if (found.stat.isDirectory && write) return { error: ERROR_ACCESS_DENIED };
			const file = this.acquire(found.posixPath, found.stat);
			if (!found.stat.isDirectory && (disposition === CREATE_ALWAYS || disposition === TRUNCATE_EXISTING)) {
				await this.truncate(file, 0);
			}
			return { file, existed: true, posixPath: found.posixPath };
		}
		if (disposition === OPEN_EXISTING || disposition === TRUNCATE_EXISTING) {
			const parent = await this.stat(parentOf(posixPath));
			return { error: parent?.isDirectory ? ERROR_FILE_NOT_FOUND : ERROR_PATH_NOT_FOUND };
		}
		// a new file goes into the parent's stored spelling
		const parentPath = parentOf(posixPath);
		const parent = parentPath === '/' ? { posixPath: '/', stat: { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 } } : await this.resolve(parentPath);
		if (!parent || !parent.stat.isDirectory) return { error: ERROR_PATH_NOT_FOUND };
		const target = childOf(parent.posixPath, posixPath.slice(posixPath.lastIndexOf('/') + 1));
		const now = Date.now();
		const file = this.acquire(target, { isFile: true, isDirectory: false, size: 0, mtimeMs: now });
		file.bytes = new Uint8Array(0);
		await this.store(file);
		return { file, existed: false, posixPath: target };
	}

	private acquire(posixPath: string, st: NtFsStat): DirectFile {
		const key = posixPath.toLowerCase();
		const open = this.openFiles.get(key);
		if (open) {
			open.refs++;
			return open;
		}
		const file: DirectFile = {
			posixPath,
			isDirectory: st.isDirectory,
			bytes: null,
			size: st.size,
			mtimeMs: st.mtimeMs || Date.now(),
			gen: -1,
			refs: 1,
		};
		this.openFiles.set(key, file);
		return file;
	}

	release(file: DirectFile): void {
		if (--file.refs > 0) return;
		const key = file.posixPath.toLowerCase();
		if (this.openFiles.get(key) === file) this.openFiles.delete(key);
	}

	// the bytes are current unless something wrote this path since they were loaded; a write to
	// another file only moves the generation they are current for
	private current(file: DirectFile): boolean {
		if (file.bytes === null || file.gen < 0) return false;
		if (file.gen === this.state.gen) return true;
		if (changedSince(this.state, file.gen, file.posixPath)) return false;
		file.gen = this.state.gen;
		return true;
	}

	private async load(file: DirectFile): Promise<Uint8Array> {
		if (this.current(file)) return file.bytes!;
		const gen = this.state.gen;
		let bytes: Uint8Array;
		try {
			bytes = await this.fs.readFileBytes(file.posixPath);
		} catch {
			bytes = file.bytes ?? new Uint8Array(0);
		}
		file.bytes = bytes;
		file.size = bytes.byteLength;
		file.gen = changedSince(this.state, gen, file.posixPath) ? -1 : this.state.gen;
		return bytes;
	}

	readSync(file: DirectFile, position: number, length: number): Uint8Array | null {
		if (!this.current(file)) return null;
		return this.slice(file, position, length);
	}

	async read(file: DirectFile, position: number, length: number): Promise<Uint8Array> {
		if (file.isDirectory) return new Uint8Array(0);
		await this.load(file);
		return this.slice(file, position, length);
	}

	private slice(file: DirectFile, position: number, length: number): Uint8Array {
		const bytes = file.bytes!;
		const pos = Math.max(0, position);
		if (pos >= file.size || length <= 0) return new Uint8Array(0);
		return bytes.subarray(pos, Math.min(file.size, pos + length));
	}

	// WriteFile: the bytes change in memory, then one writeFileBytes stores them
	async write(file: DirectFile, position: number, data: Uint8Array): Promise<number> {
		if (file.isDirectory) return 0;
		let bytes = await this.load(file);
		const end = Math.max(0, position) + data.byteLength;
		if (end > bytes.byteLength) {
			const grown = new Uint8Array(Math.max(end, Math.min(bytes.byteLength * 2, end + (1 << 20))));
			grown.set(bytes.subarray(0, file.size));
			bytes = grown;
			file.bytes = grown;
		}
		bytes.set(data, Math.max(0, position));
		if (end > file.size) file.size = end;
		await this.store(file);
		return data.byteLength;
	}

	async truncate(file: DirectFile, size: number): Promise<void> {
		if (file.isDirectory) return;
		const bytes = await this.load(file);
		if (size > bytes.byteLength) {
			const grown = new Uint8Array(size);
			grown.set(bytes.subarray(0, file.size));
			file.bytes = grown;
		}
		file.size = size;
		await this.store(file);
	}

	private async store(file: DirectFile): Promise<void> {
		file.mtimeMs = Date.now();
		const bytes = file.bytes!;
		await this.fs.writeFileBytes(file.posixPath, bytes.byteLength === file.size ? bytes : bytes.slice(0, file.size));
		// this write moved the generation; the bytes in memory are what it stored
		file.gen = this.state.gen;
	}
}
