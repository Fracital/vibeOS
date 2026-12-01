// libxfce4ui 4.21 libxfce4ui/xfce-icon-chooser-model.c (LGPL-2.0-or-later)
// and the GTK 3.24 gtk/gtkicontheme.c parts it calls: gtk_icon_theme_list_icons
// (insert_theme, load_themes, theme_subdir_load, scan_directory,
// add_unthemed_icon) and gtk_icon_theme_lookup_icon at 48 px for the
// symlink check. Worker side: reads the guest icon theme directories and
// returns plain items for XfceIconChooserDialog.setModel in the view.
import type { FileInfo, FileSystem } from '../../platform/types';

// the GKeyFile groups and keys of an index.theme (as platform/guestIcons.ts
// reads them); kept here so the worker imports this module alone
function ini(text: string): Map<string, Map<string, string>> {
	const result = new Map<string, Map<string, string>>();
	let section: Map<string, string> | undefined;
	for (const line of text.split(/\r?\n/)) {
		const value = line.trim();
		if (!value || value.startsWith('#')) continue;
		const header = /^\[([^\]]+)\]$/.exec(value);
		if (header) { section = result.get(header[1]) ?? new Map(); result.set(header[1], section); continue; }
		const at = line.indexOf('=');
		if (at > 0) section?.set(line.slice(0, at).trim(), line.slice(at + 1));
	}
	return result;
}

// XfceIconChooserContext (xfce-icon-chooser-model.h)
export const XFCE_ICON_CHOOSER_CONTEXT_ACTIONS = 0, XFCE_ICON_CHOOSER_CONTEXT_ANIMATIONS = 1, XFCE_ICON_CHOOSER_CONTEXT_APPLICATIONS = 2,
	XFCE_ICON_CHOOSER_CONTEXT_CATEGORIES = 3, XFCE_ICON_CHOOSER_CONTEXT_DEVICES = 4, XFCE_ICON_CHOOSER_CONTEXT_EMBLEMS = 5,
	XFCE_ICON_CHOOSER_CONTEXT_EMOTES = 6, XFCE_ICON_CHOOSER_CONTEXT_MIME_TYPES = 7, XFCE_ICON_CHOOSER_CONTEXT_PLACES = 8,
	XFCE_ICON_CHOOSER_CONTEXT_STATUS = 9, XFCE_ICON_CHOOSER_CONTEXT_STOCK = 10, XFCE_ICON_CHOOSER_CONTEXT_OTHER = 11,
	XFCE_ICON_CHOOSER_CONTEXT_ALL = XFCE_ICON_CHOOSER_CONTEXT_OTHER + 2, XFCE_ICON_CHOOSER_CONTEXT_FILE = XFCE_ICON_CHOOSER_CONTEXT_OTHER + 4,
	XFCE_ICON_CHOOSER_CONTEXT_NO_ICON = XFCE_ICON_CHOOSER_CONTEXT_OTHER + 6;
// CONTEXT_NAMES: the index.theme Context values, in XfceIconChooserContext order
export const XFCE_ICON_CHOOSER_CONTEXT_NAMES = ['Actions', 'Animations', 'Applications', 'Categories', 'Devices', 'Emblems', 'Emotes', 'MimeTypes', 'Places', 'Status', 'Stock'] as const;

// XfceIconChooserModelItem without the GtkIconInfo
export interface IconChooserItem { iconName: string; context: number; otherNames?: string[] }

// IconSuffix (gtkicontheme.c)
const SUFFIX_XPM = 1, SUFFIX_SVG = 2, SUFFIX_PNG = 4, SUFFIX_SYMBOLIC_PNG = 16;
type DirType = 'Fixed' | 'Scalable' | 'Threshold';
interface ThemeDir { type: DirType; context?: string; size: number; minSize: number; maxSize: number; threshold: number; scale: number; dir: string; icons: Map<string, number> }
interface Theme { name: string; dirs: ThemeDir[] }
export interface IconThemeIndex { themes: Theme[]; unthemed: Map<string, { svg?: string; noSvg?: string }> }

