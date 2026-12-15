// Node.js built-in module shims for executing bundled Electron main.js archives in the browser.
import type { AsarArchive } from './asar';
import { createNativeModuleShims } from './nativeModuleShims';
import { wispFetch } from './wispNet';
import type { StompVMInterface } from '../runtime/stompRealmAdapter';

export interface NodeShimsOptions {
	appId: string;
	appPath: string;
	asar: AsarArchive;
	platform?: 'linux' | 'win32';
	env?: Record<string, string>;
	argv?: string[];
	openExternal?: (url: string) => Promise<void> | void;
	requireResolver?: (id: string, fromPath?: string) => unknown;
	stompVM?: StompVMInterface;
}

export interface NodeProcessShim {
	platform: string;
	arch: string;
	version: string;
	versions: Record<string, string>;
	env: Record<string, string>;
	argv: string[];
	execPath: string;
	resourcesPath: string;
	type: string;
	browser: boolean;
	pid: number;
	ppid: number;
	argv0: string;
	execArgv: string[];
	title: string;
	release: { name: string };
	config: Record<string, unknown>;
	features: Record<string, boolean>;
	isMainThread: boolean;
	defaultApp: boolean;
	mas: boolean;
	windowsStore: boolean;
	noAsar: boolean;
	sandboxed: boolean;
	contextIsolated: boolean;
	noDeprecation?: boolean;
	throwDeprecation?: boolean;
	traceDeprecation?: boolean;
	getSystemVersion(): string;
	getCreationTime(): number;
	getCPUUsage(): { percentCPUUsage: number; idleWakeupsPerSecond: number };
	getHeapStatistics(): Record<string, number>;
	getBlinkMemoryInfo(): Record<string, number>;
	getProcessMemoryInfo(): Promise<Record<string, number>>;
	getSystemMemoryInfo(): Record<string, number>;
	cwd(): string;
	chdir(dir: string): void;
	getuid(): number;
	getgid(): number;
	geteuid(): number;
	getegid(): number;
	uptime(): number;
	hrtime: ((time?: [number, number]) => [number, number]) & { bigint(): bigint };
	memoryUsage: (() => { rss: number; heapTotal: number; heapUsed: number; external: number; arrayBuffers: number }) & {
		rss(): number;
	};
	cpuUsage(): { user: number; system: number };
	umask(mask?: number): number;
	kill(pid: number, signal?: string | number): boolean;
	abort(): void;
	getBuiltinModule(id: string): unknown | undefined;
	setUncaughtExceptionCaptureCallback(fn: ((err: Error) => void) | null): void;
	hasUncaughtExceptionCaptureCallback(): boolean;
	nextTick(cb: (...args: unknown[]) => void, ...args: unknown[]): void;
	emitWarning(warning: string | Error): void;
	exit(code?: number): void;
	reallyExit(code?: number): void;
	on(event: string, listener: (...args: unknown[]) => void): NodeProcessShim;
	once(event: string, listener: (...args: unknown[]) => void): NodeProcessShim;
	off(event: string, listener: (...args: unknown[]) => void): NodeProcessShim;
	removeListener(event: string, listener: (...args: unknown[]) => void): NodeProcessShim;
	removeAllListeners(event?: string): NodeProcessShim;
	listeners(event: string): Array<(...args: unknown[]) => void>;
	listenerCount(event: string): number;
	emit(event: string, ...args: unknown[]): boolean;
	stdin: { isTTY: boolean; resume(): void; pause(): void; on(ev: string, fn: (...args: unknown[]) => void): unknown };
	stdout: { write(chunk: unknown): boolean; isTTY: boolean };
	stderr: { write(chunk: unknown): boolean; isTTY: boolean };
}

export interface NodeShimRegistry {
	modules: Record<string, unknown>;
	process: NodeProcessShim;
	Buffer: typeof BufferShim;
	EventEmitter: typeof EventEmitterShim;
	fs: FsShim;
	resolveBuiltin(id: string): unknown | undefined;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

export class EventEmitterShim {
	private _events = new Map<string | symbol, Array<{ fn: (...args: unknown[]) => void; once: boolean }>>();
	private _maxListeners = 30;

	public setMaxListeners(n: number): this {
		this._maxListeners = n;
		return this;
	}

	public getMaxListeners(): number {
		return this._maxListeners;
	}

	public on(event: string | symbol, listener: (...args: unknown[]) => void): this {
		if (!(this._events instanceof Map)) {
			this._events = new Map();
		}
		let list = this._events.get(event);
		if (!list) {
			list = [];
			this._events.set(event, list);
		}
		list.push({ fn: listener, once: false });
		return this;
	}

	public addListener(event: string | symbol, listener: (...args: unknown[]) => void): this {
		if (!(this._events instanceof Map)) {
			this._events = new Map();
		}
		let list = this._events.get(event);
		if (!list) {
			list = [];
			this._events.set(event, list);
		}
		list.push({ fn: listener, once: false });
		return this;
	}

	public prependListener(event: string | symbol, listener: (...args: unknown[]) => void): this {
		let list = this._events.get(event);
		if (!list) {
			list = [];
			this._events.set(event, list);
		}
		list.unshift({ fn: listener, once: false });
		return this;
	}

	public once(event: string | symbol, listener: (...args: unknown[]) => void): this {
		let list = this._events.get(event);
		if (!list) {
			list = [];
			this._events.set(event, list);
		}
		list.push({ fn: listener, once: true });
		return this;
	}

	public prependOnceListener(event: string | symbol, listener: (...args: unknown[]) => void): this {
		let list = this._events.get(event);
		if (!list) {
			list = [];
			this._events.set(event, list);
		}
		list.unshift({ fn: listener, once: true });
		return this;
	}

	public off(event: string | symbol, listener: (...args: unknown[]) => void): this {
		return this.removeListener(event, listener);
	}

	public removeListener(event: string | symbol, listener: (...args: unknown[]) => void): this {
		const list = this._events.get(event);
		if (!list) return this;
		const idx = list.findIndex((item) => item.fn === listener);
		if (idx !== -1) list.splice(idx, 1);
		if (list.length === 0) this._events.delete(event);
		return this;
	}

	public removeAllListeners(event?: string | symbol): this {
		if (event === undefined) {
			this._events.clear();
		} else {
			this._events.delete(event);
		}
		return this;
	}

	public emit(event: string | symbol, ...args: unknown[]): boolean {
		const list = this._events.get(event);
		if (!list || list.length === 0) return false;
		const snapshot = [...list];
		for (const item of snapshot) {
			if (item.once) {
				this.removeListener(event, item.fn);
			}
			item.fn.apply(this, args);
		}
		return true;
	}

	public listeners(event: string | symbol): Array<(...args: unknown[]) => void> {
		const list = this._events.get(event);
		return list ? list.map((item) => item.fn) : [];
	}

	public rawListeners(event: string | symbol): Array<(...args: unknown[]) => void> {
		return this.listeners(event);
	}

	public listenerCount(event: string | symbol): number {
		return this._events.get(event)?.length ?? 0;
	}

	public eventNames(): Array<string | symbol> {
		return [...this._events.keys()];
	}
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return typeof btoa === 'function' ? btoa(binary) : '';
}

function base64ToBytes(b64: string): Uint8Array {
	const clean = b64.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
	const padded = clean.padEnd(Math.ceil(clean.length / 4) * 4, '=');
	const binary = typeof atob === 'function' ? atob(padded) : '';
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

function bytesToHex(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i].toString(16).padStart(2, '0');
	}
	return out;
}

function hexToBytes(hex: string): Uint8Array {
	const clean = hex.replace(/[^0-9a-fA-F]/g, '');
	const len = Math.floor(clean.length / 2);
	const out = new Uint8Array(len);
	for (let i = 0; i < len; i++) {
		out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

export class BufferShim extends Uint8Array {
	public static isBuffer(obj: unknown): obj is BufferShim {
		return obj instanceof BufferShim;
	}

	public static override from(
		value: unknown,
		encodingOrOffset?: unknown,
		length?: unknown
	): BufferShim {
		if (typeof value === 'string') {
			const enc = (typeof encodingOrOffset === 'string' ? encodingOrOffset : 'utf8').toLowerCase();
			let bytes: Uint8Array;
			if (enc === 'base64' || enc === 'base64url') {
				bytes = base64ToBytes(value);
			} else if (enc === 'hex') {
				bytes = hexToBytes(value);
			} else if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') {
				bytes = new Uint8Array(value.length);
				for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i) & 0xff;
			} else {
				bytes = textEncoder.encode(value);
			}
			const buf = new BufferShim(bytes.length);
			buf.set(bytes);
			return buf;
		}
		if (value instanceof ArrayBuffer) {
			const offset = typeof encodingOrOffset === 'number' ? encodingOrOffset : 0;
			const len = typeof length === 'number' ? length : undefined;
			const slice = new Uint8Array(value, offset, len);
			const buf = new BufferShim(slice.length);
			buf.set(slice);
			return buf;
		}
		if (ArrayBuffer.isView(value)) {
			const slice = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
			const buf = new BufferShim(slice.length);
			buf.set(slice);
			return buf;
		}
		const arr = Array.from(value as ArrayLike<number> | Iterable<number>);
		const buf = new BufferShim(arr.length);
		buf.set(arr);
		return buf;
	}

	public static alloc(size: number, fill?: number | string): BufferShim {
		const buf = new BufferShim(Math.max(0, size));
		if (typeof fill === 'number') {
			buf.fill(fill & 0xff);
		} else if (typeof fill === 'string' && fill.length > 0) {
			const bytes = textEncoder.encode(fill);
			for (let i = 0; i < buf.length; i++) {
				buf[i] = bytes[i % bytes.length];
			}
		}
		return buf;
	}

	public static allocUnsafe(size: number): BufferShim {
		return new BufferShim(Math.max(0, size));
	}

	public static concat(list: ReadonlyArray<Uint8Array>, totalLength?: number): BufferShim {
		const len = totalLength ?? list.reduce((acc, item) => acc + item.byteLength, 0);
		const out = new BufferShim(len);
		let offset = 0;
		for (const item of list) {
			if (offset >= len) break;
			const take = Math.min(item.byteLength, len - offset);
			out.set(item.subarray(0, take), offset);
			offset += take;
		}
		return out;
	}

	public static byteLength(value: string | ArrayBufferView | ArrayBuffer, encoding = 'utf8'): number {
		if (typeof value === 'string') {
			return BufferShim.from(value, encoding).byteLength;
		}
		return value.byteLength;
	}

	public static compare(a: Uint8Array, b: Uint8Array): number {
		const len = Math.min(a.length, b.length);
		for (let i = 0; i < len; i++) {
			if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
		}
		return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
	}

	public override toString(encoding = 'utf8', start = 0, end = this.length): string {
		const slice = this.subarray(start, end);
		const enc = encoding.toLowerCase();
		if (enc === 'hex') return bytesToHex(slice);
		if (enc === 'base64') return bytesToBase64(slice);
		if (enc === 'base64url') {
			return bytesToBase64(slice).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
		}
		if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') {
			let out = '';
			for (let i = 0; i < slice.length; i++) out += String.fromCharCode(slice[i]);
			return out;
		}
		return textDecoder.decode(slice);
	}

	public write(str: string, offset = 0, length?: number, encoding = 'utf8'): number {
		const bytes = BufferShim.from(str, encoding);
		const max = Math.min(bytes.length, length ?? this.length - offset, this.length - offset);
		if (max <= 0) return 0;
		this.set(bytes.subarray(0, max), offset);
		return max;
	}

	public copy(target: Uint8Array, targetStart = 0, sourceStart = 0, sourceEnd = this.length): number {
		const slice = this.subarray(sourceStart, sourceEnd);
		const count = Math.min(slice.length, target.length - targetStart);
		if (count <= 0) return 0;
		target.set(slice.subarray(0, count), targetStart);
		return count;
	}

	public equals(other: Uint8Array): boolean {
		return BufferShim.compare(this, other) === 0;
	}

	public readUInt8(offset = 0): number {
		return this[offset];
	}

	public readUInt16BE(offset = 0): number {
		return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint16(offset, false);
	}

	public readUInt16LE(offset = 0): number {
		return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint16(offset, true);
	}

	public readUInt32BE(offset = 0): number {
		return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint32(offset, false);
	}

	public readUInt32LE(offset = 0): number {
		return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint32(offset, true);
	}

	public readInt32BE(offset = 0): number {
		return new DataView(this.buffer, this.byteOffset, this.byteLength).getInt32(offset, false);
	}

	public readInt32LE(offset = 0): number {
		return new DataView(this.buffer, this.byteOffset, this.byteLength).getInt32(offset, true);
	}

	public writeUInt8(value: number, offset = 0): number {
		this[offset] = value & 0xff;
		return offset + 1;
	}

	public writeUInt16BE(value: number, offset = 0): number {
		new DataView(this.buffer, this.byteOffset, this.byteLength).setUint16(offset, value, false);
		return offset + 2;
	}

	public writeUInt16LE(value: number, offset = 0): number {
		new DataView(this.buffer, this.byteOffset, this.byteLength).setUint16(offset, value, true);
		return offset + 2;
	}

	public writeUInt32BE(value: number, offset = 0): number {
		new DataView(this.buffer, this.byteOffset, this.byteLength).setUint32(offset, value, false);
		return offset + 4;
	}

	public writeUInt32LE(value: number, offset = 0): number {
		new DataView(this.buffer, this.byteOffset, this.byteLength).setUint32(offset, value, true);
		return offset + 4;
	}
}

// POSIX path implementation
function normalizePosix(raw: string): string {
	if (!raw) return '.';
	const replaced = raw.replace(/\\/g, '/');
	const isAbs = replaced.startsWith('/');
	const trailingSlash = replaced.endsWith('/') && replaced.length > 1;
	const parts: string[] = [];
	for (const seg of replaced.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') {
			if (parts.length > 0 && parts[parts.length - 1] !== '..') {
				parts.pop();
			} else if (!isAbs) {
				parts.push('..');
			}
		} else {
			parts.push(seg);
		}
	}
	let res = (isAbs ? '/' : '') + parts.join('/');
	if (!res) res = isAbs ? '/' : '.';
	if (trailingSlash && res !== '/' && !res.endsWith('/')) res += '/';
	return res;
}

function joinPosix(...segments: string[]): string {
	const filtered = segments.filter((s) => typeof s === 'string' && s.length > 0);
	if (filtered.length === 0) return '.';
	return normalizePosix(filtered.join('/'));
}

function resolvePosix(cwd: () => string, ...segments: string[]): string {
	let resolved = '';
	for (let i = segments.length - 1; i >= 0; i--) {
		const seg = segments[i];
		if (!seg) continue;
		resolved = resolved ? `${seg}/${resolved}` : seg;
		if (seg.startsWith('/')) break;
	}
	if (!resolved.startsWith('/')) {
		resolved = `${cwd()}/${resolved}`;
	}
	const norm = normalizePosix(resolved);
	return norm.length > 1 && norm.endsWith('/') ? norm.slice(0, -1) : norm;
}

function dirnamePosix(p: string): string {
	const norm = p.replace(/\\/g, '/');
	if (!norm) return '.';
	const trimmed = norm.length > 1 && norm.endsWith('/') ? norm.slice(0, -1) : norm;
	const idx = trimmed.lastIndexOf('/');
	if (idx === -1) return '.';
	if (idx === 0) return '/';
	return trimmed.slice(0, idx);
}

function basenamePosix(p: string, ext?: string): string {
	const norm = p.replace(/\\/g, '/');
	const trimmed = norm.length > 1 && norm.endsWith('/') ? norm.slice(0, -1) : norm;
	const idx = trimmed.lastIndexOf('/');
	let base = idx === -1 ? trimmed : trimmed.slice(idx + 1);
	if (ext && base.endsWith(ext)) {
		base = base.slice(0, base.length - ext.length);
	}
	return base;
}

function extnamePosix(p: string): string {
	const base = basenamePosix(p);
	const idx = base.lastIndexOf('.');
	if (idx <= 0) return '';
	return base.slice(idx);
}

function relativePosix(cwd: () => string, from: string, to: string): string {
	const f = resolvePosix(cwd, from).split('/').filter(Boolean);
	const t = resolvePosix(cwd, to).split('/').filter(Boolean);
	let i = 0;
	while (i < f.length && i < t.length && f[i] === t[i]) i++;
	const ups = new Array<string>(f.length - i).fill('..');
	return [...ups, ...t.slice(i)].join('/');
}

