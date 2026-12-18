// Persistent guest filesystem over the browser Origin Private File System.
// It replaces Dusk's bundled TFS backend. OPFS gives no isolation between a
// reader and a concurrent createWritable().close(): the reader observes
// NotFoundError, NotReadableError or a torn file. Dusk read files and its
// metadata outside its mutation lock and let TFS rewrite .TFS_STORE from
// fire-and-forget promises, so readers saw ENOENT for files that existed.
// Here every operation holds an origin-wide readers-writer Web Lock and all
// inode metadata (modes, owners, times, symlinks) lives in one journal that is
// replaced atomically and published with a generation token.
import type { FSBackend } from '@nightnetwork/dusk';
import { createMemoryDirectoryHandle, safeGetOpfsDirectory } from './opfs';

export type FSCaller = NonNullable<Parameters<FSBackend['stat']>[1]>;
export type FSMutation = Parameters<Parameters<FSBackend['subscribe']>[0]>[0];
type BaseStat = Awaited<ReturnType<FSBackend['stat']>>;

export const S_IFMT = 0o170000;
export const S_IFREG = 0o100000;
export const S_IFDIR = 0o040000;
export const S_IFLNK = 0o120000;
export const S_IFCHR = 0o020000;
export const GUEST_UID = 1000;
export const GUEST_GID = 1000;

export interface GuestStat extends BaseStat {
	mode: number;
	uid: number;
	gid: number;
	nlink: number;
	ino: number;
	dev: number;
	rdev: number;
	blksize: number;
	blocks: number;
	isSymlink: boolean;
}

export interface Inode {
	mode?: number;
	uid?: number;
	gid?: number;
	mtimeMs?: number;
	atimeMs?: number;
	ctimeMs?: number;
	birthtimeMs?: number;
	// Content timestamp observed when explicit file times were recorded. A
	// later content write changes OPFS lastModified and supersedes them.
	stamp?: number;
	target?: string;
}

export interface GuestFsOptions {
	root?: FileSystemDirectoryHandle;
	lockName?: string;
	quotaBytes?: number;
	importLegacyMetadata?: boolean;
}

export interface GuestFsBackend extends FSBackend {
	stat(path: string, caller?: FSCaller): Promise<GuestStat>;
	lstat(path: string, caller?: FSCaller): Promise<GuestStat>;
	symlink(target: string, path: string, caller?: FSCaller): Promise<void>;
	readlink(path: string, caller?: FSCaller): Promise<string>;
	// mode is the final permission set (umask already applied) for a file this
	// call creates. It lands in the same journal publish as the new name, so no
	// reader sees the file with the default 0644 first (mkstemp's 0600).
	openHandle(
		path: string,
		flags: number,
		caller?: FSCaller,
		mode?: number
	): Promise<{ handle: number; size: number; appendOnly: boolean }>;
	// Atomic O_APPEND write: read and rewrite happen under one exclusive lock.
	appendFileBytes(path: string, data: Uint8Array): Promise<void>;
	// Batch write changed UTF-8 files under one exclusive lock and a single journal publish.
	writeTextBatch(entries: ReadonlyArray<readonly [path: string, text: string]>): Promise<void>;
	renameNoReplace(from: string, to: string): Promise<void>;
	chmod(path: string, mode: number): Promise<void>;
	chown(path: string, uid: number, gid: number): Promise<void>;
	utimes(path: string, atimeMs: number, mtimeMs: number): Promise<void>;
	inodes(): Promise<ReadonlyMap<string, Inode>>;
	// Last journal generation this context loaded, without taking the lock.
	// Path resolution uses it for symlink lookups; every locked operation
	// that follows reloads the journal if another context published since.
	cachedInodes(): ReadonlyMap<string, Inode>;
	usage(): Promise<{ used: number; quota: number | null }>;
	readonly ephemeral?: boolean;
}

const metaName = '.vibeos-inodes.json';
const generationName = '.vibeos-inodes.gen';
const legacyName = '.dusk-metadata.json';
const gdriveStateName = '.vibeos-gdrive.json';
export const testRootName = '.vibeos-fs-tests';
const reserved = new Set([metaName, generationName, legacyName, gdriveStateName, '.TFS_STORE', testRootName]);
// Stomp isolates proxied sites' OPFS buckets at the origin root under
// encodeURIComponent(origin) (such as https%3A%2F%2Fclaude.ai). Hide those
// buckets from /home/user while leaving Stomp free to manage them in OPFS.
const isReservedRootEntry = (name: string): boolean =>
	reserved.has(name) || /^https?%3A%2F%2F/i.test(name);
const O_CREAT = 64;
const O_EXCL = 128;
const O_NOFOLLOW = 0o400000;
const O_TRUNC = 512;
const O_APPEND = 1024;
const errnos: Record<string, [number, string]> = {
	ENOENT: [-2, 'no such file or directory'],
	EIO: [-5, 'i/o error'],
	EBADF: [-9, 'bad file descriptor'],
	EACCES: [-13, 'permission denied'],
	EBUSY: [-16, 'resource busy or locked'],
	EEXIST: [-17, 'file already exists'],
	EXDEV: [-18, 'cross-device link not permitted'],
	ENOTDIR: [-20, 'not a directory'],
	EISDIR: [-21, 'illegal operation on a directory'],
	EINVAL: [-22, 'invalid argument'],
	ENOSPC: [-28, 'no space left on device'],
	EROFS: [-30, 'read-only file system'],
	EPERM: [-1, 'operation not permitted'],
	ENAMETOOLONG: [-36, 'name too long'],
	ENOTEMPTY: [-39, 'directory not empty'],
	ELOOP: [-40, 'too many symbolic links encountered'],
	ENOSYS: [-38, 'function not implemented'],
};
export type FsError = Error & { code: string; errno: number; syscall: string; path?: string };
export const fsError = (code: string, syscall: string, path?: string, detail?: string): FsError => {
	const [errno, description] = errnos[code] ?? [-5, 'i/o error'];
	const error = new Error(
		code + ': ' + (detail ?? description) + ', ' + syscall + (path === undefined ? '' : " '" + path + "'")
	) as FsError;
	error.code = code;
	error.errno = errno;
	error.syscall = syscall;
	if (path !== undefined) error.path = path;
	return error;
};
const isFsError = (error: unknown): error is FsError =>
	error instanceof Error &&
	typeof (error as Partial<FsError>).code === 'string' &&
	/^E[A-Z]+$/.test((error as FsError).code);

