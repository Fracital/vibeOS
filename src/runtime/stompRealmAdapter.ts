// Strictly zero-overhead, lazy-loaded adapter for StompRealm, StompVM,
// Electron preload sandboxes, and no-iframe <stomp-viewport> containers in vibeOS.
//
// Zero eager runtime imports: stompRealmCore and stompViewport are loaded dynamically
// only when an app explicitly requests a realm, VM context, preload sandbox, or viewport.
// Zero background workers, zero timers, zero global prototype mutations, and zero DOM
// side effects on import.

import type {
	ElectronIpcLike,
	ElectronPreloadSandbox,
	ElectronPreloadSandboxOptions,
	MembraneContextBridge,
	RealmPrimordials,
	StompBoundaryValue,
	StompCoreStats,
	StompObserverHandle,
	StompPrimitive,
	StompRealm,
	StompRealmCspOptions,
	StompRealmNetworkOptions,
	StompRealmOptions,
	StompScript,
	StompVMContextOptions,
	StompVMInterface,
	StompVMScriptOptions,
} from './stompRealmCore';
import type {
	StompViewportDocumentLike,
	StompViewportElementLike,
	StompViewportHandle,
	StompViewportOptions,
	StompViewportShadowRootLike,
	StompViewportSheetLike,
	StompViewportStats,
	StompWindowLifecycleTarget,
} from './stompViewport';

export type {
	ElectronIpcLike,
	ElectronPreloadSandbox,
	ElectronPreloadSandboxOptions,
	MembraneContextBridge,
	RealmPrimordials,
	StompBoundaryValue,
	StompCoreStats,
	StompObserverHandle,
	StompPrimitive,
	StompRealm,
	StompRealmCspOptions,
	StompRealmNetworkOptions,
	StompRealmOptions,
	StompScript,
	StompVMContextOptions,
	StompVMInterface,
	StompVMScriptOptions,
	StompViewportDocumentLike,
	StompViewportElementLike,
	StompViewportHandle,
	StompViewportOptions,
	StompViewportShadowRootLike,
	StompViewportSheetLike,
	StompViewportStats,
	StompWindowLifecycleTarget,
};

export interface StompRuntimeStats {
	coreLoaded: boolean;
	viewportLoaded: boolean;
	activeRealms: number;
	activeContexts: number;
	activeViewports: number;
	frozenViewports: number;
	activeWorkers: number;
	activeTimers: number;
	activeSockets: number;
	activeShadowRoots: number;
	scriptCacheSize: number;
}

type StompCoreModule = typeof import('./stompRealmCore').default;
type StompViewportModule = typeof import('./stompViewport').default;

let coreModule: StompCoreModule | null = null;
let coreModulePromise: Promise<StompCoreModule> | null = null;
let viewportModule: StompViewportModule | null = null;
let viewportModulePromise: Promise<StompViewportModule> | null = null;

export function isStompRealmCoreLoaded(): boolean {
	return coreModule !== null;
}

export function isStompViewportLoaded(): boolean {
	return viewportModule !== null;
}

export function getLoadedStompRealmCore(): StompCoreModule | null {
	return coreModule;
}

export function getStompRuntimeStats(): StompRuntimeStats {
	const core = coreModule ? coreModule.getCoreStats() : null;
	const vp = viewportModule ? viewportModule.getViewportStats() : null;
	return {
		coreLoaded: coreModule !== null,
		viewportLoaded: viewportModule !== null,
		activeRealms: core ? core.activeRealms : 0,
		activeContexts: core ? core.activeContexts : 0,
		activeViewports: vp ? vp.activeViewports : 0,
		frozenViewports: vp ? vp.frozenViewports : 0,
		activeWorkers: (core ? core.activeWorkers : 0) + (vp ? vp.activeWorkers : 0),
		activeTimers: core ? core.activeTimers : 0,
		activeSockets: core ? core.activeSockets : 0,
		activeShadowRoots: vp ? vp.activeShadowRoots : 0,
		scriptCacheSize: core ? core.scriptCacheSize : 0,
	};
}

export async function loadStompRealmCore(): Promise<StompCoreModule> {
	if (coreModule) return coreModule;
	if (!coreModulePromise) {
		coreModulePromise = import('./stompRealmCore').then((mod) => {
			coreModule = mod.default;
			return mod.default;
		});
	}
	return await coreModulePromise;
}

export async function loadStompViewport(): Promise<StompViewportModule> {
	if (viewportModule) return viewportModule;
	if (!viewportModulePromise) {
		viewportModulePromise = import('./stompViewport').then((mod) => {
			viewportModule = mod.default;
			return mod.default;
		});
	}
	return await viewportModulePromise;
}

export async function createStompRealm(options?: StompRealmOptions): Promise<StompRealm> {
	const core = await loadStompRealmCore();
	return new core.StompRealm(options);
}

export async function createStompVM(defaultOptions?: StompRealmOptions): Promise<StompVMInterface> {
	const core = await loadStompRealmCore();
	return core.createStompVMInstance(defaultOptions);
}

export async function createElectronPreloadSandbox(
	options?: ElectronPreloadSandboxOptions,
): Promise<ElectronPreloadSandbox> {
	const core = await loadStompRealmCore();
	return core.createElectronPreloadSandboxInstance(options);
}

export async function mountStompViewport(
	container: StompViewportElementLike,
	options?: StompViewportOptions,
): Promise<StompViewportHandle> {
	const [core, vp] = await Promise.all([loadStompRealmCore(), loadStompViewport()]);
	// Keep core referenced so stats stay unified across realms created by viewports.
	void core;
	return vp.mountStompViewport(container, options);
}

export default {
	isStompRealmCoreLoaded,
	isStompViewportLoaded,
	getLoadedStompRealmCore,
	getStompRuntimeStats,
	loadStompRealmCore,
	loadStompViewport,
	createStompRealm,
	createStompVM,
	createElectronPreloadSandbox,
	mountStompViewport,
};