// suffix_from_name and strip_suffix
function suffixFromName(name: string): number {
	if (name.endsWith('.symbolic.png')) return SUFFIX_SYMBOLIC_PNG;
	if (name.endsWith('.png')) return SUFFIX_PNG;
	if (name.endsWith('.svg')) return SUFFIX_SVG;
	if (name.endsWith('.xpm')) return SUFFIX_XPM;
	return 0;
}
function stripSuffix(name: string): string {
	if (name.endsWith('.symbolic.png')) return name.slice(0, -13);
	const dot = name.lastIndexOf('.');
	return dot < 0 ? name : name.slice(0, dot);
}
// best_suffix
function bestSuffix(suffix: number, allowSvg: boolean): number {
	if (suffix & SUFFIX_SYMBOLIC_PNG) return SUFFIX_SYMBOLIC_PNG;
	if (suffix & SUFFIX_PNG) return SUFFIX_PNG;
	if (allowSvg && suffix & SUFFIX_SVG) return SUFFIX_SVG;
	if (suffix & SUFFIX_XPM) return SUFFIX_XPM;
	return 0;
}
const suffixString: Record<number, string> = { [SUFFIX_XPM]: '.xpm', [SUFFIX_SVG]: '.svg', [SUFFIX_PNG]: '.png', [SUFFIX_SYMBOLIC_PNG]: '.symbolic.png' };
const list = (value: string | undefined) => (value ?? '').split(',').map(v => v.trim()).filter(Boolean);
const safeName = (name: string) => !!name && !/[\/\\\0]/.test(name) && name !== '.' && name !== '..';

async function isDirectory(fs: FileSystem, path: string): Promise<boolean> {
	try { return (await fs.stat(path)).directory; } catch { return false; }
}
async function readDir(fs: FileSystem, path: string): Promise<string[] | undefined> {
	try { return await fs.readDir(path); } catch { return undefined; }
}

// load_themes: the current theme, then Adwaita, gnome and hicolor, each
// inserted with its Inherits chain; then the unthemed icons of each search
// path. An icon-theme.cache lists the same names as the directory, so the
// directories are scanned. The hicolor builtin index is not carried.
export async function loadIconThemeIndex(fs: FileSystem, searchPath: readonly string[], currentTheme: string | undefined): Promise<IconThemeIndex> {
	const themes: Theme[] = [];
	// priv->dir_mtimes, newest first: every inserted theme's search path
	// entries, which theme_subdir_load scans for each subdirectory
	const dirMtimes: { dir: string; exists: boolean }[] = [];
	const scans = new Map<string, Promise<Map<string, number> | undefined>>();
	// scan_directory
	const scan = (path: string) => {
		let pending = scans.get(path);
		if (!pending) {
			pending = (async () => {
				const names = await readDir(fs, path);
				if (!names) return undefined;
				const icons = new Map<string, number>();
				for (const name of names) {
					const suffix = suffixFromName(name);
					if (!suffix) continue;
					const base = stripSuffix(name);
					icons.set(base, (icons.get(base) ?? 0) | suffix);
				}
				return icons;
			})();
			scans.set(path, pending);
		}
		return pending;
	};
	const insertTheme = async (name: string): Promise<void> => {
		if (!safeName(name) || themes.some(theme => theme.name === name)) return;
		for (const root of searchPath) {
			const path = root + '/' + name;
			dirMtimes.unshift({ dir: path, exists: await isDirectory(fs, path) });
		}
		let file: Map<string, Map<string, string>> | undefined;
		for (const root of searchPath) {
			try { file = ini(new TextDecoder().decode(await fs.readFile(root + '/' + name + '/index.theme'))); break; } catch { /* next search path */ }
		}
		if (!file) return;
		const theme: Theme = { name, dirs: [] };
		themes.push(theme);
		const header = file.get('Icon Theme');
		const dirs = list(header?.get('Directories'));
		if (!dirs.length) { themes.splice(themes.indexOf(theme), 1); return; }
		for (const subdir of [...dirs, ...list(header?.get('ScaledDirectories'))]) {
			// theme_subdir_load
			const section = file.get(subdir);
			const size = Number(section?.get('Size'));
			if (!section || !Number.isInteger(size) || subdir.startsWith('/') || subdir.split('/').some(part => !safeName(part))) continue;
			const typeString = section.get('Type');
			const type: DirType = typeString === 'Fixed' || typeString === 'Scalable' ? typeString : 'Threshold';
			const integer = (key: string, fallback: number) => section.has(key) ? Math.trunc(Number(section.get(key))) || 0 : fallback;
			const common = { type, context: section.get('Context'), size, minSize: integer('MinSize', size), maxSize: integer('MaxSize', size), threshold: integer('Threshold', 2), scale: integer('Scale', 1) };
			for (const mtime of [...dirMtimes]) {
				if (!mtime.exists) continue;
				const dir = mtime.dir + '/' + subdir;
				const icons = await scan(dir);
				if (icons?.size) theme.dirs.push({ ...common, dir, icons });
			}
		}
		for (const parent of list(header?.get('Inherits'))) await insertTheme(parent);
	};
	if (currentTheme) await insertTheme(currentTheme);
	for (const name of ['Adwaita', 'gnome', 'hicolor']) await insertTheme(name);
	const unthemed = new Map<string, { svg?: string; noSvg?: string }>();
	for (const dir of searchPath) {
		if (!await isDirectory(fs, dir)) continue;
		const names = await readDir(fs, dir) ?? [];
		if (names.includes('icon-theme.cache')) continue;
		// add_unthemed_icon
		for (const file of names) {
			const suffix = suffixFromName(file);
			if (!suffix) continue;
			const path = dir + '/' + file, base = stripSuffix(file), entry = unthemed.get(base);
			if (!entry) unthemed.set(base, suffix === SUFFIX_SVG ? { svg: path } : { noSvg: path });
			else if (suffix === SUFFIX_SVG) entry.svg ??= path;
			else if (!entry.noSvg || suffix > suffixFromName(entry.noSvg)) entry.noSvg = path;
		}
	}
	return { themes, unthemed };
}

