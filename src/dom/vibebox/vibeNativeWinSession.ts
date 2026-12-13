// Zero-emulation 100% Rust Windows desktop session (vibedos-native) backed by vibe-win in vibe-wasm.
// Runs in both desktop vibebox and web browsers without any x86 emulator or Microsoft EXE/DLL binaries.
import { assetUrl } from '../types';
import { computePaintedVideoRect, mapClientToGuestCoords } from './core/mouseSync';
import { VmKeyboardTracker, isEditableOrMenuTarget } from './keyboardShortcuts';
import { domCodeToPs2Scancodes } from './vibeDosProtocol';
import { vibeBoxStore, type VmConfig, type VmStorageSlot } from './model';
import { activeVmSessions, type VmSession, type VmSessionCallbacks, type VmSessionStats } from './session';
import { VIBE_CORE_WASM_URL } from './vibeRustEngine';

interface NativeWinWasmExports {
	memory: WebAssembly.Memory;
	vibe_alloc(len: number): number;
	vibe_free(ptr: number, len: number): void;
	vibe_native_win_create(edition: number, width: number, height: number): number;
	vibe_native_win_destroy(handle: number): void;
	vibe_native_win_resize(handle: number, width: number, height: number): number;
	vibe_native_win_render(handle: number): number;
	vibe_native_win_width(handle: number): number;
	vibe_native_win_height(handle: number): number;
	vibe_native_win_mouse(handle: number, x: number, y: number, buttons: number): number;
	vibe_native_win_wheel?(handle: number, notches: number): number;
	vibe_native_win_key(handle: number, scancode: number, pressed: number): number;
	vibe_native_win_launch(handle: number, ptr: number, len: number): number;
	vibe_native_win_tick(handle: number, dtMs: number): number;
	vibe_native_win_status_json(handle: number): number;
	vibe_native_win_status_ptr(handle: number): number;
}

export function nativeWinEditionIdForVm(vm: Pick<VmConfig, 'presetKey' | 'osFamily' | 'name'>): number {
	const text = `${vm.presetKey ?? ''} ${vm.osFamily ?? ''} ${vm.name ?? ''}`.toLowerCase();
	if (
		text.includes('win101') ||
		text.includes('windows 1.') ||
		text.includes('win203') ||
		text.includes('windows 2.') ||
		text.includes('win30') ||
		text.includes('win31') ||
		text.includes('windows 3')
	) {
		return 0;
	}
	if (text.includes('win95') || text.includes('windows 95')) return 1;
	if (text.includes('win98') || text.includes('windows 98')) return 2;
	if (text.includes('winme') || text.includes('windows me')) return 3;
	if (text.includes('winnt4') || text.includes('winnt3') || text.includes('winnt') || text.includes('windows nt')) return 4;
	if (text.includes('win2k') || text.includes('windows 2000')) return 5;
	if (text.includes('winxp') || text.includes('windows xp') || text.includes('sandboxp')) return 6;
	if (text.includes('vista')) return 7;
	if (text.includes('tiny7') || text.includes('win7') || text.includes('windows 7')) return 8;
	if (text.includes('tiny81') || text.includes('win81') || text.includes('windows 8.1')) return 10;
	if (text.includes('win8') || text.includes('windows 8')) return 9;
	if (text.includes('tiny11') || text.includes('win11') || text.includes('windows 11')) return 12;
	if (text.includes('tiny10') || text.includes('win10') || text.includes('windows 10')) return 11;
	return 11; // Windows 10 default
}

export function isNativeWinPreset(vm: Pick<VmConfig, 'presetKey' | 'osFamily' | 'name'>): boolean {
	if (vm.presetKey === 'vibedos-native') return true;
	const text = `${vm.presetKey ?? ''} ${vm.osFamily ?? ''} ${vm.name ?? ''}`.toLowerCase();
	if (/(reactos|freedos|msdos|linux|ubuntu|debian|alpine|kolibri|haiku|serenity|redox|bsd|minix|plan9)/.test(text)) {
		return false;
	}
	return /^(win101|win203|win30|win31|win95|win98|winme|winnt|winnt3|winnt4|win2k|winxp|winvista|win7|win8|win81|win10|win11)$/.test(
		vm.osFamily
	) || /(windows|win101|win203|win30|win31|win95|win98|winme|winnt|win2k|winxp|vista|tiny7|tiny81|tiny10|tiny11)/.test(text);
}

