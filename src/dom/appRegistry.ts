// vibeOS's applications folder: every application is a .desktop file in
// /usr/share/applications (the system's, written at boot) or
// ~/.local/share/applications (the user's, written by installs), read back
// and turned into the XFCE applications menu by xdgMenu.ts, exactly the
// files garcon reads for the native panel once the file systems are one.
//
// Application ids: a vibeOS application is 'vibeos-<app-id>.desktop' with
// 'Exec=vibeos-open <app-id> [%U|%F]'. An app id is lowercase ASCII letters,
// digits, '.' and '-' ('browser', 'game-2048', 'vm-floppybird',
// 'site-<uuid>', 'wasm-<manifest id>'). `vibeos-open <app-id> [args]` starts
// it, from the menus, the page API (window.vibeosApps) and the dsh shell.
import type { AppEntry, DesktopAPI } from './types';
import { assetUrl, getActiveIconTheme, iconUrl } from './types';
import { WINXP_ICON_BASE, WINXP_ICON_THEME, resolveWinxpIcon, winxpIndexTheme } from './winxpIcons';
import { tangoIcons16 } from './tangoIndex';
import { tangoLargeIcons } from './tangoLarge';
import type { DesktopEntry, DesktopValue } from './desktopEntry';
import {
	desktopEntryFromText,
	expandExec,
	execTakesMany,
	execTakesTargets,
	localeVariants,
	parseExec,
	quoteExecArgument,
	serializeDesktopFile,
} from './desktopEntry';
import type { MenuNode, MenuNodeMenu } from './xdgMenu';
import {
	buildMenu,
	desktopDirectoriesPath,
	parseDirectoryFiles,
	parseMenuFile,
	xfceApplicationsMenu,
	xfceApplicationsMenuPath,
	xfceDirectoryFiles,
} from './xdgMenu';
import { getKernel } from './kernel';
const appHomeDir = '/home/user';
export const systemApplicationsDir = '/usr/share/applications';
export const userApplicationsDir = appHomeDir + '/.local/share/applications';
// native Garcon cannot see the host's read-only /usr/share. This dedicated
// shared directory carries vibeOS's launchers without taking over user files.
export const nativeApplicationsDir = '/tmp/vibeos/applications';
export const nativeIconsDir = '/tmp/vibeos/icons';
export const nativeDataDirs = '/tmp/vibeos:/usr/local/share:/usr/share';
// the desktop environment vibeOS is (OnlyShowIn and NotShowIn, XDG_CURRENT_DESKTOP)
export const currentDesktop = 'XFCE';
const appIdPattern = /^[a-z0-9][a-z0-9._-]{0,79}$/;
export const vibeosDesktopId = (appId: string): string => `vibeos-${appId}.desktop`;

// a vibeOS application as its module defines it
export interface VibeosApp {
	id: string;
	name: string;
	genericName?: string;
	comment?: string;
	// a vibeOS icon (Tango path 'apps/16/bash.png', /tango/..., or an http(s) URL)
	icon: string;
	categories: readonly string[];
	keywords?: readonly string[];
	// the field code its Exec ends with: files (%F), URLs (%U) or none
	accepts?: 'files' | 'urls';
	mimeTypes?: readonly string[];
	noDisplay?: boolean;
	onlyShowIn?: readonly string[];
	launch(args: readonly string[]): void;
}

// a Tango icon path ('apps/16/bash.png') is written as its icon name ('bash'),
// which the session's Tango theme resolves; the registry remembers the path
const tangoPath =
	/^(?:\/tango\/)?((?:actions|apps|categories|devices|emblems|emotes|mimetypes|places|status)\/(?:16|22|24|32)\/([A-Za-z0-9_.+-]+)\.png)$/;
// local static app icons served from public/stomp-bookmarks/icons/, public/electron-apps/, or public/icons/windows-*/
const webIconPath = /^\/((?:stomp-bookmarks\/icons|electron-apps|icons)\/[A-Za-z0-9._/-]+\.(?:png|svg))$/;
const iconPaths = new Map<string, string>();
// the XFCE icon names the upstream files use, by their Tango counterparts
const xfceIcons: Readonly<Record<string, string>> = {
	'org.xfce.thunar': 'apps/16/system-file-manager.png',
	'org.xfce.filemanager': 'apps/16/system-file-manager.png',
	'org.xfce.mousepad': 'apps/16/accessories-text-editor.png',
	'org.xfce.terminal': 'apps/16/utilities-terminal.png',
	'org.xfce.terminalemulator': 'apps/16/utilities-terminal.png',
	'org.xfce.appfinder': 'actions/16/system-search.png',
	'org.xfce.webbrowser': 'apps/16/internet-web-browser.png',
	'org.xfce.mailreader': 'apps/16/internet-mail.png',
	'org.xfce.settings.manager': 'categories/16/preferences-desktop.png',
	'org.xfce.settings.appearance': 'apps/16/preferences-desktop-theme.png',
	'org.xfce.settings.editor': 'categories/16/preferences-system.png',
	'org.xfce.settings.default-applications': 'categories/16/preferences-system.png',
	'org.xfce.notification': 'apps/16/cs-notifications.png',
	'org.xfce.about': 'apps/16/help-browser.png',
	'org.xfce.screenshooter': 'devices/16/camera-photo.png',
	'applications-science': 'categories/16/applications-accessories.png',
	'preferences-desktop-screensaver': 'apps/16/preferences-desktop-screensaver.png',
	'gnome-disks': 'devices/16/drive-harddisk.png',
	'org.gnome.DiskUtility': 'devices/16/drive-harddisk.png',
	ristretto: 'mimetypes/16/image-x-generic.png',
	'org.xfce.ristretto': 'mimetypes/16/image-x-generic.png',
	remmina: 'apps/16/preferences-desktop-remote-desktop.png',
	'org.remmina.Remmina': 'apps/16/preferences-desktop-remote-desktop.png',
	'org.xfce.panel': 'categories/16/preferences-desktop.png',
	'org.xfce.xfwm4': 'apps/16/preferences-system-windows.png',
	'org.xfce.xfwm4-tweaks': 'apps/16/preferences-system-windows.png',
	'org.xfce.workspaces': 'apps/16/preferences-system-windows.png',
	'org.xfce.session': 'apps/16/preferences-system-session.png',
	'org.xfce.taskmanager': 'apps/16/utilities-system-monitor.png',
	'org.xfce.xfdesktop': 'apps/16/preferences-desktop-wallpaper.png',
};
for (const [name, path] of Object.entries(xfceIcons)) iconPaths.set(name, path);
// icons a module resolved itself (the native session's own theme files),
// with the larger files of the same icon as [url, width] (iconSrcset ())
const providedIcons = new Map<string, string>();
const providedLarger = new Map<string, ReadonlyArray<readonly [string, number]>>();
export const provideIcon = (name: string, url: string, larger: ReadonlyArray<readonly [string, number]> = []): void => {
	providedIcons.set(name, url);
	if (larger.length) providedLarger.set(url, [[url, 16], ...larger]);
};
export const fallbackIcon = 'mimetypes/16/application-x-executable.png';
// the 16px Tango files by icon name (the first context that has one wins)
let tangoNames: Map<string, string> | null = null;
const tangoIcon = (name: string): string | null => {
	if (!tangoNames) {
		tangoNames = new Map();
		for (const [context, names] of Object.entries(tangoIcons16))
			for (const icon of names.split(' '))
				if (icon && !tangoNames.has(icon)) tangoNames.set(icon, `${context}/16/${icon}.png`);
	}
	// GTK_ICON_LOOKUP_GENERIC_FALLBACK: "preferences-desktop-screensaver",
	// then "preferences-desktop", then "preferences"
	for (
		let candidate = name;
		candidate;
		candidate = candidate.includes('-') ? candidate.slice(0, candidate.lastIndexOf('-')) : ''
	) {
		const path = tangoNames.get(candidate);
		if (path) return path;
	}
	return null;
};

