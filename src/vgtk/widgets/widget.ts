// GTK gtk/gtkwidget.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// GDK realization, surfaces and event masks are replaced by DOM nodes and events.
import { GObject } from '../object';
import {installMenubarPaint} from '../theme/menubarPaint';
import type { Allocation } from '../display';
import type { RequestedSize } from '../sizeRequest';
import {syncDialogInsets} from './dialogInset';
import {refreshPangoNaturalSize} from '../theme/paintText';
import { prepareRequisitionClone, measureHomogeneousBoxes } from './requisition';
import {GtkSettings} from './settings';
import type {SignalHandler} from '../object';

export type WidgetProperties = Record<string, unknown>;
export type Orientation = 'horizontal' | 'vertical';
const defaults = {
	visible: false, sensitive: true, hexpand: false, vexpand: false,
	halign: 'fill', valign: 'fill', 'width-request': -1, 'height-request': -1,
	'margin-top': 0, 'margin-bottom': 0, 'margin-start': 0, 'margin-end': 0,
	'no-show-all': false,
};

const styledDocuments = new WeakSet<Document>();
function installStructureStyles(document: Document): void {
	if (styledDocuments.has(document)) return;
	const sheet = document.createElement('style');
	// GtkTreeView allocates its bin window to at least the visible viewport,
	// while longer models extend the scrollable content.
	sheet.textContent = `
		[data-vgtk][hidden], [data-vgtk-inactive], [data-vgtk-pane-collapsed] { display: none !important; }
		[data-vgtk-paned-child] { min-width:0!important; min-height:0!important; }
		img[data-vgtk-pixbuf-painted="symbolic"] {clip-path:inset(100%);}
		/* GtkImage with no image (or an icon name the theme has not answered yet)
		   draws nothing; a sized img without src draws the browser's empty box. */
		img.g-image:not([src]) {visibility:hidden;}
		[data-vgtk-entry-icon-painted] {background-image:none!important;mask-image:none!important;background-color:transparent!important;}
		.g-entry[data-vgtk-entry-painted] > :is(input.g-entry-text,.vgtk-entry-icon) {position:relative;z-index:1}
		.g-text[data-vgtk-textview-caret-suppressed] {caret-color:transparent!important}
		.g-textview > .vgtk-textview-caret[hidden] {display:none!important}
		.g-entry > input[data-vgtk-empty-caret] {caret-color:transparent!important}
		.g-entry > .vgtk-entry-caret[hidden],.g-entry:not(:has(> input:focus)) > .vgtk-entry-caret,.backdrop .g-entry > .vgtk-entry-caret {display:none!important}
		.g-scrolledwindow:has(> .g-treeview),
		.g-scrolledwindow:has(> .g-textview),
		.g-scrolledwindow:has(> .g-viewport) { display: flex; flex-direction: column; align-items: stretch; }
		.g-scrolledwindow > .g-treeview,
		.g-scrolledwindow > .g-textview,
		.g-scrolledwindow > .g-viewport { flex: 1 0 auto; align-self: stretch; min-height: 100%; box-sizing: border-box; }
		.g-textview > .g-text { min-height: 100%; box-sizing: border-box; }
		:where(.g-treeview th) { --vgtk-css-min-height: 0px; }
			:where(.g-treeview,.g-iconview,.g-iconview > .g-cell) { outline: none; }
		:where(.g-paned > .g-separator) { min-width: 1px; min-height: 1px; }
		:where([data-vgtk-toolitem-child],[data-vgtk-gadget-child]) {
			--vgtk-css-margin-top: 0px; --vgtk-css-margin-right: 0px;
			--vgtk-css-margin-bottom: 0px; --vgtk-css-margin-left: 0px;
			--vgtk-css-margin-start: var(--vgtk-css-margin-left);
			--vgtk-css-margin-end: var(--vgtk-css-margin-right);
		}
		:where(:is([data-vgtk-toolitem-child],[data-vgtk-gadget-child]):dir(rtl)) {
			--vgtk-css-margin-start: var(--vgtk-css-margin-right);
			--vgtk-css-margin-end: var(--vgtk-css-margin-left);
		}
	`;
	document.head.append(sheet);
	styledDocuments.add(document);
	installMenubarPaint(document);
}

