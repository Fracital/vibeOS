// GTK gtk/gtkentry.c, gtk/gtksearchentry.c and gtk/gtkentrycompletion.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Native text editing and selection replace the GDK input method.
import { GtkWidget, type WidgetProperties } from './widget';
import {measurePangoFontWidths,UnfocusedEntryTextPaint} from '../theme/paintText';
import {paintPixbuf,clearPixbuf} from '../theme/pixbufPaint';
import {installEntryBorderPaint} from '../theme/entryBorderPaint';
import {IntegerAlignment} from './integerAlignment';
import {EmptyEntryCaret} from './entryCaret';
import {pangoEntryCharPixels} from '../theme/fontMetrics';
import { GtkEntryCompletion, eventModifierState, type CompletionEntry } from './entryCompletion';
import { GtkMenu, GtkImageMenuItem, GtkSeparatorMenuItem } from './menu';
export { GtkEntryCompletion, modifierMask, eventModifierState, computeCompletionPrefix, type CompletionMatchFunc } from './entryCompletion';
type IconPosition = 'primary' | 'secondary';
interface EntryEdit { inserted: boolean; complete: boolean }
const utf16Offset = (text: string, chars: number) => [...text].slice(0, chars).join('').length;
const charOffset = (text: string, offset: number) => [...text.slice(0, offset)].length;

