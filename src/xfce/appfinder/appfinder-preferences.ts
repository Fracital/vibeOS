// xfce4-appfinder src/appfinder-preferences.c and appfinder-preferences.glade, 1ce6be94.
// Copyright (C) 2011 Nick Schermer <nick@xfce.org>, GPL-2.0-or-later.
// Worker half of the preferences dialog: the xfconf reads and writes the C does
// from GtkBuilder callbacks and xfconf_g_property_bind. The widget tree, the
// GtkListStore and the binding transfers live in appfinder-preferences.view.ts.
// Also holds the libxfce4ui 4.21.9 xfce_dialog_show_help_with_version I/O
// (help.rc, help URI, xfce-open lookup), LGPL-2.0-or-later, which this dialog
// is the only appfinder caller of.

import type { FileSystem, Variant, XfconfChannel, XfconfValue } from '../../vgtk/platform';
import type { XfceAppfinderActions } from './appfinder-actions';

export const defaults = {
	'/remember-category': false,
	'/always-center': true,
	'/close-on-focus-lost': false,
	'/enable-service': true,
	'/single-window': true,
	'/sort-by-frecency': false,
	'/single-click-execute': false,
	'/icon-view': false,
	'/text-beside-icons': false,
	'/item-icon-size': 2,
	'/category-icon-size': 1,
	'/hide-category-pane': true,
	'/hide-window-decorations': false,
	'/generic-names': false,
	'/disable-completion': false,
	'/last/window-height': 422,
	'/last/window-width': 580,
	'/last/pane-position': 180,
	'/last/category': '',
};

export type Preference = keyof typeof defaults;
export type Preferences = typeof defaults;
export const iconSizes = [16, 24, 32, 48, 64, 96, 128];

// The xfconf_g_property_bind calls of xfce_appfinder_preferences_init, in
// call order. type is the xfconf GType of the binding (G_TYPE_BOOLEAN 'b',
// G_TYPE_UINT 'u'); initial is the glade "active" value, or the
// gtk_combo_box_set_active value the C sets before binding.
export const boundSettings = [
	{ widget: 'remember-category', path: '/remember-category', type: 'b', initial: false },
	{ widget: 'always-center', path: '/always-center', type: 'b', initial: true },
	{ widget: 'close-on-focus-lost', path: '/close-on-focus-lost', type: 'b', initial: false },
	{ widget: 'enable-service', path: '/enable-service', type: 'b', initial: true },
	{ widget: 'single-window', path: '/single-window', type: 'b', initial: true },
	{ widget: 'sort-by-frecency', path: '/sort-by-frecency', type: 'b', initial: false },
	{ widget: 'single-click-execute', path: '/single-click-execute', type: 'b', initial: false },
	{ widget: 'icon-view', path: '/icon-view', type: 'b', initial: false },
	{ widget: 'text-beside-icons', path: '/text-beside-icons', type: 'b', initial: false },
	{ widget: 'item-icon-size', path: '/item-icon-size', type: 'u', initial: 2 },
	{ widget: 'category-icon-size', path: '/category-icon-size', type: 'u', initial: 1 },
	{ widget: 'hide-category-pane', path: '/hide-category-pane', type: 'b', initial: true },
	{ widget: 'hide-window-decorations', path: '/hide-window-decorations', type: 'b', initial: false },
	{ widget: 'generic-names', path: '/generic-names', type: 'b', initial: false },
] as const satisfies readonly { widget: string; path: Preference; type: 'b' | 'u'; initial: boolean | number }[];

// The dialog_object table of xfce_appfinder_preferences_selection_changed:
// glade object, bound GObject property type and xfconf GType.
export const actionFields = [
	{ field: 'type', object: 'i', type: 'i' },
	{ field: 'name', object: 's', type: 's' },
	{ field: 'pattern', object: 's', type: 's' },
	{ field: 'command', object: 's', type: 's' },
	{ field: 'save', object: 'b', type: 'b' },
] as const;
export type ActionField = typeof actionFields[number]['field'];

export function isBoundPath(path: string): boolean {
	return path === '/actions' || path.startsWith('/actions/') || boundSettings.some(binding => binding.path === path);
}

// xfconf_basic_gvariant_to_gvalue maps D-Bus classes to GTypes: int16 and
// int32 become G_TYPE_INT, uint16 and uint32 G_TYPE_UINT. Anything else,
// including object paths, is not a basic xfconf value.
function gtypeOf(signature: string): string | undefined {
	switch (signature) {
		case 'n': case 'i': return 'int';
		case 'q': case 'u': return 'uint';
		case 'x': return 'int64';
		case 't': return 'uint64';
		case 'y': return 'uchar';
		case 'b': return 'boolean';
		case 's': return 'string';
		case 'd': return 'double';
		case 'av': return 'array';
		case 'as': return 'strv';
	}
	return undefined;
}

