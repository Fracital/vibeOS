// Typed layout bridge between web Xfconf channels and the current DOM desktop.
// A native XFCE guest can replace this DOM adapter without replacing the API.
import { xfconf, xfconfStorageKey } from './xfconf';
import { readMouseSettings, saveMouseSettings } from './mouse';
import type { MouseSettings } from './mouse';
import type { XfwmThemeName, XfcePanelWindowProperties, XfconfAtom } from './xfconf';

export interface XfceLayoutSnapshot {
	// panel-0 compatibility view, plus the workarea left by every panel strut.
	panel: {
		position: PanelEdge;
		size: number;
		length: number;
		autohide: PanelAutohideName;
		locked: boolean;
		color: string;
		transparent: boolean;
		count: number;
	};
	workarea: PanelInsets;
	appearance: {
		theme: string;
		iconTheme: string;
		font: string;
		dpi: number;
	};
	windowManager: {
		theme: XfwmThemeName;
		titleAlignment: 'left' | 'center' | 'right';
		snapToBorder: boolean;
		snapWidth: number;
		focusNew: boolean;
		raiseOnClick: boolean;
		opacity: number;
	};
	desktop: {
		wallpaper: string;
		iconStyle: 'none' | 'normal' | 'minimal';
	};
}

const panel = 'xfce4-panel';
const xfwm = 'xfwm4';
const visual = 'xsettings';
const xfdesktop = 'xfdesktop';

// Upstream panel-window.c geometry: SnapPosition values, the
// "p=SNAP;x=BASE_X;y=BASE_Y" position string, struts and autohide edges.
export type PanelEdge = 'top' | 'bottom' | 'left' | 'right' | 'none';
export type PanelAutohideName = 'never' | 'intelligently' | 'always';
export const panelAutohideNames: readonly PanelAutohideName[] = ['never', 'intelligently', 'always'];
export const panelModeNames = ['horizontal', 'vertical', 'deskbar'] as const;
export const snap = {
	none: 0,
	e: 1,
	ne: 2,
	ec: 3,
	se: 4,
	w: 5,
	nw: 6,
	wc: 7,
	sw: 8,
	nc: 9,
	sc: 10,
	n: 11,
	s: 12,
} as const;
export interface PanelInsets {
	top: number;
	right: number;
	bottom: number;
	left: number;
}
export interface PanelRect {
	x: number;
	y: number;
	width: number;
	height: number;
}
export interface PanelWindowConfig {
	id: number;
	snap: number;
	baseX: number;
	baseY: number;
	mode: number;
	horizontal: boolean;
	size: number;
	iconSize: number;
	length: number;
	lengthAdjust: boolean;
	nrows: number;
	locked: boolean;
	autohide: number;
	struts: boolean;
	keepBelow: boolean;
	enterOpacity: number;
	leaveOpacity: number;
	backgroundStyle: number;
	backgroundRgba: string;
	backgroundImage: string;
	outputName: string;
	pluginIds: readonly number[];
}
export const panelIds = (): readonly number[] => xfconf.getProperty(panel, '/panels');
export const panelProperty = <K extends keyof XfcePanelWindowProperties>(
	id: number,
	key: K
): XfcePanelWindowProperties[K] =>
	xfconf.getProperty(
		panel,
		`/panels/panel-${id}/${key}` as `/panels/panel-${number}/${K}`
	) as unknown as XfcePanelWindowProperties[K];
type PluginPropertyPath = `/plugins/plugin-${number}/${string}`;
export const pluginProperty = <T extends XfconfAtom>(id: number, name: string): T =>
	xfconf.getProperty(panel, `/plugins/plugin-${id}/${name}` as PluginPropertyPath) as T;
export const setPluginProperty = (id: number, name: string, value: XfconfAtom): void =>
	xfconf.setProperty(panel, `/plugins/plugin-${id}/${name}` as PluginPropertyPath, value);
export const parsePanelPosition = (value: string): { snap: number; x: number; y: number } => {
	const match = /^p=(\d+);x=(-?\d+);y=(-?\d+)$/.exec(value);
	return match ? { snap: Number(match[1]), x: Number(match[2]), y: Number(match[3]) } : { snap: 0, x: 100, y: 30 };
};
export const formatPanelPosition = (snapPosition: number, x: number, y: number): string =>
	'p=' + snapPosition + ';x=' + Math.round(x) + ';y=' + Math.round(y);
