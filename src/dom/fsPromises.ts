// Async filesystem facade backed by the Dusk guest OPFS. The browser host
// uses these promises; guest processes import node:fs/promises directly.
import type { FSBackend } from '@nightnetwork/dusk';
import { getKernel } from './kernel';
import { DESKTOP_USER } from './guestVfs';

export type Encoding = 'utf8' | 'utf-8' | 'hex' | 'base64';
export type FileData = string | Uint8Array | ArrayBuffer;
export type FileOptions = Encoding | { encoding?: Encoding | null; signal?: AbortSignal } | null;
export type WriteOptions =
	FileOptions | { encoding?: Encoding | null; flag?: string; signal?: AbortSignal; mode?: number };
export interface SerializedStats {
	mode: number;
	uid: number;
	gid: number;
	nlink: number;
	ino: number;
	dev: number;
	rdev: number;
	blksize: number;
	blocks: number;
	size: number;
	mtimeMs: number;
	atimeMs: number;
	ctimeMs: number;
	birthtimeMs: number;
	isFile: boolean;
	isDirectory: boolean;
	isSymbolicLink: boolean;
	isCharacterDevice?: boolean;
}

export interface SerializedDirent {
	name: string;
	parentPath: string;
	isFile: boolean;
	isDirectory: boolean;
	isSymbolicLink: boolean;
}

export interface RemoteFsDelegate {
	stat(path: string): Promise<SerializedStats>;
	lstat(path: string): Promise<SerializedStats>;
	readdir(path: string, options?: { withFileTypes?: boolean; recursive?: boolean }): Promise<string[] | SerializedDirent[]>;
	readFile(path: string): Promise<Uint8Array>;
	writeFile(path: string, data: Uint8Array, options?: { flag?: string; mode?: number }): Promise<void>;
	appendFile(path: string, data: Uint8Array, options?: { flag?: string; mode?: number }): Promise<void>;
	mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
	rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
	unlink(path: string): Promise<void>;
	rmdir(path: string, options?: { recursive?: boolean }): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	realpath(path: string): Promise<string>;
	readlink(path: string): Promise<string>;
	symlink(target: string, path: string): Promise<void>;
	chmod(path: string, mode: number): Promise<void>;
	access(path: string, mode?: number): Promise<void>;
	copyFile(from: string, to: string, mode?: number): Promise<void>;
	truncate(path: string, length?: number): Promise<void>;
}

let remoteFsBackendOverride: FSBackend | null = null;
let remoteFsDelegate: RemoteFsDelegate | null = null;

export function setRemoteFsBackendOverride(override: FSBackend | null): void {
	remoteFsBackendOverride = override;
}

export function setRemoteFsDelegate(delegate: RemoteFsDelegate | null): void {
	remoteFsDelegate = delegate;
}

export function getRemoteFsDelegate(): RemoteFsDelegate | null {
	return remoteFsDelegate;
}

export function serializeStats(st: Stats): SerializedStats {
	return {
		mode: st.mode,
		uid: st.uid,
		gid: st.gid,
		nlink: st.nlink,
		ino: st.ino,
		dev: st.dev,
		rdev: st.rdev,
		blksize: st.blksize,
		blocks: st.blocks,
		size: st.size,
		mtimeMs: st.mtimeMs,
		atimeMs: st.atimeMs,
		ctimeMs: st.ctimeMs,
		birthtimeMs: st.birthtimeMs,
		isFile: st.isFile(),
		isDirectory: st.isDirectory(),
		isSymbolicLink: st.isSymbolicLink(),
		isCharacterDevice: st.isCharacterDevice(),
	};
}

export function serializeDirent(entry: Dirent): SerializedDirent {
	return {
		name: entry.name,
		parentPath: entry.parentPath,
		isFile: entry.isFile(),
		isDirectory: entry.isDirectory(),
		isSymbolicLink: entry.isSymbolicLink(),
	};
}

const wrapSerializedStat = (info: SerializedStats): Stats => ({
	mode: info.mode,
	uid: info.uid,
	gid: info.gid,
	nlink: info.nlink,
	ino: info.ino,
	dev: info.dev,
	rdev: info.rdev,
	blksize: info.blksize,
	blocks: info.blocks,
	size: info.size,
	mtimeMs: info.mtimeMs,
	atimeMs: info.atimeMs,
	ctimeMs: info.ctimeMs,
	birthtimeMs: info.birthtimeMs,
	mtime: new Date(info.mtimeMs),
	atime: new Date(info.atimeMs),
	ctime: new Date(info.ctimeMs),
	birthtime: new Date(info.birthtimeMs),
	isFile: () => info.isFile,
	isDirectory: () => info.isDirectory,
	isSymbolicLink: () => info.isSymbolicLink,
	isCharacterDevice: () => Boolean(info.isCharacterDevice),
	isBlockDevice: () => false,
	isFIFO: () => false,
	isSocket: () => false,
});