// g_value_transform from an xfconf value to a bound object property type
// (gobject/gvaluetransform.c, GLib 2.86): numeric types convert by C cast,
// booleans test != 0 (not from double), strings print with %d, %u or %f
// and TRUE/FALSE. Nothing converts from a string or an array.
export function gvalueTransform(value: Variant, target: 'b' | 'i' | 'u' | 's'): boolean | number | string | undefined {
	const gtype = gtypeOf(value.signature);
	const raw = value.value;
	if (gtype === undefined || gtype === 'array' || gtype === 'strv') return undefined;
	if (gtype === 'string') return target === 's' && typeof raw === 'string' ? raw : undefined;
	if (gtype === 'boolean') {
		const bool = Boolean(raw);
		if (target === 'b') return bool;
		if (target === 's') return bool ? 'TRUE' : 'FALSE';
		return bool ? 1 : 0;
	}
	if (typeof raw !== 'number' && typeof raw !== 'bigint') return undefined;
	if (gtype === 'double') {
		const number = Number(raw);
		if (target === 'b') return undefined;
		if (target === 's') return number.toFixed(6);
		return target === 'i' ? Math.trunc(number) | 0 : Math.trunc(number) >>> 0;
	}
	const integer = BigInt(raw);
	if (target === 'b') return integer !== 0n;
	if (target === 's') return integer.toString();
	return target === 'i' ? Number(BigInt.asIntN(32, integer)) : Number(BigInt.asUintN(32, integer));
}

export class XfceAppfinderPreferences {
	readonly values: Preferences = { ...defaults };
	private propertyWatchId = 0;

	constructor(readonly channel: XfconfChannel, private readonly onChange: (path: Preference) => void) {}

	async init(): Promise<void> {
		await this.channel.prefetch('/');
		for (const path of Object.keys(defaults) as Preference[]) this.assign(path, this.channel.getCached(path));
		this.propertyWatchId = this.channel.connect('property-changed', (_, path, value) => {
			if (!Object.hasOwn(defaults, path)) return;
			this.assign(path as Preference, value);
			this.onChange(path as Preference);
		});
	}

	private assign(path: Preference, value: XfconfValue | undefined): void {
		const fallback = defaults[path];
		if (typeof value !== typeof fallback) value = fallback;
		if (path === '/item-icon-size' || path === '/category-icon-size') {
			if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= iconSizes.length) value = fallback;
		}
		Object.assign(this.values, { [path]: value });
	}

	async set(path: Preference, value: XfconfValue): Promise<void> {
		if (typeof value !== typeof defaults[path]) throw new Error('Invalid appfinder preference: ' + path);
		const signature = path === '/item-icon-size' || path === '/category-icon-size' ? 'u' : undefined;
		await this.channel.setProperty(path, value, signature);
		this.assign(path, value);
	}

	// The properties the dialog reads synchronously from the xfconf cache in
	// C: every bound setting, /actions and the five fields of each action ID.
	async snapshot(): Promise<Record<string, Variant>> {
		const properties: Record<string, Variant> = {};
		const read = async (path: string) => {
			const value = await this.channel.getPropertyVariant(path);
			if (value !== undefined) properties[path] = value;
		};
		for (const binding of boundSettings) await read(binding.path);
		await read('/actions');
		for (const path of actionFieldPaths(properties['/actions'])) await read(path);
		return properties;
	}

	async actionFieldValues(ids: Variant | undefined): Promise<Record<string, Variant | null>> {
		const properties: Record<string, Variant | null> = {};
		for (const path of actionFieldPaths(ids)) properties[path] = await this.channel.getPropertyVariant(path) ?? null;
		return properties;
	}

	// xfce_appfinder_preferences_action_save: G_TYPE_INT array members.
	async actionSave(ids: number[]): Promise<void> {
		await this.channel.setProperty('/actions', ids, 'av', 'i');
	}

	// xfce_appfinder_preferences_action_add, the part before the store append:
	// the ID comes from the actions object only, not from the dialog store.
	async actionAdd(actions: XfceAppfinderActions): Promise<number> {
		const id = actions.getUniqueId();
		await this.channel.resetProperty('/actions/action-' + id, true);
		return id;
	}

	// xfce_appfinder_preferences_action_remove after the store removal; the
	// caller then saves the store IDs with the dialog watch blocked.
	async actionRemove(id: number): Promise<void> {
		await this.channel.resetProperty('/actions/action-' + id, true);
	}

	// xfconf_g_property_object_notify for one selection_changed binding.
	async actionChanged(id: number, field: string, value: XfconfValue): Promise<void> {
		const binding = actionFields.find(entry => entry.field === field);
		if (!binding || !Number.isInteger(id)) return;
		if (binding.type === 'i' ? !Number.isInteger(value) : typeof value !== (binding.type === 's' ? 'string' : 'boolean')) return;
		await this.channel.setProperty('/actions/action-' + id + '/' + field, value, binding.type);
	}

	dispose(): void {
		if (this.propertyWatchId) this.channel.disconnect(this.propertyWatchId);
	}
}

