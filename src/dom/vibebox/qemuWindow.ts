// Standalone QEMU GTK3 UI window (replicated from upstream QEMU ui/gtk.c) for v86, DosWasmX, and vibeDOS.
import './qemuWindow.css';
import { createGtkMenubar } from '../gtkMenubar';
import type { DesktopAPI, DesktopWindow } from '../types';
import { iconUrl } from '../types';
import { getHostProcess } from '../hostProcessRegistry';
import { VIBEDOS_NET_TOOLS_SLOT, getDefaultVms, vibeBoxStore } from './model';
import type { VmConfig } from './model';
import { V86Session } from './v86Bridge';
import { DosWasmXSession } from './dosWasmXBridge';
import { VibeDosSession, type VibeDosGpuInfo, type VibeDosShaderMode } from './vibeDosBridge';
import type { VmProcessMeta, VmSession } from './session';

export type StandaloneEngine = 'v86' | 'doswasmx' | 'vibedos';

export interface QemuWindowOptions {
	engine: StandaloneEngine;
	config?: VmConfig;
	processMeta?: VmProcessMeta;
	autoStart?: boolean;
	onExit?: (exitCode: number) => void;
}

export interface QemuWindowHandle {
	window: DesktopWindow;
	exitPromise: Promise<number>;
	close: (exitCode?: number) => void;
}

type ConsoleTab = 'vga' | 'serial0' | 'monitor';

// PS/2 set-1 make scancodes for QEMU HMP sendkey command
const QEMU_KEY_SCANCODES: Readonly<Record<string, { code: number; ext?: boolean }>> = {
	esc: { code: 0x01 },
	'1': { code: 0x02 },
	'2': { code: 0x03 },
	'3': { code: 0x04 },
	'4': { code: 0x05 },
	'5': { code: 0x06 },
	'6': { code: 0x07 },
	'7': { code: 0x08 },
	'8': { code: 0x09 },
	'9': { code: 0x0a },
	'0': { code: 0x0b },
	minus: { code: 0x0c },
	equal: { code: 0x0d },
	backspace: { code: 0x0e },
	tab: { code: 0x0f },
	q: { code: 0x10 },
	w: { code: 0x11 },
	e: { code: 0x12 },
	r: { code: 0x13 },
	t: { code: 0x14 },
	y: { code: 0x15 },
	u: { code: 0x16 },
	i: { code: 0x17 },
	o: { code: 0x18 },
	p: { code: 0x19 },
	bracket_left: { code: 0x1a },
	bracket_right: { code: 0x1b },
	ret: { code: 0x1c },
	enter: { code: 0x1c },
	ctrl: { code: 0x1d },
	ctrl_r: { code: 0x1d, ext: true },
	a: { code: 0x1e },
	s: { code: 0x1f },
	d: { code: 0x20 },
	f: { code: 0x21 },
	g: { code: 0x22 },
	h: { code: 0x23 },
	j: { code: 0x24 },
	k: { code: 0x25 },
	l: { code: 0x26 },
	semicolon: { code: 0x27 },
	apostrophe: { code: 0x28 },
	grave_accent: { code: 0x29 },
	shift: { code: 0x2a },
	backslash: { code: 0x2b },
	z: { code: 0x2c },
	x: { code: 0x2d },
	c: { code: 0x2e },
	v: { code: 0x2f },
	b: { code: 0x30 },
	n: { code: 0x31 },
	m: { code: 0x32 },
	comma: { code: 0x33 },
	dot: { code: 0x34 },
	slash: { code: 0x35 },
	shift_r: { code: 0x36 },
	asterisk: { code: 0x37 },
	alt: { code: 0x38 },
	alt_r: { code: 0x38, ext: true },
	spc: { code: 0x39 },
	space: { code: 0x39 },
	caps_lock: { code: 0x3a },
	f1: { code: 0x3b },
	f2: { code: 0x3c },
	f3: { code: 0x3d },
	f4: { code: 0x3e },
	f5: { code: 0x3f },
	f6: { code: 0x40 },
	f7: { code: 0x41 },
	f8: { code: 0x42 },
	f9: { code: 0x43 },
	f10: { code: 0x44 },
	f11: { code: 0x57 },
	f12: { code: 0x58 },
	home: { code: 0x47, ext: true },
	up: { code: 0x48, ext: true },
	pgup: { code: 0x49, ext: true },
	left: { code: 0x4b, ext: true },
	right: { code: 0x4d, ext: true },
	end: { code: 0x4f, ext: true },
	down: { code: 0x50, ext: true },
	pgdn: { code: 0x51, ext: true },
	insert: { code: 0x52, ext: true },
	delete: { code: 0x53, ext: true },
	del: { code: 0x53, ext: true },
};

function encodeQemuSendkey(combo: string): number[] | null {
	const parts = combo
		.trim()
		.toLowerCase()
		.split('-')
		.filter((part) => part.length > 0);
	if (!parts.length) return null;
	const entries: Array<{ code: number; ext?: boolean }> = [];
	for (const part of parts) {
		const mapped = QEMU_KEY_SCANCODES[part];
		if (!mapped) return null;
		entries.push(mapped);
	}
	const out: number[] = [];
	for (const entry of entries) {
		if (entry.ext) out.push(0xe0);
		out.push(entry.code);
	}
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.ext) out.push(0xe0);
		out.push(entry.code | 0x80);
	}
	return out;
}

function formatIps(ips: number): string {
	if (ips >= 1_000_000) return `${(ips / 1_000_000).toFixed(1)} MIPS`;
	if (ips >= 1_000) return `${(ips / 1_000).toFixed(0)} KIPS`;
	return `${Math.round(ips)} IPS`;
}