// gtk_icon_theme_list_icons: NULL context lists every directory and the
// unthemed icons; a context no directory names lists nothing
export function listIcons(index: IconThemeIndex, context?: string): string[] {
	const icons = new Set<string>();
	for (const theme of index.themes) for (const dir of theme.dirs) if (context === undefined || dir.context === context) for (const name of dir.icons.keys()) icons.add(name);
	if (context === undefined) for (const name of index.unthemed.keys()) icons.add(name);
	return [...icons];
}

// theme_dir_size_difference
function sizeDifference(dir: ThemeDir, size: number, scale: number): number {
	const scaled = size * scale;
	if (dir.type === 'Fixed') return Math.abs(scaled - dir.size * dir.scale);
	if (dir.type === 'Scalable') {
		if (scaled < dir.minSize * dir.scale) return dir.minSize * dir.scale - scaled;
		if (size > dir.maxSize * dir.scale) return scaled - dir.maxSize * dir.scale;
		return 0;
	}
	const min = (dir.size - dir.threshold) * dir.scale, max = (dir.size + dir.threshold) * dir.scale;
	if (scaled < min) return min - scaled;
	if (scaled > max) return scaled - max;
	return 0;
}
// compare_dir_matches
function compareDirMatches(a: ThemeDir, da: number, b: ThemeDir, db: number, size: number, scale: number): boolean {
	if (da === 0) { if (db !== 0) return true; }
	else {
		if (a.size >= size && b.size < size) return true;
		if (a.size < size && b.size >= size) return false;
		if (da < db) return true;
		if (da > db) return false;
	}
	if (a.scale === scale && b.scale !== scale) return true;
	if (a.scale !== scale && b.scale === scale) return false;
	if (a.type !== 'Scalable' && b.type === 'Scalable') return true;
	if (a.type === 'Scalable' && b.type !== 'Scalable') return false;
	return Math.abs(size * scale - a.size * a.scale) <= Math.abs(size * scale - b.size * b.scale);
}
// choose_icon for one name without flags: theme_lookup_icon in theme order
// (SVG allowed, no builtin icons), then the unthemed icon
export function lookupIconFilename(index: IconThemeIndex, name: string, size: number, scale = 1): string | undefined {
	for (const theme of index.themes) {
		let min: ThemeDir | undefined, minDifference = 0;
		for (const dir of theme.dirs) {
			if (!bestSuffix(dir.icons.get(name) ?? 0, true)) continue;
			const difference = sizeDifference(dir, size, scale);
			if (!min || compareDirMatches(dir, difference, min, minDifference, size, scale)) { min = dir; minDifference = difference; }
		}
		if (min) return min.dir + '/' + name + suffixString[bestSuffix(min.icons.get(name)!, true)];
	}
	const unthemed = index.unthemed.get(name);
	return unthemed?.svg ?? unthemed?.noSvg;
}

