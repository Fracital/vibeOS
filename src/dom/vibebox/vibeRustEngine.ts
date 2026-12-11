// vibeDOS RS: the Rust engine for a vibeBox VM. rust/crates/vibe-wasm (vibe-dev on vibe-cpu) is built
// to public/vibedos-wasm/vibe-core.wasm; this module loads it, restores the VM's VDS1 saved state,
// runs the guest on the page thread once per animation frame and draws the framebuffer into the
// runtime window's .vibebox-canvas. A VM uses it when Settings > System > Engine is vibeDOS RS.
import { assetUrl } from '../types';
import { vibeBoxStore, type VmConfig } from './model';
import { activeVmSessions, type VmSession, type VmSessionCallbacks, type VmSessionStats } from './session';
import { decompressVdsSnapshot, fetchCachedSnapshotBytes, loadDiskSlotBytes } from './vibeDosBridge';
import { domCodeToPs2Scancodes } from './vibeDosProtocol';

export const VIBE_CORE_WASM_URL = '/vibedos-wasm/vibe-core.wasm';

// guest instructions one frame may run; the 12 ms budget inside vibe_run ends most frames first
const FRAME_MAX_INSTRUCTIONS = 40_000_000;
const FRAME_BUDGET_MS = 12;

interface VibeCoreExports {
	memory: WebAssembly.Memory;
	vibe_alloc(len: number): number;
	vibe_free(ptr: number, len: number): void;
	vibe_create_machine(ramMb: number, cpuCount: number): number;
	vibe_destroy_machine(h: number): void;
	vibe_attach_disk(h: number, drive: number, ptr: number, len: number): number;
	vibe_restore_snapshot(h: number, ptr: number, len: number): number;
	vibe_run(h: number, maxInsns: number): number;
	vibe_run_ms(h: number, maxInsns: number, budgetMs: number): number;
	vibe_is_halted(h: number): number;
	vibe_total_instructions(h: number): number;
	vibe_get_framebuffer(h: number): number;
	vibe_get_screen_width(h: number): number;
	vibe_get_screen_height(h: number): number;
	vibe_send_key(h: number, scancode: number, pressed: number): void;
	vibe_send_mouse(h: number, x: number, y: number, buttons: number): void;
	vibe_text_screen(h: number): number;
	vibe_text_len(h: number): number;
	vibe_last_error(h: number): number;
	vibe_last_error_len(h: number): number;
	vibe_panic_message(): number;
	vibe_panic_message_len(): number;
}

let modulePromise: Promise<WebAssembly.Module> | null = null;

// compiled once per page; every VM on the Rust engine gets its own instance and memory
function loadVibeCoreModule(): Promise<WebAssembly.Module> {
	if (modulePromise) return modulePromise;
	modulePromise = (async () => {
		const url = assetUrl(VIBE_CORE_WASM_URL);
		const res = await fetch(url);
		if (!res.ok) throw new Error(`vibe-core.wasm: HTTP ${res.status} ${res.statusText}`.trim());
		// compileStreaming needs Content-Type application/wasm; dev servers and some CDNs send
		// application/octet-stream, so fall back to compiling the bytes
		if (typeof WebAssembly.compileStreaming === 'function' && res.headers.get('content-type')?.includes('application/wasm')) {
			return await WebAssembly.compileStreaming(res);
		}
		return await WebAssembly.compile(await res.arrayBuffer());
	})();
	modulePromise.catch(() => {
		modulePromise = null;
	});
	return modulePromise;
}

const utf8 = new TextDecoder();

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

// one vibe_dev::Machine inside one wasm instance
export class VibeCore {
	private readonly x: VibeCoreExports;
	private h: number;

	private constructor(x: VibeCoreExports, ramMb: number, cpuCount: number) {
		this.x = x;
		this.h = x.vibe_create_machine(ramMb, cpuCount);
	}