export const desktopIconName = (icon: string): string => {
	const match = tangoPath.exec(icon);
	if (!match) return icon;
	iconPaths.set(match[2], match[1]);
	return match[2];
};

// the icon of a desktop entry as vibeOS shows it: candidates in lookup order
// (an icon name resolves through the Tango theme's index, like GtkIconTheme)
export const iconCandidates = (icon: string): string[] => {
	if (!icon) return [fallbackIcon];
	if (/^(?:https?:|data:|blob:)/i.test(icon)) return [icon, fallbackIcon];
	if (getActiveIconTheme() === WINXP_ICON_THEME) {
		const xp = resolveWinxpIcon(icon);
		if (xp) return [xp, fallbackIcon];
	}
	const tango = tangoPath.exec(icon);
	if (tango) return [tango[1], fallbackIcon];
	if (webIconPath.test(icon)) return [icon, fallbackIcon];
	if (icon.startsWith('/')) return [providedIcons.get(icon) ?? fallbackIcon];
	const known = providedIcons.get(icon) ?? iconPaths.get(icon);
	if (known) return [known, fallbackIcon];
	const name = icon.replace(/\.(?:png|svg|xpm)$/, '');
	if (!/^[A-Za-z0-9_.+-]+$/.test(name)) return [fallbackIcon];
	const path = tangoIcon(name);
	return path ? [path, fallbackIcon] : [fallbackIcon];
};
export const entryIcon = (icon: string): string => iconCandidates(icon)[0];

// The lookup above gives a 16 px file. An image drawn larger (the HTML
// panel's 44 px launchers) also names larger files of the same icon in its
// srcset, so it is not a 16 px file scaled up: Tango at 44 and 88 px
// (tango/<context>/44 and 88, tooling/gen-tango-large.mjs), xfce4-panel's own
// icons at the sizes it installs, and the larger files a module provided.
let tangoLarge: Map<string, string> | null = null;
const largeTango = (context: string, name: string): string | null => {
	if (!tangoLarge) {
		tangoLarge = new Map();
		for (const [owner, tokens] of Object.entries(tangoLargeIcons))
			for (const token of tokens.split(' ')) {
				if (!token) continue;
				const [icon, file = `${owner}/${icon}`] = token.split(':');
				tangoLarge.set(`${owner}/${icon}`, file);
				// Tango2 and Debian's Tango file some names in other contexts
				if (!tangoLarge.has(icon)) tangoLarge.set(icon, file);
			}
	}
	return tangoLarge.get(`${context}/${name}`) ?? tangoLarge.get(name) ?? null;
};
const tangoFile =
	/(?:^|\/tango\/)(actions|apps|categories|devices|emblems|emotes|mimetypes|places|status)\/(16|22|24|32)\/([A-Za-z0-9_.+-]+)\.png$/;
