// vibeBox VM Runtime Window: VirtualBox-style menubar with Host+ shortcuts, pure-black VGA BIOS splash + F12 Boot Menu,
// ResizeObserver-driven View modes (Scaled / Auto-fit / Adjust Window Size / Full-screen mini-toolbar), and live 16px PNG LED status bar.
import './vibebox.css';
import '../windowContextMenu.css';
import '../gtkMenubar.css';
import type { DesktopAPI, DesktopWindow } from '../types';
import { assetUrl } from '../types';
import { QMainWindow, QStatusBar } from '../../vqt/widgets';
import { vibeBoxStore, vboxIcon } from './model';
import type { VmConfig, VmState } from './model';
import { V86Session } from './v86Bridge';

export interface VmRuntimeCallbacks {
	openSettings?: (vmId: string, category?: string, parent?: DesktopWindow) => void;
}

interface RuntimeEntry {
	vmId: string;
	win: DesktopWindow;
	session: V86Session;
}

const runtimeWindows = new Map<string, RuntimeEntry>();

export function getRunningRuntimeWindow(vmId: string): DesktopWindow | undefined {
	return runtimeWindows.get(vmId)?.win;
}

export function focusVmRuntime(vmId: string): boolean {
	const entry = runtimeWindows.get(vmId);
	if (!entry) return false;
	entry.win.focus();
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

// GTK-themed menubar with right-aligned VirtualBox Host+ accelerator hints.
interface VBoxMenuEntry {
	label: string;
	accel?: string;
	kind?: 'check' | 'radio';
	checked?: boolean;
	sensitive?: boolean;
	activate?: () => void;
}
type VBoxMenuRow = VBoxMenuEntry | 'separator';
interface VBoxMenuSpec {
	label: string;
	rows: () => VBoxMenuRow[];
}
interface VBoxMenubar {
	element: HTMLElement;
	close(): void;
	dispose(): void;
}

let menuSerial = 0;

function parseMnemonicLabel(label: string, className: string): { node: HTMLElement; mnemonic: string | null } {
	const node = document.createElement('span');
	node.className = className;
	const index = label.indexOf('_');
	if (index < 0 || index === label.length - 1) {
		node.textContent = label;
		return { node, mnemonic: null };
	}
	const key = label[index + 1];
	const underline = document.createElement('span');
	underline.className = 'vo-gtk-mnemonic';
	underline.textContent = key;
	node.append(label.slice(0, index), underline, label.slice(index + 2));
	return { node, mnemonic: key.toLowerCase() };
}

function createVBoxMenubar(menus: VBoxMenuSpec[], options: { label: string; onClose?: () => void }): VBoxMenubar {
	const bar = document.createElement('nav');
	bar.className = 'vo-gtk-menubar';
	bar.setAttribute('role', 'menubar');
	bar.setAttribute('aria-label', options.label);

	const heads = menus.map((menu) => {
		const head = document.createElement('div');
		head.className = 'vo-gtk-menubar-item';
		head.setAttribute('role', 'menuitem');
		head.setAttribute('aria-haspopup', 'menu');
		head.setAttribute('aria-expanded', 'false');
		const { node, mnemonic } = parseMnemonicLabel(menu.label, 'vo-gtk-menubar-label');
		head.append(node);
		bar.append(head);
		return { head, menu, mnemonic };
	});

	interface OpenItem {
		element: HTMLElement;
		entry: VBoxMenuEntry;
		mnemonic: string | null;
	}

	let open: {
		index: number;
		popup: HTMLElement;
		items: OpenItem[];
		selected: OpenItem | null;
		shield: HTMLElement;
		press: { x: number; y: number } | null;
		mnemonics: boolean;
		focus: Element | null;
	} | null = null;

	const headAt = (x: number, y: number): number =>
		heads.findIndex(({ head }) => {
			const box = head.getBoundingClientRect();
			return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
		});

	const sensitive = (item: OpenItem): boolean => item.entry.sensitive !== false;

	const select = (item: OpenItem | null): void => {
		if (!open || open.selected === item) return;
		open.selected?.element.classList.remove('vo-selected');
		open.selected = item;
		item?.element.classList.add('vo-selected');
		if (item) open.popup.setAttribute('aria-activedescendant', item.element.id);
		else open.popup.removeAttribute('aria-activedescendant');
	};

	const step = (direction: 1 | -1, fromEdge = false): void => {
		if (!open) return;
		const items = open.items.filter(sensitive);
		if (!items.length) return;
		const index = fromEdge || !open.selected ? -1 : items.indexOf(open.selected);
		const next =
			index < 0
				? direction > 0
					? items[0]
					: items[items.length - 1]
				: items[(index + direction + items.length) % items.length];
		select(next);
	};

	const close = (): void => {
		if (!open) return;
		const { popup, shield, index, focus } = open;
		open = null;
		popup.remove();
		heads[index].head.classList.remove('vo-selected');
		heads[index].head.setAttribute('aria-expanded', 'false');
		bar.classList.remove('vo-mnemonics', 'vo-active');
		window.removeEventListener('keydown', keydown, true);
		window.removeEventListener('blur', close);
		window.removeEventListener('resize', close);
		if (shield.dataset.pressed === 'true') {
			shield.addEventListener('pointerup', () => setTimeout(() => shield.remove()), { once: true });
		} else {
			shield.remove();
		}
		if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
		options.onClose?.();
	};

	const activate = (item: OpenItem): void => {
		if (!sensitive(item)) return;
		close();
		item.entry.activate?.();
	};

	const keydown = (event: KeyboardEvent): void => {
		if (!open) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Alt') {
			open.mnemonics = true;
			open.popup.classList.add('vo-mnemonics');
			bar.classList.add('vo-mnemonics');
			return;
		}
		if (event.key === 'Escape') return close();
		if (event.key === 'ArrowDown') return step(1);
		if (event.key === 'ArrowUp') return step(-1);
		if (event.key === 'Home') return step(1, true);
		if (event.key === 'End') return step(-1, true);
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			const next = (open.index + (event.key === 'ArrowRight' ? 1 : -1) + heads.length) % heads.length;
			show(next, null, true);
			return;
		}
		if (event.key === 'Enter' || event.key === ' ') {
			if (open.selected) activate(open.selected);
			return;
		}
		if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return;
		const key = event.key.toLowerCase();
		const matches = open.items.filter((item) => item.mnemonic === key && sensitive(item));
		if (matches.length === 1) activate(matches[0]);
		else if (matches.length > 1) {
			const index = open.selected ? matches.indexOf(open.selected) : -1;
			select(matches[(index + 1) % matches.length]);
		}
	};

	const build = (rows: VBoxMenuRow[], mnemonics: boolean): { popup: HTMLElement; items: OpenItem[] } => {
		const popup = document.createElement('div');
		popup.className = 'vo-window-popup vo-gtk-menu vo-gtk-menubar-menu';
		popup.classList.toggle('vo-mnemonics', mnemonics);
		popup.setAttribute('role', 'menu');
		popup.tabIndex = -1;
		popup.style.minWidth = '220px';
		const font = getComputedStyle(bar);
		popup.style.fontFamily = font.fontFamily;
		popup.style.fontSize = font.fontSize;
		popup.style.fontWeight = font.fontWeight;
		popup.style.fontStyle = font.fontStyle;

		const items: OpenItem[] = [];
		const hasToggles = rows.some((row) => row !== 'separator' && row.kind);

		for (const row of rows) {
			if (row === 'separator') {
				const sep = document.createElement('div');
				sep.className = 'vo-gtk-menu-separator';
				sep.setAttribute('role', 'separator');
				popup.append(sep);
				continue;
			}
			const node = document.createElement('div');
			node.className = 'vo-gtk-menuitem';
			node.id = `vibebox-menu-item-${++menuSerial}`;
			node.style.display = 'flex';
			node.style.alignItems = 'center';
			node.style.gap = '6px';
			node.setAttribute(
				'role',
				row.kind === 'check' ? 'menuitemcheckbox' : row.kind === 'radio' ? 'menuitemradio' : 'menuitem'
			);
			if (row.kind) node.setAttribute('aria-checked', String(!!row.checked));
			if (row.sensitive === false) node.setAttribute('aria-disabled', 'true');

			if (hasToggles) {
				const toggle = document.createElement('span');
				toggle.className = 'vo-gtk-toggle';
				if (row.kind) {
					toggle.dataset.kind = row.kind;
					toggle.dataset.checked = String(!!row.checked);
				}
				node.append(toggle);
			}

			const { node: label, mnemonic } = parseMnemonicLabel(row.label, 'vo-gtk-menu-label');
			label.style.flex = '1 1 auto';
			node.append(label);

			if (row.accel) {
				const accel = document.createElement('span');
				accel.textContent = row.accel;
				accel.style.marginLeft = 'auto';
				accel.style.paddingLeft = '22px';
				accel.style.opacity = '0.62';
				accel.style.fontSize = '11px';
				accel.style.whiteSpace = 'nowrap';
				node.append(accel);
			}

			const item: OpenItem = { element: node, entry: row, mnemonic };
			items.push(item);
			popup.append(node);

			node.addEventListener('pointermove', (event) => {
				if (!open) return;
				if (open.press && Math.hypot(event.clientX - open.press.x, event.clientY - open.press.y) > 3) {
					open.press = null;
				}
				select(sensitive(item) ? item : null);
			});
			node.addEventListener('pointerup', (event) => {
				if (!open) return;
				if (open.press) {
					open.press = null;
					return;
				}
				event.preventDefault();
				activate(item);
			});
		}

		popup.addEventListener('pointerleave', () => select(null));
		popup.addEventListener('pointerdown', (event) => {
			event.preventDefault();
			event.stopPropagation();
			if (open) open.press = null;
		});
		popup.addEventListener('contextmenu', (event) => event.preventDefault());
		return { popup, items };
	};

	const makeShield = (): HTMLElement => {
		const shield = document.createElement('div');
		shield.className = 'vo-window-popup vo-gtk-menubar-grab';
		shield.addEventListener('pointermove', (event) => {
			if (!open) return;
			const index = headAt(event.clientX, event.clientY);
			if (index >= 0 && index !== open.index) show(index, null, false);
		});
		shield.addEventListener('pointerdown', (event) => {
			event.preventDefault();
			event.stopPropagation();
			if (!open) return;
			const index = headAt(event.clientX, event.clientY);
			if (index >= 0 && index !== open.index) return show(index, { x: event.clientX, y: event.clientY }, false);
			shield.dataset.pressed = 'true';
			shield.setPointerCapture?.(event.pointerId);
			close();
		});
		for (const type of ['pointerup', 'click', 'auxclick', 'contextmenu', 'wheel'] as const) {
			shield.addEventListener(type, (event) => {
				event.preventDefault();
				event.stopPropagation();
			});
		}
		return shield;
	};

	const show = (index: number, press: { x: number; y: number } | null, keyboard: boolean): void => {
		const previous = open;
		const mnemonics = keyboard || !!previous?.mnemonics;
		if (previous) {
			previous.popup.remove();
			heads[previous.index].head.classList.remove('vo-selected');
			heads[previous.index].head.setAttribute('aria-expanded', 'false');
		}
		const { head, menu } = heads[index];
		const { popup, items } = build(menu.rows(), mnemonics);
		const shield = previous?.shield ?? makeShield();
		if (!previous) document.body.append(shield);
		document.body.append(popup);
		const focus = previous ? previous.focus : document.activeElement;
		open = {
			index,
			popup,
			items,
			selected: null,
			shield,
			press: press ?? previous?.press ?? null,
			mnemonics,
			focus,
		};
		head.classList.add('vo-selected');
		head.setAttribute('aria-expanded', 'true');
		bar.classList.add('vo-active');
		bar.classList.toggle('vo-mnemonics', mnemonics);
		const anchor = head.getBoundingClientRect();
		const { width, height } = popup.getBoundingClientRect();
		const left = Math.max(0, Math.min(anchor.left, innerWidth - width));
		const top =
			anchor.bottom + height > innerHeight && anchor.top - height >= 0
				? anchor.top - height
				: Math.max(0, Math.min(anchor.bottom, innerHeight - height));
		popup.style.left = `${Math.round(left)}px`;
		popup.style.top = `${Math.round(top)}px`;
		popup.focus({ preventScroll: true });
		if (keyboard) step(1, true);
		if (!previous) {
			window.addEventListener('keydown', keydown, true);
			window.addEventListener('blur', close);
			window.addEventListener('resize', close);
		}
	};

	bar.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) return;
		const index = heads.findIndex(({ head }) => head.contains(event.target as Node));
		if (index < 0) return;
		event.preventDefault();
		event.stopPropagation();
		if (open?.index === index) close();
		else show(index, { x: event.clientX, y: event.clientY }, false);
	});
	bar.addEventListener('contextmenu', (event) => event.preventDefault());

	return {
		element: bar,
		close,
		dispose() {
			close();
		},
	};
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
	hostkey: {
		idle: 'hostkey_16px.png',
		pressed: 'hostkey_pressed_16px.png',
		fallbackSvg: 'hostkey',
	},
};