// Translate DOM storage failures into errno-style errors without hiding
// unknown ones; the original exception is kept as the cause.
const translate = (error: unknown, syscall: string, path: string): Error => {
	if (isFsError(error)) return error;
	const name = error instanceof DOMException || error instanceof Error ? error.name : '';
	const code =
		name === 'NotFoundError'
			? 'ENOENT'
			: name === 'TypeMismatchError'
				? 'ENOTDIR'
				: name === 'QuotaExceededError'
					? 'ENOSPC'
					: name === 'InvalidModificationError'
						? 'ENOTEMPTY'
						: name === 'NoModificationAllowedError'
							? 'EBUSY'
							: name === 'SecurityError'
								? 'EACCES'
								: 'EIO';
	// Unmapped storage failures name the original exception so they can be diagnosed.
	const translated = fsError(
		code,
		syscall,
		path,
		code === 'EIO' ? 'i/o error (' + (name || String(error)) + ')' : undefined
	);
	(translated as Error & { cause?: unknown }).cause = error;
	return translated;
};

export const normalizePath = (path: string): string => {
	if (typeof path !== 'string') throw new TypeError('The "path" argument must be of type string');
	if (path.includes('\0')) throw fsError('EINVAL', 'open', path, 'path contains a null byte');
	const parts: string[] = [];
	for (const part of path.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop();
		else {
			if (part.length > 255) throw fsError('ENAMETOOLONG', 'open', path);
			parts.push(part);
		}
	}
	return '/' + parts.join('/');
};
const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const within = (path: string, prefix: string): boolean =>
	path === prefix || path.startsWith(prefix === '/' ? '/' : prefix + '/');
const inodeNumber = (path: string): number => {
	let hash = 0x811c9dc5;
	for (let index = 0; index < path.length; index++) {
		hash ^= path.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash || 1;
};
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const retries = 8;
const backoff = (attempt: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, attempt));
const named = (error: unknown, name: string): boolean => error instanceof DOMException && error.name === name;
// OPFS commits a createWritable on close() by swapping a temporary file over
// the target. During that swap, and widening under load, a concurrent reader
// in another realm (a reloading tab whose pagehide flush the browser never
// awaited and whose Web Lock was released when its realm was torn down) sees
// a file that exists before and after the write fail transiently:
//   - getFile()'s snapshot read (text/arrayBuffer) throws InvalidStateError
//     (the captured size/mtime no longer match disk) or NotReadableError
//     (the bytes are gone mid-swap);
//   - name resolution (getFileHandle) or getFile() throws NotFoundError while
//     the swap has the entry momentarily unresolvable.
// The handle keeps pointing at the live path, so re-fetch and read again a few
// times before giving up. Callers resolve the handle; a NotFoundError at that
// resolution step is handled by the caller (readText, readBytesUnlocked),
// which re-resolves only when the path is expected to exist, so a genuinely
// missing file still errors.
const snapshotRace = (error: unknown): boolean =>
	named(error, 'InvalidStateError') || named(error, 'NotReadableError') || named(error, 'NotFoundError');
const readSnapshot = async <T>(handle: FileSystemFileHandle, read: (file: File) => Promise<T>): Promise<T> => {
	let lastError: unknown;
	for (let attempt = 0; attempt < retries; attempt++) {
		try {
			return await read(await handle.getFile());
		} catch (error) {
			if (!snapshotRace(error)) throw error;
			lastError = error;
			await backoff(attempt);
		}
	}
	throw lastError;
};
// The DOM library in this TypeScript configuration omits async iteration of
// directory handles, which Chromium implements.
type IterableDirectory = { entries(): AsyncIterable<[string, FileSystemHandle]>; keys(): AsyncIterable<string> };
const entriesOf = (directory: FileSystemDirectoryHandle): AsyncIterable<[string, FileSystemHandle]> =>
	(directory as unknown as IterableDirectory).entries();
const keysOf = (directory: FileSystemDirectoryHandle): AsyncIterable<string> =>
	(directory as unknown as IterableDirectory).keys();

