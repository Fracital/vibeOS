// GTK gtk/gtktreestore.c and gtk/gtkliststore.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Stable iter identities replace GTK's stamped pointers.
import { GObject } from '../object';

export type TreePath = number[];
export interface TreeIter { readonly id: number }
interface Row { iter: TreeIter; parent?: Row; children: Row[]; values: unknown[] }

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
}
export class GtkListStore extends GtkTreeStore {
	override insert(position: number, values: unknown[] = [], parent?: TreeIter): TreeIter {
		if (parent) throw Error('GtkListStore does not support children');
		return super.insert(position, values);
	}
}