function createPathModule(cwd: () => string): Record<string, unknown> {
	const mod: Record<string, unknown> = {
		sep: '/',
		delimiter: ':',
		normalize: normalizePosix,
		join: joinPosix,
		resolve: (...segs: string[]) => resolvePosix(cwd, ...segs),
		isAbsolute: (p: string) => typeof p === 'string' && p.replace(/\\/g, '/').startsWith('/'),
		relative: (from: string, to: string) => relativePosix(cwd, from, to),
		dirname: dirnamePosix,
		basename: basenamePosix,
		extname: extnamePosix,
		parse: (p: string) => {
			const dir = dirnamePosix(p);
			const base = basenamePosix(p);
			const ext = extnamePosix(base);
			const name = ext ? base.slice(0, -ext.length) : base;
			const root = p.startsWith('/') ? '/' : '';
			return { root, dir, base, ext, name };
		},
		format: (obj: { root?: string; dir?: string; base?: string; name?: string; ext?: string }) => {
			const dir = obj.dir || obj.root || '';
			const base = obj.base || `${obj.name ?? ''}${obj.ext ?? ''}`;
			if (!dir) return base;
			return dir.endsWith('/') ? `${dir}${base}` : `${dir}/${base}`;
		},
	};
	mod.posix = mod;
	mod.win32 = mod;
	return mod;
}

// Overlay + ASAR virtual filesystem
interface OverlayStat {
	size: number;
	mtimeMs: number;
	atimeMs: number;
	ctimeMs: number;
	birthtimeMs: number;
	mtime: Date;
	atime: Date;
	ctime: Date;
	birthtime: Date;
	mode: number;
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
	isFIFO(): boolean;
	isSocket(): boolean;
	isBlockDevice(): boolean;
	isCharacterDevice(): boolean;
}

export interface FsShim {
	existsSync(p: string | URL): boolean;
	readFileSync(p: string | URL, options?: string | { encoding?: string | null }): string | BufferShim;
	writeFileSync(p: string | URL, data: string | Uint8Array): void;
	appendFileSync(p: string | URL, data: string | Uint8Array): void;
	mkdirSync(p: string | URL, options?: { recursive?: boolean } | number): string | undefined;
	readdirSync(p: string | URL, options?: { withFileTypes?: boolean } | string): unknown[];
	statSync(p: string | URL): OverlayStat;
	lstatSync(p: string | URL): OverlayStat;
	realpathSync: ((p: string | URL) => string) & { native: (p: string | URL) => string };
	realpath: ((p: string | URL, optOrCb: unknown, cb?: unknown) => void) & {
		native: (p: string | URL, optOrCb: unknown, cb?: unknown) => void;
	};
	ReadStream: typeof ReadableShim;
	WriteStream: typeof WritableShim;
	unlinkSync(p: string | URL): void;
	rmSync(p: string | URL, options?: { recursive?: boolean; force?: boolean }): void;
	rmdirSync(p: string | URL, options?: { recursive?: boolean }): void;
	renameSync(oldPath: string | URL, newPath: string | URL): void;
	copyFileSync(src: string | URL, dest: string | URL): void;
	accessSync(p: string | URL, mode?: number): void;
	chmodSync(p: string | URL, mode: number): void;
	watch(p: string | URL): EventEmitterShim & { close(): void };
	watchFile(): void;
	unwatchFile(): void;
	createReadStream(p: string | URL): ReadableShim;
	createWriteStream(p: string | URL): WritableShim;
	readFile(p: string | URL, optOrCb: unknown, cb?: unknown): void;
	writeFile(p: string | URL, data: string | Uint8Array, optOrCb: unknown, cb?: unknown): void;
	stat(p: string | URL, cb: (err: Error | null, stat?: OverlayStat) => void): void;
	lstat(p: string | URL, cb: (err: Error | null, stat?: OverlayStat) => void): void;
	readdir(p: string | URL, optOrCb: unknown, cb?: unknown): void;
	mkdir(p: string | URL, optOrCb: unknown, cb?: unknown): void;
	access(p: string | URL, modeOrCb: unknown, cb?: unknown): void;
	unlink(p: string | URL, cb: (err: Error | null) => void): void;
	rm(p: string | URL, optOrCb: unknown, cb?: unknown): void;
	copyFile(src: string | URL, dest: string | URL, cb: (err: Error | null) => void): void;
	rename(oldPath: string | URL, newPath: string | URL, cb: (err: Error | null) => void): void;
	openSync(p: string | URL, flags?: string | number, mode?: number): number;
	closeSync(fd: number): void;
	readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number;
	writeSync(fd: number, buffer: Uint8Array | string, offset?: number, length?: number, position?: number | null): number;
	fstatSync(fd: number): OverlayStat;
	fsyncSync(fd: number): void;
	fdatasyncSync(fd: number): void;
	open(p: string | URL, flagsOrCb: unknown, modeOrCb?: unknown, cb?: unknown): void;
	close(fd: number, cb?: (err: Error | null) => void): void;
	read(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null, cb?: (err: Error | null, bytesRead?: number, buffer?: Uint8Array) => void): void;
	write(fd: number, buffer: Uint8Array | string, offsetOrPosOrCb?: unknown, lengthOrEncOrCb?: unknown, posOrCb?: unknown, cb?: unknown): void;
	fstat(fd: number, cb: (err: Error | null, stat?: OverlayStat) => void): void;
	fsync(fd: number, cb?: (err: Error | null) => void): void;
	fdatasync(fd: number, cb?: (err: Error | null) => void): void;
	constants: Record<string, number>;
	promises: Record<string, unknown>;
}

const ERRNO_CODES: Record<string, number> = {
	ENOENT: -2,
	EBADF: -9,
	EACCES: -13,
	EEXIST: -17,
	ENOTDIR: -20,
	EISDIR: -21,
	EINVAL: -22,
	ENOTEMPTY: -39,
};

class FsErrnoError extends Error {
	public readonly code: string;
	public readonly errno: number;
	public readonly path: string;

	public constructor(code: string, message: string, target: string) {
		super(`${code}: ${message}, '${target}'`);
		this.code = code;
		this.errno = ERRNO_CODES[code] ?? -1;
		this.path = target;
	}
}

function makeStat(size: number, isDir: boolean, isSymlink = false, mtimeMs = Date.now()): OverlayStat {
	const d = new Date(mtimeMs);
	return {
		size,
		mtimeMs,
		atimeMs: mtimeMs,
		ctimeMs: mtimeMs,
		birthtimeMs: mtimeMs,
		mtime: d,
		atime: d,
		ctime: d,
		birthtime: d,
		mode: isDir ? 0o040755 : 0o100644,
		isFile: () => !isDir && !isSymlink,
		isDirectory: () => isDir,
		isSymbolicLink: () => isSymlink,
		isFIFO: () => false,
		isSocket: () => false,
		isBlockDevice: () => false,
		isCharacterDevice: () => false,
	};
}

// Stream shims
class StreamShim extends EventEmitterShim {
	public pipe<T extends WritableShim>(dest: T): T {
		this.on('data', (chunk) => {
			dest.write(chunk as Uint8Array | string);
		});
		this.on('end', () => {
			dest.end();
		});
		return dest;
	}
}

class ReadableShim extends StreamShim {
	public readable = true;
	public destroyed = false;

	public push(chunk: unknown): boolean {
		if (chunk === null) {
			this.emit('end');
			return false;
		}
		this.emit('data', chunk);
		return true;
	}

	public read(): null {
		return null;
	}

	public resume(): this {
		return this;
	}

	public pause(): this {
		return this;
	}

	public destroy(err?: Error): this {
		this.destroyed = true;
		if (err) this.emit('error', err);
		this.emit('close');
		return this;
	}

	public static from(iterable: Iterable<unknown> | AsyncIterable<unknown>): ReadableShim {
		const r = new ReadableShim();
		queueMicrotask(async () => {
			try {
				if (Symbol.asyncIterator in iterable) {
					for await (const chunk of iterable as AsyncIterable<unknown>) {
						r.emit('data', chunk);
					}
				} else {
					for (const chunk of iterable as Iterable<unknown>) {
						r.emit('data', chunk);
					}
				}
				r.emit('end');
			} catch (err) {
				r.emit('error', err);
			}
		});
		return r;
	}

	public static fromWeb(webStream: ReadableStream<Uint8Array>): ReadableShim {
		const r = new ReadableShim();
		queueMicrotask(async () => {
			try {
				const reader = webStream.getReader();
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					if (value) r.emit('data', BufferShim.from(value));
				}
				r.emit('end');
				r.emit('close');
			} catch (err) {
				r.emit('error', err);
			}
		});
		return r;
	}
}

class WritableShim extends StreamShim {
	public writable = true;
	public destroyed = false;

	public write(_chunk: unknown, _encodingOrCb?: unknown, cb?: () => void): boolean {
		const done = typeof _encodingOrCb === 'function' ? (_encodingOrCb as () => void) : cb;
		if (done) queueMicrotask(done);
		return true;
	}

	public end(chunk?: unknown, _encodingOrCb?: unknown, cb?: () => void): this {
		if (chunk !== undefined && typeof chunk !== 'function') {
			this.write(chunk);
		}
		const done =
			typeof chunk === 'function'
				? (chunk as () => void)
				: typeof _encodingOrCb === 'function'
					? (_encodingOrCb as () => void)
					: cb;
		this.emit('finish');
		this.emit('close');
		if (done) queueMicrotask(done);
		return this;
	}

	public destroy(err?: Error): this {
		this.destroyed = true;
		if (err) this.emit('error', err);
		this.emit('close');
		return this;
	}
}

class DuplexShim extends ReadableShim {
	public writable = true;

	public write(_chunk: unknown, _encodingOrCb?: unknown, cb?: () => void): boolean {
		const done = typeof _encodingOrCb === 'function' ? (_encodingOrCb as () => void) : cb;
		if (done) queueMicrotask(done);
		return true;
	}

	public end(chunk?: unknown, _encodingOrCb?: unknown, cb?: () => void): this {
		if (chunk !== undefined && typeof chunk !== 'function') {
			this.write(chunk);
		}
		const done =
			typeof chunk === 'function'
				? (chunk as () => void)
				: typeof _encodingOrCb === 'function'
					? (_encodingOrCb as () => void)
					: cb;
		this.emit('finish');
		this.emit('end');
		this.emit('close');
		if (done) queueMicrotask(done);
		return this;
	}
}

class TransformShim extends DuplexShim {
	public override write(chunk: unknown, _encodingOrCb?: unknown, cb?: () => void): boolean {
		this.emit('data', chunk);
		const done = typeof _encodingOrCb === 'function' ? (_encodingOrCb as () => void) : cb;
		if (done) queueMicrotask(done);
		return true;
	}
}

