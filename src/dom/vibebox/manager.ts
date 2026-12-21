// vibeBox Manager: 1:1 VirtualBox Manager built on vqt (QMainWindow, QToolBar, QSplitter, QStatusBar) with real VirtualBox icons.
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../types';
import { fetchCachedSnapshotBytes, prefetchSnapshot } from './vibeDosBridge';
import { VibeRustSession } from './vibeRustEngine';
import {
	VibeNativeWinSession,
	isNativeWinPreset,
	nativeWinEditionIdForVm,
	wallpaperThumbnailUrlForEdition,
	wallpaperUrlForEdition,
} from './vibeNativeWinSession';
import {
	editionSlugForVm,
	loadEditionSnapshotJson,
	renderSnapshotPreviewFromJson,
} from './winSnapshotResume';
import { createPerfOverlay, type PerfOverlay } from './perfOverlay';
import { listLiveWin32Processes } from '../win32ProcessRegistry';
import { prefetchSelectedVm } from './vmBootPrefetch';
import { createGtkMenubar } from '../gtkMenubar';
import { openFileManager } from '../fileManager';
import { registerRunningVmDisk, unregisterRunningVmDisk } from '../vmDiskMount';
import * as fs from '../fsPromises';
import type { RealProgmanDesktopEdition } from '../win32Runner';
import {
	getWindowsEraIcon,
	type KernelOsProfileId,
} from '../../nt/x86hle/kernelDesktop';
import {
	createWinlogonController,
	type WinlogonEra,
} from '../../nt/x86hle/winlogon';
import {
	QAction,
	QCheckBox,
	QComboBox,
	QFormLayout,
	QGroupBox,
	QHBoxLayout,
	QLabel,
	QLineEdit,
	QMainWindow,
	QPushButton,
	QSplitter,
	QStatusBar,
	QTabWidget,
	QToolBar,
	QVBoxLayout,
	QWidget,
	Qt,
} from '../../vqt';
import {
	DEFAULT_WISP_RELAY,
	STATIC_VIBEDOS_PREVIEWS,
	VM_GROUPS,
	defaultEnable3d,
	defaultGraphicsController,
	is3dCapableController,
	isSnapshotCompatibleWithEngine,
	isVibeDosAutoCpuEngine,
	resolveEffectiveCpuCount,
	vibeBoxStore,
	vibeDosDisplayEngineInfo,
	vibeDosEngineOf,
	vmBuiltInStateUrlForEngine,
	type PortForwardRule,
	type VirtualNetwork,
	type VmConfig,
	type VmState,
} from './model';
import { connectedVmIds } from './network';
import { powerOffVmRuntime, saveVmStateAndClose, sendVmAcpiShutdown } from './runtime';
import { runningSessions } from './session';
import { openVmSettings } from './settings';
import { openNewVmWizard, vbIconEl, vbIconHtml, vbIconUrl, vbOsIconFile, vbStateIconFile } from './wizard';
import {
	VBOX_WINDOW_ICON,
	ChildDialogTracker,
	bindDialogEscape,
	isWarningSuppressed,
	openAboutWindowDialog,
	openManagerConfirmDialog,
	resetAllWarnings,
} from './dialogs';

export interface StartVmOptions {
	cold?: boolean;
	headless?: boolean;
	fullVm?: boolean;
	restoreSnapshotBytes?: ArrayBuffer;
}

export interface WinlogonFastDesktopTarget {
	kind: 'explorer' | 'progman';
	winlogonEra: WinlogonEra;
	explorerProfile?: KernelOsProfileId;
	progmanEdition?: RealProgmanDesktopEdition;
	icon: string;
	label: string;
}

export function resolveWinlogonFastDesktopTarget(vm: VmConfig): WinlogonFastDesktopTarget | null {
	const idLower = `${vm.id} ${vm.presetKey ?? ''}`.toLowerCase();
	const textLower = `${vm.name} ${vm.osLabel}`.toLowerCase();

	if (idLower.includes('win101') || textLower.includes('windows 1.0')) {
		return {
			kind: 'progman',
			winlogonEra: 'win31',
			progmanEdition: 'win20',
			icon: getWindowsEraIcon('win31', 'progman'),
			label: 'Windows 1.01',
		};
	}
	if (idLower.includes('win203') || idLower.includes('win20') || textLower.includes('windows 2.0')) {
		return {
			kind: 'progman',
			winlogonEra: 'win31',
			progmanEdition: 'win20',
			icon: getWindowsEraIcon('win31', 'progman'),
			label: 'Windows 2.0',
		};
	}
	if (idLower.includes('win30') || textLower.includes('windows 3.0')) {
		return {
			kind: 'progman',
			winlogonEra: 'win31',
			progmanEdition: 'win30',
			icon: getWindowsEraIcon('win31', 'progman'),
			label: 'Windows 3.0',
		};
	}
	if (idLower.includes('winnt35') || textLower.includes('nt 3.5')) {
		return {
			kind: 'progman',
			winlogonEra: 'win31',
			progmanEdition: 'winnt351',
			icon: getWindowsEraIcon('win31', 'computer'),
			label: 'Windows NT 3.51',
		};
	}
	if (idLower.includes('winnt31') || textLower.includes('nt 3.1')) {
		return {
			kind: 'progman',
			winlogonEra: 'win31',
			progmanEdition: 'winnt31',
			icon: getWindowsEraIcon('win31', 'computer'),
			label: 'Windows NT 3.1',
		};
	}
	if (vm.osFamily === 'win31' || idLower.includes('win31')) {
		return {
			kind: 'progman',
			winlogonEra: 'win31',
			progmanEdition: 'win31',
			icon: getWindowsEraIcon('win31', 'progman'),
			label: 'Windows 3.1',
		};
	}
	if (vm.osFamily === 'win95' || idLower.includes('win95')) {
		return {
			kind: 'explorer',
			winlogonEra: 'win95',
			explorerProfile: 'win95',
			icon: getWindowsEraIcon('win95', 'computer'),
			label: 'Windows 95',
		};
	}
	if (idLower.includes('winme') || textLower.includes('millennium') || /\bwindows\s+me\b/.test(textLower)) {
		return {
			kind: 'explorer',
			winlogonEra: 'winme',
			explorerProfile: 'winme',
			icon: getWindowsEraIcon('winme', 'computer'),
			label: 'Windows Me',
		};
	}
	if (vm.osFamily === 'win98' || idLower.includes('win98')) {
		return {
			kind: 'explorer',
			winlogonEra: 'win98',
			explorerProfile: 'win98',
			icon: getWindowsEraIcon('win98', 'computer'),
			label: 'Windows 98',
		};
	}
	if (idLower.includes('winnt4') || textLower.includes('nt 4')) {
		return {
			kind: 'explorer',
			winlogonEra: 'winnt4',
			explorerProfile: 'winnt4',
			icon: getWindowsEraIcon('winnt4', 'computer'),
			label: 'Windows NT 4.0',
		};
	}
	if (idLower.includes('winxp') || textLower.includes('windows xp')) {
		return {
			kind: 'explorer',
			winlogonEra: 'winxp',
			explorerProfile: 'winxp',
			icon: getWindowsEraIcon('winxp', 'computer'),
			label: 'Windows XP',
		};
	}
	if (vm.osFamily === 'win2k' || idLower.includes('win2k')) {
		return {
			kind: 'explorer',
			winlogonEra: 'win2k',
			explorerProfile: 'win2k',
			icon: getWindowsEraIcon('win2k', 'computer'),
			label: 'Windows 2000',
		};
	}
	if (vm.osFamily === 'win7' || idLower.includes('tiny7') || idLower.includes('win7')) {
		return {
			kind: 'explorer',
			winlogonEra: 'win7',
			explorerProfile: 'win7',
			icon: getWindowsEraIcon('win7', 'computer'),
			label: 'Windows 7',
		};
	}
	if (vm.osFamily === 'win81' || idLower.includes('tiny81') || idLower.includes('win81')) {
		return {
			kind: 'explorer',
			winlogonEra: 'win81',
			explorerProfile: 'win81',
			icon: getWindowsEraIcon('win81', 'computer'),
			label: 'Windows 8.1',
		};
	}
	if (vm.osFamily === 'win10' || idLower.includes('tiny10') || idLower.includes('win10')) {
		return {
			kind: 'explorer',
			winlogonEra: 'win10',
			explorerProfile: 'win10',
			icon: getWindowsEraIcon('win10', 'computer'),
			label: 'Windows 10',
		};
	}
	if (vm.osFamily === 'win11' || idLower.includes('tiny11') || idLower.includes('win11')) {
		return {
			kind: 'explorer',
			winlogonEra: 'win11',
			explorerProfile: 'win11',
			icon: getWindowsEraIcon('win11', 'computer'),
			label: 'Windows 11',
		};
	}
	return null;
}

function vmHasReadySnapshot(vm: VmConfig): boolean {
	const engine = vibeDosEngineOf(vm);
	if (vmBuiltInStateUrlForEngine(vm, engine)) return true;
	const snaps = vibeBoxStore.getSnapshots(vm.id);
	return snaps.some(
		(s) => Boolean(s.stateBytes || s.stateUrl) && isSnapshotCompatibleWithEngine(s, engine)
	);
}

export interface VibeBoxManagerOptions {
	selectVmId?: string;
	autoStartVmId?: string;
	startVm: (api: DesktopAPI, vmId: string, opts?: StartVmOptions) => void;
	showVm: (vmId: string) => boolean;
}

type GlobalTool = 'welcome' | 'media' | 'network' | 'activity';
type VmSubMode = 'details' | 'snapshots' | 'activity';

function stateLabel(state: VmState): string {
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

function cleanVmDisplayName(name: string): string {
	return (
		name
			.replace(/\s*\((?:vibeDOS|v86|Tiny[^)]*|x86|x64|32-bit|64-bit|SMP)\)\s*/gi, ' ')
			.replace(/\s+\b(?:Professional|Workstation|Home Edition|Enterprise)\b\s*$/i, '')
			.replace(/\s{2,}/g, ' ')
			.trim() || name
	);
}

function formatBytes(bytes?: number): string {
	if (!bytes || bytes <= 0) return '0 B';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUptime(ms: number): string {
	const totalSec = Math.max(0, Math.floor(ms / 1000));
	const hrs = Math.floor(totalSec / 3600);
	const mins = Math.floor((totalSec % 3600) / 60);
	const secs = totalSec % 60;
	const pad = (n: number): string => String(n).padStart(2, '0');
	return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}

function attachmentLabel(att: string): string {
	switch (att) {
		case 'wisp-nat':
			return 'Wisp NAT';
		case 'wisp-nat-network':
			return 'Wisp NAT Network (LAN)';
		case 'internal':
			return 'Internal Network (LAN)';
		default:
			return 'Not attached';
	}
}

function getPreviewDpr(): number {
	if (typeof window === 'undefined' || !Number.isFinite(window.devicePixelRatio)) {
		return 1;
	}
	return Math.min(Math.max(window.devicePixelRatio, 1), 3);
}

// Iterative 2x mip downscaling preserves 1px strokes of 8pt/9pt guest UI fonts
// when a 640x480 or 1024x768 framebuffer shrinks into a manager preview box.
function drawImageMipDownscaled(
	targetCtx: CanvasRenderingContext2D,
	source: CanvasImageSource,
	srcW: number,
	srcH: number,
	destX: number,
	destY: number,
	destW: number,
	destH: number
): void {
	targetCtx.imageSmoothingEnabled = true;
	targetCtx.imageSmoothingQuality = 'high';

	if (srcW <= destW * 2 && srcH <= destH * 2) {
		targetCtx.drawImage(source, 0, 0, srcW, srcH, destX, destY, destW, destH);
		return;
	}

	let curSrc: CanvasImageSource = source;
	let curW = srcW;
	let curH = srcH;

	while (curW > destW * 2 || curH > destH * 2) {
		const nextW = curW > destW * 2 ? Math.max(destW, Math.ceil(curW / 2)) : curW;
		const nextH = curH > destH * 2 ? Math.max(destH, Math.ceil(curH / 2)) : curH;
		const stepCanvas = document.createElement('canvas');
		stepCanvas.width = nextW;
		stepCanvas.height = nextH;
		const stepCtx = stepCanvas.getContext('2d');
		if (!stepCtx) break;
		stepCtx.imageSmoothingEnabled = true;
		stepCtx.imageSmoothingQuality = 'high';
		stepCtx.drawImage(curSrc, 0, 0, curW, curH, 0, 0, nextW, nextH);
		curSrc = stepCanvas;
		curW = nextW;
		curH = nextH;
	}

	targetCtx.drawImage(curSrc, 0, 0, curW, curH, destX, destY, destW, destH);
}

function renderCrispContainPreview(
	canvas: HTMLCanvasElement,
	img: HTMLImageElement,
	cssBoxW: number,
	cssBoxH: number,
	fillBg?: string
): void {
	const nw = img.naturalWidth;
	const nh = img.naturalHeight;
	if (nw <= 0 || nh <= 0) return;

	const availW = Math.max(1, Math.floor(cssBoxW));
	const availH = Math.max(1, Math.floor(cssBoxH));
	const dpr = getPreviewDpr();

	if (fillBg) {
		const backingW = Math.max(1, Math.round(availW * dpr));
		const backingH = Math.max(1, Math.round(availH * dpr));
		if (canvas.width !== backingW) canvas.width = backingW;
		if (canvas.height !== backingH) canvas.height = backingH;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.fillStyle = fillBg;
		ctx.fillRect(0, 0, backingW, backingH);
		const scale = Math.min(backingW / nw, backingH / nh);
		const drawW = Math.max(1, Math.round(nw * scale));
		const drawH = Math.max(1, Math.round(nh * scale));
		const offsetX = Math.floor((backingW - drawW) / 2);
		const offsetY = Math.floor((backingH - drawH) / 2);
		drawImageMipDownscaled(ctx, img, nw, nh, offsetX, offsetY, drawW, drawH);
		return;
	}

	const scale = Math.min(availW / nw, availH / nh);
	const cssW = Math.max(1, Math.round(nw * scale));
	const cssH = Math.max(1, Math.round(nh * scale));
	const backingW = Math.max(1, Math.round(cssW * dpr));
	const backingH = Math.max(1, Math.round(cssH * dpr));
	if (canvas.width !== backingW) canvas.width = backingW;
	if (canvas.height !== backingH) canvas.height = backingH;
	canvas.style.width = `${cssW}px`;
	canvas.style.height = `${cssH}px`;
	const ctx = canvas.getContext('2d');
	if (!ctx) return;
	ctx.clearRect(0, 0, backingW, backingH);
	drawImageMipDownscaled(ctx, img, nw, nh, 0, 0, backingW, backingH);
}

const PREF_WISP_RELAY_KEY = 'vibebox.defaultWispRelay';
const PREF_HOST_KEY = 'vibebox.defaultHostKey';

function loadSavedWispRelay(): string {
	try {
		const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREF_WISP_RELAY_KEY) : null;
		const trimmed = raw?.trim();
		if (trimmed && /^wss?:\/\//i.test(trimmed)) return trimmed;
	} catch {
		// ignore storage errors
	}
	return DEFAULT_WISP_RELAY;
}

function loadSavedHostKey(): 'ControlRight' | 'AltRight' {
	try {
		const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREF_HOST_KEY) : null;
		if (raw === 'AltRight' || raw === 'ControlRight') return raw;
	} catch {
		// ignore storage errors
	}
	return 'ControlRight';
}

