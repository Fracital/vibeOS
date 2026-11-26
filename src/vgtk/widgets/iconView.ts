// GTK gtk/gtkiconview.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// CSS grid replaces cell area layout; selection uses stable model iterators.
import {scrollViewport,viewportRect,scrollDelta,validAlign} from './viewScroll';
import { pangoMarkup } from './label';
import {iconCellTextOptions,paintPangoText} from '../theme/paintText';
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
	private pendingScroll?:{iter:TreeIter;align:boolean;row:number;col:number};
	private readonly scrollObserver:ResizeObserver;
	constructor(properties: WidgetProperties = {}) {
		super({ 'selection-mode': 'single', 'item-width': 96, 'item-orientation': 'vertical', 'layout-mode':'rows', columns: -1,
			'pixbuf-size': -1, 'item-padding': 6, margin: 6, 'tooltip-column': -1, 'single-click-activate': false, 'text-column': 0, 'markup-column': -1, 'pixbuf-column': -1, spacing: 0, 'row-spacing': 6, 'column-spacing': 6, ...properties }, 'iconview');
		this.element.style.display = 'grid';
		this.element.style.alignContent = 'start';
		this.element.tabIndex = 0;
		this.scrollObserver=new ResizeObserver(()=>{this.layoutColumns();this.flushScroll();});
		this.scrollObserver.observe(this.element);
		this.setModel(this.getProperty<GtkTreeStore>('model'));
	}
	setModel(model?: GtkTreeStore): void {
		if (model === this.model && this.signals.length) return;
		for (const id of this.signals) this.model?.disconnect(id);
		this.signals = [];
		this.model = model;
		this.cursor=undefined;this.pendingScroll=undefined;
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
		const width = this.getProperty<number>('item-width');
		const columns = this.getProperty<number>('columns');
		const track = width > 0 ? 'minmax(0, ' + width + 'px)' : 'minmax(0, 1fr)';
		this.element.style.gridAutoFlow='row';
		this.element.style.gridTemplateRows='';
		this.element.style.gridAutoColumns='';
		this.element.style.gridTemplateColumns = 'repeat(' + (columns > 0 ? columns : 'auto-fill') + ', ' + track + ')';
		this.element.style.padding = this.getProperty('margin') + 'px';
		this.element.style.rowGap = this.getProperty('row-spacing') + 'px';
		this.element.style.columnGap = this.getProperty('column-spacing') + 'px';
		this.element.replaceChildren();
		this.nodes.clear();
		if (!this.model) return;
		const model = this.model;
		let changed = false;
		for (const iter of this.selected) if (!model.has(iter)) { this.selected.delete(iter); changed = true; }
		for (const iter of model.getRows()) {
			const item = document.createElement('div');
			item.className = 'g-cell';
			item.style.padding = this.getProperty('item-padding') + 'px';
			item.style.boxSizing = 'border-box';
			item.style.display = 'flex';
			item.style.flexDirection = this.getProperty('item-orientation') === 'horizontal' ? 'row' : 'column';
			item.style.alignItems = 'center';
			item.style.gap = this.getProperty('spacing') + 'px';
			item.tabIndex = 0;
			const iconColumn = this.getProperty<number>('pixbuf-column');
			if (iconColumn >= 0 && model.get(iter, iconColumn)) {
				const image = document.createElement('img');
				image.src = String(model.get(iter, iconColumn));
				image.alt = '';
				const size=this.getProperty<number>('pixbuf-size');
				if(size>0){image.style.maxWidth=size+'px';image.style.maxHeight=size+'px';image.style.objectFit='scale-down';}
				image.style.flexShrink='0';
				item.append(image);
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
			item.append(label);
			// Cell allocation is owned by the view. Drawing uses the same
			// Pango options as its requisition, including middle ellipsis.
			if(markupColumn<0)paintPangoText(label,iconCellTextOptions({
				wrapWidth:this.getProperty<number>('text-wrap-width'),
				widthChars:this.getProperty<number>('text-width-chars'),
				ellipsize:this.getProperty<string>('text-ellipsize'),
				wrapMode:this.getProperty<string>('text-wrap-mode'),
				alignment:this.getProperty<string>('text-alignment'),
				xalign:this.getProperty<number>('text-xalign'),
				yalign:this.getProperty<number>('text-yalign'),
			}));
			const tooltip=this.getProperty<number>('tooltip-column');
			if(tooltip>=0)item.title=String(model.get(iter,tooltip)??'');
			item.onclick = event => {this.cursor=iter;this.select(iter, event.ctrlKey || event.metaKey);if(this.getProperty('single-click-activate')&&event.detail<=1)this.emit('item-activated',model.getPath(iter));};
			item.ondblclick = () => {if(!this.getProperty('single-click-activate'))this.emit('item-activated', model.getPath(iter));};
			item.onkeydown = event => { if (event.key === 'Enter') this.emit('item-activated', model.getPath(iter)); };
			this.nodes.set(iter, item);
			this.element.append(item);
		}
		this.layoutColumns();
		this.updateSelection();
		this.flushScroll();
		if (changed) this.emit('selection-changed');
	}
	// XfceIconView layout_cols: the tallest item fixes the row height;
	// fill one column before advancing horizontally.
	private layoutColumns():void {
		if(this.getProperty('layout-mode')!=='columns'||!this.nodes.size)return;
		const viewport=scrollViewport(this.element);
		if(!viewport||!viewport.clientHeight)return;
		const margin=Number(this.getProperty('margin')),gap=Number(this.getProperty('row-spacing'));
		const height=Math.max(1,...[...this.nodes.values()].map(node=>Math.ceil(node.getBoundingClientRect().height)));
		const rows=Math.max(1,Math.min(this.nodes.size,Math.floor((viewport.clientHeight-2*margin+gap)/(height+gap))));
		const width=Number(this.getProperty('item-width'));
		this.element.style.gridAutoFlow='column';
		this.element.style.gridTemplateRows='repeat('+rows+', '+height+'px)';
		this.element.style.gridTemplateColumns='';
		this.element.style.gridAutoColumns=width>0?width+'px':'max-content';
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
		this.cursor=iter;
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
		for (const id of this.signals) this.model?.disconnect(id);
		super.dispose();
	}
}
