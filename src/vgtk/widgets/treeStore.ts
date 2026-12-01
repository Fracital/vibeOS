// GTK gtk/gtktreestore.c and gtk/gtkliststore.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Stable iter identities replace GTK's stamped pointers.
import { GObject } from '../object';

export type TreePath = number[];
export interface TreeIter { readonly id: number }
// gtk_tree_set_row_drag_data: the GTK_TREE_MODEL_ROW target, a model and
// the source row path in it.
export interface TreeRowDragData { model: GtkTreeStore; path: TreePath }
interface Row { iter: TreeIter; parent?: Row; children: Row[]; values: unknown[] }
// gtk_tree_path_is_ancestor: descendant is strictly below path.
export function treePathIsAncestor(path: readonly number[], descendant: readonly number[]): boolean {
	return descendant.length > path.length && path.every((index, depth) => descendant[depth] === index);
}

export class GtkTreeStore extends GObject {
	private readonly roots: Row[] = [];
	private readonly rows = new Map<TreeIter, Row>();
	private nextIterId = 1;
	constructor(readonly columnTypes: readonly string[] = []) { super(); }
	private row(iter: TreeIter): Row {
		const row = this.rows.get(iter);
		if (!row) throw Error('Invalid tree iterator');
		return row;
	}
	getRows(parent?: TreeIter): TreeIter[] {
		return (parent ? this.row(parent).children : this.roots).map(row => row.iter);
	}
	getPath(iter: TreeIter): TreePath {
		const path: number[] = [];
		for (let row: Row | undefined = this.row(iter); row; row = row.parent) {
			path.unshift((row.parent?.children ?? this.roots).indexOf(row));
		}
		return path;
	}
	getIter(path: readonly number[]): TreeIter | undefined {
		let rows = this.roots;
		let row: Row | undefined;
		for (const index of path) {
			row = rows[index];
			if (!row) return undefined;
			rows = row.children;
		}
		return row?.iter;
	}
	append(values: unknown[] = [], parent?: TreeIter): TreeIter { return this.insert(-1, values, parent); }
	insert(position: number, values: unknown[] = [], parent?: TreeIter): TreeIter {
		const parentRow = parent ? this.row(parent) : undefined;
		const siblings = parentRow?.children ?? this.roots;
		const iter = Object.freeze({ id: this.nextIterId++ });
		const row: Row = { iter, parent: parentRow, children: [], values: [...values] };
		siblings.splice(position < 0 ? siblings.length : Math.min(position, siblings.length), 0, row);
		this.rows.set(iter, row);
		this.emit('row-inserted', this.getPath(iter), iter);
		// gtk_tree_store_insert: a parent gaining its first child.
		if (parentRow && parentRow.children.length === 1 && this.rows.has(parentRow.iter)) this.emit('row-has-child-toggled', this.getPath(parentRow.iter), parentRow.iter);
		return iter;
	}
	remove(iter: TreeIter): boolean {
		const row = this.row(iter);
		const path = this.getPath(iter);
		const siblings = row.parent?.children ?? this.roots;
		const position = siblings.indexOf(row);
		const discard = (node: Row) => {
			for (const child of node.children) discard(child);
			this.rows.delete(node.iter);
		};
		siblings.splice(position, 1);
		discard(row);
		this.emit('row-deleted', path);
		// gtk_tree_store_remove: a parent losing its last child.
		const parent = row.parent;
		if (parent && !parent.children.length && this.rows.has(parent.iter)) this.emit('row-has-child-toggled', this.getPath(parent.iter), parent.iter);
		return position < siblings.length;
	}
	// gtk_tree_store_reorder: new_order[new_position] is the old position.
	reorder(order:readonly number[],parent?:TreeIter):void{
		const rows=parent?this.row(parent).children:this.roots;
		if(order.length!==rows.length||new Set(order).size!==rows.length||order.some(i=>!Number.isInteger(i)||i<0||i>=rows.length))throw RangeError('Invalid row permutation');
		const next=order.map(i=>rows[i]);rows.splice(0,rows.length,...next);
		this.emit('rows-reordered',parent?this.getPath(parent):[],parent??null,[...order]);
	}
	moveBefore(iter:TreeIter,position?:TreeIter):void{this.move(iter,position,false);}
	moveAfter(iter:TreeIter,position?:TreeIter):void{this.move(iter,position,true);}
	private move(iter:TreeIter,position:TreeIter|undefined,after:boolean):void{
		const row=this.row(iter),other=position?this.row(position):undefined;
		if(row===other)return;
		if(other&&row.parent!==other.parent)throw Error('Rows must have the same parent');
		const siblings=row.parent?.children??this.roots;
		const old=siblings.indexOf(row),order=siblings.map((_,i)=>i);
		order.splice(old,1);
		const index=other?order.indexOf(siblings.indexOf(other))+(after?1:0):after?0:order.length;
		order.splice(index,0,old);
		this.reorder(order,row.parent?.iter);
	}
	clear(): void {
		while (this.roots.length) this.remove(this.roots[this.roots.length - 1].iter);
	}
	set(iter: TreeIter, column: number, value: unknown): void {
		const row = this.row(iter);
		if (!Number.isInteger(column) || column < 0 || (this.columnTypes.length && column >= this.columnTypes.length)) throw RangeError('Invalid tree column');
		if (Object.is(row.values[column], value)) return;
		row.values[column] = value;
		this.emit('row-changed', this.getPath(iter), iter);
	}
	get<T = unknown>(iter: TreeIter, column: number): T { return this.row(iter).values[column] as T; }
	has(iter: TreeIter): boolean { return this.rows.has(iter); }

