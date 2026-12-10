import {paintPixbuf} from '../theme/pixbufPaint';
// GTK gtk/gtktreeview.c and gtk/gtktreeviewcolumn.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// DOM rows and headers replace GDK drawing; model identity persists across reordering.
import { GObject } from '../object';
import {allocateCellArea,type CellAreaRequest} from './cellAreaAllocation';
import {measurePangoText,paintPangoText,clearPangoText} from '../theme/paintText';
import { GtkWidget, type WidgetProperties } from './widget';
import type {RequestedSize} from '../sizeRequest';
import { GtkCellRendererToggle } from './cellRendererToggle';
import { pangoMarkup } from './label';
import {scrollViewport,viewportRect,scrollDelta,validAlign} from './viewScroll';
import { GtkListStore, GtkTreeStore, type TreeIter, type TreePath, type TreeRowDragData } from './treeStore';
import { GtkEntry } from './entry';
import { GtkBox } from './box';
import { GtkFrame, GtkTooltip } from './misc';
import {applyThemeScope,themeScopeOf,defaultThemeScope} from '../theme/scope';

// GtkTreeViewSearchEqualFunc: TRUE means the row does NOT match.
export type TreeSearchEqualFunc=(model:GtkTreeStore,column:number,key:string,iter:TreeIter)=>boolean;
export interface TreeTooltipContext {model:GtkTreeStore;path:TreePath;iter:TreeIter}
// index is GTK's selected_iter: the 1-based match the cursor is on.
interface TreeSearchPopup {surface:HTMLElement;frame:GtkFrame;entry:GtkEntry;open:boolean;changed?:number;timer?:ReturnType<typeof setTimeout>;index:number}
// gtktreeview.c GTK_TREE_VIEW_SEARCH_DIALOG_TIMEOUT.
export const TREE_SEARCH_DIALOG_TIMEOUT=5000;
// g_utf8_casefold is full case folding. Folding per code point through
// upper case maps sharp s to ss and final sigma to sigma, which
// toLowerCase alone does not; per code point avoids JS's
// context-sensitive final sigma rule.
function searchFold(text:string):string{
	return Array.from(text.normalize('NFKD'),ch=>ch.toUpperCase().toLowerCase()).join('');
}
// gtk_tree_view_search_equal_func: G_NORMALIZE_ALL (NFKD) plus casefold,
// then a prefix comparison. A value that does not transform to a string
// (or a NULL string) never matches.
export function treeSearchEqual(model:GtkTreeStore,column:number,key:string,iter:TreeIter):boolean{
	const value=model.get(iter,column);
	if(value==null||typeof value==='object'||typeof value==='function'||typeof value==='symbol')return true;
	return !searchFold(String(value)).startsWith(searchFold(key));
}

// GtkTreeViewDropPosition, by its GEnum nick.
export type TreeViewDropPosition='before'|'after'|'into-or-before'|'into-or-after';
// gtktreeview.c AUTO_EXPAND_TIMEOUT, SCROLL_EDGE_SIZE and the 150 ms
// add_scroll_timeout interval.
export const TREE_AUTO_EXPAND_TIMEOUT=500;
const TREE_SCROLL_EDGE_SIZE=15;
const TREE_SCROLL_TIMEOUT=150;
// The GTK_TREE_MODEL_ROW target; GTK_TARGET_SAME_WIDGET keeps it local.
const TREE_MODEL_ROW='application/x-vgtk-gtk-tree-model-row';
// g_value_transform to G_TYPE_STRING for the values a vgtk store holds.
// No transform exists for objects; a NULL string is no tooltip.
function treeValueString(value:unknown,type?:string):string|undefined{
	if(value==null)return;
	if(typeof value==='string')return value;
	if(typeof value==='boolean')return value?'TRUE':'FALSE';
	if(typeof value==='bigint')return String(value);
	if(typeof value!=='number')return;
	if(type==='double'||type==='float')return value.toFixed(6);
	return type&&/^u?(?:int|long|int64|char)$/.test(type)?String(Math.trunc(value)):String(value);
}
// gtk_cell_renderer_get_state: a renderer whose "sensitive" is FALSE
// draws with GTK_STATE_FLAG_INSENSITIVE. aria-disabled is the state the
// theme engine maps :disabled to, so -gtk-icon-effect reaches the pixbuf
// through --vgtk-icon-opacity. Cell text is not drawn on the treeview CSS
// node here, so it takes the theme's insensitive_fg_color directly (a
// selected insensitive row keeps that color instead of the theme's
// :disabled:selected mix).
function markCellInsensitive(node:HTMLElement,text:boolean):void{
	node.setAttribute('aria-disabled','true');
	node.dataset.vgtkCellInsensitive='';
	if(text)node.style.color='var(--vgtk-color-insensitive_fg_color, currentColor)';
	else node.style.opacity='var(--vgtk-icon-opacity, 1)';
}

// GtkCellLayout pack_start/pack_end: fixed=TRUE, align=FALSE.
export interface TreeCellRenderer {
	kind:'text'|'pixbuf'|'spinner';
	textColumn?:number; text?:string; markupColumn?:number;
	iconColumn?:number; iconUrl?:string; size?:number; symbolic?:boolean;
	visibleColumn?:number; activeColumn?:number; visible?:boolean;
	// GtkCellRenderer "sensitive", fixed or as an attribute from a column.
	sensitive?:boolean; sensitiveColumn?:number;
	xpad?:number; ypad?:number; xalign?:number; yalign?:number;
	weight?:number; weightColumn?:number; styleColumn?:number; ellipsize?:'none'|'start'|'middle'|'end'; widthChars?:number; singleParagraphMode?:boolean;
	activatable?:boolean;
}
interface PackedCell {renderer:TreeCellRenderer;expand:boolean;end:boolean;id:number}
export class GtkTreeViewColumn extends GObject {
	private packed:PackedCell[]=[];
	private nextCellId=0;
	packStart(renderer:TreeCellRenderer,expand=false):void{this.pack(renderer,expand,false);}
	packEnd(renderer:TreeCellRenderer,expand=false):void{this.pack(renderer,expand,true);}
	private pack(renderer:TreeCellRenderer,expand:boolean,end:boolean):void{
		if(this.packed.some(cell=>cell.renderer===renderer))throw Error('Cell renderer already packed');
		this.packed.push({renderer,expand,end,id:this.nextCellId++});this.notify('renderers');
	}
	clearRenderers():void{this.packed=[];this.notify('renderers');}
	getRenderers():readonly TreeCellRenderer[]{return this.packed.map(cell=>cell.renderer);}
	getPackedCells():readonly PackedCell[]{return [...this.packed.filter(cell=>!cell.end),...this.packed.filter(cell=>cell.end).reverse()];}
	queueResize():void{this.notify('renderers');}

	constructor(properties: Record<string, unknown> = {}) {
		super({ title: '', textColumn: 0, visible: true, sortable: false, reorderable: false, expand: false, xalign: 0, headerAlignment: 0, xpad: 2, ypad: 2, iconXpad: 0, iconYpad: 0, ...properties });
	}
}
// gtk_cell_renderer_text_get_size uses a gint y_offset (truncation),
// relative to the integer cell area, not a fractional flex center.
export function treeCellYOffset(areaHeight:number,rendererHeight:number,alignment=0.5):number{
	return Math.max(0,Math.trunc((areaHeight-rendererHeight)*Math.max(0,Math.min(1,alignment))));
}
export class GtkTreeView extends GtkWidget {
	private readonly table: HTMLTableElement;
	private readonly head: HTMLTableSectionElement;
	private readonly colgroup: HTMLTableColElement;
	private readonly allocationObserver: ResizeObserver;
	private requests: number[] = [];
	// Deepest rendered row, 0 for top level (GTK depth - 1).
	private maxDepth=0;
	private readonly themeChanged=()=>{this.measureColumns();this.allocateColumns();};
	private packedRequests=new Map<GtkTreeViewColumn,Map<number,{minimum:number;natural:number}>>();
	private requestedColumns: GtkTreeViewColumn[] = [];
	private readonly body: HTMLTableSectionElement;
	private readonly emptyFocus:HTMLDivElement;
	private readonly columns: GtkTreeViewColumn[] = [];
	private readonly columnSignals = new Map<GtkTreeViewColumn, number>();
	private model?: GtkTreeStore;
	private modelSignals: number[] = [];
	private readonly selected = new Set<TreeIter>();
	private readonly expanded = new Set<TreeIter>();
	private readonly rowNodes = new Map<TreeIter, HTMLTableRowElement>();
	private separator?: (model: GtkTreeStore, iter: TreeIter) => boolean;
	private selectionFunc?:(path:TreePath,currentSelected:boolean)=>boolean;
	private queued = false;
	private dead = false;
	private dragged?: GtkTreeViewColumn;
	private cursor?:TreeIter;
	private focusColumn?:GtkTreeViewColumn;
	private pendingScroll?:{iter?:TreeIter;column?:GtkTreeViewColumn;align:boolean;row:number;col:number};
	private readonly scrollObserver:ResizeObserver;
	private editor?: {iter:TreeIter;column:GtkTreeViewColumn;input:HTMLInputElement;finish:(commit:boolean)=>void};
	private searchEqualFunc:TreeSearchEqualFunc=treeSearchEqual;
	private search?:TreeSearchPopup;
	private searchKey?:KeyboardEvent;
	private readonly searchKeyDecide=(event:Event)=>this.decideSearchKey(event as KeyboardEvent);
	private readonly searchKeyTarget:EventTarget;
	private tooltipPointer?:{x:number;y:number};
	private tooltipNode?:{node:HTMLElement;title:string|null};
	private tooltipArea?:TreeIter;
	private tooltipQuery?:GtkTooltip;
	private tooltipRow?:TreeIter;
	// gtk_tree_view_set_tooltip_column's query-tooltip handler.
	private tooltipColumnHandler?:number;
	// The drag context data GTK keeps for a row drag from this view:
	// gtk-tree-view-source-row (an iter is the row reference) and, once
	// dropped, gtk-tree-view-dest-row.
	private rowDrag?:{model:GtkTreeStore;source:TreeIter;node:HTMLElement};
	// priv->drag_dest_row (as an iter reference), drag_dest_pos, empty_view_drop
	private dragDestIter?:TreeIter;
	private dragDestPos:TreeViewDropPosition='before';
	private emptyViewDrop=false;
	private openDestTimer?:ReturnType<typeof setInterval>;
	private scrollTimer?:ReturnType<typeof setInterval>;
	// priv->event_last_y, in client coordinates
	private eventLastY?:number;
	private readonly dropIndicator:HTMLDivElement;

