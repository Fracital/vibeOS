// xfdesktop src/xfdesktop-icon-view.c, 37729c47.
// Copyright (c) 2006-2009,2022-2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// The XfdesktopIconView widget, view side and DOM-free. Everything GDK,
// GTK or cairo would do for it goes through XfdesktopIconViewBackend: the
// DOM view (xfdesktop-icon-view.view.ts) supplies events, measurement,
// drawing and drags; tests supply a fake. draw() returns the cells and
// decorations to paint instead of painting with cairo.
// ENABLE_X11 is absent: no X11 includes or atoms are used.
import { GObject } from '../../vgtk/object.ts';
import { GdkModifierType, GTK_DEFAULT_ACCEL_MOD_MASK } from './common/gtk-accel.ts';
import {
	XfdesktopCellRendererIconLabel, GtkCellRendererState, PANGO_SCALE,
	type PangoMeasurer, type XfdesktopIconLabelRender, type GtkTextDirection,
} from './xfdesktop-cell-renderer-icon-label.ts';
import {
	XfdesktopIconViewModelColumn, GdkDragActionMask, TARGET_XFDESKTOP_ICON, XFDESKTOP_ICON_NAME,
	iconViewTargets, gtkDragDestFindTarget, gtkTargetListWithTable,
	type GtkSelectionMode, type GtkSortType, type GtkTargetEntry, type Rgba, type XfdesktopDragContextData,
} from './xfdesktop-icon-view-handle.ts';
import { compareIconLabels } from './icon-view.ts';
import type { Rectangle } from './icon-label-geometry.ts';
import {
	CairoRegion, GtkCellRendererPixbuf, columnTypeNames, gdkRectangleIntersect,
	type IconSurface, type ModelColumnType, type XfdesktopIconViewListModel,
} from './icon-view-support.ts';

// xfdesktop-common.h
export const MIN_ICON_SIZE = 16;
export const MAX_ICON_SIZE = 192;
export const DEFAULT_ICON_SIZE = 48;
export const MIN_ICON_FONT_SIZE = 2;
export const MAX_ICON_FONT_SIZE = 144;
export const DEFAULT_ICON_FONT_SIZE = 12;
export const MIN_TOOLTIP_ICON_SIZE = 0;
export const MAX_TOOLTIP_ICON_SIZE = 256;
export const DEFAULT_TOOLTIP_ICON_SIZE = 64;
export const MIN_GRAVITY = 0;
export const MAX_GRAVITY = 7;
export const DEFAULT_GRAVITY = 0;
export const DEFAULT_SINGLE_CLICK = false;
export const DEFAULT_SINGLE_CLICK_ULINE = false;
export const DEFAULT_ICON_FONT_SIZE_SET = false;
export const DEFAULT_ICON_CENTER_TEXT = true;
export const DEFAULT_SHOW_TOOLTIPS = true;
export const DESKTOP_ICONS_ICON_SIZE_PROP = '/desktop-icons/icon-size';
export const DESKTOP_ICONS_FONT_SIZE_PROP = '/desktop-icons/font-size';
export const DESKTOP_ICONS_CUSTOM_FONT_SIZE_PROP = '/desktop-icons/use-custom-font-size';
export const DESTKOP_ICONS_LABEL_TEXT_COLOR_PROP = '/desktop-icons/label-text-color';
export const DESTKOP_ICONS_CUSTOM_LABEL_TEXT_COLOR_PROP = '/desktop-icons/use-custom-label-text-color';
export const DESTKOP_ICONS_LABEL_BG_COLOR_PROP = '/desktop-icons/label-background-color';
export const DESTKOP_ICONS_CUSTOM_LABEL_BG_COLOR_PROP = '/desktop-icons/use-custom-label-background-color';
export const DESKTOP_ICONS_SHOW_TOOLTIP_PROP = '/desktop-icons/show-tooltips';
export const DESKTOP_ICONS_TOOLTIP_SIZE_PROP = '/desktop-icons/tooltip-size';
export const DESKTOP_ICONS_SINGLE_CLICK_PROP = '/desktop-icons/single-click';
export const DESKTOP_ICONS_SINGLE_CLICK_ULINE_PROP = '/desktop-icons/single-click-underline-hover';
export const DESKTOP_ICONS_GRAVITY_PROP = '/desktop-icons/gravity';

const MIN_MARGIN = 8;
const KEYBOARD_NAVIGATION_TIMEOUT = 1500;

// The CSS upstream loads; the DOM view rewrites the GTK selector.
export const LABEL_BG_COLOR_CSS_FMT = 'XfdesktopIconView.view.label {    background-color: rgba(%u, %u, %u, %s);}';

export const enum XfdesktopIconViewGravityFlags {
	Horizontal = 1 << 0,
	Right = 1 << 1,
	Bottom = 1 << 2,
}

// GdkModifierType button bits.
export const GDK_BUTTON1_MASK = 1 << 8;
export const GDK_BUTTON2_MASK = 1 << 9;
export const GDK_BUTTON3_MASK = 1 << 10;
const GDK_BUTTON_PRIMARY = 1;

// GtkMovementStep
export const enum GtkMovementStep {
	LogicalPositions,
	VisualPositions,
	Words,
	DisplayLines,
	DisplayLineEnds,
	Paragraphs,
	ParagraphEnds,
	Pages,
	BufferEnds,
	HorizontalPages,
}

type GtkDirectionType = 'up' | 'down' | 'left' | 'right';

/** setting_bindings, bound by the worker-side proxy (the view has no xfconf). */
export const settingBindings: ReadonlyArray<{ setting: string; type: 'int' | 'boolean' | 'rgba'; property: string }> = [
	{ setting: DESKTOP_ICONS_ICON_SIZE_PROP, type: 'int', property: 'icon-size' },
	{ setting: DESKTOP_ICONS_CUSTOM_FONT_SIZE_PROP, type: 'boolean', property: 'icon-font-size-set' },
	{ setting: DESKTOP_ICONS_FONT_SIZE_PROP, type: 'int', property: 'icon-font-size' },
	{ setting: DESKTOP_ICONS_SHOW_TOOLTIP_PROP, type: 'boolean', property: 'show-tooltips' },
	{ setting: DESKTOP_ICONS_SINGLE_CLICK_PROP, type: 'boolean', property: 'single-click' },
	{ setting: DESKTOP_ICONS_SINGLE_CLICK_ULINE_PROP, type: 'boolean', property: 'single-click-underline-hover' },
	{ setting: DESKTOP_ICONS_GRAVITY_PROP, type: 'int', property: 'gravity' },
	// class_init turns the two color settings into G_TYPE_PTR_ARRAY bindings.
	{ setting: DESTKOP_ICONS_LABEL_TEXT_COLOR_PROP, type: 'rgba', property: 'icon-label-fg-color' },
	{ setting: DESTKOP_ICONS_CUSTOM_LABEL_TEXT_COLOR_PROP, type: 'boolean', property: 'icon-label-fg-color-set' },
	{ setting: DESTKOP_ICONS_LABEL_BG_COLOR_PROP, type: 'rgba', property: 'icon-label-bg-color' },
	{ setting: DESTKOP_ICONS_CUSTOM_LABEL_BG_COLOR_PROP, type: 'boolean', property: 'icon-label-bg-color-set' },
];

/** GParamSpec ranges for the int and double properties (g_param_value_validate). */
export const propertyRanges: Readonly<Record<string, readonly [number, number]>> = {
	'icon-size': [MIN_ICON_SIZE, MAX_ICON_SIZE],
	'icon-font-size': [MIN_ICON_FONT_SIZE, MAX_ICON_FONT_SIZE],
	gravity: [MIN_GRAVITY, MAX_GRAVITY],
};

/** gtk_widget_class_install_style_property defaults and ranges. */
export interface XfdesktopIconViewStyle {
	cellSpacing: number;
	cellPadding: number;
	cellTextWidthProportion: number;
	ellipsizeIconLabels: boolean;
	labelRadius: number;
	tooltipSize: number;
}

export const defaultIconViewStyle: Readonly<XfdesktopIconViewStyle> = {
	cellSpacing: 2, cellPadding: 6, cellTextWidthProportion: 1.9, ellipsizeIconLabels: true, labelRadius: 4.0,
	tooltipSize: DEFAULT_TOOLTIP_ICON_SIZE,
};

const styleRanges: Record<keyof Omit<XfdesktopIconViewStyle, 'ellipsizeIconLabels'>, readonly [number, number]> = {
	cellSpacing: [0, 255], cellPadding: [0, 255], cellTextWidthProportion: [1.0, 10.0], labelRadius: [0.0, 50.0],
	tooltipSize: [0, MAX_TOOLTIP_ICON_SIZE],
};

// gtk_widget_style_get: a theme value outside the pspec range is clamped by
// g_param_value_validate; a missing one takes the pspec default.
export function resolveIconViewStyle(style: Partial<XfdesktopIconViewStyle>): XfdesktopIconViewStyle {
	const result = { ...defaultIconViewStyle };
	for (const key of Object.keys(styleRanges) as (keyof typeof styleRanges)[]) {
		const value = style[key];
		if (typeof value !== 'number' || !Number.isFinite(value)) continue;
		const [min, max] = styleRanges[key];
		const clamped = Math.max(min, Math.min(max, value));
		result[key] = key === 'cellSpacing' || key === 'cellPadding' || key === 'tooltipSize' ? Math.trunc(clamped) : clamped;
	}
	if (typeof style.ellipsizeIconLabels === 'boolean') result.ellipsizeIconLabels = style.ellipsizeIconLabels;
	return result;
}

export interface GdkEventButton {
	type: 'button-press' | '2button-press' | '3button-press' | 'button-release';
	button: number;
	x: number;
	y: number;
	state: number;
	time: number;
}

export interface GdkEventMotion {
	x: number;
	y: number;
	state: number;
	time: number;
}

export interface GdkEventKey {
	/** gdk_keyval_name of the keyval: 'Up', 'KP_Home', 'a', 'space'. */
	keyval: string;
	/** gdk_keyval_to_unicode(keyval), 0 when none. */
	unicode: number;
	state: number;
	time: number;
}

/** The tooltip query-tooltip fills: gtk_tooltip_set_custom with an image and label box. */
export interface IconViewTooltip {
	icon: string | null;
	iconSize: number;
	/** The label text, with the tab upstream appends. */
	text: string | null;
	tipArea: Rectangle | null;
}

/** XfdesktopDraggedIcon, view side. */
export interface XfdesktopDraggedIcon {
	iter: string;
	item: ViewItem;
	destRow: number;
	destCol: number;
}

/** XfdesktopDraggedIconList, view side. */
export interface XfdesktopDraggedIconListData {
	sourceIconView: XfdesktopIconView;
	draggedIcons: XfdesktopDraggedIcon[];
}

/** GtkSelectionData for the view's own drag handlers. */
export interface IconViewSelectionData {
	target: string;
	length: number;
	iconList?: XfdesktopDraggedIconListData;
	data?: string | null;
}

/** GdkDragContext, view side. The DOM view implements it over a browser drag. */
export interface IconViewDragContext {
	readonly data: XfdesktopDragContextData;
	/** g_object_set_data_full on the context. */
	readonly objects: Map<string, unknown>;
	// gdk_drag_status
	status(action: number, time: number): void;
	// gtk_drag_finish
	finish(success: boolean, del: boolean, time: number): void;
	// gtk_drag_get_data on the destination widget
	getData(widget: XfdesktopIconView, target: string, time: number): void;
	// gtk_drag_cancel
	cancel(): void;
	// gtk_drag_set_icon_surface
	setIconSurface(surface: IconSurface): void;
}

/** What GDK, GTK and the screen do for the widget. */
export interface XfdesktopIconViewBackend {
	readonly measurer: PangoMeasurer;
	getDirection(): GtkTextDirection;
	getScaleFactor(): number;
	/** gtk_widget_style_get on the class style properties. */
	styleGet(): Partial<XfdesktopIconViewStyle>;
	queueDrawArea(x: number, y: number, width: number, height: number): void;
	queueDrawRegion(region: CairoRegion): void;
	grabFocus(): void;
	hasFocus(): boolean;
	grabAdd(): void;
	grabRemove(): void;
	hasGrab(): boolean;
	/** gdk_window_set_cursor: GDK_HAND2 or the default. */
	setCursor(cursor: 'hand2' | null): void;
	/** gtk-menu-popup-delay */
	getMenuPopupDelay(): number;
	// gtk_drag_check_threshold
	dragCheckThreshold(startX: number, startY: number, x: number, y: number): boolean;
	/** gtk_drag_begin_with_coordinates; the backend runs the drag-begin class handler. */
	dragBegin(targets: readonly GtkTargetEntry[], actions: number, button: number, event: GdkEventMotion): void;
	/** gtk_drag_source_set / gtk_drag_dest_set / gtk_drag_dest_unset / gtk_drag_dest_set_target_list */
	dragSourceSet(actions: number): void;
	dragDestSet(actions: number, targets: readonly GtkTargetEntry[] | null): void;
	dragDestUnset(): void;
	/**
	 * gtk_icon_theme_lookup_by_gicon_for_scale(..., GTK_ICON_LOOKUP_FORCE_SIZE)
	 * and gtk_icon_info_load_symbolic_for_context: the loaded pixbuf's pixel
	 * size, or null when the image is missing or not loaded yet.
	 */
	loadIcon(url: string, size: number, scale: number, isFile: boolean): { width: number; height: number } | null;
	/** The button press propagating to the parents (XfceDesktop): true if one handled it. */
	propagateButtonPress(event: GdkEventButton): boolean;
	/** gtk_window_set_accept_focus and gtk_window_set_focus_on_map on the toplevel. */
	setToplevelFocus(acceptFocus: boolean, focusOnMap?: boolean): void;
	/** gtk_style_context_add_provider_for_screen / remove: null removes. */
	setLabelBgCss(css: string | null): void;
	/** g_warning */
	warning(message: string): void;
}

/** One painted cell from xfdesktop_icon_view_draw_item. */
export interface IconViewDrawnItem {
	key: string | null;
	selected: boolean;
	flags: number;
	icon: { surface: IconSurface; rect: Rectangle; clip: Rectangle } | null;
	/** Pre-allocated iconSize x iconSize slot box in widget coordinates so the view reserves space before the icon resolves. */
	iconSlot: Rectangle | null;
	label: XfdesktopIconLabelRender | null;
}

