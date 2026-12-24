// Non-fatal boot-time coordinator for default-on WASM OS modules:
// - vibe-ddraw.wasm (DirectDraw blit/fill/codec)
// - vibe-gdi.wasm (GDI region algebra)
// - vibe-gfx.wasm (Win32 software rasterizer + D2D primitives)
// - vibe-crt-num.wasm (CRT strtoint/strtod)
// - vibe-regf.wasm (NT registry hive parser)
// - vibe-pe.wasm (PE32/PE32+ image parser)
// - vibe-creg.wasm (Win9x CREG registry hive parser)
// - vibe-registry.wasm (registry codecs/format/path normalization)
// - vibe-vkmap.wasm (Win32 US-QWERTY virtual key mapping)
// - vibe-pngenc.wasm (PNG/zlib/CRC32/Adler32/base64 encoding)
// - vibe-winmine.wasm (Minesweeper core engine)
// - vibe-freecell.wasm (FreeCell core engine)
// - vibe-sol.wasm (Solitaire core engine)
// - vibe-calc.wasm (Calculator core engine)
// - vibe-dwm.wasm (DWM/UxTheme compositor kernels)
// - vibe-font.wasm (TrueType/bitmap glyph rasterizer)
// - vibe-ne.wasm (Win16 NE binary parser & relocation patcher)
// - vibe-ico.wasm (ICO/CUR/DIB+AND-mask icon frame decoder)
// - vibe-cfb.wasm (OLE2/CFB compound binary parser)
// - vibe-iexplore.wasm (Patched Internet Explorer core & chrome renderer)
// - vibe-win31.wasm (Windows 3.1 Progman/INI/MDI/chrome WASM shell)
// - vibe-win95-shell.wasm (Windows 95/98 ShellLink/Start/Taskbar/bevel WASM shell)
// - vibe-crypto.wasm (SHA-256/SHA-1/MD5/HMAC/ASN.1 DER)
// - vibe-audio-dsp.wasm (IMA-ADPCM decoder & stereo PCM16->F32 mixer)
// - vibe-metafile.wasm (WMF/EMF binary header & record validator)
// - vibe-desktop.wasm (window hit-test, Z-order, dirty rects, icon grid)
// - vibe-shell.wasm (PIDL/SHITEMID parser & natural sort)
// - vibe-stdio.wasm (printf format parser & FILE I/O ring)
// - vibe-moviemk.wasm (Movie Maker timeline/clip/transition state machine)
// - vibe-wmplayer.wasm (Windows Media Player playlist/EQ/visualizer)
// - vibe-html-tok.wasm (HTML/CSS tokenizer & selector matcher)
// - vibe-fs.wasm (FAT12/16/32, NTFS, ISO9660 parser)
// - vibe-ntobj.wasm (NT object path normalizer & handle table)
// - vibe-winnet.wasm (WinINet URL parser & HTTP chunked decoder)
// - vibe-win16.wasm (Win16 LDT selector/far-ptr/GlobalAlloc arena)
// - vibe-jvm.wasm (Java .class header parser & stack integer micro-VM)
// - vibe-webview2.wasm (WebView2 IPC envelope validator & codec)
// - msdos-wasm-asm.wasm (MS-DOS v4.0 native wasm32 assembly core + lazy v4.0 utilities)
// Every failure logs one warning naming the artifact and falls back to TypeScript.

