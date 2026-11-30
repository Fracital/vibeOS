// xfdesktop src/xfdesktop-icon-view.c, 37729c47: the worker half.
// SPDX-License-Identifier: GPL-2.0-or-later
// XfdesktopIconViewProxy implements XfdesktopIconViewHandle for the managers.
// It owns what upstream's constructed binds to xfconf (the view has no
// xfconf), forwards properties, model rows and calls to the view-side
// widget, keeps the state the view mirrors back so the getters stay
// synchronous, and re-emits the widget's signals as GObject signals.
import { GObject } from '../../vgtk/object.ts';
import type { XfconfChannel } from '../../vgtk/platform/index.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbind } from './common/xfconf-binding.ts';
import {
	XfdesktopIconView, settingBindings, propertyRanges, nextPos, DESKTOP_ICONS_TOOLTIP_SIZE_PROP,
	DEFAULT_ICON_SIZE, DEFAULT_ICON_FONT_SIZE, DEFAULT_ICON_FONT_SIZE_SET, DEFAULT_ICON_CENTER_TEXT,
	DEFAULT_SHOW_TOOLTIPS, DEFAULT_SINGLE_CLICK, DEFAULT_SINGLE_CLICK_ULINE, DEFAULT_GRAVITY,
	DEFAULT_TOOLTIP_ICON_SIZE, type XfdesktopIconViewBackend, type IconViewTooltip,
} from './xfdesktop-icon-view.ts';
import { fixedPitchMeasurer } from './xfdesktop-cell-renderer-icon-label.ts';
import {
	gtkSelectionDataNew, gtkTargetListWithTable, iconViewTargets,
	type GtkSelectionData, type GtkSelectionMode, type GtkSortType, type GtkTargetEntry, type Rect, type Rgba,
	type XfdesktopDragContextData, type XfdesktopIconViewDragContext, type XfdesktopIconViewGravity,
	type XfdesktopIconViewGridGeometry, type XfdesktopIconViewHandle, type XfdesktopIconViewModelSource,
} from './xfdesktop-icon-view-handle.ts';
import type {
	IconViewCall, IconViewDragOp, IconViewForwardedProperty, IconViewMirrorState, IconViewToView, IconViewToWorker,
} from './icon-view-messages.ts';

const registry = new Map<string, XfdesktopIconViewProxy>();
let nextId = 1;

const forwarded: readonly IconViewForwardedProperty[] = [
	'pixbuf-column', 'icon-opacity-column', 'text-column', 'search-column', 'sort-priority-column',
	'tooltip-icon-column', 'tooltip-text-column', 'row-column', 'col-column',
	'icon-size', 'icon-font-size', 'icon-font-size-set', 'icon-center-text',
	'icon-label-fg-color', 'icon-label-fg-color-set', 'icon-label-bg-color', 'icon-label-bg-color-set',
	'single-click', 'single-click-underline-hover', 'gravity', 'show-tooltips',
];

// xfdesktop_icon_view_init and the G_PARAM_CONSTRUCT defaults.
const propertyDefaults: Record<IconViewForwardedProperty, unknown> = {
	'pixbuf-column': -1, 'icon-opacity-column': -1, 'text-column': -1, 'search-column': -1,
	'sort-priority-column': -1, 'tooltip-icon-column': -1, 'tooltip-text-column': -1, 'row-column': -1, 'col-column': -1,
	'icon-size': DEFAULT_ICON_SIZE, 'icon-font-size': DEFAULT_ICON_FONT_SIZE, 'icon-font-size-set': DEFAULT_ICON_FONT_SIZE_SET,
	'icon-center-text': DEFAULT_ICON_CENTER_TEXT, 'icon-label-fg-color': [1, 1, 1, 1], 'icon-label-fg-color-set': false,
	'icon-label-bg-color': [0, 0, 0, 0.5], 'icon-label-bg-color-set': false, 'single-click': DEFAULT_SINGLE_CLICK,
	'single-click-underline-hover': DEFAULT_SINGLE_CLICK_ULINE, gravity: DEFAULT_GRAVITY, 'show-tooltips': DEFAULT_SHOW_TOOLTIPS,
};

