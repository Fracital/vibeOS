// GTK 3.24 gtk/gtktreemodelfilter.c, the list-model subset xfdesktop uses:
// gtk_tree_model_filter_new with no virtual root, set_visible_func,
// refilter and the iter conversions.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Rows are keyed, so a filter iter and its child iter are the same key; the
// conversions only test visibility.
import { GObject } from '../../vgtk/object.ts';
import type { XfdesktopIconViewModelSource, XfdesktopIconViewRow } from './xfdesktop-icon-view-handle.ts';

export type GtkTreeModelFilterVisibleFunc<Model> = (model: Model, iter: string) => boolean;

/**
 * Signals, as GtkTreeModel: `row-inserted` (iter), `row-changed` (iter),
 * `row-deleted` (iter).
 */
export class GtkTreeModelFilter<Model extends XfdesktopIconViewModelSource> extends GObject implements XfdesktopIconViewModelSource {
	private visibleFunc: GtkTreeModelFilterVisibleFunc<Model> | null = null;
	private readonly visible = new Set<string>();
	private readonly handlers: number[];

	// gtk_tree_model_filter_new (child_model, NULL)
	constructor(readonly childModel: Model) {
		super();
		this.handlers = [
			childModel.connect('row-inserted', (_model, iter: string) => this.rowInserted(iter)),
			childModel.connect('row-changed', (_model, iter: string) => this.rowChanged(iter)),
			childModel.connect('row-deleted', (_model, iter: string) => this.rowDeleted(iter)),
		];
		this.refilterQuiet();
	}

	private isVisible(iter: string): boolean {
		return this.visibleFunc ? this.visibleFunc(this.childModel, iter) === true : true;
	}

	private refilterQuiet(): void {
		this.visible.clear();
		for (const iter of this.childModel.keys()) if (this.isVisible(iter)) this.visible.add(iter);
	}

	// gtk_tree_model_filter_set_visible_func
	setVisibleFunc(func: GtkTreeModelFilterVisibleFunc<Model>): void {
		this.visibleFunc = func;
		this.refilterQuiet();
	}

	// gtk_tree_model_filter_refilter: rows leaving emit row-deleted and rows
	// joining emit row-inserted, in child order.
	refilter(): void {
		for (const iter of this.childModel.keys()) {
			const was = this.visible.has(iter);
			const now = this.isVisible(iter);
			if (was && !now) {
				this.visible.delete(iter);
				this.emit('row-deleted', iter);
			} else if (!was && now) {
				this.visible.add(iter);
				this.emit('row-inserted', iter);
			}
		}
	}

	private rowInserted(iter: string): void {
		if (!this.isVisible(iter)) return;
		this.visible.add(iter);
		this.emit('row-inserted', iter);
	}

	// gtk_tree_model_filter_row_changed re-runs the visible func.
	private rowChanged(iter: string): void {
		const was = this.visible.has(iter);
		const now = this.isVisible(iter);
		if (was && now) this.emit('row-changed', iter);
		else if (was) {
			this.visible.delete(iter);
			this.emit('row-deleted', iter);
		} else if (now) {
			this.visible.add(iter);
			this.emit('row-inserted', iter);
		}
	}

	private rowDeleted(iter: string): void {
		if (!this.visible.delete(iter)) return;
		this.emit('row-deleted', iter);
	}

	// gtk_tree_model_get_iter for a path the icon view handed out.
	getIter(iter: string): boolean {
		return this.visible.has(iter);
	}

	// gtk_tree_model_filter_convert_iter_to_child_iter
	convertIterToChildIter(filterIter: string): string {
		return filterIter;
	}

	// gtk_tree_model_filter_convert_child_iter_to_iter
	convertChildIterToIter(childIter: string): string | null {
		return this.visible.has(childIter) ? childIter : null;
	}

	keys(): string[] {
		return this.childModel.keys().filter(iter => this.visible.has(iter));
	}

	row(iter: string): XfdesktopIconViewRow | null {
		return this.visible.has(iter) ? this.childModel.row(iter) : null;
	}

	override dispose(): void {
		for (const id of this.handlers.splice(0)) this.childModel.disconnect(id);
		super.dispose();
	}
}
