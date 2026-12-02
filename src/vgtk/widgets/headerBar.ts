// GTK 3.24 gtk/gtkheaderbar.c (b28d16586dcb) and the titlebar parts of
// gtk/gtkwindow.c: gtk_window_set_titlebar, the multipress and drag
// gestures over the title region and gtk_window_titlebar_action.
// The vibeOS frame is the GdkWindow: it moves, iconifies, maximizes and
// closes the toplevel on request (vgtk:client-titlebar and
// vgtk:window-action, handled by platform/sessionPage.ts).
import { GtkContainer } from './container';
import { GtkBox } from './box';
import { GtkButton } from './button';
import { GtkImage } from './image';
import { GtkLabel } from './label';
import { GtkSeparator } from './separator';
import { GtkSettings } from './settings';
import { GtkMenu, GtkMenuItem, GtkCheckMenuItem, GtkSeparatorMenuItem } from './menu';
import type { GtkWidget, WidgetProperties } from './widget';

// gtksettings.c leaves gtk-decoration-layout to the platform; xfsettingsd
// derives Gtk/DecorationLayout from xfwm4's button_layout "O|HMC".
export const defaultDecorationLayout='menu:minimize,maximize,close';
export function decorationLayout():string{
	return GtkSettings.getDefault().getProperty<string>('gtk-decoration-layout')||defaultDecorationLayout;
}

export type HeaderBarWindowButton='icon'|'menu'|'minimize'|'maximize'|'close';
/** The toplevel facts _gtk_header_bar_update_window_buttons reads. */
export interface HeaderBarToplevelState {
	modal:boolean;
	transient:boolean;
	// GdkWindowTypeHint; only 'normal' is a sovereign window
	typeHint:string;
	resizable:boolean;
	deletable:boolean;
	maximized:boolean;
	// gtk_window_set_keep_above, for the window menu's Always on Top
	keepAbove:boolean;
	// _gtk_header_bar_update_window_icon found a window icon
	hasIcon:boolean;
	// gtk_application_get_app_menu, unless gtk-shell-shows-app-menu
	hasAppMenu:boolean;
}
export const defaultToplevelState:HeaderBarToplevelState={modal:false,transient:false,typeHint:'normal',resizable:true,deletable:true,maximized:false,keepAbove:false,hasIcon:false,hasAppMenu:false};

/** _gtk_header_bar_update_window_buttons: the buttons of the start
 * (tokens[0]) and end (tokens[1]) boxes, before text direction. A side
 * whose list is empty gets no box at all. */
export function headerBarWindowButtons(layout:string,state:Partial<HeaderBarToplevelState>={}):{start:HeaderBarWindowButton[];end:HeaderBarWindowButton[]}{
	const s={...defaultToplevelState,...state};
	const sovereign=!s.modal&&!s.transient&&s.typeHint==='normal';
	// g_strsplit (layout_desc, ":", 2)
	const colon=layout.indexOf(':');
	const tokens=colon<0?[layout]:[layout.slice(0,colon),layout.slice(colon+1)];
	const sides:HeaderBarWindowButton[][]=[[],[]];
	tokens.forEach((token,i)=>{
		for(const name of token.split(',')){
			if(name==='icon'&&sovereign&&s.hasIcon)sides[i].push('icon');
			else if(name==='menu'&&s.hasAppMenu&&sovereign)sides[i].push('menu');
			else if(name==='minimize'&&sovereign)sides[i].push('minimize');
			else if(name==='maximize'&&s.resizable&&sovereign)sides[i].push('maximize');
			else if(name==='close'&&s.deletable)sides[i].push('close');
		}
	});
	return {start:sides[0],end:sides[1]};
}

// A press the event widget handles itself (gtkwindow.c gives the window
// gestures only what the widgets under the pointer did not claim).
const claimingWidgets='button,a[href],input,select,textarea,[contenteditable="true"],[contenteditable=""],[role="tab"],[role="menuitem"],.g-menuitem,.g-entry,.g-spinbutton,.g-scale,.g-switch,[data-no-window-drag]';
export function headerBarPressClaimed(target:EventTarget|null,bar:Element):boolean{
	for(let node=target instanceof Element?target:null;node&&node!==bar;node=node.parentElement)if(node.matches(claimingWidgets))return true;
	return !(target instanceof Element)||!bar.contains(target);
}