// g_value_get_int on a non-int array member returns 0 with a critical.
export function actionIds(value: Variant | undefined): number[] {
	if (value?.signature !== 'av' || !Array.isArray(value.value)) return [];
	return (value.value as Variant[]).map(item => gtypeOf(item?.signature) === 'int' && typeof item.value === 'number' ? item.value : 0);
}

function actionFieldPaths(ids: Variant | undefined): string[] {
	const paths: string[] = [];
	for (const id of new Set(actionIds(ids))) {
		for (const { field } of actionFields) paths.push('/actions/action-' + id + '/' + field);
	}
	return paths;
}

// libxfce4ui xfce_dialog_show_help_with_version. MANUAL_WEBSITE is the meson
// default (manual-website is empty in build-libxfce4ui-4.21.9), version is
// libxfce4util 4.21.0 VERSION_SHORT, and the locale is LC_MESSAGES without
// its codeset. musl, which the wasm build links, falls back to C.UTF-8.
export const manualWebsite = 'https://docs.xfce.org/help.php';
export const xfceVersionString = '4.21';

export function helpLocale(env: Record<string, string | undefined>): string {
	const name = env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C.UTF-8';
	const locale = name === 'POSIX' ? 'C' : name;
	return locale.split('.')[0];
}

export function helpUri(env: Record<string, string | undefined>, component?: string, page?: string, offset?: string): string {
	let uri = manualWebsite + '?version=' + xfceVersionString + '&locale=' + helpLocale(env);
	if (component !== undefined) uri += '&component=' + component;
	if (page !== undefined) uri += '&page=' + page;
	if (offset !== undefined) uri += '&offset=' + offset;
	return uri;
}

// libxfce4util xfce-rc-simple.c. Comments and blank lines are not kept, and a
// file's current group stays at its last [section] after parsing, which is
// where xfce_rc_read_bool_entry and xfce_rc_write_bool_entry look when no
// group is set.
interface RcEntry { key: string; value: string; locales: [string, string][] }
interface RcGroup { name: string | null; entries: RcEntry[] }
interface RcFile { groups: RcGroup[]; current: RcGroup }

function rcUnescape(value: string): string {
	let out = '';
	for (let i = 0; i < value.length; i++) {
		if (value[i] !== '\\' || i + 1 >= value.length) {
			out += value[i];
			continue;
		}
		const next = value[++i];
		out += next === ' ' ? ' ' : next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next === '\\' ? '\\' : '\\' + next;
	}
	return out;
}

function rcEscape(value: string): string {
	let out = '';
	let i = 0;
	for (; value[i] === ' '; i++) out += '\\ ';
	for (; i < value.length; i++) {
		const char = value[i];
		if (char === ' ') out += /^[ \t\n\v\f\r]*$/.test(value.slice(i + 1)) ? '\\ ' : ' ';
		else if (char === '\n') out += '\\n';
		else if (char === '\t') out += '\\t';
		else if (char === '\r') out += '\\r';
		else if (char === '\\') out += '\\\\';
		else out += char;
	}
	return out;
}

