// Win32 Named Pipes, Anonymous Pipes, Mailslots, and Windows Device / Extended-Length Path Resolution.
// Provides real FIFO byte-stream and message-framed IPC for Win32 HLE without editing win32Hle.ts directly.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;

// Win32 handle and error constants
export const INVALID_HANDLE_VALUE = 0xffff_ffff;

export const ERROR_SUCCESS = 0;
export const ERROR_FILE_NOT_FOUND = 2;
export const ERROR_ACCESS_DENIED = 5;
export const ERROR_INVALID_HANDLE = 6;
export const ERROR_INVALID_PARAMETER = 87;
export const ERROR_BROKEN_PIPE = 109;
export const ERROR_SEM_TIMEOUT = 121;
export const ERROR_INSUFFICIENT_BUFFER = 122;
export const ERROR_PIPE_BUSY = 231;
export const ERROR_NO_DATA = 232;
export const ERROR_PIPE_NOT_CONNECTED = 233;
export const ERROR_MORE_DATA = 234;
export const ERROR_PIPE_CONNECTED = 535;
export const ERROR_PIPE_LISTENING = 536;

// CreateNamedPipe dwOpenMode flags
export const PIPE_ACCESS_INBOUND = 0x0000_0001;
export const PIPE_ACCESS_OUTBOUND = 0x0000_0002;
export const PIPE_ACCESS_DUPLEX = 0x0000_0003;
export const FILE_FLAG_FIRST_PIPE_INSTANCE = 0x0008_0000;
export const FILE_FLAG_OVERLAPPED = 0x4000_0000;
export const FILE_FLAG_WRITE_THROUGH = 0x8000_0000;

// CreateNamedPipe / SetNamedPipeHandleState / GetNamedPipeInfo flags
export const PIPE_WAIT = 0x0000_0000;
export const PIPE_NOWAIT = 0x0000_0001;
export const PIPE_READMODE_BYTE = 0x0000_0000;
export const PIPE_READMODE_MESSAGE = 0x0000_0002;
export const PIPE_TYPE_BYTE = 0x0000_0000;
export const PIPE_TYPE_MESSAGE = 0x0000_0004;
export const PIPE_CLIENT_END = 0x0000_0000;
export const PIPE_SERVER_END = 0x0000_0001;
export const PIPE_UNLIMITED_INSTANCES = 255;

// WaitNamedPipe / Mailslot constants
export const NMPWAIT_USE_DEFAULT_WAIT = 0x0000_0000;
export const NMPWAIT_WAIT_FOREVER = 0xffff_ffff;
export const NMPWAIT_NOWAIT = 0x0000_0001;
export const MAILSLOT_NO_MESSAGE = 0xffff_ffff;
export const MAILSLOT_WAIT_FOREVER = 0xffff_ffff;

// GetFileType constants
export const FILE_TYPE_UNKNOWN = 0x0000;
export const FILE_TYPE_DISK = 0x0001;
export const FILE_TYPE_CHAR = 0x0002;
export const FILE_TYPE_PIPE = 0x0003;

// Handle allocation base (disjoint from win32Hle, gdi, audio, threading, winNet, winGraphics, liberntDlls)
const PIPE_HANDLE_BASE = 0x0008_0010;
const PIPE_HANDLE_STEP = 4;
const DEFAULT_PIPE_BUF_SIZE = 4096;

export type WinDevicePath =
	| { kind: 'pipe'; name: string; server: string; rawPath: string }
	| { kind: 'mailslot'; name: string; server: string; rawPath: string }
	| { kind: 'nul'; rawPath: string }
	| { kind: 'conin'; rawPath: string }
	| { kind: 'conout'; rawPath: string }
	| { kind: 'con'; rawPath: string }
	| { kind: 'volume'; target: string; rawPath: string }
	| { kind: 'extended-file'; normalizedPath: string; rawPath: string }
	| { kind: 'unc'; server: string; share: string; path: string; normalizedPath: string; rawPath: string }
	| { kind: 'file'; normalizedPath: string; rawPath: string };

function toBackslashes(input: string): string {
	return input.replace(/\//g, '\\');
}

function classifyDeviceLeaf(leaf: string, rawPath: string): WinDevicePath | null {
	const trimmed = leaf.replace(/\\+$/, '');
	const upper = trimmed.toUpperCase();

	if (upper === 'NUL' || upper === 'NUL:') {
		return { kind: 'nul', rawPath };
	}
	if (upper === 'CONIN$') {
		return { kind: 'conin', rawPath };
	}
	if (upper === 'CONOUT$') {
		return { kind: 'conout', rawPath };
	}
	if (upper === 'CON' || upper === 'CON:') {
		return { kind: 'con', rawPath };
	}
	if (/^PHYSICALDRIVE\d+$/i.test(trimmed)) {
		return { kind: 'volume', target: trimmed, rawPath };
	}
	if (/^[A-Za-z]:$/.test(trimmed)) {
		return { kind: 'volume', target: trimmed.toUpperCase(), rawPath };
	}
	if (/^VOLUME\{[^}]+\}(?:\\.*)?$/i.test(trimmed)) {
		return { kind: 'volume', target: trimmed, rawPath };
	}
	return null;
}

function parseUncTail(tail: string, rawPath: string): WinDevicePath {
	const clean = tail.replace(/^\\+/, '');
	const parts = clean.split('\\').filter((p) => p.length > 0);
	const server = parts[0] ?? '';
	const share = parts[1] ?? '';
	const rest = parts.slice(2).join('\\');

	if (share.toLowerCase() === 'pipe' && rest.length > 0) {
		return {
			kind: 'pipe',
			name: rest.toLowerCase(),
			server: server || '.',
			rawPath,
		};
	}
	if (share.toLowerCase() === 'mailslot' && rest.length > 0) {
		return {
			kind: 'mailslot',
			name: rest.toLowerCase(),
			server: server || '.',
			rawPath,
		};
	}

	const normalizedPath =
		rest.length > 0
			? `\\\\${server}\\${share}\\${rest}`
			: share.length > 0
				? `\\\\${server}\\${share}`
				: `\\\\${server}`;

	return {
		kind: 'unc',
		server,
		share,
		path: rest,
		normalizedPath,
		rawPath,
	};
}

/**
 * Classifies and normalizes Windows device paths, named pipes, mailslots,
 * extended-length paths (`\\?\`, `//?/`), NT object manager paths (`\??\`),
 * device namespace paths (`\\.\`, `//./`), and UNC paths.
 */
export function resolveWinDevicePath(rawPath: string): WinDevicePath {
	const bs = toBackslashes(rawPath);

	// 1. NT kernel device paths: \Device\NamedPipe\... and \Device\Mailslot\...
	if (/^\\device\\namedpipe\\/i.test(bs)) {
		const name = bs.slice('\\device\\namedpipe\\'.length).replace(/^\\+/, '').toLowerCase();
		return { kind: 'pipe', name, server: '.', rawPath };
	}
	if (/^\\device\\mailslot\\/i.test(bs)) {
		const name = bs.slice('\\device\\mailslot\\'.length).replace(/^\\+/, '').toLowerCase();
		return { kind: 'mailslot', name, server: '.', rawPath };
	}

	// 2. Extended-length, Win32 device namespace, and NT \??\ / \DosDevices\ prefixes
	let rest: string | null = null;
	let isExtendedPrefix = false;

	if (bs.startsWith('\\\\?\\')) {
		rest = bs.slice(4);
		isExtendedPrefix = true;
	} else if (bs.startsWith('\\\\.\\')) {
		rest = bs.slice(4);
	} else if (bs.startsWith('\\??\\')) {
		rest = bs.slice(4);
		isExtendedPrefix = true;
	} else if (/^\\dosdevices\\/i.test(bs)) {
		rest = bs.slice('\\dosdevices\\'.length);
		isExtendedPrefix = true;
	}

	if (rest !== null) {
		// \\?\UNC\server\share\path or \??\UNC\server\share\path
		if (/^unc\\/i.test(rest)) {
			return parseUncTail(rest.slice(4), rawPath);
		}

		// \\.\pipe\<name> or \\?\pipe\<name>
		if (/^pipe\\/i.test(rest)) {
			const name = rest.slice(5).replace(/^\\+/, '').toLowerCase();
			return { kind: 'pipe', name, server: '.', rawPath };
		}

		// \\.\mailslot\<name> or \\?\mailslot\<name>
		if (/^mailslot\\/i.test(rest)) {
			const name = rest.slice(9).replace(/^\\+/, '').toLowerCase();
			return { kind: 'mailslot', name, server: '.', rawPath };
		}

		// Drive file path under extended prefix: \\?\C:\foo\bar or \??\C:\foo\bar
		if (/^[A-Za-z]:\\/.test(rest)) {
			return {
				kind: 'extended-file',
				normalizedPath: rest,
				rawPath,
			};
		}

		// Known devices: NUL, CONIN$, CONOUT$, CON, PhysicalDriveN, C:, Volume{...}
		const dev = classifyDeviceLeaf(rest, rawPath);
		if (dev !== null) {
			return dev;
		}

		// Remaining extended-length path: strip prefix and normalize
		if (isExtendedPrefix) {
			return {
				kind: 'extended-file',
				normalizedPath: rest,
				rawPath,
			};
		}

		// Other \\.\<device> targets (e.g. \\.\COM1, \\.\GlobalRoot\...)
		return {
			kind: 'volume',
			target: rest.replace(/\\+$/, ''),
			rawPath,
		};
	}

	// 3. Standard UNC path: \\server\share\path (including \\server\pipe\name and \\*\mailslot\name)
	if (bs.startsWith('\\\\') && bs.length > 2) {
		return parseUncTail(bs.slice(2), rawPath);
	}

	// 4. Bare DOS device names: NUL, CON, CONIN$, CONOUT$
	const bareUpper = bs.trim().toUpperCase();
	if (bareUpper === 'NUL' || bareUpper === 'NUL:') {
		return { kind: 'nul', rawPath };
	}
	if (bareUpper === 'CONIN$') {
		return { kind: 'conin', rawPath };
	}
	if (bareUpper === 'CONOUT$') {
		return { kind: 'conout', rawPath };
	}
	if (bareUpper === 'CON' || bareUpper === 'CON:') {
		return { kind: 'con', rawPath };
	}

	return {
		kind: 'file',
		normalizedPath: bs,
		rawPath,
	};
}

