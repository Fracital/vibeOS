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
// - vibe-win31-apps.wasm (Windows 3.1 WinFile/Write/Calendar/Cardfile/Clock/WinHelp/PIFEdit/Recorder/Terminal/SysEdit)
// - vibe-win31-drivers.wasm (Windows 3.1 LZ/MMSYSTEM/SNDBLST2/cursor/keyboard/VER/COMMDLG drivers)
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
// - vibe-dos330.wasm (MS-DOS 3.30 kernel, FAT12/16, INT 21h/33h, utilities)
// - vibe-dos60.wasm (MS-DOS 6.00 kernel, HIMEM/EMM386, DBLSPACE/MRCF, SMARTDRV, INT 33h)
// - vibe-dos-utils.wasm (EDIT/QBASIC, DOSSHELL, DEFRAG, SCANDISK, ANSI.SYS, MSCDEX)
// - vibe-nt35.wasm (Windows NT 3.5 build 782 kernel, i8042prt/mouclass/kbdclass, chrome, applets)
// - vibe-win2k.wasm (Windows 2000 NT 5.0.2195 kernel, win32k, mouclass/HID, gradient chrome, admin)
// - vibe-nt-admin.wasm (NT 3.5 & Win2k admin tools: eventvwr, perfmon, windisk, musrmgr, winmsd, regedt32, mmc, ntbackup)
// - vibe-wince.wasm (Windows CE 3.0..8.0 NK, GWES, touch/HID, ROM/CEDB, shell)
// - vibe-wince-apps.wasm (Windows CE 3.0..8.0 apps & drivers: pword, pxl, iesample/ie7, cedb/activesync, touch, usbhid/ndis)
// - vibe-win10.wasm (Windows 10 build 14354 SSK kernel, WNF/Silo, DWM, PTP/HID, modern shell)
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
import { initWin31AppsWasmFromUrl, isWin31AppsWasmEnabled } from '../win31/wasmWin31AppsLoader';
import { initWin31DriversWasmFromUrl, isWin31DriversWasmEnabled } from '../win31/wasmWin31DriversLoader';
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
import { initDos330WasmFromUrl, isDos330WasmEnabled } from '../../dos/wasmDos330Loader';
import { initDos60WasmFromUrl, isDos60WasmEnabled } from '../../dos/wasmDos60Loader';
import { initDosUtilsWasmFromUrl, isDosUtilsWasmEnabled } from '../../dos/wasmDosUtilsLoader';
import { isNt35WasmEnabled, loadNt35Wasm } from '../nt35/wasmNt35Loader';
import { initWin2kWasmFromUrl, isWin2kWasmEnabled } from '../win2k/wasmWin2kLoader';
import { initNtAdminWasmFromUrl, isNtAdminWasmEnabled } from '../admin/wasmNtAdminLoader';
import { initWinCeWasmFromUrl, isWinCeWasmEnabled } from '../wince/wasmWinCeLoader';
import { initWinCeAppsWasmFromUrl, isWinCeAppsWasmEnabled } from '../wince/wasmWinCeAppsLoader';
import { initWin10Wasm, isWin10WasmEnabled } from '../win10/wasmWin10Loader';
import {
	loadWasmManifest,
	loadWasmShardsManifest,
	resolveShardedWasmUrls,
	resolveVersionedWasmUrl,
	type WasmShardsManifest,
} from './wasmManifest';
import {
	DecompiledWasmRuntime,
	type DecompiledWasmRuntimeOptions,
	type ExecModuleOptions,
	type ExecModuleResult,
	type FallbackDiagnostic,
	type HleCallDiagnostic,
	type LoadedCompiledModuleInfo,
	type LoadModuleOptions,
} from './decompiledWasmRuntime';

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
	win31Apps: '/vibedos-wasm/vibe-win31-apps.wasm',
	win31Drivers: '/vibedos-wasm/vibe-win31-drivers.wasm',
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
	dos330: '/vibedos-wasm/vibe-dos330.wasm',
	dos60: '/vibedos-wasm/vibe-dos60.wasm',
	dosUtils: '/vibedos-wasm/vibe-dos-utils.wasm',
	nt35: '/vibedos-wasm/vibe-nt35.wasm',
	win2k: '/vibedos-wasm/vibe-win2k.wasm',
	ntAdmin: '/vibedos-wasm/vibe-nt-admin.wasm',
	winCe: '/vibedos-wasm/vibe-wince.wasm',
	winCeApps: '/vibedos-wasm/vibe-wince-apps.wasm',
	win10: '/vibedos-wasm/vibe-win10.wasm',
	explorer: '/vibedos-wasm/vibe-explorer.wasm',
} as const;