import { initDirectDrawWasmFromUrl, isDirectDrawWasmEnabled } from './directDrawWasm';
import { initGdiWasmFromUrl, isGdiWasmEnabled } from './gdiWasm';
import { initSurfaceWasmFromUrl, isSurfaceWasmEnabled } from './surfaceWasm';
import { initWinGraphicsWasmFromUrl, isWinGraphicsWasmEnabled } from './winGraphicsWasm';
import { crtNumWasmEnabled, initCrtNumWasmFromUrl } from '../crt/crtNumWasm';
import { isRegfWasmEnabled, loadRegfWasm } from '../regf/wasmRegfLoader';
import { isPeWasmEnabled, loadPeWasm } from '../pe/wasmPeLoader';
import { isCregWasmEnabled, loadCregWasm } from '../creg/wasmCregLoader';
import { isRegistryWasmEnabled, loadRegistryWasm } from '../registry/wasmRegistryLoader';
import { initVkmapWasmFromUrl, isVkmapWasmEnabled } from './vkmapWasm';
import { initPngencWasmFromUrl, isPngencWasmEnabled } from './pngencWasm';
import { isWinmineWasmEnabled, loadWinmineWasm } from '../winmine/wasmWinmineLoader';
import { isFreecellWasmEnabled, loadFreecellWasm } from '../freecell/wasmFreecellLoader';
import { isSolWasmEnabled, loadSolWasm } from '../sol/wasmSolLoader';
import { isCalcWasmEnabled, loadCalcWasm } from '../calc/wasmCalcLoader';
import { initDwmWasmFromUrl, isDwmWasmEnabled } from './dwmWasm';
import { initFontWasmFromUrl, isFontWasmEnabled } from '../fontWasm';
import { initNeWasmFromUrl, isNeWasmEnabled } from '../win16/neWasm';
import { initIcoWasmFromUrl, isIcoWasmEnabled } from './icoWasm';
import { initCfbWasmFromUrl, isCfbWasmEnabled } from '../cfbWasm';
import { initIexploreWasmFromUrl, isIexploreWasmEnabled } from '../iexplore/wasmIexploreLoader';
import { initWin31WasmFromUrl, isWin31WasmEnabled } from '../win31/wasmWin31Loader';
import { initWin95ShellWasmFromUrl, isWin95ShellWasmEnabled } from '../win95/wasmWin95ShellLoader';
import { initCryptoWasmFromUrl, isCryptoWasmEnabled } from '../crypto/wasmCryptoLoader';
import { initAudioDspWasmFromUrl, isAudioDspWasmEnabled } from '../audio/wasmAudioDspLoader';
import { initMetafileWasmFromUrl, isMetafileWasmEnabled } from '../metafile/wasmMetafileLoader';
import { initDesktopWasmFromUrl, isDesktopWasmEnabled } from '../desktop/wasmDesktopLoader';
import { initShellWasmFromUrl, isShellWasmEnabled } from '../shell/wasmShellLoader';
import { initStdioWasmFromUrl, isStdioWasmEnabled } from '../stdio/wasmStdioLoader';
import { initMoviemkWasmFromUrl, isMoviemkWasmEnabled } from '../moviemk/wasmMoviemkLoader';
import { initWmplayerWasmFromUrl, isWmplayerWasmEnabled } from '../wmplayer/wasmWmplayerLoader';
import { initHtmlTokWasmFromUrl, isHtmlTokWasmEnabled } from '../html/wasmHtmlTokLoader';
import { initFsWasmFromUrl, isFsWasmEnabled } from '../fs/wasmFsLoader';
import { initNtObjWasmFromUrl, isNtObjWasmEnabled } from '../ntobj/wasmNtObjLoader';
import { initWinNetWasmFromUrl, isWinNetWasmEnabled } from '../winnet/wasmWinNetLoader';
import { initWin16WasmFromUrl, isWin16WasmEnabled } from '../win16/wasmWin16Loader';
import { initJvmWasmFromUrl, isJvmWasmEnabled } from '../java/wasmJvmLoader';
import { initWebView2WasmFromUrl, isWebView2WasmEnabled } from '../webview2/wasmWebview2Loader';
import { initMsdosWasmFromUrl, isMsdosWasmEnabled } from '../../dos/wasmMsdosLoader';
import { loadWasmManifest, resolveVersionedWasmUrl } from './wasmManifest';

