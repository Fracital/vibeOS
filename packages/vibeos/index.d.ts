export declare const VIBEOS_VERSION: string;
export declare const VIBEOS_SITE_URL: string;
export declare const VIBEOS_STATES_MANIFEST_URL: string;
export declare const VIBEOS_WASM_MANIFEST_URL: string;

export interface VibeboxSurfaceDescriptor {
	readonly cli: string;
	readonly mcp: string;
	readonly daemon: string;
	readonly binaryDefault: string;
}

export interface VibeosModuleDescriptor {
	readonly sourcePath: string;
	readonly exportName: string;
}

export interface VibeosUnkernelDescriptor extends VibeosModuleDescriptor {
	readonly wasmUrl: string;
	readonly sdkUrl: string;
}

export interface VibeosPathDescriptor {
	readonly sourcePath: string;
	readonly status: 'path-descriptor';
}

export interface VibeosHarnessSurfaces {
	readonly vibebox: VibeboxSurfaceDescriptor;
	readonly wasmHleEngine: VibeosModuleDescriptor;
	readonly unkernelBridge: VibeosUnkernelDescriptor;
	readonly ntKernel: VibeosModuleDescriptor;
	readonly userlandToolchain: VibeosPathDescriptor;
	readonly userlandPkgmgr: VibeosPathDescriptor;
}

export declare const VIBEOS_HARNESS_SURFACES: VibeosHarnessSurfaces;
export declare function getHarnessSurfaceDescriptor(): VibeosHarnessSurfaces;
export declare function loadUnkernelBridge(moduleUrl?: string): Promise<Record<string, unknown>>;
export declare function loadWasmHleEngine(moduleUrl?: string): Promise<Record<string, unknown>>;
export declare function loadNtKernel(moduleUrl?: string): Promise<Record<string, unknown>>;
