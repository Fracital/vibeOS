// xfce4-settings/dialogs/appearance-settings/main.c
// Upstream aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2008 Stephan Arts, Jannis Pohlmann.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Initial non-UI translation, in C function order. This is not registered.
// preview_data and icon_theme_preview_data references are replaced by
// worker-owned values and a generation guard. Cairo preview composition
// (create_preview_image_surface, assign_icon_theme_preview) remains for
// the view. GFile async enumerate callbacks become awaited guest FS calls.
// compute_xsettings_dpi, cb_window_scaling_factor_combo_changed,
// cb_antialias_check_button_toggled, cb_hinting_style_combo_changed,
// cb_rgba_style_combo_changed, cb_custom_dpi_check_button_toggled,
// cb_custom_dpi_spin_button_changed, appearance_settings_draw_subpixel_icon:
// X11 widgets are hidden in the upstream non-X11 branch.
// cb_sound_theme_combo_changed, add_sound_themes_from_dir,
// appearance_settings_load_sound_themes: sound-settings=false in guest build.
// set_gsettings_color_scheme and monospace GSettings sync need real schemas.
// cb_theme_uri_dropped, install_theme, appearance_settings_install_theme_cb:
// pending guest chooser/drop and process exit-status API.
// configure_widgets, response and main view lifecycle remain pending.

import type { PlatformServices } from '../../../vgtk/platform';
import type { CloneValue } from '../../../vgtk/shell';

type Services = Pick<PlatformServices, 'xfconf' | 'fs' | 'icons' | 'env' | 'launcher'>;
type Send = (type: string, payload?: CloneValue) => void;
export type ThemeProperty = '/Net/ThemeName' | '/Net/IconThemeName';
export type PreviewIcon = { x: number; y: number; url: string };
export type ThemeRow = {
	name: string; displayName: string; description: string; comment: string;
	warning: boolean; preview: PreviewIcon[];
};

const previewIcons = [
	{ name: 'folder', x: 4, y: 4 },
	{ name: 'go-down', x: 24, y: 4 },
	{ name: 'audio-volume-high', x: 4, y: 24 },
	{ name: 'web-browser', x: 24, y: 24 },
] as const;

// C 1667-1712: exact xfconf paths and GTypes from configure_widgets.
// Missing properties leave the initial GtkBuilder values unchanged.
export const bindings = {
	'/Xfce/SyncThemes': { signature: 'b', fallback: false },
	'/Gtk/DialogsUseHeader': { signature: 'b', fallback: false },
	'/Gtk/CanChangeAccels': { signature: 'b', fallback: false },
	'/Gtk/MenuImages': { signature: 'b', fallback: false },
	'/Gtk/ButtonImages': { signature: 'b', fallback: false },
	'/Gtk/FontName': { signature: 's', fallback: 'Sans 12' },
	'/Gtk/MonospaceFontName': { signature: 's', fallback: 'Sans 12' },
} as const;
export type BindingPath = keyof typeof bindings;

// XfceRc subset for index.theme. Group names and key spelling are
// case-sensitive; locale lookup follows the guest's locale, not browser UI.
function readIndex(text: string, group: string | undefined, env: Services['env']): Map<string, string> {
	const fields = new Map<string, string>();
	let current: string | undefined;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#') || line.startsWith(';')) continue;
		if (line.startsWith('[') && line.endsWith(']')) {
			current = line.slice(1, -1);
			continue;
		}
		if (group !== undefined && current !== group) continue;
		const equals = line.indexOf('=');
		if (equals <= 0) continue;
		const key = line.slice(0, equals).trim();
		const value = line.slice(equals + 1).trim().replace(/\\([sntr\\])/g, (_match, c: 's' | 'n' | 't' | 'r' | '\\') =>
			({s: ' ', n: '\n', t: '\t', r: '\r', '\\': '\\'}[c] ?? c));
		if (!fields.has(key)) fields.set(key, value);
	}
	const locale = (env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C').replace(/\.[^@]+/, '');
	const [languageRegion, modifier] = locale.split('@');
	const language = languageRegion.split('_')[0];
	const locales = [locale, languageRegion, modifier ? language + '@' + modifier : '', language].filter(Boolean);
	for (const key of ['Name', 'Comment']) {
		for (const localized of locales) {
			const value = fields.get(key + '[' + localized + ']');
			if (value !== undefined) { fields.set(key, value); break; }
		}
	}
	return fields;
}

