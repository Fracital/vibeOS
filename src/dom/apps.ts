import type { DesktopAPI, DesktopWindow } from './types';
import { launchBrowser } from './browser';
import { openLainGame } from './lainGame';
import { loadAppBundleCatalog, registerElectronWindowsLauncherDelegate } from './vibebox/electronWindowsBridge';
import { isExplorerWasmEnabled, mountExplorerWasmShell } from './vibebox/explorerWasmHost';
import { registerInVmAppLauncherDelegate } from './vibebox/inVmAppHost';
import {
	KNOWN_VAB_OS_DEFAULTS,
	inferOsIdFromVersionId,
	resolveHostLaunchTarget,
} from './vibebox/hostLaunchAppResolver';

registerInVmAppLauncherDelegate(
	async (rawAppId, hostApi, presetKey) => {
		const trimmed = rawAppId.trim();
		if (!trimmed) return;
		const normalizedKey = trimmed.toLowerCase();

		if (normalizedKey === 'msedge') {
			const { openLegacyEdge } = await import('./legacyEdge');
			openLegacyEdge(hostApi);
			return;
		}
		if (
			normalizedKey === 'internet-explorer' ||
			normalizedKey === 'browser'
		) {
			launchBrowser(hostApi);
			return;
		}

		const apps = vibeosApplications(hostApi);
		const target = resolveHostLaunchTarget(trimmed);
		if (target?.kind === 'alias') {
			if (target.appId === 'claude') {
				const { launchClaude } = await import('../electron/aiAppsLauncher');
				await launchClaude(hostApi, []);
				return;
			}
			const matched = apps.find((entry) => entry.id === target.appId);
			if (matched) {
				matched.launch([]);
				return;
			}
		}
		if (target?.kind === 'vapp') {
			openPortableVapp(hostApi, target.pkgId, {
				osId: target.osId,
				versionId: target.versionId,
				title: target.title,
				icon: target.icon,
			});
			return;
		}

		const directApp = apps.find((entry) => entry.id.toLowerCase() === normalizedKey);
		if (directApp) {
			directApp.launch([]);
			return;
		}

		throw new Error(`Unknown in-VM app id: ${trimmed}`);
	},
	(hostApi, url) => {
		launchBrowser(hostApi, url);
	}
);

