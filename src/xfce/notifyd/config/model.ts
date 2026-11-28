// xfce4-notifyd-config/main.c, upstream 9031cd94.
// Copyright (c) 2008-2011,2023 Brian Tarricone; GPL-2.0-only, see ../COPYING.
// Property binding, theme enumeration, known applications, and preview.
import type { FileSystem, Bus, DesktopEntry } from '../../../vgtk/platform/types.ts';
import {
	knownApplicationsProp, mutedApplicationsProp, deniedCriticalNotificationsProp,
	excludedFromLogApplicationsProp, displayFields, showOn, positions, datetimeFormats,
	logLevels, logLevelApps, type SettingsChannel,
} from '../xfce-notify-common.ts';

type Value = string | number | boolean;
interface Binding {
	signature: 'b' | 's' | 'u' | 'i' | 'd';
	fallback: Value;
	choices?: readonly string[];
	range?: readonly [number, number];
}
export const bindings = {
	'/notification-display-fields': { signature: 's', fallback: 'full', choices: displayFields },
	'/do-not-disturb': { signature: 'b', fallback: false },
	'/gauge-ignores-dnd': { signature: 'b', fallback: true },
	'/show-notifications-on': { signature: 's', fallback: 'active-monitor', choices: showOn },
	'/mute-sounds': { signature: 'b', fallback: false },
	'/theme': { signature: 's', fallback: 'Default' },
	'/notify-location': { signature: 's', fallback: 'top-right', choices: positions },
	'/min-width-enabled': { signature: 'b', fallback: false },
	'/min-width': { signature: 'u', fallback: 150, range: [1, 1000] },
	'/initial-opacity': { signature: 'd', fallback: 0.9, range: [0, 1.01] },
	'/expire-timeout-enabled': { signature: 'b', fallback: true },
	'/expire-timeout': { signature: 'i', fallback: 10, range: [1, 480] },
	'/expire-timeout-allow-override': { signature: 'b', fallback: true },
	'/do-fadeout': { signature: 'b', fallback: true },
	'/do-slideout': { signature: 'b', fallback: false },
	'/show-text-with-gauge': { signature: 'b', fallback: false },
	'/date-time-format': { signature: 's', fallback: 'locale-default', choices: datetimeFormats },
	'/date-time-custom-format': { signature: 's', fallback: '%a %H:%M:%S' },
	'/notification-log': { signature: 'b', fallback: false },
	'/log-level': { signature: 's', fallback: 'not-fully-shown', choices: logLevels },
	'/log-level-apps': { signature: 's', fallback: 'all', choices: logLevelApps },
	'/log-max-size-enabled': { signature: 'b', fallback: true },
	'/log-max-size': { signature: 'u', fallback: 1000, range: [1, 100000] },
} satisfies Record<string, Binding>;
export type ConfigProperty = keyof typeof bindings;
export type ConfigValues = Record<ConfigProperty, Value>;
export const configProperties = Object.keys(bindings) as ConfigProperty[];

function bindingValue(binding: Binding, value: unknown): Value {
	// xfconf_g_property_bind transforms a number into the bound string, and
	// an id missing from a GtkComboBoxText leaves it with no active row; the
	// view shows such a value as an empty combo, as GTK does.
	if (binding.choices && typeof value === 'number' && Number.isFinite(value)) return String(value);
	if (typeof value !== typeof binding.fallback) return binding.fallback;
	if (typeof value === 'number' && !Number.isFinite(value)) return binding.fallback;
	return value as Value;
}

export async function readConfig(channel: SettingsChannel): Promise<ConfigValues> {
	const entries = await Promise.all(configProperties.map(async path => [path, bindingValue(bindings[path], await channel.getProperty(path))] as const));
	const values = Object.fromEntries(entries) as ConfigValues;
	if (values['/date-time-custom-format'] === '') values['/date-time-custom-format'] = '%a %H:%M:%S';
	return values;
}

// Effective GtkAdjustment ranges. adjustment2 has upper 1.01 and page size
// 0.01, so the opacity slider stops at 1.0.
const clampRanges: [ConfigProperty, number, number][] = [
	['/min-width', 1, 1000], ['/initial-opacity', 0, 1], ['/expire-timeout', 1, 480], ['/log-max-size', 1, 100000],
];

