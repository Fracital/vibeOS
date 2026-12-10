// xfce4-panel e801d6e2, panel/panel-window.c and panel-window.h.
// Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
// GObject boilerplate (class_init, init, constructed, get/set_property,
// finalize) maps to the PanelWindow constructor, fields, getProperty,
// setProperty and dispose. The GtkWindow, GdkSeat and XfwScreen calls go
// through PanelWindowHost. The target is Broadway, so WINDOWING_IS_X11 () and
// gtk_layer_is_supported () are FALSE: X11 and layer-shell branches are left
// out where the C tests them, with the line that shows it.
import {
	PanelBaseWindow, PanelBorders, PanelBgStyle, type PanelBaseWindowHost, type PanelBaseProperty,
	type PanelPluginExternal, type Rgba, type TimerHandle,
} from './panel-base-window.ts';
import {
	AutohideBehavior, AutohideState, cubicEaseOut, defaultAutohideSize, defaultPopdownDelay,
	defaultPopdownSpeed, defaultPopupDelay, gMaxint, minAutohideSize,
} from './panel-autohide.ts';
import { XfceScreenPosition } from './vgtk-panel/libxfce4panel-enums.ts';

export { PanelBorders, PanelBgStyle, AutohideBehavior, AutohideState };

export interface Rectangle {
	x: number;
	y: number;
	width: number;
	height: number;
}

export enum SnapPosition {
	// no snapping
	None,
	// right edge: right, top right, right center, bottom right
	E, NE, EC, SE,
	// left edge: left, top left, left center, bottom left
	W, NW, WC, SW,
	// top and bottom: top center, bottom center, top, bottom
	NC, SC, N, S,
}

enum EdgeGravity {
	None = 0,
	Start = SnapPosition.NE - SnapPosition.E,
	Center = SnapPosition.EC - SnapPosition.E,
	End = SnapPosition.SE - SnapPosition.E,
}

export enum StrutsEdge {
	None = 0, Left, Right, Top, Bottom,
}

export enum Strut {
	Left = 0, Right, Top, Bottom,
	LeftStartY, LeftEndY, RightStartY, RightEndY,
	TopStartX, TopEndX, BottomStartX, BottomEndX,
}
export const nStruts = 12;

export enum PluginProp {
	HiddenEvent, Mode, ScreenPosition, Nrows, Size, IconSize, DarkMode,
}

export const snapDistance = 10;
export const handleSpacing = 4;
export const handleDots = 2;
export const handlePixels = 2;
export const handlePixelSpace = 1;
export const handleSize = handleDots * (handlePixels + handlePixelSpace) - handlePixelSpace;
export const handleSizeTotal = 2 * handleSpacing + handleSize;
// common/panel-private.h
export const offscreen = -9999;

// panel-window.h
export const minSize = 16, maxSize = 128, defaultSize = 48;
export const minIconSize = 0, maxIconSize = 256, defaultIconSize = 0;
export const minNrows = 1, maxNrows = 6, defaultNrows = 1;

// gtk_accelerator_get_default_mod_mask () bits of GdkModifierType
export const shiftMask = 1 << 0, controlMask = 1 << 2, mod1Mask = 1 << 3;
export const superMask = 1 << 26, hyperMask = 1 << 27, metaMask = 1 << 28;
export const defaultModMask = shiftMask | controlMask | mod1Mask | superMask | hyperMask | metaMask;

// XfwWindowState bits used here
export const xfwWindowStateShaded = 1 << 4;
export const xfwWindowStateMaximized = 1 << 3;

const clamp = (value: number, low: number, high: number): number =>
	value > high ? high : value < low ? low : value;

// gdk_rectangle_intersect () without the destination
export function rectanglesIntersect(a: Rectangle, b: Rectangle): boolean {
	const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
	const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
	return x < x2 && y < y2;
}

// XfwMonitor: connector name and logical geometry
export interface XfwMonitor extends Rectangle {
	connector: string | null;
	primary: boolean;
}

// XfwWindow as the autohide code reads it
export interface XfwWindow {
	readonly id: string;
	geometry: Rectangle;
	// xfw_window_get_window_type () == XFW_WINDOW_TYPE_DESKTOP
	desktop: boolean;
	state: number;
	// connectors of xfw_window_get_monitors ()
	monitors: string[];
}

// XfcePanelPluginProvider calls panel-window.c makes on each itembar child
export interface PanelPluginProvider {
	setLocked(locked: boolean): void;
	setMode(mode: number): void;
	setScreenPosition(position: XfceScreenPosition): void;
	setSize(size: number): void;
	setIconSize(size: number): void;
	setDarkMode(dark: boolean): void;
	setNrows(rows: number): void;
	emitHiddenEvent?(hidden: boolean): void;
	hiddenEvent?(hidden: boolean): void;
	// set for a PanelPluginExternal only
	external?: PanelPluginExternal & { getOpacity?(): number };
}

export type PanelMenuAction = 'add-items' | 'preferences' | 'lock' | 'logout' | 'help' | 'about' | 'tic-tac-toe';
export type PanelMenuEntry =
	| { kind: 'title'; label: string }
	| { kind: 'separator' }
	| { kind: 'item'; label: string; icon?: string; action: PanelMenuAction }
	| { kind: 'check'; label: string; active: boolean; action: PanelMenuAction };

export interface PanelButtonEvent {
	// GdkEventButton.button, 1 to 5
	button: number;
	// GDK_BUTTON_PRESS; double and triple clicks arrive as extra events
	press: boolean;
	// event->window == gtk_widget_get_window (widget)
	onWindow: boolean;
	state: number;
	time: number;
	x: number;
	y: number;
	xRoot: number;
	yRoot: number;
}

export interface PanelMotionEvent {
	x: number;
	y: number;
	xRoot: number;
	yRoot: number;
}

export interface AutohideWindowHost extends PanelBaseWindowHost {
	show(): void;
	hide(): void;
	isVisible(): boolean;
	resize(width: number, height: number): void;
	move(x: number, y: number): void;
	destroy(): void;
}

export interface PanelWindowHost extends PanelBaseWindowHost {
	// xfw_screen_get_monitors ()
	monitors(): XfwMonitor[];
	// gdk_display_get_monitor_at_point () mapped to its XfwMonitor
	monitorAtPoint(x: number, y: number): XfwMonitor | undefined;
	// panel_screen_get_width () / panel_screen_get_height ()
	screenWidth(): number;
	screenHeight(): number;
	// xfw_screen_get_active_window ()
	activeWindow(): XfwWindow | null;
	// the itembar requisition, undefined without a child
	childPreferredWidth(): { minimum: number; natural: number } | undefined;
	childPreferredHeight(): { minimum: number; natural: number } | undefined;
	allocateChild(rect: Rectangle): void;
	// gtk_widget_set_allocation () size of the toplevel
	setAllocation(width: number, height: number): void;
	// gtk_window_move () / gtk_window_get_position () / gtk_window_get_size ()
	move(x: number, y: number): void;
	getPosition(): { x: number; y: number };
	getSize(): { width: number; height: number };
	show(): void;
	hide(): void;
	isVisible(): boolean;
	isDrawable(): boolean;
	// gdk_seat_grab () on the event window with the "move" cursor
	grabPointer(event: PanelButtonEvent): boolean;
	ungrabPointer(): void;
	createAutohideWindow(styleClass: string): AutohideWindowHost;
	// the vibeOS work-area reservation standing in for _NET_WM_STRUT_PARTIAL
	setStruts(struts: readonly number[]): void;
	providers(): Iterable<PanelPluginProvider>;
	// g_object_notify (); origin 'binding' when xfconf itself set the value
	propertyNotify(property: PanelWindowProperty, value: PanelWindowValue, origin: PropertyOrigin): void;
	popupMenu(entries: PanelMenuEntry[], event: PanelButtonEvent, activate: (action: PanelMenuAction, active?: boolean) => void, deactivate: () => void): void;
	menuAction(action: Exclude<PanelMenuAction, 'lock'>): void;
	// panel_window_pointer_is_outside () device test
	pointerIsOutside(): boolean;
	// gtk_widget_style_get () of the XfcePanelWindow style properties
	styleProperty(name: 'popup-delay' | 'popdown-delay' | 'autohide-size'): number | undefined;
	// g_object_set (gtk_settings_get_default (), "gtk-application-prefer-dark-theme")
	setPreferDarkTheme(dark: boolean): void;
	// g_signal_connect_after (window, "draw") for one draw
	afterDraw(callback: () => void): void;
	// g_idle_add_once ()
	idle(callback: () => void): void;
	// gtk_window_present ()
	present(): void;
	// panel_debug_has_domain (PANEL_DEBUG_YES) and panel_debug ()
	debug?(message: string): void;
}

export type PanelWindowValue = number | boolean | string | Rgba | null;
export type PropertyOrigin = 'user' | 'binding';
export type PanelWindowProperty = PanelBaseProperty | 'id' | 'mode' | 'size' | 'icon-size' | 'dark-mode' | 'nrows' |
	'length' | 'length-max' | 'length-adjust' | 'position-locked' | 'autohide-behavior' | 'popdown-speed' |
	'span-monitors' | 'output-name' | 'position' | 'enable-struts' | 'keep-below';

// g_param_spec ranges from panel_window_class_init and panel_base_window_class_init;
// g_object_set rejects a value outside them with a warning
const uintSpecs: Partial<Record<PanelWindowProperty, [number, number]>> = {
	mode: [0, 2], size: [minSize, maxSize], 'icon-size': [minIconSize, maxIconSize], nrows: [minNrows, maxNrows],
	'length-max': [1, 0xffffffff], 'autohide-behavior': [AutohideBehavior.Never, AutohideBehavior.Always],
	'popdown-speed': [0, gMaxint], 'enter-opacity': [0, 100], 'leave-opacity': [0, 100],
	'background-style': [PanelBgStyle.None, PanelBgStyle.Image], borders: [0, 0xffffffff],
};
const booleanProps = new Set<PanelWindowProperty>(['dark-mode', 'length-adjust', 'position-locked', 'span-monitors', 'enable-struts', 'keep-below', 'active']);
const stringProps = new Set<PanelWindowProperty>(['output-name', 'position', 'background-image']);
const baseProps = new Set<PanelWindowProperty>(['enter-opacity', 'leave-opacity', 'borders', 'active', 'composited', 'background-style', 'background-rgba', 'background-image']);

