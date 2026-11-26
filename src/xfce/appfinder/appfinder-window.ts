// xfce4-appfinder src/appfinder-window.c, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// Worker-side logic; the GTK window init, key navigation, drawing, context menus and
// preferences dialog belong in the vgtk view. GDK screen and spawn glue use platform launcher.

import type { PlatformServices } from '../../vgtk/platform';
import { XfceAppfinderActions } from './appfinder-actions';
import { XfceAppfinderModel, ModelFiles, casefold, compareUtf8, type ModelItem } from './appfinder-model';
import { XfceAppfinderCategoryModel, allApplications } from './appfinder-category-model';
import { XfceAppfinderPreferences } from './appfinder-preferences';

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
			const first = this.visibleItems()[0];
			this.selected = text || !this.preferences.values['/icon-view'] ? first?.id : undefined;
		}
	}

	visibleItems(): ModelItem[] {
		const filter = this.text ? casefold(this.text) : undefined;
		const category = this.category === allApplications.id ? undefined : this.category;
		if (!this.expanded) {
			return this.model.items.filter(item => this.model.getVisibleCommand(item, this.text));
		}
		const rows = this.model.items.filter(item => this.model.getVisible(item, category, this.text, filter));
		const now = Math.floor(Date.now() / 1000);
		return rows.sort((a, b) => {
			if (this.preferences.values['/sort-by-frecency']) {
				const fa = a.item && this.model.frecenciesHash.get(a.item.id);
				const fb = b.item && this.model.frecenciesHash.get(b.item.id);
				const ra = XfceAppfinderModel.calculateFrecency(fa?.frequency ?? 0, fa?.recency ?? 0, now);
				const rb = XfceAppfinderModel.calculateFrecency(fb?.frequency ?? 0, fb?.recency ?? 0, now);
				if (ra !== rb) return (rb - ra) | 0;
			}
			return this.sortItems(a, b);
		});
	}

	async categoryChanged(id: string): Promise<void> {
		const category = this.categoryModel.categories.find(row => row?.id === id);
		if (!category) return;
		this.category = id;
		if (this.preferences.values['/remember-category']) await this.preferences.set('/last/category', category.name);
		this.entryChangedIdle(this.text);
	}

	categorySetCategories(restore = false): void {
		const last = restore ? undefined : this.categoryModel.categories.find(row => row?.id === this.category)?.name;
		this.categoryModel.setCategories(this.model.getCategories());
		const name = this.preferences.values['/hide-category-pane'] ? undefined :
			last ?? (this.preferences.values['/remember-category'] ? this.preferences.values['/last/category'] : undefined);
		const index = this.categoryModel.findCategory(name);
		this.category = this.categoryModel.categories[index]?.id ?? allApplications.id;
	}

	async executeCommand(text: string, onlyCustomCmd: boolean): Promise<{ success: boolean; save: boolean }> {
		if (!text) return { success: true, save: true };
		await this.actions.init();
		const action = this.actions.execute(text);
		if (!action && onlyCustomCmd) return { success: false, save: false };
		const command = action?.command ?? text;
		if (!command) return { success: false, save: false };
		const expanded = await expandVariables(command, this.services.env, this.services.fs);
		const parsed = parseEnvp(expanded, this.services.env);
		const argv = shellParseArgv(parsed.command);
		if (!argv.length) throw new Error('Text was empty (or contained only whitespace)');
		await this.services.launcher.spawn(argv, { env: parsed.env });
		return { success: true, save: action?.save ?? true };
	}

	async execute(actionId?: string): Promise<boolean> {
		if (this.expanded && this.selected) {
			const row = this.visibleItems().find(item => item.id === this.selected);
			if (row?.item) {
				if (actionId !== undefined) {
					// popup_menu_launch_action neither records frecency nor shows a launch error.
					try {
						await this.services.launcher.launch(row.item, { action: actionId });
						return true;
					} catch {
						return false;
					}
				}
				try {
					await this.services.launcher.launch(row.item);
					return true;
				} finally {
					// window_execute updates after the attempt, even on failure.
					await this.files.updateFrecency(row.item.path.split('/').pop() || row.item.id);
				}
			}
			if (row?.command !== undefined) {
				return (await this.executeCommand(row.command, false)).success;
			}
		}
		if (!this.text) return false;
		const result = await this.executeCommand(this.text, this.expanded);
		if (result.success && result.save) await this.files.saveCommand(this.text);
		return result.success;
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
export function parseEnvp(text: string, base: Readonly<Record<string, string>>): { command: string; env: Record<string, string> } {
	const env = { ...base };
	let offset = 0;
	for (const variable of text.split(' ')) {
		const index = variable.lastIndexOf('=');
		if (index < 0) break;
		offset += variable.length;
		Object.defineProperty(env, variable.slice(0, index), {
			value: variable.slice(index + 1), enumerable: true, configurable: true, writable: true,
		});
	}
	return { command: offset > 0 ? text.slice(offset + 1) : text, env };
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

// g_shell_parse_argv tokenization, without expansion, globbing or a shell subprocess.
export function shellParseArgv(text: string): string[] {
	const argv: string[] = [];
	let token = '';
	let started = false;
	let quote: "'" | '"' | undefined;
	const flush = () => {
		if (started) argv.push(token);
		token = '';
		started = false;
	};
	for (let p = 0; p < text.length; p++) {
		const ch = text[p];
		if (quote === "'") {
			if (ch === "'") quote = undefined;
			else token += ch;
		} else if (quote === '"') {
			if (ch === '"') quote = undefined;
			else if (ch === '\\' && p + 1 < text.length && /["\\`$\n]/.test(text[p + 1])) {
				const escaped = text[++p];
				token += escaped;
			} else token += ch;
		} else if (ch === '"' || ch === "'") {
			started = true;
			quote = ch;
		} else if (ch === '\\') {
			if (++p === text.length) throw new Error('Text ended just after a \u201c\\\u201d character. (The text was \u201c' + text + '\u201d)');
			if (text[p] !== '\n') {
				started = true;
				token += text[p];
			}
		} else if (ch === '#' && (p === 0 || text[p - 1] === ' ' || text[p - 1] === '\n')) {
			while (p + 1 < text.length && text[p + 1] !== '\n') p++;
		} else if (/[ \t\n]/.test(ch)) flush();
		else {
			started = true;
			token += ch;
		}
	}
	if (quote) throw new Error('Text ended before matching quote was found for ' + quote + '. (The text was \u201c' + text + '\u201d)');
	flush();
	if (!argv.length) throw new Error('Text was empty (or contained only whitespace)');
	return argv;
}
