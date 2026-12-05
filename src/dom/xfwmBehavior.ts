// xfwm4 behavior for the HTML window manager (src/dom/desktop.ts): placement,
// snapping, tiling, the easy click modifier, the compositor options a page
// can draw (opacity, shadows, zoom) and the window cycling popup (tabwin).
// Each function reads the xfwm4 channel when it runs, so a change in
// xfwm4-settings or xfwm4-tweaks-settings applies to the next move, click or
// key. docs/XFWM4_SETTINGS.md lists every option and how far it is honored.
import { xfconf, type XfwmChannel } from './xfconf';
import { iconUrl } from './types';
import { installCompositorShadows } from './xfwmCompositor';
import { loadXfwmTheme, type LoadedXfwmTheme } from './xfwmTheme';
import {tryGrabKeyboard} from './xfwmKeyboardGrab';
import { matchesXfwmAccelerator, xfwmAcceleratorsOf, xfwmModalActionFor, type XfwmAction } from './xfwmShortcuts';

type Option = keyof XfwmChannel & string;
export const xfwmOption = <P extends Option>(path: P): XfwmChannel[P] => xfconf.getProperty('xfwm4', path);

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

let pointer = { x: 0, y: 0 };
let lastInput = 0;
let tracking = false;
// the pointer position (placement_mode mouse, zoom) and the time of the last
// key or button press (prevent_focus_stealing)
export const trackXfwmInput = (): void => {
	if (tracking) return;
	tracking = true;
	pointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
	const move = (event: PointerEvent): void => {
		pointer = { x: event.clientX, y: event.clientY };
	};
	const input = (): void => {
		lastInput = performance.now();
	};
	document.addEventListener('pointermove', move, { capture: true, passive: true });
	document.addEventListener('pointerdown', (event) => {
		move(event);
		input();
	}, { capture: true, passive: true });
	document.addEventListener('keydown', input, { capture: true, passive: true });
};
export const lastPointer = (): { x: number; y: number } => pointer;
export const lastUserInput = (): number => lastInput;

const overlap = (a: Rect, b: Rect): number =>
	Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
	Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

// xfwm4 4.20 placement.c: clientInitPosition (849-935) selects
// center/mouse for small windows, smartPlacement (638-818) for larger ones.
// coordinates here are outer frames; the insets translate the upstream
// client-coordinate boundary steps to frame coordinates.
export const xfwmPlace = (
	width: number, height: number, area: Rect, others: readonly Rect[],
	insets = { left: 0, top: 0 },
): { x: number; y: number } => {
	const ratio = xfwmOption('/general/placement_ratio');
	const xmax = Math.max(area.x, area.x + area.width - width);
	const ymax = Math.max(area.y, area.y + area.height - height);
	const clamp = (x: number, y: number) => ({
		x: Math.floor(Math.max(area.x, Math.min(x, xmax))),
		y: Math.floor(Math.max(area.y, Math.min(y, ymax))),
	});
	const center = () => clamp(area.x + (area.width - width) / 2, area.y + (area.height - height) / 2);
	// Match XFWM 4.20 placement.c: center small windows (below placement_ratio)
	// and center the first window on an empty workspace; only smart-scan when
	// placing a larger window alongside existing windows.
	if (ratio >= 100 || others.length === 0 || 100 * width * height < ratio * area.width * area.height) {
		if (xfwmOption('/general/placement_mode') === 'mouse')
			return clamp(pointer.x - width / 2, pointer.y - height / 2);
		return center();
	}
	if (width >= area.width && height >= area.height) return center();

	// only visible frames intersecting this monitor take part in smart placement
	const visible = others.filter(other => overlap(area, other) > 0);
	const advance = (at: number, max: number, axis: 'x' | 'y', span: 'width' | 'height', inset: number): number => {
		let next = Infinity;
		for (const other of visible) {
			const edge = at + inset > other[axis] ? other[axis] + other[span] : other[axis];
			const target = Math.min(edge, max + inset);
			if (target > at + inset) next = Math.min(next, target);
		}
		return next === Infinity || at >= max ? at + 1 : Math.min(max, next);
	};
	let best = { x: area.x, y: area.y };
	let bestOverlap = Infinity;
	for (let y = area.y; y <= ymax; y = advance(y, ymax, 'y', 'height', insets.top)) {
		for (let x = area.x; x <= xmax; x = advance(x, xmax, 'x', 'width', insets.left)) {
			const candidate = { x, y, width, height };
			let total = 0;
			for (const other of visible) total += overlap(candidate, other);
			if (total < bestOverlap) {
				bestOverlap = total;
				best = { x, y };
				if (total === 0) return clamp(x, y);
			}
		}
	}
	return clamp(best.x, best.y);
};

