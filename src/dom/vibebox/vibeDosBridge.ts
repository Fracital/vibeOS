// vibeDOS 16-bit x86 real-mode emulator bridge for vibeBox.
// Runs VibeDosMachine directly in-process with a 60 FPS canvas blit loop, keyboard/mouse input, and live CPU telemetry.
import { VibeDosMachine } from '../../dos/vibeDos';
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

const CYCLES_PER_FRAME = 25_000;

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
		if (slot.useParts) {
			throw new Error(
				`vibeDOS requires a single disk image (.img). "${slot.label}" is a chunked v86 disk directory.`
			);
		}
		return await fetchBytesWithProgress(slot.url, slot.label || slot.url, true, signal, onProgress);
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
	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private imageData: ImageData | null = null;

	private fdaBytes: Uint8Array | null = null;
	private hdaBytes: Uint8Array | null = null;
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
	private onPointerMoveBound: ((e: PointerEvent) => void) | null = null;
	private onPointerDownBound: ((e: PointerEvent) => void) | null = null;
	private onPointerUpBound: ((e: PointerEvent) => void) | null = null;
	private onContextMenuBound: ((e: MouseEvent) => void) | null = null;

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
		return this.instructionCount;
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
		this.teardownCanvas();
		this.loadAbort?.abort();
		const abort = new AbortController();
		this.loadAbort = abort;

		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.registerProcess();
		this.callbacks.onProgress?.(`Loading ${this.config.name} (vibeDOS)...`, 0.05);

		try {
			const [fdaBytes, hdaBytes] = await Promise.all([
				loadDiskSlotBytes(this.config.storage.fda, abort.signal, (label, frac) => {
					if (sequence === this.generation && !this.destroyed) {
						this.callbacks.onProgress?.(label, frac * 0.85);
					}
				}),
				loadDiskSlotBytes(this.config.storage.hda, abort.signal, (label, frac) => {
					if (sequence === this.generation && !this.destroyed) {
						this.callbacks.onProgress?.(label, frac * 0.85);
					}
				}),
			]);

			if (this.destroyed || sequence !== this.generation || abort.signal.aborted) {
				return;
			}

			this.fdaBytes = fdaBytes;
			this.hdaBytes = hdaBytes;
			this.totalDiskBytes = (fdaBytes?.byteLength ?? 0) + (hdaBytes?.byteLength ?? 0);

			let bootDrive: number | null = null;
			for (const slotKind of this.config.bootOrder) {
				if (slotKind === 'fda' && fdaBytes) {
					bootDrive = 0x00;
					break;
				}
				if (slotKind === 'hda' && hdaBytes) {
					bootDrive = 0x80;
					break;
				}
			}
			if (bootDrive === null) {
				if (fdaBytes) bootDrive = 0x00;
				else if (hdaBytes) bootDrive = 0x80;
			}
			if (bootDrive === null) {
				throw new Error('vibeDOS requires a bootable floppy (fda) or hard disk (hda) image.');
			}
			this.bootDrive = bootDrive;

			this.mountCanvas(screenContainer);
			this.bootMachine();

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

	private bootMachine(): void {
		const machine = new VibeDosMachine();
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
			if (!this.running || this.paused || this.destroyed || !this.machine) return false;
			if (!this.keyboardEnabled) return false;
			const active = document.activeElement;
			if (!active) return this.focused;
			if (active === canvas || this.screenContainer?.contains(active)) return true;
			const tag = active.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
			return this.focused;
		};

		const onKeyDown = (event: KeyboardEvent): void => {
			if (!isInputActive() || !this.machine) return;
			// Let QEMU / desktop Ctrl+Alt+* shortcuts pass through.
			if (event.ctrlKey && event.altKey) return;
			const scancode = DOM_CODE_TO_SCANCODE[event.code];
			if (scancode === undefined) return;
			event.preventDefault();
			this.machine.injectHardwareScancode(scancode);
		};

		const onKeyUp = (event: KeyboardEvent): void => {
			if (!isInputActive() || !this.machine) return;
			if (event.ctrlKey && event.altKey) return;
			const scancode = DOM_CODE_TO_SCANCODE[event.code];
			if (scancode === undefined) return;
			event.preventDefault();
			this.machine.injectHardwareScancode(scancode | 0x80);
		};

		const forwardMouse = (event: PointerEvent): void => {
			if (!this.running || this.paused || this.destroyed || !this.machine || !this.mouseEnabled) return;
			const rect = canvas.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return;
			const nx = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
			const ny = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
			const gx = Math.round(nx * Math.max(1, this.nativeWidth - 1));
			const gy = Math.round(ny * Math.max(1, this.nativeHeight - 1));
			const buttons = event.buttons & 0x07;
			this.machine.injectMouse(gx, gy, buttons);
		};

		const onPointerDown = (event: PointerEvent): void => {
			canvas.focus({ preventScroll: true });
			forwardMouse(event);
		};

		const onContextMenu = (event: MouseEvent): void => {
			event.preventDefault();
		};

		this.onKeyDownBound = onKeyDown;
		this.onKeyUpBound = onKeyUp;
		this.onPointerMoveBound = forwardMouse;
		this.onPointerDownBound = onPointerDown;
		this.onPointerUpBound = forwardMouse;
		this.onContextMenuBound = onContextMenu;

		window.addEventListener('keydown', onKeyDown);
		window.addEventListener('keyup', onKeyUp);
		canvas.addEventListener('pointermove', forwardMouse);
		canvas.addEventListener('pointerdown', onPointerDown);
		canvas.addEventListener('pointerup', forwardMouse);
		canvas.addEventListener('contextmenu', onContextMenu);
	}

	private detachInputListeners(canvas: HTMLCanvasElement): void {
		if (this.onKeyDownBound) {
			window.removeEventListener('keydown', this.onKeyDownBound);
			this.onKeyDownBound = null;
		}
		if (this.onKeyUpBound) {
			window.removeEventListener('keyup', this.onKeyUpBound);
			this.onKeyUpBound = null;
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
		if (this.onContextMenuBound) {
			canvas.removeEventListener('contextmenu', this.onContextMenuBound);
			this.onContextMenuBound = null;
		}
	}

	private blitVideoFrame(): void {
		if (!this.machine || !this.canvas || !this.ctx) return;
		const frame = this.machine.getVideoFrame();
		if (frame.width <= 0 || frame.height <= 0) return;

		if (
			frame.width !== this.nativeWidth ||
			frame.height !== this.nativeHeight ||
			!this.imageData ||
			this.imageData.width !== frame.width ||
			this.imageData.height !== frame.height
		) {
			this.nativeWidth = frame.width;
			this.nativeHeight = frame.height;
			this.canvas.width = frame.width;
			this.canvas.height = frame.height;
			this.imageData = this.ctx.createImageData(frame.width, frame.height);
			this.callbacks.onScreenSize?.(frame.width, frame.height, true);
		}

		this.imageData.data.set(frame.rgba);
		this.ctx.putImageData(this.imageData, 0, 0);
	}

	private startLoop(sequence: number): void {
		this.stopLoop();
		const tick = (): void => {
			if (this.destroyed || sequence !== this.generation) return;
			if (this.running && !this.paused && this.machine) {
				const t0 = performance.now();
				const res = this.machine.stepFrame(CYCLES_PER_FRAME);
				this.instructionCount += res.executed;
				const tStep = performance.now();
				if (this.visible) {
					this.blitVideoFrame();
				}
				const tEnd = performance.now();

				const userUs = Math.max(0, Math.round((tStep - t0) * 1000));
				const sysUs = Math.max(0, Math.round((tEnd - tStep) * 1000));
				this.cpuUserMicros += userUs;
				this.cpuSystemMicros += sysUs;

				if (res.terminated) {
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
		await this.pause();
	}

	async pause(): Promise<void> {
		if (!this.machine || this.paused) return;
		this.paused = true;
		this.running = false;
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (!this.machine || this.destroyed) return;
		this.paused = false;
		this.running = true;
		vibeBoxStore.setState(this.vmId, 'running');
	}

	reset(): void {
		if (this.destroyed) return;
		try {
			this.bootMachine();
			this.paused = false;
			this.running = true;
			vibeBoxStore.setState(this.vmId, 'running');
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.callbacks.onError?.(msg);
		}
	}

	restart(): void {
		this.reset();
	}

	acpiShutdown(): void {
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
		if (!this.machine) return;
		this.reset();
	}

	async sendCtrlAltBackspace(): Promise<void> {
		await this.sendScancodes([0x1d, 0x38, 0x0e, 0x8e, 0xb8, 0x9d]);
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.machine || codes.length === 0) return;
		for (const code of codes) {
			if (code === 0xe0 || code === 0xe1) continue;
			this.machine.injectHardwareScancode(code & 0xff);
		}
	}

	async sendText(text: string): Promise<void> {
		if (!this.machine || !text) return;
		for (const ch of text) {
			const ascii = ch === '\n' ? 0x0d : ch.charCodeAt(0) & 0xff;
			const scancode = CHAR_TO_SCANCODE[ch.toLowerCase()] ?? 0;
			this.machine.injectKey(scancode, ascii);
		}
	}

	setKeyboardEnabled(enabled: boolean): void {
		this.keyboardEnabled = enabled;
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
	}

	lockMouse(): void {
		// vibeDOS uses absolute INT 33h pointer coordinates directly over the canvas.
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
			threadCount: 1,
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