export type OsWasmModuleKey = Exclude<keyof typeof OS_WASM_PATHS, 'explorer'>;

export type OsEraId =
	| 'win11'
	| 'win10'
	| 'win81'
	| 'win7'
	| 'vista'
	| 'winxp'
	| 'win2k'
	| 'winnt4'
	| 'winnt35'
	| 'winnt31'
	| 'winme'
	| 'win98'
	| 'win95'
	| 'win31'
	| 'win30'
	| 'win101'
	| 'wince800'
	| 'wince700'
	| 'wince600'
	| 'wince500'
	| 'wince420'
	| 'wince300'
	| 'wince211'
	| 'wince200'
	| 'wince100'
	| 'dos60'
	| 'dos40'
	| 'dos330';

export const OS_WASM_DIRS: Readonly<Record<OsEraId, string>> = {
	win11: '/vibedos-wasm/win11',
	win10: '/vibedos-wasm/win10',
	win81: '/vibedos-wasm/win81',
	win7: '/vibedos-wasm/win7',
	vista: '/vibedos-wasm/vista',
	winxp: '/vibedos-wasm',
	win2k: '/vibedos-wasm',
	winnt4: '/vibedos-wasm/legacy/winnt4',
	winnt35: '/vibedos-wasm',
	winnt31: '/vibedos-wasm/legacy/winnt31',
	winme: '/vibedos-wasm/legacy/winme',
	win98: '/vibedos-wasm/legacy/win98',
	win95: '/vibedos-wasm/legacy/win95',
	win31: '/vibedos-wasm',
	win30: '/vibedos-wasm/win30',
	win101: '/vibedos-wasm/win101',
	wince800: '/vibedos-wasm/vibe-wince800.wasm',
	wince700: '/vibedos-wasm/vibe-wince700.wasm',
	wince600: '/vibedos-wasm/vibe-wince600.wasm',
	wince500: '/vibedos-wasm/vibe-wince500.wasm',
	wince420: '/vibedos-wasm/vibe-wince420.wasm',
	wince300: '/vibedos-wasm/vibe-wince3.wasm',
	wince211: '/vibedos-wasm/vibe-wince211.wasm',
	wince200: '/vibedos-wasm/vibe-wince200.wasm',
	wince100: '/vibedos-wasm/vibe-wince100.wasm',
	dos60: '/vibedos-wasm',
	dos40: '/vibedos-wasm',
	dos330: '/vibedos-wasm',
};

// Optional per-version Windows CE kernels (may still be building; missing files never throw).
export const OPTIONAL_WINCE_WASM_PATHS = {
	wince100: '/vibedos-wasm/vibe-wince100.wasm',
	wince200: '/vibedos-wasm/vibe-wince200.wasm',
	wince211: '/vibedos-wasm/vibe-wince211.wasm',
	wince3: '/vibedos-wasm/vibe-wince3.wasm',
	wince300: '/vibedos-wasm/vibe-wince3.wasm',
	wince420: '/vibedos-wasm/vibe-wince420.wasm',
	wince500: '/vibedos-wasm/vibe-wince500.wasm',
	wince600: '/vibedos-wasm/vibe-wince600.wasm',
	wince700: '/vibedos-wasm/vibe-wince700.wasm',
	wince800: '/vibedos-wasm/vibe-wince800.wasm',
} as const;