function emptyState(): IconViewMirrorState {
	return {
		revision: 0, nrows: 0, ncols: 0, xmargin: 0, ymargin: 0, xspacing: 0, yspacing: 0, slotSize: 0,
		gravity: DEFAULT_GRAVITY, selectionMode: 'none', items: [], selected: [], cursor: null,
		style: { cellSpacing: 2, cellPadding: 6, cellTextWidthProportion: 1.9, labelRadius: 4, tooltipSize: DEFAULT_TOOLTIP_ICON_SIZE },
	};
}

export interface XfdesktopIconViewProxyProperties {
	monitorId: string;
	/** XfconfChannel "xfce4-desktop", construct only, as upstream's channel. */
	channel: XfconfChannel;
	/** Posts ICON_VIEW_MESSAGE payloads to the view. */
	send(message: IconViewToView): void;
	/** g_object_new properties, applied before construction ends. */
	properties?: Partial<Record<IconViewForwardedProperty, unknown>>;
}

export class XfdesktopIconViewProxy extends GObject implements XfdesktopIconViewHandle {
	readonly id: string;
	readonly monitorId: string;
	private readonly channel: XfconfChannel;
	private readonly post: (message: IconViewToView) => void;
	private readonly bindings: number[] = [];
	private tooltipSignal = 0;
	private model: XfdesktopIconViewModelSource | null = null;
	private modelSignals: number[] = [];
	/** The model keys in the order the view's model holds them. */
	private keys: string[] = [];
	private state = emptyState();
	private selectionMode: GtkSelectionMode = 'none';
	private destTargets: GtkTargetEntry[] = gtkTargetListWithTable(null, iconViewTargets);
	private showIconsOnPrimary = false;
	private destroyed = false;

	// xfdesktop-icon-view.c xfdesktop_icon_view_constructed (worker half):
	// the xfconf_g_property_bind loop over setting_bindings and the
	// tooltip-size read and watch. The view runs the widget half.
	constructor(properties: XfdesktopIconViewProxyProperties) {
		super({ ...propertyDefaults });
		this.id = 'icon-view-' + nextId++;
		this.monitorId = properties.monitorId;
		this.channel = properties.channel;
		this.post = properties.send;
		for (const [name, value] of Object.entries(properties.properties ?? {})) this.setProperty(name, value);
		const initial: Partial<Record<IconViewForwardedProperty, unknown>> = {};
		for (const name of forwarded) initial[name] = super.getProperty(name);
		registry.set(this.id, this);
		this.post({ kind: 'new', id: this.id, monitorId: this.monitorId, properties: initial });
		const tooltipSize = this.channel.getCached<unknown>(DESKTOP_ICONS_TOOLTIP_SIZE_PROP, 0);
		this.call({ method: 'setTooltipIconSizeXfconf', value: typeof tooltipSize === 'number' ? tooltipSize : 0 });
		// xfdesktop_icon_view_xfconf_tooltip_icon_size_changed runs in the view.
		this.tooltipSignal = this.channel.connect('property-changed::' + DESKTOP_ICONS_TOOLTIP_SIZE_PROP, (_channel, _path, value) => {
			this.call({ method: 'setTooltipIconSizeXfconf', value: typeof value === 'number' ? value : 0 });
		});
		for (const binding of settingBindings) {
			this.bindings.push(xfconfGPropertyBind(this.channel, binding.setting, binding.type, this, binding.property));
		}
	}

	/** The proxy for a view id, for icon-moved and drags across views. */
	static lookup(id: string | null): XfdesktopIconViewProxy | null {
		return id === null ? null : registry.get(id) ?? null;
	}

	private send(message: IconViewToView): void {
		if (!this.destroyed) this.post(message);
	}

	private call(call: IconViewCall): void {
		this.send({ kind: 'call', id: this.id, call });
	}

	// set_property's g_param_value_validate, then the forward.
	override setProperty(name: string, value: unknown): void {
		const range = propertyRanges[name];
		if (range && (typeof value !== 'number' || value < range[0] || value > range[1])) return;
		super.setProperty(name, Array.isArray(value) ? [...value] : value);
	}

	protected override propertyChanged(name: string, value: unknown): void {
		if ((forwarded as readonly string[]).includes(name)) {
			this.send({ kind: 'set-property', id: this.id, name: name as IconViewForwardedProperty, value });
		}
	}

	/** Applies one view message (ICON_VIEW_MESSAGE payload) for this proxy. */
	static receive(message: IconViewToWorker): void {
		registry.get(message.id)?.handle(message);
	}

