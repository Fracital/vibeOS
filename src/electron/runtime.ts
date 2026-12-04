// Electron-compatible application runtime, app seeder, and launcher for vibeOS.
import { assetUrl, type DesktopAPI } from '../dom/types';
import { BrowserWindow, type BrowserWindowOptions } from './browserWindow';
import { contextBridge, createIpcBus, type ContextBridge, type IpcMain, type IpcRenderer } from './ipc';
import { launchVSCode } from './vscodeApp';

export type ElectronAppId = 'vesktop' | 'spotify' | 'vscode';

export type ElectronAppPathName =
	| 'home'
	| 'appData'
	| 'userData'
	| 'temp'
	| 'desktop'
	| 'documents'
	| 'downloads';

export interface ElectronApp {
	getName(): string;
	getVersion(): string;
	getPath(name: ElectronAppPathName): string;
	whenReady(): Promise<void>;
	isReady(): boolean;
	quit(): void;
	on(event: 'ready' | 'window-all-closed' | 'before-quit', cb: () => void): void;
}

export interface ElectronShell {
	openExternal(url: string): Promise<void>;
}

export interface ElectronClipboard {
	readText(): Promise<string>;
	writeText(text: string): Promise<void>;
}

export interface ElectronNativeTheme {
	readonly shouldUseDarkColors: boolean;
	themeSource: 'system' | 'light' | 'dark';
}

export interface ElectronAppRuntime {
	app: ElectronApp;
	BrowserWindow: new (options?: BrowserWindowOptions) => BrowserWindow;
	ipcMain: IpcMain;
	ipcRenderer: IpcRenderer;
	contextBridge: ContextBridge;
	shell: ElectronShell;
	clipboard: ElectronClipboard;
	nativeTheme: ElectronNativeTheme;
}

export interface ElectronRuntimeMeta {
	name?: string;
	version?: string;
}

let clipboardFallback = '';

export function createElectronRuntime(api: DesktopAPI, meta: ElectronRuntimeMeta = {}): ElectronAppRuntime {
	const appName = meta.name ?? 'vibeOS Electron App';
	const appVersion = meta.version ?? '1.0.0';
	const ipcBus = createIpcBus();
	const ownedWindows = new Set<BrowserWindow>();
	const appListeners = new Map<string, Set<() => void>>();

	const emitApp = (event: 'ready' | 'window-all-closed' | 'before-quit'): void => {
		const set = appListeners.get(event);
		if (!set) return;
		for (const cb of [...set]) cb();
	};

	class RuntimeBrowserWindow extends BrowserWindow {
		public constructor(options: BrowserWindowOptions = {}) {
			super({
				...options,
				api: options.api ?? api,
				ipcBus: options.ipcBus ?? ipcBus,
			});
			ownedWindows.add(this);
			this.on('closed', () => {
				ownedWindows.delete(this);
				if (ownedWindows.size === 0) {
					emitApp('window-all-closed');
				}
			});
		}
	}

	const appSlug = appName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'electron-app';

	const app: ElectronApp = {
		getName: () => appName,
		getVersion: () => appVersion,
		getPath: (name: ElectronAppPathName): string => {
			switch (name) {
				case 'home':
					return '/home/user';
				case 'appData':
					return '/home/user/.config';
				case 'userData':
					return `/home/user/.config/${appSlug}`;
				case 'temp':
					return '/tmp';
				case 'desktop':
					return '/home/user/Desktop';
				case 'documents':
					return '/home/user/Documents';
				case 'downloads':
					return '/home/user/Downloads';
			}
		},
		whenReady: () => Promise.resolve(),
		isReady: () => true,
		quit: (): void => {
			emitApp('before-quit');
			for (const win of [...ownedWindows]) {
				win.close();
			}
			ownedWindows.clear();
		},
		on: (event, cb): void => {
			let set = appListeners.get(event);
			if (!set) {
				set = new Set();
				appListeners.set(event, set);
			}
			set.add(cb);
			if (event === 'ready') {
				queueMicrotask(cb);
			}
		},
	};

	const shell: ElectronShell = {
		async openExternal(url: string): Promise<void> {
			api.openBrowser(url);
		},
	};

	const clipboard: ElectronClipboard = {
		async readText(): Promise<string> {
			try {
				if (navigator.clipboard?.readText) {
					return await navigator.clipboard.readText();
				}
			} catch {
				// Fall back to in-memory clipboard if browser denies permission.
			}
			return clipboardFallback;
		},
		async writeText(text: string): Promise<void> {
			clipboardFallback = text;
			try {
				if (navigator.clipboard?.writeText) {
					await navigator.clipboard.writeText(text);
				}
			} catch {
				// Keep fallback copy even if clipboard permission is blocked.
			}
		},
	};

	let themeSource: 'system' | 'light' | 'dark' = 'dark';
	const nativeTheme: ElectronNativeTheme = {
		get shouldUseDarkColors(): boolean {
			if (themeSource === 'dark') return true;
			if (themeSource === 'light') return false;
			try {
				return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
			} catch {
				return true;
			}
		},
		get themeSource(): 'system' | 'light' | 'dark' {
			return themeSource;
		},
		set themeSource(value: 'system' | 'light' | 'dark') {
			themeSource = value;
		},
	};

	return {
		app,
		BrowserWindow: RuntimeBrowserWindow,
		ipcMain: ipcBus.ipcMain,
		ipcRenderer: ipcBus.ipcRenderer,
		contextBridge,
		shell,
		clipboard,
		nativeTheme,
	};
}