export const WINCE_DECOMP_WASM_DIRS: Readonly<Record<string, string>> = {
	wince100: '/vibedos-wasm/wince/ce100',
	wince200: '/vibedos-wasm/wince/ce200',
	wince211: '/vibedos-wasm/wince/ce211',
	wince300: '/vibedos-wasm/wince/ce300',
	wince420: '/vibedos-wasm/wince/ce420',
	wince500: '/vibedos-wasm/wince/ce500',
	wince600: '/vibedos-wasm/wince/ce600',
	wince700: '/vibedos-wasm/wince/ce700',
	wince800: '/vibedos-wasm/wince/ce800',
};

export type OptionalWinCeWasmKey = keyof typeof OPTIONAL_WINCE_WASM_PATHS;

// Explicit forwards/backwards kernel compatibility fallback chains across OS families.
export const OS_KERNEL_COMPAT_CHAINS: Readonly<Record<OsEraId, readonly OsEraId[]>> = {
	// NT family: Win11 <-> Win10 <-> Win8.1 <-> Win7 <-> Vista <-> XP <-> Win2k <-> NT4 <-> NT3.5 <-> NT3.1
	win11: ['win11', 'win10', 'win81', 'win7', 'vista', 'winxp', 'win2k', 'winnt4', 'winnt35', 'winnt31'],
	win10: ['win10', 'win11', 'win81', 'win7', 'vista', 'winxp', 'win2k', 'winnt4', 'winnt35', 'winnt31'],
	win81: ['win81', 'win10', 'win7', 'win11', 'vista', 'winxp', 'win2k', 'winnt4', 'winnt35', 'winnt31'],
	win7: ['win7', 'win81', 'vista', 'win10', 'winxp', 'win11', 'win2k', 'winnt4', 'winnt35', 'winnt31'],
	vista: ['vista', 'win7', 'winxp', 'win81', 'win2k', 'win10', 'win11', 'winnt4', 'winnt35', 'winnt31'],
	winxp: ['winxp', 'vista', 'win2k', 'win7', 'winnt4', 'win81', 'winnt35', 'win10', 'winnt31', 'win11'],
	win2k: ['win2k', 'winxp', 'winnt4', 'vista', 'winnt35', 'win7', 'winnt31', 'win81', 'win10', 'win11'],
	winnt4: ['winnt4', 'win2k', 'winnt35', 'winxp', 'winnt31', 'vista', 'win7', 'win81', 'win10', 'win11'],
	winnt35: ['winnt35', 'winnt4', 'winnt31', 'win2k', 'winxp', 'vista', 'win7', 'win81', 'win10', 'win11'],
	winnt31: ['winnt31', 'winnt35', 'winnt4', 'win2k', 'winxp', 'vista', 'win7', 'win81', 'win10', 'win11'],
	// Win9x family with NT/Win3.1 fallbacks
	winme: ['winme', 'win98', 'win95', 'winxp', 'win2k', 'win31'],
	win98: ['win98', 'winme', 'win95', 'winxp', 'win2k', 'win31'],
	win95: ['win95', 'win98', 'winme', 'winxp', 'win2k', 'win31'],
	// Win16 family: Win3.1 <-> Win3.0 <-> Win1.01
	win31: ['win31', 'win30', 'win101'],
	win30: ['win30', 'win31', 'win101'],
	win101: ['win101', 'win30', 'win31'],
	// WinCE family: 8.0 <-> 7.0 <-> 6.0 <-> 5.0 <-> 4.2 <-> 3.0 <-> 2.11 <-> 2.0 <-> 1.0
	wince800: ['wince800', 'wince700', 'wince600', 'wince500', 'wince420', 'wince300', 'wince211', 'wince200', 'wince100'],
	wince700: ['wince700', 'wince800', 'wince600', 'wince500', 'wince420', 'wince300', 'wince211', 'wince200', 'wince100'],
	wince600: ['wince600', 'wince700', 'wince500', 'wince800', 'wince420', 'wince300', 'wince211', 'wince200', 'wince100'],
	wince500: ['wince500', 'wince600', 'wince420', 'wince700', 'wince300', 'wince211', 'wince200', 'wince100', 'wince800'],
	wince420: ['wince420', 'wince500', 'wince300', 'wince211', 'wince200', 'wince100', 'wince600', 'wince700', 'wince800'],
	wince300: ['wince300', 'wince420', 'wince211', 'wince200', 'wince100', 'wince500', 'wince600', 'wince700', 'wince800'],
	wince211: ['wince211', 'wince200', 'wince100', 'wince300', 'wince420', 'wince500', 'wince600', 'wince700', 'wince800'],
	wince200: ['wince200', 'wince211', 'wince100', 'wince300', 'wince420', 'wince500', 'wince600', 'wince700', 'wince800'],
	wince100: ['wince100', 'wince200', 'wince211', 'wince300', 'wince420', 'wince500', 'wince600', 'wince700', 'wince800'],
	// MS-DOS family
	dos60: ['dos60', 'dos40', 'dos330'],
	dos40: ['dos40', 'dos60', 'dos330'],
	dos330: ['dos330', 'dos40', 'dos60'],
};