/**
 * Circular FIFO byte ring buffer that grows dynamically when needed so
 * single-threaded HLE writers never deadlock before a reader drains the pipe.
 */
export class ByteRingBuffer {
	private buf: Uint8Array;
	private head = 0;
	private tail = 0;
	private len = 0;

	constructor(initialCapacity = DEFAULT_PIPE_BUF_SIZE) {
		const cap = Math.max(64, initialCapacity | 0);
		this.buf = new Uint8Array(cap);
	}

	get available(): number {
		return this.len;
	}

	private ensureCapacity(additional: number): void {
		const needed = this.len + additional;
		if (needed <= this.buf.length) return;
		let newCap = this.buf.length;
		while (newCap < needed) {
			newCap *= 2;
		}
		const next = new Uint8Array(newCap);
		if (this.len > 0) {
			const firstChunk = Math.min(this.len, this.buf.length - this.head);
			next.set(this.buf.subarray(this.head, this.head + firstChunk), 0);
			const remainder = this.len - firstChunk;
			if (remainder > 0) {
				next.set(this.buf.subarray(0, remainder), firstChunk);
			}
		}
		this.buf = next;
		this.head = 0;
		this.tail = this.len;
	}

	write(data: Uint8Array): number {
		if (data.length === 0) return 0;
		this.ensureCapacity(data.length);
		const firstChunk = Math.min(data.length, this.buf.length - this.tail);
		this.buf.set(data.subarray(0, firstChunk), this.tail);
		const remainder = data.length - firstChunk;
		if (remainder > 0) {
			this.buf.set(data.subarray(firstChunk), 0);
		}
		this.tail = (this.tail + data.length) % this.buf.length;
		this.len += data.length;
		return data.length;
	}

	peek(maxBytes: number): Uint8Array {
		const count = Math.min(Math.max(0, maxBytes | 0), this.len);
		if (count === 0) return new Uint8Array(0);
		const out = new Uint8Array(count);
		const firstChunk = Math.min(count, this.buf.length - this.head);
		out.set(this.buf.subarray(this.head, this.head + firstChunk), 0);
		const remainder = count - firstChunk;
		if (remainder > 0) {
			out.set(this.buf.subarray(0, remainder), firstChunk);
		}
		return out;
	}

	read(maxBytes: number): Uint8Array {
		const out = this.peek(maxBytes);
		if (out.length > 0) {
			this.head = (this.head + out.length) % this.buf.length;
			this.len -= out.length;
			if (this.len === 0) {
				this.head = 0;
				this.tail = 0;
			}
		}
		return out;
	}

	clear(): void {
		this.head = 0;
		this.tail = 0;
		this.len = 0;
	}
}

/**
 * Dual-mode pipe channel supporting both byte-stream (ring buffer) and
 * message-framed (discrete datagram queue with partial-read tracking) semantics.
 */
export class PipeChannel {
	readonly messageMode: boolean;
	private readonly ring: ByteRingBuffer;
	private readonly messages: Uint8Array[] = [];
	private msgOffset = 0;

	constructor(messageMode: boolean, bufSize: number) {
		this.messageMode = messageMode;
		this.ring = new ByteRingBuffer(bufSize);
	}

	get totalBytesAvailable(): number {
		if (!this.messageMode) return this.ring.available;
		if (this.messages.length === 0) return 0;
		let total = this.messages[0].length - this.msgOffset;
		for (let i = 1; i < this.messages.length; i++) {
			total += this.messages[i].length;
		}
		return total;
	}

	get bytesLeftThisMessage(): number {
		if (!this.messageMode || this.messages.length === 0) return 0;
		return this.messages[0].length - this.msgOffset;
	}

	write(data: Uint8Array): number {
		if (!this.messageMode) {
			return this.ring.write(data);
		}
		const copy = new Uint8Array(data.length);
		copy.set(data);
		this.messages.push(copy);
		return copy.length;
	}

	peek(maxBytes: number, readModeMessage: boolean): Uint8Array {
		const limit = Math.max(0, maxBytes | 0);
		if (limit === 0) return new Uint8Array(0);
		if (!this.messageMode) {
			return this.ring.peek(limit);
		}
		if (this.messages.length === 0) return new Uint8Array(0);

		if (readModeMessage) {
			const front = this.messages[0];
			const avail = front.length - this.msgOffset;
			const take = Math.min(limit, avail);
			return front.slice(this.msgOffset, this.msgOffset + take);
		}

		// Byte read mode on a message-type pipe peeks across message boundaries
		const takeTotal = Math.min(limit, this.totalBytesAvailable);
		const out = new Uint8Array(takeTotal);
		let written = 0;
		for (let i = 0; i < this.messages.length && written < takeTotal; i++) {
			const msg = this.messages[i];
			const start = i === 0 ? this.msgOffset : 0;
			const chunkLen = Math.min(takeTotal - written, msg.length - start);
			out.set(msg.subarray(start, start + chunkLen), written);
			written += chunkLen;
		}
		return out;
	}

	read(maxBytes: number, readModeMessage: boolean): { data: Uint8Array; moreData: boolean } {
		const limit = Math.max(0, maxBytes | 0);
		if (!this.messageMode) {
			return { data: this.ring.read(limit), moreData: false };
		}
		if (this.messages.length === 0) {
			return { data: new Uint8Array(0), moreData: false };
		}

		if (readModeMessage) {
			const front = this.messages[0];
			const avail = front.length - this.msgOffset;
			if (limit >= avail) {
				const data = front.slice(this.msgOffset);
				this.messages.shift();
				this.msgOffset = 0;
				return { data, moreData: false };
			}
			const data = front.slice(this.msgOffset, this.msgOffset + limit);
			this.msgOffset += limit;
			return { data, moreData: true };
		}

		// Byte read mode on a message-type pipe drains across message boundaries
		const takeTotal = Math.min(limit, this.totalBytesAvailable);
		const out = new Uint8Array(takeTotal);
		let written = 0;
		while (written < takeTotal && this.messages.length > 0) {
			const front = this.messages[0];
			const avail = front.length - this.msgOffset;
			const take = Math.min(takeTotal - written, avail);
			out.set(front.subarray(this.msgOffset, this.msgOffset + take), written);
			written += take;
			this.msgOffset += take;
			if (this.msgOffset >= front.length) {
				this.messages.shift();
				this.msgOffset = 0;
			}
		}
		return { data: out, moreData: false };
	}

	clear(): void {
		this.ring.clear();
		this.messages.length = 0;
		this.msgOffset = 0;
	}
}

interface AnonymousPipeState {
	buffer: ByteRingBuffer;
	bufSize: number;
	readOpen: boolean;
	writeOpen: boolean;
}

interface NamedPipeInstance {
	name: string;
	openMode: number;
	pipeType: number;
	serverReadMode: number;
	clientReadMode: number;
	serverWaitMode: number;
	clientWaitMode: number;
	maxInstances: number;
	outBufSize: number;
	inBufSize: number;
	defaultTimeout: number;
	state: 'listening' | 'connected' | 'disconnected' | 'closed';
	serverHandle: number;
	clientHandle: number | null;
	serverOpen: boolean;
	clientOpen: boolean;
	serverToClient: PipeChannel;
	clientToServer: PipeChannel;
	maxCollectionCount: number;
	collectDataTimeout: number;
	userName: string;
	pendingConnectOverlapped: {
		overlappedPtr: number;
		eventHandle: number;
		mem: GuestMemory;
	} | null;
}

