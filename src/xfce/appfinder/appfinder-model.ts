// xfce4-appfinder src/appfinder-model.c, 1ce6be94d8bc0abdd8fd565a55133a1be90496b8.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// Worker-side collection and search. GTK tree iterator/signal glue, Cairo pixbuf loading,
// GObject refcounts and GLib threads are replaced by view messages, vgtk icons and worker ownership.
// Execution uses the platform launcher in appfinder-window.ts.

import type { DesktopEntry, MenuTree, FileSystem, Unsubscribe } from '../../vgtk/platform';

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
	const escaped = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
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

export function casefold(text: string): string {
	let result = '';
	for (const ch of text.normalize('NFKD')) {
		const cp = ch.codePointAt(0)!;
		if (cp === 0xdf || cp === 0x1e9e) result += 'ss';
		else if (cp === 0x345) result += '\u03b9';
		else if (cp === 0x3c2) result += '\u03c3';
		else if (cp >= 0x13a0 && cp <= 0x13f5) result += ch;
		else if (cp >= 0x13f8 && cp <= 0x13fd) result += String.fromCodePoint(cp - 8);
		else if (cp >= 0xab70 && cp <= 0xabbf) result += String.fromCodePoint(cp - 0xab70 + 0x13a0);
		else if (cp >= 0x1c80 && cp <= 0x1c88) result += String.fromCodePoint(casefoldCyrillic[cp - 0x1c80]);
		else result += ch.toLowerCase();
	}
	return result;
}

let scopedFlags = false;
try {
	scopedFlags = new RegExp('a(?i:b)').test('aB');
} catch {
	// older browsers do not support scoped flags.
}
type FuzzyPattern = RegExp | { prefix: RegExp; suffix: RegExp };
let previousToken: string | undefined;
let patterns: FuzzyPattern[] = [];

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
			for (const keyword of item.keywords) str += keyword + ' ';
		} else {
			str += item.name + ' ';
			if (item.exec !== undefined) {
				const p = item.exec.indexOf('%');
				str += p !== -1 ? item.exec.slice(0, p) : item.exec;
			}
		}
		return casefold(str);
	}

	static itemNew(menuItem: DesktopEntry): ModelItem {
		const command = menuItem.exec;
		const p = command?.indexOf(' %') ?? -1;
		return {
			id: 'desktop:' + menuItem.id,
			item: menuItem,
			command: p !== -1 ? command?.slice(0, p) : command,
			keyBasic: this.itemKey(menuItem, false),
			keyExtended: this.itemKey(menuItem, true),
			notVisible: Boolean(menuItem.hidden || menuItem.noDisplay),
			categories: [],
			isFavorite: false,
		};
	}

	historyRemoveItems(): void {
		for (const row of this.items) if (!row.item && row.command !== undefined) this.itemsHash.delete(row.command);
		this.items = this.items.filter(item => item.item !== undefined);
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
			if (menuItem.name === undefined) return false;
			const item = XfceAppfinderModel.itemNew(menuItem);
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
		const directory: Category = { id: menu.id, name: menu.name, icon: menu.icon };
		// Only the first directory below the root is assigned to each item.
		if (!category && !root) category = directory;
		let hasItems = false;
		for (const node of menu.children) {
			if (node.kind === 'item' && this.collectItem(node.entry, category, desktopIds)) hasItems = true;
		}
		for (const node of menu.children) {
			if (node.kind === 'menu' && this.collectItems(node, category, desktopIds)) hasItems = true;
		}
		if (hasItems) this.categories.unshift(directory);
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
		let contents = '';
		for (const row of this.items) {
			if (!row.item) continue;
			if (row.item.id === desktopId) row.isFavorite = !row.isFavorite;
			if (row.isFavorite) contents += row.item.id + '\n';
		}
		return contents;
	}

	// The upstream splits the query at every position, requiring the first part
	// case-sensitively and treating the suffix case-insensitively unless uppercase.
	// Scoped regex flags are not universally supported; use two regexes when absent.
	static fuzzyMatch(source: string, token: string): boolean {
		if (!token.length) return true;
		if (token !== previousToken) {
			previousToken = token;
			patterns = [];
			for (let index = 1; index <= token.length; index++) {
				const commandPart = token.slice(0, index);
				const paramPart = token.slice(index);
				const prefix = '.*' + commandPart + ' *.*';
				try {
					if (!paramPart || /[A-Z]/.test(paramPart)) {
						patterns.push(new RegExp(prefix + paramPart + '.*'));
					} else if (scopedFlags) {
						patterns.push(new RegExp(prefix + '(?i:' + paramPart + '.*)'));
					} else {
						patterns.push({ prefix: new RegExp(prefix), suffix: new RegExp(paramPart + '.*', 'i') });
					}
				} catch {
					// GRegex rejects malformed patterns; try the next split.
				}
			}
		}
		for (const pattern of patterns) {
			if (pattern instanceof RegExp) {
				if (pattern.test(source)) return true;
			} else {
				// Search all possible split positions so a greedy prefix cannot mask a match.
				for (let split = 0; split <= source.length; split++) {
					if (pattern.prefix.test(source.slice(0, split)) && pattern.suffix.test(source.slice(split))) return true;
				}
			}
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
	private monitors: Partial<Record<"history" | "favorites", {path: string; mtime: number; stop: Unsubscribe}>> = {};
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

	private async monitor(kind: 'history' | 'favorites', path: string): Promise<void> {
		if (this.disposed) return;
		let state = this.monitors[kind];
		if (state?.path !== path) {
			this.monitorStop(kind);
			try {
				const stop = this.fs.watch(path, () => {
					void this.enqueue(async () => {
						const current = this.monitors[kind];
						if (current?.path !== path) return;
						const exists = await this.lookup([path]);
						if (!exists) {
							if (kind === 'history') {
								this.model.historyRemoveItems();
								current.mtime = 0;
								this.onChanged();
							}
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
				state = { path, mtime: 1, stop };
				this.monitors[kind] = state;
			} catch (error) { this.onDiagnostic(error); return; }
		}
		state.mtime = await this.fileGetMtime(path);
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
		const history = await this.lookup([this.historyPath]);
		if (history) {
			await this.collectFile(history, contents => this.model.collectHistory(contents, true));
			await this.monitor('history', history);
		}
		await this.renameBookmarksFile();
		const favorites = await this.lookup(this.configDirs.map(dir => dir + 'favorites'));
		if (favorites) {
			await this.collectFile(favorites, contents => this.model.favoritesCollect(contents));
			await this.monitor('favorites', favorites);
		}
		const frecency = await this.lookup([this.frecencyPath]);
		if (frecency) await this.collectFile(frecency, contents => this.model.frecencyCollect(contents));
		this.model.completeCollection(sortByFrecency);
	}

	saveCommand(command: string): Promise<void> {
		return this.enqueue(async () => {
			const contents = this.model.saveCommand(command);
			if (contents !== undefined) {
				await this.write(this.historyPath, contents);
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
			if (this.monitors.history) this.monitors.history.mtime = 0;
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