const WIN16_FLAT_MODULES: Readonly<Partial<Record<OsEraId, string>>> = {
	win31: OS_WASM_PATHS.win31,
};

const SINGLE_KERNEL_FLAT_MODULES: Readonly<Partial<Record<OsEraId, string>>> = {
	winxp: '/vibedos-wasm/nt51-wasm-asm.wasm',
	win2k: OS_WASM_PATHS.win2k,
	winnt35: OS_WASM_PATHS.nt35,
	win31: OS_WASM_PATHS.win31,
	dos60: OS_WASM_PATHS.dos60,
	dos40: OS_WASM_PATHS.msdos,
	dos330: OS_WASM_PATHS.dos330,
};

export interface OsEraWasmCandidate {
	readonly era: OsEraId;
	readonly url: string;
}

export interface OsEraWasmLoadResult {
	readonly requestedEra: OsEraId;
	readonly resolvedEra: OsEraId;
	readonly url: string;
	readonly bytes: ArrayBuffer;
}

export function getKernelCompatChain(era: OsEraId): readonly OsEraId[] {
	return OS_KERNEL_COMPAT_CHAINS[era] ?? [era];
}

export function resolveOsKernelWasmCandidates(era: OsEraId, moduleName = 'ntoskrnl'): OsEraWasmCandidate[] {
	const raw = String(moduleName || '').trim().replace(/\.wasm$/i, '').toLowerCase();
	const chain = getKernelCompatChain(era);
	const out: OsEraWasmCandidate[] = [];
	const seen = new Set<string>();
	const push = (candidateEra: OsEraId, url: string): void => {
		if (seen.has(url)) return;
		seen.add(url);
		out.push({ era: candidateEra, url });
	};

	for (const candidateEra of chain) {
		if (candidateEra.startsWith('wince')) {
			push(candidateEra, OS_WASM_DIRS[candidateEra]);
			if (candidateEra === 'wince300') {
				push(candidateEra, OPTIONAL_WINCE_WASM_PATHS.wince3);
			}
			continue;
		}
		if (candidateEra === 'win101') {
			const base = raw.endsWith('.exe') ? raw : `${raw}.exe`;
			if (raw === 'win100' || raw === 'kernel' || raw === 'ntoskrnl') {
				push(candidateEra, `${OS_WASM_DIRS.win101}/win100.bin.wasm`);
			} else {
				push(candidateEra, `${OS_WASM_DIRS.win101}/${base}.wasm`);
			}
			continue;
		}
		if (candidateEra === 'win30') {
			const base = raw.endsWith('.exe') ? raw : `${raw}.exe`;
			if (raw === 'ntoskrnl' || raw === 'kernel32' || raw === 'kernel') {
				push(candidateEra, `${OS_WASM_DIRS.win30}/krnl386.exe.wasm`);
				push(candidateEra, `${OS_WASM_DIRS.win30}/kernel.exe.wasm`);
			} else {
				push(candidateEra, `${OS_WASM_DIRS.win30}/${base}.wasm`);
			}
			continue;
		}
		const flat = SINGLE_KERNEL_FLAT_MODULES[candidateEra] ?? WIN16_FLAT_MODULES[candidateEra];
		if (flat) {
			push(candidateEra, flat);
			continue;
		}
		push(candidateEra, `${OS_WASM_DIRS[candidateEra]}/${raw || 'ntoskrnl'}.wasm`);
	}

	// Decompiled per-version WinCE PE modules, followed by shared zero-import WinCE fallback.
	if (era.startsWith('wince')) {
		if (raw) {
			for (const candidateEra of chain) {
				const decompDir = WINCE_DECOMP_WASM_DIRS[candidateEra];
				if (decompDir) {
					push(candidateEra, `${decompDir}/${raw}.wasm`);
				}
			}
		}
		push(era, OS_WASM_PATHS.winCe);
	}
	return out;
}

