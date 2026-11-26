// GTK gtk/gtkiconview.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// XfceIconView cell requisition and integer allocation; stable model iterators.
import {scrollViewport,viewportRect,scrollDelta,validAlign} from './viewScroll';
import { pangoMarkup } from './label';
import {iconCellTextOptions,measurePangoText,paintPangoText,clearPangoText} from '../theme/paintText';
import {paintPixbuf,clearPixbuf} from '../theme/pixbufPaint';
import {layoutIcons,type CellRequest,type IconLayout} from './iconLayout';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkTreeStore, type TreeIter, type TreePath } from './treeStore';

export class GtkIconView extends GtkWidget {
	private model?: GtkTreeStore;
	private signals: number[] = [];
	private readonly selected = new Set<TreeIter>();
	private readonly nodes = new Map<TreeIter, HTMLElement>();
	private queued = false;
	private dead = false;
	private cursor?:TreeIter;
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
			'pixbuf-size': -1, 'item-padding': 6, 'text-wrap-width':-1,'text-width-chars':-1,'text-xalign':0.5,'text-yalign':0.5,'text-alignment':'left','text-ellipsize':'none','text-wrap-mode':'word-char','icon-xpad':0,'icon-ypad':0,'text-xpad':0,'text-ypad':0, margin: 6, 'tooltip-column': -1, 'single-click-activate': false, 'text-column': 0, 'markup-column': -1, 'pixbuf-column': -1, spacing: 0, 'row-spacing': 6, 'column-spacing': 6, ...properties }, 'iconview');
		this.element.style.display='block';
		this.element.style.position='relative';
		this.element.tabIndex = 0;
		this.updateCursorFocus();
		// XfceIconView button_press clears DRAW_KEYFOCUS. Keyboard
		// navigation/focus restores it without treating viewport focus
		// itself as a cursor item.
		this.listen('pointerdown',()=>{this.drawKeyFocus=false;this.updateCursorFocus();});
		this.listen('keydown',event=>{
			const key=event as KeyboardEvent;
			if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','PageUp','PageDown','Tab'].includes(key.key)){
				this.drawKeyFocus=true;this.updateCursorFocus();
			}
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
		this.cursor=undefined;this.pendingScroll=undefined;this.updateCursorFocus();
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
			if (iconColumn >= 0 && model.get(iter, iconColumn)) {
				const image = document.createElement('img');
				image.src = String(model.get(iter, iconColumn));
				image.alt = '';
				const size=this.getProperty<number>('pixbuf-size');
				if(size>0){image.style.maxWidth=size+'px';image.style.maxHeight=size+'px';image.style.objectFit='scale-down';}
				image.style.flexShrink='0';
				image.style.position='absolute';
				image.addEventListener('load',()=>{const cell=this.cellNodes.get(iter);if(cell?.image===image){cell.request=undefined;this.allocateItems();}},{once:true});
				iconNode=image;item.append(image);paintPixbuf(image);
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
			if(tooltip>=0)item.title=String(model.get(iter,tooltip)??'');
			item.onclick = event => {this.cursor=iter;this.drawKeyFocus=false;this.updateCursorFocus();this.select(iter, event.ctrlKey || event.metaKey);if(this.getProperty('single-click-activate')&&event.detail<=1)this.emit('item-activated',model.getPath(iter));};
			item.ondblclick = () => {if(!this.getProperty('single-click-activate'))this.emit('item-activated', model.getPath(iter));};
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
	private allocateItems():void{
		if(this.dead||!this.element.isConnected)return;
		const viewport=scrollViewport(this.element);
		if(viewport!==this.viewport){if(this.viewport)this.scrollObserver.unobserve(this.viewport);this.viewport=viewport;if(viewport)this.scrollObserver.observe(viewport);}
		const width=viewport?.clientWidth??this.element.parentElement?.clientWidth??0;
		const height=viewport?.clientHeight??this.element.parentElement?.clientHeight??0;
		if(!width||!this.element.getClientRects().length)return;
		const options=this.textOptions(),pad=this.number('item-padding'),horizontal=this.getProperty('item-orientation')==='horizontal';
		const requests=[...this.cellNodes.values()].map(cell=>{
			if(cell.request)return cell.request;
			const {label,image,text,markup}=cell;
			const cells:CellRequest[]=[];
			if(image){
				const iconSize=Number(this.getProperty('pixbuf-size'));
				const iw=iconSize>0?iconSize:image.naturalWidth,ih=iconSize>0?iconSize:image.naturalHeight;
				const xpad=this.number('icon-xpad'),ypad=this.number('icon-ypad');
				cells.push({width:iw+2*xpad,height:ih+2*ypad,xpad,ypad,xalign:0.5,yalign:0.5});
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
		const layout=layoutIcons(requests,{width,height,itemWidth,columns:Number(this.getProperty('columns')),margin:this.number('margin'),focus:(Number.isFinite(focus)?focus:1)+pad,spacing:this.number('spacing'),rowSpacing:this.number('row-spacing'),columnSpacing:this.number('column-spacing'),horizontal,columnMajor:this.getProperty('layout-mode')==='columns',rtl:getComputedStyle(this.element).direction==='rtl'},this.layout);
		this.layout=layout;
		this.element.style.width=viewport?Math.max(width,layout.width)+'px':'';
		this.element.style.height=Math.max(viewport?height:0,layout.height)+'px';
		for(const [index,cell] of [...this.cellNodes.values()].entries()){
			const a=layout.items[index],req=requests[index].cells;
			Object.assign(cell.item.style,{left:a.x-pad+'px',top:a.y-pad+'px',width:a.width+2*pad+'px',height:a.height+2*pad+'px'});
			let i=0;
			if(cell.image){
				const r=a.cells[i],c=req[i++];
				const w=Math.max(0,c.width-2*c.xpad),h=Math.max(0,c.height-2*c.ypad);
				Object.assign(cell.image.style,{left:pad+r.x+Math.trunc((r.width-w)*c.xalign)+'px',top:pad+r.y+Math.trunc((r.height-h)*c.yalign)+'px',width:w+'px',height:h+'px',objectFit:'contain'});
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
