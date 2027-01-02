// Dedicated ES module Web Worker entry point for vibeDOS.
// Owns VibeDosMachine and VibeDosWorkerRuntime off the main UI thread,
// synchronizing framebuffer output and lock-free keyboard/mouse input over SharedArrayBuffer + Atomics
// (with automatic transferable ImageData fallback when SharedArrayBuffer is unavailable).

import { VibeDosMachine, type IdeBlockDevice } from './vibeDos';
import { brotliDecode } from './brotliDecode';
import { ensureVibeHotLoaded, isVibeHotReady } from './vibeHot';
import { checkSnapshotCompatibility, inspectVdsSnapshotHeader } from '../dom/vibebox/snapshotGuard';
import { classifyBootFrame, type WindowsBootSplashKind } from '../dom/vibebox/osBootSplash';
import { GuestKernelMouseSync } from './guestMouseSync';
import {
	NT4_LOGICAL_CURSOR_LAYOUT,
	NtGuestCursorState,
	NtLogicalCursorState,
	WIN2K_LOGICAL_CURSOR_LAYOUT,
	Win16GuestCursorState,
	WinNt35CursorState,
	XP_CURSOR_LAYOUT,
	XP_LOGICAL_CURSOR_LAYOUT,
} from './guestCursorState';
import { GuestWindowSync, type GuestWindowEra, type GuestWindowInfo } from './guestWindowSync';
import { Win31DisplayResizer } from './win31DisplayResize';
import { Win30DisplayResizer } from './win30DisplayResize';
import { GuestCursorSpriteTracker } from './guestCursorSprite';
import { ModernGuestCursorState, modernCursorSetFromDiskUrl } from './guestCursorModern';
import {
	APIC_DELIVERY_FIXED,
	APIC_DELIVERY_INIT,
	APIC_DELIVERY_SIPI,
	APIC_SHORTHAND_ALL_EXCL,
	APIC_SHORTHAND_ALL_INCL,
	APIC_SHORTHAND_NONE,
} from './apic';
import {
	AP_CMD_FIXED,
	AP_CMD_INIT,
	AP_CMD_SIPI,
	AP_CMD_STOP,
	AP_SLOT_CMD,
	AP_SLOT_SEQ,
	AP_SLOT_VECTOR,
	SMP_AP_MAILBOX_INTS,
	type ApWorkerInitMessage,
} from './vibeDosApWorker';
import { IDE_SECTOR_SIZE } from './ide';
import { ntDirectBootFromDisk } from './ntDirectBootDisk';
import { VmAotStore } from './vmAot';
import { DEFAULT_WISP_URL, WispNetworkStack, type ProxyHttpRequest, type ProxyHttpResponse, type WispNetStats } from './wispNet';
import {
	CTRL_KEY_HEAD,
	CTRL_KEY_RING_BASE,
	CTRL_KEY_RING_MASK,
	CTRL_KEY_TAIL,
	SharedControlBridge,
	VibeDosWorkerRuntime,
	WORKER_STATE_EXITED,
	WORKER_STATE_HALTED,
	WORKER_STATE_IDLE,
	WORKER_STATE_RUNNING,
	createVibeDosBuffers,
	type VibeDosWorkerCommand,
	type VibeDosWorkerEvent,
} from './worker';

// Extended SharedControlBridge Int32 slots (within SHARED_CONTROL_BYTES = 4096 bytes).
export const CTRL_INSN_LO = 12;
export const CTRL_INSN_HI = 13;
export const CTRL_CPU_USER_MICROS = 14;
export const CTRL_CPU_SYS_MICROS = 15;

// Bit 16 in the shared key ring marks a raw PC AT Set-1 hardware scancode
// (bit 16 clear = BIOS scancode + ASCII pair from SharedControlBridge.pushKey).
export const KEY_RING_HARDWARE_FLAG = 0x10000;

// SharedArrayBuffer Int32 slots for synchronous remote disk chunk reads from worker -> main thread.
export const DISK_SYNC_CTRL_STATE = 0; // 0 = waiting, 1 = ready, -1 = error
export const DISK_SYNC_CTRL_BYTES = 1; // number of bytes copied into syncDataBuffer
export const DISK_SYNC_CTRL_CHUNK = 2; // requested chunk index
export const DISK_SYNC_CTRL_INTS = 8;

const DEFAULT_CYCLES_PER_SLICE = 64_000_000;
const CHUNK_CYCLES = 250_000;
const MAX_SLICE_BUDGET_MS = 8;
const BOOT_TURBO_SLICE_BUDGET_MS = 32;
const FRAME_PUBLISH_INTERVAL_MS = 16;
const FRAME_ACK_WATCHDOG_MS = 250;
const MOUSE_STATUS_SLICE_INTERVAL_MS = 50;
const BOOT_TURBO_FRAME_INTERVAL_MS = 160;
// While the page's Windows boot splash covers the VM nothing is converted or published;
// a sampled frame every SPLASH_SAMPLE_INTERVAL_MS is classified for a STOP screen or the
// logon/desktop. Two matching samples (250 ms apart) confirm the desktop, so one transient
// frame during the mode switch does not lift the splash. SPLASH_HOLD_MAX_MS bounds the hold:
// past it frames publish again and the page's own frame polling decides, as before.
const SPLASH_SAMPLE_INTERVAL_MS = 250;
const SPLASH_DESKTOP_CONFIRM_SAMPLES = 2;
const SPLASH_HOLD_MAX_MS = 300_000;
const TEXT_BLINK_INTERVAL_MS = 250;
const HALT_SLEEP_FAST_MS = 1;
const HALT_SLEEP_IDLE_MS = 2;
const MAX_CONSECUTIVE_IMMEDIATE_SLICES = 16;
const DEFAULT_MAX_CACHED_CHUNKS = 512;
const DISK_SYNC_WAIT_TIMEOUT_MS = 30_000;
const SANDBOXP_MOUSE_OFFSET = 0x02320008;
const SANDBOXP_MOUSE_BUFFER_SIZE = 9;

function hasVds1Magic(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === 0x56 &&
		bytes[1] === 0x44 &&
		bytes[2] === 0x53 &&
		bytes[3] === 0x31
	);
}

function decompressVdsSnapshotBytes(buf: ArrayBuffer | Uint8Array): Uint8Array {
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	if (hasVds1Magic(bytes)) {
		return bytes;
	}
	const decoded = brotliDecode(bytes);
	if (!hasVds1Magic(decoded)) {
		throw new Error('Decompressed vibeDOS snapshot does not start with VDS1 magic.');
	}
	return decoded;
}

function needsVibeHotWarmup(buf: ArrayBuffer | Uint8Array | null | undefined): boolean {
	if (!buf || buf.byteLength < 4 || isVibeHotReady()) return false;
	if (typeof location === 'undefined' || !/^https?:/.test(location.protocol)) return false;
	const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
	return !hasVds1Magic(bytes);
}

export function hasSandboXpMouseBuffer(mem: Uint8Array, offset = SANDBOXP_MOUSE_OFFSET): boolean {
	if (mem.length < offset + SANDBOXP_MOUSE_BUFFER_SIZE) return false;
	let i = 0;
	let xDigits = 0;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		const c = mem[offset + i];
		if (c >= 0x30 && c <= 0x39) {
			xDigits++;
			i++;
		} else {
			break;
		}
	}
	if (xDigits < 1 || xDigits > 4 || i >= SANDBOXP_MOUSE_BUFFER_SIZE) return false;
	if (mem[offset + i] !== 0x78) return false; // ASCII 'x'
	i++;
	let yDigits = 0;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		const c = mem[offset + i];
		if (c >= 0x30 && c <= 0x39) {
			yDigits++;
			i++;
		} else {
			break;
		}
	}
	if (yDigits < 1 || yDigits > 4) return false;
	while (i < SANDBOXP_MOUSE_BUFFER_SIZE) {
		if (mem[offset + i] !== 0) return false;
		i++;
	}
	return true;
}

export function writeSandboXpMouseCoords(mem: Uint8Array, gx: number, gy: number): boolean {
	if (mem.length < SANDBOXP_MOUSE_OFFSET + SANDBOXP_MOUSE_BUFFER_SIZE) return false;
	const x = Math.max(0, Math.min(9999, Math.round(gx)));
	const y = Math.max(0, Math.min(9999, Math.round(gy)));
	const str = `${x}x${y}`;
	const len = Math.min(str.length, SANDBOXP_MOUSE_BUFFER_SIZE);
	for (let i = 0; i < SANDBOXP_MOUSE_BUFFER_SIZE; i++) {
		mem[SANDBOXP_MOUSE_OFFSET + i] = i < len ? str.charCodeAt(i) & 0x7f : 0;
	}
	return true;
}

export interface VibeDosRemoteDiskConfig {
	url: string;
	totalSize: number;
	chunkSize: number;
	useParts: boolean;
	partfileFormat?: 'range' | 'start';
	initialChunks?: Array<{ index: number; data: Uint8Array }>;
	syncCtrlBuffer?: SharedArrayBuffer;
	syncDataBuffer?: SharedArrayBuffer;
}

const UNSUPPORTED_WINDOW_SCAN_SPLASH_KINDS = new Set<WindowsBootSplashKind>([
	'win1',
	'win2',
	'win30',
	'winnt31',
	'winnt35',
]);

const UNSUPPORTED_WINDOW_SCAN_TAGS: readonly string[] = [
	'winnt31',
	'winnt35',
	'nt 3.1',
	'nt 3.5',
	'reactos',
	'openbsd',
	'freebsd',
	'netbsd',
	'tinycore',
	'kolibri',
	'basiclinux',
	'bl3-5',
	'elks',
	'linux',
	'msdos',
	'freedos',
	'drdos',
	'psychdos',
	'cpm386',
	'freegem',
	'86dos',
	'win101',
	'windows101',
	'win30',
	'windows30',
];

// Returns false for guests known not to use GuestWindowSync layouts (NT 3.1/3.51, ReactOS,
// DOS, Win1-3.0, BSD/Linux) so maybeReportGuestWindows avoids a 256+ MiB RAM scan.
export function supportsLegacyWindowScan(
	diskUrl: string | null | undefined,
	splashKind?: WindowsBootSplashKind | null,
): boolean {
	if (splashKind && UNSUPPORTED_WINDOW_SCAN_SPLASH_KINDS.has(splashKind)) {
		return false;
	}
	const lower = (diskUrl ?? '').toLowerCase();
	if (!lower) return true;
	if (UNSUPPORTED_WINDOW_SCAN_TAGS.some((tag) => lower.includes(tag))) {
		return false;
	}
	if (/(?:^|[/._-])win(?:dows)?2(?:03)?(?=\.|$)/.test(lower)) {
		return false;
	}
	return true;
}

export function buildRemoteChunkUrl(
	baseUrl: string,
	chunkIndex: number,
	chunkSize: number,
	partfileFormat: 'range' | 'start' = 'range'
): string {
	const extMatch = baseUrl.match(/\.[^.]+(\.zst)?$/);
	const ext = extMatch ? extMatch[0] : '';
	let prefix = baseUrl.substring(0, baseUrl.length - ext.length);
	if (!prefix.endsWith('/')) prefix += '-';
	const start = chunkIndex * chunkSize;
	if (partfileFormat === 'start') {
		return `${prefix}${start}${ext}`;
	}
	const end = start + chunkSize;
	return `${prefix}${start}-${end}${ext}`;
}

export class ChunkedRemoteIdeBlockDevice implements IdeBlockDevice {
	readonly sizeBytes: number;
	readonly chunkSize: number;
	readonly url: string;
	readonly useParts: boolean;
	readonly partfileFormat: 'range' | 'start';
	readonly readOnly = false;

	private readonly totalChunks: number;
	private readonly maxCachedChunks: number;
	private readonly chunkCache = new Map<number, Uint8Array>();
	private readonly cowOverlay = new Map<number, Uint8Array>();
	private readonly syncCtrl: Int32Array | null;
	private readonly syncData: Uint8Array | null;
	private readonly requestChunk: (chunkIndex: number, prefetch: number[]) => void;
	private lastFetchedChunk = -2;
	private sequentialRun = 0;

	constructor(
		config: VibeDosRemoteDiskConfig,
		requestChunk: (chunkIndex: number, prefetch: number[]) => void,
		maxCachedChunks = DEFAULT_MAX_CACHED_CHUNKS
	) {
		this.url = config.url;
		this.sizeBytes = Math.max(0, Math.floor(config.totalSize));
		this.chunkSize = Math.max(IDE_SECTOR_SIZE, Math.floor(config.chunkSize || 262_144));
		this.useParts = config.useParts;
		this.partfileFormat = config.partfileFormat ?? 'range';
		this.totalChunks = Math.max(1, Math.ceil(this.sizeBytes / this.chunkSize));
		this.maxCachedChunks = Math.max(8, maxCachedChunks);
		this.syncCtrl = config.syncCtrlBuffer ? new Int32Array(config.syncCtrlBuffer) : null;
		this.syncData = config.syncDataBuffer ? new Uint8Array(config.syncDataBuffer) : null;
		this.requestChunk = requestChunk;

		if (config.initialChunks) {
			for (const entry of config.initialChunks) {
				this.seedChunk(entry.index, entry.data);
			}
		}
	}

	seedChunk(chunkIndex: number, data: Uint8Array): void {
		if (chunkIndex < 0 || chunkIndex >= this.totalChunks) return;
		const normalized =
			data.byteLength === this.chunkSize
				? data
				: (() => {
						const buf = new Uint8Array(this.chunkSize);
						buf.set(data.subarray(0, Math.min(data.byteLength, this.chunkSize)), 0);
						return buf;
					})();
		if (this.chunkCache.has(chunkIndex)) {
			this.chunkCache.delete(chunkIndex);
		}
		this.chunkCache.set(chunkIndex, normalized);
		while (this.chunkCache.size > this.maxCachedChunks) {
			let evicted = false;
			for (const key of this.chunkCache.keys()) {
				if (key === 0) continue;
				this.chunkCache.delete(key);
				evicted = true;
				break;
			}
			if (!evicted) break;
		}
	}

	clearWrites(): void {
		this.cowOverlay.clear();
	}

	clearDirtySectors(): void {
		this.cowOverlay.clear();
	}

	exportDirtySectors(): Array<{ lba: number; data: Uint8Array }> {
		return Array.from(this.cowOverlay.entries())
			.sort((a, b) => a[0] - b[0])
			.map(([lba, data]) => ({ lba, data: new Uint8Array(data) }));
	}

	importDirtySectors(sectors: ReadonlyArray<{ lba: number; data: Uint8Array }>): void {
		this.cowOverlay.clear();
		for (const entry of sectors) {
			this.cowOverlay.set(entry.lba, new Uint8Array(entry.data));
		}
	}

	getCachedChunkCount(): number {
		return this.chunkCache.size;
	}

	getCowSectorCount(): number {
		return this.cowOverlay.size;
	}

	private getChunk(chunkIndex: number): Uint8Array {
		if (chunkIndex < 0 || chunkIndex >= this.totalChunks) {
			return new Uint8Array(this.chunkSize);
		}
		const cached = this.chunkCache.get(chunkIndex);
		if (cached !== undefined) {
			// Refresh LRU order.
			this.chunkCache.delete(chunkIndex);
			this.chunkCache.set(chunkIndex, cached);
			return cached;
		}
		return this.fetchChunkSync(chunkIndex);
	}