function isValidWasmBytes(bytes: ArrayBuffer): boolean {
	if (bytes.byteLength < 8) return false;
	const h = new Uint8Array(bytes, 0, 8);
	if (
		h[0] !== 0x00 ||
		h[1] !== 0x61 ||
		h[2] !== 0x73 ||
		h[3] !== 0x6d ||
		h[4] !== 0x01 ||
		h[5] !== 0x00 ||
		h[6] !== 0x00 ||
		h[7] !== 0x00
	) {
		return false;
	}
	if (typeof WebAssembly !== 'undefined' && typeof WebAssembly.validate === 'function') {
		return WebAssembly.validate(bytes);
	}
	return true;
}

export interface OsEraShardedWasmLoadResult {
	readonly kind: 'sharded';
	readonly requestedEra: OsEraId;
	readonly resolvedEra: OsEraId;
	readonly url: string;
	readonly shardsManifest: WasmShardsManifest;
	readonly shardUrls: readonly string[];
}

export interface OsEraSingleWasmLoadResult {
	readonly kind: 'single';
	readonly requestedEra: OsEraId;
	readonly resolvedEra: OsEraId;
	readonly url: string;
	readonly bytes: ArrayBuffer;
}

export type OsEraWasmModuleLoadResult = OsEraShardedWasmLoadResult | OsEraSingleWasmLoadResult;

export async function loadOsEraWasmModuleWithFallback(
	era: OsEraId,
	moduleName = 'ntoskrnl',
	options: {
		resolveUrl?: (path: string) => string;
		fetchFn?: typeof fetch;
		wasmManifest?: Readonly<Record<string, string>>;
	} = {},
): Promise<OsEraWasmModuleLoadResult | null> {
	const doFetch = options.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
	if (!doFetch) return null;
	const resolve = options.resolveUrl ?? ((p: string) => p);
	const candidates = resolveOsKernelWasmCandidates(era, moduleName);
	const manifest = options.wasmManifest ?? (await loadWasmManifest(resolve));

	for (const candidate of candidates) {
		try {
			// Check .shards.json ahead of the single .wasm file so sharded builds
			// (such as win81/twinui.part00..03.wasm) take precedence over smaller stubs.
			const shardsManifest = await loadWasmShardsManifest(candidate.url, {
				resolveUrl: resolve,
				fetchFn: doFetch,
			});
			if (shardsManifest) {
				const shardUrls = resolveShardedWasmUrls(candidate.url, manifest, shardsManifest).map(resolve);
				return {
					kind: 'sharded',
					requestedEra: era,
					resolvedEra: candidate.era,
					url: resolve(candidate.url),
					shardsManifest,
					shardUrls,
				};
			}
		} catch {
			// Continue to single-file fallback for this candidate.
		}
		try {
			const url = resolve(resolveVersionedWasmUrl(candidate.url, manifest));
			const res = await doFetch(url);
			if (!res || !res.ok) continue;
			const bytes = await res.arrayBuffer();
			if (!isValidWasmBytes(bytes)) continue;
			return {
				kind: 'single',
				requestedEra: era,
				resolvedEra: candidate.era,
				url,
				bytes,
			};
		} catch {
			// Safe missing-file fallback: keep walking compat chain without throwing.
		}
	}
	return null;
}

