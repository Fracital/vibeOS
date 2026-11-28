// xfdesktop src/xfdesktop-icon-view-model.c, 37729c47.
// Copyright(c) 2022-2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// The GtkTreeModel base of the file and window icon models, worker side.
// A GtkTreeIter is the row's string id (iterForKey of the model key), which
// is also the row key XfdesktopIconViewModelSource gives the view; the
// GList behind it is kept, so iter order, prev and next are upstream's.
// GtkTreePath is an index array. Iter functions return the next iter or
// null where upstream fills an out iter and returns TRUE or FALSE.
// Row signals: `row-inserted` (iter, index), `row-changed` (iter, index),
// `row-deleted` (iter, index).
import { GObject } from '../../vgtk/object.ts';
import {
	XfdesktopIconViewModelColumn, type XfdesktopIconViewModelSource, type XfdesktopIconViewRow,
} from './xfdesktop-icon-view-handle.ts';

/** A GList link. */
interface Link<Key, Item> {
	iter: string;
	key: Key;
	data: Item;
	prev: Link<Key, Item> | null;
	next: Link<Key, Item> | null;
}

// GtkTreeModelFlags
export const GTK_TREE_MODEL_ITERS_PERSIST = 1 << 0;
export const GTK_TREE_MODEL_LIST_ONLY = 1 << 1;

export type GType = 'GIcon' | 'gdouble' | 'gchararray' | 'gint' | 'void';