	private fetchChunkSync(chunkIndex: number): Uint8Array {
		if (chunkIndex === this.lastFetchedChunk + 1) {
			this.sequentialRun++;
		} else {
			this.sequentialRun = 0;
		}
		this.lastFetchedChunk = chunkIndex;

		if (this.syncCtrl && this.syncData) {
			// Aggressive read-ahead during sequential OS boot reads (up to 12 chunks = 3 MiB over HTTP/2).
			const lookahead = this.sequentialRun >= 2 ? 12 : 6;
			const prefetch: number[] = [];
			for (let i = 1; i <= lookahead; i++) {
				const nextIdx = chunkIndex + i;
				if (nextIdx < this.totalChunks && !this.chunkCache.has(nextIdx)) {
					prefetch.push(nextIdx);
				}
			}

			Atomics.store(this.syncCtrl, DISK_SYNC_CTRL_STATE, 0);
			Atomics.store(this.syncCtrl, DISK_SYNC_CTRL_BYTES, 0);
			Atomics.store(this.syncCtrl, DISK_SYNC_CTRL_CHUNK, chunkIndex);
			this.requestChunk(chunkIndex, prefetch);

			const waitResult = Atomics.wait(
				this.syncCtrl,
				DISK_SYNC_CTRL_STATE,
				0,
				DISK_SYNC_WAIT_TIMEOUT_MS
			);
			const state = Atomics.load(this.syncCtrl, DISK_SYNC_CTRL_STATE);
			if (waitResult !== 'timed-out' && state === 1) {
				const len = Math.max(
					0,
					Math.min(this.chunkSize, Atomics.load(this.syncCtrl, DISK_SYNC_CTRL_BYTES))
				);
				const out = new Uint8Array(this.chunkSize);
				if (len > 0) {
					out.set(this.syncData.subarray(0, len), 0);
				}
				this.seedChunk(chunkIndex, out);
				return out;
			}
			return new Uint8Array(this.chunkSize);
		}

		// Fallback for worker contexts without SharedArrayBuffer (direct CORS/same-origin URLs only).
		if (typeof XMLHttpRequest !== 'undefined') {
			try {
				const xhr = new XMLHttpRequest();
				if (this.useParts) {
					xhr.open(
						'GET',
						buildRemoteChunkUrl(this.url, chunkIndex, this.chunkSize, this.partfileFormat),
						false
					);
				} else {
					const start = chunkIndex * this.chunkSize;
					const end = Math.min(this.sizeBytes - 1, start + this.chunkSize - 1);
					xhr.open('GET', this.url, false);
					xhr.setRequestHeader('Range', `bytes=${start}-${end}`);
				}
				xhr.responseType = 'arraybuffer';
				xhr.send();
				if ((xhr.status === 200 || xhr.status === 206) && xhr.response instanceof ArrayBuffer) {
					const bytes = new Uint8Array(xhr.response);
					this.seedChunk(chunkIndex, bytes);
					return this.chunkCache.get(chunkIndex) ?? bytes;
				}
			} catch {
				// Return zeroed chunk if synchronous XHR is blocked.
			}
		}

		return new Uint8Array(this.chunkSize);
	}

	readSectorsInto(lba: number, count: number, dest: Uint8Array, destOffset = 0): boolean {
		if (count <= 0) return true;
		const totalBytes = count * IDE_SECTOR_SIZE;
		if (destOffset < 0 || destOffset + totalBytes > dest.byteLength) return false;
		if (lba < 0) {
			dest.fill(0, destOffset, destOffset + totalBytes);
			return true;
		}

		for (let i = 0; i < count; i++) {
			const sectorLba = lba + i;
			const dst = destOffset + i * IDE_SECTOR_SIZE;
			const cow = this.cowOverlay.get(sectorLba);
			if (cow !== undefined) {
				dest.set(cow, dst);
				continue;
			}

			const byteOff = sectorLba * IDE_SECTOR_SIZE;
			if (byteOff >= this.sizeBytes) {
				dest.fill(0, dst, dst + IDE_SECTOR_SIZE);
				continue;
			}

			const chunkIndex = Math.floor(byteOff / this.chunkSize);
			const offInChunk = byteOff - chunkIndex * this.chunkSize;
			const firstAvail = Math.min(IDE_SECTOR_SIZE, this.chunkSize - offInChunk);
			const chunk = this.getChunk(chunkIndex);
			dest.set(chunk.subarray(offInChunk, offInChunk + firstAvail), dst);

			if (firstAvail < IDE_SECTOR_SIZE) {
				const nextChunk = this.getChunk(chunkIndex + 1);
				dest.set(nextChunk.subarray(0, IDE_SECTOR_SIZE - firstAvail), dst + firstAvail);
			}
		}
		return true;
	}

	readSectors(lba: number, count: number): Uint8Array {
		const out = new Uint8Array(Math.max(0, count) * IDE_SECTOR_SIZE);
		if (count <= 0 || lba < 0) return out;
		this.readSectorsInto(lba, count, out, 0);
		return out;
	}

	writeSectors(lba: number, data: Uint8Array): void {
		const count = Math.floor(data.byteLength / IDE_SECTOR_SIZE);
		for (let i = 0; i < count; i++) {
			const sectorLba = lba + i;
			if (sectorLba < 0 || sectorLba * IDE_SECTOR_SIZE >= this.sizeBytes) continue;
			const copy = new Uint8Array(IDE_SECTOR_SIZE);
			copy.set(data.subarray(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE));
			this.cowOverlay.set(sectorLba, copy);
		}
	}
}

export interface VibeDosCpuRegs {
	ax: number;
	bx: number;
	cx: number;
	dx: number;
	si: number;
	di: number;
	bp: number;
	sp: number;
	cs: number;
	ds: number;
	es: number;
	ss: number;
	ip: number;
	flags: number;
	halted: boolean;
	terminated: boolean;
	exitCode: number;
	cycles: number;
	instructionCount: number;
}

export type VibeDosWorkerHostMessage =
	| {
		type: 'boot';
		diskBytes?: Uint8Array | null;
		bootDrive: number;
		cpuCount?: number;
		memoryMb?: number;
		fdaBytes?: Uint8Array | null;
		hdaBytes?: Uint8Array | null;
		hdbBytes?: Uint8Array | null;
		hdaRemote?: VibeDosRemoteDiskConfig | null;
		stateBytes?: ArrayBuffer | null;
		vmAotBytes?: ArrayBuffer | null;
		memoryBuffer?: SharedArrayBuffer | ArrayBuffer;
		controlBuffer?: SharedArrayBuffer | ArrayBuffer;
		fbBuffer?: SharedArrayBuffer | ArrayBuffer;
		cyclesPerSlice?: number;
		wispUrl?: string;
		nicIrq?: number;
		cpuidMaxBasicLeaf?: number;
		// a cold boot of an NTLDR disk starts the kernel from the TypeScript NT loader
		// (ntDirectBootDisk.ts) unless this is false; false keeps NTLDR on the BIOS path
		ntDirectBoot?: boolean;
		// the boot splash the page shows over this VM, null when none (see 'splash-hold')
		splashHold?: WindowsBootSplashKind | null;
		// guest kernel HRT (guestKernelHle.ts, win32kHle.ts) on for this VM
		guestKernelHle?: boolean;
		// COM1 Microsoft Serial Mouse PnP device attached (false on NT-family/modern OSes)
		serialMouseEnabled?: boolean;
	}
	// the page shows (kind) or removed (null) its Windows boot splash over the VM
	| { type: 'splash-hold'; kind: WindowsBootSplashKind | null }
	| { type: 'attach-hdb'; hdbBytes: Uint8Array | null }
	| {
		type: 'http-proxy-response';
		requestId: number;
		ok: boolean;
		status?: number;
		statusText?: string;
		headers?: Record<string, string>;
		body?: Uint8Array;
		error?: string;
		url?: string;
	}
	| { type: 'disk-chunk-prefetch'; chunkIndex: number; data: Uint8Array }
	| { type: 'key'; scancode: number; ascii?: number; hardware?: boolean }
	| { type: 'wake' }
	| { type: 'frame-ack' }
	| { type: 'mouse'; x: number; y: number; buttons: number; sync?: boolean }
	| { type: 'mouse-delta'; dx: number; dy: number; buttons: number }
	// wheel notches, positive away from the user (scroll up)
	| { type: 'mouse-wheel'; notches: number; buttons: number }
	| { type: 'set-host-cursor'; active: boolean; pointerInside?: boolean }
	// read the guest's window list from its RAM and post 'guest-windows' when it changes;
	// hideCursor also keeps the guest's own cursor hidden (NT 2000, XP and 7)
	| { type: 'watch-guest-windows'; enabled: boolean; children?: boolean; hideCursor?: boolean; intervalMs?: number }
	| { type: 'request-display-resize'; width: number; height: number }
	| { type: 'pause' }
	| { type: 'resume' }
	| { type: 'reset' }
	| { type: 'stop' }
	| { type: 'get-regs'; requestId?: number }
	| { type: 'save-state'; requestId: number }
	| { type: 'restore-state'; requestId: number; stateBytes: ArrayBuffer }
	| { type: 'vm-disk-info'; requestId: number }
	| { type: 'vm-disk-read'; requestId: number; offset: number; length: number }
	| { type: 'vm-disk-write'; requestId: number; offset: number; data: Uint8Array }
	| { type: 'mic-pcm'; samples: Int16Array; sampleRate: number }
	| { type: 'audio-muted'; muted: boolean }
	| VibeDosWorkerCommand;

export type VibeDosWorkerOutMessage =
	| { type: 'booted'; isShared: boolean; width: number; height: number; mode: number }
	| { type: 'host-launch-app'; appId: string }
	| { type: 'mic-demand'; active: boolean }
	| { type: 'audio-pcm'; pcm: ArrayBuffer; sampleRate: number }
	| { type: 'net-stats'; net: WispNetStats }
	| { type: 'disk-read-chunk'; chunkIndex: number; prefetch?: number[] }
	| {
		type: 'http-proxy-request';
		requestId: number;
		method: string;
		url: string;
		headers: Record<string, string>;
		body?: Uint8Array;
	}
	| {
		type: 'frame';
		seq: number;
		width: number;
		height: number;
		mode: number;
		halted: boolean;
		terminated: boolean;
		exitCode: number;
		instructionCount: number;
		userMicros: number;
		sysMicros: number;
		imageData?: ImageData;
		rgba?: Uint8ClampedArray;
	}
	| { type: 'regs'; requestId?: number; regs: VibeDosCpuRegs }
	| {
		type: 'save-state-result';
		requestId: number;
		ok: boolean;
		stateBytes?: ArrayBuffer;
		error?: string;
	}
	| {
		type: 'restore-state-result';
		requestId: number;
		ok: boolean;
		width?: number;
		height?: number;
		error?: string;
	}
	| {
		type: 'vm-disk-info-result';
		requestId: number;
		ok: boolean;
		size?: number;
		sectorSize?: number;
		drive?: number;
		readOnly?: boolean;
		error?: string;
	}
	| {
		type: 'vm-disk-read-result';
		requestId: number;
		ok: boolean;
		data?: Uint8Array;
		error?: string;
	}
	| {
		type: 'vm-disk-write-result';
		requestId: number;
		ok: boolean;
		error?: string;
	}
	| { type: 'terminated'; exitCode: number; instructionCount: number }
	| {
		type: 'mouse-status';
		active: boolean;
		absolute: boolean;
		rawCapture?: boolean;
		hasHardwareCursor?: boolean;
		softwareCursor?: boolean;
	}
	| {
		type: 'mouse-cursor';
		visible: boolean;
		width: number;
		height: number;
		hotX: number;
		hotY: number;
		rgba: Uint8Array | null;
		// 'sprite': the guest's own software cursor shape, learned from the framebuffer
		source?: 'hardware' | 'sprite';
		// stable per learned shape so the host can cache its image
		id?: number;
	}
	// the XP guest's system cursor by name (public/vibedos-boot/cursors-xp), null for an
	// application cursor or when win32k's cursor state is not found; hidden: its show count < 0;
	// set: the folder suffix of another era's images (cursors-nt4, cursors-win2k), xp when absent
	| { type: 'guest-cursor-shape'; name: string | null; hidden: boolean; set?: string }
	// a Win16 or 9x guest's cursor read from guest memory (CURSORSHAPE behind USER's cursor
	// handle): id is the handle, rgba null when no cursor handle is found
	| {
		type: 'guest-cursor-image';
		id: number;
		width: number;
		height: number;
		hotX: number;
		hotY: number;
		rgba: Uint8Array | null;
	}
	// the guest's windows front to back (see guestWindowSync.ts); era null: no window list found
	| { type: 'guest-windows'; era: GuestWindowEra | null; windows: GuestWindowInfo[] }
	| { type: 'state'; state: 'running' | 'paused' | 'stopped' | 'terminated'; exitCode?: number }
	| { type: 'error'; message: string }
	// the splash hold ended: the guest shows a STOP or error screen ('error'), reached its
	// logon or desktop ('desktop'), or SPLASH_HOLD_MAX_MS passed ('timeout'); frames publish again
	| { type: 'splash-release'; reason: VibeDosSplashReleaseReason }
	| VibeDosWorkerEvent;

export type VibeDosSplashReleaseReason = 'desktop' | 'error' | 'timeout';

interface WorkerScopeLike {
	postMessage(message: VibeDosWorkerOutMessage, transfer?: Transferable[]): void;
	onmessage: ((ev: { data: VibeDosWorkerHostMessage }) => void) | null;
}

const isWorkerScope =
	typeof globalThis !== 'undefined' &&
	typeof (globalThis as { postMessage?: unknown }).postMessage === 'function' &&
	typeof (globalThis as { document?: unknown }).document === 'undefined';

export class VibeDosDedicatedWorker {
	private machine: VibeDosMachine | null = null;
	private wispNet: WispNetworkStack | null = null;
	// guest network counters for the FPS / MIPS overlay, posted once a second while they move
	private netStatsTimer: ReturnType<typeof setInterval> | null = null;
	private lastNetStatsKey = '';
	private bridge: SharedControlBridge | null = null;
	private legacyRuntime: VibeDosWorkerRuntime | null = null;
	private apWorkers: Worker[] = [];
	private smpMailboxBuffer: SharedArrayBuffer | null = null;
	private smpMailbox: Int32Array | null = null;

	private memoryBuffer: SharedArrayBuffer | ArrayBuffer | undefined;
	private controlBuffer: SharedArrayBuffer | ArrayBuffer | undefined;
	private fbBuffer: SharedArrayBuffer | ArrayBuffer | undefined;

	private lastDiskBytes: Uint8Array | null = null;
	private lastBootDrive = 0x00;
	private lastCpuCount = 2;
	private lastMemoryMb: number | undefined;
	private lastFdaBytes: Uint8Array | null = null;
	private lastHdaBytes: Uint8Array | null = null;
	private lastHdbBytes: Uint8Array | null = null;
	private lastHdaRemote: VibeDosRemoteDiskConfig | null = null;
	private nextProxyReqId = 1;
	private readonly pendingProxyRequests = new Map<
		number,
		{ resolve: (resp: ProxyHttpResponse) => void; reject: (err: Error) => void }
	>();
	private lastWispUrl: string = DEFAULT_WISP_URL;
	private lastNicIrq: number | undefined;
	private lastCpuidMaxBasicLeaf: number | undefined;
	private lastGuestKernelHle = false;
	private lastSerialMouseEnabled: boolean | undefined;
	private pendingDisplayResize: { width: number; height: number } | null = null;
	private remoteHdaDevice: ChunkedRemoteIdeBlockDevice | null = null;

	private cyclesPerSlice = DEFAULT_CYCLES_PER_SLICE;
	private loopTimer: ReturnType<typeof setTimeout> | null = null;
	private sliceChannel: MessageChannel | null = null;
	private immediateSlicePending = false;
	private consecutiveImmediateSlices = 0;
	private inSlice = false;
	private running = false;
	private paused = false;
	private bootSeq = 0;
	private lastMouseSeq = 0;
	private lastMouseX: number | null = null;
	private lastMouseY: number | null = null;
	private lastMouseButtons = 0;
	private lastAuxReportingEpoch = 0;
	private lastSerialInitEpoch = 0;
	private lastMouseScreenW = 0;
	private lastMouseScreenH = 0;
	private sandboXpMouseActive = false;
	private readonly guestMouseSync = new GuestKernelMouseSync();
	// the XP guest's current system cursor, read from win32k (see guestCursorState.ts)
	private readonly xpCursorState = new NtGuestCursorState();
	// NT 4.0 and 2000: the cursor win32k shows, and the blanking of the pointer GDI draws
	private readonly ntCursorState = new NtLogicalCursorState();
	// NT 3.51: csrss.exe winsrv/gdisrv monochrome cursor and SimPointer surface blanking
	private readonly winnt35CursorState = new WinNt35CursorState();
	private lastWinNt35CursorKey = '';
	private lastCursorShapeKey = '';
	// Windows 3.1 and 98: the cursor handle in USER's data segment and the shape it points at
	private readonly win16CursorState = new Win16GuestCursorState();
	private lastWin16CursorKey = '';
	private needsCursorEraseNudge = false;
	private readonly guestWindowSync = new GuestWindowSync();
	private readonly win31DisplayResizer = new Win31DisplayResizer();
	private readonly win30DisplayResizer = new Win30DisplayResizer();
	private guestWindowsWatch: { children: boolean; hideCursor: boolean; intervalMs: number } | null = null;
	private guestWindowsAtMs = 0;
	private guestWindowsKey = '';
	// Windows 7 to 11: the cursor win32k shows, read from gpcurLogCurrent (see guestCursorModern.ts)
	private readonly modernCursorState = new ModernGuestCursorState();
	private hostDomCursorActive = true;
	private lastGuestMouseActive = false;
	private lastGuestMouseAbsolute = false;
	private lastGuestRawCapture = false;
	private lastGuestHasHardwareCursor = false;
	private lastGuestSoftwareCursor = false;
	private lastHwCursorRevision = -1;
	private readonly cursorSprites = new GuestCursorSpriteTracker();
	private hostPointerInside = true;
	private spriteCursorPosted = false;
	private instructionCount = 0;
	private cpuUserMicros = 0;
	private cpuSysMicros = 0;
	private lastFramePublishMs = 0;
	private lastMicStepMs = 0;
	private lastAudioStepMs = 0;
	private audioMuted = true;
	private lastPublishedWidth = 0;
	private lastPublishedHeight = 0;
	private lastPublishedMode = -1;
	private frameInFlight = false;
	private lastFrameSentAtMs = 0;
	private pendingFrameFlush = false;
	private lastMouseStatusPollMs = -Infinity;
	private lastCursorShapePollMs = -Infinity;
	private lastAotIdleKey = '';
	private aotIdleWarmups = 0;
	// Boot turbo is for the cold-boot splash phase only. A restored snapshot is past boot,
	// and once the user types the text screen is the UI (DOS prompt): turbo there suppressed
	// the 250 ms text refresh and ran 32M-cycle slices, so DOS states looked frozen on resume.
	private bootTurboEnded = false;
	// set while the page's boot splash hides the VM (see SPLASH_SAMPLE_INTERVAL_MS)
	private splashHoldKind: WindowsBootSplashKind | null = null;
	private lastSplashKind: WindowsBootSplashKind | null = null;
	private splashHoldSinceMs = 0;
	private splashLastSampleMs = 0;
	private splashDesktopSamples = 0;

