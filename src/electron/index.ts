// Public barrel for the vibeOS Electron ASAR archive reader and runtime.
export {
	parseAsar,
	type AsarArchive,
	type AsarFileIntegrity,
	type AsarHeaderNode,
	type AsarStat,
} from './asar';
export {
	bootAsarArchive,
	bootAsarBytes,
	launchAsarApp,
	transformEsmToCjs,
	type AsarPackageManifest,
	type BootedAsarSession,
	type LaunchAsarAppOptions,
} from './loader';
export {
	createNativeModuleShims,
	getPtyBackend,
	registerPtyBackend,
	type IPty,
	type IPtyDisposable,
	type IPtyExitEvent,
	type IPtySpawnOptions,
	type NativeModuleShimsOptions,
	type PtyBackendSpawner,
} from './nativeModuleShims';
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
	type ElectronCookie,
	type ElectronDisplay,
	type ElectronDock,
	type ElectronMenuInstance,
	type ElectronNativeImage,
	type ElectronNativeTheme,
	type ElectronNetClientRequest,
	type ElectronRuntimeMeta,
	type ElectronSession,
	type ElectronShell,
} from './runtime';
export {
	ensureWispTransport,
	resetWispTransport,
	wispFetch,
	LIBCURL_WASM_PATH,
	WISP_ENDPOINT,
	type LibcurlGlobal,
} from './wispNet';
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