function formatMib(bytes: number): string {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function hex32(val: number): string {
	return (val >>> 0).toString(16).padStart(8, '0');
}

function hex16(val: number): string {
	return (val & 0xffff).toString(16).padStart(4, '0');
}

function cleanVmDisplayName(name: string): string {
	return name.replace(/\s*\(vibeDOS\)\s*$/i, '').trim() || name;
}

function engineDisplayName(engine: StandaloneEngine): string {
	if (engine === 'doswasmx') return 'DosWasmX';
	if (engine === 'vibedos') return 'vibeDOS';
	return 'v86';
}

function gpuBackendDisplayName(backend: VibeDosGpuInfo['backend']): string {
	if (backend === 'webgpu') return 'WebGPU';
	if (backend === 'webgl2') return 'WebGL2';
	return '2D';
}

function shaderModeDisplayName(mode: VibeDosShaderMode): string {
	if (mode === 'linear') return 'Linear';
	if (mode === 'crt') return 'CRT';
	return 'Nearest';
}

function nextShaderMode(mode: VibeDosShaderMode): VibeDosShaderMode {
	if (mode === 'nearest') return 'linear';
	if (mode === 'linear') return 'crt';
	return 'nearest';
}

function cloneConfigForStandalone(base: VmConfig, engine: StandaloneEngine): VmConfig {
	return {
		...base,
		id: `qemu-${engine}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
		engine,
		bootOrder: [...base.bootOrder],
		storage: {
			...(base.storage.fda ? { fda: { ...base.storage.fda } } : {}),
			...(base.storage.hda ? { hda: { ...base.storage.hda } } : {}),
			...(base.storage.cdrom ? { cdrom: { ...base.storage.cdrom } } : {}),
		},
		adapters: base.adapters.map((a) => ({
			...a,
			portForwarding: a.portForwarding.map((pf) => ({ ...pf })),
		})),
		serialPorts: base.serialPorts.map((s) => ({ ...s })),
		sharedFolders: base.sharedFolders.map((f) => ({ ...f })),
	};
}

function getQuickBootPresets(engine: StandaloneEngine): VmConfig[] {
	const matchesEngine = (vm: VmConfig): boolean => {
		if (engine === 'doswasmx') return vm.engine === 'doswasmx';
		if (engine === 'vibedos') return vm.engine === 'vibedos';
		return !vm.engine || vm.engine === 'v86';
	};
	const live = vibeBoxStore.getVms().filter(matchesEngine);
	if (live.length > 0) return live;
	return getDefaultVms().filter(matchesEngine);
}

export function openQemuWindow(api: DesktopAPI, options: QemuWindowOptions): QemuWindowHandle {
	const engine = options.engine;
	const engineLabel = engineDisplayName(engine);
	let activeConfig: VmConfig | null = options.config ?? null;
	let session: VmSession | null = null;
	let activeTab: ConsoleTab = 'vga';
	let zoomToFit = true;
	let zoomScale = 1;
	let grabOnHover = false;
	let inputGrabbed = false;
	let mouseIntegration = true;
	let showMenubar = true;
	let showTabs = false;
	let paused = false;
	let running = false;
	let disposed = false;
	let exitResolved = false;
	let resolveExit: (code: number) => void = () => {};
	const exitPromise = new Promise<number>((resolve) => {
		resolveExit = resolve;
	});

	const finishExit = (code: number): void => {
		if (exitResolved) return;
		exitResolved = true;
		options.onExit?.(code);
		resolveExit(code);
	};

	const initialVmName = activeConfig ? cleanVmDisplayName(activeConfig.name) : 'Select Image';
	let desktopWin: DesktopWindow | null = null;

	const buildTitle = (): string => {
		const vmName = activeConfig ? cleanVmDisplayName(activeConfig.name) : 'Select Image';
		let title = `${engineLabel} - QEMU (${vmName})`;
		if (paused) title += ' [Stopped]';
		if (inputGrabbed) title += ' - Press Ctrl+Alt+G to exit grab';
		return title;
	};

	const appId =
		engine === 'doswasmx' ? 'doswasmx-emulator' : engine === 'vibedos' ? 'vibedos-emulator' : 'v86-emulator';

	const win = api.openWindow({
		title: `${engineLabel} - QEMU (${initialVmName})`,
		appId,
		icon: iconUrl('devices/16/computer.png'),
		width: 800,
		height: 580,
		minWidth: 420,
		minHeight: 320,
		resizable: true,
		render: (w) => {
			desktopWin = w;

			const root = document.createElement('div');
			root.className = 'qemu-gtk-root';

			const menubarWrap = document.createElement('div');
			menubarWrap.className = 'qemu-gtk-menubar-wrap';

			const tabBar = document.createElement('div');
			tabBar.className = 'qemu-gtk-tabs';
			tabBar.setAttribute('role', 'tablist');
			tabBar.hidden = !showTabs;

			const makeTabBtn = (tab: ConsoleTab, label: string): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'qemu-gtk-tab';
				btn.setAttribute('role', 'tab');
				btn.textContent = label;
				btn.addEventListener('click', () => setActiveTab(tab));
				return btn;
			};

			const vgaTabBtn = makeTabBtn('vga', 'VGA');
			const serialTabBtn = makeTabBtn('serial0', 'serial0');
			const monitorTabBtn = makeTabBtn('monitor', 'compat_monitor0');
			tabBar.append(vgaTabBtn, serialTabBtn, monitorTabBtn);

			const stack = document.createElement('div');
			stack.className = 'qemu-gtk-stack';

			// Page 1: VGA
			const vgaPage = document.createElement('div');
			vgaPage.className = 'qemu-gtk-page qemu-gtk-vga-page qemu-gtk-fit';

			const vgaStage = document.createElement('div');
			vgaStage.className = 'qemu-gtk-vga-stage';
			vgaStage.tabIndex = 0;

			const screenHost = document.createElement('div');
			screenHost.className = 'qemu-gtk-screen';
			vgaStage.append(screenHost);

			const overlay = document.createElement('div');
			overlay.className = 'qemu-gtk-overlay';
			overlay.hidden = true;
			const overlayTitle = document.createElement('div');
			overlayTitle.className = 'qemu-gtk-overlay-title';
			const progressTrack = document.createElement('div');
			progressTrack.className = 'qemu-gtk-progress-track';
			const progressFill = document.createElement('div');
			progressFill.className = 'qemu-gtk-progress-fill';
			progressTrack.append(progressFill);
			const overlayError = document.createElement('div');
			overlayError.className = 'qemu-gtk-overlay-error';
			overlayError.hidden = true;
			overlay.append(overlayTitle, progressTrack, overlayError);

			// Quick-boot picker (shown when no VM/image was provided)
			const picker = document.createElement('div');
			picker.className = 'qemu-gtk-picker';
			picker.hidden = Boolean(activeConfig && options.autoStart !== false);

			vgaPage.append(vgaStage, overlay, picker);

			// Page 2: serial0
			const serialPage = document.createElement('div');
			serialPage.className = 'qemu-gtk-page qemu-gtk-console';
			serialPage.hidden = true;
			const serialOut = document.createElement('pre');
			serialOut.className = 'qemu-gtk-console-out';
			serialOut.tabIndex = 0;
			serialPage.append(serialOut);

			// Page 3: compat_monitor0
			const monitorPage = document.createElement('div');
			monitorPage.className = 'qemu-gtk-page qemu-gtk-console';
			monitorPage.hidden = true;
			const monitorOut = document.createElement('pre');
			monitorOut.className = 'qemu-gtk-console-out';
			const monitorPromptRow = document.createElement('div');
			monitorPromptRow.className = 'qemu-gtk-monitor-prompt-row';
			const monitorPromptLabel = document.createElement('span');
			monitorPromptLabel.className = 'qemu-gtk-monitor-prompt';
			monitorPromptLabel.textContent = '(qemu)';
			const monitorInput = document.createElement('input');
			monitorInput.type = 'text';
			monitorInput.className = 'qemu-gtk-monitor-input';
			monitorInput.autocomplete = 'off';
			monitorInput.spellcheck = false;
			monitorPromptRow.append(monitorPromptLabel, monitorInput);
			monitorPage.append(monitorOut, monitorPromptRow);

			stack.append(vgaPage, serialPage, monitorPage);

			// Bottom status bar
			const statusBar = document.createElement('div');
			statusBar.className = 'qemu-gtk-statusbar';

			const statusLeft = document.createElement('div');
			statusLeft.className = 'qemu-gtk-status-left';
			const statusEngine = document.createElement('span');
			statusEngine.className = 'qemu-gtk-status-badge';
			statusEngine.textContent = engineLabel;
			const statusSep1 = document.createElement('span');
			statusSep1.className = 'qemu-gtk-status-sep';
			statusSep1.textContent = '|';
			const statusRam = document.createElement('span');
			statusRam.className = 'qemu-gtk-status-metric';
			const statusSep2 = document.createElement('span');
			statusSep2.className = 'qemu-gtk-status-sep';
			statusSep2.textContent = '|';
			const statusPerf = document.createElement('span');
			statusPerf.className = 'qemu-gtk-status-metric';
			statusPerf.textContent = '0 FPS';
			const statusGpuSep = document.createElement('span');
			statusGpuSep.className = 'qemu-gtk-status-sep';
			statusGpuSep.textContent = '|';
			statusGpuSep.hidden = true;
			const statusGpuBtn = document.createElement('button');
			statusGpuBtn.type = 'button';
			statusGpuBtn.className = 'qemu-gtk-status-gpu';
			statusGpuBtn.hidden = true;
			statusLeft.append(
				statusEngine,
				statusSep1,
				statusRam,
				statusSep2,
				statusPerf,
				statusGpuSep,
				statusGpuBtn
			);

			const statusRight = document.createElement('div');
			statusRight.className = 'qemu-gtk-status-right';
			const statusState = document.createElement('span');
			statusState.className = 'qemu-gtk-status-state';
			statusState.dataset.state = 'stopped';
			statusState.textContent = 'Ready';
			const statusSep3 = document.createElement('span');
			statusSep3.className = 'qemu-gtk-status-sep';
			statusSep3.textContent = '|';
			const statusHint = document.createElement('span');
			statusHint.className = 'qemu-gtk-status-hint';
			statusHint.textContent = 'Mouse synced (Ctrl+Alt+G to grab)';
			statusRight.append(statusState, statusSep3, statusHint);

			statusBar.append(statusLeft, statusRight);
			root.append(menubarWrap, tabBar, stack, statusBar);
			w.content.append(root);

			let unsubGpuInfo: (() => void) | null = null;

			const updateGpuStatus = (info: VibeDosGpuInfo | null): void => {
				if (engine !== 'vibedos' || !info) {
					statusGpuSep.hidden = true;
					statusGpuBtn.hidden = true;
					return;
				}
				const backendLabel = gpuBackendDisplayName(info.backend);
				const modeLabel = shaderModeDisplayName(info.shaderMode);
				const accel3dActive = info.backend === 'webgpu' || info.backend === 'webgl2';
				const badgeBase = accel3dActive ? `${backendLabel} 3D` : backendLabel;
				statusGpuSep.hidden = false;
				statusGpuBtn.hidden = false;
				statusGpuBtn.textContent =
					info.shaderMode === 'nearest' ? badgeBase : `${badgeBase}: ${modeLabel}`;
				statusGpuBtn.dataset.backend = info.backend;
				statusGpuBtn.dataset.shaderMode = info.shaderMode;
				const ctrlPart = info.graphicsController ? `${info.graphicsController}, ` : '';
				const vramPart = typeof info.vramMb === 'number' ? `${info.vramMb} MB VRAM, ` : '';
				const accelPart = accel3dActive ? '3D Acceleration: Enabled' : '3D Acceleration: Disabled (2D Canvas)';
				const uploadsPart =
					typeof info.uploadsPerSec === 'number' ? `, ${info.uploadsPerSec} uploads/s` : '';
				statusGpuBtn.title = `${backendLabel} (${ctrlPart}${vramPart}${info.adapterName}, ${info.vendor}, max ${info.maxTextureSize}px${uploadsPart}) | ${accelPart} | Shader: ${modeLabel} (click to cycle Nearest / Linear / CRT)`;
			};

			statusGpuBtn.addEventListener('click', () => {
				if (!(session instanceof VibeDosSession)) return;
				const current = session.getGpuInfo()?.shaderMode ?? 'nearest';
				session.setShaderMode(nextShaderMode(current));
				updateGpuStatus(session.getGpuInfo());
			});

			const updateTitle = (): void => {
				w.setTitle(buildTitle());
			};

			const updateStatusBar = (): void => {
				if (activeConfig) {
					statusRam.textContent =
						engine === 'v86'
							? `${activeConfig.memoryMb} MiB RAM / ${activeConfig.vgaMemoryMb} MiB VRAM`
							: engine === 'vibedos'
								? `${activeConfig.cpuCount ?? 2} vCPU | ${activeConfig.memoryMb} MiB RAM / ${activeConfig.vgaMemoryMb} MiB VRAM`
								: `${activeConfig.memoryMb} MiB RAM`;
				} else {
					statusRam.textContent = 'No VM loaded';
				}
				if (running && paused) {
					statusState.dataset.state = 'paused';
					statusState.textContent = 'Paused';
				} else if (running) {
					statusState.dataset.state = 'running';
					statusState.textContent = 'Running';
				} else {
					statusState.dataset.state = 'stopped';
					statusState.textContent = activeConfig ? 'Stopped' : 'Ready';
				}
				statusHint.textContent = inputGrabbed
					? 'Grabbed (Right Ctrl or Esc to release)'
					: !mouseIntegration
						? 'Click screen to lock mouse (Right Ctrl to release)'
						: 'Mouse synced (Ctrl+Alt+G to grab)';
			};

			// Keep 720x400 and 640x400 DOS text/VGA modes at their native un-stretched aspect ratio.
			// Only aspect-correct ultra-wide 200-line CGA modes (640x200 -> 640x400, 320x200 -> 640x400).
			const getCrtDisplaySize = (nativeW: number, nativeH: number): { width: number; height: number } => {
				const w = Math.max(320, Math.round(nativeW));
				const h = Math.max(200, Math.round(nativeH));
				if ((w === 640 || w === 320) && h === 200) {
					return { width: 640, height: 400 };
				}
				if (w === 320 && h === 240) {
					return { width: 640, height: 480 };
				}
				return { width: w, height: h };
			};

			const applyViewportScale = (): void => {
				vgaPage.classList.toggle('qemu-gtk-fit', zoomToFit);
				if (engine === 'doswasmx') {
					const iframe = screenHost.querySelector('iframe');
					if (iframe) {
						if (zoomToFit) {
							screenHost.style.width = '100%';
							screenHost.style.height = '100%';
							screenHost.style.transform = '';
						} else {
							const native = session?.getNativeDisplaySize() ?? { width: 640, height: 480, isGraphical: true };
							const crt = getCrtDisplaySize(native.width, native.height);
							screenHost.style.width = `${Math.round(crt.width * zoomScale)}px`;
							screenHost.style.height = `${Math.round(crt.height * zoomScale)}px`;
							screenHost.style.transform = '';
						}
					}
					session?.setScale(zoomToFit ? 'fit' : 'fixed', zoomScale);
					return;
				}
				const native = session?.getNativeDisplaySize() ?? { width: 720, height: 400, isGraphical: true };
				const crt = getCrtDisplaySize(native.width, native.height);
				if (native.isGraphical) {
					if (zoomToFit) {
						const rect = vgaPage.getBoundingClientRect();
						if (rect.width > 0 && rect.height > 0) {
							const fitScale = Math.min(rect.width / crt.width, rect.height / crt.height);
							screenHost.style.width = `${Math.max(1, Math.round(crt.width * fitScale))}px`;
							screenHost.style.height = `${Math.max(1, Math.round(crt.height * fitScale))}px`;
							screenHost.style.transform = '';
						}
					} else {
						screenHost.style.width = `${Math.max(1, Math.round(crt.width * zoomScale))}px`;
						screenHost.style.height = `${Math.max(1, Math.round(crt.height * zoomScale))}px`;
						screenHost.style.transform = '';
					}
				} else if (zoomToFit) {
					const rect = vgaPage.getBoundingClientRect();
					if (rect.width > 0 && rect.height > 0 && native.width > 0 && native.height > 0) {
						const fitScale = Math.min(rect.width / native.width, rect.height / native.height);
						screenHost.style.width = '';
						screenHost.style.height = '';
						screenHost.style.transform = `scale(${Math.max(0.2, fitScale)})`;
					}
				} else {
					screenHost.style.width = '';
					screenHost.style.height = '';
					screenHost.style.transform = `scale(${zoomScale})`;
				}
				session?.setScale(zoomToFit ? 'fit' : 'fixed', zoomScale);
			};

			const setGrab = (next: boolean): void => {
				if (inputGrabbed === next) return;
				inputGrabbed = next;
				if (inputGrabbed) {
					vgaStage.focus({ preventScroll: true });
					if (session) {
						session.setKeyboardEnabled(true);
						session.setMouseEnabled(true);
						session.lockMouse();
					} else {
						const target = screenHost.querySelector('canvas') ?? vgaStage;
						if (typeof target.requestPointerLock === 'function' && document.pointerLockElement !== target) {
							try {
								const res = target.requestPointerLock() as unknown as Promise<void> | undefined;
								if (res && typeof res.catch === 'function') res.catch(() => undefined);
							} catch {
								// Pointer lock may be rejected outside a direct user gesture.
							}
						}
					}
				} else {
					session?.unlockMouse?.();
					const lockEl = document.pointerLockElement;
					if (lockEl && (root.contains(lockEl) || lockEl === document.body)) {
						document.exitPointerLock?.();
					}
				}
				updateTitle();
				updateStatusBar();
			};

			const setMouseIntegrationMode = (enabled: boolean): void => {
				mouseIntegration = enabled;
				session?.setMouseIntegration?.(enabled);
				if (enabled) {
					setGrab(false);
				} else if (running && !paused) {
					session?.lockMouse();
				}
				updateTitle();
				updateStatusBar();
			};

			const onPointerLockChange = (): void => {
				const lockEl = document.pointerLockElement;
				const lockedInside =
					Boolean(session?.isPointerLocked?.()) ||
					Boolean(lockEl && (root.contains(lockEl) || lockEl === document.body));
				if (!lockedInside && inputGrabbed) {
					inputGrabbed = false;
					updateTitle();
					updateStatusBar();
				}
			};
			document.addEventListener('pointerlockchange', onPointerLockChange);

			const setActiveTab = (tab: ConsoleTab): void => {
				activeTab = tab;
				vgaPage.hidden = tab !== 'vga';
				serialPage.hidden = tab !== 'serial0';
				monitorPage.hidden = tab !== 'monitor';
				vgaTabBtn.classList.toggle('qemu-gtk-tab-active', tab === 'vga');
				serialTabBtn.classList.toggle('qemu-gtk-tab-active', tab === 'serial0');
				monitorTabBtn.classList.toggle('qemu-gtk-tab-active', tab === 'monitor');
				vgaTabBtn.setAttribute('aria-selected', String(tab === 'vga'));
				serialTabBtn.setAttribute('aria-selected', String(tab === 'serial0'));
				monitorTabBtn.setAttribute('aria-selected', String(tab === 'monitor'));
				if (tab !== 'vga' && inputGrabbed) {
					setGrab(false);
				}
				if (session) {
					session.setKeyboardEnabled(tab === 'vga');
				}
				if (tab === 'vga') {
					applyViewportScale();
					vgaStage.focus({ preventScroll: true });
				} else if (tab === 'serial0') {
					serialOut.focus({ preventScroll: true });
					serialOut.scrollTop = serialOut.scrollHeight;
				} else if (tab === 'monitor') {
					monitorInput.focus({ preventScroll: true });
					monitorOut.scrollTop = monitorOut.scrollHeight;
				}
			};

			// Serial console buffer (serial0)
			let serialBuffer = '';
			const MAX_SERIAL_CHARS = 65536;
			const appendSerialText = (text: string): void => {
				serialBuffer += text;
				if (serialBuffer.length > MAX_SERIAL_CHARS) {
					serialBuffer = serialBuffer.slice(serialBuffer.length - MAX_SERIAL_CHARS);
				}
				serialOut.textContent = serialBuffer;
				serialOut.scrollTop = serialOut.scrollHeight;
			};

			const handleSerialByte = (byte: number): void => {
				if (byte === 0x0d) return;
				if (byte === 0x08 || byte === 0x7f) {
					if (serialBuffer.length > 0) {
						serialBuffer = serialBuffer.slice(0, -1);
						serialOut.textContent = serialBuffer;
					}
					return;
				}
				if (byte === 0x0a || byte === 0x09 || (byte >= 0x20 && byte <= 0x7e)) {
					appendSerialText(String.fromCharCode(byte));
				}
			};

			serialOut.addEventListener('keydown', (event) => {
				if (activeTab !== 'serial0') return;
				if (event.ctrlKey && event.altKey) return;
				if (!session?.sendSerial) return;
				if (event.key === 'Enter') {
					event.preventDefault();
					session.sendSerial('\r');
				} else if (event.key === 'Backspace') {
					event.preventDefault();
					session.sendSerial('\x7f');
				} else if (event.key === 'Tab') {
					event.preventDefault();
					session.sendSerial('\t');
				} else if (event.key === 'Escape') {
					event.preventDefault();
					session.sendSerial('\x1b');
				} else if (event.ctrlKey && event.key.length === 1) {
					const code = event.key.toUpperCase().charCodeAt(0) - 64;
					if (code >= 1 && code <= 26) {
						event.preventDefault();
						session.sendSerial(String.fromCharCode(code));
					}
				} else if (event.key.length === 1 && !event.metaKey) {
					event.preventDefault();
					session.sendSerial(event.key);
				}
			});

			serialOut.addEventListener('paste', (event) => {
				if (activeTab !== 'serial0' || !session?.sendSerial) return;
				const text = event.clipboardData?.getData('text/plain');
				if (text) {
					event.preventDefault();
					session.sendSerial(text.replace(/\n/g, '\r'));
				}
			});

			// QEMU HMP monitor (compat_monitor0)
			const monitorHistory: string[] = [];
			let monitorHistoryIdx = -1;
			const appendMonitor = (line: string): void => {
				monitorOut.textContent = (monitorOut.textContent ?? '') + line + '\n';
				monitorOut.scrollTop = monitorOut.scrollHeight;
			};

			appendMonitor(`QEMU 9.2.0 monitor (${engineLabel} backend) - type 'help' for more information`);

			const runMonitorCommand = async (rawLine: string): Promise<void> => {
				const line = rawLine.trim();
				appendMonitor(`(qemu) ${rawLine}`);
				if (!line) return;
				monitorHistory.push(line);
				monitorHistoryIdx = monitorHistory.length;
				const parts = line.split(/\s+/);
				const cmd = parts[0].toLowerCase();
				const arg1 = parts[1]?.toLowerCase() ?? '';

				if (cmd === 'help' || cmd === '?') {
					appendMonitor(
						[
							'Supported HMP commands:',
							'  help                 show this help',
							'  info status          show VM running status',
							'  info version         show emulator version',
							'  info registers       show CPU registers / execution counters',
							'  info block           show attached block devices',
							'  info mem             show guest memory and host process RSS/VSZ',
							'  info gpu             show GPU render backend and adapter telemetry',
							'  stop                 pause VM execution',
							'  cont                 resume VM execution',
							'  system_reset         cold reset the VM',
							'  system_powerdown     send ACPI powerdown / stop VM',
							'  sendkey <keys>       send key combo (e.g. ctrl-alt-delete, ret, esc)',
							'  quit                 stop VM and close QEMU window',
						].join('\n')
					);
					return;
				}

				if (cmd === 'info') {
					if (arg1 === 'status') {
						const st = !session || !running ? 'shutdown' : paused ? 'paused' : 'running';
						appendMonitor(`VM status: ${st}`);
						return;
					}
					if (arg1 === 'version') {
						appendMonitor(`9.2.0 (vibeOS QEMU GTK frontend / ${engineLabel} engine)`);
						return;
					}
					if (arg1 === 'block') {
						if (!activeConfig) {
							appendMonitor('No VM configuration loaded.');
							return;
						}
						const slots: Array<[string, typeof activeConfig.storage.hda]> = [
							['ide0-hd0', activeConfig.storage.hda],
							['ide1-cd0', activeConfig.storage.cdrom],
							['floppy0', activeConfig.storage.fda],
						];
						for (const [dev, slot] of slots) {
							if (slot && slot.source !== 'none') {
								const loc = slot.url || slot.image || slot.label;
								const sizeStr = slot.size ? ` (${formatMib(slot.size)})` : '';
								appendMonitor(`${dev}: ${loc}${sizeStr} [${slot.source}]`);
							} else {
								appendMonitor(`${dev}: [not inserted]`);
							}
						}
						return;
					}
					if (arg1 === 'mem' || arg1 === 'memory') {
						if (!activeConfig) {
							appendMonitor('No VM configuration loaded.');
							return;
						}
						const pid = session?.getHostPid?.() ?? null;
						const proc = pid !== null ? getHostProcess(pid) : undefined;
						appendMonitor(`Guest RAM: ${activeConfig.memoryMb} MiB`);
						if (engine === 'v86') {
							appendMonitor(`VGA VRAM:  ${activeConfig.vgaMemoryMb} MiB`);
						}
						if (proc) {
							appendMonitor(
								`Host PID:  ${proc.pid} (RSS ${formatMib(proc.rssBytes)}, VSZ ${formatMib(proc.vsizeBytes)}, state ${proc.state})`
							);
						}
						return;
					}
					if (arg1 === 'registers') {
						if (!session) {
							appendMonitor('No active VM session.');
							return;
						}
						if (engine === 'v86') {
							const inst = session.getInstance() as {
								v86?: {
									cpu?: {
										reg32?: Int32Array;
										instruction_pointer?: number;
										flags?: number;
									};
								};
							} | null;
							const cpu = inst?.v86?.cpu;
							const insns = session.getInstructionCounter?.() ?? 0;
							if (cpu?.reg32 && cpu.reg32.length >= 8) {
								const r = cpu.reg32;
								appendMonitor(
									`EAX=${hex32(r[0])} EBX=${hex32(r[3])} ECX=${hex32(r[1])} EDX=${hex32(r[2])}`
								);
								appendMonitor(
									`ESI=${hex32(r[6])} EDI=${hex32(r[7])} EBP=${hex32(r[5])} ESP=${hex32(r[4])}`
								);
								const eip = typeof cpu.instruction_pointer === 'number' ? hex32(cpu.instruction_pointer) : '00000000';
								const efl = typeof cpu.flags === 'number' ? hex32(cpu.flags) : '00000002';
								appendMonitor(`EIP=${eip} EFL=${efl} INSNS=${insns}`);
								return;
							}
							appendMonitor(`v86 CPU active (instructions=${insns}, remote=${session.isRemote()})`);
							return;
						}
						if (engine === 'vibedos') {
							const insns = session.getInstructionCounter?.() ?? 0;
							const regs = await (session as VibeDosSession).getRegs?.();
							if (regs) {
								appendMonitor(`AX=${hex16(regs.ax)} BX=${hex16(regs.bx)} CX=${hex16(regs.cx)} DX=${hex16(regs.dx)}`);
								appendMonitor(`SI=${hex16(regs.si)} DI=${hex16(regs.di)} BP=${hex16(regs.bp)} SP=${hex16(regs.sp)}`);
								appendMonitor(`CS=${hex16(regs.cs)} DS=${hex16(regs.ds)} ES=${hex16(regs.es)} SS=${hex16(regs.ss)}`);
								appendMonitor(`IP=${hex16(regs.ip)} FL=${hex16(regs.flags)} INSNS=${regs.instructionCount || insns}`);
								return;
							}
							appendMonitor(`vibeDOS CPU active (instructions=${insns}, remote=${session.isRemote()})`);
							return;
						}
						const stats = session.getStats();
						appendMonitor(`DosWasmX CPU active (uptime=${Math.round(stats.uptimeMs / 1000)}s, ram=${stats.memoryMb} MiB)`);
						return;
					}
					if (arg1 === 'gpu') {
						if (!session) {
							appendMonitor('No active VM session.');
							return;
						}
						const native = session.getNativeDisplaySize();
						if (engine === 'vibedos' && session instanceof VibeDosSession) {
							const gpu = session.getGpuInfo();
							if (gpu) {
								appendMonitor(`Controller:       ${gpu.graphicsController ?? activeConfig?.graphicsController ?? 'VBoxSVGA'}`);
								appendMonitor(`Video Memory:     ${gpu.vramMb ?? activeConfig?.vgaMemoryMb ?? 8} MiB`);
								appendMonitor(`3D Acceleration:  ${gpu.enable3d ? 'Enabled' : 'Disabled'}`);
								appendMonitor(`Backend:          ${gpuBackendDisplayName(gpu.backend)}`);
								appendMonitor(`Adapter:          ${gpu.adapterName}`);
								appendMonitor(`Vendor:           ${gpu.vendor}`);
								appendMonitor(`Architecture:     ${gpu.architecture}`);
								appendMonitor(`Max Texture Size: ${gpu.maxTextureSize}x${gpu.maxTextureSize}`);
								appendMonitor(`Resolution:       ${native.width}x${native.height}`);
								appendMonitor(`Shader Mode:      ${shaderModeDisplayName(gpu.shaderMode)} (${gpu.shaderMode})`);
								if (typeof gpu.uploadsPerSec === 'number') {
									appendMonitor(`Texture Uploads:  ${gpu.uploadsPerSec}/s`);
								}
								return;
							}
							appendMonitor('Backend:          Initializing / 2D fallback');
							appendMonitor(`Resolution:       ${native.width}x${native.height}`);
							return;
						}
						appendMonitor(`Backend:          2D Canvas (${engineLabel})`);
						appendMonitor(`Resolution:       ${native.width}x${native.height}`);
						return;
					}
					appendMonitor(`unknown info subcommand: '${arg1 || '(none)'}'. Try: status, version, registers, block, mem, gpu`);
					return;
				}

				if (cmd === 'stop') {
					await togglePause(true);
					appendMonitor('VM paused.');
					return;
				}

				if (cmd === 'cont' || cmd === 'c') {
					await togglePause(false);
					appendMonitor('VM resumed.');
					return;
				}

				if (cmd === 'system_reset') {
					resetVm();
					appendMonitor('VM reset requested.');
					return;
				}

				if (cmd === 'system_powerdown') {
					powerDownVm();
					appendMonitor('ACPI powerdown sent.');
					return;
				}

				if (cmd === 'sendkey') {
					if (!session) {
						appendMonitor('No active VM session.');
						return;
					}
					const combo = parts[1] ?? '';
					const codes = encodeQemuSendkey(combo);
					if (!codes) {
						appendMonitor(`invalid key specification: '${combo}'`);
						return;
					}
					await session.sendScancodes(codes);
					appendMonitor(`sent key: ${combo}`);
					return;
				}

				if (cmd === 'quit' || cmd === 'q') {
					quitVm(0);
					return;
				}

				appendMonitor(`unknown command: '${cmd}'`);
			};

			monitorInput.addEventListener('keydown', (event) => {
				if (event.ctrlKey && event.altKey) return;
				if (event.key === 'Enter') {
					event.preventDefault();
					const val = monitorInput.value;
					monitorInput.value = '';
					void runMonitorCommand(val);
				} else if (event.key === 'ArrowUp') {
					event.preventDefault();
					if (monitorHistory.length > 0 && monitorHistoryIdx > 0) {
						monitorHistoryIdx--;
						monitorInput.value = monitorHistory[monitorHistoryIdx];
					}
				} else if (event.key === 'ArrowDown') {
					event.preventDefault();
					if (monitorHistoryIdx < monitorHistory.length - 1) {
						monitorHistoryIdx++;
						monitorInput.value = monitorHistory[monitorHistoryIdx];
					} else {
						monitorHistoryIdx = monitorHistory.length;
						monitorInput.value = '';
					}
				}
			});

			// VM lifecycle controls
			const togglePause = async (forcePaused?: boolean): Promise<void> => {
				if (!session || !running) return;
				const target = forcePaused !== undefined ? forcePaused : !paused;
				if (target === paused) return;
				if (target) {
					await session.pause();
					paused = true;
				} else {
					session.resume();
					paused = false;
				}
				updateTitle();
				updateStatusBar();
			};

			const resetVm = (): void => {
				if (!session) return;
				paused = false;
				session.reset();
				updateTitle();
				updateStatusBar();
			};

			const powerDownVm = (): void => {
				if (!session) return;
				session.acpiShutdown();
				if (engine === 'doswasmx' || engine === 'vibedos') {
					void session.stop();
					running = false;
					paused = false;
				}
				updateTitle();
				updateStatusBar();
			};

			const quitVm = (exitCode = 0): void => {
				if (disposed) return;
				finishExit(exitCode);
				w.close();
			};

			const bootConfig = async (cfg: VmConfig): Promise<void> => {
				unsubGpuInfo?.();
				unsubGpuInfo = null;
				updateGpuStatus(null);
				if (session) {
					await session.destroy();
					session = null;
				}
				activeConfig = cfg;
				picker.hidden = true;
				overlay.hidden = false;
				overlayError.hidden = true;
				const displayName = cleanVmDisplayName(cfg.name);
				overlayTitle.textContent = `Booting ${displayName}...`;
				progressFill.style.width = '5%';
				serialBuffer = '';
				serialOut.textContent =
					engine === 'doswasmx' || engine === 'vibedos'
						? '(serial0 is only available on the v86 backend)\n'
						: '';
				paused = false;
				running = true;
				updateTitle();
				updateStatusBar();

				const nextSession: VmSession =
					engine === 'doswasmx'
						? new DosWasmXSession(cfg, options.processMeta)
						: engine === 'vibedos'
							? new VibeDosSession(cfg, options.processMeta)
							: new V86Session(cfg, options.processMeta);
				session = nextSession;
				nextSession.setMouseIntegration?.(mouseIntegration);
				if (nextSession instanceof VibeDosSession) {
					unsubGpuInfo = nextSession.onGpuInfoChange((info) => {
						if (session !== nextSession || disposed) return;
						updateGpuStatus(info);
					});
					updateGpuStatus(nextSession.getGpuInfo());
				}

				try {
					await nextSession.start(screenHost, {
						onProgress: (label, fraction) => {
							if (session !== nextSession || disposed) return;
							overlayTitle.textContent = label;
							progressFill.style.width = `${Math.max(4, Math.min(100, Math.round(fraction * 100)))}%`;
						},
						onReady: () => {
							if (session !== nextSession || disposed) return;
							overlay.hidden = true;
							running = true;
							paused = false;
							applyViewportScale();
							updateTitle();
							updateStatusBar();
							vgaStage.focus({ preventScroll: true });
						},
						onError: (msg) => {
							if (session !== nextSession || disposed) return;
							overlay.hidden = false;
							overlayTitle.textContent = `Failed to boot ${displayName}`;
							overlayError.hidden = false;
							overlayError.textContent = msg;
							running = false;
							updateTitle();
							updateStatusBar();
						},
						onScreenSize: () => {
							if (session !== nextSession || disposed) return;
							applyViewportScale();
						},
						onPointerLockChange: (locked) => {
							if (session !== nextSession || disposed) return;
							if (inputGrabbed !== locked) {
								inputGrabbed = locked;
								updateTitle();
								updateStatusBar();
							}
						},
						onSerialChar: (port, byte) => {
							if (session !== nextSession || disposed || port !== 0) return;
							handleSerialByte(byte);
						},
						onStopped: () => {
							if (session !== nextSession || disposed) return;
							running = false;
							paused = false;
							updateTitle();
							updateStatusBar();
						},
						onKilled: () => {
							if (session !== nextSession || disposed) return;
							quitVm(143);
						},
					});
				} catch (error) {
					if (disposed) return;
					overlay.hidden = false;
					overlayTitle.textContent = `Failed to boot ${displayName}`;
					overlayError.hidden = false;
					overlayError.textContent = error instanceof Error ? error.message : String(error);
					running = false;
					updateTitle();
					updateStatusBar();
				}
			};

			// Build quick-boot selector UI
			const renderQuickBootPicker = (): void => {
				picker.textContent = '';
				const presets = getQuickBootPresets(engine);
				let selected: VmConfig | null =
					(activeConfig
						? presets.find(
								(vm) =>
									vm.id === activeConfig?.id ||
									(activeConfig?.presetKey !== undefined &&
										vm.presetKey === activeConfig.presetKey)
							)
						: undefined) ??
					presets[0] ??
					null;

				const header = document.createElement('div');
				header.className = 'qemu-gtk-picker-header';
				const titleWrap = document.createElement('div');
				const h = document.createElement('h3');
				h.className = 'qemu-gtk-picker-title';
				h.textContent = `${engineLabel} Quick Boot`;
				const sub = document.createElement('p');
				sub.className = 'qemu-gtk-picker-sub';
				sub.textContent =
					engine === 'doswasmx'
						? 'Choose a DOS or Windows image to boot in DosWasmX.'
						: engine === 'vibedos'
							? 'Choose a DOS or Windows image (1.01 through XP) to boot natively in vibeDOS.'
							: 'Choose an x86 virtual machine or built-in image to boot in v86.';
				titleWrap.append(h, sub);
				header.append(titleWrap);

				const list = document.createElement('div');
				list.className = 'qemu-gtk-picker-list';

				const ramInput = document.createElement('input');
				ramInput.type = 'number';
				ramInput.className = 'qemu-gtk-picker-ram';
				ramInput.min = '4';
				ramInput.max = '1024';
				ramInput.step = '4';
				ramInput.value = String(
					selected?.memoryMb ?? (engine === 'doswasmx' ? 32 : engine === 'vibedos' ? 16 : 128)
				);

				const cpuInput = document.createElement('input');
				cpuInput.type = 'number';
				cpuInput.className = 'qemu-gtk-picker-ram';
				cpuInput.min = '1';
				cpuInput.max = '8';
				cpuInput.step = '1';
				cpuInput.value = String(selected?.cpuCount ?? 2);

				const rows: HTMLElement[] = [];
				const selectPreset = (vm: VmConfig, rowEl: HTMLElement): void => {
					selected = vm;
					ramInput.value = String(vm.memoryMb);
					cpuInput.value = String(vm.cpuCount ?? 2);
					for (const r of rows) r.classList.remove('qemu-gtk-picker-selected');
					rowEl.classList.add('qemu-gtk-picker-selected');
				};

				const launchSelected = (): void => {
					if (!selected) return;
					const cloned = cloneConfigForStandalone(selected, engine);
					const parsedRam = Number.parseInt(ramInput.value, 10);
					if (Number.isFinite(parsedRam) && parsedRam >= 4) {
						cloned.memoryMb = Math.min(1024, parsedRam);
					}
					if (engine === 'vibedos') {
						const parsedCpu = Number.parseInt(cpuInput.value, 10);
						if (Number.isFinite(parsedCpu) && parsedCpu >= 1) {
							cloned.cpuCount = Math.max(1, Math.min(8, parsedCpu));
						}
					}
					void bootConfig(cloned);
				};

				for (const vm of presets) {
					const row = document.createElement('div');
					row.className = 'qemu-gtk-picker-item';
					if (vm === selected) row.classList.add('qemu-gtk-picker-selected');

					const left = document.createElement('div');
					const nameEl = document.createElement('div');
					nameEl.className = 'qemu-gtk-picker-item-name';
					nameEl.textContent = cleanVmDisplayName(vm.name);
					const descEl = document.createElement('div');
					descEl.className = 'qemu-gtk-picker-item-desc';
					descEl.textContent = vm.description || cleanVmDisplayName(vm.osLabel);
					left.append(nameEl, descEl);

					const meta = document.createElement('div');
					meta.className = 'qemu-gtk-picker-item-meta';
					meta.textContent =
						engine === 'vibedos'
							? `${vm.cpuCount ?? 2} vCPU, ${vm.memoryMb} MiB`
							: `${vm.memoryMb} MiB`;

					row.append(left, meta);
					row.addEventListener('click', () => selectPreset(vm, row));
					row.addEventListener('dblclick', () => {
						selectPreset(vm, row);
						launchSelected();
					});
					rows.push(row);
					list.append(row);
				}

				const footer = document.createElement('div');
				footer.className = 'qemu-gtk-picker-footer';

				const controls = document.createElement('div');
				controls.className = 'qemu-gtk-picker-controls';
				const ramLabel = document.createElement('label');
				ramLabel.textContent = 'RAM (MiB):';
				controls.append(ramLabel, ramInput);
				if (engine === 'vibedos') {
					const cpuLabel = document.createElement('label');
					cpuLabel.textContent = 'CPUs:';
					controls.append(cpuLabel, cpuInput);
				}

				const bootBtn = document.createElement('button');
				bootBtn.type = 'button';
				bootBtn.className = 'qemu-gtk-btn qemu-gtk-btn-primary';
				bootBtn.textContent = 'Boot';
				bootBtn.disabled = !selected;
				bootBtn.addEventListener('click', launchSelected);

				footer.append(controls, bootBtn);
				picker.append(header, list, footer);
			};

			// GTK3 Menubar matching upstream QEMU ui/gtk.c
			const menubar = createGtkMenubar(
				[
					{
						label: '_Machine',
						rows: () => [
							{
								label: '_Pause',
								kind: 'check',
								checked: paused,
								sensitive: running,
								activate: () => {
									void togglePause();
								},
							},
							{
								label: '_Reset',
								sensitive: Boolean(session),
								activate: () => resetVm(),
							},
							{
								label: 'Power _Down',
								sensitive: Boolean(session),
								activate: () => powerDownVm(),
							},
							'separator',
							{
								label: 'Mount _Networking & Browser Tools Disk (D:)',
								kind: 'check',
								checked: activeConfig?.storage.cdrom?.url === VIBEDOS_NET_TOOLS_SLOT.url,
								sensitive: Boolean(activeConfig),
								activate: () => {
									if (!activeConfig) return;
									const slot = { ...VIBEDOS_NET_TOOLS_SLOT };
									activeConfig = {
										...activeConfig,
										storage: { ...activeConfig.storage, cdrom: slot },
									};
									appendMonitor('Mounting vibeos-net-tools.img as secondary drive (D:)...');
									if (session?.attachSecondaryDisk) {
										void session
											.attachSecondaryDisk(slot)
											.then(() => {
												appendMonitor('Mounted vibeos-net-tools.img as D: (0x81). Reset VM if DOS/Windows already booted.');
												statusHint.textContent = 'Mounted D: (vibeos-net-tools.img)';
											})
											.catch((err) => {
												appendMonitor(`Failed to mount D: tools disk: ${err instanceof Error ? err.message : String(err)}`);
											});
									} else {
										appendMonitor('Attached vibeos-net-tools.img as D:. Reset VM to access D:\\.');
										statusHint.textContent = 'Attached D: (vibeos-net-tools.img)';
									}
								},
							},
							'separator',
							{
								label: '_Quit',
								activate: () => quitVm(0),
							},
						],
					},
					{
						label: '_View',
						rows: () => [
							{
								label: '_Fullscreen',
								accel: 'Ctrl+Alt+F',
								activate: () => w.toggleFullscreen?.(),
							},
							'separator',
							{
								label: 'Zoom _In',
								accel: 'Ctrl+Alt++',
								activate: () => {
									zoomToFit = false;
									zoomScale = Math.min(3, Math.round((zoomScale + 0.25) * 100) / 100);
									applyViewportScale();
								},
							},
							{
								label: 'Zoom _Out',
								accel: 'Ctrl+Alt+-',
								activate: () => {
									zoomToFit = false;
									zoomScale = Math.max(0.25, Math.round((zoomScale - 0.25) * 100) / 100);
									applyViewportScale();
								},
							},
							{
								label: 'Best _Fit',
								accel: 'Ctrl+Alt+0',
								activate: () => {
									zoomToFit = false;
									zoomScale = 1;
									applyViewportScale();
								},
							},
							{
								label: 'Zoom To _Fit',
								kind: 'check',
								checked: zoomToFit,
								activate: () => {
									zoomToFit = !zoomToFit;
									applyViewportScale();
								},
							},
							'separator',
							{
								label: '_Mouse Integration',
								kind: 'check',
								checked: mouseIntegration,
								activate: () => setMouseIntegrationMode(!mouseIntegration),
							},
							{
								label: 'Grab On _Hover',
								kind: 'check',
								checked: grabOnHover,
								activate: () => {
									grabOnHover = !grabOnHover;
								},
							},
							{
								label: '_Grab Input',
								kind: 'check',
								checked: inputGrabbed,
								accel: 'Ctrl+Alt+G',
								activate: () => setGrab(!inputGrabbed),
							},
							'separator',
							{
								label: 'Show _Menubar',
								kind: 'check',
								checked: showMenubar,
								accel: 'Ctrl+Alt+M',
								activate: () => {
									showMenubar = !showMenubar;
									menubarWrap.hidden = !showMenubar;
									applyViewportScale();
								},
							},
							{
								label: 'Show _Tabs',
								kind: 'check',
								checked: showTabs,
								activate: () => {
									showTabs = !showTabs;
									tabBar.hidden = !showTabs;
									applyViewportScale();
								},
							},
							'separator',
							{
								label: 'VGA',
								kind: 'radio',
								checked: activeTab === 'vga',
								accel: 'Ctrl+Alt+1',
								activate: () => setActiveTab('vga'),
							},
							{
								label: 'serial0',
								kind: 'radio',
								checked: activeTab === 'serial0',
								accel: 'Ctrl+Alt+2',
								activate: () => setActiveTab('serial0'),
							},
							{
								label: 'compat_monitor0',
								kind: 'radio',
								checked: activeTab === 'monitor',
								accel: 'Ctrl+Alt+3',
								activate: () => setActiveTab('monitor'),
							},
						],
					},
				],
				{ label: 'QEMU Menu' }
			);
			menubarWrap.append(menubar.element);

			// Grab On Hover + click-to-focus on VGA stage
			vgaStage.addEventListener('pointerenter', () => {
				if (grabOnHover && running && !paused && activeTab === 'vga') {
					setGrab(true);
				}
			});
			vgaStage.addEventListener('pointerdown', () => {
				if (activeTab === 'vga' && picker.hidden) {
					vgaStage.focus({ preventScroll: true });
					session?.focus();
				}
			});

			// QEMU Ctrl+Alt+* shortcuts (intercepted on capture phase when this window is focused or grabbed)
			const onKeyDown = (event: KeyboardEvent): void => {
				if (disposed) return;
				if (!event.ctrlKey || !event.altKey) return;
				const focused = w.isFocused?.() ?? root.contains(document.activeElement);
				if (!focused && !inputGrabbed) return;

				const key = event.key.toLowerCase();
				if (key === 'g') {
					event.preventDefault();
					event.stopPropagation();
					setGrab(!inputGrabbed);
				} else if (key === 'f') {
					event.preventDefault();
					event.stopPropagation();
					w.toggleFullscreen?.();
				} else if (key === 'm') {
					event.preventDefault();
					event.stopPropagation();
					showMenubar = !showMenubar;
					menubarWrap.hidden = !showMenubar;
					applyViewportScale();
				} else if (key === '+' || key === '=') {
					event.preventDefault();
					event.stopPropagation();
					zoomToFit = false;
					zoomScale = Math.min(3, Math.round((zoomScale + 0.25) * 100) / 100);
					applyViewportScale();
				} else if (key === '-') {
					event.preventDefault();
					event.stopPropagation();
					zoomToFit = false;
					zoomScale = Math.max(0.25, Math.round((zoomScale - 0.25) * 100) / 100);
					applyViewportScale();
				} else if (key === '0') {
					event.preventDefault();
					event.stopPropagation();
					zoomToFit = false;
					zoomScale = 1;
					applyViewportScale();
				} else if (key === '1') {
					event.preventDefault();
					event.stopPropagation();
					setActiveTab('vga');
				} else if (key === '2') {
					event.preventDefault();
					event.stopPropagation();
					setActiveTab('serial0');
				} else if (key === '3') {
					event.preventDefault();
					event.stopPropagation();
					setActiveTab('monitor');
				}
			};
			window.addEventListener('keydown', onKeyDown, true);

			// ResizeObserver for Zoom To Fit
			const resizeObserver = new ResizeObserver(() => {
				if (zoomToFit && activeTab === 'vga') applyViewportScale();
			});
			resizeObserver.observe(vgaPage);

			// Live IPS and FPS telemetry loop
			let rafFrames = 0;
			let rafId = 0;
			const tickFrame = (): void => {
				if (disposed) return;
				if (running && !paused && activeTab === 'vga') rafFrames++;
				rafId = requestAnimationFrame(tickFrame);
			};
			rafId = requestAnimationFrame(tickFrame);

			let lastInsns = 0;
			let lastSampleMs = performance.now();
			const perfTimer = window.setInterval(() => {
				if (disposed) return;
				const now = performance.now();
				const dtSec = Math.max(0.1, (now - lastSampleMs) / 1000);
				lastSampleMs = now;
				const fps = Math.round(rafFrames / dtSec);
				rafFrames = 0;

				if (!running || paused) {
					statusPerf.textContent = '0 FPS';
					return;
				}
				if ((engine === 'v86' || engine === 'vibedos') && session?.getInstructionCounter) {
					const curInsns = session.getInstructionCounter();
					const delta = Math.max(0, curInsns - lastInsns);
					lastInsns = curInsns;
					const ips = delta / dtSec;
					statusPerf.textContent = ips > 0 ? `${formatIps(ips)} | ${fps} FPS` : `${fps} FPS`;
				} else {
					statusPerf.textContent = `${fps} FPS`;
				}
			}, 1000);

			const unsubFocus = w.onStateChange?.(({ focused }) => {
				session?.setFocused(focused);
				if (!focused && inputGrabbed) setGrab(false);
				if (zoomToFit && activeTab === 'vga') {
					applyViewportScale();
					requestAnimationFrame(() => {
						if (!disposed && zoomToFit && activeTab === 'vga') applyViewportScale();
					});
				}
			});

			setActiveTab('vga');
			updateStatusBar();

			if (activeConfig && options.autoStart !== false) {
				void bootConfig(activeConfig);
			} else {
				renderQuickBootPicker();
			}

			return () => {
				disposed = true;
				window.removeEventListener('keydown', onKeyDown, true);
				document.removeEventListener('pointerlockchange', onPointerLockChange);
				resizeObserver.disconnect();
				cancelAnimationFrame(rafId);
				clearInterval(perfTimer);
				unsubFocus?.();
				unsubGpuInfo?.();
				unsubGpuInfo = null;
				menubar.dispose();
				const lockEl = document.pointerLockElement;
				if (lockEl && (root.contains(lockEl) || lockEl === document.body)) {
					document.exitPointerLock?.();
				}
				if (session) {
					const toDestroy = session;
					session = null;
					void toDestroy.destroy();
				}
				finishExit(0);
			};
		},
	});

	return {
		window: win,
		exitPromise,
		close: (exitCode = 0) => {
			finishExit(exitCode);
			desktopWin?.close();
		},
	};
}

export function launchStandaloneVibeDos(api: DesktopAPI, profile?: string): QemuWindowHandle {
	const requested = profile?.trim();
	if (requested) {
		const matched =
			vibeBoxStore.resolveVm(requested) ??
			vibeBoxStore.resolveVm(`vibedos-${requested}`);
		if (matched) {
			return openQemuWindow(api, {
				engine: 'vibedos',
				config: cloneConfigForStandalone(matched, 'vibedos'),
				autoStart: true,
			});
		}
	}
	const defaultVm =
		vibeBoxStore.resolveVm('vibedos-msdos') ?? getQuickBootPresets('vibedos')[0];
	return openQemuWindow(api, {
		engine: 'vibedos',
		...(defaultVm ? { config: cloneConfigForStandalone(defaultVm, 'vibedos'), autoStart: false } : {}),
	});
}
