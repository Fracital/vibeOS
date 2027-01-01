// The VM session of native vibeBox: the same VmSession runtime.ts drives in the page, with the
// machine on a Rust guest thread in the vibebox process (vbui/vm.rs) instead of a Worker. The
// guest frame reaches the runtime window's .vibebox-canvas as a vibeNative Surface, so no pixel
// passes through JS; keys and pointer go out as host calls, status comes back as 'vm' messages.
//
// All three engines of the binary sit behind it: 'native' (100% Rust native Windows engine),
// 'rust' (vibe-dev on vibe-cpu with vibe-jit), and 'ts' (the TypeScript engine of src/dos in a
// V8 isolate of its own), and Machine > Engine switches a running guest between them.
import { activeVmSessions, type VmSession, type VmSessionCallbacks, type VmSessionStats } from '../../../../../src/dom/vibebox/session';
import { resolveEffectiveCpuCount, vibeBoxStore, type VmConfig, type VmStorageSlot } from '../../../../../src/dom/vibebox/model';
import {
	VmKeyboardTracker,
	isCtrlAltDelChord,
	isEditableOrMenuTarget,
	sendSpacedCtrlAltDel,
} from '../../../../../src/dom/vibebox/keyboardShortcuts';
import type { WindowsBootSplashKind } from '../../../../../src/dom/vibebox/osBootSplash';
import type {
	VibeDosBootProgress,
	VibeDosBootStage,
	VibeDosSplashReleaseReason,
} from '../../../../../src/dom/vibebox/vibeDosProtocol';
import { host, native, on } from './vn';

export type NativeEngine = 'native' | 'rust' | 'kvm' | 'ts';

export interface NativeConsumerInfo {
	name: string;
	kind: string;
	pidTid: string;
	cpuPct: number;
	memMb: number;
	load: number;
}

interface VmEvent {
	vmId: string;
	type: 'ready' | 'size' | 'stats' | 'error' | 'stopped' | 'progress' | 'disk' | 'net' | 'engine' | 'cursor' | 'cursorBitmap' | 'splashRelease';
	appId?: string;
	width?: number;
	height?: number;
	graphical?: boolean;
	mips?: number;
	fps?: number;
	instructions?: number;
	frames?: number;
	renderMs?: number;
	rssMb?: number;
	cpuPct?: number;
	consumers?: NativeConsumerInfo[];
	message?: string;
	label?: string;
	fraction?: number;
	stage?: VibeDosBootStage;
	moduleName?: string | null;
	reason?: VibeDosSplashReleaseReason;
	drive?: 'hd' | 'cd' | 'fd';
	kind?: 'read' | 'write';
	dir?: 'tx' | 'rx';
	engine?: NativeEngine;
	cursor?: string;
	era?: string;
	dataUrl?: string;
	hotX?: number;
	hotY?: number;
	diskReads?: number;
	diskWrites?: number;
}

const sessions = new Map<string, NativeVmSession>();
on('vm', (ev: VmEvent) => sessions.get(ev.vmId)?.onEvent(ev));

// what vbui/vm.rs needs to build the machine: the files under public/ the page would fetch
function slotSpec(slot: VmStorageSlot | undefined): { url: string; size?: number } | null {
	if (!slot || slot.source === 'none' || !slot.url) return null;
	return { url: slot.url, size: slot.size };
}

