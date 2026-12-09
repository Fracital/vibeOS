// GTK 3.24 gtkmenubar.c and gtkmenushell.c, adapted to Appfinder's canonical
// GtkMenu/GtkMenuItem and mnemonic.ts instead of a second menu-shell runtime.
// The Terminal window owns F10 and Alt dispatch through window* methods.
import {GtkContainer} from './container';
import {GtkMenu,GtkMenuItem} from './menu';
import {GtkSettings} from './settings';
import type {GtkWidget,WidgetProperties} from './widget';
import {GDK_SHIFT_MASK,GDK_CONTROL_MASK,GDK_MOD1_MASK,GDK_SUPER_MASK,GDK_HYPER_MASK,GDK_META_MASK,defaultModMask,keyEventModifiers,keyEventKeyvals,mnemonicLabelsIn,altMnemonicsTransition,MnemonicsDisplayTimeout} from './mnemonic';

export interface MenuBarKeyEvent {key:string;code?:string;shiftKey?:boolean;ctrlKey?:boolean;altKey?:boolean;metaKey?:boolean;type?:string}
const modKeys:Record<string,number>={shift:GDK_SHIFT_MASK,control:GDK_CONTROL_MASK,ctrl:GDK_CONTROL_MASK,ctl:GDK_CONTROL_MASK,
	primary:GDK_CONTROL_MASK,alt:GDK_MOD1_MASK,mod1:GDK_MOD1_MASK,super:GDK_SUPER_MASK,hyper:GDK_HYPER_MASK,meta:GDK_META_MASK,release:0};
export function parseMenuBarAccel(text:string):{key:string;mods:number}|undefined{
	let rest=text.trim(),mods=0;
	for(let m=/^<([a-z0-9]+)>/i.exec(rest);m;m=/^<([a-z0-9]+)>/i.exec(rest)){
		const bit=modKeys[m[1].toLowerCase()];if(bit===undefined)return undefined;
		mods|=bit;rest=rest.slice(m[0].length);
	}
	return rest?{key:rest,mods}:undefined;
}
const domNames:Record<string,string>={' ':'space',Enter:'Return',Escape:'Escape',Tab:'Tab',Backspace:'BackSpace',
	ArrowUp:'Up',ArrowDown:'Down',ArrowLeft:'Left',ArrowRight:'Right',PageUp:'Page_Up',PageDown:'Page_Down'};
export function menuBarAccelMatches(event:MenuBarKeyEvent,accel:{key:string;mods:number}):boolean{
	const key=domNames[event.key]??event.key;
	return key.toLowerCase()===accel.key.toLowerCase()&&
		(keyEventModifiers({...event,shiftKey:!!event.shiftKey,ctrlKey:!!event.ctrlKey,altKey:!!event.altKey,metaKey:!!event.metaKey})&defaultModMask)===(accel.mods&defaultModMask);
}