export async function loadOsEraWasmWithFallback(
	era: OsEraId,
	moduleName = 'ntoskrnl',
	options: { resolveUrl?: (path: string) => string; fetchFn?: typeof fetch } = {},
): Promise<OsEraWasmLoadResult | null> {
	const doFetch = options.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
	if (!doFetch) return null;
	const resolve = options.resolveUrl ?? ((p: string) => p);
	const candidates = resolveOsKernelWasmCandidates(era, moduleName);
	for (const candidate of candidates) {
		try {
			const url = resolve(candidate.url);
			const res = await doFetch(url);
			if (!res || !res.ok) continue;
			const bytes = await res.arrayBuffer();
			if (!isValidWasmBytes(bytes)) continue;
			return {
				requestedEra: era,
				resolvedEra: candidate.era,
				url,
				bytes,
			};
		} catch {
			// Safe missing-file fallback: keep walking compat chain without throwing.
		}
	}
	return null;
}

export async function initOptionalWinCeWasmModules(
	options: { resolveUrl?: (path: string) => string; fetchFn?: typeof fetch } = {},
): Promise<Record<OptionalWinCeWasmKey, boolean>> {
	const result: Record<OptionalWinCeWasmKey, boolean> = {
		wince100: false,
		wince200: false,
		wince211: false,
		wince3: false,
		wince300: false,
		wince420: false,
		wince500: false,
		wince600: false,
		wince700: false,
		wince800: false,
	};
	const doFetch = options.fetchFn ?? (typeof fetch === 'function' ? fetch : null);
	if (!doFetch) return result;
	const resolve = options.resolveUrl ?? ((p: string) => p);
	const keys = Object.keys(OPTIONAL_WINCE_WASM_PATHS) as OptionalWinCeWasmKey[];
	await Promise.allSettled(
		keys.map(async (key) => {
			try {
				const res = await doFetch(resolve(OPTIONAL_WINCE_WASM_PATHS[key]));
				result[key] = Boolean(res && res.ok);
			} catch {
				result[key] = false;
			}
		}),
	);
	return result;
}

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
		win31Apps: isWin31AppsWasmEnabled(),
		win31Drivers: isWin31DriversWasmEnabled(),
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
		dos330: isDos330WasmEnabled(),
		dos60: isDos60WasmEnabled(),
		dosUtils: isDosUtilsWasmEnabled(),
		nt35: isNt35WasmEnabled(),
		win2k: isWin2kWasmEnabled(),
		ntAdmin: isNtAdminWasmEnabled(),
		winCe: isWinCeWasmEnabled(),
		winCeApps: isWinCeAppsWasmEnabled(),
		win10: isWin10WasmEnabled(),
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
		win31Apps: false,
		win31Drivers: false,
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
		dos330: false,
		dos60: false,
		dosUtils: false,
		nt35: false,
		win2k: false,
		ntAdmin: false,
		winCe: false,
		winCeApps: false,
		win10: false,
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
		win31Apps: enabled.win31Apps ? initWin31AppsWasmFromUrl(urlFor('win31Apps')).then((v) => v !== null) : Promise.resolve(false),
		win31Drivers: enabled.win31Drivers ? initWin31DriversWasmFromUrl(urlFor('win31Drivers')).then((v) => v !== null) : Promise.resolve(false),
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
		dos330: enabled.dos330 ? initDos330WasmFromUrl(urlFor('dos330')).then((v) => v !== null) : Promise.resolve(false),
		dos60: enabled.dos60 ? initDos60WasmFromUrl(urlFor('dos60')).then((v) => v !== null) : Promise.resolve(false),
		dosUtils: enabled.dosUtils ? initDosUtilsWasmFromUrl(urlFor('dosUtils')).then((v) => v !== null) : Promise.resolve(false),
		nt35: enabled.nt35 ? loadSafe('nt35', () => loadNt35Wasm(urlFor('nt35'))) : Promise.resolve(false),
		win2k: enabled.win2k ? initWin2kWasmFromUrl(urlFor('win2k')).then((v) => v !== null) : Promise.resolve(false),
		ntAdmin: enabled.ntAdmin ? initNtAdminWasmFromUrl(urlFor('ntAdmin')).then((v) => v !== null) : Promise.resolve(false),
		winCe: enabled.winCe ? initWinCeWasmFromUrl(urlFor('winCe')).then((v) => v !== null) : Promise.resolve(false),
		winCeApps: enabled.winCeApps ? initWinCeAppsWasmFromUrl(urlFor('winCeApps')).then((v) => v !== null) : Promise.resolve(false),
		win10: enabled.win10 ? initWin10Wasm(urlFor('win10')).then((v) => v !== null) : Promise.resolve(false),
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

