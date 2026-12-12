// vibeDOS RS: the Rust engine for a vibeBox VM, and the default one. rust/crates/vibe-wasm (vibe-dev on
// vibe-cpu) is built by tooling/build-vibe-core-wasm.sh to public/vibedos-wasm/. The machine runs in
// a dedicated Worker (vibeRustWorker.ts) that restores the VM's VDS1 saved state, runs the guest and
// sends only the 64x64 tiles that changed, converted from guest VRAM by Rust; this module puts each
// tile on the runtime window's .vibebox-canvas and on the per-window canvases of GuestWindowLayer.
//
// A cross-origin isolated page gets vibe-core-mt.wasm, whose tile conversion runs on a pool of Web
// Workers over shared memory; otherwise vibe-core.wasm converts on the machine Worker alone.
//
// A VM the Rust engine cannot run yet starts on the TypeScript engine instead (VibeDosSession), with
// a console line saying why: cold boots and boot menus (vibe-dev only resumes saved states), the
// presets in RUST_FALLBACK_PRESETS, and any VM whose Rust machine fails to load or restore.
import { assetUrl } from '../types';
import { isVextUrl } from '../vmDiskMount';
import { GuestWindowLayer } from './guestWindowLayer';
import { BrowserMicCapture } from './micCapture';
import { RustCursor } from './vibeRustCursor';
import { alignGuestDisplaySize } from './seamlessMode';
import { vibeBoxStore, type VmConfig, type VmStorageSlot } from './model';
import { activeVmSessions, type VmSession, type VmSessionCallbacks, type VmSessionStats } from './session';
import { VibeDosSession, fetchCachedSnapshotBytes, loadDiskSlotBytes } from './vibeDosBridge';
import { fetchPersistedSmallAsset } from './vmBootPrefetch';
import { PRIORITY_BLOCKING } from './vmAssetScheduler';
import { ensureVibeHotLoaded } from '../../dos/vibeHot';
import { computePaintedVideoRect, mapClientToGuestCoords } from '../../dos/mouseSync';
import { domCodeToPs2Scancodes, type GuestWindowInfo, type VibeDosSplashReleaseReason } from './vibeDosProtocol';
import { VmKeyboardTracker, isEditableOrMenuTarget } from './keyboardShortcuts';
import type { WindowsBootSplashKind } from './osBootSplash';
import type { RustRenderStats, RustWorkerEvent, RustWorkerRequest } from './vibeRustProtocol';

type EngineWorkerRequest =
	| RustWorkerRequest
	| { type: 'splashHold'; kind: WindowsBootSplashKind | null }
	| { type: 'hostDomCursor'; active: boolean }
	| { type: 'mouseButton'; buttons: number }
	| { type: 'cursorEra'; set: string | null };

type EngineFrameEvent = Extract<RustWorkerEvent, { type: 'frame' }> & { isGraphical?: boolean };

type EngineWorkerEvent =
	| Exclude<RustWorkerEvent, { type: 'frame' }>
	| EngineFrameEvent
	| { type: 'splashRelease'; reason: VibeDosSplashReleaseReason };

export const VIBE_CORE_WASM_URL = '/vibedos-wasm/vibe-core.wasm';
export const VIBE_CORE_MT_WASM_URL = '/vibedos-wasm/vibe-core-mt.wasm';

// presets whose saved state does not run correctly on vibe-dev yet, with the reason the console shows
// (checked 2026-12-12 in Chromium and in vibebox native, which shows the same failures)
export const RUST_FALLBACK_PRESETS: ReadonlyMap<string, string> = new Map<string, string>([
	['vibedos-win95', 'vibe-dev resumes the Windows 95 desktop, but the first key press drops it to a black 720x400 text screen'],
	['vibedos-win98', 'vibe-dev shows a black 720x400 text screen instead of the Windows 98 desktop after the resume'],
	['vibedos-winme', 'vibe-dev resumes Windows ME into "An error has occurred" on a black text screen'],
	['vibedos-winxp', 'the Windows XP win32k pointer, input and GDI traps (src/dos/win32kHle.ts) run on the TypeScript engine'],
	['vibedos-tiny7', 'vibe-dev resumes Tiny 7 into STOP 0x0000000A IRQL_NOT_LESS_OR_EQUAL within 5 s'],
	// the image has no tcpip.sys or NIC driver; its Winsock reaches the network only through the
	// TypeScript engine's ws2_32 traps (src/dos/guestWinsockHle.ts), which vibe-dev does not have
	['vibedos-winnt4', 'Windows NT 4.0 networking (Internet Explorer) runs through the TypeScript engine\'s Winsock traps, which vibe-dev does not have yet'],
	// checked in Chromium 2026-12-12: hover and icon selection work, the Start menu and My Computer
	// do not open within 10 s, as on XP whose input win32k takes from the TS engine's traps
	['vibedos-win2k', 'Windows 2000 resumes on vibe-dev, but the Start menu and My Computer do not open (win32k input from the TypeScript engine\'s traps)'],
	['vibedos-win2k-smp', 'the two-processor Windows 2000 needs an application processor, and vibe-dev runs only the boot processor'],
	['vibedos-tiny81', '2048 MB guest RAM exceeds wasm32 isize::MAX (2 GiB - 1), causing Vec capacity overflow in vibe-core.wasm'],
	['vibedos-tiny11', '2048 MB guest RAM exceeds wasm32 isize::MAX (2 GiB - 1), causing Vec capacity overflow in vibe-core.wasm'],
]);

// why this VM starts on the TypeScript engine, or null when the Rust engine runs it
export function rustEngineFallbackReason(vm: VmConfig, options?: { cold?: boolean }): string | null {
	if (options?.cold) return 'cold boot requested, and vibeDOS RS only resumes saved states';
	if (vm.bootMenu) return 'the boot menu is on, and vibeDOS RS only resumes saved states';
	if (!vm.stateImageUrl) return 'the VM has no saved state, and vibeDOS RS has no cold boot yet';
	if (vibeBoxStore.isSavedStateDiscarded(vm.id)) return 'the saved state was discarded, and vibeDOS RS has no cold boot yet';
	if (
		vm.storage.hda?.source === 'remote' &&
		Boolean(vm.storage.hda.useParts) &&
		!isVextUrl(vm.storage.hda.url)
	) {
		return 'partfile-streamed remote disk runs on the TypeScript engine';
	}
	// localStorage vibebox.rustEngine.force = 1 skips the preset list, to check a listed preset on
	// vibe-dev (cold boots still need the TS engine)
	let forced = false;
	try {
		forced = localStorage.getItem('vibebox.rustEngine.force') === '1';
	} catch {
		// storage blocked: the list applies
	}
	const preset = vm.presetKey && !forced ? RUST_FALLBACK_PRESETS.get(vm.presetKey) : undefined;
	if (preset) return preset;
	return null;
}