export abstract class XfdesktopIconViewModel<Key, Item> extends GObject implements XfdesktopIconViewModelSource {
	private items: Link<Key, Item> | null = null;
	private readonly modelItems = new Map<Key, Link<Key, Item>>();
	private readonly iters = new Map<string, Link<Key, Item>>();

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_class_init
	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_tree_model_init
	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_init
	// The interface vtable is this class's methods; model_items is a Map on
	// the key, whose identity is what model_item_hash and model_item_equal
	// give the subclasses (a file icon's identifier, an XfwWindow).
	constructor(properties: Record<string, unknown> = {}) {
		super(properties);
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_finalize
	override dispose(): void {
		this.modelItems.clear();
		this.iters.clear();
		for (let l = this.items; l !== null;) {
			const link = l;
			l = l.next;
			this.modelItemFree(link.data);
			link.prev = link.next = null;
		}
		this.items = null;
		super.dispose();
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_get_flags
	getFlags(): number {
		return GTK_TREE_MODEL_ITERS_PERSIST | GTK_TREE_MODEL_LIST_ONLY;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_get_n_columns
	getNColumns(): number {
		return XfdesktopIconViewModelColumn.NColumns;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_get_column_type
	getColumnType(column: number): GType {
		if (!(column >= 0 && column < XfdesktopIconViewModelColumn.NColumns)) return 'void';
		switch (column) {
			case XfdesktopIconViewModelColumn.Image: return 'GIcon';
			case XfdesktopIconViewModelColumn.ImageOpacity: return 'gdouble';
			case XfdesktopIconViewModelColumn.Label: return 'gchararray';
			case XfdesktopIconViewModelColumn.Row: return 'gint';
			case XfdesktopIconViewModelColumn.Col: return 'gint';
			case XfdesktopIconViewModelColumn.SortPriority: return 'gint';
			case XfdesktopIconViewModelColumn.TooltipImage: return 'GIcon';
			case XfdesktopIconViewModelColumn.TooltipText: return 'gchararray';
			default: throw Error('g_assert_not_reached: column ' + column);
		}
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_get_iter
	getIter(path: readonly number[]): string | null {
		if (path.length) {
			const item = this.nth(path[0]);
			if (item !== null) return item.iter;
		}
		return null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_get_path
	getPath(iter: string): number[] | null {
		const item = this.iters.get(iter);
		if (item === undefined) return null;
		const index = this.index(item.data);
		if (index >= 0) return [index];
		return null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_iter_previous
	iterPrevious(iter: string): string | null {
		const item = this.iters.get(iter);
		if (item === undefined) return null;
		if (item.prev !== null) return item.prev.iter;
		return null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_iter_next
	iterNext(iter: string): string | null {
		const item = this.iters.get(iter);
		if (item === undefined) return null;
		if (item.next !== null) return item.next.iter;
		return null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_iter_parent
	iterParent(_child: string): string | null {
		return null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_iter_has_child
	iterHasChild(_iter: string): boolean {
		return false;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_iter_n_children
	iterNChildren(iter: string | null): number {
		if (!(iter === null || this.iters.has(iter))) return -1;
		if (iter === null) return this.length();
		return 0;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_iter_children
	iterChildren(parent: string | null): string | null {
		if (parent !== null) return null;
		else if (this.items !== null) return this.items.iter;
		return null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_iter_nth_child
	iterNthChild(parent: string | null, n: number): string | null {
		if (parent !== null) return null;
		const item = this.nth(n);
		if (item !== null) return item.iter;
		return null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_append
	// Subclasses only, as upstream's header says; returns the new iter.
	append(key: Key, modelItem: Item): string {
		if (modelItem == null) throw Error('g_return_if_fail: model_item != NULL');
		this.modelItemRef?.(modelItem);

		// xfdesktop_g_list_append
		const newLink: Link<Key, Item> = { iter: this.iterForKey(key), key, data: modelItem, prev: null, next: null };
		let newLength = 1;
		if (this.items !== null) {
			let last = this.items;
			while (last.next !== null) {
				last = last.next;
				newLength++;
			}
			newLength++;
			last.next = newLink;
			newLink.prev = last;
		} else {
			this.items = newLink;
		}
		this.modelItems.set(key, newLink);
		this.iters.set(newLink.iter, newLink);

		this.emit('row-inserted', newLink.iter, newLength - 1);
		return newLink.iter;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_remove
	remove(key: Key): void {
		const item = this.modelItems.get(key);
		if (item !== undefined) {
			const index = this.index(item.data);
			if (index < 0) throw Error('g_assert: index >= 0');

			this.modelItems.delete(key);
			this.modelItemFree(item.data);
			this.deleteLink(item);

			this.emit('row-deleted', item.iter, index);
		}
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_changed
	changed(key: Key): void {
		const item = this.modelItems.get(key);
		if (item !== undefined) {
			const index = this.index(item.data);
			if (index < 0) throw Error('g_assert: index >= 0');
			this.emit('row-changed', item.iter, index);
		}
	}

	/** gtk_tree_model_row_changed for a row the caller holds an iter of. */
	rowChanged(iter: string): void {
		const item = this.iters.get(iter);
		if (item !== undefined) this.emit('row-changed', iter, this.index(item.data));
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_get_model_item
	getModelItem(iter: string): Item | null {
		return this.iters.get(iter)?.data ?? null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_get_iter_for_key
	getIterForKey(key: Key): string | null {
		return this.modelItems.get(key)?.iter ?? null;
	}

	// xfdesktop-icon-view-model.c xfdesktop_icon_view_model_clear
	// Upstream builds every row-deleted path from the original length n,
	// which is past the end; the index argument keeps that value.
	clear(): void {
		let n = 0;
		let last: Link<Key, Item> | null = this.items;
		if (last !== null) {
			n++;
			while (last.next !== null) {
				last = last.next;
				n++;
			}
		}

		this.modelItems.clear();

		while (last !== null) {
			const item: Link<Key, Item> = last;
			last = last.prev;

			this.modelItemFree(item.data);
			this.deleteLink(item);
			this.emit('row-deleted', item.iter, n);
		}

		if (this.items !== null) throw Error('g_assert: items == NULL');
	}

	/** gtk_tree_model_get_value. */
	abstract getValue(iter: string, column: number): unknown;

	/** The iter (row key) for a model key. */
	protected abstract iterForKey(key: Key): string;

	// XfdesktopIconViewModelClass
	protected modelItemRef?(modelItem: Item): void;
	protected abstract modelItemFree(modelItem: Item): void;

	/**
	 * The image URL the view draws for a GIcon column. Upstream's renderer
	 * loads the GIcon; a model whose column holds a URL string uses it.
	 */
	protected imageUrl(iter: string, column: number): string | null {
		const value = this.getValue(iter, column);
		return typeof value === 'string' ? value : null;
	}

	/**
	 * The SORT_PRIORITY column, which the view reads only from a model whose
	 * manager set a sort priority column (the file icon manager does).
	 */
	protected sortPriority(_iter: string): number {
		return 0;
	}

	// XfdesktopIconViewModelSource
	keys(): string[] {
		const keys: string[] = [];
		for (let l = this.items; l !== null; l = l.next) keys.push(l.iter);
		return keys;
	}

	row(iter: string): XfdesktopIconViewRow | null {
		if (!this.iters.has(iter)) return null;
		const label = this.getValue(iter, XfdesktopIconViewModelColumn.Label);
		const tooltip = this.getValue(iter, XfdesktopIconViewModelColumn.TooltipText);
		const opacity = this.getValue(iter, XfdesktopIconViewModelColumn.ImageOpacity);
		const row = this.getValue(iter, XfdesktopIconViewModelColumn.Row);
		const col = this.getValue(iter, XfdesktopIconViewModelColumn.Col);
		const priority = this.sortPriority(iter);
		return {
			key: iter,
			image: this.imageUrl(iter, XfdesktopIconViewModelColumn.Image),
			imageOpacity: typeof opacity === 'number' ? opacity : 1,
			label: typeof label === 'string' ? label : '',
			row: typeof row === 'number' ? row : -1,
			col: typeof col === 'number' ? col : -1,
			sortPriority: typeof priority === 'number' ? priority : 0,
			tooltipImage: this.imageUrl(iter, XfdesktopIconViewModelColumn.TooltipImage),
			tooltipText: typeof tooltip === 'string' ? tooltip : null,
			sensitive: true,
		};
	}

	// g_list_nth
	private nth(n: number): Link<Key, Item> | null {
		if (n < 0) return null;
		let l = this.items;
		while (l !== null && n-- > 0) l = l.next;
		return l;
	}

	// g_list_index: the first link holding the data.
	private index(data: Item): number {
		let i = 0;
		for (let l = this.items; l !== null; l = l.next, i++) if (l.data === data) return i;
		return -1;
	}

	private length(): number {
		let n = 0;
		for (let l = this.items; l !== null; l = l.next) n++;
		return n;
	}

	// g_list_delete_link
	private deleteLink(link: Link<Key, Item>): void {
		if (link.prev) link.prev.next = link.next;
		else if (this.items === link) this.items = link.next;
		if (link.next) link.next.prev = link.prev;
		link.prev = link.next = null;
		if (this.iters.get(link.iter) === link) this.iters.delete(link.iter);
	}
}