export function validatePropertyValue(name: PanelWindowProperty, value: unknown): boolean {
	const range = uintSpecs[name];
	if (range) return typeof value === 'number' && Number.isInteger(value) && value >= range[0] && value <= range[1];
	if (name === 'length') return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 100;
	if (name === 'id') return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= gMaxint;
	if (booleanProps.has(name)) return typeof value === 'boolean';
	if (stringProps.has(name)) return value === null || typeof value === 'string';
	if (name === 'background-rgba') return value === null || (typeof value === 'object' && value !== null &&
		['red', 'green', 'blue', 'alpha'].every(key => typeof (value as Record<string, unknown>)[key] === 'number'));
	return false;
}

// a GLib timeout source: the callback returns true to run again; remove ()
// and a false return both run the destroy notify
class TimeoutSource {
	private handle: TimerHandle | undefined;
	private removed = false;
	constructor(private readonly host: PanelBaseWindowHost, private readonly delay: number,
		private readonly callback: () => boolean, private readonly destroy?: () => void) {
		this.handle = host.schedule(() => this.dispatch(), delay);
	}
	private dispatch(): void {
		this.handle = undefined;
		if (this.removed) return;
		if (this.callback() && !this.removed) this.handle = this.host.schedule(() => this.dispatch(), this.delay);
		else this.finish();
	}
	private finish(): void {
		if (this.removed) return;
		this.removed = true;
		this.destroy?.();
	}
	remove(): void {
		if (this.handle !== undefined) this.host.cancel(this.handle);
		this.handle = undefined;
		this.finish();
	}
}

interface AutohideWindow {
	host: AutohideWindowHost;
	model: PanelBaseWindow;
}

// properties panel_window_set_autohide_behavior binds onto the hidden window
// ("role" and "screen" are GtkWindow properties the port has no counterpart for)
const autohideBoundProperties: readonly PanelBaseProperty[] = ['enter-opacity', 'leave-opacity', 'borders', 'background-style', 'background-rgba'];

export class PanelWindow extends PanelBaseWindow {
	// unique id of this panel
	id = -1;
	// whether the user is allowed to make changes to this window
	locked = true;
	// working area of this panel
	area: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
	private screenSet = false;
	// struts information
	strutsEdge = StrutsEdge.None;
	struts: number[] = new Array(nStruts).fill(0);
	strutsEnabled = true;
	keepBelow = false;
	darkMode = false;
	// window positioning
	size = defaultSize;
	iconSize = defaultIconSize;
	length = 0.10;
	lengthMax = 1;
	lengthAdjust = true;
	mode = 0;
	nrows = defaultNrows;
	snapPosition = SnapPosition.None;
	floating = true;
	spanMonitors = false;
	outputName: string | null = null;
	// allocated position of the panel
	alloc: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
	// autohiding
	xfwActiveWindow: XfwWindow | null = null;
	autohideWindow: AutohideWindow | null = null;
	autohideBehavior = AutohideBehavior.Never;
	autohideState = AutohideState.Visible;
	private autohideTimeoutId: TimeoutSource | undefined;
	private autohideEaseOutId: TimeoutSource | undefined;
	private opacityTimeoutId: TimerHandle | undefined;
	autohideBlock = 0;
	autohideSize = defaultAutohideSize;
	popdownSpeed = defaultPopdownSpeed;
	popdownProgress = -gMaxint;
	// popup/down delay from gtk style
	popupDelay = defaultPopupDelay;
	popdownDelay = defaultPopdownDelay;
	// whether the window position is locked
	positionLocked = false;
	// window base point
	baseX = -1;
	baseY = -1;
	// window drag information
	grabTime = 0;
	grabX = 0;
	grabY = 0;
	// Wayland
	wlActiveIsMaximized = false;
	private realized = false;
	private disposed = false;

	// panel_window_new: g_object_new runs init, the construct-only "id",
	// then constructed; autohide_block is assigned last
	constructor(protected readonly host: PanelWindowHost, id: number, autohideBlock: number) {
		super(host);
		this.init();
		this.id = id;
		this.constructed();
		this.autohideBlock = autohideBlock;
	}

	// panel_window_init. Not resizable, so the allocation follows the size
	// request; the "fake" drop zone for autohide drag motion is the view's
	// dragover listener on the window element.
	private init(): void {
		// set the screen
		this.screenChanged();
		// notify::scale-factor goes to forceRedraw () and scaleFactorChanged ();
		// notify::is-active is connected on X11 only (panel-window.c:759)
	}

	// panel_window_constructed
	private constructed(): void {
		this.host.setStyleClass('panel-' + this.id, true);
	}

	get horizontal(): boolean {
		return this.mode === 0;
	}

	// panel_window_decrease_size
	private decreaseSize(): void {
		this.setProperty('size', this.size - 1);
	}

	// panel_window_force_redraw: a workaround to force external plugins to
	// fully re-render when the scale factor changes; connected to notify::scale-factor
	forceRedraw(): void {
		this.host.afterDraw(() => this.decreaseSize());
		this.setProperty('size', this.size + 1);
	}

	// notify::scale-factor: both handlers, in connection order
	scaleChanged(): void {
		this.scaleFactorChanged();
		this.forceRedraw();
	}

	// panel_window_is_active_changed: connected on X11 only
	// (panel-window.c:759), so the Broadway build never calls it
	isActiveChanged(active: boolean): void {
		if (active) this.freezeAutohide();
		else this.thawAutohide();
	}

	// panel_window_keep_below: returns at once without layer shell
	// (panel-window.c:670); /force-all-external is only read with layer shell
	private keepBelowApply(): void {
		return;
	}

	// panel_window_get_property
	getProperty(name: PanelWindowProperty): PanelWindowValue {
		switch (name) {
			case 'id': return this.id;
			case 'mode': return this.mode;
			case 'size': return this.size;
			case 'icon-size': return this.iconSize;
			case 'dark-mode': return this.darkMode;
			case 'nrows': return this.nrows;
			case 'length': return this.length * 100;
			case 'length-max': return this.lengthMax;
			case 'length-adjust': return this.lengthAdjust;
			case 'position-locked': return this.positionLocked;
			case 'autohide-behavior': return this.autohideBehavior;
			case 'popdown-speed': return this.popdownSpeed;
			case 'span-monitors': return this.spanMonitors;
			case 'output-name': return this.outputName;
			case 'position': return this.getPositionProperty();
			case 'enable-struts': return this.strutsEnabled;
			case 'keep-below': return this.keepBelow;
			default: return this.getBaseProperty(name);
		}
	}

	getPositionProperty(): string {
		return 'p=' + this.snapPosition + ';x=' + this.baseX + ';y=' + this.baseY;
	}

	// g_object_set (): validate against the param spec, set, then notify
	setProperty(name: PanelWindowProperty, value: unknown, origin: PropertyOrigin = 'user'): boolean {
		if (name === 'id' || name === 'composited' || !validatePropertyValue(name, value)) return false;
		if (baseProps.has(name)) this.setBaseProperty(name as PanelBaseProperty, value);
		else this.setWindowProperty(name, value);
		this.notifyProperty(name, origin);
		return true;
	}

	private notifyProperty(name: PanelWindowProperty, origin: PropertyOrigin): void {
		// g_object_bind_property (G_BINDING_DEFAULT) onto the autohide window
		if (this.autohideWindow !== null && (autohideBoundProperties as readonly string[]).includes(name))
			this.autohideWindow.model.setBaseProperty(name as PanelBaseProperty, this.getBaseProperty(name as PanelBaseProperty));
		this.host.propertyNotify(name, this.getProperty(name), origin);
	}

