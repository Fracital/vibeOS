// xfce4-appfinder src/appfinder-window.c, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// Worker-side logic; the GTK window init, key navigation, drawing, context menus and
// preferences dialog belong in the vgtk view. GDK screen and spawn glue use platform launcher.

import type { PlatformServices } from '../../vgtk/platform';
import { XfceAppfinderActions } from './appfinder-actions';
import { XfceAppfinderModel, ModelFiles, casefold, compareUtf8, modelExecute, type ModelItem } from './appfinder-model';
import { XfceAppfinderCategoryModel, allApplications } from './appfinder-category-model';
import { XfceAppfinderPreferences } from './appfinder-preferences';
import { shellParseArgv } from './appfinder-shell';
export { shellParseArgv } from './appfinder-shell';

export class XfceAppfinderWindow {
	expanded = true;
	text = '';
	category = allApplications.id;
	selected: string | undefined;

	constructor(
		readonly model: XfceAppfinderModel,
		readonly categoryModel: XfceAppfinderCategoryModel,
		readonly preferences: XfceAppfinderPreferences,
		readonly actions: XfceAppfinderActions,
		readonly files: ModelFiles,
		private readonly services: Pick<PlatformServices, 'launcher' | 'env' | 'fs'>,
	) {}

	title(item: ModelItem): string {
		if (!item.item) return item.command ?? '';
		if (this.preferences.values['/generic-names']) return item.item.genericName ?? item.item.name;
		return item.item.name;
	}

	entryChangedIdle(text: string): void {
		this.text = text;
		if (this.expanded) {
			this.refilter();
			const first = this.visibleItems()[0];
			this.selected = text || !this.preferences.values['/icon-view'] ? first?.id : undefined;
		}
	}

	// The GtkTreeModelSort over the filter model, in view order. GTK keeps it
	// between refilters, so the order of rows that compare as ties (the sort
	// function never returns 0 once there is filter text) depends on history.
	private sorted: ModelItem[] = [];
	// window_view reads /sort-by-frecency once, when it creates the sort model.
	private sortByFrecency = false;

	private filterVisible(item: ModelItem): boolean {
		const filter = this.text ? casefold(this.text) : undefined;
		const category = this.category === allApplications.id ? undefined : this.category;
		return this.model.getVisible(item, category, this.text, filter);
	}

	// gtk_tree_model_sort_compare_func calls the sort function with the
	// existing element first and the element being placed second.
	compare(a: ModelItem, b: ModelItem): number {
		if (this.sortByFrecency) {
			// xfce_appfinder_window_sort_items_frecency: guint difference as gint.
			const now = Math.floor(Date.now() / 1000);
			const fa = a.item && this.model.frecenciesHash.get(a.item.id);
			const fb = b.item && this.model.frecenciesHash.get(b.item.id);
			const ra = XfceAppfinderModel.calculateFrecency(fa?.frequency ?? 0, fa?.recency ?? 0, now);
			const rb = XfceAppfinderModel.calculateFrecency(fb?.frequency ?? 0, fb?.recency ?? 0, now);
			const difference = (rb - ra) | 0;
			if (difference !== 0) return difference;
		}
		return this.sortItems(a, b);
	}