registerElectronWindowsLauncherDelegate(async (appId, api, spec) => {
	const isDirectElectronId =
		appId === 'vscode' ||
		appId === 'claude' ||
		appId === 'cursor' ||
		appId === 'opencode' ||
		appId === 'antigravity' ||
		appId === 'darkmatter' ||
		appId === 'vesktop' ||
		appId === 'prism-launcher';
	if (!isDirectElectronId) {
		const hostTarget = resolveHostLaunchTarget(appId);
		if (hostTarget?.kind === 'alias') {
			const matched = vibeosApplications(api).find((entry) => entry.id === hostTarget.appId);
			if (matched) {
				matched.launch([]);
				return;
			}
		}
	}
	if (appId.startsWith('vapp-')) {
		const raw = appId.slice('vapp-'.length);
		const [rawPkgId, explicitVerId] = raw.split('@');
		const pkgId = rawPkgId?.trim().toLowerCase();
		if (!pkgId) {
			throw new Error(`Invalid vapp bundle id: ${appId}`);
		}
		const fallback = KNOWN_VAB_OS_DEFAULTS[pkgId];
		let versionId = explicitVerId?.trim() || undefined;
		if (!versionId) {
			const catalog = await loadAppBundleCatalog();
			const prefix = `vapp-${pkgId}@`;
			const matchedKey = catalog?.bundles
				? Object.keys(catalog.bundles).find((key) => key.toLowerCase().startsWith(prefix))
				: undefined;
			if (matchedKey) {
				versionId = matchedKey.slice(matchedKey.indexOf('@') + 1);
			} else {
				versionId = fallback?.versionId;
			}
		}
		const osId = fallback?.osId ?? inferOsIdFromVersionId(versionId);
		openPortableVapp(api, pkgId, {
			osId,
			versionId,
			title: spec.title,
			icon: spec.iconUrl,
		});
		return;
	}
	switch (appId) {
		case 'vscode': {
			const { launchVSCode } = await import('../electron/vscodeLauncher');
			await launchVSCode(api, { icon: spec.iconUrl });
			return;
		}
		case 'claude': {
			const { launchClaude } = await import('../electron/aiAppsLauncher');
			await launchClaude(api, []);
			return;
		}
		case 'cursor': {
			const { launchCursor } = await import('../electron/cursorLauncher');
			await launchCursor(api, { icon: spec.iconUrl });
			return;
		}
		case 'opencode': {
			const { launchOpenCode } = await import('../electron/aiAppsLauncher');
			await launchOpenCode(api, []);
			return;
		}
		case 'antigravity': {
			const { launchAntigravity } = await import('../electron/aiAppsLauncher');
			await launchAntigravity(api, []);
			return;
		}
		case 'darkmatter': {
			const { propagateDarkmatterSyncToEdition } = await import('./vibebox/darkmatterSyncBridge');
			const payload = propagateDarkmatterSyncToEdition('vibeos');
			api.openWebApp('Darkmatter', payload.launchUrl, '/electron-apps/darkmatter/icon.png', 1024, 680);
			return;
		}
		case 'vesktop': {
			const { launchAsarApp } = await import('../electron/loader');
			await launchAsarApp(api, spec.bootUrl, {
				appId: 'vesktop',
				name: spec.title,
				icon: spec.iconUrl,
				width: spec.defaultWidth,
				height: spec.defaultHeight,
			});
			return;
		}
		case 'prism-launcher': {
			const m = await import('./mcLauncher');
			m.openMinecraftLauncher(api);
			return;
		}
		default:
			throw new Error(`No real Electron launcher registered for ${appId}`);
	}
});
import { clipboardPage } from './clipboardPage';
import { clipboardStore } from './clipboardStore';
import { openNodeTerminal, openShellTerminal } from './terminal';
import { openXfceSettings } from './xfceSettings';
import { openFileManager } from './fileManager';
import { nativeEnabled } from './variant';
import { xfconf } from './xfconf';
import { fullscreenModeEnabled, setFullscreenMode } from './xfwmFullscreen';
import {
	builtinWasmApps,
	openWasmAppManager,
	openWasmApp,
	installedWasmApps,
	installWasmApp,
	uninstallWasmApp,
	wasmAppId,
	wasmDesktopFile,
} from './wasmApps';
import { openWelcome, readWelcomeOnBoot, saveWelcomeOnBoot } from './welcome';
import { openMouseSettings } from './mouse';
import { openGnomeDisks } from './gnomeDisks';
import { openRistrettoWindow } from './ristretto';
const ROBLOX_STUDIO_ICON = '/icons/roblox-studio.png';
const ROBLOX_PLAYER_ICON = '/icons/roblox-player.png';
const ROBLOX_WEB_ICON = '/icons/games/roblox-web.png';
const EDGE_ICON_DATA_URL =
	'data:image/svg+xml;utf8,' +
	encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="4" fill="#0078D7"/><path d="M26.5 17.5c.2-.8.3-1.6.3-2.5 0-6.2-5-11-11.4-11-5.8 0-10.5 4.1-11.2 9.6 1.9-2.3 5.1-3.8 8.7-3.8 4.1 0 6.8 1.9 6.8 4.4 0 1-.4 1.7-1.1 2.2h-7.3c.5 2.9 3.1 4.9 6.7 4.9 2.6 0 4.9-.8 6.7-2.1l-1.1 4.3c-2 1.2-4.6 1.9-7.5 1.9-6.7 0-11.6-4.5-11.6-10.8 0-6.5 5.2-11.5 11.8-11.5 6.8 0 11.4 4.6 11.4 11.2 0 1.1-.1 2.1-.4 3.2h-.8z" fill="#FFFFFF"/></svg>`
	);
import {
	getActiveWin32CompatProfile,
	isModernWin32CompatProfile,
	withWin32CompatProfile,
} from './win32RunnerMeta';
import type * as Win32RunnerMod from './win32Runner';

const loadWin32Runner = () => import('./win32Runner');
const launchWin32Command = (...args: Parameters<typeof Win32RunnerMod.launchWin32Command>): boolean => {
	void loadWin32Runner()
		.then((m) => m.launchWin32Command(...args))
		.catch((err) => console.error('[win32Runner] launch failed:', err));
	return true;
};
const openBundledWin32App = (...args: Parameters<typeof Win32RunnerMod.openBundledWin32App>): void => {
	void loadWin32Runner().then((m) => m.openBundledWin32App(...args));
};
const openEmulatedWinXpApp = (...args: Parameters<typeof Win32RunnerMod.openEmulatedWinXpApp>): void => {
	void loadWin32Runner().then((m) => m.openEmulatedWinXpApp(...args));
};
const openNtMsiInstaller = (...args: Parameters<typeof Win32RunnerMod.openNtMsiInstaller>): void => {
	void loadWin32Runner().then((m) => m.openNtMsiInstaller(...args));
};
const openPortableAppCatalog = (...args: Parameters<typeof Win32RunnerMod.openPortableAppCatalog>): void => {
	void loadWin32Runner().then((m) => m.openPortableAppCatalog(...args));
};
const openPortableVapp = (...args: Parameters<typeof Win32RunnerMod.openPortableVapp>): void => {
	void loadWin32Runner().then((m) => m.openPortableVapp(...args));
};
const openProfileWin32App = (...args: Parameters<typeof Win32RunnerMod.openProfileWin32App>): void => {
	void loadWin32Runner().then((m) => m.openProfileWin32App(...args));
};
const openRealExplorerDesktop = (...args: Parameters<typeof Win32RunnerMod.openRealExplorerDesktop>): void => {
	void loadWin32Runner().then((m) => m.openRealExplorerDesktop(...args));
};
const openRealProgmanDesktop = (...args: Parameters<typeof Win32RunnerMod.openRealProgmanDesktop>): void => {
	void loadWin32Runner().then((m) => m.openRealProgmanDesktop(...args));
};
const openSupermiumWin32App = (...args: Parameters<typeof Win32RunnerMod.openSupermiumWin32App>): void => {
	void loadWin32Runner().then((m) => m.openSupermiumWin32App(...args));
};
const openWin32ExeFromVmDisk = (...args: Parameters<typeof Win32RunnerMod.openWin32ExeFromVmDisk>): void => {
	void loadWin32Runner().then((m) => m.openWin32ExeFromVmDisk(...args));
};
import type { Win32CompatProfile } from '../nt/x86hle/win32Hle';
import { getKernel } from './kernel';
import { seedPortableAppIndexToRootfs } from '../nt/appPackageManager';
import {
	getMountedVmDisk,
	parseVmMountPath,
	vmMountPathToWinPath,
	type MountedVmDisk,
} from './vmDiskMount';
import {
	extractWindowsExtension,
	parseWindowsDriveContext,
	queryWindowsFileAssociations,
	WINDOWS_DIRECT_EXEC_EXTENSIONS,
} from '../nt/windowsFileAssoc';
import {
	MINECRAFT_1122_FALLBACK_ICON,
	MINECRAFT_1122_ICON,
	MINECRAFT_1122_JAR_URL,
	openMinecraft1122,
	runJavaJar,
} from './javaRunner';
import {
	getWindowsEraIcon,
	type KernelOsProfileId,
	type WindowsEraIconRole,
	type WindowsIconEra,
} from '../nt/x86hle/kernelDesktop';
import '../nt/x86hle/dwmCompositor.css';
import { assetUrl, iconUrl } from './types';
import {
	cachedSiteInfo,
	inspectSite,
	installSite,
	installedSites,
	siteAppId,
	siteDesktopFile,
	uninstallSite,
} from './catalog';
import './catalog.css';
import type { InstalledSite } from './catalog';
import type { VibeosApp } from './appRegistry';
import { addApplicationResolver, openVibeosApp, provideIcon, refreshUserApplications, setUserApplicationSeed, setVibeosApplications } from './appRegistry';
// a static import that the lite build tree-shakes with the call below (a
// dynamic import would still emit the native chunk into dist-lite)
import { installNativeApplications } from './nativeApplications';
import { runningNativeSession } from './nativeSession';

const wallpaperImages = [
	{ label: 'Default', path: '/tango/wallpapers/a.png' },
	{ label: 'Wave', path: '/tango/wallpapers/b.png' },
	{ label: 'Test Background', path: '/tango/wallpapers/c.png' },
	{ label: 'Garden Tiles (CT)', path: '/tango/wallpapers/GardenTilesCT.png' },
	{ label: 'SysYA_Branded', path: '/tango/wallpapers/SysYABranded.png' },
	{ label: 'SysYA', path: '/tango/wallpapers/SysYA.png' },
	{ label: 'SysYA_Dark', path: '/tango/wallpapers/SysYADark.png' },
];

const wallpaperColors = ['#FF8C00', '#E81123', '#9A0089', '#10893E', '#018574', '#2D7D9A', '#0063B1', '#4A5459'];
const profileNameKey = 'vibeos-profile-name';

// Registers a static Windows XP PNG icon in appRegistry so Applications Menu,
// taskbar, and window titlebars all resolve /icons/windows-xp/* directly.
function winxpIcon(file: string): string {
	const path = `/icons/windows-xp/${file}`;
	provideIcon(path, path);
	return path;
}

// Registers a real extracted Windows PNG icon from public/icons/windows-real/
// so Applications Menu, taskbar, and window titlebars resolve it directly.
function winRealIcon(relPath: string): string {
	const path = `/icons/windows-real/${relPath}`;
	provideIcon(path, path);
	return path;
}

// Registers a game icon from public/icons/games/ (or an appfile asset path)
// so Applications Menu, taskbar, and window titlebars resolve it directly.
function gameIcon(pathOrFile: string): string {
	const path = pathOrFile.startsWith('/') ? pathOrFile : `/icons/games/${pathOrFile}`;
	provideIcon(path, path);
	return path;
}

// icons taken from the ReactOS install's own shell32.dll (public/icons/reactos/SOURCE)
function reactosIcon(name: 'computer'): string {
	const path = `/icons/reactos/${name}.png`;
	provideIcon(path, path);
	return path;
}

function winEraIcon(era: WindowsIconEra, role: WindowsEraIconRole): string {
	const url = getWindowsEraIcon(era, role);
	provideIcon(url, url);
	return url;
}

export function openKernelWindowsDesktop(
	api: DesktopAPI,
	profile: KernelOsProfileId,
	icon: string,
): void {
	const resolvedIcon =
		icon && !icon.includes('/icons/windows-modern/')
			? icon
			: profile === 'win7'
				? winRealIcon('win7-aero/start-orb-normal.png')
				: profile === 'win81' || profile === 'win10' || profile === 'win11'
					? winRealIcon(`${profile}/computer.png`)
					: winEraIcon(profile, 'computer');
	openRealExplorerDesktop(api, profile, resolvedIcon);
}

function wallpaperValue(value: string): string {
	return value.startsWith('/tango/') ? value.slice('/tango/'.length) : value;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', value = ''): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (value) node.textContent = value;
	return node;
}

function append(parent: HTMLElement, ...children: (HTMLElement | Text)[]): void {
	parent.append(...children);
}

function button(label: string, click: () => void, className = 'vo-app-button'): HTMLButtonElement {
	const node = element('button', className, label);
	node.type = 'button';
	node.addEventListener('click', click);
	return node;
}

function pane(content: HTMLElement, className: string): HTMLElement {
	const node = element('div', 'vo-app-root ' + className);
	content.replaceChildren(node);
	return node;
}

function message(parent: HTMLElement, value: string, className = 'vo-app-note'): HTMLElement {
	const node = element('p', className, value);
	parent.append(node);
	return node;
}

function download(name: string, content: string, mime = 'text/plain'): void {
	const blob = new Blob([content], { type: mime });
	const url = URL.createObjectURL(blob);
	const link = element('a');
	link.href = url;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readName(): string {
	try {
		return localStorage.getItem(profileNameKey) || 'NOT LOADED';
	} catch {
		return 'NOT LOADED';
	}
}

function setName(name: string): void {
	try {
		localStorage.setItem(profileNameKey, name);
	} catch {
		// the desktop still works if the browser disables storage
	}
}

function applyProfile(data: unknown, api: DesktopAPI): string {
	if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid profile file');
	const profile = data as Record<string, unknown>;
	let count = 0;
	if (typeof profile.name === 'string' && profile.name.trim() && profile.name.length < 100) {
		setName(profile.name.trim());
		count++;
	}
	if (typeof profile.wallpaper === 'string') {
		const wallpaper = profile.wallpaper;
		const valid =
			wallpaperImages.some((item) => wallpaperValue(item.path) === wallpaperValue(wallpaper)) ||
			wallpaperColors.some((color) => color.toLowerCase() === wallpaper.toLowerCase());
		if (valid) {
			api.changeWallpaper(wallpaperValue(wallpaper));
			count++;
		}
	}
	if (!count) throw new Error('The profile has no supported settings');
	return 'Loaded ' + count + (count === 1 ? ' setting' : ' settings');
}

function openSettings(api: DesktopAPI): void {
	api.openWindow({
		title: 'vibeOS Settings',
		appId: 'settings',
		icon: iconUrl('categories/24/package_settings.png'),
		width: 500,
		height: 418,
		minWidth: 420,
		minHeight: 320,
		resizable: false,
		render: (win: DesktopWindow) => {
			const root = pane(win.content, 'vo-app-settings');
			const sidebar = element('nav', 'vo-app-settings-sidebar');
			sidebar.setAttribute('aria-label', 'Settings sections');
			const content = element('section', 'vo-app-settings-content');
			append(root, sidebar, content);
			const tabs = [
				['general', 'General'],
				['accounts', 'Accounts'],
				['proxy', 'Proxy'],
				['sysinfo', 'Env. Info'],
				['about', 'About'],
			] as const;
			const tabButtons: HTMLButtonElement[] = [];
			const show = (tab: (typeof tabs)[number][0]): void => {
				content.replaceChildren();
				tabs.forEach((entry, index) => {
					const selected = entry[0] === tab;
					tabButtons[index].classList.toggle('vo-app-selected', selected);
					tabButtons[index].setAttribute('aria-current', selected ? 'page' : 'false');
				});
				if (tab === 'general') {
					const dimensions = element('div', 'vo-app-settings-general');
					append(
						dimensions,
						element('div', '', 'Your Screen Resolution: ' + screen.width + 'x' + screen.height),
						element('div', '', 'Desktop Resolution: ' + innerWidth + 'x' + innerHeight),
						element('div', '', 'It follows the size of the browser window.'),
						element('hr'),
						element('p', '', 'Looking for something?'),
						button('Wallpaper Picker', () => openWallpaperPicker(api))
					);
					content.append(dimensions);
					// Native GTK windows draw at the display's device pixel
					// ratio, 1 or 2 (screenScale () in gtkWm.ts). Off, they draw
					// at 1 and the browser scales them up, with a quarter of the
					// surface memory at a ratio of 2.
					if (nativeEnabled) {
						const resolutionLabel = element('label', 'vo-app-welcome-toggle');
						resolutionLabel.title =
							'Draw native application windows at the pixel density of the display (at most 2x). Turn this off to save memory and CPU on a high resolution display.';
						const resolutionToggle = element('input');
						resolutionToggle.type = 'checkbox';
						resolutionToggle.checked = xfconf.getProperty('xsettings', '/Vibeos/RenderAtScreenResolution');
						resolutionToggle.addEventListener('change', () =>
							xfconf.setProperty('xsettings', '/Vibeos/RenderAtScreenResolution', resolutionToggle.checked)
						);
						resolutionLabel.append(resolutionToggle, element('span', '', 'Render at screen resolution'));
						const resolutionSection = element('div', 'vo-app-welcome-setting');
						resolutionSection.append(resolutionLabel);
						content.append(resolutionSection);
					}
					const fullscreenSection = element('div', 'vo-app-welcome-setting');
					const fullscreenLabel = element('label', 'vo-app-welcome-toggle');
					const fullscreenToggle = element('input');
					fullscreenToggle.type = 'checkbox';
					fullscreenToggle.checked = fullscreenModeEnabled();
					fullscreenToggle.addEventListener('change', () => setFullscreenMode(fullscreenToggle.checked));
					fullscreenLabel.title = 'Enter fullscreen on interaction and capture desktop keyboard shortcuts where the browser permits it. Hold Escape to leave fullscreen.';
					fullscreenLabel.append(fullscreenToggle, element('span', '', 'Fullscreen desktop mode'));
					fullscreenSection.append(fullscreenLabel);
					content.append(fullscreenSection);
					const welcomeSection = element('div', 'vo-app-welcome-setting');
					const welcomeLabel = element('label', 'vo-app-welcome-toggle');
					const welcomeToggle = element('input');
					welcomeToggle.type = 'checkbox';
					welcomeToggle.checked = readWelcomeOnBoot();
					welcomeToggle.addEventListener('change', () => saveWelcomeOnBoot(welcomeToggle.checked));
					welcomeLabel.append(welcomeToggle, element('span', '', 'Show welcome screen on startup'));
					welcomeSection.append(
						welcomeLabel,
						button('Open Welcome', () => openWelcome(api))
					);
					content.append(welcomeSection);
				} else if (tab === 'accounts') {
					const accounts = element('div', 'vo-app-settings-accounts');
					message(
						accounts,
						'Enter the URL to your profile to load settings and apps. File upload is also available.',
						'vo-app-paragraph'
					);
					const url = element('input', 'vo-app-input');
					url.type = 'url';
					url.placeholder = 'Profile URL';
					url.setAttribute('aria-label', 'Profile URL');
					const status = message(accounts, 'Current: ' + readName());
					const result = message(accounts, '');
					const file = element('input');
					file.type = 'file';
					file.accept = '.json,application/json';
					file.hidden = true;
					const loadData = (source: unknown): void => {
						try {
							result.textContent = applyProfile(source, api);
							status.textContent = 'Current: ' + readName();
						} catch (error) {
							result.textContent = error instanceof Error ? error.message : String(error);
						}
					};
					file.addEventListener('change', async () => {
						const selected = file.files?.[0];
						if (!selected) return;
						try {
							loadData(JSON.parse(await selected.text()));
						} catch (error) {
							result.textContent = 'Could not open profile: ' + String(error);
						}
						file.value = '';
					});
					const urlRow = element('div', 'vo-app-inline-controls');
					append(
						urlRow,
						url,
						button('Load', async () => {
							try {
								const target = new URL(url.value, location.href);
								if (!['http:', 'https:'].includes(target.protocol))
									throw new Error('Use an HTTP or HTTPS URL');
								const response = await fetch(target.href);
								if (!response.ok) throw new Error('HTTP ' + response.status);
								loadData(await response.json());
							} catch (error) {
								result.textContent = 'Could not load profile: ' + String(error);
							}
						})
					);
					append(
						accounts,
						urlRow,
						button('Open profile file...', () => file.click()),
						file,
						status,
						element('hr')
					);
					message(accounts, 'Change Profile name:', 'vo-app-paragraph');
					const nameInput = element('input', 'vo-app-input');
					nameInput.type = 'text';
					nameInput.maxLength = 99;
					nameInput.placeholder = 'New Name';
					const nameRow = element('div', 'vo-app-inline-controls');
					append(
						nameRow,
						nameInput,
						button('Change', () => {
							const value = nameInput.value.trim();
							if (!value) {
								result.textContent = 'Enter a profile name.';
								return;
							}
							setName(value);
							status.textContent = 'Current: ' + readName();
							result.textContent = 'Profile updated';
						})
					);
					append(
						accounts,
						nameRow,
						button('Export', () => {
							download(
								'vibeos-profile.json',
								JSON.stringify(
									{
										version: 1,
										name: readName(),
										wallpaper: api.getWallpaper(),
									},
									null,
									2
								),
								'application/json'
							);
							result.textContent = 'Exported profile';
						}),
						result,
						element('hr')
					);
					const actions = element('div', 'vo-app-inline-controls');
					append(
						actions,
						button('Clear Data & Reload', () => {
							if (!confirm('Clear the saved profile name and reload vibeOS?')) return;
							try {
								localStorage.removeItem(profileNameKey);
							} catch {
								/* storage unavailable */
							}
							location.reload();
						}),
						button('Reset vibeOS', () => {
							if (!confirm('Reset the vibeOS profile and wallpaper?')) return;
							try {
								localStorage.removeItem(profileNameKey);
							} catch {
								/* storage unavailable */
							}
							api.changeWallpaper(wallpaperValue(wallpaperImages[0].path));
							status.textContent = 'Current: NOT LOADED';
							result.textContent = 'Settings reset';
						})
					);
					accounts.append(actions);
					content.append(accounts);
				} else if (tab === 'proxy') {
					message(content, 'The proxy page is unavailable.');
					content.append(button('Open vibeBrowser', () => api.openBrowser()));
				} else if (tab === 'sysinfo') {
					const info = [
						'Version: PuB 2.0 (HTML5)',
						'Platform: ' + navigator.platform,
						'Screen Resolution: ' + screen.width + 'x' + screen.height,
						'Window Resolution: ' + screen.availWidth + 'x' + screen.availHeight,
						'Environment Resolution: ' + innerWidth + 'x' + innerHeight,
						'URL: ' + location.href,
						'User Agent: ' + navigator.userAgent,
					];
					const data = element('div', 'vo-app-settings-env');
					info.forEach((line) => data.append(element('p', '', line)));
					content.append(data);
				} else {
					const about = element('div', 'vo-app-settings-about');
					append(
						about,
						element('h2', '', 'vibeOS Public Beta'),
						element('hr'),
						element('p', '', 'vibeOS was created by')
					);
					['Divide (@vibedivde)', 'Nathan M. (@ctaetcsh)', 'Ryan W. (@LinuxTerm)'].forEach((name) => {
						about.append(element('strong', 'vo-app-credit', name));
					});
					about.append(element('p', '', 'with help from'));
					['Eli', 'SexyDuceDuce', 'Cat Lady', 'IStealYourMemes'].forEach((name) => {
						about.append(element('strong', 'vo-app-credit', name));
					});
					about.append(element('footer', '', 'Copyright 2020 vibeOS Development Team'));
					about.append(element('footer', '', 'vibeOS is Open Source Software'));
					content.append(about);
				}
			};
			tabs.forEach(([key, label]) => {
				const item = button(label, () => show(key), 'vo-app-tab');
				tabButtons.push(item);
				sidebar.append(item);
			});
			show('general');
			const updateWelcomeToggle = () => {
				const input = content.querySelector<HTMLInputElement>('.vo-app-welcome-toggle input');
				if (input) input.checked = readWelcomeOnBoot();
			};
			window.addEventListener('vibeos:welcome-changed', updateWelcomeToggle);
			return () => window.removeEventListener('vibeos:welcome-changed', updateWelcomeToggle);
		},
	});
}

function openWallpaperPicker(api: DesktopAPI): void {
	api.openWindow({
		title: 'Wallpaper Picker',
		appId: 'wallpaper',
		icon: iconUrl('apps/24/preferences-desktop-wallpaper.png'),
		width: 1070,
		height: 240,
		minWidth: 240,
		minHeight: 150,
		render: (win) => {
			const root = pane(win.content, 'vo-app-wallpapers');
			root.append(element('h2', 'vo-app-wallpaper-heading', 'Wallpapers'));
			const pictures = element('div', 'vo-app-wallpaper-tiles');
			const colors = element('div', 'vo-app-wallpaper-colors');
			let current = api.getWallpaper();
			const tiles: HTMLButtonElement[] = [];
			const updateSelection = (): void => {
				tiles.forEach((tile) => {
					const selected =
						!!tile.dataset.wallpaper &&
						wallpaperValue(tile.dataset.wallpaper).toLowerCase() === wallpaperValue(current).toLowerCase();
					tile.classList.toggle('vo-app-active-wallpaper', !!selected);
					tile.setAttribute('aria-pressed', String(!!selected));
				});
			};
			const choose = (value: string): void => {
				current = wallpaperValue(value);
				api.changeWallpaper(current);
				updateSelection();
			};
			wallpaperImages.forEach((entry) => {
				const tile = button('', () => choose(entry.path), 'vo-app-wallpaper-tile');
				tile.dataset.wallpaper = entry.path;
				const preview = element('img');
				preview.src = assetUrl(entry.path);
				preview.alt = '';
				preview.loading = 'lazy';
				append(tile, preview, element('span', '', entry.label));
				pictures.append(tile);
				tiles.push(tile);
			});
			wallpaperColors.forEach((color) => {
				const swatch = button(color, () => choose(color), 'vo-app-wallpaper-swatch');
				swatch.dataset.wallpaper = color;
				swatch.style.backgroundColor = color;
				swatch.title = color;
				swatch.setAttribute('aria-label', 'Solid color ' + color);
				colors.append(swatch);
				tiles.push(swatch);
			});
			append(root, pictures, element('h2', 'vo-app-wallpaper-heading', 'Solid Colors'), colors);
			updateSelection();
		},
	});
}

function openTextEditor(api: DesktopAPI): void {
	let filename = 'untitled.txt';
	let saved = '';
	let input: HTMLTextAreaElement | null = null;
	api.openWindow({
		title: 'untitled.txt - Text Editor',
		appId: 'editor',
		icon: iconUrl('categories/24/applications-office.png'),
		width: 800,
		height: 600,
		position: 'center',
		minWidth: 460,
		minHeight: 240,
		beforeClose: () =>
			!input || input.value === saved || confirm('Close ' + filename + ' without saving your changes?'),
		render: (win) => {
			const root = pane(win.content, 'vo-app-editor');
			const toolbar = element('div', 'vo-app-editor-toolbar');
			const body = element('div', 'vo-app-editor-body');
			const numbers = element('div', 'vo-app-editor-numbers');
			numbers.setAttribute('aria-hidden', 'true');
			const text = element('textarea', 'vo-app-editor-text');
			input = text;
			text.setAttribute('aria-label', 'Document content');
			text.spellcheck = false;
			text.wrap = 'soft';
			const preview = element('div', 'vo-app-editor-preview vo-app-markdown');
			const status = element('div', 'vo-app-editor-status');
			const stats = element('span');
			const mode = element('span', '', 'Plain text');
			const richLabel = element('label', 'vo-app-editor-rich');
			const richInput = element('input');
			richInput.type = 'checkbox';
			richInput.setAttribute('aria-label', 'Rich text preview');
			append(richLabel, document.createTextNode('Rich'), richInput);
			append(body, numbers, text, preview);
			append(status, stats, mode);
			append(root, toolbar, body, status);
			const renderStats = (): void => {
				const lines = text.value.split('\n');
				const start = text.selectionStart;
				const before = text.value.slice(0, start).split('\n');
				const words = (text.value.match(/\S+/g) || []).length;
				stats.textContent =
					'Ln ' +
					before.length +
					', Col ' +
					(before[before.length - 1].length + 1) +
					'     ' +
					words +
					(words === 1 ? ' word' : ' words') +
					'     ' +
					lines.length +
					(lines.length === 1 ? ' line' : ' lines');
				numbers.textContent = lines.map((_, index) => String(index + 1)).join('\n');
				win.setTitle((text.value === saved ? '' : '*') + filename + ' - Text Editor');
				if (richInput.checked) {
					preview.replaceChildren(renderMarkdown(text.value, api, location.href));
				}
			};
			let contextMenu: HTMLElement | null = null;
			let rightClickSelection: { from: number; to: number } | null = null;
			const dismissContextMenu = (): void => {
				contextMenu?.remove();
				contextMenu = null;
			};
			const editSelection = (value: string, from: number, to: number): void => {
				text.focus({ preventScroll: true });
				text.setSelectionRange(from, to);
				if (!document.execCommand('insertText', false, value)) {
					text.setRangeText(value, from, to, 'end');
					text.dispatchEvent(new Event('input', { bubbles: true }));
				}
				renderStats();
			};
			const contextClipboard = async (kind: 'copy' | 'cut' | 'paste', from: number, to: number): Promise<void> => {
				if (kind === 'paste') {
					try {
						const value = await clipboardPage.pasteText();
						if (value !== null && text.isConnected) editSelection(value, from, to);
					} catch {
						mode.textContent = 'Use Ctrl+V to paste';
					}
					return;
				}
				if (from === to) return;
				text.focus({ preventScroll: true });
				text.setSelectionRange(from, to);
				if (document.execCommand(kind)) {
					renderStats();
					return;
				}
				try {
					await clipboardPage.copyText(text.value.slice(from, to));
					if (kind === 'cut' && text.isConnected) editSelection('', from, to);
				} catch {
					mode.textContent = 'Clipboard permission required';
				}
			};
			const showContextMenu = (event: MouseEvent | KeyboardEvent): void => {
				event.preventDefault();
				event.stopPropagation();
				dismissContextMenu();
				if (event instanceof MouseEvent && rightClickSelection) {
					text.setSelectionRange(rightClickSelection.from, rightClickSelection.to);
				}
				rightClickSelection = null;
				const from = text.selectionStart;
				const to = text.selectionEnd;
				const selected = from !== to;
				const deleteForward = (): void => {
					text.focus({ preventScroll: true });
					text.setSelectionRange(from, to);
					if (!document.execCommand('forwardDelete')) {
						const next = text.value.codePointAt(to);
						const end = selected ? to : Math.min(text.value.length, to + (next !== undefined && next > 0xffff ? 2 : 1));
						editSelection('', from, end);
						return;
					}
					renderStats();
				};
				const menu = element('div', 'vo-app-editor-context vgtk-theme');
				menu.setAttribute('role', 'menu');
				menu.setAttribute('aria-label', 'Text Editor context menu');
				window.dispatchEvent(new CustomEvent('vibeos:dismiss-context-menus', { detail: { source: menu } }));
				const actions: { name: string; disabled: boolean; run: () => void | Promise<void> }[] = [
					{ name: 'Undo', disabled: !document.queryCommandEnabled('undo'), run: () => { text.focus(); document.execCommand('undo'); renderStats(); } },
					{ name: 'Redo', disabled: !document.queryCommandEnabled('redo'), run: () => { text.focus(); document.execCommand('redo'); renderStats(); } },
					{ name: 'Cut', disabled: !selected, run: () => contextClipboard('cut', from, to) },
					{ name: 'Copy', disabled: !selected, run: () => contextClipboard('copy', from, to) },
					{ name: 'Paste', disabled: true, run: () => contextClipboard('paste', from, to) },
					{ name: 'Delete', disabled: !selected && to === text.value.length, run: deleteForward },
					{ name: 'Select All', disabled: !text.value.length || (from === 0 && to === text.value.length), run: () => { text.focus(); text.select(); renderStats(); } },
				];
				for (const [index, action] of actions.entries()) {
					if (index === 2 || index === 6) menu.append(element('div', 'vo-app-editor-context-divider'));
					const item = element('button', 'vo-app-editor-context-item', action.name);
					item.type = 'button';
					item.dataset.action = action.name;
					item.setAttribute('role', 'menuitem');
					item.disabled = action.disabled;
					item.addEventListener('click', () => {
						dismissContextMenu();
						void action.run();
					});
					menu.append(item);
				}
				contextMenu = menu;
				root.append(menu);
				const bounds = root.getBoundingClientRect();
				menu.style.maxHeight = Math.max(60, bounds.height - 8) + 'px';
				const size = menu.getBoundingClientRect();
				const anchorX = event instanceof MouseEvent ? event.clientX : text.getBoundingClientRect().left + 16;
				const anchorY = event instanceof MouseEvent ? event.clientY : text.getBoundingClientRect().top + 16;
				const relX = anchorX - bounds.left;
				const relY = anchorY - bounds.top;
				const left = relX + size.width > bounds.width - 4 ? relX - size.width : relX;
				const top = relY + size.height > bounds.height - 4 ? relY - size.height : relY;
				menu.style.left = Math.round(Math.max(4, Math.min(left, Math.max(4, bounds.width - size.width - 4)))) + 'px';
				menu.style.top = Math.round(Math.max(4, Math.min(top, Math.max(4, bounds.height - size.height - 4)))) + 'px';
				if (event instanceof KeyboardEvent) menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
				const pasteItem = menu.querySelector<HTMLButtonElement>('[data-action="Paste"]');
				if (pasteItem) pasteItem.disabled = !navigator.clipboard && !clipboardStore.current('CLIPBOARD');
			};
			const onContextOutside = (event: Event): void => {
				if (contextMenu && event.target instanceof Node && !contextMenu.contains(event.target)) dismissContextMenu();
			};
			const onContextEscape = (event: KeyboardEvent): void => {
				if (contextMenu && event.key === 'Escape') {
					event.preventDefault();
					event.stopPropagation();
					dismissContextMenu();
					text.focus({ preventScroll: true });
				}
			};
			const onGlobalContextDismiss = (event: Event): void => {
				const source = (event as CustomEvent<{ source?: unknown }>).detail?.source;
				if (contextMenu && source !== contextMenu) dismissContextMenu();
			};
			document.addEventListener('pointerdown', onContextOutside, true);
			document.addEventListener('mousedown', onContextOutside, true);
			document.addEventListener('contextmenu', onContextOutside, true);
			window.addEventListener('keydown', onContextEscape, true);
			window.addEventListener('blur', dismissContextMenu);
			window.addEventListener('resize', dismissContextMenu);
			window.addEventListener('vibeos:dismiss-context-menus', onGlobalContextDismiss);
			text.addEventListener('pointerdown', (event) => {
				if (event.button !== 2) return;
				rightClickSelection = { from: text.selectionStart, to: text.selectionEnd };
				event.preventDefault();
			});
			text.addEventListener('contextmenu', showContextMenu);
			root.addEventListener('keydown', (event) => {
				if (event.key === 'Escape' && contextMenu) {
					event.preventDefault();
					event.stopPropagation();
					dismissContextMenu();
					text.focus({ preventScroll: true });
				} else if ((event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && !event.ctrlKey && !event.altKey && !event.metaKey && (event.target === text || contextMenu?.contains(event.target as Node))) {
					showContextMenu(event);
				} else if (contextMenu && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
					const items = [...contextMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
					const index = items.indexOf(document.activeElement as HTMLButtonElement);
					const step = event.key === 'ArrowDown' ? 1 : -1;
					items[index < 0 ? (step === 1 ? 0 : items.length - 1) : (index + step + items.length) % items.length]?.focus();
					event.preventDefault();
				}
			});
			const find = (): void => {
				const query = prompt('Find in document', text.value.substring(text.selectionStart, text.selectionEnd));
				if (!query) return;
				let index = text.value.toLowerCase().indexOf(query.toLowerCase(), text.selectionEnd);
				if (index < 0) index = text.value.toLowerCase().indexOf(query.toLowerCase());
				if (index < 0) {
					mode.textContent = 'Text not found';
					return;
				}
				text.focus();
				text.setSelectionRange(index, index + query.length);
				renderStats();
			};
			const insert = (before: string, after = '', block = false): void => {
				text.focus();
				const from = text.selectionStart;
				const to = text.selectionEnd;
				if (block) {
					const start = text.value.lastIndexOf('\n', from - 1) + 1;
					text.setRangeText(before, start, start, 'end');
				} else {
					const selected = text.value.slice(from, to);
					text.setRangeText(before + selected + after, from, to, 'select');
					text.setSelectionRange(from + before.length, from + before.length + selected.length);
				}
				renderStats();
			};
			const load = (contents: string, name: string): void => {
				text.value = contents;
				filename = name;
				saved = contents;
				richInput.checked = /\.(md|markdown)$/i.test(name);
				showRich();
				renderStats();
				text.focus();
			};
			const canDiscard = (): boolean =>
				text.value === saved || confirm('Discard unsaved changes to ' + filename + '?');
			const picker = element('input');
			picker.type = 'file';
			picker.hidden = true;
			picker.addEventListener('change', async () => {
				const file = picker.files?.[0];
				if (!file) return;
				try {
					load(await file.text(), file.name);
				} catch (error) {
					mode.textContent = 'Open failed: ' + String(error);
				}
				picker.value = '';
			});
			const save = (as: boolean): void => {
				if (as) {
					const value = prompt('Save as', filename);
					if (value === null || !value.trim()) return;
					filename = value.trim();
				}
				download(filename, text.value);
				saved = text.value;
				renderStats();
				mode.textContent = 'Saved ' + filename;
			};
			const showRich = (): void => {
				body.classList.toggle('vo-app-editor-in-rich', richInput.checked);
				mode.textContent = richInput.checked ? 'Rich text (markdown)' : 'Plain text';
				if (filename.startsWith('untitled.')) filename = richInput.checked ? 'untitled.md' : 'untitled.txt';
				renderStats();
			};
			const menus: { name: string; actions: [string, () => void][] }[] = [
				{
					name: 'File',
					actions: [
						[
							'New',
							() => {
								if (canDiscard()) load('', richInput.checked ? 'untitled.md' : 'untitled.txt');
							},
						],
						[
							'Open...',
							() => {
								if (canDiscard()) picker.click();
							},
						],
						['Save', () => save(false)],
						['Save as...', () => save(true)],
					],
				},
				{
					name: 'Edit',
					actions: [
						['Undo', () => document.execCommand('undo')],
						['Redo', () => document.execCommand('redo')],
						['Cut', () => document.execCommand('cut')],
						['Copy', () => document.execCommand('copy')],
						[
							'Paste',
							async () => {
								try {
									const value = await clipboardPage.pasteText();
									if (value !== null) insert(value);
								} catch {
									mode.textContent = 'Use Ctrl+V to paste';
								}
							},
						],
						[
							'Select all',
							() => {
								text.focus();
								text.select();
							},
						],
						['Find...', find],
					],
				},
				{
					name: 'View',
					actions: [
						[
							'Rich text',
							() => {
								richInput.checked = !richInput.checked;
								showRich();
							},
						],
						[
							'Word wrap',
							() => {
								text.wrap = text.wrap === 'off' ? 'soft' : 'off';
							},
						],
						['Line numbers', () => numbers.classList.toggle('vo-app-hidden')],
						['Zoom in', () => changeZoom(1)],
						['Zoom out', () => changeZoom(-1)],
						['Normal size', () => changeZoom(0)],
					],
				},
				{
					name: 'Format',
					actions: [
						['Bold', () => insert('**', '**')],
						['Italic', () => insert('*', '*')],
						['Strikethrough', () => insert('~~', '~~')],
						['Code', () => insert(String.fromCharCode(96), String.fromCharCode(96))],
						['Heading 1', () => insert('# ', '', true)],
						['Heading 2', () => insert('## ', '', true)],
						['Heading 3', () => insert('### ', '', true)],
						['Bullet list', () => insert('- ', '', true)],
						['Numbered list', () => insert('1. ', '', true)],
						['Quote', () => insert('> ', '', true)],
					],
				},
			];
			function changeZoom(delta: number): void {
				const size =
					delta === 0 ? 14 : Math.min(28, Math.max(10, parseFloat(text.style.fontSize) || 14) + delta);
				text.style.fontSize = size + 'px';
				text.style.lineHeight = Math.round(size * 1.4) + 'px';
				numbers.style.fontSize = size + 'px';
				numbers.style.lineHeight = Math.round(size * 1.4) + 'px';
			}
			menus.forEach((section) => {
				const details = element('details', 'vo-app-editor-menu');
				const label = element('summary', '', section.name);
				const items = element('div', 'vo-app-editor-menu-items');
				section.actions.forEach(([name, action]) => {
					items.append(
						button(
							name,
							() => {
								details.open = false;
								action();
								renderStats();
							},
							'vo-app-editor-action'
						)
					);
				});
				append(details, label, items);
				toolbar.append(details);
			});
			append(toolbar, richLabel, picker);
			richInput.addEventListener('change', showRich);
			text.addEventListener('input', renderStats);
			text.addEventListener('click', renderStats);
			text.addEventListener('keyup', renderStats);
			text.addEventListener('scroll', () => {
				numbers.scrollTop = text.scrollTop;
			});
			text.addEventListener('keydown', (event) => {
				if (event.key === 'Tab') {
					event.preventDefault();
					insert('\t');
				}
				if ((event.ctrlKey || event.metaKey) && ['s', 'o', 'f'].includes(event.key.toLowerCase())) {
					event.preventDefault();
					const key = event.key.toLowerCase();
					if (key === 's') save(event.shiftKey);
					if (key === 'o' && canDiscard()) picker.click();
					if (key === 'f') find();
				}
			});
			renderStats();
			text.focus();
			return () => {
				dismissContextMenu();
				document.removeEventListener('pointerdown', onContextOutside, true);
				document.removeEventListener('mousedown', onContextOutside, true);
				document.removeEventListener('contextmenu', onContextOutside, true);
				window.removeEventListener('keydown', onContextEscape, true);
				window.removeEventListener('blur', dismissContextMenu);
				window.removeEventListener('resize', dismissContextMenu);
				window.removeEventListener('vibeos:dismiss-context-menus', onGlobalContextDismiss);
			};
		},
	});
}

function openTerminal(api: DesktopAPI): void {
	openNodeTerminal(api);
}

function markdownInline(parent: HTMLElement, content: string, api: DesktopAPI, base: string): void {
	const marks = ['![', '[', '**', '~~', '*', String.fromCharCode(96)];
	let remaining = content;
	while (remaining) {
		let first = remaining.length;
		let marker = '';
		marks.forEach((value) => {
			const index = remaining.indexOf(value);
			if (index >= 0 && index < first) {
				first = index;
				marker = value;
			}
		});
		if (!marker) {
			parent.append(document.createTextNode(remaining));
			break;
		}
		if (first > 0) {
			parent.append(document.createTextNode(remaining.slice(0, first)));
			remaining = remaining.slice(first);
		}
		if (marker === '[' || marker === '![') {
			const close = remaining.indexOf('](', marker.length);
			const end = close < 0 ? -1 : remaining.indexOf(')', close + 2);
			if (end >= 0) {
				const label = remaining.slice(marker.length, close);
				const href = remaining.slice(close + 2, end);
				try {
					// vibeOS's own files ('/tango/...') are where its static files are (assetUrl)
					const url = new URL(href.startsWith('/') && !href.startsWith('//') ? assetUrl(href) : href, base);
					if (['https:', 'http:'].includes(url.protocol)) {
						if (marker === '![') {
							const picture = element('img');
							picture.src = url.href;
							picture.alt = label;
							picture.loading = 'lazy';
							parent.append(picture);
						} else {
							const link = element('a', '', label);
							link.href = url.href;
							link.addEventListener('click', (event) => {
								event.preventDefault();
								api.openBrowser(url.href);
							});
							parent.append(link);
						}
						remaining = remaining.slice(end + 1);
						continue;
					}
				} catch {
					/* invalid markdown link */
				}
			}
		} else {
			const end = remaining.indexOf(marker, marker.length);
			if (end > marker.length) {
				const value = remaining.slice(marker.length, end);
				const type = marker === '**' ? 'strong' : marker === '~~' ? 's' : marker === '*' ? 'em' : 'code';
				parent.append(element(type, '', value));
				remaining = remaining.slice(end + marker.length);
				continue;
			}
		}
		parent.append(document.createTextNode(marker));
		remaining = remaining.slice(marker.length);
	}
}

function renderMarkdown(source: string, api: DesktopAPI, base: string): HTMLElement {
	const article = element('article', 'vo-app-markdown');
	const lines = source.replace(/\r\n?/g, '\n').split('\n');
	let code: HTMLElement | null = null;
	const fence = String.fromCharCode(96).repeat(3);
	lines.forEach((line) => {
		if (line.trimStart().startsWith(fence)) {
			if (code) {
				code = null;
			} else {
				const pre = element('pre');
				code = element('code');
				pre.append(code);
				article.append(pre);
			}
			return;
		}
		if (code) {
			code.textContent += line + '\n';
			return;
		}
		if (!line.trim()) {
			article.append(element('div', 'vo-app-md-space'));
			return;
		}
		const heading = /^(#{1,6})\s+(.*)$/.exec(line);
		if (heading) {
			const headingTag = ('h' + heading[1].length) as keyof HTMLElementTagNameMap;
			const node = element(headingTag);
			markdownInline(node, heading[2], api, base);
			article.append(node);
			return;
		}
		if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
			article.append(element('hr'));
			return;
		}
		const item = /^\s*(?:[-*+] |\d+\. )(.*)$/.exec(line);
		if (item) {
			const li = element('div', 'vo-app-md-list-item');
			const checked = /^\[([ xX])\]\s+/.exec(item[1]);
			if (checked) {
				const box = element('input');
				box.type = 'checkbox';
				box.checked = checked[1].toLowerCase() === 'x';
				box.disabled = true;
				li.append(box);
				markdownInline(li, item[1].slice(checked[0].length), api, base);
			} else {
				markdownInline(li, item[1], api, base);
			}
			article.append(li);
			return;
		}
		if (/^> ?/.test(line)) {
			const quote = element('blockquote');
			markdownInline(quote, line.replace(/^> ?/, ''), api, base);
			article.append(quote);
			return;
		}
		const paragraph = element('p');
		markdownInline(paragraph, line, api, base);
		article.append(paragraph);
	});
	return article;
}

const markdownExample = [
	'# Markdown in vibeOS',
	'',
	'Text can be **bold**, *italic*, ~~struck out~~ or in ' +
		String.fromCharCode(96) +
		'inline code' +
		String.fromCharCode(96) +
		'.',
	'Paragraphs wrap to the window. Drag a window edge to see it reflow.',
	'',
	'> Quotes start with a >.',
	'',
	'## Links',
	'[Web links](https://example.com/) open in vibeBrowser.',
	'Local files are also available: [the readme](/README.md) and [the licence](/LICENSE.md).',
	'',
	'## Lists',
	'1. Numbered',
	'2. Lists',
	'- with bullets',
	'- [x] Task lists',
	'- [ ] With open items',
	'',
	'## Code',
	String.fromCharCode(96).repeat(3) + 'js',
	'const greeting = "Hello, vibeOS";',
	'console.log(greeting);',
	String.fromCharCode(96).repeat(3),
	'',
	'---',
	'![The default wallpaper](/tango/wallpapers/c.png)',
].join('\n');

function openMarkdown(api: DesktopAPI, title: string, file?: string, source = ''): void {
	api.openWindow({
		title,
		icon: iconUrl('mimetypes/24/text-x-generic.png'),
		width: 760,
		height: 520,
		minWidth: 300,
		minHeight: 160,
		render: (win) => {
			const root = pane(win.content, 'vo-app-doc-viewer');
			const status = element('p', '', 'Loading ' + (file || title) + '...');
			root.append(status);
			if (!file) {
				root.replaceChildren(renderMarkdown(source, api, location.href));
				return;
			}
			const controller = new AbortController();
			void (async () => {
				try {
					const response = await fetch(assetUrl(file), { signal: controller.signal });
					if (!response.ok) throw new Error('HTTP ' + response.status);
					const content = await response.text();
					if (!controller.signal.aborted)
						root.replaceChildren(renderMarkdown(content, api, new URL(assetUrl(file), location.href).href));
				} catch (error) {
					if (!controller.signal.aborted)
						status.textContent = 'Could not load ' + file + ': ' + String(error);
				}
			})();
			return () => controller.abort();
		},
	});
}

function openTranscript(api: DesktopAPI): void {
	const lines = [
		'this is a longggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg string',
		'i believe the windows height will change automatically to fit this long ass piece of text',
		'el pogger?',
		...Array.from(
			{ length: 10 },
			() => 'this is a longggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg string'
		),
		'okay as of finishing this demo it looks like it works so this can be used as a base for other apps',
	];
	api.openWindow({
		title: 'Demo transcript',
		icon: iconUrl('mimetypes/24/text-x-generic.png'),
		width: 700,
		height: 400,
		render: (win) => {
			const root = pane(win.content, 'vo-app-transcript');
			lines.forEach((line) => root.append(element('p', '', line)));
		},
	});
}

function openWindowDemo(api: DesktopAPI): void {
	api.openWindow({
		title: 'spicy!',
		icon: iconUrl('categories/24/package_settings.png'),
		width: 500,
		height: 250,
		render: (win) => {
			const root = pane(win.content, 'vo-app-demo');
			const heading = element('h2', '', 'Window test');
			const status = message(root, 'This window uses native HTML controls.');
			append(
				root,
				heading,
				button('Click me!', () => {
					status.textContent = 'The button works! ' + new Date().toLocaleTimeString();
				}),
				button('Close', () => win.close())
			);
		},
	});
}

function openCatPicture(api: DesktopAPI): void {
	api.openWindow({
		title: 'CPAITC (Internet Cat Picture System)',
		icon: iconUrl('mimetypes/16/image-x-generic.png'),
		width: 600,
		height: 450,
		render: (win) => {
			const root = pane(win.content, 'vo-app-cats');
			const status = message(root, 'Fetching a cat picture...');
			const picture = element('img');
			picture.alt = 'Cat from The Cat API';
			const refresh = button('Another cat', () => {
				void load();
			});
			append(root, picture, refresh);
			const controller = new AbortController();
			async function load(): Promise<void> {
				status.textContent = 'Fetching a cat picture...';
				try {
					const response = await fetch('https://api.thecatapi.com/v1/images/search', {
						signal: controller.signal,
					});
					if (!response.ok) throw new Error('HTTP ' + response.status);
					const data = (await response.json()) as { url?: string; id?: string }[];
					if (!Array.isArray(data) || !data[0]?.url) throw new Error('No image returned');
					picture.src = data[0].url;
					status.textContent = 'Cat ID: ' + (data[0].id || 'unknown');
				} catch (error) {
					if (!controller.signal.aborted) status.textContent = 'Could not fetch a cat: ' + String(error);
				}
			}
			void load();
			return () => controller.abort();
		},
	});
}

const vmGroups: { label: string; entries: [string, string][] }[] = [
	{
		label: 'Systems',
		entries: [
			['FreeDOS', 'freedos'],
			['MS-DOS 4', 'msdos4'],
			['Windows 1.01', 'windows1'],
			['KolibriOS', 'kolibri'],
			['Linux 2.6', 'linux'],
			['Linux 3', 'linux3'],
			['MS-DOS 6.22', 'msdos622'],
			['Windows 3.1', 'windows31'],
			['Windows 95', 'windows95'],
			['Windows 98', 'windows98'],
			['Windows 2000', 'windows2000'],
		],
	},
	{
		label: 'Games',
		entries: [
			['Floppy Bird', 'floppybird'],
			['TetrOS', 'tetros'],
			['Invaders', 'invaders'],
			['Pillman', 'pillman'],
			['bootRogue', 'bootrogue'],
			['dino', 'dino'],
			['BootChess', 'bootchess'],
			['DOOF', 'doof'],
		],
	},
];

function openVmProfiles(api: DesktopAPI): void {
	api.openWindow({
		title: 'Emulator Profiles',
		icon: iconUrl('devices/24/computer.png'),
		width: 600,
		height: 490,
		render: (win) => {
			const root = pane(win.content, 'vo-app-vm-profiles');
			vmGroups.forEach((group) => {
				root.append(element('h2', '', group.label));
				const list = element('div', 'vo-app-profile-grid');
				group.entries.forEach(([name, profile]) => {
					list.append(button(name, () => api.openEmulator(profile)));
				});
				root.append(list);
			});
		},
	});
}

// the desktop accepts absolute HTTP(S) icons after validating their origin and protocol.
function siteIconForMenu(icon: string | undefined, fallback: string): string {
	if (!icon) return fallback;
	if (icon === '/tango/mimetypes/16/html.png' || icon === assetUrl('/tango/mimetypes/16/html.png'))
		return fallback;
	if (icon.startsWith('/tango/') || icon.startsWith('/stomp-bookmarks/icons/') || icon.startsWith('/electron-apps/'))
		return assetUrl(icon);
	try {
		const value = new URL(icon);
		if (value.username || value.password) return fallback;
		if (value.protocol !== 'https:' && !(value.protocol === 'http:' && location.protocol === 'http:')) {
			return fallback;
		}
		return value.href;
	} catch {
		return fallback;
	}
}

const refreshedBuiltins = new Set<string>();
// Metadata for these is fetched directly at startup. Built-in sites that send
// no CORS headers (canvas.apps.chrome, duckduckgo.com, bing.com) are left out:
// a direct fetch can only fail and logs a console error on every boot. Their
// metadata is read from the page when it is opened in vibeBrowser instead.
// The list is read when the metadata is refreshed, after an embedding host has
// named the pages (setAssetPages).
const builtinSites = (): string[] => [
	'https://cojmar.github.io/nsvg/',
	assetUrl('/appfiles/2048/index.html'),
	assetUrl('/appfiles/tetris/index.html'),
	assetUrl('/appfiles/breakout/index.html'),
];

function refreshBuiltinMetadata(): void {
	for (const value of builtinSites()) {
		const url = new URL(value, location.origin).href;
		if (refreshedBuiltins.has(url)) continue;
		refreshedBuiltins.add(url);
		void inspectSite(url).catch(() => {
			// a proxied page may be readable later even when direct CORS is blocked
		});
	}
}

// The optional xfce4-panel plugins the native session ships (built by
// wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh). They are not on the
// default panel. Adding one runs the stock `xfce4-panel --add=NAME`, which asks
// the running panel over D-Bus to add it, as Panel > Add New Items does; the
// panel removes it again from the plugin's own right-click menu.
const panelPlugins = [
	{
		module: 'whiskermenu',
		name: 'Whisker Menu',
		icon: 'applications-button.png',
		description: 'Application menu with search, favorites, recently used and categories.',
	},
	{
		module: 'docklike',
		name: 'Docklike Taskbar',
		icon: 'apps/24/preferences-system-windows.png',
		description: 'Dock-style taskbar: pinned applications and their open windows, grouped per application.',
	},
];

function panelPluginSection(progress: HTMLElement): HTMLElement {
	const section = element('section', 'vo-app-catalog-list');
	section.append(
		element('h3', '', 'Panel plugins'),
		element(
			'p',
			'vo-app-catalog-empty',
			'Optional items for the XFCE panel. To remove one, right-click it on the panel and choose Remove.'
		)
	);
	for (const plugin of panelPlugins) {
		const card = element('article', 'vo-app-catalog-card');
		const picture = element('img', 'vo-app-catalog-icon');
		picture.src = iconUrl(plugin.icon);
		picture.alt = '';
		const details = element('div', 'vo-app-catalog-details');
		append(
			details,
			element('h3', '', plugin.name),
			element('span', 'vo-app-catalog-type', 'Xfce panel plugin'),
			element('p', '', plugin.description)
		);
		const actions = element('div', 'vo-app-catalog-actions');
		actions.append(
			button('Add to panel', async () => {
				const session = runningNativeSession();
				if (!session) {
					progress.textContent =
						'The XFCE desktop is not running, so ' + plugin.name + ' cannot be added now.';
					return;
				}
				const argv=['xfce4-panel','--add='+plugin.module];
				try {
					if(!session.replacesNative?.(argv[0]) || !await session.launchNative?.(argv))
						session.spawn(argv,{nativeOnly:true});
					progress.textContent = 'Asked the panel to add ' + plugin.name + '.';
				} catch(error) {
					progress.textContent = 'Could not add '+plugin.name+': '+String(error);
				}
			})
		);
		append(card, picture, details, actions);
		section.append(card);
	}
	return section;
}

function launchInstalledApp(api: DesktopAPI, site: InstalledSite): void {
	api.openWebApp(
		site.title,
		site.startUrl || site.url,
		siteIconForMenu(site.icon, 'mimetypes/16/html.png'),
		850,
		600
	);
}

export function openAppManager(api: DesktopAPI): void {
	api.openWindow({
		title: 'App Manager',
		icon: iconUrl('categories/24/package_settings.png'),
		width: 720,
		height: 535,
		minWidth: 400,
		minHeight: 320,
		render: (win) => {
			const root = pane(win.content, 'vo-app-catalog');
			const intro = element('div', 'vo-app-catalog-header');
			append(
				intro,
				element('h2', '', 'Installed Apps'),
				element(
					'p',
					'',
					'Install STomp apps, PWA launchers or sandboxed WebAssembly packages. PWA installation creates a vibeOS launcher, not a browser or device installation.'
				)
			);
			const form = element('form', 'vo-app-catalog-install');
			const label = element('label', 'vo-app-catalog-field');
			label.append(element('span', '', 'Website URL or WASM manifest'));
			const address = element('input', 'vo-app-input');
			address.type = 'url';
			address.placeholder = 'https://example.com/';
			address.required = true;
			address.autocomplete = 'on';
			label.append(address);
			const kindLabel = element('label', 'vo-app-catalog-field vo-app-catalog-kind');
			kindLabel.append(element('span', '', 'Install as'));
			const kind = element('select');
			const stomp = element('option', '', 'STomp App');
			stomp.value = 'stomp';
			const pwa = element('option', '', 'PWA launcher');
			pwa.value = 'pwa';
			const wasm = element('option', '', 'WebAssembly App');
			wasm.value = 'wasm';
			kind.append(stomp, pwa, wasm);
			kindLabel.append(kind);
			const install = element('button', 'vo-app-button', 'Install');
			install.type = 'submit';
			const progress = element('div', 'vo-app-catalog-status');
			progress.setAttribute('role', 'status');
			append(form, label, kindLabel, install);
			const list = element('div', 'vo-app-catalog-list');
			list.setAttribute('aria-live', 'polite');
			append(root, intro, form, progress, list);
			if (nativeEnabled) root.append(panelPluginSection(progress));
			const updateList = (): void => {
				list.replaceChildren();
				const apps = installedSites()
					.slice()
					.sort((a, b) => a.title.localeCompare(b.title));
				const wasmApps = installedWasmApps()
					.slice()
					.sort((a, b) => a.title.localeCompare(b.title));
				if (!apps.length && !wasmApps.length) {
					list.append(
						element(
							'p',
							'vo-app-catalog-empty',
							'No apps installed yet. Enter a website URL or WASM manifest above, or install a site from vibeBrowser.'
						)
					);
					return;
				}
				apps.forEach((site) => {
					const card = element('article', 'vo-app-catalog-card');
					const picture = element('img', 'vo-app-catalog-icon');
					picture.alt = '';
					picture.src = siteIconForMenu(site.icon, assetUrl('/tango/mimetypes/16/html.png'));
					picture.loading = 'lazy';
					picture.addEventListener(
						'error',
						() => {
							picture.src = assetUrl('/tango/mimetypes/16/html.png');
						},
						{ once: true }
					);
					const details = element('div', 'vo-app-catalog-details');
					const heading = element('h3', '', site.title);
					const kindName = element(
						'span',
						'vo-app-catalog-type',
						site.kind === 'stomp' ? 'STomp App' : 'PWA launcher'
					);
					const website = element('div', 'vo-app-catalog-url', site.url);
					website.title = site.url;
					const summary = element('p', '', site.description || 'No description available');
					append(details, heading, kindName, website, summary);
					if (site.manifestUrl)
						details.append(element('p', 'vo-app-catalog-manifest', 'Manifest: ' + site.manifestUrl));
					const actions = element('div', 'vo-app-catalog-actions');
					append(
						actions,
						button('Open', () => launchInstalledApp(api, site)),
						button(
							'Uninstall',
							() => {
								uninstallSite(site.id);
								progress.textContent = 'Uninstalled ' + site.title;
							},
							'vo-app-button vo-app-catalog-remove'
						)
					);
					append(card, picture, details, actions);
					list.append(card);
				});
				wasmApps.forEach((site) => {
					const card = element('article', 'vo-app-catalog-card');
					const picture = element('img', 'vo-app-catalog-icon');
					picture.src = site.icon;
					picture.alt = '';
					const details = element('div', 'vo-app-catalog-details');
					append(
						details,
						element('h3', '', site.title),
						element('span', 'vo-app-catalog-type', 'WebAssembly App'),
						element('div', 'vo-app-catalog-url', site.manifestUrl),
						element('p', '', site.description || 'Isolated WebAssembly package')
					);
					const actions = element('div', 'vo-app-catalog-actions');
					append(
						actions,
						button('Open', () => openWasmApp(api, site.manifestUrl)),
						button(
							'Uninstall',
							() => {
								uninstallWasmApp(site.id);
								progress.textContent = 'Uninstalled ' + site.title;
							},
							'vo-app-button vo-app-catalog-remove'
						)
					);
					append(card, picture, details, actions);
					list.append(card);
				});
			};
			form.addEventListener('submit', async (event) => {
				event.preventDefault();
				install.disabled = true;
				progress.textContent = 'Reading website metadata...';
				try {
					if (kind.value === 'wasm') {
						const installed = await installWasmApp(address.value);
						progress.textContent = 'Installed ' + installed.title + ' as an isolated WebAssembly app.';
					} else {
						const installed = await installSite(address.value, kind.value as 'stomp' | 'pwa');
						progress.textContent =
							'Installed ' +
							installed.title +
							' as a ' +
							(installed.kind === 'pwa' ? 'vibeOS PWA launcher' : 'STomp app') +
							'.';
					}
					address.value = '';
					updateList();
				} catch (error) {
					progress.textContent =
						'Could not install: ' + (error instanceof Error ? error.message : String(error));
				} finally {
					install.disabled = false;
				}
			});
			window.addEventListener('vibeos:apps-changed', updateList);
			updateList();
			return () => window.removeEventListener('vibeos:apps-changed', updateList);
		},
	});
}

// vibeOS's applications, each a .desktop file of the applications folder
// (src/dom/appRegistry.ts) with Exec=vibeos-open <id>; the XFCE menu places
// them by their freedesktop.org categories
export function vibeosApplications(api: DesktopAPI): VibeosApp[] {
	refreshBuiltinMetadata();
	const emulatorIcon = 'devices/16/computer.png';
	const gamesIcon = 'categories/16/applications-games.png';
	const docIcon = 'mimetypes/16/text-x-generic.png';
	const webIcon = 'mimetypes/16/html.png';
	const settings = (
		id: string,
		name: string,
		icon: string,
		page: Parameters<typeof openXfceSettings>[1],
		comment: string
	): VibeosApp => ({
		id,
		name,
		comment,
		icon,
		categories: ['Settings', 'DesktopSettings', 'X-vibeOS-Settings'],
		launch: () => openXfceSettings(api, page),
	});
	const web = (id: string, label: string, url: string, fallback: string, width: number, height: number, categories: string[], defaultTitle = label): VibeosApp => {
		const info = cachedSiteInfo(url);
		const icon = siteIconForMenu(info?.icon, fallback);
		return {
			id,
			name: label,
			comment: info?.description || url,
			icon,
			categories,
			launch: () => api.openWebApp(info?.title || defaultTitle, info?.startUrl || url, icon, width, height),
		};
	};
	const game = (id: string, name: string, url: string, width: number, height: number, categories: string[], defaultIcon: string = gamesIcon): VibeosApp => {
		const info = cachedSiteInfo(new URL(assetUrl(url), location.origin).href);
		const icon = defaultIcon !== gamesIcon ? defaultIcon : (info?.icon ? siteIconForMenu(info.icon, defaultIcon) : defaultIcon);
		return {
			id,
			name,
			comment: info?.description || `Play ${name}`,
			icon,
			categories: ['Game', ...categories],
			launch: () => api.openWebApp(info?.title || name, url, icon, width, height),
		};
	};
	const vmGame = (name: string, profile: string, icon: string = gamesIcon): VibeosApp => ({
		id: 'vm-' + profile,
		name,
		comment: `${name} in the PC emulator`,
		icon,
		categories: ['Game', 'ArcadeGame', 'X-vibeOS-Emulator'],
		launch: () => api.openEmulator(profile),
	});
	const firstPath = (args: readonly string[]): string | undefined => {
		const value = args[0];
		if (!value) return undefined;
		if (!/^file:\/\//i.test(value)) return value;
		try {
			return decodeURIComponent(new URL(value).pathname);
		} catch {
			return undefined;
		}
	};
	const VM_WINDOWS_SEARCH_DIRS = [
		'/WINDOWS/system32',
		'/WINNT/system32',
		'/Windows/System32',
		'/WINDOWS',
		'/WINNT',
		'/Windows',
		'/Program Files/Windows NT/Accessories',
		'/Program Files/Accessories',
		'/Program Files/Internet Explorer',
		'/Program Files/Windows Media Player',
	];
	const FALLBACK_VIBEDOS_APP_BY_EXE: Readonly<Record<string, string>> = {
		'notepad.exe': 'win2k-notepad',
		'mspaint.exe': 'winxp-mspaint',
		'pbrush.exe': 'winxp-mspaint',
		'wordpad.exe': 'winxp-wordpad',
		'write.exe': 'winxp-wordpad',
		'regedit.exe': 'win2k-regedit',
		'cmd.exe': 'winxp-cmd',
		'command.com': 'winxp-cmd',
		'wmplayer.exe': 'winxp-mplay32',
		'mplayer2.exe': 'winxp-mplay32',
		'mplay32.exe': 'winxp-mplay32',
		'explorer.exe': 'winxp-explorer',
		'calc.exe': 'win2k-calc',
	};
	const inferCompatProfileFromVmMount = (
		mount?: MountedVmDisk | null,
		vmId?: string,
	): Win32CompatProfile | undefined => {
		const hint = `${vmId ?? ''} ${mount?.vmId ?? ''} ${mount?.name ?? ''} ${mount?.osLabel ?? ''}`.toLowerCase();
		if (/\b(tiny11|win11|windows\s*11)\b/.test(hint)) return 'win11';
		if (/\b(tiny10|win10|windows\s*10)\b/.test(hint)) return 'win10';
		if (/\b(tiny81|win81|windows\s*8\.?1?)\b/.test(hint)) return 'win81';
		if (/\b(tiny7|win7|windows\s*7)\b/.test(hint)) return 'win7';
		if (/\b(winxp|windows\s*xp)\b/.test(hint)) return 'winxp';
		if (/\b(win2k|windows\s*2000)\b/.test(hint)) return 'win2k';
		if (/\b(winnt4|windows\s*nt\s*4)\b/.test(hint)) return 'winnt4';
		if (/\b(winme|windows\s*me)\b/.test(hint)) return 'winme';
		if (/\b(win98|windows\s*98)\b/.test(hint)) return 'win98';
		if (/\b(win95|windows\s*95)\b/.test(hint)) return 'win95';
		switch (mount?.winTheme) {
			case 'mica11':
				return 'win11';
			case 'fluent10':
				return 'win10';
			case 'aero':
				return 'win7';
			case 'luna-blue':
				return 'winxp';
			default:
				return getActiveWin32CompatProfile();
		}
	};
	const launchFallbackExeForProfile = (
		desktopApi: DesktopAPI,
		exeName: string,
		targetArg: string,
		profile?: Win32CompatProfile,
	): boolean => {
		if (isModernWin32CompatProfile(profile)) {
			if (launchWin32Command(desktopApi, exeName, targetArg, profile)) {
				return true;
			}
		}
		const fallbackId = FALLBACK_VIBEDOS_APP_BY_EXE[exeName.toLowerCase()];
		if (fallbackId) {
			const launched = profile
				? withWin32CompatProfile(profile, () => openVibeosApp(fallbackId, [targetArg]))
				: openVibeosApp(fallbackId, [targetArg]);
			if (launched) return true;
		}
		return launchWin32Command(desktopApi, exeName, targetArg, profile);
	};
	const findNativeExeOnMount = async (
		mount: MountedVmDisk,
		exeName: string,
		preferredRelPath?: string,
	): Promise<string | null> => {
		if (preferredRelPath) {
			try {
				if (await mount.exists(preferredRelPath)) return preferredRelPath;
			} catch {
				// fall through to directory scan
			}
		}
		const target = exeName.toLowerCase();
		for (const dir of VM_WINDOWS_SEARCH_DIRS) {
			try {
				const entries = await mount.listDir(dir);
				const hit = entries.find((entry) => !entry.directory && entry.name.toLowerCase() === target);
				if (hit) return hit.relPath;
			} catch {
				// directory not present on this Windows edition
			}
		}
		return null;
	};
	const launchWithVibeDos = async (desktopApi: DesktopAPI, rawArgs: readonly string[]): Promise<void> => {
		let vmAppExe: string | undefined;
		let exeRelPath: string | undefined;
		const positional: string[] = [];
		for (let i = 0; i < rawArgs.length; i++) {
			const token = rawArgs[i];
			if (token === '--vm-app' && i + 1 < rawArgs.length) {
				vmAppExe = rawArgs[++i];
			} else if (token === '--exe-rel' && i + 1 < rawArgs.length) {
				exeRelPath = rawArgs[++i];
			} else {
				positional.push(token);
			}
		}

		const targetPath = firstPath(positional);
		const extraArgs = positional.slice(1);
		if (!targetPath) {
			const activeProfile = getActiveWin32CompatProfile();
			if (isModernWin32CompatProfile(activeProfile)) {
				openProfileWin32App(desktopApi, 'cmd', activeProfile!);
				return;
			}
			openVibeosApp('winxp-cmd');
			return;
		}

		const vmParsed = parseVmMountPath(targetPath);
		if (vmParsed) {
			const mount = vmParsed.mount ?? getMountedVmDisk(vmParsed.vmId);
			const vmProfile = inferCompatProfileFromVmMount(mount, vmParsed.vmId);
			const targetWinPath = vmMountPathToWinPath(vmParsed.vmId, vmParsed.relPath);
			if (vmAppExe) {
				if (mount) {
					const foundExe = await findNativeExeOnMount(mount, vmAppExe, exeRelPath);
					if (foundExe) {
						openWin32ExeFromVmDisk(desktopApi, mount, foundExe, [targetWinPath]);
						return;
					}
				}
				launchFallbackExeForProfile(desktopApi, vmAppExe, targetWinPath, vmProfile);
				return;
			}

			const ext = extractWindowsExtension(vmParsed.relPath);

			// an installer package is data for msiexec, not a PE image to run
			if (mount && ext === '.msi') {
				openNtMsiInstaller(
					desktopApi,
					{ path: targetWinPath, readBytes: () => mount.readFile(vmParsed.relPath) },
					vmProfile,
				);
				return;
			}
			if (mount && WINDOWS_DIRECT_EXEC_EXTENSIONS.has(ext)) {
				openWin32ExeFromVmDisk(desktopApi, mount, vmParsed.relPath, extraArgs);
				return;
			}

			const recs = queryWindowsFileAssociations(vmParsed.relPath, { vmId: vmParsed.vmId });
			const primary = recs.find((rec) => rec.exeName && rec.exeName !== '%1');
			if (primary) {
				if (mount) {
					const foundExe = await findNativeExeOnMount(mount, primary.exeName, primary.exeRelPath);
					if (foundExe) {
						openWin32ExeFromVmDisk(desktopApi, mount, foundExe, [targetWinPath]);
						return;
					}
				}
				if (launchFallbackExeForProfile(desktopApi, primary.exeName, targetWinPath, vmProfile)) {
					return;
				}
			}
			if (mount) {
				openWin32ExeFromVmDisk(desktopApi, mount, vmParsed.relPath, extraArgs);
			}
			return;
		}

		const activeProfile = getActiveWin32CompatProfile();
		if (/\.msi$/i.test(targetPath)) {
			openNtMsiInstaller(desktopApi, { path: targetPath }, activeProfile);
			return;
		}
		const driveCtx = parseWindowsDriveContext(targetPath);
		const winTarget = driveCtx ? driveCtx.winPath : `Z:${targetPath.replace(/\//g, '\\')}`;
		if (vmAppExe) {
			launchFallbackExeForProfile(desktopApi, vmAppExe, winTarget, activeProfile);
			return;
		}
		launchWin32Command(desktopApi, targetPath, extraArgs.join(' '), activeProfile);
	};
	const apps: VibeosApp[] = [
		settings('settings-manager', 'Settings Manager', 'categories/24/xfce4-settings.png', 'manager', 'Graphical Settings Manager for vibeOS'),
		settings('settings-appearance', 'Appearance', 'apps/24/preferences-desktop-theme.png', 'appearance', 'Customize the look of your desktop'),
		settings('settings-desktop', 'Desktop', 'apps/24/preferences-desktop-wallpaper.png', 'desktop', 'Set desktop background and menu and icon behavior'),
		settings('settings-panel', 'Panel', 'categories/24/xfce-system-settings.png', 'panel', 'Customize the panel'),
		settings('settings-window-manager', 'Window Manager', 'apps/24/preferences-system-windows.png', 'window-manager', 'Configure window behavior and shortcuts'),
		settings('settings-keyboard', 'Keyboard', 'devices/24/input-keyboard.png', 'keyboard', 'Edit keyboard settings and application shortcuts'),
		settings('settings-editor', 'Settings Editor', 'categories/24/xfce4-settings.png', 'editor', 'Graphical settings editor for Xfconf'),
		settings('settings-about', 'About vibeOS', 'categories/24/xfce4-settings.png', 'about', 'Information about vibeOS'),
		{
			id: 'settings',
			name: 'vibeOS settings',
			genericName: 'System Settings',
			comment: 'Screen, profile, proxy and welcome screen settings',
			icon: 'categories/16/package_settings.png',
			categories: ['Settings', 'X-vibeOS-Settings'],
			launch: () => openSettings(api),
		},
		{
			id: 'wallpaper-picker',
			name: 'Wallpaper Picker',
			comment: 'Choose the desktop wallpaper',
			icon: 'apps/24/preferences-desktop-wallpaper.png',
			categories: ['Settings', 'DesktopSettings'],
			launch: () => openWallpaperPicker(api),
		},
		{
			id: 'mouse',
			name: 'Mouse and Touchpad',
			comment: 'Configure pointer device behavior and appearance',
			icon: 'devices/16/input-mouse.png',
			categories: ['Settings', 'HardwareSettings'],
			launch: () => openMouseSettings(api),
		},
		{
			id: 'welcome',
			name: 'Getting Started',
			genericName: 'Quickstart and Changelog',
			comment: 'The vibeOS welcome screen and recent commits changelog',
			icon: 'categories/16/applications-system.png',
			categories: ['Utility', 'Settings', 'X-vibeOS-Settings'],
			keywords: ['welcome', 'quickstart', 'getting started', 'changelog', 'commits', 'help'],
			launch: () => openWelcome(api),
		},
		{
			id: 'emulator',
			name: 'vibeBox',
			genericName: 'Virtual Machine Manager',
			comment: 'Create and run virtual machines with Wisp networking',
			icon: emulatorIcon,
			categories: ['System', 'Emulator'],
			launch: (args) => api.openEmulator(args[0]),
		},
		{
			id: 'emulator-windows95',
			name: 'Windows 95',
			comment: 'Windows 95 in vibeBox',
			icon: winEraIcon('win95', 'computer'),
			categories: ['System', 'Emulator'],
			launch: () => api.openEmulator('windows95'),
		},
		web('nsvg', 'Nsvg', 'https://cojmar.github.io/nsvg/', 'mimetypes/16/image-x-generic.png', 1000, 800, ['Graphics', 'VectorGraphics']),
		{
			id: 'chrome-canvas',
			name: 'Chrome Canvas',
			comment: 'https://canvas.apps.chrome/',
			icon: siteIconForMenu(cachedSiteInfo('https://canvas.apps.chrome/')?.icon, 'categories/16/applications-graphics.png'),
			categories: ['Graphics', 'RasterGraphics'],
			launch: () =>
				api.openWebApp('Chrome Canvas', 'https://canvas.apps.chrome/', 'categories/16/applications-graphics.png', 960, 680),
		},
		{
			id: 'browser',
			name: 'vibeBrowser',
			genericName: 'Web Browser',
			comment: 'Browse the web through the vibeOS proxy',
			icon: 'apps/16/internet-web-browser.png',
			categories: ['Network', 'WebBrowser'],
			accepts: 'urls',
			launch: (args) => api.openBrowser(args[0]),
		},
		{
			id: 'supermium',
			name: 'Supermium',
			genericName: 'Web Browser',
			comment: 'Browse live websites in Supermium via the Stomp proxy',
			icon: 'apps/16/internet-web-browser.png',
			categories: ['Network', 'WebBrowser'],
			keywords: ['supermium', 'chrome', 'chromium', 'browser', 'web', 'stomp', 'krunk'],
			accepts: 'urls',
			launch: (args) => api.openBrowser(args[0]),
		},
		{
			id: 'msedge',
			name: 'Microsoft Edge (Legacy)',
			genericName: 'Web Browser',
			comment: 'Windows 10 Legacy Edge (EdgeHTML 18 / Rust vibe-edge) via Stomp',
			icon: EDGE_ICON_DATA_URL,
			categories: ['Network', 'WebBrowser'],
			keywords: ['edge', 'msedge', 'legacy-edge', 'microsoft-edge', 'browser', 'web', 'internet'],
			accepts: 'urls',
			launch: (args) => {
				void import('./legacyEdge').then((m) => m.openLegacyEdge(api, { initialUrl: args[0] }));
			},
		},
		{
			id: 'cpaitc',
			name: 'CPAITC',
			comment: 'Internet Cat Picture System',
			icon: 'mimetypes/16/image-x-generic.png',
			categories: ['Network'],
			launch: () => openCatPicture(api),
		},
		web('duckduckgo', 'DuckDuckGo', 'https://duckduckgo.com/', webIcon, 800, 600, ['Network', 'WebBrowser'], '[Proxied Webapp] DuckDuckGo'),
		web('bing', 'Bing', 'https://bing.com/', webIcon, 800, 600, ['Network', 'WebBrowser'], '[Proxied Webapp] Bing'),
		{
			id: 'vesktop',
			name: 'Vesktop',
			genericName: 'Discord Client',
			comment: 'Custom Discord desktop app',
			icon: '/electron-apps/vesktop/icon.png',
			categories: ['Network', 'Chat'],
			launch: () => {
				void import('../electron/index').then(({ launchAsarApp }) =>
					launchAsarApp(api, assetUrl('/electron-apps/vesktop/app.asar'), {
						appId: 'vesktop',
						name: 'Vesktop',
						icon: assetUrl('/electron-apps/vesktop/icon.png'),
						width: 1080,
						height: 720,
					})
				);
			},
		},
		{
			id: 'vscode',
			name: 'Visual Studio Code',
			genericName: 'Code Editor',
			comment: 'Code Editing. Redefined.',
			icon: '/electron-apps/vscode/icon.png',
			categories: ['Development', 'IDE', 'TextEditor'],
			launch: (args) => {
				const target = args[0]?.trim();
				void import('../electron/ideSandboxBridge').then(({ launchIsolatedIde }) =>
					launchIsolatedIde(
						api,
						'vscode',
						{
							title: 'Visual Studio Code',
							icon: '/electron-apps/vscode/icon.png',
							width: 1120,
							height: 740,
							backgroundColor: '#1e1e1e',
							frameless: true,
							args,
							...(target ? { folder: target } : {}),
						},
						(localApi) =>
							import('../electron/vscodeLauncher').then(({ launchVSCode }) =>
								launchVSCode(localApi, {
									icon: assetUrl('/electron-apps/vscode/icon.png'),
									...(target ? { folder: target } : {}),
								})
							)
					)
				);
			},
		},
		{
			id: 'claude',
			name: 'Claude',
			genericName: 'AI Assistant',
			comment: 'Desktop application for Claude.ai and Anthropic API',
			icon: '/electron-apps/claude/icon.png',
			categories: ['Development', 'IDE'],
			keywords: ['ai', 'chat', 'assistant', 'anthropic', 'claude', 'code', 'llm'],
			launch: (args) => {
				return import('../electron/ideSandboxBridge').then(({ launchIsolatedIde }) =>
					launchIsolatedIde(
						api,
						'claude',
						{
							title: 'Claude',
							icon: '/electron-apps/claude/icon.png',
							width: 1120,
							height: 740,
							backgroundColor: '#151515',
							args,
						},
						(localApi) =>
							import('../electron/aiAppsLauncher').then(({ launchClaude }) =>
								launchClaude(localApi, args)
							)
					)
				);
			},
		},
		{
			id: 'antigravity',
			name: 'Antigravity 2.0',
			genericName: 'Agentic Workspace',
			comment: 'Antigravity 2.0 agentic IDE and workspace hub',
			icon: '/electron-apps/antigravity/icon.png',
			categories: ['Development', 'IDE'],
			keywords: ['ai', 'agent', 'antigravity', 'darkmatter', 'ide', 'code', 'workspace'],
			launch: (args) => {
				void import('../electron/ideSandboxBridge').then(({ launchIsolatedIde }) =>
					launchIsolatedIde(
						api,
						'antigravity',
						{
							title: 'Antigravity 2.0',
							icon: '/electron-apps/antigravity/icon.png',
							width: 1220,
							height: 780,
							backgroundColor: '#131314',
							frameless: true,
							args,
						},
						(localApi) =>
							import('../electron/aiAppsLauncher').then(({ launchAntigravity }) =>
								launchAntigravity(localApi, args)
							)
					)
				);
			},
		},
		{
			id: 'darkmatter',
			name: 'Darkmatter',
			genericName: 'C11+WASM Antigravity IDE',
			comment: 'Real Darkmatter (cantseegravity) pure C11+WASM Antigravity IDE client (https://kali.best/)',
			icon: '/electron-apps/darkmatter/icon.png',
			categories: ['Development', 'IDE'],
			keywords: ['ai', 'agent', 'darkmatter', 'cantseegravity', 'antigravity', 'ide', 'wasm', 'kali.best'],
			launch: () => {
				void import('./vibebox/darkmatterSyncBridge').then(({ propagateDarkmatterSyncToEdition }) => {
					const payload = propagateDarkmatterSyncToEdition('vibeos');
					api.openWebApp('Darkmatter', payload.launchUrl, '/electron-apps/darkmatter/icon.png', 1024, 680);
				});
			},
		},
		{
			id: 'opencode',
			name: 'OpenCode',
			genericName: 'AI Coding Agent',
			comment: 'Multi-provider AI coding agent desktop client',
			icon: '/electron-apps/opencode/icon.png',
			categories: ['Development', 'IDE'],
			keywords: ['ai', 'agent', 'opencode', 'code', 'terminal', 'llm'],
			launch: (args) => {
				void import('../electron/ideSandboxBridge').then(({ launchIsolatedIde }) =>
					launchIsolatedIde(
						api,
						'opencode',
						{
							title: 'OpenCode',
							icon: '/electron-apps/opencode/icon.png',
							width: 1180,
							height: 760,
							backgroundColor: '#080808',
							args,
						},
						(localApi) =>
							import('../electron/aiAppsLauncher').then(({ launchOpenCode }) =>
								launchOpenCode(localApi, args)
							)
					)
				);
			},
		},
		{
			id: 'cursor',
			name: 'Cursor',
			genericName: 'AI Code Editor',
			comment: 'AI-first code editor powered by cursor-byok and Puter AI',
			icon: '/electron-apps/cursor/icon.png',
			categories: ['Development', 'IDE', 'TextEditor'],
			keywords: ['ai', 'agent', 'cursor', 'ide', 'code', 'editor', 'composer', 'byok'],
			launch: (args) => {
				const target = args[0]?.trim();
				void import('../electron/ideSandboxBridge').then(({ launchIsolatedIde }) =>
					launchIsolatedIde(
						api,
						'cursor',
						{
							title: 'Cursor',
							icon: '/electron-apps/cursor/icon.png',
							width: 1180,
							height: 740,
							backgroundColor: '#181818',
							frameless: true,
							args,
							...(target ? { folder: target } : {}),
						},
						(localApi) =>
							import('../electron/cursorLauncher').then(({ launchCursor }) =>
								launchCursor(localApi, {
									icon: assetUrl('/electron-apps/cursor/icon.png'),
									...(target ? { folder: target } : {}),
								})
							)
					)
				);
			},
		},
		{
			id: 'text-editor',
			name: 'Text Editor',
			comment: 'Edit text files',
			icon: 'categories/16/applications-office.png',
			categories: ['Utility', 'TextEditor'],
			launch: () => openTextEditor(api),
		},
		{
			id: 'file-manager',
			name: 'File Manager',
			comment: 'Browse the guest file system',
			icon: 'apps/16/system-file-manager.png',
			categories: ['System', 'FileTools', 'FileManager'],
			accepts: 'files',
			launch: (args) => {
				const path = firstPath(args);
				if (path === undefined) openFileManager(api);
				else openFileManager(api, path);
			},
		},
		{
			id: 'terminal',
			name: 'Terminal',
			genericName: 'Terminal Emulator',
			comment: 'Use the dsh command line of the vibeOS kernel',
			icon: emulatorIcon,
			categories: ['System', 'TerminalEmulator'],
			launch: (args) => {
				const path = firstPath(args);
				if (path === undefined) openShellTerminal(api, '/home/user');
				else openShellTerminal(api, path);
			},
		},
		{
			id: 'js-terminal',
			name: 'JS Terminal',
			genericName: 'JavaScript Console',
			comment: 'Node.js REPL in the vibeOS kernel',
			icon: emulatorIcon,
			categories: ['Development'],
			launch: () => openTerminal(api),
		},
		{
			id: 'app-finder',
			name: 'App Finder',
			genericName: 'Application Finder',
			comment: 'Find and launch applications installed on your system',
			icon: 'actions/16/system-search.png',
			categories: ['Utility', 'Core'],
			launch: () => {
				void import('./appFinder').then(({ openAppFinder }) => openAppFinder(api));
			},
		},
		{
			id: 'app-manager',
			name: 'App Manager',
			genericName: 'Application Manager',
			comment: 'Install STomp apps, PWA launchers and WebAssembly packages',
			icon: 'categories/16/package_settings.png',
			categories: ['System', 'PackageManager'],
			launch: () => openAppManager(api),
		},
		{
			id: 'gnome-disks',
			name: 'Disks',
			genericName: 'Disk Utility',
			comment: 'Manage drives, disk images, Google Drive, USB MTP devices and encryption',
			icon: 'devices/24/drive-harddisk.png',
			categories: ['System', 'HardwareSettings'],
			keywords: ['disk', 'drive', 'partition', 'format', 'benchmark', 'luks', 'encryption', 'usb', 'mtp', 'gdrive'],
			launch: () => openGnomeDisks(api),
		},
		{
			id: 'system-analyzer',
			name: 'System Analyzer',
			genericName: 'Code and Disk Analyzer',
			comment: 'Treemaps of the file systems, the source architecture, the build targets and PE files',
			icon: 'apps/16/gnome-system-monitor.png',
			categories: ['System', 'Monitor'],
			keywords: ['treemap', 'bundle', 'dependency', 'graph', 'symbols', 'pe', 'dll', 'imports', 'exports'],
			launch: () => {
				void import('./systemAnalyzer').then(({ openSystemAnalyzer }) => openSystemAnalyzer(api));
			},
		},
		{
			id: 'ristretto',
			name: 'Ristretto Image Viewer',
			genericName: 'Image Viewer',
			comment: 'Look at your images easily',
			icon: 'mimetypes/24/image-x-generic.png',
			categories: ['Graphics', 'Viewer'],
			keywords: ['image', 'photo', 'picture', 'viewer', 'slideshow', 'gallery', 'ristretto'],
			mimeTypes: [
				'image/png',
				'image/jpeg',
				'image/gif',
				'image/webp',
				'image/bmp',
				'image/svg+xml',
				'image/x-icon',
				'image/vnd.microsoft.icon',
				'image/avif',
				'image/tiff',
			],
			launch: (args) => {
				openRistrettoWindow(api, args[0]);
			},
		},
		{
			id: 'remmina',
			name: 'Remmina',
			genericName: 'Remote Desktop Client',
			comment: 'Connect to remote desktops (RDP, VNC, SSH, SPICE)',
			icon: 'apps/24/preferences-desktop-remote-desktop.png',
			categories: ['Network', 'RemoteAccess'],
			keywords: ['rdp', 'vnc', 'ssh', 'spice', 'remote', 'desktop', 'remmina'],
			mimeTypes: ['application/x-remmina', 'application/x-rdp', 'application/x-virt-viewer'],
			launch: (args) => {
				void import('./remmina').then((m) => m.openRemminaWindow(api, args[0]));
			},
		},
		{
			id: 'wasm-app-manager',
			name: 'WASM App Manager',
			comment: 'Install and run sandboxed WebAssembly packages',
			icon: 'mimetypes/16/gnome-package.png',
			categories: ['System', 'PackageManager'],
			launch: () => openWasmAppManager(api),
		},
		...builtinWasmApps.map(
			(item): VibeosApp => ({
				id: wasmAppId(item.manifestUrl.split('/').at(-2) ?? 'app'),
				name: item.title,
				comment: 'A sandboxed WebAssembly application',
				icon: 'mimetypes/24/gnome-package.png',
				categories: ['X-vibeOS-WebAssembly'],
				launch: () => openWasmApp(api, item.manifestUrl),
			})
		),
		{
			id: 'windowtest',
			name: 'windowtest1',
			comment: 'A window with native HTML controls',
			icon: 'categories/16/package_settings.png',
			categories: ['Development', 'X-vibeOS-Demo'],
			launch: () => openWindowDemo(api),
		},
		{
			id: 'transcript',
			name: 'Transcript',
			comment: 'The vibeOS transcript',
			icon: docIcon,
			categories: ['X-vibeOS-Demo'],
			launch: () => openTranscript(api),
		},
		{
			id: 'markdown',
			name: 'Markdown',
			comment: 'The Markdown viewer demo',
			icon: docIcon,
			categories: ['Office', 'Viewer'],
			launch: () => openMarkdown(api, 'Markdown demo', undefined, markdownExample),
		},
		game('game-2048', '2048', '/appfiles/2048/index.html', 550, 800, ['LogicGame'], gameIcon('2048.png')),
		game('game-tetris', 'Tetris', '/appfiles/tetris/index.html', 760, 740, ['BlocksGame'], gameIcon('tetris.png')),
		game('game-breakout', 'Breakout', '/appfiles/breakout/index.html', 700, 570, ['ArcadeGame'], gameIcon('breakout.png')),
		vmGame('Floppy Bird', 'floppybird', gameIcon('floppybird.png')),
		vmGame('TetrOS', 'tetros', gameIcon('tetros.png')),
		vmGame('Invaders', 'invaders', gameIcon('invaders.png')),
		vmGame('Pillman', 'pillman', gameIcon('pillman.png')),
		vmGame('bootRogue', 'bootrogue', gameIcon('bootrogue.png')),
		vmGame('Dino', 'dino', gameIcon('dino.png')),
		vmGame('BootChess', 'bootchess', gameIcon('bootchess.png')),
		vmGame('DOOF', 'doof', gameIcon('doof.png')),
		{
			id: 'game-doom-win32',
			name: 'DOOM',
			genericName: 'First-Person Shooter',
			comment: 'DOOM (Freedoom Phase 1) in vibeDOS Suite',
			icon: winxpIcon('input-gaming.png'),
			categories: ['Wine', 'Game'],
			keywords: ['doom', 'freedoom', 'fps', 'win32', 'game', 'shooter'],
			launch: (args) =>
				openBundledWin32App(
					api,
					{
						id: 'game-doom-win32',
						title: 'DOOM',
						exeUrl: '/win32-games/doom/doom.exe',
						exeName: 'doom.exe',
						extraFiles: [{ url: '/win32-games/doom/freedoom1.wad.gz', name: 'freedoom1.wad' }],
						args: ['-iwad', 'C:\\doom\\freedoom1.wad'],
						icon: winxpIcon('input-gaming.png'),
						preferGui: true,
						width: 642,
						height: 432,
						minWidth: 322,
						minHeight: 232,
					},
					args
				),
		},
		{
			id: 'game-minecraft-1122',
			name: 'Minecraft 1.12.2',
			genericName: 'Sandbox Game',
			comment: 'Minecraft 1.12.2 on vibeDOS Java 8 WebGL2 + V8 JIT runtime',
			icon: (() => {
				provideIcon(MINECRAFT_1122_ICON, MINECRAFT_1122_ICON);
				return MINECRAFT_1122_ICON;
			})(),
			categories: ['Game', 'Wine'],
			keywords: ['minecraft', '1.12.2', 'java', 'lwjgl', 'webgl2', 'sandbox', 'game'],
			launch: (args) => openMinecraft1122(api, args ?? []),
		},
		{
			id: 'game-minecraft-launcher',
			name: 'Minecraft Launcher',
			genericName: 'Game Launcher',
			comment: 'Install Minecraft versions, manage skins and servers, and start the 1.12.2 client',
			icon: (() => {
				provideIcon(MINECRAFT_1122_ICON, MINECRAFT_1122_ICON);
				return MINECRAFT_1122_ICON;
			})(),
			categories: ['Game'],
			keywords: ['minecraft', 'launcher', 'versions', 'skins', 'servers', 'multiplayer', 'rustlaunchermc'],
			launch: () => {
				void import('./mcLauncher').then((m) => m.openMinecraftLauncher(api));
			},
		},
		{
			id: 'game-roblox',
			name: 'Roblox (Web)',
			genericName: 'Online Game Platform',
			comment: 'Play Roblox on holyWisp (WebClient.wasm, Luau, 51,495-game archive)',
			icon: gameIcon(ROBLOX_WEB_ICON),
			categories: ['Game'],
			keywords: ['roblox', 'luau', 'rbxl', 'rbxlx', 'holywisp', 'webclient', 'game', 'games'],
			launch: () => {
				const info = cachedSiteInfo('https://roblox.int.eli.gift/');
				const icon = gameIcon(ROBLOX_WEB_ICON);
				api.openWebApp(info?.title || 'Roblox (Web)', info?.startUrl || 'https://roblox.int.eli.gift/', icon, 1080, 720);
			},
		},
		{
			id: 'game-lain-psx',
			name: 'Serial Experiments Lain (PSX)',
			genericName: 'PSX Adventure Game',
			comment: 'Play Serial Experiments Lain (PSX) 3D web player directly',
			icon: gameIcon('lain-psx.png'),
			categories: ['Game', 'AdventureGame'],
			keywords: ['lain', 'serial experiments lain', 'psx', 'ps1', 'playstation', '3d', 'laingame', 'game'],
			launch: () => {
				openLainGame(api, gameIcon('lain-psx.png'));
			},
		},
		{
			id: 'roblox-studio',
			name: 'Roblox Studio',
			genericName: '3D Game Engine & IDE',
			comment: 'Launch authentic RobloxStudioBeta.exe (PE32) via vibe-win with STomp WebView bridge for https://roblox.int.eli.gift',
			icon: (() => {
				provideIcon(ROBLOX_STUDIO_ICON, ROBLOX_STUDIO_ICON);
				return ROBLOX_STUDIO_ICON;
			})(),
			categories: ['Development', 'Game'],
			keywords: ['roblox', 'studio', 'robloxstudiobeta', 'rbxl', 'luau', 'pe32', 'win32', 'ide', '3d'],
			launch: (args) =>
				openBundledWin32App(
					api,
					{
						id: 'roblox-studio',
						title: 'Roblox Studio',
						exeUrl: '/roblox-studio/RobloxStudioBeta.exe',
						exeName: 'RobloxStudioBeta.exe',
						manifestUrl: '/app-bundles/roblox-studio/manifest.json',
						cwd: 'C:\\RobloxStudio',
						extraFiles: [
							{ url: '/roblox-studio/AppSettings.xml', name: 'AppSettings.xml' },
							{ url: '/roblox-studio/GlobalSettings_13.xml', name: 'GlobalSettings_13.xml' },
							{
								url: '/roblox-studio/GlobalSettings_13.xml',
								name: 'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml',
							},
							{ url: '/roblox-studio/ClientSettings/ClientAppSettings.json', name: 'ClientSettings/ClientAppSettings.json' },
							{ url: '/roblox-studio/RobloxStudioRibbon.xml', name: 'RobloxStudioRibbon.xml' },
							{ url: '/roblox-studio/ReflectionMetadata.xml', name: 'ReflectionMetadata.xml' },
							{ url: '/roblox-studio/ApplicationConfig/OAuth2Config.json', name: 'ApplicationConfig/OAuth2Config.json' },
							{ url: '/roblox-studio/ssl/cacert.pem', name: 'ssl/cacert.pem' },
							{ url: '/roblox-studio/Places/Crossroads.rbxl', name: 'Places/Crossroads.rbxl' },
							{ url: '/roblox-studio/Qt5Core.dll', name: 'Qt5Core.dll' },
							{ url: '/roblox-studio/Qt5Gui.dll', name: 'Qt5Gui.dll' },
							{ url: '/roblox-studio/Qt5Widgets.dll', name: 'Qt5Widgets.dll' },
							{ url: '/roblox-studio/Qt5Network.dll', name: 'Qt5Network.dll' },
							{ url: '/roblox-studio/Qt5Qml.dll', name: 'Qt5Qml.dll' },
							{ url: '/roblox-studio/Qt5QmlModels.dll', name: 'Qt5QmlModels.dll' },
							{ url: '/roblox-studio/Qt5QmlWorkerScript.dll', name: 'Qt5QmlWorkerScript.dll' },
							{ url: '/roblox-studio/Qt5Quick.dll', name: 'Qt5Quick.dll' },
							{ url: '/roblox-studio/Qt5QuickControls2.dll', name: 'Qt5QuickControls2.dll' },
							{ url: '/roblox-studio/Qt5QuickTemplates2.dll', name: 'Qt5QuickTemplates2.dll' },
							{ url: '/roblox-studio/Qt5QuickParticles.dll', name: 'Qt5QuickParticles.dll' },
							{ url: '/roblox-studio/Qt5QuickShapes.dll', name: 'Qt5QuickShapes.dll' },
							{ url: '/roblox-studio/Qt5Concurrent.dll', name: 'Qt5Concurrent.dll' },
							{ url: '/roblox-studio/Qt5OpenGL.dll', name: 'Qt5OpenGL.dll' },
							{ url: '/roblox-studio/Qt5PrintSupport.dll', name: 'Qt5PrintSupport.dll' },
							{ url: '/roblox-studio/Qt5Sql.dll', name: 'Qt5Sql.dll' },
							{ url: '/roblox-studio/Qt5Xml.dll', name: 'Qt5Xml.dll' },
							{ url: '/roblox-studio/d3dcompiler_47.dll', name: 'd3dcompiler_47.dll' },
							{ url: '/roblox-studio/d3dcsx_47.dll', name: 'd3dcsx_47.dll' },
							{ url: '/roblox-studio/libEGL.dll', name: 'libEGL.dll' },
							{ url: '/roblox-studio/libGLESv2.dll', name: 'libGLESv2.dll' },
							{ url: '/roblox-studio/QtitanBase.dll', name: 'QtitanBase.dll' },
							{ url: '/roblox-studio/QtitanDocking.dll', name: 'QtitanDocking.dll' },
							{ url: '/roblox-studio/QtitanRibbon.dll', name: 'QtitanRibbon.dll' },
							{ url: '/roblox-studio/libfbxsdk.dll', name: 'libfbxsdk.dll' },
							{ url: '/roblox-studio/sgCore.dll', name: 'sgCore.dll' },
							{ url: '/roblox-studio/Plugins/Qt5/platforms/qwindows.dll', name: 'Plugins/Qt5/platforms/qwindows.dll' },
							{ url: '/roblox-studio/Plugins/Qt5/styles/qwindowsvistastyle.dll', name: 'Plugins/Qt5/styles/qwindowsvistastyle.dll' },
							{ url: '/roblox-studio/Plugins/Qt5/imageformats/qgif.dll', name: 'Plugins/Qt5/imageformats/qgif.dll' },
							{ url: '/roblox-studio/Plugins/Qt5/imageformats/qjpeg.dll', name: 'Plugins/Qt5/imageformats/qjpeg.dll' },
							{ url: '/roblox-studio/shaders/shaders_d3d10.pack', name: 'shaders/shaders_d3d10.pack' },
							{ url: '/roblox-studio/shaders/shaders_d3d10_1.pack', name: 'shaders/shaders_d3d10_1.pack' },
							{ url: '/roblox-studio/shaders/shaders_d3d11.pack', name: 'shaders/shaders_d3d11.pack' },
							{ url: '/roblox-studio/shaders/shaders_glsl.pack', name: 'shaders/shaders_glsl.pack' },
							{ url: '/roblox-studio/shaders/shaders_glsl3.pack', name: 'shaders/shaders_glsl3.pack' },
							{ url: '/roblox-studio/shaders/shaders_vulkan_desktop.pack', name: 'shaders/shaders_vulkan_desktop.pack' },
						],
						extraDirs: [
							{ url: '/roblox-studio/Qml', name: 'Qml' },
							{ url: '/roblox-studio/content', name: 'content' },
							{ url: '/roblox-studio/PlatformContent', name: 'PlatformContent' },
							{ url: '/roblox-studio/BuiltInPlugins', name: 'BuiltInPlugins' },
							{ url: '/roblox-studio/BuiltInStandalonePlugins', name: 'BuiltInStandalonePlugins' },
							{ url: '/roblox-studio/ExtraContent', name: 'ExtraContent' },
						],
						env: {
							QT_PLUGIN_PATH: 'C:\\RobloxStudio\\Plugins\\Qt5',
							QML2_IMPORT_PATH: 'C:\\RobloxStudio\\Qml',
							QT_QPA_PLATFORM: 'windows',
							QT_OPENGL: 'angle',
							QSG_RENDER_LOOP: 'threaded',
							QML_DISABLE_DISK_CACHE: '1',
						},
						args: ['-baseUrl', 'https://roblox.int.eli.gift'],
						icon: ROBLOX_STUDIO_ICON,
						preferGui: true,
						memoryMb: 256,
						maxMemoryMb: 1024,
						width: 1026,
						height: 740,
						minWidth: 640,
						minHeight: 420,
					},
					args ?? []
				),
		},
		{
			id: 'roblox-player',
			name: 'Roblox Player',
			genericName: '3D Game Client',
			comment: 'Launch authentic RobloxPlayerBeta.exe (PE32+ x64) via vibe-win for https://roblox.int.eli.gift',
			icon: (() => {
				provideIcon(ROBLOX_PLAYER_ICON, ROBLOX_PLAYER_ICON);
				return ROBLOX_PLAYER_ICON;
			})(),
			categories: ['Game'],
			keywords: ['roblox', 'player', 'robloxplayerbeta', 'client', 'pe32+', 'x64', 'win32', 'game', '3d'],
			launch: (args) =>
				openBundledWin32App(
					api,
					{
						id: 'roblox-player',
						title: 'Roblox Player',
						exeUrl: '/roblox-player/RobloxPlayerBeta.exe',
						exeName: 'RobloxPlayerBeta.exe',
						manifestUrl: '/app-bundles/roblox-player/manifest.json',
						cwd: 'C:\\RobloxPlayer',
						extraFiles: [
							{ url: '/roblox-player/AppSettings.xml', name: 'AppSettings.xml' },
							{ url: '/roblox-player/RobloxPlayerBeta.dll', name: 'RobloxPlayerBeta.dll' },
							{ url: '/roblox-player/RobloxCrashHandler.exe', name: 'RobloxCrashHandler.exe' },
							{ url: '/roblox-player/WebView2Loader.dll', name: 'WebView2Loader.dll' },
							{ url: '/roblox-player/COPYRIGHT.txt', name: 'COPYRIGHT.txt' },
							{ url: '/roblox-player/ssl/cacert.pem', name: 'ssl/cacert.pem' },
							{ url: '/roblox-player/shaders/shaders_d3d10.pack', name: 'shaders/shaders_d3d10.pack' },
							{ url: '/roblox-player/shaders/shaders_d3d10_1.pack', name: 'shaders/shaders_d3d10_1.pack' },
							{ url: '/roblox-player/shaders/shaders_d3d11.pack', name: 'shaders/shaders_d3d11.pack' },
							{ url: '/roblox-player/shaders/shaders_glsl3.pack', name: 'shaders/shaders_glsl3.pack' },
							{ url: '/roblox-player/shaders/shaders_vulkan_desktop.pack', name: 'shaders/shaders_vulkan_desktop.pack' },
						],
						extraDirs: [
							{ url: '/roblox-player/content', name: 'content' },
							{ url: '/roblox-player/PlatformContent', name: 'PlatformContent' },
							{ url: '/roblox-player/ExtraContent', name: 'ExtraContent' },
						],
						args: ['-baseUrl', 'https://roblox.int.eli.gift'],
						icon: ROBLOX_PLAYER_ICON,
						preferGui: true,
						memoryMb: 256,
						maxMemoryMb: 1024,
						width: 1120,
						height: 720,
						minWidth: 640,
						minHeight: 420,
					},
					args ?? []
				),
		},
		{
			id: 'vibedos',
			name: 'vibeDOS',
			genericName: 'Windows Compatibility Layer',
			comment: 'Run Windows executables and native Windows applications with vibeDOS',
			icon: iconUrl('mimetypes/24/application-x-executable.png'),
			categories: ['Wine', 'System'],
			keywords: ['vibedos', 'wine', 'windows', 'exe', 'com', 'bat', 'cmd', 'msi', 'win32', 'dos'],
			accepts: 'files',
			mimeTypes: [
				'application/vnd.microsoft.portable-executable',
				'application/x-ms-dos-executable',
				'application/x-dosexec',
				'application/x-msdownload',
				'application/x-msdos-program',
				'application/x-bat',
				'application/x-cmd',
				'application/x-msi',
				'application/x-executable',
			],
			launch: (args) => {
				void launchWithVibeDos(api, args ?? []);
			},
		},
		{
			id: 'vibedos-java',
			name: 'vibeDOS Java 8 Runtime',
			genericName: 'Java 8 JVM',
			comment: 'Run Java 8 JAR files with V8 JIT and LWJGL2 WebGL2 acceleration',
			icon: MINECRAFT_1122_FALLBACK_ICON,
			categories: ['Wine', 'Development'],
			keywords: ['java', 'java.exe', 'javaw', 'jvm', 'jar', 'jre8', 'vibedos'],
			noDisplay: true,
			launch: (args) => {
				const argv = args ?? [];
				const jarFlagIdx = argv.indexOf('-jar');
				if (jarFlagIdx >= 0 && argv[jarFlagIdx + 1]) {
					const jarUrl = argv[jarFlagIdx + 1];
					const rest = argv.slice(jarFlagIdx + 2);
					runJavaJar(api, jarUrl, undefined, rest);
					return;
				}
				if (argv[0] && (argv[0].endsWith('.jar') || argv[0].startsWith('http'))) {
					runJavaJar(api, argv[0], argv[1], argv.slice(2));
					return;
				}
				runJavaJar(api, MINECRAFT_1122_JAR_URL, 'net.minecraft.client.main.Main', argv);
			},
		},
		{
			id: 'win2k-notepad',
			name: 'Notepad',
			genericName: 'Text Editor',
			comment: 'Notepad in vibeDOS Suite',
			icon: winRealIcon('winxp/notepad.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'wine', 'win32', 'notepad', 'text', 'editor'],
			accepts: 'files',
			mimeTypes: ['text/plain', 'application/x-zerosize'],
			launch: (args) => {
				const path = firstPath(args);
				openEmulatedWinXpApp(
					api,
					{
						id: 'win2k-notepad',
						title: 'Notepad',
						exePath: 'WINDOWS/system32/notepad.exe',
						icon: winRealIcon('winxp/notepad.png'),
						width: 560,
						height: 420,
					},
					path !== undefined ? [path] : []
				);
			},
		},
		{
			id: 'win2k-calc',
			name: 'Calculator',
			genericName: 'Calculator',
			comment: 'Calculator in vibeDOS Suite',
			icon: winRealIcon('winxp/calc.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'wine', 'win32', 'calculator', 'calc', 'math'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'win2k-calc',
						title: 'Calculator',
						exePath: 'WINDOWS/system32/calc.exe',
						icon: winRealIcon('winxp/calc.png'),
						width: 310,
						height: 310,
						minWidth: 260,
						minHeight: 260,
					},
					args
				),
		},
		{
			id: 'winxp-mspaint',
			name: 'Paint',
			genericName: 'Image Editor',
			comment: 'Paint in vibeDOS Suite',
			icon: winRealIcon('winxp/mspaint.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'wine', 'win32', 'paint', 'mspaint', 'draw', 'image'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-mspaint',
						title: 'Paint',
						exePath: 'WINDOWS/system32/mspaint.exe',
						companionPaths: ['WINDOWS/system32/MFC42u.DLL'],
						icon: winRealIcon('winxp/mspaint.png'),
						width: 680,
						height: 500,
					},
					args
				),
		},
		{
			id: 'winxp-wordpad',
			name: 'WordPad',
			genericName: 'Word Processor',
			comment: 'WordPad in vibeDOS Suite',
			icon: winxpIcon('application-rtf.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'wine', 'win32', 'wordpad', 'rtf', 'document', 'editor'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-wordpad',
						title: 'WordPad',
						exePath: 'Program Files/Windows NT/Accessories/wordpad.exe',
						companionPaths: ['WINDOWS/system32/MFC42u.DLL'],
						icon: winxpIcon('application-rtf.png'),
						width: 640,
						height: 480,
						cwd: 'C:\\Program Files\\Windows NT\\Accessories',
					},
					args
				),
		},
		{
			id: 'winxp-explorer',
			name: 'Windows Explorer',
			genericName: 'File Manager',
			comment: 'Windows Explorer (explorer.exe) in vibeDOS Suite',
			icon: winxpIcon('system-file-manager.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'wine', 'win32', 'explorer', 'files', 'folder', 'manager'],
			accepts: 'files',
			// explorer.exe run on its own becomes the shell, so a folder request goes through
			// launchWin32Command, which opens the folder instead of a second desktop.
			// Standalone WASM shell view is ON by default; set localStorage['vibebox.explorerWasm'] = '0' to opt out.
			launch: (args) => {
				const initialRoot = args && args.length > 0 ? args.join(' ') : 'C:\\';
				if (isExplorerWasmEnabled()) {
					api.openWindow({
						title: 'Windows Explorer (WASM)',
						icon: winxpIcon('system-file-manager.png'),
						width: 640,
						height: 440,
						render: (win) => {
							let disposed = false;
							let mounted: { dispose(): void } | null = null;
							win.content.style.padding = '0';
							win.content.style.overflow = 'hidden';
							const guestSource = api.getGuestFsSource?.('winxp') ?? undefined;
							void mountExplorerWasmShell(win.content, {
								presetKey: 'winxp',
								initialRoot,
								source: guestSource,
								onStatus: (text) => {
									if (!disposed) win.setTitle(`Windows Explorer - ${text}`);
								},
							}).then((shell) => {
								if (disposed) {
									shell.dispose();
								} else {
									mounted = shell;
								}
							});
							return () => {
								disposed = true;
								mounted?.dispose();
								mounted = null;
							};
						},
					});
					return;
				}
				launchWin32Command(api, 'explorer.exe', initialRoot, 'winxp');
			},
		},
		{
			id: 'winxp-supermium',
			name: 'Supermium',
			genericName: 'Web Browser',
			comment: 'Supermium browser in vibeDOS Suite',
			icon: winxpIcon('web-browser.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'wine', 'win32', 'supermium', 'chromium', 'chrome', 'browser', 'web', 'internet'],
			accepts: 'urls',
			launch: (args) => openSupermiumWin32App(api, args),
		},
		{
			id: 'win2k-taskmgr',
			name: 'Task Manager',
			genericName: 'System Monitor',
			comment: 'Task Manager in vibeDOS Suite',
			icon: winxpIcon('utilities-system-monitor.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'wine', 'win32', 'task', 'manager', 'taskmgr', 'processes'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'win2k-taskmgr',
						title: 'Task Manager',
						exePath: 'WINDOWS/system32/taskmgr.exe',
						icon: winxpIcon('utilities-system-monitor.png'),
						width: 540,
						height: 530,
					},
					args
				),
		},
		{
			id: 'win2k-regedit',
			name: 'Registry Editor',
			genericName: 'Registry Editor',
			comment: 'Registry Editor in vibeDOS Suite',
			icon: winxpIcon('applications-system.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'wine', 'win32', 'registry', 'regedit'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'win2k-regedit',
						title: 'Registry Editor',
						exePath: 'WINDOWS/regedit.exe',
						icon: winxpIcon('applications-system.png'),
						width: 680,
						height: 500,
						cwd: 'C:\\WINDOWS',
					},
					args
				),
		},
		{
			id: 'winxp-charmap',
			name: 'Character Map',
			genericName: 'Character Map',
			comment: 'Character Map in vibeDOS Suite',
			icon: winxpIcon('accessories-character-map.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'wine', 'win32', 'charmap', 'character', 'unicode', 'font'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-charmap',
						title: 'Character Map',
						exePath: 'WINDOWS/system32/charmap.exe',
						companionPaths: ['WINDOWS/system32/GetUName.dll'],
						icon: winxpIcon('accessories-character-map.png'),
						width: 520,
						height: 440,
					},
					args
				),
		},
		{
			id: 'winxp-sndvol32',
			name: 'Volume Control',
			genericName: 'Audio Mixer',
			comment: 'Volume Control in vibeDOS Suite',
			icon: winxpIcon('audio-volume-high.png'),
			categories: ['Wine', 'AudioVideo'],
			keywords: ['windows', 'wine', 'win32', 'volume', 'mixer', 'sound', 'sndvol32'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-sndvol32',
						title: 'Volume Control',
						exePath: 'WINDOWS/system32/sndvol32.exe',
						icon: winxpIcon('audio-volume-high.png'),
						width: 460,
						height: 300,
					},
					args
				),
		},
		{
			id: 'winxp-cmd',
			name: 'Command Prompt',
			genericName: 'Win32 Command Prompt',
			comment: 'Real Windows cmd.exe running in Win32 Console Host (conhost)',
			icon: winRealIcon('winxp/cmd.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'wine', 'win32', 'cmd', 'command', 'prompt', 'conhost', 'dos', 'shell'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-cmd',
						title: 'Command Prompt',
						exePath: 'WINDOWS/system32/cmd.exe',
						icon: winRealIcon('winxp/cmd.png'),
						cwd: 'C:\\',
						width: 690,
						height: 450,
					},
					args
				),
		},
		{
			id: 'winxp-winver',
			name: 'About Windows',
			genericName: 'System Information',
			comment: 'About Windows in vibeDOS Suite',
			icon: winxpIcon('dialog-information.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'wine', 'win32', 'winver', 'about', 'version'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-winver',
						title: 'About Windows',
						exePath: 'WINDOWS/system32/winver.exe',
						icon: winxpIcon('dialog-information.png'),
						width: 440,
						height: 340,
					},
					args
				),
		},
		{
			id: 'winxp-mplay32',
			name: 'Media Player',
			genericName: 'Media Player',
			comment: 'Media Player in vibeDOS Suite',
			icon: winxpIcon('applications-multimedia.png'),
			categories: ['Wine', 'AudioVideo'],
			keywords: ['windows', 'wine', 'win32', 'media', 'player', 'mplay32', 'audio', 'video'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-mplay32',
						title: 'Media Player',
						exePath: 'WINDOWS/system32/mplay32.exe',
						icon: winxpIcon('applications-multimedia.png'),
						width: 400,
						height: 126,
						minWidth: 260,
						minHeight: 120,
					},
					args
				),
		},
		{
			id: 'winxp-osk',
			name: 'On-Screen Keyboard',
			genericName: 'Accessibility Keyboard',
			comment: 'On-Screen Keyboard in vibeDOS Suite',
			icon: winxpIcon('input-keyboard.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'wine', 'win32', 'keyboard', 'osk', 'accessibility'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-osk',
						title: 'On-Screen Keyboard',
						exePath: 'WINDOWS/system32/osk.exe',
						icon: winxpIcon('input-keyboard.png'),
						width: 640,
						height: 240,
					},
					args
				),
		},
		{
			id: 'winxp-clipbrd',
			name: 'ClipBook Viewer',
			genericName: 'Clipboard Viewer',
			comment: 'ClipBook Viewer in vibeDOS Suite',
			icon: winxpIcon('edit-paste.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'wine', 'win32', 'clipboard', 'clipbrd', 'clipbook'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-clipbrd',
						title: 'ClipBook Viewer',
						exePath: 'WINDOWS/system32/clipbrd.exe',
						icon: winxpIcon('edit-paste.png'),
						width: 540,
						height: 380,
					},
					args
				),
		},
		{
			id: 'winxp-dxdiag',
			name: 'DirectX Diagnostic',
			genericName: 'System Diagnostics',
			comment: 'DirectX Diagnostic Tool in vibeDOS Suite',
			icon: winxpIcon('video-display.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'wine', 'win32', 'directx', 'dxdiag', 'diagnostic'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-dxdiag',
						title: 'DirectX Diagnostic',
						exePath: 'WINDOWS/system32/dxdiag.exe',
						icon: winxpIcon('video-display.png'),
						width: 640,
						height: 480,
					},
					args
				),
		},
		{
			id: 'win2k-winmine',
			name: 'Minesweeper',
			genericName: 'Minesweeper',
			comment: 'Minesweeper in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['windows', 'wine', 'win32', 'minesweeper', 'winmine', 'game'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'win2k-winmine',
						title: 'Minesweeper',
						exePath: 'WINDOWS/system32/winmine.exe',
						icon: winxpIcon('applications-games.png'),
						width: 240,
						height: 310,
						minWidth: 190,
						minHeight: 250,
					},
					args
				),
		},
		{
			id: 'win2k-sol',
			name: 'Solitaire',
			genericName: 'Solitaire',
			comment: 'Solitaire in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['windows', 'wine', 'win32', 'solitaire', 'cards', 'game'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'win2k-sol',
						title: 'Solitaire',
						exePath: 'WINDOWS/system32/sol.exe',
						companionPaths: ['WINDOWS/system32/cards.dll'],
						icon: winxpIcon('applications-games.png'),
						width: 680,
						height: 520,
						minWidth: 480,
						minHeight: 360,
					},
					args
				),
		},
		{
			id: 'win2k-freecell',
			name: 'FreeCell',
			genericName: 'FreeCell',
			comment: 'FreeCell in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['windows', 'wine', 'win32', 'freecell', 'cards', 'game'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'win2k-freecell',
						title: 'FreeCell',
						exePath: 'WINDOWS/system32/freecell.exe',
						companionPaths: ['WINDOWS/system32/cards.dll'],
						icon: winxpIcon('applications-games.png'),
						width: 680,
						height: 520,
						minWidth: 480,
						minHeight: 360,
					},
					args
				),
		},
		{
			id: 'winxp-spider',
			name: 'Spider Solitaire',
			genericName: 'Spider Solitaire',
			comment: 'Spider Solitaire in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['windows', 'wine', 'win32', 'spider', 'solitaire', 'cards', 'game'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-spider',
						title: 'Spider Solitaire',
						exePath: 'WINDOWS/system32/spider.exe',
						icon: winxpIcon('applications-games.png'),
						width: 720,
						height: 540,
						minWidth: 480,
						minHeight: 360,
					},
					args
				),
		},
		{
			id: 'winxp-mshearts',
			name: 'Hearts',
			genericName: 'Hearts',
			comment: 'Hearts in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['windows', 'wine', 'win32', 'hearts', 'mshearts', 'cards', 'game'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-mshearts',
						title: 'Hearts',
						exePath: 'WINDOWS/system32/mshearts.exe',
						companionPaths: ['WINDOWS/system32/MFC42u.DLL'],
						icon: winxpIcon('applications-games.png'),
						width: 680,
						height: 520,
					},
					args
				),
		},
		{
			id: 'winxp-pinball',
			name: '3D Pinball',
			genericName: 'Pinball',
			comment: '3D Pinball Space Cadet in vibeDOS Suite',
			icon: winxpIcon('input-gaming.png'),
			categories: ['Wine', 'Game'],
			keywords: ['windows', 'wine', 'win32', 'pinball', 'space', 'cadet', 'game'],
			launch: (args) =>
				openEmulatedWinXpApp(
					api,
					{
						id: 'winxp-pinball',
						title: '3D Pinball',
						exePath: 'Program Files/Windows NT/Pinball/PINBALL.EXE',
						icon: winxpIcon('input-gaming.png'),
						width: 640,
						height: 480,
						cwd: 'C:\\Program Files\\Windows NT\\Pinball',
					},
					args
				),
		},
		{
			id: 'win11-desktop',
			name: 'Windows 11',
			genericName: 'Virtual Machine',
			comment: 'Windows 11 (Tiny 11 x64) in vibeBox',
			icon: winRealIcon('win11/computer.png'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win11', 'windows 11', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-tiny11'),
		},
		{
			id: 'win10-desktop',
			name: 'Windows 10',
			genericName: 'Virtual Machine',
			comment: 'Windows 10 (Tiny 10 x86) in vibeBox',
			icon: winRealIcon('win10/computer.png'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win10', 'windows 10', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-tiny10'),
		},
		{
			id: 'win81-desktop',
			name: 'Windows 8.1',
			genericName: 'Virtual Machine',
			comment: 'Windows 8.1 (Tiny 8.1 x86) in vibeBox',
			icon: winRealIcon('win81/computer.png'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win81', 'windows 8.1', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-tiny81'),
		},
		{
			id: 'win7-desktop',
			name: 'Windows 7',
			genericName: 'Virtual Machine',
			comment: 'Windows 7 (Tiny 7 x86) in vibeBox',
			icon: winRealIcon('win7-aero/start-orb-normal.png'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win7', 'windows 7', 'aero', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-tiny7'),
		},
		{
			id: 'winxp-desktop',
			name: 'Windows XP',
			genericName: 'Virtual Machine',
			comment: 'Windows XP Professional in vibeBox',
			icon: winEraIcon('winxp', 'computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'winxp', 'windows xp', 'luna', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-winxp'),
		},
		{
			id: 'win2k-desktop',
			name: 'Windows 2000',
			genericName: 'Virtual Machine',
			comment: 'Windows 2000 Professional in vibeBox',
			icon: winEraIcon('win2k', 'computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win2k', 'windows 2000', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-win2k'),
		},
		{
			id: 'win98-desktop',
			name: 'Windows 98',
			genericName: 'Virtual Machine',
			comment: 'Windows 98 SE in vibeBox',
			icon: winEraIcon('win98', 'computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win98', 'windows 98', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-win98'),
		},
		{
			id: 'winme-desktop',
			name: 'Windows ME',
			genericName: 'Virtual Machine',
			comment: 'Windows Millennium Edition in vibeBox',
			icon: winEraIcon('winme', 'computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'winme', 'windows me', 'millennium', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-winme'),
		},
		{
			id: 'winnt4-desktop',
			name: 'Windows NT 4.0',
			genericName: 'Virtual Machine',
			comment: 'Windows NT 4.0 Workstation in vibeBox',
			icon: winEraIcon('winnt4', 'computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'winnt4', 'windows nt', 'nt4', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-winnt4'),
		},
		{
			id: 'win95-desktop',
			name: 'Windows 95',
			genericName: 'Virtual Machine',
			comment: 'Windows 95 in vibeBox',
			icon: winEraIcon('win95', 'computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win95', 'windows 95', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-win95'),
		},
		{
			id: 'winnt351-desktop',
			name: 'Windows NT 3.51',
			genericName: 'Virtual Machine',
			comment: 'Windows NT 3.51 Workstation in vibeBox',
			icon: winEraIcon('win31', 'computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'nt351', 'nt 3.51', 'windows nt', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-winnt35'),
		},
		{
			id: 'win32-progman',
			name: 'Program Manager (ProgMan)',
			genericName: 'Windows Program Manager',
			comment: 'Classic Windows 3.1 Program Manager shell with default groups and File Manager',
			icon: winEraIcon('win31', 'progman'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'progman', 'program manager', 'win31', 'winnt', 'shell', 'classic'],
			launch: () => openRealProgmanDesktop(api, 'win31', winEraIcon('win31', 'progman')),
		},
		{
			id: 'winnt31-desktop',
			name: 'Windows NT 3.1',
			genericName: 'Virtual Machine',
			comment: 'Windows NT 3.1 in vibeBox',
			icon: winEraIcon('win31', 'computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'nt31', 'nt 3.1', 'windows nt', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-winnt31'),
		},
		{
			id: 'win31-desktop',
			name: 'Windows 3.1',
			genericName: 'Virtual Machine',
			comment: 'Windows 3.1 in vibeBox',
			icon: winEraIcon('win31', 'progman'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win31', 'windows 3.1', 'program manager', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-win31'),
		},
		{
			id: 'win30-desktop',
			name: 'Windows 3.0',
			genericName: 'Virtual Machine',
			comment: 'Windows 3.0 in vibeBox',
			icon: winEraIcon('win31', 'progman'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win30', 'windows 3.0', 'program manager', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-win30'),
		},
		{
			id: 'win20-desktop',
			name: 'Windows 2.0',
			genericName: 'Virtual Machine',
			comment: 'Windows 2.03 in vibeBox',
			icon: winEraIcon('win31', 'progman'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win2', 'win20', 'windows 2.0', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-win203'),
		},
		{
			id: 'win101-desktop',
			name: 'Windows 1.01',
			genericName: 'Virtual Machine',
			comment: 'Windows 1.01 in vibeBox',
			icon: winEraIcon('win31', 'progman'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['windows', 'win1', 'win101', 'windows 1.01', 'vibebox', 'desktop'],
			launch: () => api.openEmulator('vibedos-win101'),
		},
		{
			id: 'winxp-hle-desktop',
			name: 'Windows XP (HRT Session)',
			genericName: 'Win32 HRT Shell',
			comment: 'The Windows XP Professional shell run on the TypeScript Win32 HRT instead of a virtual machine',
			icon: winEraIcon('winxp', 'computer'),
			categories: ['X-vibeOS-WindowsHle'],
			keywords: ['windows', 'winxp', 'windows xp', 'luna', 'hrt', 'hle', 'shell'],
			launch: () => openKernelWindowsDesktop(api, 'winxp', winEraIcon('winxp', 'computer')),
		},
		{
			id: 'win2k-hle-desktop',
			name: 'Windows 2000 (HRT Session)',
			genericName: 'Win32 HRT Shell',
			comment: 'The Windows 2000 Professional shell run on the TypeScript Win32 HRT instead of a virtual machine',
			icon: winEraIcon('win2k', 'computer'),
			categories: ['X-vibeOS-WindowsHle'],
			keywords: ['windows', 'win2k', 'windows 2000', 'hrt', 'hle', 'shell'],
			launch: () => openKernelWindowsDesktop(api, 'win2k', winEraIcon('win2k', 'computer')),
		},
		{
			id: 'win98-hle-desktop',
			name: 'Windows 98 (HRT Session)',
			genericName: 'Win32 HRT Shell',
			comment: 'The Windows 98 SE shell run on the TypeScript Win32 HRT instead of a virtual machine',
			icon: winEraIcon('win98', 'computer'),
			categories: ['X-vibeOS-WindowsHle'],
			keywords: ['windows', 'win98', 'windows 98', 'hrt', 'hle', 'shell'],
			launch: () => openKernelWindowsDesktop(api, 'win98', winEraIcon('win98', 'computer')),
		},
		{
			id: 'winme-hle-desktop',
			name: 'Windows ME (HRT Session)',
			genericName: 'Win32 HRT Shell',
			comment: 'The Windows Millennium Edition shell run on the TypeScript Win32 HRT instead of a virtual machine',
			icon: winEraIcon('winme', 'computer'),
			categories: ['X-vibeOS-WindowsHle'],
			keywords: ['windows', 'winme', 'windows me', 'millennium', 'hrt', 'hle', 'shell'],
			launch: () => openKernelWindowsDesktop(api, 'winme', winEraIcon('winme', 'computer')),
		},
		{
			id: 'winnt4-hle-desktop',
			name: 'Windows NT 4.0 (HRT Session)',
			genericName: 'Win32 HRT Shell',
			comment: 'The Windows NT 4.0 Workstation shell run on the TypeScript Win32 HRT instead of a virtual machine',
			icon: winEraIcon('winnt4', 'computer'),
			categories: ['X-vibeOS-WindowsHle'],
			keywords: ['windows', 'winnt4', 'windows nt', 'nt4', 'hrt', 'hle', 'shell'],
			launch: () => openKernelWindowsDesktop(api, 'winnt4', winEraIcon('winnt4', 'computer')),
		},
		{
			id: 'win95-hle-desktop',
			name: 'Windows 95 (HRT Session)',
			genericName: 'Win32 HRT Shell',
			comment: 'The Windows 95 shell run on the TypeScript Win32 HRT instead of a virtual machine',
			icon: winEraIcon('win95', 'computer'),
			categories: ['X-vibeOS-WindowsHle'],
			keywords: ['windows', 'win95', 'windows 95', 'hrt', 'hle', 'shell'],
			launch: () => openKernelWindowsDesktop(api, 'win95', winEraIcon('win95', 'computer')),
		},
		{
			id: 'win31-hle-desktop',
			name: 'Windows 3.1 (HRT Session)',
			genericName: 'Win32 HRT Shell',
			comment: 'The Windows 3.1 shell run on the TypeScript Win32 HRT instead of a virtual machine',
			icon: winEraIcon('win31', 'progman'),
			categories: ['X-vibeOS-WindowsHle'],
			keywords: ['windows', 'win31', 'windows 3.1', 'program manager', 'hrt', 'hle', 'shell'],
			launch: () => openRealProgmanDesktop(api, 'win31', winEraIcon('win31', 'progman')),
		},
		{
			id: 'reactos-desktop',
			name: 'ReactOS Desktop',
			genericName: 'ReactOS Shell',
			comment: 'ReactOS explorer.exe, shell32, comctl32 and browseui from the ReactOS disk, run on the Win32 HRT',
			icon: reactosIcon('computer'),
			categories: ['X-vibeOS-WindowsDesktops'],
			keywords: ['reactos', 'windows', 'nt', 'classic', 'shell', 'desktop'],
			launch: () => openRealExplorerDesktop(api, 'win2k', reactosIcon('computer'), { guestSystem: 'reactos' }),
		},
		{
			id: 'win11-notepad',
			name: 'Windows 11 Notepad',
			genericName: 'Text Editor',
			comment: 'Windows 11 inbox Notepad (notepad.exe) with Mica theme',
			icon: winRealIcon('win11/notepad.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'win11', 'windows 11', 'notepad', 'text', 'editor'],
			accepts: 'files',
			launch: (args) => {
				const path = firstPath(args);
				openProfileWin32App(api, 'notepad', 'win11', path !== undefined ? [path] : [], {
					id: 'win11-notepad',
					title: 'Windows 11 Notepad',
					icon: winRealIcon('win11/notepad.png'),
				});
			},
		},
		{
			id: 'win11-cmd',
			name: 'Windows 11 Command Prompt',
			genericName: 'Win32 Command Prompt',
			comment: 'Windows 11 inbox cmd.exe in Windows 11 Terminal host',
			icon: winRealIcon('win11/cmd.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'win11', 'windows 11', 'cmd', 'command', 'prompt', 'terminal'],
			launch: (args) =>
				openProfileWin32App(api, 'cmd', 'win11', args, {
					id: 'win11-cmd',
					title: 'Windows 11 Command Prompt',
					icon: winRealIcon('win11/cmd.png'),
				}),
		},
		{
			id: 'win11-powershell',
			name: 'Windows 11 PowerShell',
			genericName: 'Windows PowerShell',
			comment: 'Windows 11 inbox powershell.exe in Windows 11 Terminal host',
			icon: winRealIcon('win11/cmd.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'win11', 'windows 11', 'powershell', 'pwsh', 'shell', 'terminal'],
			launch: (args) =>
				openProfileWin32App(api, 'powershell', 'win11', args, {
					id: 'win11-powershell',
					title: 'Windows PowerShell',
					icon: winRealIcon('win11/cmd.png'),
				}),
		},
		{
			id: 'win10-notepad',
			name: 'Windows 10 Notepad',
			genericName: 'Text Editor',
			comment: 'Windows 10 inbox Notepad (notepad.exe) with Fluent theme',
			icon: winRealIcon('win10/notepad.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'win10', 'windows 10', 'notepad', 'text', 'editor'],
			accepts: 'files',
			launch: (args) => {
				const path = firstPath(args);
				openProfileWin32App(api, 'notepad', 'win10', path !== undefined ? [path] : [], {
					id: 'win10-notepad',
					title: 'Windows 10 Notepad',
					icon: winRealIcon('win10/notepad.png'),
				});
			},
		},
		{
			id: 'win10-cmd',
			name: 'Windows 10 Command Prompt',
			genericName: 'Win32 Command Prompt',
			comment: 'Windows 10 inbox cmd.exe running in Win32 Console Host',
			icon: winRealIcon('win10/cmd.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'win10', 'windows 10', 'cmd', 'command', 'prompt', 'terminal'],
			launch: (args) =>
				openProfileWin32App(api, 'cmd', 'win10', args, {
					id: 'win10-cmd',
					title: 'Windows 10 Command Prompt',
					icon: winRealIcon('win10/cmd.png'),
				}),
		},
		{
			id: 'win7-notepad',
			name: 'Windows 7 Notepad',
			genericName: 'Text Editor',
			comment: 'Windows 7 inbox Notepad (notepad.exe) with Aero theme',
			icon: winRealIcon('win7/notepad.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'win7', 'windows 7', 'notepad', 'text', 'editor', 'aero'],
			accepts: 'files',
			launch: (args) => {
				const path = firstPath(args);
				openProfileWin32App(api, 'notepad', 'win7', path !== undefined ? [path] : [], {
					id: 'win7-notepad',
					title: 'Windows 7 Notepad',
					icon: winRealIcon('win7/notepad.png'),
				});
			},
		},
		{
			id: 'win7-cmd',
			name: 'Windows 7 Command Prompt',
			genericName: 'Win32 Command Prompt',
			comment: 'Windows 7 inbox cmd.exe running in Win32 Console Host',
			icon: winRealIcon('win7/cmd.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'win7', 'windows 7', 'cmd', 'command', 'prompt', 'aero'],
			launch: (args) =>
				openProfileWin32App(api, 'cmd', 'win7', args, {
					id: 'win7-cmd',
					title: 'Windows 7 Command Prompt',
					icon: winRealIcon('win7/cmd.png'),
				}),
		},
		{
			id: 'win7-calc',
			name: 'Windows 7 Calculator',
			genericName: 'Calculator',
			comment: 'Windows 7 inbox Calculator (calc.exe) with Aero theme',
			icon: winRealIcon('win7/calc.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'win7', 'windows 7', 'calc', 'calculator', 'aero'],
			launch: (args) =>
				openProfileWin32App(api, 'calc', 'win7', args, {
					id: 'win7-calc',
					title: 'Windows 7 Calculator',
					icon: winRealIcon('win7/calc.png'),
				}),
		},
		{
			id: 'win7-snippingtool',
			name: 'Windows 7 Snipping Tool',
			genericName: 'Screenshot Tool',
			comment: 'Windows 7 inbox Snipping Tool (SnippingTool.exe)',
			icon: winRealIcon('apps/win7-snippingtool.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['windows', 'win7', 'windows 7', 'snipping', 'snippingtool', 'screenshot'],
			launch: (args) =>
				openProfileWin32App(api, 'snippingtool', 'win7', args, {
					id: 'win7-snippingtool',
					title: 'Snipping Tool',
					icon: winRealIcon('apps/win7-snippingtool.png'),
				}),
		},
		{
			id: 'portable-windows-catalog',
			name: 'Portable Windows Catalog (104 Apps)',
			genericName: 'Portable Windows Apps',
			comment: 'Browse and launch 104 portable multi-version Windows and MS-DOS apps (440 OS versions)',
			icon: winxpIcon('applications-system.png'),
			categories: ['Wine', 'System'],
			keywords: ['windows', 'portable', 'vapp', 'catalog', 'dos', 'blender', 'skifree', 'winrar', 'gimp', 'vlc', 'apps'],
			launch: () => openPortableAppCatalog(api),
		},
		{
			id: 'vapp-skifree',
			name: 'SkiFree',
			genericName: 'Classic Windows Game',
			comment: 'Official freeware 32-bit SkiFree (ski32.exe, portable .vapp.br)',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['skifree', 'ski', 'ski32', 'win31', 'entertainment pack', 'game', 'yeti', 'vapp'],
			launch: (args) =>
				openPortableVapp(api, 'skifree', {
					osId: 'win31',
					versionId: 'win32-freeware',
					title: 'SkiFree',
					icon: winxpIcon('applications-games.png'),
					args,
				}),
		},
		{
			id: 'vapp-blender-204',
			name: 'Blender 2.04',
			genericName: '3D Graphics',
			comment: 'Blender 2.04 (Windows 2000 portable .vapp.br with BBkey and Python15.dll)',
			icon: winxpIcon('applications-graphics.png'),
			categories: ['Wine', 'Graphics'],
			keywords: ['blender', '3d', 'graphics', 'modeling', 'win2k', 'vapp'],
			launch: (args) =>
				openPortableVapp(api, 'blender', {
					osId: 'win2k',
					versionId: 'win2k-2.04',
					title: 'Blender 2.04',
					icon: winxpIcon('applications-graphics.png'),
					args,
				}),
		},
		{
			id: 'vapp-blender-160',
			name: 'Blender 1.60',
			genericName: '3D Graphics',
			comment: 'Blender 1.60 (Windows 2000 portable .vapp.br with BBkey)',
			icon: winxpIcon('applications-graphics.png'),
			categories: ['Wine', 'Graphics'],
			keywords: ['blender', '1.60', '3d', 'graphics', 'win2k', 'vapp'],
			launch: (args) =>
				openPortableVapp(api, 'blender', {
					osId: 'win2k',
					versionId: 'win2k-1.60',
					title: 'Blender 1.60',
					icon: winxpIcon('applications-graphics.png'),
					args,
				}),
		},
		{
			id: 'vapp-dos-command',
			name: 'COMMAND.COM (DOS Shell)',
			genericName: 'MS-DOS Shell',
			comment: 'MS-DOS 6.22 COMMAND.COM running in vibeDOS 16-bit machine',
			icon: winxpIcon('utilities-terminal.png'),
			categories: ['Wine', 'System'],
			keywords: ['dos', 'msdos', 'command.com', 'shell', 'prompt', '16-bit'],
			launch: (args) =>
				openPortableVapp(api, 'dos-shell', {
					osId: 'msdos',
					versionId: 'msdos',
					title: 'MS-DOS COMMAND.COM',
					icon: winxpIcon('utilities-terminal.png'),
					args,
				}),
		},
		{
			id: 'vapp-gimp',
			name: 'GIMP 2.0',
			genericName: 'Image Editor',
			comment: 'GIMP 2.0 portable Windows package in vibeDOS Suite',
			icon: winxpIcon('applications-graphics.png'),
			categories: ['Wine', 'Graphics'],
			keywords: ['gimp', 'image', 'photo', 'graphics', 'editor'],
			launch: (args) =>
				openPortableVapp(api, 'gimp', {
					osId: 'win2k',
					versionId: 'win2k-2.0',
					title: 'GIMP 2.0',
					icon: winxpIcon('applications-graphics.png'),
					args,
				}),
		},
		{
			id: 'vapp-audacity',
			name: 'Audacity',
			genericName: 'Audio Editor',
			comment: 'Audacity audio editor in vibeDOS Suite',
			icon: winxpIcon('applications-multimedia.png'),
			categories: ['Wine', 'AudioVideo'],
			keywords: ['audacity', 'audio', 'sound', 'recorder', 'editor'],
			launch: (args) =>
				openPortableVapp(api, 'audacity', {
					osId: 'win2k',
					title: 'Audacity',
					icon: winxpIcon('applications-multimedia.png'),
					args,
				}),
		},
		{
			id: 'vapp-cavestory',
			name: 'Cave Story',
			genericName: 'Platform Game',
			comment: 'Cave Story (Doukutsu Monogatari) in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['cavestory', 'cave story', 'doukutsu', 'game', 'platformer'],
			launch: (args) =>
				openPortableVapp(api, 'cavestory', {
					osId: 'win2k',
					title: 'Cave Story',
					icon: winxpIcon('applications-games.png'),
					args,
				}),
		},
		{
			id: 'vapp-vlc',
			name: 'VLC Media Player',
			genericName: 'Media Player',
			comment: 'VLC Media Player portable Windows package in vibeDOS Suite',
			icon: winxpIcon('applications-multimedia.png'),
			categories: ['Wine', 'AudioVideo'],
			keywords: ['vlc', 'video', 'media', 'player', 'audio'],
			launch: (args) =>
				openPortableVapp(api, 'vlc', {
					osId: 'win2k',
					title: 'VLC Media Player',
					icon: winxpIcon('applications-multimedia.png'),
					args,
				}),
		},
		{
			id: 'vapp-winamp',
			name: 'Winamp',
			genericName: 'Music Player',
			comment: 'Classic Winamp media player in vibeDOS Suite',
			icon: winxpIcon('applications-multimedia.png'),
			categories: ['Wine', 'AudioVideo'],
			keywords: ['winamp', 'mp3', 'music', 'audio', 'player'],
			launch: (args) =>
				openPortableVapp(api, 'winamp', {
					osId: 'win2k',
					title: 'Winamp',
					icon: winxpIcon('applications-multimedia.png'),
					args,
				}),
		},
		{
			id: 'vapp-notepadpp',
			name: 'Notepad++',
			genericName: 'Code Editor',
			comment: 'Notepad++ source code editor in vibeDOS Suite',
			icon: winxpIcon('accessories-text-editor.png'),
			categories: ['Wine', 'Utility', 'Development'],
			keywords: ['notepad++', 'notepadpp', 'editor', 'code', 'text'],
			launch: (args) =>
				openPortableVapp(api, 'notepadpp', {
					osId: 'win2k',
					title: 'Notepad++',
					icon: winxpIcon('accessories-text-editor.png'),
					args,
				}),
		},
		{
			id: 'vapp-dev-cpp',
			name: 'Dev-C++',
			genericName: 'C/C++ IDE',
			comment: 'Bloodshed Dev-C++ IDE in vibeDOS Suite',
			icon: winxpIcon('applications-accessories.png'),
			categories: ['Wine', 'Development'],
			keywords: ['devcpp', 'dev-cpp', 'dev-c++', 'c++', 'ide', 'compiler'],
			launch: (args) =>
				openPortableVapp(api, 'dev-cpp', {
					osId: 'win2k',
					title: 'Dev-C++',
					icon: winxpIcon('applications-accessories.png'),
					args,
				}),
		},
		{
			id: 'vapp-inkscape',
			name: 'Inkscape',
			genericName: 'Vector Graphics',
			comment: 'Inkscape vector graphics editor in vibeDOS Suite',
			icon: winxpIcon('applications-graphics.png'),
			categories: ['Wine', 'Graphics'],
			keywords: ['inkscape', 'svg', 'vector', 'graphics', 'draw'],
			launch: (args) =>
				openPortableVapp(api, 'inkscape', {
					osId: 'win2k',
					title: 'Inkscape',
					icon: winxpIcon('applications-graphics.png'),
					args,
				}),
		},
		{
			id: 'vapp-povray',
			name: 'POV-Ray 3.5',
			genericName: 'Ray Tracer',
			comment: 'POV-Ray 3.5 for Windows in vibeDOS Suite',
			icon: winxpIcon('applications-graphics.png'),
			categories: ['Wine', 'Graphics'],
			keywords: ['povray', 'pov-ray', '3d', 'raytracer', 'render'],
			launch: (args) =>
				openPortableVapp(api, 'povray', {
					osId: 'win95',
					versionId: 'win95-3.5',
					title: 'POV-Ray 3.5',
					icon: winxpIcon('applications-graphics.png'),
					args,
				}),
		},
		{
			id: 'vapp-hover',
			name: 'Hover!',
			genericName: '3D Game',
			comment: 'Microsoft Hover! (Windows 95) in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['hover', 'win95', 'microsoft', 'game', '3d'],
			launch: (args) =>
				openPortableVapp(api, 'hover', {
					osId: 'win95',
					title: 'Hover!',
					icon: winxpIcon('applications-games.png'),
					args,
				}),
		},
		{
			id: 'vapp-winrar',
			name: 'WinRAR',
			genericName: 'Archive Manager',
			comment: 'WinRAR archiver (Windows 7 portable) in vibeDOS Suite',
			icon: winxpIcon('system-file-manager.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['winrar', 'rar', 'zip', 'archive', 'compress'],
			launch: (args) =>
				openPortableVapp(api, 'winrar', {
					osId: 'win7',
					title: 'WinRAR',
					icon: winxpIcon('system-file-manager.png'),
					args,
				}),
		},
		{
			id: 'vapp-everything',
			name: 'Everything Search',
			genericName: 'File Search',
			comment: 'Everything instant file search (Windows 7 portable) in vibeDOS Suite',
			icon: winxpIcon('edit-find.png'),
			categories: ['Wine', 'Utility'],
			keywords: ['everything', 'search', 'files', 'index', 'win7'],
			launch: (args) =>
				openPortableVapp(api, 'everything', {
					osId: 'win7',
					title: 'Everything Search',
					icon: winxpIcon('edit-find.png'),
					args,
				}),
		},
		{
			id: 'vapp-foxit',
			name: 'Foxit Reader',
			genericName: 'PDF Viewer',
			comment: 'Foxit Reader PDF viewer (Windows 7 portable) in vibeDOS Suite',
			icon: winxpIcon('applications-office.png'),
			categories: ['Wine', 'Office'],
			keywords: ['foxit', 'pdf', 'reader', 'document', 'win7'],
			launch: (args) =>
				openPortableVapp(api, 'foxit', {
					osId: 'win7',
					title: 'Foxit Reader',
					icon: winxpIcon('applications-office.png'),
					args,
				}),
		},
		{
			id: 'vapp-idafree',
			name: 'IDA Free',
			genericName: 'Disassembler',
			comment: 'IDA Free interactive disassembler in vibeDOS Suite',
			icon: winxpIcon('application-x-executable.png'),
			categories: ['Wine', 'Development'],
			keywords: ['ida', 'idafree', 'disassembler', 'reverse', 'debugger'],
			launch: (args) =>
				openPortableVapp(api, 'idafree', {
					osId: 'win2k',
					title: 'IDA Free',
					icon: winxpIcon('application-x-executable.png'),
					args,
				}),
		},
		{
			id: 'vapp-milkytracker',
			name: 'MilkyTracker',
			genericName: 'Music Tracker',
			comment: 'MilkyTracker XM/MOD chiptune tracker in vibeDOS Suite',
			icon: winxpIcon('applications-multimedia.png'),
			categories: ['Wine', 'AudioVideo'],
			keywords: ['milkytracker', 'tracker', 'xm', 'mod', 'music'],
			launch: (args) =>
				openPortableVapp(api, 'milkytracker', {
					osId: 'win2k',
					title: 'MilkyTracker',
					icon: winxpIcon('applications-multimedia.png'),
					args,
				}),
		},
		{
			id: 'vapp-nethack',
			name: 'NetHack',
			genericName: 'Roguelike Game',
			comment: 'NetHack for Windows in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['nethack', 'roguelike', 'dungeon', 'game'],
			launch: (args) =>
				openPortableVapp(api, 'nethack', {
					osId: 'win2k',
					title: 'NetHack',
					icon: winxpIcon('applications-games.png'),
					args,
				}),
		},
		{
			id: 'vapp-freeciv',
			name: 'Freeciv',
			genericName: 'Strategy Game',
			comment: 'Freeciv 2.1.11 turn-based strategy game in vibeDOS Suite',
			icon: winxpIcon('applications-games.png'),
			categories: ['Wine', 'Game'],
			keywords: ['freeciv', 'civilization', 'strategy', 'game'],
			launch: (args) =>
				openPortableVapp(api, 'freeciv', {
					osId: 'win2k',
					versionId: 'win2k-2.1.11',
					title: 'Freeciv',
					icon: winxpIcon('applications-games.png'),
					args,
				}),
		},
		{
			id: 'vapp-xaos',
			name: 'XaoS',
			genericName: 'Fractal Zoomer',
			comment: 'XaoS 3.1 real-time interactive fractal zoomer in vibeDOS Suite',
			icon: winxpIcon('applications-graphics.png'),
			categories: ['Wine', 'Graphics'],
			keywords: ['xaos', 'fractal', 'mandelbrot', 'graphics'],
			launch: (args) =>
				openPortableVapp(api, 'xaos', {
					osId: 'win2k',
					versionId: 'win2k-3.1',
					title: 'XaoS',
					icon: winxpIcon('applications-graphics.png'),
					args,
				}),
		},
		{
			id: 'vapp-retrozilla',
			name: 'RetroZilla',
			genericName: 'Web Browser',
			comment: 'RetroZilla (ProtoWeb) web browser in vibeDOS Suite',
			icon: winxpIcon('applications-internet.png'),
			categories: ['Wine', 'Network'],
			keywords: ['retrozilla', 'mozilla', 'protoweb', 'browser', 'internet'],
			launch: (args) =>
				openPortableVapp(api, 'retrozilla', {
					osId: 'win2k',
					title: 'RetroZilla',
					icon: winxpIcon('applications-internet.png'),
					args,
				}),
		},
		...(
			[
				// Internet & Communication
				{ id: 'vapp-kmforwin2k', pkg: 'kmforwin2k', osId: 'win2k', versionId: 'win2k', name: 'K-Meleon', genericName: 'Web Browser', comment: 'K-Meleon lightweight Gecko browser in vibeDOS Suite', icon: 'web-browser.png', categories: ['Wine', 'Network', 'WebBrowser'], keywords: ['k-meleon', 'kmeleon', 'kmforwin2k', 'browser', 'web'] },
				{ id: 'vapp-lynx', pkg: 'lynx', osId: 'win2k', versionId: 'win2k', name: 'Lynx Browser', genericName: 'Text Web Browser', comment: 'Lynx text-mode web browser in vibeDOS Suite', icon: 'applications-internet.png', categories: ['Wine', 'Network', 'WebBrowser'], keywords: ['lynx', 'text', 'browser', 'web', 'terminal'] },
				{ id: 'vapp-outlook-express', pkg: 'outlook-express', osId: 'win2k', versionId: 'win2k', name: 'Outlook Express', genericName: 'Email Client', comment: 'Microsoft Outlook Express email and news client in vibeDOS Suite', icon: 'mail-client.png', categories: ['Wine', 'Network', 'Office'], keywords: ['outlook', 'outlook express', 'mail', 'email', 'msimn'] },
				{ id: 'vapp-windows-mail', pkg: 'windows-mail', osId: 'win7', versionId: 'win7', name: 'Windows Mail', genericName: 'Email Client', comment: 'Windows Mail client in vibeDOS Suite', icon: 'mail-client.png', categories: ['Wine', 'Network', 'Office'], keywords: ['windows mail', 'mail', 'email', 'win7'] },
				{ id: 'vapp-windows-messaging', pkg: 'windows-messaging', osId: 'win95', versionId: 'win95', name: 'Windows Messaging', genericName: 'Email & Messaging', comment: 'Windows 95 Inbox / Windows Messaging in vibeDOS Suite', icon: 'mail-client.png', categories: ['Wine', 'Network'], keywords: ['windows messaging', 'inbox', 'exchange', 'mail', 'win95'] },
				{ id: 'vapp-messenger', pkg: 'messenger', osId: 'winme', versionId: 'winme', name: 'MSN Messenger', genericName: 'Instant Messenger', comment: 'MSN Messenger instant messaging client in vibeDOS Suite', icon: 'applications-internet.png', categories: ['Wine', 'Network'], keywords: ['msn', 'messenger', 'chat', 'im', 'winme'] },
				{ id: 'vapp-microsoft-chat', pkg: 'microsoft-chat', osId: 'win98', versionId: 'win98', name: 'Microsoft Chat', genericName: 'Comic Chat Client', comment: 'Microsoft Chat IRC comic chat client in vibeDOS Suite', icon: 'applications-internet.png', categories: ['Wine', 'Network'], keywords: ['microsoft chat', 'comic chat', 'irc', 'chat', 'win98'] },
				{ id: 'vapp-netmeeting', pkg: 'netmeeting', osId: 'win2k', versionId: 'win2k', name: 'Microsoft NetMeeting', genericName: 'Video Conferencing', comment: 'Microsoft NetMeeting conferencing and whiteboard in vibeDOS Suite', icon: 'camera-web.png', categories: ['Wine', 'Network'], keywords: ['netmeeting', 'video', 'conference', 'chat', 'whiteboard'] },
				{ id: 'vapp-hypertrm', pkg: 'hypertrm', osId: 'win2k', versionId: 'win2k', name: 'HyperTerminal', genericName: 'Terminal Emulator', comment: 'HyperTerminal serial and telnet client in vibeDOS Suite', icon: 'utilities-terminal.png', categories: ['Wine', 'Network', 'Utility'], keywords: ['hyperterminal', 'hypertrm', 'telnet', 'serial', 'terminal'] },
				{ id: 'vapp-atomicftp', pkg: 'atomicftp', osId: 'win2k', versionId: 'win2k', name: 'AtomicFTP', genericName: 'FTP Server', comment: 'Atomic FTP Server in vibeDOS Suite', icon: 'network-workgroup.png', categories: ['Wine', 'Network'], keywords: ['atomicftp', 'ftp', 'server', 'network'] },
				{ id: 'vapp-atomicweb', pkg: 'atomicweb', osId: 'win2k', versionId: 'win2k', name: 'AtomicWeb', genericName: 'Web Server', comment: 'Atomic Web Server in vibeDOS Suite', icon: 'preferences-system-network.png', categories: ['Wine', 'Network'], keywords: ['atomicweb', 'http', 'web', 'server', 'network'] },
				{ id: 'vapp-websvr', pkg: 'websvr', osId: 'winme', versionId: 'winme', name: 'Personal Web Server', genericName: 'Web Server', comment: 'Microsoft Personal Web Server in vibeDOS Suite', icon: 'preferences-system-network.png', categories: ['Wine', 'Network', 'System'], keywords: ['websvr', 'pws', 'personal web server', 'http', 'server'] },
				{ id: 'vapp-online-services', pkg: 'online-services', osId: 'winme', versionId: 'winme', name: 'Online Services', genericName: 'Internet Setup', comment: 'Classic Windows Online Services pack in vibeDOS Suite', icon: 'applications-internet.png', categories: ['Wine', 'Network'], keywords: ['online services', 'aol', 'compuserve', 'internet', 'winme'] },
				// Games
				{ id: 'vapp-bowep', pkg: 'bowep', osId: 'win30', versionId: 'win30', name: 'Best of Windows Entertainment Pack', genericName: 'Classic Games Pack', comment: 'Microsoft Best of Windows Entertainment Pack (Win16) in vibeDOS Suite', icon: 'applications-games.png', categories: ['Wine', 'Game'], keywords: ['bowep', 'entertainment pack', 'wep', 'win30', 'win31', 'games'] },
				{ id: 'vapp-microsoft-games', pkg: 'microsoft-games', osId: 'win95', versionId: 'win95', name: 'Microsoft Games', genericName: 'Classic Windows Games', comment: 'Microsoft Games collection (Windows 95) in vibeDOS Suite', icon: 'applications-games.png', categories: ['Wine', 'Game'], keywords: ['microsoft games', 'win95', 'games'] },
				{ id: 'vapp-msn-gaming-zone', pkg: 'msn-gaming-zone', osId: 'winme', versionId: 'winme', name: 'MSN Gaming Zone', genericName: 'Card & Board Games', comment: 'MSN Gaming Zone classic games in vibeDOS Suite', icon: 'applications-games.png', categories: ['Wine', 'Game'], keywords: ['msn gaming zone', 'zone', 'cards', 'board', 'games'] },
				{ id: 'vapp-dos-games', pkg: 'dos-games', osId: 'msdos', versionId: 'msdos', name: 'DOS Games & Demos', genericName: 'MS-DOS Games', comment: 'MS-DOS games and demoscene collection in vibeDOS Suite', icon: 'applications-games.png', categories: ['Wine', 'Game'], keywords: ['dos', 'msdos', 'games', 'demos'] },
				// Development
				{ id: 'vapp-fasm', pkg: 'fasm', osId: 'win95', versionId: 'win95-17332', name: 'flat assembler (FASM)', genericName: 'x86 Assembler', comment: 'flat assembler (FASM 1.73.32) IDE and assembler in vibeDOS Suite', icon: 'application-x-executable.png', categories: ['Wine', 'Development'], keywords: ['fasm', 'assembler', 'asm', 'x86', 'development'] },
				{ id: 'vapp-frontpage-express', pkg: 'frontpage-express', osId: 'win95', versionId: 'win95', name: 'Microsoft FrontPage Express', genericName: 'HTML Editor', comment: 'Microsoft FrontPage Express WYSIWYG HTML editor in vibeDOS Suite', icon: 'text-html.png', categories: ['Wine', 'Development', 'Network'], keywords: ['frontpage', 'html', 'web', 'editor', 'win95'] },
				{ id: 'vapp-jasspa', pkg: 'jasspa', osId: 'win2k', versionId: 'win2k', name: 'JASSPA MicroEmacs', genericName: 'Text & Code Editor', comment: 'JASSPA MicroEmacs programmer editor in vibeDOS Suite', icon: 'accessories-text-editor.png', categories: ['Wine', 'Development', 'Utility'], keywords: ['jasspa', 'microemacs', 'emacs', 'editor', 'code'] },
				{ id: 'vapp-vfp', pkg: 'vfp', osId: 'winnt351', versionId: 'winnt351', name: 'Visual FoxPro', genericName: 'Database IDE', comment: 'Microsoft Visual FoxPro (Windows NT 3.51) in vibeDOS Suite', icon: 'application-x-executable.png', categories: ['Wine', 'Development'], keywords: ['vfp', 'foxpro', 'visual foxpro', 'database', 'ide', 'winnt351'] },
				{ id: 'vapp-oracle-java', pkg: 'oracle-java', osId: 'win7', versionId: 'win7', name: 'Oracle Java', genericName: 'Java Runtime', comment: 'Oracle Java Runtime Environment (Windows 7) in vibeDOS Suite', icon: 'application-x-executable.png', categories: ['Wine', 'Development', 'System'], keywords: ['java', 'oracle', 'jre', 'jvm', 'win7'] },
				{ id: 'vapp-python', pkg: 'python', osId: 'win2k', versionId: 'win2k', name: 'Python 2.0 (IDLE)', genericName: 'Python IDE', comment: 'Python 2.0 and IDLE GUI in vibeDOS Suite', icon: 'text-x-script.png', categories: ['Wine', 'Development'], keywords: ['python', 'idle', 'script', 'ide', 'win2k'] },
				{ id: 'vapp-borland', pkg: 'borland', osId: 'win2k', versionId: 'win2k', name: 'Borland Development Suite', genericName: 'Delphi & C++ IDE', comment: 'Borland Delphi and C++ development suite in vibeDOS Suite', icon: 'application-x-executable.png', categories: ['Wine', 'Development'], keywords: ['borland', 'delphi', 'pascal', 'c++', 'ide'] },
				{ id: 'vapp-devstudio', pkg: 'devstudio', osId: 'winme', versionId: 'winme', name: 'Microsoft DevStudio', genericName: 'Developer Studio IDE', comment: 'Microsoft Developer Studio IDE in vibeDOS Suite', icon: 'application-x-executable.png', categories: ['Wine', 'Development'], keywords: ['devstudio', 'visual studio', 'msvc', 'ide', 'microsoft'] },
				{ id: 'vapp-actor', pkg: 'actor', osId: 'win30', versionId: 'win30', name: 'Actor for Windows', genericName: 'Win16 OOP Environment', comment: 'Whitewater Group Actor object-oriented IDE (Windows 3.0) in vibeDOS Suite', icon: 'application-x-executable.png', categories: ['Wine', 'Development'], keywords: ['actor', 'win30', 'win16', 'oop', 'ide'] },
				{ id: 'vapp-vbados', pkg: 'vbados', osId: 'win95', versionId: 'win95', name: 'VBA DOS', genericName: 'Visual Basic for DOS', comment: 'Visual Basic for DOS development environment in vibeDOS Suite', icon: 'application-x-executable.png', categories: ['Wine', 'Development'], keywords: ['vbados', 'vbdos', 'visual basic', 'basic', 'dos'] },
				// Graphics & Multimedia
				{ id: 'vapp-windows-media-player', pkg: 'windows-media-player', osId: 'winxp', versionId: 'winxp', name: 'Windows Media Player', genericName: 'Media Player', comment: 'Windows Media Player in vibeDOS Suite', icon: 'applications-multimedia.png', categories: ['Wine', 'AudioVideo'], keywords: ['wmp', 'windows media player', 'media', 'audio', 'video', 'winxp'] },
				{ id: 'vapp-sndrec32', pkg: 'sndrec32', osId: 'win2k', versionId: 'win2k', name: 'Sound Recorder', genericName: 'Audio Recorder', comment: 'Windows Sound Recorder (sndrec32.exe) in vibeDOS Suite', icon: 'media-record.png', categories: ['Wine', 'AudioVideo'], keywords: ['sndrec32', 'sound recorder', 'wav', 'audio', 'record'] },
				{ id: 'vapp-netshow', pkg: 'netshow', osId: 'win95', versionId: 'win95', name: 'Microsoft NetShow', genericName: 'Streaming Media Player', comment: 'Microsoft NetShow Player (Windows 95) in vibeDOS Suite', icon: 'applications-multimedia.png', categories: ['Wine', 'AudioVideo'], keywords: ['netshow', 'streaming', 'media', 'video', 'win95'] },
				{ id: 'vapp-real', pkg: 'real', osId: 'win95', versionId: 'win95', name: 'RealPlayer', genericName: 'Media Player', comment: 'RealPlayer classic streaming media player in vibeDOS Suite', icon: 'applications-multimedia.png', categories: ['Wine', 'AudioVideo'], keywords: ['realplayer', 'real', 'audio', 'video', 'media', 'win95'] },
				{ id: 'vapp-windows-photo-viewer', pkg: 'windows-photo-viewer', osId: 'win7', versionId: 'win7', name: 'Windows Photo Viewer', genericName: 'Image Viewer', comment: 'Windows 7 Photo Viewer in vibeDOS Suite', icon: 'image-viewer.png', categories: ['Wine', 'Graphics'], keywords: ['photo viewer', 'image', 'picture', 'viewer', 'win7'] },
				// Office
				{ id: 'vapp-microsoft-office', pkg: 'microsoft-office', osId: 'winme', versionId: 'winme', name: 'Microsoft Office', genericName: 'Office Suite', comment: 'Microsoft Office productivity suite in vibeDOS Suite', icon: 'applications-office.png', categories: ['Wine', 'Office'], keywords: ['microsoft office', 'office', 'word', 'excel', 'powerpoint'] },
				// Accessories & Utilities
				{ id: 'vapp-winzip', pkg: 'winzip', osId: 'win2k', versionId: 'win2k', name: 'WinZip', genericName: 'Archive Manager', comment: 'WinZip archive utility in vibeDOS Suite', icon: 'package-x-generic.png', categories: ['Wine', 'Utility'], keywords: ['winzip', 'zip', 'archive', 'compress', 'win2k'] },
				{ id: 'vapp-windows-accessories', pkg: 'windows-accessories', osId: 'winxp', versionId: 'winxp', name: 'Windows Accessories', genericName: 'Windows Accessories Pack', comment: 'Windows XP Accessories suite in vibeDOS Suite', icon: 'applications-accessories.png', categories: ['Wine', 'Utility'], keywords: ['windows accessories', 'accessories', 'utilities', 'winxp'] },
				{ id: 'vapp-windows-sidebar', pkg: 'windows-sidebar', osId: 'win7', versionId: 'win7', name: 'Windows Sidebar', genericName: 'Desktop Gadgets', comment: 'Windows Sidebar desktop gadgets in vibeDOS Suite', icon: 'applications-accessories.png', categories: ['Wine', 'Utility'], keywords: ['sidebar', 'gadgets', 'widgets', 'win7'] },
				{ id: 'vapp-plus', pkg: 'plus', osId: 'winme', versionId: 'winme', name: 'Microsoft Plus!', genericName: 'Themes & Utilities', comment: 'Microsoft Plus! desktop themes and utilities in vibeDOS Suite', icon: 'preferences-desktop-theme.png', categories: ['Wine', 'Utility'], keywords: ['plus', 'microsoft plus', 'themes', 'winme'] },
				{ id: 'vapp-hpsw', pkg: 'hpsw', osId: 'win2k', versionId: 'win2k', name: 'HP Software', genericName: 'HP Utilities', comment: 'HP Software utilities package in vibeDOS Suite', icon: 'applications-accessories.png', categories: ['Wine', 'Utility'], keywords: ['hp', 'hpsw', 'utilities', 'win2k'] },
				{ id: 'vapp-hashtab', pkg: 'hashtab', osId: 'win7', versionId: 'win7', name: 'HashTab Shell Extension', genericName: 'File Hash Utility', comment: 'HashTab checksum shell extension in vibeDOS Suite', icon: 'applications-accessories.png', categories: ['Wine', 'Utility'], keywords: ['hashtab', 'hash', 'sha256', 'md5', 'checksum', 'win7'] },
				// System, Benchmarks & Emulators
				{ id: 'vapp-cinebench', pkg: 'cinebench', osId: 'win2k', versionId: 'win2k-2000', name: 'Cinebench 2000', genericName: '3D Benchmark', comment: 'MAXON Cinebench 2000 CPU and 3D benchmark in vibeDOS Suite', icon: 'utilities-system-monitor.png', categories: ['Wine', 'System', 'Graphics'], keywords: ['cinebench', 'benchmark', '3d', 'cpu', 'win2k'] },
				{ id: 'vapp-madonion', pkg: 'madonion', osId: 'win2k', versionId: 'win2k', name: 'MadOnion 3DMark', genericName: '3D & PC Benchmark', comment: 'MadOnion 3DMark / PCMark2002 benchmark suite in vibeDOS Suite', icon: 'utilities-system-monitor.png', categories: ['Wine', 'System', 'Graphics'], keywords: ['madonion', '3dmark', 'pcmark', 'benchmark', 'win2k'] },
				{ id: 'vapp-superpi', pkg: 'superpi', osId: 'win95', versionId: 'win95', name: 'Super PI', genericName: 'CPU Benchmark', comment: 'Super PI floating-point CPU benchmark in vibeDOS Suite', icon: 'utilities-system-monitor.png', categories: ['Wine', 'System', 'Utility'], keywords: ['superpi', 'super pi', 'pi', 'benchmark', 'cpu', 'win95'] },
				{ id: 'vapp-pce', pkg: 'pce', osId: 'win2k', versionId: 'win2k', name: 'PCE Emulator', genericName: 'PC/Xenix Emulator', comment: 'PCE PC and Xenix emulator in vibeDOS Suite', icon: 'computer.png', categories: ['Wine', 'System'], keywords: ['pce', 'xenix', 'emulator', 'pc', 'win2k'] },
				{ id: 'vapp-picoxt', pkg: 'picoxt', osId: 'win2k', versionId: 'win2k', name: 'PicoXT', genericName: 'XT Emulator', comment: 'PicoXT IBM PC/XT emulator in vibeDOS Suite', icon: 'computer.png', categories: ['Wine', 'System'], keywords: ['picoxt', 'xt', 'emulator', 'pc', 'win2k'] },
				{ id: 'vapp-inferno', pkg: 'inferno', osId: 'win2k', versionId: 'win2k', name: 'Inferno OS', genericName: 'Distributed OS', comment: 'Inferno OS hosted environment in vibeDOS Suite', icon: 'computer.png', categories: ['Wine', 'System'], keywords: ['inferno', 'plan9', 'limbo', 'os', 'win2k'] },
			] as const
		).map(
			(spec): VibeosApp => ({
				id: spec.id,
				name: spec.name,
				genericName: spec.genericName,
				comment: spec.comment,
				icon: winxpIcon(spec.icon),
				categories: [...spec.categories],
				keywords: [...spec.keywords, 'vapp', 'vibedos'],
				launch: (args) =>
					openPortableVapp(api, spec.pkg, {
						osId: spec.osId,
						versionId: spec.versionId,
						title: spec.name,
						icon: winxpIcon(spec.icon),
						args,
					}),
			}),
		),
		{
			id: 'doc-licence',
			name: 'vibeOS Licence',
			comment: 'The vibeOS licence',
			icon: docIcon,
			categories: ['Documentation'],
			launch: () => openMarkdown(api, 'vibeOS Licence', '/LICENSE.md'),
		},
		{
			id: 'doc-readme',
			name: 'vibeOS Readme',
			comment: 'The vibeOS readme',
			icon: docIcon,
			categories: ['Documentation'],
			launch: () => openMarkdown(api, 'vibeOS Readme', '/README.md'),
		},
	];
	// the full build's menu is the native panel's. HTML launchers stay
	// registered (the failure shell shows them again) but are not menu items,
	// except the ones no native program replaces: vibeBrowser, Microsoft Edge (Legacy),
	// Vesktop, Visual Studio Code, Emulator, and built-in Games.
	const menuApps = new Set([
		'welcome',
		'browser',
		'msedge',
		'vesktop',
		'vscode',
		'claude',
		'antigravity',
		'opencode',
		'cursor',
		'emulator',
		'gnome-disks',
		'ristretto',
		'remmina',
		'game-2048',
		'game-tetris',
		'game-breakout',
		'game-doom-win32',
		'game-minecraft-1122',
		'game-minecraft-launcher',
		'game-roblox',
		'game-lain-psx',
		'roblox-studio',
		'roblox-player',
		'vm-floppybird',
		'vm-tetros',
		'vm-invaders',
		'vm-pillman',
		'vm-bootrogue',
		'vm-dino',
		'vm-bootchess',
		'vm-doof',
		'win2k-winmine',
		'win2k-sol',
		'win2k-freecell',
		'win2k-notepad',
		'win2k-calc',
		'winxp-explorer',
		'winxp-supermium',
		'win2k-taskmgr',
		'win2k-regedit',
		'winxp-mspaint',
		'winxp-wordpad',
		'winxp-charmap',
		'winxp-sndvol32',
		'winxp-cmd',
		'winxp-winver',
		'winxp-mplay32',
		'winxp-osk',
		'winxp-clipbrd',
		'winxp-dxdiag',
		'winxp-spider',
		'winxp-mshearts',
		'winxp-pinball',
		'win11-desktop',
		'win10-desktop',
		'win81-desktop',
		'win7-desktop',
		'winxp-desktop',
		'win2k-desktop',
		'winme-desktop',
		'win98-desktop',
		'winnt4-desktop',
		'win95-desktop',
		'win32-progman',
		'winnt351-desktop',
		'winnt31-desktop',
		'win31-desktop',
		'win30-desktop',
		'win20-desktop',
		'win101-desktop',
		'reactos-desktop',
		'win11-notepad',
		'win11-cmd',
		'win11-powershell',
		'win10-notepad',
		'win10-cmd',
		'win7-notepad',
		'win7-cmd',
		'win7-calc',
		'win7-snippingtool',
		'portable-windows-catalog',
		'vapp-skifree',
		'vapp-blender-204',
		'vapp-blender-160',
		'vapp-dos-command',
		'vapp-gimp',
		'vapp-audacity',
		'vapp-cavestory',
		'vapp-vlc',
		'vapp-winamp',
		'vapp-notepadpp',
		'vapp-dev-cpp',
		'vapp-inkscape',
		'vapp-povray',
		'vapp-hover',
		'vapp-winrar',
		'vapp-everything',
		'vapp-foxit',
		'vapp-idafree',
		'vapp-milkytracker',
		'vapp-nethack',
		'vapp-freeciv',
		'vapp-xaos',
		'vapp-retrozilla',
		'vapp-kmforwin2k',
		'vapp-lynx',
		'vapp-outlook-express',
		'vapp-windows-mail',
		'vapp-windows-messaging',
		'vapp-messenger',
		'vapp-microsoft-chat',
		'vapp-netmeeting',
		'vapp-hypertrm',
		'vapp-atomicftp',
		'vapp-atomicweb',
		'vapp-websvr',
		'vapp-online-services',
		'vapp-bowep',
		'vapp-microsoft-games',
		'vapp-msn-gaming-zone',
		'vapp-dos-games',
		'vapp-fasm',
		'vapp-frontpage-express',
		'vapp-jasspa',
		'vapp-vfp',
		'vapp-oracle-java',
		'vapp-python',
		'vapp-borland',
		'vapp-devstudio',
		'vapp-actor',
		'vapp-vbados',
		'vapp-windows-media-player',
		'vapp-sndrec32',
		'vapp-netshow',
		'vapp-real',
		'vapp-windows-photo-viewer',
		'vapp-microsoft-office',
		'vapp-winzip',
		'vapp-windows-accessories',
		'vapp-windows-sidebar',
		'vapp-plus',
		'vapp-hpsw',
		'vapp-hashtab',
		'vapp-cinebench',
		'vapp-madonion',
		'vapp-superpi',
		'vapp-pce',
		'vapp-picoxt',
		'vapp-inferno',
	]);
	if (nativeEnabled) for (const app of apps) if (!menuApps.has(app.id)) app.noDisplay = true;
	return apps;
}

// registers vibeOS's applications, installed sites and WASM apps with the
// applications folder, and keeps them current
export function registerApplications(api: DesktopAPI): void {
	const refresh = (): void => {
		setVibeosApplications(vibeosApplications(api));
		refreshUserApplications();
	};
	provideIcon(EDGE_ICON_DATA_URL, EDGE_ICON_DATA_URL);
	addApplicationResolver((appId) => {
		if (appId.startsWith('site-')) {
			const site = installedSites().find((item) => siteAppId(item) === appId);
			if (!site) return null;
			return { id: appId, name: site.title, icon: site.icon, categories: [], launch: () => launchInstalledApp(api, site) };
		}
		if (appId.startsWith('wasm-')) {
			const app = installedWasmApps().find((item) => wasmAppId(item.id) === appId);
			if (!app) return null;
			return { id: appId, name: app.title, icon: app.icon, categories: [], launch: () => openWasmApp(api, app.manifestUrl) };
		}
		const target = resolveHostLaunchTarget(appId);
		if (!target) return null;
		if (target.kind === 'alias') {
			if (target.appId === appId) return null;
			const resolvedApp = vibeosApplications(api).find((entry) => entry.id === target.appId);
			if (!resolvedApp) return null;
			return resolvedApp;
		}
		return {
			id: appId,
			name: target.title,
			icon: winxpIcon(target.icon),
			categories: ['Wine'],
			launch: (args) =>
				openPortableVapp(api, target.pkgId, {
					osId: target.osId,
					versionId: target.versionId,
					title: target.title,
					icon: winxpIcon(target.icon),
					args,
				}),
		};
	});
	setUserApplicationSeed(() => [...installedSites().map(siteDesktopFile), ...installedWasmApps().map(wasmDesktopFile)]);
	setVibeosApplications(vibeosApplications(api));
	window.addEventListener('vibeos:apps-changed', refresh);
	if (nativeEnabled) void installNativeApplications(api);
	// Defer indexing the 103-app portable catalog into the vibeOS rootfs until after
	// first desktop paint and browser idle so startup never contends with the fetch or FS write.
	const seedPortableIndex = (): void => {
		void getKernel()
			.then((k) => seedPortableAppIndexToRootfs(k.fs))
			.catch(() => {});
	};
	const scheduleIdleSeed = (): void => {
		const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
			.requestIdleCallback;
		if (typeof ric === 'function') ric(seedPortableIndex, { timeout: 4000 });
		else window.setTimeout(seedPortableIndex, 1500);
	};
	if (typeof requestAnimationFrame === 'function') {
		requestAnimationFrame(scheduleIdleSeed);
	} else {
		scheduleIdleSeed();
	}
}