interface MailslotState {
	name: string;
	maxMessageSize: number;
	readTimeout: number;
	messages: Uint8Array[];
	serverOpen: boolean;
}

type HandleRecord =
	| { kind: 'anon-read'; pipe: AnonymousPipeState }
	| { kind: 'anon-write'; pipe: AnonymousPipeState }
	| { kind: 'named-server'; pipe: NamedPipeInstance }
	| { kind: 'named-client'; pipe: NamedPipeInstance }
	| { kind: 'mailslot-server'; mailslot: MailslotState }
	| { kind: 'mailslot-client'; mailslot: MailslotState }
	| { kind: 'device-nul' }
	| { kind: 'device-conin' }
	| { kind: 'device-conout' }
	| { kind: 'device-con' }
	| { kind: 'device-volume'; target: string };

export interface PipeReadResult {
	ok: boolean;
	data: Uint8Array;
	eof?: boolean;
	moreData?: boolean;
	error: number;
}

export interface PipeWriteResult {
	ok: boolean;
	bytesWritten: number;
	error: number;
}

export interface PeekNamedPipeResult {
	ok: boolean;
	data: Uint8Array;
	bytesRead: number;
	totalBytesAvail: number;
	bytesLeftThisMessage: number;
	error: number;
}

export interface NamedPipeInfoResult {
	ok: boolean;
	flags: number;
	outBufferSize: number;
	inBufferSize: number;
	maxInstances: number;
	error: number;
}

export interface NamedPipeHandleStateResult {
	ok: boolean;
	state: number;
	curInstances: number;
	maxCollectionCount: number;
	collectDataTimeout: number;
	userName: string;
	error: number;
}

export interface MailslotInfoResult {
	ok: boolean;
	maxMessageSize: number;
	nextSize: number;
	messageCount: number;
	readTimeout: number;
	error: number;
}

export interface Win32PipeManagerOptions {
	onConsoleRead?: (maxBytes: number) => Uint8Array;
	onConsoleWrite?: (data: Uint8Array) => void;
	onSignalEvent?: (eventHandle: number) => void;
	userName?: string;
}

function normalizePipeName(rawName: string): string | null {
	const resolved = resolveWinDevicePath(rawName);
	if (resolved.kind === 'pipe') return resolved.name;
	// Allow bare pipe name if caller already stripped prefix
	const trimmed = rawName.trim();
	if (trimmed.length > 0 && !trimmed.includes(':') && !trimmed.startsWith('\\') && !trimmed.startsWith('/')) {
		return toBackslashes(trimmed).toLowerCase();
	}
	return null;
}

function normalizeMailslotName(rawName: string): string | null {
	const resolved = resolveWinDevicePath(rawName);
	if (resolved.kind === 'mailslot') return resolved.name;
	const trimmed = rawName.trim();
	if (trimmed.length > 0 && !trimmed.includes(':') && !trimmed.startsWith('\\') && !trimmed.startsWith('/')) {
		return toBackslashes(trimmed).toLowerCase();
	}
	return null;
}

export class Win32PipeManager {
	private nextHandle = PIPE_HANDLE_BASE;
	private readonly handles = new Map<number, HandleRecord>();
	private readonly namedPipes = new Map<string, NamedPipeInstance[]>();
	private readonly pipeRequestHandlers = new Map<string, (req: Uint8Array) => Uint8Array>();
	private readonly mailslots = new Map<string, MailslotState>();
	private readonly onConsoleRead: (maxBytes: number) => Uint8Array;
	private readonly onConsoleWrite: (data: Uint8Array) => void;
	private onSignalEvent: ((eventHandle: number) => void) | null;
	private readonly defaultUserName: string;
	lastError = ERROR_SUCCESS;

	constructor(options: Win32PipeManagerOptions = {}) {
		this.onConsoleRead = options.onConsoleRead ?? (() => new Uint8Array(0));
		this.onConsoleWrite = options.onConsoleWrite ?? (() => {});
		this.onSignalEvent = options.onSignalEvent ?? null;
		this.defaultUserName = options.userName ?? 'vibeOS';
	}

	setSignalEventCallback(cb: ((eventHandle: number) => void) | null): void {
		this.onSignalEvent = cb;
	}

	private allocHandle(record: HandleRecord): number {
		const handle = this.nextHandle >>> 0;
		this.nextHandle = (this.nextHandle + PIPE_HANDLE_STEP) >>> 0;
		this.handles.set(handle, record);
		return handle;
	}

	private setError(code: number, mem?: GuestMemory): number {
		this.lastError = code;
		if (mem) mem.setLastError(code);
		return code;
	}

	reset(): void {
		this.nextHandle = PIPE_HANDLE_BASE;
		this.handles.clear();
		this.namedPipes.clear();
		this.pipeRequestHandlers.clear();
		this.mailslots.clear();
		this.lastError = ERROR_SUCCESS;
	}

	isPipeOrDeviceHandle(handle: number): boolean {
		return this.handles.has(handle >>> 0);
	}

	getFileType(handle: number): number {
		const rec = this.handles.get(handle >>> 0);
		if (!rec) return FILE_TYPE_UNKNOWN;
		switch (rec.kind) {
			case 'anon-read':
			case 'anon-write':
			case 'named-server':
			case 'named-client':
				return FILE_TYPE_PIPE;
			case 'device-nul':
			case 'device-conin':
			case 'device-conout':
			case 'device-con':
				return FILE_TYPE_CHAR;
			case 'mailslot-server':
			case 'mailslot-client':
			case 'device-volume':
				return FILE_TYPE_DISK;
		}
	}

	// -----------------------------------------------------------------------
	// Anonymous Pipes
	// -----------------------------------------------------------------------

	createPipe(bufSize = DEFAULT_PIPE_BUF_SIZE): { readHandle: number; writeHandle: number } {
		const effectiveSize = bufSize > 0 ? bufSize : DEFAULT_PIPE_BUF_SIZE;
		const pipe: AnonymousPipeState = {
			buffer: new ByteRingBuffer(effectiveSize),
			bufSize: effectiveSize,
			readOpen: true,
			writeOpen: true,
		};
		const readHandle = this.allocHandle({ kind: 'anon-read', pipe });
		const writeHandle = this.allocHandle({ kind: 'anon-write', pipe });
		this.lastError = ERROR_SUCCESS;
		return { readHandle, writeHandle };
	}

	// -----------------------------------------------------------------------
	// Named Pipes
	// -----------------------------------------------------------------------

	createNamedPipe(
		rawName: string,
		openMode: number,
		pipeMode: number,
		maxInstances: number,
		outBufSize: number,
		inBufSize: number,
		defaultTimeout: number,
	): number {
		const name = normalizePipeName(rawName);
		if (!name) {
			this.lastError = ERROR_INVALID_PARAMETER;
			return INVALID_HANDLE_VALUE;
		}

		const direction = openMode & 0x3;
		if (
			direction !== PIPE_ACCESS_INBOUND &&
			direction !== PIPE_ACCESS_OUTBOUND &&
			direction !== PIPE_ACCESS_DUPLEX
		) {
			this.lastError = ERROR_INVALID_PARAMETER;
			return INVALID_HANDLE_VALUE;
		}

		const clampedMax = maxInstances === 0 ? 1 : Math.min(PIPE_UNLIMITED_INSTANCES, maxInstances >>> 0);
		const existing = this.namedPipes.get(name) ?? [];
		const active = existing.filter((inst) => inst.serverOpen);

		if ((openMode & FILE_FLAG_FIRST_PIPE_INSTANCE) !== 0 && active.length > 0) {
			this.lastError = ERROR_ACCESS_DENIED;
			return INVALID_HANDLE_VALUE;
		}
		if (active.length >= clampedMax) {
			this.lastError = ERROR_PIPE_BUSY;
			return INVALID_HANDLE_VALUE;
		}

		const isMessageType = (pipeMode & PIPE_TYPE_MESSAGE) !== 0;
		const readMode =
			(pipeMode & PIPE_READMODE_MESSAGE) !== 0 ? PIPE_READMODE_MESSAGE : PIPE_READMODE_BYTE;
		if (readMode === PIPE_READMODE_MESSAGE && !isMessageType) {
			this.lastError = ERROR_INVALID_PARAMETER;
			return INVALID_HANDLE_VALUE;
		}

		const outSize = outBufSize > 0 ? outBufSize : DEFAULT_PIPE_BUF_SIZE;
		const inSize = inBufSize > 0 ? inBufSize : DEFAULT_PIPE_BUF_SIZE;

		const inst: NamedPipeInstance = {
			name,
			openMode,
			pipeType: isMessageType ? PIPE_TYPE_MESSAGE : PIPE_TYPE_BYTE,
			serverReadMode: readMode,
			clientReadMode: PIPE_READMODE_BYTE,
			serverWaitMode: (pipeMode & PIPE_NOWAIT) !== 0 ? PIPE_NOWAIT : PIPE_WAIT,
			clientWaitMode: PIPE_WAIT,
			maxInstances: clampedMax,
			outBufSize: outSize,
			inBufSize: inSize,
			defaultTimeout: defaultTimeout >>> 0,
			state: 'listening',
			serverHandle: 0,
			clientHandle: null,
			serverOpen: true,
			clientOpen: false,
			serverToClient: new PipeChannel(isMessageType, outSize),
			clientToServer: new PipeChannel(isMessageType, inSize),
			maxCollectionCount: 0,
			collectDataTimeout: 0,
			userName: this.defaultUserName,
			pendingConnectOverlapped: null,
		};

		const serverHandle = this.allocHandle({ kind: 'named-server', pipe: inst });
		inst.serverHandle = serverHandle;
		active.push(inst);
		this.namedPipes.set(name, active);
		this.lastError = ERROR_SUCCESS;
		return serverHandle;
	}