const alignments: Record<string, string> = { fill: 'stretch', start: 'start', end: 'end', center: 'center', baseline: 'baseline' };
const events: Record<string, string> = {
	pointerdown: 'button-press-event', pointerup: 'button-release-event', keydown: 'key-press-event',
	keyup: 'key-release-event', pointerenter: 'enter-notify-event', pointerleave: 'leave-notify-event',
	focusin: 'focus-in-event', focusout: 'focus-out-event', pointermove: 'motion-notify-event',
	contextmenu: 'popup-menu', wheel: 'scroll-event',
};

// gtk/gtktooltip.c display tooltip. GtkTooltip itself (misc.ts) packs a
// GtkBox, GtkImage and GtkLabel, which widget.ts cannot import, so it
// registers its type here and this module drives the per-display state:
// hover and browse timeouts, ::query-tooltip up the parent chain, placement.
export interface TooltipArea { x: number; y: number; width: number; height: number }
export interface TooltipWindowHost extends GObject {
	// gtk_tooltip_reset
	reset(): void;
	setMarkup(markup: string): void;
	getTipArea(): TooltipArea | undefined;
	// realizes the GtkTooltipWindow for widget and returns its toplevel node
	presentWindow(widget: GtkWidget): HTMLElement;
	hideWindow(): void;
}
let tooltipType: (new () => TooltipWindowHost) | undefined;
export function registerTooltipType(type: new () => TooltipWindowHost): void { tooltipType ??= type; }

const HOVER_TIMEOUT = 500;
const BROWSE_TIMEOUT = 60;
const BROWSE_DISABLE_TIMEOUT = 500;
interface DisplayTooltip {
	tooltip: TooltipWindowHost;
	window?: HTMLElement;
	tooltipWidget?: GtkWidget;
	timeout?: ReturnType<typeof setTimeout>;
	browseModeTimeout?: ReturnType<typeof setTimeout>;
	browseModeEnabled: boolean;
	// gtk_tooltip_set_last_window: where the pointer was last seen
	last?: { x: number; y: number; target: Element };
}
const widgetsByElement = new WeakMap<Element, GtkWidget>();
const displayTooltips = new WeakMap<Document, DisplayTooltip>();
const tooltipDocuments = new WeakSet<Document>();