export const OS_WASM_PATHS = {
	ddraw: '/vibedos-wasm/vibe-ddraw.wasm',
	gdi: '/vibedos-wasm/vibe-gdi.wasm',
	surface: '/vibedos-wasm/vibe-surface.wasm',
	gfx: '/vibedos-wasm/vibe-gfx.wasm',
	crtNum: '/vibedos-wasm/vibe-crt-num.wasm',
	regf: '/vibedos-wasm/vibe-regf.wasm',
	pe: '/vibedos-wasm/vibe-pe.wasm',
	creg: '/vibedos-wasm/vibe-creg.wasm',
	registry: '/vibedos-wasm/vibe-registry.wasm',
	vkmap: '/vibedos-wasm/vibe-vkmap.wasm',
	pngenc: '/vibedos-wasm/vibe-pngenc.wasm',
	winmine: '/vibedos-wasm/vibe-winmine.wasm',
	freecell: '/vibedos-wasm/vibe-freecell.wasm',
	sol: '/vibedos-wasm/vibe-sol.wasm',
	calc: '/vibedos-wasm/vibe-calc.wasm',
	dwm: '/vibedos-wasm/vibe-dwm.wasm',
	font: '/vibedos-wasm/vibe-font.wasm',
	ne: '/vibedos-wasm/vibe-ne.wasm',
	ico: '/vibedos-wasm/vibe-ico.wasm',
	cfb: '/vibedos-wasm/vibe-cfb.wasm',
	iexplore: '/vibedos-wasm/vibe-iexplore.wasm',
	win31: '/vibedos-wasm/vibe-win31.wasm',
	win95Shell: '/vibedos-wasm/vibe-win95-shell.wasm',
	crypto: '/vibedos-wasm/vibe-crypto.wasm',
	audioDsp: '/vibedos-wasm/vibe-audio-dsp.wasm',
	metafile: '/vibedos-wasm/vibe-metafile.wasm',
	desktop: '/vibedos-wasm/vibe-desktop.wasm',
	shell: '/vibedos-wasm/vibe-shell.wasm',
	stdio: '/vibedos-wasm/vibe-stdio.wasm',
	moviemk: '/vibedos-wasm/vibe-moviemk.wasm',
	wmplayer: '/vibedos-wasm/vibe-wmplayer.wasm',
	htmlTok: '/vibedos-wasm/vibe-html-tok.wasm',
	fs: '/vibedos-wasm/vibe-fs.wasm',
	ntobj: '/vibedos-wasm/vibe-ntobj.wasm',
	winnet: '/vibedos-wasm/vibe-winnet.wasm',
	win16: '/vibedos-wasm/vibe-win16.wasm',
	jvm: '/vibedos-wasm/vibe-jvm.wasm',
	webview2: '/vibedos-wasm/vibe-webview2.wasm',
	msdos: '/vibedos-wasm/msdos-wasm-asm.wasm',
	explorer: '/vibedos-wasm/vibe-explorer.wasm',
} as const;

export type OsWasmModuleKey = Exclude<keyof typeof OS_WASM_PATHS, 'explorer'>;

export interface OsWasmInitOptions {
	resolveUrl?: (path: string) => string;
	urls?: Partial<Record<OsWasmModuleKey, string>>;
	force?: boolean;
}

export type OsWasmInitResult = Record<OsWasmModuleKey, boolean>;

const warnedFailures = new Set<OsWasmModuleKey>();
let bootPromise: Promise<OsWasmInitResult> | null = null;

export function resetOsWasmInitForTest(): void {
	bootPromise = null;
	warnedFailures.clear();
}

function warnOnce(key: OsWasmModuleKey, err: unknown): void {
	if (warnedFailures.has(key)) return;
	warnedFailures.add(key);
	const msg = err instanceof Error ? err.message : String(err);
	const artifact = OS_WASM_PATHS[key].split('/').pop() ?? key;
	console.warn(`[${artifact}] failed to initialize (${msg}), falling back to TS`);
}

function loadSafe(key: OsWasmModuleKey, fn: () => Promise<unknown>): Promise<boolean> {
	return fn()
		.then((res) => res !== null && res !== false && res !== undefined)
		.catch((err) => {
			warnOnce(key, err);
			return false;
		});
}

