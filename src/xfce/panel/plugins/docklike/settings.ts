// xfce4-docklike-plugin 0.5.1, src/Settings.cpp. GPL-3.0-or-later.
// The settings live in the plugin's GKeyFile rc (group "user"), not in
// xfconf: xfce_panel_plugin_save_location (plugin, TRUE) is
// $XDG_CONFIG_HOME/xfce4/panel/docklike-<unique id>.rc
// (libxfce4panel PANEL_PLUGIN_RC_RELATIVE_PATH), and every change rewrites
// the whole file with g_key_file_save_to_file.
import type { FileSystem } from '../../../../vgtk/platform/index.ts';
import { KeyFile } from './keyfile.ts';
import { State, listEqual } from './state.ts';
import { pathBasename } from './helpers.ts';
import { rgbaParse, rgbaToString, type GdkRGBA } from './rgba.ts';

export const minIconSize = 16;
export const maxIconSize = 128;

// CLAMP from glib/gmacros.h
const clamp = (x: number, low: number, high: number) => x > high ? high : x < low ? low : x;

// the backward compatible pinned ids of Settings::init: a path to a
// .desktop file becomes its basename without the suffix
function pinnedIds(list: string[]): string[] {
	return list.map(p => p.startsWith('/') && p.endsWith('.desktop') ? pathBasename(p, true) : p);
}

// the pinned list as Settings::init reads it, from rc text
export function readPinned(text: string): string[] {
	const file = new KeyFile();
	file.loadFromData(text);
	return pinnedIds(file.getStringList('user', 'pinned') ?? []);
}

// the rc text after pinnedAppList's feedback (g_key_file_set_string_list,
// then g_key_file_to_data, which drops the comments G_KEY_FILE_NONE skipped)
export function writePinned(text: string, ids: readonly string[]): string {
	const file = new KeyFile();
	file.loadFromData(text);
	file.setStringList('user', 'pinned', ids);
	return file.toData();
}

export interface SettingsHooks {
	// Dock::mGroups.forEach (g.second->mGroupMenu.showPreviewsChanged ())
	showPreviewsChanged(): void;
	drawGroups(): void;
	onPanelResize(): void;
	themeLoad(): void;
	// Hotkeys::updateSettings, compiled only with ENABLE_X11
	hotkeysUpdateSettings?(): void;
}

export interface SettingsEnvironment {
	fs: Pick<FileSystem, 'readFile' | 'writeFileAtomic' | 'mkdir' | 'stat'>;
	env: Readonly<Record<string, string>>;
	pluginName: string;
	uniqueId: number;
}

export function configHome(env: Readonly<Record<string, string>>): string {
	return env.XDG_CONFIG_HOME || (env.HOME || '/root') + '/.config';
}

// xfce_resource_lookup (XFCE_RESOURCE_CONFIG, filename): XDG_CONFIG_HOME,
// then every XDG_CONFIG_DIRS entry, the first regular file
export async function resourceLookupConfig(fs: Pick<FileSystem, 'stat'>, env: Readonly<Record<string, string>>, filename: string): Promise<string | null> {
	for (const dir of [configHome(env), ...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean)]) {
		const path = dir.replace(/\/+$/, '') + '/' + filename;
		try {
			if (!(await fs.stat(path)).directory) return path;
		} catch { /* missing */ }
	}
	return null;
}

export class Settings {
	mPath = '';
	mFile = new KeyFile();
	private saving: Promise<void> = Promise.resolve();

	readonly forceIconSize = new State<boolean>();
	readonly iconSize = new State<number>();

	readonly noWindowsListIfSingle = new State<boolean>();
	readonly onlyDisplayVisible = new State<boolean>();
	readonly onlyDisplayScreen = new State<boolean>();
	readonly showPreviews = new State<boolean>();
	readonly middleButtonBehavior = new State<number>();

	readonly indicatorOrientation = new State<number>();
	readonly indicatorStyle = new State<number>();
	readonly inactiveIndicatorStyle = new State<number>();
	readonly indicatorColorFromTheme = new State<boolean>();
	// std::shared_ptr<GdkRGBA> compares by pointer: every color the dialog
	// sets is a fresh allocation, so a set always changes the state
	readonly indicatorColor = new State<GdkRGBA>();
	readonly inactiveColor = new State<GdkRGBA>();

