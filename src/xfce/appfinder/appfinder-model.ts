// xfce4-appfinder src/appfinder-model.c, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// Worker-side collection and search. GTK tree iterator/signal glue, Cairo pixbuf loading,
// GObject refcounts and GLib threads are replaced by view messages, vgtk icons and worker ownership.
// Execution uses the platform launcher in appfinder-window.ts.

import type { DesktopEntry, MenuTree, FileSystem, Unsubscribe } from '../../vgtk/platform';
import { compileRegex, execRegex } from './appfinder-regex';
// Used only inside functions, so the window module's own import of this
// file does not observe a partly initialized module.
import { shellParseArgv } from './appfinder-shell';
import { markupEscape } from './appfinder-row-model';

export interface Category {
	id: string;
	name: string;
	icon?: string;
}

export interface Frecency {
	frequency: number;
	recency: bigint;
}

// GFile's local path URI uses the RFC 2396 path escape set; semicolons
// are encoded even though encodeURI leaves them literal.
export function localFileUri(path: string): string {
	if (!path.startsWith('/')) return path;
	const segments: string[] = [];
	for (const segment of path.split('/')) {
		if (!segment || segment === '.') continue;
		if (segment === '..') segments.pop();
		else segments.push(segment);
	}
	return 'file://' + encodeURI('/' + segments.join('/')).replace(/[?#;]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
}

export function itemTooltip(entry: DesktopEntry | undefined): string {
	if (!entry) return '';
	const escaped = markupEscape;
	return '<b>Name:</b> ' + escaped(entry.name)
		+ '\n<b>Comment:</b> ' + escaped(entry.comment ?? '')
		+ '\n<b>Command:</b> ' + escaped(entry.exec ?? '')
		+ '\n<b>Categories:</b> ' + escaped(entry.categories.join('; '))
		+ '\n<b>Filename:</b> ' + escaped(entry.path);
}

export interface ModelItem {
	id: string;
	item?: DesktopEntry;
	command?: string;
	keyBasic?: string;
	keyExtended?: string;
	notVisible: boolean;
	categories: string[];
	isFavorite: boolean;
}

export const commandCategory: Category = { id: 'commands', name: 'Commands History', icon: 'system-run-symbolic' };
export const favoritesCategory: Category = { id: 'favorites', name: 'Favorites', icon: 'user-bookmarks' };

// G_NORMALIZE_ALL is compatibility decomposition followed by Unicode case folding.
// The session uses C.UTF-8, so g_utf8_collate compares NFKC-normalized UTF-8 bytes.
export function compareUtf8(a: string, b: string): number {
	const aa = Array.from(a);
	const bb = Array.from(b);
	for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
		const diff = aa[i].codePointAt(0)! - bb[i].codePointAt(0)!;
		if (diff) return diff < 0 ? -1 : 1;
	}
	return Math.sign(aa.length - bb.length);
}

export function collate(a: string, b: string): number {
	return compareUtf8(a.normalize('NFKC'), b.normalize('NFKC'));
}

const casefoldCyrillic = [0x432, 0x434, 0x43e, 0x441, 0x442, 0x442, 0x44a, 0x463, 0xa64b];

// GLib 2.86 carries Unicode 16 tables; ICU in current engines already maps
// these Unicode 17 letters, which g_unichar_tolower leaves unchanged.
function unicode17Cased(cp: number): boolean {
	return cp === 0xa7ce || cp === 0xa7cf || (cp >= 0xa7d2 && cp <= 0xa7d5) || cp === 0xa7f1 ||
		(cp >= 0x16ea0 && cp <= 0x16eb8) || (cp >= 0x16ebb && cp <= 0x16ed3);
}

// g_utf8_casefold: casefold_table entries, else g_unichar_tolower. Cherokee
// capitals have no table entry, so U+13A0 folds to U+AB70 while U+AB70 folds
// back to U+13A0, exactly as GLib 2.86 does.
export function casefold(text: string): string {
	let result = '';
	for (const ch of text.normalize('NFKD')) {
		const cp = ch.codePointAt(0)!;
		if (cp === 0xdf || cp === 0x1e9e) result += 'ss';
		else if (cp === 0x345) result += '\u03b9';
		else if (cp === 0x3c2) result += '\u03c3';
		else if (cp >= 0x13f8 && cp <= 0x13fd) result += String.fromCodePoint(cp - 8);
		else if (cp >= 0xab70 && cp <= 0xabbf) result += String.fromCodePoint(cp - 0xab70 + 0x13a0);
		else if (cp >= 0x1c80 && cp <= 0x1c88) result += String.fromCodePoint(casefoldCyrillic[cp - 0x1c80]);
		else if (unicode17Cased(cp)) result += ch;
		else result += ch.toLowerCase();
	}
	return result;
}

// One ".*<cmd> *.*(?i)<param>.*" pattern per split of the token. A token
// without PCRE metacharacters keeps every part literal, so the pattern is
// evaluated directly; anything else goes through the GRegex matcher.
interface FuzzyPattern {
	pattern: string;
	prefix: number[];
	suffix: number[];
	caseless: boolean;
	literal: boolean;
}
let previousToken: string | undefined;
let patterns: FuzzyPattern[] = [];
const pcreMeta = /[\\^$.[|()?*+{]/;
// PCRE2 NEWLINE_ANY, which GRegex selects when no newline flag is given:
// "." and the " *.*" gap never cross these.
const newlineAny = new Set([0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0x2028, 0x2029]);
const caselessCache = new Map<number, RegExp>();

// PCRE2 UTF caseless matching compares single code points through Unicode
// simple case folding, the same relation as an ECMAScript "iu" class.
function caselessEqual(a: number, b: number): boolean {
	if (a === b) return true;
	let re = caselessCache.get(a);
	if (!re) {
		re = new RegExp('^[\\u{' + a.toString(16) + '}]$', 'iu');
		caselessCache.set(a, re);
	}
	return re.test(String.fromCodePoint(b));
}

function literalAt(source: number[], at: number, part: number[], caseless: boolean): boolean {
	if (at + part.length > source.length) return false;
	for (let i = 0; i < part.length; i++) {
		const a = part[i];
		const b = source[at + i];
		if (a !== b && !(caseless && caselessEqual(a, b))) return false;
	}
	return true;
}

// ".*P *.*S.*" without metacharacters: some occurrence of P, then S starting
// anywhere before the next newline after P.
function literalFuzzy(source: number[], pattern: FuzzyPattern): boolean {
	for (let i = 0; i + pattern.prefix.length <= source.length; i++) {
		if (!literalAt(source, i, pattern.prefix, false)) continue;
		for (let j = i + pattern.prefix.length; j <= source.length; j++) {
			if (literalAt(source, j, pattern.suffix, pattern.caseless)) return true;
			if (newlineAny.has(source[j])) break;
		}
	}
	return false;
}

export class XfceAppfinderModel {
	items: ModelItem[] = [];
	readonly itemsHash = new Map<string, ModelItem>();
	private historySerial = 0;
	categories: Category[] = [];
	favoritesHash = new Set<string>();
	frecenciesHash = new Map<string, Frecency>();

	static itemCompare(a: ModelItem, b: ModelItem): number {
		if (Boolean(a.item) !== Boolean(b.item)) return a.item ? 1 : -1;
		if (a.item && b.item) return collate(a.item.name, b.item.name);
		return collate(a.command ?? '', b.command ?? '');
	}

	static itemCompareCommand(a: ModelItem, b: ModelItem): number {
		return collate(a.command ?? '', b.command ?? '');
	}

	static itemCompareCommandStrict(a: ModelItem, b: ModelItem): number {
		if (a.item || b.item) return -1;
		return this.itemCompareCommand(a, b);
	}

	static itemKey(item: DesktopEntry, extended: boolean): string {
		let str = '';
		if (extended) {
			str += item.comment ?? '';
			str += item.genericName ?? '';
			// garcon_menu_item_new prepends each Keywords value, so the GList
			// runs in reverse file order.
			for (const keyword of [...item.keywords].reverse()) str += keyword + ' ';
		} else {
			str += item.name + ' ';
			if (item.exec !== undefined) {
				const p = item.exec.indexOf('%');
				str += p !== -1 ? item.exec.slice(0, p) : item.exec;
			}
		}
		return casefold(str);
	}

	// visible is garcon_menu_element_get_visible; see itemVisible.
	static itemNew(menuItem: DesktopEntry, visible = !(menuItem.hidden || menuItem.noDisplay)): ModelItem {
		const command = menuItem.exec;
		const p = command?.indexOf(' %') ?? -1;
		return {
			id: 'desktop:' + menuItem.id,
			item: menuItem,
			command: p !== -1 ? command?.slice(0, p) : command,
			keyBasic: this.itemKey(menuItem, false),
			keyExtended: this.itemKey(menuItem, true),
			notVisible: !visible,
			categories: [],
			isFavorite: false,
		};
	}

	// garcon_get_environment after garcon_set_environment_xdg (XFCE), split on
	// ':'. An empty XDG_CURRENT_DESKTOP sets no environment: null shows all.
	environment: string[] | null = ['XFCE'];
	// g_find_program_in_path results for TryExec/Exec argv[0], filled by
	// resolvePrograms before a collection. Unset means no lookup was made.
	programs: Map<string, boolean> | undefined;

	// garcon_menu_item_get_element_visible: Hidden, NoDisplay, OnlyShowIn or
	// NotShowIn, then TryExec and Exec argv[0] must be found in PATH. An Exec
	// that g_shell_parse_argv rejects makes the item invisible.
	itemVisible(entry: DesktopEntry): boolean {
		if (entry.hidden || entry.noDisplay) return false;
		const environment = this.environment;
		if (environment && entry.onlyShowIn?.length) {
			if (!entry.onlyShowIn.some(name => environment.includes(name))) return false;
		} else if (environment && entry.notShowIn?.some(name => environment.includes(name))) return false;
		if (!this.programs) return true;
		const tryExec = entry.tryExec !== undefined ? argvZero(entry.tryExec) : undefined;
		if (tryExec !== undefined && !this.programs.get(tryExec)) return false;
		const exec = entry.exec !== undefined ? argvZero(entry.exec) : undefined;
		return exec !== undefined && this.programs.get(exec) === true;
	}

	async resolvePrograms(menu: MenuTree, fs: Pick<FileSystem, 'stat'> & Partial<Pick<FileSystem, 'readDir'>>, env: Readonly<Record<string, string>>): Promise<void> {
		const names = new Set<string>();
		const walk = (tree: MenuTree) => {
			for (const node of tree.children) {
				if (node.kind === 'menu') walk(node);
				else if (node.kind === 'item') {
					for (const value of [node.entry.tryExec, node.entry.exec]) {
						const name = value !== undefined ? argvZero(value) : undefined;
						if (name !== undefined) names.add(name);
					}
				}
			}
		};
		walk(menu);
		const programs = new Map<string, boolean>();
		// Batch PATH lookup via parallel readDir (~4 RPCs) instead of hundreds of
		// sequential per-binary stat() roundtrips on every AppFinder launch.
		let pathEntries: Set<string> | undefined;
		if (typeof fs.readDir === 'function') {
			const dirs = (env.PATH || '/usr/local/bin:/usr/bin:/bin').split(':').filter(Boolean);
			const listings = await Promise.all(dirs.map(dir => fs.readDir!(dir).catch(() => [] as string[])));
			pathEntries = new Set<string>();
			for (const list of listings) for (const entry of list) pathEntries.add(entry);
		}
		await Promise.all([...names].map(async name => {
			if (!name) { programs.set(name, false); return; }
			if (pathEntries && !name.includes('/')) {
				programs.set(name, pathEntries.has(name));
				return;
			}
			programs.set(name, await findProgramInPath(name, fs, env) !== undefined);
		}));
		const desktop = env.XDG_CURRENT_DESKTOP;
		this.environment = desktop === undefined ? ['XFCE'] : desktop === '' ? null : desktop.split(':');
		this.programs = programs;
	}

	// model->history_mtime and model->favorites_mtime: GFile seconds, 0 for
	// "history rows already removed", 1 for a missing or empty file.
	historyMtime = 0;
	favoritesMtime = 0;

	// No-op while the stamp is zero, so clear and DELETED events only drop
	// rows once, and rows from a failed first save survive a clear.
	historyRemoveItems(): boolean {
		if (this.historyMtime === 0) return false;
		for (const row of this.items) if (!row.item && row.command !== undefined) this.itemsHash.delete(row.command);
		this.items = this.items.filter(item => item.item !== undefined);
		this.historyMtime = 0;
		return true;
	}

	resetFrecency(): void {
		this.frecenciesHash.clear();
	}

	createModelItem(command: string, collecting = false): ModelItem | undefined {
		if (!command) return undefined;
		const item: ModelItem = {
			id: 'command:' + command + (this.items.some(row => row.id === 'command:' + command) ? '\0' + ++this.historySerial : ''),
			command,
			notVisible: false,
			categories: [],
			isFavorite: false,
		};
		if (this.items.some(other => XfceAppfinderModel.itemCompareCommand(other, item) === 0)) item.notVisible = true;
		if (!collecting && this.items.some(other => XfceAppfinderModel.itemCompareCommandStrict(other, item) === 0)) return undefined;
		return item;
	}

	historyInsert(command: string): boolean {
		const item = this.createModelItem(command);
		if (!item) return false;
		const position = this.items.findIndex(other => XfceAppfinderModel.itemCompare(item, other) <= 0);
		this.items.splice(position < 0 ? this.items.length : position, 0, item);
		this.itemsHash.set(command, item);
		return true;
	}

	favoritesCollect(contents: string): void {
		this.favoritesHash.clear();
		for (const line of completeLines(contents)) if (line) this.favoritesHash.add(line);
		for (const item of this.items) item.isFavorite = Boolean(item.item && this.favoritesHash.has(item.item.id));
	}

	static categoryCompare(a: Category, b: Category): number {
		return collate(a.name, b.name);
	}

	collectHistory(contents: string, initial = false): void {
		for (const line of completeLines(contents)) {
			if (!line) continue;
			if (!initial) this.historyInsert(line);
			else {
				const row = this.createModelItem(line, true);
				if (row) this.items.unshift(row);
			}
		}
	}

	completeCollection(sortByFrecency = false): void {
		this.items.sort(sortByFrecency ? (a, b) => this.itemCompareFrecency(a, b) : XfceAppfinderModel.itemCompare);
		this.itemsHash.clear();
		for (const row of this.items) if (row.command !== undefined) this.itemsHash.set(row.command, row);
	}

	getIconForCommand(command: string): ModelItem | undefined {
		return command ? this.itemsHash.get(command) : undefined;
	}

	private collectItem(menuItem: DesktopEntry, category: Category | undefined, desktopIds: Map<string, ModelItem>): boolean {
		const old = desktopIds.get(menuItem.id);
		if (!old) {
			// garcon_menu_item_new returns NULL without Name or Exec, so such an
			// entry never reaches the item pool.
			if (menuItem.name === undefined || menuItem.exec === undefined) return false;
			const item = XfceAppfinderModel.itemNew(menuItem, this.itemVisible(menuItem));
			if (category) item.categories.push(category.id);
			item.isFavorite = this.favoritesHash.has(menuItem.id);
			this.items.push(item);
			desktopIds.set(menuItem.id, item);
			return true;
		}
		if (category && !old.categories.includes(category.id)) old.categories.push(category.id);
		return false;
	}

	private collectItems(menu: MenuTree, category: Category | undefined, desktopIds: Map<string, ModelItem>, root = false): boolean {
		// Garcon distinguishes a menu without a directory from a directory
		// whose name merely matches the menu. Only real, visible directories
		// become categories; an invisible directory prunes its whole subtree.
		const info = menu.directory;
		if (info) {
			if (info.hidden || info.noDisplay) return false;
			const environment = this.environment?.join(':');
			if (environment !== undefined && info.onlyShowIn !== undefined) {
				if (!info.onlyShowIn.includes(environment)) return false;
			} else if (environment !== undefined && info.notShowIn?.includes(environment)) return false;
		}
		const directory: Category | undefined = info === null ? undefined : { id: menu.id, name: menu.name, icon: menu.icon };
		// Only the first directory below the root is assigned to each item.
		if (!category && !root) category = directory;
		let hasItems = false;
		for (const node of menu.children) {
			if (node.kind === 'item' && this.collectItem(node.entry, category, desktopIds)) hasItems = true;
		}
		for (const node of menu.children) {
			if (node.kind === 'menu' && this.collectItems(node, category, desktopIds)) hasItems = true;
		}
		if (hasItems && directory) this.categories.unshift(directory);
		return hasItems;
	}

	collectMenu(menu: MenuTree): void {
		this.collectItems(menu, undefined, new Map(), true);
		this.completeCollection();
		this.categories.sort(XfceAppfinderModel.categoryCompare);
	}

	// Garcon signals changed for existing files and reload-required for menu
	// membership. The platform sends a fresh tree for both; retain the model
	// link for the same desktop ID and path, and replace only changed values.
	menuChangedIdle(menu: MenuTree): void {
		const incoming = new XfceAppfinderModel();
		incoming.favoritesHash = this.favoritesHash;
		incoming.environment = this.environment;
		incoming.programs = this.programs;
		incoming.collectItems(menu, undefined, new Map(), true);
		const old = new Map(this.items.filter(row => row.item).map(row => [row.item!.id, row]));
		for (const row of incoming.items) {
			const previous = old.get(row.item!.id);
			if (previous?.item?.path === row.item!.path) {
				old.delete(row.item!.id);
				if (JSON.stringify(previous.item) !== JSON.stringify(row.item)) {
					if (previous.command !== undefined) this.itemsHash.delete(previous.command);
					Object.assign(previous, row);
					if (previous.command !== undefined) this.itemsHash.set(previous.command, previous);
				} else previous.categories = row.categories;
				continue;
			}
			const position = this.items.findIndex(other => XfceAppfinderModel.itemCompare(row, other) <= 0);
			this.items.splice(position < 0 ? this.items.length : position, 0, row);
			if (row.command !== undefined) this.itemsHash.set(row.command, row);
		}
		const removed = new Set(old.values());
		for (const row of removed) if (row.command !== undefined) this.itemsHash.delete(row.command);
		this.items = this.items.filter(row => !removed.has(row));
		this.categories = incoming.categories.sort(XfceAppfinderModel.categoryCompare);
	}

	itemCompareFrecency(a: ModelItem, b: ModelItem, now = Math.floor(Date.now() / 1000)): number {
		if (a.item && b.item) {
			const fa = this.frecenciesHash.get(a.item.id);
			const fb = this.frecenciesHash.get(b.item.id);
			const ra = XfceAppfinderModel.calculateFrecency(fa?.frequency ?? 0, fa?.recency ?? 0, now);
			const rb = XfceAppfinderModel.calculateFrecency(fb?.frequency ?? 0, fb?.recency ?? 0, now);
			if (rb !== ra) return (rb - ra) | 0;
		}
		return XfceAppfinderModel.itemCompare(a, b);
	}

	frecencyCollect(contents: string): void {
		for (const line of completeLines(contents)) {
			const first = line.indexOf(':');
			const second = line.indexOf(':', first + 1);
			if (first < 0 || second < 0) continue;
			this.frecenciesHash.set(line.slice(0, first), {
				frequency: Number(BigInt.asUintN(32, asciiStrtoull(line.slice(first + 1, second)))),
				recency: asciiStrtoull(line.slice(second + 1)),
			});
		}
	}

	static calculateFrecency(frequency: number, recency: number | bigint, now = Math.floor(Date.now() / 1000)): number {
		const diff = BigInt.asUintN(64, BigInt(now) - BigInt(recency));
		frequency >>>= 0;
		if (diff < 3600n) return (frequency * 4) >>> 0;
		if (diff < 86400n) return (frequency * 2) >>> 0;
		if (diff < 604800n) return Math.floor(frequency / 2);
		return Math.floor(frequency / 4);
	}

	updateFrecency(desktopId: string, now = Math.floor(Date.now() / 1000)): string {
		let contents = '';
		let found = false;
		for (const row of this.items) {
			if (!row.item) continue;
			const id = row.item.id;
			let frecency = this.frecenciesHash.get(id);
			if (!frecency) {
				frecency = { frequency: 0, recency: 0n };
				this.frecenciesHash.set(id, frecency);
			}
			if (!found && id === desktopId) {
				frecency.frequency = (frecency.frequency + 1) >>> 0;
				frecency.recency = BigInt.asUintN(64, BigInt(now));
				found = true;
			}
			contents += id + ':' + frecency.frequency + ':' + frecency.recency + '\n';
		}
		return contents;
	}

	getCategories(): Category[] {
		return this.categories.filter(category => this.items.some(item => !item.notVisible && item.categories.includes(category.id))).reverse();
	}

	getVisible(item: ModelItem, category: string | undefined, text: string | undefined, textCasefold: string | undefined): boolean {
		if (item.item) {
			if (item.notVisible) return false;
			if (category !== undefined && !item.categories.includes(category)) {
				if (!(item.isFavorite && category === favoritesCategory.id)) return false;
			}
			if (textCasefold === undefined || item.keyBasic === undefined || item.keyExtended === undefined) return true;
			return XfceAppfinderModel.regularMatch(item.keyBasic, item.keyExtended, textCasefold) ||
				XfceAppfinderModel.fuzzyMatch(item.keyBasic, textCasefold);
		}
		if (category !== commandCategory.id) return false;
		if (text !== undefined) return XfceAppfinderModel.fuzzyMatch(item.command ?? '', text);
		return true;
	}

	getVisibleCommand(item: ModelItem, text: string | undefined): boolean {
		if (item.notVisible) return false;
		if (item.command !== undefined && text !== undefined) return XfceAppfinderModel.fuzzyMatch(item.command, text);
		return false;
	}

	saveCommand(command: string): string | undefined {
		if (!command || !this.historyInsert(command)) return undefined;
		return this.items.filter(item => !item.item && item.command !== undefined).map(item => item.command + '\n').join('');
	}

	clearCommandHistory(): void {
		this.historyRemoveItems();
	}

	clearFrecencyHistory(): void {
		this.resetFrecency();
	}

	favoriteToggle(desktopId: string): string {
		if (!this.favoritesHash.has(desktopId)) this.favoritesHash.add(desktopId);
		else this.favoritesHash.delete(desktopId);
		// Only the first row with the id toggles (desktop_id is set to NULL),
		// and the row flag flips even when it disagreed with the hash.
		let contents = '';
		let found = false;
		for (const row of this.items) {
			if (!row.item) continue;
			if (!found && row.item.id === desktopId) {
				row.isFavorite = !row.isFavorite;
				found = true;
			}
			if (row.isFavorite) contents += row.item.id + '\n';
		}
		return contents;
	}

	// xfce_appfinder_model_fuzzy_match. Upstream splits at every byte; a split
	// inside a UTF-8 sequence hands PCRE2 an invalid pattern under
	// PCRE2_NO_UTF_CHECK, so only code point boundaries are generated here.
	// g_ascii_isupper on the remainder picks "(?-i)" over "(?i)".
	static fuzzyMatch(source: string, token: string): boolean {
		if (!token.length) return true;
		if (token !== previousToken) {
			previousToken = token;
			patterns = [];
			const cps = Array.from(token, ch => ch.codePointAt(0)!);
			const literal = !pcreMeta.test(token);
			for (let index = 1; index <= cps.length; index++) {
				const prefix = cps.slice(0, index);
				const suffix = cps.slice(index);
				const upper = suffix.some(cp => cp >= 0x41 && cp <= 0x5a);
				patterns.push({
					pattern: '.*' + String.fromCodePoint(...prefix) + ' *.*' + (upper ? '(?-i)' : '(?i)') + String.fromCodePoint(...suffix) + '.*',
					prefix, suffix, caseless: !upper, literal,
				});
			}
		}
		let codePoints: number[] | undefined;
		for (const pattern of patterns) {
			if (pattern.literal) {
				codePoints ??= Array.from(source, ch => ch.codePointAt(0)!);
				if (literalFuzzy(codePoints, pattern)) return true;
				continue;
			}
			// g_regex_match_simple returns FALSE when the pattern does not compile.
			let program;
			try { program = compileRegex(pattern.pattern); } catch { continue; }
			if (execRegex(program, source) !== null) return true;
		}
		return false;
	}

	static regularMatch(source1: string, source2: string, token: string): boolean {
		if (source1.includes(token)) return true;
		if (source2.includes(token)) return true;
		return false;
	}
}

// g_ascii_strtoull(tokens[i], NULL, 0): ASCII whitespace/sign, base
// autodetection, prefix consumption, saturation and unsigned negation.
export function asciiStrtoull(text: string): bigint {
	const prefix = /^[ \t\n\r\f\v]*([+-]?)/.exec(text)!;
	let rest = text.slice(prefix[0].length);
	const negative = prefix[1] === '-';
	let base = 10;
	if (/^0[xX][0-9a-fA-F]/.test(rest)) {
		base = 16;
		rest = rest.slice(2);
	} else if (rest.startsWith('0')) base = 8;
	let value = 0n;
	const max = (1n << 64n) - 1n;
	for (const ch of rest) {
		if (!/^[0-9a-fA-F]$/.test(ch)) break;
		const digit = parseInt(ch, 16);
		if (digit >= base) break;
		value = value * BigInt(base) + BigInt(digit);
		if (value > max) return max;
	}
	return BigInt.asUintN(64, negative ? -value : value);
}

// argv[0] of g_shell_parse_argv, or undefined when GLib rejects the text.
function argvZero(text: string): string | undefined {
	try {
		return shellParseArgv(text)[0];
	} catch {
		return undefined;
	}
}

async function isExecutableFile(path: string, fs: Pick<FileSystem, 'stat'>): Promise<boolean> {
	try {
		const info = await fs.stat(path);
		if (!info || info.directory) return false;
		return info.executable ?? ((info.mode ?? 0) & 0o111) !== 0;
	} catch {
		return false;
	}
}

// g_find_program_in_path: a name with a '/' is tested as given, otherwise
// each $PATH element (default "/bin:/usr/bin:.", empty means the current
// directory). Relative candidates resolve against $PWD, else "/".
export async function findProgramInPath(program: string, fs: Pick<FileSystem, 'stat'>,
	env: Readonly<Record<string, string>>): Promise<string | undefined> {
	const cwd = env.PWD || '/';
	const absolute = (path: string) => path.startsWith('/') ? path : cwd.replace(/\/$/, '') + '/' + path;
	if (program.includes('/')) return await isExecutableFile(absolute(program), fs) ? program : undefined;
	if (!program) return undefined;
	const search = env.PATH ?? '/bin:/usr/bin:.';
	for (const dir of search.split(':')) {
		const candidate = dir ? dir.replace(/\/$/, '') + '/' + program : program;
		if (await isExecutableFile(absolute(candidate), fs)) return candidate;
	}
	return undefined;
}

// g_shell_quote
function shellQuote(text: string): string {
	return "'" + text.replaceAll("'", "'\\''") + "'";
}

// libxfce4util xfce_expand_desktop_entry_field_codes with an empty URI list,
// as xfce_appfinder_model_execute calls it. Unknown codes expand to nothing.
export function expandDesktopEntryFieldCodes(command: string, icon: string | undefined, name: string,
	uri: string, terminalPrefix: string | undefined): string {
	let result = terminalPrefix ?? '';
	const chars = Array.from(command);
	for (let p = 0; p < chars.length; p++) {
		if (chars[p] === '%' && p + 1 < chars.length) {
			switch (chars[++p]) {
				case 'i':
					if (icon) result += '--icon ' + shellQuote(icon);
					break;
				case 'c':
					if (name) result += shellQuote(name);
					break;
				case 'k':
					if (uri) result += shellQuote(uri);
					break;
				case '%':
					result += '%';
					break;
			}
		} else result += chars[p];
	}
	return result;
}

// libxfce4util xfce_unescape_desktop_entry_value
export function unescapeDesktopEntryValue(value: string): string {
	let result = '';
	for (let p = 0; p < value.length; p++) {
		if (value[p] === '\\' && p + 1 < value.length) {
			const ch = value[++p];
			switch (ch) {
				case 's': result += ' '; break;
				case 'n': result += '\n'; break;
				case 't': result += '\t'; break;
				case 'r': result += '\r'; break;
				case '\\': result += '\\'; break;
				default: result += '\\' + ch; break;
			}
		} else result += value[p];
	}
	return result;
}

export interface ExecuteServices {
	launcher: { spawn(argv: string[], options?: { cwd?: string; env?: Record<string, string> }): Promise<number> };
	fs: Pick<FileSystem, 'stat'>;
	env: Readonly<Record<string, string>>;
}

// xfce_appfinder_model_execute for a desktop row (command rows return FALSE
// with is_regular_command set, and the window runs their command instead).
// Builds argv the way libxfce4util and GLib do, then spawns it directly, so
// Terminal=true goes through "xfce-open --launch TerminalEmulator". Broadway
// is not X11, so xfce_spawn drops startup notification and keeps $DISPLAY.
export async function modelExecute(entry: DesktopEntry, actionName: string | undefined, services: ExecuteServices,
	warn: (message: string) => void = message => console.warn(message)): Promise<number> {
	// The popup passes garcon_menu_item_get_actions names, which are display
	// Names, and garcon_menu_item_get_action returns the first action with
	// that Name. The view identifies the clicked action by id instead.
	const name = actionName !== undefined ? entry.actions?.find(action => action.id === actionName)?.name : undefined;
	const command = actionName !== undefined ? entry.actions?.find(action => action.name === name)?.exec : entry.exec;
	if (!command) throw new Error('Application or action has no command');
	let prefix: string | undefined;
	if (entry.terminal) {
		prefix = await findProgramInPath('xfce-open', services.fs, services.env) !== undefined
			? 'xfce-open --launch TerminalEmulator ' : 'exo-open --launch TerminalEmulator ';
	}
	const expanded = expandDesktopEntryFieldCodes(command, entry.icon, entry.name, localFileUri(entry.path), prefix);
	const argv = shellParseArgv(unescapeDesktopEntryValue(expanded));
	let cwd = entry.pathDirectory || undefined;
	if (cwd !== undefined) {
		let directory = false;
		try { directory = (await services.fs.stat(cwd))?.directory === true; } catch { /* g_file_test FALSE */ }
		if (!directory) {
			warn('Working directory "' + cwd + '" does not exist. It won\'t be used when spawning "' + argv[0] + '".');
			cwd = undefined;
		}
	}
	return services.launcher.spawn(argv, cwd !== undefined ? { cwd } : undefined);
}

// Upstream mapped file parsers consume newline-terminated records only.
function completeLines(contents: string): string[] {
	return contents.split('\0', 1)[0].split('\n').slice(0, -1);
}


// Xfce resource cache/config files use the same paths as the wasm appfinder.
export class ModelFiles {
	readonly historyPath: string;
	readonly favoritesPath: string;
	readonly frecencyPath: string;
	private readonly configDirs: string[];
	private monitors: Partial<Record<'history' | 'favorites', { path: string; mtime: number; stop: Unsubscribe }>> = {};
	private queue: Promise<void> = Promise.resolve();
	private disposed = false;

	constructor(private readonly model: XfceAppfinderModel, private readonly fs: FileSystem, env: Readonly<Record<string, string>>,
		private readonly onChanged: () => void, private readonly onError: (error: unknown) => void,
		private readonly onDiagnostic: (error: unknown) => void = error => console.warn(error)) {
		const home = env.HOME;
		if (!home) throw new Error('Appfinder requires a session HOME');
		const cache = (env.XDG_CACHE_HOME || home + '/.cache') + '/xfce4/appfinder/';
		const config = (env.XDG_CONFIG_HOME || home + '/.config') + '/xfce4/appfinder/';
		this.configDirs = [config, ...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean).map(dir => dir + '/xfce4/appfinder/')];
		this.historyPath = cache + 'history';
		this.frecencyPath = cache + 'frecency';
		this.favoritesPath = config + 'favorites';
	}

	private async read(path: string): Promise<string | undefined> {
		try {
			return new TextDecoder().decode(await this.fs.readFile(path));
		} catch (error) {
			if (isMissing(error)) return undefined;
			throw error;
		}
	}

	private async write(path: string, contents: string): Promise<void> {
		await this.fs.mkdir(path.slice(0, path.lastIndexOf('/')), true);
		await this.fs.writeFileAtomic(path, new TextEncoder().encode(contents));
	}

	// g_unlink return values are ignored by clear history/frecency.
	private async unlink(path: string): Promise<void> {
		try { await this.fs.unlink(path); } catch { /* upstream ignores unlink failure */ }
	}

	private async lookup(paths: string[]): Promise<string | undefined> {
		for (const path of paths) {
			try { if (await this.fs.stat(path) !== null) return path; }
			catch { /* xfce_resource_lookup skips inaccessible locations */ }
		}
		return undefined;
	}

	private async fileGetMtime(path: string): Promise<number> {
		// Guest stat is in milliseconds; G_FILE_ATTRIBUTE_TIME_MODIFIED
		// returns whole seconds. One is the empty-file sentinel.
		try {
			const info = await this.fs.stat(path);
			return Math.max(1, Math.floor((info?.mtime ?? 0) / 1000));
		}
		catch { return 1; }
	}

	private monitorStop(kind: 'history' | 'favorites'): void {
		const old = this.monitors[kind];
		if (old) {
			old.stop();
			delete this.monitors[kind];
		}
	}

	// The stamp lives on the model (history_mtime, favorites_mtime); the
	// monitor record exposes it for callers that hold the monitor.
	private stamp(kind: 'history' | 'favorites'): { mtime: number } {
		const model = this.model;
		return kind === 'history'
			? { get mtime() { return model.historyMtime; }, set mtime(value: number) { model.historyMtime = value; } }
			: { get mtime() { return model.favoritesMtime; }, set mtime(value: number) { model.favoritesMtime = value; } };
	}

	private async monitor(kind: 'history' | 'favorites', path: string): Promise<void> {
		if (this.disposed) return;
		const stamp = this.stamp(kind);
		if (this.monitors[kind]?.path !== path) {
			this.monitorStop(kind);
			try {
				const stop = this.fs.watchFile(path, event => {
					if (event !== 'created' && event !== 'deleted') return;
					void this.enqueue(async () => {
						const current = this.monitors[kind];
						if (current?.path !== path) return;
						if (event === 'deleted') {
							// history_remove_items is a no-op once the stamp is zero.
							if (kind === 'history' && this.model.historyRemoveItems()) this.onChanged();
							return; // favorites deletion is ignored upstream
						}
						const mtime = await this.fileGetMtime(path);
						if (mtime <= current.mtime) return;
						try {
							const text = await this.read(path);
							if (text !== undefined) {
								if (kind === 'history') this.model.collectHistory(text);
								else this.model.favoritesCollect(text);
								this.onChanged();
							}
						} catch (error) { this.onDiagnostic(error); }
						// C history_changed updates its mtime; favorites_changed
						// leaves it unchanged until favorites_monitor is called.
						if (kind === 'history') current.mtime = mtime;
					}).catch(() => {});
				});
				this.monitors[kind] = Object.defineProperties({ path, stop } as { path: string; mtime: number; stop: Unsubscribe }, {
					mtime: { get: () => stamp.mtime, set: (value: number) => { stamp.mtime = value; }, enumerable: true },
				});
			} catch (error) { this.onDiagnostic(error); }
		}
		// Set even when g_file_monitor_file failed.
		stamp.mtime = await this.fileGetMtime(path);
	}

	private async renameBookmarksFile(): Promise<void> {
		const from = await this.lookup(this.configDirs.map(dir => dir + 'bookmarks'));
		if (!from) return;
		const to = from.slice(0, -'bookmarks'.length) + 'favorites';
		try {
			// GFile.set_display_name does not overwrite an existing name.
			if (await this.lookup([to])) throw new Error('Error renaming bookmarks file to favorites: destination exists');
			await this.fs.rename(from, to);
		} catch (error) { this.onDiagnostic(error); }
	}

	private async collectFile(path: string, collect: (contents: string) => void): Promise<void> {
		try {
			const contents = await this.read(path);
			if (contents !== undefined) collect(contents);
		} catch (error) { this.onDiagnostic(error); }
	}

	// serialize file events and writes; no GLib mutex or per-process thread.
	private enqueue(task: () => Promise<void>): Promise<void> {
		const next = this.queue.then(async () => {
			if (!this.disposed) await task();
		});
		this.queue = next.catch(this.onError);
		return next;
	}

	async collectThread(sortByFrecency = false): Promise<void> {
		await Promise.all([
			(async () => {
				const history = await this.lookup([this.historyPath]);
				if (history) {
					await this.collectFile(history, contents => this.model.collectHistory(contents, true));
					await this.monitor('history', history);
				}
			})(),
			(async () => {
				await this.renameBookmarksFile();
				const favorites = await this.lookup(this.configDirs.map(dir => dir + 'favorites'));
				if (favorites) {
					await this.collectFile(favorites, contents => this.model.favoritesCollect(contents));
					await this.monitor('favorites', favorites);
				}
			})(),
			(async () => {
				const frecency = await this.lookup([this.frecencyPath]);
				if (frecency) await this.collectFile(frecency, contents => this.model.frecencyCollect(contents));
			})(),
		]);
		this.model.completeCollection(sortByFrecency);
	}

	saveCommand(command: string): Promise<void> {
		return this.enqueue(async () => {
			const contents = this.model.saveCommand(command);
			if (contents !== undefined) {
				// xfce_resource_save_location(XFCE_RESOURCE_CACHE, ..., TRUE)
				// reports this literal before g_file_set_contents is attempted.
				try { await this.fs.mkdir(this.historyPath.slice(0, this.historyPath.lastIndexOf('/')), true); }
				catch { throw new Error('Unable to create history cache file'); }
				await this.fs.writeGFileContents(this.historyPath, new TextEncoder().encode(contents));
				await this.monitor('history', this.historyPath);
			}
		});
	}

	updateFrecency(id: string): Promise<void> {
		// The window caller passes NULL for the GError; disk errors must not
		// replace the launch result or surface as a launch error.
		return this.enqueue(async () => {
			const contents = this.model.updateFrecency(id);
			try { await this.write(this.frecencyPath, contents); } catch { /* upstream ignores write errors */ }
		});
	}

	favoriteToggle(id: string): Promise<void> {
		return this.enqueue(async () => {
			await this.write(this.favoritesPath, this.model.favoriteToggle(id));
			await this.monitor('favorites', this.favoritesPath);
		});
	}

	clearCommandHistory(): Promise<void> {
		return this.enqueue(async () => {
			this.model.clearCommandHistory();
			await this.unlink(this.historyPath);
		});
	}

	clearFrecencyHistory(): Promise<void> {
		return this.enqueue(async () => {
			this.model.clearFrecencyHistory();
			await this.unlink(this.frecencyPath);
		});
	}

	dispose(): void {
		this.disposed = true;
		this.monitorStop('history');
		this.monitorStop('favorites');
	}
}

function isMissing(error: unknown): boolean {
	if (typeof error !== 'object' || error === null) return false;
	return ('code' in error && (error.code === 'ENOENT' || error.code === 2)) ||
		('name' in error && error.name === 'NotFoundError') ||
		('errno' in error && error.errno === 2) ||
		// The current native RPC carries only name/message. The guest FS
		// prefixes its own missing-file error with ENOENT:. Do not swallow
		// permission, I/O or other failures.
		('message' in error && typeof error.message === 'string' && /^ENOENT:/.test(error.message));
}