export class NativeVmSession implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;
	protected nativeEngine: NativeEngine;
	private callbacks: VmSessionCallbacks = {};
	private container: HTMLElement | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private cleanup: Array<() => void> = [];
	private running = false;
	private paused = false;
	private focused = true;
	private readonly keyTracker = new VmKeyboardTracker();
	private startedAt: number | null = null;
	private width = 720;
	private height = 400;
	private graphical = false;
	private keyboardEnabled = true;
	private mouseEnabled = true;
	private audioMuted = false;
	private cableConnected = true;
	private buttons = 0;
	private lastGuestX = 0;
	private lastGuestY = 0;
	private guestCursor = 'default';
	private instructions = 0;
	private frames = 0;
	private hostFps = 0;
	private mips = 0;
	private renderMs = 0;
	private rssMb = 0;
	private cpuPct = 0;
	private consumers: NativeConsumerInfo[] = [];
	private diskReads = 0;
	private diskWrites = 0;
	private lastScreenshot: string | null = null;
	private gpuListeners = new Set<() => void>();
	private profilerListener: ((data: { profileJson: string | null; debuggerJson: string | null; paused: boolean }) => void) | null = null;
	private profilerEnabled = true;
	private profilerRecording = true;
	private bootTelemetryEnabled = false;
	private bootProgressListener: ((progress: VibeDosBootProgress) => void) | null = null;
	private splashHoldKind: WindowsBootSplashKind | null = null;
	private splashReleaseListener: ((reason: VibeDosSplashReleaseReason) => void) | null = null;

	constructor(config: VmConfig, engine: NativeEngine) {
		this.vmId = config.id;
		this.config = config;
		this.nativeEngine = engine;
	}

	async start(screenContainer: HTMLElement, callbacks: VmSessionCallbacks = {}, options?: { cold?: boolean }): Promise<void> {
		this.callbacks = callbacks;
		this.container = screenContainer;
		sessions.set(this.vmId, this);
		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		this.attachDisplay(screenContainer);
		callbacks.onProgress?.(`Starting ${this.config.name} on ${this.engineLabel()}...`, 0.1);
		const r = host<{ ok: boolean; error?: string }>('vm.start', {
			vmId: this.vmId,
			name: this.config.name,
			presetKey: this.config.presetKey ?? null,
			osFamily: this.config.osFamily ?? null,
			state: options?.cold ? null : this.config.stateImageUrl ?? null,
			memoryMb: this.config.memoryMb,
			cpuCount: resolveEffectiveCpuCount(this.config),
			engine: this.nativeEngine,
			surface: this.surfaceName(),
			splashHold: this.splashHoldKind,
			hda: slotSpec(this.config.storage.hda),
			fda: slotSpec(this.config.storage.fda),
			cdrom: slotSpec(this.config.storage.cdrom),
		});
		if (!r?.ok) {
			const msg = r?.error ?? 'the vibebox host did not answer vm.start';
			callbacks.onError?.(msg);
			throw new Error(msg);
		}
		this.running = true;
		this.paused = false;
		this.startedAt = Date.now();
	}

	private engineLabel(): string {
		if (this.nativeEngine === 'kvm') return 'vibeDOS KVM';
		if (this.nativeEngine === 'native') return 'vibeDOS Native';
		if (this.nativeEngine === 'rust') return 'vibeDOS RS';
		return 'vibeDOS (TypeScript in V8)';
	}

	private surfaceName(): string {
		return `vm-${this.vmId}`;
	}

	private attachDisplay(container: HTMLElement): void {
		let canvas = container.querySelector<HTMLCanvasElement>('canvas.vibebox-canvas');
		if (!canvas) {
			canvas = document.createElement('canvas');
			canvas.className = 'vibebox-canvas';
			container.appendChild(canvas);
		}
		canvas.hidden = false;
		canvas.style.display = '';
		canvas.style.objectFit = 'contain';
		canvas.width = this.width;
		canvas.height = this.height;
		this.canvas = canvas;
		native?.bindSurface(canvas, this.surfaceName());
		this.applyGuestCursor(this.guestCursor);
		const hasRuntimeViewport =
			typeof container.closest === 'function' && Boolean(container.closest('.vibebox-viewport'));
		if (this.nativeEngine === 'native' && !hasRuntimeViewport && typeof ResizeObserver !== 'undefined') {
			let lastReqW = this.width;
			let lastReqH = this.height;
			let resizeTimer: ReturnType<typeof setTimeout> | null = null;
			const flushNativeSize = (): void => {
				resizeTimer = null;
				if (!this.running || this.paused) return;
				const w = Math.max(320, Math.floor(container.clientWidth) & ~1);
				const h = Math.max(240, Math.floor(container.clientHeight) & ~1);
				if (w >= 320 && h >= 240 && (w !== lastReqW || h !== lastReqH)) {
					lastReqW = w;
					lastReqH = h;
					this.requestGuestResize(w, h);
				}
			};
			const scheduleNativeSize = (): void => {
				if (resizeTimer) clearTimeout(resizeTimer);
				resizeTimer = setTimeout(flushNativeSize, 200);
			};
			const ro = new ResizeObserver(scheduleNativeSize);
			ro.observe(container);
			this.cleanup.push(() => {
				if (resizeTimer) clearTimeout(resizeTimer);
				ro.disconnect();
			});
			requestAnimationFrame(flushNativeSize);
		}
		const text = container.querySelector<HTMLElement>('.vibebox-text-screen');
		if (text) text.hidden = true;

		if (container.tabIndex < 0) container.tabIndex = 0;
		const hostKey = this.config.hostKey || 'ControlRight';
		const isKeyTargetActive = (ev: KeyboardEvent): boolean => {
			if (!this.keyboardEnabled || !this.running || this.paused) return false;
			const activeEl = document.activeElement;
			const inVm = this.focused || Boolean(activeEl && container.contains(activeEl));
			if (!inVm) return false;
			if (isEditableOrMenuTarget(ev.target) || isEditableOrMenuTarget(activeEl)) return false;
			return true;
		};
		const keydown = (ev: KeyboardEvent): void => {
			if (!isKeyTargetActive(ev)) return;
			if (isCtrlAltDelChord(ev)) {
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) void this.sendCtrlAltDel();
				return;
			}
			const res = this.keyTracker.handleKeyDown(ev, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0) host('vm.keys', { vmId: this.vmId, codes: res.codes });
		};
		const keyup = (ev: KeyboardEvent): void => {
			const active = isKeyTargetActive(ev);
			if (active && isCtrlAltDelChord(ev)) {
				ev.preventDefault();
				ev.stopPropagation();
				return;
			}
			const res = this.keyTracker.handleKeyUp(ev, active, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0 && this.running && !this.paused) {
				host('vm.keys', { vmId: this.vmId, codes: res.codes });
			}
		};
		const onBlur = (): void => {
			const codes = this.keyTracker.releaseAll();
			if (codes.length > 0 && this.running && !this.paused) {
				host('vm.keys', { vmId: this.vmId, codes });
			}
			if (this.buttons !== 0) {
				this.buttons = 0;
				if (this.running && !this.paused) {
					host('vm.mouse', { vmId: this.vmId, x: this.lastGuestX, y: this.lastGuestY, buttons: 0 });
				}
			}
		};
		const guestXY = (ev: MouseEvent): { x: number; y: number } | null => {
			if (!this.canvas || this.width <= 0 || this.height <= 0) return null;
			const rect = this.canvas.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0) return null;
			let imgLeft = rect.left;
			let imgTop = rect.top;
			let imgW = rect.width;
			let imgH = rect.height;
			const fit = this.canvas.style.objectFit || (typeof getComputedStyle === 'function' ? getComputedStyle(this.canvas).objectFit : '');
			if (fit !== 'fill') {
				const scale = Math.min(rect.width / this.width, rect.height / this.height);
				if (scale > 0) {
					imgW = this.width * scale;
					imgH = this.height * scale;
					imgLeft = rect.left + (rect.width - imgW) * 0.5;
					imgTop = rect.top + (rect.height - imgH) * 0.5;
				}
			}
			const x = Math.floor(((ev.clientX - imgLeft) * this.width) / imgW);
			const y = Math.floor(((ev.clientY - imgTop) * this.height) / imgH);
			return {
				x: Math.max(0, Math.min(this.width - 1, x)),
				y: Math.max(0, Math.min(this.height - 1, y)),
			};
		};
		const live = (): boolean => this.mouseEnabled && this.running && !this.paused;
		const bit = (b: number): number => (b === 0 ? 1 : b === 2 ? 2 : b === 1 ? 4 : 0);
		const sendMouse = (ev: MouseEvent): void => {
			const p = guestXY(ev);
			if (p) {
				this.lastGuestX = p.x;
				this.lastGuestY = p.y;
				host('vm.mouse', { vmId: this.vmId, x: p.x, y: p.y, buttons: this.buttons });
			}
		};
		const onMove = (ev: MouseEvent): void => {
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			if (live()) sendMouse(ev);
		};
		const onWindowMove = (ev: MouseEvent): void => {
			if (this.buttons === 0 || ev.target === this.canvas) return;
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			if (live()) sendMouse(ev);
		};
		const onDown = (ev: MouseEvent): void => {
			if (!live()) return;
			const base = typeof ev.buttons === 'number' ? ev.buttons & 7 : this.buttons;
			this.buttons = base | bit(ev.button);
			container.focus({ preventScroll: true });
			sendMouse(ev);
			ev.preventDefault();
		};
		const onUp = (ev: MouseEvent): void => {
			if (this.buttons === 0 && ev.target !== this.canvas) return;
			const base = typeof ev.buttons === 'number' ? ev.buttons & 7 : this.buttons;
			this.buttons = base & ~bit(ev.button);
			if (!live()) return;
			sendMouse(ev);
		};
		const onContainerDown = (ev: MouseEvent): void => {
			if (ev.target === this.canvas) return;
			const targetEl = ev.target as HTMLElement | null;
			if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('.vibebox-invm-window')) return;
			onDown(ev);
		};
		const onContainerMove = (ev: MouseEvent): void => {
			if (ev.target === this.canvas) return;
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			if (live()) sendMouse(ev);
		};
		const viewport = typeof container.closest === 'function' ? container.closest<HTMLElement>('.vibebox-viewport') : null;
		const onWheel = (ev: WheelEvent): void => {
			if (!live() || ev.defaultPrevented) return;
			const delta = Math.sign(ev.deltaY);
			if (!delta) return;
			host('vm.wheel', { vmId: this.vmId, delta, buttons: this.buttons });
			ev.preventDefault();
		};
		const onContext = (ev: Event): void => ev.preventDefault();
		window.addEventListener('keydown', keydown, true);
		window.addEventListener('keyup', keyup, true);
		window.addEventListener('blur', onBlur);
		canvas.addEventListener('mouseenter', onMove);
		canvas.addEventListener('mousemove', onMove);
		container.addEventListener('mousemove', onContainerMove);
		viewport?.addEventListener('mousemove', onContainerMove);
		window.addEventListener('mousemove', onWindowMove);
		canvas.addEventListener('mousedown', onDown);
		container.addEventListener('mousedown', onContainerDown);
		viewport?.addEventListener('mousedown', onContainerDown);
		window.addEventListener('mouseup', onUp);
		canvas.addEventListener('wheel', onWheel as EventListener);
		container.addEventListener('wheel', onWheel as EventListener);
		canvas.addEventListener('contextmenu', onContext);
		this.cleanup.push(() => {
			window.removeEventListener('keydown', keydown, true);
			window.removeEventListener('keyup', keyup, true);
			window.removeEventListener('blur', onBlur);
			canvas?.removeEventListener('mouseenter', onMove);
			canvas?.removeEventListener('mousemove', onMove);
			container.removeEventListener('mousemove', onContainerMove);
			viewport?.removeEventListener('mousemove', onContainerMove);
			window.removeEventListener('mousemove', onWindowMove);
			canvas?.removeEventListener('mousedown', onDown);
			container.removeEventListener('mousedown', onContainerDown);
			viewport?.removeEventListener('mousedown', onContainerDown);
			window.removeEventListener('mouseup', onUp);
			canvas?.removeEventListener('wheel', onWheel as EventListener);
			container.removeEventListener('wheel', onWheel as EventListener);
			canvas?.removeEventListener('contextmenu', onContext);
		});
	}

	private setCursorImportant(el: HTMLElement | null | undefined, value: string): void {
		if (!el?.style) return;
		if (typeof el.style.setProperty === 'function') {
			el.style.setProperty('cursor', value, 'important');
		} else {
			el.style.cursor = value;
		}
	}

	private clearCursorImportant(el: HTMLElement | null | undefined): void {
		if (!el?.style) return;
		if (typeof el.style.removeProperty === 'function') {
			el.style.removeProperty('cursor');
		} else {
			el.style.cursor = '';
		}
	}

	private cursorContainers(): HTMLElement[] {
		const out: HTMLElement[] = [];
		const add = (el: HTMLElement | null | undefined): void => {
			if (el && !out.includes(el)) out.push(el);
		};
		add(this.canvas);
		add(this.container);
		const anchor = this.container ?? this.canvas;
		if (anchor && typeof anchor.closest === 'function') {
			add(anchor.closest<HTMLElement>('.vibebox-screen'));
			add(anchor.closest<HTMLElement>('.vibebox-viewport'));
			add(anchor.closest<HTMLElement>('.vibebox-runtime-central'));
		}
		return out;
	}

	private applyGuestCursor(name: string | undefined): void {
		const raw = (name ?? '').trim();
		const css = !raw || raw === 'auto' || raw === 'none' ? 'default' : raw;
		this.guestCursor = css;
		if (this.container) {
			this.container.classList.remove('vibebox-guest-cursor-active', 'cursor-hidden');
		}
		for (const el of this.cursorContainers()) {
			this.setCursorImportant(el, css);
		}
	}

	onEvent(ev: VmEvent): void {
		const cb = this.callbacks;
		switch (ev.type) {
			case 'progress': {
				const label = ev.label ?? '';
				const fraction = ev.fraction ?? 0;
				cb.onProgress?.(label, fraction);
				if (this.bootTelemetryEnabled && this.bootProgressListener) {
					const pct = Math.max(0, Math.min(99, Math.round(fraction * 100)));
					this.bootProgressListener({
						stage: ev.stage ?? 'kernel',
						moduleName: ev.moduleName !== undefined ? ev.moduleName : label || null,
						percent: pct,
					});
				}
				break;
			}
			case 'splashRelease': {
				this.splashHoldKind = null;
				const reason: VibeDosSplashReleaseReason =
					ev.reason === 'error' || ev.reason === 'timeout' ? ev.reason : 'desktop';
				this.splashReleaseListener?.(reason);
				break;
			}
			case 'ready':
				cb.onProgress?.(`Running on ${this.engineLabel()}`, 1);
				cb.onReady?.();
				break;
			case 'size':
				this.width = ev.width ?? this.width;
				this.height = ev.height ?? this.height;
				this.graphical = ev.graphical ?? this.graphical;
				if (this.canvas) {
					this.canvas.width = this.width;
					this.canvas.height = this.height;
				}
				cb.onScreenSize?.(this.width, this.height, this.graphical);
				break;
			case 'stats':
				this.mips = ev.mips ?? 0;
				this.hostFps = ev.fps ?? 0;
				this.instructions = ev.instructions ?? this.instructions;
				this.frames = ev.frames ?? this.frames;
				this.renderMs = ev.renderMs ?? this.renderMs;
				this.rssMb = ev.rssMb ?? this.rssMb;
				this.cpuPct = ev.cpuPct ?? this.cpuPct;
				if (Array.isArray(ev.consumers)) this.consumers = ev.consumers;
				this.diskReads = ev.diskReads ?? this.diskReads;
				this.diskWrites = ev.diskWrites ?? this.diskWrites;
				for (const fn of this.gpuListeners) fn();
				break;
			case 'disk':
				if (ev.drive && ev.kind) cb.onDiskActivity?.(ev.drive, ev.kind);
				break;
			case 'net':
				if (ev.dir) cb.onNetActivity?.(ev.dir);
				break;
			case 'engine':
				if (ev.engine) this.nativeEngine = ev.engine;
				break;
			case 'cursor':
				this.applyGuestCursor(ev.cursor);
				break;
			case 'cursorBitmap':
				if (ev.dataUrl) {
					const hx = Math.max(0, Math.round(ev.hotX ?? 0));
					const hy = Math.max(0, Math.round(ev.hotY ?? 0));
					this.applyGuestCursor(`url(${ev.dataUrl}) ${hx} ${hy}, default`);
				}
				break;
			case 'error':
				cb.onError?.(ev.message ?? 'the machine stopped with an error');
				break;
			case 'stopped':
				this.running = false;
				cb.onStopped?.();
				break;
		}
	}

	// Machine > Engine: hands the running guest to the other engine (live state, no restart)
	switchEngine(engine: NativeEngine): void {
		host('vm.engine', { vmId: this.vmId, engine });
	}

	getActiveEngine(): NativeEngine {
		return this.nativeEngine;
	}

	async stop(): Promise<void> {
		host('vm.stop', { vmId: this.vmId });
		this.running = false;
		this.splashHoldKind = null;
		this.callbacks.onStopped?.();
	}

	async pause(): Promise<void> {
		this.paused = true;
		host('vm.pause', { vmId: this.vmId, paused: true });
	}

	resume(): void {
		this.paused = false;
		host('vm.pause', { vmId: this.vmId, paused: false });
	}

	reset(): void {
		host('vm.reset', { vmId: this.vmId });
	}

	restart(): void {
		host('vm.reset', { vmId: this.vmId });
	}

	acpiShutdown(): void {
		host('vm.acpi', { vmId: this.vmId });
	}

	focus(): void {
		this.focused = true;
		this.keyboardEnabled = true;
		this.container?.focus({ preventScroll: true });
	}

	async sendCtrlAltDel(): Promise<void> {
		const released = this.keyTracker.releaseAll();
		if (released.length > 0 && this.running && !this.paused) {
			host('vm.keys', { vmId: this.vmId, codes: released });
		}
		await sendSpacedCtrlAltDel((codes) => {
			if (!this.running || this.paused) return;
			host('vm.keys', { vmId: this.vmId, codes });
		});
		this.focus();
	}

	async sendCtrlAltBackspace(): Promise<void> {
		host('vm.keys', { vmId: this.vmId, codes: [0x1d, 0x38, 0x0e, 0x8e, 0xb8, 0x9d] });
	}

	async sendScancodes(codes: number[]): Promise<void> {
		host('vm.keys', { vmId: this.vmId, codes });
	}

	async sendText(text: string): Promise<void> {
		host('vm.type', { vmId: this.vmId, text });
	}

	getInstructionCounter(): number {
		return this.instructions;
	}

	getHostPid(): number | null {
		return null;
	}

	setKeyboardEnabled(enabled: boolean): void {
		this.keyboardEnabled = enabled;
		if (!enabled) {
			const codes = this.keyTracker.releaseAll();
			if (codes.length > 0 && this.running && !this.paused) {
				host('vm.keys', { vmId: this.vmId, codes });
			}
		}
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
	}

	setMouseIntegration(_enabled: boolean): void {}

	lockMouse(): void {
		this.canvas?.requestPointerLock?.();
	}

	unlockMouse(): void {
		if (document.pointerLockElement) document.exitPointerLock();
	}

	isPointerLocked(): boolean {
		return document.pointerLockElement != null && document.pointerLockElement === this.canvas;
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		host('vm.mute', { vmId: this.vmId, muted });
	}

	setCableConnected(connected: boolean): void {
		this.cableConnected = connected;
	}

	setFocused(focused: boolean): void {
		this.focused = focused;
		if (!focused) {
			const codes = this.keyTracker.releaseAll();
			if (codes.length > 0 && this.running && !this.paused) {
				host('vm.keys', { vmId: this.vmId, codes });
			}
		}
	}

	setVisible(_visible: boolean): void {}

	setScale(mode: 'fit' | 'fill' | 'fixed', scale = 1): void {
		if (!this.canvas) return;
		if (mode === 'fixed') {
			const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
			this.canvas.style.width = `${Math.max(1, Math.round(this.width * s))}px`;
			this.canvas.style.height = `${Math.max(1, Math.round(this.height * s))}px`;
			this.canvas.style.objectFit = 'contain';
		} else {
			this.canvas.style.width = '100%';
			this.canvas.style.height = '100%';
			this.canvas.style.objectFit = mode === 'fill' ? 'fill' : 'contain';
		}
	}

	requestGuestResize(width: number, height: number): void {
		host('vm.resize', { vmId: this.vmId, width, height });
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return { width: this.width, height: this.height, isGraphical: this.graphical };
	}

	getInstance(): unknown {
		return this.vmId ? { id: this.vmId, running: this.running } : null;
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
		return this.captureScreenshot();
	}

	captureScreenshot(): string | null {
		const r = host<{ png?: string }>('vm.screenshot', { vmId: this.vmId });
		if (r?.png) this.lastScreenshot = `data:image/png;base64,${r.png}`;
		return this.lastScreenshot;
	}

	setSeamlessMode(_enabled: boolean, _onPointerNorm?: (normX: number, normY: number) => void): void {}

	async saveState(): Promise<ArrayBuffer> {
		const r = host<{ path?: string; error?: string }>('vm.save', { vmId: this.vmId });
		if (!r?.path) throw new Error(r?.error ?? 'the machine could not be saved');
		const res = await fetch(`file://${r.path}`);
		return res.arrayBuffer();
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		const bytes = new Uint8Array(buf);
		let bin = '';
		for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		const r = host<{ ok: boolean; error?: string }>('vm.restore', { vmId: this.vmId, vds: btoa(bin) });
		if (!r?.ok) throw new Error(r?.error ?? 'the state could not be restored');
	}

	getStats(): VmSessionStats {
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: resolveEffectiveCpuCount(this.config),
			engine: this.engine,
			net: { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 },
			diskReads: this.diskReads,
			diskWrites: this.diskWrites,
		};
	}

	// Holds boot frames on the Rust guest thread while runtime.ts displays osBootSplash
	// (public/vibedos-boot/), and emits boot progress + splashRelease on first desktop/UI or BSOD.
	setBootTelemetryEnabled(enabled: boolean): void {
		this.bootTelemetryEnabled = Boolean(enabled);
	}
	setSplashHold(kind: WindowsBootSplashKind | null): void {
		if (this.splashHoldKind === kind) return;
		this.splashHoldKind = kind;
		if (this.running) {
			host('vm.splashHold', { vmId: this.vmId, kind });
		}
	}
	setBootProgressListener(fn: ((progress: VibeDosBootProgress) => void) | null): void {
		this.bootProgressListener = fn;
	}
	setSplashReleaseListener(fn: ((reason: VibeDosSplashReleaseReason) => void) | null): void {
		this.splashReleaseListener = fn;
	}
	getGpuInfo(): { uploadsPerSec: number } | null {
		return { uploadsPerSec: this.hostFps };
	}
	onGpuInfoChange(fn: () => void): () => void {
		this.gpuListeners.add(fn);
		return () => this.gpuListeners.delete(fn);
	}
	getGuestFrameCounter(): number {
		return this.frames;
	}
	getNetCounters(): null {
		return null;
	}
	getRenderStats(): {
		hostFps: number;
		mips: number;
		paintMs: number;
		tilesPerFrame: number;
		render: { mips: number; convertMs: number; tiles: number };
		rssMb: number;
		cpuPct: number;
		consumers: NativeConsumerInfo[];
	} {
		return {
			hostFps: this.hostFps,
			mips: this.mips,
			paintMs: this.renderMs,
			tilesPerFrame: 0,
			render: { mips: this.mips, convertMs: this.renderMs, tiles: 0 },
			rssMb: this.rssMb,
			cpuPct: this.cpuPct,
			consumers: this.consumers,
		};
	}
	getConsumers(): NativeConsumerInfo[] {
		return this.consumers;
	}
	getHostFps(): number {
		return this.hostFps;
	}
	getPaintedFrames(): number {
		return this.frames;
	}

	onProfilerData(
		listener: ((data: { profileJson: string | null; debuggerJson: string | null; paused: boolean }) => void) | null
	): void {
		this.profilerListener = listener;
	}

	requestProfilerPoll(includeDebugger = false, memAddr: number | null = null): void {
		if (!this.running || !this.profilerListener) return;
		const r = host<{ profileJson?: string | null; debuggerJson?: string | null; paused?: boolean }>('vm.profiler', {
			vmId: this.vmId,
			includeDebugger,
			memAddr,
		});
		if (!r) return;
		if (r.profileJson !== undefined || r.debuggerJson !== undefined) {
			this.profilerListener({
				profileJson: r.profileJson ?? null,
				debuggerJson: r.debuggerJson ?? null,
				paused: Boolean(r.paused ?? this.paused),
			});
		}
	}

	setProfilerEnabled(enabled: boolean): void {
		this.profilerEnabled = enabled;
		if (this.running) {
			host('vm.profiler', { vmId: this.vmId, enabled });
		}
	}

	setProfilerRecording(recording: boolean): void {
		this.profilerRecording = recording;
		if (this.running) {
			host('vm.profiler', { vmId: this.vmId, recording });
		}
	}

	resetProfiler(): void {
		if (this.running) {
			host('vm.profiler', { vmId: this.vmId, reset: true });
		}
	}

	scanProfilerModules(): void {
		if (this.running) {
			this.requestProfilerPoll(false, null);
		}
	}

	isProfilerPaused(): boolean {
		return this.paused;
	}

	setProfilerPaused(paused: boolean): void {
		this.paused = paused;
		if (this.running) {
			host('vm.pause', { vmId: this.vmId, paused });
		}
	}

	addProfilerBreakpoint(_addr: number): void {}
	removeProfilerBreakpoint(_addr: number): void {}
	clearProfilerBreakpoints(): void {}

	async destroy(): Promise<void> {
		host('vm.stop', { vmId: this.vmId });
		for (const el of this.cursorContainers()) {
			this.clearCursorImportant(el);
		}
		for (const fn of this.cleanup.splice(0)) fn();
		sessions.delete(this.vmId);
		if (activeVmSessions.get(this.vmId) === this) activeVmSessions.delete(this.vmId);
		this.running = false;
		this.splashHoldKind = null;
	}
}
