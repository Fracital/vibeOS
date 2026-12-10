// vibeDOS 16-bit x86 real-mode emulator bridge for vibeBox.
// Runs VibeDosMachine off the main UI thread in a dedicated Web Worker over SharedArrayBuffer + Atomics,
// with automatic transferable ImageData and in-process main-thread fallbacks.
import { VibeDosMachine } from '../../dos/vibeDos';
import {
	CTRL_KEY_HEAD,
	CTRL_KEY_RING_BASE,
	CTRL_KEY_RING_MASK,
	CTRL_KEY_TAIL,
	SharedControlBridge,
	createVibeDosBuffers,
} from '../../dos/worker';
import {
	CTRL_CPU_SYS_MICROS,
	CTRL_CPU_USER_MICROS,
	CTRL_INSN_HI,
	CTRL_INSN_LO,
	DISK_SYNC_CTRL_BYTES,
	DISK_SYNC_CTRL_INTS,
	DISK_SYNC_CTRL_STATE,
	KEY_RING_HARDWARE_FLAG,
	buildRemoteChunkUrl,
	hasSandboXpMouseBuffer,
	writeSandboXpMouseCoords,
	type VibeDosCpuRegs,
	type VibeDosRemoteDiskConfig,
	type VibeDosWorkerHostMessage,
	type VibeDosWorkerOutMessage,
} from '../../dos/vibeDosWorkerEntry';
import { assetUrl } from '../types';
import { stompFetch } from '../browser';
import { vibeBoxStore } from './model';
import type { VmConfig, VmStorageSlot } from './model';
import { activeVmSessions } from './session';
import type { VmProcessMeta, VmSession, VmSessionCallbacks, VmSessionStats } from './session';
import {
	registerHostProcess,
	unregisterHostProcess,
	type HostProcessTelemetry,
} from '../hostProcessRegistry';

const CYCLES_PER_FRAME = 150_000;
const IN_PROCESS_CHUNK_CYCLES = 25_000;
const IN_PROCESS_BUDGET_MS = 10;

const MODIFIER_CODES = new Set([
	'ShiftLeft',
	'ShiftRight',
	'ControlLeft',
	'ControlRight',
	'AltLeft',
	'AltRight',
]);

// DOM KeyboardEvent.code -> PC AT Set-1 make scancode
const DOM_CODE_TO_SCANCODE: Readonly<Record<string, number>> = {
	Escape: 0x01,
	Digit1: 0x02,
	Digit2: 0x03,
	Digit3: 0x04,
	Digit4: 0x05,
	Digit5: 0x06,
	Digit6: 0x07,
	Digit7: 0x08,
	Digit8: 0x09,
	Digit9: 0x0a,
	Digit0: 0x0b,
	Minus: 0x0c,
	Equal: 0x0d,
	Backspace: 0x0e,
	Tab: 0x0f,
	KeyQ: 0x10,
	KeyW: 0x11,
	KeyE: 0x12,
	KeyR: 0x13,
	KeyT: 0x14,
	KeyY: 0x15,
	KeyU: 0x16,
	KeyI: 0x17,
	KeyO: 0x18,
	KeyP: 0x19,
	BracketLeft: 0x1a,
	BracketRight: 0x1b,
	Enter: 0x1c,
	NumpadEnter: 0x1c,
	ControlLeft: 0x1d,
	ControlRight: 0x1d,
	KeyA: 0x1e,
	KeyS: 0x1f,
	KeyD: 0x20,
	KeyF: 0x21,
	KeyG: 0x22,
	KeyH: 0x23,
	KeyJ: 0x24,
	KeyK: 0x25,
	KeyL: 0x26,
	Semicolon: 0x27,
	Quote: 0x28,
	Backquote: 0x29,
	ShiftLeft: 0x2a,
	Backslash: 0x2b,
	KeyZ: 0x2c,
	KeyX: 0x2d,
	KeyC: 0x2e,
	KeyV: 0x2f,
	KeyB: 0x30,
	KeyN: 0x31,
	KeyM: 0x32,
	Comma: 0x33,
	Period: 0x34,
	Slash: 0x35,
	ShiftRight: 0x36,
	NumpadMultiply: 0x37,
	AltLeft: 0x38,
	AltRight: 0x38,
	Space: 0x39,
	CapsLock: 0x3a,
	F1: 0x3b,
	F2: 0x3c,
	F3: 0x3d,
	F4: 0x3e,
	F5: 0x3f,
	F6: 0x40,
	F7: 0x41,
	F8: 0x42,
	F9: 0x43,
	F10: 0x44,
	NumLock: 0x45,
	ScrollLock: 0x46,
	Home: 0x47,
	ArrowUp: 0x48,
	PageUp: 0x49,
	NumpadSubtract: 0x4a,
	ArrowLeft: 0x4b,
	ArrowRight: 0x4d,
	NumpadAdd: 0x4e,
	End: 0x4f,
	ArrowDown: 0x50,
	PageDown: 0x51,
	Insert: 0x52,
	Delete: 0x53,
	Numpad0: 0x52,
	Numpad1: 0x4f,
	Numpad2: 0x50,
	Numpad3: 0x51,
	Numpad4: 0x4b,
	Numpad5: 0x4c,
	Numpad6: 0x4d,
	Numpad7: 0x47,
	Numpad8: 0x48,
	Numpad9: 0x49,
	NumpadDecimal: 0x53,
	NumpadDivide: 0x35,
	F11: 0x57,
	F12: 0x58,
};

// Map single ASCII character to approximate Set-1 scancode for sendText()
const CHAR_TO_SCANCODE: Readonly<Record<string, number>> = {
	'\r': 0x1c,
	'\n': 0x1c,
	'\b': 0x0e,
	'\t': 0x0f,
	' ': 0x39,
	'1': 0x02,
	'!': 0x02,
	'2': 0x03,
	'@': 0x03,
	'3': 0x04,
	'#': 0x04,
	'4': 0x05,
	$: 0x05,
	'5': 0x06,
	'%': 0x06,
	'6': 0x07,
	'^': 0x07,
	'7': 0x08,
	'&': 0x08,
	'8': 0x09,
	'*': 0x09,
	'9': 0x0a,
	'(': 0x0a,
	'0': 0x0b,
	')': 0x0b,
	'-': 0x0c,
	_: 0x0c,
	'=': 0x0d,
	'+': 0x0d,
	q: 0x10,
	w: 0x11,
	e: 0x12,
	r: 0x13,
	t: 0x14,
	y: 0x15,
	u: 0x16,
	i: 0x17,
	o: 0x18,
	p: 0x19,
	'[': 0x1a,
	'{': 0x1a,
	']': 0x1b,
	'}': 0x1b,
	a: 0x1e,
	s: 0x1f,
	d: 0x20,
	f: 0x21,
	g: 0x22,
	h: 0x23,
	j: 0x24,
	k: 0x25,
	l: 0x26,
	';': 0x27,
	':': 0x27,
	"'": 0x28,
	'"': 0x28,
	'`': 0x29,
	'~': 0x29,
	'\\': 0x2b,
	'|': 0x2b,
	z: 0x2c,
	x: 0x2d,
	c: 0x2e,
	v: 0x2f,
	b: 0x30,
	n: 0x31,
	m: 0x32,
	',': 0x33,
	'<': 0x33,
	'.': 0x34,
	'>': 0x34,
	'/': 0x35,
	'?': 0x35,
};

async function fetchBytesWithProgress(
	url: string,
	label: string,
	useRelay: boolean,
	signal: AbortSignal,
	onProgress?: (label: string, fraction: number) => void
): Promise<Uint8Array> {
	const response = useRelay
		? await stompFetch(url, { headers: { 'Accept-Encoding': 'identity' }, signal })
		: await fetch(url, { signal });
	if (!response.ok) {
		throw new Error(`Failed to fetch ${label}: HTTP ${response.status} ${response.statusText}`.trim());
	}
	const total = Number(response.headers.get('content-length')) || 0;
	if (!response.body) {
		const buf = await response.arrayBuffer();
		onProgress?.(label, 1);
		return new Uint8Array(buf);
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let loaded = 0;
	let lastReport = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value) {
			chunks.push(value);
			loaded += value.byteLength;
			const now = performance.now();
			if (total > 0 && (now - lastReport >= 100 || loaded >= total)) {
				lastReport = now;
				onProgress?.(`Loading ${label}...`, Math.max(0, Math.min(1, loaded / total)));
			}
		}
	}
	const out = new Uint8Array(loaded);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	onProgress?.(`Loaded ${label}`, 1);
	return out;
}