	connectNamedPipe(handle: number, hasOverlapped = false): boolean {
		const rec = this.handles.get(handle >>> 0);
		if (!rec || rec.kind !== 'named-server') {
			this.lastError = ERROR_INVALID_HANDLE;
			return false;
		}
		const inst = rec.pipe;
		if (inst.state === 'connected' && (inst.clientOpen || inst.clientToServer.totalBytesAvailable > 0)) {
			// Per Win32 docs: if a client connected between CreateNamedPipe and ConnectNamedPipe
			// (even if it already wrote data and closed its handle), return FALSE + ERROR_PIPE_CONNECTED
			// so the server accepts the connection and drains the buffered bytes.
			this.lastError = ERROR_PIPE_CONNECTED;
			return false;
		}
		if (inst.state === 'disconnected') {
			inst.state = 'listening';
			inst.serverToClient.clear();
			inst.clientToServer.clear();
		}
		if (hasOverlapped && (inst.openMode & FILE_FLAG_OVERLAPPED) !== 0) {
			// Overlapped ConnectNamedPipe waits asynchronously for a client; returning TRUE immediately
			// makes Qt QLocalServer spin creating/connecting pipes in a tight loop.
			inst.state = 'listening';
			this.lastError = 997; // ERROR_IO_PENDING
			return false;
		}
		if (inst.serverWaitMode === PIPE_NOWAIT) {
			this.lastError = ERROR_PIPE_LISTENING;
			return false;
		}
		this.lastError = ERROR_SUCCESS;
		return true;
	}

	disconnectNamedPipe(handle: number): boolean {
		const rec = this.handles.get(handle >>> 0);
		if (!rec || rec.kind !== 'named-server') {
			this.lastError = ERROR_INVALID_HANDLE;
			return false;
		}
		const inst = rec.pipe;
		inst.state = 'disconnected';
		inst.clientOpen = false;
		inst.clientHandle = null;
		inst.pendingConnectOverlapped = null;
		inst.serverToClient.clear();
		inst.clientToServer.clear();
		this.lastError = ERROR_SUCCESS;
		return true;
	}

	openNamedPipeClient(rawName: string): number {
		const name = normalizePipeName(rawName);
		if (!name) {
			this.lastError = ERROR_INVALID_PARAMETER;
			return INVALID_HANDLE_VALUE;
		}
		const instances = this.namedPipes.get(name);
		if (!instances || instances.length === 0) {
			this.lastError = ERROR_FILE_NOT_FOUND;
			return INVALID_HANDLE_VALUE;
		}

		// Prefer an instance already parked in overlapped ConnectNamedPipe so its event is signaled immediately.
		const target =
			instances.find((inst) => inst.serverOpen && inst.state === 'listening' && inst.pendingConnectOverlapped !== null) ??
			instances.find((inst) => inst.serverOpen && inst.state === 'listening');
		if (!target) {
			this.lastError = ERROR_PIPE_BUSY;
			return INVALID_HANDLE_VALUE;
		}

		const clientHandle = this.allocHandle({ kind: 'named-client', pipe: target });
		target.clientHandle = clientHandle;
		target.clientOpen = true;
		target.clientReadMode = PIPE_READMODE_BYTE;
		target.clientWaitMode = PIPE_WAIT;
		target.state = 'connected';
		const pendingOv = target.pendingConnectOverlapped;
		if (pendingOv) {
			target.pendingConnectOverlapped = null;
			pendingOv.mem.writeU32(pendingOv.overlappedPtr, ERROR_SUCCESS);
			pendingOv.mem.writeU32(pendingOv.overlappedPtr + 4, 0);
			if (pendingOv.eventHandle !== 0) {
				this.onSignalEvent?.(pendingOv.eventHandle);
			}
		}
		this.lastError = ERROR_SUCCESS;
		return clientHandle;
	}

	listListeningNamedPipes(): string[] {
		const out: string[] = [];
		for (const [name, instances] of this.namedPipes.entries()) {
			if (instances.some((inst) => inst.serverOpen && inst.state === 'listening')) {
				out.push(name);
			}
		}
		return out;
	}

	findListeningNamedPipe(pattern: string | RegExp): string | null {
		if (typeof pattern === 'string') {
			const normalized = normalizePipeName(pattern);
			if (!normalized) return null;
			const instances = this.namedPipes.get(normalized);
			if (instances?.some((inst) => inst.serverOpen && inst.state === 'listening')) {
				return normalized;
			}
			return null;
		}
		for (const [name, instances] of this.namedPipes.entries()) {
			if (instances.some((inst) => inst.serverOpen && inst.state === 'listening') && pattern.test(name)) {
				return name;
			}
		}
		return null;
	}

	writeToNamedPipeAsClient(
		rawName: string,
		data: Uint8Array,
		options: { closeAfterWrite?: boolean } = {},
	): PipeWriteResult {
		const clientHandle = this.openNamedPipeClient(rawName);
		if (clientHandle === INVALID_HANDLE_VALUE) {
			return { ok: false, bytesWritten: 0, error: this.lastError };
		}
		const closeAfterWrite = options.closeAfterWrite ?? true;
		try {
			return this.writeHandle(clientHandle, data);
		} finally {
			if (closeAfterWrite) {
				this.closeHandle(clientHandle);
			}
		}
	}

	waitNamedPipe(rawName: string, _timeout = NMPWAIT_USE_DEFAULT_WAIT): boolean {
		const name = normalizePipeName(rawName);
		if (!name) {
			this.lastError = ERROR_INVALID_PARAMETER;
			return false;
		}
		const instances = this.namedPipes.get(name);
		if (!instances || instances.length === 0) {
			this.lastError = ERROR_FILE_NOT_FOUND;
			return false;
		}
		const available = instances.some((inst) => inst.serverOpen && inst.state === 'listening');
		if (!available) {
			this.lastError = ERROR_SEM_TIMEOUT;
			return false;
		}
		this.lastError = ERROR_SUCCESS;
		return true;
	}

