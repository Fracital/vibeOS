// The vibeOS kernel's file system, served to the native session's processes
// (docs/UNIFIED_KERNEL.md). The native session (wasm/xfce/vibeos-session-wasm)
// mounts /home/user and /tmp in every wasm process through the $VKFILES
// protocol of wasm/xfce/session-wasm/proc/vibeos-kfd.js: a process blocks on
// each request while the page answers it. Standalone, the page answers from
// kernel-fs.mjs, a tree of its own; inside vibeOS it answers from here, so
// there is one store: the vibeOS kernel's layout (src/dom/guestVfs.ts over
// the Origin Private File System for /home/user and Dusk's memory for /tmp).
// Nothing is copied between two stores.
//
// Requests run one at a time, in arrival order, so every native operation is
// atomic against the other native ones and a CLOSE (sent without a reply) is
// ordered before what its process sends next. The protocol names files by
// inode number; this server numbers paths and renumbers on rename and
// removal. Every change, native or from the vibeOS side (layout.subscribe),
// increments the shared change counter the processes stamp their lookup
// caches with.
//
// An open file is one object per path, shared by every native handle on it:
// reads and writes go to its bytes in memory and reach the store shortly
// after (write-behind, flushDelay), on fsync, on the last close, and before
// the vibeOS side touches that path (the layout methods are wrapped to flush
// first), so dsh, the HTML terminal and the file manager read what Mousepad
// wrote the moment it wrote it. A write from the vibeOS side to a path a
// native process holds open makes the next native read load it again.
import { blockInfo, blockRangeIoctl, openBlock, onBlockChange, type BlockLease } from './nativeBlock';
import { diskMountManager } from '../storage/fs/diskMountManager';
import type { FSBackend } from '@nightnetwork/dusk';
import type { VibeKernel } from './kernel';
import { DESKTOP_USER } from './guestVfs';
import { S_IFDIR, S_IFLNK, S_IFMT, S_IFREG, type GuestStat } from './guestFs';

export const NATIVE_HOME = '/home/user';
export const NATIVE_TMP = '/tmp';

// operation numbers of vibeos-kfd.js (VKFILES.OP) and kernel-fs.mjs
const OP = {
	LOOKUP: 1,
	GETATTR: 2,
	SETATTR: 3,
	MKNOD: 4,
	SYMLINK: 5,
	READLINK: 6,
	UNLINK: 7,
	RMDIR: 8,
	RENAME: 9,
	READDIR: 10,
	OPEN: 11,
	CLOSE: 12,
	READ: 13,
	WRITE: 14,
	SEEK: 15,
	HSTAT: 16,
	HSETATTR: 17,
	ADOPT: 18,
	IOCTL: 20,
	FSYNC: 21,
	FALLOCATE: 22,
} as const;

// WASI errno values, as the processes' libc (Emscripten's musl) numbers them
const errnos: Readonly<Record<string, number>> = {
	EACCES: 2,
	EAGAIN: 6,
	EBADF: 8,
	EBUSY: 10,
	EDQUOT: 19,
	EEXIST: 20,
	EFBIG: 22,
	EINTR: 27,
	EINVAL: 28,
	EIO: 29,
	EISDIR: 31,
	ELOOP: 32,
	ENAMETOOLONG: 37,
	ENOENT: 44,
	ENOSPC: 51,
	ENOSYS: 52,
	ENOTDIR: 54,
	ENOTEMPTY: 55,
	ENOTTY: 59,
	ENOTSUP: 58,
	EOPNOTSUPP: 58,
	EPERM: 63,
	EROFS: 69,
	EXDEV: 75,
};
const O_ACCMODE = 3;
const O_TRUNC = 0o1000;
const O_RDONLY = 0;
const O_WRONLY = 1;
const O_APPEND = 0o2000;
const UMASK = 0o022;
const fileMax = 512 * 1024 * 1024;
const flushDelay = 40;
// slot counters of genBuffer's per-inode companion (a power of two)
const SLOTS = 4096;
const skelStamp = NATIVE_HOME + '/.config/vibeos/native-skel';

export interface NativeFsReply {
	value: number;
	bytes?: Uint8Array;
}
export interface NativeFsAttr {
	ino: number;
	mode: number;
	nlink: number;
	uid: number;
	gid: number;
	size: number;
	atime: number;
	mtime: number;
	ctime: number;
	target?: string;
	rdev?: number;
	v?: number;
	g?: number;
	// the inode's slot counter, and (lookups, new entries) the directory's
	gn?: number;
	gd?: number;
}
export interface NativeSkel {
	dirs: string[];
	files: Record<string, Uint8Array>;
}

// the object proc-kernel.mjs and vibeos-session.mjs use as their `fs`
export interface NativeFsServer {
	genBuffer: SharedArrayBuffer;
	slotBuffer?: SharedArrayBuffer;
	changeBuffer?: SharedArrayBuffer;
	mounts(): Array<[string, number]>;
	request(pid: number, op: number, a: number, b: number, payload: Uint8Array | null): Promise<NativeFsReply>;
	hold(h: number, pid: number): boolean;
	releaseAll(pid: number): void;
	drain?(): Promise<void>;
	// the session page's own access (window.vibeosSession.fs)
	page(op: string, path: string, data?: unknown): Promise<unknown>;
	flush(): Promise<void>;
	applySkel(skel: NativeSkel): Promise<void>;
	stats: { requests: number; flushes: number; reloads: number };
}

interface OpenFile {
	path: string;
	ino: number;
	data: Uint8Array;
	size: number;
	loaded: boolean;
	stale: boolean;
	dirty: boolean;
	unlinked: boolean;
	refs: number;
	timer: number;
	flushing: Promise<void> | null;
	mtime: number;
	stat: GuestStat | null;
}
interface Handle {
	h: number;
	file: OpenFile | null;
	dir: string | null;
	flags: number;
	pos: number;
	holders: Set<number>;
	block?: BlockLease;
	blockAttr?: NativeFsAttr;
}

class Errno extends Error {
	constructor(public code: string) {
		super(code);
	}
}
const fail = (code: string): never => {
	throw new Errno(code);
};

const under = (path: string, prefix: string): boolean => path === prefix || path.startsWith(prefix + '/');
const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
const join = (dir: string, name: string): string => (dir === '/' ? '/' + name : dir + '/' + name);
const encoder = /* @__PURE__ */ new TextEncoder();
const decoder = /* @__PURE__ */ new TextDecoder();

// the errno of an error of the layout: fsError codes, and the plain errors
// of Dusk's memory store, which carry the code only in their message
const codeOf = (error: unknown): string | null => {
	if (error instanceof Errno) return error.code;
	const code = (error as { code?: unknown } | null)?.code;
	if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) return code;
	const match = /^(E[A-Z]+)\b/.exec(error instanceof Error ? error.message : String(error));
	return match ? match[1] : null;
};

