// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/launcher-view.h,
// launcher-tree-view.cpp, launcher-icon-view.cpp, icon-renderer.cpp and
// category-button.cpp, over vgtk widgets.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The icon renderer's theme lookup and fallback icon happen in the worker;
// cells receive the URL. Row drags use HTML drag and drop: text/uri-list
// for other programs (the panel launcher, the desktop) and a private type
// for the reordering drops of the favorites page.
import {GtkBox,GtkIconView,GtkImage,GtkLabel,GtkScrolledWindow,GtkToggleButton,GtkTreeView,GtkTreeViewColumn,type GtkTreeStore,type TreePath} from '../../../../vgtk/index.ts';
import {Column,type CategoryButtonLike,type LauncherViewHandlers,type LauncherViewLike,type PageScroller} from './page.ts';

const ROW_TYPE='application/x-whiskermenu-row';
// the tooltip column holds g_markup_escape_text output; a title is plain
const unescape=(text:string)=>text.replace(/&(lt|gt|amp|quot|#39);/g,(_,e:string)=>({lt:'<',gt:'>',amp:'&',quot:'"','#39':'\''}[e]!));

abstract class LauncherViewBase implements LauncherViewLike {
	abstract readonly iconView:boolean;
	handlers:LauncherViewHandlers|null=null;
	protected model:GtkTreeStore|null=null;
	private dragSource=false;
	private reorderable=false;
	private dragDest=false;
	private tooltips=true;
	private dragFrom:TreePath|null=null;
	private internalDrop=false;
	protected abstract get element():HTMLElement;
	abstract readonly widget:GtkTreeView|GtkIconView;
	protected init():void{
		const element=this.element;
		this.widget.addCssClass('launchers');
		// LauncherView::enable_hover_selection
		element.addEventListener('pointerleave',()=>this.clearSelection());
		element.addEventListener('pointermove',event=>{this.selectPathAtPos(event);this.updateTooltip(event);});
		element.addEventListener('wheel',event=>this.selectPathAtPos(event),{passive:true});
		element.addEventListener('pointerdown',event=>{
			const pos=this.position(event);
			if(this.handlers?.buttonPress({button:event.button,x:pos.x,y:pos.y,ctrlKey:event.ctrlKey,clientX:event.clientX,clientY:event.clientY}))event.preventDefault();
		});
		element.addEventListener('pointerup',event=>{const pos=this.position(event);this.handlers?.buttonRelease({button:event.button,x:pos.x,y:pos.y});});
		element.addEventListener('contextmenu',event=>{event.preventDefault();event.stopPropagation();});
		element.addEventListener('keydown',event=>{
			if(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey){
				if(this.handlers?.popupMenu()){event.preventDefault();event.stopPropagation();}
			}
		});
		element.addEventListener('dragstart',event=>{
			if(!this.dragSource||!event.dataTransfer){event.preventDefault();return;}
			const uri=this.handlers?.dragUri();
			const pos=this.position(event);
			this.dragFrom=this.getPathAtPos(pos.x,pos.y);
			this.internalDrop=false;
			if(!uri&&!(this.reorderable&&this.dragFrom)){event.preventDefault();return;}
			event.dataTransfer.effectAllowed=this.reorderable?'copyMove':'copy';
			if(uri)event.dataTransfer.setData('text/uri-list',uri+'\r\n');
			if(this.reorderable&&this.dragFrom)event.dataTransfer.setData(ROW_TYPE,this.dragFrom.join(':'));
		});
		element.addEventListener('dragend',event=>{
			const accepted=event.dataTransfer?.dropEffect!=='none'&&!this.internalDrop;
			this.dragFrom=null;
			// drag-data-get is asked only by a drop target of another program
			if(accepted)this.handlers?.dragDataGet();
			this.handlers?.dragEnd();
		});
		element.addEventListener('dragover',event=>{
			if(this.dragDest&&this.dragFrom&&event.dataTransfer?.types.includes(ROW_TYPE)){event.preventDefault();event.dataTransfer.dropEffect='move';}
		});
		element.addEventListener('drop',event=>{
			if(!this.dragDest||!this.dragFrom||!event.dataTransfer?.types.includes(ROW_TYPE))return;
			event.preventDefault();event.stopPropagation();
			this.internalDrop=true;
			const pos=this.position(event);
			const target=this.getPathAtPos(pos.x,pos.y);
			const rows=this.model?.getRows().length??0;
			let to=rows;
			if(target){
				const rect=this.rowRect(target);
				to=target[0]+(rect&&event.clientY>rect.top+rect.height/2?1:0);
			}
			const from=this.dragFrom;
			if(from[0]!==to&&from[0]+1!==to)this.handlers?.rowMoved(from,to);
		});
	}
	protected position(event:MouseEvent):{x:number;y:number}{
		const rect=this.element.getBoundingClientRect();
		return {x:event.clientX-rect.left,y:event.clientY-rect.top};
	}
	protected abstract rowRect(path:TreePath):DOMRect|null;
	// LauncherView::select_path_at_pos
	private selectPathAtPos(event:MouseEvent):void{
		const pos=this.position(event);
		const path=this.getPathAtPos(pos.x,pos.y);
		if(!path)this.clearSelection();
		else if(!this.isPathSelected(path)){
			this.setCursor(path);
			this.selectPath(path);
		}
	}
	// gtk_icon_view_set_tooltip_column (the tree view uses its own
	// tooltip-column); the vgtk icon view titles carry escaped markup
	private updateTooltip(event:MouseEvent):void{
		if(!this.iconView)return;
		const pos=this.position(event);
		const path=this.tooltips?this.getPathAtPos(pos.x,pos.y):null;
		const iter=path?this.model?.getIter(path):undefined;
		const tooltip=iter&&this.model?this.model.get<string|null>(iter,Column.COLUMN_TOOLTIP):null;
		if(tooltip)this.element.title=unescape(tooltip);else this.element.removeAttribute('title');
	}
	getModel():GtkTreeStore|null{return this.model;}
	abstract getCursor():TreePath|null;
	abstract getPathAtPos(x:number,y:number):TreePath|null;
	getSelectedPath():TreePath|null{return this.widget.getSelectedPaths()[0]??null;}
	isPathSelected(path:TreePath):boolean{return this.widget.getSelectedPaths().some(p=>p.join(':')===path.join(':'));}
	abstract activatePath(path:TreePath):void;
	abstract scrollToPath(path:TreePath):void;
	selectPath(path:TreePath):void{this.widget.selectPath(path);}
	abstract setCursor(path:TreePath):void;
	abstract setFixedHeightMode(fixedHeight:boolean):void;
	setSelectionMode(mode:'single'|'browse'):void{this.widget.setProperty('selection-mode',mode);}
	hideTooltips():void{this.tooltips=false;this.element.removeAttribute('title');}
	showTooltips():void{this.tooltips=true;}
	clearSelection():void{this.widget.unselectAll();}
	abstract collapseAll():void;
	setModel(model:GtkTreeStore):void{this.model=model;this.widget.setModel(model);}
	unsetModel():void{this.model=null;this.widget.setModel(undefined);}
	setDragSource(reorderable:boolean):void{this.dragSource=true;this.reorderable=reorderable;this.element.draggable=true;}
	setDragDest():void{this.dragDest=true;}
	unsetDragSource():void{this.dragSource=false;this.element.draggable=false;}
	unsetDragDest():void{this.dragDest=false;}
	abstract reloadIconSize(size:number):void;
	scrollToTop():void{
		let node:HTMLElement|null=this.element;
		while(node&&node.scrollHeight<=node.clientHeight)node=node.parentElement;
		if(node)node.scrollTop=0;
	}
	destroy():void{this.widget.destroy();}
}

// launcher-tree-view.cpp: one fixed column of icon and ellipsized markup
export class LauncherTreeView extends LauncherViewBase {
	readonly iconView=false;
	readonly widget:GtkTreeView;
	private column!:GtkTreeViewColumn;
	private iconSize=0;
	protected get element():HTMLElement{return this.widget.element;}
	constructor(iconSize:number){
		super();
		this.widget=new GtkTreeView({visible:true,'headers-visible':false,'activate-on-single-click':true,'enable-search':false,'fixed-height-mode':true});
		// is_separator: a row without text
		this.widget.setRowSeparatorFunc((model,iter)=>!model.get(iter,Column.COLUMN_TEXT));
		this.createColumn(iconSize);
		this.widget.setProperty('selection-mode','single');
		// the view starts with tooltips shown (LauncherViewBase.tooltips)
		this.widget.setTooltipColumn(Column.COLUMN_TOOLTIP);
		// Expand on click: a category row (no launcher element) toggles
		this.widget.connect('row-activated',(_:unknown,path:TreePath)=>{
			const tree=this.widget,iter=this.model?.getIter(path);
			if(!iter||this.model!.get(iter,Column.COLUMN_LAUNCHER)!=null)return;
			if(tree.rowExpanded(path))tree.collapseRow(path);
			else tree.expandRow(path,false);
		});
		this.widget.connect('row-activated',(_:unknown,path:TreePath)=>this.handlers?.activated(path));
		this.init();
	}
	getCursor():TreePath|null{return this.widget.getCursor()?.path??null;}
	getPathAtPos(x:number,y:number):TreePath|null{return this.widget.getPathAtPos(x,y)??null;}
	override hideTooltips():void{super.hideTooltips();this.widget.setTooltipColumn(-1);}
	override showTooltips():void{super.showTooltips();this.widget.setTooltipColumn(Column.COLUMN_TOOLTIP);}
	activatePath(path:TreePath):void{this.widget.rowActivated(path,this.column);}
	scrollToPath(path:TreePath):void{this.widget.scrollToCell(path,undefined,true,0.5,0.5);}
	setCursor(path:TreePath):void{this.widget.setCursor(path);}
	setFixedHeightMode(fixedHeight:boolean):void{this.widget.setProperty('fixed-height-mode',fixedHeight);}
	collapseAll():void{this.widget.collapseAll();}
	protected rowRect(path:TreePath):DOMRect|null{
		const rows=this.element.querySelectorAll('tbody tr');
		return rows[path[0]]?.getBoundingClientRect()??null;
	}
	// reload_icon_size: a new column for a new size
	reloadIconSize(size:number):void{
		if(this.iconSize===size)return;
		this.column.clearRenderers();
		this.pack(size);
	}
	private createColumn(size:number):void{
		this.column=new GtkTreeViewColumn({expand:true,visible:true,sizing:'fixed'});
		this.pack(size);
		this.widget.appendColumn(this.column);
	}
	private pack(size:number):void{
		this.iconSize=size;
		if(size>1)this.column.packStart({kind:'pixbuf',iconColumn:Column.COLUMN_ICON,size});
		this.column.packStart({kind:'text',markupColumn:Column.COLUMN_TEXT,ellipsize:'end'},true);
	}
}

// launcher-icon-view.cpp: single-click activation, the icon renderer
// stretched to its 76 - size / 4 extra width
export class LauncherIconView extends LauncherViewBase {
	readonly iconView=true;
	readonly widget:GtkIconView;
	private iconSize=-1;
	protected get element():HTMLElement{return this.widget.element;}
	constructor(iconSize:number,iconSizeSetting:number){
		super();
		this.widget=new GtkIconView({visible:true,'pixbuf-column':Column.COLUMN_ICON,'markup-column':Column.COLUMN_TEXT,'single-click-activate':true,'selection-mode':'single'});
		this.widget.connect('item-activated',(_:unknown,path:TreePath)=>this.handlers?.activated(path));
		this.reloadIconSizeFor(iconSize,iconSizeSetting);
		this.init();
	}
	getCursor():TreePath|null{return this.widget.getCursor()??null;}
	// x and y are relative to the view's box, its bin window
	getPathAtPos(x:number,y:number):TreePath|null{return this.widget.getPathAtPos(x,y)??null;}
	activatePath(path:TreePath):void{this.widget.emit('item-activated',path);}
	scrollToPath(path:TreePath):void{this.widget.scrollToPath(path,true,0.5,0.5);}
	setCursor(path:TreePath):void{this.widget.setCursor(path);}
	setFixedHeightMode(_fixedHeight:boolean):void{}
	collapseAll():void{}
	protected rowRect(path:TreePath):DOMRect|null{return this.element.children[path[0]]?.getBoundingClientRect()??null;}
	reloadIconSize(size:number):void{this.reloadIconSizeFor(size,-2);}
	private reloadIconSizeFor(size:number,setting:number):void{
		if(this.iconSize===size)return;
		this.iconSize=size;
		// configure icon renderer
		this.widget.setProperty('pixbuf-size',size>1?size:-1);
		this.widget.setProperty('pixbuf-column',size>1?Column.COLUMN_ICON:-1);
		// the icon renderer's stretched width
		this.widget.setProperty('item-width',size+76-Math.trunc(size/4));
		// adjust item size
		const padding=setting<=1&&setting>=0?2:setting>=2&&setting<=4?4:setting>=5?6:size<=24?2:size<=64?4:6;
		this.widget.setProperty('item-padding',padding);
	}
}

export class PageScrollerView implements PageScroller {
	readonly widget=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','vscrollbar-policy':'automatic','shadow-type':'etched-in',hexpand:true,vexpand:true});
	private view:LauncherViewLike|null=null;
	constructor(){this.widget.addCssClass('launchers-pane');}
	getView():LauncherViewLike|null{return this.view;}
	setView(view:LauncherViewLike):void{
		for(const child of this.widget.getChildren())this.widget.remove(child);
		this.view=view;
		this.widget.add((view as LauncherTreeView|LauncherIconView).widget);
	}
	destroy():void{this.widget.destroy();}
}

// category-button.cpp: a GtkRadioButton drawn as a relief-less toggle
export class CategoryButton extends GtkToggleButton implements CategoryButtonLike {
	private group=new Set<CategoryButton>([this]);
	private readonly icon:GtkImage;
	private readonly label:GtkLabel;
	private readonly box:GtkBox;
	private hovered=false;
	private hoverTimer:ReturnType<typeof setTimeout>|undefined;
	constructor(icon:string,text:string,private readonly hoverActivate:()=>boolean){
		super({visible:true,relief:'none','tooltip-text':text,'focus-on-click':false});
		this.addCssClass('category-button');
		this.box=new GtkBox({visible:true,orientation:'horizontal',spacing:4});
		this.add(this.box);
		this.icon=new GtkImage({visible:true,src:icon});
		this.box.packStart(this.icon,false,false);
		this.label=new GtkLabel({visible:true,label:text});
		this.box.packStart(this.label,false,true);
		this.element.addEventListener('pointerenter',()=>{
			this.hovered=true;
			if(this.hoverActivate()&&!this.getActive()){
				clearTimeout(this.hoverTimer);
				// hover_timeout: still prelit after 150 ms
				this.hoverTimer=setTimeout(()=>{if(this.hovered)this.setActive(true);},150);
			}
		});
		this.element.addEventListener('pointerleave',()=>{this.hovered=false;});
		this.element.addEventListener('focusin',()=>{
			if(this.hoverActivate()&&!this.getActive()){this.setActive(true);this.grabFocus();}
		});
	}
	// gtk_radio_button: clicking the active button keeps it active
	protected override toggle():void{
		if(this.getActive())return;
		for(const member of this.group)if(member!==this&&member.getActive())member.setActiveInternal(false);
		this.setActiveInternal(true);
	}
	override setActive(active:boolean):void{
		if(active)super.setActive(true);
		else if(this.getActive())[...this.group].find(member=>member!==this)?.setActive(true);
	}
	joinGroup(button:CategoryButtonLike):void{
		const other=button as CategoryButton;
		this.group.delete(this);
		this.group=other.group;
		this.group.add(this);
		if(this.getActive()&&[...this.group].some(member=>member!==this&&member.getActive()))this.setActiveInternal(false);
	}
	onToggled(callback:()=>void):void{this.connect('toggled',callback);}
	reloadIconSize(size:number,showName:boolean):void{
		this.icon.setProperty('pixel-size',size);
		this.icon.setVisible(size>1);
		if(showName){
			this.setProperty('has-tooltip',false);
			this.element.removeAttribute('title');
			this.box.setChildPacking(this.icon,false,false,0);
			this.label.show();
		}else{
			this.setProperty('has-tooltip',true);
			this.element.title=this.getProperty<string>('tooltip-text')??'';
			this.label.hide();
			this.box.setChildPacking(this.icon,true,true,0);
		}
	}
	override destroy():void{
		clearTimeout(this.hoverTimer);
		this.group.delete(this);
		super.destroy();
	}
}