// Match the frozen desktop by default; upstream placement is diagnostic.
export const frozenPlacementEnabled = (): boolean =>
	typeof location === 'undefined' || new URLSearchParams(location.search).get('xfwm-upstream-placement') !== '1';

// Frozen desktop aefc3ef placement policy (src/dom/xfwmBehavior.ts).
// It deliberately inverts XFWM 4.20 placement.c:849-935: small frames
// and ratio >= 100 use its 8px smart scan, larger frames use center/mouse.
// Use the display area for the preferred location, then let the WM fit
// the frame into the real workarea. See PORT_STATUS.md for the conflict.
export const xfwmPlaceFrozen = (width: number, height: number, area: Rect, others: readonly Rect[]): { x: number; y: number } => {
	const ratio = xfwmOption('/general/placement_ratio');
	const clamp = (x: number, y: number) => ({
		x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - width))),
		y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height))),
	});
	// Center windows by default (with a slight cascade offset when another window
	// already sits at the exact center) so windows never pile up in the top-left corner.
	const cx = area.x + (area.width - width) / 2;
	const cy = area.y + (area.height - height) / 2;
	if (ratio >= 100 || others.length === 0 || 100 * width * height < ratio * area.width * area.height) {
		if (xfwmOption('/general/placement_mode') === 'mouse')
			return clamp(pointer.x - width / 2, pointer.y - height / 2);
		let offset = 0;
		for (let i = 0; i < 8; i++) {
			const pos = clamp(cx + offset, cy + offset);
			const collides = others.some(o => Math.abs(o.x - pos.x) < 16 && Math.abs(o.y - pos.y) < 16);
			if (!collides) return pos;
			offset += 28;
		}
		return clamp(cx, cy);
	}
	if (width >= area.width && height >= area.height) return clamp(cx, cy);
	// Smart-scan for large windows alongside existing windows, preferring center-ish open space.
	let best = clamp(cx, cy);
	let bestOverlap = Infinity;
	const xmax = area.x + area.width - width;
	const ymax = area.y + area.height - height;
	scan: for (let y = area.y; y <= Math.max(area.y, ymax); y += 8) {
		for (let x = area.x; x <= Math.max(area.x, xmax); x += 8) {
			const candidate = { x, y, width, height };
			let total = 0;
			for (const other of others) total += overlap(candidate, other);
			if (total < bestOverlap) {
				bestOverlap = total;
				best = { x, y };
				if (total === 0) break scan;
			}
		}
	}
	return clamp(best.x, best.y);
};

// clientSnapPosition () (moveresize.c) with snap_to_border and
// snap_to_windows: an edge within snap_width of a work area border, or of
// the facing edge of another window, sticks to it. With snap_resist the
// borders resist instead: the window stops at one until it is pushed more
// than snap_width past it.
export const xfwmSnap = (next: Rect, previous: Rect, area: Rect, others: readonly Rect[]): { x: number; y: number } => {
	const width = Math.max(5, Math.min(100, xfwmOption('/general/snap_width')));
	const borders = xfwmOption('/general/snap_to_border');
	const windows = xfwmOption('/general/snap_to_windows');
	let { x, y } = next;
	if (!borders && !windows) return { x, y };
	const xs: number[] = [];
	const ys: number[] = [];
	if (borders) {
		xs.push(area.x, area.x + area.width - next.width);
		ys.push(area.y, area.y + area.height - next.height);
	}
	if (windows)
		for (const other of others) {
			if (next.y < other.y + other.height && next.y + next.height > other.y)
				xs.push(other.x + other.width, other.x - next.width, other.x, other.x + other.width - next.width);
			if (next.x < other.x + other.width && next.x + next.width > other.x)
				ys.push(other.y + other.height, other.y - next.height, other.y, other.y + other.height - next.height);
		}
	const pick = (value: number, before: number, edges: number[]): number => {
		let result = value;
		let distance = width + 1;
		for (const edge of edges) {
			if (xfwmOption('/general/snap_resist')) {
				// crossing EDGE in this move, by less than snap_width
				const crossed = (before >= edge && value < edge) || (before <= edge && value > edge);
				if (crossed && Math.abs(value - edge) <= width && Math.abs(value - edge) < distance) {
					distance = Math.abs(value - edge);
					result = edge;
				}
			} else if (Math.abs(value - edge) <= width && Math.abs(value - edge) < distance) {
				distance = Math.abs(value - edge);
				result = edge;
			}
		}
		return result;
	};
	x = pick(x, previous.x, xs);
	y = pick(y, previous.y, ys);
	return { x, y };
};