	// panel_window_set_property
	private setWindowProperty(name: PanelWindowProperty, value: unknown): void {
		switch (name) {
			case 'mode': {
				const mode = Number(value);
				if (this.mode !== mode) {
					this.mode = mode;
					this.screenLayoutChanged();
				}
				this.orientationChanged(this.mode);
				// send the new orientation and screen position to the panel plugins
				this.pluginsUpdate(PluginProp.Mode);
				this.pluginsUpdate(PluginProp.ScreenPosition);
				break;
			}
			case 'size': {
				const size = Number(value);
				if (this.size !== size) {
					this.size = size;
					this.host.queueResize();
				}
				// send the new size to the panel plugins
				this.pluginsUpdate(PluginProp.Size);
				break;
			}
			case 'icon-size':
				this.iconSize = Number(value);
				// send the new icon size to the panel plugins
				this.pluginsUpdate(PluginProp.IconSize);
				break;
			case 'dark-mode':
				this.darkMode = value === true;
				// set dark mode for the main application and plugins
				this.host.setPreferDarkTheme(this.darkMode);
				this.pluginsUpdate(PluginProp.DarkMode);
				break;
			case 'nrows': {
				const rows = Number(value);
				if (this.nrows !== rows) {
					this.nrows = rows;
					this.host.queueResize();
				}
				// send the new size to the panel plugins
				this.pluginsUpdate(PluginProp.Nrows);
				break;
			}
			case 'length': {
				const length = Number(value) / 100;
				if (this.length !== length) {
					const update = this.length === 1.00 || length === 1.00;
					this.length = length;
					if (update) this.screenUpdateBorders();
					this.host.queueResize();
				}
				break;
			}
			case 'length-max':
				this.lengthMax = Number(value);
				break;
			case 'length-adjust':
				if (this.lengthAdjust !== value) {
					this.lengthAdjust = value === true;
					this.host.queueResize();
				}
				break;
			case 'position-locked':
				if (this.positionLocked !== value) {
					this.positionLocked = value === true;
					this.host.queueResize();
				}
				break;
			case 'autohide-behavior':
				this.setAutohideBehavior(Math.min(Number(value), AutohideBehavior.Always));
				break;
			case 'popdown-speed':
				this.popdownSpeed = Number(value);
				break;
			case 'span-monitors':
				// set only on X11 (panel-window.c:981)
				break;
			case 'output-name':
				this.outputName = typeof value === 'string' && value !== '' ? value : null;
				this.screenLayoutChanged();
				break;
			case 'position': {
				const match = typeof value === 'string' ? /^p=\s*([+-]?\d+);x=\s*([+-]?\d+);y=\s*([+-]?\d+)/.exec(value) : null;
				if (match) {
					this.snapPosition = clamp(Number(match[1]), SnapPosition.None, SnapPosition.S);
					this.baseX = Math.max(Number(match[2]), 0);
					this.baseY = Math.max(Number(match[3]), 0);
					// layer-shell anchors: gtk_layer_is_supported () is FALSE
					this.screenLayoutChanged();
					// send the new screen position to the panel plugins
					this.pluginsUpdate(PluginProp.ScreenPosition);
				}
				break;
			}
			case 'enable-struts':
				if (value !== this.strutsEnabled) {
					this.strutsEnabled = value === true;
					this.screenLayoutChanged();
				}
				break;
			case 'keep-below':
				if (value !== this.keepBelow) {
					this.keepBelow = value === true;
					this.keepBelowApply();
				}
				break;
		}
	}

	// panel_window_finalize
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;

		// disconnect from active screen
		this.updateXfwScreen(false);

		// stop running autohide timeout
		this.autohideTimeoutId?.remove();
		this.autohideEaseOutId?.remove();
		if (this.opacityTimeoutId !== undefined) this.host.cancel(this.opacityTimeoutId);
		this.opacityTimeoutId = undefined;

