// Live user-mode HRT patches for Windows Explorer and shell notifications (Windows 2000, XP, 7, 10).
//
// 1. Live taskbar balloon killer (works on already-running snapshots such as winxp.vds.br with no reboot):
//    - shell32.dll!Shell_NotifyIconW / Shell_NotifyIconA: strips NIF_INFO (0x10) and NIF_REALTIME (0x40),
//      zeros szInfo / szInfoTitle / dwInfoFlags, and short-circuits pure-balloon NIM_MODIFY calls.
//    - user32.dll!SendMessageTimeoutW / SendMessageTimeoutA / SendMessageW / SendMessageA: intercepts
//      WM_COPYDATA (0x004A) carrying SHELLTRAYDATA (dwData == 1) with NIF_INFO set, stripping NIF_INFO
//      in-place in guest RAM (or short-circuiting pure-balloon NIM_MODIFY) so callers that bypass
//      Shell_NotifyIcon (wscntfy.exe, stobject.dll, netman.dll, explorer.exe internal tray calls) cannot
//      raise balloons; also suppresses TTM_TRACKACTIVATE (0x0411, wParam != 0) on existing balloon windows.
//    - user32.dll!CreateWindowExW / CreateWindowExA: suppresses tooltips_class32 windows with TTS_BALLOON (0x40).
//
// 2. Live explorer.exe hot-path speed patches:
//    - user32.dll!AnimateWindow: skips slow software fade/slide loops and returns TRUE immediately.
//    - user32.dll!SystemParametersInfoW / SystemParametersInfoA: forces fast-UI animation queries to FALSE.
//    - user32.dll!SetLayeredWindowAttributes: snaps intermediate LWA_ALPHA fade values (1..254) to 255.
//    - user32.dll!RegisterShellHookWindow / SetTaskmanWindow / SetProgmanWindow: tracks shell handles
//      and returns TRUE immediately.
//    - shell32.dll!SHAppBarMessage: handles taskbar/appbar state and geometry queries with 1:1 Win32 semantics.
//    - dwmapi.dll!DwmIsCompositionEnabled / DwmExtendFrameIntoClientArea / DwmEnableBlurBehindWindow /
//      DwmGetWindowAttribute / DwmSetWindowAttribute / DwmDefWindowProc / DwmGetColorizationColor / DwmFlush:
//      fast-path 1:1 DWM stubs that bypass slow software composition and vsync stalls.
//    - msimg32.dll!GradientFill / AlphaBlend / TransparentBlt: fast-path no-op skips, telemetry counters,
//      and optional host blit accelerator callbacks.

import type { Cpu16 } from './cpu16';
import type {
	GuestHleCallContext,
	GuestHleHostMemory,
	GuestHleResult,
	GuestHleTrap,
	GuestHleTrapSpec,
	GuestTrapManager,
} from './guestKernelHle';
import {
	GuestAddressSpace,
	IMAGE_SCN_MEM_EXECUTE,
	sectionForRva,
	walkLoadedModuleList,
	type GuestModule,
	type GuestPagingState,
} from './guestPe';
import {
	HOT_DWM_API_EDITION,
	HOT_DWM_ATTR_KIND,
	HOT_EXPLORER_EDITION,
	HotDwmDesktopManager,
	HotExplorerShell,
} from '../nt/x86hle/vibeHotBridges';

const TRAP_BYTES = 3;

// TEB and PEB fields (x86, NT 4.0 through Windows 10)
const TEB_PID = 0x20;
const TEB_PEB = 0x30;
const PEB_LDR = 0x0c;
const LDR_LOAD_ORDER = 0x0c;

// Guest instructions between PEB discovery polls while exports are pending vs after all are armed
const POLL_PENDING = 1_000_000;
const POLL_ARMED = 20_000_000;
const RESCAN_MS = 2000;
const GATE_MAX_MISSES = 200;

// Shell_NotifyIcon messages
export const NIM_ADD = 0x00000000;
export const NIM_MODIFY = 0x00000001;
export const NIM_DELETE = 0x00000002;
export const NIM_SETFOCUS = 0x00000003;
export const NIM_SETVERSION = 0x00000004;

// NOTIFYICONDATA.uFlags bits
export const NIF_MESSAGE = 0x00000001;
export const NIF_ICON = 0x00000002;
export const NIF_TIP = 0x00000004;
export const NIF_STATE = 0x00000008;
export const NIF_INFO = 0x00000010;
export const NIF_GUID = 0x00000020;
export const NIF_REALTIME = 0x00000040;
export const NIF_SHOWTIP = 0x00000080;

const NIF_BALLOON_MASK = NIF_INFO | NIF_REALTIME;

// NOTIFYICONDATA (x86) field offsets and sizes
export const NID_CBSIZE = 0x00;
export const NID_HWND = 0x04;
export const NID_UID = 0x08;
export const NID_UFLAGS = 0x0c;

export const NID_A_V2_SIZE = 0x1e8;
export const NID_A_SZINFO = 0xa0;
export const NID_A_SZINFO_LEN = 256;
export const NID_A_SZINFOTITLE = 0x1a4;
export const NID_A_SZINFOTITLE_LEN = 64;
export const NID_A_DWINFOFLAGS = 0x1e4;

export const NID_W_V2_SIZE = 0x3a8;
export const NID_W_SZINFO = 0x120;
export const NID_W_SZINFO_LEN = 512;
export const NID_W_SZINFOTITLE = 0x324;
export const NID_W_SZINFOTITLE_LEN = 128;
export const NID_W_DWINFOFLAGS = 0x3a4;

// Window messages and styles
export const WM_COPYDATA = 0x004a;
export const SHELLTRAYDATA_DWDATA = 1;
export const SHELLTRAYDATA_SIGNATURE = 0x34753423;
export const TTS_BALLOON = 0x0040;
export const TTM_TRACKACTIVATE = 0x0411;

// SetLayeredWindowAttributes flags
export const LWA_COLORKEY = 0x01;
export const LWA_ALPHA = 0x02;

// Common Win32 HRESULTs for dwmapi.dll
export const S_OK = 0x00000000;
export const E_INVALIDARG = 0x80070057;

// dwmapi.dll DWMWINDOWATTRIBUTE values and default colorization
export const DWMWA_NCRENDERING_ENABLED = 1;
export const DWMWA_NCRENDERING_POLICY = 2;
export const DWMWA_TRANSITIONS_FORCEDISABLED = 3;
export const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
export const DWMWA_CLOAKED = 14;
export const DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
export const DWMWA_WINDOW_CORNER_PREFERENCE = 33;
export const DWM_DEFAULT_COLORIZATION_COLOR = 0xff0078d7;

const DWM_MAX_ATTR_BYTES = 256;
const DWM_ATTR_CACHE_LIMIT = 512;

