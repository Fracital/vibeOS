// xfwm4 4.20, settings-dialogs/xfwm4-settings.c, 7cadce332.
// Copyright (c) 2008 Stephan Arts <stephan@xfce.org>
// Copyright (c) 2008 Jannis Pohlmann <jannis@xfce.org>
// GPL-2.0-or-later.
// GObject registration, finalize and builder property replaced by JS lifetime.
// X11 create_plug/main setup skipped. Drag, Cairo indicator, font chooser,
// and shortcut capture callbacks are translated in the associated views.
import { SettingsBindings, type SettingsChannel, type SettingMap, type SettingValue } from './bindings.ts';
import { bindings } from './xfwm4-settings-bindings.ts';
import { features } from './xfce-shortcuts-xfwm4.ts';

export const doubleClickValues = [
	['Shade window', 'shade'], ['Hide window', 'hide'], ['Maximize window', 'maximize'],
	['Fill window', 'fill'], ['Always on top', 'above'], ['Nothing', 'none'],
] as const;
export const titleAlignValues = [['Left', 'left'], ['Center', 'center'], ['Right', 'right']] as const;
export interface Theme { name: string; rc: string; buttonLayout: boolean; titleAlignment: boolean }
export interface ThemeFiles {
	readDir(path: string): Promise<string[]>;
	stat(path: string): Promise<{directory: boolean}>;
	readFile(path: string): Promise<Uint8Array>;
}
export interface ShortcutRow { name: string; feature: string; shortcut: string }
const custom = '/xfwm4/custom';
const defaults = '/xfwm4/default';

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
		this.binding = new SettingsBindings(channel, bindings, publish, (key, value) => {
			if (key === 'wrap_windows' && value === true && !this.localWrapToggle) {
				void this.channel.setProperty('/general/tile_on_move', false, 'b').catch(console.error);
			}
		});
	}

	async constructed(): Promise<void> {
		try {
			await this.binding.start();
			await this.loadThemes();
			await this.initializeShortcuts();
			this.shortcutSignal = this.shortcutChannel.connect('property-changed', (_channel, path) => {
				if (path.startsWith('/xfwm4/')) void this.reloadShortcuts();
			});
			await this.reloadShortcuts();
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

	static themeSortFunc(a: Theme, b: Theme): number {
		if (a.name === b.name) return 0;
		if (a.name === 'Default') return -1;
		if (b.name === 'Default') return 1;
		return a.name.localeCompare(b.name);
	}

	async loadThemes(): Promise<void> {
		const home = this.env.HOME;
		const dirs = [
			...(home ? [(this.env.XDG_DATA_HOME || home + '/.local/share') + '/themes', home + '/.themes'] : []),
			...(this.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean).map(dir => dir + '/themes'),
			'/usr/share/themes',
		];
		const themes = new Map<string, Theme>();
		for (const dir of dirs) {
			let names: string[];
			try { names = await this.files.readDir(dir); } catch { continue; }
			for (const name of names) {
				if (themes.has(name)) continue;
				const rc = dir + '/' + name + '/xfwm4/themerc';
				try {
					if ((await this.files.stat(rc)).directory) continue;
					const contents = new TextDecoder().decode(await this.files.readFile(rc));
					themes.set(name, {name, rc, buttonLayout: !/^\s*button_layout\s*=/m.test(contents),
						titleAlignment: !/^\s*title_alignment\s*=/m.test(contents)});
				} catch { continue; }
			}
		}
		this.themes = [...themes.values()].sort(XfwmSettings.themeSortFunc);
		if (this.alive) this.publishThemes(this.themes);
	}

	async themeSelectionChanged(theme: string): Promise<void> {
		if (!this.themes.some(item => item.name === theme)) throw Error('Unknown theme');
		await this.binding.set('theme', theme);
	}

	async titleAlignmentChanged(alignment: string): Promise<void> {
		if (!titleAlignValues.some(item => item[1] === alignment)) throw Error('Invalid title alignment');
		await this.binding.set('title_alignment', alignment);
	}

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

	async saveButtonLayout(layout: string): Promise<void> {
		const {active} = XfwmSettings.buttonLayoutPropertyChanged(layout);
		if (active.join('') !== layout) throw Error('Invalid title button layout');
		await this.binding.set('button_layout', layout);
	}

	async doubleClickActionChanged(action: string): Promise<void> {
		if (!doubleClickValues.some(item => item[1] === action)) throw Error('Invalid double click action');
		await this.binding.set('double_click_action', action);
	}

	static clickToFocusPropertyChanged(value: unknown): boolean { return value !== false; }

	async cbWrapWindowsToggled(active: boolean): Promise<void> {
		this.localWrapToggle = true;
		try {
			if (active) await this.channel.setProperty('/general/tile_on_move', false, 'b');
			await this.binding.set('wrap_windows', active);
		} finally { this.localWrapToggle = false; }
	}

	async initializeShortcuts(): Promise<void> {
		this.rows = features.map(({name, feature}) => ({name, feature, shortcut: ''}));
		const providers = await this.shortcutChannel.getProperty<string[]>('/providers', []) ?? [];
		if (!providers.includes('xfwm4')) await this.shortcutChannel.setProperty('/providers', [...providers, 'xfwm4'], 'av');
		if (!await this.shortcutChannel.getProperty<boolean>(custom + '/override', false)) {
			await this.shortcutResetClicked(true);
		}
	}

	clearShortcutsView(): void {
		for (const row of this.rows) row.shortcut = '';
	}
	reloadShortcut(shortcut: string, feature: string): void {
		for (const row of this.rows) if (row.feature === feature) row.shortcut = shortcut;
	}
	async reloadShortcuts(): Promise<void> {
		const revision = ++this.reloadRevision;
		const properties = await this.shortcutChannel.getProperties(custom);
		if (!this.alive || revision !== this.reloadRevision) return;
		this.clearShortcutsView();
		for (const [path, feature] of Object.entries(properties)) {
			if (path.startsWith(custom + '/') && typeof feature === 'string') {
				this.reloadShortcut(path.slice(custom.length + 1), feature);
			}
		}
		this.publishShortcuts(this.rows.map(row => ({...row})));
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

	async shortcutClearClicked(featuresToClear: readonly string[]): Promise<void> {
		for (const feature of featuresToClear) {
			const row = this.rows.find(item => item.feature === feature);
			if (row?.shortcut) await this.resetShortcutProperty(custom + '/' + row.shortcut, true);
		}
	}
	async shortcutResetClicked(confirmed: boolean): Promise<void> {
		if (!confirmed) return;
		await this.resetShortcutProperty(custom, true);
		const properties = await this.shortcutChannel.getProperties(defaults);
		for (const [path, value] of Object.entries(properties)) {
			if (!path.startsWith(defaults + '/')) continue;
			if (typeof value === 'string' || typeof value === 'boolean') {
				await this.shortcutChannel.setProperty(custom + path.slice(defaults.length), value,
					typeof value === 'string' ? 's' : 'b');
			}
		}
		await this.shortcutChannel.setProperty(custom + '/override', true, 'b');
	}

	async validateShortcut(shortcut: string, feature: string): Promise<{provider: string; command: string} | undefined> {
		if (!shortcut || shortcut === 'Return' || shortcut === 'space' || shortcut.includes('/')) throw Error('Invalid shortcut');
		const providers = await this.shortcutChannel.getProperty<string[]>('/providers', []) ?? [];
		for (const provider of providers) {
			const base = '/' + provider;
			const override = await this.shortcutChannel.getProperty<boolean>(base + '/custom/override', false);
			const command = await this.shortcutChannel.getProperty<string>(base + (override ? '/custom/' : '/default/') + shortcut);
			if (command) return command === feature ? undefined : {provider, command};
		}
	}

	async shortcutRowActivated(feature: string, shortcut: string, replace = false): Promise<void> {
		const row = this.rows.find(item => item.feature === feature);
		if (!row) throw Error('Unknown action');
		const conflict = await this.validateShortcut(shortcut, feature);
		if (conflict) {
			if (!replace) throw Error('Shortcut already assigned: ' + conflict.command);
			await this.resetShortcutProperty('/' + conflict.provider + '/custom/' + shortcut, true);
		}
		if (row.shortcut) await this.resetShortcutProperty(custom + '/' + row.shortcut, true);
		await this.resetShortcutProperty(custom + '/' + shortcut, true);
		await this.shortcutChannel.setProperty(custom + '/' + shortcut, feature, 's');
	}
	async set(key: string, value: SettingValue): Promise<void> {
		if (key === 'theme' && typeof value === 'string') return this.themeSelectionChanged(value);
		if (key === 'title_alignment' && typeof value === 'string') return this.titleAlignmentChanged(value);
		if (key === 'button_layout' && typeof value === 'string') return this.saveButtonLayout(value);
		if (key === 'double_click_action' && typeof value === 'string') return this.doubleClickActionChanged(value);
		if (key === 'wrap_windows' && typeof value === 'boolean') return this.cbWrapWindowsToggled(value);
		await this.binding.set(key, value);
	}
	dispose(): void { this.finalize(); }
}