export type TileMode = 'left' | 'right' | 'up' | 'down' | 'up-left' | 'up-right' | 'down-left' | 'down-right';
// clientTile () (client.c): halves and quarters of the work area
export const xfwmTileRect = (mode: TileMode, area: Rect): Rect => {
	const halfW = Math.floor(area.width / 2);
	const halfH = Math.floor(area.height / 2);
	const left = mode.includes('left');
	const right = mode.includes('right');
	const up = mode.startsWith('up');
	const down = mode.startsWith('down');
	return {
		x: right ? area.x + halfW : area.x,
		y: down ? area.y + halfH : area.y,
		width: left || right ? (right ? area.width - halfW : halfW) : area.width,
		height: up || down ? (down ? area.height - halfH : halfH) : area.height,
	};
};

// clientMoveTile () (moveresize.c): the pointer within 2 px of a screen edge
// while a window moves tiles it there; the top edge maximizes
export const xfwmMoveTile = (x: number, y: number): TileMode | 'maximize' | null => {
	if (!xfwmOption('/general/tile_on_move')) return null;
	const edge = 2;
	const corner = 16;
	const right = window.innerWidth - 1;
	const bottom = window.innerHeight - 1;
	if (y <= edge) return x <= corner ? 'up-left' : x >= right - corner ? 'up-right' : 'maximize';
	if (y >= bottom - edge) return x <= corner ? 'down-left' : x >= right - corner ? 'down-right' : null;
	if (x <= edge) return 'left';
	if (x >= right - edge) return 'right';
	return null;
};

// easy_click: the modifier that moves (button 1) or resizes (button 3) a
// window from any point of it. Hyper and Mod2, Mod3 and Mod5 have no
// KeyboardEvent flag, so they never match.
export const easyClickHeld = (event: MouseEvent | KeyboardEvent): boolean => {
	const flags = { alt: event.altKey, ctrl: event.ctrlKey, shift: event.shiftKey, meta: event.metaKey };
	const want = { alt: false, ctrl: false, shift: false, meta: false };
	switch (xfwmOption('/general/easy_click')) {
		case 'Alt': case 'Mod1': want.alt = true; break;
		case 'Control': want.ctrl = true; break;
		case 'Shift': want.shift = true; break;
		case 'Super': case 'Meta': case 'Mod4': want.meta = true; break;
		default: return false;
	}
	return flags.alt === want.alt && flags.ctrl === want.ctrl && flags.shift === want.shift && flags.meta === want.meta;
};

// The variables desktop.css's popup rules read for the surfaces outside ROOT.
const popupProperties = ['--xfwm-popup-opacity', '--xfwm-shadow-x', '--xfwm-shadow-y', '--xfwm-shadow-spread', '--xfwm-shadow-alpha'];