function createFsModule(options: NodeShimsOptions, cwd: () => string): FsShim {
	const normalizedAppPath = normalizePosix(options.appPath).replace(/\/+$/, '');
	const storageKey = `vibeos:electron-fs:${options.appId}`;

	const files = new Map<string, Uint8Array>();
	const dirs = new Set<string>([
		'/',
		'/home',
		'/home/user',
		'/home/user/.config',
		`/home/user/.config/${options.appId}`,
		'/home/user/Desktop',
		'/home/user/Documents',
		'/home/user/Downloads',
		'/tmp',
		'/opt',
		`/opt/${options.appId}`,
		`/opt/${options.appId}/resources`,
	]);

	// Hydrate persisted small config files from localStorage if available.
	try {
		if (typeof localStorage !== 'undefined') {
			const raw = localStorage.getItem(storageKey);
			if (raw) {
				const parsed = JSON.parse(raw) as { files?: Record<string, string>; dirs?: string[] };
				if (Array.isArray(parsed.dirs)) {
					for (const d of parsed.dirs) dirs.add(d);
				}
				if (parsed.files && typeof parsed.files === 'object') {
					for (const [k, v] of Object.entries(parsed.files)) {
						files.set(k, base64ToBytes(v));
					}
				}
			}
		}
	} catch {
		// Ignore localStorage parse/access failures.
	}

	const persistOverlay = (): void => {
		try {
			if (typeof localStorage === 'undefined') return;
			const serializedFiles: Record<string, string> = {};
			let totalBytes = 0;
			for (const [k, v] of files.entries()) {
				// Avoid filling localStorage with large binary caches.
				if (v.byteLength > 256 * 1024 || totalBytes > 1024 * 1024) continue;
				serializedFiles[k] = bytesToBase64(v);
				totalBytes += v.byteLength;
			}
			localStorage.setItem(
				storageKey,
				JSON.stringify({
					dirs: [...dirs],
					files: serializedFiles,
				})
			);
		} catch {
			// Ignore quota errors.
		}
	};

	let nextFd = 10;
	const openFds = new Map<number, { path: string; position: number; flags: string }>();

	const toPath = (p: string | URL | number): string => {
		if (typeof p === 'number') {
			const fdEntry = openFds.get(p);
			if (fdEntry) return fdEntry.path;
		}
		let s: string;
		if (p instanceof URL) {
			s = decodeURIComponent(p.pathname);
		} else if (typeof p === 'string') {
			s = p.startsWith('file://') ? decodeURIComponent(new URL(p).pathname) : p;
		} else {
			s = String(p);
		}
		const home = '/home/user';
		if (s === '~') s = home;
		else if (s.startsWith('~/')) s = `${home}/${s.slice(2)}`;
		return resolvePosix(cwd, s);
	};

	type RemoteFsShim = {
		stat(path: string): Promise<{ size: number; isDirectory: boolean; isSymbolicLink?: boolean; mtimeMs?: number }>;
		lstat(path: string): Promise<{ size: number; isDirectory: boolean; isSymbolicLink?: boolean; mtimeMs?: number }>;
		readdir(path: string, options?: { withFileTypes?: boolean }): Promise<Array<string | { name: string; isDirectory: boolean; isSymbolicLink?: boolean }>>;
		readFile(path: string): Promise<Uint8Array>;
		writeFile(path: string, data: Uint8Array | string): Promise<void>;
		appendFile(path: string, data: Uint8Array | string): Promise<void>;
		mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
		rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
		unlink(path: string): Promise<void>;
		rmdir(path: string, options?: { recursive?: boolean }): Promise<void>;
		rename(from: string, to: string): Promise<void>;
		realpath(path: string): Promise<string>;
		access(path: string, mode?: number): Promise<void>;
		copyFile(from: string, to: string): Promise<void>;
	};

	const getRemoteFs = (): RemoteFsShim | null => {
		const bridge = (globalThis as unknown as { __vibeosIdeHostBridge?: { fs?: RemoteFsShim } }).__vibeosIdeHostBridge;
		return bridge?.fs ?? null;
	};

	const cacheRemoteStat = (abs: string, st: { size: number; isDirectory: boolean; isSymbolicLink?: boolean }): OverlayStat => {
		if (st.isDirectory) {
			dirs.add(abs);
			ensureParentDirs(abs);
		}
		return makeStat(st.size ?? 0, Boolean(st.isDirectory), Boolean(st.isSymbolicLink));
	};

	const asarRelPath = (absPath: string): string | null => {
		if (absPath === normalizedAppPath) return '';
		if (absPath.startsWith(`${normalizedAppPath}/`)) {
			return absPath.slice(normalizedAppPath.length + 1);
		}
		return null;
	};

	const ensureParentDirs = (absPath: string): void => {
		const parts = absPath.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += `/${parts[i]}`;
			dirs.add(cur);
		}
	};

	const existsSync = (p: string | URL): boolean => {
		const abs = toPath(p);
		if (files.has(abs) || dirs.has(abs)) return true;
		const rel = asarRelPath(abs);
		if (rel !== null) {
			return options.asar.exists(rel);
		}
		return false;
	};

	const statSync = (p: string | URL): OverlayStat => {
		const abs = toPath(p);
		if (files.has(abs)) {
			return makeStat(files.get(abs)!.byteLength, false);
		}
		if (dirs.has(abs)) {
			return makeStat(0, true);
		}
		const rel = asarRelPath(abs);
		if (rel !== null && options.asar.exists(rel)) {
			const s = options.asar.stat(rel);
			return makeStat(s.size, s.isDirectory(), s.isSymbolicLink());
		}
		throw new FsErrnoError('ENOENT', 'no such file or directory', abs);
	};

	const readFileSync = (
		p: string | URL,
		readOpts?: string | { encoding?: string | null }
	): string | BufferShim => {
		const abs = toPath(p);
		const encoding = typeof readOpts === 'string' ? readOpts : readOpts?.encoding ?? null;
		let bytes: Uint8Array | null = null;
		if (files.has(abs)) {
			bytes = files.get(abs)!;
		} else if (dirs.has(abs)) {
			throw new FsErrnoError('EISDIR', 'illegal operation on a directory', abs);
		} else {
			const rel = asarRelPath(abs);
			if (rel !== null && options.asar.exists(rel)) {
				if (options.asar.stat(rel).isDirectory()) {
					throw new FsErrnoError('EISDIR', 'illegal operation on a directory', abs);
				}
				bytes = options.asar.readFile(rel);
			}
		}
		if (bytes === null) {
			throw new FsErrnoError('ENOENT', 'no such file or directory', abs);
		}
		const buf = BufferShim.from(bytes);
		return encoding ? buf.toString(encoding) : buf;
	};

	const writeFileSync = (p: string | URL, data: string | Uint8Array): void => {
		const abs = toPath(p);
		ensureParentDirs(abs);
		const bytes = typeof data === 'string' ? textEncoder.encode(data) : new Uint8Array(data);
		files.set(abs, bytes);
		persistOverlay();
	};

	const appendFileSync = (p: string | URL, data: string | Uint8Array): void => {
		const abs = toPath(p);
		const existing = files.get(abs) ?? new Uint8Array(0);
		const added = typeof data === 'string' ? textEncoder.encode(data) : new Uint8Array(data);
		const combined = new Uint8Array(existing.byteLength + added.byteLength);
		combined.set(existing, 0);
		combined.set(added, existing.byteLength);
		ensureParentDirs(abs);
		files.set(abs, combined);
		persistOverlay();
	};

	const mkdirSync = (p: string | URL, mkOpts?: { recursive?: boolean } | number): string | undefined => {
		const abs = toPath(p);
		const recursive = typeof mkOpts === 'object' && mkOpts !== null ? Boolean(mkOpts.recursive) : false;
		if (recursive) {
			const parts = abs.split('/').filter(Boolean);
			let cur = '';
			for (const part of parts) {
				cur += `/${part}`;
				dirs.add(cur);
			}
		} else {
			dirs.add(abs);
		}
		persistOverlay();
		return abs;
	};

	const readdirSync = (p: string | URL, rdOpts?: { withFileTypes?: boolean } | string): unknown[] => {
		const abs = toPath(p);
		const withFileTypes = typeof rdOpts === 'object' && rdOpts !== null && Boolean(rdOpts.withFileTypes);
		const rel = asarRelPath(abs);
		const entryMap = new Map<string, boolean>(); // name -> isDirectory

		if (rel !== null && options.asar.exists(rel)) {
			const names = options.asar.readdir(rel);
			for (const name of names) {
				const childRel = rel ? `${rel}/${name}` : name;
				const childStat = options.asar.stat(childRel);
				entryMap.set(name, childStat.isDirectory());
			}
		} else if (!dirs.has(abs)) {
			throw new FsErrnoError('ENOENT', 'no such file or directory', abs);
		}

		const prefix = abs === '/' ? '/' : `${abs}/`;
		for (const d of dirs) {
			if (!d.startsWith(prefix) || d === abs) continue;
			const rest = d.slice(prefix.length);
			if (!rest.includes('/')) entryMap.set(rest, true);
		}
		for (const f of files.keys()) {
			if (!f.startsWith(prefix)) continue;
			const rest = f.slice(prefix.length);
			if (!rest.includes('/')) entryMap.set(rest, false);
		}

		const names = [...entryMap.keys()].sort();
		if (!withFileTypes) return names;
		return names.map((name) => {
			const isDir = entryMap.get(name) === true;
			return {
				name,
				isFile: () => !isDir,
				isDirectory: () => isDir,
				isSymbolicLink: () => false,
				isFIFO: () => false,
				isSocket: () => false,
				isBlockDevice: () => false,
				isCharacterDevice: () => false,
			};
		});
	};

	const unlinkSync = (p: string | URL): void => {
		const abs = toPath(p);
		if (!files.delete(abs)) {
			throw new FsErrnoError('ENOENT', 'no such file or directory', abs);
		}
		persistOverlay();
	};

	const rmSync = (p: string | URL, rmOpts?: { recursive?: boolean; force?: boolean }): void => {
		const abs = toPath(p);
		const deletedFile = files.delete(abs);
		const deletedDir = dirs.delete(abs);
		if (rmOpts?.recursive) {
			const prefix = abs === '/' ? '/' : `${abs}/`;
			for (const k of [...files.keys()]) {
				if (k.startsWith(prefix)) files.delete(k);
			}
			for (const d of [...dirs]) {
				if (d.startsWith(prefix)) dirs.delete(d);
			}
		}
		if (!deletedFile && !deletedDir && !rmOpts?.force) {
			throw new FsErrnoError('ENOENT', 'no such file or directory', abs);
		}
		persistOverlay();
	};

	const rmdirSync = (p: string | URL, rmdOpts?: { recursive?: boolean }): void => {
		rmSync(p, { recursive: rmdOpts?.recursive, force: true });
	};

	const renameSync = (oldPath: string | URL, newPath: string | URL): void => {
		const from = toPath(oldPath);
		const to = toPath(newPath);
		if (files.has(from)) {
			ensureParentDirs(to);
			files.set(to, files.get(from)!);
			files.delete(from);
			persistOverlay();
			return;
		}
		if (dirs.has(from)) {
			dirs.delete(from);
			dirs.add(to);
			const prefix = `${from}/`;
			for (const [k, v] of [...files.entries()]) {
				if (k.startsWith(prefix)) {
					files.set(`${to}/${k.slice(prefix.length)}`, v);
					files.delete(k);
				}
			}
			persistOverlay();
			return;
		}
		throw new FsErrnoError('ENOENT', 'no such file or directory', from);
	};

	const copyFileSync = (src: string | URL, dest: string | URL): void => {
		const data = readFileSync(src) as BufferShim;
		writeFileSync(dest, data);
	};

	const accessSync = (p: string | URL): void => {
		if (!existsSync(p)) {
			throw new FsErrnoError('ENOENT', 'no such file or directory', toPath(p));
		}
	};

	const realpathSyncBase = (p: string | URL): string => toPath(p);
	const realpathSync = Object.assign(realpathSyncBase, { native: realpathSyncBase });
	const realpathBase = (p: string | URL, optOrCb: unknown, cb?: unknown): void => {
		const done = (typeof optOrCb === 'function' ? optOrCb : cb) as (err: Error | null, resolved?: string) => void;
		queueMicrotask(() => {
			try {
				done?.(null, realpathSyncBase(p));
			} catch (err) {
				done?.(err as Error);
			}
		});
	};
	const realpath = Object.assign(realpathBase, { native: realpathBase });

	const FS_CONSTANTS: Record<string, number> = {
		F_OK: 0,
		R_OK: 4,
		W_OK: 2,
		X_OK: 1,
		O_RDONLY: 0,
		O_WRONLY: 1,
		O_RDWR: 2,
		O_CREAT: 64,
		O_EXCL: 128,
		O_TRUNC: 512,
		O_APPEND: 1024,
		O_NONBLOCK: 2048,
		O_SYNC: 1052672,
		COPYFILE_EXCL: 1,
	};

	const openFdSync = (p: string | URL, flags: string | number = 'r'): number => {
		const target = toPath(p);
		let isWrite = false;
		let isCreate = false;
		let isExclusive = false;
		let isTrunc = false;
		let isAppend = false;
		let flagStr = 'r';

		if (typeof flags === 'number') {
			const accessMode = flags & 3;
			isCreate = Boolean(flags & FS_CONSTANTS.O_CREAT);
			isExclusive = Boolean(flags & FS_CONSTANTS.O_EXCL);
			isTrunc = Boolean(flags & FS_CONSTANTS.O_TRUNC);
			isAppend = Boolean(flags & FS_CONSTANTS.O_APPEND);
			isWrite = accessMode === FS_CONSTANTS.O_WRONLY || accessMode === FS_CONSTANTS.O_RDWR || isCreate || isTrunc || isAppend;
			flagStr = isAppend ? 'a' : isTrunc ? 'w' : isWrite ? 'r+' : 'r';
		} else {
			flagStr = typeof flags === 'string' && flags.length > 0 ? flags : 'r';
			isWrite = flagStr.includes('w') || flagStr.includes('a') || flagStr.includes('+');
			isCreate = flagStr.includes('w') || flagStr.includes('a');
			isExclusive = flagStr.includes('x');
			isTrunc = flagStr.includes('w');
			isAppend = flagStr.includes('a');
		}

		if (isExclusive && isCreate && existsSync(target)) {
			throw new FsErrnoError('EEXIST', 'file already exists', target);
		}
		if (!isCreate && !existsSync(target)) {
			throw new FsErrnoError('ENOENT', 'no such file or directory', target);
		}
		if (isTrunc) {
			writeFileSync(target, new Uint8Array(0));
		} else if (isCreate && !existsSync(target)) {
			writeFileSync(target, new Uint8Array(0));
		}
		const fd = nextFd++;
		let pos = 0;
		if (isAppend && existsSync(target)) {
			try {
				pos = statSync(target).size;
			} catch {
				pos = 0;
			}
		}
		openFds.set(fd, { path: target, position: pos, flags: flagStr });
		return fd;
	};

	const closeFdSync = (fd: number): void => {
		openFds.delete(fd);
	};

	const readFdSync = (
		fd: number,
		buffer: Uint8Array,
		offset: number,
		length: number,
		position: number | null
	): number => {
		const entry = openFds.get(fd);
		if (!entry) throw new FsErrnoError('EBADF', 'bad file descriptor', String(fd));
		const data = readFileSync(entry.path) as BufferShim;
		const pos = position !== null && position !== undefined ? position : entry.position;
		const avail = Math.max(0, data.byteLength - pos);
		const toRead = Math.min(length, avail, buffer.byteLength - offset);
		if (toRead > 0) {
			buffer.set(data.subarray(pos, pos + toRead), offset);
		}
		if (position === null || position === undefined) {
			entry.position = pos + toRead;
		}
		return toRead;
	};

	const writeFdSync = (
		fd: number,
		buffer: Uint8Array | string,
		offset = 0,
		length?: number,
		position?: number | null
	): number => {
		const entry = openFds.get(fd);
		if (!entry) throw new FsErrnoError('EBADF', 'bad file descriptor', String(fd));
		const srcBytes = typeof buffer === 'string' ? textEncoder.encode(buffer) : buffer;
		const slice =
			typeof buffer === 'string'
				? srcBytes
				: srcBytes.subarray(offset, length !== undefined ? offset + length : srcBytes.byteLength);
		const existing = existsSync(entry.path) ? (readFileSync(entry.path) as BufferShim) : new Uint8Array(0);
		const pos = position !== null && position !== undefined ? position : entry.position;
		const outLen = Math.max(existing.byteLength, pos + slice.byteLength);
		const out = new Uint8Array(outLen);
		out.set(existing, 0);
		out.set(slice, pos);
		writeFileSync(entry.path, out);
		if (position === null || position === undefined) {
			entry.position = pos + slice.byteLength;
		}
		return slice.byteLength;
	};

	const fstatFdSync = (fd: number): OverlayStat => {
		const entry = openFds.get(fd);
		if (!entry) throw new FsErrnoError('EBADF', 'bad file descriptor', String(fd));
		return statSync(entry.path);
	};

	const promises = {
		readlink: async (p: string | URL) => {
			throw new FsErrnoError('EINVAL', 'invalid argument', toPath(p));
		},
		symlink: async () => undefined,
		chown: async () => undefined,
		utimes: async () => undefined,
		open: async (p: string | URL, flags?: string | number) => {
			const abs = toPath(p);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			const flagStr = typeof flags === 'string' ? flags : 'r';
			if (remote && !files.has(abs) && (flagStr.includes('r') || flagStr.includes('+'))) {
				try {
					const bytes = await remote.readFile(abs);
					ensureParentDirs(abs);
					files.set(abs, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
				} catch { /* fall through to openFdSync */ }
			}
			const fd = openFdSync(abs, flags);
			return {
				fd,
				read: async (buf: Uint8Array, off = 0, len = buf.byteLength, pos: number | null = null) => ({
					bytesRead: readFdSync(fd, buf, off, len, pos),
					buffer: buf,
				}),
				write: async (buf: Uint8Array | string, off?: number, len?: number, pos?: number | null) => ({
					bytesWritten: writeFdSync(fd, buf, off, len, pos),
					buffer: buf,
				}),
				stat: async () => fstatFdSync(fd),
				sync: async () => undefined,
				datasync: async () => undefined,
				close: async () => {
					const written = files.get(abs);
					closeFdSync(fd);
					if (remote && written && (flagStr.includes('w') || flagStr.includes('a') || flagStr.includes('+'))) {
						try { await remote.writeFile(abs, written); } catch { /* ignore */ }
					}
				},
			};
		},
		readFile: async (p: string | URL, opt?: string | { encoding?: string | null }) => {
			const abs = toPath(p);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				try {
					const bytes = await remote.readFile(abs);
					const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
					ensureParentDirs(abs);
					files.set(abs, u8);
					const encoding = typeof opt === 'string' ? opt : opt?.encoding ?? null;
					const buf = BufferShim.from(u8);
					return encoding ? buf.toString(encoding) : buf;
				} catch { /* fall back to local overlay */ }
			}
			return readFileSync(abs, opt);
		},
		writeFile: async (p: string | URL, data: string | Uint8Array) => {
			const abs = toPath(p);
			writeFileSync(abs, data);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				const bytes = typeof data === 'string' ? textEncoder.encode(data) : new Uint8Array(data);
				try { await remote.writeFile(abs, bytes); } catch { /* ignore */ }
			}
		},
		appendFile: async (p: string | URL, data: string | Uint8Array) => {
			const abs = toPath(p);
			appendFileSync(abs, data);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				const bytes = typeof data === 'string' ? textEncoder.encode(data) : new Uint8Array(data);
				try { await remote.appendFile(abs, bytes); } catch { /* ignore */ }
			}
		},
		mkdir: async (p: string | URL, opt?: { recursive?: boolean } | number) => {
			const abs = toPath(p);
			const res = mkdirSync(abs, opt);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				const recursive = typeof opt === 'object' && opt !== null ? Boolean(opt.recursive) : false;
				try { await remote.mkdir(abs, { recursive }); } catch { /* ignore */ }
			}
			return res;
		},
		readdir: async (p: string | URL, opt?: { withFileTypes?: boolean } | string) => {
			const abs = toPath(p);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				const withFileTypes = typeof opt === 'object' && opt !== null && Boolean(opt.withFileTypes);
				try {
					const entries = await remote.readdir(abs, { withFileTypes: true });
					dirs.add(abs);
					ensureParentDirs(abs);
					const byName = new Map<string, { isDir: boolean; isLink: boolean }>();
					for (const item of entries) {
						if (typeof item === 'string') {
							byName.set(item, { isDir: false, isLink: false });
						} else if (item && typeof item.name === 'string') {
							byName.set(item.name, { isDir: Boolean(item.isDirectory), isLink: Boolean(item.isSymbolicLink) });
							if (item.isDirectory) dirs.add(abs === '/' ? `/${item.name}` : `${abs}/${item.name}`);
						}
					}
					const prefix = abs === '/' ? '/' : `${abs}/`;
					for (const fp of files.keys()) {
						if (fp.startsWith(prefix)) {
							const rest = fp.slice(prefix.length);
							if (rest && !rest.includes('/') && !byName.has(rest)) byName.set(rest, { isDir: false, isLink: false });
						}
					}
					for (const dp of dirs) {
						if (dp.startsWith(prefix)) {
							const rest = dp.slice(prefix.length);
							if (rest && !rest.includes('/') && !byName.has(rest)) byName.set(rest, { isDir: true, isLink: false });
						}
					}
					const names = [...byName.keys()].sort();
					if (withFileTypes) {
						return names.map((name) => {
							const meta = byName.get(name)!;
							return {
								name,
								isFile: () => !meta.isDir && !meta.isLink,
								isDirectory: () => meta.isDir,
								isSymbolicLink: () => meta.isLink,
								isBlockDevice: () => false,
								isCharacterDevice: () => false,
								isFIFO: () => false,
								isSocket: () => false,
							};
						});
					}
					return names;
				} catch { /* fall back to local overlay */ }
			}
			return readdirSync(abs, opt);
		},
		stat: async (p: string | URL) => {
			const abs = toPath(p);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				try {
					return cacheRemoteStat(abs, await remote.stat(abs));
				} catch { /* fall back to local overlay */ }
			}
			return statSync(abs);
		},
		lstat: async (p: string | URL) => {
			const abs = toPath(p);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				try {
					return cacheRemoteStat(abs, await remote.lstat(abs));
				} catch { /* fall back to local overlay */ }
			}
			return statSync(abs);
		},
		realpath: async (p: string | URL) => {
			const abs = toPath(p);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				try {
					return await remote.realpath(abs);
				} catch { /* fall back */ }
			}
			return realpathSync(abs);
		},
		unlink: async (p: string | URL) => {
			const abs = toPath(p);
			try { unlinkSync(abs); } catch { /* may only exist on host */ }
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) await remote.unlink(abs);
		},
		rm: async (p: string | URL, opt?: { recursive?: boolean; force?: boolean }) => {
			const abs = toPath(p);
			try { rmSync(abs, opt); } catch { /* may only exist on host */ }
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) await remote.rm(abs, opt);
		},
		rmdir: async (p: string | URL, opt?: { recursive?: boolean }) => {
			const abs = toPath(p);
			try { rmdirSync(abs, opt); } catch { /* may only exist on host */ }
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) await remote.rmdir(abs, opt);
		},
		rename: async (a: string | URL, b: string | URL) => {
			const from = toPath(a);
			const to = toPath(b);
			try { renameSync(from, to); } catch { /* may only exist on host */ }
			const remote = asarRelPath(from) === null ? getRemoteFs() : null;
			if (remote) await remote.rename(from, to);
		},
		copyFile: async (a: string | URL, b: string | URL) => {
			const from = toPath(a);
			const to = toPath(b);
			const remote = asarRelPath(from) === null ? getRemoteFs() : null;
			if (remote) {
				try {
					await remote.copyFile(from, to);
					return;
				} catch { /* fall back */ }
			}
			copyFileSync(from, to);
		},
		access: async (p: string | URL) => {
			const abs = toPath(p);
			const remote = asarRelPath(abs) === null ? getRemoteFs() : null;
			if (remote) {
				try {
					await remote.access(abs);
					return;
				} catch { /* fall back */ }
			}
			accessSync(abs);
		},
		chmod: async () => undefined,
		cp: async (src: string | URL, dest: string | URL) => {
			const s = await promises.stat(src);
			if (s.isFile()) await promises.copyFile(src, dest);
		},
		constants: FS_CONSTANTS,
	};

	const fsMod: FsShim = {
		existsSync,
		readFileSync,
		writeFileSync,
		appendFileSync,
		mkdirSync,
		readdirSync,
		statSync,
		lstatSync: statSync,
		realpathSync,
		realpath,
		ReadStream: ReadableShim,
		WriteStream: WritableShim,
		unlinkSync,
		rmSync,
		rmdirSync,
		renameSync,
		copyFileSync,
		accessSync,
		chmodSync: () => undefined,
		watch: () => {
			const watcher = new EventEmitterShim() as EventEmitterShim & { close(): void };
			watcher.close = () => {
				watcher.removeAllListeners();
			};
			return watcher;
		},
		watchFile: () => undefined,
		unwatchFile: () => undefined,
		createReadStream: (p: string | URL) => {
			const stream = new ReadableShim();
			void promises.readFile(p).then(
				(data) => {
					stream.emit('open', 3);
					stream.emit('data', data);
					stream.emit('end');
					stream.emit('close');
				},
				(err) => {
					stream.emit('error', err);
				}
			);
			return stream;
		},
		createWriteStream: (p: string | URL) => {
			const chunks: Uint8Array[] = [];
			const stream = new WritableShim();
			const origWrite = stream.write.bind(stream);
			stream.write = (chunk: unknown, encOrCb?: unknown, cb?: () => void): boolean => {
				if (typeof chunk === 'string') chunks.push(textEncoder.encode(chunk));
				else if (chunk instanceof Uint8Array) chunks.push(chunk);
				return origWrite(chunk, encOrCb, cb);
			};
			const origEnd = stream.end.bind(stream);
			stream.end = (chunk?: unknown, encOrCb?: unknown, cb?: () => void): WritableShim => {
				if (typeof chunk === 'string') chunks.push(textEncoder.encode(chunk));
				else if (chunk instanceof Uint8Array) chunks.push(chunk);
				void promises.writeFile(p, BufferShim.concat(chunks));
				return origEnd(undefined, encOrCb, cb);
			};
			return stream;
		},
		readFile: (p, optOrCb, cb) => {
			const done = (typeof optOrCb === 'function' ? optOrCb : cb) as (
				err: Error | null,
				data?: string | BufferShim
			) => void;
			const opt = typeof optOrCb === 'function' ? undefined : (optOrCb as string | { encoding?: string | null });
			void promises.readFile(p, opt).then(
				(data) => done?.(null, data),
				(err) => done?.(err as Error)
			);
		},
		writeFile: (p, data, optOrCb, cb) => {
			const done = (typeof optOrCb === 'function' ? optOrCb : cb) as (err: Error | null) => void;
			void promises.writeFile(p, data).then(
				() => done?.(null),
				(err) => done?.(err as Error)
			);
		},
		stat: (p, cb) => {
			void promises.stat(p).then(
				(st) => cb(null, st),
				(err) => cb(err as Error)
			);
		},
		lstat: (p, cb) => {
			void promises.lstat(p).then(
				(st) => cb(null, st),
				(err) => cb(err as Error)
			);
		},
		readdir: (p, optOrCb, cb) => {
			const done = (typeof optOrCb === 'function' ? optOrCb : cb) as (err: Error | null, files?: unknown[]) => void;
			const opt = typeof optOrCb === 'function' ? undefined : (optOrCb as { withFileTypes?: boolean } | string);
			void promises.readdir(p, opt).then(
				(list) => done?.(null, list as unknown[]),
				(err) => done?.(err as Error)
			);
		},
		mkdir: (p, optOrCb, cb) => {
			const done = (typeof optOrCb === 'function' ? optOrCb : cb) as (err: Error | null) => void;
			const opt = typeof optOrCb === 'function' ? undefined : (optOrCb as { recursive?: boolean } | number);
			void promises.mkdir(p, opt).then(
				() => done?.(null),
				(err) => done?.(err as Error)
			);
		},
		access: (p, modeOrCb, cb) => {
			const done = (typeof modeOrCb === 'function' ? modeOrCb : cb) as (err: Error | null) => void;
			void promises.access(p).then(
				() => done?.(null),
				(err) => done?.(err as Error)
			);
		},
		unlink: (p, cb) => {
			void promises.unlink(p).then(
				() => cb(null),
				(err) => cb(err as Error)
			);
		},
		rm: (p, optOrCb, cb) => {
			const done = (typeof optOrCb === 'function' ? optOrCb : cb) as (err: Error | null) => void;
			const opt = typeof optOrCb === 'function' ? undefined : (optOrCb as { recursive?: boolean; force?: boolean });
			void promises.rm(p, opt).then(
				() => done?.(null),
				(err) => done?.(err as Error)
			);
		},
		copyFile: (src, dest, cb) => {
			queueMicrotask(() => {
				try {
					copyFileSync(src, dest);
					cb(null);
				} catch (err) {
					cb(err as Error);
				}
			});
		},
		rename: (oldPath, newPath, cb) => {
			queueMicrotask(() => {
				try {
					renameSync(oldPath, newPath);
					cb(null);
				} catch (err) {
					cb(err as Error);
				}
			});
		},
		openSync: (p, flags = 'r') => openFdSync(p, flags),
		closeSync: (fd) => closeFdSync(fd),
		readSync: (fd, buffer, offset, length, position) => readFdSync(fd, buffer, offset, length, position),
		writeSync: (fd, buffer, offset, length, position) => writeFdSync(fd, buffer, offset, length, position),
		fstatSync: (fd) => fstatFdSync(fd),
		fsyncSync: (_fd) => undefined,
		fdatasyncSync: (_fd) => undefined,
		open: (p, flagsOrCb, modeOrCb, cb) => {
			const done = (
				typeof flagsOrCb === 'function' ? flagsOrCb : typeof modeOrCb === 'function' ? modeOrCb : cb
			) as ((err: Error | null, fd?: number) => void) | undefined;
			const flags = typeof flagsOrCb === 'function' ? 'r' : (flagsOrCb as string | number);
			queueMicrotask(() => {
				try {
					done?.(null, openFdSync(p, flags));
				} catch (err) {
					done?.(err as Error);
				}
			});
		},
		close: (fd, cb) => {
			queueMicrotask(() => {
				try {
					closeFdSync(fd);
					cb?.(null);
				} catch (err) {
					cb?.(err as Error);
				}
			});
		},
		read: (fd, buffer, offset, length, position, cb) => {
			queueMicrotask(() => {
				try {
					const bytesRead = readFdSync(fd, buffer, offset, length, position);
					cb?.(null, bytesRead, buffer);
				} catch (err) {
					cb?.(err as Error);
				}
			});
		},
		write: (fd, buffer, offsetOrPosOrCb, lengthOrEncOrCb, posOrCb, cb) => {
			let done: ((err: Error | null, written?: number, buf?: unknown) => void) | undefined;
			let offset: number | undefined;
			let length: number | undefined;
			let position: number | null | undefined;
			if (typeof offsetOrPosOrCb === 'function') {
				done = offsetOrPosOrCb as typeof done;
			} else if (typeof lengthOrEncOrCb === 'function') {
				if (typeof buffer === 'string') position = typeof offsetOrPosOrCb === 'number' ? offsetOrPosOrCb : null;
				else offset = typeof offsetOrPosOrCb === 'number' ? offsetOrPosOrCb : 0;
				done = lengthOrEncOrCb as typeof done;
			} else if (typeof posOrCb === 'function') {
				offset = typeof offsetOrPosOrCb === 'number' ? offsetOrPosOrCb : 0;
				length = typeof lengthOrEncOrCb === 'number' ? lengthOrEncOrCb : undefined;
				done = posOrCb as typeof done;
			} else {
				offset = typeof offsetOrPosOrCb === 'number' ? offsetOrPosOrCb : 0;
				length = typeof lengthOrEncOrCb === 'number' ? lengthOrEncOrCb : undefined;
				position = typeof posOrCb === 'number' ? posOrCb : null;
				done = cb as typeof done;
			}
			queueMicrotask(() => {
				try {
					const written = writeFdSync(fd, buffer, offset, length, position);
					done?.(null, written, buffer);
				} catch (err) {
					done?.(err as Error);
				}
			});
		},
		fstat: (fd, cb) => {
			queueMicrotask(() => {
				try {
					cb(null, fstatFdSync(fd));
				} catch (err) {
					cb(err as Error);
				}
			});
		},
		fsync: (_fd, cb) => {
			queueMicrotask(() => cb?.(null));
		},
		fdatasync: (_fd, cb) => {
			queueMicrotask(() => cb?.(null));
		},
		constants: FS_CONSTANTS,
		promises,
	};

	return fsMod;
}