// xfce4_notifyd_config_setup_dialog stores these in xfconf before the dialog
// shows: a combo left without an active id gets the enum default, the empty
// custom date entry gets DATETIME_CUSTOM_FORMAT_DEFAULT, and a spin button or
// scale clamps an out-of-range value, whose notify::value the binding saves.
// Other clients (the daemon, xfconf-query) see the rewritten values.
export async function normalizeConfig(channel: SettingsChannel): Promise<void> {
	for (const path of ['/notification-display-fields', '/show-notifications-on', '/date-time-format'] as const) {
		if (!(await channel.hasProperty(path))) continue;
		const binding: Binding = bindings[path];
		const value = await channel.getProperty(path);
		if (typeof value !== 'string' || !binding.choices?.includes(value)) await channel.setProperty(path, binding.fallback as string, 's');
	}
	for (const [path, lower, upper] of clampRanges) {
		if (!(await channel.hasProperty(path))) continue;
		const value = await channel.getProperty(path);
		if (typeof value !== 'number' || !Number.isFinite(value)) continue;
		const clamped = Math.min(upper, Math.max(lower, value));
		if (clamped !== value) await channel.setProperty(path, clamped, bindings[path].signature);
	}
	const custom = await channel.getProperty('/date-time-custom-format');
	if (custom == null || custom === '') await channel.setProperty('/date-time-custom-format', '%a %H:%M:%S', 's');
}

export async function writeConfig(channel: SettingsChannel, path: string, value: unknown): Promise<void> {
	if (!Object.hasOwn(bindings, path)) throw Error('Unknown notification setting: ' + path);
	const binding: Binding = bindings[path as ConfigProperty];
	if (typeof value !== typeof binding.fallback ||
		(typeof value === 'string' && binding.choices && !binding.choices.includes(value)) ||
		(typeof value === 'number' && (!Number.isFinite(value) ||
			(binding.signature !== 'd' && !Number.isInteger(value)) ||
			(binding.range && (value < binding.range[0] || value > binding.range[1]))))) {
		throw Error('Invalid value for ' + path);
	}
	await channel.setProperty(path, value as Value, binding.signature);
}

export function sensitivity(values: ConfigValues) {
	return {
		showDndInfo: values['/do-not-disturb'] === true,
		minWidth: values['/min-width-enabled'] === true,
		expireTimeout: values['/expire-timeout-enabled'] === true,
		customDateTime: values['/date-time-format'] === 'custom',
		logLevel: values['/notification-log'] === true,
		logMaxSize: values['/log-max-size-enabled'] === true,
	};
}

// g_ascii_strcasecmp over the UTF-8 bytes.
function asciiCaseCompare(a: string, b: string): number {
	const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
	const fold = (c: number) => c >= 0x41 && c <= 0x5a ? c + 0x20 : c;
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		const d = fold(x[i]) - fold(y[i]);
		if (d) return d;
	}
	return x.length - y.length;
}

// xfce4_notifyd_config_setup_theme_combo: ~/.themes, then
// xfce_resource_lookup_all (XFCE_RESOURCE_DATA, "themes/"). Only
// xfce-notify-4.0/gtk.css counts; the config never looks at gtk-3.0 or
// gtk-3.20. list_store_add_themes_in_dir does not sort: each new theme is
// appended when the previous directory entry's gtk.css path compares lower,
// otherwise prepended, so the order follows the guest readdir order.
export async function listThemes(fs: FileSystem, env: Readonly<Record<string, string>>): Promise<string[]> {
	const home = env.HOME ?? '';
	const dataHome = env.XDG_DATA_HOME || (home ? home + '/.local/share' : '');
	const roots = [...new Set([
		home && home + '/.themes',
		dataHome && dataHome + '/themes',
		...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(p => p.startsWith('/')).map(p => p + '/themes'),
	].filter(p => p.startsWith('/')))];
	const seen = new Set<string>(), themes: string[] = [];
	for (const root of roots) {
		let files: string[];
		try { files = await fs.readDir(root); } catch { continue; }
		let previous: string | null = null;
		for (const name of files) {
			if (!name || name === '.' || name === '..' || name.includes('/') || seen.has(name)) continue;
			const filename = root + '/' + name + '/xfce-notify-4.0/gtk.css';
			let regular = false;
			try {
				const info = await fs.stat(filename);
				regular = !info.directory && (info.kind === undefined || info.kind === 'regular');
			} catch { /* not a notification theme */ }
			if (regular) {
				if (previous !== null && asciiCaseCompare(previous, filename) >= 0) themes.unshift(name);
				else themes.push(name);
				seen.add(name);
			}
			previous = filename;
		}
	}
	return themes;
}