	peekNamedPipe(handle: number, maxBytes = 0): PeekNamedPipeResult {
		const rec = this.handles.get(handle >>> 0);
		if (!rec) {
			this.lastError = ERROR_INVALID_HANDLE;
			return {
				ok: false,
				data: new Uint8Array(0),
				bytesRead: 0,
				totalBytesAvail: 0,
				bytesLeftThisMessage: 0,
				error: ERROR_INVALID_HANDLE,
			};
		}

		if (rec.kind === 'anon-read') {
			const total = rec.pipe.buffer.available;
			const data = maxBytes > 0 ? rec.pipe.buffer.peek(maxBytes) : new Uint8Array(0);
			this.lastError = ERROR_SUCCESS;
			return {
				ok: true,
				data,
				bytesRead: data.length,
				totalBytesAvail: total,
				bytesLeftThisMessage: 0,
				error: ERROR_SUCCESS,
			};
		}

		if (rec.kind === 'named-server' || rec.kind === 'named-client') {
			const isServer = rec.kind === 'named-server';
			const inst = rec.pipe;
			const channel = isServer ? inst.clientToServer : inst.serverToClient;
			const readModeMsg =
				(isServer ? inst.serverReadMode : inst.clientReadMode) === PIPE_READMODE_MESSAGE;
			const total = channel.totalBytesAvailable;
			const leftMsg = channel.bytesLeftThisMessage;

			if (total === 0 && (inst.state === 'disconnected' || (isServer ? !inst.clientOpen : !inst.serverOpen))) {
				if (inst.state === 'listening') {
					this.lastError = ERROR_SUCCESS;
					return {
						ok: true,
						data: new Uint8Array(0),
						bytesRead: 0,
						totalBytesAvail: 0,
						bytesLeftThisMessage: 0,
						error: ERROR_SUCCESS,
					};
				}
				this.lastError = ERROR_BROKEN_PIPE;
				return {
					ok: false,
					data: new Uint8Array(0),
					bytesRead: 0,
					totalBytesAvail: 0,
					bytesLeftThisMessage: 0,
					error: ERROR_BROKEN_PIPE,
				};
			}

			const data = maxBytes > 0 ? channel.peek(maxBytes, readModeMsg) : new Uint8Array(0);
			this.lastError = ERROR_SUCCESS;
			return {
				ok: true,
				data,
				bytesRead: data.length,
				totalBytesAvail: total,
				bytesLeftThisMessage: leftMsg,
				error: ERROR_SUCCESS,
			};
		}

		this.lastError = ERROR_INVALID_HANDLE;
		return {
			ok: false,
			data: new Uint8Array(0),
			bytesRead: 0,
			totalBytesAvail: 0,
			bytesLeftThisMessage: 0,
			error: ERROR_INVALID_HANDLE,
		};
	}

	setNamedPipeHandleState(
		handle: number,
		mode?: number,
		maxCollectionCount?: number,
		collectDataTimeout?: number,
	): boolean {
		const rec = this.handles.get(handle >>> 0);
		if (!rec || (rec.kind !== 'named-server' && rec.kind !== 'named-client')) {
			this.lastError = ERROR_INVALID_HANDLE;
			return false;
		}
		const inst = rec.pipe;
		const isServer = rec.kind === 'named-server';

		if (mode !== undefined) {
			const nextReadMode = (mode & PIPE_READMODE_MESSAGE) !== 0 ? PIPE_READMODE_MESSAGE : PIPE_READMODE_BYTE;
			if (nextReadMode === PIPE_READMODE_MESSAGE && inst.pipeType !== PIPE_TYPE_MESSAGE) {
				this.lastError = ERROR_INVALID_PARAMETER;
				return false;
			}
			const nextWaitMode = (mode & PIPE_NOWAIT) !== 0 ? PIPE_NOWAIT : PIPE_WAIT;
			if (isServer) {
				inst.serverReadMode = nextReadMode;
				inst.serverWaitMode = nextWaitMode;
			} else {
				inst.clientReadMode = nextReadMode;
				inst.clientWaitMode = nextWaitMode;
			}
		}

		if (maxCollectionCount !== undefined) {
			inst.maxCollectionCount = maxCollectionCount >>> 0;
		}
		if (collectDataTimeout !== undefined) {
			inst.collectDataTimeout = collectDataTimeout >>> 0;
		}

		this.lastError = ERROR_SUCCESS;
		return true;
	}

	getNamedPipeHandleState(handle: number): NamedPipeHandleStateResult {
		const rec = this.handles.get(handle >>> 0);
		if (!rec || (rec.kind !== 'named-server' && rec.kind !== 'named-client')) {
			this.lastError = ERROR_INVALID_HANDLE;
			return {
				ok: false,
				state: 0,
				curInstances: 0,
				maxCollectionCount: 0,
				collectDataTimeout: 0,
				userName: '',
				error: ERROR_INVALID_HANDLE,
			};
		}
		const inst = rec.pipe;
		const isServer = rec.kind === 'named-server';
		const state =
			(isServer ? inst.serverReadMode : inst.clientReadMode) |
			(isServer ? inst.serverWaitMode : inst.clientWaitMode);
		const curInstances = (this.namedPipes.get(inst.name) ?? []).filter((p) => p.serverOpen).length;

		this.lastError = ERROR_SUCCESS;
		return {
			ok: true,
			state,
			curInstances,
			maxCollectionCount: inst.maxCollectionCount,
			collectDataTimeout: inst.collectDataTimeout,
			userName: inst.userName,
			error: ERROR_SUCCESS,
		};
	}

	getNamedPipeInfo(handle: number): NamedPipeInfoResult {
		const rec = this.handles.get(handle >>> 0);
		if (!rec || (rec.kind !== 'named-server' && rec.kind !== 'named-client')) {
			this.lastError = ERROR_INVALID_HANDLE;
			return {
				ok: false,
				flags: 0,
				outBufferSize: 0,
				inBufferSize: 0,
				maxInstances: 0,
				error: ERROR_INVALID_HANDLE,
			};
		}
		const inst = rec.pipe;
		const endFlag = rec.kind === 'named-server' ? PIPE_SERVER_END : PIPE_CLIENT_END;
		const flags = endFlag | inst.pipeType;
		this.lastError = ERROR_SUCCESS;
		return {
			ok: true,
			flags,
			outBufferSize: inst.outBufSize,
			inBufferSize: inst.inBufSize,
			maxInstances: inst.maxInstances,
			error: ERROR_SUCCESS,
		};
	}

	setPipeRequestHandler(rawName: string, handler: ((request: Uint8Array) => Uint8Array) | null): void {
		const name = normalizePipeName(rawName);
		if (!name) return;
		if (handler === null) {
			this.pipeRequestHandlers.delete(name);
		} else {
			this.pipeRequestHandlers.set(name, handler);
		}
	}

	transactNamedPipe(handle: number, writeData: Uint8Array, maxReadBytes: number): PipeReadResult {
		const rec = this.handles.get(handle >>> 0);
		if (!rec || (rec.kind !== 'named-server' && rec.kind !== 'named-client')) {
			this.lastError = ERROR_INVALID_HANDLE;
			return { ok: false, data: new Uint8Array(0), error: ERROR_INVALID_HANDLE };
		}
		const inst = rec.pipe;
		if (inst.pipeType !== PIPE_TYPE_MESSAGE) {
			this.lastError = ERROR_INVALID_PARAMETER;
			return { ok: false, data: new Uint8Array(0), error: ERROR_INVALID_PARAMETER };
		}

		const writeRes = this.writeHandle(handle, writeData);
		if (!writeRes.ok) {
			return { ok: false, data: new Uint8Array(0), error: writeRes.error };
		}

		if (rec.kind === 'named-client') {
			const handler = this.pipeRequestHandlers.get(inst.name);
			if (handler && inst.serverToClient.totalBytesAvailable === 0) {
				const reply = handler(writeData);
				inst.serverToClient.write(reply);
			}
		}

		return this.readHandle(handle, maxReadBytes);
	}

	callNamedPipe(
		rawName: string,
		writeData: Uint8Array,
		maxReadBytes: number,
		_timeout = NMPWAIT_USE_DEFAULT_WAIT,
	): PipeReadResult {
		const clientHandle = this.openNamedPipeClient(rawName);
		if (clientHandle === INVALID_HANDLE_VALUE) {
			return { ok: false, data: new Uint8Array(0), error: this.lastError };
		}
		try {
			const info = this.getNamedPipeInfo(clientHandle);
			if (info.ok && (info.flags & PIPE_TYPE_MESSAGE) !== 0) {
				this.setNamedPipeHandleState(clientHandle, PIPE_READMODE_MESSAGE);
			}
			const writeRes = this.writeHandle(clientHandle, writeData);
			if (!writeRes.ok) {
				return { ok: false, data: new Uint8Array(0), error: writeRes.error };
			}
			const rec = this.handles.get(clientHandle >>> 0);
			if (rec && rec.kind === 'named-client') {
				const handler = this.pipeRequestHandlers.get(rec.pipe.name);
				if (handler && rec.pipe.serverToClient.totalBytesAvailable === 0) {
					rec.pipe.serverToClient.write(handler(writeData));
				}
			}
			return this.readHandle(clientHandle, maxReadBytes);
		} finally {
			this.closeHandle(clientHandle);
		}
	}

	// -----------------------------------------------------------------------
	// Mailslots
	// -----------------------------------------------------------------------

	createMailslot(rawName: string, maxMessageSize = 0, readTimeout = MAILSLOT_WAIT_FOREVER): number {
		const name = normalizeMailslotName(rawName);
		if (!name) {
			this.lastError = ERROR_INVALID_PARAMETER;
			return INVALID_HANDLE_VALUE;
		}
		const state: MailslotState = {
			name,
			maxMessageSize: maxMessageSize >>> 0,
			readTimeout: readTimeout >>> 0,
			messages: [],
			serverOpen: true,
		};
		this.mailslots.set(name, state);
		const handle = this.allocHandle({ kind: 'mailslot-server', mailslot: state });
		this.lastError = ERROR_SUCCESS;
		return handle;
	}