const wrapSerializedDirent = (entry: SerializedDirent): Dirent => ({
	name: entry.name,
	parentPath: entry.parentPath,
	isFile: () => entry.isFile,
	isDirectory: () => entry.isDirectory,
	isSymbolicLink: () => entry.isSymbolicLink,
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const backend = async (): Promise<FSBackend> => remoteFsBackendOverride ?? (await getKernel()).fs;
const vfs = async () => (await getKernel()).vfs;
const pathExists = async (absolute: string): Promise<boolean> => {
	if (remoteFsDelegate) {
		return remoteFsDelegate.stat(absolute).then(
			() => true,
			() => false
		);
	}
	return (await backend()).exists(absolute);
};
const encoding = (options?: FileOptions): Encoding | null => {
	const format = typeof options === 'string' ? options : (options?.encoding ?? null);
	if (format !== null && !['utf8', 'utf-8', 'hex', 'base64'].includes(format))
		throw new TypeError('ERR_UNKNOWN_ENCODING: ' + format);
	return format;
};
const signalOf = (options?: FileOptions): AbortSignal | undefined =>
	typeof options === 'object' && options !== null && 'signal' in options ? options.signal : undefined;
const checkAborted = (signal?: AbortSignal): void => {
	if (signal?.aborted) throw new DOMException('The filesystem operation was aborted', 'AbortError');
};

export const constants = {
	F_OK: 0,
	X_OK: 1,
	W_OK: 2,
	R_OK: 4,
	O_RDONLY: 0,
	O_WRONLY: 1,
	O_RDWR: 2,
	O_CREAT: 64,
	O_EXCL: 128,
	O_TRUNC: 512,
	O_APPEND: 1024,
	COPYFILE_EXCL: 1,
} as const;
export const resolvePath = (input: string | URL, cwd = '/home/user/workspace'): string => {
	if (input instanceof URL && input.protocol !== 'file:') throw new TypeError('Only file: URLs are supported');
	const raw = input instanceof URL ? decodeURIComponent(input.pathname) : String(input);
	const expanded = raw.startsWith('~/') ? '/home/user/' + raw.slice(2) : raw;
	const parts: string[] = [];
	for (const part of (expanded.startsWith('/') ? expanded : cwd + '/' + expanded).split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	const absolute = '/' + parts.join('/');
	if (absolute.length > 4096) throw Error('ENAMETOOLONG: ' + absolute.slice(0, 100));
	return absolute;
};
const toBytes = (value: FileData, format?: Encoding | null): Uint8Array => {
	if (value instanceof Uint8Array) return value;
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	if (!format || format === 'utf8' || format === 'utf-8') return encoder.encode(value);
	if (format === 'hex') {
		if (value.length % 2 || !/^[a-f\d]*$/i.test(value)) throw Error('Invalid hex input');
		return Uint8Array.from(value.match(/../g) ?? [], (item) => parseInt(item, 16));
	}
	const binary = atob(value);
	return Uint8Array.from(binary, (item) => item.charCodeAt(0));
};
const fromBytes = (bytes: Uint8Array, format: Encoding): string => {
	if (format === 'utf8' || format === 'utf-8') return decoder.decode(bytes);
	if (format === 'hex') return Array.from(bytes, (item) => item.toString(16).padStart(2, '0')).join('');
	let text = '';
	for (let offset = 0; offset < bytes.length; offset += 8192)
		text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
	return btoa(text);
};
export function readFile(path: string | URL): Promise<Uint8Array>;
export function readFile(path: string | URL, format: Encoding): Promise<string>;
export function readFile(
	path: string | URL,
	options: { encoding?: Encoding | null; signal?: AbortSignal }
): Promise<Uint8Array | string>;
export async function readFile(path: string | URL, options?: FileOptions): Promise<Uint8Array | string> {
	const format = encoding(options);
	const signal = signalOf(options);
	checkAborted(signal);
	const absolute = resolvePath(path);
	const data = remoteFsDelegate
		? await remoteFsDelegate.readFile(absolute)
		: await (await backend()).readFileBytes(absolute);
	checkAborted(signal);
	return format ? fromBytes(data, format) : data;
}
export const writeFile = async (path: string | URL, data: FileData, options?: WriteOptions): Promise<void> => {
	const format = encoding(options);
	const signal = signalOf(options);
	checkAborted(signal);
	const bytes = toBytes(data, format);
	const absolute = resolvePath(path);
	const flags = typeof options === 'object' && options !== null && 'flag' in options ? options.flag : undefined;
	const mode = typeof options === 'object' && options !== null && 'mode' in options ? options.mode : undefined;
	if (mode !== undefined && (!Number.isInteger(mode) || mode < 0 || mode > 0o7777))
		throw new RangeError('Invalid file mode');
	if (flags !== undefined && !['w', 'wx', 'a', 'ax'].includes(flags))
		throw Error('ENOSYS: writeFile flag ' + flags + ' is unsupported');
	if (remoteFsDelegate) {
		await remoteFsDelegate.writeFile(absolute, bytes, { flag: flags, mode });
		checkAborted(signal);
		return;
	}
	const fs = await backend();
	const existed = await fs.exists(absolute);
	if ((flags === 'wx' || flags === 'ax') && existed) throw Error('EEXIST: ' + absolute);
	if (flags === 'a' || flags === 'ax') {
		await appendFile(absolute, data, { ...(typeof options === 'object' ? options : {}), mode: undefined });
	} else {
		checkAborted(signal);
		await fs.writeFileBytes(absolute, bytes);
		checkAborted(signal);
	}
	// Like open(2), mode applies only when the file is created (umask 022).
	if (mode !== undefined && !existed) await (await vfs()).chmod(absolute, mode & ~0o022);
};
export const appendFile = async (path: string | URL, data: FileData, options?: WriteOptions): Promise<void> => {
	const format = encoding(options);
	const signal = signalOf(options);
	checkAborted(signal);
	const flags = typeof options === 'object' && options !== null && 'flag' in options ? options.flag : undefined;
	if (flags !== undefined && !['a', 'ax'].includes(flags))
		throw Error('ENOSYS: appendFile flag ' + flags + ' is unsupported');
	const mode = typeof options === 'object' && options !== null && 'mode' in options ? options.mode : undefined;
	if (remoteFsDelegate) {
		await remoteFsDelegate.appendFile(resolvePath(path), toBytes(data, format), { flag: flags, mode });
		checkAborted(signal);
		return;
	}
	if (mode !== undefined) return writeFile(path, data, { ...(options as object), flag: flags ?? 'a' });
	const fs = await backend();
	const handle = await fs.openHandle(
		resolvePath(path),
		constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (flags === 'ax' ? constants.O_EXCL : 0)
	);
	try {
		checkAborted(signal);
		await fs.writeHandle(handle.handle, toBytes(data, format), handle.size);
		checkAborted(signal);
	} finally {
		await fs.closeHandle(handle.handle);
	}
};
export interface Dirent {
	name: string;
	parentPath: string;
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
}
export interface Directory extends AsyncIterable<Dirent> {
	path: string;
	read(): Promise<Dirent | null>;
	close(): Promise<void>;
}
export const opendir = async (path: string | URL): Promise<Directory> => {
	const absolute = resolvePath(path);
	const entries = await readdir(absolute, { withFileTypes: true });
	let index = 0;
	let closed = false;
	const ensure = (): void => {
		if (closed) throw Error('ERR_DIR_CLOSED: directory is closed');
	};
	const read = async (): Promise<Dirent | null> => {
		ensure();
		return entries[index++] ?? null;
	};
	const close = async (): Promise<void> => {
		if (closed) throw Error('ERR_DIR_CLOSED: directory is closed');
		closed = true;
	};
	return {
		path: absolute,
		read,
		close,
		async *[Symbol.asyncIterator]() {
			try {
				for (;;) {
					const entry = await read();
					if (!entry) break;
					yield entry;
				}
			} finally {
				if (!closed) await close();
			}
		},
	};
};
export function readdir(path: string | URL): Promise<string[]>;
export function readdir(path: string | URL, options: { withFileTypes: true; recursive?: boolean }): Promise<Dirent[]>;
export function readdir(path: string | URL, options: { withFileTypes?: false; recursive?: boolean }): Promise<string[]>;
export async function readdir(
	path: string | URL,
	options?: { withFileTypes?: boolean; recursive?: boolean }
): Promise<string[] | Dirent[]> {
	const parent = resolvePath(path);
	if (remoteFsDelegate) {
		const res = await remoteFsDelegate.readdir(parent, options);
		if (!options?.withFileTypes) return res as string[];
		return (res as SerializedDirent[]).map(wrapSerializedDirent);
	}
	const fs = await backend();
	const entries: Array<{ name: string; parentPath: string; info: Awaited<ReturnType<FSBackend['stat']>> }> = [];
	const walk = async (directory: string, depth: number): Promise<void> => {
		if (depth > 256) throw Error('ELOOP: maximum directory depth exceeded');
		for (const name of await fs.readdir(directory)) {
			const child = resolvePath(name, directory);
			// Never follow symlinks while walking; Node reports the link itself.
			const info = await (fs.lstat ?? fs.stat)(child);
			entries.push({ name, parentPath: directory, info });
			if (options?.recursive && info.isDirectory) await walk(child, depth + 1);
		}
	};
	await walk(parent, 0);
	if (!options?.withFileTypes)
		return entries.map((item) =>
			item.parentPath === parent
				? item.name
				: item.parentPath.slice(parent === '/' ? 1 : parent.length + 1) + '/' + item.name
		);
	return entries.map(({ name, parentPath, info }) => ({
		name,
		parentPath,
		isFile: () => info.isFile,
		isDirectory: () => info.isDirectory,
		isSymbolicLink: () => !!(info as typeof info & { isSymlink?: boolean }).isSymlink,
	}));
}
export const mkdir = async (path: string | URL, options?: { recursive?: boolean }): Promise<void> => {
	const absolute = resolvePath(path);
	if (remoteFsDelegate) {
		await remoteFsDelegate.mkdir(absolute, options);
		return;
	}
	const fs = await backend();
	if (options?.recursive && (await fs.exists(absolute))) {
		if (!(await fs.stat(absolute)).isDirectory) throw Error('ENOTDIR: ' + absolute);
		return;
	}
	await fs.mkdir(absolute, { recursive: !!options?.recursive });
};
export const rm = async (path: string | URL, options?: { recursive?: boolean; force?: boolean }): Promise<void> => {
	const absolute = resolvePath(path);
	if (absolute === '/') throw Error('EPERM: cannot remove virtual root');
	if (remoteFsDelegate) {
		await remoteFsDelegate.rm(absolute, options);
		return;
	}
	const fs = await backend();
	const present = await (fs.lstat ?? fs.stat)(absolute).then(
		() => true,
		() => false
	);
	if (options?.force && !present) return;
	if (!options?.recursive) {
		await fs.rm(absolute, { recursive: false });
		return;
	}
	// lstat: removing a symlink to a directory must not touch its target.
	const removeChildren = async (target: string): Promise<void> => {
		const info = await (fs.lstat ?? fs.stat)(target);
		if (info.isDirectory) {
			for (const name of await fs.readdir(target)) await removeChildren(resolvePath(name, target));
		}
		await fs.rm(target, { recursive: false });
	};
	await removeChildren(absolute);
};
export const unlink = (path: string | URL): Promise<void> =>
	remoteFsDelegate ? remoteFsDelegate.unlink(resolvePath(path)) : rm(path);
export const rmdir = (path: string | URL, options?: { recursive?: boolean }): Promise<void> =>
	remoteFsDelegate ? remoteFsDelegate.rmdir(resolvePath(path), options) : rm(path, options);
export const rename = async (from: string | URL, to: string | URL): Promise<void> =>
	remoteFsDelegate
		? remoteFsDelegate.rename(resolvePath(from), resolvePath(to))
		: (await backend()).rename(resolvePath(from), resolvePath(to));
export interface Stats {
	mode: number;
	uid: number;
	gid: number;
	nlink: number;
	ino: number;
	dev: number;
	rdev: number;
	blksize: number;
	blocks: number;
	size: number;
	mtimeMs: number;
	atimeMs: number;
	ctimeMs: number;
	birthtimeMs: number;
	mtime: Date;
	atime: Date;
	ctime: Date;
	birthtime: Date;
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
	isCharacterDevice(): boolean;
	isBlockDevice(): boolean;
	isFIFO(): boolean;
	isSocket(): boolean;
}
type RawStat = Awaited<ReturnType<FSBackend['stat']>> &
	Partial<Record<'mode' | 'uid' | 'gid' | 'nlink' | 'ino' | 'dev' | 'rdev' | 'blksize' | 'blocks', number>> & {
		isSymlink?: boolean;
	};
const wrapStat = (info: RawStat): Stats => ({
	mode: info.mode ?? (info.isSymlink ? 0o120777 : info.isDirectory ? 0o040755 : 0o100644),
	uid: info.uid ?? 1000,
	gid: info.gid ?? 1000,
	nlink: info.nlink ?? 1,
	ino: info.ino ?? 0,
	dev: info.dev ?? 0,
	rdev: info.rdev ?? 0,
	blksize: info.blksize ?? 4096,
	blocks: info.blocks ?? Math.ceil(info.size / 512),
	size: info.size,
	mtimeMs: info.mtimeMs,
	atimeMs: info.atimeMs,
	ctimeMs: info.ctimeMs,
	birthtimeMs: info.birthtimeMs,
	mtime: new Date(info.mtimeMs),
	atime: new Date(info.atimeMs),
	ctime: new Date(info.ctimeMs),
	birthtime: new Date(info.birthtimeMs),
	isFile: () => info.isFile,
	isDirectory: () => info.isDirectory,
	isSymbolicLink: () => !!info.isSymlink,
	isCharacterDevice: () => ((info.mode ?? 0) & 0o170000) === 0o020000,
	isBlockDevice: () => false,
	isFIFO: () => false,
	isSocket: () => false,
});
export const stat = async (path: string | URL): Promise<Stats> =>
	remoteFsDelegate
		? wrapSerializedStat(await remoteFsDelegate.stat(resolvePath(path)))
		: wrapStat(await (await backend()).stat(resolvePath(path)));
export const lstat = async (path: string | URL): Promise<Stats> =>
	remoteFsDelegate
		? wrapSerializedStat(await remoteFsDelegate.lstat(resolvePath(path)))
		: wrapStat(await (await vfs()).lstat(resolvePath(path)));
// Permission checks are made as the desktop user (uid 1000), the same
// identity guest processes run as, against the VFS mode bits.
export const access = async (path: string | URL, mode: number = constants.F_OK): Promise<void> => {
	if (!Number.isInteger(mode) || mode < 0 || (mode & ~7) !== 0) throw new TypeError('Invalid access mode');
	if (remoteFsDelegate) {
		await remoteFsDelegate.access(resolvePath(path), mode);
		return;
	}
	await (await vfs()).access(resolvePath(path), mode, DESKTOP_USER);
};
export const realpath = async (path: string | URL): Promise<string> =>
	remoteFsDelegate ? remoteFsDelegate.realpath(resolvePath(path)) : (await vfs()).realpath(resolvePath(path));
export const copyFile = async (from: string | URL, to: string | URL, mode = 0): Promise<void> => {
	if (!Number.isInteger(mode) || mode < 0 || (mode & ~constants.COPYFILE_EXCL) !== 0)
		throw Error('ENOSYS: unsupported copyFile flags');
	const source = resolvePath(from);
	const destination = resolvePath(to);
	if (remoteFsDelegate) {
		await remoteFsDelegate.copyFile(source, destination, mode);
		return;
	}
	if (source === destination) throw Error('EINVAL: source and destination are identical');
	if ((await stat(source)).isDirectory()) throw Error('EISDIR: cannot copy a directory as a file');
	const fs = await backend();
	if (mode & constants.COPYFILE_EXCL && (await fs.exists(destination)))
		throw Error('EEXIST: copy destination exists: ' + destination);
	const bytes = await readFile(source);
	await writeFile(destination, bytes, mode & constants.COPYFILE_EXCL ? { flag: 'wx' } : undefined);
};
export interface CpOptions {
	recursive?: boolean;
	force?: boolean;
	errorOnExist?: boolean;
	filter?: (source: string, destination: string) => boolean | Promise<boolean>;
	preserveTimestamps?: boolean;
	mode?: number;
}
export const cp = async (from: string | URL, to: string | URL, options: CpOptions = {}): Promise<void> => {
	const source = resolvePath(from);
	const destination = resolvePath(to);
	if (source === destination) throw Error('EINVAL: source and destination are identical');
	if (destination.startsWith(source.replace(/\/$/, '') + '/'))
		throw Error('EINVAL: destination is inside source directory');
	if (options.preserveTimestamps) throw Error('ENOSYS: preserveTimestamps is unavailable on this filesystem');
	if (
		options.mode !== undefined &&
		(!Number.isInteger(options.mode) || options.mode < 0 || (options.mode & ~constants.COPYFILE_EXCL) !== 0)
	)
		throw Error('ENOSYS: unsupported copy mode');
	const copy = async (left: string, right: string, depth: number): Promise<void> => {
		if (depth > 256) throw Error('ELOOP: maximum directory depth exceeded');
		if (options.filter && !(await options.filter(left, right))) return;
		const info = await stat(left);
		if (info.isDirectory()) {
			if (!options.recursive) throw Error('EISDIR: recursive copy required');
			if (await pathExists(right)) {
				if (!(await stat(right)).isDirectory()) throw Error('ENOTDIR: destination exists as a file');
			} else await mkdir(right, { recursive: true });
			for (const name of await readdir(left))
				await copy(resolvePath(name, left), resolvePath(name, right), depth + 1);
			return;
		}
		if (await pathExists(right)) {
			if ((await stat(right)).isDirectory()) throw Error('EISDIR: destination is a directory');
			if (options.force === false) {
				if (options.errorOnExist) throw Error('EEXIST: destination already exists: ' + right);
				return;
			}
		}
		await copyFile(left, right, options.mode ?? 0);
	};
	await copy(source, destination, 0);
};
export const mkdtemp = async (prefix: string): Promise<string> => {
	for (let i = 0; i < 8; i++) {
		const random = crypto.getRandomValues(new Uint8Array(6));
		const suffix = Array.from(random, (value) => value.toString(16).padStart(2, '0'))
			.join('')
			.slice(0, 6);
		const name = resolvePath(prefix + suffix);
		if (await pathExists(name)) continue;
		await mkdir(name);
		return name;
	}
	throw Error('EEXIST: unable to create a unique temp directory');
};
export const readlink = async (path: string | URL): Promise<string> =>
	remoteFsDelegate ? remoteFsDelegate.readlink(resolvePath(path)) : (await vfs()).readlink(resolvePath(path));
export const symlink = async (target: string, path: string | URL): Promise<void> =>
	remoteFsDelegate ? remoteFsDelegate.symlink(target, resolvePath(path)) : (await vfs()).symlink(target, resolvePath(path));
// The host API acts with the privileges of the kernel. Modes and owners are
// stored in the guest inode journal; there is no host OS uid behind them.
export const chmod = async (path: string | URL, mode: number): Promise<void> => {
	if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new RangeError('Invalid file mode');
	if (remoteFsDelegate) {
		await remoteFsDelegate.chmod(resolvePath(path), mode);
		return;
	}
	await (await vfs()).chmod(resolvePath(path), mode);
};
const unsupported = (operation: string): never => {
	throw Error('ENOSYS: ' + operation + ' is not supported by the Dusk filesystem');
};
const checkId = (id: number): number => {
	if (!Number.isInteger(id) || id < -1 || id > 0xffffffff) throw new RangeError('Invalid uid or gid');
	return id;
};
const timeMs = (value: string | number | Date): number => {
	const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value * 1000 : Date.parse(value);
	if (!Number.isFinite(ms)) throw new TypeError('Invalid time value');
	return ms;
};
export const chown = async (path: string | URL, uid: number, gid: number): Promise<void> =>
	(await vfs()).chown(resolvePath(path), checkId(uid), checkId(gid));
export const lchown = async (path: string | URL, uid: number, gid: number): Promise<void> =>
	(await vfs()).chown(resolvePath(path), checkId(uid), checkId(gid), undefined, false);
// Linux has no lchmod; symlink permission bits are always 0777.
export const lchmod = async (_path: string | URL, _mode: number): Promise<void> => unsupported('lchmod');
export const lutimes = async (
	_path: string | URL,
	_atime: string | number | Date,
	_mtime: string | number | Date
): Promise<void> => unsupported('lutimes');
export const utimes = async (
	path: string | URL,
	atime: string | number | Date,
	mtime: string | number | Date
): Promise<void> => (await vfs()).utimes(resolvePath(path), timeMs(atime), timeMs(mtime));
export const link = async (_existingPath: string | URL, _newPath: string | URL): Promise<void> => unsupported('link');
export interface StatFs {
	type: number;
	bsize: number;
	blocks: number;
	bfree: number;
	bavail: number;
	files: number;
	ffree: number;
}
// Use the caller's actual mount provider. Do not report OPFS capacity for memory.
export const statfs = async (path: string | URL): Promise<StatFs> => {
	const st = await (await vfs()).statfs(resolvePath(path));
	if (st.totalBytes === null || st.freeBytes === null || st.availableBytes === null)
		return unsupported('statfs capacity for ' + st.type);
	const bsize = 4096;
	const magic: Record<string, number> = {opfs:0x4f504653,tmpfs:0x01021994,proc:0x9fa0,sysfs:0x62656572,devtmpfs:0x01021994};
	return {type:magic[st.type] ?? 0,bsize,blocks:Math.floor(st.totalBytes/bsize),
		bfree:Math.floor(st.freeBytes/bsize),bavail:Math.floor(st.availableBytes/bsize),files:0,ffree:0};
};
export const truncate = async (path: string | URL, length = 0): Promise<void> => {
	if (!Number.isSafeInteger(length) || length < 0) throw new RangeError('Invalid file length');
	if (remoteFsDelegate) {
		await remoteFsDelegate.truncate(resolvePath(path), length);
		return;
	}
	const handle = await open(path, 'r+');
	try {
		await handle.truncate(length);
	} finally {
		await handle.close();
	}
};

export interface WatchEvent {
	eventType: 'change' | 'rename';
	filename: string | null;
}
export interface WatchOptions {
	recursive?: boolean;
	signal?: AbortSignal;
}
export const watch = (path: string | URL, options: WatchOptions = {}): AsyncIterableIterator<WatchEvent> => {
	const root = resolvePath(path);
	const events: WatchEvent[] = [];
	const waiters: Array<(event: IteratorResult<WatchEvent>) => void> = [];
	let stopped = false;
	let unsubscribe: (() => void) | undefined;
	const close = (): void => {
		if (stopped) return;
		stopped = true;
		unsubscribe?.();
		options.signal?.removeEventListener('abort', close);
		for (const waiter of waiters.splice(0)) waiter({ done: true, value: undefined });
	};
	const setup = remoteFsDelegate && !remoteFsBackendOverride
		? Promise.resolve()
		: backend()
				.then((fs) => {
			if (stopped) return;
			unsubscribe = fs.subscribe((mutation) => {
				const paths = [mutation.path, mutation.previousPath].filter((value): value is string => !!value);
				if (
					!paths.some(
						(value) =>
							value === root ||
							(options.recursive && value.startsWith(root.replace(/\/$/, '') + '/')) ||
							resolvePath('..', value) === root
					)
				)
					return;
				const event: WatchEvent = {
					eventType: mutation.type === 'write' ? 'change' : 'rename',
					filename:
						mutation.path === root
							? null
							: mutation.path.startsWith(root.replace(/\/$/, '') + '/')
								? mutation.path.slice(root.replace(/\/$/, '').length + 1)
								: (mutation.path.split('/').at(-1) ?? null),
				};
				const waiter = waiters.shift();
				if (waiter) waiter({ done: false, value: event });
				else events.push(event);
			});
		})
		.catch((error) => {
			close();
			throw error;
		});
	if (options.signal?.aborted) close();
	else options.signal?.addEventListener('abort', close, { once: true });
	return {
		[Symbol.asyncIterator]() {
			return this;
		},
		async next() {
			await setup;
			if (events.length) return { done: false, value: events.shift()! };
			if (stopped) return { done: true, value: undefined };
			return new Promise<IteratorResult<WatchEvent>>((resolve) => waiters.push(resolve));
		},
		async return() {
			close();
			return { done: true, value: undefined };
		},
	};
};

export interface GlobOptions {
	cwd?: string;
	withFileTypes?: boolean;
}
export const glob = async function* (
	pattern: string | string[],
	options: GlobOptions = {}
): AsyncGenerator<string | Dirent> {
	const cwd = resolvePath(options.cwd ?? '/home/user/workspace');
	const patterns = Array.isArray(pattern) ? pattern : [pattern];
	const emitted = new Set<string>();
	for (const expression of patterns) {
		const absolute = expression.startsWith('/');
		const segments = expression.split('/').filter(Boolean);
		const start = absolute ? '/' : cwd;
		const escape = (part: string): string => part.replace(/[|\\{}()[\]^$+.]|\*/g, '\\$&');
		const walk = async function* (directory: string, offset: number): AsyncGenerator<string> {
			if (offset === segments.length) {
				if (await pathExists(directory)) yield directory;
				return;
			}
			const part = segments[offset];
			if (part === '**') {
				yield* walk(directory, offset + 1);
				let names: string[];
				try {
					names = await readdir(directory);
				} catch {
					return;
				}
				for (const name of names) {
					const child = resolvePath(name, directory);
					try {
						if ((await stat(child)).isDirectory()) yield* walk(child, offset);
						else if (offset === segments.length - 1) yield child;
					} catch {
						/* a concurrent mutation removed the entry */
					}
				}
				return;
			}
			const hasPattern = /[*?]/.test(part);
			const names = hasPattern ? await readdir(directory).catch(() => [] as string[]) : [part];
			const regexp = new RegExp('^' + escape(part).replace(/\\\*/g, '.*').replace(/\?/g, '.') + '$');
			for (const name of names) {
				if (hasPattern && (!regexp.test(name) || (name.startsWith('.') && !part.startsWith('.')))) continue;
				const child = resolvePath(name, directory);
				if (offset < segments.length - 1) {
					try {
						if ((await stat(child)).isDirectory()) yield* walk(child, offset + 1);
					} catch {
						/* missing path */
					}
				} else if (await pathExists(child)) yield child;
			}
		};
		for await (const found of walk(start, 0)) {
			const relative = absolute ? found : found.startsWith(cwd + '/') ? found.slice(cwd.length + 1) : found;
			if (emitted.has(found)) continue;
			emitted.add(found);
			if (options.withFileTypes) {
				const parts = found.split('/');
				const name = parts.pop() || '/';
				const parentPath = parts.join('/') || '/';
				const info = await stat(found);
				yield {
					name,
					parentPath,
					isFile: () => info.isFile(),
					isDirectory: () => info.isDirectory(),
					isSymbolicLink: () => info.isSymbolicLink(),
				};
			} else yield relative;
		}
	}
};
const flagsToBits = (flags: string): number => {
	switch (flags) {
		case 'r':
			return constants.O_RDONLY;
		case 'r+':
			return constants.O_RDWR;
		case 'w':
			return constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC;
		case 'wx':
			return constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_EXCL;
		case 'w+':
			return constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC;
		case 'a':
			return constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND;
		case 'ax':
			return constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_EXCL;
		case 'a+':
			return constants.O_RDWR | constants.O_CREAT | constants.O_APPEND;
		default:
			throw Error('EINVAL: unsupported open mode ' + flags);
	}
};
export interface FileHandle {
	fd: number;
	read(
		buffer: Uint8Array,
		offset?: number,
		length?: number,
		position?: number | null
	): Promise<{ bytesRead: number; buffer: Uint8Array }>;
	write(
		buffer: FileData,
		offset?: number,
		length?: number,
		position?: number | null
	): Promise<{ bytesWritten: number; buffer: FileData }>;
	readv(buffers: Uint8Array[], position?: number | null): Promise<{ bytesRead: number; buffers: Uint8Array[] }>;
	writev(buffers: Uint8Array[], position?: number | null): Promise<{ bytesWritten: number; buffers: Uint8Array[] }>;
	readFile(options?: FileOptions): Promise<Uint8Array | string>;
	writeFile(data: FileData, options?: FileOptions): Promise<void>;
	appendFile(data: FileData, options?: FileOptions): Promise<void>;
	readableWebStream(): ReadableStream<Uint8Array>;
	truncate(length?: number): Promise<void>;
	stat(): Promise<Stats>;
	sync(): Promise<void>;
	datasync(): Promise<void>;
	close(): Promise<void>;
}
export const open = async (path: string | URL, flags = 'r'): Promise<FileHandle> => {
	const fs = await backend();
	const entry = await fs.openHandle(resolvePath(path), flagsToBits(flags));
	const fd = entry.handle;
	let closed = false;
	let cursor = entry.appendOnly ? entry.size : 0;
	const ensure = (): void => {
		if (closed) throw Error('EBADF: file handle is closed');
	};
	const handle: FileHandle = {
		fd,
		async read(buffer, offset = 0, length = buffer.length - offset, position = null) {
			ensure();
			if (
				!Number.isSafeInteger(offset) ||
				offset < 0 ||
				!Number.isSafeInteger(length) ||
				length < 0 ||
				offset + length > buffer.length
			)
				throw new RangeError('Invalid read buffer range');
			const result = await fs.readHandle(fd, length, position ?? cursor);
			buffer.set(result.bytes, offset);
			if (position == null) cursor += result.bytesRead;
			return { bytesRead: result.bytesRead, buffer };
		},
		async write(buffer, offset = 0, length?, position = null) {
			ensure();
			const input = toBytes(buffer);
			const count = length ?? input.length - offset;
			if (
				!Number.isSafeInteger(offset) ||
				offset < 0 ||
				!Number.isSafeInteger(count) ||
				count < 0 ||
				offset + count > input.length
			)
				throw new RangeError('Invalid write buffer range');
			const bytes = input.subarray(offset, offset + count);
			const result = await fs.writeHandle(fd, bytes, position ?? cursor);
			if (position == null) cursor += result.bytesWritten;
			return { bytesWritten: result.bytesWritten, buffer };
		},
		async readv(buffers, position = null) {
			ensure();
			let bytesRead = 0;
			for (const buffer of buffers) {
				const result = await handle.read(
					buffer,
					0,
					buffer.length,
					position === null ? null : position + bytesRead
				);
				bytesRead += result.bytesRead;
				if (result.bytesRead < buffer.length) break;
			}
			return { bytesRead, buffers };
		},
		async writev(buffers, position = null) {
			ensure();
			let bytesWritten = 0;
			for (const buffer of buffers) {
				const result = await handle.write(
					buffer,
					0,
					buffer.length,
					position === null ? null : position + bytesWritten
				);
				bytesWritten += result.bytesWritten;
				if (result.bytesWritten < buffer.length) break;
			}
			return { bytesWritten, buffers };
		},
		async readFile(options) {
			ensure();
			const info = await fs.fstatHandle(fd);
			const result = await fs.readHandle(fd, Math.max(0, info.size - cursor), cursor);
			cursor += result.bytesRead;
			const requested = encoding(options);
			return requested ? fromBytes(result.bytes, requested) : result.bytes;
		},
		async writeFile(data, options) {
			ensure();
			const result = await fs.writeHandle(fd, toBytes(data, encoding(options)), cursor);
			cursor += result.bytesWritten;
		},
		async appendFile(data, options) {
			ensure();
			const info = await fs.fstatHandle(fd);
			const bytes = toBytes(data, encoding(options));
			await fs.writeHandle(fd, bytes, info.size);
			cursor = info.size + bytes.length;
		},
		readableWebStream() {
			ensure();
			return new ReadableStream<Uint8Array>({
				async pull(controller) {
					try {
						const chunk = new Uint8Array(65536);
						const { bytesRead } = await handle.read(chunk);
						if (bytesRead) controller.enqueue(chunk.subarray(0, bytesRead));
						if (bytesRead < chunk.length) controller.close();
					} catch (error) {
						controller.error(error);
					}
				},
			});
		},
		async truncate(length = 0) {
			ensure();
			if (!Number.isSafeInteger(length) || length < 0) throw new RangeError('Invalid file length');
			await fs.ftruncateHandle(fd, length);
		},
		async stat() {
			ensure();
			return wrapStat(await fs.fstatHandle(fd));
		},
		async sync() {
			ensure();
			await fs.fsyncHandle(fd);
		},
		async datasync() {
			ensure();
			await fs.fsyncHandle(fd);
		},
		async close() {
			if (closed) return;
			closed = true;
			await fs.closeHandle(fd);
		},
	};
	return handle;
};
export const fsPromises = {
	readFile,
	writeFile,
	appendFile,
	readdir,
	opendir,
	mkdir,
	rm,
	unlink,
	rmdir,
	rename,
	stat,
	lstat,
	statfs,
	access,
	realpath,
	copyFile,
	cp,
	mkdtemp,
	open,
	symlink,
	readlink,
	chmod,
	chown,
	lchmod,
	lchown,
	link,
	truncate,
	utimes,
	lutimes,
	glob,
	watch,
	constants,
};