export type DecompiledWasmEdition =
	| 'win11'
	| 'win81'
	| 'win10'
	| 'win7'
	| 'vista'
	| 'win30'
	| 'win203'
	| 'win101';

export interface EditionDecompiledRuntimeOptions extends DecompiledWasmRuntimeOptions {
	/** Override the edition base URL (defaults to `/vibedos-wasm/<edition>/`). */
	baseUrl?: string;
	/** Log vibe_hle_call[64] and vibe_fallback[64] diagnostics via console. Defaults to true. */
	logDiagnostics?: boolean;
}

export class EditionDecompiledWasmRuntime extends DecompiledWasmRuntime {
	readonly edition: DecompiledWasmEdition;
	readonly baseUrl: string;

	constructor(
		edition: DecompiledWasmEdition,
		baseUrl: string,
		options: DecompiledWasmRuntimeOptions = {},
	) {
		super(options);
		this.edition = edition;
		this.baseUrl = baseUrl;
	}
}

export interface LoadAndExecEditionModuleOptions extends LoadModuleOptions, ExecModuleOptions {
	/** Catch WebAssembly traps (for example unmapped raw PE VA memory access) and return status 'trapped'. */
	probe?: boolean;
	/** Log fallback and HRT call diagnostics produced during execution. Defaults to true. */
	logDiagnostics?: boolean;
}

export interface LoadAndExecEditionModuleResult {
	readonly moduleInfo: LoadedCompiledModuleInfo;
	readonly status: 'returned' | 'trapped';
	readonly execResult?: ExecModuleResult;
	readonly error?: string;
	readonly fallbacks: readonly FallbackDiagnostic[];
	readonly hleCalls: readonly HleCallDiagnostic[];
}

export function createEditionDecompiledRuntime(
	edition: DecompiledWasmEdition,
	options: EditionDecompiledRuntimeOptions = {},
): EditionDecompiledWasmRuntime {
	const rawBase = options.baseUrl ?? `/vibedos-wasm/${edition}/`;
	const baseUrl = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
	const shouldLog = options.logDiagnostics !== false;
	const userOnHleCall = options.onHleCall;
	const userOnFallback = options.onFallback;

	return new EditionDecompiledWasmRuntime(edition, baseUrl, {
		...options,
		onHleCall: (moduleName, thunkId, cpuPtr, memory, abi) => {
			const handled = Boolean(userOnHleCall?.(moduleName, thunkId, cpuPtr, memory, abi));
			if (shouldLog) {
				const fnName = abi === 'pe64' ? 'vibe_hle_call64' : 'vibe_hle_call';
				console.debug(`[decompiled:${edition}] ${fnName} ${moduleName} thunk=${thunkId} handled=${handled}`);
			}
			return handled;
		},
		onFallback: (entry) => {
			if (shouldLog) {
				const fnName = entry.abi === 'pe64' ? 'vibe_fallback64' : 'vibe_fallback';
				const routed = entry.routedToModule ? ` routed=${entry.routedToModule}` : '';
				console.warn(
					`[decompiled:${edition}] ${fnName} ${entry.module} va=${entry.vaHex} halted=${entry.halted}${routed}`,
				);
			}
			userOnFallback?.(entry);
		},
	});
}

