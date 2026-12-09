// xfwm4 4.20, settings-dialogs/xfwm4-settings.c, 7cadce332.
// Copyright (c) 2008 Stephan Arts <stephan@xfce.org>
// Copyright (c) 2008 Jannis Pohlmann <jannis@xfce.org>
// GPL-2.0-or-later.
// GObject registration, finalize and builder property replaced by JS lifetime.
// X11 create_plug/main setup skipped. Drag, Cairo indicator, font chooser,
// and shortcut capture callbacks are translated in the associated views.
// The XfceShortcutsProvider calls are translated from libxfce4ui 4.21.9
// libxfce4kbd-private/xfce-shortcuts-provider.c, and the GLib GHashTable
// iteration order and g_utf8_collate from GLib 2.86 glib/ghash.c and
// glib/gunicollate.c, because the dialog's visible results depend on them.
import { SettingsBindings, general, type SettingsChannel, type SettingMap, type SettingValue } from './bindings.ts';
import { bindings, removedValues } from './xfwm4-settings-bindings.ts';
import { xfwm4ShortcutValues } from '../libxfce4ui/xfce-shortcuts.ts';

export const doubleClickValues = [
	['Shade window', 'shade'], ['Hide window', 'hide'], ['Maximize window', 'maximize'],
	['Fill window', 'fill'], ['Always on top', 'above'], ['Nothing', 'none'],
] as const;
export const titleAlignValues = [['Left', 'left'], ['Center', 'center'], ['Right', 'right']] as const;
// selected marks the row the theme list selection holds after the model last
// ran xfwm_settings_theme_selection_changed; buttonLayout and titleAlignment
// are the sensitivities that call computed from that row's themerc.
export interface Theme { name: string; rc: string; selected: boolean; buttonLayout: boolean; titleAlignment: boolean }
export interface ThemeFiles {
	readDir(path: string): Promise<string[]>;
	stat(path: string): Promise<{directory: boolean}>;
	readFile(path: string): Promise<Uint8Array>;
}
// shortcut is SHORTCUTS_SHORTCUT_COLUMN and label the accelerator that
// SHORTCUTS_SHORTCUT_LABEL_COLUMN was last rendered from; reload clears only
// the former (xfwm4-settings.c:1679-1701).
export interface ShortcutRow { name: string; feature: string; shortcut: string; label: string }
// refused: xfwm_settings_validate_shortcut returned FALSE without a dialog.
export interface ShortcutConflict { provider: string; command: string; refused?: boolean }
const providerName = 'xfwm4';
const custom = '/xfwm4/custom';
const defaultTheme = 'Default';

// glib/ghash.c prime_mod, indexed by shift.
const primeMod = [1, 2, 3, 7, 13, 31, 61, 127, 251, 509, 1021, 2039, 4093, 8191, 16381, 32749, 65521,
	131071, 262139, 524287, 1048573, 2097143, 4194301, 8388593, 16777213, 33554393, 67108859,
	134217689, 268435399, 536870909, 1073741789, 2147483647];
const minShift = 3;
const encoder = new TextEncoder();

// glib/ghash.c g_str_hash: djb2 over signed chars.
export function gStrHash(key: string): number {
	let hash = 5381;
	for (const byte of encoder.encode(key)) hash = (Math.imul(hash, 33) + ((byte << 24) >> 24)) >>> 0;
	return hash;
}