export const createGuestFsBackend = async (options: GuestFsOptions = {}): Promise<GuestFsBackend> => {
	let ephemeral = false;
	let root = options.root;
	if (!root) {
		const opfsRoot = await safeGetOpfsDirectory();
		if (opfsRoot) {
			root = opfsRoot;
		} else {
			root = createMemoryDirectoryHandle('');
			ephemeral = true;
		}
	}
	const lockName = options.lockName ?? 'vibeos-guest-fs';
	const quota = options.quotaBytes ?? null;
	const hasWebLocks = typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function';
	let localLockChain: Promise<unknown> = Promise.resolve();
	const acquireLock = <T>(mode: LockMode, task: () => Promise<T>): Promise<T> => {
		if (hasWebLocks) {
			return navigator.locks.request(lockName, { mode }, task) as unknown as Promise<T>;
		}
		const run = localLockChain.then(task, task);
		localLockChain = run.catch(() => {});
		return run;
	};
	let inodes = new Map<string, Inode>();
	let generation: string | null = null;
	let usedBytes = 0;
	const listeners = new Set<(event: FSMutation) => void>();
	const emit = (event: FSMutation): void => {
		for (const listener of listeners) {
			try {
				listener(event);
			} catch {
				// listeners cannot undo a completed mutation
			}
		}
	};
	const locked = <T>(mode: LockMode, task: () => Promise<T>): Promise<T> =>
		acquireLock(mode, async () => {
			await refresh();
			return task();
		});
	const shared = <T>(task: () => Promise<T>): Promise<T> => locked('shared', task);

	// Group commit. Mutations that queue while the exclusive lock is requested or held run
	// in one batch under one lock grant, in arrival order, and the batch publishes the
	// journal once at the end; each caller settles after that publish. Taking the lock and
	// publishing (two createWritable closes plus a sort and stringify of every inode) per
	// call made prefix provisioning, 87 recursive mkdirs in flight at once, cost 87 grants
	// and 174 OPFS closes, each grant queued behind the desktop's own file traffic.
	type Job = { task: () => Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void };
	const BATCH_MAX = 256;
	let queued: Job[] = [];
	let batchRequested = false;
	let publishPending = false;
	let jobDirtied = false;
	const runBatch = (): void => {
		batchRequested = true;
		void acquireLock('exclusive', async () => {
			const settled: Array<{ job: Job; ok: boolean; value: unknown; dirtied: boolean }> = [];
			try {
				await refresh();
			} catch (error) {
				// the journal could not be read: no mutation in this batch may run
				const jobs = queued;
				queued = [];
				batchRequested = false;
				for (const job of jobs) job.reject(error);
				if (queued.length) runBatch();
				return;
			}
			// jobs queued while this batch runs join it, up to BATCH_MAX, so readers waiting
			// for the shared lock are not starved by a steady stream of writes
			while (queued.length && settled.length < BATCH_MAX) {
				const job = queued.shift()!;
				jobDirtied = false;
				try {
					settled.push({ job, ok: true, value: await job.task(), dirtied: jobDirtied });
				} catch (error) {
					settled.push({ job, ok: false, value: error, dirtied: jobDirtied });
				}
			}
			jobDirtied = false;
			let publishError: unknown = null;
			if (publishPending) {
				try {
					await publish();
				} catch (error) {
					publishError = error;
				}
			}
			batchRequested = false;
			if (queued.length) runBatch();
			for (const { job, ok, value, dirtied } of settled) {
				if (ok && dirtied && publishError !== null) job.reject(publishError);
				else if (ok) job.resolve(value);
				else job.reject(value);
			}
		});
	};
	const exclusive = <T>(task: () => Promise<T>): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			queued.push({ task, resolve: resolve as (value: unknown) => void, reject });
			if (!batchRequested) runBatch();
		});
	// a mutation inside an exclusive job: the batch publishes once after its last job
	const markDirty = (): void => {
		publishPending = true;
		jobDirtied = true;
	};

	// retryMissing is set when the caller knows the file must exist (the journal
	// of a provisioned store), so a NotFoundError from the createWritable swap
	// window is retried; left false, a missing file resolves to null at once.
	const readText = async (name: string, retryMissing = false): Promise<string | null> => {
		for (let attempt = 0; ; attempt++) {
			let handle: FileSystemFileHandle;
			try {
				handle = await root.getFileHandle(name);
			} catch (error) {
				if (!named(error, 'NotFoundError')) throw error;
				if (!retryMissing || attempt >= retries) return null;
				await backoff(attempt);
				continue;
			}
			try {
				return await readSnapshot(handle, (file) => file.text());
			} catch (error) {
				// removed between resolving the handle and the read; readSnapshot
				// already retried a transient swap, so this is a genuine absence
				if (named(error, 'NotFoundError')) return null;
				throw error;
			}
		}
	};
	const writeAtomic = async (
		directory: FileSystemDirectoryHandle,
		name: string,
		data: BufferSource | string,
		path: string
	): Promise<void> => {
		const handle = await directory.getFileHandle(name, { create: true });
		const writable = await handle.createWritable();
		try {
			await writable.write(data);
			await writable.close();
		} catch (error) {
			await writable.abort().catch(() => {});
			throw translate(error, 'write', path);
		}
	};
	// Both files are only written under the exclusive lock. The generation
	// token is replaced first so that a crash between the two writes makes
	// other contexts reload, never keep a stale cache. publish() commits the
	// token and the journal as two separate createWritable closes, so another
	// realm (a reloading tab) can observe a new .gen with the old .json, or the
	// reverse, in the window between them, and either file momentarily missing
	// during its swap. The journal carries the same token; refresh() re-reads
	// the pair while the tokens disagree or a provisioned file is missing. Once
	// the store is provisioned here, a missing file is a transient swap and is
	// retried; both files absent counts as a fresh store only before this
	// context has ever loaded one. After the bound it adopts the journal it did
	// read (internally consistent, at most one generation behind), the way the
	// generation-first ordering intends a crash mid-publish to recover, rather
	// than wiping the cache. A journal from a release before the token was
	// written has no generation field and is adopted as is.
	type Journal = { format?: number; used?: number; generation?: string; entries?: Record<string, Inode> };
	const refresh = async (): Promise<void> => {
		let token: string | null = null;
		let parsed: Journal | null = null;
		for (let attempt = 0; attempt < retries; attempt++) {
			const provisioned = generation !== null;
			token = await readText(generationName, provisioned);
			if (token !== null && token === generation) return;
			const text = await readText(metaName, provisioned || token !== null);
			parsed = text === null ? null : (JSON.parse(text) as Journal);
			if (parsed !== null && (parsed.format !== 1 || typeof parsed.entries !== 'object' || parsed.entries === null))
				throw fsError('EIO', 'read', '/' + metaName, 'unrecognized inode journal format');
			const agrees =
				parsed === null
					? token === null && !provisioned
					: typeof parsed.generation !== 'string' || parsed.generation === token;
			if (agrees) break;
			// caught between publish()'s two commits, or a file mid-swap; let the
			// writer finish and re-read the pair
			await backoff(attempt);
		}
		const next = new Map<string, Inode>();
		usedBytes = 0;
		if (parsed !== null) {
			for (const [path, inode] of Object.entries(parsed.entries!))
				if (inode && typeof inode === 'object') next.set(path, inode);
			usedBytes = typeof parsed.used === 'number' ? parsed.used : 0;
		}
		inodes = next;
		generation = token;
		dirHandles.clear();
	};
	const publish = async (): Promise<void> => {
		const token = crypto.randomUUID();
		await writeAtomic(root, generationName, token, '/' + generationName);
		const entries = Object.fromEntries([...inodes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
		await writeAtomic(root, metaName, JSON.stringify({ format: 1, generation: token, used: usedBytes, entries }), '/' + metaName);
		generation = token;
		publishPending = false;
	};

	type Entry =
		{ kind: 'file'; handle: FileSystemFileHandle } | { kind: 'directory'; handle: FileSystemDirectoryHandle };
	// Directory handles by path. Every lookup walked OPFS from the root, one
	// getDirectoryHandle per component: a stat in a prefix's System32 is 7 of
	// them, 0.59 ms in Chromium against 0.095 ms from a cached parent. rm and
	// rename forget the subtree they remove; a journal reload (another context
	// published) forgets all, since only a publishing mutation removes directories.
	const dirHandles = new Map<string, FileSystemDirectoryHandle>();
	const forgetDirs = (path: string): void => {
		for (const key of [...dirHandles.keys()]) if (within(key, path)) dirHandles.delete(key);
	};
	const rememberDir = (path: string, handle: FileSystemDirectoryHandle): void => {
		if (dirHandles.size >= 8192) dirHandles.clear();
		dirHandles.set(path, handle);
	};
	// the deepest cached directory at or above PATH, root when none is
	const cachedAncestor = (path: string): { handle: FileSystemDirectoryHandle; walked: string } => {
		for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) {
			const handle = dirHandles.get(path.slice(0, end));
			if (handle) return { handle, walked: path.slice(0, end) };
		}
		return { handle: root, walked: '' };
	};
	const directoryAt = async (path: string, syscall: string, create = false): Promise<FileSystemDirectoryHandle> => {
		let { handle: current, walked } = cachedAncestor(path);
		if (walked === path) return current;
		for (const part of path.slice(walked.length).split('/').filter(Boolean)) {
			walked += '/' + part;
			if (walked === path && create) {
				current = await current.getDirectoryHandle(part, { create: true });
				rememberDir(walked, current);
				continue;
			}
			try {
				current = await current.getDirectoryHandle(part);
			} catch (error) {
				if (error instanceof DOMException && error.name === 'TypeMismatchError')
					throw fsError('ENOTDIR', syscall, path);
				throw translate(error, syscall, path);
			}
			rememberDir(walked, current);
		}
		return current;
	};
	const lookup = async (path: string): Promise<Entry | null> => {
		if (path === '/') return { kind: 'directory', handle: root };
		if (parentOf(path) === '/' && isReservedRootEntry(baseOf(path))) return null;
		let parent: FileSystemDirectoryHandle;
		try {
			parent = await directoryAt(parentOf(path), 'stat');
		} catch (error) {
			if (isFsError(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
			throw error;
		}
		const name = baseOf(path);
		try {
			return { kind: 'file', handle: await parent.getFileHandle(name) };
		} catch (error) {
			if (
				!(error instanceof DOMException) ||
				(error.name !== 'TypeMismatchError' && error.name !== 'NotFoundError')
			)
				throw translate(error, 'stat', path);
		}
		try {
			const handle = await parent.getDirectoryHandle(name);
			rememberDir(path, handle);
			return { kind: 'directory', handle };
		} catch (error) {
			if (error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError'))
				return null;
			throw translate(error, 'stat', path);
		}
	};
	const isEmpty = async (directory: FileSystemDirectoryHandle): Promise<boolean> => {
		for await (const name of keysOf(directory)) if (name) return false;
		return true;
	};
	// Reserved journal names at the backend root are never guest files.
	const guard = (path: string, syscall: string): void => {
		const first = path.split('/')[1] ?? '';
		if (isReservedRootEntry(first)) throw fsError('EACCES', syscall, path);
	};
	const need = async (path: string, syscall: string): Promise<Entry> => {
		const entry = await lookup(path);
		if (!entry) throw fsError('ENOENT', syscall, path);
		return entry;
	};
	const isLink = (path: string, entry: Entry | null): boolean =>
		entry?.kind === 'file' && typeof inodes.get(path)?.target === 'string';
	const statOf = async (path: string, entry: Entry): Promise<GuestStat> => {
		const inode = inodes.get(path) ?? {};
		const link = isLink(path, entry);
		let size = 0;
		let modified = inode.mtimeMs ?? 0;
		if (entry.kind === 'file') {
			const file = await entry.handle.getFile();
			size = link ? encoder.encode(inode.target ?? '').length : file.size;
			const explicit = inode.mtimeMs !== undefined && inode.stamp === file.lastModified;
			modified = explicit ? inode.mtimeMs! : file.lastModified;
		}
		let accessed = inode.atimeMs ?? modified;
		if (entry.kind === 'file' && inode.mtimeMs === undefined) accessed = modified;
		const type = link ? S_IFLNK : entry.kind === 'directory' ? S_IFDIR : S_IFREG;
		const permissions =
			inode.mode !== undefined ? inode.mode & 0o7777 : link ? 0o777 : entry.kind === 'directory' ? 0o755 : 0o644;
		const changed = Math.max(modified, inode.ctimeMs ?? 0);
		return {
			isFile: entry.kind === 'file' && !link,
			isDirectory: entry.kind === 'directory',
			isSymlink: link,
			size,
			mtimeMs: modified,
			atimeMs:
				entry.kind === 'file' && inode.stamp !== undefined && modified !== inode.mtimeMs ? modified : accessed,
			ctimeMs: changed,
			birthtimeMs: inode.birthtimeMs ?? modified,
			mode: type | permissions,
			uid: inode.uid ?? GUEST_UID,
			gid: inode.gid ?? GUEST_GID,
			nlink: entry.kind === 'directory' ? 2 : 1,
			ino: inodeNumber(path),
			dev: 0x76696265,
			rdev: 0,
			blksize: 4096,
			blocks: Math.ceil(size / 512),
		};
	};
	const touchDirectory = (path: string): void => {
		const now = Date.now();
		const inode = inodes.get(path) ?? { birthtimeMs: now };
		inodes.set(path, { ...inode, mtimeMs: now, ctimeMs: now, atimeMs: inode.atimeMs ?? now });
	};
	// Remove journal entries for a path that no longer exists or is being
	// replaced, so stale symlink or mode records cannot attach to new files.
	const dropInodes = (path: string): boolean => {
		let changed = false;
		for (const key of [...inodes.keys()]) {
			if (within(key, path)) {
				inodes.delete(key);
				changed = true;
			}
		}
		return changed;
	};
	const ensureParents = async (
		path: string,
		syscall: string
	): Promise<{ directory: FileSystemDirectoryHandle; changed: boolean }> => {
		let { handle: current, walked } = cachedAncestor(parentOf(path));
		let changed = false;
		const parts = parentOf(path).slice(walked.length).split('/').filter(Boolean);
		for (const part of parts) {
			walked += '/' + part;
			try {
				current = await current.getDirectoryHandle(part);
				rememberDir(walked, current);
				continue;
			} catch (error) {
				if (error instanceof DOMException && error.name === 'TypeMismatchError')
					throw fsError('ENOTDIR', syscall, path);
				if (!(error instanceof DOMException) || error.name !== 'NotFoundError')
					throw translate(error, syscall, path);
			}
			current = await current.getDirectoryHandle(part, { create: true });
			rememberDir(walked, current);
			dropInodes(walked);
			touchDirectory(walked);
			changed = true;
		}
		return { directory: current, changed };
	};
	const checkQuota = (delta: number, path: string): void => {
		if (quota === null || delta <= 0) return;
		if (usedBytes + delta > quota) throw fsError('ENOSPC', 'write', path);
	};
	// Write a whole file atomically: OPFS commits a writable on close() and
	// discards it on abort(), so readers see the old or the new contents.
	const writeBytesUnlocked = async (
		path: string,
		data: Uint8Array,
		syscall = 'open',
		createMode?: number
	): Promise<void> => {
		if (path === '/') throw fsError('EISDIR', syscall, path);
		guard(path, syscall);
		const existing = await lookup(path);
		if (existing?.kind === 'directory') throw fsError('EISDIR', syscall, path);
		const previous = existing ? (await existing.handle.getFile()).size : 0;
		checkQuota(data.length - previous, path);
		const { directory, changed } = await ensureParents(path, syscall);
		let dirty = changed;
		if (!existing) {
			dirty = dropInodes(path) || dirty;
			if (createMode !== undefined) inodes.set(path, { mode: createMode & 0o7777 });
			touchDirectory(parentOf(path));
			dirty = true;
		} else if (isLink(path, existing)) {
			throw fsError('EINVAL', syscall, path, 'refusing to write through a symlink placeholder');
		}
		const copy = new Uint8Array(data.length);
		copy.set(data);
		try {
			await writeAtomic(directory, baseOf(path), copy, path);
		} catch (error) {
			if (!existing) {
				await directory.removeEntry(baseOf(path)).catch(() => {});
				if (createMode !== undefined) inodes.delete(path);
			}
			throw error;
		}
		if (quota !== null) {
			usedBytes += data.length - previous;
			dirty = true;
		}
		if (dirty) markDirty();
	};
	const readBytesUnlocked = async (path: string, syscall = 'open'): Promise<Uint8Array> => {
		// A read is a request for the bytes of a path the caller expects to
		// exist, so a NotFoundError from a concurrent createWritable swap in
		// another realm is a transient window, not a genuine miss: re-resolve
		// the path a bounded number of times. After the bound an absent path
		// still reports ENOENT, so a genuinely missing file errors.
		for (let attempt = 0; ; attempt++) {
			const entry = await lookup(path);
			if (!entry) {
				if (attempt < retries) {
					await backoff(attempt);
					continue;
				}
				throw fsError('ENOENT', syscall, path);
			}
			if (entry.kind === 'directory') throw fsError('EISDIR', 'read', path);
			if (isLink(path, entry)) throw fsError('EINVAL', 'read', path, 'path is a symbolic link');
			try {
				return new Uint8Array(await readSnapshot(entry.handle, (file) => file.arrayBuffer()));
			} catch (error) {
				// readSnapshot already retried a transient swap on the handle; a
				// NotFoundError that survives it means the entry went away, so
				// re-resolve while the bound allows, else report the miss
				if (named(error, 'NotFoundError') && attempt < retries) {
					await backoff(attempt);
					continue;
				}
				throw translate(error, 'read', path);
			}
		}
	};
	const sizeOfTree = async (directory: FileSystemDirectoryHandle, path: string): Promise<number> => {
		let total = 0;
		for await (const [name, handle] of entriesOf(directory)) {
			if (path === '/' && isReservedRootEntry(name)) continue;
			total +=
				handle.kind === 'file'
					? (await (handle as FileSystemFileHandle).getFile()).size
					: await sizeOfTree(handle as FileSystemDirectoryHandle, path + '/' + name);
		}
		return total;
	};
	const copyTree = async (from: FileSystemDirectoryHandle, to: FileSystemDirectoryHandle): Promise<void> => {
		for await (const [name, handle] of entriesOf(from)) {
			if (handle.kind === 'file') {
				const data = await readSnapshot(handle as FileSystemFileHandle, (file) => file.arrayBuffer());
				await writeAtomic(to, name, data, name);
			} else {
				await copyTree(
					handle as FileSystemDirectoryHandle,
					await to.getDirectoryHandle(name, { create: true })
				);
			}
		}
	};

	// First use in this origin: import Dusk's directory timestamps so the
	// switch away from TFS keeps existing birth and modification times.
	await acquireLock('exclusive', async () => {
		await refresh();
		let dirty = false;
		if ((await readText(metaName)) === null) {
			if (options.importLegacyMetadata !== false) {
				const legacy = await readText(legacyName).catch(() => null);
				if (legacy) {
					try {
						for (const [path, value] of Object.entries(JSON.parse(legacy) as Record<string, Inode>)) {
							if (
								typeof value?.mtimeMs !== 'number' ||
								!path.startsWith('/') ||
								isReservedRootEntry(path.slice(1))
							)
								continue;
							const entry = await lookup(normalizePath(path)).catch(() => null);
							if (entry?.kind !== 'directory') continue;
							inodes.set(normalizePath(path), {
								mtimeMs: value.mtimeMs,
								atimeMs: value.atimeMs,
								ctimeMs: value.ctimeMs,
								birthtimeMs: value.birthtimeMs,
							});
						}
					} catch {
						// a corrupt legacy timestamp file is not imported
					}
				}
			}
			dirty = true;
		}
		if (quota !== null) {
			usedBytes = await sizeOfTree(root, '/');
			dirty = true;
		}
		if (dirty) await publish();
	});

	const handles = new Map<
		number,
		{
			path: string;
			contents: Uint8Array;
			appendOnly: boolean;
			dirty: boolean;
			closed: boolean;
			unlinked?: boolean;
		}
	>();
	let nextHandle = 1;
	// A handle writes its bytes back by path on close and fsync. Without these
	// a handle on a file removed (rm, or a rename over it) while it was open
	// brought the file back at its old name, and one on a renamed file wrote
	// the old name instead of following the file. Both run under the exclusive
	// lock, as close and fsync do, so a write cannot land between them.
	const unlinkHandles = (path: string): void => {
		for (const record of handles.values()) if (within(record.path, path)) record.unlinked = true;
	};
	const moveHandles = (from: string, to: string): void => {
		for (const record of handles.values())
			if (!record.unlinked && within(record.path, from)) record.path = to + record.path.slice(from.length);
	};
	const openHandleFor = (handle: number) => {
		const record = handles.get(handle);
		if (!record || record.closed) throw fsError('EBADF', 'read');
		return record;
	};

	const rename = async (from: string, to: string, noReplace: boolean) => {
		const source = normalizePath(from);
		const destination = normalizePath(to);
		await exclusive(async () => {
			const entry = await need(source, 'rename');
			if (source === '/' || destination === '/') throw fsError('EBUSY', 'rename', source);
			guard(source, 'rename');
			guard(destination, 'rename');
			if (source === destination) {
				if (noReplace) throw fsError('EEXIST', 'rename', destination);
				return;
			}
			if (entry.kind === 'directory' && within(destination, source))
				throw fsError('EINVAL', 'rename', source);
			const existing = await lookup(destination);
			if (existing) {
				if (noReplace) throw fsError('EEXIST', 'rename', destination);
				if (entry.kind === 'directory' && existing.kind !== 'directory')
					throw fsError('ENOTDIR', 'rename', destination);
				if (entry.kind !== 'directory' && existing.kind === 'directory')
					throw fsError('EISDIR', 'rename', destination);
				if (existing.kind === 'directory' && !(await isEmpty(existing.handle)))
					throw fsError('ENOTEMPTY', 'rename', destination);
			}
			const targetParent = noReplace ? await directoryAt(parentOf(destination), 'rename') : (await ensureParents(destination, 'rename')).directory;
			// the copy below has a new lastModified; a rename keeps the file's
			// times (GLib saves through a temporary file renamed over the old one)
			let kept: GuestStat | null = null;
			let placed = 0;
			const sourceParent = await directoryAt(parentOf(source), 'rename');
			if (entry.kind === 'file') {
				// Replacing an existing file overwrites its contents atomically
				// before the source name disappears.
				const data = await readSnapshot(entry.handle, (file) => file.arrayBuffer());
				kept = await statOf(source, entry);
				if (existing?.kind === 'file' && quota !== null)
					usedBytes -= (await existing.handle.getFile()).size;
				await writeAtomic(targetParent, baseOf(destination), data, destination);
				placed = (await (await targetParent.getFileHandle(baseOf(destination))).getFile()).lastModified;
				await sourceParent.removeEntry(baseOf(source)).catch((error: unknown) => {
					throw translate(error, 'rename', source);
				});
			} else {
				forgetDirs(source);
				forgetDirs(destination);
				if (existing) await targetParent.removeEntry(baseOf(destination), { recursive: true });
				await copyTree(
					entry.handle,
					await targetParent.getDirectoryHandle(baseOf(destination), { create: true })
				);
				await sourceParent.removeEntry(baseOf(source), { recursive: true }).catch((error: unknown) => {
					throw translate(error, 'rename', source);
				});
			}
			dropInodes(destination);
			if (existing) unlinkHandles(destination);
			moveHandles(source, destination);
			for (const [key, inode] of [...inodes]) {
				if (!within(key, source)) continue;
				inodes.delete(key);
				inodes.set(destination + key.slice(source.length), { ...inode, ctimeMs: Date.now() });
			}
			if (kept)
				inodes.set(destination, {
					...inodes.get(destination),
					atimeMs: kept.atimeMs,
					mtimeMs: kept.mtimeMs,
					ctimeMs: Date.now(),
					stamp: placed,
				});
			touchDirectory(parentOf(source));
			touchDirectory(parentOf(destination));
			markDirty();
		});
		emit({ type: 'rename', path: destination, previousPath: source });
	};

	const backend: GuestFsBackend = {
		readFile: async (path) => {
			const target = normalizePath(path);
			return decoder.decode(await shared(() => readBytesUnlocked(target)));
		},
		readFileBytes: async (path) => {
			const target = normalizePath(path);
			return shared(() => readBytesUnlocked(target));
		},
		writeFile: async (path, data) => {
			const target = normalizePath(path);
			await exclusive(() => writeBytesUnlocked(target, encoder.encode(data)));
			emit({ type: 'write', path: target });
		},
		writeFileBytes: async (path, data) => {
			const target = normalizePath(path);
			await exclusive(() => writeBytesUnlocked(target, data));
			emit({ type: 'write', path: target });
		},
		writeTextBatch: async (entries) => {
			if (!entries.length) return;
			const deduped = new Map<string, string>();
			for (const [rawPath, text] of entries) {
				deduped.set(normalizePath(rawPath), text);
			}
			const mutated: string[] = [];
			await exclusive(async () => {
				const dirCache = new Map<string, FileSystemDirectoryHandle>();
				let dirty = false;
				const getParent = async (dirPath: string): Promise<FileSystemDirectoryHandle> => {
					let handle = dirCache.get(dirPath);
					if (handle) return handle;
					const ensured = await ensureParents(dirPath + '/_', 'write');
					if (ensured.changed) dirty = true;
					dirCache.set(dirPath, ensured.directory);
					return ensured.directory;
				};
				const uniqueDirs = new Set<string>();
				for (const target of deduped.keys()) {
					if (target === '/') throw fsError('EISDIR', 'write', target);
					guard(target, 'write');
					uniqueDirs.add(parentOf(target));
				}
				for (const dirPath of uniqueDirs) {
					await getParent(dirPath);
				}
				const batchItems = [...deduped.entries()];
				const CONCURRENCY = 64;
				for (let i = 0; i < batchItems.length; i += CONCURRENCY) {
					const chunk = batchItems.slice(i, i + CONCURRENCY);
					await Promise.all(
						chunk.map(async ([target, text]) => {
							const parentPath = parentOf(target);
							const name = baseOf(target);
							const dir = await getParent(parentPath);
							let existingFile: FileSystemFileHandle | null = null;
							try {
								existingFile = await dir.getFileHandle(name);
							} catch (error) {
								if (!named(error, 'NotFoundError')) throw translate(error, 'write', target);
							}
							let previous = 0;
							if (existingFile) {
								if (isLink(target, { kind: 'file', handle: existingFile })) {
									throw fsError('EINVAL', 'write', target, 'refusing to write through a symlink placeholder');
								}
								const file = await existingFile.getFile();
								previous = file.size;
								if ((await file.text()) === text) return;
							}
							const bytes = encoder.encode(text);
							checkQuota(bytes.length - previous, target);
							await writeAtomic(dir, name, bytes, target);
							if (!existingFile) {
								dropInodes(target);
								touchDirectory(parentPath);
								dirty = true;
							}
							if (quota !== null) {
								usedBytes += bytes.length - previous;
								dirty = true;
							}
							mutated.push(target);
						})
					);
				}
				if (dirty) markDirty();
			});
			for (const path of mutated) emit({ type: 'write', path });
		},
		appendFileBytes: async (path, data) => {
			const target = normalizePath(path);
			await exclusive(async () => {
				let previous: Uint8Array = new Uint8Array(0);
				try {
					previous = await readBytesUnlocked(target);
				} catch (error) {
					if (!isFsError(error) || error.code !== 'ENOENT') throw error;
				}
				const joined = new Uint8Array(previous.length + data.length);
				joined.set(previous);
				joined.set(data, previous.length);
				await writeBytesUnlocked(target, joined, 'write');
			});
			emit({ type: 'write', path: target });
		},
		readdir: async (path) => {
			const target = normalizePath(path);
			return shared(async () => {
				const entry = await need(target, 'scandir');
				if (entry.kind !== 'directory') throw fsError('ENOTDIR', 'scandir', target);
				const names: string[] = [];
				try {
					for await (const name of keysOf(entry.handle))
						if (!(target === '/' && isReservedRootEntry(name))) names.push(name);
				} catch (error) {
					throw translate(error, 'scandir', target);
				}
				return names.sort();
			});
		},
		mkdir: async (path, options) => {
			const target = normalizePath(path);
			const created = await exclusive(async () => {
				if (target === '/') {
					if (options?.recursive) return false;
					throw fsError('EEXIST', 'mkdir', target);
				}
				guard(target, 'mkdir');
				const existing = await lookup(target);
				if (existing) {
					if (options?.recursive && existing.kind === 'directory') return false;
					throw fsError('EEXIST', 'mkdir', target);
				}
				let parent: FileSystemDirectoryHandle;
				let dirty = false;
				if (options?.recursive) {
					const ensured = await ensureParents(target, 'mkdir');
					parent = ensured.directory;
					dirty = ensured.changed;
				} else {
					const parentEntry = await lookup(parentOf(target));
					if (!parentEntry) throw fsError('ENOENT', 'mkdir', target);
					if (parentEntry.kind !== 'directory' || isLink(parentOf(target), parentEntry))
						throw fsError('ENOTDIR', 'mkdir', target);
					parent = parentEntry.handle;
				}
				try {
					await parent.getDirectoryHandle(baseOf(target), { create: true });
				} catch (error) {
					throw translate(error, 'mkdir', target);
				}
				dropInodes(target);
				touchDirectory(target);
				touchDirectory(parentOf(target));
				void dirty;
				markDirty();
				return true;
			});
			if (created) emit({ type: 'mkdir', path: target });
		},
		rm: async (path, options) => {
			const target = normalizePath(path);
			await exclusive(async () => {
				if (target === '/') throw fsError('EBUSY', 'rm', target);
				guard(target, 'rm');
				const entry = await need(target, 'rm');
				const parent = await directoryAt(parentOf(target), 'rm');
				let freed = 0;
				if (entry.kind === 'directory') {
					if (!options?.recursive && !(await isEmpty(entry.handle)))
						throw fsError('ENOTEMPTY', 'rmdir', target);
					if (quota !== null) freed = await sizeOfTree(entry.handle, target);
				} else if (quota !== null && !isLink(target, entry)) {
					freed = (await entry.handle.getFile()).size;
				}
				forgetDirs(target);
				try {
					await parent.removeEntry(baseOf(target), { recursive: entry.kind === 'directory' });
				} catch (error) {
					throw translate(error, 'rm', target);
				}
				usedBytes = Math.max(0, usedBytes - freed);
				dropInodes(target);
				unlinkHandles(target);
				touchDirectory(parentOf(target));
				markDirty();
			});
			emit({ type: 'rm', path: target });
		},
		exists: async (path) => {
			const target = normalizePath(path);
			return shared(async () => (await lookup(target)) !== null);
		},
		stat: async (path) => {
			const target = normalizePath(path);
			return shared(async () => statOf(target, await need(target, 'stat')));
		},
		lstat: async (path) => {
			const target = normalizePath(path);
			return shared(async () => statOf(target, await need(target, 'lstat')));
		},
		rename: (from,to) => rename(from,to,false),
		renameNoReplace: (from,to) => rename(from,to,true),
		subscribe: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		symlink: async (target, path) => {
			const link = normalizePath(path);
			if (typeof target !== 'string' || !target || target.includes('\0'))
				throw fsError('EINVAL', 'symlink', link);
			await exclusive(async () => {
				guard(link, 'symlink');
				if (await lookup(link)) throw fsError('EEXIST', 'symlink', link);
				const parent = await lookup(parentOf(link));
				if (!parent) throw fsError('ENOENT', 'symlink', link);
				if (parent.kind !== 'directory') throw fsError('ENOTDIR', 'symlink', link);
				checkQuota(target.length, link);
				const now = Date.now();
				// The journal is the authority for link type; it is published
				// before the placeholder exists, so a crash cannot leave a
				// regular file that is later mistaken for a link.
				dropInodes(link);
				inodes.set(link, { target, mode: 0o777, mtimeMs: now, atimeMs: now, ctimeMs: now, birthtimeMs: now });
				touchDirectory(parentOf(link));
				await publish();
				const handle = await parent.handle.getFileHandle(baseOf(link), { create: true });
				const writable = await handle.createWritable();
				await writable.write(target);
				await writable.close();
				const stamp = (await handle.getFile()).lastModified;
				inodes.set(link, { ...inodes.get(link)!, stamp });
				markDirty();
			});
			emit({ type: 'write', path: link });
		},
		readlink: async (path) => {
			const link = normalizePath(path);
			return shared(async () => {
				const entry = await need(link, 'readlink');
				if (!isLink(link, entry)) throw fsError('EINVAL', 'readlink', link);
				return inodes.get(link)!.target!;
			});
		},
		chmod: async (path, mode) => {
			const target = normalizePath(path);
			if (!Number.isInteger(mode) || mode < 0) throw fsError('EINVAL', 'chmod', target);
			await exclusive(async () => {
				const entry = await need(target, 'chmod');
				const inode = inodes.get(target) ?? {};
				if (isLink(target, entry)) throw fsError('EPERM', 'chmod', target, 'symbolic link modes are fixed');
				inodes.set(target, { ...inode, mode: mode & 0o7777, ctimeMs: Date.now() });
				markDirty();
			});
			emit({ type: 'write', path: target });
		},
		chown: async (path, uid, gid) => {
			const target = normalizePath(path);
			await exclusive(async () => {
				await need(target, 'chown');
				const inode = inodes.get(target) ?? {};
				inodes.set(target, {
					...inode,
					uid: uid >= 0 ? uid : (inode.uid ?? GUEST_UID),
					gid: gid >= 0 ? gid : (inode.gid ?? GUEST_GID),
					ctimeMs: Date.now(),
				});
				markDirty();
			});
		},
		utimes: async (path, atimeMs, mtimeMs) => {
			const target = normalizePath(path);
			if (!Number.isFinite(atimeMs) || !Number.isFinite(mtimeMs)) throw fsError('EINVAL', 'utime', target);
			await exclusive(async () => {
				const entry = await need(target, 'utime');
				const inode = inodes.get(target) ?? {};
				const stamp = entry.kind === 'file' ? (await entry.handle.getFile()).lastModified : undefined;
				inodes.set(target, {
					...inode,
					atimeMs,
					mtimeMs,
					ctimeMs: Date.now(),
					...(stamp === undefined ? {} : { stamp }),
				});
				markDirty();
			});
			emit({ type: 'write', path: target });
		},
		inodes: () => shared(async () => inodes),
		cachedInodes: () => inodes,
		usage: () => shared(async () => ({ used: quota === null ? await sizeOfTree(root, '/') : usedBytes, quota })),
		openHandle: async (path, flags, _caller, mode) => {
			const target = normalizePath(path);
			if (mode !== undefined && (!Number.isInteger(mode) || mode < 0)) throw fsError('EINVAL', 'open', target);
			return exclusive(async () => {
				const entry = await lookup(target);
				if (entry && flags & O_EXCL && flags & O_CREAT) throw fsError('EEXIST', 'open', target);
				if (entry && flags & O_NOFOLLOW && isLink(target, entry)) throw fsError('ELOOP', 'open', target);
				if (!entry && !(flags & O_CREAT)) throw fsError('ENOENT', 'open', target);
				if (entry?.kind === 'directory') throw fsError('EISDIR', 'open', target);
				let contents: Uint8Array = new Uint8Array(0);
				// as in open(2), the mode applies only when this call creates the file
				if (!entry || flags & O_TRUNC)
					await writeBytesUnlocked(target, contents, 'open', entry ? undefined : mode);
				else contents = await readBytesUnlocked(target);
				const handle = nextHandle++;
				handles.set(handle, {
					path: target,
					contents,
					appendOnly: (flags & O_APPEND) !== 0,
					dirty: false,
					closed: false,
				});
				if (!entry || flags & O_TRUNC) queueMicrotask(() => emit({ type: 'write', path: target }));
				return { handle, size: contents.length, appendOnly: (flags & O_APPEND) !== 0 };
			});
		},
		readHandle: async (handle, length, position) => {
			const record = openHandleFor(handle);
			const start = Math.max(0, Math.min(position, record.contents.length));
			const bytes = record.contents.slice(start, Math.min(record.contents.length, start + length));
			return { bytes, bytesRead: bytes.length };
		},
		writeHandle: async (handle, data, position) => {
			const record = openHandleFor(handle);
			const at = record.appendOnly ? record.contents.length : Math.max(0, position);
			const next = new Uint8Array(Math.max(record.contents.length, at + data.length));
			next.set(record.contents);
			next.set(data, at);
			record.contents = next;
			record.dirty = true;
			return { bytesWritten: data.length };
		},
		closeHandle: async (handle) => {
			const record = handles.get(handle);
			if (!record || record.closed) throw fsError('EBADF', 'close');
			record.closed = true;
			if (!record.dirty) {
				handles.delete(handle);
				return;
			}
			// the record stays in handles until the write-back ran, so an rm or
			// rename that takes the lock first still finds it
			let written = false;
			try {
				written = await exclusive(async () => {
					if (record.unlinked) return false;
					await writeBytesUnlocked(record.path, record.contents, 'write');
					return true;
				});
			} finally {
				handles.delete(handle);
			}
			if (written) emit({ type: 'write', path: record.path });
		},
		fstatHandle: async (handle) => {
			const record = openHandleFor(handle);
			const stat = await backend.stat(record.path);
			return { ...stat, size: record.contents.length };
		},
		ftruncateHandle: async (handle, length) => {
			const record = openHandleFor(handle);
			const next = new Uint8Array(Math.max(0, length));
			next.set(record.contents.subarray(0, Math.min(record.contents.length, next.length)));
			record.contents = next;
			record.dirty = true;
		},
		fsyncHandle: async (handle) => {
			const record = openHandleFor(handle);
			if (!record.dirty) return;
			const written = await exclusive(async () => {
				if (record.unlinked) return false;
				await writeBytesUnlocked(record.path, record.contents, 'fsync');
				return true;
			});
			record.dirty = false;
			if (written) emit({ type: 'write', path: record.path });
		},
		ephemeral,
	};
	return backend;
};