export const readPanelWindow = (id: number): PanelWindowConfig => {
	const position = parsePanelPosition(panelProperty(id, 'position'));
	const mode = panelProperty(id, 'mode');
	return {
		id,
		snap: position.snap,
		baseX: position.x,
		baseY: position.y,
		mode,
		horizontal: mode === 0,
		size: panelProperty(id, 'size'),
		iconSize: panelProperty(id, 'icon-size'),
		length: panelProperty(id, 'length'),
		lengthAdjust: panelProperty(id, 'length-adjust'),
		nrows: panelProperty(id, 'nrows'),
		locked: panelProperty(id, 'position-locked'),
		autohide: panelProperty(id, 'autohide-behavior'),
		struts: panelProperty(id, 'enable-struts'),
		keepBelow: panelProperty(id, 'keep-below'),
		enterOpacity: panelProperty(id, 'enter-opacity'),
		leaveOpacity: panelProperty(id, 'leave-opacity'),
		backgroundStyle: panelProperty(id, 'background-style'),
		backgroundRgba: panelProperty(id, 'background-rgba'),
		backgroundImage: panelProperty(id, 'background-image'),
		outputName: panelProperty(id, 'output-name'),
		pluginIds: panelProperty(id, 'plugin-ids'),
	};
};
export const panelThickness = (config: PanelWindowConfig): number => config.size * config.nrows;
export type PanelBorders = Readonly<Record<'top' | 'right' | 'bottom' | 'left', boolean>>;
// panel_window_screen_update_borders(): a 1px border on the sides that do not
// touch the screen edge, without the side borders at 100% length
export const panelBorders = (config: PanelWindowConfig): PanelBorders => {
	const all = { top: true, right: true, bottom: true, left: true };
	const sides: Record<number, Partial<Record<keyof PanelBorders, boolean>>> = {
		[snap.none]: all,
		[snap.e]: { top: true, bottom: true, left: true },
		[snap.ec]: { top: true, bottom: true, left: true },
		[snap.w]: { top: true, bottom: true, right: true },
		[snap.wc]: { top: true, bottom: true, right: true },
		[snap.n]: { bottom: true, left: true, right: true },
		[snap.nc]: { bottom: true, left: true, right: true },
		[snap.s]: { top: true, left: true, right: true },
		[snap.sc]: { top: true, left: true, right: true },
		[snap.ne]: { bottom: true, left: true },
		[snap.se]: { left: true, top: true },
		[snap.nw]: { right: true, bottom: true },
		[snap.sw]: { right: true, top: true },
	};
	const set = sides[config.snap] ?? all;
	const borders = { top: !!set.top, right: !!set.right, bottom: !!set.bottom, left: !!set.left };
	if (config.length === 100) {
		if (config.horizontal) borders.left = borders.right = false;
		else borders.top = borders.bottom = false;
	}
	return borders;
};
// the window's thickness: the rows plus the borders across the panel
// (panel_window_get_preferred_width/height add one pixel per border)
export const panelExtent = (config: PanelWindowConfig): number => {
	const borders = panelBorders(config);
	return (
		panelThickness(config) +
		(config.horizontal ? Number(borders.top) + Number(borders.bottom) : Number(borders.left) + Number(borders.right))
	);
};
// panel_window_screen_struts_edge(): the edge the panel is visually snapped to.
export const panelSnapEdge = (config: PanelWindowConfig): PanelEdge => {
	const horizontal = config.horizontal;
	switch (config.snap) {
		case snap.e:
		case snap.ec:
			return horizontal ? 'none' : 'right';
		case snap.ne:
			return horizontal ? 'top' : 'right';
		case snap.se:
			return horizontal ? 'bottom' : 'right';
		case snap.w:
		case snap.wc:
			return horizontal ? 'none' : 'left';
		case snap.nw:
			return horizontal ? 'top' : 'left';
		case snap.sw:
			return horizontal ? 'bottom' : 'left';
		case snap.nc:
		case snap.n:
			return horizontal ? 'top' : 'none';
		case snap.sc:
		case snap.s:
			return horizontal ? 'bottom' : 'none';
	}
	return 'none';
};
export const panelStrutEdge = (config: PanelWindowConfig): PanelEdge =>
	config.autohide !== 0 || !config.struts ? 'none' : panelSnapEdge(config);