	static async create(ramMb: number, cpuCount: number): Promise<VibeCore> {
		const mod = await loadVibeCoreModule();
		const instance = await WebAssembly.instantiate(mod, {
			env: {
				vibe_host_now_ms: () => performance.now(),
				vibe_host_wall_ms: () => Date.now(),
			},
		});
		return new VibeCore(instance.exports as unknown as VibeCoreExports, ramMb, cpuCount);
	}

	private bytes(): Uint8Array {
		return new Uint8Array(this.x.memory.buffer);
	}

	private str(ptr: number, len: number): string {
		return ptr && len ? utf8.decode(this.bytes().subarray(ptr, ptr + len)) : '';
	}

	private withBuffer<T>(data: Uint8Array, fn: (ptr: number) => T): T {
		const ptr = this.x.vibe_alloc(data.byteLength);
		try {
			this.bytes().set(data, ptr);
			return fn(ptr);
		} finally {
			this.x.vibe_free(ptr, data.byteLength);
		}
	}

	// the reason the instance trapped, when a Rust panic caused it
	panicMessage(): string {
		return this.str(this.x.vibe_panic_message(), this.x.vibe_panic_message_len());
	}

	attachDisk(drive: number, data: Uint8Array): void {
		this.withBuffer(data, (ptr) => this.x.vibe_attach_disk(this.h, drive, ptr, data.byteLength));
	}

	restore(vds: Uint8Array): void {
		const rc = this.withBuffer(vds, (ptr) => this.x.vibe_restore_snapshot(this.h, ptr, vds.byteLength));
		if (rc !== 0) throw new Error(this.str(this.x.vibe_last_error(this.h), this.x.vibe_last_error_len(this.h)) || 'restore failed');
	}

	run(maxInstructions: number, budgetMs: number): number {
		return this.x.vibe_run_ms(this.h, maxInstructions, budgetMs);
	}

	totalInstructions(): number {
		return this.x.vibe_total_instructions(this.h);
	}

	// R, G, B, A pixels as a view into wasm memory, valid until the next call into the module
	frame(): { width: number; height: number; rgba: Uint8ClampedArray } | null {
		const ptr = this.x.vibe_get_framebuffer(this.h);
		const width = this.x.vibe_get_screen_width(this.h);
		const height = this.x.vibe_get_screen_height(this.h);
		if (!ptr || !width || !height) return null;
		return { width, height, rgba: new Uint8ClampedArray(this.x.memory.buffer, ptr, width * height * 4) };
	}

	// one set 1 scancode byte (make, break or the 0xE0 prefix), as the 8042 receives it
	scancodeByte(byte: number): void {
		this.x.vibe_send_key(this.h, byte & 0x7f, byte & 0x80 ? 0 : 1);
	}

	mouse(dx: number, dy: number, buttons: number): void {
		this.x.vibe_send_mouse(this.h, dx | 0, dy | 0, buttons & 7);
	}

	textScreen(): string {
		const ptr = this.x.vibe_text_screen(this.h);
		return this.str(ptr, this.x.vibe_text_len(this.h));
	}

	destroy(): void {
		if (!this.h) return;
		this.x.vibe_destroy_machine(this.h);
		this.h = 0;
	}
}