		// destroy the autohide window
		if (this.autohideWindow !== null) {
			this.autohideWindow.model.disposeBase();
			this.autohideWindow.host.destroy();
			this.autohideWindow = null;
		}
		this.outputName = null;
		this.host.setStruts(new Array(nStruts).fill(0));
		this.disposeBase();
	}

	// panel_window_draw: the background and borders are PanelBaseWindow's;
	// this returns the handle dots drawn without antialiasing and with
	// CAIRO_OPERATOR_SOURCE, first the 2x2 dots at alpha 0.5 of the
	// foreground, then 1x1 dots at alpha 0.15 over their top left pixel
	draw(): { size: number; alpha: number; rects: Rectangle[] }[] {
		if (this.positionLocked || !this.host.isDrawable()) return [];
		let handleW: number, handleH: number, xs: number, xe: number, ys: number, ye: number;
		if (this.horizontal) {
			handleH = Math.trunc(this.alloc.height / 2);
			handleW = handleSize;
			xs = handleSpacing + 1;
			xe = this.alloc.width - handleSize - handleSize;
			ys = ye = Math.trunc((this.alloc.height - handleH) / 2);
		} else {
			handleH = handleSize;
			handleW = Math.trunc(this.alloc.width / 2);
			xs = xe = Math.trunc((this.alloc.width - handleW) / 2);
			ys = handleSpacing + 1;
			ye = this.alloc.height - handleSize - handleSize;
		}
		const passes: { size: number; alpha: number; rects: Rectangle[] }[] = [];
		for (let i = handlePixels; i >= handlePixels - 1; i--) {
			const rects: Rectangle[] = [];
			// guint loop bounds: a negative handle size draws nothing
			for (let xx = 0; xx < (handleW >>> 0); xx += handlePixels + handlePixelSpace)
				for (let yy = 0; yy < (handleH >>> 0); yy += handlePixels + handlePixelSpace) {
					rects.push({ x: xs + xx, y: ys + yy, width: i, height: i });
					rects.push({ x: xe + xx, y: ye + yy, width: i, height: i });
				}
			passes.push({ size: i, alpha: i === handlePixels ? 0.5 : 0.15, rects });
		}
		return passes;
	}

	// panel_window_delete_event: do not respond to alt-f4 or any other signals
	deleteEvent(): boolean {
		return true;
	}

	// panel_window_enter_notify_event; the view drops GDK_NOTIFY_INFERIOR crossings
	enterNotifyEvent(): boolean {
		// update autohide status
		if (this.autohideBlock === 0) {
			this.opacityEnterQueue(true);
			if (this.autohideBehavior !== AutohideBehavior.Never) this.autohideQueue(AutohideState.Visible);
		}
		return false;
	}

	// panel_window_leave_notify_event; the view drops GDK_NOTIFY_INFERIOR crossings
	leaveNotifyEvent(): boolean {
		this.dragLeave();
		return false;
	}

	// panel_window_drag_motion: GtkWidget has no default drag_motion
	dragMotion(): boolean {
		return true;
	}

	// panel_window_drag_leave
	dragLeave(): void {
		if (this.autohideBlock > 0) return;

		this.opacityEnterQueue(false);

		// queue an autohide timeout if needed
		if (this.autohideBehavior !== AutohideBehavior.Never) {
			// simulate a geometry change to check for overlapping windows with intelligent hiding
			if (this.autohideBehavior === AutohideBehavior.Intelligently)
				this.activeWindowGeometryChanged(this.xfwActiveWindow);
			// otherwise just hide the panel
			else this.autohideQueue(AutohideState.PopdownSlow);
		}
	}

	// panel_window_motion_notify_event
	motionNotifyEvent(event: PanelMotionEvent): boolean {
		const retval = true;

		// sometimes the panel does not receive enter events so let's fill this gap here
		if (this.getIsComposited() && !this.getOpacityIsEnter()) this.opacityEnterQueue(true);

		// leave when the pointer is not grabbed
		if (this.grabTime === 0) return false;

		// get the pointer position from the event
		const pointerX = event.xRoot;
		const pointerY = event.yRoot;

		// the 0x0 coordinate is a sign the cursor is on another screen than the
		// panel being dragged; Broadway has one GdkScreen, so
		// gdk_device_get_position () always returns the panel's screen
		if (event.x === 0 && event.y === 0) {
			// same screen: nothing to do
		} else if (!this.spanMonitors && (pointerX < this.area.x || pointerY < this.area.y
			|| pointerX > this.area.x + this.area.width || pointerY > this.area.y + this.area.height)) {
			// the pointer moved to another monitor: set the base point to the
			// cursor position and update the working area
			this.baseX = pointerX;
			this.baseY = pointerY;
			this.screenLayoutChanged();
		}

		// calculate the new window position, but keep it inside the working geometry
		let windowX = pointerX - this.grabX;
		windowX = clamp(windowX, this.area.x, this.area.x + this.area.width - this.alloc.width);
		let windowY = pointerY - this.grabY;
		windowY = clamp(windowY, this.area.y, this.area.y + this.area.height - this.alloc.height);

		// update the grab coordinates
		this.grabX = clamp(pointerX - windowX, 0, this.alloc.width);
		this.grabY = clamp(pointerY - windowY, 0, this.alloc.height);

		// update the base coordinates
		this.baseX = windowX + Math.trunc(this.alloc.width / 2);
		this.baseY = windowY + Math.trunc(this.alloc.height / 2);

		// update the allocation
		this.alloc.x = windowX;
		this.alloc.y = windowY;

		// update the snapping position
		const snapPosition = this.snapPositionCompute();
		if (snapPosition !== this.snapPosition) this.snapPosition = snapPosition;

		// update the working area
		this.screenLayoutChanged();
		return retval;
	}

	// panel_window_button_press_event with the vibeOS Broadway patch
	// (wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch): Broadway takes
	// the gdk_seat_grab () path X11 takes
	buttonPressEvent(event: PanelButtonEvent): boolean {
		// leave if the event is not for this window
		if (!event.onWindow) return false;

		const modifiers = event.state & defaultModMask;
		if (event.button === 1 && event.press && !this.positionLocked && modifiers === 0) {
			if (this.grabTime !== 0) return false;

			// grab the pointer for dragging the window
			const grabbed = this.host.grabPointer(event);

			// set the grab info if the grab was successfully made
			if (grabbed) {
				this.grabTime = event.time;
				this.grabX = event.x;
				this.grabY = event.y;
				this.freezeAutohide();
			}
			return grabbed;
		}
		if (event.button === 3 || (event.button === 1 && modifiers === controlMask)) {
			this.menuPopup(event, modifiers === shiftMask);
			return true;
		}

		// GtkWindow chains to a NULL button_release_event
		return false;
	}

	// panel_window_button_release_event
	buttonReleaseEvent(): boolean {
		if (this.grabTime !== 0) {
			// ungrab the pointer
			this.host.ungrabPointer();
			this.grabTime = 0;

			// store the new position
			this.notifyProperty('position', 'user');

			// send the new screen position to the panel plugins
			this.pluginsUpdate(PluginProp.ScreenPosition);

			// release autohide lock
			this.thawAutohide();
			return true;
		}
		return false;
	}

	// panel_window_get_preferred_width
	getPreferredWidth(): { minimum: number; natural: number } {
		const child = this.host.childPreferredWidth();
		let mWidth = child?.minimum ?? 0;
		let nWidth = child?.natural ?? 0;
		let extraWidth = 0;

		// handle size
		if (!this.positionLocked && this.horizontal) extraWidth += 2 * handleSizeTotal;

		// get the active borders
		const borders = this.getBorders();
		if (borders & PanelBorders.Left) extraWidth++;
		if (borders & PanelBorders.Right) extraWidth++;

		mWidth += extraWidth;
		nWidth += extraWidth;

		// respect the length and monitor/screen size
		if (this.horizontal) {
			if (!this.lengthAdjust) mWidth = nWidth = extraWidth;
			const length = Math.trunc(this.area.width * this.length);
			mWidth = clamp(mWidth, length, this.area.width);
			nWidth = clamp(nWidth, length, this.area.width);
		}
		return { minimum: mWidth, natural: nWidth };
	}

	// panel_window_get_preferred_height
	getPreferredHeight(): { minimum: number; natural: number } {
		const child = this.host.childPreferredHeight();
		let mHeight = child?.minimum ?? 0;
		let nHeight = child?.natural ?? 0;
		let extraHeight = 0;

		// handle size
		if (!this.positionLocked && !this.horizontal) extraHeight += 2 * handleSizeTotal;

		// get the active borders
		const borders = this.getBorders();
		if (borders & PanelBorders.Top) extraHeight++;
		if (borders & PanelBorders.Bottom) extraHeight++;

		mHeight += extraHeight;
		nHeight += extraHeight;

		// respect the length and monitor/screen size
		if (!this.horizontal) {
			if (!this.lengthAdjust) mHeight = nHeight = extraHeight;
			const length = Math.trunc(this.area.height * this.length);
			mHeight = clamp(mHeight, length, this.area.height);
			nHeight = clamp(nHeight, length, this.area.height);
		}
		return { minimum: mHeight, natural: nHeight };
	}

	// panel_window_get_preferred_width_for_height
	getPreferredWidthForHeight(_height: number): { minimum: number; natural: number } {
		return this.getPreferredWidth();
	}

	// panel_window_get_preferred_height_for_width
	getPreferredHeightForWidth(_width: number): { minimum: number; natural: number } {
		return this.getPreferredHeight();
	}

	// the size negotiation gtk_widget_queue_resize () ends in: a window that is
	// not resizable is allocated its natural request at 0,0
	layout(): void {
		const width = this.getPreferredWidth().natural;
		const height = this.getPreferredHeight().natural;
		this.sizeAllocate({ x: 0, y: 0, width, height });
	}

	// panel_window_size_allocate
	sizeAllocate(alloc: Rectangle): void {
		this.host.setAllocation(alloc.width, alloc.height);
		this.alloc = { ...alloc };

		if (this.autohideBehavior !== AutohideBehavior.Never
			&& (this.autohideState === AutohideState.Hidden || this.autohideState === AutohideState.Popup)) {
			const autohideRunning = this.autohideTimeoutId !== undefined || this.autohideEaseOutId !== undefined;
			const hidden = this.autohideWindow;

			// autohide timeout is already running, so let's wait with hiding the panel
			if (autohideRunning && hidden !== null && hidden.host.isVisible()) return;

			// window is invisible
			this.alloc.x = this.alloc.y = offscreen;

			// set hidden window size
			let w = this.autohideSize, h = this.autohideSize;
			switch (this.snapPosition) {
				// left or right of the screen
				case SnapPosition.E:
				case SnapPosition.EC:
				case SnapPosition.W:
				case SnapPosition.WC:
					h = alloc.height;
					break;
				// top or bottom of the screen
				case SnapPosition.NC:
				case SnapPosition.SC:
				case SnapPosition.N:
				case SnapPosition.S:
					w = alloc.width;
					break;
				// corner or floating panel
				default:
					if (this.horizontal) w = alloc.width;
					else h = alloc.height;
					break;
			}

			// position the autohide window
			hidden?.host.resize(w, h);
			const { x, y } = this.sizeAllocateSetXy(w, h);

			// on X11/xfwm4 it should be moved after being shown, so it is taken into account
			hidden?.host.move(x, y);
			hidden?.host.show();
			hidden?.host.move(x, y);

			// slide out the panel window with popdown_speed, but ignore panels that are
			// floating, i.e. not attached to a GdkScreen border
			if (this.horizontal && (y + h === this.host.screenHeight() || y === 0)) {
				this.popdownProgress = this.alloc.height;
				this.floating = false;
			} else if (!this.horizontal && (x + w === this.host.screenWidth() || x === 0)) {
				this.popdownProgress = this.alloc.width;
				this.floating = false;
			} else this.floating = true;

			// make the panel invisible without animation
			if (!autohideRunning && (this.floating || this.popdownSpeed === 0)) {
				// cancel any pending animations
				this.autohideEaseOutId?.remove();
				this.move(this.alloc.x, this.alloc.y);
			}
		} else {
			// stop a running autohide animation
			this.autohideEaseOutId?.remove();

			// update the allocation
			const { x, y } = this.sizeAllocateSetXy(alloc.width, alloc.height);
			this.alloc.x = x;
			this.alloc.y = y;

			// update the struts if needed, leave when nothing changed
			if (this.strutsEdge !== StrutsEdge.None && this.autohideBehavior === AutohideBehavior.Never)
				this.screenStrutsSet();

			this.autohideWindow?.host.hide();
			this.move(this.alloc.x, this.alloc.y);
		}

		// allocate the itembar
		const child: Rectangle = { x: 0, y: 0, width: alloc.width, height: alloc.height };

		// set position against the borders
		const borders = this.getBorders();
		if (borders & PanelBorders.Left) { child.x++; child.width--; }
		if (borders & PanelBorders.Top) { child.y++; child.height--; }
		if (borders & PanelBorders.Right) child.width--;
		if (borders & PanelBorders.Bottom) child.height--;

		// keep space for the panel handles if not locked
		if (!this.positionLocked) {
			if (this.horizontal) {
				child.width -= 2 * handleSizeTotal;
				child.x += handleSizeTotal;
			} else {
				child.height -= 2 * handleSizeTotal;
				child.y += handleSizeTotal;
			}
		}
		this.host.allocateChild(child);
	}

	// panel_window_size_allocate_set_xy
	sizeAllocateSetXy(windowWidth: number, windowHeight: number): { x: number; y: number } {
		const area = this.area;
		let x = 0, y = 0;

		// x-position
		switch (this.snapPosition) {
			case SnapPosition.None:
			case SnapPosition.N:
			case SnapPosition.S:
				// clamp base point on screen
				x = clamp(this.baseX - Math.trunc(windowWidth / 2), area.x, area.x + area.width - windowWidth);
				break;
			case SnapPosition.W:
			case SnapPosition.NW:
			case SnapPosition.WC:
			case SnapPosition.SW:
				// left
				x = area.x;
				break;
			case SnapPosition.E:
			case SnapPosition.NE:
			case SnapPosition.EC:
			case SnapPosition.SE:
				// right
				x = area.x + area.width - windowWidth;
				break;
			case SnapPosition.NC:
			case SnapPosition.SC:
				// center
				x = area.x + Math.trunc((area.width - windowWidth) / 2);
				break;
		}

		// y-position
		switch (this.snapPosition) {
			case SnapPosition.None:
			case SnapPosition.E:
			case SnapPosition.W:
				// clamp base point on screen
				y = clamp(this.baseY - Math.trunc(windowHeight / 2), area.y, area.y + area.height - windowHeight);
				break;
			case SnapPosition.NE:
			case SnapPosition.NW:
			case SnapPosition.NC:
			case SnapPosition.N:
				// top
				y = area.y;
				break;
			case SnapPosition.SE:
			case SnapPosition.SW:
			case SnapPosition.SC:
			case SnapPosition.S:
				// bottom
				y = area.y + area.height - windowHeight;
				break;
			case SnapPosition.EC:
			case SnapPosition.WC:
				// center
				y = area.y + Math.trunc((area.height - windowHeight) / 2);
				break;
		}
		return { x, y };
	}

	// panel_window_move: gtk_window_move () without layer shell
	private move(x: number, y: number): void {
		this.host.move(x, y);
	}

	// panel_window_get_position: gtk_window_get_position () without layer shell
	private getPosition(): { x: number; y: number } {
		return this.host.getPosition();
	}

	// panel_window_screen_changed: Broadway has one GdkScreen, so this runs
	// once from init and connects to the default XfwScreen
	screenChanged(): void {
		this.baseScreenChanged();
		if (this.screenSet) return;
		this.screenSet = true;
		this.updateXfwScreen(true);
	}

	// panel_window_style_updated
	styleUpdated(): void {
		this.popupDelay = this.host.styleProperty('popup-delay') ?? defaultPopupDelay;
		this.popdownDelay = this.host.styleProperty('popdown-delay') ?? defaultPopdownDelay;
		this.autohideSize = this.host.styleProperty('autohide-size') ?? defaultAutohideSize;

		// GTK doesn't clamp style properties by itself, unlike GObject
		this.autohideSize = Math.max(this.autohideSize, minAutohideSize);

		// make sure the background and borders are redrawn on GTK theme changes
		if (this.getBackgroundStyle() === PanelBgStyle.None) this.resetBackgroundCss();
	}

	// set_all_provider_info
	private setAllProviderInfo(): void {
		for (const provider of this.host.providers()) this.setProviderInfo(provider, false);
	}

	// panel_window_realize: the opaque region and the X11 button filter
	// (panel_window_filter, whose body is ENABLE_X11 only) have no Broadway effect
	private realize(): void {
		this.realized = true;

		// set struts if we snap to an edge
		if (this.strutsEdge !== StrutsEdge.None) this.screenStrutsSet();

		// be sure to set all provider infos if the panel was hidden at startup
		this.host.idle(() => this.setAllProviderInfo());
	}

	// gtk_widget_show (): the first show realizes the window
	private show(): void {
		if (!this.realized) this.realize();
		this.host.show();
	}

	// panel_window_screen_struts_edge
	screenStrutsEdge(): StrutsEdge {
		// no struts when autohide is active or they are disabled by the user
		if (this.autohideBehavior !== AutohideBehavior.Never || !this.strutsEnabled) return StrutsEdge.None;

		// return the screen edge on which the window is visually snapped and where the struts are set
		switch (this.snapPosition) {
			case SnapPosition.None: return StrutsEdge.None;
			case SnapPosition.E:
			case SnapPosition.EC: return this.horizontal ? StrutsEdge.None : StrutsEdge.Right;
			case SnapPosition.NE: return this.horizontal ? StrutsEdge.Top : StrutsEdge.Right;
			case SnapPosition.SE: return this.horizontal ? StrutsEdge.Bottom : StrutsEdge.Right;
			case SnapPosition.W:
			case SnapPosition.WC: return this.horizontal ? StrutsEdge.None : StrutsEdge.Left;
			case SnapPosition.NW: return this.horizontal ? StrutsEdge.Top : StrutsEdge.Left;
			case SnapPosition.SW: return this.horizontal ? StrutsEdge.Bottom : StrutsEdge.Left;
			case SnapPosition.NC:
			case SnapPosition.N: return this.horizontal ? StrutsEdge.Top : StrutsEdge.None;
			case SnapPosition.SC:
			case SnapPosition.S: return this.horizontal ? StrutsEdge.Bottom : StrutsEdge.None;
		}
		return StrutsEdge.None;
	}

	// panel_window_screen_struts_set. On Broadway the C returns at
	// panel-window.c:2302 (not X11) and the gtk-shell shim derives the strut
	// from the window geometry (docs/GTK_WINDOW_MANAGER.md, "Panel struts").
	// The port computes the _NET_WM_STRUT_PARTIAL values and hands them to the
	// vibeOS work-area reservation instead of the X property.
	screenStrutsSet(): void {
		const struts = new Array<number>(nStruts).fill(0);
		const alloc = this.alloc;

		if (!this.realized) return;

		// struts are relative to the screen edge, not the monitor
		const scale = this.host.scaleFactor();
		if (this.strutsEdge === StrutsEdge.Top) {
			// the window is snapped on the top screen edge
			struts[Strut.Top] = (alloc.y + alloc.height) * scale;
			struts[Strut.TopStartX] = alloc.x * scale;
			struts[Strut.TopEndX] = (alloc.x + alloc.width - 1) * scale;
		} else if (this.strutsEdge === StrutsEdge.Bottom) {
			// the window is snapped on the bottom screen edge
			struts[Strut.Bottom] = (this.host.screenHeight() - alloc.y) * scale;
			struts[Strut.BottomStartX] = alloc.x * scale;
			struts[Strut.BottomEndX] = (alloc.x + alloc.width - 1) * scale;
		} else if (this.strutsEdge === StrutsEdge.Left) {
			// the window is snapped on the left screen edge
			struts[Strut.Left] = (alloc.x + alloc.width) * scale;
			struts[Strut.LeftStartY] = alloc.y * scale;
			struts[Strut.LeftEndY] = (alloc.y + alloc.height - 1) * scale;
		} else if (this.strutsEdge === StrutsEdge.Right) {
			// the window is snapped on the right screen edge
			struts[Strut.Right] = (this.host.screenWidth() - alloc.x) * scale;
			struts[Strut.RightStartY] = alloc.y * scale;
			struts[Strut.RightEndY] = (alloc.y + alloc.height - 1) * scale;
		}

		// store the new struts, leave when there is nothing to update; gulong
		// holds a negative value modulo 2^32 on wasm32
		let updateStruts = false;
		for (let i = 0; i < nStruts; i++) {
			struts[i] = struts[i] >>> 0;
			if (struts[i] === this.struts[i]) continue;
			updateStruts = true;
			this.struts[i] = struts[i];
		}
		if (!updateStruts) return;

		this.host.setStruts(struts);

		if (this.host.debug) {
			const names = ['left', 'right', 'top', 'bottom'], xy = ['y', 'y', 'x', 'x'];
			const n = struts[Strut.Left] !== 0 ? Strut.Left : struts[Strut.Right] !== 0 ? Strut.Right
				: struts[Strut.Top] !== 0 ? Strut.Top : struts[Strut.Bottom] !== 0 ? Strut.Bottom : -1;
			if (n === -1) this.host.debug('struts: unset');
			else this.host.debug('struts: ' + names[n] + '=' + struts[n] + ', start_' + xy[n] + '=' + struts[4 + n * 2] + ', end_' + xy[n] + '=' + struts[5 + n * 2]);
		}
	}

	// panel_window_screen_update_borders
	screenUpdateBorders(): void {
		this.setBorders(this.computeBorders());
	}

	computeBorders(): PanelBorders {
		const { Left, Right, Top, Bottom } = PanelBorders;
		let borders = PanelBorders.None;
		switch (this.snapPosition) {
			case SnapPosition.None: borders = Top | Bottom | Left | Right; break;
			case SnapPosition.E:
			case SnapPosition.EC: borders = Top | Bottom | Left; break;
			case SnapPosition.W:
			case SnapPosition.WC: borders = Top | Bottom | Right; break;
			case SnapPosition.N:
			case SnapPosition.NC: borders = Bottom | Left | Right; break;
			case SnapPosition.S:
			case SnapPosition.SC: borders = Top | Left | Right; break;
			case SnapPosition.NE: borders = Bottom | Left; break;
			case SnapPosition.SE: borders = Left | Top; break;
			case SnapPosition.NW: borders = Right | Bottom; break;
			case SnapPosition.SW: borders = Right | Top; break;
		}

		// don't show the side borders if the length is 100%
		if (this.length === 1.00) borders &= ~(this.horizontal ? Left | Right : Top | Bottom);
		return borders;
	}

	// panel_window_snap_edge_gravity
	static snapEdgeGravity(value: number, start: number, end: number): EdgeGravity {
		// snap at the start
		if (value >= start && value <= start + snapDistance) return EdgeGravity.Start;
		// snap at the end
		if (value <= end && value >= end - snapDistance) return EdgeGravity.End;
		// snap at the center
		const center = start + Math.trunc((end - start) / 2);
		if (value >= center - 10 && value <= center + snapDistance) return EdgeGravity.Center;
		return EdgeGravity.None;
	}

	// panel_window_snap_position
	snapPositionCompute(): SnapPosition {
		const alloc = { ...this.alloc };
		const { Left, Right, Top, Bottom } = PanelBorders;

		// make the same calculation whether the panel is snapped or not (avoids
		// flickering when the pointer moves slowly)
		const borders = this.getBorders();
		if (!(borders & Top) && borders & Bottom) alloc.height++;
		else if (borders & Top && !(borders & Bottom)) {
			alloc.y--;
			alloc.height++;
		}
		if (!(borders & Left) && borders & Right) alloc.width++;
		else if (borders & Left && !(borders & Right)) {
			alloc.x--;
			alloc.width++;
		}

		// get the snap offsets
		const horz = PanelWindow.snapEdgeGravity(alloc.x, this.area.x, this.area.x + this.area.width - alloc.width);
		const vert = PanelWindow.snapEdgeGravity(alloc.y, this.area.y, this.area.y + this.area.height - alloc.height);

		// detect the snap mode
		if (horz === EdgeGravity.Start) return SnapPosition.W + vert;
		if (horz === EdgeGravity.End) return SnapPosition.E + vert;
		if (horz === EdgeGravity.Center && vert === EdgeGravity.Start) return SnapPosition.NC;
		if (horz === EdgeGravity.Center && vert === EdgeGravity.End) return SnapPosition.SC;
		if (horz === EdgeGravity.None && vert === EdgeGravity.Start) return SnapPosition.N;
		if (horz === EdgeGravity.None && vert === EdgeGravity.End) return SnapPosition.S;
		return SnapPosition.None;
	}

	// panel_window_display_layout_debug
	displayLayoutDebug(): string {
		const monitors = this.host.monitors();
		let str = 'screen-0=[' + this.host.screenWidth() + ',' + this.host.screenHeight() + '] (';
		str += monitors.map((monitor, index) => (monitor.connector ?? 'monitor-' + index) + '=[' +
			monitor.x + ',' + monitor.y + ';' + monitor.width + ',' + monitor.height + ']').join(', ');
		str += ')';
		this.host.debug?.('display=broadway{comp=' + (this.host.screenIsComposited() ? 'true' : 'false') + '}, ' + str);
		return str;
	}

	// panel_window_screen_layout_changed
	screenLayoutChanged(): void {
		let a: Rectangle = { x: 0, y: 0, width: 0, height: 0 };

		// leave when the screen position is not set
		if (this.baseX === -1 && this.baseY === -1) return;

		// monitors == NULL should be a temporary state
		const monitors = this.host.monitors();
		if (monitors.length === 0) {
			this.host.debug?.('no monitor found, hiding window');
			this.host.hide();
			return;
		}

		// print the display layout when debugging is enabled
		if (this.host.debug) this.displayLayoutDebug();

		// update the struts edge of this window and check if we need to force
		// a struts update (ie. remove struts that are currently set)
		const strutsEdge = this.screenStrutsEdge();
		const forceStrutsUpdate = this.strutsEdge !== strutsEdge && strutsEdge === StrutsEdge.None;
		this.strutsEdge = strutsEdge;

		const automatic = this.outputName === null || this.outputName === 'Automatic';
		if (automatic && (this.spanMonitors || monitors.length === 1)) {
			// get the screen geometry; we also use this if there is only one
			// monitor and no output is chosen, as a fast path
			const first = monitors[0];
			a = { x: first.x, y: first.y, width: first.width + first.x, height: first.height + first.y };
			for (const b of monitors.slice(1)) {
				a.x = Math.min(a.x, b.x);
				a.y = Math.min(a.y, b.y);
				a.width = Math.max(a.width, b.x + b.width);
				a.height = Math.max(a.height, b.y + b.height);
			}
			a.width -= a.x;
			a.height -= a.y;
		} else if (automatic) {
			// get the monitor geometry based on the panel position
			const monitor = this.host.monitorAtPoint(this.baseX, this.baseY);
			if (monitor) a = { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height };
		} else if (this.outputName === 'Primary') {
			// get the primary monitor
			const monitor = monitors.find(m => m.primary) ?? monitors[0];
			a = { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height };
		} else {
			// check if we've stored the monitor number in the config or should
			// look up the number from the randr output name
			const outputName = this.outputName ?? '';
			const numbered = outputName.startsWith('monitor-') ? /^monitor-\s*([+-]?\d+)/.exec(outputName) : null;
			if (numbered) {
				// check if extracted monitor number is out of range
				const n = Number(numbered[1]);
				const monitor = n >= 0 ? monitors[n] : undefined;
				if (monitor !== undefined) {
					const name = monitor.connector;
					let matches = name === null || name === '';
					if (!matches) {
						const dash = outputName.indexOf('-', 8);
						if (dash !== -1 && outputName.slice(dash + 1) === name) matches = true;
					}
					if (matches) a = { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height };
				}
			} else {
				// detect the monitor number by output name
				for (const monitor of monitors) {
					if (outputName === monitor.connector) {
						a = { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height };
						if (!(a.width > 0 && a.height > 0)) return;
						break;
					}
				}
			}
		}

		// monitor was not found
		if (a.height === 0 || a.width === 0) {
			this.host.debug?.('monitor ' + this.outputName + ' not found, hiding window');
			this.host.hide();
			return;
		}

		// set the new working area of the panel
		this.area = a;
		this.host.debug?.('working-area: x=' + a.x + ', y=' + a.y + ', w=' + a.width + ', h=' + a.height);

		// update max length in pixels with notification
		this.setProperty('length-max', this.horizontal ? a.width : a.height);

		this.screenUpdateBorders();
		this.host.queueResize();

		// update the struts if needed (ie. we need to reset the struts)
		if (forceStrutsUpdate) this.screenStrutsSet();

		// the panel window may be hidden if the output to which it is assigned
		// is disconnected, and must be shown when that output is reconnected
		if (!this.host.isVisible()) this.show();
	}

	// panel_window_update_active_window: the geometry-changed and
	// state-changed handlers are activeWindowGeometryChanged () and
	// activeWindowStateChanged (), which xfwWindowChanged () dispatches
	private updateActiveWindow(activeWindow: XfwWindow | null): void {
		// remember the new window
		this.xfwActiveWindow = activeWindow;

		// simulate a geometry change for immediate hiding when the new active
		// window already overlaps the panel (the layer-shell branch is not built)
		if (activeWindow !== null) this.activeWindowGeometryChanged(activeWindow);
	}

	// panel_window_active_window_changed
	activeWindowChanged(): void {
		// obtain new active window from the screen
		const activeWindow = this.host.activeWindow();

		// update the active window to be used for the autohide feature
		this.updateActiveWindow(activeWindow);
	}

	// the XfwWindow signals of the active window: geometry-changed and
	// state-changed (changed and new state bits)
	xfwWindowChanged(window: XfwWindow, previous: { geometry: Rectangle; state: number }): void {
		if (window !== this.xfwActiveWindow) return;
		const g = previous.geometry, n = window.geometry;
		if (g.x !== n.x || g.y !== n.y || g.width !== n.width || g.height !== n.height)
			this.activeWindowGeometryChanged(window);
		const changed = (previous.state ^ window.state) >>> 0;
		if (changed !== 0) this.activeWindowStateChanged(window, changed, window.state);
	}

	// panel_window_pointer_is_outside: the device is never NULL, and the
	// layer-shell recheck over external plugins is not built
	pointerIsOutside(): boolean {
		return this.host.pointerIsOutside();
	}

	// panel_window_active_window_geometry_changed
	activeWindowGeometryChanged(activeWindow: XfwWindow | null): void {
		// ignore if for some reason the active window does not match the one we know
		if (this.xfwActiveWindow !== activeWindow) return;

		// only react to active window geometry changes if we are doing intelligent autohiding
		if (this.autohideBehavior !== AutohideBehavior.Intelligently || this.autohideBlock !== 0) return;

		// the layer-shell intellihide branch is not built; WINDOWING_IS_WAYLAND () is FALSE
		if (activeWindow === null) return;

		if (!activeWindow.desktop) {
			// obtain position and dimensions from the active window; the
			// _GTK_FRAME_EXTENTS and _NET_FRAME_EXTENTS corrections are ENABLE_X11 only
			const windowArea = { ...activeWindow.geometry };

			// apply scale factor, gint division
			const scale = this.host.scaleFactor();
			windowArea.x = Math.trunc(windowArea.x / scale);
			windowArea.y = Math.trunc(windowArea.y / scale);
			windowArea.width = Math.trunc(windowArea.width / scale);
			windowArea.height = Math.trunc(windowArea.height / scale);

			// obtain position and dimension from the panel
			const { x, y } = this.sizeAllocateSetXy(this.alloc.width, this.alloc.height);
			const { width, height } = this.host.getSize();
			const panelArea = { x, y, width, height };

			// show/hide the panel, depending on whether the active window overlaps with its coordinates
			if (this.autohideState !== AutohideState.Hidden) {
				if (rectanglesIntersect(panelArea, windowArea) && this.pointerIsOutside())
					this.autohideQueue(AutohideState.Popdown);
			} else if (!rectanglesIntersect(panelArea, windowArea)) this.autohideQueue(AutohideState.Visible);
		} else if (this.autohideState !== AutohideState.Visible) {
			// make the panel visible if it isn't at the moment and the active window is the desktop
			this.autohideQueue(AutohideState.Visible);
		}
	}

	// panel_window_xfw_window_on_panel_monitor: span-monitors stays FALSE off
	// X11 and the layer-shell monitor test is not built, so this is FALSE on
	// Broadway; the span branch is translated for completeness
	xfwWindowOnPanelMonitor(xfwWindow: XfwWindow): boolean {
		const monitors = xfwWindow.monitors;
		if (this.spanMonitors) {
			let monitor: XfwMonitor | undefined;
			const alloc = this.alloc;
			if (this.horizontal) {
				const fixed = this.getPosition().y + Math.trunc(alloc.height / 2);
				const step = Math.trunc(alloc.width / 10);
				for (let x = 0; x <= alloc.width; x += Math.max(step, 1)) {
					const pMonitor = this.host.monitorAtPoint(x, fixed);
					if (pMonitor !== monitor) {
						monitor = pMonitor;
						if (monitor?.connector != null && monitors.includes(monitor.connector)) return true;
					}
				}
			} else {
				const fixed = this.getPosition().x + Math.trunc(alloc.width / 2);
				const step = Math.trunc(alloc.height / 10);
				for (let y = 0; y <= alloc.height; y += Math.max(step, 1)) {
					const pMonitor = this.host.monitorAtPoint(fixed, y);
					if (pMonitor !== monitor) {
						monitor = pMonitor;
						if (monitor?.connector != null && monitors.includes(monitor.connector)) return true;
					}
				}
			}
		}
		return false;
	}

	// panel_window_active_window_state_changed: off X11 the maximized test runs
	activeWindowStateChanged(activeWindow: XfwWindow, changed: number, state: number): void {
		const maximized = (xfwWindowStateMaximized & state) !== 0;
		if (maximized !== this.wlActiveIsMaximized && this.xfwWindowOnPanelMonitor(activeWindow)) {
			this.wlActiveIsMaximized = maximized;
			this.activeWindowGeometryChanged(activeWindow);
		}
		void changed;
	}

	// panel_window_autohide_timeout
	private autohideTimeout(): boolean {
		if (this.autohideBehavior === AutohideBehavior.Never) return false;
		if (!(this.autohideBlock === 0 || this.autohideState === AutohideState.Popup)) return false;

		// update the status
		if (this.autohideState === AutohideState.Popdown || this.autohideState === AutohideState.PopdownSlow) {
			this.autohideState = AutohideState.Hidden;
			this.pluginsUpdate(PluginProp.HiddenEvent);
		} else if (this.autohideState === AutohideState.Popup) {
			this.autohideState = AutohideState.Visible;
			this.pluginsUpdate(PluginProp.HiddenEvent);
		}

		// move the windows around
		this.host.queueResize();

		// check whether the panel should be animated on autohide
		if (!this.floating || this.popdownSpeed > 0)
			this.autohideEaseOutId = new TimeoutSource(this.host, 25, () => this.autohideEaseOut(), () => this.autohideEaseOutTimeoutDestroy());
		return false;
	}

	// panel_window_autohide_timeout_destroy
	private autohideTimeoutDestroy(): void {
		this.autohideTimeoutId = undefined;
		this.popdownProgress = -gMaxint;
	}

	// panel_window_autohide_ease_out
	private autohideEaseOut(): boolean {
		let ret = true;
		if (this.autohideEaseOutId === undefined) return false;

		let { x, y } = this.getPosition();
		const w = this.host.screenWidth();
		const h = this.host.screenHeight();

		if (this.popdownProgress === -gMaxint)
			this.popdownProgress = this.horizontal ? this.alloc.height : this.alloc.width;

		// guint / guint popdown_speed: wasm32 traps on a zero divisor
		// (i32.div_u), which a non-floating panel with popdown-speed 0 reaches;
		// the port stops the animation there
		if (this.popdownSpeed === 0) return false;

		const snap = this.snapPosition;
		if (this.horizontal) {
			const progress = Math.floor(cubicEaseOut(this.alloc.height - this.popdownProgress) / this.popdownSpeed) | 0;
			if (snap === SnapPosition.N || snap === SnapPosition.NC || snap === SnapPosition.NW || snap === SnapPosition.NE) {
				y -= progress;
				if (y < 0 - this.alloc.height) ret = false;
			} else if (snap === SnapPosition.S || snap === SnapPosition.SC || snap === SnapPosition.SW || snap === SnapPosition.SE) {
				y += progress;
				if (y > h + this.alloc.height) ret = false;
			}
		} else {
			const progress = Math.floor(cubicEaseOut(this.alloc.width - this.popdownProgress) / this.popdownSpeed) | 0;
			if (snap === SnapPosition.W || snap === SnapPosition.WC || snap === SnapPosition.NW || snap === SnapPosition.SW) {
				x -= progress;
				if (x < 0 - this.alloc.width) ret = false;
			} else if (snap === SnapPosition.E || snap === SnapPosition.EC || snap === SnapPosition.NE || snap === SnapPosition.SE) {
				x += progress;
				if (x > w + this.alloc.width) ret = false;
			}
		}

		this.popdownProgress--;
		this.move(x, y);
		return ret;
	}

	// panel_window_autohide_ease_out_timeout_destroy
	private autohideEaseOutTimeoutDestroy(): void {
		this.autohideEaseOutId = undefined;
		this.popdownProgress = -gMaxint;
	}

	// panel_window_autohide_queue
	autohideQueue(newState: AutohideState): void {
		// stop pending timeout
		this.autohideTimeoutId?.remove();
		this.autohideEaseOutId?.remove();

		// set new autohide state (the layer-shell POPUP substitution is not built)
		this.autohideState = newState;

		// already hidden
		if (this.autohideState === AutohideState.Hidden) return;

		// force a layout update to disable struts
		if (this.strutsEdge !== StrutsEdge.None || this.snapPosition !== SnapPosition.None)
			this.screenLayoutChanged();

		if (this.autohideState === AutohideState.Visible) {
			// queue a resize to make sure the panel is visible
			this.host.queueResize();
			this.pluginsUpdate(PluginProp.HiddenEvent);
		} else {
			// timeout delay
			let delay: number;
			if (this.autohideState === AutohideState.Popdown) delay = this.popdownDelay;
			else if (this.autohideState === AutohideState.PopdownSlow) delay = this.popdownDelay * 4;
			else delay = this.popupDelay;

			// start a new timeout to hide the panel
			this.autohideTimeoutId = new TimeoutSource(this.host, delay, () => this.autohideTimeout(), () => this.autohideTimeoutDestroy());
		}
	}

	// panel_window_opacity_enter_timeout
	private opacityEnterTimeout(): void {
		this.opacityEnter(false);
		this.opacityTimeoutId = undefined;
	}

	// panel_window_opacity_enter_queue
	private opacityEnterQueue(enter: boolean): void {
		if (this.opacityTimeoutId !== undefined) this.host.cancel(this.opacityTimeoutId);
		this.opacityTimeoutId = undefined;

		// avoid flickering by using the same timeout as for autohide when leaving
		if (enter) this.opacityEnter(true);
		else this.opacityTimeoutId = this.host.schedule(() => this.opacityEnterTimeout(), defaultPopdownDelay);
	}

	// panel_window_autohide_drag_motion: queue a popup if state is hidden
	autohideDragMotion(): boolean {
		if (this.autohideState === AutohideState.Hidden) this.autohideQueue(AutohideState.Popup);
		return true;
	}

	// panel_window_autohide_drag_leave: we left the autohide window before the
	// panel was shown, stop the queue
	autohideDragLeave(): void {
		this.autohideQueue(AutohideState.Hidden);
	}

	// panel_window_autohide_event: enter-notify-event and leave-notify-event of the autohide window
	autohideEvent(enter: boolean): boolean {
		if (enter) this.autohideQueue(AutohideState.Popup);
		else this.autohideDragLeave();
		return false;
	}

	// panel_window_set_autohide_behavior
	private setAutohideBehavior(behavior: AutohideBehavior): void {
		// do nothing if the behavior hasn't changed at all
		if (this.autohideBehavior === behavior) return;

		const shouldRemap = this.keepBelow
			&& (this.autohideBehavior === AutohideBehavior.Never || behavior === AutohideBehavior.Never);

		// remember the new behavior
		this.autohideBehavior = behavior;

		// create an autohide window only if we are autohiding at all
		if (this.autohideBehavior !== AutohideBehavior.Never) {
			// creating it only when it doesn't exist yet allows us to transition between
			// "always autohide" and "intelligently autohide" without recreating the window.
			// G_BINDING_DEFAULT copies values on later changes only, not at creation.
			if (this.autohideWindow === null) {
				const host = this.host.createAutohideWindow('panel-' + this.id + '-hidden');
				this.autohideWindow = { host, model: new PanelBaseWindow(host) };
				// the enter, leave, drag-motion and drag-leave signals are the view's
				// listeners on the hidden window calling autohideEvent () and autohideDrag* ()
			}

			if (this.autohideBehavior === AutohideBehavior.Always) {
				// start autohide by hiding the panel straight away
				if (this.autohideState !== AutohideState.Hidden)
					this.autohideQueue(this.autohideBlock === 0 ? AutohideState.PopdownSlow : AutohideState.Visible);
			} else if (this.autohideBehavior === AutohideBehavior.Intelligently) {
				// start intelligent autohide by making the panel visible initially
				this.autohideQueue(AutohideState.Visible);
			}
		} else if (this.autohideWindow !== null) {
			// stop autohide
			this.autohideQueue(AutohideState.Visible);

			// destroy the autohide window
			this.autohideWindow.model.disposeBase();
			this.autohideWindow.host.destroy();
			this.autohideWindow = null;
		}

		// change stacking order if autohide changed
		if (shouldRemap) this.keepBelowApply();
	}

	// panel_window_update_xfw_screen: connect is true for the default
	// XfwScreen, false for NULL; the monitors-changed and
	// active-window-changed handlers are screenLayoutChanged () and
	// activeWindowChanged (), which the view calls while connected
	private xfwScreenConnected = false;
	private updateXfwScreen(connect: boolean): void {
		// disconnect from previous screen
		if (this.xfwScreenConnected) {
			this.updateActiveWindow(null);
			this.xfwScreenConnected = false;
		}

		// connect to the new screen
		if (connect) {
			this.screenLayoutChanged();
			this.activeWindowChanged();
			this.xfwScreenConnected = true;
		}
	}

	// whether monitors-changed and active-window-changed reach this window
	get screenConnected(): boolean {
		return this.xfwScreenConnected;
	}

	// panel_window_menu_toggle_locked
	private menuToggleLocked(active: boolean): void {
		this.setProperty('position-locked', active);
	}

	// panel_window_menu_help: panel_utils_show_help (NULL, NULL, NULL)
	private menuHelp(): void {
		this.host.menuAction('help');
	}

	// panel_window_menu_deactivate: thaw autohide block
	private menuDeactivate(): void {
		this.thawAutohide();
	}

	// panel_window_menu_popup
	menuPopup(event: PanelButtonEvent, showTicTacToe: boolean): void {
		// freeze autohide
		this.freezeAutohide();

		const entries: PanelMenuEntry[] = [];
		entries.push({ kind: 'title', label: 'Panel' });
		entries.push({ kind: 'separator' });

		if (!this.getLocked()) {
			// add new items
			entries.push({ kind: 'item', label: 'Add _New Items...', icon: 'list-add', action: 'add-items' });
			// customize panel
			entries.push({ kind: 'item', label: 'Panel Pr_eferences...', icon: 'preferences-system', action: 'preferences' });
			entries.push({ kind: 'separator' });
			entries.push({ kind: 'check', label: '_Lock Panel', active: this.positionLocked, action: 'lock' });
			entries.push({ kind: 'separator' });
		}

		// logout item
		entries.push({ kind: 'item', label: 'Log _Out', icon: 'system-log-out', action: 'logout' });
		entries.push({ kind: 'separator' });

		// help item
		entries.push({ kind: 'item', label: '_Help', icon: 'help-browser', action: 'help' });

		// about item
		entries.push({ kind: 'item', label: '_About', icon: 'help-about', action: 'about' });

		// tic tac toe item
		if (showTicTacToe) entries.push({ kind: 'item', label: 'Tic Tac Toe', action: 'tic-tac-toe' });

		// gtk_menu_popup_at_pointer (); the layer-shell popup at rect is not built
		this.host.popupMenu(entries, event, (action, active) => {
			if (action === 'lock') this.menuToggleLocked(active === true);
			else if (action === 'help') this.menuHelp();
			else this.host.menuAction(action);
		}, () => this.menuDeactivate());
	}

	// panel_window_plugins_update
	private pluginsUpdate(prop: PluginProp): void {
		let func: (provider: PanelPluginProvider) => void;
		switch (prop) {
			case PluginProp.HiddenEvent: func = provider => this.pluginEmitHiddenEvent(provider); break;
			case PluginProp.Mode: func = provider => this.pluginSetMode(provider); break;
			case PluginProp.ScreenPosition: func = provider => this.pluginSetScreenPosition(provider); break;
			case PluginProp.Nrows: func = provider => this.pluginSetNrows(provider); break;
			case PluginProp.Size: func = provider => this.pluginSetSize(provider); break;
			case PluginProp.IconSize: func = provider => this.pluginSetIconSize(provider); break;
			case PluginProp.DarkMode: func = provider => this.pluginSetDarkMode(provider); break;
		}
		for (const provider of this.host.providers()) func(provider);
	}

	// panel_window_plugin_emit_hidden_event
	private pluginEmitHiddenEvent(provider: PanelPluginProvider): void {
		const hidden = this.autohideState === AutohideState.Hidden;
		if (typeof provider?.emitHiddenEvent === 'function') provider.emitHiddenEvent(hidden);
		else if (typeof provider?.hiddenEvent === 'function') provider.hiddenEvent(hidden);
	}

	// panel_window_plugin_set_mode
	private pluginSetMode(provider: PanelPluginProvider): void {
		provider.setMode(this.mode);
	}

	// panel_window_plugin_set_size
	private pluginSetSize(provider: PanelPluginProvider): void {
		provider.setSize(this.size);
	}

	// panel_window_plugin_set_icon_size
	private pluginSetIconSize(provider: PanelPluginProvider): void {
		provider.setIconSize(this.iconSize);
	}

	// panel_window_plugin_set_dark_mode
	private pluginSetDarkMode(provider: PanelPluginProvider): void {
		provider.setDarkMode(this.darkMode);
	}

	// panel_window_plugin_set_nrows
	private pluginSetNrows(provider: PanelPluginProvider): void {
		provider.setNrows(this.nrows);
	}

	// panel_window_plugin_set_screen_position
	screenPosition(): XfceScreenPosition {
		const h = this.horizontal;
		switch (this.snapPosition) {
			case SnapPosition.None: return h ? XfceScreenPosition.FloatingH : XfceScreenPosition.FloatingV;
			case SnapPosition.NW: return h ? XfceScreenPosition.NwH : XfceScreenPosition.NwV;
			case SnapPosition.NE: return h ? XfceScreenPosition.NeH : XfceScreenPosition.NeV;
			case SnapPosition.SW: return h ? XfceScreenPosition.SwH : XfceScreenPosition.SwV;
			case SnapPosition.SE: return h ? XfceScreenPosition.SeH : XfceScreenPosition.SeV;
			case SnapPosition.W:
			case SnapPosition.WC: return h ? XfceScreenPosition.FloatingH : XfceScreenPosition.W;
			case SnapPosition.E:
			case SnapPosition.EC: return h ? XfceScreenPosition.FloatingH : XfceScreenPosition.E;
			case SnapPosition.S:
			case SnapPosition.SC: return h ? XfceScreenPosition.S : XfceScreenPosition.FloatingV;
			case SnapPosition.N:
			case SnapPosition.NC: return h ? XfceScreenPosition.N : XfceScreenPosition.FloatingV;
		}
		return XfceScreenPosition.None;
	}

	private pluginSetScreenPosition(provider: PanelPluginProvider): void {
		provider.setScreenPosition(this.screenPosition());
	}

	// panel_window_get_id
	getId(): number {
		return this.id > -1 ? this.id : -1;
	}

	// panel_window_has_position
	hasPosition(): boolean {
		return this.baseX !== -1 && this.baseY !== -1;
	}

	// panel_window_set_provider_info
	setProviderInfo(provider: PanelPluginProvider, movingToOtherPanel: boolean): void {
		provider.setLocked(this.getLocked());

		const external = provider.external;
		if (external !== undefined) {
			const style = this.getBackgroundStyle();
			if (style === PanelBgStyle.Color) external.setBackgroundColor(this.getBackgroundRgba() ?? null);
			else if (style === PanelBgStyle.Image) external.setBackgroundImage(this.getBackgroundImage() ?? null);
			// unset the background (PROVIDER_PROP_TYPE_ACTION_BACKGROUND_UNSET)
			else if (movingToOtherPanel) external.setBackgroundColor(null);

			if (this.getIsComposited()) external.setOpacity(this.host.getOpacity());
		}

		this.pluginSetMode(provider);
		this.pluginSetScreenPosition(provider);
		this.pluginSetSize(provider);
		this.pluginSetIconSize(provider);
		this.pluginSetDarkMode(provider);
		this.pluginSetNrows(provider);
	}

	// panel_window_freeze_autohide
	freezeAutohide(): void {
		if (this.autohideBlock < 0) return;

		// increase autohide block counter
		this.autohideBlock++;
		if (this.autohideBlock > 1) return;

		this.opacityEnterQueue(true);
		if (this.autohideBehavior !== AutohideBehavior.Never) this.autohideQueue(AutohideState.Visible);
	}

	// panel_window_thaw_autohide
	thawAutohide(): void {
		if (this.autohideBlock <= 0) return;

		// decrease autohide block counter
		this.autohideBlock--;
		if (this.autohideBlock > 0) return;

		const outside = this.pointerIsOutside();
		if (outside) this.opacityEnterQueue(false);

		if (this.autohideBehavior !== AutohideBehavior.Never) {
			// simulate a geometry change to check for overlapping windows with intelligent hiding
			if (this.autohideBehavior === AutohideBehavior.Intelligently)
				this.activeWindowGeometryChanged(this.xfwActiveWindow);
			// otherwise hide the panel if the pointer is outside
			else if (outside) this.autohideQueue(AutohideState.Popdown);
		}
	}

	// panel_window_set_locked
	setLocked(locked: boolean): void {
		this.locked = locked;
	}

	// panel_window_get_locked
	getLocked(): boolean {
		return this.locked;
	}

	// panel_window_focus: gtk_window_present () off X11 (panel_window_focus_x11 is ENABLE_X11 only)
	focus(): void {
		this.host.present();
	}
}