// The compositor options, as CSS variables and data attributes on ROOT that
// desktop.css reads. Without use_compositing xfwm4 draws no shadow and no
// opacity, so neither does this.
export const installXfwmEffects = (root: HTMLElement): (() => void) => {
	// The frozen browser reference is authoritative; the native compositor
	// remains available for upstream diagnostics.
	const upstream = typeof location !== 'undefined' &&
		new URLSearchParams(location.search).get('xfwm-upstream-compositor') === '1';
	root.dataset.xfwmUpstreamCompositor = String(upstream);
	// A JS port's GtkMenu maps its popup surface on document.body, outside
	// ROOT, as an override-redirect window sits outside any frame. xfwm4
	// composites it all the same (popup_opacity, show_popup_shadow), so the
	// popup state is mirrored on <html>, where desktop.css reaches those
	// surfaces.
	const page = root.ownerDocument.documentElement;
	page.dataset.xfwmUpstreamCompositor = String(upstream);
	let theme: LoadedXfwmTheme | null = null;
	let themeGeneration = 0;
	const shadowOption = (key: 'shadow_opacity' | 'shadow_delta_x' | 'shadow_delta_y' | 'shadow_delta_width' | 'shadow_delta_height'): number => {
		const value = Number.parseInt(theme?.rc.get(key) ?? '', 10);
		return Number.isFinite(value) ? value : xfwmOption(`/general/${key}`);
	};
	const percent = (path: Option): number => Math.max(0, Math.min(100, xfwmOption(path) as number)) / 100;
	const shadows = upstream ? installCompositorShadows(root, () => ({
		enabled: xfwmOption('/general/use_compositing'),
		frame: xfwmOption('/general/show_frame_shadow'),
		popup: xfwmOption('/general/show_popup_shadow'),
		dock: xfwmOption('/general/show_dock_shadow'),
		frameOpacity: percent('/general/frame_opacity'),
		shadowOpacity: Math.max(0, Math.min(100, shadowOption('shadow_opacity'))) / 100,
		delta: {
			x: -shadowOption('shadow_delta_x'),
			y: -shadowOption('shadow_delta_y'),
			width: -shadowOption('shadow_delta_width'),
			height: -shadowOption('shadow_delta_height'),
		},
	})) : null;
	const apply = (): void => {
		const compositing = xfwmOption('/general/use_compositing');
		root.dataset.xfwmCompositing = String(compositing);
		root.dataset.xfwmFrameShadow = String(compositing && xfwmOption('/general/show_frame_shadow'));
		root.dataset.xfwmPopupShadow = String(compositing && xfwmOption('/general/show_popup_shadow'));
		root.dataset.xfwmDockShadow = String(compositing && xfwmOption('/general/show_dock_shadow'));
		root.dataset.xfwmUnredirect = String(compositing && xfwmOption('/general/unredirect_overlays'));
		root.style.setProperty('--xfwm-frame-opacity', String(compositing ? percent('/general/frame_opacity') : 1));
		root.style.setProperty('--xfwm-inactive-opacity', String(compositing ? percent('/general/inactive_opacity') : 1));
		root.style.setProperty('--xfwm-move-opacity', String(compositing && (!upstream || !xfwmOption('/general/box_move')) ? percent('/general/move_opacity') : 1));
		root.style.setProperty('--xfwm-resize-opacity', String(compositing && (!upstream || !xfwmOption('/general/box_resize')) ? percent('/general/resize_opacity') : 1));
		root.style.setProperty('--xfwm-popup-opacity', String(compositing ? percent('/general/popup_opacity') : 1));
		if (!upstream) {
			root.style.setProperty('--xfwm-shadow-x', xfwmOption('/general/shadow_delta_x') + 'px');
			root.style.setProperty('--xfwm-shadow-y', xfwmOption('/general/shadow_delta_y') + 'px');
			root.style.setProperty('--xfwm-shadow-spread', Math.round((xfwmOption('/general/shadow_delta_width') + xfwmOption('/general/shadow_delta_height')) / 4) + 'px');
			root.style.setProperty('--xfwm-shadow-alpha', String(percent('/general/shadow_opacity')));
		}
		page.dataset.xfwmCompositing = root.dataset.xfwmCompositing;
		page.dataset.xfwmPopupShadow = root.dataset.xfwmPopupShadow;
		for (const name of popupProperties) {
			const value = root.style.getPropertyValue(name);
			if (value) page.style.setProperty(name, value);
			else page.style.removeProperty(name);
		}
		shadows?.refresh();
	};
	// settings.c:424-431 negates all four deltas after reading the theme.
	const selectTheme = async (): Promise<void> => {
		const generation = ++themeGeneration;
		const next = await loadXfwmTheme(xfwmOption('/general/theme'));
		if (generation !== themeGeneration) return;
		theme = next;
		shadows?.refresh();
	};
	apply();
	if (upstream) void selectTheme();
	const off = xfconf.subscribe(change => {
		apply();
		if (upstream && change.path === '/general/theme') void selectTheme();
	}, { channel: 'xfwm4' });
	return () => {
		themeGeneration++;
		off();
		shadows?.dispose();
		delete page.dataset.xfwmUpstreamCompositor;
		delete page.dataset.xfwmCompositing;
		delete page.dataset.xfwmPopupShadow;
		for (const name of popupProperties) page.style.removeProperty(name);
	};
};

