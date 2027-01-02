// The machine Worker of vibeDOS RS: runs one vibe_dev::Machine (rust/crates/vibe-wasm) off the page
// thread and sends the page only the 64x64 tiles that changed, converted from guest VRAM by Rust.
//
// On a cross-origin isolated page the page hands this worker vibe-core-mt.wasm: the module runs on a
// shared WebAssembly.Memory and rayon's pool runs on vibeRustPoolWorker.ts Workers, so
// vibe_display_convert_batch converts up to 64 tiles at once in parallel. Rayon blocks the calling
// thread while the pool works, which the page thread cannot do, so the machine lives here. Without
// isolation the page sends vibe-core.wasm and the same calls run on this thread alone.
//
// Each frame: vibe_display_present lists the changed tiles in the tile header (layout in
// rust/crates/vibe-dev/src/display.rs), convert_batch fills the atlas, and the tiles are copied out
// packed into one transferable buffer for the page, which puts each at its rectangle. No full RGBA
// frame exists on this path. A frame is sent only after the page acknowledged the previous one;
// changes in between accumulate in Rust and go out with the next frame.
import { CatalogExtentBlockDevice } from './core/catalogExtentBlockDevice';
import { brotliDecode, isVds1Snapshot } from './core/brotliDecode';
import { initVibeHotFromBytes, isVibeHotReady, type VibeHotExports } from './core/vibeHot';
import type { GuestNic } from '../../dos/guestNic';
import { DEFAULT_WISP_URL, WispNetworkStack, type ProxyHttpRequest, type ProxyHttpResponse } from '../../dos/wispNet';
import { classifyBootFrame, type WindowsBootSplashKind } from './osBootSplash';
import type { GuestWindowEra, GuestWindowInfo, VibeDosSplashReleaseReason } from './vibeDosProtocol';
import { RustGuestPointer } from './vibeRustGuestPointer';
import { RUST_DISK_CHUNK, type GuestHwndSyncEvent, type RustPoolSetup, type RustRenderStats, type RustWorkerEvent, type RustWorkerRequest } from './vibeRustProtocol';
import { VibeWasmJitHost, type JitCoreExports } from './vibeWasmJitHost';

type WorkerRequest =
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

type WorkerEvent =
	| RustWorkerEvent
	| { type: 'frame'; seq: number; epoch: number; width: number; height: number; isGraphical: boolean; count: number; rects: ArrayBuffer; pixels: ArrayBuffer }
	| { type: 'screenSize'; width: number; height: number; isGraphical: boolean }
	| { type: 'splashRelease'; reason: VibeDosSplashReleaseReason }
	| { type: 'profilerData'; profileJson: string | null; debuggerJson: string | null; paused: boolean };

interface CoreExports {
	memory?: WebAssembly.Memory;
	__tls_size?: WebAssembly.Global;
	__tls_align?: WebAssembly.Global;
	vibe_alloc(len: number): number;
	vibe_alloc_aligned(size: number, align: number): number;
	vibe_free(ptr: number, len: number): void;
	vibe_pool_init(threads: number): number;
	vibe_pool_threads(): number;
	vibe_is_threaded(): number;
	vibe_create_machine(ramMb: number, cpuCount: number): number;
	vibe_disk_begin(h: number, drive: number, size: number): number;
	vibe_disk_chunk(h: number, drive: number, index: number): number;
	vibe_disk_attach_host(h: number, drive: number, size: number): number;
	vibe_restore_snapshot(h: number, ptr: number, len: number): number;
	vibe_save_snapshot?(h: number, outLenPtr: number): number;
	vibe_run_ms(h: number, maxInsns: number, budgetMs: number): number;
	vibe_is_halted(h: number): number;
	vibe_total_instructions(h: number): number;
	vibe_display_header(h: number): number;
	vibe_display_present(h: number): number;
	vibe_display_convert_batch(h: number, first: number, count: number): number;
	vibe_display_invalidate(h: number): void;
	vibe_get_framebuffer(h: number): number;
	vibe_get_screen_width(h: number): number;
	vibe_get_screen_height(h: number): number;
	vibe_guest_windows(h: number, scan: number): number;
	vibe_guest_windows_json(h: number): number;
	vibe_send_key(h: number, scancode: number, pressed: number): void;
	vibe_send_mouse(h: number, x: number, y: number, buttons: number): void;
	vibe_set_host_dom_cursor_active?(h: number, active: number): void;
	vibe_set_rust_cursor_suppression?(h: number, enabled: number): void;
	vibe_set_wince_mode?(h: number, enabled: number): void;
	vibe_mouse_move_abs?(h: number, x: number, y: number, buttons: number): number;
	vibe_mouse_set_pos?(h: number, x: number, y: number): void;
	vibe_mouse_move_rel?(h: number, dx: number, dy: number, buttons: number): number;
	vibe_mouse_button?(h: number, buttons: number): number;
	vibe_mouse_wheel?(h: number, notches: number): number;
	vibe_mouse_transport?(h: number): number;
	vibe_poll_cursor_suppression?(h: number): number;
	vibe_is_guest_cursor_suppressed?(h: number): number;
	vibe_sync_win16_display_cursor?(h: number): number;
	vibe_cursor_json?(h: number): number;
	vibe_cursor_bitmap_seq?(h: number): number;
	vibe_cursor_bitmap_width?(h: number): number;
	vibe_cursor_bitmap_height?(h: number): number;
	vibe_cursor_bitmap_hot_x?(h: number): number;
	vibe_cursor_bitmap_hot_y?(h: number): number;
	vibe_cursor_bitmap_ptr?(h: number): number;
	vibe_cursor_bitmap_len?(h: number): number;
	vibe_mouse_reporting(h: number): number;
	vibe_send_wheel(h: number, notches: number, buttons: number): number;
	vibe_ram_ptr(h: number): number;
	vibe_ram_len(h: number): number;
	vibe_ram_total_len?(h: number): number;
	vibe_cpu_reg(h: number, which: number): number;
	vibe_wake(h: number): void;
	vibe_mouse_protocol(h: number, id: number): number;
	vibe_input_state(h: number): number;
	vibe_request_display_resize(h: number, width: number, height: number): number;
	vibe_is_display_resize_active?(h: number): number;
	vibe_win32k_enable?(h: number, on: number): void;
	vibe_input_state2(h: number): number;
	vibe_input_state3(h: number): number;
	vibe_text_screen(h: number): number;
	vibe_text_len(h: number): number;
	vibe_last_error(h: number): number;
	vibe_last_error_len(h: number): number;
	vibe_panic_message(): number;
	vibe_panic_message_len(): number;
	vibe_mic_buf_ptr?(h: number): number;
	vibe_push_mic_pcm?(h: number, samples: number, sampleRate: number): void;
	vibe_is_audio_recording?(h: number): number;
	vibe_mix_audio_samples?(h: number, outPtr: number, frames: number, sampleRate: number): number;
	vibe_mix_audio_samples_nonzero?(h: number, outPtr: number, frames: number, sampleRate: number): number;
	vibe_net_poll_tx?(h: number, outPtr: number, maxLen: number): number;
	vibe_net_push_rx?(h: number, data: number, len: number): number;
	vibe_take_host_launch?(h: number, outPtr: number, maxLen: number): number;
	vibe_take_hwnd_sync?(h: number, outPtr: number, maxLen: number): number;
	vibe_profiler_set_enabled?(h: number, enabled: number): void;
	vibe_profiler_set_recording?(h: number, recording: number): void;
	vibe_profiler_reset?(h: number): void;
	vibe_profiler_scan_modules?(h: number): number;
	vibe_profiler_get_profile_json?(h: number, outLenPtr: number): number;
	vibe_profiler_get_debugger_json?(h: number, memAddr: bigint, outLenPtr: number): number;
	vibe_profiler_bp_add?(h: number, addr: number): void;
	vibe_profiler_bp_remove?(h: number, addr: number): void;
	vibe_profiler_bp_clear?(h: number): void;
	vibe_profiler_record_present_ms?(h: number, ms: number): void;
	vibe_profiler_set_paused?(h: number, paused: number): void;
	vibe_profiler_is_paused?(h: number): number;
	vibe_jit_state_ptr?(h: number): number;
	vibe_jit_sync_in?(h: number): number;
	vibe_jit_sync_out?(h: number): void;
	vibe_jit_fill_tlb?(h: number, va: number, isWrite: number): number;
	vibe_jit_compile_batch?(h: number, seedsPtr: number, seedCount: number, outLenPtr: number): number;
	vibe_jit_meta_ptr?(h: number): number;
	vibe_jit_meta_len?(h: number): number;
	vibe_jit_flush_code?(h: number): void;
}

// wasm32 addresses come back from exports as signed i32: every one past 2 GiB (XP and 7 guests with a
// streamed multi-GB disk get there) goes through >>> 0 before it indexes memory

// header offsets and sizes from rust/crates/vibe-dev/src/display.rs
const OFF_SEQ = 4;
const OFF_CONSUMED = 8;
const OFF_WIDTH = 12;
const OFF_HEIGHT = 16;
const OFF_ATLAS = 32;
const OFF_TILES = 36;
const TILE = 64;
const BATCH = 64;
const SLOT_BYTES = TILE * TILE * 4;

// guest instructions one slice may run; the time budget ends most slices first
const SLICE_MAX_INSTRUCTIONS = 120_000_000;
// a slice runs the guest this long, then the worker presents and reads messages (input, acks)
const SLICE_MS = 14;
// keep slices responsive while the previous frame is still presenting without fragmenting paints
const SLICE_INFLIGHT_MS = 12;
// brief contiguous slice boost right after user input (keys/click/wheel)
const INPUT_BURST_SLICE_MS = 12;
const INPUT_BURST_WINDOW_MS = 120;
// adaptive slice ramp for CPU-bound guests so WM_PAINT / BitBlt bursts finish before shipping
const BUSY_SLICE_STEP_MS = 2;
const BUSY_SLICE_MAX_MS = 24;
const BUSY_STREAK_THRESHOLD = 2;
// Coalesce tile presents at ~60 Hz so active app repaints ship whole instead of half-drawn fragments.
const PRESENT_MIN_INTERVAL_MS = 16;
let inputBurstUntilMs = 0;
let consecutiveBusySlices = 0;
let lastPresentProducedFrame = false;
let lastPresentTimeMs = 0;
// high-budget burst slice parameters while a live display resize batch is active
const RESIZE_BURST_MAX_INSNS = 2_000_000;
const RESIZE_BURST_SLICE_MS = 4;
const RESIZE_BURST_WALL_CAP_MS = 300;
const INITIAL_RESIZE_BURST_WALL_CAP_MS = 1200;
// Cap for holding intermediate old-resolution frames while a display resize completes.
const RESIZE_FRAME_HOLD_MAX_MS = 150;
// a pool Worker that never reports ready (blocked script, out of memory) fails the start
const POOL_READY_TIMEOUT_MS = 15_000;
// window list: walk the cached list this often, and look for one (a RAM scan) this often
const WINDOWS_POLL_MS = 50;
const WINDOWS_SCAN_MS = 3000;
const WINDOWS_SCAN_BACKOFF_MS = 15_000;
const LEGACY_SCAN_RAM_LIMIT = 1024 * 1024 * 1024;
const FRAME_ACK_WATCHDOG_MS = 500;
const STATS_MS = 500;
// cursor shape: polled at 250Hz (4ms) while active, backed off when busy CPU-bound or halted
const CURSOR_POLL_MS = 4;
const CURSOR_POLL_BUSY_MS = 8;
const CURSOR_POLL_HALTED_MS = 16;
// the threaded module's memory: 32 MiB initial as linked, 4 GiB maximum (XP's disk fits)
const MT_INITIAL_PAGES = 512;
const MT_MAXIMUM_PAGES = 65536;
// Reveal immediately on the first non-blank desktop frame with zero artificial splash hold.
const SPLASH_SAMPLE_INTERVAL_MS = 0;
const SPLASH_DESKTOP_CONFIRM_SAMPLES = 1;
const SPLASH_HOLD_MAX_MS = 300_000;