	// g_sequence_insert_sorted: node_find_closest walks right while
	// cmp (node, new) <= 0, so the new row lands after every row that does not
	// compare greater. A binary search is that walk on a balanced tree.
	private insertSorted(item: ModelItem): void {
		let lo = 0, hi = this.sorted.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (this.compare(this.sorted[mid], item) > 0) hi = mid;
			else lo = mid + 1;
		}
		this.sorted.splice(lo, 0, item);
	}

	// g_sequence_sort_changed: a row next to an equal row stays put,
	// otherwise it is taken out and inserted again.
	private sortChanged(index: number): void {
		const item = this.sorted[index];
		if (index > 0 && this.compare(this.sorted[index - 1], item) === 0) return;
		if (index + 1 < this.sorted.length && this.compare(this.sorted[index + 1], item) === 0) return;
		this.sorted.splice(index, 1);
		this.insertSorted(item);
	}

	// A new window builds the sort level from the filter rows in child order.
	resetView(): void {
		this.sortByFrecency = this.preferences.values['/sort-by-frecency'] === true;
		this.sorted = [];
		for (const item of this.model.items) if (this.filterVisible(item)) this.insertSorted(item);
	}

	// gtk_tree_model_filter_refilter emits row-changed for every child row in
	// child order: hidden rows that turn visible are inserted, visible rows
	// that turn hidden are deleted, and rows visible before and after are
	// re-sorted by GtkTreeModelSort.
	refilter(): void {
		for (const item of this.model.items) {
			const index = this.sorted.indexOf(item);
			const visible = this.filterVisible(item);
			if (index >= 0 && !visible) this.sorted.splice(index, 1);
			else if (index < 0 && visible) this.insertSorted(item);
			else if (index >= 0) this.sortChanged(index);
		}
		this.syncModel();
	}

	// Rows the model itself added or removed (menu reload, history,
	// favorites) reach the sort model one row at a time.
	private syncModel(): void {
		const present = new Set(this.model.items);
		this.sorted = this.sorted.filter(item => present.has(item) && this.filterVisible(item));
		const shown = new Set(this.sorted);
		for (const item of this.model.items) if (!shown.has(item) && this.filterVisible(item)) this.insertSorted(item);
	}

	visibleItems(): ModelItem[] {
		if (!this.expanded) {
			return this.model.items.filter(item => this.model.getVisibleCommand(item, this.text));
		}
		this.syncModel();
		return this.sorted.slice();
	}

	async categoryChanged(id: string): Promise<void> {
		const category = this.categoryModel.categories.find(row => row?.id === id);
		// category_changed refilters and stores only when filter_category
		// changes; the refilter keeps a still-visible selection.
		if (!category || id === this.category) return;
		this.category = id;
		this.refilter();
		if (this.preferences.values['/remember-category']) await this.preferences.set('/last/category', category.name);
	}

	// xfce_appfinder_window_category_set_categories: a model reload keeps the
	// selected category, a new window restores /last/category when
	// remembered (with the pane hidden too), and the set_cursor runs
	// category_changed, which refilters and stores the name.
	categorySetCategories(restore = false): void {
		const last = restore ? undefined : this.categoryModel.categories.find(row => row?.id === this.category)?.name;
		const categories = this.model.getCategories();
		if (categories.length) this.categoryModel.setCategories(categories);
		const name = last ?? (this.preferences.values['/remember-category'] ? this.preferences.values['/last/category'] : undefined);
		const index = this.categoryModel.findCategory(name);
		const category = this.categoryModel.categories[index];
		if (!category || category.id === this.category) return;
		this.category = category.id;
		this.refilter();
		// After the caller's synchronous work (the window maps before the
		// xfconf notification redraws it).
		if (this.preferences.values['/remember-category']) {
			void Promise.resolve().then(() => this.preferences.set('/last/category', category.name)).catch(error => console.warn(error));
		}
	}

	// xfce_appfinder_window_execute_command. Returns whether the spawn
	// succeeded and the action's save flag; GError cases throw.
	async executeCommand(text: string, onlyCustomCmd: boolean): Promise<{ success: boolean; save: boolean }> {
		if (!text) return { success: true, save: true };
		await this.actions.init();
		// An expansion error from a regex action propagates as the GError.
		const action = this.actions.execute(text);
		if (!action && onlyCustomCmd) return { success: false, save: true };
		const command = action?.command ?? text;
		const save = action?.save ?? true;
		// IS_STRING (text) failing leaves succeed FALSE with no error.
		if (!command) return { success: false, save };
		const expanded = await expandVariables(command, this.services.env, this.services.fs);
		const parsed = parseEnvp(expanded, this.services.env);
		const argv = shellParseArgv(parsed.command);
		await spawnLikeXfce(argv[0], () => this.services.launcher.spawn(argv, { env: parsed.env }));
		return { success: true, save };
	}

	// xfce_appfinder_model_execute for a desktop row; command rows are the
	// window's job (is_regular_command).
	private async launchItem(item: NonNullable<ModelItem['item']>, actionId?: string): Promise<void> {
		await spawnLikeXfce(undefined, () => modelExecute(item, actionId, this.services));
	}

	// popup_menu_launch_action: no frecency, no error icon, window stays.
	async launchAction(actionId: string): Promise<boolean> {
		const row = this.visibleItems().find(item => item.id === this.selected);
		if (!row?.item) return false;
		try {
			await this.launchItem(row.item, actionId);
			return true;
		} catch (error) {
			console.error('xfce4-appfinder: failed to execute: ' + errorMessage(error));
			return false;
		}
	}

	// xfce_appfinder_window_execute. `result` decides the close; `icon` is
	// the primary entry icon update (undefined when only custom commands ran,
	// which leaves the icon alone); `error` is the GError message.
	async execute(canLaunch: boolean): Promise<{ result: boolean; icon?: { error: boolean; tooltip?: string } }> {
		let result = false;
		let onlyCustomCmd = false;
		let error: string | undefined;
		let entry = !this.expanded;
		if (this.expanded) {
			if (!canLaunch) {
				onlyCustomCmd = true;
				entry = true;
			} else {
				const row = this.visibleItems().find(item => item.id === this.selected);
				if (row) {
					let regularCommand = false;
					if (row.item) {
						try {
							await this.launchItem(row.item);
							result = true;
						} catch (failure) {
							error = errorMessage(failure);
						}
						// update_frecency runs after the attempt, success or not.
						await this.files.updateFrecency(row.item.path.split('/').pop() || row.item.id);
					} else regularCommand = true;
					if (!result && regularCommand && row.command !== undefined) {
						try {
							result = (await this.executeCommand(row.command, false)).success;
						} catch (failure) {
							error = errorMessage(failure);
						}
					}
				}
			}
		} else if (!canLaunch) return { result: false };
		if (entry) {
			try {
				const run = await this.executeCommand(this.text, onlyCustomCmd);
				if (run.success) {
					if (run.save) {
						await this.files.saveCommand(this.text);
					}
					result = true;
				}
			} catch (failure) {
				error = errorMessage(failure);
			}
		}
		if (error !== undefined) console.error('xfce4-appfinder: failed to execute: ' + error);
		return { result, icon: onlyCustomCmd ? undefined : { error: !result, tooltip: error } };
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.entryChangedIdle(this.text);
	}

	sortItems(a: ModelItem, b: ModelItem): number {
		const filter = casefold(this.text);
		const titleA = casefold(this.title(a));
		const titleB = casefold(this.title(b));
		if (!filter) return compareUtf8(titleA, titleB);
		let result = -1;
		const foundA = titleA.lastIndexOf(filter);
		const foundB = titleB.lastIndexOf(filter);
		if (foundA !== -1) result -= 2147483647 - new TextEncoder().encode(titleA.slice(0, foundA)).length;
		if (foundB !== -1) result += 2147483647 - new TextEncoder().encode(titleB.slice(0, foundB)).length;
		return result | 0;
	}
}