// shell32.dll SHAppBarMessage messages, states, edges, and x86 APPBARDATA offsets
export const ABM_NEW = 0x00000000;
export const ABM_REMOVE = 0x00000001;
export const ABM_QUERYPOS = 0x00000002;
export const ABM_SETPOS = 0x00000003;
export const ABM_GETSTATE = 0x00000004;
export const ABM_GETTASKBARPOS = 0x00000005;
export const ABM_ACTIVATE = 0x00000006;
export const ABM_GETAUTOHIDEBAR = 0x00000007;
export const ABM_SETAUTOHIDEBAR = 0x00000008;
export const ABM_WINDOWPOSCHANGED = 0x00000009;
export const ABM_SETSTATE = 0x0000000a;
export const ABM_GETAUTOHIDEBAREX = 0x0000000b;
export const ABM_SETAUTOHIDEBAREX = 0x0000000c;

export const ABS_AUTOHIDE = 0x00000001;
export const ABS_ALWAYSONTOP = 0x00000002;

export const ABE_LEFT = 0;
export const ABE_TOP = 1;
export const ABE_RIGHT = 2;
export const ABE_BOTTOM = 3;

export const ABD32_CBSIZE = 0x00;
export const ABD32_HWND = 0x04;
export const ABD32_UCALLBACKMESSAGE = 0x08;
export const ABD32_UEDGE = 0x0c;
export const ABD32_RC = 0x10;
export const ABD32_LPARAM = 0x20;
export const ABD32_SIZE = 0x24;

// SystemParametersInfo fast-UI query actions forced to FALSE (0)
export const SPI_GETMENUANIMATION = 0x1002;
export const SPI_GETCOMBOBOXANIMATION = 0x1004;
export const SPI_GETLISTBOXSMOOTHSCROLLING = 0x1006;
export const SPI_GETMENUFADE = 0x1012;
export const SPI_GETSELECTIONFADE = 0x1014;
export const SPI_GETTOOLTIPANIMATION = 0x1016;
export const SPI_GETTOOLTIPFADE = 0x1018;
export const SPI_GETDROPSHADOW = 0x1024;
export const SPI_GETCLIENTAREAANIMATION = 0x1042;

export const SPI_FAST_UI_FALSE_ACTIONS: ReadonlySet<number> = new Set([
	SPI_GETMENUANIMATION,
	SPI_GETCOMBOBOXANIMATION,
	SPI_GETLISTBOXSMOOTHSCROLLING,
	SPI_GETMENUFADE,
	SPI_GETSELECTIONFADE,
	SPI_GETTOOLTIPANIMATION,
	SPI_GETTOOLTIPFADE,
	SPI_GETDROPSHADOW,
	SPI_GETCLIENTAREAANIMATION,
]);

export interface ExplorerHleTelemetry {
	balloonsBlocked: number;
	animateWindowSkipped: number;
	spiAnimationsDisabled: number;
	layeredFadeSnapped: number;
	msimgGradientFillCalls: number;
	msimgAlphaBlendCalls: number;
	msimgTransparentBltCalls: number;
	dwmCompositionQueries: number;
	dwmFrameExtends: number;
	dwmBlurBehindCalls: number;
	dwmWindowAttrGets: number;
	dwmWindowAttrSets: number;
	dwmDefWindowProcCalls: number;
	dwmColorizationQueries: number;
	dwmFlushes: number;
	shAppBarCalls: number;
	shellHookRegistrations: number;
	taskmanWindowSets: number;
	progmanWindowSets: number;
	rustWasmHits: number;
}

export interface ExplorerHlePatchesOptions {
	enabled?: boolean;
	killBalloons?: boolean;
	fastExplorer?: boolean;
	dwmCompositionEnabled?: boolean;
	dwmColorizationColor?: number;
	dwmOpaqueBlend?: boolean;
	log?: (msg: string) => void;
	onGradientFill?: (ctx: GuestHleCallContext) => boolean;
	onAlphaBlend?: (ctx: GuestHleCallContext) => boolean;
	onTransparentBlt?: (ctx: GuestHleCallContext) => boolean;
}

const SHELL32_BALLOON_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['Shell_NotifyIconW', 2],
	['Shell_NotifyIconA', 2],
];

const SHELL32_SPEED_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['SHAppBarMessage', 2],
];

const USER32_BALLOON_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['SendMessageTimeoutW', 7],
	['SendMessageTimeoutA', 7],
	['SendMessageW', 4],
	['SendMessageA', 4],
	['CreateWindowExW', 12],
	['CreateWindowExA', 12],
];

const USER32_SPEED_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['AnimateWindow', 3],
	['SystemParametersInfoW', 4],
	['SystemParametersInfoA', 4],
	['SetLayeredWindowAttributes', 4],
	['RegisterShellHookWindow', 1],
	['SetTaskmanWindow', 1],
	['SetProgmanWindow', 1],
];

const DWMAPI_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['DwmIsCompositionEnabled', 1],
	['DwmExtendFrameIntoClientArea', 2],
	['DwmEnableBlurBehindWindow', 2],
	['DwmGetWindowAttribute', 4],
	['DwmSetWindowAttribute', 4],
	['DwmDefWindowProc', 5],
	['DwmGetColorizationColor', 2],
	['DwmFlush', 0],
];

const MSIMG32_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['GradientFill', 6],
	['AlphaBlend', 11],
	['TransparentBlt', 11],
];

const TOOLTIPS_CLASS_LOWER = 'tooltips_class32';

function pagingOf(cpu: Cpu16): GuestPagingState {
	return { cr0: cpu.mmu.cr0, cr3: BigInt(cpu.mmu.cr3 >>> 0), cr4: cpu.mmu.cr4, longMode: cpu.mmu.eferLma };
}