const post = (msg: WorkerEvent, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(msg, transfer);
const utf8 = new TextDecoder();

let x: CoreExports | null = null;
let memory: WebAssembly.Memory | null = null;
let jitHost: VibeWasmJitHost | null = null;
let shared = false;
let threads = 1;
let h = 0;
let header = 0;
let running = false;
let looping = false;
let restoring = false;
let inflight = false;
let inflightSinceMs = 0;
let frameEpoch = 0;
let failed = false;
let recycledRectsBuf: ArrayBuffer | null = null;
let recycledRectsView: Uint16Array | null = null;
let recycledPixelsBuf: ArrayBuffer | null = null;
let recycledPixelsView: Uint8Array | null = null;
let recycledPixelsU32: Uint32Array | null = null;
let lastPresentedSeq = -1;
let lastPresentedW = 0;
let lastPresentedH = 0;
let msgChain: Promise<void> = Promise.resolve();
let lifecycleOpsInFlight = 0;
const pool: Worker[] = [];
// streamed disks by BIOS drive number, read by Rust through env.vibe_host_disk_read
const streamed = new Map<number, CatalogExtentBlockDevice>();
const fetched = { packs: 0, bytes: 0, ms: 0, drive: 0 };

let lastStats = performance.now();
let lastInsns = 0;
const VIBE_HOT_WASM_URL = '/vibedos-wasm/vibe-hot.wasm';
const VIBE_HOT_CACHE_NAME = 'vibeos-vm-assets-v1';
let workerVibeHotPromise: Promise<VibeHotExports | null> | null = null;

function ensureWorkerVibeHotLoaded(): Promise<VibeHotExports | null> {
	if (isVibeHotReady()) return Promise.resolve(null);
	if (workerVibeHotPromise) return workerVibeHotPromise;
	if (typeof fetch !== 'function' || typeof WebAssembly === 'undefined') {
		return Promise.resolve(null);
	}
	const g = globalThis as { __vibeHotBytePromises?: Map<string, Promise<ArrayBuffer | null>> };
	const promise = (async (): Promise<VibeHotExports | null> => {
		try {
			let cache: Cache | null = null;
			let buf: ArrayBuffer | null = null;
			if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
				try {
					cache = await caches.open(VIBE_HOT_CACHE_NAME);
					const hit = await cache.match(VIBE_HOT_WASM_URL);
					if (hit && hit.ok) {
						buf = await hit.arrayBuffer();
					}
				} catch {
					cache = null;
				}
			}
			if (!buf) {
				const shared = g.__vibeHotBytePromises;
				const inflight = shared?.get(VIBE_HOT_WASM_URL);
				if (inflight) {
					buf = await inflight;
				}
			}
			if (!buf) {
				const res = await fetch(VIBE_HOT_WASM_URL);
				if (!res.ok) return null;
				buf = await res.arrayBuffer();
				if (cache) {
					try {
						void cache
							.put(
								VIBE_HOT_WASM_URL,
								new Response(buf.slice(0), { headers: { 'content-type': 'application/wasm' } }),
							)
							.catch(() => {});
					} catch {
						// Ignore Cache API quota errors.
					}
				}
			}
			return await initVibeHotFromBytes(buf);
		} catch {
			return null;
		}
	})();
	workerVibeHotPromise = promise;
	void promise.then((ex) => {
		if (!ex && workerVibeHotPromise === promise) workerVibeHotPromise = null;
	});
	return promise;
}

let lastWindowsPoll = 0;
let lastWindowsScan = -Infinity;
let lastWindowsMiss = false;
let lastWindowsJson = '';
let lastWindowsBytes: Uint8Array | null = null;
let windowPollingActive = false;
let lastCursorPoll = 0;
let lastRawCursorJson = '';
let lastRustCursorBitmapSeq = 0;
let lastRawCursorBytes: Uint8Array | null = null;
let lastRustGuestCursorOwned: boolean | null = null;
let lastWheelOk: boolean | null = null;
let hostDomCursorActive = true;
let needsCursorEraseNudge = false;
let cursorEraSet: string | null = null;
let lastValidCursorSet: string | null = null;
let lastValidCursorName = 'arrow';
let lastModernShapeKey = '';
let busyCursorStreak = 0;
const BUSY_CURSOR_DEBOUNCE = 2;
let ramView: Uint8Array | null = null;
let splashHoldKind: WindowsBootSplashKind | null = null;
let splashHoldSinceMs = 0;
let splashLastSampleMs = 0;
let splashDesktopSamples = 0;
let restoredMachine = false;
let wasmSliceWarmedUp = false;
let pendingDisplayResize: { width: number; height: number } | null = null;
let lastRequestedResizeW = 0;
let lastRequestedResizeH = 0;
let resizeHoldSinceMs = 0;
let resizeHoldReleased = false;
let lastMicDemand = false;
let lastMicDemandPollMs = 0;
const MIC_DEMAND_POLL_MS = 100;
let lastHostLaunchPollMs = 0;
const HOST_LAUNCH_POLL_MS = 16;
let audioMuted = true;
let lastAudioPollMs = 0;
let audioBufPtr = 0;
const AUDIO_SAMPLE_RATE = 44100;
const AUDIO_MAX_FRAMES = 4410;
let lastGraphical = true;
let cachedDvBuf: ArrayBuffer | null = null;
let cachedDv: DataView | null = null;
let cachedU8Buf: ArrayBuffer | null = null;
let cachedU8: Uint8Array | null = null;
let cachedU32Buf: ArrayBuffer | null = null;
let cachedU32: Uint32Array | null = null;
let cachedAudioF32Buf: ArrayBuffer | null = null;
let cachedAudioF32Ptr = 0;
let cachedAudioF32: Float32Array | null = null;
let haltedTimer: number | null = null;
let hasPendingAbs = false;
const pendingAbsSlot = { x: 0, y: 0, buttons: 0 };
let hasPendingRel = false;
const pendingRelSlot = { dx: 0, dy: 0, buttons: 0 };
let lastAppliedButtons = 0;
// Button edges (press/release) need at least one guest slice between them. A real browser click
// delivers pointerdown and pointerup back to back, and guests that poll the PS/2 aux queue (Windows CE)
// then only observe the final state, so the press is lost. Extra edges wait here, one per slice.
type QueuedMouse = { kind: 'pointer' | 'button'; x: number; y: number; buttons: number; edge: boolean };
const queuedMouse: QueuedMouse[] = [];
let guestRunSeq = 0;
let lastEdgeRunSeq = -1;
let edgeWaitSlices = 0;
const MAX_EDGE_WAIT_SLICES = 2;
let lastPointerX: number | null = null;
let lastPointerY: number | null = null;
const MIC_BUF_CAP = 16384;

function pollMicDemand(now = performance.now()): void {
	if (!x || !h || !x.vibe_is_audio_recording) return;
	if (lastMicDemandPollMs !== 0 && now - lastMicDemandPollMs < MIC_DEMAND_POLL_MS) return;
	lastMicDemandPollMs = now;
	const active = x.vibe_is_audio_recording(h) !== 0;
	if (active !== lastMicDemand) {
		lastMicDemand = active;
		post({ type: 'micDemand', active });
	}
}

function pollAudio(t0: number, t1: number): void {
	if (audioMuted || !x || !h || (!x.vibe_mix_audio_samples && !x.vibe_mix_audio_samples_nonzero)) {
		lastAudioPollMs = 0;
		return;
	}
	const prevMs = lastAudioPollMs > 0 ? lastAudioPollMs : t0;
	const elapsedSec = Math.max(0, Math.min(0.1, (t1 - prevMs) / 1000));
	lastAudioPollMs = t1;
	const frames = Math.min(AUDIO_MAX_FRAMES, Math.round(elapsedSec * AUDIO_SAMPLE_RATE));
	if (frames <= 0) return;
	if (!audioBufPtr) {
		const byteLen = AUDIO_MAX_FRAMES * 2 * 4;
		audioBufPtr = (x.vibe_alloc_aligned ? x.vibe_alloc_aligned(byteLen, 4) : x.vibe_alloc(byteLen)) >>> 0;
		if (!audioBufPtr) return;
	}
	let got = 0;
	let nonSilent = false;
	if (x.vibe_mix_audio_samples_nonzero) {
		const packed = x.vibe_mix_audio_samples_nonzero(h, audioBufPtr, frames, AUDIO_SAMPLE_RATE) >>> 0;
		got = packed >>> 1;
		nonSilent = (packed & 1) !== 0;
		if (got === 0 || !nonSilent) return;
	} else {
		got = x.vibe_mix_audio_samples!(h, audioBufPtr, frames, AUDIO_SAMPLE_RATE) >>> 0;
		if (got === 0) return;
	}
	const sampleCount = Math.min(got, AUDIO_MAX_FRAMES) * 2;
	const buf = mem();
	if (cachedAudioF32Buf !== buf || cachedAudioF32Ptr !== audioBufPtr || !cachedAudioF32) {
		cachedAudioF32Buf = buf;
		cachedAudioF32Ptr = audioBufPtr;
		cachedAudioF32 = new Float32Array(buf, audioBufPtr, AUDIO_MAX_FRAMES * 2);
	}
	const view = cachedAudioF32;
	if (!nonSilent) {
		for (let i = 0; i < sampleCount; i++) {
			const s = view[i];
			if (s !== 0 && Number.isFinite(s)) {
				nonSilent = true;
				break;
			}
		}
		if (!nonSilent) return;
	}
	const out = new Float32Array(sampleCount);
	out.set(view.subarray(0, sampleCount));
	post({ type: 'audioPcm', pcm: out.buffer, sampleRate: AUDIO_SAMPLE_RATE }, [out.buffer]);
}

const HOST_LAUNCH_BUF_LEN = 128;
let hostLaunchBufPtr = 0;

// Default guest MAC matching rust/crates/vibe-dev/src/{e1000,ne2000}.rs.
const DEFAULT_GUEST_MAC = new Uint8Array([0x52, 0x54, 0x00, 0x12, 0x34, 0x56]);
const NET_BUF_INITIAL_CAP = 2048;
const NET_MAX_TX_PER_SLICE = 64;
let wispUrl: string = DEFAULT_WISP_URL;
let guestIp: number | undefined;
let guestName: string | undefined;
let netEnabled = true;
let wispNet: WispNetworkStack | null = null;
let nextProxyReqId = 1;
const pendingProxyRequests = new Map<
	number,
	{ resolve: (resp: ProxyHttpResponse) => void; reject: (err: Error) => void }
>();
let netTxBufPtr = 0;
let netTxBufCap = 0;
let netRxBufPtr = 0;
let netRxBufCap = 0;
let netRxBackpressure = false;

function ensureNetTxBuf(minLen: number): number {
	if (!x) return 0;
	if (netTxBufPtr && netTxBufCap >= minLen) return netTxBufPtr;
	const nextCap = Math.max(NET_BUF_INITIAL_CAP, minLen);
	const ptr = x.vibe_alloc(nextCap) >>> 0;
	if (!ptr) return 0;
	if (netTxBufPtr && netTxBufCap) x.vibe_free(netTxBufPtr, netTxBufCap);
	netTxBufPtr = ptr;
	netTxBufCap = nextCap;
	return netTxBufPtr;
}

function ensureNetRxBuf(minLen: number): number {
	if (!x) return 0;
	if (netRxBufPtr && netRxBufCap >= minLen) return netRxBufPtr;
	const nextCap = Math.max(NET_BUF_INITIAL_CAP, minLen);
	const ptr = x.vibe_alloc(nextCap) >>> 0;
	if (!ptr) return 0;
	if (netRxBufPtr && netRxBufCap) x.vibe_free(netRxBufPtr, netRxBufCap);
	netRxBufPtr = ptr;
	netRxBufCap = nextCap;
	return netRxBufPtr;
}

function wakeForNet(): void {
	if (!x || !h || !running || failed) return;
	x.vibe_wake(h);
	if (haltedTimer !== null) {
		clearTimeout(haltedTimer);
		haltedTimer = null;
		tickChannel.port2.postMessage(0);
	}
}

const rustGuestNic: GuestNic = {
	mac: DEFAULT_GUEST_MAC,
	onTxFrame: null,
	onRxIrq: () => wakeForNet(),
	onRxRingFreed: null,
	receiveFrame(frame: Uint8Array): boolean {
		if (!x || !h || !restoredMachine || !x.vibe_net_push_rx || frame.length === 0) {
			return false;
		}
		const ptr = ensureNetRxBuf(frame.length);
		if (!ptr) return false;
		memU8().set(frame, ptr);
		const rc = x.vibe_net_push_rx(h, ptr, frame.length);
		if (rc === 1) {
			wakeForNet();
			return true;
		}
		if (rc === 0) {
			netRxBackpressure = true;
		}
		return false;
	},
	flushRxIrq(): void {
		wakeForNet();
	},
};

function closeWispNet(): void {
	wispNet?.close();
	wispNet = null;
	for (const pending of pendingProxyRequests.values()) {
		pending.reject(new Error('Network stack closed'));
	}
	pendingProxyRequests.clear();
	netRxBackpressure = false;
	rustGuestNic.onTxFrame = null;
	rustGuestNic.onRxRingFreed = null;
}

function hostHttpFetch(req: ProxyHttpRequest): Promise<ProxyHttpResponse> {
	return new Promise<ProxyHttpResponse>((resolve, reject) => {
		const requestId = nextProxyReqId++;
		pendingProxyRequests.set(requestId, { resolve, reject });
		const body = req.body ? req.body.slice() : undefined;
		const transfer: Transferable[] = body && body.byteLength > 0 ? [body.buffer] : [];
		post(
			{
				type: 'http-proxy-request',
				requestId,
				method: req.method,
				url: req.url,
				headers: req.headers,
				...(body ? { body } : {}),
			},
			transfer
		);
	});
}

function initWispNet(): void {
	closeWispNet();
	if (!netEnabled) return;
	if (!x || !x.vibe_net_poll_tx || !x.vibe_net_push_rx) return;
	wispNet = new WispNetworkStack(rustGuestNic, {
		wispUrl,
		httpFetcher: hostHttpFetch,
		...(guestIp !== undefined ? { guestIp } : {}),
		...(guestName ? { guestName } : {}),
		vlanEnabled: netEnabled,
	});
}