	openMailslotClient(rawName: string): number {
		const name = normalizeMailslotName(rawName);
		if (!name) {
			this.lastError = ERROR_INVALID_PARAMETER;
			return INVALID_HANDLE_VALUE;
		}
		const state = this.mailslots.get(name);
		if (!state || !state.serverOpen) {
			this.lastError = ERROR_FILE_NOT_FOUND;
			return INVALID_HANDLE_VALUE;
		}
		const handle = this.allocHandle({ kind: 'mailslot-client', mailslot: state });
		this.lastError = ERROR_SUCCESS;
		return handle;
	}

	getMailslotInfo(handle: number): MailslotInfoResult {
		const rec = this.handles.get(handle >>> 0);
		if (!rec || rec.kind !== 'mailslot-server') {
			this.lastError = ERROR_INVALID_HANDLE;
			return {
				ok: false,
				maxMessageSize: 0,
				nextSize: MAILSLOT_NO_MESSAGE,
				messageCount: 0,
				readTimeout: 0,
				error: ERROR_INVALID_HANDLE,
			};
		}
		const ms = rec.mailslot;
		this.lastError = ERROR_SUCCESS;
		return {
			ok: true,
			maxMessageSize: ms.maxMessageSize,
			nextSize: ms.messages.length > 0 ? ms.messages[0].length : MAILSLOT_NO_MESSAGE,
			messageCount: ms.messages.length,
			readTimeout: ms.readTimeout,
			error: ERROR_SUCCESS,
		};
	}

	setMailslotInfo(handle: number, readTimeout: number): boolean {
		const rec = this.handles.get(handle >>> 0);
		if (!rec || rec.kind !== 'mailslot-server') {
			this.lastError = ERROR_INVALID_HANDLE;
			return false;
		}
		rec.mailslot.readTimeout = readTimeout >>> 0;
		this.lastError = ERROR_SUCCESS;
		return true;
	}

	// -----------------------------------------------------------------------
	// Device & CreateFile Routing
	// -----------------------------------------------------------------------

	/**
	 * Opens a pipe, mailslot, or special Windows device path (`NUL`, `CONIN$`, `CONOUT$`, `CON`, volumes).
	 * Returns `null` if the path is a regular or extended-length filesystem path so CreateFile can route it to disk.
	 */
	openDevice(rawPath: string): number | null {
		const resolved = resolveWinDevicePath(rawPath);
		switch (resolved.kind) {
			case 'pipe':
				return this.openNamedPipeClient(rawPath);
			case 'mailslot':
				return this.openMailslotClient(rawPath);
			case 'nul':
				this.lastError = ERROR_SUCCESS;
				return this.allocHandle({ kind: 'device-nul' });
			case 'conin':
				this.lastError = ERROR_SUCCESS;
				return this.allocHandle({ kind: 'device-conin' });
			case 'conout':
				this.lastError = ERROR_SUCCESS;
				return this.allocHandle({ kind: 'device-conout' });
			case 'con':
				this.lastError = ERROR_SUCCESS;
				return this.allocHandle({ kind: 'device-con' });
			case 'volume':
				this.lastError = ERROR_SUCCESS;
				return this.allocHandle({ kind: 'device-volume', target: resolved.target });
			case 'extended-file':
			case 'unc':
			case 'file':
				return null;
		}
	}

	// -----------------------------------------------------------------------
	// Unified ReadFile / WriteFile / CloseHandle Hooks
	// -----------------------------------------------------------------------

	readHandle(handle: number, maxBytes: number): PipeReadResult {
		const rec = this.handles.get(handle >>> 0);
		if (!rec) {
			this.lastError = ERROR_INVALID_HANDLE;
			return { ok: false, data: new Uint8Array(0), error: ERROR_INVALID_HANDLE };
		}

		switch (rec.kind) {
			case 'anon-read': {
				if (rec.pipe.buffer.available > 0) {
					const data = rec.pipe.buffer.read(maxBytes);
					this.lastError = ERROR_SUCCESS;
					return { ok: true, data, eof: false, error: ERROR_SUCCESS };
				}
				if (!rec.pipe.writeOpen) {
					this.lastError = ERROR_SUCCESS;
					return { ok: true, data: new Uint8Array(0), eof: true, error: ERROR_SUCCESS };
				}
				this.lastError = ERROR_SUCCESS;
				return { ok: true, data: new Uint8Array(0), eof: false, error: ERROR_SUCCESS };
			}

			case 'anon-write': {
				this.lastError = ERROR_ACCESS_DENIED;
				return { ok: false, data: new Uint8Array(0), error: ERROR_ACCESS_DENIED };
			}

			case 'named-server':
			case 'named-client': {
				const isServer = rec.kind === 'named-server';
				const inst = rec.pipe;
				const direction = inst.openMode & 0x3;

				if (isServer && direction === PIPE_ACCESS_OUTBOUND) {
					this.lastError = ERROR_ACCESS_DENIED;
					return { ok: false, data: new Uint8Array(0), error: ERROR_ACCESS_DENIED };
				}
				if (!isServer && direction === PIPE_ACCESS_INBOUND) {
					this.lastError = ERROR_ACCESS_DENIED;
					return { ok: false, data: new Uint8Array(0), error: ERROR_ACCESS_DENIED };
				}

				const channel = isServer ? inst.clientToServer : inst.serverToClient;
				const readModeMsg =
					(isServer ? inst.serverReadMode : inst.clientReadMode) === PIPE_READMODE_MESSAGE;
				const waitMode = isServer ? inst.serverWaitMode : inst.clientWaitMode;

				if (channel.totalBytesAvailable > 0) {
					const { data, moreData } = channel.read(maxBytes, readModeMsg);
					if (moreData) {
						this.lastError = ERROR_MORE_DATA;
						return { ok: false, data, moreData: true, error: ERROR_MORE_DATA };
					}
					this.lastError = ERROR_SUCCESS;
					return { ok: true, data, moreData: false, error: ERROR_SUCCESS };
				}

				if (inst.state === 'disconnected' || (isServer ? !inst.clientOpen : !inst.serverOpen)) {
					const err = inst.state === 'listening' ? ERROR_PIPE_LISTENING : ERROR_BROKEN_PIPE;
					this.lastError = err;
					return { ok: false, data: new Uint8Array(0), eof: true, error: err };
				}

				if (waitMode === PIPE_NOWAIT) {
					this.lastError = ERROR_NO_DATA;
					return { ok: false, data: new Uint8Array(0), error: ERROR_NO_DATA };
				}

				this.lastError = ERROR_SUCCESS;
				return { ok: true, data: new Uint8Array(0), error: ERROR_SUCCESS };
			}

			case 'mailslot-server': {
				const ms = rec.mailslot;
				if (ms.messages.length === 0) {
					this.lastError = ERROR_SEM_TIMEOUT;
					return { ok: false, data: new Uint8Array(0), error: ERROR_SEM_TIMEOUT };
				}
				const next = ms.messages[0];
				if (maxBytes < next.length) {
					this.lastError = ERROR_INSUFFICIENT_BUFFER;
					return { ok: false, data: new Uint8Array(0), error: ERROR_INSUFFICIENT_BUFFER };
				}
				ms.messages.shift();
				this.lastError = ERROR_SUCCESS;
				return { ok: true, data: next, error: ERROR_SUCCESS };
			}

			case 'mailslot-client': {
				this.lastError = ERROR_ACCESS_DENIED;
				return { ok: false, data: new Uint8Array(0), error: ERROR_ACCESS_DENIED };
			}

			case 'device-nul': {
				this.lastError = ERROR_SUCCESS;
				return { ok: true, data: new Uint8Array(0), eof: true, error: ERROR_SUCCESS };
			}

			case 'device-conin':
			case 'device-con': {
				const data = this.onConsoleRead(maxBytes);
				this.lastError = ERROR_SUCCESS;
				return { ok: true, data, eof: data.length === 0, error: ERROR_SUCCESS };
			}

			case 'device-conout': {
				this.lastError = ERROR_ACCESS_DENIED;
				return { ok: false, data: new Uint8Array(0), error: ERROR_ACCESS_DENIED };
			}

			case 'device-volume': {
				this.lastError = ERROR_SUCCESS;
				return { ok: true, data: new Uint8Array(0), eof: true, error: ERROR_SUCCESS };
			}
		}
	}