// The order g_hash_table_foreach visits string keys inserted in this order
// into g_hash_table_new (g_str_hash, g_str_equal): xfconf_gvariant_to_hash
// inserts GetAllProperties results in D-Bus order, and the provider walks
// the table (xfce-shortcuts-provider.c:466-470, 539-545).
export function gHashTableKeys(keys: readonly string[]): string[] {
	let size = 0, mod = 0, mask = 0, nnodes = 0, noccupied = 0;
	let hashes: number[] = [];
	let slots: (string | undefined)[] = [];
	// g_hash_table_set_shift
	const setShift = (shift: number) => { size = 1 << shift; mod = primeMod[shift]; mask = size - 1; };
	// g_hash_table_hash_to_index
	const toIndex = (hash: number) => (Math.imul(hash, 11) >>> 0) % mod;
	// g_hash_table_find_closest_shift
	const closestShift = (n: number) => { let i = 0; for (; n; i++) n >>= 1; return i; };
	// g_hash_table_resize and resize_map, which relocates entries in place.
	const resize = () => {
		const oldSize = size;
		setShift(Math.max(closestShift(Math.trunc(nnodes * 1.333)), minShift));
		if (size > oldSize) {
			hashes = [...hashes, ...new Array<number>(size - oldSize).fill(0)];
			slots = [...slots, ...new Array<string | undefined>(size - oldSize)];
		}
		const relocated = new Uint8Array(Math.max(size, oldSize));
		for (let i = 0; i < oldSize; i++) {
			let nodeHash = hashes[i];
			if (nodeHash < 2) { hashes[i] = 0; continue; }
			if (relocated[i]) continue;
			hashes[i] = 0;
			let key = slots[i];
			slots[i] = undefined;
			for (;;) {
				let index = toIndex(nodeHash), step = 0;
				while (relocated[index]) { step++; index = (index + step) & mask; }
				relocated[index] = 1;
				const replaced = hashes[index];
				hashes[index] = nodeHash;
				if (replaced < 2) { slots[index] = key; break; }
				nodeHash = replaced;
				const evicted = slots[index];
				slots[index] = key;
				key = evicted;
			}
		}
		if (size < oldSize) { hashes = hashes.slice(0, size); slots = slots.slice(0, size); }
		noccupied = nnodes;
	};
	setShift(minShift);
	hashes = new Array<number>(size).fill(0);
	slots = new Array<string | undefined>(size);
	for (const key of keys) {
		// g_hash_table_lookup_node
		let hash = gStrHash(key);
		if (hash < 2) hash = 2;
		let index = toIndex(hash), step = 0, found = false;
		while (hashes[index] !== 0) {
			if (hashes[index] === hash && slots[index] === key) { found = true; break; }
			step++;
			index = (index + step) & mask;
		}
		// g_hash_table_insert keeps the existing key and slot.
		if (found) continue;
		hashes[index] = hash;
		slots[index] = key;
		nnodes++;
		noccupied++;
		// g_hash_table_maybe_resize
		if ((size > nnodes * 4 && size > 1 << minShift) || size <= noccupied + Math.trunc(noccupied / 16)) resize();
	}
	return slots.filter((key, index): key is string => hashes[index] >= 2 && key !== undefined);
}

// g_utf8_collate on the wasm libc: G_NORMALIZE_ALL_COMPOSE (NFKC) and
// wcscoll, which musl implements as wcscmp, so code point order.
export function gUtf8Collate(a: string, b: string): number {
	const left = [...a.normalize('NFKC')].map(char => char.codePointAt(0)!);
	const right = [...b.normalize('NFKC')].map(char => char.codePointAt(0)!);
	for (let i = 0; i < left.length && i < right.length; i++) {
		if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
	}
	return left.length === right.length ? 0 : left.length < right.length ? -1 : 1;
}

export type SortOrder = 'ascending' | 'descending';
// gtk_list_store_compare_func over _gtk_tree_data_list_compare_func for a
// G_TYPE_STRING column: NULL reads as "", descending negates the result.
export function listStoreCompare(a: string | undefined, b: string | undefined, order: SortOrder): number {
	const result = gUtf8Collate(a ?? '', b ?? '');
	return order === 'descending' ? -result : result;
}
// g_sequence_sort_iter inserts each node after the last equal one, so the
// sort is stable relative to the current row order.
export function sortSequence<T>(items: readonly T[], value: (item: T) => string | undefined, order: SortOrder): T[] {
	return [...items].sort((a, b) => listStoreCompare(value(a), value(b), order));
}
// g_sequence_sort_changed_iter, run by gtk_list_store_set on the sort
// column: a row equal to one of its neighbours stays; otherwise it moves in
// front of the first row that compares greater. Returns the new index.
export function sortChangedPosition<T>(items: readonly T[], index: number, value: (item: T) => string | undefined, order: SortOrder): number {
	const item = items[index];
	const compare = (other: T) => listStoreCompare(value(other), value(item), order);
	if (index > 0 && compare(items[index - 1]) === 0) return index;
	if (index + 1 < items.length && compare(items[index + 1]) === 0) return index;
	const rest = items.filter((_other, i) => i !== index);
	const position = rest.findIndex(other => compare(other) > 0);
	return position < 0 ? rest.length : position;
}

