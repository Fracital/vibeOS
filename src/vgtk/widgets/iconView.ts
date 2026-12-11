// GTK gtk/gtkiconview.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// XfceIconView cell requisition and integer allocation; stable model iterators.
import {scrollViewport,viewportRect,scrollDelta,validAlign} from './viewScroll';
import { pangoMarkup } from './label';
import { parseMarkup } from '../theme/pango/markup';
import {iconCellTextOptions,measurePangoText,paintPangoText,clearPangoText} from '../theme/paintText';
import {paintPixbuf,clearPixbuf} from '../theme/pixbufPaint';
import {layoutIcons,type CellRequest,type IconLayout,type IconAllocation} from './iconLayout';
import {iconItemAtCoords,iconCursorTarget,iconItemsBetween,iconMoveBinding,type IconMovementStep} from './iconCursor';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkTreeStore, type TreeIter, type TreePath } from './treeStore';
export type {IconMovementStep} from './iconCursor';

export class GtkIconView extends GtkWidget {
	private model?: GtkTreeStore;
	private signals: number[] = [];
	private readonly selected = new Set<TreeIter>();
	private readonly nodes = new Map<TreeIter, HTMLElement>();
	private queued = false;
	private dead = false;
	private cursor?:TreeIter;
	private anchor?:TreeIter;
	private lastSingleClicked?:TreeIter;
	private drawKeyFocus=true;
	private pendingScroll?:{iter:TreeIter;align:boolean;row:number;col:number};
	private readonly scrollObserver:ResizeObserver;
	private viewport?:HTMLElement;
	private layout?:IconLayout;
	private readonly cellNodes=new Map<TreeIter,{item:HTMLElement;label:HTMLElement;focus:HTMLElement;image?:HTMLImageElement;text:string;markup:boolean;request?:{cells:CellRequest[]}}>();
	private readonly remeasure=()=>this.schedule();
	private readonly fontChange=()=>this.schedule();
	constructor(properties: WidgetProperties = {}) {
		super({ 'selection-mode': 'single', 'item-width': 96, 'item-orientation': 'vertical', 'layout-mode':'rows', columns: -1,
			'pixbuf-size': -1, 'item-padding': 6, 'text-wrap-width':-1,'text-width-chars':-1,'text-xalign':0.5,'text-yalign':0.5,'text-alignment':'left','text-ellipsize':'none','text-wrap-mode':'word-char','pixbuf-xalign':0.5,'pixbuf-yalign':0.5,'icon-xpad':0,'icon-ypad':0,'text-xpad':0,'text-ypad':0, margin: 6, 'tooltip-column': -1, 'single-click-activate': false, 'text-column': 0, 'markup-column': -1, 'pixbuf-column': -1, spacing: 0, 'row-spacing': 6, 'column-spacing': 6, ...properties }, 'iconview');
		this.element.style.display='block';
		this.element.style.position='relative';
		this.element.tabIndex = 0;
		this.updateCursorFocus();
		// XfceIconView button_press clears DRAW_KEYFOCUS. Keyboard
		// navigation/focus restores it without treating viewport focus
		// itself as a cursor item.
		this.listen('pointerdown',event=>{
			this.drawKeyFocus=false;this.updateCursorFocus();
			// A button-press-event handler that returned TRUE stops the
			// class handler, as appfinder's right-click popup does.
			const pointer=event as PointerEvent;
			if(!pointer.defaultPrevented&&pointer.button===0)this.buttonPress(pointer);
		});
		this.listen('pointerup',event=>{const pointer=event as PointerEvent;if(!pointer.defaultPrevented&&pointer.button===0)this.buttonRelease(pointer);});
		this.listen('dblclick',event=>this.doubleClick(event as MouseEvent));
		this.listen('keydown',event=>{
			const key=event as KeyboardEvent;
			if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown','Tab'].includes(key.key)){
				this.drawKeyFocus=true;this.updateCursorFocus();
			}
			const binding=key.defaultPrevented?undefined:iconMoveBinding(key.key,key.ctrlKey,key.shiftKey,key.altKey,key.metaKey);
			if(binding&&this.moveCursor(binding.step,binding.count,{modify:key.ctrlKey,extend:key.shiftKey})){key.preventDefault();return;}
			if(event.target===this.element&&key.key==='Enter'&&this.cursor&&this.model?.has(this.cursor))
				this.emit('item-activated',this.model.getPath(this.cursor));
		});
		this.scrollObserver=new ResizeObserver(()=>{this.allocateItems();this.flushScroll();});
		this.scrollObserver.observe(this.element);
		this.element.ownerDocument.fonts?.addEventListener('loadingdone',this.fontChange);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.remeasure);
		this.setModel(this.getProperty<GtkTreeStore>('model'));
	}
	setModel(model?: GtkTreeStore): void {
		if (model === this.model && this.signals.length) return;
		for (const id of this.signals) this.model?.disconnect(id);
		this.signals = [];
		this.model = model;
		this.cursor=undefined;this.anchor=undefined;this.lastSingleClicked=undefined;this.pendingScroll=undefined;this.updateCursorFocus();
		this.selected.clear();
		if (model) for (const name of ['row-inserted', 'row-deleted', 'row-changed', 'rows-reordered']) this.signals.push(model.connect(name, () => this.schedule()));
		if (this.getProperty('model') !== model) super.setProperty('model', model);
		this.schedule();
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'model') this.setModel(value as GtkTreeStore);
		else this.schedule();
	}
	private schedule(): void {
		if (this.queued || this.dead) return;
		this.queued = true;
		queueMicrotask(() => { this.queued = false; if (!this.dead) this.render(); });
	}
	private render(): void {
		for(const cell of this.cellNodes.values()){clearPangoText(cell.label);if(cell.image)clearPixbuf(cell.image);}
		this.cellNodes.clear();
		this.element.replaceChildren();
		this.nodes.clear();
		if (!this.model) return;
		if(this.cursor&&!this.model.has(this.cursor))this.cursor=undefined;
		if(this.anchor&&!this.model.has(this.anchor))this.anchor=undefined;
		if(this.lastSingleClicked&&!this.model.has(this.lastSingleClicked))this.lastSingleClicked=undefined;
		const model = this.model;
		let changed = false;
		for (const iter of this.selected) if (!model.has(iter)) { this.selected.delete(iter); changed = true; }
		for (const iter of model.getRows()) {
			const item = document.createElement('div');
			item.className = 'g-cell';
			item.style.padding = this.getProperty('item-padding') + 'px';
			item.style.boxSizing = 'border-box';
			item.style.position='absolute';
			let iconNode:HTMLImageElement|undefined;
			item.tabIndex = 0;
			const iconColumn = this.getProperty<number>('pixbuf-column');
			if (iconColumn >= 0) {
				const iconSrc = model.get(iter, iconColumn);
				const image = document.createElement('img');
				image.alt = '';
				// GtkIconView is a drag source only through
				// gtk_drag_source_set; a browser image drag would
				// otherwise export the icon URL.
				image.draggable=false;
				const size=this.getProperty<number>('pixbuf-size');
				const slotSize=size>0?size:48;
				image.style.width=slotSize+'px';
				image.style.height=slotSize+'px';
				image.style.objectFit='contain';
				image.style.flexShrink='0';
				image.style.position='absolute';
				if (iconSrc) {
					image.src = String(iconSrc);
					if(size<=0)image.addEventListener('load',()=>{const cell=this.cellNodes.get(iter);if(cell?.image===image){cell.request=undefined;this.allocateItems();}},{once:true});
					paintPixbuf(image);
				} else {
					image.style.visibility='hidden';
				}
				iconNode=image;item.append(image);
			}
			const label = document.createElement('span');
			const textColumn = this.getProperty<number>('text-column');
			const markupColumn = this.getProperty<number>('markup-column');
			// No HTML injection; the markup column uses the common Pango subset.
			const text = String(model.get(iter, markupColumn >= 0 ? markupColumn : textColumn) ?? '');
			if (markupColumn >= 0) {
				label.append(pangoMarkup(text, label.ownerDocument));
			} else label.textContent = text;
			label.style.overflowWrap = 'anywhere';
			label.style.position='absolute';
			label.style.boxSizing='content-box';
			// This is the renderer's gtk_render_focus target, not another
			// focusable DOM control. Paint beneath the label and use its
			// own aligned text area, never the icon or full allocation.
			const focus=document.createElement('div');
			focus.dataset.vgtkIconFocus='';focus.setAttribute('aria-hidden','true');
			Object.assign(focus.style,{position:'absolute',pointerEvents:'none',boxSizing:'border-box'});
			item.append(focus,label);
			this.cellNodes.set(iter,{item,label,focus,image:iconNode,text,markup:markupColumn>=0});
			if(markupColumn<0)paintPangoText(label,this.textOptions());
			const tooltip=this.getProperty<number>('tooltip-column');
			// tooltip-column holds Pango markup (gtk_tooltip_set_markup); the
			// browser title tooltip shows its text without the tags
			if(tooltip>=0)item.title=tooltipMarkupText(String(model.get(iter,tooltip)??''));
			item.onfocus=()=>{if(item.matches(':focus-visible')){this.cursor=iter;this.drawKeyFocus=true;this.updateCursorFocus();}};
			item.onkeydown = event => { if (event.key === 'Enter') this.emit('item-activated', model.getPath(iter)); };
			this.nodes.set(iter, item);
			this.element.append(item);
		}
		this.allocateItems();
		this.updateCursorFocus();
		this.updateSelection();
		this.flushScroll();
		if (changed) this.emit('selection-changed');
	}
	private updateCursorFocus():void{
		this.element.toggleAttribute('data-vgtk-icon-keyfocus',this.drawKeyFocus);
		for(const [iter,item] of this.nodes)item.toggleAttribute('data-vgtk-icon-cursor',iter===this.cursor);
	}
	private textOptions(){
		return iconCellTextOptions({
			wrapWidth:this.getProperty<number>('text-wrap-width'),
			widthChars:this.getProperty<number>('text-width-chars'),
			ellipsize:this.getProperty<string>('text-ellipsize'),
			wrapMode:this.getProperty<string>('text-wrap-mode'),
			alignment:this.getProperty<string>('text-alignment'),
			xalign:this.getProperty<number>('text-xalign'),
			yalign:this.getProperty<number>('text-yalign'),
		});
	}
	private number(name:string):number{return Math.max(0,Number(this.getProperty(name))||0);}
	// GtkCellRenderer xalign/yalign are gfloat properties clamped to 0..1.
	private alignment(name:string):number{const value=Number(this.getProperty(name));return Number.isFinite(value)?Math.min(1,Math.max(0,value)):0.5;}
	private allocateItems():void{
		if(this.dead||!this.element.isConnected)return;
		const viewport=scrollViewport(this.element);
		if(viewport!==this.viewport){if(this.viewport)this.scrollObserver.unobserve(this.viewport);this.viewport=viewport;if(viewport)this.scrollObserver.observe(viewport);}
		const parent=this.element.parentElement;
		const parentStyle=parent?getComputedStyle(parent):undefined;
		const parentPadX=parentStyle?(parseFloat(parentStyle.paddingLeft)||0)+(parseFloat(parentStyle.paddingRight)||0):0;
		const parentInnerW=parent?Math.max(0,parent.clientWidth-parentPadX):0;
		const hHidden=viewport?getComputedStyle(viewport).overflowX==='hidden':false;
		const width=hHidden&&parentInnerW>0?Math.min(viewport!.clientWidth,parentInnerW):(viewport?.clientWidth??parentInnerW);
		const height=viewport?.clientHeight??parent?.clientHeight??0;
		if(!width||!this.element.getClientRects().length)return;
		const options=this.textOptions(),pad=this.number('item-padding'),horizontal=this.getProperty('item-orientation')==='horizontal';
		const requests=[...this.cellNodes.values()].map(cell=>{
			if(cell.request)return cell.request;
			const {label,image,text,markup}=cell;
			const cells:CellRequest[]=[];
			if(image){
				const iconSize=Number(this.getProperty('pixbuf-size'));
				const iw=iconSize>0?iconSize:(image.naturalWidth||48),ih=iconSize>0?iconSize:(image.naturalHeight||48);
				const xpad=this.number('icon-xpad'),ypad=this.number('icon-ypad');
				cells.push({width:iw+2*xpad,height:ih+2*ypad,xpad,ypad,xalign:this.alignment('pixbuf-xalign'),yalign:this.alignment('pixbuf-yalign')});
			}
			const xpad=this.number('text-xpad'),ypad=this.number('text-ypad');
			const metrics=markup?undefined:measurePangoText(text,options,label);
			let w:number,h:number;
			if(metrics){w=metrics.logical.width;h=metrics.logical.height;label.dataset.vgtkCellMeasure='pango';}
			else{
				// Explicit diagnostic fallback for old stages and markup.
				// Never use browser glyph sizes for a guest Pango result.
				const probe=label.cloneNode(true) as HTMLElement;
				probe.querySelectorAll('canvas').forEach(node=>node.remove());
				Object.assign(probe.style,{position:'absolute',visibility:'hidden',width:options.width!==undefined?options.width+'px':'max-content',height:'auto',padding:'0',left:'0',top:'0'});
				label.parentElement!.append(probe);const r=probe.getBoundingClientRect();w=Math.ceil(r.width);h=Math.ceil(r.height);probe.remove();
				label.dataset.vgtkCellMeasure='fallback';
			}
			cells.push({width:w+2*xpad,height:h+2*ypad,xpad,ypad,xalign:options.xalign??0.5,yalign:options.yalign??0.5});
			return cell.request={cells};
		});
		// Xfce has focus-line-width=1 by default; legacy GtkIconView
		// item padding is represented outside the cell requisition.
		const focus=parseFloat(getComputedStyle(this.element).getPropertyValue('--vgtk-focus-line-width'));
		const itemWidth=Number(this.getProperty('item-width'));
		const columnMajor=this.getProperty('layout-mode')==='columns';
		const layoutOptions={width,height,itemWidth,columns:Number(this.getProperty('columns')),margin:this.number('margin'),focus:(Number.isFinite(focus)?focus:1)+pad,spacing:this.number('spacing'),rowSpacing:this.number('row-spacing'),columnSpacing:this.number('column-spacing'),horizontal,columnMajor,rtl:getComputedStyle(this.element).direction==='rtl'};
		const layout=layoutIcons(requests,layoutOptions,this.layout);
		this.layout=layout;
		if(!columnMajor)this.element.dataset.vgtkIconviewWidthRequest=String(layoutIcons(requests,{...layoutOptions,width:1}).width);
		else delete this.element.dataset.vgtkIconviewWidthRequest;
		const fillViewportHeight=viewport&&(parent===viewport||(parent?.classList.contains('g-viewport')&&parent.children.length===1));
		this.element.style.boxSizing='border-box';
		this.element.style.width=viewport&&layout.width>width?layout.width+'px':'';
		this.element.style.height=layout.height>height?layout.height+'px':(fillViewportHeight&&layout.height===0?'100%':layout.height+'px');
		for(const [index,cell] of [...this.cellNodes.values()].entries()){
			const a=layout.items[index],req=requests[index].cells;
			Object.assign(cell.item.style,{left:a.x-pad+'px',top:a.y-pad+'px',width:a.width+2*pad+'px',height:a.height+2*pad+'px'});
			let i=0;
			if(cell.image){
				const r=a.cells[i],c=req[i++];
				const w=Math.max(0,c.width-2*c.xpad),h=Math.max(0,c.height-2*c.ypad);
				// gtk_cell_renderer_pixbuf_get_size: the aligned offset of
				// the padded request is truncated and clamped at 0, then the
				// pad is added; RTL mirrors xalign.
				const xalign=getComputedStyle(this.element).direction==='rtl'?1-c.xalign:c.xalign;
				const x=Math.max(0,Math.trunc((r.width-c.width)*xalign))+c.xpad,y=Math.max(0,Math.trunc((r.height-c.height)*c.yalign))+c.ypad;
				Object.assign(cell.image.style,{left:pad+r.x+x+'px',top:pad+r.y+y+'px',width:w+'px',height:h+'px',objectFit:'contain'});
			}
			const r=a.cells[i],c=req[i];
			Object.assign(cell.label.style,{left:pad+r.x+'px',top:pad+r.y+'px',width:Math.max(0,r.width-2*c.xpad)+'px',height:Math.max(0,r.height-2*c.ypad)+'px',padding:c.ypad+'px '+c.xpad+'px',overflow:'hidden',textAlign:this.getProperty('text-alignment')});
			// GtkCellRendererText.get_aligned_area/get_size clamps the
			// logical extents to the cell, includes renderer padding and
			// truncates aligned offsets. The allocation itself is unchanged.
			const w=Math.max(0,Math.min(c.width,r.width)),h=Math.max(0,Math.min(c.height,r.height));
			const xalign=getComputedStyle(this.element).direction==='rtl'?1-c.xalign:c.xalign;
			Object.assign(cell.focus.style,{left:pad+r.x+Math.trunc((r.width-w)*xalign)+'px',top:pad+r.y+Math.trunc((r.height-h)*c.yalign)+'px',width:w+'px',height:h+'px'});
		}
	}
	getVisibleRange():{start:TreePath;end:TreePath}|undefined {
		const view=viewportRect(this.element);
		if(!view||!this.model)return;
		const padding=Number(this.getProperty('item-padding'));
		const visible=[...this.nodes].filter(([,node])=>{const r=node.getBoundingClientRect();return r.width>0&&r.height>0&&r.right-padding>=view.left&&r.bottom-padding>=view.top&&r.left+padding<=view.right&&r.top+padding<=view.bottom;});
		if(visible.length)return {start:this.model.getPath(visible[0][0]),end:this.model.getPath(visible[visible.length-1][0])};
	}
	// The layout is index-aligned with cellNodes; a layout from before the
	// last render (not yet allocated) has no usable item areas.
	private allocations():readonly IconAllocation[]|undefined{
		const items=this.layout?.items;
		return items&&items.length===this.cellNodes.size?items:undefined;
	}
	private hitTest(x:number,y:number,onlyInCell:boolean):{iter:TreeIter;cell?:number}|undefined{
		const items=this.allocations();
		const hit=items&&iconItemAtCoords(items,x,y,this.number('row-spacing'),this.number('column-spacing'),onlyInCell);
		return hit?{iter:[...this.cellNodes.keys()][hit.index],cell:hit.cell}:undefined;
	}
	// The DOM bin_window: items are positioned in the element's padding box.
	private binCoords(event:{clientX:number;clientY:number}):[number,number]{
		const rect=this.element.getBoundingClientRect();
		return [event.clientX-rect.left-this.element.clientLeft,event.clientY-rect.top-this.element.clientTop];
	}
	// gtk_icon_view_get_path_at_pos: x and y are bin_window coordinates,
	// relative to the element's padding box, and must fall on a renderer.
	getPathAtPos(x:number,y:number):TreePath|undefined{
		const hit=this.model&&this.hitTest(x,y,true);
		return hit?this.model!.getPath(hit.iter):undefined;
	}
	// gtk_icon_view_get_item_at_pos; vgtk packs no GtkCellRenderer objects,
	// so the cell is named by the renderer kind.
	getItemAtPos(x:number,y:number):{path:TreePath;cell:'pixbuf'|'text'}|undefined{
		const hit=this.model&&this.hitTest(x,y,true);
		if(!hit)return undefined;
		const pixbuf=this.cellNodes.get(hit.iter)?.image!==undefined;
		return {path:this.model!.getPath(hit.iter),cell:pixbuf&&hit.cell===0?'pixbuf':'text'};
	}
	// gtk_icon_view_get_cursor (the path; vgtk has no cell objects)
	getCursor():TreePath|undefined{
		return this.cursor&&this.model?.has(this.cursor)?this.model.getPath(this.cursor):undefined;
	}
	// gtk_icon_view_get_item_row and _get_item_column: -1 for a path with
	// no item or before the first allocation
	getItemRow(path:TreePath):number{return this.itemAllocation(path)?.row??-1;}
	getItemColumn(path:TreePath):number{return this.itemAllocation(path)?.col??-1;}
	private itemAllocation(path:TreePath):IconAllocation|undefined{
		const iter=this.model?.getIter(path);
		if(!iter)return undefined;
		const index=[...this.cellNodes.keys()].indexOf(iter);
		return index<0?undefined:this.allocations()?.[index];
	}
	private hasFocus():boolean{return this.element.contains(this.element.ownerDocument.activeElement);}
	private unselectAllInternal():boolean{
		if(this.getProperty('selection-mode')==='none'||!this.selected.size)return false;
		this.selected.clear();return true;
	}
	private selectAllBetween(anchor:TreeIter,cursor:TreeIter):boolean{
		const items=this.allocations(),iters=[...this.cellNodes.keys()];
		const a=iters.indexOf(anchor),c=iters.indexOf(cursor);
		if(!items||a<0||c<0)return false;
		let dirty=false;
		for(const index of iconItemsBetween(items,a,c))if(!this.selected.has(iters[index])){this.selected.add(iters[index]);dirty=true;}
		return dirty;
	}
	// gtk_icon_view_real_move_cursor, the "move-cursor" keybinding signal.
	// modify and extend are the Ctrl and Shift state of the current event.
	moveCursor(step:IconMovementStep,count:number,state:{modify?:boolean;extend?:boolean}={}):boolean{
		if(!this.hasFocus()||!this.model)return false;
		this.grabFocus();
		const items=this.allocations()??[],iters=[...this.cellNodes.keys()];
		const index=this.cursor?iters.indexOf(this.cursor):-1;
		const viewport=scrollViewport(this.element);
		const target=iconCursorTarget(items,index<0?undefined:index,step,count,viewport?.clientHeight??0);
		// gtk_widget_keynav_failed: the default handler rings the error bell
		// and keeps focus here for arrow directions.
		if(target.keynavFailed)this.emit('keynav-failed',target.keynavFailed);
		else if(target.item!==undefined){
			const iter=iters[target.item],mode=this.getProperty('selection-mode');
			if(state.modify||!state.extend||!this.anchor||!this.model.has(this.anchor)||mode!=='multiple')this.anchor=iter;
			this.cursor=iter;
			let dirty=false;
			if(!state.modify&&mode!=='none'){dirty=this.unselectAllInternal();dirty=this.selectAllBetween(this.anchor,iter)||dirty;}
			this.updateSelection();
			this.scrollToPath(this.model.getPath(iter));
			if(dirty)this.emit('selection-changed');
		}
		this.drawKeyFocus=true;this.updateCursorFocus();
		return true;
	}
	// gtk_icon_view_button_press for GDK_BUTTON_PRIMARY: selection and the
	// cursor follow the press, not the click, so a drag starting on an item
	// drags that item.
	private buttonPress(event:PointerEvent):void{
		const model=this.model;
		if(!model)return;
		if(!this.hasFocus())this.grabFocus();
		const [x,y]=this.binCoords(event);
		const hit=this.hitTest(x,y,false),mode=this.getProperty('selection-mode');
		const modify=event.ctrlKey||event.metaKey,extend=event.shiftKey;
		let dirty=false;
		if(hit&&(hit.cell!==undefined||this.selected.has(hit.iter))){
			const iter=hit.iter;
			this.scrollToPath(model.getPath(iter));
			if(mode==='none')this.cursor=iter;
			else if(mode==='multiple'&&extend){
				this.unselectAllInternal();
				this.cursor=iter;
				if(!this.anchor||!model.has(this.anchor))this.anchor=iter;
				else this.selectAllBetween(this.anchor,iter);
				dirty=true;
			}else{
				if((mode==='multiple'||(mode==='single'&&this.selected.has(iter)))&&modify){
					if(!this.selected.delete(iter))this.selected.add(iter);
				}else{this.unselectAllInternal();this.selected.add(iter);}
				dirty=true;
				this.cursor=iter;this.anchor=iter;
			}
			this.lastSingleClicked=iter;
		}else if(mode!=='browse'&&!modify)dirty=this.unselectAllInternal();
		this.updateCursorFocus();
		if(dirty){this.updateSelection();this.emit('selection-changed');}
	}
	private buttonRelease(event:PointerEvent):void{
		if(!this.getProperty('single-click-activate')||event.ctrlKey||event.metaKey||event.shiftKey||!this.lastSingleClicked||!this.model)return;
		const [x,y]=this.binCoords(event);
		if(this.hitTest(x,y,false)?.iter===this.lastSingleClicked)this.emit('item-activated',this.model.getPath(this.lastSingleClicked));
		this.lastSingleClicked=undefined;
	}
	// GDK_2BUTTON_PRESS; the browser reports it as dblclick after the
	// second release.
	private doubleClick(event:MouseEvent):void{
		if(event.button!==0||this.getProperty('single-click-activate')||!this.model)return;
		const [x,y]=this.binCoords(event);
		const iter=this.hitTest(x,y,false)?.iter;
		if(iter&&iter===this.lastSingleClicked)this.emit('item-activated',this.model.getPath(iter));
		this.lastSingleClicked=undefined;
	}
	setCursor(path:TreePath,_cell?:undefined,_startEditing=false):void {
		if(path.length!==1)return;
		const iter=this.model?.getIter(path);
		if(!iter)return;
		this.cursor=iter;this.updateCursorFocus();
		this.scrollToPath(path);
		// GTK's cursor item is independent of selection; this port has no
		// editable icon renderer, so editing is not started.
	}
	scrollToPath(path:TreePath,useAlign=false,rowAlign=0,colAlign=0):void {
		const iter=this.model?.getIter(path);
		if(!iter||!validAlign(rowAlign,colAlign))return;
		this.pendingScroll={iter,align:useAlign,row:rowAlign,col:colAlign};
		if(!this.queued)this.flushScroll();
	}
	private flushScroll():void {
		const request=this.pendingScroll,viewport=scrollViewport(this.element),view=viewportRect(this.element);
		if(!request||!viewport||!view)return;
		const node=this.nodes.get(request.iter);
		if(!node){if(!this.model?.has(request.iter))this.pendingScroll=undefined;return;}
		this.pendingScroll=undefined;
		const r=node.getBoundingClientRect();
		viewport.scrollLeft+=scrollDelta(r.left,r.right,view.left,view.right,request.align,request.col,true);
		viewport.scrollTop+=scrollDelta(r.top,r.bottom,view.top,view.bottom,request.align,request.row,true);
	}
	private updateSelection(): void {
		for (const [iter, item] of this.nodes) {
			item.classList.toggle('selected', this.selected.has(iter));
			item.setAttribute('aria-selected', String(this.selected.has(iter)));
		}
	}
	private select(iter: TreeIter, toggle: boolean): void {
		const mode = this.getProperty('selection-mode');
		if (mode === 'none') return;
		const before = [...this.selected];
		if (mode !== 'multiple' || !toggle) this.selected.clear();
		if (!(toggle && mode === 'multiple' && this.selected.delete(iter))) this.selected.add(iter);
		this.updateSelection();
		if (before.length !== this.selected.size || before.some(row => !this.selected.has(row))) this.emit('selection-changed');
	}
	selectPath(path: TreePath): void {
		const iter = this.model?.getIter(path);
		if (iter && !this.selected.has(iter)) this.select(iter, this.getProperty('selection-mode') === 'multiple');
	}
	unselectAll():void{
		if(!this.selected.size)return;
		this.selected.clear();this.updateSelection();this.emit('selection-changed');
	}
	selectAll():void{
		if(this.getProperty('selection-mode')!=='multiple'||!this.model)return;
		const before=this.selected.size;
		for(const iter of this.model.getRows())if(this.model.has(iter))this.selected.add(iter);
		this.updateSelection();if(this.selected.size!==before)this.emit('selection-changed');
	}
	unselectPath(path:TreePath):void{
		const iter=this.model?.getIter(path);
		if(iter&&this.selected.delete(iter)){this.updateSelection();this.emit('selection-changed');}
	}
	getSelectedPaths(): TreePath[] {
		return this.model ? [...this.selected].filter(iter => this.model!.has(iter)).map(iter => this.model!.getPath(iter)) : [];
	}
	override dispose(): void {
		this.dead = true;
		this.scrollObserver.disconnect();
		this.element.ownerDocument.fonts?.removeEventListener('loadingdone',this.fontChange);
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.remeasure);
		for(const cell of this.cellNodes.values()){clearPangoText(cell.label);if(cell.image)clearPixbuf(cell.image);}
		for (const id of this.signals) this.model?.disconnect(id);
		super.dispose();
	}
}

// The text a tooltip shows for tooltip-column markup; markup Pango rejects
// leaves the tooltip label empty.
export function tooltipMarkupText(markup: string): string {
	try { return parseMarkup(markup).text; } catch { return ''; }
}
