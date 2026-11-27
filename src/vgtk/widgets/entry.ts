// GTK gtk/gtkentry.c, gtk/gtksearchentry.c and gtk/gtkentrycompletion.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Native text editing and selection replace the GDK input method.
import { GObject } from '../object';
import { GtkWidget, type WidgetProperties } from './widget';
import {measurePangoFontWidths,UnfocusedEntryTextPaint} from '../theme/paintText';
import {paintPixbuf,clearPixbuf} from '../theme/pixbufPaint';
import {installEntryBorderPaint} from '../theme/entryBorderPaint';
import {IntegerAlignment} from './integerAlignment';
import {EmptyEntryCaret} from './entryCaret';
import {pangoEntryCharPixels} from '../theme/fontMetrics';
import type { GtkTreeStore, TreeIter } from './treeStore';
type IconPosition = 'primary' | 'secondary';

export class GtkEntryCompletion extends GObject {
	private entry?: GtkEntry;
	constructor(properties: Record<string, unknown> = {}) {
		super({ 'text-column': 0, 'minimum-key-length': 1, 'inline-completion': false, 'popup-completion': true, ...properties });
	}
	setModel(model: GtkTreeStore): void { this.setProperty('model', model); }
	setTextColumn(column: number): void { this.setProperty('text-column', column); }
	attach(entry?: GtkEntry): void { this.entry = entry; }
	complete(): void {
		const entry = this.entry;
		const model = this.getProperty<GtkTreeStore>('model');
		const text = entry?.getText() ?? '';
		if (!entry || !model || text.length < this.getProperty<number>('minimum-key-length')) { entry?.showCompletion([]); return; }
		const column = this.getProperty<number>('text-column');
		const matches = model.getRows().map(iter => ({ iter, text: String(model.get(iter, column) ?? '') }))
			.filter(item => item.text.toLocaleLowerCase().startsWith(text.toLocaleLowerCase()));
		entry.showCompletion(this.getProperty('popup-completion') ? matches : []);
	}
	select(iter: TreeIter): void {
		const model = this.getProperty<GtkTreeStore>('model');
		if (this.emit('match-selected', model, iter) !== true) this.entry?.setText(String(model.get(iter, this.getProperty<number>('text-column')) ?? ''));
		this.entry?.showCompletion([]);
	}
}

export class GtkEntry extends GtkWidget {
	readonly input: HTMLInputElement;
	private readonly icons: Record<IconPosition, HTMLButtonElement>;
	private readonly popup: HTMLElement;
	private completion?: GtkEntryCompletion;
	private readonly caret:EmptyEntryCaret;
	private readonly textPaint:UnfocusedEntryTextPaint;
	private readonly requestObserver:ResizeObserver;
	private readonly iconAlignment:IntegerAlignment;
	private readonly requestThemeChanged=()=>this.refreshTextRequest();
	constructor(properties: WidgetProperties = {}, node = 'entry') {
		super({ text: '', 'placeholder-text': '', editable: true, visibility: true, 'width-chars':-1, 'max-width-chars':-1, ...properties }, node);
		this.element.style.display = 'inline-flex';
		this.element.style.position = 'relative';
		installEntryBorderPaint(this.element.ownerDocument);
		this.input = document.createElement('input');
		this.input.className = 'g-entry-text';
		this.input.style.flex = '1 1 auto';
		this.input.style.minWidth = '0';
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
		this.listen('input', () => this.setText(this.input.value), this.input);
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			if (key.key === 'Enter') this.emit('activate');
			if (key.key === 'Escape') this.showCompletion([]);
		}, this.input);
		this.listen('focusout', event => { if (!this.element.contains((event as FocusEvent).relatedTarget as Node | null)) this.showCompletion([]); });
		this.update();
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
		if (name === 'text') { this.emit('changed'); this.completion?.complete(); }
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
	setCompletion(completion?: GtkEntryCompletion): void { this.completion?.attach(); this.completion = completion; completion?.attach(this); }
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
	showCompletion(matches: {iter: TreeIter; text: string}[]): void {
		this.popup.replaceChildren();
		for (const match of matches) {
			const item = document.createElement('button');
			item.type = 'button'; item.className = 'g-menuitem'; item.textContent = match.text;
			item.onpointerdown = event => event.preventDefault();
			item.onclick = () => this.completion?.select(match.iter);
			this.popup.append(item);
		}
		this.popup.hidden = !matches.length;
	}
	override dispose(): void { this.iconAlignment.dispose();this.textPaint.dispose();this.requestObserver.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.requestThemeChanged);for(const button of Object.values(this.icons))clearPixbuf(button);this.caret.dispose(); this.completion?.attach(); super.dispose(); }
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