// zoom_desktop: the easy click modifier and the mouse wheel zoom the whole
// screen around the pointer (compositorZoomIn () and Out ()); input keeps the
// unzoomed coordinates, as on X11
export const installXfwmZoom = (root: HTMLElement): (() => void) => {
	let zoom = 1;
	const apply = (): void => {
		if (zoom <= 1) {
			zoom = 1;
			root.style.removeProperty('transform');
			root.style.removeProperty('transform-origin');
			delete root.dataset.xfwmZoom;
			return;
		}
		root.dataset.xfwmZoom = String(zoom);
		root.style.transformOrigin = `${pointer.x}px ${pointer.y}px`;
		root.style.transform = `scale(${zoom})`;
	};
	const wheel = (event: WheelEvent): void => {
		if (!xfwmOption('/general/zoom_desktop') || !xfwmOption('/general/use_compositing') || !easyClickHeld(event)) return;
		if (event.deltaY === 0) return;
		event.preventDefault();
		event.stopPropagation();
		zoom = event.deltaY < 0 ? Math.min(zoom * 1.25, 16) : zoom / 1.25;
		if (zoom < 1.01) zoom = 1;
		apply();
	};
	const follow = (): void => {
		if (zoom > 1) root.style.transformOrigin = `${pointer.x}px ${pointer.y}px`;
	};
	document.addEventListener('wheel', wheel, { capture: true, passive: false });
	document.addEventListener('pointermove', follow, { capture: true, passive: true });
	const off = xfconf.subscribe(() => {
		if (!xfwmOption('/general/zoom_desktop') || !xfwmOption('/general/use_compositing')) {
			zoom = 1;
			apply();
		}
	}, { channel: 'xfwm4' });
	return () => {
		document.removeEventListener('wheel', wheel, { capture: true });
		document.removeEventListener('pointermove', follow, { capture: true });
		off();
		zoom = 1;
		apply();
	};
};

// One window of the cycle list.
export interface CycleWindow {
	element: HTMLElement;
	title: string;
	icon: string;
	appId: string;
	minimized: boolean;
	workspace: number;
	sticky: boolean;
	skipTaskbar: boolean;
	skipPager: boolean;
}
export interface CycleHost {
	// every window, topmost first
	windows(): CycleWindow[];
	activeWorkspace(): number;
	activeElement(): HTMLElement | null;
	activate(element: HTMLElement): void;
	raise(element: HTMLElement): void;
	restoreStacking(order: readonly HTMLElement[]): void;
}