// xfce_appfinder_parse_envp: upstream splits leading assignment words on literal spaces.
// Preserve its parsing order, including variable expansion before assignment extraction.
// The command restarts at the summed byte length of the assignment words
// plus one, without counting the spaces between them, exactly as the C does
// (so "A=1 B=2 cmd" runs " cmd"). Past the end the C reads beyond the
// string; here that is the empty command.
export function parseEnvp(text: string, base: Readonly<Record<string, string>>): { command: string; env: Record<string, string> } {
	const env = { ...base };
	const encoder = new TextEncoder();
	let offset = 0;
	for (const variable of text.split(' ')) {
		const index = variable.lastIndexOf('=');
		if (index < 0) break;
		offset += encoder.encode(variable).length;
		Object.defineProperty(env, variable.slice(0, index), {
			value: variable.slice(index + 1), enumerable: true, configurable: true, writable: true,
		});
	}
	if (offset === 0) return { command: text, env };
	const bytes = encoder.encode(text);
	return { command: new TextDecoder().decode(bytes.subarray(Math.min(offset + 1, bytes.length))), env };
}

// musl strerror text, which g_strerror returns in the wasm GLib.
const strerrors: Record<number, string> = {
	2: 'No such file or directory', 7: 'Argument list too long', 8: 'Exec format error', 11: 'Resource temporarily unavailable',
	12: 'Out of memory', 13: 'Permission denied', 20: 'Not a directory', 21: 'Is a directory', 36: 'Filename too long',
	40: 'Symbolic link loop',
};

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// xfce_spawn reports a failed g_spawn as "Failed to execute child process"
// with the program as given and g_strerror of the kernel errno (patched
// gspawn-posix.c in wasm/xfce/session-wasm/patches). The platform launcher
// says "spawn: no program X" for a missing program and "spawn X: errno N"
// for other kernel errors.
export async function spawnLikeXfce<T>(program: string | undefined, spawn: () => Promise<T>): Promise<T> {
	try {
		return await spawn();
	} catch (error) {
		// Worker RPC rejections arrive as "Error: <message>".
		const message = errorMessage(error).replace(/^Error: /, '');
		const missing = /^spawn: no program (.*)$/.exec(message);
		const errno = /^spawn (.*): errno (\d+)$/.exec(message);
		const name = program ?? missing?.[1] ?? errno?.[1];
		if (missing) throw new Error('Failed to execute child process \u201c' + name + '\u201d (' + strerrors[2] + ')');
		if (errno) {
			const code = Number(errno[2]);
			throw new Error('Failed to execute child process \u201c' + name + '\u201d (' + (strerrors[code] ?? 'No error information') + ')');
		}
		throw error;
	}
}

// libxfce4util xfce-miscutils.c, xfce_expand_variables. Only literal $NAME and
// tilde expansion, never JavaScript evaluation or invoking a shell.
export async function expandVariables(command: string, env: Readonly<Record<string, string>>,
	fs: Pick<PlatformServices['fs'], 'readFile'>): Promise<string> {
	let buffer = '';
	for (let p = 0; p < command.length;) {
		const ch = command[p];
		if (ch === '~' && (p === 0 || /[ \t\r\n\v\f='"]/.test(command[p - 1]))) {
			const start = ++p;
			while (p < command.length && command[p] !== '/') p++;
			const user = command.slice(start, p);
			if (!user) buffer += env.HOME ?? '';
			else {
				try {
					const passwd = new TextDecoder().decode(await fs.readFile('/etc/passwd'));
					const found = passwd.split('\n').map(line => line.split(':')).find(line => line[0] === user);
					buffer += found?.[5] ?? '~' + user;
				} catch {
					buffer += '~' + user;
				}
			}
			continue;
		}
		if (ch === '$') {
			const start = ++p;
			while (p < command.length && /[A-Za-z0-9_]/.test(command[p])) p++;
			if (start < p) {
				const name = command.slice(start, p);
				buffer += Object.hasOwn(env, name) ? env[name] : '';
				continue;
			}
			buffer += '$';
			continue;
		}
		buffer += ch;
		p++;
	}
	return buffer;
}