// xfce4_notifyd_config_theme_changed: an unset /theme means "Default". A
// theme that is listed is selected and previewed; an unlisted one is
// appended for the rest of the dialog's life and selected without preview.
export function themeChanged(themes: readonly string[], value: unknown): { themes: string[]; preview: boolean } {
	const theme = typeof value === 'string' ? value : 'Default';
	if (themes.includes(theme)) return { themes: [...themes], preview: true };
	return { themes: [...themes, theme], preview: false };
}

function asStrings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export async function changeStringList(channel: SettingsChannel, property: string, application: string, add: boolean): Promise<void> {
	const values = asStrings(await channel.getProperty(property));
	const index = values.indexOf(application);
	if (add ? index !== -1 : index === -1) return;
	if (add) values.push(application);
	else values.splice(index, 1);
	if (values.length) await channel.setProperty(property, values, 'av');
	else await channel.resetProperty(property, false);
}

const appSwitches = {
	mute: { path: mutedApplicationsProp, reverse: false },
	allowCritical: { path: deniedCriticalNotificationsProp, reverse: true },
	includeInLog: { path: excludedFromLogApplicationsProp, reverse: true },
} as const;
export type AppSwitch = keyof typeof appSwitches;
export async function setAppSwitch(channel: SettingsChannel, application: string, toggle: AppSwitch, active: boolean): Promise<void> {
	if (!application || !Object.hasOwn(appSwitches, toggle)) throw Error('Invalid known application setting');
	const { path, reverse } = appSwitches[toggle];
	await changeStringList(channel, path, application, reverse ? !active : active);
}

export async function forgetApplication(channel: SettingsChannel, application: string): Promise<void> {
	if (!application) throw Error('Cannot forget unspecified application');
	// Upstream removes muted and denied-critical settings, then known last.
	// It intentionally does not remove excluded-from-log.
	for (const path of [mutedApplicationsProp, deniedCriticalNotificationsProp, knownApplicationsProp]) {
		await changeStringList(channel, path, application, false);
	}
}

// notify_get_from_desktop_file: "<id>.desktop" first; when that file is
// missing or lacks the key, the first g_desktop_app_info_search match.
// Garcon exposes no GIO search ranking, so a substring match of the ID or
// name stands in for it, as getDesktopIcon does for the daemon.
export function desktopValue(id: string, key: 'name' | 'icon', entries: readonly DesktopEntry[]): string | null {
	if (!id) return null;
	const exact = entries.find(entry => entry.id === id + '.desktop' || entry.id === id);
	if (exact?.[key]) return exact[key] ?? null;
	const folded = id.toLowerCase();
	return entries.find(entry => entry[key] && (entry.id.toLowerCase().includes(folded) || entry.name.toLowerCase().includes(folded)))?.[key] ?? null;
}

// g_str_tokenize_and_fold: casefold, normalize (G_NORMALIZE_ALL is NFKD)
// and split at characters that are neither alphanumeric nor marks.
function foldTokens(text: string): string[] {
	return text.toLowerCase().normalize('NFKD').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
}
// g_str_match_string (term, hit, FALSE): every term token is a prefix of
// some hit token. A term with no tokens matches everything.
export function strMatchString(term: string, hit: string): boolean {
	const hits = foldTokens(hit);
	return foldTokens(term).every(token => hits.some(h => h.startsWith(token)));
}

// g_utf8_collate under the guest's musl libc: strcoll is strcmp, applied
// to the G_NORMALIZE_ALL_COMPOSE (NFKC) forms, so code point order.
function collate(a: string, b: string): number {
	const x = [...a.normalize('NFKC')].map(c => c.codePointAt(0) ?? 0), y = [...b.normalize('NFKC')].map(c => c.codePointAt(0) ?? 0);
	for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
	return x.length - y.length;
}