export async function initOsWasmModules(options: OsWasmInitOptions = {}): Promise<OsWasmInitResult> {
	const enabled: OsWasmInitResult = {
		ddraw: isDirectDrawWasmEnabled(),
		gdi: isGdiWasmEnabled(),
		surface: isSurfaceWasmEnabled(),
		gfx: isWinGraphicsWasmEnabled(),
		crtNum: crtNumWasmEnabled(),
		regf: isRegfWasmEnabled(),
		pe: isPeWasmEnabled(),
		creg: isCregWasmEnabled(),
		registry: isRegistryWasmEnabled(),
		vkmap: isVkmapWasmEnabled(),
		pngenc: isPngencWasmEnabled(),
		winmine: isWinmineWasmEnabled(),
		freecell: isFreecellWasmEnabled(),
		sol: isSolWasmEnabled(),
		calc: isCalcWasmEnabled(),
		dwm: isDwmWasmEnabled(),
		font: isFontWasmEnabled(),
		ne: isNeWasmEnabled(),
		ico: isIcoWasmEnabled(),
		cfb: isCfbWasmEnabled(),
		iexplore: isIexploreWasmEnabled(),
		win31: isWin31WasmEnabled(),
		win95Shell: isWin95ShellWasmEnabled(),
		crypto: isCryptoWasmEnabled(),
		audioDsp: isAudioDspWasmEnabled(),
		metafile: isMetafileWasmEnabled(),
		desktop: isDesktopWasmEnabled(),
		shell: isShellWasmEnabled(),
		stdio: isStdioWasmEnabled(),
		moviemk: isMoviemkWasmEnabled(),
		wmplayer: isWmplayerWasmEnabled(),
		htmlTok: isHtmlTokWasmEnabled(),
		fs: isFsWasmEnabled(),
		ntobj: isNtObjWasmEnabled(),
		winnet: isWinNetWasmEnabled(),
		win16: isWin16WasmEnabled(),
		jvm: isJvmWasmEnabled(),
		webview2: isWebView2WasmEnabled(),
		msdos: isMsdosWasmEnabled(),
	};

	const result: OsWasmInitResult = {
		ddraw: false,
		gdi: false,
		surface: false,
		gfx: false,
		crtNum: false,
		regf: false,
		pe: false,
		creg: false,
		registry: false,
		vkmap: false,
		pngenc: false,
		winmine: false,
		freecell: false,
		sol: false,
		calc: false,
		dwm: false,
		font: false,
		ne: false,
		ico: false,
		cfb: false,
		iexplore: false,
		win31: false,
		win95Shell: false,
		crypto: false,
		audioDsp: false,
		metafile: false,
		desktop: false,
		shell: false,
		stdio: false,
		moviemk: false,
		wmplayer: false,
		htmlTok: false,
		fs: false,
		ntobj: false,
		winnet: false,
		win16: false,
		jvm: false,
		webview2: false,
		msdos: false,
	};

	const keys = Object.keys(enabled) as OsWasmModuleKey[];
	if (!keys.some((k) => enabled[k])) {
		return result;
	}

	const resolve = options.resolveUrl ?? ((p: string) => p);
	const needsManifest = keys.some((k) => enabled[k] && !options.urls?.[k]);
	const manifest = needsManifest ? await loadWasmManifest(resolve) : {};
	const resolveHashed = (path: string): string => resolveVersionedWasmUrl(resolve(path), manifest);
	const urlFor = (key: OsWasmModuleKey): string => options.urls?.[key] ?? resolveHashed(OS_WASM_PATHS[key]);

	const tasks: Record<OsWasmModuleKey, Promise<boolean>> = {
		ddraw: enabled.ddraw ? initDirectDrawWasmFromUrl(urlFor('ddraw')).then((v) => v !== null) : Promise.resolve(false),
		gdi: enabled.gdi ? initGdiWasmFromUrl(urlFor('gdi')).then((v) => v !== null) : Promise.resolve(false),
		surface: enabled.surface ? initSurfaceWasmFromUrl(urlFor('surface')).then((v) => v !== null) : Promise.resolve(false),
		gfx: enabled.gfx ? initWinGraphicsWasmFromUrl(urlFor('gfx')).then((v) => v !== null) : Promise.resolve(false),
		crtNum: enabled.crtNum ? initCrtNumWasmFromUrl(urlFor('crtNum')).then((v) => v === true) : Promise.resolve(false),
		regf: enabled.regf ? loadSafe('regf', () => loadRegfWasm(urlFor('regf'), resolve)) : Promise.resolve(false),
		pe: enabled.pe ? loadSafe('pe', () => loadPeWasm(urlFor('pe'), resolve)) : Promise.resolve(false),
		creg: enabled.creg ? loadSafe('creg', () => loadCregWasm(urlFor('creg'), resolve)) : Promise.resolve(false),
		registry: enabled.registry ? loadSafe('registry', () => loadRegistryWasm(urlFor('registry'), resolve)) : Promise.resolve(false),
		vkmap: enabled.vkmap ? initVkmapWasmFromUrl(urlFor('vkmap'), resolve).then((v) => v !== null) : Promise.resolve(false),
		pngenc: enabled.pngenc ? initPngencWasmFromUrl(urlFor('pngenc'), resolve).then((v) => v !== null) : Promise.resolve(false),
		winmine: enabled.winmine ? loadSafe('winmine', () => loadWinmineWasm(urlFor('winmine'), resolve)) : Promise.resolve(false),
		freecell: enabled.freecell ? loadSafe('freecell', () => loadFreecellWasm(urlFor('freecell'), resolve)) : Promise.resolve(false),
		sol: enabled.sol ? loadSafe('sol', () => loadSolWasm(urlFor('sol'), resolve)) : Promise.resolve(false),
		calc: enabled.calc ? loadSafe('calc', () => loadCalcWasm(urlFor('calc'), resolve)) : Promise.resolve(false),
		dwm: enabled.dwm ? initDwmWasmFromUrl(urlFor('dwm'), resolve).then((v) => v !== null) : Promise.resolve(false),
		font: enabled.font ? initFontWasmFromUrl(urlFor('font'), resolve).then((v) => v !== null) : Promise.resolve(false),
		ne: enabled.ne ? initNeWasmFromUrl(urlFor('ne'), resolve).then((v) => v !== null) : Promise.resolve(false),
		ico: enabled.ico ? initIcoWasmFromUrl(urlFor('ico'), resolve).then((v) => v !== null) : Promise.resolve(false),
		cfb: enabled.cfb ? initCfbWasmFromUrl(urlFor('cfb'), resolve).then((v) => v !== null) : Promise.resolve(false),
		iexplore: enabled.iexplore ? initIexploreWasmFromUrl(urlFor('iexplore')).then((v) => v !== null) : Promise.resolve(false),
		win31: enabled.win31 ? initWin31WasmFromUrl(urlFor('win31')).then((v) => v !== null) : Promise.resolve(false),
		win95Shell: enabled.win95Shell ? initWin95ShellWasmFromUrl(urlFor('win95Shell')).then((v) => v !== null) : Promise.resolve(false),
		crypto: enabled.crypto ? initCryptoWasmFromUrl(urlFor('crypto')).then((v) => v !== null) : Promise.resolve(false),
		audioDsp: enabled.audioDsp ? initAudioDspWasmFromUrl(urlFor('audioDsp')).then((v) => v !== null) : Promise.resolve(false),
		metafile: enabled.metafile ? initMetafileWasmFromUrl(urlFor('metafile')).then((v) => v !== null) : Promise.resolve(false),
		desktop: enabled.desktop ? initDesktopWasmFromUrl(urlFor('desktop')).then((v) => v !== null) : Promise.resolve(false),
		shell: enabled.shell ? initShellWasmFromUrl(urlFor('shell')).then((v) => v !== null) : Promise.resolve(false),
		stdio: enabled.stdio ? initStdioWasmFromUrl(urlFor('stdio')).then((v) => v !== null) : Promise.resolve(false),
		moviemk: enabled.moviemk ? initMoviemkWasmFromUrl(urlFor('moviemk')).then((v) => v !== null) : Promise.resolve(false),
		wmplayer: enabled.wmplayer ? initWmplayerWasmFromUrl(urlFor('wmplayer')).then((v) => v !== null) : Promise.resolve(false),
		htmlTok: enabled.htmlTok ? initHtmlTokWasmFromUrl(urlFor('htmlTok')).then((v) => v !== null) : Promise.resolve(false),
		fs: enabled.fs ? initFsWasmFromUrl(urlFor('fs')).then((v) => v !== null) : Promise.resolve(false),
		ntobj: enabled.ntobj ? initNtObjWasmFromUrl(urlFor('ntobj')).then((v) => v !== null) : Promise.resolve(false),
		winnet: enabled.winnet ? initWinNetWasmFromUrl(urlFor('winnet')).then((v) => v !== null) : Promise.resolve(false),
		win16: enabled.win16 ? initWin16WasmFromUrl(urlFor('win16')).then((v) => v !== null) : Promise.resolve(false),
		jvm: enabled.jvm ? initJvmWasmFromUrl(urlFor('jvm')).then((v) => v !== null) : Promise.resolve(false),
		webview2: enabled.webview2 ? initWebView2WasmFromUrl(urlFor('webview2')).then((v) => v !== null) : Promise.resolve(false),
		msdos: enabled.msdos ? initMsdosWasmFromUrl(urlFor('msdos')).then((v) => v !== null) : Promise.resolve(false),
	};

	const settled = await Promise.allSettled(keys.map((k) => tasks[k]));
	for (let i = 0; i < keys.length; i++) {
		const entry = settled[i];
		result[keys[i]] = entry.status === 'fulfilled' && entry.value === true;
	}
	return result;
}

export function ensureOsWasmModulesInitialized(options: OsWasmInitOptions = {}): Promise<OsWasmInitResult> {
	if (!options.force && bootPromise) return bootPromise;
	const p = initOsWasmModules(options);
	if (!options.force) {
		bootPromise = p;
	}
	return p;
}