// Synchronous SHA-256 fallback so crypto.createHash('sha256') works synchronously in main.js.
function sha256Bytes(data: Uint8Array): Uint8Array {
	const K = new Uint32Array([
		0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
		0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
		0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
		0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
		0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
		0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
		0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
		0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
	]);
	const H = new Uint32Array([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
	]);
	const bitLen = data.length * 8;
	const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
	const padded = new Uint8Array(paddedLen);
	padded.set(data);
	padded[data.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
	view.setUint32(paddedLen - 4, bitLen >>> 0, false);

	const w = new Uint32Array(64);
	const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

	for (let offset = 0; offset < paddedLen; offset += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
		for (let i = 16; i < 64; i++) {
			const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
			const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}
		let [a, b, c, d, e, f, g, h] = H;
		for (let i = 0; i < 64; i++) {
			const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
			const ch = (e & f) ^ (~e & g);
			const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
			const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (S0 + maj) >>> 0;
			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}
		H[0] = (H[0] + a) >>> 0;
		H[1] = (H[1] + b) >>> 0;
		H[2] = (H[2] + c) >>> 0;
		H[3] = (H[3] + d) >>> 0;
		H[4] = (H[4] + e) >>> 0;
		H[5] = (H[5] + f) >>> 0;
		H[6] = (H[6] + g) >>> 0;
		H[7] = (H[7] + h) >>> 0;
	}
	const out = new Uint8Array(32);
	const outView = new DataView(out.buffer);
	for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i], false);
	return out;
}

interface ParseArgsOption {
	type: 'boolean' | 'string';
	short?: string;
	multiple?: boolean;
	default?: boolean | string | string[];
}

interface ParseArgsConfig {
	args?: string[];
	options?: Record<string, ParseArgsOption>;
	strict?: boolean;
	allowPositionals?: boolean;
}

function parseArgsShim(config: ParseArgsConfig = {}): {
	values: Record<string, unknown>;
	positionals: string[];
} {
	const args = config.args ?? [];
	const optDefs = config.options ?? {};
	const values: Record<string, unknown> = {};
	const positionals: string[] = [];

	const shortMap = new Map<string, string>();
	for (const [name, def] of Object.entries(optDefs)) {
		if (def.default !== undefined) {
			values[name] = def.default;
		}
		if (def.short) {
			shortMap.set(def.short, name);
		}
	}

	const setVal = (name: string, val: unknown): void => {
		const def = optDefs[name];
		if (def?.multiple) {
			const arr = Array.isArray(values[name]) ? (values[name] as unknown[]) : [];
			arr.push(val);
			values[name] = arr;
		} else {
			values[name] = val;
		}
	};

	for (let i = 0; i < args.length; i++) {
		const token = args[i];
		if (token === '--') {
			positionals.push(...args.slice(i + 1));
			break;
		}
		if (token.startsWith('--')) {
			const eqIdx = token.indexOf('=');
			const key = eqIdx === -1 ? token.slice(2) : token.slice(2, eqIdx);
			const def = optDefs[key];
			if (def?.type === 'string') {
				const val = eqIdx === -1 ? (args[++i] ?? '') : token.slice(eqIdx + 1);
				setVal(key, val);
			} else {
				setVal(key, eqIdx === -1 ? true : token.slice(eqIdx + 1) !== 'false');
			}
		} else if (token.startsWith('-') && token.length > 1) {
			const shortKey = token.slice(1, 2);
			const fullKey = shortMap.get(shortKey) ?? shortKey;
			const def = optDefs[fullKey];
			if (def?.type === 'string') {
				const val = token.length > 2 ? token.slice(2) : (args[++i] ?? '');
				setVal(fullKey, val);
			} else {
				setVal(fullKey, true);
			}
		} else {
			positionals.push(token);
		}
	}

	return { values, positionals };
}