export const createNativeFs = (kernel: VibeKernel, log: (line: string) => void, deviceOnly=false): NativeFsServer => {
	const layout = kernel.fs as Required<FSBackend> & Record<string, unknown>;
	const vfs = kernel.vfs;
	// the layout as guestVfs left it; the wrappers below sit in front of it
	const raw = { ...layout } as Required<FSBackend>;
	// genBuffer: the counter every process compares all its cached
	// lookups and attributes to. It moves only for what renumbers paths
	// (rename, rmdir, a change from the vibeOS side that renames or
	// removes); a write or a new entry moves the slot of that inode and of
	// its directory instead, so one program saving a file leaves the other
	// programs' caches alone (a session boot writes about 1,000 times).
	// Inodes share a slot by number modulo SLOTS: a shared slot only costs
	// an extra request
	const genBuffer = new SharedArrayBuffer(4);
	const gen = new Int32Array(genBuffer);
	// Monotonic counter incremented on any writable-FS change (both tree
	// renumberings and in-place file writes), so file watchers skip idle polls.
	const changeBuffer = new SharedArrayBuffer(4);
	const change = new Int32Array(changeBuffer);
	const noteChange = (): void => {
		Atomics.add(change, 0, 1);
	};
	const bump = (): void => {
		Atomics.add(gen, 0, 1);
		noteChange();
	};
	const slotBuffer = new SharedArrayBuffer(4 * SLOTS);
	const slots = new Int32Array(slotBuffer);
	const slotOf = (ino: number): number => Atomics.load(slots, ino & (SLOTS - 1));
	const touch = (ino: number): void => {
		Atomics.add(slots, ino & (SLOTS - 1), 1);
		noteChange();
	};
	const stats = { requests: 0, flushes: 0, reloads: 0 };

	// inode numbers: one per path while the path exists
	const inos = new Map<string, number>();
	const paths = new Map<number, string>();
	let nextIno = deviceOnly ? 0x30000000 : 16;
	const inoOf = (path: string): number => {
		let ino = inos.get(path);
		if (ino === undefined) {
			ino = nextIno++;
			inos.set(path, ino);
			paths.set(ino, path);
		}
		return ino;
	};
	const dropInos = (path: string): void => {
		for (const [key, ino] of [...inos]) {
			if (!under(key, path)) continue;
			inos.delete(key);
			paths.delete(ino);
		}
	};
	const moveInos = (from: string, to: string): void => {
		if (from === to) return;
		dropInos(to);
		for (const [key, ino] of [...inos]) {
			if (!under(key, from)) continue;
			const next = to + key.slice(from.length);
			inos.delete(key);
			inos.set(next, ino);
			paths.set(ino, next);
		}
	};
	// the slot of PATH, when anyone can have it cached (it has a number)
	const touchPath = (path: string): void => {
		const ino = inos.get(path);
		if (ino !== undefined) touch(ino);
	};
	// a change at PATH from the vibeOS side: the path and its directory,
	// or for directories it created with it, the nearest one that has a
	// number
	const touchEntry = (path: string): void => {
		touchPath(path);
		for (let dir = parentOf(path); ; dir = parentOf(dir)) {
			const ino = inos.get(dir);
			if (ino !== undefined) {
				touch(ino);
				return;
			}
			if (dir === '/') return;
		}
	};
	const homeIno = deviceOnly ? 0 : inoOf(NATIVE_HOME);
	const tmpIno = deviceOnly ? 0 : inoOf(NATIVE_TMP);
	const devIno=inoOf('/dev');
	onBlockChange(()=>{dropInos('/dev');inos.set('/dev',devIno);paths.set(devIno,'/dev');bump();});
	const mountOf = (path: string): string | null =>
		under(path, NATIVE_HOME) ? NATIVE_HOME : under(path, NATIVE_TMP) ? NATIVE_TMP : null;

	// open files, by path while they have one; unlinked ones by inode
	const files = new Map<string, OpenFile>();
	const orphans = new Map<number, OpenFile>();
	const handles = new Map<number, Handle>();
	let nextHandle = deviceOnly ? 0x30000000 : 1;
	// paths this server is writing: their change events are its own
	const writing = new Map<string, number>();

	const pathOf = (ino: number): string => {
		const path = paths.get(ino);
		if (path === undefined || (deviceOnly && !under(path, '/dev'))) fail('ENOENT');
		return path!;
	};
	const lstat = (path: string): Promise<GuestStat> => raw.lstat(path, DESKTOP_USER) as Promise<GuestStat>;

	const attrOf = async (path: string, st: GuestStat, file?: OpenFile): Promise<NativeFsAttr> => {
		const open = file ?? files.get(path);
		const ino = open?.ino ?? inoOf(path);
		const attr: NativeFsAttr = {
			ino,
			mode: st.mode,
			nlink: st.nlink,
			uid: st.uid,
			gid: st.gid,
			rdev:st.rdev,
			v:under(path,'/dev')?1:undefined,
			size: (st.mode & S_IFMT) === S_IFDIR ? 4096 : st.size,
			atime: st.atimeMs,
			mtime: st.mtimeMs,
			ctime: st.ctimeMs,
			g: Atomics.load(gen, 0),
			gn: slotOf(ino),
		};
		if (open && open.loaded && (st.mode & S_IFMT) === S_IFREG) {
			attr.size = open.size;
			if (open.dirty) attr.mtime = attr.ctime = Math.max(attr.mtime, open.mtime);
		}
		if ((st.mode & S_IFMT) === S_IFLNK) {
			try {
				attr.target = await raw.readlink(path, DESKTOP_USER);
				attr.size = encoder.encode(attr.target).length;
			} catch {
				attr.target = '';
			}
		}
		return attr;
	};
	// the counters are read before the store is: a change from the vibeOS
	// side while lstat waits then moves them past what the reply carries,
	// and the process asks again
	const attrAt = async (path: string): Promise<NativeFsAttr> => {
		const g = Atomics.load(gen, 0);
		// the number first, so a change at the path while lstat waits moves
		// its slot; a path that turns out not to exist gives it back
		const fresh = !files.has(path) && !inos.has(path);
		const ino = files.get(path)?.ino ?? inoOf(path);
		const gn = slotOf(ino);
		let st: GuestStat;
		try {
			st = await lstat(path);
		} catch (error) {
			if (fresh && inos.get(path) === ino && !files.has(path)) {
				inos.delete(path);
				paths.delete(ino);
			}
			throw error;
		}
		const attr = await attrOf(path, st);
		attr.g = g;
		if (attr.ino === ino) attr.gn = gn;
		return attr;
	};
	const orphanAttr = (file: OpenFile): NativeFsAttr => {
		const st = file.stat;
		return {
			ino: file.ino,
			mode: st ? st.mode : S_IFREG | 0o644,
			nlink: 0,
			uid: st ? st.uid : 1000,
			gid: st ? st.gid : 1000,
			size: file.size,
			atime: st ? st.atimeMs : file.mtime,
			mtime: file.mtime,
			ctime: file.mtime,
			g: Atomics.load(gen, 0),
			gn: slotOf(file.ino),
		};
	};

	// ---- open files ----

	const ensureCapacity = (file: OpenFile, size: number): void => {
		if (size > fileMax) fail('EFBIG');
		if (size <= file.data.length) return;
		const next = new Uint8Array(Math.max(size, Math.min(fileMax, file.data.length * 2), 4096));
		next.set(file.data.subarray(0, file.size));
		file.data = next;
	};
	const load = async (file: OpenFile): Promise<void> => {
		if (file.unlinked || (file.loaded && !file.stale) || file.dirty) return;
		const t0 = performance.now();
		const bytes = await raw.readFileBytes(file.path, DESKTOP_USER);
		diskMountManager.recordIo(file.path, { readBytes: bytes.length, durationMs: performance.now() - t0 });
		if (file.loaded) stats.reloads++;
		file.data = bytes.slice();
		file.size = bytes.length;
		file.loaded = true;
		file.stale = false;
		try {
			file.stat = await lstat(file.path);
		} catch {
			// a stat failure leaves the attributes of the last load
		}
	};
	// a change this server makes at path, whose change events it skips
	const own = async (path: string, change: () => Promise<unknown>): Promise<void> => {
		writing.set(path, (writing.get(path) ?? 0) + 1);
		try {
			await change();
		} finally {
			const left = (writing.get(path) ?? 1) - 1;
			if (left > 0) writing.set(path, left);
			else writing.delete(path);
		}
	};
	const writeOut = (path: string, bytes: Uint8Array): Promise<void> =>
		own(path, () => raw.writeFileBytes(path, bytes, DESKTOP_USER));
	const flushFile = async (file: OpenFile): Promise<void> => {
		if (file.timer) {
			clearTimeout(file.timer);
			file.timer = 0;
		}
		while (file.flushing) await file.flushing;
		if (!file.dirty || file.unlinked) return;
		file.dirty = false;
		const bytes = file.data.slice(0, file.size);
		const { path, mtime } = file;
		stats.flushes++;
		file.flushing = own(path, async () => {
			if (file.unlinked) return;
			const t0 = performance.now();
			await raw.writeFileBytes(path, bytes, DESKTOP_USER);
			diskMountManager.recordIo(path, { writeBytes: bytes.length, durationMs: performance.now() - t0 });
			// The program read the time of its last write from fstat while the
			// bytes were still here; GLib keeps it as the etag and takes any other
			// time at the next save for an outside change (Mousepad's "Externally
			// Modified"), so the store keeps that time, not the flush time
			const st = await lstat(path);
			await vfs.utimes(path, st.atimeMs, mtime, DESKTOP_USER).catch(() => undefined);
		})
			.catch((error: unknown) => {
				// the bytes stay in memory and are written again later
				file.dirty = true;
				log('native-fs: FAIL write-behind of ' + file.path + ': ' + String(error));
				throw error;
			})
			.finally(() => {
				file.flushing = null;
			});
		await file.flushing;
	};
	const scheduleFlush = (file: OpenFile): void => {
		if (file.timer || file.unlinked) return;
		file.timer = window.setTimeout(() => {
			file.timer = 0;
			flushFile(file).catch(() => scheduleFlush(file));
		}, flushDelay);
	};
	const dirtyUnder = (path: string): OpenFile[] =>
		[...files.values()].filter((file) => (file.dirty || file.flushing) && under(file.path, path));
	const flushPath = async (path: string): Promise<void> => {
		for (const file of dirtyUnder(path)) await flushFile(file).catch(() => undefined);
	};
	const fileAt = (path: string, st: GuestStat): OpenFile => {
		let file = files.get(path);
		if (file) return file;
		file = {
			path,
			ino: inoOf(path),
			data: new Uint8Array(0),
			size: 0,
			loaded: false,
			stale: false,
			dirty: false,
			unlinked: false,
			refs: 0,
			timer: 0,
			flushing: null,
			mtime: st.mtimeMs,
			stat: st,
		};
		files.set(path, file);
		return file;
	};
	const unlinkFile = (file: OpenFile): void => {
		if (file.unlinked) return;
		file.unlinked = true;
		file.dirty = false;
		if (file.timer) clearTimeout(file.timer);
		file.timer = 0;
		files.delete(file.path);
		if (file.refs > 0) orphans.set(file.ino, file);
	};
	// A write-behind already running keeps writing file.path after unlinkFile ():
	// removing or replacing that path before it ends lets the late write bring
	// the old bytes back (SQLite then finds its deleted journal again and rolls
	// the database back). Unlink and rename wait for it first.
	const settled = async (file: OpenFile): Promise<void> => {
		while (file.flushing) await file.flushing.catch(() => undefined);
	};
	const moveFiles = (from: string, to: string): void => {
		if (from === to) return;
		const replaced = files.get(to);
		if (replaced && !under(to, from)) unlinkFile(replaced);
		for (const file of [...files.values()]) {
			if (!under(file.path, from)) continue;
			files.delete(file.path);
			file.path = to + file.path.slice(from.length);
			files.set(file.path, file);
		}
	};
	const release = (file: OpenFile): void => {
		file.refs--;
		if (file.refs > 0) return;
		if (file.unlinked) {
			orphans.delete(file.ino);
			return;
		}
		void flushFile(file)
			.catch(() => undefined)
			.finally(() => {
				if (file.refs === 0 && files.get(file.path) === file && !file.dirty) files.delete(file.path);
			});
	};

	// ---- handles ----

	const closeHandle = async (h: number, pid: number): Promise<void> => {
		const handle = handles.get(h);
		if (!handle || !handle.holders.delete(pid) || handle.holders.size > 0) return;
		handles.delete(h);
		if (handle.file) release(handle.file);
		if(handle.block)await handle.block.release();
	};
	const handleOf = (h: number, pid: number): Handle => {
		const handle = handles.get(h);
		if (!handle || !handle.holders.has(pid)) fail('EBADF');
		return handle!;
	};
	const readyFile = async (handle: Handle): Promise<OpenFile> => {
		if (!handle.file) fail('EISDIR');
		const file = handle.file!;
		await load(file);
		return file;
	};
	const truncate = (file: OpenFile, size: number): void => {
		if (size < 0) fail('EINVAL');
		ensureCapacity(file, size);
		if (size < file.size) file.data.fill(0, size, file.size);
		file.size = size;
		file.mtime = Date.now();
		file.dirty = true;
		scheduleFlush(file);
		touch(file.ino);
	};
	const setTimes = async (path: string, args: Record<string, number | null | undefined>): Promise<void> => {
		if (args['atime'] == null && args['mtime'] == null) return;
		// a later flush would put the time of the last write back
		const open = files.get(path);
		if (open) await flushFile(open);
		const st = await lstat(path);
		await vfs.utimes(path, args['atime'] ?? st.atimeMs, args['mtime'] ?? st.mtimeMs, DESKTOP_USER);
	};
	const setAttrs = async (path: string | null, file: OpenFile | null, args: Record<string, number | null>): Promise<void> => {
		if (args['size'] != null) {
			if (file) {
				await load(file);
				truncate(file, args['size']);
			} else if (path) {
				const st = await lstat(path);
				if ((st.mode & S_IFMT) === S_IFDIR) fail('EISDIR');
				if ((st.mode & S_IFMT) !== S_IFREG) fail('EINVAL');
				const open = files.get(path);
				if (open) {
					await load(open);
					truncate(open, args['size']);
				} else {
					const bytes = await raw.readFileBytes(path, DESKTOP_USER);
					const next = new Uint8Array(args['size']);
					next.set(bytes.subarray(0, Math.min(bytes.length, next.length)));
					await writeOut(path, next);
				}
			}
		}
		if (file) touch(file.ino);
		if (!path) return;
		if (args['mode'] != null) await vfs.chmod(path, args['mode'] & 0o7777, DESKTOP_USER);
		await setTimes(path, args);
		touchPath(path);
	};

	// ---- operations ----

	const json = (value: unknown): NativeFsReply => ({ value: 0, bytes: encoder.encode(JSON.stringify(value)) });
	const pos64 = (value: number, pos: number, more?: Uint8Array): NativeFsReply => {
		const out = new Uint8Array(8 + (more ? more.length : 0));
		new DataView(out.buffer).setFloat64(0, pos, true);
		if (more) out.set(more, 8);
		return { value, bytes: out };
	};
	const entryPath = (dir: number, name: unknown): string => {
		const text = String(name);
		if (!text || text === '.' || text === '..' || text.includes('/') || text.includes('\0')) fail('EINVAL');
		if (encoder.encode(text).length > 255) fail('ENAMETOOLONG');
		return join(pathOf(dir), text);
	};
	const exists = async (path: string): Promise<GuestStat | null> => {
		try {
			return await lstat(path);
		} catch (error) {
			if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return null;
			throw error;
		}
	};
	const isEmptyDir = async (path: string): Promise<boolean> => (await raw.readdir(path, DESKTOP_USER)).length === 0;

	const run = async (
		pid: number,
		op: number,
		a: number,
		b: number,
		args: Record<string, unknown>,
		data: Uint8Array | null
	): Promise<NativeFsReply> => {
		const num = (key: string): number => Number(args[key]);
		if ([OP.MKNOD,OP.SYMLINK,OP.UNLINK,OP.RMDIR,OP.RENAME].includes(op as never)) {
			for(const key of ['dir','odir','ndir'])if(args[key]!=null&&under(pathOf(num(key)),'/dev'))fail('EACCES');
		}
		if(op===OP.SETATTR&&under(pathOf(num('ino')),'/dev'))fail('EACCES');
		switch (op) {
			case OP.LOOKUP: {
				const dir = pathOf(num('dir'));
				if (args['name'] === '.') return json(await attrAt(dir));
				if (args['name'] === '..') return json(await attrAt(parentOf(dir)));
				const gd = slotOf(num('dir'));
				return json({ ...(await attrAt(entryPath(num('dir'), args['name']))), gd });
			}
			case OP.GETATTR: {
				const orphan = orphans.get(num('ino'));
				if (orphan) return json(orphanAttr(orphan));
				return json(await attrAt(pathOf(num('ino'))));
			}
			case OP.SETATTR: {
				const orphan = orphans.get(num('ino'));
				if (orphan) {
					await setAttrs(null, orphan, args as Record<string, number | null>);
					return json(orphanAttr(orphan));
				}
				const path = pathOf(num('ino'));
				await setAttrs(path, files.get(path) ?? null, args as Record<string, number | null>);
				return json(await attrAt(path));
			}
			case OP.MKNOD:
			case OP.SYMLINK: {
				const path = entryPath(num('dir'), args['name']);
				const parent = await lstat(parentOf(path));
				if ((parent.mode & S_IFMT) !== S_IFDIR) fail('ENOTDIR');
				if (await exists(path)) fail('EEXIST');
				if (op === OP.SYMLINK) {
					await vfs.symlink(String(args['target']), path, DESKTOP_USER);
				} else {
					const mode = num('mode');
					const perms = mode & 0o7777 & ~UMASK;
					if ((mode & S_IFMT) === S_IFDIR) {
						await raw.mkdir(path, { mode: mode & 0o7777 } as never, DESKTOP_USER);
					} else if ((mode & S_IFMT) === S_IFREG || (mode & S_IFMT) === 0) {
						await createExclusive(path, new Uint8Array(0), perms);
					} else {
						fail('EPERM');
					}
				}
				touch(num('dir'));
				touchPath(path);
				const gd = slotOf(num('dir'));
				return json({ ...(await attrAt(path)), gd });
			}
			case OP.READLINK: {
				const path = pathOf(num('ino'));
				const st = await lstat(path);
				if ((st.mode & S_IFMT) !== S_IFLNK) fail('EINVAL');
				return json({ target: await raw.readlink(path, DESKTOP_USER) });
			}
			case OP.UNLINK: {
				const path = entryPath(num('dir'), args['name']);
				const st = await lstat(path);
				if ((st.mode & S_IFMT) === S_IFDIR) fail('EISDIR');
				const open = files.get(path);
				if (open) {
					await load(open).catch(() => undefined);
					unlinkFile(open);
					await settled(open);
				}
				await raw.rm(path, undefined, DESKTOP_USER);
				// an open file keeps the number, now unlinked
				touchPath(path);
				touch(num('dir'));
				dropInos(path);
				return json({});
			}
			case OP.RMDIR: {
				const path = entryPath(num('dir'), args['name']);
				if (path === NATIVE_HOME || path === NATIVE_TMP) fail('EBUSY');
				const st = await lstat(path);
				if ((st.mode & S_IFMT) !== S_IFDIR) fail('ENOTDIR');
				if (!(await isEmptyDir(path))) fail('ENOTEMPTY');
				await raw.rm(path, undefined, DESKTOP_USER);
				dropInos(path);
				bump();
				return json({});
			}
			case OP.RENAME: {
				const from = entryPath(num('odir'), args['oname']);
				const to = entryPath(num('ndir'), args['nname']);
				if (mountOf(from) !== mountOf(to)) fail('EXDEV');
				if (from === NATIVE_HOME || from === NATIVE_TMP) fail('EBUSY');
				const source = await lstat(from);
				if (from === to) return json({});
				const sourceDir = (source.mode & S_IFMT) === S_IFDIR;
				if (sourceDir && under(to, from)) fail('EINVAL');
				const target = await exists(to);
				if (target) {
					const targetDir = (target.mode & S_IFMT) === S_IFDIR;
					if (sourceDir && !targetDir) fail('ENOTDIR');
					if (!sourceDir && targetDir) fail('EISDIR');
					if (targetDir && !(await isEmptyDir(to))) fail('ENOTEMPTY');
				}
				await flushPath(from);
				const replaced = files.get(to);
				if (replaced) {
					await load(replaced).catch(() => undefined);
					unlinkFile(replaced);
					await settled(replaced);
				}
				// the memory store replaces nothing on rename. Both changes are
				// this server's own: the moves below are the only ones, so the
				// layout's events for them must not move the numbers and the open
				// file first (moving them twice drops both)
				await own(to, async () => {
					if (target && mountOf(to) === NATIVE_TMP) await raw.rm(to, { recursive: true }, DESKTOP_USER);
					await raw.rename(from, to, DESKTOP_USER);
				});
				moveInos(from, to);
				moveFiles(from, to);
				bump();
				return json({});
			}
			case OP.READDIR: {
				const path = pathOf(num('ino'));
				const g = Atomics.load(gen, 0);
				const gd = slotOf(num('ino'));
				const names = await raw.readdir(path, DESKTOP_USER);
				const entries = (
					await Promise.all(
						names.map(async (name) => {
							try {
								return [name, await attrAt(join(path, name))] as [string, NativeFsAttr];
							} catch {
								// removed while listing
								return null;
							}
						})
					)
				).filter((entry): entry is [string, NativeFsAttr] => entry !== null);
				return json({ entries, g, gd });
			}
			case OP.OPEN: {
				const flags = b;
				const orphan = orphans.get(num('ino'));
				const h = nextHandle++;
				if (orphan) {
					orphan.refs++;
					handles.set(h, { h, file: orphan, dir: null, flags, pos: 0, holders: new Set([pid]) });
					return { value: h };
				}
				const path = pathOf(num('ino'));
				const st = await lstat(path);
				if((st.mode&S_IFMT)===0o060000){
					if(flags&O_TRUNC)fail('EINVAL');
					const attr=await attrAt(path);
					const block=openBlock(path,flags,pid);
					handles.set(h,{h,file:null,dir:null,flags,pos:0,holders:new Set([pid]),block,blockAttr:attr});
					return {value:h};
				}
				if ((st.mode & S_IFMT) === S_IFDIR) {
					if ((flags & O_ACCMODE) !== O_RDONLY) fail('EISDIR');
					handles.set(h, { h, file: null, dir: path, flags, pos: 0, holders: new Set([pid]) });
					return { value: h };
				}
				if ((st.mode & S_IFMT) !== S_IFREG) fail('EINVAL');
				const file = fileAt(path, st);
				file.refs++;
				handles.set(h, { h, file, dir: null, flags, pos: 0, holders: new Set([pid]) });
				// a process that asks (vibeos-kfd.js, args.whole) gets a small
				// file opened read-only whole with its attributes, and answers
				// its READ, SEEK and HSTAT itself while the counters stay
				// where they were here: xfce4-panel read its menu's 81 files
				// in 1 KB and 4 KB pieces, 1179 requests before its first
				// paint. The counters are read before the bytes are, so a
				// change while they load moves them past the reply's.
				const whole = num('whole');
				if (whole > 0 && (flags & O_ACCMODE) === O_RDONLY && st.size <= whole) {
					const g = Atomics.load(gen, 0);
					const gn = slotOf(file.ino);
					try {
						await load(file);
					} catch {
						// READ loads it again and reports the error
						return { value: h };
					}
					if (file.size > whole) return { value: h };
					const attr = await attrOf(path, st, file);
					attr.g = g;
					attr.gn = gn;
					const head = encoder.encode(JSON.stringify(attr));
					const out = new Uint8Array(4 + head.length + file.size);
					new DataView(out.buffer).setUint32(0, head.length, true);
					out.set(head, 4);
					out.set(file.data.subarray(0, file.size), 4 + head.length);
					return { value: h, bytes: out };
				}
				return { value: h };
			}
			case OP.CLOSE:
				await closeHandle(a, pid);
				return { value: 0 };
			case OP.READ: {
				const handle = handleOf(a, pid);
				if ((handle.flags & O_ACCMODE) === O_WRONLY) fail('EBADF');
				if(handle.block){
					const implicit=args['pos']==null||num('pos')<0;
					const start=implicit?handle.pos:num('pos');
					if(!Number.isSafeInteger(start)||start<0)fail('EINVAL');
					const bytes=start>=handle.block.device.info.size?new Uint8Array(0):await handle.block.device.read(start,Math.min(Math.max(0,b),handle.block.device.info.size-start));
					if(implicit)handle.pos=start+bytes.length;
					return pos64(bytes.length,start,bytes);
				}
				const file = await readyFile(handle);
				const implicit = args['pos'] == null || num('pos') < 0;
				const start = implicit ? handle.pos : num('pos');
				const end = Math.min(file.size, start + Math.max(0, b));
				const bytes = start >= file.size ? new Uint8Array(0) : file.data.slice(start, end);
				if (bytes.length > 0) diskMountManager.recordIo(file.path, { readBytes: bytes.length });
				if (implicit) handle.pos = start + bytes.length;
				return pos64(bytes.length, start, bytes);
			}
			case OP.WRITE: {
				const handle = handleOf(a, pid);
				if ((handle.flags & O_ACCMODE) === O_RDONLY) fail('EBADF');
				if(handle.block){
					const implicit=args['pos']==null||num('pos')<0;
					const start=implicit?handle.pos:num('pos'), bytes=data??new Uint8Array(0);
					if(!Number.isSafeInteger(start)||start<0)fail('EINVAL');
					if(start+bytes.length>handle.block.device.info.size)fail('ENOSPC');
					await handle.block.device.write(start,bytes);
					if(implicit)handle.pos=start+bytes.length;
					return pos64(bytes.length,start);
				}
				const file = await readyFile(handle);
				const bytes = data ?? new Uint8Array(0);
				const implicit = args['pos'] == null || num('pos') < 0;
				const start = handle.flags & O_APPEND ? file.size : implicit ? handle.pos : num('pos');
				ensureCapacity(file, start + bytes.length);
				if (start > file.size) file.data.fill(0, file.size, start);
				file.data.set(bytes, start);
				if (bytes.length > 0) diskMountManager.recordIo(file.path, { writeBytes: bytes.length });
				file.size = Math.max(file.size, start + bytes.length);
				file.mtime = Date.now();
				file.dirty = true;
				scheduleFlush(file);
				touch(file.ino);
				if (implicit || handle.flags & O_APPEND) handle.pos = start + bytes.length;
				return pos64(bytes.length, start);
			}
			case OP.SEEK: {
				const handle = handleOf(a, pid);
				const whence = num('whence');
				let base = 0;
				if (whence === 1) base = handle.pos;
				else if (whence === 2) base = handle.block ? handle.block.device.info.size : handle.file ? (await readyFile(handle)).size : 0;
				else if (whence !== 0) fail('EINVAL');
				const pos = base + num('offset');
				if (!(pos >= 0)) fail('EINVAL');
				handle.pos = pos;
				return json({ pos });
			}
			case OP.HSTAT: {
				const handle = handleOf(a, pid);
				if(handle.block)return json(handle.blockAttr);
				if (handle.dir) return json(await attrAt(handle.dir));
				const file = await readyFile(handle);
				if (file.unlinked) return json(orphanAttr(file));
				return json(await attrOf(file.path, await lstat(file.path), file));
			}
			case OP.HSETATTR: {
				const handle = handleOf(a, pid);
				if(handle.block)fail('EINVAL');
				if (args['size'] != null && (handle.flags & O_ACCMODE) === O_RDONLY) fail('EINVAL');
				if (handle.dir) {
					await setAttrs(handle.dir, null, args as Record<string, number | null>);
					return json(await attrAt(handle.dir));
				}
				const file = handle.file!;
				await setAttrs(file.unlinked ? null : file.path, file, args as Record<string, number | null>);
				if (file.unlinked) return json(orphanAttr(file));
				return json(await attrOf(file.path, await lstat(file.path), file));
			}
			case OP.IOCTL: {
				const h=handleOf(a,pid);
				if(!h.block)fail('ENOTTY');
				return {value:0,bytes:await blockRangeIoctl(h.block!.device,b>>>0,h.flags,data)};
			}
			case OP.FALLOCATE: {
				const h=handleOf(a,pid);
				if(h.block || h.dir || num('mode') !== 0)fail('EOPNOTSUPP');
				if((h.flags&O_ACCMODE)===O_RDONLY)fail('EBADF');
				const offset=num('offset'),length=num('length'),end=offset+length;
				if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||!Number.isSafeInteger(end)||offset<0||length<=0)fail('EINVAL');
				const file=await readyFile(h);
				await flushFile(file);
				if(end>file.size){
					const size=file.size,mtime=file.mtime;
					try{
						truncate(file,end);
						file.data.fill(0,size,end);
						await flushFile(file);
					}catch(error){
						file.size=size;file.mtime=mtime;file.dirty=false;
						if(file.timer){clearTimeout(file.timer);file.timer=0;}
						touch(file.ino);
						throw error;
					}
				}
				return {value:0};
			}
			case OP.FSYNC: {
				const h=handleOf(a,pid);
				if(h.block)await h.block.device.flush();
				else if(h.file)await flushFile(h.file);
				return {value:0};
			}
			case OP.ADOPT: {
				const handle = handleOf(a, pid);
				if(handle.block)return json({attr:handle.blockAttr,path:handle.block.device.info.path,flags:handle.flags,pos:handle.pos,root:'/dev'});
				const path = handle.dir ?? handle.file!.path;
				const attr = handle.file?.unlinked ? orphanAttr(handle.file) : handle.file ? await attrOf(path, await lstat(path), handle.file) : await attrAt(path);
				return json({ attr, path, flags: handle.flags, pos: handle.pos, root: mountOf(path) ?? NATIVE_HOME });
			}
			default:
				return fail('EINVAL');
		}
	};

	// Requests run one at a time, in arrival order, except reads that change
	// nothing: LOOKUP, GETATTR, READLINK, and HSTAT and READ of a file
	// already in memory. Those answer at once unless a request that changes
	// something is running or about to (they would see it half done: a
	// rename between the store and the inode numbers), and such a request
	// waits for the reads in flight before it starts. A read that overtakes a queued
	// change comes before it: that change's caller has no answer yet. A
	// process waits for each answer, so its own requests stay in order (its
	// CLOSE, sent without waiting, leaves the file open and its bytes in
	// memory until it runs). The session boot answered about 500 reads of
	// xfce4-panel behind other processes' requests, 3 to 4 ms each.
	let queue: Promise<unknown> = Promise.resolve();
	let changing = 0;
	let reading = 0;
	let readsDone: (() => void) | null = null;
	const CHANGES = new Set<number>([OP.SETATTR, OP.MKNOD, OP.SYMLINK, OP.UNLINK, OP.RMDIR, OP.RENAME, OP.WRITE, OP.HSETATTR, OP.CLOSE, OP.FSYNC, OP.FALLOCATE, OP.IOCTL]);
	const inMemory = (h: number, pid: number): boolean => {
		const handle = handles.get(h);
		if (!handle || !handle.holders.has(pid)) return false;
		if (handle.dir) return true;
		const file = handle.file;
		return !!file && (file.unlinked || (file.loaded && !file.stale));
	};
	const quick = (op: number, a: number, pid: number): boolean => {
		if (changing) return false;
		if (op === OP.LOOKUP || op === OP.GETATTR || op === OP.READLINK) return true;
		return (op === OP.HSTAT || op === OP.READ) && inMemory(a, pid);
	};
	const answer = async (pid: number, op: number, a: number, b: number, args: Record<string, unknown>, data: Uint8Array | null): Promise<NativeFsReply> => {
		try {
			return await run(pid, op, a, b, args, data);
		} catch (error) {
			const code = codeOf(error);
			if (code && errnos[code]) return { value: -errnos[code] };
			log('native-fs: FAIL operation ' + op + ' of pid ' + pid + ': ' + (error instanceof Error ? error.stack : String(error)));
			return { value: -errnos.EIO };
		}
	};
	const request: NativeFsServer['request'] = (pid, op, a, b, payload) => {
		stats.requests++;
		let args: Record<string, unknown> = {};
		let data: Uint8Array | null = null;
		if (payload && payload.length >= 4) {
			const n = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);
			if (n > 0) args = JSON.parse(decoder.decode(payload.subarray(4, 4 + n))) as Record<string, unknown>;
			data = payload.subarray(4 + n);
		}
		if (quick(op, a, pid)) {
			reading++;
			return answer(pid, op, a, b, args, data).finally(() => {
				if (--reading === 0 && readsDone) {
					readsDone();
					readsDone = null;
				}
			});
		}
		const task = queue.then(async (): Promise<NativeFsReply> => {
			if (!CHANGES.has(op)) return answer(pid, op, a, b, args, data);
			// from here new reads queue behind it, so the ones in flight drain
			changing++;
			try {
				while (reading > 0) await new Promise<void>((resolve) => (readsDone = resolve));
				return await answer(pid, op, a, b, args, data);
			} finally {
				changing--;
			}
		});
		queue = task;
		return task;
	};

	// ---- the vibeOS side ----

	// the layout flushes native writes before anyone else reads or changes
	// a path a native process has written
	const flushing = <T extends unknown[], R>(method: (...args: T) => Promise<R>, ...indexes: number[]) =>
		(...args: T): Promise<R> => {
			if (!files.size) return method(...args);
			const targets = indexes.map((index) => args[index]).filter((value): value is string => typeof value === 'string');
			const pending = targets.flatMap((path) => dirtyUnder(path.startsWith('/') ? path : '/' + path));
			if (!pending.length) return method(...args);
			return (async () => {
				for (const file of pending) await flushFile(file).catch(() => undefined);
				return method(...args);
			})();
		};
	const wrap = (name: string, ...indexes: number[]): void => {
		const method = layout[name];
		if (typeof method !== 'function') return;
		layout[name] = flushing((method as (...values: unknown[]) => Promise<unknown>).bind(layout), ...indexes);
	};
	if(!deviceOnly){
	wrap('readFile', 0);
	wrap('readFileBytes', 0);
	wrap('writeFile', 0);
	wrap('writeFileBytes', 0);
	wrap('openHandle', 0);
	wrap('stat', 0);
	wrap('lstat', 0);
	wrap('rm', 0);
	wrap('rename', 0, 1);

	// changes from the vibeOS side: new numbers for moved paths, a reload
	// for open files someone else wrote
	layout.subscribe((event) => {
		const path = event.path;
		if (!mountOf(path) && !(event.previousPath && mountOf(event.previousPath))) return;
		// a flush of this server's own write changes no entry (MKNOD made it)
		if (event.type === 'rename' || event.type === 'rm') bump();
		else if (writing.has(path)) touchPath(path);
		else touchEntry(path);
		if (writing.has(path)) return;
		if (event.type === 'rename' && event.previousPath) {
			moveInos(event.previousPath, path);
			moveFiles(event.previousPath, path);
			return;
		}
		if (event.type === 'rm') {
			for (const file of [...files.values()]) if (under(file.path, path)) unlinkFile(file);
			dropInos(path);
			return;
		}
		const file = files.get(path);
		if (file && file.loaded && !file.dirty) file.stale = true;
	});

	}
	const flush = async (): Promise<void> => {
		await queue.catch(() => undefined);
		for (const file of [...files.values()]) await flushFile(file).catch(() => undefined);
	};
	window.addEventListener('pagehide', () => {
		void flush();
	});

	// O_CREAT|O_EXCL is decided by the actual backing filesystem, not
	// by a prior stat. The descriptor remains open while copying bytes.
	const createExclusive = async (path: string, bytes: Uint8Array, mode: number): Promise<number> => {
		const parent = await layout.stat(parentOf(path), DESKTOP_USER);
		if (!parent.isDirectory) fail('ENOTDIR');
		const opened = await layout.openHandle(path, 1 | 64 | 128, DESKTOP_USER);
		try {
			let at = 0;
			while (at < bytes.length) {
				const result = await layout.writeHandle(opened.handle, bytes.subarray(at), at, DESKTOP_USER);
				if (result.bytesWritten <= 0) fail('EIO');
				at += result.bytesWritten;
			}
			await layout.fsyncHandle(opened.handle, DESKTOP_USER);
			if (mode !== 0o644) await vfs.chmod(path, mode, DESKTOP_USER);
		} finally {
			await layout.closeHandle(opened.handle, DESKTOP_USER);
		}
		return 0;
	};

	// the session page's own file access: the operations of kernel-fs.mjs's
	// page (), on the vibeOS layout
	// The session page awaits these from its own realm. When the session
	// frame goes away with a request in flight (the native shell's session
	// death, while a JS port polls a missing directory), nothing is left to
	// take the rejection, and Chromium reports an uncaught ENOENT on this
	// page. The caller still gets the rejection; it is only marked handled.
	const page: NativeFsServer['page'] = (op, path, data) => {
		const result = pageOperation(op, path, data);
		result.catch(() => undefined);
		return result;
	};
	const pageOperation: NativeFsServer['page'] = async (op, path, data) => {
		switch (op) {
			case 'read':
				return layout.readFileBytes(path, DESKTOP_USER);
			case 'text':
				return layout.readFile(path, DESKTOP_USER);
			case 'create':
			case 'copy': {
				try {
					const options = (data ?? {}) as { exclusive?: boolean; overwrite?: boolean; destination?: string; mode?: number; bytes?: Uint8Array; noFollowSource?: boolean };
					if (op === 'create' && options.exclusive !== true || op === 'copy' && options.overwrite !== false) fail('EINVAL');
					const dest = op === 'copy' ? options.destination : path;
					if (typeof dest !== 'string' || !dest.startsWith('/') || dest.includes('\0') || !path.startsWith('/') || path.includes('\0')) throw new Errno('EINVAL');
					let source:GuestStat|null=null;
					let bytes=options.bytes??new Uint8Array();
					if(op==='copy'){
						const opened=await layout.openHandle(path,options.noFollowSource?0o400000:0,DESKTOP_USER);
						try{
							source=await layout.fstatHandle(opened.handle,DESKTOP_USER) as GuestStat;
							if((source.mode&S_IFMT)!==S_IFREG)fail((source.mode&S_IFMT)===S_IFDIR?'EISDIR':'EINVAL');
							const chunks:Uint8Array[]=[];
							let size=0;
							for(;;){
								const r=await layout.readHandle(opened.handle,65536,size,DESKTOP_USER);
								if(!r.bytesRead)break;
								chunks.push(r.bytes.subarray(0,r.bytesRead));size+=r.bytesRead;
								if(size>fileMax)fail('EFBIG');
							}
							bytes=new Uint8Array(size);
							let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}
						}finally{await layout.closeHandle(opened.handle,DESKTOP_USER);}
					}
					if (!(ArrayBuffer.isView(bytes) && Object.prototype.toString.call(bytes)==='[object Uint8Array]')) fail('EINVAL');
					const mode = options.mode ?? (source && 'mode' in source ? Number(source.mode) & 0o777 : 0o644);
					if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) fail('EINVAL');
					return await createExclusive(dest, bytes, mode);
				} catch (error) {
					const code = codeOf(error) ?? 'EIO';
					throw Object.assign(Error(code + ': ' + path), { code, errno: errnos[code] ?? errnos.EIO });
				}
			}
			case 'write':
			case 'append': {
				const bytes = typeof data === 'string' ? encoder.encode(data) : new Uint8Array((data as ArrayLike<number>) ?? []);
				await layout.mkdir(parentOf(path), { recursive: true }, DESKTOP_USER);
				let previous: Uint8Array = new Uint8Array(0);
				if (op === 'append') previous = await layout.readFileBytes(path, DESKTOP_USER).catch(() => new Uint8Array(0));
				const joined = new Uint8Array(previous.length + bytes.length);
				joined.set(previous);
				joined.set(bytes, previous.length);
				await layout.writeFileBytes(path, joined, DESKTOP_USER);
				return bytes.length;
			}
			case 'list':
				return (await layout.readdir(path, DESKTOP_USER)).sort();
			case 'statfs':
				return vfs.statfs(path,DESKTOP_USER);
			case 'lstat':
			case 'stat': {
				const follow=op==='stat'&&(data as {follow?:boolean}|undefined)?.follow===true;
				if(follow)path=await vfs.realpath(path,DESKTOP_USER);
				const st = (await layout.lstat(path, DESKTOP_USER)) as GuestStat;
				const type = st.mode & S_IFMT;
				const attr=await attrOf(path,st);
				const filesystemId=mountOf(path)===NATIVE_HOME?'opfs':mountOf(path)===NATIVE_TMP?'tmpfs':under(path,'/dev')?'dev':under(path,'/proc')?'proc':under(path,'/sys')?'sys':'rootfs';
				return { ...attr, inode:attr.ino, filesystemId, g: undefined, gn: undefined, type: type === S_IFDIR ? 'dir' : type === S_IFLNK ? 'link' : 'file' };
			}
			case 'exists':
				return layout.exists(path, DESKTOP_USER);
			case 'mkdir': {
				const options = data as {exclusive?:boolean;mode?:number}|undefined;
				if (!options?.exclusive) {
					await layout.mkdir(path, { recursive: true }, DESKTOP_USER);
					return inoOf(path);
				}
				try {
					const mode=options.mode??0o755;
					if(!Number.isInteger(mode)||mode<0||mode>0o7777)fail('EINVAL');
					await layout.mkdir(path, {recursive:false,mode} as never, DESKTOP_USER);
					return 0;
				} catch(error) {
					const code=codeOf(error)??'EIO';
					throw Object.assign(Error(code+': '+path),{code,errno:errnos[code]??errnos.EIO});
				}
			}
			case 'symlink': {
				try {
					const options=data as {target?:string;exclusive?:boolean}|undefined;
					if(options?.exclusive!==true||typeof options.target!=='string'||!options.target||options.target.includes('\0'))throw new Errno('EINVAL');
					await vfs.symlink(options.target,path,DESKTOP_USER);
					noteChange();
					return 0;
				} catch(error) {
					const code=codeOf(error)??'EIO';
					throw Object.assign(Error(code+': '+path),{code,errno:errnos[code]??errnos.EIO});
				}
			}
			case 'unlink':
			case 'rmdir':
				await layout.rm(path, undefined, DESKTOP_USER);
				return 0;
			case 'rename': {
				if(typeof data==='string') {
					await layout.rename(path,data,DESKTOP_USER);
					return 0;
				}
				try {
					const options=data as {destination?:string;overwrite?:boolean}|undefined;
					if(options?.overwrite!==false||typeof options.destination!=='string'||!options.destination.startsWith('/')||options.destination.includes('\0'))throw new Errno('EINVAL');
					for(const file of dirtyUnder(path))await flushFile(file);
					await vfs.renameNoReplace(path,options.destination,DESKTOP_USER);
					return 0;
				} catch(error) {
					const code=codeOf(error)??'EIO';
					throw Object.assign(Error(code+': '+path),{code,errno:errnos[code]??errnos.EIO});
				}
			}
			default:
				throw new Error('unknown fs operation ' + op);
		}
	};

	// a home directory that has never had them gets the XDG user
	// directories of /etc/skel (with their files) and their user-dirs.dirs, once (a stamp
	// remembers it, so a directory the user removed stays removed)
	const applySkel = async (skel: NativeSkel): Promise<void> => {
		const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
		// A read that races a concurrent journal rewrite (a reloading tab's
		// unwaited flush) must not abort session start. Skip the skeleton this
		// boot and let the next start apply it, rather than failing the session.
		let stamped: boolean;
		try {
			stamped = await layout.exists(skelStamp, DESKTOP_USER);
		} catch (error) {
			log('native-fs: FAIL skeleton stamp check, skipping skeleton this boot: ' + describe(error));
			return;
		}
		if (stamped) return;
		const created: string[] = [];
		let failed = false;
		// one path that cannot be read or written is logged and left for the
		// next boot; it never stops the rest of the skeleton or the session
		const step = async (what: string, run: () => Promise<void>): Promise<boolean> => {
			try {
				await run();
				return true;
			} catch (error) {
				failed = true;
				log('native-fs: FAIL skeleton ' + what + ': ' + describe(error));
				return false;
			}
		};
		const present = async (what: string, path: string): Promise<boolean> => {
			try {
				return await layout.exists(path, DESKTOP_USER);
			} catch (error) {
				// treat an unreadable probe as present so the step is skipped and
				// not recreated over existing data; mark the boot unfinished
				failed = true;
				log('native-fs: FAIL skeleton probe ' + what + ': ' + describe(error));
				return true;
			}
		};
		for (const dir of skel.dirs) {
			if (!dir || dir.includes('/')) continue;
			const path = NATIVE_HOME + '/' + dir;
			if (await present(dir, path)) continue;
			if (!(await step(dir, () => layout.mkdir(path, { recursive: true }, DESKTOP_USER)))) continue;
			created.push(dir);
			// a new XDG directory gets what /etc/skel has in it, as a new home
			// would; vibeOS's own files around them are left alone
			for (const [name, bytes] of Object.entries(skel.files)) {
				if (!name.startsWith(dir + '/') || name.slice(dir.length + 1).includes('/')) continue;
				if (await step(name, () => layout.writeFileBytes(NATIVE_HOME + '/' + name, bytes, DESKTOP_USER)))
					created.push(name);
			}
		}
		const userDirs = skel.files['.config/user-dirs.dirs'];
		const userDirsPath = NATIVE_HOME + '/.config/user-dirs.dirs';
		if (userDirs && !(await present('.config/user-dirs.dirs', userDirsPath))) {
			if (
				await step('.config/user-dirs.dirs', async () => {
					await layout.mkdir(parentOf(userDirsPath), { recursive: true }, DESKTOP_USER);
					await layout.writeFileBytes(userDirsPath, userDirs, DESKTOP_USER);
				})
			)
				created.push('.config/user-dirs.dirs');
		}
		// stamp the home as provisioned only when nothing failed, so a boot that
		// hit a transient read error applies what is left on the next start
		if (failed) {
			log(
				'native-fs: home directory skeleton partly applied (' +
					(created.length ? created.join(', ') : 'nothing') +
					'); not stamped, retrying next start'
			);
			return;
		}
		await layout.mkdir(parentOf(skelStamp), { recursive: true }, DESKTOP_USER);
		await layout.writeFile(skelStamp, 'applied ' + new Date().toISOString() + '\n', DESKTOP_USER);
		log('native-fs: home directory skeleton applied (' + (created.length ? created.join(', ') : 'nothing missing') + ')');
	};

	return {
		genBuffer,
		slotBuffer,
		changeBuffer,
		mounts: () => deviceOnly ? [['/dev',devIno]] : [
			[NATIVE_HOME, homeIno],
			[NATIVE_TMP, tmpIno],
			['/dev',devIno],
		],
		request,
		hold: (h, pid) => {
			const handle = handles.get(h);
			if (!handle) return false;
			handle.holders.add(pid);
			return true;
		},
		// in order behind the requests the process sent before it ended
		releaseAll: (pid) => {
			queue = queue.then(async () => {
				for (const handle of [...handles.values()]) if (handle.holders.has(pid)) await closeHandle(handle.h, pid);
			});
		},
		drain:async()=>{await queue;},
		page,
		flush,
		applySkel,
		stats,
	};
};

