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
import { ensureVibeHotLoaded, isVibeHotReady } from './core/vibeHot';
import { classifyBootFrame, type WindowsBootSplashKind } from './osBootSplash';
import type { GuestWindowEra, GuestWindowInfo, VibeDosSplashReleaseReason } from './vibeDosProtocol';
import { RustGuestPointer } from './vibeRustGuestPointer';
import { RUST_DISK_CHUNK, type RustPoolSetup, type RustRenderStats, type RustWorkerEvent, type RustWorkerRequest } from './vibeRustProtocol';

type WorkerRequest =
	| RustWorkerRequest
	| { type: 'splashHold'; kind: WindowsBootSplashKind | null }
	| { type: 'hostDomCursor'; active: boolean }
	| { type: 'mouseButton'; buttons: number }
	| { type: 'cursorEra'; set: string | null };

type WorkerEvent =
	| RustWorkerEvent
	| { type: 'frame'; width: number; height: number; isGraphical: boolean; count: number; rects: ArrayBuffer; pixels: ArrayBuffer }
	| { type: 'splashRelease'; reason: VibeDosSplashReleaseReason };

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
	vibe_mouse_move_abs?(h: number, x: number, y: number, buttons: number): number;
	vibe_mouse_set_pos?(h: number, x: number, y: number): void;
	vibe_mouse_move_rel?(h: number, dx: number, dy: number, buttons: number): number;
	vibe_mouse_button?(h: number, buttons: number): number;
	vibe_mouse_wheel?(h: number, notches: number): number;
	vibe_mouse_transport?(h: number): number;
	vibe_poll_cursor_suppression?(h: number): number;
	vibe_cursor_json?(h: number): number;
	vibe_mouse_reporting(h: number): number;
	vibe_send_wheel(h: number, notches: number, buttons: number): number;
	vibe_ram_ptr(h: number): number;
	vibe_ram_len(h: number): number;
	vibe_cpu_reg(h: number, which: number): number;
	vibe_wake(h: number): void;
	vibe_mouse_protocol(h: number, id: number): number;
	vibe_input_state(h: number): number;
	vibe_request_display_resize(h: number, width: number, height: number): number;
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
// a pool Worker that never reports ready (blocked script, out of memory) fails the start
const POOL_READY_TIMEOUT_MS = 15_000;
// window list: walk the cached list this often, and look for one (a RAM scan) this often
const WINDOWS_POLL_MS = 200;
const WINDOWS_SCAN_MS = 3000;
const STATS_MS = 500;
// cursor shape: polled this often, as the TS worker does with its mouse status
const CURSOR_POLL_MS = 100;
// the threaded module's memory: 32 MiB initial as linked, 4 GiB maximum (XP's disk fits)
const MT_INITIAL_PAGES = 512;
const MT_MAXIMUM_PAGES = 65536;
// splash hold sampling matches vibeDosWorkerEntry.ts: classify every 250 ms while the page's
// era boot splash hides the VM, lift immediately on BSOD/error or after 2 desktop samples
const SPLASH_SAMPLE_INTERVAL_MS = 250;
const SPLASH_DESKTOP_CONFIRM_SAMPLES = 2;
const SPLASH_HOLD_MAX_MS = 300_000;

