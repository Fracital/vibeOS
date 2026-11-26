// The upstream GtkTreeModel has stable links. Preserve iterators for rows
// which stay in order; a reorder is still limited by GtkListStore's API.
import type { GtkListStore, TreeIter } from '../../vgtk';

export function syncRows(model: GtkListStore, iters: Map<string, TreeIter>, rows: readonly (readonly [string, ...string[]])[]): void {
	const ids = new Set(rows.map(row => row[0]));
	for (const [id, iter] of iters) {
		if (ids.has(id)) continue;
		model.remove(iter);
		iters.delete(id);
	}
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i];
		let iter = iters.get(row[0]);
		if (iter && model.getPath(iter)[0] !== i) {
			// No move/reorder operation in the current shared GtkListStore.
			model.remove(iter);
			iter = undefined;
		}
		if (!iter) {
			iter = model.insert(i, [...row]);
			iters.set(row[0], iter);
		} else {
			row.forEach((value, column) => model.set(iter!, column, value));
		}
	}
}

function escapeMarkup(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

// appfinder-model.c, XFCE_APPFINDER_MODEL_COLUMN_ABSTRACT
export function itemAbstract(row: { desktop: boolean; title: string; comment: string; command: string }, size: number): string {
	if (!row.desktop) return escapeMarkup(row.command);
	const name = '<b>' + escapeMarkup(row.title) + '</b>';
	if (!row.comment) return name;
	return name + (size < 2 ? ' <span alpha="70%">&#8212; ' : '\n<span alpha="70%">') + escapeMarkup(row.comment) + '</span>';
}