// the xfconf calls panel_window_migrate_old_properties makes
export interface MigrationChannel {
	hasProperty(path: string): Promise<boolean>;
	getProperty(path: string): Promise<unknown>;
	setProperty(path: string, value: boolean | number, type: 'b' | 'u'): Promise<void>;
	resetProperty(path: string, recursive?: boolean): Promise<void>;
}

export interface PanelProperty {
	property: string;
	type: 'boolean' | 'uint' | 'double' | 'string' | 'rgba';
}

// panel_window_migrate_old_properties
export async function migrateOldProperties(xfconf: MigrationChannel, propertyBase: string,
	oldProperties: readonly PanelProperty[], newProperties: readonly PanelProperty[], warn: (message: string) => void = () => {}): Promise<void> {
	for (let i = 0; i < oldProperties.length && i < newProperties.length; i++) {
		// no old property: nothing to do
		const oldProperty = propertyBase + '/' + oldProperties[i].property;
		if (!await xfconf.hasProperty(oldProperty)) continue;

		// new property already set: simply remove old property
		const newProperty = propertyBase + '/' + newProperties[i].property;
		if (await xfconf.hasProperty(newProperty)) {
			await xfconf.resetProperty(oldProperty, false);
			continue;
		}

		// try to get old value depending on type
		if (oldProperties[i].type !== 'boolean') {
			warn('Unsupported property type \'' + oldProperties[i].type + '\' for property \'' + oldProperties[i].property + '\'');
			continue;
		}
		// xfconf_channel_get_bool (..., FALSE)
		const oldBool = (await xfconf.getProperty(oldProperty)) === true;

		// try to migrate from old property to new property
		let migrated = false;
		if (newProperties[i].type === 'boolean') {
			if (newProperties[i].property !== 'enable-struts') {
				warn('Unrecognized new property \'' + newProperties[i].property + '\'');
				continue;
			}
			migrated = await xfconf.setProperty(newProperty, !oldBool, 'b').then(() => true, () => false);
		} else if (newProperties[i].type === 'uint') {
			if (newProperties[i].property !== 'autohide-behavior') {
				warn('Unrecognized new property \'' + newProperties[i].property + '\'');
				continue;
			}
			migrated = await xfconf.setProperty(newProperty, oldBool ? AutohideBehavior.Always : AutohideBehavior.Never, 'u').then(() => true, () => false);
		} else warn('Unsupported property type \'' + newProperties[i].type + '\' for property \'' + newProperties[i].property + '\'');

		// remove old property
		if (migrated) await xfconf.resetProperty(oldProperty, false);
	}
}

