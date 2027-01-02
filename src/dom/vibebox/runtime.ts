// vibeBox VM Runtime Window: VirtualBox-style menubar with Host+ shortcuts, pure-black VGA BIOS splash + F12 Boot Menu,
// ResizeObserver-driven View modes (Scaled / Auto-fit / Adjust Window Size / Full-screen mini-toolbar), and live 16px PNG LED status bar.
import './vibebox.css';
import '../windowContextMenu.css';
import '../gtkMenubar.css';
import type { DesktopAPI, DesktopWindow } from '../types';
import { assetUrl } from '../types';
import { isWindowInteractivelyMovingOrResizing } from '../xfwmBehavior';
import { mapClientToGuestCoords } from '../../dos/mouseSync';
import { QMainWindow, QStatusBar } from '../../vqt/widgets';
import {
	staticVibeDosPreviewUrl,
	VIBEDOS_NET_TOOLS_SLOT,
	defaultEnable3d,
	defaultGraphicsController,
	is3dCapableController,
	isVibeNativeHost,
	vibeBoxStore,
	vibeDosEngineOf,
	vboxIcon,
	vmBuiltInStateUrlForEngine,
} from './model';
import type { VmConfig, VmState } from './model';
import { BrowserMicCapture } from './micCapture';
import { getRelayUrl } from '../relayEndpoints';
import { VibeDosSession } from './vibeDosBridge';
import { VibeRustSession, rustEngineFallbackReason } from './vibeRustEngine';
import { vmDeviceIconUrl } from '../vmOsIcons';
import { VibeNativeWinSession } from './vibeNativeWinSession';
import { V86Session, createV64Session } from './v86Session';
import { createPerfOverlay, isPerfOverlayEnabled, setPerfOverlayEnabled } from './perfOverlay';
import { createDevToolsProfiler } from './devtoolsProfiler';
import { createInVmAppHost } from './inVmAppHost';
import { listLiveWin32Processes } from '../win32ProcessRegistry';
import { activeVmSessions, type VmSession, type VmSessionCallbacks } from './session';
import type { GuestHwndSyncEvent } from './vibeRustProtocol';
import { notifyVmDiskWrite, registerRunningVmDisk, unregisterRunningVmDisk } from '../vmDiskMount';
import {
	createVBoxMenubar,
	type VBoxMenuRow,
	type VBoxMenuSpec,
	type VBoxMenubar,
} from './menubar';
import {
	classifyBootFrame,
	createWindowsBootSplash,
	detectWindowsBootSplashKind,
	type WindowsBootSplashController,
} from './osBootSplash';

export type SwitchableNativeEngine = 'native' | 'rust' | 'kvm' | 'ts' | 'v86' | 'v86_64' | 'v64';

interface EngineSwitchableSession {
	switchEngine(engine: SwitchableNativeEngine): void;
	getActiveEngine(): SwitchableNativeEngine;
}

function asEngineSwitchable(s: VmSession): EngineSwitchableSession | null {
	const candidate = s as Partial<EngineSwitchableSession>;
	return typeof candidate.switchEngine === 'function' && typeof candidate.getActiveEngine === 'function'
		? (candidate as EngineSwitchableSession)
		: null;
}

function activeNativeEngineLabel(s: VmSession): string | null {
	if (s instanceof V86Session) {
		const active = s.getActiveEngine();
		return active === 'v86_64' ? 'v86_64 (x86-64)' : active === 'v64' ? 'v64 (x86-64)' : 'v86';
	}
	if (s instanceof VibeNativeWinSession) return 'vibeDOS Native';
	const eng = asEngineSwitchable(s)?.getActiveEngine();
	if (eng === 'v86') return 'v86';
	if (eng === 'v86_64') return 'v86_64 (x86-64)';
	if (eng === 'v64') return 'v64 (x86-64)';
	if (eng === 'native') return 'vibeDOS Native';
	if (eng === 'kvm') return 'vibeDOS KVM';
	if (eng === 'rust') return 'vibeDOS RS';
	if (eng === 'ts') return 'vibeDOS TS';
	return null;
}

const BROWSER_WASM_JIT_WINDOWS_FAMILIES: ReadonlySet<VmConfig['osFamily']> = new Set([
	'win31',
	'win95',
	'win98',
	'win2k',
	'win7',
	'win81',
	'win10',
	'win11',
]);

// Lightweight 16-bit real-mode Windows 1.x/2.x/3.0 presets stay on vibe-core.wasm by default.
const REAL_MODE_WINDOWS_PRESETS = new Set([
	'vibedos-win101',
	'vibedos-win203',
	'vibedos-win30',
]);

const ALWAYS_NATIVE_WIN_PRESETS = new Set([
	'vibedos-dos330',
	'vibedos-dos60',
]);

// Presets with empty `storage: {}` boot through VibeNativeWinSession/WASM directly
// rather than hanging inside VibeRustSession or VibeDosSession with no boot disk.
export function isAlwaysNativeWinPreset(vm: Pick<VmConfig, 'presetKey'>): boolean {
	return Boolean(vm.presetKey && ALWAYS_NATIVE_WIN_PRESETS.has(vm.presetKey));
}

// In browser wasm32, vibe-core-mt.wasm with VibeWasmJitHost hits a BSOD on Windows XP
// (IRQL_NOT_LESS_OR_EQUAL 0x0000000A), whereas VibeDosSession runs DosWasmJit / X64WasmJit
// and vibe-hot.wasm cleanly. Default browser Windows VMs (Win3.1 through Win11, including
// Windows XP) to VibeDosSession while keeping real-mode Windows 1.x/2.x/3.0, non-Windows
// presets, and explicit `vibeDosEngine: 'rust'` requests on VibeRustSession.
export function shouldPreferBrowserWasmJit(vm: Pick<VmConfig, 'osFamily' | 'presetKey'>): boolean {
	if (isAlwaysNativeWinPreset(vm)) return false;
	if (isVibeNativeHost()) return false;
	try {
		if (localStorage.getItem('vibebox.rustEngine.force') === '1') return false;
	} catch {
		// storage blocked: default policy applies
	}
	if (!BROWSER_WASM_JIT_WINDOWS_FAMILIES.has(vm.osFamily)) return false;
	if (vm.presetKey && REAL_MODE_WINDOWS_PRESETS.has(vm.presetKey)) return false;
	// Route Windows CE, NT 3.1, and TinyVista snapshots onto VibeRustSession (vibe-core-mt.wasm).
	// NT 3.1 on VibeDosSession spawns Minesweeper as a stuck console window with a busy cursor.
	// TinyVista (283 MB -> 600 MB VDS1) hangs on the boot splash in VibeDosSession.
	if (vm.presetKey && /wince/i.test(vm.presetKey)) return false;
	if (vm.presetKey === 'vibedos-winnt31') return false;
	if (vm.presetKey === 'vibedos-tinyvista') return false;
	return true;
}

// Ignore VGA text-mode / uninitialized default display dimensions (720x400 or non-graphical)
// when reporting a completed guest display resize to the runtime status bar.
export function shouldReportGuestDisplayResize(
	native: { width: number; height: number; isGraphical: boolean },
	pending: { prevW: number; prevH: number }
): boolean {
	if (!native.isGraphical) return false;
	if (native.width === 720 && native.height === 400) return false;
	return native.width !== pending.prevW || native.height !== pending.prevH;
}

const NATIVE_WASM_OS_DEFAULT_PRESETS = new Set(['vibedos-winxp', 'vibedos-winxp-x64']);

export function shouldPreferNativeWasmOs(vm: Pick<VmConfig, 'osFamily' | 'presetKey'>): boolean {
	if (isVibeNativeHost()) return false;
	if (!vm.presetKey || !NATIVE_WASM_OS_DEFAULT_PRESETS.has(vm.presetKey)) return false;
	try {
		return localStorage.getItem('vibebox.nativeWasmOs.force') === '1';
	} catch {
		return false;
	}
}

// Windows XP boots real Windows XP (VibeDosSession / DosWasmJit + vibe-hot.wasm)
// by default in the browser. VibeNativeWinSession is only used when explicitly selected or
// when localStorage['vibebox.nativeWasmOs.force'] === '1'.
class WinCe100Session implements VmSession {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;
	private handle: {
		stop: () => void;
		focus: () => void;
		setCableConnected: (connected: boolean) => void;
		getNetStats: () => {
			txBytes: number;
			rxBytes: number;
			txPackets: number;
			rxPackets: number;
			connected: boolean;
			backend: 'wisp';
			relayUrl: string;
			lastError: string | null;
		};
		getPerfStats?: () => {
			paintedFrames: number;
			hostFps?: number;
			instructions: number;
			memoryMb: number;
			processes: Array<{
				pid: number;
				imageName: string;
				windowTitle: string;
				workingSetBytes: number;
				cpuMs: number;
				state: 'RUN' | 'IDLE';
			}>;
		};
	} | null = null;
	private container: HTMLElement | null = null;
	private callbacks: VmSessionCallbacks = {};
	private running = false;
	private paused = false;
	private startedAt: number | null = null;
	private lastPerfSampleAt = 0;
	private lastPerfSampleFrames = 0;
	private lastHostFps = 0;
	private audioMuted = false;
	private cableConnected = true;
	private netStats = {
		txBytes: 0,
		rxBytes: 0,
		txPackets: 0,
		rxPackets: 0,
		lastError: null as string | null,
	};
	private nativeW = 480;
	private nativeH = 240;

	constructor(config: VmConfig) {
		this.vmId = config.id;
		this.config = config;
	}

	async start(screenContainer: HTMLElement, callbacks: VmSessionCallbacks = {}): Promise<void> {
		this.stopSync();
		this.container = screenContainer;
		this.callbacks = callbacks;
		this.running = true;
		this.paused = false;
		this.startedAt = Date.now();
		vibeBoxStore.setState(this.vmId, 'running');
		callbacks.onProgress?.('Starting Windows CE 1.0...', 0.2);
		try {
			const { mountWinCe100InViewport } = await import('../win32Runner');
			if (!this.running || this.container !== screenContainer) return;
			this.handle = mountWinCe100InViewport(screenContainer, {
				initialCableConnected: this.cableConnected,
				getRelayUrl: () => getRelayUrl(),
				onNetActivity: (dir) => {
					this.callbacks.onNetActivity?.(dir);
				},
				onNetStats: (stats) => {
					this.netStats = {
						txBytes: stats.txBytes,
						rxBytes: stats.rxBytes,
						txPackets: stats.txPackets,
						rxPackets: stats.rxPackets,
						lastError: stats.lastError,
					};
				},
				onStatus: (msg) => {
					if (msg === 'Running') {
						vibeBoxStore.setState(this.vmId, 'running');
						this.callbacks.onProgress?.(msg, 1);
					} else if (msg === 'Stopped') {
						this.running = false;
						vibeBoxStore.setState(this.vmId, 'powered-off');
						this.callbacks.onStopped?.();
					} else {
						this.callbacks.onProgress?.(msg, 0.8);
					}
				},
				onError: (err) => {
					this.callbacks.onError?.(err);
				},
				onSize: (w, h) => {
					this.nativeW = Math.max(1, Math.round(w));
					this.nativeH = Math.max(1, Math.round(h));
					this.callbacks.onScreenSize?.(this.nativeW, this.nativeH, true);
				},
			});
			this.callbacks.onScreenSize?.(this.nativeW, this.nativeH, true);
			this.callbacks.onReady?.();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.running = false;
			vibeBoxStore.setState(this.vmId, 'powered-off');
			this.callbacks.onError?.(msg);
		}
	}

	private stopSync(): void {
		if (this.handle) {
			try {
				this.handle.stop();
			} catch {
				// Ignore teardown errors from an already-stopped WinCE 1.0 stage.
			}
			this.handle = null;
		}
		this.running = false;
		this.paused = false;
		this.startedAt = null;
		this.lastPerfSampleAt = 0;
		this.lastPerfSampleFrames = 0;
		this.lastHostFps = 0;
	}

	async stop(): Promise<void> {
		const wasRunning = this.running;
		this.stopSync();
		if (wasRunning) {
			this.callbacks.onStopped?.();
		}
	}

	async pause(): Promise<void> {
		this.paused = true;
	}

	resume(): void {
		this.paused = false;
	}

	reset(): void {
		if (this.container) {
			void this.start(this.container, this.callbacks);
		}
	}

	restart(): void {
		this.reset();
	}

	acpiShutdown(): void {
		void this.stop();
	}

	focus(): void {
		this.handle?.focus();
	}

	async sendCtrlAltDel(): Promise<void> {}
	async sendCtrlAltBackspace(): Promise<void> {}
	async sendScancodes(_codes: number[]): Promise<void> {}
	async sendText(_text: string): Promise<void> {}
	setKeyboardEnabled(_enabled: boolean): void {}
	setMouseEnabled(_enabled: boolean): void {}
	lockMouse(): void {}
	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
	}
	setCableConnected(connected: boolean): void {
		this.cableConnected = connected;
		this.handle?.setCableConnected(connected);
	}
	setFocused(focused: boolean): void {
		if (focused) this.handle?.focus();
	}
	setVisible(_visible: boolean): void {}
	setScale(_mode: 'fit' | 'fill' | 'fixed', _scale?: number): void {}
	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return { width: this.nativeW, height: this.nativeH, isGraphical: true };
	}
	getInstance(): unknown {
		return this.handle;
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
		return null;
	}
	captureScreenshot(): string | null {
		return null;
	}
	async saveState(): Promise<ArrayBuffer> {
		throw new Error('Windows CE 1.0 viewport session does not support state snapshots.');
	}
	async restoreState(_buf: ArrayBuffer): Promise<void> {
		throw new Error('Windows CE 1.0 viewport session does not support state snapshots.');
	}
	getPerfStats() {
		const raw = this.handle?.getPerfStats?.();
		const paintedFrames = raw?.paintedFrames ?? 0;
		const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
		if (typeof raw?.hostFps === 'number' && Number.isFinite(raw.hostFps)) {
			this.lastHostFps = Math.max(0, raw.hostFps);
			this.lastPerfSampleAt = now;
			this.lastPerfSampleFrames = paintedFrames;
		} else if (this.lastPerfSampleAt === 0) {
			this.lastPerfSampleAt = now;
			this.lastPerfSampleFrames = paintedFrames;
		} else {
			const dtMs = now - this.lastPerfSampleAt;
			if (dtMs >= 200) {
				const df = Math.max(0, paintedFrames - this.lastPerfSampleFrames);
				this.lastHostFps = (df * 1000) / dtMs;
				this.lastPerfSampleAt = now;
				this.lastPerfSampleFrames = paintedFrames;
			}
		}
		return {
			paintedFrames,
			hostFps: this.paused ? 0 : this.lastHostFps,
			instructions: raw?.instructions ?? 0,
			memoryMb: raw?.memoryMb ?? this.config.memoryMb,
			processes: raw?.processes ?? [],
		};
	}
	getStats() {
		const live = this.handle?.getNetStats();
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Math.max(0, Date.now() - this.startedAt) : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: 1,
			engine: this.engine,
			net: {
				txBytes: live?.txBytes ?? this.netStats.txBytes,
				rxBytes: live?.rxBytes ?? this.netStats.rxBytes,
				txPackets: live?.txPackets ?? this.netStats.txPackets,
				rxPackets: live?.rxPackets ?? this.netStats.rxPackets,
				connected: this.cableConnected,
				backend: 'wisp' as const,
				relayUrl: live?.relayUrl || getRelayUrl(),
				lastError: live ? live.lastError : this.netStats.lastError,
			},
			diskReads: 0,
			diskWrites: 0,
		};
	}
	async destroy(): Promise<void> {
		await this.stop();
	}
}

export function createVmSession(
	vm: VmConfig,
	cold = false,
	requestedEngine?: SwitchableNativeEngine
): VmSession {
	if (vm.presetKey === 'vibedos-wince100' || vm.id === 'vibedos-wince100') {
		return new WinCe100Session(vm);
	}
	if (isAlwaysNativeWinPreset(vm)) {
		return new VibeNativeWinSession(vm);
	}
	const configuredEngine =
		requestedEngine ??
		(vm.vibeDosEngine === 'v86' ||
		vm.vibeDosEngine === 'v86_64' ||
		vm.vibeDosEngine === 'v64' ||
		vm.vibeDosEngine === 'rust'
			? vm.vibeDosEngine
			: undefined);
	if (configuredEngine === 'v64') {
		return createV64Session(vm, { createFallback: () => new VibeDosSession(vm) });
	}
	if (configuredEngine === 'v86' || configuredEngine === 'v86_64') {
		return new V86Session(vm);
	}
	if (configuredEngine === 'rust') {
		return new VibeRustSession(vm);
	}
	if (configuredEngine === 'ts') {
		return new VibeDosSession(vm);
	}
	if (configuredEngine === 'native') {
		return new VibeNativeWinSession(vm);
	}
	if (shouldPreferNativeWasmOs(vm)) {
		return new VibeNativeWinSession(vm);
	}
	if (shouldPreferBrowserWasmJit(vm)) {
		return new VibeDosSession(vm);
	}
	const reason = rustEngineFallbackReason(vm, { cold });
	if (!reason) return new VibeRustSession(vm);
	console.info(`vibeDOS: ${vm.name} (${vm.presetKey ?? vm.id}) cannot resume on vibe-core (${reason})`);
	return new VibeDosSession(vm);
}
import {
	VBOX_WINDOW_ICON,
	ChildDialogTracker,
	bindDialogEscape,
	isWarningSuppressed,
	openAboutWindowDialog,
	openManagerConfirmDialog,
	resetAllWarnings,
	type VibeBoxWarningKey,
} from './dialogs';
import {
	SeamlessBootGuard,
	SeamlessCompositor,
	alignGuestDisplaySize,
	computeSeamlessDisplayGeometry,
	filterSeamlessGuestWindows,
	getSeamlessTaskbarHeightPx,
	isSeamlessConfirmSkipped,
	setSeamlessConfirmSkipped,
	type GuestWindowInfo,
	type SeamlessWindowRect,
} from './seamlessMode';
import {
	GuestResizeLoopGuard,
	computeAlignedLaunchBounds,
	computeAspectLockedWindowBounds,
	computeClampedWindowBounds,
	computeGuestAutoResizeTarget,
	computeGuestResizeHintDelay,
	computeGuestCanvasFit,
	getCrtDisplaySize,
	getDefaultPresetDisplaySize,
	guestSupportsDynamicResize,
	resolveDockAwareWorkarea,
	resolveGuestCanvasScaleMode,
	shouldAutoSnapFixedGuestWindow,
	shouldSyncOuterWindowOnGuestResize,
} from './windowSizing';

export interface VmRuntimeCallbacks {
	openSettings?: (vmId: string, category?: string, parent?: DesktopWindow) => void;
	cold?: boolean;
	headless?: boolean;
	restoreSnapshotBytes?: ArrayBuffer;
}

interface RuntimeEntry {
	vmId: string;
	win: DesktopWindow;
	session: VmSession;
	focusDisplay: () => void;
	saveStateAndClose: () => Promise<boolean>;
	acpiShutdown: (closeAfter?: boolean) => void;
	powerOffAndClose: () => void;
}

const runtimeWindows = new Map<string, RuntimeEntry>();

export function getRunningRuntimeWindow(vmId: string): DesktopWindow | undefined {
	const entry = runtimeWindows.get(vmId);
	if (!entry) return undefined;
	if (!entry.win.element?.isConnected) {
		runtimeWindows.delete(vmId);
		if (vibeBoxStore.getState(vmId) === 'running') {
			vibeBoxStore.setState(vmId, vibeBoxStore.getSuspendedState(vmId) ? 'saved' : 'powered-off');
		}
		return undefined;
	}
	return entry.win;
}

export function focusVmRuntime(vmId: string): boolean {
	const entry = runtimeWindows.get(vmId);
	if (!entry) return false;
	if (!entry.win.element?.isConnected) {
		runtimeWindows.delete(vmId);
		if (vibeBoxStore.getState(vmId) === 'running') {
			vibeBoxStore.setState(vmId, vibeBoxStore.getSuspendedState(vmId) ? 'saved' : 'powered-off');
		}
		return false;
	}
	if (entry.win.element.hidden) {
		entry.win.element.hidden = false;
	}
	if (entry.win.element.style.display === 'none') {
		entry.win.element.style.display = '';
	}
	entry.win.focus();
	entry.focusDisplay();
	// Re-assert focus on the next frame so a dblclick/click event on the Manager
	// window cannot bubble or trigger focusin and pull Manager back on top.
	if (typeof requestAnimationFrame === 'function') {
		requestAnimationFrame(() => {
			if (runtimeWindows.get(vmId) === entry && entry.win.element?.isConnected) {
				entry.win.focus();
				entry.focusDisplay();
			}
		});
	}
	return true;
}

function isVibeBoxManagerVisible(): boolean {
	const managerEl = document.querySelector<HTMLElement>('.vibebox-manager');
	if (!managerEl || managerEl.hidden || !managerEl.isConnected) return false;
	return managerEl.style.display !== 'none' && managerEl.offsetParent !== null;
}

export async function saveVmStateAndClose(vmId: string): Promise<boolean> {
	const entry = runtimeWindows.get(vmId);
	if (entry) {
		return entry.saveStateAndClose();
	}
	const session = activeVmSessions.get(vmId);
	if (!session) return false;
	const stateBytes = await session.saveState();
	const previewDataUrl = session.capturePreview() ?? undefined;
	const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	vibeBoxStore.setSuspendedState(vmId, stateBytes, previewDataUrl);
	vibeBoxStore.addSnapshot(vmId, {
		id: `snap-${Date.now().toString(36)}`,
		name: `Saved State (${stamp})`,
		description: 'Machine state saved on close.',
		createdAt: Date.now(),
		engine: vibeDosEngineOf(session.config),
		stateBytes,
		previewDataUrl,
		savedState: true,
	});
	await session.destroy();
	unregisterRunningVmDisk(vmId);
	vibeBoxStore.setState(vmId, 'saved');
	return true;
}

export function sendVmAcpiShutdown(vmId: string, closeAfter = false): boolean {
	const entry = runtimeWindows.get(vmId);
	if (entry) {
		entry.acpiShutdown(closeAfter);
		return true;
	}
	const session = activeVmSessions.get(vmId);
	if (!session) return false;
	try {
		session.acpiShutdown();
	} catch {
		// guest may not support ACPI power button
	}
	return true;
}

export function powerOffVmRuntime(vmId: string): boolean {
	const entry = runtimeWindows.get(vmId);
	if (entry) {
		entry.powerOffAndClose();
		return true;
	}
	const session = activeVmSessions.get(vmId);
	if (!session) return false;
	void session.destroy().finally(() => {
		if (!runtimeWindows.has(vmId) && !activeVmSessions.has(vmId)) {
			unregisterRunningVmDisk(vmId);
			vibeBoxStore.setState(vmId, 'powered-off');
		}
	});
	return true;
}

function stateTitleTag(state: VmState): string {
	switch (state) {
		case 'running':
			return 'Running';
		case 'paused':
			return 'Paused';
		case 'saved':
			return 'Saved';
		case 'aborted':
			return 'Aborted';
		default:
			return 'Powered Off';
	}
}

function attachmentLabel(attachment: string): string {
	switch (attachment) {
		case 'wisp-nat':
			return 'Wisp NAT';
		case 'wisp-nat-network':
			return 'Wisp NAT Network';
		case 'internal':
			return 'Internal Network';
		default:
			return 'Not attached';
	}
}

function hostKeyLabel(hostKey: 'ControlRight' | 'AltRight' | undefined): string {
	return hostKey === 'AltRight' ? 'Right Alt' : 'Right Ctrl';
}

function formatUptime(ms: number): string {
	const totalSec = Math.max(0, Math.floor(ms / 1000));
	const hrs = Math.floor(totalSec / 3600);
	const mins = Math.floor((totalSec % 3600) / 60);
	const secs = totalSec % 60;
	return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// VirtualBox 16px PNG status bar icon helper with automatic SVG fallback.
const VBOX_ICON_URL = (filename: string): string => assetUrl(`/vibebox-icons/${filename}`);

interface LedIconSet {
	idle: string;
	read?: string;
	write?: string;
	disabled?: string;
	pressed?: string;
	fallbackSvg: string;
}

const LED_ICONS: Record<string, LedIconSet> = {
	hd: {
		idle: 'hd_16px.png',
		read: 'hd_read_16px.png',
		write: 'hd_write_16px.png',
		disabled: 'hd_disabled_16px.png',
		fallbackSvg: 'hd',
	},
	cd: {
		idle: 'cd_16px.png',
		read: 'cd_read_16px.png',
		write: 'cd_read_16px.png',
		disabled: 'cd_disabled_16px.png',
		fallbackSvg: 'cd',
	},
	fd: {
		idle: 'fd_16px.png',
		read: 'fd_read_16px.png',
		write: 'fd_write_16px.png',
		disabled: 'fd_disabled_16px.png',
		fallbackSvg: 'fd',
	},
	nw: {
		idle: 'nw_16px.png',
		read: 'nw_read_16px.png',
		write: 'nw_write_16px.png',
		disabled: 'nw_disabled_16px.png',
		fallbackSvg: 'nw',
	},
	audio: {
		idle: 'audio_16px.png',
		disabled: 'audio_all_off_16px.png',
		fallbackSvg: 'audio',
	},
	usb: {
		idle: 'usb_16px.png',
		disabled: 'usb_disabled_16px.png',
		fallbackSvg: 'usb',
	},
	sf: {
		idle: 'sf_16px.png',
		disabled: 'sf_disabled_16px.png',
		fallbackSvg: 'sf',
	},
	video: {
		idle: 'video_capture_16px.png',
		disabled: 'video_capture_16px.png',
		fallbackSvg: 'video',
	},
	mouse: {
		idle: 'mouse_can_seamless_16px.png',
		disabled: 'mouse_16px.png',
		fallbackSvg: 'mouse',
	},
	seamless: {
		idle: 'mouse_can_seamless_16px.png',
		disabled: 'mouse_can_seamless_16px.png',
		fallbackSvg: 'mouse',
	},
	hostkey: {
		idle: 'hostkey_16px.png',
		pressed: 'hostkey_pressed_16px.png',
		fallbackSvg: 'hostkey',
	},
};

function cleanVmDisplayName(name: string): string {
	return (
		name
			.replace(/\s*\((?:vibeDOS|v86|Tiny[^)]*|x86|x64|32-bit|64-bit|SMP)\)\s*/gi, ' ')
			.replace(/\s+\b(?:Professional|Workstation|Home Edition|Enterprise)\b\s*$/i, '')
			.replace(/\s{2,}/g, ' ')
			.trim() || name
	);
}

const BOOT_KEY_SCANCODES: Record<string, number[]> = {
	F1: [0x3b, 0xbb],
	F2: [0x3c, 0xbc],
	F3: [0x3d, 0xbd],
	F4: [0x3e, 0xbe],
	F5: [0x3f, 0xbf],
	F6: [0x40, 0xc0],
	F7: [0x41, 0xc1],
	F8: [0x42, 0xc2],
	F9: [0x43, 0xc3],
	F10: [0x44, 0xc4],
	F11: [0x57, 0xd7],
	F12: [0x58, 0xd8],
	Enter: [0x1c, 0x9c],
	Escape: [0x01, 0x81],
	ArrowUp: [0xe0, 0x48, 0xe0, 0xc8],
	ArrowDown: [0xe0, 0x50, 0xe0, 0xd0],
	ArrowLeft: [0xe0, 0x4b, 0xe0, 0xcb],
	ArrowRight: [0xe0, 0x4d, 0xe0, 0xcd],
};

function isFunctionKeyName(key: string): boolean {
	return /^F([1-9]|1[0-2])$/.test(key);
}

