// GTK gtk/gtktreeview.c and gtk/gtktreeviewcolumn.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// DOM rows and headers replace GDK drawing; model identity persists across reordering.
import { GObject } from '../object';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkCellRendererToggle } from './cellRendererToggle';
import { pangoMarkup } from './label';
import {scrollViewport,viewportRect,scrollDelta,validAlign} from './viewScroll';
import { GtkTreeStore, type TreeIter, type TreePath } from './treeStore';

export class GtkTreeViewColumn extends GObject {
	constructor(properties: Record<string, unknown> = {}) {
		super({ title: '', textColumn: 0, visible: true, sortable: false, reorderable: false, expand: false, xalign: 0, ...properties });
	}
}
export class GtkTreeView extends GtkWidget {
	private readonly table: HTMLTableElement;
	private readonly head: HTMLTableSectionElement;
	private readonly body: HTMLTableSectionElement;
	private readonly columns: GtkTreeViewColumn[] = [];
	private readonly columnSignals = new Map<GtkTreeViewColumn, number>();
	private model?: GtkTreeStore;
	private modelSignals: number[] = [];
	private readonly selected = new Set<TreeIter>();
	private readonly expanded = new Set<TreeIter>();
	private readonly rowNodes = new Map<TreeIter, HTMLTableRowElement>();
	private separator?: (model: GtkTreeStore, iter: TreeIter) => boolean;
	private queued = false;
	private dead = false;
	private dragged?: GtkTreeViewColumn;
	private cursor?:TreeIter;
	private focusColumn?:GtkTreeViewColumn;
	private pendingScroll?:{iter?:TreeIter;column?:GtkTreeViewColumn;align:boolean;row:number;col:number};
	private readonly scrollObserver:ResizeObserver;
	private editor?: {iter:TreeIter;column:GtkTreeViewColumn;input:HTMLInputElement;finish:(commit:boolean)=>void};