const DEFAULT_REMOTE_CHUNK_SIZE = 262_144;
const REMOTE_MAIN_CACHE_MAX_CHUNKS = 128;

function needsStompRelay(url: string): boolean {
	try {
		const parsed = new URL(url, location.href);
		if (parsed.origin === location.origin) return false;
		// Route cross-origin disk images (including copy.sh and github.io) through Wisp/stompFetch
		// so they work reliably under COEP and behind network filters.
		return true;
	} catch {
		return true;
	}
}

function inferPartfileFormat(slot: VmStorageSlot): 'range' | 'start' {
	if (slot.partfileFormat) return slot.partfileFormat;
	if (slot.url && /pixelsuft\.github\.io\/SandboXP\//i.test(slot.url)) {
		return 'start';
	}
	return 'range';
}

function isStreamedRemoteSlot(slot: VmStorageSlot | undefined): boolean {
	return Boolean(slot && slot.source === 'remote' && slot.url && (slot.useParts || slot.async));
}

class RemoteDiskChunkStream {
	readonly url: string;
	readonly label: string;
	readonly chunkSize: number;
	readonly useParts: boolean;
	readonly partfileFormat: 'range' | 'start';
	readonly useRelay: boolean;
	totalSize: number;

	private readonly cache = new Map<number, Uint8Array>();
	private readonly inFlight = new Map<number, Promise<Uint8Array>>();

	constructor(slot: VmStorageSlot) {
		if (!slot.url) {
			throw new Error(`Remote disk slot "${slot.label}" is missing a URL.`);
		}
		if (slot.url.toLowerCase().endsWith('.zst')) {
			throw new Error(
				`vibeDOS does not yet support zstd-compressed disk images ("${slot.label}"). Use an uncompressed .img or chunked .img directory.`
			);
		}
		this.url = slot.url;
		this.label = slot.label || slot.url;
		this.chunkSize =
			slot.fixedChunkSize && slot.fixedChunkSize >= 512
				? slot.fixedChunkSize
				: DEFAULT_REMOTE_CHUNK_SIZE;
		this.useParts = Boolean(slot.useParts);
		this.partfileFormat = inferPartfileFormat(slot);
		this.useRelay = needsStompRelay(this.url);
		this.totalSize = slot.size && slot.size > 0 ? slot.size : 0;
	}

	get totalChunks(): number {
		return this.totalSize > 0 ? Math.max(1, Math.ceil(this.totalSize / this.chunkSize)) : 1;
	}

	getCached(chunkIndex: number): Uint8Array | undefined {
		const hit = this.cache.get(chunkIndex);
		if (hit) {
			this.cache.delete(chunkIndex);
			this.cache.set(chunkIndex, hit);
		}
		return hit;
	}

	private putCache(chunkIndex: number, data: Uint8Array): void {
		if (this.cache.has(chunkIndex)) {
			this.cache.delete(chunkIndex);
		}
		this.cache.set(chunkIndex, data);
		while (this.cache.size > REMOTE_MAIN_CACHE_MAX_CHUNKS) {
			const oldest = this.cache.keys().next().value;
			if (oldest === undefined || oldest === 0) break;
			this.cache.delete(oldest);
		}
	}

	async fetchChunk(chunkIndex: number, signal?: AbortSignal): Promise<Uint8Array> {
		const cached = this.getCached(chunkIndex);
		if (cached) return cached;

		const existing = this.inFlight.get(chunkIndex);
		if (existing) return existing;

		const task = this.fetchChunkInternal(chunkIndex, signal).finally(() => {
			this.inFlight.delete(chunkIndex);
		});
		this.inFlight.set(chunkIndex, task);
		return task;
	}

	private async fetchChunkInternal(chunkIndex: number, signal?: AbortSignal): Promise<Uint8Array> {
		const headers: Record<string, string> = {};
		let requestUrl = this.url;
		const start = chunkIndex * this.chunkSize;

		if (this.useParts) {
			requestUrl = buildRemoteChunkUrl(this.url, chunkIndex, this.chunkSize, this.partfileFormat);
			if (this.useRelay) {
				headers['Accept-Encoding'] = 'identity';
			}
		} else {
			if (this.useRelay) {
				headers['Accept-Encoding'] = 'identity';
			}
			const end =
				this.totalSize > 0
					? Math.min(this.totalSize - 1, start + this.chunkSize - 1)
					: start + this.chunkSize - 1;
			headers.Range = `bytes=${start}-${end}`;
		}

		const response = this.useRelay
			? await stompFetch(requestUrl, { headers, signal })
			: await fetch(requestUrl, { headers, signal });

		if (!response.ok) {
			throw new Error(
				`Failed to stream chunk ${chunkIndex} of ${this.label}: HTTP ${response.status} ${response.statusText}`.trim()
			);
		}

		if (this.totalSize <= 0) {
			const contentRange = response.headers.get('content-range');
			const rangeMatch = contentRange?.match(/\/(\d+)$/);
			if (rangeMatch) {
				this.totalSize = Number(rangeMatch[1]) || 0;
			} else {
				const cl = Number(response.headers.get('content-length')) || 0;
				if (cl > 0) this.totalSize = cl;
			}
		}

		let raw = new Uint8Array(await response.arrayBuffer());
		if (this.totalSize <= 0) {
			this.totalSize = raw.byteLength;
		}
		// SandboXP and sparse partfile hosts strip trailing zeros from chunks;
		// pad short chunks back to Math.min(chunkSize, totalSize - start).
		if (this.useParts && this.totalSize > start) {
			const expectedLen = Math.min(this.chunkSize, this.totalSize - start);
			if (raw.byteLength < expectedLen) {
				const padded = new Uint8Array(expectedLen);
				padded.set(raw, 0);
				raw = padded;
			}
		}
		this.putCache(chunkIndex, raw);
		return raw;
	}
}

async function loadDiskSlotBytes(
	slot: VmStorageSlot | undefined,
	signal: AbortSignal,
	onProgress?: (label: string, fraction: number) => void
): Promise<Uint8Array | null> {
	if (!slot || slot.source === 'none') return null;

	if (slot.source === 'upload' && slot.uploadId) {
		const entry = vibeBoxStore.uploadedFiles.get(slot.uploadId);
		if (!entry) {
			throw new Error(`Uploaded disk image "${slot.label}" is no longer in memory`);
		}
		return new Uint8Array(entry.buffer.slice(0));
	}

	if (slot.source === 'preset') {
		const imageName = slot.image || slot.label;
		if (!imageName) return null;
		const url = slot.url ? assetUrl(slot.url) : assetUrl(`/scripts/v86/images/${imageName}`);
		return await fetchBytesWithProgress(url, imageName, false, signal, onProgress);
	}

	if (slot.source === 'remote' && slot.url) {
		if (slot.url.toLowerCase().endsWith('.zst')) {
			throw new Error(
				`vibeDOS does not yet support zstd-compressed disk images ("${slot.label}").`
			);
		}
		return await fetchBytesWithProgress(
			slot.url,
			slot.label || slot.url,
			needsStompRelay(slot.url),
			signal,
			onProgress
		);
	}

	return null;
}