	private readonly post: (msg: VibeDosWorkerOutMessage, transfer?: Transferable[]) => void;

	constructor(post: (msg: VibeDosWorkerOutMessage, transfer?: Transferable[]) => void) {
		this.post = post;
	}

	handleMessage(msg: VibeDosWorkerHostMessage): void {
		if (!msg || typeof msg !== 'object') return;

		switch (msg.type) {
			case 'boot': {
				const seq = ++this.bootSeq;
				if (needsVibeHotWarmup(msg.stateBytes)) {
					void ensureVibeHotLoaded().then(() => {
						if (this.bootSeq === seq) this.handleBoot(msg);
					});
					return;
				}
				this.handleBoot(msg);
				return;
			}

			case 'disk-chunk-prefetch': {
				this.remoteHdaDevice?.seedChunk(msg.chunkIndex, msg.data);
				return;
			}

			case 'mic-pcm': {
				if (this.machine && msg.samples instanceof Int16Array && msg.samples.length > 0) {
					this.machine.audio.pushMicSamples(msg.samples, msg.sampleRate);
				}
				return;
			}

			case 'audio-muted': {
				this.audioMuted = Boolean(msg.muted);
				return;
			}

			case 'key': {
				if (!this.machine) {
					if (this.legacyRuntime) {
						this.legacyRuntime.handleCommand({
							type: 'key',
							scancode: msg.scancode,
							ascii: msg.ascii ?? 0,
						});
					}
					return;
				}
				this.drainSharedInputs();
				if ('hardware' in msg && msg.hardware) {
					this.machine.injectHardwareScancode(msg.scancode & 0xff);
				} else {
					this.machine.injectKey(msg.scancode & 0xff, (msg.ascii ?? 0) & 0xff);
				}
				this.bootTurboEnded = true;
				this.wakeNow();
				return;
			}

			case 'wake': {
				this.wakeNow();
				return;
			}

			case 'splash-hold': {
				const wasHeld = this.splashHoldKind !== null;
				this.setSplashHold(msg.kind ?? null);
				// the page lifted the splash itself (boot menu, its own frame poll, a restore):
				// repaint the whole screen now instead of waiting for the next dirty write
				if (wasHeld && this.splashHoldKind === null && this.machine && this.running && !this.inSlice) {
					this.maybePublishVideoFrame(performance.now(), true, Boolean(this.machine.cpu.halted), false, 0);
				}
				return;
			}

			case 'frame-ack': {
				this.frameInFlight = false;
				if (this.pendingFrameFlush && this.running && !this.paused && !this.inSlice) {
					this.pendingFrameFlush = false;
					this.maybePublishVideoFrame(performance.now(), true, Boolean(this.machine?.cpu.halted), false, 0);
				}
				return;
			}

			case 'mouse': {
				if (!this.machine) {
					if (this.legacyRuntime) {
						this.legacyRuntime.handleCommand(msg);
					}
					return;
				}
				this.applyMouseInput(msg.x, msg.y, msg.buttons & 0x07, Boolean('sync' in msg && msg.sync));
				this.wakeNow();
				return;
			}

			case 'mouse-delta': {
				if (!this.machine) return;
				this.applyMouseDelta(msg.dx, msg.dy, msg.buttons & 0x07);
				this.wakeNow();
				return;
			}

			case 'mouse-wheel': {
				if (!this.machine) return;
				this.applyMouseWheel(msg.notches, msg.buttons & 0x07);
				this.wakeNow();
				return;
			}

			case 'set-host-cursor': {
				const wasErasing = this.hostDomCursorActive && this.hostPointerInside;
				const prevHostDomActive = this.hostDomCursorActive;
				this.hostDomCursorActive = Boolean(msg.active);
				if (typeof msg.pointerInside === 'boolean') this.hostPointerInside = msg.pointerInside;
				if (!this.hostDomCursorActive && this.machine) {
					this.win16CursorState.restoreWin16Cursors(this.machine.memory.ram, this.machine.cpu);
					this.winnt35CursorState.restore(this.machine.memory.ram);
					this.xpCursorState.syncCursorLevelSuppression(this.machine.memory.ram, this.machine.cpu.mmu.cr4, false);
					this.lastWin16CursorKey = '';
					this.lastWinNt35CursorKey = '';
					this.needsCursorEraseNudge = false;
					this.cursorSprites.setCurrentKnown(0);
					this.cursorSprites.setSuppressedInRam(false);
				} else if (this.hostDomCursorActive && !prevHostDomActive) {
					this.lastWin16CursorKey = '';
					this.lastWinNt35CursorKey = '';
					this.needsCursorEraseNudge = true;
				}
				// the host stopped drawing the cursor: repaint the whole frame from VRAM so the
				// guest's own cursor, erased from earlier frames, shows again where it is
				if (wasErasing && !(this.hostDomCursorActive && this.hostPointerInside) && this.machine && !this.inSlice) {
					this.maybePublishVideoFrame(performance.now(), true, Boolean(this.machine.cpu.halted), false, 0);
				}
				this.machine?.setHostDomCursorActive(this.hostDomCursorActive);
				this.guestMouseSync.setHostDomCursorActive(this.hostDomCursorActive);
				this.modernCursorState.setHostDomCursorActive(this.hostDomCursorActive);
				return;
			}

			case 'watch-guest-windows': {
				this.guestWindowsWatch = msg.enabled
					? {
							children: Boolean(msg.children),
							hideCursor: Boolean(msg.hideCursor),
							intervalMs: Math.max(16, msg.intervalMs ?? 100),
						}
					: null;
				this.guestWindowsAtMs = 0;
				this.guestWindowsKey = '';
				return;
			}

			case 'request-display-resize': {
				if (!Number.isFinite(msg.width) || !Number.isFinite(msg.height) || msg.width <= 0 || msg.height <= 0) {
					return;
				}
				this.pendingDisplayResize = { width: msg.width, height: msg.height };
				this.flushPendingDisplayResize();
				return;
			}

			case 'pause': {
				this.paused = true;
				this.clearLoop();
				this.bridge?.setState(WORKER_STATE_IDLE);
				this.post({ type: 'state', state: 'paused' });
				return;
			}

			case 'resume': {
				if (!this.machine || this.machine.cpu.terminated) return;
				this.paused = false;
				this.running = true;
				this.bridge?.setState(WORKER_STATE_RUNNING);
				this.post({ type: 'state', state: 'running' });
				this.scheduleNextSlice(0);
				return;
			}

			case 'attach-hdb': {
				this.lastHdbBytes = msg.hdbBytes ?? null;
				if (this.machine && this.lastHdbBytes) {
					this.machine.attachDiskImage(0x81, this.lastHdbBytes, false);
				}
				return;
			}

			case 'http-proxy-response': {
				const pending = this.pendingProxyRequests.get(msg.requestId);
				if (!pending) return;
				this.pendingProxyRequests.delete(msg.requestId);
				if (msg.ok) {
					pending.resolve({
						status: msg.status ?? 200,
						statusText: msg.statusText ?? 'OK',
						headers: msg.headers ?? {},
						body: msg.body ?? new Uint8Array(0),
						...(msg.url ? { url: msg.url } : {}),
					});
				} else {
					pending.reject(new Error(msg.error || 'Host HTTP proxy fetch failed'));
				}
				return;
			}

			case 'reset': {
				this.bootSeq++;
				if (!this.lastDiskBytes && !this.lastHdaRemote) {
					this.post({ type: 'error', message: 'Cannot reset vibeDOS worker before boot.' });
					return;
				}
				this.remoteHdaDevice?.clearWrites();
				this.handleBoot({
					type: 'boot',
					diskBytes: this.lastDiskBytes,
					bootDrive: this.lastBootDrive,
					cpuCount: this.lastCpuCount,
					memoryMb: this.lastMemoryMb,
					fdaBytes: this.lastFdaBytes,
					hdaBytes: this.lastHdaBytes,
					hdbBytes: this.lastHdbBytes,
					hdaRemote: this.lastHdaRemote,
					memoryBuffer: this.memoryBuffer,
					controlBuffer: this.controlBuffer,
					fbBuffer: this.fbBuffer,
					cyclesPerSlice: this.cyclesPerSlice,
					wispUrl: this.lastWispUrl,
					nicIrq: this.lastNicIrq,
					cpuidMaxBasicLeaf: this.lastCpuidMaxBasicLeaf,
					splashHold: this.splashHoldKind,
					guestKernelHle: this.lastGuestKernelHle,
					serialMouseEnabled: this.lastSerialMouseEnabled,
				});
				return;
			}

			case 'stop': {
				this.bootSeq++;
				this.clearLoop();
				this.terminateApWorkers();
				if (this.sliceChannel) {
					this.sliceChannel.port1.onmessage = null;
					this.sliceChannel.port1.close();
					this.sliceChannel.port2.close();
					this.sliceChannel = null;
				}
				this.wispNet?.close();
				this.wispNet = null;
				for (const pending of this.pendingProxyRequests.values()) {
					pending.reject(new Error('VM stopped'));
				}
				this.pendingProxyRequests.clear();
				this.running = false;
				this.paused = false;
				this.bridge?.setState(WORKER_STATE_IDLE);
				if (this.legacyRuntime) {
					this.legacyRuntime.handleCommand({ type: 'stop' });
				}
				this.post({ type: 'state', state: 'stopped' });
				return;
			}

			case 'get-regs': {
				this.post({
					type: 'regs',
					requestId: msg.requestId,
					regs: this.readCpuRegs(),
				});
				return;
			}

			case 'vm-disk-info': {
				const hda = this.machine?.bios.getDisk(0x80);
				const fda = hda ? undefined : this.machine?.bios.getDisk(0x00);
				const disk = hda ?? fda;
				if (!disk) {
					this.post({
						type: 'vm-disk-info-result',
						requestId: msg.requestId,
						ok: false,
						error: 'No live disk attached in running VM.',
					});
					return;
				}
				this.post({
					type: 'vm-disk-info-result',
					requestId: msg.requestId,
					ok: true,
					size: disk.sizeBytes,
					sectorSize: IDE_SECTOR_SIZE,
					drive: hda ? 0x80 : 0x00,
					readOnly: disk.readOnly,
				});
				return;
			}

			case 'vm-disk-read': {
				const disk = this.machine?.bios.getDisk(0x80) ?? this.machine?.bios.getDisk(0x00);
				if (!disk) {
					this.post({
						type: 'vm-disk-read-result',
						requestId: msg.requestId,
						ok: false,
						error: 'No live disk attached in running VM.',
					});
					return;
				}
				try {
					const offset = Math.max(0, Math.floor(msg.offset));
					const length = Math.max(0, Math.floor(msg.length));
					if (length === 0 || offset >= disk.sizeBytes) {
						const empty = new Uint8Array(0);
						this.post({ type: 'vm-disk-read-result', requestId: msg.requestId, ok: true, data: empty }, [empty.buffer]);
						return;
					}
					const clampedLen = Math.min(length, disk.sizeBytes - offset);
					const startLba = Math.floor(offset / IDE_SECTOR_SIZE);
					const endLba = Math.floor((offset + clampedLen - 1) / IDE_SECTOR_SIZE);
					const sectorCount = endLba - startLba + 1;
					const raw = disk.blockDevice.readSectors(startLba, sectorCount);
					const relStart = offset - startLba * IDE_SECTOR_SIZE;
					const out =
						relStart === 0 &&
						clampedLen === raw.byteLength &&
						raw.byteOffset === 0 &&
						raw.byteLength === raw.buffer.byteLength &&
						raw.buffer instanceof ArrayBuffer
							? raw
							: raw.slice(relStart, relStart + clampedLen);
					this.post(
						{ type: 'vm-disk-read-result', requestId: msg.requestId, ok: true, data: out },
						[out.buffer]
					);
				} catch (err) {
					this.post({
						type: 'vm-disk-read-result',
						requestId: msg.requestId,
						ok: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
				return;
			}

			case 'vm-disk-write': {
				const disk = this.machine?.bios.getDisk(0x80) ?? this.machine?.bios.getDisk(0x00);
				if (!disk || disk.readOnly || typeof disk.blockDevice.writeSectors !== 'function') {
					this.post({
						type: 'vm-disk-write-result',
						requestId: msg.requestId,
						ok: false,
						error: 'Live VM disk is read-only or unavailable.',
					});
					return;
				}
				try {
					const offset = Math.max(0, Math.floor(msg.offset));
					const data = msg.data;
					if (data.byteLength === 0 || offset >= disk.sizeBytes) {
						this.post({ type: 'vm-disk-write-result', requestId: msg.requestId, ok: true });
						return;
					}
					const clampedLen = Math.min(data.byteLength, disk.sizeBytes - offset);
					const startLba = Math.floor(offset / IDE_SECTOR_SIZE);
					const endLba = Math.floor((offset + clampedLen - 1) / IDE_SECTOR_SIZE);
					const sectorCount = endLba - startLba + 1;
					const buf = disk.blockDevice.readSectors(startLba, sectorCount);
					const relStart = offset - startLba * IDE_SECTOR_SIZE;
					buf.set(data.subarray(0, clampedLen), relStart);
					disk.blockDevice.writeSectors(startLba, buf);
					this.post({ type: 'vm-disk-write-result', requestId: msg.requestId, ok: true });
				} catch (err) {
					this.post({
						type: 'vm-disk-write-result',
						requestId: msg.requestId,
						ok: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
				return;
			}

			case 'save-state': {
				if (!this.machine) {
					this.post({
						type: 'save-state-result',
						requestId: msg.requestId,
						ok: false,
						error: 'vibeDOS machine is not booted.',
					});
					return;
				}
				try {
					const raw = this.machine.saveState();
					const buf =
						raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength
							? (raw.buffer as ArrayBuffer)
							: raw.slice().buffer;
					this.post(
						{
							type: 'save-state-result',
							requestId: msg.requestId,
							ok: true,
							stateBytes: buf,
						},
						[buf]
					);
				} catch (error) {
					this.post({
						type: 'save-state-result',
						requestId: msg.requestId,
						ok: false,
						error: error instanceof Error ? error.message : String(error),
					});
				}
				return;
			}

			case 'restore-state': {
				if (needsVibeHotWarmup(msg.stateBytes)) {
					const seq = this.bootSeq;
					void ensureVibeHotLoaded().then(() => {
						if (this.bootSeq === seq) this.handleRestoreState(msg);
					});
					return;
				}
				this.handleRestoreState(msg);
				return;
			}

			case 'init':
			case 'mountFiles':
			case 'bootDisk':
			case 'runProgram':
			case 'step':
			case 'start': {
				if (!this.legacyRuntime) {
					this.legacyRuntime = new VibeDosWorkerRuntime((ev, transfer) => this.post(ev, transfer));
				}
				this.legacyRuntime.handleCommand(msg);
				return;
			}
		}
	}

	private handleRestoreState(msg: Extract<VibeDosWorkerHostMessage, { type: 'restore-state' }>): void {
		if (!this.machine) {
			this.post({
				type: 'restore-state-result',
				requestId: msg.requestId,
				ok: false,
				error: 'vibeDOS machine is not booted.',
			});
			return;
		}
		const canRespawnAp = this.canSpawnSmpApWorkers(this.machine, this.machine.cpuCount);
		let terminatedApForRestore = false;
		try {
			const rawBytes = decompressVdsSnapshotBytes(msg.stateBytes);
			const meta = inspectVdsSnapshotHeader(rawBytes);
			const vmRamMb = Math.round(this.machine.memory.ram.byteLength / (1024 * 1024));
			const compat = checkSnapshotCompatibility(meta, vmRamMb, this.machine.cpuCount);
			if (!compat.supported || !compat.compatible) {
				throw new Error(compat.reason ?? 'Snapshot is incompatible with current VM settings.');
			}
			this.clearLoop();
			// Quiesce and terminate SMP AP workers before restoreState writes into shared RAM.
			if (this.apWorkers.length > 0) {
				this.terminateApWorkers();
				terminatedApForRestore = true;
			}
			this.machine.setHostDomCursorActive(this.hostDomCursorActive);
			const capturedFrame = this.restoreMachineStateCaptureFrame(
				this.machine,
				rawBytes,
				this.bridge?.isShared ? this.bridge.videoBytes : undefined
			);
			if (this.lastSerialMouseEnabled !== undefined) {
				if (!this.machine.serialMouse.isListening()) {
					this.machine.serialMouse.setMouseAttached(this.lastSerialMouseEnabled);
				}
				if (!this.machine.inPortMouse.isListening()) {
					this.machine.inPortMouse.setMouseAttached(this.lastSerialMouseEnabled);
				}
			}
			this.bootTurboEnded = true;
			this.setSplashHold(null);
			if (canRespawnAp && !this.hasRestoredActiveOrProtectedAp(this.machine)) {
				this.spawnApWorkers(this.machine, this.machine.cpuCount);
			}
			this.lastMouseX = null;
			this.lastMouseY = null;
			this.lastMouseButtons = 0;
			this.lastAuxReportingEpoch = this.machine.memory.getAuxReportingEpoch();
			this.lastSerialInitEpoch = this.machine.serialMouse.getInitEpoch();
			this.lastMouseScreenW = 0;
			this.lastMouseScreenH = 0;
			this.lastCursorShapePollMs = -Infinity;
			this.sandboXpMouseActive = false;
			this.guestMouseSync.reset();
			this.xpCursorState.reset();
			this.ntCursorState.reset();
			this.winnt35CursorState.reset();
			this.lastWinNt35CursorKey = '';
			this.lastCursorShapeKey = '';
			this.win16CursorState.reset();
			this.lastWin16CursorKey = '';
			this.needsCursorEraseNudge = true;
			this.guestWindowSync.reset();
			this.win31DisplayResizer.reset();
			this.win30DisplayResizer.reset();
			this.win30DisplayResizer.onRestore(this.machine);
			this.guestWindowsAtMs = 0;
			this.guestWindowsKey = '';
			this.modernCursorState.reset();
			this.modernCursorState.setHostDomCursorActive(this.hostDomCursorActive);
			this.machine.setHostDomCursorActive(this.hostDomCursorActive);
			this.guestMouseSync.setHostDomCursorActive(this.hostDomCursorActive);
			this.lastGuestMouseActive = false;
			this.lastGuestMouseAbsolute = false;
			this.lastGuestRawCapture = false;
			this.lastGuestHasHardwareCursor = false;
			this.lastGuestSoftwareCursor = false;
			this.lastHwCursorRevision = -1;
			this.resetCursorSprites();
			const restoredScreen = this.machine.getScreenSize();
			if (restoredScreen.width > 0 && restoredScreen.height > 0) {
				const cx = Math.floor(restoredScreen.width / 2);
				const cy = Math.floor(restoredScreen.height / 2);
				this.lastMouseX = cx;
				this.lastMouseY = cy;
			} else {
				this.lastMouseX = null;
				this.lastMouseY = null;
			}
			if (
				this.hostDomCursorActive &&
				restoredScreen.width > 0 &&
				restoredScreen.height > 0
			) {
				const cx = Math.floor(restoredScreen.width / 2);
				const cy = Math.floor(restoredScreen.height / 2);
				const cr0 = this.machine.cpu.mmu.cr0;
				const isModern =
					this.machine.cpu.isLongMode64() ||
					modernCursorSetFromDiskUrl(this.lastHdaRemote?.url) !== null;
				if (isModern && (cr0 & 1) !== 0 && (cr0 & 0x80000000) !== 0) {
					// Complete modern cursor blanking synchronously on tick 0 BEFORE nudging
					// the USB tablet so win32k erases any stale snapshot cursor with a blanked bitmap.
					this.modernCursorState.suppressImmediately(this.machine.memory.ram, { x: cx, y: cy });
				}
				if (this.machine.usbTablet.isActive()) {
					// Nudge Win7/8.1/10/11 USB tablet by 1px after blanking the cursor in RAM so
					// win32k erases any stale software cursor baked into the middle of the snapshot.
					const nx = cx > 0 ? cx - 1 : Math.min(restoredScreen.width - 1, cx + 1);
					this.machine.usbTablet.setAbsolutePosition(nx, cy, restoredScreen.width, restoredScreen.height, 0, 0);
					this.lastMouseX = nx;
					this.lastMouseY = cy;
					this.needsCursorEraseNudge = false;
				}
			}
			this.maybeReportMouseStatus();
			this.lastAotIdleKey = '';
			this.aotIdleWarmups = 0;
			this.consecutiveImmediateSlices = 0;
			this.frameInFlight = false;
			this.pendingFrameFlush = false;
			this.lastFramePublishMs = 0;
			this.lastPublishedWidth = 0;
			this.lastPublishedHeight = 0;
			this.lastPublishedMode = -1;
			if (this.bridge) {
				if (capturedFrame) {
					const now = performance.now();
					const seq = this.bridge.publishFrame(capturedFrame, 0, capturedFrame.height);
					this.lastFramePublishMs = now;
					this.lastPublishedWidth = capturedFrame.width;
					this.lastPublishedHeight = capturedFrame.height;
					this.lastPublishedMode = capturedFrame.mode;
					if (!this.bridge.isShared) {
						this.frameInFlight = true;
						this.pendingFrameFlush = false;
						this.postTransferableFrame(
							seq,
							capturedFrame,
							Boolean(this.machine.cpu.halted),
							Boolean(this.machine.cpu.terminated),
							this.machine.cpu.exitCode
						);
					}
				} else {
					this.maybePublishVideoFrame(
						performance.now(),
						true,
						Boolean(this.machine.cpu.halted),
						Boolean(this.machine.cpu.terminated),
						this.machine.cpu.exitCode
					);
				}
				this.bridge.setState(WORKER_STATE_RUNNING, 0);
			}
			this.running = true;
			this.paused = false;
			if (!this.machine.cpu.terminated) {
				this.scheduleNextSlice(0);
			}
			this.post({
				type: 'restore-state-result',
				requestId: msg.requestId,
				ok: true,
				width: restoredScreen.width,
				height: restoredScreen.height,
			});
		} catch (error) {
			if (terminatedApForRestore && canRespawnAp && !this.hasRestoredActiveOrProtectedAp(this.machine)) {
				this.spawnApWorkers(this.machine, this.machine.cpuCount);
			}
			this.running = true;
			this.paused = false;
			if (!this.machine.cpu.terminated) {
				this.scheduleNextSlice(0);
			}
			this.post({
				type: 'restore-state-result',
				requestId: msg.requestId,
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	// precompiled guest code for the state just restored: the modules compile off this thread
	// while the guest starts, and the JIT takes each block from the store once its module is ready
	private attachVmAot(machine: VibeDosMachine, bytes: ArrayBuffer): void {
		try {
			const store = new VmAotStore(new Uint8Array(bytes));
			const jit = machine.cpu.jit;
			jit.vmAot = store;
			void store.attach(jit.vmAotContext()).then(() => {
				console.info(`vibeDOS: ${store.stats.records} precompiled blocks for ${store.header.state ?? 'this state'} in ${store.stats.modules} modules, compiled in ${store.stats.compileMs.toFixed(0)} ms`);
			});
		} catch (err) {
			console.warn(`vibeDOS: precompiled guest code not used: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private handleBoot(msg: Extract<VibeDosWorkerHostMessage, { type: 'boot' }>): void {
		this.clearLoop();
		this.terminateApWorkers();
		this.wispNet?.close();
		this.wispNet = null;
		this.running = false;
		this.paused = false;
		this.bootTurboEnded = false;
		this.pendingDisplayResize = null;
		this.lastSplashKind = msg.splashHold ?? null;
		this.setSplashHold(msg.splashHold ?? null);

		this.lastDiskBytes = msg.diskBytes ?? null;
		this.lastBootDrive = msg.bootDrive;
		// A snapshot carries the machine it was saved on. Decode its header before building the
		// machine and build that machine, so changing a VM's RAM or core count (or a preset's
		// defaults) never turns an instant resume into a cold boot of many minutes; the new
		// settings take effect on the next cold boot.
		let snapshotRaw: Uint8Array | null = null;
		let snapshotMeta: ReturnType<typeof inspectVdsSnapshotHeader> | null = null;
		if (msg.stateBytes && msg.stateBytes.byteLength >= 4) {
			try {
				snapshotRaw = decompressVdsSnapshotBytes(msg.stateBytes);
				snapshotMeta = inspectVdsSnapshotHeader(snapshotRaw);
				if (!snapshotMeta.valid) snapshotMeta = null;
			} catch (err) {
				console.warn('[vibedos] snapshot pre-decode failed:', err instanceof Error ? err.message : String(err));
				snapshotRaw = null;
				snapshotMeta = null;
			}
		}
		const adoptSnapshotMachine = snapshotMeta !== null && !msg.memoryBuffer;
		const configuredCpuCount = Math.max(1, Math.min(32, Math.floor(msg.cpuCount ?? 2)));
		const cpuCount =
			adoptSnapshotMachine && snapshotMeta!.cpuCount >= 1
				? Math.max(1, Math.min(32, Math.floor(snapshotMeta!.cpuCount)))
				: configuredCpuCount;
		const snapshotMemoryMb =
			adoptSnapshotMachine && snapshotMeta!.ramMb > 0 ? snapshotMeta!.ramMb : undefined;
		if (
			adoptSnapshotMachine &&
			(cpuCount !== configuredCpuCount ||
				(snapshotMemoryMb !== undefined && msg.memoryMb !== undefined && Math.abs(snapshotMemoryMb - msg.memoryMb) > 4))
		) {
			console.info(
				'[vibedos] resuming on the snapshot machine (%d MB, %d CPU); configured %s MB, %d CPU apply on the next cold boot',
				snapshotMemoryMb ?? msg.memoryMb ?? 0,
				cpuCount,
				String(msg.memoryMb ?? '?'),
				configuredCpuCount,
			);
		}
		this.lastCpuCount = cpuCount;
		this.lastMemoryMb = snapshotMemoryMb ?? msg.memoryMb;
		this.lastFdaBytes = msg.fdaBytes ?? null;
		this.lastHdaBytes = msg.hdaBytes ?? null;
		this.lastHdbBytes = msg.hdbBytes ?? null;
		this.lastHdaRemote = msg.hdaRemote ?? null;
		this.lastWispUrl = msg.wispUrl || DEFAULT_WISP_URL;
		// Windows 95's pre-installed ISA NE2000 driver uses I/O 0x300 on IRQ 10.
		const nicIrq =
			msg.nicIrq ??
			(this.lastHdaRemote?.url?.includes('windows95') || this.lastHdaRemote?.url?.includes('win95')
				? 10
				: undefined);
		this.lastNicIrq = nicIrq;
		// Windows NT 3.1, 3.51, and 4.0 ntoskrnl KiSetProcessorType overflows its stack buffer when CPUID(0).EAX > 3.
		const cpuidMaxBasicLeaf =
			msg.cpuidMaxBasicLeaf ??
			(/winnt(?:31|35|4)/.test(this.lastHdaRemote?.url ?? '') ? 3 : undefined);
		this.lastCpuidMaxBasicLeaf = cpuidMaxBasicLeaf;
		const guestKernelHle = msg.guestKernelHle === true;
		this.lastGuestKernelHle = guestKernelHle;
		// Disable COM1 Microsoft Serial Mouse PnP on NT-family and modern OSes that use PS/2,
		// VMMouse, or USB tablet input; otherwise serenum/sermouse triggers "New Hardware Found:
		// Microsoft Serial Mouse" and "Insert Disk" popups on boot (e.g. Windows NT 4.0).
		const serialMouseEnabled =
			msg.serialMouseEnabled ??
			!/winnt(?:31|35|4)|win2k|winxp|xp\.img|win95|windows95|wince|vista|tinyvista|win7|tiny7|win81|tiny81|win10|tiny10|win11|tiny11|reactos/i.test(
				this.lastHdaRemote?.url ?? ''
			);
		this.lastSerialMouseEnabled = serialMouseEnabled;
		this.cyclesPerSlice = Math.max(
			10_000,
			Math.min(32_000_000, msg.cyclesPerSlice ?? DEFAULT_CYCLES_PER_SLICE)
		);

		this.memoryBuffer = msg.memoryBuffer;
		this.controlBuffer = msg.controlBuffer;
		this.fbBuffer = msg.fbBuffer;

		try {
			let ctrlBuf: SharedArrayBuffer | ArrayBuffer;
			let videoBuf: SharedArrayBuffer | ArrayBuffer;

			if (msg.controlBuffer && msg.fbBuffer) {
				ctrlBuf = msg.controlBuffer;
				videoBuf = msg.fbBuffer;
			} else {
				const allocated = createVibeDosBuffers(false);
				ctrlBuf = msg.controlBuffer ?? allocated.controlBuffer;
				videoBuf = msg.fbBuffer ?? allocated.videoBuffer;
			}

			// 64-bit Windows guests (tiny81/11, winxp-x64, explicit x64) use guestKernelHle64 on X64Engine, NOT 32-bit
			// guestKernelHle; tiny7 and tiny10 are 32-bit x86 and keep 32-bit guestKernelHle.
			const is64BitGuest = /tiny(?:81|11)|win(?:81|11)\.vext|win(?:xp|7|81|10|11).*(?:x64|64)|(?:^|[/_-])x64(?:[._-]|$)/i.test(
				this.lastHdaRemote?.url ?? ''
			);
			const isNt52Guest = /winxp[-_ ]?x64|xp[-_ ]?x64|nt52|nt5\.2|2003.*x64/i.test(
				this.lastHdaRemote?.url ?? ''
			);
			const guestKernelHle64Profile = isNt52Guest ? 'nt52' : 'auto';
			const guestKernelHle32 = guestKernelHle && !is64BitGuest;

			// AP workers have no callback table, so 32-bit guest kernel HRT keeps every CPU in this worker,
			// where a trap hit on any CPU dispatches through that CPU's own page tables
			const canUseSmpWorkers =
				cpuCount > 1 &&
				!guestKernelHle32 &&
				typeof SharedArrayBuffer !== 'undefined' &&
				typeof Worker !== 'undefined' &&
				(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== false;

			let machine: VibeDosMachine;
			if (msg.memoryBuffer) {
				// Clear RAM so a warm reset into an existing shared buffer starts clean.
				new Uint8Array(msg.memoryBuffer).fill(0);
				machine = new VibeDosMachine({
					memoryBuffer: msg.memoryBuffer,
					cpuCount,
					nicIrq,
					cpuidMaxBasicLeaf,
					guestKernelHle: guestKernelHle32,
					guestKernelHle64Profile,
					serialMouseEnabled,
				});
			} else {
				// Allocate a worker-private WebAssembly.Memory (shared when SMP AP workers are active)
				// so DosWasmJit runs with inlineMem=true.
				const defaultMb = this.lastHdaBytes || this.lastHdaRemote || this.lastHdbBytes ? 64 : 16;
				const memoryMb = snapshotMemoryMb ?? msg.memoryMb ?? defaultMb;
				machine = new VibeDosMachine({
					memoryMb,
					cpuCount,
					nicIrq,
					cpuidMaxBasicLeaf,
					shared: canUseSmpWorkers,
					guestKernelHle: guestKernelHle32,
					guestKernelHle64Profile,
					serialMouseEnabled,
				});
			}

			if (this.lastFdaBytes) {
				machine.attachDiskImage(0x00, this.lastFdaBytes, false);
			}
			machine.audio.setOnMicDemandChange((active) => {
				this.post({ type: 'mic-demand', active });
			});
			machine.onHostLaunchApp = (appId) => {
				this.post({ type: 'host-launch-app', appId });
			};
			this.lastMicStepMs = 0;
			this.lastAudioStepMs = 0;
			if (this.lastHdbBytes && msg.bootDrive !== 0xE0) {
				machine.attachDiskImage(0x81, this.lastHdbBytes, false);
			}
			if (this.lastHdaBytes) {
				this.remoteHdaDevice = null;
				machine.attachDiskImage(0x80, this.lastHdaBytes, false);
			} else if (this.lastHdaRemote) {
				if (
					!this.remoteHdaDevice ||
					this.remoteHdaDevice.url !== this.lastHdaRemote.url ||
					this.remoteHdaDevice.sizeBytes !== this.lastHdaRemote.totalSize
				) {
					this.remoteHdaDevice = new ChunkedRemoteIdeBlockDevice(
						this.lastHdaRemote,
						(chunkIndex, prefetch) => {
							this.post({ type: 'disk-read-chunk', chunkIndex, prefetch });
						}
					);
				} else {
					this.remoteHdaDevice.clearWrites();
				}
				machine.attachHda(this.remoteHdaDevice, false);
			} else {
				this.remoteHdaDevice = null;
			}

			const bootSource: Uint8Array | IdeBlockDevice | null =
				msg.bootDrive === 0xE0
					? this.lastHdbBytes
					: msg.bootDrive === 0x80 && this.remoteHdaDevice
						? this.remoteHdaDevice
						: this.lastDiskBytes ?? (msg.bootDrive === 0x00 ? this.lastFdaBytes : this.lastHdaBytes);
			if (!bootSource) {
				this.post({
					type: 'error',
					message: 'Selected boot disk is missing.',
				});
				return;
			}

			const hasStateBytes = Boolean(msg.stateBytes && msg.stateBytes.byteLength >= 4);
			// Streamed HDD resume restores full machine state without reading MBR/chunk 0 upfront.
			const skipPreRestoreBootDisk =
				hasStateBytes && msg.bootDrive === 0x80 && Boolean(this.remoteHdaDevice);
			const coldBootFromDisk = (allowColdPatch: boolean): boolean => {
				if (msg.bootDrive === 0x80 && allowColdPatch) {
					try {
						machine.applyColdBootDiskPatches();
					} catch {
						// a disk that does not parse boots unpatched
					}
				}
				const ok = machine.bootDiskImage(bootSource, msg.bootDrive);
				if (!ok) {
					this.post({
						type: 'error',
						message:
							msg.bootDrive === 0xE0
								? 'CD-ROM image does not contain a valid El Torito boot record or 0x55AA boot sector.'
								: 'Disk image does not contain a valid 0x55AA boot sector.',
					});
					return false;
				}
				if (allowColdPatch && msg.ntDirectBoot !== false && msg.bootDrive === 0x80) {
					// runs after bootDiskImage set up the BIOS boot and before a snapshot restore or the
					// AOT compile; a disk the loader cannot take keeps that BIOS boot (DOS and 9x disks
					// return at the boot sector check without reading anything else)
					const direct = ntDirectBootFromDisk(machine);
					if (direct.ok) console.info(`vibeDOS: NT ${direct.ntVersion} kernel started by the TypeScript loader in ${direct.ms.toFixed(0)} ms`);
					else if (machine.bootProbe?.loader === 'ntldr' || machine.bootProbe?.loader === 'bootmgr') console.warn(`vibeDOS: NT loader not used, booting through the BIOS: ${direct.reason}`);
				}
				return true;
			};

			if (!skipPreRestoreBootDisk && !coldBootFromDisk(!hasStateBytes)) {
				return;
			}

			const bridge = new SharedControlBridge(ctrlBuf, videoBuf);
			machine.setHostDomCursorActive(this.hostDomCursorActive);

			let capturedInitialFrame: ReturnType<VibeDosMachine['renderFrame']> | null = null;
			if (hasStateBytes) {
				try {
					const rawBytes = snapshotRaw ?? decompressVdsSnapshotBytes(msg.stateBytes!);
					const meta = snapshotMeta ?? inspectVdsSnapshotHeader(rawBytes);
					const machineRamMb = Math.round(machine.memory.ram.byteLength / (1024 * 1024));
					const compat = checkSnapshotCompatibility(meta, machineRamMb, cpuCount);
					if (!compat.supported || !compat.compatible) {
						throw new Error(compat.reason ?? 'Snapshot is incompatible with current VM settings.');
					}
					capturedInitialFrame = this.restoreMachineStateCaptureFrame(
						machine,
						rawBytes,
						bridge.isShared ? bridge.videoBytes : undefined
					);
					machine.serialMouse.setMouseAttached(serialMouseEnabled);
					machine.inPortMouse.setMouseAttached(serialMouseEnabled);
					this.bootTurboEnded = true;
					if (msg.vmAotBytes) this.attachVmAot(machine, msg.vmAotBytes);
					// a restored machine is past boot: its frames go out, and the page's own
					// frame poll lifts a splash it may still show
					this.setSplashHold(null);
				} catch (err) {
					console.warn('[vibedos] snapshot restore failed, falling back to cold boot:', err instanceof Error ? err.message : String(err));
					// Fall back cleanly to the cold-booted machine if snapshot decode, validation, or restore fails.
					if (skipPreRestoreBootDisk && !coldBootFromDisk(true)) {
						return;
					}
					capturedInitialFrame = null;
					machine.cpu.jit.aotCompileReachable(machine.cpu, { maxBlocks: 256, maxTimeMs: 24 });
				}
			} else {
				machine.cpu.jit.aotCompileReachable(machine.cpu, { maxBlocks: 256, maxTimeMs: 24 });
			}

			// Enable non-blocking background WebAssembly.instantiate compilation for live browser/worker
			// execution so hot block compilation never stalls a 10ms slice (v86-style async JIT).
			machine.cpu.jit.asyncCompile = true;
			if (machine.cpu.x64?.jit) machine.cpu.x64.jit.asyncCompile = true;
			for (const ap of machine.apCpus) {
				ap.jit.asyncCompile = true;
				if (ap.x64?.jit) ap.x64.jit.asyncCompile = true;
			}

			// Spawn SMP AP workers after snapshot restore so AP threads never race with RAM restore
			// and restored protected-mode APs continue running inline with their exact register state.
			if (canUseSmpWorkers && machine.memory.isShared && !this.hasRestoredActiveOrProtectedAp(machine)) {
				this.spawnApWorkers(machine, cpuCount);
			}

			this.machine = machine;
			this.flushPendingDisplayResize();
			const hostFetch = (req: ProxyHttpRequest): Promise<ProxyHttpResponse> =>
				new Promise<ProxyHttpResponse>((resolve, reject) => {
					const requestId = this.nextProxyReqId++;
					this.pendingProxyRequests.set(requestId, { resolve, reject });
					this.post({
						type: 'http-proxy-request',
						requestId,
						method: req.method,
						url: req.url,
						headers: req.headers,
						body: req.body,
					});
				});
			this.wispNet = new WispNetworkStack(machine.netNic, {
				wispUrl: this.lastWispUrl,
				httpFetcher: hostFetch,
			});
			// guests without a network stack of their own (NT 4.0) reach the same fetch and relay
			// through their Winsock calls (guestWinsockHle.ts)
			machine.guestKernelHle.winsock.setNetwork({ httpFetcher: hostFetch, wispUrl: this.lastWispUrl });
			machine.netNic.onRxIrq = () => this.wakeNow();
			machine.vmmDev.onIrqRaised = () => this.wakeNow();
			this.netStatsTimer ??= setInterval(() => {
				if (this.paused || !this.running) return;
				const net = this.wispNet?.getStats();
				if (!net) return;
				const key = `${net.framesFromGuest}:${net.framesToGuest}:${net.tcpActive}:${net.udpActive}`;
				if (key === this.lastNetStatsKey) return;
				this.lastNetStatsKey = key;
				this.post({ type: 'net-stats', net });
			}, 1000);
			this.bridge = bridge;
			this.lastMouseSeq = bridge.isShared
				? Atomics.load(bridge.ctrl, 9)
				: bridge.ctrl[9];
			this.lastMouseX = null;
			this.lastMouseY = null;
			this.lastMouseButtons = 0;
			this.lastAuxReportingEpoch = machine.memory.getAuxReportingEpoch();
			this.lastSerialInitEpoch = machine.serialMouse.getInitEpoch();
			this.lastMouseScreenW = 0;
			this.lastMouseScreenH = 0;
			this.lastCursorShapePollMs = -Infinity;
			this.sandboXpMouseActive = false;
			this.guestMouseSync.reset();
			this.xpCursorState.reset();
			this.ntCursorState.reset();
			this.winnt35CursorState.reset();
			this.lastWinNt35CursorKey = '';
			this.lastCursorShapeKey = '';
			this.win16CursorState.reset();
			this.lastWin16CursorKey = '';
			// Initial boot from a saved state (stateBytes) restores a baked software cursor just like
			// restore-state; arm the 1px erase nudge so DISPLAY.DRV / win32k clears it on tick 0.
			this.needsCursorEraseNudge = Boolean(capturedInitialFrame || msg.stateBytes);
			this.guestWindowSync.reset();
			this.win31DisplayResizer.reset();
			this.win30DisplayResizer.reset();
			if (msg.stateBytes) this.win30DisplayResizer.onRestore(machine);
			this.guestWindowsKey = '';
			this.modernCursorState.reset();
			this.modernCursorState.setHostDomCursorActive(this.hostDomCursorActive);
			machine.setHostDomCursorActive(this.hostDomCursorActive);
			this.guestMouseSync.setHostDomCursorActive(this.hostDomCursorActive);
			this.lastGuestMouseActive = false;
			this.lastGuestMouseAbsolute = false;
			this.lastGuestRawCapture = false;
			this.lastGuestHasHardwareCursor = false;
			this.lastGuestSoftwareCursor = false;
			this.lastHwCursorRevision = -1;
			this.resetCursorSprites();
			// Initial boot from a saved state on Win7+ runs suppressImmediately on tick 0 so the
			// guest software cursor is blanked and its host shape is emitted right away.
			if (this.hostDomCursorActive && msg.stateBytes) {
				const restoredScreen = machine.getScreenSize();
				if (restoredScreen.width > 0 && restoredScreen.height > 0) {
					const cx = Math.floor(restoredScreen.width / 2);
					const cy = Math.floor(restoredScreen.height / 2);
					const cr0 = machine.cpu.mmu.cr0;
					const isModern =
						machine.cpu.isLongMode64() ||
						modernCursorSetFromDiskUrl(this.lastHdaRemote?.url) !== null;
					if (isModern && (cr0 & 1) !== 0 && (cr0 & 0x80000000) !== 0) {
						this.modernCursorState.suppressImmediately(machine.memory.ram, { x: cx, y: cy });
						this.reportModernCursorShape(machine);
						if (machine.usbTablet.isActive()) {
							const nx = cx > 0 ? cx - 1 : Math.min(restoredScreen.width - 1, cx + 1);
							machine.usbTablet.setAbsolutePosition(nx, cy, restoredScreen.width, restoredScreen.height, 0, 0);
							this.lastMouseX = nx;
							this.lastMouseY = cy;
							this.needsCursorEraseNudge = false;
						}
					}
				}
			}
			this.instructionCount = 0;
			this.cpuUserMicros = 0;
			this.cpuSysMicros = 0;
			this.frameInFlight = false;
			this.pendingFrameFlush = false;
			this.lastAotIdleKey = '';
			this.aotIdleWarmups = 0;
			this.storeTelemetry();

			const initialFrame =
				capturedInitialFrame ?? machine.getVideoFrame(bridge.isShared ? bridge.videoBytes : undefined);
			const seq = bridge.publishFrame(initialFrame, 0, initialFrame.height);
			this.lastFramePublishMs = performance.now();
			this.lastPublishedWidth = initialFrame.width;
			this.lastPublishedHeight = initialFrame.height;
			this.lastPublishedMode = initialFrame.mode;
			bridge.setState(WORKER_STATE_RUNNING, 0);

			this.running = true;
			this.paused = false;

			this.post({
				type: 'booted',
				isShared: bridge.isShared,
				width: initialFrame.width,
				height: initialFrame.height,
				mode: initialFrame.mode,
			});

			if (!bridge.isShared) {
				this.frameInFlight = true;
				this.postTransferableFrame(seq, initialFrame, false, false, 0);
			}
			// Zero-stall first frame: also push restored cursor/mouse state immediately on tick 0.
			if (this.splashHoldKind === null && capturedInitialFrame) {
				this.maybeReportMouseStatus();
			}

			this.scheduleNextSlice(0);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.post({ type: 'error', message });
		}
	}

	private applyMouseInput(x: number, y: number, buttons: number, forceSync = false): void {
		const machine = this.machine;
		if (!machine) return;
		const tx = Math.round(x);
		const ty = Math.round(y);
		const mask = buttons & 0x07;

		// Backport of SandboXP direct-RAM mouse driver (drivers/mouse.c at 0x02320008, 9-byte ASCII "<x>x<y>\0...").
		const ram = machine.memory.ram;
		if (!this.sandboXpMouseActive && hasSandboXpMouseBuffer(ram)) {
			this.sandboXpMouseActive = true;
		}
		if (this.sandboXpMouseActive) {
			writeSandboXpMouseCoords(ram, tx, ty);
			if (mask !== this.lastMouseButtons) {
				machine.moveMouseDelta(0, 0, mask);
				this.lastMouseButtons = mask;
			}
			this.lastMouseX = tx;
			this.lastMouseY = ty;
			this.maybeReportMouseStatus();
			return;
		}

		// Windows 95's VMMouse driver lands absolute packets 1 or 2 pixels off; with its kernel cursor
		// known, the sync's pre-offset nudge (sent as a VMMouse relative packet) is exact.
		if (machine.vmmouse.isAbsoluteActive() && this.guestMouseSync.isActive()) {
			const synced = mask !== this.lastMouseButtons
				? this.guestMouseSync.apply(machine, tx, ty, this.lastMouseButtons) &&
					this.guestMouseSync.apply(machine, tx, ty, mask)
				: this.guestMouseSync.apply(machine, tx, ty, mask);
			if (synced) {
				this.lastMouseX = tx;
				this.lastMouseY = ty;
				this.lastMouseButtons = mask;
				this.maybeReportMouseStatus();
				return;
			}
		}

		// Hardware absolute pointers (VMMouse backdoor > USB HID Tablet) bypass relative corner-homing.
		if (machine.isAbsoluteMouseActive()) {
			if (
				!forceSync &&
				this.lastMouseX === tx &&
				this.lastMouseY === ty &&
				mask === this.lastMouseButtons
			) {
				return;
			}
			machine.setMouseState(tx, ty, mask);
			this.lastMouseX = tx;
			this.lastMouseY = ty;
			this.lastMouseButtons = mask;
			this.maybeReportMouseStatus();
			return;
		}

		// Direct kernel-RAM 1:1 cursor sync for Windows 1.01, 2.03, 3.0, 3.1, 95, 98, ME, NT 4.0, 2000, XP.
		// Never run full >=1 GiB RAM scans on modern 64-bit / Win7-11 guests while waiting for USB tablet enumeration.
		const screenForSync = machine.getScreenSize();
		const is64 = machine.cpu.isLongMode64();
		const isModernCursorGuest = is64 || modernCursorSetFromDiskUrl(this.lastHdaRemote?.url) !== null;
		const skipLegacySync =
			isModernCursorGuest ||
			(ram.length >= 1024 * 1024 * 1024 &&
				!this.guestMouseSync.isActive() &&
				!this.guestMouseSync.detect(ram, screenForSync.width, screenForSync.height, false, false));
		if (!skipLegacySync) {
			// If a snapshot cursor is still baked on screen when the first host pointer event
			// arrives, blank its RAM shape and nudge 1px from its original position BEFORE
			// guestMouseSync.apply overwrites ptCursor (otherwise DISPLAY.DRV erases at the new
			// coordinate and leaves a phantom arrow stuck at the snapshot center).
			if (this.needsCursorEraseNudge && this.hostDomCursorActive) {
				if (!this.guestMouseSync.isActive()) {
					this.guestMouseSync.detect(ram, screenForSync.width, screenForSync.height, false, true);
				}
				if (this.guestMouseSync.isActive()) {
					this.reportXpCursorShape(machine);
				}
			}
			const synced = mask !== this.lastMouseButtons
				? this.guestMouseSync.apply(machine, tx, ty, this.lastMouseButtons) &&
					this.guestMouseSync.apply(machine, tx, ty, mask)
				: this.guestMouseSync.apply(machine, tx, ty, mask);
			if (synced) {
				this.lastMouseX = tx;
				this.lastMouseY = ty;
				this.lastMouseButtons = mask;
				this.maybeReportMouseStatus();
				return;
			}
		}

		const screen = machine.getScreenSize();
		const auxEpoch = machine.memory.getAuxReportingEpoch();
		const serialEpoch = machine.serialMouse.getInitEpoch();
		const driverReinitialized =
			auxEpoch !== this.lastAuxReportingEpoch ||
			serialEpoch !== this.lastSerialInitEpoch;
		const screenResized =
			this.lastMouseScreenW !== 0 &&
			(screen.width !== this.lastMouseScreenW || screen.height !== this.lastMouseScreenH);

		this.lastAuxReportingEpoch = auxEpoch;
		this.lastSerialInitEpoch = serialEpoch;
		this.lastMouseScreenW = screen.width;
		this.lastMouseScreenH = screen.height;

		const isFirstSync = this.lastMouseX === null || this.lastMouseY === null;
		const notDragging = this.lastMouseButtons === 0;
		const isButtonPress = mask !== 0 && mask !== this.lastMouseButtons;
		if ((isFirstSync || forceSync || driverReinitialized || screenResized) && notDragging) {
			if (isButtonPress) {
				if (isFirstSync) {
					// First input is a click: home cleanly with buttons=0, then deliver button-down edge.
					machine.homeAndSyncMouse(tx, ty, 0);
					machine.setMouseState(tx, ty, mask);
				} else {
					// Never flood the PS/2 or Serial queue with corner-homing packets on a click;
					// move directly and deliver the button-down edge immediately.
					machine.setMouseState(tx, ty, mask);
				}
			} else if (mask === 0) {
				machine.homeAndSyncMouse(tx, ty, 0);
			} else {
				machine.setMouseState(tx, ty, mask);
			}
			this.lastMouseX = tx;
			this.lastMouseY = ty;
			this.lastMouseButtons = mask;
			this.maybeReportMouseStatus();
			return;
		}

		if (
			this.lastMouseX === tx &&
			this.lastMouseY === ty &&
			mask === this.lastMouseButtons
		) {
			return;
		}

		// PS/2 and Serial mouse devices split arbitrary deltas into acceleration-safe
		// micro-packets internally with no step cap, applying button edges on the final packet.
		machine.setMouseState(tx, ty, mask);
		this.lastMouseX = tx;
		this.lastMouseY = ty;
		this.lastMouseButtons = mask;
		this.maybeReportMouseStatus();
	}

	// the wheel goes to whichever pointer device the guest drives: the USB tablet's report
	// byte 5 (positive up), a VMMouse Z word (negative up) without moving the cursor, or the
	// fourth byte of an IntelliMouse PS/2 packet (positive down) once the guest has switched
	// the mouse to that protocol. A guest that probed a plain 3-byte mouse gets nothing.
	private applyMouseWheel(notches: number, buttons: number): void {
		const machine = this.machine;
		if (!machine) return;
		const n = Math.max(-127, Math.min(127, Math.trunc(notches)));
		if (n === 0) return;
		if (machine.usbTablet.isActive()) {
			const screen = machine.getScreenSize();
			const x = this.lastMouseX ?? Math.floor(screen.width / 2);
			const y = this.lastMouseY ?? Math.floor(screen.height / 2);
			machine.usbTablet.setAbsolutePosition(x, y, screen.width, screen.height, buttons, n);
		} else if (machine.vmmouse.isAbsoluteActive()) {
			machine.vmmouse.pushRelativePacket(0, 0, buttons, -n);
		} else if (machine.isWin32kMouseActive()) {
			machine.pushWin32kMouseWheel(n * 120);
		} else if (!machine.memory.pushPs2WheelPacket(-n, buttons)) {
			return;
		}
		machine.cpu.halted = false;
	}

	// The host takes an XP or 2000 guest's cursor shape from win32k (XP draws none into the
	// Bochs framebuffer); a CR3 seen while win32k or user code runs maps its session space
	private reportXpCursorShape(machine: VibeDosMachine): void {
		const target = this.guestMouseSync.getTarget();
		if (target?.kind === 'win16-user') {
			this.reportWin16CursorImage(machine, target.addr);
			return;
		}
		if (target?.kind === 'winnt4-user' || target?.kind === 'winnt-win32k') {
			this.reportNtLogicalCursor(machine, target.kind, target.addr);
			return;
		}
		if (target?.kind !== 'winxp-win32k') return;
		this.xpCursorState.setLayout(XP_CURSOR_LAYOUT);
		// Record CR3 even while halted in ntoskrnl idle loop so session lookups work on tick 0.
		if ((machine.cpu.mmu.cr0 & 0x80000000) !== 0) {
			this.xpCursorState.noteCr3(machine.cpu.mmu.cr3);
		}
		let shape = this.xpCursorState.read(machine.memory.ram, machine.cpu.mmu.cr4, target.addr);
		const trapped = machine.guestKernelHle.isEnabled() && machine.guestKernelHle.win32k.isPointerTrapped();
		// Also blank XP win32k system cursor SURFACE bitmaps (0xbf800000 range) so mouse moves
		// cannot paint a duplicate software cursor even when iCursorLevel is rewritten by win32k.
		this.ntCursorState.setLayout(XP_LOGICAL_CURSOR_LAYOUT);
		if ((machine.cpu.mmu.cr0 & 0x80000000) !== 0) {
			this.ntCursorState.noteCr3(machine.cpu.mmu.cr3);
		}
		const logicalShape = this.ntCursorState.read(machine.memory.ram, machine.cpu.mmu.cr4, target.addr);
		// Prefer gpcurLogCurrent when spcurCurrent was cleared by forceReshape() or missed, so
		// the host never stays stuck on a stale cursor (such as appstarting) after returning idle.
		if ((!shape || shape.name === null) && logicalShape && logicalShape.name !== null) {
			shape = logicalShape;
		} else if (!shape && logicalShape) {
			shape = logicalShape;
		}
		if (this.hostDomCursorActive && !trapped) {
			if (this.ntCursorState.blankSystemCursors(machine.memory.ram, machine.cpu.mmu.cr4) > 0) {
				this.cursorSprites.setSuppressedInRam(true);
				this.maybeNudgeEraseBakedCursor(machine);
			}
		} else {
			this.ntCursorState.restoreSystemCursors(machine.memory.ram, machine.cpu.mmu.cr4);
		}
		// Match rust/crates/vibe-dev/src/mouse.rs: when gasyscur bitmaps are blanked, keep
		// iCursorLevel >= 0 so win32k calls GreSetPointer and flushes any cached pointer shape.
		const ntBlanked = this.ntCursorState.hasBlankedCursors();
		const suppressed = this.xpCursorState.syncCursorLevelSuppression(
			machine.memory.ram,
			machine.cpu.mmu.cr4,
			this.hostDomCursorActive && !trapped && !ntBlanked
		);
		if (ntBlanked || suppressed) {
			this.cursorSprites.setSuppressedInRam(true);
		} else if (!this.hostDomCursorActive || trapped) {
			this.cursorSprites.setSuppressedInRam(false);
		}
		const name = shape?.name ?? null;
		const hidden = shape !== null && shape.level < 0;
		const key = `${name}|${hidden}`;
		if (key === this.lastCursorShapeKey) return;
		this.lastCursorShapeKey = key;
		this.post({ type: 'guest-cursor-shape', name, hidden });
	}

	// NT 4.0 and 2000 paint a software pointer into the framebuffer; while the host draws the
	// cursor their system cursor images are blanked in guest RAM (see NtLogicalCursorState) and
	// put back when the guest has to draw its own again
	private reportNtLogicalCursor(machine: VibeDosMachine, kind: 'winnt4-user' | 'winnt-win32k', cursorAsyncPa: number): void {
		const state = this.ntCursorState;
		state.setLayout(kind === 'winnt4-user' ? NT4_LOGICAL_CURSOR_LAYOUT : WIN2K_LOGICAL_CURSOR_LAYOUT);
		// Record CR3 even while halted in ntoskrnl idle loop (e.g. win2k eip 0x80069b02) so session
		// lookups and system cursor blanking run on tick 0, matching reportXpCursorShape.
		if ((machine.cpu.mmu.cr0 & 0x80000000) !== 0) {
			state.noteCr3(machine.cpu.mmu.cr3);
		}
		const ram = machine.memory.ram;
		const cr4 = machine.cpu.mmu.cr4;
		// a trapped pointer (win32kHle.ts) is never drawn by the guest, and the host needs its real shape
		const trapped = machine.guestKernelHle.isEnabled() && machine.guestKernelHle.win32k.isPointerTrapped();
		const active = this.hostDomCursorActive && !trapped;
		// NT 3.51 shares the winnt4-user gptCursorAsync signature with NT 4.0, so run csrss.exe
		// cursor suppression whenever NtLogicalCursorState has not located a win32k.sys table.
		if (kind === 'winnt4-user' && this.winnt35CursorState.isSuppressed()) {
			this.winnt35CursorState.sync(ram, (machine.cpu.mmu.cr0 & 0x80000000) !== 0 ? machine.cpu.mmu.cr3 : 0, active);
			if (!active) {
				this.lastWinNt35CursorKey = '';
				this.cursorSprites.setCurrentKnown(0);
				this.cursorSprites.setSuppressedInRam(false);
				return;
			}
			this.cursorSprites.setSuppressedInRam(true);
			this.maybeNudgeEraseBakedCursor(machine);
			this.postWinNt35CursorImage();
			return;
		}
		const shape = state.read(ram, cr4, cursorAsyncPa);
		if (kind === 'winnt4-user' && !state.isLocated()) {
			const cpuCr3 = (machine.cpu.mmu.cr0 & 0x80000000) !== 0 ? machine.cpu.mmu.cr3 : 0;
			const blanked = this.winnt35CursorState.sync(ram, cpuCr3, active);
			if (active && blanked > 0 && this.winnt35CursorState.isSuppressed()) {
				this.cursorSprites.setSuppressedInRam(true);
				this.maybeNudgeEraseBakedCursor(machine);
				this.postWinNt35CursorImage();
				return;
			}
		}
		if (active) {
			if (state.isLocated() && state.blankSystemCursors(ram, cr4) > 0) {
				this.cursorSprites.setSuppressedInRam(true);
				this.maybeNudgeEraseBakedCursor(machine);
			}
		} else {
			state.restoreSystemCursors(ram, cr4);
			this.cursorSprites.setSuppressedInRam(false);
		}
		const name = shape?.name ?? null;
		const hidden = shape !== null && shape.level < 0;
		const set = kind === 'winnt4-user' ? 'nt4' : 'win2k';
		const key = `${set}|${name}|${hidden}`;
		if (key === this.lastCursorShapeKey) return;
		this.lastCursorShapeKey = key;
		this.post({ type: 'guest-cursor-shape', name, hidden, set });
	}

	private postWinNt35CursorImage(): void {
		const img = this.winnt35CursorState.activeCursorImage();
		if (!img) return;
		const key = `${img.handle}:${img.width}x${img.height}`;
		if (key === this.lastWinNt35CursorKey) return;
		this.lastWinNt35CursorKey = key;
		this.cursorSprites.setCurrentKnown(
			this.cursorSprites.addKnownSprite(img.width, img.height, img.hotX, img.hotY, img.rgba.slice(), img.inverts),
			true
		);
		this.cursorSprites.setSuppressedInRam(true);
		const rgbaCopy = img.rgba.slice();
		this.post(
			{
				type: 'guest-cursor-image',
				id: img.handle,
				width: img.width,
				height: img.height,
				hotX: img.hotX,
				hotY: img.hotY,
				rgba: rgbaCopy,
			},
			[rgbaCopy.buffer as ArrayBuffer]
		);
	}

	// Nudges the guest pointer by 1px once after RAM cursor blanking so DISPLAY.DRV / win32k
	// erases any stale software cursor baked into the restored snapshot framebuffer.
	// Matches rust/crates/vibe-box/src/engine.rs maybe_nudge_erase_baked_cursor().
	private maybeNudgeEraseBakedCursor(machine: VibeDosMachine): void {
		if (!this.needsCursorEraseNudge || !this.hostDomCursorActive) return;
		if (!machine.svga.isActiveForRender() && machine.vga.isTextMode()) return;
		const screen = machine.getScreenSize();
		if (screen.width <= 0 || screen.height <= 0) return;
		this.needsCursorEraseNudge = false;
		// Prefer a 1px PS/2 aux nudge when the guest has i8042 aux reporting active: on Windows 2000
		// with VGA 4bpp + UHCI tablet active, a USB tablet nudge to (319, 240) can leave the old
		// arrow stranded at (319, 240) before WM_SETCURSOR runs, while a 1px PS/2 nudge erases it
		// cleanly on every move without warping the cursor away from its restored position.
		if (
			machine.memory.isAuxEnabled() &&
			machine.memory.isAuxReporting() &&
			!machine.vmmouse.isAbsoluteActive() &&
			!machine.isWin32kMouseActive()
		) {
			machine.memory.pushPs2MousePacket(1, 0, 0);
			machine.cpu.halted = false;
			return;
		}
		if (machine.isAbsoluteMouseActive()) {
			const cx = Math.floor(screen.width / 2);
			const cy = Math.floor(screen.height / 2);
			const nx = cx > 0 ? cx - 1 : Math.min(screen.width - 1, cx + 1);
			machine.setMouseState(nx, cy, 0);
			return;
		}
		machine.moveMouseDelta(1, 0, 0);
		machine.cpu.halted = false;
	}

	// a new handle/shape is decoded before blanking and posted once; the host keeps the image
	// per handle while Win16GuestCursorState blanks the guest RAM AND/XOR masks so DISPLAY.DRV
	// draws zero cursor pixels into VGA VRAM
	private reportWin16CursorImage(machine: VibeDosMachine, ptCursorPa: number): void {
		const ram = machine.memory.ram;
		if (!this.hostDomCursorActive) {
			this.win16CursorState.restoreWin16Cursors(ram, machine.cpu);
			this.lastWin16CursorKey = '';
			this.cursorSprites.setCurrentKnown(0);
			this.cursorSprites.setSuppressedInRam(false);
			return;
		}
		const hit = this.win16CursorState.read(ram, machine.cpu, ptCursorPa, true);
		const displayPatched = this.win16CursorState.isDisplayPatched();
		if (hit || displayPatched) {
			this.maybeNudgeEraseBakedCursor(machine);
		}
		if (displayPatched && !hit) {
			this.cursorSprites.setSuppressedInRam(true);
		}
		const key = hit ? `${hit.handle}:${hit.shapePa}` : '';
		if (key === this.lastWin16CursorKey) return;
		this.lastWin16CursorKey = key;
		if (!hit) {
			// Hold the last valid cursor shape across transient Win16 handle misses.
			return;
		}
		const img = hit.image;
		this.cursorSprites.setCurrentKnown(
			this.cursorSprites.addKnownSprite(img.width, img.height, img.hotX, img.hotY, img.rgba.slice(), img.inverts),
			true
		);
		this.cursorSprites.setSuppressedInRam(true);
		const rgbaCopy = img.rgba.slice();
		this.post(
			{
				type: 'guest-cursor-image',
				id: img.handle,
				width: img.width,
				height: img.height,
				hotX: img.hotX,
				hotY: img.hotY,
				rgba: rgbaCopy,
			},
			[rgbaCopy.buffer as ArrayBuffer]
		);
	}

	// Windows 7 to 11 drive a USB tablet, so no kernel mouse target exists; the cursor win32k
	// shows is read from gpcurLogCurrent and drawn by the host from cursors-<set>
	private reportModernCursorShape(machine: VibeDosMachine): void {
		const set = modernCursorSetFromDiskUrl(this.lastHdaRemote?.url);
		if (!set) return;
		const pos = this.lastMouseX !== null && this.lastMouseY !== null ? { x: this.lastMouseX, y: this.lastMouseY } : null;
		const shape = this.modernCursorState.read(machine.memory.ram, pos);
		if (this.modernCursorState.isSuppressed()) {
			this.cursorSprites.setSuppressedInRam(true);
		}
		if (!shape) return;
		const name = shape.name;
		const hidden = shape.hidden;
		const key = `${set}|${name}|${hidden}`;
		if (key === this.lastCursorShapeKey) return;
		this.lastCursorShapeKey = key;
		this.post({ type: 'guest-cursor-shape', name, hidden, set });
	}

	private applyMouseDelta(dx: number, dy: number, buttons: number): void {
		const machine = this.machine;
		if (!machine) return;
		const mask = buttons & 0x07;
		const ram = machine.memory.ram;
		if (!this.sandboXpMouseActive && hasSandboXpMouseBuffer(ram)) {
			this.sandboXpMouseActive = true;
		}
		if (this.sandboXpMouseActive) {
			const screen = machine.getScreenSize();
			const baseX = this.lastMouseX ?? Math.floor(screen.width / 2);
			const baseY = this.lastMouseY ?? Math.floor(screen.height / 2);
			const nx = Math.max(0, Math.min(Math.max(0, screen.width - 1), Math.round(baseX + dx)));
			const ny = Math.max(0, Math.min(Math.max(0, screen.height - 1), Math.round(baseY + dy)));
			writeSandboXpMouseCoords(ram, nx, ny);
			if (mask !== this.lastMouseButtons) {
				machine.moveMouseDelta(0, 0, mask);
				this.lastMouseButtons = mask;
			}
			this.lastMouseX = nx;
			this.lastMouseY = ny;
			this.maybeReportMouseStatus();
			return;
		}

		machine.moveMouseDelta(dx, dy, mask);
		this.guestMouseSync.syncButtons(mask);
		this.lastMouseX = machine.bios.mouse.x;
		this.lastMouseY = machine.bios.mouse.y;
		this.lastMouseButtons = mask;
		this.maybeReportMouseStatus();
	}

	// the walk costs 0.1 to 0.6 ms on the shipped desktops; detection after a miss backs off
	// inside GuestWindowSync (1 s up to 8 s), so a guest without a known layout costs little
	private maybeReportGuestWindows(): void {
		const machine = this.machine;
		const watch = this.guestWindowsWatch;
		if (!machine || !watch) return;
		if (this.splashHoldKind !== null) return;
		if (!supportsLegacyWindowScan(this.lastHdaRemote?.url, this.lastSplashKind)) return;
		if (machine.cpu.isLongMode64() || (machine.cpu.mmu.cr0 & 1) === 0) return;
		if (!machine.svga.isActiveForRender() && machine.vga.isTextMode()) return;
		const now = performance.now();
		if (now - this.guestWindowsAtMs < watch.intervalMs) return;
		this.guestWindowsAtMs = now;
		const ram = machine.memory.ram;
		const screen = machine.getScreenSize();
		const root = this.guestWindowSync.detect(ram, screen.width, screen.height);
		const windows = root ? this.guestWindowSync.enumerate(ram, { children: watch.children }) : [];
		if (root && watch.hideCursor) this.guestWindowSync.hideCursor(ram);
		const key = (root ? root.era : '-') + JSON.stringify(windows);
		if (key === this.guestWindowsKey) return;
		this.guestWindowsKey = key;
		this.post({ type: 'guest-windows', era: root ? root.era : null, windows });
	}

	private maybeReportMouseStatus(force = true): void {
		const machine = this.machine;
		if (!machine) return;
		const now = performance.now();
		if (!force && now - this.lastMouseStatusPollMs < MOUSE_STATUS_SLICE_INTERVAL_MS) {
			return;
		}
		this.lastMouseStatusPollMs = now;
		const is64 = machine.cpu.isLongMode64();
		if (!is64 && !this.sandboXpMouseActive && hasSandboXpMouseBuffer(machine.memory.ram)) {
			this.sandboXpMouseActive = true;
		}
		const screen = machine.getScreenSize();
		const isGraphical = machine.svga.isActiveForRender() || !machine.vga.isTextMode();
		const isModernCursorGuest = is64 || modernCursorSetFromDiskUrl(this.lastHdaRemote?.url) !== null;
		const kernelMouseActive = isModernCursorGuest || !isGraphical
			? false
			: this.guestMouseSync.isActive() ||
				this.guestMouseSync.detect(machine.memory.ram, screen.width, screen.height) !== null;
		// Throttle cursor-shape RAM readers so 120 Hz mouse moves cannot trigger 64 MiB/event scans
		// while ModernGuestCursorState is locating or blanking cursor surfaces.
		if (isGraphical && now - this.lastCursorShapePollMs >= MOUSE_STATUS_SLICE_INTERVAL_MS) {
			this.lastCursorShapePollMs = now;
			if (!isModernCursorGuest) this.reportXpCursorShape(machine);
			const cr0 = machine.cpu.mmu.cr0;
			if ((cr0 & 1) !== 0 && (cr0 & 0x80000000) !== 0) {
				this.reportModernCursorShape(machine);
			}
		}
		const active = this.sandboXpMouseActive || kernelMouseActive || machine.isGuestMouseActive();
		const absolute = this.sandboXpMouseActive || kernelMouseActive || machine.isAbsoluteMouseActive();
		const rawCapture = !this.sandboXpMouseActive && !kernelMouseActive && machine.isGuestRawCaptureActive();

		// while win32k's software pointer is trapped (win32kHle.ts) the guest draws no cursor and its
		// shape arrives here instead of from the adapter
		const win32k = machine.guestKernelHle.isEnabled() ? machine.guestKernelHle.win32k : null;
		const hwCursor = win32k !== null && win32k.isPointerTrapped() ? win32k.hardwareCursorBitmap() : machine.svga.getHardwareCursorBitmap();
		const hasHardwareCursor =
			hwCursor.visible &&
			hwCursor.width > 0 &&
			hwCursor.height > 0 &&
			hwCursor.rgba !== null;
		const softwareCursor = isGraphical && active && !hasHardwareCursor;

		if (hwCursor.revision !== this.lastHwCursorRevision) {
			this.lastHwCursorRevision = hwCursor.revision;
			if (hasHardwareCursor && hwCursor.rgba) {
				const copy = new Uint8Array(hwCursor.rgba.length);
				copy.set(hwCursor.rgba);
				this.post(
					{
						type: 'mouse-cursor',
						visible: true,
						width: hwCursor.width,
						height: hwCursor.height,
						hotX: hwCursor.hotX,
						hotY: hwCursor.hotY,
						rgba: copy,
						source: 'hardware',
					},
					[copy.buffer]
				);
			} else if (this.lastGuestHasHardwareCursor) {
				this.post({
					type: 'mouse-cursor',
					visible: false,
					width: 0,
					height: 0,
					hotX: 0,
					hotY: 0,
					rgba: null,
					source: 'hardware',
				});
			}
		}

		if (
			active !== this.lastGuestMouseActive ||
			absolute !== this.lastGuestMouseAbsolute ||
			rawCapture !== this.lastGuestRawCapture ||
			hasHardwareCursor !== this.lastGuestHasHardwareCursor ||
			softwareCursor !== this.lastGuestSoftwareCursor
		) {
			this.lastGuestMouseActive = active;
			this.lastGuestMouseAbsolute = absolute;
			this.lastGuestRawCapture = rawCapture;
			this.lastGuestHasHardwareCursor = hasHardwareCursor;
			this.lastGuestSoftwareCursor = softwareCursor;
			this.post({
				type: 'mouse-status',
				active,
				absolute,
				rawCapture,
				hasHardwareCursor,
				softwareCursor,
			});
		}
	}

	private hasPendingSharedInput(): boolean {
		const bridge = this.bridge;
		if (!bridge) return false;
		const ctrl = bridge.ctrl;
		const isShared = bridge.isShared;
		const keyHead = isShared ? Atomics.load(ctrl, CTRL_KEY_HEAD) : ctrl[CTRL_KEY_HEAD];
		const keyTail = isShared ? Atomics.load(ctrl, CTRL_KEY_TAIL) : ctrl[CTRL_KEY_TAIL];
		if (keyHead !== keyTail) return true;
		return bridge.pollMouse(this.lastMouseSeq) !== null;
	}

	private drainSharedInputs(): void {
		if (!this.machine || !this.bridge) return;
		const bridge = this.bridge;
		const ctrl = bridge.ctrl;
		const isShared = bridge.isShared;

		// Drain the lock-free atomic keyboard ring buffer (supports both hardware scancodes and BIOS keys).
		let head = isShared ? Atomics.load(ctrl, CTRL_KEY_HEAD) : ctrl[CTRL_KEY_HEAD];
		const tail = isShared ? Atomics.load(ctrl, CTRL_KEY_TAIL) : ctrl[CTRL_KEY_TAIL];
		while (head !== tail) {
			const slotIdx = CTRL_KEY_RING_BASE + head;
			const packed = isShared ? Atomics.load(ctrl, slotIdx) : ctrl[slotIdx];
			head = (head + 1) & CTRL_KEY_RING_MASK;
			if (isShared) {
				Atomics.store(ctrl, CTRL_KEY_HEAD, head);
			} else {
				ctrl[CTRL_KEY_HEAD] = head;
			}
			const scancode = (packed >> 8) & 0xff;
			this.bootTurboEnded = true;
			if ((packed & KEY_RING_HARDWARE_FLAG) !== 0) {
				this.machine.injectHardwareScancode(scancode);
			} else {
				const ascii = packed & 0xff;
				this.machine.injectKey(scancode, ascii);
			}
		}

		// Drain atomic mouse state if updated directly via SharedControlBridge.
		const mouse = bridge.pollMouse(this.lastMouseSeq);
		if (mouse) {
			this.lastMouseSeq = mouse.seq;
			this.applyMouseInput(mouse.x, mouse.y, mouse.buttons);
		}
	}

	private storeTelemetry(): void {
		if (!this.bridge) return;
		const ctrl = this.bridge.ctrl;
		const lo = this.instructionCount >>> 0;
		const hi = Math.floor(this.instructionCount / 0x100000000) >>> 0;
		const userUs = this.cpuUserMicros | 0;
		const sysUs = this.cpuSysMicros | 0;
		if (this.bridge.isShared) {
			Atomics.store(ctrl, CTRL_INSN_LO, lo | 0);
			Atomics.store(ctrl, CTRL_INSN_HI, hi | 0);
			Atomics.store(ctrl, CTRL_CPU_USER_MICROS, userUs);
			Atomics.store(ctrl, CTRL_CPU_SYS_MICROS, sysUs);
		} else {
			ctrl[CTRL_INSN_LO] = lo | 0;
			ctrl[CTRL_INSN_HI] = hi | 0;
			ctrl[CTRL_CPU_USER_MICROS] = userUs;
			ctrl[CTRL_CPU_SYS_MICROS] = sysUs;
		}
	}

	private postTransferableFrame(
		seq: number,
		frame: { width: number; height: number; mode: number; rgba: Uint8ClampedArray },
		halted: boolean,
		terminated: boolean,
		exitCode: number
	): void {
		const copy = new Uint8ClampedArray(frame.rgba.length);
		copy.set(frame.rgba);

		if (typeof ImageData !== 'undefined') {
			const imageData = new ImageData(copy, frame.width, frame.height);
			this.post(
				{
					type: 'frame',
					seq,
					width: frame.width,
					height: frame.height,
					mode: frame.mode,
					halted,
					terminated,
					exitCode,
					instructionCount: this.instructionCount,
					userMicros: this.cpuUserMicros,
					sysMicros: this.cpuSysMicros,
					imageData,
				},
				[imageData.data.buffer]
			);
			return;
		}

		this.post(
			{
				type: 'frame',
				seq,
				width: frame.width,
				height: frame.height,
				mode: frame.mode,
				halted,
				terminated,
				exitCode,
				instructionCount: this.instructionCount,
				userMicros: this.cpuUserMicros,
				sysMicros: this.cpuSysMicros,
				rgba: copy,
			},
			[copy.buffer]
		);
	}

	private canSpawnSmpApWorkers(machine: VibeDosMachine, cpuCount: number): boolean {
		return (
			cpuCount > 1 &&
			// AP workers cannot dispatch guest kernel HRT traps (see handleBoot)
			!machine.guestKernelHle.isEnabled() &&
			machine.memory.isShared &&
			typeof SharedArrayBuffer !== 'undefined' &&
			typeof Worker !== 'undefined' &&
			(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated !== false
		);
	}

	private hasRestoredActiveOrProtectedAp(machine: VibeDosMachine): boolean {
		for (let i = 0; i < machine.apCpus.length; i++) {
			const ap = machine.apCpus[i];
			if (!ap.halted || (ap.mmu.cr0 & 1) !== 0) {
				return true;
			}
		}
		return false;
	}

	private restoreMachineStateCaptureFrame(
		machine: VibeDosMachine,
		rawBytes: Uint8Array,
		target?: Uint8ClampedArray | Uint8Array
	): ReturnType<VibeDosMachine['renderFrame']> | null {
		let captured: ReturnType<VibeDosMachine['renderFrame']> | null = null;
		const origRenderFrame = machine.renderFrame.bind(machine);
		machine.renderFrame = (renderTarget?: Uint8ClampedArray | Uint8Array) => {
			const frame = origRenderFrame(renderTarget ?? target);
			captured = frame;
			return frame;
		};
		try {
			machine.restoreState(rawBytes);
		} finally {
			machine.renderFrame = origRenderFrame;
		}
		return captured;
	}

	private spawnApWorkers(machine: VibeDosMachine, cpuCount: number): void {
		if (cpuCount <= 1 || !machine.memory.isShared) return;
		const sharedRam = machine.memory.backingBuffer;
		if (typeof SharedArrayBuffer === 'undefined' || !(sharedRam instanceof SharedArrayBuffer)) {
			return;
		}
		try {
			const hwCores =
				typeof navigator !== 'undefined' && navigator.hardwareConcurrency
					? navigator.hardwareConcurrency
					: 8;
			const maxApWorkers = Math.max(1, Math.min(cpuCount - 1, hwCores));
			const mailboxBuffer = new SharedArrayBuffer((maxApWorkers + 1) * SMP_AP_MAILBOX_INTS * 4);
			const mailbox = new Int32Array(mailboxBuffer);
			const workers: Worker[] = [];
			const fallbackToInlineAps = (reason: string): void => {
				if (!machine.externalApWorkers) return;
				console.warn('[vibedos] AP worker error; falling back to inline SMP execution:', reason);
				this.terminateApWorkers();
				machine.externalApWorkers = false;
				machine.externalApWorkerCount = 0;
				machine.onSmpIpi = null;
			};
			for (let apicId = 1; apicId <= maxApWorkers; apicId++) {
				const w = new Worker(new URL('./vibeDosApWorker.ts', import.meta.url), { type: 'module' });
				w.onerror = (ev) => {
					ev.preventDefault?.();
					fallbackToInlineAps(ev.message || `AP#${apicId} worker error`);
				};
				w.onmessageerror = () => {
					fallbackToInlineAps(`AP#${apicId} message deserialization error`);
				};
				const initMsg: ApWorkerInitMessage = {
					type: 'init-ap',
					apicId,
					cpuCount,
					memoryBuffer: sharedRam,
					mailboxBuffer,
					mailboxOffsetInts: apicId * SMP_AP_MAILBOX_INTS,
				};
				w.postMessage(initMsg);
				workers.push(w);
			}
			this.apWorkers = workers;
			this.smpMailboxBuffer = mailboxBuffer;
			this.smpMailbox = mailbox;
			machine.externalApWorkers = true;
			machine.externalApWorkerCount = workers.length;
			machine.onSmpIpi = (destApicId, deliveryMode, vector, shorthand) => {
				this.dispatchSmpIpi(destApicId, deliveryMode, vector, shorthand);
			};
		} catch {
			// Clean fallback to time-sliced round-robin APs when nested Workers are unavailable.
			this.terminateApWorkers();
			machine.externalApWorkers = false;
			machine.externalApWorkerCount = 0;
			machine.onSmpIpi = null;
		}
	}

	private dispatchSmpIpi(
		destApicId: number,
		deliveryMode: number,
		vector: number,
		shorthand: number,
	): void {
		const mb = this.smpMailbox;
		if (!mb || this.apWorkers.length === 0) return;
		let cmd = 0;
		if (deliveryMode === APIC_DELIVERY_INIT) cmd = AP_CMD_INIT;
		else if (deliveryMode === APIC_DELIVERY_SIPI) cmd = AP_CMD_SIPI;
		else if (deliveryMode === APIC_DELIVERY_FIXED) cmd = AP_CMD_FIXED;
		else return;

		const totalCpus = this.apWorkers.length + 1;
		for (let apicId = 1; apicId < totalCpus; apicId++) {
			const match =
				(shorthand === APIC_SHORTHAND_NONE && apicId === destApicId) ||
				shorthand === APIC_SHORTHAND_ALL_INCL ||
				shorthand === APIC_SHORTHAND_ALL_EXCL;
			if (!match) continue;
			const base = apicId * SMP_AP_MAILBOX_INTS;
			Atomics.store(mb, base + AP_SLOT_VECTOR, vector & 0xFF);
			Atomics.store(mb, base + AP_SLOT_CMD, cmd);
			Atomics.add(mb, base + AP_SLOT_SEQ, 1);
			Atomics.notify(mb, base + AP_SLOT_SEQ, 1);
		}
	}

	private terminateApWorkers(): void {
		const mb = this.smpMailbox;
		if (mb && this.apWorkers.length > 0) {
			for (let i = 0; i < this.apWorkers.length; i++) {
				const apicId = i + 1;
				const base = apicId * SMP_AP_MAILBOX_INTS;
				Atomics.store(mb, base + AP_SLOT_CMD, AP_CMD_STOP);
				Atomics.add(mb, base + AP_SLOT_SEQ, 1);
				Atomics.notify(mb, base + AP_SLOT_SEQ, 1);
			}
		}
		for (const w of this.apWorkers) {
			try {
				w.terminate();
			} catch {
				// Ignore worker teardown errors.
			}
		}
		this.apWorkers = [];
		this.smpMailboxBuffer = null;
		this.smpMailbox = null;
		if (this.machine) {
			this.machine.externalApWorkers = false;
			this.machine.externalApWorkerCount = 0;
			this.machine.onSmpIpi = null;
		}
	}

	private wakeNow(): void {
		if (!this.running || this.paused || !this.machine || !this.bridge || this.inSlice) return;
		if (this.immediateSlicePending) return;
		this.clearLoop();
		// Schedule on MessageChannel (zero timer clamp) so bursts of queued input messages
		// are all drained before the next CPU slice starts.
		this.scheduleNextSlice(0);
	}

	private isBootTurboActive(): boolean {
		const machine = this.machine;
		if (!machine || this.bootTurboEnded) return false;
		// While booting in text mode or low-res VGA splash (before SVGA desktop),
		// run larger CPU slices, skip 60fps text/splash blits, and fast-forward HLT waits
		// because the host renders the 1:1 GPU-composited OS boot splash overlay.
		const inSvga = machine.svga.isActiveForRender();
		if (inSvga) return false;
		const isText = machine.vga.isTextMode();
		if (isText && this.instructionCount < 2_000_000_000) return true;
		return false;
	}

	private resetCursorSprites(): void {
		this.cursorSprites.reset();
		if (this.spriteCursorPosted) {
			this.spriteCursorPosted = false;
			this.postSpriteCursor(null);
		}
	}

	// where the guest kernel keeps its cursor, when this guest exposes it
	private guestCursorPosition(machine: VibeDosMachine): { x: number; y: number } | null {
		if (this.guestMouseSync.isActive()) {
			return this.guestMouseSync.readCursor(machine.memory.ram);
		}
		if (machine.isAbsoluteMouseActive() && this.lastMouseX !== null && this.lastMouseY !== null) {
			return { x: this.lastMouseX, y: this.lastMouseY };
		}
		return null;
	}

	// Framebuffer sprite learning, background restoration, and source: 'sprite' extraction are
	// disabled so stale cached background pixels never corrupt the framebuffer or turn wallpaper
	// chunks into a CSS cursor. Never post visible: false solely because blankedInRam flipped true.
	private sweepGuestCursor(
		_frame: { width: number; height: number; rgba: Uint8ClampedArray },
		dirtyY0: number,
		dirtyY1: number
	): { dirtyY0: number; dirtyY1: number } {
		return { dirtyY0, dirtyY1 };
	}

	private postSpriteCursor(
		sprite: { id: number; width: number; height: number; hotX: number; hotY: number; rgba: Uint8Array } | null
	): void {
		if (sprite) {
			return;
		}
		this.post({ type: 'mouse-cursor', visible: false, width: 0, height: 0, hotX: 0, hotY: 0, rgba: null, source: 'sprite' });
	}

	private flushPendingDisplayResize(): void {
		if (!this.pendingDisplayResize || !this.machine) return;
		// Never inject a VMMDev display change while the Windows boot splash is up or before
		// the guest has reached graphics mode / finished boot turbo.
		if (this.splashHoldKind !== null) return;
		if (!this.bootTurboEnded && !this.machine.svga.isEnabled()) return;
		const { width, height } = this.pendingDisplayResize;
		this.pendingDisplayResize = null;
		this.machine.requestDisplayResize(width, height);
		// Force a full framebuffer publish on the next frame so guest mode-set resizes
		// (including same-dimension fallbacks like 1280x646 -> 800x600) never leave stale
		// or cleared VRAM bands unrefreshed in the GPU worker texture.
		this.lastPublishedWidth = 0;
		this.lastPublishedHeight = 0;
		this.lastPublishedMode = -1;
		if (
			this.win31DisplayResizer.tryResize(this.machine, width, height) ||
			this.win30DisplayResizer.tryResize(this.machine, width, height)
		) {
			this.guestMouseSync.reset();
			const nextScreen = this.machine.getScreenSize();
			this.guestMouseSync.detect(this.machine.memory.ram, nextScreen.width, nextScreen.height, false, false);
			this.lastMouseScreenW = nextScreen.width;
			this.lastMouseScreenH = nextScreen.height;
		}
		this.wakeNow();
	}

	private setSplashHold(kind: WindowsBootSplashKind | null): void {
		if (kind !== null) this.lastSplashKind = kind;
		this.splashHoldKind = kind;
		this.splashHoldSinceMs = 0;
		this.splashLastSampleMs = 0;
		this.splashDesktopSamples = 0;
		if (kind === null) {
			this.flushPendingDisplayResize();
		}
	}

	// classify the guest screen while the splash hides it. The sample renders into the
	// machine's own scratch buffer (no target), so the shared framebuffer, the frame sequence
	// and the GPU worker stay idle; an unchanged screen is not rendered again.
	// returns why the hold ended, or null while it continues
	private sampleSplashHold(machine: VibeDosMachine, now: number): VibeDosSplashReleaseReason | null {
		if (this.splashHoldSinceMs === 0) this.splashHoldSinceMs = now;
		let reason: VibeDosSplashReleaseReason | null = null;
		if (now - this.splashHoldSinceMs >= SPLASH_HOLD_MAX_MS) {
			reason = 'timeout';
		} else if (now - this.splashLastSampleMs >= SPLASH_SAMPLE_INTERVAL_MS) {
			this.splashLastSampleMs = now;
			if (!machine.isVideoDirty()) {
				// still the screen the last sample classified as the desktop: it held steady
				if (this.splashDesktopSamples > 0 && ++this.splashDesktopSamples >= SPLASH_DESKTOP_CONFIRM_SAMPLES) {
					reason = 'desktop';
				}
			} else {
				const rendered = machine.renderDirtyFrame(undefined, true);
				const graphical = machine.svga.isActiveForRender() || !machine.vga.isTextMode();
				const cls = rendered ? classifyBootFrame(rendered.frame, graphical, this.splashHoldKind) : 'blank-or-cursor';
				if (cls === 'bsod-or-error') {
					reason = 'error';
				} else if (cls === 'desktop-or-ui') {
					if (++this.splashDesktopSamples >= SPLASH_DESKTOP_CONFIRM_SAMPLES) reason = 'desktop';
				} else {
					this.splashDesktopSamples = 0;
				}
			}
		}
		if (reason !== null) this.setSplashHold(null);
		return reason;
	}

	private maybePublishVideoFrame(
		now: number,
		force: boolean,
		halted: boolean,
		terminated: boolean,
		exitCode: number
	): void {
		const machine = this.machine;
		const bridge = this.bridge;
		if (!machine || !bridge) return;

		if (this.splashHoldKind !== null && !terminated) {
			const released = this.sampleSplashHold(machine, now);
			if (released === null) return;
			// publish the full frame before the release so the host knows its size and has it
			// on the canvas when the page lifts the splash
			this.maybePublishVideoFrame(now, true, halted, terminated, exitCode);
			this.post({ type: 'splash-release', reason: released });
			return;
		}
		if (this.pendingDisplayResize) {
			this.flushPendingDisplayResize();
		}

		const bootTurbo = this.isBootTurboActive();
		const elapsedSinceFrame = now - this.lastFramePublishMs;
		const isTextMode = !machine.svga.isActiveForRender() && machine.vga.isTextMode();
		const textBlinkDue = !bootTurbo && isTextMode && elapsedSinceFrame >= TEXT_BLINK_INTERVAL_MS;
		const screen = machine.getScreenSize();
		const currentMode = machine.svga.isActiveForRender()
			? 0x100 | (machine.svga.getActiveMode().bpp & 0xff)
			: machine.vga.mode;
		const modeChanged =
			screen.width !== this.lastPublishedWidth ||
			screen.height !== this.lastPublishedHeight ||
			currentMode !== this.lastPublishedMode;

		if (!force && !modeChanged && !textBlinkDue && !machine.isVideoDirty()) {
			return;
		}
		const minFrameInterval = bootTurbo ? BOOT_TURBO_FRAME_INTERVAL_MS : FRAME_PUBLISH_INTERVAL_MS;
		if (!force && !modeChanged && !halted && !terminated && elapsedSinceFrame < minFrameInterval) {
			return;
		}
		if (!bridge.isShared && this.frameInFlight && !terminated) {
			if (now - this.lastFrameSentAtMs < FRAME_ACK_WATCHDOG_MS) {
				this.pendingFrameFlush = true;
				return;
			}
			// Recover cleanly if a frame-ack was lost so non-shared mode never deadlocks at 0 FPS.
			this.frameInFlight = false;
		}

		const forceFull = force || modeChanged || !bridge.isShared;
		const rendered = machine.renderDirtyFrame(
			bridge.isShared ? bridge.videoBytes : undefined,
			forceFull,
			textBlinkDue
		);
		if (!rendered) {
			// Advance the blink timestamp even when nothing changed so textBlinkDue
			// does not re-scan every slice while the cursor is hidden or idle.
			if (textBlinkDue) this.lastFramePublishMs = now;
			return;
		}

		const swept = this.sweepGuestCursor(rendered.frame, rendered.dirtyY0, rendered.dirtyY1);
		const seq = bridge.publishFrame(rendered.frame, swept.dirtyY0, swept.dirtyY1);
		this.lastFramePublishMs = now;
		this.lastPublishedWidth = rendered.frame.width;
		this.lastPublishedHeight = rendered.frame.height;
		this.lastPublishedMode = rendered.frame.mode;

		if (!bridge.isShared) {
			this.frameInFlight = true;
			this.lastFrameSentAtMs = now;
			this.pendingFrameFlush = false;
			this.postTransferableFrame(seq, rendered.frame, halted, terminated, exitCode);
		}
	}

	private runSlice(): void {
		this.loopTimer = null;
		if (!this.running || this.paused || !this.machine || !this.bridge || this.inSlice) return;

		this.inSlice = true;
		const t0 = performance.now();
		const bootTurbo = this.isBootTurboActive();
		const sliceBudgetMs = bootTurbo ? BOOT_TURBO_SLICE_BUDGET_MS : MAX_SLICE_BUDGET_MS;
		let remaining = bootTurbo ? Math.max(this.cyclesPerSlice, 32_000_000) : this.cyclesPerSlice;
		let executed = 0;
		let halted = false;
		let terminated = false;
		let exitCode = 0;

		try {
			while (remaining > 0) {
				this.drainSharedInputs();
				const stepCycles = Math.min(CHUNK_CYCLES, remaining);
				const res = this.machine.stepFrame(stepCycles);
				executed += res.executed;
				remaining -= stepCycles;
				halted = res.halted;
				terminated = res.terminated;
				exitCode = res.exitCode;
				if (terminated || halted) break;
				if (performance.now() - t0 >= sliceBudgetMs) break;
			}

			this.instructionCount += executed;
			const tStep = performance.now();

			if (this.machine.audio.isRecording()) {
				const prevMs = this.lastMicStepMs > 0 ? this.lastMicStepMs : t0;
				const elapsedSec = Math.max(0, Math.min(0.1, (tStep - prevMs) / 1000));
				this.lastMicStepMs = tStep;
				if (elapsedSec > 0) {
					this.machine.audio.stepRecording(elapsedSec);
				}
			} else {
				this.lastMicStepMs = 0;
			}

			const sb16 = this.machine.audio.sb16;
			const sb16Paused = sb16.dma16Active ? sb16.dmaPaused16 : sb16.dmaPaused8;
			if (sb16.dmaActive && !sb16Paused) {
				const prevMs = this.lastAudioStepMs > 0 ? this.lastAudioStepMs : t0;
				const elapsedSec = Math.max(0, Math.min(0.1, (tStep - prevMs) / 1000));
				this.lastAudioStepMs = tStep;
				const frames = Math.min(4410, Math.round(elapsedSec * 44100));
				if (frames > 0) {
					const pcm = this.machine.audio.mixAudioSamples(frames, 44100);
					if (!this.audioMuted) {
						let nonSilent = false;
						for (let i = 0; i < pcm.length; i++) {
							const s = pcm[i];
							if (s !== 0 && Number.isFinite(s)) {
								nonSilent = true;
								break;
							}
						}
						if (nonSilent) {
							const buf = pcm.buffer as ArrayBuffer;
							this.post({ type: 'audio-pcm', pcm: buf, sampleRate: 44100 }, [buf]);
						}
					}
				}
			} else {
				this.lastAudioStepMs = 0;
			}

			this.maybePublishVideoFrame(tStep, false, halted, terminated, exitCode);
			// nothing can point at the VM under the splash, and the status check scans guest RAM
			// for the kernel cursor (guestMouseSync.detect: about 160 ms per failed scan on Windows
			// XP, every 4 s while booting); the first slice after the hold scans at the new size
			if (this.splashHoldKind === null) this.maybeReportMouseStatus(false);
			if (this.guestWindowsWatch) this.maybeReportGuestWindows();
			const tEnd = performance.now();

			this.cpuUserMicros += Math.max(0, Math.round((tStep - t0) * 1000));
			this.cpuSysMicros += Math.max(0, Math.round((tEnd - tStep) * 1000));
			this.storeTelemetry();

			if (terminated) {
				this.running = false;
				this.paused = false;
				this.bridge.setState(WORKER_STATE_EXITED, exitCode);
				this.post({
					type: 'terminated',
					exitCode,
					instructionCount: this.instructionCount,
				});
				return;
			}

			this.bridge.setState(halted ? WORKER_STATE_HALTED : WORKER_STATE_RUNNING);

			if (!halted) {
				// Yield via MessageChannel (zero 4ms timer clamp) while actively executing
				// so incoming input messages are serviced within MAX_SLICE_BUDGET_MS.
				this.scheduleNextSlice(0);
			} else {
				if (this.aotIdleWarmups < 24 && !this.hasPendingSharedInput() && !this.machine.cpu.isLongMode64()) {
					const cpu = this.machine.cpu;
					const idleKey = `${cpu.mmu.cr0 >>> 0}:${cpu.mmu.cr3 >>> 0}:${cpu.eip >>> 0}`;
					if (idleKey !== this.lastAotIdleKey) {
						this.lastAotIdleKey = idleKey;
						this.aotIdleWarmups++;
						cpu.jit.aotCompileReachable(cpu, { maxBlocks: 64, maxTimeMs: 4 });
					}
				}
				const ch0Reload = this.machine.memory.pit.channels[0].reload;
				const haltDelay =
					bootTurbo || this.hasPendingSharedInput()
						? 0
						: ch0Reload > 0 && ch0Reload < 20_000
							? HALT_SLEEP_FAST_MS
							: HALT_SLEEP_IDLE_MS;
				this.scheduleNextSlice(haltDelay);
			}
		} finally {
			this.inSlice = false;
		}
	}

	private scheduleNextSlice(delayMs: number): void {
		if (this.loopTimer !== null || this.immediateSlicePending || !this.running || this.paused) return;
		if (
			delayMs <= 0 &&
			typeof MessageChannel !== 'undefined' &&
			this.consecutiveImmediateSlices < MAX_CONSECUTIVE_IMMEDIATE_SLICES
		) {
			if (!this.sliceChannel) {
				this.sliceChannel = new MessageChannel();
				this.sliceChannel.port1.onmessage = () => {
					if (!this.immediateSlicePending) return;
					this.immediateSlicePending = false;
					this.runSlice();
				};
			}
			this.consecutiveImmediateSlices++;
			this.immediateSlicePending = true;
			this.sliceChannel.port2.postMessage(0);
			return;
		}
		this.consecutiveImmediateSlices = 0;
		this.loopTimer = setTimeout(() => this.runSlice(), Math.max(0, delayMs));
	}

	private clearLoop(): void {
		this.immediateSlicePending = false;
		if (this.loopTimer !== null) {
			clearTimeout(this.loopTimer);
			this.loopTimer = null;
		}
	}

	private readCpuRegs(): VibeDosCpuRegs {
		const cpu = this.machine?.cpu;
		if (!cpu) {
			return {
				ax: 0,
				bx: 0,
				cx: 0,
				dx: 0,
				si: 0,
				di: 0,
				bp: 0,
				sp: 0,
				cs: 0,
				ds: 0,
				es: 0,
				ss: 0,
				ip: 0,
				flags: 0,
				halted: false,
				terminated: false,
				exitCode: 0,
				cycles: 0,
				instructionCount: this.instructionCount,
			};
		}
		return {
			ax: cpu.ax,
			bx: cpu.bx,
			cx: cpu.cx,
			dx: cpu.dx,
			si: cpu.si,
			di: cpu.di,
			bp: cpu.bp,
			sp: cpu.sp,
			cs: cpu.cs,
			ds: cpu.ds,
			es: cpu.es,
			ss: cpu.ss,
			ip: cpu.ip,
			flags: cpu.flags,
			halted: cpu.halted,
			terminated: cpu.terminated,
			exitCode: cpu.exitCode,
			cycles: cpu.cycles,
			instructionCount: this.instructionCount,
		};
	}
}

// Replace worker.ts's default onmessage when running inside a dedicated Web Worker.
if (isWorkerScope) {
	const scope = globalThis as unknown as WorkerScopeLike;
	const dedicated = new VibeDosDedicatedWorker((msg, transfer) => {
		if (transfer && transfer.length > 0) {
			scope.postMessage(msg, transfer);
		} else {
			scope.postMessage(msg);
		}
	});
	scope.onmessage = (ev) => {
		dedicated.handleMessage(ev.data);
	};
}
