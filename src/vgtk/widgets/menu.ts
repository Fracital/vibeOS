// GTK gtk/gtkmenu.c, gtk/gtkmenuitem.c, gtk/gtkcheckmenuitem.c, gtk/gtkradiomenuitem.c.
// DOM overlay replaces GTK popup surfaces; the view owns menu input.
import { GtkContainer, GtkBin } from './container';
import { GtkAccelLabel } from './accelLabel';
import { GtkImage } from './image';
import {imageSource} from './imageSource';
import {applyThemeScope,themeScopeOf,defaultThemeScope} from '../theme/scope';
import { GtkWidget, type WidgetProperties } from './widget';
import {measureDecorationShadow} from './windowRequisition';
import {refreshPangoNaturalSize} from '../theme/paintText';
import {paintPixbuf} from '../theme/pixbufPaint';
import {clearGtkPopupPaint,paintGtkPopup} from '../theme/gtkPopupPaint';
import {GtkLabel} from './label';
import {GtkSettings} from './settings';
import {MnemonicHash,keyEventKeyvals,mnemonicLabelsIn,syncMnemonicLabels,widgetIsSensitive,widgetIsViewable,widgetMnemonicActivate} from './mnemonic';

export type MenuAnchor = 'north-west' | 'north-east' | 'south-west' | 'south-east' | 'north' | 'south' | 'west' | 'east' | 'center';
function anchor(rect: DOMRect, name: MenuAnchor): [number, number] {
	return [name.includes('west') || name === 'west' ? rect.left : name.includes('east') || name === 'east' ? rect.right : rect.left + rect.width / 2,
		name.includes('north') || name === 'north' ? rect.top : name.includes('south') || name === 'south' ? rect.bottom : rect.top + rect.height / 2];
}

// gtk_menu_popup_internal: a popup without a button event (button 0, the
// popup-menu keybinding) starts in keyboard mode. The DOM equivalent is a
// key event or a contextmenu event that no mouse button produced.
function keyboardTrigger(trigger:Event|undefined):boolean{
	if(!trigger)return false;
	if(typeof KeyboardEvent!=='undefined'&&trigger instanceof KeyboardEvent)return true;
	const mouse=trigger as MouseEvent;
	return trigger.type==='contextmenu'&&mouse.button===0&&!mouse.ctrlKey;
}
const currentEvent=(document:Document)=>(document.defaultView as unknown as {event?:Event}|null)?.event;
const openMenus = new Set<GtkMenu>();
function syncMenuOpenState(doc: Document | null | undefined): void {
	doc?.body?.classList.toggle('vo-menu-open', openMenus.size > 0);
}

