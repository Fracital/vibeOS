// GTK gtk/gtkmnemonichash.c, the mnemonic parts of gtk/gtklabel.c
// (separate_uline_pattern, gtk_label_set_markup_internal), gtk/gtkwidget.c
// (gtk_widget_mnemonic_activate) and gtk/gtkwindow.c (MNEMONICS_DELAY),
// f90db0289333c52b86b08060d6c5ee49742adb28; pango/pango-markup.c text_handler.
// DOM containment replaces GTK's hierarchy-changed registration: a toplevel
// or menu collects the mnemonic labels inside its own element on demand.
import type {GtkWidget} from './widget';

export const GDK_KEY_VoidSymbol=0xffffff;
export const GDK_SHIFT_MASK=1<<0;
export const GDK_CONTROL_MASK=1<<2;
export const GDK_MOD1_MASK=1<<3;
export const GDK_SUPER_MASK=1<<26;
export const GDK_HYPER_MASK=1<<27;
export const GDK_META_MASK=1<<28;
// gtk_accelerator_get_default_mod_mask
export const defaultModMask=GDK_SHIFT_MASK|GDK_CONTROL_MASK|GDK_MOD1_MASK|GDK_SUPER_MASK|GDK_HYPER_MASK|GDK_META_MASK;
export const MNEMONICS_DELAY=300;

const latin1=(cp:number)=>cp>=0x20&&cp<=0x7e||cp>=0xa0&&cp<=0xff;
// gdk_unicode_to_keyval without the legacy keysym table: both sides of a
// mnemonic lookup go through this function, so only the numeric keyval of
// non-Latin-1 characters differs from GDK.
export function unicodeToKeyval(cp:number):number{return latin1(cp)?cp:(0x01000000|cp)>>>0;}
export function keyvalToUnicode(keyval:number):number{
	if(latin1(keyval))return keyval;
	return (keyval&0xff000000)>>>0===0x01000000?keyval&0xffffff:0;
}
export function keyvalToLower(keyval:number):number{
	const cp=keyvalToUnicode(keyval);if(!cp)return keyval;
	const lower=[...String.fromCodePoint(cp).toLowerCase()];
	return lower.length===1?unicodeToKeyval(lower[0].codePointAt(0)!):keyval;
}
const charKeyval=(c:string)=>keyvalToLower(unicodeToKeyval(c.codePointAt(0)!));

export interface UlinePattern{text:string;pattern:string;keyval:number}
// separate_uline_pattern: "__" is a literal "_", every other "_" underlines
// the next character, the first one sets the keyval, and a trailing "_"
// is dropped. The pattern has one entry per character of text.
export function separateUlinePattern(str:string):UlinePattern{
	let text='',pattern='',keyval=GDK_KEY_VoidSymbol,underscore=false;
	for(const c of str){
		if(underscore){
			if(c==='_')pattern+=' ';
			else{pattern+='_';if(keyval===GDK_KEY_VoidSymbol)keyval=charKeyval(c);}
			text+=c;underscore=false;
		}else if(c==='_')underscore=true;
		else{text+=c;pattern+=' ';}
	}
	return {text,pattern,keyval};
}

