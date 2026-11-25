// Thunar 4.21.7 c5787ce8, thunar-tree-view-model.c / thunar-standard-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Flat view model adapter: preserve GtkTreeIter identity across file list
// changes, and restore selection from the authoritative worker URI snapshot.
import { GtkListStore, type TreePath, type TreeIter } from '../../vgtk/widgets/treeStore';

interface Selection {
	getSelectedPaths(): TreePath[];
	selectPath(path: TreePath): void;
	unselectPath(path: TreePath): void;
}

export function syncFileRows<Row extends {uri:string}>(
	store: GtkListStore, view: Selection, rows: readonly Row[],
	selected: readonly string[], uriColumn: number, values: (row: Row)=>unknown[]
): void {
	const desired = new Set(rows.map(row=>row.uri));
	if (desired.size !== rows.length) throw Error('Duplicate Thunar file URI');
	const iters = new Map<string, TreeIter>();
	for (const iter of store.getRows()) {
		const uri = store.get<string>(iter, uriColumn);
		if (!desired.has(uri)) store.remove(iter);
		else iters.set(uri, iter);
	}
	for (const row of rows) {
		const cells = values(row);
		const iter = iters.get(row.uri);
		if (iter) {
			for (const [column,value] of cells.entries()) store.set(iter,column,value);
		} else iters.set(row.uri,store.append(cells));
	}
	const positions = new Map(store.getRows().map((iter,index)=>[iter,index]));
	const order = rows.map(row=>positions.get(iters.get(row.uri)!)!);
	if (order.some((old,index)=>old!==index)) store.reorder(order);
	const selection = new Set(selected);
	const current = new Set<string>();
	for (const path of view.getSelectedPaths()) {
		const iter = store.getIter(path);
		if (!iter) continue;
		const uri = store.get<string>(iter,uriColumn);
		if (!selection.has(uri)) view.unselectPath(path);
		else current.add(uri);
	}
	for (const uri of selection) {
		const iter = iters.get(uri);
		if (iter && !current.has(uri)) view.selectPath(store.getPath(iter));
	}
}