// glib/gfileutils.c g_build_filename: one separator between elements, the
// leading separators of the first and trailing ones of the last kept.
export function buildFilename(...parts: string[]): string {
	const items = parts.filter(part => part !== '');
	let path = '';
	items.forEach((item, i) => {
		let text = item;
		if (i > 0) text = text.replace(/^\/+/, '');
		if (i < items.length - 1) text = text.replace(/\/+$/, '');
		if (!text) {
			if (i === 0) path = '/';
			return;
		}
		path = !path ? text : path.endsWith('/') ? path + text : path + '/' + text;
	});
	return path;
}

// libxfce4util xfce-resource.c _res_init for XFCE_RESOURCE_THEMES, built
// with prefix /usr, then xfwm_settings_load_themes pushes DATADIR/themes
// after the duplicate removal (xfwm4-settings.c:764-766).
export function themeDirs(env: Readonly<Record<string, string>>): string[] {
	const home = env.HOME || '/';
	const dataHome = env.XDG_DATA_HOME ?? home + '/.local/share';
	const dataDirs = (env.XDG_DATA_DIRS ?? '/usr/share:/usr/local/share:/usr/share').split(':').filter(dir => dir.startsWith('/'));
	const dirs = [buildFilename(home, '.themes'), ...[dataHome, ...dataDirs, '/usr/share'].map(dir => buildFilename(dir, 'themes'))]
		.map(dir => { const trimmed = dir.replace(/\/+$/, ''); return trimmed || (dir ? '/' : ''); });
	return [...dirs.filter((dir, i) => dirs.indexOf(dir) === i), '/usr/share/themes'];
}

// xfce_rc_has_entry on the default group of xfce_rc_simple_open.
export function xfceRcHasEntry(contents: string, key: string): boolean {
	for (const raw of contents.split(/\r?\n/)) {
		const line = raw.trimStart();
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('[')) return false;
		const equal = line.indexOf('=');
		if (equal < 0) continue;
		if (line.slice(0, equal).trim().replace(/\[[^\]]*\]$/, '') === key) return true;
	}
	return false;
}

const stringList = (value: unknown): string[] | undefined =>
	Array.isArray(value) && value.every(item => typeof item === 'string') ? value as string[] : undefined;

export class XfwmSettings {
	private readonly binding: SettingsBindings;
	private themes: Theme[] = [];
	private rows: ShortcutRow[] = [];
	private shortcutSignal = 0;
	private alive = true;
	private localWrapToggle = false;
	private reloadRevision = 0;

	private readonly channel: SettingsChannel;
	private readonly shortcutChannel: SettingsChannel;
	private readonly files: ThemeFiles;
	private readonly env: Readonly<Record<string,string>>;
	private readonly publishThemes: (themes: Theme[]) => void;
	private readonly publishShortcuts: (rows: ShortcutRow[]) => void;
	constructor(channel: SettingsChannel, shortcutChannel: SettingsChannel, files: ThemeFiles,
		env: Readonly<Record<string,string>>, publish: (values: SettingMap) => void,
		publishThemes: (themes: Theme[]) => void, publishShortcuts: (rows: ShortcutRow[]) => void) {
		this.channel = channel;
		this.shortcutChannel = shortcutChannel;
		this.files = files;
		this.env = env;
		this.publishThemes = publishThemes;
		this.publishShortcuts = publishShortcuts;
		this.binding = new SettingsBindings(XfwmSettings.removalChannel(channel), bindings, publish, (key, value) => {
			// cb_wrap_windows_toggled also runs when the binding applies an
			// external change; it was connected after the bind, so not at start.
			if (key === 'wrap_windows' && value === true && !this.localWrapToggle) {
				void this.channel.setProperty('/general/tile_on_move', false, 'b').catch(console.error);
			}
		});
	}

	// A PropertyRemoved reaches the bound widget as the pspec default, not as
	// the Glade value shown while the property was absent at bind time.
	private static removalChannel(channel: SettingsChannel): SettingsChannel {
		const removed = new Map(Object.entries(removedValues).map(([key, value]) => [general(key), value]));
		return {
			getProperties: base => channel.getProperties(base),
			getProperty: <T>(path: string, fallback?: T) => channel.getProperty<T>(path, fallback),
			setProperty: (path, value, signature) => channel.setProperty(path, value, signature),
			resetProperty: (path, recursive) => channel.resetProperty(path, recursive),
			connect: (name, callback) => channel.connect(name, (source, path, value) =>
				callback(source, path, value === undefined && removed.has(path) ? removed.get(path) : value)),
			disconnect: id => channel.disconnect(id),
		};
	}

