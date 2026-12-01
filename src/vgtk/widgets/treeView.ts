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
import { GtkListStore, GtkTreeStore, type TreeIter, type TreePath } from './treeStore';

// GtkCellLayout pack_start/pack_end: fixed=TRUE, align=FALSE.
export interface TreeCellRenderer {
	kind:'text'|'pixbuf'|'spinner';
	textColumn?:number; text?:string; markupColumn?:number;
	iconColumn?:number; iconUrl?:string; size?:number;
	visibleColumn?:number; activeColumn?:number; visible?:boolean;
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

	constructor(properties: WidgetProperties = {}) {
		super({ 'selection-mode': 'single', 'headers-visible': true,'show-expanders':true,'level-indentation':0,'alternative-sort-arrows':false, ...properties }, 'treeview');
		this.table = document.createElement('table');
		this.table.style.width = '100%';
		this.element.style.minWidth = '0';
		this.element.style.position='relative';
		this.colgroup = document.createElement('colgroup');
		this.table.append(this.colgroup);
		this.allocationObserver = new ResizeObserver(() => {
			if (!this.requests.length && this.requestedColumns.length) this.measureColumns();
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
		});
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
		if (this.getProperty('model') !== model) super.setProperty('model', model);
		this.render();
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'model') this.setModel(value as GtkTreeStore);
		else if (['headers-visible','selection-mode','show-expanders','level-indentation','expander-column','alternative-sort-arrows'].includes(name)) this.schedule();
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
		if (!model) { this.updateEmptyFocus();this.measureColumns();this.allocateColumns();return; }
		let changed = false;
		for (const iter of this.selected) if (!model.has(iter)) { this.selected.delete(iter); changed = true; }
		for (const iter of this.expanded) if (!model.has(iter)) this.expanded.delete(iter);
		const visit = (parent: TreeIter | undefined, depth: number) => {
			for (const iter of model.getRows(parent)) {
				const row = this.body.insertRow();
				this.rowNodes.set(iter, row);
				const separator = this.separator?.(model, iter);
				if (separator) {
					const cell = row.insertCell(); cell.colSpan = Math.max(1, columns.length);
					cell.append(document.createElement('hr')); continue;
				}
				row.className = 'g-row';
				for (const [index, column] of columns.entries()) {
					const cell = row.insertCell();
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
							expander.onclick=event=>{event.stopPropagation();if(this.expanded.delete(iter))this.emit('row-collapsed',iter,model.getPath(iter));else{this.expanded.add(iter);this.emit('row-expanded',iter,model.getPath(iter));}this.render();};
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
					if (icon !== undefined && model.get(iter, icon)) {
						const image = document.createElement('img');
						image.src = String(model.get(iter, icon));
						image.alt = '';
						const size = Number(column.getProperty('iconSize'));
						if (Number.isFinite(size) && size > 0) {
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
						paintPixbuf(image,'cell-pixbuf');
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
						toggle.disabled=!sensitive||renderer?.getProperty('activatable')===false||renderer?.getProperty('sensitive')===false;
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
		this.flushScroll();
		if (changed) this.emit('selection-changed');
	}
	private renderPackedCells(contents:HTMLElement,column:GtkTreeViewColumn,model:GtkTreeStore,iter:TreeIter):void{
		for(const {renderer:r,id,expand} of column.getPackedCells()){
			if(r.visible===false||r.visibleColumn!==undefined&&!model.get(iter,r.visibleColumn))continue;
			const node=document.createElement(r.kind==='pixbuf'?'img':'span');
			node.dataset.vgtkRendererSlot=String(id);
			node.dataset.vgtkCellYalign=String(r.yalign??0.5);
			node.dataset.vgtkRendererExpand=String(expand);
			node.style.boxSizing='content-box';node.style.flex=expand?'1 1 auto':'0 0 auto';node.style.minWidth='0';
			const px=Math.max(0,r.xpad??(r.kind==='text'?2:0)),py=Math.max(0,r.ypad??(r.kind==='text'?2:0));
			node.style.paddingInline=px+'px';node.style.paddingBlock=py+'px';
			if(node instanceof HTMLImageElement){
				node.src=String(r.iconColumn!==undefined?model.get(iter,r.iconColumn)??'':r.iconUrl??'');node.alt='';
				if(r.size!==undefined&&r.size>0){node.style.width=r.size+'px';node.style.height=r.size+'px';}
				node.style.objectFit='contain';
				paintPixbuf(node,'cell-pixbuf');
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
			if(r.activatable){node.style.cursor='pointer';node.onclick=event=>{event.stopPropagation();column.emit('renderer-activated',r,model.getPath(iter));};}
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
						if(!(node instanceof HTMLImageElement)&&!node.classList.contains('g-spinner')){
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
			this.requests=this.requestedColumns.map((column,i)=>{
				const fixed=column.getProperty<number>('width');
				const min=column.getProperty<number>('minWidth'),max=column.getProperty<number>('maxWidth');
				let width=fixed>0?fixed:Math.ceil(cells[i].getBoundingClientRect().width);
				if(min>=0)width=Math.max(width,min);
				if(max>=0)width=Math.min(width,max);
				return Math.max(0,width);
			});
		}finally{probe.remove();}
		this.publishWidthRequest();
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
	// gtk_tree_view_collapse_row
	collapseRow(path:TreePath):boolean{
		const iter=this.model?.getIter(path);
		if(!iter||!this.expanded.delete(iter))return false;
		this.emit('row-collapsed',iter,this.model!.getPath(iter));this.render();
		return true;
	}
	// gtk_tree_view_row_expanded
	rowExpanded(path:TreePath):boolean{const iter=this.model?.getIter(path);return iter!==undefined&&this.expanded.has(iter);}
	override dispose(): void {
		this.dead = true;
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
