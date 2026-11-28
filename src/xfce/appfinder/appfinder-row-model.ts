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

// g_markup_escape_text (GLib 2.86 append_escaped_text): the five entities and
// C0/C1 controls other than tab, newline, carriage return and U+0085.
export function markupEscape(value: string): string {
	return value.replace(/[&<>'"\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x84\x86-\x9f]/g, ch => {
		switch (ch) {
			case '&': return '&amp;';
			case '<': return '&lt;';
			case '>': return '&gt;';
			case "'": return '&apos;';
			case '"': return '&quot;';
			default: return '&#x' + ch.charCodeAt(0).toString(16) + ';';
		}
	});
}

// appfinder-model.c, XFCE_APPFINDER_MODEL_COLUMN_ABSTRACT. size is the
// XfceAppfinderIconSize enum; below SMALL (2) the comment stays on one line.
export function itemAbstract(row: { desktop: boolean; title: string; comment: string; command: string }, size: number): string {
	if (!row.desktop) return markupEscape(row.command);
	const name = '<b>' + markupEscape(row.title) + '</b>';
	if (!row.comment) return name;
	return name + (size < 2 ? ' <span alpha="70%">&#8212; ' : '\n<span alpha="70%">') + markupEscape(row.comment) + '</span>';
}