	private handle(message: IconViewToWorker): void {
		switch (message.kind) {
			case 'state':
				this.state = message.state;
				break;
			case 'signal':
				this.reemit(message.name, message.args);
				break;
			case 'tooltip-query': {
				const tooltip: IconViewTooltip = { icon: null, iconSize: 0, text: null, tipArea: null };
				const result = this.emit('query-icon-tooltip', message.key, message.x, message.y, message.keyboard, tooltip);
				this.send({ kind: 'tooltip-reply', id: this.id, serial: message.serial, tooltip: result === true ? tooltip : result && typeof result === 'object' ? result as IconViewTooltip : null });
				break;
			}
			case 'drag':
				this.handleDrag(message);
				break;
		}
	}

	private reemit(name: string, args: unknown[]): void {
		if (name === 'icon-moved') {
			const [sourceId, key, row, col] = args as [string, string, number, number];
			const source = XfdesktopIconViewProxy.lookup(sourceId);
			if (source) this.emit('icon-moved', source, key, row, col);
			return;
		}
		this.emit(name, ...args);
	}

	private dragContext(data: XfdesktopDragContextData, op: (value: IconViewDragOp) => void): XfdesktopIconViewDragContext {
		return {
			data,
			listTargets: () => data.targets,
			getActions: () => data.actions,
			getSuggestedAction: () => data.suggestedAction,
			getSelectedAction: () => data.selectedAction,
			getSourceWidget: () => XfdesktopIconViewProxy.lookup(data.sourceIconViewId),
			status: (action, time) => { op({ op: 'status', action, time }); },
			finish: (success, del, time) => { op({ op: 'finish', success, del, time }); },
			getData: (target, time) => { op({ op: 'get-data', target, time }); },
		};
	}

	private handleDrag(message: Extract<IconViewToWorker, { kind: 'drag' }>): void {
		const ops: IconViewDragOp[] = [];
		let replied = false;
		const context = this.dragContext(message.context, op => {
			if (replied) this.send({ kind: 'drag-op', id: this.id, dragId: message.context.dragId, op });
			else ops.push(op);
		});
		let handled = false;
		switch (message.signal) {
			case 'drag-motion':
			case 'drag-drop':
				handled = this.emit(message.signal, context, message.x, message.y, message.time) === true;
				break;
			case 'drag-leave':
				this.emit('drag-leave', context, message.time);
				break;
			case 'drag-data-received': {
				const selection = gtkSelectionDataNew(message.selection?.target ?? '');
				if (message.selection) {
					if (message.selection.data !== null) selection.set(message.selection.target, 8, message.selection.data);
					const list = message.selection.iconList;
					const source = list ? XfdesktopIconViewProxy.lookup(list.sourceIconViewId) : null;
					if (list && source) selection.iconList = { sourceIconView: source, draggedIcons: [...list.draggedIcons] };
				}
				this.emit('drag-data-received', context, message.x, message.y, selection, message.info ?? 0, message.time);
				break;
			}
			case 'drag-data-get': {
				const data: Record<string, string | null> = {};
				for (const target of message.targets ?? []) {
					const entry = this.sourceTargets.find(candidate => candidate.target === target);
					const selection: GtkSelectionData = gtkSelectionDataNew(target);
					this.emit('drag-data-get', context, selection, entry?.info ?? 0, message.time);
					data[target] = selection.data;
				}
				this.send({ kind: 'drag-source-data', id: this.id, serial: message.serial, data });
				return;
			}
		}
		replied = true;
		this.send({ kind: 'drag-reply', id: this.id, serial: message.serial, handled, ops });
	}

	private sourceTargets: GtkTargetEntry[] = gtkTargetListWithTable(null, iconViewTargets);

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_model (forwarded)
	setModel(model: XfdesktopIconViewModelSource | null): void {
		if (model === this.model) return;
		if (this.model !== null) {
			for (const id of this.modelSignals.splice(0)) this.model.disconnect(id);
			this.model = null;
			this.keys = [];
		}
		if (model !== null) {
			this.model = model;
			this.keys = model.keys();
			// rows-reordered is not connected, as upstream's view does not.
			this.modelSignals = [
				model.connect('row-inserted', (_model, key: string) => this.rowInserted(key)),
				model.connect('row-changed', (_model, key: string) => this.rowChanged(key)),
				model.connect('row-deleted', (_model, key: string) => this.rowDeleted(key)),
			];
			const rows = this.keys.flatMap(key => {
				const row = model.row(key);
				return row ? [row] : [];
			});
			this.send({ kind: 'set-model', id: this.id, rows });
		} else {
			this.send({ kind: 'set-model', id: this.id, rows: null });
		}
		this.state = { ...this.state, items: [], selected: [], cursor: null };
		this.notify('model');
	}

