// Import closure prefetch for the Win32 HLE loader.
//
// The PE loader binds imports synchronously: an import DLL that is not in the
// mounted bundle and has no HLE route becomes a thunk that throws "Unimplemented"
// on first call, and the MFC family falls to placeholder HLE handlers whose
// AfxWinMain returns 0 at once. Portable catalog packages ship only the app's
// private DLLs, so mspaint, wordpad and every other MFC app exited before their
// first window. This walks the static import table of the exe (and of every DLL
// it pulls in) before loading, fetches the real bytes of those DLLs through the
// host resolver (OS catalog and companion store), and hands them to the loader.

import { parsePeImage } from '../pe';

// DLLs with a TypeScript implementation in win32Hle.ts and its packs. The real
// system copies of these import ntdll internals the HLE does not model, so they
// stay HLE even when the catalog has them.
const HLE_NATIVE_DLLS = new Set<string>([
	'advapi32', 'atlthunk', 'avrt', 'bcrypt', 'bcryptprimitives', 'browseui', 'cards', 'cfgmgr32',
	'chrome_elf', 'combase', 'comctl32', 'comdlg32', 'coremessaging', 'credui', 'crtdll', 'crypt32',
	'cryptbase', 'cryptnet', 'd2d1', 'd3d8', 'd3d9', 'd3d10', 'd3d10_1', 'd3d11', 'd3dcompiler_47',
	'dbghelp', 'dcomp', 'ddraw', 'dinput', 'dinput8', 'dnsapi', 'dpapi', 'dsound', 'dwmapi', 'dwrite',
	'dxcore', 'dxgi', 'embeddedbrowserwebview', 'gdi32', 'gdiplus', 'glu32', 'hhctrl', 'hid',
	'imagehlp', 'imm32', 'iphlpapi', 'kernel32', 'kernelbase', 'libegl', 'libglesv2', 'lz32',
	'mdmregistration', 'mingwm10', 'mmdevapi', 'mpr', 'msacm32', 'mscoree', 'msimg32', 'msswch',
	'msvcp140', 'msvcrt', 'msvfw32', 'avifil32', 'vfw32', 'ncrypt', 'nddeapi', 'netapi32', 'ntdll',
	'ole32', 'oleacc', 'oleaut32', 'olepro32', 'opengl32', 'pathcch', 'pncrt', 'powrprof', 'progwrp',
	'propsys', 'psapi', 'riched20', 'rpcrt4', 'secur32', 'sechost', 'setupapi', 'shcore',
	'shdocvw', 'shell32', 'shfolder', 'shlwapi', 'sspicli', 'svrapi', 'twinapi.appcore',
	'uiautomationcore', 'urlmon', 'user32', 'userenv', 'uxtheme', 'vaultcli', 'vcruntime140',
	'vcruntime140_1', 'vdmdbg', 'version', 'vk_swiftshader', 'vulkan-1', 'wab32', 'webview2loader',
	'windows.ui.xaml', 'winhttp', 'wininet', 'winmm', 'winrt_com', 'winspool', 'winsta', 'wintrust',
	'ws2_32', 'wsock32', 'wtsapi32', 'xinput1_3', 'xinput1_4', 'xinput9_1_0', 'libcurl', 'libcurl-4',
	'libcurl-x86', 'ntoskrnl', 'hal',
]);

function normalizeDll(name: string): string {
	let n = name.trim().toLowerCase();
	const slash = Math.max(n.lastIndexOf('/'), n.lastIndexOf('\\'));
	if (slash >= 0) n = n.slice(slash + 1);
	return n.replace(/\.(dll|drv|ocx)$/, '');
}

// True when the loader should get real bytes for this import instead of
// binding it to HLE thunks.
export function wantsRealImportDll(name: string): boolean {
	const n = normalizeDll(name);
	if (!n) return false;
	if (HLE_NATIVE_DLLS.has(n)) return false;
	if (n.startsWith('api-ms-win-') || n.startsWith('ext-ms-win-')) return false;
	if (n.startsWith('msvcr') || n.startsWith('ucrtbase') || n === 'concrt140') return false;
	if (n.startsWith('__vibeos')) return false;
	return true;
}

export interface ImportPrefetchResult {
	// lowercase basename (with extension) to raw image bytes
	files: Map<string, Uint8Array>;
	// imports that wanted real bytes but the resolver had none
	missing: string[];
}

interface ParsedImports {
	machine: number;
	imports: string[];
}

function readImports(bytes: Uint8Array): ParsedImports | null {
	try {
		const info = parsePeImage(bytes);
		return { machine: info.machine, imports: info.imports.map((i) => i.dllName) };
	} catch {
		return null;
	}
}