function pumpNet(): void {
	if (!netEnabled || !x || !h || !restoredMachine || !wispNet || !x.vibe_net_poll_tx) return;
	if (netRxBackpressure) {
		netRxBackpressure = false;
		rustGuestNic.onRxRingFreed?.();
	}
	let ptr = ensureNetTxBuf(NET_BUF_INITIAL_CAP);
	if (!ptr) return;
	for (let i = 0; i < NET_MAX_TX_PER_SLICE; i++) {
		let rc = x.vibe_net_poll_tx(h, ptr, netTxBufCap);
		if (rc < -1) {
			const needed = -rc;
			const grown = ensureNetTxBuf(needed);
			if (!grown) break;
			ptr = grown;
			rc = x.vibe_net_poll_tx(h, ptr, netTxBufCap);
		}
		if (rc <= 0) break;
		const frame = memU8().slice(ptr, ptr + rc);
		rustGuestNic.onTxFrame?.(frame);
	}
}

function pollHostLaunches(now = performance.now()): void {
	if (!x || !h || (!x.vibe_take_host_launch && !x.vibe_take_hwnd_sync)) return;
	if (lastHostLaunchPollMs !== 0 && now - lastHostLaunchPollMs < HOST_LAUNCH_POLL_MS) return;
	lastHostLaunchPollMs = now;
	if (!hostLaunchBufPtr) {
		hostLaunchBufPtr = x.vibe_alloc(HOST_LAUNCH_BUF_LEN) >>> 0;
		if (!hostLaunchBufPtr) return;
	}
	if (x.vibe_take_host_launch) {
		for (let i = 0; i < 8; i++) {
			const n = x.vibe_take_host_launch(h, hostLaunchBufPtr, HOST_LAUNCH_BUF_LEN) >>> 0;
			if (n === 0) break;
			const appId = str(hostLaunchBufPtr, n).trim();
			if (appId) {
				post({ type: 'hostLaunchApp', appId });
			}
		}
	}
	if (x.vibe_take_hwnd_sync) {
		for (let i = 0; i < 16; i++) {
			const n = x.vibe_take_hwnd_sync(h, hostLaunchBufPtr, 16) >>> 0;
			if (n < 16) break;
			const dv = memView();
			const base = hostLaunchBufPtr;
			if (dv.getUint8(base) !== 0x56 || dv.getUint8(base + 1) !== 1) continue;
			const opcode = dv.getUint8(base + 2);
			if (opcode !== 1 && opcode !== 2 && opcode !== 3) continue;
			const event: GuestHwndSyncEvent = {
				opcode,
				flags: dv.getUint8(base + 3),
				hwnd: dv.getUint32(base + 4, true),
				clientX: dv.getInt16(base + 8, true),
				clientY: dv.getInt16(base + 10, true),
				clientW: dv.getUint16(base + 12, true),
				clientH: dv.getUint16(base + 14, true),
			};
			if (opcode === 3) {
				event.metaChunk = new Uint8Array(dv.buffer.slice(base + 8, base + 16));
			}
			post({ type: 'hwndSync', event });
		}
	}
}

function emitScreenSize(): void {
	if (!x || !h) return;
	const width = x.vibe_get_screen_width(h);
	const height = x.vibe_get_screen_height(h);
	if (width > 0 && height > 0) {
		const isGraphical = isGuestGraphical(x, width, height);
		lastGraphical = isGraphical;
		post({ type: 'screenSize', width, height, isGraphical });
	}
}

function isDisplayResizeActive(): boolean {
	if (!x || !h || !x.vibe_is_display_resize_active) return false;
	return x.vibe_is_display_resize_active(h) !== 0;
}

function resetResizeFrameHold(): void {
	resizeHoldSinceMs = 0;
	resizeHoldReleased = false;
	lastRequestedResizeW = 0;
	lastRequestedResizeH = 0;
}

function pollResizeFrameHold(now: number): 'idle' | 'holding' | 'release' {
	if (!isDisplayResizeActive()) {
		if (resizeHoldSinceMs !== 0 || resizeHoldReleased) {
			const hadUnflushedHold = resizeHoldSinceMs !== 0 && !resizeHoldReleased;
			resetResizeFrameHold();
			return hadUnflushedHold ? 'release' : 'idle';
		}
		return 'idle';
	}
	if (resizeHoldReleased) return 'idle';
	if (resizeHoldSinceMs === 0) {
		resizeHoldSinceMs = now;
		return 'holding';
	}
	if (now - resizeHoldSinceMs >= RESIZE_FRAME_HOLD_MAX_MS) {
		resizeHoldReleased = true;
		return 'release';
	}
	return 'holding';
}

function invalidateDisplay(): void {
	lastPresentedSeq = -1;
	lastPresentedW = 0;
	lastPresentedH = 0;
	if (x && h) x.vibe_display_invalidate(h);
}

function runResizeBurstIfActive(wallCapMs = RESIZE_BURST_WALL_CAP_MS): boolean {
	if (!x || !h || !isDisplayResizeActive()) return false;
	const burstStart = performance.now();
	while (isDisplayResizeActive() && performance.now() - burstStart < wallCapMs) {
		if (jitHost) jitHost.runMs(RESIZE_BURST_MAX_INSNS, RESIZE_BURST_SLICE_MS);
		else x.vibe_run_ms(h, RESIZE_BURST_MAX_INSNS, RESIZE_BURST_SLICE_MS);
	}
	const doneAt = performance.now();
	if (!isDisplayResizeActive()) {
		resetResizeFrameHold();
		invalidateDisplay();
		if (!inflight) present(doneAt);
		emitScreenSize();
		return false;
	}
	const holdState = pollResizeFrameHold(doneAt);
	if (holdState === 'release') {
		invalidateDisplay();
		if (!inflight) present(doneAt);
		emitScreenSize();
	}
	return true;
}

function flushPendingDisplayResize(isInitial = false): void {
	if (!pendingDisplayResize || !x || !h || !restoredMachine) return;
	const { width, height } = pendingDisplayResize;
	pendingDisplayResize = null;
	if (isWinCeGuest()) {
		emitScreenSize();
		return;
	}
	if (isDisplayResizeActive() && width === lastRequestedResizeW && height === lastRequestedResizeH) {
		return;
	}
	resetResizeFrameHold();
	lastRequestedResizeW = width;
	lastRequestedResizeH = height;
	x.vibe_request_display_resize(h, width, height);
	invalidateDisplay();
	// Defer legacy full-RAM window table rescans while the guest handles the mode switch.
	lastWindowsScan = performance.now();
	if (isDisplayResizeActive()) {
		resizeHoldSinceMs = performance.now();
		resizeHoldReleased = false;
		runResizeBurstIfActive(isInitial ? INITIAL_RESIZE_BURST_WALL_CAP_MS : RESIZE_BURST_WALL_CAP_MS);
	} else {
		if (!inflight) present(performance.now());
		emitScreenSize();
	}
	wakeOnInput();
}

// guest RAM as a view of the module's memory, rebuilt when memory grows (the old buffer detaches or,
// for shared memory, stays at the old length)
function ram(): Uint8Array {
	const buf = mem();
	const ptr = x!.vibe_ram_ptr(h) >>> 0;
	const len = x!.vibe_ram_len(h);
	if (!ramView || ramView.buffer !== buf || ramView.byteOffset !== ptr || ramView.byteLength !== len) ramView = new Uint8Array(buf, ptr, len);
	return ramView;
}

function isWinCeGuestName(name: string | undefined): boolean {
	return Boolean(name && /win(?:dows\s*)?ce|embedded\s*compact/i.test(name));
}

function isWinCeGuest(): boolean {
	return cursorEraSet === 'wince' || isWinCeGuestName(guestName);
}

// Preserve Rust's hardware PIC-base WinCE detection (0x40/0x48) when vibeRustEngine sends
// cursorEra='win9x' for WinCE presets (especially CE 7 and Compact 2013).
function syncWinCeMode(): void {
	if (!x || !h || !x.vibe_set_wince_mode) return;
	if (isWinCeGuest()) {
		x.vibe_set_wince_mode(h, 1);
	} else if (cursorEraSet !== 'win9x') {
		x.vibe_set_wince_mode(h, 0);
	}
}

function syncWin16DisplayCursor(): void {
	if (!x || !h || isWinCeGuest() || (cursorEraSet !== 'win31' && cursorEraSet !== 'win9x')) return;
	const rustSync = typeof x.vibe_sync_win16_display_cursor === 'function';
	if (rustSync && hostDomCursorActive) {
		pointer.setRustManagesDisplayDrv(x.vibe_sync_win16_display_cursor!(h) !== 0);
	} else {
		pointer.setRustManagesDisplayDrv(false);
	}
}

const pointer = new RustGuestPointer({
	ram,
	screen: () => {
		const dv = memView();
		const w = dv.getUint32(header + OFF_WIDTH, true);
		const ht = dv.getUint32(header + OFF_HEIGHT, true);
		if (w > 0 && ht > 0) return { width: w, height: ht };
		return { width: x!.vibe_get_screen_width(h), height: x!.vibe_get_screen_height(h) };
	},
	reg: (which) => x!.vibe_cpu_reg(h, which),
	halted: () => x!.vibe_is_halted(h) !== 0,
	wake: () => x!.vibe_wake(h),
	mouseDelta: (dx, dy, buttons) => {
		if (x!.vibe_mouse_move_rel) x!.vibe_mouse_move_rel(h, dx, dy, buttons & 7);
		else x!.vibe_send_mouse(h, dx | 0, dy | 0, buttons & 7);
		syncWin16DisplayCursor();
	},
	mouseAbs: (ax, ay, buttons) => {
		if (x!.vibe_mouse_move_abs) x!.vibe_mouse_move_abs(h, ax, ay, buttons & 7);
		syncWin16DisplayCursor();
	},
	setPos: (px, py) => {
		x!.vibe_mouse_set_pos?.(h, px, py);
	},
	wheel: (notches, buttons) => (x!.vibe_mouse_wheel ? x!.vibe_mouse_wheel(h, notches) !== 0 : x!.vibe_send_wheel(h, notches, buttons) !== 0),
});

function isModernCursorEra(): boolean {
	return cursorEraSet === 'win7' || cursorEraSet === 'win81' || cursorEraSet === 'win10' || cursorEraSet === 'win11';
}

// NT 3.1/3.51 use Rust WinNt35CursorSuppressor while reusing the NT 4.0 host cursor icon set.
function cursorIconSetForEra(era: string | null): string | null {
	return era === 'nt35' ? 'nt4' : era;
}

// Disable Rust's synchronous full-RAM cursor suppressor for DOS/text guests and Windows Vista.
// On 1024 MiB Vista (tinyvista-clean.vds.br), mouse.rs skip_legacy_nt_scan only skips at >= 1536 MiB,
// so legacy NT4/XP/NT3.5 scans corrupt NT 6.0 win32k.sys (STOP 0x8E at win32k.sys+0xD3359).
function isWinVistaGuest(): boolean {
	return Boolean(guestName && /vista/i.test(guestName));
}

function shouldDisableRustCursorSuppression(): boolean {
	return cursorEraSet === null || isWinVistaGuest();
}

function shouldSkipLegacyWindowScan(): boolean {
	if (!lastGraphical || !x || !h) return true;
	if ((x.vibe_ram_total_len ? x.vibe_ram_total_len(h) : x.vibe_ram_len(h)) >= LEGACY_SCAN_RAM_LIMIT) return true;
	// guest_windows::detect only targets 32-bit Win16/Win9x/NT4/2k/XP/Win7; skip DOS and 8.1+.
	return cursorEraSet === null || cursorEraSet === 'win81' || cursorEraSet === 'win10' || cursorEraSet === 'win11';
}

function shouldSkipLegacyCursorScan(): boolean {
	if (!lastGraphical || !x || !h) return true;
	if ((x.vibe_ram_total_len ? x.vibe_ram_total_len(h) : x.vibe_ram_len(h)) >= LEGACY_SCAN_RAM_LIMIT) return true;
	if (cursorEraSet === null || isModernCursorEra() || cursorEraSet === 'nt4' || cursorEraSet === 'wince' || cursorEraSet === 'reactos') return true;
	return Boolean(guestName && /win(?:dows\s*)?ce|reactos/i.test(guestName)) || isWinCeGuestName(guestName);
}

function maybeNudgeEraseBakedCursor(): void {
	if (!needsCursorEraseNudge || !hostDomCursorActive || !x || !h || !lastGraphical) return;
	const sw = x.vibe_get_screen_width(h);
	const sh = x.vibe_get_screen_height(h);
	if (sw <= 0 || sh <= 0) return;
	const tr = x.vibe_mouse_transport?.(h) ?? 0;
	// WinCE guests use Ps2Aux (5) with a slow 0x60 drain; a synthetic boot-time move_abs
	// emits homing + corner IntelliMouse packets that flood IRQ12 and starve keyboard input.
	if (tr === 5 && isWinCeGuest()) {
		needsCursorEraseNudge = false;
		return;
	}
	const cx = Math.floor(sw / 2);
	const cy = Math.floor(sh / 2);
	const nx = cx > 0 ? cx - 1 : Math.min(sw - 1, cx + 1);
	// Absolute transports (1..4: Win32kHle, VBoxVmmDev, VmMouse, UsbTablet) and Ps2Aux (5)
	// take vibe_mouse_move_abs directly; SerialMouse (6) / InPortMouse (7) on Win 1.x/2.x/3.x
	// nudge via GuestKernelMouseSync so DISPLAY.DRV erases the baked centered cursor.
	if (tr === 5 && cursorEraSet === 'win9x' && !isWinCeGuest()) {
		needsCursorEraseNudge = false;
		pointer.pointer(nx, cy, 0);
	} else if (tr >= 1 && tr <= 5 && x.vibe_mouse_move_abs) {
		needsCursorEraseNudge = false;
		x.vibe_mouse_move_abs(h, nx, cy, 0);
	} else if (tr === 6 || tr === 7) {
		needsCursorEraseNudge = false;
		pointer.pointer(nx, cy, 0);
	}
}