	readonly keyComboActive = new State<boolean>();
	readonly keyAloneActive = new State<boolean>();

	readonly pinnedAppList = new State<string[]>(listEqual);
	readonly userSetApps = new State<[string[], string[]]>((a, b) => listEqual(a[0], b[0]) && listEqual(a[1], b[1]));

	readonly showWindowCount = new State<boolean>();
	// HIDDEN SETTINGS:
	readonly dockSize = new State<number>();
	readonly previewScale = new State<number>();
	readonly previewSleep = new State<number>();

	constructor(private readonly environment: SettingsEnvironment, private readonly hooks: SettingsHooks) {}

	async init(): Promise<void> {
		const { fs, env } = this.environment;
		const dir = configHome(env) + '/xfce4/panel';
		const path = dir + '/' + this.environment.pluginName + '-' + this.environment.uniqueId + '.rc';
		// xfce_resource_save_location (..., TRUE) creates the directory
		try { await fs.mkdir(dir, true); } catch { /* g_mkdir_with_parents failure leaves the path usable */ }
		const file = new KeyFile();
		this.mPath = path;
		this.mFile = file;

		const load = async (from: string) => {
			try { file.loadFromData(new TextDecoder().decode(await fs.readFile(from))); } catch { /* g_key_file_load_from_file error is ignored */ }
		};
		let regular = false;
		try { regular = !(await fs.stat(path)).directory; } catch { /* missing */ }
		if (regular)
			await load(path);

		else // Look for a default config file in XDG_CONFIG_DIRS/xfce4/panel/docklike.rc
		{
			const distConfig = await resourceLookupConfig(fs, env, 'xfce4/panel/docklike.rc');

			if (distConfig !== null)
				await load(distConfig);
		}

		const hooks = this.hooks;
		this.showPreviews.setup(file.getBoolean('user', 'showPreviews'), showPreviews => {
			file.setBoolean('user', 'showPreviews', showPreviews);
			this.saveFile();

			hooks.showPreviewsChanged();
		});

		this.showWindowCount.setup(file.getBoolean('user', 'showWindowCount'), showWindowCount => {
			file.setBoolean('user', 'showWindowCount', showWindowCount);
			this.saveFile();

			hooks.drawGroups();
		});

		this.middleButtonBehavior.setup(file.getInteger('user', 'middleButtonBehavior'), middleButtonBehavior => {
			file.setInteger('user', 'middleButtonBehavior', middleButtonBehavior);
			this.saveFile();
		});

		this.indicatorOrientation.setup(file.getInteger('user', 'indicatorOrientation'), indicatorOrientation => {
			file.setInteger('user', 'indicatorOrientation', indicatorOrientation);
			this.saveFile();

			hooks.drawGroups();
		});

		this.forceIconSize.setup(file.getBoolean('user', 'forceIconSize'), forceIconSize => {
			file.setBoolean('user', 'forceIconSize', forceIconSize);
			this.saveFile();

			hooks.onPanelResize();
		});

		this.iconSize.setup(clamp(file.getInteger('user', 'iconSize'), minIconSize, maxIconSize), iconSize => {
			const clamped = clamp(iconSize, minIconSize, maxIconSize);
			if (clamped !== iconSize) {
				this.iconSize.set(clamped);
				return;
			}
			file.setInteger('user', 'iconSize', iconSize);
			this.saveFile();

			hooks.onPanelResize();
		});

		this.indicatorStyle.setup(file.getInteger('user', 'indicatorStyle'), indicatorStyle => {
			file.setInteger('user', 'indicatorStyle', indicatorStyle);
			this.saveFile();

			hooks.drawGroups();
		});

		this.inactiveIndicatorStyle.setup(file.getInteger('user', 'inactiveIndicatorStyle'), inactiveIndicatorStyle => {
			file.setInteger('user', 'inactiveIndicatorStyle', inactiveIndicatorStyle);
			this.saveFile();

			hooks.drawGroups();
		});

		this.indicatorColorFromTheme.setup(file.getBoolean('user', 'indicatorColorFromTheme'), indicatorColorFromTheme => {
			file.setBoolean('user', 'indicatorColorFromTheme', indicatorColorFromTheme);
			this.saveFile();

			hooks.themeLoad();
			hooks.drawGroups();
		});

		let colorString = file.getString('user', 'indicatorColor');
		let color = colorString === null ? null : rgbaParse(colorString);
		if (color === null)
			color = rgbaParse('rgb(53,132,228)')!;

		this.indicatorColor.setup(color, indicatorColor => {
			file.setString('user', 'indicatorColor', rgbaToString(indicatorColor));
			this.saveFile();

			hooks.themeLoad();
			hooks.drawGroups();
		});

		colorString = file.getString('user', 'inactiveColor');
		color = colorString === null ? null : rgbaParse(colorString);
		if (color === null)
			color = rgbaParse('rgb(51,209,122)')!;

		this.inactiveColor.setup(color, inactiveColor => {
			file.setString('user', 'inactiveColor', rgbaToString(inactiveColor));
			this.saveFile();

			hooks.themeLoad();
			hooks.drawGroups();
		});

		this.noWindowsListIfSingle.setup(file.getBoolean('user', 'noWindowsListIfSingle'), noWindowsListIfSingle => {
			file.setBoolean('user', 'noWindowsListIfSingle', noWindowsListIfSingle);
			this.saveFile();
		});

		this.onlyDisplayVisible.setup(file.getBoolean('user', 'onlyDisplayVisible'), onlyDisplayVisible => {
			file.setBoolean('user', 'onlyDisplayVisible', onlyDisplayVisible);
			this.saveFile();
		});

		this.onlyDisplayScreen.setup(file.getBoolean('user', 'onlyDisplayScreen'), onlyDisplayScreen => {
			file.setBoolean('user', 'onlyDisplayScreen', onlyDisplayScreen);
			this.saveFile();
		});

		this.keyComboActive.setup(file.getBoolean('user', 'keyComboActive'), keyComboActive => {
			file.setBoolean('user', 'keyComboActive', keyComboActive);
			this.saveFile();

			hooks.hotkeysUpdateSettings?.();
		});

		this.keyAloneActive.setup(file.getBoolean('user', 'keyAloneActive'), keyAloneActive => {
			file.setBoolean('user', 'keyAloneActive', keyAloneActive);
			this.saveFile();

			hooks.hotkeysUpdateSettings?.();
		});

		const pinnedListBuffer = file.getStringList('user', 'pinned');

		this.pinnedAppList.setup(pinnedListBuffer ?? [], list => {
			file.setStringList('user', 'pinned', list);
			this.saveFile();
		});

		if (pinnedListBuffer !== null) {
			// try to be backward compatible: retrieve ids from paths
			this.pinnedAppList.set(pinnedIds(pinnedListBuffer));
		}

		const userSetIds = file.getStringList('user', 'userSetIds') ?? [];
		const paths = file.getStringList('user', 'userSetPaths') ?? [];
		// ids.resize (paths.size ()), then paths.resize (ids.size ()): the ids
		// are truncated or padded with "" to the number of paths
		const ids = Array.from({ length: paths.length }, (_, i) => userSetIds[i] ?? '');

		this.userSetApps.setup([ids, paths], pair => {
			file.setStringList('user', 'userSetIds', pair[0]);
			file.setStringList('user', 'userSetPaths', pair[1]);
			this.saveFile();
		});

		// HIDDEN SETTINGS:
		this.dockSize.setup(file.getInteger('user', 'dockSize'), dockSize => {
			file.setInteger('user', 'dockSize', dockSize);
			this.saveFile();
		});

		// the C++ feedback takes an int, so a set would store the truncated value
		this.previewScale.setup(file.getDouble('user', 'previewScale'), previewScale => {
			file.setDouble('user', 'previewScale', Math.trunc(previewScale));
			this.saveFile();
		});

		this.previewSleep.setup(file.getInteger('user', 'previewSleep'), previewSleep => {
			file.setInteger('user', 'previewSleep', previewSleep);
			this.saveFile();
		});
	}

	finalize(): void {
		this.mPath = '';
		this.mFile = new KeyFile();
		this.pinnedAppList.setup([], () => {});
	}

	// g_key_file_save_to_file: g_file_set_contents of g_key_file_to_data;
	// writes are queued so the file ends with the last state
	saveFile(): Promise<void> {
		const path = this.mPath, data = this.mFile.toData();
		if (!path) return this.saving;
		this.saving = this.saving.then(() => this.environment.fs.writeFileAtomic(path, new TextEncoder().encode(data))).catch(() => {});
		return this.saving;
	}

	flush(): Promise<void> { return this.saving; }
}