// The tabwin (tabwin.c, cycle.c): cycle_windows_key opens it while its
// modifiers are held; the same key moves on, with Shift back, and letting go
// of the modifiers activates the selected window. The cycle options choose
// the windows and how they are shown.
export const createXfwmCycle = (layer: HTMLElement, host: CycleHost) => {
	// the modifier keys the page saw go down and not up yet. A chord sent
	// without its modifier key events (CDP Input.dispatchKeyEvent, focus that
	// came back with Alt already down) has no release to wait for, so the
	// popup then ends with the release of the cycle key itself.
	const held = new Set<string>();
	const press = (event: KeyboardEvent): void => {
		if (['Alt', 'Control', 'Meta', 'OS'].includes(event.key)) held.add(event.key === 'OS' ? 'Meta' : event.key);
	};
	const release = (event: KeyboardEvent): void => {
		held.delete(event.key === 'OS' ? 'Meta' : event.key);
	};
	let open: {
		list: CycleWindow[];
		index: number;
		popup: HTMLElement;
		frame: HTMLElement | null;
		stacking: HTMLElement[];
		modifiers: { alt: boolean; ctrl: boolean; shift: boolean; meta: boolean };
		// every modifier of the opening chord was seen going down
		physical: boolean;
		action: XfwmAction;
		unlock(): void;
	} | null = null;

	const select = (kind: XfwmAction): CycleWindow[] => {
		const all = host.windows();
		const workspace = host.activeWorkspace();
		const active = host.activeElement();
		let list = all.filter((win) => {
			if (!xfwmOption('/general/cycle_workspaces') && !win.sticky && win.workspace !== workspace) return false;
			if (xfwmOption('/general/cycle_minimum') && (win.skipTaskbar || win.skipPager)) return false;
			if (win.minimized && !xfwmOption('/general/cycle_hidden')) return false;
			return true;
		});
		if (kind === 'switch_window_key') {
			const app = all.find((win) => win.element === active)?.appId;
			list = app ? list.filter((win) => win.appId === app) : list;
		}
		if (kind === 'switch_application_key' || xfwmOption('/general/cycle_apps_only')) {
			const seen = new Set<string>();
			list = list.filter((win) => (seen.has(win.appId) ? false : (seen.add(win.appId), true)));
		}
		// cycle_minimized off: minimized windows come after the others
		if (!xfwmOption('/general/cycle_minimized'))
			list = [...list.filter((win) => !win.minimized), ...list.filter((win) => win.minimized)];
		return list;
	};

	const preview = (win: CycleWindow): HTMLElement => {
		// cycle_preview: a GTK window's canvas, scaled; an HTML window has no
		// pixels a page can copy, so it keeps its icon
		const canvas = win.element.querySelector<HTMLCanvasElement & { vibeosSnapshot?: (w: number, h: number) => Promise<ImageBitmap | null> }>('canvas.vo-gtk-surface');
		if (xfwmOption('/general/cycle_preview') && xfwmOption('/general/use_compositing') && canvas && canvas.width > 0) {
			const copy = document.createElement('canvas');
			const scale = Math.min(1, 128 / Math.max(canvas.width, canvas.height));
			copy.width = Math.max(1, Math.round(canvas.width * scale));
			copy.height = Math.max(1, Math.round(canvas.height * scale));
			if (canvas.vibeosSnapshot) {
				const placeholder = document.createElement('img');
				placeholder.className = 'vo-xfwm-tabwin-icon';
				placeholder.alt = '';
				placeholder.src = win.icon.includes(':') || win.icon.startsWith('/') ? win.icon : iconUrl(win.icon);
				void canvas.vibeosSnapshot(copy.width, copy.height).then((bitmap) => {
					if (!bitmap) return;
					try {
						if (!placeholder.isConnected) return;
						copy.getContext('2d')?.drawImage(bitmap, 0, 0, copy.width, copy.height);
						copy.className = 'vo-xfwm-tabwin-preview';
						placeholder.replaceWith(copy);
					} finally { bitmap.close(); }
				}).catch(() => { /* retain the icon */ });
				return placeholder;
			}
			try {
				copy.getContext('2d')?.drawImage(canvas, 0, 0, copy.width, copy.height);
				copy.className = 'vo-xfwm-tabwin-preview';
				return copy;
			} catch {
				/* a tainted canvas: the icon below */
			}
		}
		const image = document.createElement('img');
		image.className = 'vo-xfwm-tabwin-icon';
		image.alt = '';
		image.src = win.icon.includes(':') || win.icon.startsWith('/') ? win.icon : iconUrl(win.icon);
		return image;
	};

	const render = (): void => {
		if (!open) return;
		const { list, index, popup } = open;
		const items = popup.querySelectorAll<HTMLElement>('.vo-xfwm-tabwin-item');
		items.forEach((item, i) => item.classList.toggle('vo-selected', i === index));
		const label = popup.querySelector('.vo-xfwm-tabwin-title');
		if (label) label.textContent = list[index]?.title ?? '';
		const target = list[index]?.element;
		if (open.frame) {
			if (target && !target.hidden) {
				const rect = target.getBoundingClientRect();
				Object.assign(open.frame.style, {
					left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px',
				});
				open.frame.hidden = false;
			} else open.frame.hidden = true;
		}
		if (target && xfwmOption('/general/cycle_raise')) host.raise(target);
	};

	const close = (accept: boolean): void => {
		if (!open) return;
		const { list, index, popup, frame, stacking, unlock } = open;
		open = null;
		unlock();
		popup.remove();
		frame?.remove();
		const chosen = list[index]?.element;
		if (accept && chosen) host.activate(chosen);
		else host.restoreStacking(stacking);
	};

	const step = (delta: number): void => {
		if (!open || !open.list.length) return;
		const count = open.list.length;
		open.index = (open.index + delta + count) % count;
		render();
	};

	const start = (action: XfwmAction, event: KeyboardEvent, reverse: boolean): boolean => {
		const list = select(action);
		if (list.length < 1) return false;
		const unlock = tryGrabKeyboard('cycle');
		if (!unlock) return false;
		const popup = document.createElement('div');
		popup.className = 'vo-xfwm-tabwin';
		popup.dataset.mode = xfwmOption('/general/cycle_tabwin_mode') === 1 ? 'list' : 'grid';
		popup.setAttribute('role', 'listbox');
		popup.setAttribute('aria-label', 'Windows');
		const items = document.createElement('div');
		items.className = 'vo-xfwm-tabwin-items';
		list.forEach((win, i) => {
			const item = document.createElement('div');
			item.className = 'vo-xfwm-tabwin-item';
			item.setAttribute('role', 'option');
			item.append(preview(win));
			if (popup.dataset.mode === 'list') {
				const text = document.createElement('span');
				text.textContent = win.title;
				item.append(text);
			}
			item.addEventListener('pointerdown', (down) => {
				down.preventDefault();
				if (!open) return;
				open.index = i;
				close(true);
			});
			items.append(item);
		});
		const title = document.createElement('div');
		title.className = 'vo-xfwm-tabwin-title';
		popup.append(items, title);
		layer.append(popup);
		let frame: HTMLElement | null = null;
		if (xfwmOption('/general/cycle_draw_frame')) {
			frame = document.createElement('div');
			frame.className = 'vo-xfwm-cycle-frame';
			layer.append(frame);
		}
		const active = host.activeElement();
		const first = list.findIndex((win) => win.element === active);
		open = {
			list, popup, frame, action, unlock,
			index: first >= 0 ? first : 0,
			stacking: host.windows().map((win) => win.element),
			modifiers: { alt: event.altKey, ctrl: event.ctrlKey, shift: event.shiftKey && !reverse, meta: event.metaKey },
			physical: (!event.altKey || held.has('Alt')) && (!event.ctrlKey || held.has('Control')) && (!event.metaKey || held.has('Meta')),
		};
		step(reverse ? -1 : first >= 0 ? 1 : 0);
		// a cycle key without a modifier has nothing to hold: one step
		if (!event.altKey && !event.ctrlKey && !event.metaKey) close(true);
		return true;
	};

	// keys while the popup is open; true when the key was used
	const keydown = (event: KeyboardEvent): boolean => {
		if (!open) return false;
		const forward = xfwmAcceleratorsOf(open.action).some((accel) => matchesXfwmAccelerator(accel, event));
		const backward =
			open.action === 'cycle_windows_key' &&
			xfwmAcceleratorsOf('cycle_reverse_windows_key').some((accel) => matchesXfwmAccelerator(accel, event));
		if (backward || (event.key === 'Tab' && event.shiftKey)) step(-1);
		else if (forward || event.key === 'Tab') step(1);
		else {
			const nav = xfwmModalActionFor(event, open.modifiers);
			if (nav === 'cancel_key') close(false);
			else if (nav === 'left_key' || nav === 'up_key') step(-1);
			else if (nav === 'right_key' || nav === 'down_key') step(1);
			else if (event.key === 'Enter') close(true);
			else if (!['Alt', 'Control', 'Shift', 'Meta', 'OS'].includes(event.key)) close(false);
		}
		return true;
	};
	const keyup = (event: KeyboardEvent): boolean => {
		if (!open) return false;
		const down = { alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey };
		const wanted = open.modifiers;
		// the popup stays while every modifier of the key that opened it is down
		if ((wanted.alt && !down.alt) || (wanted.ctrl && !down.ctrl) || (wanted.meta && !down.meta)) close(true);
		else if (!open.physical && !['Alt', 'Control', 'Shift', 'Meta', 'OS'].includes(event.key)) close(true);
		return true;
	};
	const blur = (): void => {held.clear(); close(false);};
	window.addEventListener('blur', blur);
	return {
		isOpen: (): boolean => open != null,
		start,
		press,
		release,
		keydown,
		keyup,
		cancel: (): void => close(false),
		dispose: (): void => {
			window.removeEventListener('blur', blur);
			close(false);
		},
	};
};