export function launchVmRuntime(
	api: DesktopAPI,
	vmId: string,
	callbacks?: VmRuntimeCallbacks
): DesktopWindow | null {
	const existing = runtimeWindows.get(vmId);
	if (existing) {
		existing.win.focus();
		return existing.win;
	}

	const initialVm = vibeBoxStore.getVm(vmId);
	if (!initialVm) return null;

	let vm: VmConfig = initialVm;
	let session = new V86Session(vm);

	const win = api.openWindow({
		title: `${vm.name} [Running] - vibeBox`,
		appId: 'vibebox-runtime',
		icon: 'apps/24/bash.png',
		width: 780,
		height: 560,
		minWidth: 420,
		minHeight: 320,
		resizable: true,
		render: (windowHandle) => {
			let closed = false;
			let preserveSavedState = false;
			let scaledMode = true;
			let autoResizeGuest = true;
			let seamlessMode = false;
			let fullscreenMode = false;
			let scalePercent = vm.scalePercent || 100;
			let keybarOpen = false;
			let sharedClipboard = false;
			let mouseIntegration = true;
			let guestAbsoluteMouse = false;
			let hostKeyHeld = false;
			let hostKeyComboUsed = false;
			let activeModal: HTMLElement | null = null;
			let previewTickCounter = 0;

			// Pure-black 640x480 VGA BIOS splash state
			const SPLASH_DURATION_MS = 3200;
			const BLINK_DURATION_MS = 120;
			let splashPhase: 'splash' | 'bootmenu' | 'blink' | 'hidden' = 'splash';
			let splashMinElapsed = false;
			let emulatorReady = false;
			let splashStatusText = '';
			let splashErrorText = '';
			let splashDownloadPct = -1;
			let bootMenuSelectedIndex = 0;
			let bootMenuNotice = '';
			let splashMinTimer = 0;
			let splashBlinkTimer = 0;

			runtimeWindows.set(vmId, { vmId, win: windowHandle, session });

			const mainWin = new QMainWindow();
			mainWin.element.classList.add('vibebox-runtime');

			const statusBar = new QStatusBar();
			statusBar.element.classList.add('vibebox-statusbar');

			const updateWindowTitle = (): void => {
				const st = vibeBoxStore.getState(vmId);
				windowHandle.setTitle(`${vm.name} [${stateTitleTag(st)}] - vibeBox`);
			};

			const showStatus = (text: string): void => {
				statusBar.showMessage(text);
			};

			// Central viewport area
			const centralWrap = document.createElement('div');
			centralWrap.className = 'vibebox-runtime-central';

			const viewport = document.createElement('div');
			viewport.className = 'vibebox-viewport vibebox-scaled';
			viewport.style.background = '#000000';

			const screenEl = document.createElement('div');
			screenEl.className = 'vibebox-screen';
			screenEl.tabIndex = 0;
			screenEl.style.background = '#000000';

			const textScreen = document.createElement('div');
			textScreen.className = 'vibebox-text-screen';
			const canvasScreen = document.createElement('canvas');
			canvasScreen.className = 'vibebox-canvas';
			screenEl.append(textScreen, canvasScreen);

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

			const biosCanvas = document.createElement('canvas');
			biosCanvas.width = 640;
			biosCanvas.height = 480;
			biosCanvas.style.width = '100%';
			biosCanvas.style.height = '100%';
			biosCanvas.style.objectFit = 'contain';
			biosCanvas.style.imageRendering = 'pixelated';
			biosCanvas.style.display = 'block';
			biosCanvas.style.background = '#000000';
			biosOverlay.appendChild(biosCanvas);

			const biosCtx = biosCanvas.getContext('2d', { alpha: false });

			const bootMenuOptions: Array<{
				key: string;
				label: string;
				dev?: 'fda' | 'hda' | 'cdrom' | 'lan';
			}> = [
				{ key: '1', label: '1) Floppy', dev: 'fda' },
				{ key: '2', label: '2) Hard Disk', dev: 'hda' },
				{ key: '3', label: '3) CD-ROM', dev: 'cdrom' },
				{ key: '4', label: '4) LAN', dev: 'lan' },
				{ key: 'b', label: 'b) Continue booting' },
			];

			const renderBiosCanvas = (): void => {
				if (!biosCtx) return;
				const W = 640;
				const H = 480;

				// Pure black VGA background
				biosCtx.fillStyle = '#000000';
				biosCtx.fillRect(0, 0, W, H);

				if (splashPhase === 'blink' || splashPhase === 'hidden') {
					return;
				}

				biosCtx.textBaseline = 'top';

				if (splashPhase === 'bootmenu') {
					// Classic white-on-black VGA BIOS text mode boot device menu
					biosCtx.font = '15px "DejaVu Sans Mono", "Liberation Mono", monospace';
					biosCtx.fillStyle = '#ffffff';
					biosCtx.textAlign = 'left';
					biosCtx.fillText('vibeOS BIOS Boot Menu', 32, 32);
					biosCtx.fillStyle = '#aaaaaa';
					biosCtx.fillText('------------------------------------------------------------', 32, 52);
					biosCtx.fillStyle = '#dddddd';
					biosCtx.fillText('vibeBox Temporary boot device selection:', 32, 82);

					const listStartY = 122;
					const rowHeight = 28;
					for (let i = 0; i < bootMenuOptions.length; i++) {
						const opt = bootMenuOptions[i];
						const y = listStartY + i * rowHeight + (i === 4 ? 14 : 0);
						const selected = i === bootMenuSelectedIndex;
						if (selected) {
							biosCtx.fillStyle = '#ffffff';
							biosCtx.fillRect(40, y - 4, 340, 22);
							biosCtx.fillStyle = '#000000';
						} else {
							biosCtx.fillStyle = '#e6e6e6';
						}
						let detail = '';
						if (opt.dev === 'fda') {
							detail = vm.storage.fda?.label ? `  [${vm.storage.fda.label}]` : '  [Empty]';
						} else if (opt.dev === 'hda') {
							detail = vm.storage.hda?.label ? `  [${vm.storage.hda.label}]` : '  [None]';
						} else if (opt.dev === 'cdrom') {
							detail = vm.storage.cdrom?.label ? `  [${vm.storage.cdrom.label}]` : '  [Empty]';
						} else if (opt.dev === 'lan') {
							const a0 = vm.adapters[0];
							detail = a0?.enabled ? `  [${attachmentLabel(a0.attachment)}]` : '  [Disabled]';
						}
						biosCtx.fillText(`  ${opt.label}${detail}`, 44, y);
					}

					if (bootMenuNotice) {
						biosCtx.fillStyle = '#cccccc';
						biosCtx.fillText(bootMenuNotice, 32, 330);
					}

					biosCtx.fillStyle = '#ffffff';
					biosCtx.fillText('Select a boot device [1-4, b] or use Up/Down + Enter:', 32, H - 56);
					biosCtx.fillStyle = '#999999';
					biosCtx.fillText('Press Esc to continue booting.', 32, H - 34);
					return;
				}

				// Clean authentic BIOS splash: pure black screen, crisp white "vibeOS" centered,
				// minimal white VGA monospace info in top-left and F12 prompt in bottom-left.
				biosCtx.font = '13px "DejaVu Sans Mono", "Liberation Mono", monospace';
				biosCtx.textAlign = 'left';
				biosCtx.fillStyle = '#cccccc';
				biosCtx.fillText('vibeOS BIOS (v86)', 20, 18);
				biosCtx.fillStyle = '#888888';
				biosCtx.fillText(`${vm.name}  |  ${vm.memoryMb} MB Base Memory`, 20, 36);

				// Crisp white "vibeOS" centered
				biosCtx.textAlign = 'center';
				biosCtx.textBaseline = 'middle';
				biosCtx.fillStyle = '#ffffff';
				biosCtx.font = '600 46px "DejaVu Sans", "Liberation Sans", sans-serif';
				biosCtx.fillText('vibeOS', W / 2, H / 2 - 8);

				// Subtle status/download line only when streaming or on error
				biosCtx.font = '13px "DejaVu Sans Mono", "Liberation Mono", monospace';
				if (splashErrorText) {
					biosCtx.fillStyle = '#ff6b6b';
					biosCtx.fillText(splashErrorText, W / 2, H / 2 + 44);
				} else if (splashDownloadPct >= 0 && splashDownloadPct < 100) {
					biosCtx.fillStyle = '#aaaaaa';
					biosCtx.fillText(
						splashStatusText || `Loading disk image... ${splashDownloadPct}%`,
						W / 2,
						H / 2 + 44
					);
				}

				// Bottom-left crisp white VGA monospace prompt
				biosCtx.textAlign = 'left';
				biosCtx.textBaseline = 'bottom';
				biosCtx.fillStyle = '#ffffff';
				biosCtx.font = '14px "DejaVu Sans Mono", "Liberation Mono", monospace';
				biosCtx.fillText('Press F12 to select boot device', 20, H - 18);
			};

			const finishSplashWithBlink = (): void => {
				if (closed || splashPhase === 'hidden' || splashPhase === 'blink') return;
				splashPhase = 'blink';
				renderBiosCanvas();
				if (splashBlinkTimer) window.clearTimeout(splashBlinkTimer);
				splashBlinkTimer = window.setTimeout(() => {
					splashBlinkTimer = 0;
					if (closed || splashPhase !== 'blink') return;
					splashPhase = 'hidden';
					biosOverlay.hidden = true;
					applyDisplayScale();
					screenEl.focus({ preventScroll: true });
				}, BLINK_DURATION_MS);
			};

			const maybeDismissSplash = (): void => {
				if (closed || splashPhase !== 'splash') return;
				if (splashMinElapsed && emulatorReady) {
					finishSplashWithBlink();
				}
			};

			const startBiosSplash = (): void => {
				if (splashMinTimer) window.clearTimeout(splashMinTimer);
				if (splashBlinkTimer) window.clearTimeout(splashBlinkTimer);
				splashPhase = 'splash';
				splashMinElapsed = false;
				emulatorReady = false;
				splashStatusText = '';
				splashErrorText = '';
				splashDownloadPct = -1;
				bootMenuNotice = '';
				biosOverlay.hidden = false;
				renderBiosCanvas();

				splashMinTimer = window.setTimeout(() => {
					splashMinTimer = 0;
					splashMinElapsed = true;
					maybeDismissSplash();
				}, SPLASH_DURATION_MS);
			};

			const openBootMenu = (): void => {
				if (splashMinTimer) {
					window.clearTimeout(splashMinTimer);
					splashMinTimer = 0;
				}
				if (splashBlinkTimer) {
					window.clearTimeout(splashBlinkTimer);
					splashBlinkTimer = 0;
				}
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
						finishSplashWithBlink();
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
					screenEl.focus({ preventScroll: true });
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

			// Real VirtualBox dims/desaturates the guest screen when paused (no invented overlay banner)
			const syncPauseOverlay = (): void => {
				const isPaused = session.isPaused();
				screenEl.style.filter = isPaused ? 'grayscale(1)' : '';
			};

			// Full-screen VirtualBox-style bottom hover mini-toolbar
			const fsToolbarWrap = document.createElement('div');
			fsToolbarWrap.hidden = true;
			fsToolbarWrap.style.position = 'absolute';
			fsToolbarWrap.style.left = '0';
			fsToolbarWrap.style.right = '0';
			fsToolbarWrap.style.bottom = '0';
			fsToolbarWrap.style.height = '34px';
			fsToolbarWrap.style.zIndex = '15';
			fsToolbarWrap.style.display = 'flex';
			fsToolbarWrap.style.alignItems = 'flex-end';
			fsToolbarWrap.style.justifyContent = 'center';
			fsToolbarWrap.style.pointerEvents = 'auto';

			const fsToolbar = document.createElement('div');
			fsToolbar.style.display = 'inline-flex';
			fsToolbar.style.alignItems = 'center';
			fsToolbar.style.gap = '6px';
			fsToolbar.style.padding = '3px 10px';
			fsToolbar.style.background = 'rgba(28, 30, 34, 0.92)';
			fsToolbar.style.border = '1px solid rgba(255, 255, 255, 0.22)';
			fsToolbar.style.borderBottom = 'none';
			fsToolbar.style.borderRadius = '6px 6px 0 0';
			fsToolbar.style.color = '#f0f2f5';
			fsToolbar.style.fontSize = '11px';
			fsToolbar.style.transform = 'translateY(calc(100% - 4px))';
			fsToolbar.style.transition = 'transform 140ms ease';

			fsToolbarWrap.addEventListener('mouseenter', () => {
				fsToolbar.style.transform = 'translateY(0)';
			});
			fsToolbarWrap.addEventListener('mouseleave', () => {
				fsToolbar.style.transform = 'translateY(calc(100% - 4px))';
			});

			const makeFsBtn = (text: string, onClick: () => void): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.textContent = text;
				btn.style.background = 'rgba(255, 255, 255, 0.1)';
				btn.style.color = '#ffffff';
				btn.style.border = '1px solid rgba(255, 255, 255, 0.2)';
				btn.style.borderRadius = '3px';
				btn.style.padding = '2px 7px';
				btn.style.fontSize = '11px';
				btn.style.cursor = 'pointer';
				btn.addEventListener('click', onClick);
				return btn;
			};

			const fsVmName = document.createElement('span');
			fsVmName.textContent = vm.name;
			fsVmName.style.fontWeight = '600';
			fsVmName.style.marginRight = '4px';

			fsToolbar.append(
				fsVmName,
				makeFsBtn('Exit Full-screen (Host+F)', () => toggleFullscreenMode()),
				makeFsBtn('Ctrl+Alt+Del', () => {
					void session.sendCtrlAltDel();
					showStatus('Sent Ctrl+Alt+Del');
				}),
				makeFsBtn('Pause', () => togglePause()),
				makeFsBtn('Close...', () => openCloseVmDialog())
			);
			fsToolbarWrap.appendChild(fsToolbar);

			viewport.append(screenEl, biosOverlay, fsToolbarWrap);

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
				showStatus('Sent Ctrl+Alt+Del');
			});
			keyCloseBtn.addEventListener('click', () => {
				keybarOpen = false;
				keybarEl.hidden = true;
			});
			keybarEl.append(keyInput, keySendBtn, keyCadBtn, keyCloseBtn);

			centralWrap.append(viewport, keybarEl);

			// View Modes & Fit-to-Window scaling (works for both VGA canvas and text-mode div)
			const applyDisplayScale = (): void => {
				const fitToWindow = scaledMode || autoResizeGuest;
				viewport.classList.toggle('vibebox-scaled', fitToWindow);

				const native = session.getNativeDisplaySize();
				const nativeW = Math.max(320, native.width);
				const nativeH = Math.max(200, native.height);

				if (fitToWindow) {
					viewport.style.overflow = 'hidden';
					const vpW = viewport.clientWidth;
					const vpH = viewport.clientHeight;
					if (native.isGraphical) {
						// Canvas uses object-fit: contain inside 100%x100% wrapper for crisp aspect ratio
						screenEl.style.transform = '';
						screenEl.style.width = '100%';
						screenEl.style.height = '100%';
					} else if (vpW > 0 && vpH > 0) {
						// Text-mode screen scales cleanly via CSS transform preserving aspect ratio
						const textW = textScreen.offsetWidth > 64 ? textScreen.offsetWidth : nativeW;
						const textH = textScreen.offsetHeight > 64 ? textScreen.offsetHeight : nativeH;
						const factor = Math.min(vpW / textW, vpH / textH);
						screenEl.style.width = `${textW}px`;
						screenEl.style.height = `${textH}px`;
						screenEl.style.transform = `scale(${factor.toFixed(4)})`;
					}
				} else {
					viewport.style.overflow = 'auto';
					const factor = Math.max(0.5, scalePercent / 100);
					screenEl.style.width = native.isGraphical ? `${nativeW}px` : '';
					screenEl.style.height = native.isGraphical ? `${nativeH}px` : '';
					screenEl.style.transform = factor === 1 ? '' : `scale(${factor})`;
				}
			};

			const viewportResizeObserver = new ResizeObserver(() => {
				if (!closed) applyDisplayScale();
			});
			viewportResizeObserver.observe(viewport);

			// Adjust Window Size (Host+A): resize host DesktopWindow to fit guest native framebuffer + chrome
			const adjustWindowSize = (): void => {
				if (fullscreenMode) return;
				if (windowHandle.isMaximized()) windowHandle.toggleMaximize();
				const native = session.getNativeDisplaySize();
				const factor = scaledMode || autoResizeGuest ? 1 : Math.max(0.5, scalePercent / 100);
				const guestW = Math.round(native.width * factor);
				const guestH = Math.round(native.height * factor);

				const menuH = menubar.element.hidden ? 0 : menubar.element.offsetHeight || 24;
				const statusH = statusBar.element.hidden ? 0 : statusBar.element.offsetHeight || 26;
				const keybarH = keybarEl.hidden ? 0 : keybarEl.offsetHeight || 34;
				const titleH = 30;
				const borderW = 4;
				const borderH = 4;

				const maxW = Math.max(420, window.innerWidth - 24);
				const maxH = Math.max(320, window.innerHeight - 40);
				const targetW = Math.max(420, Math.min(maxW, guestW + borderW));
				const targetH = Math.max(320, Math.min(maxH, guestH + titleH + menuH + statusH + keybarH + borderH));

				const winEl = windowHandle.element;
				winEl.style.width = `${targetW}px`;
				winEl.style.height = `${targetH}px`;

				// Keep window inside desktop viewport
				const left = parseFloat(winEl.style.left) || winEl.offsetLeft;
				const top = parseFloat(winEl.style.top) || winEl.offsetTop;
				if (left + targetW > window.innerWidth) {
					winEl.style.left = `${Math.max(4, window.innerWidth - targetW - 8)}px`;
				}
				if (top + targetH > window.innerHeight - 26) {
					winEl.style.top = `${Math.max(4, window.innerHeight - 26 - targetH - 4)}px`;
				}

				applyDisplayScale();
				showStatus(`Adjusted window to ${native.width}x${native.height}`);
			};

			const applyChromeVisibility = (): void => {
				const hideChrome = fullscreenMode || seamlessMode;
				menubar.element.hidden = hideChrome || !vm.showMenubar;
				statusBar.element.hidden = hideChrome || !vm.showStatusbar;
				fsToolbarWrap.hidden = !fullscreenMode;
				fsToolbarWrap.style.display = fullscreenMode ? 'flex' : 'none';
				applyDisplayScale();
			};

			const toggleFullscreenMode = (): void => {
				fullscreenMode = !fullscreenMode;
				if (fullscreenMode) {
					if (!windowHandle.isMaximized()) windowHandle.toggleMaximize();
					if (document.fullscreenElement !== mainWin.element && mainWin.element.requestFullscreen) {
						void mainWin.element.requestFullscreen().catch(() => {
							// Fallback to maximized desktop window if browser fullscreen is blocked.
						});
					}
					showStatus('Full-screen mode enabled (press Host+F to exit)');
				} else {
					if (document.fullscreenElement === mainWin.element && document.exitFullscreen) {
						void document.exitFullscreen().catch(() => {});
					}
					if (windowHandle.isMaximized()) windowHandle.toggleMaximize();
					showStatus('Exited full-screen mode');
				}
				applyChromeVisibility();
			};

			const onDocumentFullscreenChange = (): void => {
				if (closed) return;
				if (!document.fullscreenElement && fullscreenMode && !windowHandle.isMaximized()) {
					fullscreenMode = false;
					applyChromeVisibility();
				}
			};
			document.addEventListener('fullscreenchange', onDocumentFullscreenChange);

			const toggleSeamlessMode = (): void => {
				seamlessMode = !seamlessMode;
				applyChromeVisibility();
				showStatus(seamlessMode ? 'Seamless chrome-less mode enabled (Host+L to exit)' : 'Seamless mode disabled');
			};

			const toggleScaledMode = (): void => {
				scaledMode = !scaledMode;
				if (scaledMode) autoResizeGuest = true;
				else autoResizeGuest = false;
				applyDisplayScale();
				showStatus(scaledMode ? 'Scaled mode enabled (fit to window)' : `Fixed scale: ${scalePercent}%`);
			};

			const toggleAutoResizeGuest = (): void => {
				autoResizeGuest = !autoResizeGuest;
				if (!autoResizeGuest) scaledMode = false;
				applyDisplayScale();
				showStatus(autoResizeGuest ? 'Auto-resize guest display enabled' : 'Auto-resize guest display disabled');
			};

			const setVirtualScreenScale = (pct: number | 'auto'): void => {
				if (pct === 'auto') {
					scaledMode = true;
					autoResizeGuest = true;
					applyDisplayScale();
					showStatus('Virtual Screen 1: Auto-fit');
				} else {
					scaledMode = false;
					autoResizeGuest = false;
					scalePercent = pct;
					applyDisplayScale();
					showStatus(`Virtual Screen 1 scale: ${pct}%`);
				}
			};

			const togglePause = (): void => {
				if (!session.getInstance()) return;
				if (session.isPaused()) {
					session.resume();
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
				const lockEl = document.pointerLockElement;
				return Boolean(lockEl && (screenEl.contains(lockEl) || lockEl === document.body));
			};

			const releasePointerLock = (): void => {
				if (document.pointerLockElement) document.exitPointerLock?.();
			};

			const toggleMouseIntegration = (): void => {
				mouseIntegration = !mouseIntegration;
				if (mouseIntegration) {
					releasePointerLock();
					showStatus('Mouse integration enabled');
				} else {
					if (session.isRunning()) session.lockMouse();
					showStatus(`Mouse captured (press ${hostKeyLabel(vm.hostKey)} to release)`);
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

				setLedState(leds.get('video'), true, 'Display / Screenshot (click to capture PNG)');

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

			// Modal helpers
			const closeActiveModal = (): void => {
				if (activeModal) {
					activeModal.remove();
					activeModal = null;
					screenEl.focus({ preventScroll: true });
				}
			};

			const showModal = (title: string, bodyEl: HTMLElement, footerButtons: HTMLElement[]): void => {
				closeActiveModal();
				const backdrop = document.createElement('div');
				backdrop.className = 'vibebox-modal-backdrop';

				const dialog = document.createElement('div');
				dialog.className = 'vibebox-modal';
				dialog.setAttribute('role', 'dialog');
				dialog.setAttribute('aria-modal', 'true');

				const header = document.createElement('div');
				header.className = 'vibebox-modal-header';
				header.textContent = title;

				const body = document.createElement('div');
				body.className = 'vibebox-modal-body';
				body.appendChild(bodyEl);

				const footer = document.createElement('div');
				footer.className = 'vqt-dialog-footer';
				for (const btn of footerButtons) footer.appendChild(btn);

				dialog.append(header, body, footer);
				backdrop.appendChild(dialog);
				backdrop.addEventListener('click', (ev) => {
					if (ev.target === backdrop) closeActiveModal();
				});
				mainWin.element.appendChild(backdrop);
				activeModal = backdrop;
			};

			// Authentic VirtualBox "Close Virtual Machine" dialog
			const openCloseVmDialog = (): void => {
				const content = document.createElement('div');
				content.className = 'vibebox-close-dialog';

				const lead = document.createElement('p');
				lead.className = 'vibebox-modal-lead';
				lead.textContent = `You want to close the virtual machine "${vm.name}":`;
				content.appendChild(lead);

				const options: Array<{ value: 'save' | 'acpi' | 'poweroff'; label: string; desc: string }> = [
					{
						value: 'save',
						label: 'Save the machine state',
						desc: 'Next time this machine is started, it will be restored from the saved state and continue execution.',
					},
					{
						value: 'acpi',
						label: 'Send the shutdown signal',
						desc: 'Sends an ACPI power button signal so the guest OS can perform a clean shutdown.',
					},
					{
						value: 'poweroff',
						label: 'Power off the machine',
						desc: 'Immediately powers off the virtual machine without a clean guest shutdown.',
					},
				];

				let selected: 'save' | 'acpi' | 'poweroff' = 'poweroff';
				const radioName = `vibebox-close-mode-${vmId}`;

				for (const opt of options) {
					const row = document.createElement('label');
					row.className = 'vibebox-radio-row';
					const radio = document.createElement('input');
					radio.type = 'radio';
					radio.name = radioName;
					radio.value = opt.value;
					radio.checked = opt.value === selected;
					radio.addEventListener('change', () => {
						if (radio.checked) selected = opt.value;
					});
					const textWrap = document.createElement('div');
					textWrap.className = 'vibebox-radio-text';
					const strong = document.createElement('div');
					strong.className = 'vibebox-radio-label';
					strong.textContent = opt.label;
					const small = document.createElement('div');
					small.className = 'vibebox-radio-desc';
					small.textContent = opt.desc;
					textWrap.append(strong, small);
					row.append(radio, textWrap);
					content.appendChild(row);
				}

				const cancelBtn = document.createElement('button');
				cancelBtn.type = 'button';
				cancelBtn.className = 'vqt-pushbutton';
				cancelBtn.textContent = 'Cancel';
				cancelBtn.addEventListener('click', closeActiveModal);

				const okBtn = document.createElement('button');
				okBtn.type = 'button';
				okBtn.className = 'vqt-pushbutton vqt-default';
				okBtn.textContent = 'OK';
				okBtn.addEventListener('click', () => {
					okBtn.disabled = true;
					void (async () => {
						if (selected === 'save') {
							showStatus('Saving machine state...');
							try {
								const [stateBytes, previewDataUrl] = await Promise.all([
									session.saveState(),
									Promise.resolve(session.capturePreview() ?? undefined),
								]);
								const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
								vibeBoxStore.addSnapshot(vmId, {
									id: `snap-${Date.now().toString(36)}`,
									name: `Saved State (${stamp})`,
									description: 'Machine state saved on close.',
									createdAt: Date.now(),
									stateBytes,
									previewDataUrl,
								});
								preserveSavedState = true;
							} catch (error) {
								showStatus(`Failed to save state: ${String(error)}`);
								okBtn.disabled = false;
								return;
							}
							closeActiveModal();
							windowHandle.close();
							return;
						}

						if (selected === 'acpi') {
							closeActiveModal();
							triggerAcpiShutdown(true);
							return;
						}

						closeActiveModal();
						windowHandle.close();
					})();
				});

				showModal('Close Virtual Machine', content, [cancelBtn, okBtn]);
			};

			// Authentic VirtualBox Reset Confirmation Dialog
			const openResetConfirmDialog = (): void => {
				if (!session.getInstance()) return;
				const content = document.createElement('div');
				const msg = document.createElement('p');
				msg.className = 'vibebox-modal-lead';
				msg.textContent = `Are you sure you want to reset the virtual machine "${vm.name}"? Any unsaved data in the guest will be lost.`;
				content.appendChild(msg);

				const cancelBtn = document.createElement('button');
				cancelBtn.type = 'button';
				cancelBtn.className = 'vqt-pushbutton';
				cancelBtn.textContent = 'Cancel';
				cancelBtn.addEventListener('click', closeActiveModal);

				const resetBtn = document.createElement('button');
				resetBtn.type = 'button';
				resetBtn.className = 'vqt-pushbutton vqt-default';
				resetBtn.textContent = 'Reset';
				resetBtn.addEventListener('click', () => {
					closeActiveModal();
					startBiosSplash();
					session.reset();
					emulatorReady = true;
					syncPauseOverlay();
					showStatus('Machine reset');
					updateWindowTitle();
				});

				showModal('vibeBox - Question', content, [cancelBtn, resetBtn]);
			};

			// Authentic VirtualBox Session Information Dialog
			const openSessionInfoDialog = (): void => {
				const stats = session.getStats();
				const native = session.getNativeDisplaySize();
				const adapter = vm.adapters[0];

				const content = document.createElement('div');
				content.style.display = 'flex';
				content.style.flexDirection = 'column';
				content.style.gap = '6px';

				const rows: Array<[string, string]> = [
					['Machine Name', vm.name],
					['Operating System', vm.osLabel],
					['State', stateTitleTag(vibeBoxStore.getState(vmId))],
					['Base Memory', `${vm.memoryMb} MB`],
					['Video Memory', `${vm.vgaMemoryMb} MB`],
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
				closeBtn.addEventListener('click', closeActiveModal);

				showModal(`${vm.name} - Session Information`, content, [closeBtn]);
			};

			const openTakeSnapshotDialog = (): void => {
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
				cancelBtn.addEventListener('click', closeActiveModal);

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
								stateBytes,
								previewDataUrl,
							});
							closeActiveModal();
							showStatus(`Snapshot "${snapName}" saved (${Math.round(stateBytes.byteLength / 1024)} KB)`);
						} catch (error) {
							okBtn.disabled = false;
							showStatus(`Snapshot failed: ${String(error)}`);
						}
					})();
				});

				showModal('Take Snapshot of Virtual Machine', content, [cancelBtn, okBtn]);
				nameInput.focus();
				nameInput.select();
			};

			const openAboutDialog = (): void => {
				const content = document.createElement('div');
				content.className = 'vibebox-about-dialog';
				content.innerHTML =
					`<div class="vibebox-about-head"><div>` +
					`<div class="vibebox-about-title">vibeBox Virtual Machine</div>` +
					`<div class="vibebox-about-sub">v86 x86 Virtualizer on vibeOS</div>` +
					`</div></div>` +
					`<p class="vibebox-about-text">Running <strong>${vm.name}</strong> with ${vm.memoryMb} MB RAM, ` +
					`${vm.vgaMemoryMb} MB VGA memory, and virtual networking.</p>`;

				const okBtn = document.createElement('button');
				okBtn.type = 'button';
				okBtn.className = 'vqt-pushbutton vqt-default';
				okBtn.textContent = 'Close';
				okBtn.addEventListener('click', closeActiveModal);

				showModal('About vibeBox', content, [okBtn]);
			};

			const triggerAcpiShutdown = (closeAfter = false): void => {
				const inst = session.getInstance();
				showStatus('Sending ACPI shutdown signal...');
				try {
					inst?.bus?.send('acpi-power-button');
				} catch {
					// guest may not support ACPI power button
				}
				if (closeAfter) {
					window.setTimeout(() => {
						if (!closed) windowHandle.close();
					}, 900);
				}
			};

			// Exact VirtualBox Runtime Menu Bar: Machine, View, Input, Devices, Help
			const menubar = createVBoxMenubar(
				[
					{
						label: '_Machine',
						rows: (): VBoxMenuRow[] => [
							{
								label: '_Settings...',
								accel: 'Host+S',
								sensitive: Boolean(callbacks?.openSettings),
								activate: () => callbacks?.openSettings?.(vmId, undefined, windowHandle),
							},
							{
								label: 'Take _Snapshot...',
								accel: 'Host+T',
								sensitive: Boolean(session.getInstance()),
								activate: openTakeSnapshotDialog,
							},
							{
								label: 'Session _Information...',
								accel: 'Host+N',
								activate: openSessionInfoDialog,
							},
							'separator',
							{
								label: '_Pause',
								accel: 'Host+P',
								kind: 'check',
								checked: session.isPaused(),
								sensitive: Boolean(session.getInstance()),
								activate: togglePause,
							},
							{
								label: '_Reset',
								accel: 'Host+R',
								sensitive: Boolean(session.getInstance()),
								activate: openResetConfirmDialog,
							},
							'separator',
							{
								label: '_ACPI Shutdown',
								accel: 'Host+H',
								sensitive: Boolean(session.getInstance()),
								activate: () => triggerAcpiShutdown(false),
							},
							{
								label: '_Close...',
								accel: 'Host+Q',
								activate: openCloseVmDialog,
							},
						],
					},
					{
						label: '_View',
						rows: (): VBoxMenuRow[] => [
							{
								label: '_Full-screen Mode',
								accel: 'Host+F',
								kind: 'check',
								checked: fullscreenMode,
								activate: toggleFullscreenMode,
							},
							{
								label: 'Seam_less Mode',
								accel: 'Host+L',
								kind: 'check',
								checked: seamlessMode,
								activate: toggleSeamlessMode,
							},
							{
								label: '_Scaled Mode',
								accel: 'Host+C',
								kind: 'check',
								checked: scaledMode,
								activate: toggleScaledMode,
							},
							{
								label: '_Adjust Window Size',
								accel: 'Host+A',
								sensitive: !fullscreenMode,
								activate: adjustWindowSize,
							},
							{
								label: 'Auto-resize _Guest Display',
								accel: 'Host+G',
								kind: 'check',
								checked: autoResizeGuest,
								activate: toggleAutoResizeGuest,
							},
							'separator',
							{
								label: 'Take Screensh_ot...',
								accel: 'Host+E',
								activate: takeScreenshot,
							},
							'separator',
							{
								label: 'Virtual Screen 1: Auto-fit',
								kind: 'radio',
								checked: scaledMode || autoResizeGuest,
								activate: () => setVirtualScreenScale('auto'),
							},
							...([100, 125, 150, 175, 200] as const).map((pct): VBoxMenuRow => ({
								label: `Virtual Screen 1: Scale to ${pct}%`,
								kind: 'radio',
								checked: !scaledMode && !autoResizeGuest && scalePercent === pct,
								activate: () => setVirtualScreenScale(pct),
							})),
							'separator',
							{
								label: 'Show _Keyboard Input Bar',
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
						label: '_Input',
						rows: (): VBoxMenuRow[] => [
							{
								label: 'Keyboard: Insert _Ctrl-Alt-Del',
								accel: 'Host+Del',
								sensitive: Boolean(session.getInstance()),
								activate: () => {
									void session.sendCtrlAltDel();
									showStatus('Sent Ctrl+Alt+Del');
								},
							},
							{
								label: 'Keyboard: Insert Ctrl-Alt-_Backspace',
								accel: 'Host+Backspace',
								sensitive: Boolean(session.getInstance()),
								activate: () => {
									void session.sendCtrlAltBackspace();
									showStatus('Sent Ctrl+Alt+Backspace');
								},
							},
							{
								label: 'Keyboard: Insert _F12 (Boot Menu)',
								activate: () => {
									if (splashPhase !== 'hidden') {
										openBootMenu();
									} else {
										void session.sendScancodes([0x58, 0xd8]);
										showStatus('Sent F12');
									}
								},
							},
							{
								label: 'Keyboard: _Soft Keyboard...',
								kind: 'check',
								checked: keybarOpen,
								activate: () => {
									keybarOpen = !keybarOpen;
									keybarEl.hidden = !keybarOpen;
									if (keybarOpen) keyInput.focus();
								},
							},
							'separator',
							{
								label: '_Mouse Integration',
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
								label: `Optical _Drives (${vm.storage.cdrom?.label || 'Empty'})...`,
								sensitive: Boolean(callbacks?.openSettings),
								activate: () => callbacks?.openSettings?.(vmId, 'storage', windowHandle),
							},
							'separator',
							{
								label: 'Network: Connect _Network Adapter',
								kind: 'check',
								checked: session.isCableConnected(),
								sensitive: Boolean(vm.adapters[0]?.enabled && vm.adapters[0].attachment !== 'none'),
								activate: toggleNetworkCable,
							},
							{
								label: 'Network: Network _Settings...',
								sensitive: Boolean(callbacks?.openSettings),
								activate: () => callbacks?.openSettings?.(vmId, 'network', windowHandle),
							},
							'separator',
							{
								label: '_Shared Clipboard (Bidirectional)',
								kind: 'check',
								checked: sharedClipboard,
								activate: () => {
									sharedClipboard = !sharedClipboard;
									showStatus(sharedClipboard ? 'Shared Clipboard: Bidirectional' : 'Shared Clipboard: Disabled');
								},
							},
							{
								label: '_Audio: Audio Output',
								kind: 'check',
								checked: !session.isAudioMuted(),
								activate: toggleAudioMute,
							},
							{
								label: '_USB: USB Settings...',
								sensitive: Boolean(callbacks?.openSettings),
								activate: () => callbacks?.openSettings?.(vmId, 'usb', windowHandle),
							},
						],
					},
					{
						label: '_Help',
						rows: (): VBoxMenuRow[] => [
							{ label: '_About vibeBox...', activate: openAboutDialog },
						],
					},
				],
				{
					label: `${vm.name} menu`,
					onClose: () => {
						if (!closed && !activeModal) screenEl.focus({ preventScroll: true });
					},
				}
			);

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
					document.fullscreenElement === mainWin.element ||
					windowHandle.element.contains(activeEl) ||
					windowHandle.element.classList.contains('vo-active')
				);
			};

			const onWindowKeyDown = (event: KeyboardEvent): void => {
				if (closed) return;
				const activeNow = isRuntimeActive();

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

				// VirtualBox Host+<key> shortcuts while Host Key is held
				if (hostKeyHeld && activeNow && !activeModal) {
					const k = event.key.toLowerCase();
					let handled = true;
					if (k === 'f') toggleFullscreenMode();
					else if (k === 'c') toggleScaledMode();
					else if (k === 'a') adjustWindowSize();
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
						if (emulatorReady || session.isRunning()) finishSplashWithBlink();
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
				session.setFocused(false);
			};

			const onPointerLockChange = (): void => {
				if (closed) return;
				syncLeds();
				if (isPointerLocked()) {
					showStatus(`Mouse captured. Press ${hostKeyLabel(vm.hostKey)} to release.`);
				} else {
					showStatus(session.isPaused() ? 'Paused' : 'Running');
				}
			};

			document.addEventListener('pointerlockchange', onPointerLockChange);
			window.addEventListener('keydown', onWindowKeyDown, true);
			window.addEventListener('keyup', onWindowKeyUp, true);
			window.addEventListener('blur', onWindowBlur);

			screenEl.addEventListener('pointerdown', () => {
				screenEl.focus({ preventScroll: true });
				session.setFocused(true);
				session.setKeyboardEnabled(true);
			});

			screenEl.addEventListener('click', () => {
				if (closed || !session.isRunning() || session.isPaused() || splashPhase !== 'hidden' || activeModal) return;
				if (!mouseIntegration && !isPointerLocked()) {
					session.lockMouse();
				}
			});

			screenEl.addEventListener('focus', () => {
				session.setFocused(true);
				session.setKeyboardEnabled(true);
			});

			screenEl.addEventListener('blur', () => {
				session.setFocused(false);
				session.setKeyboardEnabled(false);
			});

			// Watch store updates (e.g. if user changes VM Settings while runtime is open)
			const unsubStore = vibeBoxStore.subscribe(() => {
				if (closed) return;
				const latest = vibeBoxStore.getVm(vmId);
				if (latest) {
					vm = latest;
					fsVmName.textContent = vm.name;
					applyChromeVisibility();
				}
				updateWindowTitle();
				syncLeds();
			});

			// Periodic 1s LED telemetry refresh + 4s lightweight downscaled preview capture
			const previewInterval = window.setInterval(() => {
				if (closed) return;
				previewTickCounter++;
				if (
					previewTickCounter % 4 === 0 &&
					splashPhase === 'hidden' &&
					session.isRunning() &&
					!session.isPaused() &&
					!document.hidden
				) {
					session.capturePreview();
				}
				syncLeds();
			}, 1000);

			// Session lifecycle
			const startSession = async (cold = false): Promise<void> => {
				startBiosSplash();
				showStatus(`Starting ${vm.name}...`);
				await session.start(
					screenEl,
					{
						onProgress: (label, fraction) => {
							if (closed) return;
							const pct = Math.round(fraction * 100);
							splashDownloadPct = pct;
							splashStatusText = pct > 0 ? `${label} (${pct}%)` : label;
							if (splashPhase === 'splash') renderBiosCanvas();
							showStatus(splashStatusText);
						},
						onReady: () => {
							if (closed) return;
							emulatorReady = true;
							splashDownloadPct = 100;
							showStatus('Running');
							updateWindowTitle();
							syncPauseOverlay();
							syncLeds();
							applyDisplayScale();
							maybeDismissSplash();
						},
						onError: (msg) => {
							if (closed) return;
							splashErrorText = `Boot error: ${msg}`;
							if (splashPhase === 'splash') renderBiosCanvas();
							showStatus(`Error: ${msg}`);
							updateWindowTitle();
						},
						onDiskActivity: (drive, kind) => {
							if (closed) return;
							pulseLed(drive, kind);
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
						onScreenSize: () => {
							if (closed) return;
							applyDisplayScale();
						},
						onStopped: () => {
							if (closed) return;
							syncPauseOverlay();
							updateWindowTitle();
							syncLeds();
						},
					},
					{ cold }
				);
			};

			const restartWithCurrentConfig = async (cold = true): Promise<void> => {
				const prev = session;
				await prev.destroy();
				if (closed) return;
				session = new V86Session(vm);
				runtimeWindows.set(vmId, { vmId, win: windowHandle, session });
				await startSession(cold);
			};

			syncLeds();
			updateWindowTitle();
			applyDisplayScale();
			void startSession(false);

			return () => {
				closed = true;
				hostKeyHeld = false;
				hostKeyComboUsed = false;
				releasePointerLock();
				if (document.fullscreenElement === mainWin.element && document.exitFullscreen) {
					void document.exitFullscreen().catch(() => {});
				}
				document.removeEventListener('fullscreenchange', onDocumentFullscreenChange);
				document.removeEventListener('pointerlockchange', onPointerLockChange);
				window.removeEventListener('keydown', onWindowKeyDown, true);
				window.removeEventListener('keyup', onWindowKeyUp, true);
				window.removeEventListener('blur', onWindowBlur);
				viewportResizeObserver.disconnect();
				window.clearInterval(previewInterval);
				if (splashMinTimer) window.clearTimeout(splashMinTimer);
				if (splashBlinkTimer) window.clearTimeout(splashBlinkTimer);
				for (const item of leds.values()) {
					if (item.timer) window.clearTimeout(item.timer);
				}
				unsubStore();
				closeActiveModal();
				menubar.dispose();

				const currentEntry = runtimeWindows.get(vmId);
				if (currentEntry && currentEntry.win === windowHandle) {
					runtimeWindows.delete(vmId);
				}

				const finalState: VmState = preserveSavedState ? 'saved' : 'powered-off';
				void session.destroy().finally(() => {
					vibeBoxStore.setState(vmId, finalState);
				});
			};
		},
	});

	return win;
}