export function rcParse(text: string): RcFile {
	const root: RcGroup = { name: null, entries: [] };
	const file: RcFile = { groups: [root], current: root };
	for (const raw of text.split('\n')) {
		const line = raw.replace(/^[ \t\n\v\f\r]+/, '');
		if (line === '' || line[0] === '#') continue;
		if (line[0] === '[') {
			const end = line.lastIndexOf(']');
			if (end < 0) continue;
			const name = line.slice(1, end);
			let group = file.groups.find(other => other.name === name);
			if (!group) file.groups.push(group = { name, entries: [] });
			file.current = group;
			continue;
		}
		const equals = line.indexOf('=', 1);
		if (equals < 0) continue;
		let key = line.slice(0, equals).replace(/[ \t\n\v\f\r]+$/, '');
		if (key === '') continue;
		let locale: string | undefined;
		if (key.endsWith(']')) {
			const open = key.lastIndexOf('[');
			if (open <= 0) continue;
			locale = key.slice(open + 1, -1);
			key = key.slice(0, open);
			if (key === '' || locale === '') continue;
		}
		let value = line.slice(equals + 1).replace(/^[ \t\n\v\f\r]+/, '');
		while (value.length && ((/[ \t\n\v\f\r]/.test(value[value.length - 1]) && value[value.length - 2] !== '\\') || value[value.length - 1] === '\r')) value = value.slice(0, -1);
		value = rcUnescape(value);
		let entry = file.current.entries.find(other => other.key === key);
		if (!entry) file.current.entries.push(entry = { key, value, locales: [] });
		else if (locale === undefined) entry.value = value;
		if (locale !== undefined) {
			const existing = entry.locales.find(([name]) => name === locale);
			if (existing) existing[1] = value;
			else entry.locales.push([locale, value]);
		}
	}
	return file;
}

export function rcSerialize(file: RcFile): string {
	let out = '';
	for (const group of file.groups) {
		if (!group.entries.length) continue;
		if (group.name !== null) out += '[' + group.name + ']\n';
		for (const entry of group.entries) {
			out += entry.key + '=' + rcEscape(entry.value) + '\n';
			for (const [locale, value] of entry.locales) out += entry.key + '[' + locale + ']=' + rcEscape(value) + '\n';
		}
		out += '\n';
	}
	return out;
}

function rcBool(value: string | undefined, fallback: boolean): boolean {
	if (value === undefined) return fallback;
	const lower = value.toLowerCase();
	return lower === 'true' || lower === 'on' || lower === 'yes';
}

export class XfceHelpRc {
	constructor(private readonly fs: Pick<FileSystem, 'readFile' | 'writeFileAtomic' | 'mkdir'>, private readonly env: Record<string, string | undefined>) {}

	// xfce_resource_save_location (XFCE_RESOURCE_CONFIG, "xfce4/help.rc", FALSE)
	get userPath(): string {
		return (this.env.XDG_CONFIG_HOME || (this.env.HOME ?? '') + '/.config') + '/xfce4/help.rc';
	}

	private async read(path: string): Promise<RcFile | undefined> {
		try {
			return rcParse(new TextDecoder().decode(await this.fs.readFile(path)));
		} catch {
			return undefined;
		}
	}

	// _xfce_rc_config_new: the user file is consulted first, then
	// XDG_CONFIG_DIRS in order; each file answers from its current group.
	async autoOnline(): Promise<boolean> {
		const dirs = (this.env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(dir => dir !== '');
		const paths = [this.userPath, ...dirs.map(dir => dir + '/xfce4/help.rc').filter(path => path !== this.userPath)];
		for (const path of paths) {
			const value = (await this.read(path))?.current.entries.find(entry => entry.key === 'auto-online')?.value;
			if (value !== undefined) return rcBool(value, false);
		}
		return false;
	}

	// xfce_dialog_show_help_auto_toggled: a read-write rc is dirty after
	// any write, so close always rewrites the user file.
	async setAutoOnline(active: boolean): Promise<void> {
		const path = this.userPath;
		const file = await this.read(path) ?? rcParse('');
		const entry = file.current.entries.find(other => other.key === 'auto-online');
		if (entry) entry.value = active ? 'true' : 'false';
		else file.current.entries.push({ key: 'auto-online', value: active ? 'true' : 'false', locales: [] });
		await this.fs.mkdir(path.slice(0, path.lastIndexOf('/')), true);
		await this.fs.writeFileAtomic(path, new TextEncoder().encode(rcSerialize(file)));
	}
}

// g_find_program_in_path for a bare program name: PATH entries in order,
// "/bin:/usr/bin:." when PATH is unset, executable and not a directory.
export async function findProgramInPath(fs: Pick<FileSystem, 'stat'>, env: Record<string, string | undefined>, program: string, cwd = '/'): Promise<string | undefined> {
	for (let dir of (env.PATH ?? '/bin:/usr/bin:.').split(':')) {
		if (dir === '') dir = '.';
		let candidate = dir + '/' + program;
		if (!candidate.startsWith('/')) candidate = cwd.replace(/\/$/, '') + '/' + candidate;
		try {
			const info = await fs.stat(candidate);
			const executable = info.executable ?? (info.mode !== undefined && (info.mode & 0o111) !== 0);
			if (executable && !info.directory) return candidate;
		} catch { /* not in this directory */ }
	}
	return undefined;
}