function pollRustCursorBitmap(): boolean {
	if (!x!.vibe_cursor_bitmap_seq || !x!.vibe_cursor_bitmap_ptr || !x!.vibe_cursor_bitmap_len) return false;
	const seq = x!.vibe_cursor_bitmap_seq(h) >>> 0;
	if (seq === 0) return false;
	if (seq === lastRustCursorBitmapSeq) return true;
	const w = x!.vibe_cursor_bitmap_width?.(h) ?? 0;
	const ht = x!.vibe_cursor_bitmap_height?.(h) ?? 0;
	const len = x!.vibe_cursor_bitmap_len(h) >>> 0;
	const ptr = x!.vibe_cursor_bitmap_ptr(h) >>> 0;
	if (w > 0 && ht > 0 && ptr !== 0 && len === w * ht * 4) {
		const rgba = copyWasmBytes(ptr, len);
		const hotX = x!.vibe_cursor_bitmap_hot_x?.(h) ?? 0;
		const hotY = x!.vibe_cursor_bitmap_hot_y?.(h) ?? 0;
		lastRustCursorBitmapSeq = seq;
		busyCursorStreak = 0;
		post({ type: 'cursorImage', id: seq, width: w, height: ht, hotX, hotY, rgba }, [rgba.buffer as ArrayBuffer]);
		return true;
	}
	return false;
}

function pollCursor(now: number, force = false, intervalMs = CURSOR_POLL_MS): void {
	if (!force && now - lastCursorPoll < intervalMs) return;
	lastCursorPoll = now;
	// Rust MouseEngine owns guest RAM cursor suppression and RGBA bitmap extraction for every GUI era.
	const modLen = x!.vibe_poll_cursor_suppression?.(h) ?? 0;
	const hasRustBitmap = pollRustCursorBitmap();
	if (typeof x!.vibe_is_guest_cursor_suppressed === 'function') {
		const guestOwns = x!.vibe_is_guest_cursor_suppressed(h) === 0;
		if (guestOwns !== lastRustGuestCursorOwned) {
			lastRustGuestCursorOwned = guestOwns;
			post({ type: 'cursorGuestOwned', active: guestOwns });
			if (!guestOwns) {
				lastRawCursorJson = '';
				lastRawCursorBytes = null;
				lastModernShapeKey = '';
			}
		}
		if (guestOwns && !hasRustBitmap) {
			const allowLegacyFallback = (cursorEraSet === 'xp' || cursorEraSet === 'win31' || cursorEraSet === 'win9x' || cursorEraSet === 'nt4' || cursorEraSet === 'win2k') && modLen === 0;
			if (!allowLegacyFallback) {
				maybeNudgeEraseBakedCursor();
				return;
			}
		}
	}
	if (hasRustBitmap) {
		maybeNudgeEraseBakedCursor();
		return;
	}
	if (modLen > 0 && x!.vibe_cursor_json) {
		try {
			const cursorPtr = x!.vibe_cursor_json(h);
			if (matchesCachedBytes(cursorPtr, modLen, lastRawCursorBytes)) return;
			const rawJson = str(cursorPtr, modLen);
			if (rawJson === lastRawCursorJson) {
				lastRawCursorBytes = copyWasmBytes(cursorPtr, modLen);
				return;
			}
			const parsed = JSON.parse(rawJson) as { name: string | null; hidden: boolean };
			const set = cursorIconSetForEra(cursorEraSet) ?? 'win7';
			const resolvedName = parsed.name || lastValidCursorName || 'arrow';
			const isBusy = resolvedName === 'wait' || resolvedName === 'appstarting';
			if (isBusy) {
				if (++busyCursorStreak < BUSY_CURSOR_DEBOUNCE && lastValidCursorName !== resolvedName) {
					return;
				}
			} else {
				busyCursorStreak = 0;
			}
			lastRawCursorJson = rawJson;
			lastRawCursorBytes = copyWasmBytes(cursorPtr, modLen);
			if (parsed.name) {
				lastValidCursorSet = set;
				lastValidCursorName = parsed.name;
			}
			const key = `${set}|${resolvedName}|${parsed.hidden}`;
			if (key !== lastModernShapeKey) {
				lastModernShapeKey = key;
				post({ type: 'cursorShape', set, name: resolvedName, hidden: parsed.hidden });
			}
			maybeNudgeEraseBakedCursor();
			return;
		} catch {
			// Fall through to legacy cursor reader if JSON is malformed.
		}
	}
	if (cursorEraSet === 'win31' || cursorEraSet === 'win9x') {
		syncWin16DisplayCursor();
	}
	if (shouldSkipLegacyCursorScan()) return;
	const report = pointer.cursor();
	maybeNudgeEraseBakedCursor();
	if (!report) return;
	if (report.type === 'cursorGuestOwned') {
		post(report);
		return;
	}
	if (report.type === 'cursorImage') {
		busyCursorStreak = 0;
		if (report.rgba) post(report, [report.rgba.buffer as ArrayBuffer]);
		// Hold last valid guest cursor on transient null Win16 image instead of reverting to host cursor.
		return;
	}
	if (report.name) {
		const isBusy = report.name === 'wait' || report.name === 'appstarting';
		if (isBusy) {
			if (++busyCursorStreak < BUSY_CURSOR_DEBOUNCE && lastValidCursorName !== report.name) {
				// Let the next poll re-emit the same shape so busyCursorStreak can reach the threshold.
				pointer.invalidateLastShapeKey();
				return;
			}
		} else {
			busyCursorStreak = 0;
		}
		lastValidCursorSet = report.set;
		lastValidCursorName = report.name;
		post(report);
		return;
	}
	busyCursorStreak = 0;
	// Never emit a null cursor name on transient frames: hold the last valid guest cursor shape.
	const holdSet = lastValidCursorSet ?? report.set;
	const holdName = lastValidCursorName || 'arrow';
	post({ type: 'cursorShape', set: holdSet, name: holdName, hidden: report.hidden });
}
const win: RustRenderStats = { threads: 1, threaded: false, frames: 0, slices: 0, tiles: 0, convertMs: 0, runMs: 0, mips: 0, windowMs: 0 };

function mem(): ArrayBuffer {
	return memory!.buffer as ArrayBuffer;
}

function memView(): DataView {
	const buf = mem();
	if (cachedDvBuf !== buf || !cachedDv || cachedDv.byteLength !== buf.byteLength) {
		cachedDvBuf = buf;
		cachedDv = new DataView(buf);
	}
	return cachedDv;
}

function memU8(): Uint8Array {
	const buf = mem();
	if (cachedU8Buf !== buf || !cachedU8 || cachedU8.byteLength !== buf.byteLength) {
		cachedU8Buf = buf;
		cachedU8 = new Uint8Array(buf);
	}
	return cachedU8;
}

function memU32(): Uint32Array {
	const buf = mem();
	if (cachedU32Buf !== buf || !cachedU32 || cachedU32.byteLength !== buf.byteLength) {
		cachedU32Buf = buf;
		cachedU32 = new Uint32Array(buf);
	}
	return cachedU32;
}

function matchesCachedBytes(ptr: number, len: number, prev: Uint8Array | null): boolean {
	if (!ptr || !prev || prev.byteLength !== len) return false;
	const view = memU8();
	const base = ptr >>> 0;
	for (let i = 0; i < len; i++) {
		if (view[base + i] !== prev[i]) return false;
	}
	return true;
}

function copyWasmBytes(ptr: number, len: number): Uint8Array {
	const base = ptr >>> 0;
	return memU8().slice(base, base + len);
}

function str(ptr: number, len: number): string {
	if (!ptr || !len) return '';
	const view = memU8().subarray(ptr >>> 0, (ptr >>> 0) + len);
	return utf8.decode(shared ? view.slice() : view);
}

function terminatePool(): void {
	while (pool.length > 0) {
		try {
			pool.pop()!.terminate();
		} catch {
			// ignore teardown errors
		}
	}
}

function fail(err: unknown): void {
	if (failed) return;
	failed = true;
	running = false;
	terminatePool();
	let panic = '';
	try {
		if (x) panic = str(x.vibe_panic_message(), x.vibe_panic_message_len());
	} catch {
		// the instance trapped hard enough that even the panic hook is unreadable
	}
	post({ type: 'error', message: err instanceof Error ? err.message : String(err), panic });
}