export class GtkMenu extends GtkContainer {
	private popupListeners?: AbortController;
	private keyboardMode=false;
	private mnemonicsVisible=false;
	private readonly mnemonicHash=new MnemonicHash<GtkWidget>();
	private readonly mnemonicTargets=new Map<GtkWidget,number>();
	private surface?:HTMLElement;
	private decoration?:HTMLElement;
	private focusedBefore?: HTMLElement;
	private submenu?: GtkMenu;
	private owner?: GtkMenuItem;
	// gtk_menu_attach_to_widget: the item whose submenu this is
	attachItem?: GtkMenuItem;
	private selected?:GtkMenuItem;
	// the position gtk_menu_position recomputes for gtk_menu_reposition
	private placement?:{point:()=>[number,number];menuAnchor:MenuAnchor};
	private repositionPending=false;
	private submenuTimer?:ReturnType<typeof setTimeout>;
	private pendingHoverItem?:GtkMenuItem;
	private lastPointer?:{x:number;y:number};
	private aimOrigin?:{x:number;y:number};
	constructor(properties: WidgetProperties = {}) {
		super({'reserve-toggle-size':true,...properties}, 'menu');
		this.element.style.display = 'flex';
		this.element.style.flexDirection = 'column';
		this.element.style.position = 'fixed';
		this.element.style.zIndex = '10000';
		this.element.setAttribute('role', 'menu');
		this.element.tabIndex = -1;
		// GtkMenu draws its background/frame, not a widget focus outline.
		this.element.style.outline='none';
		this.listen('keydown', event => this.key(event as KeyboardEvent));
	}
	override add(child: GtkWidget): void {
		super.add(child);
		this.scheduleReposition();
	}
	override remove(child: GtkWidget): void {
		if (this.selected === child) {
			this.selected.element.removeAttribute('data-vgtk-menu-selected');
			this.selected = undefined;
		}
		if (this.pendingHoverItem === child) this.clearSubmenuTimer();
		if (this.submenu?.owner === child) {
			this.submenu.popdown();
			this.submenu = undefined;
		}
		super.remove(child);
		this.scheduleReposition();
	}
	append(child: GtkWidget): void { this.add(child); }
	// gtk_menu_shell_prepend / gtk_menu_shell_insert: g_list_insert order, a
	// negative or too large position appends
	prepend(child: GtkWidget): void { this.insert(child, 0); }
	insert(child: GtkWidget, position: number): void {
		this.add(child);
		const index = Math.trunc(position);
		if (index < 0 || index >= this.children.length - 1) return;
		this.children.pop(); this.children.splice(index, 0, child);
		this.element.insertBefore(child.element, this.children[index + 1].element);
	}
	private items(): GtkMenuItem[] { return this.children.filter((child): child is GtkMenuItem => child instanceof GtkMenuItem && child.isSelectable()); }
	// GtkMenuShell owns a single active item. DOM focus stays on the
	// shell until an actual pointer or keyboard selection, not on item 0
	// when the popup is mapped (gtk_menu_popup_internal).
	selectItem(item?:GtkMenuItem):void{
		this.clearSubmenuTimer();
		if(item&&!this.items().includes(item))return;
		if(this.selected!==item){
			this.selected?.element.removeAttribute('data-vgtk-menu-selected');
			if(this.submenu&&this.submenu.owner!==item){this.submenu.popdown();this.submenu=undefined;}
			this.selected=item;
			item?.element.setAttribute('data-vgtk-menu-selected','');
			this.updateMnemonics();
		}
		(item??this).grabFocus();
	}
	clearSubmenuTimer():void{
		if(this.submenuTimer!==undefined){clearTimeout(this.submenuTimer);this.submenuTimer=undefined;}
		this.pendingHoverItem=undefined;
	}
	private isMovingTowardSubmenu(x:number,y:number):boolean{
		const sub=this.submenu;
		if(!sub?.getProperty('visible')||!this.aimOrigin)return false;
		const subRect=sub.element.getBoundingClientRect();
		if(subRect.width<=0||subRect.height<=0)return false;
		const parentRect=this.element.getBoundingClientRect();
		const toRight=subRect.left>=parentRect.left;
		const edgeX=toRight?subRect.left:subRect.right;
		const origin=this.aimOrigin;
		if(toRight?x<=origin.x:x>=origin.x)return false;
		if(this.lastPointer&&(toRight?x<this.lastPointer.x-1:x>this.lastPointer.x+1))return false;
		const pad=16;
		const ax=origin.x,ay=origin.y;
		const bx=edgeX,by=subRect.top-pad;
		const cx=edgeX,cy=subRect.bottom+pad;
		const cross=(px:number,py:number,qx:number,qy:number,rx:number,ry:number)=>
			(px-rx)*(qy-ry)-(qx-rx)*(py-ry);
		const d1=cross(x,y,ax,ay,bx,by);
		const d2=cross(x,y,bx,by,cx,cy);
		const d3=cross(x,y,cx,cy,ax,ay);
		const hasNeg=d1<0||d2<0||d3<0;
		const hasPos=d1>0||d2>0||d3>0;
		return !(hasNeg&&hasPos);
	}
	private handlePointerMove(event:PointerEvent):void{
		const cur={x:event.clientX,y:event.clientY};
		if(this.submenu?.getProperty('visible')){
			if(!this.pendingHoverItem&&this.selected===this.submenu.owner){
				this.aimOrigin=cur;
			}else if(this.pendingHoverItem&&!this.isMovingTowardSubmenu(cur.x,cur.y)){
				const target=this.pendingHoverItem;
				this.clearSubmenuTimer();
				this.selectItem(target);
				if(target.getSubmenu()){
					this.aimOrigin=cur;
					target.openSubmenu();
				}
			}
		}
		this.lastPointer=cur;
	}
	hoverItem(item:GtkMenuItem,event?:PointerEvent):void{
		if(!item.isSelectable())return;
		if(this.submenu?.getProperty('visible')&&this.submenu.owner!==item){
			if(event&&this.isMovingTowardSubmenu(event.clientX,event.clientY)){
				this.pendingHoverItem=item;
				if(this.submenuTimer!==undefined)clearTimeout(this.submenuTimer);
				this.submenuTimer=setTimeout(()=>{
					const target=this.pendingHoverItem;
					this.submenuTimer=undefined;
					this.pendingHoverItem=undefined;
					if(!target||!this.getProperty('visible'))return;
					this.selectItem(target);
					if(target.getSubmenu())target.openSubmenu();
				},300);
				return;
			}
		}
		this.clearSubmenuTimer();
		this.selectItem(item);
		if(item.getSubmenu()){
			if(event)this.aimOrigin={x:event.clientX,y:event.clientY};
			item.openSubmenu();
		}
	}
	// _gtk_menu_shell_set_keyboard_mode / _get_keyboard_mode
	setKeyboardMode(value:boolean):void{this.keyboardMode=Boolean(value);}
	getKeyboardMode():boolean{return this.keyboardMode;}
	// The menu's popup GtkWindow mnemonics-visible, as labels read it.
	getMnemonicsVisible():boolean{return this.mnemonicsVisible;}
	private refocusing=false;
	// the widget popupAtWidget anchored this menu at (a menu bar item for a menu bar's menus)
	private anchorWidget?:GtkWidget;
	// the innermost open submenu of this hierarchy (a visited set stops a
	// stale submenu link that leads back up)
	private innermostMenu():GtkMenu{
		let menu:GtkMenu=this;const seen=new Set<GtkMenu>([this]);
		while(menu.submenu?.getProperty('visible')&&!seen.has(menu.submenu)){menu=menu.submenu;seen.add(menu);}
		return menu;
	}
	private parentMenu():GtkMenu|undefined{const parent=this.owner?.parent;return parent instanceof GtkMenu?parent:undefined;}
	private applyMnemonicsVisible(visible:boolean):void{
		this.mnemonicsVisible=visible;
		for(const label of mnemonicLabelsIn(this.element,'own'))label.applyMnemonicsVisible(visible);
	}
	// _gtk_menu_shell_update_mnemonics: keyboard mode spreads up the menu
	// chain, and only the innermost menu with an active item (or a mapped
	// top-level popup) shows underlines.
	private updateMnemonics():void{
		let found=false;
		for(let target:GtkMenu|undefined=this;target;target=target.parentMenu()){
			if(this.keyboardMode)target.keyboardMode=true;
			const visible=target.keyboardMode&&(Boolean(target.selected)&&!found||target===this&&!target.parentMenu()&&Boolean(target.getProperty('visible')));
			target.applyMnemonicsVisible(visible);
			if(target.selected)found=true;
		}
	}
	// gtk_menu_shell_activate_mnemonic: the plain key, no Alt, in the menu
	// that has the active item.
	private activateMnemonic(event:KeyboardEvent):boolean{
		if(event.ctrlKey||event.altKey||event.metaKey||!GtkSettings.getDefault().getProperty('gtk-enable-mnemonics'))return false;
		const parent=this.parentMenu();
		if(!this.selected&&parent)return parent.activateMnemonic(event);
		syncMnemonicLabels(this.mnemonicHash,this.mnemonicTargets,mnemonicLabelsIn(this.element,'own').map(label=>({target:label as GtkWidget,keyval:label.getMnemonicKeyval()})));
		const usable=(widget:GtkWidget)=>widgetIsSensitive(widget)&&widgetIsViewable(widget);
		return keyEventKeyvals(event).some(keyval=>this.mnemonicHash.activate(keyval,usable,widgetMnemonicActivate));
	}
	leaveItem(item:GtkMenuItem):void{
		if(this.pendingHoverItem===item)this.clearSubmenuTimer();
		// gtk_menu_shell_leave_notify deselects ordinary items; preserve
		// submenu parents while crossing into their detached popup.
		if(this.selected===item&&!item.element.hasAttribute('aria-haspopup'))this.selectItem();
	}
	private key(event: KeyboardEvent): void {
		// gtk_menu_shell_key_press
		this.keyboardMode=true;
		const items = this.items();
		const index = this.selected?items.indexOf(this.selected):-1;
		if (event.key === 'Escape' || event.key === 'ArrowLeft' && this.owner) { this.popdown(); event.preventDefault(); event.stopPropagation(); }
		// gtkmenu.c binds Home and End (and their keypad keys) to move-scroll
		// GTK_SCROLL_START and GTK_SCROLL_END: gtk_menu_real_move_scroll
		// selects the first or last selectable item
		else if ((event.key === 'Home' || event.key === 'End') && !event.ctrlKey && !event.altKey && !event.metaKey) {
			const target = event.key === 'Home' ? items[0] : items[items.length - 1];
			if (target) this.selectItem(target);
			event.preventDefault(); event.stopPropagation();
		}
		else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			const next = index < 0 ? (event.key==='ArrowDown'?0:items.length-1) : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
			if(items[next])this.selectItem(items[next]); event.preventDefault(); event.stopPropagation();
		} else if (event.key === 'ArrowRight' && index >= 0) { items[index].openSubmenu(true); event.preventDefault();event.stopPropagation(); }
		else if ((event.key === 'Enter' || event.key === ' ') && index >= 0) { items[index].activate(); event.preventDefault();event.stopPropagation(); }
		else if (!event.isComposing&&this.activateMnemonic(event)) { event.preventDefault();event.stopPropagation(); }
	}
	private place(x: number, y: number, menuAnchor: MenuAnchor, anchorNode?:Element,trigger?:Event): void {
		const document = this.element.ownerDocument;
		const parentMenu=this.parentMenu();
		this.keyboardMode=parentMenu?parentMenu.keyboardMode:keyboardTrigger(trigger??currentEvent(document));
		this.focusedBefore = document.activeElement as HTMLElement | null ?? undefined;
		// GTK popups have their own CSS context, even outside the parent widget tree.
		const scope=this.getProperty<string|undefined>('theme-scope')??themeScopeOf(anchorNode)??themeScopeOf(this.owner?.element)??themeScopeOf(this.parent?.element)??themeScopeOf(this.focusedBefore)??defaultThemeScope;
		applyThemeScope(this.element,scope);
		// gtk_menu_init creates an undecorated GTK_WINDOW_POPUP with CSD.
		// Its decoration owns the shadow, and its child owns the menu box.
		// GtkPopover currently uses this class for input only.
		if(!this.element.classList.contains('g-popover')){
			if(!this.surface){
				this.surface=document.createElement('div');
				this.surface.className='g-window background csd popup vgtk-menu-surface';
				this.decoration=document.createElement('div');this.decoration.className='g-decoration';
				Object.assign(this.surface.style,{position:'fixed',display:'flex',flexDirection:'column',width:'max-content',zIndex:'10000',pointerEvents:'none',boxSizing:'content-box',margin:'0',border:'0',background:'transparent',backgroundColor:'transparent',boxShadow:'none'});
				Object.assign(this.decoration.style,{position:'absolute',margin:'0',pointerEvents:'none'});
				this.surface.append(this.decoration,this.element);
				Object.assign(this.element.style,{position:'relative',left:'auto',top:'auto',zIndex:'1',pointerEvents:'auto',margin:'0'});
			}
			applyThemeScope(this.surface,scope);
			this.surface.classList.toggle('vgtk-menubar-popup',this.anchorWidget?.parent?.element.getAttribute('role')==='menubar');
			this.surface.style.display='flex';
			if(!this.surface.isConnected)document.body.append(this.surface);
			clearGtkPopupPaint(this.surface);
			const e=measureDecorationShadow(this.decoration!,true);
			Object.assign(this.surface.style,{padding:[e.top,e.right,e.bottom,e.left].map(v=>v+'px').join(' ')});
			Object.assign(this.decoration!.style,{top:e.top+'px',right:e.right+'px',bottom:e.bottom+'px',left:e.left+'px'});
		}else if (!this.element.isConnected) document.body.append(this.element);
		this.showAll();
		openMenus.add(this);
		syncMenuOpenState(document);
		this.layout(x,y,menuAnchor);
		this.popupListeners?.abort();
		this.popupListeners = new AbortController();
		this.element.addEventListener('pointermove', event => {
			this.handlePointerMove(event as PointerEvent);
		}, { signal: this.popupListeners.signal });
		if (parentMenu) {
			this.element.addEventListener('pointerenter', () => {
				parentMenu.clearSubmenuTimer();
			}, { signal: this.popupListeners.signal });
		}
		const inMenuBar = this.anchorWidget?.parent?.element.getAttribute('role') === 'menubar';
		if (!parentMenu && !inMenuBar) {
			document.defaultView?.addEventListener('blur', () => {
				if (this.getProperty('visible')) this.popdown();
			}, { signal: this.popupListeners.signal });
			document.addEventListener('pointerdown', event => {
				if (this.containsPopup(event.target as Node)) return;
				const anchor = this.anchorWidget?.element;
				const isNode = (value: unknown): value is Node => Boolean(value && (typeof Node !== 'function' || value instanceof Node));
				const onAnchor = Boolean(anchor && isNode(event.target) && anchor.contains(event.target));
				this.popdown();
				if (onAnchor && event.button === 0) {
					event.stopPropagation();
					event.preventDefault();
					const swallow = (e: Event) => {
						if (anchor && isNode(e.target) && anchor.contains(e.target)) {
							e.stopPropagation();
							e.preventDefault();
						}
					};
					document.addEventListener('click', swallow, true);
					const release = () => setTimeout(() => document.removeEventListener('click', swallow, true), 0);
					document.addEventListener('pointerup', release, { capture: true, once: true });
				}
			}, { capture: true, signal: this.popupListeners.signal });
		}
		// A menu bar's menus (anchored at a GtkMenuBar item) share the bar's
		// own key and focus handling, and a GtkPopover does not grab here.
		const grab=!parentMenu&&!this.owner&&!this.element.classList.contains('g-popover')&&!inMenuBar;
		// gtk_menu_popup_internal grabs the keyboard (gtk_grab_add and
		// gdk_seat_grab of the menu's window): keys go to the menu hierarchy
		// wherever the DOM focus is, the innermost open submenu first. The
		// right-click or press that opened the menu can leave the focus on
		// its trigger, and keys sent then went to the page.
		if(grab)document.addEventListener('keydown', event => {
			if (event.defaultPrevented || this.containsPopup(event.target as Node)) return;
			this.innermostMenu().key(event as KeyboardEvent);
		}, { capture: true, signal: this.popupListeners.signal });
		// The grab also keeps the focus: a frame (an HTML window's iframe)
		// that takes it while the menu is up would get the keys meant for
		// the menu. Only a focus change from outside every menu is undone,
		// once per change, so two grabbing menus cannot trade the focus.
		if(grab)document.addEventListener('focusin', event => {
			const target = event.target as Element | null;
			if (this.refocusing || !this.getProperty('visible') || this.containsPopup(target as Node) || target?.closest?.('.g-menu,.vgtk-menu-surface')) return;
			const menu = this.innermostMenu();
			this.refocusing = true;
			try { (menu.selected ?? menu).grabFocus(); } finally { this.refocusing = false; }
		}, { capture: true, signal: this.popupListeners.signal });
		this.selectItem();
		this.updateMnemonics();
		if(this.surface&&this.decoration)paintGtkPopup(this.surface,this.decoration,this.element);
	}
	// the measuring and placing half of gtk_menu_position
	private layout(x:number,y:number,menuAnchor:MenuAnchor):void{
		const document=this.element.ownerDocument;
		const view = document.defaultView!, surface=this.surface??this.element;
		surface.style.left='0px';
		surface.style.top='0px';
		this.element.style.width='max-content';
		this.element.style.maxWidth='calc(100vw - 2px)';
		refreshPangoNaturalSize(this.element);
		const items=this.measureColumns();
		// gtk_menu_get_preferred_width reserves two toggle columns, but
		// gtk_menu_item_allocate subtracts only the leading toggle and any
		// real submenu arrow. Keep that measured menu width while allocating
		// the full remaining child rectangle (including accelerator space).
		const measuredWidth = Math.ceil(parseFloat(getComputedStyle(this.element).width));
		this.element.style.width = Number.isFinite(measuredWidth) && measuredWidth > 0 ? measuredWidth + 'px' : getComputedStyle(this.element).width;
		for(const item of items)item.allocateChild();
		const rect = this.element.getBoundingClientRect();
		const [ax, ay] = anchor(new DOMRect(0, 0, rect.width, rect.height), menuAnchor);
		const bounds=surface.getBoundingClientRect();
		let targetX = x - ax;
		let targetY = y - ay;
		if (this.owner) {
			const ownerRect = this.owner.element.getBoundingClientRect();
			// Match GTK3 horizontal-offset (-2px) so submenus overlap their parent
			// border cleanly without a gap, flipping left when needed.
			targetX = ownerRect.right - 2 + rect.width <= view.innerWidth
				? ownerRect.right - 2
				: Math.max(0, ownerRect.left - rect.width + 2);
			targetY = ownerRect.top;
		} else if (!this.anchorWidget) {
			if (targetX + rect.width > view.innerWidth && x - rect.width >= 0) targetX = x - rect.width;
			if (targetY + rect.height > view.innerHeight && y - rect.height >= 0) targetY = y - rect.height;
		}
		const finalX = Math.max(0, Math.min(targetX, view.innerWidth - rect.width));
		const finalY = Math.max(0, Math.min(targetY, view.innerHeight - rect.height));
		surface.style.left = Math.round(finalX - (rect.left - bounds.left)) + 'px';
		surface.style.top = Math.round(finalY - (rect.top - bounds.top)) + 'px';
	}
	// Schedule a microtask reposition when items or icons change while the
	// menu is open, so column widths (toggle/icon spacing) never collapse.
	scheduleReposition():void{
		if(this.repositionPending||!this.getProperty('visible')||!this.element.isConnected||!this.placement)return;
		this.repositionPending=true;
		queueMicrotask(()=>{
			if(!this.repositionPending)return;
			this.repositionPending=false;
			this.reposition();
		});
	}
	// gtk_menu_reposition: an open (drawable) menu whose contents changed is
	// measured and placed again against the anchor it was popped up at
	reposition():void{
		this.repositionPending=false;
		if(!this.getProperty('visible')||!this.element.isConnected||!this.placement)return;
		const [x,y]=this.placement.point();
		if(this.surface)clearGtkPopupPaint(this.surface);
		this.layout(x,y,this.placement.menuAnchor);
		if(this.surface&&this.decoration)paintGtkPopup(this.surface,this.decoration,this.element);
	}
	// gtk_menu_get_preferred_width: all visible items share the maximum
	// indicator and accelerator requisitions, with a matching trailing
	// indicator allowance. Query the theme's real check gadget when none
	// of the items has one (ordinary menus reserve toggle size).
	private measureColumns():GtkMenuItem[]{
		const items=this.children.filter((child):child is GtkMenuItem=>child instanceof GtkMenuItem&&child.getProperty('visible'));
		let toggle=Math.max(0,...items.map(item=>item.toggleWidth()));
		if(toggle===0&&this.getProperty('reserve-toggle-size')){
			const probe=new GtkCheckMenuItem({visible:true});
			probe.element.style.position='absolute';
			probe.element.style.visibility='hidden';
			this.element.append(probe.element);
			toggle=probe.toggleWidth();
			probe.destroy();
		}
		const accel=Math.max(0,...items.map(item=>item.accelWidth()));
		for(const item of items)item.allocateColumns(toggle,accel);
		return items;
	}
	containsPopup(node: Node): boolean { return this.element.contains(node) || Boolean(this.submenu?.containsPopup(node)); }
	// trigger is gtk_menu_popup_at_pointer's trigger_event; it defaults
	// to the event being dispatched, as gtk_get_current_event.
	popupAtPointer(event: {clientX: number; clientY: number;target?:EventTarget|null},owner?:GtkWidget,trigger?:Event): void {
		const target=owner?.element??(event.target instanceof Element?event.target:this.element.ownerDocument.elementFromPoint(event.clientX,event.clientY)??undefined);
		this.anchorWidget=undefined;
		const offset=this.element.classList.contains('g-popover')?0:1;
		const x=event.clientX+offset,y=event.clientY+offset;
		this.placement={point:()=>[x,y],menuAnchor:'north-west'};
		this.place(x,y,'north-west',target,trigger??(typeof Event!=='undefined'&&event instanceof Event?event:undefined));
	}
	popupAtWidget(widget: GtkWidget, widgetAnchor: MenuAnchor = 'south-west', menuAnchor: MenuAnchor = 'north-west',trigger?:Event): void {
		this.anchorWidget=widget;
		this.placement={point:()=>anchor(widget.element.getBoundingClientRect(),widgetAnchor),menuAnchor};
		const [x, y] = anchor(widget.element.getBoundingClientRect(), widgetAnchor);
		this.place(x, y, menuAnchor,widget.element,trigger);
	}
	openSubmenu(owner: GtkMenuItem, menu: GtkMenu,keyboard=false): void {
		this.selectItem(owner);
		if (this.submenu !== menu) this.submenu?.popdown();
		this.submenu = menu;
		menu.owner = owner;
		if(!menu.getProperty('visible')){
			// Match GTK3 gtkmenu.c horizontal-offset (-2px) so submenus overlap their
			// parent menu border cleanly without a visible gap.
			menu.anchorWidget=owner;
			menu.placement={point:()=>{const [x,y]=anchor(owner.element.getBoundingClientRect(),'north-east');return [x-2,y];},menuAnchor:'north-west'};
			const [x,y]=anchor(owner.element.getBoundingClientRect(),'north-east');
			menu.place(x-2,y,'north-west',owner.element);
		}
		if(keyboard)menu.selectItem(menu.items()[0]);
	}
	popdown(): void {
		this.repositionPending=false;
		this.clearSubmenuTimer();
		this.aimOrigin=undefined;
		this.lastPointer=undefined;
		openMenus.delete(this);
		syncMenuOpenState(this.element.ownerDocument);
		if (!this.getProperty('visible')) return;
		this.submenu?.popdown(); this.submenu = undefined;
		this.selected?.element.removeAttribute('data-vgtk-menu-selected');this.selected=undefined;
		this.popupListeners?.abort(); this.popupListeners = undefined;
		this.hide();
		// gtk_menu_shell_deactivate leaves keyboard mode.
		this.keyboardMode=false;this.updateMnemonics();
		if(this.surface){clearGtkPopupPaint(this.surface);this.surface.style.display='none';}
		this.emit('deactivate');
		const parentMenu=this.parentMenu();
		if (parentMenu?.getProperty('visible')) {
			(this.owner ?? parentMenu).grabFocus();
		} else if (this.focusedBefore?.isConnected) {
			this.focusedBefore.focus({preventScroll: true});
		}
	}
	popdownChain(): void {
		const parent = this.owner?.parent;
		this.popdown();
		if (parent instanceof GtkMenu) parent.popdownChain();
	}
	// gtk_menu_shell_activate_item with deactivate: every shell from this
	// menu up to the menu bar is taken down before the item activates, so
	// focus is back on the window when the action runs (an action that
	// opens a window, Edit > Preferences, then keeps the focus)
	deactivateChain(): void {
		let top: GtkMenu = this;
		for (let parent = top.parentMenu(); parent; parent = top.parentMenu()) top = parent;
		const bar = (top.owner ?? top.attachItem)?.parent as unknown as {deactivate?:()=>void} | undefined;
		this.popdownChain();
		if (bar && !(bar instanceof GtkMenu) && typeof bar.deactivate === 'function') bar.deactivate();
	}
	override dispose(): void { this.repositionPending=false; this.clearSubmenuTimer(); this.aimOrigin=undefined; this.lastPointer=undefined; openMenus.delete(this); syncMenuOpenState(this.element.ownerDocument); this.popupListeners?.abort(); this.submenu?.popdown();this.surface?.remove(); super.dispose(); }
}

