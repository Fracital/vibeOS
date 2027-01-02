// vibeDOS RS: the Rust engine for a vibeBox VM, and the default one. rust/crates/vibe-wasm (vibe-dev on
// vibe-cpu) is built by tooling/build-vibe-core-wasm.sh to public/vibedos-wasm/. The machine runs in
// a dedicated Worker (vibeRustWorker.ts) that restores the VM's VDS1 saved state, runs the guest and
// sends only the 64x64 tiles that changed, converted from guest VRAM by Rust; this module puts each
// tile on the runtime window's .vibebox-canvas and on the per-window canvases of GuestWindowLayer.
//
// A cross-origin isolated page gets vibe-core-mt.wasm, whose tile conversion runs on a pool of Web
// Workers over shared memory; otherwise vibe-core.wasm converts on the machine Worker alone.
//
// vibeDOS RS is the unconditional primary engine for vibeBox VMs. vibeRustEngine.ts runs
// exclusively on the Rust vibe-core WASM engine with zero VibeDosSession fallback.
import { assetUrl } from '../types';
import { getRelayUrl, isKnownRelay } from '../relayEndpoints';
import { isVextUrl } from '../vmDiskMount';
import { GuestWindowLayer } from './guestWindowLayer';
import { BrowserMicCapture } from './micCapture';
import { VmAudioPlayer } from './vmAudioPlayer';
import { RustCursor, hasVisibleCursorPixels } from './vibeRustCursor';
import { alignGuestDisplaySize } from './seamlessMode';
import { DEFAULT_WISP_RELAY, isVibeNativeHost, resolveEffectiveCpuCount, vibeBoxStore, type VmConfig, type VmStorageSlot } from './model';
import { activeVmSessions, type VmSession, type VmSessionCallbacks, type VmSessionStats } from './session';
import { createThrottledSnapshotProgress, fetchCachedSnapshotBytes, loadDiskSlotBytes } from './vibeDosBridge';
import { fetchPersistedSmallAsset } from './vmBootPrefetch';
import { PRIORITY_BLOCKING } from './vmAssetScheduler';
import { ensureVibeHotLoaded } from './core/vibeHot';
import { computePaintedVideoRect, mapClientToGuestCoords } from './core/mouseSync';
import { domCodeToPs2Scancodes, type GuestWindowInfo, type VibeDosSplashReleaseReason } from './vibeDosProtocol';
import {
	synthesizeVirtualFatDiskFromManifest,
	trySynthesizeBuiltinVirtualDisk,
	virtualFatManifestUrlFor,
	type VirtualFatManifest,
} from '../../dos/virtualFatDisk';
import type { WispNetStats } from '../../dos/wispNet';
import { VmKeyboardTracker, isEditableOrMenuTarget } from './keyboardShortcuts';
import type { WindowsBootSplashKind } from './osBootSplash';
import type { GuestHwndSyncEvent, RustRenderStats, RustWorkerEvent, RustWorkerRequest } from './vibeRustProtocol';
import { preloadEditionWasmModules } from './xpWasmAppRouter';

export function isFrameNearlyBlack(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number): boolean {
	if (w <= 0 || h <= 0) return true;
	const pixels = Math.min(w * h, rgba.byteLength >>> 2);
	if (pixels === 0) return true;
	const samples = Math.min(256, pixels);
	const step = Math.max(1, Math.floor(pixels / samples));
	let dark = 0;
	let total = 0;
	for (let i = 0; i < pixels; i += step) {
		const o = i * 4;
		if (rgba[o] <= 4 && rgba[o + 1] <= 4 && rgba[o + 2] <= 4) dark++;
		total++;
	}
	return total > 0 && dark * 100 >= total * 98;
}

export type VibeRustSessionCallbacks = VmSessionCallbacks & {
	onHwndSync?: (ev: GuestHwndSyncEvent) => void;
	onGuestWindows?: (windows: readonly GuestWindowInfo[]) => void;
};

function isWindowsGuest(config: Pick<VmConfig, 'osFamily' | 'presetKey'>): boolean {
	const fam = String(config.osFamily ?? '').toLowerCase();
	if (fam.startsWith('win')) return true;
	const key = String(config.presetKey ?? '').toLowerCase();
	return (
		key.includes('win101') ||
		key.includes('win203') ||
		key.includes('win30') ||
		key.includes('win31') ||
		key.includes('win95') ||
		key.includes('win98') ||
		key.includes('winme') ||
		key.includes('winnt') ||
		key.includes('win2k') ||
		key.includes('winxp') ||
		key.includes('tinyvista') ||
		key.includes('tiny7') ||
		key.includes('tiny81') ||
		key.includes('tiny10') ||
		key.includes('tiny11') ||
		key.includes('wince')
	);
}
import {
	HotResumeHandleTable,
	editionSlugForVm,
	loadEditionSnapshotJson,
	type HotResumeAppAllocation,
	type HotResumeTableSummary,
} from './winSnapshotResume';

type EngineWorkerRequest =
	| Exclude<RustWorkerRequest, { type: 'ack' | 'restore' | 'init' | 'invalidate' | 'pause' }>
	| (Extract<RustWorkerRequest, { type: 'init' }> & { epoch?: number })
	| { type: 'restore'; vds: ArrayBuffer; epoch?: number; initialResize?: { width: number; height: number } }
	| { type: 'invalidate'; epoch?: number }
	| { type: 'pause'; epoch?: number }
	| { type: 'ack'; seq?: number; epoch?: number; rects?: ArrayBuffer; pixels?: ArrayBuffer }
	| { type: 'splashHold'; kind: WindowsBootSplashKind | null }
	| { type: 'hostDomCursor'; active: boolean }
	| { type: 'mouseButton'; buttons: number }
	| { type: 'cursorEra'; set: string | null }
	| { type: 'windowPolling'; active: boolean }
	| { type: 'profilerSetEnabled'; enabled: boolean }
	| { type: 'profilerSetRecording'; recording: boolean }
	| { type: 'profilerReset' }
	| { type: 'profilerScanModules' }
	| { type: 'profilerPoll'; includeDebugger?: boolean; memAddr?: number | null }
	| { type: 'profilerBpAdd'; addr: number }
	| { type: 'profilerBpRemove'; addr: number }
	| { type: 'profilerBpClear' }
	| { type: 'profilerSetPaused'; paused: boolean };

type EngineFrameEvent = Extract<RustWorkerEvent, { type: 'frame' }> & { seq?: number; epoch?: number; isGraphical?: boolean };

type EngineWorkerEvent =
	| Exclude<RustWorkerEvent, { type: 'frame' }>
	| EngineFrameEvent
	| { type: 'screenSize'; width: number; height: number; isGraphical: boolean }
	| { type: 'splashRelease'; reason: VibeDosSplashReleaseReason }
	| { type: 'profilerData'; profileJson: string | null; debuggerJson: string | null; paused: boolean };

export const VIBE_CORE_WASM_URL = '/vibedos-wasm/vibe-core.wasm';
export const VIBE_CORE_MT_WASM_URL = '/vibedos-wasm/vibe-core-mt.wasm';

// PS/2 Set-1 scancode sequences for Win+<key> accelerators forwarded directly to the guest
// (LWin 0xE0 0x5B + key make + key break + LWin break 0xE0 0xDB) so the host OS/browser
// does not hijack Win+S (Search), Win+Shift+S (Screen Snip), Win+R (Run), Win+E (Explorer),
// Win+Tab (Task View), Win+D (Show Desktop), Win+L (Lock), Win+M (Minimize All),
// Win+X (Quick Link), Win+I (Settings), Win+Z (Snap Layouts), Win+V (Clipboard History),
// Win+. (Emoji Picker), Win+1..9 (Taskbar slots), or Win+Arrow (Aero Snap).
export function winMetaShortcutScancode(
	ev: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey'> & { shiftKey?: boolean }
): number[] | null {
	if (!ev.metaKey || ev.ctrlKey || ev.altKey) return null;
	if (ev.shiftKey) {
		if (ev.code === 'KeyS') {
			return [0xe0, 0x5b, 0x2a, 0x1f, 0x9f, 0xaa, 0xe0, 0xdb];
		}
		return null;
	}
	switch (ev.code) {
		case 'KeyS':
			return [0xe0, 0x5b, 0x1f, 0x9f, 0xe0, 0xdb];
		case 'KeyR':
			return [0xe0, 0x5b, 0x13, 0x93, 0xe0, 0xdb];
		case 'KeyE':
			return [0xe0, 0x5b, 0x12, 0x92, 0xe0, 0xdb];
		case 'Tab':
			return [0xe0, 0x5b, 0x0f, 0x8f, 0xe0, 0xdb];
		case 'KeyD':
			return [0xe0, 0x5b, 0x20, 0xa0, 0xe0, 0xdb];
		case 'KeyL':
			return [0xe0, 0x5b, 0x26, 0xa6, 0xe0, 0xdb];
		case 'KeyM':
			return [0xe0, 0x5b, 0x32, 0xb2, 0xe0, 0xdb];
		case 'KeyX':
			return [0xe0, 0x5b, 0x2d, 0xad, 0xe0, 0xdb];
		case 'KeyI':
			return [0xe0, 0x5b, 0x17, 0x97, 0xe0, 0xdb];
		case 'KeyZ':
			return [0xe0, 0x5b, 0x2c, 0xac, 0xe0, 0xdb];
		case 'KeyV':
			return [0xe0, 0x5b, 0x2f, 0xaf, 0xe0, 0xdb];
		case 'Period':
			return [0xe0, 0x5b, 0x34, 0xb4, 0xe0, 0xdb];
		case 'Digit1':
			return [0xe0, 0x5b, 0x02, 0x82, 0xe0, 0xdb];
		case 'Digit2':
			return [0xe0, 0x5b, 0x03, 0x83, 0xe0, 0xdb];
		case 'Digit3':
			return [0xe0, 0x5b, 0x04, 0x84, 0xe0, 0xdb];
		case 'Digit4':
			return [0xe0, 0x5b, 0x05, 0x85, 0xe0, 0xdb];
		case 'Digit5':
			return [0xe0, 0x5b, 0x06, 0x86, 0xe0, 0xdb];
		case 'Digit6':
			return [0xe0, 0x5b, 0x07, 0x87, 0xe0, 0xdb];
		case 'Digit7':
			return [0xe0, 0x5b, 0x08, 0x88, 0xe0, 0xdb];
		case 'Digit8':
			return [0xe0, 0x5b, 0x09, 0x89, 0xe0, 0xdb];
		case 'Digit9':
			return [0xe0, 0x5b, 0x0a, 0x8a, 0xe0, 0xdb];
		case 'ArrowLeft':
			return [0xe0, 0x5b, 0xe0, 0x4b, 0xe0, 0xcb, 0xe0, 0xdb];
		case 'ArrowRight':
			return [0xe0, 0x5b, 0xe0, 0x4d, 0xe0, 0xcd, 0xe0, 0xdb];
		case 'ArrowUp':
			return [0xe0, 0x5b, 0xe0, 0x48, 0xe0, 0xc8, 0xe0, 0xdb];
		case 'ArrowDown':
			return [0xe0, 0x5b, 0xe0, 0x50, 0xe0, 0xd0, 0xe0, 0xdb];
		default:
			return null;
	}
}

// PS/2 Set-1 scancode sequence for Alt+Space (active window System Menu):
// LAlt make (0x38) + Space make (0x39) + Space break (0xB9) + LAlt break (0xB8).
export function altSpaceShortcutScancode(
	ev: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey'> & { shiftKey?: boolean }
): number[] | null {
	if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.code === 'Space') {
		return [0x38, 0x39, 0xb9, 0xb8];
	}
	return null;
}

// PS/2 Set-1 scancode sequence for Ctrl+Shift+Escape (Task Manager):
// LCtrl make (0x1D) + LShift make (0x2A) + Esc make (0x01) + Esc break (0x81) + LShift break (0xAA) + LCtrl break (0x9D).
export function ctrlShiftEscShortcutScancode(
	ev: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>
): number[] | null {
	if (ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && ev.code === 'Escape') {
		return [0x1d, 0x2a, 0x01, 0x81, 0xaa, 0x9d];
	}
	return null;
}

// PS/2 Set-1 scancode sequence for PrintScreen (VK_SNAPSHOT: 0xE0 0x37 make, 0xE0 0xB7 break),
// including Alt+PrintScreen (active window capture) and Win+PrintScreen (full screenshot).
export function printScreenShortcutScancode(
	ev: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>
): number[] | null {
	if (ev.code !== 'PrintScreen' || ev.ctrlKey || ev.shiftKey) return null;
	if (ev.altKey && !ev.metaKey) {
		return [0x38, 0xe0, 0x37, 0xe0, 0xb7, 0xb8];
	}
	if (ev.metaKey && !ev.altKey) {
		return [0xe0, 0x5b, 0xe0, 0x37, 0xe0, 0xb7, 0xe0, 0xdb];
	}
	if (!ev.altKey && !ev.metaKey) {
		return [0xe0, 0x37, 0xe0, 0xb7];
	}
	return null;
}

export interface NativeSnapshotController {
	saveNativeSnapshot(): Uint8Array | null;
	restoreNativeSnapshot(bytes: Uint8Array): boolean;
	persistNativeSnapshot?(): Promise<boolean>;
	restorePersistedNativeSnapshot?(): Promise<boolean>;
	clearPersistedNativeSnapshot?(): Promise<boolean>;
	exportNativeSnapshotBlob?(): Blob | null;
	importNativeSnapshotBuffer?(buf: ArrayBuffer | Uint8Array): boolean;
}

// wasm32 Vec capacity ceiling (isize::MAX == 2 GiB - 1 == 2047 MiB).
export const WASM32_MAX_GUEST_RAM_MB = 2047;

// Presets whose VDS1 snapshot RAM exceeds wasm32 isize::MAX in vibe-core.wasm.
// tiny81 and tiny11 now run at 2047 MB in tinyPresets.ts, fitting within wasm32 isize::MAX.
export const RUST_FALLBACK_PRESETS: ReadonlyMap<string, string> = new Map<string, string>();