const post = (msg: WorkerEvent, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(msg, transfer);
const utf8 = new TextDecoder();

let x: CoreExports | null = null;
let memory: WebAssembly.Memory | null = null;
let shared = false;
let threads = 1;
let h = 0;
let header = 0;
let running = false;
let looping = false;
let inflight = false;
let failed = false;
const pool: Worker[] = [];
// streamed disks by BIOS drive number, read by Rust through env.vibe_host_disk_read
const streamed = new Map<number, CatalogExtentBlockDevice>();
const fetched = { packs: 0, bytes: 0, ms: 0, drive: 0 };

let lastStats = performance.now();
let lastInsns = 0;
let lastWindowsPoll = 0;
let lastWindowsScan = -Infinity;
let lastWindowsJson = '';
let lastCursorPoll = 0;
let lastWheelOk: boolean | null = null;
let hostDomCursorActive = true;
let cursorEraSet: string | null = null;
let lastValidCursorSet: string | null = null;
let lastValidCursorName = 'arrow';
let lastModernShapeKey = '';
let ramView: Uint8Array | null = null;
let splashHoldKind: WindowsBootSplashKind | null = null;
let splashHoldSinceMs = 0;
let splashLastSampleMs = 0;
let splashDesktopSamples = 0;
let restoredMachine = false;
let pendingDisplayResize: { width: number; height: number } | null = null;
let lastMicDemand = false;
let lastGraphical = true;
let cachedDvBuf: ArrayBuffer | null = null;
let cachedDv: DataView | null = null;
let haltedTimer: number | null = null;
const MIC_BUF_CAP = 16384;

function pollMicDemand(): void {
	if (!x || !h || !x.vibe_is_audio_recording) return;
	const active = x.vibe_is_audio_recording(h) !== 0;
	if (active !== lastMicDemand) {
		lastMicDemand = active;
		post({ type: 'micDemand', active });
	}
}

function flushPendingDisplayResize(): void {
	if (!pendingDisplayResize || !x || !h || !restoredMachine) return;
	if (splashHoldKind !== null) return;
	const { width, height } = pendingDisplayResize;
	pendingDisplayResize = null;
	x.vibe_request_display_resize(h, width, height);
	x.vibe_display_invalidate(h);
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

const pointer = new RustGuestPointer({
	ram,
	screen: () => {
		const dv = new DataView(mem());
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
	},
	mouseAbs: (ax, ay, buttons) => {
		if (x!.vibe_mouse_move_abs) x!.vibe_mouse_move_abs(h, ax, ay, buttons & 7);
	},
	setPos: (px, py) => {
		x!.vibe_mouse_set_pos?.(h, px, py);
	},
	wheel: (notches, buttons) => (x!.vibe_mouse_wheel ? x!.vibe_mouse_wheel(h, notches) !== 0 : x!.vibe_send_wheel(h, notches, buttons) !== 0),
});

function pollCursor(now: number, force = false): void {
	if (!force && now - lastCursorPoll < CURSOR_POLL_MS) return;
	lastCursorPoll = now;
	// Run native Rust cursor suppression (Win7/8.1/10/11 CURSOR+ACON blanking & NT queue hiding).
	const modLen = x!.vibe_poll_cursor_suppression?.(h) ?? 0;
	if (modLen > 0 && x!.vibe_cursor_json) {
		try {
			const parsed = JSON.parse(str(x!.vibe_cursor_json(h), modLen)) as { name: string | null; hidden: boolean };
			const set = cursorEraSet ?? 'win7';
			const resolvedName = parsed.name || lastValidCursorName || 'arrow';
			if (parsed.name) {
				lastValidCursorSet = set;
				lastValidCursorName = parsed.name;
			}
			const key = `${set}|${resolvedName}|${parsed.hidden}`;
			if (key !== lastModernShapeKey) {
				lastModernShapeKey = key;
				post({ type: 'cursorShape', set, name: resolvedName, hidden: parsed.hidden });
			}
			return;
		} catch {
			// Fall through to legacy cursor reader if JSON is malformed.
		}
	}
	const report = pointer.cursor();
	if (!report) return;
	if (report.type === 'cursorGuestOwned') {
		post(report);
		return;
	}
	if (report.type === 'cursorImage') {
		if (report.rgba) post(report, [report.rgba.buffer as ArrayBuffer]);
		// Hold last valid guest cursor on transient null Win16 image instead of reverting to host cursor.
		return;
	}
	if (report.name) {
		lastValidCursorSet = report.set;
		lastValidCursorName = report.name;
		post(report);
		return;
	}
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
	if (cachedDvBuf !== buf || !cachedDv) {
		cachedDvBuf = buf;
		cachedDv = new DataView(buf);
	}
	return cachedDv;
}

function str(ptr: number, len: number): string {
	return ptr && len ? utf8.decode(new Uint8Array(mem(), ptr >>> 0, len).slice()) : '';
}

function fail(err: unknown): void {
	if (failed) return;
	failed = true;
	running = false;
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
async function startPool(module: WebAssembly.Module, want: number): Promise<void> {
	const ex = x!;
	const tlsSize = Math.max(ex.__tls_size!.value as number, 1);
	const tlsAlign = Math.max(ex.__tls_align!.value as number, 1);
	const stack = 1 << 20;
	const waits = Array.from({ length: want }, () => {
		const stackTop = (ex.vibe_alloc_aligned(stack, 16) >>> 0) + stack;
		const tls = ex.vibe_alloc_aligned(tlsSize, tlsAlign) >>> 0;
		// keep new URL(...) inline inside new Worker(...) so Vite bundles the worker
		const w = new Worker(new URL('./vibeRustPoolWorker.ts', import.meta.url), { type: 'module' });
		pool.push(w);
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
	let timer = 0;
	await Promise.race([
		Promise.all(waits),
		new Promise<void>((_, reject) => {
			timer = self.setTimeout(() => reject(new Error(`vibe-core pool: workers not instantiated after ${POOL_READY_TIMEOUT_MS} ms`)), POOL_READY_TIMEOUT_MS);
		}),
	]);
	clearTimeout(timer);
}

async function init(module: WebAssembly.Module, want: number, ramMb: number, cpuCount: number): Promise<void> {
	// Warm vibe-hot.wasm Rust Brotli decoder concurrently with vibe-core instantiation and pool startup.
	void ensureVibeHotLoaded();
	shared = WebAssembly.Module.imports(module).some((i) => i.kind === 'memory');
	if (shared) memory = new WebAssembly.Memory({ initial: MT_INITIAL_PAGES, maximum: MT_MAXIMUM_PAGES, shared: true });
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
	const instance = await WebAssembly.instantiate(module, { env: env as WebAssembly.ModuleImports });
	x = instance.exports as unknown as CoreExports;
	if (!memory) memory = x.memory!;
	// the pool must exist before any parallel work (restore copies pages on it); vibe_pool_init
	// returns once every pool thread runs
	if (shared && want > 1) {
		await startPool(module, want);
		if (x.vibe_pool_init(want) !== 0) throw new Error('vibe_pool_init failed');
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

function attachStreamed(drive: number, map: ArrayBuffer): void {
	const dev = CatalogExtentBlockDevice.fromExtentMapBytes(new Uint8Array(map), {
		readOnly: true,
		syncPackLoader: (_packId, url) => fetchPackSync(drive, url),
	});
	streamed.set(drive, dev);
	if (x!.vibe_disk_attach_host(h, drive, dev.sizeBytes) !== 0) throw new Error(`disk 0x${drive.toString(16)}: attach failed`);
}

function reportFetches(): void {
	if (!fetched.packs) return;
	post({ type: 'diskFetch', drive: fetched.drive, packs: fetched.packs, bytes: fetched.bytes, ms: fetched.ms });
	fetched.packs = 0;
	fetched.bytes = 0;
	fetched.ms = 0;
}

async function restore(vds: ArrayBuffer): Promise<void> {
	const t0 = performance.now();
	const input = new Uint8Array(vds);
	let raw: Uint8Array = input;
	if (!isVds1Snapshot(input)) {
		if (!isVibeHotReady()) await ensureVibeHotLoaded();
		raw = brotliDecode(input);
		if (!isVds1Snapshot(raw)) {
			throw new Error('Decompressed vibeDOS snapshot does not start with VDS1 magic.');
		}
	}
	const len = raw.byteLength;
	const ptr = x!.vibe_alloc(len) >>> 0;
	new Uint8Array(mem(), ptr, len).set(raw);
	const rc = x!.vibe_restore_snapshot(h, ptr, len);
	x!.vibe_free(ptr, len);
	reportFetches();
	if (rc !== 0) throw new Error(str(x!.vibe_last_error(h), x!.vibe_last_error_len(h)) || 'restore failed');
	ramView = null;
	restoredMachine = true;
	pointer.reset();
	pointer.setHostDomCursorActive(hostDomCursorActive);
	lastValidCursorSet = cursorEraSet;
	lastValidCursorName = 'arrow';
	lastModernShapeKey = '';
	x!.vibe_set_host_dom_cursor_active?.(h, hostDomCursorActive ? 1 : 0);
	splashHoldSinceMs = 0;
	splashLastSampleMs = 0;
	splashDesktopSamples = 0;
	flushPendingDisplayResize();
	// Seed the Rust mouse router to the restored screen center so modern Windows cursor
	// suppression (Win7/8.1/10/11 CURSOR+ACON blanking) can locate gpcurLogCurrent immediately
	// on tick 0, then nudge absolute pointer transports by 1px so the guest erases any stale
	// software cursor baked into the middle of the restored framebuffer.
	const restoredW = x!.vibe_get_screen_width(h);
	const restoredH = x!.vibe_get_screen_height(h);
	if (restoredW > 0 && restoredH > 0) {
		const cx = Math.floor(restoredW / 2);
		const cy = Math.floor(restoredH / 2);
		x!.vibe_mouse_set_pos?.(h, cx, cy);
	}
	// Zero-stall first frame: run cursor suppression before publishing the restored frame
	// and cursor state on tick 0.
	x!.vibe_display_invalidate(h);
	inflight = false;
	lastCursorPoll = 0;
	const now = performance.now();
	if (splashHoldKind === null) pollCursor(now, true);
	if (hostDomCursorActive && restoredW > 0 && restoredH > 0) {
		const tr = x!.vibe_mouse_transport?.(h) ?? 0;
		const cx = Math.floor(restoredW / 2);
		const cy = Math.floor(restoredH / 2);
		const nx = cx > 0 ? cx - 1 : Math.min(restoredW - 1, cx + 1);
		if ((tr === 3 || tr === 4 || tr === 5) && x!.vibe_mouse_move_abs) {
			x!.vibe_mouse_move_abs(h, nx, cy, 0);
		} else if (tr === 6 || tr === 7) {
			// SerialMouse (6) / InPortMouse (7) on Win 1.x/2.x/3.x: nudge via GuestKernelMouseSync
			// so DISPLAY.DRV immediately erases the stale cursor baked into the restored framebuffer.
			pointer.pointer(nx, cy, 0);
		}
	}
	present(now);
	pollMicDemand();
	post({ type: 'restored', ms: performance.now() - t0 });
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
		x.vibe_display_invalidate(h);
		inflight = false;
	}
}

// Classify the guest screen while the page's era boot splash covers the VM.
// Returns the release reason when the splash should lift, or null while holding.
function sampleSplashHold(ex: CoreExports, now: number): VibeDosSplashReleaseReason | null {
	if (splashHoldSinceMs === 0) splashHoldSinceMs = now;
	let reason: VibeDosSplashReleaseReason | null = null;
	if (now - splashHoldSinceMs >= SPLASH_HOLD_MAX_MS) {
		reason = 'timeout';
	} else if (splashLastSampleMs === 0 || now - splashLastSampleMs >= SPLASH_SAMPLE_INTERVAL_MS) {
		splashLastSampleMs = now;
		const ptr = ex.vibe_get_framebuffer(h) >>> 0;
		const width = ex.vibe_get_screen_width(h);
		const height = ex.vibe_get_screen_height(h);
		const graphical = isGuestGraphical(ex, width, height);
		if (ptr && width > 0 && height > 0) {
			const rgba = new Uint8ClampedArray(mem(), ptr, width * height * 4);
			const screenText = str(ex.vibe_text_screen(h), ex.vibe_text_len(h));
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
	const ex = x!;
	let released: VibeDosSplashReleaseReason | null = null;
	if (splashHoldKind !== null) {
		released = sampleSplashHold(ex, now);
		if (released === null) return;
		// Publish the full frame before splashRelease so the canvas already holds the live
		// desktop or BSOD on the exact frame the page lifts the splash.
		ex.vibe_display_invalidate(h);
	}
	const t0 = performance.now();
	const n = ex.vibe_display_present(h);
	let dv = memView();
	const seq = dv.getUint32(header + OFF_SEQ, true);
	if (seq & 1) {
		if (released !== null) post({ type: 'splashRelease', reason: released });
		return;
	}
	if (n === 0) {
		dv.setUint32(header + OFF_CONSUMED, seq, true);
		if (released !== null) post({ type: 'splashRelease', reason: released });
		return;
	}
	const width = dv.getUint32(header + OFF_WIDTH, true);
	const height = dv.getUint32(header + OFF_HEIGHT, true);
	const isGraphical = isGuestGraphical(ex, width, height);
	lastGraphical = isGraphical;
	const atlas = dv.getUint32(header + OFF_ATLAS, true);
	const rects = new Uint16Array(n * 4);
	let total = 0;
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
	}
	const pixels = new Uint8Array(total);
	let off = 0;
	for (let first = 0; first < n; first += BATCH) {
		const done = ex.vibe_display_convert_batch(h, first, BATCH);
		// a conversion may grow memory, which replaces (or detaches) the buffer
		const buf = mem();
		for (let i = 0; i < done; i++) {
			const r = (first + i) * 4;
			const bytes = rects[r + 2] * rects[r + 3] * 4;
			pixels.set(new Uint8Array(buf, atlas + i * SLOT_BYTES, bytes), off);
			off += bytes;
		}
	}
	dv = memView();
	dv.setUint32(header + OFF_CONSUMED, seq, true);
	inflight = true;
	win.frames++;
	win.tiles += n;
	win.convertMs += performance.now() - t0;
	post({ type: 'frame', width, height, isGraphical, count: n, rects: rects.buffer, pixels: pixels.buffer }, [rects.buffer, pixels.buffer]);
	if (released !== null) post({ type: 'splashRelease', reason: released });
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
		const dv = new DataView(mem());
		const atlas = dv.getUint32(header + OFF_ATLAS, true);
		const out = new Uint8Array(BATCH * SLOT_BYTES);
		for (let first = 0; first < count; first += BATCH) {
			const done = ex.vibe_display_convert_batch(h, first, BATCH);
			out.set(new Uint8Array(mem(), atlas, done * SLOT_BYTES));
		}
		dv.setUint32(header + OFF_CONSUMED, dv.getUint32(header + OFF_SEQ, true), true);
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
	ex.vibe_display_invalidate(h);
	post({ type: 'bench', width, height, tiles, tileMs: (t1 - t0) / n, frameMs: (t2 - t1) / n, threads });
}

function pollWindows(now: number): void {
	if (now - lastWindowsPoll < WINDOWS_POLL_MS) return;
	lastWindowsPoll = now;
	const scan = now - lastWindowsScan >= WINDOWS_SCAN_MS ? 1 : 0;
	if (scan) lastWindowsScan = now;
	const len = x!.vibe_guest_windows(h, scan);
	// a found root is walked every poll without another scan
	if (len) lastWindowsScan = now;
	const json = len ? str(x!.vibe_guest_windows_json(h), len) : '';
	if (json === lastWindowsJson) return;
	lastWindowsJson = json;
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
	post({ type: 'stats', totalInstructions: insns, halted: ex.vibe_is_halted(h) !== 0, mouseReporting: ex.vibe_mouse_reporting(h) !== 0, kernelMouse: pointer.kernelTarget(), wheel: lastWheelOk, inputState: ex.vibe_input_state(h) >>> 0, inputState2: ex.vibe_input_state2(h) >>> 0, inputState3: ex.vibe_input_state3(h) >>> 0, text, render });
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
	if (haltedTimer !== null) {
		clearTimeout(haltedTimer);
		haltedTimer = null;
		x.vibe_wake(h);
		tickChannel.port2.postMessage(0);
	}
}

function slice(): void {
	if (!running || failed || !x) {
		looping = false;
		return;
	}
	try {
		const t0 = performance.now();
		x.vibe_run_ms(h, SLICE_MAX_INSTRUCTIONS, SLICE_MS);
		const t1 = performance.now();
		win.slices++;
		win.runMs += t1 - t0;
		if (!inflight) present(t1);
		if (splashHoldKind === null) {
			pollWindows(t1);
			pollCursor(t1);
		}
		stats(t1);
		pollMicDemand();
		schedule(x.vibe_is_halted(h) !== 0);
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

self.onmessage = async (ev: MessageEvent<WorkerRequest>): Promise<void> => {
	const msg = ev.data;
	if (failed && msg.type !== 'init') return;
	try {
		switch (msg.type) {
			case 'init':
				await init(msg.module, msg.threads, msg.ramMb, msg.cpuCount);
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
				await restore(msg.vds);
				break;
			case 'run':
				startLoop();
				break;
			case 'pause':
				running = false;
				break;
			case 'keys':
				for (const b of msg.bytes) x?.vibe_send_key(h, b & 0x7f, b & 0x80 ? 0 : 1);
				wakeOnInput();
				break;
			case 'pointer':
				if (x && h) {
					// Only route true hardware absolute transports (Win32kHle=1, VBoxVmmDev=2, UsbTablet=4,
					// Int33=8) directly to Rust's MouseRouter::move_abs. Relative transports (Ps2Aux=5,
					// SerialMouse=6, InPortMouse=7) go through RustGuestPointer so GuestKernelMouseSync
					// writes exact guest kernel coordinates (Win 1.x/2.x/3.x/NT/2k/XP) and falls back
					// cleanly to unaccelerated move_abs when no kernel cursor target exists.
					const tr = x.vibe_mouse_transport?.(h) ?? 0;
					const isAbsoluteTransport = tr === 1 || tr === 2 || tr === 4 || tr === 8;
					if (x.vibe_mouse_move_abs && isAbsoluteTransport) {
						x.vibe_mouse_move_abs(h, msg.x, msg.y, msg.buttons & 7);
					} else {
						pointer.pointer(msg.x, msg.y, msg.buttons);
					}
					wakeOnInput();
				}
				break;
			case 'hostDomCursor':
				hostDomCursorActive = Boolean(msg.active);
				pointer.setHostDomCursorActive(hostDomCursorActive);
				if (x && h) x.vibe_set_host_dom_cursor_active?.(h, hostDomCursorActive ? 1 : 0);
				break;
			case 'cursorEra':
				cursorEraSet = msg.set ?? null;
				if (cursorEraSet && !lastValidCursorSet) lastValidCursorSet = cursorEraSet;
				break;
			case 'mouseButton':
				if (x && h) {
					pointer.syncButtons(msg.buttons);
					if (x.vibe_mouse_button) x.vibe_mouse_button(h, msg.buttons & 7);
					else x.vibe_send_mouse(h, 0, 0, msg.buttons & 7);
					wakeOnInput();
				}
				break;
			case 'displayResize':
				if (Number.isFinite(msg.width) && Number.isFinite(msg.height) && msg.width > 0 && msg.height > 0) {
					pendingDisplayResize = { width: msg.width, height: msg.height };
					flushPendingDisplayResize();
				}
				break;
			case 'mouseProtocol':
				if (x && h) x.vibe_mouse_protocol(h, msg.id);
				break;
			case 'wheel':
				if (x && h) {
					lastWheelOk = x.vibe_mouse_wheel ? x.vibe_mouse_wheel(h, msg.notches) !== 0 : pointer.wheel(msg.notches);
					wakeOnInput();
				}
				break;
			case 'mouse':
				if (x && h) {
					if (x.vibe_mouse_move_rel) x.vibe_mouse_move_rel(h, msg.dx, msg.dy, msg.buttons & 7);
					else x.vibe_send_mouse(h, msg.dx | 0, msg.dy | 0, msg.buttons & 7);
					wakeOnInput();
				}
				break;
			case 'ack':
				inflight = false;
				if (running && !failed && x && h && haltedTimer !== null) {
					present(performance.now());
				}
				break;
			case 'bench':
				if (x && h) bench(msg.n);
				break;
			case 'invalidate':
				if (x && h) x.vibe_display_invalidate(h);
				inflight = false;
				break;
			case 'splashHold':
				setSplashHold(msg.kind ?? null);
				break;
			case 'micPcm':
				if (x && h && x.vibe_mic_buf_ptr && x.vibe_push_mic_pcm && msg.samples.length > 0) {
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
		}
	} catch (err) {
		fail(err);
	}
};