export class AppearanceSettings {
	private readonly xsettingsChannel;
	private readonly xfwm4Channel;
	private iconGeneration = 0;
	private disposed = false;
	private channelSignal?: number;
	private uiThemes: ThemeRow[] = [];
	private iconThemes: ThemeRow[] = [];
	private selectedUiTheme?: string;
	private selectedIconTheme?: string;
	private syncThemes = false;
	private syncVisible = false;
	private syncWriting = false;
	private syncQueue: Promise<void> = Promise.resolve();
	private readonly boundValues = new Map<BindingPath, boolean | string>();

	constructor(private readonly services: Services, private readonly send: Send, private readonly scale = 1) {
		this.xsettingsChannel = services.xfconf.channel('xsettings');
		this.xfwm4Channel = services.xfconf.channel('xfwm4');
	}

	// C 275-313. COLUMN_THEME_WARNING in the UI theme store is !has_xfwm4,
	// despite the C local variable's name. Preserve its inverted branch.
	async themeSelectionChanged(row: ThemeRow | undefined, property: ThemeProperty): Promise<void> {
		if (!row) return;
		await this.xsettingsChannel.setProperty(property, row.name, 's');
		if (await this.xsettingsChannel.getProperty<boolean>('/Xfce/SyncThemes', false) && property === '/Net/ThemeName') {
			if (!row.warning) await this.xfwm4Channel.setProperty('/general/theme', row.name, 's');
			else if (row.name === 'Adwaita' || row.name === 'Adwaita-dark') {
				await this.xfwm4Channel.setProperty('/general/theme', 'Default', 's');
			}
		}
	}

	// C 315-327.
	async cbIconThemeSelectionChanged(name: string): Promise<void> {
		const row = this.iconThemes.find(row => row.name === name);
		if (!row) return;
		this.selectedIconTheme = row.name;
		await this.themeSelectionChanged(row, '/Net/IconThemeName');
	}
	async cbUiThemeSelectionChanged(name: string): Promise<void> {
		const row = this.uiThemes.find(row => row.name === name);
		if (!row) return;
		this.selectedUiTheme = row.name;
		await this.themeSelectionChanged(row, '/Net/ThemeName');
	}

	// C 329-343. Spawn a guest argv, not shell code.
	async cbXfwm4SyncLabelLinkActivated(): Promise<void> {
		try { await this.services.launcher.spawn(['xfwm4-settings']); }
		catch (error) { this.send('error', 'Failed to display Xfwm4 Settings: ' + String(error)); }
	}

	// C 345-355. /Xfce/SyncThemes itself is xfconf-bound by configure_widgets.
	async cbXfwm4SyncSwitchToggled(active: boolean): Promise<void> {
		if (active) await this.themeSelectionChanged(this.uiThemes.find(row => row.name === this.selectedUiTheme), '/Net/ThemeName');
		else await this.xfwm4Channel.setProperty('/general/theme', 'Default', 's');
	}

	// C 633-696. Cairo composition stays in the view; worker resolves icons
	// for exactly the four upstream positions and the 16px forced size.
	async loadIconThemePreview(theme: string): Promise<PreviewIcon[]> {
		const lookup = (name: string) => this.services.icons.lookup(name, 16, this.scale, {theme});
		const results = await Promise.all(previewIcons.map(async icon => {
			const result = await lookup(icon.name) ?? await lookup('image-missing');
			return result ? {x: icon.x, y: icon.y, url: result.url} : undefined;
		}));
		return results.filter((item): item is PreviewIcon => item !== undefined);
	}

	// C 698-818.
	async handleIconTheme(path: string, checkList: Set<string>): Promise<ThemeRow | undefined> {
		const file = path.slice(path.lastIndexOf('/') + 1);
		if (checkList.has(file)) return;
		const index = await this.readIndex(path + '/index.theme', 'Icon Theme');
		if (!index || checkList.has(file) || !index.has('Directories') || /^true$/i.test(index.get('Hidden') ?? '')) return;
		checkList.add(file);
		const themeName = index.get('Name') ?? file;
		const themeComment = index.get('Comment') ?? '';
		const [hasCache, preview] = await Promise.all([
			this.isRegular(path + '/icon-theme.cache'),
			this.loadIconThemePreview(file),
		]);
		let comment = '';
		if (!hasCache) {
			comment = 'Warning: this icon theme has no cache file. You can create this by running gtk-update-icon-cache -f -t ' + path + '/ in a terminal emulator.';
		} else if (file === 'Adwaita' || file === 'HighContrast') {
			comment = 'Warning: this icon theme is incomplete. Some icons will be missing.';
		} else if (file === 'gnome' || file === 'hicolor') {
			comment = 'Warning: this icon theme is incomplete. It only provides a base set of icons from which other themes can inherit.';
		}
		return {name: file, displayName: themeName, description: themeComment, comment,
			warning: comment !== '', preview};
	}

