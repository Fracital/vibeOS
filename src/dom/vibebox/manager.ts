// vibeBox Manager: 1:1 VirtualBox Manager built on vqt (QMainWindow, QToolBar, QSplitter, QStatusBar).
import { iconUrl, type DesktopAPI, type DesktopWindow } from '../types';
import { createGtkMenubar } from '../gtkMenubar';
import {
	QAction,
	QCheckBox,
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
	vboxIcon,
	vibeBoxStore,
	type PortForwardRule,
	type VirtualNetwork,
	type VmConfig,
	type VmState,
} from './model';
import { connectedVmIds } from './network';
import { runningSessions } from './v86Bridge';
import { openVmSettings } from './settings';
import { openNewVmWizard } from './wizard';

export interface VibeBoxManagerOptions {
	selectVmId?: string;
	autoStartVmId?: string;
	startVm: (api: DesktopAPI, vmId: string) => void;
	showVm: (vmId: string) => boolean;
}

type GlobalTool = 'welcome' | 'media' | 'network' | 'activity';
type VmSubMode = 'details' | 'snapshots' | 'activity';

const MANAGER_STYLE_ID = 'vibebox-manager-styles';

function ensureManagerStyles(): void {
	if (document.getElementById(MANAGER_STYLE_ID)) return;
	const style = document.createElement('style');
	style.id = MANAGER_STYLE_ID;
	style.textContent = `
.vibebox-left-pane {
	display: flex;
	flex-direction: column;
	background: var(--gtk-base, #ffffff);
	overflow: hidden;
	min-width: 180px;
}
.vibebox-tools-header {
	padding: 6px 8px 4px;
	font-size: 11px;
	font-weight: 600;
	text-transform: uppercase;
	letter-spacing: 0.04em;
	opacity: 0.72;
	background: var(--gtk-bg, #f6f5f4);
	border-bottom: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.24));
}
.vibebox-tools-bar {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 3px;
	padding: 5px 6px;
	border-bottom: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.28));
	background: var(--gtk-bg, #f6f5f4);
}
.vibebox-tool-btn {
	display: flex;
	align-items: center;
	gap: 6px;
	padding: 4px 7px;
	border: 1px solid transparent;
	border-radius: 3px;
	background: transparent;
	color: inherit;
	font: inherit;
	font-size: 11px;
	cursor: pointer;
	text-align: left;
}
.vibebox-tool-btn:hover {
	background: rgba(128, 128, 128, 0.14);
}
.vibebox-tool-btn.vqt-selected {
	background: var(--gtk-selected-bg, #3584e4);
	color: #ffffff;
}
.vibebox-search-wrap {
	padding: 6px;
	border-bottom: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.24));
	background: var(--gtk-base, #ffffff);
}
.vibebox-search-wrap .vqt-lineedit {
	width: 100%;
}
.vibebox-vm-list {
	flex: 1 1 auto;
	min-height: 0;
	overflow-y: auto;
	user-select: none;
}
.vibebox-group-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 5px 8px;
	font-size: 11px;
	font-weight: 600;
	background: var(--gtk-bg, #f6f5f4);
	border-bottom: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.22));
	cursor: pointer;
}
.vibebox-vm-row {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 6px 10px;
	border-bottom: 1px solid rgba(128, 128, 128, 0.12);
	cursor: pointer;
}
.vibebox-vm-row:hover {
	background: rgba(128, 128, 128, 0.1);
}
.vibebox-vm-row.vqt-selected {
	background: var(--gtk-selected-bg, #3584e4);
	color: #ffffff;
}
.vibebox-vm-icon {
	display: inline-flex;
	flex-shrink: 0;
}
.vibebox-vm-meta {
	min-width: 0;
	flex: 1 1 auto;
	display: flex;
	flex-direction: column;
	gap: 2px;
}
.vibebox-vm-name {
	font-weight: 600;
	font-size: 12px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.vibebox-vm-state {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	font-size: 11px;
	opacity: 0.85;
}
.vibebox-right-pane {
	display: flex;
	flex-direction: column;
	background: var(--gtk-bg, #f6f5f4);
	overflow: hidden;
	min-width: 0;
	min-height: 0;
}
.vibebox-scroll-pane {
	flex: 1 1 auto;
	min-height: 0;
	overflow-y: auto;
	padding: 12px;
	display: flex;
	flex-direction: column;
	gap: 10px;
}
.vibebox-welcome-hero {
	display: flex;
	align-items: center;
	gap: 14px;
	padding: 16px;
	background: var(--gtk-base, #ffffff);
	border: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.28));
	border-radius: 5px;
}
.vibebox-welcome-logo {
	width: 48px;
	height: 48px;
	object-fit: contain;
	flex-shrink: 0;
}
.vibebox-welcome-title {
	font-size: 18px;
	font-weight: 700;
}
.vibebox-welcome-sub {
	font-size: 12px;
	opacity: 0.8;
	margin-top: 2px;
}
.vibebox-tile-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
	gap: 10px;
}
.vibebox-tile {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: 6px;
	padding: 12px;
	background: var(--gtk-base, #ffffff);
	border: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.28));
	border-radius: 5px;
	cursor: pointer;
	color: inherit;
	font: inherit;
	text-align: left;
}
.vibebox-tile:hover {
	border-color: var(--gtk-selected-bg, #3584e4);
	background: rgba(53, 132, 228, 0.06);
}
.vibebox-tile-title {
	font-weight: 600;
	font-size: 12px;
}
.vibebox-tile-desc {
	font-size: 11px;
	opacity: 0.78;
}
.vibebox-vm-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	padding: 8px 12px;
	background: var(--gtk-base, #ffffff);
	border-bottom: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.28));
	flex-shrink: 0;
}
.vibebox-vm-header-left {
	display: flex;
	align-items: center;
	gap: 10px;
	min-width: 0;
}
.vibebox-vm-header-title {
	font-size: 15px;
	font-weight: 700;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.vibebox-badge {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	padding: 2px 7px;
	border-radius: 10px;
	font-size: 11px;
	font-weight: 600;
	background: rgba(128, 128, 128, 0.14);
}
.vibebox-badge.state-running {
	background: rgba(35, 150, 72, 0.16);
	color: #1c7c3b;
}
.vibebox-badge.state-paused {
	background: rgba(212, 136, 6, 0.16);
	color: #9a6304;
}
.vibebox-badge.state-saved {
	background: rgba(30, 107, 184, 0.16);
	color: #195694;
}
.vibebox-badge.state-aborted {
	background: rgba(207, 46, 46, 0.16);
	color: #a61f1f;
}
.vibebox-mode-tabs {
	display: flex;
	gap: 4px;
	flex-shrink: 0;
}
.vibebox-mode-tab {
	padding: 4px 10px;
	border: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.34));
	border-radius: 3px;
	background: transparent;
	color: inherit;
	font: inherit;
	font-size: 11px;
	cursor: pointer;
}
.vibebox-mode-tab.vqt-selected {
	background: var(--gtk-selected-bg, #3584e4);
	border-color: var(--gtk-selected-bg, #3584e4);
	color: #ffffff;
}
.vibebox-details-grid {
	display: grid;
	grid-template-columns: minmax(0, 1fr) 230px;
	gap: 10px;
	align-items: start;
}
@media (max-width: 780px) {
	.vibebox-details-grid {
		grid-template-columns: minmax(0, 1fr);
	}
}
.vibebox-details-col {
	display: flex;
	flex-direction: column;
	gap: 8px;
	min-width: 0;
}
.vibebox-card {
	background: var(--gtk-base, #ffffff);
	border: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.28));
	border-radius: 4px;
	overflow: hidden;
}
.vibebox-card-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 6px;
	padding: 5px 9px;
	background: var(--gtk-bg, #f6f5f4);
	border-bottom: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.22));
	font-weight: 600;
	font-size: 12px;
}
.vibebox-card-title-btn {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	border: none;
	background: transparent;
	color: inherit;
	font: inherit;
	font-weight: 600;
	cursor: pointer;
	padding: 0;
	text-align: left;
}
.vibebox-card-title-btn:hover {
	color: var(--gtk-selected-bg, #3584e4);
	text-decoration: underline;
}
.vibebox-card-toggle {
	border: none;
	background: transparent;
	color: inherit;
	cursor: pointer;
	font-size: 11px;
	opacity: 0.7;
	padding: 0 4px;
}
.vibebox-card-body {
	padding: 7px 10px;
	display: grid;
	grid-template-columns: max-content minmax(0, 1fr);
	gap: 4px 12px;
	font-size: 11.5px;
}
.vibebox-card-key {
	opacity: 0.74;
	font-weight: 600;
}
.vibebox-card-val {
	overflow-wrap: anywhere;
}
.vibebox-preview-box {
	padding: 8px;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	min-height: 150px;
	background: #14181e;
	color: #a9b4c2;
	font-size: 11px;
	text-align: center;
}
.vibebox-preview-img {
	width: 100%;
	height: auto;
	max-height: 170px;
	object-fit: contain;
	border-radius: 2px;
	image-rendering: pixelated;
}
.vibebox-snap-item {
	display: flex;
	align-items: center;
	gap: 10px;
	padding: 8px 10px;
	background: var(--gtk-base, #ffffff);
	border: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.26));
	border-radius: 4px;
	cursor: pointer;
}
.vibebox-snap-item.vqt-selected {
	border-color: var(--gtk-selected-bg, #3584e4);
	background: rgba(53, 132, 228, 0.1);
}
.vibebox-snap-thumb {
	width: 72px;
	height: 48px;
	object-fit: contain;
	background: #14181e;
	border-radius: 2px;
	flex-shrink: 0;
}
.vibebox-ctx-menu {
	position: fixed;
	z-index: 99999;
	min-width: 165px;
	padding: 4px;
	background: var(--gtk-base, #ffffff);
	color: var(--gtk-fg, #2e3436);
	border: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.4));
	border-radius: 4px;
	box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
	display: flex;
	flex-direction: column;
	gap: 1px;
	font-size: 12px;
}
.vibebox-ctx-item {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 5px 10px;
	border: none;
	border-radius: 3px;
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: left;
	cursor: pointer;
}
.vibebox-ctx-item:hover:not(:disabled) {
	background: var(--gtk-selected-bg, #3584e4);
	color: #ffffff;
}
.vibebox-ctx-item:disabled {
	opacity: 0.42;
	cursor: default;
}
.vibebox-ctx-sep {
	height: 1px;
	margin: 3px 4px;
	background: var(--gtk-borders, rgba(128, 128, 128, 0.28));
}
.vibebox-table-card {
	background: var(--gtk-base, #ffffff);
	border: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.28));
	border-radius: 4px;
	overflow: auto;
}
.vibebox-net-layout {
	display: flex;
	flex-direction: column;
	gap: 10px;
	flex: 1 1 auto;
	min-height: 0;
	overflow-y: auto;
}
.vibebox-pf-input {
	width: 100%;
	min-width: 54px;
	padding: 2px 4px;
	border: 1px solid var(--gtk-borders, rgba(128, 128, 128, 0.35));
	border-radius: 2px;
	background: var(--gtk-base, #ffffff);
	color: inherit;
	font: inherit;
	font-size: 11px;
	box-sizing: border-box;
}
`;
	document.head.appendChild(style);
}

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