function openPreferencesDialog(
	api: DesktopAPI,
	parentWindow: DesktopWindow,
	tracker?: ChildDialogTracker
): void {
	const win = api.openWindow({
		title: 'vibeBox - Preferences',
		icon: VBOX_WINDOW_ICON,
		width: 460,
		height: 310,
		resizable: false,
		position: 'center',
		render: (w) => {
			tracker?.add(w);
			const root = new QWidget();
			root.element.classList.add('vibebox-settings');
			const layout = new QVBoxLayout();
			layout.setSpacing(10);
			layout.setContentsMargins(12, 12, 12, 12);
			root.setLayout(layout);

			const group = new QGroupBox('General Settings');
			const form = new QFormLayout();
			group.setLayout(form);

			const relayInput = new QLineEdit(loadSavedWispRelay());
			relayInput.setPlaceholderText(DEFAULT_WISP_RELAY);
			form.addRow('Default Wisp Relay:', relayInput);

			const hostKeyCombo = new QComboBox();
			hostKeyCombo.addItem('Right Ctrl', 'ControlRight');
			hostKeyCombo.addItem('Right Alt', 'AltRight');
			hostKeyCombo.setCurrentData(loadSavedHostKey());
			form.addRow('Default Host Key:', hostKeyCombo);

			form.addRow('Registered VMs:', new QLabel(String(vibeBoxStore.getVms().length)));
			form.addRow('Virtual Networks:', new QLabel(String(vibeBoxStore.getNetworks().length)));
			form.addRow('Session Uploads:', new QLabel(String(vibeBoxStore.uploadedFiles.size)));

			const errorLabel = new QLabel('');
			errorLabel.element.style.color = '#c62828';
			errorLabel.element.style.fontSize = '11px';

			layout.addWidget(group);
			layout.addWidget(errorLabel);
			layout.addStretch();

			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const resetBtn = new QPushButton('Reset Defaults');
			resetBtn.clicked.connect(() => {
				relayInput.setText(DEFAULT_WISP_RELAY);
				hostKeyCombo.setCurrentData('ControlRight');
				errorLabel.setText('');
			});
			const cancelBtn = new QPushButton('Cancel');
			cancelBtn.clicked.connect(() => w.close());
			const saveBtn = new QPushButton('OK');
			saveBtn.setDefault(true);
			saveBtn.clicked.connect(() => {
				const rawRelay = relayInput.text().trim();
				const nextRelay = rawRelay || DEFAULT_WISP_RELAY;
				if (!/^wss?:\/\//i.test(nextRelay)) {
					errorLabel.setText('Wisp relay URL must start with ws:// or wss://');
					return;
				}
				const nextHostKey = hostKeyCombo.currentData() === 'AltRight' ? 'AltRight' : 'ControlRight';
				try {
					if (typeof localStorage !== 'undefined') {
						localStorage.setItem(PREF_WISP_RELAY_KEY, nextRelay);
						localStorage.setItem(PREF_HOST_KEY, nextHostKey);
					}
				} catch {
					// ignore storage quota errors
				}
				w.close();
			});
			footer.append(resetBtn.element, cancelBtn.element, saveBtn.element);
			layout.addElement(footer);

			w.content.replaceChildren(root.element);
			queueMicrotask(() => {
				if (saveBtn.element.isConnected) saveBtn.element.focus({ preventScroll: true });
			});
			const unbindEscape = bindDialogEscape(w);
			return () => {
				unbindEscape();
				tracker?.remove(w);
			};
		},
	});
	win.setTransientFor(parentWindow);
	win.setModal(true);
}