	writeHandle(handle: number, data: Uint8Array): PipeWriteResult {
		const rec = this.handles.get(handle >>> 0);
		if (!rec) {
			this.lastError = ERROR_INVALID_HANDLE;
			return { ok: false, bytesWritten: 0, error: ERROR_INVALID_HANDLE };
		}

		switch (rec.kind) {
			case 'anon-write': {
				if (!rec.pipe.readOpen) {
					this.lastError = ERROR_BROKEN_PIPE;
					return { ok: false, bytesWritten: 0, error: ERROR_BROKEN_PIPE };
				}
				const written = rec.pipe.buffer.write(data);
				this.lastError = ERROR_SUCCESS;
				return { ok: true, bytesWritten: written, error: ERROR_SUCCESS };
			}

			case 'anon-read': {
				this.lastError = ERROR_ACCESS_DENIED;
				return { ok: false, bytesWritten: 0, error: ERROR_ACCESS_DENIED };
			}

			case 'named-server':
			case 'named-client': {
				const isServer = rec.kind === 'named-server';
				const inst = rec.pipe;
				const direction = inst.openMode & 0x3;

				if (isServer && direction === PIPE_ACCESS_INBOUND) {
					this.lastError = ERROR_ACCESS_DENIED;
					return { ok: false, bytesWritten: 0, error: ERROR_ACCESS_DENIED };
				}
				if (!isServer && direction === PIPE_ACCESS_OUTBOUND) {
					this.lastError = ERROR_ACCESS_DENIED;
					return { ok: false, bytesWritten: 0, error: ERROR_ACCESS_DENIED };
				}

				if (inst.state === 'listening') {
					this.lastError = ERROR_PIPE_LISTENING;
					return { ok: false, bytesWritten: 0, error: ERROR_PIPE_LISTENING };
				}
				if (inst.state === 'disconnected' || (isServer ? !inst.clientOpen : !inst.serverOpen)) {
					this.lastError = ERROR_BROKEN_PIPE;
					return { ok: false, bytesWritten: 0, error: ERROR_BROKEN_PIPE };
				}

				const channel = isServer ? inst.serverToClient : inst.clientToServer;
				const written = channel.write(data);
				this.lastError = ERROR_SUCCESS;
				return { ok: true, bytesWritten: written, error: ERROR_SUCCESS };
			}

			case 'mailslot-client': {
				const ms = rec.mailslot;
				if (!ms.serverOpen) {
					this.lastError = ERROR_BROKEN_PIPE;
					return { ok: false, bytesWritten: 0, error: ERROR_BROKEN_PIPE };
				}
				if (ms.maxMessageSize > 0 && data.length > ms.maxMessageSize) {
					this.lastError = ERROR_INVALID_PARAMETER;
					return { ok: false, bytesWritten: 0, error: ERROR_INVALID_PARAMETER };
				}
				const copy = new Uint8Array(data.length);
				copy.set(data);
				ms.messages.push(copy);
				this.lastError = ERROR_SUCCESS;
				return { ok: true, bytesWritten: copy.length, error: ERROR_SUCCESS };
			}

			case 'mailslot-server': {
				this.lastError = ERROR_ACCESS_DENIED;
				return { ok: false, bytesWritten: 0, error: ERROR_ACCESS_DENIED };
			}

			case 'device-nul': {
				this.lastError = ERROR_SUCCESS;
				return { ok: true, bytesWritten: data.length, error: ERROR_SUCCESS };
			}

			case 'device-conout':
			case 'device-con': {
				this.onConsoleWrite(data);
				this.lastError = ERROR_SUCCESS;
				return { ok: true, bytesWritten: data.length, error: ERROR_SUCCESS };
			}

			case 'device-conin':
			case 'device-volume': {
				this.lastError = ERROR_ACCESS_DENIED;
				return { ok: false, bytesWritten: 0, error: ERROR_ACCESS_DENIED };
			}
		}
	}

	closeHandle(handle: number): boolean {
		const h = handle >>> 0;
		const rec = this.handles.get(h);
		if (!rec) {
			this.lastError = ERROR_INVALID_HANDLE;
			return false;
		}
		this.handles.delete(h);

		switch (rec.kind) {
			case 'anon-read':
				rec.pipe.readOpen = false;
				break;
			case 'anon-write':
				rec.pipe.writeOpen = false;
				break;
			case 'named-server': {
				const inst = rec.pipe;
				inst.serverOpen = false;
				inst.state = 'closed';
				inst.pendingConnectOverlapped = null;
				const list = this.namedPipes.get(inst.name);
				if (list) {
					const remaining = list.filter((item) => item !== inst);
					if (remaining.length === 0) {
						this.namedPipes.delete(inst.name);
					} else {
						this.namedPipes.set(inst.name, remaining);
					}
				}
				break;
			}
			case 'named-client': {
				const inst = rec.pipe;
				inst.clientOpen = false;
				if (inst.clientHandle === h) {
					inst.clientHandle = null;
				}
				break;
			}
			case 'mailslot-server': {
				rec.mailslot.serverOpen = false;
				if (this.mailslots.get(rec.mailslot.name) === rec.mailslot) {
					this.mailslots.delete(rec.mailslot.name);
				}
				break;
			}
			case 'mailslot-client':
			case 'device-nul':
			case 'device-conin':
			case 'device-conout':
			case 'device-con':
			case 'device-volume':
				break;
		}

		this.lastError = ERROR_SUCCESS;
		return true;
	}

	// -----------------------------------------------------------------------
	// Win32 HLE Subsystem Dispatch
	// -----------------------------------------------------------------------

