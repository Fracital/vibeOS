// Live user-mode HLE patches for Windows Explorer and shell notifications (Windows 2000, XP, 7, 10).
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
}

export interface ExplorerHlePatchesOptions {
	enabled?: boolean;
	killBalloons?: boolean;
	fastExplorer?: boolean;
	log?: (msg: string) => void;
	onGradientFill?: (ctx: GuestHleCallContext) => boolean;
	onAlphaBlend?: (ctx: GuestHleCallContext) => boolean;
	onTransparentBlt?: (ctx: GuestHleCallContext) => boolean;
}

const SHELL32_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['Shell_NotifyIconW', 2],
	['Shell_NotifyIconA', 2],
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
	};

	private enabled: boolean;
	private readonly killBalloons: boolean;
	private readonly fastExplorer: boolean;
	private readonly log: ((msg: string) => void) | null;
	private readonly onGradientFill: ((ctx: GuestHleCallContext) => boolean) | null;
	private readonly onAlphaBlend: ((ctx: GuestHleCallContext) => boolean) | null;
	private readonly onTransparentBlt: ((ctx: GuestHleCallContext) => boolean) | null;

	private readonly mine = new Set<GuestHleTrap>();
	private readonly armedModules = new Map<string, Set<string>>();
	private readonly walked = new Map<string, number>();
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
		return `explorer traps=${active} balloons=${t.balloonsBlocked} anim=${t.animateWindowSkipped} spi=${t.spiAnimationsDisabled} fade=${t.layeredFadeSnapped}`;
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
			this.log?.(`explorer HLE: trapped ${trap.spec.name} at 0x${trap.va.toString(16)}`);
		}
	}

	private revalidate(space: GuestAddressSpace): void {
		const mine = this.mine;
		this.traps.revalidate(
			() => space,
			(t) => mine.has(t) && space.translate(t.va) >= 0,
		);
	}

	private wantedExportsFor(moduleName: string): ReadonlyArray<readonly [string, number]> {
		const lower = moduleName.toLowerCase();
		if (lower === 'shell32.dll') return this.killBalloons ? SHELL32_EXPORTS : [];
		if (lower === 'user32.dll') {
			const list: Array<readonly [string, number]> = [];
			if (this.killBalloons) list.push(...USER32_BALLOON_EXPORTS);
			if (this.fastExplorer) list.push(...USER32_SPEED_EXPORTS);
			return list;
		}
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
		const uFlags = ctx.readU32((lpData + NID_UFLAGS) >>> 0);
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
}