function openShowLogDialog(
	api: DesktopAPI,
	parentWindow: DesktopWindow,
	vm: VmConfig,
	tracker?: ChildDialogTracker
): void {
	const displayName = cleanVmDisplayName(vm.name);
	const displayOs = cleanVmDisplayName(vm.osLabel);
	const buildLogText = (): string => {
		const latestVm = vibeBoxStore.getVm(vm.id) ?? vm;
		const session = runningSessions.get(vm.id);
		const state = vibeBoxStore.getState(vm.id);
		const snapCount = vibeBoxStore.getSnapshots(vm.id).length;
		const logGfxController = latestVm.graphicsController ?? defaultGraphicsController(latestVm);
		const logEnable3d =
			is3dCapableController(logGfxController) &&
			(typeof latestVm.enable3d === 'boolean' ? latestVm.enable3d : defaultEnable3d(latestVm));
		const nowIso = new Date().toISOString();
		const transfers = latestVm as VmConfig & { sharedClipboard?: string; dragAndDrop?: string };
		const lines: string[] = [
			`[${nowIso}] vibeBox VM Log: ${displayName} (${displayOs}) [id=${latestVm.id}]`,
			`[${nowIso}] State: ${stateLabel(state)} | Engine: ${vibeDosDisplayEngineInfo(latestVm).label} | Snapshots: ${snapCount}`,
			`[${nowIso}] Base Memory: ${latestVm.memoryMb} MB | Video Memory: ${latestVm.vgaMemoryMb} MB | CPUs: ${latestVm.cpuCount ?? 1} | Graphics: ${logGfxController} | 3D: ${logEnable3d ? 'Enabled' : 'Disabled'}`,
			`[${nowIso}] Boot Order: ${latestVm.bootOrder.join(', ')} | ACPI: ${latestVm.acpi ? 'On' : 'Off'} | Host Key: ${latestVm.hostKey}`,
			`[${nowIso}] Shared Clipboard: ${transfers.sharedClipboard ?? 'host-to-guest'} | Drag'n'Drop: ${transfers.dragAndDrop ?? 'disabled'}`,
			`[${nowIso}] Storage HDA: ${latestVm.storage.hda?.label ?? '[Empty]'}`,
			`[${nowIso}] Storage CDROM: ${latestVm.storage.cdrom?.label ?? '[Empty]'}`,
			`[${nowIso}] Storage FDA: ${latestVm.storage.fda?.label ?? '[Empty]'}`,
		];
		for (const adapter of latestVm.adapters) {
			if (!adapter.enabled) continue;
			lines.push(
				`[${nowIso}] NIC ${adapter.index + 1}: ${adapter.type} (${attachmentLabel(adapter.attachment)}) MAC=${adapter.mac} Link=${adapter.cableConnected ? 'Up' : 'Down'} Relay=${adapter.relayUrl || loadSavedWispRelay()}`
			);
		}
		if (session) {
			const stats = session.getStats();
			const native = session.getNativeDisplaySize();
			lines.push(
				`[${nowIso}] Session status: ${stats.paused ? 'Paused' : stats.running ? 'Running' : 'Stopped'} | Uptime: ${formatUptime(stats.uptimeMs)} | Display: ${native.width}x${native.height}`,
				`[${nowIso}] Disk I/O: ${stats.diskReads} reads, ${stats.diskWrites} writes | Audio muted: ${session.isAudioMuted() ? 'Yes' : 'No'} | NIC link: ${session.isCableConnected() ? 'Up' : 'Down'}`,
				`[${nowIso}] Network TX: ${stats.net.txPackets} pkts (${formatBytes(stats.net.txBytes)})`,
				`[${nowIso}] Network RX: ${stats.net.rxPackets} pkts (${formatBytes(stats.net.rxBytes)})`
			);
			const instr = session.getInstructionCounter?.();
			if (typeof instr === 'number' && instr > 0) {
				lines.push(`[${nowIso}] Executed instructions: ${instr.toLocaleString()}`);
			}
			if (session instanceof VibeRustSession) {
				const rs = session.getRenderStats();
				lines.push(
					`[${nowIso}] Renderer: ${session.getActiveEngine()} | Host FPS: ${rs.hostFps.toFixed(1)} | Paint: ${rs.paintMs.toFixed(2)} ms | Tiles/frame: ${rs.tilesPerFrame}`
				);
			}
		} else {
			const suspended = vibeBoxStore.getSuspendedState(vm.id);
			lines.push(
				`[${nowIso}] Machine is not currently running.${suspended ? ` Saved state size: ${formatBytes(suspended.stateBytes.byteLength)}.` : ''}`
			);
		}
		return lines.join('\n');
	};
	const win = api.openWindow({
		title: `${displayName} - Log Viewer`,
		icon: VBOX_WINDOW_ICON,
		width: 600,
		height: 400,
		resizable: true,
		position: 'center',
		render: (w) => {
			tracker?.add(w);
			const root = new QWidget();
			root.element.classList.add('vibebox-settings');
			const layout = new QVBoxLayout();
			layout.setSpacing(8);
			layout.setContentsMargins(10, 10, 10, 10);
			root.setLayout(layout);

			const pre = document.createElement('pre');
			pre.className = 'vibebox-mono';
			pre.style.flex = '1 1 auto';
			pre.style.margin = '0';
			pre.style.padding = '8px 10px';
			pre.style.overflow = 'auto';
			pre.style.background = 'var(--gtk-base, #ffffff)';
			pre.style.border = '1px solid var(--gtk-borders, #b8b8b8)';
			pre.style.borderRadius = '3px';
			const refreshLog = (): void => {
				pre.textContent = buildLogText();
				pre.scrollTop = pre.scrollHeight;
			};
			refreshLog();

			layout.addElement(pre, 1);

			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const refreshBtn = new QPushButton('Refresh');
			refreshBtn.clicked.connect(refreshLog);
			const saveBtn = new QPushButton('Save .log');
			saveBtn.clicked.connect(() => {
				const safeFile = displayName.replace(/[/\\:*?"<>|]/g, '_').trim() || vm.id;
				const blob = new Blob([pre.textContent ?? ''], { type: 'text/plain;charset=utf-8' });
				const url = URL.createObjectURL(blob);
				const a = document.createElement('a');
				a.href = url;
				a.download = `${safeFile}.log`;
				a.click();
				window.setTimeout(() => URL.revokeObjectURL(url), 1000);
			});
			const closeBtn = new QPushButton('Close');
			closeBtn.setDefault(true);
			closeBtn.clicked.connect(() => w.close());
			footer.append(refreshBtn.element, saveBtn.element, closeBtn.element);
			layout.addElement(footer);

			w.content.replaceChildren(root.element);
			queueMicrotask(() => {
				if (closeBtn.element.isConnected) closeBtn.element.focus({ preventScroll: true });
			});
			const unbindEscape = bindDialogEscape(w);
			return () => {
				unbindEscape();
				tracker?.remove(w);
			};
		},
	});
	win.setTransientFor(parentWindow);
	win.setModal(true);
}

function openHelpContentsDialog(
	api: DesktopAPI,
	parentWindow: DesktopWindow,
	tracker?: ChildDialogTracker
): void {
	const win = api.openWindow({
		title: 'vibeBox Help Contents',
		icon: VBOX_WINDOW_ICON,
		width: 440,
		height: 270,
		resizable: false,
		position: 'center',
		render: (w) => {
			tracker?.add(w);
			const root = new QWidget();
			root.element.classList.add('vibebox-settings');
			const layout = new QVBoxLayout();
			layout.setSpacing(10);
			layout.setContentsMargins(14, 14, 14, 10);
			root.setLayout(layout);

			const title = new QLabel('vibeBox Quick Reference');
			title.element.style.fontWeight = '700';
			title.element.style.fontSize = '14px';

			const body = new QLabel(
				'Double-click any virtual machine in the list to boot it in a dedicated window. ' +
					'Click any section header in the Details pane to jump directly to that Settings category. ' +
					'Use the Host Key (Right Alt or Right Ctrl) inside a running VM to release pointer capture, ' +
					'or press F12 at boot to open the interactive boot device menu.'
			);
			body.setWordWrap(true);

			layout.addWidget(title);
			layout.addWidget(body);
			layout.addStretch();

			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const okBtn = new QPushButton('Close');
			okBtn.setDefault(true);
			okBtn.clicked.connect(() => w.close());
			footer.appendChild(okBtn.element);
			layout.addElement(footer);

			w.content.replaceChildren(root.element);
			queueMicrotask(() => {
				if (okBtn.element.isConnected) okBtn.element.focus({ preventScroll: true });
			});
			const unbindEscape = bindDialogEscape(w);
			return () => {
				unbindEscape();
				tracker?.remove(w);
			};
		},
	});
	win.setTransientFor(parentWindow);
	win.setModal(true);
}

export function openVibeBoxManager(api: DesktopAPI, options?: VibeBoxManagerOptions): DesktopWindow {
	let showStatusMessage = (_msg: string): void => {};

	const startFastDesktop = (vm: VmConfig): boolean => {
		const target = resolveWinlogonFastDesktopTarget(vm);
		if (!target) return false;
		const displayName = cleanVmDisplayName(vm.name);
		const wlx = createWinlogonController({ era: target.winlogonEra });
		const init = wlx.fastAutoLogon();
		if (!(target.kind === 'progman' && target.progmanEdition) && !target.explorerProfile) {
			return false;
		}
		vibeBoxStore.setState(vm.id, 'running');
		registerRunningVmDisk(vm);
		let mountCleanedUp = false;
		let observer: MutationObserver | null = null;
		const cleanupFastDesktopMount = (): void => {
			if (mountCleanedUp) return;
			mountCleanedUp = true;
			observer?.disconnect();
			unregisterRunningVmDisk(vm.id);
			if (vibeBoxStore.getState(vm.id) === 'running') {
				vibeBoxStore.setState(vm.id, 'powered-off');
			}
		};
		void import('../win32Runner')
			.then(({ openRealExplorerDesktop, openRealProgmanDesktop }) => {
				const desktopWin: DesktopWindow =
					target.kind === 'progman' && target.progmanEdition
						? openRealProgmanDesktop(api, target.progmanEdition, target.icon)
						: openRealExplorerDesktop(api, target.explorerProfile!, target.icon);
				const parent = desktopWin.element.parentElement;
				if (parent && typeof MutationObserver === 'function') {
					observer = new MutationObserver(() => {
						if (!desktopWin.element.isConnected) {
							cleanupFastDesktopMount();
						}
					});
					observer.observe(parent, { childList: true });
				}
				const origClose = desktopWin.close.bind(desktopWin);
				desktopWin.close = () => {
					try {
						origClose();
					} finally {
						cleanupFastDesktopMount();
					}
				};
				const durationLabel = init.bootDurationMs < 1 ? `${init.bootDurationMs.toFixed(2)}ms` : `${init.bootDurationMs.toFixed(1)}ms`;
				showStatusMessage(
					`Booted "${displayName}" via Winlogon HLE desktop (WinSta0\\${init.activeDesktopName}) in ${durationLabel}.`
				);
			})
			.catch((err) => {
				cleanupFastDesktopMount();
				showStatusMessage(`Failed to boot "${displayName}": ${err instanceof Error ? err.message : String(err)}`);
			});
		return true;
	};

	const startVm = (vmId: string, opts?: StartVmOptions): void => {
		if (options?.showVm(vmId)) return;
		const vm = vibeBoxStore.getVm(vmId);
		if (
			vm &&
			!isNativeWinPreset(vm) &&
			!opts?.cold &&
			!opts?.headless &&
			!opts?.fullVm &&
			!opts?.restoreSnapshotBytes &&
			!vmHasReadySnapshot(vm) &&
			resolveWinlogonFastDesktopTarget(vm)
		) {
			if (startFastDesktop(vm)) return;
		}
		options?.startVm(api, vmId, opts);
	};

	const win = api.openWindow({
		appId: 'emulator',
		title: 'vibeBox Manager',
		icon: VBOX_WINDOW_ICON,
		width: 760,
		height: 500,
		minWidth: 540,
		minHeight: 360,
		position: 'center',
		resizable: true,
		render: (w) => {
			let activeTool: GlobalTool | null = options?.selectVmId ? null : 'welcome';
			let selectedVmId: string | null = options?.selectVmId ?? null;
			let vmSubMode: VmSubMode = 'details';
			let searchQuery = '';
			const collapsedGroups = new Set<string>();
			const collapsedCards = new Set<string>();
			let selectedSnapId: string | null = null;
			let netTabKind: 'wisp-nat-network' | 'internal' = 'wisp-nat-network';
			let selectedNetId: string | null = null;
			let netDraft: VirtualNetwork | null = null;
			let activeContextMenu: HTMLElement | null = null;
			let previewResizeObserver: ResizeObserver | null = null;
			let activityPerfOverlay: PerfOverlay | null = null;
			let activityStatsTimer: number | null = null;
			const childDialogs = new ChildDialogTracker();

			const dismissContextMenu = (): void => {
				if (activeContextMenu) {
					activeContextMenu.remove();
					activeContextMenu = null;
				}
			};

			const onDocPointerDown = (ev: PointerEvent): void => {
				if (activeContextMenu && !activeContextMenu.contains(ev.target as Node)) {
					dismissContextMenu();
				}
			};
			const onDocKeyDown = (ev: KeyboardEvent): void => {
				if (ev.key === 'Escape') dismissContextMenu();
			};
			const onManagerKeyDown = (event: KeyboardEvent): void => {
				if (
					event.ctrlKey &&
					!event.altKey &&
					!event.shiftKey &&
					!event.metaKey &&
					event.key.toLowerCase() === 'q' &&
					(w.element.classList.contains('vo-active') || w.element.contains(document.activeElement)) &&
					!childDialogs.hasOpen()
				) {
					event.preventDefault();
					event.stopPropagation();
					w.close();
				}
			};
			document.addEventListener('pointerdown', onDocPointerDown);
			document.addEventListener('keydown', onDocKeyDown);
			window.addEventListener('keydown', onManagerKeyDown, true);

			const mainWin = new QMainWindow();
			mainWin.element.classList.add('vibebox-manager');
			const toolbar = new QToolBar();
			toolbar.setToolButtonStyle(Qt.ToolButtonTextUnderIcon);
			const statusBar = new QStatusBar();
			showStatusMessage = (msg: string): void => {
				statusBar.showMessage(msg);
			};

			const splitter = new QSplitter(Qt.Horizontal);
			const leftPane = document.createElement('div');
			leftPane.className = 'vibebox-left-pane';
			const rightPane = document.createElement('div');
			rightPane.className = 'vibebox-right-pane';
			splitter.addWidget(leftPane, 260);
			splitter.addWidget(rightPane);

			const selectedVm = (): VmConfig | undefined =>
				selectedVmId ? vibeBoxStore.getVm(selectedVmId) : undefined;

			let snapshotPrefetchTimer: number | null = null;
			// selecting or hovering a VM starts its saved state, extent map and the first
			// part of its recorded disk working set, so a start a moment later finds them cached
			const scheduleSnapshotPrefetch = (vm: VmConfig | undefined, delayMs = 200): void => {
				if (snapshotPrefetchTimer !== null) {
					window.clearTimeout(snapshotPrefetchTimer);
					snapshotPrefetchTimer = null;
				}
				if (!vm || vm.engine !== 'vibedos') return;
				const resume = Boolean(
					vmBuiltInStateUrlForEngine(vm) && !vm.bootMenu && !vibeBoxStore.isSavedStateDiscarded(vm.id)
				);
				snapshotPrefetchTimer = window.setTimeout(() => {
					snapshotPrefetchTimer = null;
					prefetchSelectedVm(vm, resume, prefetchSnapshot);
				}, delayMs);
			};

			// Hidden file input for Import Appliance / Add VM (.json)
			const importInput = document.createElement('input');
			importInput.type = 'file';
			importInput.accept = '.json,.vibebox.json';
			importInput.style.display = 'none';
			importInput.addEventListener('change', () => {
				const file = importInput.files?.[0];
				importInput.value = '';
				if (!file) return;
				void (async () => {
					try {
						const text = await file.text();
						const parsed = JSON.parse(text) as Partial<VmConfig>;
						if (!parsed || typeof parsed.name !== 'string') {
							statusBar.showMessage('Invalid appliance file.');
							return;
						}
						const existingIds = new Set(vibeBoxStore.getVms().map((v) => v.id));
						let id = parsed.id || `imported-${Date.now().toString(36)}`;
						while (existingIds.has(id)) id = `${id}-imp`;
						const vm: VmConfig = {
							...(parsed as VmConfig),
							id,
							name: parsed.name,
						};
						vibeBoxStore.upsertVm(vm);
						selectedVmId = vm.id;
						activeTool = null;
						vmSubMode = 'details';
						statusBar.showMessage(`Imported virtual machine "${vm.name}".`);
						renderAll();
					} catch (error) {
						statusBar.showMessage(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
					}
				})();
			});
			mainWin.element.appendChild(importInput);

			const exportSelectedVm = (): void => {
				const vm = selectedVm();
				if (!vm) {
					statusBar.showMessage('Select a virtual machine to export.');
					return;
				}
				const blob = new Blob([JSON.stringify(vm, null, 2)], { type: 'application/json' });
				const url = URL.createObjectURL(blob);
				const a = document.createElement('a');
				a.href = url;
				a.download = `${vm.id}.vibebox.json`;
				a.click();
				URL.revokeObjectURL(url);
				statusBar.showMessage(`Exported "${vm.name}" appliance configuration.`);
			};

			const openWizard = (): void => {
				openNewVmWizard(api, w, (newId) => {
					selectedVmId = newId;
					activeTool = null;
					vmSubMode = 'details';
					renderAll();
				});
			};

			const createNewNetwork = (kind: 'wisp-nat-network' | 'internal'): void => {
				const existing = vibeBoxStore.getNetworks();
				const baseName = kind === 'wisp-nat-network' ? 'WispNet' : 'intnet';
				let idx = 1;
				let name = `${baseName}${idx}`;
				while (existing.some((n) => n.name === name)) {
					idx++;
					name = `${baseName}${idx}`;
				}
				const subnetThird = (86 + existing.length) % 250;
				const net: VirtualNetwork = {
					id: `net-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
					kind,
					name,
					enabled: true,
					cidr: kind === 'wisp-nat-network' ? `192.168.${subnetThird}.0/24` : `10.10.${subnetThird}.0/24`,
					gateway: kind === 'wisp-nat-network' ? `192.168.${subnetThird}.1` : `10.10.${subnetThird}.1`,
					dhcp: true,
					relayUrl: kind === 'wisp-nat-network' ? DEFAULT_WISP_RELAY : '',
					portForwarding: [],
				};
				vibeBoxStore.upsertNetwork(net);
				selectedNetId = net.id;
				netDraft = null;
				renderAll();
			};

			const removeSelectedNetwork = (): void => {
				if (!selectedNetId) return;
				vibeBoxStore.removeNetwork(selectedNetId);
				selectedNetId = null;
				netDraft = null;
				renderAll();
			};

			const performRemoveVm = (vmId: string, deleteFiles: boolean): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm) return;
				if (deleteFiles) {
					const snaps = vibeBoxStore.getSnapshots(vmId);
					for (const snap of [...snaps]) {
						vibeBoxStore.removeSnapshot(vmId, snap.id);
					}
					const otherUploadIds = new Set<string>();
					for (const other of vibeBoxStore.getVms()) {
						if (other.id === vmId) continue;
						for (const slot of [other.storage.hda, other.storage.cdrom, other.storage.fda]) {
							if (slot?.uploadId) otherUploadIds.add(slot.uploadId);
						}
					}
					for (const slot of [vm.storage.hda, vm.storage.cdrom, vm.storage.fda]) {
						if (slot?.uploadId && !otherUploadIds.has(slot.uploadId)) {
							vibeBoxStore.uploadedFiles.delete(slot.uploadId);
						}
					}
				}
				vibeBoxStore.removeVm(vmId);
				if (selectedVmId === vmId) {
					selectedVmId = null;
					activeTool = 'welcome';
				}
				statusBar.showMessage(
					deleteFiles ? `Removed "${vm.name}" and deleted associated files.` : `Removed "${vm.name}".`
				);
				renderAll();
			};

			const handleRemoveVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm) return;
				if (runningSessions.has(vmId)) {
					statusBar.showMessage(`Power off "${vm.name}" before removing it.`);
					return;
				}
				if (isWarningSuppressed('confirmRemoveVm')) {
					performRemoveVm(vmId, false);
					return;
				}
				openManagerConfirmDialog(api, w, {
					title: 'vibeBox - Question',
					iconFile: 'vm_delete_32px.png',
					message: `You are about to remove the virtual machine "${vm.name}" from the machine list.`,
					detail: 'Would you like to delete the files containing the virtual machine from your storage as well?',
					warningKey: 'confirmRemoveVm',
					width: 430,
					height: 185,
					tracker: childDialogs,
					buttons: [
						{ id: 'delete', label: 'Delete all files', suppressesWarning: true },
						{ id: 'remove', label: 'Remove Only', isDefault: true, suppressesWarning: true },
						{ id: 'cancel', label: 'Cancel' },
					],
					onResult: (choice) => {
						if (choice === 'delete') performRemoveVm(vmId, true);
						else if (choice === 'remove') performRemoveVm(vmId, false);
					},
				});
			};

			const handleResetVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				const session = runningSessions.get(vmId);
				if (!vm || !session) return;
				if (isWarningSuppressed('confirmReset')) {
					session.reset();
					statusBar.showMessage(`Reset "${vm.name}".`);
					return;
				}
				openManagerConfirmDialog(api, w, {
					title: 'vibeBox - Question',
					iconFile: 'VirtualBox_32px.png',
					message: `Are you sure you want to reset the machine "${vm.name}"?`,
					detail: 'This will cause any unsaved data in the guest operating system to be lost.',
					warningKey: 'confirmReset',
					width: 430,
					height: 185,
					tracker: childDialogs,
					buttons: [
						{ id: 'reset', label: 'Reset', isDefault: true, suppressesWarning: true },
						{ id: 'cancel', label: 'Cancel' },
					],
					onResult: (choice) => {
						if (choice === 'reset') {
							runningSessions.get(vmId)?.reset();
							statusBar.showMessage(`Reset "${vm.name}".`);
						}
					},
				});
			};

			const handleCloneVm = (vmId: string): void => {
				const cloned = vibeBoxStore.cloneVm(vmId);
				if (!cloned) return;
				selectedVmId = cloned.id;
				activeTool = null;
				vmSubMode = 'details';
				statusBar.showMessage(`Cloned virtual machine as "${cloned.name}".`);
				renderAll();
			};

			const handlePauseResumeVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				const session = runningSessions.get(vmId);
				if (!vm || !session) return;
				if (session.isPaused() || vibeBoxStore.getState(vmId) === 'paused') {
					session.resume();
					statusBar.showMessage(`Resumed "${vm.name}".`);
					renderAll();
				} else {
					void session
						.pause()
						.then(() => {
							statusBar.showMessage(`Paused "${vm.name}".`);
							renderAll();
						})
						.catch((error) => {
							statusBar.showMessage(`Pause failed: ${error instanceof Error ? error.message : String(error)}`);
						});
				}
			};

			const handleSaveStateVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm || !runningSessions.has(vmId)) return;
				statusBar.showMessage(`Saving state of "${vm.name}"...`);
				void saveVmStateAndClose(vmId)
					.then((ok) => {
						statusBar.showMessage(
							ok ? `Saved state of "${vm.name}".` : `Failed to save state of "${vm.name}".`
						);
						renderAll();
					})
					.catch((error) => {
						statusBar.showMessage(`Save state failed: ${error instanceof Error ? error.message : String(error)}`);
					});
			};

			const handleAcpiShutdownVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm || !runningSessions.has(vmId)) return;
				sendVmAcpiShutdown(vmId, false);
				statusBar.showMessage(`Sent ACPI shutdown signal to "${vm.name}".`);
			};

			const handlePowerOffVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm || !runningSessions.has(vmId)) return;
				powerOffVmRuntime(vmId);
				statusBar.showMessage(`Powered off "${vm.name}".`);
				renderAll();
			};

			const handleDiscardVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm) return;
				if (runningSessions.has(vmId)) return;
				if (vibeBoxStore.getState(vmId) !== 'saved') return;
				if (isWarningSuppressed('confirmDiscard')) {
					vibeBoxStore.discardSavedState(vmId);
					statusBar.showMessage(`Discarded saved state of "${vm.name}".`);
					return;
				}
				openManagerConfirmDialog(api, w, {
					title: 'vibeBox - Question',
					iconFile: 'vm_discard_32px.png',
					message: `Are you sure you want to discard the saved state of the virtual machine '${vm.name}'?`,
					detail:
						'This operation is equivalent to resetting or powering off the machine without doing a proper shutdown of the guest OS.',
					warningKey: 'confirmDiscard',
					width: 450,
					height: 195,
					tracker: childDialogs,
					buttons: [
						{ id: 'discard', label: 'Discard', isDefault: true, suppressesWarning: true },
						{ id: 'cancel', label: 'Cancel' },
					],
					onResult: (choice) => {
						if (choice === 'discard') {
							vibeBoxStore.discardSavedState(vmId);
							statusBar.showMessage(`Discarded saved state of "${vm.name}".`);
						}
					},
				});
			};

			const handleGroupVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm) return;
				const dialog = api.openWindow({
					title: `Move "${vm.name}" to Group`,
					icon: VBOX_WINDOW_ICON,
					width: 360,
					height: 175,
					resizable: false,
					position: 'center',
					render: (dw) => {
						childDialogs.add(dw);
						const root = new QWidget();
						root.element.classList.add('vibebox-settings');
						const layout = new QVBoxLayout();
						layout.setSpacing(10);
						layout.setContentsMargins(12, 12, 12, 10);
						root.setLayout(layout);

						const form = new QFormLayout();
						const sel = document.createElement('select');
						sel.className = 'vibebox-pf-input';
						sel.style.width = '100%';
						const groups = [...VM_GROUPS];
						for (const g of groups) {
							const opt = document.createElement('option');
							opt.value = g;
							opt.textContent = g;
							sel.appendChild(opt);
						}
						if (groups.includes(vm.group as (typeof VM_GROUPS)[number])) {
							sel.value = vm.group;
						}
						form.addRow('Group:', sel);
						layout.addLayout(form);
						layout.addStretch();

						const footer = document.createElement('div');
						footer.className = 'vqt-dialog-footer';
						const okBtn = new QPushButton('OK');
						okBtn.setDefault(true);
						okBtn.clicked.connect(() => {
							const nextGroup = sel.value as VmConfig['group'];
							vibeBoxStore.upsertVm({ ...vm, group: nextGroup });
							statusBar.showMessage(`Moved "${vm.name}" to group "${nextGroup}".`);
							dw.close();
						});
						const cancelBtn = new QPushButton('Cancel');
						cancelBtn.clicked.connect(() => dw.close());
						footer.append(okBtn.element, cancelBtn.element);
						layout.addElement(footer);

						dw.content.replaceChildren(root.element);
						const unbindEscape = bindDialogEscape(dw);
						return () => {
							unbindEscape();
							childDialogs.remove(dw);
						};
					},
				});
				dialog.setTransientFor(w);
				dialog.setModal(true);
			};

			const handleShowInFileManager = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm) return;
				const safeDir = vm.name.replace(/[/\\:*?"<>|]/g, '_').trim() || vm.id;
				const baseDir = '/home/user/vibeBox VMs';
				const vmDir = `${baseDir}/${safeDir}`;
				const configPath = `${vmDir}/${vm.id}.vibebox.json`;
				void (async () => {
					try {
						await fs.mkdir(baseDir, { recursive: true });
						await fs.mkdir(vmDir, { recursive: true });
						await fs.writeFile(configPath, JSON.stringify(vm, null, 2));
						openFileManager(api, vmDir);
						statusBar.showMessage(`Opened ${vmDir} in File Manager.`);
					} catch (error) {
						statusBar.showMessage(
							`Could not open File Manager: ${error instanceof Error ? error.message : String(error)}`
						);
					}
				})();
			};

			const handleCreateDesktopShortcut = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm) return;
				const safeFile = vm.name.replace(/[/\\:*?"<>|]/g, '_').trim() || vm.id;
				const desktopDir = '/home/user/Desktop';
				const shortcutPath = `${desktopDir}/${safeFile}.desktop`;
				const content =
					[
						'[Desktop Entry]',
						'Version=1.0',
						'Type=Application',
						`Name=${cleanVmDisplayName(vm.name)}`,
						`Comment=Start ${cleanVmDisplayName(vm.name)} in vibeBox`,
						`Exec=vibeos-open emulator ${vm.id}`,
						`Icon=${vbIconUrl(vbOsIconFile(vm.osFamily, vm.id))}`,
						'Terminal=false',
						'Categories=System;Emulator;',
					].join('\n') + '\n';
				void (async () => {
					try {
						await fs.mkdir(desktopDir, { recursive: true });
						await fs.writeFile(shortcutPath, content);
						statusBar.showMessage(`Created desktop shortcut "${safeFile}.desktop".`);
					} catch (error) {
						statusBar.showMessage(
							`Could not create desktop shortcut: ${error instanceof Error ? error.message : String(error)}`
						);
					}
				})();
			};

			const handleSortVms = (): void => {
				const mode = vibeBoxStore.toggleSort();
				const label = mode === 'asc' ? 'A-Z' : mode === 'desc' ? 'Z-A' : 'Default';
				statusBar.showMessage(`Sorted virtual machines (${label}).`);
			};

			const showPopupMenu = (
				anchorX: number,
				anchorY: number,
				items: Array<'separator' | { label: string; iconFile: string; enabled?: boolean; onClick: () => void }>
			): void => {
				dismissContextMenu();
				const menu = document.createElement('div');
				menu.className = 'vibebox-ctx-menu';
				for (const item of items) {
					if (item === 'separator') {
						const sep = document.createElement('div');
						sep.className = 'vibebox-ctx-sep';
						menu.appendChild(sep);
						continue;
					}
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'vibebox-ctx-item';
					btn.disabled = item.enabled === false;
					btn.append(vbIconEl(item.iconFile, 16), document.createTextNode(item.label));
					btn.addEventListener('click', () => {
						dismissContextMenu();
						item.onClick();
					});
					menu.appendChild(btn);
				}
				(document.fullscreenElement ?? document.body).appendChild(menu);
				const rect = menu.getBoundingClientRect();
				const left = Math.max(4, Math.min(anchorX, window.innerWidth - rect.width - 4));
				const top = Math.max(4, Math.min(anchorY, window.innerHeight - rect.height - 4));
				menu.style.left = `${left}px`;
				menu.style.top = `${top}px`;
				activeContextMenu = menu;
			};

			const showToolsPopup = (anchorEl: HTMLElement): void => {
				const rect = anchorEl.getBoundingClientRect();
				showPopupMenu(rect.left, rect.bottom + 2, [
					{
						label: 'Welcome',
						iconFile: 'welcome_screen_24px.png',
						onClick: () => {
							activeTool = 'welcome';
							renderAll();
						},
					},
					{
						label: 'Media',
						iconFile: 'media_manager_32px.png',
						onClick: () => {
							activeTool = 'media';
							renderAll();
						},
					},
					{
						label: 'Network',
						iconFile: 'nw_32px.png',
						onClick: () => {
							activeTool = 'network';
							renderAll();
						},
					},
					{
						label: 'Activity',
						iconFile: 'performance_monitor_32px.png',
						onClick: () => {
							activeTool = 'activity';
							renderAll();
						},
					},
				]);
			};

			// Exact VirtualBox Manager Menu Bar: File | Machine | Help
			const menubar = createGtkMenubar(
				[
					{
						label: '_File',
						rows: () => [
							{
								label: '_Tools: Welcome',
								icon: vbIconUrl('welcome_screen_24px.png'),
								activate: () => {
									activeTool = 'welcome';
									renderAll();
								},
							},
							{
								label: 'Tools: Virtual _Media Manager',
								icon: vbIconUrl('media_manager_16px.png'),
								icon2x: vbIconUrl('media_manager_32px.png'),
								activate: () => {
									activeTool = 'media';
									renderAll();
								},
							},
							{
								label: 'Tools: _Network Manager',
								icon: vbIconUrl('nw_16px.png'),
								icon2x: vbIconUrl('nw_32px.png'),
								activate: () => {
									activeTool = 'network';
									renderAll();
								},
							},
							{
								label: 'Tools: VM _Activity Overview',
								icon: vbIconUrl('performance_monitor_16px.png'),
								icon2x: vbIconUrl('performance_monitor_32px.png'),
								activate: () => {
									activeTool = 'activity';
									renderAll();
								},
							},
							'separator',
							{
								label: '_Import Appliance...',
								icon: vbIconUrl('import_16px.png'),
								icon2x: vbIconUrl('import_32px.png'),
								activate: () => importInput.click(),
							},
							{
								label: '_Export Appliance...',
								icon: vbIconUrl('export_16px.png'),
								icon2x: vbIconUrl('export_32px.png'),
								sensitive: Boolean(selectedVm()),
								activate: () => exportSelectedVm(),
							},
							'separator',
							{
								label: '_Preferences...',
								icon: vbIconUrl('global_settings_16px.png'),
								icon2x: vbIconUrl('global_settings_32px.png'),
								activate: () => openPreferencesDialog(api, w, childDialogs),
							},
							{
								label: '_Reset Default VMs',
								icon: vbIconUrl('vm_reset_16px.png'),
								activate: () => {
									vibeBoxStore.resetDefaults();
									selectedVmId = null;
									activeTool = 'welcome';
									statusBar.showMessage('Restored default VMs and virtual networks.');
									renderAll();
								},
							},
							'separator',
							{
								label: 'E_xit',
								icon: vbIconUrl('exit_16px.png'),
								activate: () => w.close(),
							},
						],
					},
					{
						label: '_Machine',
						rows: () => {
							const vm = selectedVm();
							const session = vm ? runningSessions.get(vm.id) : undefined;
							const state = vm ? vibeBoxStore.getState(vm.id) : 'powered-off';
							const isRunning = Boolean(session);
							const isPaused = Boolean(session && (session.isPaused() || state === 'paused'));
							const canDiscard = Boolean(vm && !isRunning && state === 'saved');
							return [
								{
									label: '_New...',
									icon: vbIconUrl('vm_new_16px.png'),
									icon2x: vbIconUrl('vm_new_32px.png'),
									activate: () => openWizard(),
								},
								{
									label: '_Add...',
									icon: vbIconUrl('vm_add_16px.png'),
									icon2x: vbIconUrl('vm_add_32px.png'),
									activate: () => importInput.click(),
								},
								{
									label: '_Settings...',
									icon: vbIconUrl('vm_settings_16px.png'),
									icon2x: vbIconUrl('vm_settings_32px.png'),
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) openVmSettings(api, vm.id, 'general', w);
									},
								},
								{
									label: '_Clone...',
									icon: vbIconUrl('vm_clone_16px.png'),
									icon2x: vbIconUrl('vm_clone_32px.png'),
									sensitive: Boolean(vm && !isRunning),
									activate: () => {
										if (vm) handleCloneVm(vm.id);
									},
								},
								{
									label: '_Remove...',
									icon: vbIconUrl('vm_delete_16px.png'),
									icon2x: vbIconUrl('vm_delete_32px.png'),
									sensitive: Boolean(vm && !isRunning),
									activate: () => {
										if (vm) handleRemoveVm(vm.id);
									},
								},
								{
									label: '_Group...',
									icon: vbIconUrl('vm_group_create_16px.png'),
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) handleGroupVm(vm.id);
									},
								},
								'separator',
								{
									label: isRunning ? '_Show' : '_Start',
									icon: vbIconUrl('vm_start_16px.png'),
									icon2x: vbIconUrl('vm_start_32px.png'),
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) startVm(vm.id);
									},
								},
								{
									label: 'Start: Fast _Desktop (Winlogon HLE)',
									icon: vbIconUrl('vm_start_separate_16px.png'),
									sensitive: Boolean(vm && resolveWinlogonFastDesktopTarget(vm)),
									activate: () => {
										if (vm) startFastDesktop(vm);
									},
								},
								{
									label: 'Start: Full _VM (vibeDOS)',
									icon: vbIconUrl('vm_start_16px.png'),
									icon2x: vbIconUrl('vm_start_32px.png'),
									sensitive: Boolean(vm && !isRunning),
									activate: () => {
										if (vm) startVm(vm.id, { fullVm: true });
									},
								},
								{
									label: 'Start: _Headless Start',
									icon: vbIconUrl('vm_start_headless_16px.png'),
									sensitive: Boolean(vm && !isRunning),
									activate: () => {
										if (vm) startVm(vm.id, { headless: true });
									},
								},
								{
									label: 'Start: _Cold Boot (Skip Snapshot)',
									icon: vbIconUrl('vm_reset_16px.png'),
									sensitive: Boolean(vm && !isRunning),
									activate: () => {
										if (vm) startVm(vm.id, { cold: true });
									},
								},
								{
									label: isPaused ? 'Resu_me' : '_Pause',
									icon: vbIconUrl(isPaused ? 'vm_pause_on_16px.png' : 'vm_pause_16px.png'),
									sensitive: isRunning,
									activate: () => {
										if (vm) handlePauseResumeVm(vm.id);
									},
								},
								{
									label: 'R_eset',
									icon: vbIconUrl('vm_reset_16px.png'),
									sensitive: isRunning,
									activate: () => {
										if (vm) handleResetVm(vm.id);
									},
								},
								{
									label: 'Close: Sa_ve State',
									icon: vbIconUrl('vm_save_state_16px.png'),
									sensitive: isRunning,
									activate: () => {
										if (vm) handleSaveStateVm(vm.id);
									},
								},
								{
									label: 'Close: A_CPI Shutdown',
									icon: vbIconUrl('vm_shutdown_16px.png'),
									sensitive: isRunning,
									activate: () => {
										if (vm) handleAcpiShutdownVm(vm.id);
									},
								},
								{
									label: 'Close: _Power Off',
									icon: vbIconUrl('vm_poweroff_16px.png'),
									sensitive: isRunning,
									activate: () => {
										if (vm) handlePowerOffVm(vm.id);
									},
								},
								'separator',
								{
									label: '_Discard Saved State...',
									icon: vbIconUrl('vm_discard_16px.png'),
									icon2x: vbIconUrl('vm_discard_32px.png'),
									sensitive: canDiscard,
									activate: () => {
										if (vm) handleDiscardVm(vm.id);
									},
								},
								{
									label: 'Show _Log...',
									icon: vbIconUrl('vm_show_logs_16px.png'),
									icon2x: vbIconUrl('vm_show_logs_32px.png'),
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) openShowLogDialog(api, w, vm, childDialogs);
									},
								},
								{
									label: 'Show in _File Manager',
									icon: vbIconUrl('vm_open_filemanager_16px.png'),
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) handleShowInFileManager(vm.id);
									},
								},
								{
									label: 'Create Shor_tcut on Desktop',
									icon: vbIconUrl('vm_create_shortcut_16px.png'),
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) handleCreateDesktopShortcut(vm.id);
									},
								},
								{
									label: 'Sor_t',
									icon: vbIconUrl('tools_menu_24px.png'),
									activate: () => handleSortVms(),
								},
							];
						},
					},
					{
						label: '_Help',
						rows: () => [
							{
								label: '_Contents...',
								icon: vbIconUrl('help_16px.png'),
								activate: () => openHelpContentsDialog(api, w, childDialogs),
							},
							'separator',
							{
								label: '_Reset All Warnings',
								icon: vbIconUrl('vm_reset_16px.png'),
								activate: () => {
									resetAllWarnings();
									statusBar.showMessage('All warning dialogs have been reset.');
								},
							},
							'separator',
							{
								label: '_About vibeBox...',
								icon: vbIconUrl('VirtualBox_16px.png'),
								icon2x: vbIconUrl('VirtualBox_32px.png'),
								activate: () => openAboutWindowDialog(api, w, { tracker: childDialogs }),
							},
						],
					},
				],
				{ label: 'vibeBox Manager Menubar' }
			);

			// Real VirtualBox Main Toolbar with 32px PNG icons & split Start/Show button
			const renderToolbar = (): void => {
				toolbar.clear();

				const newAction = new QAction('New', vbIconHtml('vm_new_32px.png', 32));
				newAction.setToolTip('Create a new virtual machine');
				newAction.triggered.connect(() => openWizard());

				const addAction = new QAction('Add', vbIconHtml('vm_add_32px.png', 32));
				addAction.setToolTip('Add an existing virtual machine (.vibebox.json)');
				addAction.triggered.connect(() => importInput.click());

				const toolsAction = new QAction('Tools', vbIconHtml('tools_global_32px.png', 32));
				toolsAction.setToolTip('Switch global tools (Welcome, Media, Network, Activity)');

				if (activeTool === 'network') {
					const createNetAction = new QAction('Create', vbIconHtml('vm_add_32px.png', 32));
					createNetAction.setToolTip('Create a new virtual network');
					createNetAction.triggered.connect(() => createNewNetwork(netTabKind));

					const removeNetAction = new QAction('Remove', vbIconHtml('vm_delete_32px.png', 32));
					removeNetAction.setToolTip('Remove selected virtual network');
					removeNetAction.setEnabled(Boolean(selectedNetId));
					removeNetAction.triggered.connect(() => removeSelectedNetwork());

					toolbar.addAction(createNetAction);
					toolbar.addAction(removeNetAction);
					toolbar.addSeparator();
					toolbar.addAction(newAction);
					const toolsBtn = toolbar.addAction(toolsAction);
					toolsAction.triggered.connect(() => showToolsPopup(toolsBtn.element));
					return;
				}

				const vm = selectedVm();
				const session = vm ? runningSessions.get(vm.id) : undefined;
				const state = vm ? vibeBoxStore.getState(vm.id) : 'powered-off';
				const isRunning = Boolean(session);
				const isPaused = Boolean(session && (session.isPaused() || state === 'paused'));
				const canDiscard = Boolean(vm && !isRunning && state === 'saved');

				const settingsAction = new QAction('Settings', vbIconHtml('vm_settings_32px.png', 32));
				settingsAction.setToolTip('Open settings for selected virtual machine');
				settingsAction.setEnabled(Boolean(vm));
				settingsAction.triggered.connect(() => {
					if (vm) openVmSettings(api, vm.id, 'general', w);
				});

				const discardAction = new QAction('Discard', vbIconHtml('vm_discard_32px.png', 32));
				discardAction.setToolTip('Discard the saved state of the selected virtual machine');
				discardAction.setEnabled(canDiscard);
				discardAction.triggered.connect(() => {
					if (vm) handleDiscardVm(vm.id);
				});

				// Split Start/Show button matching real VirtualBox toolbar
				const splitWrap = document.createElement('div');
				splitWrap.className = 'vibebox-split-btn';

				const fastTarget = vm ? resolveWinlogonFastDesktopTarget(vm) : null;
				const autoFastStart = Boolean(vm && fastTarget && !vmHasReadySnapshot(vm));

				const startMain = document.createElement('button');
				startMain.type = 'button';
				startMain.className = 'vibebox-split-main';
				startMain.disabled = !vm;
				startMain.title = isRunning
					? 'Show running VM window'
					: autoFastStart
						? 'Start Fast Desktop (Winlogon HLE)'
						: 'Start virtual machine';
				startMain.append(vbIconEl('vm_start_32px.png', 32), document.createTextNode(isRunning ? 'Show' : 'Start'));
				startMain.addEventListener('click', () => {
					if (vm) startVm(vm.id);
				});

				const startArrow = document.createElement('button');
				startArrow.type = 'button';
				startArrow.className = 'vibebox-split-arrow';
				startArrow.disabled = !vm;
				startArrow.title = isRunning ? 'Show / machine actions' : 'Start mode';
				startArrow.textContent = '\u25BE';
				startArrow.addEventListener('click', () => {
					if (!vm) return;
					const rect = splitWrap.getBoundingClientRect();
					if (!isRunning) {
						showPopupMenu(rect.left, rect.bottom + 2, [
							...(fastTarget
								? [
										{
											label: 'Fast Desktop (Winlogon HLE)',
											iconFile: 'vm_start_32px.png',
											onClick: () => {
												startFastDesktop(vm);
											},
										},
									]
								: []),
							{
								label: autoFastStart ? 'Full VM Start (vibeDOS)' : 'Normal Start',
								iconFile: 'vm_start_32px.png',
								onClick: () => startVm(vm.id, { fullVm: true }),
							},
							{
								label: 'Headless Start',
								iconFile: 'vm_start_32px.png',
								onClick: () => startVm(vm.id, { headless: true }),
							},
							{
								label: 'Cold Boot (Skip Snapshot)',
								iconFile: 'vm_reset_16px.png',
								onClick: () => startVm(vm.id, { cold: true }),
							},
						]);
					} else {
						showPopupMenu(rect.left, rect.bottom + 2, [
							{
								label: 'Show',
								iconFile: 'vm_start_32px.png',
								onClick: () => startVm(vm.id),
							},
							{
								label: isPaused ? 'Resume' : 'Pause',
								iconFile: 'vm_pause_16px.png',
								onClick: () => handlePauseResumeVm(vm.id),
							},
							{
								label: 'Reset',
								iconFile: 'vm_reset_16px.png',
								onClick: () => handleResetVm(vm.id),
							},
							'separator',
							{
								label: 'Save State',
								iconFile: 'state_saved_16px.png',
								onClick: () => handleSaveStateVm(vm.id),
							},
							{
								label: 'ACPI Shutdown',
								iconFile: 'vm_poweroff_16px.png',
								onClick: () => handleAcpiShutdownVm(vm.id),
							},
							{
								label: 'Power Off',
								iconFile: 'state_powered_off_16px.png',
								onClick: () => handlePowerOffVm(vm.id),
							},
						]);
					}
				});

				splitWrap.append(startMain, startArrow);

				toolbar.addAction(newAction);
				toolbar.addAction(addAction);
				toolbar.addSeparator();
				toolbar.addAction(settingsAction);
				toolbar.addAction(discardAction);
				toolbar.addWidget(splitWrap);
				toolbar.addSeparator();
				const toolsBtn = toolbar.addAction(toolsAction);
				toolsAction.triggered.connect(() => showToolsPopup(toolsBtn.element));
			};

			// Left Pane: Real VirtualBox "Tools" header row + hamburger menu + quick strip + search + VM chooser
			const toolsHeaderRow = document.createElement('div');
			toolsHeaderRow.className = 'vibebox-tools-header-row';

			const toolsHeaderLeft = document.createElement('div');
			toolsHeaderLeft.className = 'vibebox-tools-header-left';
			const toolsHeaderIcon = vbIconEl('tools_global_32px.png', 20);
			const toolsTitleWrap = document.createElement('div');
			const toolsTitleText = document.createElement('div');
			toolsTitleText.textContent = 'Tools';
			const toolsSubText = document.createElement('div');
			toolsSubText.className = 'vibebox-tools-header-sub';
			toolsSubText.textContent = 'Welcome';
			toolsTitleWrap.append(toolsTitleText, toolsSubText);
			toolsHeaderLeft.append(toolsHeaderIcon, toolsTitleWrap);

			const toolsHamburger = document.createElement('button');
			toolsHamburger.type = 'button';
			toolsHamburger.className = 'vibebox-tools-hamburger';
			toolsHamburger.title = 'Tools Menu';
			toolsHamburger.appendChild(vbIconEl('tools_menu_24px.png', 16));
			toolsHamburger.addEventListener('click', (ev) => {
				ev.stopPropagation();
				showToolsPopup(toolsHamburger);
			});

			toolsHeaderRow.addEventListener('click', () => {
				if (activeTool === null) {
					activeTool = 'welcome';
					renderAll();
				}
			});
			toolsHeaderRow.append(toolsHeaderLeft, toolsHamburger);

			const searchWrap = document.createElement('div');
			searchWrap.className = 'vibebox-search-wrap';
			const searchInput = new QLineEdit();
			searchInput.setPlaceholderText('Search virtual machines...');
			searchInput.textChanged.connect((text) => {
				searchQuery = text.trim().toLowerCase();
				renderVmList();
			});
			searchWrap.append(searchInput.element);

			const vmListEl = document.createElement('div');
			vmListEl.className = 'vibebox-vm-list';

			leftPane.append(toolsHeaderRow, searchWrap, vmListEl);

			const showVmContextMenu = (vm: VmConfig, clientX: number, clientY: number): void => {
				const session = runningSessions.get(vm.id);
				const state = vibeBoxStore.getState(vm.id);
				const isRunning = Boolean(session);
				const isPaused = Boolean(session && (session.isPaused() || state === 'paused'));
				const canDiscard = !isRunning && state === 'saved';
				showPopupMenu(clientX, clientY, [
					{
						label: 'Settings...',
						iconFile: 'vm_settings_32px.png',
						onClick: () => openVmSettings(api, vm.id, 'general', w),
					},
					{
						label: 'Clone...',
						iconFile: 'vm_clone_32px.png',
						enabled: !isRunning,
						onClick: () => handleCloneVm(vm.id),
					},
					{
						label: 'Remove...',
						iconFile: 'vm_delete_32px.png',
						enabled: !isRunning,
						onClick: () => handleRemoveVm(vm.id),
					},
					{
						label: 'Group...',
						iconFile: 'machine_24px.png',
						onClick: () => handleGroupVm(vm.id),
					},
					'separator',
					...(isRunning
						? [
								{
									label: 'Show',
									iconFile: 'vm_start_32px.png',
									onClick: () => startVm(vm.id),
								},
							]
						: [
								...(resolveWinlogonFastDesktopTarget(vm)
									? [
											{
												label: 'Fast Desktop (Winlogon HLE)',
												iconFile: 'vm_start_32px.png',
												onClick: () => {
													startFastDesktop(vm);
												},
											},
										]
									: []),
								{
									label: !vmHasReadySnapshot(vm) && resolveWinlogonFastDesktopTarget(vm) ? 'Full VM Start (vibeDOS)' : 'Normal Start',
									iconFile: 'vm_start_32px.png',
									onClick: () => startVm(vm.id, { fullVm: true }),
								},
								{
									label: 'Headless Start',
									iconFile: 'vm_start_32px.png',
									onClick: () => startVm(vm.id, { headless: true }),
								},
								{
									label: 'Cold Boot (Skip Snapshot)',
									iconFile: 'vm_reset_16px.png',
									onClick: () => startVm(vm.id, { cold: true }),
								},
							]),
					{
						label: isPaused ? 'Resume' : 'Pause',
						iconFile: 'vm_pause_16px.png',
						enabled: isRunning,
						onClick: () => handlePauseResumeVm(vm.id),
					},
					{
						label: 'Reset',
						iconFile: 'vm_reset_16px.png',
						enabled: isRunning,
						onClick: () => handleResetVm(vm.id),
					},
					{
						label: 'Close: Save State',
						iconFile: 'state_saved_16px.png',
						enabled: isRunning,
						onClick: () => handleSaveStateVm(vm.id),
					},
					{
						label: 'Close: ACPI Shutdown',
						iconFile: 'vm_poweroff_16px.png',
						enabled: isRunning,
						onClick: () => handleAcpiShutdownVm(vm.id),
					},
					{
						label: 'Close: Power Off',
						iconFile: 'state_powered_off_16px.png',
						enabled: isRunning,
						onClick: () => handlePowerOffVm(vm.id),
					},
					'separator',
					{
						label: 'Discard Saved State...',
						iconFile: 'vm_discard_32px.png',
						enabled: canDiscard,
						onClick: () => handleDiscardVm(vm.id),
					},
					{
						label: 'Show Log...',
						iconFile: 'vm_show_logs_32px.png',
						onClick: () => openShowLogDialog(api, w, vm, childDialogs),
					},
					{
						label: 'Show in File Manager',
						iconFile: 'sf_16px.png',
						onClick: () => handleShowInFileManager(vm.id),
					},
					{
						label: 'Create Shortcut on Desktop',
						iconFile: 'VirtualBox_16px.png',
						onClick: () => handleCreateDesktopShortcut(vm.id),
					},
					{
						label: 'Sort',
						iconFile: 'tools_global_32px.png',
						onClick: () => handleSortVms(),
					},
				]);
			};

			const renderVmList = (): void => {
				const toolLabelMap: Record<GlobalTool, string> = {
					welcome: 'Welcome',
					media: 'Virtual Media Manager',
					network: 'Network Manager',
					activity: 'Activity Overview',
				};
				toolsHeaderRow.classList.toggle('vqt-selected', activeTool !== null);
				toolsSubText.textContent = activeTool ? toolLabelMap[activeTool] : 'Global Tools';

				vmListEl.replaceChildren();
				const allVms = vibeBoxStore.getVms();
				const filtered = searchQuery
					? allVms.filter(
							(vm) =>
								vm.name.toLowerCase().includes(searchQuery) ||
								vm.osLabel.toLowerCase().includes(searchQuery) ||
								vm.group.toLowerCase().includes(searchQuery) ||
								'vibedos'.includes(searchQuery)
						)
					: allVms;

				const groupOrder: string[] = [...VM_GROUPS, 'Systems', 'Games'];
				for (const vm of filtered) {
					if (!groupOrder.includes(vm.group)) groupOrder.push(vm.group);
				}

				for (const groupName of groupOrder) {
					const groupVms = filtered.filter((vm) => vm.group === groupName);
					if (groupVms.length === 0) continue;

					const collapsed = collapsedGroups.has(groupName);
					const groupHeader = document.createElement('div');
					groupHeader.className = 'vibebox-group-header';
					const leftText = document.createElement('span');
					leftText.textContent = `${collapsed ? '\u25B8' : '\u25BE'} ${groupName} (${groupVms.length})`;
					groupHeader.appendChild(leftText);
					groupHeader.addEventListener('click', () => {
						if (collapsedGroups.has(groupName)) collapsedGroups.delete(groupName);
						else collapsedGroups.add(groupName);
						renderVmList();
					});
					vmListEl.appendChild(groupHeader);

					if (collapsed) continue;

					for (const vm of groupVms) {
						const state = vibeBoxStore.getState(vm.id);
						const row = document.createElement('div');
						row.className = 'vibebox-vm-row';
						row.dataset.vmId = vm.id;
						if (activeTool === null && selectedVmId === vm.id) {
							row.classList.add('vqt-selected');
						}

						const iconSpan = document.createElement('span');
						iconSpan.className = 'vibebox-vm-icon';
						iconSpan.appendChild(vbIconEl(vbOsIconFile(vm.osFamily, vm.id), 32));

						const meta = document.createElement('div');
						meta.className = 'vibebox-vm-meta';

						const nameEl = document.createElement('div');
						nameEl.className = 'vibebox-vm-name';
						nameEl.textContent = cleanVmDisplayName(vm.name);

						const stateEl = document.createElement('div');
						stateEl.className = 'vibebox-vm-state';
						const stateIc = vbIconEl(vbStateIconFile(state), 14);
						const stateTxt = document.createElement('span');
						stateTxt.textContent = stateLabel(state);
						stateEl.append(stateIc, stateTxt);

						meta.append(nameEl, stateEl);
						row.append(iconSpan, meta);

						const selectRowInPlace = (): void => {
							const changed = selectedVmId !== vm.id || activeTool !== null;
							selectedVmId = vm.id;
							activeTool = null;
							selectedSnapId = null;
							toolsHeaderRow.classList.remove('vqt-selected');
							toolsSubText.textContent = 'Global Tools';
							for (const el of vmListEl.querySelectorAll<HTMLElement>('.vibebox-vm-row')) {
								el.classList.toggle('vqt-selected', el.dataset.vmId === vm.id);
							}
							if (changed) {
								renderToolbar();
								renderRightPane();
								updateStatusBar();
								scheduleSnapshotPrefetch(vm);
							}
						};

						row.addEventListener('click', () => {
							selectRowInPlace();
						});
						row.addEventListener('pointerenter', () => {
							scheduleSnapshotPrefetch(vm, 350);
						});
						row.addEventListener('dblclick', (ev) => {
							ev.stopPropagation();
							selectRowInPlace();
							startVm(vm.id);
						});
						row.addEventListener('contextmenu', (ev) => {
							ev.preventDefault();
							selectRowInPlace();
							showVmContextMenu(vm, ev.clientX, ev.clientY);
						});

						vmListEl.appendChild(row);
					}
				}
			};

			// --- Right Pane Views ---

			const renderWelcomeView = (): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';

				const panel = document.createElement('div');
				panel.className = 'vibebox-welcome-panel';
				const logo = document.createElement('img');
				logo.className = 'vibebox-welcome-logo';
				logo.src = vbIconUrl('VirtualBox_64px.png');
				logo.alt = 'vibeBox';

				const headerText = document.createElement('div');
				const title = document.createElement('div');
				title.className = 'vibebox-welcome-title';
				title.textContent = 'Welcome to vibeBox!';
				const sub = document.createElement('div');
				sub.className = 'vibebox-welcome-sub';
				sub.textContent =
					'The left part of the application window contains global tools and a list of all virtual machines. Select a machine to view its details or double-click to start it.';
				headerText.append(title, sub);
				panel.append(logo, headerText);

				// Real VirtualBox 7.x Welcome action bar: New, Add, Import, Export
				const actionBar = new QWidget();
				const actionLayout = new QHBoxLayout();
				actionLayout.setSpacing(8);
				actionBar.setLayout(actionLayout);

				const addWelcomeBtn = (iconFile: string, label: string, onClick: () => void): void => {
					const btn = new QPushButton(label);
					btn.element.prepend(vbIconEl(iconFile, 20));
					btn.clicked.connect(onClick);
					actionLayout.addWidget(btn);
				};

				addWelcomeBtn('vm_new_32px.png', 'New', () => openWizard());
				addWelcomeBtn('vm_add_32px.png', 'Add', () => importInput.click());
				addWelcomeBtn('vm_add_32px.png', 'Import', () => importInput.click());
				addWelcomeBtn('vm_clone_32px.png', 'Export', () => exportSelectedVm());
				actionLayout.addStretch();

				const toolsGroup = new QGroupBox('Tools');
				const grid = document.createElement('div');
				grid.className = 'vibebox-tile-grid';

				const addTile = (iconFile: string, label: string, desc: string, onClick: () => void): void => {
					const tile = document.createElement('button');
					tile.type = 'button';
					tile.className = 'vibebox-tile';
					const ic = vbIconEl(iconFile, 32);
					const t = document.createElement('div');
					t.className = 'vibebox-tile-title';
					t.textContent = label;
					const d = document.createElement('div');
					d.className = 'vibebox-tile-desc';
					d.textContent = desc;
					tile.append(ic, t, d);
					tile.addEventListener('click', onClick);
					grid.appendChild(tile);
				};

				addTile('media_manager_32px.png', 'Media', 'Inspect preset, streamed, and uploaded disk images.', () => {
					activeTool = 'media';
					renderAll();
				});
				addTile('nw_32px.png', 'Network', 'Manage Wisp NAT networks, internal LANs, and port forwarding.', () => {
					activeTool = 'network';
					renderAll();
				});
				addTile('performance_monitor_32px.png', 'Activity', 'View live uptime, RAM, disk I/O, and network telemetry.', () => {
					activeTool = 'activity';
					renderAll();
				});
				toolsGroup.contentElement().appendChild(grid);

				pane.append(panel, actionBar.element, toolsGroup.element);
				rightPane.replaceChildren(pane);
			};

			const makeDetailsCard = (
				vm: VmConfig,
				cardKey: string,
				title: string,
				iconFile: string,
				settingsCategory: string,
				rows: Array<[string, string]>
			): HTMLElement => {
				const collapsed = collapsedCards.has(cardKey);
				const card = document.createElement('div');
				card.className = collapsed ? 'vibebox-card vibebox-card-collapsed' : 'vibebox-card';

				const head = document.createElement('div');
				head.className = 'vibebox-card-head';

				const titleBtn = document.createElement('button');
				titleBtn.type = 'button';
				titleBtn.className = 'vibebox-card-title-btn';
				titleBtn.title = `Open ${title} settings`;
				titleBtn.append(vbIconEl(iconFile, 16), document.createTextNode(title));
				titleBtn.addEventListener('click', () => openVmSettings(api, vm.id, settingsCategory, w));

				const toggleBtn = document.createElement('button');
				toggleBtn.type = 'button';
				toggleBtn.className = 'vibebox-card-toggle';
				toggleBtn.title = collapsed ? 'Expand section' : 'Collapse section';
				toggleBtn.textContent = collapsed ? '\u25B8' : '\u25BE';
				toggleBtn.addEventListener('click', () => {
					if (collapsedCards.has(cardKey)) collapsedCards.delete(cardKey);
					else collapsedCards.add(cardKey);
					renderRightPane();
				});

				head.append(titleBtn, toggleBtn);
				card.appendChild(head);

				if (!collapsed) {
					const body = document.createElement('div');
					body.className = 'vibebox-card-body';
					for (const [k, v] of rows) {
						const kEl = document.createElement('div');
						kEl.className = 'vibebox-card-key';
						kEl.textContent = k;
						const vEl = document.createElement('div');
						vEl.className = 'vibebox-card-val';
						vEl.textContent = v;
						body.append(kEl, vEl);
					}
					card.appendChild(body);
				}

				return card;
			};

			const renderVmDetailsTab = (vm: VmConfig, host: HTMLElement): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';

				const grid = document.createElement('div');
				grid.className = 'vibebox-details-grid';

				const leftCol = document.createElement('div');
				leftCol.className = 'vibebox-details-col';

				const rightCol = document.createElement('div');
				rightCol.className = 'vibebox-details-col';

				// General
				const generalRows: Array<[string, string]> = [
					['Name:', cleanVmDisplayName(vm.name)],
					['Operating System:', cleanVmDisplayName(vm.osLabel)],
					['Group:', vm.group],
				];
				if (vibeBoxStore.getSuspendedState(vm.id)) {
					generalRows.push(['Saved Snapshot:', 'Suspended State (Ready)']);
				} else if (vmBuiltInStateUrlForEngine(vm)) {
					generalRows.push([
						'Saved Snapshot:',
						vibeBoxStore.isSavedStateDiscarded(vm.id) ? 'Discarded (Next boot: Cold)' : 'Ready (Built-in)',
					]);
				}
				leftCol.appendChild(
					makeDetailsCard(vm, 'general', 'General', 'machine_24px.png', 'general', generalRows)
				);

				// System
				const bootNames: Record<'fda' | 'cdrom' | 'hda', string> = {
					fda: 'Floppy',
					cdrom: 'Optical',
					hda: 'Hard Disk',
				};
				const engineInfo = vibeDosDisplayEngineInfo(vm);
				const autoCpu = isVibeDosAutoCpuEngine(vibeDosEngineOf(vm));
				const cpuCount = resolveEffectiveCpuCount(vm);
				const coreWord = cpuCount === 1 ? 'core' : 'cores';
				const cpuLabel = autoCpu ? `${cpuCount} ${coreWord} (host pool)` : `${cpuCount} ${coreWord}`;
				leftCol.appendChild(
					makeDetailsCard(vm, 'system', 'System', 'chipset_24px.png', 'system', [
						['Base Memory:', `${vm.memoryMb} MB`],
						['Processors:', cpuLabel],
						['Boot Order:', vm.bootOrder.map((b) => bootNames[b]).join(', ')],
						['Engine:', engineInfo.label],
					])
				);

				// Display
				const gfxController = vm.graphicsController ?? defaultGraphicsController(vm);
				const accel3d =
					is3dCapableController(gfxController) &&
					(typeof vm.enable3d === 'boolean' ? vm.enable3d : defaultEnable3d(vm));
				leftCol.appendChild(
					makeDetailsCard(vm, 'display', 'Display', 'vrdp_24px.png', 'display', [
						['Video Memory:', `${vm.vgaMemoryMb} MB`],
						['Graphics Controller:', gfxController],
						['Acceleration:', accel3d ? '3D (WebGPU / WebGL2)' : 'Disabled (2D Canvas)'],
						['Scale Factor:', `${vm.scalePercent}%`],
					])
				);

				// Storage
				const storageRows: Array<[string, string]> = [
					[
						'Controller: IDE',
						`Primary Master: ${vm.storage.hda ? `${vm.storage.hda.label} (${formatBytes(vm.storage.hda.size)})` : '[Empty]'}`,
					],
					[
						'IDE Secondary Master:',
						vm.storage.cdrom ? `${vm.storage.cdrom.label} (${formatBytes(vm.storage.cdrom.size)})` : '[Empty]',
					],
					[
						'Controller: Floppy',
						`Floppy Device 0: ${vm.storage.fda ? `${vm.storage.fda.label} (${formatBytes(vm.storage.fda.size)})` : '[Empty]'}`,
					],
				];
				leftCol.appendChild(makeDetailsCard(vm, 'storage', 'Storage', 'hd_16px.png', 'storage', storageRows));

				// Audio
				leftCol.appendChild(
					makeDetailsCard(vm, 'audio', 'Audio', 'sound_24px.png', 'audio', [
						['Host Driver:', 'Web Audio API'],
						['Controller:', vm.audioController === 'sb16' ? 'SoundBlaster 16' : 'PC Speaker'],
						['Output:', vm.audioEnabled ? 'Enabled' : 'Disabled'],
					])
				);

				// Network
				const netRows: Array<[string, string]> = [];
				for (const adapter of vm.adapters) {
					if (!adapter.enabled) continue;
					const netSuffix = adapter.networkName ? ` '${adapter.networkName}'` : '';
					const link = adapter.cableConnected ? 'Connected' : 'Disconnected';
					netRows.push([
						`Adapter ${adapter.index + 1}:`,
						`${adapter.type.toUpperCase()} (${attachmentLabel(adapter.attachment)}${netSuffix}, ${link})`,
					]);
				}
				if (netRows.length === 0) netRows.push(['Adapters:', 'Disabled']);
				leftCol.appendChild(makeDetailsCard(vm, 'network', 'Network', 'nw_16px.png', 'network', netRows));

				// USB
				leftCol.appendChild(
					makeDetailsCard(vm, 'usb', 'USB', 'usb_16px.png', 'usb', [
						['USB Controller:', vm.usbEnabled ? 'Enabled' : 'Disabled'],
					])
				);

				// Shared Folders
				leftCol.appendChild(
					makeDetailsCard(vm, 'shared-folders', 'Shared Folders', 'sf_16px.png', 'shared-folders', [
						['Shared Folders:', vm.sharedFolders.length > 0 ? `${vm.sharedFolders.length} configured` : 'None'],
					])
				);

				// Description
				leftCol.appendChild(
					makeDetailsCard(vm, 'description', 'Description', 'description_16px.png', 'general', [
						['Description:', vm.description || 'None'],
					])
				);

				// Preview Card (right column)
				const previewCard = document.createElement('div');
				previewCard.className = 'vibebox-card';
				const previewHead = document.createElement('div');
				previewHead.className = 'vibebox-card-head';
				const pTitle = document.createElement('span');
				pTitle.style.display = 'inline-flex';
				pTitle.style.alignItems = 'center';
				pTitle.style.gap = '6px';
				pTitle.append(vbIconEl('vrdp_24px.png', 16), document.createTextNode('Preview'));

				const session = runningSessions.get(vm.id);
				const refreshBtn = document.createElement('button');
				refreshBtn.type = 'button';
				refreshBtn.className = 'vibebox-card-toggle';
				refreshBtn.textContent = 'Refresh';
				refreshBtn.disabled = !session;
				refreshBtn.addEventListener('click', () => {
					session?.capturePreview();
				});
				previewHead.append(pTitle, refreshBtn);

				const previewBox = document.createElement('div');
				previewBox.className = 'vibebox-preview-box';
				const previewDisplayName = cleanVmDisplayName(vm.name);
				previewBox.title = session
					? `Click to show ${previewDisplayName}`
					: `Double-click to start ${previewDisplayName}`;
				previewBox.style.cursor = session ? 'pointer' : 'default';
				previewBox.addEventListener('click', () => {
					if (runningSessions.has(vm.id)) startVm(vm.id);
				});
				previewBox.addEventListener('dblclick', (ev) => {
					ev.stopPropagation();
					startVm(vm.id);
				});
				const livePreviewUrl = vibeBoxStore.getPreview(vm.id);
				const winSnapshotSlug =
					!session && !livePreviewUrl
						? editionSlugForVm(`${vm.presetKey ?? ''} ${vm.osFamily ?? ''} ${vm.id} ${vm.name}`)
						: null;
				const previewUrl =
					livePreviewUrl ||
					(STATIC_VIBEDOS_PREVIEWS.has(vm.id) ? `/vibedos-previews/${vm.id}.png` : undefined);
				if (winSnapshotSlug) {
					const canvas = document.createElement('canvas');
					canvas.className = 'vibebox-preview-img';
					canvas.dataset.snapshotEdition = winSnapshotSlug;
					canvas.style.imageRendering = 'auto';
					canvas.style.display = 'block';
					canvas.style.flex = '0 0 auto';
					canvas.setAttribute('role', 'img');
					canvas.setAttribute('aria-label', `${previewDisplayName} snapshot preview`);
					previewBox.appendChild(canvas);

					void loadEditionSnapshotJson(winSnapshotSlug).then((snapshot) => {
						if (!canvas.isConnected) return;
						if (!snapshot) {
							if (previewUrl) {
								const fallbackImg = new Image();
								fallbackImg.decoding = 'async';
								fallbackImg.onload = () => {
									if (!canvas.isConnected) return;
									const rect = previewBox.getBoundingClientRect();
									const boxW = rect.width > 24 ? rect.width - 16 : 360;
									const boxH = rect.height > 24 ? rect.height - 16 : 270;
									renderCrispContainPreview(canvas, fallbackImg, boxW, boxH);
								};
								fallbackImg.src = previewUrl;
							} else {
								const emptyMsg = document.createElement('span');
								emptyMsg.textContent = 'No preview';
								previewBox.replaceChildren(emptyMsg);
							}
							return;
						}

						let loadedWallpaper: HTMLImageElement | null = null;
						const drawSnapshotPreview = (): void => {
							if (!canvas.isConnected) return;
							const rect = previewBox.getBoundingClientRect();
							const boxW = rect.width > 24 ? rect.width - 16 : 360;
							const boxH = rect.height > 24 ? rect.height - 16 : 270;
							const vpW = Math.max(1, snapshot.edition.viewport?.width || 1280);
							const vpH = Math.max(1, snapshot.edition.viewport?.height || 720);
							const scale = Math.min(boxW / vpW, boxH / vpH);
							const cssW = Math.max(1, Math.round(vpW * scale));
							const cssH = Math.max(1, Math.round(vpH * scale));
							const dpr = getPreviewDpr();
							const backingW = Math.max(1, Math.round(cssW * dpr));
							const backingH = Math.max(1, Math.round(cssH * dpr));
							if (canvas.width !== backingW) canvas.width = backingW;
							if (canvas.height !== backingH) canvas.height = backingH;
							canvas.style.width = `${cssW}px`;
							canvas.style.height = `${cssH}px`;
							renderSnapshotPreviewFromJson(canvas, snapshot, loadedWallpaper);
						};

						drawSnapshotPreview();
						if (typeof ResizeObserver !== 'undefined') {
							previewResizeObserver?.disconnect();
							previewResizeObserver = new ResizeObserver(() => {
								drawSnapshotPreview();
							});
							previewResizeObserver.observe(previewBox);
						}

						const edId = nativeWinEditionIdForVm(vm);
						const wpUrl = wallpaperThumbnailUrlForEdition(edId) || wallpaperUrlForEdition(edId);
						if (wpUrl) {
							const wpImg = new Image();
							wpImg.decoding = 'async';
							wpImg.onload = () => {
								if (!canvas.isConnected) return;
								loadedWallpaper = wpImg;
								drawSnapshotPreview();
							};
							wpImg.src = assetUrl(wpUrl);
						}
					});
				} else if (previewUrl) {
					const canvas = document.createElement('canvas');
					canvas.className = 'vibebox-preview-img';
					canvas.style.imageRendering = 'auto';
					canvas.style.display = 'block';
					canvas.style.flex = '0 0 auto';
					canvas.setAttribute('role', 'img');
					canvas.setAttribute('aria-label', `${previewDisplayName} preview`);
					previewBox.appendChild(canvas);

					const img = new Image();
					img.decoding = 'async';
					const drawPreview = (): void => {
						if (!canvas.isConnected || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
						const rect = previewBox.getBoundingClientRect();
						// Subtract 8px padding on each side of .vibebox-preview-box.
						const boxW = rect.width > 24 ? rect.width - 16 : 360;
						const boxH = rect.height > 24 ? rect.height - 16 : 270;
						renderCrispContainPreview(canvas, img, boxW, boxH);
					};
					img.onload = () => {
						if (!canvas.isConnected) return;
						drawPreview();
						if (typeof ResizeObserver !== 'undefined') {
							previewResizeObserver?.disconnect();
							previewResizeObserver = new ResizeObserver(() => {
								drawPreview();
							});
							previewResizeObserver.observe(previewBox);
						}
					};
					img.onerror = () => {
						if (!canvas.isConnected) return;
						const emptyMsg = document.createElement('span');
						emptyMsg.textContent = session ? 'Waiting for video frame...' : 'No preview';
						previewBox.replaceChildren(emptyMsg);
					};
					img.src = previewUrl;
				} else {
					const emptyMsg = document.createElement('span');
					emptyMsg.textContent = session ? 'Waiting for video frame...' : 'No preview';
					previewBox.appendChild(emptyMsg);
				}
				previewCard.append(previewHead, previewBox);
				rightCol.appendChild(previewCard);

				grid.append(leftCol, rightCol);
				pane.appendChild(grid);
				host.appendChild(pane);
			};

			const renderVmSnapshotsTab = (vm: VmConfig, host: HTMLElement): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';

				const session = runningSessions.get(vm.id);
				const snaps = vibeBoxStore.getSnapshots(vm.id);
				if ((!selectedSnapId || !snaps.some((s) => s.id === selectedSnapId)) && snaps.length > 0) {
					selectedSnapId = snaps[0].id;
				}
				const selectedSnap = snaps.find((s) => s.id === selectedSnapId) ?? null;

				const btnRow = new QWidget();
				const btnLayout = new QHBoxLayout();
				btnLayout.setSpacing(6);
				btnRow.setLayout(btnLayout);

				const takeBtn = new QPushButton('Take');
				takeBtn.element.prepend(vbIconEl('snapshot_take_32px.png', 16));
				takeBtn.setEnabled(Boolean(session));
				takeBtn.clicked.connect(() => {
					if (!session) return;
					takeBtn.setEnabled(false);
					void (async () => {
						try {
							const stateBytes = await session.saveState();
							const previewDataUrl = session.captureScreenshot() ?? undefined;
							const snapNum = vibeBoxStore.getSnapshots(vm.id).length + 1;
							const snapId = `snap-${Date.now().toString(36)}`;
							vibeBoxStore.addSnapshot(vm.id, {
								id: snapId,
								name: `Snapshot ${snapNum}`,
								description: `Captured while ${stateLabel(vibeBoxStore.getState(vm.id))}`,
								createdAt: Date.now(),
								engine: vibeDosEngineOf(vm),
								stateBytes,
								previewDataUrl,
							});
							selectedSnapId = snapId;
							statusBar.showMessage(`Saved Snapshot ${snapNum} (${formatBytes(stateBytes.byteLength)}).`);
						} catch (error) {
							statusBar.showMessage(`Snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
						} finally {
							renderRightPane();
						}
					})();
				});

				const activeEngine = vibeDosEngineOf(vm);
				const restoreBtn = new QPushButton('Restore');
				restoreBtn.element.prepend(vbIconEl('snapshot_restore_32px.png', 16));
				const selectedCompatible = selectedSnap
					? isSnapshotCompatibleWithEngine(selectedSnap, activeEngine)
					: false;
				const canRestore = Boolean(
					selectedSnap && selectedCompatible && (selectedSnap.stateBytes || selectedSnap.stateUrl)
				);
				restoreBtn.setEnabled(canRestore);
				if (selectedSnap && !selectedCompatible) {
					restoreBtn.setToolTip(
						`Snapshot was captured for "${selectedSnap.engine ?? 'another backend'}" and cannot be restored on "${vibeDosDisplayEngineInfo(vm).label}".`
					);
				}
				restoreBtn.clicked.connect(() => {
					if (!selectedSnap || !isSnapshotCompatibleWithEngine(selectedSnap, activeEngine)) return;
					vibeBoxStore.clearDiscardedSavedState(vm.id);
					if (selectedSnap.stateBytes) {
						const bytes = selectedSnap.stateBytes;
						if (!session) {
							statusBar.showMessage(`Starting "${vm.name}" from "${selectedSnap.name}"...`);
							startVm(vm.id, { restoreSnapshotBytes: bytes });
							return;
						}
						restoreBtn.setEnabled(false);
						void (async () => {
							try {
								await session.restoreState(bytes.slice(0));
								statusBar.showMessage(`Restored snapshot "${selectedSnap.name}".`);
							} catch (error) {
								statusBar.showMessage(`Restore failed: ${error instanceof Error ? error.message : String(error)}`);
							} finally {
								renderRightPane();
							}
						})();
						return;
					}
					if (selectedSnap.stateUrl) {
						vibeBoxStore.clearSuspendedState(vm.id);
						if (!session) {
							statusBar.showMessage(`Starting "${vm.name}" from "${selectedSnap.name}"...`);
							startVm(vm.id, { cold: false });
							return;
						}
						const url = selectedSnap.stateUrl;
						restoreBtn.setEnabled(false);
						statusBar.showMessage(`Fetching snapshot "${selectedSnap.name}"...`);
						void (async () => {
							try {
								const buf = await fetchCachedSnapshotBytes(url);
								if (!buf) {
									throw new Error('Failed to fetch snapshot image.');
								}
								await session.restoreState(buf);
								statusBar.showMessage(`Restored snapshot "${selectedSnap.name}".`);
							} catch (error) {
								statusBar.showMessage(`Restore failed: ${error instanceof Error ? error.message : String(error)}`);
							} finally {
								renderRightPane();
							}
						})();
					}
				});

				const deleteBtn = new QPushButton('Delete');
				deleteBtn.element.prepend(vbIconEl('snapshot_delete_32px.png', 16));
				deleteBtn.setEnabled(Boolean(selectedSnap && !selectedSnap.builtIn));
				deleteBtn.clicked.connect(() => {
					if (!selectedSnap || selectedSnap.builtIn) return;
					vibeBoxStore.removeSnapshot(vm.id, selectedSnap.id);
					selectedSnapId = null;
					statusBar.showMessage(`Deleted snapshot "${selectedSnap.name}".`);
					renderRightPane();
				});

				btnLayout.addWidget(takeBtn);
				btnLayout.addWidget(restoreBtn);
				btnLayout.addWidget(deleteBtn);
				btnLayout.addStretch();
				pane.appendChild(btnRow.element);

				if (snaps.length === 0) {
					const emptyNote = new QLabel(
						session
							? 'No snapshots yet. Click Take to capture the live machine state.'
							: 'No snapshots yet. Start this virtual machine to take a snapshot.'
					);
					pane.appendChild(emptyNote.element);
				} else {
					for (const snap of snaps) {
						const item = document.createElement('div');
						item.className = 'vibebox-snap-item';
						if (snap.id === selectedSnapId) item.classList.add('vqt-selected');

						if (snap.previewDataUrl) {
							const thumb = document.createElement('canvas');
							thumb.className = 'vibebox-snap-thumb';
							thumb.style.imageRendering = 'auto';
							thumb.style.display = 'block';
							thumb.setAttribute('role', 'img');
							thumb.setAttribute('aria-label', snap.name);
							const snapImg = new Image();
							snapImg.decoding = 'async';
							snapImg.onload = () => {
								if (!thumb.isConnected) return;
								renderCrispContainPreview(thumb, snapImg, 72, 48, '#000000');
							};
							snapImg.src = snap.previewDataUrl;
							item.appendChild(thumb);
						} else {
							const placeholder = document.createElement('div');
							placeholder.className = 'vibebox-snap-thumb';
							item.appendChild(placeholder);
						}

						const info = document.createElement('div');
						info.style.flex = '1 1 auto';
						const title = document.createElement('div');
						title.style.fontWeight = '600';
						title.textContent = snap.name;
						const meta = document.createElement('div');
						meta.style.fontSize = '11px';
						meta.style.opacity = '0.78';
						const dateStr = new Date(snap.createdAt).toLocaleString();
						const sizeStr = snap.stateBytes
							? formatBytes(snap.stateBytes.byteLength)
							: snap.stateUrl
								? (snap.stateUrl.endsWith('.zst') ? 'Zstd v86 state image' : 'Brotli-11 state image')
								: 'Metadata only';
						const engTag = snap.engine ? ` | ${snap.engine}` : '';
						const compatTag = isSnapshotCompatibleWithEngine(snap, activeEngine)
							? ''
							: ` | Incompatible with ${activeEngine}`;
						meta.textContent = `${dateStr} | ${sizeStr}${engTag}${compatTag} | ${snap.description}`;
						info.append(title, meta);
						item.appendChild(info);

						item.addEventListener('click', () => {
							selectedSnapId = snap.id;
							renderRightPane();
						});
						pane.appendChild(item);
					}
				}

				const curState = vibeBoxStore.getState(vm.id);
				const currentStateItem = document.createElement('div');
				currentStateItem.className = 'vibebox-snap-item';
				currentStateItem.style.opacity = '0.88';
				const curText = document.createElement('div');
				curText.textContent = `Current State (${stateLabel(curState)})`;
				curText.style.fontWeight = '600';
				currentStateItem.append(vbIconEl(vbStateIconFile(curState), 16), curText);
				pane.appendChild(currentStateItem);

				host.appendChild(pane);
			};

			const renderVmActivityTab = (vm: VmConfig, host: HTMLElement): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';
				const session = runningSessions.get(vm.id);

				if (!session) {
					const note = new QLabel(
						`"${cleanVmDisplayName(vm.name)}" is currently ${stateLabel(vibeBoxStore.getState(vm.id))}. Start it to view live telemetry.`
					);
					pane.appendChild(note.element);
					host.appendChild(pane);
					return;
				}

				const stats = session.getStats();

				const profileHost = document.createElement('div');
				profileHost.className = 'vibebox-activity-profile-host';
				pane.appendChild(profileHost);

				activityPerfOverlay?.destroy();
				activityPerfOverlay = createPerfOverlay(
					profileHost,
					() => {
						const liveSession = runningSessions.get(vm.id);
						if (!liveSession) return null;
						const s = liveSession.getStats();
						const native = liveSession.getNativeDisplaySize();
						const resolution = `${native.width}x${native.height}`;
						const processes = listLiveWin32Processes();
						const audioActive = vm.audioEnabled && !liveSession.isAudioMuted();
						const stateText = s.paused ? 'Paused' : s.running ? 'Running' : 'Stopped';

						const engineInfo = vibeDosDisplayEngineInfo(vm);
						if (liveSession instanceof VibeNativeWinSession) {
							return {
								hostFps: s.paused ? 0 : liveSession.getHostFps(),
								guestFrames: liveSession.getPaintedFrames(),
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
								engineLabel: engineInfo.label,
								stateLabel: stateText,
								paused: s.paused,
								uptimeMs: s.uptimeMs,
								guestRamMb: s.memoryMb,
								vramMb: vm.vgaMemoryMb,
								cpuCount: s.cpuCount ?? vm.cpuCount ?? 1,
								gpuBackend: 'vibe-win DWM',
								diskReads: 0,
								diskWrites: 0,
								audioActive,
								resolution,
								processes,
							};
						}
						const activeEng =
							liveSession instanceof VibeRustSession ? String(liveSession.getActiveEngine()) : '';
						if (
							liveSession instanceof VibeRustSession &&
							(activeEng === 'rust' || activeEng === 'kvm' || activeEng === 'native')
						) {
							const renderStats = liveSession.getRenderStats() as ReturnType<VibeRustSession['getRenderStats']> & {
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
								guestFrames: liveSession.getPaintedFrames(),
								instructions: liveSession.getInstructionCounter(),
								net: {
									framesFromGuest: s.net.txPackets,
									framesToGuest: s.net.rxPackets,
									bytesFromGuest: s.net.txBytes,
									bytesToGuest: s.net.rxBytes,
									tcpActive: 0,
									relayLatencyMs: 0,
								},
								vmName: cleanVmDisplayName(vm.name),
								engineLabel: engineInfo.label,
								stateLabel: stateText,
								paused: s.paused,
								uptimeMs: s.uptimeMs,
								guestRamMb: s.memoryMb,
								vramMb: vm.vgaMemoryMb,
								cpuCount: s.cpuCount ?? vm.cpuCount ?? 1,
								renderTimeMs: renderStats.paintMs,
								tilesPerFrame: renderStats.tilesPerFrame,
								guestWindows: renderStats.guestWindows,
								gpuBackend: activeEng === 'kvm' ? 'KVM + Tile 2D' : 'Tile 2D',
								diskReads: s.diskReads,
								diskWrites: s.diskWrites,
								streamedBytes: renderStats.streamedBytes,
								audioActive,
								resolution,
								processes: resolvedProcesses,
							};
						}
						const legacyCap = liveSession as {
							getGpuInfo?: () => { backend: string; uploadsPerSec?: number } | null;
							getGuestFrameCounter?: () => number;
							getNetCounters?: () => {
								framesFromGuest: number;
								framesToGuest: number;
								bytesFromGuest: number;
								bytesToGuest: number;
								tcpActive: number;
								relayLatencyMs: number;
							} | null;
						};
						if (legacyCap.getGpuInfo && legacyCap.getGuestFrameCounter && legacyCap.getNetCounters) {
							const gpuInfo = legacyCap.getGpuInfo();
							return {
								hostFps: gpuInfo?.uploadsPerSec ?? null,
								guestFrames: legacyCap.getGuestFrameCounter(),
								instructions: liveSession.getInstructionCounter?.() ?? 0,
								net: legacyCap.getNetCounters(),
								vmName: cleanVmDisplayName(vm.name),
								engineLabel: engineInfo.label,
								stateLabel: stateText,
								paused: s.paused,
								uptimeMs: s.uptimeMs,
								guestRamMb: s.memoryMb,
								vramMb: vm.vgaMemoryMb,
								cpuCount: s.cpuCount ?? vm.cpuCount ?? 1,
								gpuBackend: gpuInfo ? gpuInfo.backend.toUpperCase() : '2D Canvas',
								diskReads: s.diskReads,
								diskWrites: s.diskWrites,
								audioActive,
								resolution,
								processes,
							};
						}
						return {
							hostFps: null,
							guestFrames: 0,
							instructions: liveSession.getInstructionCounter?.() ?? 0,
							vmName: cleanVmDisplayName(vm.name),
							engineLabel: engineInfo.label,
							stateLabel: stateText,
							paused: s.paused,
							uptimeMs: s.uptimeMs,
							guestRamMb: s.memoryMb,
							vramMb: vm.vgaMemoryMb,
							cpuCount: s.cpuCount ?? vm.cpuCount ?? 1,
							diskReads: s.diskReads,
							diskWrites: s.diskWrites,
							audioActive,
							resolution,
							processes,
						};
					},
					{
						vmName: cleanVmDisplayName(vm.name),
						engineLabel: vibeDosDisplayEngineInfo(vm).label,
						embedded: true,
						defaultExpanded: true,
						defaultTab: 'graphs',
					}
				);
				activityPerfOverlay.setEnabled(true);

				const tableCard = document.createElement('div');
				tableCard.className = 'vibebox-table-card';
				const table = document.createElement('table');
				table.className = 'vqt-table';
				table.innerHTML = '<thead><tr><th>Metric</th><th>Value</th></tr></thead>';
				const tbody = document.createElement('tbody');
				const metricRows = new Map<string, HTMLTableCellElement>();
				const readMetrics = (s: ReturnType<typeof session.getStats>): Array<[string, string]> => [
					['State', s.paused ? 'Paused' : s.running ? 'Running' : 'Stopped'],
					['Uptime', formatUptime(s.uptimeMs)],
					['Allocated RAM', `${s.memoryMb} MB`],
					['Disk Reads / Writes', `${s.diskReads} reads / ${s.diskWrites} writes`],
					['Network TX', `${s.net.txPackets} packets (${formatBytes(s.net.txBytes)})`],
					['Network RX', `${s.net.rxPackets} packets (${formatBytes(s.net.rxBytes)})`],
				];
				for (const [k, v] of readMetrics(stats)) {
					const tr = document.createElement('tr');
					const tdK = document.createElement('td');
					tdK.style.fontWeight = '600';
					tdK.textContent = k;
					const tdV = document.createElement('td');
					tdV.textContent = v;
					metricRows.set(k, tdV);
					tr.append(tdK, tdV);
					tbody.appendChild(tr);
				}
				table.appendChild(tbody);
				tableCard.appendChild(table);
				pane.appendChild(tableCard);
				host.appendChild(pane);

				if (activityStatsTimer !== null) {
					window.clearInterval(activityStatsTimer);
					activityStatsTimer = null;
				}
				activityStatsTimer = window.setInterval(() => {
					const liveSession = runningSessions.get(vm.id);
					if (!liveSession || !tbody.isConnected) {
						if (activityStatsTimer !== null) {
							window.clearInterval(activityStatsTimer);
							activityStatsTimer = null;
						}
						return;
					}
					for (const [k, v] of readMetrics(liveSession.getStats())) {
						const cell = metricRows.get(k);
						if (cell && cell.textContent !== v) cell.textContent = v;
					}
				}, 1000);
			};

			const renderVmView = (vm: VmConfig): void => {
				rightPane.replaceChildren();
				const state = vibeBoxStore.getState(vm.id);

				const header = document.createElement('div');
				header.className = 'vibebox-vm-header';

				const left = document.createElement('div');
				left.className = 'vibebox-vm-header-left';
				const osIc = vbIconEl(vbOsIconFile(vm.osFamily, vm.id), 28);
				const title = document.createElement('div');
				title.className = 'vibebox-vm-header-title';
				title.textContent = cleanVmDisplayName(vm.name);
				const stateRow = document.createElement('span');
				stateRow.className = 'vibebox-vm-header-state';
				stateRow.append(vbIconEl(vbStateIconFile(state), 16), document.createTextNode(stateLabel(state)));
				left.append(osIc, title, stateRow);

				const modeTabs = document.createElement('div');
				modeTabs.className = 'vibebox-mode-tabs';
				const modes: Array<{ id: VmSubMode; label: string; iconFile: string }> = [
					{ id: 'details', label: 'Details', iconFile: 'machine_details_manager_16px.png' },
					{ id: 'snapshots', label: 'Snapshots', iconFile: 'snapshot_manager_16px.png' },
					{ id: 'activity', label: 'Activity', iconFile: 'performance_monitor_16px.png' },
				];
				for (const m of modes) {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'vibebox-mode-tab';
					if (vmSubMode === m.id) btn.classList.add('vqt-selected');
					btn.append(vbIconEl(m.iconFile, 14), document.createTextNode(m.label));
					btn.addEventListener('click', () => {
						vmSubMode = m.id;
						renderRightPane();
					});
					modeTabs.appendChild(btn);
				}

				header.append(left, modeTabs);
				rightPane.appendChild(header);

				if (vmSubMode === 'details') renderVmDetailsTab(vm, rightPane);
				else if (vmSubMode === 'snapshots') renderVmSnapshotsTab(vm, rightPane);
				else renderVmActivityTab(vm, rightPane);
			};

			const buildNetworkPortForwardTable = (rules: PortForwardRule[]): HTMLElement => {
				const wrap = document.createElement('div');
				wrap.style.display = 'flex';
				wrap.style.flexDirection = 'column';
				wrap.style.gap = '6px';
				wrap.style.marginTop = '8px';

				const head = document.createElement('div');
				head.style.display = 'flex';
				head.style.alignItems = 'center';
				head.style.justifyContent = 'space-between';
				const lbl = new QLabel('Port Forwarding');
				lbl.element.style.fontWeight = '600';
				const addBtn = new QPushButton('Add Rule');
				head.append(lbl.element, addBtn.element);

				const tableCard = document.createElement('div');
				tableCard.className = 'vibebox-table-card';
				tableCard.style.maxHeight = '140px';
				const table = document.createElement('table');
				table.className = 'vqt-table';
				table.innerHTML =
					'<thead><tr><th>Name</th><th>Protocol</th><th>Host IP</th><th>Host Port</th><th>Guest IP</th><th>Guest Port</th><th></th></tr></thead>';
				const tbody = document.createElement('tbody');
				table.appendChild(tbody);
				tableCard.appendChild(table);

				const renderRows = (): void => {
					tbody.replaceChildren();
					if (rules.length === 0) {
						const tr = document.createElement('tr');
						const td = document.createElement('td');
						td.colSpan = 7;
						td.textContent = 'No port forwarding rules.';
						td.style.opacity = '0.7';
						tr.appendChild(td);
						tbody.appendChild(tr);
						return;
					}
					rules.forEach((rule, idx) => {
						const tr = document.createElement('tr');
						const cell = (val: string, type: 'text' | 'number', onChange: (v: string) => void): HTMLTableCellElement => {
							const td = document.createElement('td');
							const inp = document.createElement('input');
							inp.type = type;
							inp.className = 'vibebox-pf-input';
							inp.value = val;
							inp.addEventListener('input', () => onChange(inp.value));
							td.appendChild(inp);
							return td;
						};

						tr.appendChild(cell(rule.name, 'text', (v) => (rule.name = v)));

						const pTd = document.createElement('td');
						const pSel = document.createElement('select');
						pSel.className = 'vibebox-pf-input';
						for (const p of ['tcp', 'udp'] as const) {
							const opt = document.createElement('option');
							opt.value = p;
							opt.textContent = p.toUpperCase();
							pSel.appendChild(opt);
						}
						pSel.value = rule.protocol;
						pSel.addEventListener('change', () => {
							rule.protocol = pSel.value === 'udp' ? 'udp' : 'tcp';
						});
						pTd.appendChild(pSel);
						tr.appendChild(pTd);

						tr.appendChild(cell(rule.hostIp, 'text', (v) => (rule.hostIp = v)));
						tr.appendChild(cell(String(rule.hostPort), 'number', (v) => (rule.hostPort = Number(v) || 0)));
						tr.appendChild(cell(rule.guestIp, 'text', (v) => (rule.guestIp = v)));
						tr.appendChild(cell(String(rule.guestPort), 'number', (v) => (rule.guestPort = Number(v) || 0)));

						const delTd = document.createElement('td');
						const delBtn = new QPushButton('Remove');
						delBtn.clicked.connect(() => {
							rules.splice(idx, 1);
							renderRows();
						});
						delTd.appendChild(delBtn.element);
						tr.appendChild(delTd);

						tbody.appendChild(tr);
					});
				};

				addBtn.clicked.connect(() => {
					rules.push({
						id: `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
						name: `Rule ${rules.length + 1}`,
						protocol: 'tcp',
						hostIp: '127.0.0.1',
						hostPort: 8080 + rules.length,
						guestIp: '',
						guestPort: 80,
					});
					renderRows();
				});

				renderRows();
				wrap.append(head, tableCard);
				return wrap;
			};

			const renderNetworkManagerView = (): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';

				const tabs = new QTabWidget();

				const buildTabContent = (kind: 'wisp-nat-network' | 'internal'): HTMLElement => {
					const wrap = document.createElement('div');
					wrap.className = 'vibebox-net-layout';

					const nets = vibeBoxStore.getNetworks().filter((n) => n.kind === kind);
					if (kind === netTabKind) {
						if (!selectedNetId || !nets.some((n) => n.id === selectedNetId)) {
							selectedNetId = nets[0]?.id ?? null;
							netDraft = null;
						}
					}

					const btnBar = new QWidget();
					const btnLayout = new QHBoxLayout();
					btnLayout.setSpacing(6);
					btnBar.setLayout(btnLayout);

					const createBtn = new QPushButton('Create');
					createBtn.clicked.connect(() => createNewNetwork(kind));

					const removeBtn = new QPushButton('Remove');
					removeBtn.setEnabled(Boolean(kind === netTabKind && selectedNetId));
					removeBtn.clicked.connect(() => removeSelectedNetwork());

					btnLayout.addWidget(createBtn);
					btnLayout.addWidget(removeBtn);
					btnLayout.addStretch();
					wrap.appendChild(btnBar.element);

					const tableCard = document.createElement('div');
					tableCard.className = 'vibebox-table-card';
					const table = document.createElement('table');
					table.className = 'vqt-table';
					table.innerHTML =
						'<thead><tr><th>Name</th><th>IPv4 Prefix</th><th>DHCP</th><th>Wisp Relay</th><th>Connected VMs</th></tr></thead>';
					const tbody = document.createElement('tbody');
					table.appendChild(tbody);
					tableCard.appendChild(table);

					if (nets.length === 0) {
						const tr = document.createElement('tr');
						const td = document.createElement('td');
						td.colSpan = 5;
						td.textContent = 'No virtual networks configured in this category.';
						td.style.opacity = '0.75';
						tr.appendChild(td);
						tbody.appendChild(tr);
					} else {
						for (const net of nets) {
							const tr = document.createElement('tr');
							tr.style.cursor = 'pointer';
							if (kind === netTabKind && net.id === selectedNetId) {
								tr.classList.add('vqt-selected');
							}

							const liveIds = connectedVmIds(net.name);
							const liveNames = liveIds
								.map((id) => vibeBoxStore.getVm(id)?.name ?? id)
								.join(', ');

							const cols = [
								net.name,
								net.cidr,
								net.dhcp ? 'Enabled' : 'Disabled',
								net.relayUrl || '-',
								liveNames || 'None',
							];
							for (const text of cols) {
								const td = document.createElement('td');
								td.textContent = text;
								tr.appendChild(td);
							}
							tr.addEventListener('click', () => {
								selectedNetId = net.id;
								netDraft = null;
								renderAll();
							});
							tbody.appendChild(tr);
						}
					}
					wrap.appendChild(tableCard);

					if (kind === netTabKind && selectedNetId) {
						const source = vibeBoxStore.getNetwork(selectedNetId);
						if (source) {
							if (!netDraft || netDraft.id !== source.id) {
								netDraft = {
									...source,
									portForwarding: source.portForwarding.map((r) => ({ ...r })),
								};
							}
							const draft = netDraft;

							const propsGroup = new QGroupBox('Network Properties');
							const propsBody = propsGroup.contentElement();
							propsBody.style.display = 'flex';
							propsBody.style.flexDirection = 'column';
							propsBody.style.gap = '8px';

							const formHost = document.createElement('div');
							const form = new QFormLayout();
							form.attachTo(formHost);

							const enCheck = new QCheckBox('Enable Network', draft.enabled);
							enCheck.toggled.connect((v) => {
								draft.enabled = v;
							});
							form.addRow('Status:', enCheck);

							const nameInput = new QLineEdit(draft.name);
							nameInput.textChanged.connect((v) => {
								draft.name = v;
							});
							form.addRow('Name:', nameInput);

							const cidrInput = new QLineEdit(draft.cidr);
							cidrInput.textChanged.connect((v) => {
								draft.cidr = v;
							});
							form.addRow('IPv4 Prefix (CIDR):', cidrInput);

							const gwInput = new QLineEdit(draft.gateway);
							gwInput.textChanged.connect((v) => {
								draft.gateway = v;
							});
							form.addRow('Gateway:', gwInput);

							const dhcpCheck = new QCheckBox('Supports DHCP', draft.dhcp);
							dhcpCheck.toggled.connect((v) => {
								draft.dhcp = v;
							});
							form.addRow('DHCP Server:', dhcpCheck);

							if (kind === 'wisp-nat-network') {
								const relayInput = new QLineEdit(draft.relayUrl || DEFAULT_WISP_RELAY);
								relayInput.textChanged.connect((v) => {
									draft.relayUrl = v;
								});
								form.addRow('Wisp Relay URL:', relayInput);
							}

							propsBody.appendChild(formHost);

							if (kind === 'wisp-nat-network') {
								propsBody.appendChild(buildNetworkPortForwardTable(draft.portForwarding));
							}

							const actionBar = document.createElement('div');
							actionBar.style.display = 'flex';
							actionBar.style.justifyContent = 'flex-end';
							actionBar.style.gap = '8px';

							const applyBtn = new QPushButton('Apply');
							applyBtn.setDefault(true);
							applyBtn.clicked.connect(() => {
								if (!draft.name.trim()) draft.name = 'UnnamedNet';
								vibeBoxStore.upsertNetwork(draft);
								netDraft = null;
								statusBar.showMessage(`Saved network "${draft.name}".`);
								renderAll();
							});

							const resetBtn = new QPushButton('Reset');
							resetBtn.clicked.connect(() => {
								netDraft = null;
								renderRightPane();
							});

							actionBar.append(applyBtn.element, resetBtn.element);
							propsBody.appendChild(actionBar);
							wrap.appendChild(propsGroup.element);
						}
					}

					return wrap;
				};

				tabs.addTab(buildTabContent('wisp-nat-network'), 'Wisp NAT Networks');
				tabs.addTab(buildTabContent('internal'), 'Internal Networks (LAN)');
				tabs.setCurrentIndex(netTabKind === 'wisp-nat-network' ? 0 : 1);
				tabs.currentChanged.connect((idx) => {
					netTabKind = idx === 0 ? 'wisp-nat-network' : 'internal';
					selectedNetId = null;
					netDraft = null;
					renderAll();
				});

				pane.appendChild(tabs.element);
				rightPane.replaceChildren(pane);
			};

			const renderMediaManagerView = (): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';

				const titleRow = document.createElement('div');
				titleRow.style.display = 'flex';
				titleRow.style.alignItems = 'center';
				titleRow.style.gap = '8px';
				titleRow.style.fontWeight = '700';
				titleRow.style.fontSize = '14px';
				titleRow.append(vbIconEl('media_manager_32px.png', 22), document.createTextNode('Virtual Media Manager'));

				const tableCard = document.createElement('div');
				tableCard.className = 'vibebox-table-card';
				const table = document.createElement('table');
				table.className = 'vqt-table';
				table.innerHTML =
					'<thead><tr><th>Name</th><th>Type</th><th>Source</th><th>Size</th><th>Attached To</th></tr></thead>';
				const tbody = document.createElement('tbody');
				table.appendChild(tbody);
				tableCard.appendChild(table);

				interface MediaRow {
					key: string;
					name: string;
					type: string;
					source: string;
					size?: number;
					vms: string[];
				}

				const mediaMap = new Map<string, MediaRow>();
				const kindLabel = (k: 'hda' | 'cdrom' | 'fda'): string =>
					k === 'hda' ? 'Hard Disk' : k === 'cdrom' ? 'Optical' : 'Floppy';
				const srcLabel = (s: string): string =>
					s === 'preset' ? 'Preset' : s === 'remote' ? 'Streamed' : s === 'upload' ? 'Uploaded' : 'None';

				for (const vm of vibeBoxStore.getVms()) {
					for (const slotKey of ['hda', 'cdrom', 'fda'] as const) {
						const slot = vm.storage[slotKey];
						if (!slot || slot.source === 'none') continue;
						const key = `${slot.source}:${slot.uploadId ?? slot.url ?? slot.image ?? slot.label}`;
						const existing = mediaMap.get(key);
						if (existing) {
							if (!existing.vms.includes(vm.name)) existing.vms.push(vm.name);
						} else {
							mediaMap.set(key, {
								key,
								name: slot.label,
								type: kindLabel(slotKey),
								source: srcLabel(slot.source),
								size: slot.size,
								vms: [vm.name],
							});
						}
					}
				}

				for (const [uploadId, file] of vibeBoxStore.uploadedFiles) {
					const key = `upload:${uploadId}`;
					if (!mediaMap.has(key)) {
						mediaMap.set(key, {
							key,
							name: file.name,
							type: file.name.toLowerCase().endsWith('.iso') ? 'Optical' : 'Disk Image',
							source: 'Uploaded',
							size: file.buffer.byteLength,
							vms: ['Not attached'],
						});
					}
				}

				for (const row of mediaMap.values()) {
					const tr = document.createElement('tr');
					const cols = [row.name, row.type, row.source, formatBytes(row.size), row.vms.join(', ')];
					for (const text of cols) {
						const td = document.createElement('td');
						td.textContent = text;
						tr.appendChild(td);
					}
					tbody.appendChild(tr);
				}

				pane.append(titleRow, tableCard);
				rightPane.replaceChildren(pane);
			};

			const renderGlobalActivityView = (): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';

				const titleRow = document.createElement('div');
				titleRow.style.display = 'flex';
				titleRow.style.alignItems = 'center';
				titleRow.style.gap = '8px';
				titleRow.style.fontWeight = '700';
				titleRow.style.fontSize = '14px';
				titleRow.append(
					vbIconEl('performance_monitor_32px.png', 22),
					document.createTextNode('VM Activity Overview (updates every 1s)')
				);

				const tableCard = document.createElement('div');
				tableCard.className = 'vibebox-table-card';
				const table = document.createElement('table');
				table.className = 'vqt-table';
				table.innerHTML =
					'<thead><tr><th>Machine</th><th>State</th><th>Uptime</th><th>RAM</th><th>Disk I/O (R / W)</th><th>Net TX</th><th>Net RX</th></tr></thead>';
				const tbody = document.createElement('tbody');
				table.appendChild(tbody);
				tableCard.appendChild(table);

				const activeSessions = [...runningSessions.entries()].filter(([vmId]) => {
					const st = vibeBoxStore.getState(vmId);
					return st === 'running' || st === 'paused';
				});
				if (activeSessions.length === 0) {
					const tr = document.createElement('tr');
					const td = document.createElement('td');
					td.colSpan = 7;
					td.textContent = 'No virtual machines are currently running.';
					td.style.opacity = '0.75';
					tr.appendChild(td);
					tbody.appendChild(tr);
				} else {
					for (const [vmId, session] of activeSessions) {
						const stats = session.getStats();
						const vmName = cleanVmDisplayName(vibeBoxStore.getVm(vmId)?.name ?? session.config.name);
						const tr = document.createElement('tr');
						const cols = [
							vmName,
							stats.paused ? 'Paused' : stats.running ? 'Running' : 'Stopped',
							formatUptime(stats.uptimeMs),
							`${stats.memoryMb} MB`,
							`${stats.diskReads} / ${stats.diskWrites}`,
							`${stats.net.txPackets} pkts (${formatBytes(stats.net.txBytes)})`,
							`${stats.net.rxPackets} pkts (${formatBytes(stats.net.rxBytes)})`,
						];
						for (const text of cols) {
							const td = document.createElement('td');
							td.textContent = text;
							tr.appendChild(td);
						}
						tbody.appendChild(tr);
					}
				}

				pane.append(titleRow, tableCard);
				rightPane.replaceChildren(pane);
			};

			const renderRightPane = (): void => {
				if (previewResizeObserver) {
					previewResizeObserver.disconnect();
					previewResizeObserver = null;
				}
				if (activityPerfOverlay) {
					activityPerfOverlay.destroy();
					activityPerfOverlay = null;
				}
				if (activityStatsTimer !== null) {
					window.clearInterval(activityStatsTimer);
					activityStatsTimer = null;
				}
				if (activeTool === 'welcome') {
					renderWelcomeView();
					return;
				}
				if (activeTool === 'network') {
					renderNetworkManagerView();
					return;
				}
				if (activeTool === 'media') {
					renderMediaManagerView();
					return;
				}
				if (activeTool === 'activity') {
					renderGlobalActivityView();
					return;
				}
				const vm = selectedVm();
				if (vm) {
					renderVmView(vm);
				} else {
					activeTool = 'welcome';
					renderWelcomeView();
				}
			};

			const getActiveRunningSessions = () =>
				[...runningSessions.entries()].filter(([vmId]) => {
					const st = vibeBoxStore.getState(vmId);
					return st === 'running' || st === 'paused';
				});

			const updateStatusBar = (): void => {
				const msg = (text: string): void => statusBar.showMessage(text);
				const totalVms = vibeBoxStore.getVms().length;
				const runningCount = getActiveRunningSessions().length;
				const vm = selectedVm();
				if (activeTool === 'network') {
					msg(`Network Manager | ${vibeBoxStore.getNetworks().length} virtual networks`);
				} else if (activeTool === 'media') {
					msg(`Virtual Media Manager | ${totalVms} VMs`);
				} else if (activeTool === 'activity') {
					msg(`VM Activity Overview | ${runningCount} running / ${totalVms} total VMs`);
				} else if (vm) {
					msg(
						`${cleanVmDisplayName(vm.name)} (${stateLabel(vibeBoxStore.getState(vm.id))}) | ${runningCount} running / ${totalVms} total VMs`
					);
				} else {
					msg(`vibeBox Ready | ${runningCount} running / ${totalVms} total VMs`);
				}
			};

			let rendering = false;
			const renderAll = (): void => {
				if (rendering) return;
				rendering = true;
				try {
					renderToolbar();
					renderVmList();
					renderRightPane();
					updateStatusBar();
				} finally {
					rendering = false;
				}
			};

			mainWin.setMenuBar(menubar.element);
			mainWin.setToolBar(toolbar);

			mainWin.setCentralWidget(splitter);
			mainWin.setStatusBar(statusBar);

			w.content.replaceChildren(mainWin.element);
			renderAll();

			const unsubscribe = vibeBoxStore.subscribe(() => {
				renderAll();
			});

			const telemetryTimer = window.setInterval(() => {
				if (activeTool === 'activity' || (activeTool === null && vmSubMode === 'activity')) {
					renderRightPane();
					updateStatusBar();
				}
			}, 1000);

			if (options?.autoStartVmId) {
				selectedVmId = options.autoStartVmId;
				activeTool = null;
				renderAll();
				startVm(options.autoStartVmId);
			} else if (selectedVmId) {
				scheduleSnapshotPrefetch(selectedVm());
			}

			return () => {
				if (snapshotPrefetchTimer !== null) {
					window.clearTimeout(snapshotPrefetchTimer);
					snapshotPrefetchTimer = null;
				}
				if (previewResizeObserver) {
					previewResizeObserver.disconnect();
					previewResizeObserver = null;
				}
				if (activityPerfOverlay) {
					activityPerfOverlay.destroy();
					activityPerfOverlay = null;
				}
				if (activityStatsTimer !== null) {
					window.clearInterval(activityStatsTimer);
					activityStatsTimer = null;
				}
				unsubscribe();
				window.clearInterval(telemetryTimer);
				childDialogs.closeAll();
				dismissContextMenu();
				document.removeEventListener('pointerdown', onDocPointerDown);
				document.removeEventListener('keydown', onDocKeyDown);
				window.removeEventListener('keydown', onManagerKeyDown, true);
				menubar.dispose();
			};
		},
	});

	return win;
}