	// GtkTreeDragSource, as gtktreestore.c implements it. A model with its
	// own drag semantics (XfceItemListModel) overrides these.
	rowDraggable(_path: TreePath): boolean { return true; }
	dragDataGet(path: TreePath): TreeRowDragData | undefined {
		return this.getIter(path) ? { model: this, path: [...path] } : undefined;
	}
	dragDataDelete(path: TreePath): boolean {
		const iter = this.getIter(path);
		if (!iter) return false;
		this.remove(iter);
		return true;
	}
	// GtkTreeDragDest: gtk_tree_store_row_drop_possible. The store has no
	// sort column, so GTK_TREE_STORE_IS_SORTED never refuses.
	rowDropPossible(dest: TreePath, data: TreeRowDragData): boolean {
		if (data.model !== this) return false;
		if (treePathIsAncestor(data.path, dest)) return false;
		return dest.length <= 1 || this.getIter(dest.slice(0, -1)) !== undefined;
	}
	// gtk_tree_store_drag_data_received: dest is the path to insert before.
	// The copy is a new row (row-inserted, then row-changed as the data is
	// copied, children appended the same way); the source row stays until
	// the view's drag-data-delete removes it.
	dragDataReceived(dest: TreePath, data: TreeRowDragData): boolean {
		if (data.model !== this || !dest.length) return false;
		const source = this.getIter(data.path);
		if (!source) return false;
		const target = this.insertBeforePath(dest);
		if (!target) return false;
		this.copyNode(source, target);
		return true;
	}
	// The "path to insert after" logic both stores share: dest at index 0
	// prepends into dest's parent, otherwise the row goes after dest - 1.
	protected insertBeforePath(dest: TreePath): TreeIter | undefined {
		const index = dest[dest.length - 1];
		if (index === 0) {
			const parent = dest.length > 1 ? this.getIter(dest.slice(0, -1)) : undefined;
			if (dest.length > 1 && !parent) return undefined;
			return this.insert(0, [], parent);
		}
		const prev = this.getIter([...dest.slice(0, -1), index - 1]);
		if (!prev) return undefined;
		const row = this.row(prev);
		return this.insert((row.parent?.children ?? this.roots).indexOf(row) + 1, [], row.parent?.iter);
	}
	// copy_node_data plus recursive_node_copy
	private copyNode(source: TreeIter, target: TreeIter): void {
		this.copyValues(source, target);
		for (const child of this.getRows(source)) {
			if (!this.has(child)) continue;
			this.copyNode(child, this.append([], target));
		}
	}
	protected copyValues(source: TreeIter, target: TreeIter): void {
		this.row(target).values = [...this.row(source).values];
		this.emit('row-changed', this.getPath(target), target);
	}
}
export class GtkListStore extends GtkTreeStore {
	override insert(position: number, values: unknown[] = [], parent?: TreeIter): TreeIter {
		if (parent) throw Error('GtkListStore does not support children');
		return super.insert(position, values);
	}
	// gtk_list_store_row_drop_possible: a top-level position up to one past
	// the last row.
	override rowDropPossible(dest: TreePath, data: TreeRowDragData): boolean {
		if (data.model !== this || dest.length !== 1) return false;
		return dest[0] <= this.getRows().length;
	}
	// gtk_list_store_drag_data_received: copies the row's values only. A
	// last index of 0 prepends at any depth; any other deeper path fails
	// because gtk_list_store_get_iter takes depth 1 only.
	override dragDataReceived(dest: TreePath, data: TreeRowDragData): boolean {
		if (data.model !== this || !dest.length) return false;
		const source = this.getIter(data.path);
		if (!source) return false;
		const index = dest[dest.length - 1];
		if (index !== 0 && dest.length !== 1) return false;
		const target = index === 0 ? this.insert(0, []) : this.insertBeforePath(dest);
		if (!target) return false;
		this.copyValues(source, target);
		return true;
	}
}