export type HeaderBarWindowAction='minimize'|'toggle-maximize'|'restore'|'maximize'|'move'|'resize'|'keep-above'|'keep-below-not-above'|'close';
export type WindowMenuItem={kind:'item'|'check';label:string;sensitive:boolean;active?:boolean;action:HeaderBarWindowAction}|{kind:'separator'};
/** gtk_window_do_popup_fallback: the items, their sensitivity and the
 * Always on Top check (a header bar on screen is never iconified). */
export function windowMenuItems(state:Partial<HeaderBarToplevelState>={}):WindowMenuItem[]{
	const s={...defaultToplevelState,...state},maximized=s.maximized,normal=s.typeHint==='normal';
	return [
		{kind:'item',label:'Restore',sensitive:maximized&&s.resizable&&normal,action:'restore'},
		{kind:'item',label:'Move',sensitive:!maximized,action:'move'},
		{kind:'item',label:'Resize',sensitive:s.resizable&&!maximized,action:'resize'},
		{kind:'item',label:'Minimize',sensitive:normal,action:'minimize'},
		{kind:'item',label:'Maximize',sensitive:!maximized&&s.resizable&&normal,action:'maximize'},
		{kind:'separator'},
		{kind:'check',label:'Always on Top',sensitive:!maximized,active:s.keepAbove,action:s.keepAbove?'keep-below-not-above':'keep-above'},
		{kind:'separator'},
		{kind:'item',label:'Close',sensitive:s.deletable,action:'close'},
	];
}
/** Bubbles from the header bar to whatever owns the toplevel frame. */
export interface HeaderBarWindowActionDetail {action:HeaderBarWindowAction}
/** Asks the frame to treat handle as the window's titlebar: move drags
 * start from it, and state reports the frame's window state. The frame
 * stores its unbind function in release. */
export interface ClientTitlebarDetail {
	handle:HTMLElement;
	state(state:Partial<HeaderBarToplevelState>):void;
	release?:()=>void;
}
export interface HeaderBarWindowIcons {icon?:string;minimize?:string;maximize?:string;restore?:string;close?:string}

const iconNames:Record<string,string>={minimize:'window-minimize-symbolic',maximize:'window-maximize-symbolic',restore:'window-restore-symbolic',close:'window-close-symbolic'};
const accessibleNames:Record<string,string>={minimize:'Minimize',maximize:'Maximize',restore:'Restore',close:'Close',menu:'Application menu'};

