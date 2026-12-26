// Zero-emulation Windows XP WASM App Router.
// Maps compiled zero-import WASM Windows XP apps and WebView/V8-to-WASM hosted apps
// directly to native WASM execution so x86 CPU emulation is only used for unported
// third-party executables or when explicitly forced via localStorage.

export const FORCE_X86_EMULATION_FLAG = 'vibebox.forceX86Emulation';

export type XpAppRouteKind = 'native-wasm' | 'webview-wasm';

export interface XpWasmAppRoute {
	readonly mode: 'wasm';
	readonly exe: string;
	readonly moduleUrl: string;
	readonly kind: XpAppRouteKind;
	readonly runtime: 'vibe-wasm' | 'ComWebViewDomHost+V8Js2WasmRuntime';
}

export interface XpEmulateAppRoute {
	readonly mode: 'emulate';
	readonly exe: string;
	readonly reason: 'no-wasm-port' | 'forced-x86-emulation';
}

export type XpAppRoute = XpWasmAppRoute | XpEmulateAppRoute;

interface CompiledAppEntry {
	readonly moduleUrl: string;
	readonly kind: XpAppRouteKind;
	readonly runtime: 'vibe-wasm' | 'ComWebViewDomHost+V8Js2WasmRuntime';
}

const NATIVE_WASM_XP_APPS: Readonly<Record<string, CompiledAppEntry>> = {
	'explorer.exe': { moduleUrl: '/vibedos-wasm/vibe-explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'iexplore.exe': { moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'notepad.exe': { moduleUrl: '/vibedos-wasm/vibe-notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'calc.exe': { moduleUrl: '/vibedos-wasm/vibe-calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mspaint.exe': { moduleUrl: '/vibedos-wasm/vibe-mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'cmd.exe': { moduleUrl: '/vibedos-wasm/vibe-cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'taskmgr.exe': { moduleUrl: '/vibedos-wasm/vibe-taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'regedit.exe': { moduleUrl: '/vibedos-wasm/vibe-regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'charmap.exe': { moduleUrl: '/vibedos-wasm/vibe-charmap.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winver.exe': { moduleUrl: '/vibedos-wasm/vibe-winver.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'clipbrd.exe': { moduleUrl: '/vibedos-wasm/vibe-clipbrd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'sndvol32.exe': { moduleUrl: '/vibedos-wasm/vibe-sndvol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mplay32.exe': { moduleUrl: '/vibedos-wasm/vibe-mplay.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wmplayer.exe': { moduleUrl: '/vibedos-wasm/vibe-wmplayer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'moviemk.exe': { moduleUrl: '/vibedos-wasm/vibe-moviemk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winmine.exe': { moduleUrl: '/vibedos-wasm/vibe-winmine.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'freecell.exe': { moduleUrl: '/vibedos-wasm/vibe-freecell.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'sol.exe': { moduleUrl: '/vibedos-wasm/vibe-sol.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'spider.exe': { moduleUrl: '/vibedos-wasm/vibe-spider.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mshearts.exe': { moduleUrl: '/vibedos-wasm/vibe-mshearts.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'wordpad.exe': { moduleUrl: '/vibedos-wasm/vibe-wordpad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'dxdiag.exe': { moduleUrl: '/vibedos-wasm/vibe-dxdiag.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'sndrec32.exe': { moduleUrl: '/vibedos-wasm/vibe-sndrec.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'magnify.exe': { moduleUrl: '/vibedos-wasm/vibe-magnify.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'osk.exe': { moduleUrl: '/vibedos-wasm/vibe-osk.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'dwm.exe': { moduleUrl: '/vibedos-wasm/vibe-dwm.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'msedge.exe': { moduleUrl: '/vibedos-wasm/vibe-edge.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'edge.exe': { moduleUrl: '/vibedos-wasm/vibe-edge.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 3.1 & cross-era classic programs (zero-import WASM).
	'progman.exe': { moduleUrl: '/vibedos-wasm/vibe-win31.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'control.exe': { moduleUrl: '/vibedos-wasm/vibe-win31.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winfile.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'write.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'calendar.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'cardfile.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'clock.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winhelp.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winhlp32.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'pifedit.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'recorder.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'terminal.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'sysedit.exe': { moduleUrl: '/vibedos-wasm/vibe-win31-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'pbrush.exe': { moduleUrl: '/vibedos-wasm/vibe-mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'reversi.exe': { moduleUrl: '/vibedos-wasm/nt51-reversi.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winchat.exe': { moduleUrl: '/vibedos-wasm/nt51-winchat.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows NT 3.5 (782) & Windows 2000 (2195) admin/system tools (zero-import WASM).
	'taskman.exe': { moduleUrl: '/vibedos-wasm/vibe-nt35.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'musrmgr.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'lusrmgr.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'windisk.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'diskmgmt.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'eventvwr.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'perfmon.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'winmsd.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'msinfo32.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'regedt32.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mmc.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'ntbackup.exe': { moduleUrl: '/vibedos-wasm/vibe-nt-admin.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows CE 3.0..8.0 kernel & bundled apps (zero-import WASM).
	'gwes.exe': { moduleUrl: '/vibedos-wasm/vibe-wince.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'iesample.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'pword.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'pxl.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'activesync.exe': { moduleUrl: '/vibedos-wasm/vibe-wince-apps.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows 10 build 14354 Shared Source modern shell hosts (zero-import WASM).
	'shellexperiencehost.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'startmenuexperiencehost.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'searchui.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'applicationframehost.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'systemsettings.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'powershell.exe': { moduleUrl: '/vibedos-wasm/vibe-win10.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// MS-DOS 3.30 / 6.00 utilities & drivers (zero-import WASM).
	'command.exe': { moduleUrl: '/vibedos-wasm/vibe-dos330.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'fdisk.exe': { moduleUrl: '/vibedos-wasm/vibe-dos330.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'chkdsk.exe': { moduleUrl: '/vibedos-wasm/vibe-dos330.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'dblspace.exe': { moduleUrl: '/vibedos-wasm/vibe-dos60.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'memmaker.exe': { moduleUrl: '/vibedos-wasm/vibe-dos60.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'smartdrv.exe': { moduleUrl: '/vibedos-wasm/vibe-dos60.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'dosshell.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'edit.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'qbasic.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'defrag.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'scandisk.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'mscdex.exe': { moduleUrl: '/vibedos-wasm/vibe-dos-utils.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// Windows Vista SP1 (TinyVista Rev02) lifted PE32 WASM apps.
	'vista-notepad.exe': { moduleUrl: '/vibedos-wasm/vista/notepad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-calc.exe': { moduleUrl: '/vibedos-wasm/vista/calc.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-mspaint.exe': { moduleUrl: '/vibedos-wasm/vista/mspaint.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-cmd.exe': { moduleUrl: '/vibedos-wasm/vista/cmd.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-taskmgr.exe': { moduleUrl: '/vibedos-wasm/vista/taskmgr.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-regedit.exe': { moduleUrl: '/vibedos-wasm/vista/regedit.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-control.exe': { moduleUrl: '/vibedos-wasm/vista/control.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-wordpad.exe': { moduleUrl: '/vibedos-wasm/vista/wordpad.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-iexplore.exe': { moduleUrl: '/vibedos-wasm/vista/iexplore.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-snippingtool.exe': { moduleUrl: '/vibedos-wasm/vista/snippingtool.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-explorer.exe': { moduleUrl: '/vibedos-wasm/vista/explorer.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	'vista-dwm.exe': { moduleUrl: '/vibedos-wasm/vista/dwm.wasm', kind: 'native-wasm', runtime: 'vibe-wasm' },
	// WebView / V8-to-WASM hosted modern apps (no x86 emulator required).
	'claude.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'antigravity.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'vscode.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'code.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
	'supermium.exe': {
		moduleUrl: '/vibedos-wasm/vibe-iexplore.wasm',
		kind: 'webview-wasm',
		runtime: 'ComWebViewDomHost+V8Js2WasmRuntime',
	},
};

export function normalizeXpExeName(exeName: string): string {
	let raw = String(exeName || '').trim();
	if (!raw) return '';
	if (raw.startsWith('"')) {
		const endQuote = raw.indexOf('"', 1);
		raw = endQuote > 1 ? raw.slice(1, endQuote) : raw.slice(1);
	} else {
		const exeMatch = raw.match(/^(.*?\.exe)(?:\s|$)/i);
		if (exeMatch) {
			raw = exeMatch[1];
		} else {
			const spaceIdx = raw.search(/\s/);
			if (spaceIdx > 0) {
				raw = raw.slice(0, spaceIdx);
			}
		}
	}
	const base = raw.replace(/^.*[/\\]/, '').toLowerCase();
	if (!base) return '';
	return base.endsWith('.exe') ? base : `${base}.exe`;
}

export function isX86EmulationForced(): boolean {
	try {
		return typeof localStorage !== 'undefined' && localStorage.getItem(FORCE_X86_EMULATION_FLAG) === '1';
	} catch {
		return false;
	}
}

export function resolveXpAppRoute(
	exeName: string,
	options?: { forceEmulation?: boolean }
): XpAppRoute {
	const normalized = normalizeXpExeName(exeName);
	if (!normalized) {
		return { mode: 'emulate', exe: '', reason: 'no-wasm-port' };
	}
	const forced = options?.forceEmulation ?? isX86EmulationForced();
	if (forced) {
		return { mode: 'emulate', exe: normalized, reason: 'forced-x86-emulation' };
	}
	const entry = NATIVE_WASM_XP_APPS[normalized];
	if (entry) {
		return {
			mode: 'wasm',
			exe: normalized,
			moduleUrl: entry.moduleUrl,
			kind: entry.kind,
			runtime: entry.runtime,
		};
	}
	return { mode: 'emulate', exe: normalized, reason: 'no-wasm-port' };
}

export function listCompiledXpWasmApps(): readonly string[] {
	return Object.keys(NATIVE_WASM_XP_APPS);
}
