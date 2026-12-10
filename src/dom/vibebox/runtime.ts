// vibeBox VM Runtime Window: VirtualBox-style menubar with Host+ shortcuts, pure-black VGA BIOS splash + F12 Boot Menu,
// ResizeObserver-driven View modes (Scaled / Auto-fit / Adjust Window Size / Full-screen mini-toolbar), and live 16px PNG LED status bar.
import './vibebox.css';
import '../windowContextMenu.css';
import '../gtkMenubar.css';
import type { DesktopAPI, DesktopWindow } from '../types';
import { assetUrl } from '../types';
import { QMainWindow, QStatusBar } from '../../vqt/widgets';
import {
	VIBEDOS_NET_TOOLS_SLOT,
	defaultEnable3d,
	defaultGraphicsController,
	is3dCapableController,
	vibeBoxStore,
	vboxIcon,
} from './model';
import type { VmConfig, VmState } from './model';
import { V86Session } from './v86Bridge';
import { UnkernelSession } from './unkernelBridge';
import { DosWasmXSession } from './dosWasmXBridge';
import { VibeDosSession } from './vibeDosBridge';
import { activeVmSessions, type VmSession } from './session';

function createVmSession(vm: VmConfig): VmSession {
	if (vm.engine === 'unkernel') return new UnkernelSession(vm);
	if (vm.engine === 'doswasmx') return new DosWasmXSession(vm);
	if (vm.engine === 'vibedos') return new VibeDosSession(vm);
	return new V86Session(vm);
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
	saveStateAndClose: () => Promise<boolean>;
	acpiShutdown: (closeAfter?: boolean) => void;
	powerOffAndClose: () => void;
}

const runtimeWindows = new Map<string, RuntimeEntry>();

export function getRunningRuntimeWindow(vmId: string): DesktopWindow | undefined {
	return runtimeWindows.get(vmId)?.win;
}

export function focusVmRuntime(vmId: string): boolean {
	const entry = runtimeWindows.get(vmId);
	if (!entry) return false;
	entry.win.focus();
	// Re-assert focus on the next frame so a dblclick/click event on the Manager
	// window cannot bubble or trigger focusin and pull Manager back on top.
	if (typeof requestAnimationFrame === 'function') {
		requestAnimationFrame(() => {
			if (runtimeWindows.get(vmId) === entry) entry.win.focus();
		});
	}
	return true;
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
		stateBytes,
		previewDataUrl,
		savedState: true,
	});
	await session.destroy();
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
		vibeBoxStore.setState(vmId, 'powered-off');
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

// GTK-themed menubar with 16px PNG icons, nested submenu flyouts, and right-aligned Host+ accelerator hints.
interface VBoxMenuEntry {
	label: string;
	icon?: string;
	accel?: string;
	kind?: 'check' | 'radio';
	checked?: boolean;
	sensitive?: boolean;
	activate?: () => void;
	submenu?: () => VBoxMenuRow[];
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

	interface OpenSubmenu {
		popup: HTMLElement;
		items: OpenItem[];
		selected: OpenItem | null;
		parentItem: OpenItem;
	}