const xfcePanelFile = /\/icons\/xfce4-panel\/(\d+)\/([A-Za-z0-9_.+-]+)\.png$/;
// the sizes of xfce4-panel's icons/ (public/icons/xfce4-panel/SOURCE)
const xfcePanelSizes = [16, 24, 32, 48, 64, 96, 128];
// a srcset with width descriptors, or '' for an icon with no larger file.
// The image's sizes attribute must give its CSS size, or the browser takes
// the largest file.
export const iconSrcset = (icon: string): string => {
	const url = iconUrl(icon);
	const path = url.split(/[?#]/)[0];
	if (path.includes(WINXP_ICON_BASE)) return '';
	let sources: ReadonlyArray<readonly [string, number]> = providedLarger.get(url) ?? [];
	const tango = sources.length ? null : tangoFile.exec(path);
	const panel = sources.length || tango ? null : xfcePanelFile.exec(path);
	if (tango) {
		const file = largeTango(tango[1], tango[3]);
		if (file) {
			const [context, name] = file.split('/');
			sources = [
				[url, Number(tango[2])],
				[iconUrl(`${context}/44/${name}.png`), 44],
				[iconUrl(`${context}/88/${name}.png`), 88],
			];
		}
	} else if (panel) {
		sources = xfcePanelSizes.map((size) => [url.replace(/\/\d+\/([^/]+)$/, `/${size}/$1`), size] as const);
	}
	return sources.map(([source, width]) => `${source} ${width}w`).join(', ');
};
// sets an image to an icon, falling back to the generic icon on a load error
export const setIconImage = (image: HTMLImageElement, icon: string): void => {
	const candidates = iconCandidates(icon);
	let index = 0;
	const apply = (candidate: string, keepExistingSrcset: boolean): void => {
		const url = iconUrl(candidate);
		if (!keepExistingSrcset || !image.srcset) {
			const sources = iconSrcset(candidate);
			if (sources) image.srcset = sources;
			else image.removeAttribute('srcset');
		}
		image.src = url;
	};
	image.onerror = () => {
		index++;
		if (index >= candidates.length) {
			image.onerror = null;
			return;
		}
		apply(candidates[index], false);
	};
	apply(candidates[0], true);
};

// All text/* and text-based application/* types inherit text/plain via
// shared-mime-info / mimeRegistry.ts, so declaring text/plain;application/x-zerosize;
// puts every IDE in Recommended Applications for 250+ text, config, and code types
// while letting org.xfce.mousepad.desktop stay the default unless changed by the user.
const ideMimeTypes: readonly string[] = [
	'text/plain',
	'application/x-zerosize',
];

const browserMimeTypes: readonly string[] = [
	'text/html',
	'application/xhtml+xml',
	'application/xml',
	'application/pdf',
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'image/svg+xml',
	'image/bmp',
	'image/x-icon',
	'image/avif',
	'audio/mpeg',
	'audio/wav',
	'audio/ogg',
	'audio/flac',
	'audio/webm',
	'audio/mp4',
	'video/mp4',
	'video/webm',
	'video/ogg',
	'x-scheme-handler/http',
	'x-scheme-handler/https',
];

const vibeosAppMimeTypes: Readonly<Record<string, readonly string[]>> = {
	vscode: ideMimeTypes,
	cursor: ideMimeTypes,
	antigravity: ideMimeTypes,
	darkmatter: ideMimeTypes,
	opencode: ideMimeTypes,
	claude: ideMimeTypes,
	browser: browserMimeTypes,
	msedge: browserMimeTypes,
	'text-editor': [
		'text/plain',
		'application/x-zerosize',
		'application/x-wine-extension-ini',
		'text/markdown',
		'application/json',
		'application/toml',
		'application/yaml',
		'text/x-log',
	],
	markdown: ['text/markdown', 'text/x-markdown'],
};

const vibeosAppAccepts: Readonly<Record<string, 'files' | 'urls'>> = {
	vscode: 'files',
	cursor: 'files',
	antigravity: 'files',
	darkmatter: 'files',
	opencode: 'files',
	claude: 'files',
	'text-editor': 'files',
	markdown: 'files',
	browser: 'urls',
	msedge: 'urls',
};

// the .desktop text of a vibeOS application
export const vibeosDesktopText = (app: Omit<VibeosApp, 'launch'>): string => {
	const accepts = app.accepts ?? vibeosAppAccepts[app.id];
	const mimeTypes = app.mimeTypes ?? vibeosAppMimeTypes[app.id];
	const exec = ['vibeos-open', app.id, ...(accepts === 'files' ? ['%F'] : accepts === 'urls' ? ['%U'] : [])];
	const values: Array<readonly [string, DesktopValue | undefined]> = [
		['Version', '1.5'],
		['Type', 'Application'],
		['Name', app.name],
		['GenericName', app.genericName],
		['Comment', app.comment],
		['Icon', desktopIconName(app.icon)],
		['Exec', exec.map(quoteExecArgument).join(' ')],
		['TryExec', 'vibeos-open'],
		['Terminal', false],
		['StartupNotify', false],
		['Categories', app.categories],
		['MimeType', mimeTypes?.length ? mimeTypes : undefined],
		['Keywords', app.keywords],
		['OnlyShowIn', app.onlyShowIn],
		['NoDisplay', app.noDisplay ? true : undefined],
		['X-vibeOS-AppId', app.id],
	];
	return serializeDesktopFile(values);
};

// upstream helper files of xfce4-settings (dialogs/mime-settings, commit
// aacc6077) and xfce4-session (xfce4-session-logout, commit f6e8535b), the
// top level items of the XFCE menu; xfce-open launches the preferred
// application, which vibeOS answers with its own (preferredApplications)
const helperFile = (lines: string[]): string =>
	['[Desktop Entry]', 'Version=1.0', 'Type=Application', ...lines].join('\n') + '\n';
export const xfceHelperFiles: Readonly<Record<string, string>> = {
	'xfce4-web-browser.desktop': helperFile([
		'Exec=xfce-open --launch WebBrowser %u',
		'Icon=org.xfce.webbrowser',
		'StartupNotify=true',
		'Terminal=false',
		'Categories=Network;X-XFCE;X-Xfce-Toplevel;',
		'Keywords=internet;web;browser;surf;explore;xfce;',
		'OnlyShowIn=XFCE;',
		'X-XFCE-MimeType=x-scheme-handler/http;x-scheme-handler/https;',
		'X-AppStream-Ignore=True',
		'Name=Web Browser',
		'Comment=Browse the web',
	]),
	'xfce4-file-manager.desktop': helperFile([
		'Exec=xfce-open --launch FileManager %u',
		'Icon=org.xfce.filemanager',
		'StartupNotify=true',
		'Terminal=false',
		'Categories=Utility;X-XFCE;X-Xfce-Toplevel;',
		'Keywords=file;manager;explorer;browse;filesystem;directory;folder;xfce;',
		'OnlyShowIn=XFCE;',
		'X-XFCE-MimeType=inode/directory;x-scheme-handler/trash;',
		'X-AppStream-Ignore=True',
		'Name=File Manager',
		'Comment=Browse the file system',
	]),
	'xfce4-terminal-emulator.desktop': helperFile([
		'Exec=xfce-open --launch TerminalEmulator',
		'Icon=org.xfce.terminalemulator',
		'StartupNotify=true',
		'Terminal=false',
		'Categories=Utility;X-XFCE;X-Xfce-Toplevel;',
		'Keywords=terminal;command line;shell;console;xfce;',
		'OnlyShowIn=XFCE;',
		'X-AppStream-Ignore=True',
		'Name=Terminal Emulator',
		'Comment=Use the command line',
	]),
	'xfce4-session-logout.desktop': helperFile([
		'Exec=xfce4-session-logout',
		'Icon=xfsm-logout',
		'StartupNotify=false',
		'Terminal=false',
		'Categories=System;X-XFCE;X-Xfce-Toplevel;',
		'Keywords=logout;exit;quit;shutdown;',
		'OnlyShowIn=XFCE;',
		'Name=Log Out',
		'Comment=Log out of the Xfce Desktop',
	]),
};

export interface ApplicationFile {
	path: string;
	text: string;
	// who provides it: vibeOS's own, an upstream XFCE file, a user install
	origin: 'vibeos' | 'xfce' | 'native' | 'user';
}

// a program the shell provides in JS (vibeos-open, xfce-open, ...), or the
// native session's programs (full build)
export type ProgramRunner = (argv: string[], entry: DesktopEntry | null) => boolean | Promise<boolean>;

interface RegistryState {
	api: DesktopAPI | null;
	locale: string;
	apps: Map<string, VibeosApp>;
	resolvers: Array<(appId: string) => VibeosApp | null>;
	// the files vibeOS writes into the system folder (and shows without a disk)
	system: Map<string, ApplicationFile>;
	// the files of the user folder vibeOS knows of without a disk (installs)
	user: Map<string, ApplicationFile>;
	// what the folders hold on disk, once read
	disk: { system: Map<string, ApplicationFile>; user: Map<string, ApplicationFile> } | null;
	programs: Map<string, ProgramRunner>;
	// the native PATH (programs in /usr/bin and /bin of the session's root)
	nativePath: Set<string>;
	nativeRunner: ProgramRunner | null;
	preferred: Record<string, string>;
	listeners: Set<() => void>;
	entries: Map<string, DesktopEntry> | null;
}

const state: RegistryState = {
	api: null,
	locale: (typeof navigator !== 'undefined' ? navigator.language : 'C') || 'C',
	apps: new Map(),
	resolvers: [],
	system: new Map(),
	user: new Map(),
	disk: null,
	programs: new Map(),
	nativePath: new Set(),
	nativeRunner: null,
	// the preferred applications xfce-open --launch starts (helpers.rc)
	preferred: { WebBrowser: 'browser', FileManager: 'file-manager', TerminalEmulator: 'terminal' },
	listeners: new Set(),
	entries: null,
};

const changed = (): void => {
	state.entries = null;
	for (const listener of [...state.listeners]) {
		try {
			listener();
		} catch (error) {
			console.error('vibeOS applications listener failed', error);
		}
	}
};
export const onApplicationsChanged = (listener: () => void): (() => void) => {
	state.listeners.add(listener);
	return () => state.listeners.delete(listener);
};

let changeQueued = false;
const queueChanged = (): void => {
	if (changeQueued) return;
	changeQueued = true;
	queueMicrotask(() => {
		changeQueued = false;
		changed();
	});
};

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

// the vibeOS applications (and the resolvers of dynamic ids: installed sites,
// WASM apps), replacing the earlier set
export const setVibeosApplications = (apps: readonly VibeosApp[]): void => {
	const files = new Map<string, ApplicationFile>();
	state.apps.clear();
	for (const app of apps) {
		if (!appIdPattern.test(app.id)) throw Error('Invalid application id: ' + app.id);
		const name = app.id.startsWith('native-') ? app.name.replace(/ \(native\)$/i, '') : app.name;
		const registered = name === app.name ? app : { ...app, name };
		state.apps.set(app.id, registered);
		const path = systemApplicationsDir + '/' + vibeosDesktopId(app.id);
		files.set(path, { path, text: vibeosDesktopText(registered), origin: 'vibeos' });
	}
	for (const [name, text] of Object.entries(xfceHelperFiles)) {
		const path = systemApplicationsDir + '/' + name;
		files.set(path, { path, text, origin: 'xfce' });
	}
	// a refresh that changes no file (the apps-changed event after the native
	// install) updates the launchers without writing the folder again
	const previous = [...state.system.values()].filter((file) => file.origin === 'vibeos');
	const unchanged =
		previous.length === [...files.values()].filter((file) => file.origin === 'vibeos').length &&
		[...files.values()].every((file) => {
			const old = state.system.get(file.path);
			return old?.origin === file.origin && old.text === file.text;
		});
	queueChanged();
	if (unchanged) return;
	for (const file of previous) state.system.delete(file.path);
	for (const file of files.values()) state.system.set(file.path, file);
	void syncSystemFolder();
};
export const addApplicationResolver = (resolve: (appId: string) => VibeosApp | null): void => {
	state.resolvers.push(resolve);
};

export const setDesktopApi = (api: DesktopAPI): void => {
	state.api = api;
};

// the upstream files of the native session (full build, nativeApplications.ts)
export const setNativeApplications = (
	files: ReadonlyArray<{ path: string; text: string }>,
	path: Iterable<string>,
	runner: ProgramRunner
): Promise<void> => {
	for (const [key, file] of [...state.system]) if (file.origin === 'native') state.system.delete(key);
	for (const file of files) state.system.set(file.path, { ...file, origin: 'native' });
	state.nativePath = new Set(path);
	state.nativeRunner = runner;
	queueChanged();
	// the folder sync that writes these files (a running sync passes once more)
	return syncSystemFolder();
};

// The full variant uses the upstream program for these application ids. The
// HTML implementation stays registered for internal callers and the lite build,
// but its launcher is not a second menu entry.
const nativeTwins: Readonly<Record<string, string>> = {
	'file-manager': 'thunar.desktop',
	'text-editor': 'org.xfce.mousepad.desktop',
	terminal: 'xfce4-terminal.desktop',
	'app-finder': 'xfce4-appfinder.desktop',
	'settings-manager': 'xfce4-settings-manager.desktop',
	'settings-appearance': 'xfce4-appearance-settings.desktop',
	'settings-editor': 'xfce4-settings-editor.desktop',
	// the HTML Window Manager page gives way to xfwm4-settings; both write
	// the xfwm4 channel, which xfwmBridge.ts keeps in step with xfconfd
	'settings-window-manager': 'xfce-wm-settings.desktop',
};
const nativeDesktopAvailable = (id: string): boolean =>
	state.nativeRunner != null && state.system.get(systemApplicationsDir + '/' + id)?.origin === 'native';
const nativeTwinAvailable = (appId: string): boolean => {
	const id = nativeTwins[appId];
	return id !== undefined && nativeDesktopAvailable(id);
};
const suppressedSystemFile = (path: string): boolean => {
	const name = fileName(path);
	return Object.keys(nativeTwins).some((appId) => vibeosDesktopId(appId) === name && nativeTwinAvailable(appId));
};

export const registerProgram = (name: string, runner: ProgramRunner): void => {
	state.programs.set(name, runner);
};

const programAvailable = (program: string): boolean => {
	const name = program.includes('/') ? program.slice(program.lastIndexOf('/') + 1) : program;
	if (program.includes('/') && !/^\/(?:usr\/)?bin\//.test(program)) return false;
	return state.programs.has(name) || state.nativePath.has(name);
};

// the files the menus are made of: the disk's once read, else the known ones;
// a user file shadows the system file of the same desktop file id
const currentFiles = (): ApplicationFile[] => {
	const byId = new Map<string, ApplicationFile>();
	const system = state.disk?.system ?? state.system;
	const user = state.disk?.user ?? state.user;
	for (const file of system.values()) byId.set(fileName(file.path), file);
	for (const file of user.values()) byId.set(fileName(file.path), file);
	return [...byId.values()];
};

export const applicationEntries = (): Map<string, DesktopEntry> => {
	if (state.entries) return state.entries;
	const entries = new Map<string, DesktopEntry>();
	for (const file of currentFiles()) {
		if (!file.path.endsWith('.desktop')) continue;
		const id = fileName(file.path);
		const entry = desktopEntryFromText(id, file.path, file.text, state.locale);
		if (entry) entries.set(id, entry);
	}
	state.entries = entries;
	return entries;
};
export const applicationEntry = (id: string): DesktopEntry | null => applicationEntries().get(id) ?? null;
export const applicationOrigin = (entry: DesktopEntry): ApplicationFile['origin'] | null =>
	(state.disk?.user ?? state.user).get(entry.path)?.origin ??
	(state.disk?.system ?? state.system).get(entry.path)?.origin ??
	null;

// demos and the retired per-app runtimes. They stay launchable by id, but they
// are not menu items on the full build, including after the HTML shell returns.
const hiddenFromMenu = (appId: string): boolean =>
	appId === 'windowtest' ||
	appId === 'js-terminal' ||
	appId === 'transcript' ||
	appId === 'native-gtk' ||
	appId === 'native-panel' ||
	appId === 'native-xfce-session' ||
	appId === 'native-xfce-desktop' ||
	appId === 'native-xfdesktop';

const htmlShell = (): boolean => {
	const shell = document.getElementById('vibeos-root')?.dataset.nativeShell;
	return shell == null || shell === 'legacy';
};

// garcon's visibility: NoDisplay, Hidden, OnlyShowIn/NotShowIn for XFCE,
// and a TryExec or Exec program that exists
export const entryVisible = (entry: DesktopEntry): boolean => {
	const opened = entry.argv?.[0] === 'vibeos-open' ? (entry.argv[1] ?? '') : '';
	if (entry.noDisplay || entry.hidden) {
		// full-build HTML launchers are NoDisplay so the native menu stays native.
		// the HTML shell, including a failed native start, shows them again.
		const restore = htmlShell() && opened !== '' && !hiddenFromMenu(opened) && !nativeTwinAvailable(opened);
		if (!restore) return false;
	}
	if (entry.argv?.[0] === 'vibeos-open' && nativeTwinAvailable(entry.argv[1] ?? '')) return false;
	if (entry.onlyShowIn.length && !entry.onlyShowIn.includes(currentDesktop)) return false;
	if (entry.notShowIn.includes(currentDesktop)) return false;
	if (entry.type !== 'Application') return entry.type === 'Link';
	if (entry.tryExec && !programAvailable(entry.tryExec)) return false;
	return !!entry.argv && programAvailable(entry.argv[0]);
};

export const applicationsMenu = (): MenuNodeMenu =>
	buildMenu(parseMenuFile(xfceApplicationsMenu), {
		entries: applicationEntries(),
		directories: parseDirectoryFiles(xfceDirectoryFiles, state.locale),
		visible: entryVisible,
		locale: state.locale,
	});

const appFor = (appId: string): VibeosApp | null => {
	const known = state.apps.get(appId);
	if (known) return known;
	for (const resolve of state.resolvers) {
		const app = resolve(appId);
		if (app) return app;
	}
	return null;
};

const failure = (message: string): void => {
	console.warn('vibeOS: ' + message);
	const api = state.api;
	if (!api) return;
	api.openWindow({
		title: 'Launch Error',
		icon: iconUrl('status/16/dialog-error.png'),
		width: 420,
		height: 150,
		resizable: false,
		position: 'center',
		render: (win) => {
			const body = document.createElement('div');
			body.className = 'vo-app-root vo-launch-error';
			const text = document.createElement('p');
			text.textContent = message;
			const close = document.createElement('button');
			close.type = 'button';
			close.className = 'vo-app-button';
			close.textContent = 'Close';
			close.addEventListener('click', () => win.close());
			body.append(text, close);
			win.content.replaceChildren(body);
		},
	});
};

// vibeos-open <app-id> [args]
export const openVibeosApp = (appId: string, args: readonly string[] = []): boolean => {
	const twinId = nativeTwins[appId];
	if (twinId && nativeDesktopAvailable(twinId)) {
		const twin = applicationEntry(twinId);
		if (twin) {
			void launchEntry(twin, args);
			return true;
		}
	}
	const app = appFor(appId);
	if (!app) return false;
	launchingApp = app.id;
	try {
		app.launch(args);
	} finally {
		launchingApp = null;
	}
	return true;
};

// the vibeOS application whose launch is running: the windows it opens are
// that application's, whatever app id their WindowSpec gives
let launchingApp: string | null = null;

// the desktop id (vibeos-<app-id>, no .desktop) of the application a new HTML
// window belongs to, or ''. The native shell sends it as the window's class
// id, so Docklike and the panel tasklist find the desktop file and its Icon;
// a window app id like 'settings' or '' matches no desktop file.
export const windowDesktopId = (specAppId: string | undefined): string => {
	for (const id of [launchingApp, specAppId]) {
		if (!id) continue;
		const name = vibeosDesktopId(id);
		if (applicationEntry(name)) return name.slice(0, -'.desktop'.length);
	}
	return '';
};

// runs an expanded command line the way xfce_spawn () does: the programs the
// shell provides, else the native session's, else ENOENT
export const runCommand = async (argv: readonly string[], entry: DesktopEntry | null = null): Promise<boolean> => {
	const program = argv[0] ?? '';
	const name = program.slice(program.lastIndexOf('/') + 1);
	const builtin = state.programs.get(name);
	if (builtin) return builtin([...argv], entry);
	if (state.nativeRunner && state.nativePath.has(name)) return state.nativeRunner([...argv], entry);
	failure(`Failed to execute child process “${program}” (No such file or directory)`);
	return false;
};

// starts an application with the files or URLs to open (none: just start it)
export const launchEntry = async (entry: DesktopEntry, targets: readonly string[] = []): Promise<boolean> => {
	if (entry.type === 'Link') {
		if (entry.url && state.api) state.api.openBrowser(entry.url);
		return !!entry.url;
	}
	if (!entry.argv) {
		failure(`“${entry.name}” has no valid command line`);
		return false;
	}
	const context = { name: entry.name, icon: entry.icon, location: entry.path };
	// %f and %u take one target: the program starts once per target (garcon)
	if (targets.length > 1 && execTakesTargets(entry.argv) && !execTakesMany(entry.argv)) {
		let ok = true;
		for (const target of targets) ok = (await runCommand(expandExec(entry.argv, [target], context), entry)) && ok;
		return ok;
	}
	return runCommand(expandExec(entry.argv, targets, context), entry);
};

export const launchAction = async (entry: DesktopEntry, actionId: string): Promise<boolean> => {
	const action = entry.actions.find((item) => item.id === actionId);
	const argv = action ? parseExec(action.exec) : null;
	if (!argv) return false;
	return runCommand(
		expandExec(argv, [], { name: action?.name ?? entry.name, icon: entry.icon, location: entry.path }),
		entry
	);
};

// a desktop file id, a vibeOS app id or a program name
export const launchApplication = async (name: string, targets: readonly string[] = []): Promise<boolean> => {
	const entry = applicationEntry(name) ?? applicationEntry(vibeosDesktopId(name));
	if (entry) return launchEntry(entry, targets);
	if (openVibeosApp(name, targets)) return true;
	return runCommand([name, ...targets]);
};

const builtinPrograms = (): void => {
	registerProgram('vibeos-open', (argv) => {
		const appId = argv[1] ?? '';
		if (openVibeosApp(appId, argv.slice(2))) return true;
		failure(`vibeos-open: no application “${appId}”`);
		return false;
	});
	// xfce-open --launch TYPE [PARAMETER]: the preferred application of TYPE
	registerProgram('xfce-open', (argv) => {
		const args = argv.slice(1);
		if (args[0] === '--launch') {
			const type = args[1] ?? '';
			const appId = state.preferred[type];
			if (appId && openVibeosApp(appId, args.slice(2))) return true;
			failure(`No preferred application for “${type}”`);
			return false;
		}
		// xfce-open URL...: web addresses in the browser, files in the file manager
		for (const target of args) {
			if (/^https?:/i.test(target)) openVibeosApp(state.preferred.WebBrowser, [target]);
			else openVibeosApp(state.preferred.FileManager, [target]);
		}
		return true;
	});
};
builtinPrograms();

// the menu as the legacy shell renders it: submenus with their .directory
// label and icon, separators, and items that launch their entry
export const menuAppEntries = (node: MenuNodeMenu = applicationsMenu()): AppEntry[] => {
	return node.items.map((item: MenuNode): AppEntry => {
		if (item.kind === 'separator') return { label: '', icon: '', separator: true };
		if (item.kind === 'menu')
			return {
				label: item.label,
				icon: entryIcon(item.icon),
				description: item.comment,
				children: menuAppEntries(item),
			};
		const entry = item.entry;
		return {
			label: entry.name,
			genericName: entry.genericName || undefined,
			icon: entryIcon(entry.icon),
			iconName: entry.icon,
			description: entry.comment || undefined,
			desktopId: entry.id,
			action: () => void launchEntry(entry),
		};
	});
};

// every visible application, by name (the app finder's list)
export const visibleApplications = (): DesktopEntry[] => {
	const collator = new Intl.Collator(state.locale.replace('_', '-'), { sensitivity: 'base' });
	return [...applicationEntries().values()]
		.filter((entry) => entry.type === 'Application' && entryVisible(entry))
		.sort((a, b) => collator.compare(a.name, b.name));
};

// --- the folder on the kernel's file system -----------------------------

type KernelFs = Awaited<ReturnType<typeof getKernel>>['fs'];
let fsPromise: Promise<KernelFs | null> | null = null;
const kernelFs = (): Promise<KernelFs | null> => {
	fsPromise ??= getKernel()
		.then((kernel) => kernel.fs)
		.catch(() => null);
	return fsPromise;
};
let unsubscribeFs: (() => void) | null = null;
let syncing: Promise<void> | null = null;
let syncAgain = false;

// written: the texts a sync pass wrote or found current, so its rescan does
// not read them back (every call is a locked round trip to the file system)
const writeIfChanged = async (
	fs: KernelFs,
	path: string,
	text: string,
	written?: Map<string, string>,
	existingNames?: ReadonlySet<string>
): Promise<void> => {
	let current = false;
	if (!existingNames || existingNames.has(fileName(path))) {
		try {
			current = (await fs.readFile(path)) === text;
		} catch {
			// missing or unreadable: write it
		}
	}
	if (!current) await fs.writeFile(path, text);
	written?.set(path, text);
};

const readFolder = async (
	fs: KernelFs,
	dir: string,
	origin: (name: string) => ApplicationFile['origin'],
	written?: ReadonlyMap<string, string>
): Promise<Map<string, ApplicationFile>> => {
	const result = new Map<string, ApplicationFile>();
	let names: string[] = [];
	try {
		names = await fs.readdir(dir);
	} catch {
		return result;
	}
	const files = names.filter((name) => name.endsWith('.desktop')).sort();
	const texts = await Promise.all(
		files.map(async (name) => {
			const path = dir + '/' + name;
			const known = written?.get(path);
			if (known !== undefined) return known;
			try {
				return await fs.readFile(path);
			} catch {
				// a directory or an unreadable file is not an application
				return null;
			}
		})
	);
	files.forEach((name, index) => {
		const text = texts[index];
		const path = dir + '/' + name;
		if (text !== null) result.set(path, { path, text, origin: origin(name) });
	});
	return result;
};

const rescan = async (fs: KernelFs, written?: ReadonlyMap<string, string>): Promise<void> => {
	const known = (path: string): ApplicationFile['origin'] => state.system.get(path)?.origin ?? 'user';
	const [system, user] = await Promise.all([
		readFolder(fs, systemApplicationsDir, (name) => known(systemApplicationsDir + '/' + name), written),
		readFolder(fs, userApplicationsDir, () => 'user'),
	]);
	state.disk = { system, user };
	changed();
};

// The native session runs with LANG=C.UTF-8 (vibeos-session.mjs), so Garcon
// reads only the untranslated keys. Upstream XFCE files carry up to 26 KB of
// translations each, and xfce4-panel reads all 81 files of this folder twice
// in 1 KB and 4 KB pieces before its first paint, one file system round trip
// per piece. The mirror keeps the untranslated keys and those of the page's
// locale (in case the session follows it later).
const untranslated = (text: string): string => {
	const keep = new Set(localeVariants(state.locale));
	return text
		.split('\n')
		.filter((line) => {
			const match = /^[A-Za-z0-9-]+\[([^\]]+)\]\s*=/.exec(line);
			if (!match) return true;
			return keep.has(match[1].replace(/\.[^@]*/, ''));
		})
		.join('\n');
};

// Static app icons (/stomp-bookmarks/icons/* and /electron-apps/*) live on the host
// web server, not inside the guest rootfs. Stage them into nativeIconsDir so
// GuestIconLookup and ApplicationsMenuPlugin can open them directly by absolute guest path.
const stagedNativeIcons = new Set<string>();
const nativeIconsVersionKey = 'vibeos.native-icons.version';
const nativeIconsVersion = '4';
const stageWinxpIconTheme = async (fs: KernelFs): Promise<void> => {
	const themeDir = `${nativeIconsDir}/${WINXP_ICON_THEME}`;
	const indexPath = `${themeDir}/index.theme`;
	const cachePath = `${themeDir}/icon-theme.cache`;
	try {
		await fs.mkdir(themeDir, { recursive: true });
		if (!(await fs.exists(indexPath))) {
			await fs.writeFile(indexPath, winxpIndexTheme);
		}
		if (!(await fs.exists(cachePath))) {
			await fs.writeFileBytes(cachePath, new Uint8Array(0));
		}
	} catch (error) {
		console.warn('vibeOS: could not stage Windows XP icon theme index', error);
	}
};

/**
 * Stages a static web icon (for example `/electron-apps/darkmatter/icon.png`)
 * into `nativeIconsDir` inside the guest filesystem so native `xfdesktop` and
 * GTK menus can open it by absolute guest path, and registers the web URL in
 * `providedIcons` for HTML desktop fallbacks.
 */
export const ensureNativeIconPath = async (fs: KernelFs, webPath: string): Promise<string> => {
	const match = webIconPath.exec(webPath);
	if (!match || match[1].includes('..')) return webPath;
	const guestPath = nativeIconsDir + '/' + match[1];
	provideIcon(guestPath, assetUrl(webPath));
	if (stagedNativeIcons.has(guestPath)) return guestPath;
	try {
		if (await fs.exists(guestPath)) {
			stagedNativeIcons.add(guestPath);
			return guestPath;
		}
		const response = await fetch(assetUrl(webPath));
		if (!response.ok) return webPath;
		const bytes = new Uint8Array(await response.arrayBuffer());
		const slash = guestPath.lastIndexOf('/');
		if (slash > 0) await fs.mkdir(guestPath.slice(0, slash), { recursive: true });
		await fs.writeFileBytes(guestPath, bytes);
		stagedNativeIcons.add(guestPath);
		return guestPath;
	} catch (error) {
		console.warn('vibeOS: could not stage native icon ' + webPath, error);
		return webPath;
	}
};

const stageNativeIcons = async (fs: KernelFs, files: Iterable<ApplicationFile>): Promise<void> => {
	await stageWinxpIconTheme(fs);
	const needed = new Map<string, string>();
	for (const file of files) {
		const entry = desktopEntryFromText('icon', file.path, file.text, 'C');
		const match = entry?.icon ? webIconPath.exec(entry.icon) : null;
		if (!match || match[1].includes('..')) continue;
		const guestPath = nativeIconsDir + '/' + match[1];
		needed.set(guestPath, entry!.icon);
	}
	if (!needed.size) return;
	let forceRefresh = false;
	try {
		forceRefresh = localStorage.getItem(nativeIconsVersionKey) !== nativeIconsVersion;
	} catch {
		// storage unavailable
	}
	await fs.mkdir(nativeIconsDir, { recursive: true });
	await Promise.all(
		[...needed].map(async ([guestPath, webPath]) => {
			provideIcon(guestPath, assetUrl(webPath));
			if (!forceRefresh && stagedNativeIcons.has(guestPath)) return;
			try {
				if (!forceRefresh && (await fs.exists(guestPath))) {
					stagedNativeIcons.add(guestPath);
					return;
				}
				const response = await fetch(assetUrl(webPath));
				if (!response.ok) return;
				const bytes = new Uint8Array(await response.arrayBuffer());
				const slash = guestPath.lastIndexOf('/');
				if (slash > 0) await fs.mkdir(guestPath.slice(0, slash), { recursive: true });
				await fs.writeFileBytes(guestPath, bytes);
				stagedNativeIcons.add(guestPath);
			} catch (error) {
				console.warn('vibeOS: could not stage native icon ' + webPath, error);
			}
		})
	);
	if (forceRefresh) {
		try {
			localStorage.setItem(nativeIconsVersionKey, nativeIconsVersion);
		} catch {
			// storage unavailable
		}
	}
};

// The session's own themes have every org.xfce.* icon the upstream files name
// (each program's tree and wasm/xfce/vibeos-session-wasm/icon-data.mjs), so
// the native menu keeps those names, as on a stock XFCE. Their Tango
// counterparts in xfceIcons are for the HTML menus only: written into this
// folder, which comes first in XDG_DATA_DIRS, they replaced Appearance's,
// the Settings Manager's and the other settings icons with generic ones, and
// Notifications with cs-notifications, a name no session theme has (GTK drew
// image-missing). Only a name the session lacks takes its Tango counterpart.
const nativeMirrorText = (file: ApplicationFile): string => {
	const text = untranslated(file.text);
	const entry = desktopEntryFromText('icon', file.path, text, 'C');
	if (!entry?.icon || entry.icon.startsWith('org.xfce.')) return text;
	const webIcon = webIconPath.exec(entry.icon);
	if (webIcon) {
		const guestPath = nativeIconsDir + '/' + webIcon[1];
		if (stagedNativeIcons.has(guestPath)) return text.replace(/^Icon=.*$/m, 'Icon=' + guestPath);
		const fallback = entry.categories.includes('Game') ? 'applications-games' : 'applications-internet';
		return text.replace(/^Icon=.*$/m, 'Icon=' + fallback);
	}
	if (/^(?:https?:|data:)/i.test(entry.icon)) {
		const fallback = entry.categories.includes('Game')
			? 'applications-games'
			: entry.categories.includes('WebBrowser')
				? 'internet-web-browser'
				: 'text-html';
		return text.replace(/^Icon=.*$/m, 'Icon=' + fallback);
	}
	const path = xfceIcons[entry.icon];
	if (!path) return text;
	const name = fileName(path).replace(/\.png$/, '');
	return text.replace(/^Icon=.*$/m, 'Icon=' + name);
};

type KernelVfs = Awaited<ReturnType<typeof getKernel>>['vfs'];
const writeTextBatch = async (
	fs: KernelFs,
	vfs: KernelVfs | null,
	entries: ReadonlyArray<readonly [path: string, text: string]>,
	written?: Map<string, string>,
	existingByDir?: ReadonlyMap<string, ReadonlySet<string>>
): Promise<void> => {
	if (!entries.length) return;
	if (vfs?.writeTextBatch) {
		await vfs.writeTextBatch(entries);
		if (written) for (const [path, text] of entries) written.set(path, text);
		return;
	}
	await Promise.all(
		entries.map(([path, text]) => {
			const dir = path.slice(0, path.lastIndexOf('/')) || '/';
			return writeIfChanged(fs, path, text, written, existingByDir?.get(dir));
		})
	);
};

const syncNativeFolder = async (fs: KernelFs, vfs: KernelVfs | null): Promise<void> => {
	if (!state.nativeRunner) return;
	await fs.mkdir(nativeApplicationsDir, { recursive: true });
	const mirrored: ApplicationFile[] = [];
	for (const file of state.system.values()) {
		// native files include entries that are not in the root image (Mousepad).
		// Garcon reads this directory. The /usr/share/applications listing can stay the image.
		if (file.origin !== 'vibeos' && file.origin !== 'xfce' && file.origin !== 'native') continue;
		if (suppressedSystemFile(file.path)) continue;
		mirrored.push(file);
	}
	const buildWanted = (): Map<string, string> => {
		const wanted = new Map<string, string>();
		for (const file of mirrored) wanted.set(fileName(file.path), nativeMirrorText(file));
		// panel launchers keep the old desktop ids. Hidden aliases resolve those
		// files to their native programs without putting twins back in the menus.
		for (const [appId, nativeId] of Object.entries(nativeTwins)) {
			if (!nativeTwinAvailable(appId)) continue;
			const native = state.system.get(systemApplicationsDir + '/' + nativeId);
			if (!native) continue;
			const text = nativeMirrorText(native)
				.replace(/^NoDisplay=.*$/gim, '')
				.replace('[Desktop Entry]\n', '[Desktop Entry]\nNoDisplay=true\n');
			wanted.set(vibeosDesktopId(appId), text);
		}
		return wanted;
	};
	const wanted = buildWanted();
	const existingNative = new Set<string>(await fs.readdir(nativeApplicationsDir).catch(() => []));
	await writeTextBatch(
		fs,
		vfs,
		[...wanted].map(([name, text]) => [nativeApplicationsDir + '/' + name, text] as const),
		undefined,
		new Map([[nativeApplicationsDir, existingNative]])
	);
	const stale = [...existingNative].filter((name) => name.endsWith('.desktop') && !wanted.has(name));
	await Promise.all(stale.map((name) => fs.rm(nativeApplicationsDir + '/' + name)));
	// Stage web icons asynchronously so slow OPFS writes in Firefox never delay
	// populating the Applications menu .desktop files; update changed entries once staged.
	void stageNativeIcons(fs, mirrored)
		.then(async () => {
			const updated = buildWanted();
			const changedEntries: Array<readonly [string, string]> = [];
			for (const [name, nextText] of updated) {
				if (wanted.get(name) !== nextText) {
					changedEntries.push([nativeApplicationsDir + '/' + name, nextText] as const);
				}
			}
			if (changedEntries.length) {
				await writeTextBatch(fs, vfs, changedEntries);
			}
		})
		.catch((error) => {
			console.warn('vibeOS: background native icon staging warning', error);
		});
};

const cliAppLaunchers: ReadonlyArray<readonly [command: string, appId: string]> = [
	['vesktop', 'vesktop'],
	['code', 'vscode'],
	['claude-desktop', 'claude'],
	['antigravity', 'antigravity'],
	['darkmatter', 'darkmatter'],
	['opencode-desktop', 'opencode'],
	['cursor', 'cursor'],
];
// Remove older GUI wrapper scripts that shadowed /bin/claude and /bin/opencode CLIs.
const obsoleteCliWrappers = ['claude', 'opencode'] as const;
const cliLauncherDirs = ['/usr/local/bin', appHomeDir + '/.local/bin'] as const;
let cliLaunchersSeeded = false;

const syncCliLaunchers = async (fs: KernelFs): Promise<void> => {
	if (cliLaunchersSeeded) return;
	const vfs = await getKernel()
		.then((kernel) => kernel.vfs)
		.catch(() => null);
	await Promise.all(
		cliLauncherDirs.map(async (dir) => {
			try {
				await fs.mkdir(dir, { recursive: true });
				await Promise.all(
					obsoleteCliWrappers.map(async (name) => {
						const path = dir + '/' + name;
						try {
							const text = await fs.readFile(path);
							if (text.includes('exec vibeos-open ')) {
								await fs.rm(path);
							}
						} catch {
							// not present
						}
					})
				);
				await Promise.all(
					cliAppLaunchers.map(async ([command, appId]) => {
						const path = dir + '/' + command;
						const script = `#!/bin/sh\nexec vibeos-open ${appId} "$@"\n`;
						await writeIfChanged(fs, path, script);
						if (vfs) await vfs.chmod(path, 0o755);
					})
				);
			} catch {
				// skip read-only or unavailable PATH directories
			}
		})
	);
	cliLaunchersSeeded = true;
};

// writes the system folder (vibeOS's files, the XFCE helpers, the native
// session's files, garcon's menu and .directory files) and reads both
// folders back; later changes on disk (a file a user writes or deletes)
// update the menus
export const syncSystemFolder = (): Promise<void> => {
	if (syncing) {
		syncAgain = true;
		return syncing;
	}
	syncing = (async () => {
		const fs = await kernelFs();
		if (!fs) return;
		performance.mark('vibeos:folder-sync');
		do {
			syncAgain = false;
			try {
				await Promise.all(
					[
						systemApplicationsDir,
						userApplicationsDir,
						nativeApplicationsDir,
						desktopDirectoriesPath,
						xfceApplicationsMenuPath.slice(0, xfceApplicationsMenuPath.lastIndexOf('/')),
					].map((dir) => fs.mkdir(dir, { recursive: true }))
				);
				// the files are independent: batch them into a single exclusive OPFS
				// journal publish when the guest filesystem backend supports it.
				const vfs = await getKernel()
					.then((kernel) => kernel.vfs)
					.catch(() => null);
				const [existingDirs, existingSystem] = await Promise.all([
					fs.readdir(desktopDirectoriesPath).then((names) => new Set(names)).catch(() => new Set<string>()),
					fs.readdir(systemApplicationsDir).then((names) => new Set(names)).catch(() => new Set<string>()),
				]);
				const written = new Map<string, string>();
				const menuEntries: Array<readonly [string, string]> = [
					[xfceApplicationsMenuPath, xfceApplicationsMenu],
					...Object.entries(xfceDirectoryFiles).map(
						([name, text]) => [desktopDirectoriesPath + '/' + name, text] as const
					),
				];
				await writeTextBatch(
					fs,
					vfs,
					menuEntries,
					written,
					new Map([[desktopDirectoriesPath, existingDirs]])
				);
				// Populate Garcon's overlay directory before /usr/share/applications so
				// slow per-file OPFS syncs never delay xfce4-panel menus in Firefox.
				await syncNativeFolder(fs, vfs);
				const systemEntries: Array<readonly [string, string]> = [...state.system.values()]
					.filter((file) => !suppressedSystemFile(file.path))
					.map((file) => [file.path, file.text] as const);
				await writeTextBatch(
					fs,
					vfs,
					systemEntries,
					written,
					new Map([[systemApplicationsDir, existingSystem]])
				);
				// a vibeos-*.desktop file vibeOS wrote earlier and no longer provides,
				// or whose native twin now takes its place
				const stale = [...existingSystem]
					.map((name) => systemApplicationsDir + '/' + name)
					.filter(
						(path) =>
							fileName(path).startsWith('vibeos-') &&
							path.endsWith('.desktop') &&
							(!state.system.has(path) || suppressedSystemFile(path))
					);
				await Promise.all(stale.map((path) => fs.rm(path)));
				// CLI launchers and legacy user file migration are not needed for first paint.
				void Promise.all([syncCliLaunchers(fs), migrateUserFiles(fs)]).catch((error) =>
					console.warn('vibeOS: background app sync warning', error)
				);
				await rescan(fs, written);
			} catch (error) {
				console.warn('vibeOS: could not write the applications folder', error);
			}
		} while (syncAgain);
		performance.mark('vibeos:folder-synced');
		if (!unsubscribeFs) {
			let timer = 0;
			unsubscribeFs = fs.subscribe((event) => {
				const paths = [event.path, event.previousPath ?? ''];
				if (
					!paths.some(
						(path) =>
							path.startsWith(systemApplicationsDir + '/') ||
							path.startsWith(userApplicationsDir + '/') ||
							path === userApplicationsDir
					)
				)
					return;
				clearTimeout(timer);
				timer = window.setTimeout(() => void rescan(fs), 120);
			});
		}
	})().finally(() => {
		syncing = null;
	});
	return syncing;
};

// the user's files: installs write them when they happen; without a disk the
// registry keeps them in memory
const migrationKey = 'vibeos.applications.user-files.v1';
let userSeed: () => ReadonlyArray<{ name: string; text: string }> = () => [];
export const setUserApplicationSeed = (seed: () => ReadonlyArray<{ name: string; text: string }>): void => {
	userSeed = seed;
	refreshUserApplications();
};
export const refreshUserApplications = (): void => {
	state.user.clear();
	for (const file of userSeed()) {
		const path = userApplicationsDir + '/' + file.name;
		state.user.set(path, { path, text: file.text, origin: 'user' });
	}
	queueChanged();
};
// installs from before the applications folder get their files once
const migrateUserFiles = async (fs: KernelFs): Promise<void> => {
	try {
		if (localStorage.getItem(migrationKey)) return;
	} catch {
		return;
	}
	for (const file of userSeed()) {
		const path = userApplicationsDir + '/' + file.name;
		if (!(await fs.exists(path))) await fs.writeFile(path, file.text);
	}
	try {
		localStorage.setItem(migrationKey, '1');
	} catch {
		// storage unavailable: the files are written again next time if missing
	}
};

export const installUserApplication = async (name: string, text: string): Promise<void> => {
	if (!/^[A-Za-z0-9_.-]+\.desktop$/.test(name)) throw Error('Invalid desktop file name');
	const path = userApplicationsDir + '/' + name;
	state.user.set(path, { path, text, origin: 'user' });
	queueChanged();
	const fs = await kernelFs();
	if (!fs) return;
	await fs.mkdir(userApplicationsDir, { recursive: true });
	await fs.writeFile(path, text);
	await rescan(fs);
};

export const removeUserApplication = async (name: string): Promise<void> => {
	const path = userApplicationsDir + '/' + name;
	state.user.delete(path);
	queueChanged();
	const fs = await kernelFs();
	if (!fs) return;
	if (await fs.exists(path)) await fs.rm(path);
	await rescan(fs);
};

// --- the page API and the shell command ---------------------------------

export interface VibeosAppsApi {
	list(): Array<{
		id: string;
		appId: string | null;
		name: string;
		genericName: string;
		comment: string;
		icon: string;
		exec: string;
		categories: string[];
		path: string;
		visible: boolean;
	}>;
	launch(name: string, args?: string[]): Promise<boolean>;
	open(appId: string, args?: string[]): boolean;
	menu(): unknown;
	desktopFile(id: string): string | null;
	folder(): Record<string, string>;
	synced(): Promise<void>;
}

const menuJson = (node: MenuNodeMenu): unknown => ({
	name: node.label,
	items: node.items.map((item) =>
		item.kind === 'separator' ? '---' : item.kind === 'menu' ? menuJson(item) : item.entry.id
	),
});

export const vibeosAppsApi: VibeosAppsApi = {
	list: () =>
		[...applicationEntries().values()].map((entry) => ({
			id: entry.id,
			appId: entry.argv?.[0] === 'vibeos-open' ? (entry.argv[1] ?? null) : null,
			name: entry.name,
			genericName: entry.genericName,
			comment: entry.comment,
			icon: entry.icon,
			exec: entry.exec,
			categories: entry.categories,
			path: entry.path,
			visible: entryVisible(entry),
		})),
	launch: (name, args = []) => launchApplication(name, args),
	open: (appId, args = []) => openVibeosApp(appId, args),
	menu: () => menuJson(applicationsMenu()),
	desktopFile: (id) => {
		const entry = applicationEntry(id);
		return entry ? entry.text : null;
	},
	// the folder as vibeOS knows it, path to text, with garcon's menu and the
	// .directory files it writes beside it (the export of an in-memory registry
	// when there is no kernel file system)
	folder: () =>
		Object.fromEntries([
			...currentFiles().map((file) => [file.path, file.text]),
			[xfceApplicationsMenuPath, xfceApplicationsMenu],
			...Object.entries(xfceDirectoryFiles).map(([name, text]) => [desktopDirectoriesPath + '/' + name, text]),
		]),
	synced: () => syncing ?? Promise.resolve(),
};

// vibeos-open and xfce-open in the dsh shell (host binaries of the kernel's
// process manager, like git and ps)
const registerShellCommands = async (): Promise<void> => {
	let manager: Awaited<ReturnType<typeof getKernel>>['manager'];
	try {
		manager = (await getKernel()).manager;
	} catch {
		return;
	}
	const usage = 'usage: vibeos-open APP-ID [ARGUMENT...]\n       vibeos-open --list\n';
	const run = (args: readonly string[]): { stdout: string; stderr: string; status: number } => {
		if (!args.length || args[0] === '--help' || args[0] === '-h')
			return { stdout: usage, stderr: '', status: args.length ? 0 : 2 };
		if (args[0] === '--list') {
			const lines = [...applicationEntries().values()]
				.filter((entry) => entry.argv?.[0] === 'vibeos-open')
				.map((entry) => `${entry.argv?.[1] ?? ''}\t${entry.name}`)
				.sort();
			return { stdout: lines.join('\n') + '\n', stderr: '', status: 0 };
		}
		if (!appFor(args[0])) return { stdout: '', stderr: `vibeos-open: no application “${args[0]}”\n`, status: 1 };
		openVibeosApp(args[0], args.slice(1));
		return { stdout: '', stderr: '', status: 0 };
	};
	// the shell runs a host binary in place; kernel.spawn () needs the streaming kind
	manager.registerHostBinary('vibeos-open', ({ args }) => run(args));
	manager.registerStreamingHostBinary('vibeos-open', ({ args, stdout, stderr }) => ({
		exit: (async () => {
			const result = run(args);
			const encoder = new TextEncoder();
			if (result.stdout) await stdout(encoder.encode(result.stdout));
			if (result.stderr) await stderr(encoder.encode(result.stderr));
			return result.status;
		})(),
		kill: () => {},
	}));
	manager.registerAlias('/bin/vibeos-open', 'vibeos-open');
};

let installed = false;
export const installApplicationRegistry = (api: DesktopAPI): void => {
	setDesktopApi(api);
	if (installed) return;
	installed = true;
	(window as unknown as { vibeosApps?: VibeosAppsApi }).vibeosApps = vibeosAppsApi;
	void registerShellCommands();
	void syncSystemFolder();
};