function openPreferencesDialog(api: DesktopAPI, parentWindow: DesktopWindow): void {
	const win = api.openWindow({
		title: 'vibeBox Preferences',
		icon: 'apps/24/bash.png',
		width: 440,
		height: 260,
		resizable: false,
		position: 'center',
		render: (w) => {
			const root = new QWidget();
			const layout = new QVBoxLayout();
			layout.setSpacing(10);
			layout.setContentsMargins(12, 12, 12, 12);
			root.setLayout(layout);

			const group = new QGroupBox('General Settings');
			const form = new QFormLayout();
			group.setLayout(form);

			const relayLabel = new QLabel(DEFAULT_WISP_RELAY);
			const vmCount = new QLabel(String(vibeBoxStore.getVms().length));
			const netCount = new QLabel(String(vibeBoxStore.getNetworks().length));
			const uploads = new QLabel(String(vibeBoxStore.uploadedFiles.size));

			form.addRow('Default Wisp Relay:', relayLabel);
			form.addRow('Registered VMs:', vmCount);
			form.addRow('Virtual Networks:', netCount);
			form.addRow('Session Uploads:', uploads);

			layout.addWidget(group);
			layout.addStretch();

			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const closeBtn = new QPushButton('Close');
			closeBtn.setDefault(true);
			closeBtn.clicked.connect(() => w.close());
			footer.appendChild(closeBtn.element);
			layout.addElement(footer);

			w.content.replaceChildren(root.element);
		},
	});
	win.setTransientFor(parentWindow);
	win.setModal(true);
}