	// C 899-944: guest resource dirs instead of GFile enumerators/threadpool.
	async appearanceSettingsLoadIconThemes(): Promise<void> {
		const generation = ++this.iconGeneration;
		const dirs = this.resourceDirs('icons');
		const [activeRaw, listings] = await Promise.all([
			this.xsettingsChannel.getProperty<string>('/Net/IconThemeName', 'Rodent'),
			Promise.all(dirs.map(dir => this.readDir(dir).then(files => ({dir, files})))),
		]);
		const active = activeRaw ?? 'Rodent';
		if (this.disposed || generation !== this.iconGeneration) return;
		const candidates: string[] = [];
		const seenNames = new Set<string>();
		for (const {dir, files} of listings) {
			for (const file of files) {
				if (seenNames.has(file)) continue;
				candidates.push(dir + '/' + file);
			}
		}
		// Deduplicate across search dirs in resourceDirs precedence order after
		// checking index.theme validity in parallel.
		const checkList = new Set<string>();
		const resolved = await Promise.all(candidates.map(async path => {
			const file = path.slice(path.lastIndexOf('/') + 1);
			const index = await this.readIndex(path + '/index.theme', 'Icon Theme');
			if (!index || !index.has('Directories') || /^true$/i.test(index.get('Hidden') ?? '')) return undefined;
			return {path, file, index};
		}));
		if (this.disposed || generation !== this.iconGeneration) return;
		const unique: {path: string; file: string; index: Map<string, string>}[] = [];
		for (const entry of resolved) {
			if (!entry || checkList.has(entry.file)) continue;
			checkList.add(entry.file);
			unique.push(entry);
		}
		const rows = await Promise.all(unique.map(async ({path, file, index}) => {
			const themeName = index.get('Name') ?? file;
			const themeComment = index.get('Comment') ?? '';
			const [hasCache, preview] = await Promise.all([
				this.isRegular(path + '/icon-theme.cache'),
				this.loadIconThemePreview(file),
			]);
			let comment = '';
			if (!hasCache) {
				comment = 'Warning: this icon theme has no cache file. You can create this by running gtk-update-icon-cache -f -t ' + path + '/ in a terminal emulator.';
			} else if (file === 'Adwaita' || file === 'HighContrast') {
				comment = 'Warning: this icon theme is incomplete. Some icons will be missing.';
			} else if (file === 'gnome' || file === 'hicolor') {
				comment = 'Warning: this icon theme is incomplete. It only provides a base set of icons from which other themes can inherit.';
			}
			return {name: file, displayName: themeName, description: themeComment, comment,
				warning: comment !== '', preview} satisfies ThemeRow;
		}));
		if (this.disposed || generation !== this.iconGeneration) return;
		this.iconThemes = rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
		this.selectedIconTheme = this.iconThemes.find(row => row.name === active)?.name;
		this.send('icon-themes', {rows: this.iconThemes, selected: this.selectedIconTheme});
	}