function u32(space: GuestAddressSpace, va: number): number {
	const b = space.readBytes(BigInt(va >>> 0), 4);
	return b === null ? -1 : (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
}

function readAsciiZ(ctx: GuestHleCallContext, va: number, maxLen: number): string {
	let out = '';
	for (let i = 0; i < maxLen; i++) {
		const c = ctx.readU8((va + i) >>> 0);
		if (c === 0) break;
		out += String.fromCharCode(c);
	}
	return out;
}

function readUtf16Z(ctx: GuestHleCallContext, va: number, maxChars: number): string {
	let out = '';
	for (let i = 0; i < maxChars; i++) {
		const c = ctx.readU16((va + i * 2) >>> 0);
		if (c === 0) break;
		out += String.fromCharCode(c);
	}
	return out;
}

// Clears NIF_INFO/NIF_REALTIME and zeros szInfo, szInfoTitle and dwInfoFlags in guest RAM.
// Probes all written ranges first so a page fault restarts cleanly before any mutation.
function stripNotifyIconBalloonInPlace(ctx: GuestHleCallContext, nidPtr: number, cbSize: number, newFlags: number, wide: boolean): void {
	const hasV2 = wide ? cbSize >= NID_W_V2_SIZE : cbSize >= NID_A_V2_SIZE;
	const szInfoOff = wide ? NID_W_SZINFO : NID_A_SZINFO;
	const szInfoLen = wide ? NID_W_SZINFO_LEN : NID_A_SZINFO_LEN;
	const szTitleOff = wide ? NID_W_SZINFOTITLE : NID_A_SZINFOTITLE;
	const szTitleLen = wide ? NID_W_SZINFOTITLE_LEN : NID_A_SZINFOTITLE_LEN;
	const dwInfoFlagsOff = wide ? NID_W_DWINFOFLAGS : NID_A_DWINFOFLAGS;

	ctx.probe((nidPtr + NID_UFLAGS) >>> 0, 4, true);
	if (hasV2) {
		ctx.probe((nidPtr + szInfoOff) >>> 0, szInfoLen, true);
		ctx.probe((nidPtr + szTitleOff) >>> 0, szTitleLen, true);
		ctx.probe((nidPtr + dwInfoFlagsOff) >>> 0, 4, true);
	}

	ctx.writeU32((nidPtr + NID_UFLAGS) >>> 0, newFlags >>> 0);
	if (hasV2) {
		ctx.fillBytes((nidPtr + szInfoOff) >>> 0, 0, szInfoLen);
		ctx.fillBytes((nidPtr + szTitleOff) >>> 0, 0, szTitleLen);
		ctx.writeU32((nidPtr + dwInfoFlagsOff) >>> 0, 0);
	}
}

// Locates the embedded NOTIFYICONDATA inside a WM_COPYDATA SHELLTRAYDATA buffer.
// Standard Windows SHELLTRAYDATA is: { DWORD dwSignature (0x34753423), DWORD dwMessage, NOTIFYICONDATA nid }.
function parseShellTrayData(
	ctx: GuestHleCallContext,
	lpData: number,
	cbData: number,
): { dwMessage: number; nidPtr: number; cbSize: number; wide: boolean } | null {
	if (lpData === 0 || cbData < 0x20 || cbData > 0x4000) return null;
	const first = ctx.readU32(lpData);
	if (first === SHELLTRAYDATA_SIGNATURE && cbData >= 0x24) {
		const dwMessage = ctx.readU32((lpData + 4) >>> 0);
		const nidPtr = (lpData + 8) >>> 0;
		const cbSize = ctx.readU32(nidPtr);
		if (cbSize >= 0x18 && 8 + cbSize <= cbData) {
			return { dwMessage, nidPtr, cbSize, wide: cbSize >= NID_W_V2_SIZE || cbSize === 0x98 };
		}
		return null;
	}
	// Fallback for callers that omit the 4-byte signature: { DWORD dwMessage, NOTIFYICONDATA nid }
	if (first <= NIM_SETVERSION) {
		const nidPtr = (lpData + 4) >>> 0;
		const cbSize = ctx.readU32(nidPtr);
		if (cbSize >= 0x18 && 4 + cbSize <= cbData) {
			return { dwMessage: first, nidPtr, cbSize, wide: cbSize >= NID_W_V2_SIZE || cbSize === 0x98 };
		}
	}
	return null;
}

export class ExplorerHlePatches {
	readonly telemetry: ExplorerHleTelemetry = {
		balloonsBlocked: 0,
		animateWindowSkipped: 0,
		spiAnimationsDisabled: 0,
		layeredFadeSnapped: 0,
		msimgGradientFillCalls: 0,
		msimgAlphaBlendCalls: 0,
		msimgTransparentBltCalls: 0,
		dwmCompositionQueries: 0,
		dwmFrameExtends: 0,
		dwmBlurBehindCalls: 0,
		dwmWindowAttrGets: 0,
		dwmWindowAttrSets: 0,
		dwmDefWindowProcCalls: 0,
		dwmColorizationQueries: 0,
		dwmFlushes: 0,
		shAppBarCalls: 0,
		shellHookRegistrations: 0,
		taskmanWindowSets: 0,
		progmanWindowSets: 0,
		rustWasmHits: 0,
	};

	readonly shellHookWindows = new Set<number>();
	taskmanWindow = 0;
	progmanWindow = 0;

	private enabled: boolean;
	private readonly killBalloons: boolean;
	private readonly fastExplorer: boolean;
	private readonly dwmCompositionEnabled: boolean;
	private readonly dwmColorizationColor: number;
	private readonly dwmOpaqueBlend: boolean;
	private readonly log: ((msg: string) => void) | null;
	private readonly onGradientFill: ((ctx: GuestHleCallContext) => boolean) | null;
	private readonly onAlphaBlend: ((ctx: GuestHleCallContext) => boolean) | null;
	private readonly onTransparentBlt: ((ctx: GuestHleCallContext) => boolean) | null;

	private readonly mine = new Set<GuestHleTrap>();
	private readonly armedModules = new Map<string, Set<string>>();
	private readonly walked = new Map<string, number>();
	private readonly dwmAttrs = new Map<string, Uint8Array>();
	private hotDwm: HotDwmDesktopManager | null = null;
	private hotShell: HotExplorerShell | null = null;
	private readonly hotDwmWindows = new Set<number>();
	private appBarState = ABS_ALWAYSONTOP;
	private appBarEdge = ABE_BOTTOM;
	private appBarRect: [number, number, number, number] = [0, 728, 1024, 768];
	private gate: 'unknown' | 'on' | 'off' = 'unknown';
	private gateMisses = 0;
	private since = POLL_PENDING;

	constructor(
		private readonly traps: GuestTrapManager,
		private readonly host: GuestHleHostMemory,
		options?: ExplorerHlePatchesOptions,
	) {
		this.enabled = options?.enabled ?? true;
		this.killBalloons = options?.killBalloons ?? true;
		this.fastExplorer = options?.fastExplorer ?? true;
		this.dwmCompositionEnabled = options?.dwmCompositionEnabled ?? false;
		this.dwmColorizationColor = (options?.dwmColorizationColor ?? DWM_DEFAULT_COLORIZATION_COLOR) >>> 0;
		this.dwmOpaqueBlend = options?.dwmOpaqueBlend ?? true;
		this.log = options?.log ?? null;
		this.onGradientFill = options?.onGradientFill ?? null;
		this.onAlphaBlend = options?.onAlphaBlend ?? null;
		this.onTransparentBlt = options?.onTransparentBlt ?? null;
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	setEnabled(on: boolean): void {
		if (on === this.enabled) return;
		this.enabled = on;
		if (!on) this.dropTraps();
	}

	reset(): void {
		this.mine.clear();
		this.armedModules.clear();
		this.walked.clear();
		this.dwmAttrs.clear();
		if (this.hotDwm !== null) {
			this.hotDwm.destroy();
			this.hotDwm = null;
		}
		if (this.hotShell !== null) {
			this.hotShell.destroy();
			this.hotShell = null;
		}
		this.hotDwmWindows.clear();
		this.shellHookWindows.clear();
		this.taskmanWindow = 0;
		this.progmanWindow = 0;
		this.appBarState = ABS_ALWAYSONTOP;
		this.appBarEdge = ABE_BOTTOM;
		this.appBarRect = [0, 728, 1024, 768];
		this.gate = 'unknown';
		this.gateMisses = 0;
		this.since = POLL_PENDING;
	}

	dropTraps(): void {
		if (this.mine.size === 0) return;
		const mine = this.mine;
		this.traps.removeTraps((t) => mine.has(t));
		this.reset();
	}

	summary(): string {
		const active = [...this.mine].filter((t) => t.active).length;
		const t = this.telemetry;
		const dwmTotal =
			t.dwmCompositionQueries +
			t.dwmFrameExtends +
			t.dwmBlurBehindCalls +
			t.dwmWindowAttrGets +
			t.dwmWindowAttrSets +
			t.dwmDefWindowProcCalls +
			t.dwmColorizationQueries +
			t.dwmFlushes;
		return `explorer traps=${active} balloons=${t.balloonsBlocked} anim=${t.animateWindowSkipped} spi=${t.spiAnimationsDisabled} fade=${t.layeredFadeSnapped} dwm=${dwmTotal} appbar=${t.shAppBarCalls} wasm=${t.rustWasmHits}`;
	}

	private getHotDwm(): HotDwmDesktopManager | null {
		if (this.hotDwm !== null) return this.hotDwm;
		const dm = HotDwmDesktopManager.create(HOT_DWM_API_EDITION.Windows7, 1024, 768);
		if (dm === null) return null;
		dm.enableComposition(this.dwmCompositionEnabled ? 1 : 0);
		this.hotDwm = dm;
		return dm;
	}

	private ensureHotDwmWindow(dm: HotDwmDesktopManager, hwnd: number): void {
		const key = hwnd >>> 0;
		if (key === 0 || this.hotDwmWindows.has(key)) return;
		dm.registerWindow(key, 0, 0, 800, 600, 0);
		this.hotDwmWindows.add(key);
	}

	private getHotShell(): HotExplorerShell | null {
		if (this.hotShell !== null) return this.hotShell;
		const shell = HotExplorerShell.create(HOT_EXPLORER_EDITION.WinXpLuna, 1024, 768, 96);
		if (shell === null) return null;
		this.hotShell = shell;
		return shell;
	}

	// ---------------------------------------------------------------------------------------------
	// Discovery and trap installation

	private hasAllCoreModulesArmed(): boolean {
		const hasUser32 = [...this.armedModules.keys()].some((k) => k.startsWith('user32.dll@'));
		const hasShell32 = [...this.armedModules.keys()].some((k) => k.startsWith('shell32.dll@'));
		if (!hasUser32 || !hasShell32) return false;
		for (const pending of this.armedModules.values()) {
			if (pending.size > 0) return false;
		}
		return true;
	}

	poll(cpu: Cpu16, executed: number, allowed: boolean): void {
		if (!this.enabled || !allowed || this.gate === 'off') return;
		this.since += executed;
		const allArmed = this.hasAllCoreModulesArmed();
		if (this.since < (allArmed ? POLL_ARMED : POLL_PENDING)) return;
		if (cpu.cpl !== 3 || cpu.isLongMode64() || ((cpu.mmu.cr0 & 0x80000001) >>> 0) !== 0x80000001) return;
		this.since = 0;

		const space = new GuestAddressSpace(this.host, pagingOf(cpu), 4);
		if (this.mine.size > 0) this.revalidate(space);

		const teb = cpu.segCache[4].base >>> 0;
		const pid = u32(space, teb + TEB_PID);
		const peb = u32(space, teb + TEB_PEB);
		if (pid <= 0 || peb <= 0) return;

		const key = `${pid}:${peb}`;
		const now = Date.now();
		if (allArmed && now - (this.walked.get(key) ?? -Infinity) < RESCAN_MS) return;
		this.walked.set(key, now);
		if (this.walked.size > 512) this.walked.clear();

		const ldr = u32(space, peb + PEB_LDR);
		if (ldr <= 0) return;
		const mods = walkLoadedModuleList(space, BigInt(ldr + LDR_LOAD_ORDER));
		if (this.gate === 'unknown') {
			if (!mods.some((m) => m.name === 'ntdll.dll') || !mods.some((m) => m.name === 'kernel32.dll')) {
				if (++this.gateMisses >= GATE_MAX_MISSES) this.gate = 'off';
				return;
			}
			this.gate = 'on';
		}

		const { installed } = this.installForModules(space, mods);
		for (const trap of installed) {
			this.log?.(`explorer HRT: trapped ${trap.spec.name} at 0x${trap.va.toString(16)}`);
		}
	}

	private revalidate(space: GuestAddressSpace): void {
		const mine = this.mine;
		this.traps.revalidate(
			() => space,
			(t) => mine.has(t) && space.paging.cr3 === t.cr3 && space.translate(t.va) >= 0,
		);
	}

	private wantedExportsFor(moduleName: string): ReadonlyArray<readonly [string, number]> {
		const lower = moduleName.toLowerCase();
		if (lower === 'shell32.dll') {
			const list: Array<readonly [string, number]> = [];
			if (this.killBalloons) list.push(...SHELL32_BALLOON_EXPORTS);
			if (this.fastExplorer) list.push(...SHELL32_SPEED_EXPORTS);
			return list;
		}
		if (lower === 'user32.dll') {
			const list: Array<readonly [string, number]> = [];
			if (this.killBalloons) list.push(...USER32_BALLOON_EXPORTS);
			if (this.fastExplorer) list.push(...USER32_SPEED_EXPORTS);
			return list;
		}
		if (lower === 'dwmapi.dll') return this.fastExplorer ? DWMAPI_EXPORTS : [];
		if (lower === 'msimg32.dll') return this.fastExplorer ? MSIMG32_EXPORTS : [];
		return [];
	}

	installForModules(space: GuestAddressSpace, mods: GuestModule[]): { installed: GuestHleTrap[]; pending: string[] } {
		const installed: GuestHleTrap[] = [];
		const pendingAll: string[] = [];
		for (const mod of mods) {
			const targets = this.wantedExportsFor(mod.name);
			if (targets.length === 0) continue;
			const modKey = `${mod.name.toLowerCase()}@${mod.base.toString(16)}`;
			let pendingSet = this.armedModules.get(modKey);
			if (pendingSet !== undefined && pendingSet.size === 0) continue;
			if (pendingSet === undefined) {
				pendingSet = new Set(targets.map((t) => t[0]));
				this.armedModules.set(modKey, pendingSet);
			}
			for (const [expName] of targets) {
				if (!pendingSet.has(expName)) continue;
				const exp = mod.image.exports.get(expName);
				if (exp === undefined || exp.forwarder) {
					pendingSet.delete(expName);
					continue;
				}
				const sec = sectionForRva(mod.image, exp.rva);
				if (sec === null || (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) === 0) {
					pendingSet.delete(expName);
					continue;
				}
				const va = mod.base + BigInt(exp.rva);
				const pa = space.translate(va);
				if (pa < 0 || space.translate(va + BigInt(TRAP_BYTES - 1)) < 0) {
					pendingAll.push(`${mod.name}!${expName}`);
					continue;
				}
				const existing = this.traps.findByPhys(pa);
				if (existing !== null) {
					this.mine.add(existing);
					pendingSet.delete(expName);
					continue;
				}
				const spec = this.specFor(mod.name, expName);
				if (spec === null) {
					pendingSet.delete(expName);
					continue;
				}
				const trap = this.traps.installTrap(space, va, spec);
				if (trap !== null) {
					this.mine.add(trap);
					installed.push(trap);
				}
				pendingSet.delete(expName);
			}
		}
		return { installed, pending: pendingAll };
	}

	specFor(moduleName: string, exportName: string): GuestHleTrapSpec | null {
		const mod = moduleName.toLowerCase();
		const fullName = `${mod}!${exportName}`;
		const base = (argCount: number, handler: (ctx: GuestHleCallContext) => GuestHleResult): GuestHleTrapSpec => ({
			name: fullName,
			convention: 'stdcall',
			argCount,
			signatures: [''],
			userMode: true,
			mayDecline: true,
			processImage: true,
			handler,
		});

		if (mod === 'shell32.dll') {
			if (exportName === 'Shell_NotifyIconW') return base(2, (ctx) => this.handleShellNotifyIcon(ctx, true));
			if (exportName === 'Shell_NotifyIconA') return base(2, (ctx) => this.handleShellNotifyIcon(ctx, false));
			if (exportName === 'SHAppBarMessage') return base(2, (ctx) => this.handleSHAppBarMessage(ctx));
			return null;
		}
		if (mod === 'user32.dll') {
			switch (exportName) {
				case 'SendMessageTimeoutW':
					return base(7, (ctx) => this.handleSendMessage(ctx, true));
				case 'SendMessageTimeoutA':
					return base(7, (ctx) => this.handleSendMessage(ctx, true));
				case 'SendMessageW':
					return base(4, (ctx) => this.handleSendMessage(ctx, false));
				case 'SendMessageA':
					return base(4, (ctx) => this.handleSendMessage(ctx, false));
				case 'CreateWindowExW':
					return base(12, (ctx) => this.handleCreateWindowEx(ctx, true));
				case 'CreateWindowExA':
					return base(12, (ctx) => this.handleCreateWindowEx(ctx, false));
				case 'AnimateWindow':
					return base(3, (ctx) => this.handleAnimateWindow(ctx));
				case 'SystemParametersInfoW':
				case 'SystemParametersInfoA':
					return base(4, (ctx) => this.handleSystemParametersInfo(ctx));
				case 'SetLayeredWindowAttributes':
					return base(4, (ctx) => this.handleSetLayeredWindowAttributes(ctx));
				case 'RegisterShellHookWindow':
					return base(1, (ctx) => this.handleRegisterShellHookWindow(ctx));
				case 'SetTaskmanWindow':
					return base(1, (ctx) => this.handleSetTaskmanWindow(ctx));
				case 'SetProgmanWindow':
					return base(1, (ctx) => this.handleSetProgmanWindow(ctx));
				default:
					return null;
			}
		}
		if (mod === 'dwmapi.dll') {
			switch (exportName) {
				case 'DwmIsCompositionEnabled':
					return base(1, (ctx) => this.handleDwmIsCompositionEnabled(ctx));
				case 'DwmExtendFrameIntoClientArea':
					return base(2, (ctx) => this.handleDwmExtendFrameIntoClientArea(ctx));
				case 'DwmEnableBlurBehindWindow':
					return base(2, (ctx) => this.handleDwmEnableBlurBehindWindow(ctx));
				case 'DwmGetWindowAttribute':
					return base(4, (ctx) => this.handleDwmGetWindowAttribute(ctx));
				case 'DwmSetWindowAttribute':
					return base(4, (ctx) => this.handleDwmSetWindowAttribute(ctx));
				case 'DwmDefWindowProc':
					return base(5, (ctx) => this.handleDwmDefWindowProc(ctx));
				case 'DwmGetColorizationColor':
					return base(2, (ctx) => this.handleDwmGetColorizationColor(ctx));
				case 'DwmFlush':
					return base(0, (ctx) => this.handleDwmFlush(ctx));
				default:
					return null;
			}
		}
		if (mod === 'msimg32.dll') {
			switch (exportName) {
				case 'GradientFill':
					return base(6, (ctx) => this.handleGradientFill(ctx));
				case 'AlphaBlend':
					return base(11, (ctx) => this.handleAlphaBlend(ctx));
				case 'TransparentBlt':
					return base(11, (ctx) => this.handleTransparentBlt(ctx));
				default:
					return null;
			}
		}
		return null;
	}

	// ---------------------------------------------------------------------------------------------
	// Taskbar balloon killer handlers

	private handleShellNotifyIcon(ctx: GuestHleCallContext, wide: boolean): GuestHleResult {
		if (!this.killBalloons) return 'decline';
		const dwMessage = ctx.argU32(0);
		const lpData = ctx.argU32(1);
		if (lpData === 0) return 'decline';

		const cbSize = ctx.readU32(lpData + NID_CBSIZE);
		if (cbSize < 0x18) return 'decline';
		const hwnd = ctx.readU32((lpData + NID_HWND) >>> 0);
		const uid = ctx.readU32((lpData + NID_UID) >>> 0);
		const uFlags = ctx.readU32((lpData + NID_UFLAGS) >>> 0);

		const shell = this.getHotShell();
		if (shell !== null) {
			const hotRes = shell.notifyIcon({
				message: dwMessage,
				ownerHwnd: hwnd,
				uid,
				flags: uFlags,
			});
			if (hotRes !== null) {
				this.telemetry.rustWasmHits++;
			}
		}

		if ((uFlags & NIF_BALLOON_MASK) === 0) return 'decline';

		const newFlags = (uFlags & ~NIF_BALLOON_MASK) >>> 0;
		if (dwMessage === NIM_MODIFY && newFlags === 0) {
			this.telemetry.balloonsBlocked++;
			ctx.ret(1);
			return 'return';
		}

		stripNotifyIconBalloonInPlace(ctx, lpData, cbSize, newFlags, wide);
		this.telemetry.balloonsBlocked++;
		return 'decline';
	}

	private handleSendMessage(ctx: GuestHleCallContext, isTimeout: boolean): GuestHleResult {
		if (!this.killBalloons) return 'decline';
		const msg = ctx.argU32(1);

		// Suppress TTM_TRACKACTIVATE (wParam != 0) on pre-existing balloon tooltip windows
		if (msg === TTM_TRACKACTIVATE) {
			const bActivate = ctx.argU32(2);
			if (bActivate !== 0) {
				if (isTimeout) {
					const lpdwResult = ctx.argU32(6);
					if (lpdwResult !== 0) {
						ctx.probe(lpdwResult, 4, true);
						ctx.writeU32(lpdwResult, 0);
					}
					this.telemetry.balloonsBlocked++;
					ctx.ret(1);
					return 'return';
				}
				this.telemetry.balloonsBlocked++;
				ctx.ret(0);
				return 'return';
			}
			return 'decline';
		}

		if (msg !== WM_COPYDATA) return 'decline';
		const lParam = ctx.argU32(3);
		if (lParam === 0) return 'decline';

		const dwData = ctx.readU32(lParam);
		if (dwData !== SHELLTRAYDATA_DWDATA) return 'decline';
		const cbData = ctx.readU32((lParam + 4) >>> 0);
		const lpData = ctx.readU32((lParam + 8) >>> 0);

		const tray = parseShellTrayData(ctx, lpData, cbData);
		if (tray === null) return 'decline';

		const uFlags = ctx.readU32((tray.nidPtr + NID_UFLAGS) >>> 0);
		if ((uFlags & NIF_BALLOON_MASK) === 0) return 'decline';

		const newFlags = (uFlags & ~NIF_BALLOON_MASK) >>> 0;
		if (tray.dwMessage === NIM_MODIFY && newFlags === 0) {
			if (isTimeout) {
				const lpdwResult = ctx.argU32(6);
				if (lpdwResult !== 0) {
					ctx.probe(lpdwResult, 4, true);
					ctx.writeU32(lpdwResult, 1);
				}
			}
			this.telemetry.balloonsBlocked++;
			ctx.ret(1);
			return 'return';
		}

		stripNotifyIconBalloonInPlace(ctx, tray.nidPtr, tray.cbSize, newFlags, tray.wide);
		this.telemetry.balloonsBlocked++;
		return 'decline';
	}

	private handleCreateWindowEx(ctx: GuestHleCallContext, wide: boolean): GuestHleResult {
		if (!this.killBalloons) return 'decline';
		const dwStyle = ctx.argU32(3);
		if ((dwStyle & TTS_BALLOON) === 0) return 'decline';
		const lpClassName = ctx.argU32(1);
		// Skip integer atoms (high 16 bits zero)
		if ((lpClassName >>> 16) === 0) return 'decline';

		const className = wide
			? readUtf16Z(ctx, lpClassName, TOOLTIPS_CLASS_LOWER.length + 2)
			: readAsciiZ(ctx, lpClassName, TOOLTIPS_CLASS_LOWER.length + 2);
		if (className.toLowerCase() !== TOOLTIPS_CLASS_LOWER) return 'decline';

		this.telemetry.balloonsBlocked++;
		ctx.ret(0);
		return 'return';
	}

	// ---------------------------------------------------------------------------------------------
	// Explorer hot-path speed handlers

	private handleAnimateWindow(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const hwnd = ctx.argU32(0);
		if (hwnd === 0) {
			ctx.ret(0);
			return 'return';
		}
		this.telemetry.animateWindowSkipped++;
		ctx.ret(1);
		return 'return';
	}

	private handleSystemParametersInfo(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const uiAction = ctx.argU32(0);
		if (!SPI_FAST_UI_FALSE_ACTIONS.has(uiAction)) return 'decline';
		const pvParam = ctx.argU32(2);
		if (pvParam === 0) return 'decline';

		ctx.probe(pvParam, 4, true);
		ctx.writeU32(pvParam, 0);
		this.telemetry.spiAnimationsDisabled++;
		ctx.ret(1);
		return 'return';
	}

	private handleSetLayeredWindowAttributes(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const dwFlags = ctx.argU32(3);
		if ((dwFlags & LWA_ALPHA) === 0) return 'decline';
		const alpha = ctx.argU32(2) & 0xff;
		if (alpha > 0 && alpha < 255) {
			ctx.setStackArgU32(2, 0xff);
			this.telemetry.layeredFadeSnapped++;
		}
		return 'decline';
	}

	private handleGradientFill(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		this.telemetry.msimgGradientFillCalls++;
		const nVertex = ctx.argU32(2);
		const nMesh = ctx.argU32(4);
		if (nVertex === 0 || nMesh === 0) {
			ctx.ret(1);
			return 'return';
		}
		if (this.onGradientFill !== null && this.onGradientFill(ctx)) {
			ctx.ret(1);
			return 'return';
		}
		return 'decline';
	}

	private handleAlphaBlend(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		this.telemetry.msimgAlphaBlendCalls++;
		const wDest = ctx.argU32(3);
		const hDest = ctx.argU32(4);
		const blendFn = ctx.argU32(10);
		// BLENDFUNCTION: byte 0 = BlendOp, byte 1 = BlendFlags, byte 2 = SourceConstantAlpha, byte 3 = AlphaFormat
		const srcConstAlpha = (blendFn >>> 16) & 0xff;
		const alphaFormat = (blendFn >>> 24) & 0xff;
		if (wDest === 0 || hDest === 0 || (srcConstAlpha === 0 && alphaFormat === 0)) {
			ctx.ret(1);
			return 'return';
		}
		if (this.onAlphaBlend !== null && this.onAlphaBlend(ctx)) {
			ctx.ret(1);
			return 'return';
		}
		return 'decline';
	}

	private handleTransparentBlt(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		this.telemetry.msimgTransparentBltCalls++;
		const wDest = ctx.argU32(3);
		const hDest = ctx.argU32(4);
		if (wDest === 0 || hDest === 0) {
			ctx.ret(1);
			return 'return';
		}
		if (this.onTransparentBlt !== null && this.onTransparentBlt(ctx)) {
			ctx.ret(1);
			return 'return';
		}
		return 'decline';
	}

	// ---------------------------------------------------------------------------------------------
	// Explorer shell32 / user32 shell-hook and appbar handlers

	private handleSHAppBarMessage(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const dwMessage = ctx.argU32(0);
		const pData = ctx.argU32(1);
		if (pData === 0) {
			this.telemetry.shAppBarCalls++;
			ctx.ret(0);
			return 'return';
		}
		if (dwMessage > ABM_SETAUTOHIDEBAREX) {
			return 'decline';
		}

		const shell = this.getHotShell();
		if (shell !== null) {
			const cbSize = ctx.readU32((pData + ABD32_CBSIZE) >>> 0);
			const hwnd = ctx.readU32((pData + ABD32_HWND) >>> 0);
			const callbackMessage = ctx.readU32((pData + ABD32_UCALLBACKMESSAGE) >>> 0);
			const edge = ctx.readU32((pData + ABD32_UEDGE) >>> 0);
			const rect = {
				left: ctx.readU32((pData + ABD32_RC + 0) >>> 0) | 0,
				top: ctx.readU32((pData + ABD32_RC + 4) >>> 0) | 0,
				right: ctx.readU32((pData + ABD32_RC + 8) >>> 0) | 0,
				bottom: ctx.readU32((pData + ABD32_RC + 12) >>> 0) | 0,
			};
			const lparam = cbSize >= ABD32_SIZE ? ctx.readU32((pData + ABD32_LPARAM) >>> 0) | 0 : 0;
			const res = shell.appBarMessage(dwMessage, hwnd, edge, rect, callbackMessage, lparam);
			if (res !== null) {
				this.telemetry.rustWasmHits++;
				if (dwMessage === ABM_GETTASKBARPOS) {
					ctx.probe((pData + ABD32_UEDGE) >>> 0, 20, true);
					ctx.writeU32((pData + ABD32_UEDGE) >>> 0, this.appBarEdge >>> 0);
					ctx.writeU32((pData + ABD32_RC + 0) >>> 0, res.rect.left >>> 0);
					ctx.writeU32((pData + ABD32_RC + 4) >>> 0, res.rect.top >>> 0);
					ctx.writeU32((pData + ABD32_RC + 8) >>> 0, res.rect.right >>> 0);
					ctx.writeU32((pData + ABD32_RC + 12) >>> 0, res.rect.bottom >>> 0);
				} else if (dwMessage === ABM_QUERYPOS || dwMessage === ABM_SETPOS) {
					ctx.probe((pData + ABD32_RC) >>> 0, 16, true);
					ctx.writeU32((pData + ABD32_RC + 0) >>> 0, res.rect.left >>> 0);
					ctx.writeU32((pData + ABD32_RC + 4) >>> 0, res.rect.top >>> 0);
					ctx.writeU32((pData + ABD32_RC + 8) >>> 0, res.rect.right >>> 0);
					ctx.writeU32((pData + ABD32_RC + 12) >>> 0, res.rect.bottom >>> 0);
					if (dwMessage === ABM_SETPOS && edge <= ABE_BOTTOM) {
						this.appBarEdge = edge;
					}
				} else if (dwMessage === ABM_SETSTATE && cbSize >= ABD32_SIZE) {
					this.appBarState = (lparam >>> 0) & (ABS_AUTOHIDE | ABS_ALWAYSONTOP);
				}
				this.telemetry.shAppBarCalls++;
				ctx.ret(res.result >>> 0);
				return 'return';
			}
		}

		switch (dwMessage) {
			case ABM_GETSTATE:
				this.telemetry.shAppBarCalls++;
				ctx.ret(this.appBarState >>> 0);
				return 'return';

			case ABM_GETAUTOHIDEBAR:
			case ABM_GETAUTOHIDEBAREX:
				this.telemetry.shAppBarCalls++;
				ctx.ret(0);
				return 'return';

			case ABM_GETTASKBARPOS:
				ctx.probe((pData + ABD32_UEDGE) >>> 0, 20, true);
				ctx.writeU32((pData + ABD32_UEDGE) >>> 0, this.appBarEdge >>> 0);
				ctx.writeU32((pData + ABD32_RC + 0) >>> 0, this.appBarRect[0] >>> 0);
				ctx.writeU32((pData + ABD32_RC + 4) >>> 0, this.appBarRect[1] >>> 0);
				ctx.writeU32((pData + ABD32_RC + 8) >>> 0, this.appBarRect[2] >>> 0);
				ctx.writeU32((pData + ABD32_RC + 12) >>> 0, this.appBarRect[3] >>> 0);
				this.telemetry.shAppBarCalls++;
				ctx.ret(1);
				return 'return';

			case ABM_SETSTATE: {
				const cbSize = ctx.readU32((pData + ABD32_CBSIZE) >>> 0);
				if (cbSize >= ABD32_SIZE) {
					this.appBarState = ctx.readU32((pData + ABD32_LPARAM) >>> 0) & (ABS_AUTOHIDE | ABS_ALWAYSONTOP);
				}
				this.telemetry.shAppBarCalls++;
				ctx.ret(1);
				return 'return';
			}

			case ABM_SETPOS: {
				const edge = ctx.readU32((pData + ABD32_UEDGE) >>> 0);
				const left = ctx.readU32((pData + ABD32_RC + 0) >>> 0) | 0;
				const top = ctx.readU32((pData + ABD32_RC + 4) >>> 0) | 0;
				const right = ctx.readU32((pData + ABD32_RC + 8) >>> 0) | 0;
				const bottom = ctx.readU32((pData + ABD32_RC + 12) >>> 0) | 0;
				if (edge <= ABE_BOTTOM) this.appBarEdge = edge;
				if (right > left && bottom > top) {
					this.appBarRect = [left, top, right, bottom];
				}
				this.telemetry.shAppBarCalls++;
				ctx.ret(1);
				return 'return';
			}

			case ABM_NEW:
			case ABM_REMOVE:
			case ABM_QUERYPOS:
			case ABM_ACTIVATE:
			case ABM_SETAUTOHIDEBAR:
			case ABM_WINDOWPOSCHANGED:
			case ABM_SETAUTOHIDEBAREX:
				this.telemetry.shAppBarCalls++;
				ctx.ret(1);
				return 'return';

			default:
				return 'decline';
		}
	}

	private handleRegisterShellHookWindow(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const hwnd = ctx.argU32(0);
		if (hwnd === 0) {
			ctx.ret(0);
			return 'return';
		}
		this.shellHookWindows.add(hwnd);
		this.telemetry.shellHookRegistrations++;
		ctx.ret(1);
		return 'return';
	}

	private handleSetTaskmanWindow(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		this.taskmanWindow = ctx.argU32(0);
		this.telemetry.taskmanWindowSets++;
		ctx.ret(1);
		return 'return';
	}

	private handleSetProgmanWindow(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		this.progmanWindow = ctx.argU32(0);
		this.telemetry.progmanWindowSets++;
		ctx.ret(1);
		return 'return';
	}

	// ---------------------------------------------------------------------------------------------
	// dwmapi.dll fast-path handlers

	private handleDwmIsCompositionEnabled(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const pfEnabled = ctx.argU32(0);
		if (pfEnabled === 0) {
			ctx.ret(E_INVALIDARG);
			return 'return';
		}
		ctx.probe(pfEnabled, 4, true);
		const dm = this.getHotDwm();
		if (dm !== null) {
			const enabled = dm.isCompositionEnabled();
			if (enabled !== null) {
				this.telemetry.rustWasmHits++;
				ctx.writeU32(pfEnabled, enabled ? 1 : 0);
				this.telemetry.dwmCompositionQueries++;
				ctx.ret(S_OK);
				return 'return';
			}
		}
		ctx.writeU32(pfEnabled, this.dwmCompositionEnabled ? 1 : 0);
		this.telemetry.dwmCompositionQueries++;
		ctx.ret(S_OK);
		return 'return';
	}

	private handleDwmExtendFrameIntoClientArea(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const hwnd = ctx.argU32(0);
		const pMarInset = ctx.argU32(1);
		if (hwnd === 0 || pMarInset === 0) {
			ctx.ret(E_INVALIDARG);
			return 'return';
		}
		const dm = this.getHotDwm();
		if (dm !== null) {
			const left = ctx.readU32(pMarInset) | 0;
			const right = ctx.readU32((pMarInset + 4) >>> 0) | 0;
			const top = ctx.readU32((pMarInset + 8) >>> 0) | 0;
			const bottom = ctx.readU32((pMarInset + 12) >>> 0) | 0;
			this.ensureHotDwmWindow(dm, hwnd);
			const hr = dm.extendFrameIntoClientArea(hwnd, left, right, top, bottom);
			if (hr !== null) {
				this.telemetry.rustWasmHits++;
				this.telemetry.dwmFrameExtends++;
				ctx.ret(this.dwmCompositionEnabled ? (hr >>> 0) : S_OK);
				return 'return';
			}
		}
		this.telemetry.dwmFrameExtends++;
		ctx.ret(S_OK);
		return 'return';
	}

	private handleDwmEnableBlurBehindWindow(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const hwnd = ctx.argU32(0);
		const pBlurBehind = ctx.argU32(1);
		if (hwnd === 0 || pBlurBehind === 0) {
			ctx.ret(E_INVALIDARG);
			return 'return';
		}
		this.telemetry.dwmBlurBehindCalls++;
		ctx.ret(S_OK);
		return 'return';
	}

	private handleDwmSetWindowAttribute(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const hwnd = ctx.argU32(0);
		const dwAttribute = ctx.argU32(1);
		const pvAttribute = ctx.argU32(2);
		const cbAttribute = ctx.argU32(3);
		if (hwnd === 0 || pvAttribute === 0 || cbAttribute === 0 || cbAttribute > DWM_MAX_ATTR_BYTES) {
			ctx.ret(E_INVALIDARG);
			return 'return';
		}
		const raw = ctx.readBytes(pvAttribute, cbAttribute);
		if (this.dwmAttrs.size >= DWM_ATTR_CACHE_LIMIT) {
			this.dwmAttrs.clear();
		}
		this.dwmAttrs.set(`${hwnd >>> 0}:${dwAttribute >>> 0}`, raw);
		const dm = this.getHotDwm();
		if (dm !== null && cbAttribute === 4) {
			const valU32 = (raw[0] | (raw[1] << 8) | (raw[2] << 16) | (raw[3] << 24)) >>> 0;
			this.ensureHotDwmWindow(dm, hwnd);
			const hr = dm.setWindowAttribute(hwnd, dwAttribute, valU32, HOT_DWM_ATTR_KIND.U32);
			if (hr !== null) {
				this.telemetry.rustWasmHits++;
			}
		}
		this.telemetry.dwmWindowAttrSets++;
		ctx.ret(S_OK);
		return 'return';
	}

	private handleDwmGetWindowAttribute(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const hwnd = ctx.argU32(0);
		const dwAttribute = ctx.argU32(1);
		const pvAttribute = ctx.argU32(2);
		const cbAttribute = ctx.argU32(3);
		if (hwnd === 0 || pvAttribute === 0 || cbAttribute === 0 || cbAttribute > DWM_MAX_ATTR_BYTES) {
			ctx.ret(E_INVALIDARG);
			return 'return';
		}
		const dm = this.getHotDwm();
		if (dm !== null) {
			this.ensureHotDwmWindow(dm, hwnd);
			const res = dm.getWindowAttribute(hwnd, dwAttribute);
			if (res !== null) {
				this.telemetry.rustWasmHits++;
				if (res.hr === 0 && res.attr !== null) {
					if (res.attr.kind === 'rect' && cbAttribute >= 16) {
						ctx.probe(pvAttribute, cbAttribute, true);
						ctx.fillBytes(pvAttribute, 0, cbAttribute);
						ctx.writeU32(pvAttribute, res.attr.value.left >>> 0);
						ctx.writeU32((pvAttribute + 4) >>> 0, res.attr.value.top >>> 0);
						ctx.writeU32((pvAttribute + 8) >>> 0, res.attr.value.right >>> 0);
						ctx.writeU32((pvAttribute + 12) >>> 0, res.attr.value.bottom >>> 0);
						this.telemetry.dwmWindowAttrGets++;
						ctx.ret(S_OK);
						return 'return';
					}
					if (
						(res.attr.kind === 'bool' || res.attr.kind === 'u32' || res.attr.kind === 'color') &&
						cbAttribute >= 4
					) {
						const outVal = res.attr.kind === 'bool' ? (res.attr.value ? 1 : 0) : (res.attr.value >>> 0);
						ctx.probe(pvAttribute, cbAttribute, true);
						ctx.fillBytes(pvAttribute, 0, cbAttribute);
						ctx.writeU32(pvAttribute, outVal);
						this.telemetry.dwmWindowAttrGets++;
						ctx.ret(S_OK);
						return 'return';
					}
				}
			}
		}
		const cached = this.dwmAttrs.get(`${hwnd >>> 0}:${dwAttribute >>> 0}`);
		if (cached !== undefined && cached.length === cbAttribute) {
			ctx.writeBytes(pvAttribute, cached);
		} else if (dwAttribute === DWMWA_NCRENDERING_ENABLED && cbAttribute >= 4) {
			ctx.probe(pvAttribute, cbAttribute, true);
			ctx.fillBytes(pvAttribute, 0, cbAttribute);
			ctx.writeU32(pvAttribute, this.dwmCompositionEnabled ? 1 : 0);
		} else {
			ctx.probe(pvAttribute, cbAttribute, true);
			ctx.fillBytes(pvAttribute, 0, cbAttribute);
		}
		this.telemetry.dwmWindowAttrGets++;
		ctx.ret(S_OK);
		return 'return';
	}

	private handleDwmDefWindowProc(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const hwnd = ctx.argU32(0);
		const msg = ctx.argU32(1);
		const wparam = ctx.argU32(2);
		const lparam = ctx.argU32(3) | 0;
		const plResult = ctx.argU32(4);
		const dm = this.getHotDwm();
		if (dm !== null) {
			if (hwnd !== 0) {
				this.ensureHotDwmWindow(dm, hwnd);
			}
			const res = dm.defWindowProc(hwnd, msg, wparam, lparam);
			if (res !== null) {
				this.telemetry.rustWasmHits++;
				if (res.handled && plResult !== 0) {
					ctx.probe(plResult, 4, true);
					ctx.writeU32(plResult, res.lresult >>> 0);
				}
				this.telemetry.dwmDefWindowProcCalls++;
				ctx.ret(res.handled ? 1 : 0);
				return 'return';
			}
		}
		this.telemetry.dwmDefWindowProcCalls++;
		ctx.ret(0);
		return 'return';
	}

	private handleDwmGetColorizationColor(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		const pcrColorization = ctx.argU32(0);
		const pfOpaqueBlend = ctx.argU32(1);
		if (pcrColorization === 0 || pfOpaqueBlend === 0) {
			ctx.ret(E_INVALIDARG);
			return 'return';
		}
		ctx.probe(pcrColorization, 4, true);
		ctx.probe(pfOpaqueBlend, 4, true);
		ctx.writeU32(pcrColorization, this.dwmColorizationColor);
		ctx.writeU32(pfOpaqueBlend, this.dwmOpaqueBlend ? 1 : 0);
		this.telemetry.dwmColorizationQueries++;
		ctx.ret(S_OK);
		return 'return';
	}

	private handleDwmFlush(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.fastExplorer) return 'decline';
		this.telemetry.dwmFlushes++;
		ctx.ret(S_OK);
		return 'return';
	}
}
