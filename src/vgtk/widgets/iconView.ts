// GTK gtk/gtkiconview.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// CSS grid replaces cell area layout; selection uses stable model iterators.
import { pangoMarkup } from './label';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkTreeStore, type TreeIter, type TreePath } from './treeStore';

export class GtkIconView extends GtkWidget {
	private model?: GtkTreeStore;
	private signals: number[] = [];
	private readonly selected = new Set<TreeIter>();
	private readonly nodes = new Map<TreeIter, HTMLElement>();
	private queued = false;
	private dead = false;
	constructor(properties: WidgetProperties = {}) {
		super({ 'selection-mode': 'single', 'item-width': 96, 'item-orientation': 'vertical', columns: -1,
			'pixbuf-size': -1, 'item-padding': 6, margin: 6, 'tooltip-column': -1, 'single-click-activate': false, 'text-column': 0, 'markup-column': -1, 'pixbuf-column': -1, spacing: 0, 'row-spacing': 6, 'column-spacing': 6, ...properties }, 'iconview');
		this.element.style.display = 'grid';
		this.element.style.alignContent = 'start';
		this.element.tabIndex = 0;
		this.setModel(this.getProperty<GtkTreeStore>('model'));
	}
	setModel(model?: GtkTreeStore): void {
		if (model === this.model && this.signals.length) return;
		for (const id of this.signals) this.model?.disconnect(id);
		this.signals = [];
		this.model = model;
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
			const tooltip=this.getProperty<number>('tooltip-column');
			if(tooltip>=0)item.title=String(model.get(iter,tooltip)??'');
			item.onclick = event => {this.select(iter, event.ctrlKey || event.metaKey);if(this.getProperty('single-click-activate')&&event.detail<=1)this.emit('item-activated',model.getPath(iter));};
			item.ondblclick = () => {if(!this.getProperty('single-click-activate'))this.emit('item-activated', model.getPath(iter));};
			item.onkeydown = event => { if (event.key === 'Enter') this.emit('item-activated', model.getPath(iter)); };
			this.nodes.set(iter, item);
			this.element.append(item);
		}
		this.updateSelection();
		if (changed) this.emit('selection-changed');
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
		for (const id of this.signals) this.model?.disconnect(id);
		super.dispose();
	}
}