// ---- the C kernel's filesystem (wasm/vibeos-kernel), opt in

// ?kernel=c in the page's address, or localStorage vibeos.kernel = c, serves
// native programs from the C kernel instead of the server above. Off unless
// asked for; anything else, or no storage, leaves the server above
export const kernelFsWanted = (): boolean => {
	try {
		if (new URLSearchParams(location.search).get('kernel') === 'c') return true;
	} catch {
		// no address to read
	}
	try {
		return localStorage.getItem('vibeos.kernel') === 'c';
	} catch {
		return false;
	}
};

// the C kernel's server (wasm/vibeos-kernel/js/native-fs.mjs), or the server
// above when it does not start, so the session still has its files
export const createKernelFs = async (kernel: VibeKernel, log: (line: string) => void): Promise<NativeFsServer> => {
	try {
		const { createKernelNativeFs } = await import('../../wasm/vibeos-kernel/js/native-fs.mjs');
		const c = await createKernelNativeFs({ layout: kernel.fs, user: DESKTOP_USER, log });
		const devices=createNativeFs(kernel,log,true);
		const own=(n:number)=>n>=0x30000000&&n<0x40000000;
		const request: NativeFsServer['request']=(pid,op,a,b,payload)=>{
			if(own(a))return devices.request(pid,op,a,b,payload);
			if(payload&&payload.byteLength>=4){
				const n=new DataView(payload.buffer,payload.byteOffset,4).getUint32(0,true);
				if(n){
					const args=JSON.parse(decoder.decode(payload.subarray(4,4+n))) as Record<string,number>;
					const inodes=['ino','dir','odir','ndir'].filter(k=>Number.isInteger(args[k])).map(k=>args[k]);
					if(inodes.some(own)){
						if(inodes.some(i=>!own(i)))return Promise.resolve({value:-errnos.EXDEV});
						return devices.request(pid,op,a,b,payload);
					}
				}
			}
			return c.request(pid,op,a,b,payload);
		};
		return {...c,mounts:()=>[...c.mounts(),...devices.mounts()],request,
			hold:(h,pid)=>own(h)?devices.hold(h,pid):c.hold(h,pid),
			releaseAll:pid=>{c.releaseAll(pid);devices.releaseAll(pid);},
			drain:async()=>{await devices.drain?.();},
		};
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		log('native-fs: FAIL the C kernel filesystem did not start, the JS one serves: ' + why);
		return createNativeFs(kernel, log);
	}
};
