// Public barrel for the vibeOS Electron ASAR archive reader and runtime.
export {
	parseAsar,
	type AsarArchive,
	type AsarFileIntegrity,
	type AsarHeaderNode,
	type AsarStat,
} from './asar';
export {
	bootAsarBytes,
	launchAsarApp,
	type AsarPackageManifest,
	type BootedAsarSession,
	type LaunchAsarAppOptions,
} from './loader';
export {
	createNodeShims,
	BufferShim,
	EventEmitterShim,
	type FsShim,
	type NodeProcessShim,
	type NodeShimRegistry,
	type NodeShimsOptions,
} from './nodeShims';
export {
	createElectronRuntime,
	type ElectronApp,
	type ElectronAppPathName,
	type ElectronAppRuntime,
	type ElectronClipboard,
	type ElectronCommandLine,
	type ElectronDisplay,
	type ElectronNativeImage,
	type ElectronNativeTheme,
	type ElectronRuntimeMeta,
	type ElectronShell,
} from './runtime';
export {
	BrowserWindow,
	type BrowserWindowBounds,
	type BrowserWindowEvent,
	type BrowserWindowOptions,
	type BrowserWindowRenderFn,
	type ElectronSessionLike,
	type WebContents,
	type WebPreferences,
} from './browserWindow';
export {
	launchVSCode,
	type LaunchVSCodeOptions,
} from './vscodeLauncher';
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