// panel_application_xfconf_window_bindings: the per-panel properties in bind
// order ("border-width" has no PanelWindow property, so binding it does
// nothing), then the global /panels/dark-mode
export const panelWindowBoundProperties: readonly PanelWindowProperty[] = [
	'position-locked', 'autohide-behavior', 'popdown-speed', 'span-monitors', 'mode', 'size', 'nrows', 'length',
	'length-adjust', 'enter-opacity', 'leave-opacity', 'background-style', 'background-rgba', 'background-image',
	'icon-size', 'output-name', 'position', 'enable-struts', 'keep-below',
];

// xfconf_g_property_bind value conversion: GDK_TYPE_RGBA is bound as an
// array of four doubles, every other type maps directly
export function propertyFromXfconf(name: PanelWindowProperty, value: unknown): unknown {
	if (name === 'background-rgba') {
		if (!Array.isArray(value) || value.length !== 4 || !value.every(v => typeof v === 'number')) return undefined;
		return { red: value[0], green: value[1], blue: value[2], alpha: value[3] };
	}
	return value;
}

export function propertyToXfconf(name: PanelWindowProperty, value: PanelWindowValue): unknown {
	if (name === 'background-rgba' && value !== null && typeof value === 'object') return [value.red, value.green, value.blue, value.alpha];
	return value;
}

// apply xfconf values like the channel bindings do: on creation every bound
// property the channel has, later only the properties whose value changed
export function applyBoundProperties(window: PanelWindow, current: Record<string, unknown>, previous: Record<string, unknown> | undefined, darkMode: boolean, previousDarkMode: boolean | undefined): void {
	for (const name of panelWindowBoundProperties) {
		if (!(name in current)) continue;
		if (previous !== undefined && JSON.stringify(previous[name]) === JSON.stringify(current[name])) continue;
		const value = propertyFromXfconf(name, current[name]);
		if (value !== undefined) window.setProperty(name, value, 'binding');
	}
	if (previousDarkMode === undefined ? darkMode : darkMode !== previousDarkMode) window.setProperty('dark-mode', darkMode, 'binding');
}

// the arrays panel_application_xfconf_window_bindings passes
export const panelWindowOldProperties: readonly PanelProperty[] = [
	{ property: 'autohide', type: 'boolean' }, { property: 'disable-struts', type: 'boolean' },
];
export const panelWindowNewProperties: readonly PanelProperty[] = [
	{ property: 'autohide-behavior', type: 'uint' }, { property: 'enable-struts', type: 'boolean' },
];