	// C 946-1115.
	async appearanceSettingsLoadUiThemes(): Promise<void> {
		const dirs = this.resourceDirs('themes');
		const [activeRaw, listings] = await Promise.all([
			this.xsettingsChannel.getProperty<string>('/Net/ThemeName', 'Default'),
			Promise.all(dirs.map(dir => this.readDir(dir).then(files => ({dir, files})))),
		]);
		const active = activeRaw ?? 'Default';
		if (this.disposed) return;
		const candidates: {file: string; root: string}[] = [];
		for (const {dir, files} of listings) {
			for (const file of files) candidates.push({file, root: dir + '/' + file});
		}
		const checked = await Promise.all(candidates.map(async ({file, root}) => {
			if (!await this.exists(root + '/gtk-3.0/gtk.css')) return undefined;
			return {file, root};
		}));
		if (this.disposed) return;
		const checkList = new Set<string>();
		const unique: {file: string; root: string}[] = [];
		for (const item of checked) {
			if (!item || checkList.has(item.file)) continue;
			checkList.add(item.file);
			unique.push(item);
		}
		const rows = await Promise.all(unique.map(async ({file, root}) => {
			const [index, hasGtk2, hasXfwm4, hasNotifyd] = await Promise.all([
				this.readIndex(root + '/index.theme'),
				this.exists(root + '/gtk-2.0/gtkrc'),
				this.exists(root + '/xfwm4/themerc'),
				this.exists(root + '/xfce-notify-4.0/gtk.css'),
			]);
			const themeName = index?.get('Name') ?? file;
			let description = 'Gtk3';
			if (hasGtk2) description += ', Gtk2';
			if (hasXfwm4) description += ', Xfwm4';
			if (hasNotifyd) description += ', Xfce4-notifyd';
			return {name: file, displayName: themeName, description, comment: index?.get('Comment') ?? '',
				warning: !hasXfwm4, preview: []} satisfies ThemeRow;
		}));
		if (this.disposed) return;
		this.uiThemes = rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
		this.selectedUiTheme = this.uiThemes.find(row => row.name === active)?.name;
		this.send('ui-themes', {rows: this.uiThemes, selected: this.selectedUiTheme});
	}

	// C 1146-1318: non-X11 widget updates and icon list reload.
	// The upstream /Net/ThemeName branch reads and frees names without
	// changing the selected row; GSettings synchronization is pending.
	async appearanceSettingsDialogChannelPropertyChanged(path: string): Promise<void> {
		if (this.disposed || path === '/Xfce/SyncThemes' && this.syncWriting) return;
		if (path === '/Net/IconThemeName') {
			const active = await this.xsettingsChannel.getProperty<string>(path);
			if (active !== this.selectedIconTheme || this.selectedIconTheme === undefined) {
				await this.appearanceSettingsLoadIconThemes();
			}
		}
		if (Object.hasOwn(bindings, path)) {
			const binding = bindings[path as BindingPath];
			const value = await this.xsettingsChannel.getProperty<boolean | string>(path, binding.fallback);
			if (!this.disposed) this.send('property', {path, value});
			if (value !== undefined) this.boundValues.set(path as BindingPath, value);
			if (path === '/Xfce/SyncThemes' && !this.syncWriting) {
				await this.queueSync(async () => {
					const active = await this.xsettingsChannel.getProperty<boolean>(path, false) === true;
					await this.applySyncState(active);
				});
			}
		}
	}