// Fetch the real-DLL import closure of an exe. `have` reports DLLs already
// available to the loader (bundle files); `resolve` is the host resolver. Each
// level of the import graph is fetched in parallel, so the cost is one network
// round trip per dependency depth, not per DLL.
export async function prefetchImportClosure(
	exeBytes: Uint8Array,
	have: (lowerBase: string) => boolean,
	resolve: (dllName: string) => Promise<Uint8Array | null>,
	maxDlls = 48,
): Promise<ImportPrefetchResult> {
	const files = new Map<string, Uint8Array>();
	const missing: string[] = [];
	const root = readImports(exeBytes);
	if (!root) return { files, missing };
	const seen = new Set<string>();
	let frontier = root.imports;
	while (frontier.length > 0 && files.size < maxDlls) {
		const wanted: string[] = [];
		for (const raw of frontier) {
			const base = raw.trim().toLowerCase().replace(/^.*[/\\]/, '');
			const withExt = base.includes('.') ? base : `${base}.dll`;
			if (seen.has(withExt)) continue;
			seen.add(withExt);
			if (!wantsRealImportDll(withExt)) continue;
			if (have(withExt)) continue;
			wanted.push(withExt);
		}
		if (wanted.length === 0) break;
		const fetched = await Promise.all(
			wanted.map(async (name) => {
				try {
					return [name, await resolve(name)] as const;
				} catch {
					return [name, null] as const;
				}
			}),
		);
		const next: string[] = [];
		for (const [name, bytes] of fetched) {
			const parsed = bytes && bytes.byteLength >= 0x40 ? readImports(bytes) : null;
			// a resolver may return an image of the wrong architecture (the OS
			// catalog prefers x86); binding it would fault, so treat it as missing
			if (!bytes || !parsed || parsed.machine !== root.machine) {
				missing.push(name);
				continue;
			}
			files.set(name, bytes);
			next.push(...parsed.imports);
		}
		frontier = next;
	}
	return { files, missing };
}

export interface ShellPrefetchManifest {
	dlls: string[];
	fonts: string[];
}

export interface ShellPrefetchOptions {
	era: string;
	resolve: (assetName: string) => Promise<Uint8Array | null>;
	have?: (lowerBase: string) => boolean;
	exeBytes?: Uint8Array;
	maxDlls?: number;
}

export interface ShellPrefetchResult {
	era: string;
	warmedDlls: string[];
	warmedFonts: string[];
	missing: string[];
	files: Map<string, Uint8Array>;
	startedAtMs: number;
	completedAtMs: number;
	durationMs: number;
}

// Era-aware manifest of Explorer/shell PE stubs, support DLLs, and UI fonts
// that can be warmed concurrently with Winlogon session initialization.
export function getShellPrefetchManifest(era: string): ShellPrefetchManifest {
	const normalized = era.trim().toLowerCase();
	if (normalized === 'win31') {
		return {
			dlls: ['progman.exe', 'commdlg.dll'],
			fonts: ['vgasys.fon', 'sserife.fon'],
		};
	}
	if (normalized === 'win95' || normalized === 'win98' || normalized === 'winme') {
		return {
			dlls: ['explorer.exe', 'shell32.dll', 'comctl32.dll', 'shlwapi.dll'],
			fonts: ['micross.ttf', 'tahoma.ttf'],
		};
	}
	if (normalized === 'winnt4' || normalized === 'win2k' || normalized === 'winxp') {
		return {
			dlls: ['explorer.exe', 'browseui.dll', 'shdocvw.dll', 'uxtheme.dll'],
			fonts: ['tahoma.ttf', 'tahomabd.ttf', 'micross.ttf'],
		};
	}
	return {
		dlls: ['explorer.exe', 'explorerframe.dll', 'dwmapi.dll', 'uxtheme.dll', 'shcore.dll'],
		fonts: ['segoeui.ttf', 'seguisb.ttf', 'segoeuib.ttf'],
	};
}

// Prefetch Explorer/shell DLLs, optional PE import closure, and system UI fonts in
// parallel so they are warm before userinit launches explorer.exe.
export async function prefetchShellImportsAndFonts(
	options: ShellPrefetchOptions,
): Promise<ShellPrefetchResult> {
	const startedAtMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
	const manifest = getShellPrefetchManifest(options.era);
	const have = options.have ?? (() => false);
	const files = new Map<string, Uint8Array>();
	const warmedDlls: string[] = [];
	const warmedFonts: string[] = [];
	const missing: string[] = [];

	const dllTargets = manifest.dlls.map((d) => d.toLowerCase()).filter((d) => !have(d));
	const fontTargets = manifest.fonts.map((f) => f.toLowerCase()).filter((f) => !have(f));

	const [dllResults, fontResults, closureResult] = await Promise.all([
		Promise.all(
			dllTargets.map(async (name) => {
				try {
					return [name, await options.resolve(name)] as const;
				} catch {
					return [name, null] as const;
				}
			}),
		),
		Promise.all(
			fontTargets.map(async (name) => {
				try {
					return [name, await options.resolve(name)] as const;
				} catch {
					return [name, null] as const;
				}
			}),
		),
		options.exeBytes
			? prefetchImportClosure(options.exeBytes, have, options.resolve, options.maxDlls ?? 48)
			: Promise.resolve<ImportPrefetchResult>({ files: new Map(), missing: [] }),
	]);

	for (const [name, bytes] of dllResults) {
		if (bytes && bytes.byteLength > 0) {
			files.set(name, bytes);
			warmedDlls.push(name);
		} else {
			missing.push(name);
		}
	}
	for (const [name, bytes] of fontResults) {
		if (bytes && bytes.byteLength > 0) {
			files.set(name, bytes);
			warmedFonts.push(name);
		} else {
			missing.push(name);
		}
	}
	for (const [name, bytes] of closureResult.files) {
		if (!files.has(name)) {
			files.set(name, bytes);
			warmedDlls.push(name);
		}
	}
	for (const name of closureResult.missing) {
		if (!missing.includes(name)) missing.push(name);
	}

	const completedAtMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
	return {
		era: options.era,
		warmedDlls,
		warmedFonts,
		missing,
		files,
		startedAtMs,
		completedAtMs,
		durationMs: Math.max(0, completedAtMs - startedAtMs),
	};
}