// Starts `want` pool Workers and waits until each has instantiated the module on the shared memory
// with its own stack and TLS. They must be running before vibe_pool_init: rayon's build_global
// blocks this thread until every pool thread has started, and Chrome does not start a Worker whose
// creator is blocked, so a Worker created inside vibe_spawn_worker would never start.
async function startPool(module: WebAssembly.Module, want: number, preSpawned: Worker[] = []): Promise<void> {
	const ex = x!;
	const tlsSize = Math.max(ex.__tls_size!.value as number, 1);
	const tlsAlign = Math.max(ex.__tls_align!.value as number, 1);
	const stack = 1 << 20;
	let timer = 0;
	try {
		const waits = Array.from({ length: want }, (_, idx) => {
			const stackBase = ex.vibe_alloc_aligned(stack, 16) >>> 0;
			if (!stackBase) throw new Error(`vibe-core pool: out of memory allocating stack (${stack} bytes)`);
			const stackTop = stackBase + stack;
			const tls = ex.vibe_alloc_aligned(tlsSize, tlsAlign) >>> 0;
			if (!tls) throw new Error(`vibe-core pool: out of memory allocating TLS (${tlsSize} bytes)`);
			// keep new URL(...) inline inside new Worker(...) so Vite bundles the worker
			const w = preSpawned[idx] ?? new Worker(new URL('./vibeRustPoolWorker.ts', import.meta.url), { type: 'module' });
			if (!pool.includes(w)) pool.push(w);
			const setup: RustPoolSetup = { module, memory: memory!, stackTop, tls };
			w.postMessage(setup);
			return new Promise<void>((resolve, reject) => {
				w.onmessage = (ev: MessageEvent<{ type: string; message?: string }>) => {
					if (ev.data.type === 'instantiated') resolve();
					else if (ev.data.type === 'error') reject(new Error(`vibe-core pool worker: ${ev.data.message ?? 'failed'}`));
				};
				w.onerror = (ev) => reject(new Error(`vibe-core pool worker: ${ev.message || 'failed to load'}`));
			});
		});
		await Promise.race([
			Promise.all(waits),
			new Promise<void>((_, reject) => {
				timer = self.setTimeout(() => reject(new Error(`vibe-core pool: workers not instantiated after ${POOL_READY_TIMEOUT_MS} ms`)), POOL_READY_TIMEOUT_MS);
			}),
		]);
	} catch (err) {
		terminatePool();
		throw err;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

async function init(
	module: WebAssembly.Module,
	want: number,
	ramMb: number,
	cpuCount: number,
	opts?: { wispUrl?: string; guestIp?: number; guestName?: string; netEnabled?: boolean }
): Promise<void> {
	closeWispNet();
	terminatePool();
	if (opts?.wispUrl) wispUrl = opts.wispUrl;
	guestIp = opts?.guestIp;
	guestName = opts?.guestName;
	netEnabled = opts?.netEnabled ?? true;
	netTxBufPtr = 0;
	netTxBufCap = 0;
	netRxBufPtr = 0;
	netRxBufCap = 0;
	audioBufPtr = 0;
	cachedAudioF32Buf = null;
	cachedAudioF32Ptr = 0;
	cachedAudioF32 = null;
	hostLaunchBufPtr = 0;
	profilerLenPtr = 0;
	recycledRectsBuf = null;
	recycledRectsView = null;
	recycledPixelsBuf = null;
	recycledPixelsView = null;
	recycledPixelsU32 = null;
	lastPresentedSeq = -1;
	lastPresentedW = 0;
	lastPresentedH = 0;
	inflight = false;
	inflightSinceMs = 0;
	resetResizeFrameHold();
	const cappedWant = Math.min(4, Math.max(1, Math.floor(want) || 1));
	// Warm vibe-hot.wasm Rust Brotli decoder concurrently via shared Cache API lookup.
	void ensureWorkerVibeHotLoaded();
	shared = WebAssembly.Module.imports(module).some((i) => i.kind === 'memory');
	if (shared) {
		try {
			memory = new WebAssembly.Memory({ initial: MT_INITIAL_PAGES, maximum: MT_MAXIMUM_PAGES, shared: true });
		} catch (err) {
			const reason = err instanceof Error ? err.message : String(err);
			shared = false;
			memory = null;
			throw new Error(`vibe-core-mt: shared memory allocation failed (${reason}); fallback to single-threaded vibe-core.wasm required`);
		}
	}
	const preSpawned: Worker[] = [];
	if (shared && cappedWant > 1) {
		for (let i = 0; i < cappedWant; i++) {
			const w = new Worker(new URL('./vibeRustPoolWorker.ts', import.meta.url), { type: 'module' });
			pool.push(w);
			preSpawned.push(w);
		}
	}
	let spawned = 0;
	const env: Record<string, unknown> = {
		vibe_host_now_ms: () => performance.now(),
		vibe_host_wall_ms: () => Date.now(),
		vibe_host_disk_read: (drive: number, off: number, ptr: number, len: number): number => {
			const dev = streamed.get(drive);
			if (!dev || off % 512 !== 0 || len % 512 !== 0) return -1;
			return dev.readSectorsInto(off / 512, len / 512, new Uint8Array(mem(), ptr >>> 0, len)) ? 0 : -1;
		},
		// rayon hands each pool thread's handle to one of the Workers startPool started
		vibe_spawn_worker: (handle: number) => {
			const w = pool[spawned++];
			if (!w) throw new Error('vibe-core pool: more threads than workers');
			w.postMessage({ handle });
		},
	};
	if (memory) env.memory = memory;
	let instance: WebAssembly.Instance;
	try {
		instance = await WebAssembly.instantiate(module, { env: env as WebAssembly.ModuleImports });
	} catch (err) {
		terminatePool();
		throw err;
	}
	x = instance.exports as unknown as CoreExports;
	if (!memory) memory = x.memory!;
	// the pool must exist before any parallel work (restore copies pages on it); vibe_pool_init
	// returns once every pool thread runs
	if (shared && cappedWant > 1) {
		await startPool(module, cappedWant, preSpawned);
		if (x.vibe_pool_init(cappedWant) !== 0) {
			terminatePool();
			throw new Error('vibe_pool_init failed');
		}
	}
	threads = x.vibe_pool_threads();
	h = x.vibe_create_machine(ramMb, cpuCount);
	header = x.vibe_display_header(h) >>> 0;
	win.threads = threads;
	win.threaded = shared;
	post({ type: 'ready', threads, threaded: shared });
}

function isZero(bytes: Uint8Array): boolean {
	const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >>> 2);
	for (let i = 0; i < words.length; i++) if (words[i] !== 0) return false;
	for (let i = words.length << 2; i < bytes.byteLength; i++) if (bytes[i] !== 0) return false;
	return true;
}

// chunks the page sent that are all zeros stay unallocated in Rust and read as zeros
function putChunk(drive: number, index: number, bytes: Uint8Array): void {
	if (isZero(bytes)) return;
	const ptr = x!.vibe_disk_chunk(h, drive, index) >>> 0;
	if (!ptr) throw new Error(`out of memory for disk 0x${drive.toString(16)} chunk ${index}`);
	new Uint8Array(mem(), ptr, bytes.byteLength).set(bytes);
}

// Rust waits inside a disk read while a pack downloads, so the fetch is a synchronous XHR (allowed
// in workers); a pack that fails reads as zeros and is logged
function fetchPackSync(drive: number, url: string): Uint8Array | null {
	const t0 = performance.now();
	try {
		const xhr = new XMLHttpRequest();
		xhr.open('GET', url, false);
		xhr.responseType = 'arraybuffer';
		xhr.send();
		if (xhr.status < 200 || xhr.status >= 300) throw new Error(`HTTP ${xhr.status}`);
		const bytes = new Uint8Array(xhr.response as ArrayBuffer);
		fetched.packs++;
		fetched.bytes += bytes.byteLength;
		fetched.ms += performance.now() - t0;
		fetched.drive = drive;
		return bytes;
	} catch (err) {
		console.error(`vibeDOS RS: disk 0x${drive.toString(16)} pack ${url} failed: ${err instanceof Error ? err.message : String(err)}`);
		return null;
	}
}

function preloadSmallExtentBasePacks(dev: CatalogExtentBlockDevice): void {
	// Preload small disks (<= 48 packs and <= 64 MiB logical) and compact OS disks
	// (<= 16 packs and <= 256 MiB logical, such as winnt31 at 9 packs / ~21 MiB compressed)
	// in the background so first app launches do not stall inside synchronous fetchPackSync XHRs.
	const isSmallLogical = dev.packUrls.length <= 48 && dev.sizeBytes <= 64 * 1024 * 1024;
	const isCompactPackSet = dev.packUrls.length <= 16 && dev.sizeBytes <= 256 * 1024 * 1024;
	if (dev.packUrls.length === 0 || (!isSmallLogical && !isCompactPackSet)) return;
	const baseIds: number[] = [];
	for (let i = 0; i < dev.packUrls.length; i++) {
		if (/-base-\d+\.vpack(?:\.br)?$/i.test(dev.packUrls[i])) {
			baseIds.push(i);
		}
	}
	const targetIds = baseIds.length > 0 ? baseIds : dev.packUrls.slice(0, 4).map((_, i) => i);
	const fetchAsync = async (url: string): Promise<Uint8Array> => {
		const res = await fetch(url);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return new Uint8Array(await res.arrayBuffer());
	};
	for (const id of targetIds) {
		void dev.preloadPacks(fetchAsync, [id]).catch(() => {
			// Fall back to synchronous fetchPackSync if background preload fails.
		});
	}
}

function attachStreamed(drive: number, map: ArrayBuffer): void {
	const dev = CatalogExtentBlockDevice.fromExtentMapBytes(new Uint8Array(map), {
		readOnly: true,
		syncPackLoader: (_packId, url) => fetchPackSync(drive, url),
	});
	streamed.set(drive, dev);
	if (x!.vibe_disk_attach_host(h, drive, dev.sizeBytes) !== 0) throw new Error(`disk 0x${drive.toString(16)}: attach failed`);
	preloadSmallExtentBasePacks(dev);
}

function reportFetches(): void {
	if (!fetched.packs) return;
	post({ type: 'diskFetch', drive: fetched.drive, packs: fetched.packs, bytes: fetched.bytes, ms: fetched.ms });
	fetched.packs = 0;
	fetched.bytes = 0;
	fetched.ms = 0;
}

async function restore(vds: ArrayBuffer, initialResize?: { width: number; height: number }): Promise<void> {
	const t0 = performance.now();
	const input = new Uint8Array(vds);
	let raw: Uint8Array = input;
	if (!isVds1Snapshot(input)) {
		if (!isVibeHotReady()) await ensureWorkerVibeHotLoaded();
		raw = brotliDecode(input);
		if (!isVds1Snapshot(raw)) {
			throw new Error('Decompressed vibeDOS snapshot does not start with VDS1 magic.');
		}
	}
	const len = raw.byteLength;
	const ptr = x!.vibe_alloc(len) >>> 0;
	if (!ptr) throw new Error(`restore: out of memory allocating ${len} bytes`);
	memU8().set(raw, ptr);
	syncWinCeMode();
	x!.vibe_set_rust_cursor_suppression?.(h, shouldDisableRustCursorSuppression() ? 0 : 1);
	const rc = x!.vibe_restore_snapshot(h, ptr, len);
	x!.vibe_free(ptr, len);
	reportFetches();
	if (rc !== 0) throw new Error(str(x!.vibe_last_error(h), x!.vibe_last_error_len(h)) || 'restore failed');
	syncWinCeMode();
	ramView = null;
	cachedDvBuf = null;
	cachedDv = null;
	cachedU8Buf = null;
	cachedU8 = null;
	cachedU32Buf = null;
	cachedU32 = null;
	cachedAudioF32Buf = null;
	cachedAudioF32Ptr = 0;
	cachedAudioF32 = null;
	restoredMachine = true;
	const jitMem = memory ?? x!.memory;
	jitHost?.dispose();
	jitHost = jitMem ? new VibeWasmJitHost({ ...(x as CoreExports), memory: jitMem } as JitCoreExports, h) : null;
	x!.vibe_win32k_enable?.(h, 1);
	pointer.reset();
	pointer.setHostDomCursorActive(hostDomCursorActive);
	lastValidCursorSet = cursorIconSetForEra(cursorEraSet);
	lastValidCursorName = 'arrow';
	lastModernShapeKey = '';
	lastRawCursorJson = '';
	lastRustCursorBitmapSeq = 0;
	lastRawCursorBytes = null;
	lastRustGuestCursorOwned = null;
	lastWindowsScan = -Infinity;
	lastWindowsMiss = false;
	lastWindowsJson = '';
	lastWindowsBytes = null;
	hasPendingAbs = false;
	hasPendingRel = false;
	lastAppliedButtons = 0;
	lastPointerX = null;
	lastPointerY = null;
	lastAudioPollMs = 0;
	needsCursorEraseNudge = hostDomCursorActive;
	x!.vibe_set_host_dom_cursor_active?.(h, hostDomCursorActive ? 1 : 0);
	syncWin16DisplayCursor();
	splashHoldSinceMs = 0;
	splashLastSampleMs = 0;
	splashDesktopSamples = 0;
	resetResizeFrameHold();
	const restoredW = x!.vibe_get_screen_width(h);
	const restoredH = x!.vibe_get_screen_height(h);
	if (restoredW > 0 && restoredH > 0) {
		// Emit actual guest dimensions immediately so the canvas never stays at the 720x400 default
		// while splashHold or an empty present defers the first frame.
		emitScreenSize();
		if (!isWinCeGuest()) {
			const cx = Math.floor(restoredW / 2);
			const cy = Math.floor(restoredH / 2);
			x!.vibe_mouse_set_pos?.(h, cx, cy);
		}
	}
	const hasInitialResize = Boolean(
		initialResize &&
		Number.isFinite(initialResize.width) &&
		Number.isFinite(initialResize.height) &&
		initialResize.width > 0 &&
		initialResize.height > 0
	);
	const initialResizeDiffers = Boolean(
		hasInitialResize &&
		(initialResize!.width !== restoredW || initialResize!.height !== restoredH)
	);
	invalidateDisplay();
	inflight = false;
	inflightSinceMs = 0;
	lastCursorPoll = 0;
	const now = performance.now();
	if (!wasmSliceWarmedUp) {
		// Shift the one-time ~34 ms V8 WASM interpreter tier-up into restore while the cover is up.
		wasmSliceWarmedUp = true;
		x!.vibe_run_ms(h, 500, 5.0);
	}
	pollCursor(now, true);
	if (initialResizeDiffers && !isWinCeGuest()) {
		// Arm the resize gate BEFORE tick-0 present so the restored wrong-aspect frame
		// never flashes/stretches before the initial display resize runs.
		pendingDisplayResize = { width: initialResize!.width, height: initialResize!.height };
		flushPendingDisplayResize(true);
		maybeNudgeEraseBakedCursor();
	} else {
		present(now);
		maybeNudgeEraseBakedCursor();
	}
	pollMicDemand();
	initWispNet();
	post({ type: 'restored', ms: performance.now() - t0 });
	if (hasInitialResize && !initialResizeDiffers && !isWinCeGuest()) {
		// Inform EDID/VBE of the matching target size without invalidating or re-presenting
		// the already-presented restored frame.
		x!.vibe_request_display_resize(h, initialResize!.width, initialResize!.height);
		if (isDisplayResizeActive()) {
			resetResizeFrameHold();
			lastRequestedResizeW = initialResize!.width;
			lastRequestedResizeH = initialResize!.height;
			resizeHoldSinceMs = performance.now();
			resizeHoldReleased = false;
			runResizeBurstIfActive(INITIAL_RESIZE_BURST_WALL_CAP_MS);
		}
	}
}

function saveSnapshot(): void {
	if (!x || !h || !restoredMachine) {
		post({ type: 'error', message: 'vibeDOS RS is not running', panic: '' });
		return;
	}
	if (!x.vibe_save_snapshot) {
		post({ type: 'error', message: 'vibeDOS RS WASM build does not export vibe_save_snapshot', panic: '' });
		return;
	}
	const lenPtr = x.vibe_alloc(4) >>> 0;
	if (!lenPtr) {
		post({ type: 'error', message: 'save: out of memory', panic: '' });
		return;
	}
	let dataPtr = 0;
	let len = 0;
	try {
		dataPtr = x.vibe_save_snapshot(h, lenPtr) >>> 0;
		len = memView().getUint32(lenPtr, true);
	} finally {
		x.vibe_free(lenPtr, 4);
	}
	if (!dataPtr || !len) {
		if (dataPtr && len) x.vibe_free(dataPtr, len);
		post({ type: 'error', message: str(x.vibe_last_error(h), x.vibe_last_error_len(h)) || 'save failed', panic: '' });
		return;
	}
	try {
		const out = new Uint8Array(len);
		out.set(memU8().subarray(dataPtr, dataPtr + len));
		post({ type: 'saved', vds: out.buffer }, [out.buffer]);
	} finally {
		x.vibe_free(dataPtr, len);
	}
}

function isGuestGraphical(ex: CoreExports, width: number, height: number): boolean {
	// Standard VGA text mode is 720x400; any other resolution (e.g. 800x600, 1024x768)
	// is graphical, so avoid calling vibe_text_screen() on every frame in Windows guests.
	if (width !== 720 || height !== 400) return true;
	ex.vibe_text_screen(h);
	return ex.vibe_text_len(h) === 0;
}

function setSplashHold(kind: WindowsBootSplashKind | null): void {
	const wasHeld = splashHoldKind !== null;
	splashHoldKind = kind;
	splashHoldSinceMs = 0;
	splashLastSampleMs = 0;
	splashDesktopSamples = 0;
	if (wasHeld && kind === null && x && h) {
		flushPendingDisplayResize();
		invalidateDisplay();
	}
}

// Classify the guest screen while the page's era boot splash covers the VM.
// Returns the release reason when the splash should lift, or null while holding.
function sampleSplashHold(ex: CoreExports, now: number): VibeDosSplashReleaseReason | null {
	if (splashHoldSinceMs === 0) splashHoldSinceMs = now;
	let reason: VibeDosSplashReleaseReason | null = null;
	if (now - splashHoldSinceMs >= SPLASH_HOLD_MAX_MS) {
		reason = 'timeout';
	} else if (SPLASH_SAMPLE_INTERVAL_MS <= 0 || splashLastSampleMs === 0 || now - splashLastSampleMs >= SPLASH_SAMPLE_INTERVAL_MS) {
		splashLastSampleMs = now;
		const width = ex.vibe_get_screen_width(h);
		const height = ex.vibe_get_screen_height(h);
		const graphical = isGuestGraphical(ex, width, height);
		const screenText = str(ex.vibe_text_screen(h), ex.vibe_text_len(h));
		// Resolve framebuffer pointer and memory view after text-screen calls so memory.grow cannot detach rgba.
		const ptr = ex.vibe_get_framebuffer(h) >>> 0;
		if (ptr && width > 0 && height > 0) {
			const rgba = new Uint8ClampedArray(mem(), ptr, width * height * 4);
			const cls = classifyBootFrame({ width, height, rgba }, graphical, splashHoldKind, screenText);
			if (cls === 'bsod-or-error') {
				reason = 'error';
			} else if (cls === 'desktop-or-ui') {
				if (++splashDesktopSamples >= SPLASH_DESKTOP_CONFIRM_SAMPLES) reason = 'desktop';
			} else {
				splashDesktopSamples = 0;
			}
		} else {
			splashDesktopSamples = 0;
		}
	}
	if (reason !== null) {
		splashHoldKind = null;
		splashHoldSinceMs = 0;
		splashLastSampleMs = 0;
		splashDesktopSamples = 0;
		flushPendingDisplayResize();
	}
	return reason;
}

function present(now: number): void {
	lastPresentProducedFrame = false;
	const ex = x!;
	let released: VibeDosSplashReleaseReason | null = null;
	if (splashHoldKind !== null) {
		released = sampleSplashHold(ex, now);
		if (released === null) return;
		// Publish the full frame before splashRelease so the canvas already holds the live
		// desktop or BSOD on the exact frame the page lifts the splash.
		invalidateDisplay();
	}
	if (pendingDisplayResize !== null) return;
	const holdState = pollResizeFrameHold(now);
	if (holdState === 'holding') return;
	if (holdState === 'release') {
		invalidateDisplay();
	}
	syncWin16DisplayCursor();
	const t0 = performance.now();
	const n = ex.vibe_display_present(h);
	let dv = memView();
	const seq = dv.getUint32(header + OFF_SEQ, true);
	if (seq & 1) {
		if (released !== null) {
			pollCursor(now, true);
			post({ type: 'splashRelease', reason: released });
		}
		return;
	}
	if (n === 0) {
		dv.setUint32(header + OFF_CONSUMED, seq, true);
		if (holdState === 'release') emitScreenSize();
		if (released !== null) {
			pollCursor(now, true);
			post({ type: 'splashRelease', reason: released });
		}
		return;
	}
	const width = dv.getUint32(header + OFF_WIDTH, true);
	const height = dv.getUint32(header + OFF_HEIGHT, true);
	if (width === 0 || height === 0) return;
	if (seq === lastPresentedSeq && width === lastPresentedW && height === lastPresentedH) {
		dv.setUint32(header + OFF_CONSUMED, seq, true);
		if (holdState === 'release') emitScreenSize();
		if (released !== null) {
			pollCursor(now, true);
			post({ type: 'splashRelease', reason: released });
		}
		return;
	}
	const isGraphical = isGuestGraphical(ex, width, height);
	lastGraphical = isGraphical;
	// Re-acquire DataView after isGuestGraphical because WASM calls may grow memory.
	dv = memView();
	const atlas = dv.getUint32(header + OFF_ATLAS, true);
	const rectsNeeded = n * 4 * 2;
	let rectsBuf: ArrayBuffer;
	let rects: Uint16Array;
	if (recycledRectsBuf && recycledRectsBuf.byteLength >= rectsNeeded) {
		rectsBuf = recycledRectsBuf;
		rects =
			recycledRectsView && recycledRectsView.buffer === rectsBuf && recycledRectsView.length >= n * 4
				? recycledRectsView
				: new Uint16Array(rectsBuf);
		recycledRectsBuf = null;
		recycledRectsView = null;
	} else {
		rectsBuf = new ArrayBuffer(rectsNeeded);
		rects = new Uint16Array(rectsBuf);
	}
	let total = 0;
	let allFullTiles = true;
	for (let i = 0; i < n; i++) {
		const t = dv.getUint32(header + OFF_TILES + i * 4, true);
		const x0 = (t & 0xffff) * TILE;
		const y0 = (t >>> 16) * TILE;
		const w = Math.min(TILE, width - x0);
		const th = Math.min(TILE, height - y0);
		const ri = i * 4;
		rects[ri] = x0;
		rects[ri + 1] = y0;
		rects[ri + 2] = w;
		rects[ri + 3] = th;
		total += w * th * 4;
		if (w !== TILE || th !== TILE) allFullTiles = false;
	}
	let pixelsBuf: ArrayBuffer;
	let pixels: Uint8Array;
	let pixelsU32: Uint32Array | null;
	if (recycledPixelsBuf && recycledPixelsBuf.byteLength >= total) {
		pixelsBuf = recycledPixelsBuf;
		pixels =
			recycledPixelsView && recycledPixelsView.buffer === pixelsBuf && recycledPixelsView.byteLength >= total
				? recycledPixelsView
				: new Uint8Array(pixelsBuf);
		pixelsU32 =
			recycledPixelsU32 && recycledPixelsU32.buffer === pixelsBuf
				? recycledPixelsU32
				: (pixelsBuf.byteLength & 3) === 0
					? new Uint32Array(pixelsBuf)
					: null;
		recycledPixelsBuf = null;
		recycledPixelsView = null;
		recycledPixelsU32 = null;
	} else {
		pixelsBuf = new ArrayBuffer(total);
		pixels = new Uint8Array(pixelsBuf);
		pixelsU32 = (total & 3) === 0 ? new Uint32Array(pixelsBuf) : null;
	}
	let off = 0;
	for (let first = 0; first < n; first += BATCH) {
		const done = ex.vibe_display_convert_batch(h, first, BATCH);
		// a conversion may grow memory, which replaces (or detaches) the buffer
		const srcU8 = memU8();
		let allFull = allFullTiles && done > 0;
		if (!allFullTiles && done > 0) {
			allFull = true;
			for (let i = 0; i < done; i++) {
				const r = (first + i) * 4;
				if (rects[r + 2] !== TILE || rects[r + 3] !== TILE) {
					allFull = false;
					break;
				}
			}
		}
		if (allFull) {
			const batchBytes = done * SLOT_BYTES;
			pixels.set(srcU8.subarray(atlas, atlas + batchBytes), off);
			off += batchBytes;
		} else if (pixelsU32 && (atlas & 3) === 0) {
			const srcU32 = memU32();
			const atlasU32 = atlas >>> 2;
			const slotWords = SLOT_BYTES >>> 2;
			let offU32 = off >>> 2;
			for (let i = 0; i < done; i++) {
				const r = (first + i) * 4;
				const words = rects[r + 2] * rects[r + 3];
				const srcWordOff = atlasU32 + i * slotWords;
				pixelsU32.set(srcU32.subarray(srcWordOff, srcWordOff + words), offU32);
				offU32 += words;
			}
			off = offU32 << 2;
		} else {
			for (let i = 0; i < done; i++) {
				const r = (first + i) * 4;
				const bytes = rects[r + 2] * rects[r + 3] * 4;
				const srcOff = atlas + i * SLOT_BYTES;
				pixels.set(srcU8.subarray(srcOff, srcOff + bytes), off);
				off += bytes;
			}
		}
	}
	inflight = true;
	lastPresentProducedFrame = true;
	inflightSinceMs = performance.now();
	lastPresentTimeMs = inflightSinceMs;
	lastPresentedSeq = seq;
	lastPresentedW = width;
	lastPresentedH = height;
	const convertMs = inflightSinceMs - t0;
	win.frames++;
	win.tiles += n;
	win.convertMs += convertMs;
	if (profilerEnabled && ex.vibe_profiler_record_present_ms) {
		ex.vibe_profiler_record_present_ms(h, convertMs);
	}
	post({ type: 'frame', seq, epoch: frameEpoch, width, height, isGraphical, count: n, rects: rectsBuf, pixels: pixelsBuf }, [rectsBuf, pixelsBuf]);
	if (holdState === 'release') emitScreenSize();
	if (released !== null) {
		pollCursor(now, true);
		post({ type: 'splashRelease', reason: released });
	}
}

// full-screen conversion cost of the tile path against the full-frame path the page used before
function bench(n: number): void {
	const ex = x!;
	let tiles = 0;
	const t0 = performance.now();
	for (let i = 0; i < n; i++) {
		ex.vibe_display_invalidate(h);
		const count = ex.vibe_display_present(h);
		tiles = count;
		const dv = memView();
		const atlas = dv.getUint32(header + OFF_ATLAS, true);
		const out = new Uint8Array(BATCH * SLOT_BYTES);
		for (let first = 0; first < count; first += BATCH) {
			const done = ex.vibe_display_convert_batch(h, first, BATCH);
			out.set(memU8().subarray(atlas, atlas + done * SLOT_BYTES));
		}
		const dvAfter = memView();
		dvAfter.setUint32(header + OFF_CONSUMED, dvAfter.getUint32(header + OFF_SEQ, true), true);
	}
	const t1 = performance.now();
	let width = 0;
	let height = 0;
	for (let i = 0; i < n; i++) {
		const ptr = ex.vibe_get_framebuffer(h) >>> 0;
		width = ex.vibe_get_screen_width(h);
		height = ex.vibe_get_screen_height(h);
		new Uint8ClampedArray(mem(), ptr, width * height * 4).slice();
	}
	const t2 = performance.now();
	// the next real frame repaints everything, so the page never misses tiles the bench consumed
	invalidateDisplay();
	post({ type: 'bench', width, height, tiles, tileMs: (t1 - t0) / n, frameMs: (t2 - t1) / n, threads });
}

function pollWindows(now: number, deferFullScan = false): void {
	if (!windowPollingActive) return;
	if (now - lastWindowsPoll < WINDOWS_POLL_MS) return;
	lastWindowsPoll = now;
	if (shouldSkipLegacyWindowScan()) {
		if (lastWindowsJson !== '') {
			lastWindowsJson = '';
			lastWindowsBytes = null;
			post({ type: 'windows', era: null, windows: [] });
		}
		return;
	}
	const scanInterval = lastWindowsMiss ? WINDOWS_SCAN_BACKOFF_MS : WINDOWS_SCAN_MS;
	const scan = !deferFullScan && now - lastWindowsScan >= scanInterval ? 1 : 0;
	if (scan) lastWindowsScan = now;
	const len = x!.vibe_guest_windows(h, scan);
	if (len) {
		// a found root is walked every poll without another scan
		lastWindowsScan = now;
		lastWindowsMiss = false;
	} else if (scan) {
		lastWindowsMiss = true;
	}
	if (!len) {
		if (lastWindowsJson === '') return;
		lastWindowsJson = '';
		lastWindowsBytes = null;
		post({ type: 'windows', era: null, windows: [] });
		return;
	}
	const jsonPtr = x!.vibe_guest_windows_json(h);
	if (matchesCachedBytes(jsonPtr, len, lastWindowsBytes)) return;
	const json = str(jsonPtr, len);
	if (json === lastWindowsJson) {
		lastWindowsBytes = copyWasmBytes(jsonPtr, len);
		return;
	}
	lastWindowsJson = json;
	lastWindowsBytes = copyWasmBytes(jsonPtr, len);
	const parsed = json ? (JSON.parse(json) as { era: GuestWindowEra; windows: GuestWindowInfo[] }) : { era: null, windows: [] };
	post({ type: 'windows', era: parsed.era, windows: parsed.windows });
}

function stats(now: number): void {
	if (now - lastStats < STATS_MS) return;
	const ex = x!;
	const insns = ex.vibe_total_instructions(h);
	const windowMs = now - lastStats;
	const frames = win.frames;
	const render: RustRenderStats = {
		...win,
		convertMs: frames ? win.convertMs / frames : 0,
		runMs: win.slices ? win.runMs / win.slices : 0,
		mips: (insns - lastInsns) / windowMs / 1000,
		windowMs,
		...(jitHost ? { jit: { ...jitHost.stats } } : {}),
	};
	lastStats = now;
	lastInsns = insns;
	reportFetches();
	win.frames = 0;
	win.slices = 0;
	win.tiles = 0;
	win.convertMs = 0;
	win.runMs = 0;
	const text = lastGraphical ? '' : str(ex.vibe_text_screen(h), ex.vibe_text_len(h));
	const net = wispNet ? wispNet.getStats() : undefined;
	post({ type: 'stats', totalInstructions: insns, halted: ex.vibe_is_halted(h) !== 0, mouseReporting: ex.vibe_mouse_reporting(h) !== 0, kernelMouse: pointer.kernelTarget(), wheel: lastWheelOk, inputState: ex.vibe_input_state(h) >>> 0, inputState2: ex.vibe_input_state2(h) >>> 0, inputState3: ex.vibe_input_state3(h) >>> 0, text, render, ...(net ? { net } : {}) });
}

// a MessageChannel post runs the next slice right after pending messages, without the 4 ms clamp
// nested setTimeout calls get; a halted guest waits 1 ms instead of spinning, and wakes immediately
// whenever host input arrives
const tickChannel = new MessageChannel();
tickChannel.port1.onmessage = () => slice();

function schedule(halted: boolean): void {
	if (haltedTimer !== null) {
		clearTimeout(haltedTimer);
		haltedTimer = null;
	}
	if (halted) {
		haltedTimer = self.setTimeout(() => {
			haltedTimer = null;
			slice();
		}, 1);
	} else {
		tickChannel.port2.postMessage(0);
	}
}

function wakeOnInput(): void {
	if (!x || !h || !running || failed) return;
	inputBurstUntilMs = performance.now() + INPUT_BURST_WINDOW_MS;
	consecutiveBusySlices = 0;
	x.vibe_wake(h);
	if (haltedTimer !== null) {
		clearTimeout(haltedTimer);
		haltedTimer = null;
		tickChannel.port2.postMessage(0);
	}
}

function applyPointer(mx: number, my: number, buttons: number): void {
	if (!x || !h) return;
	const btn = buttons & 7;
	const tx = Math.round(mx);
	const ty = Math.round(my);
	const moved = lastPointerX === null || lastPointerY === null || tx !== lastPointerX || ty !== lastPointerY;
	const btnChanged = btn !== lastAppliedButtons;
	// Include VmMouse (3) alongside Win32kHle (1), VBoxVmmDev (2), UsbTablet (4), and Int33 (8).
	// For modern/large/DOS guests where legacy kernel-RAM sync is unsupported, route through
	// Rust's MouseRouter::move_abs directly instead of scanning all guest RAM in JS.
	const tr = x.vibe_mouse_transport?.(h) ?? 0;
	const isAbsoluteTransport = tr === 1 || tr === 2 || tr === 3 || tr === 4 || tr === 8;
	const skipKernelSync = isAbsoluteTransport || isWinCeGuest() || shouldSkipLegacyCursorScan();
	if (skipKernelSync && x.vibe_mouse_move_abs) {
		if (!isAbsoluteTransport && moved && btnChanged) {
			// Keep button transitions separate from motion on relative/fallback paths so clicks never drag.
			x.vibe_mouse_move_abs(h, tx, ty, lastAppliedButtons);
			x.vibe_mouse_move_abs(h, tx, ty, btn);
		} else {
			x.vibe_mouse_move_abs(h, tx, ty, btn);
		}
	} else {
		if (moved && btnChanged && pointer.kernelTarget() === null) {
			pointer.pointer(tx, ty, lastAppliedButtons);
			pointer.pointer(tx, ty, btn);
		} else {
			pointer.pointer(tx, ty, btn);
		}
	}
	if (hostDomCursorActive && lastGraphical && moved) {
		needsCursorEraseNudge = false;
	}
	lastPointerX = tx;
	lastPointerY = ty;
	lastAppliedButtons = btn;
}

function applyRelativeMouse(dx: number, dy: number, buttons: number): void {
	if (!x || !h) return;
	const btn = buttons & 7;
	const btnChanged = btn !== lastAppliedButtons;
	if ((dx !== 0 || dy !== 0) && btnChanged) {
		if (x.vibe_mouse_move_rel) {
			x.vibe_mouse_move_rel(h, dx, dy, lastAppliedButtons);
			x.vibe_mouse_move_rel(h, 0, 0, btn);
		} else {
			x.vibe_send_mouse(h, dx | 0, dy | 0, lastAppliedButtons);
			x.vibe_send_mouse(h, 0, 0, btn);
		}
	} else if (x.vibe_mouse_move_rel) {
		x.vibe_mouse_move_rel(h, dx, dy, btn);
	} else {
		x.vibe_send_mouse(h, dx | 0, dy | 0, btn);
	}
	lastAppliedButtons = btn;
}

function applyQueuedMouse(q: QueuedMouse): void {
	if (!x || !h) return;
	if (q.kind === 'pointer') {
		applyPointer(q.x, q.y, q.buttons);
	} else {
		pointer.syncButtons(q.buttons);
		if (x.vibe_mouse_button) x.vibe_mouse_button(h, q.buttons);
		else x.vibe_send_mouse(h, 0, 0, q.buttons);
		lastAppliedButtons = q.buttons;
	}
}

function ps2AuxQueuePending(): boolean {
	return (
		(x?.vibe_mouse_transport?.(h) ?? 0) === 5 &&
		typeof x?.vibe_input_state === 'function' &&
		((x.vibe_input_state(h) >>> 8) & 0xff) > 0
	);
}

/** Applies queued input after a guest slice: moves in order, stopping after one button edge. */
function drainQueuedMouse(): void {
	if (queuedMouse.length === 0) {
		edgeWaitSlices = 0;
		return;
	}
	if (
		queuedMouse[0].edge &&
		(x?.vibe_mouse_transport?.(h) ?? 0) === 5 &&
		x?.vibe_input_state &&
		((x.vibe_input_state(h) >>> 8) & 0xff) > 0 &&
		edgeWaitSlices < MAX_EDGE_WAIT_SLICES
	) {
		edgeWaitSlices++;
		wakeOnInput();
		return;
	}
	while (queuedMouse.length > 0) {
		const q = queuedMouse.shift()!;
		applyQueuedMouse(q);
		if (q.edge) {
			edgeWaitSlices = 0;
			lastEdgeRunSeq = guestRunSeq;
			break;
		}
	}
	if (queuedMouse.length === 0) edgeWaitSlices = 0;
	if (queuedMouse.length > 0) wakeOnInput();
}

/** Returns true when the event was queued behind an earlier button edge or pending PS/2 aux bytes. */
function queueMouseIfNeeded(q: QueuedMouse): boolean {
	const tail = queuedMouse.length > 0 ? queuedMouse[queuedMouse.length - 1].buttons : lastAppliedButtons;
	q.edge = q.buttons !== tail;
	const waitForAux = q.edge && ps2AuxQueuePending();
	if (queuedMouse.length === 0 && (!q.edge || (lastEdgeRunSeq !== guestRunSeq && !waitForAux))) return false;
	if (queuedMouse.length < 256) queuedMouse.push(q);
	return true;
}

function flushPendingMouse(): void {
	if (hasPendingAbs) {
		hasPendingAbs = false;
		applyPointer(pendingAbsSlot.x, pendingAbsSlot.y, pendingAbsSlot.buttons);
	}
	if (hasPendingRel) {
		hasPendingRel = false;
		applyRelativeMouse(pendingRelSlot.dx, pendingRelSlot.dy, pendingRelSlot.buttons);
	}
}

function slice(): void {
	if (!running || restoring || failed || !x) {
		looping = false;
		return;
	}
	try {
		flushPendingMouse();
		const t0 = performance.now();
		if (isDisplayResizeActive()) {
			win.slices++;
			const stillResizing = runResizeBurstIfActive();
			const t1 = performance.now();
			win.runMs += t1 - t0;
			if (stillResizing) {
				// Yield via MessageChannel without polling windows/cursors so zero RAM scans or 4ms clamps slow resize.
				if (haltedTimer !== null) {
					clearTimeout(haltedTimer);
					haltedTimer = null;
				}
				tickChannel.port2.postMessage(0);
				return;
			}
			const halted = x.vibe_is_halted(h) !== 0;
			if (splashHoldKind === null && (!halted || t1 - lastCursorPoll >= CURSOR_POLL_HALTED_MS)) {
				pollCursor(t1);
			}
			stats(t1);
			pollAudio(t0, t1);
			pollMicDemand(t1);
			pollHostLaunches(t1);
			pumpNet();
			schedule(halted);
			return;
		}
		const inInputBurst = t0 < inputBurstUntilMs;
		const adaptiveBusyMs =
			consecutiveBusySlices >= BUSY_STREAK_THRESHOLD && queuedMouse.length === 0
				? Math.min(BUSY_SLICE_MAX_MS, SLICE_MS + (consecutiveBusySlices - BUSY_STREAK_THRESHOLD + 1) * BUSY_SLICE_STEP_MS)
				: SLICE_MS;
		const sliceMs = inInputBurst ? INPUT_BURST_SLICE_MS : inflight ? SLICE_INFLIGHT_MS : adaptiveBusyMs;
		if (jitHost) jitHost.runMs(SLICE_MAX_INSTRUCTIONS, sliceMs);
		else x.vibe_run_ms(h, SLICE_MAX_INSTRUCTIONS, sliceMs);
		guestRunSeq++;
		drainQueuedMouse();
		flushPendingMouse();
		const t1 = performance.now();
		win.slices++;
		win.runMs += t1 - t0;
		if (inflight && t1 - inflightSinceMs >= FRAME_ACK_WATCHDOG_MS) {
			inflight = false;
		}
		const halted = x.vibe_is_halted(h) !== 0;
		if (!inflight && (halted || splashHoldKind !== null || t1 - lastPresentTimeMs >= PRESENT_MIN_INTERVAL_MS)) {
			present(t1);
		}
		const stillInInputBurst = t1 < inputBurstUntilMs;
		if (!halted && !stillInInputBurst && queuedMouse.length === 0) {
			consecutiveBusySlices = Math.min(consecutiveBusySlices + 1, 16);
		} else {
			consecutiveBusySlices = 0;
		}
		if (splashHoldKind === null) {
			if (!isDisplayResizeActive()) {
				pollWindows(t1, stillInInputBurst);
			}
			const cursorIntervalMs = halted
				? CURSOR_POLL_HALTED_MS
				: consecutiveBusySlices >= BUSY_STREAK_THRESHOLD && !stillInInputBurst
					? CURSOR_POLL_BUSY_MS
					: CURSOR_POLL_MS;
			if (!halted || t1 - lastCursorPoll >= CURSOR_POLL_HALTED_MS) {
				pollCursor(t1, false, cursorIntervalMs);
			}
		}
		stats(t1);
		pollAudio(t0, t1);
		pollMicDemand(t1);
		pollHostLaunches(t1);
		pumpNet();
		schedule(halted);
	} catch (err) {
		looping = false;
		fail(err);
	}
}

function startLoop(): void {
	running = true;
	if (looping) return;
	looping = true;
	schedule(false);
}

async function handleMessage(msg: WorkerRequest): Promise<void> {
	if (failed && msg.type !== 'init') return;
	switch (msg.type) {
		case 'init':
			running = false;
			looping = false;
			if (haltedTimer !== null) {
				clearTimeout(haltedTimer);
				haltedTimer = null;
			}
			await init(msg.module, msg.threads, msg.ramMb, msg.cpuCount, {
				wispUrl: msg.wispUrl,
				guestIp: msg.guestIp,
				guestName: msg.guestName,
				netEnabled: msg.netEnabled,
			});
			break;
		case 'diskBegin':
			if (x!.vibe_disk_begin(h, msg.drive, msg.size) < 0) throw new Error(`disk 0x${msg.drive.toString(16)}: bad size ${msg.size}`);
			break;
		case 'diskChunk':
			putChunk(msg.drive, msg.index, new Uint8Array(msg.bytes));
			break;
		case 'diskWhole': {
			const bytes = new Uint8Array(msg.bytes);
			const n = x!.vibe_disk_begin(h, msg.drive, bytes.byteLength);
			for (let i = 0; i < n; i++) putChunk(msg.drive, i, bytes.subarray(i * RUST_DISK_CHUNK, (i + 1) * RUST_DISK_CHUNK));
			break;
		}
		case 'diskVext':
			attachStreamed(msg.drive, msg.map);
			break;
		case 'restore':
			running = false;
			looping = false;
			restoring = true;
			inflight = false;
			inflightSinceMs = 0;
			frameEpoch = Math.max(frameEpoch + 1, typeof msg.epoch === 'number' ? msg.epoch : 0);
			resetResizeFrameHold();
			if (haltedTimer !== null) {
				clearTimeout(haltedTimer);
				haltedTimer = null;
			}
			try {
				await restore(msg.vds, msg.initialResize);
			} finally {
				restoring = false;
			}
			break;
		case 'save':
			saveSnapshot();
			break;
		case 'run':
			if (!restoring) startLoop();
			break;
		case 'pause':
			running = false;
			inflight = false;
			inflightSinceMs = 0;
			resetResizeFrameHold();
			lastAudioPollMs = 0;
			break;
		case 'keys':
			if (x && h && !restoring) {
				flushPendingMouse();
				const bytes = msg.bytes;
				const stripXtNavExt = Boolean(guestName && /windows\s*1\.0|win101/i.test(guestName));
				for (let i = 0; i < bytes.length; i++) {
					const b = bytes[i];
					if (b === 0xe0 && i + 1 < bytes.length) {
						const next = bytes[++i];
						const base = next & 0x7f;
						// Windows 1.01's 1985 XT keyboard driver ignores 0xE0-prefixed navigation keys.
						const isXtNav =
							base === 0x47 || base === 0x48 || base === 0x49 ||
							base === 0x4b || base === 0x4d ||
							base === 0x4f || base === 0x50 || base === 0x51 ||
							base === 0x52 || base === 0x53;
						const sc = stripXtNavExt && isXtNav ? base : 0xe000 | base;
						x.vibe_send_key(h, sc, next & 0x80 ? 0 : 1);
					} else {
						x.vibe_send_key(h, b & 0x7f, b & 0x80 ? 0 : 1);
					}
				}
				wakeOnInput();
			}
			break;
		case 'pointer':
			if (x && h && !restoring) {
				const btn = msg.buttons & 7;
				if (btn !== lastAppliedButtons && queuedMouse.length === 0 && (hasPendingAbs || hasPendingRel)) {
					flushPendingMouse();
				}
				if (queueMouseIfNeeded({ kind: 'pointer', x: msg.x, y: msg.y, buttons: btn, edge: false })) {
					hasPendingAbs = false;
				} else if (btn !== lastAppliedButtons) {
					flushPendingMouse();
					applyPointer(msg.x, msg.y, btn);
					lastEdgeRunSeq = guestRunSeq;
				} else {
					hasPendingRel = false;
					hasPendingAbs = true;
					pendingAbsSlot.x = msg.x;
					pendingAbsSlot.y = msg.y;
					pendingAbsSlot.buttons = btn;
				}
				wakeOnInput();
			}
			break;
		case 'hostDomCursor':
			hostDomCursorActive = Boolean(msg.active);
			pointer.setHostDomCursorActive(hostDomCursorActive);
			if (hostDomCursorActive) needsCursorEraseNudge = true;
			if (x && h && !restoring) {
				x.vibe_set_host_dom_cursor_active?.(h, hostDomCursorActive ? 1 : 0);
				syncWin16DisplayCursor();
				if (hostDomCursorActive) maybeNudgeEraseBakedCursor();
			}
			break;
		case 'windowPolling':
			windowPollingActive = Boolean(msg.active);
			if (!windowPollingActive && lastWindowsJson !== '') {
				lastWindowsJson = '';
				lastWindowsBytes = null;
				post({ type: 'windows', era: null, windows: [] });
			}
			break;
		case 'cursorEra':
			cursorEraSet = msg.set ?? null;
			if (cursorEraSet && !lastValidCursorSet) lastValidCursorSet = cursorIconSetForEra(cursorEraSet);
			if (x && h && !restoring) {
				syncWinCeMode();
				x.vibe_set_rust_cursor_suppression?.(h, shouldDisableRustCursorSuppression() ? 0 : 1);
				syncWin16DisplayCursor();
			}
			break;
		case 'mouseButton':
			if (x && h && !restoring) {
				flushPendingMouse();
				const btn = msg.buttons & 7;
				if (!queueMouseIfNeeded({ kind: 'button', x: 0, y: 0, buttons: btn, edge: false })) {
					pointer.syncButtons(btn);
					if (x.vibe_mouse_button) x.vibe_mouse_button(h, btn);
					else x.vibe_send_mouse(h, 0, 0, btn);
					if (btn !== lastAppliedButtons) lastEdgeRunSeq = guestRunSeq;
					lastAppliedButtons = btn;
				}
				wakeOnInput();
			}
			break;
		case 'displayResize':
			if (Number.isFinite(msg.width) && Number.isFinite(msg.height) && msg.width > 0 && msg.height > 0) {
				pendingDisplayResize = { width: msg.width, height: msg.height };
				if (!restoring) flushPendingDisplayResize();
			}
			break;
		case 'setCableConnected': {
			const next = Boolean(msg.connected);
			if (next === netEnabled) break;
			netEnabled = next;
			if (!netEnabled) {
				closeWispNet();
			} else if (restoredMachine && !wispNet) {
				initWispNet();
			}
			break;
		}
		case 'http-proxy-response': {
			const pending = pendingProxyRequests.get(msg.requestId);
			if (!pending) break;
			pendingProxyRequests.delete(msg.requestId);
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
			break;
		}
		case 'mouseProtocol':
			if (x && h && !restoring) x.vibe_mouse_protocol(h, msg.id);
			break;
		case 'wheel':
			if (x && h && !restoring) {
				flushPendingMouse();
				lastWheelOk = x.vibe_mouse_wheel ? x.vibe_mouse_wheel(h, msg.notches) !== 0 : pointer.wheel(msg.notches);
				// Windows 1.x/2.x/3.x and NT 3.x lack 4-byte IntelliMouse wheel support; translate
				// unhandled wheel notches into bounded Up/Down arrow pulses so scrolling works in apps.
				if (!lastWheelOk && msg.notches !== 0 && !isModernCursorEra()) {
					const isLegacyNoWheel =
						cursorEraSet === 'win31' ||
						Boolean(
							guestName &&
								/windows\s*(?:1\.0|2\.0|3\.0|3\.1|nt\s*3)|win(?:101|203|30|31|311|nt3)/i.test(guestName)
						);
					if (isLegacyNoWheel) {
						const stripXtNavExt = Boolean(guestName && /windows\s*1\.0|win101/i.test(guestName));
						const base = msg.notches > 0 ? 0x50 : 0x48;
						const sc = stripXtNavExt ? base : 0xe000 | base;
						const pulses = Math.min(6, Math.max(1, Math.abs(Math.trunc(msg.notches)) * 2));
						for (let i = 0; i < pulses; i++) {
							x.vibe_send_key(h, sc, 1);
							x.vibe_send_key(h, sc, 0);
						}
						lastWheelOk = true;
					}
				}
				wakeOnInput();
			}
			break;
		case 'mouse':
			if (x && h && !restoring) {
				const btn = msg.buttons & 7;
				if (btn !== lastAppliedButtons) {
					flushPendingMouse();
					applyRelativeMouse(msg.dx, msg.dy, btn);
				} else if (hasPendingRel && pendingRelSlot.buttons === btn) {
					pendingRelSlot.dx += msg.dx;
					pendingRelSlot.dy += msg.dy;
				} else {
					hasPendingAbs = false;
					hasPendingRel = true;
					pendingRelSlot.dx = msg.dx;
					pendingRelSlot.dy = msg.dy;
					pendingRelSlot.buttons = btn;
				}
				wakeOnInput();
			}
			break;
		case 'bench':
			if (x && h && !restoring) bench(msg.n);
			break;
		case 'invalidate':
			if (x && h && !restoring) invalidateDisplay();
			frameEpoch = Math.max(frameEpoch + 1, typeof msg.epoch === 'number' ? msg.epoch : 0);
			inflight = false;
			break;
		case 'splashHold':
			setSplashHold(msg.kind ?? null);
			break;
		case 'audioMuted':
			audioMuted = Boolean(msg.muted);
			if (audioMuted) lastAudioPollMs = 0;
			break;
		case 'micPcm':
			if (x && h && !restoring && x.vibe_mic_buf_ptr && x.vibe_push_mic_pcm && msg.samples.length > 0) {
				const ptr = x.vibe_mic_buf_ptr(h) >>> 0;
				if (ptr) {
					const total = msg.samples.length;
					const rate = Math.max(4000, Math.min(192000, Math.round(msg.sampleRate || 48000)));
					for (let off = 0; off < total; off += MIC_BUF_CAP) {
						const n = Math.min(MIC_BUF_CAP, total - off);
						new Int16Array(mem(), ptr, n).set(msg.samples.subarray(off, off + n));
						x.vibe_push_mic_pcm(h, n, rate);
					}
				}
			}
			break;
		case 'profilerSetEnabled':
			profilerEnabled = Boolean(msg.enabled);
			if (x && h && !restoring && x.vibe_profiler_set_enabled) {
				x.vibe_profiler_set_enabled(h, profilerEnabled ? 1 : 0);
			}
			break;
		case 'profilerSetRecording':
			if (x && h && !restoring && x.vibe_profiler_set_recording) {
				x.vibe_profiler_set_recording(h, msg.recording ? 1 : 0);
			}
			break;
		case 'profilerReset':
			if (x && h && !restoring && x.vibe_profiler_reset) {
				x.vibe_profiler_reset(h);
			}
			break;
		case 'profilerScanModules':
			if (x && h && !restoring && x.vibe_profiler_scan_modules) {
				x.vibe_profiler_scan_modules(h);
			}
			break;
		case 'profilerBpAdd':
			if (x && h && !restoring && x.vibe_profiler_bp_add) {
				x.vibe_profiler_bp_add(h, msg.addr >>> 0);
			}
			break;
		case 'profilerBpRemove':
			if (x && h && !restoring && x.vibe_profiler_bp_remove) {
				x.vibe_profiler_bp_remove(h, msg.addr >>> 0);
			}
			break;
		case 'profilerBpClear':
			if (x && h && !restoring && x.vibe_profiler_bp_clear) {
				x.vibe_profiler_bp_clear(h);
			}
			break;
		case 'profilerSetPaused':
			if (x && h && !restoring && x.vibe_profiler_set_paused) {
				x.vibe_profiler_set_paused(h, msg.paused ? 1 : 0);
			}
			break;
		case 'profilerPoll':
			if (x && h && !restoring) {
				pollProfiler(Boolean(msg.includeDebugger), msg.memAddr ?? null);
			}
			break;
	}
}

let profilerEnabled = false;
let profilerLenPtr = 0;

function readProfilerJson(ptr: number, lenPtr: number): string | null {
	if (!ptr) return null;
	const len = memView().getUint32(lenPtr, true);
	return len > 0 ? str(ptr, len) : null;
}

function pollProfiler(includeDebugger: boolean, memAddr: number | null): void {
	const ex = x;
	if (!ex || !h) return;
	if (!profilerLenPtr) {
		profilerLenPtr = ex.vibe_alloc(4) >>> 0;
		if (!profilerLenPtr) return;
	}
	let profileJson: string | null = null;
	if (ex.vibe_profiler_get_profile_json) {
		memView().setUint32(profilerLenPtr, 0, true);
		const ptr = ex.vibe_profiler_get_profile_json(h, profilerLenPtr) >>> 0;
		profileJson = readProfilerJson(ptr, profilerLenPtr);
	}
	let debuggerJson: string | null = null;
	if (includeDebugger && ex.vibe_profiler_get_debugger_json) {
		memView().setUint32(profilerLenPtr, 0, true);
		const addr = memAddr !== null && Number.isFinite(memAddr) ? BigInt(memAddr >>> 0) : 0xffff_ffff_ffff_ffffn;
		const ptr = ex.vibe_profiler_get_debugger_json(h, addr, profilerLenPtr) >>> 0;
		debuggerJson = readProfilerJson(ptr, profilerLenPtr);
	}
	const paused = ex.vibe_profiler_is_paused ? ex.vibe_profiler_is_paused(h) !== 0 : false;
	post({ type: 'profilerData', profileJson, debuggerJson, paused });
}

self.onmessage = (ev: MessageEvent<WorkerRequest>): void => {
	const msg = ev.data;
	if (msg.type === 'ack') {
		if (msg.rects && (!recycledRectsBuf || msg.rects.byteLength >= recycledRectsBuf.byteLength)) {
			recycledRectsBuf = msg.rects;
			recycledRectsView = new Uint16Array(msg.rects);
		}
		if (msg.pixels && (!recycledPixelsBuf || msg.pixels.byteLength >= recycledPixelsBuf.byteLength)) {
			recycledPixelsBuf = msg.pixels;
			recycledPixelsView = new Uint8Array(msg.pixels);
			recycledPixelsU32 = (msg.pixels.byteLength & 3) === 0 ? new Uint32Array(msg.pixels) : null;
		}
		if (msg.epoch !== frameEpoch) {
			return;
		}
		if (h !== 0 && header !== 0 && typeof msg.seq === 'number') {
			const dv = memView();
			dv.setUint32(header + OFF_CONSUMED, msg.seq >>> 0, true);
		}
		inflight = false;
		if (running && !restoring && !failed && x && h && haltedTimer !== null && pendingDisplayResize === null) {
			const ackNow = performance.now();
			const holdState = pollResizeFrameHold(ackNow);
			if (holdState === 'release') {
				invalidateDisplay();
				present(ackNow);
				emitScreenSize();
			} else if (holdState === 'idle') {
				present(ackNow);
			}
		}
		return;
	}
	if (msg.type === 'init' || msg.type === 'restore' || msg.type === 'invalidate' || msg.type === 'pause') {
		frameEpoch = Math.max(frameEpoch + 1, typeof msg.epoch === 'number' ? msg.epoch : 0);
	}
	if (msg.type === 'pause') {
		running = false;
		inflight = false;
		inflightSinceMs = 0;
		resetResizeFrameHold();
		lastAudioPollMs = 0;
	}
	// Fast-path high-frequency synchronous input messages when no async lifecycle op
	// is in flight so pointer/mouse/key events avoid per-event Promise chain allocations.
	if (
		!lifecycleOpsInFlight &&
		!restoring &&
		!failed &&
		(msg.type === 'pointer' || msg.type === 'mouse' || msg.type === 'keys' || msg.type === 'wheel' || msg.type === 'mouseButton')
	) {
		try {
			void handleMessage(msg);
		} catch (err) {
			fail(err);
		}
		return;
	}
	// Serialize async lifecycle operations (init, restore, save) so overlapping messages never
	// re-enter WASM while restoreState is awaiting off-thread decompression.
	lifecycleOpsInFlight++;
	msgChain = msgChain
		.then(() => handleMessage(msg))
		.catch((err) => {
			fail(err);
		})
		.finally(() => {
			lifecycleOpsInFlight--;
		});
};