export function escapeMarkupText(text:string):string{return text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
// gtk_label_pattern_to_attrs: each "_" run is PANGO_UNDERLINE_LOW.
export function ulinePatternMarkup(text:string,pattern:string):string{
	const chars=[...text],marks=[...pattern];let out='',run='';
	chars.forEach((c,i)=>{
		if(marks[i]==='_'){run+=c;return;}
		if(run){out+='<span underline="low">'+escapeMarkupText(run)+'</span>';run='';}
		out+=escapeMarkupText(c);
	});
	if(run)out+='<span underline="low">'+escapeMarkupText(run)+'</span>';
	return out;
}

const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
function entityChar(entity:string):string{
	const name=entity.slice(1,-1);
	if(name.startsWith('#x')||name.startsWith('#X'))return String.fromCodePoint(parseInt(name.slice(2),16)||0xfffd);
	if(name.startsWith('#'))return String.fromCodePoint(parseInt(name.slice(1),10)||0xfffd);
	return entities[name]??entity;
}
export interface MarkupMnemonic{markup:string;keyval:number}
// pango_parse_markup with accel_marker '_', applied to each text chunk
// between tags. An accel character keeps its entity spelling. With show
// false the markers are dropped and no underline is added, which is what
// GTK's display string amounts to while mnemonics are hidden. Unlike
// separate_uline_pattern, a marker that ends a chunk stays literal.
export function markupMnemonic(markup:string,show:boolean):MarkupMnemonic{
	let out='',keyval=GDK_KEY_VoidSymbol,marker=false;
	for(const [token,tag] of markup.matchAll(/(<[^>]*>)|&[#\w]+;|[\s\S]/gu)){
		if(tag){if(marker)out+='_';marker=false;out+=tag;continue;}
		const c=token.startsWith('&')&&token.length>1?entityChar(token):token;
		if(marker){
			marker=false;
			if(c==='_'){out+=token;continue;}
			if(keyval===GDK_KEY_VoidSymbol)keyval=charKeyval(c);
			out+=show?'<span underline="low">'+token+'</span>':token;
		}else if(c==='_')marker=true;
		else out+=token;
	}
	if(marker)out+='_';
	return {markup:out,keyval};
}

export interface LabelDisplay{markup:boolean;text:string;keyval:number}
// gtk_label_recalculate: the displayed string and mnemonic_keyval from
// label, use-markup and use-underline. Hidden mnemonics display plain text,
// so only a shown underline turns a plain label into markup.
export function labelMnemonicDisplay(label:string,useMarkup:boolean,useUnderline:boolean,show:boolean):LabelDisplay{
	if(useMarkup&&useUnderline){const parsed=markupMnemonic(label,show);return {markup:true,text:parsed.markup,keyval:parsed.keyval};}
	if(!useUnderline)return {markup:useMarkup,text:label,keyval:GDK_KEY_VoidSymbol};
	const parsed=separateUlinePattern(label);
	if(show&&parsed.pattern.includes('_'))return {markup:true,text:ulinePatternMarkup(parsed.text,parsed.pattern),keyval:parsed.keyval};
	return {markup:false,text:parsed.text,keyval:parsed.keyval};
}

// gtkmnemonichash.c. Targets keep insertion order; activation moves the
// chosen target to the end so repeated presses cycle (round robin).
export class MnemonicHash<T>{
	private readonly table=new Map<number,T[]>();
	add(keyval:number,target:T):void{
		const targets=this.table.get(keyval)??[];
		if(targets.includes(target))return;
		targets.push(target);this.table.set(keyval,targets);
	}
	remove(keyval:number,target:T):void{
		const targets=this.table.get(keyval);if(!targets)return;
		const index=targets.indexOf(target);if(index<0)return;
		targets.splice(index,1);if(!targets.length)this.table.delete(keyval);
	}
	lookup(keyval:number):readonly T[]{return this.table.get(keyval)??[];}
	keyvals():number[]{return [...this.table.keys()];}
	// _gtk_mnemonic_hash_activate: the first sensitive, mapped and viewable
	// target wins; overloaded is the group_cycling argument.
	activate(keyval:number,usable:(target:T)=>boolean,mnemonicActivate:(target:T,groupCycling:boolean)=>boolean):boolean{
		const targets=this.table.get(keyval);if(!targets)return false;
		let chosen:T|undefined,overloaded=false;
		for(const target of targets){
			if(!usable(target))continue;
			if(chosen!==undefined){overloaded=true;break;}
			chosen=target;
		}
		if(chosen===undefined)return false;
		targets.splice(targets.indexOf(chosen),1);targets.push(chosen);
		return mnemonicActivate(chosen,overloaded);
	}
}

// Labels register by their DOM node. gtk_label_setup_mnemonic adds them on
// hierarchy-changed; here the owner reads them when a key arrives.
export interface MnemonicLabel{
	getMnemonicKeyval():number;
	applyMnemonicsVisible(visible:boolean):void;
}
const labels=new WeakMap<Element,GtkWidget&MnemonicLabel>();
export function registerMnemonicLabel(label:GtkWidget&MnemonicLabel,keyval:number):void{
	if(keyval===GDK_KEY_VoidSymbol){labels.delete(label.element);delete label.element.dataset.vgtkMnemonic;}
	else{labels.set(label.element,label);label.element.dataset.vgtkMnemonic='';}
}
// Labels inside root in document order. A popup menu inside root is a
// separate GtkMenuShell scope (gtk_label_setup_mnemonic skips the window
// when the nearest menu shell is a GtkMenu).
export function mnemonicLabelsIn(root:HTMLElement,menus:'exclude'|'own'='exclude'):(GtkWidget&MnemonicLabel)[]{
	const out:(GtkWidget&MnemonicLabel)[]=[];
	for(const node of root.querySelectorAll('[data-vgtk-mnemonic]')){
		const menu=node.closest('.g-menu'),nested=menu!==null&&menu!==root&&root.contains(menu);
		if(menus==='exclude'?nested:menu!==root)continue;
		const label=labels.get(node);if(label)out.push(label);
	}
	return out;
}
// Brings a hash up to date with the labels currently inside its owner,
// keeping existing targets in their cycling order and appending new ones.
export function syncMnemonicLabels<T>(hash:MnemonicHash<T>,registered:Map<T,number>,current:readonly {target:T;keyval:number}[]):void{
	const now=new Map(current.map(entry=>[entry.target,entry.keyval]));
	for(const [target,keyval] of [...registered]){
		if(now.get(target)===keyval)continue;
		hash.remove(keyval,target);registered.delete(target);
	}
	for(const {target,keyval} of current){
		if(registered.has(target))continue;
		hash.add(keyval,target);registered.set(target,keyval);
	}
}

// gdk keyvals a DOM key event can stand for, most specific first. With
// Alt held some layouts (macOS Option) change event.key, so the physical
// letter or digit from event.code is a fallback.
export function keyEventKeyvals(event:{key:string;code?:string}):number[]{
	const out:number[]=[];
	const chars=[...event.key];
	if(chars.length===1)out.push(charKeyval(chars[0]));
	const code=/^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code??'');
	if(code){const kv=charKeyval((code[1]??code[2]).toLowerCase());if(!out.includes(kv))out.push(kv);}
	return out;
}
export function keyEventModifiers(event:{shiftKey:boolean;ctrlKey:boolean;altKey:boolean;metaKey:boolean}):number{
	return (event.shiftKey?GDK_SHIFT_MASK:0)|(event.ctrlKey?GDK_CONTROL_MASK:0)|(event.altKey?GDK_MOD1_MASK:0)|(event.metaKey?GDK_SUPER_MASK:0);
}
// gtk_main_do_event: Alt_L or Alt_R with no other default modifier shows
// mnemonics after MNEMONICS_DELAY on press and hides them on release.
export function altMnemonicsTransition(event:{type:string;key:string;shiftKey:boolean;ctrlKey:boolean;metaKey:boolean}):'schedule'|'hide'|undefined{
	if(event.key!=='Alt'||event.shiftKey||event.ctrlKey||event.metaKey)return undefined;
	return event.type==='keydown'?'schedule':event.type==='keyup'?'hide':undefined;
}

// gtkwindow.c mnemonics_display_timeout_id.
export interface MnemonicTimers{set(callback:()=>void,ms:number):unknown;clear(id:unknown):void}
const defaultTimers:MnemonicTimers={set:(callback,ms)=>setTimeout(callback,ms),clear:id=>clearTimeout(id as ReturnType<typeof setTimeout>)};
export class MnemonicsDisplayTimeout{
	private id:unknown;
	constructor(private readonly timers:MnemonicTimers=defaultTimers){}
	get pending():boolean{return this.id!==undefined;}
	schedule(callback:()=>void):void{
		if(this.id!==undefined)return;
		this.id=this.timers.set(()=>{this.id=undefined;callback();},MNEMONICS_DELAY);
	}
	cancel():void{if(this.id!==undefined){this.timers.clear(this.id);this.id=undefined;}}
}

// gtk_widget_is_sensitive: the widget and every ancestor.
export function widgetIsSensitive(widget:GtkWidget):boolean{
	for(let w:GtkWidget|undefined=widget;w;w=w.parent)if(w.getProperty('sensitive')===false)return false;
	return true;
}
// gtk_widget_get_mapped plus gdk_window_is_viewable: rendered, and not
// on an unmapped notebook page (those are visibility: hidden).
export function widgetIsViewable(widget:GtkWidget):boolean{
	for(let w:GtkWidget|undefined=widget;w;w=w.parent)if(w.getProperty('visible')===false)return false;
	const element=widget.element;
	if(!element.isConnected||!element.getClientRects().length)return false;
	if(typeof element.checkVisibility==='function')return element.checkVisibility({visibilityProperty:true});
	return getComputedStyle(element).visibility!=='hidden';
}
// gtk_widget_get_can_focus. vgtk widgets that focus an inner node override
// grabFocus; others are focusable when their own node is.
export function widgetCanFocus(widget:GtkWidget):boolean{
	const explicit=widget.getProperty<boolean|undefined>('can-focus');
	if(explicit!==undefined)return explicit;
	let proto=Object.getPrototypeOf(widget);
	while(proto&&!Object.prototype.hasOwnProperty.call(proto,'grabFocus'))proto=Object.getPrototypeOf(proto);
	const overridden=Boolean(proto&&typeof Object.getPrototypeOf(proto)?.grabFocus==='function');
	return overridden||widget.element.tabIndex>=0;
}
// GtkWidgetClass activate_signal: vgtk widgets expose it as activate().
export function widgetHasActivate(widget:GtkWidget):boolean{return typeof (widget as {activate?:unknown}).activate==='function';}
// GTK_IS_NOTEBOOK and GTK_IS_MENU_ITEM by CSS node name, which avoids an
// import cycle between the label and the containers that hold labels.
export const isNotebook=(widget:GtkWidget|undefined)=>Boolean(widget?.element.classList.contains('g-notebook'));
export const isMenuItem=(widget:GtkWidget|undefined)=>Boolean(widget?.element.classList.contains('g-menuitem'));

interface MnemonicActivatable{mnemonicActivate(groupCycling:boolean):boolean}
// gtk_widget_real_mnemonic_activate
export function realMnemonicActivate(widget:GtkWidget,groupCycling:boolean):boolean{
	if(!groupCycling&&widgetHasActivate(widget))(widget as unknown as {activate():void}).activate();
	else if(widgetCanFocus(widget))widget.grabFocus();
	return true;
}
// gtk_widget_mnemonic_activate: an insensitive widget swallows the key;
// a "mnemonic-activate" handler returning true stops the class handler
// (_gtk_boolean_handled_accumulator), as GtkNotebook's tab labels use.
export function widgetMnemonicActivate(widget:GtkWidget,groupCycling:boolean):boolean{
	if(!widgetIsSensitive(widget))return true;
	if(widget.emit('mnemonic-activate',groupCycling)===true)return true;
	const own=(widget as unknown as Partial<MnemonicActivatable>).mnemonicActivate;
	return typeof own==='function'?own.call(widget,groupCycling):realMnemonicActivate(widget,groupCycling);
}