interface HeaderBarChild {widget:GtkWidget;end:boolean;signal:number}
export class GtkHeaderBar extends GtkContainer {
	private readonly startCell:HTMLElement;
	private readonly titleCell:HTMLElement;
	private readonly endCell:HTMLElement;
	private readonly packed:HeaderBarChild[]=[];
	private labelBox?:GtkBox;
	private titleLabel?:GtkLabel;
	private subtitleLabel?:GtkLabel;
	private customTitle?:GtkWidget;
	private startBox?:GtkBox;
	private endBox?:GtkBox;
	private startSeparator?:GtkSeparator;
	private endSeparator?:GtkSeparator;
	private toplevel:HeaderBarToplevelState={...defaultToplevelState};
	private icons:HeaderBarWindowIcons={};
	private releaseFrame?:()=>void;
	private lastPress={time:-Infinity,x:0,y:0,count:0};
	private ready=false;
	private readonly layoutSignal:number;
	constructor(properties:WidgetProperties={}){
		super({title:null,subtitle:null,'has-subtitle':true,'custom-title':null,'show-close-button':false,'decoration-layout':null,'decoration-layout-set':false,spacing:6,...properties},'headerbar');
		// gtk_header_bar_allocate_contents centers the title over the whole
		// bar and clamps it between the two sides. The fr tracks with a
		// max-content floor do the same split.
		Object.assign(this.element.style,{display:'grid',alignItems:'stretch',columnGap:'0'});
		const cell=(name:string)=>{
			const element=this.element.ownerDocument.createElement('div');
			element.className='vgtk-headerbar-'+name;
			Object.assign(element.style,{display:'flex',flexDirection:'row',alignItems:'stretch',minWidth:'0'});
			this.element.append(element);return element;
		};
		this.startCell=cell('start');this.titleCell=cell('title');this.endCell=cell('end');
		this.titleCell.style.justifyContent='center';
		this.ready=true;
		this.constructLabelBox();
		this.updateWindowButtons();
		this.connect('queue-resize',()=>this.updateLayout());
		// gtk_header_bar_realize: notify::gtk-decoration-layout
		this.layoutSignal=GtkSettings.getDefault().connect('notify::gtk-decoration-layout',()=>this.updateWindowButtons());
		// gtkwindow.c multipress_gesture_pressed_cb runs in the bubble phase;
		// the frame's move binding listens on this element too, so the
		// verdict has to exist before that listener runs.
		this.element.addEventListener('pointerdown',event=>this.titlePress(event as PointerEvent),{capture:true});
	}
	// create_title_box
	private constructLabelBox():void{
		const box=new GtkBox({orientation:'vertical',spacing:0,valign:'center',visible:true});
		const title=new GtkLabel({label:this.getProperty<string|null>('title')??'','single-line-mode':true,ellipsize:'end','width-chars':5,visible:true});
		title.addCssClass('title');
		const subtitle=new GtkLabel({label:this.getProperty<string|null>('subtitle')??'','single-line-mode':true,ellipsize:'end','no-show-all':true});
		subtitle.addCssClass('subtitle');
		subtitle.setVisible(Boolean(this.getProperty('subtitle')));
		box.packStart(title,false,false);box.packStart(subtitle,false,false);
		this.labelBox=box;this.titleLabel=title;this.subtitleLabel=subtitle;
		this.setTitleWidget(box);
	}
	private setTitleWidget(widget:GtkWidget|undefined):void{
		for(const child of this.titleCell.children)(child as HTMLElement).style.flex='';
		this.titleCell.replaceChildren();
		if(!widget)return;
		if(widget.parent!==this){widget.parent=this;this.children.push(widget);}
		widget.element.style.flex='1 1 auto';widget.element.style.minWidth='0';
		this.titleCell.append(widget.element);
		this.updateLayout();
	}
	private detach(widget:GtkWidget):void{
		const index=this.children.indexOf(widget);
		if(index>=0)this.children.splice(index,1);
		widget.parent=undefined;widget.element.style.flex='';widget.element.remove();
	}
	private titleWidget():GtkWidget|undefined{
		return this.customTitle&&this.customTitle.getProperty('visible')?this.customTitle:this.labelBox;
	}
	// grid tracks for gtk_header_bar_allocate_contents
	private updateLayout():void{
		if(!this.ready)return;
		const expands=this.titleWidget()?.computeExpand('horizontal')===true;
		this.element.style.gridTemplateColumns=expands?'max-content minmax(0,1fr) max-content':'minmax(max-content,1fr) minmax(0,max-content) minmax(max-content,1fr)';
		this.element.dataset.vgtkTitleExpands=String(expands);
		const spacing=this.getProperty<number>('spacing')+'px';
		for(const cell of [this.startCell,this.endCell])cell.style.gap=spacing;
		// side[] counts priv->spacing after every visible box and child
		const visible=(end:boolean)=>(end?this.endBox:this.startBox)!==undefined||this.packed.some(c=>c.end===end&&c.widget.getProperty('visible'));
		this.startCell.style.paddingInlineEnd=visible(false)?spacing:'0';
		this.endCell.style.paddingInlineStart=visible(true)?spacing:'0';
		// _gtk_header_bar_update_separator_visibility
		this.startSeparator?.setVisible(this.packed.some(c=>!c.end&&c.widget.getProperty('visible')));
		this.endSeparator?.setVisible(this.packed.some(c=>c.end&&c.widget.getProperty('visible')));
	}
	private pack(widget:GtkWidget,end:boolean):void{
		if(widget===this||widget.parent)throw new Error('Widget already has a parent');
		widget.parent=this;this.children.push(widget);
		const signal=widget.connect('notify::visible',()=>this.updateLayout());
		this.packed.push({widget,end,signal});
		this.placePacked();
		this.emit('add',widget);this.queueResize();
	}
	// gtk_header_bar_reorder_css_node: start children follow the start
	// box in packing order; end children run from the end box inwards
	private placePacked():void{
		this.startCell.replaceChildren(...(this.startBox?[this.startBox.element]:[]),...this.packed.filter(c=>!c.end).map(c=>c.widget.element));
		this.endCell.replaceChildren(...this.packed.filter(c=>c.end).reverse().map(c=>c.widget.element),...(this.endBox?[this.endBox.element]:[]));
		this.updateLayout();
	}
	packStart(widget:GtkWidget):void{this.pack(widget,false);}
	packEnd(widget:GtkWidget):void{this.pack(widget,true);}
	override add(widget:GtkWidget):void{this.packStart(widget);}
	override remove(widget:GtkWidget):void{
		if(widget===this.customTitle){this.setCustomTitle(null);return;}
		const index=this.packed.findIndex(c=>c.widget===widget);
		if(index<0)return;
		widget.disconnect(this.packed[index].signal);
		this.packed.splice(index,1);
		this.detach(widget);
		this.placePacked();
		this.emit('remove',widget);this.queueResize();
	}
	// gtk_header_bar_set_custom_title: the label box exists only while
	// there is no custom title
	setCustomTitle(widget:GtkWidget|null):void{
		if((widget??undefined)===this.customTitle)return;
		if(this.customTitle){const old=this.customTitle;this.customTitle=undefined;this.detach(old);}
		if(widget){
			if(widget.parent)throw new Error('Widget already has a parent');
			if(this.labelBox){const box=this.labelBox;this.labelBox=this.titleLabel=this.subtitleLabel=undefined;this.detach(box);box.destroy();}
			this.customTitle=widget;this.setTitleWidget(widget);
		}else this.constructLabelBox();
		this.setProperty('custom-title',widget);
		this.queueResize();
	}
	getCustomTitle():GtkWidget|null{return this.customTitle??null;}
	setTitle(title:string|null):void{this.setProperty('title',title);}
	getTitle():string|null{return this.getProperty<string|null>('title');}
	setSubtitle(subtitle:string|null):void{this.setProperty('subtitle',subtitle);}
	getSubtitle():string|null{return this.getProperty<string|null>('subtitle');}
	setShowCloseButton(value:boolean):void{this.setProperty('show-close-button',Boolean(value));}
	getShowCloseButton():boolean{return Boolean(this.getProperty('show-close-button'));}
	setDecorationLayout(layout:string|null):void{this.freezeNotify();this.setProperty('decoration-layout',layout);this.setProperty('decoration-layout-set',layout!==null);this.thawNotify();}
	getDecorationLayout():string|null{return this.getProperty<string|null>('decoration-layout');}
	/** The toplevel's window state, as gtk_widget_get_toplevel sees it. */
	setToplevelState(state:Partial<HeaderBarToplevelState>):void{
		const next={...this.toplevel,...state};
		if((Object.keys(next) as (keyof HeaderBarToplevelState)[]).every(key=>next[key]===this.toplevel[key]))return;
		this.toplevel=next;this.updateWindowButtons();
		// the toplevel's window-state-event, for its maximized style class
		this.emit('toplevel-state',{...next});
	}
	getToplevelState():HeaderBarToplevelState{return {...this.toplevel};}
	/** Resolved URLs for the themed icons the window buttons name. */
	setWindowIcons(icons:HeaderBarWindowIcons):void{
		const hadIcon=Boolean(this.icons.icon);this.icons={...icons};
		if(hadIcon!==Boolean(icons.icon))this.setToplevelState({hasIcon:Boolean(icons.icon)});
		this.updateWindowButtons();
	}
	/** gtk_window_set_titlebar: hand the title region to the toplevel's
	 * frame. Returns whether a frame took it. */
	bindToplevelFrame():boolean{
		this.releaseFrame?.();this.releaseFrame=undefined;
		// GTK_STYLE_CLASS_TITLEBAR
		this.addCssClass('titlebar');
		const detail:ClientTitlebarDetail={handle:this.element,state:state=>this.setToplevelState(state)};
		this.element.dispatchEvent(new CustomEvent<ClientTitlebarDetail>('vgtk:client-titlebar',{bubbles:true,detail}));
		this.releaseFrame=detail.release;
		return detail.release!==undefined;
	}
	// gtkwindow.c gtk_window_do_popup_fallback: Broadway has no
	// show_window_menu, so the wasm GTK pops up its own window menu
	private popupWindowMenu(event:PointerEvent):void{
		const menu=new GtkMenu({visible:false});
		for(const entry of windowMenuItems(this.toplevel)){
			if(entry.kind==='separator'){menu.append(new GtkSeparatorMenuItem({visible:true}));continue;}
			const widget=entry.kind==='check'?new GtkCheckMenuItem({label:entry.label,visible:true,active:entry.active,sensitive:entry.sensitive}):new GtkMenuItem({label:entry.label,visible:true,sensitive:entry.sensitive});
			const action=entry.action;
			widget.connect('activate',()=>this.requestWindowAction(action));
			menu.append(widget);
		}
		menu.connect('deactivate',()=>setTimeout(()=>menu.destroy(),0));
		menu.popupAtPointer(event,this,event);
	}
	private requestWindowAction(action:HeaderBarWindowAction):boolean{
		return !this.element.dispatchEvent(new CustomEvent<HeaderBarWindowActionDetail>('vgtk:window-action',{bubbles:true,cancelable:true,detail:{action}}));
	}
	// multipress_gesture_pressed_cb over GTK_WINDOW_REGION_TITLE: a second
	// primary press runs gtk-titlebar-double-click and denies the drag
	private titlePress(event:PointerEvent):void{
		const claimed=headerBarPressClaimed(event.target,this.element);
		let deny=claimed;
		if(!claimed&&event.button===0){
			const settings=GtkSettings.getDefault();
			const time=settings.getProperty<number>('gtk-double-click-time')??400;
			const distance=settings.getProperty<number>('gtk-double-click-distance')??5;
			const last=this.lastPress;
			const count=event.timeStamp-last.time<=time&&Math.abs(event.clientX-last.x)<=distance&&Math.abs(event.clientY-last.y)<=distance?last.count+1:1;
			this.lastPress={time:event.timeStamp,x:event.clientX,y:event.clientY,count};
			if(count>1)deny=true;
			// gtk_window_titlebar_action: toggle-maximize only where the
			// header bar would show a maximize button
			if(count===2&&(settings.getProperty<string>('gtk-titlebar-double-click')??'toggle-maximize').startsWith('toggle-maximize')&&this.toplevel.resizable&&this.toplevel.typeHint==='normal')
				this.requestWindowAction('toggle-maximize');
		}else if(event.button!==0)this.lastPress={time:-Infinity,x:0,y:0,count:0};
		// gtk_window_titlebar_action: gtk-titlebar-right-click (default
		// "menu") on the title region pops up the window menu
		if(!claimed&&event.button===2&&(GtkSettings.getDefault().getProperty<string>('gtk-titlebar-right-click')??'menu')==='menu'){
			event.preventDefault();event.stopPropagation();deny=true;
			this.popupWindowMenu(event);
		}
		const target=event.target;
		if(deny&&target instanceof Element&&!target.hasAttribute('data-no-window-drag')){
			target.setAttribute('data-no-window-drag','');
			setTimeout(()=>target.removeAttribute('data-no-window-drag'),0);
		}
	}
	// _gtk_header_bar_update_window_buttons
	private updateWindowButtons():void{
		if(!this.ready)return;
		for(const box of [this.startBox,this.endBox])box?.destroy();
		this.startBox=this.endBox=this.startSeparator=this.endSeparator=undefined;
		delete this.element.dataset.vgtkWindowButtons;
		if(this.getShowCloseButton()){
			const layout=this.getProperty('decoration-layout-set')?this.getDecorationLayout()??'':decorationLayout();
			const sides=headerBarWindowButtons(layout,this.toplevel);
			this.element.dataset.vgtkWindowButtons=sides.start.join(',')+':'+sides.end.join(',');
			const rtl=this.element.ownerDocument.dir==='rtl';
			for(const [i,names] of [sides.start,sides.end].entries()){
				if(!names.length)continue;
				const box=new GtkBox({orientation:'horizontal',spacing:this.getProperty<number>('spacing'),visible:true});
				box.element.classList.add('vgtk-headerbar-window-buttons');
				for(const name of names){const button=this.windowButton(name);if(button)box.packStart(button,false,false);}
				const separator=new GtkSeparator({orientation:'vertical','no-show-all':true});
				separator.addCssClass('titlebutton');
				box.packStart(separator,false,false);
				if(i===1)box.reorderChild(separator,0);
				box.addCssClass((i===0)!==rtl?'left':'right');
				box.parent=this;
				if(i===0){this.startBox=box;this.startSeparator=separator;}
				else{this.endBox=box;this.endSeparator=separator;}
			}
		}
		this.placePacked();
	}
	private windowButton(name:HeaderBarWindowButton):GtkWidget|undefined{
		if(name==='icon'){
			// a 20x20 GtkImage with the window icon, not a button
			const image=new GtkImage({src:this.icons.icon??'','pixel-size':16,'width-request':20,'height-request':20,valign:'center',visible:true});
			image.addCssClass('titlebutton');image.addCssClass('icon');
			return image;
		}
		const key=name==='maximize'&&this.toplevel.maximized?'restore':name;
		const button=new GtkButton({valign:'center',visible:true});
		button.addCssClass('titlebutton');button.addCssClass(name==='menu'?'appmenu':name);
		// gtk_widget_set_can_focus (button, FALSE)
		button.element.tabIndex=-1;
		button.element.setAttribute('aria-label',accessibleNames[key]);
		const image=new GtkImage({'icon-name':name==='menu'?'application-x-executable-symbolic':iconNames[key],src:(name==='menu'?this.icons.icon:this.icons[key as keyof HeaderBarWindowIcons])??'','pixel-size':16,visible:true});
		button.add(image);
		button.element.dataset.vgtkTitlebutton=name;
		if(name==='minimize')button.connect('clicked',()=>this.requestWindowAction('minimize'));
		else if(name==='maximize')button.connect('clicked',()=>this.requestWindowAction('toggle-maximize'));
		else if(name==='close')button.connect('clicked',()=>this.requestWindowAction('close'));
		return button;
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(!this.ready)return;
		if(name==='title')this.titleLabel?.setText(typeof value==='string'?value:'');
		else if(name==='subtitle'){
			this.subtitleLabel?.setText(typeof value==='string'?value:'');
			this.subtitleLabel?.setVisible(Boolean(value));
		}else if(['show-close-button','decoration-layout','decoration-layout-set','spacing'].includes(name))this.updateWindowButtons();
	}
	override showAll():void{
		super.showAll();
		for(const box of [this.startBox,this.endBox])box?.showAll();
		this.updateLayout();
	}
	override destroy():void{
		this.releaseFrame?.();this.releaseFrame=undefined;
		for(const box of [this.startBox,this.endBox])box?.destroy();
		this.startBox=this.endBox=undefined;
		super.destroy();
	}
	override dispose():void{this.releaseFrame?.();this.releaseFrame=undefined;GtkSettings.getDefault().disconnect(this.layoutSignal);super.dispose();}
}