/** xfdesktop_icon_view_draw output, in paint order. */
export interface IconViewDrawList {
	items: IconViewDrawnItem[];
	rubberBand: Rectangle | null;
	highlight: Rectangle | null;
}

export interface ViewItem {
	/** GtkTreeRowReference: the model key. */
	ref: string | null;
	row: number;
	col: number;
	iconExtents: Rectangle;
	textExtents: Rectangle;
	iconSlotRegion: CairoRegion;
	pixbufSurface: IconSurface | null;
	hasIter: boolean;
	selected: boolean;
	sensitive: boolean;
	placed: boolean;
}

function emptyRect(): Rectangle {
	return { x: 0, y: 0, width: 0, height: 0 };
}

function gReturnIfFail(warning: (message: string) => void, condition: boolean, expression: string): boolean {
	if (!condition) warning('xfdesktop_icon_view: assertion \'' + expression + '\' failed');
	return condition;
}

// xfdesktop-icon-view.c view_item_new
function viewItemNew(model: XfdesktopIconViewListModel, iter: string, warning: (message: string) => void): ViewItem | null {
	const item: ViewItem = {
		ref: null, row: -1, col: -1, iconExtents: emptyRect(), textExtents: emptyRect(),
		iconSlotRegion: CairoRegion.create(), pixbufSurface: null,
		hasIter: model.itersPersist(), selected: false, sensitive: true, placed: false,
	};
	if (item.hasIter) {
		item.ref = iter;
	} else {
		const path = model.getPath(iter);
		if (path >= 0) item.ref = iter;
		if (item.ref === null) {
			warning('Invalid GtkTreeIter when creating ViewItem');
			return null;
		}
	}
	return item;
}

// xfdesktop-icon-view.c view_item_get_iter
function viewItemGetIter(item: ViewItem, model: XfdesktopIconViewListModel): string | null {
	if (item.hasIter) return item.ref;
	if (item.ref === null || model.getPath(item.ref) < 0) return null;
	return item.ref;
}

// xfdesktop-icon-view.c view_item_get_path
function viewItemGetPath(item: ViewItem, model: XfdesktopIconViewListModel): number | null {
	if (item.ref === null) return null;
	const path = model.getPath(item.ref);
	return path < 0 ? null : path;
}

// xfdesktop-icon-view.c view_item_free
function viewItemFree(item: ViewItem): void {
	item.pixbufSurface = null;
	item.ref = null;
	item.iconSlotRegion = CairoRegion.create();
}

interface SortItem {
	item: ViewItem;
	label: string | null;
}

// xfdesktop-icon-view.c sort_item_new
function sortItemNew(item: ViewItem): SortItem {
	return { item, label: null };
}

// xfdesktop-icon-view.c sort_item_compare
export function sortItemCompare(a: SortItem, b: SortItem, sortType: GtkSortType): number {
	const al = a.label !== null ? a.label : '';
	const bl = b.label !== null ? b.label : '';
	return sortType === 'ascending' ? compareIconLabels(al, bl) : compareIconLabels(bl, al);
}

// xfdesktop-icon-view.c sort_item_free: the label goes with the object.
function sortItemFree(sortItem: SortItem): void {
	sortItem.label = null;
}

// xfdesktop-icon-view.c int_compare
function intCompare(a: number, b: number): number {
	return a - b;
}

// g_list_insert_sorted_with_data: a new element goes before the first
// element it does not compare greater than.
function insertSorted<T>(list: T[], data: T, compare: (a: T, b: T) => number): void {
	let index = 0;
	while (index < list.length && compare(data, list[index]) > 0) index++;
	list.splice(index, 0, data);
}

interface GridParams {
	nrows: number;
	ncols: number;
	xspacing: number;
	yspacing: number;
	xmargin: number;
	ymargin: number;
}

interface MoveBinding {
	keyval: string;
	mods: number;
	step: GtkMovementStep;
	count: number;
}

// GtkBindingSet for the class, filled by class_init.
const bindingSet: MoveBinding[] = [];

// xfdesktop-icon-view.c xfdesktop_icon_view_add_move_binding
function xfdesktopIconViewAddMoveBinding(set: MoveBinding[], keyval: string, modmask: number, step: GtkMovementStep, count: number): void {
	set.push({ keyval, mods: modmask, step, count });
	set.push({ keyval, mods: GdkModifierType.Shift, step, count });
	if (modmask & GdkModifierType.Control) return;
	set.push({ keyval, mods: GdkModifierType.Control | GdkModifierType.Shift, step, count });
	set.push({ keyval, mods: GdkModifierType.Control, step, count });
}

// The binding part of xfdesktop_icon_view_class_init.
xfdesktopIconViewAddMoveBinding(bindingSet, 'Up', 0, GtkMovementStep.DisplayLines, -1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'KP_Up', 0, GtkMovementStep.DisplayLines, -1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'Down', 0, GtkMovementStep.DisplayLines, 1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'KP_Down', 0, GtkMovementStep.DisplayLines, 1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'p', GdkModifierType.Control, GtkMovementStep.DisplayLines, -1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'n', GdkModifierType.Control, GtkMovementStep.DisplayLines, 1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'Home', 0, GtkMovementStep.BufferEnds, -1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'KP_Home', 0, GtkMovementStep.BufferEnds, -1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'End', 0, GtkMovementStep.BufferEnds, 1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'KP_End', 0, GtkMovementStep.BufferEnds, 1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'Right', 0, GtkMovementStep.VisualPositions, 1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'Left', 0, GtkMovementStep.VisualPositions, -1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'KP_Right', 0, GtkMovementStep.VisualPositions, 1);
xfdesktopIconViewAddMoveBinding(bindingSet, 'KP_Left', 0, GtkMovementStep.VisualPositions, -1);

// g_unichar_isprint: everything except control, format, unassigned and surrogate.
function gUnicharIsprint(c: number): boolean {
	if (c < 0 || c > 0x10ffff) return false;
	return !/^[\p{Cc}\p{Cf}\p{Cn}\p{Cs}]$/u.test(String.fromCodePoint(c));
}

// g_unichar_tolower: one code point in, one out.
export function gUnicharTolower(c: number): number {
	const lower = String.fromCodePoint(c).toLowerCase();
	return [...lower].length === 1 ? lower.codePointAt(0)! : c;
}

// g_utf8_validate on a JS string: lone surrogates are not valid UTF-8.
function gUtf8Validate(text: string): boolean {
	return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text);
}

// round() on a color channel scaled to max.
function roundChannel(value: number, max: number): number {
	return Math.round(value * max);
}

// g_ascii_dtostr: the shortest round-trip form, '.' as the separator.
function gAsciiDtostr(value: number): string {
	return String(value);
}

export interface XfdesktopIconViewProperties {
	backend: XfdesktopIconViewBackend;
	/** Stable id, the worker-side handle's id. */
	id?: string;
	/** Initial properties, as g_object_new arguments, applied in order. */
	properties?: Record<string, unknown>;
}

export class XfdesktopIconView extends GObject {
	readonly id: string;
	readonly backend: XfdesktopIconViewBackend;

	model: XfdesktopIconViewListModel | null = null;
	pixbufColumn = -1;
	iconOpacityColumn = -1;
	textColumn = -1;
	searchColumn = -1;
	sortPriorityColumn = -1;
	tooltipIconColumn = -1;
	tooltipTextColumn = -1;
	rowColumn = -1;
	colColumn = -1;

	readonly iconRenderer: GtkCellRendererPixbuf;
	readonly textRenderer: XfdesktopCellRendererIconLabel;

	iconSize = DEFAULT_ICON_SIZE;
	fontSize = DEFAULT_ICON_FONT_SIZE;
	fontSizeSet = DEFAULT_ICON_FONT_SIZE_SET;
	centerText = false;
	labelFgColor: Rgba = [1, 1, 1, 1];
	labelFgColorSet = false;
	labelBgColor: Rgba = [0, 0, 0, 0.5];
	labelBgColorSet = false;
	labelBgColorProvider: string | null = null;

	items: ViewItem[] = [];
	selectedItems: ViewItem[] = [];

	xmargin = 0;
	ymargin = 0;
	xspacing = 0;
	yspacing = 0;
	nrows = 0;
	ncols = 0;
	gridLayout: Array<ViewItem | null> | null = null;

	selMode: GtkSelectionMode = 'none';
	maybeBeginDrag = false;
	definitelyDragging = false;
	allowRubberBanding = false;
	definitelyRubberBanding = false;
	controlClick = false;
	doubleClick = false;
	pressStartX = 0;
	pressStartY = 0;
	bandRect: Rectangle = emptyRect();

	dragTimerEvent: GdkEventButton | null = null;
	dragTimerId: ReturnType<typeof setTimeout> | 0 = 0;

	keyboardNavigationState: number[] | null = null;
	keyboardNavigationStateTimeout: ReturnType<typeof setTimeout> | 0 = 0;

	drawFocus = false;
	cursor: ViewItem | null = null;
	firstClickedItem: ViewItem | null = null;
	itemUnderPointer: ViewItem | null = null;

	sourceTargets: GtkTargetEntry[] = [];
	destTargets: GtkTargetEntry[] = [];
	dragSourceSet = false;
	foreignSourceActions = 0;
	foreignSourceMask = 0;
	dragDestSet = false;
	foreignDestActions = 0;

	dragDropped = false;
	dragDropRow = -1;
	dragDropCol = -1;
	highlightRow = -1;
	highlightCol = -1;

	slotPadding = 0;
	cellSpacing = 0;
	labelRadius = 0;
	cellTextWidthProportion = 0;
	ellipsizeIconLabels = false;

	showTooltips = DEFAULT_SHOW_TOOLTIPS;
	hasTooltip = false;
	tooltipIconSizeXfconf = 0;
	tooltipIconSizeStyle = 0;

	singleClick = false;
	singleClickUnderlineHover = false;
	gravity = DEFAULT_GRAVITY;

	allocation: Rectangle = { x: -1, y: -1, width: 1, height: 1 };
	realized = false;
	/** gtk_get_current_event_state for the event being handled. */
	currentEventState = 0;

	// xfdesktop-icon-view.c xfdesktop_icon_view_class_init
	// The signals are the GObject names emitted below, the bindings are
	// bindingSet, the style properties are defaultIconViewStyle, the
	// properties are the setProperty/getProperty switch.

	// xfdesktop-icon-view.c xfdesktop_icon_view_init
	// xfdesktop-icon-view.c xfdesktop_icon_view_constructed
	constructor(properties: XfdesktopIconViewProperties) {
		super();
		this.id = properties.id ?? 'icon-view';
		this.backend = properties.backend;
		this.pixbufColumn = -1;
		this.iconOpacityColumn = -1;
		this.textColumn = -1;
		this.searchColumn = -1;
		this.sortPriorityColumn = -1;
		this.tooltipIconColumn = -1;
		this.tooltipTextColumn = -1;
		this.rowColumn = -1;
		this.colColumn = -1;
		this.iconSize = DEFAULT_ICON_SIZE;
		this.fontSize = DEFAULT_ICON_FONT_SIZE;
		this.fontSizeSet = DEFAULT_ICON_FONT_SIZE_SET;
		this.labelFgColor = [1.0, 1.0, 1.0, 1.0];
		this.labelFgColorSet = false;
		this.labelBgColor = [0.0, 0.0, 0.0, 0.5];
		this.labelBgColorSet = false;
		this.gravity = DEFAULT_GRAVITY;
		this.showTooltips = DEFAULT_SHOW_TOOLTIPS;
		this.tooltipIconSizeXfconf = 0;
		this.tooltipIconSizeStyle = 0;
		this.allowRubberBanding = true;
		this.dragDropRow = -1;
		this.dragDropCol = -1;
		this.highlightRow = -1;
		this.highlightCol = -1;
		this.drawFocus = true;
		this.iconRenderer = new GtkCellRendererPixbuf();
		this.textRenderer = new XfdesktopCellRendererIconLabel();
		// PANGO_VERSION_CHECK(1, 44, 0) holds for the guest Pango.
		this.textRenderer.set({
			attributes: { insertHyphens: false },
			'underline-when-prelit': this.singleClick && this.singleClickUnderlineHover,
			'wrap-mode': 'word-char',
			xalign: 0.5,
			yalign: 0.0,
		});

		// G_PARAM_CONSTRUCT properties take their defaults (or the given
		// value) during construction, through set_property.
		const initial: Record<string, unknown> = {
			'icon-size': DEFAULT_ICON_SIZE, 'icon-font-size': DEFAULT_ICON_FONT_SIZE,
			'icon-font-size-set': DEFAULT_ICON_FONT_SIZE_SET, 'icon-center-text': DEFAULT_ICON_CENTER_TEXT,
			'show-tooltips': DEFAULT_SHOW_TOOLTIPS, 'single-click': DEFAULT_SINGLE_CLICK,
			'single-click-underline-hover': DEFAULT_SINGLE_CLICK_ULINE, gravity: DEFAULT_GRAVITY,
			...properties.properties,
		};
		for (const [name, value] of Object.entries(initial)) this.setProperty(name, value);

		// constructed
		this.sourceTargets = gtkTargetListWithTable(null, iconViewTargets);
		this.enableDragSource(GDK_BUTTON1_MASK, null, GdkDragActionMask.Move);
		this.destTargets = gtkTargetListWithTable(null, iconViewTargets);
		this.enableDragDest(null, GdkDragActionMask.Move);
		this.connect('move-cursor', (_sender, step: GtkMovementStep, count: number) => this.moveCursor(step, count));
		// g_object_bind_property(show-tooltips -> has-tooltip, SYNC_CREATE);
		// query-tooltip reaches showTooltip through queryTooltip().
		this.hasTooltip = this.showTooltips;
		// tooltip_icon_size_xfconf and the xfconf setting bindings live in
		// the worker-side proxy, which forwards their values here.
		// gtk_widget_set_has_window, set_can_focus, add_events and the
		// GTK_STYLE_CLASS_VIEW class are the DOM view's element setup.
	}

	private warning(message: string): void {
		this.backend.warning(message);
	}

	private check(condition: boolean, expression: string): boolean {
		return gReturnIfFail(message => this.warning(message), condition, expression);
	}