// panel_window_size_allocate_set_xy() with the browser viewport as monitor area.
export const panelRect = (
	config: PanelWindowConfig,
	view: { width: number; height: number },
	natural = 0
): PanelRect => {
	const thickness = panelExtent(config);
	const screenLength = config.horizontal ? view.width : view.height;
	let length = Math.round((screenLength * config.length) / 100);
	if (config.lengthAdjust && natural > length) length = natural;
	length = Math.max(Math.min(thickness, screenLength), Math.min(length, screenLength));
	const width = config.horizontal ? length : Math.min(thickness, view.width);
	const height = config.horizontal ? Math.min(thickness, view.height) : length;
	const clamp = (value: number, max: number): number => Math.max(0, Math.min(value, Math.max(0, max)));
	let x = clamp(config.baseX - width / 2, view.width - width);
	let y = clamp(config.baseY - height / 2, view.height - height);
	if ([snap.w, snap.nw, snap.wc, snap.sw].includes(config.snap as 5)) x = 0;
	else if ([snap.e, snap.ne, snap.ec, snap.se].includes(config.snap as 1)) x = view.width - width;
	else if (config.snap === snap.nc || config.snap === snap.sc) x = (view.width - width) / 2;
	if ([snap.ne, snap.nw, snap.nc, snap.n].includes(config.snap as 2)) y = 0;
	else if ([snap.se, snap.sw, snap.sc, snap.s].includes(config.snap as 4)) y = view.height - height;
	else if (config.snap === snap.ec || config.snap === snap.wc) y = (view.height - height) / 2;
	return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
};
// The edge an autohidden panel retracts towards. Floating panels use the
// nearest screen edge, as upstream's hidden window does.
export const panelHideEdge = (
	config: PanelWindowConfig,
	rect: PanelRect,
	view: { width: number; height: number }
): PanelEdge => {
	const edge = panelSnapEdge(config);
	if (edge !== 'none') return edge;
	const distances: Array<[PanelEdge, number]> = [
		['top', rect.y],
		['bottom', view.height - rect.y - rect.height],
		['left', rect.x],
		['right', view.width - rect.x - rect.width],
	];
	distances.sort((a, b) => a[1] - b[1]);
	return distances[0][0];
};
// Struts of every panel combine into one workarea, like xfwm4 does with
// _NET_WM_STRUT_PARTIAL. Autohidden panels and disabled struts reserve nothing.
export const panelWorkarea = (): PanelInsets => {
	const insets: PanelInsets = { top: 0, right: 0, bottom: 0, left: 0 };
	for (const id of panelIds()) {
		const config = readPanelWindow(id);
		const edge = panelStrutEdge(config);
		if (edge !== 'none') insets[edge] = Math.max(insets[edge], panelExtent(config));
	}
	return insets;
};
// Attach a panel to a screen edge, centered along it. Vertical edges switch a
// horizontal panel to vertical mode, since a horizontal panel there has no strut.
export const setPanelEdge = (id: number, edge: 'top' | 'bottom' | 'left' | 'right'): void => {
	const config = readPanelWindow(id);
	const values: Record<string, string | number> = {
		['/panels/panel-' + id + '/position']: formatPanelPosition(
			{ top: snap.nc, bottom: snap.sc, left: snap.wc, right: snap.ec }[edge],
			config.baseX,
			config.baseY
		),
	};
	if ((edge === 'left' || edge === 'right') && config.horizontal) values['/panels/panel-' + id + '/mode'] = 1;
	if ((edge === 'top' || edge === 'bottom') && !config.horizontal) values['/panels/panel-' + id + '/mode'] = 0;
	xfconf.updatePanelTree(values);
};
const firstPanel = (): PanelWindowConfig | null => {
	const ids = panelIds();
	return ids.includes(0) ? readPanelWindow(0) : ids.length ? readPanelWindow(ids[0]) : null;
};