function openAboutDialog(api: DesktopAPI, parentWindow: DesktopWindow): void {
	const win = api.openWindow({
		title: 'About vibeBox',
		icon: 'apps/24/bash.png',
		width: 420,
		height: 240,
		resizable: false,
		position: 'center',
		render: (w) => {
			const root = new QWidget();
			const layout = new QVBoxLayout();
			layout.setSpacing(10);
			layout.setContentsMargins(16, 16, 16, 12);
			root.setLayout(layout);

			const header = document.createElement('div');
			header.style.display = 'flex';
			header.style.alignItems = 'center';
			header.style.gap = '12px';

			const logo = document.createElement('img');
			logo.src = iconUrl('apps/24/bash.png');
			logo.alt = '';
			logo.style.width = '40px';
			logo.style.height = '40px';

			const info = document.createElement('div');
			const title = document.createElement('div');
			title.style.fontWeight = '700';
			title.style.fontSize = '15px';
			title.textContent = 'vibeBox Virtual Machine Manager';
			const sub = document.createElement('div');
			sub.style.fontSize = '11.5px';
			sub.style.opacity = '0.8';
			sub.textContent = 'x86 virtualization powered by v86, Wisp relay, and L2 virtual LAN.';
			info.append(title, sub);
			header.append(logo, info);

			const desc = new QLabel(
				'Manage multiple concurrent DOS, Windows, KolibriOS, and Linux virtual machines with snapshots, virtual networks, and live telemetry.'
			);
			desc.setWordWrap(true);

			layout.addElement(header);
			layout.addWidget(desc);
			layout.addStretch();

			const footer = document.createElement('div');
			footer.className = 'vqt-dialog-footer';
			const okBtn = new QPushButton('OK');
			okBtn.setDefault(true);
			okBtn.clicked.connect(() => w.close());
			footer.appendChild(okBtn.element);
			layout.addElement(footer);

			w.content.replaceChildren(root.element);
		},
	});
	win.setTransientFor(parentWindow);
	win.setModal(true);
}