	// ICON_SIZE, TEXT_WIDTH, ICON_WIDTH, SLOT_PADDING, SLOT_SIZE, SPACING,
	// LABEL_RADIUS and TEXT_HEIGHT
	get textWidth(): number { return this.cellTextWidthProportion * this.iconSize; }
	get iconWidth(): number { return this.textWidth; }
	get slotSize(): number { return this.textWidth + this.slotPadding * 2; }
	get textHeight(): number { return this.slotSize - this.iconSize - this.cellSpacing - this.slotPadding * 2 - this.labelRadius; }

	// xfdesktop-icon-view.c xfdesktop_icon_view_dispose
	// xfdesktop-icon-view.c xfdesktop_icon_view_finalize
	override dispose(): void {
		if (this.dragTimerId !== 0) this.sourceRemoveDragTimer();
		if (this.keyboardNavigationStateTimeout !== 0) {
			clearTimeout(this.keyboardNavigationStateTimeout);
			this.keyboardNavigationStateTimeout = 0;
		}
		if (this.keyboardNavigationState !== null) this.keyboardNavigationState = null;
		// The channel's handlers are the proxy's; it disconnects them.
		this.setModel(null);
		// finalize
		if (this.labelBgColorProvider !== null) {
			this.backend.setLabelBgCss(null);
			this.labelBgColorProvider = null;
		}
		this.sourceTargets = [];
		this.destTargets = [];
		this.iconRenderer.dispose();
		this.textRenderer.dispose();
		super.dispose();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_property
	// Values outside a GParamSpec range are rejected, as
	// g_object_set_property does after g_param_value_validate.
	override setProperty(name: string, value: unknown): void {
		const range = propertyRanges[name];
		if (range && (typeof value !== 'number' || value < range[0] || value > range[1])) {
			this.warning('value "' + String(value) + '" of type \'' + typeof value + '\' is invalid or out of range for property \'' + name + '\'');
			return;
		}
		switch (name) {
			case 'model': this.setModel(value as XfdesktopIconViewListModel | null); break;
			case 'pixbuf-column': this.setPixbufColumn(Math.trunc(Number(value))); break;
			case 'icon-opacity-column': this.setIconOpacityColumn(Math.trunc(Number(value))); break;
			case 'text-column': this.setTextColumn(Math.trunc(Number(value))); break;
			case 'search-column': this.setSearchColumn(Math.trunc(Number(value))); break;
			case 'sort-priority-column': this.setSortPriorityColumn(Math.trunc(Number(value))); break;
			case 'tooltip-icon-column': this.setTooltipIconColumn(Math.trunc(Number(value))); break;
			case 'tooltip-text-column': this.setTooltipTextColumn(Math.trunc(Number(value))); break;
			case 'row-column': this.setRowColumn(Math.trunc(Number(value))); break;
			case 'col-column': this.setColColumn(Math.trunc(Number(value))); break;
			case 'icon-size': this.setIconSize(Math.trunc(Number(value))); break;
			case 'icon-font-size': this.setFontSize(Number(value)); break;
			case 'icon-font-size-set': this.setUseFontSize(value === true); break;
			case 'icon-center-text': this.setCenterText(value === true); break;
			case 'icon-label-fg-color': this.setIconLabelFgColor(value as Rgba); break;
			case 'icon-label-fg-color-set': this.setUseIconLabelFgColor(value === true); break;
			case 'icon-label-bg-color': this.setIconLabelBgColor(value as Rgba); break;
			case 'icon-label-bg-color-set': this.setUseIconLabelBgColor(value === true); break;
			case 'single-click': this.setSingleClick(value === true); break;
			case 'single-click-underline-hover': this.setSingleClickUnderlineHover(value === true); break;
			case 'gravity': this.setGravity(Math.trunc(Number(value))); break;
			case 'show-tooltips': this.setShowTooltips(value === true); break;
			default: this.warning('invalid property id for "' + name + '"'); break;
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_property
	override getProperty<T>(name: string): T {
		switch (name) {
			case 'model': return this.model as T;
			case 'pixbuf-column': return this.pixbufColumn as T;
			case 'icon-opacity-column': return this.iconOpacityColumn as T;
			case 'text-column': return this.textColumn as T;
			case 'search-column': return this.searchColumn as T;
			case 'sort-priority-column': return this.sortPriorityColumn as T;
			case 'tooltip-icon-column': return this.tooltipIconColumn as T;
			case 'tooltip-text-column': return this.tooltipTextColumn as T;
			case 'row-column': return this.rowColumn as T;
			case 'col-column': return this.colColumn as T;
			case 'icon-size': return this.iconSize as T;
			case 'icon-width': return Math.trunc(this.iconWidth) as T;
			case 'icon-height': return this.iconSize as T;
			case 'icon-font-size': return this.fontSize as T;
			case 'icon-font-size-set': return this.fontSizeSet as T;
			case 'icon-center-text': return this.centerText as T;
			case 'icon-label-fg-color': return [...this.labelFgColor] as unknown as T;
			case 'icon-label-fg-color-set': return this.labelFgColorSet as T;
			case 'icon-label-bg-color': return [...this.labelBgColor] as unknown as T;
			case 'icon-label-bg-color-set': return this.labelBgColorSet as T;
			case 'single-click': return this.singleClick as T;
			case 'single-click-underline-hover': return this.singleClickUnderlineHover as T;
			case 'gravity': return this.gravity as T;
			case 'show-tooltips': return this.showTooltips as T;
			case 'has-tooltip': return this.hasTooltip as T;
			default: return super.getProperty<T>(name);
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_invalidate_all
	invalidateAll(recalcExtents: boolean): void {
		for (const item of this.items) this.invalidateItem(item, recalcExtents);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_invalidate_pixbuf_cache
	invalidatePixbufCache(): void {
		for (const item of this.items) {
			if (item.pixbufSurface !== null) item.pixbufSurface = null;
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_clear_drag_event
	clearDragEvent(): void {
		this.controlClick = false;
		this.doubleClick = false;
		this.maybeBeginDrag = false;
		this.definitelyDragging = false;
		this.unsetHighlight();
		if (this.definitelyRubberBanding) {
			this.definitelyRubberBanding = false;
			this.backend.queueDrawArea(this.bandRect.x, this.bandRect.y, this.bandRect.width, this.bandRect.height);
		}
	}

	// xfdesktop-icon-view.c context_menu_drag_timeout
	// The parent walk (GtkFixed container, then XfceDesktop) is the
	// backend's propagateButtonPress, in widget coordinates the parent
	// translates itself.
	contextMenuDragTimeout(): boolean {
		this.clearDragEvent();
		const evt = this.dragTimerEvent;
		if (evt !== null) this.backend.propagateButtonPress({ ...evt });
		return false;
	}

	// xfdesktop-icon-view.c context_menu_drag_timeout_destroy
	private contextMenuDragTimeoutDestroy(): void {
		this.dragTimerId = 0;
		this.dragTimerEvent = null;
	}

	// g_source_remove on drag_timer_id, which runs the destroy notify.
	private sourceRemoveDragTimer(): void {
		if (this.dragTimerId !== 0) clearTimeout(this.dragTimerId);
		this.contextMenuDragTimeoutDestroy();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_cursor
	setCursorItem(item: ViewItem | null, fromKeyboard: boolean): void {
		if (this.cursor !== null && this.cursor.placed && this.drawFocus) this.invalidateItem(this.cursor, false);
		this.cursor = item;
		this.drawFocus = fromKeyboard;
	}

	// xfdesktop-icon-view.c update_item_under_pointer
	private updateItemUnderPointer(x: number, y: number): void {
		const oldItemUnderPointer = this.itemUnderPointer;
		this.itemUnderPointer = null;
		for (const item of this.items) {
			if (item.placed && item.iconSlotRegion.containsPoint(x, y)) {
				this.itemUnderPointer = item;
				break;
			}
		}
		if (oldItemUnderPointer !== this.itemUnderPointer) {
			if (oldItemUnderPointer !== null) this.invalidateItem(oldItemUnderPointer, false);
			if (this.itemUnderPointer !== null) {
				if (this.singleClick) this.backend.setCursor('hand2');
				this.invalidateItem(this.itemUnderPointer, false);
			} else if (this.singleClick) {
				this.backend.setCursor(null);
			}
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_button_press
	buttonPress(evt: GdkEventButton): boolean {
		this.currentEventState = evt.state;
		this.cancelKeyboardNavigation();
		this.backend.grabFocus();
		this.updateItemUnderPointer(evt.x, evt.y);
		if (evt.type === 'button-press') {
			if (evt.button === 2 || evt.button === 3) this.clearDragEvent();
			if (evt.button === 2) {
				if (this.backend.hasGrab()) this.backend.grabRemove();
				return false;
			}
			if (!this.backend.hasGrab()) this.backend.grabAdd();
			const item = this.items.find(candidate => xfdesktopCheckIconClicked(candidate, evt) === 0);
			if (item !== undefined) {
				if (item.selected) {
					if (evt.state & GdkModifierType.Control) this.controlClick = true;
					this.setCursorItem(item, false);
				} else {
					if (this.selMode !== 'multiple' || (evt.state & GdkModifierType.Control) === 0) {
						this.unselectAll();
						if (!(evt.state & GdkModifierType.Shift)) this.firstClickedItem = null;
					}
					this.setCursorItem(item, false);
					if (this.firstClickedItem === null) this.firstClickedItem = item;
					if (this.selMode === 'multiple' && (evt.state & GdkModifierType.Shift) !== 0
						&& this.firstClickedItem !== null && this.firstClickedItem !== item) {
						this.selectBetween(this.firstClickedItem, item);
					} else {
						this.selectItemInternal(item, true);
					}
				}
				if (evt.button === 1 || evt.button === 3) {
					this.maybeBeginDrag = true;
					this.definitelyDragging = false;
					this.definitelyRubberBanding = false;
					this.pressStartX = Math.trunc(evt.x);
					this.pressStartY = Math.trunc(evt.y);
				}
				if (evt.button === 3) {
					const delay = this.backend.getMenuPopupDelay();
					this.dragTimerEvent = { ...evt };
					this.dragTimerId = setTimeout(() => {
						this.contextMenuDragTimeout();
						this.contextMenuDragTimeoutDestroy();
					}, Math.max(225, delay));
				}
				return true;
			}
			if (this.selMode !== 'multiple' || (evt.state & GdkModifierType.Control) === 0) this.unselectAll();
			this.setCursorItem(null, false);
			this.firstClickedItem = null;
			if (this.allowRubberBanding && evt.button === GDK_BUTTON_PRIMARY && (evt.state & GdkModifierType.Shift) === 0) {
				this.maybeBeginDrag = true;
				this.definitelyDragging = false;
				this.pressStartX = Math.trunc(evt.x);
				this.pressStartY = Math.trunc(evt.y);
			}
			if (evt.button === 3 || (evt.button === 1 && (evt.state & GdkModifierType.Shift))) return false;
		} else if (evt.type === '2button-press') {
			if (this.getSingleClick()) {
				this.doubleClick = true;
				this.unselectAll();
				return true;
			}
			this.maybeBeginDrag = false;
			this.definitelyDragging = false;
			this.definitelyRubberBanding = false;
			if (evt.button === 1) {
				const item = this.items.find(candidate => xfdesktopCheckIconClicked(candidate, evt) === 0);
				if (item !== undefined) {
					this.setCursorItem(item, false);
					this.emit('icon-activated');
					this.unselectAll();
				}
			}
			return true;
		}
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_button_release
	buttonRelease(evt: GdkEventButton): boolean {
		this.currentEventState = evt.state;
		let ret = false;
		if (this.getSingleClick() && evt.button === 1 && !(evt.state & GdkModifierType.Shift)
			&& !(evt.state & GdkModifierType.Control) && !this.definitelyDragging
			&& !this.definitelyRubberBanding && !this.doubleClick) {
			const item = this.items.find(candidate => xfdesktopCheckIconClicked(candidate, evt) === 0);
			if (item !== undefined) {
				this.setCursorItem(item, false);
				this.emit('icon-activated');
				this.unselectAll();
				ret = true;
			}
		}
		if ((evt.button === 3 || (evt.button === 1 && (evt.state & GdkModifierType.Shift)))
			&& this.definitelyDragging === false && this.definitelyRubberBanding === false && this.maybeBeginDrag === true) {
			if (evt.button === 3 && this.dragTimerId !== 0) {
				this.contextMenuDragTimeout();
				this.sourceRemoveDragTimer();
			}
		}
		if (evt.button === GDK_BUTTON_PRIMARY && (evt.state & GdkModifierType.Control) !== 0 && this.controlClick) {
			const item = this.items.find(candidate => xfdesktopCheckIconClicked(candidate, evt) === 0);
			if (item !== undefined) {
				if (item.selected) this.unselectItemInternal(item, true);
				ret = true;
			}
		}
		if (evt.button === 1 || evt.button === 3 || evt.button === 0) this.clearDragEvent();
		this.backend.grabRemove();
		return ret;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_cancel_keyboard_navigation
	cancelKeyboardNavigation(): void {
		this.backend.grabRemove();
		if (this.keyboardNavigationStateTimeout !== 0) {
			clearTimeout(this.keyboardNavigationStateTimeout);
			this.keyboardNavigationStateTimeout = 0;
		}
		if (this.keyboardNavigationState !== null) this.keyboardNavigationState = null;
	}

	// xfdesktop-icon-view.c keyboard_navigation_timeout
	private keyboardNavigationTimeout(): boolean {
		this.keyboardNavigationStateTimeout = 0;
		this.cancelKeyboardNavigation();
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_keyboard_navigate
	keyboardNavigate(lowerChar: number): boolean {
		let foundMatch = false;
		if (this.model === null || this.searchColumn === -1) return false;
		if (this.keyboardNavigationState === null) {
			this.keyboardNavigationState = [];
			this.unselectAll();
		}
		if (this.keyboardNavigationStateTimeout !== 0) clearTimeout(this.keyboardNavigationStateTimeout);
		this.backend.grabAdd();
		this.keyboardNavigationStateTimeout = setTimeout(() => this.keyboardNavigationTimeout(), KEYBOARD_NAVIGATION_TIMEOUT);
		this.keyboardNavigationState.push(lowerChar);
		for (let i = 0; i < this.items.length && !foundMatch; i++) {
			const item = this.items[i];
			if (!item.placed) continue;
			let label: string | null = null;
			const iter = viewItemGetIter(item, this.model);
			if (iter !== null) {
				const value = this.model.get(iter, this.searchColumn);
				label = typeof value === 'string' ? value : null;
			}
			if (label !== null && gUtf8Validate(label)) {
				const chars = [...label];
				let p = 0;
				let matches = true;
				for (const wanted of this.keyboardNavigationState) {
					if (p >= chars.length) {
						matches = false;
						break;
					}
					const labelChar = gUnicharTolower(chars[p].codePointAt(0)!);
					if (labelChar !== wanted) {
						matches = false;
						break;
					}
					p++;
				}
				if (matches) {
					this.unselectAll();
					this.setCursorItem(item, true);
					this.selectItemInternal(item, true);
					foundMatch = true;
				}
			}
		}
		return foundMatch;
	}

	// GtkWidget's key_press_event (gtk_bindings_activate_event on the class
	// binding set): emits move-cursor for a matching binding.
	private parentKeyPressEvent(evt: GdkEventKey): boolean {
		const mods = evt.state & GTK_DEFAULT_ACCEL_MOD_MASK;
		const binding = bindingSet.find(entry => entry.keyval === evt.keyval && entry.mods === mods);
		if (!binding) return false;
		const result = this.emit('move-cursor', binding.step, binding.count);
		return result === undefined || result === true;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_key_press
	keyPress(evt: GdkEventKey): boolean {
		this.currentEventState = evt.state;
		let ret = false;
		if (this.keyboardNavigationState === null) ret = this.parentKeyPressEvent(evt);
		if (!ret) {
			const ignoreModifiers = GTK_DEFAULT_ACCEL_MOD_MASK;
			if ((evt.state & ignoreModifiers) === 0) {
				const unicode = evt.unicode;
				if (unicode !== 0 && gUnicharIsprint(unicode)) {
					ret = true;
					this.keyboardNavigate(gUnicharTolower(unicode));
				}
			}
			if (!ret && this.keyboardNavigationState !== null) {
				this.keyboardNavigationState = null;
				ret = this.parentKeyPressEvent(evt);
			}
		}
		return ret;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_focus_in
	focusIn(): boolean {
		this.backend.grabFocus();
		for (const item of this.selectedItems) this.invalidateItemText(item);
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_focus_out
	focusOut(): boolean {
		this.cancelKeyboardNavigation();
		for (const item of this.selectedItems) this.invalidateItemText(item);
		if (this.singleClick) this.backend.setCursor(null);
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_maybe_begin_drag
	private xfdesktopIconViewMaybeBeginDrag(evt: GdkEventMotion): boolean {
		if (!this.check(this.cursor !== null, 'icon_view->cursor')) return false;
		if (!this.backend.dragCheckThreshold(this.pressStartX, this.pressStartY, evt.x, evt.y)) return false;
		const actions = GdkDragActionMask.Move | (this.dragSourceSet ? this.foreignSourceActions : 0);
		if (!(evt.state & GDK_BUTTON3_MASK)) {
			this.backend.dragBegin(this.sourceTargets, actions, 1, evt);
		} else {
			this.backend.dragBegin(this.sourceTargets, actions | GdkDragActionMask.Ask, 3, evt);
		}
		return true;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_show_tooltip
	// Local signal and column fallback. The remote resolves worker handlers
	// before invoking this fallback, discarding replies for a departed item.
	showTooltip(x: number, y: number, keyboardTooltip: boolean): IconViewTooltip | null {
		if (this.model === null || this.itemUnderPointer === null || this.definitelyDragging || !this.showTooltips) return null;
		const iter = viewItemGetIter(this.itemUnderPointer, this.model);
		if (iter === null) return null;
		const tooltip: IconViewTooltip = { icon: null, iconSize: 0, text: null, tipArea: null };
		const result = this.emit('query-icon-tooltip', iter, x, y, keyboardTooltip, tooltip) === true;
		if (result) return tooltip;
		if (this.tooltipIconColumn !== -1 || this.tooltipTextColumn !== -1) {
			let icon: string | null = null;
			let tipText: string | null = null;
			if (this.tooltipIconColumn !== -1) icon = (this.model.get(iter, this.tooltipIconColumn) as string | null) ?? null;
			if (this.tooltipTextColumn !== -1) tipText = (this.model.get(iter, this.tooltipTextColumn) as string | null) ?? null;
			if (icon !== null || tipText !== null) {
				if (icon !== null) {
					tooltip.icon = icon;
					tooltip.iconSize = this.getTooltipIconSize();
				}
				if (tipText !== null) tooltip.text = tipText + '\t';
				tooltip.tipArea = this.itemUnderPointer.iconSlotRegion.getExtents();
				return tooltip;
			}
		}
		return null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_xfconf_tooltip_icon_size_changed
	xfconfTooltipIconSizeChanged(value: unknown): void {
		this.tooltipIconSizeXfconf = typeof value === 'number' ? value : 0;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_motion_notify
	motionNotify(evt: GdkEventMotion): boolean {
		this.currentEventState = evt.state;
		let ret = false;
		if (this.maybeBeginDrag && this.cursor !== null && this.itemUnderPointer !== null && !this.definitelyDragging) {
			this.definitelyDragging = this.xfdesktopIconViewMaybeBeginDrag(evt);
			if (this.definitelyDragging) {
				if (this.dragTimerId !== 0) this.sourceRemoveDragTimer();
				this.maybeBeginDrag = false;
				ret = true;
			}
		} else if (this.maybeBeginDrag && ((this.itemUnderPointer === null && !this.definitelyRubberBanding) || this.definitelyRubberBanding)) {
			const newRect = this.bandRect;
			let oldRect: Rectangle;
			if (!this.definitelyRubberBanding) {
				this.definitelyRubberBanding = true;
				oldRect = { x: this.pressStartX, y: this.pressStartY, width: 1, height: 1 };
			} else {
				oldRect = { ...newRect };
			}
			newRect.x = Math.trunc(Math.min(this.pressStartX, evt.x));
			newRect.y = Math.trunc(Math.min(this.pressStartY, evt.y));
			newRect.width = Math.trunc(Math.abs(evt.x - this.pressStartX) + 1);
			newRect.height = Math.trunc(Math.abs(evt.y - this.pressStartY) + 1);
			// gdk_window_invalidate_region on the old and new bands, minus
			// the interior both share; the DOM redraws the band element.
			const region = CairoRegion.createRectangle(oldRect);
			region.unionRectangle(newRect);
			this.backend.queueDrawRegion(region);
			if (oldRect.width > newRect.width || oldRect.height > newRect.height) {
				for (const item of [...this.selectedItems]) {
					if (item.iconSlotRegion.overlaps(oldRect) && !item.iconSlotRegion.overlaps(newRect)) this.unselectItemInternal(item, true);
				}
			}
			if (oldRect.width < newRect.width || oldRect.height < newRect.height) {
				for (const item of this.items) {
					if (!item.selected && item.placed && item.iconSlotRegion.overlaps(newRect)) this.selectItemInternal(item, true);
				}
			}
		} else {
			this.updateItemUnderPointer(evt.x, evt.y);
		}
		return ret;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_leave_notify
	leaveNotify(): boolean {
		if (this.itemUnderPointer !== null) {
			const item = this.itemUnderPointer;
			this.itemUnderPointer = null;
			this.invalidateItem(item, false);
		}
		if (this.singleClick && this.realized) this.backend.setCursor(null);
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_surface_for_item
	// gtk_icon_theme lookups are the backend's loadIcon; the scaled size
	// follows xfce_gdk_pixbuf_scale_down, and xfce_gdk_pixbuf_lucent becomes
	// the surface opacity the DOM applies.
	getSurfaceForItem(item: ViewItem): IconSurface | null {
		let surface: IconSurface | null = null;
		if (!this.check(this.model !== null, 'icon_view->model != NULL') || this.model === null) return null;
		if (item.pixbufSurface !== null) {
			surface = item.pixbufSurface;
		} else if (this.pixbufColumn !== -1) {
			const iter = viewItemGetIter(item, this.model);
			if (iter !== null) {
				const icon = this.model.get(iter, this.pixbufColumn) as string | null;
				if (icon !== null && icon !== '') {
					const scaleFactor = this.backend.getScaleFactor();
					const row = this.model.row(iter);
					const isFile = row?.imageIsFile === true;
					const symbolic = Boolean((row as { symbolic?: boolean } | undefined)?.symbolic || icon.includes('-symbolic'));
					let pix: { width: number; height: number } | null = null;
					let stage1: { width: number; height: number } | undefined;
					if (isFile) {
						const loaded = this.backend.loadIcon(icon, Math.trunc(this.iconWidth), scaleFactor, true);
						if (loaded !== null) {
							pix = { ...loaded };
							if (pix.height > this.iconSize * scaleFactor) {
								if (pix.height < pix.width) {
									stage1 = { width: loaded.width, height: loaded.height };
									pix = xfceGdkPixbufScaleDown(pix, true, this.iconWidth * scaleFactor, this.iconSize * scaleFactor);
								} else {
									pix = null;
								}
							}
						}
					}
					if (pix === null) pix = this.backend.loadIcon(icon, this.iconSize, scaleFactor, isFile);
					if (pix !== null) {
						let opacity = 1;
						if (this.iconOpacityColumn !== -1) {
							let value = Number(this.model.get(iter, this.iconOpacityColumn) ?? 1.0);
							value = Math.max(0.0, Math.min(1.0, value));
							// The guint percentage truncates.
							if (value < 1.0) opacity = Math.trunc(value * 100) / 100;
						}
						surface = {
							url: icon, width: pix.width / scaleFactor, height: pix.height / scaleFactor, deviceScale: scaleFactor,
							opacity, effects: { insensitive: false, selected: false, prelit: false },
							...(stage1 ? { stage1 } : {}),
							...(symbolic ? { symbolic: true } : {}),
						};
					}
				}
			}
			if (surface !== null) item.pixbufSurface = surface;
		}
		return surface;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_drag_begin
	dragBegin(context: IconViewDragContext): void {
		const item = this.cursor;
		if (!this.check(this.model !== null, 'icon_view->model != NULL')) return;
		if (!this.check(item !== null, 'item != NULL') || item === null) return;
		const surface = this.getSurfaceForItem(item);
		if (surface !== null) context.setIconSurface(surface);
		this.dragDropped = false;
		this.dragDropRow = -1;
		this.dragDropCol = -1;
	}

	// xfdesktop-icon-view.c free_dragged_icons: the list goes with the context.

	// xfdesktop-icon-view.c xfdesktop_icon_view_drag_data_get
	dragDataGet(context: IconViewDragContext, data: IconViewSelectionData, info: number, _time: number): void {
		if (info !== TARGET_XFDESKTOP_ICON || this.model === null) return;
		const iconList: XfdesktopDraggedIconListData = { sourceIconView: this, draggedIcons: [] };
		const prepended: XfdesktopDraggedIcon[] = [];
		for (const item of this.selectedItems) {
			const iter = viewItemGetIter(item, this.model);
			if (iter !== null) prepended.unshift({ iter, item, destRow: -1, destCol: -1 });
		}
		iconList.draggedIcons = prepended.reverse();
		if (iconList.draggedIcons.length) {
			context.objects.set('--xfdesktop-icon-view-xfdesktop-icon-drag-data', iconList.draggedIcons);
			data.iconList = iconList;
			data.length = 1;
		} else {
			context.cancel();
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_drag_motion
	dragMotion(context: IconViewDragContext, x: number, y: number, time: number): boolean {
		const slot = this.widgetCoordsToSlotCoords(x, y);
		const dragDropRow = slot?.row ?? -1, dragDropCol = slot?.col ?? -1;
		let slotChanged: boolean;
		if (dragDropRow !== this.dragDropRow || dragDropCol !== this.dragDropCol) {
			this.unsetHighlight();
			this.dragDropRow = dragDropRow;
			this.dragDropCol = dragDropCol;
			slotChanged = true;
		} else {
			slotChanged = false;
		}
		if (slot === null) return false;
		const target = gtkDragDestFindTarget(this.id, context.data, this.destTargets);
		if (target === XFDESKTOP_ICON_NAME && this.itemInSlot(this.dragDropRow, this.dragDropCol) === null) {
			if (slotChanged) this.drawHighlight(this.dragDropRow, this.dragDropCol);
			context.status(GdkDragActionMask.Move, time);
			return true;
		}
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_drag_leave
	dragLeave(_context: IconViewDragContext, _time: number): void {
		this.unsetHighlight();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_drag_drop
	dragDrop(context: IconViewDragContext, x: number, y: number, time: number): boolean {
		this.dragDropped = true;
		this.controlClick = false;
		this.doubleClick = false;
		this.maybeBeginDrag = false;
		this.definitelyDragging = false;
		this.unsetHighlight();
		const target = gtkDragDestFindTarget(this.id, context.data, this.destTargets);
		if (target === XFDESKTOP_ICON_NAME) {
			// The row and col again, as the view manager may have eaten
			// some drag-motion events.
			const slot = this.widgetCoordsToSlotCoords(x, y);
			if (slot !== null) {
				this.dragDropRow = slot.row;
				this.dragDropCol = slot.col;
				if (this.itemInSlot(this.dragDropRow, this.dragDropCol) === null) {
					context.getData(this, target, time);
					return true;
				}
			}
		}
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_drag_data_received
	dragDataReceived(context: IconViewDragContext, _x: number, _y: number, data: IconViewSelectionData, info: number, time: number): void {
		if (info !== TARGET_XFDESKTOP_ICON) return;
		const slotValid = this.dragDropRow !== -1 && this.dragDropCol !== -1;
		const slotEmpty = slotValid && this.itemInSlot(this.dragDropRow, this.dragDropCol) === null;
		if (this.dragDropped && slotValid && slotEmpty) {
			const iconList = data.iconList;
			if (!iconList || !iconList.draggedIcons.length) throw Error('assertion failed: icon_list->dragged_icons != NULL');
			let rowOffset: number, colOffset: number;
			const cursor = iconList.sourceIconView.getCursor();
			if (cursor !== null) {
				rowOffset = this.dragDropRow - cursor.row;
				colOffset = this.dragDropCol - cursor.col;
			} else {
				const first = iconList.draggedIcons[0];
				rowOffset = this.dragDropRow - first.item.row;
				// Upstream subtracts from the drop row here, not the column; kept.
				colOffset = this.dragDropRow - first.item.col;
			}
			if (iconList.sourceIconView === this) {
				for (const draggedIcon of iconList.draggedIcons) iconList.sourceIconView.unplaceItem(draggedIcon.item);
			}
			const tempGridLayout = this.gridLayout ? [...this.gridLayout] : [];
			const unplaceable: XfdesktopDraggedIcon[] = [];
			for (const draggedIcon of iconList.draggedIcons) {
				const destRow = draggedIcon.item.row + rowOffset;
				const destCol = draggedIcon.item.col + colOffset;
				if (this.placeItemInGridAt(tempGridLayout, draggedIcon.item, destRow, destCol)) {
					draggedIcon.destRow = destRow;
					draggedIcon.destCol = destCol;
				} else {
					unplaceable.push(draggedIcon);
				}
			}
			for (const draggedIcon of unplaceable) {
				const destRow = draggedIcon.item.row + rowOffset;
				const destCol = draggedIcon.item.col + colOffset;
				const next = this.getNextFreeGridPositionForGrid(tempGridLayout, destRow, destCol);
				if (next !== null) {
					this.placeItemInGridAt(tempGridLayout, draggedIcon.item, next.row, next.col);
					draggedIcon.destRow = next.row;
					draggedIcon.destCol = next.col;
				} else {
					draggedIcon.destRow = -1;
					draggedIcon.destCol = -1;
				}
			}
			for (const draggedIcon of iconList.draggedIcons) {
				this.emit('icon-moved', iconList.sourceIconView, draggedIcon.iter, draggedIcon.destRow, draggedIcon.destCol);
			}
			this.dragDropped = false;
			context.finish(true, false, time);
		} else if (this.dragDropped) {
			context.finish(false, false, time);
		} else {
			context.status(slotValid && slotEmpty ? GdkDragActionMask.Move : 0, time);
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_sort_icons
	sortIcons(sortType: GtkSortType): void {
		if (!this.check(this.model !== null, 'icon_view->model != NULL') || this.model === null) return;
		const priorityBuckets = new Map<number, SortItem[]>();
		for (const item of this.items) {
			if (item.placed) this.unplaceItem(item);
			item.row = -1;
			item.col = -1;
			const iter = viewItemGetIter(item, this.model);
			if (iter !== null) {
				const sortItem = sortItemNew(item);
				let priority = 0;
				const label = this.model.get(iter, this.textColumn);
				sortItem.label = typeof label === 'string' ? label : null;
				if (this.sortPriorityColumn !== -1) priority = Math.trunc(Number(this.model.get(iter, this.sortPriorityColumn) ?? 0));
				else priority = 0;
				const sortItems = priorityBuckets.get(priority) ?? [];
				insertSorted(sortItems, sortItem, (a, b) => sortItemCompare(a, b, sortType));
				priorityBuckets.set(priority, sortItems);
			}
		}
		// FIXME upstream: should GtkSortType also affect the order of the priority buckets?
		const sortedBuckets = [...priorityBuckets.keys()].sort(intCompare);
		this.clearGridLayout();
		for (const priority of sortedBuckets) {
			for (const sortItem of priorityBuckets.get(priority)!) {
				this.placeItem(sortItem.item, false);
				sortItemFree(sortItem);
			}
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_icon_theme_changed
	iconThemeChanged(): void {
		this.invalidatePixbufCache();
		this.invalidateAll(true);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_style_updated
	styleUpdated(): void {
		const style = resolveIconViewStyle(this.backend.styleGet());
		const cellSpacing = style.cellSpacing;
		const slotPadding = style.cellPadding;
		const cellTextWidthProportion = style.cellTextWidthProportion;
		this.ellipsizeIconLabels = style.ellipsizeIconLabels;
		this.labelRadius = style.labelRadius;
		this.tooltipIconSizeStyle = style.tooltipSize;
		const needGridResize = cellSpacing !== this.cellSpacing || slotPadding !== this.slotPadding
			|| cellTextWidthProportion !== this.cellTextWidthProportion;
		this.cellSpacing = cellSpacing;
		this.slotPadding = slotPadding;
		if (cellTextWidthProportion !== this.cellTextWidthProportion) {
			this.cellTextWidthProportion = cellTextWidthProportion;
			this.notify('icon-width');
		}
		const width = Math.trunc(this.textWidth + this.labelRadius * 2);
		this.textRenderer.set({
			alignment: this.centerText ? 'center' : (this.backend.getDirection() === 'rtl' ? 'right' : 'left'),
			'align-set': true,
			ellipsize: this.ellipsizeIconLabels ? 'end' : 'none',
			'ellipsize-set': true,
			'unselected-height': Math.trunc(this.textHeight + this.labelRadius * 2),
			width,
			'wrap-width': Math.trunc(width * PANGO_SCALE),
			xpad: Math.trunc(this.labelRadius),
			ypad: Math.trunc(this.labelRadius),
		});
		if (this.realized) {
			if (needGridResize) this.sizeGrid();
			else for (const item of this.selectedItems) this.invalidateItemText(item);
		}
	}

	// xfdesktop-icon-view.c scale_factor_changed_cb
	scaleFactorChanged(): void {
		if (this.realized) {
			this.invalidatePixbufCache();
			this.sizeGrid();
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_size_allocate
	sizeAllocate(allocation: Rectangle): void {
		const oldAllocation = this.allocation;
		this.allocation = { ...allocation };
		if (this.realized && (oldAllocation.x !== allocation.x || oldAllocation.y !== allocation.y
			|| oldAllocation.width !== allocation.width || oldAllocation.height !== allocation.height)) {
			this.sizeGrid();
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_realize
	// notify::scale-factor and the icon theme's changed signal arrive as
	// scaleFactorChanged() and iconThemeChanged() calls from the DOM view.
	realize(): void {
		this.realized = true;
		this.styleUpdated();
		this.backend.setToplevelFocus(true, false);
		this.sizeGrid();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unrealize
	unrealize(): void {
		this.backend.setToplevelFocus(false);
		if (this.model !== null) this.disconnectModelSignals();
		this.itemsFree();
		this.gridLayout = null;
		this.realized = false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_shift_to_slot_area
	// The fractional SLOT_SIZE truncates when the whole sum lands in a gint.
	shiftToSlotArea(item: { row: number; col: number }, rect: Rectangle): Rectangle | null {
		if (!this.check(item.row >= 0 && item.row < this.nrows, 'item->row >= 0 && item->row < icon_view->nrows')) return null;
		if (!this.check(item.col >= 0 && item.col < this.ncols, 'item->col >= 0 && item->col < icon_view->ncols')) return null;
		return {
			x: Math.trunc(this.xmargin + item.col * this.slotSize + item.col * this.xspacing + rect.x),
			y: Math.trunc(this.ymargin + item.row * this.slotSize + item.row * this.yspacing + rect.y),
			width: rect.width,
			height: rect.height,
		};
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_place_item
	placeItem(item: ViewItem, honorModelPosition: boolean): boolean {
		if (this.gridLayout === null) return false;
		if (honorModelPosition && this.rowColumn !== -1 && this.colColumn !== -1 && this.model !== null) {
			const iter = viewItemGetIter(item, this.model);
			if (iter !== null) {
				const row = Math.trunc(Number(this.model.get(iter, this.rowColumn)));
				const col = Math.trunc(Number(this.model.get(iter, this.colColumn)));
				if (row >= 0 && row < this.nrows && col >= 0 && col < this.ncols) this.placeItemAt(item, row, col);
			}
		}
		if (!item.placed) {
			const next = this.getNextFreeGridPosition(-1, -1);
			if (next !== null) this.placeItemAt(item, next.row, next.col);
		}
		return item.placed;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_place_item_in_grid_at
	private placeItemInGridAt(gridLayout: Array<ViewItem | null>, item: ViewItem, row: number, col: number): boolean {
		if (!this.check(row >= 0 && row < this.nrows, 'row >= 0 && row < icon_view->nrows')) return false;
		if (!this.check(col >= 0 && col < this.ncols, 'col >= 0 && col < icon_view->ncols')) return false;
		if (this.itemInGridSlot(gridLayout, row, col) === null) {
			gridLayout[col * this.nrows + row] = item;
			return true;
		}
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_place_item_at
	private placeItemAt(item: ViewItem, row: number, col: number): boolean {
		if (!this.check(row >= 0 && row < this.nrows, 'row >= 0 && row < icon_view->nrows')) return false;
		if (!this.check(col >= 0 && col < this.ncols, 'col >= 0 && col < icon_view->ncols')) return false;
		if (!this.check(this.gridLayout !== null, 'icon_view->grid_layout != NULL') || this.gridLayout === null) return false;
		if (this.placeItemInGridAt(this.gridLayout, item, row, col)) {
			item.row = row;
			item.col = col;
			item.placed = true;
			this.invalidateItem(item, true);
			const iter = this.model !== null ? viewItemGetIter(item, this.model) : null;
			if (iter !== null) this.emit('icon-moved', this, iter, item.row, item.col);
			return true;
		}
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unplace_item
	unplaceItem(item: ViewItem): void {
		const row = item.row, col = item.col;
		if (!this.check(item.placed, 'item->placed')) return;
		this.invalidateItem(item, false);
		item.placed = false;
		if (!item.iconSlotRegion.isEmpty()) item.iconSlotRegion = CairoRegion.create();
		if (this.gridLayout !== null && row >= 0 && row < this.nrows && col >= 0 && col < this.ncols
			&& this.itemInSlot(row, col) === item) {
			this.gridLayout[col * this.nrows + row] = null;
		}
		if (this.itemUnderPointer === item) this.itemUnderPointer = null;
		if (this.cursor === item) this.setCursorItem(null, true);
		if (this.firstClickedItem === item) this.firstClickedItem = null;
		if (item.selected) {
			item.selected = false;
			this.selectedItems = this.selectedItems.filter(selected => selected !== item);
			this.emit('icon-selection-changed');
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_cell_properties
	private setCellProperties(item: ViewItem): void {
		if (!this.check(this.model !== null, 'GTK_IS_TREE_MODEL(icon_view->model)') || this.model === null) return;
		if (this.pixbufColumn !== -1) {
			const surface = this.getSurfaceForItem(item);
			this.iconRenderer.setProperty('surface', surface);
		}
		const iter = viewItemGetIter(item, this.model);
		if (this.textColumn !== -1 && iter !== null) {
			const text = this.model.get(iter, this.textColumn);
			this.textRenderer.setProperty('text', typeof text === 'string' ? text : null);
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unset_cell_properties
	private unsetCellProperties(): void {
		this.iconRenderer.setProperty('surface', null);
		this.textRenderer.setProperty('text', null);
	}

	private get cellWidget() {
		return { measurer: this.backend.measurer, getDirection: () => this.backend.getDirection() };
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_update_item_extents
	private updateItemExtents(item: ViewItem): void {
		if (!item.placed && !this.placeItem(item, true)) return;
		this.setCellProperties(item);
		const iconReq = this.iconRenderer.getPreferredSize();
		item.iconExtents.width = Math.trunc(Math.min(this.iconWidth, iconReq.width));
		item.iconExtents.height = Math.min(this.iconSize, iconReq.height);
		item.iconExtents.x = Math.trunc(Math.max(0, (this.slotSize - item.iconExtents.width) / 2));
		item.iconExtents.y = this.slotPadding + Math.max(0, Math.trunc((this.iconSize - iconReq.height) / 2));
		const textReq = this.textRenderer.getPreferredSize(this.cellWidget);
		const req = item.selected ? textReq.natural : textReq.minimum;
		item.textExtents.width = Math.trunc(Math.min(this.slotSize, req.width));
		item.textExtents.height = req.height;
		item.textExtents.x = Math.trunc(Math.max(0, (this.slotSize - item.textExtents.width) / 2));
		item.textExtents.y = this.slotPadding + this.iconSize + this.slotPadding;
		if (!item.iconSlotRegion.isEmpty()) item.iconSlotRegion = CairoRegion.create();
		let slotPartExtents = this.shiftToSlotArea(item, item.iconExtents);
		if (slotPartExtents !== null) {
			// The blank space (slot_padding high) between the icon and the
			// label belongs to the region.
			slotPartExtents.height += this.slotPadding;
			item.iconSlotRegion.unionRectangle(slotPartExtents);
		}
		slotPartExtents = this.shiftToSlotArea(item, item.textExtents);
		if (slotPartExtents !== null) item.iconSlotRegion.unionRectangle(slotPartExtents);
	}

	// xfdesktop-icon-view.c update_icon_surface_for_state
	// The multiply, atop and color-dodge compositing is the DOM view's CSS
	// over the same image; this records which effects apply.
	private updateIconSurfaceForState(cell: GtkCellRendererPixbuf, flags: number): void {
		if ((flags & (GtkCellRendererState.Selected | GtkCellRendererState.Prelit | GtkCellRendererState.Insensitive)) === 0) return;
		const origSurface = cell.surface;
		if (origSurface === null) return;
		const surface: IconSurface = { ...origSurface, effects: { ...origSurface.effects } };
		if ((flags & GtkCellRendererState.Insensitive) !== 0) surface.effects.insensitive = true;
		if ((flags & GtkCellRendererState.Selected) !== 0) surface.effects.selected = true;
		if ((flags & GtkCellRendererState.Prelit) !== 0) surface.effects.prelit = true;
		cell.setProperty('surface', surface);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_draw_item_cell
	private drawItemCell(area: Rectangle, item: ViewItem, renderer: GtkCellRendererPixbuf | XfdesktopCellRendererIconLabel,
		flags: number, cellExtents: Rectangle): IconViewDrawnItem['icon'] | XfdesktopIconLabelRender | null {
		if (!renderer.getVisible()) return null;
		const cellArea = this.shiftToSlotArea(item, cellExtents);
		if (cellArea === null) return null;
		if (gdkRectangleIntersect(area, cellArea) === null) return null;
		if (renderer instanceof GtkCellRendererPixbuf) {
			// A surface set on a GtkCellRendererPixbuf gets no state effects
			// from the renderer itself.
			this.updateIconSurfaceForState(renderer, flags);
			return renderer.render(cellArea, this.backend.getDirection() === 'rtl');
		}
		return renderer.render(this.cellWidget, cellArea, cellArea, flags);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_draw_item
	private drawItem(area: Rectangle, item: ViewItem): IconViewDrawnItem | null {
		if (!this.check(item.row >= 0 && item.row < this.nrows, 'item->row >= 0 && item->row < icon_view->nrows')) return null;
		if (!this.check(item.col >= 0 && item.col < this.ncols, 'item->col >= 0 && item->col < icon_view->ncols')) return null;
		this.setCellProperties(item);
		let flags = 0;
		const hasFocus = this.backend.hasFocus();
		if (hasFocus && item === this.cursor && this.drawFocus) flags |= GtkCellRendererState.Focused;
		if (item.selected) flags |= GtkCellRendererState.Selected;
		if (this.itemUnderPointer === item) flags |= GtkCellRendererState.Prelit;
		if (!item.sensitive) flags |= GtkCellRendererState.Insensitive;
		const icon = this.drawItemCell(area, item, this.iconRenderer, flags, item.iconExtents) as IconViewDrawnItem['icon'];
		const iconSlotRect = this.shiftToSlotArea(item, {
			x: Math.trunc(Math.max(0, (this.slotSize - this.iconSize) / 2)),
			y: this.slotPadding,
			width: this.iconSize,
			height: this.iconSize,
		});
		const iconSlot = iconSlotRect !== null && gdkRectangleIntersect(area, iconSlotRect) !== null ? iconSlotRect : null;
		const label = this.drawItemCell(area, item, this.textRenderer, flags, item.textExtents) as XfdesktopIconLabelRender | null;
		return { key: item.ref, selected: item.selected, flags, icon, iconSlot, label };
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_draw
	// Unselected items first and selected ones over them, then the rubber
	// band or the drop highlight (gtk_render_focus on the slot).
	draw(clipbox: Rectangle = { x: 0, y: 0, width: this.allocation.width, height: this.allocation.height }): IconViewDrawList {
		const list: IconViewDrawList = { items: [], rubberBand: null, highlight: null };
		for (const item of this.items) {
			if (item.placed && !item.selected) {
				const drawn = this.drawItem(clipbox, item);
				if (drawn) list.items.push(drawn);
			}
		}
		for (const item of this.items) {
			if (item.placed && item.selected) {
				const drawn = this.drawItem(clipbox, item);
				if (drawn) list.items.push(drawn);
			}
		}
		this.unsetCellProperties();
		if (this.definitelyRubberBanding) {
			if (gdkRectangleIntersect(clipbox, this.bandRect) !== null) list.rubberBand = { ...this.bandRect };
		} else if (this.highlightRow !== -1 && this.highlightCol !== -1) {
			const coords = this.slotCoordsToWidgetCoords(this.highlightRow, this.highlightCol);
			if (coords !== null) list.highlight = { x: coords.x, y: coords.y, width: this.slotSize, height: this.slotSize };
		}
		return list;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_select_between
	private selectBetween(startItem: ViewItem, endItem: ViewItem): void {
		if (!this.check(startItem.row >= 0 && startItem.row < this.nrows, 'start_item->row')) return;
		if (!this.check(startItem.col >= 0 && startItem.col < this.ncols, 'start_item->col')) return;
		if (!this.check(endItem.row >= 0 && endItem.row < this.nrows, 'end_item->row')) return;
		if (!this.check(endItem.col >= 0 && endItem.col < this.ncols, 'end_item->col')) return;
		let startRow = startItem.row, startCol = startItem.col, endRow = endItem.row, endCol = endItem.col;
		if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
			[startRow, startCol, endRow, endCol] = [endRow, endCol, startRow, startCol];
		}
		for (let i = startRow; i <= endRow; ++i) {
			for (let j = i === startRow ? startCol : 0; i === endRow ? j <= endCol : j < this.ncols; ++j) {
				const item = this.itemInSlot(i, j);
				if (item !== null) this.selectItemInternal(item, true);
			}
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_find_first_icon
	private findFirstIcon(): ViewItem | null {
		if (this.items.length) {
			for (let i = 0; i < this.nrows; ++i) {
				for (let j = 0; j < this.ncols; ++j) {
					const item = this.itemInSlot(i, j);
					if (item !== null) return item;
				}
			}
		}
		return null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_find_last_icon
	private findLastIcon(): ViewItem | null {
		if (this.items.length) {
			for (let i = this.nrows - 1; i >= 0; --i) {
				for (let j = this.ncols - 1; j >= 0; --j) {
					const item = this.itemInSlot(i, j);
					if (item !== null) return item;
				}
			}
		}
		return null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_move_cursor_direction
	private moveCursorDirection(direction: GtkDirectionType, count: number, modmask: number): void {
		if (this.cursor === null) {
			const item = direction === 'left' || direction === 'up' ? this.findLastIcon() : this.findFirstIcon();
			if (item !== null) {
				if ((modmask & GdkModifierType.Control) === 0) this.unselectAll();
				this.setCursorItem(item, true);
				this.selectItemInternal(item, true);
			}
			return;
		}
		let remaining = count;
		const step = direction === 'up' || direction === 'left' ? -1 : 1;
		const row = this.cursor.row, col = this.cursor.col;
		const rowMajor = direction === 'left' || direction === 'right';
		if (row < 0 || col < 0) return;
		if (!this.cursor.selected) this.invalidateItem(this.cursor, false);
		if ((modmask & (GdkModifierType.Shift | GdkModifierType.Control)) === 0) this.unselectAll();
		for (let i = rowMajor ? row : col;
			remaining > 0 && (rowMajor ? (step < 0 ? i >= 0 : i < this.nrows) : (step < 0 ? i >= 0 : i < this.ncols));
			i += step) {
			for (let j = rowMajor ? (i === row ? col + step : step < 0 ? this.ncols - 1 : 0) : (i === col ? row + step : step < 0 ? this.nrows - 1 : 0);
				remaining > 0 && (rowMajor ? (step < 0 ? j >= 0 : j < this.ncols) : (step < 0 ? j >= 0 : j < this.nrows));
				j += step) {
				const slotRow = rowMajor ? i : j;
				const slotCol = rowMajor ? j : i;
				const item = this.itemInSlot(slotRow, slotCol);
				if (item !== null) {
					this.setCursorItem(item, true);
					if ((modmask & (GdkModifierType.Shift | GdkModifierType.Control)) !== 0 || remaining === 1) this.selectItemInternal(item, true);
					remaining -= 1;
				}
			}
		}
		if (this.selectedItems.length === 0) {
			const item = step < 0 ? this.findFirstIcon() : this.findLastIcon();
			if (item !== null) {
				this.setCursorItem(item, true);
				this.selectItemInternal(item, true);
			}
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_move_cursor_begin_end
	private moveCursorBeginEnd(count: number, modmask: number): void {
		const item = count < 0 ? this.findFirstIcon() : this.findLastIcon();
		if (item === null) return;
		const oldCursor = this.cursor;
		this.setCursorItem(item, true);
		if (oldCursor !== null && !oldCursor.selected) this.invalidateItem(oldCursor, false);
		if (!oldCursor || !(modmask & (GdkModifierType.Shift | GdkModifierType.Control))) {
			this.unselectAll();
			this.selectItemInternal(item, true);
		} else if (oldCursor) {
			if (modmask & GdkModifierType.Shift) this.selectBetween(oldCursor, item);
			else if (modmask & GdkModifierType.Control) this.selectItemInternal(item, true);
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_move_cursor
	moveCursor(step: GtkMovementStep, count: number): boolean {
		if (!this.check(step === GtkMovementStep.VisualPositions || step === GtkMovementStep.DisplayLines
			|| step === GtkMovementStep.BufferEnds, 'step')) return false;
		if (count === 0) return false;
		this.backend.grabFocus();
		const modmask = this.currentEventState;
		switch (step) {
			case GtkMovementStep.VisualPositions:
				this.moveCursorDirection(count > 0 ? 'right' : 'left', Math.abs(count), modmask);
				break;
			case GtkMovementStep.DisplayLines:
				this.moveCursorDirection(count > 0 ? 'down' : 'up', Math.abs(count), modmask);
				break;
			case GtkMovementStep.BufferEnds:
				this.moveCursorBeginEnd(count, modmask);
				break;
		}
		return true;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_temp_unplace_items
	private tempUnplaceItems(): void {
		for (const item of this.items) {
			if (item.placed) this.unplaceItem(item);
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_place_items
	private placeItems(): void {
		if (this.gridLayout === null) return;
		for (const item of this.items) {
			if (item.placed) continue;
			if (item.row < 0 || item.row >= this.nrows || item.col < 0 || item.col >= this.ncols) {
				item.row = -1;
				item.col = -1;
			} else if (!this.placeItemAt(item, item.row, item.col)) {
				item.row = -1;
				item.col = -1;
			}
		}
		for (const item of this.items) {
			if (!item.placed) this.placeItem(item, true);
		}
	}

	// xfdesktop-icon-view.c _xfdesktop_icon_view_build_grid_params
	buildGridParams(allocation: { width: number; height: number }): GridParams | null {
		const slotSize = this.slotSize;
		const newNrows = Math.max(Math.trunc((allocation.height - MIN_MARGIN * 2) / slotSize), 0);
		const newNcols = Math.max(Math.trunc((allocation.width - MIN_MARGIN * 2) / slotSize), 0);
		if (!(newNrows > 0) || !(newNcols > 0)) return null;
		const xrest = Math.trunc(allocation.width - newNcols * slotSize);
		const xspacing = newNcols > 1 ? Math.trunc((xrest - MIN_MARGIN * 2) / (newNcols - 1)) : 1;
		const xmargin = Math.trunc((xrest - (newNcols - 1) * xspacing) / 2);
		const yrest = Math.trunc(allocation.height - newNrows * slotSize);
		const yspacing = newNrows > 1 ? Math.trunc((yrest - MIN_MARGIN * 2) / (newNrows - 1)) : 1;
		const ymargin = Math.trunc((yrest - (newNrows - 1) * yspacing) / 2);
		return { nrows: newNrows, ncols: newNcols, xspacing, yspacing, xmargin, ymargin };
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_size_grid
	sizeGrid(): void {
		if (!this.realized) return;
		const oldNrows = this.nrows, oldNcols = this.ncols;
		const oldSize = gridLayoutBytes(oldNrows, oldNcols);
		const oldXmargin = this.xmargin, oldYmargin = this.ymargin, oldXspacing = this.xspacing, oldYspacing = this.yspacing;
		const newGridParams = this.buildGridParams(this.allocation);
		if (newGridParams === null) return;
		const gridChanged = oldNrows !== newGridParams.nrows || oldNcols !== newGridParams.ncols;
		const newSize = gridLayoutBytes(newGridParams.nrows, newGridParams.ncols);
		if (gridChanged || oldXmargin !== newGridParams.xmargin || oldYmargin !== newGridParams.ymargin
			|| oldXspacing !== newGridParams.xspacing || oldYspacing !== newGridParams.yspacing) {
			this.invalidateAll(false);
		}
		if (gridChanged) {
			this.emit('start-grid-resize', newGridParams.nrows, newGridParams.ncols);
			this.tempUnplaceItems();
		}
		this.nrows = newGridParams.nrows;
		this.ncols = newGridParams.ncols;
		this.xmargin = newGridParams.xmargin;
		this.ymargin = newGridParams.ymargin;
		this.xspacing = newGridParams.xspacing;
		this.yspacing = newGridParams.yspacing;
		if (this.gridLayout === null) {
			this.gridLayout = new Array<ViewItem | null>(newSize).fill(null);
		} else if (oldSize !== newSize) {
			// g_realloc keeps the old cells at their old indexes.
			const grown = new Array<ViewItem | null>(newSize).fill(null);
			for (let i = 0; i < Math.min(oldSize, newSize); i++) grown[i] = this.gridLayout[i] ?? null;
			this.gridLayout = grown;
		}
		if (gridChanged) {
			this.emit('end-grid-resize');
			this.placeItems();
		}
		this.emit('resize-event');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_queue_draw_item
	private queueDrawItem(item: ViewItem): boolean {
		if (item.iconSlotRegion.isEmpty()) return false;
		const slotRect = this.shiftToSlotArea(item, { x: 0, y: 0, width: this.slotSize, height: this.slotSize });
		const drawRegion = CairoRegion.createRectangle(slotRect ?? emptyRect());
		drawRegion.union(item.iconSlotRegion);
		this.backend.queueDrawRegion(drawRegion);
		return true;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_invalidate_item
	private invalidateItem(item: ViewItem, recalcExtents: boolean): void {
		if (!this.check(item !== null, 'item != NULL')) return;
		if (item.row >= 0 && item.row < this.nrows && item.col >= 0 && item.col < this.ncols) {
			if (!this.queueDrawItem(item)) recalcExtents = true;
			if (recalcExtents) {
				this.updateItemExtents(item);
				this.queueDrawItem(item);
			}
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_invalidate_item_text
	private invalidateItemText(item: ViewItem): void {
		if (item.textExtents.width > 0 && item.textExtents.height > 0) {
			const textSlotExtents = this.shiftToSlotArea(item, item.textExtents);
			if (textSlotExtents !== null) {
				this.backend.queueDrawArea(textSlotExtents.x, textSlotExtents.y, textSlotExtents.width, textSlotExtents.height);
			}
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_select_item_internal
	private selectItemInternal(item: ViewItem, emitSignal: boolean): boolean {
		if (!item.selected && item.placed) {
			if (this.selMode === 'single') this.unselectAll();
			item.selected = true;
			this.selectedItems.unshift(item);
			this.invalidateItem(item, true);
			if (emitSignal) this.emit('icon-selection-changed');
			return true;
		}
		return false;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unselect_item_internal
	private unselectItemInternal(item: ViewItem, emitSignal: boolean): void {
		if (item.selected) {
			item.selected = false;
			this.selectedItems = this.selectedItems.filter(selected => selected !== item);
			this.invalidateItem(item, true);
			if (emitSignal) this.emit('icon-selection-changed');
		}
	}

	private nextPos(row: number, col: number): { row: number; col: number } | null {
		return nextPos(this, row, col, message => this.warning(message));
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_next_free_grid_position_for_grid
	private getNextFreeGridPositionForGrid(gridLayout: Array<ViewItem | null> | null, row: number, col: number): { row: number; col: number } | null {
		if (!this.check(gridLayout !== null, 'grid_layout != NULL') || gridLayout === null) return null;
		if (!this.check(row >= -1 && row < this.nrows, 'row >= -1 && row < icon_view->nrows')) return null;
		if (!this.check(col >= -1 && col < this.ncols, 'col >= -1 && col < icon_view->ncols')) return null;
		let cur = this.nextPos(row, col);
		while (cur !== null) {
			if (this.itemInGridSlot(gridLayout, cur.row, cur.col) === null) return cur;
			cur = this.nextPos(cur.row, cur.col);
		}
		return null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_next_free_grid_position
	getNextFreeGridPosition(row: number, col: number): { row: number; col: number } | null {
		return this.getNextFreeGridPositionForGrid(this.gridLayout, row, col);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_item_in_grid_slot
	private itemInGridSlot(gridLayout: Array<ViewItem | null> | null, row: number, col: number): ViewItem | null {
		if (!this.check(gridLayout !== null, 'grid_layout != NULL') || gridLayout === null) return null;
		if (!this.check(row >= 0 && row < this.nrows, 'row >= 0 && row < icon_view->nrows')) return null;
		if (!this.check(col >= 0 && col < this.ncols, 'col >= 0 && col < icon_view->ncols')) return null;
		return gridLayout[col * this.nrows + row] ?? null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_item_in_slot
	itemInSlot(row: number, col: number): ViewItem | null {
		return this.itemInGridSlot(this.gridLayout, row, col);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_populate_items
	// Upstream reads the row and col columns here and drops them; the read
	// has no effect, so it is left out.
	private populateItems(): void {
		if (!this.check(this.model !== null, 'icon_view->model != NULL') || this.model === null) return;
		if (!this.check(this.items.length === 0, 'icon_view->items == NULL')) return;
		for (let index = 0; index < this.model.length; index++) {
			const iter = this.model.iterAt(index)!;
			const item = viewItemNew(this.model, iter, message => this.warning(message));
			if (item !== null) this.items.splice(index, 0, item);
		}
		this.placeItems();
	}

	private modelSignals: number[] = [];

	// xfdesktop-icon-view.c xfdesktop_icon_view_connect_model_signals
	private connectModelSignals(): void {
		const model = this.model!;
		this.modelSignals = [
			model.connect('row-inserted', (_model, index: number, key: string) => this.modelRowInserted(index, key)),
			model.connect('row-changed', (_model, index: number, key: string) => this.modelRowChanged(index, key)),
			model.connect('row-deleted', (_model, index: number) => this.modelRowDeleted(index)),
		];
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_disconnect_model_signals
	private disconnectModelSignals(): void {
		if (!this.check(this.model !== null, 'icon_view->model != NULL') || this.model === null) return;
		for (const id of this.modelSignals.splice(0)) this.model.disconnect(id);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_model_row_inserted
	private modelRowInserted(idx: number, iter: string): void {
		const item = viewItemNew(this.model!, iter, message => this.warning(message));
		if (item === null) return;
		this.items.splice(idx, 0, item);
		this.placeItem(item, true);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_model_row_changed
	private modelRowChanged(index: number, iter: string): void {
		const item = this.items[index];
		if (item === undefined) return;
		if (item.pixbufSurface !== null) item.pixbufSurface = null;
		this.invalidateItem(item, true);
		if (item.placed && this.rowColumn !== -1 && this.colColumn !== -1) {
			const row = Math.trunc(Number(this.model!.get(iter, this.rowColumn)));
			const col = Math.trunc(Number(this.model!.get(iter, this.colColumn)));
			if (row !== item.row || col !== item.col) {
				this.unplaceItem(item);
				this.placeItem(item, true);
			}
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_model_row_deleted
	private modelRowDeleted(index: number): void {
		const item = this.items[index];
		if (item === undefined) return;
		if (item.placed) this.unplaceItem(item);
		this.items.splice(index, 1);
		viewItemFree(item);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_clear_grid_layout
	private clearGridLayout(): void {
		const size = gridLayoutBytes(this.nrows, this.ncols);
		if (size > 0 && this.gridLayout !== null) this.gridLayout.fill(null);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_items_free
	private itemsFree(): void {
		this.clearGridLayout();
		this.itemUnderPointer = null;
		this.cursor = null;
		this.firstClickedItem = null;
		this.selectedItems = [];
		for (const item of this.items) viewItemFree(item);
		this.items = [];
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_validate_column_type
	private validateColumnType(model: XfdesktopIconViewListModel, column: number, requiredType: ModelColumnType, propertyName: string): boolean {
		if (column === -1) return true;
		const modelColType = model.getColumnType(column);
		if (modelColType !== requiredType) {
			this.warning('XfdesktopIconView requires ' + propertyName + ' to be of type ' + columnTypeNames[requiredType] + ', but got ' + columnTypeNames[modelColType]);
			return false;
		}
		return true;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_model
	setModel(model: XfdesktopIconViewListModel | null): void {
		if (model === this.model) return;
		if (model !== null) {
			if (!this.validateColumnType(model, this.pixbufColumn, 'icon', 'pixbuf-column')
				|| !this.validateColumnType(model, this.textColumn, 'string', 'text-column')
				|| !this.validateColumnType(model, this.searchColumn, 'string', 'search-column')
				|| !this.validateColumnType(model, this.tooltipIconColumn, 'icon', 'tooltip-icon-column')
				|| !this.validateColumnType(model, this.tooltipTextColumn, 'string', 'tooltip-text-column')
				|| !this.validateColumnType(model, this.rowColumn, 'int', 'row-column')
				|| !this.validateColumnType(model, this.colColumn, 'int', 'col-column')) return;
		}
		if (this.model !== null) {
			if (this.realized) this.invalidateAll(false);
			this.disconnectModelSignals();
			this.itemsFree();
			this.model = null;
		}
		if (model !== null) {
			this.model = model;
			this.connectModelSignals();
			this.populateItems();
		}
		this.notify('model');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_model
	getModel(): XfdesktopIconViewListModel | null {
		return this.model;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_column
	private setColumn(column: number, field: 'pixbufColumn' | 'iconOpacityColumn' | 'textColumn' | 'searchColumn'
		| 'sortPriorityColumn' | 'tooltipIconColumn' | 'tooltipTextColumn' | 'rowColumn' | 'colColumn',
	requiredType: ModelColumnType, propertyName: string): boolean {
		if (!this.check(column >= -1, 'column >= -1')) return false;
		if (this[field] === column) return false;
		if (this.model !== null && !this.validateColumnType(this.model, column, requiredType, propertyName)) return false;
		this[field] = column;
		this.notify(propertyName);
		return true;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_pixbuf_column
	setPixbufColumn(column: number): void {
		this.freezeNotify();
		if (this.setColumn(column, 'pixbufColumn', 'icon', 'pixbuf-column')) this.invalidateAll(true);
		this.thawNotify();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_icon_opacity_column
	setIconOpacityColumn(column: number): void {
		this.freezeNotify();
		if (this.setColumn(column, 'iconOpacityColumn', 'double', 'icon-opacity-column')) this.invalidateAll(true);
		this.thawNotify();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_text_column
	setTextColumn(column: number): void {
		this.freezeNotify();
		if (this.setColumn(column, 'textColumn', 'string', 'text-column')) this.invalidateAll(true);
		this.thawNotify();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_search_column
	setSearchColumn(column: number): void {
		this.setColumn(column, 'searchColumn', 'string', 'search-column');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_sort_priority_column
	setSortPriorityColumn(column: number): void {
		this.setColumn(column, 'sortPriorityColumn', 'int', 'sort-priority-column');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_tooltip_icon_column
	setTooltipIconColumn(column: number): void {
		this.setColumn(column, 'tooltipIconColumn', 'icon', 'tooltip-icon-column');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_tooltip_text_column
	setTooltipTextColumn(column: number): void {
		this.setColumn(column, 'tooltipTextColumn', 'string', 'tooltip-text-column');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_row_column
	setRowColumn(column: number): void {
		this.setColumn(column, 'rowColumn', 'int', 'row-column');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_col_column
	setColColumn(column: number): void {
		this.setColumn(column, 'colColumn', 'int', 'col-column');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_selection_mode
	setSelectionMode(mode: GtkSelectionMode): void {
		let newMode: GtkSelectionMode = 'single';
		switch (mode) {
			case 'none':
				this.warning('GTK_SELECTION_NONE is not implemented for XfdesktopIconView.  Falling back to GTK_SELECTION_SINGLE.');
			// fall through
			case 'single':
				newMode = 'single';
				this.allowRubberBanding = false;
				if (this.selectedItems.length) {
					for (const item of this.selectedItems.slice(1)) this.unselectItemInternal(item, false);
					this.emit('icon-selection-changed');
				}
				break;
			case 'browse':
				this.warning('GTK_SELECTION_BROWSE is not implemented for XfdesktopIconView.  Falling back to GTK_SELECTION_MULTIPLE.');
			// fall through
			default:
				newMode = 'multiple';
				this.allowRubberBanding = true;
				break;
		}
		// Upstream stores the requested mode, not the fallback; kept.
		if (newMode !== this.selMode) this.selMode = mode;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_selection_mode
	getSelectionMode(): GtkSelectionMode {
		return this.selMode;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_enable_drag_source
	enableDragSource(startButtonMask: number, targets: readonly GtkTargetEntry[] | null, actions: number): void {
		this.sourceTargets = gtkTargetListWithTable(targets, iconViewTargets);
		this.backend.dragSourceSet(GdkDragActionMask.Move | actions);
		this.foreignSourceActions = actions;
		this.foreignSourceMask = startButtonMask;
		this.dragSourceSet = true;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_enable_drag_dest
	enableDragDest(targets: readonly GtkTargetEntry[] | null, actions: number): void {
		this.destTargets = gtkTargetListWithTable(targets, iconViewTargets);
		this.backend.dragDestSet(GdkDragActionMask.Move | actions, this.destTargets);
		this.foreignDestActions = actions;
		this.dragDestSet = true;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unset_drag_source
	unsetDragSource(): void {
		if (this.dragSourceSet) {
			this.sourceTargets = gtkTargetListWithTable(null, iconViewTargets);
			this.backend.dragSourceSet(GdkDragActionMask.Move);
			this.dragSourceSet = false;
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unset_drag_dest
	// gtk_drag_dest_set(widget, 0, NULL, 0, MOVE) leaves no target list, so
	// the widget's drag dest finds no target; destTargets keeps the internal
	// table for the class handlers, as upstream.
	unsetDragDest(): void {
		if (this.dragDestSet) {
			this.destTargets = gtkTargetListWithTable(null, iconViewTargets);
			this.backend.dragDestSet(GdkDragActionMask.Move, null);
			this.dragDestSet = false;
		}
	}

	/** gtk_drag_dest_unset on the widget. */
	gtkDragDestUnset(): void {
		this.backend.dragDestUnset();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_draw_highlight
	drawHighlight(row: number, col: number): void {
		if (!this.check(row >= 0 && row < this.nrows, 'row >= 0 && row < icon_view->nrows')) return;
		if (!this.check(col >= 0 && col < this.ncols, 'col >= 0 && col < icon_view->ncols')) return;
		if (row !== this.highlightRow || col !== this.highlightCol) {
			this.unsetHighlight();
			const coords = this.slotCoordsToWidgetCoords(row, col);
			if (coords !== null) {
				this.highlightRow = row;
				this.highlightCol = col;
				this.backend.queueDrawArea(coords.x, coords.y, this.slotSize, this.slotSize);
			}
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unset_highlight
	unsetHighlight(): void {
		if (this.highlightRow !== -1 && this.highlightCol !== -1) {
			const row = this.highlightRow, col = this.highlightCol;
			this.highlightRow = -1;
			this.highlightCol = -1;
			const coords = this.slotCoordsToWidgetCoords(row, col);
			if (coords !== null) this.backend.queueDrawArea(coords.x, coords.y, this.slotSize, this.slotSize);
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_drag_dest_targets
	getDragDestTargets(): readonly GtkTargetEntry[] {
		return this.destTargets;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_widget_coords_to_item_internal
	private widgetCoordsToItemInternal(wx: number, wy: number): ViewItem | null {
		const slot = this.widgetCoordsToSlotCoords(wx, wy);
		return slot !== null ? this.itemInSlot(slot.row, slot.col) : null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_widget_coords_to_item
	widgetCoordsToItem(wx: number, wy: number): string | null {
		if (!this.check(this.model !== null, 'icon_view->model != NULL') || this.model === null) return null;
		const item = this.widgetCoordsToItemInternal(wx, wy);
		return item !== null ? viewItemGetIter(item, this.model) : null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_widget_coords_to_slot_coords
	widgetCoordsToSlotCoords(wx: number, wy: number): { row: number; col: number } | null {
		const row = Math.trunc((Math.trunc(wy) - this.ymargin) / (this.slotSize + this.yspacing));
		const col = Math.trunc((Math.trunc(wx) - this.xmargin) / (this.slotSize + this.xspacing));
		if (row >= 0 && row < this.nrows && col >= 0 && col < this.ncols) return { row: row || 0, col: col || 0 };
		return null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_slot_coords_to_widget_coords
	slotCoordsToWidgetCoords(row: number, col: number): { x: number; y: number } | null {
		if (!this.check(row >= 0, 'row >= 0') || !this.check(col >= 0, 'col >= 0')) return null;
		if (row < this.nrows && col < this.ncols) {
			return {
				x: Math.trunc(this.xmargin + col * this.slotSize + col * this.xspacing),
				y: Math.trunc(this.ymargin + row * this.slotSize + row * this.yspacing),
			};
		}
		return null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_cursor
	getCursor(): { key: string; row: number; col: number } | null {
		if (this.cursor === null || this.model === null) return null;
		const iter = viewItemGetIter(this.cursor, this.model);
		if (iter === null) return null;
		return { key: iter, row: this.cursor.row, col: this.cursor.col };
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_selected_items
	// Paths in selected_items order (newest selection first), as keys.
	getSelectedItems(): string[] {
		const paths: string[] = [];
		if (this.model === null) return paths;
		for (const item of this.selectedItems) {
			if (viewItemGetPath(item, this.model) !== null && item.ref !== null) paths.push(item.ref);
		}
		return paths;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_find_item
	private findItem(iter: string): ViewItem | null {
		if (!this.check(this.model !== null, 'icon_view->model != NULL') || this.model === null) return null;
		const path = this.model.getPath(iter);
		return path >= 0 ? this.items[path] ?? null : null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_select_item
	selectItem(iter: string): void {
		if (!this.check(this.model !== null, 'icon_view->model != NULL')) return;
		const item = this.findItem(iter);
		if (item !== null && !item.selected) this.selectItemInternal(item, true);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_toggle_cursor
	toggleCursor(): void {
		if (this.cursor !== null) {
			if (this.cursor.selected) this.unselectItemInternal(this.cursor, true);
			else this.selectItemInternal(this.cursor, true);
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_select_all
	selectAll(): void {
		let selectedSomething = false;
		if (this.selMode === 'multiple') {
			for (const item of this.items) selectedSomething = this.selectItemInternal(item, false) || selectedSomething;
			if (selectedSomething) this.emit('icon-selection-changed');
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unselect_item
	unselectItem(iter: string): void {
		if (!this.check(this.model !== null, 'icon_view->model != NULL')) return;
		const item = this.findItem(iter);
		if (item !== null && item.selected) this.unselectItemInternal(item, true);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unselect_all
	unselectAll(): void {
		let unselectedSomething = false;
		for (const item of this.items) {
			if (item.selected) {
				this.unselectItemInternal(item, false);
				unselectedSomething = true;
			}
		}
		if (unselectedSomething) this.emit('icon-selection-changed');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_item_sensitive
	setItemSensitive(iter: string, sensitive: boolean): void {
		const item = this.findItem(iter);
		if (item !== null && item.sensitive !== sensitive) {
			item.sensitive = sensitive;
			this.invalidateItem(item, false);
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_icon_size
	setIconSize(iconSize: number): void {
		if (iconSize === this.iconSize) return;
		this.iconSize = iconSize;
		this.invalidatePixbufCache();
		this.sizeGrid();
		this.freezeNotify();
		this.notify('icon-size');
		this.notify('icon-width');
		this.notify('icon-height');
		this.thawNotify();
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_icon_size
	getIconSize(): number {
		return this.iconSize;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_font_size
	setFontSize(fontSizePoints: number): void {
		if (fontSizePoints === this.fontSize) return;
		this.fontSize = fontSizePoints;
		this.textRenderer.setProperty('size-points', fontSizePoints);
		if (this.fontSizeSet && this.realized) {
			this.sizeGrid();
			this.invalidateAll(true);
		}
		this.notify('icon-font-size');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_font_size
	getFontSize(): number {
		return this.fontSize;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_use_font_size
	setUseFontSize(useFontSize: boolean): void {
		if (useFontSize === this.fontSizeSet) return;
		this.fontSizeSet = useFontSize;
		this.textRenderer.setProperty('size-points-set', useFontSize);
		if (this.realized) {
			this.sizeGrid();
			this.invalidateAll(true);
		}
		this.notify('icon-font-size-set');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_center_text
	setCenterText(centerText: boolean): void {
		if (centerText === this.centerText) return;
		this.centerText = centerText;
		this.textRenderer.set({
			alignment: centerText ? 'center' : (this.backend.getDirection() === 'rtl' ? 'right' : 'left'),
			'align-set': true,
		});
		if (this.realized) this.invalidateAll(true);
		this.notify('icon-center-text');
	}

	// xfdesktop-icon-view.c insert_icon_label_fg_color_attrs
	private insertIconLabelFgColorAttrs(): void {
		const attrs = this.textRenderer.getAttributes() ?? {};
		attrs.foreground = [
			roundChannel(this.labelFgColor[0], 65535), roundChannel(this.labelFgColor[1], 65535), roundChannel(this.labelFgColor[2], 65535),
		];
		attrs.foregroundAlpha = roundChannel(this.labelFgColor[3], 65535);
		this.textRenderer.setProperty('attributes', attrs);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_icon_label_fg_color
	setIconLabelFgColor(color: Rgba): void {
		if (!this.check(Array.isArray(color) && color.length === 4, 'color != NULL')) return;
		if (color[0] !== this.labelFgColor[0] || color[1] !== this.labelFgColor[1]
			|| color[2] !== this.labelFgColor[2] || color[3] !== this.labelFgColor[3]) {
			this.labelFgColor = [color[0], color[1], color[2], color[3]];
			if (this.labelFgColorSet) {
				this.insertIconLabelFgColorAttrs();
				for (const item of this.items) this.invalidateItemText(item);
			}
			this.notify('icon-label-fg-color');
		}
	}

	// xfdesktop-icon-view.c remove_fg_color_attrs
	private static removeFgColorAttrs(attrs: { foreground?: unknown; foregroundAlpha?: unknown }): void {
		delete attrs.foreground;
		delete attrs.foregroundAlpha;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_use_icon_label_fg_color
	setUseIconLabelFgColor(use: boolean): void {
		if (use !== this.labelFgColorSet) {
			this.labelFgColorSet = !!use;
			if (this.labelFgColorSet) {
				this.insertIconLabelFgColorAttrs();
			} else {
				const attrs = this.textRenderer.getAttributes();
				if (attrs !== null) {
					XfdesktopIconView.removeFgColorAttrs(attrs);
					this.textRenderer.setProperty('attributes', attrs);
				}
			}
			for (const item of this.items) this.invalidateItemText(item);
			this.notify('icon-label-fg-color-set');
		}
	}

	// xfdesktop-icon-view.c remove_label_bg_style_provider
	private removeLabelBgStyleProvider(): void {
		if (this.labelBgColorProvider !== null) {
			this.backend.setLabelBgCss(null);
			this.labelBgColorProvider = null;
		}
	}

	// xfdesktop-icon-view.c add_label_bg_style_provider
	private addLabelBgStyleProvider(): void {
		const alpha = gAsciiDtostr(Math.max(0.0, Math.min(1.0, this.labelBgColor[3])));
		const cssData = 'XfdesktopIconView.view.label {    background-color: rgba('
			+ roundChannel(this.labelBgColor[0], 255) + ', ' + roundChannel(this.labelBgColor[1], 255) + ', '
			+ roundChannel(this.labelBgColor[2], 255) + ', ' + alpha + ');}';
		this.labelBgColorProvider = cssData;
		this.backend.setLabelBgCss(cssData);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_icon_label_bg_color
	setIconLabelBgColor(color: Rgba): void {
		if (!this.check(Array.isArray(color) && color.length === 4, 'color != NULL')) return;
		if (color[0] !== this.labelBgColor[0] || color[1] !== this.labelBgColor[1]
			|| color[2] !== this.labelBgColor[2] || color[3] !== this.labelBgColor[3]) {
			this.labelBgColor = [color[0], color[1], color[2], color[3]];
			if (this.labelBgColorSet) {
				this.removeLabelBgStyleProvider();
				this.addLabelBgStyleProvider();
			}
			for (const item of this.items) this.invalidateItemText(item);
			this.notify('icon-label-bg-color');
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_use_icon_label_bg_color
	setUseIconLabelBgColor(use: boolean): void {
		if (use !== this.labelBgColorSet) {
			this.labelBgColorSet = !!use;
			if (this.labelBgColorSet) this.addLabelBgStyleProvider();
			else this.removeLabelBgStyleProvider();
			for (const item of this.items) this.invalidateItemText(item);
			this.notify('icon-label-bg-color-set');
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_single_click
	getSingleClick(): boolean {
		return this.singleClick;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_single_click
	setSingleClick(singleClick: boolean): void {
		if (singleClick === this.singleClick) return;
		this.singleClick = singleClick;
		this.textRenderer.setProperty('underline-when-prelit', this.singleClick && this.singleClickUnderlineHover);
		if (this.realized) for (const item of [...this.selectedItems]) this.invalidateItem(item, true);
		this.notify('single-click');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_single_click_underline_hover
	setSingleClickUnderlineHover(singleClickUnderlineHover: boolean): void {
		if (singleClickUnderlineHover !== this.singleClickUnderlineHover) {
			this.singleClickUnderlineHover = singleClickUnderlineHover;
			this.textRenderer.setProperty('underline-when-prelit', this.singleClick && this.singleClickUnderlineHover);
			if (this.realized && this.itemUnderPointer !== null) {
				const item = this.itemUnderPointer;
				this.backend.queueDrawArea(item.textExtents.x, item.textExtents.y, item.textExtents.width, item.textExtents.height);
			}
			this.notify('single-click-underline-hover');
		}
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_gravity
	setGravity(gravity: number): void {
		if (gravity === this.gravity) return;
		this.gravity = gravity;
		this.notify('gravity');
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_show_tooltips
	// The has-tooltip binding follows in the same notify.
	setShowTooltips(showTooltips: boolean): void {
		if (showTooltips === this.showTooltips) return;
		this.showTooltips = showTooltips;
		this.notify('show-tooltips');
		this.hasTooltip = showTooltips;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_tooltip_icon_size
	getTooltipIconSize(): number {
		if (this.tooltipIconSizeXfconf > 0) return this.tooltipIconSizeXfconf;
		if (this.tooltipIconSizeStyle > 0) return this.tooltipIconSizeStyle;
		return DEFAULT_TOOLTIP_ICON_SIZE;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_grid_geometry_for_metrics
	gridGeometryForMetrics(totalWorkarea: Rectangle, monitorWorkarea: Rectangle): { firstRow: number; firstCol: number; lastRow: number; lastCol: number } | null {
		this.styleUpdated();
		const gridParams = this.buildGridParams(totalWorkarea);
		if (gridParams === null) return null;
		const xleftoff = monitorWorkarea.x === totalWorkarea.x ? gridParams.xmargin : 0;
		const ytopoff = monitorWorkarea.y === totalWorkarea.y ? gridParams.ymargin : 0;
		const first = this.findSlotForCoords(gridParams, monitorWorkarea.x + xleftoff, monitorWorkarea.y + ytopoff);
		const xrightoff = monitorWorkarea.x + monitorWorkarea.width === totalWorkarea.x + totalWorkarea.width ? gridParams.xmargin : 0;
		const ybottomoff = monitorWorkarea.y + monitorWorkarea.height === totalWorkarea.y + totalWorkarea.height ? gridParams.ymargin : 0;
		// + 1 because SLOT_SIZE is fractional: round up into the last slot.
		const xlast = Math.trunc(monitorWorkarea.x + monitorWorkarea.width - xrightoff - this.slotSize + 1);
		const ylast = Math.trunc(monitorWorkarea.y + monitorWorkarea.height - ybottomoff - this.slotSize + 1);
		const last = this.findSlotForCoords(gridParams, xlast, ylast);
		const ok = first.row >= 0 && first.row < gridParams.nrows && first.col >= 0 && first.col < gridParams.ncols
			&& last.row >= 0 && last.row < gridParams.nrows && last.col >= 0 && last.col < gridParams.ncols
			&& first.row <= last.row && first.col <= last.col;
		return ok ? { firstRow: first.row, firstCol: first.col, lastRow: last.row, lastCol: last.col } : null;
	}

	// xfdesktop-icon-view.c find_slot_for_coords
	private findSlotForCoords(gridParams: GridParams, x: number, y: number): { row: number; col: number } {
		return {
			row: Math.trunc((y - gridParams.ymargin) / (this.slotSize + gridParams.yspacing)) || 0,
			col: Math.trunc((x - gridParams.xmargin) / (this.slotSize + gridParams.xspacing)) || 0,
		};
	}
}

// xfdesktop-icon-view.c next_pos
// Shared with the worker-side proxy, which answers
// get_next_free_grid_position from the mirrored grid.
export function nextPos(grid: { gravity: number; nrows: number; ncols: number }, row: number, col: number,
	warning: (message: string) => void = () => undefined): { row: number; col: number } | null {
	if (!gReturnIfFail(warning, (row === -1 && col === -1) || (row !== -1 && col !== -1), '(row == -1 && col == -1) || (row != -1 && col != -1)')) return null;
	const gravity = grid.gravity;
	if (row === -1 && col === -1) {
		return {
			row: (gravity & XfdesktopIconViewGravityFlags.Bottom) !== 0 ? grid.nrows - 1 : 0,
			col: (gravity & XfdesktopIconViewGravityFlags.Right) !== 0 ? grid.ncols - 1 : 0,
		};
	}
	if ((gravity & XfdesktopIconViewGravityFlags.Horizontal) !== 0) {
		col += (gravity & XfdesktopIconViewGravityFlags.Right) !== 0 ? -1 : 1;
		if (col < 0 || col >= grid.ncols) {
			col = col < 0 ? grid.ncols - 1 : 0;
			if ((gravity & XfdesktopIconViewGravityFlags.Bottom) !== 0) {
				row -= 1;
				if (row < 0) return null;
			} else {
				row += 1;
				if (row >= grid.nrows) return null;
			}
		}
		return { row, col };
	}
	row += (gravity & XfdesktopIconViewGravityFlags.Bottom) !== 0 ? -1 : 1;
	if (row < 0 || row >= grid.nrows) {
		row = row < 0 ? grid.nrows - 1 : 0;
		if ((gravity & XfdesktopIconViewGravityFlags.Right) !== 0) {
			col -= 1;
			if (col < 0) return null;
		} else {
			col += 1;
			if (col >= grid.ncols) return null;
		}
	}
	return { row, col };
}

// xfdesktop-icon-view.c grid_layout_bytes, as a cell count.
function gridLayoutBytes(nrows: number, ncols: number): number {
	if (nrows <= 0 || ncols <= 0) return 0;
	return nrows * ncols;
}

// libxfce4ui xfce_gdk_pixbuf_scale_down: the size it returns.
export function xfceGdkPixbufScaleDown(source: { width: number; height: number }, preserveAspectRatio: boolean,
	destWidth: number, destHeight: number): { width: number; height: number } {
	// The gint parameters truncate the fractional ICON_WIDTH.
	let width = Math.trunc(destWidth), height = Math.trunc(destHeight);
	if (source.width <= width && source.height <= height) return { ...source };
	if (preserveAspectRatio) {
		const wratio = source.width / width;
		const hratio = source.height / height;
		if (hratio > wratio) width = rint(source.width / hratio);
		else height = rint(source.height / wratio);
	}
	return { width: Math.max(width, 1), height: Math.max(height, 1) };
}

// rint: round half to even.
function rint(value: number): number {
	const floor = Math.floor(value);
	const diff = value - floor;
	if (diff > 0.5) return floor + 1;
	if (diff < 0.5) return floor;
	return floor % 2 === 0 ? floor : floor + 1;
}

// xfdesktop-icon-view.c xfdesktop_icon_view_new
// xfdesktop-icon-view.c xfdesktop_icon_view_new_with_model
export function xfdesktopIconViewNew(backend: XfdesktopIconViewBackend, id?: string, model?: XfdesktopIconViewListModel): XfdesktopIconView {
	return new XfdesktopIconView({ backend, id, properties: model ? { model } : {} });
}

// xfdesktop-icon-view.c xfdesktop_check_icon_clicked
function xfdesktopCheckIconClicked(item: ViewItem, evt: { x: number; y: number }): number {
	return item.iconSlotRegion.containsPoint(evt.x, evt.y) ? 0 : 1;
}