	// C 1558-1824: worker side of xfconf_g_property_bind.
	async appearanceSettingsDialogConfigureWidgets(): Promise<void> {
		// g_find_program_in_path("xfwm4"): use guest PATH and executable metadata.
		const pathDirs = (this.services.env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(':').filter(dir => dir.startsWith('/'));
		const bindingPaths = Object.keys(bindings) as BindingPath[];
		const [pathChecks, , , bindingValues] = await Promise.all([
			Promise.all(pathDirs.map(async dir => {
				try {
					const stat = await this.services.fs.stat(dir + '/xfwm4');
					return !stat.directory && stat.executable === true;
				} catch { return false; }
			})),
			this.appearanceSettingsLoadIconThemes(),
			this.appearanceSettingsLoadUiThemes(),
			Promise.all(bindingPaths.map(async path => {
				const binding = bindings[path];
				const value = await this.xsettingsChannel.getProperty<boolean | string>(path, binding.fallback) ?? binding.fallback;
				return [path, value] as const;
			})),
		]);
		if (this.disposed) return;
		this.syncVisible = pathChecks.some(Boolean);
		this.send('sync-visible', this.syncVisible);
		for (const [path, value] of bindingValues) {
			this.boundValues.set(path, value);
			if (path === '/Xfce/SyncThemes') this.syncThemes = value === true;
			this.send('property', {path, value});
		}
	}
	async setBoundProperty(path: BindingPath, value: boolean | string): Promise<void> {
		if (!Object.hasOwn(bindings, path)) throw Error('Unknown appearance property: ' + path);
		const signature = bindings[path].signature;
		if ((signature === 'b' && typeof value !== 'boolean') || (signature === 's' && typeof value !== 'string')) throw TypeError(path);
		if (path === '/Xfce/SyncThemes') {
			await this.queueSync(async () => {
				this.syncWriting = true;
				try {
					await this.xsettingsChannel.setProperty(path, value, signature);
					await this.applySyncState(value === true);
				} finally { this.syncWriting = false; }
			});
		} else await this.xsettingsChannel.setProperty(path, value, signature);
	}

	private queueSync(operation: () => Promise<void>): Promise<void> {
		const pending = this.syncQueue.catch(() => {}).then(operation);
		this.syncQueue = pending;
		return pending;
	}

	private async applySyncState(active: boolean): Promise<void> {
		if (this.disposed || active === this.syncThemes) return;
		this.syncThemes = active;
		this.boundValues.set('/Xfce/SyncThemes', active);
		this.send('property', {path: '/Xfce/SyncThemes', value: active});
		if (this.syncVisible) await this.cbXfwm4SyncSwitchToggled(active);
	}

	publish(): void {
		this.send('sync-visible', this.syncVisible);
		this.send('ui-themes', {rows: this.uiThemes, selected: this.selectedUiTheme});
		this.send('icon-themes', {rows: this.iconThemes, selected: this.selectedIconTheme});
		for (const [path, value] of this.boundValues) this.send('property', {path, value});
	}

	async init(): Promise<void> {
		this.channelSignal = this.xsettingsChannel.connect('property-changed', (_channel, path) => {
			void this.appearanceSettingsDialogChannelPropertyChanged(path).catch(error => this.send('error', String(error)));
		});
		await this.appearanceSettingsDialogConfigureWidgets();
	}
	dispose(): void {
		this.disposed = true;
		this.iconGeneration++;
		if (this.channelSignal !== undefined) this.xsettingsChannel.disconnect(this.channelSignal);
	}

	private resourceDirs(kind: 'icons' | 'themes'): string[] {
		const { HOME, XDG_DATA_HOME, XDG_DATA_DIRS } = this.services.env;
		const dirs = [
			XDG_DATA_HOME || (HOME ? HOME + '/.local/share' : ''),
			...(XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':'),
		].filter(path => path.startsWith('/')).map(path => path.replace(/\/$/, '') + '/' + kind);
		if (HOME) dirs.unshift(HOME + '/.' + kind);
		dirs.push('/usr/share/' + kind); // upstream DATADIR fallback
		return [...new Set(dirs)];
	}
	private async readDir(path: string): Promise<string[]> {
		return this.services.fs.readDir(path).catch(() => []);
	}
	private async readIndex(path: string, group?: string): Promise<Map<string, string> | undefined> {
		try {
			return readIndex(new TextDecoder().decode(await this.services.fs.readFile(path)), group, this.services.env);
		} catch { return undefined; }
	}
	private async exists(path: string): Promise<boolean> {
		try { await this.services.fs.stat(path); return true; } catch { return false; }
	}
	private async isRegular(path: string): Promise<boolean> {
		try { return !(await this.services.fs.stat(path)).directory; } catch { return false; }
	}
}

// C 1826-1992: native on-demand window entry; the view factory is separate.
export async function main(
	host: import('../../../vgtk/platform').NativePortHost,
	context: import('../../../vgtk/platform').NativePortContext,
): Promise<import('../../../vgtk/platform').NativePortHandle> {
	const appearance = new AppearanceSettings(context.services, context.send);
	try {
		await Promise.all([
			appearance.init(),
			host.openView({title:'Appearance',width:400,height:540}),
		]);
		appearance.publish();
	} catch (error) {
		appearance.dispose();
		throw error;
	}
	return {
		async receive({type,payload}) {
			if (type === 'ready') appearance.publish();
			else if (type === 'select-ui-theme' && typeof payload === 'string') await appearance.cbUiThemeSelectionChanged(payload);
			else if (type === 'select-icon-theme' && typeof payload === 'string') await appearance.cbIconThemeSelectionChanged(payload);
			else if (type === 'xfwm4-link') await appearance.cbXfwm4SyncLabelLinkActivated();
			else if (type === 'set-property' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
				const {path,value} = payload as {path:BindingPath;value:boolean|string};
				await appearance.setBoundProperty(path,value);
			} else if (type === 'help') await context.services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-settings/appearance');
			else if (type === 'choose-font' || type === 'install-theme') context.send('error','Guest chooser integration is not implemented.');
		},
		dispose() {appearance.dispose();},
	};
}