export function openVibeBoxManager(api: DesktopAPI, options?: VibeBoxManagerOptions): DesktopWindow {
	ensureManagerStyles();

	const startVm = (vmId: string): void => {
		if (options?.showVm(vmId)) return;
		options?.startVm(api, vmId);
	};

	const win = api.openWindow({
		appId: 'emulator',
		title: 'vibeBox Manager',
		icon: 'apps/24/bash.png',
		width: 940,
		height: 610,
		minWidth: 640,
		minHeight: 420,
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
			document.addEventListener('pointerdown', onDocPointerDown);
			document.addEventListener('keydown', onDocKeyDown);

			const mainWin = new QMainWindow();
			const toolbar = new QToolBar();
			toolbar.setToolButtonStyle(Qt.ToolButtonTextUnderIcon);
			const statusBar = new QStatusBar();

			const splitter = new QSplitter(Qt.Horizontal);
			const leftPane = document.createElement('div');
			leftPane.className = 'vibebox-left-pane';
			const rightPane = document.createElement('div');
			rightPane.className = 'vibebox-right-pane';
			splitter.addWidget(leftPane, 255);
			splitter.addWidget(rightPane);

			const selectedVm = (): VmConfig | undefined =>
				selectedVmId ? vibeBoxStore.getVm(selectedVmId) : undefined;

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

			const handleRemoveVm = (vmId: string): void => {
				const vm = vibeBoxStore.getVm(vmId);
				if (!vm) return;
				if (runningSessions.has(vmId)) {
					statusBar.showMessage(`Power off "${vm.name}" before removing it.`);
					return;
				}
				vibeBoxStore.removeVm(vmId);
				if (selectedVmId === vmId) {
					selectedVmId = null;
					activeTool = 'welcome';
				}
				statusBar.showMessage(`Removed "${vm.name}".`);
				renderAll();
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

			const handleDiscardVm = (vmId: string): void => {
				const session = runningSessions.get(vmId);
				if (session) {
					void session.destroy();
					statusBar.showMessage('Powered off virtual machine.');
					return;
				}
				const state = vibeBoxStore.getState(vmId);
				if (state !== 'powered-off') {
					vibeBoxStore.setState(vmId, 'powered-off');
					statusBar.showMessage('Discarded saved machine state.');
				}
			};

			// GTK Menubar
			const menubar = createGtkMenubar(
				[
					{
						label: '_File',
						rows: () => [
							{
								label: '_Preferences...',
								activate: () => openPreferencesDialog(api, w),
							},
							{
								label: '_Network Manager',
								activate: () => {
									activeTool = 'network';
									renderAll();
								},
							},
							{
								label: '_Media Manager',
								activate: () => {
									activeTool = 'media';
									renderAll();
								},
							},
							'separator',
							{
								label: '_Reset Default VMs',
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
								label: '_Close',
								activate: () => w.close(),
							},
						],
					},
					{
						label: '_Machine',
						rows: () => {
							const vm = selectedVm();
							const session = vm ? runningSessions.get(vm.id) : undefined;
							const isRunning = Boolean(session);
							const isPaused = Boolean(session?.isPaused());
							return [
								{
									label: '_New...',
									activate: () =>
										openNewVmWizard(api, w, (newId) => {
											selectedVmId = newId;
											activeTool = null;
											vmSubMode = 'details';
											renderAll();
										}),
								},
								{
									label: '_Settings...',
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) openVmSettings(api, vm.id, 'general', w);
									},
								},
								{
									label: '_Clone...',
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) handleCloneVm(vm.id);
									},
								},
								{
									label: '_Remove...',
									sensitive: Boolean(vm && !isRunning),
									activate: () => {
										if (vm) handleRemoveVm(vm.id);
									},
								},
								'separator',
								{
									label: isRunning ? '_Show' : '_Start',
									sensitive: Boolean(vm),
									activate: () => {
										if (vm) startVm(vm.id);
									},
								},
								{
									label: isPaused ? 'Resu_me' : '_Pause',
									sensitive: isRunning,
									activate: () => {
										if (!session) return;
										if (session.isPaused()) session.resume();
										else void session.pause();
									},
								},
								{
									label: 'R_eset',
									sensitive: isRunning,
									activate: () => session?.reset(),
								},
								{
									label: 'Power _Off',
									sensitive: isRunning,
									activate: () => {
										if (session) void session.destroy();
									},
								},
							];
						},
					},
					{
						label: '_Help',
						rows: () => [
							{
								label: '_About vibeBox...',
								activate: () => openAboutDialog(api, w),
							},
						],
					},
				],
				{ label: 'vibeBox Manager Menubar' }
			);

			// Toolbar builder (context-sensitive)
			const renderToolbar = (): void => {
				toolbar.clear();
				const newAction = new QAction('New', vboxIcon('new', 32));
				newAction.setToolTip('Create a new virtual machine');
				newAction.triggered.connect(() =>
					openNewVmWizard(api, w, (newId) => {
						selectedVmId = newId;
						activeTool = null;
						vmSubMode = 'details';
						renderAll();
					})
				);

				if (activeTool === 'network') {
					const createNetAction = new QAction('Create', vboxIcon('add', 32));
					createNetAction.setToolTip('Create a new virtual network');
					createNetAction.triggered.connect(() => createNewNetwork(netTabKind));

					const removeNetAction = new QAction('Remove', vboxIcon('delete', 32));
					removeNetAction.setToolTip('Remove selected virtual network');
					removeNetAction.setEnabled(Boolean(selectedNetId));
					removeNetAction.triggered.connect(() => removeSelectedNetwork());

					toolbar.addAction(createNetAction);
					toolbar.addAction(removeNetAction);
					toolbar.addSeparator();
					toolbar.addAction(newAction);
					return;
				}

				const vm = selectedVm();
				const isRunning = Boolean(vm && runningSessions.has(vm.id));
				const state = vm ? vibeBoxStore.getState(vm.id) : 'powered-off';

				const settingsAction = new QAction('Settings', vboxIcon('settings', 32));
				settingsAction.setToolTip('Configure selected virtual machine');
				settingsAction.setEnabled(Boolean(vm));
				settingsAction.triggered.connect(() => {
					if (vm) openVmSettings(api, vm.id, 'general', w);
				});

				const discardAction = new QAction('Discard', vboxIcon('discard', 32));
				discardAction.setToolTip(isRunning ? 'Power off running machine' : 'Discard saved state');
				discardAction.setEnabled(Boolean(vm && (isRunning || state !== 'powered-off')));
				discardAction.triggered.connect(() => {
					if (vm) handleDiscardVm(vm.id);
				});

				const startAction = new QAction(
					isRunning ? 'Show' : 'Start',
					vboxIcon(isRunning ? 'show' : 'start', 32)
				);
				startAction.setToolTip(isRunning ? 'Focus running VM window' : 'Start virtual machine');
				startAction.setEnabled(Boolean(vm));
				startAction.triggered.connect(() => {
					if (vm) startVm(vm.id);
				});

				toolbar.addAction(newAction);
				toolbar.addAction(settingsAction);
				toolbar.addAction(discardAction);
				toolbar.addAction(startAction);
			};

			// Left Pane static structure: Tools bar + Search input + VM list container
			const toolsHeader = document.createElement('div');
			toolsHeader.className = 'vibebox-tools-header';
			toolsHeader.textContent = 'Tools';

			const toolsBar = document.createElement('div');
			toolsBar.className = 'vibebox-tools-bar';

			const toolDefs: Array<{ id: GlobalTool; label: string; icon: string }> = [
				{ id: 'welcome', label: 'Welcome', icon: 'welcome' },
				{ id: 'media', label: 'Media', icon: 'media' },
				{ id: 'network', label: 'Network', icon: 'network' },
				{ id: 'activity', label: 'Activity', icon: 'activity' },
			];

			const toolButtons = new Map<GlobalTool, HTMLButtonElement>();
			for (const def of toolDefs) {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vibebox-tool-btn';
				const ic = document.createElement('span');
				ic.style.display = 'inline-flex';
				ic.innerHTML = vboxIcon(def.icon, 16);
				const lbl = document.createElement('span');
				lbl.textContent = def.label;
				btn.append(ic, lbl);
				btn.addEventListener('click', () => {
					activeTool = def.id;
					renderAll();
				});
				toolButtons.set(def.id, btn);
				toolsBar.appendChild(btn);
			}

			const searchWrap = document.createElement('div');
			searchWrap.className = 'vibebox-search-wrap';
			const searchInput = new QLineEdit();
			searchInput.setPlaceholderText('Search virtual machines...');
			searchInput.textChanged.connect((text) => {
				searchQuery = text.trim().toLowerCase();
				renderVmList();
			});
			searchWrap.appendChild(searchInput.element);

			const vmListEl = document.createElement('div');
			vmListEl.className = 'vibebox-vm-list';

			leftPane.append(toolsHeader, toolsBar, searchWrap, vmListEl);

			const showVmContextMenu = (vm: VmConfig, clientX: number, clientY: number): void => {
				dismissContextMenu();
				const menu = document.createElement('div');
				menu.className = 'vibebox-ctx-menu';
				const session = runningSessions.get(vm.id);
				const isRunning = Boolean(session);
				const isPaused = Boolean(session?.isPaused());

				const addItem = (label: string, iconName: string, enabled: boolean, onClick: () => void): void => {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'vibebox-ctx-item';
					btn.disabled = !enabled;
					const ic = document.createElement('span');
					ic.style.display = 'inline-flex';
					ic.innerHTML = vboxIcon(iconName, 14);
					const lbl = document.createElement('span');
					lbl.textContent = label;
					btn.append(ic, lbl);
					btn.addEventListener('click', () => {
						dismissContextMenu();
						onClick();
					});
					menu.appendChild(btn);
				};

				const addSep = (): void => {
					const sep = document.createElement('div');
					sep.className = 'vibebox-ctx-sep';
					menu.appendChild(sep);
				};

				addItem(isRunning ? 'Show' : 'Start', isRunning ? 'show' : 'start', true, () => startVm(vm.id));
				addItem(isPaused ? 'Resume' : 'Pause', 'pause', isRunning, () => {
					if (!session) return;
					if (session.isPaused()) session.resume();
					else void session.pause();
				});
				addItem('Reset', 'reset', isRunning, () => session?.reset());
				addItem('Power Off', 'stop', isRunning, () => {
					if (session) void session.destroy();
				});
				addSep();
				addItem('Settings...', 'settings', true, () => openVmSettings(api, vm.id, 'general', w));
				addItem('Clone...', 'clone', true, () => handleCloneVm(vm.id));
				addItem('Remove...', 'delete', !isRunning, () => handleRemoveVm(vm.id));

				document.body.appendChild(menu);
				const rect = menu.getBoundingClientRect();
				const left = Math.max(4, Math.min(clientX, window.innerWidth - rect.width - 4));
				const top = Math.max(4, Math.min(clientY, window.innerHeight - rect.height - 4));
				menu.style.left = `${left}px`;
				menu.style.top = `${top}px`;
				activeContextMenu = menu;
			};

			const renderVmList = (): void => {
				for (const [id, btn] of toolButtons) {
					btn.classList.toggle('vqt-selected', activeTool === id);
				}

				vmListEl.replaceChildren();
				const allVms = vibeBoxStore.getVms();
				const filtered = searchQuery
					? allVms.filter(
							(vm) =>
								vm.name.toLowerCase().includes(searchQuery) ||
								vm.osLabel.toLowerCase().includes(searchQuery) ||
								vm.group.toLowerCase().includes(searchQuery)
						)
					: allVms;

				for (const groupName of ['Systems', 'Games'] as const) {
					const groupVms = filtered.filter((vm) => vm.group === groupName);
					if (groupVms.length === 0) continue;

					const collapsed = collapsedGroups.has(groupName);
					const groupHeader = document.createElement('div');
					groupHeader.className = 'vibebox-group-header';
					const leftText = document.createElement('span');
					leftText.textContent = `${collapsed ? '>' : 'v'} ${groupName} (${groupVms.length})`;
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
						if (activeTool === null && selectedVmId === vm.id) {
							row.classList.add('vqt-selected');
						}

						const iconSpan = document.createElement('span');
						iconSpan.className = 'vibebox-vm-icon';
						iconSpan.innerHTML = vboxIcon(`os_${vm.osFamily}`, 32);

						const meta = document.createElement('div');
						meta.className = 'vibebox-vm-meta';

						const nameEl = document.createElement('div');
						nameEl.className = 'vibebox-vm-name';
						nameEl.textContent = vm.name;

						const stateEl = document.createElement('div');
						stateEl.className = 'vibebox-vm-state';
						const stateIc = document.createElement('span');
						stateIc.style.display = 'inline-flex';
						stateIc.innerHTML = vboxIcon(state, 12);
						const stateTxt = document.createElement('span');
						stateTxt.textContent = stateLabel(state);
						stateEl.append(stateIc, stateTxt);

						meta.append(nameEl, stateEl);
						row.append(iconSpan, meta);

						row.addEventListener('click', () => {
							selectedVmId = vm.id;
							activeTool = null;
							selectedSnapId = null;
							renderAll();
						});
						row.addEventListener('dblclick', () => {
							selectedVmId = vm.id;
							activeTool = null;
							renderAll();
							startVm(vm.id);
						});
						row.addEventListener('contextmenu', (ev) => {
							ev.preventDefault();
							selectedVmId = vm.id;
							activeTool = null;
							renderAll();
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

				const hero = document.createElement('div');
				hero.className = 'vibebox-welcome-hero';
				const logo = document.createElement('img');
				logo.className = 'vibebox-welcome-logo';
				logo.src = iconUrl('apps/24/bash.png');
				logo.alt = 'vibeBox';

				const heroText = document.createElement('div');
				const title = document.createElement('div');
				title.className = 'vibebox-welcome-title';
				title.textContent = 'Welcome to vibeBox!';
				const sub = document.createElement('div');
				sub.className = 'vibebox-welcome-sub';
				sub.textContent =
					'Run multiple concurrent x86 virtual machines with v86, Wisp NAT relays, virtual L2 LAN switching, and live snapshots.';
				heroText.append(title, sub);
				hero.append(logo, heroText);

				const grid = document.createElement('div');
				grid.className = 'vibebox-tile-grid';

				const addTile = (iconName: string, label: string, desc: string, onClick: () => void): void => {
					const tile = document.createElement('button');
					tile.type = 'button';
					tile.className = 'vibebox-tile';
					const ic = document.createElement('span');
					ic.style.display = 'inline-flex';
					ic.innerHTML = vboxIcon(iconName, 28);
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

				addTile('new', 'New', 'Create a custom virtual machine with your own disk or preset.', () =>
					openNewVmWizard(api, w, (newId) => {
						selectedVmId = newId;
						activeTool = null;
						vmSubMode = 'details';
						renderAll();
					})
				);
				addTile('network', 'Network Manager', 'Manage Wisp NAT networks, internal LANs, and port forwarding.', () => {
					activeTool = 'network';
					renderAll();
				});
				addTile('media', 'Media Manager', 'Inspect preset, streamed, and uploaded disk images.', () => {
					activeTool = 'media';
					renderAll();
				});
				addTile('os_dos', 'Start FreeDOS', 'Boot FreeDOS 720 KB floppy image immediately.', () => {
					selectedVmId = 'freedos';
					activeTool = null;
					renderAll();
					startVm('freedos');
				});
				addTile('os_win95', 'Start Windows 95', 'Boot streamed Windows 95 desktop with saved state.', () => {
					selectedVmId = 'windows95';
					activeTool = null;
					renderAll();
					startVm('windows95');
				});
				addTile('os_linux', 'Start Linux 3', 'Boot Linux 3.x live CD with BusyBox and networking.', () => {
					selectedVmId = 'linux3';
					activeTool = null;
					renderAll();
					startVm('linux3');
				});

				pane.append(hero, grid);
				rightPane.replaceChildren(pane);
			};

			const makeDetailsCard = (
				vm: VmConfig,
				cardKey: string,
				title: string,
				iconName: string,
				settingsCategory: string,
				rows: Array<[string, string]>
			): HTMLElement => {
				const card = document.createElement('div');
				card.className = 'vibebox-card';

				const head = document.createElement('div');
				head.className = 'vibebox-card-head';

				const titleBtn = document.createElement('button');
				titleBtn.type = 'button';
				titleBtn.className = 'vibebox-card-title-btn';
				titleBtn.title = `Open ${title} settings`;
				const ic = document.createElement('span');
				ic.style.display = 'inline-flex';
				ic.innerHTML = vboxIcon(iconName, 16);
				const lbl = document.createElement('span');
				lbl.textContent = title;
				titleBtn.append(ic, lbl);
				titleBtn.addEventListener('click', () => openVmSettings(api, vm.id, settingsCategory, w));

				const collapsed = collapsedCards.has(cardKey);
				const toggleBtn = document.createElement('button');
				toggleBtn.type = 'button';
				toggleBtn.className = 'vibebox-card-toggle';
				toggleBtn.textContent = collapsed ? '+' : '-';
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
				leftCol.appendChild(
					makeDetailsCard(vm, 'general', 'General', 'general', 'general', [
						['Name:', vm.name],
						['Operating System:', vm.osLabel],
						['Group:', vm.group],
					])
				);

				// System
				const bootNames: Record<'fda' | 'cdrom' | 'hda', string> = {
					fda: 'Floppy',
					cdrom: 'Optical',
					hda: 'Hard Disk',
				};
				leftCol.appendChild(
					makeDetailsCard(vm, 'system', 'System', 'system', 'system', [
						['Base Memory:', `${vm.memoryMb} MB`],
						['Boot Order:', vm.bootOrder.map((b) => bootNames[b]).join(', ')],
						['ACPI:', vm.acpi ? 'Enabled' : 'Disabled'],
						['Fast Boot:', vm.fastBoot ? 'Enabled' : 'Disabled'],
					])
				);

				// Display
				leftCol.appendChild(
					makeDetailsCard(vm, 'display', 'Display', 'display', 'display', [
						['Video Memory:', `${vm.vgaMemoryMb} MB`],
						['Scale Factor:', `${vm.scalePercent}%`],
					])
				);

				// Storage
				const storageRows: Array<[string, string]> = [
					['IDE Primary Master:', vm.storage.hda ? `${vm.storage.hda.label} (${formatBytes(vm.storage.hda.size)})` : '[Empty]'],
					[
						'IDE Secondary Master:',
						vm.storage.cdrom ? `${vm.storage.cdrom.label} (${formatBytes(vm.storage.cdrom.size)})` : '[Empty]',
					],
					['Floppy Device 0:', vm.storage.fda ? `${vm.storage.fda.label} (${formatBytes(vm.storage.fda.size)})` : '[Empty]'],
				];
				leftCol.appendChild(makeDetailsCard(vm, 'storage', 'Storage', 'storage', 'storage', storageRows));

				// Audio
				leftCol.appendChild(
					makeDetailsCard(vm, 'audio', 'Audio', 'audio', 'audio', [
						['Output:', vm.audioEnabled ? 'Enabled' : 'Disabled'],
						['Controller:', vm.audioController === 'sb16' ? 'SoundBlaster 16' : 'PC Speaker'],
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
				if (netRows.length === 0) netRows.push(['Adapters:', 'All adapters disabled']);
				leftCol.appendChild(makeDetailsCard(vm, 'network', 'Network', 'network', 'network', netRows));

				// USB
				leftCol.appendChild(
					makeDetailsCard(vm, 'usb', 'USB', 'usb', 'usb', [
						['USB Controller:', vm.usbEnabled ? 'Enabled' : 'Disabled'],
					])
				);

				// Shared Folders
				leftCol.appendChild(
					makeDetailsCard(vm, 'shared-folders', 'Shared Folders', 'shared-folders', 'shared-folders', [
						['Shared Folders:', vm.sharedFolders.length > 0 ? `${vm.sharedFolders.length} configured` : 'None'],
					])
				);

				// Description
				leftCol.appendChild(
					makeDetailsCard(vm, 'description', 'Description', 'details', 'general', [
						['Notes:', vm.description || 'None'],
					])
				);

				// Preview Card (right column)
				const previewCard = document.createElement('div');
				previewCard.className = 'vibebox-card';
				const previewHead = document.createElement('div');
				previewHead.className = 'vibebox-card-head';
				const pTitle = document.createElement('span');
				pTitle.textContent = 'Preview';
				const session = runningSessions.get(vm.id);
				const refreshBtn = document.createElement('button');
				refreshBtn.type = 'button';
				refreshBtn.className = 'vibebox-card-toggle';
				refreshBtn.textContent = 'Refresh';
				refreshBtn.disabled = !session;
				refreshBtn.addEventListener('click', () => {
					session?.captureScreenshot();
					renderRightPane();
				});
				previewHead.append(pTitle, refreshBtn);

				const previewBox = document.createElement('div');
				previewBox.className = 'vibebox-preview-box';
				const previewUrl = session?.captureScreenshot() ?? vibeBoxStore.getPreview(vm.id);
				if (previewUrl) {
					const img = document.createElement('img');
					img.className = 'vibebox-preview-img';
					img.src = previewUrl;
					img.alt = `${vm.name} preview`;
					previewBox.appendChild(img);
				} else {
					const emptyMsg = document.createElement('span');
					emptyMsg.textContent = session ? 'Waiting for video frame...' : 'Preview not available (Powered Off)';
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
				const selectedSnap = snaps.find((s) => s.id === selectedSnapId) ?? null;

				const btnRow = new QWidget();
				const btnLayout = new QHBoxLayout();
				btnLayout.setSpacing(6);
				btnRow.setLayout(btnLayout);

				const takeBtn = new QPushButton('Take Snapshot');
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

				const restoreBtn = new QPushButton('Restore');
				restoreBtn.setEnabled(Boolean(session && selectedSnap?.stateBytes));
				restoreBtn.clicked.connect(() => {
					if (!session || !selectedSnap?.stateBytes) return;
					const bytes = selectedSnap.stateBytes;
					void (async () => {
						try {
							await session.restoreState(bytes.slice(0));
							statusBar.showMessage(`Restored snapshot "${selectedSnap.name}".`);
						} catch (error) {
							statusBar.showMessage(`Restore failed: ${error instanceof Error ? error.message : String(error)}`);
						}
					})();
				});

				const deleteBtn = new QPushButton('Delete');
				deleteBtn.setEnabled(Boolean(selectedSnap));
				deleteBtn.clicked.connect(() => {
					if (!selectedSnap) return;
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
							? 'No snapshots yet. Click Take Snapshot to capture the live machine state.'
							: 'No snapshots yet. Start this virtual machine to take a snapshot.'
					);
					pane.appendChild(emptyNote.element);
				} else {
					for (const snap of snaps) {
						const item = document.createElement('div');
						item.className = 'vibebox-snap-item';
						if (snap.id === selectedSnapId) item.classList.add('vqt-selected');

						if (snap.previewDataUrl) {
							const thumb = document.createElement('img');
							thumb.className = 'vibebox-snap-thumb';
							thumb.src = snap.previewDataUrl;
							thumb.alt = snap.name;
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
						const sizeStr = snap.stateBytes ? formatBytes(snap.stateBytes.byteLength) : 'Metadata only';
						meta.textContent = `${dateStr} | ${sizeStr} | ${snap.description}`;
						info.append(title, meta);
						item.appendChild(info);

						item.addEventListener('click', () => {
							selectedSnapId = snap.id;
							renderRightPane();
						});
						pane.appendChild(item);
					}
				}

				const currentStateItem = document.createElement('div');
				currentStateItem.className = 'vibebox-snap-item';
				currentStateItem.style.opacity = '0.85';
				const curIc = document.createElement('span');
				curIc.style.display = 'inline-flex';
				curIc.innerHTML = vboxIcon(vibeBoxStore.getState(vm.id), 20);
				const curText = document.createElement('div');
				curText.textContent = `Current State (${stateLabel(vibeBoxStore.getState(vm.id))})`;
				curText.style.fontWeight = '600';
				currentStateItem.append(curIc, curText);
				pane.appendChild(currentStateItem);

				host.appendChild(pane);
			};

			const renderVmActivityTab = (vm: VmConfig, host: HTMLElement): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';
				const session = runningSessions.get(vm.id);

				if (!session) {
					const note = new QLabel(`"${vm.name}" is currently ${stateLabel(vibeBoxStore.getState(vm.id))}. Start it to view live telemetry.`);
					pane.appendChild(note.element);
					host.appendChild(pane);
					return;
				}

				const stats = session.getStats();
				const tableCard = document.createElement('div');
				tableCard.className = 'vibebox-table-card';
				const table = document.createElement('table');
				table.className = 'vqt-table';
				table.innerHTML = '<thead><tr><th>Metric</th><th>Value</th></tr></thead>';
				const tbody = document.createElement('tbody');
				const metrics: Array<[string, string]> = [
					['State', stats.paused ? 'Paused' : stats.running ? 'Running' : 'Stopped'],
					['Uptime', formatUptime(stats.uptimeMs)],
					['Allocated RAM', `${stats.memoryMb} MB`],
					['Disk Reads / Writes', `${stats.diskReads} reads / ${stats.diskWrites} writes`],
					['Network TX', `${stats.net.txPackets} packets (${formatBytes(stats.net.txBytes)})`],
					['Network RX', `${stats.net.rxPackets} packets (${formatBytes(stats.net.rxBytes)})`],
				];
				for (const [k, v] of metrics) {
					const tr = document.createElement('tr');
					const tdK = document.createElement('td');
					tdK.style.fontWeight = '600';
					tdK.textContent = k;
					const tdV = document.createElement('td');
					tdV.textContent = v;
					tr.append(tdK, tdV);
					tbody.appendChild(tr);
				}
				table.appendChild(tbody);
				tableCard.appendChild(table);
				pane.appendChild(tableCard);
				host.appendChild(pane);
			};

			const renderVmView = (vm: VmConfig): void => {
				rightPane.replaceChildren();
				const state = vibeBoxStore.getState(vm.id);

				const header = document.createElement('div');
				header.className = 'vibebox-vm-header';

				const left = document.createElement('div');
				left.className = 'vibebox-vm-header-left';
				const osIc = document.createElement('span');
				osIc.style.display = 'inline-flex';
				osIc.innerHTML = vboxIcon(`os_${vm.osFamily}`, 28);
				const title = document.createElement('div');
				title.className = 'vibebox-vm-header-title';
				title.textContent = vm.name;
				const badge = document.createElement('span');
				badge.className = `vibebox-badge state-${state}`;
				badge.textContent = stateLabel(state);
				left.append(osIc, title, badge);

				const modeTabs = document.createElement('div');
				modeTabs.className = 'vibebox-mode-tabs';
				const modes: Array<{ id: VmSubMode; label: string }> = [
					{ id: 'details', label: 'Details' },
					{ id: 'snapshots', label: 'Snapshots' },
					{ id: 'activity', label: 'Activity' },
				];
				for (const m of modes) {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'vibebox-mode-tab';
					if (vmSubMode === m.id) btn.classList.add('vqt-selected');
					btn.textContent = m.label;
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

					// Lower Properties Editor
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

				const title = new QLabel('Virtual Media Manager');
				title.element.style.fontWeight = '700';
				title.element.style.fontSize = '14px';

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

				pane.append(title.element, tableCard);
				rightPane.replaceChildren(pane);
			};

			const renderGlobalActivityView = (): void => {
				const pane = document.createElement('div');
				pane.className = 'vibebox-scroll-pane';

				const title = new QLabel('VM Activity Overview (updates every 1s)');
				title.element.style.fontWeight = '700';
				title.element.style.fontSize = '14px';

				const tableCard = document.createElement('div');
				tableCard.className = 'vibebox-table-card';
				const table = document.createElement('table');
				table.className = 'vqt-table';
				table.innerHTML =
					'<thead><tr><th>Machine</th><th>State</th><th>Uptime</th><th>RAM</th><th>Disk I/O (R / W)</th><th>Net TX</th><th>Net RX</th></tr></thead>';
				const tbody = document.createElement('tbody');
				table.appendChild(tbody);
				tableCard.appendChild(table);

				if (runningSessions.size === 0) {
					const tr = document.createElement('tr');
					const td = document.createElement('td');
					td.colSpan = 7;
					td.textContent = 'No virtual machines are currently running.';
					td.style.opacity = '0.75';
					tr.appendChild(td);
					tbody.appendChild(tr);
				} else {
					for (const [vmId, session] of runningSessions) {
						const stats = session.getStats();
						const vmName = vibeBoxStore.getVm(vmId)?.name ?? session.config.name;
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

				pane.append(title.element, tableCard);
				rightPane.replaceChildren(pane);
			};

			const renderRightPane = (): void => {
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

			const updateStatusBar = (): void => {
				const totalVms = vibeBoxStore.getVms().length;
				const runningCount = runningSessions.size;
				const vm = selectedVm();
				if (activeTool === 'network') {
					statusBar.showMessage(`Network Manager | ${vibeBoxStore.getNetworks().length} virtual networks`);
				} else if (activeTool === 'media') {
					statusBar.showMessage(`Media Manager | ${totalVms} VMs`);
				} else if (activeTool === 'activity') {
					statusBar.showMessage(`Activity Monitor | ${runningCount} running / ${totalVms} total VMs`);
				} else if (vm) {
					statusBar.showMessage(
						`${vm.name} (${stateLabel(vibeBoxStore.getState(vm.id))}) | ${runningCount} running / ${totalVms} total VMs`
					);
				} else {
					statusBar.showMessage(`vibeBox Ready | ${runningCount} running / ${totalVms} total VMs`);
				}
			};

			const renderAll = (): void => {
				renderToolbar();
				renderVmList();
				renderRightPane();
				updateStatusBar();
			};

			mainWin.setMenuBar(menubar.element);
			mainWin.setToolBar(toolbar);
			mainWin.setCentralWidget(splitter);
			mainWin.setStatusBar(statusBar);

			w.content.replaceChildren(mainWin.element);
			renderAll();

			// Subscribe to store updates
			const unsubscribe = vibeBoxStore.subscribe(() => {
				renderAll();
			});

			// 1s live telemetry refresh when viewing Activity or VM Activity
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
			}

			return () => {
				unsubscribe();
				window.clearInterval(telemetryTimer);
				dismissContextMenu();
				document.removeEventListener('pointerdown', onDocPointerDown);
				document.removeEventListener('keydown', onDocKeyDown);
				menubar.dispose();
			};
		},
	});

	return win;
}