	// xfwm_settings_init constructs the provider before the dialog widgets,
	// then xfwm_settings_constructed loads themes first.
	async constructed(): Promise<void> {
		try {
			await Promise.all([
				(async () => {
					await this.constructProvider(providerName);
					await this.initializeShortcuts();
					this.shortcutSignal = this.shortcutChannel.connect('property-changed', (_channel, path) => {
						if (XfwmSettings.providerPropertyChanged(path)) void this.reloadShortcuts();
					});
					await this.reloadShortcuts();
				})(),
				(async () => {
					await this.loadThemes();
					await this.binding.start();
				})(),
			]);
		} catch (error) {
			this.finalize();
			throw error;
		}
	}

	finalize(): void {
		this.alive = false;
		this.binding.dispose();
		if (this.shortcutSignal) this.shortcutChannel.disconnect(this.shortcutSignal);
	}

	// xfwm4-settings.c xfwm_settings_theme_sort_func
	static themeSortFunc(a: Theme, b: Theme): number {
		if (a.name === b.name) return 0;
		if (a.name === defaultTheme) return -1;
		if (b.name === defaultTheme) return 1;
		return gUtf8Collate(a.name, b.name);
	}

	// xfconf_channel_get_string: a missing or non-string value gives the default.
	private async getString(channel: SettingsChannel, path: string, fallback: string): Promise<string> {
		const value = await channel.getProperty<unknown>(path);
		return typeof value === 'string' ? value : fallback;
	}
	// xfconf_channel_get_bool
	private async getBool(channel: SettingsChannel, path: string, fallback: boolean): Promise<boolean> {
		const value = await channel.getProperty<unknown>(path);
		return typeof value === 'boolean' ? value : fallback;
	}

	// xfwm4-settings.c xfwm_settings_load_themes
	async loadThemes(): Promise<void> {
		const seen = new Set<string>();
		const themes: Theme[] = [];
		const dirs = themeDirs(this.env);
		const [active, listings] = await Promise.all([
			this.getString(this.channel, '/general/theme', defaultTheme),
			Promise.all(dirs.map(dir => this.files.readDir(dir).then(names => ({dir, names}), () => ({dir, names: [] as string[]})))),
		]);
		const candidates: {file: string; filename: string}[] = [];
		for (const {dir, names} of listings) {
			for (const file of names) {
				candidates.push({file, filename: buildFilename(dir, file, 'xfwm4', 'themerc')});
			}
		}
		// g_file_test (EXISTS | IS_REGULAR) passes for any existing path.
		const exists = await Promise.all(candidates.map(async ({file, filename}) => {
			try { await this.files.stat(filename); return {file, filename}; } catch { return undefined; }
		}));
		for (const item of exists) {
			if (!item || seen.has(item.file)) continue;
			seen.add(item.file);
			themes.push({name: item.file, rc: item.filename, selected: false, buttonLayout: false, titleAlignment: false});
		}
		this.themes = themes.sort(XfwmSettings.themeSortFunc);
		const selected = this.themes.find(theme => theme.name === active);
		// The selection "changed" handler is connected before the load, so
		// selecting the active row writes /general/theme once at launch.
		if (selected) await this.themeSelectionChanged(selected.name);
		else if (this.alive) this.publishThemes(this.themes.map(theme => ({...theme})));
	}

	// xfwm4-settings.c xfwm_settings_theme_selection_changed; undefined is a
	// selection left empty, which makes both boxes insensitive.
	async themeSelectionChanged(theme: string | undefined): Promise<void> {
		const row = theme === undefined ? undefined : this.themes.find(item => item.name === theme);
		if (theme !== undefined && !row) throw Error('Unknown theme');
		let buttonLayout = false, titleAlignment = false;
		if (row) {
			await this.binding.set('theme', row.name);
			try {
				const contents = new TextDecoder().decode(await this.files.readFile(row.rc));
				buttonLayout = !xfceRcHasEntry(contents, 'button_layout');
				titleAlignment = !xfceRcHasEntry(contents, 'title_alignment');
			} catch { /* xfce_rc_simple_open returned NULL */ }
		}
		for (const item of this.themes) {
			item.selected = item === row;
			item.buttonLayout = item === row && buttonLayout;
			item.titleAlignment = item === row && titleAlignment;
		}
		if (this.alive) this.publishThemes(this.themes.map(item => ({...item})));
	}