export class GtkEntry extends GtkWidget implements CompletionEntry {
	readonly input: HTMLInputElement;
	private readonly icons: Record<IconPosition, HTMLButtonElement>;
	private readonly popup: HTMLElement;
	private completion?: GtkEntryCompletion;
	private contextMenu?: GtkMenu;
	// Typing, deleting and gtk_editable_insert_text reach the completion's
	// changed handler; gtk_entry_set_text blocks it.
	private edit?: EntryEdit;
	private pendingInput?: EntryEdit;
	private grab?: AbortController;
	private swallow?: AbortController;
	private readonly caret:EmptyEntryCaret;
	private readonly textPaint:UnfocusedEntryTextPaint;
	private readonly requestObserver:ResizeObserver;
	private readonly iconAlignment:IntegerAlignment;
	private readonly requestThemeChanged=()=>this.refreshTextRequest();
	constructor(properties: WidgetProperties = {}, node = 'entry') {
		super({ text: '', 'placeholder-text': '', editable: true, visibility: true, 'width-chars':-1, 'max-width-chars':-1, ...properties }, node);
		this.element.style.display = 'inline-flex';
		this.element.style.position = 'relative';
		this.element.style.maxWidth = '100%';
		this.element.style.boxSizing = 'border-box';
		if (this.getProperty<number>('width-request') < 0) this.element.style.minWidth = '0';
		installEntryBorderPaint(this.element.ownerDocument);
		this.input = document.createElement('input');
		this.input.className = 'g-entry-text';
		this.input.style.flex = '1 1 auto';
		this.input.style.minWidth = '0';
		this.input.style.maxWidth = '100%';
		// gtk_entry_measure: an ordinary entry requests 150 content pixels,
		// not the browser's UA-dependent default input size (20ch).
		this.input.style.width='150px';
		this.icons = { primary: this.icon('primary'), secondary: this.icon('secondary') };
		this.popup = document.createElement('div');
		this.popup.className = 'g-menu';
		this.popup.hidden = true;
		Object.assign(this.popup.style, { position: 'absolute', top: '100%', left: '0', right: '0', zIndex: '1' });
		this.element.append(this.icons.primary, this.input, this.icons.secondary, this.popup);
		// gtk_entry_allocate: icon_alloc.y uses integer division of the
		// remaining text allocation, not a fractional flex center.
		this.iconAlignment=new IntegerAlignment(this.element);
		for(const icon of Object.values(this.icons))this.iconAlignment.set(icon,false,true);
		this.caret=new EmptyEntryCaret(this.element,this.input);
		this.textPaint=new UnfocusedEntryTextPaint(this.element,this.input);
		this.requestObserver=new ResizeObserver(()=>this.refreshTextRequest());
		for(const node of [this.element,...Object.values(this.icons)])this.requestObserver.observe(node);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.requestThemeChanged);
		this.listen('beforeinput', event => {
			const type = (event as InputEvent).inputType;
			let complete = true;
			if (type === 'insertFromPaste') {
				// paste_received pops the completion down and completes only
				// when the selection ends at the end of the text
				this.completion?.popdown();
				complete = Math.max(this.input.selectionStart ?? 0, this.input.selectionEnd ?? 0) === this.input.value.length;
			}
			this.pendingInput = { inserted: type.startsWith('insert'), complete };
		}, this.input);
		this.listen('input', () => {
			const edit = this.pendingInput ?? { inserted: true, complete: true };
			this.pendingInput = undefined;
			this.editing(edit, () => this.setText(this.input.value));
		}, this.input);
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			// without the popup the completion only drops its timeout on Return and Escape
			this.completion?.keyPress(key);
			if (key.key === 'Enter') this.activate();
		}, this.input);
		this.listen('contextmenu', event => this.showContextMenu(event as MouseEvent), this.input);
		this.listen('focusout', event => {
			if (this.element.contains((event as FocusEvent).relatedTarget as Node | null)) return;
			// accept_completion_callback, then gtk_entry_focus_out
			this.completion?.accept();
			this.completion?.popdown();
		});
		this.listen('pointerdown', event => this.popupButtonPress(event as PointerEvent), this.popup);
		this.listen('pointermove', event => {
			const row = this.popupRow(event.target);
			if (row >= 0) this.completion?.popupMotion(row);
		}, this.popup);
		this.listen('pointerover', event => {
			const row = this.popupRow(event.target);
			if (row >= 0) this.completion?.popupEnter(row);
		}, this.popup);
		this.update();
	}
	private showContextMenu(event: MouseEvent): void {
		const editable = Boolean(this.getProperty('editable')) && Boolean(this.getProperty('sensitive'));
		if (editable && !event.shiftKey) {
			event.stopPropagation();
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		this.contextMenu?.destroy();
		const menu = new GtkMenu();
		this.contextMenu = menu;
		const start = this.input.selectionStart ?? 0, end = this.input.selectionEnd ?? 0;
		const hasSelection = end > start;
		const visible = this.getProperty('visibility') !== false;
		const addItem = (label: string, icon: string, sensitive: boolean, fn: () => void) => {
			const item = new GtkImageMenuItem({ label, 'icon-name': icon, visible: true, sensitive });
			item.connect('activate', () => { this.input.focus({ preventScroll: true }); fn(); });
			menu.append(item);
		};
		const replaceRange = (value: string) => {
			const s = this.input.selectionStart ?? 0, e = this.input.selectionEnd ?? 0;
			const next = this.input.value.slice(0, s) + value + this.input.value.slice(e);
			this.editing({ inserted: value.length > 0, complete: true }, () => this.setText(next));
			this.input.setSelectionRange(s + value.length, s + value.length);
		};
		addItem('Cut', 'edit-cut', editable && hasSelection && visible, () => {
			const text = this.input.value.slice(start, end);
			if (text) void navigator.clipboard?.writeText(text).catch(() => {});
			replaceRange('');
		});
		addItem('Copy', 'edit-copy', hasSelection && visible, () => {
			const text = this.input.value.slice(start, end);
			if (text) void navigator.clipboard?.writeText(text).catch(() => {});
		});
		addItem('Paste', 'edit-paste', editable, () => {
			void navigator.clipboard?.readText().then(text => { if (text) replaceRange(text); }).catch(() => {});
		});
		addItem('Delete', 'edit-delete', editable && hasSelection, () => replaceRange(''));
		menu.append(new GtkSeparatorMenuItem({ visible: true }));
		addItem('Select All', 'edit-select-all', this.input.value.length > 0, () => {
			this.input.select();
		});
		this.emit('populate-popup', menu);
		menu.popupAtPointer(event, this);
	}
	private icon(position: IconPosition): HTMLButtonElement {
		const button = document.createElement('button');
		button.type = 'button'; button.className = 'g-image vgtk-entry-icon '+(position==='primary'?'left':'right'); button.hidden = true;
		button.tabIndex=-1;
		button.style.flexShrink='0';
		button.style.width='16px';button.style.height='16px';
		button.style.padding='0';button.style.border='0';
		button.style.backgroundSize='16px 16px';button.style.backgroundRepeat='no-repeat';button.style.backgroundPosition='center';
		button.style.maskSize='16px 16px';button.style.maskRepeat='no-repeat';button.style.maskPosition='center';
		paintPixbuf(button,'entry-icon');
		// The GtkEntry icon gadget is not a focusable child. Prevent the
		// browser button's default focus transfer, including when an
		// icon-press handler removes the icon and focuses the text input.
		this.listen('pointerdown', event => {event.preventDefault();if(this.canActivateIcon(position))this.emit('icon-press', position, event);}, button);
		this.listen('pointerup', event => {if(this.canActivateIcon(position))this.emit('icon-release', position, event);}, button);
		return button;
	}
	// gtk_entry_set_icon_sensitive/activatable update the icon gadget state,
	// including property writes; insensitive widgets cannot emit icon events.
	private updateIconState(position:IconPosition):void {
		const icon=this.icons[position];
		icon.disabled=!this.getProperty('sensitive')||!this.getIconSensitive(position);
		icon.style.cursor=!icon.disabled&&this.getIconActivatable(position)?'pointer':'default';
	}
	private canActivateIcon(position:IconPosition):boolean {
		const icon=this.icons[position];
		return !icon.hidden&&!icon.disabled&&this.getIconActivatable(position);
	}
	private update(): void {
		const text = this.getProperty<string>('text');
		if (this.input.value !== text) this.input.value = text;
		this.input.placeholder = this.getProperty<string>('placeholder-text') ?? '';
		this.input.readOnly = !this.getProperty('editable');
		this.input.type = this.getProperty('visibility') ? 'text' : 'password';
		this.input.disabled = !this.getProperty('sensitive');
		for(const position of ['primary','secondary'] as const)this.updateIconState(position);
		this.caret.reset();this.refreshTextRequest();
		this.textPaint.refresh();
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['text','placeholder-text','editable','visibility','sensitive'].includes(name)) this.update();
		for(const position of ['primary','secondary'] as const)if(name===position+'-icon-sensitive'||name===position+'-icon-activatable')this.updateIconState(position);
		if (name === 'text') {
			const edit = this.edit;
			// insert-text precedes the change; gtk_entry_set_text emits it too
			if (!edit || edit.inserted) this.completion?.textInserted();
			this.emit('changed');
			if (edit?.complete) this.completion?.changed();
		}
		if(name==='width-chars'||name==='max-width-chars'){this.refreshTextRequest();this.queueResize();}
	}
	// gtk_entry_measure requests the greater of the Pango text width
	// and the sum of icon gadget widths; icons do not add to that request.
	private contentWidthRequest():{minimum:number;natural:number;icons:number}|undefined{
		const chars=this.getProperty<number>('width-chars'),maxChars=this.getProperty<number>('max-width-chars');
		const metrics=chars>=0||maxChars>=0?measurePangoFontWidths(this.element):undefined;
		if((chars>=0||maxChars>=0)&&!metrics)return;
		const charPixels=metrics?pangoEntryCharPixels(metrics):0,px=(v:string)=>parseFloat(v)||0;
		const icons=Object.values(this.icons).filter(icon=>!icon.hidden).reduce((sum,icon)=>{
			const css=getComputedStyle(icon);
			const extra=css.boxSizing==='border-box'?0:px(css.paddingLeft)+px(css.paddingRight)+px(css.borderLeftWidth)+px(css.borderRightWidth);
			return sum+Math.max(px(css.width),px(css.minWidth))+extra+px(css.marginLeft)+px(css.marginRight);
		},0);
		const minimum=Math.max(chars<0?150:chars*charPixels,icons);
		return {minimum,natural:Math.max(minimum,maxChars<0?minimum:maxChars*charPixels),icons};
	}
	private refreshTextRequest():void{
		const req=this.contentWidthRequest();
		if(!req)return;
		const width=Math.max(0,req.natural-req.icons)+'px';
		if(this.input.style.width!==width)this.input.style.width=width;
	}
	// CSS gadget edges and explicit GtkWidget requests are separate from
	// the entry content width; match the live DOM request to this ABI.
	override getPreferredWidth():{minimum:number;natural:number}{
		const request=this.contentWidthRequest();
		if(!request)return super.getPreferredWidth();
		this.refreshTextRequest();
		const style=getComputedStyle(this.element),px=(v:string)=>parseFloat(v)||0;
		const edges=px(style.paddingLeft)+px(style.paddingRight)+px(style.borderLeftWidth)+px(style.borderRightWidth);
		const explicit=this.getProperty<number>('width-request');
		const cssMin=explicit>=0?0:Math.max(0,px(style.minWidth)-(style.boxSizing==='border-box'?edges:0));
		const minimum=Math.max(request.minimum,cssMin);
		const natural=Math.max(minimum,request.natural);
		return {minimum:Math.ceil(Math.max(explicit,minimum+edges)),natural:Math.ceil(Math.max(explicit,natural+edges))};
	}
	setText(text: string): void { this.setProperty('text', text); }
	getText(): string { return this.getProperty('text'); }
	override grabFocus(): void { this.input.focus({ preventScroll: true }); }
	// gtk_entry_set_completion
	setCompletion(completion?: GtkEntryCompletion): void {
		if (this.completion === completion) return;
		const old = this.completion;
		this.completion = undefined;
		old?.disconnectEntry();
		this.completion = completion;
		completion?.connectEntry(this);
	}
	getCompletion(): GtkEntryCompletion | undefined { return this.completion; }
	private editing(edit: EntryEdit, apply: () => void): void {
		const previous = this.edit;
		this.edit = edit;
		try {
			apply();
		} finally { this.edit = previous; }
	}
	// the activate keybinding, then the completion's accept_completion_callback
	private activate(): void {
		this.emit('activate');
		this.completion?.accept();
	}
	// gtk_editable_insert_text; positions here and below are characters
	insertText(text: string, position: number): void {
		const chars = [...this.getText()];
		const at = position < 0 ? chars.length : Math.min(position, chars.length);
		this.editing({ inserted: true, complete: true }, () => this.setText(chars.slice(0, at).join('') + text + chars.slice(at).join('')));
	}
	// gtk_editable_delete_selection
	deleteSelection(): void {
		const [start, end] = this.getSelectionBounds();
		if (start === end) return;
		const chars = [...this.getText()];
		this.editing({ inserted: false, complete: true }, () => this.setText(chars.slice(0, start).join('') + chars.slice(end).join('')));
		this.setPosition(start);
	}
	// gtk_editable_select_region: the cursor goes to end, the bound to start
	selectRegion(start: number, end: number): void {
		const text = this.getText();
		const length = [...text].length;
		const clamp = (value: number) => value < 0 || value > length ? length : value;
		const from = utf16Offset(text, clamp(start));
		const to = utf16Offset(text, clamp(end));
		this.input.setSelectionRange(Math.min(from, to), Math.max(from, to), to < from ? 'backward' : 'forward');
	}
	setPosition(position: number): void { this.selectRegion(position, position); }
	getPosition(): number {
		const forward = this.input.selectionDirection !== 'backward';
		return charOffset(this.input.value, (forward ? this.input.selectionEnd : this.input.selectionStart) ?? 0);
	}
	getSelectionBounds(): [number, number] {
		const value = this.input.value;
		return [charOffset(value, this.input.selectionStart ?? 0), charOffset(value, this.input.selectionEnd ?? 0)];
	}
	hasFocus(): boolean { return this.element.ownerDocument.activeElement === this.input; }
	isMapped(): boolean { return this.element.isConnected && this.element.getClientRects().length > 0; }
	// gtk_get_current_event_state: window.event is the event being dispatched
	currentEventState(): number | undefined {
		const event = this.element.ownerDocument.defaultView?.event;
		if (!event) return undefined;
		return 'ctrlKey' in event ? eventModifierState(event as KeyboardEvent | MouseEvent) : 0;
	}
	setIconFromIconName(position: IconPosition, name: string): void {
		const button = this.icons[position];
		clearPixbuf(button);button.dataset.iconName = name;
		button.style.removeProperty('--vgtk-symbolic-png');button.style.removeProperty('--vgtk-entry-png');paintPixbuf(button,'entry-icon');
		button.style.removeProperty('background-image');
		button.style.removeProperty('mask-image');
		button.style.removeProperty('background-color');
		button.hidden = !name;
		button.setAttribute('aria-label', name);
		this.refreshTextRequest();this.queueResize();
	}
	setIconFromUrl(position:IconPosition,url:string,symbolic=false):void {
		const button=this.icons[position];
		clearPixbuf(button);delete button.dataset.iconName;
		button.style.setProperty('--vgtk-symbolic-png',symbolic&&url?'url('+JSON.stringify(url)+')':'none');
		button.style.setProperty('--vgtk-entry-png',!symbolic&&url?'url('+JSON.stringify(url)+')':'none');paintPixbuf(button,'entry-icon');
		button.hidden=!url;
		button.style.backgroundImage=symbolic?'none':'url('+JSON.stringify(url)+')';
		button.style.maskImage=symbolic?'url('+JSON.stringify(url)+')':'none';
		button.style.backgroundColor=symbolic?'currentColor':'transparent';
		this.refreshTextRequest();this.queueResize();
	}
	setIconSensitive(position:IconPosition,value:boolean):void {
		this.setProperty(position+'-icon-sensitive',value);
	}
	getIconSensitive(position:IconPosition):boolean{return this.getProperty(position+'-icon-sensitive')!==false;}
	setIconActivatable(position:IconPosition,value:boolean):void {
		this.setProperty(position+'-icon-activatable',value);
	}
	getIconActivatable(position:IconPosition):boolean{return this.getProperty(position+'-icon-activatable')!==false;}
	setIconTooltipText(position: IconPosition, text: string): void { this.icons[position].title = text; }
	// The completion popup window. The tree view selection is the
	// menu item selected state.
	mapPopup(rows: readonly string[], selected: number): void {
		this.updatePopup(rows, selected);
		this.popup.hidden = false;
		this.grabSeat();
	}
	updatePopup(rows: readonly string[], selected: number): void {
		const items = [...this.popup.children];
		// a hover selection change keeps the row under the pointer in place
		if (items.length === rows.length && items.every((item, index) => item.textContent === rows[index])) {
			items.forEach((item, index) => item.toggleAttribute('data-vgtk-menu-selected', index === selected));
			return;
		}
		this.popup.replaceChildren(...rows.map((text, index) => {
			const item = document.createElement('button');
			item.type = 'button';
			item.className = 'g-menuitem';
			item.tabIndex = -1;
			item.textContent = text;
			item.toggleAttribute('data-vgtk-menu-selected', index === selected);
			return item;
		}));
	}
	unmapPopup(): void {
		this.ungrabSeat();
		this.popup.hidden = true;
		this.popup.replaceChildren();
	}
	private popupRow(target: EventTarget | null): number {
		const item = target instanceof Element ? target.closest('.g-menuitem') : null;
		return item && item.parentElement === this.popup ? [...this.popup.children].indexOf(item) : -1;
	}
	// gtk_entry_completion_list_button_press; a press elsewhere in the
	// popup window reaches gtk_entry_completion_popup_button_press.
	private popupButtonPress(event: PointerEvent): void {
		// the popup takes no focus from the entry
		event.preventDefault();
		event.stopPropagation();
		this.swallowClick();
		const row = this.popupRow(event.target);
		if (row < 0 || !this.completion?.popupButtonPress(row)) this.completion?.popdown();
	}
	// gdk_seat_grab (owner events) with gtk_grab_add on the popup window:
	// keys go to the popup, which hands them to the entry alone, and a press
	// outside the popup pops it down without reaching its target.
	private grabSeat(): void {
		if (this.grab) return;
		this.grab = new AbortController();
		const options = { capture: true, signal: this.grab.signal };
		const doc = this.element.ownerDocument;
		doc.addEventListener('keydown', event => this.grabKeyPress(event), options);
		doc.addEventListener('pointerdown', event => {
			if (event.target instanceof Node && this.popup.contains(event.target)) return;
			event.preventDefault();
			event.stopPropagation();
			this.swallowClick();
			this.completion?.popdown();
		}, options);
	}
	private ungrabSeat(): void {
		this.grab?.abort();
		this.grab = undefined;
	}
	// The release and click of a press the grab consumed belong to no widget.
	private swallowClick(): void {
		this.swallow?.abort();
		const swallow = new AbortController();
		this.swallow = swallow;
		const doc = this.element.ownerDocument;
		const options = { capture: true, signal: swallow.signal };
		const stop = (event: Event) => {
			event.preventDefault();
			event.stopPropagation();
		};
		for (const type of ['mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu']) doc.addEventListener(type, stop, options);
		doc.addEventListener('pointerup', event => {
			stop(event);
			setTimeout(() => swallow.abort(), 0);
		}, options);
		doc.addEventListener('pointercancel', () => swallow.abort(), options);
		doc.addEventListener('pointerdown', () => swallow.abort(), options);
	}
	// gtk_entry_completion_popup_key_event: gtk_widget_event on the entry,
	// then the popup stops the key. GtkEntry's class handler binds Return to
	// activate; Tab focus moves belong to the toplevel, which never sees it.
	private grabKeyPress(event: KeyboardEvent): void {
		event.stopPropagation();
		if (event.isComposing || !this.getProperty<boolean>('sensitive')) return;
		let handled = this.emit('key-press-event', event) === true;
		if (!handled) handled = this.completion?.keyPress(event) ?? false;
		if (!handled && event.key === 'Enter') {
			this.activate();
			handled = true;
		}
		if (handled || event.key === 'Tab') event.preventDefault();
	}
	override dispose(): void { this.iconAlignment.dispose();this.textPaint.dispose();this.requestObserver.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.requestThemeChanged);for(const button of Object.values(this.icons))clearPixbuf(button);this.caret.dispose(); this.setCompletion(undefined); this.ungrabSeat(); this.swallow?.abort(); super.dispose(); }
}
export class GtkSearchEntry extends GtkEntry {
	private timer?: ReturnType<typeof setTimeout>;
	// gtk_search_entry_init adds GTK_STYLE_CLASS_SEARCH to GtkEntry's node.
	constructor(properties: WidgetProperties = {}) { super(properties);this.addCssClass('search'); }
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'text') {
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.emit('search-changed'), 150);
		}
	}
	override dispose(): void { clearTimeout(this.timer); super.dispose(); }
}
