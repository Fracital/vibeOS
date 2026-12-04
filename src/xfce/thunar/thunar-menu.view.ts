// Thunar 4.21.7 c5787ce8: the GtkMenu side of thunar-menu.c,
// thunar_gtk_menu_run (thunar-gtk-extensions.c) and
// thunar_window_redirect_menu_tooltips_to_statusbar (thunar-window.c), with
// the libxfce4ui item constructors (xfce-gtk-extensions.c). GPL-2.0-or-later;
// see THUNAR.LICENSE. The worker builds the item list (thunar-menu.ts) and
// resolves icon URLs; this module creates the vgtk widgets and reports the
// activated item by its index path.
import { GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkCheckMenuItem, GtkSeparatorMenuItem } from '../../vgtk/widgets/menu';
import { acceleratorGetLabel } from '../../vgtk/widgets/gtkAccelerator';
import type { GtkWidget } from '../../vgtk/widgets/widget';
import type { MenuNode } from './thunar-menu';

// a menu item as the worker sends it: the model plus the icon URL
export type MenuNodeView=MenuNode&{iconUrl?:string;submenu?:MenuNodeView[]};
export interface ThunarMenuViewOptions {
	// the activated item, as indices from the top level menu
	activate:(path:number[])=>void;
	// thunar_window_menu_item_selected and _deselected: the tooltip goes to
	// the statusbar instead of a hover tooltip
	statusbar?:{push:(text:string)=>void;pop:()=>void};
}

function buildMenu(nodes:readonly MenuNodeView[],prefix:number[],options:ThunarMenuViewOptions):GtkMenu{
	const menu=new GtkMenu();
	nodes.forEach((node,index)=>{
		if(node.kind==='separator'){menu.append(new GtkSeparatorMenuItem({visible:true}));return}
		const accelerator=node.accel?acceleratorGetLabel(node.accel):'';
		const properties={label:node.label,'use-underline':node.useUnderline,accelerator,sensitive:node.sensitive,visible:true,
			...(node.tooltip&&!options.statusbar?{'tooltip-text':node.tooltip}:{})};
		let item:GtkMenuItem;
		// xfce_gtk_radio_menu_item_new is a GtkCheckMenuItem drawn as radio
		if(node.kind==='check'||node.kind==='radio')item=new GtkCheckMenuItem({...properties,active:node.active===true},node.kind==='radio'?'menuitemradio':'menuitemcheckbox');
		else if(node.kind==='image')item=new GtkImageMenuItem({...properties,'pixel-size':16,...(node.icon?.kind==='name'?{'icon-name':node.icon.name}:{src:node.iconUrl??''})});
		else item=new GtkMenuItem(properties);
		const path=[...prefix,index];
		if(node.submenu)item.setSubmenu(buildMenu(node.submenu,path,options));
		else if(node.action!==undefined)item.connect('activate',()=>options.activate(path));
		const statusbar=options.statusbar,tooltip=node.tooltip;
		if(statusbar&&tooltip){
			item.connect('enter-notify-event',()=>{statusbar.push(tooltip);return false});
			item.connect('leave-notify-event',()=>{statusbar.pop();return false});
		}
		menu.append(item);
	});
	return menu;
}

export type MenuPointer={clientX:number;clientY:number};
// the GDK_KEY_Menu and <Shift>F10 test of the views' key-press handlers
export const isContextMenuKey=(event:KeyboardEvent)=>event.key==='ContextMenu'||event.shiftKey&&event.key==='F10';
// GTK shows no browser context menu; the views and panes decide what a right
// click selects and opens, so the DOM contextmenu event stops at their root
export function suppressDomContextMenu(element:HTMLElement):void{
	element.addEventListener('contextmenu',event=>{event.preventDefault();event.stopPropagation()},{capture:true});
}
// thunar_standard_view_queue_popup: the menu opens on button release or
// after MAX (225, gtk-menu-popup-delay) ms; moving past the drag threshold
// first starts a right button drag instead (not ported: nothing opens)
let queued:AbortController|undefined;
export function queuePopup(element:HTMLElement,event:PointerEvent,fire:(pointer:MenuPointer)=>void):void{
	if(queued)return;
	const press={clientX:event.clientX,clientY:event.clientY},controller=new AbortController(),document=element.ownerDocument;
	queued=controller;
	const finish=(pointer:MenuPointer|undefined)=>{
		clearTimeout(timer);controller.abort();if(queued===controller)queued=undefined;
		if(pointer)fire(pointer);
	};
	const timer=setTimeout(()=>finish(press),225);
	document.addEventListener('pointerup',up=>{if(up.button===2)finish({clientX:up.clientX,clientY:up.clientY})},{capture:true,signal:controller.signal});
	// gtk_drag_check_threshold with gtk-dnd-drag-threshold 8
	document.addEventListener('pointermove',move=>{if(Math.abs(move.clientX-press.clientX)>8||Math.abs(move.clientY-press.clientY)>8)finish(undefined)},{capture:true,signal:controller.signal});
}
// thunar_gtk_menu_popup_at_focus: the last selected row or item
export function lastSelectedRect(element:HTMLElement,cell:'td'|null):DOMRect|undefined{
	const selected=element.querySelectorAll('[aria-selected="true"]');
	const last=selected[selected.length-1] as HTMLElement|undefined;
	if(!last)return undefined;
	return ((cell?last.querySelector(cell):null)??last).getBoundingClientRect();
}

// thunar_gtk_menu_run: a pointer event places the menu below the pointer;
// a keyboard request places it at the focused widget
export function showThunarMenu(nodes:readonly MenuNodeView[],options:ThunarMenuViewOptions&{pointer?:{clientX:number;clientY:number};anchor:GtkWidget;anchorRect?:DOMRect}):GtkMenu|undefined{
	if(!nodes.length)return undefined;
	const menu=buildMenu(nodes,[],options);
	menu.element.classList.add('thunar-context-menu');
	// popdown restores the previous focus after emitting deactivate
	menu.connect('deactivate',()=>queueMicrotask(()=>{options.statusbar?.pop();menu.destroy()}));
	if(options.pointer)menu.popupAtPointer(options.pointer,options.anchor);
	else if(options.anchorRect)menu.popupAtPointer({clientX:options.anchorRect.left,clientY:options.anchorRect.bottom},options.anchor);
	else menu.popupAtWidget(options.anchor,'south-west','north-west');
	return menu;
}