	// xfwm4-settings.c xfwm_settings_title_alignment_changed
	async titleAlignmentChanged(alignment: string): Promise<void> {
		if (!titleAlignValues.some(item => item[1] === alignment)) throw Error('Invalid title alignment');
		await this.binding.set('title_alignment', alignment);
	}

	// xfwm4-settings.c xfwm_settings_button_layout_property_changed
	static buttonLayoutPropertyChanged(value: string, previous = {active: ['|'], hidden: ['O', 'T', 'S', 'H', 'M', 'C']}): {active: string[]; hidden: string[]} {
		// GTK moves every non-title active child to the end of the hidden box,
		// then reparents matching children in string order, including duplicates.
		// TypeScript 5.5+ infers a '|' literal predicate from this filter; the
		// list receives every button key below.
		const active: string[] = previous.active.filter(key => key === '|');
		const hidden = [...previous.hidden, ...previous.active.filter(key => key !== '|')];
		for (const key of value) {
			const list = active.includes(key) ? active : hidden;
			const index = list.indexOf(key);
			if (index < 0) continue;
			list.splice(index, 1);
			active.push(key);
		}
		return {active, hidden};
	}

	// xfwm4-settings.c xfwm_settings_save_button_layout
	async saveButtonLayout(layout: string): Promise<void> {
		const {active} = XfwmSettings.buttonLayoutPropertyChanged(layout);
		if (active.join('') !== layout) throw Error('Invalid title button layout');
		await this.binding.set('button_layout', layout);
	}

	// xfwm4-settings.c xfwm_settings_double_click_action_changed
	async doubleClickActionChanged(action: string): Promise<void> {
		if (!doubleClickValues.some(item => item[1] === action)) throw Error('Invalid double click action');
		await this.binding.set('double_click_action', action);
	}

	// xfwm4-settings.c xfwm_settings_click_to_focus_property_changed
	static clickToFocusPropertyChanged(value: unknown): boolean { return value !== false; }

	// xfwm4-settings.c cb_wrap_windows_toggled: "toggled" runs before the
	// binding's notify::active handler writes the check state.
	async cbWrapWindowsToggled(active: boolean): Promise<void> {
		this.localWrapToggle = true;
		try {
			if (active) await this.channel.setProperty('/general/tile_on_move', false, 'b');
			await this.binding.set('wrap_windows', active);
		} finally { this.localWrapToggle = false; }
	}