// g_markup_escape_text
export function markupEscapeText(text: string): string {
	return text.replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c]!);
}
// the text pango_parse_markup extracts, for the tooltip-text getter
function markupPlainText(markup: string, document: Document): string {
	const Parser = document.defaultView?.DOMParser ?? (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;
	if (Parser) {
		const parsed = new Parser().parseFromString('<markup>' + markup + '</markup>', 'application/xml');
		if (!parsed.querySelector('parsererror')) return parsed.documentElement.textContent ?? '';
	}
	return markup.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|apos|#39);/g, (_m, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" })[name]!);
}

function constructMarkup(properties: WidgetProperties): string {
	const markup = properties['tooltip-markup'];
	return typeof markup === 'string' ? markup : '';
}

// find_topmost_widget_coords_from_event: the innermost widget under the
// event target; runRequery makes the client position allocation relative
function widgetAtTarget(target: EventTarget | null | undefined, x: number, y: number): { widget: GtkWidget; x: number; y: number } | undefined {
	for (let node = target instanceof Element ? target : (target as Node | null)?.parentElement; node; node = node.parentElement) {
		const widget = widgetsByElement.get(node);
		if (widget) return { widget, x, y };
	}
	return undefined;
}

// gtk_tooltip_run_requery: ::query-tooltip from widget up to the toplevel
// until a handler returns TRUE. A widget whose tooltip is the browser title
// (tooltip-text alone, or a widget running its own query) ends the walk.
// gtk_widget_translate_coordinates to each parent is the client position
// less that widget's allocation origin, measured only for a widget queried.
function runRequery(start: GtkWidget, tooltip: TooltipWindowHost, clientX: number, clientY: number): { widget?: GtkWidget; x: number; y: number; shown: boolean } {
	tooltip.reset();
	let widget: GtkWidget | undefined = start;
	let shown = false, x = 0, y = 0;
	do {
		const mode = widget.tooltipMode();
		if (mode === 'native') return { widget: undefined, x, y, shown: false };
		if (mode === 'query') {
			const rect = widget.element.getBoundingClientRect();
			x = clientX - rect.left;
			y = clientY - rect.top;
			shown = widget.queryTooltip(x, y, false, tooltip);
		}
		if (shown) break;
		widget = widget.parent;
	} while (widget);
	return { widget, x, y, shown };
}

// gtk_tooltip_position: below the widget allocation (padded by 4px), or the
// pointer cursor for a tall widget, flipped above when it does not fit and
// slid into the work area horizontally (gdk_window_impl_move_to_rect).
function positionTooltip(display: DisplayTooltip, widget: GtkWidget, window: HTMLElement, pointer: { x: number; y: number } | undefined): void {
	display.tooltipWidget = widget;
	const allocation = widget.element.getBoundingClientRect();
	const anchor = { x: Math.round(allocation.left), y: Math.round(allocation.top), width: Math.round(allocation.width), height: Math.round(allocation.height) };
	// gtk-cursor-theme-size 0 means the display default, 20 on Broadway
	const cursorSize = Number(GtkSettings.getDefault().getProperty('gtk-cursor-theme-size')) || 20;
	const padding = pointer ? Math.max(4, cursorSize - 32) : 4;
	anchor.x -= padding;
	anchor.y -= padding;
	anchor.width += padding * 2;
	anchor.height += padding * 2;
	let dx = 0;
	if (pointer) {
		const maxXDistance = 32;
		// max 48x48 icon + default padding
		const maxAnchorRectHeight = 48 + 8;
		if (anchor.height > maxAnchorRectHeight) {
			anchor.x = Math.round(pointer.x) - 4;
			anchor.y = Math.round(pointer.y) - 4;
			anchor.width = cursorSize;
			anchor.height = cursorSize;
		} else {
			const anchorPointX = anchor.x + Math.trunc(anchor.width / 2);
			const distance = Math.round(pointer.x) - anchorPointX;
			if (distance > maxXDistance) dx = distance - maxXDistance;
			else if (distance < -maxXDistance) dx = distance + maxXDistance;
		}
	}
	const view = window.ownerDocument.defaultView;
	const bounds = { x: 0, y: 0, width: view?.innerWidth ?? 0, height: view?.innerHeight ?? 0 };
	const size = window.getBoundingClientRect();
	const width = Math.ceil(size.width), height = Math.ceil(size.height);
	// maybe_flip_position with GDK_GRAVITY_SOUTH on the rect, NORTH on the window
	const flip = (boundsPos: number, boundsSize: number, rectPos: number, rectSize: number, windowSize: number, rectSign: number, windowSign: number, offset: number, flipping: boolean): number => {
		const primary = rectPos + Math.trunc((1 + rectSign) * rectSize / 2) + offset - Math.trunc((1 + windowSign) * windowSize / 2);
		if (!flipping || primary >= boundsPos && primary + windowSize <= boundsPos + boundsSize) return primary;
		const secondary = rectPos + Math.trunc((1 - rectSign) * rectSize / 2) - offset - Math.trunc((1 - windowSign) * windowSize / 2);
		if (secondary >= boundsPos && secondary + windowSize <= boundsPos + boundsSize || primary > boundsPos + boundsSize) return secondary;
		return primary;
	};
	let x = flip(bounds.x, bounds.width, anchor.x, anchor.width, width, 0, 0, dx, false);
	const y = flip(bounds.y, bounds.height, anchor.y, anchor.height, height, 1, -1, 0, true);
	// GDK_ANCHOR_SLIDE_X
	if (x + width > bounds.x + bounds.width) x = bounds.x + bounds.width - width;
	if (x < bounds.x) x = bounds.x;
	window.style.left = x + 'px';
	window.style.top = y + 'px';
	window.style.visibility = '';
}

function tooltipVisible(display: DisplayTooltip | undefined): boolean { return Boolean(display?.window && !display.window.hidden); }

// gtk_tooltip_show_tooltip: query the widget under the pointer again
function showTooltip(document: Document): void {
	const display = displayTooltips.get(document);
	const last = display?.last;
	if (!display || !last) return;
	const target = document.elementFromPoint?.(last.x, last.y) ?? last.target;
	const found = widgetAtTarget(target, last.x, last.y);
	if (!found) return;
	const result = runRequery(found.widget, display.tooltip, found.x, found.y);
	if (!result.shown || !result.widget) return;
	const window = display.tooltip.presentWindow(result.widget);
	display.window = window;
	window.hidden = false;
	window.style.visibility = 'hidden';
	positionTooltip(display, result.widget, window, { x: last.x, y: last.y });
	// a tooltip is visible again on the display, so browse mode is enabled
	display.browseModeEnabled = true;
	if (display.browseModeTimeout !== undefined) {
		clearTimeout(display.browseModeTimeout);
		display.browseModeTimeout = undefined;
	}
}

// gtk_tooltip_hide_tooltip
function hideTooltip(document: Document, display: DisplayTooltip | undefined): void {
	if (!display) return;
	if (display.timeout !== undefined) {
		clearTimeout(display.timeout);
		display.timeout = undefined;
	}
	if (!tooltipVisible(display)) return;
	display.tooltipWidget = undefined;
	// the tooltip is gone; after BROWSE_DISABLE_TIMEOUT browse mode is off
	// and the display tooltip is destroyed (tooltip_browse_mode_expired)
	display.browseModeTimeout ??= setTimeout(() => {
		display.browseModeEnabled = false;
		display.browseModeTimeout = undefined;
		if (display.timeout !== undefined) {
			clearTimeout(display.timeout);
			display.timeout = undefined;
		}
		if (displayTooltips.get(document) === display) displayTooltips.delete(document);
		display.tooltip.dispose();
	}, BROWSE_DISABLE_TIMEOUT);
	display.tooltip.hideWindow();
}

// gtk_tooltip_start_delay
function startDelay(document: Document, display: DisplayTooltip): void {
	if (tooltipVisible(display)) return;
	if (display.timeout !== undefined) clearTimeout(display.timeout);
	display.timeout = setTimeout(() => {
		display.timeout = undefined;
		if (displayTooltips.get(document) === display) showTooltip(document);
	}, display.browseModeEnabled ? BROWSE_TIMEOUT : HOVER_TIMEOUT);
}

// gtk_tooltip_handle_event_internal. kind is the GDK event class: a press
// (button, key, scroll, drag enter) hides, motion and crossing requery.
// Keyboard tooltip mode (Ctrl+F1) is not implemented.
function handleTooltip(document: Document, kind: 'press' | 'motion' | 'leave', pointer?: { x: number; y: number; target: Element }): void {
	if (!tooltipType) return;
	let current = displayTooltips.get(document);
	if (current && pointer) current.last = pointer;
	const at = pointer ?? current?.last;
	const found = kind === 'leave' || !at ? undefined : widgetAtTarget(at.target, at.x, at.y);
	// hide the tooltip when there is no new tooltip widget
	if (!found) {
		if (current) hideTooltip(document, current);
		return;
	}
	if (kind === 'press') {
		hideTooltip(document, current);
		return;
	}
	if (current) {
		const tipArea = current.tooltip.getTipArea();
		const result = runRequery(found.widget, current.tooltip, found.x, found.y);
		// is the pointer above another widget now?
		let hide = tooltipVisible(current) && result.widget !== current.tooltipWidget;
		// did the pointer move out of the previous context area?
		if (tipArea) hide ||= result.x <= tipArea.x || result.x >= tipArea.x + tipArea.width || result.y <= tipArea.y || result.y >= tipArea.y + tipArea.height;
		if (hide) hideTooltip(document, current);
		else startDelay(document, current);
	} else if (pointer) {
		// need a new tooltip for this display
		current = { tooltip: new tooltipType(), browseModeEnabled: false, last: pointer };
		displayTooltips.set(document, current);
		startDelay(document, current);
	}
}
function handleTooltipEvent(event: Event): void {
	const document = event.currentTarget as Document | null;
	if (!document) return;
	// tooltips_enabled: no tooltips for touchscreen input
	if ((event as PointerEvent).pointerType === 'touch') return;
	// crossing between two elements is the pointerover on the new one;
	// a pointerout without a related target leaves the document
	if (event.type === 'pointerout') {
		if (!(event as MouseEvent).relatedTarget) handleTooltip(document, 'leave');
		return;
	}
	const mouse = 'clientX' in event && event.target instanceof Element ? { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY, target: event.target } : undefined;
	handleTooltip(document, event.type === 'pointermove' || event.type === 'pointerover' ? 'motion' : 'press', mouse);
}
// gtk_tooltip_trigger_tooltip_query: motion at the last pointer position
export function triggerTooltipQuery(document: Document): void {
	const last = displayTooltips.get(document)?.last;
	if (!last) return;
	const target = document.elementFromPoint?.(last.x, last.y) ?? last.target;
	handleTooltip(document, 'motion', { x: last.x, y: last.y, target });
}
function installTooltipEvents(document: Document): void {
	if (tooltipDocuments.has(document)) return;
	tooltipDocuments.add(document);
	for (const type of ['pointermove', 'pointerover', 'pointerout', 'pointerdown', 'keydown', 'dragenter', 'wheel'])
		document.addEventListener(type, handleTooltipEvent, { capture: true, passive: true });
}

export class GtkWidget extends GObject {
	readonly element: HTMLElement;
	parent: GtkWidget | undefined;
	private destroyed = false;
	private readonly eventListeners = new AbortController();
	private readonly queryTooltipHandlers = new Set<number>();
	// tooltip-markup was set as markup, not escaped from tooltip-text
	private tooltipMarkupSet = false;
	private syncingTooltip = false;
	private tooltipQueryMode = false;

	constructor(properties: WidgetProperties = {}, node = 'widget', tag = 'div') {
		// a construct-time tooltip-markup sets tooltip-text and has-tooltip
		// as gtk_widget_set_property does, without notifying subclasses that
		// are still being constructed
		const markup = constructMarkup(properties);
		super({ ...defaults, ...properties, ...markup ? { 'tooltip-text': markupPlainText(markup, document), 'has-tooltip': true } : {} });
		this.element = document.createElement(tag);
		this.element.classList.add('g-' + node);
		this.element.setAttribute('data-vgtk', '');
		widgetsByElement.set(this.element, this);
		installStructureStyles(this.element.ownerDocument);
		// GTK CSS minima describe the content area (gtk_css_gadget_get_preferred_size).
		this.element.style.boxSizing = 'content-box';
		for (const key of [...Object.keys(defaults), 'tooltip-text', 'name']) {
			this.applyWidgetProperty(key, this.getProperty(key));
		}
		if (constructMarkup(properties)) {
			this.tooltipMarkupSet = true;
			this.syncTooltipMode();
		}
		for (const [domName, signal] of Object.entries(events)) {
			this.element.addEventListener(domName, event => {
				if (!this.getProperty<boolean>('sensitive')) return;
				if (this.emit(signal, event) === true) {
					event.preventDefault();
					event.stopPropagation();
				}
			}, { signal: this.eventListeners.signal });
		}
	}

	protected listen(type: string, callback: EventListener, element = this.element): void {
		element.addEventListener(type, callback, { signal: this.eventListeners.signal });
	}

	protected override propertyChanged(name: string, value: unknown): void {
		this.applyWidgetProperty(name, value);
		if (!this.syncingTooltip) {
			if (name === 'tooltip-markup') this.tooltipMarkupChanged(value);
			else if (name === 'tooltip-text') this.tooltipTextChanged(value);
			else if (name === 'has-tooltip') this.syncTooltipMode();
		}
		if(['visible','hexpand','vexpand','hexpand-set','vexpand-set','width-request','height-request','halign','valign','margin-start','margin-end','margin-top','margin-bottom'].includes(name))this.queueResize();
	}

	// GTK compute_expand recurses through containers unless an explicit
	// expand-set flag overrides the result; unmapped but visible pages
	// remain in requisitions, invisible widgets do not expand.
	computeExpand(axis: 'horizontal'|'vertical'):boolean {
		if(!this.getProperty('visible'))return false;
		const key=axis==='horizontal'?'hexpand':'vexpand';
		if(this.getProperty(key+'-set')===true||this.getProperty(key))return Boolean(this.getProperty(key));
		return this.computeChildExpand(axis);
	}
	protected computeChildExpand(_axis:'horizontal'|'vertical'):boolean{return false;}
	queueResize():void{
		this.emit('queue-resize');
		this.parent?.queueResize();
	}

	// GtkToolItem's direct child is allocated after both the widget
	// margins and CSS gadget margins are removed (gtktoolitem.c:510-537).
	// Keep the normal inline widget margin ABI outside that relationship.
	setToolItemChildMargin(enabled:boolean):void{
		this.element.toggleAttribute('data-vgtk-toolitem-child',enabled);
		for(const name of ['margin-top','margin-bottom','margin-start','margin-end'])
			this.applyWidgetProperty(name,this.getProperty(name));
	}
	setCssGadgetChildMargin(enabled:boolean):void{
		this.element.toggleAttribute('data-vgtk-gadget-child',enabled);
		for(const name of ['margin-top','margin-bottom','margin-start','margin-end'])this.applyWidgetProperty(name,this.getProperty(name));
	}
	private widgetMargin(side:string,value:unknown):string{
		const widget=Number(value)+'px';
		return this.element.matches('[data-vgtk-toolitem-child],[data-vgtk-gadget-child]')?'calc('+widget+' + var(--vgtk-css-margin-'+side+', 0px))':widget;
	}
	private applyWidgetProperty(name: string, value: unknown): void {
		const element = this.element;
		switch (name) {
			case 'visible': element.hidden = !value; break;
			case 'sensitive':
				element.toggleAttribute('inert', !value);
				element.setAttribute('aria-disabled', String(!value));
				if ('disabled' in element) (element as HTMLButtonElement).disabled = !value;
				break;
			case 'name': if (value) element.id = String(value); else element.removeAttribute('id'); break;
			// a ::query-tooltip tooltip replaces the browser title tooltip
			case 'tooltip-text': if (this.tooltipQueryMode) element.removeAttribute('title'); else element.title = String(value ?? ''); break;
			case 'hexpand': element.classList.toggle('g-hexpand', Boolean(value)); break;
			case 'vexpand': element.classList.toggle('g-vexpand', Boolean(value)); break;
			case 'halign': element.style.justifySelf = alignments[String(value)] ?? ''; break;
			case 'valign': element.style.alignSelf = alignments[String(value)] ?? ''; break;
			case 'width-request': element.style.minWidth = Number(value) < 0 ? '' : Number(value) + 'px'; break;
			case 'height-request': element.style.minHeight = Number(value) < 0 ? '' : Number(value) + 'px'; break;
			case 'margin-top': element.style.marginTop = this.widgetMargin('top',value); break;
			case 'margin-bottom': element.style.marginBottom = this.widgetMargin('bottom',value); break;
			case 'margin-start': element.style.marginInlineStart = this.widgetMargin('start',value); break;
			case 'margin-end': element.style.marginInlineEnd = this.widgetMargin('end',value); break;
		}
	}

	// gtk_widget_set_property PROP_TOOLTIP_MARKUP: an empty string is NULL,
	// has-tooltip follows, and tooltip-text reads back the parsed text
	private tooltipMarkupChanged(value: unknown): void {
		const markup = typeof value === 'string' && value.length ? value : '';
		this.tooltipMarkupSet = Boolean(markup);
		this.syncingTooltip = true;
		try {
			if (this.getProperty('tooltip-markup') !== markup) this.setProperty('tooltip-markup', markup);
			this.setProperty('tooltip-text', markup ? markupPlainText(markup, this.element.ownerDocument) : '');
			this.setProperty('has-tooltip', Boolean(markup));
		} finally { this.syncingTooltip = false; }
		this.syncTooltipMode();
		this.queueTooltipQuery();
	}
	// PROP_TOOLTIP_TEXT stores the escaped text as the markup. has-tooltip is
	// left alone: a tooltip-text tooltip stays the browser title unless the
	// widget opts into ::query-tooltip.
	private tooltipTextChanged(value: unknown): void {
		const text = typeof value === 'string' ? value : '';
		this.tooltipMarkupSet = false;
		this.syncingTooltip = true;
		try { this.setProperty('tooltip-markup', text ? markupEscapeText(text) : ''); } finally { this.syncingTooltip = false; }
		this.syncTooltipMode();
		this.queueTooltipQuery();
	}
	// 'query' when has-tooltip is set and tooltip-markup or a ::query-tooltip
	// handler provides the tooltip; 'native' when the browser title (from
	// tooltip-text, or the widget's own row tooltips) is the tooltip.
	// GtkTreeView runs its own query (setTooltipRow) and keeps its title.
	tooltipMode(): 'none' | 'native' | 'query' {
		if (this.tooltipQueryMode) return 'query';
		if (this.getProperty('has-tooltip') || this.getProperty<string>('tooltip-text')) return 'native';
		return 'none';
	}
	private syncTooltipMode(): void {
		const query = Boolean(this.getProperty('has-tooltip')) && !('setTooltipRow' in this) && (this.tooltipMarkupSet || this.queryTooltipHandlers.size > 0);
		if (query === this.tooltipQueryMode) return;
		this.tooltipQueryMode = query;
		if (query) {
			this.element.removeAttribute('title');
			installTooltipEvents(this.element.ownerDocument);
		} else this.element.title = String(this.getProperty('tooltip-text') ?? '');
	}
	// gtk_widget_queue_tooltip_query: requery at the pointer, so a visible
	// tooltip shows the new content
	private queueTooltipQuery(): void {
		const document = this.element.ownerDocument;
		if (!this.getProperty('visible') || !displayTooltips.has(document)) return;
		queueMicrotask(() => triggerTooltipQuery(document));
	}
	// gtk_widget_query_tooltip: ::query-tooltip handlers, then
	// gtk_widget_real_query_tooltip (the class handler runs last and only
	// when no handler returned TRUE, as _gtk_boolean_handled_accumulator stops)
	queryTooltip(x: number, y: number, keyboardMode: boolean, tooltip: TooltipWindowHost): boolean {
		if (this.emit('query-tooltip', Math.trunc(x), Math.trunc(y), keyboardMode, tooltip) === true) return true;
		const markup = this.getProperty<string>('tooltip-markup');
		if (this.getProperty('has-tooltip') && markup) {
			tooltip.setMarkup(markup);
			return true;
		}
		return false;
	}
	override connect(name: string, callback: SignalHandler, options: { after?: boolean } = {}): number {
		const id = super.connect(name, callback, options);
		if (name === 'query-tooltip') {
			this.queryTooltipHandlers.add(id);
			this.syncTooltipMode();
		}
		return id;
	}
	override disconnect(id: number): void {
		super.disconnect(id);
		if (this.queryTooltipHandlers.delete(id)) this.syncTooltipMode();
	}
	setTooltipText(text: string | null): void { this.setProperty('tooltip-text', text ?? ''); }
	getTooltipText(): string | null { return this.getProperty<string>('tooltip-text') || null; }
	setTooltipMarkup(markup: string | null): void { this.setProperty('tooltip-markup', markup ?? ''); }
	getTooltipMarkup(): string | null { return this.getProperty<string>('tooltip-markup') || null; }
	setHasTooltip(hasTooltip: boolean): void { this.setProperty('has-tooltip', Boolean(hasTooltip)); }
	getHasTooltip(): boolean { return Boolean(this.getProperty('has-tooltip')); }
	// gtk_widget_trigger_tooltip_query
	triggerTooltipQuery(): void { triggerTooltipQuery(this.element.ownerDocument); }
	// _gtk_tooltip_hide: the widget showing the tooltip is hidden or destroyed
	private hideOwnTooltip(): void {
		const document = this.element.ownerDocument;
		const display = displayTooltips.get(document);
		if (display && tooltipVisible(display) && display.tooltipWidget === this) hideTooltip(document, display);
	}

	show(): void {
		if (!this.getProperty<boolean>('visible')) {
			this.setProperty('visible', true);
			this.emit('show');
		}
	}
	hide(): void {
		if (this.getProperty<boolean>('visible')) {
			this.hideOwnTooltip();
			this.setProperty('visible', false);
			this.emit('hide');
		}
	}
	showAll(): void { if (!this.getProperty<boolean>('no-show-all')) this.show(); }
	setSensitive(value: boolean): void { this.setProperty('sensitive', value); }
	setVisible(value: boolean): void { if (value) this.show(); else this.hide(); }
	addCssClass(name: string): void { this.element.classList.add(name); }
	removeCssClass(name: string): void { this.element.classList.remove(name); }
	grabFocus(): void { this.element.focus({ preventScroll: true }); }
	setSizeRequest(width: number, height: number): void {
		this.freezeNotify();
		this.setProperty('width-request', width);
		this.setProperty('height-request', height);
		this.thawNotify();
	}

	// explicit size requests use browser intrinsic sizes in the current theme.
	private measure(axis: 'width' | 'height'): RequestedSize {
		syncDialogInsets(this.element);refreshPangoNaturalSize(this.element);
		const clone = this.element.cloneNode(true) as HTMLElement;
		const root = this.element.parentElement ?? document.body;
		if (!root) return { minimum: 0, natural: 0 };
		clone.dataset.vgtkMeasureClone = '1';
		clone.removeAttribute('id');
		for (const child of clone.querySelectorAll('[id]')) child.removeAttribute('id');
		clone.hidden = false;
		clone.removeAttribute('data-vgtk-inactive');clone.removeAttribute('data-vgtk-pane-collapsed');clone.removeAttribute('data-vgtk-paned-child');
		prepareRequisitionClone(clone,axis);
		Object.assign(clone.style, { position: 'absolute', visibility: 'hidden', pointerEvents: 'none', inset: 'auto', left: '-100000px', top: '0', flex: 'none' });
		root.append(clone);
		try {
			measureHomogeneousBoxes(clone,axis);
			clone.style[axis] = 'min-content';
			const minimum = Math.ceil(clone.getBoundingClientRect()[axis]);
			clone.style[axis] = 'max-content';
			const natural = Math.max(minimum, Math.ceil(clone.getBoundingClientRect()[axis]));
			return { minimum, natural };
		} finally {
			clone.remove();
		}
	}

	getPreferredWidth(): RequestedSize { return this.measure('width'); }
	getPreferredHeight(): RequestedSize { return this.measure('height'); }

	sizeAllocate(allocation: Allocation): void {
		const style = this.element.style;
		const left = allocation.x + 'px';
		const top = allocation.y + 'px';
		const width = Math.max(0, allocation.width) + 'px';
		const height = Math.max(0, allocation.height) + 'px';
		if (style.position !== 'absolute') style.position = 'absolute';
		if (style.boxSizing !== 'border-box') style.boxSizing = 'border-box';
		if (style.left !== left) style.left = left;
		if (style.top !== top) style.top = top;
		if (style.width !== width) style.width = width;
		if (style.height !== height) style.height = height;
		this.emit('size-allocate', allocation);
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.hideOwnTooltip();
		this.emit('destroy');
		const parent = this.parent as (GtkWidget & { remove?: (child: GtkWidget) => void }) | undefined;
		parent?.remove?.(this);
		this.element.remove();
		this.dispose();
	}

	override dispose(): void {
		this.eventListeners.abort();
		super.dispose();
	}
}
