// GTK gtk/gtkwidget.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// GDK realization, surfaces and event masks are replaced by DOM nodes and events.
import { GObject } from '../object';
import {installMenubarPaint} from '../theme/menubarPaint';
import type { Allocation } from '../display';
import type { RequestedSize } from '../sizeRequest';
import {syncDialogInsets} from './dialogInset';
import {refreshPangoNaturalSize} from '../theme/paintText';
import { prepareRequisitionClone, measureHomogeneousBoxes } from './requisition';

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
		[data-vgtk-entry-icon-painted] {background-image:none!important;mask-image:none!important;background-color:transparent!important;}
		.g-entry[data-vgtk-entry-painted] > :is(input.g-entry-text,.vgtk-entry-icon) {position:relative;z-index:1}
		.g-text[data-vgtk-textview-caret-suppressed] {caret-color:transparent!important}
		.g-textview > .vgtk-textview-caret[hidden] {display:none!important}
		.g-entry > input[data-vgtk-empty-caret] {caret-color:transparent!important}
		.g-entry > .vgtk-entry-caret[hidden],.g-entry:not(:has(> input:focus)) > .vgtk-entry-caret,.backdrop .g-entry > .vgtk-entry-caret {display:none!important}
		.g-scrolledwindow:has(> .g-treeview) { display: flex; flex-direction: column; align-items: stretch; }
		.g-scrolledwindow > .g-treeview { flex: 1 0 auto; align-self: stretch; }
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

export class GtkWidget extends GObject {
	readonly element: HTMLElement;
	parent: GtkWidget | undefined;
	private destroyed = false;
	private readonly eventListeners = new AbortController();

	constructor(properties: WidgetProperties = {}, node = 'widget', tag = 'div') {
		super({ ...defaults, ...properties });
		this.element = document.createElement(tag);
		this.element.classList.add('g-' + node);
		this.element.setAttribute('data-vgtk', '');
		installStructureStyles(this.element.ownerDocument);
		// GTK CSS minima describe the content area (gtk_css_gadget_get_preferred_size).
		this.element.style.boxSizing = 'content-box';
		for (const key of [...Object.keys(defaults), 'tooltip-text', 'name']) {
			this.applyWidgetProperty(key, this.getProperty(key));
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
			case 'tooltip-text': element.title = String(value ?? ''); break;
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

	show(): void {
		if (!this.getProperty<boolean>('visible')) {
			this.setProperty('visible', true);
			this.emit('show');
		}
	}
	hide(): void {
		if (this.getProperty<boolean>('visible')) {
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
		Object.assign(this.element.style, {
			position: 'absolute', boxSizing: 'border-box', left: allocation.x + 'px', top: allocation.y + 'px',
			width: Math.max(0, allocation.width) + 'px', height: Math.max(0, allocation.height) + 'px',
		});
		this.emit('size-allocate', allocation);
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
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