// Matches spurious NTVDM / 16-bit MS-DOS Subsystem / WOWEXEC helper console windows
// that early Windows NT/2000/XP can spawn transiently when executing 16-bit code.
const NTVDM_TITLE_RE =
	/\b(?:ntvdm(?:\.exe)?|16[- ]?bit\s+ms-dos\s+subsystem|ms-dos\s+subsystem|wowexec(?:\.exe)?|dosx(?:\.exe)?|krnl[23]86(?:\.exe)?|ntvdm\s+console|hidden\s+console)\b/i;
const NTVDM_CLASS_RE = /^(?:ntvdm(?:window)?|vdm|wowexec|winoldap)$/i;

export function isSpuriousNtvdmWindow(w: Pick<GuestWindowInfo, 'title' | 'className'>): boolean {
	const title = (w.title || '').trim();
	const cls = (w.className || '').trim();
	if (NTVDM_CLASS_RE.test(cls)) return true;
	if (title && NTVDM_TITLE_RE.test(title)) return true;
	return false;
}

export function filterGuestWindows(windows: readonly GuestWindowInfo[]): GuestWindowInfo[] {
	if (windows.length === 0) return [];
	const blocked = new Set<number>();
	for (const w of windows) {
		if (isSpuriousNtvdmWindow(w)) {
			blocked.add(w.hwnd);
		}
	}
	if (blocked.size === 0) return windows as GuestWindowInfo[];
	// Propagate suppression to child and owned popups of any NTVDM helper window.
	let changed = true;
	while (changed) {
		changed = false;
		for (const w of windows) {
			if (blocked.has(w.hwnd)) continue;
			if ((w.parent && blocked.has(w.parent)) || (w.owner && blocked.has(w.owner))) {
				blocked.add(w.hwnd);
				changed = true;
			}
		}
	}
	return windows.filter((w) => !blocked.has(w.hwnd));
}

// Returns true for guest families where Rust cursor suppression is explicitly disabled
// (WinCE and ReactOS in vibeRustWorker.ts shouldDisableRustCursorSuppression) so the browser
// hides its host DOM cursor and never renders a duplicate disconnected arrow on top of the
// guest software cursor. All other Windows editions return false because vibeBox blanks their
// guest cursors directly in RAM (Win16/9x/NT4/2k/XP/7-11).
export function guestDrawsSoftwareCursorByDefault(_config: Pick<VmConfig, 'osFamily' | 'presetKey'>): boolean {
	// Keep the zero-lag host DOM cursor visible outside Pointer Lock across all editions.
	return false;
}

// Why this VM cannot run on browser vibe-core.wasm yet, or null when Rust runs it directly.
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
		return 'partfile-streamed remote disk runs on the legacy TypeScript engine';
	}
	// On 64-bit vibeDOS Native there is no wasm32 isize::MAX 2047 MB memory ceiling.
	if (isVibeNativeHost()) return null;
	// localStorage vibebox.rustEngine.force = 1 bypasses the wasm32 memory guard for testing.
	let forced = false;
	try {
		forced = localStorage.getItem('vibebox.rustEngine.force') === '1';
	} catch {
		// storage blocked: guard applies
	}
	if (forced) return null;
	const preset = vm.presetKey ? RUST_FALLBACK_PRESETS.get(vm.presetKey) : undefined;
	if (preset) return preset;
	if (!vm.presetKey && vm.memoryMb > WASM32_MAX_GUEST_RAM_MB) {
		return `${vm.memoryMb} MB guest RAM exceeds wasm32 isize::MAX (${WASM32_MAX_GUEST_RAM_MB} MB) in vibe-core.wasm`;
	}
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

// Pool Workers for tile conversion and background host work: cap at 4 so startup does not
// stall spawning 15-31 workers on high-core machines.
function poolThreads(): number {
	const forced = Number((globalThis as { __vibeRustPoolThreads?: number }).__vibeRustPoolThreads);
	if (forced >= 1) return Math.floor(forced);
	const cores = navigator.hardwareConcurrency || 4;
	return Math.min(4, Math.max(1, cores - 1));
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
	audioActive: boolean;
}

// Unified engine telemetry snapshot shared across runtime overlays, perf probes, and hot-resume sync.
export interface RustEngineTelemetry {
	vmId: string;
	engine: 'rust';
	running: boolean;
	paused: boolean;
	startedAt: number | null;
	uptimeMs: number;
	memoryMb: number;
	cpuCount: number;
	width: number;
	height: number;
	isGraphical: boolean;
	paintedFrames: number;
	totalInstructions: number;
	hostFps: number;
	paintMs: number;
	tilesPerFrame: number;
	guestWindows: number;
	diskReads: number;
	diskWrites: number;
	streamedPacks: number;
	streamedBytes: number;
	audioActive: boolean;
	render: RustRenderStats | null;
	hotResume: HotResumeTableSummary | null;
	updatedAt: number;
}

function createInitialHostStats(): RustHostStats {
	return {
		render: null,
		hostFps: 0,
		paintMs: 0,
		tilesPerFrame: 0,
		guestWindows: 0,
		streamedPacks: 0,
		streamedBytes: 0,
		mouseReporting: false,
		kernelMouse: null,
		wheel: null,
		inputState: 0,
		inputState2: 0,
		inputState3: 0,
		audioActive: false,
	};
}

function formatGuestHwndHex(hwnd: number): string {
	return '0x' + (hwnd >>> 0).toString(16).padStart(8, '0');
}

type DiskPart = { type: 'diskVext'; drive: number; map: ArrayBuffer } | { type: 'diskWhole'; drive: number; bytes: ArrayBuffer };

// a streamed (.vext) disk sends only its extent map: the worker fetches packs as the guest reads;
// small extras disks synthesize their FAT12/FAT16 volume in memory from loose files or a manifest
async function loadRustDisk(
	slot: VmStorageSlot | undefined,
	drive: number,
	signal: AbortSignal,
	onProgress: (label: string, fraction: number) => void
): Promise<DiskPart | null> {
	const builtinVirtual = trySynthesizeBuiltinVirtualDisk(slot?.url);
	if (builtinVirtual) {
		onProgress(`Synthesizing ${slot?.label || 'virtual FAT disk'}...`, 0.9);
		const whole =
			builtinVirtual.byteOffset === 0 && builtinVirtual.byteLength === builtinVirtual.buffer.byteLength
				? (builtinVirtual.buffer as ArrayBuffer)
				: (builtinVirtual.slice().buffer as ArrayBuffer);
		return { type: 'diskWhole', drive, bytes: whole };
	}
	const manifestUrl = virtualFatManifestUrlFor(slot?.url);
	if (manifestUrl) {
		try {
			onProgress(`Synthesizing ${slot?.label || manifestUrl}...`, 0.3);
			const manifestBytes = await fetchPersistedSmallAsset(assetUrl(manifestUrl), PRIORITY_BLOCKING, signal);
			const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as VirtualFatManifest;
			const synth = await synthesizeVirtualFatDiskFromManifest(manifest, (url) =>
				fetchPersistedSmallAsset(assetUrl(url), PRIORITY_BLOCKING, signal)
			);
			const whole =
				synth.byteOffset === 0 && synth.byteLength === synth.buffer.byteLength
					? (synth.buffer as ArrayBuffer)
					: (synth.slice().buffer as ArrayBuffer);
			onProgress(`Synthesized ${slot?.label || manifestUrl}`, 1);
			return { type: 'diskWhole', drive, bytes: whole };
		} catch {
			// Fall back to static disk image if manifest is unavailable
		}
	}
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
	// per VM id, unified engine telemetry snapshot (host + worker render + disk + hot-resume state)
	var __vibeboxEngineTelemetry: Record<string, RustEngineTelemetry> | undefined;
	// active Windows hot-resume handle summary synchronized with winSnapshotResume
	var __vibeosHotResumeState: HotResumeTableSummary | null | undefined;
}

const VLAN_IP_PREFIX = 0x0a000200; // 10.0.2.0
const VLAN_IP_FIRST_HOST = 15; // 10.0.2.15
const VLAN_IP_LAST_HOST = 254; // 10.0.2.254
const allocatedGuestIps = new Set<number>();

function allocateGuestIp(): number {
	for (let host = VLAN_IP_FIRST_HOST; host <= VLAN_IP_LAST_HOST; host++) {
		const candidate = (VLAN_IP_PREFIX | host) >>> 0;
		if (!allocatedGuestIps.has(candidate)) {
			allocatedGuestIps.add(candidate);
			return candidate;
		}
	}
	return (VLAN_IP_PREFIX | VLAN_IP_FIRST_HOST) >>> 0;
}

function releaseGuestIp(ip: number | null): void {
	if (ip !== null) {
		allocatedGuestIps.delete(ip >>> 0);
	}
}