export class VibeRustSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;

	private core: VibeCore | null = null;
	private callbacks: VmSessionCallbacks = {};
	private container: HTMLElement | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private imageData: ImageData | null = null;
	private cleanup: (() => void)[] = [];
	private raf = 0;
	private generation = 0;
	private running = false;
	private paused = false;
	private destroyed = false;
	private keyboardEnabled = true;
	private mouseEnabled = true;
	private audioMuted = true;
	private startedAt: number | null = null;
	private width = 720;
	private height = 400;
	private buttons = 0;
	private lastPreview: string | null = null;
	private lastScreenshot: string | null = null;
	// the brotli-decoded state and the disks it was restored with, kept for reset and restart
	private vds: Uint8Array | null = null;
	private disks: [number, Uint8Array][] = [];

	constructor(config: VmConfig) {
		this.vmId = config.id;
		this.config = config;
	}

	async start(screenContainer: HTMLElement, callbacks: VmSessionCallbacks = {}, options?: { cold?: boolean }): Promise<void> {
		this.callbacks = callbacks;
		this.container = screenContainer;
		this.destroyed = false;
		const gen = ++this.generation;
		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.attachDisplay(screenContainer);
		try {
			if (options?.cold || !this.config.stateImageUrl || this.config.bootMenu) {
				throw new Error(
					'vibeDOS RS starts a VM from its saved state and has no cold boot yet. To cold boot this VM, set Settings > System > Engine to vibeDOS.'
				);
			}
			callbacks.onProgress?.('Loading vibeDOS RS (vibe-core.wasm)...', 0.05);
			const abort = new AbortController();
			const corePromise = VibeCore.create(this.config.memoryMb, Math.max(1, this.config.cpuCount ?? 1));
			const statePromise = fetchCachedSnapshotBytes(this.config.stateImageUrl, abort.signal);
			const fdaPromise = loadDiskSlotBytes(this.config.storage.fda, abort.signal, (label, f) => callbacks.onProgress?.(label, 0.1 + f * 0.4));
			const hdaPromise = loadDiskSlotBytes(this.config.storage.hda, abort.signal, (label, f) => callbacks.onProgress?.(label, 0.1 + f * 0.6));
			const [core, stateBuf, fda, hda] = await Promise.all([corePromise, statePromise, fdaPromise, hdaPromise]);
			if (gen !== this.generation || this.destroyed) {
				core.destroy();
				return;
			}
			if (!stateBuf) throw new Error(`Saved state ${this.config.stateImageUrl} could not be fetched`);
			callbacks.onProgress?.('Decoding saved state...', 0.8);
			this.vds = new Uint8Array(await decompressVdsSnapshot(stateBuf));
			this.disks = [];
			if (fda) this.disks.push([0x00, fda]);
			if (hda) this.disks.push([0x80, hda]);
			this.core = core;
			this.restoreInto(core);
			this.startedAt = Date.now();
			this.running = true;
			this.paused = false;
			callbacks.onProgress?.('Running on vibeDOS RS', 1);
			this.drawFrame();
			this.loop(gen);
			callbacks.onReady?.();
		} catch (err) {
			if (gen !== this.generation) return;
			this.running = false;
			vibeBoxStore.setState(this.vmId, 'aborted');
			callbacks.onError?.(err instanceof Error ? err.message : String(err));
		}
	}

	private restoreInto(core: VibeCore): void {
		for (const [drive, bytes] of this.disks) core.attachDisk(drive, bytes);
		core.restore(this.vds!);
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

		const onKey = (down: boolean) => (ev: KeyboardEvent): void => {
			if (!this.keyboardEnabled || !this.core || !this.running || this.paused) return;
			if (ev.code === this.config.hostKey) return;
			const codes = domCodeToPs2Scancodes(ev.code, !down);
			if (!codes) return;
			ev.preventDefault();
			ev.stopPropagation();
			this.sendBytes(codes);
		};
		const keydown = onKey(true);
		const keyup = onKey(false);
		container.addEventListener('keydown', keydown);
		container.addEventListener('keyup', keyup);

		// PS/2 counts follow guest pixels, so CSS-scaled motion is converted back to the framebuffer
		const onMove = (ev: PointerEvent | MouseEvent): void => {
			if (!this.mouseEnabled || !this.core || !this.running || this.paused || !this.canvas) return;
			const rect = this.canvas.getBoundingClientRect();
			const sx = rect.width > 0 ? this.width / rect.width : 1;
			const sy = rect.height > 0 ? this.height / rect.height : 1;
			const dx = Math.round(ev.movementX * sx);
			const dy = Math.round(ev.movementY * sy);
			if (dx || dy) this.core.mouse(dx, dy, this.buttons);
		};
		const onButtons = (ev: PointerEvent): void => {
			if (!this.mouseEnabled || !this.core || !this.running || this.paused) return;
			// PointerEvent.buttons has the PS/2 bit order already: 1 left, 2 right, 4 middle
			this.buttons = ev.buttons & 7;
			this.core.mouse(0, 0, this.buttons);
		};
		const onContext = (ev: Event): void => ev.preventDefault();
		canvas.addEventListener('pointermove', onMove);
		canvas.addEventListener('pointerdown', onButtons);
		canvas.addEventListener('pointerup', onButtons);
		canvas.addEventListener('contextmenu', onContext);
		const lockedMove = (ev: MouseEvent): void => {
			if (document.pointerLockElement === this.canvas) onMove(ev);
		};
		document.addEventListener('mousemove', lockedMove);
		const cv = canvas;
		this.cleanup.push(() => {
			container.removeEventListener('keydown', keydown);
			container.removeEventListener('keyup', keyup);
			cv.removeEventListener('pointermove', onMove);
			cv.removeEventListener('pointerdown', onButtons);
			cv.removeEventListener('pointerup', onButtons);
			cv.removeEventListener('contextmenu', onContext);
			document.removeEventListener('mousemove', lockedMove);
		});
	}

	private detachDisplay(): void {
		for (const fn of this.cleanup.splice(0)) fn();
	}

	private loop(gen: number): void {
		const tick = (): void => {
			if (gen !== this.generation || this.destroyed || !this.core) return;
			this.raf = requestAnimationFrame(tick);
			if (!this.running || this.paused) return;
			try {
				this.core.run(FRAME_MAX_INSTRUCTIONS, FRAME_BUDGET_MS);
				this.drawFrame();
			} catch (err) {
				this.fail(err);
			}
		};
		cancelAnimationFrame(this.raf);
		this.raf = requestAnimationFrame(tick);
	}

	// a trap (Rust panic, unreachable, out of memory) leaves the instance unusable
	private fail(err: unknown): void {
		const panic = this.core?.panicMessage() ?? '';
		const msg = `vibeDOS RS stopped: ${panic || (err instanceof Error ? err.message : String(err))}`;
		console.error(msg, err);
		this.running = false;
		cancelAnimationFrame(this.raf);
		this.core = null;
		vibeBoxStore.setState(this.vmId, 'aborted');
		this.callbacks.onError?.(msg);
	}

	private drawFrame(): void {
		if (!this.core || !this.canvas || !this.ctx) return;
		const f = this.core.frame();
		if (!f) return;
		if (f.width !== this.width || f.height !== this.height || !this.imageData) {
			this.width = f.width;
			this.height = f.height;
			this.canvas.width = f.width;
			this.canvas.height = f.height;
			this.imageData = this.ctx.createImageData(f.width, f.height);
			this.callbacks.onScreenSize?.(f.width, f.height, true);
		}
		this.imageData.data.set(f.rgba);
		this.ctx.putImageData(this.imageData, 0, 0);
	}

	private sendBytes(codes: number[]): void {
		if (!this.core) return;
		for (const b of codes) this.core.scancodeByte(b);
	}

	async stop(): Promise<void> {
		this.running = false;
		this.paused = false;
		cancelAnimationFrame(this.raf);
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}

	async pause(): Promise<void> {
		if (!this.running || this.paused) return;
		this.paused = true;
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (!this.core || this.destroyed) return;
		this.paused = false;
		this.running = true;
		vibeBoxStore.setState(this.vmId, 'running');
	}

	// vibe-dev has no reset line yet, so reset goes back to the saved state the VM resumed from
	reset(): void {
		if (!this.core || !this.vds) return;
		const gen = this.generation;
		void (async () => {
			try {
				const core = await VibeCore.create(this.config.memoryMb, Math.max(1, this.config.cpuCount ?? 1));
				if (gen !== this.generation || this.destroyed) return;
				this.restoreInto(core);
				this.core?.destroy();
				this.core = core;
				this.startedAt = Date.now();
				this.running = true;
				this.paused = false;
				vibeBoxStore.setState(this.vmId, 'running');
				this.loop(gen);
			} catch (err) {
				this.fail(err);
			}
		})();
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
		for (const ch of text) {
			const key = TEXT_KEYS.get(ch);
			if (!key) continue;
			const make = domCodeToPs2Scancodes(key.code, false);
			const brk = domCodeToPs2Scancodes(key.code, true);
			if (!make || !brk) continue;
			this.sendBytes(key.shift ? [0x2a, ...make, ...brk, 0xaa] : [...make, ...brk]);
		}
	}

	getInstructionCounter(): number {
		return this.core?.totalInstructions() ?? 0;
	}

	getHostPid(): number | null {
		return null;
	}

	setKeyboardEnabled(enabled: boolean): void {
		this.keyboardEnabled = enabled;
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
	}

	lockMouse(): void {
		void this.canvas?.requestPointerLock?.();
	}

	unlockMouse(): void {
		if (document.pointerLockElement === this.canvas) document.exitPointerLock();
	}

	isPointerLocked(): boolean {
		return Boolean(this.canvas) && document.pointerLockElement === this.canvas;
	}

	// vibe-dev's sound devices have no host output in the browser build yet
	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
	}

	setCableConnected(_connected: boolean): void {}

	setFocused(_focused: boolean): void {}

	setVisible(_visible: boolean): void {}

	// the runtime sizes .vibebox-screen from getNativeDisplaySize and the canvas fills it
	setScale(_mode: 'fit' | 'fill' | 'fixed', _scale?: number): void {}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return { width: this.width, height: this.height, isGraphical: true };
	}

	getInstance(): VibeCore | null {
		return this.core;
	}

	// the guest text screen, for tests and the debugger
	getTextScreen(): string {
		return this.core?.textScreen() ?? '';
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
		return false;
	}

	isRemote(): boolean {
		return false;
	}

	capturePreview(): string | null {
		if (!this.canvas || !this.core) return this.lastPreview;
		const scale = Math.min(1, 320 / this.width);
		const c = document.createElement('canvas');
		c.width = Math.max(1, Math.round(this.width * scale));
		c.height = Math.max(1, Math.round(this.height * scale));
		c.getContext('2d')?.drawImage(this.canvas, 0, 0, c.width, c.height);
		this.lastPreview = c.toDataURL('image/png');
		return this.lastPreview;
	}

	captureScreenshot(): string | null {
		if (!this.canvas || !this.core) return this.lastScreenshot;
		this.lastScreenshot = this.canvas.toDataURL('image/png');
		return this.lastScreenshot;
	}

	async saveState(): Promise<ArrayBuffer> {
		throw new Error('vibeDOS RS cannot save a running machine yet (vibe-dev restores VDS1 states but does not write them).');
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		const vds = new Uint8Array(await decompressVdsSnapshot(buf));
		const core = await VibeCore.create(this.config.memoryMb, Math.max(1, this.config.cpuCount ?? 1));
		this.vds = vds;
		this.restoreInto(core);
		this.core?.destroy();
		this.core = core;
		this.running = true;
		this.paused = false;
		vibeBoxStore.setState(this.vmId, 'running');
		this.loop(this.generation);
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
			diskReads: 0,
			diskWrites: 0,
		};
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.generation++;
		this.running = false;
		this.paused = false;
		cancelAnimationFrame(this.raf);
		this.unlockMouse();
		this.detachDisplay();
		this.core?.destroy();
		this.core = null;
		this.vds = null;
		this.disks = [];
		if (activeVmSessions.get(this.vmId) === this) activeVmSessions.delete(this.vmId);
		vibeBoxStore.setState(this.vmId, 'powered-off');
	}
}
