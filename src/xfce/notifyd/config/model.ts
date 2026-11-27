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
	if (typeof value !== typeof binding.fallback) return binding.fallback;
	if (typeof value === 'string' && binding.choices && !binding.choices.includes(value)) return binding.fallback;
	if (typeof value === 'number' && !Number.isFinite(value)) return binding.fallback;
	return value as Value;
}

export async function readConfig(channel: SettingsChannel): Promise<ConfigValues> {
	const entries = await Promise.all(configProperties.map(async path => [path, bindingValue(bindings[path], await channel.getProperty(path))] as const));
	const values = Object.fromEntries(entries) as ConfigValues;
	if (values['/date-time-custom-format'] === '') values['/date-time-custom-format'] = '%a %H:%M:%S';
	return values;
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

// list_store_add_themes_in_dir / setup_theme_combo: guest home first,
// then XDG data roots, only regular xfce-notify-4.0/gtk.css files.
export async function listThemes(fs: FileSystem, env: Readonly<Record<string, string>>, current: string): Promise<string[]> {
	const home = env.HOME ?? '';
	const dataHome = env.XDG_DATA_HOME || (home ? home + '/.local/share' : '');
	const roots = [
		home && home + '/.themes',
		dataHome && dataHome + '/themes',
		...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(p => p.startsWith('/')).map(p => p + '/themes'),
	].filter(p => p.startsWith('/'));
	const seen = new Set<string>();
	for (const root of roots) {
		let files: string[];
		try { files = await fs.readDir(root); } catch { continue; }
		for (const name of files) {
			if (!name || name === '.' || name === '..' || name.includes('/') || seen.has(name)) continue;
			try { if (!(await fs.stat(root + '/' + name + '/xfce-notify-4.0/gtk.css')).directory) seen.add(name); }
			catch { /* not a notification theme */ }
		}
	}
	const themes = [...seen].sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0);
	if (!seen.has(current)) themes.push(current);
	return themes;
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

export interface KnownApplication {
	id: string; name: string; count: number; icon: string | null;
	muted: boolean; allowCritical: boolean; includeInLog: boolean; sensitive: boolean;
}
export async function knownApplications(channel: SettingsChannel, counts: ReadonlyMap<string, number>, desktopEntries: readonly DesktopEntry[]): Promise<KnownApplication[]> {
	const [known, muted, denied, excluded] = await Promise.all(
		[knownApplicationsProp, mutedApplicationsProp, deniedCriticalNotificationsProp, excludedFromLogApplicationsProp]
			.map(async path => asStrings(await channel.getProperty(path))));
	return [...new Set(known)].map(id => {
		const entry = desktopEntries.find(entry => entry.id === id || entry.id === id + '.desktop');
		return {
			id, name: id ? entry?.name ?? id : 'Unspecified applications', count: counts.get(id) ?? 0,
			icon: entry?.icon ?? null, muted: muted.includes(id), allowCritical: !denied.includes(id),
			includeInLog: !excluded.includes(id), sensitive: id !== '',
		};
	}).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export async function previewNotification(bus: Bus): Promise<number> {
	const [id] = await bus.call('org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications',
		'Notify', 'susssasa{sv}i', ['Xfce4-notifyd settings', 0, 'org.xfce.notification',
			'Notification Preview', 'This is what notifications will look like', ['button', 'Button'], [], -1]);
	return Number(id);
}