export function launchVmRuntime(
	api: DesktopAPI,
	vmId: string,
	callbacks?: VmRuntimeCallbacks
): DesktopWindow | null {
	const existing = runtimeWindows.get(vmId);
	if (existing) {
		focusVmRuntime(vmId);
		return existing.win;
	}

	const initialVm = vibeBoxStore.getVm(vmId);
	if (!initialVm) return null;

	let vm: VmConfig = initialVm;
	let selectedEngineOverride: SwitchableNativeEngine | undefined = undefined;
	let session: VmSession = createVmSession(
		vm,
		Boolean(callbacks?.cold || callbacks?.restoreSnapshotBytes || (!callbacks?.cold && vibeBoxStore.getSuspendedState(vmId))),
		selectedEngineOverride
	);
	let allowClose = false;
	let requestCloseDialog: (() => void) | null = null;

	const measurePanelEdgeHeight = (
		rootEl: HTMLElement,
		edge: 'top' | 'bottom',
		vh: number
	): number => {
		if (typeof document === 'undefined' || vh <= 0) return 0;
		const maxReasonable = Math.floor(vh * 0.35);
		const isVisible = (el: HTMLElement): boolean => {
			if (el.hidden) return false;
			if (typeof getComputedStyle === 'function') {
				const st = getComputedStyle(el);
				if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') {
					return false;
				}
			}
			return true;
		};
		let best = 0;
		const directSelector =
			edge === 'bottom'
				? '.docklike-bar, .vo-panel-bottom, .vo-panel[data-edge="bottom"], .task-buttons'
				: '.vo-panel-top, .vo-panel[data-edge="top"]';
		const explicitEdgeSelector =
			edge === 'bottom'
				? '.vo-panel[data-edge="bottom"], .vo-panel-bottom'
				: '.vo-panel[data-edge="top"], .vo-panel-top';
		const candidates = new Set<HTMLElement>();
		for (const el of rootEl.querySelectorAll<HTMLElement>(directSelector)) {
			candidates.add(el);
		}
		for (const el of document.querySelectorAll<HTMLElement>(directSelector)) {
			candidates.add(el);
		}
		for (const el of candidates) {
			if (!isVisible(el)) continue;
			const rect = el.getBoundingClientRect();
			const layoutH = el.offsetHeight || 0;
			if ((rect.width <= 0 && el.offsetWidth <= 0) || (layoutH <= 0 && rect.height <= 0)) continue;
			if (edge === 'bottom') {
				const onBottomEdge =
					el.matches(explicitEdgeSelector) ||
					(rect.height > 0 && rect.top >= vh * 0.5 && rect.bottom >= vh - 12);
				if (!onBottomEdge) continue;
				const fromRect =
					rect.height > 0 && rect.top >= vh * 0.5 && rect.bottom >= vh - 12 ? vh - rect.top : 0;
				const h = Math.max(fromRect, layoutH);
				if (h > 0 && h <= maxReasonable) {
					best = Math.max(best, h);
				}
			} else {
				const onTopEdge =
					el.matches(explicitEdgeSelector) ||
					(rect.height > 0 && rect.top <= 12 && rect.bottom <= vh * 0.5);
				if (!onTopEdge) continue;
				const fromRect =
					rect.height > 0 && rect.top <= 12 && rect.bottom <= vh * 0.5 ? rect.bottom : 0;
				const h = Math.max(fromRect, layoutH);
				if (h > 0 && h <= maxReasonable) {
					best = Math.max(best, h);
				}
			}
		}
		// [data-wm-kind="dock"] holders span inset: 0 in wmHost.ts; inspect their painted children.
		for (const holder of document.querySelectorAll<HTMLElement>('[data-wm-kind="dock"]')) {
			if (!isVisible(holder)) continue;
			const holderRect = holder.getBoundingClientRect();
			const targets =
				holderRect.height > 0 && holderRect.height <= maxReasonable
					? [holder]
					: Array.from(
							holder.querySelectorAll<HTMLElement>(
								':scope > *, [data-vgtk-shell-painted="panel"], .vo-gtk-surface, .docklike-bar, .vo-panel'
							)
						);
			for (const el of targets) {
				if (!isVisible(el)) continue;
				const rect = el.getBoundingClientRect();
				if (rect.width <= 0 || rect.height <= 0 || rect.height > maxReasonable) continue;
				if (edge === 'bottom' && rect.top >= vh * 0.5 && rect.bottom >= vh - 12) {
					best = Math.max(best, vh - rect.top);
				} else if (edge === 'top' && rect.top <= 12 && rect.bottom <= vh * 0.5) {
					best = Math.max(best, rect.bottom);
				}
			}
		}
		return Math.ceil(best);
	};

	const getDesktopWorkarea = (): { top: number; right: number; bottom: number; left: number; width: number; height: number } => {
		const rootEl = document.getElementById('vibeos-root') ?? document.documentElement;
		const cs = typeof getComputedStyle === 'function' ? getComputedStyle(rootEl) : null;
		const px = (name: string, fallback: number): number => {
			const raw = cs?.getPropertyValue(name)?.trim() ?? '';
			const parsed = Number.parseFloat(raw);
			return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
		};
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		return resolveDockAwareWorkarea({
			viewportWidth: vw,
			viewportHeight: vh,
			cssTop: px('--vo-workarea-top', 26),
			cssRight: px('--vo-workarea-right', 0),
			cssBottom: px('--vo-workarea-bottom', 0),
			cssLeft: px('--vo-workarea-left', 0),
			topPanelHeight: measurePanelEdgeHeight(rootEl, 'top', vh),
			bottomDockHeight: measurePanelEdgeHeight(rootEl, 'bottom', vh),
		});
	};

	const initChromeW = 2;
	// Actual inner chrome height: 30px titlebar + menubar + statusbar + 2px top/bottom borders.
	// desktop.ts openWindow adds 20px to spec.height, so subtract 20 when passing height below.
	const initChromeH = 30 + (vm.showMenubar ? 24 : 0) + (vm.showStatusbar ? 24 : 0) + 2;
	// Delegate dynamic resize capability strictly to guestSupportsDynamicResize in windowSizing.ts.
	const supportsDynamicGuestResize = guestSupportsDynamicResize(vm.osFamily, vm.presetKey);

	const initGuest =
		session instanceof VibeNativeWinSession
			? session.getNativeDisplaySize()
			: getDefaultPresetDisplaySize(vm.osFamily, vm.presetKey);

	const getWindowedBootWorkarea = (work: {
		left: number;
		top: number;
		width: number;
		height: number;
	}): { left: number; top: number; width: number; height: number } => {
		if (work.width > 640 && work.height > 480) {
			const maxW = Math.min(work.width - 32, Math.max(1280, initGuest.width) + initChromeW);
			const maxH = Math.min(work.height - 32, Math.max(720, initGuest.height) + initChromeH);
			return {
				left: work.left + Math.round((work.width - maxW) / 2),
				top: work.top + Math.round((work.height - maxH) / 2),
				width: maxW,
				height: maxH,
			};
		}
		return work;
	};

	const initWork = getDesktopWorkarea();
	const initBootWork = getWindowedBootWorkarea(initWork);
	const cascadeOffset = (runtimeWindows.size % 6) * 28;
	const initBounds = computeAlignedLaunchBounds({
		guestWidth: initGuest.width,
		guestHeight: initGuest.height,
		chromeWidth: initChromeW,
		chromeHeight: initChromeH,
		workarea: initBootWork,
		dynamicResize: supportsDynamicGuestResize,
		margin: 0,
		minWidth: 420,
		minHeight: 320,
		cascadeOffset,
	});
	const defaultWinWidth = initBounds.outerWidth;
	const defaultWinHeight = Math.max(1, initBounds.outerHeight - 20);
	const initX = initBounds.left;
	const initY = initBounds.top;

	const win = api.openWindow({
		title: cleanVmDisplayName(vm.name),
		appId: 'vibebox-runtime',
		icon: vmDeviceIconUrl(vm),
		width: defaultWinWidth,
		height: defaultWinHeight,
		minWidth: Math.min(420, initWork.width),
		minHeight: Math.max(1, Math.min(320, initWork.height) - 20),
		position: 'center',
		x: initX,
		y: initY,
		resizable: true,
		beforeClose: () => {
			if (allowClose) return true;
			const st = vibeBoxStore.getState(vmId);
			if (st === 'running' || st === 'paused' || session.isRunning() || session.isPaused()) {
				requestCloseDialog?.();
				return false;
			}
			return true;
		},
		render: (windowHandle) => {
			let closed = false;
			let preserveSavedState = false;
			let scaledMode = false;
			let autoResizeGuest = true;
			let seamlessMode = false;
			let fullscreenMode = false;
			let scalePercent = vm.scalePercent || 100;
			let keybarOpen = false;
			type TransferMode = 'disabled' | 'host-to-guest' | 'guest-to-host' | 'bidirectional';
			type VmConfigWithTransfers = VmConfig & {
				sharedClipboard?: TransferMode;
				dragAndDrop?: TransferMode;
			};
			const initialTransfers = vm as VmConfigWithTransfers;
			let sharedClipboardMode: TransferMode = initialTransfers.sharedClipboard ?? 'host-to-guest';
			let dragAndDropMode: TransferMode = initialTransfers.dragAndDrop ?? 'disabled';
			let mouseIntegration = true;
			let guestAbsoluteMouse = false;
			let hostKeyHeld = false;
			let hostKeyComboUsed = false;
			const childDialogs = new ChildDialogTracker();
			let closeDialogWin: DesktopWindow | null = null;
			let closeDialogOpen = false;
			let pausedByCloseDialog = false;
			let savingStateInProgress = false;
			let previewTickCounter = 0;

			// Pure-black 640x480 Dell-style VGA BIOS splash state (zero artificial hold)
			const SPLASH_DURATION_MS = 0;
			let splashPhase: 'splash' | 'bootmenu' | 'hidden' = 'splash';
			let splashMinElapsed = false;
			let emulatorReady = false;
			let splashStatusText = '';
			let splashErrorText = '';
			let splashDownloadPct = -1;
			let splashStartMs = 0;
			let bootMenuSelectedIndex = 0;
			let bootMenuNotice = '';
			let splashMinTimer = 0;

			let pendingRestoreBytes: ArrayBuffer | null = null;
			let pendingRestoreOwned = false;
			if (callbacks?.restoreSnapshotBytes) {
				pendingRestoreBytes = callbacks.restoreSnapshotBytes;
				pendingRestoreOwned = false;
				vibeBoxStore.clearDiscardedSavedState(vmId);
			} else if (!callbacks?.cold) {
				const suspended = vibeBoxStore.getSuspendedState(vmId);
				if (suspended) {
					pendingRestoreBytes = suspended.stateBytes;
					pendingRestoreOwned = !vibeBoxStore
						.getSnapshots(vmId)
						.some((snap) => snap.stateBytes === suspended.stateBytes);
					vibeBoxStore.clearSuspendedState(vmId);
				}
			}
			const initialColdBoot =
				Boolean(callbacks?.cold) ||
				Boolean(pendingRestoreBytes) ||
				vibeBoxStore.isSavedStateDiscarded(vmId);

			const performSaveStateAndClose = async (): Promise<boolean> => {
				if (closed || savingStateInProgress) return false;
				savingStateInProgress = true;
				const previewDataUrl = session.capturePreview() ?? undefined;
				closeDialogOpen = false;
				if (closeDialogWin) {
					closeDialogWin.close();
				}
				if (osBootSplash) {
					clearOsSplashMinHideTimer();
					stopOsSplashRevealTimer();
					syncBootTelemetry(false);
					hidePreBootCover();
					hideRestoreOverlay();
					biosOverlay.hidden = true;
					splashPhase = 'hidden';
					osBootSplash.setResumeMode(false);
					osBootSplash.setSuspendMode(true);
					osBootSplash.show('Saving machine state...');
				} else {
					const fallbackPreview = previewDataUrl ?? resolveSavedPreviewUrl();
					if (fallbackPreview) {
						showRestoreOverlay(fallbackPreview, 'Saving virtual machine...', 'Saving machine state...');
						restoreBarFill.style.width = '55%';
					}
				}
				syncPauseOverlay();
				showStatus('Saving machine state...');
				try {
					const stateBytes = await session.saveState();
					if (closed) return false;
					if (restoreOverlayActive) {
						restoreBarFill.style.width = '100%';
						restoreSubEl.textContent = 'State saved.';
					}
					const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
					vibeBoxStore.setSuspendedState(vmId, stateBytes, previewDataUrl);
					vibeBoxStore.addSnapshot(vmId, {
						id: `snap-${Date.now().toString(36)}`,
						name: `Saved State (${stamp})`,
						description: 'Machine state saved on close.',
						createdAt: Date.now(),
						engine: vibeDosEngineOf(vm),
						stateBytes,
						previewDataUrl,
						savedState: true,
					});
					preserveSavedState = true;
				} catch (error) {
					savingStateInProgress = false;
					osBootSplash?.setSuspendMode(false);
					osBootSplash?.hideImmediate();
					hideRestoreOverlay();
					if (pausedByCloseDialog && session.isPaused()) {
						session.resume();
					}
					pausedByCloseDialog = false;
					syncPauseOverlay();
					showStatus(`Failed to save state: ${String(error)}`);
					return false;
				}
				allowClose = true;
				windowHandle.close();
				return true;
			};

			const performPowerOffAndClose = (): void => {
				if (closed) return;
				preserveSavedState = false;
				allowClose = true;
				if (closeDialogWin) {
					closeDialogWin.close();
				}
				windowHandle.close();
			};

			runtimeWindows.set(vmId, {
				vmId,
				win: windowHandle,
				session,
				focusDisplay: () => focusVmDisplay(),
				saveStateAndClose: performSaveStateAndClose,
				acpiShutdown: (closeAfter = false) => triggerAcpiShutdown(closeAfter),
				powerOffAndClose: performPowerOffAndClose,
			});
			registerRunningVmDisk(vm, { session });
			windowHandle.focus();
			if (typeof requestAnimationFrame === 'function') {
				requestAnimationFrame(() => {
					if (!closed && runtimeWindows.get(vmId)?.win === windowHandle) {
						windowHandle.focus();
						focusVmDisplay();
					}
				});
			}

			const mainWin = new QMainWindow();
			mainWin.element.classList.add('vibebox-runtime');

			const statusBar = new QStatusBar();
			statusBar.element.classList.add('vibebox-statusbar');

			const updateWindowTitle = (): void => {
				const st = vibeBoxStore.getState(vmId);
				const shortName = cleanVmDisplayName(vm.name);
				windowHandle.setTitle(st === 'running' ? shortName : `${shortName} [${stateTitleTag(st)}]`);
				windowHandle.setIcon(vmDeviceIconUrl(vm));
			};

			const showStatus = (text: string): void => {
				statusBar.showMessage(text);
			};

			// Central viewport area
			const centralWrap = document.createElement('div');
			centralWrap.className = 'vibebox-runtime-central';

			const viewport = document.createElement('div');
			viewport.className = 'vibebox-viewport';
			viewport.style.background = '#000000';

			const screenEl = document.createElement('div');
			screenEl.className = 'vibebox-screen';
			screenEl.tabIndex = 0;
			screenEl.style.background = '#000000';

			const canvasScreen = document.createElement('canvas');
			canvasScreen.className = 'vibebox-canvas';
			const seamlessCanvas = document.createElement('canvas');
			seamlessCanvas.className = 'vibebox-seamless-canvas';
			seamlessCanvas.style.cursor = 'inherit';
			seamlessCanvas.style.pointerEvents = 'none';
			seamlessCanvas.hidden = true;
			screenEl.append(canvasScreen, seamlessCanvas);
			const inVmAppHost = createInVmAppHost(api, screenEl, vm.presetKey ?? vm.id, () => {
				if (closed) return;
				if (!windowHandle.element.classList.contains('vo-active')) {
					windowHandle.focus();
				}
			});

			// Keep the active guest cursor mirrored across the viewport, screen container, and
			// overlays so hovering over any VM overlay or seamless surface never reverts to the
			// host vibeOS cursor. Also shield per-window guest canvases (.vibebox-guest-window)
			// from the .vibebox-screen canvas { width/height: 100% !important } rule so Win 3.1
			// and other Rust-engine guest windows stay at their real guest coordinates.
			const protectGuestWindowCanvas = (el: HTMLElement): void => {
				if (!(el instanceof HTMLCanvasElement) || !el.classList.contains('vibebox-guest-window')) return;
				const w = el.style.getPropertyValue('width');
				if (w && el.style.getPropertyPriority('width') !== 'important') {
					el.style.setProperty('width', w, 'important');
				}
				const h = el.style.getPropertyValue('height');
				if (h && el.style.getPropertyPriority('height') !== 'important') {
					el.style.setProperty('height', h, 'important');
				}
				if (el.style.getPropertyValue('max-width') !== 'none' || el.style.getPropertyPriority('max-width') !== 'important') {
					el.style.setProperty('max-width', 'none', 'important');
				}
				if (el.style.getPropertyValue('max-height') !== 'none' || el.style.getPropertyPriority('max-height') !== 'important') {
					el.style.setProperty('max-height', 'none', 'important');
				}
				if (el.style.getPropertyValue('object-fit') !== 'fill' || el.style.getPropertyPriority('object-fit') !== 'important') {
					el.style.setProperty('object-fit', 'fill', 'important');
				}
			};
			const protectGuestWindowLayer = (): void => {
				const guestOverlay = screenEl.querySelector<HTMLElement>('.vibebox-guest-windows');
				if (!guestOverlay) return;
				if (guestOverlay.style.cursor !== 'inherit') guestOverlay.style.cursor = 'inherit';
				if (guestOverlay.style.pointerEvents !== 'none') guestOverlay.style.pointerEvents = 'none';
				for (const canvas of guestOverlay.querySelectorAll<HTMLCanvasElement>('canvas.vibebox-guest-window')) {
					protectGuestWindowCanvas(canvas);
				}
			};
			const setImportantCursor = (el: HTMLElement, cur: string): void => {
				if (cur) {
					if (el.style.getPropertyValue('cursor') !== cur || el.style.getPropertyPriority('cursor') !== 'important') {
						el.style.setProperty('cursor', cur, 'important');
					}
				} else if (el.style.getPropertyValue('cursor')) {
					el.style.removeProperty('cursor');
				}
			};
			let lastSyncedCursor: string | null = null;
			const syncGuestCursorToContainers = (): void => {
				const cur = canvasScreen.style.getPropertyValue('cursor') || canvasScreen.style.cursor;
				if (cur === lastSyncedCursor) return;
				lastSyncedCursor = cur;
				setImportantCursor(screenEl, cur);
				setImportantCursor(viewport, cur);
				setImportantCursor(centralWrap, cur);
				setImportantCursor(seamlessCanvas, cur || 'inherit');
			};
			// Forward pointer moves/clicks on the bottom statusbar chin (whose pointer-events: none
			// background falls through to mainWin.element) to VibeDosSession with clamped guest coords
			// so hovering the bottom chin never loses guest mouse activity.
			let lastChinMouseMs = 0;
			const forwardChinPointer = (ev: PointerEvent, edge: 'move' | 'down' | 'up'): void => {
				if (closed || !mouseIntegration || !emulatorReady || session.isPaused() || !session.isRunning()) return;
				if (!(session instanceof VibeDosSession)) return;
				if (isWindowInteractivelyMovingOrResizing(windowHandle.element)) return;
				if (childDialogs.hasOpen() || runtimeMenubar?.isOpen() || miniMenubar?.isOpen()) return;
				if (
					ev.target !== mainWin.element &&
					ev.target !== centralWrap &&
					ev.target !== viewport &&
					ev.target !== screenEl
				) {
					return;
				}
				const now = performance.now();
				if (edge === 'move' && now - lastChinMouseMs < 4) return;
				lastChinMouseMs = now;
				const displayEl = screenEl.querySelector<HTMLElement>('iframe.vibebox-runner-frame') ?? viewport;
				const rect = displayEl.getBoundingClientRect();
				if (rect.width <= 0 || rect.height <= 0) return;
				const native = session.getNativeDisplaySize();
				if (native.width <= 0 || native.height <= 0) return;
				const fitMode: 'contain' | 'fill' = scaledMode ? 'fill' : 'contain';
				const mapped = mapClientToGuestCoords(
					ev.clientX,
					ev.clientY,
					rect,
					native.width,
					native.height,
					fitMode
				);
				const btnBit = ev.button === 0 ? 1 : ev.button === 2 ? 2 : ev.button === 1 ? 4 : 0;
				let buttons = ev.buttons & 0x07;
				if (edge === 'down') buttons |= btnBit;
				else if (edge === 'up') buttons &= ~btnBit;
				session.sendMouse(mapped.x, mapped.y, buttons);
			};
			const onChinPointerMove = (ev: PointerEvent): void => forwardChinPointer(ev, 'move');
			const onChinPointerDown = (ev: PointerEvent): void => forwardChinPointer(ev, 'down');
			const onChinPointerUp = (ev: PointerEvent): void => forwardChinPointer(ev, 'up');
			mainWin.element.addEventListener('pointermove', onChinPointerMove);
			mainWin.element.addEventListener('pointerdown', onChinPointerDown);
			mainWin.element.addEventListener('pointerup', onChinPointerUp);
			const cursorStyleObserver = new MutationObserver(syncGuestCursorToContainers);
			cursorStyleObserver.observe(canvasScreen, { attributes: true, attributeFilter: ['style'] });
			const guestLayerObserver = new MutationObserver((mutations) => {
				for (const m of mutations) {
					if (
						m.type === 'attributes' &&
						m.target instanceof HTMLCanvasElement &&
						m.target.classList.contains('vibebox-guest-window')
					) {
						protectGuestWindowCanvas(m.target);
					} else if (m.type === 'childList') {
						protectGuestWindowLayer();
					}
				}
			});
			guestLayerObserver.observe(screenEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });

			// Pure-black 640x480 VGA BIOS Splash & F12 Boot Menu Canvas
			const biosOverlay = document.createElement('div');
			biosOverlay.style.position = 'absolute';
			biosOverlay.style.inset = '0';
			biosOverlay.style.zIndex = '8';
			biosOverlay.style.background = '#000000';
			biosOverlay.style.display = 'flex';
			biosOverlay.style.alignItems = 'center';
			biosOverlay.style.justifyContent = 'center';
			biosOverlay.style.userSelect = 'none';
			biosOverlay.style.overflow = 'hidden';
			biosOverlay.style.cursor = 'inherit';
			biosOverlay.style.pointerEvents = 'none';

			const BIOS_W = 640;
			const BIOS_H = 480;
			const biosDpr = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
			const biosCanvas = document.createElement('canvas');
			biosCanvas.width = BIOS_W * biosDpr;
			biosCanvas.height = BIOS_H * biosDpr;
			biosCanvas.style.width = '100%';
			biosCanvas.style.height = '100%';
			biosCanvas.style.objectFit = 'contain';
			biosCanvas.style.display = 'block';
			biosCanvas.style.background = '#000000';
			// The POST bar fill is a DOM element animated by a CSS transition over the static canvas,
			// so the splash never redraws the 1280x960 canvas on every animation frame. The stage keeps
			// the canvas's 4:3 contain box so the fill lines up with the track drawn on the canvas.
			biosOverlay.style.containerType = 'size';
			const biosStage = document.createElement('div');
			biosStage.className = 'vb-bios-stage';
			const biosBarFill = document.createElement('div');
			biosBarFill.className = 'vb-bios-bar-fill';
			biosStage.append(biosCanvas, biosBarFill);
			biosOverlay.appendChild(biosStage);

			// VirtualBox-style dimmed saved-state preview overlay shown when restoring a suspended/saved VM
			const restoreOverlay = document.createElement('div');
			restoreOverlay.hidden = true;
			restoreOverlay.style.position = 'absolute';
			restoreOverlay.style.inset = '0';
			restoreOverlay.style.zIndex = '10';
			restoreOverlay.style.background = '#000000';
			restoreOverlay.style.display = 'flex';
			restoreOverlay.style.alignItems = 'center';
			restoreOverlay.style.justifyContent = 'center';
			restoreOverlay.style.userSelect = 'none';
			restoreOverlay.style.cursor = 'inherit';
			restoreOverlay.style.pointerEvents = 'none';

			// Pure-black pre-boot cover for non-Windows VMs: hides idle VGA blinking cursor
			// until real boot output or graphical mode appears.
			const preBootCover = document.createElement('div');
			preBootCover.className = 'vb-preboot-cover';
			preBootCover.style.cursor = 'inherit';
			preBootCover.style.pointerEvents = 'none';
			preBootCover.hidden = true;
			const PRE_REVEAL_RESIZE_TIMEOUT_MS = 3500;
			let preBootCoverActive = false;
			let preBootCoverTimer = 0;
			let preBootCoverStartMs = 0;

			const stopPreBootCoverTimer = (): void => {
				if (preBootCoverTimer) {
					window.clearTimeout(preBootCoverTimer);
					preBootCoverTimer = 0;
				}
			};

			const hidePreBootCover = (): void => {
				stopPreBootCoverTimer();
				if (!preBootCoverActive && preBootCover.hidden) return;
				preBootCoverActive = false;
				preBootCover.hidden = true;
				if (!closed) {
					syncWindowToGuest(true);
					focusVmDisplay();
				}
			};

			const checkPreBootCoverReveal = (): void => {
				if (closed || !preBootCoverActive) {
					stopPreBootCoverTimer();
					return;
				}
				if (preRevealResizeWaiter !== null) return;
				const native = session.getNativeDisplaySize();
				if (native.isGraphical) {
					hidePreBootCover();
					return;
				}
				if (emulatorReady && typeof session.requestSeamlessFrame === 'function') {
					const frame = session.requestSeamlessFrame();
					if (frame) {
						const cls = classifyBootFrame(frame, false);
						if (cls !== 'blank-or-cursor') {
							hidePreBootCover();
							return;
						}
					}
				}
				if (preBootCoverStartMs > 0 && performance.now() - preBootCoverStartMs >= PRE_REVEAL_RESIZE_TIMEOUT_MS) {
					hidePreBootCover();
				}
			};

			const startPreBootCover = (): void => {
				stopPreBootCoverTimer();
				const native = session.getNativeDisplaySize();
				if (native.isGraphical) {
					preBootCoverActive = false;
					preBootCover.hidden = true;
					return;
				}
				preBootCoverActive = true;
				preBootCoverStartMs = performance.now();
				preBootCover.hidden = false;
				checkPreBootCoverReveal();
				if (preBootCoverActive) {
					preBootCoverTimer = window.setTimeout(() => {
						preBootCoverTimer = 0;
						if (preRevealResizeWaiter !== null) return;
						hidePreBootCover();
					}, PRE_REVEAL_RESIZE_TIMEOUT_MS);
				}
			};

			// Streamlined 1:1 GPU-composited Windows boot splash (XP/7/8.1/10/11):
			// prevents blinking cursor and CLI OS-loader screens while booting, stays up
			// through the OS's own black boot splash, and cuts away immediately on logon/desktop
			// or any BSOD / STOP code / Boot Manager error screen.
			const osSplashKind = detectWindowsBootSplashKind(vm);
			const osBootSplash: WindowsBootSplashController | null = osSplashKind
				? createWindowsBootSplash(osSplashKind)
				: null;
			let osBootSplashShownAt = 0;
			let osBootSplashMinHideTimer = 0;
			let restoringPendingSnapshot = false;
			let currentBootIsExplicitCold = false;
			const clearOsSplashMinHideTimer = (): void => {
				if (osBootSplashMinHideTimer) {
					window.clearTimeout(osBootSplashMinHideTimer);
					osBootSplashMinHideTimer = 0;
				}
			};
			const getOsSplashMinDurationMs = (): number => 0;
			const seamlessBootGuard = new SeamlessBootGuard({ splashKind: osSplashKind });
			let seamlessChromeActive = false;
			let bootProgressStatusText = 'Starting up...';
			// called with true exactly when the Windows boot splash goes up and false at every
			// place it comes down, so it also tells the worker to stop converting and publishing
			// frames the splash would hide (setSplashHold)
			const syncBootTelemetry = (enabled: boolean): void => {
				const holdKind = enabled && osBootSplash ? osBootSplash.kind : null;
				if (session instanceof VibeDosSession) {
					session.setBootTelemetryEnabled(enabled);
					session.setSplashHold(holdKind);
				} else if (session instanceof VibeRustSession) {
					session.setSplashHold(holdKind);
				}
			};
			let osSplashRevealTimer = 0;
			let osSplashDesktopConfirmCount = 0;
			let osSplashLastPaintedFrame = -1;

			const stopOsSplashRevealTimer = (): void => {
				if (osSplashRevealTimer) {
					window.clearTimeout(osSplashRevealTimer);
					osSplashRevealTimer = 0;
				}
				osSplashDesktopConfirmCount = 0;
				osSplashLastPaintedFrame = -1;
			};

			const dismissOsSplashImmediate = (): void => {
				clearPreRevealResizeGate();
				clearOsSplashMinHideTimer();
				stopOsSplashRevealTimer();
				syncBootTelemetry(false);
				bootProgressStatusText = 'Starting up...';
				osBootSplash?.setSuspendMode(false);
				if (!osBootSplash || !osBootSplash.isVisible()) return;
				osBootSplash.hideImmediate();
				showStatus(session.isPaused() ? 'Paused' : 'Running');
				adjustWindowSize(true);
				syncPostRevealGuestDisplay();
				focusVmDisplay();
			};

			const scheduleOsSplashDesktopDismiss = (): void => {
				if (
					closed ||
					restoringPendingSnapshot ||
					preRevealResizeWaiter !== null ||
					!osBootSplash ||
					!osBootSplash.isVisible()
				) {
					return;
				}
				if (currentBootIsExplicitCold) {
					dismissOsSplashImmediate();
					return;
				}
				stopOsSplashRevealTimer();
				syncBootTelemetry(false);
				const remainingMs = Math.max(0, getOsSplashMinDurationMs() - (performance.now() - osBootSplashShownAt));
				if (remainingMs > 16) {
					clearOsSplashMinHideTimer();
					osBootSplashMinHideTimer = window.setTimeout(() => {
						osBootSplashMinHideTimer = 0;
						dismissOsSplashImmediate();
					}, remainingMs);
				} else {
					dismissOsSplashImmediate();
				}
			};

			const checkOsSplashReveal = (): void => {
				if (closed || !osBootSplash || !osBootSplash.isVisible()) {
					stopOsSplashRevealTimer();
					return;
				}
				if (!emulatorReady || restoringPendingSnapshot) return;
				const native = session.getNativeDisplaySize();
				if (typeof session.requestSeamlessFrame === 'function') {
					const paintedFn = (session as unknown as { getPaintedFrames?: () => number }).getPaintedFrames;
					const painted = typeof paintedFn === 'function' ? paintedFn.call(session) : -1;
					if (painted !== -1 && painted === osSplashLastPaintedFrame) return;
					const frame = session.requestSeamlessFrame();
					if (painted !== -1) osSplashLastPaintedFrame = painted;
					if (!frame) return;
					const cls = classifyBootFrame(frame, native.isGraphical, osBootSplash.kind);
					if (cls === 'bsod-or-error') {
						// Always reveal BSODs, STOP codes, and Windows Boot Manager error screens immediately.
						dismissOsSplashImmediate();
						return;
					}
					if (preRevealResizeWaiter !== null) return;
					if (cls === 'desktop-or-ui') {
						osSplashDesktopConfirmCount++;
						if (osSplashDesktopConfirmCount >= 1) {
							scheduleOsSplashDesktopDismiss();
						}
						return;
					}
					if (cls === 'text-output') {
						// Keep the 1:1 Windows boot splash visible across NTLDR/bootmgr text-mode
						// "Starting Windows..." progress bars; only BSOD/error screens or graphical
						// logon/desktop dismiss the splash.
						osSplashDesktopConfirmCount = 0;
						return;
					}
					osSplashDesktopConfirmCount = 0;
					return;
				}

				if (preRevealResizeWaiter === null && native.isGraphical && native.width >= 640 && native.height >= 400) {
					scheduleOsSplashDesktopDismiss();
				}
			};

			const scheduleOsSplashRevealCheck = (): void => {
				if (osSplashRevealTimer || closed || !osBootSplash || !osBootSplash.isVisible()) return;
				osSplashRevealTimer = window.setTimeout(() => {
					osSplashRevealTimer = 0;
					checkOsSplashReveal();
					if (!closed && osBootSplash && osBootSplash.isVisible()) {
						scheduleOsSplashRevealCheck();
					}
				}, 50);
			};

			const startOsSplashRevealTimer = (): void => {
				stopOsSplashRevealTimer();
				if (!osBootSplash) return;
				checkOsSplashReveal();
				if (!closed && osBootSplash.isVisible()) {
					// Event-driven reveal handles splashRelease and onScreenSize immediately;
					// this tight check skips getImageData whenever getPaintedFrames has not moved.
					scheduleOsSplashRevealCheck();
				}
			};
			if (osBootSplash) {
				biosOverlay.hidden = true;
			}
			restoreOverlay.style.overflow = 'hidden';

			const restorePreviewImg = document.createElement('img');
			restorePreviewImg.alt = '';
			restorePreviewImg.draggable = false;
			restorePreviewImg.style.width = '100%';
			restorePreviewImg.style.height = '100%';
			restorePreviewImg.style.objectFit = 'contain';
			restorePreviewImg.style.filter = 'grayscale(65%) brightness(0.65)';
			restorePreviewImg.style.display = 'block';

			const restoreCard = document.createElement('div');
			restoreCard.style.position = 'absolute';
			restoreCard.style.minWidth = '270px';
			restoreCard.style.maxWidth = '85%';
			restoreCard.style.padding = '14px 18px';
			restoreCard.style.background = 'rgba(242, 242, 242, 0.96)';
			restoreCard.style.border = '1px solid #8a8a8a';
			restoreCard.style.borderRadius = '4px';
			restoreCard.style.boxShadow = '0 6px 22px rgba(0, 0, 0, 0.55)';
			restoreCard.style.color = '#1e1e1e';
			restoreCard.style.fontFamily = '"DejaVu Sans", "Liberation Sans", sans-serif';
			restoreCard.style.fontSize = '12px';

			const restoreTitleEl = document.createElement('div');
			restoreTitleEl.textContent = 'Restoring virtual machine...';
			restoreTitleEl.style.fontWeight = '600';
			restoreTitleEl.style.marginBottom = '8px';

			const restoreBarTrack = document.createElement('div');
			restoreBarTrack.style.width = '100%';
			restoreBarTrack.style.height = '10px';
			restoreBarTrack.style.background = '#d8d8d8';
			restoreBarTrack.style.border = '1px solid #a8a8a8';
			restoreBarTrack.style.borderRadius = '2px';
			restoreBarTrack.style.overflow = 'hidden';

			const restoreBarFill = document.createElement('div');
			restoreBarFill.style.height = '100%';
			restoreBarFill.style.width = '15%';
			restoreBarFill.style.background = '#007db8';
			restoreBarFill.style.transition = 'width 120ms linear';
			restoreBarTrack.appendChild(restoreBarFill);

			const restoreSubEl = document.createElement('div');
			restoreSubEl.textContent = 'Loading saved state...';
			restoreSubEl.style.marginTop = '6px';
			restoreSubEl.style.fontSize = '11px';
			restoreSubEl.style.color = '#555555';

			restoreCard.append(restoreTitleEl, restoreBarTrack, restoreSubEl);
			restoreOverlay.append(restorePreviewImg, restoreCard);

			let restoreOverlayActive = false;

			const resolveSavedPreviewUrl = (): string | null => {
				const livePreview = vibeBoxStore.getPreview(vmId);
				if (livePreview) return livePreview;
				const staticUrl = staticVibeDosPreviewUrl(vm.id);
				if (staticUrl) {
					return assetUrl(staticUrl);
				}
				return null;
			};

			const hideRestoreOverlay = (): void => {
				restoreOverlayActive = false;
				restoreOverlay.hidden = true;
			};

			const showRestoreOverlay = (
				previewSrc: string,
				titleText = 'Restoring virtual machine...',
				subText = 'Loading saved state...'
			): void => {
				if (splashMinTimer) {
					window.clearTimeout(splashMinTimer);
					splashMinTimer = 0;
				}
				stopSplashAnim();
				clearOsSplashMinHideTimer();
				stopOsSplashRevealTimer();
				syncBootTelemetry(false);
				hidePreBootCover();
				osBootSplash?.hideImmediate();
				restoreOverlayActive = true;
				splashPhase = 'splash';
				splashMinElapsed = true;
				emulatorReady = false;
				splashStatusText = '';
				splashErrorText = '';
				splashDownloadPct = 0;
				// Keep the containing vibeOS window size definitive: the preview scales cleanly
				// inside the current viewport instead of growing the host window to the guest's
				// saved resolution (e.g. 1024x768 on Windows 3.1).
				restorePreviewImg.onload = null;
				restorePreviewImg.src = previewSrc;
				restoreTitleEl.textContent = titleText;
				restoreSubEl.textContent = subText;
				restoreBarFill.style.width = '12%';
				biosOverlay.hidden = true;
				restoreOverlay.hidden = false;
			};

			const biosCtx = biosCanvas.getContext('2d', { alpha: false });

			const wrapBiosLines = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines = 6): string[] => {
				const lines: string[] = [];
				for (const para of text.split(/\r?\n/)) {
					if (!para) {
						lines.push('');
						continue;
					}
					let current = '';
					for (const token of para.split(/(\s+)/)) {
						if (!token) continue;
						const candidate = current + token;
						if (current && ctx.measureText(candidate).width > maxWidth) {
							lines.push(current.trimEnd());
							current = token.trimStart();
							while (current && ctx.measureText(current).width > maxWidth) {
								let cut = current.length - 1;
								while (cut > 1 && ctx.measureText(current.slice(0, cut)).width > maxWidth) cut--;
								lines.push(current.slice(0, cut));
								current = current.slice(cut);
							}
						} else if (!current && ctx.measureText(token).width > maxWidth) {
							let rest = token;
							while (rest && ctx.measureText(rest).width > maxWidth) {
								let cut = rest.length - 1;
								while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > maxWidth) cut--;
								lines.push(rest.slice(0, cut));
								rest = rest.slice(cut);
							}
							current = rest;
						} else {
							current = candidate;
						}
					}
					if (current) lines.push(current.trimEnd());
				}
				return lines.slice(0, maxLines);
			};

			const bootMenuOptions: Array<{
				key: string;
				label: string;
				dev?: 'fda' | 'hda' | 'cdrom' | 'lan';
			}> = [
				{ key: '1', label: 'Floppy Drive', dev: 'fda' },
				{ key: '2', label: 'Hard Disk Drive', dev: 'hda' },
				{ key: '3', label: 'CD/DVD/CD-RW Drive', dev: 'cdrom' },
				{ key: '4', label: 'Onboard NIC (Network)', dev: 'lan' },
				{ key: 'b', label: 'Continue Booting' },
			];

			const setBiosBar = (frac: number, durationMs: number, easing = 'linear'): void => {
				biosBarFill.style.transition = durationMs > 0 ? `transform ${durationMs}ms ${easing}` : 'none';
				biosBarFill.style.transform = `scaleX(${Math.max(0, Math.min(1, frac)).toFixed(4)})`;
			};

			// the fill follows the download percentage while a disk image streams, then eases out to
			// full over what is left of SPLASH_DURATION_MS (the curve the canvas loop used to draw)
			const syncBiosBar = (): void => {
				biosBarFill.hidden = splashPhase !== 'splash';
				if (biosBarFill.hidden) return;
				if (splashDownloadPct >= 0 && splashDownloadPct < 100) {
					setBiosBar(Math.max(0.04, splashDownloadPct / 100), 120);
					return;
				}
				if (splashStartMs <= 0) {
					setBiosBar(1, 0);
					return;
				}
				const remaining = Math.max(0, SPLASH_DURATION_MS - (performance.now() - splashStartMs));
				setBiosBar(1, remaining, 'cubic-bezier(0.5, 1, 0.89, 1)');
			};

			const stopSplashAnim = (): void => {
				biosBarFill.style.transition = 'none';
			};

			const renderBiosCanvas = (): void => {
				syncBiosBar();
				if (!biosCtx) return;
				const W = BIOS_W;
				const H = BIOS_H;
				biosCtx.setTransform(biosDpr, 0, 0, biosDpr, 0, 0);

				// Pure black VGA background
				biosCtx.fillStyle = '#000000';
				biosCtx.fillRect(0, 0, W, H);

				if (splashPhase === 'hidden') {
					return;
				}

				biosCtx.textBaseline = 'top';

				if (splashPhase === 'bootmenu') {
					// Dell-style One-Time BIOS Boot Menu with crisp bordered VGA table
					const boxX = 36;
					const boxY = 34;
					const boxW = W - 72;
					const boxH = H - 96;

					// Header bar
					biosCtx.fillStyle = '#007db8';
					biosCtx.fillRect(boxX, boxY, boxW, 30);
					biosCtx.font = 'bold 14px "DejaVu Sans Mono", "Liberation Mono", monospace';
					biosCtx.fillStyle = '#ffffff';
					biosCtx.textAlign = 'center';
					biosCtx.fillText('BIOS Boot Menu', W / 2, boxY + 8);

					// Outer crisp double-line style VGA border
					biosCtx.strokeStyle = '#6c8aa3';
					biosCtx.lineWidth = 1;
					biosCtx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
					biosCtx.strokeStyle = '#2d475e';
					biosCtx.strokeRect(boxX + 3.5, boxY + 33.5, boxW - 7, boxH - 37);

					// Section header
					biosCtx.textAlign = 'left';
					biosCtx.font = 'bold 13px "DejaVu Sans Mono", "Liberation Mono", monospace';
					biosCtx.fillStyle = '#5bb8e8';
					biosCtx.fillText('LEGACY BOOT:', boxX + 20, boxY + 50);

					// Thin divider under LEGACY BOOT
					biosCtx.fillStyle = '#2d475e';
					biosCtx.fillRect(boxX + 20, boxY + 70, boxW - 40, 1);

					const listStartY = boxY + 86;
					const rowHeight = 32;
					biosCtx.font = '14px "DejaVu Sans Mono", "Liberation Mono", monospace';
					for (let i = 0; i < bootMenuOptions.length; i++) {
						const opt = bootMenuOptions[i];
						const y = listStartY + i * rowHeight + (i === 4 ? 14 : 0);
						const selected = i === bootMenuSelectedIndex;
						if (selected) {
							biosCtx.fillStyle = '#007db8';
							biosCtx.fillRect(boxX + 18, y - 5, boxW - 36, 25);
							biosCtx.fillStyle = '#ffffff';
						} else {
							biosCtx.fillStyle = '#d8e2ea';
						}

						let detail = '';
						if (opt.dev === 'fda') {
							detail = vm.storage.fda?.label ? `[${vm.storage.fda.label}]` : '[Empty]';
						} else if (opt.dev === 'hda') {
							detail = vm.storage.hda?.label ? `[${vm.storage.hda.label}]` : '[None]';
						} else if (opt.dev === 'cdrom') {
							detail = vm.storage.cdrom?.label ? `[${vm.storage.cdrom.label}]` : '[Empty]';
						} else if (opt.dev === 'lan') {
							const a0 = vm.adapters[0];
							detail = a0?.enabled ? `[${attachmentLabel(a0.attachment)}]` : '[Disabled]';
						}

						biosCtx.textAlign = 'left';
						biosCtx.fillText(`  ${opt.label}`, boxX + 22, y);
						if (detail) {
							biosCtx.textAlign = 'right';
							biosCtx.fillStyle = selected ? '#e6f5ff' : '#8aa2b8';
							biosCtx.fillText(detail, boxX + boxW - 26, y);
						}
					}

					if (bootMenuNotice) {
						biosCtx.textAlign = 'left';
						biosCtx.fillStyle = '#f5c451';
						biosCtx.font = '12px "DejaVu Sans Mono", "Liberation Mono", monospace';
						const noticeLines = wrapBiosLines(biosCtx, bootMenuNotice, boxW - 40, 3);
						noticeLines.forEach((line, idx) => biosCtx.fillText(line, boxX + 20, boxY + boxH - 64 + idx * 17));
					}

					// Bottom key legend bar
					biosCtx.fillStyle = '#11161c';
					biosCtx.fillRect(boxX, boxY + boxH + 10, boxW, 28);
					biosCtx.strokeStyle = '#2d475e';
					biosCtx.strokeRect(boxX + 0.5, boxY + boxH + 10.5, boxW - 1, 27);
					biosCtx.font = '12px "DejaVu Sans Mono", "Liberation Mono", monospace';
					biosCtx.fillStyle = '#d8e2ea';
					biosCtx.textAlign = 'center';
					biosCtx.fillText('Up/Down: Select   Enter: Boot   Esc: Exit', W / 2, boxY + boxH + 18);
					return;
				}

				// Sleek Dell-style BIOS splash: pure black, top-right F12 Boot Options,
				// centered geometric vibeOS wordmark with #007db8 accent, and thin horizontal POST bar.
				biosCtx.font = '13px "DejaVu Sans Mono", "Liberation Mono", monospace';
				biosCtx.textAlign = 'right';
				biosCtx.textBaseline = 'top';
				biosCtx.fillStyle = '#b8c4ce';
				biosCtx.fillText('F12 Boot Options', W - 24, 20);

				// Centered bold geometric "vibeOS" wordmark with subtle Dell blue accent
				const markY = H / 2 - 28;
				biosCtx.textAlign = 'center';
				biosCtx.textBaseline = 'middle';
				biosCtx.font = '700 48px "DejaVu Sans", "Liberation Sans", sans-serif';
				const vibeWidth = biosCtx.measureText('vibe').width;
				const osWidth = biosCtx.measureText('OS').width;
				const totalW = vibeWidth + osWidth;
				const startX = (W - totalW) / 2;
				biosCtx.textAlign = 'left';
				biosCtx.fillStyle = '#ffffff';
				biosCtx.fillText('vibe', startX, markY);
				biosCtx.fillStyle = '#007db8';
				biosCtx.fillText('OS', startX + vibeWidth, markY);

				// Sleek thin horizontal Dell-style #007db8 POST progress bar
				const barW = 248;
				const barH = 4;
				const barX = Math.round((W - barW) / 2);
				const barY = Math.round(H / 2 + 24);
				biosCtx.fillStyle = '#1b242c';
				biosCtx.fillRect(barX, barY, barW, barH);

				// Only show error or streaming download text cleanly below the progress bar
				biosCtx.font = '12px "DejaVu Sans Mono", "Liberation Mono", monospace';
				biosCtx.textAlign = 'center';
				biosCtx.textBaseline = 'top';
				if (splashErrorText) {
					biosCtx.fillStyle = '#ff6b6b';
					const errLines = wrapBiosLines(biosCtx, splashErrorText, W - 48, 6);
					errLines.forEach((line, idx) => biosCtx.fillText(line, W / 2, barY + 18 + idx * 17));
				} else if (splashDownloadPct >= 0 && splashDownloadPct < 100) {
					biosCtx.fillStyle = '#9aa8b4';
					const statusMsg = splashStatusText || `Loading disk image... ${splashDownloadPct}%`;
					const statusLines = wrapBiosLines(biosCtx, statusMsg, W - 48, 4);
					statusLines.forEach((line, idx) => biosCtx.fillText(line, W / 2, barY + 18 + idx * 17));
				}
			};

			const focusVmDisplay = (): void => {
				if (closed || childDialogs.hasOpen() || isWindowInteractivelyMovingOrResizing(windowHandle.element)) return;
				if (runtimeMenubar?.isOpen() || miniMenubar?.isOpen()) return;
				if (typeof session.focus === 'function') session.focus();
				else screenEl.focus({ preventScroll: true });
				session.setFocused(true);
				session.setKeyboardEnabled(true);
				session.setMouseEnabled(true);
			};

			const finishSplash = (): void => {
				if (closed || splashPhase === 'hidden') return;
				stopSplashAnim();
				if (restoreOverlayActive) {
					hideRestoreOverlay();
				} else if (!osBootSplash) {
					startPreBootCover();
				}
				splashPhase = 'hidden';
				biosOverlay.hidden = true;
				syncPostRevealGuestDisplay();
				focusVmDisplay();
			};

			const maybeDismissSplash = (): void => {
				if (closed) return;
				if (restoreOverlayActive && emulatorReady) {
					hideRestoreOverlay();
					splashPhase = 'hidden';
					biosOverlay.hidden = true;
					syncPostRevealGuestDisplay();
					focusVmDisplay();
					return;
				}
				if (splashPhase !== 'splash') return;
				if (splashMinElapsed && emulatorReady) {
					finishSplash();
				}
			};

			const startBiosSplash = (opts?: { resuming?: boolean; holdTelemetry?: boolean }): void => {
				if (splashMinTimer) window.clearTimeout(splashMinTimer);
				if (guestResizeHintTimer) {
					window.clearTimeout(guestResizeHintTimer);
					guestResizeHintTimer = 0;
				}
				pendingHintTarget = null;
				if (nativeWinViewportSyncTimer) {
					window.clearTimeout(nativeWinViewportSyncTimer);
					nativeWinViewportSyncTimer = 0;
				}
				pendingNativeWinResize = null;
				clearPendingGuestResize();
				if (adjustWindowRaf) window.cancelAnimationFrame(adjustWindowRaf);
				stopSplashAnim();
				hideRestoreOverlay();
				if (osBootSplash) {
					hidePreBootCover();
					splashPhase = 'hidden';
					splashMinElapsed = true;
					emulatorReady = false;
					splashStatusText = '';
					splashErrorText = '';
					splashDownloadPct = -1;
					biosOverlay.hidden = true;
					bootProgressStatusText = opts?.resuming ? 'Resuming...' : 'Starting up...';
					osBootSplashShownAt = performance.now();
					clearOsSplashMinHideTimer();
					osBootSplash.setSuspendMode(false);
					osBootSplash.setResumeMode(Boolean(opts?.resuming));
					osBootSplash.show();
					adjustWindowSize(true, opts?.resuming && launchAlignedTarget ? launchAlignedTarget : { width: 640, height: 480 });
					if (opts?.holdTelemetry !== false) {
						syncBootTelemetry(true);
						startOsSplashRevealTimer();
					} else {
						syncBootTelemetry(false);
						stopOsSplashRevealTimer();
					}
					return;
				}
				hidePreBootCover();
				splashPhase = 'splash';
				splashMinElapsed = true;
				emulatorReady = false;
				splashStatusText = '';
				splashErrorText = '';
				splashDownloadPct = -1;
				splashStartMs = performance.now();
				bootMenuNotice = '';
				biosOverlay.hidden = false;
				// start the fill at the old 8% floor, then let the transition run from there
				setBiosBar(0.08, 0);
				void biosBarFill.offsetWidth;
				renderBiosCanvas();
				maybeDismissSplash();
			};

			const openBootMenu = (): void => {
				if (splashMinTimer) {
					window.clearTimeout(splashMinTimer);
					splashMinTimer = 0;
				}
				stopSplashAnim();
				stopOsSplashRevealTimer();
				syncBootTelemetry(false);
				hidePreBootCover();
				osBootSplash?.hideImmediate();
				splashPhase = 'bootmenu';
				bootMenuSelectedIndex = 0;
				bootMenuNotice = '';
				biosOverlay.hidden = false;
				renderBiosCanvas();
			};

			const selectBootOption = (opt: (typeof bootMenuOptions)[number]): void => {
				if (!opt.dev) {
					splashMinElapsed = true;
					if (emulatorReady || session.isRunning()) {
						finishSplash();
					} else {
						splashPhase = 'splash';
						renderBiosCanvas();
					}
					return;
				}
				if (opt.dev === 'lan') {
					bootMenuNotice = 'PXE-E53: No boot filename received. Press 1-3 or b to continue.';
					renderBiosCanvas();
					showStatus('LAN boot: no PXE boot server configured');
					return;
				}
				const rest = vm.bootOrder.filter((d) => d !== opt.dev);
				const nextOrder: ('fda' | 'cdrom' | 'hda')[] = [opt.dev, ...rest];
				vm = { ...vm, bootOrder: nextOrder };
				vibeBoxStore.upsertVm(vm);
				showStatus(`Boot order updated: ${nextOrder.join(' > ')}`);
				void restartWithCurrentConfig(true);
			};

			// Allow clicking boot menu rows directly on the 640x480 VGA canvas
			biosCanvas.addEventListener('click', (ev) => {
				if (splashPhase !== 'bootmenu') {
					focusVmDisplay();
					return;
				}
				const rect = biosCanvas.getBoundingClientRect();
				if (rect.width <= 0 || rect.height <= 0) return;
				const scale = Math.min(rect.width / 640, rect.height / 480);
				const offsetY = (rect.height - 480 * scale) / 2;
				const canvasY = (ev.clientY - rect.top - offsetY) / scale;
				const listStartY = 122;
				const rowHeight = 28;
				for (let i = 0; i < bootMenuOptions.length; i++) {
					const y = listStartY + i * rowHeight + (i === 4 ? 14 : 0);
					if (canvasY >= y - 6 && canvasY <= y + 20) {
						bootMenuSelectedIndex = i;
						renderBiosCanvas();
						selectBootOption(bootMenuOptions[i]);
						return;
					}
				}
			});

			// Real VirtualBox dims/desaturates the guest screen when paused or while Close Virtual Machine dialog is open
			const syncPauseOverlay = (): void => {
				const paused = !closeDialogOpen && session.isPaused();
				screenEl.style.filter = '';
				biosOverlay.style.filter = '';
				screenEl.classList.toggle('vibebox-close-dimmed', closeDialogOpen);
				screenEl.classList.toggle('vibebox-paused-dimmed', paused);
				biosOverlay.classList.toggle('vibebox-close-dimmed', closeDialogOpen);
				restoreOverlay.classList.toggle('vibebox-close-dimmed', closeDialogOpen);
				osBootSplash?.element.classList.toggle('vibebox-close-dimmed', closeDialogOpen);
			};

			// Authentic VirtualBox 7.x UIMiniToolBar for Full-screen and Seamless Modes
			let miniToolbarPinned = false;
			let showMiniToolbarEnabled = true;
			let miniToolbarPosition: 'top' | 'bottom' = 'top';
			let runtimeMenubar: VBoxMenubar | null = null;
			let miniMenubar: VBoxMenubar | null = null;

			const fsToolbarWrap = document.createElement('div');
			fsToolbarWrap.className = 'vibebox-mini-toolbar-wrap is-top';
			fsToolbarWrap.hidden = true;

			const fsToolbar = document.createElement('div');
			fsToolbar.className = 'vibebox-mini-toolbar';

			const makeMiniIconBtn = (
				svgMarkup: string,
				title: string,
				onClick: () => void,
				extraClass = ''
			): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = extraClass ? `vibebox-mini-icon-btn ${extraClass}` : 'vibebox-mini-icon-btn';
				btn.title = title;
				btn.setAttribute('aria-label', title);
				btn.innerHTML = svgMarkup;
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					onClick();
				});
				return btn;
			};

			const PIN_SVG =
				'<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
				'<path d="M5.5 2.5h5v1.5l-1 1v3l1.5 1.5V11H8.75v3.5h-1.5V11H5V9.5L6.5 8V5l-1-1V2.5z" fill="currentColor"/>' +
				'</svg>';
			const MINIMIZE_SVG =
				'<svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">' +
				'<rect x="2" y="8.5" width="8" height="1.5" fill="currentColor"/>' +
				'</svg>';
			const RESTORE_SVG =
				'<svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">' +
				'<path d="M4 2h6v6H8.5V3.5H4V2zm-2 2h6v6H2V4zm1.5 1.5v3h3v-3h-3z" fill="currentColor"/>' +
				'</svg>';
			const CLOSE_SVG =
				'<svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">' +
				'<path d="M2.6 2.6l6.8 6.8M9.4 2.6l-6.8 6.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"/>' +
				'</svg>';

			const syncMiniToolbarPin = (): void => {
				fsToolbarWrap.classList.toggle('is-pinned', miniToolbarPinned);
				miniPinBtn.classList.toggle('is-pinned', miniToolbarPinned);
				miniPinBtn.setAttribute('aria-pressed', miniToolbarPinned ? 'true' : 'false');
				miniPinBtn.title = miniToolbarPinned
					? 'Auto-hide Mini ToolBar'
					: 'Pin Mini ToolBar';
			};

			const miniPinBtn = makeMiniIconBtn(
				PIN_SVG,
				'Pin Mini ToolBar',
				() => {
					miniToolbarPinned = !miniToolbarPinned;
					syncMiniToolbarPin();
				},
				'vibebox-mini-pin-btn'
			);
			syncMiniToolbarPin();

			const miniMenuHost = document.createElement('div');
			miniMenuHost.className = 'vibebox-mini-menu-host';

			const fsVmName = document.createElement('span');
			fsVmName.className = 'vibebox-mini-vm-name';
			fsVmName.textContent = cleanVmDisplayName(vm.name);

			// Full-bleed Seamless Mode renders the guest desktop at native resolution without
			// chroma-key wallpaper tearing so the guest wallpaper, taskbar, and apps stay intact.
			const seamlessCompositor = new SeamlessCompositor({
				tolerance: 30,
				taskbarHeightPx: getSeamlessTaskbarHeightPx(vm.osFamily, `${vm.id} ${vm.name}`),
				mode: 'full',
				useFloodFill: false,
			});

			const miniWinActions = document.createElement('div');
			miniWinActions.className = 'vibebox-mini-win-actions';

			const miniMinimizeBtn = makeMiniIconBtn(
				MINIMIZE_SVG,
				'Minimize',
				() => {
					windowHandle.minimize();
				}
			);

			const miniRestoreBtn = makeMiniIconBtn(
				RESTORE_SVG,
				'Restore',
				() => {
					if (fullscreenMode) applyFullscreenMode(false);
					else if (seamlessMode) applySeamlessMode(false);
				}
			);

			const miniCloseBtn = makeMiniIconBtn(
				CLOSE_SVG,
				'Close',
				() => openCloseVmDialog(),
				'vibebox-mini-close-btn'
			);

			miniWinActions.append(miniMinimizeBtn, miniRestoreBtn, miniCloseBtn);

			const syncMiniToolbarLayout = (): void => {
				if (fsToolbarWrap.hidden) return;
				fsToolbarWrap.classList.toggle('is-top', miniToolbarPosition === 'top');
				fsToolbarWrap.classList.toggle('is-bottom', miniToolbarPosition === 'bottom');
				const inTrueFullscreen =
					document.fullscreenElement === mainWin.element ||
					Boolean(document.fullscreenElement && mainWin.element.contains(document.fullscreenElement));
				const isNativeShell =
					document.getElementById('vibeos-root')?.dataset.nativeShell === 'native';
				if (miniToolbarPosition === 'top' && !inTrueFullscreen && !isNativeShell) {
					const vpTop = viewport.getBoundingClientRect().top;
					const clearance = vpTop < 26 ? Math.ceil(26 - vpTop) : 0;
					fsToolbarWrap.style.top = clearance > 0 ? `${clearance}px` : '';
				} else {
					fsToolbarWrap.style.top = '';
				}
				miniRestoreBtn.title = seamlessMode
					? `Restore window (exit Seamless Mode, ${hostKeyLabel(vm.hostKey)}+L)`
					: `Restore window (exit Full-screen Mode, ${hostKeyLabel(vm.hostKey)}+F)`;
			};

			fsToolbar.addEventListener('pointerdown', (ev) => {
				ev.stopPropagation();
			});
			fsToolbar.addEventListener('click', (ev) => {
				ev.stopPropagation();
			});
			fsToolbar.append(miniPinBtn, miniMenuHost, fsVmName, miniWinActions);
			fsToolbarWrap.appendChild(fsToolbar);

			if (osBootSplash) {
				osBootSplash.element.style.cursor = 'inherit';
				osBootSplash.element.style.pointerEvents = 'none';
			}

			viewport.append(
				screenEl,
				preBootCover,
				biosOverlay,
				...(osBootSplash ? [osBootSplash.element] : []),
				restoreOverlay,
				fsToolbarWrap
			);

			// Keyboard Input Bar (Soft Keyboard)
			const keybarEl = document.createElement('div');
			keybarEl.className = 'vibebox-keybar';
			keybarEl.hidden = true;

			const keyInput = document.createElement('input');
			keyInput.type = 'text';
			keyInput.className = 'vqt-lineedit vibebox-keybar-input';
			keyInput.placeholder = 'Type text to send to guest...';

			const keySendBtn = document.createElement('button');
			keySendBtn.type = 'button';
			keySendBtn.className = 'vqt-pushbutton';
			keySendBtn.textContent = 'Send';

			const keyCadBtn = document.createElement('button');
			keyCadBtn.type = 'button';
			keyCadBtn.className = 'vqt-pushbutton';
			keyCadBtn.textContent = 'Ctrl+Alt+Del';

			const keyCloseBtn = document.createElement('button');
			keyCloseBtn.type = 'button';
			keyCloseBtn.className = 'vqt-pushbutton';
			keyCloseBtn.textContent = 'Hide';

			const sendKeybarText = async (): Promise<void> => {
				const text = keyInput.value;
				if (!text) return;
				keyInput.value = '';
				try {
					await session.sendText(text);
					showStatus('Sent text to guest');
				} catch (error) {
					showStatus(`Keyboard input failed: ${String(error)}`);
				}
			};

			keyInput.addEventListener('keydown', (ev) => {
				ev.stopPropagation();
				if (ev.key === 'Enter') {
					ev.preventDefault();
					void sendKeybarText();
				}
			});
			keySendBtn.addEventListener('click', () => void sendKeybarText());
			keyCadBtn.addEventListener('click', () => {
				void session.sendCtrlAltDel();
				focusVmDisplay();
				showStatus('Sent Ctrl+Alt+Del');
			});
			keyCloseBtn.addEventListener('click', () => {
				keybarOpen = false;
				keybarEl.hidden = true;
			});
			keybarEl.append(keyInput, keySendBtn, keyCadBtn, keyCloseBtn);

			centralWrap.append(viewport, keybarEl);

			const perfOverlay = createPerfOverlay(
				viewport,
				() => {
					const stats = session.getStats();
					const native = session.getNativeDisplaySize();
					const resolution = `${native.width}x${native.height}`;
					const processes = listLiveWin32Processes();
					const audioActive = vm.audioEnabled && !session.isAudioMuted();
					const stateLabel = stateTitleTag(vibeBoxStore.getState(vmId));

					if (session instanceof VibeDosSession) {
						const gpuInfo = session.getGpuInfo();
						const gpuBackend = gpuInfo
							? gpuInfo.backend === 'webgpu'
								? 'WebGPU'
								: gpuInfo.backend === 'webgl2'
									? 'WebGL2'
									: '2D Canvas'
							: '2D Canvas';
						return {
							hostFps: gpuInfo?.uploadsPerSec ?? null,
							guestFrames: session.getGuestFrameCounter(),
							instructions: session.getInstructionCounter(),
							net: session.getNetCounters(),
							vmName: cleanVmDisplayName(vm.name),
							engineLabel: activeNativeEngineLabel(session) ?? 'vibeDOS Native',
							stateLabel,
							paused: stats.paused,
							uptimeMs: stats.uptimeMs,
							guestRamMb: stats.memoryMb,
							vramMb: vm.vgaMemoryMb,
							cpuCount: stats.cpuCount ?? vm.cpuCount ?? 1,
							gpuBackend,
							diskReads: stats.diskReads,
							diskWrites: stats.diskWrites,
							audioActive,
							resolution,
							processes,
						};
					}
					if (session instanceof VibeNativeWinSession) {
						return {
							hostFps: stats.paused ? 0 : session.getHostFps(),
							guestFrames: session.getPaintedFrames(),
							instructions: 0,
							net: {
								framesFromGuest: 0,
								framesToGuest: 0,
								bytesFromGuest: 0,
								bytesToGuest: 0,
								tcpActive: 0,
								relayLatencyMs: 0,
							},
							vmName: cleanVmDisplayName(vm.name),
							engineLabel: 'vibeDOS Native',
							stateLabel,
							paused: stats.paused,
							uptimeMs: stats.uptimeMs,
							guestRamMb: stats.memoryMb,
							vramMb: vm.vgaMemoryMb,
							cpuCount: stats.cpuCount ?? vm.cpuCount ?? 1,
							gpuBackend: 'vibe-win DWM',
							diskReads: 0,
							diskWrites: 0,
							audioActive,
							resolution,
							processes,
						};
					}
					const activeEng = String(
						asEngineSwitchable(session)?.getActiveEngine() ??
							(session instanceof VibeRustSession ? session.getActiveEngine() : '')
					);
					if (session instanceof VibeRustSession && (activeEng === 'rust' || activeEng === 'kvm' || activeEng === 'native')) {
						const renderStats = session.getRenderStats() as ReturnType<VibeRustSession['getRenderStats']> & {
							mips?: number;
							consumers?: Array<{ name: string; kind: string; pidTid: string; cpuPct: number; memMb: number; load: number }>;
						};
						const resolvedProcesses =
							processes.length > 0 || !renderStats.consumers?.length
								? processes
								: renderStats.consumers.map((c, idx) => ({
										pid: Number.parseInt(c.pidTid, 10) || idx + 1,
										imageName: c.name,
										windowTitle: c.kind,
										workingSetBytes: Math.round(Math.max(0, c.memMb) * 1024 * 1024),
										cpuMs: Math.round(Math.max(0, c.cpuPct) * 10),
										state: (c.cpuPct > 0.5 ? 'RUN' : 'IDLE') as 'RUN' | 'IDLE',
								  }));
						return {
							hostFps: renderStats.hostFps,
							guestFrames: session.getPaintedFrames(),
							instructions: session.getInstructionCounter(),
							net: {
								framesFromGuest: stats.net.txPackets,
								framesToGuest: stats.net.rxPackets,
								bytesFromGuest: stats.net.txBytes,
								bytesToGuest: stats.net.rxBytes,
								tcpActive: 0,
								relayLatencyMs: 0,
							},
							vmName: cleanVmDisplayName(vm.name),
							engineLabel: activeNativeEngineLabel(session) ?? 'vibeDOS Native',
							stateLabel,
							paused: stats.paused,
							uptimeMs: stats.uptimeMs,
							guestRamMb: stats.memoryMb,
							vramMb: vm.vgaMemoryMb,
							cpuCount: stats.cpuCount ?? vm.cpuCount ?? 1,
							renderTimeMs: renderStats.paintMs,
							tilesPerFrame: renderStats.tilesPerFrame,
							guestWindows: renderStats.guestWindows,
							gpuBackend: activeEng === 'kvm' ? 'KVM + Tile 2D' : 'Tile 2D',
							diskReads: stats.diskReads,
							diskWrites: stats.diskWrites,
							streamedBytes: renderStats.streamedBytes,
							audioActive,
							resolution,
							processes: resolvedProcesses,
						};
					}
					if (session instanceof WinCe100Session) {
						const cePerf = session.getPerfStats();
						return {
							hostFps: stats.paused ? 0 : cePerf.hostFps,
							guestFrames: cePerf.paintedFrames,
							instructions: cePerf.instructions,
							net: {
								framesFromGuest: stats.net.txPackets,
								framesToGuest: stats.net.rxPackets,
								bytesFromGuest: stats.net.txBytes,
								bytesToGuest: stats.net.rxBytes,
								tcpActive: 0,
								relayLatencyMs: 0,
							},
							vmName: cleanVmDisplayName(vm.name),
							engineLabel: 'X86HleKernel (CE 1.0)',
							stateLabel,
							paused: stats.paused,
							uptimeMs: stats.uptimeMs,
							guestRamMb: cePerf.memoryMb,
							vramMb: vm.vgaMemoryMb,
							cpuCount: 1,
							gpuBackend: 'Win32 GDI HTML',
							diskReads: 0,
							diskWrites: 0,
							audioActive,
							resolution,
							processes: cePerf.processes.length > 0 ? cePerf.processes : processes,
						};
					}
					return null;
				},
				{
					vmName: cleanVmDisplayName(vm.name),
					engineLabel: activeNativeEngineLabel(session) ?? 'vibeDOS Native',
					...(session instanceof WinCe100Session ? { defaultExpanded: false } : {}),
					onTogglePause: () => togglePause(),
					onClose: () => {
						setPerfOverlayEnabled(false);
						perfOverlay.setEnabled(false);
						syncPerfLed();
					},
				}
			);
			let syncPerfLed = (): void => {};
			perfOverlay.setEnabled(session instanceof WinCe100Session ? false : isPerfOverlayEnabled());
			const togglePerfOverlay = (): void => {
				const next = !perfOverlay.isEnabled();
				setPerfOverlayEnabled(next);
				perfOverlay.setEnabled(next);
				syncPerfLed();
			};
			let latestProfileSnap: import('./devtoolsProfiler').ProfilerSnapshot | null = null;
			let latestDebuggerSnap: import('./devtoolsProfiler').DebuggerSnapshot | null = null;
			let attachedProfilerSession: VibeRustSession | null = null;
			const ensureProfilerListener = (): VibeRustSession | null => {
				if (!(session instanceof VibeRustSession)) return null;
				if (attachedProfilerSession !== session) {
					if (typeof attachedProfilerSession?.onProfilerData === 'function') {
						attachedProfilerSession.onProfilerData(null);
					}
					attachedProfilerSession = session;
					if (typeof session.onProfilerData === 'function') {
						session.onProfilerData((data) => {
							if (data.profileJson) {
								try {
									latestProfileSnap = JSON.parse(data.profileJson) as import('./devtoolsProfiler').ProfilerSnapshot;
								} catch {
									// ignore malformed snapshot chunk
								}
							}
							if (data.debuggerJson) {
								try {
									latestDebuggerSnap = JSON.parse(data.debuggerJson) as import('./devtoolsProfiler').DebuggerSnapshot;
								} catch {
									// ignore malformed debugger chunk
								}
							}
						});
					}
				}
				return session;
			};
			const devtoolsProfiler = createDevToolsProfiler(
				centralWrap,
				{
					getFallbackStats: () => {
						if (!session) return null;
						if (session instanceof VibeRustSession) {
							const rs = session.getRenderStats() as ReturnType<VibeRustSession['getRenderStats']> & { mips?: number };
							return {
								mips: rs.render?.mips ?? rs.mips ?? 0,
								fps: rs.hostFps ?? 0,
								totalInstructions: session.getInstructionCounter(),
								halted: false,
								convertMs: rs.render?.convertMs ?? rs.paintMs ?? 0,
								tiles: rs.render?.tiles ?? rs.tilesPerFrame ?? 0,
								engineLabel: activeNativeEngineLabel(session) ?? 'vibeDOS RS',
							};
						}
						return {
							mips: 0,
							fps: 0,
							totalInstructions: session.getInstructionCounter?.() ?? 0,
							halted: false,
							convertMs: 0,
							tiles: 0,
							engineLabel: activeNativeEngineLabel(session) ?? 'vibeDOS',
						};
					},
					getProfile: () => {
						const rs = ensureProfilerListener();
						if (rs) rs.requestProfilerPoll(false, null);
						return latestProfileSnap;
					},
					getDebugger: (memAddr?: number) => {
						const rs = ensureProfilerListener();
						if (rs) rs.requestProfilerPoll(true, memAddr ?? null);
						return latestDebuggerSnap;
					},
					setEnabled: (enabled: boolean) => {
						const rs = ensureProfilerListener();
						if (rs && typeof rs.setProfilerEnabled === 'function') rs.setProfilerEnabled(enabled);
					},
					setRecording: (recording: boolean) => {
						const rs = ensureProfilerListener();
						if (rs && typeof rs.setProfilerRecording === 'function') rs.setProfilerRecording(recording);
					},
					reset: () => {
						latestProfileSnap = null;
						latestDebuggerSnap = null;
						const rs = ensureProfilerListener();
						if (rs && typeof rs.resetProfiler === 'function') rs.resetProfiler();
					},
					scanModules: () => {
						const rs = ensureProfilerListener();
						if (rs && typeof rs.scanProfilerModules === 'function') rs.scanProfilerModules();
					},
					togglePause: () => {
						const rs = ensureProfilerListener();
						if (rs && typeof rs.setProfilerPaused === 'function' && typeof rs.isProfilerPaused === 'function') {
							rs.setProfilerPaused(!rs.isProfilerPaused());
						} else {
							togglePause();
						}
					},
					addBreakpoint: (addr: number) => {
						const rs = ensureProfilerListener();
						if (rs && typeof rs.addProfilerBreakpoint === 'function') rs.addProfilerBreakpoint(addr);
					},
					removeBreakpoint: (addr: number) => {
						const rs = ensureProfilerListener();
						if (rs && typeof rs.removeProfilerBreakpoint === 'function') rs.removeProfilerBreakpoint(addr);
					},
					clearBreakpoints: () => {
						const rs = ensureProfilerListener();
						if (rs && typeof rs.clearProfilerBreakpoints === 'function') rs.clearProfilerBreakpoints();
					},
				},
				{ vmName: cleanVmDisplayName(vm.name) }
			);
			const toggleDevTools = (): void => {
				devtoolsProfiler.toggle();
			};

			// View Modes & Fit-to-Window scaling (works for both VGA canvas and isolated runner iframe)
			let syncSeamlessCanvasRect = (): void => {};
			let guestResizeHintTimer = 0;
			let pendingHintTarget: { w: number; h: number; immediate?: boolean } | null = null;
			let lastGuestResizeW = 0;
			let lastGuestResizeH = 0;
			const guestResizeGuard = new GuestResizeLoopGuard();
			let lastAdjustClamped = false;
			let nativeWinViewportSyncTimer = 0;
			let pendingNativeWinResize: { w: number; h: number } | null = null;
			let pendingGuestResize: {
				targetW: number;
				targetH: number;
				prevW: number;
				prevH: number;
				explicit: boolean;
			} | null = null;
			let pendingGuestResizeTimer = 0;

			const clearPendingGuestResize = (): void => {
				pendingGuestResize = null;
				if (pendingGuestResizeTimer) {
					window.clearTimeout(pendingGuestResizeTimer);
					pendingGuestResizeTimer = 0;
				}
			};

			const dynamicGuestResize = supportsDynamicGuestResize;
			let launchAlignedTarget: { width: number; height: number } | null =
				session instanceof VibeNativeWinSession
					? null
					: { width: initBounds.alignedGuestWidth, height: initBounds.alignedGuestHeight };
			let preRevealResizeWaiter: (() => void) | null = null;
			let preRevealResizeTimer = 0;
			let preRevealResizeDone = false;

			const clearPreRevealResizeGate = (): void => {
				preRevealResizeWaiter = null;
				if (preRevealResizeTimer) {
					window.clearTimeout(preRevealResizeTimer);
					preRevealResizeTimer = 0;
				}
			};

			const measureWindowChrome = (): { chromeW: number; chromeH: number } => {
				const winEl = windowHandle.element;
				const winRect = winEl.getBoundingClientRect();
				const vpRect = viewport.getBoundingClientRect();
				if (winRect.width > 0 && vpRect.width > 0 && winRect.height > 0 && vpRect.height > 0) {
					return {
						chromeW: Math.max(0, Math.round(winRect.width - vpRect.width)),
						chromeH: Math.max(0, Math.round(winRect.height - vpRect.height)),
					};
				}
				const titleEl = winEl.querySelector<HTMLElement>('.vo-titlebar');
				const titleH = titleEl ? titleEl.getBoundingClientRect().height || titleEl.offsetHeight : 30;
				const menuH = menubar.element.hidden
					? 0
					: menubar.element.getBoundingClientRect().height || menubar.element.offsetHeight || 24;
				const statusH = statusBar.element.hidden
					? 0
					: statusBar.element.getBoundingClientRect().height || statusBar.element.offsetHeight || 24;
				const keybarH = keybarEl.hidden
					? 0
					: keybarEl.getBoundingClientRect().height || keybarEl.offsetHeight || 34;
				return {
					chromeW:
						winEl.offsetWidth > 0 && viewport.clientWidth > 0
							? Math.max(0, winEl.offsetWidth - viewport.clientWidth)
							: initChromeW,
					chromeH:
						winEl.offsetHeight > 0 && viewport.clientHeight > 0
							? Math.max(0, winEl.offsetHeight - viewport.clientHeight)
							: Math.round(titleH + menuH + statusH + keybarH + 2),
				};
			};

			const snapBoundsToGuestSize = (
				guestW: number,
				guestH: number,
				useBootWorkarea: boolean,
				alignForDynamic: boolean
			): { width: number; height: number } => {
				const winEl = windowHandle.element;
				const { chromeW, chromeH } = measureWindowChrome();
				const work = getDesktopWorkarea();
				const targetWork = useBootWorkarea ? getWindowedBootWorkarea(work) : work;
				const nativeHost = isVibeNativeHost();
				const parsedLeft = Number.parseFloat(winEl.style.left);
				const parsedTop = Number.parseFloat(winEl.style.top);
				const currentLeft = useBootWorkarea
					? undefined
					: nativeHost
						? work.left
						: Number.isFinite(parsedLeft)
							? parsedLeft
							: winEl.offsetLeft;
				const currentTop = useBootWorkarea
					? undefined
					: nativeHost
						? work.top
						: Number.isFinite(parsedTop)
							? parsedTop
							: winEl.offsetTop;
				const bounds = computeAlignedLaunchBounds({
					guestWidth: guestW,
					guestHeight: guestH,
					chromeWidth: chromeW,
					chromeHeight: chromeH,
					workarea: targetWork,
					dynamicResize: alignForDynamic,
					margin: 0,
					minWidth: 420,
					minHeight: 320,
					currentLeft,
					currentTop,
					cascadeOffset: useBootWorkarea ? cascadeOffset : 0,
				});
				if (!windowHandle.isMaximized() && !fullscreenMode && !seamlessMode && !isWindowInteractivelyMovingOrResizing(winEl)) {
					const needsOuterResize =
						winEl.offsetWidth !== bounds.outerWidth ||
						winEl.offsetHeight !== bounds.outerHeight ||
						viewport.clientWidth !== bounds.alignedGuestWidth ||
						viewport.clientHeight !== bounds.alignedGuestHeight;
					if (needsOuterResize) {
						adjustingWindowSize = true;
						if (nativeHost) {
							windowHandle.setSize(bounds.outerWidth, bounds.outerHeight);
						} else {
							windowHandle.setBounds(bounds.left, bounds.top, bounds.outerWidth, bounds.outerHeight);
						}
						lastObservedVpW = viewport.clientWidth;
						lastObservedVpH = viewport.clientHeight;
						if (winEl.offsetWidth > 0 && winEl.offsetHeight > 0) {
							lastObservedWinW = winEl.offsetWidth;
							lastObservedWinH = winEl.offsetHeight;
						}
						if (adjustWindowRaf) window.cancelAnimationFrame(adjustWindowRaf);
						adjustWindowRaf = window.requestAnimationFrame(() => {
							adjustWindowRaf = 0;
							adjustingWindowSize = false;
							if (!closed) {
								lastObservedVpW = viewport.clientWidth;
								lastObservedVpH = viewport.clientHeight;
								if (winEl.offsetWidth > 0 && winEl.offsetHeight > 0) {
									lastObservedWinW = winEl.offsetWidth;
									lastObservedWinH = winEl.offsetHeight;
								}
							}
						});
					}
				}
				return { width: bounds.alignedGuestWidth, height: bounds.alignedGuestHeight };
			};

			const snapLaunchBoundsToMeasuredChrome = (): void => {
				if (closed || userResizedWindow || windowHandle.isMaximized() || fullscreenMode || seamlessMode) return;
				if (session instanceof VibeNativeWinSession) return;
				const { chromeW, chromeH } = measureWindowChrome();
				// Skip redundant outer resize if measured chrome already matches the initial estimate
				// and the viewport already matches the aligned launch target.
				if (
					launchAlignedTarget &&
					chromeW === initChromeW &&
					chromeH === initChromeH &&
					viewport.clientWidth === launchAlignedTarget.width &&
					viewport.clientHeight === launchAlignedTarget.height
				) {
					return;
				}
				const snapped = snapBoundsToGuestSize(initGuest.width, initGuest.height, true, dynamicGuestResize);
				launchAlignedTarget = snapped;
			};

			const runPreRevealResizeGate = (onComplete: () => void): void => {
				clearPreRevealResizeGate();
				if (closed) return;
				if (
					preRevealResizeDone ||
					session instanceof VibeNativeWinSession ||
					fullscreenMode ||
					seamlessMode ||
					scaledMode ||
					!autoResizeGuest
				) {
					onComplete();
					return;
				}
				preRevealResizeDone = true;
				const snappedTarget = userResizedWindow
					? computeGuestAutoResizeTarget(viewport.clientWidth, viewport.clientHeight) ?? {
							width: initBounds.alignedGuestWidth,
							height: initBounds.alignedGuestHeight,
						}
					: snapBoundsToGuestSize(initGuest.width, initGuest.height, true, dynamicGuestResize);
				launchAlignedTarget = snappedTarget;
				const nativeBefore = session.getNativeDisplaySize();
				const finishGate = (): void => {
					clearPreRevealResizeGate();
					if (closed) return;
					const actual = session.getNativeDisplaySize();
					const matchesTarget = actual.width === snappedTarget.width && actual.height === snappedTarget.height;
					if (
						!userResizedWindow &&
						actual.isGraphical &&
						!(actual.width === 720 && actual.height === 400) &&
						(!dynamicGuestResize || matchesTarget) &&
						(actual.width !== viewport.clientWidth || actual.height !== viewport.clientHeight)
					) {
						snapBoundsToGuestSize(actual.width, actual.height, false, false);
					}
					applyDisplayScale(true);
					if (preBootCoverActive) {
						checkPreBootCoverReveal();
					}
					onComplete();
				};
				if (!dynamicGuestResize) {
					finishGate();
					return;
				}
				if (nativeBefore.width === snappedTarget.width && nativeBefore.height === snappedTarget.height) {
					finishGate();
					return;
				}
				// Fire guest resize while the splash/restore overlay is still visible so the reveal
				// lands directly at the aligned resolution with zero visible snap or crop.
				lastGuestResizeW = snappedTarget.width;
				lastGuestResizeH = snappedTarget.height;
				lastGuestResizeAt = performance.now();
				guestResizeGuard.recordRequest(snappedTarget.width, snappedTarget.height, lastGuestResizeAt, false);
				pendingGuestResize = {
					targetW: snappedTarget.width,
					targetH: snappedTarget.height,
					prevW: nativeBefore.width,
					prevH: nativeBefore.height,
					explicit: false,
				};
				const matchesResizeTarget = (cur: { width: number; height: number; isGraphical: boolean }): boolean => {
					if (!cur.isGraphical || (cur.width === 720 && cur.height === 400)) return false;
					if (cur.width === snappedTarget.width && cur.height === snappedTarget.height) return true;
					const changedFromPrev = cur.width !== nativeBefore.width || cur.height !== nativeBefore.height;
					return (
						changedFromPrev &&
						cur.width <= snappedTarget.width &&
						cur.height <= snappedTarget.height &&
						snappedTarget.width - cur.width <= 8 &&
						snappedTarget.height - cur.height <= 4
					);
				};
				// Install waiter before dispatching requestGuestResize so a synchronous onScreenSize is not missed.
				preRevealResizeWaiter = () => {
					const cur = session.getNativeDisplaySize();
					if (matchesResizeTarget(cur)) {
						clearPendingGuestResize();
						finishGate();
					}
				};
				preRevealResizeTimer = window.setTimeout(() => {
					finishGate();
				}, PRE_REVEAL_RESIZE_TIMEOUT_MS);
				session.requestGuestResize?.(snappedTarget.width, snappedTarget.height);
			};

			let lastGuestResizeAt = 0;
			let failedGuestResizeKey = '';
			let failedGuestResizeCount = 0;
			let failedGuestResizeAt = 0;
			const flushGuestResizeHint = (): void => {
				guestResizeHintTimer = 0;
				if (closed || !pendingHintTarget) return;
				if (isWindowInteractivelyMovingOrResizing(windowHandle.element)) return;
				const { w: targetW, h: targetH, immediate } = pendingHintTarget;
				pendingHintTarget = null;
				const cur = session.getNativeDisplaySize();
				if (cur.width === targetW && cur.height === targetH) {
					failedGuestResizeKey = '';
					failedGuestResizeCount = 0;
					lastGuestResizeW = targetW;
					lastGuestResizeH = targetH;
					return;
				}
				// Do not send a duplicate mode-set when this exact target is already in flight.
				if (
					pendingGuestResize &&
					pendingGuestResize.targetW === targetW &&
					pendingGuestResize.targetH === targetH
				) {
					return;
				}
				lastGuestResizeW = targetW;
				lastGuestResizeH = targetH;
				lastGuestResizeAt = performance.now();
				guestResizeGuard.recordRequest(targetW, targetH, lastGuestResizeAt, false);
				clearPendingGuestResize();
				pendingGuestResize = {
					targetW,
					targetH,
					prevW: cur.width,
					prevH: cur.height,
					explicit: false,
				};
				pendingGuestResizeTimer = window.setTimeout(() => {
					pendingGuestResizeTimer = 0;
					if (closed || !pendingGuestResize) return;
					const failedTargetW = pendingGuestResize.targetW;
					const failedTargetH = pendingGuestResize.targetH;
					const failedKey = `${failedTargetW}x${failedTargetH}`;
					if (failedGuestResizeKey === failedKey) {
						failedGuestResizeCount += 1;
					} else {
						failedGuestResizeKey = failedKey;
						failedGuestResizeCount = 1;
					}
					failedGuestResizeAt = performance.now();
					guestResizeGuard.recordFailure(failedTargetW, failedTargetH, failedGuestResizeAt);
					pendingGuestResize = null;
					const actual = session.getNativeDisplaySize();
					if (
						actual.isGraphical &&
						!(actual.width === 720 && actual.height === 400) &&
						!guestResizeGuard.matchesTarget(actual.width, actual.height, failedTargetW, failedTargetH) &&
						shouldSyncOuterWindowOnGuestResize({
							dynamicGuestResize,
							autoResizeGuest,
							userResizedWindow,
							maximized: windowHandle.isMaximized(),
							fullscreen: fullscreenMode,
							seamless: seamlessMode,
							targetRejected: true,
						})
					) {
						launchAlignedTarget = { width: actual.width, height: actual.height };
						lastGuestResizeW = actual.width;
						lastGuestResizeH = actual.height;
						snapBoundsToGuestSize(actual.width, actual.height, false, false);
					}
					applyDisplayScale(true);
				}, 6000);
				session.requestGuestResize?.(targetW, targetH, Boolean(immediate));
				applyDisplayScale(true);
			};

			const scheduleGuestResizeHint = (vpW: number, vpH: number, immediate = false): void => {
				// Fixed-resolution guests (DOS, Win 1.x/2.x/3.x, Win95/98/ME, NT 3.x/4.0, winxp-x64)
				// have no active dynamic mode-set driver; they scale smoothly via 'fit' instead.
				if (!dynamicGuestResize) return;
				// Never spam guest mode-sets or mutate pending hints mid-drag; CSS-scale smoothly
				// until resize-end fires one immediate hint.
				if (!immediate && isWindowInteractivelyMovingOrResizing(windowHandle.element)) {
					if (guestResizeHintTimer) {
						window.clearTimeout(guestResizeHintTimer);
						guestResizeHintTimer = 0;
					}
					return;
				}
				// in seamless mode the guest takes the whole vibeOS desktop size, which the
				// session sends itself (setSeamlessMode and its window resize listener); the
				// viewport size here could still be the windowed one and fight that request
				if (!autoResizeGuest || scaledMode || seamlessMode) return;
				// Wait until the emulator is ready (and any pre-boot cover is gone) before sending resize hints.
				if (!emulatorReady || osBootSplash?.isVisible() || preBootCoverActive || (!immediate && splashPhase !== 'hidden')) return;
				const aligned = computeGuestAutoResizeTarget(vpW, vpH);
				if (!aligned) return;
				const targetW = aligned.width;
				const targetH = aligned.height;
				const native = session.getNativeDisplaySize();
				if (native.width === targetW && native.height === targetH) {
					if (guestResizeHintTimer) {
						window.clearTimeout(guestResizeHintTimer);
						guestResizeHintTimer = 0;
					}
					pendingHintTarget = null;
					failedGuestResizeKey = '';
					failedGuestResizeCount = 0;
					lastGuestResizeW = targetW;
					lastGuestResizeH = targetH;
					return;
				}
				const sinceLast = performance.now() - lastGuestResizeAt;
				const targetKey = `${targetW}x${targetH}`;
				// Skip re-requesting a target that is already in flight so we never spam the guest.
				if (
					pendingGuestResize &&
					pendingGuestResize.targetW === targetW &&
					pendingGuestResize.targetH === targetH
				) {
					if (guestResizeHintTimer) {
						window.clearTimeout(guestResizeHintTimer);
						guestResizeHintTimer = 0;
					}
					pendingHintTarget = null;
					return;
				}
				// Back off if the guest already rejected or reverted this target mode so we never oscillate.
				if (
					!immediate &&
					((failedGuestResizeKey === targetKey &&
						failedGuestResizeCount >= 2 &&
						performance.now() - failedGuestResizeAt < 15000) ||
						guestResizeGuard.isBlocked(targetW, targetH, performance.now()))
				) {
					if (guestResizeHintTimer) {
						window.clearTimeout(guestResizeHintTimer);
						guestResizeHintTimer = 0;
					}
					pendingHintTarget = null;
					return;
				}
				// Allow retrying the same target after 6s if the guest did not actually reach it.
				if (targetW === lastGuestResizeW && targetH === lastGuestResizeH && sinceLast < 6000) {
					if (guestResizeHintTimer) {
						window.clearTimeout(guestResizeHintTimer);
						guestResizeHintTimer = 0;
					}
					pendingHintTarget = null;
					return;
				}
				if (guestResizeHintTimer) {
					window.clearTimeout(guestResizeHintTimer);
					guestResizeHintTimer = 0;
				}
				pendingHintTarget = { w: targetW, h: targetH, immediate };
				// Never spam guest mode-sets mid-drag; hold until pointerup/drag-end or debounce settle.
				if (isWindowInteractivelyMovingOrResizing(windowHandle.element)) return;
				const hintDelay = Math.min(computeGuestResizeHintDelay(sinceLast, immediate), 32);
				if (hintDelay <= 0) {
					flushGuestResizeHint();
				} else {
					guestResizeHintTimer = window.setTimeout(flushGuestResizeHint, hintDelay);
				}
			};

			const fitGuestNow = (): void => {
				if (closed || seamlessMode) return;
				if (!emulatorReady) {
					showStatus('Guest is still starting...');
					return;
				}
				if (scaledMode) scaledMode = false;
				autoResizeGuest = true;
				if (!dynamicGuestResize) {
					if (!windowHandle.isMaximized() && !fullscreenMode) {
						adjustWindowSize(false);
					} else {
						applyDisplayScale(true);
					}
					const vpW = Math.round(viewport.clientWidth);
					const vpH = Math.round(viewport.clientHeight);
					showStatus(`Adjusted window to fit fixed-resolution guest (${vpW}x${vpH})`);
					return;
				}
				let vpW = Math.round(viewport.clientWidth);
				let vpH = Math.round(viewport.clientHeight);
				if (!windowHandle.isMaximized() && !fullscreenMode && vpW > 0 && vpH > 0 && vpW / Math.max(1, vpH) < 1.45) {
					const { chromeW, chromeH } = measureWindowChrome();
					const work = getDesktopWorkarea();
					const maxVpW = Math.max(640, work.width - chromeW);
					const maxVpH = Math.max(480, work.height - chromeH);
					const rawTargetVpW = Math.min(maxVpW, Math.max(vpW, Math.round((vpH * 16) / 9), 1152));
					const rawTargetVpH = Math.min(maxVpH, Math.max(vpH, Math.round((rawTargetVpW * 9) / 16)));
					const targetAligned = computeGuestAutoResizeTarget(rawTargetVpW, rawTargetVpH, {
						maxWidth: maxVpW,
						maxHeight: maxVpH,
					});
					const targetVpW = targetAligned ? targetAligned.width : rawTargetVpW;
					const targetVpH = targetAligned ? targetAligned.height : rawTargetVpH;
					const outerW = targetVpW + chromeW;
					const outerH = targetVpH + chromeH;
					const left = Math.round(work.left + Math.max(0, (work.width - outerW) / 2));
					const top = Math.round(work.top + Math.max(0, (work.height - outerH) / 2));
					if (isVibeNativeHost()) {
						windowHandle.setSize(outerW, outerH);
					} else {
						windowHandle.setBounds(left, top, outerW, outerH);
					}
					vpW = targetVpW;
					vpH = targetVpH;
				}
				const aligned = computeGuestAutoResizeTarget(vpW, vpH);
				if (!aligned) {
					showStatus('Viewport too small to resize guest');
					return;
				}
				userResizedWindow = true;
				if (guestResizeHintTimer) {
					window.clearTimeout(guestResizeHintTimer);
					guestResizeHintTimer = 0;
				}
				pendingHintTarget = null;
				clearPendingGuestResize();
				const native = session.getNativeDisplaySize();
				// Always send a fresh resize request even if lastGuestResizeW/H matched a previous attempt.
				guestResizeGuard.reset();
				lastGuestResizeW = 0;
				lastGuestResizeH = 0;
				lastGuestResizeAt = performance.now();
				guestResizeGuard.recordRequest(aligned.width, aligned.height, lastGuestResizeAt, true);
				session.requestGuestResize?.(aligned.width, aligned.height);
				lastGuestResizeW = aligned.width;
				lastGuestResizeH = aligned.height;
				if (native.width === aligned.width && native.height === aligned.height) {
					applyDisplayScale(true, vpW, vpH);
					showStatus(`Guest display is already ${native.width}x${native.height}`);
					return;
				}
				pendingGuestResize = {
					targetW: aligned.width,
					targetH: aligned.height,
					prevW: native.width,
					prevH: native.height,
					explicit: true,
				};
				applyDisplayScale(true, vpW, vpH);
				let resizeWaitAttempts = 0;
				const schedulePendingResizeCheck = (delayMs: number) => {
					pendingGuestResizeTimer = window.setTimeout(() => {
						pendingGuestResizeTimer = 0;
						if (closed || !pendingGuestResize) return;
						const cur = session.getNativeDisplaySize();
						const req = pendingGuestResize;
						if (shouldReportGuestDisplayResize(cur, req)) {
							pendingGuestResize = null;
							applyDisplayScale(true);
							showStatus(`Guest display resized to ${cur.width}x${cur.height}`);
							return;
						}
						// Slow browser WASM guests (e.g. winxp-x64 at ~6 MIPS) can need >6s for
						// ChangeDisplaySettings + fallback retries. Give up to 2 extra 4s windows
						// before reporting that the guest stayed at the previous resolution.
						if (resizeWaitAttempts < 2) {
							resizeWaitAttempts += 1;
							schedulePendingResizeCheck(4000);
							return;
						}
						pendingGuestResize = null;
						applyDisplayScale(true);
						if (cur.isGraphical && !(cur.width === 720 && cur.height === 400)) {
							showStatus(`Guest display stayed at ${cur.width}x${cur.height} (target ${req.targetW}x${req.targetH})`);
						}
					}, delayMs);
				};
				schedulePendingResizeCheck(6000);
				showStatus(`Requesting guest display resize to ${aligned.width}x${aligned.height}...`);
			};

			let lastScaledClass: boolean | null = null;
			let lastStretchClass: boolean | null = null;
			let lastVpOverflow = '';
			let lastScreenCssW = '';
			let lastScreenCssH = '';
			let lastScreenTransformCleared = false;
			let lastCanvasObjectFit = '';
			let lastCanvasImageRendering = '';
			let lastSessionScaleKey = '';

			const setDisplayScaleStyles = (
				vpOverflow: string,
				screenW: string,
				screenH: string,
				objectFit?: string,
				imageRendering?: string
			): void => {
				if (lastVpOverflow !== vpOverflow) {
					lastVpOverflow = vpOverflow;
					viewport.style.overflow = vpOverflow;
				}
				if (lastScreenCssW !== screenW) {
					lastScreenCssW = screenW;
					screenEl.style.width = screenW;
				}
				if (lastScreenCssH !== screenH) {
					lastScreenCssH = screenH;
					screenEl.style.height = screenH;
				}
				if (!lastScreenTransformCleared) {
					lastScreenTransformCleared = true;
					screenEl.style.transform = '';
				}
				if (objectFit !== undefined && lastCanvasObjectFit !== objectFit) {
					lastCanvasObjectFit = objectFit;
					canvasScreen.style.objectFit = objectFit;
				}
				if (imageRendering !== undefined && lastCanvasImageRendering !== imageRendering) {
					lastCanvasImageRendering = imageRendering;
					canvasScreen.style.imageRendering = imageRendering;
				}
			};

			const applySessionScaleIfChanged = (
				mode: 'fit' | 'fill' | 'fixed',
				scale?: number
			): void => {
				const key = `${mode}|${scale ?? ''}`;
				if (key === lastSessionScaleKey) return;
				lastSessionScaleKey = key;
				session.setScale(mode, scale);
			};

			const applyDisplayScale = (
				skipGuestResizeHint = false,
				overrideVpW?: number,
				overrideVpH?: number
			): void => {
				// Stretch to fill when Scaled Mode (Host+C) is toggled on.
				// For fixed-resolution guests (Win 3.1, DOS, Win95/98/ME, NT 3.x/4.0) with Auto-resize
				// Guest Display enabled, scale smoothly with 'fit' to fill the resized viewport while
				// preserving exact aspect ratio and 1:1 mouse mapping.
				// For dynamic-resize guests (Win 2000+, Linux), render at 1:1 native guest pixels
				// (downscaling only if the guest overflows the viewport) while the guest switches modes.
				const native = session.getNativeDisplaySize();
				const crt = getCrtDisplaySize(native.width, native.height);
				const displayW = crt.width;
				const displayH = crt.height;

				const vpW =
					(typeof overrideVpW === 'number' && overrideVpW > 0 ? Math.round(overrideVpW) : 0) ||
					viewport.clientWidth;
				const vpH =
					(typeof overrideVpH === 'number' && overrideVpH > 0 ? Math.round(overrideVpH) : 0) ||
					viewport.clientHeight;
				const overflowsViewport = vpW > 0 && vpH > 0 && (displayW > vpW || displayH > vpH);
				// Send dynamic guest mode-set hints whenever the viewport diverges from the guest resolution
				// (unless auto-resize is off, scaled/seamless mode is active, or we are mid-adjust).
				if (
					!skipGuestResizeHint &&
					dynamicGuestResize &&
					vpW > 0 &&
					vpH > 0 &&
					!scaledMode &&
					autoResizeGuest &&
					!seamlessMode &&
					!adjustingWindowSize &&
					!isWindowInteractivelyMovingOrResizing(windowHandle.element)
				) {
					scheduleGuestResizeHint(vpW, vpH);
				}

				// Keep rendering smoothly in resolvedMode ('fit') while a dynamic guest resize
				// is in flight; once the guest switches resolution, computeGuestCanvasFit snaps 1:1.
				const resolvedMode = resolveGuestCanvasScaleMode({
					osFamily: vm.osFamily,
					presetKey: vm.presetKey,
					scaledMode,
					seamlessMode,
					autoResizeGuest,
					overflowsViewport,
				});
				const fillWindow = resolvedMode === 'fill';
				const fitToWindow = resolvedMode === 'fit' || fillWindow;
				const nextScaled = fitToWindow || overflowsViewport;
				if (lastScaledClass !== nextScaled) {
					lastScaledClass = nextScaled;
					viewport.classList.toggle('vibebox-scaled', nextScaled);
				}
				if (lastStretchClass !== fillWindow) {
					lastStretchClass = fillWindow;
					viewport.classList.toggle('vibebox-stretch', fillWindow);
				}

				if (session instanceof WinCe100Session) {
					setDisplayScaleStyles('hidden', '100%', '100%', undefined, undefined);
					return;
				}
				if (!isVibeNativeHost() && (session.isRemote() || session instanceof VibeDosSession)) {
					setDisplayScaleStyles('hidden', '100%', '100%', undefined, undefined);
					applySessionScaleIfChanged(
						resolvedMode,
						autoResizeGuest && !scaledMode ? 1 : Math.max(0.5, scalePercent / 100)
					);
					if (seamlessMode) syncSeamlessCanvasRect();
					return;
				}

				let appliedCanvasScale = 1;

				if (seamlessMode) {
					let nextW = `${displayW}px`;
					let nextH = `${displayH}px`;
					if (vpW > 0 && vpH > 0) {
						const geom = computeSeamlessDisplayGeometry(vpW, vpH, displayW, displayH);
						nextW = `${geom.renderedRect.width}px`;
						nextH = `${geom.renderedRect.height}px`;
						appliedCanvasScale = geom.renderedRect.width / Math.max(1, displayW);
					}
					setDisplayScaleStyles(
						'hidden',
						nextW,
						nextH,
						crt.aspectCorrected ? 'fill' : 'contain'
					);
					syncSeamlessCanvasRect();
					applySessionScaleIfChanged('fit', appliedCanvasScale);
					return;
				}

				let nextOverflow = 'hidden';
				let nextW = '';
				let nextH = '';
				let nextObjectFit = '';

				if (fillWindow) {
					nextW = vpW > 0 ? `${vpW}px` : '100%';
					nextH = vpH > 0 ? `${vpH}px` : '100%';
					nextObjectFit = 'fill';
					appliedCanvasScale = vpW > 0 ? Math.min(vpW / displayW, vpH / displayH) : 1;
				} else if (fitToWindow || overflowsViewport) {
					const fit = computeGuestCanvasFit(vpW, vpH, native.width, native.height, 'fit');
					appliedCanvasScale = fit.scale;
					nextW = `${fit.cssWidth}px`;
					nextH = `${fit.cssHeight}px`;
					nextObjectFit = fit.objectFit;
				} else {
					const factor = autoResizeGuest ? 1 : Math.max(0.5, scalePercent / 100);
					const fit = computeGuestCanvasFit(vpW, vpH, native.width, native.height, 'fixed', factor);
					nextOverflow = !autoResizeGuest && fit.allowScroll ? 'auto' : 'hidden';
					appliedCanvasScale = fit.scale;
					nextW = `${fit.cssWidth}px`;
					nextH = `${fit.cssHeight}px`;
					nextObjectFit = fit.objectFit;
				}
				// Keep 1:1 and upscaled frames crisp with nearest-neighbor scaling (including HiDPI and
				// planar VGA guests); smooth only when downscaling so thin 1px strokes remain visible.
				const nextImageRendering = appliedCanvasScale >= 0.99 ? 'pixelated' : 'auto';
				setDisplayScaleStyles(nextOverflow, nextW, nextH, nextObjectFit, nextImageRendering);
				const nextMode = fillWindow
					? 'fill'
					: fitToWindow || overflowsViewport
						? 'fit'
						: 'fixed';
				applySessionScaleIfChanged(nextMode, Math.max(0.25, appliedCanvasScale));
			};

			let syncingNativeWinViewport = false;
			const syncNativeWinViewportSize = (vpW: number, vpH: number, force = false): boolean => {
				if (
					!(session instanceof VibeNativeWinSession) ||
					!emulatorReady ||
					scaledMode ||
					seamlessMode ||
					vpW <= 0 ||
					vpH <= 0
				) {
					return false;
				}
				const targetW = Math.max(320, Math.min(2560, Math.round(vpW)));
				const targetH = Math.max(200, Math.min(2560, Math.round(vpH)));
				const cur = session.getNativeDisplaySize();
				if (nativeWinViewportSyncTimer) {
					window.clearTimeout(nativeWinViewportSyncTimer);
					nativeWinViewportSyncTimer = 0;
				}
				if (force) {
					pendingNativeWinResize = null;
					if (cur.width !== targetW || cur.height !== targetH) {
						lastGuestResizeW = targetW;
						lastGuestResizeH = targetH;
						lastGuestResizeAt = performance.now();
						syncingNativeWinViewport = true;
						try {
							session.requestGuestResize(targetW, targetH);
						} finally {
							syncingNativeWinViewport = false;
						}
					}
					return true;
				}
				if (cur.width === targetW && cur.height === targetH) {
					pendingNativeWinResize = null;
					return true;
				}
				pendingNativeWinResize = { w: targetW, h: targetH };
				if (isWindowInteractivelyMovingOrResizing(windowHandle.element)) {
					return true;
				}
				const delay = computeGuestResizeHintDelay(0, false);
				nativeWinViewportSyncTimer = window.setTimeout(() => {
					nativeWinViewportSyncTimer = 0;
					if (closed || isWindowInteractivelyMovingOrResizing(windowHandle.element)) return;
					const pending = pendingNativeWinResize;
					pendingNativeWinResize = null;
					if (pending) {
						syncNativeWinViewportSize(pending.w, pending.h, true);
					}
				}, delay);
				return true;
			};

			let adjustingWindowSize = false;
			let adjustWindowRaf = 0;
			let userResizedWindow = false;
			let lastObservedVpW = 0;
			let lastObservedVpH = 0;
			let lastObservedWinW = 0;
			let lastObservedWinH = 0;

			const viewportResizeObserver = new ResizeObserver((entries) => {
				if (closed) return;
				const winEl = windowHandle.element;
				const activelyResizing = isWindowInteractivelyMovingOrResizing(winEl);
				const rect = entries[0]?.contentRect;
				const vpW =
					(rect && rect.width > 0 ? Math.round(rect.width) : 0) || viewport.clientWidth;
				const vpH =
					(rect && rect.height > 0 ? Math.round(rect.height) : 0) || viewport.clientHeight;
				const vpSizeChanged =
					lastObservedVpW > 0 &&
					lastObservedVpH > 0 &&
					(Math.abs(vpW - lastObservedVpW) > 1 || Math.abs(vpH - lastObservedVpH) > 1);
				if (activelyResizing) {
					if (!windowHandle.isMaximized() && !fullscreenMode && !seamlessMode) {
						userResizedWindow = true;
					}
				} else {
					const winW = winEl.offsetWidth;
					const winH = winEl.offsetHeight;
					const winSizeChanged =
						lastObservedWinW > 0 &&
						lastObservedWinH > 0 &&
						(Math.abs(winW - lastObservedWinW) > 1 || Math.abs(winH - lastObservedWinH) > 1);
					const readyForUserResize =
						emulatorReady &&
						!restoreOverlayActive &&
						!osBootSplash?.isVisible() &&
						!preBootCoverActive;
					if (
						!windowHandle.isMaximized() &&
						!fullscreenMode &&
						!seamlessMode &&
						readyForUserResize &&
						!adjustingWindowSize &&
						(winSizeChanged || (winW === 0 && vpSizeChanged))
					) {
						userResizedWindow = true;
					}
					if (winW > 0 && winH > 0) {
						lastObservedWinW = winW;
						lastObservedWinH = winH;
					}
				}
				lastObservedVpW = vpW;
				lastObservedVpH = vpH;
				if (!fsToolbarWrap.hidden) {
					syncMiniToolbarLayout();
				}
				if (syncNativeWinViewportSize(vpW, vpH)) {
					applyDisplayScale(true, vpW, vpH);
					return;
				}
				applyDisplayScale(!activelyResizing && !vpSizeChanged, vpW, vpH);
				if (
					!activelyResizing &&
					!isWindowInteractivelyMovingOrResizing(winEl) &&
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
			});
			viewportResizeObserver.observe(viewport);

			// Only true resize drags (`vo-xfwm-resizing`), never plain titlebar moves (`vo-xfwm-moving`),
			// should snap aspect ratio or send a guest resize hint on drag-end.
			const isWindowInteractivelyResizing = (winEl: HTMLElement): boolean =>
				winEl.classList.contains('vo-xfwm-resizing');
			let wasInteractivelyResizing = isWindowInteractivelyResizing(windowHandle.element);
			let resizeStartVpW = wasInteractivelyResizing ? viewport.clientWidth : 0;
			let resizeStartVpH = wasInteractivelyResizing ? viewport.clientHeight : 0;
			const windowResizeClassObserver = new MutationObserver(() => {
				if (closed) return;
				const active = isWindowInteractivelyResizing(windowHandle.element);
				if (!wasInteractivelyResizing && active) {
					resizeStartVpW = viewport.clientWidth;
					resizeStartVpH = viewport.clientHeight;
				}
				if (wasInteractivelyResizing && !active) {
					const prevVpW = resizeStartVpW > 0 ? resizeStartVpW : undefined;
					const prevVpH = resizeStartVpH > 0 ? resizeStartVpH : undefined;
					resizeStartVpW = 0;
					resizeStartVpH = 0;
					const vpW = viewport.clientWidth;
					const vpH = viewport.clientHeight;
					if (pendingNativeWinResize) {
						const pending = pendingNativeWinResize;
						pendingNativeWinResize = null;
						if (vpW > 0 && vpH > 0) {
							syncNativeWinViewportSize(vpW, vpH, true);
						} else {
							syncNativeWinViewportSize(pending.w, pending.h, true);
						}
					} else if (dynamicGuestResize && autoResizeGuest && !scaledMode && !seamlessMode && vpW > 0 && vpH > 0) {
						scheduleGuestResizeHint(vpW, vpH, true);
					} else if (
						!dynamicGuestResize &&
						autoResizeGuest &&
						!scaledMode &&
						!seamlessMode &&
						!fullscreenMode &&
						!windowHandle.isMaximized() &&
						vpW > 0 &&
						vpH > 0
					) {
						const native = session.getNativeDisplaySize();
						const { chromeW, chromeH } = measureWindowChrome();
						const winEl = windowHandle.element;
						const work = getDesktopWorkarea();
						const parsedLeft = Number.parseFloat(winEl.style.left);
						const parsedTop = Number.parseFloat(winEl.style.top);
						const curLeft = Number.isFinite(parsedLeft) ? parsedLeft : winEl.offsetLeft;
						const curTop = Number.isFinite(parsedTop) ? parsedTop : winEl.offsetTop;
						const locked = computeAspectLockedWindowBounds({
							viewportWidth: vpW,
							viewportHeight: vpH,
							prevViewportWidth: prevVpW,
							prevViewportHeight: prevVpH,
							guestWidth: native.width,
							guestHeight: native.height,
							chromeWidth: chromeW,
							chromeHeight: chromeH,
							workarea: work,
							currentLeft: curLeft,
							currentTop: curTop,
							minWidth: 420,
							minHeight: 320,
						});
						if (locked.changed) {
							adjustingWindowSize = true;
							if (isVibeNativeHost()) {
								windowHandle.setSize(locked.outerWidth, locked.outerHeight);
							} else {
								windowHandle.setBounds(locked.left, locked.top, locked.outerWidth, locked.outerHeight);
							}
							lastObservedVpW = locked.viewportWidth;
							lastObservedVpH = locked.viewportHeight;
							if (adjustWindowRaf) window.cancelAnimationFrame(adjustWindowRaf);
							adjustWindowRaf = window.requestAnimationFrame(() => {
								adjustWindowRaf = 0;
								adjustingWindowSize = false;
								if (!closed) {
									applyDisplayScale(true, viewport.clientWidth, viewport.clientHeight);
								}
							});
						}
					}
					applyDisplayScale(true);
					if (windowHandle.element.classList.contains('is-focused') && !childDialogs.hasOpen() && !miniMenubar?.isOpen()) {
						focusVmDisplay();
					}
				}
				wasInteractivelyResizing = active;
			});
			windowResizeClassObserver.observe(windowHandle.element, { attributes: true, attributeFilter: ['class'] });

			let snappingWorkareaClamp = false;
			const onWorkareaClamped = (): void => {
				if (closed || snappingWorkareaClamp) return;
				const winEl = windowHandle.element;
				if (isWindowInteractivelyMovingOrResizing(winEl)) return;
				// Host workarea clamping is not a user resize; keep lastObserved sizes in sync
				// so the async ResizeObserver never flips userResizedWindow = true.
				const vpW = viewport.clientWidth;
				const vpH = viewport.clientHeight;
				lastObservedVpW = vpW;
				lastObservedVpH = vpH;
				if (winEl.offsetWidth > 0 && winEl.offsetHeight > 0) {
					lastObservedWinW = winEl.offsetWidth;
					lastObservedWinH = winEl.offsetHeight;
				}
				const native = session.getNativeDisplaySize();
				const guestSize =
					native.isGraphical && !(native.width === 720 && native.height === 400)
						? native
						: initGuest;
				if (
					!shouldAutoSnapFixedGuestWindow({
						dynamicGuestResize,
						autoResizeGuest,
						scaledMode,
						seamlessMode,
						fullscreen: fullscreenMode,
						maximized: windowHandle.isMaximized(),
						userResizedWindow,
						activelyResizing: isWindowInteractivelyMovingOrResizing(winEl),
						viewportWidth: vpW,
						viewportHeight: vpH,
						guestWidth: guestSize.width,
						guestHeight: guestSize.height,
					})
				) {
					return;
				}
				const { chromeW, chromeH } = measureWindowChrome();
				const work = getDesktopWorkarea();
				const clampedWork = {
					left: work.left,
					top: work.top,
					width: Math.min(work.width, Math.max(1, winEl.offsetWidth > 0 ? winEl.offsetWidth : work.width)),
					height: Math.min(work.height, Math.max(1, winEl.offsetHeight > 0 ? winEl.offsetHeight : work.height)),
				};
				const parsedLeft = Number.parseFloat(winEl.style.left);
				const parsedTop = Number.parseFloat(winEl.style.top);
				const curLeft = Number.isFinite(parsedLeft) ? parsedLeft : winEl.offsetLeft;
				const curTop = Number.isFinite(parsedTop) ? parsedTop : winEl.offsetTop;
				const locked = computeAspectLockedWindowBounds({
					viewportWidth: vpW,
					viewportHeight: vpH,
					guestWidth: guestSize.width,
					guestHeight: guestSize.height,
					chromeWidth: chromeW,
					chromeHeight: chromeH,
					workarea: clampedWork,
					currentLeft: curLeft,
					currentTop: curTop,
					minWidth: 420,
					minHeight: 320,
				});
				if (!locked.changed) return;
				// Re-center horizontally inside the previous box so side pillarbox removal stays balanced.
				const recenteredLeft =
					winEl.offsetWidth > locked.outerWidth
						? Math.round(
								Math.min(
									work.left + Math.max(0, work.width - locked.outerWidth),
									Math.max(work.left, curLeft + (winEl.offsetWidth - locked.outerWidth) / 2)
								)
							)
						: locked.left;
				snappingWorkareaClamp = true;
				adjustingWindowSize = true;
				try {
					if (isVibeNativeHost()) {
						windowHandle.setSize(locked.outerWidth, locked.outerHeight);
					} else {
						windowHandle.setBounds(recenteredLeft, locked.top, locked.outerWidth, locked.outerHeight);
					}
					lastObservedVpW = viewport.clientWidth;
					lastObservedVpH = viewport.clientHeight;
					if (winEl.offsetWidth > 0 && winEl.offsetHeight > 0) {
						lastObservedWinW = winEl.offsetWidth;
						lastObservedWinH = winEl.offsetHeight;
					}
				} finally {
					snappingWorkareaClamp = false;
				}
				if (adjustWindowRaf) window.cancelAnimationFrame(adjustWindowRaf);
				adjustWindowRaf = window.requestAnimationFrame(() => {
					adjustWindowRaf = 0;
					adjustingWindowSize = false;
					if (!closed) {
						lastObservedVpW = viewport.clientWidth;
						lastObservedVpH = viewport.clientHeight;
						if (winEl.offsetWidth > 0 && winEl.offsetHeight > 0) {
							lastObservedWinW = winEl.offsetWidth;
							lastObservedWinH = winEl.offsetHeight;
						}
						applyDisplayScale(true, viewport.clientWidth, viewport.clientHeight);
					}
				});
			};
			windowHandle.element.addEventListener('vibeos:workarea-clamped', onWorkareaClamped);

			const isWindowFullyOccluded = (winEl: HTMLElement): boolean => {
				const parent = winEl.parentElement;
				if (!parent) return false;
				const selfRect = winEl.getBoundingClientRect();
				if (selfRect.width <= 0 || selfRect.height <= 0) return false;
				const selfZ = Number.parseFloat(winEl.style.zIndex) || 0;
				let seenSelf = false;
				for (let i = 0; i < parent.children.length; i++) {
					const node = parent.children[i];
					if (node === winEl) {
						seenSelf = true;
						continue;
					}
					if (!(node instanceof HTMLElement) || !node.classList.contains('vo-window')) continue;
					if (
						node.hidden ||
						node.classList.contains('vo-workspace-hidden') ||
						node.classList.contains('vo-window-closing') ||
						node.classList.contains('vo-shaded')
					) {
						continue;
					}
					const otherZ = Number.parseFloat(node.style.zIndex) || 0;
					if (otherZ < selfZ || (otherZ === selfZ && !seenSelf)) continue;
					const otherRect = node.getBoundingClientRect();
					if (
						otherRect.left <= selfRect.left &&
						otherRect.top <= selfRect.top &&
						otherRect.right >= selfRect.right &&
						otherRect.bottom >= selfRect.bottom
					) {
						return true;
					}
				}
				return false;
			};

			let effectiveVmVisible = true;
			let visibilitySyncRaf = 0;
			const syncVmVisibility = (): void => {
				if (closed) return;
				const winEl = windowHandle.element;
				const movingOrResizing = isWindowInteractivelyMovingOrResizing(winEl);
				const nextVisible =
					!document.hidden &&
					!winEl.hidden &&
					!winEl.classList.contains('vo-workspace-hidden') &&
					(movingOrResizing || !isWindowFullyOccluded(winEl));
				if (nextVisible === effectiveVmVisible) return;
				effectiveVmVisible = nextVisible;
				// Throttle frame delivery for background/minimized/occluded VMs without pausing audio or guest execution.
				session.setVisible(nextVisible);
			};
			const scheduleVmVisibilitySync = (): void => {
				if (closed || visibilitySyncRaf || typeof requestAnimationFrame !== 'function') return;
				visibilitySyncRaf = window.requestAnimationFrame(() => {
					visibilitySyncRaf = 0;
					syncVmVisibility();
				});
			};
			const onHostVisibilityChange = (): void => {
				scheduleVmVisibilitySync();
			};
			document.addEventListener('visibilitychange', onHostVisibilityChange);
			window.addEventListener('resize', onHostVisibilityChange);
			window.addEventListener('pointerup', onHostVisibilityChange, true);
			const windowsLayerParent = windowHandle.element.parentElement;
			const siblingWindowsObserver = windowsLayerParent
				? new MutationObserver(scheduleVmVisibilitySync)
				: null;
			if (siblingWindowsObserver && windowsLayerParent) {
				siblingWindowsObserver.observe(windowsLayerParent, { childList: true });
			}

			// a maximize or restore that changes the viewport size reaches applyDisplayScale again
			// through viewportResizeObserver, so no follow-up animation frame is needed here
			let lastMaximizedState = windowHandle.isMaximized();
			let maximizeHintRaf = 0;
			let lastHostFocusedState = windowHandle.isFocused?.() ?? windowHandle.element.classList.contains('vo-active');
			inVmAppHost.setHostFocused(lastHostFocusedState);
			const unsubWindowState = windowHandle.onStateChange?.((state) => {
				if (closed) return;
				const curMaximized = windowHandle.isMaximized();
				const maximizedChanged = curMaximized !== lastMaximizedState;
				lastMaximizedState = curMaximized;
				if (curMaximized && !fullscreenMode && !seamlessMode && !isVibeNativeHost()) {
					const work = getDesktopWorkarea();
					const winEl = windowHandle.element;
					const parsedTop = Number.parseFloat(winEl.style.top);
					const curTop = Number.isFinite(parsedTop) ? parsedTop : winEl.offsetTop;
					const maxAllowedH = Math.max(240, Math.round(work.top + work.height - curTop));
					if (winEl.offsetHeight > maxAllowedH + 1) {
						winEl.style.height = `${maxAllowedH}px`;
					}
				}
				const hostFocused = state?.focused ?? windowHandle.element.classList.contains('vo-active');
				if (hostFocused !== lastHostFocusedState) {
					lastHostFocusedState = hostFocused;
					inVmAppHost.setHostFocused(hostFocused);
					if (!hostFocused && !childDialogs.hasOpen()) {
						session.setFocused(false);
					}
				}
				scheduleVmVisibilitySync();
				const vpW = viewport.clientWidth;
				const vpH = viewport.clientHeight;
				if (syncNativeWinViewportSize(vpW, vpH, maximizedChanged)) {
					applyDisplayScale(true);
					return;
				}
				applyDisplayScale(maximizedChanged);
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
				if (maximizedChanged && autoResizeGuest && !scaledMode && !seamlessMode) {
					if (maximizeHintRaf) window.cancelAnimationFrame(maximizeHintRaf);
					maximizeHintRaf = window.requestAnimationFrame(() => {
						maximizeHintRaf = 0;
						if (closed || !autoResizeGuest || scaledMode || seamlessMode) return;
						const nextW = viewport.clientWidth;
						const nextH = viewport.clientHeight;
						if (nextW > 0 && nextH > 0) {
							applyDisplayScale(true, nextW, nextH);
							scheduleGuestResizeHint(nextW, nextH, true);
						}
					});
				}
			});

			// Adjust Window Size (Host+A): resize host DesktopWindow to fit guest display + chrome
			// size: the display to fit instead of the guest's current one (the restored state's
			// resolution, read from its preview while the state is still loading)
			const adjustWindowSize = (isAuto = false, size?: { width: number; height: number }): void => {
				if (fullscreenMode || seamlessMode) return;
				const winEl = windowHandle.element;
				if (syncingNativeWinViewport || isWindowInteractivelyMovingOrResizing(winEl)) {
					applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
					return;
				}
				if (isAuto) {
					if (windowHandle.isMaximized() || userResizedWindow) {
						applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
						return;
					}
				} else {
					userResizedWindow = false;
					if (windowHandle.isMaximized()) {
						windowHandle.toggleMaximize();
					}
				}
				const native = size ?? session.getNativeDisplaySize();
				const factor = scaledMode || autoResizeGuest ? 1 : Math.max(0.5, scalePercent / 100);

				const { chromeW, chromeH } = measureWindowChrome();

				const work = getDesktopWorkarea();
				const nativeHost = isVibeNativeHost();
				// Always clamp against the full desktop workarea so an already-positioned
				// window is never shoved back into the centered initial boot sub-box.
				const parsedLeft = Number.parseFloat(winEl.style.left);
				const parsedTop = Number.parseFloat(winEl.style.top);
				const currentLeft = nativeHost
					? work.left
					: Number.isFinite(parsedLeft)
						? parsedLeft
						: winEl.offsetLeft;
				const currentTop = nativeHost
					? work.top
					: Number.isFinite(parsedTop)
						? parsedTop
						: winEl.offsetTop;

				const bounds = computeClampedWindowBounds({
					guestWidth: native.width,
					guestHeight: native.height,
					chromeWidth: chromeW,
					chromeHeight: chromeH,
					workarea: work,
					margin: isAuto ? 0 : undefined,
					scaleFactor: factor,
					minWidth: 420,
					minHeight: 320,
					currentLeft,
					currentTop,
				});
				lastAdjustClamped = bounds.clamped;

				if (
					winEl.offsetWidth === bounds.outerWidth &&
					winEl.offsetHeight === bounds.outerHeight &&
					(nativeHost || (Math.round(currentLeft) === bounds.left && Math.round(currentTop) === bounds.top))
				) {
					applyDisplayScale(!bounds.clamped);
					if (!isAuto) showStatus(`Adjusted window to ${native.width}x${native.height}`);
					return;
				}

				adjustingWindowSize = true;
				if (!isAuto) userResizedWindow = false;
				if (nativeHost) {
					windowHandle.setSize(bounds.outerWidth, bounds.outerHeight);
				} else {
					windowHandle.setBounds(bounds.left, bounds.top, bounds.outerWidth, bounds.outerHeight);
				}

				applyDisplayScale(!bounds.clamped);
				lastObservedVpW = viewport.clientWidth;
				lastObservedVpH = viewport.clientHeight;
				if (winEl.offsetWidth > 0 && winEl.offsetHeight > 0) {
					lastObservedWinW = winEl.offsetWidth;
					lastObservedWinH = winEl.offsetHeight;
				}
				if (adjustWindowRaf) window.cancelAnimationFrame(adjustWindowRaf);
				adjustWindowRaf = window.requestAnimationFrame(() => {
					adjustWindowRaf = 0;
					adjustingWindowSize = false;
					if (!closed) {
						lastObservedVpW = viewport.clientWidth;
						lastObservedVpH = viewport.clientHeight;
						if (winEl.offsetWidth > 0 && winEl.offsetHeight > 0) {
							lastObservedWinW = winEl.offsetWidth;
							lastObservedWinH = winEl.offsetHeight;
						}
						applyDisplayScale(!bounds.clamped);
					}
				});
				if (!isAuto) showStatus(`Adjusted window to ${native.width}x${native.height}`);
			};

			const syncWindowToGuest = (isAuto = true, skipGuestResizeHint = false, targetRejected = false): void => {
				if (closed) return;
				const shouldSyncOuter = isAuto
					? shouldSyncOuterWindowOnGuestResize({
							dynamicGuestResize,
							autoResizeGuest,
							userResizedWindow,
							maximized: windowHandle.isMaximized(),
							fullscreen: fullscreenMode,
							seamless: seamlessMode,
							targetRejected,
						})
					: !fullscreenMode && !seamlessMode;
				if (shouldSyncOuter) {
					adjustWindowSize(isAuto);
				} else {
					applyDisplayScale(skipGuestResizeHint);
				}
			};

			const syncPostRevealGuestDisplay = (): void => {
				lastObservedWinW = 0;
				lastObservedWinH = 0;
				lastObservedVpW = 0;
				lastObservedVpH = 0;
				if (dynamicGuestResize && autoResizeGuest && !scaledMode && !seamlessMode) {
					const runHint = (): void => {
						if (closed || !autoResizeGuest || scaledMode || seamlessMode) return;
						const vpW = viewport.clientWidth;
						const vpH = viewport.clientHeight;
						if (vpW <= 0 || vpH <= 0) return;
						applyDisplayScale(true, vpW, vpH);
						const lockedTarget = !userResizedWindow ? launchAlignedTarget : null;
						if (lockedTarget) {
							const cur = session.getNativeDisplaySize();
							if (cur.width === lockedTarget.width && cur.height === lockedTarget.height) {
								lastGuestResizeW = lockedTarget.width;
								lastGuestResizeH = lockedTarget.height;
								return;
							}
							lastGuestResizeW = 0;
							lastGuestResizeH = 0;
							scheduleGuestResizeHint(lockedTarget.width, lockedTarget.height, true);
							return;
						}
						lastGuestResizeW = 0;
						lastGuestResizeH = 0;
						scheduleGuestResizeHint(vpW, vpH, true);
					};
					if (viewport.clientWidth > 0 && viewport.clientHeight > 0) {
						runHint();
					} else {
						applyDisplayScale(true);
						window.requestAnimationFrame(runHint);
					}
				} else {
					syncWindowToGuest(true);
				}
			};

			// Keep the VM window inside the desktop workarea and re-sync guest resolution on any browser
			// viewport, zoom, or monitor DPR change.
			const onHostWindowResize = (): void => {
				if (isVibeNativeHost() || closed) return;
				if (fullscreenMode || seamlessMode || windowHandle.isMaximized()) {
					applyDisplayScale();
					const vpW = viewport.clientWidth;
					const vpH = viewport.clientHeight;
					if (vpW > 0 && vpH > 0) {
						scheduleGuestResizeHint(vpW, vpH, false);
					}
					return;
				}
				const winEl = windowHandle.element;
				if (isWindowInteractivelyMovingOrResizing(winEl)) return;
				const work = getDesktopWorkarea();
				const curW = winEl.offsetWidth;
				const curH = winEl.offsetHeight;
				const parsedLeft = Number.parseFloat(winEl.style.left);
				const parsedTop = Number.parseFloat(winEl.style.top);
				const curLeft = Number.isFinite(parsedLeft) ? parsedLeft : winEl.offsetLeft;
				const curTop = Number.isFinite(parsedTop) ? parsedTop : winEl.offsetTop;
				const overflows =
					curW > work.width ||
					curH > work.height ||
					curLeft < work.left ||
					curTop < work.top ||
					curLeft + curW > work.left + work.width ||
					curTop + curH > work.top + work.height;
				if (!overflows) {
					applyDisplayScale();
					return;
				}
				if (!userResizedWindow && (!dynamicGuestResize || !autoResizeGuest)) {
					adjustWindowSize(true);
					return;
				}
				const nextW = Math.min(curW, work.width);
				const nextH = Math.min(curH, work.height);
				const nextLeft = Math.round(
					Math.min(work.left + Math.max(0, work.width - nextW), Math.max(work.left, curLeft))
				);
				const nextTop = Math.round(
					Math.min(work.top + Math.max(0, work.height - nextH), Math.max(work.top, curTop))
				);
				adjustingWindowSize = true;
				windowHandle.setBounds(nextLeft, nextTop, nextW, nextH);
				applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
				if (adjustWindowRaf) window.cancelAnimationFrame(adjustWindowRaf);
				adjustWindowRaf = window.requestAnimationFrame(() => {
					adjustWindowRaf = 0;
					adjustingWindowSize = false;
					if (!closed) {
						lastObservedVpW = viewport.clientWidth;
						lastObservedVpH = viewport.clientHeight;
						applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
					}
				});
			};
			window.addEventListener('resize', onHostWindowResize, { passive: true });
			window.visualViewport?.addEventListener('resize', onHostWindowResize);
			let dprMediaQuery: MediaQueryList | null = null;
			const onDprChange = (): void => {
				if (closed) return;
				watchDprChange();
				onHostWindowResize();
			};
			const watchDprChange = (): void => {
				if (dprMediaQuery) {
					dprMediaQuery.removeEventListener('change', onDprChange);
					dprMediaQuery = null;
				}
				if (typeof window.matchMedia !== 'function') return;
				dprMediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
				dprMediaQuery.addEventListener('change', onDprChange, { once: true });
			};
			watchDprChange();

			const applyChromeVisibility = (): void => {
				const hideChrome = fullscreenMode || seamlessMode;
				menubar.element.hidden = hideChrome || !vm.showMenubar;
				statusBar.element.hidden = hideChrome || !vm.showStatusbar;
				const showMiniToolbar = (fullscreenMode || seamlessMode) && showMiniToolbarEnabled;
				fsToolbarWrap.hidden = !showMiniToolbar;
				fsToolbarWrap.style.display = showMiniToolbar ? 'flex' : 'none';
				if (!showMiniToolbar) {
					miniMenubar?.close();
				} else {
					syncMiniToolbarLayout();
				}
				applyDisplayScale();
				window.requestAnimationFrame(() => {
					if (closed) return;
					applyDisplayScale();
					const vpW = viewport.clientWidth;
					const vpH = viewport.clientHeight;
					if (vpW > 0 && vpH > 0) {
						scheduleGuestResizeHint(vpW, vpH, true);
					}
				});
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
			};

			const applyFullscreenMode = (enable: boolean): void => {
				if (enable && seamlessMode) {
					applySeamlessMode(false);
				}
				fullscreenMode = enable;
				if (fullscreenMode) {
					if (!windowHandle.isMaximized()) windowHandle.toggleMaximize();
					if (document.fullscreenElement !== mainWin.element && mainWin.element.requestFullscreen) {
						void mainWin.element.requestFullscreen().catch(() => {
							// Fallback to maximized desktop window if browser fullscreen is blocked.
						});
					}
					showStatus(`Full-screen mode enabled (press ${hostKeyLabel(vm.hostKey)}+F to exit)`);
				} else {
					if (document.fullscreenElement === mainWin.element && document.exitFullscreen) {
						void document.exitFullscreen().catch(() => {});
					}
					if (windowHandle.isMaximized()) windowHandle.toggleMaximize();
					showStatus('Exited full-screen mode');
				}
				applyChromeVisibility();
			};

			const toggleFullscreenMode = (): void => {
				if (fullscreenMode) {
					applyFullscreenMode(false);
					return;
				}
				if (isWarningSuppressed('confirmFullscreenMode')) {
					applyFullscreenMode(true);
					return;
				}
				openWarningDialog({
					title: 'vibeBox - Question',
					iconFile: 'VirtualBox_32px.png',
					message: 'You are about to switch the virtual machine window into Full-screen mode.',
					detail: `You can switch back at any time by pressing ${hostKeyLabel(vm.hostKey)}+F.`,
					warningKey: 'confirmFullscreenMode',
					confirmLabel: 'Switch',
					onConfirm: () => applyFullscreenMode(true),
				});
			};

			const onDocumentFullscreenChange = (): void => {
				if (closed) return;
				menubar.close();
				miniMenubar?.close();
				if (!document.fullscreenElement && fullscreenMode && !windowHandle.isMaximized()) {
					fullscreenMode = false;
					applyChromeVisibility();
				} else {
					syncMiniToolbarLayout();
				}
			};
			document.addEventListener('fullscreenchange', onDocumentFullscreenChange);

			// Real-time Seamless (Immersive) Mode compositing + click-through hit-testing
			let savedSeamlessGeometry: {
				left: string;
				top: string;
				width: string;
				height: string;
				wasMaximized: boolean;
			} | null = null;
			// composite at up to 120 Hz on a timer, and only when the runner sent a new frame
			const SEAMLESS_COMPOSITE_MS = 8;
			let seamlessTimer = 0;
			let seamlessLastFrame: object | null = null;
			let seamlessLastRectsKey = '';
			let seamlessWatchedWindows: GuestWindowInfo[] | null = null;
			let lastSeamlessResizeW = 0;
			let lastSeamlessResizeH = 0;
			let seamlessHostResizeTimer = 0;
			let seamlessScratchCanvas: HTMLCanvasElement | null = null;
			let seamlessScratchCtx: CanvasRenderingContext2D | null = null;
			let seamlessOutImageData: ImageData | null = null;
			let seamlessToolbarPeekTimer = 0;
			const seamlessOutCtx = seamlessCanvas.getContext('2d');

			const findActiveRunnerFrame = (): HTMLIFrameElement | null =>
				screenEl.querySelector<HTMLIFrameElement>('iframe.vibebox-runner-frame');

			const findGuestWindowsOverlay = (): HTMLElement | null =>
				screenEl.querySelector<HTMLElement>('.vibebox-guest-windows');

			const setGuestWindowsOverlayHidden = (hidden: boolean): void => {
				const overlay = findGuestWindowsOverlay();
				if (overlay) {
					overlay.style.visibility = hidden ? 'hidden' : '';
					overlay.style.cursor = 'inherit';
					overlay.style.pointerEvents = 'none';
				}
			};

			// Reads live guest top-level windows from either VibeDosSession.watchGuestWindows
			// or VibeRustEngine's DOM .vibebox-guest-windows layer, filtering out the guest
			// desktop shell (Progman / WorkerW / SHELLDLL_DefView / FolderView) so only real
			// guest application windows and the optional taskbar strip are composited.
			const readSeamlessGuestWindowRects = (
				guestW: number,
				guestH: number
			): SeamlessWindowRect[] | null => {
				if (seamlessWatchedWindows !== null) {
					return filterSeamlessGuestWindows(seamlessWatchedWindows, guestW, guestH);
				}
				const overlay = findGuestWindowsOverlay();
				if (!overlay) return null;
				const canvases = overlay.querySelectorAll<HTMLCanvasElement>('canvas.vibebox-guest-window');
				if (canvases.length === 0) return null;
				const parsed: GuestWindowInfo[] = [];
				for (let i = 0; i < canvases.length; i++) {
					const c = canvases[i];
					const w = c.width;
					const h = c.height;
					if (w <= 0 || h <= 0) continue;
					const cssW = parseFloat(c.style.width);
					const scale = Number.isFinite(cssW) && cssW > 0 ? cssW / w : 1;
					const cssLeft = parseFloat(c.style.left);
					const cssTop = parseFloat(c.style.top);
					const x = Number.isFinite(cssLeft) ? Math.round(cssLeft / scale) : 0;
					const y = Number.isFinite(cssTop) ? Math.round(cssTop / scale) : 0;
					const zRaw = parseInt(c.style.zIndex || '0', 10);
					parsed.push({
						hwnd: parseInt(c.dataset.hwnd || '0', 16) || 0,
						parent: 0,
						owner: 0,
						x,
						y,
						width: w,
						height: h,
						clientX: x,
						clientY: y,
						clientWidth: w,
						clientHeight: h,
						zOrder: Number.isFinite(zRaw) ? Math.max(0, canvases.length - zRaw) : i,
						depth: 0,
						visible: true,
						minimized: false,
						maximized: false,
						popup: false,
						child: false,
						active: c.classList.contains('active'),
						style: 0,
						exStyle: 0,
						title: c.title || '',
						className: c.dataset.guestClass || '',
					});
				}
				if (parsed.length === 0) return null;
				return filterSeamlessGuestWindows(parsed, guestW, guestH);
			};

			const seamlessWindowRectsKey = (rects: readonly SeamlessWindowRect[] | null): string => {
				if (rects === null) return 'null';
				let key = '';
				for (let i = 0; i < rects.length; i++) {
					const r = rects[i];
					key += `${r.x},${r.y},${r.width},${r.height};`;
				}
				return key;
			};

			const requestSeamlessHostDisplaySize = (): void => {
				if (!seamlessMode || closed || typeof session.requestGuestResize !== 'function') return;
				const isNativeShell =
					document.getElementById('vibeos-root')?.dataset.nativeShell === 'native';
				const rawW = isNativeShell ? viewport.clientWidth : window.innerWidth;
				const rawH = isNativeShell ? viewport.clientHeight : window.innerHeight - 26;
				const aligned = alignGuestDisplaySize(Math.floor(rawW), Math.max(200, Math.floor(rawH)));
				if (!aligned) return;
				if (aligned.width === lastSeamlessResizeW && aligned.height === lastSeamlessResizeH) return;
				lastSeamlessResizeW = aligned.width;
				lastSeamlessResizeH = aligned.height;
				session.requestGuestResize(aligned.width, aligned.height);
			};

			const onSeamlessHostResize = (): void => {
				if (!seamlessMode || closed) return;
				applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
				syncSeamlessCanvasRect();
				if (seamlessHostResizeTimer) window.clearTimeout(seamlessHostResizeTimer);
				seamlessHostResizeTimer = window.setTimeout(() => {
					seamlessHostResizeTimer = 0;
					requestSeamlessHostDisplaySize();
				}, 16);
			};

			const findActiveGuestCanvas = (): HTMLCanvasElement | null => {
				if (canvasScreen.width > 0 && canvasScreen.height > 0 && canvasScreen.style.display !== 'none') {
					return canvasScreen;
				}
				const canvases = screenEl.querySelectorAll('canvas');
				for (const c of canvases) {
					if (c === seamlessCanvas) continue;
					if (c.width > 0 && c.height > 0 && c.style.display !== 'none') {
						return c;
					}
				}
				return null;
			};

			const getSeamlessGuestSize = (): { width: number; height: number } => {
				if (seamlessCanvas.width > 0 && seamlessCanvas.height > 0) {
					return { width: seamlessCanvas.width, height: seamlessCanvas.height };
				}
				const native = session.getNativeDisplaySize();
				return {
					width: Math.max(1, Math.round(native.width)),
					height: Math.max(1, Math.round(native.height)),
				};
			};

			const computeSeamlessFitRect = (): { left: number; top: number; width: number; height: number; containerLeft: number; containerTop: number } => {
				const containerRect = screenEl.getBoundingClientRect();
				const cw = Math.max(1, containerRect.width);
				const ch = Math.max(1, containerRect.height);
				const guest = getSeamlessGuestSize();
				const gw = Math.max(1, guest.width);
				const gh = Math.max(1, guest.height);
				// Render at 1:1 native guest pixels without upscaling or stretching;
				// downscale uniformly only if the host viewport is smaller than the guest.
				const geom = computeSeamlessDisplayGeometry(cw, ch, gw, gh);
				return {
					left: geom.renderedRect.left,
					top: geom.renderedRect.top,
					width: geom.renderedRect.width,
					height: geom.renderedRect.height,
					containerLeft: containerRect.left,
					containerTop: containerRect.top,
				};
			};

			const getSeamlessRenderedRect = (): { left: number; top: number; width: number; height: number } => {
				const fit = computeSeamlessFitRect();
				return {
					left: fit.containerLeft + fit.left,
					top: fit.containerTop + fit.top,
					width: fit.width,
					height: fit.height,
				};
			};

			syncSeamlessCanvasRect = (): void => {
				if (!seamlessMode) return;
				const fit = computeSeamlessFitRect();
				seamlessCanvas.style.left = `${fit.left}px`;
				seamlessCanvas.style.top = `${fit.top}px`;
				seamlessCanvas.style.width = `${fit.width}px`;
				seamlessCanvas.style.height = `${fit.height}px`;
				const runnerFrame = findActiveRunnerFrame();
				if (runnerFrame) {
					runnerFrame.style.position = 'absolute';
					runnerFrame.style.left = `${fit.left}px`;
					runnerFrame.style.top = `${fit.top}px`;
					runnerFrame.style.width = `${fit.width}px`;
					runnerFrame.style.height = `${fit.height}px`;
				}
			};

			const scheduleSeamlessComposite = (): void => {
				if (seamlessTimer || !seamlessMode || closed) return;
				seamlessTimer = window.setTimeout(() => {
					seamlessTimer = 0;
					compositeSeamlessFrame();
				}, SEAMLESS_COMPOSITE_MS);
			};

			const compositeSeamlessFrame = (): void => {
				if (!seamlessMode || closed) return;
				scheduleSeamlessComposite();

				const runnerFrame = findActiveRunnerFrame();

				if (seamlessCompositor.getMode() === 'full' || !seamlessOutCtx) {
					seamlessCanvas.hidden = true;
					setGuestWindowsOverlayHidden(false);
					canvasScreen.style.opacity = '';
					if (runnerFrame) runnerFrame.style.opacity = '';
					return;
				}

				syncGuestCursorToContainers();

				// Path 1: Isolated runner sessions (vibeDOS WebGPU/WebGL2/OffscreenCanvas) or VibeRustEngine
				if (typeof session.requestSeamlessFrame === 'function') {
					const frame = session.requestSeamlessFrame();
					const native = session.getNativeDisplaySize();
					const bootUpdate = seamlessBootGuard.updateFrame(frame, {
						isGraphical: native.isGraphical,
						bootSplashVisible: Boolean(osBootSplash?.isVisible()),
					});
					if (bootUpdate.changed) {
						setSeamlessChrome(bootUpdate.shouldComposite);
						if (bootUpdate.statusHint) showStatus(bootUpdate.statusHint);
						syncLeds();
					}
					if (!bootUpdate.shouldComposite) {
						seamlessCanvas.hidden = true;
						setGuestWindowsOverlayHidden(false);
						canvasScreen.style.opacity = '';
						if (runnerFrame) runnerFrame.style.opacity = '';
						return;
					}
					if (!frame || frame.width <= 0 || frame.height <= 0) {
						seamlessCanvas.hidden = true;
						setGuestWindowsOverlayHidden(false);
						canvasScreen.style.opacity = '';
						if (runnerFrame) runnerFrame.style.opacity = '';
						return;
					}
					const w = frame.width;
					const h = frame.height;
					const byteLen = w * h * 4;
					if (frame.rgba.length < byteLen) return;

					const windowRects = readSeamlessGuestWindowRects(w, h);
					const rectsKey = seamlessWindowRectsKey(windowRects);
					// Skip re-compositing only when both framebuffer pixels and guest window rects are unchanged.
					if (frame === seamlessLastFrame && rectsKey === seamlessLastRectsKey) return;
					seamlessLastFrame = frame;
					seamlessLastRectsKey = rectsKey;

					const resized = seamlessCanvas.width !== w || seamlessCanvas.height !== h;
					if (resized) {
						seamlessCanvas.width = w;
						seamlessCanvas.height = h;
					}
					if (!seamlessOutImageData || seamlessOutImageData.width !== w || seamlessOutImageData.height !== h) {
						seamlessOutImageData = seamlessOutCtx.createImageData(w, h);
					}

					// one copy: the compositor clips to guest window rects (or keys out wallpaper fallback) in place
					const out = seamlessOutImageData.data;
					out.set(frame.rgba.subarray(0, byteLen));
					const adaptiveTaskbarPx = Math.max(28, Math.min(44, Math.round(h * 0.06)));
					seamlessCompositor.setTaskbarHeightPx(adaptiveTaskbarPx);
					seamlessCompositor.processFrame(out, w, h, windowRects);
					seamlessOutCtx.putImageData(seamlessOutImageData, 0, 0);
					if (resized) applyDisplayScale();
					if (resized || seamlessCanvas.hidden) syncSeamlessCanvasRect();
					seamlessCanvas.style.display = '';
					seamlessCanvas.hidden = false;
					setGuestWindowsOverlayHidden(true);
					if (runnerFrame) runnerFrame.style.opacity = '0';
					return;
				}

				// Path 2: Fallback in-process canvas session
				const srcCanvas = findActiveGuestCanvas();
				if (!srcCanvas) {
					seamlessCanvas.hidden = true;
					setGuestWindowsOverlayHidden(false);
					canvasScreen.style.opacity = '';
					return;
				}

				const w = srcCanvas.width;
				const h = srcCanvas.height;
				if (w <= 0 || h <= 0) return;

				try {
					if (!seamlessScratchCanvas) {
						seamlessScratchCanvas = document.createElement('canvas');
						seamlessScratchCtx = seamlessScratchCanvas.getContext('2d', { willReadFrequently: true });
					}
					if (!seamlessScratchCtx) return;

					if (seamlessScratchCanvas.width !== w || seamlessScratchCanvas.height !== h) {
						seamlessScratchCanvas.width = w;
						seamlessScratchCanvas.height = h;
					}
					const resized = seamlessCanvas.width !== w || seamlessCanvas.height !== h;
					if (resized) {
						seamlessCanvas.width = w;
						seamlessCanvas.height = h;
					}

					seamlessScratchCtx.clearRect(0, 0, w, h);
					seamlessScratchCtx.drawImage(srcCanvas, 0, 0, w, h);
					const imgData = seamlessScratchCtx.getImageData(0, 0, w, h);
					let hasVisiblePixel = false;
					for (let i = 3; i < imgData.data.length; i += 64) {
						if (imgData.data[i] !== 0) {
							hasVisiblePixel = true;
							break;
						}
					}
					if (!hasVisiblePixel) {
						seamlessCanvas.hidden = true;
						setGuestWindowsOverlayHidden(false);
						srcCanvas.style.opacity = '';
						return;
					}

					// Scale taskbar preservation height proportionally for hi-res guests.
					const adaptiveTaskbarPx = Math.max(28, Math.min(44, Math.round(h * 0.06)));
					const windowRects = readSeamlessGuestWindowRects(w, h);
					seamlessCompositor.setTaskbarHeightPx(adaptiveTaskbarPx);
					seamlessCompositor.processFrame(imgData.data, w, h, windowRects);

					seamlessOutCtx.putImageData(imgData, 0, 0);
					if (resized) applyDisplayScale();
					syncSeamlessCanvasRect();
					seamlessCanvas.style.display = '';
					seamlessCanvas.hidden = false;
					setGuestWindowsOverlayHidden(true);
					srcCanvas.style.opacity = '0';
				} catch {
					// Cross-origin or unreadable canvas: fall back to solid borderless display.
					seamlessCanvas.hidden = true;
					setGuestWindowsOverlayHidden(false);
					srcCanvas.style.opacity = '';
				}
			};

			const applySeamlessHitTestAtClientPoint = (clientX: number, clientY: number): void => {
				if (!seamlessMode || closed) return;
				if (childDialogs.hasOpen() || runtimeMenubar?.isOpen() || miniMenubar?.isOpen()) {
					windowHandle.element.classList.remove('vibebox-seamless-pass-through');
					return;
				}

				// Keep only the centered mini-toolbar hover lip responsive so host desktop edges remain click-through.
				if (!fsToolbarWrap.hidden) {
					const tbRect = fsToolbar.getBoundingClientRect();
					const wrapRect = fsToolbarWrap.getBoundingClientRect();
					const inX = clientX >= tbRect.left - 4 && clientX <= tbRect.right + 4;
					const inY =
						miniToolbarPosition === 'top'
							? clientY >= wrapRect.top && clientY <= Math.max(tbRect.bottom, wrapRect.top + 8)
							: clientY >= Math.min(tbRect.top, wrapRect.bottom - 8) && clientY <= wrapRect.bottom;
					if (inX && inY) {
						windowHandle.element.classList.remove('vibebox-seamless-pass-through');
						return;
					}
				}

				if (seamlessCompositor.getMode() === 'full' || seamlessCanvas.hidden) {
					windowHandle.element.classList.remove('vibebox-seamless-pass-through');
					return;
				}

				const rect = getSeamlessRenderedRect();
				const opaque = seamlessCompositor.isOpaqueAtClientPoint(clientX, clientY, rect);
				windowHandle.element.classList.toggle('vibebox-seamless-pass-through', !opaque);
			};

			const onSeamlessPointerMove = (ev: PointerEvent): void => {
				applySeamlessHitTestAtClientPoint(ev.clientX, ev.clientY);
			};

			const startGuestWindowWatcher = (): void => {
				if (!(session instanceof VibeDosSession) || closed) return;
				session.watchGuestWindows(
					(era, windows) => {
						seamlessWatchedWindows = seamlessChromeActive && era ? windows : null;
						if (closed) return;
						inVmAppHost.syncGuestWindows(windows);
					},
					{ intervalMs: 100 }
				);
			};

			const stopSeamlessCompositor = (): void => {
				if (seamlessTimer) {
					window.clearTimeout(seamlessTimer);
					seamlessTimer = 0;
				}
				if (seamlessHostResizeTimer) {
					window.clearTimeout(seamlessHostResizeTimer);
					seamlessHostResizeTimer = 0;
				}
				seamlessLastFrame = null;
				seamlessLastRectsKey = '';
				seamlessWatchedWindows = null;
				lastSeamlessResizeW = 0;
				lastSeamlessResizeH = 0;
				seamlessCompositor.setGuestWindowRects(null);
				if (seamlessToolbarPeekTimer) {
					window.clearTimeout(seamlessToolbarPeekTimer);
					seamlessToolbarPeekTimer = 0;
				}
				window.removeEventListener('pointermove', onSeamlessPointerMove);
				window.removeEventListener('resize', onSeamlessHostResize);
				session.setSeamlessMode?.(false);
				seamlessCanvas.hidden = true;
				setGuestWindowsOverlayHidden(false);
				canvasScreen.style.opacity = '';
				for (const c of screenEl.querySelectorAll('canvas')) {
					if (c !== seamlessCanvas) c.style.opacity = '';
				}
				const runnerFrame = findActiveRunnerFrame();
				if (runnerFrame) {
					runnerFrame.style.opacity = '';
					runnerFrame.style.background = '#000000';
				}
				windowHandle.element.classList.remove('vibebox-seamless-pass-through');
			};

			const setSeamlessChrome = (active: boolean): void => {
				if (seamlessChromeActive === active) return;
				seamlessChromeActive = active;
				const winEl = windowHandle.element;
				if (active) {
					savedSeamlessGeometry = {
						left: winEl.style.left,
						top: winEl.style.top,
						width: winEl.style.width,
						height: winEl.style.height,
						wasMaximized: windowHandle.isMaximized(),
					};
					if (savedSeamlessGeometry.wasMaximized) {
						windowHandle.toggleMaximize();
					}
					winEl.classList.add('vibebox-window-seamless');
					mainWin.element.classList.add('vibebox-seamless-active');
					viewport.classList.add('vibebox-seamless-active');
					screenEl.classList.add('vibebox-seamless-active');
					viewport.style.background = 'transparent';
					screenEl.style.background = 'transparent';

					// Ask SVGA/Guest Additions capable guests to resize to the host desktop area
					// (the vibeOS desktop below its 26 px panel), aligned to 8px/2px boundaries.
					lastSeamlessResizeW = 0;
					lastSeamlessResizeH = 0;
					requestSeamlessHostDisplaySize();
					applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
					syncSeamlessCanvasRect();
					syncGuestCursorToContainers();
					startGuestWindowWatcher();

					session.setSeamlessMode?.(true, (normX, normY) => {
						const rect = getSeamlessRenderedRect();
						if (rect.width <= 0 || rect.height <= 0) return;
						applySeamlessHitTestAtClientPoint(
							rect.left + normX * rect.width,
							rect.top + normY * rect.height
						);
					});
					const nativeCall = (globalThis as { vibeNative?: { call?: (name: string, arg?: string) => string } }).vibeNative?.call;
					if (typeof nativeCall === 'function') {
						try {
							nativeCall('seamless.takeover', JSON.stringify({ enabled: true }));
						} catch {
							// Ignore when running outside native desktop host.
						}
					}

					seamlessLastFrame = null;
					seamlessLastRectsKey = '';
					window.addEventListener('pointermove', onSeamlessPointerMove, { passive: true });
					window.addEventListener('resize', onSeamlessHostResize, { passive: true });

					// Briefly reveal the mini-toolbar so the user sees its top-edge hover location.
					if (!miniToolbarPinned && showMiniToolbarEnabled) {
						fsToolbarWrap.classList.add('is-pinned');
						if (seamlessToolbarPeekTimer) window.clearTimeout(seamlessToolbarPeekTimer);
						seamlessToolbarPeekTimer = window.setTimeout(() => {
							seamlessToolbarPeekTimer = 0;
							if (!miniToolbarPinned) fsToolbarWrap.classList.remove('is-pinned');
						}, 2600);
					}
				} else {
					if (!miniToolbarPinned) {
						fsToolbarWrap.classList.remove('is-pinned');
					}
					if (seamlessHostResizeTimer) {
						window.clearTimeout(seamlessHostResizeTimer);
						seamlessHostResizeTimer = 0;
					}
					if (seamlessToolbarPeekTimer) {
						window.clearTimeout(seamlessToolbarPeekTimer);
						seamlessToolbarPeekTimer = 0;
					}
					seamlessLastFrame = null;
					seamlessLastRectsKey = '';
					seamlessWatchedWindows = null;
					seamlessCompositor.setGuestWindowRects(null);
					window.removeEventListener('pointermove', onSeamlessPointerMove);
					window.removeEventListener('resize', onSeamlessHostResize);
					session.setSeamlessMode?.(false);
					const nativeCall = (globalThis as { vibeNative?: { call?: (name: string, arg?: string) => string } }).vibeNative?.call;
					if (typeof nativeCall === 'function') {
						try {
							nativeCall('seamless.takeover', JSON.stringify({ enabled: false }));
						} catch {
							// Ignore when running outside native desktop host.
						}
					}
					seamlessCanvas.hidden = true;
					setGuestWindowsOverlayHidden(false);
					canvasScreen.style.opacity = '';
					for (const c of screenEl.querySelectorAll('canvas')) {
						if (c !== seamlessCanvas) c.style.opacity = '';
					}
					winEl.classList.remove('vibebox-window-seamless');
					mainWin.element.classList.remove('vibebox-seamless-active');
					viewport.classList.remove('vibebox-seamless-active');
					screenEl.classList.remove('vibebox-seamless-active');
					viewport.style.background = '#000000';
					screenEl.style.background = '#000000';
					const runnerFrame = findActiveRunnerFrame();
					if (runnerFrame) {
						runnerFrame.style.opacity = '';
						runnerFrame.style.background = '#000000';
						runnerFrame.style.position = '';
						runnerFrame.style.left = '';
						runnerFrame.style.top = '';
						runnerFrame.style.width = '';
						runnerFrame.style.height = '';
					}
					winEl.classList.remove('vibebox-seamless-pass-through');

					if (savedSeamlessGeometry) {
						if (!isWindowInteractivelyMovingOrResizing(winEl)) {
							const sl = Number.parseFloat(savedSeamlessGeometry.left);
							const st = Number.parseFloat(savedSeamlessGeometry.top);
							const sw = Number.parseFloat(savedSeamlessGeometry.width);
							const sh = Number.parseFloat(savedSeamlessGeometry.height);
							if (Number.isFinite(sw) && sw > 0 && Number.isFinite(sh) && sh > 0) {
								windowHandle.setBounds(
									Number.isFinite(sl) ? sl : winEl.offsetLeft,
									Number.isFinite(st) ? st : winEl.offsetTop,
									sw,
									sh
								);
							} else {
								winEl.style.left = savedSeamlessGeometry.left;
								winEl.style.top = savedSeamlessGeometry.top;
								winEl.style.width = savedSeamlessGeometry.width;
								winEl.style.height = savedSeamlessGeometry.height;
							}
							if (savedSeamlessGeometry.wasMaximized && !windowHandle.isMaximized()) {
								windowHandle.toggleMaximize();
							}
						}
						savedSeamlessGeometry = null;
					}
					applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
				}
				applyChromeVisibility();
				syncLeds();
			};

			const applySeamlessMode = (enable: boolean): void => {
				if (seamlessMode === enable) return;
				if (enable && fullscreenMode) {
					applyFullscreenMode(false);
				}

				if (enable) {
					seamlessMode = true;
					seamlessBootGuard.requestEnable();
					const native = session.getNativeDisplaySize();
					if (native.isGraphical && !osBootSplash?.isVisible() && typeof session.requestSeamlessFrame !== 'function') {
						setSeamlessChrome(true);
						showStatus(
							`Seamless mode enabled (press ${hostKeyLabel(vm.hostKey)}+L or click Restore in the mini-toolbar)`
						);
					} else {
						showStatus(seamlessBootGuard.getStatusHint() ?? 'Seamless mode waiting for desktop...');
					}
					scheduleSeamlessComposite();
				} else {
					seamlessMode = false;
					seamlessBootGuard.requestDisable();
					setSeamlessChrome(false);
					stopSeamlessCompositor();
					showStatus('Exited seamless mode');
				}
				applyChromeVisibility();
				syncLeds();
				restoreScreenFocus();
			};

			// Authentic VirtualBox UIMessageCenter::remindAboutGoingSeamless confirmation dialog
			const openSeamlessConfirmDialog = (): void => {
				const hostLabel = hostKeyLabel(vm.hostKey);
				openRuntimeDialogWindow({
					title: 'vibeBox - Information',
					width: 450,
					height: 215,
					resizable: false,
					build: (w) => {
						const body = document.createElement('div');
						body.className = 'vibebox-confirm-body';

						const icon = document.createElement('img');
						icon.className = 'vb-icon vibebox-confirm-icon';
						icon.src = VBOX_ICON_URL('VirtualBox_32px.png');
						icon.width = 32;
						icon.height = 32;
						icon.alt = '';
						icon.draggable = false;

						const textCol = document.createElement('div');
						textCol.className = 'vibebox-confirm-text';

						const msg = document.createElement('p');
						msg.className = 'vibebox-confirm-msg';
						msg.textContent =
							'The virtual machine window will be now switched to Seamless (Immersive) mode.';

						const detail = document.createElement('p');
						detail.className = 'vibebox-confirm-detail';
						detail.textContent =
							`Guest windows and the guest taskbar will integrate directly onto your host desktop with live click-through. ` +
							`Exit at any time with ${hostLabel}+L or the floating bottom mini-toolbar "Exit Seamless" button.`;

						const suppressLabel = document.createElement('label');
						suppressLabel.className = 'vqt-checkbox vibebox-suppress-check';
						const suppressInput = document.createElement('input');
						suppressInput.type = 'checkbox';
						suppressInput.checked = true;
						suppressLabel.append(suppressInput, document.createTextNode('Do not show this message again'));

						textCol.append(msg, detail, suppressLabel);
						body.append(icon, textCol);

						const switchBtn = document.createElement('button');
						switchBtn.type = 'button';
						switchBtn.className = 'vqt-pushbutton vqt-default';
						switchBtn.textContent = 'Switch';
						switchBtn.addEventListener('click', () => {
							if (suppressInput.checked) {
								setSeamlessConfirmSkipped(true);
							}
							w.close();
							applySeamlessMode(true);
						});

						const cancelBtn = document.createElement('button');
						cancelBtn.type = 'button';
						cancelBtn.className = 'vqt-pushbutton';
						cancelBtn.textContent = 'Cancel';
						cancelBtn.addEventListener('click', () => w.close());

						return {
							body,
							footerButtons: [switchBtn, cancelBtn],
							initialFocus: switchBtn,
							rootClass: 'vibebox-confirm-window',
							bodyClass: 'vibebox-dialog-body',
						};
					},
				});
			};

			const toggleSeamlessMode = (): void => {
				if (seamlessMode) {
					applySeamlessMode(false);
					return;
				}
				if (isSeamlessConfirmSkipped()) {
					applySeamlessMode(true);
					return;
				}
				openSeamlessConfirmDialog();
			};

			const applyScaledMode = (enable: boolean): void => {
				scaledMode = enable;
				applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
				showStatus(
					scaledMode
						? `Scaled mode enabled (press ${hostKeyLabel(vm.hostKey)}+C to exit)`
						: 'Scaled mode disabled'
				);
			};

			const toggleScaledMode = (): void => {
				if (scaledMode) {
					applyScaledMode(false);
					return;
				}
				if (isWarningSuppressed('confirmScaledMode')) {
					applyScaledMode(true);
					return;
				}
				openWarningDialog({
					title: 'vibeBox - Question',
					iconFile: 'VirtualBox_32px.png',
					message: 'You are about to switch the virtual machine window into Scaled mode.',
					detail: `You can switch back at any time by pressing ${hostKeyLabel(vm.hostKey)}+C.`,
					warningKey: 'confirmScaledMode',
					confirmLabel: 'Switch',
					onConfirm: () => applyScaledMode(true),
				});
			};

			const toggleAutoResizeGuest = (): void => {
				autoResizeGuest = !autoResizeGuest;
				if (!autoResizeGuest) scaledMode = false;
				applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
				showStatus(autoResizeGuest ? 'Auto-resize guest display enabled' : 'Auto-resize guest display disabled');
			};

			const setVirtualScreenScale = (pct: number | 'auto'): void => {
				if (pct === 'auto') {
					scaledMode = false;
					autoResizeGuest = true;
					applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
					showStatus('Virtual Screen 1: Auto-fit');
				} else {
					scaledMode = false;
					autoResizeGuest = false;
					scalePercent = pct;
					applyDisplayScale();
				if (
					windowHandle.element.classList.contains('is-focused') &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen()
				) {
					focusVmDisplay();
				}
					showStatus(`Virtual Screen 1 scale: ${pct}%`);
				}
			};

			const togglePause = (): void => {
				if (!session.getInstance()) return;
				if (session.isPaused()) {
					session.resume();
					focusVmDisplay();
					showStatus('Running');
				} else {
					void session.pause();
					showStatus('Paused');
				}
				syncPauseOverlay();
				updateWindowTitle();
			};

			// Status Bar: Real VirtualBox 16px PNG LED Indicators with SVG fallback
			interface LedItem {
				id: string;
				el: HTMLButtonElement;
				iconWrap: HTMLSpanElement;
				img: HTMLImageElement | null;
				labelEl?: HTMLSpanElement;
				currentFile: string;
				activeFlash: 'none' | 'read' | 'write';
				lastFlashAt: number;
				timer: number;
				lastTitle: string;
				lastEnabled: boolean | null;
			}

			const leds = new Map<string, LedItem>();

			const setLedIconFile = (item: LedItem, filename: string): void => {
				if (item.currentFile === filename) return;
				item.currentFile = filename;
				if (item.img) {
					item.img.src = VBOX_ICON_URL(filename);
				}
			};

			const makeLed = (
				id: string,
				options?: { clickable?: boolean; text?: string; onClick?: () => void }
			): LedItem => {
				const spec = LED_ICONS[id];
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vibebox-led';
				if (options?.clickable) btn.classList.add('vibebox-led-clickable');
				btn.dataset.led = id;

				const iconWrap = document.createElement('span');
				iconWrap.className = 'vibebox-led-icon';

				const img = document.createElement('img');
				img.width = 16;
				img.height = 16;
				img.alt = '';
				img.draggable = false;
				img.style.display = 'block';
				img.style.width = '16px';
				img.style.height = '16px';
				img.src = VBOX_ICON_URL(spec.idle);
				iconWrap.appendChild(img);
				btn.appendChild(iconWrap);

				let labelEl: HTMLSpanElement | undefined;
				if (options?.text !== undefined) {
					labelEl = document.createElement('span');
					labelEl.className = 'vibebox-led-text';
					labelEl.textContent = options.text;
					btn.appendChild(labelEl);
				}

				if (options?.onClick) {
					btn.addEventListener('click', options.onClick);
				}

				statusBar.addPermanentWidget(btn);
				const item: LedItem = {
					id,
					el: btn,
					iconWrap,
					img,
					labelEl,
					currentFile: spec.idle,
					activeFlash: 'none',
					lastFlashAt: 0,
					timer: 0,
					lastTitle: '',
					lastEnabled: null,
				};

				img.onerror = () => {
					// Graceful fallback to inline SVG if PNG icon asset is missing
					item.img = null;
					iconWrap.innerHTML = vboxIcon(spec.fallbackSvg, 14);
				};

				leds.set(id, item);
				return item;
			};

			const applyLedBaseIcon = (item: LedItem): void => {
				const spec = LED_ICONS[item.id];
				if (!spec) return;
				if (item.id === 'hostkey') {
					setLedIconFile(item, hostKeyHeld && spec.pressed ? spec.pressed : spec.idle);
					return;
				}
				if (item.activeFlash === 'read' && spec.read) {
					setLedIconFile(item, spec.read);
					return;
				}
				if (item.activeFlash === 'write' && spec.write) {
					setLedIconFile(item, spec.write);
					return;
				}
				const enabled = item.lastEnabled !== false;
				setLedIconFile(item, enabled ? spec.idle : (spec.disabled ?? spec.idle));
			};

			// Coalesced 150ms LED flash persistence swapping the real 16px VirtualBox PNG artwork
			const pulseLed = (id: string, kind: 'read' | 'write'): void => {
				const item = leds.get(id);
				if (!item) return;
				const now = performance.now();
				if (item.activeFlash === kind && now - item.lastFlashAt < 60) {
					return;
				}
				item.lastFlashAt = now;
				if (item.activeFlash !== kind) {
					item.activeFlash = kind;
					applyLedBaseIcon(item);
				}
				if (item.timer) window.clearTimeout(item.timer);
				item.timer = window.setTimeout(() => {
					item.timer = 0;
					item.activeFlash = 'none';
					applyLedBaseIcon(item);
				}, 150);
			};

			let micInputEnabled = false;
			let micCapture: BrowserMicCapture | null = null;

			const isAudioInputEnabled = (): boolean => {
				const micSession = session as VmSession & { isMicEnabled?: () => boolean };
				return typeof micSession.isMicEnabled === 'function' ? micSession.isMicEnabled() : micInputEnabled;
			};

			const toggleAudioInput = (): void => {
				const micSession = session as VmSession & {
					setMicEnabled?: (enabled: boolean) => void;
					isMicEnabled?: () => boolean;
				};
				const nextEnabled = !isAudioInputEnabled();
				micInputEnabled = nextEnabled;
				if (typeof micSession.setMicEnabled === 'function') {
					micSession.setMicEnabled(nextEnabled);
					showStatus(nextEnabled ? 'Audio input enabled' : 'Audio input disabled');
					return;
				}
				if (!micCapture) {
					micCapture = new BrowserMicCapture({
						onPcm: () => {},
						onStateChange: (state) => {
							if (state === 'denied') {
								micInputEnabled = false;
								showStatus('Audio input permission denied');
							} else if (state === 'unavailable') {
								micInputEnabled = false;
								showStatus('Audio input unavailable');
							}
						},
					});
				}
				if (nextEnabled) {
					void micCapture.start().then((ok) => {
						if (ok) {
							showStatus('Audio input enabled');
						}
					});
				} else {
					micCapture.stop();
					showStatus('Audio input disabled');
				}
			};

			const toggleAudioMute = (): void => {
				const nextMuted = !session.isAudioMuted();
				session.setAudioMuted(nextMuted);
				syncLeds();
				showStatus(nextMuted ? 'Audio output muted' : 'Audio output enabled');
			};

			const toggleNetworkCable = (): void => {
				const adapter = vm.adapters[0];
				if (!adapter || !adapter.enabled || adapter.attachment === 'none') {
					showStatus('Network Adapter 1 is disabled');
					return;
				}
				const nextConnected = !session.isCableConnected();
				session.setCableConnected(nextConnected);
				const updatedAdapters = vm.adapters.map((a, idx) =>
					idx === 0 ? { ...a, cableConnected: nextConnected } : a
				);
				vm = { ...vm, adapters: updatedAdapters };
				vibeBoxStore.upsertVm(vm);
				syncLeds();
				showStatus(nextConnected ? 'Network cable connected' : 'Network cable disconnected');
			};

			const takeScreenshot = (): void => {
				const dataUrl = session.captureScreenshot();
				if (!dataUrl) {
					showStatus('Screenshot unavailable (display not ready)');
					return;
				}
				const a = document.createElement('a');
				a.href = dataUrl;
				a.download = `${vm.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-screenshot.png`;
				a.click();
				showStatus('Screenshot saved');
			};

			const isPointerLocked = (): boolean => {
				if (session.isPointerLocked?.()) return true;
				const lockEl = document.pointerLockElement;
				return Boolean(lockEl && (screenEl.contains(lockEl) || lockEl === document.body));
			};

			const releasePointerLock = (): void => {
				if (document.pointerLockElement) document.exitPointerLock?.();
				session.unlockMouse?.();
			};

			const toggleMouseIntegration = (): void => {
				mouseIntegration = !mouseIntegration;
				session.setMouseIntegration?.(mouseIntegration);
				if (mouseIntegration) {
					releasePointerLock();
					showStatus('Mouse integration enabled');
				} else {
					releasePointerLock();
					showStatus(`Mouse integration disabled (click screen to capture, ${hostKeyLabel(vm.hostKey)} to release)`);
				}
				syncLeds();
			};

			// Create VirtualBox status bar LEDs in exact VirtualBox 7.x order
			makeLed('hd');
			makeLed('cd');
			makeLed('fd');
			makeLed('audio', { clickable: true, onClick: toggleAudioMute });
			makeLed('nw', { clickable: true, onClick: toggleNetworkCable });
			makeLed('usb', {
				clickable: true,
				onClick: () => callbacks?.openSettings?.(vmId, 'usb', windowHandle),
			});
			makeLed('sf', {
				clickable: true,
				onClick: () => callbacks?.openSettings?.(vmId, 'shared-folders', windowHandle),
			});
			makeLed('video', { clickable: true, onClick: takeScreenshot });
			makeLed('mouse', { clickable: true, onClick: toggleMouseIntegration });
			const seamlessLed = makeLed('seamless', {
				clickable: true,
				onClick: toggleSeamlessMode,
			});
			seamlessLed.el.classList.add('vibebox-led-seamless');

			const perfLedBtn = document.createElement('button');
			perfLedBtn.type = 'button';
			perfLedBtn.className = 'vibebox-led vibebox-led-clickable';
			perfLedBtn.dataset.led = 'perf';
			const perfLedImg = document.createElement('img');
			perfLedImg.width = 16;
			perfLedImg.height = 16;
			perfLedImg.alt = '';
			perfLedImg.draggable = false;
			perfLedImg.style.display = 'block';
			perfLedImg.style.width = '16px';
			perfLedImg.style.height = '16px';
			perfLedImg.src = VBOX_ICON_URL('performance_monitor_16px.png');
			perfLedBtn.appendChild(perfLedImg);
			perfLedBtn.addEventListener('click', togglePerfOverlay);
			statusBar.addPermanentWidget(perfLedBtn);
			syncPerfLed = (): void => {
				const on = perfOverlay.isEnabled();
				perfLedBtn.classList.toggle('vibebox-led-active', on);
				perfLedBtn.classList.toggle('vibebox-led-inactive', !on);
				perfLedBtn.title = on
					? 'Profile Viewer Overlay: Visible (F12 to hide)'
					: 'Profile Viewer Overlay: Hidden (F12 to show)';
			};
			syncPerfLed();

			const hostKeyLed = makeLed('hostkey', { text: hostKeyLabel(vm.hostKey) });

			const setLedState = (item: LedItem | undefined, enabled: boolean, title: string): void => {
				if (!item) return;
				if (item.lastEnabled !== enabled) {
					item.lastEnabled = enabled;
					item.el.classList.toggle('vibebox-led-active', enabled);
					item.el.classList.toggle('vibebox-led-inactive', !enabled);
					applyLedBaseIcon(item);
				}
				if (item.lastTitle !== title) {
					item.lastTitle = title;
					item.el.title = title;
				}
			};

			const syncLeds = (): void => {
				const stats = session.getStats();

				const hdPresent = Boolean(vm.storage.hda && vm.storage.hda.source !== 'none');
				setLedState(
					leds.get('hd'),
					hdPresent,
					hdPresent
						? `Hard Disk: ${vm.storage.hda?.label || 'Attached'} (Reads: ${stats.diskReads}, Writes: ${stats.diskWrites})`
						: 'Hard Disk: Not attached'
				);

				const cdPresent = Boolean(vm.storage.cdrom && vm.storage.cdrom.source !== 'none');
				setLedState(
					leds.get('cd'),
					cdPresent,
					cdPresent ? `Optical Drive: ${vm.storage.cdrom?.label || 'Attached'}` : 'Optical Drive: Empty'
				);

				const fdPresent = Boolean(vm.storage.fda && vm.storage.fda.source !== 'none');
				setLedState(
					leds.get('fd'),
					fdPresent,
					fdPresent ? `Floppy Drive: ${vm.storage.fda?.label || 'Attached'}` : 'Floppy Drive: Empty'
				);

				const audioActive = vm.audioEnabled && !session.isAudioMuted();
				setLedState(
					leds.get('audio'),
					audioActive,
					`Audio (${vm.audioController.toUpperCase()}): ${audioActive ? 'Enabled' : 'Muted'} (click to toggle)`
				);

				const adapter = vm.adapters[0];
				const nwEnabled = Boolean(adapter?.enabled && adapter.attachment !== 'none');
				const nwConnected = nwEnabled && session.isCableConnected();
				const modeStr = adapter ? attachmentLabel(adapter.attachment) : 'Not attached';
				const lanStr = adapter?.networkName ? ` (${adapter.networkName})` : '';
				const macStr = adapter?.mac ?? '00:00:00:00:00:00';
				setLedState(
					leds.get('nw'),
					nwConnected,
					`Network Adapter 1: ${modeStr}${lanStr}\n` +
						`MAC: ${macStr}\n` +
						`Cable: ${nwConnected ? 'Connected' : 'Disconnected'}\n` +
						`TX: ${stats.net.txPackets} pkts (${formatBytes(stats.net.txBytes)}) | RX: ${stats.net.rxPackets} pkts (${formatBytes(stats.net.rxBytes)})\n` +
						`(Click to ${nwConnected ? 'disconnect' : 'connect'} cable)`
				);

				setLedState(
					leds.get('usb'),
					vm.usbEnabled,
					vm.usbEnabled ? 'USB Controller: Enabled' : 'USB Controller: Disabled'
				);

				const sfCount = vm.sharedFolders.length;
				setLedState(
					leds.get('sf'),
					sfCount > 0,
					sfCount > 0 ? `Shared Folders: ${sfCount} configured` : 'Shared Folders: None'
				);

				const gfxCtrl = vm.graphicsController ?? defaultGraphicsController(vm);
				const accel3dConfigured =
					is3dCapableController(gfxCtrl) &&
					(typeof vm.enable3d === 'boolean' ? vm.enable3d : defaultEnable3d(vm));
				const gpuInfo = session instanceof VibeDosSession ? session.getGpuInfo() : null;
				const gpuBackendLabel = gpuInfo
					? gpuInfo.backend === 'webgpu'
						? 'WebGPU 3D'
						: gpuInfo.backend === 'webgl2'
							? 'WebGL2 3D'
							: '2D Canvas'
					: accel3dConfigured
						? '3D Acceleration'
						: '2D Canvas';
				setLedState(
					leds.get('video'),
					true,
					`Display (${gfxCtrl}, ${vm.vgaMemoryMb} MB VRAM, ${gpuBackendLabel}) - click to capture PNG`
				);

				const locked = isPointerLocked();
				const mouseActive = locked || mouseIntegration || guestAbsoluteMouse;
				setLedState(
					leds.get('mouse'),
					mouseActive,
					locked
						? `Mouse Captured (press ${hostKeyLabel(vm.hostKey)} to release)`
						: mouseIntegration
							? 'Mouse Integration: Enabled (Host+I to toggle)'
							: 'Mouse Integration: Disabled (click screen to capture pointer)'
				);

				setLedState(
					seamlessLed,
					seamlessMode,
					`Seamless Mode (${hostKeyLabel(vm.hostKey)}+L) - Integrate guest windows onto the desktop`
				);
				seamlessLed.el.classList.toggle('vibebox-led-seamless-on', seamlessMode);
				seamlessLed.el.classList.toggle(
					'vibebox-led-seamless-waiting',
					seamlessMode && !seamlessBootGuard.isCompositingActive()
				);

				if (hostKeyLed.labelEl) {
					const label = hostKeyLabel(vm.hostKey);
					if (hostKeyLed.labelEl.textContent !== label) hostKeyLed.labelEl.textContent = label;
				}
				setLedState(
					hostKeyLed,
					true,
					`Host Key: ${hostKeyLabel(vm.hostKey)} (${hostKeyHeld ? 'Pressed' : 'Idle'})`
				);
				applyLedBaseIcon(hostKeyLed);
			};

			// Transient Xfwm4 dialog helpers (all VirtualBox dialogs open as real DesktopWindows)
			const ensureDialogsVisible = (): void => {
				if (document.fullscreenElement === mainWin.element && document.exitFullscreen) {
					void document.exitFullscreen().catch(() => {});
				}
			};

			const restoreScreenFocus = (): void => {
				if (!closed && !allowClose && !childDialogs.hasOpen()) {
					screenEl.focus({ preventScroll: true });
				}
			};

			const openRuntimeDialogWindow = (spec: {
				title: string;
				width: number;
				height: number;
				resizable?: boolean;
				build: (w: DesktopWindow) => {
					body: HTMLElement;
					footerButtons: HTMLElement[];
					initialFocus?: HTMLElement | null;
					rootClass?: string;
					bodyClass?: string;
					onCleanup?: () => void;
				};
			}): DesktopWindow => {
				ensureDialogsVisible();
				const dlgWin = api.openWindow({
					title: spec.title,
					icon: VBOX_WINDOW_ICON,
					width: spec.width,
					height: spec.height,
					resizable: spec.resizable ?? false,
					position: 'center',
					render: (w) => {
						childDialogs.add(w);
						const built = spec.build(w);

						const root = document.createElement('div');
						root.className = built.rootClass
							? `vibebox-settings ${built.rootClass}`
							: 'vibebox-settings vibebox-dialog-window';

						const bodyWrap = document.createElement('div');
						bodyWrap.className = built.bodyClass ?? 'vibebox-dialog-body';
						bodyWrap.appendChild(built.body);

						const footer = document.createElement('div');
						footer.className = 'vqt-dialog-footer';
						for (const btn of built.footerButtons) footer.appendChild(btn);

						root.append(bodyWrap, footer);
						w.content.replaceChildren(root);

						const focusEl = built.initialFocus ?? built.footerButtons[0] ?? null;
						queueMicrotask(() => {
							if (focusEl?.isConnected) focusEl.focus({ preventScroll: true });
						});

						const unbindEscape = bindDialogEscape(w);
						return () => {
							unbindEscape();
							childDialogs.remove(w);
							built.onCleanup?.();
							restoreScreenFocus();
						};
					},
				});
				dlgWin.setTransientFor(windowHandle);
				dlgWin.setModal(true);
				return dlgWin;
			};

			const openWarningDialog = (opts: {
				title: string;
				iconFile: string;
				message: string;
				detail: string;
				warningKey: VibeBoxWarningKey;
				confirmLabel: string;
				onConfirm: () => void;
			}): void => {
				ensureDialogsVisible();
				openManagerConfirmDialog(api, windowHandle, {
					title: opts.title,
					iconFile: opts.iconFile,
					message: opts.message,
					detail: opts.detail,
					warningKey: opts.warningKey,
					width: 430,
					height: 185,
					tracker: childDialogs,
					onClose: restoreScreenFocus,
					buttons: [
						{ id: 'confirm', label: opts.confirmLabel, isDefault: true, suppressesWarning: true },
						{ id: 'cancel', label: 'Cancel' },
					],
					onResult: (choice) => {
						if (choice === 'confirm') opts.onConfirm();
					},
				});
			};

			// Authentic VirtualBox 7.0 UICloseMachineDialog as a real Xfwm4 window with dimmed grayscale framebuffer
			const openCloseVmDialog = (): void => {
				if (closed) return;
				if (closeDialogWin) {
					closeDialogWin.focus();
					return;
				}
				const snaps = vibeBoxStore.getSnapshots(vmId);
				const latestSnap = snaps.length > 0 ? snaps[snaps.length - 1] : null;

				closeDialogOpen = true;
				const wasPausedBeforeClose = session.isPaused();
				pausedByCloseDialog = false;
				if (!wasPausedBeforeClose) {
					void session.pause();
					pausedByCloseDialog = true;
				}
				showStatus('Paused');
				updateWindowTitle();
				syncLeds();
				syncPauseOverlay();

				closeDialogWin = openRuntimeDialogWindow({
					title: 'Close Virtual Machine',
					width: 390,
					height: 268,
					resizable: false,
					build: (w) => {
						const content = document.createElement('div');
						content.className = 'vibebox-close-dialog';

						const icon = document.createElement('img');
						icon.className = 'vb-icon vibebox-close-icon';
						icon.src = VBOX_ICON_URL('VirtualBox_32px.png');
						icon.width = 32;
						icon.height = 32;
						icon.alt = '';
						icon.draggable = false;

						const main = document.createElement('div');
						main.className = 'vibebox-close-main';

						const lead = document.createElement('p');
						lead.className = 'vibebox-modal-lead';
						lead.style.margin = '0';
						lead.textContent = 'You want to:';
						main.appendChild(lead);

						const optionsWrap = document.createElement('div');
						optionsWrap.className = 'vibebox-close-options';

						const options: Array<{
							value: 'save' | 'acpi' | 'poweroff';
							label: string;
							iconFile: string;
						}> = [
							{
								value: 'save',
								label: 'Save the machine state',
								iconFile: 'state_saved_16px.png',
							},
							{
								value: 'acpi',
								label: 'Send the shutdown signal',
								iconFile: 'vm_poweroff_16px.png',
							},
							{
								value: 'poweroff',
								label: 'Power off the machine',
								iconFile: 'state_powered_off_16px.png',
							},
						];

						let selected: 'save' | 'acpi' | 'poweroff' = 'poweroff';
						const radioName = `vibebox-close-mode-${vmId}`;

						const restoreCheckLabel = document.createElement('label');
						restoreCheckLabel.className = 'vqt-checkbox vibebox-close-subcheck';
						const restoreCheck = document.createElement('input');
						restoreCheck.type = 'checkbox';
						const restoreText = document.createElement('span');
						restoreText.textContent = latestSnap
							? `Restore current snapshot '${latestSnap.name}'`
							: 'Restore current snapshot';
						restoreCheckLabel.append(restoreCheck, restoreText);

						const syncRestoreCheckState = (): void => {
							const enabled = Boolean(latestSnap && selected === 'poweroff');
							restoreCheck.disabled = !enabled;
							if (!enabled) restoreCheck.checked = false;
							restoreCheckLabel.classList.toggle('vqt-disabled', !enabled);
						};

						for (const opt of options) {
							const row = document.createElement('label');
							row.className = 'vibebox-close-radio-row';
							const radio = document.createElement('input');
							radio.type = 'radio';
							radio.name = radioName;
							radio.value = opt.value;
							radio.checked = opt.value === selected;
							radio.addEventListener('change', () => {
								if (radio.checked) {
									selected = opt.value;
									syncRestoreCheckState();
								}
							});
							const optIcon = document.createElement('img');
							optIcon.className = 'vb-icon';
							optIcon.src = VBOX_ICON_URL(opt.iconFile);
							optIcon.width = 16;
							optIcon.height = 16;
							optIcon.alt = '';
							optIcon.draggable = false;

							const labelSpan = document.createElement('span');
							labelSpan.className = 'vibebox-close-radio-label';
							labelSpan.textContent = opt.label;

							row.append(radio, optIcon, labelSpan);
							optionsWrap.appendChild(row);
						}

						syncRestoreCheckState();
						optionsWrap.appendChild(restoreCheckLabel);
						main.appendChild(optionsWrap);
						content.append(icon, main);

						const okBtn = document.createElement('button');
						okBtn.type = 'button';
						okBtn.className = 'vqt-pushbutton vqt-default';
						okBtn.textContent = 'OK';
						okBtn.addEventListener('click', () => {
							okBtn.disabled = true;
							void (async () => {
								if (selected === 'save') {
									closeDialogOpen = false;
									syncPauseOverlay();
									const saved = await performSaveStateAndClose();
									if (!saved) {
										closeDialogOpen = true;
										syncPauseOverlay();
										okBtn.disabled = false;
									}
									return;
								}

								if (selected === 'acpi') {
									closeDialogOpen = false;
									pausedByCloseDialog = false;
									if (session.isPaused()) {
										session.resume();
									}
									updateWindowTitle();
									syncLeds();
									syncPauseOverlay();
									w.close();
									triggerAcpiShutdown(true);
									return;
								}

								if (restoreCheck.checked && latestSnap?.stateBytes) {
									try {
										await session.restoreState(latestSnap.stateBytes.slice(0));
									} catch {
										// ignore restore errors during power off
									}
								}

								pausedByCloseDialog = false;
								closeDialogOpen = false;
								syncPauseOverlay();
								allowClose = true;
								w.close();
								windowHandle.close();
							})();
						});

						const cancelBtn = document.createElement('button');
						cancelBtn.type = 'button';
						cancelBtn.className = 'vqt-pushbutton';
						cancelBtn.textContent = 'Cancel';
						cancelBtn.addEventListener('click', () => w.close());

						const onCloseDialogKeyDown = (event: KeyboardEvent): void => {
							if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
								if (!okBtn.disabled) {
									event.preventDefault();
									event.stopPropagation();
									okBtn.click();
								}
							} else if (event.key === 'Escape') {
								event.preventDefault();
								event.stopPropagation();
								w.close();
							}
						};
						w.element.addEventListener('keydown', onCloseDialogKeyDown, true);
						if (typeof requestAnimationFrame === 'function') {
							requestAnimationFrame(() => {
								if (closeDialogWin === w && !okBtn.disabled) okBtn.focus();
							});
						}

						return {
							body: content,
							footerButtons: [okBtn, cancelBtn],
							initialFocus: okBtn,
							rootClass: 'vibebox-close-window',
							onCleanup: () => {
								if (closeDialogWin === w) closeDialogWin = null;
								const shouldResume =
									!wasPausedBeforeClose &&
									pausedByCloseDialog &&
									!allowClose &&
									!closed &&
									!savingStateInProgress;
								if (!savingStateInProgress) {
									pausedByCloseDialog = false;
								}
								closeDialogOpen = false;
								if (shouldResume && session.isPaused()) {
									session.resume();
									focusVmDisplay();
									showStatus(osBootSplash?.isVisible() ? bootProgressStatusText : 'Running');
									updateWindowTitle();
									syncLeds();
								}
								syncPauseOverlay();
							},
						};
					},
				});
			};
			requestCloseDialog = openCloseVmDialog;

			// Authentic VirtualBox Reset Confirmation Dialog (toggleable via "Do not show this message again")
			const performReset = (): void => {
				startBiosSplash();
				session.reset();
				emulatorReady = true;
				syncPauseOverlay();
				showStatus('Machine reset');
				updateWindowTitle();
			};

			const openResetConfirmDialog = (): void => {
				if (!session.getInstance()) return;
				if (isWarningSuppressed('confirmReset')) {
					performReset();
					return;
				}
				openWarningDialog({
					title: 'vibeBox - Question',
					iconFile: 'VirtualBox_32px.png',
					message: `Are you sure you want to reset the machine "${cleanVmDisplayName(vm.name)}"?`,
					detail: 'This will cause any unsaved data in the guest operating system to be lost.',
					warningKey: 'confirmReset',
					confirmLabel: 'Reset',
					onConfirm: performReset,
				});
			};

			// Authentic VirtualBox Session Information Dialog
			const openSessionInfoDialog = (): void => {
				const stats = session.getStats();
				const native = session.getNativeDisplaySize();
				const adapter = vm.adapters[0];

				openRuntimeDialogWindow({
					title: `${cleanVmDisplayName(vm.name)} - Session Information`,
					width: 440,
					height: 330,
					resizable: false,
					build: (w) => {
						const content = document.createElement('div');
						content.style.display = 'flex';
						content.style.flexDirection = 'column';
						content.style.gap = '6px';

						const sessionGfxCtrl = vm.graphicsController ?? defaultGraphicsController(vm);
						const sessionAccel3d =
							is3dCapableController(sessionGfxCtrl) &&
							(typeof vm.enable3d === 'boolean' ? vm.enable3d : defaultEnable3d(vm));
						const sessionGpu = session instanceof VibeDosSession ? session.getGpuInfo() : null;
						const sessionAccelLabel = sessionGpu
							? sessionGpu.backend === 'webgpu'
								? `3D Enabled (WebGPU: ${sessionGpu.adapterName})`
								: sessionGpu.backend === 'webgl2'
									? `3D Enabled (WebGL2: ${sessionGpu.adapterName})`
									: 'Disabled (2D Canvas)'
							: sessionAccel3d
								? '3D Enabled (WebGPU / WebGL2)'
								: 'Disabled (2D Canvas)';

						const rows: Array<[string, string]> = [
							['Machine Name', cleanVmDisplayName(vm.name)],
							['Operating System', cleanVmDisplayName(vm.osLabel)],
							['State', stateTitleTag(vibeBoxStore.getState(vmId))],
							['Base Memory', `${vm.memoryMb} MB`],
							['Video Memory', `${vm.vgaMemoryMb} MB`],
							['Graphics Controller', sessionGfxCtrl],
							['Acceleration', sessionAccelLabel],
							['Screen Resolution', `${native.width}x${native.height} (${native.isGraphical ? 'Graphics' : 'Text'})`],
							['Boot Order', vm.bootOrder.map((d) => d.toUpperCase()).join(', ')],
							['Uptime', formatUptime(stats.uptimeMs)],
							['Disk I/O', `${stats.diskReads} reads, ${stats.diskWrites} writes`],
							[
								'Network Adapter 1',
								adapter?.enabled
									? `${attachmentLabel(adapter.attachment)} (${adapter.mac})`
									: 'Disabled',
							],
							[
								'Network Traffic',
								`TX ${stats.net.txPackets} pkts (${formatBytes(stats.net.txBytes)}) / RX ${stats.net.rxPackets} pkts (${formatBytes(stats.net.rxBytes)})`,
							],
							['Host Key', hostKeyLabel(vm.hostKey)],
						];

						for (const [k, v] of rows) {
							const row = document.createElement('div');
							row.className = 'vibebox-kv-row';
							const keyEl = document.createElement('div');
							keyEl.className = 'vibebox-kv-key';
							keyEl.textContent = k;
							const valEl = document.createElement('div');
							valEl.className = 'vibebox-kv-val';
							valEl.textContent = v;
							row.append(keyEl, valEl);
							content.appendChild(row);
						}

						const closeBtn = document.createElement('button');
						closeBtn.type = 'button';
						closeBtn.className = 'vqt-pushbutton vqt-default';
						closeBtn.textContent = 'Close';
						closeBtn.addEventListener('click', () => w.close());

						return {
							body: content,
							footerButtons: [closeBtn],
							initialFocus: closeBtn,
						};
					},
				});
			};

			const openTakeSnapshotDialog = (): void => {
				openRuntimeDialogWindow({
					title: 'Take Snapshot of Virtual Machine',
					width: 420,
					height: 225,
					resizable: false,
					build: (w) => {
						const content = document.createElement('div');
						content.className = 'vqt-form-grid';

						const existingSnaps = vibeBoxStore.getSnapshots(vmId);
						const nameLabel = document.createElement('label');
						nameLabel.textContent = 'Snapshot Name:';
						const nameInput = document.createElement('input');
						nameInput.type = 'text';
						nameInput.className = 'vqt-lineedit';
						nameInput.value = `Snapshot ${existingSnaps.length + 1}`;

						const descLabel = document.createElement('label');
						descLabel.textContent = 'Description:';
						const descInput = document.createElement('textarea');
						descInput.className = 'vqt-textedit';
						descInput.rows = 3;
						descInput.placeholder = 'Optional notes about this machine state';

						content.append(nameLabel, nameInput, descLabel, descInput);

						const cancelBtn = document.createElement('button');
						cancelBtn.type = 'button';
						cancelBtn.className = 'vqt-pushbutton';
						cancelBtn.textContent = 'Cancel';
						cancelBtn.addEventListener('click', () => w.close());

						const okBtn = document.createElement('button');
						okBtn.type = 'button';
						okBtn.className = 'vqt-pushbutton vqt-default';
						okBtn.textContent = 'OK';
						okBtn.addEventListener('click', () => {
							const snapName = nameInput.value.trim() || `Snapshot ${existingSnaps.length + 1}`;
							okBtn.disabled = true;
							showStatus(`Taking snapshot "${snapName}"...`);
							void (async () => {
								try {
									const stateBytes = await session.saveState();
									const previewDataUrl = session.capturePreview() ?? undefined;
									vibeBoxStore.addSnapshot(vmId, {
										id: `snap-${Date.now().toString(36)}`,
										name: snapName,
										description: descInput.value.trim(),
										createdAt: Date.now(),
										engine: vibeDosEngineOf(vm),
										stateBytes,
										previewDataUrl,
									});
									w.close();
									showStatus(`Snapshot "${snapName}" saved (${Math.round(stateBytes.byteLength / 1024)} KB)`);
								} catch (error) {
									okBtn.disabled = false;
									showStatus(`Snapshot failed: ${String(error)}`);
								}
							})();
						});

						queueMicrotask(() => {
							if (nameInput.isConnected) {
								nameInput.focus({ preventScroll: true });
								nameInput.select();
							}
						});

						return {
							body: content,
							footerButtons: [okBtn, cancelBtn],
							initialFocus: nameInput,
						};
					},
				});
			};

			const openHelpContentsDialog = (): void => {
				openRuntimeDialogWindow({
					title: 'vibeBox Help Contents',
					width: 440,
					height: 195,
					resizable: false,
					build: (w) => {
						const content = document.createElement('div');
						content.style.display = 'flex';
						content.style.flexDirection = 'column';
						content.style.gap = '8px';
						const heading = document.createElement('div');
						heading.style.fontWeight = '700';
						heading.textContent = 'vibeBox Virtual Machine Help';
						const p = document.createElement('p');
						p.style.margin = '0';
						p.style.lineHeight = '1.45';
						p.textContent =
							`Press ${hostKeyLabel(vm.hostKey)} to release pointer capture. ` +
							`Use ${hostKeyLabel(vm.hostKey)}+F for Full-screen Mode, ${hostKeyLabel(vm.hostKey)}+C for Scaled Mode, ` +
							`${hostKeyLabel(vm.hostKey)}+A to Adjust Window Size, and ${hostKeyLabel(vm.hostKey)}+Q to close the virtual machine.`;
						content.append(heading, p);

						const closeBtn = document.createElement('button');
						closeBtn.type = 'button';
						closeBtn.className = 'vqt-pushbutton vqt-default';
						closeBtn.textContent = 'Close';
						closeBtn.addEventListener('click', () => w.close());

						return {
							body: content,
							footerButtons: [closeBtn],
							initialFocus: closeBtn,
						};
					},
				});
			};

			const openAboutDialog = (): void => {
				ensureDialogsVisible();
				openAboutWindowDialog(api, windowHandle, {
					tracker: childDialogs,
					onClose: restoreScreenFocus,
				});
			};

			const triggerAcpiShutdown = (closeAfter = false): void => {
				showStatus('Sending ACPI shutdown signal...');
				try {
					session.acpiShutdown();
				} catch {
					// guest may not support ACPI power button
				}
				if (closeAfter) {
					window.setTimeout(() => {
						if (!closed) {
							allowClose = true;
							windowHandle.close();
						}
					}, 900);
				}
			};

			const ejectStorageSlot = (slot: 'cdrom' | 'fda'): void => {
				const nextStorage = { ...vm.storage };
				delete nextStorage[slot];
				vm = { ...vm, storage: nextStorage };
				vibeBoxStore.upsertVm(vm);
				if (slot === 'cdrom') {
					void session.attachSecondaryDisk?.(null);
					syncLeds();
					showStatus('Removed optical disk from virtual drive');
					return;
				}
				const floppyCap = session as VmSession & {
					attachFloppyDisk?: (next: null) => Promise<void>;
					ejectFloppy?: () => Promise<void> | void;
				};
				const inst = session.getInstance() as { eject_floppy?: () => void } | null | undefined;
				if (typeof floppyCap.attachFloppyDisk === 'function') {
					void floppyCap.attachFloppyDisk(null);
					showStatus('Removed floppy disk from virtual drive');
				} else if (typeof floppyCap.ejectFloppy === 'function') {
					void floppyCap.ejectFloppy();
					showStatus('Removed floppy disk from virtual drive');
				} else if (inst && typeof inst.eject_floppy === 'function') {
					try {
						inst.eject_floppy();
						showStatus('Removed floppy disk from virtual drive');
					} catch {
						showStatus('Removed floppy disk from configuration (restart VM to detach live)');
					}
				} else {
					showStatus('Removed floppy disk from configuration (restart VM to detach live)');
				}
				syncLeds();
			};

			const isNetToolsMounted = (): boolean =>
				vm.storage.cdrom?.url === VIBEDOS_NET_TOOLS_SLOT.url;

			const mountNetToolsDisk = (): void => {
				const slot = { ...VIBEDOS_NET_TOOLS_SLOT };
				vm = { ...vm, storage: { ...vm.storage, cdrom: slot } };
				vibeBoxStore.upsertVm(vm);
				syncLeds();
				showStatus('Mounting Networking & Browser Tools Disk (D:)...');
				if (session.attachSecondaryDisk) {
					void session
						.attachSecondaryDisk(slot)
						.then(() => {
							showStatus('Mounted Networking & Browser Tools Disk (D:). Reset VM if DOS/Windows already booted.');
						})
						.catch((err) => {
							const msg = err instanceof Error ? err.message : String(err);
							showStatus(`Failed to mount D: tools disk: ${msg}`);
						});
				} else {
					showStatus('Attached Networking & Browser Tools Disk (D:). Reset VM to access D:\\.');
				}
			};

			// Authentic VirtualBox 7.x Runtime Menu Bar: File, Machine, View, Input, Devices, Help
			const runtimeMenuSpecs: VBoxMenuSpec[] = [
				{
					label: '_File',
					rows: (): VBoxMenuRow[] => [
						{
							label: '_Preferences...',
							icon: 'vm_settings_32px.png',
							sensitive: Boolean(callbacks?.openSettings),
							activate: () => callbacks?.openSettings?.(vmId, 'user-interface', windowHandle),
						},
						{
							label: '_Virtual Media Manager...',
							icon: 'media_manager_32px.png',
							sensitive: Boolean(callbacks?.openSettings),
							activate: () => callbacks?.openSettings?.(vmId, 'storage', windowHandle),
						},
						'separator',
						{
							label: '_Reset All Warnings',
							activate: () => {
								resetAllWarnings();
								showStatus('All warning dialogs have been reset.');
							},
						},
						'separator',
						{
							label: '_Close...',
							icon: 'vm_poweroff_16px.png',
							accel: 'Host+Q',
							activate: openCloseVmDialog,
						},
					],
				},
				{
					label: '_Machine',
						rows: (): VBoxMenuRow[] => {
							const rows: VBoxMenuRow[] = [
								{
									label: '_Settings...',
									icon: 'vm_settings_32px.png',
									accel: 'Host+S',
									sensitive: Boolean(callbacks?.openSettings),
									activate: () => callbacks?.openSettings?.(vmId, undefined, windowHandle),
								},
								{
									label: 'Take _Snapshot...',
									icon: 'snapshot_take_32px.png',
									accel: 'Host+T',
									sensitive: emulatorReady || session.isRunning() || Boolean(session.getInstance()),
									activate: openTakeSnapshotDialog,
								},
								{
									label: 'Session _Information...',
									icon: 'machine_details_manager_16px.png',
									accel: 'Host+N',
									activate: openSessionInfoDialog,
								},
							];
							rows.push(
								'separator',
								{
									label: '_Pause',
									icon: 'vm_pause_16px.png',
									accel: 'Host+P',
									kind: 'check',
									checked: session.isPaused(),
									sensitive: emulatorReady || session.isRunning() || Boolean(session.getInstance()),
									activate: togglePause,
								},
								{
									label: '_Reset',
									icon: 'vm_reset_16px.png',
									accel: 'Host+R',
									sensitive: emulatorReady || session.isRunning() || Boolean(session.getInstance()),
									activate: openResetConfirmDialog,
								},
								{
									label: '_ACPI Shutdown',
									icon: 'vm_poweroff_16px.png',
									accel: 'Host+H',
									sensitive: emulatorReady || session.isRunning() || Boolean(session.getInstance()),
									activate: () => triggerAcpiShutdown(false),
								},
								'separator',
								{
									label: '_Close...',
									icon: 'vm_poweroff_16px.png',
									accel: 'Host+Q',
									activate: openCloseVmDialog,
								}
							);
							return rows;
						},
					},
					{
						label: '_View',
						rows: (): VBoxMenuRow[] => [
							{
								label: '_Full-screen Mode',
								icon: 'fullscreen_16px.png',
								accel: 'Host+F',
								kind: 'check',
								checked: fullscreenMode,
								activate: toggleFullscreenMode,
							},
							{
								label: 'Seam_less Mode',
								icon: 'seamless_16px.png',
								accel: 'Host+L',
								kind: 'check',
								checked: seamlessMode,
								sensitive: true,
								activate: toggleSeamlessMode,
							},
							{
								label: '_Scaled Mode',
								icon: 'scale_16px.png',
								accel: 'Host+C',
								kind: 'check',
								checked: scaledMode,
								activate: toggleScaledMode,
							},
							{
								label: '_Adjust Window Size',
								icon: 'adjust_win_size_16px.png',
								accel: 'Host+A',
								sensitive: !fullscreenMode && !seamlessMode,
								activate: () => adjustWindowSize(),
							},
							{
								label: 'Auto-resize _Guest Display',
								icon: 'auto_resize_on_16px.png',
								accel: 'Host+G',
								kind: 'check',
								checked: autoResizeGuest,
								activate: toggleAutoResizeGuest,
							},
							{
								label: 'Fit _Guest Now',
								icon: 'auto_resize_on_16px.png',
								sensitive: emulatorReady && !seamlessMode,
								activate: fitGuestNow,
							},
							{
								label: 'Profile _Viewer Overlay',
								icon: 'performance_monitor_16px.png',
								accel: 'F12',
								kind: 'check',
								checked: perfOverlay.isEnabled(),
								activate: togglePerfOverlay,
							},
							{
								label: '_DevTools Profiler & Debugger',
								icon: 'performance_monitor_16px.png',
								accel: 'Shift+F12',
								kind: 'check',
								checked: devtoolsProfiler.isOpen(),
								activate: toggleDevTools,
							},
							'separator',
							{
								label: 'Take Screensh_ot...',
								icon: 'screenshot_take_16px.png',
								accel: 'Host+E',
								activate: takeScreenshot,
							},
							'separator',
							{
								label: 'Virtual Screen _1',
								icon: 'virtual_screen_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'Auto-fit',
										kind: 'radio',
										checked: scaledMode || autoResizeGuest,
										activate: () => setVirtualScreenScale('auto'),
									},
									'separator',
									...([100, 125, 150, 175, 200] as const).map((pct): VBoxMenuRow => ({
										label: `Scale to ${pct}%`,
										kind: 'radio',
										checked: !scaledMode && !autoResizeGuest && scalePercent === pct,
										activate: () => setVirtualScreenScale(pct),
									})),
								],
							},
							'separator',
							{
								label: '_Menu Bar',
								icon: 'menubar_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'Menu Bar Settings...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'user-interface', windowHandle),
									},
									{
										label: 'Show Menu Bar',
										kind: 'check',
										checked: vm.showMenubar,
										activate: () => {
											vm = { ...vm, showMenubar: !vm.showMenubar };
											vibeBoxStore.upsertVm(vm);
											applyChromeVisibility();
										},
									},
								],
							},
							{
								label: 'Status _Bar',
								icon: 'statusbar_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'Status Bar Settings...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'user-interface', windowHandle),
									},
									{
										label: 'Show Status Bar',
										kind: 'check',
										checked: vm.showStatusbar,
										activate: () => {
											vm = { ...vm, showStatusbar: !vm.showStatusbar };
											vibeBoxStore.upsertVm(vm);
											applyChromeVisibility();
										},
									},
								],
							},
							{
								label: 'Mini _ToolBar',
								icon: 'interface_24px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'Show in Full-screen / Seamless',
										kind: 'check',
										checked: showMiniToolbarEnabled,
										activate: () => {
											showMiniToolbarEnabled = !showMiniToolbarEnabled;
											applyChromeVisibility();
										},
									},
									'separator',
									{
										label: 'Show at Top of Screen',
										kind: 'radio',
										checked: miniToolbarPosition === 'top',
										activate: () => {
											miniToolbarPosition = 'top';
											syncMiniToolbarLayout();
										},
									},
									{
										label: 'Show at Bottom of Screen',
										kind: 'radio',
										checked: miniToolbarPosition === 'bottom',
										activate: () => {
											miniToolbarPosition = 'bottom';
											syncMiniToolbarLayout();
										},
									},
								],
							},
						],
					},
					{
						label: '_Input',
						rows: (): VBoxMenuRow[] => [
							{
								label: '_Keyboard',
								icon: 'hostkey_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'Keyboard Settings...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'user-interface', windowHandle),
									},
									'separator',
									{
										label: 'Insert _Ctrl-Alt-Del',
										accel: 'Host+Del',
										sensitive: emulatorReady || session.isRunning() || Boolean(session.getInstance()),
										activate: () => {
											void session.sendCtrlAltDel();
											showStatus('Sent Ctrl+Alt+Del');
										},
									},
									{
										label: 'Insert Ctrl-Alt-_Backspace',
										accel: 'Host+Backspace',
										sensitive: emulatorReady || session.isRunning() || Boolean(session.getInstance()),
										activate: () => {
											void session.sendCtrlAltBackspace();
											showStatus('Sent Ctrl+Alt+Backspace');
										},
									},
									{
										label: 'Insert _F12 (Boot Menu)',
										activate: () => {
											if (splashPhase !== 'hidden') {
												openBootMenu();
											} else {
												void session.sendScancodes([0x58, 0xd8]);
												showStatus('Sent F12');
											}
										},
									},
									'separator',
									{
										label: '_Soft Keyboard',
										kind: 'check',
										checked: keybarOpen,
										activate: () => {
											keybarOpen = !keybarOpen;
											keybarEl.hidden = !keybarOpen;
											if (keybarOpen) keyInput.focus();
										},
									},
								],
							},
							{
								label: '_Mouse Integration',
								icon: 'mouse_can_seamless_16px.png',
								accel: 'Host+I',
								kind: 'check',
								checked: mouseIntegration,
								activate: toggleMouseIntegration,
							},
						],
					},
					{
						label: '_Devices',
						rows: (): VBoxMenuRow[] => [
							{
								label: '_Optical Drives',
								icon: 'cd_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: vm.storage.cdrom?.label || '[Empty]',
										sensitive: false,
									},
									'separator',
									{
										label: 'Mount Networking & Browser Tools Disk (D:)',
										kind: 'check',
										checked: isNetToolsMounted(),
										activate: mountNetToolsDisk,
									},
									{
										label: 'Choose a disk file...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'storage', windowHandle),
									},
									{
										label: 'Remove disk from virtual drive',
										sensitive: Boolean(vm.storage.cdrom && vm.storage.cdrom.source !== 'none'),
										activate: () => ejectStorageSlot('cdrom'),
									},
								],
							},
							{
								label: '_Floppy Drives',
								icon: 'fd_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: vm.storage.fda?.label || '[Empty]',
										sensitive: false,
									},
									'separator',
									{
										label: 'Choose a disk file...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'storage', windowHandle),
									},
									{
										label: 'Remove disk from virtual drive',
										sensitive: Boolean(vm.storage.fda && vm.storage.fda.source !== 'none'),
										activate: () => ejectStorageSlot('fda'),
									},
								],
							},
							{
								label: 'Mount Networking & Browser Tools Disk (D:)',
								icon: 'cd_16px.png',
								kind: 'check',
								checked: isNetToolsMounted(),
								activate: mountNetToolsDisk,
							},
							'separator',
							{
								label: '_Audio',
								icon: 'audio_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'Audio Output',
										kind: 'check',
										checked: !session.isAudioMuted(),
										activate: toggleAudioMute,
									},
									{
										label: 'Audio Input',
										kind: 'check',
										checked: isAudioInputEnabled(),
										activate: toggleAudioInput,
									},
									'separator',
									{
										label: 'Audio Settings...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'audio', windowHandle),
									},
								],
							},
							{
								label: '_Network',
								icon: 'nw_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'Connect Network Adapter',
										kind: 'check',
										checked: session.isCableConnected(),
										sensitive: Boolean(vm.adapters[0]?.enabled && vm.adapters[0].attachment !== 'none'),
										activate: toggleNetworkCable,
									},
									'separator',
									{
										label: 'Network Settings...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'network', windowHandle),
									},
								],
							},
							{
								label: '_USB',
								icon: 'usb_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'USB Settings...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'usb', windowHandle),
									},
								],
							},
							{
								label: 'Shared _Clipboard',
								icon: 'description_16px.png',
								submenu: (): VBoxMenuRow[] => {
									const canHostToGuest =
										sharedClipboardMode === 'host-to-guest' ||
										sharedClipboardMode === 'bidirectional';
									return [
										...(
											[
												['disabled', 'Disabled'],
												['host-to-guest', 'Host to Guest'],
												['guest-to-host', 'Guest to Host'],
												['bidirectional', 'Bidirectional'],
											] as const
										).map(([mode, label]): VBoxMenuRow => ({
											label,
											kind: 'radio',
											checked: sharedClipboardMode === mode,
											activate: () => {
												sharedClipboardMode = mode;
												vm = { ...vm, sharedClipboard: mode } as VmConfig;
												vibeBoxStore.upsertVm(vm);
												showStatus(`Shared Clipboard: ${label}`);
											},
										})),
										'separator',
										{
											label: 'Paste from Host Clipboard',
											sensitive: canHostToGuest,
											activate: () => {
												void pasteFromHostClipboard();
											},
										},
									];
								},
							},
							{
								label: '_Drag and Drop',
								icon: 'welcome_screen_24px.png',
								submenu: (): VBoxMenuRow[] =>
									(
										[
											['disabled', 'Disabled'],
											['host-to-guest', 'Host to Guest'],
											['guest-to-host', 'Guest to Host'],
											['bidirectional', 'Bidirectional'],
										] as const
									).map(([mode, label]): VBoxMenuRow => ({
										label,
										kind: 'radio',
										checked: dragAndDropMode === mode,
										activate: () => {
											dragAndDropMode = mode;
											vm = { ...vm, dragAndDrop: mode } as VmConfig;
											vibeBoxStore.upsertVm(vm);
											showStatus(`Drag and Drop: ${label}`);
										},
									})),
							},
							{
								label: 'Shared _Folders',
								icon: 'sf_16px.png',
								submenu: (): VBoxMenuRow[] => [
									{
										label: 'Shared Folders Settings...',
										sensitive: Boolean(callbacks?.openSettings),
										activate: () => callbacks?.openSettings?.(vmId, 'shared-folders', windowHandle),
									},
								],
							},
							'separator',
							{
								label: 'Insert _Guest Additions CD image...',
								icon: 'cd_16px.png',
								activate: () => showStatus('Guest Additions are integrated via vibeDOS drivers'),
							},
						],
					},
					{
						label: '_Apps',
						rows: (): VBoxMenuRow[] => {
							const launchRow = (label: string, appId: string): VBoxMenuRow => ({
								label,
								activate: () => {
									inVmAppHost.launch(appId);
								},
							});
							return [
								{
									label: 'Windows _3.1 & Classic',
									submenu: (): VBoxMenuRow[] => [
										launchRow('Program Manager (Win 3.1)', 'progman'),
										launchRow('File Manager (winfile.exe)', 'winfile'),
										launchRow('Reversi', 'reversi'),
										launchRow('Cardfile', 'cardfile'),
										launchRow('Calendar', 'calendar'),
										launchRow('Clock', 'clock'),
										launchRow('Write', 'write'),
										launchRow('Paintbrush', 'pbrush'),
										'separator',
										launchRow('SkiFree', 'skifree'),
										launchRow('Best of Windows Entertainment Pack', 'bowep'),
										launchRow('Actor for Windows', 'actor'),
									],
								},
								{
									label: 'Windows _95 / 98 / ME',
									submenu: (): VBoxMenuRow[] => [
										launchRow('Hover!', 'hover'),
										launchRow('FrontPage Express', 'frontpage-express'),
										launchRow('flat assembler (FASM)', 'fasm'),
										launchRow('Super PI', 'superpi'),
										launchRow('POV-Ray 3.5', 'povray'),
										launchRow('Microsoft NetShow', 'netshow'),
										launchRow('RealPlayer', 'real'),
										launchRow('Windows Messaging', 'windows-messaging'),
										launchRow('Microsoft Chat', 'microsoft-chat'),
										launchRow('MSN Messenger', 'messenger'),
										launchRow('Microsoft Plus!', 'plus'),
										launchRow('Microsoft Office', 'microsoft-office'),
										launchRow('Microsoft DevStudio', 'devstudio'),
									],
								},
								{
									label: 'Windows _NT / 2000 / XP / 7',
									submenu: (): VBoxMenuRow[] => [
										launchRow('Internet Explorer', 'iexplore'),
										launchRow('Outlook Express', 'outlook-express'),
										launchRow('Notepad', 'notepad'),
										launchRow('Paint', 'mspaint'),
										launchRow('WordPad', 'wordpad'),
										launchRow('Calculator', 'calc'),
										launchRow('Character Map', 'charmap'),
										launchRow('Command Prompt', 'cmd'),
										launchRow('Task Manager', 'taskmgr'),
										launchRow('Registry Editor', 'regedit'),
										launchRow('Windows Explorer', 'explorer'),
										launchRow('DirectX Diagnostic', 'dxdiag'),
										launchRow('Volume Control', 'sndvol32'),
										launchRow('Sound Recorder', 'sndrec32'),
										launchRow('Windows Media Player', 'wmplayer'),
										launchRow('Windows Movie Maker', 'movie-maker'),
										launchRow('Windows Photo Viewer', 'photoviewer'),
										launchRow('HyperTerminal', 'hypertrm'),
										launchRow('NetMeeting', 'netmeeting'),
										launchRow('Everything Search', 'everything'),
										launchRow('Foxit Reader', 'foxit'),
										launchRow('WinRAR', 'winrar'),
										launchRow('WinZip', 'winzip'),
									],
								},
								'separator',
								{
									label: '_Games',
									submenu: (): VBoxMenuRow[] => [
										launchRow('DOOM', 'doom'),
										launchRow('Cave Story', 'cavestory'),
										launchRow('Freeciv', 'freeciv'),
										launchRow('NetHack', 'nethack'),
										launchRow('Solitaire', 'sol'),
										launchRow('Minesweeper', 'winmine'),
										launchRow('FreeCell', 'freecell'),
										launchRow('Hearts', 'mshearts'),
										launchRow('Spider Solitaire', 'spider'),
										launchRow('3D Pinball', 'pinball'),
										launchRow('Prism Launcher', 'prism-launcher'),
									],
								},
								{
									label: '_Development & AI',
									submenu: (): VBoxMenuRow[] => [
										launchRow('Claude', 'claude'),
										launchRow('Antigravity', 'antigravity'),
										launchRow('Darkmatter', 'darkmatter'),
										launchRow('VS Code', 'vscode'),
										launchRow('Cursor', 'cursor'),
										launchRow('OpenCode', 'opencode'),
										'separator',
										launchRow('Dev-C++', 'dev-cpp'),
										launchRow('Notepad++', 'notepadpp'),
										launchRow('IDA Free', 'idafree'),
										launchRow('Python 2.0 (IDLE)', 'python'),
										launchRow('Borland Development Suite', 'borland'),
										launchRow('JASSPA MicroEmacs', 'jasspa'),
										launchRow('Visual FoxPro', 'vfp'),
										launchRow('Oracle Java', 'oracle-java'),
									],
								},
								{
									label: 'Graphics, _Audio & Benchmarks',
									submenu: (): VBoxMenuRow[] => [
										launchRow('Blender 1.60', 'blender'),
										launchRow('GIMP 2.0', 'gimp'),
										launchRow('Inkscape', 'inkscape'),
										launchRow('Audacity', 'audacity'),
										launchRow('VLC Media Player', 'vlc'),
										launchRow('Winamp', 'winamp'),
										launchRow('MilkyTracker', 'milkytracker'),
										launchRow('XaoS', 'xaos'),
										'separator',
										launchRow('Cinebench 2000', 'cinebench'),
										launchRow('MadOnion 3DMark', 'madonion'),
										launchRow('PCE Emulator', 'pce'),
										launchRow('PicoXT', 'picoxt'),
										launchRow('Inferno OS', 'inferno'),
									],
								},
								{
									label: '_Internet & Social',
									submenu: (): VBoxMenuRow[] => [
										launchRow('Vesktop', 'vesktop'),
										launchRow('K-Meleon', 'kmeleon'),
										launchRow('Lynx Browser', 'lynx'),
										launchRow('RetroZilla', 'retrozilla'),
										launchRow('AtomicFTP', 'atomicftp'),
										launchRow('AtomicWeb', 'atomicweb'),
									],
								},
							];
						},
					},
					{
						label: '_Help',
						rows: (): VBoxMenuRow[] => [
							{
								label: '_Contents...',
								icon: 'description_16px.png',
								activate: openHelpContentsDialog,
							},
							'separator',
							{
								label: '_Reset All Warnings',
								activate: () => {
									resetAllWarnings();
									showStatus('All warning dialogs have been reset.');
								},
							},
							'separator',
							{
								label: '_About vibeBox...',
								icon: 'VirtualBox_16px.png',
								activate: openAboutDialog,
							},
						],
					},
			];

			const restoreVmFocusAfterMenu = (): void => {
				if (!closed && !childDialogs.hasOpen()) {
					focusVmDisplay();
				}
			};

			const menubar = createVBoxMenubar(runtimeMenuSpecs, {
				label: `${cleanVmDisplayName(vm.name)} menu`,
				className: 'vibebox-runtime-menubar',
				resolveIconUrl: VBOX_ICON_URL,
				onOpen: () => {
					windowHandle.element.classList.remove('vibebox-seamless-pass-through');
				},
				onClose: restoreVmFocusAfterMenu,
			});
			runtimeMenubar = menubar;

			miniMenubar = createVBoxMenubar(runtimeMenuSpecs, {
				label: `${cleanVmDisplayName(vm.name)} mini toolbar menu`,
				className: 'vibebox-mini-menubar',
				resolveIconUrl: VBOX_ICON_URL,
				onOpen: () => {
					fsToolbarWrap.classList.add('is-menu-open');
					windowHandle.element.classList.remove('vibebox-seamless-pass-through');
				},
				onClose: () => {
					fsToolbarWrap.classList.remove('is-menu-open');
					restoreVmFocusAfterMenu();
				},
			});
			miniMenuHost.appendChild(miniMenubar.element);

			mainWin.setMenuBar(menubar.element);
			mainWin.setCentralWidget(centralWrap);
			mainWin.setStatusBar(statusBar);
			applyChromeVisibility();
			windowHandle.content.appendChild(mainWin.element);

			// Host Key + VirtualBox Host+ Shortcuts + BIOS Splash / F12 Boot Menu Keyboard Handling
			const isConfiguredHostKey = (code: string): boolean => {
				const target = vm.hostKey || 'ControlRight';
				return code === target;
			};

			const isRuntimeActive = (): boolean => {
				const activeEl = document.activeElement;
				return (
					seamlessMode ||
					document.fullscreenElement === mainWin.element ||
					windowHandle.element.contains(activeEl) ||
					windowHandle.element.classList.contains('vo-active')
				);
			};

			const onWindowKeyDown = (event: KeyboardEvent): void => {
				if (closed) return;
				const activeNow = isRuntimeActive();
				if (
					bsodErrorActive &&
					activeNow &&
					!childDialogs.hasOpen() &&
					!runtimeMenubar?.isOpen() &&
					!miniMenubar?.isOpen() &&
					event.key !== 'Shift' &&
					event.key !== 'Control' &&
					event.key !== 'Alt' &&
					event.key !== 'Meta'
				) {
					event.preventDefault();
					event.stopPropagation();
					bsodErrorActive = false;
					showStatus('Restarting virtual machine...');
					void startSession(false);
					return;
				}

				// Track Host Key pressed state for status bar LED and Host+<key> shortcuts
				if (isConfiguredHostKey(event.code)) {
					if (!hostKeyHeld) {
						hostKeyHeld = true;
						hostKeyComboUsed = false;
						syncLeds();
					}
					if (isPointerLocked() || activeNow) {
						event.preventDefault();
						event.stopPropagation();
						event.stopImmediatePropagation();
					}
					return;
				}

				// Only Host+<key> (default Right Ctrl) is intercepted on VM windows; plain Ctrl+Q
				// and other keybinds pass straight through to the guest OS.
				if (hostKeyHeld && activeNow && !childDialogs.hasOpen()) {
					const k = event.key.toLowerCase();
					let handled = true;
					if (k === 'f') toggleFullscreenMode();
					else if (k === 'c') toggleScaledMode();
					else if (k === 'a' && event.shiftKey) adjustWindowSize();
					else if (k === 'a' && !event.shiftKey) {
						void session.sendScancodes([0x1d, 0x1e, 0x9e, 0x9d]);
					}
					else if (k === 'g') toggleAutoResizeGuest();
					else if (k === 'l') toggleSeamlessMode();
					else if (k === 'e') takeScreenshot();
					else if (k === 'p') togglePause();
					else if (k === 'r') openResetConfirmDialog();
					else if (k === 'h') triggerAcpiShutdown(false);
					else if (k === 'q') openCloseVmDialog();
					else if (k === 's') callbacks?.openSettings?.(vmId, undefined, windowHandle);
					else if (k === 't') openTakeSnapshotDialog();
					else if (k === 'n') openSessionInfoDialog();
					else if (k === 'i') toggleMouseIntegration();
					else if (event.key === 'Delete') {
						void session.sendCtrlAltDel();
						showStatus('Sent Ctrl+Alt+Del');
					} else if (event.key === 'Backspace') {
						void session.sendCtrlAltBackspace();
						showStatus('Sent Ctrl+Alt+Backspace');
					} else {
						handled = false;
					}
					if (handled) {
						hostKeyComboUsed = true;
						event.preventDefault();
						event.stopPropagation();
						event.stopImmediatePropagation();
						return;
					}
				}

				if (!activeNow) return;

				// Windows boot splash manual inspection keys: F12 opens Boot Menu,
				// Escape reveals raw boot console, F8 reveals console and forwards F8 for Safe Mode.
				if (osBootSplash?.isVisible()) {
					if (event.key === 'F12') {
						event.preventDefault();
						event.stopPropagation();
						openBootMenu();
						return;
					}
					if (event.key === 'Escape') {
						event.preventDefault();
						event.stopPropagation();
						dismissOsSplashImmediate();
						return;
					}
					if (event.key === 'F8') {
						dismissOsSplashImmediate();
					}
				}

				if (
					preBootCoverActive &&
					event.key !== 'Shift' &&
					event.key !== 'Control' &&
					event.key !== 'Alt' &&
					event.key !== 'Meta'
				) {
					hidePreBootCover();
				}

				// BIOS Splash keyboard handling: F12 opens Boot Menu, Enter/Space skips immediately
				if (splashPhase === 'splash') {
					if (event.key === 'F12') {
						event.preventDefault();
						event.stopPropagation();
						openBootMenu();
						return;
					}
					if (event.key === 'Enter' || event.key === ' ') {
						event.preventDefault();
						event.stopPropagation();
						splashMinElapsed = true;
						if (emulatorReady || session.isRunning()) finishSplash();
						return;
					}
				}

				// Classic VGA F12 Boot Menu keyboard shortcuts
				if (splashPhase === 'bootmenu') {
					const key = event.key.toLowerCase();
					if (event.key === 'ArrowDown') {
						event.preventDefault();
						event.stopPropagation();
						bootMenuSelectedIndex = (bootMenuSelectedIndex + 1) % bootMenuOptions.length;
						renderBiosCanvas();
						return;
					}
					if (event.key === 'ArrowUp') {
						event.preventDefault();
						event.stopPropagation();
						bootMenuSelectedIndex =
							(bootMenuSelectedIndex - 1 + bootMenuOptions.length) % bootMenuOptions.length;
						renderBiosCanvas();
						return;
					}
					if (event.key === 'Enter' || event.key === ' ') {
						event.preventDefault();
						event.stopPropagation();
						selectBootOption(bootMenuOptions[bootMenuSelectedIndex]);
						return;
					}
					if (key === '1' || key === '2' || key === '3' || key === '4' || key === 'b' || key === 'c' || key === 'escape') {
						event.preventDefault();
						event.stopPropagation();
						const matchKey = key === 'c' || key === 'escape' ? 'b' : key;
						const idx = bootMenuOptions.findIndex((o) => o.key === matchKey);
						if (idx >= 0) {
							bootMenuSelectedIndex = idx;
							renderBiosCanvas();
							selectBootOption(bootMenuOptions[idx]);
						}
						return;
					}
				}

				// Prevent browser shortcuts from stealing F1-F12 (especially F8 boot menu / F1 help)
				// and forward boot-screen keys when focus is still on the outer runtime chrome.
				if (!childDialogs.hasOpen() && !event.ctrlKey && !event.altKey && !event.metaKey) {
					const target = event.target;
					const inTextInput =
						target instanceof HTMLInputElement ||
						target instanceof HTMLTextAreaElement ||
						target instanceof HTMLSelectElement ||
						(target instanceof HTMLElement && target.isContentEditable);
					const menuOpen = Boolean(document.querySelector('.vibebox-menu-popup'));
					if (!inTextInput && !menuOpen) {
						if (event.key === 'F12' && splashPhase === 'hidden' && !osBootSplash?.isVisible()) {
							event.preventDefault();
							event.stopPropagation();
							if (event.shiftKey) {
								toggleDevTools();
							} else {
								togglePerfOverlay();
							}
							return;
						}
						const fnKey = isFunctionKeyName(event.key);
						if (fnKey) {
							event.preventDefault();
						}
						const bootCodes = BOOT_KEY_SCANCODES[event.key];
						const vmIframe = screenEl.querySelector('iframe');
						const activeEl = document.activeElement;
						const focusOnVmSurface = vmIframe
							? activeEl === vmIframe
							: Boolean(activeEl && screenEl.contains(activeEl));
						const canForwardDuringBoot =
							splashPhase === 'hidden' ||
							(splashPhase === 'splash' && fnKey && event.key !== 'F12' && (emulatorReady || session.isRunning()));
						if (bootCodes && !focusOnVmSurface && canForwardDuringBoot && session.isRunning() && !session.isPaused()) {
							event.preventDefault();
							event.stopPropagation();
							void session.sendScancodes(bootCodes);
							focusVmDisplay();
							return;
						}
					}
				}
			};

			const onWindowKeyUp = (event: KeyboardEvent): void => {
				if (closed) return;
				if (isConfiguredHostKey(event.code)) {
					const wasHeld = hostKeyHeld;
					hostKeyHeld = false;
					if (wasHeld && !hostKeyComboUsed && isPointerLocked()) {
						releasePointerLock();
					}
					hostKeyComboUsed = false;
					syncLeds();
					if (wasHeld) {
						event.preventDefault();
						event.stopPropagation();
						event.stopImmediatePropagation();
					}
				}
			};

			const onWindowBlur = (): void => {
				if (closed) return;
				if (hostKeyHeld) {
					hostKeyHeld = false;
					hostKeyComboUsed = false;
					syncLeds();
				}
				session.setKeyboardEnabled(false);
				session.setFocused(false);
				session.setKeyboardEnabled(true);
			};

			const onWindowFocus = (): void => {
				if (closed || childDialogs.hasOpen() || runtimeMenubar?.isOpen() || miniMenubar?.isOpen()) return;
				if (!windowHandle.element.classList.contains('vo-active')) return;
				focusVmDisplay();
			};

			let pointerLockPending = false;
			let pointerLockFallbackTimer = 0;
			let wasPointerLocked = false;

			const clearPointerLockFallback = (): void => {
				pointerLockPending = false;
				if (pointerLockFallbackTimer) {
					window.clearTimeout(pointerLockFallbackTimer);
					pointerLockFallbackTimer = 0;
				}
			};

			const fallbackToUnlockedMouse = (reason?: string): void => {
				clearPointerLockFallback();
				if (!mouseIntegration) {
					mouseIntegration = true;
					session.setMouseIntegration?.(true);
				}
				session.setMouseEnabled(true);
				syncLeds();
				if (reason) showStatus(reason);
			};

			const requestVmPointerLock = (): void => {
				if (closed || mouseIntegration || isPointerLocked()) return;
				clearPointerLockFallback();
				pointerLockPending = true;
				try {
					const maybePromise = session.lockMouse() as unknown as Promise<void> | undefined;
					if (maybePromise && typeof maybePromise.catch === 'function') {
						void maybePromise.catch(() => {
							if (!closed && !isPointerLocked()) {
								fallbackToUnlockedMouse('Pointer lock unavailable; using unlocked mouse');
							}
						});
					}
				} catch {
					fallbackToUnlockedMouse('Pointer lock unavailable; using unlocked mouse');
					return;
				}
				// Chromium silently rejects or drops pointer lock during the post-Escape cooldown
				// or when gesture state is lost; if lock does not engage promptly, restore unlocked
				// mouse delivery so the pointer never dead-ends.
				pointerLockFallbackTimer = window.setTimeout(() => {
					pointerLockFallbackTimer = 0;
					if (!closed && pointerLockPending && !isPointerLocked()) {
						fallbackToUnlockedMouse('Pointer lock unavailable; using unlocked mouse');
					}
				}, 250);
			};

			const onPointerLockError = (): void => {
				if (closed) return;
				if (pointerLockPending || (!mouseIntegration && !isPointerLocked())) {
					fallbackToUnlockedMouse('Pointer lock unavailable; using unlocked mouse');
				}
			};

			const onPointerLockChange = (): void => {
				if (closed) return;
				const locked = isPointerLocked();
				if (locked) {
					clearPointerLockFallback();
					wasPointerLocked = true;
					session.setFocused(true);
					session.setKeyboardEnabled(true);
					session.setMouseEnabled(true);
					syncLeds();
					showStatus(`Mouse captured. Press ${hostKeyLabel(vm.hostKey)} to release.`);
					return;
				}
				const droppedUnexpectedly = wasPointerLocked && !mouseIntegration;
				wasPointerLocked = false;
				clearPointerLockFallback();
				if (droppedUnexpectedly) {
					// Keep mouse events flowing cleanly after Escape or an unexpected lock exit
					// instead of leaving the VM mouse dead until another lock succeeds.
					fallbackToUnlockedMouse(session.isPaused() ? 'Paused' : 'Mouse released (unlocked mouse active)');
					return;
				}
				syncLeds();
				showStatus(session.isPaused() ? 'Paused' : 'Running');
			};

			document.addEventListener('pointerlockchange', onPointerLockChange);
			document.addEventListener('pointerlockerror', onPointerLockError);
			window.addEventListener('keydown', onWindowKeyDown, true);
			window.addEventListener('keyup', onWindowKeyUp, true);
			window.addEventListener('blur', onWindowBlur);
			window.addEventListener('focus', onWindowFocus);

			const activateVmInput = (ev?: Event): void => {
				const target = ev?.target as Node | null;
				if (
					closed ||
					childDialogs.hasOpen() ||
					runtimeMenubar?.isOpen() ||
					miniMenubar?.isOpen() ||
					(target && fsToolbarWrap.contains(target))
				) {
					return;
				}
				focusVmDisplay();
			};

			const onViewportContextMenu = (ev: MouseEvent): void => {
				ev.preventDefault();
			};
			viewport.addEventListener('contextmenu', onViewportContextMenu);
			screenEl.addEventListener('contextmenu', onViewportContextMenu);

			viewport.addEventListener('pointerdown', activateVmInput);

			viewport.addEventListener('click', (ev) => {
				const target = ev.target as Node | null;
				if (
					closed ||
					!session.isRunning() ||
					session.isPaused() ||
					splashPhase !== 'hidden' ||
					childDialogs.hasOpen() ||
					runtimeMenubar?.isOpen() ||
					miniMenubar?.isOpen() ||
					(target && fsToolbarWrap.contains(target))
				) {
					return;
				}
				focusVmDisplay();
				if (!mouseIntegration && !isPointerLocked()) {
					requestVmPointerLock();
				}
			});

			screenEl.addEventListener('focus', () => {
				session.setFocused(true);
				session.setKeyboardEnabled(true);
				session.setMouseEnabled(true);
			});

			const canPasteHostToGuest = (): boolean =>
				sharedClipboardMode === 'host-to-guest' || sharedClipboardMode === 'bidirectional';

			const pasteFromHostClipboard = async (): Promise<void> => {
				if (!canPasteHostToGuest()) {
					showStatus('Shared Clipboard host-to-guest paste is disabled');
					return;
				}
				if (!navigator.clipboard?.readText) {
					showStatus('Host clipboard read API is unavailable in this browser');
					return;
				}
				try {
					const text = await navigator.clipboard.readText();
					if (!text) {
						showStatus('Host clipboard is empty');
						return;
					}
					await session.sendText(text);
					showStatus(`Pasted ${text.length} character(s) from host clipboard`);
				} catch (error) {
					showStatus(`Clipboard paste failed: ${error instanceof Error ? error.message : String(error)}`);
				}
			};

			const onScreenPaste = (event: ClipboardEvent): void => {
				if (closed || !canPasteHostToGuest()) return;
				const text = event.clipboardData?.getData('text/plain');
				if (!text) return;
				event.preventDefault();
				void session.sendText(text).then(
					() => showStatus(`Pasted ${text.length} character(s) to guest`),
					(error) => showStatus(`Clipboard paste failed: ${String(error)}`)
				);
			};
			screenEl.addEventListener('paste', onScreenPaste);
			if (session instanceof VibeRustSession) {
				session.setCanPasteHostToGuest(canPasteHostToGuest);
			}

			screenEl.addEventListener('blur', (event: FocusEvent) => {
				// Keep keyboard delivery enabled when focus stays inside screenEl.
				if (event.relatedTarget instanceof Node && screenEl.contains(event.relatedTarget)) {
					return;
				}
				session.setFocused(false);
				session.setKeyboardEnabled(false);
			});

			// Watch store updates (e.g. if user changes VM Settings while runtime is open)
			const unsubStore = vibeBoxStore.subscribe(() => {
				if (closed) return;
				const latest = vibeBoxStore.getVm(vmId);
				if (latest) {
					vm = latest;
					const latestTransfers = latest as VmConfigWithTransfers;
					if (latestTransfers.sharedClipboard) {
						sharedClipboardMode = latestTransfers.sharedClipboard;
					}
					if (latestTransfers.dragAndDrop) {
						dragAndDropMode = latestTransfers.dragAndDrop;
					}
					fsVmName.textContent = cleanVmDisplayName(vm.name);
					applyChromeVisibility();
				}
				updateWindowTitle();
				syncLeds();
			});

			// Periodic 1s LED telemetry refresh + 4s lightweight downscaled preview capture
			const previewInterval = window.setInterval(() => {
				if (closed) return;
				syncVmVisibility();
				previewTickCounter++;
				if (
					previewTickCounter % 4 === 0 &&
					splashPhase === 'hidden' &&
					!osBootSplash?.isVisible() &&
					session.isRunning() &&
					!session.isPaused() &&
					effectiveVmVisible &&
					!document.hidden &&
					isVibeBoxManagerVisible()
				) {
					const dataUrl = session.capturePreview();
					if (dataUrl && dataUrl !== vibeBoxStore.getPreview(vmId)) {
						vibeBoxStore.setPreview(vmId, dataUrl);
					}
				}
				if (effectiveVmVisible) {
					syncLeds();
				}
			}, 1000);

			let bsodErrorActive = false;
			const showWindowsBootBugcheck = (errorText: string): boolean => {
				if (!osBootSplash) return false;
				bsodErrorActive = true;
				restoringPendingSnapshot = false;
				hideRestoreOverlay();
				clearOsSplashMinHideTimer();
				stopOsSplashRevealTimer();
				syncBootTelemetry(false);
				splashPhase = 'hidden';
				biosOverlay.hidden = true;
				osBootSplash.setError(errorText);
				syncPauseOverlay();
				return true;
			};

			// Session lifecycle
			const startSession = async (cold = false): Promise<void> => {
				bsodErrorActive = false;
				preRevealResizeDone = false;
				clearPreRevealResizeGate();
				const isNativeWin = session instanceof VibeNativeWinSession;
				const isRestoringPending = !isNativeWin && Boolean(pendingRestoreBytes);
				currentBootIsExplicitCold = Boolean(cold) && !isRestoringPending;
				restoringPendingSnapshot = false;
				const isRestoringSaved =
					!isNativeWin &&
					((!cold &&
						!vm.bootMenu &&
						Boolean(vmBuiltInStateUrlForEngine(vm)) &&
						!vibeBoxStore.isSavedStateDiscarded(vmId)) ||
						Boolean(pendingRestoreBytes));
				const savedPreviewSrc = isRestoringSaved ? resolveSavedPreviewUrl() : null;
				if (!osBootSplash && isRestoringSaved && savedPreviewSrc) {
					showRestoreOverlay(savedPreviewSrc);
					showStatus(`Restoring ${cleanVmDisplayName(vm.name)}...`);
				} else {
					startBiosSplash({
						resuming: isRestoringSaved,
						holdTelemetry: !isRestoringPending,
					});
					showStatus(`${isRestoringSaved ? 'Resuming' : 'Starting'} ${cleanVmDisplayName(vm.name)}...`);
				}
				requestAnimationFrame(() => {
					if (!closed) focusVmDisplay();
				});
				try {
				if (
					dynamicGuestResize &&
					autoResizeGuest &&
					!cold &&
					!pendingRestoreBytes &&
					!(session instanceof VibeNativeWinSession)
				) {
					session.requestGuestResize?.(initBounds.alignedGuestWidth, initBounds.alignedGuestHeight);
				}
				const sessionCallbacks: VmSessionCallbacks & {
					onHwndSync?: (ev: GuestHwndSyncEvent) => void;
					onGuestWindows?: (windows: readonly GuestWindowInfo[]) => void;
				} = {
						onFocusRequest: () => {
							if (closed) return;
							windowHandle.focus();
							focusVmDisplay();
						},
						onHostLaunchApp: (appId) => {
							if (closed) return;
							inVmAppHost.launch(appId);
						},
						onHwndSync: (ev: GuestHwndSyncEvent) => {
							if (closed) return;
							inVmAppHost.syncGuestHwnd(ev);
						},
						onGuestWindows: (windows: readonly GuestWindowInfo[]) => {
							if (closed) return;
							inVmAppHost.syncGuestWindows(windows);
						},
						onProgress: (label, fraction) => {
							if (closed) return;
							const pct = Math.round(fraction * 100);
							splashDownloadPct = pct;
							splashStatusText = pct > 0 ? `${label} (${pct}%)` : label;
							if (restoreOverlayActive) {
								restoreBarFill.style.width = `${Math.max(8, Math.min(100, pct))}%`;
								restoreSubEl.textContent = splashStatusText;
							} else if (splashPhase === 'splash') {
								renderBiosCanvas();
							}
							showStatus(splashStatusText);
						},
						onReady: () => {
							if (closed) return;
							emulatorReady = true;
							splashDownloadPct = 100;
							if (pendingRestoreBytes && !(session instanceof VibeNativeWinSession)) {
								const bytesToRestore = pendingRestoreOwned
									? pendingRestoreBytes
									: pendingRestoreBytes.slice(0);
								pendingRestoreBytes = null;
								pendingRestoreOwned = false;
								showStatus(osBootSplash ? 'Starting up...' : 'Restoring saved state...');
								if (restoreOverlayActive) {
									restoreBarFill.style.width = '90%';
									restoreSubEl.textContent = 'Restoring saved state...';
								}
								restoringPendingSnapshot = true;
								void session
									.restoreState(bytesToRestore)
									.then(() => {
										restoringPendingSnapshot = false;
										if (!closed) {
											const finishRestoreReveal = (): void => {
												if (closed) return;
												osBootSplashMinHideTimer = 0;
												if (session.isPaused()) session.resume();
												hideRestoreOverlay();
												stopOsSplashRevealTimer();
												syncBootTelemetry(false);
												osBootSplash?.setSuspendMode(false);
												osBootSplash?.hideImmediate();
												splashPhase = 'hidden';
												biosOverlay.hidden = true;
												showStatus('Running');
												syncPauseOverlay();
												updateWindowTitle();
												syncPostRevealGuestDisplay();
												focusVmDisplay();
											};
											// Overlap the pre-reveal guest resize with minBootMs so launch
											// finishes cleanly at the aligned size without adding splash lag.
											runPreRevealResizeGate(() => {
												if (closed) return;
												const minBootMs = getOsSplashMinDurationMs();
												const remainingMs =
													osBootSplash && osBootSplash.isVisible()
														? Math.max(0, minBootMs - (performance.now() - osBootSplashShownAt))
														: 0;
												if (remainingMs > 16) {
													clearOsSplashMinHideTimer();
													osBootSplashMinHideTimer = window.setTimeout(finishRestoreReveal, remainingMs);
												} else {
													finishRestoreReveal();
												}
											});
										}
									})
									.catch((err) => {
										restoringPendingSnapshot = false;
										if (!closed) {
											const msg = err instanceof Error ? err.message : String(err);
											showStatus(`Restore failed: ${msg}`);
											if (!showWindowsBootBugcheck(`Restore failed: ${msg}`)) {
												maybeDismissSplash();
											}
										}
									});
							} else {
								if (session instanceof VibeNativeWinSession) {
									dismissOsSplashImmediate();
									syncNativeWinViewportSize(viewport.clientWidth, viewport.clientHeight, true);
									showStatus(osBootSplash?.isVisible() ? bootProgressStatusText : 'Running');
									maybeDismissSplash();
								} else if ((session instanceof VibeRustSession || typeof session.requestGuestResize === 'function') && !cold) {
									showStatus(osBootSplash?.isVisible() ? bootProgressStatusText : 'Running');
									runPreRevealResizeGate(() => {
										if (closed) return;
										if (osBootSplash?.isVisible()) {
											checkOsSplashReveal();
										} else {
											maybeDismissSplash();
										}
									});
								} else {
									showStatus(osBootSplash?.isVisible() ? bootProgressStatusText : 'Running');
									maybeDismissSplash();
								}
							}
							if (closeDialogOpen && !session.isPaused()) {
								void session.pause();
								pausedByCloseDialog = true;
							}
							updateWindowTitle();
							syncPauseOverlay();
							syncLeds();
							if (!osBootSplash?.isVisible() && !preBootCoverActive) {
								syncPostRevealGuestDisplay();
							} else if (preBootCoverActive) {
								checkPreBootCoverReveal();
							}
							focusVmDisplay();
							startGuestWindowWatcher();
							registerRunningVmDisk(vm, { session });
						},
						onError: (msg) => {
							if (closed) return;
							splashErrorText = `Boot error: ${msg}`;
							if (!showWindowsBootBugcheck(msg)) {
								if (restoreOverlayActive) {
									hideRestoreOverlay();
									biosOverlay.hidden = false;
									renderBiosCanvas();
								} else if (splashPhase === 'splash') {
									renderBiosCanvas();
								}
							}
							showStatus(`Error: ${msg}`);
							updateWindowTitle();
						},
						onDiskActivity: (drive, kind) => {
							if (closed) return;
							pulseLed(drive, kind);
							if (kind === 'write') {
								notifyVmDiskWrite(vmId);
							}
						},
						onNetActivity: (dir) => {
							if (closed) return;
							pulseLed('nw', dir === 'rx' ? 'read' : 'write');
						},
						onMouseIntegration: (enabled) => {
							if (closed) return;
							guestAbsoluteMouse = enabled;
							syncLeds();
						},
						onPointerLockChange: (locked) => {
							if (closed) return;
							if (locked) {
								clearPointerLockFallback();
								wasPointerLocked = true;
								session.setFocused(true);
								session.setKeyboardEnabled(true);
								session.setMouseEnabled(true);
								syncLeds();
								showStatus(`Mouse captured. Press ${hostKeyLabel(vm.hostKey)} to release.`);
								return;
							}
							const droppedUnexpectedly = wasPointerLocked && !mouseIntegration;
							wasPointerLocked = false;
							clearPointerLockFallback();
							if (droppedUnexpectedly) {
								fallbackToUnlockedMouse(
									session.isPaused() ? 'Paused' : 'Mouse released (unlocked mouse active)'
								);
								return;
							}
							syncLeds();
							if (!mouseIntegration) {
								showStatus('Mouse integration disabled (click screen to capture)');
							} else {
								showStatus(
									session.isPaused()
										? 'Paused'
										: osBootSplash?.isVisible()
											? bootProgressStatusText
											: 'Running'
								);
							}
						},
						onScreenSize: () => {
							if (closed) return;
							if (preRevealResizeWaiter) {
								preRevealResizeWaiter();
							}
							checkOsSplashReveal();
							checkPreBootCoverReveal();
							// Wait until splash/pre-boot cover is dismissed before updating display scale.
							if (osBootSplash?.isVisible() || preBootCoverActive || splashPhase !== 'hidden') return;
							const native = session.getNativeDisplaySize();
							const now = performance.now();
							const revertedFromTarget =
								native.isGraphical &&
								!(native.width === 720 && native.height === 400) &&
								guestResizeGuard.recordGuestSize(native.width, native.height, now);
							let targetRejected = revertedFromTarget;
							if (pendingGuestResize && shouldReportGuestDisplayResize(native, pendingGuestResize)) {
								const matchedTarget = guestResizeGuard.matchesTarget(
									native.width,
									native.height,
									pendingGuestResize.targetW,
									pendingGuestResize.targetH
								);
								if (matchedTarget) {
									failedGuestResizeKey = '';
									failedGuestResizeCount = 0;
								} else {
									guestResizeGuard.recordFailure(pendingGuestResize.targetW, pendingGuestResize.targetH, now);
									targetRejected = true;
								}
								clearPendingGuestResize();
								showStatus(`Guest display resized to ${native.width}x${native.height}`);
							} else if (
								pendingGuestResize &&
								native.width === pendingGuestResize.prevW &&
								native.height === pendingGuestResize.prevH &&
								(native.width !== pendingGuestResize.targetW || native.height !== pendingGuestResize.targetH)
							) {
								// Guest reported its previous size back without adopting the requested mode.
								const failedKey = `${pendingGuestResize.targetW}x${pendingGuestResize.targetH}`;
								if (failedGuestResizeKey === failedKey) {
									failedGuestResizeCount += 1;
								} else {
									failedGuestResizeKey = failedKey;
									failedGuestResizeCount = 1;
								}
								failedGuestResizeAt = now;
								if (failedGuestResizeCount >= 2) {
									guestResizeGuard.recordFailure(pendingGuestResize.targetW, pendingGuestResize.targetH, now);
									targetRejected = true;
								}
							}
							if (
								launchAlignedTarget !== null &&
								guestResizeGuard.isBlocked(launchAlignedTarget.width, launchAlignedTarget.height, now)
							) {
								targetRejected = true;
							}
							const syncOuter = shouldSyncOuterWindowOnGuestResize({
								dynamicGuestResize,
								autoResizeGuest,
								userResizedWindow,
								maximized: windowHandle.isMaximized(),
								fullscreen: fullscreenMode,
								seamless: seamlessMode,
								targetRejected:
									targetRejected &&
									native.isGraphical &&
									!(native.width === 720 && native.height === 400),
							});
							const keepBootTarget =
								dynamicGuestResize &&
								autoResizeGuest &&
								!userResizedWindow &&
								!scaledMode &&
								!seamlessMode &&
								!targetRejected &&
								launchAlignedTarget !== null &&
								(launchAlignedTarget.width > native.width || launchAlignedTarget.height > native.height);
							if (keepBootTarget && launchAlignedTarget) {
								applyDisplayScale(true);
								if (
									!revertedFromTarget &&
									!pendingGuestResize &&
									(launchAlignedTarget.width !== lastGuestResizeW || launchAlignedTarget.height !== lastGuestResizeH) &&
									guestResizeGuard.canAutoRequest(launchAlignedTarget.width, launchAlignedTarget.height, now)
								) {
									scheduleGuestResizeHint(launchAlignedTarget.width, launchAlignedTarget.height, false);
								}
							} else if (syncOuter) {
								if (targetRejected && native.isGraphical && !(native.width === 720 && native.height === 400)) {
									launchAlignedTarget = { width: native.width, height: native.height };
									lastGuestResizeW = native.width;
									lastGuestResizeH = native.height;
								}
								syncWindowToGuest(true, true, targetRejected);
							} else {
								applyDisplayScale(true);
								if (
									dynamicGuestResize &&
									autoResizeGuest &&
									!scaledMode &&
									!seamlessMode &&
									!revertedFromTarget &&
									!pendingGuestResize &&
									now - lastGuestResizeAt > 1500
								) {
									const vpW = viewport.clientWidth;
									const vpH = viewport.clientHeight;
									const aligned = computeGuestAutoResizeTarget(vpW, vpH);
									if (
										aligned &&
										(aligned.width !== native.width || aligned.height !== native.height) &&
										(aligned.width !== lastGuestResizeW || aligned.height !== lastGuestResizeH) &&
										guestResizeGuard.canAutoRequest(aligned.width, aligned.height, now) &&
										vpW > 0 &&
										vpH > 0 &&
										(vpW - native.width > 16 || vpH - native.height > 16)
									) {
										scheduleGuestResizeHint(vpW, vpH, false);
									}
								}
							}
						},
						onStopped: () => {
							if (closed) return;
							inVmAppHost.closeAll();
							syncPauseOverlay();
							updateWindowTitle();
							syncLeds();
						},
						onKilled: () => {
							if (closed) return;
							allowClose = true;
							windowHandle.close();
						},
				};
				await session.start(screenEl, sessionCallbacks, { cold });
				} catch (err) {
					if (closed) return;
					const msg = err instanceof Error ? err.message : String(err);
					splashErrorText = `Boot error: ${msg}`;
					if (!showWindowsBootBugcheck(msg) && splashPhase === 'splash') {
						renderBiosCanvas();
					}
					showStatus(`Error: ${msg}`);
					updateWindowTitle();
				}
			};

			let unsubSessionGpu: (() => void) | null = null;
			const bindSessionListeners = (): void => {
				unsubSessionGpu?.();
				unsubSessionGpu =
					session instanceof VibeDosSession
						? session.onGpuInfoChange(() => {
								if (!closed) syncLeds();
							})
						: null;
				if (session instanceof VibeDosSession) {
					session.setBootProgressListener((info) => {
						if (closed || !osBootSplash?.isVisible()) return;
						const pct = Math.max(0, Math.min(99, Math.round(info.percent)));
						const text = info.moduleName
							? pct > 0
								? `Starting up... Loading ${info.moduleName} (${pct}%)`
								: `Starting up... Loading ${info.moduleName}`
							: pct > 0
								? `Starting up... (${pct}%)`
								: 'Starting up...';
						bootProgressStatusText = text;
						showStatus(text);
					});
					session.setSplashReleaseListener((reason) => {
						if (closed || !osBootSplash?.isVisible()) return;
						if (reason === 'error') {
							dismissOsSplashImmediate();
						} else if (reason === 'desktop' && !restoringPendingSnapshot) {
							scheduleOsSplashDesktopDismiss();
						}
					});
				} else if (session instanceof VibeRustSession) {
					session.setSplashReleaseListener((reason) => {
						if (closed || !osBootSplash?.isVisible()) return;
						if (reason === 'error') {
							dismissOsSplashImmediate();
						} else if (reason === 'desktop' && !restoringPendingSnapshot) {
							scheduleOsSplashDesktopDismiss();
						}
					});
				}
			};

			const restartWithCurrentConfig = async (cold = true): Promise<void> => {
				const prev = session;
				unsubSessionGpu?.();
				unsubSessionGpu = null;
				inVmAppHost.closeAll();
				await prev.destroy();
				if (closed) return;
				session = createVmSession(vm, cold || Boolean(pendingRestoreBytes), selectedEngineOverride);
				runtimeWindows.set(vmId, {
					vmId,
					win: windowHandle,
					session,
					focusDisplay: () => focusVmDisplay(),
					saveStateAndClose: performSaveStateAndClose,
					acpiShutdown: (closeAfter = false) => triggerAcpiShutdown(closeAfter),
					powerOffAndClose: performPowerOffAndClose,
				});
				bindSessionListeners();
				await startSession(cold);
			};

			bindSessionListeners();
			syncLeds();
			updateWindowTitle();
			applyDisplayScale();
			if (typeof requestAnimationFrame === 'function') {
				requestAnimationFrame(() => {
					snapLaunchBoundsToMeasuredChrome();
				});
			}
			void startSession(initialColdBoot);
			if (callbacks?.headless) {
				queueMicrotask(() => {
					if (!closed) windowHandle.minimize();
				});
			}

			return () => {
				closed = true;
				clearPreRevealResizeGate();
				hostKeyHeld = false;
				hostKeyComboUsed = false;
				if (seamlessMode) {
					seamlessMode = false;
					stopSeamlessCompositor();
					windowHandle.element.classList.remove('vibebox-window-seamless');
				}
				releasePointerLock();
				if (document.fullscreenElement === mainWin.element && document.exitFullscreen) {
					void document.exitFullscreen().catch(() => {});
				}
				document.removeEventListener('fullscreenchange', onDocumentFullscreenChange);
				document.removeEventListener('pointerlockchange', onPointerLockChange);
				document.removeEventListener('pointerlockerror', onPointerLockError);
				clearPointerLockFallback();
				window.removeEventListener('keydown', onWindowKeyDown, true);
				window.removeEventListener('keyup', onWindowKeyUp, true);
				window.removeEventListener('blur', onWindowBlur);
				window.removeEventListener('focus', onWindowFocus);
				window.removeEventListener('resize', onHostWindowResize);
				window.visualViewport?.removeEventListener('resize', onHostWindowResize);
				if (dprMediaQuery) {
					dprMediaQuery.removeEventListener('change', onDprChange);
					dprMediaQuery = null;
				}
				mainWin.element.removeEventListener('pointermove', onChinPointerMove);
				mainWin.element.removeEventListener('pointerdown', onChinPointerDown);
				mainWin.element.removeEventListener('pointerup', onChinPointerUp);
				viewportResizeObserver.disconnect();
				windowResizeClassObserver.disconnect();
				windowHandle.element.removeEventListener('vibeos:workarea-clamped', onWorkareaClamped);
				cursorStyleObserver.disconnect();
				guestLayerObserver.disconnect();
				perfOverlay.destroy();
				devtoolsProfiler.destroy();
				unsubWindowState?.();
				document.removeEventListener('visibilitychange', onHostVisibilityChange);
				window.removeEventListener('resize', onHostVisibilityChange);
				window.removeEventListener('pointerup', onHostVisibilityChange, true);
				siblingWindowsObserver?.disconnect();
				if (visibilitySyncRaf) window.cancelAnimationFrame(visibilitySyncRaf);
				if (maximizeHintRaf) window.cancelAnimationFrame(maximizeHintRaf);
				window.clearInterval(previewInterval);
				if (splashMinTimer) window.clearTimeout(splashMinTimer);
				if (guestResizeHintTimer) window.clearTimeout(guestResizeHintTimer);
				if (nativeWinViewportSyncTimer) window.clearTimeout(nativeWinViewportSyncTimer);
				clearPendingGuestResize();
				if (adjustWindowRaf) window.cancelAnimationFrame(adjustWindowRaf);
				stopSplashAnim();
				clearOsSplashMinHideTimer();
				stopOsSplashRevealTimer();
				stopPreBootCoverTimer();
				syncBootTelemetry(false);
				if (session instanceof VibeDosSession) {
					session.watchGuestWindows(null);
					session.setBootProgressListener(null);
					session.setSplashReleaseListener(null);
				} else if (session instanceof VibeRustSession) {
					session.setSplashReleaseListener(null);
				}
				osBootSplash?.dispose();
				for (const item of leds.values()) {
					if (item.timer) window.clearTimeout(item.timer);
				}
				unsubSessionGpu?.();
				unsubSessionGpu = null;
				unsubStore();
				viewport.removeEventListener('contextmenu', onViewportContextMenu);
				screenEl.removeEventListener('contextmenu', onViewportContextMenu);
				screenEl.removeEventListener('paste', onScreenPaste);
				micCapture?.stop();
				micCapture = null;
				inVmAppHost.dispose();
				childDialogs.closeAll();
				closeDialogWin = null;
				closeDialogOpen = false;
				menubar.dispose();
				miniMenubar?.dispose();

				const currentEntry = runtimeWindows.get(vmId);
				if (currentEntry && currentEntry.win === windowHandle) {
					runtimeWindows.delete(vmId);
				}

				const finalState: VmState = preserveSavedState ? 'saved' : 'powered-off';
				if (!runtimeWindows.has(vmId)) {
					unregisterRunningVmDisk(vmId);
				}
				void session.destroy().finally(() => {
					if (!runtimeWindows.has(vmId) && !activeVmSessions.has(vmId)) {
						vibeBoxStore.setState(vmId, finalState);
					}
				});
			};
		},
	});

	return win;
}
