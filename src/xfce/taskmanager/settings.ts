// xfce4-taskmanager 1.6.0, src/settings.c and settings.h.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// Copyright (c) 2010 Mike Massonnet, Benedikt Meurer.
// GPL-2.0-or-later; see COPYING.
// GObject registration and GValue lifetime map to typed property storage.
// The status icon binding is X11-only upstream and is omitted.

export const channelName = 'xfce4-taskmanager';
export const defaultWindowWidth = 400;
export const defaultWindowHeight = 600;

export const defaults = {
	'show-all-processes': false,
	'show-legend': true,
	'more-precision': false,
	'full-command-line': false,
	'show-status-icon': false,
	'show-application-icons': true,
	'prompt-terminate-task': true,
	'refresh-rate': 750,
	'columns-positions': null,
	'column-uid': false,
	'column-pid': true,
	'column-ppid': false,
	'column-state': false,
	'column-vsz': false,
	'column-group-vsz': false,
	'column-rss': true,
	'column-group-rss': true,
	'column-cpu': true,
	'column-group-cpu': true,
	'column-priority': false,
	'sort-column-id': 0,
	'sort-type': 0,
	'process-tree': false,
	'show-filter': false,
	'window-maximized': false,
	'window-width': defaultWindowWidth,
	'window-height': defaultWindowHeight,
	'handle-position': 100,
};

type Widen<T> = T extends boolean ? boolean : T extends number ? number : T extends null ? string | null : T;
export type Settings = { [K in keyof typeof defaults]: Widen<typeof defaults[K]> };
export type SettingKey = keyof Settings;

const paths: Partial<Record<SettingKey, string>> = {
	'prompt-terminate-task': '/prompt-terminate-task',
	'show-all-processes': '/interface/show-all-processes',
	'show-application-icons': '/interface/show-application-icons',
	'show-legend': '/interface/show-legend',
	'full-command-line': '/interface/full-command-line',
	'more-precision': '/interface/more-precision',
	'process-tree': '/interface/process-tree',
	'refresh-rate': '/interface/refresh-rate',
	'column-pid': '/columns/column-pid',
	'column-ppid': '/columns/column-ppid',
	'column-state': '/columns/column-state',
	'column-vsz': '/columns/column-vsz',
	'column-group-vsz': '/columns/column-group-vsz',
	'column-rss': '/columns/column-rss',
	'column-group-rss': '/columns/column-group-rss',
	'column-uid': '/columns/column-uid',
	'column-cpu': '/columns/column-cpu',
	'column-group-cpu': '/columns/column-group-cpu',
	'column-priority': '/columns/column-priority',
	'sort-column-id': '/columns/sort-id',
	'sort-type': '/columns/sort-type',
	'columns-positions': '/columns/positions',
	'show-filter': '/interface/show-filter',
	'handle-position': '/interface/handle-position',
	'window-maximized': '/window-maximized',
	'window-width': '/window-width',
	'window-height': '/window-height',
};

// Structural subset of the shared vgtk XfconfChannel contract, not a second xfconf client.
export interface SettingsChannel {
	getProperty<T>(path: string, fallback?: T): Promise<T | undefined>;
	setProperty(path: string, value: boolean | number | string, signature?: string): Promise<void>;
	resetProperty(path: string, recursive?: boolean): Promise<void>;
	prefetch(base?: string): Promise<void>;
	connect(name: 'property-changed', callback: (channel: unknown, path: string, value: unknown) => void): number;
	disconnect(id: number): void;
}

function settingValue<K extends SettingKey>(key: K, value: unknown): Settings[K] {
	const fallback = defaults[key] as Settings[K];
	if (fallback === null) return (typeof value === 'string' ? value : null) as Settings[K];
	if (typeof value !== typeof fallback) return fallback;
	if (typeof value === 'number' && (!Number.isInteger(value) || value < 0 || value > 0xffffffff)) return fallback;
	if (key === 'sort-type' && value !== 0 && value !== 1) return fallback;
	if (key === 'sort-column-id' && typeof value === 'number' && value >= 12) return fallback;
	return value as Settings[K];
}

export class XtmSettings {
	private values: Settings = { ...defaults };
	private channel: SettingsChannel;
	private handler: number | undefined;
	private changed: (key: SettingKey) => void;

	constructor(channel: SettingsChannel, changed: (key: SettingKey) => void) {
		this.channel = channel;
		this.changed = changed;
	}

	getProperty<K extends SettingKey>(key: K): Settings[K] {
		return this.values[key];
	}

	async setProperty<K extends SettingKey>(key: K, value: Settings[K]): Promise<void> {
		const path = paths[key];
		if (!path) return;
		const next = settingValue(key, value);
		if (next === null) await this.channel.resetProperty(path, true);
		else await this.channel.setProperty(path, next, typeof next === 'number' ? (['window-width', 'window-height', 'handle-position'].includes(key) ? 'i' : 'u') : undefined);
		this.update(key, next);
	}

	private update<K extends SettingKey>(key: K, value: unknown): void {
		const next = settingValue(key, value);
		if (this.values[key] === next) return;
		this.values[key] = next;
		this.changed(key);
	}

	dispose(): void {
		if (this.handler !== undefined) this.channel.disconnect(this.handler);
		this.handler = undefined;
	}

	async bindXfconf(): Promise<void> {
		await this.channel.prefetch('/');
		for (const key of Object.keys(paths) as SettingKey[]) {
			const path = paths[key];
			if (path) this.update(key, await this.channel.getProperty(path));
		}
		this.handler = this.channel.connect('property-changed', (_channel, path, value) => {
			for (const key of Object.keys(paths) as SettingKey[]) {
				if (paths[key] === path) this.update(key, value);
			}
		});
	}

	snapshot(): Settings {
		return { ...this.values };
	}
}
