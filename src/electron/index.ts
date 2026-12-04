// Public barrel for the vibeOS Electron-compatible application runtime.
export {
	createElectronRuntime,
	launchElectronApp,
	seedElectronApps,
	type ElectronApp,
	type ElectronAppId,
	type ElectronAppPathName,
	type ElectronAppRuntime,
	type ElectronClipboard,
	type ElectronNativeTheme,
	type ElectronRuntimeMeta,
	type ElectronShell,
} from './runtime';
export {
	BrowserWindow,
	type BrowserWindowEvent,
	type BrowserWindowOptions,
	type BrowserWindowRenderFn,
	type WebContents,
	type WebPreferences,
} from './browserWindow';
export {
	contextBridge,
	createIpcBus,
	ipcMain,
	ipcRenderer,
	type ContextBridge,
	type IpcBus,
	type IpcMain,
	type IpcMainEvent,
	type IpcMainHandler,
	type IpcMainInvokeEvent,
	type IpcMainListener,
	type IpcRenderer,
	type IpcRendererEvent,
	type IpcRendererListener,
} from './ipc';
export { launchVSCode } from './vscodeApp';