export const getXfceLayout = (): XfceLayoutSnapshot => {
	const primary = firstPanel() ?? readPanelWindow(0);
	return {
		panel: {
			position: panelSnapEdge(primary),
			size: panelThickness(primary),
			length: primary.length,
			autohide: panelAutohideNames[primary.autohide] ?? 'never',
			locked: primary.locked,
			color: primary.backgroundRgba,
			transparent: primary.backgroundStyle === 1 && /^#[0-9a-f]{6}00$/i.test(primary.backgroundRgba),
			count: panelIds().length,
		},
		workarea: panelWorkarea(),
		appearance: {
			theme: xfconf.getProperty(visual, '/Net/ThemeName'),
			iconTheme: xfconf.getProperty(visual, '/Net/IconThemeName'),
			font: xfconf.getProperty(visual, '/Gtk/FontName'),
			dpi: xfconf.getProperty(visual, '/Xft/DPI'),
		},
		windowManager: {
			theme: xfconf.getProperty(xfwm, '/general/theme'),
			titleAlignment: xfconf.getProperty(xfwm, '/general/title_alignment'),
			snapToBorder: xfconf.getProperty(xfwm, '/general/snap_to_border'),
			snapWidth: xfconf.getProperty(xfwm, '/general/snap_width'),
			focusNew: xfconf.getProperty(xfwm, '/general/focus_new'),
			raiseOnClick: xfconf.getProperty(xfwm, '/general/raise_on_click'),
			opacity: xfconf.getProperty(xfwm, '/general/opacity'),
		},
		desktop: {
			wallpaper: xfconf.getProperty(xfdesktop, '/backdrop/screen0/monitor0/workspace0/last-image'),
			iconStyle: xfconf.getProperty(xfdesktop, '/desktop-icons/style'),
		},
	};
};

export interface XfceLayoutController {
	getSnapshot(): XfceLayoutSnapshot;
	setPanelPosition(value: 'top' | 'bottom' | 'left' | 'right'): void;
	setPanelSize(pixels: number): void;
	setWallpaper(value: string): void;
	setTheme(theme: string): void;
	subscribe(callback: (state: XfceLayoutSnapshot) => void): () => void;
	dispose(): void;
}
export interface XfceLayoutAdapter {
	root: HTMLElement;
	changeWallpaper?: (value: string) => void;
	onChange?: (state: XfceLayoutSnapshot) => void;
}

const parseFont = (name: string): { family: string; size: number } => {
	const match = name.match(/^(.+)\s+(\d{1,2})$/);
	if (!match) return { family: 'Open Sans', size: 10 };
	const family = ['Open Sans', 'Roboto Mono', 'Inconsolata'].includes(match[1]) ? match[1] : 'Open Sans';
	return { family, size: Math.max(9, Math.min(18, Number(match[2]))) };
};

