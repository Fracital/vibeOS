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
		pointer.x = event.clientX;
		pointer.y = event.clientY;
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

const placeCenteredCascade = (
	width: number,
	height: number,
	area: Rect,
	others: readonly Rect[],
	round: (n: number) => number,
): { x: number; y: number } => {
	const xmax = Math.max(area.x, area.x + area.width - width);
	const ymax = Math.max(area.y, area.y + area.height - height);
	const clamp = (x: number, y: number) => ({
		x: round(Math.max(area.x, Math.min(x, xmax))),
		y: round(Math.max(area.y, Math.min(y, ymax))),
	});
	if (xfwmOption('/general/placement_mode') === 'mouse') {
		return clamp(pointer.x - width / 2, pointer.y - height / 2);
	}
	const cx = area.x + (area.width - width) / 2;
	const cy = area.y + (area.height - height) / 2;
	const centered = clamp(cx, cy);
	if (width >= area.width && height >= area.height) return centered;
	const visible = others.filter(other => overlap(area, other) > 0);
	if (visible.length === 0) return centered;
	const collides = (pos: { x: number; y: number }) =>
		visible.some(o => Math.abs(o.x - pos.x) < 16 && Math.abs(o.y - pos.y) < 16);
	const canAvoidTopLeft = centered.x > area.x || centered.y > area.y;
	const isTopLeft = (pos: { x: number; y: number }) => pos.x <= area.x && pos.y <= area.y;
	// Center in the workarea first; if another visible window already sits
	// there, gently cascade down-right and then up-left, never sticking in
	// the top-left corner unless the window fills the workarea.
	const step = 28;
	for (let i = 0; i <= 8; i++) {
		const pos = clamp(cx + i * step, cy + i * step);
		if (!collides(pos) && (!canAvoidTopLeft || !isTopLeft(pos))) return pos;
	}
	for (let i = 1; i <= 8; i++) {
		const pos = clamp(cx - i * step, cy - i * step);
		if (!collides(pos) && (!canAvoidTopLeft || !isTopLeft(pos))) return pos;
	}
	return centered;
};

// Center unpositioned windows in the workarea with a gentle cascade offset
// when another visible window already occupies the center, so new windows
// never stick in the top-left corner. Preserves explicit mouse placement.
export const xfwmPlace = (
	width: number, height: number, area: Rect, others: readonly Rect[],
	_insets = { left: 0, top: 0 },
): { x: number; y: number } => placeCenteredCascade(width, height, area, others, Math.floor);

// Match the frozen desktop by default; upstream placement is diagnostic.
export const frozenPlacementEnabled = (): boolean =>
	typeof location === 'undefined' || new URLSearchParams(location.search).get('xfwm-upstream-placement') !== '1';

export const xfwmPlaceFrozen = (width: number, height: number, area: Rect, others: readonly Rect[]): { x: number; y: number } =>
	placeCenteredCascade(width, height, area, others, Math.round);