	constructor(properties: WidgetProperties = {}) {
		super({ 'selection-mode': 'single', 'headers-visible': true,'show-expanders':true,'level-indentation':0,'alternative-sort-arrows':false,'enable-search':true,'search-column':-1, ...properties }, 'treeview');
		this.table = document.createElement('table');
		this.table.style.width = '100%';
		this.element.style.minWidth = '0';
		this.element.style.position='relative';
		this.colgroup = document.createElement('colgroup');
		this.table.append(this.colgroup);
		this.allocationObserver = new ResizeObserver(() => {
			if (this.requestedColumns.length && (!this.requests.length || this.requests.some((w, i) => w < this.columnIconFloor(this.requestedColumns[i])))) {
				this.measureColumns();
			}
			this.allocateColumns();
			this.updateEmptyFocus();
		});
		this.allocationObserver.observe(this.element);
		this.table.style.borderCollapse = 'separate';
		this.table.style.borderSpacing='0';
		this.head = this.table.createTHead();
		this.allocationObserver.observe(this.head);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.themeChanged);
		this.body = this.table.createTBody();
		this.allocationObserver.observe(this.body);
		this.element.append(this.table);
		this.emptyFocus=document.createElement('div');
		this.emptyFocus.dataset.vgtkTreeEmptyFocus='';
		this.emptyFocus.setAttribute('aria-hidden','true');
		Object.assign(this.emptyFocus.style,{position:'absolute',left:'0',right:'0',bottom:'0',pointerEvents:'none'});
		this.element.append(this.emptyFocus);
		// gtk_tree_view_bin_draw renders the drop indicator as a frame on
		// the treeview CSS node with :drop(active) and before, after or
		// into: only the frame, never the node's background.
		this.dropIndicator=document.createElement('div');
		this.dropIndicator.dataset.vgtkTreeDropIndicator='';
		this.dropIndicator.setAttribute('aria-hidden','true');
		Object.assign(this.dropIndicator.style,{display:'none',position:'absolute',left:'0',pointerEvents:'none',boxSizing:'border-box',margin:'0',padding:'0',minWidth:'0',minHeight:'0',background:'none',boxShadow:'none',outline:'none',zIndex:'1'});
		this.element.append(this.dropIndicator);
		this.element.dataset.vgtkTreeKeyfocus='';
		this.element.tabIndex = 0;
		this.element.setAttribute('role', 'treegrid');
		this.element.classList.add('view');
		this.head.classList.add('g-header');
		this.head.style.position='sticky';
		this.head.style.top='0';
		// GTK header is above the bin window and takes the view background.
		this.table.style.backgroundColor='inherit';
		this.head.style.backgroundColor='inherit';
		this.head.style.zIndex='1';
		this.scrollObserver=new ResizeObserver(()=>this.flushScroll());
		this.scrollObserver.observe(this.element);
		this.setModel(this.getProperty<GtkTreeStore | undefined>('model'));
		this.listen('pointerdown',()=>{delete this.element.dataset.vgtkTreeKeyfocus;});
		this.listen('focus',()=>{if(this.element.matches(':focus-visible'))this.element.dataset.vgtkTreeKeyfocus='';});
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			if (this.editor) return;
			const rows = [...this.rowNodes.keys()].filter(iter => !this.separator?.(this.model!, iter));
			const current = rows.findIndex(iter => iter===this.cursor);
			if (key.key === 'ArrowDown' || key.key === 'ArrowUp') {
				this.element.dataset.vgtkTreeKeyfocus='';
				const next = rows[Math.max(0, Math.min(rows.length - 1, current + (key.key === 'ArrowDown' ? 1 : -1)))];
				if (next && this.model) this.setCursor(this.model.getPath(next),this.focusColumn);
				key.preventDefault();
			} else if (key.key === 'F2' && current >= 0 && this.model) {
				const column = this.columns.find(col => col.getProperty('editable') || col.getProperty('editableColumn') !== undefined);
				if (column) this.startEditing(this.model.getPath(rows[current]), column);
			} else if (key.key === 'Enter' && current >= 0 && this.model) {
				const column=this.focusColumn?.getProperty('visible')?this.focusColumn:this.columns.find(col=>col.getProperty('visible'));
				if(column)this.rowActivated(this.model.getPath(rows[current]),column);
			}
			if(this.searchStartKey(key))this.searchKey=key;
		});
		// GTK delivers a key to the toplevel's key-press-event handlers
		// before the focus widget, so an application shortcut (the task
		// manager's Ctrl+F) wins over interactive search. DOM bubbling
		// reaches ancestors after the tree; decide once the event has
		// finished bubbling, and only when nobody consumed it.
		const doc=this.element.ownerDocument;
		this.searchKeyTarget=doc.defaultView??doc;
		this.searchKeyTarget.addEventListener('keydown',this.searchKeyDecide);
		this.listen('pointermove',event=>{const pointer=event as PointerEvent;this.pointerTooltip(pointer.clientX,pointer.clientY);});
		this.listen('pointerleave',()=>{this.tooltipPointer=undefined;this.clearTooltip();});
		this.listen('dragstart',event=>this.rowDragBegin(event as DragEvent));
		this.listen('dragenter',event=>this.rowDragMotion(event as DragEvent));
		this.listen('dragover',event=>this.rowDragMotion(event as DragEvent));
		this.listen('dragleave',event=>this.rowDragLeave(event as DragEvent));
		this.listen('drop',event=>this.rowDragDrop(event as DragEvent));
		this.applyTooltipColumn();
	}
	setModel(model?: GtkTreeStore): void {
		if (this.model === model && this.modelSignals.length) return;
		for (const id of this.modelSignals) this.model?.disconnect(id);
		this.modelSignals = [];
		this.model = model;
		this.cursor=undefined;this.pendingScroll=undefined;
		this.selected.clear();
		this.expanded.clear();
		if (model) for (const name of ['row-inserted', 'row-deleted', 'row-changed', 'rows-reordered']) {
			this.modelSignals.push(model.connect(name, () => this.schedule()));
		}
		// gtk_tree_view_row_inserted only adds a child to an existing child
		// rbtree, and gtk_tree_view_row_deleted frees it with the last child.
		// A row that gains its first child or loses its last is collapsed
		// until something (the task manager's expand_row) expands it.
		if(model)this.modelSignals.push(model.connect('row-has-child-toggled',(_model,_path,iter:TreeIter)=>{
			if(this.expanded.delete(iter))this.schedule();
		}));
		if (this.getProperty('model') !== model) super.setProperty('model', model);
		this.render();
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'model') this.setModel(value as GtkTreeStore);
		else if (['headers-visible','selection-mode','show-expanders','level-indentation','expander-column','alternative-sort-arrows','reorderable'].includes(name)) this.schedule();
		else if (name === 'tooltip-column') this.applyTooltipColumn();
	}
	appendColumn(column: GtkTreeViewColumn): void {
		if (this.columns.includes(column)) return;
		this.columns.push(column);
		this.columnSignals.set(column, column.connect('notify', () => this.schedule()));
		this.schedule();
		this.emit('columns-changed');
	}
	getColumns(): GtkTreeViewColumn[] { return [...this.columns]; }
	moveColumnAfter(column: GtkTreeViewColumn, baseColumn?: GtkTreeViewColumn): void {
		const index = this.columns.indexOf(column);
		if (index < 0 || column === baseColumn || (baseColumn && !this.columns.includes(baseColumn))) return;
		this.columns.splice(index, 1);
		this.columns.splice(baseColumn ? this.columns.indexOf(baseColumn) + 1 : 0, 0, column);
		this.schedule();
		this.emit('columns-changed');
	}
	// gtk_tree_view_row_activated emits the actual path/column pair.
	rowActivated(path:TreePath,column:GtkTreeViewColumn):void{this.emit('row-activated',path,column);}
	setSelectionFunc(callback?: (path:TreePath,currentSelected:boolean)=>boolean):void{this.selectionFunc=callback;}
	setExpanderColumn(column?:GtkTreeViewColumn):void{this.setProperty('expander-column',column);}
	setRowSeparatorFunc(callback: (model: GtkTreeStore, iter: TreeIter) => boolean): void { this.separator = callback; this.schedule(); }
	private schedule(): void {
		if (this.queued || this.dead) return;
		this.queued = true;
		queueMicrotask(() => { if(!this.queued)return;this.queued = false; if (!this.dead) this.render(); });
	}
	private render(): void {
		if (this.editor) {
			if (this.model?.has(this.editor.iter)) return;
			this.editor.finish(false);
		}
		const model = this.model;
		const columns = this.columns.filter(column => column.getProperty('visible'));
		this.requestedColumns=columns;
		this.requests=[];this.packedRequests.clear();
		if(!columns.length)this.publishWidthRequest();
		this.colgroup.replaceChildren(...columns.map(()=>document.createElement('col')));
		this.table.style.tableLayout='fixed';
		this.head.hidden = !this.getProperty('headers-visible');
		for(const label of this.table.querySelectorAll<HTMLElement>('[data-vgtk-pango-text]'))clearPangoText(label);
		this.head.replaceChildren();
		const header = this.head.insertRow();
		for (const column of columns) {
			const cell = document.createElement('th');
			const order = column.getProperty<string | undefined>('sortOrder');
			cell.className = 'g-button';
			// gtk_tree_view_column_get_button: CSS min-height belongs
			// to the header content box, in addition to its padding/border.
			const headerContents = document.createElement('div');
			headerContents.style.display = 'flex';
			headerContents.style.alignItems = 'center';
			headerContents.style.gap = '2px';
			const headerAlignment = Math.max(0,Math.min(1,Number(column.getProperty('headerAlignment'))));
			// GtkTreeViewColumn's own xalign defaults to 0; it is
			// independent from GtkCellRendererText's right-aligned cells.
			// GtkAlignment with xscale=0 keeps the label's natural width,
			// distributing surplus around it according to headerAlignment.
			const titleSlot=document.createElement('div');
			titleSlot.style.display='grid';
			titleSlot.style.alignSelf='stretch';
			titleSlot.style.alignContent='center';
			titleSlot.style.gridTemplateColumns=headerAlignment+'fr max-content '+(1-headerAlignment)+'fr';
			titleSlot.style.flex='1 1 auto';
			titleSlot.style.minWidth='0';
			headerContents.style.minHeight = 'var(--vgtk-css-min-height, 0px)';
			cell.append(headerContents);
			const title=document.createElement('span');title.className='g-label';title.textContent=String(column.getProperty('title')??'');
			title.style.gridColumn='2';title.style.display='block';title.style.position='relative';title.dataset.pangoHeaderText='';titleSlot.append(title);headerContents.append(titleSlot);
			paintPangoText(title,{singleParagraph:true,naturalWidth:true,inkOverhang:true});
			cell.style.whiteSpace='nowrap';
			if(order==='ascending'||order==='descending'||column.getProperty<number>('sortColumnId')>=0){
				const arrow=document.createElement('span');arrow.className='g-image vgtk-sort-arrow';
				// gtk_tree_view_column_update_button uses descending
				// arrow for GTK_SORT_ASCENDING unless alternative sort
				// arrows are enabled (GtkSettings default is FALSE).
				const alternative=Boolean(this.getProperty('alternative-sort-arrows'));
				arrow.dataset.iconName=(order==='ascending')!==alternative?'pan-down-symbolic':'pan-up-symbolic';
				arrow.style.display='inline-block';arrow.style.width='16px';arrow.style.height='16px';arrow.style.verticalAlign='middle';
				arrow.style.flexShrink='0';
				if(headerAlignment<=0.5)headerContents.append(arrow);else headerContents.prepend(arrow);
				if(order==='ascending'||order==='descending'){cell.setAttribute('aria-sort',order);paintPixbuf(arrow,'mask');}else arrow.style.opacity='0';
			}
			cell.style.textAlign = headerAlignment>0.5?'right':headerAlignment===0.5?'center':'left';
			if (column.getProperty('sortable')) {
				cell.tabIndex = 0;
				cell.onclick = () => column.emit('clicked');
				cell.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') column.emit('clicked'); };
			}
			if (column.getProperty('reorderable')) {
				cell.draggable = true;
				cell.ondragstart = () => { this.dragged = column; };
				cell.ondragover = event => event.preventDefault();
				cell.ondrop = event => { event.preventDefault(); if (this.dragged) this.moveColumnAfter(this.dragged, column); this.dragged = undefined; };
				cell.ondragend = () => { this.dragged = undefined; };
			}
			header.append(cell);
		}
		this.body.replaceChildren();
		this.rowNodes.clear();
		if (!model) { this.updateEmptyFocus();this.updateDropIndicator();this.measureColumns();this.allocateColumns();return; }
		let changed = false;
		for (const iter of this.selected) if (!model.has(iter)) { this.selected.delete(iter); changed = true; }
		for (const iter of this.expanded) if (!model.has(iter)) this.expanded.delete(iter);
		this.maxDepth=0;
		const visit = (parent: TreeIter | undefined, depth: number) => {
			for (const iter of model.getRows(parent)) {
				const row = this.body.insertRow();
				this.maxDepth=Math.max(this.maxDepth,depth);
				this.rowNodes.set(iter, row);
				// gtk_tree_view_set_reorderable makes every row a button 1
				// drag source; row_draggable is asked when the drag starts.
				if(this.getReorderable())row.draggable=true;
				const separator = this.separator?.(model, iter);
				if (separator) {
					const cell = row.insertCell(); cell.colSpan = Math.max(1, columns.length);
					cell.append(document.createElement('hr')); continue;
				}
				row.className = 'g-row';
				for (const [index, column] of columns.entries()) {
					const cell = row.insertCell();
					const cellSensitive=this.cellSensitive(column,model,iter);
					// gtk_tree_view_validate_row: renderer requisition plus
					// the separator; default GtkTreeView separators are 2px.
					cell.style.paddingBlock = 'calc(var(--vgtk-treeview-vertical-separator, 2px) / 2)';
					cell.style.paddingInline = 'calc(var(--vgtk-treeview-horizontal-separator, 2px) / 2)';
					cell.style.textAlign = Number(column.getProperty('xalign')) >= 0.5 ? 'right' : 'left';
					const background = column.getProperty<number | undefined>('backgroundColumn');
					const foreground = column.getProperty<number | undefined>('foregroundColumn');
					if (background !== undefined) cell.style.backgroundColor = String(model.get(iter, background) ?? '');
					if (foreground !== undefined) cell.style.color = String(model.get(iter, foreground) ?? '');
					// gtk_tree_view_validate_row / draw: hierarchy indentation
					// belongs to the actual expander column, not to flat lists.
					const expanderColumn=this.getProperty<GtkTreeViewColumn|undefined>('expander-column')??columns[0];
					if(!(model instanceof GtkListStore)&&column===expanderColumn){
						const show=this.getProperty('show-expanders');
						const indent=Math.max(0,Number(this.getProperty('level-indentation'))||0)*depth;
						const pitch='(var(--vgtk-treeview-expander-size, 14px) + var(--vgtk-treeview-horizontal-separator, 2px) / 2)';
						cell.style.paddingInlineStart='calc(var(--vgtk-treeview-horizontal-separator, 2px) / 2 + '+indent+'px'+(show?' + '+(depth+1)+' * '+pitch:'')+')';
						if(show&&model.getRows(iter).length){
							const expander=document.createElement('button');expander.type='button';
							expander.className='g-expander';expander.textContent=this.expanded.has(iter)?'-':'+';
							expander.setAttribute('aria-expanded',String(this.expanded.has(iter)));
							cell.style.position='relative';
							Object.assign(expander.style,{position:'absolute',insetInlineStart:'calc('+indent+'px + '+depth+' * '+pitch+')',top:'50%',transform:'translateY(-50%)',width:pitch.startsWith('(')?'calc'+pitch:pitch,padding:'0',border:'0',background:'none'});
							// gtk_tree_view_button_press on an expander runs the same
							// real_expand_row/real_collapse_row as the public API.
							expander.onclick=event=>{
								event.stopPropagation();
								if(this.model!==model||!model.has(iter))return;
								const path=model.getPath(iter);
								if(this.expanded.has(iter))this.collapseRow(path);else this.expandRow(path);
								this.queued=false;this.render();
							};
							cell.append(expander);
						}
					}
					const contents = document.createElement('div');
					contents.dataset.vgtkTreeCellContents='';
					contents.style.display = 'flex';
					contents.style.alignItems = 'center';
					contents.style.justifyContent = Number(column.getProperty('xalign')) >= 0.5 ? 'flex-end' : 'flex-start';
					contents.style.gap = Math.max(0, Number(column.getProperty('spacing') ?? 0)) + 'px';
					const packed=column.getPackedCells();
					if(packed.length){
						this.renderPackedCells(contents,column,model,iter);
						cell.append(contents);
						continue;
					}
					const icon = column.getProperty<number | undefined>('iconColumn');
					if (icon !== undefined) {
						const iconSrc = model.get(iter, icon);
						const rawSize = Number(column.getProperty('iconSize'));
						const size = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
						if (iconSrc) {
							const image = document.createElement('img');
							image.src = String(iconSrc);
							image.alt = '';
							if (size > 0) {
								image.style.width = size + 'px';
								image.style.height = size + 'px';
								image.style.objectFit = 'contain';
							}
							// GtkCellRendererPixbuf padding contributes to its preferred size.
							image.style.boxSizing='content-box';
							image.style.paddingInline=Math.max(0,Number(column.getProperty('iconXpad'))||0)+'px';
							image.style.paddingBlock=Math.max(0,Number(column.getProperty('iconYpad'))||0)+'px';
							image.style.flexShrink = '0';
							contents.append(image);
							if(!cellSensitive)markCellInsensitive(image,false);
							paintPixbuf(image,'cell-pixbuf');
						} else {
							// Reserve exact icon dimensions while async icons load so rows do not shift.
							const slotSize = size > 0 ? size : 16;
							const slot = document.createElement('span');
							slot.className = 'g-cell-icon-slot';
							slot.style.display = 'inline-block';
							slot.style.width = slotSize + 'px';
							slot.style.height = slotSize + 'px';
							slot.style.boxSizing = 'content-box';
							slot.style.paddingInline = Math.max(0, Number(column.getProperty('iconXpad')) || 0) + 'px';
							slot.style.paddingBlock = Math.max(0, Number(column.getProperty('iconYpad')) || 0) + 'px';
							slot.style.flexShrink = '0';
							contents.append(slot);
						}
					}
					const toggleColumn=column.getProperty<number|undefined>('toggleColumn');
					const renderer=column.getProperty<GtkCellRendererToggle|undefined>('toggleRenderer');
					if(toggleColumn!==undefined||renderer) {
						const toggle=document.createElement('button');
						toggle.type='button';
						toggle.className=renderer?.getProperty('radio')?'g-radio':'g-check';
						const active=toggleColumn!==undefined?Boolean(model.get(iter,toggleColumn)):Boolean(renderer?.getProperty('active'));
						const sensitiveColumn=column.getProperty<number|undefined>('toggleSensitiveColumn');
						const sensitive=sensitiveColumn===undefined||Boolean(model.get(iter,sensitiveColumn));
						toggle.disabled=!sensitive||!cellSensitive||renderer?.getProperty('activatable')===false||renderer?.getProperty('sensitive')===false;
						toggle.classList.toggle('checked',active);
						toggle.classList.toggle('inconsistent',Boolean(renderer?.getProperty('inconsistent')));
						toggle.setAttribute('role',renderer?.getProperty('radio')?'radio':'checkbox');
						toggle.setAttribute('aria-checked',String(active));
						toggle.onclick=event=>{
							event.stopPropagation();
							if(toggle.disabled||!model.has(iter))return;
							const path=model.getPath(iter);
							renderer?.activate(path.join(':'));
							column.emit('toggled',path);
						};
						contents.append(toggle);
					}
					const label = document.createElement('span');
					// GtkCellRendererText initializes both paddings to 2.
					const padText = (node: HTMLElement) => {
						// Pango logical width excludes GtkCellRenderer padding.
						node.style.boxSizing = 'content-box';
						node.style.paddingInline = Math.max(0, Number(column.getProperty('xpad'))) + 'px';
						node.style.paddingBlock = Math.max(0, Number(column.getProperty('ypad'))) + 'px';
					};
					const ellipsize=column.getProperty('ellipsize');
					const mode=ellipsize==='start'?1:ellipsize==='middle'?2:ellipsize==='end'?3:0;
					const single=Boolean(column.getProperty('single-line-mode'))||mode!==0;
					label.style.whiteSpace=single?'nowrap':'pre-wrap';
					if(mode){label.dataset.ellipsizedText=String(mode);label.dataset.widthChars=String(column.getProperty<number>('widthChars')??-1);}
					if(mode){label.style.overflow='hidden';label.style.textOverflow='ellipsis';label.style.minWidth='0';contents.style.minWidth='0';cell.style.overflow='hidden';}
					const markup = column.getProperty<number | undefined>('markupColumn');
					if (markup !== undefined && markup >= 0) {
						label.dataset.pangoMarkup=String(model.get(iter,markup)??'');
						label.append(pangoMarkup(label.dataset.pangoMarkup,document));
						label.style.whiteSpace=column.getProperty('single-line-mode')?'nowrap':'pre';
						if(column.getProperty('single-line-mode'))label.dataset.pangoSingleParagraph='';
					}
					else if(Number(column.getProperty('textColumn'))>=0) {
						label.textContent = String(model.get(iter, Number(column.getProperty('textColumn'))) ?? '');
						if(single||!label.textContent.includes('\n'))label.dataset.pangoPlainText='';
					}
					if ((markup !== undefined && markup >= 0) || Number(column.getProperty('textColumn')) >= 0) {
						padText(label);
						if(!cellSensitive)markCellInsensitive(label,true);
						// gtk_cell_renderer_text_render clips to the allocated cell,
						// not the smaller logical Pango extent.
						if(mode===0)label.dataset.vgtkCellInk='';
						contents.append(label);
						if(label.hasAttribute('data-pango-plain-text'))paintPangoText(label,{singleParagraph:true,
							ellipsize:mode,widthChars:column.getProperty<number>('widthChars'),naturalWidth:mode===0,inkOverhang:mode===0,
							xalign:Number(column.getProperty('xalign'))||0});
						else if(label.dataset.pangoMarkup!==undefined)paintPangoText(label,{markup:true,markupText:label.dataset.pangoMarkup,singleParagraph:label.hasAttribute('data-pango-single-paragraph'),ellipsize:mode,widthChars:column.getProperty<number>('widthChars'),naturalWidth:mode===0,inkOverhang:mode===0,xalign:Number(column.getProperty('xalign'))||0});
					}
					const suffixColumn=column.getProperty<number|undefined>('suffixColumn');
					if(suffixColumn!==undefined&&suffixColumn>=0){
						// gtk_tree_view_column_pack_end: the non-expanding trailing
						// renderer retains its own requisition before the main text.
						label.style.flex='1 1 auto';
						label.style.minWidth='0';
						const suffix=document.createElement('span');
						suffix.className='g-cell-suffix';
						padText(suffix);
						const suffixXpad=column.getProperty<number|undefined>('suffixXpad');
						if(suffixXpad!==undefined)suffix.style.paddingInline=Math.max(0,suffixXpad)+'px';
						suffix.style.flex='0 0 auto';
						suffix.style.boxSizing='content-box';
						suffix.style.whiteSpace='pre';
						suffix.style.textAlign='left';
						suffix.textContent=String(model.get(iter,suffixColumn)??'');
						if(!cellSensitive)markCellInsensitive(suffix,true);
						if(!suffix.textContent.includes('\n')){
							suffix.dataset.pangoPlainText='';
							paintPangoText(suffix,{singleParagraph:true,xalign:0});
						}
						contents.append(suffix);
					}
					cell.append(contents);
					cell.ondblclick = event => { if (this.startEditing(model.getPath(iter), column)) event.stopPropagation(); };
				}
				// gtk_tree_view_multipress_gesture_pressed locates the visible
				// column containing the pointer, sets focus_column, then uses
				// that column for double-click or single-click release.
				const columnAtEvent=(event:MouseEvent):GtkTreeViewColumn|undefined=>{
					const cell=event.target instanceof Element?event.target.closest('td'):null;
					return cell instanceof HTMLTableCellElement&&cell.parentElement===row?columns[cell.cellIndex]:undefined;
				};
				row.onclick = event => {
					const column=columnAtEvent(event);
					if(!column||this.model!==model||!model.has(iter))return;
					this.focusColumn=column;this.cursor=iter;this.select(iter, event.ctrlKey || event.metaKey);
						this.updateSelection();
					this.emit('cursor-changed');
					if(this.model===model&&model.has(iter)&&this.getProperty('activate-on-single-click')&&event.detail<=1&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey)
						this.rowActivated(model.getPath(iter),column);
				};
				row.oncontextmenu = () => { if (!this.selected.has(iter)) this.select(iter, false); };
				row.ondblclick = event => {
					const column=columnAtEvent(event);
					if(!column||this.model!==model||!model.has(iter)||this.getProperty('activate-on-single-click'))return;
					this.focusColumn=column;
					this.rowActivated(model.getPath(iter),column);
				};
				if (this.expanded.has(iter)) visit(iter, depth + 1);
			}
		};
		visit(undefined, 0);
		this.updateSelection();
		this.measureColumns();this.allocateColumns();
		if(this.cursor&&!this.rowNodes.has(this.cursor)){this.cursor=undefined;this.emit('cursor-changed');}
		this.updateEmptyFocus();
		this.updateDropIndicator();
		this.flushScroll();
		// The rebuilt rows dropped the title of the hovered row; query again
		// so a periodically refreshed model keeps its row tooltip.
		if(this.tooltipPointer){this.clearTooltip();this.pointerTooltip(this.tooltipPointer.x,this.tooltipPointer.y);}
		if (changed) this.emit('selection-changed');
	}
	private renderPackedCells(contents:HTMLElement,column:GtkTreeViewColumn,model:GtkTreeStore,iter:TreeIter):void{
		for(const {renderer:r,id,expand} of column.getPackedCells()){
			if(r.visible===false||r.visibleColumn!==undefined&&!model.get(iter,r.visibleColumn))continue;
			const iconUrl=r.kind==='pixbuf'?String(r.iconColumn!==undefined?model.get(iter,r.iconColumn)??'':r.iconUrl??''):'';
			const isSymbolic=r.kind==='pixbuf'&&Boolean(iconUrl)&&(Boolean(r.symbolic)||iconUrl.includes('-symbolic'));
			const node=document.createElement(r.kind==='pixbuf'&&iconUrl&&!isSymbolic?'img':'span');
			node.dataset.vgtkRendererSlot=String(id);
			node.dataset.vgtkCellYalign=String(r.yalign??0.5);
			node.dataset.vgtkRendererExpand=String(expand);
			node.style.boxSizing='content-box';node.style.flex=expand?'1 1 auto':'0 0 auto';node.style.minWidth='0';
			const px=Math.max(0,r.xpad??(r.kind==='text'?2:0)),py=Math.max(0,r.ypad??(r.kind==='text'?2:0));
			node.style.paddingInline=px+'px';node.style.paddingBlock=py+'px';
			const sensitive=this.cellSensitive(column,model,iter)&&r.sensitive!==false&&(r.sensitiveColumn===undefined||Boolean(model.get(iter,r.sensitiveColumn)));
			if(!sensitive)markCellInsensitive(node,r.kind==='text');
			if(r.kind==='pixbuf'){
				const slotSize=r.size!==undefined&&r.size>0?r.size:16;
				node.style.width=slotSize+'px';
				node.style.height=slotSize+'px';
				if(node instanceof HTMLImageElement){
					node.alt='';
					node.style.objectFit='contain';
					node.src=iconUrl;
					paintPixbuf(node,'cell-pixbuf');
				}else if(isSymbolic){
					node.className='g-cell-icon-symbolic';
					node.style.display='inline-block';
					node.style.backgroundColor='currentColor';
					node.style.maskImage=`url("${iconUrl.replace(/"/g,'\\"')}")`;
					node.style.maskSize='contain';
					node.style.maskRepeat='no-repeat';
					node.style.maskPosition='center';
					node.style.webkitMaskImage=`url("${iconUrl.replace(/"/g,'\\"')}")`;
					node.style.webkitMaskSize='contain';
					node.style.webkitMaskRepeat='no-repeat';
					node.style.webkitMaskPosition='center';
				}else{
					node.className='g-cell-icon-slot';
					node.style.display='inline-block';
				}
			}else if(r.kind==='spinner'){
				node.className='g-spinner';node.classList.toggle('checked',r.activeColumn===undefined||Boolean(model.get(iter,r.activeColumn)));
				node.style.width=(r.size??16)+'px';node.style.height=(r.size??16)+'px';
			}else{
				const mode=r.ellipsize==='start'?1:r.ellipsize==='middle'?2:r.ellipsize==='end'?3:0;
				node.style.whiteSpace='nowrap';node.style.textAlign=(r.xalign??0)>=0.5?'right':'left';
				if(r.weight!==undefined)node.style.fontWeight=String(r.weight);
				// the "weight" and "style" attributes bound to model columns
				if(r.weightColumn!==undefined&&model.get(iter,r.weightColumn)!=null)node.style.fontWeight=String(model.get(iter,r.weightColumn));
				if(r.styleColumn!==undefined&&model.get(iter,r.styleColumn)==='italic')node.style.fontStyle='italic';
				if(r.markupColumn!==undefined){node.dataset.pangoMarkup=String(model.get(iter,r.markupColumn)??'');node.append(pangoMarkup(node.dataset.pangoMarkup,document));node.style.whiteSpace=r.singleParagraphMode?'nowrap':'pre';if(r.singleParagraphMode)node.dataset.pangoSingleParagraph='';}
				else{node.textContent=String(r.textColumn!==undefined?model.get(iter,r.textColumn)??'':r.text??'');node.dataset.pangoPlainText='';}
				if(mode){node.dataset.ellipsizedText=String(mode);node.dataset.widthChars=String(r.widthChars??-1);node.style.overflow='hidden';node.style.textOverflow='ellipsis';}
				if(node.hasAttribute('data-pango-plain-text'))paintPangoText(node,{singleParagraph:true,ellipsize:mode,widthChars:r.widthChars,xalign:r.xalign??0,yalign:r.yalign??0.5});
				else if(node.dataset.pangoMarkup!==undefined)paintPangoText(node,{markup:true,markupText:node.dataset.pangoMarkup,singleParagraph:!!r.singleParagraphMode,ellipsize:mode,widthChars:r.widthChars,xalign:r.xalign??0,yalign:r.yalign??0.5});
			}
			// gtk_cell_area_activate_cell: an insensitive renderer is never activated.
			if(r.activatable&&sensitive){node.style.cursor='default';node.onclick=event=>{event.stopPropagation();column.emit('renderer-activated',r,model.getPath(iter));};}
			contents.append(node);
		}
	}
	// _gtk_tree_view_column_request_width asks for the maximum of the
	// header and cell-area minima. Measure the real styled DOM renderers,
	// not the widths of columns already constrained by the viewport.
	private measureColumns(): void {
		if (!this.requestedColumns.length || !this.element.isConnected || !this.element.getClientRects().length) return;
		const probe=this.table.cloneNode(true) as HTMLTableElement;
		probe.querySelector('colgroup')?.remove();
		probe.querySelectorAll('[data-vgtk-cell-pixbuf-overlay]').forEach(node=>node.remove());
		Object.assign(probe.style,{position:'absolute',visibility:'hidden',pointerEvents:'none',left:'-100000px',top:'0',width:'min-content',tableLayout:'auto'});
		// Pango and Cairo use the same computed font as the actual cell.
		// GTK's requisition is content width + renderer padding, not a
		// border-box width. Markup uses its original Pango attributes.
		this.element.append(probe);
		const widths=new Map<string,{minimum:number;natural:number}>();
		const measured=new WeakMap<HTMLElement,{minimum:number;natural:number}>();
		let usedPango=false;
		try{
		const rendererNodes=probe.querySelectorAll<HTMLElement>('[data-pango-plain-text],[data-pango-header-text],[data-pango-markup]');
		for(const label of rendererNodes){
			const markup=label.dataset.pangoMarkup!==undefined;
			const value=label.dataset.pangoMarkup??label.textContent??'';
			const singleParagraph=!markup||label.hasAttribute('data-pango-single-paragraph');
			const ellipsize=Number(label.dataset.ellipsizedText??0);
			const style=getComputedStyle(label);
			const widthChars=Number(label.dataset.widthChars??-1);
			const key=JSON.stringify([value,markup,singleParagraph,ellipsize,widthChars,style.fontFamily,style.fontSize,style.fontWeight,style.fontStyle,style.direction]);
			let request=widths.get(key);
			if(!request){
				try{
					const minimum=measurePangoText(value,{markup,singleParagraph,ellipsize,widthChars},label);
					const natural=ellipsize||widthChars>0?measurePangoText(value,{markup,singleParagraph,width:-1},label):minimum;
					if(minimum&&natural){request={minimum:minimum.logical.width,natural:Math.max(minimum.logical.width,natural.logical.width)};widths.set(key,request);}
				}catch(error){if(!markup)throw error;/* Invalid markup retains semantic fallback. */}
			}
			if(request){
				usedPango=true;measured.set(label,request);
				label.style.boxSizing='content-box';
				label.style.flex='none';label.style.width=request.minimum+'px';
				label.style.maxWidth='none';label.style.minWidth='0';
			}else if(ellipsize){
				label.style.flex='none';label.style.width='max-content';label.style.maxWidth='3ch';label.style.minWidth='0';
			}
		}
		for(const label of probe.querySelectorAll<HTMLElement>('[data-ellipsized-text]:not([data-pango-plain-text]):not([data-pango-markup])')){
			label.style.flex='none';label.style.width='max-content';label.style.maxWidth='3ch';label.style.minWidth='0';
		}
		// Fixed GtkCellLayout groups retain both maxima across rows.
		// Column minimum stays independent from natural cell allocation.
		this.packedRequests.clear();
		for(const [i,column] of this.requestedColumns.entries()){
			const groups=new Map<number,{minimum:number;natural:number}>();
			const packed=column.getPackedCells();
			for(const {id} of packed){
				const selector='[data-vgtk-renderer-slot="'+id+'"]';
				const nodes=Array.from(probe.tBodies[0]?.rows??[]).flatMap(row=>{
					const node=row.cells[i]?.querySelector<HTMLElement>(selector);return node?[node]:[];
				});
				let minimum=0,natural=0;
				for(const node of nodes){
					const css=getComputedStyle(node),padding=(parseFloat(css.paddingLeft)||0)+(parseFloat(css.paddingRight)||0);
					let request=measured.get(node);
					if(!request){
						// Compatibility path when guest Pango is absent or markup
						// cannot use it: measure minimum and natural separately.
						if(!(node instanceof HTMLImageElement)&&!node.classList.contains('g-spinner')&&!node.classList.contains('g-cell-icon-slot')){
							node.style.flex='none';node.style.width='max-content';
							const min=Math.max(0,Math.ceil(node.getBoundingClientRect().width-padding));
							node.style.maxWidth='none';
							request={minimum:min,natural:Math.max(min,Math.ceil(node.getBoundingClientRect().width-padding))};
						}else{
							const width=Math.max(0,Math.ceil(node.getBoundingClientRect().width-padding));
							request={minimum:width,natural:width};
						}
					}
					minimum=Math.max(minimum,request.minimum+padding);natural=Math.max(natural,request.natural+padding);
				}
				groups.set(id,{minimum,natural});
				for(const node of nodes){
					const css=getComputedStyle(node),pad=(parseFloat(css.paddingLeft)||0)+(parseFloat(css.paddingRight)||0);
					node.style.width=Math.max(0,minimum-pad)+'px';node.style.flex='none';node.style.maxWidth='none';
				}
			}
			if(packed.length)this.packedRequests.set(column,groups);
			// Preserve the legacy task-manager suffix ABI and its fixed
			// non-ellipsizing maximum; explicit packed renderers use both.
			if((column.getProperty<number|undefined>('suffixColumn')??-1)>=0){
				const suffixes=Array.from(probe.tBodies[0]?.rows??[]).flatMap(row=>{
					const node=row.cells[i]?.querySelector<HTMLElement>('.g-cell-suffix');return node?[node]:[];
				});
				let maximum=0;
				for(const node of suffixes){
					const request=measured.get(node);
					if(request){maximum=Math.max(maximum,request.natural);continue;}
					const css=getComputedStyle(node),padding=(parseFloat(css.paddingLeft)||0)+(parseFloat(css.paddingRight)||0);
					node.style.width='max-content';maximum=Math.max(maximum,Math.ceil(node.getBoundingClientRect().width-padding));
				}
				for(const node of suffixes){node.style.width=maximum+'px';node.style.flex='none';}
				for(const row of this.body.rows){const node=row.cells[i]?.querySelector<HTMLElement>('.g-cell-suffix');if(node)node.style.width=maximum+'px';}
			}
		}
		this.element.dataset.vgtkTextRequisition=usedPango?'pango':'browser-fallback';
		// A hidden header is excluded from GTK's request but still provides
		// a column boundary for measuring the cell-area widths.
		if(this.head.hidden) {
			const head=probe.tHead;
			if(head){
				head.hidden=false;
				for(const cell of head.rows[0]?.cells??[]){
					cell.replaceChildren();
					cell.style.padding='0';cell.style.border='0';cell.style.minWidth='0';cell.style.height='0';
				}
			}
		}
			const cells=probe.tHead?.rows[0]?.cells;
			if(!cells)return;
			const columnWidths=Array.from(cells,cell=>Math.ceil(cell.getBoundingClientRect().width));
			for(const row of probe.tBodies[0]?.rows??[]){
				for(let i=0;i<columnWidths.length&&i<row.cells.length;i++){
					const bodyW=Math.ceil(row.cells[i].getBoundingClientRect().width);
					if(bodyW>columnWidths[i])columnWidths[i]=bodyW;
				}
			}
			const expanderFloor=this.expanderRequest(probe);
			this.requests=this.requestedColumns.map((column,i)=>{
				const fixed=column.getProperty<number>('width');
				const min=column.getProperty<number>('minWidth'),max=column.getProperty<number>('maxWidth');
				const iconFloor=this.columnIconFloor(column);
				let width=fixed>0?fixed:Math.max(columnWidths[i]??0,iconFloor,expanderFloor?.index===i?expanderFloor.width:0);
				if(min>=0)width=Math.max(width,min);
				if(max>=0)width=Math.min(width,max);
				return Math.max(0,width);
			});
		}finally{probe.remove();}
		this.publishWidthRequest();
	}
	private columnIconFloor(column:GtkTreeViewColumn|undefined):number{
		if(!column)return 0;
		const iconCol=column.getProperty<number|undefined>('iconColumn');
		if(iconCol!==undefined){
			const rawSize=Number(column.getProperty('iconSize'));
			const size=Number.isFinite(rawSize)&&rawSize>0?rawSize:16;
			const xpad=Math.max(0,Number(column.getProperty('iconXpad'))||0);
			return size+xpad*2+8;
		}
		let packedIconFloor=0;
		for(const cell of column.getPackedCells()){
			if(cell.renderer.kind==='pixbuf'){
				const size=Number.isFinite(Number(cell.renderer.size))&&Number(cell.renderer.size)>0?Number(cell.renderer.size):16;
				const xpad=Math.max(0,Number(cell.renderer.xpad)||0);
				packedIconFloor+=size+xpad*2+4;
			}
		}
		return packedIconFloor;
	}
	// gtk_tree_view_validate_row pushes the expander column's padding,
	// horizontal-separator + (depth - 1) * level-indentation, plus
	// depth * gtk_tree_view_get_expander_size when expanders are drawn,
	// for every row (with or without children), and
	// _gtk_tree_view_column_request_width adds it to the cell area
	// minimum. Floor the probe's column width with that sum, so the
	// indentation always widens the column instead of eating into it.
	private expanderRequest(probe:HTMLTableElement):{index:number;width:number}|undefined{
		const model=this.model;
		if(!model||model instanceof GtkListStore)return;
		const expanderColumn=this.getProperty<GtkTreeViewColumn|undefined>('expander-column')??this.requestedColumns[0];
		const index=this.requestedColumns.indexOf(expanderColumn);
		if(index<0)return;
		const contents=Array.from(probe.tBodies[0]?.rows??[]).flatMap(row=>{
			const node=row.cells[index]?.querySelector<HTMLElement>(':scope > [data-vgtk-tree-cell-contents]');return node?[node]:[];
		});
		if(!contents.length)return;
		for(const node of contents)node.style.width='min-content';
		const area=Math.max(...contents.map(node=>node.getBoundingClientRect().width));
		const css=getComputedStyle(this.element),style=(name:string,fallback:number)=>{
			const value=parseFloat(css.getPropertyValue(name));return Number.isFinite(value)?Math.trunc(value):fallback;
		};
		const separator=style('--vgtk-treeview-horizontal-separator',2),depth=this.maxDepth+1;
		let padding=separator+(depth-1)*Math.max(0,Number(this.getProperty('level-indentation'))||0);
		if(this.getProperty('show-expanders'))padding+=depth*(style('--vgtk-treeview-expander-size',14)+Math.trunc(separator/2));
		return {index,width:Math.ceil(area+padding)};
	}
	// gtk_tree_view_get_preferred_width: both sizes are the sum of visible
	// column requests, never the widths assigned by size_allocate_columns.
	private publishWidthRequest():void{
		const width=String(this.requests.reduce((sum,value)=>sum+value,0));
		if(this.element.dataset.vgtkTreeWidthRequest!==width){
			this.element.dataset.vgtkTreeWidthRequest=width;
			this.queueResize();
		}
	}
	override getPreferredWidth():RequestedSize{
		if(this.queued&&!this.editor){this.queued=false;this.render();}
		if(!this.requests.length&&this.requestedColumns.length)this.measureColumns();
		return super.getPreferredWidth();
	}
	// gtk_tree_view_size_allocate_columns: expand columns share extra
	// allocation; the last visible column gets the remainder. Requests
	// wider than the bin window are not shrunk by table layout.
	private allocateColumns(): void {
		if(this.requests.length!==this.requestedColumns.length||!this.requests.length)return;
		const widths=[...this.requests];
		let extra=Math.max(0,this.element.clientWidth-widths.reduce((sum,width)=>sum+width,0));
		const expands=this.requestedColumns.flatMap((column,i)=>column.getProperty('expand')?[i]:[]);
		if(expands.length){
			const share=Math.floor(extra/expands.length);
			for(const [n,i] of expands.entries()){
				const add=n===expands.length-1?extra:share;
				widths[i]+=add;extra-=add;
			}
		}else widths[widths.length-1]+=extra;
		for(const [i,width] of widths.entries()){
			const col=this.colgroup.children[i] as HTMLTableColElement;
			if(col.style.width!==width+'px')col.style.width=width+'px';
		}
		const total=widths.reduce((sum,width)=>sum+width,0)+'px';
		if(this.table.style.width!==total)this.table.style.width=total;
		this.allocatePackedCells(widths);
		this.allocateRowRenderers();
		this.allocateHeaderLabels();
	}
	// gtk_tree_view_column_create_button packs GtkAlignment with
	// yalign=.5, yscale=0. gtk_alignment_size_allocate chooses the
	// child's natural height and truncates the centered GdkAllocation
	// to integer coordinates; GtkLabel then paints at its own baseline.
	// Unlike flex centering of a CSS line box, this has no half-pixel
	// origin and uses the actual Pango label height. Only headers use it.
	private allocateHeaderLabels():void{
		if(this.head.hidden)return;
		for(const label of this.head.querySelectorAll<HTMLElement>('[data-pango-header-text]')){
			const slot=label.parentElement,cell=label.closest('th');if(!slot||!cell)continue;
			const metrics=measurePangoText(label.textContent??'',{singleParagraph:true,width:-1},label);
			if(!metrics)continue;
			if(slot.style.alignContent!=='start')slot.style.alignContent='start';
			const css=getComputedStyle(label);
			const edge=(name:string)=>parseFloat(css.getPropertyValue(name))||0;
			const vertical=edge('padding-top')+edge('padding-bottom')+edge('border-top-width')+edge('border-bottom-width');
			const natural=Math.ceil(metrics.logical.height+vertical);
			const cellRect=cell.getBoundingClientRect(),cellCss=getComputedStyle(cell);
			const edgeOf=(name:string)=>parseFloat(cellCss.getPropertyValue(name))||0;
			const contentTop=cellRect.top+edgeOf('border-top-width')+edgeOf('padding-top');
			const available=Math.floor(cellRect.height-edgeOf('border-top-width')-edgeOf('border-bottom-width')-edgeOf('padding-top')-edgeOf('padding-bottom'));
			// Keep the label in flow for its natural requisition; relative
			// placement does not feed back into the header/row heights.
			const height=metrics.logical.height+'px';
			if(label.style.height!==height)label.style.height=height;
			const top=(Math.floor(contentTop+Math.max(0,available-natural)/2)-slot.getBoundingClientRect().top)+'px';
			if(label.style.top!==top)label.style.top=top;
		}
	}
	// GtkTreeView gives each renderer the row cell area minus the CSS
	// separator. Align the renderer's padded requisition in that area.
	// Relative positioning preserves the browser's intrinsic row sizing,
	// while removing its fractional flex/table centering.
	private allocateRowRenderers():void{
		const changes:{node:HTMLElement;top:string;clip?:string}[]=[];
		for(const row of this.body.rows)for(const cell of row.cells){
			const contents=cell.querySelector<HTMLElement>(':scope > [data-vgtk-tree-cell-contents]');
			if(!contents)continue;
			const r=cell.getBoundingClientRect(),style=getComputedStyle(cell);
			const leading=(parseFloat(style.paddingTop)||0)+(parseFloat(style.borderTopWidth)||0);
			const trailing=(parseFloat(style.paddingBottom)||0)+(parseFloat(style.borderBottomWidth)||0);
			const areaHeight=Math.max(0,Math.floor(r.height-leading-trailing));
			const renderers=Array.from(contents.children).filter((child):child is HTMLElement=>child instanceof HTMLElement&&!child.hasAttribute('data-vgtk-cell-pixbuf-overlay'));
			for(const child of renderers){
				const rect=child.getBoundingClientRect();
				const unshiftedTop=rect.top-(parseFloat(child.style.top)||0);
				const target=r.top+leading+treeCellYOffset(areaHeight,Math.ceil(rect.height),Number(child.dataset.vgtkCellYalign??0.5));
				let clip:string|undefined;
				if(child.hasAttribute('data-vgtk-cell-ink')){
					let left=r.left+(parseFloat(style.paddingLeft)||0)+(parseFloat(style.borderLeftWidth)||0);
					let right=r.right-(parseFloat(style.paddingRight)||0)-(parseFloat(style.borderRightWidth)||0);
					for(const other of renderers){
						if(other===child)continue;
						const bounds=other.getBoundingClientRect();
						if(bounds.right<=rect.left)left=Math.max(left,bounds.right);
						if(bounds.left>=rect.right)right=Math.min(right,bounds.left);
					}
					clip='inset('+[r.top+leading-target,rect.right-right,target+rect.height-(r.bottom-trailing),left-rect.left].map(n=>n+'px').join(' ')+')';
				}
				changes.push({node:child,top:(target-unshiftedTop)+'px',clip});
			}
		}
		for(const {node,top,clip} of changes){
			if(node.style.position!=='relative')node.style.position='relative';
			if(node.style.top!==top)node.style.top=top;
			if(clip!==undefined&&node.style.clipPath!==clip)node.style.clipPath=clip;
		}
	}
	private allocatePackedCells(widths:readonly number[]):void{
		for(const [i,column] of this.requestedColumns.entries()){
			const requests=this.packedRequests.get(column);if(!requests)continue;
			const packed=column.getPackedCells(),spacing=Math.max(0,Math.floor(Number(column.getProperty('spacing')??0)));
			for(const row of this.body.rows){
				const cell=row.cells[i];if(!cell)continue;
				const nodes=new Map<number,HTMLElement>();
				for(const node of cell.querySelectorAll<HTMLElement>('[data-vgtk-renderer-slot]'))nodes.set(Number(node.dataset.vgtkRendererSlot),node);
				if(!nodes.size)continue;
				const css=getComputedStyle(cell),padding=(parseFloat(css.paddingLeft)||0)+(parseFloat(css.paddingRight)||0)+(parseFloat(css.borderLeftWidth)||0)+(parseFloat(css.borderRightWidth)||0);
				const available=Math.max(0,Math.floor(widths[i]-padding));
				const groups:CellAreaRequest[]=packed.map(({id,expand})=>({...requests.get(id)!,expand,visible:nodes.has(id)}));
				const allocations=allocateCellArea(groups,available,spacing);
				let position=0;
				const visible=packed.filter(({id})=>nodes.has(id));
				for(const [j,{id}] of packed.entries()){
					const node=nodes.get(id);if(!node)continue;
					const style=getComputedStyle(node),pad=(parseFloat(style.paddingLeft)||0)+(parseFloat(style.paddingRight)||0);
					let size=Math.min(allocations[j],Math.max(0,available-position));
					// gtk_cell_area_box_foreach_alloc lets the last cell consume
					// remaining area. A text renderer aligns its own ink within
					// this rectangle; preserve intrinsic image dimensions.
					if(id===visible.at(-1)?.id&&node.tagName!=='IMG'&&!node.classList.contains('g-spinner'))size=Math.max(0,available-position);
					const width=Math.max(0,size-pad)+'px';
					if(node.style.width!==width)node.style.width=width;
					if(node.style.flex!=='0 0 auto')node.style.flex='0 0 auto';
					position+=size+spacing;
				}
			}
		}

	}
	startEditing(path: TreePath, column: GtkTreeViewColumn): boolean {
		const model = this.model, iter = model?.getIter(path);
		if (!model || !iter) return false;
		const editableColumn = column.getProperty<number | undefined>('editableColumn');
		if (!(editableColumn !== undefined ? model.get(iter,editableColumn) : column.getProperty('editable'))) return false;
		// gtk_cell_area_activate_cell refuses an insensitive renderer.
		if (!this.cellSensitive(column, model, iter)) return false;
		if (this.editor) this.editor.finish(false);
		const row = this.rowNodes.get(iter);
		const index = this.columns.filter(col => col.getProperty('visible')).indexOf(column);
		const cell = row?.cells[index];
		if (!cell) return false;
		const input = document.createElement('input');
		input.className = 'g-entry';
		input.value = String(model.get(iter, Number(column.getProperty('textColumn'))) ?? '');
		const finish = (commit:boolean) => {
			if (this.editor?.input !== input) return;
			this.editor = undefined;
			if (commit && model.has(iter)) column.emit('edited',model.getPath(iter),input.value);
			this.schedule();
		};
		this.editor = {iter,column,input,finish};
		// a pointer drag in the entry selects text, not the row
		if (row) row.draggable = false;
		cell.replaceChildren(input);
		input.addEventListener('keydown',event => {
			if (event.key === 'Enter' || event.key === 'Escape') {
				event.stopPropagation(); event.preventDefault(); finish(event.key === 'Enter');
			}
		});
		input.addEventListener('blur',() => finish(true));
		input.focus(); input.select();
		return true;
	}
	private updateSelection(): void {
		for (const [iter, row] of this.rowNodes) {
			row.classList.toggle('selected', this.selected.has(iter));
			row.toggleAttribute('data-vgtk-tree-cursor',iter===this.cursor);
			row.setAttribute('aria-selected', String(this.selected.has(iter)));
		}
	}
	// gtktreeview.c draw_empty renders the bin-window focus only when
	// there are no rows. Populated views render it on the keyboard cursor.
	private updateEmptyFocus():void{
		this.emptyFocus.hidden=this.rowNodes.size!==0;
		this.emptyFocus.style.top=(this.head.hidden?0:this.head.offsetHeight)+'px';
	}
	private select(iter: TreeIter, toggle: boolean): void {
		const mode = this.getProperty('selection-mode');
		if (mode === 'none' || !this.model || this.separator?.(this.model, iter) || this.selectionFunc&&!this.selectionFunc(this.model.getPath(iter),this.selected.has(iter))) return;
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
		for(const iter of this.rowNodes.keys())if(!this.separator?.(this.model,iter)&&(!this.selectionFunc||this.selectionFunc(this.model!.getPath(iter),this.selected.has(iter))))this.selected.add(iter);
		this.updateSelection();if(this.selected.size!==before)this.emit('selection-changed');
	}
	unselectPath(path:TreePath):void{
		const iter=this.model?.getIter(path);
		if(iter&&this.selected.delete(iter)){this.updateSelection();this.emit('selection-changed');}
	}
	getSelectedPaths(): TreePath[] {
		return this.model ? [...this.selected].filter(iter => this.model!.has(iter)).map(iter => this.model!.getPath(iter)) : [];
	}
	// gtk_tree_view_get_visible_range: only rows intersecting the bin
	// window (the column header is not part of its vertical page).
	getVisibleRange():{start:TreePath;end:TreePath}|undefined {
		const view=viewportRect(this.element,this.head);
		if(!view||!this.model)return;
		const visible=[...this.rowNodes].filter(([,node])=>{const rect=node.getBoundingClientRect();return rect.height>0&&rect.bottom>view.top&&rect.top<view.bottom;});
		if(visible.length)return {start:this.model.getPath(visible[0][0]),end:this.model.getPath(visible[visible.length-1][0])};
	}
	setCursor(path:TreePath,column?:GtkTreeViewColumn,startEditing=false):void {
		this.editor?.finish(false);
		if(this.queued)this.render();
		const iter=this.model?.getIter(path);
		this.cursor=iter&&this.rowNodes.has(iter)&&!this.separator?.(this.model!,iter)?iter:undefined;
		if(this.cursor){this.select(this.cursor,false);this.scrollToCell(path,undefined);}
		this.updateSelection();
		this.emit('cursor-changed');
		if(column&&this.columns.includes(column)&&column.getProperty('visible')){
			this.focusColumn=column;
			if(this.cursor&&startEditing)this.startEditing(path,column);
		}
	}
	scrollToCell(path:TreePath|undefined,column?:GtkTreeViewColumn,useAlign=false,rowAlign=0,colAlign=0):void {
		if(!this.model||(!path&&!column)||!validAlign(rowAlign,colAlign))return;
		const iter=path?this.model.getIter(path):undefined;
		if(path&&!iter)return;
		if(column&&(!this.columns.includes(column)||!column.getProperty('visible')))return;
		this.pendingScroll={iter,column,align:useAlign,row:rowAlign,col:colAlign};
		if(!this.queued)this.flushScroll();
	}
	private flushScroll():void {
		const request=this.pendingScroll,viewport=scrollViewport(this.element),view=viewportRect(this.element,this.head);
		if(!request||!viewport||!view)return;
		const row=request.iter?this.rowNodes.get(request.iter):undefined;
		if(request.iter&&!row){if(!this.model?.has(request.iter))this.pendingScroll=undefined;return;}
		const index=request.column?this.columns.filter(c=>c.getProperty('visible')).indexOf(request.column):-1;
		const cell=index>=0?(row?.cells[index]??this.head.rows[0]?.cells[index]):undefined;
		this.pendingScroll=undefined;
		if(cell){const rect=cell.getBoundingClientRect();viewport.scrollLeft+=scrollDelta(rect.left,rect.right,view.left,view.right,request.align,request.col);}
		if(row){const rect=row.getBoundingClientRect();viewport.scrollTop+=scrollDelta(rect.top,rect.bottom,view.top,view.bottom,request.align,request.row);}
	}
	getPathAtPos(x: number, y: number): TreePath | undefined {
		const rect = this.element.getBoundingClientRect();
		for (const [iter, row] of this.rowNodes) {
			const box = row.getBoundingClientRect();
			if (rect.left + x >= box.left && rect.left + x < box.right && rect.top + y >= box.top && rect.top + y < box.bottom) return this.model?.getPath(iter);
		}
		return undefined;
	}
	expandAll(): void {
		const visit = (parent?: TreeIter) => { for (const iter of this.model?.getRows(parent) ?? []) { this.expanded.add(iter); visit(iter); } };
		visit(); this.render();
	}
	collapseAll(): void { this.expanded.clear(); this.render(); }
	// gtk_tree_view_expand_to_path: the row and each of its ancestors
	expandToPath(path:TreePath):void{
		const model=this.model;if(!model)return;
		for(let depth=1;depth<=path.length;depth++){
			const iter=model.getIter(path.slice(0,depth));
			if(iter&&model.getRows(iter).length&&!this.expanded.has(iter)){this.expanded.add(iter);this.emit('row-expanded',iter,model.getPath(iter));}
		}
		this.render();
	}
	// gtk_tree_view_get_cursor: the cursor path (NULL when unset) and the
	// focus column.
	getCursor():{path:TreePath;column?:GtkTreeViewColumn}|undefined{
		if(!this.model||!this.cursor||!this.model.has(this.cursor))return;
		return {path:this.model.getPath(this.cursor),column:this.focusColumn};
	}
	// A row is in GTK's rbtree only while every ancestor is expanded.
	private rowShown(model:GtkTreeStore,path:TreePath):boolean{
		for(let depth=1;depth<path.length;depth++){
			const ancestor=model.getIter(path.slice(0,depth));
			if(!ancestor||!this.expanded.has(ancestor))return false;
		}
		return true;
	}
	private selectable(iter:TreeIter):boolean{
		const model=this.model;
		if(!model||this.getProperty('selection-mode')==='none'||this.separator?.(model,iter))return false;
		return !this.selectionFunc||this.selectionFunc(model.getPath(iter),this.selected.has(iter));
	}
	// gtk_tree_view_row_expanded: FALSE for a row hidden by a collapsed
	// ancestor, as it has no rbtree node.
	rowExpanded(path:TreePath):boolean{
		const model=this.model,iter=model?.getIter(path);
		return Boolean(model&&iter&&this.expanded.has(iter)&&model.getRows(iter).length&&this.rowShown(model,path));
	}
	// gtk_tree_view_expand_row: FALSE when the row is hidden, has no
	// children, is already expanded (without openAll) or test-expand-row
	// returns TRUE. Siblings and other collapsed rows are left alone.
	expandRow(path:TreePath,openAll=false):boolean{
		const model=this.model,iter=model?.getIter(path);
		if(!model||!iter||!this.rowShown(model,path))return false;
		const expanded=this.expandIter(model,iter,openAll);
		if(expanded)this.schedule();
		return expanded;
	}
	private expandIter(model:GtkTreeStore,iter:TreeIter,openAll:boolean):boolean{
		const children=model.getRows(iter);
		if(!children.length||this.expanded.has(iter)&&!openAll)return false;
		if(this.expanded.has(iter)){
			let any=false;
			for(const child of children)if(model.has(child)&&this.expandIter(model,child,true))any=true;
			return any;
		}
		if(this.emit('test-expand-row',iter,model.getPath(iter))===true||!model.has(iter)||!model.getRows(iter).length)return false;
		this.expanded.add(iter);
		// gtk_tree_view_build_tree(open_all) opens every descendant without
		// test-expand-row, then row-expanded is emitted for them in pre-order.
		const opened:TreeIter[]=[];
		if(openAll){
			const visit=(parent:TreeIter)=>{
				for(const child of model.getRows(parent))if(model.getRows(child).length){this.expanded.add(child);opened.push(child);visit(child);}
			};
			visit(iter);
		}
		this.emit('row-expanded',iter,model.getPath(iter));
		for(const child of opened)if(model.has(child)&&this.expanded.has(child))this.emit('row-expanded',child,model.getPath(child));
		return true;
	}
	// gtk_tree_view_real_collapse_row frees the child rbtree: descendants
	// lose expansion and selection, and a hidden cursor moves to the
	// collapsed row with CLEAR_AND_SELECT.
	collapseRow(path:TreePath):boolean{
		const model=this.model,iter=model?.getIter(path);
		if(!model||!iter||!this.rowShown(model,path)||!this.expanded.has(iter)||!model.getRows(iter).length)return false;
		if(this.emit('test-collapse-row',iter,path)===true||!model.has(iter))return false;
		const hidden=new Set<TreeIter>();
		const visit=(parent:TreeIter)=>{for(const child of model.getRows(parent)){hidden.add(child);visit(child);}};
		visit(iter);
		this.expanded.delete(iter);
		let selectionChanged=false;
		for(const child of hidden){this.expanded.delete(child);if(this.selected.delete(child))selectionChanged=true;}
		const cursorHidden=this.cursor!==undefined&&hidden.has(this.cursor);
		if(cursorHidden){
			this.cursor=iter;
			if(this.selectable(iter)&&!(this.selected.size===1&&this.selected.has(iter))){this.selected.clear();this.selected.add(iter);selectionChanged=true;}
		}
		this.updateSelection();
		if(cursorHidden)this.emit('cursor-changed');
		if(selectionChanged)this.emit('selection-changed');
		this.emit('row-collapsed',iter,model.getPath(iter));
		this.schedule();
		return true;
	}
	setEnableSearch(enable:boolean):void{this.setProperty('enable-search',Boolean(enable));}
	getEnableSearch():boolean{return Boolean(this.getProperty('enable-search'));}
	// search-column -1 disables interactive search.
	setSearchColumn(column:number):void{this.setProperty('search-column',Math.max(-1,Math.trunc(column)));}
	getSearchColumn():number{return this.getProperty<number>('search-column');}
	// gtk_tree_view_set_search_equal_func with NULL restores the default.
	setSearchEqualFunc(func?:TreeSearchEqualFunc):void{this.searchEqualFunc=func??treeSearchEqual;}
	private isSearchBinding(key:KeyboardEvent):boolean{
		return key.ctrlKey&&!key.altKey&&!key.metaKey&&(key.key==='f'||key.key==='F');
	}
	// gtk_tree_view_key_press: the tree (or a column header) has focus and
	// either Ctrl+F (start-interactive-search binding) or a key that the
	// search entry's IM context commits as text. Space is bound to
	// select-cursor-row, and Ctrl/Alt/Meta chords commit nothing.
	private searchStartKey(key:KeyboardEvent):boolean{
		if(key.defaultPrevented||key.isComposing||this.getProperty<number>('search-column')<0)return false;
		if(key.target!==this.element&&!this.head.contains(key.target as Node|null))return false;
		if(this.isSearchBinding(key))return true;
		return Boolean(this.getProperty('enable-search'))&&!key.ctrlKey&&!key.altKey&&!key.metaKey&&key.key!==' '&&Array.from(key.key).length===1;
	}
	private decideSearchKey(key:KeyboardEvent):void{
		if(key!==this.searchKey)return;
		this.searchKey=undefined;
		if(this.dead||key.defaultPrevented)return;
		const binding=this.isSearchBinding(key);
		// The typed character goes into the entry here, so the browser
		// must not also insert it once focus has moved to the entry.
		if(this.startInteractiveSearch(binding?'':key.key,binding))key.preventDefault();
	}
	// gtk_tree_view_real_start_interactive_search
	private startInteractiveSearch(text:string,keybinding:boolean):boolean{
		if(!keybinding&&!this.getProperty('enable-search'))return false;
		if(this.search?.open)return true;
		if(this.getProperty<number>('search-column')<0)return false;
		const search=this.ensureSearch();
		search.entry.setText(text);
		search.open=true;
		applyThemeScope(search.surface,themeScopeOf(this.element)??defaultThemeScope);
		search.surface.hidden=false;
		this.positionSearch(search.surface);
		// gtk_entry_grab_focus_without_selecting
		search.entry.input.focus({preventScroll:true});
		search.entry.input.setSelectionRange(text.length,text.length);
		search.changed??=search.entry.connect('changed',()=>this.searchInit());
		this.renewSearchTimeout();
		this.searchInit();
		return true;
	}
	// gtk_tree_view_ensure_interactive_directory: a GTK_WINDOW_POPUP with a
	// GtkFrame (etched in) around a vertical box (border 3) and a GtkEntry.
	// POPUP windows never use CSD, so the surface has no decoration.
	private ensureSearch():TreeSearchPopup{
		if(this.search)return this.search;
		const doc=this.element.ownerDocument;
		const surface=doc.createElement('div');
		surface.className='g-window background popup vgtk-tree-search';
		surface.setAttribute('data-vgtk','');
		surface.hidden=true;
		Object.assign(surface.style,{position:'fixed',left:'0',top:'0',zIndex:'10000',margin:'0',boxSizing:'content-box'});
		const frame=new GtkFrame({visible:true,'shadow-type':'etched-in'});
		const box=new GtkBox({orientation:'vertical',visible:true,'border-width':3});
		const entry=new GtkEntry({visible:true});
		box.add(entry);frame.add(box);
		surface.append(frame.element);
		doc.body.append(surface);
		const search:TreeSearchPopup={surface,frame,entry,open:false,index:0};
		this.search=search;
		entry.connect('activate',()=>this.searchActivate());
		this.listen('keydown',event=>this.searchKeyPress(event as KeyboardEvent),entry.input);
		// gtk_tree_view_focus_out and the search window's button-press
		// handler both hide it: focus leaving the popup closes the search.
		this.listen('focusout',event=>{
			const next=(event as FocusEvent).relatedTarget as Node|null;
			if(next&&surface.contains(next))return;
			this.hideSearch(false);
		},surface);
		// gtk_tree_view_search_scroll_event
		this.listen('wheel',event=>{
			const wheel=event as WheelEvent;
			if(!search.open||!wheel.deltaY)return;
			wheel.preventDefault();
			this.searchMove(wheel.deltaY<0);
			this.renewSearchTimeout();
		},surface);
		return search;
	}
	// gtk_tree_view_search_position_func: right-aligned just below the
	// tree's GdkWindow (the scrolled window viewport), clamped to the screen.
	private positionSearch(surface:HTMLElement):void{
		const viewport=scrollViewport(this.element);
		const rect=(viewport??this.element).getBoundingClientRect();
		const left=rect.left+(viewport?.clientLeft??0),top=rect.top+(viewport?.clientTop??0);
		const width=viewport?viewport.clientWidth:rect.width,height=viewport?viewport.clientHeight:rect.height;
		const box=surface.getBoundingClientRect(),view=this.element.ownerDocument.defaultView;
		const areaWidth=view?.innerWidth??Infinity,areaHeight=view?.innerHeight??Infinity;
		const x=left+width>areaWidth?areaWidth-box.width:left+width-box.width<0?0:left+width-box.width;
		const y=top+height+box.height>areaHeight?areaHeight-box.height:top+height<0?0:top+height;
		surface.style.left=Math.round(x)+'px';
		surface.style.top=Math.round(y)+'px';
	}
	private renewSearchTimeout():void{
		const search=this.search;
		if(!search?.open)return;
		if(search.timer!==undefined)clearTimeout(search.timer);
		search.timer=setTimeout(()=>{search.timer=undefined;this.hideSearch(true);},TREE_SEARCH_DIALOG_TIMEOUT);
	}
	// gtk_tree_view_search_window_hide disconnects "changed" before
	// clearing the entry, so the found selection survives, then gives the
	// focus back to the tree.
	private hideSearch(refocus:boolean):void{
		const search=this.search;
		if(!search?.open)return;
		search.open=false;
		if(search.changed!==undefined){search.entry.disconnect(search.changed);search.changed=undefined;}
		if(search.timer!==undefined){clearTimeout(search.timer);search.timer=undefined;}
		search.surface.hidden=true;
		search.entry.setText('');
		if(refocus&&!this.dead)this.element.focus({preventScroll:true});
	}
	// gtk_tree_view_search_key_press_event
	private searchKeyPress(key:KeyboardEvent):void{
		const consume=()=>{key.preventDefault();key.stopPropagation();};
		// GtkEntry's own handler already emitted activate.
		if(key.key==='Enter'){consume();return;}
		if(!this.search?.open)return;
		if(key.key==='Escape'||key.key==='Tab'){consume();this.hideSearch(true);return;}
		const g=key.ctrlKey&&(key.key==='g'||key.key==='G');
		const up=key.key==='ArrowUp'||g&&key.shiftKey,down=key.key==='ArrowDown'||g&&!key.shiftKey;
		if(!up&&!down)return;
		consume();
		this.searchMove(up);
		this.renewSearchTimeout();
	}
	// gtk_tree_view_search_activate: activate the cursor row only when it
	// is also selected (a search that found nothing leaves it unselected).
	private searchActivate():void{
		if(!this.search?.open)return;
		this.hideSearch(true);
		const model=this.model,cursor=this.cursor;
		if(!model||!cursor||!model.has(cursor)||!this.selected.has(cursor))return;
		const column=this.focusColumn?.getProperty('visible')?this.focusColumn:this.columns.find(col=>col.getProperty('visible'));
		if(column)this.rowActivated(model.getPath(cursor),column);
	}
	// gtk_tree_view_search_init: clear the selection, then select the first match.
	private searchInit():void{
		const search=this.search;
		if(!search?.open)return;
		this.unselectAll();
		this.renewSearchTimeout();
		const text=search.entry.getText();
		if(text&&this.searchSelect(text,1))search.index=1;
	}
	// gtk_tree_view_search_move: FALSE when there is text but no further
	// match, in which case the previous match is selected again.
	private searchMove(up:boolean):boolean{
		const search=this.search;
		if(!search)return false;
		const text=search.entry.getText();
		if(up&&search.index===1)return text.length<1;
		if(!text)return true;
		this.unselectAll();
		if(!this.model?.getRows().length)return true;
		if(this.searchSelect(text,up?search.index-1:search.index+1)){search.index+=up?-1:1;return true;}
		this.searchSelect(text,search.index);
		return false;
	}
	// gtk_tree_view_search_iter: rows in display order, descending only
	// into expanded rows; the n-th match is scrolled to the middle,
	// selected and made the cursor.
	private searchSelect(text:string,n:number):boolean{
		const model=this.model,column=this.getProperty<number>('search-column');
		if(!model||column<0)return false;
		let count=0;
		const visit=(parent?:TreeIter):TreeIter|undefined=>{
			for(const iter of model.getRows(parent)){
				if(!this.searchEqualFunc(model,column,text,iter)&&++count===n)return iter;
				if(this.expanded.has(iter)){const found=visit(iter);if(found)return found;}
			}
		};
		const iter=visit();
		if(!iter)return false;
		const path=model.getPath(iter);
		this.setCursor(path);
		this.scrollToCell(path,undefined,true,0.5,0);
		return true;
	}
	// gtk_tree_view_get_tooltip_context: x and y are relative to the tree
	// widget's box (as for getPathAtPos); a keyboard tip uses the cursor
	// row. The column header has no row.
	getTooltipContext(x:number,y:number,keyboardTip:boolean):TreeTooltipContext|undefined{
		const model=this.model;
		if(!model)return;
		let iter:TreeIter|undefined;
		if(keyboardTip)iter=this.cursor&&model.has(this.cursor)?this.cursor:undefined;
		else{const rect=this.element.getBoundingClientRect();iter=this.rowAtClient(rect.left+x,rect.top+y);}
		return iter?{model,path:model.getPath(iter),iter}:undefined;
	}
	// gtk_tree_view_set_tooltip_row: the tooltip area becomes that row, so
	// motion inside it does not query again.
	setTooltipRow(tooltip:GtkTooltip,path:TreePath):void{
		if(tooltip===this.tooltipQuery)this.tooltipRow=this.model?.getIter(path);
	}
	// Rendered rows are in display order with increasing tops.
	private rowAtClient(clientX:number,clientY:number):TreeIter|undefined{
		if(!this.head.hidden){
			const head=this.head.getBoundingClientRect();
			if(clientX>=head.left&&clientX<head.right&&clientY>=head.top&&clientY<head.bottom)return;
		}
		const rows=[...this.rowNodes];
		let low=0,high=rows.length-1;
		while(low<=high){
			const mid=(low+high)>>1,box=rows[mid][1].getBoundingClientRect();
			if(clientY<box.top)high=mid-1;
			else if(clientY>=box.bottom)low=mid+1;
			else return clientX>=box.left&&clientX<box.right&&this.model?.has(rows[mid][0])?rows[mid][0]:undefined;
		}
	}
	// gtk_tooltip_handle_event queries on motion unless the pointer stays
	// in the area set by set_tooltip_row. vgtk tooltips are the native
	// title attribute (as for tooltip-text); it goes on the hovered row so
	// moving to another row shows that row's text.
	private pointerTooltip(clientX:number,clientY:number):void{
		if(!this.getProperty('has-tooltip')){
			if(this.tooltipPointer){this.tooltipPointer=undefined;this.clearTooltip();}
			return;
		}
		this.tooltipPointer={x:clientX,y:clientY};
		const area=this.tooltipArea&&this.tooltipNode?this.rowNodes.get(this.tooltipArea):undefined;
		if(area){
			const box=area.getBoundingClientRect();
			if(clientX>=box.left&&clientX<box.right&&clientY>=box.top&&clientY<box.bottom)return;
		}
		const rect=this.element.getBoundingClientRect(),tooltip=new GtkTooltip();
		this.tooltipQuery=tooltip;this.tooltipRow=undefined;
		let shown=false;
		try{shown=this.emit('query-tooltip',clientX-rect.left,clientY-rect.top,false,tooltip)===true;}
		finally{this.tooltipQuery=undefined;}
		const row=this.tooltipRow;
		this.tooltipRow=undefined;
		const markup=tooltip.getProperty<string>('markup');
		const text=markup?pangoMarkup(markup,this.element.ownerDocument).textContent??'':String(tooltip.getProperty('text')??'');
		if(!shown||!text){this.clearTooltip();return;}
		const hovered=this.rowAtClient(clientX,clientY);
		const node=(row&&this.rowNodes.get(row))??(hovered&&this.rowNodes.get(hovered))??this.element;
		if(this.tooltipNode?.node!==node||node.title!==text){
			this.clearTooltip();
			this.tooltipNode={node,title:node.getAttribute('title')};
			node.title=text;
		}
		this.tooltipArea=row&&this.rowNodes.has(row)?row:undefined;
	}
	private clearTooltip():void{
		const prior=this.tooltipNode;
		this.tooltipNode=undefined;this.tooltipArea=undefined;
		if(!prior)return;
		if(prior.title===null)prior.node.removeAttribute('title');else prior.node.title=prior.title;
	}
	// A "sensitive" attribute on the column applies to each of its
	// renderers (gtk_tree_view_column_set_attributes on every cell).
	private cellSensitive(column:GtkTreeViewColumn,model:GtkTreeStore,iter:TreeIter):boolean{
		const sensitiveColumn=column.getProperty<number|undefined>('sensitiveColumn');
		return sensitiveColumn===undefined||sensitiveColumn<0||Boolean(model.get(iter,sensitiveColumn));
	}
	// gtk_tree_view_set_tooltip_column: -1 disables the feature.
	setTooltipColumn(column:number):void{this.setProperty('tooltip-column',Math.trunc(column));}
	getTooltipColumn():number{return this.getProperty<number|undefined>('tooltip-column')??-1;}
	// Connects gtk_tree_view_set_tooltip_query_cb and sets has-tooltip
	// when the column leaves -1; disconnects and clears it on -1.
	private applyTooltipColumn():void{
		const column=this.getTooltipColumn();
		if(column===-1){
			if(this.tooltipColumnHandler===undefined)return;
			this.disconnect(this.tooltipColumnHandler);this.tooltipColumnHandler=undefined;
			this.setProperty('has-tooltip',false);
			return;
		}
		if(this.tooltipColumnHandler!==undefined)return;
		this.tooltipColumnHandler=this.connect('query-tooltip',(_self,x:number,y:number,keyboardTip:boolean,tooltip:GtkTooltip)=>this.tooltipColumnQuery(x,y,keyboardTip,tooltip));
		this.setProperty('has-tooltip',true);
	}
	// gtk_tree_view_set_tooltip_query_cb: the column value as markup on the
	// whole row; no tooltip when it does not transform or is empty.
	private tooltipColumnQuery(x:number,y:number,keyboardTip:boolean,tooltip:GtkTooltip):boolean{
		const context=this.getTooltipContext(x,y,keyboardTip);
		if(!context)return false;
		const column=this.getTooltipColumn();
		const text=treeValueString(context.model.get(context.iter,column),context.model.columnTypes[column]);
		if(!text)return false;
		tooltip.setMarkup(text);
		this.setTooltipRow(tooltip,context.path);
		return true;
	}

	// gtk_tree_view_set_reorderable: enable_model_drag_source (button 1)
	// and enable_model_drag_dest with GTK_TREE_MODEL_ROW on this widget
	// only and GDK_ACTION_MOVE; FALSE unsets both.
	setReorderable(reorderable:boolean):void{this.setProperty('reorderable',Boolean(reorderable));}
	getReorderable():boolean{return Boolean(this.getProperty('reorderable'));}
	// gtk_tree_view_set_drag_dest_row: the highlighted row and position;
	// no path removes the highlight. BEFORE [0] on an empty model is the
	// empty_view_drop special case.
	setDragDestRow(path:TreePath|undefined,pos:TreeViewDropPosition):void{
		const model=this.model;
		this.emptyViewDrop=pos==='before'&&path!==undefined&&path.length===1&&path[0]===0&&model!==undefined&&!model.getRows().length;
		this.dragDestPos=pos;
		this.dragDestIter=path&&model?model.getIter(path):undefined;
		this.updateDropIndicator();
	}
	// gtk_tree_view_get_drag_dest_row: an invalidated row reference gives
	// no path, except [0] for the empty view drop.
	getDragDestRow():{path?:TreePath;pos:TreeViewDropPosition}{
		const model=this.model,iter=this.dragDestIter;
		const path=iter&&model?.has(iter)?model.getPath(iter):this.emptyViewDrop?[0]:undefined;
		return {path,pos:this.dragDestPos};
	}
	// gtk_tree_view_get_dest_row_at_pos: x and y are relative to the tree
	// widget's box (as for getPathAtPos). The top fourth of a row drops
	// before it, the bottom fourth after it, the middle into it.
	getDestRowAtPos(x:number,y:number):{path:TreePath;pos:TreeViewDropPosition}|undefined{
		const model=this.model;
		if(x<0||y<0||!model||!this.element.isConnected||!this.rowNodes.size)return;
		const rect=this.element.getBoundingClientRect();
		const iter=this.rowAtClient(rect.left+x,rect.top+y);
		const node=iter&&this.rowNodes.get(iter);
		if(!iter||!node)return;
		const cell=node.getBoundingClientRect(),offset=rect.top+y-cell.top,fourth=cell.height/4;
		const pos:TreeViewDropPosition=offset<fourth?'before':offset<cell.height/2?'into-or-before':offset<cell.height-fourth?'into-or-after':'after';
		return {path:model.getPath(iter),pos};
	}
	private updateDropIndicator():void{
		const indicator=this.dropIndicator,iter=this.dragDestIter;
		const node=iter&&this.model?.has(iter)?this.rowNodes.get(iter):undefined;
		if(!node){indicator.style.display='none';return;}
		const pos=this.dragDestPos;
		indicator.className='g-treeview view drop-active '+(pos==='before'?'before':pos==='after'?'after':'into');
		const rect=this.element.getBoundingClientRect(),row=node.getBoundingClientRect();
		// the frame spans the whole bin window width, past the last column
		Object.assign(indicator.style,{display:'block',top:row.top-rect.top+'px',height:row.height+'px',
			width:Math.max(this.element.clientWidth,this.table.getBoundingClientRect().width)+'px'});
	}
	private iterOfRow(node:Element):TreeIter|undefined{
		for(const [iter,row] of this.rowNodes)if(row===node)return iter;
	}
	// gtk_tree_view_maybe_begin_dragging_row and gtk_tree_view_drag_begin:
	// the browser applies the drag threshold and button 1; the pressed row
	// must exist and be row_draggable.
	private rowDragBegin(event:DragEvent):void{
		const model=this.model;
		const node=event.target instanceof Element?event.target.closest('tr'):null;
		if(!node||node.parentElement!==this.body)return;
		const iter=this.iterOfRow(node);
		if(!this.getReorderable()||!model||!iter||this.editor)return;
		if(!model.rowDraggable(model.getPath(iter))){event.preventDefault();return;}
		this.rowDrag={model,source:iter,node:node as HTMLElement};
		const transfer=event.dataTransfer;
		if(transfer){transfer.effectAllowed='move';transfer.setData(TREE_MODEL_ROW,String(iter.id));}
		// dragend goes to the source row even after a render detached it
		node.addEventListener('dragend',()=>this.rowDragEnd(node as HTMLElement),{once:true});
		this.emit('drag-begin');
	}
	// gtk_tree_view_drag_end
	private rowDragEnd(node:HTMLElement):void{
		if(this.rowDrag?.node!==node)return;
		this.rowDrag=undefined;
		this.eventLastY=undefined;
		this.removeScrollTimeout();this.removeOpenTimeout();
		this.setDragDestRow(undefined,'before');
		this.emit('drag-end');
	}
	// gtk_drag_dest_find_target: only this view's own row drag carries
	// GTK_TREE_MODEL_ROW with GTK_TARGET_SAME_WIDGET.
	private ownRowDrag():{model:GtkTreeStore;source:TreeIter;node:HTMLElement}|undefined{
		const drag=this.rowDrag;
		return drag&&this.getReorderable()&&drag.model===this.model?drag:undefined;
	}
	// set_destination_row: FALSE (no drop site) over the column headers or
	// without a target; below the last row is AFTER the last top-level row,
	// or BEFORE [0] in an empty view.
	private setDestinationRow(clientX:number,clientY:number):boolean{
		const model=this.model;
		const header=!this.head.hidden&&clientY<this.head.getBoundingClientRect().bottom;
		if(!model||header||!this.ownRowDrag()){
			this.setDragDestRow(undefined,'before');
			this.removeScrollTimeout();this.removeOpenTimeout();
			return false;
		}
		const rect=this.element.getBoundingClientRect();
		const dest=this.getDestRowAtPos(clientX-rect.left,clientY-rect.top);
		if(!dest){
			this.removeOpenTimeout();
			const n=model.getRows().length;
			this.setDragDestRow(n?[n-1]:[0],n?'after':'before');
			return true;
		}
		// leaving the row's "open" zone cancels the auto expand
		const old=this.getDragDestRow().path;
		if(old&&(old.join(':')!==dest.path.join(':')||!(dest.pos==='into-or-after'||dest.pos==='into-or-before')))this.removeOpenTimeout();
		this.setDragDestRow(dest.path,dest.pos);
		return true;
	}
	// get_logical_dest_row: the row the drop goes in front of. AFTER the
	// last sibling is drop_append_mode; INTO is path_down_mode.
	private logicalDestRow():{path:TreePath;pathDown:boolean;append:boolean}|undefined{
		const {path,pos}=this.getDragDestRow(),model=this.model;
		if(!path||!model)return;
		if(pos==='before')return {path,pathDown:false,append:false};
		if(pos==='into-or-before'||pos==='into-or-after')return {path,pathDown:true,append:false};
		const next=[...path.slice(0,-1),path[path.length-1]+1];
		if(!model.getIter(path)||!model.getIter(next))return {path,pathDown:false,append:true};
		return {path:next,pathDown:false,append:false};
	}
	// gtk_tree_view_drag_data_get: the model's drag source data, or the
	// generic GTK_TREE_MODEL_ROW data; nothing once the source row is gone.
	private rowDragData(drag:{model:GtkTreeStore;source:TreeIter}):TreeRowDragData|undefined{
		const model=drag.model;
		if(!model.has(drag.source))return;
		const path=model.getPath(drag.source);
		return model.dragDataGet(path)??{model,path};
	}
	// gtk_tree_view_drag_motion and the status-pending branch of
	// gtk_tree_view_drag_data_received: the drop is possible at the logical
	// row (into it first in path_down_mode, then before it).
	private rowDragMotion(event:DragEvent):void{
		const drag=this.ownRowDrag();
		if(!drag)return;
		if(!this.setDestinationRow(event.clientX,event.clientY))return;
		this.eventLastY=event.clientY;
		const {path,pos}=this.getDragDestRow();
		let possible=false;
		if(path||this.emptyViewDrop){
			if(this.openDestTimer===undefined&&(pos==='into-or-after'||pos==='into-or-before'))this.openDestTimer=setInterval(()=>this.openRowTimeout(),TREE_AUTO_EXPAND_TIMEOUT);
			else this.addScrollTimeout();
			const logical=this.logicalDestRow(),data=this.rowDragData(drag),model=drag.model;
			if(logical&&data){
				let dest=logical.pathDown?[...logical.path,0]:logical.path;
				possible=model.rowDropPossible(dest,data);
				if(!possible&&logical.pathDown){dest=logical.path;possible=model.rowDropPossible(dest,data);}
			}
			// no drop: remove the indicator until the next motion
			if(!possible)this.setDragDestRow(undefined,'before');
		}
		if(event.dataTransfer)event.dataTransfer.dropEffect=possible?'move':'none';
		if(possible)event.preventDefault();
	}
	// gtk_tree_view_drag_leave
	private rowDragLeave(event:DragEvent):void{
		if(!this.rowDrag)return;
		const next=event.relatedTarget as Node|null;
		if(next&&this.element.contains(next))return;
		this.setDragDestRow(undefined,'before');
		this.removeScrollTimeout();this.removeOpenTimeout();
		this.eventLastY=undefined;
	}
	// gtk_tree_view_drag_drop, then the drop branch of
	// gtk_tree_view_drag_data_received and gtk_drag_finish: the model
	// inserts the copy (row-inserted, row-changed) and, when it accepted a
	// MOVE, drag-data-delete removes the source row (row-deleted).
	private rowDragDrop(event:DragEvent):void{
		const drag=this.ownRowDrag();
		if(!drag)return;
		this.removeScrollTimeout();this.removeOpenTimeout();
		if(!this.setDestinationRow(event.clientX,event.clientY))return;
		event.preventDefault();
		const model=drag.model,logical=this.logicalDestRow();
		const dest=logical&&{iter:model.getIter(logical.path),pathDown:logical.pathDown,emptyViewDrop:this.emptyViewDrop,append:logical.append};
		this.setDragDestRow(undefined,'before');
		if(!dest)return;
		// get_dest_row
		let destPath=dest.iter&&model.has(dest.iter)?model.getPath(dest.iter):dest.emptyViewDrop?[0]:undefined;
		if(!destPath)return;
		if(dest.append)destPath=[...destPath.slice(0,-1),destPath[destPath.length-1]+1];
		const data=this.rowDragData(drag);
		if(data&&dest.pathDown){
			destPath=[...destPath,0];
			if(!model.rowDropPossible(destPath,data))destPath=destPath.slice(0,-1);
		}
		const accepted=data!==undefined&&model.dragDataReceived(destPath,data);
		// gtk_tree_view_drag_data_delete through the source row reference
		if(accepted&&model.has(drag.source))model.dragDataDelete(model.getPath(drag.source));
		// special special case drag to "0", scroll to first item
		if(destPath.length===1&&destPath[0]===0&&this.model?.getRows().length&&!this.pendingScroll)this.scrollToCell(destPath,undefined,false,0,0);
	}
	// open_row_timeout: repeats until the highlight is INTO a row, then
	// expands it once.
	private openRowTimeout():void{
		const {path,pos}=this.getDragDestRow();
		if(!path||!(pos==='into-or-after'||pos==='into-or-before'))return;
		this.removeOpenTimeout();
		this.expandRow(path,false);
	}
	private removeOpenTimeout():void{
		if(this.openDestTimer!==undefined){clearInterval(this.openDestTimer);this.openDestTimer=undefined;}
	}
	private addScrollTimeout():void{
		this.scrollTimer??=setInterval(()=>this.verticalAutoscroll(),TREE_SCROLL_TIMEOUT);
	}
	private removeScrollTimeout():void{
		if(this.scrollTimer!==undefined){clearInterval(this.scrollTimer);this.scrollTimer=undefined;}
	}
	// gtk_tree_view_vertical_autoscroll: within 2 * SCROLL_EDGE_SIZE of the
	// visible bin edge, scroll by the distance into that band.
	private verticalAutoscroll():void{
		const viewport=scrollViewport(this.element),view=viewportRect(this.element,this.head),y=this.eventLastY;
		if(!viewport||!view||y===undefined)return;
		let offset=y-(view.top+2*TREE_SCROLL_EDGE_SIZE);
		if(offset>0){
			offset=y-(view.bottom-2*TREE_SCROLL_EDGE_SIZE);
			if(offset<0)return;
		}
		viewport.scrollTop=Math.max(viewport.scrollTop+offset,0);
	}
	override dispose(): void {
		this.dead = true;
		this.removeScrollTimeout();this.removeOpenTimeout();
		this.rowDrag=undefined;
		this.searchKeyTarget.removeEventListener('keydown',this.searchKeyDecide);
		this.hideSearch(false);
		// GtkWidget.destroy does not recurse into children; the entry owns
		// observers and a document listener.
		this.search?.entry.destroy();
		this.search?.frame.destroy();
		this.search?.surface.remove();
		this.clearTooltip();
		for(const label of this.table.querySelectorAll<HTMLElement>('[data-vgtk-pango-text]'))clearPangoText(label);
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.themeChanged);
		this.allocationObserver.disconnect();
		this.scrollObserver.disconnect();
		this.editor?.finish(false);
		for (const id of this.modelSignals) this.model?.disconnect(id);
		for (const [column, id] of this.columnSignals) column.disconnect(id);
		super.dispose();
	}
}