export interface KnownApplication {
	id: string; name: string; count: number; icon: string | null;
	muted: boolean; allowCritical: boolean; includeInLog: boolean; sensitive: boolean;
}
// known_application_log_counts_fetched and
// xfce4_notifyd_known_application_insert_row. Rows sort by log count, then
// by the desktop-file name, where the unspecified application ("") sorts
// as an empty name. Its row keeps the Glade switch defaults and has no
// signal handlers. The initial mute state uses g_str_match_string, a
// fuzzy token-prefix match; later property changes use exact matches
// (see updateAppSwitches).
export async function knownApplications(channel: SettingsChannel, counts: ReadonlyMap<string, number>, desktopEntries: readonly DesktopEntry[]): Promise<KnownApplication[]> {
	const [known, muted, denied, excluded] = await Promise.all(
		[knownApplicationsProp, mutedApplicationsProp, deniedCriticalNotificationsProp, excludedFromLogApplicationsProp]
			.map(async path => asStrings(await channel.getProperty(path))));
	const rows = [...new Set(known)].map(id => ({ id, sortName: desktopValue(id, 'name', desktopEntries) ?? id, count: counts.get(id) ?? 0 }));
	rows.sort((a, b) => b.count - a.count || collate(a.sortName, b.sortName));
	return rows.map(({ id, sortName, count }) => id ? {
		id, name: sortName, count, icon: desktopValue(id, 'icon', desktopEntries),
		muted: muted.some(term => strMatchString(term, id)), allowCritical: !denied.includes(id),
		includeInLog: !excluded.includes(id), sensitive: true,
	} : {
		id, name: 'Unspecified applications', count, icon: null,
		muted: false, allowCritical: true, includeInLog: true, sensitive: false,
	});
}

// handle_app_switch_property_changed: one property-changed handler per row
// with a known application, exact string comparison.
export function updateAppSwitches(rows: readonly KnownApplication[], property: string, value: unknown): KnownApplication[] {
	const list = asStrings(value);
	const field = property === mutedApplicationsProp ? 'muted' : property === deniedCriticalNotificationsProp ? 'allowCritical' :
		property === excludedFromLogApplicationsProp ? 'includeInLog' : undefined;
	if (!field) return [...rows];
	return rows.map(row => {
		if (!row.sensitive) return row;
		const found = list.includes(row.id);
		return { ...row, [field]: field === 'muted' ? found : !found };
	});
}

// libnotify 0.8.9 notify_notification_show for
// notify_notification_new (summary, body, "org.xfce.notification") with
// notify_init ("Xfce4-notifyd settings"). The icon is the image-path hint
// for spec 1.2 servers (image_path for 1.1, app_icon before that), and
// sender-pid is always added after the other hints.
export function previewArgs(specVersion: string, pid?: number): unknown[] {
	const [major, minor] = specVersion.split('.').map(part => Number.parseInt(part, 10) || 0);
	const atLeast = (a: number, b: number) => major > a || (major === a && minor >= b);
	// a{sv} goes to the wire encoder as [key, variant] pairs in insertion order
	const hints: [string, { signature: string; value: unknown }][] = [];
	let appIcon = '';
	if (atLeast(1, 2)) hints.push(['image-path', { signature: 's', value: 'org.xfce.notification' }]);
	else if (atLeast(1, 1)) hints.push(['image_path', { signature: 's', value: 'org.xfce.notification' }]);
	else appIcon = 'org.xfce.notification';
	if (pid !== undefined) hints.push(['sender-pid', { signature: 'x', value: BigInt(pid) }]);
	return ['Xfce4-notifyd settings', 0, appIcon, 'Notification Preview', 'This is what notifications will look like', ['button', 'Button'], hints, -1];
}

// _notify_get_proxy asks GetServerInformation once per daemon owner and
// fails the show when that call fails.
export class PreviewSender {
	private spec?: string;
	private readonly bus: Bus;
	private readonly pid?: number;
	constructor(bus: Bus, pid?: number) { this.bus = bus; this.pid = pid; }
	ownerChanged(): void { this.spec = undefined; }
	async send(): Promise<number> {
		if (this.spec === undefined) {
			const info = await this.bus.call('org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications', 'GetServerInformation', '', []);
			this.spec = typeof info[3] === 'string' ? info[3] : '0.0';
		}
		const [id] = await this.bus.call('org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications',
			'Notify', 'susssasa{sv}i', previewArgs(this.spec, this.pid));
		return Number(id);
	}
}