	private rowInserted(key: string): void {
		const row = this.model?.row(key);
		if (!this.model || !row) return;
		const index = Math.max(0, Math.min(this.model.keys().indexOf(key), this.keys.length));
		this.keys.splice(index, 0, key);
		this.send({ kind: 'row-inserted', id: this.id, index, row });
	}

	private rowChanged(key: string): void {
		const row = this.model?.row(key);
		const index = this.keys.indexOf(key);
		if (!row || index < 0) return;
		this.send({ kind: 'row-changed', id: this.id, index, row });
	}

	private rowDeleted(key: string): void {
		const index = this.keys.indexOf(key);
		if (index < 0) return;
		this.keys.splice(index, 1);
		this.state = {
			...this.state,
			items: this.state.items.filter(item => item.key !== key),
			selected: this.state.selected.filter(selected => selected !== key),
			cursor: this.state.cursor?.key === key ? null : this.state.cursor,
		};
		this.send({ kind: 'row-deleted', id: this.id, index });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_model
	getModel(): XfdesktopIconViewModelSource | null {
		return this.model;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_*_column (forwarded)
	setPixbufColumn(column: number): void { this.setProperty('pixbuf-column', column); }
	setIconOpacityColumn(column: number): void { this.setProperty('icon-opacity-column', column); }
	setTextColumn(column: number): void { this.setProperty('text-column', column); }
	setSearchColumn(column: number): void { this.setProperty('search-column', column); }
	setSortPriorityColumn(column: number): void { this.setProperty('sort-priority-column', column); }
	setTooltipIconColumn(column: number): void { this.setProperty('tooltip-icon-column', column); }
	setTooltipTextColumn(column: number): void { this.setProperty('tooltip-text-column', column); }
	setRowColumn(column: number): void { this.setProperty('row-column', column); }
	setColColumn(column: number): void { this.setProperty('col-column', column); }

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_selection_mode (forwarded;
	// the mirror takes the mode upstream stores so get_selection_mode answers at once)
	setSelectionMode(mode: GtkSelectionMode): void {
		const newMode = mode === 'none' || mode === 'single' ? 'single' : 'multiple';
		if (newMode !== this.selectionMode) this.selectionMode = mode;
		if (newMode === 'single' && this.state.selected.length > 1) this.state = { ...this.state, selected: this.state.selected.slice(0, 1) };
		this.call({ method: 'setSelectionMode', mode });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_selection_mode
	getSelectionMode(): GtkSelectionMode {
		return this.selectionMode;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_enable_drag_source (forwarded)
	enableDragSource(startButtonMask: number, targets: readonly GtkTargetEntry[], actions: number): void {
		this.sourceTargets = gtkTargetListWithTable(targets, iconViewTargets);
		this.call({ method: 'enableDragSource', startButtonMask, targets: targets.map(entry => ({ ...entry })), actions });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_enable_drag_dest (forwarded)
	enableDragDest(targets: readonly GtkTargetEntry[], actions: number): void {
		this.destTargets = gtkTargetListWithTable(targets, iconViewTargets);
		this.call({ method: 'enableDragDest', targets: targets.map(entry => ({ ...entry })), actions });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unset_drag_source (forwarded)
	unsetDragSource(): void {
		this.sourceTargets = gtkTargetListWithTable(null, iconViewTargets);
		this.call({ method: 'unsetDragSource' });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unset_drag_dest (forwarded)
	unsetDragDest(): void {
		this.destTargets = gtkTargetListWithTable(null, iconViewTargets);
		this.call({ method: 'unsetDragDest' });
	}

	gtkDragDestUnset(): void {
		this.call({ method: 'gtkDragDestUnset' });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_drag_dest_targets
	getDragDestTargets(): readonly GtkTargetEntry[] {
		return this.destTargets;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_draw_highlight (forwarded)
	drawHighlight(row: number, col: number): void {
		this.call({ method: 'drawHighlight', row, col });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unset_highlight (forwarded)
	unsetHighlight(): void {
		this.call({ method: 'unsetHighlight' });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_widget_coords_to_slot_coords (mirror)
	widgetCoordsToSlotCoords(wx: number, wy: number): { row: number; col: number } | null {
		const state = this.state;
		const row = Math.trunc((Math.trunc(wy) - state.ymargin) / (state.slotSize + state.yspacing));
		const col = Math.trunc((Math.trunc(wx) - state.xmargin) / (state.slotSize + state.xspacing));
		if (row >= 0 && row < state.nrows && col >= 0 && col < state.ncols) return { row: row || 0, col: col || 0 };
		return null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_slot_coords_to_widget_coords (mirror)
	slotCoordsToWidgetCoords(row: number, col: number): { x: number; y: number } | null {
		const state = this.state;
		if (row < 0 || col < 0) return null;
		if (row < state.nrows && col < state.ncols) {
			return {
				x: Math.trunc(state.xmargin + col * state.slotSize + col * state.xspacing),
				y: Math.trunc(state.ymargin + row * state.slotSize + row * state.yspacing),
			};
		}
		return null;
	}

	private itemInSlot(row: number, col: number): string | null {
		return this.state.items.find(item => item.placed && item.row === row && item.col === col)?.key ?? null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_widget_coords_to_item (mirror)
	widgetCoordsToItem(wx: number, wy: number): string | null {
		if (this.model === null) return null;
		const slot = this.widgetCoordsToSlotCoords(wx, wy);
		return slot ? this.itemInSlot(slot.row, slot.col) : null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_cursor (mirror)
	getCursor(): { key: string; row: number; col: number } | null {
		return this.state.cursor ? { ...this.state.cursor } : null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_selected_items (mirror)
	getSelectedItems(): string[] {
		return [...this.state.selected];
	}

	private placed(key: string): boolean {
		return this.state.items.some(item => item.key === key && item.placed);
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_select_item: the mirror
	// takes select_item_internal's effect at once, the view does the rest.
	selectItem(key: string): void {
		if (this.placed(key) && !this.state.selected.includes(key)) {
			const selected = this.selectionMode === 'single' ? [] : this.state.selected;
			this.state = { ...this.state, selected: [key, ...selected] };
		}
		this.call({ method: 'selectItem', key });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_toggle_cursor
	toggleCursor(): void {
		const cursor = this.state.cursor?.key;
		if (cursor !== undefined) {
			if (this.state.selected.includes(cursor)) this.state = { ...this.state, selected: this.state.selected.filter(key => key !== cursor) };
			else this.state = { ...this.state, selected: [cursor, ...(this.selectionMode === 'single' ? [] : this.state.selected)] };
		}
		this.call({ method: 'toggleCursor' });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_select_all
	selectAll(): void {
		if (this.selectionMode === 'multiple') {
			const added = this.state.items.filter(item => item.placed && !this.state.selected.includes(item.key)).map(item => item.key);
			this.state = { ...this.state, selected: [...added.reverse(), ...this.state.selected] };
		}
		this.call({ method: 'selectAll' });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unselect_item
	unselectItem(key: string): void {
		this.state = { ...this.state, selected: this.state.selected.filter(selected => selected !== key) };
		this.call({ method: 'unselectItem', key });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_unselect_all
	unselectAll(): void {
		this.state = { ...this.state, selected: [] };
		this.call({ method: 'unselectAll' });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_item_sensitive (forwarded)
	setItemSensitive(key: string, sensitive: boolean): void {
		this.call({ method: 'setItemSensitive', key, sensitive });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_icon_size
	setIconSize(iconSize: number): void { this.setProperty('icon-size', iconSize); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_get_icon_size
	getIconSize(): number { return super.getProperty<number>('icon-size'); }

	/** Not an upstream icon view function; the manager keeps icons-on-primary. */
	setShowIconsOnPrimary(primary: boolean): void { this.showIconsOnPrimary = primary; }

	// xfdesktop-icon-view.c xfdesktop_icon_view_set_font_size
	setFontSize(fontSizePoints: number): void { this.setProperty('icon-font-size', fontSizePoints); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_get_font_size
	getFontSize(): number { return super.getProperty<number>('icon-font-size'); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_use_font_size
	setUseFontSize(useFontSize: boolean): void { this.setProperty('icon-font-size-set', useFontSize); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_center_text
	setCenterText(centerText: boolean): void { this.setProperty('icon-center-text', centerText); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_icon_label_fg_color
	setIconLabelFgColor(color: Rgba): void { this.setProperty('icon-label-fg-color', color); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_use_icon_label_fg_color
	setUseIconLabelFgColor(use: boolean): void { this.setProperty('icon-label-fg-color-set', use); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_icon_label_bg_color
	setIconLabelBgColor(color: Rgba): void { this.setProperty('icon-label-bg-color', color); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_use_icon_label_bg_color
	setUseIconLabelBgColor(use: boolean): void { this.setProperty('icon-label-bg-color-set', use); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_get_single_click
	getSingleClick(): boolean { return super.getProperty<boolean>('single-click'); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_single_click
	setSingleClick(singleClick: boolean): void { this.setProperty('single-click', singleClick); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_single_click_underline_hover
	setSingleClickUnderlineHover(underline: boolean): void { this.setProperty('single-click-underline-hover', underline); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_gravity
	setGravity(gravity: XfdesktopIconViewGravity): void { this.setProperty('gravity', gravity); }
	// xfdesktop-icon-view.c xfdesktop_icon_view_set_show_tooltips
	setShowTooltips(showTooltips: boolean): void { this.setProperty('show-tooltips', showTooltips); }

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_tooltip_icon_size
	getTooltipIconSize(): number {
		const xfconf = this.channel.getCached<unknown>(DESKTOP_ICONS_TOOLTIP_SIZE_PROP, 0);
		if (typeof xfconf === 'number' && xfconf > 0) return xfconf;
		if (this.state.style.tooltipSize > 0) return this.state.style.tooltipSize;
		return DEFAULT_TOOLTIP_ICON_SIZE;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_sort_icons (forwarded; the
	// icon-moved signals come back from the view)
	sortIcons(sortType: GtkSortType): void {
		this.call({ method: 'sortIcons', sortType });
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_get_next_free_grid_position (mirror)
	getNextFreeGridPosition(row: number, col: number): { row: number; col: number } | null {
		const state = this.state;
		if (state.nrows <= 0 || state.ncols <= 0) return null;
		if (row < -1 || row >= state.nrows || col < -1 || col >= state.ncols) return null;
		const grid = { gravity: super.getProperty<number>('gravity'), nrows: state.nrows, ncols: state.ncols };
		let cur = nextPos(grid, row, col);
		while (cur !== null) {
			if (this.itemInSlot(cur.row, cur.col) === null) return cur;
			cur = nextPos(grid, cur.row, cur.col);
		}
		return null;
	}

	// xfdesktop-icon-view.c xfdesktop_icon_view_grid_geometry_for_metrics:
	// computed on a widget built here from the mirrored style, as upstream
	// builds a dummy view for the migration.
	gridGeometryForMetrics(totalWorkarea: Rect, monitorWorkarea: Rect): XfdesktopIconViewGridGeometry | null {
		const style = this.state.style;
		const backend: Partial<XfdesktopIconViewBackend> = {
			measurer: fixedPitchMeasurer(), getDirection: () => 'ltr', getScaleFactor: () => 1,
			styleGet: () => ({ ...style }), dragSourceSet: () => undefined, dragDestSet: () => undefined,
			warning: () => undefined,
		};
		const view = new XfdesktopIconView({ backend: backend as XfdesktopIconViewBackend, properties: { 'icon-size': this.getIconSize() } });
		const geometry = view.gridGeometryForMetrics(totalWorkarea, monitorWorkarea);
		view.dispose();
		return geometry;
	}

	/** The mirrored widget state, for tests and the integrator. */
	getMirrorState(): Readonly<IconViewMirrorState> {
		return this.state;
	}

	// gtk_widget_destroy, then dispose: unbind and drop the view widget.
	destroy(): void {
		if (this.destroyed) return;
		this.emit('destroy');
		this.setModel(null);
		this.channel.disconnect(this.tooltipSignal);
		for (const id of this.bindings.splice(0)) xfconfGPropertyUnbind(id);
		this.send({ kind: 'destroy', id: this.id });
		this.destroyed = true;
		registry.delete(this.id);
		this.dispose();
	}
}