export async function loadAndExecEditionModule(
	runtime: DecompiledWasmRuntime,
	moduleName: string,
	bytes: ArrayBuffer | Uint8Array,
	opts: LoadAndExecEditionModuleOptions = {},
): Promise<LoadAndExecEditionModuleResult> {
	const loadOpts: LoadModuleOptions = {};
	if (opts.vaRanges !== undefined) loadOpts.vaRanges = opts.vaRanges;
	if (opts.guestMemSize !== undefined) loadOpts.guestMemSize = opts.guestMemSize;

	const initialInfo = await runtime.loadModule(moduleName, bytes, loadOpts);
	const fallbackStart = runtime.getFallbackLog().length;
	const hleStart = runtime.getHleCallLog().length;
	const shouldLog = opts.logDiagnostics !== false;

	const execOpts: ExecModuleOptions = {};
	if (opts.entryVa !== undefined) execOpts.entryVa = opts.entryVa;
	if (opts.cpu64 !== undefined) execOpts.cpu64 = opts.cpu64;
	if (opts.cpu32 !== undefined) execOpts.cpu32 = opts.cpu32;
	if (opts.neArgs !== undefined) execOpts.neArgs = opts.neArgs;
	if (opts.cpuPtr !== undefined) execOpts.cpuPtr = opts.cpuPtr;
	if (opts.memPtr !== undefined) execOpts.memPtr = opts.memPtr;
	if (opts.guestMemSize !== undefined) execOpts.guestMemSize = opts.guestMemSize;

	const tag =
		runtime instanceof EditionDecompiledWasmRuntime ? `decompiled:${runtime.edition}` : 'decompiled';

	try {
		const execResult = runtime.execModule(moduleName, execOpts);
		const fallbacks = runtime.getFallbackLog().slice(fallbackStart);
		const hleCalls = runtime.getHleCallLog().slice(hleStart);
		if (shouldLog && (fallbacks.length > 0 || hleCalls.length > 0)) {
			const hleLabel = execResult.abi === 'pe64' ? 'vibe_hle_call64' : 'vibe_hle_call';
			const fbLabel = execResult.abi === 'pe64' ? 'vibe_fallback64' : 'vibe_fallback';
			console.debug(
				`[${tag}] ${moduleName} returned entry=${execResult.entryVaHex} halted=${execResult.halted} ${hleLabel}=${hleCalls.length} ${fbLabel}=${fallbacks.length}`,
			);
		}
		return {
			moduleInfo: runtime.getModuleInfo(moduleName) ?? initialInfo,
			status: 'returned',
			execResult,
			fallbacks,
			hleCalls,
		};
	} catch (err) {
		const fallbacks = runtime.getFallbackLog().slice(fallbackStart);
		const hleCalls = runtime.getHleCallLog().slice(hleStart);
		const error = err instanceof Error ? err.message : String(err);
		if (opts.probe) {
			if (shouldLog) {
				console.warn(
					`[${tag}] ${moduleName} trapped in probe mode (${error}) hle=${hleCalls.length} fallbacks=${fallbacks.length}`,
				);
			}
			return {
				moduleInfo: runtime.getModuleInfo(moduleName) ?? initialInfo,
				status: 'trapped',
				error,
				fallbacks,
				hleCalls,
			};
		}
		throw err;
	}
}