export class GtkMenuBar extends GtkContainer {
	private selected?:GtkMenuItem;
	private keyboardMode=false;
	private mnemonicsVisible=false;
	private readonly altDisplay=new MnemonicsDisplayTimeout();
	private focusedBefore?:HTMLElement;
	private grab?:AbortController;
	constructor(properties:WidgetProperties={}){
		super({'pack-direction':'ltr','child-pack-direction':'ltr',...properties},'menubar');
		Object.assign(this.element.style,{display:'flex',flexDirection:'row',outline:'none'});
		this.element.setAttribute('role','menubar');this.element.tabIndex=-1;
		this.listen('keydown',event=>{
			if(this.selected&&this.shellKeyPress(event as KeyboardEvent)){event.preventDefault();event.stopPropagation();}
		});
		this.listen('pointerdown',event=>{
			const item=this.itemFor(event.target as Node);
			if(item){event.preventDefault();if(item===this.selected)this.deactivate();else this.selectItem(item);}
		});
		this.listen('pointerover',event=>{
			if(!this.selected)return;
			const item=this.itemFor(event.target as Node);
			if(item&&item!==this.selected)this.selectItem(item);
		});
	}
	append(child:GtkWidget):void{this.insert(child,-1);}
	prepend(child:GtkWidget):void{this.insert(child,0);}
	insert(child:GtkWidget,position=-1):void{
		this.add(child);
		// gtkmenubar.c: top-level menu items show a label, not the submenu
		// arrow that ordinary GtkMenu items use for nested menus.
		const arrow=child.element.querySelector<HTMLElement>('.vgtk-menu-arrow');
		if(arrow)arrow.style.display='none';
		const index=Math.trunc(position);
		if(index<0||index>=this.children.length-1)return;
		this.children.pop();this.children.splice(index,0,child);
		this.element.insertBefore(child.element,this.children[index+1].element);
	}
	private items():GtkMenuItem[]{return this.children.filter((child):child is GtkMenuItem=>child instanceof GtkMenuItem&&child.isSelectable());}
	private itemFor(node:Node):GtkMenuItem|undefined{return this.items().find(item=>item.element===node||item.element.contains(node));}
	getSelectedItem():GtkMenuItem|undefined{return this.selected;}
	getKeyboardMode():boolean{return this.keyboardMode;}
	setKeyboardMode(value:boolean):void{this.keyboardMode=Boolean(value);}
	getMnemonicsVisible():boolean{return this.mnemonicsVisible;}
	isViewable():boolean{
		if(!this.element.isConnected||this.element.closest('[hidden]'))return false;
		for(let w:GtkWidget|undefined=this;w;w=w.parent)if(!w.getProperty('visible'))return false;
		return true;
	}
	private openSubmenu(item:GtkMenuItem):void{
		const menu=item.getSubmenu();if(!menu)return;
		if(!menu.getProperty('visible'))menu.popupAtWidget(item,'south-west','north-west');
		menu.setKeyboardMode(this.keyboardMode);
	}
	selectItem(item?:GtkMenuItem):void{
		if(!item){this.deactivate();return;}
		if(item.parent!==this||!item.isSelectable())return;
		if(item===this.selected)return;
		if(!this.selected){
			const active=this.element.ownerDocument.activeElement;
			this.focusedBefore=active instanceof HTMLElement&&!this.element.contains(active)?active:undefined;
			this.grab=new AbortController();
			this.element.ownerDocument.addEventListener('pointerdown',event=>{
				if(!this.element.contains(event.target as Node)&&!this.selected?.getSubmenu()?.containsPopup(event.target as Node))this.deactivate();
			},{capture:true,signal:this.grab.signal});
			this.element.ownerDocument.defaultView?.addEventListener('blur',()=>{this.deactivate();},{signal:this.grab.signal});
		}
		this.selected?.element.removeAttribute('data-vgtk-menu-selected');
		this.selected?.element.removeAttribute('aria-expanded');
		this.selected?.getSubmenu()?.popdown();
		this.selected=item;item.element.setAttribute('data-vgtk-menu-selected','');
		if(item.getSubmenu())item.element.setAttribute('aria-expanded','true');
		this.openSubmenu(item);
	}
	deactivate():void{
		if(!this.selected)return;
		this.selected.element.removeAttribute('data-vgtk-menu-selected');
		this.selected.element.removeAttribute('aria-expanded');
		this.selected.getSubmenu()?.popdown();
		this.selected=undefined;this.keyboardMode=false;
		this.altDisplay.cancel();
		this.setWindowMnemonicsVisible(false);
		this.grab?.abort();this.grab=undefined;
		if(this.focusedBefore?.isConnected)this.focusedBefore.focus({preventScroll:true});
		this.focusedBefore=undefined;
		this.emit('deactivate');
	}
	cancel():void{this.deactivate();this.emit('selection-done');}
	private selectNext(distance:number):void{
		const items=this.items();if(!items.length)return;
		const index=this.selected?items.indexOf(this.selected):-1;
		this.selectItem(items[index<0?(distance>0?0:items.length-1):(index+distance+items.length)%items.length]);
	}
	private shellKeyPress(event:MenuBarKeyEvent):boolean{
		const mods=keyEventModifiers({...event,shiftKey:!!event.shiftKey,ctrlKey:!!event.ctrlKey,altKey:!!event.altKey,metaKey:!!event.metaKey})&defaultModMask;
		if(!mods){
			if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
				const rtl=getComputedStyle(this.element).direction==='rtl';
				this.selectNext((event.key==='ArrowRight')!==rtl?1:-1);return true;
			}
			if(event.key==='ArrowDown'||event.key==='ArrowUp'){
				const menu=this.selected?.getSubmenu();if(menu){this.openSubmenu(this.selected!);return true;}
			}
			if(event.key==='Escape'){this.cancel();return true;}
			if(event.key==='Enter'||event.key===' '){
				const item=this.selected;if(item?.getSubmenu())this.openSubmenu(item);
				else{item?.activate();this.deactivate();this.emit('selection-done');}return true;
			}
		}
		return false;
	}
	// gtk_menu_shell_select_first: the first selectable item, or with
	// search_sensitive FALSE the first visible one even if insensitive
	selectFirst(searchSensitive:boolean):void{
		const item=this.children.find((child):child is GtkMenuItem=>child instanceof GtkMenuItem&&(searchSensitive?child.isSelectable():Boolean(child.getProperty('visible'))));
		if(item&&item.isSelectable())this.selectItem(item);
	}
	windowActivateMenubar(event:MenuBarKeyEvent):boolean{
		const accel=String(GtkSettings.getDefault().getProperty('gtk-menu-bar-accel')??'F10');
		const parsed=parseMenuBarAccel(accel);
		if(!parsed||!menuBarAccelMatches(event,parsed)||!this.isViewable())return false;
		this.keyboardMode=true;
		this.selectItem(this.items()[0]);
		return true;
	}
	windowMnemonicActivate(event:MenuBarKeyEvent,mnemonicModifier=GDK_MOD1_MASK):boolean{
		if(!GtkSettings.getDefault().getProperty('gtk-enable-mnemonics'))return false;
		const mods=keyEventModifiers({...event,shiftKey:!!event.shiftKey,ctrlKey:!!event.ctrlKey,altKey:!!event.altKey,metaKey:!!event.metaKey})&defaultModMask;
		if((mods&~GDK_SHIFT_MASK)!==(mnemonicModifier&defaultModMask))return false;
		const keys=keyEventKeyvals(event);
		const matched=this.items().filter(item=>{
			// Menubar children belong to the window mnemonic scope, not a
			// GtkMenu popup. 'own' only matches labels inside a g-menu.
			const labels=mnemonicLabelsIn(item.element,'exclude');
			return labels.some(label=>keys.includes(label.getMnemonicKeyval()));
		});
		if(!matched.length)return false;
		this.keyboardMode=true;
		const chosen=matched.length>1&&this.selected&&matched.includes(this.selected)
			?matched[(matched.indexOf(this.selected)+1)%matched.length]:matched[0];
		this.selectItem(chosen);
		return true;
	}
	setWindowMnemonicsVisible(visible:boolean):void{
		if(this.mnemonicsVisible===visible)return;
		this.mnemonicsVisible=visible;
		for(const label of mnemonicLabelsIn(this.element,'own'))label.applyMnemonicsVisible(visible);
	}
	windowKeyEvent(event:MenuBarKeyEvent):void{
		if(event.type==='blur'||event.type==='focusout'){
			this.altDisplay.cancel();this.setWindowMnemonicsVisible(false);return;
		}
		const transition=altMnemonicsTransition({type:event.type??'',key:event.key,shiftKey:!!event.shiftKey,ctrlKey:!!event.ctrlKey,metaKey:!!event.metaKey});
		if(transition==='schedule'&&!this.selected)this.altDisplay.schedule(()=>this.setWindowMnemonicsVisible(true));
		else if(transition==='hide'){
			this.altDisplay.cancel();this.setWindowMnemonicsVisible(false);
		}
		// Terminal supplies the existing window key events to this adapter;
		// it does not install an extra document listener or mnemonic registry.
	}
	override dispose():void{this.altDisplay.cancel();this.grab?.abort();this.selected?.getSubmenu()?.popdown();super.dispose();}
}
