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
