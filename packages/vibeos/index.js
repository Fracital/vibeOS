export const VIBEOS_VERSION = '0.1.0';
export const VIBEOS_SITE_URL = 'https://vibeos.fracit.al';
export const VIBEOS_STATES_MANIFEST_URL = 'https://vibeos.fracit.al/vibedos-states/manifest.json';
export const VIBEOS_WASM_MANIFEST_URL = 'https://vibeos.fracit.al/vibedos-wasm/manifest.json';

export const VIBEOS_HARNESS_SURFACES = Object.freeze({
	vibebox: Object.freeze({
		cli: 'vibebox',
		mcp: 'vibebox mcp',
		daemon: 'vibebox daemon',
		binaryDefault: '/home/dev/.local/bin/vibebox',
	}),
	wasmHleEngine: Object.freeze({
		sourcePath: 'src/nt/x86hle/wasmHleEngine.ts',
		exportName: 'WasmHleEngine',
	}),
	unkernelBridge: Object.freeze({
		sourcePath: 'src/nt/unkernelBridge.ts',
		exportName: 'UnkernelBridge',
		wasmUrl: '/unkernel/unkernel.wasm',
		sdkUrl: '/unkernel/web.mjs',
	}),
	ntKernel: Object.freeze({
		sourcePath: 'src/nt/ntoskrnl.ts',
		exportName: 'NtKernel',
	}),
	userlandToolchain: Object.freeze({
		sourcePath: 'src/userland/toolchain',
		status: 'path-descriptor',
	}),
	userlandPkgmgr: Object.freeze({
		sourcePath: 'src/userland/pkgmgr',
		status: 'path-descriptor',
	}),
});

export function getHarnessSurfaceDescriptor() {
	return VIBEOS_HARNESS_SURFACES;
}

export async function loadUnkernelBridge(moduleUrl) {
	const target = moduleUrl ?? new URL('../../src/nt/unkernelBridge.ts', import.meta.url).href;
	return import(target);
}

export async function loadWasmHleEngine(moduleUrl) {
	const target = moduleUrl ?? new URL('../../src/nt/x86hle/wasmHleEngine.ts', import.meta.url).href;
	return import(target);
}

export async function loadNtKernel(moduleUrl) {
	const target = moduleUrl ?? new URL('../../src/nt/ntoskrnl.ts', import.meta.url).href;
	return import(target);
}