	let open: {
		index: number;
		popup: HTMLElement;
		items: OpenItem[];
		selected: OpenItem | null;
		submenu: OpenSubmenu | null;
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

	const closeSubmenu = (): void => {
		if (!open?.submenu) return;
		open.submenu.popup.remove();
		open.submenu.parentItem.element.setAttribute('aria-expanded', 'false');
		open.submenu = null;
	};

	const select = (item: OpenItem | null): void => {
		if (!open || open.selected === item) return;
		open.selected?.element.classList.remove('vo-selected');
		open.selected = item;
		item?.element.classList.add('vo-selected');
		if (item) open.popup.setAttribute('aria-activedescendant', item.element.id);
		else open.popup.removeAttribute('aria-activedescendant');
	};

	const selectSub = (item: OpenItem | null): void => {
		if (!open?.submenu || open.submenu.selected === item) return;
		open.submenu.selected?.element.classList.remove('vo-selected');
		open.submenu.selected = item;
		item?.element.classList.add('vo-selected');
		if (item) open.submenu.popup.setAttribute('aria-activedescendant', item.element.id);
		else open.submenu.popup.removeAttribute('aria-activedescendant');
	};

	const stepList = (
		items: OpenItem[],
		current: OpenItem | null,
		direction: 1 | -1,
		fromEdge: boolean
	): OpenItem | null => {
		const activeItems = items.filter(sensitive);
		if (!activeItems.length) return null;
		const index = fromEdge || !current ? -1 : activeItems.indexOf(current);
		return index < 0
			? direction > 0
				? activeItems[0]
				: activeItems[activeItems.length - 1]
			: activeItems[(index + direction + activeItems.length) % activeItems.length];
	};

	const step = (direction: 1 | -1, fromEdge = false): void => {
		if (!open) return;
		if (open.submenu) {
			selectSub(stepList(open.submenu.items, open.submenu.selected, direction, fromEdge));
		} else {
			select(stepList(open.items, open.selected, direction, fromEdge));
		}
	};

	const close = (): void => {
		if (!open) return;
		closeSubmenu();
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

	const openSubmenuFor = (item: OpenItem, focusFirst = false): void => {
		if (!open || !item.entry.submenu || !sensitive(item)) return;
		if (open.submenu?.parentItem === item) {
			if (focusFirst && !open.submenu.selected) {
				selectSub(stepList(open.submenu.items, null, 1, true));
			}
			return;
		}
		closeSubmenu();
		const built = build(item.entry.submenu(), open.mnemonics, true);
		built.popup.style.zIndex = '12002';
		document.body.append(built.popup);
		const anchor = item.element.getBoundingClientRect();
		const { width, height } = built.popup.getBoundingClientRect();
		const left =
			anchor.right + width <= innerWidth - 4
				? anchor.right - 2
				: Math.max(4, anchor.left - width + 2);
		const top = Math.max(4, Math.min(anchor.top - 2, innerHeight - height - 4));
		built.popup.style.left = `${Math.round(left)}px`;
		built.popup.style.top = `${Math.round(top)}px`;
		item.element.setAttribute('aria-expanded', 'true');
		open.submenu = {
			popup: built.popup,
			items: built.items,
			selected: null,
			parentItem: item,
		};
		if (focusFirst) {
			selectSub(stepList(built.items, null, 1, true));
		}
	};

	const activate = (item: OpenItem): void => {
		if (!sensitive(item)) return;
		if (item.entry.submenu) {
			openSubmenuFor(item, true);
			return;
		}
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
			open.submenu?.popup.classList.add('vo-mnemonics');
			bar.classList.add('vo-mnemonics');
			return;
		}
		if (event.key === 'Escape') {
			if (open.submenu) {
				closeSubmenu();
				return;
			}
			return close();
		}
		if (event.key === 'ArrowDown') return step(1);
		if (event.key === 'ArrowUp') return step(-1);
		if (event.key === 'Home') return step(1, true);
		if (event.key === 'End') return step(-1, true);
		if (event.key === 'ArrowRight') {
			if (!open.submenu && open.selected?.entry.submenu && sensitive(open.selected)) {
				openSubmenuFor(open.selected, true);
				return;
			}
			const next = (open.index + 1) % heads.length;
			show(next, null, true);
			return;
		}
		if (event.key === 'ArrowLeft') {
			if (open.submenu) {
				closeSubmenu();
				return;
			}
			const prev = (open.index - 1 + heads.length) % heads.length;
			show(prev, null, true);
			return;
		}
		if (event.key === 'Enter' || event.key === ' ') {
			const target = open.submenu ? open.submenu.selected : open.selected;
			if (target) activate(target);
			return;
		}
		if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return;
		const key = event.key.toLowerCase();
		const activeList = open.submenu ? open.submenu.items : open.items;
		const matches = activeList.filter((item) => item.mnemonic === key && sensitive(item));
		if (matches.length === 1) activate(matches[0]);
		else if (matches.length > 1) {
			const current = open.submenu ? open.submenu.selected : open.selected;
			const index = current ? matches.indexOf(current) : -1;
			const next = matches[(index + 1) % matches.length];
			if (open.submenu) selectSub(next);
			else select(next);
		}
	};

	const build = (
		rows: VBoxMenuRow[],
		mnemonics: boolean,
		isSubmenu = false
	): { popup: HTMLElement; items: OpenItem[] } => {
		const popup = document.createElement('div');
		popup.className = 'vo-window-popup vo-gtk-menu vo-gtk-menubar-menu';
		popup.classList.toggle('vo-mnemonics', mnemonics);
		popup.setAttribute('role', 'menu');
		popup.tabIndex = -1;
		popup.style.minWidth = isSubmenu ? '185px' : '220px';
		const font = getComputedStyle(bar);
		popup.style.fontFamily = font.fontFamily;
		popup.style.fontSize = font.fontSize;
		popup.style.fontWeight = font.fontWeight;
		popup.style.fontStyle = font.fontStyle;

		const items: OpenItem[] = [];
		const hasToggles = rows.some((row) => row !== 'separator' && row.kind);
		const hasIcons = rows.some((row) => row !== 'separator' && row.icon);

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
			if (row.submenu) {
				node.setAttribute('aria-haspopup', 'menu');
				node.setAttribute('aria-expanded', 'false');
			}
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

			if (hasIcons) {
				const iconSlot = document.createElement('span');
				iconSlot.className = 'vibebox-menu-icon';
				if (row.icon) {
					const img = document.createElement('img');
					img.src = VBOX_ICON_URL(row.icon);
					img.width = 16;
					img.height = 16;
					img.alt = '';
					img.draggable = false;
					iconSlot.appendChild(img);
				}
				node.append(iconSlot);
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
			} else if (row.submenu) {
				const arrow = document.createElement('span');
				arrow.className = 'vo-gtk-menu-arrow';
				node.append(arrow);
			}

			const item: OpenItem = { element: node, entry: row, mnemonic };
			items.push(item);
			popup.append(node);

			node.addEventListener('pointermove', (event) => {
				if (!open) return;
				if (open.press && Math.hypot(event.clientX - open.press.x, event.clientY - open.press.y) > 3) {
					open.press = null;
				}
				if (isSubmenu) {
					selectSub(sensitive(item) ? item : null);
				} else {
					select(sensitive(item) ? item : null);
					if (item.entry.submenu && sensitive(item)) {
						openSubmenuFor(item, false);
					} else {
						closeSubmenu();
					}
				}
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

		popup.addEventListener('pointerleave', () => {
			if (isSubmenu) selectSub(null);
			else if (!open?.submenu) select(null);
		});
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
			closeSubmenu();
			previous.popup.remove();
			heads[previous.index].head.classList.remove('vo-selected');
			heads[previous.index].head.setAttribute('aria-expanded', 'false');
		}
		const { head, menu } = heads[index];
		const { popup, items } = build(menu.rows(), mnemonics, false);
		const shield = previous?.shield ?? makeShield();
		if (!previous) document.body.append(shield);
		document.body.append(popup);
		const focus = previous ? previous.focus : document.activeElement;
		open = {
			index,
			popup,
			items,
			selected: null,
			submenu: null,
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

function cleanVmDisplayName(name: string): string {
	return name.replace(/\s*\(vibeDOS\)\s*$/i, '').trim() || name;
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
		existing.win.focus();
		return existing.win;
	}

	const initialVm = vibeBoxStore.getVm(vmId);
	if (!initialVm) return null;

	let vm: VmConfig = initialVm;
	let session: VmSession = createVmSession(vm);
	let allowClose = false;
	let requestCloseDialog: (() => void) | null = null;

	const isHiResGuest = vm.presetKey === 'windowsxp' || Boolean(vm.stateImageUrl);
	const defaultWinWidth = isHiResGuest
		? Math.min(820, Math.max(700, window.innerWidth - 32))
		: 700;
	const defaultWinHeight = isHiResGuest
		? Math.min(680, Math.max(500, window.innerHeight - 56))
		: 500;

	const win = api.openWindow({
		title: `${cleanVmDisplayName(vm.name)} [Running] - vibeBox`,
		appId: 'vibebox-runtime',
		icon: 'apps/24/bash.png',
		width: defaultWinWidth,
		height: defaultWinHeight,
		minWidth: 420,
		minHeight: 320,
		resizable: true,
		beforeClose: () => {
			if (allowClose) return true;
			const st = vibeBoxStore.getState(vmId);
			if (st === 'running' || st === 'paused') {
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
			let sharedClipboardMode: 'disabled' | 'host-to-guest' | 'guest-to-host' | 'bidirectional' = 'disabled';
			let dragAndDropMode: 'disabled' | 'host-to-guest' | 'guest-to-host' | 'bidirectional' = 'disabled';
			let mouseIntegration = true;
			let guestAbsoluteMouse = false;
			let hostKeyHeld = false;
			let hostKeyComboUsed = false;
			const childDialogs = new ChildDialogTracker();
			let closeDialogWin: DesktopWindow | null = null;
			let closeDialogOpen = false;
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

			let pendingRestoreBytes: ArrayBuffer | null = null;
			if (callbacks?.restoreSnapshotBytes) {
				pendingRestoreBytes = callbacks.restoreSnapshotBytes;
				vibeBoxStore.clearDiscardedSavedState(vmId);
			} else if (!callbacks?.cold) {
				const suspended = vibeBoxStore.getSuspendedState(vmId);
				if (suspended) {
					pendingRestoreBytes = suspended.stateBytes;
					vibeBoxStore.clearSuspendedState(vmId);
				}
			}
			const initialColdBoot =
				Boolean(callbacks?.cold) ||
				Boolean(pendingRestoreBytes) ||
				vibeBoxStore.isSavedStateDiscarded(vmId);

			const performSaveStateAndClose = async (): Promise<boolean> => {
				if (closed) return false;
				showStatus('Saving machine state...');
				try {
					const [stateBytes, previewDataUrl] = await Promise.all([
						session.saveState(),
						Promise.resolve(session.capturePreview() ?? undefined),
					]);
					const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
					vibeBoxStore.setSuspendedState(vmId, stateBytes, previewDataUrl);
					vibeBoxStore.addSnapshot(vmId, {
						id: `snap-${Date.now().toString(36)}`,
						name: `Saved State (${stamp})`,
						description: 'Machine state saved on close.',
						createdAt: Date.now(),
						stateBytes,
						previewDataUrl,
						savedState: true,
					});
					preserveSavedState = true;
				} catch (error) {
					showStatus(`Failed to save state: ${String(error)}`);
					return false;
				}
				allowClose = true;
				if (closeDialogWin) {
					closeDialogWin.close();
				}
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
				saveStateAndClose: performSaveStateAndClose,
				acpiShutdown: (closeAfter = false) => triggerAcpiShutdown(closeAfter),
				powerOffAndClose: performPowerOffAndClose,
			});
			windowHandle.focus();
			if (typeof requestAnimationFrame === 'function') {
				requestAnimationFrame(() => {
					if (!closed && runtimeWindows.get(vmId)?.win === windowHandle) {
						windowHandle.focus();
					}
				});
			}

			const mainWin = new QMainWindow();
			mainWin.element.classList.add('vibebox-runtime');

			const statusBar = new QStatusBar();
			statusBar.element.classList.add('vibebox-statusbar');

			const updateWindowTitle = (): void => {
				const st = vibeBoxStore.getState(vmId);
				windowHandle.setTitle(`${cleanVmDisplayName(vm.name)} [${stateTitleTag(st)}] - vibeBox`);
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
			biosOverlay.appendChild(biosCanvas);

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
				{ key: '1', label: '1) Floppy', dev: 'fda' },
				{ key: '2', label: '2) Hard Disk', dev: 'hda' },
				{ key: '3', label: '3) CD-ROM', dev: 'cdrom' },
				{ key: '4', label: '4) LAN', dev: 'lan' },
				{ key: 'b', label: 'b) Continue booting' },
			];

			const renderBiosCanvas = (): void => {
				if (!biosCtx) return;
				const W = BIOS_W;
				const H = BIOS_H;
				biosCtx.setTransform(biosDpr, 0, 0, biosDpr, 0, 0);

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
						const noticeLines = wrapBiosLines(biosCtx, bootMenuNotice, W - 64, 3);
						noticeLines.forEach((line, idx) => biosCtx.fillText(line, 32, 330 + idx * 18));
					}

					biosCtx.fillStyle = '#ffffff';
					biosCtx.fillText('Select a boot device [1-4, b] or use Up/Down + Enter:', 32, H - 56);
					biosCtx.fillStyle = '#999999';
					biosCtx.fillText('Press Esc to continue booting.', 32, H - 34);
					return;
				}

				// Clean authentic BIOS splash: pure black screen, crisp white "vibeOS" centered,
				// minimal white VGA monospace info in top-left and F12 prompt in bottom-left.
				const engineTag =
					vm.engine === 'unkernel'
						? 'unkernel SMP'
						: vm.engine === 'doswasmx'
							? 'DosWasmX'
							: vm.engine === 'vibedos'
								? 'vibeDOS'
								: 'v86';
				biosCtx.font = '13px "DejaVu Sans Mono", "Liberation Mono", monospace';
				biosCtx.textAlign = 'left';
				biosCtx.fillStyle = '#cccccc';
				biosCtx.fillText(`vibeOS BIOS (${engineTag})`, 20, 18);
				biosCtx.fillStyle = '#888888';
				biosCtx.fillText(`${cleanVmDisplayName(vm.name)}  |  ${vm.memoryMb} MB Base Memory`, 20, 36);

				// Crisp white "vibeOS" centered
				biosCtx.textAlign = 'center';
				biosCtx.textBaseline = 'middle';
				biosCtx.fillStyle = '#ffffff';
				biosCtx.font = '600 46px "DejaVu Sans", "Liberation Sans", sans-serif';
				biosCtx.fillText('vibeOS', W / 2, H / 2 - 24);

				// Subtle status/download line only when streaming or on error (wrapped cleanly)
				biosCtx.font = '13px "DejaVu Sans Mono", "Liberation Mono", monospace';
				biosCtx.textBaseline = 'top';
				if (splashErrorText) {
					biosCtx.fillStyle = '#ff6b6b';
					const errLines = wrapBiosLines(biosCtx, splashErrorText, W - 48, 6);
					errLines.forEach((line, idx) => biosCtx.fillText(line, W / 2, H / 2 + 22 + idx * 18));
				} else if (splashDownloadPct >= 0 && splashDownloadPct < 100) {
					biosCtx.fillStyle = '#aaaaaa';
					const statusMsg = splashStatusText || `Loading disk image... ${splashDownloadPct}%`;
					const statusLines = wrapBiosLines(biosCtx, statusMsg, W - 48, 4);
					statusLines.forEach((line, idx) => biosCtx.fillText(line, W / 2, H / 2 + 22 + idx * 18));
				}

				// Bottom-left crisp white VGA monospace prompt
				biosCtx.textAlign = 'left';
				biosCtx.textBaseline = 'bottom';
				biosCtx.fillStyle = '#ffffff';
				biosCtx.font = '14px "DejaVu Sans Mono", "Liberation Mono", monospace';
				biosCtx.fillText('Press F12 to select boot device', 20, H - 18);
			};

			const focusVmDisplay = (): void => {
				if (closed || childDialogs.hasOpen()) return;
				if (typeof session.focus === 'function') session.focus();
				else screenEl.focus({ preventScroll: true });
				session.setFocused(true);
				session.setKeyboardEnabled(true);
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
					focusVmDisplay();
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
				if (closeDialogOpen) {
					screenEl.style.filter = 'grayscale(100%) brightness(0.65)';
					biosOverlay.style.filter = 'grayscale(100%) brightness(0.65)';
				} else if (session.isPaused()) {
					screenEl.style.filter = 'grayscale(1)';
					biosOverlay.style.filter = '';
				} else {
					screenEl.style.filter = '';
					biosOverlay.style.filter = '';
				}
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
			fsVmName.textContent = cleanVmDisplayName(vm.name);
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

			// View Modes & Fit-to-Window scaling (works for both VGA canvas, text-mode div, and cross-site runner iframe)
			const applyDisplayScale = (): void => {
				const fitToWindow = scaledMode || (autoResizeGuest && scalePercent === 100);
				viewport.classList.toggle('vibebox-scaled', fitToWindow);

				if (session.isRemote()) {
					viewport.style.overflow = 'hidden';
					screenEl.style.width = '100%';
					screenEl.style.height = '100%';
					screenEl.style.transform = '';
					session.setScale(fitToWindow ? 'fit' : 'fixed', Math.max(0.5, scalePercent / 100));
					return;
				}

				const native = session.getNativeDisplaySize();
				const crt = getCrtDisplaySize(native.width, native.height);
				const displayW = crt.width;
				const displayH = crt.height;
				const vpW = viewport.clientWidth;
				const vpH = viewport.clientHeight;

				if (fitToWindow) {
					viewport.style.overflow = 'hidden';
					if (native.isGraphical) {
						// Fit the 4:3 CRT display rectangle cleanly inside the viewport on window resize
						if (vpW > 0 && vpH > 0) {
							const fitFactor = Math.min(vpW / displayW, vpH / displayH);
							screenEl.style.width = `${Math.max(1, Math.round(displayW * fitFactor))}px`;
							screenEl.style.height = `${Math.max(1, Math.round(displayH * fitFactor))}px`;
						} else {
							screenEl.style.width = `${displayW}px`;
							screenEl.style.height = `${displayH}px`;
						}
						screenEl.style.transform = '';
					} else if (vpW > 0 && vpH > 0) {
						// Text-mode screen scales cleanly via CSS transform preserving aspect ratio
						const textW = Math.max(textScreen.offsetWidth, textScreen.scrollWidth) > 64
							? Math.max(textScreen.offsetWidth, textScreen.scrollWidth)
							: displayW;
						const textH = textScreen.offsetHeight > 64 ? textScreen.offsetHeight : displayH;
						const factor = Math.min(vpW / textW, vpH / textH);
						screenEl.style.width = `${textW}px`;
						screenEl.style.height = `${textH}px`;
						screenEl.style.transform = `scale(${factor.toFixed(4)})`;
					}
				} else {
					const factor = Math.max(0.5, scalePercent / 100);
					const allowScroll = scalePercent > 100;
					viewport.style.overflow = allowScroll ? 'auto' : 'hidden';
					if (native.isGraphical) {
						const fitFactor =
							!allowScroll && vpW > 0 && vpH > 0
								? Math.min(factor, vpW / displayW, vpH / displayH)
								: factor;
						screenEl.style.width = `${Math.max(1, Math.round(displayW * fitFactor))}px`;
						screenEl.style.height = `${Math.max(1, Math.round(displayH * fitFactor))}px`;
						screenEl.style.transform = '';
					} else {
						const textW = Math.max(textScreen.offsetWidth, textScreen.scrollWidth) > 64
							? Math.max(textScreen.offsetWidth, textScreen.scrollWidth)
							: displayW;
						const textH = textScreen.offsetHeight > 64 ? textScreen.offsetHeight : displayH;
						const fitFactor =
							!allowScroll && vpW > 0 && vpH > 0
								? Math.min(factor, vpW / textW, vpH / textH)
								: factor;
						screenEl.style.width = `${textW}px`;
						screenEl.style.height = `${textH}px`;
						screenEl.style.transform = Math.abs(fitFactor - 1) < 0.001 ? '' : `scale(${fitFactor.toFixed(4)})`;
					}
				}
			};

			let adjustingWindowSize = false;
			let userResizedWindow = false;
			let lastObservedVpW = 0;
			let lastObservedVpH = 0;

			const viewportResizeObserver = new ResizeObserver(() => {
				if (closed) return;
				const vpW = viewport.clientWidth;
				const vpH = viewport.clientHeight;
				if (
					!adjustingWindowSize &&
					emulatorReady &&
					!windowHandle.isMaximized() &&
					!fullscreenMode &&
					lastObservedVpW > 0 &&
					lastObservedVpH > 0 &&
					(vpW !== lastObservedVpW || vpH !== lastObservedVpH)
				) {
					userResizedWindow = true;
				}
				lastObservedVpW = vpW;
				lastObservedVpH = vpH;
				applyDisplayScale();
			});
			viewportResizeObserver.observe(viewport);

			const unsubWindowState = windowHandle.onStateChange?.(() => {
				if (closed) return;
				applyDisplayScale();
				requestAnimationFrame(() => {
					if (!closed) applyDisplayScale();
				});
			});

			// Adjust Window Size (Host+A): resize host DesktopWindow to fit guest display + chrome
			const adjustWindowSize = (isAuto = false): void => {
				if (fullscreenMode) return;
				if (isAuto) {
					if (windowHandle.isMaximized() || userResizedWindow) {
						applyDisplayScale();
						return;
					}
				} else if (windowHandle.isMaximized()) {
					windowHandle.toggleMaximize();
				}
				const native = session.getNativeDisplaySize();
				const crt = getCrtDisplaySize(native.width, native.height);
				const factor = scaledMode || autoResizeGuest ? 1 : Math.max(0.5, scalePercent / 100);
				const guestW = Math.round(crt.width * factor);
				const guestH = Math.round(crt.height * factor);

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

				adjustingWindowSize = true;
				if (!isAuto) userResizedWindow = false;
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
				lastObservedVpW = viewport.clientWidth;
				lastObservedVpH = viewport.clientHeight;
				requestAnimationFrame(() => {
					adjustingWindowSize = false;
					if (!closed) {
						lastObservedVpW = viewport.clientWidth;
						lastObservedVpH = viewport.clientHeight;
						applyDisplayScale();
					}
				});
				if (!isAuto) showStatus(`Adjusted window to ${native.width}x${native.height}`);
			};

			const applyChromeVisibility = (): void => {
				const hideChrome = fullscreenMode || seamlessMode;
				menubar.element.hidden = hideChrome || !vm.showMenubar;
				statusBar.element.hidden = hideChrome || !vm.showStatusbar;
				fsToolbarWrap.hidden = !fullscreenMode;
				fsToolbarWrap.style.display = fullscreenMode ? 'flex' : 'none';
				applyDisplayScale();
			};

			const applyFullscreenMode = (enable: boolean): void => {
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
				if (!document.fullscreenElement && fullscreenMode && !windowHandle.isMaximized()) {
					fullscreenMode = false;
					applyChromeVisibility();
				}
			};
			document.addEventListener('fullscreenchange', onDocumentFullscreenChange);

			const toggleSeamlessMode = (): void => {
				showStatus('Seamless mode requires Guest Additions');
			};

			const applyScaledMode = (enable: boolean): void => {
				scaledMode = enable;
				autoResizeGuest = enable;
				applyDisplayScale();
				showStatus(
					scaledMode
						? `Scaled mode enabled (press ${hostKeyLabel(vm.hostKey)}+C to exit)`
						: `Fixed scale: ${scalePercent}%`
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
				syncPauseOverlay();

				closeDialogWin = openRuntimeDialogWindow({
					title: 'Close Virtual Machine',
					width: 390,
					height: 240,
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
									const saved = await performSaveStateAndClose();
									if (!saved) {
										okBtn.disabled = false;
									}
									return;
								}

								if (selected === 'acpi') {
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

						return {
							body: content,
							footerButtons: [okBtn, cancelBtn],
							initialFocus: okBtn,
							rootClass: 'vibebox-close-window',
							onCleanup: () => {
								if (closeDialogWin === w) closeDialogWin = null;
								if (closeDialogOpen) {
									closeDialogOpen = false;
									syncPauseOverlay();
								}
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
				}
				syncLeds();
				showStatus(slot === 'cdrom' ? 'Removed optical disk from virtual drive' : 'Removed floppy disk from virtual drive');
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

			// Authentic VirtualBox 7.0 Runtime Menu Bar: Machine, View, Input, Devices, Help
			const menubar = createVBoxMenubar(
				[
					{
						label: '_Machine',
						rows: (): VBoxMenuRow[] => [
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
								sensitive: Boolean(session.getInstance()),
								activate: openTakeSnapshotDialog,
							},
							{
								label: 'Session _Information...',
								icon: 'machine_details_manager_16px.png',
								accel: 'Host+N',
								activate: openSessionInfoDialog,
							},
							'separator',
							{
								label: '_Pause',
								icon: 'vm_pause_16px.png',
								accel: 'Host+P',
								kind: 'check',
								checked: session.isPaused(),
								sensitive: Boolean(session.getInstance()),
								activate: togglePause,
							},
							{
								label: '_Reset',
								icon: 'vm_reset_16px.png',
								accel: 'Host+R',
								sensitive: Boolean(session.getInstance()),
								activate: openResetConfirmDialog,
							},
							{
								label: '_ACPI Shutdown',
								icon: 'vm_poweroff_16px.png',
								accel: 'Host+H',
								sensitive: Boolean(session.getInstance()),
								activate: () => triggerAcpiShutdown(false),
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
								sensitive: false,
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
								icon: 'video_capture_16px.png',
								accel: 'Host+E',
								activate: takeScreenshot,
							},
							'separator',
							{
								label: 'Virtual Screen _1',
								icon: 'vrdp_24px.png',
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
								icon: 'interface_24px.png',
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
								icon: 'interface_24px.png',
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
										sensitive: Boolean(session.getInstance()),
										activate: () => {
											void session.sendCtrlAltDel();
											showStatus('Sent Ctrl+Alt+Del');
										},
									},
									{
										label: 'Insert Ctrl-Alt-_Backspace',
										accel: 'Host+Backspace',
										sensitive: Boolean(session.getInstance()),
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
										checked: false,
										sensitive: false,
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
										checked: sharedClipboardMode === mode,
										activate: () => {
											sharedClipboardMode = mode;
											showStatus(`Shared Clipboard: ${label}`);
										},
									})),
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
								activate: () => showStatus('Guest Additions are integrated via v86 drivers'),
							},
						],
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
				],
				{
					label: `${cleanVmDisplayName(vm.name)} menu`,
					onClose: () => {
						if (!closed && !childDialogs.hasOpen()) {
							if (typeof session.focus === 'function') session.focus();
							else screenEl.focus({ preventScroll: true });
						}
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
				if (hostKeyHeld && activeNow && !childDialogs.hasOpen()) {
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
				if (typeof session.focus === 'function') session.focus();
				else screenEl.focus({ preventScroll: true });
				session.setFocused(true);
				session.setKeyboardEnabled(true);
			});

			screenEl.addEventListener('click', () => {
				if (closed || !session.isRunning() || session.isPaused() || splashPhase !== 'hidden' || childDialogs.hasOpen()) return;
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
					fsVmName.textContent = cleanVmDisplayName(vm.name);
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
				showStatus(`Starting ${cleanVmDisplayName(vm.name)}...`);
				requestAnimationFrame(() => {
					if (!closed) focusVmDisplay();
				});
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
							if (pendingRestoreBytes) {
								const bytesToRestore = pendingRestoreBytes.slice(0);
								pendingRestoreBytes = null;
								showStatus('Restoring saved state...');
								void session
									.restoreState(bytesToRestore)
									.then(() => {
										if (!closed) showStatus('Running');
									})
									.catch((err) => {
										if (!closed) {
											showStatus(`Restore failed: ${err instanceof Error ? err.message : String(err)}`);
										}
									});
							} else {
								showStatus('Running');
							}
							updateWindowTitle();
							syncPauseOverlay();
							syncLeds();
							if (!scaledMode && autoResizeGuest) adjustWindowSize(true);
							applyDisplayScale();
							maybeDismissSplash();
							focusVmDisplay();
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
						onPointerLockChange: (locked) => {
							if (closed) return;
							syncLeds();
							if (locked) {
								showStatus(`Mouse captured. Press ${hostKeyLabel(vm.hostKey)} to release.`);
							} else if (!mouseIntegration) {
								showStatus('Mouse integration disabled (click screen to capture)');
							} else {
								showStatus(session.isPaused() ? 'Paused' : 'Running');
							}
						},
						onScreenSize: () => {
							if (closed) return;
							if (!scaledMode && autoResizeGuest) adjustWindowSize(true);
							applyDisplayScale();
						},
						onStopped: () => {
							if (closed) return;
							syncPauseOverlay();
							updateWindowTitle();
							syncLeds();
						},
						onKilled: () => {
							if (closed) return;
							allowClose = true;
							windowHandle.close();
						},
					},
					{ cold }
				);
			};

			let unsubSessionGpu: (() => void) | null = null;
			const bindSessionGpu = (): void => {
				unsubSessionGpu?.();
				unsubSessionGpu =
					session instanceof VibeDosSession
						? session.onGpuInfoChange(() => {
								if (!closed) syncLeds();
							})
						: null;
			};

			const restartWithCurrentConfig = async (cold = true): Promise<void> => {
				const prev = session;
				unsubSessionGpu?.();
				unsubSessionGpu = null;
				await prev.destroy();
				if (closed) return;
				session = createVmSession(vm);
				runtimeWindows.set(vmId, {
					vmId,
					win: windowHandle,
					session,
					saveStateAndClose: performSaveStateAndClose,
					acpiShutdown: (closeAfter = false) => triggerAcpiShutdown(closeAfter),
					powerOffAndClose: performPowerOffAndClose,
				});
				bindSessionGpu();
				await startSession(cold);
			};

			bindSessionGpu();
			syncLeds();
			updateWindowTitle();
			applyDisplayScale();
			void startSession(initialColdBoot);
			if (callbacks?.headless) {
				queueMicrotask(() => {
					if (!closed) windowHandle.minimize();
				});
			}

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
				unsubWindowState?.();
				window.clearInterval(previewInterval);
				if (splashMinTimer) window.clearTimeout(splashMinTimer);
				if (splashBlinkTimer) window.clearTimeout(splashBlinkTimer);
				for (const item of leds.values()) {
					if (item.timer) window.clearTimeout(item.timer);
				}
				unsubSessionGpu?.();
				unsubSessionGpu = null;
				unsubStore();
				childDialogs.closeAll();
				closeDialogWin = null;
				closeDialogOpen = false;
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