	constructor(properties: WidgetProperties = {}) {
		super({ 'selection-mode': 'single', 'headers-visible': true, ...properties }, 'treeview');
		this.table = document.createElement('table');
		this.table.style.width = '100%';
		this.table.style.borderCollapse = 'collapse';
		this.head = this.table.createTHead();
		this.body = this.table.createTBody();
		this.element.append(this.table);
		this.element.tabIndex = 0;
		this.element.setAttribute('role', 'treegrid');
		this.element.classList.add('view');
		this.head.classList.add('g-header');
		this.head.style.position='sticky';
		this.head.style.top='0';
		this.scrollObserver=new ResizeObserver(()=>this.flushScroll());
		this.scrollObserver.observe(this.element);
		this.setModel(this.getProperty<GtkTreeStore | undefined>('model'));
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			if (this.editor) return;
			const rows = [...this.rowNodes.keys()].filter(iter => !this.separator?.(this.model!, iter));
			const current = rows.findIndex(iter => iter===this.cursor);
			if (key.key === 'ArrowDown' || key.key === 'ArrowUp') {
				const next = rows[Math.max(0, Math.min(rows.length - 1, current + (key.key === 'ArrowDown' ? 1 : -1)))];
				if (next && this.model) this.setCursor(this.model.getPath(next),this.focusColumn);
				key.preventDefault();
			} else if (key.key === 'F2' && current >= 0 && this.model) {
				const column = this.columns.find(col => col.getProperty('editable') || col.getProperty('editableColumn') !== undefined);
				if (column) this.startEditing(this.model.getPath(rows[current]), column);
			} else if (key.key === 'Enter' && current >= 0 && this.model) {
				this.emit('row-activated', this.model.getPath(rows[current]), this.columns[0]);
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
		else if (name === 'headers-visible' || name === 'selection-mode') this.schedule();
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
	setRowSeparatorFunc(callback: (model: GtkTreeStore, iter: TreeIter) => boolean): void { this.separator = callback; this.schedule(); }
	private schedule(): void {
		if (this.queued || this.dead) return;
		this.queued = true;
		queueMicrotask(() => { this.queued = false; if (!this.dead) this.render(); });
	}
	private render(): void {
		if (this.editor) {
			if (this.model?.has(this.editor.iter)) return;
			this.editor.finish(false);
		}
		const model = this.model;
		const columns = this.columns.filter(column => column.getProperty('visible'));
		this.table.style.tableLayout=columns.some(column=>column.getProperty('ellipsize')==='end'||column.getProperty('single-line-mode'))?'fixed':'auto';
		this.head.hidden = !this.getProperty('headers-visible');
		this.head.replaceChildren();
		const header = this.head.insertRow();
		for (const column of columns) {
			const cell = document.createElement('th');
			const order = column.getProperty<string | undefined>('sortOrder');
			cell.className = 'g-button';
			const title=document.createElement('span');title.className='g-label';title.textContent=String(column.getProperty('title')??'');
			cell.append(title);
			cell.style.whiteSpace='nowrap';
			if(order==='ascending'||order==='descending'){
				const arrow=document.createElement('span');arrow.className='g-image vgtk-sort-arrow';
				arrow.dataset.iconName=order==='ascending'?'pan-up-symbolic':'pan-down-symbolic';
				arrow.style.display='inline-block';arrow.style.width='16px';arrow.style.height='16px';arrow.style.verticalAlign='middle';
				cell.append(arrow);cell.setAttribute('aria-sort',order);
			}
			cell.style.textAlign = Number(column.getProperty('xalign')) >= 0.5 ? 'right' : 'left';
			const width = column.getProperty<number>('width');
			if(width>0)cell.style.width=width+'px';
			else if(!column.getProperty('expand')&&this.table.style.tableLayout==='fixed')cell.style.width='max-content';
			const min=column.getProperty<number>('minWidth'),max=column.getProperty<number>('maxWidth');
			if(min>=0)cell.style.minWidth=min+'px';
			if(max>=0)cell.style.maxWidth=max+'px';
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
		if (!model) return;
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
					cell.style.textAlign = Number(column.getProperty('xalign')) >= 0.5 ? 'right' : 'left';
					const background = column.getProperty<number | undefined>('backgroundColumn');
					const foreground = column.getProperty<number | undefined>('foregroundColumn');
					if (background !== undefined) cell.style.backgroundColor = String(model.get(iter, background) ?? '');
					if (foreground !== undefined) cell.style.color = String(model.get(iter, foreground) ?? '');
					if (index === 0 && depth) cell.style.paddingInlineStart = depth * 16 + 'px';
					if (index === 0 && model.getRows(iter).length) {
						const expander = document.createElement('button');
						expander.type = 'button';
						expander.textContent = this.expanded.has(iter) ? '-' : '+';
						expander.onclick = event => {
							event.stopPropagation();
							if (this.expanded.delete(iter)) this.emit('row-collapsed', iter, model.getPath(iter));
							else { this.expanded.add(iter); this.emit('row-expanded', iter, model.getPath(iter)); }
							this.render();
						};
						cell.append(expander);
					}
					const contents = document.createElement('div');
					contents.style.display = 'flex';
					contents.style.alignItems = 'center';
					contents.style.justifyContent = Number(column.getProperty('xalign')) >= 0.5 ? 'flex-end' : 'flex-start';
					contents.style.gap = Math.max(0, Number(column.getProperty('spacing') ?? 0)) + 'px';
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
						image.style.flexShrink = '0';
						contents.append(image);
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
					const ellipsize=column.getProperty('ellipsize');
					const single=Boolean(column.getProperty('single-line-mode'))||ellipsize==='end';
					label.style.whiteSpace=single?'nowrap':'pre-wrap';
					if(ellipsize==='end'){label.style.overflow='hidden';label.style.textOverflow='ellipsis';label.style.minWidth='0';contents.style.minWidth='0';cell.style.overflow='hidden';}
					const markup = column.getProperty<number | undefined>('markupColumn');
					if (markup !== undefined && markup >= 0) label.append(pangoMarkup(String(model.get(iter, markup) ?? ''), document));
					else if(Number(column.getProperty('textColumn'))>=0) label.textContent = String(model.get(iter, Number(column.getProperty('textColumn'))) ?? '');
					contents.append(label);
					const suffixColumn=column.getProperty<number|undefined>('suffixColumn');
					if(suffixColumn!==undefined&&suffixColumn>=0){
						// gtk_tree_view_column_pack_end: the non-expanding trailing
						// renderer retains its own requisition before the main text.
						label.style.flex='1 1 auto';
						label.style.minWidth='0';
						const suffix=document.createElement('span');
						suffix.className='g-cell-suffix';
						suffix.style.flex='0 0 auto';
						suffix.style.whiteSpace='pre';
						suffix.textContent=String(model.get(iter,suffixColumn)??'');
						contents.append(suffix);
					}
					cell.append(contents);
					cell.ondblclick = event => { if (this.startEditing(model.getPath(iter), column)) event.stopPropagation(); };
				}
				row.onclick = event => {
					this.cursor=iter;this.select(iter, event.ctrlKey || event.metaKey);
					this.emit('cursor-changed');
					if (this.getProperty('activate-on-single-click') && event.detail <= 1)
						this.emit('row-activated', model.getPath(iter), columns[0]);
				};
				row.oncontextmenu = () => { if (!this.selected.has(iter)) this.select(iter, false); };
				row.ondblclick = () => { if (!this.getProperty('activate-on-single-click')) this.emit('row-activated', model.getPath(iter), columns[0]); };
				if (this.expanded.has(iter)) visit(iter, depth + 1);
			}
		};
		visit(undefined, 0);
		this.updateSelection();
		if(this.cursor&&!this.rowNodes.has(this.cursor)){this.cursor=undefined;this.emit('cursor-changed');}
		this.flushScroll();
		if (changed) this.emit('selection-changed');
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
			row.setAttribute('aria-selected', String(this.selected.has(iter)));
		}
	}
	private select(iter: TreeIter, toggle: boolean): void {
		const mode = this.getProperty('selection-mode');
		if (mode === 'none' || !this.model || this.separator?.(this.model, iter)) return;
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
		for(const iter of this.rowNodes.keys())if(!this.separator?.(this.model,iter))this.selected.add(iter);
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
	override dispose(): void {
		this.dead = true;
		this.scrollObserver.disconnect();
		this.editor?.finish(false);
		for (const id of this.modelSignals) this.model?.disconnect(id);
		for (const [column, id] of this.columnSignals) column.disconnect(id);
		super.dispose();
	}
}