	// xfce-shortcuts-provider.c xfce_shortcuts_provider_constructed
	private async constructProvider(name: string): Promise<void> {
		await this.registerProvider(name);
		if (!await this.isCustom(name)) await this.resetToDefaults(name);
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_register
	private async registerProvider(name: string): Promise<void> {
		const names = stringList(await this.shortcutChannel.getProperty<unknown>('/providers'));
		if (names?.includes(name)) return;
		await this.shortcutChannel.setProperty('/providers', [...names ?? [], name], 'av');
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_property_changed
	static providerPropertyChanged(path: string): boolean {
		return path.startsWith(custom) && path !== custom + '/override' && !path.endsWith('/startup-notify');
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_is_custom
	private isCustom(name: string): Promise<boolean> {
		return this.getBool(this.shortcutChannel, '/' + name + '/custom/override', false);
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_reset_to_defaults
	private async resetToDefaults(name: string): Promise<void> {
		await this.resetShortcutProperty('/' + name + '/custom', true);
		await this.cloneDefaults(name);
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_clone_defaults
	private async cloneDefaults(name: string): Promise<void> {
		const defaultBase = '/' + name + '/default', customBase = '/' + name + '/custom';
		const properties = await this.shortcutChannel.getProperties(defaultBase);
		for (const path of gHashTableKeys(Object.keys(properties))) {
			const value = properties[path];
			if (value === undefined || path.length <= defaultBase.length + 1) continue;
			await this.shortcutChannel.setProperty(customBase + '/' + path.slice(defaultBase.length + 1), value as SettingValue,
				typeof value === 'string' ? 's' : typeof value === 'boolean' ? 'b' : undefined);
		}
		await this.shortcutChannel.setProperty(customBase + '/override', true, 'b');
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_has_shortcut
	private async hasShortcut(name: string, shortcut: string): Promise<boolean> {
		const base = '/' + name + (await this.isCustom(name) ? '/custom' : '/default');
		if (await this.shortcutChannel.getProperty<unknown>(base + '/' + shortcut) !== undefined) return true;
		// Older GTK stored <Control>; the lookup that follows still uses the
		// <Primary> spelling and so finds no command (xfce-shortcuts-provider.c:648-666).
		if (!shortcut.includes('<Primary>')) return false;
		return await this.shortcutChannel.getProperty<unknown>(base + '/' + shortcut.replaceAll('Primary', 'Control')) !== undefined;
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_get_shortcut
	private async getShortcut(name: string, shortcut: string): Promise<string | undefined> {
		const base = '/' + name + (await this.isCustom(name) ? '/custom' : '/default');
		const command = await this.shortcutChannel.getProperty<unknown>(base + '/' + shortcut);
		return typeof command === 'string' ? command : undefined;
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_set_shortcut
	private async setShortcut(shortcut: string, command: string): Promise<void> {
		if (!await this.isCustom(providerName)) return;
		const property = custom + '/' + shortcut;
		if (await this.shortcutChannel.getProperty<unknown>(property) !== undefined) await this.resetShortcutProperty(property, true);
		await this.shortcutChannel.setProperty(property, command, 's');
	}
	// xfce-shortcuts-provider.c xfce_shortcuts_provider_reset_shortcut
	private resetShortcut(name: string, shortcut: string): Promise<void> {
		return this.resetShortcutProperty('/' + name + '/custom/' + shortcut, true);
	}

	// xfwm4-settings.c xfwm_settings_initialize_shortcuts
	async initializeShortcuts(): Promise<void> {
		this.rows = xfwm4ShortcutValues.map(([feature, name]) => ({name, feature, shortcut: '', label: ''}));
	}

	// xfwm4-settings.c xfwm_settings_clear_shortcuts_view: the label column
	// keeps its text, so an accelerator removed without Clear stays visible.
	clearShortcutsView(): void {
		for (const row of this.rows) row.shortcut = '';
	}
	// xfwm4-settings.c xfwm_settings_reload_shortcut
	reloadShortcut(shortcut: string, feature: string): void {
		for (const row of this.rows) if (row.feature === feature) { row.shortcut = shortcut; row.label = shortcut; }
	}
	// xfwm4-settings.c xfwm_settings_reload_shortcuts, walking the table that
	// xfce_shortcuts_provider_get_shortcuts builds: the last accelerator of a
	// feature in GHashTable order is the one shown.
	async reloadShortcuts(): Promise<void> {
		const revision = ++this.reloadRevision;
		const properties = await this.shortcutChannel.getProperties(custom);
		if (!this.alive || revision !== this.reloadRevision) return;
		this.clearShortcutsView();
		for (const path of gHashTableKeys(Object.keys(properties))) {
			const command = properties[path];
			if (typeof command !== 'string' || !path.startsWith(custom)) continue;
			const shortcut = path.slice(custom.length + 1);
			if (shortcut && command) this.reloadShortcut(shortcut, command);
		}
		this.publishRows();
	}
	private publishRows(): void {
		if (this.alive) this.publishShortcuts(this.rows.map(row => ({...row})));
	}

	// xfce_shortcuts_provider_reset_shortcut/reset_to_defaults call the void
	// xfconf reset API. Resetting a missing custom subtree on first launch is
	// legal; other D-Bus failures must still be surfaced.
	private async resetShortcutProperty(path: string, recursive = false): Promise<void> {
		try { await this.shortcutChannel.resetProperty(path, recursive); }
		catch (error) {
			const name = error instanceof Error ? error.name : '';
			const dbusName = error && typeof error === 'object' && 'dbusName' in error ? error.dbusName : '';
			if (name !== 'org.xfce.Xfconf.Error.PropertyNotFound' &&
				dbusName !== 'org.xfce.Xfconf.Error.PropertyNotFound') throw error;
		}
	}

	// xfwm4-settings.c xfwm_settings_shortcut_clear_clicked, also the
	// GTK_RESPONSE_REJECT branch of xfwm_settings_shortcut_row_activated.
	async shortcutClearClicked(featuresToClear: readonly string[]): Promise<void> {
		for (const feature of featuresToClear) {
			const row = this.rows.find(item => item.feature === feature);
			if (!row?.shortcut) continue;
			await this.resetShortcut(providerName, row.shortcut);
			row.shortcut = '';
			row.label = '';
		}
		this.publishRows();
	}
	// xfwm4-settings.c xfwm_settings_shortcut_reset_clicked
	async shortcutResetClicked(confirmed: boolean): Promise<void> {
		if (confirmed) await this.resetToDefaults(providerName);
	}

	// xfwm4-settings.c xfwm_settings_update_treeview_on_conflict_replace:
	// gtk_tree_model_foreach stops at the first matching row. The row is
	// found before the reset, because xfconf_cache_reset emits nothing
	// itself and the reload waits for the daemon's PropertyRemoved.
	private updateTreeviewOnConflictReplace(row: ShortcutRow | undefined): void {
		if (row) { row.shortcut = ''; row.label = ''; }
	}

	// xfwm4-settings.c xfwm_settings_validate_shortcut up to the conflict
	// dialog. undefined accepts the shortcut without a dialog.
	async validateShortcut(shortcut: string, feature: string): Promise<ShortcutConflict | undefined> {
		if ([...shortcut].length === 0) return {provider: '', command: '', refused: true};
		// Raw Return and space may have activated the row.
		if (gUtf8Collate(shortcut, 'Return') === 0 || gUtf8Collate(shortcut, 'space') === 0) return {provider: '', command: '', refused: true};
		// xfce_shortcuts_provider_get_providers constructs every provider first.
		const names = stringList(await this.shortcutChannel.getProperty<unknown>('/providers'));
		if (!names) return undefined;
		for (const name of names) await this.constructProvider(name);
		let other: ShortcutConflict | undefined;
		for (const name of names) {
			if (other) break;
			if (!await this.hasShortcut(name, shortcut)) continue;
			const command = await this.getShortcut(name, shortcut);
			if (command !== undefined) other = {provider: name, command};
		}
		if (!other || other.command === feature) return undefined;
		return other;
	}

	// xfwm4-settings.c xfwm_settings_shortcut_row_activated, GTK_RESPONSE_OK
	// branch. replace is the conflict dialog's GTK_RESPONSE_ACCEPT.
	async shortcutRowActivated(feature: string, shortcut: string, replace = false): Promise<void> {
		const row = this.rows.find(item => item.feature === feature);
		if (!row) throw Error('Unknown action');
		// SHORTCUTS_SHORTCUT_COLUMN as read before the dialog ran.
		const previous = row.shortcut;
		const conflict = await this.validateShortcut(shortcut, feature);
		if (conflict?.refused) throw Error('Invalid shortcut');
		if (conflict) {
			if (!replace) throw Error('Shortcut already assigned: ' + conflict.command);
			const holder = this.rows.find(item => item.shortcut === shortcut);
			await this.resetShortcut(conflict.provider, shortcut);
			this.updateTreeviewOnConflictReplace(holder);
		}
		if (previous) await this.resetShortcut(providerName, previous);
		await this.setShortcut(shortcut, feature);
		this.publishRows();
	}
	async set(key: string, value: SettingValue): Promise<void> {
		if (key === 'theme' && typeof value === 'string') return this.themeSelectionChanged(value);
		if (key === 'title_alignment' && typeof value === 'string') return this.titleAlignmentChanged(value);
		if (key === 'button_layout' && typeof value === 'string') return this.saveButtonLayout(value);
		if (key === 'double_click_action' && typeof value === 'string') return this.doubleClickActionChanged(value);
		if (key === 'wrap_windows' && typeof value === 'boolean') return this.cbWrapWindowsToggled(value);
		// xfconf-binding.c:200-214: g_value_transform from the scale's double
		// to G_TYPE_INT truncates toward zero.
		const binding = bindings.find(item => item.key === key);
		if (binding?.signature === 'i' && typeof value === 'number') value = Math.trunc(value);
		await this.binding.set(key, value);
	}
	dispose(): void { this.finalize(); }
}