export function createNodeShims(options: NodeShimsOptions): NodeShimRegistry {
	let currentCwd = `/opt/${options.appId}`;
	const getCwd = (): string => currentCwd;

	const processStartMs = Date.now();
	let uncaughtCallback: ((err: Error) => void) | null = null;
	const hrtimeFn = Object.assign(
		(prev?: [number, number]): [number, number] => {
			const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now() - processStartMs;
			const sec = Math.floor(nowMs / 1000);
			const nsec = Math.floor((nowMs % 1000) * 1e6);
			if (!prev) return [sec, nsec];
			let dSec = sec - prev[0];
			let dNsec = nsec - prev[1];
			if (dNsec < 0) {
				dSec -= 1;
				dNsec += 1e9;
			}
			return [dSec, dNsec];
		},
		{
			bigint: (): bigint => {
				const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now() - processStartMs;
				return BigInt(Math.floor(nowMs * 1e6));
			},
		}
	);
	let currentUmask = 0o022;
	const isWindowsHost = Boolean(
		options.platform === 'win32' ||
		(options.platform !== 'linux' &&
			(options.env?.OS === 'Windows_NT' ||
				Boolean(options.env?.USERPROFILE) ||
				(typeof globalThis !== 'undefined' &&
					Boolean((globalThis as unknown as { __vibeosActiveWindowsHost?: unknown }).__vibeosActiveWindowsHost)) ||
				(typeof document !== 'undefined' &&
					typeof document.querySelector === 'function' &&
					Boolean(document.querySelector('[data-electron-windows-overlay="true"]')))))
	);
	const dynamicWinUsername =
		options.env?.USERNAME ||
		(typeof globalThis !== 'undefined' &&
			typeof (globalThis as unknown as { __vibeosVmUsername?: unknown }).__vibeosVmUsername === 'string' &&
			(globalThis as unknown as { __vibeosVmUsername: string }).__vibeosVmUsername) ||
		'user';
	const winUserProfile = options.env?.USERPROFILE || `C:\\Users\\${dynamicWinUsername}`;
	const winAppData = options.env?.APPDATA || `${winUserProfile}\\AppData\\Roaming`;
	const winLocalAppData = options.env?.LOCALAPPDATA || `${winUserProfile}\\AppData\\Local`;
	const winTemp = options.env?.TEMP || options.env?.TMP || `${winLocalAppData}\\Temp`;
	const winComputerName =
		options.env?.COMPUTERNAME ||
		(typeof globalThis !== 'undefined' &&
			typeof (globalThis as unknown as { __vibeosVmDesktopId?: unknown }).__vibeosVmDesktopId === 'string' &&
			(globalThis as unknown as { __vibeosVmDesktopId: string }).__vibeosVmDesktopId) ||
		'DESKTOP-VIBEOS1';
	const defaultEnv: Record<string, string> = isWindowsHost
		? {
				HOME: winUserProfile,
				USER: dynamicWinUsername,
				USERNAME: dynamicWinUsername,
				USERPROFILE: winUserProfile,
				HOMEDRIVE: 'C:',
				HOMEPATH: `\\Users\\${dynamicWinUsername}`,
				COMPUTERNAME: winComputerName,
				APPDATA: winAppData,
				LOCALAPPDATA: winLocalAppData,
				TEMP: winTemp,
				TMP: winTemp,
				OS: 'Windows_NT',
				LANG: 'en_US.UTF-8',
				NODE_ENV: 'production',
			}
		: {
				HOME: '/home/user',
				USER: 'user',
				XDG_CONFIG_HOME: '/home/user/.config',
				XDG_CACHE_HOME: '/home/user/.cache',
				XDG_DATA_HOME: '/home/user/.local/share',
				XDG_SESSION_TYPE: 'x11',
				DISPLAY: ':0',
				LANG: 'en_US.UTF-8',
				NODE_ENV: 'production',
			};
	const resolvedPlatform = options.platform ?? (isWindowsHost ? 'win32' : 'linux');
	const processEmitter = new EventEmitterShim();
	const processShim: NodeProcessShim = {
		platform: resolvedPlatform,
		arch: 'x64',
		version: 'v22.12.0',
		versions: {
			node: '22.12.0',
			electron: '34.0.0',
			chrome: '132.0.0.0',
			v8: '13.2.0',
			modules: '132',
		},
		env: {
			...defaultEnv,
			...options.env,
		},
		argv: options.argv ?? [`/opt/${options.appId}/${options.appId}`],
		argv0: options.argv?.[0] ?? options.appId,
		execArgv: [],
		execPath: `/opt/${options.appId}/${options.appId}`,
		resourcesPath: `/opt/${options.appId}/resources`,
		type: 'browser',
		browser: true,
		pid: 1000,
		ppid: 1,
		title: options.appId,
		release: { name: 'node' },
		config: { variables: {} },
		features: { inspector: false, debug: false, uv: true, ipv6: true, tls_alpn: true, tls_sni: true, tls_ocsp: true, tls: true },
		isMainThread: true,
		defaultApp: false,
		mas: false,
		windowsStore: false,
		noAsar: false,
		sandboxed: false,
		contextIsolated: false,
		getSystemVersion: () => '6.8.0',
		getCreationTime: () => processStartMs,
		getCPUUsage: () => ({ percentCPUUsage: 0.5, idleWakeupsPerSecond: 1 }),
		getHeapStatistics: () => ({
			totalHeapSize: 64 * 1024,
			totalHeapSizeExecutable: 4 * 1024,
			totalPhysicalSize: 64 * 1024,
			totalAvailableSize: 2 * 1024 * 1024,
			usedHeapSize: 32 * 1024,
			heapSizeLimit: 4 * 1024 * 1024,
			mallocedMemory: 0,
			peakMallocedMemory: 0,
			doesZapGarbage: 0,
		}),
		getBlinkMemoryInfo: () => ({ allocated: 16 * 1024, total: 64 * 1024 }),
		getProcessMemoryInfo: async () => ({ residentSet: 96 * 1024, private: 64 * 1024, shared: 16 * 1024 }),
		getSystemMemoryInfo: () => ({ total: 4 * 1024 * 1024, free: 2 * 1024 * 1024, swapTotal: 0, swapFree: 0 }),
		cwd: () => currentCwd,
		chdir: (dir: string) => {
			currentCwd = resolvePosix(getCwd, dir);
		},
		getuid: () => 1000,
		getgid: () => 1000,
		geteuid: () => 1000,
		getegid: () => 1000,
		uptime: () => (Date.now() - processStartMs) / 1000,
		hrtime: hrtimeFn,
		memoryUsage: Object.assign(
			() => ({
				rss: 96 * 1024 * 1024,
				heapTotal: 64 * 1024 * 1024,
				heapUsed: 32 * 1024 * 1024,
				external: 4 * 1024 * 1024,
				arrayBuffers: 2 * 1024 * 1024,
			}),
			{
				rss: () => 96 * 1024 * 1024,
			}
		),
		cpuUsage: () => ({ user: 10000, system: 2000 }),
		umask: (mask?: number) => {
			const prev = currentUmask;
			if (typeof mask === 'number') currentUmask = mask;
			return prev;
		},
		kill: () => true,
		abort: () => undefined,
		getBuiltinModule: (id: string) => resolveBuiltin(id),
		setUncaughtExceptionCaptureCallback: (fn) => {
			uncaughtCallback = fn;
		},
		hasUncaughtExceptionCaptureCallback: () => uncaughtCallback !== null,
		nextTick: (cb, ...args) => {
			queueMicrotask(() => cb(...args));
		},
		emitWarning: (warning) => {
			console.warn('[electron/node]', warning);
		},
		exit: () => undefined,
		reallyExit: () => undefined,
		on: (ev, fn) => {
			processEmitter.on(ev, fn);
			return processShim;
		},
		once: (ev, fn) => {
			processEmitter.once(ev, fn);
			return processShim;
		},
		off: (ev, fn) => {
			processEmitter.off(ev, fn);
			return processShim;
		},
		removeListener: (ev, fn) => {
			processEmitter.removeListener(ev, fn);
			return processShim;
		},
		removeAllListeners: (ev) => {
			processEmitter.removeAllListeners(ev);
			return processShim;
		},
		listeners: (ev) => processEmitter.listeners(ev),
		listenerCount: (ev) => processEmitter.listenerCount(ev),
		emit: (ev, ...args) => processEmitter.emit(ev, ...args),
		stdin: { isTTY: false, resume: () => undefined, pause: () => undefined, on: () => processShim.stdin },
		stdout: { write: () => true, isTTY: false },
		stderr: { write: () => true, isTTY: false },
	};

	const pathMod = createPathModule(getCwd);
	const fsMod = createFsModule(options, getCwd);

	const osMod = {
		platform: () => processShim.platform,
		arch: () => 'x64',
		type: () => (processShim.platform === 'win32' ? 'Windows_NT' : 'Linux'),
		release: () => (processShim.platform === 'win32' ? '10.0.22631' : '6.8.0-vibeos'),
		version: () => (processShim.platform === 'win32' ? 'Windows 11 Pro' : '#1 SMP vibeOS'),
		homedir: () =>
			processShim.env.USERPROFILE ||
			processShim.env.HOME ||
			(processShim.platform === 'win32' ? 'C:\\Users\\user' : '/home/user'),
		tmpdir: () =>
			processShim.env.TEMP ||
			processShim.env.TMP ||
			(processShim.platform === 'win32' ? 'C:\\Users\\user\\AppData\\Local\\Temp' : '/tmp'),
		hostname: () => 'vibeos',
		cpus: () => [
			{
				model: 'vibeOS Virtual CPU',
				speed: 2400,
				times: { user: 0, nice: 0, sys: 0, idle: 1000, irq: 0 },
			},
		],
		totalmem: () => 4 * 1024 * 1024 * 1024,
		freemem: () => 2 * 1024 * 1024 * 1024,
		loadavg: () => [0, 0, 0],
		uptime: () => Math.floor((typeof performance !== 'undefined' ? performance.now() : 0) / 1000),
		endianness: () => 'LE',
		EOL: processShim.platform === 'win32' ? '\r\n' : '\n',
		userInfo: () => ({
			uid: processShim.platform === 'win32' ? -1 : 1000,
			gid: processShim.platform === 'win32' ? -1 : 1000,
			username:
				processShim.platform === 'win32'
					? processShim.env.USERNAME || 'user'
					: processShim.env.USER || 'user',
			homedir:
				processShim.env.USERPROFILE ||
				processShim.env.HOME ||
				(processShim.platform === 'win32' ? 'C:\\Users\\user' : '/home/user'),
			shell: processShim.platform === 'win32' ? null : '/bin/sh',
		}),
		networkInterfaces: () => ({
			eth0: [
				{
					address: '10.0.2.15',
					netmask: '255.255.255.0',
					family: 'IPv4',
					mac: '02:42:ac:11:00:02',
					internal: false,
					cidr: '10.0.2.15/24',
				},
			],
		}),
		getPriority: () => 0,
		setPriority: () => undefined,
		constants: {
			signals: { SIGINT: 2, SIGTERM: 15, SIGKILL: 9, SIGHUP: 1, SIGQUIT: 3 },
			priority: {
				PRIORITY_LOW: 19,
				PRIORITY_BELOW_NORMAL: 10,
				PRIORITY_NORMAL: 0,
				PRIORITY_ABOVE_NORMAL: -7,
				PRIORITY_HIGH: -14,
				PRIORITY_HIGHEST: -20,
			},
			errno: { ENOENT: 2, EACCES: 13, EEXIST: 17, ENOTDIR: 20, EISDIR: 21 },
		},
	};

	const makeCallableClass = <T extends new (...args: never[]) => object>(Ctor: T): T => {
		return new Proxy(Ctor, {
			apply(target, thisArg, argArray) {
				if (thisArg && typeof thisArg === 'object') {
					const rec = thisArg as Record<string, unknown>;
					if (!(rec._events instanceof Map)) rec._events = new Map();
					if (typeof rec._maxListeners !== 'number') rec._maxListeners = 30;
					return thisArg;
				}
				return Reflect.construct(target, argArray);
			},
		});
	};

	const CallableEventEmitter = makeCallableClass(EventEmitterShim);
	const eventsMod = Object.assign(CallableEventEmitter, {
		EventEmitter: CallableEventEmitter,
		default: CallableEventEmitter,
		once: (emitter: EventEmitterShim, name: string) =>
			new Promise<unknown[]>((resolve) => {
				emitter.once(name, (...args) => resolve(args));
			}),
	});

	const urlMod = {
		URL,
		URLSearchParams,
		fileURLToPath: (input: string | URL): string => {
			const u = input instanceof URL ? input : new URL(input);
			return decodeURIComponent(u.pathname);
		},
		pathToFileURL: (p: string): URL => {
			const abs = resolvePosix(getCwd, p);
			return new URL(`file://${encodeURI(abs)}`);
		},
		parse: (rawUrl: string) => {
			try {
				const u = new URL(rawUrl);
				return {
					href: u.href,
					protocol: u.protocol,
					host: u.host,
					hostname: u.hostname,
					port: u.port,
					pathname: u.pathname,
					search: u.search,
					query: u.search.slice(1),
					hash: u.hash,
					path: `${u.pathname}${u.search}`,
				};
			} catch {
				return { href: rawUrl, pathname: rawUrl, path: rawUrl };
			}
		},
		format: (obj: string | URL | { href?: string }) => (typeof obj === 'string' ? obj : obj.href ?? String(obj)),
		resolve: (from: string, to: string) => new URL(to, from).href,
	};

	const utilMod = {
		promisify: <T extends (...args: unknown[]) => void>(fn: T) => {
			return (...args: unknown[]) =>
				new Promise<unknown>((resolve, reject) => {
					fn(...args, (err: unknown, result: unknown) => {
						if (err) reject(err);
						else resolve(result);
					});
				});
		},
		inherits: (ctor: { prototype: object }, superCtor: { prototype: object }) => {
			Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
		},
		inspect: (val: unknown) => {
			if (val instanceof Error) return val.stack || `${val.name}: ${val.message}`;
			try {
				return typeof val === 'string' ? val : JSON.stringify(val);
			} catch {
				return String(val);
			}
		},
		format: (...args: unknown[]) => args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '),
		formatWithOptions: (_options: unknown, ...args: unknown[]) =>
			args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '),
		isDeepStrictEqual: function isDeepStrictEqual(a: unknown, b: unknown): boolean {
			if (Object.is(a, b)) return true;
			if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
			if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
			if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
			if (a instanceof RegExp && b instanceof RegExp) return a.source === b.source && a.flags === b.flags;
			if (Array.isArray(a) && Array.isArray(b)) {
				if (a.length !== b.length) return false;
				for (let i = 0; i < a.length; i++) {
					if (!isDeepStrictEqual(a[i], b[i])) return false;
				}
				return true;
			}
			const keysA = Object.keys(a as Record<string, unknown>);
			const keysB = Object.keys(b as Record<string, unknown>);
			if (keysA.length !== keysB.length) return false;
			for (const k of keysA) {
				if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
				if (!isDeepStrictEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
			}
			return true;
		},
		deprecate: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
		TextEncoder,
		TextDecoder,
		parseArgs: parseArgsShim,
		types: {
			isUint8Array: (v: unknown) => v instanceof Uint8Array,
			isArrayBuffer: (v: unknown) => v instanceof ArrayBuffer,
			isPromise: (v: unknown) => v instanceof Promise,
			isDate: (v: unknown) => v instanceof Date,
			isRegExp: (v: unknown) => v instanceof RegExp,
			isNativeError: (v: unknown) => v instanceof Error,
		},
	};

	const cryptoMod = {
		randomBytes: (size: number): BufferShim => {
			const buf = BufferShim.alloc(size);
			if (typeof globalThis.crypto?.getRandomValues === 'function') {
				globalThis.crypto.getRandomValues(buf);
			} else {
				for (let i = 0; i < size; i++) buf[i] = Math.floor(Math.random() * 256);
			}
			return buf;
		},
		randomUUID: (): string => {
			if (typeof globalThis.crypto?.randomUUID === 'function') {
				return globalThis.crypto.randomUUID();
			}
			const b = cryptoMod.randomBytes(16);
			b[6] = (b[6] & 0x0f) | 0x40;
			b[8] = (b[8] & 0x3f) | 0x80;
			const hex = bytesToHex(b);
			return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
		},
		randomInt: (min: number, max?: number): number => {
			const lo = max === undefined ? 0 : min;
			const hi = max === undefined ? min : max;
			return lo + Math.floor(Math.random() * Math.max(1, hi - lo));
		},
		createHash: (_algorithm: string) => {
			const chunks: Uint8Array[] = [];
			const hasher = {
				update(data: string | Uint8Array, encoding?: string) {
					chunks.push(typeof data === 'string' ? BufferShim.from(data, encoding ?? 'utf8') : data);
					return hasher;
				},
				digest(encoding?: string) {
					const digestBytes = BufferShim.from(sha256Bytes(BufferShim.concat(chunks)));
					return encoding ? digestBytes.toString(encoding) : digestBytes;
				},
			};
			return hasher;
		},
		createHmac: (_algorithm: string, key: string | Uint8Array) => {
			const chunks: Uint8Array[] = [typeof key === 'string' ? textEncoder.encode(key) : key];
			const hmac = {
				update(data: string | Uint8Array, encoding?: string) {
					chunks.push(typeof data === 'string' ? BufferShim.from(data, encoding ?? 'utf8') : data);
					return hmac;
				},
				digest(encoding?: string) {
					const digestBytes = BufferShim.from(sha256Bytes(BufferShim.concat(chunks)));
					return encoding ? digestBytes.toString(encoding) : digestBytes;
				},
			};
			return hmac;
		},
		timingSafeEqual: (a: Uint8Array, b: Uint8Array): boolean => BufferShim.compare(a, b) === 0,
		webcrypto: globalThis.crypto,
	};

	const isWebReadableStream = (val: unknown): val is ReadableStream<Uint8Array> =>
		Boolean(val && typeof val === 'object' && typeof (val as ReadableStream).getReader === 'function');

	const runStreamPipeline = (rawArgs: unknown[]): Promise<void> => {
		let items: unknown[];
		if (rawArgs.length >= 1 && Array.isArray(rawArgs[0])) {
			items = [...rawArgs[0]];
		} else {
			items = [...rawArgs];
			// Strip optional trailing options object ({ signal, end }) if it is not a stream.
			const last = items[items.length - 1];
			if (
				items.length > 2 &&
				last &&
				typeof last === 'object' &&
				typeof (last as { write?: unknown }).write !== 'function' &&
				typeof (last as { pipe?: unknown }).pipe !== 'function' &&
				typeof (last as { on?: unknown }).on !== 'function'
			) {
				items.pop();
			}
		}
		if (items.length < 2) {
			return Promise.resolve();
		}

		// Normalize Web ReadableStream or plain iterable/async-iterable sources into ReadableShim.
		const first = items[0];
		if (isWebReadableStream(first)) {
			items[0] = ReadableShim.fromWeb(first);
		} else if (
			first &&
			typeof first === 'object' &&
			typeof (first as { pipe?: unknown }).pipe !== 'function' &&
			(Symbol.asyncIterator in first || Symbol.iterator in first)
		) {
			items[0] = ReadableShim.from(first as Iterable<unknown> | AsyncIterable<unknown>);
		}

		return new Promise<void>((resolve, reject) => {
			let settled = false;
			const finishOk = () => {
				if (settled) return;
				settled = true;
				resolve();
			};
			const fail = (err: unknown) => {
				if (settled) return;
				settled = true;
				for (const item of items) {
					const destroyable = item as { destroy?: () => void };
					if (destroyable && typeof destroyable.destroy === 'function') {
						try {
							destroyable.destroy();
						} catch {
							// Ignore cleanup errors.
						}
					}
				}
				reject(err instanceof Error ? err : new Error(String(err)));
			};

			for (const item of items) {
				const emitter = item as { on?: (ev: string, fn: (err: unknown) => void) => void };
				if (emitter && typeof emitter.on === 'function') {
					emitter.on('error', fail);
				}
			}

			const lastStream = items[items.length - 1] as {
				once?: (ev: string, fn: () => void) => void;
				on?: (ev: string, fn: () => void) => void;
			};
			if (lastStream && typeof lastStream.once === 'function') {
				lastStream.once('finish', finishOk);
				lastStream.once('close', finishOk);
				lastStream.once('end', finishOk);
			} else if (lastStream && typeof lastStream.on === 'function') {
				lastStream.on('finish', finishOk);
				lastStream.on('close', finishOk);
				lastStream.on('end', finishOk);
			} else {
				finishOk();
				return;
			}

			try {
				for (let i = 0; i < items.length - 1; i++) {
					const src = items[i] as {
						pipe?: (dest: unknown) => unknown;
						on?: (ev: string, fn: (chunk?: unknown) => void) => void;
					};
					const dest = items[i + 1] as {
						write?: (chunk: unknown) => boolean;
						end?: () => void;
					};
					if (src && typeof src.pipe === 'function') {
						src.pipe(dest);
					} else if (src && typeof src.on === 'function' && dest && typeof dest.write === 'function') {
						src.on('data', (chunk) => dest.write!(chunk));
						src.on('end', () => dest.end?.());
					}
				}
			} catch (err) {
				fail(err);
			}
		});
	};

	const CallableStream = makeCallableClass(StreamShim);
	const CallableReadable = makeCallableClass(ReadableShim);
	const CallableWritable = makeCallableClass(WritableShim);
	const CallableDuplex = makeCallableClass(DuplexShim);
	const CallableTransform = makeCallableClass(TransformShim);
	const streamMod = Object.assign(CallableStream, {
		Stream: CallableStream,
		default: CallableStream,
		Readable: CallableReadable,
		Writable: CallableWritable,
		Duplex: CallableDuplex,
		Transform: CallableTransform,
		PassThrough: CallableTransform,
		pipeline: (...args: unknown[]) => {
			const cb = typeof args[args.length - 1] === 'function' ? (args.pop() as (err?: Error | null) => void) : null;
			void runStreamPipeline(args).then(
				() => cb?.(null),
				(err) => cb?.(err instanceof Error ? err : new Error(String(err)))
			);
			return args[args.length - 1];
		},
		finished: (stream: unknown, cb: (err?: Error | null) => void) => {
			const emitter = stream as { once?: (ev: string, fn: (err?: unknown) => void) => void };
			if (emitter && typeof emitter.once === 'function') {
				let done = false;
				const finish = (err?: unknown) => {
					if (done) return;
					done = true;
					cb?.(err ? (err instanceof Error ? err : new Error(String(err))) : null);
				};
				emitter.once('finish', () => finish());
				emitter.once('end', () => finish());
				emitter.once('close', () => finish());
				emitter.once('error', (err) => finish(err));
			} else {
				queueMicrotask(() => cb?.(null));
			}
		},
	});

	const streamPromisesMod = {
		pipeline: (...args: unknown[]) => runStreamPipeline(args),
		finished: (stream: unknown) =>
			new Promise<void>((resolve, reject) => {
				streamMod.finished(stream, (err) => {
					if (err) reject(err);
					else resolve();
				});
			}),
	};

	class StubSocket extends DuplexShim {
		public remoteAddress = '127.0.0.1';
		public remotePort = 0;
		public setTimeout(): this {
			return this;
		}
		public setNoDelay(): this {
			return this;
		}
		public setKeepAlive(): this {
			return this;
		}
		public unref(): this {
			return this;
		}
		public ref(): this {
			return this;
		}
		public connect(): this {
			queueMicrotask(() => this.emit('error', new Error('Network sockets are not available in browser sandbox')));
			return this;
		}
	}

	class StubServer extends EventEmitterShim {
		public listening = false;
		public listen(_port?: unknown, _hostOrCb?: unknown, cb?: () => void): this {
			const done = typeof _hostOrCb === 'function' ? (_hostOrCb as () => void) : cb;
			this.listening = true;
			queueMicrotask(() => {
				this.emit('listening');
				done?.();
			});
			return this;
		}
		public close(cb?: () => void): this {
			this.listening = false;
			this.emit('close');
			if (cb) queueMicrotask(cb);
			return this;
		}
		public address() {
			return { address: '127.0.0.1', family: 'IPv4', port: 6463 };
		}
		public unref(): this {
			return this;
		}
		public ref(): this {
			return this;
		}
	}

	class BlockListShim {
		public rules: string[] = [];
		public addAddress(address: string, type = 'ipv4'): void {
			this.rules.push(`Address: ${type.toUpperCase()} ${address}`);
		}
		public addRange(start: string, end: string, type = 'ipv4'): void {
			this.rules.push(`Range: ${type.toUpperCase()} ${start}-${end}`);
		}
		public addSubnet(net: string, prefix: number, type = 'ipv4'): void {
			this.rules.push(`Subnet: ${type.toUpperCase()} ${net}/${prefix}`);
		}
		public check(_address: string, _type = 'ipv4'): boolean {
			return false;
		}
	}

	class SocketAddressShim {
		public readonly address: string;
		public readonly family: string;
		public readonly flowlabel: number;
		public readonly port: number;
		public constructor(opts?: { address?: string; family?: string; flowlabel?: number; port?: number }) {
			this.address = opts?.address ?? '127.0.0.1';
			this.family = opts?.family ?? 'ipv4';
			this.flowlabel = opts?.flowlabel ?? 0;
			this.port = opts?.port ?? 0;
		}
	}

	const netMod = {
		Socket: StubSocket,
		Server: StubServer,
		BlockList: BlockListShim,
		SocketAddress: SocketAddressShim,
		createServer: () => new StubServer(),
		createConnection: () => new StubSocket().connect(),
		connect: () => new StubSocket().connect(),
		isIP: (ip: string) => (/^\d+\.\d+\.\d+\.\d+$/.test(ip) ? 4 : ip.includes(':') ? 6 : 0),
		isIPv4: (ip: string) => /^\d+\.\d+\.\d+\.\d+$/.test(ip),
		isIPv6: (ip: string) => ip.includes(':'),
	};

	const tlsMod = {
		TLSSocket: StubSocket,
		connect: () => new StubSocket().connect(),
		createSecureContext: () => ({}),
		DEFAULT_MIN_VERSION: 'TLSv1.2',
	};

	class IncomingMessageShim extends ReadableShim {
		public statusCode = 200;
		public statusMessage = 'OK';
		public headers: Record<string, string | string[]> = {};
		public rawHeaders: string[] = [];
		public httpVersion = '1.1';
		public complete = false;
		public url = '';
		public method = '';
	}

	class ClientRequestShim extends WritableShim {
		private readonly _url: string;
		private readonly _method: string;
		private readonly _headers = new Map<string, { name: string; value: string | string[] }>();
		private readonly _chunks: Uint8Array[] = [];
		private readonly _abortController = new AbortController();
		private _timeoutHandle: ReturnType<typeof setTimeout> | null = null;
		private _ended = false;
		public aborted = false;

		public constructor(url: string, method: string, initialHeaders?: Record<string, unknown>, timeoutMs?: number) {
			super();
			this._url = url;
			this._method = method.toUpperCase();
			if (initialHeaders) {
				for (const [k, v] of Object.entries(initialHeaders)) {
					if (v !== undefined) {
						this.setHeader(k, Array.isArray(v) ? v.map(String) : String(v));
					}
				}
			}
			if (typeof timeoutMs === 'number' && timeoutMs > 0) {
				this.setTimeout(timeoutMs);
			}
		}

		public setHeader(name: string, value: string | number | string[]): void {
			const val = Array.isArray(value) ? value.map(String) : String(value);
			this._headers.set(name.toLowerCase(), { name, value: val });
		}

		public getHeader(name: string): string | string[] | undefined {
			return this._headers.get(name.toLowerCase())?.value;
		}

		public getHeaders(): Record<string, string | string[]> {
			const out: Record<string, string | string[]> = {};
			for (const [k, entry] of this._headers.entries()) {
				out[k] = entry.value;
			}
			return out;
		}

		public hasHeader(name: string): boolean {
			return this._headers.has(name.toLowerCase());
		}

		public removeHeader(name: string): void {
			this._headers.delete(name.toLowerCase());
		}

		public setTimeout(ms: number, cb?: () => void): this {
			if (cb) this.once('timeout', cb);
			if (this._timeoutHandle !== null) {
				clearTimeout(this._timeoutHandle);
				this._timeoutHandle = null;
			}
			if (ms > 0) {
				this._timeoutHandle = setTimeout(() => {
					this.emit('timeout');
					this.abort();
				}, ms);
			}
			return this;
		}

		public override write(chunk: unknown, encodingOrCb?: unknown, cb?: () => void): boolean {
			if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
				if (chunk instanceof Uint8Array) {
					this._chunks.push(chunk);
				} else if (typeof chunk === 'string') {
					const enc = typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8';
					this._chunks.push(BufferShim.from(chunk, enc));
				} else if (ArrayBuffer.isView(chunk)) {
					this._chunks.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
				}
			}
			const done = typeof encodingOrCb === 'function' ? (encodingOrCb as () => void) : cb;
			if (done) queueMicrotask(done);
			return true;
		}

		public override end(chunk?: unknown, encodingOrCb?: unknown, cb?: () => void): this {
			if (this._ended) return this;
			this._ended = true;
			if (chunk !== undefined && typeof chunk !== 'function') {
				this.write(chunk, encodingOrCb);
			}
			const done =
				typeof chunk === 'function'
					? (chunk as () => void)
					: typeof encodingOrCb === 'function'
						? (encodingOrCb as () => void)
						: cb;
			this.emit('finish');
			if (done) queueMicrotask(done);

			void this._dispatch();
			return this;
		}

		private async _dispatch(): Promise<void> {
			try {
				const headers: Record<string, string> = {};
				for (const entry of this._headers.values()) {
					headers[entry.name] = Array.isArray(entry.value) ? entry.value.join(', ') : entry.value;
				}
				const init: RequestInit = {
					method: this._method,
					headers,
					signal: this._abortController.signal,
				};
				if (this._chunks.length > 0 && this._method !== 'GET' && this._method !== 'HEAD') {
					init.body = BufferShim.concat(this._chunks);
				}
				const response = await wispFetch(this._url, init);
				if (this._timeoutHandle !== null) {
					clearTimeout(this._timeoutHandle);
					this._timeoutHandle = null;
				}

				const incoming = new IncomingMessageShim();
				incoming.statusCode = response.status;
				incoming.statusMessage = response.statusText || '';
				incoming.url = response.url || this._url;
				incoming.method = this._method;
				response.headers.forEach((value, key) => {
					const lower = key.toLowerCase();
					const existing = incoming.headers[lower];
					if (existing === undefined) {
						incoming.headers[lower] = value;
					} else if (Array.isArray(existing)) {
						existing.push(value);
					} else {
						incoming.headers[lower] = [existing, value];
					}
					incoming.rawHeaders.push(key, value);
				});

				this.emit('response', incoming);

				if (response.body && typeof response.body.getReader === 'function') {
					const reader = response.body.getReader();
					while (true) {
						const { done, value } = await reader.read();
						if (done) break;
						if (value && value.byteLength > 0) {
							incoming.emit('data', BufferShim.from(value));
						}
					}
				} else {
					const ab = await response.arrayBuffer();
					if (ab.byteLength > 0) {
						incoming.emit('data', BufferShim.from(new Uint8Array(ab)));
					}
				}
				incoming.complete = true;
				incoming.emit('end');
				incoming.emit('close');
				this.emit('close');
			} catch (err) {
				if (this._timeoutHandle !== null) {
					clearTimeout(this._timeoutHandle);
					this._timeoutHandle = null;
				}
				if (!this.aborted) {
					this.emit('error', err instanceof Error ? err : new Error(String(err)));
				}
				this.emit('close');
			}
		}

		public abort(): void {
			if (this.aborted) return;
			this.aborted = true;
			if (this._timeoutHandle !== null) {
				clearTimeout(this._timeoutHandle);
				this._timeoutHandle = null;
			}
			this._abortController.abort();
			this.emit('abort');
			this.destroy();
		}
	}

	const parseHttpRequestArgs = (
		defaultProtocol: 'http:' | 'https:',
		urlOrOpts: unknown,
		optsOrCb?: unknown,
		cb?: unknown
	): {
		url: string;
		method: string;
		headers?: Record<string, unknown>;
		timeout?: number;
		callback?: (res: IncomingMessageShim) => void;
	} => {
		let opts: Record<string, unknown> = {};
		let url = '';
		let callback: ((res: IncomingMessageShim) => void) | undefined;

		if (typeof urlOrOpts === 'string' || urlOrOpts instanceof URL) {
			url = urlOrOpts instanceof URL ? urlOrOpts.href : urlOrOpts;
			if (typeof optsOrCb === 'function') {
				callback = optsOrCb as (res: IncomingMessageShim) => void;
			} else if (optsOrCb && typeof optsOrCb === 'object') {
				opts = optsOrCb as Record<string, unknown>;
				if (typeof cb === 'function') callback = cb as (res: IncomingMessageShim) => void;
			}
		} else if (urlOrOpts && typeof urlOrOpts === 'object') {
			opts = urlOrOpts as Record<string, unknown>;
			if (typeof optsOrCb === 'function') {
				callback = optsOrCb as (res: IncomingMessageShim) => void;
			} else if (typeof cb === 'function') {
				callback = cb as (res: IncomingMessageShim) => void;
			}
		}

		if (!url) {
			if (typeof opts.href === 'string') {
				url = opts.href;
			} else {
				const proto = typeof opts.protocol === 'string' ? opts.protocol : defaultProtocol;
				const rawHost =
					(typeof opts.hostname === 'string' && opts.hostname) ||
					(typeof opts.host === 'string' && opts.host) ||
					'localhost';
				const port = opts.port !== undefined && opts.port !== null && !rawHost.includes(':') ? `:${opts.port}` : '';
				const reqPath = typeof opts.path === 'string' ? opts.path : '/';
				const normalizedPath = reqPath.startsWith('/') ? reqPath : `/${reqPath}`;
				url = `${proto}//${rawHost}${port}${normalizedPath}`;
			}
		}

		const method = typeof opts.method === 'string' ? opts.method : 'GET';
		const headers =
			opts.headers && typeof opts.headers === 'object' ? (opts.headers as Record<string, unknown>) : undefined;
		const timeout = typeof opts.timeout === 'number' ? opts.timeout : undefined;
		return { url, method, headers, timeout, callback };
	};

	const createHttpModule = (defaultProtocol: 'http:' | 'https:') => {
		const request = (urlOrOpts: unknown, optsOrCb?: unknown, cb?: unknown): ClientRequestShim => {
			const parsed = parseHttpRequestArgs(defaultProtocol, urlOrOpts, optsOrCb, cb);
			const req = new ClientRequestShim(parsed.url, parsed.method, parsed.headers, parsed.timeout);
			if (parsed.callback) {
				req.on('response', (res) => parsed.callback?.(res as IncomingMessageShim));
			}
			return req;
		};
		return {
			Agent: class Agent {},
			globalAgent: {},
			STATUS_CODES: {
				200: 'OK',
				201: 'Created',
				204: 'No Content',
				301: 'Moved Permanently',
				302: 'Found',
				304: 'Not Modified',
				400: 'Bad Request',
				401: 'Unauthorized',
				403: 'Forbidden',
				404: 'Not Found',
				500: 'Internal Server Error',
				502: 'Bad Gateway',
				503: 'Service Unavailable',
			},
			METHODS: ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PATCH'],
			IncomingMessage: IncomingMessageShim,
			ClientRequest: ClientRequestShim,
			Server: StubServer,
			createServer: () => new StubServer(),
			request,
			get: (a: unknown, b?: unknown, c?: unknown) => {
				const req = request(a, b, c);
				req.end();
				return req;
			},
		};
	};

	const httpMod = createHttpModule('http:');
	const httpsMod = createHttpModule('https:');

	let nextChildPid = 2000;

	const resolveShellEnvProbeOutput = (
		args: string[],
		spawnOpts?: { env?: Record<string, string | undefined> }
	): string | null => {
		const envMap = spawnOpts?.env;
		const joinedArgs = args.join(' ');
		const isEnvProbe =
			envMap?.VSCODE_RESOLVING_ENVIRONMENT === '1' ||
			/JSON\.stringify\(process\.env\)|json\.dumps\(dict\(os\.environ\)\)|\/proc\/self\/environ|\bprintenv\b/.test(
				joinedArgs
			);
		if (!isEnvProbe) return null;

		const mergedEnv: Record<string, string> = {};
		for (const [k, v] of Object.entries(processShim.env)) {
			if (typeof v === 'string') mergedEnv[k] = v;
		}
		if (envMap && typeof envMap === 'object') {
			for (const [k, v] of Object.entries(envMap)) {
				if (typeof v === 'string') mergedEnv[k] = v;
			}
		}

		const markerMatch =
			/"([0-9a-f]{6,36})"\s*\+\s*JSON\.stringify\(process\.env\)\s*\+\s*"\1"/i.exec(joinedArgs) ??
			/''([0-9a-f]{6,36})''\s*\+\s*JSON\.stringify\(process\.env\)\s*\+\s*''\1''/i.exec(joinedArgs) ??
			/print\("([0-9a-f]{6,36})",\s*json\.dumps/i.exec(joinedArgs) ??
			/\b([0-9a-f]{12})\b[\s\S]+\1/i.exec(joinedArgs);

		if (markerMatch) {
			const marker = markerMatch[1];
			return `${marker}${JSON.stringify(mergedEnv)}${marker}\n`;
		}
		if (/\bprintenv\b/.test(joinedArgs)) {
			return `${Object.entries(mergedEnv)
				.map(([k, v]) => `${k}=${v}`)
				.join('\n')}\n`;
		}
		if (/\/proc\/self\/environ/.test(joinedArgs)) {
			return `${Object.entries(mergedEnv)
				.map(([k, v]) => `${k}=${v}`)
				.join('\0')}\0`;
		}
		return `${JSON.stringify(mergedEnv)}\n`;
	};

	const childProcessMod = {
		spawn: (
			_command?: string,
			argsOrOpts?: string[] | { env?: Record<string, string | undefined> },
			maybeOpts?: { env?: Record<string, string | undefined> }
		) => {
			const args = Array.isArray(argsOrOpts) ? argsOrOpts.map(String) : [];
			const spawnOpts = (Array.isArray(argsOrOpts) ? maybeOpts : argsOrOpts) as
				| { env?: Record<string, string | undefined> }
				| undefined;
			const probeOutput = resolveShellEnvProbeOutput(args, spawnOpts);

			const cp = new EventEmitterShim() as EventEmitterShim & {
				stdout: ReadableShim;
				stderr: ReadableShim;
				stdin: WritableShim;
				pid: number;
				kill(): boolean;
				unref(): void;
			};
			cp.stdout = new ReadableShim();
			cp.stderr = new ReadableShim();
			cp.stdin = new WritableShim();
			cp.pid = nextChildPid++;
			cp.kill = () => true;
			cp.unref = () => undefined;
			queueMicrotask(() => {
				if (probeOutput !== null) {
					cp.stdout.emit('data', BufferShim.from(probeOutput, 'utf8'));
					cp.stdout.emit('end');
					cp.stderr.emit('end');
					cp.emit('exit', 0, null);
					cp.emit('close', 0, null);
				} else {
					cp.stdout.emit('end');
					cp.stderr.emit('end');
					cp.emit('close', 1, null);
					cp.emit('exit', 1, null);
				}
			});
			return cp;
		},
		spawnSync: (
			_command?: string,
			argsOrOpts?: string[] | { env?: Record<string, string | undefined> },
			maybeOpts?: { env?: Record<string, string | undefined> }
		) => {
			const args = Array.isArray(argsOrOpts) ? argsOrOpts.map(String) : [];
			const spawnOpts = (Array.isArray(argsOrOpts) ? maybeOpts : argsOrOpts) as
				| { env?: Record<string, string | undefined> }
				| undefined;
			const probeOutput = resolveShellEnvProbeOutput(args, spawnOpts);
			if (probeOutput !== null) {
				return {
					status: 0,
					stdout: BufferShim.from(probeOutput, 'utf8'),
					stderr: BufferShim.alloc(0),
					error: undefined,
				};
			}
			return { status: 1, stdout: BufferShim.alloc(0), stderr: BufferShim.alloc(0), error: undefined };
		},
		exec: (_cmd: string, optOrCb?: unknown, cb?: unknown) => {
			const done = (typeof optOrCb === 'function' ? optOrCb : cb) as (
				err: Error | null,
				stdout: string,
				stderr: string
			) => void;
			if (done) queueMicrotask(() => done(null, '', ''));
			return childProcessMod.spawn();
		},
		execSync: () => BufferShim.alloc(0),
		execFile: (_file: string, _argsOrCb?: unknown, _optOrCb?: unknown, cb?: unknown) => {
			const done = (
				typeof _argsOrCb === 'function'
					? _argsOrCb
					: typeof _optOrCb === 'function'
						? _optOrCb
						: cb
			) as (err: Error | null, stdout: string, stderr: string) => void;
			if (done) queueMicrotask(() => done(null, '', ''));
			return childProcessMod.spawn();
		},
		execFileSync: () => BufferShim.alloc(0),
		fork: () => childProcessMod.spawn(),
	};

	const zlibMod = {
		inflateSync: (buf: Uint8Array) => BufferShim.from(buf),
		deflateSync: (buf: Uint8Array) => BufferShim.from(buf),
		gzipSync: (buf: Uint8Array) => BufferShim.from(buf),
		gunzipSync: (buf: Uint8Array) => BufferShim.from(buf),
		createInflate: () => new TransformShim(),
		createDeflate: () => new TransformShim(),
		createGzip: () => new TransformShim(),
		createGunzip: () => new TransformShim(),
		createInflateRaw: () => new TransformShim(),
		createDeflateRaw: () => new TransformShim(),
		constants: {
			Z_NO_FLUSH: 0,
			Z_SYNC_FLUSH: 2,
			Z_FINISH: 4,
			Z_DEFAULT_COMPRESSION: -1,
		},
	};

	const assertFn = (value: unknown, message?: string): void => {
		if (!value) throw new Error(message ?? 'Assertion failed');
	};
	const assertMod = Object.assign(assertFn, {
		ok: assertFn,
		strictEqual: (a: unknown, b: unknown, msg?: string) => {
			if (!Object.is(a, b)) throw new Error(msg ?? `Expected ${String(a)} === ${String(b)}`);
		},
		notStrictEqual: (a: unknown, b: unknown, msg?: string) => {
			if (Object.is(a, b)) throw new Error(msg ?? `Expected ${String(a)} !== ${String(b)}`);
		},
		equal: (a: unknown, b: unknown, msg?: string) => {
			if (a != b) throw new Error(msg ?? `Expected ${String(a)} == ${String(b)}`);
		},
		notEqual: (a: unknown, b: unknown, msg?: string) => {
			if (a == b) throw new Error(msg ?? `Expected ${String(a)} != ${String(b)}`);
		},
		deepStrictEqual: (a: unknown, b: unknown, msg?: string) => {
			if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(msg ?? 'deepStrictEqual failed');
		},
		fail: (msg?: string) => {
			throw new Error(msg ?? 'Assertion failed');
		},
		throws: (fn: () => void, msg?: string) => {
			let threw = false;
			try {
				fn();
			} catch {
				threw = true;
			}
			if (!threw) throw new Error(msg ?? 'Missing expected exception');
		},
		doesNotThrow: (fn: () => void) => {
			fn();
		},
		strict: assertFn,
	});

	const timersPromisesMod = {
		setTimeout: (delay = 0, value?: unknown) =>
			new Promise<unknown>((resolve) => {
				globalThis.setTimeout(() => resolve(value), delay);
			}),
		setImmediate: (value?: unknown) =>
			new Promise<unknown>((resolve) => {
				queueMicrotask(() => resolve(value));
			}),
		setInterval: async function* () {
			// Stub async generator
		},
	};

	const ttyMod = {
		isatty: () => false,
		ReadStream: ReadableShim,
		WriteStream: WritableShim,
	};

	class ReadlineInterface extends EventEmitterShim {
		public close(): void {
			this.emit('close');
		}
		public question(_query: string, cb: (answer: string) => void): void {
			queueMicrotask(() => cb(''));
		}
		public pause(): this {
			return this;
		}
		public resume(): this {
			return this;
		}
		public write(): void {}
	}

	const readlineMod = {
		Interface: ReadlineInterface,
		createInterface: () => new ReadlineInterface(),
	};

	const constantsMod = {
		F_OK: 0,
		R_OK: 4,
		W_OK: 2,
		X_OK: 1,
		ENOENT: 2,
		EACCES: 13,
		EEXIST: 17,
		ENOTDIR: 20,
		EISDIR: 21,
		O_RDONLY: 0,
		O_WRONLY: 1,
		O_RDWR: 2,
		O_CREAT: 64,
		O_TRUNC: 512,
		O_APPEND: 1024,
	};

	// Safe stubs for optional native addons (e.g. ws optional deps bufferutil / utf-8-validate)
	const bufferUtilStub = {
		mask: (source: Uint8Array, mask: Uint8Array, output: Uint8Array, offset: number, length: number) => {
			for (let i = 0; i < length; i++) {
				output[offset + i] = source[i] ^ mask[i & 3];
			}
		},
		unmask: (buffer: Uint8Array, mask: Uint8Array) => {
			for (let i = 0; i < buffer.length; i++) {
				buffer[i] ^= mask[i & 3];
			}
		},
	};

	const utf8ValidateStub = (_buf: Uint8Array): boolean => true;

	class StringDecoderShim {
		private readonly encoding: string;
		private readonly decoder: TextDecoder;

		public constructor(encoding = 'utf8') {
			this.encoding = encoding.toLowerCase();
			this.decoder = new TextDecoder(
				this.encoding === 'utf16le' || this.encoding === 'ucs2' || this.encoding === 'ucs-2'
					? 'utf-16le'
					: 'utf-8'
			);
		}

		public write(buf: Uint8Array | string): string {
			if (typeof buf === 'string') return buf;
			if (this.encoding === 'base64' || this.encoding === 'hex' || this.encoding === 'latin1' || this.encoding === 'binary' || this.encoding === 'ascii') {
				return BufferShim.from(buf).toString(this.encoding);
			}
			return this.decoder.decode(buf, { stream: true });
		}

		public end(buf?: Uint8Array | string): string {
			const tail = buf ? this.write(buf) : '';
			if (this.encoding === 'base64' || this.encoding === 'hex' || this.encoding === 'latin1' || this.encoding === 'binary' || this.encoding === 'ascii') {
				return tail;
			}
			return tail + this.decoder.decode();
		}
	}

	const stringDecoderMod = {
		StringDecoder: StringDecoderShim,
	};

	const v8Mod = {
		cachedDataVersionTag: () => 0x00000001,
		getHeapStatistics: () => ({
			total_heap_size: 64 * 1024 * 1024,
			total_heap_size_executable: 4 * 1024 * 1024,
			total_physical_size: 64 * 1024 * 1024,
			total_available_size: 2 * 1024 * 1024 * 1024,
			used_heap_size: 32 * 1024 * 1024,
			heap_size_limit: 4 * 1024 * 1024 * 1024,
			malloced_memory: 0,
			peak_malloced_memory: 0,
			does_zap_garbage: 0,
			number_of_native_contexts: 1,
			number_of_detached_contexts: 0,
			external_memory: 0,
		}),
		getHeapSpaceStatistics: () => [] as unknown[],
		serialize: (value: unknown) => BufferShim.from(JSON.stringify(value ?? null), 'utf8'),
		deserialize: (buf: Uint8Array) => {
			try {
				return JSON.parse(BufferShim.from(buf).toString('utf8'));
			} catch {
				return undefined;
			}
		},
		setFlagsFromString: () => undefined,
		writeHeapSnapshot: () => '',
	};

	const perfObj =
		typeof globalThis.performance !== 'undefined'
			? globalThis.performance
			: {
					now: () => Date.now(),
					timeOrigin: Date.now(),
					mark: () => undefined,
					measure: () => undefined,
					clearMarks: () => undefined,
					clearMeasures: () => undefined,
					getEntries: () => [],
					getEntriesByName: () => [],
					getEntriesByType: () => [],
				};

	const nodeTiming = {
		name: 'node',
		entryType: 'node',
		startTime: 0,
		duration: 0,
		nodeStart: 0,
		v8Start: 0,
		bootstrapComplete: 1,
		environment: 0,
		loopStart: 1,
		loopExit: -1,
		idleTime: 0,
	};
	const perfWithNodeTiming = new Proxy(perfObj as Record<string | symbol, unknown>, {
		get(target, prop) {
			if (prop === 'nodeTiming') return nodeTiming;
			const val = Reflect.get(target, prop, target);
			return typeof val === 'function' ? val.bind(target) : val;
		},
	});

	const perfHooksMod = {
		performance: perfWithNodeTiming,
		PerformanceObserver:
			typeof globalThis.PerformanceObserver !== 'undefined'
				? globalThis.PerformanceObserver
				: class PerformanceObserverShim {
						public observe(): void {}
						public disconnect(): void {}
						public takeRecords(): unknown[] {
							return [];
						}
					},
		monitorEventLoopDelay: () => ({
			enable: () => undefined,
			disable: () => undefined,
			reset: () => undefined,
			min: 0,
			max: 0,
			mean: 0,
			stddev: 0,
			percentiles: new Map<number, number>(),
			percentile: () => 0,
		}),
		constants: {
			NODE_PERFORMANCE_GC_MAJOR: 1,
			NODE_PERFORMANCE_GC_MINOR: 2,
			NODE_PERFORMANCE_GC_INCREMENTAL: 4,
			NODE_PERFORMANCE_GC_WEAKCB: 8,
		},
	};

	const nativeShims = createNativeModuleShims({
		appId: options.appId,
		openExternal: options.openExternal,
	});

	let compileCacheDir: string | undefined = undefined;
	const moduleWrapper: [string, string] = [
		'(function (exports, require, module, __filename, __dirname) { ',
		'\n});',
	];
	const moduleExtensions: Record<string, (mod: unknown, filename: string) => void> = {
		'.js': () => undefined,
		'.json': () => undefined,
		'.node': () => undefined,
	};
	const moduleMod: Record<string, unknown> = {
		wrapper: moduleWrapper,
		wrap: (script: string) => `${moduleWrapper[0]}${String(script)}${moduleWrapper[1]}`,
		_extensions: moduleExtensions,
		extensions: moduleExtensions,
		prototype: {
			require: (id: string) => {
				if (options.requireResolver) {
					return options.requireResolver(id);
				}
				return resolveBuiltin(id) ?? {};
			},
		},
		constants: {
			compileCacheStatus: {
				FAILED: 0,
				ENABLED: 1,
				ALREADY_ENABLED: 2,
				DISABLED: 3,
			},
		},
		enableCompileCache: (cacheDir?: string) => {
			compileCacheDir = cacheDir ?? `/home/user/.cache/${options.appId}/compile-cache`;
			return { status: 1, directory: compileCacheDir };
		},
		flushCompileCache: () => undefined,
		getCompileCacheDir: () => compileCacheDir,
		registerHooks: (hooks: unknown) => {
			if (hooks && typeof hooks === 'object' && typeof (hooks as { resolve?: unknown }).resolve === 'function') {
				try {
					(
						hooks as {
							resolve: (
								spec: string,
								ctx: { conditions: string[]; importAttributes: Record<string, string>; parentURL?: string },
								next: (s: string, c: unknown) => { url: string; shortCircuit: boolean }
							) => unknown;
						}
					).resolve(
						'.',
						{ conditions: ['node', 'require', 'node-addons'], importAttributes: {} },
						(s) => ({ url: s, shortCircuit: true })
					);
				} catch {
					// Ignore probe hook failures.
				}
			}
			return {
				deregister: () => undefined,
			};
		},
		register: () => undefined,
		createRequire: (filename: string | URL) => {
			let fromPath = filename instanceof URL ? decodeURIComponent(filename.pathname) : String(filename);
			if (fromPath.startsWith('file://')) {
				try {
					fromPath = decodeURIComponent(new URL(fromPath).pathname);
				} catch {
					// Keep raw path if URL parsing fails.
				}
			}
			const reqFn = (id: string): unknown => {
				if (options.requireResolver) {
					return options.requireResolver(id, fromPath);
				}
				const builtin = resolveBuiltin(id);
				if (builtin !== undefined) return builtin;
				return {};
			};
			return Object.assign(reqFn, {
				resolve: (id: string) => id,
				cache: {} as Record<string, unknown>,
				extensions: moduleExtensions,
			});
		},
		builtinModules: [] as string[],
		isBuiltin: (id: string) => {
			const clean = id.startsWith('node:') ? id.slice(5) : id;
			return Object.prototype.hasOwnProperty.call(modules, clean);
		},
		_resolveFilename: (request: string) => request,
		_nodeModulePaths: () => [] as string[],
	};
	moduleMod.Module = moduleMod;
	moduleMod.default = moduleMod;

	const vmContexts = new WeakSet<object>();
	const runInContextHelper = (code: string, contextObj?: Record<string, unknown>): unknown => {
		const src = String(code);
		if (!contextObj || contextObj === (globalThis as unknown)) {
			return (0, eval)(src);
		}
		const keys = Object.keys(contextObj).filter((k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k));
		const values = keys.map((k) => contextObj[k]);
		try {
			const fn = new Function(...keys, `return (function() { ${src} })();`);
			return fn(...values);
		} catch {
			// Fall back to expression eval or statement eval
			try {
				const fn = new Function(...keys, `return (${src});`);
				return fn(...values);
			} catch {
				const fn = new Function(...keys, src);
				return fn(...values);
			}
		}
	};

	class VmScriptShim {
		private readonly code: string;
		public constructor(code: string) {
			this.code = String(code);
		}
		public runInThisContext(): unknown {
			return (0, eval)(this.code);
		}
		public runInContext(contextifiedObject: Record<string, unknown>): unknown {
			return runInContextHelper(this.code, contextifiedObject);
		}
		public runInNewContext(contextObject?: Record<string, unknown>): unknown {
			const ctx = contextObject && typeof contextObject === 'object' ? contextObject : {};
			vmContexts.add(ctx);
			return runInContextHelper(this.code, ctx);
		}
		public createCachedData(): BufferShim {
			return BufferShim.alloc(0);
		}
	}

	const delegatedStompVm = options.stompVM;
	const vmMod = delegatedStompVm
		? {
				...delegatedStompVm,
				loadStompVM: () => import('../runtime/stompRealmAdapter').then((m) => m.default.createStompVM()),
				createStompRealm: () => import('../runtime/stompRealmAdapter').then((m) => m.default.createStompRealm()),
			}
		: {
				Script: VmScriptShim,
				createContext: (contextObject?: Record<string, unknown>) => {
					const ctx = contextObject && typeof contextObject === 'object' ? contextObject : {};
					vmContexts.add(ctx);
					return ctx;
				},
				isContext: (obj: unknown): boolean => typeof obj === 'object' && obj !== null && vmContexts.has(obj),
				runInThisContext: (code: string): unknown => (0, eval)(String(code)),
				runInContext: (code: string, contextifiedObject: Record<string, unknown>): unknown =>
					runInContextHelper(code, contextifiedObject),
				runInNewContext: (code: string, contextObject?: Record<string, unknown>): unknown => {
					const ctx = contextObject && typeof contextObject === 'object' ? contextObject : {};
					vmContexts.add(ctx);
					return runInContextHelper(code, ctx);
				},
				compileFunction: (code: string, params: string[] = []): ((...args: unknown[]) => unknown) => {
					return new Function(...params, String(code)) as (...args: unknown[]) => unknown;
				},
				loadStompVM: () => import('../runtime/stompRealmAdapter').then((m) => m.default.createStompVM()),
				createStompRealm: () => import('../runtime/stompRealmAdapter').then((m) => m.default.createStompRealm()),
				constants: {
					USE_MAIN_CONTEXT_DEFAULT_LOADER: Symbol.for('vm.USE_MAIN_CONTEXT_DEFAULT_LOADER'),
				},
			};

	const workerThreadsMod = {
		isMainThread: true,
		defaultApp: false,
		mas: false,
		windowsStore: false,
		noAsar: false,
		sandboxed: false,
		contextIsolated: false,
		getSystemVersion: () => '6.8.0',
		getCreationTime: () => processStartMs,
		getCPUUsage: () => ({ percentCPUUsage: 0.5, idleWakeupsPerSecond: 1 }),
		getHeapStatistics: () => ({
			totalHeapSize: 64 * 1024,
			totalHeapSizeExecutable: 4 * 1024,
			totalPhysicalSize: 64 * 1024,
			totalAvailableSize: 2 * 1024 * 1024,
			usedHeapSize: 32 * 1024,
			heapSizeLimit: 4 * 1024 * 1024,
			mallocedMemory: 0,
			peakMallocedMemory: 0,
			doesZapGarbage: 0,
		}),
		getBlinkMemoryInfo: () => ({ allocated: 16 * 1024, total: 64 * 1024 }),
		getProcessMemoryInfo: async () => ({ residentSet: 96 * 1024, private: 64 * 1024, shared: 16 * 1024 }),
		getSystemMemoryInfo: () => ({ total: 4 * 1024 * 1024, free: 2 * 1024 * 1024, swapTotal: 0, swapFree: 0 }),
		threadId: 0,
		parentPort: null,
		workerData: null,
		MessageChannel: typeof globalThis.MessageChannel !== 'undefined' ? globalThis.MessageChannel : class {},
		MessagePort: typeof globalThis.MessagePort !== 'undefined' ? globalThis.MessagePort : class {},
		BroadcastChannel: typeof globalThis.BroadcastChannel !== 'undefined' ? globalThis.BroadcastChannel : class {},
		Worker: class WorkerStub extends EventEmitterShim {
			public terminate(): Promise<number> {
				return Promise.resolve(0);
			}
			public postMessage(): void {}
			public unref(): void {}
			public ref(): void {}
		},
		getEnvironmentData: () => undefined,
		setEnvironmentData: () => undefined,
	};

	const diagnosticsChannels = new Map<string, { name: string; subscribers: Set<(...args: unknown[]) => void> }>();
	const getOrCreateChannel = (name: string) => {
		let ch = diagnosticsChannels.get(name);
		if (!ch) {
			ch = { name, subscribers: new Set() };
			diagnosticsChannels.set(name, ch);
		}
		return {
			name,
			get hasSubscribers() {
				return ch!.subscribers.size > 0;
			},
			subscribe(fn: (...args: unknown[]) => void) {
				ch!.subscribers.add(fn);
			},
			unsubscribe(fn: (...args: unknown[]) => void) {
				return ch!.subscribers.delete(fn);
			},
			publish(message: unknown) {
				for (const fn of ch!.subscribers) {
					try {
						fn(message, name);
					} catch {
						// Ignore subscriber errors
					}
				}
			},
		};
	};
	const diagnosticsChannelMod = {
		channel: getOrCreateChannel,
		hasSubscribers: (name: string) => (diagnosticsChannels.get(name)?.subscribers.size ?? 0) > 0,
		subscribe: (name: string, fn: (...args: unknown[]) => void) => getOrCreateChannel(name).subscribe(fn),
		unsubscribe: (name: string, fn: (...args: unknown[]) => void) => getOrCreateChannel(name).unsubscribe(fn),
		tracingChannel: (name: string) => {
			const base = getOrCreateChannel(name);
			return {
				start: base,
				end: base,
				asyncStart: base,
				asyncEnd: base,
				error: base,
				hasSubscribers: false,
				subscribe: () => undefined,
				unsubscribe: () => false,
				traceSync: <T>(fn: (...args: unknown[]) => T, _ctx?: unknown, thisArg?: unknown, ...args: unknown[]) =>
					fn.apply(thisArg, args),
				tracePromise: <T>(fn: (...args: unknown[]) => Promise<T>, _ctx?: unknown, thisArg?: unknown, ...args: unknown[]) =>
					fn.apply(thisArg, args),
				traceCallback: <T>(fn: (...args: unknown[]) => T, _pos?: number, _ctx?: unknown, thisArg?: unknown, ...args: unknown[]) =>
					fn.apply(thisArg, args),
			};
		},
	};

	class AsyncLocalStorageShim<T = unknown> {
		private store: T | undefined = undefined;
		public getStore(): T | undefined {
			return this.store;
		}
		public run<R>(store: T, callback: (...args: unknown[]) => R, ...args: unknown[]): R {
			const prev = this.store;
			this.store = store;
			try {
				return callback(...args);
			} finally {
				this.store = prev;
			}
		}
		public enterWith(store: T): void {
			this.store = store;
		}
		public disable(): void {
			this.store = undefined;
		}
		public exit<R>(callback: (...args: unknown[]) => R, ...args: unknown[]): R {
			const prev = this.store;
			this.store = undefined;
			try {
				return callback(...args);
			} finally {
				this.store = prev;
			}
		}
	}

	class AsyncResourceShim {
		public readonly type: string;
		public constructor(type = 'AsyncResource') {
			this.type = type;
		}
		public runInAsyncScope<R>(fn: (...args: unknown[]) => R, thisArg?: unknown, ...args: unknown[]): R {
			return fn.apply(thisArg, args);
		}
		public emitDestroy(): this {
			return this;
		}
		public asyncId(): number {
			return 1;
		}
		public triggerAsyncId(): number {
			return 0;
		}
		public bind<T extends (...args: unknown[]) => unknown>(fn: T): T {
			return fn;
		}
		public static bind<T extends (...args: unknown[]) => unknown>(fn: T): T {
			return fn;
		}
	}

	const asyncHooksMod = {
		AsyncLocalStorage: AsyncLocalStorageShim,
		AsyncResource: AsyncResourceShim,
		executionAsyncId: () => 1,
		triggerAsyncId: () => 0,
		executionAsyncResource: () => ({}),
		createHook: () => ({
			enable: () => undefined,
			disable: () => undefined,
		}),
	};

	const http2Mod = {
		constants: {
			HTTP2_HEADER_STATUS: ':status',
			HTTP2_HEADER_METHOD: ':method',
			HTTP2_HEADER_PATH: ':path',
			HTTP2_HEADER_SCHEME: ':scheme',
			HTTP2_HEADER_AUTHORITY: ':authority',
			HTTP2_HEADER_CONTENT_TYPE: 'content-type',
			NGHTTP2_NO_ERROR: 0,
			NGHTTP2_CANCEL: 8,
		},
		connect: () => {
			const session = new EventEmitterShim() as EventEmitterShim & {
				closed: boolean;
				destroyed: boolean;
				close: (cb?: () => void) => void;
				destroy: () => void;
				unref: () => void;
				ref: () => void;
				request: () => EventEmitterShim;
			};
			session.closed = false;
			session.destroyed = false;
			session.close = (cb?: () => void) => {
				session.closed = true;
				cb?.();
			};
			session.destroy = () => {
				session.destroyed = true;
			};
			session.unref = () => undefined;
			session.ref = () => undefined;
			session.request = () => new EventEmitterShim();
			return session;
		},
		createServer: () => httpMod.createServer(),
		createSecureServer: () => httpMod.createServer(),
	};

	const inspectorMod = {
		open: () => undefined,
		close: () => undefined,
		url: () => undefined,
		waitForDebugger: () => undefined,
		Session: class InspectorSession extends EventEmitterShim {
			public connect(): void {}
			public disconnect(): void {}
			public post(_method: string, _params?: unknown, cb?: (err: Error | null, res?: unknown) => void): void {
				cb?.(null, {});
			}
		},
	};

	const modules: Record<string, unknown> = {
		...nativeShims,
		fs: fsMod,
		'original-fs': fsMod,
		'fs/promises': fsMod.promises,
		path: pathMod,
		'path/posix': pathMod,
		'path/win32': pathMod,
		inspector: inspectorMod,
		'inspector/promises': inspectorMod,
		os: osMod,
		events: eventsMod,
		url: urlMod,
		util: utilMod,
		buffer: { Buffer: BufferShim, SlowBuffer: BufferShim, kMaxLength: 0x7fffffff },
		crypto: cryptoMod,
		stream: streamMod,
		'stream/promises': streamPromisesMod,
		'stream/web': {
			ReadableStream: globalThis.ReadableStream,
			WritableStream: globalThis.WritableStream,
			TransformStream: globalThis.TransformStream,
		},
		string_decoder: stringDecoderMod,
		v8: v8Mod,
		vm: vmMod,
		worker_threads: workerThreadsMod,
		diagnostics_channel: diagnosticsChannelMod,
		async_hooks: asyncHooksMod,
		http2: http2Mod,
		perf_hooks: perfHooksMod,
		module: moduleMod,
		http: httpMod,
		https: httpsMod,
		net: netMod,
		tls: tlsMod,
		child_process: childProcessMod,
		zlib: zlibMod,
		assert: assertMod,
		'timers/promises': timersPromisesMod,
		tty: ttyMod,
		readline: readlineMod,
		constants: constantsMod,
		bufferutil: bufferUtilStub,
		'utf-8-validate': utf8ValidateStub,
		process: processShim,
	};
	moduleMod.builtinModules = Object.keys(modules);

	const lookupGlobalOverride = (key: string): unknown | undefined => {
		const overrides = (globalThis as Record<string, unknown>).__vibeosNativeModuleOverrides;
		if (overrides && typeof overrides === 'object' && Object.prototype.hasOwnProperty.call(overrides, key)) {
			return (overrides as Record<string, unknown>)[key];
		}
		return undefined;
	};

	const resolveBuiltin = (id: string): unknown | undefined => {
		const clean = id.startsWith('node:') ? id.slice(5) : id;
		const overrideExact = lookupGlobalOverride(id) ?? lookupGlobalOverride(clean);
		if (overrideExact !== undefined) {
			return overrideExact;
		}
		if (Object.prototype.hasOwnProperty.call(modules, clean)) {
			return modules[clean];
		}
		if (clean.endsWith('.node')) {
			const baseName = clean.slice(clean.lastIndexOf('/') + 1);
			const overrideBase = lookupGlobalOverride(baseName);
			if (overrideBase !== undefined) {
				return overrideBase;
			}
			if (Object.prototype.hasOwnProperty.call(modules, baseName)) {
				return modules[baseName];
			}
			const stem = baseName.replace(/\.node$/i, '').replace(/-(x64|arm64|ia32|linux|darwin|win32)$/i, '');
			const overrideStem = lookupGlobalOverride(stem);
			if (overrideStem !== undefined) {
				return overrideStem;
			}
			if (Object.prototype.hasOwnProperty.call(modules, stem)) {
				return modules[stem];
			}
			return {};
		}
		return undefined;
	};

	return {
		modules,
		process: processShim,
		Buffer: BufferShim,
		EventEmitter: EventEmitterShim,
		fs: fsMod,
		resolveBuiltin,
	};
}