// icon_name_is_symbolic
function iconNameIsSymbolic(name: string): boolean {
	return name.endsWith('-symbolic') || name.endsWith('-symbolic-ltr') || name.endsWith('-symbolic-rtl') || name.endsWith('.symbolic');
}
const isSymlink = (info: FileInfo | undefined) => info?.symlink === true || info?.kind === 'symbolic-link';
async function eachLimited<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) await run(items[next++]); }));
}

// xfce_icon_chooser_model_icon_theme_changed: the sorted items, symlinked
// icons merged into their target as other names
export async function xfceIconChooserModelLoad(fs: FileSystem, searchPath: readonly string[], iconTheme: string | undefined): Promise<IconChooserItem[]> {
	const index = await loadIconThemeIndex(fs, searchPath, iconTheme);
	const items = new Map<string, IconChooserItem>();
	const symlinkItems = new Map<string, IconChooserItem & { filename: string }>();
	const names = listIcons(index).filter(name => !iconNameIsSymbolic(name));
	await eachLimited(names, 32, async name => {
		const filename = lookupIconFilename(index, name, 48);
		if (filename && fs.lstat) {
			let info: FileInfo | undefined;
			try { info = await fs.lstat(filename); } catch { info = undefined; }
			if (isSymlink(info)) { symlinkItems.set(name, { iconName: name, context: XFCE_ICON_CHOOSER_CONTEXT_OTHER, filename }); return; }
		}
		items.set(name, { iconName: name, context: XFCE_ICON_CHOOSER_CONTEXT_OTHER });
	});
	XFCE_ICON_CHOOSER_CONTEXT_NAMES.forEach((context, value) => {
		for (const name of listIcons(index, context)) {
			if (iconNameIsSymbolic(name)) continue;
			const item = items.get(name) ?? symlinkItems.get(name);
			if (item) item.context = value;
		}
	});
	// xfce_icon_chooser_model_merge_symlinks; GLib hash order is arbitrary,
	// so merge in name order
	for (const symlink of [...symlinkItems.values()].sort((a, b) => compare(a.iconName, b.iconName))) {
		let target: string;
		try { target = fs.readlink ? await fs.readlink(symlink.filename) : ''; } catch { continue; }
		if (!target) continue;
		if (target.startsWith('/') || target.startsWith('../')) target = target.slice(target.lastIndexOf('/') + 1);
		const dot = target.lastIndexOf('.');
		if (dot < 0) continue;
		const item = items.get(target.slice(0, dot));
		if (!item) continue;
		(item.otherNames ??= []).push(symlink.iconName);
		if (item.context === XFCE_ICON_CHOOSER_CONTEXT_OTHER) item.context = symlink.context;
	}
	return [...items.values()].sort((a, b) => compare(a.iconName, b.iconName));
}
// g_utf8_collate under the session's C.UTF-8 locale: code point order
function compare(a: string, b: string): number {
	const x = [...a], y = [...b];
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
		if (d) return d;
	}
	return x.length - y.length;
}

// xfce_icon_chooser_model_get_for_icon_theme: one model per icon theme,
// dropped when the theme changes ("changed" reloads it)
const models = new Map<string, Promise<IconChooserItem[]>>();
export function xfceIconChooserModelGetForIconTheme(fs: FileSystem, searchPath: readonly string[], iconTheme: string | undefined): Promise<IconChooserItem[]> {
	const key = JSON.stringify([searchPath, iconTheme ?? null]);
	let model = models.get(key);
	if (!model) {
		model = xfceIconChooserModelLoad(fs, searchPath, iconTheme);
		models.set(key, model);
		model.catch(() => models.delete(key));
	}
	return model;
}
export function xfceIconChooserModelThemeChanged(): void { models.clear(); }