export class VibeRustSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;

	private worker: Worker | null = null;
	private bootAbort: AbortController | null = null;
	private waiters: { type: EngineWorkerEvent['type']; resolve: (ev: EngineWorkerEvent) => void; reject: (err: Error) => void }[] = [];
	private callbacks: VibeRustSessionCallbacks = {};
	private container: HTMLElement | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private gl: WebGL2RenderingContext | null = null;
	private glProgram: WebGLProgram | null = null;
	private glVertShader: WebGLShader | null = null;
	private glFragShader: WebGLShader | null = null;
	private glTexture: WebGLTexture | null = null;
	private glTexWidth = 0;
	private glTexHeight = 0;
	private glDisabled = false;
	private glContextLostHandler: ((ev: Event) => void) | null = null;
	private glCanvas: HTMLCanvasElement | null = null;
	private overlay: HTMLDivElement | null = null;
	private canvasRect: DOMRect | null = null;
	private cachedFitMode: 'contain' | 'fill' | null = null;
	private layer: GuestWindowLayer | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private cleanup: (() => void)[] = [];
	private generation = 0;
	private running = false;
	private paused = false;
	private stateOpInFlight: 'save' | 'restore' | null = null;
	private focused = true;
	private destroyed = false;
	private keyboardEnabled = true;
	private readonly keyTracker = new VmKeyboardTracker();
	private mouseEnabled = true;
	private audioMuted = true;
	private cableConnected = true;
	private readonly audioPlayer: VmAudioPlayer;
	private guestMicDemanded = false;
	private readonly micCapture: BrowserMicCapture;
	private startedAt: number | null = null;
	private width = 720;
	private height = 400;
	private isGraphical = false;
	private splashHoldKind: WindowsBootSplashKind | null = null;
	private splashReleaseListener: ((reason: VibeDosSplashReleaseReason) => void) | null = null;
	private lastProfileJson: string | null = null;
	private lastDebuggerJson: string | null = null;
	private profilerPaused = false;
	private profilerListener: ((data: { profileJson: string | null; debuggerJson: string | null; paused: boolean }) => void) | null = null;
	private buttons = 0;
	private totalInstructions = 0;
	private text = '';
	private lastPreview: string | null = null;
	private lastScreenshot: string | null = null;
	private host: RustHostStats = createInitialHostStats();
	private paintWindow = { frames: 0, ms: 0, tiles: 0, since: performance.now() };
	private paintedFrames = 0;
	private diskReads = 0;
	private diskWrites = 0;
	private netStats: WispNetStats | null = null;
	private guestIp: number | null = null;
	private hotResumeTable: HotResumeHandleTable | null = null;
	private hotResumeHydrationSeq = 0;
	private readonly syncedGuestHwnds = new Set<number>();
	private lastPublishedHotResume: HotResumeTableSummary | null = null;
	private seamless = false;
	private seamlessFrame: { width: number; height: number; rgba: Uint8ClampedArray } | null = null;
	private seamlessFrameAt = -1;
	private readonly cursor: RustCursor;
	private mouseIntegration = true;
	private hostDomCursorActive = true;
	private canPasteHostToGuest: (() => boolean) | null = null;
	private lastCursorSet: string | null = null;
	private lastCursorName = 'arrow';
	private lastPointerClient: { clientX: number; clientY: number } | null = null;
	private syncPointerAfterRestore: (() => void) | null = null;
	private resetLastSentPointer: (() => void) | null = null;
	private frameEpoch = 0;
	// one canvas per guest top-level window over the screen canvas, enabled only in seamless mode
	private windowCanvases = false;
	private lastWindows: GuestWindowInfo[] = [];
	private backingPoolBuf: ArrayBuffer | null = null;
	private backingImage: ImageData | null = null;
	private backingBytes: Uint8Array | null = null;
	private backingU32: Uint32Array | null = null;
	private haveNonBlackFrame = false;
	private blackFrameSince = 0;
	private static readonly BLACK_FRAME_GRACE_MS = 5000;
	private dirtyMinX = 0;
	private dirtyMinY = 0;
	private dirtyMaxX = 0;
	private dirtyMaxY = 0;
	private hasDirty = false;
	private dirtyRects: Array<{ x: number; y: number; w: number; h: number }> = [];
	private dirtyRectsOverflow = false;
	private presentRafId: number | null = null;
	// the first frame reports its size even when it matches the 720x400 default
	private sized = false;
	private shaderMode: 'nearest' | 'linear' | 'crt' = 'nearest';
	private pendingGuestResize: { width: number; height: number } | null = null;

	constructor(config: VmConfig) {
		this.vmId = config.id;
		this.config = config;
		this.audioMuted = !config.audioEnabled;
		this.audioPlayer = new VmAudioPlayer();
		this.audioPlayer.setMuted(this.audioMuted);
		this.micCapture = new BrowserMicCapture({
			onPcm: (samples, sampleRate) => {
				if (!this.worker || !this.running || this.paused || this.audioMuted || this.destroyed) return;
				this.send({ type: 'micPcm', samples, sampleRate }, [samples.buffer]);
			},
		});
		const winGuest = isWindowsGuest(config);
		const guestDrawsCursor = guestDrawsSoftwareCursorByDefault(config);
		this.cursor = new RustCursor(
			() => this.canvas,
			winGuest && !guestDrawsCursor,
			/^(win7|win81|win10|win11)$/.test(config.osFamily),
			guestDrawsCursor
		);
		this.lastCursorSet = this.defaultCursorSet();
		if (!rustEngineFallbackReason(config)) {
			void prewarmRustWasm();
		}
	}

	private defaultCursorSet(): string | null {
		if (!isWindowsGuest(this.config)) return null;
		const fam = this.config.osFamily;
		if (fam === 'dos') return null;
		const key = (this.config.presetKey ?? '').toLowerCase();
		if (key.includes('reactos')) return null;
		if (key.includes('wince')) return 'win9x';
		if (fam === 'win11' || fam === 'win10' || fam === 'win81' || fam === 'win7') return fam;
		if (key.includes('winnt31') || key.includes('winnt35')) return 'nt35';
		if (key.includes('winnt4')) return 'nt4';
		if (fam === 'win2k') return 'win2k';
		if (fam === 'win31') return 'win31';
		if (fam === 'win95' || fam === 'win98') return 'win9x';
		if (key.includes('win101') || key.includes('win203') || key.includes('win30') || key.includes('win31')) return 'win31';
		if (key.includes('win95') || key.includes('win98') || key.includes('winme')) return 'win9x';
		return 'xp';
	}

	private cursorIconSet(set: string): string {
		return set === 'nt35' ? 'nt4' : set;
	}

	private syncHostDomCursor(active: boolean): void {
		this.hostDomCursorActive = active;
		this.cursor.setAllowHidden(!active);
		if (this.worker) this.send({ type: 'hostDomCursor', active });
		if (this.cursor.isGuestDrawsCursor()) {
			this.cursor.refresh();
			return;
		}
		if (active && isWindowsGuest(this.config) && !this.cursor.hasKnownCursor()) {
			const set = this.lastCursorSet ?? this.defaultCursorSet();
			if (set) this.cursor.shape(this.cursorIconSet(set), this.lastCursorName || 'arrow', false);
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

	async start(screenContainer: HTMLElement, callbacks: VibeRustSessionCallbacks = {}, options?: { cold?: boolean }): Promise<void> {
		this.callbacks = callbacks;
		this.container = screenContainer;
		this.destroyed = false;
		const reason = rustEngineFallbackReason(this.config, options);
		if (reason) {
			this.fail(reason);
			return;
		}
		const gen = ++this.generation;
		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.attachDisplay(screenContainer);
		try {
			await this.boot(gen);
		} catch (err) {
			if (gen !== this.generation || this.destroyed) return;
			const msg = err instanceof Error ? err.message : String(err);
			this.fail(`the Rust machine failed to start: ${msg}`);
		}
	}

	private isNetEnabled(): boolean {
		const adapters = this.config.adapters;
		if (!Array.isArray(adapters) || adapters.length === 0) return true;
		return adapters.some((a) => a.enabled && a.attachment !== 'none' && a.cableConnected !== false);
	}

	private resolveWispUrl(): string {
		const adapters = this.config.adapters;
		const active = Array.isArray(adapters)
			? adapters.find((a) => a.enabled && a.attachment !== 'none' && a.cableConnected !== false)
			: undefined;
		const custom = active?.relayUrl?.trim();
		if (custom && custom !== DEFAULT_WISP_RELAY && !isKnownRelay(custom) && /^wss?:\/\/\S+$/i.test(custom)) {
			return custom;
		}
		return getRelayUrl();
	}

	private ensureGuestIp(): number {
		if (this.guestIp === null) {
			this.guestIp = allocateGuestIp();
		}
		return this.guestIp;
	}

	private releaseSessionGuestIp(): void {
		releaseGuestIp(this.guestIp);
		this.guestIp = null;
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
		this.resetTelemetry();
		void this.hydrateHotResumeTable(gen);
		void preloadEditionWasmModules(
			this.config.presetKey || this.config.id || this.config.osFamily,
			abort.signal,
			8,
			{ skipCoreShared: Boolean(this.config.stateImageUrl) }
		);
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
			const netEnabled = this.isNetEnabled();
			this.cableConnected = netEnabled;
			const guestIp = netEnabled ? this.ensureGuestIp() : undefined;
			if (!netEnabled) this.releaseSessionGuestIp();
			this.send({
				type: 'init',
				module,
				threads: want,
				ramMb: this.config.memoryMb,
				cpuCount: resolveEffectiveCpuCount(this.config),
				wispUrl: this.resolveWispUrl(),
				guestIp,
				guestName: this.config.name,
				netEnabled,
				epoch: this.nextFrameEpoch(),
			});
			return (await ready) as Extract<EngineWorkerEvent, { type: 'ready' }>;
		});

		let snapshotSettled = false;
		const emitSnapshotProgress = createThrottledSnapshotProgress(
			(label, f) => {
				if (gen === this.generation && !this.destroyed && !abort.signal.aborted && !snapshotSettled) {
					progress(label, f);
				}
			},
			0.05,
			0.8
		);
		const statePromise = fetchCachedSnapshotBytes(
			this.config.stateImageUrl!,
			abort.signal,
			emitSnapshotProgress
		).finally(() => {
			snapshotSettled = true;
		});
		const fdaPromise = loadRustDisk(this.config.storage.fda, 0x00, abort.signal, (l, f) => progress(l, 0.1 + f * 0.4));
		const hdaPromise = loadRustDisk(this.config.storage.hda, 0x80, abort.signal, (l, f) => progress(l, 0.1 + f * 0.6));
		const cdromPromise = loadRustDisk(this.config.storage.cdrom, 0xe0, abort.signal, () => {}).catch(() => null);
		const [r, stateBuf, fda, hda, cdrom] = await Promise.all([readyPromise, statePromise, fdaPromise, hdaPromise, cdromPromise]);
		if (gen !== this.generation || this.destroyed || !r) return;
		if (!stateBuf) throw new Error(`saved state ${this.config.stateImageUrl} could not be fetched`);

		console.info(`vibeDOS RS: ${this.config.name} on ${r.threaded ? `vibe-core-mt.wasm, ${r.threads} tile threads` : 'vibe-core.wasm, 1 thread'}`);
		this.send({ type: 'cursorEra', set: this.defaultCursorSet() });
		this.send({ type: 'hostDomCursor', active: this.hostDomCursorActive });
		this.send({ type: 'windowPolling', active: this.seamless || isWindowsGuest(this.config) });
		this.send({ type: 'audioMuted', muted: this.audioMuted });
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
		const initialResize = this.pendingGuestResize ?? undefined;
		if (initialResize) {
			this.pendingGuestResize = null;
		}
		// Transfer the snapshot buffer zero-copy into the worker; compressed .vds.br decodes off-thread via vibe-hot.wasm.
		const restoreEpoch = this.nextFrameEpoch();
		this.send(
			initialResize
				? { type: 'restore', vds: stateBuf, epoch: restoreEpoch, initialResize }
				: { type: 'restore', vds: stateBuf, epoch: restoreEpoch },
			[stateBuf]
		);
		await restored;
		if (gen !== this.generation || this.destroyed) return;
		if (this.pendingGuestResize) {
			const pending = this.pendingGuestResize;
			this.pendingGuestResize = null;
			this.send({ type: 'displayResize', width: pending.width, height: pending.height });
		}
		this.startedAt = Date.now();
		this.running = true;
		this.paused = false;
		this.syncPointerAfterRestore?.();
		this.syncMicCaptureState();
		this.publishStats(false);
		this.send({ type: 'run' });
		progress('Running', 1);
		cb.onReady?.();
	}

	private nextFrameEpoch(): number {
		return ++this.frameEpoch;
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
			case 'screenSize': {
				const resChanged = !this.sized || ev.width !== this.width || ev.height !== this.height;
				const sizeChanged = resChanged || ev.isGraphical !== this.isGraphical;
				if (sizeChanged && ev.width > 0 && ev.height > 0) {
					this.sized = true;
					this.width = ev.width;
					this.height = ev.height;
					this.isGraphical = ev.isGraphical;
					if (resChanged) {
						this.resetLastSentPointer?.();
					}
					this.placeOverlay();
					this.callbacks.onScreenSize?.(ev.width, ev.height, this.isGraphical);
				}
				break;
			}
			case 'splashRelease':
				this.splashHoldKind = null;
				this.splashReleaseListener?.(ev.reason);
				break;
			case 'profilerData':
				this.lastProfileJson = ev.profileJson;
				this.lastDebuggerJson = ev.debuggerJson;
				this.profilerPaused = ev.paused;
				this.profilerListener?.({
					profileJson: ev.profileJson,
					debuggerJson: ev.debuggerJson,
					paused: ev.paused,
				});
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
				if (ev.net) {
					if (this.netStats) {
						if (ev.net.framesFromGuest > this.netStats.framesFromGuest) this.callbacks.onNetActivity?.('tx');
						if (ev.net.framesToGuest > this.netStats.framesToGuest) this.callbacks.onNetActivity?.('rx');
					}
					this.netStats = ev.net;
				}
				this.publishStats();
				break;
			case 'windows': {
				const filtered = filterGuestWindows(ev.windows);
				this.host.guestWindows = filtered.filter((w) => w.depth === 0 && w.visible && !w.minimized).length;
				this.lastWindows = filtered;
				if (this.windowCanvases) {
					this.layer?.update(filtered, this.width, this.height, this.canvas ?? undefined);
					this.placeOverlay();
				}
				if (this.syncGuestWindowsIntoHotResumeTable(filtered)) {
					this.publishHotResumeState();
				}
				this.callbacks.onGuestWindows?.(filtered);
				this.publishStats(false);
				break;
			}
			case 'cursorGuestOwned':
				// Outside Pointer Lock, keep the instant host DOM cursor active instead of hiding
				// the page cursor behind an unaccelerated guest framebuffer cursor.
				this.cursor.setGuestDrawsCursor(this.hostDomCursorActive ? false : ev.active);
				break;
			case 'hostLaunchApp':
				this.callbacks.onHostLaunchApp?.(ev.appId);
				break;
			case 'hwndSync':
				this.callbacks.onHwndSync?.(ev.event);
				break;
			case 'http-proxy-request':
				void this.handleHttpProxyRequest(ev, worker);
				break;
			case 'cursorShape': {
				this.cursor.setGuestDrawsCursor(false);
				const set = ev.set || this.lastCursorSet || this.defaultCursorSet();
				const name = ev.name || this.lastCursorName || 'arrow';
				if (set) {
					this.lastCursorSet = set;
					if (ev.name) this.lastCursorName = ev.name;
					// Never hide the host DOM cursor while outside Pointer Lock (prevents XP
					// SPI_SETMOUSEVANISH / transient gCursorLevel < 0 from making the mouse invisible).
					const hidden = !this.hostDomCursorActive && ev.hidden;
					this.cursor.shape(this.cursorIconSet(set), name, hidden);
				}
				break;
			}
			case 'cursorImage':
				// Never clear to host vibeOS cursor on transient null or all-transparent Win16 frames.
				if (ev.rgba && ev.width > 0 && ev.height > 0 && hasVisibleCursorPixels(ev.rgba)) {
					this.cursor.setGuestDrawsCursor(false);
					this.cursor.image(ev.id, ev.width, ev.height, ev.hotX, ev.hotY, ev.rgba);
				}
				break;
			case 'diskFetch': {
				this.host.streamedPacks += ev.packs;
				this.host.streamedBytes += ev.bytes;
				this.diskReads += Math.max(1, ev.packs);
				const driveKind: 'fd' | 'cd' | 'hd' = ev.drive === 0x00 ? 'fd' : ev.drive === 0xe0 ? 'cd' : 'hd';
				this.callbacks.onDiskActivity?.(driveKind, 'read');
				this.publishStats(false);
				break;
			}
			case 'micDemand':
				this.guestMicDemanded = ev.active;
				this.syncMicCaptureState();
				break;
			case 'audioPcm':
				if (!this.audioMuted && !this.paused && !this.destroyed) {
					this.audioPlayer.enqueueBuffer(ev.pcm, ev.sampleRate, 'f32');
				}
				break;
		}
	}

	private resetTelemetry(): void {
		this.totalInstructions = 0;
		this.text = '';
		this.diskReads = 0;
		this.diskWrites = 0;
		this.netStats = null;
		this.paintedFrames = 0;
		this.lastWindows = [];
		this.host = createInitialHostStats();
		this.paintWindow = { frames: 0, ms: 0, tiles: 0, since: performance.now() };
	}

	private pauseTelemetryCounters(): void {
		this.host.hostFps = 0;
		this.host.paintMs = 0;
		this.host.tilesPerFrame = 0;
		this.paintWindow = { frames: 0, ms: 0, tiles: 0, since: performance.now() };
		this.publishStats(false);
	}

	private resolveHotResumeEditionSlug(): string | null {
		return editionSlugForVm(`${this.config.presetKey ?? ''} ${this.config.osFamily ?? ''} ${this.vmId} ${this.config.name}`);
	}

	private publishHotResumeState(): void {
		const summary = this.hotResumeTable ? this.hotResumeTable.toSummary() : null;
		this.lastPublishedHotResume = summary;
		globalThis.__vibeosHotResumeState = summary;
	}

	private clearHotResumeState(): void {
		this.hotResumeHydrationSeq++;
		this.syncedGuestHwnds.clear();
		if (this.hotResumeTable || this.lastPublishedHotResume !== null) {
			this.hotResumeTable = null;
			if (globalThis.__vibeosHotResumeState === this.lastPublishedHotResume) {
				delete globalThis.__vibeosHotResumeState;
			}
			this.lastPublishedHotResume = null;
		}
	}

	private async hydrateHotResumeTable(gen: number): Promise<HotResumeHandleTable | null> {
		const seq = ++this.hotResumeHydrationSeq;
		const slug = this.resolveHotResumeEditionSlug();
		if (!slug) {
			this.clearHotResumeState();
			return null;
		}
		const snapshot = await loadEditionSnapshotJson(slug);
		if (this.destroyed || gen !== this.generation || seq !== this.hotResumeHydrationSeq || !snapshot) {
			return null;
		}
		this.hotResumeTable = new HotResumeHandleTable(snapshot);
		this.syncedGuestHwnds.clear();
		if (this.lastWindows.length > 0) {
			this.syncGuestWindowsIntoHotResumeTable(this.lastWindows);
		}
		this.publishHotResumeState();
		this.publishStats(false);
		return this.hotResumeTable;
	}

	private syncGuestWindowsIntoHotResumeTable(windows: readonly GuestWindowInfo[]): boolean {
		const table = this.hotResumeTable;
		if (!table) return false;
		let changed = false;
		for (const w of windows) {
			if (!w.hwnd || w.hwnd <= 0 || this.syncedGuestHwnds.has(w.hwnd)) continue;
			const hwndHex = formatGuestHwndHex(w.hwnd);
			if (table.getWindowByHwnd(hwndHex)) {
				this.syncedGuestHwnds.add(w.hwnd);
				continue;
			}
			if (w.depth === 0 && w.visible && !w.minimized) {
				const parentHex = w.parent > 0 ? formatGuestHwndHex(w.parent) : '0x00000000';
				table.allocateNextHwnd(
					w.className || 'VibeGuestWindow',
					w.title || '',
					parentHex,
					{ x: w.x, y: w.y, w: Math.max(1, w.width), h: Math.max(1, w.height) }
				);
				this.syncedGuestHwnds.add(w.hwnd);
				changed = true;
			}
		}
		return changed;
	}

	private buildEngineTelemetry(now = Date.now()): RustEngineTelemetry {
		return {
			vmId: this.vmId,
			engine: 'rust',
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Math.max(0, now - this.startedAt) : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: Math.max(1, Math.min(32, Math.floor(this.config.cpuCount ?? 1))),
			width: this.width,
			height: this.height,
			isGraphical: this.isGraphical,
			paintedFrames: this.paintedFrames,
			totalInstructions: this.totalInstructions,
			hostFps: this.host.hostFps,
			paintMs: this.host.paintMs,
			tilesPerFrame: this.host.tilesPerFrame,
			guestWindows: this.host.guestWindows,
			diskReads: this.diskReads,
			diskWrites: this.diskWrites,
			streamedPacks: this.host.streamedPacks,
			streamedBytes: this.host.streamedBytes,
			audioActive: this.audioPlayer.isPlaying(),
			render: this.host.render ? { ...this.host.render } : null,
			hotResume: this.hotResumeTable ? this.hotResumeTable.toSummary() : null,
			updatedAt: now,
		};
	}

	private publishStats(updatePaintWindow = true): void {
		if (updatePaintWindow) {
			const now = performance.now();
			const w = this.paintWindow;
			const span = now - w.since;
			if (span > 0) {
				this.host.hostFps = (w.frames * 1000) / span;
				this.host.paintMs = w.frames ? w.ms / w.frames : 0;
				this.host.tilesPerFrame = w.frames ? w.tiles / w.frames : 0;
			}
			this.paintWindow = { frames: 0, ms: 0, tiles: 0, since: now };
		}
		const all = (globalThis.__vibeboxRustStats ??= {});
		all[this.vmId] = this.getRenderStats();
		const telemetryAll = (globalThis.__vibeboxEngineTelemetry ??= {});
		telemetryAll[this.vmId] = this.buildEngineTelemetry();
	}

	private resetDirtyRect(): void {
		this.dirtyMinX = 0;
		this.dirtyMinY = 0;
		this.dirtyMaxX = 0;
		this.dirtyMaxY = 0;
		this.hasDirty = false;
		this.dirtyRects.length = 0;
		this.dirtyRectsOverflow = false;
	}

	private cancelPresentRaf(): void {
		if (this.presentRafId !== null) {
			cancelAnimationFrame(this.presentRafId);
			this.presentRafId = null;
		}
	}

	private schedulePresent(): void {
		if (this.presentRafId !== null || !this.hasDirty) return;
		if (typeof requestAnimationFrame !== 'function') {
			this.flushPresent();
			return;
		}
		this.presentRafId = requestAnimationFrame(() => {
			this.presentRafId = null;
			this.flushPresent();
		});
	}

	private initWebGl(canvas: HTMLCanvasElement): boolean {
		if (this.glDisabled) return false;
		let gl: WebGL2RenderingContext | null = null;
		try {
			gl = canvas.getContext('webgl2', {
				alpha: false,
				antialias: false,
				depth: false,
				stencil: false,
				preserveDrawingBuffer: false,
				powerPreference: 'high-performance',
			});
		} catch {
			return false;
		}
		if (!gl) return false;

		const vertSrc = [
			'#version 300 es',
			'out vec2 v_uv;',
			'void main() {',
			'	vec2 pos = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));',
			'	v_uv = vec2(pos.x, 1.0 - pos.y);',
			'	gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);',
			'}',
		].join('\n');
		const fragSrc = [
			'#version 300 es',
			'precision mediump float;',
			'in vec2 v_uv;',
			'uniform sampler2D u_tex;',
			'out vec4 fragColor;',
			'void main() {',
			'	fragColor = texture(u_tex, v_uv);',
			'}',
		].join('\n');

		let vert: WebGLShader | null = null;
		let frag: WebGLShader | null = null;
		let prog: WebGLProgram | null = null;
		let tex: WebGLTexture | null = null;
		try {
			vert = gl.createShader(gl.VERTEX_SHADER);
			if (!vert) throw new Error('createShader(VERTEX_SHADER) failed');
			gl.shaderSource(vert, vertSrc);
			gl.compileShader(vert);
			if (!gl.getShaderParameter(vert, gl.COMPILE_STATUS)) {
				throw new Error(gl.getShaderInfoLog(vert) || 'vertex shader compile failed');
			}

			frag = gl.createShader(gl.FRAGMENT_SHADER);
			if (!frag) throw new Error('createShader(FRAGMENT_SHADER) failed');
			gl.shaderSource(frag, fragSrc);
			gl.compileShader(frag);
			if (!gl.getShaderParameter(frag, gl.COMPILE_STATUS)) {
				throw new Error(gl.getShaderInfoLog(frag) || 'fragment shader compile failed');
			}

			prog = gl.createProgram();
			if (!prog) throw new Error('createProgram failed');
			gl.attachShader(prog, vert);
			gl.attachShader(prog, frag);
			gl.linkProgram(prog);
			if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
				throw new Error(gl.getProgramInfoLog(prog) || 'program link failed');
			}

			tex = gl.createTexture();
			if (!tex) throw new Error('createTexture failed');
			gl.useProgram(prog);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, tex);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			const filter = this.shaderMode === 'nearest' ? gl.NEAREST : gl.LINEAR;
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
			const texLoc = gl.getUniformLocation(prog, 'u_tex');
			if (texLoc !== null) {
				gl.uniform1i(texLoc, 0);
			}
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
		} catch (err) {
			if (tex) gl.deleteTexture(tex);
			if (prog) gl.deleteProgram(prog);
			if (vert) gl.deleteShader(vert);
			if (frag) gl.deleteShader(frag);
			console.warn(`vibeDOS RS: WebGL2 init failed, falling back to 2D canvas (${err instanceof Error ? err.message : String(err)})`);
			return false;
		}

		const onContextLost = (ev: Event): void => {
			ev.preventDefault();
			this.handleWebGlContextLost();
		};
		canvas.addEventListener('webglcontextlost', onContextLost);
		this.gl = gl;
		this.glProgram = prog;
		this.glVertShader = vert;
		this.glFragShader = frag;
		this.glTexture = tex;
		this.glTexWidth = 0;
		this.glTexHeight = 0;
		this.glCanvas = canvas;
		this.glContextLostHandler = onContextLost;
		return true;
	}

	private disposeWebGl(): void {
		if (this.glCanvas && this.glContextLostHandler) {
			this.glCanvas.removeEventListener('webglcontextlost', this.glContextLostHandler);
		}
		this.glCanvas = null;
		this.glContextLostHandler = null;
		const gl = this.gl;
		if (gl) {
			try {
				if (this.glTexture) gl.deleteTexture(this.glTexture);
				if (this.glProgram) gl.deleteProgram(this.glProgram);
				if (this.glVertShader) gl.deleteShader(this.glVertShader);
				if (this.glFragShader) gl.deleteShader(this.glFragShader);
			} catch {
				// Ignore errors while tearing down a lost GL context.
			}
		}
		this.gl = null;
		this.glProgram = null;
		this.glVertShader = null;
		this.glFragShader = null;
		this.glTexture = null;
		this.glTexWidth = 0;
		this.glTexHeight = 0;
	}

	private handleWebGlContextLost(): void {
		const prevBacking = this.backingImage;
		const container = this.container;
		const oldCanvas = this.canvas;
		this.glDisabled = true;
		this.disposeWebGl();
		if (this.destroyed || !oldCanvas) return;
		this.ctx = oldCanvas.getContext('2d', { alpha: false });
		if (this.ctx) {
			this.ctx.imageSmoothingEnabled = this.shaderMode !== 'nearest';
		} else if (container) {
			// A canvas permanently bound to WebGL2 returns null for getContext('2d'),
			// so swap in a fresh canvas element and re-attach display listeners.
			const freshCanvas = document.createElement('canvas');
			freshCanvas.className = 'vibebox-canvas';
			oldCanvas.replaceWith(freshCanvas);
			this.attachDisplay(container);
		}
		if (prevBacking && (this.ctx || this.gl)) {
			this.backingImage = prevBacking;
			this.backingPoolBuf = prevBacking.data.buffer as ArrayBuffer;
			this.backingBytes = new Uint8Array(prevBacking.data.buffer, prevBacking.data.byteOffset, prevBacking.data.byteLength);
			this.backingU32 =
				(prevBacking.data.byteOffset & 3) === 0 && (prevBacking.data.byteLength & 3) === 0
					? new Uint32Array(prevBacking.data.buffer, prevBacking.data.byteOffset, prevBacking.data.byteLength >>> 2)
					: null;
			this.dirtyMinX = 0;
			this.dirtyMinY = 0;
			this.dirtyMaxX = prevBacking.width;
			this.dirtyMaxY = prevBacking.height;
			this.hasDirty = true;
			if (this.paintedFrames === 0) {
				this.flushPresent();
			} else {
				this.schedulePresent();
			}
		}
	}

	private flushPresent(): void {
		this.cancelPresentRaf();
		const canvas = this.canvas;
		const backing = this.backingImage;
		const gl = this.gl;
		const ctx = this.ctx;
		if (!canvas || !backing || (!gl && !ctx) || !this.hasDirty) {
			this.resetDirtyRect();
			return;
		}
		const nearlyBlack = isFrameNearlyBlack(backing.data, backing.width, backing.height);
		if (!nearlyBlack) {
			this.haveNonBlackFrame = true;
			this.blackFrameSince = 0;
		} else if (this.haveNonBlackFrame) {
			const now = performance.now();
			if (this.blackFrameSince === 0) {
				this.blackFrameSince = now;
			}
			// Hold the last visible desktop frame across transient blackouts during guest mode switches.
			if (now - this.blackFrameSince < VibeRustSession.BLACK_FRAME_GRACE_MS) {
				this.resetDirtyRect();
				return;
			}
		}
		const sizeChanged = canvas.width !== backing.width || canvas.height !== backing.height;
		let dx = this.dirtyMinX;
		let dy = this.dirtyMinY;
		let dw = this.dirtyMaxX - this.dirtyMinX;
		let dh = this.dirtyMaxY - this.dirtyMinY;
		if (gl && this.glTexture) {
			const texSizeChanged = this.glTexWidth !== backing.width || this.glTexHeight !== backing.height;
			const pixels =
				this.backingBytes &&
				this.backingBytes.buffer === backing.data.buffer &&
				this.backingBytes.byteOffset === backing.data.byteOffset &&
				this.backingBytes.byteLength === backing.data.byteLength
					? this.backingBytes
					: (this.backingBytes = new Uint8Array(backing.data.buffer, backing.data.byteOffset, backing.data.byteLength));
			// Resize canvas, viewport, and RGBA8 texture atomically so no cleared frame flashes.
			if (sizeChanged || texSizeChanged) {
				canvas.width = backing.width;
				canvas.height = backing.height;
				gl.viewport(0, 0, backing.width, backing.height);
				gl.bindTexture(gl.TEXTURE_2D, this.glTexture);
				gl.texImage2D(
					gl.TEXTURE_2D,
					0,
					gl.RGBA8,
					backing.width,
					backing.height,
					0,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					pixels
				);
				this.glTexWidth = backing.width;
				this.glTexHeight = backing.height;
				this.resetDirtyRect();
				gl.drawArrays(gl.TRIANGLES, 0, 3);
				return;
			}
			const rawGlRects = !this.dirtyRectsOverflow && this.dirtyRects.length > 0 ? this.dirtyRects : null;
			const glRects = rawGlRects ? this.coalesceDirtyRects(rawGlRects) : null;
			const bw = backing.width;
			const bh = backing.height;
			if (dx < 0) {
				dw += dx;
				dx = 0;
			}
			if (dy < 0) {
				dh += dy;
				dy = 0;
			}
			if (dx + dw > bw) dw = bw - dx;
			if (dy + dh > bh) dh = bh - dy;
			if (dw > 0 && dh > 0) {
				let useSparseRects = false;
				if (glRects && glRects.length > 1) {
					let sumArea = 0;
					for (let i = 0; i < glRects.length; i++) {
						sumArea += glRects[i].w * glRects[i].h;
					}
					if (sumArea * 2 < dw * dh) {
						useSparseRects = true;
					}
				}
				gl.bindTexture(gl.TEXTURE_2D, this.glTexture);
				gl.pixelStorei(gl.UNPACK_ROW_LENGTH, bw);
				if (useSparseRects && glRects) {
					for (let i = 0; i < glRects.length; i++) {
						const r = glRects[i];
						let rx = r.x;
						let ry = r.y;
						let rw = r.w;
						let rh = r.h;
						if (rx < 0) { rw += rx; rx = 0; }
						if (ry < 0) { rh += ry; ry = 0; }
						if (rx + rw > bw) rw = bw - rx;
						if (ry + rh > bh) rh = bh - ry;
						if (rw > 0 && rh > 0) {
							gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, rx);
							gl.pixelStorei(gl.UNPACK_SKIP_ROWS, ry);
							gl.texSubImage2D(gl.TEXTURE_2D, 0, rx, ry, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
						}
					}
				} else {
					gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, dx);
					gl.pixelStorei(gl.UNPACK_SKIP_ROWS, dy);
					gl.texSubImage2D(gl.TEXTURE_2D, 0, dx, dy, dw, dh, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
				}
				gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
				gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
				gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
				gl.drawArrays(gl.TRIANGLES, 0, 3);
			}
			this.resetDirtyRect();
			return;
		}
		// Resize canvas and repaint atomically in the same synchronous turn so no wiped frame flashes.
		const rawRectsToDraw = !sizeChanged && !this.dirtyRectsOverflow && this.dirtyRects.length > 0
			? this.dirtyRects
			: null;
		const rectsToDraw = rawRectsToDraw ? this.coalesceDirtyRects(rawRectsToDraw) : null;
		if (sizeChanged && ctx) {
			canvas.width = backing.width;
			canvas.height = backing.height;
			ctx.imageSmoothingEnabled = this.shaderMode !== 'nearest';
			dx = 0;
			dy = 0;
			dw = backing.width;
			dh = backing.height;
		}
		if (!ctx) {
			this.resetDirtyRect();
			return;
		}
		const bw = backing.width;
		const bh = backing.height;
		if (dx < 0) { dw += dx; dx = 0; }
		if (dy < 0) { dh += dy; dy = 0; }
		if (dx + dw > bw) dw = bw - dx;
		if (dy + dh > bh) dh = bh - dy;
		if (rectsToDraw && dw > 0 && dh > 0) {
			let useSparseRects = rectsToDraw.length === 1;
			if (!useSparseRects) {
				let sumArea = 0;
				for (let i = 0; i < rectsToDraw.length; i++) {
					sumArea += rectsToDraw[i].w * rectsToDraw[i].h;
				}
				useSparseRects = sumArea * 2 < dw * dh;
			}
			if (useSparseRects) {
				for (let i = 0; i < rectsToDraw.length; i++) {
					const r = rectsToDraw[i];
					let rx = r.x;
					let ry = r.y;
					let rw = r.w;
					let rh = r.h;
					if (rx < 0) { rw += rx; rx = 0; }
					if (ry < 0) { rh += ry; ry = 0; }
					if (rx + rw > bw) rw = bw - rx;
					if (ry + rh > bh) rh = bh - ry;
					if (rw > 0 && rh > 0) {
						ctx.putImageData(backing, 0, 0, rx, ry, rw, rh);
					}
				}
				this.resetDirtyRect();
				return;
			}
		}
		if (dw > 0 && dh > 0) {
			ctx.putImageData(backing, 0, 0, dx, dy, dw, dh);
		}
		this.resetDirtyRect();
	}

	private coalesceDirtyRects(
		rects: Array<{ x: number; y: number; w: number; h: number }>
	): Array<{ x: number; y: number; w: number; h: number }> {
		if (rects.length <= 1) return rects;
		const sorted = rects.slice().sort((a, b) => a.y - b.y || a.h - b.h || a.x - b.x);
		const horiz: Array<{ x: number; y: number; w: number; h: number }> = [];
		for (let i = 0; i < sorted.length; i++) {
			const r = sorted[i];
			const prev = horiz.length > 0 ? horiz[horiz.length - 1] : null;
			if (prev && prev.y === r.y && prev.h === r.h && r.x <= prev.x + prev.w) {
				const end = Math.max(prev.x + prev.w, r.x + r.w);
				prev.w = end - prev.x;
			} else {
				horiz.push({ x: r.x, y: r.y, w: r.w, h: r.h });
			}
		}
		if (horiz.length <= 1) return horiz;
		horiz.sort((a, b) => a.x - b.x || a.w - b.w || a.y - b.y);
		const merged: Array<{ x: number; y: number; w: number; h: number }> = [];
		for (let i = 0; i < horiz.length; i++) {
			const r = horiz[i];
			const prev = merged.length > 0 ? merged[merged.length - 1] : null;
			if (prev && prev.x === r.x && prev.w === r.w && r.y <= prev.y + prev.h) {
				const end = Math.max(prev.y + prev.h, r.y + r.h);
				prev.h = end - prev.y;
			} else {
				merged.push(r);
			}
		}
		return merged;
	}

	// Copies each changed tile into the persistent backing ImageData and coalesces screen paints onto one rAF.
	private paint(f: EngineFrameEvent): void {
		const recycleBuffers = (): void => {
			const transfer: Transferable[] = [];
			if (f.rects.byteLength > 0) transfer.push(f.rects);
			if (f.pixels.byteLength > 0) transfer.push(f.pixels);
			this.send(
				{
					type: 'ack',
					seq: f.seq,
					epoch: f.epoch,
					rects: f.rects.byteLength > 0 ? f.rects : undefined,
					pixels: f.pixels.byteLength > 0 ? f.pixels : undefined,
				},
				transfer
			);
		};
		if (typeof f.epoch === 'number') {
			if (f.epoch < this.frameEpoch) {
				// Drop stale frames from before a restore/invalidate/pause while recycling transferred buffers.
				recycleBuffers();
				return;
			}
			if (f.epoch > this.frameEpoch) {
				this.frameEpoch = f.epoch;
			}
		}
		const t0 = performance.now();
		const canvas = this.canvas;
		if (canvas && (this.ctx || this.gl) && f.width > 0 && f.height > 0) {
			const nextGraphical = typeof f.isGraphical === 'boolean' ? f.isGraphical : !(f.width === 720 && f.height === 400);
			const backingResized = !this.backingImage || this.backingImage.width !== f.width || this.backingImage.height !== f.height;
			if (backingResized) {
				const neededBytes = f.width * f.height * 4;
				if (!this.backingPoolBuf || this.backingPoolBuf.byteLength < neededBytes) {
					this.backingPoolBuf = new ArrayBuffer(neededBytes);
				}
				const clamped = new Uint8ClampedArray(this.backingPoolBuf, 0, neededBytes);
				this.backingImage = new ImageData(clamped, f.width, f.height);
				this.backingBytes = new Uint8Array(this.backingPoolBuf, 0, neededBytes);
				this.backingU32 = new Uint32Array(this.backingPoolBuf, 0, neededBytes >>> 2);
				this.backingU32.fill(0);
				this.dirtyMinX = 0;
				this.dirtyMinY = 0;
				this.dirtyMaxX = f.width;
				this.dirtyMaxY = f.height;
				this.hasDirty = true;
			}
			const resChanged = !this.sized || f.width !== this.width || f.height !== this.height;
			const sizeChanged = canvas.width !== f.width || canvas.height !== f.height || backingResized;
			if (resChanged || nextGraphical !== this.isGraphical || sizeChanged) {
				this.sized = true;
				this.width = f.width;
				this.height = f.height;
				this.isGraphical = nextGraphical;
				if (resChanged) {
					this.resetLastSentPointer?.();
				}
				this.placeOverlay();
				this.callbacks.onScreenSize?.(f.width, f.height, this.isGraphical);
			}
			const backing = this.backingImage!;
			const dst = backing.data;
			const dstW = backing.width;
			const dstH = backing.height;
			let dstU32 = this.backingU32;
			if (
				!dstU32 ||
				dstU32.buffer !== dst.buffer ||
				dstU32.byteOffset !== dst.byteOffset ||
				dstU32.byteLength !== dst.byteLength
			) {
				dstU32 =
					(dst.byteOffset & 3) === 0 && (dst.byteLength & 3) === 0
						? new Uint32Array(dst.buffer, dst.byteOffset, dst.byteLength >>> 2)
						: null;
				this.backingU32 = dstU32;
			}
			const srcU32 =
				(f.pixels.byteLength & 3) === 0
					? new Uint32Array(f.pixels, 0, f.pixels.byteLength >>> 2)
					: null;
			const srcAll = dstU32 && srcU32 ? null : new Uint8Array(f.pixels);
			const rectCount = Math.min(f.count * 4, f.rects.byteLength >>> 1);
			const rects = new Uint16Array(f.rects, 0, rectCount);
			const tileCount = Math.min(f.count, rectCount >>> 2);
			let off = 0;
			for (let i = 0; i < tileCount; i++) {
				const x = rects[i * 4];
				const y = rects[i * 4 + 1];
				const w = rects[i * 4 + 2];
				const h = rects[i * 4 + 3];
				const rowBytes = w * 4;
				const tileBytes = rowBytes * h;
				if (w > 0 && h > 0 && x < dstW && y < dstH && off + tileBytes <= f.pixels.byteLength) {
					const copyW = Math.min(w, dstW - x);
					const copyH = Math.min(h, dstH - y);
					if (dstU32 && srcU32) {
						const srcIdx = off >>> 2;
						if (x === 0 && copyW === dstW && w === dstW) {
							const dstIdx = y * dstW;
							const count = copyH * dstW;
							for (let k = 0; k < count; k++) {
								dstU32[dstIdx + k] = srcU32[srcIdx + k];
							}
						} else {
							for (let row = 0; row < copyH; row++) {
								const sBase = srcIdx + row * w;
								const dBase = (y + row) * dstW + x;
								for (let col = 0; col < copyW; col++) {
									dstU32[dBase + col] = srcU32[sBase + col];
								}
							}
						}
					} else if (srcAll) {
						if (x === 0 && copyW === dstW && w === dstW) {
							dst.set(srcAll.subarray(off, off + copyH * rowBytes), y * dstW * 4);
						} else {
							const copyRowBytes = copyW * 4;
							for (let row = 0; row < copyH; row++) {
								const srcRowStart = off + row * rowBytes;
								const dstRowStart = ((y + row) * dstW + x) * 4;
								dst.set(srcAll.subarray(srcRowStart, srcRowStart + copyRowBytes), dstRowStart);
							}
						}
					}
					if (!this.hasDirty) {
						this.hasDirty = true;
						this.dirtyMinX = x;
						this.dirtyMinY = y;
						this.dirtyMaxX = x + copyW;
						this.dirtyMaxY = y + copyH;
					} else {
						if (x < this.dirtyMinX) this.dirtyMinX = x;
						if (y < this.dirtyMinY) this.dirtyMinY = y;
						if (x + copyW > this.dirtyMaxX) this.dirtyMaxX = x + copyW;
						if (y + copyH > this.dirtyMaxY) this.dirtyMaxY = y + copyH;
					}
					if (!this.dirtyRectsOverflow) {
						const prev = this.dirtyRects.length > 0 ? this.dirtyRects[this.dirtyRects.length - 1] : null;
						if (prev && prev.y === y && prev.h === copyH && prev.x + prev.w === x) {
							prev.w += copyW;
						} else if (prev && prev.y === y && prev.h === copyH && x + copyW === prev.x) {
							prev.x = x;
							prev.w += copyW;
						} else if (this.dirtyRects.length < 32) {
							this.dirtyRects.push({ x, y, w: copyW, h: copyH });
						} else {
							const coalesced = this.coalesceDirtyRects(this.dirtyRects);
							if (coalesced.length < 32) {
								this.dirtyRects = coalesced;
								this.dirtyRects.push({ x, y, w: copyW, h: copyH });
							} else {
								this.dirtyRectsOverflow = true;
								this.dirtyRects.length = 0;
							}
						}
					}
					if (this.windowCanvases && this.layer && this.layer.size > 0 && this.layer.hasOverlap(x, y, copyW, copyH)) {
						const img = new ImageData(new Uint8ClampedArray(f.pixels, off, tileBytes), w, h);
						this.layer.paintTile(img, x, y);
					}
				}
				off += tileBytes;
			}
			if (this.paintedFrames === 0) {
				this.flushPresent();
			} else {
				this.schedulePresent();
			}
		}
		this.paintWindow.frames++;
		this.paintedFrames++;
		this.paintWindow.tiles += f.count;
		this.paintWindow.ms += performance.now() - t0;
		// Ack after copying tiles into backingImage and return buffers for reuse so the worker
		// never stalls waiting on rAF or reallocates megabytes per frame.
		const worker = this.worker;
		if (worker === this.worker) {
			recycleBuffers();
		}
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
		canvas.dataset.shaderMode = this.shaderMode;
		canvas.style.imageRendering = this.shaderMode === 'nearest' ? 'pixelated' : 'auto';
		this.canvas = canvas;
		if (this.initWebGl(canvas)) {
			this.ctx = null;
		} else {
			this.ctx = canvas.getContext('2d', { alpha: false });
			if (this.ctx) {
				this.ctx.imageSmoothingEnabled = this.shaderMode !== 'nearest';
			}
		}
		const text = container.querySelector<HTMLElement>('.vibebox-text-screen');
		if (text) text.hidden = true;

		// the guest window canvases sit over the screen canvas at its CSS size; input passes through
		// to the screen canvas underneath
		const overlay = document.createElement('div');
		overlay.className = 'vibebox-guest-windows';
		overlay.style.position = 'absolute';
		overlay.style.pointerEvents = 'none';
		overlay.style.overflow = 'hidden';
		overlay.style.display = this.windowCanvases ? '' : 'none';
		container.appendChild(overlay);
		this.overlay = overlay;
		this.layer = new GuestWindowLayer(overlay);
		this.resizeObserver = new ResizeObserver((entries) => {
			this.canvasRect = null;
			this.cachedFitMode = null;
			const canvasEntry = entries.find((entry) => entry.target === canvas);
			const rect = canvasEntry?.contentRect;
			this.placeOverlay(rect?.width, rect?.height);
		});
		this.resizeObserver.observe(container);
		this.resizeObserver.observe(canvas);
		this.placeOverlay();
		// Apply the era-matched Windows cursor immediately so 1x viewports never show the host vibeOS cursor.
		this.syncHostDomCursor(this.mouseIntegration && document.pointerLockElement !== canvas);
		this.send({ type: 'invalidate', epoch: this.nextFrameEpoch() });

		if (container.tabIndex < 0) container.tabIndex = 0;

		const isInsideInVmOverlay = (target: EventTarget | null): boolean =>
			target instanceof Element && Boolean(target.closest('.vibebox-invm-overlay'));
		const hasActiveInVmOverlay = (): boolean => {
			const el = document.activeElement;
			return Boolean(el instanceof Element && el.closest('.vibebox-invm-overlay'));
		};

		const isKeyTargetActive = (ev: KeyboardEvent): boolean => {
			if (!this.keyboardEnabled || !this.worker || !this.running || this.paused) return false;
			const activeEl = document.activeElement;
			const inVm = this.focused || Boolean(activeEl && container.contains(activeEl));
			if (!inVm) return false;
			if (isEditableOrMenuTarget(ev.target) || isEditableOrMenuTarget(activeEl)) return false;
			return true;
		};
		const hostKey = this.config.hostKey || 'ControlRight';
		let pendingBareMeta: 'MetaLeft' | 'MetaRight' | null = null;
		const keydown = (ev: KeyboardEvent): void => {
			if (isInsideInVmOverlay(ev.target) || isInsideInVmOverlay(document.activeElement) || hasActiveInVmOverlay()) return;
			if (ev.isComposing || ev.keyCode === 229) return;
			if (!isKeyTargetActive(ev)) return;
			this.audioPlayer.unlock();
			if (ev.code === 'MetaLeft' || ev.code === 'MetaRight') {
				if (!ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
					if (!ev.repeat) {
						pendingBareMeta = ev.code;
					}
					ev.preventDefault();
					ev.stopPropagation();
					return;
				}
				pendingBareMeta = null;
			}
			const winCodes = winMetaShortcutScancode(ev);
			if (winCodes !== null) {
				pendingBareMeta = null;
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) {
					this.sendBytes(winCodes);
				}
				return;
			}
			const taskMgrCodes = ctrlShiftEscShortcutScancode(ev);
			if (taskMgrCodes !== null) {
				pendingBareMeta = null;
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) {
					this.sendBytes(taskMgrCodes);
				}
				return;
			}
			const printScreenCodes = printScreenShortcutScancode(ev);
			if (printScreenCodes !== null) {
				pendingBareMeta = null;
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) {
					this.sendBytes(printScreenCodes);
				}
				return;
			}
			const altSpaceCodes = altSpaceShortcutScancode(ev);
			if (altSpaceCodes !== null) {
				pendingBareMeta = null;
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) {
					this.sendBytes(altSpaceCodes);
				}
				return;
			}
			if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'Tab') {
				pendingBareMeta = null;
				ev.preventDefault();
				ev.stopPropagation();
				this.sendBytes(ev.shiftKey ? [0x2a, 0x38, 0x0f, 0x8f, 0xb8, 0xaa] : [0x38, 0x0f, 0x8f, 0xb8]);
				return;
			}
			if (ev.metaKey) {
				pendingBareMeta = null;
			}
			const res = this.keyTracker.handleKeyDown(ev, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0) this.sendBytes(res.codes);
		};
		const keyup = (ev: KeyboardEvent): void => {
			if (isInsideInVmOverlay(ev.target) || isInsideInVmOverlay(document.activeElement) || hasActiveInVmOverlay()) return;
			const active = isKeyTargetActive(ev);
			if (ev.code === 'MetaLeft' || ev.code === 'MetaRight') {
				const matchedBare = pendingBareMeta === ev.code;
				pendingBareMeta = null;
				if (matchedBare && active) {
					ev.preventDefault();
					ev.stopPropagation();
					const make = ev.code === 'MetaLeft' ? [0xe0, 0x5b] : [0xe0, 0x5c];
					const brk = ev.code === 'MetaLeft' ? [0xe0, 0xdb] : [0xe0, 0xdc];
					// Separate make and break across a guest slice so Win9x registers bare Meta.
					this.sendBytes(make);
					setTimeout(() => {
						if (!this.destroyed && this.running) this.sendBytes(brk);
					}, 20);
					return;
				}
			}
			if (
				active &&
				(winMetaShortcutScancode(ev) !== null ||
					ctrlShiftEscShortcutScancode(ev) !== null ||
					printScreenShortcutScancode(ev) !== null ||
					altSpaceShortcutScancode(ev) !== null)
			) {
				ev.preventDefault();
				ev.stopPropagation();
				return;
			}
			const res = this.keyTracker.handleKeyUp(ev, active, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0 && this.worker && this.running && !this.paused) {
				this.sendBytes(res.codes);
			}
		};
		const onCompositionEnd = (ev: CompositionEvent): void => {
			if (isInsideInVmOverlay(ev.target) || isInsideInVmOverlay(document.activeElement) || hasActiveInVmOverlay()) return;
			if (!this.keyboardEnabled || !this.worker || !this.running || this.paused) return;
			const activeEl = document.activeElement;
			const inVm = this.focused || Boolean(activeEl && container.contains(activeEl));
			if (!inVm) return;
			if (isEditableOrMenuTarget(ev.target) || isEditableOrMenuTarget(activeEl)) return;
			const data = ev.data ?? '';
			if (!data) return;
			void this.sendText(data.slice(0, 4096));
		};
		const onPaste = (ev: ClipboardEvent): void => {
			if (isInsideInVmOverlay(ev.target) || isInsideInVmOverlay(document.activeElement) || hasActiveInVmOverlay()) return;
			if (!this.keyboardEnabled || !this.worker || !this.running || this.paused) return;
			if (this.canPasteHostToGuest && !this.canPasteHostToGuest()) return;
			const activeEl = document.activeElement;
			const inVm = this.focused || Boolean(activeEl && container.contains(activeEl));
			if (!inVm) return;
			if (isEditableOrMenuTarget(ev.target) || isEditableOrMenuTarget(activeEl)) return;
			const text = ev.clipboardData?.getData('text/plain') ?? '';
			if (!text) return;
			ev.preventDefault();
			ev.stopPropagation();
			void this.sendText(text.slice(0, 4096));
		};
		window.addEventListener('keydown', keydown, true);
		window.addEventListener('keyup', keyup, true);
		window.addEventListener('paste', onPaste, true);
		container.addEventListener('compositionend', onCompositionEnd);

		// Outside Pointer Lock the host pointer's position goes to the worker in guest pixels, which
		// puts it into the guest's own cursor position (vibeRustGuestPointer.ts), so the guest
		// cursor sits exactly under the host one. Under Pointer Lock motion stays relative.
		// .vibebox-canvas uses object-fit: contain, so coordinates must map against the painted
		// video sub-rect rather than the full letterboxed/pillarboxed canvas bounding box.
		const fitMode = (): 'contain' | 'fill' => this.getEffectiveFitMode();
		const guestXY = (ev: MouseEvent): { x: number; y: number; inside: boolean } | null => {
			const rect = this.getCanvasRect();
			if (!rect || rect.width <= 0 || rect.height <= 0 || this.width <= 0 || this.height <= 0) return null;
			return mapClientToGuestCoords(ev.clientX, ev.clientY, rect, this.width, this.height, fitMode());
		};
		const live = (): boolean => this.mouseEnabled && Boolean(this.worker) && this.running && !this.paused;
		const sendLockedMove = (ev: MouseEvent): void => {
			if (!live() || !this.canvas || document.pointerLockElement !== this.canvas) return;
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			const rect = this.getCanvasRect();
			if (!rect) return;
			const painted = computePaintedVideoRect(rect, this.width, this.height, fitMode());
			const sx = painted.width > 0 ? this.width / painted.width : 1;
			const sy = painted.height > 0 ? this.height / painted.height : 1;
			const dx = ev.movementX * sx;
			const dy = ev.movementY * sy;
			if (dx !== 0 || dy !== 0) this.send({ type: 'mouse', dx, dy, buttons: this.buttons });
		};
		let lastSentX = -1;
		let lastSentY = -1;
		let lastSentButtons = -1;
		let lastMoveSentAt = 0;
		let pendingMove: { x: number; y: number; buttons: number } | null = null;
		let moveFlushTimer: number | null = null;
		const MOVE_COALESCE_MS = 0;
		const flushPendingMove = (): void => {
			if (moveFlushTimer !== null) {
				window.clearTimeout(moveFlushTimer);
				moveFlushTimer = null;
			}
			const p = pendingMove;
			if (!p) return;
			pendingMove = null;
			if (p.x === lastSentX && p.y === lastSentY && p.buttons === lastSentButtons) return;
			lastSentX = p.x;
			lastSentY = p.y;
			lastSentButtons = p.buttons;
			lastMoveSentAt = performance.now();
			this.send({ type: 'pointer', x: p.x, y: p.y, buttons: p.buttons });
		};
		const onMove = (ev: PointerEvent): void => {
			if (isInsideInVmOverlay(ev.target)) return;
			if (ev.type === 'pointerenter') {
				this.canvasRect = null;
				this.cachedFitMode = null;
			}
			this.lastPointerClient = { clientX: ev.clientX, clientY: ev.clientY };
			if (!live() || !this.canvas) return;
			// Under Pointer Lock, document mousemove handles relative motion exclusively so we never double-inject.
			if (document.pointerLockElement === this.canvas) return;
			if (!this.cursor.isGuestDrawsCursor() && this.cursor.isHidden()) {
				this.cursor.clearHidden();
			}
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			const p = guestXY(ev);
			if (!p) return;
			if (!p.inside && this.buttons === 0 && ev.currentTarget === this.canvas) return;
			if (p.x === lastSentX && p.y === lastSentY && this.buttons === lastSentButtons) return;
			const now = performance.now();
			if (ev.type === 'pointerenter' || this.buttons !== lastSentButtons || now - lastMoveSentAt >= MOVE_COALESCE_MS) {
				pendingMove = { x: p.x, y: p.y, buttons: this.buttons };
				flushPendingMove();
				return;
			}
			pendingMove = { x: p.x, y: p.y, buttons: this.buttons };
			if (moveFlushTimer === null) {
				moveFlushTimer = window.setTimeout(flushPendingMove, MOVE_COALESCE_MS - (now - lastMoveSentAt));
			}
		};
		this.resetLastSentPointer = () => {
			lastSentX = -1;
			lastSentY = -1;
			this.canvasRect = null;
			this.cachedFitMode = null;
		};
		this.syncPointerAfterRestore = () => {
			lastSentX = -1;
			lastSentY = -1;
			lastSentButtons = -1;
			this.canvasRect = null;
			this.cachedFitMode = null;
			if (!live() || !this.canvas || document.pointerLockElement === this.canvas) return;
			const last = this.lastPointerClient;
			if (!last) return;
			const rect = this.getCanvasRect();
			if (!rect || rect.width <= 0 || rect.height <= 0 || this.width <= 0 || this.height <= 0) return;
			const mapped = mapClientToGuestCoords(last.clientX, last.clientY, rect, this.width, this.height, fitMode());
			if (!mapped.inside) return;
			pendingMove = { x: mapped.x, y: mapped.y, buttons: this.buttons };
			flushPendingMove();
		};
		const pointerButtonBit = (button: number): number => (button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0);
		const onButtons = (ev: PointerEvent): void => {
			if (isInsideInVmOverlay(ev.target)) return;
			if (ev.type === 'pointerdown') {
				this.canvasRect = null;
				this.cachedFitMode = null;
				for (const w of container.querySelectorAll('.vibebox-invm-window[data-active="true"]')) {
					(w as HTMLElement).dataset.active = 'false';
				}
			}
			if (!live()) return;
			// PointerEvent.buttons has the PS/2 bit order already: 1 left, 2 right, 4 middle.
			// Explicitly fold in ev.button on down/up so synthetic/touch/scrollbar clicks never lose button state.
			let nextButtons = typeof ev.buttons === 'number' ? ev.buttons & 7 : this.buttons;
			if (ev.type === 'pointerdown') {
				this.audioPlayer.unlock();
				// Prevent browser autoscroll/pan mode and X11 paste on middle-click so
				// middle-click tab close forwards bit 4 cleanly to the guest.
				if (ev.button === 1) ev.preventDefault?.();
				container.focus({ preventScroll: true });
				nextButtons |= pointerButtonBit(ev.button);
			} else if (ev.type === 'pointerup') {
				if (ev.button === 1) ev.preventDefault?.();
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
			if (moveFlushTimer !== null) {
				window.clearTimeout(moveFlushTimer);
				moveFlushTimer = null;
			}
			pendingMove = null;
			const p = document.pointerLockElement === this.canvas ? null : guestXY(ev);
			if (p) {
				lastSentX = p.x;
				lastSentY = p.y;
				lastSentButtons = this.buttons;
				lastMoveSentAt = performance.now();
				this.send({ type: 'pointer', x: p.x, y: p.y, buttons: this.buttons });
			} else {
				lastSentButtons = this.buttons;
				this.send({ type: 'mouseButton', buttons: this.buttons });
			}
		};
		const releaseButtons = (): void => {
			if (this.buttons === 0) return;
			this.buttons = 0;
			if (live()) this.send({ type: 'mouseButton', buttons: 0 });
		};
		const onWindowPointerUp = (ev: PointerEvent): void => {
			if (this.buttons === 0 || ev.target === canvas) return;
			if (isInsideInVmOverlay(ev.target)) {
				releaseButtons();
				return;
			}
			onButtons(ev);
		};
		const releaseOnBlur = (): void => {
			releaseButtons();
			this.releaseAllHeldKeys();
		};
		let wheelRemainder = 0;
		let lastWheelTime = 0;
		const onWheel = (ev: WheelEvent): void => {
			if (isInsideInVmOverlay(ev.target)) return;
			if (!live() || ev.deltaY === 0) return;
			ev.preventDefault();
			// Emit Firefox line-mode notches immediately; in pixel mode ensure >=24px wheel
			// ticks never drop while smoothing smaller touchpad deltas across a 600ms window.
			if (ev.deltaMode === 1) {
				wheelRemainder = 0;
				const notches =
					ev.deltaY >= 0
						? Math.max(1, Math.round(ev.deltaY / 3))
						: -Math.max(1, Math.round(Math.abs(ev.deltaY) / 3));
				this.send({ type: 'wheel', notches });
				return;
			}
			const unit = ev.deltaMode === 2 ? 1 : 100;
			const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
			const step = ev.deltaY / unit;
			if ((wheelRemainder !== 0 && Math.sign(step) !== Math.sign(wheelRemainder)) || now - lastWheelTime > 600) {
				wheelRemainder = 0;
			}
			lastWheelTime = now;
			wheelRemainder += step;
			let notches = Math.trunc(wheelRemainder);
			if (notches !== 0) {
				wheelRemainder -= notches;
			} else if (ev.deltaMode === 0 && Math.abs(ev.deltaY) >= 24) {
				notches = Math.sign(ev.deltaY);
				wheelRemainder = 0;
			}
			if (notches !== 0) {
				this.send({ type: 'wheel', notches });
			}
		};
		const onContext = (ev: Event): void => ev.preventDefault();
		const onAuxClick = (ev: MouseEvent): void => {
			if (ev.button === 1) ev.preventDefault();
		};
		canvas.addEventListener('pointerenter', onMove);
		canvas.addEventListener('pointermove', onMove);
		canvas.addEventListener('pointerdown', onButtons);
		canvas.addEventListener('pointerup', onButtons);
		canvas.addEventListener('pointercancel', releaseButtons);
		canvas.addEventListener('wheel', onWheel, { passive: false });
		canvas.addEventListener('contextmenu', onContext);
		canvas.addEventListener('auxclick', onAuxClick);
		const viewportEl = container.closest<HTMLElement>('.vibebox-viewport');
		const onViewportMarginMove = (ev: PointerEvent): void => {
			if (ev.target === canvas || isInsideInVmOverlay(ev.target)) return;
			onMove(ev);
		};
		const onViewportMarginButtons = (ev: PointerEvent): void => {
			if (ev.target === canvas || isInsideInVmOverlay(ev.target)) return;
			onButtons(ev);
		};
		const onViewportMarginWheel = (ev: WheelEvent): void => {
			if (ev.target === canvas || isInsideInVmOverlay(ev.target)) return;
			onWheel(ev);
		};
		if (viewportEl) {
			viewportEl.addEventListener('pointermove', onViewportMarginMove);
			viewportEl.addEventListener('pointerdown', onViewportMarginButtons);
			viewportEl.addEventListener('pointerup', onViewportMarginButtons);
			viewportEl.addEventListener('wheel', onViewportMarginWheel, { passive: false });
		}
		const onPointerLockChange = (): void => {
			const locked = Boolean(this.canvas) && document.pointerLockElement === this.canvas;
			this.syncHostDomCursor(this.mouseIntegration && !locked);
		};
		const invalidateCanvasRect = (): void => {
			this.canvasRect = null;
			this.cachedFitMode = null;
		};
		const observedAncestors: HTMLElement[] = [];
		let cur: HTMLElement | null = canvas;
		for (let depth = 0; cur && depth < 12; depth++) {
			if (cur === document.body || cur === document.documentElement) break;
			observedAncestors.push(cur);
			if (cur.classList?.contains('vo-window')) break;
			cur = cur.parentElement;
		}
		let ancestorObserver: MutationObserver | null = null;
		if (typeof MutationObserver === 'function' && observedAncestors.length > 0) {
			ancestorObserver = new MutationObserver(() => {
				invalidateCanvasRect();
			});
			for (const el of observedAncestors) {
				ancestorObserver.observe(el, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
			}
		}
		document.addEventListener('mousemove', sendLockedMove);
		document.addEventListener('pointerlockchange', onPointerLockChange);
		window.addEventListener('pointerup', onWindowPointerUp);
		window.addEventListener('blur', releaseOnBlur);
		window.addEventListener('resize', invalidateCanvasRect, { passive: true });
		window.addEventListener('scroll', invalidateCanvasRect, { passive: true, capture: true });
		const cv = canvas;
		this.cleanup.push(() => {
			if (moveFlushTimer !== null) {
				window.clearTimeout(moveFlushTimer);
				moveFlushTimer = null;
			}
			pendingMove = null;
			this.syncPointerAfterRestore = null;
			this.resetLastSentPointer = null;
			ancestorObserver?.disconnect();
			ancestorObserver = null;
			window.removeEventListener('keydown', keydown, true);
			window.removeEventListener('keyup', keyup, true);
			window.removeEventListener('paste', onPaste, true);
			container.removeEventListener('compositionend', onCompositionEnd);
			cv.removeEventListener('pointerenter', onMove);
			cv.removeEventListener('pointermove', onMove);
			cv.removeEventListener('pointerdown', onButtons);
			cv.removeEventListener('pointerup', onButtons);
			cv.removeEventListener('pointercancel', releaseButtons);
			cv.removeEventListener('wheel', onWheel);
			cv.removeEventListener('contextmenu', onContext);
			cv.removeEventListener('auxclick', onAuxClick);
			if (viewportEl) {
				viewportEl.removeEventListener('pointermove', onViewportMarginMove);
				viewportEl.removeEventListener('pointerdown', onViewportMarginButtons);
				viewportEl.removeEventListener('pointerup', onViewportMarginButtons);
				viewportEl.removeEventListener('wheel', onViewportMarginWheel);
			}
			document.removeEventListener('mousemove', sendLockedMove);
			document.removeEventListener('pointerlockchange', onPointerLockChange);
			window.removeEventListener('pointerup', onWindowPointerUp);
			window.removeEventListener('blur', releaseOnBlur);
			window.removeEventListener('resize', invalidateCanvasRect);
			window.removeEventListener('scroll', invalidateCanvasRect, true);
		});
	}

	private getEffectiveFitMode(): 'contain' | 'fill' {
		if (this.cachedFitMode !== null) return this.cachedFitMode;
		const canvas = this.canvas;
		if (!canvas) return 'contain';
		if (canvas.closest('.vibebox-stretch')) {
			this.cachedFitMode = 'fill';
			return 'fill';
		}
		if (typeof getComputedStyle === 'function' && getComputedStyle(canvas).objectFit === 'fill') {
			this.cachedFitMode = 'fill';
			return 'fill';
		}
		this.cachedFitMode = 'contain';
		return 'contain';
	}

	private lastOverlayKey = '';

	private getCanvasRect(): DOMRect | null {
		const canvas = this.canvas;
		if (!canvas) return null;
		if (!this.canvasRect) {
			this.canvasRect = canvas.getBoundingClientRect();
		}
		return this.canvasRect;
	}

	private placeOverlay(boxWidth?: number, boxHeight?: number): void {
		this.canvasRect = null;
		this.cachedFitMode = null;
		const canvas = this.canvas;
		const overlay = this.overlay;
		const layerSize = this.layer?.size ?? 0;
		if (!canvas || !overlay || layerSize === 0) return;
		const boxW =
			typeof boxWidth === 'number' && boxWidth > 0 ? Math.round(boxWidth) : canvas.clientWidth;
		const boxH =
			typeof boxHeight === 'number' && boxHeight > 0 ? Math.round(boxHeight) : canvas.clientHeight;
		const offLeft = canvas.offsetLeft;
		const offTop = canvas.offsetTop;
		const fitMode = this.getEffectiveFitMode();
		const overlayKey = `${boxW}x${boxH}|${offLeft},${offTop}|${this.width}x${this.height}|${fitMode}|${layerSize}`;
		if (overlayKey === this.lastOverlayKey) return;
		this.lastOverlayKey = overlayKey;
		const painted = computePaintedVideoRect(
			{ left: 0, top: 0, width: boxW, height: boxH },
			this.width,
			this.height,
			fitMode
		);
		overlay.style.left = `${offLeft + painted.left}px`;
		overlay.style.top = `${offTop + painted.top}px`;
		overlay.style.width = `${painted.width}px`;
		overlay.style.height = `${painted.height}px`;
		if (this.width > 0 && painted.width > 0) {
			const scale = painted.width / this.width;
			this.layer?.setScale(scale);
		}
	}

	private detachDisplay(): void {
		this.canvasRect = null;
		this.cachedFitMode = null;
		this.cancelPresentRaf();
		this.resetDirtyRect();
		this.backingImage = null;
		this.backingBytes = null;
		this.backingU32 = null;
		this.backingPoolBuf = null;
		this.haveNonBlackFrame = false;
		this.blackFrameSince = 0;
		this.disposeWebGl();
		this.ctx = null;
		for (const fn of this.cleanup.splice(0)) fn();
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.layer?.clear();
		this.layer = null;
		this.overlay?.remove();
		this.overlay = null;
		this.lastOverlayKey = '';
	}

	private stopWorker(): void {
		this.guestMicDemanded = false;
		this.micCapture.stop();
		this.audioPlayer.clearQueue();
		this.bootAbort?.abort();
		this.bootAbort = null;
		this.stateOpInFlight = null;
		this.waiters.splice(0).forEach((w) => w.reject(new Error('vibeDOS RS machine stopped')));
		this.worker?.terminate();
		this.worker = null;
	}

	// a trap (Rust panic, unreachable, out of memory) leaves the machine unusable
	private fail(reason: string): void {
		const msg = `vibeDOS RS stopped: ${reason}`;
		console.error(msg);
		this.running = false;
		this.paused = false;
		this.stopWorker();
		this.releaseSessionGuestIp();
		this.clearHotResumeState();
		this.pauseTelemetryCounters();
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
		this.running = false;
		this.paused = false;
		this.audioPlayer.clearQueue();
		this.syncMicCaptureState();
		this.send({ type: 'pause', epoch: this.nextFrameEpoch() });
		this.releaseSessionGuestIp();
		this.pauseTelemetryCounters();
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}

	async pause(): Promise<void> {
		if (!this.running || this.paused) return;
		this.paused = true;
		this.audioPlayer.clearQueue();
		this.syncMicCaptureState();
		this.send({ type: 'pause', epoch: this.nextFrameEpoch() });
		this.pauseTelemetryCounters();
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (!this.worker || this.destroyed) return;
		this.paused = false;
		this.running = true;
		this.paintWindow = { frames: 0, ms: 0, tiles: 0, since: performance.now() };
		this.audioPlayer.unlock();
		this.syncMicCaptureState();
		this.publishStats(false);
		this.send({ type: 'run' });
		vibeBoxStore.setState(this.vmId, 'running');
	}

	// vibe-dev has no reset line yet, so reset goes back to the saved state the VM resumed from
	reset(): void {
		if (this.destroyed || !this.container) return;
		const gen = ++this.generation;
		this.running = false;
		this.stopWorker();
		void this.boot(gen).catch((err) => this.fail(err instanceof Error ? err.message : String(err)));
	}

	restart(): void {
		this.reset();
	}

	acpiShutdown(): void {
		void this.stop();
	}

	focus(): void {
		this.container?.focus({ preventScroll: true });
	}

	async sendCtrlAltDel(): Promise<void> {
		this.sendBytes([0x1d, 0x38, 0xe0, 0x53, 0xe0, 0xd3, 0xb8, 0x9d]);
	}

	async sendCtrlAltBackspace(): Promise<void> {
		this.sendBytes([0x1d, 0x38, 0x0e, 0x8e, 0xb8, 0x9d]);
	}

	async sendScancodes(codes: number[]): Promise<void> {
		this.sendBytes(codes);
	}

	async sendText(text: string): Promise<void> {
		let batch: number[] = [];
		for (const ch of text) {
			const key = TEXT_KEYS.get(ch);
			if (!key) continue;
			const make = domCodeToPs2Scancodes(key.code, false);
			const brk = domCodeToPs2Scancodes(key.code, true);
			if (!make || !brk) continue;
			if (key.shift) {
				batch.push(0x2a, ...make, ...brk, 0xaa);
			} else {
				batch.push(...make, ...brk);
			}
			if (batch.length >= 512) {
				this.sendBytes(batch);
				batch = [];
			}
		}
		if (batch.length > 0) {
			this.sendBytes(batch);
		}
	}

	sendSerial(_data: string): void {}

	getInstructionCounter(): number {
		return this.totalInstructions;
	}

	getHostPid(): number | null {
		return null;
	}

	setKeyboardEnabled(enabled: boolean): void {
		this.keyboardEnabled = enabled;
		if (!enabled) this.releaseAllHeldKeys();
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
	}

	setCanPasteHostToGuest(predicate: (() => boolean) | null): void {
		this.canPasteHostToGuest = predicate;
	}

	setMouseIntegration(enabled: boolean): void {
		this.mouseIntegration = enabled;
		const locked = Boolean(this.canvas) && document.pointerLockElement === this.canvas;
		this.syncHostDomCursor(enabled && !locked);
	}

	lockMouse(): void {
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
		if (document.pointerLockElement === this.canvas) document.exitPointerLock();
	}

	isPointerLocked(): boolean {
		return Boolean(this.canvas) && document.pointerLockElement === this.canvas;
	}

	// Route guest PCM output through WebAudio and gate both playback and mic capture by mute state.
	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		this.audioPlayer.setMuted(muted);
		if (!muted) {
			this.audioPlayer.unlock();
		}
		if (this.worker) {
			this.send({ type: 'audioMuted', muted });
		}
		this.syncMicCaptureState();
	}

	setCableConnected(connected: boolean): void {
		const next = Boolean(connected);
		this.cableConnected = next;
		if (this.worker) {
			this.send({ type: 'setCableConnected', connected: next });
		}
	}

	async attachSecondaryDisk(_slot: VmStorageSlot | null): Promise<void> {}

	setFocused(focused: boolean): void {
		this.focused = focused;
		if (!focused) this.releaseAllHeldKeys();
	}

	setVisible(_visible: boolean): void {}

	// the runtime sizes .vibebox-screen from getNativeDisplaySize and the canvas fills it
	setScale(_mode: 'fit' | 'fill' | 'fixed', _scale?: number): void {
		this.canvasRect = null;
		this.cachedFitMode = null;
		if (this.layer && this.layer.size > 0) {
			this.placeOverlay();
		}
	}

	// the host size the guest's EDID and dynamic VBE modes report (vibe_request_display_resize)
	requestGuestResize(width: number, height: number): void {
		const aligned = alignGuestDisplaySize(width, height);
		if (!aligned) return;
		if (aligned.width === this.width && aligned.height === this.height) {
			this.pendingGuestResize = null;
			return;
		}
		if (
			this.pendingGuestResize &&
			this.pendingGuestResize.width === aligned.width &&
			this.pendingGuestResize.height === aligned.height
		) {
			return;
		}
		if (this.worker && this.running) {
			this.pendingGuestResize = null;
			this.send({ type: 'displayResize', width: aligned.width, height: aligned.height });
		} else {
			this.pendingGuestResize = aligned;
		}
	}

	// nearest keeps guest pixels square; linear and crt both smooth (no CRT pass yet)
	setShaderMode(mode: 'nearest' | 'linear' | 'crt'): void {
		this.shaderMode = mode;
		if (this.canvas) {
			this.canvas.dataset.shaderMode = mode;
			this.canvas.style.imageRendering = mode === 'nearest' ? 'pixelated' : 'auto';
		}
		if (this.gl && this.glTexture) {
			const gl = this.gl;
			const filter = mode === 'nearest' ? gl.NEAREST : gl.LINEAR;
			gl.bindTexture(gl.TEXTURE_2D, this.glTexture);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
			if (this.backingImage && this.glTexWidth > 0 && this.glTexHeight > 0) {
				gl.drawArrays(gl.TRIANGLES, 0, 3);
			}
		}
		if (this.ctx) {
			this.ctx.imageSmoothingEnabled = mode !== 'nearest';
		}
	}

	// Holds boot frames in the Rust worker while the page's Windows boot splash covers the VM,
	// releasing on desktop or BSOD.
	setSplashHold(kind: WindowsBootSplashKind | null): void {
		this.splashHoldKind = kind;
		if (this.worker) {
			this.send({ type: 'splashHold', kind });
		}
	}

	setSplashReleaseListener(listener: ((reason: VibeDosSplashReleaseReason) => void) | null): void {
		this.splashReleaseListener = listener;
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return { width: this.width, height: this.height, isGraphical: this.isGraphical };
	}

	getInstance(): unknown {
		return this.worker;
	}

	// Always returns 'rust': vibeRustEngine runs strictly on Rust without TS fallback.
	// Return type keeps 'ts' in the union for callers (e.g. manager.ts) migrating off fallback checks.
	getActiveEngine(): 'rust' | 'ts' {
		return 'rust';
	}

	// per-window canvases on or off (only active in seamless mode). Turning them on updates
	// the layer from the last guest window list and repositions the overlay.
	setGuestWindowCanvases(enabled: boolean): void {
		const next = enabled && this.seamless;
		if (next === this.windowCanvases) return;
		this.windowCanvases = next;
		if (!next) {
			this.layer?.clear();
			this.lastOverlayKey = '';
			if (this.overlay) this.overlay.style.display = 'none';
			return;
		}
		if (this.overlay) this.overlay.style.display = '';
		this.layer?.update(this.lastWindows, this.width, this.height, this.canvas ?? undefined);
		this.placeOverlay();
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
		return {
			...this.host,
			audioActive: this.audioPlayer.isPlaying(),
			render: this.host.render ? { ...this.host.render } : null,
		};
	}

	setProfilerEnabled(enabled: boolean): void {
		this.send({ type: 'profilerSetEnabled', enabled });
	}

	setProfilerRecording(recording: boolean): void {
		this.send({ type: 'profilerSetRecording', recording });
	}

	resetProfiler(): void {
		this.lastProfileJson = null;
		this.lastDebuggerJson = null;
		this.send({ type: 'profilerReset' });
	}

	scanProfilerModules(): void {
		this.send({ type: 'profilerScanModules' });
	}

	requestProfilerPoll(includeDebugger = false, memAddr: number | null = null): void {
		this.send({ type: 'profilerPoll', includeDebugger, memAddr });
	}

	getCachedProfileJson(): string | null {
		return this.lastProfileJson;
	}

	getCachedDebuggerJson(): string | null {
		return this.lastDebuggerJson;
	}

	isProfilerPaused(): boolean {
		return this.profilerPaused;
	}

	setProfilerPaused(paused: boolean): void {
		this.profilerPaused = paused;
		this.send({ type: 'profilerSetPaused', paused });
	}

	addProfilerBreakpoint(addr: number): void {
		this.send({ type: 'profilerBpAdd', addr: addr >>> 0 });
	}

	removeProfilerBreakpoint(addr: number): void {
		this.send({ type: 'profilerBpRemove', addr: addr >>> 0 });
	}

	clearProfilerBreakpoints(): void {
		this.send({ type: 'profilerBpClear' });
	}

	private async handleHttpProxyRequest(
		msg: Extract<RustWorkerEvent, { type: 'http-proxy-request' }>,
		worker: Worker
	): Promise<void> {
		try {
			const cleanHeaders: Record<string, string> = {};
			for (const [k, v] of Object.entries(msg.headers)) {
				const lower = k.toLowerCase();
				if (
					lower === 'host' ||
					lower === 'proxy-connection' ||
					lower === 'connection' ||
					lower === 'accept-encoding' ||
					lower === 'content-length'
				) {
					continue;
				}
				cleanHeaders[k] = v;
			}
			const bodyPayload =
				msg.body && msg.body.byteLength > 0 && msg.method !== 'GET' && msg.method !== 'HEAD'
					? msg.body.slice()
					: undefined;
			const init = {
				method: msg.method,
				headers: cleanHeaders,
				redirect: 'follow' as const,
				...(bodyPayload ? { body: bodyPayload } : {}),
			};
			const g = globalThis as unknown as {
				__vibeosWispProxyFetch?: (
					url: string,
					init?: { method?: string; headers?: Record<string, string>; body?: Uint8Array<ArrayBuffer>; redirect?: RequestRedirect }
				) => Promise<Response>;
			};
			let proxyFetch = g.__vibeosWispProxyFetch;
			if (!proxyFetch) {
				try {
					const mod = await import('../browser');
					if (typeof mod.stompFetch === 'function') {
						proxyFetch = (url, reqInit) => mod.stompFetch(url, reqInit);
					}
				} catch {
					// Browser module unavailable (for example, headless Node test).
				}
			}
			let resp: Response;
			if (proxyFetch) {
				try {
					resp = await proxyFetch(msg.url, init);
				} catch {
					resp = await fetch(msg.url, init);
				}
			} else {
				resp = await fetch(msg.url, init);
			}
			const respHeaders: Record<string, string> = {};
			resp.headers.forEach((value, key) => {
				respHeaders[key.toLowerCase()] = value;
			});
			const body =
				msg.method === 'HEAD'
					? new Uint8Array(0)
					: new Uint8Array(await resp.arrayBuffer());
			if (this.destroyed || this.worker !== worker) return;
			this.callbacks.onNetActivity?.('rx');
			const transfer: Transferable[] = body.byteLength > 0 ? [body.buffer] : [];
			this.send(
				{
					type: 'http-proxy-response',
					requestId: msg.requestId,
					ok: true,
					status: resp.status,
					statusText: resp.statusText || 'OK',
					headers: respHeaders,
					body,
					...(resp.url ? { url: resp.url } : {}),
				},
				transfer
			);
		} catch (err) {
			if (this.destroyed || this.worker !== worker) return;
			this.send({
				type: 'http-proxy-response',
				requestId: msg.requestId,
				ok: false,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	onProfilerData(listener: ((data: { profileJson: string | null; debuggerJson: string | null; paused: boolean }) => void) | null): void {
		this.profilerListener = listener;
	}

	getEngineTelemetry(): RustEngineTelemetry {
		return this.buildEngineTelemetry();
	}

	getHotResumeHandleTable(): HotResumeHandleTable | null {
		return this.hotResumeTable;
	}

	getHotResumeSummary(): HotResumeTableSummary | null {
		return this.hotResumeTable ? this.hotResumeTable.toSummary() : null;
	}

	resumeHotAppHandle(appId: string): HotResumeAppAllocation | null {
		if (!this.hotResumeTable || !appId) return null;
		const alloc = this.hotResumeTable.resumeAppHandle(appId);
		this.publishHotResumeState();
		this.publishStats(false);
		return alloc;
	}

	syncHotResumeHandles(windows: readonly GuestWindowInfo[] = this.lastWindows): HotResumeTableSummary | null {
		if (!this.hotResumeTable) return null;
		if (this.syncGuestWindowsIntoHotResumeTable(windows)) {
			this.publishHotResumeState();
			this.publishStats(false);
		}
		return this.hotResumeTable.toSummary();
	}

	// the guest text screen, for tests and the debugger (refreshed twice a second)
	getTextScreen(): string {
		return this.text;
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

	capturePreview(): string | null {
		if (!this.canvas || !this.worker) return this.lastPreview;
		if (this.hasDirty) this.flushPresent();
		else if (this.gl && this.glTexture && this.glTexWidth > 0 && this.glTexHeight > 0) {
			this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
		}
		// the preview keeps the guest resolution (the canvas is sized to the frame). Shrinking it
		// to 320 px wide here, then again into the manager's preview box, blurred 8pt guest text
		// twice; the img element does the one smooth downscale at the size it is shown
		this.lastPreview = this.canvas.toDataURL('image/png');
		return this.lastPreview;
	}

	captureScreenshot(): string | null {
		if (!this.canvas || !this.worker) return this.lastScreenshot;
		if (this.hasDirty) this.flushPresent();
		else if (this.gl && this.glTexture && this.glTexWidth > 0 && this.glTexHeight > 0) {
			this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
		}
		this.lastScreenshot = this.canvas.toDataURL('image/png');
		return this.lastScreenshot;
	}

	// Seamless: the runtime keys the wallpaper out of requestSeamlessFrame's frames into its own
	// canvas (runtime.ts compositeSeamlessFrame), so the display canvas turns invisible but keeps
	// taking input, the guest window canvases stay on top, and the guest is asked for the size of
	// the vibeOS desktop (the browser window less the 26 px panel).
	setSeamlessMode(enabled: boolean, _onPointerNorm?: (normX: number, normY: number) => void): void {
		this.seamless = enabled;
		this.seamlessFrame = null;
		this.windowCanvases = enabled;
		this.send({ type: 'windowPolling', active: enabled });
		if (this.canvas) this.canvas.style.opacity = enabled ? '0' : '';
		if (enabled) {
			if (this.overlay) this.overlay.style.display = '';
			this.layer?.update(this.lastWindows, this.width, this.height, this.canvas ?? undefined);
			this.placeOverlay();
			this.requestGuestResize(window.innerWidth, Math.max(200, window.innerHeight - 26));
		} else {
			this.layer?.clear();
			this.lastOverlayKey = '';
			if (this.overlay) this.overlay.style.display = 'none';
		}
	}

	// the display canvas read back once per painted frame; the same object until something changes,
	// which the runtime takes as "no new frame"
	requestSeamlessFrame(): { width: number; height: number; rgba: Uint8ClampedArray } | null {
		if ((!this.seamless && this.paintedFrames === 0) || (!this.ctx && !this.gl) || !this.canvas || this.width <= 0 || this.height <= 0) return null;
		if (this.seamlessFrame && this.seamlessFrameAt === this.paintedFrames) return this.seamlessFrame;
		if (this.hasDirty) this.flushPresent();
		if (this.backingImage) {
			this.seamlessFrame = {
				width: this.backingImage.width,
				height: this.backingImage.height,
				rgba: this.backingImage.data,
			};
			this.seamlessFrameAt = this.paintedFrames;
			return this.seamlessFrame;
		}
		if (!this.ctx) return null;
		const img = this.ctx.getImageData(0, 0, this.width, this.height);
		this.seamlessFrame = { width: img.width, height: img.height, rgba: img.data };
		this.seamlessFrameAt = this.paintedFrames;
		return this.seamlessFrame;
	}

	// VBS2 native-win snapshots apply to VibeNativeWinSession; x86 worker sessions use VDS1 snapshots.
	saveNativeSnapshot(): Uint8Array | null {
		return null;
	}

	restoreNativeSnapshot(_bytes: Uint8Array): boolean {
		return false;
	}

	async saveState(): Promise<ArrayBuffer> {
		if (!this.worker) throw new Error('vibeDOS RS is not running');
		if (this.stateOpInFlight) throw new Error(`vibeDOS RS is busy with ${this.stateOpInFlight}`);
		this.stateOpInFlight = 'save';
		try {
			const saved = this.waitFor('saved') as Promise<Extract<RustWorkerEvent, { type: 'saved' }>>;
			this.send({ type: 'save' });
			const ev = await saved;
			return ev.vds;
		} finally {
			if (this.stateOpInFlight === 'save') this.stateOpInFlight = null;
		}
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		if (!this.worker) throw new Error('vibeDOS RS is not running');
		if (this.stateOpInFlight) throw new Error(`vibeDOS RS is busy with ${this.stateOpInFlight}`);
		this.stateOpInFlight = 'restore';
		this.running = false;
		this.paused = true;
		const gen = this.generation;
		try {
			this.guestMicDemanded = false;
			this.micCapture.stop();
			this.paintedFrames = 0;
			this.syncedGuestHwnds.clear();
			this.paintWindow = { frames: 0, ms: 0, tiles: 0, since: performance.now() };
			if (this.splashHoldKind !== null) {
				this.send({ type: 'splashHold', kind: this.splashHoldKind });
			}
			this.audioPlayer.clearQueue();
			this.send({ type: 'audioMuted', muted: this.audioMuted });
			const restored = this.waitFor('restored');
			const initialResize = this.pendingGuestResize ?? undefined;
			if (initialResize) {
				this.pendingGuestResize = null;
			}
			const restoreEpoch = this.nextFrameEpoch();
			this.send(
				initialResize
					? { type: 'restore', vds: buf, epoch: restoreEpoch, initialResize }
					: { type: 'restore', vds: buf, epoch: restoreEpoch },
				[buf]
			);
			await restored;
			if (this.destroyed || gen !== this.generation || !this.worker) return;
			this.running = true;
			this.paused = false;
			this.syncPointerAfterRestore?.();
			this.syncMicCaptureState();
			void this.hydrateHotResumeTable(this.generation);
			this.publishStats(false);
			this.send({ type: 'run' });
			vibeBoxStore.setState(this.vmId, 'running');
		} finally {
			if (this.stateOpInFlight === 'restore') this.stateOpInFlight = null;
		}
	}

	async getLiveDiskInfo(): Promise<{ size: number; sectorSize: number; drive: number; readOnly: boolean } | null> {
		return null;
	}

	async readLiveDisk(_offset: number, _length: number): Promise<Uint8Array> {
		throw new Error('vibeDOS RS has no live disk access yet');
	}

	async writeLiveDisk(_offset: number, _data: Uint8Array): Promise<void> {
		throw new Error('vibeDOS RS has no live disk access yet');
	}

	getStats(): VmSessionStats {
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: Math.max(1, Math.min(32, Math.floor(this.config.cpuCount ?? 1))),
			engine: this.engine,
			net: {
				txPackets: this.netStats?.framesFromGuest ?? 0,
				rxPackets: this.netStats?.framesToGuest ?? 0,
				txBytes: this.netStats?.bytesFromGuest ?? 0,
				rxBytes: this.netStats?.bytesToGuest ?? 0,
			},
			diskReads: this.diskReads,
			diskWrites: this.diskWrites,
		};
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.generation++;
		this.running = false;
		this.paused = false;
		this.unlockMouse();
		this.detachDisplay();
		this.stopWorker();
		this.releaseSessionGuestIp();
		this.audioPlayer.dispose();
		this.clearHotResumeState();
		if (globalThis.__vibeboxRustStats) delete globalThis.__vibeboxRustStats[this.vmId];
		if (globalThis.__vibeboxEngineTelemetry) delete globalThis.__vibeboxEngineTelemetry[this.vmId];
		if (activeVmSessions.get(this.vmId) === this) {
			activeVmSessions.delete(this.vmId);
			vibeBoxStore.setState(this.vmId, 'powered-off');
		}
	}
}
