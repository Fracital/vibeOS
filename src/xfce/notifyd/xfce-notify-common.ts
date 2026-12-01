// upstream common/xfce-notify-common.c and .h, xfce4-notifyd 9031cd94
// Copyright (c) 2023 Brian Tarricone; GPL-2.0-only, see COPYING.
// markup and placeholder widget functions belong to the view stage.

export const knownApplicationsProp = '/applications/known_applications';
export const mutedApplicationsProp = '/applications/muted_applications';
export const deniedCriticalNotificationsProp = '/applications/denied-critical-notifications';
export const excludedFromLogApplicationsProp = '/applications/excluded-from-log';

export const displayFields = ['full', 'icon-summary', 'icon-appname'] as const;
export const showOn = ['active-monitor', 'primary-monitor', 'all-monitors'] as const;
export const positions = [
	'top-left', 'bottom-left', 'top-right', 'bottom-right', 'top-center', 'bottom-center',
] as const;
export const datetimeFormats = ['locale-default', 'relative-times', 'iso8601', 'custom'] as const;
export const logLevels = ['not-fully-shown', 'always'] as const;
export const logLevelApps = ['all', 'except-blocked', 'only-blocked'] as const;

export const Urgency = { Low: 0, Normal: 1, Critical: 2 } as const;
export type Urgency = (typeof Urgency)[keyof typeof Urgency];

export const CloseReason = { Expired: 1, Dismissed: 2, Client: 3, Unknown: 4 } as const;
export type CloseReason = (typeof CloseReason)[keyof typeof CloseReason];

// structural subset of the documented vgtk xfconf channel contract.
export interface SettingsChannel {
	getProperty<T>(path: string, fallback?: T): Promise<T | undefined>;
	setProperty(path: string, value: boolean | string | number | bigint | (boolean | string | number | bigint)[], signature?: string): Promise<void>;
	resetProperty(path: string, recursive?: boolean): Promise<void>;
	hasProperty(path: string): Promise<boolean>;
	prefetch(base?: string): Promise<void>;
	connect(signal: 'property-changed', callback: (channel: unknown, path: string, value: unknown) => void): number;
	disconnect(id: number): void;
	// The vgtk channel also hands out the D-Bus variant, so its xfconf type
	// is kept: upstream takes a setting only when the GValue type matches
	// (xfconf_channel_get_uint and the property-changed GValue). A channel
	// without these (the unit test fakes) gives untyped values.
	getPropertyVariant?(path: string): Promise<SettingsVariant | undefined>;
	connect(signal: 'property-changed-variant', callback: (channel: unknown, path: string, value: SettingsVariant | undefined) => void): number;
}

export interface SettingsVariant { signature: string; value: unknown }

// the value a GValue made from this variant holds: arrays of variants
// (xfconf string lists) become arrays of their values
export function settingsVariantValue(variant: SettingsVariant | undefined): unknown {
	if (!variant) return undefined;
	if (variant.signature === 'av' && Array.isArray(variant.value)) return variant.value.map((item: SettingsVariant) => item?.value);
	return variant.value;
}

export function enumValueFromNick(values: readonly string[], nick: unknown, fallback: number): number {
	const value = typeof nick === 'string' ? values.indexOf(nick) : -1;
	return value < 0 ? fallback : value;
}

export function enumNickFromValue(values: readonly string[], value: number): string | undefined {
	return values[value];
}

// xfconf_channel_get_uint: a value of another type is the default. A
// channel without variants (the unit test fakes) gives untyped numbers.
async function getUint(channel: SettingsChannel, path: string, fallback: number): Promise<number> {
	if (typeof channel.getPropertyVariant !== 'function') {
		const value = await channel.getProperty<unknown>(path);
		return typeof value === 'number' ? value : fallback;
	}
	const variant = await channel.getPropertyVariant(path);
	return variant?.signature === 'u' && typeof variant.value === 'number' ? variant.value : fallback;
}

async function migrateLogMaxSizeSetting(channel: SettingsChannel): Promise<void> {
	if (!(await channel.hasProperty('/log-max-size-enabled'))) {
		const value = await getUint(channel, '/log-max-size', 1000);
		await channel.setProperty('/log-max-size-enabled', value > 0, 'b');
		if (value === 0) {
			await channel.setProperty('/log-max-size', 1000, 'u');
		}
	}
}

async function migrateShowNotificationsOnSetting(channel: SettingsChannel): Promise<void> {
	if (await channel.hasProperty('/primary-monitor')) {
		const value = await getUint(channel, '/primary-monitor', 0);
		await channel.setProperty('/show-notifications-on', showOn[value === 1 ? 1 : 0], 's');
		await channel.resetProperty('/primary-monitor', false);
	}
}

async function migrateEnumSetting(channel: SettingsChannel, path: string, values: readonly string[]): Promise<void> {
	if (await channel.hasProperty(path)) {
		// G_VALUE_HOLDS_UINT: only a uint is an old enum value
		const variant = typeof channel.getPropertyVariant === 'function' ? await channel.getPropertyVariant(path) : undefined;
		const value = variant ? (variant.signature === 'u' ? variant.value : undefined) : await channel.getProperty<unknown>(path);
		if (typeof value === 'number') {
			const nick = enumNickFromValue(values, value);
			if (nick !== undefined) {
				await channel.resetProperty(path, false);
				await channel.setProperty(path, nick, 's');
			}
		}
	}
}

export async function migrateSettings(channel: SettingsChannel): Promise<void> {
	await migrateLogMaxSizeSetting(channel);
	await migrateShowNotificationsOnSetting(channel);
	await migrateEnumSetting(channel, '/date-time-format', datetimeFormats);
	await migrateEnumSetting(channel, '/log-level', logLevels);
	await migrateEnumSetting(channel, '/log-level-apps', logLevelApps);
	await migrateEnumSetting(channel, '/notify-location', positions);
}

// GtkLabel's link callback delegates to the guest launcher. Match vgtk's
// supported absolute URI protocols; no relative or script URLs.
export function isNotificationLink(uri: string): boolean {
	try { return ['http:', 'https:', 'mailto:', 'ftp:'].includes(new URL(uri).protocol); }
	catch { return false; }
}
