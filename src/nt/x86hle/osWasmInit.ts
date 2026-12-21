// Non-fatal boot-time coordinator for default-on WASM OS modules:
// - vibe-ddraw.wasm (DirectDraw blit/fill/codec)
// - vibe-gdi.wasm (GDI region algebra)
// - vibe-gfx.wasm (Win32 software rasterizer + D2D primitives)
// - vibe-crt-num.wasm (CRT strtoint/strtod)
// Every failure logs one warning naming the artifact and falls back to TypeScript.

import { initDirectDrawWasmFromUrl, isDirectDrawWasmEnabled } from './directDrawWasm';
import { initGdiWasmFromUrl, isGdiWasmEnabled } from './gdiWasm';
import { initWinGraphicsWasmFromUrl, isWinGraphicsWasmEnabled } from './winGraphicsWasm';
import { crtNumWasmEnabled, initCrtNumWasmFromUrl } from '../crt/crtNumWasm';
import { loadWasmManifest, resolveVersionedWasmUrl } from './wasmManifest';

export const OS_WASM_PATHS = {
	ddraw: '/vibedos-wasm/vibe-ddraw.wasm',
	gdi: '/vibedos-wasm/vibe-gdi.wasm',
	gfx: '/vibedos-wasm/vibe-gfx.wasm',
	crtNum: '/vibedos-wasm/vibe-crt-num.wasm',
	explorer: '/vibedos-wasm/vibe-explorer.wasm',
} as const;

export interface OsWasmInitOptions {
	resolveUrl?: (path: string) => string;
	urls?: Partial<Record<'ddraw' | 'gdi' | 'gfx' | 'crtNum', string>>;
	force?: boolean;
}

export interface OsWasmInitResult {
	ddraw: boolean;
	gdi: boolean;
	gfx: boolean;
	crtNum: boolean;
}

let bootPromise: Promise<OsWasmInitResult> | null = null;

export function resetOsWasmInitForTest(): void {
	bootPromise = null;
}

export async function initOsWasmModules(options: OsWasmInitOptions = {}): Promise<OsWasmInitResult> {
	const anyEnabled =
		isDirectDrawWasmEnabled() ||
		isGdiWasmEnabled() ||
		isWinGraphicsWasmEnabled() ||
		crtNumWasmEnabled();
	if (!anyEnabled) {
		return { ddraw: false, gdi: false, gfx: false, crtNum: false };
	}

	const resolve = options.resolveUrl ?? ((p: string) => p);
	const needsManifest =
		!options.urls?.ddraw ||
		!options.urls?.gdi ||
		!options.urls?.gfx ||
		!options.urls?.crtNum;
	const manifest = needsManifest ? await loadWasmManifest(resolve) : {};
	const resolveHashed = (path: string): string => resolveVersionedWasmUrl(resolve(path), manifest);
	const ddrawUrl = options.urls?.ddraw ?? resolveHashed(OS_WASM_PATHS.ddraw);
	const gdiUrl = options.urls?.gdi ?? resolveHashed(OS_WASM_PATHS.gdi);
	const gfxUrl = options.urls?.gfx ?? resolveHashed(OS_WASM_PATHS.gfx);
	const crtNumUrl = options.urls?.crtNum ?? resolveHashed(OS_WASM_PATHS.crtNum);

	const [ddraw, gdi, gfx, crtNum] = await Promise.allSettled([
		initDirectDrawWasmFromUrl(ddrawUrl),
		initGdiWasmFromUrl(gdiUrl),
		initWinGraphicsWasmFromUrl(gfxUrl),
		initCrtNumWasmFromUrl(crtNumUrl),
	]);

	return {
		ddraw: ddraw.status === 'fulfilled' && ddraw.value !== null,
		gdi: gdi.status === 'fulfilled' && gdi.value !== null,
		gfx: gfx.status === 'fulfilled' && gfx.value !== null,
		crtNum: crtNum.status === 'fulfilled' && crtNum.value === true,
	};
}

export function ensureOsWasmModulesInitialized(options: OsWasmInitOptions = {}): Promise<OsWasmInitResult> {
	if (!options.force && bootPromise) return bootPromise;
	const p = initOsWasmModules(options);
	if (!options.force) {
		bootPromise = p;
	}
	return p;
}