export const createXfceLayoutController = (adapter: XfceLayoutAdapter): XfceLayoutController => {
	const listeners = new Set<(state: XfceLayoutSnapshot) => void>();
	let previousWallpaper = '';
	let applyingMouse = false;
	// On first use, import pre-existing cursor settings before the new settings
	// store becomes authoritative. A user who customized the cursor keeps it.
	try {
		const raw = localStorage.getItem(xfconfStorageKey);
		const persisted = raw ? (JSON.parse(raw) as { values?: { xsettings?: unknown } }) : null;
		if (!persisted?.values?.xsettings) {
			const mouse = readMouseSettings();
			xfconf.setProperty('xsettings', '/Gtk/CursorThemeName', mouse.theme);
			xfconf.setProperty('xsettings', '/Gtk/CursorThemeSize', mouse.size);
			xfconf.setProperty('xsettings', '/Mouse/Speed', mouse.speed);
		}
	} catch {
		/* private browsing still retains in-memory settings */
	}
	const apply = (): void => {
		const state = getXfceLayout();
		const root = adapter.root;
		root.dataset.xfceTheme = state.appearance.theme;
		root.dataset.xfceWindowTheme = state.windowManager.theme;
		root.dataset.xfceTitleAlignment = state.windowManager.titleAlignment;
		root.dataset.xfcePanelPosition = state.panel.position;
		root.dataset.xfcePanelAutohide = state.panel.autohide;
		root.dataset.xfcePanelLocked = String(state.panel.locked);
		root.dataset.xfceIconStyle = state.desktop.iconStyle;
		root.dataset.xfcePanelCount = String(state.panel.count);
		root.style.setProperty('--vo-panel-height', state.panel.size + 'px');
		root.style.setProperty('--vo-panel-length', state.panel.length + '%');
		root.style.setProperty('--vo-panel-color', state.panel.color);
		for (const edge of ['top', 'right', 'bottom', 'left'] as const)
			root.style.setProperty('--vo-workarea-' + edge, state.workarea[edge] + 'px');
		root.style.setProperty('--vo-window-opacity', String(state.windowManager.opacity));
		root.style.setProperty('--vo-snap-width', state.windowManager.snapWidth + 'px');
		const font = parseFont(state.appearance.font);
		root.style.setProperty('--vo-ui-font', "'" + font.family + "', sans-serif");
		root.style.setProperty('--vo-ui-font-size', font.size + 'px');
		root.style.setProperty('--vo-ui-dpi', String(state.appearance.dpi));
		if (state.desktop.wallpaper !== previousWallpaper) {
			previousWallpaper = state.desktop.wallpaper;
			adapter.changeWallpaper?.(
				state.desktop.wallpaper.startsWith('/tango/')
					? state.desktop.wallpaper.slice('/tango/'.length)
					: state.desktop.wallpaper
			);
		}
		adapter.onChange?.(state);
		for (const listener of listeners) listener(state);
	};
	const applyCursor = (): void => {
		if (applyingMouse) return;
		const previous = readMouseSettings();
		const next: MouseSettings = {
			theme: xfconf.getProperty('xsettings', '/Gtk/CursorThemeName'),
			speed: xfconf.getProperty('xsettings', '/Mouse/Speed'),
			size: xfconf.getProperty('xsettings', '/Gtk/CursorThemeSize'),
		};
		if (previous.theme === next.theme && previous.speed === next.speed && previous.size === next.size) return;
		applyingMouse = true;
		try {
			saveMouseSettings(next);
		} finally {
			applyingMouse = false;
		}
	};
	const onMouseChange = (): void => {
		if (applyingMouse) return;
		const settings = readMouseSettings();
		xfconf.setProperty('xsettings', '/Gtk/CursorThemeName', settings.theme);
		xfconf.setProperty('xsettings', '/Gtk/CursorThemeSize', settings.size);
		xfconf.setProperty('xsettings', '/Mouse/Speed', settings.speed);
	};
	const unsubscribe = xfconf.subscribe((change) => {
		if (
			change.channel === 'xsettings' &&
			(change.path === '/Gtk/CursorThemeName' ||
				change.path === '/Gtk/CursorThemeSize' ||
				change.path === '/Mouse/Speed')
		)
			applyCursor();
		apply();
	});
	window.addEventListener('vibeos:mouse-changed', onMouseChange);
	applyCursor();
	apply();
	return {
		getSnapshot: getXfceLayout,
		// the first listed panel, which is panel-1 in upstream's default layout
		setPanelPosition: (position) => {
			const first = firstPanel();
			if (first) setPanelEdge(first.id, position);
		},
		setPanelSize: (pixels) => {
			const first = firstPanel();
			if (first) xfconf.setProperty(panel, `/panels/panel-${first.id}/size`, pixels);
		},
		setWallpaper: (wallpaper) =>
			xfconf.setProperty(xfdesktop, '/backdrop/screen0/monitor0/workspace0/last-image', wallpaper),
		setTheme: (theme) => xfconf.setProperty(visual, '/Net/ThemeName', theme),
		subscribe(callback) {
			listeners.add(callback);
			callback(getXfceLayout());
			return () => {
				listeners.delete(callback);
			};
		},
		dispose() {
			unsubscribe();
			window.removeEventListener('vibeos:mouse-changed', onMouseChange);
			listeners.clear();
		},
	};
};