const modules = new Map<string, Promise<WebAssembly.Module>>();

// compiled once per page; every VM gets its own instance and memory in its own Worker
function loadModule(path: string): Promise<WebAssembly.Module> {
	let p = modules.get(path);
	if (p) return p;
	p = (async () => {
		const res = await fetch(assetUrl(path));
		if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${res.statusText}`.trim());
		// compileStreaming needs Content-Type application/wasm; dev servers and some CDNs send
		// application/octet-stream, so fall back to compiling the bytes
		if (typeof WebAssembly.compileStreaming === 'function' && res.headers.get('content-type')?.includes('application/wasm')) {
			return await WebAssembly.compileStreaming(res);
		}
		return await WebAssembly.compile(await res.arrayBuffer());
	})();
	p.catch(() => modules.delete(path));
	modules.set(path, p);
	return p;
}

function canShareMemory(): boolean {
	return Boolean(self.crossOriginIsolated) && typeof SharedArrayBuffer === 'function' && typeof Atomics === 'object';
}

// Compiles vibe-core (or vibe-core-mt when COOP/COEP + SharedArrayBuffer is available) and
// warms vibe-hot.wasm early so VM launch skips network fetch and WASM compilation.
export function prewarmRustWasm(): Promise<WebAssembly.Module | null> {
	if (typeof fetch !== 'function' || typeof WebAssembly !== 'object') {
		return Promise.resolve(null);
	}
	void ensureVibeHotLoaded();
	if (canShareMemory()) {
		return loadModule(VIBE_CORE_MT_WASM_URL).catch(() => loadModule(VIBE_CORE_WASM_URL).catch(() => null));
	}
	return loadModule(VIBE_CORE_WASM_URL).catch(() => null);
}

// pool Workers for tile conversion: the page thread and the machine Worker keep a core each; 8 is
// where a 1080p frame stopped getting faster in rust/crates/vibe-dev/tests/wasm_threads
function poolThreads(): number {
	// a measurement override (tooling/probe-vibebox-render.mjs --threads)
	const forced = Number((globalThis as { __vibeRustPoolThreads?: number }).__vibeRustPoolThreads);
	if (forced >= 1) return Math.min(16, Math.floor(forced));
	const cores = navigator.hardwareConcurrency || 4;
	return Math.max(1, Math.min(8, cores - 2));
}

// US layout: each printable character as the DOM key code that types it and whether Shift is held
const TEXT_KEYS: ReadonlyMap<string, { code: string; shift: boolean }> = (() => {
	const m = new Map<string, { code: string; shift: boolean }>();
	const pairs: [string, string, string][] = [
		['`', '~', 'Backquote'], ['-', '_', 'Minus'], ['=', '+', 'Equal'], ['[', '{', 'BracketLeft'],
		[']', '}', 'BracketRight'], ['\\', '|', 'Backslash'], [';', ':', 'Semicolon'], ["'", '"', 'Quote'],
		[',', '<', 'Comma'], ['.', '>', 'Period'], ['/', '?', 'Slash'],
	];
	')!@#$%^&*('.split('').forEach((e, i) => pairs.push([String(i), e, `Digit${i}`]));
	for (let c = 0; c < 26; c++) {
		const lower = String.fromCharCode(97 + c);
		pairs.push([lower, lower.toUpperCase(), `Key${lower.toUpperCase()}`]);
	}
	pairs.forEach(([plain, shifted, code]) => {
		m.set(plain, { code, shift: false });
		m.set(shifted, { code, shift: true });
	});
	m.set(' ', { code: 'Space', shift: false });
	m.set('\n', { code: 'Enter', shift: false });
	m.set('\r', { code: 'Enter', shift: false });
	m.set('\t', { code: 'Tab', shift: false });
	return m;
})();

// what the page measured, beside the worker's own numbers, for the perf probe and the debugger
export interface RustHostStats {
	render: RustRenderStats | null;
	// frames painted per second, mean ms to put one frame's tiles on the canvases, tiles per frame
	hostFps: number;
	paintMs: number;
	tilesPerFrame: number;
	guestWindows: number;
	streamedPacks: number;
	streamedBytes: number;
	// the guest takes PS/2 mouse motion
	mouseReporting: boolean;
	kernelMouse: string | null;
	wheel: boolean | null;
	// vibe_input_state: 8042 queue bytes, mouse bytes, slave 8259 IMR, 8042 command byte
	inputState: number;
	inputState2: number;
	inputState3: number;
}

type DiskPart = { type: 'diskVext'; drive: number; map: ArrayBuffer } | { type: 'diskWhole'; drive: number; bytes: ArrayBuffer };

// a streamed (.vext) disk sends only its extent map: the worker fetches packs as the guest reads
async function loadRustDisk(
	slot: VmStorageSlot | undefined,
	drive: number,
	signal: AbortSignal,
	onProgress: (label: string, fraction: number) => void
): Promise<DiskPart | null> {
	if (slot?.source === 'remote' && slot.url && isVextUrl(slot.url)) {
		onProgress(`Loading ${slot.label || slot.url} extent map...`, 0.2);
		const raw = await fetchPersistedSmallAsset(slot.url, PRIORITY_BLOCKING, signal);
		const map =
			raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength
				? (raw.buffer as ArrayBuffer)
				: (raw.slice().buffer as ArrayBuffer);
		return { type: 'diskVext', drive, map };
	}
	const bytes = await loadDiskSlotBytes(slot, signal, onProgress);
	if (!bytes) return null;
	const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : (bytes.slice().buffer as ArrayBuffer);
	return { type: 'diskWhole', drive, bytes: whole };
}

declare global {
	// per VM id, the last host stats of each running vibeDOS RS session (perf probes read this)
	var __vibeboxRustStats: Record<string, RustHostStats> | undefined;
}

export class VibeRustSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;

	// set when this VM runs on the TypeScript engine instead; every call goes there
	private fb: VmSession | null = null;
	private worker: Worker | null = null;
	private bootAbort: AbortController | null = null;
	private waiters: { type: EngineWorkerEvent['type']; resolve: (ev: EngineWorkerEvent) => void; reject: (err: Error) => void }[] = [];
	private callbacks: VmSessionCallbacks = {};
	private container: HTMLElement | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private overlay: HTMLDivElement | null = null;
	private layer: GuestWindowLayer | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private cleanup: (() => void)[] = [];
	private generation = 0;
	private running = false;
	private paused = false;
	private focused = true;
	private destroyed = false;
	private keyboardEnabled = true;
	private readonly keyTracker = new VmKeyboardTracker();
	private mouseEnabled = true;
	private audioMuted = true;
	private guestMicDemanded = false;
	private readonly micCapture: BrowserMicCapture;
	private startedAt: number | null = null;
	private width = 720;
	private height = 400;
	private isGraphical = false;
	private splashHoldKind: WindowsBootSplashKind | null = null;
	private splashReleaseListener: ((reason: VibeDosSplashReleaseReason) => void) | null = null;
	private buttons = 0;
	private totalInstructions = 0;
	private text = '';
	private lastPreview: string | null = null;
	private lastScreenshot: string | null = null;
	private host: RustHostStats = { render: null, hostFps: 0, paintMs: 0, tilesPerFrame: 0, guestWindows: 0, streamedPacks: 0, streamedBytes: 0, mouseReporting: false, kernelMouse: null, wheel: null, inputState: 0, inputState2: 0, inputState3: 0 };
	private paintWindow = { frames: 0, ms: 0, tiles: 0, since: performance.now() };
	private paintedFrames = 0;
	private seamless = false;
	private seamlessFrame: { width: number; height: number; rgba: Uint8ClampedArray } | null = null;
	private seamlessFrameAt = -1;
	private readonly cursor: RustCursor;
	private hostDomCursorActive = true;
	private lastCursorSet: string | null = null;
	private lastCursorName = 'arrow';
	// one canvas per guest top-level window over the screen canvas, from the list the worker reads
	private windowCanvases = true;
	private lastWindows: GuestWindowInfo[] = [];
	// the first frame reports its size even when it matches the 720x400 default
	private sized = false;
	private pendingGuestResize: { width: number; height: number } | null = null;

	constructor(config: VmConfig) {
		this.vmId = config.id;
		this.config = config;
		this.audioMuted = !config.audioEnabled;
		this.micCapture = new BrowserMicCapture({
			onPcm: (samples, sampleRate) => {
				if (!this.worker || !this.running || this.paused || this.audioMuted || this.destroyed) return;
				this.send({ type: 'micPcm', samples, sampleRate }, [samples.buffer]);
			},
		});
		this.cursor = new RustCursor(() => this.canvas, config.osFamily !== 'dos', /^(win7|win81|win10|win11)$/.test(config.osFamily));
		this.lastCursorSet = this.defaultCursorSet();
		if (!rustEngineFallbackReason(config)) {
			void prewarmRustWasm();
		}
	}

	private defaultCursorSet(): string | null {
		const fam = this.config.osFamily;
		if (fam === 'dos') return null;
		if (fam === 'win11' || fam === 'win10' || fam === 'win81' || fam === 'win7') return fam;
		if (fam === 'win2k') return 'win2k';
		if (this.config.presetKey?.includes('winnt4')) return 'nt4';
		return 'xp';
	}

	private syncHostDomCursor(active: boolean): void {
		this.hostDomCursorActive = active;
		if (this.worker) this.send({ type: 'hostDomCursor', active });
		if (active && this.config.osFamily !== 'dos' && !this.cursor.hasKnownCursor()) {
			const set = this.lastCursorSet ?? this.defaultCursorSet();
			if (set) this.cursor.shape(set, this.lastCursorName || 'arrow', false);
		}
	}

	private syncMicCaptureState(): void {
		const shouldRun =
			this.guestMicDemanded &&
			this.running &&
			!this.paused &&
			!this.audioMuted &&
			!this.destroyed &&
			this.worker !== null;
		if (shouldRun) {
			void this.micCapture.start();
		} else {
			this.micCapture.stop();
		}
	}

	async start(screenContainer: HTMLElement, callbacks: VmSessionCallbacks = {}, options?: { cold?: boolean }): Promise<void> {
		if (this.fb) return this.fb.start(screenContainer, callbacks, options);
		this.callbacks = callbacks;
		this.container = screenContainer;
		this.destroyed = false;
		const reason = rustEngineFallbackReason(this.config, options);
		if (reason) return this.startFallback(reason, options);
		const gen = ++this.generation;
		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.attachDisplay(screenContainer);
		try {
			await this.boot(gen);
		} catch (err) {
			if (gen !== this.generation || this.destroyed) return;
			const msg = err instanceof Error ? err.message : String(err);
			return this.startFallback(`the Rust machine failed to start: ${msg}`, options);
		}
	}

	// loads vibe-core in a new machine Worker, restores the saved state and starts the guest
	private async boot(gen: number): Promise<void> {
		const cb = this.callbacks;
		const progress = (label: string, f: number): void => cb.onProgress?.(label, f);
		const threaded = canShareMemory();
		progress(`Starting ${this.config.name}...`, 0.05);

		this.stopWorker();
		const abort = new AbortController();
		this.bootAbort = abort;
		this.sized = false;
		this.isGraphical = false;
		this.paintedFrames = 0;
		// Spawn the machine worker immediately so module loading overlaps with WASM compile,
		// snapshot fetch, and disk/VEXT metadata fetches.
		// keep new URL(...) inline inside new Worker(...) so Vite bundles the worker
		const worker = new Worker(new URL('./vibeRustWorker.ts', import.meta.url), { type: 'module' });
		this.worker = worker;
		worker.onmessage = (ev: MessageEvent<EngineWorkerEvent>) => this.onWorker(worker, ev.data);
		worker.onerror = (ev) => this.onWorker(worker, { type: 'error', message: ev.message || 'vibeRustWorker failed to load', panic: '' });

		const modulePromise: Promise<{ module: WebAssembly.Module; mt: boolean }> = threaded
			? loadModule(VIBE_CORE_MT_WASM_URL).then(
				(module) => ({ module, mt: true }),
				async (err) => {
					console.warn(`vibeDOS RS: vibe-core-mt.wasm failed (${err instanceof Error ? err.message : String(err)}), using the single-threaded vibe-core.wasm`);
					return { module: await loadModule(VIBE_CORE_WASM_URL), mt: false };
				}
			)
			: loadModule(VIBE_CORE_WASM_URL).then((module) => ({ module, mt: false }));

		// Instantiate WASM and start the rayon tile pool concurrently with snapshot and disk fetches.
		const readyPromise = modulePromise.then(async ({ module, mt }) => {
			if (gen !== this.generation || this.destroyed || this.worker !== worker) return null;
			const want = mt ? poolThreads() : 1;
			const ready = this.waitFor('ready');
			this.send({ type: 'init', module, threads: want, ramMb: this.config.memoryMb, cpuCount: Math.max(1, this.config.cpuCount ?? 2) });
			return (await ready) as Extract<EngineWorkerEvent, { type: 'ready' }>;
		});

		const statePromise = fetchCachedSnapshotBytes(this.config.stateImageUrl!, abort.signal);
		const fdaPromise = loadRustDisk(this.config.storage.fda, 0x00, abort.signal, (l, f) => progress(l, 0.1 + f * 0.4));
		const hdaPromise = loadRustDisk(this.config.storage.hda, 0x80, abort.signal, (l, f) => progress(l, 0.1 + f * 0.6));
		const cdromPromise = loadRustDisk(this.config.storage.cdrom, 0xe0, abort.signal, () => {}).catch(() => null);
		const [r, stateBuf, fda, hda, cdrom] = await Promise.all([readyPromise, statePromise, fdaPromise, hdaPromise, cdromPromise]);
		if (gen !== this.generation || this.destroyed || !r) return;
		if (!stateBuf) throw new Error(`saved state ${this.config.stateImageUrl} could not be fetched`);

		console.info(`vibeDOS RS: ${this.config.name} on ${r.threaded ? `vibe-core-mt.wasm, ${r.threads} tile threads` : 'vibe-core.wasm, 1 thread'}`);
		this.send({ type: 'cursorEra', set: this.defaultCursorSet() });
		this.send({ type: 'hostDomCursor', active: this.hostDomCursorActive });
		if (this.splashHoldKind !== null) {
			this.send({ type: 'splashHold', kind: this.splashHoldKind });
		}
		for (const d of [fda, hda, cdrom]) {
			if (!d) continue;
			if (d.type === 'diskVext') this.send(d, [d.map]);
			else this.send(d, [d.bytes]);
		}
		progress(`Starting ${this.config.name}...`, 0.85);
		const restored = this.waitFor('restored');
		// Transfer the snapshot buffer zero-copy into the worker; compressed .vds.br decodes off-thread via vibe-hot.wasm.
		this.send({ type: 'restore', vds: stateBuf }, [stateBuf]);
		await restored;
		if (gen !== this.generation || this.destroyed) return;
		if (this.pendingGuestResize) {
			this.send({ type: 'displayResize', width: this.pendingGuestResize.width, height: this.pendingGuestResize.height });
		}
		this.startedAt = Date.now();
		this.running = true;
		this.paused = false;
		this.syncMicCaptureState();
		this.send({ type: 'run' });
		progress('Running', 1);
		cb.onReady?.();
	}

	private async startFallback(reason: string, options?: { cold?: boolean }): Promise<void> {
		console.info(`vibeDOS RS: ${this.config.name} (${this.config.presetKey ?? this.vmId}) runs on vibeDOS (TS): ${reason}`);
		this.generation++;
		this.stopWorker();
		this.detachDisplay();
		if (this.canvas) this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height);
		this.canvas = null;
		this.ctx = null;
		const fb = new VibeDosSession(this.config);
		const forceCold = Boolean(
			options?.cold ||
				this.config.bootMenu ||
				!this.config.stateImageUrl ||
				vibeBoxStore.isSavedStateDiscarded(this.vmId)
		);
		if (this.splashReleaseListener) fb.setSplashReleaseListener(this.splashReleaseListener);
		if (this.splashHoldKind !== null && !forceCold) fb.setSplashHold(this.splashHoldKind);
		if (this.pendingGuestResize) {
			fb.requestGuestResize(this.pendingGuestResize.width, this.pendingGuestResize.height);
		}
		this.fb = fb;
		await fb.start(this.container!, this.callbacks, forceCold ? { ...options, cold: true } : options);
		// the runtime looks VMs up here; keep this wrapper, which forwards to the TS session
		if (!this.destroyed) activeVmSessions.set(this.vmId, this);
	}

	private send(msg: EngineWorkerRequest, transfer: Transferable[] = []): void {
		this.worker?.postMessage(msg, transfer);
	}

	private waitFor(type: EngineWorkerEvent['type']): Promise<EngineWorkerEvent> {
		return new Promise((resolve, reject) => this.waiters.push({ type, resolve, reject }));
	}

	private onWorker(worker: Worker, ev: EngineWorkerEvent): void {
		if (worker !== this.worker) return;
		if (ev.type === 'error') {
			const msg = ev.panic ? `${ev.message} (${ev.panic})` : ev.message;
			const waiting = this.waiters.splice(0);
			if (waiting.length) {
				waiting.forEach((w) => w.reject(new Error(msg)));
				return;
			}
			this.fail(msg);
			return;
		}
		const i = this.waiters.findIndex((w) => w.type === ev.type);
		if (i >= 0) this.waiters.splice(i, 1)[0].resolve(ev);
		switch (ev.type) {
			case 'frame':
				this.paint(ev);
				break;
			case 'splashRelease':
				this.splashHoldKind = null;
				this.splashReleaseListener?.(ev.reason);
				break;
			case 'stats':
				this.totalInstructions = ev.totalInstructions;
				this.text = ev.text;
				this.host.render = ev.render;
				this.host.mouseReporting = ev.mouseReporting;
				this.host.kernelMouse = ev.kernelMouse;
				this.host.wheel = ev.wheel;
				this.host.inputState = ev.inputState;
				this.host.inputState2 = ev.inputState2;
				this.host.inputState3 = ev.inputState3;
				this.publishStats();
				break;
			case 'windows':
				this.host.guestWindows = ev.windows.filter((w) => w.depth === 0 && w.visible && !w.minimized).length;
				this.lastWindows = ev.windows;
				if (this.windowCanvases) this.layer?.update(ev.windows, this.width, this.height, this.canvas ?? undefined);
				break;
			case 'cursorShape': {
				const set = ev.set || this.lastCursorSet || this.defaultCursorSet();
				const name = ev.name || this.lastCursorName || 'arrow';
				if (set) {
					this.lastCursorSet = set;
					if (ev.name) this.lastCursorName = ev.name;
					this.cursor.shape(set, name, ev.hidden);
				}
				break;
			}
			case 'cursorImage':
				// Never clear to host vibeOS cursor on transient null Win16 frames.
				if (ev.rgba && ev.width > 0 && ev.height > 0) {
					this.cursor.image(ev.id, ev.width, ev.height, ev.hotX, ev.hotY, ev.rgba);
				}
				break;
			case 'diskFetch':
				this.host.streamedPacks += ev.packs;
				this.host.streamedBytes += ev.bytes;
				break;
			case 'micDemand':
				this.guestMicDemanded = ev.active;
				this.syncMicCaptureState();
				break;
		}
	}

	private publishStats(): void {
		const now = performance.now();
		const w = this.paintWindow;
		const span = now - w.since;
		if (span > 0) {
			this.host.hostFps = (w.frames * 1000) / span;
			this.host.paintMs = w.frames ? w.ms / w.frames : 0;
			this.host.tilesPerFrame = w.frames ? w.tiles / w.frames : 0;
		}
		this.paintWindow = { frames: 0, ms: 0, tiles: 0, since: now };
		const all = (globalThis.__vibeboxRustStats ??= {});
		all[this.vmId] = { ...this.host };
	}

	// puts each changed tile on the screen canvas and on every guest window canvas it overlaps
	private paint(f: EngineFrameEvent): void {
		const t0 = performance.now();
		const canvas = this.canvas;
		const ctx = this.ctx;
		if (canvas && ctx) {
			const nextGraphical = typeof f.isGraphical === 'boolean' ? f.isGraphical : !(f.width === 720 && f.height === 400);
			if (!this.sized || f.width !== this.width || f.height !== this.height || nextGraphical !== this.isGraphical || canvas.width !== f.width || canvas.height !== f.height) {
				this.sized = true;
				this.width = f.width;
				this.height = f.height;
				this.isGraphical = nextGraphical;
				canvas.width = f.width;
				canvas.height = f.height;
				this.placeOverlay();
				this.callbacks.onScreenSize?.(f.width, f.height, this.isGraphical);
			}
			const rects = new Uint16Array(f.rects);
			let off = 0;
			for (let i = 0; i < f.count; i++) {
				const x = rects[i * 4];
				const y = rects[i * 4 + 1];
				const w = rects[i * 4 + 2];
				const h = rects[i * 4 + 3];
				const bytes = w * h * 4;
				const img = new ImageData(new Uint8ClampedArray(f.pixels, off, bytes), w, h);
				ctx.putImageData(img, x, y);
				this.layer?.paintTile(img, x, y);
				off += bytes;
			}
		}
		this.paintWindow.frames++;
		this.paintedFrames++;
		this.paintWindow.tiles += f.count;
		this.paintWindow.ms += performance.now() - t0;
		// one frame per display refresh: the worker holds changes until this ack
		const worker = this.worker;
		requestAnimationFrame(() => {
			if (worker === this.worker) this.send({ type: 'ack' });
		});
	}

	private attachDisplay(container: HTMLElement): void {
		this.detachDisplay();
		let canvas = container.querySelector<HTMLCanvasElement>('canvas.vibebox-canvas');
		if (!canvas) {
			canvas = document.createElement('canvas');
			canvas.className = 'vibebox-canvas';
			container.appendChild(canvas);
		}
		canvas.hidden = false;
		canvas.style.display = '';
		canvas.width = this.width;
		canvas.height = this.height;
		this.canvas = canvas;
		this.ctx = canvas.getContext('2d', { alpha: false });
		const text = container.querySelector<HTMLElement>('.vibebox-text-screen');
		if (text) text.hidden = true;

		// the guest window canvases sit over the screen canvas at its CSS size; input passes through
		// to the screen canvas underneath
		const overlay = document.createElement('div');
		overlay.className = 'vibebox-guest-windows';
		overlay.style.position = 'absolute';
		overlay.style.pointerEvents = 'none';
		overlay.style.overflow = 'hidden';
		container.appendChild(overlay);
		this.overlay = overlay;
		this.layer = new GuestWindowLayer(overlay);
		this.resizeObserver = new ResizeObserver(() => this.placeOverlay());
		this.resizeObserver.observe(canvas);
		this.placeOverlay();
		// Apply the era-matched Windows cursor immediately so 1x viewports never show the host vibeOS cursor.
		this.syncHostDomCursor(document.pointerLockElement !== canvas);
		this.send({ type: 'invalidate' });

		if (container.tabIndex < 0) container.tabIndex = 0;

		const isKeyTargetActive = (ev: KeyboardEvent): boolean => {
			if (!this.keyboardEnabled || !this.worker || !this.running || this.paused) return false;
			const activeEl = document.activeElement;
			const inVm = this.focused || Boolean(activeEl && container.contains(activeEl));
			if (!inVm) return false;
			if (isEditableOrMenuTarget(ev.target) || isEditableOrMenuTarget(activeEl)) return false;
			return true;
		};
		const hostKey = this.config.hostKey || 'ControlRight';
		const keydown = (ev: KeyboardEvent): void => {
			if (!isKeyTargetActive(ev)) return;
			const res = this.keyTracker.handleKeyDown(ev, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0) this.sendBytes(res.codes);
		};
		const keyup = (ev: KeyboardEvent): void => {
			const active = isKeyTargetActive(ev);
			const res = this.keyTracker.handleKeyUp(ev, active, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0 && this.worker && this.running && !this.paused) {
				this.sendBytes(res.codes);
			}
		};
		window.addEventListener('keydown', keydown, true);
		window.addEventListener('keyup', keyup, true);

		// Outside Pointer Lock the host pointer's position goes to the worker in guest pixels, which
		// puts it into the guest's own cursor position (vibeRustGuestPointer.ts), so the guest
		// cursor sits exactly under the host one. Under Pointer Lock motion stays relative.
		// .vibebox-canvas uses object-fit: contain, so coordinates must map against the painted
		// video sub-rect rather than the full letterboxed/pillarboxed canvas bounding box.
		const fitMode = (): 'contain' | 'fill' => this.getEffectiveFitMode();
		const guestXY = (ev: MouseEvent): { x: number; y: number; inside: boolean } | null => {
			if (!this.canvas) return null;
			const rect = this.canvas.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0 || this.width <= 0 || this.height <= 0) return null;
			return mapClientToGuestCoords(ev.clientX, ev.clientY, rect, this.width, this.height, fitMode());
		};
		const live = (): boolean => this.mouseEnabled && Boolean(this.worker) && this.running && !this.paused;
		const sendLockedMove = (ev: MouseEvent): void => {
			if (!live() || !this.canvas || document.pointerLockElement !== this.canvas) return;
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			const rect = this.canvas.getBoundingClientRect();
			const painted = computePaintedVideoRect(rect, this.width, this.height, fitMode());
			const sx = painted.width > 0 ? this.width / painted.width : 1;
			const sy = painted.height > 0 ? this.height / painted.height : 1;
			const dx = ev.movementX * sx;
			const dy = ev.movementY * sy;
			if (dx !== 0 || dy !== 0) this.send({ type: 'mouse', dx, dy, buttons: this.buttons });
		};
		const onMove = (ev: PointerEvent): void => {
			if (!live() || !this.canvas) return;
			// Under Pointer Lock, document mousemove handles relative motion exclusively so we never double-inject.
			if (document.pointerLockElement === this.canvas) return;
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			const p = guestXY(ev);
			if (!p) return;
			if (!p.inside && this.buttons === 0) return;
			this.send({ type: 'pointer', x: p.x, y: p.y, buttons: this.buttons });
		};
		const pointerButtonBit = (button: number): number => (button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0);
		const onButtons = (ev: PointerEvent): void => {
			if (!live()) return;
			// PointerEvent.buttons has the PS/2 bit order already: 1 left, 2 right, 4 middle.
			// Explicitly fold in ev.button on down/up so synthetic/touch/scrollbar clicks never lose button state.
			let nextButtons = typeof ev.buttons === 'number' ? ev.buttons & 7 : this.buttons;
			if (ev.type === 'pointerdown') {
				container.focus({ preventScroll: true });
				nextButtons |= pointerButtonBit(ev.button);
			} else if (ev.type === 'pointerup') {
				nextButtons &= ~pointerButtonBit(ev.button);
			}
			this.buttons = nextButtons;
			// keep receiving moves while a button is held outside the canvas (window/scrollbar drags)
			if (ev.type === 'pointerdown' && document.pointerLockElement !== this.canvas) {
				try {
					canvas.setPointerCapture?.(ev.pointerId);
				} catch {
					// Ignore synthetic or non-capturable pointer events so the click is still delivered.
				}
			} else if (ev.type === 'pointerup' && document.pointerLockElement !== this.canvas) {
				try {
					if (canvas.hasPointerCapture?.(ev.pointerId)) canvas.releasePointerCapture?.(ev.pointerId);
				} catch {
					// Ignore release errors on synthetic events.
				}
			}
			const p = document.pointerLockElement === this.canvas ? null : guestXY(ev);
			if (p) this.send({ type: 'pointer', x: p.x, y: p.y, buttons: this.buttons });
			else this.send({ type: 'mouseButton', buttons: this.buttons });
		};
		const releaseButtons = (): void => {
			if (this.buttons === 0) return;
			this.buttons = 0;
			if (live()) this.send({ type: 'mouseButton', buttons: 0 });
		};
		const releaseOnBlur = (): void => {
			releaseButtons();
			this.releaseAllHeldKeys();
		};
		const onWheel = (ev: WheelEvent): void => {
			if (!live()) return;
			ev.preventDefault();
			// one notch per 100 px (pixel mode) or per line or page step, at least one per event
			const step = ev.deltaMode === 0 ? ev.deltaY / 100 : ev.deltaY;
			const notches = step > 0 ? Math.max(1, Math.round(step)) : step < 0 ? Math.min(-1, Math.round(step)) : 0;
			if (notches) this.send({ type: 'wheel', notches });
		};
		const onContext = (ev: Event): void => ev.preventDefault();
		canvas.addEventListener('pointermove', onMove);
		canvas.addEventListener('pointerdown', onButtons);
		canvas.addEventListener('pointerup', onButtons);
		canvas.addEventListener('pointercancel', releaseButtons);
		canvas.addEventListener('wheel', onWheel, { passive: false });
		canvas.addEventListener('contextmenu', onContext);
		const onPointerLockChange = (): void => {
			const locked = Boolean(this.canvas) && document.pointerLockElement === this.canvas;
			this.syncHostDomCursor(!locked);
		};
		document.addEventListener('mousemove', sendLockedMove);
		document.addEventListener('pointerlockchange', onPointerLockChange);
		window.addEventListener('blur', releaseOnBlur);
		const cv = canvas;
		this.cleanup.push(() => {
			window.removeEventListener('keydown', keydown, true);
			window.removeEventListener('keyup', keyup, true);
			cv.removeEventListener('pointermove', onMove);
			cv.removeEventListener('pointerdown', onButtons);
			cv.removeEventListener('pointerup', onButtons);
			cv.removeEventListener('pointercancel', releaseButtons);
			cv.removeEventListener('wheel', onWheel);
			cv.removeEventListener('contextmenu', onContext);
			document.removeEventListener('mousemove', sendLockedMove);
			document.removeEventListener('pointerlockchange', onPointerLockChange);
			window.removeEventListener('blur', releaseOnBlur);
		});
	}

	private getEffectiveFitMode(): 'contain' | 'fill' {
		const canvas = this.canvas;
		if (!canvas) return 'contain';
		if (canvas.closest('.vibebox-stretch')) return 'fill';
		if (typeof getComputedStyle === 'function' && getComputedStyle(canvas).objectFit === 'fill') return 'fill';
		return 'contain';
	}

	private placeOverlay(): void {
		const canvas = this.canvas;
		const overlay = this.overlay;
		if (!canvas || !overlay) return;
		const boxW = canvas.clientWidth;
		const boxH = canvas.clientHeight;
		const painted = computePaintedVideoRect(
			{ left: 0, top: 0, width: boxW, height: boxH },
			this.width,
			this.height,
			this.getEffectiveFitMode()
		);
		overlay.style.left = `${canvas.offsetLeft + painted.left}px`;
		overlay.style.top = `${canvas.offsetTop + painted.top}px`;
		overlay.style.width = `${painted.width}px`;
		overlay.style.height = `${painted.height}px`;
		if (this.width > 0 && painted.width > 0) {
			const scale = painted.width / this.width;
			this.layer?.setScale(scale);
			this.cursor.setScale(scale);
		}
	}

	private detachDisplay(): void {
		for (const fn of this.cleanup.splice(0)) fn();
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.layer?.clear();
		this.layer = null;
		this.overlay?.remove();
		this.overlay = null;
	}

	private stopWorker(): void {
		this.guestMicDemanded = false;
		this.micCapture.stop();
		this.bootAbort?.abort();
		this.bootAbort = null;
		this.waiters.splice(0).forEach((w) => w.reject(new Error('vibeDOS RS machine stopped')));
		this.worker?.terminate();
		this.worker = null;
	}

	// a trap (Rust panic, unreachable, out of memory) leaves the machine unusable
	private fail(reason: string): void {
		const msg = `vibeDOS RS stopped: ${reason}`;
		console.error(msg);
		this.running = false;
		this.stopWorker();
		vibeBoxStore.setState(this.vmId, 'aborted');
		this.callbacks.onError?.(msg);
	}

	private releaseAllHeldKeys(): void {
		const codes = this.keyTracker.releaseAll();
		if (codes.length > 0 && this.worker && this.running && !this.paused) {
			this.sendBytes(codes);
		}
	}

	private sendBytes(codes: number[]): void {
		this.send({ type: 'keys', bytes: codes });
	}

	async stop(): Promise<void> {
		if (this.fb) return this.fb.stop();
		this.running = false;
		this.paused = false;
		this.syncMicCaptureState();
		this.send({ type: 'pause' });
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}

	async pause(): Promise<void> {
		if (this.fb) return this.fb.pause();
		if (!this.running || this.paused) return;
		this.paused = true;
		this.syncMicCaptureState();
		this.send({ type: 'pause' });
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (this.fb) return this.fb.resume();
		if (!this.worker || this.destroyed) return;
		this.paused = false;
		this.running = true;
		this.syncMicCaptureState();
		this.send({ type: 'run' });
		vibeBoxStore.setState(this.vmId, 'running');
	}

	// vibe-dev has no reset line yet, so reset goes back to the saved state the VM resumed from
	reset(): void {
		if (this.fb) return this.fb.reset();
		if (this.destroyed || !this.container) return;
		const gen = ++this.generation;
		this.running = false;
		this.stopWorker();
		void this.boot(gen).catch((err) => this.fail(err instanceof Error ? err.message : String(err)));
	}

	restart(): void {
		if (this.fb) return this.fb.restart();
		this.reset();
	}

	acpiShutdown(): void {
		if (this.fb) return this.fb.acpiShutdown();
		void this.stop();
	}

	focus(): void {
		if (this.fb) return this.fb.focus();
		this.container?.focus({ preventScroll: true });
	}

	async sendCtrlAltDel(): Promise<void> {
		if (this.fb) return this.fb.sendCtrlAltDel();
		this.sendBytes([0x1d, 0x38, 0xe0, 0x53, 0xe0, 0xd3, 0xb8, 0x9d]);
	}

	async sendCtrlAltBackspace(): Promise<void> {
		if (this.fb) return this.fb.sendCtrlAltBackspace();
		this.sendBytes([0x1d, 0x38, 0x0e, 0x8e, 0xb8, 0x9d]);
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (this.fb) return this.fb.sendScancodes(codes);
		this.sendBytes(codes);
	}

	async sendText(text: string): Promise<void> {
		if (this.fb) return this.fb.sendText(text);
		for (const ch of text) {
			const key = TEXT_KEYS.get(ch);
			if (!key) continue;
			const make = domCodeToPs2Scancodes(key.code, false);
			const brk = domCodeToPs2Scancodes(key.code, true);
			if (!make || !brk) continue;
			this.sendBytes(key.shift ? [0x2a, ...make, ...brk, 0xaa] : [...make, ...brk]);
		}
	}

	sendSerial(data: string): void {
		this.fb?.sendSerial?.(data);
	}

	getInstructionCounter(): number {
		if (this.fb) return this.fb.getInstructionCounter?.() ?? 0;
		return this.totalInstructions;
	}

	getHostPid(): number | null {
		return this.fb?.getHostPid?.() ?? null;
	}

	setKeyboardEnabled(enabled: boolean): void {
		if (this.fb) return this.fb.setKeyboardEnabled(enabled);
		this.keyboardEnabled = enabled;
		if (!enabled) this.releaseAllHeldKeys();
	}

	setMouseEnabled(enabled: boolean): void {
		if (this.fb) return this.fb.setMouseEnabled(enabled);
		this.mouseEnabled = enabled;
	}

	setMouseIntegration(enabled: boolean): void {
		if (this.fb) {
			this.fb.setMouseIntegration?.(enabled);
			return;
		}
		const locked = Boolean(this.canvas) && document.pointerLockElement === this.canvas;
		this.syncHostDomCursor(enabled && !locked);
	}

	lockMouse(): void {
		if (this.fb) return this.fb.lockMouse();
		const canvas = this.canvas;
		if (!canvas || typeof canvas.requestPointerLock !== 'function') return;
		if (document.pointerLockElement === canvas) return;
		try {
			const req = canvas.requestPointerLock as (options?: { unadjustedMovement?: boolean }) => Promise<void> | void;
			const res = req.call(canvas, { unadjustedMovement: true });
			if (res && typeof res.catch === 'function') {
				res.catch(() => {
					try {
						const fallback = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
						if (fallback && typeof fallback.catch === 'function') fallback.catch(() => undefined);
					} catch {
						// Pointer lock is optional; host-DOM pointer moves keep working without it.
					}
				});
			}
		} catch {
			try {
				const fallback = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
				if (fallback && typeof fallback.catch === 'function') fallback.catch(() => undefined);
			} catch {
				// Pointer lock is optional; host-DOM pointer moves keep working without it.
			}
		}
	}

	unlockMouse(): void {
		if (this.fb) return this.fb.unlockMouse?.();
		if (document.pointerLockElement === this.canvas) document.exitPointerLock();
	}

	isPointerLocked(): boolean {
		if (this.fb) return this.fb.isPointerLocked?.() ?? false;
		return Boolean(this.canvas) && document.pointerLockElement === this.canvas;
	}

	// vibe-dev's sound devices have no host output in the browser build yet; mute still gates mic capture
	setAudioMuted(muted: boolean): void {
		if (this.fb) return this.fb.setAudioMuted(muted);
		this.audioMuted = muted;
		this.syncMicCaptureState();
	}

	setCableConnected(connected: boolean): void {
		this.fb?.setCableConnected(connected);
	}

	async attachSecondaryDisk(slot: VmStorageSlot | null): Promise<void> {
		await this.fb?.attachSecondaryDisk?.(slot);
	}

	setFocused(focused: boolean): void {
		if (this.fb) {
			this.fb.setFocused(focused);
			return;
		}
		this.focused = focused;
		if (!focused) this.releaseAllHeldKeys();
	}

	setVisible(visible: boolean): void {
		this.fb?.setVisible(visible);
	}

	// the runtime sizes .vibebox-screen from getNativeDisplaySize and the canvas fills it
	setScale(mode: 'fit' | 'fill' | 'fixed', scale?: number): void {
		if (this.fb) return this.fb.setScale(mode, scale);
		requestAnimationFrame(() => this.placeOverlay());
	}

	// the host size the guest's EDID and dynamic VBE modes report (vibe_request_display_resize), as
	// the TS engine's request-display-resize
	requestGuestResize(width: number, height: number): void {
		const aligned = alignGuestDisplaySize(width, height);
		if (!aligned) return;
		this.pendingGuestResize = aligned;
		if (this.fb) {
			this.fb.requestGuestResize?.(aligned.width, aligned.height);
			return;
		}
		if (this.worker) {
			this.send({ type: 'displayResize', width: aligned.width, height: aligned.height });
		}
	}

	// nearest keeps guest pixels square; linear and crt both smooth (the 2D canvas has no CRT pass)
	setShaderMode(mode: 'nearest' | 'linear' | 'crt'): void {
		this.fb && (this.fb as { setShaderMode?: (m: string) => void }).setShaderMode?.(mode);
		if (this.canvas) this.canvas.style.imageRendering = mode === 'nearest' ? 'pixelated' : 'auto';
	}

	// Holds boot frames in the Rust worker while the page's Windows boot splash covers the VM,
	// releasing on desktop or BSOD identically to VibeDosSession.setSplashHold.
	setSplashHold(kind: WindowsBootSplashKind | null): void {
		this.splashHoldKind = kind;
		if (this.fb instanceof VibeDosSession) {
			this.fb.setSplashHold(kind);
			return;
		}
		if (this.worker) {
			this.send({ type: 'splashHold', kind });
		}
	}

	setSplashReleaseListener(listener: ((reason: VibeDosSplashReleaseReason) => void) | null): void {
		this.splashReleaseListener = listener;
		if (this.fb instanceof VibeDosSession) {
			this.fb.setSplashReleaseListener(listener);
		}
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		if (this.fb) return this.fb.getNativeDisplaySize();
		return { width: this.width, height: this.height, isGraphical: this.isGraphical };
	}

	getInstance(): unknown {
		if (this.fb) return this.fb.getInstance();
		return this.worker;
	}

	// which engine runs this VM now: 'rust', or 'ts' after a fallback
	getActiveEngine(): 'rust' | 'ts' {
		return this.fb ? 'ts' : 'rust';
	}

	// per-window canvases on or off (on by default; off leaves the single screen canvas, for A/B
	// measurements). Turning them on repaints every tile so the new canvases fill at once.
	setGuestWindowCanvases(enabled: boolean): void {
		if (enabled === this.windowCanvases) return;
		this.windowCanvases = enabled;
		if (!enabled) {
			this.layer?.clear();
			return;
		}
		this.layer?.update(this.lastWindows, this.width, this.height, this.canvas ?? undefined);
	}

	// frames with at least one changed tile painted since start (the perf overlay's guest fps)
	getPaintedFrames(): number {
		return this.paintedFrames;
	}

	// measurement: ms per full-screen conversion on the tile path and on the old full-frame path
	benchConversion(n = 30): Promise<Extract<RustWorkerEvent, { type: 'bench' }>> {
		const done = this.waitFor('bench') as Promise<Extract<RustWorkerEvent, { type: 'bench' }>>;
		this.send({ type: 'bench', n });
		return done;
	}

	// the cursor shown over the display ('none', 'default' or an image URL), for tests
	getCursorDescription(): string {
		return this.cursor.describe();
	}

	getRenderStats(): RustHostStats {
		return { ...this.host };
	}

	// the guest text screen, for tests and the debugger (refreshed twice a second)
	getTextScreen(): string {
		if (this.fb) return (this.fb as { getTextScreen?: () => string }).getTextScreen?.() ?? '';
		return this.text;
	}

	isRunning(): boolean {
		if (this.fb) return this.fb.isRunning();
		return this.running;
	}

	isPaused(): boolean {
		if (this.fb) return this.fb.isPaused();
		return this.paused;
	}

	isAudioMuted(): boolean {
		if (this.fb) return this.fb.isAudioMuted();
		return this.audioMuted;
	}

	isCableConnected(): boolean {
		return this.fb?.isCableConnected() ?? false;
	}

	isRemote(): boolean {
		return this.fb?.isRemote() ?? false;
	}

	capturePreview(): string | null {
		if (this.fb) return this.fb.capturePreview();
		if (!this.canvas || !this.worker) return this.lastPreview;
		// the preview keeps the guest resolution (the canvas is sized to the frame). Shrinking it
		// to 320 px wide here, then again into the manager's preview box, blurred 8pt guest text
		// twice; the img element does the one smooth downscale at the size it is shown
		this.lastPreview = this.canvas.toDataURL('image/png');
		return this.lastPreview;
	}

	captureScreenshot(): string | null {
		if (this.fb) return this.fb.captureScreenshot();
		if (!this.canvas || !this.worker) return this.lastScreenshot;
		this.lastScreenshot = this.canvas.toDataURL('image/png');
		return this.lastScreenshot;
	}

	// Seamless: the runtime keys the wallpaper out of requestSeamlessFrame's frames into its own
	// canvas (runtime.ts compositeSeamlessFrame), so the display canvas turns invisible but keeps
	// taking input, the guest window canvases stay on top, and the guest is asked for the size of
	// the vibeOS desktop (the browser window less the 26 px panel), as the TS session does.
	setSeamlessMode(enabled: boolean, onPointerNorm?: (normX: number, normY: number) => void): void {
		if (this.fb) return this.fb.setSeamlessMode?.(enabled, onPointerNorm);
		this.seamless = enabled;
		this.seamlessFrame = null;
		if (this.canvas) this.canvas.style.opacity = enabled ? '0' : '';
		if (this.overlay) this.overlay.style.display = enabled ? '' : this.windowCanvases ? '' : 'none';
		if (enabled) this.requestGuestResize(window.innerWidth, Math.max(200, window.innerHeight - 26));
	}

	// the display canvas read back once per painted frame; the same object until something changes,
	// which the runtime takes as "no new frame"
	requestSeamlessFrame(): { width: number; height: number; rgba: Uint8ClampedArray } | null {
		if (this.fb) return this.fb.requestSeamlessFrame?.() ?? null;
		if ((!this.seamless && this.paintedFrames === 0) || !this.ctx || !this.canvas || this.width <= 0 || this.height <= 0) return null;
		if (this.seamlessFrame && this.seamlessFrameAt === this.paintedFrames) return this.seamlessFrame;
		const img = this.ctx.getImageData(0, 0, this.width, this.height);
		this.seamlessFrame = { width: img.width, height: img.height, rgba: img.data };
		this.seamlessFrameAt = this.paintedFrames;
		return this.seamlessFrame;
	}

	async saveState(): Promise<ArrayBuffer> {
		if (this.fb) return this.fb.saveState();
		throw new Error('vibeDOS RS cannot save a running machine yet (vibe-dev restores VDS1 states but does not write them).');
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		if (this.fb) return this.fb.restoreState(buf);
		if (!this.worker) throw new Error('vibeDOS RS is not running');
		this.guestMicDemanded = false;
		this.micCapture.stop();
		this.paintedFrames = 0;
		if (this.splashHoldKind !== null) {
			this.send({ type: 'splashHold', kind: this.splashHoldKind });
		}
		const restored = this.waitFor('restored');
		this.send({ type: 'restore', vds: buf }, [buf]);
		await restored;
		this.running = true;
		this.paused = false;
		this.syncMicCaptureState();
		this.send({ type: 'run' });
		vibeBoxStore.setState(this.vmId, 'running');
	}

	async getLiveDiskInfo(): Promise<{ size: number; sectorSize: number; drive: number; readOnly: boolean } | null> {
		return (await this.fb?.getLiveDiskInfo?.()) ?? null;
	}

	async readLiveDisk(offset: number, length: number): Promise<Uint8Array> {
		if (this.fb?.readLiveDisk) return this.fb.readLiveDisk(offset, length);
		throw new Error('vibeDOS RS has no live disk access yet');
	}

	async writeLiveDisk(offset: number, data: Uint8Array): Promise<void> {
		if (this.fb?.writeLiveDisk) return this.fb.writeLiveDisk(offset, data);
		throw new Error('vibeDOS RS has no live disk access yet');
	}

	getStats(): VmSessionStats {
		if (this.fb) return this.fb.getStats();
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: Math.max(1, Math.min(32, Math.floor(this.config.cpuCount ?? 1))),
			engine: this.engine,
			net: { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 },
			diskReads: 0,
			diskWrites: 0,
		};
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.generation++;
		if (this.fb) {
			const fb = this.fb;
			this.fb = null;
			await fb.destroy();
			if (activeVmSessions.get(this.vmId) === this) activeVmSessions.delete(this.vmId);
			return;
		}
		this.running = false;
		this.paused = false;
		this.unlockMouse();
		this.detachDisplay();
		this.stopWorker();
		if (globalThis.__vibeboxRustStats) delete globalThis.__vibeboxRustStats[this.vmId];
		if (activeVmSessions.get(this.vmId) === this) activeVmSessions.delete(this.vmId);
		vibeBoxStore.setState(this.vmId, 'powered-off');
	}
}