// clientSnapPosition () (moveresize.c) with snap_to_border and
// snap_to_windows: an edge within snap_width of a work area border, or of
// the facing edge of another window, sticks to it. With snap_resist the
// borders resist instead: the window stops at one until it is pushed more
// than snap_width past it.
export const xfwmSnap = (next: Rect, previous: Rect, area: Rect, others: readonly Rect[]): { x: number; y: number } => {
	const safeX = Number.isFinite(next.x) ? next.x : 0;
	const safeY = Number.isFinite(next.y) ? next.y : 0;
	if (!Number.isFinite(next.width) || !Number.isFinite(next.height) || next.width <= 0 || next.height <= 0) {
		return { x: safeX, y: safeY };
	}
	const width = Math.max(5, Math.min(100, xfwmOption('/general/snap_width')));
	const borders = xfwmOption('/general/snap_to_border');
	const windows = xfwmOption('/general/snap_to_windows');
	let x = safeX;
	let y = safeY;
	if (!borders && !windows) return { x, y };
	const xs: number[] = [];
	const ys: number[] = [];
	if (
		borders &&
		Number.isFinite(area.x) &&
		Number.isFinite(area.y) &&
		Number.isFinite(area.width) &&
		Number.isFinite(area.height) &&
		area.width > 0 &&
		area.height > 0
	) {
		xs.push(area.x, area.x + area.width - next.width);
		ys.push(area.y, area.y + area.height - next.height);
	}
	if (windows)
		for (const other of others) {
			if (
				!Number.isFinite(other.x) ||
				!Number.isFinite(other.y) ||
				!Number.isFinite(other.width) ||
				!Number.isFinite(other.height) ||
				other.width <= 0 ||
				other.height <= 0
			) {
				continue;
			}
			if (y < other.y + other.height && y + next.height > other.y)
				xs.push(other.x + other.width, other.x - next.width, other.x, other.x + other.width - next.width);
			if (x < other.x + other.width && x + next.width > other.x)
				ys.push(other.y + other.height, other.y - next.height, other.y, other.y + other.height - next.height);
		}
	const pick = (value: number, before: number, edges: number[]): number => {
		const prev = Number.isFinite(before) ? before : value;
		let result = value;
		let distance = width + 1;
		for (const edge of edges) {
			if (!Number.isFinite(edge)) continue;
			if (xfwmOption('/general/snap_resist')) {
				// crossing EDGE in this move, by less than snap_width
				const crossed = (prev >= edge && value < edge) || (prev <= edge && value > edge);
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

export interface DragPointLike {
	x: number;
	y: number;
}

export interface DragPointerEventLike {
	clientX: number;
	clientY: number;
	view?: Window | null;
	target?: EventTarget | null;
	pointerType?: string;
	buttons?: number;
}

// Resolve a pointer event into host desktop coordinates without double-offsetting
// parent-window events when a drag started inside an iframe.
export const resolveDragEventPoint = (
	event: DragPointerEventLike,
	targetWindow: Window,
	hostWindow: Window,
	handleDocument: Document | null,
	childPoint: (event: Pick<PointerEvent, 'clientX' | 'clientY'>) => DragPointLike,
	hostPoint: (event: Pick<PointerEvent, 'clientX' | 'clientY'>) => DragPointLike,
): DragPointLike | null => {
	let coords: DragPointLike;
	if (targetWindow === hostWindow) {
		coords = childPoint(event);
	} else if (event.view === targetWindow) {
		coords = childPoint(event);
	} else if (event.view === hostWindow) {
		coords = hostPoint(event);
	} else {
		const targetNode = typeof Node !== 'undefined' && event.target instanceof Node ? event.target : null;
		coords = targetNode && handleDocument && targetNode.ownerDocument === handleDocument
			? childPoint(event)
			: hostPoint(event);
	}
	if (!Number.isFinite(coords.x) || !Number.isFinite(coords.y)) return null;
	return coords;
};

export interface RestoreDragOriginInput {
	startX: number;
	startY: number;
	currentX: number;
	currentY: number;
	startLeft: number;
	startTop: number;
	beforeWidth: number;
	afterWidth: number;
	afterHeight: number;
	speed: number;
}

export interface RestoreDragOriginResult {
	startLeft: number;
	startTop: number;
	anchorX: number;
	anchorY: number;
}

// Re-anchor a maximized or tiled window directly under the pointer when it
// restores on drag, clamping grab ratios so the frame never jumps off-cursor.
export const computeRestoreDragOrigin = (input: RestoreDragOriginInput): RestoreDragOriginResult => {
	const safeSpeed = Number.isFinite(input.speed) && input.speed > 0 ? input.speed : 1;
	const safeAfterWidth = Number.isFinite(input.afterWidth) && input.afterWidth > 0 ? input.afterWidth : 320;
	const safeAfterHeight = Number.isFinite(input.afterHeight) && input.afterHeight > 0 ? input.afterHeight : 200;
	const rawRatio =
		Number.isFinite(input.beforeWidth) && input.beforeWidth > 0
			? (input.startX - input.startLeft) / input.beforeWidth
			: 0.5;
	const ratio = Math.max(0, Math.min(1, Number.isFinite(rawRatio) ? rawRatio : 0.5));
	const rawGrabY = input.startY - input.startTop;
	const grabY = Math.max(0, Math.min(Math.max(0, safeAfterHeight - 1), Number.isFinite(rawGrabY) ? rawGrabY : 0));
	const dx = input.currentX - input.startX;
	const dy = input.currentY - input.startY;
	const anchorX = input.currentX - ratio * safeAfterWidth;
	const anchorY = input.currentY - grabY;
	return {
		startLeft: anchorX - dx * safeSpeed,
		startTop: anchorY - dy * safeSpeed,
		anchorX,
		anchorY,
	};
};

export const isWindowInteractivelyMovingOrResizing = (element: Pick<Element, 'classList'>): boolean =>
	element.classList.contains('vo-xfwm-moving') || element.classList.contains('vo-xfwm-resizing');

export const isDragButtonReleased = (event: Pick<DragPointerEventLike, 'pointerType' | 'buttons'>, initialButton: number): boolean => {
	if (event.pointerType !== 'mouse') return false;
	const mask = initialButton === 2 ? 2 : 1;
	return ((event.buttons ?? 0) & mask) === 0;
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
			// 128 CSS px box, rendered at device pixels: a 128 px backing store shown at
			// devicePixelRatio 2 is upscaled again and the shrunken text turns to mush
			const dpr = Math.max(1, window.devicePixelRatio || 1);
			const cssScale = Math.min(1, 128 / Math.max(canvas.width, canvas.height));
			const cssW = Math.max(1, Math.round(canvas.width * cssScale));
			const cssH = Math.max(1, Math.round(canvas.height * cssScale));
			copy.width = Math.min(canvas.width, Math.round(cssW * dpr));
			copy.height = Math.min(canvas.height, Math.round(cssH * dpr));
			copy.style.width = `${cssW}px`;
			copy.style.height = `${cssH}px`;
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
				const ctx = copy.getContext('2d');
				if (ctx) {
					// halve with smoothing until within 2x, then one high quality step: a single
					// bilinear draw from several times the size skips source rows of text
					let step: CanvasImageSource = canvas;
					let w = canvas.width;
					let h = canvas.height;
					while (w > copy.width * 2 && h > copy.height * 2) {
						w = Math.ceil(w / 2);
						h = Math.ceil(h / 2);
						const half = document.createElement('canvas');
						half.width = w;
						half.height = h;
						const hctx = half.getContext('2d');
						if (!hctx) break;
						hctx.imageSmoothingQuality = 'high';
						hctx.drawImage(step, 0, 0, w, h);
						step = half;
					}
					ctx.imageSmoothingQuality = 'high';
					ctx.drawImage(step, 0, 0, copy.width, copy.height);
				}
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