export class VibeDosSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;

	private screenContainer: HTMLElement | null = null;
	private callbacks: VmSessionCallbacks = {};
	private machine: VibeDosMachine | null = null;
	private worker: Worker | null = null;
	private sharedBridge: SharedControlBridge | null = null;
	private workerBooted = false;
	private lastFrameSeq = 0;
	private pendingWorkerFrame: {
		width: number;
		height: number;
		imageData?: ImageData;
		rgba?: Uint8ClampedArray;
	} | null = null;
	private regsRequestId = 0;
	private pendingRegsRequests = new Map<number, (regs: VibeDosCpuRegs | null) => void>();
	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private imageData: ImageData | null = null;

	private fdaBytes: Uint8Array | null = null;
	private hdaBytes: Uint8Array | null = null;
	private hdaStream: RemoteDiskChunkStream | null = null;
	private hdaInitialChunks: Array<{ index: number; data: Uint8Array }> = [];
	private diskSyncCtrlBuffer: SharedArrayBuffer | null = null;
	private diskSyncDataBuffer: SharedArrayBuffer | null = null;
	private diskSyncCtrl: Int32Array | null = null;
	private diskSyncData: Uint8Array | null = null;
	private bootDrive = 0x00;

	private rafId = 0;
	private generation = 0;
	private destroyed = false;
	private running = false;
	private paused = false;
	private focused = true;
	private visible = true;
	private keyboardEnabled = true;
	private mouseEnabled = true;
	private audioMuted = false;
	private cableConnected = false;
	private startedAt: number | null = null;
	private instructionCount = 0;
	private diskReads = 0;
	private diskWrites = 0;
	private nativeWidth = 640;
	private nativeHeight = 400;
	private totalDiskBytes = 0;

	private loadAbort: AbortController | null = null;
	private hostPid: number | null = null;
	private cpuUserMicros = 0;
	private cpuSystemMicros = 0;
	private readonly processMeta?: VmProcessMeta;

	private onKeyDownBound: ((e: KeyboardEvent) => void) | null = null;
	private onKeyUpBound: ((e: KeyboardEvent) => void) | null = null;
	private onBlurBound: (() => void) | null = null;
	private onPointerEnterBound: ((e: PointerEvent) => void) | null = null;
	private onPointerMoveBound: ((e: PointerEvent) => void) | null = null;
	private onPointerDownBound: ((e: PointerEvent) => void) | null = null;
	private onPointerUpBound: ((e: PointerEvent) => void) | null = null;
	private onWindowPointerUpBound: ((e: PointerEvent) => void) | null = null;
	private onContextMenuBound: ((e: MouseEvent) => void) | null = null;
	private onPointerLockChangeBound: (() => void) | null = null;
	private heldModifiers = new Set<string>();
	private syntheticModifiers = new Set<string>();
	private mouseSynced = false;
	private guestMouseX = 320;
	private guestMouseY = 200;
	private lastMouseButtons = 0;
	private inProcessMouseX: number | null = null;
	private inProcessMouseY: number | null = null;
	private inProcessMouseButtons = 0;
	private inProcessSandboXpMouse = false;
	private lockedSubX = 0;
	private lockedSubY = 0;

	constructor(config: VmConfig, processMeta?: VmProcessMeta) {
		this.vmId = config.id;
		this.config = config;
		this.processMeta = processMeta;
		this.audioMuted = !config.audioEnabled;
	}

	getHostPid(): number | null {
		return this.hostPid;
	}

	getInstance(): VibeDosMachine | null {
		return this.machine;
	}

	getInstructionCounter(): number {
		if (this.sharedBridge?.isShared) {
			this.syncSharedTelemetry();
		}
		return this.instructionCount;
	}

	async getRegs(): Promise<VibeDosCpuRegs | null> {
		if (this.worker) {
			const requestId = ++this.regsRequestId;
			return await new Promise<VibeDosCpuRegs | null>((resolve) => {
				this.pendingRegsRequests.set(requestId, resolve);
				this.postToWorker({ type: 'get-regs', requestId });
			});
		}
		const cpu = this.machine?.cpu;
		if (!cpu) return null;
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

	isRunning(): boolean {
		return this.running;
	}

	isPaused(): boolean {
		return this.paused;
	}

	isAudioMuted(): boolean {
		return this.audioMuted;
	}

	isCableConnected(): boolean {
		return this.cableConnected;
	}

	isRemote(): boolean {
		return false;
	}

	async start(
		screenContainer: HTMLElement,
		callbacks: VmSessionCallbacks = {},
		_options?: { cold?: boolean }
	): Promise<void> {
		this.callbacks = callbacks;
		this.screenContainer = screenContainer;
		this.destroyed = false;
		this.paused = false;
		const sequence = ++this.generation;

		this.stopLoop();
		this.terminateWorker();
		this.machine = null;
		this.teardownCanvas();
		this.loadAbort?.abort();
		const abort = new AbortController();
		this.loadAbort = abort;

		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.registerProcess();
		this.callbacks.onProgress?.(`Loading ${this.config.name} (vibeDOS)...`, 0.05);

		try {
			const hdaIsStreamed = isStreamedRemoteSlot(this.config.storage.hda);
			let hdaStream: RemoteDiskChunkStream | null = null;
			let hdaInitialChunks: Array<{ index: number; data: Uint8Array }> = [];

			const fdaPromise = loadDiskSlotBytes(this.config.storage.fda, abort.signal, (label, frac) => {
				if (sequence === this.generation && !this.destroyed) {
					this.callbacks.onProgress?.(label, frac * 0.85);
				}
			});

			let hdaBytes: Uint8Array | null = null;
			if (hdaIsStreamed && this.config.storage.hda) {
				hdaStream = new RemoteDiskChunkStream(this.config.storage.hda);
				this.callbacks.onProgress?.(`Streaming ${hdaStream.label} (boot sector)...`, 0.2);
				const chunk0 = await hdaStream.fetchChunk(0, abort.signal);
				hdaInitialChunks.push({ index: 0, data: chunk0 });
				if (sequence === this.generation && !this.destroyed) {
					this.callbacks.onProgress?.(`Warming ${hdaStream.label} cache...`, 0.55);
				}
				// Warm chunks 1 and 2 in parallel so early BIOS and OS boot reads hit cache immediately.
				const warmIndices = [1, 2].filter((idx) => idx < hdaStream!.totalChunks);
				const warmResults = await Promise.allSettled(
					warmIndices.map((idx) => hdaStream!.fetchChunk(idx, abort.signal).then((data) => ({ index: idx, data })))
				);
				for (const res of warmResults) {
					if (res.status === 'fulfilled') {
						hdaInitialChunks.push(res.value);
					}
				}
				if (sequence === this.generation && !this.destroyed) {
					this.callbacks.onProgress?.(`Ready to stream ${hdaStream.label}`, 0.85);
				}
			} else {
				hdaBytes = await loadDiskSlotBytes(this.config.storage.hda, abort.signal, (label, frac) => {
					if (sequence === this.generation && !this.destroyed) {
						this.callbacks.onProgress?.(label, frac * 0.85);
					}
				});
			}

			const fdaBytes = await fdaPromise;

			if (this.destroyed || sequence !== this.generation || abort.signal.aborted) {
				return;
			}

			this.fdaBytes = fdaBytes;
			this.hdaBytes = hdaBytes;
			this.hdaStream = hdaStream;
			this.hdaInitialChunks = hdaInitialChunks;
			this.totalDiskBytes =
				(fdaBytes?.byteLength ?? 0) +
				(hdaBytes?.byteLength ?? 0) +
				(hdaStream?.totalSize ?? 0);

			const hasHda = Boolean(hdaBytes || hdaStream);
			let bootDrive: number | null = null;
			for (const slotKind of this.config.bootOrder) {
				if (slotKind === 'fda' && fdaBytes) {
					bootDrive = 0x00;
					break;
				}
				if (slotKind === 'hda' && hasHda) {
					bootDrive = 0x80;
					break;
				}
			}
			if (bootDrive === null) {
				if (fdaBytes) bootDrive = 0x00;
				else if (hasHda) bootDrive = 0x80;
			}
			if (bootDrive === null) {
				throw new Error(
					'vibeDOS requires a bootable floppy (fda) or hard disk (hda) image. Attach an image or remote URL in Settings -> Storage.'
				);
			}
			this.bootDrive = bootDrive;

			this.mountCanvas(screenContainer);
			this.bootBackend(sequence);

			this.startedAt = Date.now();
			this.running = true;
			this.paused = false;
			vibeBoxStore.setState(this.vmId, 'running');
			this.callbacks.onProgress?.(`Booting ${this.config.name}...`, 1);
			this.callbacks.onReady?.();

			this.startLoop(sequence);

			window.setTimeout(() => {
				if (sequence === this.generation && !this.destroyed && this.canvas) {
					this.capturePreview();
				}
			}, 1200);
		} catch (error) {
			if (sequence === this.generation && !this.destroyed) {
				this.running = false;
				vibeBoxStore.setState(this.vmId, 'aborted');
				if (activeVmSessions.get(this.vmId) === this) {
					activeVmSessions.delete(this.vmId);
				}
				this.unregisterProcess();
				const msg = error instanceof Error ? error.message : String(error);
				this.callbacks.onError?.(msg);
			}
		}
	}

	private hasBackend(): boolean {
		return this.worker !== null || this.machine !== null;
	}

	private postToWorker(msg: VibeDosWorkerHostMessage): void {
		if (!this.worker) return;
		this.worker.postMessage(msg);
	}

	private terminateWorker(): void {
		for (const resolve of this.pendingRegsRequests.values()) {
			resolve(null);
		}
		this.pendingRegsRequests.clear();

		if (this.diskSyncCtrl) {
			Atomics.store(this.diskSyncCtrl, DISK_SYNC_CTRL_STATE, -1);
			Atomics.notify(this.diskSyncCtrl, DISK_SYNC_CTRL_STATE, 1);
		}
		this.diskSyncCtrl = null;
		this.diskSyncData = null;
		this.diskSyncCtrlBuffer = null;
		this.diskSyncDataBuffer = null;

		if (this.worker) {
			try {
				this.worker.postMessage({ type: 'stop' } satisfies VibeDosWorkerHostMessage);
			} catch {
				// Ignore postMessage errors during worker teardown.
			}
			this.worker.terminate();
			this.worker = null;
		}
		this.sharedBridge = null;
		this.workerBooted = false;
		this.lastFrameSeq = 0;
		this.pendingWorkerFrame = null;
	}

	private bootBackend(sequence: number): void {
		this.terminateWorker();
		this.machine = null;
		this.resetMouseSync();

		const bootBytes =
			this.bootDrive === 0x00
				? this.fdaBytes
				: this.hdaBytes ?? this.hdaInitialChunks[0]?.data ?? null;
		if (!bootBytes) {
			throw new Error('Selected boot disk is missing.');
		}
		if (bootBytes.length < 512 || bootBytes[510] !== 0x55 || bootBytes[511] !== 0xaa) {
			throw new Error('Disk image does not contain a valid 0x55AA boot sector.');
		}

		if (typeof Worker !== 'undefined') {
			try {
				this.bootWorker(this.hdaStream && this.bootDrive === 0x80 ? null : bootBytes, sequence);
				return;
			} catch (err) {
				this.terminateWorker();
				if (this.hdaStream) {
					throw err;
				}
			}
		}

		if (this.hdaStream) {
			throw new Error('Streamed remote disk images in vibeDOS require Web Worker support.');
		}

		this.bootMachineInProcess();
	}

	private bootWorker(bootBytes: Uint8Array | null, sequence: number): void {
		// Keep new URL(...) inline inside new Worker(...) so Vite bundles vibeDosWorkerEntry.ts as JS.
		const worker = new Worker(new URL('../../dos/vibeDosWorkerEntry.ts', import.meta.url), {
			type: 'module',
		});

		const useShared = typeof SharedArrayBuffer !== 'undefined';
		const memoryMb = Math.max(
			16,
			Math.min(256, this.config.memoryMb || (this.hdaBytes || this.hdaStream ? 64 : 16))
		);
		const buffers = useShared ? createVibeDosBuffers(true, memoryMb) : null;
		const sharedBridge =
			buffers && buffers.isShared
				? new SharedControlBridge(buffers.controlBuffer, buffers.videoBuffer)
				: null;

		let hdaRemote: VibeDosRemoteDiskConfig | null = null;
		if (this.hdaStream) {
			if (useShared) {
				this.diskSyncCtrlBuffer = new SharedArrayBuffer(DISK_SYNC_CTRL_INTS * 4);
				this.diskSyncDataBuffer = new SharedArrayBuffer(
					Math.max(this.hdaStream.chunkSize, 1024 * 1024)
				);
				this.diskSyncCtrl = new Int32Array(this.diskSyncCtrlBuffer);
				this.diskSyncData = new Uint8Array(this.diskSyncDataBuffer);
			}
			hdaRemote = {
				url: this.hdaStream.url,
				totalSize: this.hdaStream.totalSize,
				chunkSize: this.hdaStream.chunkSize,
				useParts: this.hdaStream.useParts,
				partfileFormat: this.hdaStream.partfileFormat,
				initialChunks: this.hdaInitialChunks,
				syncCtrlBuffer: this.diskSyncCtrlBuffer ?? undefined,
				syncDataBuffer: this.diskSyncDataBuffer ?? undefined,
			};
		}

		this.worker = worker;
		this.sharedBridge = sharedBridge;
		this.workerBooted = false;
		this.lastFrameSeq = 0;
		this.pendingWorkerFrame = null;
		this.instructionCount = 0;

		if (this.fdaBytes) {
			this.diskReads++;
			this.callbacks.onDiskActivity?.('fd', 'read');
		}
		if (this.hdaBytes || this.hdaStream) {
			this.diskReads++;
			this.callbacks.onDiskActivity?.('hd', 'read');
		}

		worker.onmessage = (event: MessageEvent<VibeDosWorkerOutMessage>): void => {
			if (this.destroyed || sequence !== this.generation || this.worker !== worker) return;
			this.handleWorkerMessage(event.data, sequence);
		};

		worker.onerror = (event: ErrorEvent): void => {
			if (this.destroyed || sequence !== this.generation || this.worker !== worker) return;
			event.preventDefault();
			if (!this.workerBooted && !this.hdaStream) {
				// Worker failed to initialize; fall back to in-process execution transparently.
				this.terminateWorker();
				try {
					this.bootMachineInProcess();
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error);
					this.callbacks.onError?.(msg);
				}
				return;
			}
			this.callbacks.onError?.(event.message || 'vibeDOS worker encountered an error.');
		};

		const bootMsg: VibeDosWorkerHostMessage = {
			type: 'boot',
			diskBytes: bootBytes,
			bootDrive: this.bootDrive,
			fdaBytes: this.fdaBytes,
			hdaBytes: this.hdaBytes,
			hdaRemote,
			memoryBuffer: buffers?.isShared ? buffers.ramBuffer : undefined,
			controlBuffer: buffers?.isShared ? buffers.controlBuffer : undefined,
			fbBuffer: buffers?.isShared ? buffers.videoBuffer : undefined,
		};
		worker.postMessage(bootMsg);
	}

	private async handleWorkerDiskReadChunk(
		chunkIndex: number,
		prefetch: number[],
		sequence: number
	): Promise<void> {
		const stream = this.hdaStream;
		const ctrl = this.diskSyncCtrl;
		const dataView = this.diskSyncData;
		if (!stream || !ctrl || !dataView) return;

		try {
			const signal = this.loadAbort?.signal;
			const bytes = await stream.fetchChunk(chunkIndex, signal);
			if (this.destroyed || sequence !== this.generation || this.diskSyncCtrl !== ctrl) {
				return;
			}
			const copyLen = Math.min(bytes.byteLength, dataView.byteLength);
			dataView.set(bytes.subarray(0, copyLen), 0);
			Atomics.store(ctrl, DISK_SYNC_CTRL_BYTES, copyLen);
			Atomics.store(ctrl, DISK_SYNC_CTRL_STATE, 1);
			Atomics.notify(ctrl, DISK_SYNC_CTRL_STATE, 1);

			this.diskReads++;
			this.callbacks.onDiskActivity?.('hd', 'read');

			// Kick off background prefetches and push resolved chunks to the worker cache.
			for (const nextIdx of prefetch) {
				if (nextIdx < 0 || nextIdx >= stream.totalChunks) continue;
				void stream
					.fetchChunk(nextIdx, signal)
					.then((prefetched) => {
						if (this.destroyed || sequence !== this.generation || !this.worker) return;
						const copy = new Uint8Array(prefetched.byteLength);
						copy.set(prefetched);
						this.worker.postMessage(
							{ type: 'disk-chunk-prefetch', chunkIndex: nextIdx, data: copy } satisfies VibeDosWorkerHostMessage,
							[copy.buffer]
						);
					})
					.catch(() => {
						// Ignore speculative prefetch failures.
					});
			}
		} catch {
			if (this.diskSyncCtrl === ctrl) {
				Atomics.store(ctrl, DISK_SYNC_CTRL_BYTES, 0);
				Atomics.store(ctrl, DISK_SYNC_CTRL_STATE, -1);
				Atomics.notify(ctrl, DISK_SYNC_CTRL_STATE, 1);
			}
		}
	}

	private handleWorkerMessage(msg: VibeDosWorkerOutMessage, sequence: number): void {
		if (!msg || typeof msg !== 'object') return;

		switch (msg.type) {
			case 'booted': {
				this.workerBooted = true;
				if (this.sharedBridge?.isShared) {
					const meta = this.sharedBridge.readFrameMeta();
					if (meta.width > 0 && meta.height > 0) {
						this.blitSharedFrame(meta.width, meta.height);
						this.lastFrameSeq = meta.seq;
					}
				}
				return;
			}

			case 'disk-read-chunk': {
				void this.handleWorkerDiskReadChunk(msg.chunkIndex, msg.prefetch ?? [], sequence);
				return;
			}

			case 'frame': {
				if ('instructionCount' in msg && typeof msg.instructionCount === 'number') {
					this.instructionCount = msg.instructionCount;
					this.cpuUserMicros = msg.userMicros;
					this.cpuSystemMicros = msg.sysMicros;
				}
				if (msg.width > 0 && msg.height > 0 && ('imageData' in msg || msg.rgba)) {
					this.pendingWorkerFrame = {
						width: msg.width,
						height: msg.height,
						imageData: 'imageData' in msg ? msg.imageData : undefined,
						rgba: msg.rgba,
					};
					if (this.running && !this.paused && this.visible) {
						this.blitPendingWorkerFrame();
					}
				}
				return;
			}

			case 'regs': {
				if (msg.requestId !== undefined) {
					const resolve = this.pendingRegsRequests.get(msg.requestId);
					if (resolve) {
						this.pendingRegsRequests.delete(msg.requestId);
						resolve(msg.regs);
					}
				}
				return;
			}

			case 'terminated': {
				this.instructionCount = msg.instructionCount;
				this.running = false;
				this.paused = false;
				vibeBoxStore.setState(this.vmId, 'powered-off');
				this.callbacks.onStopped?.();
				return;
			}

			case 'error': {
				this.callbacks.onError?.(msg.message);
				return;
			}
		}
	}

	private bootMachineInProcess(): void {
		const memoryMb = Math.max(16, Math.min(256, this.config.memoryMb || (this.hdaBytes ? 64 : 16)));
		const machine = new VibeDosMachine({ memoryMb });
		if (this.fdaBytes) {
			machine.attachDiskImage(0x00, this.fdaBytes, false);
			this.diskReads++;
			this.callbacks.onDiskActivity?.('fd', 'read');
		}
		if (this.hdaBytes) {
			machine.attachDiskImage(0x80, this.hdaBytes, false);
			this.diskReads++;
			this.callbacks.onDiskActivity?.('hd', 'read');
		}

		const bootBytes = this.bootDrive === 0x00 ? this.fdaBytes : this.hdaBytes;
		if (!bootBytes) {
			throw new Error('Selected boot disk is missing.');
		}
		const ok = machine.bootDiskImage(bootBytes, this.bootDrive);
		if (!ok) {
			throw new Error('Disk image does not contain a valid 0x55AA boot sector.');
		}

		this.machine = machine;
		this.instructionCount = 0;
		this.blitVideoFrame();
	}

	private pushHardwareScancode(scancode: number, wake = true): void {
		const code = scancode & 0xff;
		if (this.worker) {
			if (this.sharedBridge?.isShared) {
				const ctrl = this.sharedBridge.ctrl;
				const head = Atomics.load(ctrl, CTRL_KEY_HEAD);
				const tail = Atomics.load(ctrl, CTRL_KEY_TAIL);
				const nextTail = (tail + 1) & CTRL_KEY_RING_MASK;
				if (nextTail !== head) {
					Atomics.store(ctrl, CTRL_KEY_RING_BASE + tail, KEY_RING_HARDWARE_FLAG | (code << 8));
					Atomics.store(ctrl, CTRL_KEY_TAIL, nextTail);
					if (wake) this.postToWorker({ type: 'wake' });
					return;
				}
			}
			this.postToWorker({ type: 'key', scancode: code, hardware: true });
			return;
		}
		if (this.machine) {
			this.machine.injectHardwareScancode(code);
			if (wake && this.running && !this.paused && (code & 0x80) === 0) {
				const res = this.machine.stepFrame(4_000);
				this.instructionCount += res.executed;
				if (this.visible) this.blitVideoFrame();
			}
		}
	}

	private pushBiosKey(scancode: number, ascii: number, wake = true): void {
		const code = scancode & 0xff;
		const ch = ascii & 0xff;
		if (this.worker) {
			if (this.sharedBridge?.isShared && this.sharedBridge.pushKey(code, ch)) {
				if (wake) this.postToWorker({ type: 'wake' });
				return;
			}
			this.postToWorker({ type: 'key', scancode: code, ascii: ch, hardware: false });
			return;
		}
		if (this.machine) {
			this.machine.injectKey(code, ch);
			if (wake && this.running && !this.paused) {
				const res = this.machine.stepFrame(4_000);
				this.instructionCount += res.executed;
				if (this.visible) this.blitVideoFrame();
			}
		}
	}

	sendMouse(x: number, y: number, buttons: number): void {
		this.pushMouse(x, y, buttons, true);
	}

	private pushMouse(x: number, y: number, buttons: number, isButtonEdge = false): void {
		const mask = buttons & 0x07;
		this.lastMouseButtons = mask;
		if (this.worker) {
			// Route all mouse events exclusively over ordered postMessage so moves and button edges
			// are never double-delivered or reordered against SharedControlBridge.setMouse().
			this.postToWorker({ type: 'mouse', x, y, buttons: mask });
			return;
		}
		if (this.machine) {
			const ram = this.machine.memory.ram;
			if (!this.inProcessSandboXpMouse && hasSandboXpMouseBuffer(ram)) {
				this.inProcessSandboXpMouse = true;
			}
			if (this.inProcessSandboXpMouse) {
				writeSandboXpMouseCoords(ram, x, y);
				if (mask !== this.inProcessMouseButtons) {
					this.machine.moveMouseDelta(0, 0, mask);
					this.inProcessMouseButtons = mask;
				}
				this.inProcessMouseX = x;
				this.inProcessMouseY = y;
			} else if (this.inProcessMouseX === null || this.inProcessMouseY === null) {
				this.inProcessMouseX = x;
				this.inProcessMouseY = y;
				this.inProcessMouseButtons = mask;
				this.machine.setMouseState(x, y, mask);
			} else {
				const prevBtn = this.inProcessMouseButtons;
				let curX = this.inProcessMouseX;
				let curY = this.inProcessMouseY;
				let steps = 0;
				while ((curX !== x || curY !== y) && steps < 23) {
					const remX = x - curX;
					const remY = y - curY;
					const stepX = remX > 3 ? 3 : remX < -3 ? -3 : remX;
					const stepY = remY > 3 ? 3 : remY < -3 ? -3 : remY;
					curX += stepX;
					curY += stepY;
					steps++;
					const isFinal = curX === x && curY === y;
					this.machine.setMouseState(curX, curY, isFinal ? mask : prevBtn);
				}
				if (curX !== x || curY !== y || (steps === 0 && mask !== prevBtn)) {
					this.machine.setMouseState(x, y, mask);
				}
				this.inProcessMouseX = x;
				this.inProcessMouseY = y;
				this.inProcessMouseButtons = mask;
			}
			if (isButtonEdge && this.running && !this.paused) {
				const res = this.machine.stepFrame(4_000);
				this.instructionCount += res.executed;
				if (this.visible) this.blitVideoFrame();
			}
		}
	}

	private syncSharedTelemetry(): void {
		if (!this.sharedBridge?.isShared) return;
		const ctrl = this.sharedBridge.ctrl;
		const lo = Atomics.load(ctrl, CTRL_INSN_LO) >>> 0;
		const hi = Atomics.load(ctrl, CTRL_INSN_HI) >>> 0;
		this.instructionCount = hi * 0x100000000 + lo;
		this.cpuUserMicros = Atomics.load(ctrl, CTRL_CPU_USER_MICROS) >>> 0;
		this.cpuSystemMicros = Atomics.load(ctrl, CTRL_CPU_SYS_MICROS) >>> 0;
	}

	private resetMouseSync(): void {
		this.mouseSynced = false;
		this.guestMouseX = Math.floor(this.nativeWidth / 2);
		this.guestMouseY = Math.floor(this.nativeHeight / 2);
		this.lastMouseButtons = 0;
		this.inProcessMouseX = null;
		this.inProcessMouseY = null;
		this.inProcessMouseButtons = 0;
		this.inProcessSandboXpMouse = false;
		this.lockedSubX = 0;
		this.lockedSubY = 0;
	}

	private updateCanvasCursor(): void {
		if (!this.canvas) return;
		// Standard 80x25 VGA text mode is 720x400 where DOS prompts have no guest cursor;
		// hide the host cursor in graphical modes so only the 1:1 synced guest cursor is visible.
		const isTextMode = this.nativeWidth === 720 && this.nativeHeight === 400;
		this.canvas.style.cursor = this.mouseEnabled && !isTextMode ? 'none' : 'default';
	}

	private syncGuestCursorTo(targetX: number, targetY: number, buttons: number, isButtonEdge: boolean): void {
		const maxX = Math.max(0, this.nativeWidth - 1);
		const maxY = Math.max(0, this.nativeHeight - 1);
		const tx = Math.max(0, Math.min(maxX, Math.round(targetX)));
		const ty = Math.max(0, Math.min(maxY, Math.round(targetY)));

		if (!this.mouseSynced) {
			this.mouseSynced = true;
			this.guestMouseX = tx;
			this.guestMouseY = ty;
			this.pushMouse(tx, ty, buttons, isButtonEdge);
			return;
		}

		if (!isButtonEdge && tx === this.guestMouseX && ty === this.guestMouseY && (buttons & 0x07) === this.lastMouseButtons) {
			return;
		}

		this.guestMouseX = tx;
		this.guestMouseY = ty;
		this.pushMouse(tx, ty, buttons, isButtonEdge);
	}

	private mountCanvas(container: HTMLElement): void {
		for (const child of Array.from(container.children)) {
			if (child instanceof HTMLElement && !child.classList.contains('vibebox-vibedos-canvas')) {
				if (child.dataset.vibedosHidden !== 'true') {
					child.dataset.vibedosPrevDisplay = child.style.display;
					child.dataset.vibedosHidden = 'true';
					child.style.display = 'none';
				}
			}
		}

		const canvas = document.createElement('canvas');
		canvas.className = 'vibebox-vibedos-canvas';
		canvas.width = this.nativeWidth;
		canvas.height = this.nativeHeight;
		canvas.tabIndex = 0;
		canvas.style.display = 'block';
		canvas.style.background = '#000000';
		canvas.style.imageRendering = 'pixelated';
		canvas.style.outline = 'none';

		const ctx = canvas.getContext('2d', { alpha: false });
		if (!ctx) {
			throw new Error('Failed to acquire 2D canvas context for vibeDOS display');
		}
		ctx.imageSmoothingEnabled = false;

		this.canvas = canvas;
		this.ctx = ctx;
		this.imageData = ctx.createImageData(this.nativeWidth, this.nativeHeight);
		this.updateCanvasCursor();

		this.attachInputListeners(canvas);
		container.appendChild(canvas);
	}

	private teardownCanvas(): void {
		if (this.canvas) {
			this.detachInputListeners(this.canvas);
			if (this.canvas.parentNode) {
				this.canvas.parentNode.removeChild(this.canvas);
			}
			this.canvas = null;
		}
		this.ctx = null;
		this.imageData = null;

		if (this.screenContainer) {
			for (const child of Array.from(this.screenContainer.children)) {
				if (child instanceof HTMLElement && child.dataset.vibedosHidden === 'true') {
					child.style.display = child.dataset.vibedosPrevDisplay ?? '';
					delete child.dataset.vibedosHidden;
					delete child.dataset.vibedosPrevDisplay;
				}
			}
		}
	}

	private attachInputListeners(canvas: HTMLCanvasElement): void {
		const isInputActive = (): boolean => {
			if (!this.running || this.paused || this.destroyed || !this.hasBackend()) return false;
			if (!this.keyboardEnabled) return false;
			const active = document.activeElement;
			if (!active) return this.focused;
			if (active === canvas || this.screenContainer?.contains(active)) return true;
			const tag = active.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
			return this.focused;
		};

		const syncModifierGroup = (
			active: boolean,
			leftCode: string,
			rightCode: string,
			leftScan: number,
			rightScan: number
		): void => {
			const leftHeld = this.heldModifiers.has(leftCode);
			const rightHeld = this.heldModifiers.has(rightCode);
			if (active) {
				if (!leftHeld && !rightHeld) {
					this.heldModifiers.add(leftCode);
					this.syntheticModifiers.add(leftCode);
					this.pushHardwareScancode(leftScan, false);
				}
			} else {
				if (leftHeld) {
					this.heldModifiers.delete(leftCode);
					this.syntheticModifiers.delete(leftCode);
					this.pushHardwareScancode(leftScan | 0x80, false);
				}
				if (rightHeld) {
					this.heldModifiers.delete(rightCode);
					this.syntheticModifiers.delete(rightCode);
					this.pushHardwareScancode(rightScan | 0x80, false);
				}
			}
		};

		const releaseSyntheticModifiers = (event?: KeyboardEvent): void => {
			for (const code of Array.from(this.syntheticModifiers)) {
				const stillDown =
					event &&
					(((code === 'ShiftLeft' || code === 'ShiftRight') && event.shiftKey) ||
						((code === 'ControlLeft' || code === 'ControlRight') && event.ctrlKey) ||
						((code === 'AltLeft' || code === 'AltRight') && event.altKey));
				if (stillDown) continue;
				const scan = DOM_CODE_TO_SCANCODE[code];
				this.syntheticModifiers.delete(code);
				this.heldModifiers.delete(code);
				if (scan !== undefined) this.pushHardwareScancode(scan | 0x80, false);
			}
		};

		const releaseAllModifiers = (): void => {
			for (const code of Array.from(this.heldModifiers)) {
				const scan = DOM_CODE_TO_SCANCODE[code];
				if (scan !== undefined) this.pushHardwareScancode(scan | 0x80, false);
			}
			this.heldModifiers.clear();
			this.syntheticModifiers.clear();
		};

		const onKeyDown = (event: KeyboardEvent): void => {
			if (!isInputActive()) return;
			// Let QEMU / desktop Ctrl+Alt+* and OS Meta shortcuts pass through.
			if (event.metaKey || (event.ctrlKey && event.altKey)) return;
			const scancode = DOM_CODE_TO_SCANCODE[event.code];
			if (scancode === undefined) return;
			event.preventDefault();

			if (MODIFIER_CODES.has(event.code)) {
				if (event.repeat) return;
				this.syntheticModifiers.delete(event.code);
				this.heldModifiers.add(event.code);
				this.pushHardwareScancode(scancode, false);
				return;
			}

			syncModifierGroup(event.shiftKey, 'ShiftLeft', 'ShiftRight', 0x2a, 0x36);
			syncModifierGroup(event.ctrlKey, 'ControlLeft', 'ControlRight', 0x1d, 0x1d);
			syncModifierGroup(event.altKey, 'AltLeft', 'AltRight', 0x38, 0x38);
			this.pushHardwareScancode(scancode, true);
		};

		const onKeyUp = (event: KeyboardEvent): void => {
			if (!isInputActive()) return;
			if (event.metaKey || (event.ctrlKey && event.altKey)) return;
			const scancode = DOM_CODE_TO_SCANCODE[event.code];
			if (scancode === undefined) return;
			event.preventDefault();

			if (MODIFIER_CODES.has(event.code)) {
				this.heldModifiers.delete(event.code);
				this.syntheticModifiers.delete(event.code);
				this.pushHardwareScancode(scancode | 0x80, false);
				return;
			}

			this.pushHardwareScancode(scancode | 0x80, false);
			releaseSyntheticModifiers(event);
		};

		const onBlur = (): void => {
			releaseAllModifiers();
		};

		const pointerButtonBit = (button: number): number =>
			button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0;

		const isPointerLocked = (): boolean => {
			const lockEl = document.pointerLockElement;
			return Boolean(
				lockEl &&
					(lockEl === canvas || this.screenContainer?.contains(lockEl) || lockEl === document.body)
			);
		};

		const forwardMouse = (event: PointerEvent, edge: 'enter' | 'move' | 'down' | 'up' = 'move'): void => {
			if (!this.running || this.paused || this.destroyed || !this.hasBackend() || !this.mouseEnabled) return;
			let buttons = event.buttons & 0x07;
			if (edge === 'down') {
				buttons |= pointerButtonBit(event.button);
			} else if (edge === 'up') {
				buttons &= ~pointerButtonBit(event.button);
			}

			const rect = canvas.getBoundingClientRect();
			if (isPointerLocked()) {
				// During pointer lock, clientX/clientY are frozen; advance tracked guest position via movementX/Y.
				const scaleX = rect.width > 0 ? Math.max(0.5, Math.min(2, this.nativeWidth / rect.width)) : 1;
				const scaleY = rect.height > 0 ? Math.max(0.5, Math.min(2, this.nativeHeight / rect.height)) : 1;
				this.lockedSubX += (event.movementX || 0) * scaleX;
				this.lockedSubY += (event.movementY || 0) * scaleY;
				const stepX = Math.trunc(this.lockedSubX);
				const stepY = Math.trunc(this.lockedSubY);
				this.lockedSubX -= stepX;
				this.lockedSubY -= stepY;
				const nextX = Math.max(0, Math.min(Math.max(0, this.nativeWidth - 1), this.guestMouseX + stepX));
				const nextY = Math.max(0, Math.min(Math.max(0, this.nativeHeight - 1), this.guestMouseY + stepY));
				this.syncGuestCursorTo(nextX, nextY, buttons, edge === 'down' || edge === 'up');
				return;
			}

			if (rect.width <= 0 || rect.height <= 0) return;
			const nx = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
			const ny = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
			const gx = Math.round(nx * Math.max(1, this.nativeWidth - 1));
			const gy = Math.round(ny * Math.max(1, this.nativeHeight - 1));
			this.syncGuestCursorTo(gx, gy, buttons, edge !== 'move');
		};

		const onPointerEnter = (event: PointerEvent): void => {
			forwardMouse(event, 'enter');
		};

		const onPointerMove = (event: PointerEvent): void => {
			forwardMouse(event, 'move');
		};

		const onPointerDown = (event: PointerEvent): void => {
			canvas.focus({ preventScroll: true });
			forwardMouse(event, 'down');
		};

		const onPointerUp = (event: PointerEvent): void => {
			forwardMouse(event, 'up');
		};

		const onWindowPointerUp = (event: PointerEvent): void => {
			if (this.lastMouseButtons === 0) return;
			if (event.target === canvas) return;
			const nextButtons = (event.buttons & 0x07) & ~pointerButtonBit(event.button);
			this.syncGuestCursorTo(this.guestMouseX, this.guestMouseY, nextButtons, true);
		};

		const onContextMenu = (event: MouseEvent): void => {
			event.preventDefault();
		};

		const onPointerLockChange = (): void => {
			this.lockedSubX = 0;
			this.lockedSubY = 0;
		};

		this.onKeyDownBound = onKeyDown;
		this.onKeyUpBound = onKeyUp;
		this.onBlurBound = onBlur;
		this.onPointerEnterBound = onPointerEnter;
		this.onPointerMoveBound = onPointerMove;
		this.onPointerDownBound = onPointerDown;
		this.onPointerUpBound = onPointerUp;
		this.onWindowPointerUpBound = onWindowPointerUp;
		this.onContextMenuBound = onContextMenu;
		this.onPointerLockChangeBound = onPointerLockChange;

		window.addEventListener('keydown', onKeyDown);
		window.addEventListener('keyup', onKeyUp);
		window.addEventListener('blur', onBlur);
		window.addEventListener('pointerup', onWindowPointerUp);
		canvas.addEventListener('pointerenter', onPointerEnter);
		canvas.addEventListener('pointermove', onPointerMove);
		canvas.addEventListener('pointerdown', onPointerDown);
		canvas.addEventListener('pointerup', onPointerUp);
		canvas.addEventListener('contextmenu', onContextMenu);
		document.addEventListener('pointerlockchange', onPointerLockChange);
	}

	private detachInputListeners(canvas: HTMLCanvasElement): void {
		this.heldModifiers.clear();
		this.syntheticModifiers.clear();
		if (this.onKeyDownBound) {
			window.removeEventListener('keydown', this.onKeyDownBound);
			this.onKeyDownBound = null;
		}
		if (this.onKeyUpBound) {
			window.removeEventListener('keyup', this.onKeyUpBound);
			this.onKeyUpBound = null;
		}
		if (this.onBlurBound) {
			window.removeEventListener('blur', this.onBlurBound);
			this.onBlurBound = null;
		}
		if (this.onPointerEnterBound) {
			canvas.removeEventListener('pointerenter', this.onPointerEnterBound);
			this.onPointerEnterBound = null;
		}
		if (this.onPointerMoveBound) {
			canvas.removeEventListener('pointermove', this.onPointerMoveBound);
			this.onPointerMoveBound = null;
		}
		if (this.onPointerDownBound) {
			canvas.removeEventListener('pointerdown', this.onPointerDownBound);
			this.onPointerDownBound = null;
		}
		if (this.onPointerUpBound) {
			canvas.removeEventListener('pointerup', this.onPointerUpBound);
			this.onPointerUpBound = null;
		}
		if (this.onWindowPointerUpBound) {
			window.removeEventListener('pointerup', this.onWindowPointerUpBound);
			this.onWindowPointerUpBound = null;
		}
		if (this.onContextMenuBound) {
			canvas.removeEventListener('contextmenu', this.onContextMenuBound);
			this.onContextMenuBound = null;
		}
		if (this.onPointerLockChangeBound) {
			document.removeEventListener('pointerlockchange', this.onPointerLockChangeBound);
			this.onPointerLockChangeBound = null;
		}
	}

	private ensureCanvasSize(width: number, height: number): boolean {
		if (!this.canvas || !this.ctx || width <= 0 || height <= 0) return false;
		if (
			width !== this.nativeWidth ||
			height !== this.nativeHeight ||
			!this.imageData ||
			this.imageData.width !== width ||
			this.imageData.height !== height
		) {
			const sizeChanged = width !== this.nativeWidth || height !== this.nativeHeight;
			this.nativeWidth = width;
			this.nativeHeight = height;
			this.canvas.width = width;
			this.canvas.height = height;
			this.imageData = this.ctx.createImageData(width, height);
			if (sizeChanged) {
				this.resetMouseSync();
				this.updateCanvasCursor();
			}
			this.callbacks.onScreenSize?.(width, height, true);
		}
		return true;
	}

	private blitSharedFrame(width: number, height: number): void {
		if (!this.sharedBridge || !this.ctx || !this.ensureCanvasSize(width, height) || !this.imageData) return;
		const byteLen = Math.min(width * height * 4, this.imageData.data.length, this.sharedBridge.videoBytes.length);
		this.imageData.data.set(this.sharedBridge.videoBytes.subarray(0, byteLen));
		this.ctx.putImageData(this.imageData, 0, 0);
	}

	private blitPendingWorkerFrame(): void {
		const pending = this.pendingWorkerFrame;
		if (!pending || !this.ctx) return;
		this.pendingWorkerFrame = null;
		if (!this.ensureCanvasSize(pending.width, pending.height)) return;
		if (pending.imageData) {
			this.ctx.putImageData(pending.imageData, 0, 0);
			return;
		}
		if (pending.rgba && this.imageData) {
			const byteLen = Math.min(pending.rgba.length, this.imageData.data.length);
			this.imageData.data.set(pending.rgba.subarray(0, byteLen));
			this.ctx.putImageData(this.imageData, 0, 0);
		}
	}

	private blitVideoFrame(): void {
		if (!this.machine || !this.ctx) return;
		const frame = this.machine.getVideoFrame();
		if (!this.ensureCanvasSize(frame.width, frame.height) || !this.imageData) return;
		this.imageData.data.set(frame.rgba);
		this.ctx.putImageData(this.imageData, 0, 0);
	}

	private startLoop(sequence: number): void {
		this.stopLoop();
		const tick = (): void => {
			if (this.destroyed || sequence !== this.generation) return;

			if (this.worker) {
				if (this.sharedBridge?.isShared) {
					this.syncSharedTelemetry();
					if (this.running && !this.paused && this.visible) {
						const meta = this.sharedBridge.readFrameMeta();
						if (meta.seq !== this.lastFrameSeq && meta.width > 0 && meta.height > 0) {
							this.blitSharedFrame(meta.width, meta.height);
							this.lastFrameSeq = meta.seq;
						}
					}
				} else if (this.running && !this.paused && this.visible && this.pendingWorkerFrame) {
					this.blitPendingWorkerFrame();
				}
				this.rafId = requestAnimationFrame(tick);
				return;
			}

			if (this.running && !this.paused && this.machine) {
				const t0 = performance.now();
				let remaining = CYCLES_PER_FRAME;
				let executed = 0;
				let terminated = false;
				while (remaining > 0) {
					const stepCycles = Math.min(IN_PROCESS_CHUNK_CYCLES, remaining);
					const res = this.machine.stepFrame(stepCycles);
					executed += res.executed;
					remaining -= stepCycles;
					terminated = res.terminated;
					if (terminated || res.halted) break;
					if (performance.now() - t0 >= IN_PROCESS_BUDGET_MS) break;
				}
				this.instructionCount += executed;
				const tStep = performance.now();
				if (this.visible) {
					this.blitVideoFrame();
				}
				const tEnd = performance.now();

				const userUs = Math.max(0, Math.round((tStep - t0) * 1000));
				const sysUs = Math.max(0, Math.round((tEnd - tStep) * 1000));
				this.cpuUserMicros += userUs;
				this.cpuSystemMicros += sysUs;

				if (terminated) {
					this.running = false;
					this.paused = false;
					vibeBoxStore.setState(this.vmId, 'powered-off');
					this.callbacks.onStopped?.();
					return;
				}
			}
			this.rafId = requestAnimationFrame(tick);
		};
		this.rafId = requestAnimationFrame(tick);
	}

	private stopLoop(): void {
		if (this.rafId) {
			cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
	}

	async stop(): Promise<void> {
		this.stopLoop();
		this.terminateWorker();
		this.running = false;
		this.paused = false;
		vibeBoxStore.setState(this.vmId, 'powered-off');
	}

	async pause(): Promise<void> {
		if (!this.hasBackend() || this.paused) return;
		this.paused = true;
		this.running = false;
		if (this.worker) {
			this.postToWorker({ type: 'pause' });
		}
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (!this.hasBackend() || this.destroyed) return;
		this.paused = false;
		this.running = true;
		if (this.worker) {
			this.postToWorker({ type: 'resume' });
		}
		vibeBoxStore.setState(this.vmId, 'running');
	}

	reset(): void {
		if (this.destroyed) return;
		try {
			if (this.worker) {
				this.lastFrameSeq = 0;
				this.pendingWorkerFrame = null;
				this.instructionCount = 0;
				this.paused = false;
				this.running = true;
				this.resetMouseSync();
				this.postToWorker({ type: 'reset' });
				vibeBoxStore.setState(this.vmId, 'running');
				return;
			}
			this.bootBackend(this.generation);
			this.paused = false;
			this.running = true;
			vibeBoxStore.setState(this.vmId, 'running');
			if (!this.rafId) {
				this.startLoop(this.generation);
			}
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.callbacks.onError?.(msg);
		}
	}

	restart(): void {
		this.reset();
	}

	acpiShutdown(): void {
		this.stopLoop();
		this.terminateWorker();
		this.running = false;
		this.paused = false;
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}

	focus(): void {
		if (this.canvas) {
			this.canvas.focus({ preventScroll: true });
			return;
		}
		this.screenContainer?.focus({ preventScroll: true });
	}

	async sendCtrlAltDel(): Promise<void> {
		if (!this.hasBackend()) return;
		this.reset();
	}

	async sendCtrlAltBackspace(): Promise<void> {
		await this.sendScancodes([0x1d, 0x38, 0x0e, 0x8e, 0xb8, 0x9d]);
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.hasBackend() || codes.length === 0) return;
		for (const code of codes) {
			if (code === 0xe0 || code === 0xe1) continue;
			this.pushHardwareScancode(code & 0xff);
		}
	}

	async sendText(text: string): Promise<void> {
		if (!this.hasBackend() || !text) return;
		for (const ch of text) {
			const ascii = ch === '\n' ? 0x0d : ch.charCodeAt(0) & 0xff;
			const scancode = CHAR_TO_SCANCODE[ch.toLowerCase()] ?? 0;
			this.pushBiosKey(scancode, ascii);
		}
	}

	setKeyboardEnabled(enabled: boolean): void {
		this.keyboardEnabled = enabled;
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
		this.updateCanvasCursor();
	}

	lockMouse(): void {
		if (!this.canvas || typeof this.canvas.requestPointerLock !== 'function') return;
		if (document.pointerLockElement === this.canvas) return;
		try {
			const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
			if (res && typeof res.catch === 'function') res.catch(() => undefined);
		} catch {
			// Pointer lock is optional and may be rejected outside a direct user gesture.
		}
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
	}

	setCableConnected(connected: boolean): void {
		this.cableConnected = connected;
	}

	setFocused(focused: boolean): void {
		this.focused = focused;
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
	}

	setScale(_mode: 'fit' | 'fixed', _scale?: number): void {
		// Scaling is handled by the parent runtime / QEMU window transform.
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return {
			width: this.nativeWidth,
			height: this.nativeHeight,
			isGraphical: true,
		};
	}

	capturePreview(): string | null {
		if (!this.canvas) return null;
		try {
			const url = this.canvas.toDataURL('image/png');
			vibeBoxStore.setPreview(this.vmId, url);
			return url;
		} catch {
			return null;
		}
	}

	captureScreenshot(): string | null {
		return this.capturePreview();
	}

	saveState(): Promise<ArrayBuffer> {
		return Promise.reject(new Error('State snapshots are not yet supported on vibeDOS'));
	}

	restoreState(_buf: ArrayBuffer): Promise<void> {
		return Promise.reject(new Error('State snapshots are not yet supported on vibeDOS'));
	}

	getStats(): VmSessionStats {
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: 1,
			engine: this.engine,
			net: { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 },
			diskReads: this.diskReads,
			diskWrites: this.diskWrites,
		};
	}

	private registerProcess(): void {
		this.unregisterProcess();
		this.cpuUserMicros = 0;
		this.cpuSystemMicros = 0;
		this.hostPid = registerHostProcess({
			comm: 'vibedos',
			cmdline: this.processMeta?.cmdline?.length
				? [...this.processMeta.cmdline]
				: ['vibedos', '--vm', this.config.name],
			execPath: this.processMeta?.execPath ?? '/bin/vibedos',
			cwd: this.processMeta?.cwd,
			runtime: 'js',
			startTime: this.startedAt ?? Date.now(),
			getTelemetry: () => this.sampleProcessTelemetry(),
			onSignal: (signal) => this.handleHostSignal(signal),
		});
	}

	private unregisterProcess(): void {
		if (this.hostPid !== null) {
			unregisterHostProcess(this.hostPid);
			this.hostPid = null;
		}
	}

	private sampleProcessTelemetry(): HostProcessTelemetry {
		// 1 MiB conventional + upper memory + VGA framebuffer + loaded disk images
		const conventionalBytes = 1088 * 1024;
		const framebufferBytes = this.nativeWidth * this.nativeHeight * 4;
		const rssBytes = conventionalBytes + framebufferBytes + this.totalDiskBytes;
		const active = !this.destroyed && this.running && !this.paused;

		return {
			state: active ? 'R' : this.paused ? 'T' : 'S',
			rssBytes,
			vsizeBytes: rssBytes + 4 * 1024 * 1024,
			userMicros: this.cpuUserMicros,
			systemMicros: this.cpuSystemMicros,
			threadCount: this.worker ? 2 : 1,
		};
	}

	private handleHostSignal(signal: string): boolean {
		if (signal === 'SIGTERM' || signal === 'SIGKILL' || signal === 'SIGINT' || signal === 'SIGHUP') {
			this.callbacks.onKilled?.();
			void this.destroy();
			return true;
		}
		if (signal === 'SIGSTOP') {
			void this.pause();
			return true;
		}
		if (signal === 'SIGCONT') {
			this.resume();
			return true;
		}
		return false;
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.generation++;
		this.running = false;
		this.paused = false;
		this.loadAbort?.abort();
		this.loadAbort = null;
		this.stopLoop();
		this.terminateWorker();
		this.teardownCanvas();
		this.machine = null;
		this.fdaBytes = null;
		this.hdaBytes = null;
		this.unregisterProcess();
		if (activeVmSessions.get(this.vmId) === this) {
			activeVmSessions.delete(this.vmId);
		}
		vibeBoxStore.setState(this.vmId, 'powered-off');
	}
}