export class GtkMenuItem extends GtkBin {
	private labelWidget?: GtkAccelLabel;
	protected toggleNode?: HTMLElement;
	private readonly leading:HTMLElement;
	private readonly trailing:HTMLElement;
	private readonly accelerator:HTMLElement;
	private arrow?:HTMLElement;
	private arrowResize?:ResizeObserver;
	private submenu?: GtkMenu;
	constructor(properties: WidgetProperties = {}, node = 'menuitem') {
		super({ label: '', 'use-underline': false, accelerator:'', ...properties }, node);
		this.element.setAttribute('role', 'menuitem');
		this.element.tabIndex = -1;
		// GtkMenuItem selection is PRELIGHT, not gtk_render_focus.
		this.element.style.outline='none';
		this.element.style.display = 'flex';
		this.element.style.alignItems='center';
		this.leading=document.createElement('span');
		this.trailing=document.createElement('span');
		this.accelerator=document.createElement('span');
		this.accelerator.className='g-accelerator';
		for(const slot of [this.leading,this.trailing,this.accelerator])slot.style.flex='0 0 auto';
		this.element.append(this.leading,this.accelerator,this.trailing);
		this.updateAccelerator();
		this.setLabel(String(this.getProperty('label') ?? ''));
		this.listen('click', event => { event.stopPropagation(); this.activate(); });
		this.listen('pointerenter', event => {
			if (!this.getProperty('sensitive')) return;
			if (this.parent instanceof GtkMenu) this.parent.hoverItem(this, event as PointerEvent);
			else { this.grabFocus(); if (this.submenu) this.openSubmenu(); }
		});
		this.listen('pointerleave', () => {if(this.parent instanceof GtkMenu)this.parent.leaveItem(this);});
	}
	setLabel(label: string): void {
		if (this.getProperty('label') !== label) this.setProperty('label', label);
		if (!this.labelWidget && !this.getChild()) {
			this.labelWidget = new GtkAccelLabel({label, 'use-underline':Boolean(this.getProperty('use-underline')), visible: true, xalign: 0, accelerator:this.getProperty('accelerator')});
			super.add(this.labelWidget);this.placeContent();
		} else if (this.getProperty('use-underline')) this.labelWidget?.setTextWithMnemonic(label);
		else this.labelWidget?.setText(label);
	}
	// gtk_menu_item_set_use_underline applies to any GtkLabel child.
	setUseUnderline(value:boolean):void{this.setProperty('use-underline',Boolean(value));}
	getUseUnderline():boolean{const child=this.getChild();return child instanceof GtkLabel?child.getUseUnderline():Boolean(this.getProperty('use-underline'));}
	override add(child: GtkWidget): void { this.labelWidget?.destroy(); this.labelWidget = undefined; super.add(child);this.placeContent(); }
	override remove(child:GtkWidget):void{
		if(child instanceof GtkAccelLabel&&child===this.getChild())child.setAccelHost();
		super.remove(child);
		if(child===this.labelWidget)this.labelWidget=undefined;
		this.updateAccelerator();
	}
	private placeContent():void{
		const child=this.getChild();
		if(child){child.element.style.flex='1 1 auto';this.element.insertBefore(child.element,this.accelerator);}
		if(child instanceof GtkAccelLabel){this.accelerator.className='vgtk-menu-accel-slot';this.accelerator.replaceChildren();this.accelerator.style.paddingInlineStart='0';child.setAccelHost(this.accelerator);}
		else this.updateAccelerator();
	}
	private updateAccelerator():void{
		if(!this.accelerator)return;
		const text=String(this.getProperty('accelerator')??'');
		const label=this.getChild();if(label instanceof GtkAccelLabel){label.setProperty('accelerator',text);return;}
		this.accelerator.className='g-accelerator';this.accelerator.textContent=text;
		this.accelerator.style.paddingInlineStart=text?'3px':'0';
		this.accelerator.style.whiteSpace='nowrap';
		this.accelerator.style.textAlign='end';
	}
	private outerWidth(node:HTMLElement|undefined):number{
		if(!node||getComputedStyle(node).display==='none')return 0;
		const style=getComputedStyle(node);
		return Math.ceil(node.getBoundingClientRect().width+(parseFloat(style.marginLeft)||0)+(parseFloat(style.marginRight)||0));
	}
	toggleWidth():number{
		const width=this.outerWidth(this.toggleNode);
		if(!width||!this.toggleNode)return 0;
		// Arc zeros margin on menu check/radio indicators; add toggle spacing so labels align with icons and never touch indicators.
		const marginRight=parseFloat(getComputedStyle(this.toggleNode).marginRight)||0;
		if(marginRight>0)return width;
		const spacing=parseFloat(getComputedStyle(this.element).getPropertyValue('--vgtk-menuitem-toggle-spacing'));
		return width+(Number.isFinite(spacing)?Math.max(0,Math.trunc(spacing)):6);
	}
	accelWidth():number{
		this.accelerator.style.minWidth='';
		const label=this.getChild();return label instanceof GtkAccelLabel?label.getAccelWidth():this.outerWidth(this.accelerator);
	}
	allocateColumns(toggle:number,accel:number):void{
		this.leading.style.width=Math.max(0,toggle-this.outerWidth(this.toggleNode))+'px';
		this.trailing.style.width=toggle+'px';
		this.accelerator.style.boxSizing='border-box';
		this.accelerator.style.minWidth=accel+'px';
	}
	allocateChild():void{
		this.trailing.style.width='0px';
		const child=this.getChild();
		if(child instanceof GtkAccelLabel){
			// gtk_accel_label_draw places its own accelerator within the
			// allocated label, at the trailing edge, not a sibling column.
			child.setAccelHost();
			this.accelerator.style.minWidth='0px';
		}
	}

	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'label') this.setLabel(String(value));
		if(name==='use-underline'){const child=this.getChild();if(child instanceof GtkLabel)child.setUseUnderline(Boolean(value));}
		if(name==='accelerator')this.updateAccelerator();
	}
	setSubmenu(menu: GtkMenu): void {
		this.submenu = menu; menu.attachItem = this; this.element.setAttribute('aria-haspopup', 'menu');
		if(!this.arrow){
			this.arrow=document.createElement('span');
			this.arrow.className='g-arrow right vgtk-menu-arrow';
			this.arrow.style.boxSizing='content-box';
			paintPixbuf(this.arrow,'entry-icon');
			this.arrow.style.flex='0 0 auto';
			this.element.append(this.arrow);
			this.arrowResize=new ResizeObserver(()=>this.alignArrow());
			this.arrowResize.observe(this.element);this.arrowResize.observe(this.arrow);
		}
	}
	getSubmenu():GtkMenu|undefined{return this.submenu;}
	private alignArrow():void{
		if(!this.arrow)return;
		this.arrow.style.alignSelf='center';
		this.arrow.style.marginTop='0px';
	}
	openSubmenu(keyboard=false): void { if (this.submenu && this.parent instanceof GtkMenu) this.parent.openSubmenu(this, this.submenu,keyboard); }
	// _gtk_menu_item_is_selectable; GtkSeparatorMenuItem overrides it.
	isSelectable(): boolean { return this.getProperty<boolean>('visible') && this.getProperty<boolean>('sensitive'); }
	// gtk_menu_item_mnemonic_activate: with several items on one key the
	// press only selects (cycling); otherwise it is activate-item, which
	// opens a submenu from the keyboard or activates the item.
	mnemonicActivate(groupCycling:boolean):boolean{
		const parent=this.parent;
		// a GtkMenuBar parent (menuBar.ts imports this file): keyboard mode,
		// then select-item or activate-item, both of which select the item
		// and pop up its submenu in a menu bar
		const bar=parent as unknown as {setKeyboardMode?:(value:boolean)=>void;selectItem?:(item:GtkMenuItem)=>void}|undefined;
		if(parent&&!(parent instanceof GtkMenu)&&typeof bar?.selectItem==='function'&&typeof bar.setKeyboardMode==='function'){
			bar.setKeyboardMode(true);bar.selectItem(this);return true;
		}
		if(parent instanceof GtkMenu)parent.setKeyboardMode(true);
		if(groupCycling&&parent instanceof GtkMenu&&parent.getProperty('visible'))parent.selectItem(this);
		else if(this.submenu)this.openSubmenu(true);
		else this.activate();
		return true;
	}
	activate(): void {
		if (!this.getProperty('sensitive')) return;
		if (this.submenu) { this.openSubmenu(); return; }
		if (this.parent instanceof GtkMenu) this.parent.deactivateChain();
		this.emit('activate');
	}
	override destroy(): void { this.arrowResize?.disconnect();this.submenu?.destroy(); super.destroy(); }
}
export class GtkImageMenuItem extends GtkMenuItem {
	private image?: GtkImage;
	private readonly imageResize:ResizeObserver;
	private imageStyle?:{alignSelf:string;marginTop:string};
	constructor(properties: WidgetProperties = {}) {
		super(properties, 'menuitem');
		this.imageResize=new ResizeObserver(()=>this.alignImage());
		this.imageResize.observe(this.element);
		const source=imageSource(properties['icon-name'],properties.src);
		// gtk_image_menu_item_ensure_image creates an image only when
		// needed; a GFileIcon has no ICON_NAME storage property.
		if(source.kind!=='empty'){
			const image=new GtkImage({visible:true,'no-show-all':true,'pixel-size':properties['pixel-size']??16,
				...(source.kind==='icon-name'?{'icon-name':source.name}:{}),src:source.url,symbolic:properties.symbolic});
			this.setImage(image);
		}
	}
	getImage():GtkImage|undefined{return this.image;}
	setImage(image?:GtkImage):void{
		if(this.image===image)return;
		if(this.image){
			this.imageResize.unobserve(this.image.element);
			if(this.imageStyle)Object.assign(this.image.element.style,this.imageStyle);
			this.image.element.remove();
		}
		this.imageStyle=undefined;
		this.image=image;
		this.toggleNode=image?.element;
		if(image){
			image.setProperty('no-show-all',true);
			this.imageStyle={alignSelf:image.element.style.alignSelf,marginTop:image.element.style.marginTop};
			this.element.prepend(image.element);
			this.imageResize.observe(image.element);
			this.alignImage();
		}
		this.queueResize();
		if(this.parent instanceof GtkMenu)this.parent.scheduleReposition();
	}
	private alignImage():void{
		const image=this.image;if(!image)return;
		image.element.style.alignSelf='center';
		image.element.style.marginTop='0px';
	}
	override allocateColumns(toggle:number,accel:number):void{
		super.allocateColumns(toggle,accel);this.alignImage();
	}
	override destroy(): void { this.imageResize.disconnect();this.image?.destroy(); super.destroy(); }
}
export class GtkCheckMenuItem extends GtkMenuItem {
	private readonly indicator: HTMLElement;
	constructor(properties: WidgetProperties = {}, role = 'menuitemcheckbox') {
		super({active: false, ...properties});
		this.indicator = document.createElement('span');
		this.indicator.className = role === 'menuitemradio' ? 'g-radio' : 'g-check';
		this.toggleNode=this.indicator;
		this.element.prepend(this.indicator);
		this.element.setAttribute('role', role);
		this.update();
	}
	private update(): void {
		this.indicator.classList.toggle('checked', this.getActive());
		this.element.setAttribute('aria-checked', String(this.getActive()));
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'active') { this.update(); this.emit('toggled'); }
	}
	setActive(active: boolean): void { this.setProperty('active', active); }
	getActive(): boolean { return Boolean(this.getProperty('active')); }
	override activate(): void { if (this.getProperty('sensitive')) this.setActive(!this.getActive()); super.activate(); }
}
export class GtkRadioMenuItem extends GtkCheckMenuItem {
	private readonly group: Set<GtkRadioMenuItem>;
	constructor(properties: WidgetProperties = {}) {
		const peer = properties.group as GtkRadioMenuItem | undefined;
		super({active: !peer, ...properties}, 'menuitemradio');
		this.group = peer?.group ?? new Set();
		this.group.add(this);
		if (this.getActive()) this.setActive(true);
	}
	override setActive(active: boolean): void {
		if (active) for (const item of this.group) if (item !== this) item.setProperty('active', false);
		super.setActive(active);
	}
	override activate(): void {
		if (!this.getProperty('sensitive')) return;
		this.setActive(true);
		if (this.parent instanceof GtkMenu) this.parent.deactivateChain();
		this.emit('activate');
	}
	override dispose(): void { this.group.delete(this); super.dispose(); }
}

// gtkseparatormenuitem.c: a CSS `separator` node has no child, never
// participates in menu-shell selection, and cannot activate an item.
// GtkTreeMenu requires this for row-separator funcs in GtkComboBox.
export class GtkSeparatorMenuItem extends GtkMenuItem {
	constructor(properties:WidgetProperties={}){
		super(properties,'separator');
		this.element.setAttribute('role','separator');
		this.element.replaceChildren();
	}
	override isSelectable():boolean{return false;}
	override activate():void{}
	override setLabel(_label:string):void{}
}