// US keyboard layout map for sendText/sendKeys so punctuation and symbols work cleanly.
const NATIVE_TEXT_KEYS: ReadonlyMap<string, { code: string; shift: boolean }> = (() => {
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

let cachedNativeModule: Promise<WebAssembly.Module> | null = null;

function loadNativeWinWasmModule(): Promise<WebAssembly.Module> {
	if (cachedNativeModule) return cachedNativeModule;
	cachedNativeModule = (async () => {
		const res = await fetch(assetUrl(VIBE_CORE_WASM_URL));
		if (!res.ok) throw new Error(`${VIBE_CORE_WASM_URL}: HTTP ${res.status} ${res.statusText}`.trim());
		if (
			typeof WebAssembly.compileStreaming === 'function' &&
			res.headers.get('content-type')?.includes('application/wasm')
		) {
			return await WebAssembly.compileStreaming(res);
		}
		return await WebAssembly.compile(await res.arrayBuffer());
	})();
	cachedNativeModule.catch(() => {
		cachedNativeModule = null;
	});
	return cachedNativeModule;
}

export class VibeNativeWinSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;

	private wasm: NativeWinWasmExports | null = null;
	private handle = 0;
	private callbacks: VmSessionCallbacks = {};
	private container: HTMLElement | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private cleanup: (() => void)[] = [];
	private rafId = 0;
	private lastTickMs = 0;
	private running = false;
	private paused = false;
	private focused = true;
	private destroyed = false;
	private keyboardEnabled = true;
	private mouseEnabled = true;
	private audioMuted = true;
	private startedAt: number | null = null;
	private width = 1024;
	private height = 768;
	private buttons = 0;
	private paintedFrames = 0;
	private hostFps = 60;
	private fpsWindowStart = 0;
	private fpsWindowTicks = 0;
	private lastPreview: string | null = null;
	private lastScreenshot: string | null = null;
	private readonly keyTracker = new VmKeyboardTracker();

	constructor(config: VmConfig) {
		this.vmId = config.id;
		this.config = config;
		this.audioMuted = !config.audioEnabled;
	}

	getActiveEngine(): 'native' {
		return 'native';
	}

	getPaintedFrames(): number {
		return this.paintedFrames;
	}

	getHostFps(): number {
		if (!this.running || this.paused) return 0;
		return this.hostFps > 0 ? this.hostFps : 60;
	}

	async start(screenContainer: HTMLElement, callbacks: VmSessionCallbacks = {}): Promise<void> {
		this.callbacks = callbacks;
		this.container = screenContainer;
		this.destroyed = false;
		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		callbacks.onProgress?.(`Starting ${this.config.name}...`, 0.2);

		try {
			const mod = await loadNativeWinWasmModule();
			if (this.destroyed) return;
			const inst = await WebAssembly.instantiate(mod, {
				env: {
					vibe_host_now_ms: () => performance.now(),
					vibe_host_wall_ms: () => Date.now(),
					vibe_host_disk_read: () => -1,
				},
			});
			const exportsObj = inst.exports as unknown as Partial<NativeWinWasmExports>;
			if (typeof exportsObj.vibe_native_win_create !== 'function' || !exportsObj.memory) {
				throw new Error('vibe-core.wasm does not export vibe_native_win_create (rebuild vibe-wasm)');
			}
			const wasm = exportsObj as NativeWinWasmExports;
			this.wasm = wasm;
			const editionId = nativeWinEditionIdForVm(this.config);
			this.handle = wasm.vibe_native_win_create(editionId, this.width, this.height);
			if (!this.handle) {
				throw new Error('vibe_native_win_create returned null handle');
			}
			this.width = wasm.vibe_native_win_width(this.handle) || this.width;
			this.height = wasm.vibe_native_win_height(this.handle) || this.height;

			this.attachDisplay(screenContainer);
			this.startedAt = Date.now();
			this.lastTickMs = performance.now();
			this.fpsWindowStart = this.lastTickMs;
			this.fpsWindowTicks = 0;
			this.hostFps = 60;
			this.running = true;
			this.paused = false;
			this.paintFrame(true);
			this.callbacks.onScreenSize?.(this.width, this.height, true);
			this.scheduleLoop();
			callbacks.onProgress?.('Running', 1);
			callbacks.onReady?.();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.running = false;
			vibeBoxStore.setState(this.vmId, 'aborted');
			this.callbacks.onError?.(`vibeDOS Native (WASM) failed to start: ${msg}`);
		}
	}

	private scheduleLoop(): void {
		if (this.rafId || this.destroyed) return;
		this.rafId = requestAnimationFrame((now) => {
			this.rafId = 0;
			if (this.destroyed || !this.running) return;
			if (!this.paused && this.wasm && this.handle) {
				const dt = Math.max(0, Math.min(100, now - this.lastTickMs));
				this.lastTickMs = now;
				this.fpsWindowTicks++;
				const span = now - this.fpsWindowStart;
				if (span >= 500) {
					this.hostFps = Math.max(1, (this.fpsWindowTicks * 1000) / span);
					this.fpsWindowStart = now;
					this.fpsWindowTicks = 0;
				}
				if (this.wasm.vibe_native_win_tick(this.handle, dt) !== 0) {
					this.paintFrame(false);
				}
			}
			this.scheduleLoop();
		});
	}

	private paintFrame(force: boolean, notifySize = true): void {
		const wasm = this.wasm;
		const canvas = this.canvas;
		const ctx = this.ctx;
		if (!wasm || !this.handle || !canvas || !ctx) return;
		const w = wasm.vibe_native_win_width(this.handle);
		const h = wasm.vibe_native_win_height(this.handle);
		if (w <= 0 || h <= 0) return;
		const sizeChanged = canvas.width !== w || canvas.height !== h || this.width !== w || this.height !== h;
		if (force || sizeChanged) {
			this.width = w;
			this.height = h;
			canvas.width = w;
			canvas.height = h;
			if (notifySize) this.callbacks.onScreenSize?.(w, h, true);
		}
		const ptr = wasm.vibe_native_win_render(this.handle);
		if (!ptr) return;
		const bytes = w * h * 4;
		const view = new Uint8ClampedArray(wasm.memory.buffer, ptr, bytes);
		const copy = new Uint8ClampedArray(bytes);
		copy.set(view);
		ctx.putImageData(new ImageData(copy, w, h), 0, 0);
		this.paintedFrames++;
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
		if (container.tabIndex < 0) container.tabIndex = 0;

		const isKeyTargetActive = (ev: KeyboardEvent): boolean => {
			if (!this.keyboardEnabled || !this.wasm || !this.handle || !this.running || this.paused) return false;
			const activeEl = document.activeElement;
			const inVm = this.focused || Boolean(activeEl && container.contains(activeEl));
			if (!inVm) return false;
			if (isEditableOrMenuTarget(ev.target) || isEditableOrMenuTarget(activeEl)) return false;
			return true;
		};
		const hostKey = this.config.hostKey || 'ControlRight';
		const deliverScancodes = (codes: number[]): void => {
			if (!this.wasm || !this.handle) return;
			let dirty = false;
			let ext = false;
			for (const b of codes) {
				if (b === 0xe0) {
					ext = true;
					continue;
				}
				const pressed = (b & 0x80) === 0;
				const sc = (ext ? 0xe000 : 0) | (b & 0x7f);
				ext = false;
				if (this.wasm.vibe_native_win_key(this.handle, sc, pressed ? 1 : 0) !== 0) {
					dirty = true;
				}
			}
			if (dirty) this.paintFrame(false);
		};
		const keydown = (ev: KeyboardEvent): void => {
			if (!isKeyTargetActive(ev)) return;
			// Handle Win+R cleanly by opening Command Prompt inside the native Rust desktop.
			if (ev.metaKey && ev.code === 'KeyR') {
				ev.preventDefault();
				ev.stopPropagation();
				void this.launchNativeCommand('cmd.exe');
				return;
			}
			// Keep Alt+Tab inside the native desktop so the browser does not steal focus.
			if (ev.altKey && ev.code === 'Tab') {
				ev.preventDefault();
				ev.stopPropagation();
				deliverScancodes([0x38, 0x0f, 0x8f, 0xb8]);
				return;
			}
			const res = this.keyTracker.handleKeyDown(ev, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0) deliverScancodes(res.codes);
		};
		const keyup = (ev: KeyboardEvent): void => {
			const active = isKeyTargetActive(ev);
			const res = this.keyTracker.handleKeyUp(ev, active, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0 && this.running && !this.paused) deliverScancodes(res.codes);
		};

		const fitMode = (): 'contain' | 'fill' =>
			canvas.closest('.vibebox-stretch') ? 'fill' : 'contain';
		const guestXY = (ev: MouseEvent): { x: number; y: number; inside: boolean } | null => {
			const rect = canvas.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0 || this.width <= 0 || this.height <= 0) return null;
			return mapClientToGuestCoords(ev.clientX, ev.clientY, rect, this.width, this.height, fitMode());
		};
		const pointerButtonBit = (button: number): number => (button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0);
		const sendMouse = (ev: PointerEvent, nextButtons: number): void => {
			if (!this.mouseEnabled || !this.wasm || !this.handle || !this.running || this.paused) return;
			const p = guestXY(ev);
			if (!p) return;
			if (!p.inside && nextButtons === 0) return;
			if (this.wasm.vibe_native_win_mouse(this.handle, Math.round(p.x), Math.round(p.y), nextButtons) !== 0) {
				this.paintFrame(false);
			}
		};
		const onMove = (ev: PointerEvent): void => {
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			sendMouse(ev, this.buttons);
		};
		const onButtons = (ev: PointerEvent): void => {
			let nextButtons = typeof ev.buttons === 'number' ? ev.buttons & 7 : this.buttons;
			if (ev.type === 'pointerdown') {
				container.focus({ preventScroll: true });
				nextButtons |= pointerButtonBit(ev.button);
				try {
					canvas.setPointerCapture?.(ev.pointerId);
				} catch {
					// Ignore synthetic or non-capturable pointer events so the click is still delivered.
				}
			} else if (ev.type === 'pointerup') {
				nextButtons &= ~pointerButtonBit(ev.button);
				try {
					if (canvas.hasPointerCapture?.(ev.pointerId)) canvas.releasePointerCapture?.(ev.pointerId);
				} catch {
					// Ignore release errors on synthetic events.
				}
			}
			this.buttons = nextButtons;
			sendMouse(ev, nextButtons);
		};
		const releaseButtons = (): void => {
			if (this.buttons === 0) return;
			this.buttons = 0;
			if (this.mouseEnabled && this.wasm && this.handle && this.running && !this.paused) {
				this.wasm.vibe_native_win_mouse(this.handle, 0, 0, 0);
			}
		};
		const onWheel = (ev: WheelEvent): void => {
			if (!this.mouseEnabled || !this.wasm || !this.handle || !this.running || this.paused) return;
			ev.preventDefault();
			const step = ev.deltaMode === 0 ? ev.deltaY / 100 : ev.deltaY;
			const notches = step > 0 ? Math.max(1, Math.round(step)) : step < 0 ? Math.min(-1, Math.round(step)) : 0;
			if (notches !== 0 && typeof this.wasm.vibe_native_win_wheel === 'function') {
				if (this.wasm.vibe_native_win_wheel(this.handle, notches) !== 0) {
					this.paintFrame(false);
				}
			}
		};
		const onContext = (ev: Event): void => ev.preventDefault();
		const onBlur = (): void => {
			releaseButtons();
			const codes = this.keyTracker.releaseAll();
			if (codes.length > 0) deliverScancodes(codes);
		};

		window.addEventListener('keydown', keydown, true);
		window.addEventListener('keyup', keyup, true);
		window.addEventListener('blur', onBlur);
		canvas.addEventListener('pointermove', onMove);
		canvas.addEventListener('pointerdown', onButtons);
		canvas.addEventListener('pointerup', onButtons);
		canvas.addEventListener('pointercancel', releaseButtons);
		canvas.addEventListener('wheel', onWheel, { passive: false });
		canvas.addEventListener('contextmenu', onContext);

		this.cleanup.push(() => {
			window.removeEventListener('keydown', keydown, true);
			window.removeEventListener('keyup', keyup, true);
			window.removeEventListener('blur', onBlur);
			canvas.removeEventListener('pointermove', onMove);
			canvas.removeEventListener('pointerdown', onButtons);
			canvas.removeEventListener('pointerup', onButtons);
			canvas.removeEventListener('pointercancel', releaseButtons);
			canvas.removeEventListener('wheel', onWheel);
			canvas.removeEventListener('contextmenu', onContext);
		});
	}

	private detachDisplay(): void {
		for (const fn of this.cleanup.splice(0)) fn();
	}

	async stop(): Promise<void> {
		this.running = false;
		this.paused = false;
		if (this.rafId) {
			cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}

	async pause(): Promise<void> {
		if (!this.running || this.paused) return;
		this.paused = true;
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (this.destroyed || !this.handle) return;
		this.paused = false;
		this.running = true;
		this.lastTickMs = performance.now();
		this.fpsWindowStart = this.lastTickMs;
		this.fpsWindowTicks = 0;
		this.scheduleLoop();
		vibeBoxStore.setState(this.vmId, 'running');
	}

	setPaused(paused: boolean): void {
		if (paused) {
			void this.pause();
		} else {
			this.resume();
		}
	}

	reset(): void {
		this.buttons = 0;
		this.keyTracker.releaseAll();
		if (!this.wasm || !this.handle) return;
		try {
			this.wasm.vibe_native_win_destroy(this.handle);
			this.handle = this.wasm.vibe_native_win_create(nativeWinEditionIdForVm(this.config), this.width, this.height);
			this.startedAt = Date.now();
			this.lastTickMs = performance.now();
			this.fpsWindowStart = this.lastTickMs;
			this.fpsWindowTicks = 0;
			if (this.handle) this.paintFrame(true);
		} catch {
			this.handle = 0;
		}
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
		await this.launchNativeCommand('taskmgr.exe');
	}

	async sendCtrlAltBackspace(): Promise<void> {
		// No-op on native Windows desktop.
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.wasm || !this.handle) return;
		let dirty = false;
		let ext = false;
		for (const b of codes) {
			if (b === 0xe0) {
				ext = true;
				continue;
			}
			const pressed = (b & 0x80) === 0;
			const sc = (ext ? 0xe000 : 0) | (b & 0x7f);
			ext = false;
			if (this.wasm.vibe_native_win_key(this.handle, sc, pressed ? 1 : 0) !== 0) {
				dirty = true;
			}
		}
		if (dirty) this.paintFrame(false);
	}

	async sendText(text: string): Promise<void> {
		if (!text) return;
		for (const ch of text) {
			const entry = NATIVE_TEXT_KEYS.get(ch);
			if (!entry) continue;
			const make = domCodeToPs2Scancodes(entry.code, false);
			const brk = domCodeToPs2Scancodes(entry.code, true);
			if (make && brk) {
				await this.sendScancodes(entry.shift ? [0x2a, ...make, ...brk, 0xaa] : [...make, ...brk]);
			}
		}
	}

	async sendKeys(keys: string | number[]): Promise<void> {
		if (Array.isArray(keys)) {
			await this.sendScancodes(keys);
			return;
		}
		if (typeof keys === 'string') {
			await this.sendText(keys);
		}
	}

	async launchNativeCommand(cmd: string): Promise<number> {
		if (!this.wasm || !this.handle || !cmd) return -1;
		const encoded = new TextEncoder().encode(cmd);
		if (encoded.length === 0) return -1;
		const ptr = this.wasm.vibe_alloc(encoded.length);
		if (!ptr) return -1;
		try {
			new Uint8Array(this.wasm.memory.buffer, ptr, encoded.length).set(encoded);
			const pid = this.wasm.vibe_native_win_launch(this.handle, ptr, encoded.length);
			this.paintFrame(false);
			return pid;
		} catch {
			return -1;
		} finally {
			try {
				this.wasm.vibe_free(ptr, encoded.length);
			} catch {
				// Ignore free errors if WASM instance was torn down.
			}
		}
	}

	getInstructionCounter(): number {
		return 0;
	}

	setKeyboardEnabled(enabled: boolean): void {
		this.keyboardEnabled = enabled;
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
	}

	lockMouse(): void {
		// Native desktop uses direct absolute pointer coordinates.
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
	}

	setCableConnected(_connected: boolean): void {}

	async attachSecondaryDisk(_slot: VmStorageSlot | null): Promise<void> {}

	setFocused(focused: boolean): void {
		this.focused = focused;
	}

	setVisible(_visible: boolean): void {}

	setScale(_mode: 'fit' | 'fill' | 'fixed', _scale?: number): void {
		const canvas = this.canvas;
		if (!canvas) return;
		const rect = canvas.getBoundingClientRect();
		computePaintedVideoRect(rect, this.width, this.height, 'contain');
	}

	requestGuestResize(width: number, height: number): void {
		const w = Math.max(320, Math.min(2560, Math.round(width)));
		const h = Math.max(200, Math.min(2560, Math.round(height)));
		if (!this.wasm || !this.handle) {
			this.width = w;
			this.height = h;
			if (this.canvas) {
				this.canvas.width = w;
				this.canvas.height = h;
			}
			this.callbacks.onScreenSize?.(w, h, true);
			return;
		}
		if (this.wasm.vibe_native_win_resize(this.handle, w, h) === 0) {
			const actualW = this.wasm.vibe_native_win_width(this.handle) || w;
			const actualH = this.wasm.vibe_native_win_height(this.handle) || h;
			this.width = actualW;
			this.height = actualH;
			if (this.canvas) {
				this.canvas.width = actualW;
				this.canvas.height = actualH;
			}
			this.paintFrame(true, false);
			this.callbacks.onScreenSize?.(actualW, actualH, true);
		}
	}

	requestDisplayResize(width: number, height: number): void {
		this.requestGuestResize(width, height);
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return { width: this.width, height: this.height, isGraphical: true };
	}

	getInstance(): unknown {
		return this.handle ? { wasm: this.wasm, handle: this.handle } : null;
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
		if (!this.canvas || !this.handle) return this.lastPreview;
		this.lastPreview = this.canvas.toDataURL('image/png');
		return this.lastPreview;
	}

	captureScreenshot(): string | null {
		if (!this.canvas || !this.handle) return this.lastScreenshot;
		this.lastScreenshot = this.canvas.toDataURL('image/png');
		return this.lastScreenshot;
	}

	async saveState(): Promise<ArrayBuffer> {
		throw new Error('vibeDOS Native (100% Rust) runs statelessly from vibe-win without x86 VDS snapshots.');
	}

	async restoreState(_buf: ArrayBuffer): Promise<void> {
		throw new Error('vibeDOS Native (100% Rust) does not restore x86 VDS snapshots.');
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
			net: { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 },
			diskReads: 0,
			diskWrites: 0,
		};
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		this.running = false;
		this.paused = false;
		if (this.rafId) {
			cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
		this.detachDisplay();
		if (this.wasm && this.handle) {
			this.wasm.vibe_native_win_destroy(this.handle);
			this.handle = 0;
		}
		this.wasm = null;
		if (activeVmSessions.get(this.vmId) === this) activeVmSessions.delete(this.vmId);
		vibeBoxStore.setState(this.vmId, 'powered-off');
	}
}