	dispatch(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'CreatePipe': {
				const hReadPipePtr = readArg(cpu, 0);
				const hWritePipePtr = readArg(cpu, 1);
				// lpPipeAttributes = arg 2
				const nSize = readArg(cpu, 3);
				if (hReadPipePtr === 0 || hWritePipePtr === 0) {
					this.setError(ERROR_INVALID_PARAMETER, mem);
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const { readHandle, writeHandle } = this.createPipe(nSize);
				mem.writeU32(hReadPipePtr, readHandle);
				mem.writeU32(hWritePipePtr, writeHandle);
				this.setError(ERROR_SUCCESS, mem);
				returnStdcall(cpu, 1, 4);
				return true;
			}

			case 'CreateNamedPipeA':
			case 'CreateNamedPipeW': {
				const lpName = readArg(cpu, 0);
				const dwOpenMode = readArg(cpu, 1);
				const dwPipeMode = readArg(cpu, 2);
				const nMaxInstances = readArg(cpu, 3);
				const nOutBufferSize = readArg(cpu, 4);
				const nInBufferSize = readArg(cpu, 5);
				const nDefaultTimeOut = readArg(cpu, 6);
				// lpSecurityAttributes = arg 7
				const name = fn === 'CreateNamedPipeW' ? mem.readWString(lpName) : mem.readCString(lpName);
				const handle = this.createNamedPipe(
					name,
					dwOpenMode,
					dwPipeMode,
					nMaxInstances,
					nOutBufferSize,
					nInBufferSize,
					nDefaultTimeOut,
				);
				this.setError(this.lastError, mem);
				returnStdcall(cpu, handle, 8);
				return true;
			}

			case 'ConnectNamedPipe': {
				const hNamedPipe = readArg(cpu, 0);
				const lpOverlapped = readArg(cpu, 1);
				const ok = this.connectNamedPipe(hNamedPipe, lpOverlapped !== 0);
				if (!ok && lpOverlapped !== 0) {
					if (this.lastError === 997) {
						mem.writeU32(lpOverlapped, 0x0000_0103); // STATUS_PENDING for GetOverlappedResult
						const rec = this.handles.get(hNamedPipe >>> 0);
						if (rec && rec.kind === 'named-server') {
							const eventHandle = mem.readU32(lpOverlapped + 16) >>> 0;
							rec.pipe.pendingConnectOverlapped = {
								overlappedPtr: lpOverlapped >>> 0,
								eventHandle,
								mem,
							};
						}
					} else if (this.lastError === ERROR_PIPE_CONNECTED) {
						mem.writeU32(lpOverlapped, ERROR_SUCCESS);
						mem.writeU32(lpOverlapped + 4, 0);
						const eventHandle = mem.readU32(lpOverlapped + 16) >>> 0;
						if (eventHandle !== 0) {
							this.onSignalEvent?.(eventHandle);
						}
					}
				}
				this.setError(this.lastError, mem);
				returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}

			case 'DisconnectNamedPipe': {
				const hNamedPipe = readArg(cpu, 0);
				const ok = this.disconnectNamedPipe(hNamedPipe);
				this.setError(this.lastError, mem);
				returnStdcall(cpu, ok ? 1 : 0, 1);
				return true;
			}

			case 'WaitNamedPipeA':
			case 'WaitNamedPipeW': {
				const lpNamedPipeName = readArg(cpu, 0);
				const nTimeOut = readArg(cpu, 1);
				const name = fn === 'WaitNamedPipeW' ? mem.readWString(lpNamedPipeName) : mem.readCString(lpNamedPipeName);
				const ok = this.waitNamedPipe(name, nTimeOut);
				this.setError(this.lastError, mem);
				returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}

			case 'PeekNamedPipe': {
				const hNamedPipe = readArg(cpu, 0);
				const lpBuffer = readArg(cpu, 1);
				const nBufferSize = readArg(cpu, 2);
				const lpBytesRead = readArg(cpu, 3);
				const lpTotalBytesAvail = readArg(cpu, 4);
				const lpBytesLeftThisMessage = readArg(cpu, 5);
				const maxPeek = lpBuffer !== 0 ? nBufferSize : 0;
				const res = this.peekNamedPipe(hNamedPipe, maxPeek);
				this.setError(res.error, mem);
				if (res.ok) {
					if (lpBuffer !== 0 && res.data.length > 0) {
						mem.writeBytes(lpBuffer, res.data);
					}
					if (lpBytesRead !== 0) {
						mem.writeU32(lpBytesRead, res.bytesRead);
					}
					if (lpTotalBytesAvail !== 0) {
						mem.writeU32(lpTotalBytesAvail, res.totalBytesAvail);
					}
					if (lpBytesLeftThisMessage !== 0) {
						mem.writeU32(lpBytesLeftThisMessage, res.bytesLeftThisMessage);
					}
				}
				returnStdcall(cpu, res.ok ? 1 : 0, 6);
				return true;
			}

			case 'SetNamedPipeHandleState': {
				const hNamedPipe = readArg(cpu, 0);
				const lpMode = readArg(cpu, 1);
				const lpMaxCollectionCount = readArg(cpu, 2);
				const lpCollectDataTimeout = readArg(cpu, 3);
				const mode = lpMode !== 0 ? mem.readU32(lpMode) : undefined;
				const maxCount = lpMaxCollectionCount !== 0 ? mem.readU32(lpMaxCollectionCount) : undefined;
				const timeout = lpCollectDataTimeout !== 0 ? mem.readU32(lpCollectDataTimeout) : undefined;
				const ok = this.setNamedPipeHandleState(hNamedPipe, mode, maxCount, timeout);
				this.setError(this.lastError, mem);
				returnStdcall(cpu, ok ? 1 : 0, 4);
				return true;
			}

			case 'GetNamedPipeHandleStateA':
			case 'GetNamedPipeHandleStateW': {
				const hNamedPipe = readArg(cpu, 0);
				const lpState = readArg(cpu, 1);
				const lpCurInstances = readArg(cpu, 2);
				const lpMaxCollectionCount = readArg(cpu, 3);
				const lpCollectDataTimeout = readArg(cpu, 4);
				const lpUserName = readArg(cpu, 5);
				const nMaxUserNameSize = readArg(cpu, 6);
				const res = this.getNamedPipeHandleState(hNamedPipe);
				this.setError(res.error, mem);
				if (res.ok) {
					if (lpState !== 0) mem.writeU32(lpState, res.state);
					if (lpCurInstances !== 0) mem.writeU32(lpCurInstances, res.curInstances);
					if (lpMaxCollectionCount !== 0) mem.writeU32(lpMaxCollectionCount, res.maxCollectionCount);
					if (lpCollectDataTimeout !== 0) mem.writeU32(lpCollectDataTimeout, res.collectDataTimeout);
					if (lpUserName !== 0 && nMaxUserNameSize > 0) {
						if (fn === 'GetNamedPipeHandleStateW') {
							mem.writeWString(lpUserName, res.userName, nMaxUserNameSize);
						} else {
							mem.writeCString(lpUserName, res.userName, nMaxUserNameSize);
						}
					}
				}
				returnStdcall(cpu, res.ok ? 1 : 0, 7);
				return true;
			}

			case 'GetNamedPipeInfo': {
				const hNamedPipe = readArg(cpu, 0);
				const lpFlags = readArg(cpu, 1);
				const lpOutBufferSize = readArg(cpu, 2);
				const lpInBufferSize = readArg(cpu, 3);
				const lpMaxInstances = readArg(cpu, 4);
				const res = this.getNamedPipeInfo(hNamedPipe);
				this.setError(res.error, mem);
				if (res.ok) {
					if (lpFlags !== 0) mem.writeU32(lpFlags, res.flags);
					if (lpOutBufferSize !== 0) mem.writeU32(lpOutBufferSize, res.outBufferSize);
					if (lpInBufferSize !== 0) mem.writeU32(lpInBufferSize, res.inBufferSize);
					if (lpMaxInstances !== 0) mem.writeU32(lpMaxInstances, res.maxInstances);
				}
				returnStdcall(cpu, res.ok ? 1 : 0, 5);
				return true;
			}

			case 'TransactNamedPipe': {
				const hNamedPipe = readArg(cpu, 0);
				const lpInBuffer = readArg(cpu, 1);
				const nInBufferSize = readArg(cpu, 2);
				const lpOutBuffer = readArg(cpu, 3);
				const nOutBufferSize = readArg(cpu, 4);
				const lpBytesRead = readArg(cpu, 5);
				// lpOverlapped = arg 6
				const inData =
					lpInBuffer !== 0 && nInBufferSize > 0
						? mem.readBytes(lpInBuffer, nInBufferSize)
						: new Uint8Array(0);
				const res = this.transactNamedPipe(hNamedPipe, inData, nOutBufferSize);
				this.setError(res.error, mem);
				if (lpOutBuffer !== 0 && res.data.length > 0) {
					mem.writeBytes(lpOutBuffer, res.data);
				}
				if (lpBytesRead !== 0) {
					mem.writeU32(lpBytesRead, res.data.length);
				}
				returnStdcall(cpu, res.ok ? 1 : 0, 7);
				return true;
			}

			case 'CallNamedPipeA':
			case 'CallNamedPipeW': {
				const lpNamedPipeName = readArg(cpu, 0);
				const lpInBuffer = readArg(cpu, 1);
				const nInBufferSize = readArg(cpu, 2);
				const lpOutBuffer = readArg(cpu, 3);
				const nOutBufferSize = readArg(cpu, 4);
				const lpBytesRead = readArg(cpu, 5);
				const nTimeOut = readArg(cpu, 6);
				const name = fn === 'CallNamedPipeW' ? mem.readWString(lpNamedPipeName) : mem.readCString(lpNamedPipeName);
				const inData =
					lpInBuffer !== 0 && nInBufferSize > 0
						? mem.readBytes(lpInBuffer, nInBufferSize)
						: new Uint8Array(0);
				const res = this.callNamedPipe(name, inData, nOutBufferSize, nTimeOut);
				this.setError(res.error, mem);
				if (lpOutBuffer !== 0 && res.data.length > 0) {
					mem.writeBytes(lpOutBuffer, res.data);
				}
				if (lpBytesRead !== 0) {
					mem.writeU32(lpBytesRead, res.data.length);
				}
				returnStdcall(cpu, res.ok ? 1 : 0, 7);
				return true;
			}

			case 'CreateMailslotA':
			case 'CreateMailslotW': {
				const lpName = readArg(cpu, 0);
				const nMaxMessageSize = readArg(cpu, 1);
				const lReadTimeout = readArg(cpu, 2);
				// lpSecurityAttributes = arg 3
				const name = fn === 'CreateMailslotW' ? mem.readWString(lpName) : mem.readCString(lpName);
				const handle = this.createMailslot(name, nMaxMessageSize, lReadTimeout);
				this.setError(this.lastError, mem);
				returnStdcall(cpu, handle, 4);
				return true;
			}

			case 'GetMailslotInfo': {
				const hMailslot = readArg(cpu, 0);
				const lpMaxMessageSize = readArg(cpu, 1);
				const lpNextSize = readArg(cpu, 2);
				const lpMessageCount = readArg(cpu, 3);
				const lpReadTimeout = readArg(cpu, 4);
				const res = this.getMailslotInfo(hMailslot);
				this.setError(res.error, mem);
				if (res.ok) {
					if (lpMaxMessageSize !== 0) mem.writeU32(lpMaxMessageSize, res.maxMessageSize);
					if (lpNextSize !== 0) mem.writeU32(lpNextSize, res.nextSize);
					if (lpMessageCount !== 0) mem.writeU32(lpMessageCount, res.messageCount);
					if (lpReadTimeout !== 0) mem.writeU32(lpReadTimeout, res.readTimeout);
				}
				returnStdcall(cpu, res.ok ? 1 : 0, 5);
				return true;
			}

			case 'SetMailslotInfo': {
				const hMailslot = readArg(cpu, 0);
				const lReadTimeout = readArg(cpu, 1);
				const ok = this.setMailslotInfo(hMailslot, lReadTimeout);
				this.setError(this.lastError, mem);
				returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}

			default:
				return false;
		}
	}
}