const ELECTRON_APP_SEEDS: ReadonlyArray<{ path: string; content: string }> = [
	{
		path: '/opt/vesktop/package.json',
		content:
			JSON.stringify(
				{
					name: 'vesktop',
					productName: 'Vesktop',
					version: '1.5.5',
					description: 'Vencord Desktop client running on the vibeOS Electron runtime',
					main: 'main.js',
					vibeos: {
						runtime: 'electron',
						appId: 'vesktop',
						icon: '/stomp-bookmarks/icons/vesktop.svg',
						url: 'https://discord.com/app',
					},
				},
				null,
				2
			) + '\n',
	},
	{
		path: '/opt/vesktop/main.js',
		content: [
			"const { app, BrowserWindow } = require('electron');",
			'',
			'function createWindow() {',
			'  const win = new BrowserWindow({',
			"    title: 'Vesktop',",
			'    width: 1080,',
			'    height: 720,',
			"    backgroundColor: '#313338',",
			'    webPreferences: { contextIsolation: true, sandbox: true },',
			'  });',
			"  win.loadURL('https://discord.com/app');",
			'}',
			'',
			'app.whenReady().then(createWindow);',
			'',
		].join('\n'),
	},
	{
		path: '/opt/spotify/package.json',
		content:
			JSON.stringify(
				{
					name: 'spotify',
					productName: 'Spotify',
					version: '1.2.50',
					description: 'Spotify desktop web client running on the vibeOS Electron runtime',
					main: 'main.js',
					vibeos: {
						runtime: 'electron',
						appId: 'spotify',
						icon: '/stomp-bookmarks/icons/spotify.svg',
						url: 'https://open.spotify.com/',
					},
				},
				null,
				2
			) + '\n',
	},
	{
		path: '/opt/spotify/main.js',
		content: [
			"const { app, BrowserWindow } = require('electron');",
			'',
			'function createWindow() {',
			'  const win = new BrowserWindow({',
			"    title: 'Spotify',",
			'    width: 1080,',
			'    height: 720,',
			"    backgroundColor: '#121212',",
			'    webPreferences: { contextIsolation: true, sandbox: true },',
			'  });',
			"  win.loadURL('https://open.spotify.com/');",
			'}',
			'',
			'app.whenReady().then(createWindow);',
			'',
		].join('\n'),
	},
	{
		path: '/opt/vscode/package.json',
		content:
			JSON.stringify(
				{
					name: 'vscode',
					productName: 'Visual Studio Code',
					version: '1.96.0',
					description: 'Guest-filesystem-backed VS Code workbench on the vibeOS Electron runtime',
					main: 'main.js',
					vibeos: {
						runtime: 'electron',
						appId: 'vscode',
						icon: '/stomp-bookmarks/icons/vscode.svg',
						workspace: '/home/user',
					},
				},
				null,
				2
			) + '\n',
	},
	{
		path: '/opt/vscode/main.js',
		content: [
			"const { app, BrowserWindow } = require('electron');",
			'',
			'function createWorkbench() {',
			'  const win = new BrowserWindow({',
			"    title: 'Visual Studio Code',",
			'    width: 1080,',
			'    height: 700,',
			"    backgroundColor: '#1e1e1e',",
			'    webPreferences: { contextIsolation: true, sandbox: false },',
			'  });',
			'  win.show();',
			'}',
			'',
			'app.whenReady().then(createWorkbench);',
			'',
		].join('\n'),
	},
];

export async function seedElectronApps(
	writeFile: (path: string, content: string) => Promise<void>
): Promise<void> {
	for (const entry of ELECTRON_APP_SEEDS) {
		await writeFile(entry.path, entry.content);
	}
}

export function launchElectronApp(api: DesktopAPI, appId: ElectronAppId): BrowserWindow {
	BrowserWindow.setDesktopAPI(api);

	switch (appId) {
		case 'vesktop': {
			const runtime = createElectronRuntime(api, { name: 'Vesktop', version: '1.5.5' });
			const win = new runtime.BrowserWindow({
				title: 'Vesktop',
				appId: 'vesktop',
				icon: assetUrl('/stomp-bookmarks/icons/vesktop.svg'),
				width: 1080,
				height: 720,
				backgroundColor: '#313338',
			});
			void win.loadURL('https://discord.com/app');
			return win;
		}
		case 'spotify': {
			const runtime = createElectronRuntime(api, { name: 'Spotify', version: '1.2.50' });
			const win = new runtime.BrowserWindow({
				title: 'Spotify',
				appId: 'spotify',
				icon: assetUrl('/stomp-bookmarks/icons/spotify.svg'),
				width: 1080,
				height: 720,
				backgroundColor: '#121212',
			});
			void win.loadURL('https://open.spotify.com/');
			return win;
		}
		case 'vscode':
			return launchVSCode(api);
	}
}
