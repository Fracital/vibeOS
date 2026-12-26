// 16-bit Windows (Win16) Protected-Mode Memory Manager and KERNEL/USER/GDI HLE bridge.
// Runs real Windows 1.0/2.0/3.0/3.1 NE executables on Cpu16 + DosMemory and bridges
// GDI drawing and window trees directly into vibeOS's GdiSubsystem and Win32HtmlRenderer.

import {
	Cpu16,
	FLAG_CF,
	SREG_CS,
	SREG_DS,
	SREG_ES,
	SREG_SS,
} from '../../dos/cpu16';
import { DosMemory } from '../../dos/memory';
import { CR0_ET, CR0_PE } from '../../dos/mmu';
import { GATE_INT_16 } from '../../dos/pmode';
import {
	GdiEngine,
	OPAQUE,
	SRCCOPY,
	TRANSPARENT,
	WHITE_BRUSH,
	createSurface,
	type GdiSurface,
} from '../x86hle/gdi';
import type {
	Win32MenuItemSnapshot,
	Win32MenuSnapshot,
	Win32MessageBoxEvent,
	Win32WindowSnapshot,
	Win32WindowTreeSnapshot,
} from '../x86hle/win32Hle';
import type { GuestMemory } from '../x86hle/memory';
import {
	NeRelocSourceType,
	NeRelocTargetType,
	NeResourceTypeId,
	findNeResource,
	loadNeStringResource,
	parseNeAcceleratorResource,
	parseNeDialogResource,
	parseNeMenuResource,
	type NeAcceleratorEntry,
	type NeDialogTemplate,
	type NeFarAddress,
	type NeImage,
	type NeMenuItemTemplate,
} from './neLoader';
import {
	WIN31_DRIVERS_IN_CAP,
	WIN31_DRIVERS_OUT_CAP,
	getWin31DriversWasmExports,
	isWin31DriversWasmEnabled,
} from '../win31/wasmWin31DriversLoader';
import {
	getWin31WasmExports,
	isWin31WasmEnabled,
} from '../win31/wasmWin31Loader';
import {
	getWin16WasmExports,
	isWin16WasmEnabled,
} from './wasmWin16Loader';
import { win16ApiByName, win16ApiByOrdinal } from './win16ApiTable';

// Win16 protected-mode memory layout in DosMemory (4+ MiB flat RAM).
const GDT_BASE = 0x0000_1000;
const GDT_LIMIT = 0x00ff;
const IDT_BASE = 0x0000_2000;
const IDT_LIMIT = 0x07ff;
const LDT_BASE = 0x0000_4000;
const LDT_MAX_ENTRIES = 2048;
const LDT_LIMIT = LDT_MAX_ENTRIES * 8 - 1;
const THUNK_PHYS_BASE = 0x0001_0000;
const HEAP_PHYS_BASE = 0x0002_0000;

// GDT selectors
const GDT_LDT_SEL = 0x0018;

// Synthetic thunk code segment offsets (inside LDT entry #1 -> selector 0x000C)
export const WIN16_THUNK_SEL = (1 << 3) | 4; // 0x000C (LDT index 1, TI=1, RPL=0)
export const WIN16_EXIT_SENTINEL_OFF = 0x0000;
export const WIN16_CALLBACK_RET_OFF = 0x0004;
export const WIN16_INT_TRAP_OFF = 0x0008;
const WIN16_API_THUNK_BASE_OFF = 0x0010;
const WIN16_API_THUNK_STRIDE = 4; // FE 38 01 CB
const WIN16_PROC_INST_BASE_OFF = 0x8000;
const WIN16_PROC_INST_STRIDE = 8; // B8 xx xx EA oo oo ss ss

// DOSBox callback IDs registered on DosMemory
export const CB_WIN16_API = 1;
export const CB_WIN16_CALLBACK_RET = 2;
export const CB_WIN16_INT_TRAP = 3;
export const CB_WIN16_EXIT = 4;

// Standard Win16 constants
const AHSHIFT = 3;
const AHINCR = 8;
const WINFLAGS_31 = 0x0413; // WF_PMODE | WF_CPU386 | WF_STANDARD | WF_80x87

// Win16 window messages (same numeric values as Win32 for core messages)
export const WM16_NULL = 0x0000;
export const WM16_CREATE = 0x0001;
export const WM16_DESTROY = 0x0002;
export const WM16_MOVE = 0x0003;
export const WM16_SIZE = 0x0005;
export const WM16_ACTIVATE = 0x0006;
export const WM16_SETFOCUS = 0x0007;
export const WM16_KILLFOCUS = 0x0008;
export const WM16_ENABLE = 0x000a;
export const WM16_SETREDRAW = 0x000b;
export const WM16_SETTEXT = 0x000c;
export const WM16_GETTEXT = 0x000d;
export const WM16_GETTEXTLENGTH = 0x000e;
export const WM16_PAINT = 0x000f;
export const WM16_CLOSE = 0x0010;
export const WM16_QUERYENDSESSION = 0x0011;
export const WM16_QUIT = 0x0012;
export const WM16_ERASEBKGND = 0x0014;
export const WM16_SYSCOLORCHANGE = 0x0015;
export const WM16_SHOWWINDOW = 0x0018;
export const WM16_SETCURSOR = 0x0020;
export const WM16_GETMINMAXINFO = 0x0024;
export const WM16_SETFONT = 0x0030;
export const WM16_GETFONT = 0x0031;
export const WM16_NCCREATE = 0x0081;
export const WM16_NCDESTROY = 0x0082;
export const WM16_NCCALCSIZE = 0x0083;
export const WM16_NCHITTEST = 0x0084;
export const WM16_NCPAINT = 0x0085;
export const WM16_NCACTIVATE = 0x0086;
export const WM16_KEYDOWN = 0x0100;
export const WM16_KEYUP = 0x0101;
export const WM16_CHAR = 0x0102;
export const WM16_SYSKEYDOWN = 0x0104;
export const WM16_SYSKEYUP = 0x0105;
export const WM16_SYSCHAR = 0x0106;
export const WM16_INITDIALOG = 0x0110;
export const WM16_COMMAND = 0x0111;
export const WM16_SYSCOMMAND = 0x0112;
export const WM16_TIMER = 0x0113;
export const WM16_HSCROLL = 0x0114;
export const WM16_VSCROLL = 0x0115;
export const WM16_INITMENU = 0x0116;
export const WM16_INITMENUPOPUP = 0x0117;
export const WM16_MOUSEMOVE = 0x0200;
export const WM16_LBUTTONDOWN = 0x0201;
export const WM16_LBUTTONUP = 0x0202;
export const WM16_LBUTTONDBLCLK = 0x0203;
export const WM16_RBUTTONDOWN = 0x0204;
export const WM16_RBUTTONUP = 0x0205;
export const WM16_MBUTTONDOWN = 0x0207;
export const WM16_MBUTTONUP = 0x0208;

// Standard Win16 Edit control messages (Win16 uses 0x0400 + offset, NOT Win32 0x00B0!)
const EM16_GETSEL = 0x0400;
const EM16_SETSEL = 0x0401;
const EM16_GETRECT = 0x0402;
const EM16_SETRECT = 0x0403;
const EM16_SETRECTNP = 0x0404;
const EM16_LINESCROLL = 0x0406;
const EM16_GETMODIFY = 0x0408;
const EM16_SETMODIFY = 0x0409;
const EM16_GETLINECOUNT = 0x040a;
const EM16_LINEINDEX = 0x040b;
const EM16_SETHANDLE = 0x040c;
const EM16_GETHANDLE = 0x040d;
const EM16_LINELENGTH = 0x0411;
const EM16_REPLACESEL = 0x0412;
const EM16_GETLINE = 0x0414;
const EM16_LIMITTEXT = 0x0415;
const EM16_CANUNDO = 0x0416;
const EM16_UNDO = 0x0417;
const EM16_SETTABSTOPS = 0x0419;

// Standard Win16 Button messages (0x0400 + offset)
const BM16_GETCHECK = 0x0400;
const BM16_SETCHECK = 0x0401;
const BM16_GETSTATE = 0x0402;
const BM16_SETSTATE = 0x0403;
const BM16_SETSTYLE = 0x0404;

// Standard Win16 ListBox messages (0x0400 + offset)
const LB16_ADDSTRING = 0x0401;
const LB16_INSERTSTRING = 0x0402;
const LB16_DELETESTRING = 0x0403;
const LB16_RESETCONTENT = 0x0405;
const LB16_SETSEL = 0x0406;
const LB16_SETCURSEL = 0x0407;
const LB16_GETSEL = 0x0408;
const LB16_GETCURSEL = 0x0409;
const LB16_GETTEXT = 0x040a;
const LB16_GETTEXTLEN = 0x040b;
const LB16_GETCOUNT = 0x040c;
const LB16_SELECTSTRING = 0x040d;

// Window styles
const WS_POPUP = 0x8000_0000;
const WS_CHILD = 0x4000_0000;
const WS_VISIBLE = 0x1000_0000;
const WS_DISABLED = 0x0800_0000;
const WS_CAPTION = 0x00c0_0000;
const WS_BORDER = 0x0080_0000;
const WS_SYSMENU = 0x0008_0000;
const WS_THICKFRAME = 0x0004_0000;
const CW_USEDEFAULT_16 = 0x8000;

const STANDARD_CONTROL_CLASSES = new Set([
	'button',
	'edit',
	'static',
	'listbox',
	'combobox',
	'scrollbar',
	'mdiclient',
]);

export interface Win16ThunkEntry {
	id: number;
	moduleName: string;
	ordinal?: number;
	procName?: string;
	addr: NeFarAddress;
}

export interface Win16SelectorInfo {
	selector: number;
	base: number;
	limit: number;
	size: number;
	isCode: boolean;
}

interface Win16GlobalBlock {
	selector: number;
	base: number;
	size: number;
	flags: number;
	lockCount: number;
	selectorCount: number;
}

interface Win16LocalBlock {
	offset: number;
	size: number;
	flags: number;
	lockCount: number;
}

interface Win16WindowClass {
	name: string;
	style: number;
	wndProc: NeFarAddress;
	clsExtra: number;
	wndExtra: number;
	hInstance: number;
	hIcon: number;
	hCursor: number;
	hbrBackground: number;
	menuName: string | number;
	extraBytes: Uint8Array;
}

export interface Win16Window {
	hwnd: number;
	parentHwnd: number;
	ownerHwnd: number;
	className: string;
	isStandardControl: boolean;
	text: string;
	style: number;
	exStyle: number;
	x: number;
	y: number;
	width: number;
	height: number;
	clientWidth: number;
	clientHeight: number;
	controlId: number;
	hInstance: number;
	hMenu: number;
	wndProc: NeFarAddress;
	dlgProc: NeFarAddress | null;
	visible: boolean;
	enabled: boolean;
	minimized: boolean;
	maximized: boolean;
	needsPaint: boolean;
	surface: GdiSurface;
	extraBytes: Uint8Array;
	checked: number;
	listItems: string[];
	selectedIndex: number;
	editHandle: number;
	editModified: boolean;
	editSelStart: number;
	editSelEnd: number;
	scrollPosH: number;
	scrollMinH: number;
	scrollMaxH: number;
	scrollPosV: number;
	scrollMinV: number;
	scrollMaxV: number;
	hFont: number;
	children: number[];
	destroyed: boolean;
}

interface Win16Menu {
	hmenu: number;
	items: Win16MenuItem[];
}

interface Win16MenuItem {
	id: number;
	text: string;
	flags: number;
	subMenu?: number;
}

interface Win16Timer {
	hwnd: number;
	id: number;
	intervalMs: number;
	lastFiredMs: number;
	timerProc: NeFarAddress | null;
}

export interface Win16QueuedMsg {
	hwnd: number;
	message: number;
	wParam: number;
	lParam: number;
	time: number;
	ptX: number;
	ptY: number;
}

export interface Win16HleCallbacks {
	onWindowTree?: (tree: Win32WindowTreeSnapshot) => void;
	onFramebuffer?: (hwnd: number, width: number, height: number, rgba: Uint8ClampedArray) => void;
	onMessageBox?: (event: Win32MessageBoxEvent) => void;
	onDebugLog?: (msg: string) => void;
}

// ---------------------------------------------------------------------------
// Win16MemoryManager: 16-bit Protected-Mode GDT/LDT/IDT & selector allocator
// ---------------------------------------------------------------------------

export class Win16MemoryManager {
	readonly memory: DosMemory;
	readonly selectors = new Map<number, Win16SelectorInfo>();
	private nextLdtIndex = 2; // 0 = null, 1 = THUNK_SEL (0x000C)
	private nextHeapPhys = HEAP_PHYS_BASE;
	private nextProcInstOff = WIN16_PROC_INST_BASE_OFF;

	constructor(memory: DosMemory) {
		this.memory = memory;
	}

	private writeDescriptor(tableBase: number, index: number, base: number, limit: number, access: number, flags = 0): void {
		const addr = tableBase + index * 8;
		const lim = limit & 0xfffff;
		this.memory.write16(addr + 0, lim & 0xffff);
		this.memory.write16(addr + 2, base & 0xffff);
		this.memory.write8(addr + 4, (base >>> 16) & 0xff);
		this.memory.write8(addr + 5, access & 0xff);
		this.memory.write8(addr + 6, ((lim >>> 16) & 0x0f) | ((flags & 0x0f) << 4));
		this.memory.write8(addr + 7, (base >>> 24) & 0xff);
	}

	setupProtectedMode(cpu: Cpu16): void {
		// GDT[0]: null
		this.writeDescriptor(GDT_BASE, 0, 0, 0, 0, 0);
		// GDT[1] (0x0008): 16-bit code seg for thunk segment
		this.writeDescriptor(GDT_BASE, 1, THUNK_PHYS_BASE, 0xffff, 0x9a, 0x00);
		// GDT[2] (0x0010): 16-bit data seg
		this.writeDescriptor(GDT_BASE, 2, 0, 0xffff, 0x92, 0x00);
		// GDT[3] (0x0018): LDT descriptor (type 0x02 = LDT, P=1, DPL=0)
		this.writeDescriptor(GDT_BASE, 3, LDT_BASE, LDT_LIMIT, 0x82, 0x00);

		// LDT[0]: null
		this.writeDescriptor(LDT_BASE, 0, 0, 0, 0, 0);
		// LDT[1] (WIN16_THUNK_SEL = 0x000C): 16-bit code segment for HLE thunks & sentinels
		this.writeDescriptor(LDT_BASE, 1, THUNK_PHYS_BASE, 0xffff, 0x9a, 0x00);
		this.selectors.set(WIN16_THUNK_SEL, {
			selector: WIN16_THUNK_SEL,
			base: THUNK_PHYS_BASE,
			limit: 0xffff,
			size: 0x10000,
			isCode: true,
		});

		// Write thunk sentinels at THUNK_PHYS_BASE:
		// 0x0000: exit sentinel (FE 38 04 F4)
		this.memory.write8(THUNK_PHYS_BASE + WIN16_EXIT_SENTINEL_OFF + 0, 0xfe);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_EXIT_SENTINEL_OFF + 1, 0x38);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_EXIT_SENTINEL_OFF + 2, CB_WIN16_EXIT);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_EXIT_SENTINEL_OFF + 3, 0xf4);
		// 0x0004: callback return sentinel (FE 38 02 CB)
		this.memory.write8(THUNK_PHYS_BASE + WIN16_CALLBACK_RET_OFF + 0, 0xfe);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_CALLBACK_RET_OFF + 1, 0x38);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_CALLBACK_RET_OFF + 2, CB_WIN16_CALLBACK_RET);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_CALLBACK_RET_OFF + 3, 0xcb);
		// 0x0008: INT trap handler (FE 38 03 CF)
		this.memory.write8(THUNK_PHYS_BASE + WIN16_INT_TRAP_OFF + 0, 0xfe);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_INT_TRAP_OFF + 1, 0x38);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_INT_TRAP_OFF + 2, CB_WIN16_INT_TRAP);
		this.memory.write8(THUNK_PHYS_BASE + WIN16_INT_TRAP_OFF + 3, 0xcf);

		// Populate all 256 16-bit IDT interrupt gates pointing to WIN16_THUNK_SEL:WIN16_INT_TRAP_OFF.
		for (let vec = 0; vec < 256; vec++) {
			const gateAddr = IDT_BASE + vec * 8;
			this.memory.write16(gateAddr + 0, WIN16_INT_TRAP_OFF);
			this.memory.write16(gateAddr + 2, WIN16_THUNK_SEL);
			this.memory.write8(gateAddr + 4, 0);
			this.memory.write8(gateAddr + 5, 0x80 | GATE_INT_16); // Present, DPL=0, 16-bit INT gate
			this.memory.write16(gateAddr + 6, 0);
		}

		// Enable 16-bit protected mode on Cpu16.
		cpu.gdtr = { base: GDT_BASE, limit: GDT_LIMIT };
		cpu.idtr = { base: IDT_BASE, limit: IDT_LIMIT };
		cpu.ldtr = {
			selector: GDT_LDT_SEL,
			base: LDT_BASE,
			limit: LDT_LIMIT,
			access: 0x82,
			type: 0x02,
			present: true,
			is32: false,
		};
		cpu.cr0 = (CR0_PE | CR0_ET) >>> 0;
		cpu.cpl = 0;
	}

	allocSelector(base: number, size: number, isCode: boolean): Win16SelectorInfo {
		const idx = this.nextLdtIndex++;
		const selector = ((idx << 3) | 4) & 0xffff; // TI=1, RPL=0
		const limit = Math.max(0, Math.min(0xffff, size - 1));
		// 0x9A = Present, DPL=0, Code, Readable; 0x92 = Present, DPL=0, Data, Writable
		const access = isCode ? 0x9a : 0x92;
		this.writeDescriptor(LDT_BASE, idx, base, limit, access, 0x00);
		const info: Win16SelectorInfo = { selector, base, limit, size, isCode };
		this.selectors.set(selector, info);
		return info;
	}

	allocBlock(size: number, isCode = false): { selector: number; base: number; size: number; selectorCount: number } {
		const allocSize = Math.max(16, (size + 15) & ~15);
		const base = this.nextHeapPhys;
		this.nextHeapPhys += allocSize;
		const selectorCount = Math.max(1, Math.ceil(allocSize / 0x10000));
		let firstSel = 0;
		for (let i = 0; i < selectorCount; i++) {
			const chunkBase = base + i * 0x10000;
			const chunkSize = Math.min(0x10000, allocSize - i * 0x10000);
			const info = this.allocSelector(chunkBase, Math.max(chunkSize, 0x10000), isCode);
			if (i === 0) firstSel = info.selector;
		}
		// Zero-fill newly allocated block.
		this.memory.ram.fill(0, base, base + allocSize);
		return { selector: firstSel, base, size: allocSize, selectorCount };
	}

	writeThunkStub(thunkId: number): NeFarAddress {
		const off = WIN16_API_THUNK_BASE_OFF + thunkId * WIN16_API_THUNK_STRIDE;
		const phys = THUNK_PHYS_BASE + off;
		this.memory.write8(phys + 0, 0xfe);
		this.memory.write8(phys + 1, 0x38);
		this.memory.write8(phys + 2, CB_WIN16_API);
		this.memory.write8(phys + 3, 0xcb);
		return { selector: WIN16_THUNK_SEL, offset: off };
	}

	allocProcInstanceThunk(procSeg: number, procOff: number, hInstance: number): NeFarAddress {
		const off = this.nextProcInstOff;
		this.nextProcInstOff += WIN16_PROC_INST_STRIDE;
		const phys = THUNK_PHYS_BASE + off;
		// MOV AX, hInstance (B8 lo hi) ; JMP FAR procSeg:procOff (EA offLo offHi segLo segHi)
		this.memory.write8(phys + 0, 0xb8);
		this.memory.write16(phys + 1, hInstance & 0xffff);
		this.memory.write8(phys + 3, 0xea);
		this.memory.write16(phys + 4, procOff & 0xffff);
		this.memory.write16(phys + 6, procSeg & 0xffff);
		return { selector: WIN16_THUNK_SEL, offset: off };
	}

	resolveFarPtr(seg: number, off: number): number {
		const sel = seg & 0xffff;
		const info = this.selectors.get(sel);
		if (info) {
			return (info.base + (off & 0xffff)) >>> 0;
		}
		// Fallback for selectors with different RPL bits (e.g. TI=1 with RPL=3 -> mask to RPL=0).
		const normalized = (sel & ~3) & 0xffff;
		const normInfo = this.selectors.get(normalized);
		if (normInfo) {
			return (normInfo.base + (off & 0xffff)) >>> 0;
		}
		return (((sel << 4) + (off & 0xffff)) >>> 0);
	}

	readU8(seg: number, off: number): number {
		return this.memory.read8(this.resolveFarPtr(seg, off));
	}

	readU16(seg: number, off: number): number {
		return this.memory.read16(this.resolveFarPtr(seg, off));
	}

	readI16(seg: number, off: number): number {
		const v = this.readU16(seg, off);
		return v >= 0x8000 ? v - 0x10000 : v;
	}

	readU32(seg: number, off: number): number {
		return this.memory.read32(this.resolveFarPtr(seg, off)) >>> 0;
	}

	readI32(seg: number, off: number): number {
		return this.readU32(seg, off) | 0;
	}

	writeU8(seg: number, off: number, val: number): void {
		this.memory.write8(this.resolveFarPtr(seg, off), val & 0xff);
	}

	writeU16(seg: number, off: number, val: number): void {
		this.memory.write16(this.resolveFarPtr(seg, off), val & 0xffff);
	}

	writeU32(seg: number, off: number, val: number): void {
		this.memory.write32(this.resolveFarPtr(seg, off), val >>> 0);
	}

	readCString(seg: number, off: number, maxLen = 4096): string {
		if (seg === 0) return '';
		const base = this.resolveFarPtr(seg, off);
		let out = '';
		for (let i = 0; i < maxLen; i++) {
			const b = this.memory.read8(base + i);
			if (b === 0) break;
			out += String.fromCharCode(b);
		}
		return out;
	}

	readFixedString(seg: number, off: number, len: number): string {
		if (seg === 0 || len <= 0) return '';
		const base = this.resolveFarPtr(seg, off);
		let out = '';
		for (let i = 0; i < len; i++) {
			out += String.fromCharCode(this.memory.read8(base + i));
		}
		return out;
	}

	writeCString(seg: number, off: number, text: string, maxBufLen: number): number {
		if (seg === 0 || maxBufLen <= 0) return 0;
		const base = this.resolveFarPtr(seg, off);
		const copyLen = Math.min(text.length, maxBufLen - 1);
		for (let i = 0; i < copyLen; i++) {
			this.memory.write8(base + i, text.charCodeAt(i) & 0xff);
		}
		this.memory.write8(base + copyLen, 0);
		return copyLen;
	}

	readBytes(seg: number, off: number, len: number): Uint8Array {
		const base = this.resolveFarPtr(seg, off);
		return this.memory.ram.slice(base, base + len);
	}

	writeBytes(seg: number, off: number, data: Uint8Array): void {
		const base = this.resolveFarPtr(seg, off);
		this.memory.ram.set(data, base);
	}
}

// ---------------------------------------------------------------------------
// Standard Win16 Ordinal -> API Name tables (Windows 3.1 SDK / Wine .spec)
// ---------------------------------------------------------------------------

const KERNEL_ORDINALS: Readonly<Record<number, string>> = {
	1: 'FatalExit',
	2: 'ExitKernel',
	3: 'GetVersion',
	4: 'LocalInit',
	5: 'LocalAlloc',
	6: 'LocalReAlloc',
	7: 'LocalFree',
	8: 'LocalLock',
	9: 'LocalUnlock',
	10: 'LocalSize',
	11: 'LocalHandle',
	12: 'LocalFlags',
	13: 'LocalCompact',
	14: 'LocalNotify',
	15: 'GlobalAlloc',
	16: 'GlobalReAlloc',
	17: 'GlobalFree',
	18: 'GlobalLock',
	19: 'GlobalUnlock',
	20: 'GlobalSize',
	21: 'GlobalHandle',
	22: 'GlobalFlags',
	23: 'LockSegment',
	24: 'UnlockSegment',
	25: 'GlobalCompact',
	29: 'Yield',
	30: 'WaitEvent',
	36: 'GetCurrentTask',
	45: 'LoadModule',
	46: 'FreeModule',
	47: 'GetModuleHandle',
	48: 'GetModuleUsage',
	49: 'GetModuleFileName',
	50: 'GetProcAddress',
	51: 'MakeProcInstance',
	52: 'FreeProcInstance',
	54: 'GetInstanceData',
	55: 'Catch',
	56: 'Throw',
	57: 'GetProfileInt',
	58: 'GetProfileString',
	59: 'WriteProfileString',
	60: 'FindResource',
	61: 'LoadResource',
	62: 'LockResource',
	63: 'FreeResource',
	64: 'AccessResource',
	65: 'SizeofResource',
	68: 'InitAtomTable',
	69: 'FindAtom',
	70: 'AddAtom',
	71: 'DeleteAtom',
	72: 'GetAtomName',
	74: 'OpenFile',
	77: 'AnsiNext',
	78: 'AnsiPrev',
	79: 'AnsiUpper',
	80: 'AnsiLower',
	81: '_lclose',
	82: '_lread',
	83: '_lcreat',
	84: '_llseek',
	85: '_lopen',
	86: '_lwrite',
	87: 'lstrcmp',
	88: 'lstrcpy',
	89: 'lstrcat',
	90: 'lstrlen',
	91: 'InitTask',
	92: 'GetTempDrive',
	93: 'GetCodeHandle',
	94: 'DefineHandleTable',
	95: 'LoadLibrary',
	96: 'FreeLibrary',
	97: 'GetTempFileName',
	102: 'Dos3Call',
	107: 'SetErrorMode',
	111: 'GlobalWire',
	112: 'GlobalUnWire',
	113: '__AHSHIFT',
	114: '__AHINCR',
	115: 'OutputDebugString',
	121: 'LocalShrink',
	127: 'GetPrivateProfileInt',
	128: 'GetPrivateProfileString',
	129: 'WritePrivateProfileString',
	131: 'GetDOSEnvironment',
	132: 'GetWinFlags',
	133: 'GetExePtr',
	134: 'GetWindowsDirectory',
	135: 'GetSystemDirectory',
	136: 'GetDriveType',
	137: 'FatalAppExit',
	166: 'WinExec',
	169: 'GetFreeSpace',
	178: '__WINFLAGS',
	191: 'GlobalPageLock',
	192: 'GlobalPageUnlock',
	199: 'SetHandleCount',
	207: 'IsDBCSLeadByte',
	310: 'LocalHandleDelta',
	348: 'hmemcpy',
	353: 'lstrcpyn',
	371: 'lstrcmpi',
};

const USER_ORDINALS: Readonly<Record<number, string>> = {
	1: 'MessageBox',
	5: 'InitApp',
	6: 'PostQuitMessage',
	7: 'ExitWindows',
	10: 'SetTimer',
	12: 'KillTimer',
	13: 'GetTickCount',
	14: 'GetTimerResolution',
	15: 'GetCurrentTime',
	16: 'ClipCursor',
	17: 'GetCursorPos',
	18: 'SetCapture',
	19: 'ReleaseCapture',
	20: 'SetDoubleClickTime',
	21: 'GetDoubleClickTime',
	22: 'SetFocus',
	23: 'GetFocus',
	24: 'RemoveProp',
	25: 'GetProp',
	26: 'SetProp',
	28: 'ClientToScreen',
	29: 'ScreenToClient',
	30: 'WindowFromPoint',
	31: 'IsIconic',
	32: 'GetWindowRect',
	33: 'GetClientRect',
	34: 'EnableWindow',
	35: 'IsWindowEnabled',
	36: 'GetWindowText',
	37: 'SetWindowText',
	38: 'GetWindowTextLength',
	39: 'BeginPaint',
	40: 'EndPaint',
	41: 'CreateWindow',
	42: 'ShowWindow',
	43: 'CloseWindow',
	44: 'OpenIcon',
	45: 'BringWindowToTop',
	46: 'GetParent',
	47: 'IsWindow',
	48: 'IsChild',
	49: 'IsWindowVisible',
	50: 'FindWindow',
	51: 'IsZoomed',
	52: 'AnyPopup',
	53: 'DestroyWindow',
	54: 'EnumWindows',
	55: 'EnumChildWindows',
	56: 'MoveWindow',
	57: 'RegisterClass',
	58: 'GetClassName',
	59: 'SetActiveWindow',
	60: 'GetActiveWindow',
	61: 'ScrollWindow',
	62: 'SetScrollPos',
	63: 'GetScrollPos',
	64: 'SetScrollRange',
	65: 'GetScrollRange',
	66: 'GetDC',
	67: 'GetWindowDC',
	68: 'ReleaseDC',
	69: 'SetCursor',
	70: 'SetCursorPos',
	71: 'ShowCursor',
	72: 'SetRect',
	73: 'SetRectEmpty',
	74: 'CopyRect',
	75: 'IsRectEmpty',
	76: 'PtInRect',
	77: 'OffsetRect',
	78: 'InflateRect',
	79: 'IntersectRect',
	80: 'UnionRect',
	81: 'FillRect',
	82: 'InvertRect',
	83: 'FrameRect',
	84: 'DrawIcon',
	85: 'DrawText',
	86: 'IconSize',
	87: 'DialogBox',
	88: 'EndDialog',
	89: 'CreateDialog',
	90: 'IsDialogMessage',
	91: 'GetDlgItem',
	92: 'SetDlgItemText',
	93: 'GetDlgItemText',
	94: 'SetDlgItemInt',
	95: 'GetDlgItemInt',
	96: 'CheckRadioButton',
	97: 'CheckDlgButton',
	98: 'IsDlgButtonChecked',
	99: 'DlgDirSelect',
	100: 'DlgDirList',
	101: 'SendDlgItemMessage',
	102: 'AdjustWindowRect',
	103: 'MapDialogRect',
	104: 'MessageBeep',
	105: 'FlashWindow',
	106: 'GetKeyState',
	107: 'DefWindowProc',
	108: 'GetMessage',
	109: 'PeekMessage',
	110: 'PostMessage',
	111: 'SendMessage',
	112: 'WaitMessage',
	113: 'TranslateMessage',
	114: 'DispatchMessage',
	115: 'ReplyMessage',
	116: 'PostAppMessage',
	118: 'RegisterWindowMessage',
	119: 'GetMessagePos',
	120: 'GetMessageTime',
	122: 'CallWindowProc',
	124: 'UpdateWindow',
	125: 'InvalidateRect',
	126: 'InvalidateRgn',
	127: 'ValidateRect',
	128: 'ValidateRgn',
	129: 'GetClassWord',
	130: 'SetClassWord',
	131: 'GetClassLong',
	132: 'SetClassLong',
	133: 'GetWindowWord',
	134: 'SetWindowWord',
	135: 'GetWindowLong',
	136: 'SetWindowLong',
	137: 'OpenClipboard',
	138: 'CloseClipboard',
	139: 'EmptyClipboard',
	140: 'GetClipboardOwner',
	141: 'SetClipboardData',
	142: 'GetClipboardData',
	143: 'CountClipboardFormats',
	144: 'EnumClipboardFormats',
	145: 'RegisterClipboardFormat',
	146: 'GetClipboardFormatName',
	147: 'SetClipboardViewer',
	148: 'GetClipboardViewer',
	149: 'ChangeClipboardChain',
	150: 'LoadMenu',
	151: 'CreateMenu',
	152: 'DestroyMenu',
	153: 'ChangeMenu',
	154: 'CheckMenuItem',
	155: 'EnableMenuItem',
	156: 'GetSystemMenu',
	157: 'GetMenu',
	158: 'SetMenu',
	159: 'GetSubMenu',
	160: 'DrawMenuBar',
	161: 'GetMenuString',
	162: 'HiliteMenuItem',
	163: 'CreateCaret',
	164: 'DestroyCaret',
	165: 'SetCaretPos',
	166: 'HideCaret',
	167: 'ShowCaret',
	168: 'SetCaretBlinkTime',
	169: 'GetCaretBlinkTime',
	171: 'WinHelp',
	173: 'LoadCursor',
	174: 'LoadIcon',
	175: 'LoadBitmap',
	176: 'LoadString',
	177: 'LoadAccelerators',
	178: 'TranslateAccelerator',
	179: 'GetSystemMetrics',
	180: 'GetSysColor',
	183: 'GetCaretPos',
	186: 'SwapMouseButton',
	190: 'GetUpdateRect',
	192: 'InSendMessage',
	193: 'IsClipboardFormatAvailable',
	196: 'TabbedTextOut',
	200: 'OpenComm',
	201: 'SetCommState',
	202: 'GetCommState',
	203: 'GetCommError',
	204: 'ReadComm',
	205: 'WriteComm',
	206: 'TransmitCommChar',
	207: 'CloseComm',
	208: 'SetCommEventMask',
	209: 'GetCommEventMask',
	210: 'SetCommBreak',
	211: 'ClearCommBreak',
	212: 'UngetCommChar',
	213: 'BuildCommDCB',
	214: 'EscapeCommFunction',
	215: 'FlushComm',
	224: 'GetWindowTask',
	228: 'GetTopWindow',
	232: 'SetWindowPos',
	236: 'GetCapture',
	241: 'GetCursorPos',
	243: 'GetDialogBaseUnits',
	246: 'GetCursor',
	249: 'GetAsyncKeyState',
	250: 'GetMenuState',
	258: 'MapWindowPoints',
	262: 'GetWindow',
	263: 'GetMenuItemCount',
	264: 'GetMenuItemID',
	267: 'ShowScrollBar',
	268: 'GetMenuCheckMarkDimensions',
	272: 'IsIconic',
	284: 'GetFreeSystemResources',
	286: 'GetDesktopWindow',
	287: 'GetLastActivePopup',
	308: 'DefDlgProc',
	411: 'AppendMenu',
	412: 'InsertMenu',
	413: 'DeleteMenu',
	414: 'ModifyMenu',
	415: 'CreatePopupMenu',
	416: 'TrackPopupMenu',
	420: '_wsprintf',
	421: 'wvsprintf',
	430: 'lstrcmp',
	431: 'AnsiUpper',
	432: 'AnsiLower',
	433: 'AnsiUpperBuff',
	434: 'AnsiLowerBuff',
	452: 'CreateWindowEx',
	454: 'AdjustWindowRectEx',
	471: 'lstrcmpi',
	472: 'AnsiNext',
	473: 'AnsiPrev',
};

const GDI_ORDINALS: Readonly<Record<number, string>> = {
	1: 'SetBkColor',
	2: 'SetBkMode',
	3: 'SetMapMode',
	4: 'SetROP2',
	6: 'SetPolyFillMode',
	7: 'SetStretchBltMode',
	8: 'SetTextCharacterExtra',
	9: 'SetTextColor',
	10: 'SetTextJustification',
	11: 'SetWindowOrg',
	12: 'SetWindowExt',
	13: 'SetViewportOrg',
	14: 'SetViewportExt',
	19: 'LineTo',
	20: 'MoveTo',
	21: 'ExcludeClipRect',
	22: 'IntersectClipRect',
	24: 'Ellipse',
	25: 'FloodFill',
	27: 'Rectangle',
	28: 'RoundRect',
	29: 'PatBlt',
	30: 'SaveDC',
	31: 'SetPixel',
	33: 'TextOut',
	34: 'BitBlt',
	35: 'StretchBlt',
	36: 'Polygon',
	37: 'Polyline',
	38: 'Escape',
	39: 'RestoreDC',
	44: 'SelectClipRgn',
	45: 'SelectObject',
	47: 'CombineRgn',
	48: 'CreateBitmap',
	49: 'CreateBitmapIndirect',
	50: 'CreateBrushIndirect',
	51: 'CreateCompatibleBitmap',
	52: 'CreateCompatibleDC',
	53: 'CreateDC',
	56: 'CreateFont',
	57: 'CreateFontIndirect',
	58: 'CreateHatchBrush',
	60: 'CreatePatternBrush',
	61: 'CreatePen',
	62: 'CreatePenIndirect',
	64: 'CreateRectRgn',
	65: 'CreateRectRgnIndirect',
	66: 'CreateSolidBrush',
	67: 'DPtoLP',
	68: 'DeleteDC',
	69: 'DeleteObject',
	70: 'EnumFonts',
	74: 'GetBitmapBits',
	75: 'GetBkColor',
	76: 'GetBkMode',
	77: 'GetClipBox',
	79: 'GetDCOrg',
	80: 'GetDeviceCaps',
	81: 'GetMapMode',
	82: 'GetObject',
	83: 'GetPixel',
	85: 'GetROP2',
	87: 'GetStockObject',
	88: 'GetStretchBltMode',
	90: 'GetTextColor',
	91: 'GetTextExtent',
	92: 'GetTextFace',
	93: 'GetTextMetrics',
	99: 'LPtoDP',
	106: 'SetBitmapBits',
	123: 'PlayMetaFile',
	128: 'MulDiv',
	135: 'ScanLR',
	148: 'SetBrushOrg',
	150: 'UnrealizeObject',
	153: 'CreateIC',
	154: 'GetNearestColor',
	155: 'SelectPalette',
	156: 'CreateDiscardableBitmap',
	162: 'SetBitmapDimension',
	163: 'GetBitmapDimension',
	345: 'GetTextAlign',
	346: 'SetTextAlign',
	350: 'GetCharWidth',
	351: 'ExtTextOut',
	360: 'CreatePalette',
	361: 'SelectPalette',
	362: 'RealizePalette',
	439: 'StretchDIBits',
	440: 'SetDIBitsToDevice',
	441: 'GetDIBits',
	442: 'CreateDIBitmap',
	443: 'SetDIBits',
};

const KEYBOARD_ORDINALS: Readonly<Record<number, string>> = {
	5: 'AnsiToOem',
	6: 'OemToAnsi',
	130: 'GetKeyboardType',
	131: 'MapVirtualKey',
};

const SHELL_ORDINALS: Readonly<Record<number, string>> = {
	9: 'DragAcceptFiles',
	11: 'DragQueryFile',
	12: 'DragFinish',
	22: 'ShellAbout',
};

const COMMDLG_ORDINALS: Readonly<Record<number, string>> = {
	1: 'GetOpenFileName',
	2: 'GetSaveFileName',
	11: 'FindText',
	15: 'ChooseFont',
	20: 'PrintDlg',
	26: 'CommDlgExtendedError',
};

const WIN87EM_ORDINALS: Readonly<Record<number, string>> = {
	1: '__fpMath',
};

const SYSTEM_ORDINALS: Readonly<Record<number, string>> = {
	1: 'InquireSystem',
	2: 'CreateSystemTimer',
	3: 'KillSystemTimer',
	4: 'EnableSystemTimers',
	5: 'DisableSystemTimers',
	6: 'GetSystemmsecCount',
};

const SOUND_ORDINALS: Readonly<Record<number, string>> = {
	1: 'OpenSound',
	2: 'CloseSound',
	3: 'SetVoiceQueueSize',
	4: 'SetVoiceNote',
	5: 'SetVoiceAccent',
	6: 'SetVoiceEnvelope',
	7: 'SetSoundNoise',
	8: 'SetVoiceSound',
	9: 'StartSound',
	10: 'StopSound',
	11: 'WaitSoundState',
	12: 'SyncAllVoices',
	13: 'CountVoiceNotes',
	14: 'GetThresholdEvent',
	15: 'GetThresholdStatus',
	16: 'SetVoiceThreshold',
};

const MODULE_ORDINAL_TABLES: Readonly<Record<string, Readonly<Record<number, string>>>> = {
	KERNEL: KERNEL_ORDINALS,
	USER: USER_ORDINALS,
	GDI: GDI_ORDINALS,
	KEYBOARD: KEYBOARD_ORDINALS,
	SHELL: SHELL_ORDINALS,
	COMMDLG: COMMDLG_ORDINALS,
	WIN87EM: WIN87EM_ORDINALS,
	SYSTEM: SYSTEM_ORDINALS,
	SOUND: SOUND_ORDINALS,
};

// the generated signature table (names checked against the real Windows 3.1 exports) wins over the
// hand tables above, which had ordinals such as USER 241 (CreateDialogParam, not GetCursorPos) and
// GDI 440/443 (SetDIBits and SetDIBitsToDevice, swapped) wrong; the hand tables still name the
// register-convention entries the generated table leaves out
export function resolveWin16OrdinalName(moduleName: string, ordinal: number): string | null {
	const sig = win16ApiByOrdinal(moduleName, ordinal);
	if (sig) return sig.name;
	const table = MODULE_ORDINAL_TABLES[moduleName.toUpperCase()];
	return table ? (table[ordinal] ?? null) : null;
}

const WIN31_INI_BUF_CAP = 8192;
const WIN31_INI_META_CAP = 512;
const win16TextEncoder = new TextEncoder();
const win16TextDecoder = new TextDecoder('latin1');

const SZDD_MAGIC = [0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33];
const SZDD_HEADER_LEN = 14;
const SZDD_RING_LEN = 4096;
const SZDD_RING_INIT_POS = SZDD_RING_LEN - 16;

function isSzddBytes(input: Uint8Array): boolean {
	if (input.length < SZDD_HEADER_LEN) return false;
	for (let i = 0; i < 8; i++) {
		if (input[i] !== SZDD_MAGIC[i]) return false;
	}
	return true;
}

// Exact TS fallback matching vibe-win31-drivers.wasm CORE/LZ SZDD decompressor bit-for-bit.
export function win16DecompressSzddTs(input: Uint8Array): Uint8Array | null {
	if (!isSzddBytes(input) || input[8] !== 0x41) return null;
	const expected =
		(input[10] | (input[11] << 8) | (input[12] << 16) | (input[13] << 24)) >>> 0;
	const outCap = Math.min(WIN31_DRIVERS_OUT_CAP, expected > 0 ? expected : WIN31_DRIVERS_OUT_CAP);
	const out = new Uint8Array(outCap);
	const ring = new Uint8Array(SZDD_RING_LEN);
	ring.fill(0x20);
	let rpos = SZDD_RING_INIT_POS;
	let ip = SZDD_HEADER_LEN;
	let op = 0;
	let flags = 0;

	while (ip < input.length) {
		flags >>>= 1;
		if ((flags & 0x100) === 0) {
			flags = input[ip++] | 0xff00;
			if (ip >= input.length) break;
		}
		if ((flags & 1) !== 0) {
			const b = input[ip++];
			if (op < out.length) out[op] = b;
			op++;
			ring[rpos] = b;
			rpos = (rpos + 1) & (SZDD_RING_LEN - 1);
		} else {
			if (ip + 1 >= input.length) break;
			const b0 = input[ip++];
			const b1 = input[ip++];
			let matchPos = b0 | ((b1 & 0xf0) << 4);
			const matchLen = (b1 & 0x0f) + 3;
			for (let k = 0; k < matchLen; k++) {
				const b = ring[matchPos & (SZDD_RING_LEN - 1)];
				matchPos = (matchPos + 1) | 0;
				if (op < out.length) out[op] = b;
				op++;
				ring[rpos] = b;
				rpos = (rpos + 1) & (SZDD_RING_LEN - 1);
				if (expected > 0 && op >= expected) break;
			}
		}
		if (op >= out.length || (expected > 0 && op >= expected)) break;
	}
	return out.subarray(0, Math.min(op, out.length));
}

// Accelerates SZDD (LZEXPAND / LZRead / LZCopy) decompression via vibe-win31-drivers.wasm
// or vibe-win16.wasm, with exact TS fallback.
export function win16DecompressSzdd(input: Uint8Array): Uint8Array | null {
	if (!isSzddBytes(input)) return null;
	if (isWin31DriversWasmEnabled() && input.length <= WIN31_DRIVERS_IN_CAP) {
		const exp = getWin31DriversWasmExports();
		if (exp) {
			const inPtr = exp.win31_drivers_in_ptr() >>> 0;
			const outPtr = exp.win31_drivers_out_ptr() >>> 0;
			new Uint8Array(exp.memory.buffer, inPtr, input.length).set(input);
			if (exp.lz_is_szdd(input.length) === 1) {
				const n = exp.lz_szdd_decompress(input.length);
				if (n >= 0) return new Uint8Array(exp.memory.buffer, outPtr, n).slice();
				return null;
			}
		}
	}
	if (isWin16WasmEnabled()) {
		const exp = getWin16WasmExports();
		if (exp && input.length <= (exp.win16_lz_in_cap() >>> 0)) {
			const inPtr = exp.win16_lz_in_ptr() >>> 0;
			const outPtr = exp.win16_lz_out_ptr() >>> 0;
			new Uint8Array(exp.memory.buffer, inPtr, input.length).set(input);
			if (exp.win16_lz_is_szdd(input.length) === 1) {
				const n = exp.win16_lz_decompress(input.length);
				if (n >= 0) return new Uint8Array(exp.memory.buffer, outPtr, n).slice();
				return null;
			}
		}
	}
	return win16DecompressSzddTs(input);
}

// ---------------------------------------------------------------------------
// Win16Hle: Complete Win16 HLE subsystem bridging into GdiSubsystem
// ---------------------------------------------------------------------------

export class Win16Hle {
	readonly cpu: Cpu16;
	readonly mem: Win16MemoryManager;
	readonly gdi: GdiEngine;
	readonly image: NeImage;
	readonly callbacks: Win16HleCallbacks;

	// Loaded NE state
	readonly segmentSelectors = new Map<number, number>();
	readonly thunks: Win16ThunkEntry[] = [];
	private readonly thunkKeyToAddr = new Map<string, NeFarAddress>();
	readonly unresolvedCalls: string[] = [];

	dgroupSelector = 0;
	hInstance = 0;
	hModule = 0;
	pspSelector = 0;
	cmdLinePtr: NeFarAddress = { selector: 0, offset: 0 };
	envSelector = 0;
	exeFileName = 'C:\\WINDOWS\\APP.EXE';

	// Local heap inside DGROUP
	private localHeapBase = 0;
	private localHeapTop = 0;
	private localHeapLimit = 0xff00;
	private readonly localBlocks = new Map<number, Win16LocalBlock>();
	private readonly freeLocalHandles: number[] = [];

	private allocLocalHandleSlot(dataOff: number, flags: number): number {
		let h = this.freeLocalHandles.pop();
		if (h === undefined) {
			// Place handle table entries at offset % 4 === 2 descending from localHeapLimit,
			// matching Win16's moveable handle convention where bit 1 distinguishes moveable
			// handles from 4-byte-aligned fixed pointers and *(WORD*)h holds the data offset.
			const slotEnd = (this.localHeapLimit - 4) & ~3;
			if (slotEnd - 4 <= this.localHeapTop) return 0;
			this.localHeapLimit = slotEnd;
			h = (slotEnd + 2) & 0xffff;
		}
		this.mem.writeU16(this.dgroupSelector, h, dataOff & 0xffff);
		this.mem.writeU8(this.dgroupSelector, (h + 2) & 0xffff, 0);
		this.mem.writeU8(this.dgroupSelector, (h + 3) & 0xffff, flags & 0xff);
		return h;
	}

	// Global memory blocks
	private readonly globalBlocks = new Map<number, Win16GlobalBlock>();

	// Loaded resources
	private nextResHandle = 0x100;
	private readonly resHandles = new Map<number, { data: Uint8Array; selector?: number }>();

	// 16-bit <-> 32-bit GDI handle tables
	private nextGdi16 = 0x0200;
	private readonly gdi16To32 = new Map<number, number>();
	private readonly gdi32To16 = new Map<number, number>();
	private readonly dcExtents = new Map<number, { wx: number; wy: number; vx: number; vy: number }>();

	// Window manager
	private nextHwnd = 0x0010;
	readonly windows = new Map<number, Win16Window>();
	readonly classes = new Map<string, Win16WindowClass>();
	private nextMenuHandle = 0x0400;
	readonly menus = new Map<number, Win16Menu>();
	private nextAccelHandle = 0x0600;
	readonly accelerators = new Map<number, NeAcceleratorEntry[]>();
	readonly timers: Win16Timer[] = [];

	activeHwnd = 0;
	focusHwnd = 0;
	captureHwnd = 0;

	// Message queue & execution state
	readonly msgQueue: Win16QueuedMsg[] = [];
	quitPosted = false;
	exitCode = 0;
	exited = false;
	waitingForMessage = false;
	private getMessageWaitState: {
		lpMsgSeg: number;
		lpMsgOff: number;
		hwndFilter: number;
		msgMin: number;
		msgMax: number;
		retCs: number;
		retIp: number;
		retSp: number;
	} | null = null;

	// Nested callback (WndProc / DlgProc) return flag
	private callbackDepth = 0;
	private callbackReturned = false;
	private activeDialogResult = 0;
	private activeDialogEnded = false;

	// Clipboard & INI profiles
	private clipboardData = new Map<number, number>();
	private readonly profileStore = new Map<string, string>();
	private readonly iniFileBuffers = new Map<string, Uint8Array>();

	private buildIniBuffer(file: string): Uint8Array {
		const cached = this.iniFileBuffers.get(file);
		if (cached) return cached;
		const sections = new Map<string, string[]>();
		const prefix = `${file}|`;
		for (const [k, v] of this.profileStore.entries()) {
			if (!k.startsWith(prefix)) continue;
			const rest = k.slice(prefix.length);
			const sep = rest.indexOf('|');
			if (sep < 0) continue;
			const sec = rest.slice(0, sep);
			const key = rest.slice(sep + 1);
			let lines = sections.get(sec);
			if (!lines) {
				lines = [];
				sections.set(sec, lines);
			}
			lines.push(`${key}=${v}`);
		}
		let text = '';
		for (const [sec, lines] of sections.entries()) {
			text += `[${sec}]\r\n`;
			for (const line of lines) text += `${line}\r\n`;
		}
		const bytes = win16TextEncoder.encode(text);
		this.iniFileBuffers.set(file, bytes);
		return bytes;
	}

	readProfileString(file: string, section: string, key: string): string | null {
		const normFile = file.toLowerCase();
		const normSec = section.toLowerCase();
		const normKey = key.toLowerCase();
		if (isWin31WasmEnabled()) {
			const exp = getWin31WasmExports();
			if (exp) {
				const iniBytes = this.buildIniBuffer(normFile);
				const secBytes = win16TextEncoder.encode(normSec);
				const keyBytes = win16TextEncoder.encode(normKey);
				if (
					iniBytes.length <= WIN31_INI_BUF_CAP &&
					secBytes.length + keyBytes.length <= WIN31_INI_META_CAP
				) {
					const inPtr = exp.win31_in_ptr() >>> 0;
					const metaPtr = exp.win31_meta_ptr() >>> 0;
					const outPtr = exp.win31_out_ptr() >>> 0;
					new Uint8Array(exp.memory.buffer, inPtr, iniBytes.length).set(iniBytes);
					new Uint8Array(exp.memory.buffer, metaPtr, secBytes.length).set(secBytes);
					new Uint8Array(exp.memory.buffer, metaPtr + secBytes.length, keyBytes.length).set(keyBytes);
					const n = exp.win31_ini_get(iniBytes.length, secBytes.length, keyBytes.length) >>> 0;
					if (n > 0) {
						return win16TextDecoder.decode(new Uint8Array(exp.memory.buffer, outPtr, n));
					}
					// win31_ini_get returns 0 for both empty value and missing key.
					return this.profileStore.get(`${normFile}|${normSec}|${normKey}`) ?? null;
				}
			}
		}
		return this.profileStore.get(`${normFile}|${normSec}|${normKey}`) ?? null;
	}

	writeProfileString(file: string, section: string, key: string, value: string | null): void {
		const normFile = file.toLowerCase();
		const normSec = section.toLowerCase();
		const normKey = key.toLowerCase();
		const storeKey = `${normFile}|${normSec}|${normKey}`;
		if (value !== null) {
			this.profileStore.set(storeKey, value);
		} else {
			this.profileStore.delete(storeKey);
		}
		if (isWin31WasmEnabled()) {
			const exp = getWin31WasmExports();
			if (exp) {
				const iniBytes = this.buildIniBuffer(normFile);
				const secBytes = win16TextEncoder.encode(normSec);
				const keyBytes = win16TextEncoder.encode(normKey);
				const valBytes = value !== null ? win16TextEncoder.encode(value) : null;
				const metaLen = secBytes.length + keyBytes.length + (valBytes ? valBytes.length : 0);
				if (iniBytes.length <= WIN31_INI_BUF_CAP && metaLen <= WIN31_INI_META_CAP) {
					const inPtr = exp.win31_in_ptr() >>> 0;
					const metaPtr = exp.win31_meta_ptr() >>> 0;
					const outPtr = exp.win31_out_ptr() >>> 0;
					new Uint8Array(exp.memory.buffer, inPtr, iniBytes.length).set(iniBytes);
					new Uint8Array(exp.memory.buffer, metaPtr, secBytes.length).set(secBytes);
					new Uint8Array(exp.memory.buffer, metaPtr + secBytes.length, keyBytes.length).set(keyBytes);
					if (valBytes) {
						new Uint8Array(
							exp.memory.buffer,
							metaPtr + secBytes.length + keyBytes.length,
							valBytes.length,
						).set(valBytes);
					}
					const newLen = exp.win31_ini_set(
						iniBytes.length,
						secBytes.length,
						keyBytes.length,
						valBytes ? valBytes.length : 0,
					);
					if (newLen >= 0) {
						this.iniFileBuffers.set(
							normFile,
							new Uint8Array(exp.memory.buffer, outPtr, newLen).slice(),
						);
						return;
					}
				}
			}
		}
		this.iniFileBuffers.delete(normFile);
	}
	private readonly startTimeMs = Date.now();
	private dosClockSkewMs = 0;
	private lastDosTimeSec = -1;
	private dosTimePollCount = 0;

	// System module pseudo-handles for GetModuleHandle / GetProcAddress
	private readonly systemModuleHandles = new Map<number, string>([
		[0x0081, 'KERNEL'],
		[0x0082, 'USER'],
		[0x0083, 'GDI'],
		[0x0084, 'KEYBOARD'],
		[0x0085, 'SHELL'],
		[0x0086, 'COMMDLG'],
		[0x0087, 'SYSTEM'],
	]);

	// DOS file handles & in-memory virtual filesystem for temp/scratch files
	private nextDosFd = 5;
	private tempFileCounter = 1;
	private readonly virtualFiles = new Map<string, Uint8Array>();
	private readonly openFiles = new Map<number, { data: Uint8Array; pos: number; name: string }>();

	private normalizeDosPath(raw: string): string {
		const cleaned = raw.trim().replace(/\//g, '\\').toUpperCase();
		if (!cleaned) return '';
		if (/^[A-Z]:\\/.test(cleaned)) return cleaned;
		if (/^[A-Z]:/.test(cleaned)) return `${cleaned.slice(0, 2)}\\${cleaned.slice(2)}`;
		if (cleaned.startsWith('\\')) return `C:${cleaned}`;
		if (cleaned.startsWith('.\\')) return `C:\\WINDOWS\\${cleaned.slice(2)}`;
		return `C:\\WINDOWS\\${cleaned}`;
	}

	// Dirty flag for window tree emission
	treeDirty = false;
	private readonly dirtyFramebuffers = new Set<number>();
	private nextAtom = 0xc000;
	private readonly atoms = new Map<string, number>();
	private readonly atomNames = new Map<number, string>();
	private readonly windowProps = new Map<number, Map<string, number>>();
	private errorMode = 0;
	private doubleClickTime = 500;
	private stretchBltMode = 1;
	private nextDummyRgn = 0x5000;

	constructor(cpu: Cpu16, mem: Win16MemoryManager, image: NeImage, callbacks: Win16HleCallbacks = {}) {
		this.cpu = cpu;
		this.mem = mem;
		this.gdi = new GdiEngine();
		this.gdi.setCompatProfile('win31');
		this.image = image;
		this.callbacks = callbacks;

		// Seed default WIN.INI profile keys so Clock/Calendar/Calc/Notepad initialize cleanly.
		this.profileStore.set('win.ini|intl|sdecimal', '.');
		this.profileStore.set('win.ini|intl|sthousand', ',');
		this.profileStore.set('win.ini|intl|sdate', '/');
		this.profileStore.set('win.ini|intl|stime', ':');
		this.profileStore.set('win.ini|intl|s1159', 'AM');
		this.profileStore.set('win.ini|intl|s2359', 'PM');
		this.profileStore.set('win.ini|intl|itime', '0');
		this.profileStore.set('win.ini|intl|idate', '0');
		this.profileStore.set('win.ini|intl|itlzero', '0');
		this.profileStore.set('win.ini|intl|ilzero', '1');
		this.profileStore.set('win.ini|intl|idigits', '2');
		this.profileStore.set('win.ini|windows|device', 'None,NONE,LPT1:');

		// Register built-in standard Win16 window classes.
		for (const cls of ['BUTTON', 'EDIT', 'STATIC', 'LISTBOX', 'COMBOBOX', 'SCROLLBAR', 'MDICLIENT', '#32770']) {
			this.classes.set(cls.toLowerCase(), {
				name: cls,
				style: 0,
				wndProc: { selector: 0, offset: 0 },
				clsExtra: 0,
				wndExtra: 0,
				hInstance: 0,
				hIcon: 0,
				hCursor: 0,
				hbrBackground: this.toGdi16(this.gdi.getStockObject(WHITE_BRUSH)),
				menuName: '',
				extraBytes: new Uint8Array(0),
			});
		}

		// Register DOSBox callback traps on DosMemory.
		this.mem.memory.registerCallback(CB_WIN16_API, () => this.onApiThunkTrap());
		this.mem.memory.registerCallback(CB_WIN16_CALLBACK_RET, () => {
			this.callbackReturned = true;
		});
		this.mem.memory.registerCallback(CB_WIN16_INT_TRAP, () => this.onSoftwareIntTrap());
		this.mem.memory.registerCallback(CB_WIN16_EXIT, () => {
			this.exited = true;
		});
	}

	private loadSeg(segIdx: number, selector: number): void {
		const sel = selector & 0xffff;
		const info = this.mem.selectors.get(sel) ?? this.mem.selectors.get((sel & ~3) & 0xffff);
		if (info) {
			this.cpu.setSegmentCache(segIdx, {
				selector: sel,
				base: info.base,
				limit: info.limit,
				access: info.isCode ? 0x9a : 0x92,
				granularity: 0,
				is32: false,
				dpl: 0,
				present: true,
				type: info.isCode ? 0x0a : 0x02,
			});
			return;
		}
		this.cpu.setSegmentCache(segIdx, {
			selector: sel,
			base: 0,
			limit: 0xffff,
			access: 0x92,
			granularity: 0,
			is32: false,
			dpl: 0,
			present: true,
			type: 0x02,
		});
	}

	// -----------------------------------------------------------------------
	// NE Image Loader into 16-bit Protected Mode
	// -----------------------------------------------------------------------

	loadIntoProtectedMode(exeName = 'APP.EXE', commandLine = ''): void {
		this.exeFileName = `C:\\WINDOWS\\${exeName.toUpperCase()}`;
		const hdr = this.image.header;

		// 1. Allocate each NE segment in DosMemory with its own 16-bit LDT selector.
		for (const seg of this.image.segments) {
			const isDgroup = seg.index === hdr.autoDataSegment;
			const minSize = Math.max(seg.data.byteLength, seg.minAllocSize);
			// For DGROUP, allocate full 64 KiB so static data + stack + local heap fit cleanly.
			const allocSize = isDgroup ? 0x10000 : Math.max(minSize, 16);
			const blk = this.mem.allocBlock(allocSize, !seg.isData);
			if (seg.data.byteLength > 0) {
				this.mem.memory.ram.set(seg.data, blk.base);
			}
			this.segmentSelectors.set(seg.index, blk.selector);
			this.globalBlocks.set(blk.selector, {
				selector: blk.selector,
				base: blk.base,
				size: blk.size,
				flags: 0,
				lockCount: 1,
				selectorCount: blk.selectorCount,
			});
		}

		this.dgroupSelector = this.segmentSelectors.get(hdr.autoDataSegment) ?? 0;
		if (this.dgroupSelector === 0) {
			const blk = this.mem.allocBlock(0x10000, false);
			this.dgroupSelector = blk.selector;
		}
		this.hInstance = this.dgroupSelector;
		this.hModule = this.dgroupSelector;

		// 2. Compute DGROUP layout: static data -> stack -> local heap.
		const dgroupSeg = this.image.segments.find((s) => s.index === hdr.autoDataSegment);
		const dgroupStaticEnd = dgroupSeg
			? Math.max(0x0010, Math.max(dgroupSeg.data.byteLength, dgroupSeg.minAllocSize))
			: 0x0010;
		const stackSize = Math.max(0x1000, hdr.initialStackSize || 0x1000);
		const heapSize = Math.max(0x0400, hdr.initialHeapSize || 0x0400);

		let initialSp = hdr.initialSp;
		if (initialSp === 0) {
			initialSp = Math.min(0xf000, (dgroupStaticEnd + stackSize + 1) & ~1);
		}
		const stackBottom = Math.max(dgroupStaticEnd, initialSp - stackSize);
		this.localHeapBase = (initialSp + 16) & ~15;
		this.localHeapTop = this.localHeapBase;
		this.localHeapLimit = Math.min(0xfff0, Math.max(this.localHeapBase + heapSize, 0xffe0));

		// Write Windows 16-bit DGROUP 16-byte header (offsets 0x0000..0x000F).
		this.mem.writeU16(this.dgroupSelector, 0x0004, this.localHeapBase); // pLocalHeap
		this.mem.writeU16(this.dgroupSelector, 0x0006, 0); // pAtomTable
		this.mem.writeU16(this.dgroupSelector, 0x0008, initialSp); // pStackTop
		this.mem.writeU16(this.dgroupSelector, 0x000a, initialSp); // pStackMin
		this.mem.writeU16(this.dgroupSelector, 0x000c, stackBottom); // pStackBot

		// 3. Allocate PSP + DOS environment block.
		const pspBlk = this.mem.allocBlock(0x0100, false);
		this.pspSelector = pspBlk.selector;
		const envBlk = this.mem.allocBlock(0x0100, false);
		this.envSelector = envBlk.selector;
		const envStr = 'PATH=C:\\WINDOWS;C:\\DOS\0COMSPEC=C:\\COMMAND.COM\0\0';
		for (let i = 0; i < envStr.length; i++) {
			this.mem.writeU8(this.envSelector, i, envStr.charCodeAt(i));
		}
		this.mem.writeU16(this.pspSelector, 0x002c, this.envSelector);
		const cmdTrim = commandLine.slice(0, 125);
		this.mem.writeU8(this.pspSelector, 0x0080, cmdTrim.length);
		for (let i = 0; i < cmdTrim.length; i++) {
			this.mem.writeU8(this.pspSelector, 0x0081 + i, cmdTrim.charCodeAt(i));
		}
		this.mem.writeU8(this.pspSelector, 0x0081 + cmdTrim.length, 0x0d);
		// Also store a clean NUL-terminated command line at PSP:0x0090 for InitTask ES:BX.
		this.mem.writeCString(this.pspSelector, 0x0090, cmdTrim, 0x60);
		this.cmdLinePtr = { selector: this.pspSelector, offset: 0x0090 };

		// 4. Apply NE relocations directly into loaded protected-mode segment RAM.
		for (const seg of this.image.segments) {
			const sel = this.segmentSelectors.get(seg.index);
			if (!sel) continue;
			const info = this.mem.selectors.get(sel);
			if (!info) continue;
			const segMem = this.mem.memory.ram.subarray(info.base, info.base + info.size);
			const view = new DataView(segMem.buffer, segMem.byteOffset, segMem.byteLength);

			for (const reloc of seg.relocations) {
				if (reloc.targetType === NeRelocTargetType.OSFIXUP) {
					// Native x87 opcodes are already present; skip software FPU interrupt patching.
					continue;
				}
				let target: NeFarAddress | null = null;
				if (reloc.targetType === NeRelocTargetType.INTERNALREF) {
					if (reloc.segmentNumber === 0xff && reloc.targetOffset != null) {
						const entry = this.image.entries.find((e) => e.ordinal === reloc.targetOffset);
						if (entry) {
							const tSel = this.segmentSelectors.get(entry.segmentNumber) ?? 0;
							target = { selector: tSel, offset: entry.offset };
						}
					} else if (reloc.segmentNumber != null && reloc.targetOffset != null) {
						const tSel = this.segmentSelectors.get(reloc.segmentNumber) ?? 0;
						target = { selector: tSel, offset: reloc.targetOffset };
					}
				} else if (reloc.targetType === NeRelocTargetType.IMPORTORDINAL && reloc.moduleName && reloc.ordinal != null) {
					target = this.resolveImportAddress(reloc.moduleName, { kind: 'ordinal', ordinal: reloc.ordinal });
				} else if (reloc.targetType === NeRelocTargetType.IMPORTNAME && reloc.moduleName && reloc.procName) {
					target = this.resolveImportAddress(reloc.moduleName, { kind: 'name', procName: reloc.procName });
				}
				if (!target) continue;
				this.applyRelocation(segMem, view, reloc.offset, reloc.sourceType, reloc.additive, target);
			}
		}

		// 5. Initialize Cpu16 registers for Win16 NE entry point.
		const entryCs = this.segmentSelectors.get(hdr.initialCs) ?? WIN16_THUNK_SEL;
		const stackSs = this.segmentSelectors.get(hdr.initialSs) ?? this.dgroupSelector;

		this.loadSeg(SREG_CS, entryCs);
		this.loadSeg(SREG_SS, stackSs);
		this.loadSeg(SREG_DS, this.dgroupSelector);
		this.loadSeg(SREG_ES, this.pspSelector);
		this.cpu.eip = hdr.initialIp & 0xffff;
		this.cpu.sp = initialSp & 0xffff;
		this.cpu.bp = 0;
		this.cpu.ax = 0;
		this.cpu.bx = hdr.initialStackSize & 0xffff;
		this.cpu.cx = hdr.initialHeapSize & 0xffff;
		this.cpu.dx = 0;
		this.cpu.si = 0;
		this.cpu.di = this.hInstance & 0xffff;

		// Push an exit sentinel far return address in case entry point does RETF.
		this.cpu.push16(WIN16_THUNK_SEL);
		this.cpu.push16(WIN16_EXIT_SENTINEL_OFF);
	}

	private resolveImportAddress(
		moduleName: string,
		target: { kind: 'ordinal'; ordinal: number } | { kind: 'name'; procName: string },
	): NeFarAddress {
		const mod = moduleName.toUpperCase();
		// Handle Win16 constant imports (not callable functions).
		if (mod === 'KERNEL') {
			const ord = target.kind === 'ordinal' ? target.ordinal : -1;
			const name = target.kind === 'name' ? target.procName.toUpperCase() : '';
			if (ord === 113 || name === '__AHSHIFT') return { selector: AHSHIFT, offset: AHSHIFT };
			if (ord === 114 || name === '__AHINCR') return { selector: AHINCR, offset: AHINCR };
			if (ord === 178 || name === '__WINFLAGS') return { selector: WINFLAGS_31, offset: WINFLAGS_31 };
		}

		const key =
			target.kind === 'ordinal'
				? `${mod}!#${target.ordinal}`
				: `${mod}!${target.procName.toUpperCase()}`;
		const existing = this.thunkKeyToAddr.get(key);
		if (existing) return existing;

		const id = this.thunks.length;
		const addr = this.mem.writeThunkStub(id);
		const entry: Win16ThunkEntry = {
			id,
			moduleName: mod,
			ordinal: target.kind === 'ordinal' ? target.ordinal : undefined,
			procName: target.kind === 'name' ? target.procName : undefined,
			addr,
		};
		this.thunks.push(entry);
		this.thunkKeyToAddr.set(key, addr);
		return addr;
	}

	private applyRelocation(
		memory: Uint8Array,
		view: DataView,
		offset: number,
		sourceType: number,
		additive: boolean,
		target: NeFarAddress,
	): void {
		const patchOne = (off: number): void => {
			switch (sourceType) {
				case NeRelocSourceType.LOBYTE:
					if (off < memory.byteLength) {
						memory[off] = additive ? (memory[off] + target.offset) & 0xff : target.offset & 0xff;
					}
					break;
				case NeRelocSourceType.SELECTOR:
					if (off + 2 <= memory.byteLength) {
						const cur = additive ? view.getUint16(off, true) : 0;
						view.setUint16(off, (cur + target.selector) & 0xffff, true);
					}
					break;
				case NeRelocSourceType.OFFSET16:
					if (off + 2 <= memory.byteLength) {
						const cur = additive ? view.getUint16(off, true) : 0;
						view.setUint16(off, (cur + target.offset) & 0xffff, true);
					}
					break;
				case NeRelocSourceType.POINTER32:
					if (off + 4 <= memory.byteLength) {
						const curOff = additive ? view.getUint16(off, true) : 0;
						view.setUint16(off, (curOff + target.offset) & 0xffff, true);
						view.setUint16(off + 2, target.selector & 0xffff, true);
					}
					break;
				case NeRelocSourceType.OFFSET32:
					if (off + 4 <= memory.byteLength) {
						const cur = additive ? view.getUint32(off, true) : 0;
						view.setUint32(off, (cur + target.offset) >>> 0, true);
					}
					break;
				default:
					break;
			}
		};

		if (additive) {
			patchOne(offset);
			return;
		}
		let cur = offset;
		const visited = new Set<number>();
		while (cur !== 0xffff && cur + 2 <= memory.byteLength && !visited.has(cur)) {
			visited.add(cur);
			const next = view.getUint16(cur, true);
			patchOne(cur);
			cur = next;
		}
	}

	// -----------------------------------------------------------------------
	// 16-bit <-> 32-bit GDI handle mapping
	// -----------------------------------------------------------------------

	toGdi16(h32: number): number {
		if (!h32) return 0;
		const existing = this.gdi32To16.get(h32);
		if (existing != null) return existing;
		const h16 = this.nextGdi16;
		this.nextGdi16 = (this.nextGdi16 + 2) & 0xffff;
		if (this.nextGdi16 < 0x0200) this.nextGdi16 = 0x0200;
		this.gdi16To32.set(h16, h32);
		this.gdi32To16.set(h32, h16);
		return h16;
	}

	toGdi32(h16: number): number {
		if (!h16) return 0;
		return this.gdi16To32.get(h16 & 0xffff) ?? 0;
	}

	// -----------------------------------------------------------------------
	// Guest WndProc / DlgProc Callback Invocation (Pascal far call)
	// -----------------------------------------------------------------------

	callWndProc16(
		proc: NeFarAddress,
		hwnd: number,
		msg: number,
		wParam: number,
		lParam: number,
		maxSteps = 500_000,
	): number {
		if (!proc || proc.selector === 0) {
			return this.defWindowProc(hwnd, msg, wParam, lParam);
		}
		if (this.callbackDepth > 24) return 0;

		// Save CPU registers across nested guest callback.
		const savedCs = this.cpu.cs;
		const savedIp = this.cpu.eip;
		const savedDs = this.cpu.ds;
		const savedEs = this.cpu.es;
		const savedAx = this.cpu.ax;
		const savedBx = this.cpu.bx;
		const savedCx = this.cpu.cx;
		const savedDx = this.cpu.dx;
		const savedSi = this.cpu.si;
		const savedDi = this.cpu.di;
		const savedBp = this.cpu.bp;
		const savedSp = this.cpu.sp;
		const savedFlags = this.cpu.eflags;
		const prevReturned = this.callbackReturned;

		this.callbackDepth++;
		this.callbackReturned = false;

		// Push Pascal args left-to-right: hwnd (u16), msg (u16), wParam (u16), lParam (u32: hi then lo).
		this.cpu.push16(hwnd & 0xffff);
		this.cpu.push16(msg & 0xffff);
		this.cpu.push16(wParam & 0xffff);
		this.cpu.push16((lParam >>> 16) & 0xffff);
		this.cpu.push16(lParam & 0xffff);
		// Push far return address pointing to our callback return sentinel.
		this.cpu.push16(WIN16_THUNK_SEL);
		this.cpu.push16(WIN16_CALLBACK_RET_OFF);

		this.loadSeg(SREG_CS, proc.selector);
		this.cpu.eip = proc.offset & 0xffff;
		// Standard Win16 WndProc prolog expects AX = DS = hInstance (for MakeProcInstance or direct).
		this.cpu.ax = this.dgroupSelector & 0xffff;
		this.loadSeg(SREG_DS, this.dgroupSelector);

		let steps = 0;
		while (!this.callbackReturned && !this.exited && steps < maxSteps) {
			try {
				if (!this.cpu.step()) break;
			} catch (err) {
				this.callbacks.onDebugLog?.(
					`Win16 WndProc exception at ${this.cpu.cs.toString(16)}:${this.cpu.eip.toString(16)}: ${String(err)}`,
				);
				break;
			}
			steps++;
		}

		const result = (((this.cpu.dx & 0xffff) << 16) | (this.cpu.ax & 0xffff)) | 0;

		// Restore caller CPU state.
		this.callbackDepth--;
		this.callbackReturned = prevReturned;
		this.loadSeg(SREG_CS, savedCs);
		this.cpu.eip = savedIp;
		this.loadSeg(SREG_DS, savedDs);
		this.loadSeg(SREG_ES, savedEs);
		this.cpu.ax = savedAx;
		this.cpu.bx = savedBx;
		this.cpu.cx = savedCx;
		this.cpu.dx = savedDx;
		this.cpu.si = savedSi;
		this.cpu.di = savedDi;
		this.cpu.bp = savedBp;
		this.cpu.sp = savedSp;
		this.cpu.eflags = savedFlags;

		return result;
	}

	callPascalCallback16(
		proc: NeFarAddress,
		argWords: number[],
		maxSteps = 500_000,
	): number {
		if (!proc || proc.selector === 0) return 0;
		if (this.callbackDepth > 24) return 0;

		const savedCs = this.cpu.cs;
		const savedIp = this.cpu.eip;
		const savedDs = this.cpu.ds;
		const savedEs = this.cpu.es;
		const savedAx = this.cpu.ax;
		const savedBx = this.cpu.bx;
		const savedCx = this.cpu.cx;
		const savedDx = this.cpu.dx;
		const savedSi = this.cpu.si;
		const savedDi = this.cpu.di;
		const savedBp = this.cpu.bp;
		const savedSp = this.cpu.sp;
		const savedFlags = this.cpu.eflags;
		const prevReturned = this.callbackReturned;

		this.callbackDepth++;
		this.callbackReturned = false;

		for (const w of argWords) {
			this.cpu.push16(w & 0xffff);
		}
		this.cpu.push16(WIN16_THUNK_SEL);
		this.cpu.push16(WIN16_CALLBACK_RET_OFF);

		this.loadSeg(SREG_CS, proc.selector);
		this.cpu.eip = proc.offset & 0xffff;
		this.cpu.ax = this.dgroupSelector & 0xffff;
		this.loadSeg(SREG_DS, this.dgroupSelector);

		let steps = 0;
		while (!this.callbackReturned && !this.exited && steps < maxSteps) {
			try {
				if (!this.cpu.step()) break;
			} catch (err) {
				this.callbacks.onDebugLog?.(
					`Win16 callback exception at ${this.cpu.cs.toString(16)}:${this.cpu.eip.toString(16)}: ${String(err)}`,
				);
				break;
			}
			steps++;
		}

		const result = this.cpu.ax & 0xffff;

		this.callbackDepth--;
		this.callbackReturned = prevReturned;
		this.loadSeg(SREG_CS, savedCs);
		this.cpu.eip = savedIp;
		this.loadSeg(SREG_DS, savedDs);
		this.loadSeg(SREG_ES, savedEs);
		this.cpu.ax = savedAx;
		this.cpu.bx = savedBx;
		this.cpu.cx = savedCx;
		this.cpu.dx = savedDx;
		this.cpu.si = savedSi;
		this.cpu.di = savedDi;
		this.cpu.bp = savedBp;
		this.cpu.sp = savedSp;
		this.cpu.eflags = savedFlags;

		return result;
	}

	// -----------------------------------------------------------------------
	// Software Interrupt Trap (INT 21h / Dos3Call / INT 1Ah)
	// -----------------------------------------------------------------------

	private onSoftwareIntTrap(): void {
		// Standard DOS INT 21h handler (used by CRT startup and Dos3Call).
		this.handleDosInt21();
	}

	private handleDosInt21(): void {
		const ah = (this.cpu.ax >>> 8) & 0xff;
		this.cpu.setFlag(FLAG_CF, false);
		switch (ah) {
			case 0x19: // Get current drive (2 = C:)
				this.cpu.al = 2;
				break;
			case 0x2a: { // Get date
				const now = new Date();
				this.cpu.cx = now.getFullYear();
				this.cpu.dx = (((now.getMonth() + 1) & 0xff) << 8) | (now.getDate() & 0xff);
				this.cpu.al = now.getDay();
				break;
			}
			case 0x2c: { // Get time
				let nowMs = Date.now() + this.dosClockSkewMs;
				const sec = Math.floor(nowMs / 1000);
				if (sec === this.lastDosTimeSec) {
					this.dosTimePollCount++;
					if (this.dosTimePollCount >= 8) {
						// Apps like Win 2.0/3.1 CLOCK.EXE spin-wait on INT 21h AH=2Ch for a 1-second boundary.
						this.dosClockSkewMs += 1000;
						nowMs += 1000;
						this.dosTimePollCount = 0;
					}
				} else {
					this.lastDosTimeSec = sec;
					this.dosTimePollCount = 0;
				}
				const now = new Date(nowMs);
				this.cpu.cx = ((now.getHours() & 0xff) << 8) | (now.getMinutes() & 0xff);
				this.cpu.dx = ((now.getSeconds() & 0xff) << 8) | (Math.floor(now.getMilliseconds() / 10) & 0xff);
				break;
			}
			case 0x30: // Get DOS version (5.00)
				this.cpu.ax = 0x0005;
				this.cpu.bx = 0x0000;
				this.cpu.cx = 0x0000;
				break;
			case 0x35: // Get interrupt vector -> return dummy thunk
				this.loadSeg(SREG_ES, WIN16_THUNK_SEL);
				this.cpu.bx = WIN16_INT_TRAP_OFF;
				break;
			case 0x25: // Set interrupt vector (ignore)
				break;
			case 0x3c: { // Create file (DS:DX = path, CX = attr)
				const raw = this.mem.readCString(this.cpu.ds, this.cpu.dx);
				const norm = this.normalizeDosPath(raw);
				const data = new Uint8Array(0);
				this.virtualFiles.set(norm, data);
				const fd = this.nextDosFd++;
				this.openFiles.set(fd, { data, pos: 0, name: norm });
				this.cpu.ax = fd & 0xffff;
				break;
			}
			case 0x3d: { // Open file (DS:DX = path, AL = mode)
				const raw = this.mem.readCString(this.cpu.ds, this.cpu.dx);
				const norm = this.normalizeDosPath(raw);
				const existing = this.virtualFiles.get(norm);
				if (existing) {
					const fd = this.nextDosFd++;
					this.openFiles.set(fd, { data: new Uint8Array(existing), pos: 0, name: norm });
					this.cpu.ax = fd & 0xffff;
				} else {
					this.cpu.ax = 2;
					this.cpu.setFlag(FLAG_CF, true);
				}
				break;
			}
			case 0x3e: { // Close file (BX = fd)
				const fd = this.cpu.bx & 0xffff;
				const f = this.openFiles.get(fd);
				if (f) {
					this.virtualFiles.set(f.name, f.data);
					this.openFiles.delete(fd);
				}
				this.cpu.ax = 0;
				break;
			}
			case 0x3f: { // Read file (BX = fd, CX = count, DS:DX = buf)
				const fd = this.cpu.bx & 0xffff;
				const count = this.cpu.cx & 0xffff;
				const f = this.openFiles.get(fd);
				if (!f) {
					this.cpu.ax = 6;
					this.cpu.setFlag(FLAG_CF, true);
					break;
				}
				const avail = Math.min(count, Math.max(0, f.data.byteLength - f.pos));
				if (avail > 0) {
					this.mem.writeBytes(this.cpu.ds, this.cpu.dx, f.data.subarray(f.pos, f.pos + avail));
					f.pos += avail;
				}
				this.cpu.ax = avail & 0xffff;
				break;
			}
			case 0x40: { // Write file (BX = fd, CX = count, DS:DX = buf)
				const fd = this.cpu.bx & 0xffff;
				const count = this.cpu.cx & 0xffff;
				if (fd === 1 || fd === 2) {
					this.cpu.ax = count;
					break;
				}
				const f = this.openFiles.get(fd);
				if (!f) {
					this.cpu.ax = 6;
					this.cpu.setFlag(FLAG_CF, true);
					break;
				}
				if (count === 0) {
					f.data = f.data.slice(0, f.pos);
				} else {
					const chunk = this.mem.readBytes(this.cpu.ds, this.cpu.dx, count);
					const next = new Uint8Array(Math.max(f.data.byteLength, f.pos + count));
					next.set(f.data);
					next.set(chunk, f.pos);
					f.data = next;
					f.pos += count;
				}
				this.virtualFiles.set(f.name, f.data);
				this.cpu.ax = count & 0xffff;
				break;
			}
			case 0x41: { // Delete file (DS:DX = path)
				const raw = this.mem.readCString(this.cpu.ds, this.cpu.dx);
				const norm = this.normalizeDosPath(raw);
				this.virtualFiles.delete(norm);
				this.cpu.ax = 0;
				break;
			}
			case 0x42: { // Lseek (BX = fd, AL = origin, CX:DX = signed 32-bit offset)
				const fd = this.cpu.bx & 0xffff;
				const origin = this.cpu.ax & 0xff;
				const off = (((this.cpu.cx & 0xffff) << 16) | (this.cpu.dx & 0xffff)) | 0;
				const f = this.openFiles.get(fd);
				if (!f) {
					this.cpu.ax = 6;
					this.cpu.setFlag(FLAG_CF, true);
					break;
				}
				if (origin === 0) f.pos = Math.max(0, off);
				else if (origin === 1) f.pos = Math.max(0, f.pos + off);
				else if (origin === 2) f.pos = Math.max(0, f.data.byteLength + off);
				this.cpu.ax = f.pos & 0xffff;
				this.cpu.dx = (f.pos >>> 16) & 0xffff;
				break;
			}
			case 0x44: // IOCTL
				this.cpu.dx = 0x0080;
				break;
			case 0x47: // Get current directory
				this.mem.writeCString(this.cpu.ds, this.cpu.si, 'WINDOWS', 64);
				this.cpu.ax = 0;
				break;
			case 0x4c: // Terminate process with return code
				this.exitCode = this.cpu.ax & 0xff;
				this.exited = true;
				break;
			case 0x51:
			case 0x62: // Get PSP selector
				this.cpu.bx = this.pspSelector & 0xffff;
				break;
			default:
				this.cpu.ax = 0;
				break;
		}
	}

	// -----------------------------------------------------------------------
	// Win16 API Thunk Dispatch
	// -----------------------------------------------------------------------

	private onApiThunkTrap(): void {
		// Cpu16 already consumed FE 38 01, so eip points to byte +3 of the 4-byte stub.
		const stubOff = (this.cpu.eip - 3) & 0xffff;
		const thunkId = Math.floor((stubOff - WIN16_API_THUNK_BASE_OFF) / WIN16_API_THUNK_STRIDE);
		const thunk = this.thunks[thunkId];
		if (!thunk) {
			this.farReturn(0);
			return;
		}

		const ss = this.cpu.ss;
		const sp = this.cpu.sp;
		const retIp = this.mem.readU16(ss, sp);
		const retCs = this.mem.readU16(ss, sp + 2);
		const argBase = (sp + 4) & 0xffff;

		const mod = thunk.moduleName;
		const apiName =
			thunk.procName ??
			(thunk.ordinal != null ? resolveWin16OrdinalName(mod, thunk.ordinal) : null) ??
			`#${thunk.ordinal ?? 0}`;

		// Dispatch by module.
		const res = this.dispatchApi(mod, apiName, ss, argBase, retCs, retIp, sp);
		if (res.suspended) {
			// GetMessage suspended execution while waiting for UI input.
			return;
		}
		if (res.customReturn) {
			// InitTask / Dos3Call set their own registers; still pop far return address + argBytes.
			this.loadSeg(SREG_CS, retCs);
			this.cpu.eip = retIp;
			this.cpu.sp = (sp + 4 + res.argBytes) & 0xffff;
			return;
		}

		if (res.is32) {
			this.cpu.ax = res.retVal & 0xffff;
			this.cpu.dx = (res.retVal >>> 16) & 0xffff;
		} else {
			this.cpu.ax = res.retVal & 0xffff;
		}
		this.loadSeg(SREG_CS, retCs);
		this.cpu.eip = retIp;
		this.cpu.sp = (sp + 4 + res.argBytes) & 0xffff;
	}

	private farReturn(argBytes: number): void {
		const ss = this.cpu.ss;
		const sp = this.cpu.sp;
		const retIp = this.mem.readU16(ss, sp);
		const retCs = this.mem.readU16(ss, sp + 2);
		this.loadSeg(SREG_CS, retCs);
		this.cpu.eip = retIp;
		this.cpu.sp = (sp + 4 + argBytes) & 0xffff;
	}

	// Pascal stack argument readers:
	// Given totalArgBytes and the byte offset from the FIRST argument (0 = first arg):
	// The first arg is at argBase + totalArgBytes - size.
	private pU16(ss: number, argBase: number, totalBytes: number, paramOffFromStart: number): number {
		return this.mem.readU16(ss, (argBase + totalBytes - paramOffFromStart - 2) & 0xffff);
	}

	private pI16(ss: number, argBase: number, totalBytes: number, paramOffFromStart: number): number {
		const v = this.pU16(ss, argBase, totalBytes, paramOffFromStart);
		return v >= 0x8000 ? v - 0x10000 : v;
	}

	private pU32(ss: number, argBase: number, totalBytes: number, paramOffFromStart: number): number {
		return this.mem.readU32(ss, (argBase + totalBytes - paramOffFromStart - 4) & 0xffff);
	}

	private pPtr(ss: number, argBase: number, totalBytes: number, paramOffFromStart: number): NeFarAddress {
		const off = (argBase + totalBytes - paramOffFromStart - 4) & 0xffff;
		return {
			offset: this.mem.readU16(ss, off),
			selector: this.mem.readU16(ss, (off + 2) & 0xffff),
		};
	}

	private dispatchApi(
		mod: string,
		name: string,
		ss: number,
		argBase: number,
		retCs: number,
		retIp: number,
		sp: number,
	): { argBytes: number; retVal: number; is32?: boolean; customReturn?: boolean; suspended?: boolean } {
		switch (mod) {
			case 'KERNEL':
				return this.dispatchKernel(name, ss, argBase, retCs, retIp, sp);
			case 'USER':
				return this.dispatchUser(name, ss, argBase, retCs, retIp, sp);
			case 'GDI':
				return this.dispatchGdi(name, ss, argBase);
			case 'KEYBOARD':
				return this.dispatchKeyboard(name, ss, argBase);
			case 'SHELL':
				return this.dispatchShell(name, ss, argBase);
			case 'COMMDLG':
				return this.dispatchCommDlg(name, ss, argBase);
			case 'WIN87EM':
				return { argBytes: 0, retVal: 0 };
			case 'SYSTEM':
				if (name === 'GetSystemmsecCount') {
					return { argBytes: 0, retVal: (Date.now() - this.startTimeMs) >>> 0, is32: true };
				}
				return this.unresolvedApi(mod, name);
			case 'SOUND': {
				// no PC speaker voices: OpenSound reports none, the rest succeed silently
				const sig = win16ApiByName(mod, name);
				const retVal = name === 'OpenSound' ? 0xffff : 0;
				return { argBytes: sig?.argBytes ?? 0, retVal, is32: sig?.ret32 ?? false };
			}
			case 'OLECLI': {
				if (name === '#41' || name === 'OleRegisterClientDoc') {
					const lpLhDoc = this.pPtr(ss, argBase, 16, 12);
					if (lpLhDoc.selector) this.mem.writeU32(lpLhDoc.selector, lpLhDoc.offset, 1);
					return { argBytes: 16, retVal: 0 };
				}
				if (name === '#42' || name === 'OleRevokeClientDoc') {
					return { argBytes: 4, retVal: 0 };
				}
				return this.unresolvedApi(mod, name);
			}
			default:
				return this.unresolvedApi(mod, name);
		}
	}

	// an API without a handler still pops its pascal arguments and returns 0, so the caller's stack
	// stays balanced; the argument size comes from the generated signature table
	private unresolvedApi(mod: string, name: string): { argBytes: number; retVal: number; is32?: boolean } {
		this.recordUnresolved(`${mod}!${name}`);
		const sig = win16ApiByName(mod, name);
		return { argBytes: sig?.argBytes ?? 0, retVal: 0, is32: sig?.ret32 ?? false };
	}

	// the GDI engine reads DIB headers and bits by linear address; Win16 linear addresses are offsets
	// into DosMemory's RAM, so a view over that buffer serves as its guest memory
	private linearMemoryView: GuestMemory | null = null;

	private linearMemory(): GuestMemory {
		if (this.linearMemoryView) return this.linearMemoryView;
		const dm = this.mem.memory;
		const ram = dm.ram;
		const dv = dm.ramView;
		const view = {
			u8: ram,
			u32: dm.ram32,
			readU8: (a: number) => ram[a >>> 0] ?? 0,
			readU16: (a: number) => (a + 1 < ram.length ? dv.getUint16(a >>> 0, true) : 0),
			readI16: (a: number) => (a + 1 < ram.length ? dv.getInt16(a >>> 0, true) : 0),
			readU32: (a: number) => (a + 3 < ram.length ? dv.getUint32(a >>> 0, true) : 0),
			readI32: (a: number) => (a + 3 < ram.length ? dv.getInt32(a >>> 0, true) : 0),
		};
		this.linearMemoryView = view as unknown as GuestMemory;
		return this.linearMemoryView;
	}

	private adjustWindowRect16(lpRect: NeFarAddress, style: number, hasMenu: boolean): void {
		if (!lpRect.selector) return;
		const left = this.mem.readI16(lpRect.selector, lpRect.offset);
		const top = this.mem.readI16(lpRect.selector, lpRect.offset + 2);
		const right = this.mem.readI16(lpRect.selector, lpRect.offset + 4);
		const bottom = this.mem.readI16(lpRect.selector, lpRect.offset + 6);
		const hasCaption = (style & 0x00c0_0000) === 0x00c0_0000;
		const border = (style & 0x0004_0000) !== 0 ? 4 : (style & 0x0080_0000) !== 0 ? 1 : 0;
		const topPad = border + (hasCaption ? 19 : 0) + (hasMenu ? 19 : 0);
		this.mem.writeU16(lpRect.selector, lpRect.offset, (left - border) & 0xffff);
		this.mem.writeU16(lpRect.selector, lpRect.offset + 2, (top - topPad) & 0xffff);
		this.mem.writeU16(lpRect.selector, lpRect.offset + 4, (right + border) & 0xffff);
		this.mem.writeU16(lpRect.selector, lpRect.offset + 6, (bottom + border) & 0xffff);
	}

	private recordUnresolved(sig: string): void {
		if (!this.unresolvedCalls.includes(sig)) {
			this.unresolvedCalls.push(sig);
			this.callbacks.onDebugLog?.(`Win16 unresolved API: ${sig}`);
		}
	}

	// -----------------------------------------------------------------------
	// KERNEL API Implementation
	// -----------------------------------------------------------------------

	private dispatchKernel(
		name: string,
		ss: number,
		argBase: number,
		retCs: number,
		retIp: number,
		sp: number,
	): { argBytes: number; retVal: number; is32?: boolean; customReturn?: boolean; suspended?: boolean } {
		switch (name) {
			case 'InitTask': {
				// Returns: AX=1, CX=stackLimit, DX=nCmdShow(1), ES:BX=lpCmdLine, SI=hPrevInst(0), DI=hInstance
				this.cpu.ax = 1;
				this.cpu.cx = this.mem.readU16(this.dgroupSelector, 0x000c);
				this.cpu.dx = 1; // SW_SHOWNORMAL
				this.cpu.si = 0; // hPrevInstance
				this.cpu.di = this.hInstance & 0xffff;
				this.loadSeg(SREG_ES, this.cmdLinePtr.selector);
				this.cpu.bx = this.cmdLinePtr.offset & 0xffff;
				return { argBytes: 0, retVal: 1, customReturn: true };
			}
			case 'WaitEvent':
				return { argBytes: 2, retVal: 0 };
			case 'GetVersion':
				// AL=3 (Win major), AH=10 (Win 3.10 minor), DL=5 (DOS major), DH=0 (DOS minor)
				return { argBytes: 0, retVal: 0x0005_0a03, is32: true };
			case 'GetWinFlags':
				return { argBytes: 0, retVal: WINFLAGS_31, is32: true };
			case 'GetCurrentTask':
				return { argBytes: 0, retVal: this.hInstance };
			case 'FatalExit':
				this.exitCode = this.pI16(ss, argBase, 2, 0);
				this.exited = true;
				return { argBytes: 2, retVal: 0 };
			case 'ExitKernel':
				this.exitCode = this.pI16(ss, argBase, 2, 0);
				this.exited = true;
				return { argBytes: 2, retVal: 0 };
			case 'FatalAppExit': {
				const lpText = this.pPtr(ss, argBase, 6, 2);
				const text = this.mem.readCString(lpText.selector, lpText.offset);
				this.callbacks.onDebugLog?.(`FatalAppExit: ${text}`);
				this.exited = true;
				return { argBytes: 6, retVal: 0 };
			}
			case 'LocalInit': {
				const seg = this.pU16(ss, argBase, 6, 0) || this.cpu.ds;
				const start = this.pU16(ss, argBase, 6, 2);
				const end = this.pU16(ss, argBase, 6, 4);
				if (start > 0 && end > start) {
					this.localHeapBase = start;
					this.localHeapTop = start;
					this.localHeapLimit = end;
				}
				if (seg) {
					this.mem.writeU16(seg, 0x0004, this.localHeapBase);
				}
				return { argBytes: 6, retVal: 1 };
			}
			case 'LocalAlloc': {
				const flags = this.pU16(ss, argBase, 4, 0);
				const bytes = Math.max(2, this.pU16(ss, argBase, 4, 2));
				const aligned = (bytes + 3) & ~3;
				const isMoveable = (flags & 0x0002) !== 0;
				if (this.localHeapTop + aligned + (isMoveable ? 8 : 0) > this.localHeapLimit) {
					return { argBytes: 4, retVal: 0 };
				}
				const dataOff = (this.localHeapTop + 3) & ~3;
				this.localHeapTop = dataOff + aligned;
				if ((flags & 0x0040) !== 0) {
					for (let i = 0; i < aligned; i++) this.mem.writeU8(this.dgroupSelector, dataOff + i, 0);
				}
				let handle = dataOff;
				if (isMoveable) {
					handle = this.allocLocalHandleSlot(dataOff, flags);
					if (!handle) return { argBytes: 4, retVal: 0 };
				}
				this.localBlocks.set(handle, { offset: dataOff, size: bytes, flags, lockCount: 0 });
				return { argBytes: 4, retVal: handle };
			}
			case 'LocalReAlloc': {
				const hMem = this.pU16(ss, argBase, 6, 0);
				const newBytes = Math.max(2, this.pU16(ss, argBase, 6, 2));
				const flags = this.pU16(ss, argBase, 6, 4);
				const old = this.localBlocks.get(hMem);
				if (!old) return { argBytes: 6, retVal: 0 };
				const isMoveable = (old.flags & 0x0002) !== 0 || (hMem & 2) !== 0;
				if (newBytes <= old.size) {
					old.size = newBytes;
					return { argBytes: 6, retVal: hMem };
				}
				const aligned = (newBytes + 3) & ~3;
				const oldAligned = (old.size + 3) & ~3;
				// Fast path: grow in place if at top of local heap.
				if (old.offset + oldAligned === this.localHeapTop && old.offset + aligned <= this.localHeapLimit) {
					if ((flags & 0x0040) !== 0) {
						for (let i = old.size; i < aligned; i++) {
							this.mem.writeU8(this.dgroupSelector, old.offset + i, 0);
						}
					}
					this.localHeapTop = old.offset + aligned;
					old.size = newBytes;
					return { argBytes: 6, retVal: hMem };
				}
				if (this.localHeapTop + aligned > this.localHeapLimit) {
					return { argBytes: 6, retVal: 0 };
				}
				const newOff = (this.localHeapTop + 3) & ~3;
				this.localHeapTop = newOff + aligned;
				const oldData = this.mem.readBytes(this.dgroupSelector, old.offset, old.size);
				this.mem.writeBytes(this.dgroupSelector, newOff, oldData);
				if ((flags & 0x0040) !== 0) {
					for (let i = old.size; i < aligned; i++) this.mem.writeU8(this.dgroupSelector, newOff + i, 0);
				}
				if (isMoveable) {
					// Preserve handle and update indirect pointer *(WORD*)hMem = newOff.
					old.offset = newOff;
					old.size = newBytes;
					this.mem.writeU16(this.dgroupSelector, hMem, newOff & 0xffff);
					return { argBytes: 6, retVal: hMem };
				}
				this.localBlocks.delete(hMem);
				this.localBlocks.set(newOff, { offset: newOff, size: newBytes, flags, lockCount: old.lockCount });
				return { argBytes: 6, retVal: newOff };
			}
			case 'LocalFree': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				const blk = this.localBlocks.get(hMem);
				if (blk) {
					const aligned = (blk.size + 3) & ~3;
					if (blk.offset + aligned === this.localHeapTop) {
						this.localHeapTop = blk.offset;
					}
					if ((blk.flags & 0x0002) !== 0 || (hMem & 2) !== 0) {
						this.mem.writeU16(this.dgroupSelector, hMem, 0);
						this.freeLocalHandles.push(hMem);
					}
					this.localBlocks.delete(hMem);
				}
				return { argBytes: 2, retVal: 0 };
			}
			case 'LocalLock': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				const blk = this.localBlocks.get(hMem);
				if (blk) {
					blk.lockCount++;
					if ((blk.flags & 0x0002) !== 0 || (hMem & 2) !== 0) {
						this.mem.writeU8(this.dgroupSelector, (hMem + 2) & 0xffff, blk.lockCount & 0xff);
					}
					return { argBytes: 2, retVal: blk.offset };
				}
				return { argBytes: 2, retVal: hMem };
			}
			case 'LocalUnlock': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				const blk = this.localBlocks.get(hMem);
				if (blk && blk.lockCount > 0) {
					blk.lockCount--;
					if ((blk.flags & 0x0002) !== 0 || (hMem & 2) !== 0) {
						this.mem.writeU8(this.dgroupSelector, (hMem + 2) & 0xffff, blk.lockCount & 0xff);
					}
				}
				return { argBytes: 2, retVal: 0 };
			}
			case 'LocalSize': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.localBlocks.get(hMem)?.size ?? 0 };
			}
			case 'LocalHandle': {
				const pMem = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: pMem };
			}
			case 'LocalFlags': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				const blk = this.localBlocks.get(hMem);
				return { argBytes: 2, retVal: blk ? (blk.lockCount & 0xff) : 0 };
			}
			case 'LocalCompact':
				return { argBytes: 2, retVal: Math.max(0, this.localHeapLimit - this.localHeapTop) };
			case 'LocalNotify':
				return { argBytes: 4, retVal: 0, is32: true };
			case 'GlobalAlloc': {
				const flags = this.pU16(ss, argBase, 6, 0);
				const dwBytes = Math.max(16, this.pU32(ss, argBase, 6, 2));
				const blk = this.mem.allocBlock(dwBytes, false);
				this.globalBlocks.set(blk.selector, {
					selector: blk.selector,
					base: blk.base,
					size: dwBytes,
					flags,
					lockCount: 0,
					selectorCount: blk.selectorCount,
				});
				return { argBytes: 6, retVal: blk.selector };
			}
			case 'GlobalReAlloc': {
				const hMem = this.pU16(ss, argBase, 8, 0);
				const dwBytes = Math.max(16, this.pU32(ss, argBase, 8, 2));
				const flags = this.pU16(ss, argBase, 8, 6);
				const old = this.globalBlocks.get(hMem);
				if (!old) return { argBytes: 8, retVal: 0 };
				if (dwBytes <= old.size) {
					old.size = dwBytes;
					return { argBytes: 8, retVal: hMem };
				}
				const blk = this.mem.allocBlock(dwBytes, false);
				const copyLen = Math.min(old.size, dwBytes);
				this.mem.memory.ram.copyWithin(blk.base, old.base, old.base + copyLen);
				this.globalBlocks.set(blk.selector, {
					selector: blk.selector,
					base: blk.base,
					size: dwBytes,
					flags,
					lockCount: old.lockCount,
					selectorCount: blk.selectorCount,
				});
				return { argBytes: 8, retVal: blk.selector };
			}
			case 'GlobalFree': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				this.globalBlocks.delete(hMem);
				return { argBytes: 2, retVal: 0 };
			}
			case 'GlobalLock': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				if (!hMem) return { argBytes: 2, retVal: 0, is32: true };
				const blk = this.globalBlocks.get(hMem);
				if (blk) blk.lockCount++;
				return { argBytes: 2, retVal: (hMem << 16) >>> 0, is32: true };
			}
			case 'GlobalUnlock': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				const blk = this.globalBlocks.get(hMem);
				if (blk && blk.lockCount > 0) blk.lockCount--;
				return { argBytes: 2, retVal: 0 };
			}
			case 'GlobalSize': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				const blk = this.globalBlocks.get(hMem);
				return { argBytes: 2, retVal: blk?.size ?? 0, is32: true };
			}
			case 'GlobalHandle': {
				const sel = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: (((sel & 0xffff) << 16) | (sel & 0xffff)) >>> 0, is32: true };
			}
			case 'GlobalFlags': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				const blk = this.globalBlocks.get(hMem);
				return { argBytes: 2, retVal: blk ? (blk.lockCount & 0xff) : 0 };
			}
			case 'LockSegment': {
				const seg = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: seg === 0xffff ? this.cpu.ds : seg };
			}
			case 'UnlockSegment':
				return { argBytes: 2, retVal: 0 };
			case 'GlobalCompact':
				return { argBytes: 4, retVal: 0x0010_0000, is32: true };
			case 'GetModuleHandle': {
				const lpName = this.pPtr(ss, argBase, 4, 0);
				if (lpName.selector) {
					const mod = this.mem.readCString(lpName.selector, lpName.offset).toUpperCase().replace(/\.(EXE|DLL)$/, '');
					for (const [h, m] of this.systemModuleHandles) {
						if (m === mod) return { argBytes: 4, retVal: h };
					}
				}
				return { argBytes: 4, retVal: this.hModule };
			}
			case 'GetModuleUsage':
				return { argBytes: 2, retVal: 1 };
			case 'GetModuleFileName': {
				const lpBuf = this.pPtr(ss, argBase, 8, 2);
				const nSize = this.pU16(ss, argBase, 8, 6);
				const written = this.mem.writeCString(lpBuf.selector, lpBuf.offset, this.exeFileName, nSize);
				return { argBytes: 8, retVal: written };
			}
			case 'GetProcAddress': {
				const hMod = this.pU16(ss, argBase, 6, 0);
				const lpProc = this.pPtr(ss, argBase, 6, 2);
				const sysMod = this.systemModuleHandles.get(hMod);
				if (sysMod) {
					const target =
						lpProc.selector === 0
							? ({ kind: 'ordinal', ordinal: lpProc.offset } as const)
							: ({ kind: 'name', procName: this.mem.readCString(lpProc.selector, lpProc.offset) } as const);
					const addr = this.resolveImportAddress(sysMod, target);
					return { argBytes: 6, retVal: ((addr.selector << 16) | addr.offset) >>> 0, is32: true };
				}
				if (lpProc.selector === 0) {
					const entry = this.image.entries.find((e) => e.ordinal === lpProc.offset);
					if (entry) {
						const sel = this.segmentSelectors.get(entry.segmentNumber) ?? 0;
						return { argBytes: 6, retVal: ((sel << 16) | entry.offset) >>> 0, is32: true };
					}
				} else {
					const procName = this.mem.readCString(lpProc.selector, lpProc.offset).toUpperCase();
					const neName =
						this.image.residentNames.find((n) => n.name.toUpperCase() === procName) ??
						this.image.nonResidentNames.find((n) => n.name.toUpperCase() === procName);
					if (neName) {
						const entry = this.image.entries.find((e) => e.ordinal === neName.ordinal);
						if (entry) {
							const sel = this.segmentSelectors.get(entry.segmentNumber) ?? 0;
							return { argBytes: 6, retVal: ((sel << 16) | entry.offset) >>> 0, is32: true };
						}
					}
				}
				return { argBytes: 6, retVal: 0, is32: true };
			}
			case 'LocalHandleDelta': {
				const delta = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: delta || 32 };
			}
			case 'MakeProcInstance': {
				const lpProc = this.pPtr(ss, argBase, 6, 0);
				const hInst = this.pU16(ss, argBase, 6, 4) || this.hInstance;
				const thunk = this.mem.allocProcInstanceThunk(lpProc.selector, lpProc.offset, hInst);
				return { argBytes: 6, retVal: ((thunk.selector << 16) | thunk.offset) >>> 0, is32: true };
			}
			case 'FreeProcInstance':
				return { argBytes: 4, retVal: 0 };
			case 'GetInstanceData': {
				const pData = this.pU16(ss, argBase, 6, 2);
				const nCount = this.pU16(ss, argBase, 6, 4);
				// Single instance: data already in DGROUP.
				void pData;
				return { argBytes: 6, retVal: nCount };
			}
			case 'GetProfileInt': {
				const lpApp = this.pPtr(ss, argBase, 10, 0);
				const lpKey = this.pPtr(ss, argBase, 10, 4);
				const nDefault = this.pI16(ss, argBase, 10, 8);
				const key = `win.ini|${this.mem.readCString(lpApp.selector, lpApp.offset).toLowerCase()}|${this.mem.readCString(lpKey.selector, lpKey.offset).toLowerCase()}`;
				const val = this.profileStore.get(key);
				if (val == null) return { argBytes: 10, retVal: nDefault & 0xffff };
				const parsed = Number.parseInt(val, 10);
				return { argBytes: 10, retVal: (Number.isNaN(parsed) ? nDefault : parsed) & 0xffff };
			}
			case 'GetProfileString': {
				const lpApp = this.pPtr(ss, argBase, 18, 0);
				const lpKey = this.pPtr(ss, argBase, 18, 4);
				const lpDef = this.pPtr(ss, argBase, 18, 8);
				const lpRet = this.pPtr(ss, argBase, 18, 12);
				const nSize = this.pU16(ss, argBase, 18, 16);
				const appStr = this.mem.readCString(lpApp.selector, lpApp.offset);
				const keyStr = this.mem.readCString(lpKey.selector, lpKey.offset);
				const defStr = lpDef.selector ? this.mem.readCString(lpDef.selector, lpDef.offset) : '';
				const val = this.readProfileString('win.ini', appStr, keyStr) ?? defStr;
				const written = this.mem.writeCString(lpRet.selector, lpRet.offset, val, nSize);
				return { argBytes: 18, retVal: written };
			}
			case 'WriteProfileString': {
				const lpApp = this.pPtr(ss, argBase, 12, 0);
				const lpKey = this.pPtr(ss, argBase, 12, 4);
				const lpVal = this.pPtr(ss, argBase, 12, 8);
				if (lpApp.selector && lpKey.selector) {
					const appStr = this.mem.readCString(lpApp.selector, lpApp.offset);
					const keyStr = this.mem.readCString(lpKey.selector, lpKey.offset);
					const valStr = lpVal.selector ? this.mem.readCString(lpVal.selector, lpVal.offset) : null;
					this.writeProfileString('win.ini', appStr, keyStr, valStr);
				}
				return { argBytes: 12, retVal: 1 };
			}
			case 'GetPrivateProfileInt': {
				const lpApp = this.pPtr(ss, argBase, 14, 0);
				const lpKey = this.pPtr(ss, argBase, 14, 4);
				const nDefault = this.pI16(ss, argBase, 14, 8);
				const lpFile = this.pPtr(ss, argBase, 14, 10);
				const file = this.mem.readCString(lpFile.selector, lpFile.offset).toLowerCase();
				const k = `${file}|${this.mem.readCString(lpApp.selector, lpApp.offset).toLowerCase()}|${this.mem.readCString(lpKey.selector, lpKey.offset).toLowerCase()}`;
				const val = this.profileStore.get(k);
				const parsed = val != null ? Number.parseInt(val, 10) : NaN;
				return { argBytes: 14, retVal: (Number.isNaN(parsed) ? nDefault : parsed) & 0xffff };
			}
			case 'GetPrivateProfileString': {
				const lpApp = this.pPtr(ss, argBase, 22, 0);
				const lpKey = this.pPtr(ss, argBase, 22, 4);
				const lpDef = this.pPtr(ss, argBase, 22, 8);
				const lpRet = this.pPtr(ss, argBase, 22, 12);
				const nSize = this.pU16(ss, argBase, 22, 16);
				const lpFile = this.pPtr(ss, argBase, 22, 18);
				const file = this.mem.readCString(lpFile.selector, lpFile.offset);
				const appStr = this.mem.readCString(lpApp.selector, lpApp.offset);
				const keyStr = this.mem.readCString(lpKey.selector, lpKey.offset);
				const defStr = lpDef.selector ? this.mem.readCString(lpDef.selector, lpDef.offset) : '';
				const val = this.readProfileString(file, appStr, keyStr) ?? defStr;
				const written = this.mem.writeCString(lpRet.selector, lpRet.offset, val, nSize);
				return { argBytes: 22, retVal: written };
			}
			case 'WritePrivateProfileString': {
				const lpApp = this.pPtr(ss, argBase, 16, 0);
				const lpKey = this.pPtr(ss, argBase, 16, 4);
				const lpVal = this.pPtr(ss, argBase, 16, 8);
				const lpFile = this.pPtr(ss, argBase, 16, 12);
				if (lpApp.selector && lpKey.selector && lpFile.selector) {
					const file = this.mem.readCString(lpFile.selector, lpFile.offset);
					const appStr = this.mem.readCString(lpApp.selector, lpApp.offset);
					const keyStr = this.mem.readCString(lpKey.selector, lpKey.offset);
					const valStr = lpVal.selector ? this.mem.readCString(lpVal.selector, lpVal.offset) : null;
					this.writeProfileString(file, appStr, keyStr, valStr);
				}
				return { argBytes: 16, retVal: 1 };
			}
			case 'FindResource': {
				const lpName = this.pPtr(ss, argBase, 10, 2);
				const lpType = this.pPtr(ss, argBase, 10, 6);
				const resId = lpName.selector === 0 ? lpName.offset : this.mem.readCString(lpName.selector, lpName.offset);
				const typeId = lpType.selector === 0 ? lpType.offset : this.mem.readCString(lpType.selector, lpType.offset);
				const entry = findNeResource(this.image, typeId, resId);
				if (!entry) return { argBytes: 10, retVal: 0 };
				const hRsrc = this.nextResHandle++;
				this.resHandles.set(hRsrc, { data: entry.data });
				return { argBytes: 10, retVal: hRsrc };
			}
			case 'LoadResource': {
				const hRsrc = this.pU16(ss, argBase, 4, 2);
				const entry = this.resHandles.get(hRsrc);
				if (!entry) return { argBytes: 4, retVal: 0 };
				if (!entry.selector) {
					const blk = this.mem.allocBlock(Math.max(16, entry.data.byteLength), false);
					this.mem.memory.ram.set(entry.data, blk.base);
					entry.selector = blk.selector;
					this.globalBlocks.set(blk.selector, {
						selector: blk.selector,
						base: blk.base,
						size: entry.data.byteLength,
						flags: 0,
						lockCount: 1,
						selectorCount: blk.selectorCount,
					});
				}
				return { argBytes: 4, retVal: entry.selector };
			}
			case 'LockResource': {
				const hResData = this.pU16(ss, argBase, 2, 0);
				if (!hResData) return { argBytes: 2, retVal: 0, is32: true };
				return { argBytes: 2, retVal: (hResData << 16) >>> 0, is32: true };
			}
			case 'FreeResource':
				return { argBytes: 2, retVal: 0 };
			case 'AccessResource': {
				const hRsrc = this.pU16(ss, argBase, 4, 2);
				const entry = this.resHandles.get(hRsrc);
				if (!entry) return { argBytes: 4, retVal: 0xffff };
				const fd = this.nextDosFd++;
				this.openFiles.set(fd, { data: entry.data, pos: 0, name: `rsrc_${hRsrc}` });
				return { argBytes: 4, retVal: fd };
			}
			case 'SizeofResource': {
				const hRsrc = this.pU16(ss, argBase, 4, 2);
				return { argBytes: 4, retVal: this.resHandles.get(hRsrc)?.data.byteLength ?? 0, is32: true };
			}
			case 'OpenFile': {
				const lpFileName = this.pPtr(ss, argBase, 10, 0);
				const lpReOpen = this.pPtr(ss, argBase, 10, 4);
				const wStyle = this.pU16(ss, argBase, 10, 8);
				const OF_PARSE = 0x0100;
				const OF_DELETE = 0x0200;
				const OF_CREATE = 0x1000;
				const OF_EXIST = 0x4000;
				const OF_REOPEN = 0x8000;

				let rawPath = '';
				if ((wStyle & OF_REOPEN) !== 0 && lpReOpen.selector) {
					rawPath = this.mem.readCString(lpReOpen.selector, (lpReOpen.offset + 8) & 0xffff);
				} else if (lpFileName.selector) {
					rawPath = this.mem.readCString(lpFileName.selector, lpFileName.offset);
				}
				const norm = this.normalizeDosPath(rawPath);
				const writeOfStruct = (errCode: number) => {
					if (!lpReOpen.selector) return;
					this.mem.writeU8(lpReOpen.selector, lpReOpen.offset + 0, 136);
					this.mem.writeU8(lpReOpen.selector, lpReOpen.offset + 1, 1);
					this.mem.writeU16(lpReOpen.selector, lpReOpen.offset + 2, errCode & 0xffff);
					this.mem.writeU16(lpReOpen.selector, lpReOpen.offset + 4, 0);
					this.mem.writeU16(lpReOpen.selector, lpReOpen.offset + 6, 0);
					this.mem.writeCString(lpReOpen.selector, (lpReOpen.offset + 8) & 0xffff, norm, 128);
				};

				if ((wStyle & OF_PARSE) !== 0) {
					writeOfStruct(0);
					return { argBytes: 10, retVal: 0 };
				}
				if ((wStyle & OF_DELETE) !== 0) {
					const existed = this.virtualFiles.delete(norm);
					writeOfStruct(existed ? 0 : 2);
					return { argBytes: 10, retVal: existed ? 0 : 0xffff };
				}
				if ((wStyle & OF_EXIST) !== 0) {
					const exists = this.virtualFiles.has(norm);
					writeOfStruct(exists ? 0 : 2);
					return { argBytes: 10, retVal: exists ? 1 : 0xffff };
				}
				if ((wStyle & OF_CREATE) !== 0) {
					const data = new Uint8Array(0);
					this.virtualFiles.set(norm, data);
					const fd = this.nextDosFd++;
					this.openFiles.set(fd, { data, pos: 0, name: norm });
					writeOfStruct(0);
					return { argBytes: 10, retVal: fd };
				}
				const existing = this.virtualFiles.get(norm);
				if (existing) {
					const fd = this.nextDosFd++;
					this.openFiles.set(fd, { data: new Uint8Array(existing), pos: 0, name: norm });
					writeOfStruct(0);
					return { argBytes: 10, retVal: fd };
				}
				writeOfStruct(2);
				return { argBytes: 10, retVal: 0xffff };
			}
			case '_lopen': {
				const lpPath = this.pPtr(ss, argBase, 6, 0);
				const raw = lpPath.selector ? this.mem.readCString(lpPath.selector, lpPath.offset) : '';
				const norm = this.normalizeDosPath(raw);
				const existing = this.virtualFiles.get(norm);
				if (!existing) return { argBytes: 6, retVal: 0xffff };
				const fd = this.nextDosFd++;
				this.openFiles.set(fd, { data: new Uint8Array(existing), pos: 0, name: norm });
				return { argBytes: 6, retVal: fd };
			}
			case '_lcreat': {
				const lpPath = this.pPtr(ss, argBase, 6, 0);
				const raw = lpPath.selector ? this.mem.readCString(lpPath.selector, lpPath.offset) : '';
				const norm = this.normalizeDosPath(raw);
				const data = new Uint8Array(0);
				this.virtualFiles.set(norm, data);
				const fd = this.nextDosFd++;
				this.openFiles.set(fd, { data, pos: 0, name: norm });
				return { argBytes: 6, retVal: fd };
			}
			case '_lclose': {
				const fd = this.pU16(ss, argBase, 2, 0);
				const f = this.openFiles.get(fd);
				if (f) {
					this.virtualFiles.set(f.name, f.data);
					this.openFiles.delete(fd);
				}
				return { argBytes: 2, retVal: 0 };
			}
			case '_lread': {
				const fd = this.pU16(ss, argBase, 8, 0);
				const lpBuf = this.pPtr(ss, argBase, 8, 2);
				const count = this.pU16(ss, argBase, 8, 6);
				const f = this.openFiles.get(fd);
				if (!f) return { argBytes: 8, retVal: 0xffff };
				const avail = Math.min(count, Math.max(0, f.data.byteLength - f.pos));
				if (avail > 0) {
					this.mem.writeBytes(lpBuf.selector, lpBuf.offset, f.data.subarray(f.pos, f.pos + avail));
					f.pos += avail;
				}
				return { argBytes: 8, retVal: avail };
			}
			case '_lwrite': {
				const fd = this.pU16(ss, argBase, 8, 0);
				const lpBuf = this.pPtr(ss, argBase, 8, 2);
				const count = this.pU16(ss, argBase, 8, 6);
				const f = this.openFiles.get(fd);
				if (!f) return { argBytes: 8, retVal: 0xffff };
				const chunk = this.mem.readBytes(lpBuf.selector, lpBuf.offset, count);
				const next = new Uint8Array(Math.max(f.data.byteLength, f.pos + count));
				next.set(f.data);
				next.set(chunk, f.pos);
				f.data = next;
				f.pos += count;
				this.virtualFiles.set(f.name, f.data);
				return { argBytes: 8, retVal: count };
			}
			case '_llseek': {
				const fd = this.pU16(ss, argBase, 8, 0);
				const lOff = this.pU32(ss, argBase, 8, 2) | 0;
				const origin = this.pU16(ss, argBase, 8, 6);
				const f = this.openFiles.get(fd);
				if (!f) return { argBytes: 8, retVal: 0xffff_ffff, is32: true };
				if (origin === 0) f.pos = Math.max(0, lOff);
				else if (origin === 1) f.pos = Math.max(0, f.pos + lOff);
				else if (origin === 2) f.pos = Math.max(0, f.data.byteLength + lOff);
				return { argBytes: 8, retVal: f.pos >>> 0, is32: true };
			}
			case 'lstrcmp': {
				const s1 = this.pPtr(ss, argBase, 8, 0);
				const s2 = this.pPtr(ss, argBase, 8, 4);
				const a = this.mem.readCString(s1.selector, s1.offset);
				const b = this.mem.readCString(s2.selector, s2.offset);
				return { argBytes: 8, retVal: (a < b ? -1 : a > b ? 1 : 0) & 0xffff };
			}
			case 'lstrcmpi': {
				const s1 = this.pPtr(ss, argBase, 8, 0);
				const s2 = this.pPtr(ss, argBase, 8, 4);
				const a = this.mem.readCString(s1.selector, s1.offset).toLowerCase();
				const b = this.mem.readCString(s2.selector, s2.offset).toLowerCase();
				return { argBytes: 8, retVal: (a < b ? -1 : a > b ? 1 : 0) & 0xffff };
			}
			case 'lstrcpy': {
				const dst = this.pPtr(ss, argBase, 8, 0);
				const src = this.pPtr(ss, argBase, 8, 4);
				const text = this.mem.readCString(src.selector, src.offset);
				this.mem.writeCString(dst.selector, dst.offset, text, 65535);
				return { argBytes: 8, retVal: ((dst.selector << 16) | dst.offset) >>> 0, is32: true };
			}
			case 'lstrcpyn': {
				const dst = this.pPtr(ss, argBase, 10, 0);
				const src = this.pPtr(ss, argBase, 10, 4);
				const maxLen = this.pU16(ss, argBase, 10, 8);
				const text = this.mem.readCString(src.selector, src.offset);
				this.mem.writeCString(dst.selector, dst.offset, text, maxLen);
				return { argBytes: 10, retVal: ((dst.selector << 16) | dst.offset) >>> 0, is32: true };
			}
			case 'lstrcat': {
				const dst = this.pPtr(ss, argBase, 8, 0);
				const src = this.pPtr(ss, argBase, 8, 4);
				const a = this.mem.readCString(dst.selector, dst.offset);
				const b = this.mem.readCString(src.selector, src.offset);
				this.mem.writeCString(dst.selector, dst.offset, a + b, 65535);
				return { argBytes: 8, retVal: ((dst.selector << 16) | dst.offset) >>> 0, is32: true };
			}
			case 'lstrlen': {
				const s = this.pPtr(ss, argBase, 4, 0);
				return { argBytes: 4, retVal: this.mem.readCString(s.selector, s.offset).length };
			}
			case 'AnsiNext': {
				const p = this.pPtr(ss, argBase, 4, 0);
				const ch = p.selector ? this.mem.readU8(p.selector, p.offset) : 0;
				const nextOff = ch !== 0 ? (p.offset + 1) & 0xffff : p.offset;
				return { argBytes: 4, retVal: ((p.selector << 16) | nextOff) >>> 0, is32: true };
			}
			case 'AnsiPrev': {
				const start = this.pPtr(ss, argBase, 8, 0);
				const cur = this.pPtr(ss, argBase, 8, 4);
				const prevOff = cur.offset > start.offset ? (cur.offset - 1) & 0xffff : start.offset;
				return { argBytes: 8, retVal: ((cur.selector << 16) | prevOff) >>> 0, is32: true };
			}
			case 'AnsiUpper': {
				const p = this.pPtr(ss, argBase, 4, 0);
				if (p.selector === 0) {
					const ch = String.fromCharCode(p.offset & 0xff).toUpperCase().charCodeAt(0);
					return { argBytes: 4, retVal: ch, is32: true };
				}
				const text = this.mem.readCString(p.selector, p.offset).toUpperCase();
				this.mem.writeCString(p.selector, p.offset, text, 65535);
				return { argBytes: 4, retVal: ((p.selector << 16) | p.offset) >>> 0, is32: true };
			}
			case 'GetTempDrive':
				return { argBytes: 2, retVal: 'C'.charCodeAt(0) };
			case 'GetTempFileName': {
				const lpPrefix = this.pPtr(ss, argBase, 12, 2);
				const uUnique = this.pU16(ss, argBase, 12, 6);
				const lpOut = this.pPtr(ss, argBase, 12, 8);
				const prefix = (lpPrefix.selector ? this.mem.readCString(lpPrefix.selector, lpPrefix.offset) : '').slice(0, 3) || 'TMP';
				const unique = uUnique !== 0 ? uUnique : this.tempFileCounter++;
				const hex = unique.toString(16).toUpperCase().padStart(4, '0');
				const path = `C:\\WINDOWS\\TEMP\\~${prefix.toUpperCase()}${hex}.TMP`;
				if (uUnique === 0) {
					this.virtualFiles.set(path, new Uint8Array(0));
				}
				if (lpOut.selector) {
					this.mem.writeCString(lpOut.selector, lpOut.offset, path, 128);
				}
				return { argBytes: 12, retVal: unique & 0xffff };
			}
			case 'Catch': {
				const lpBuf = this.pPtr(ss, argBase, 4, 0);
				if (lpBuf.selector) {
					const spAfter = (sp + 4 + 4) & 0xffff;
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 0, retIp & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 2, retCs & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 4, spAfter);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 6, this.cpu.bp & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 8, this.cpu.si & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 10, this.cpu.di & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 12, this.cpu.ds & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 14, this.cpu.es & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 16, this.cpu.ss & 0xffff);
				}
				return { argBytes: 4, retVal: 0 };
			}
			case 'Throw': {
				const lpBuf = this.pPtr(ss, argBase, 6, 0);
				const nThrowBack = this.pU16(ss, argBase, 6, 4);
				if (lpBuf.selector) {
					const savedIp = this.mem.readU16(lpBuf.selector, lpBuf.offset + 0);
					const savedCs = this.mem.readU16(lpBuf.selector, lpBuf.offset + 2);
					const savedSp = this.mem.readU16(lpBuf.selector, lpBuf.offset + 4);
					const savedBp = this.mem.readU16(lpBuf.selector, lpBuf.offset + 6);
					const savedSi = this.mem.readU16(lpBuf.selector, lpBuf.offset + 8);
					const savedDi = this.mem.readU16(lpBuf.selector, lpBuf.offset + 10);
					const savedDs = this.mem.readU16(lpBuf.selector, lpBuf.offset + 12);
					const savedEs = this.mem.readU16(lpBuf.selector, lpBuf.offset + 14);
					const savedSs = this.mem.readU16(lpBuf.selector, lpBuf.offset + 16);
					this.loadSeg(SREG_CS, savedCs);
					this.cpu.eip = savedIp;
					this.loadSeg(SREG_SS, savedSs);
					this.cpu.sp = savedSp;
					this.cpu.bp = savedBp;
					this.cpu.si = savedSi;
					this.cpu.di = savedDi;
					this.loadSeg(SREG_DS, savedDs);
					this.loadSeg(SREG_ES, savedEs);
					this.cpu.ax = nThrowBack & 0xffff;
					return { argBytes: 6, retVal: nThrowBack & 0xffff, suspended: true };
				}
				return { argBytes: 6, retVal: nThrowBack & 0xffff };
			}
			case 'GetCodeHandle':
				return { argBytes: 4, retVal: this.segmentSelectors.get(1) ?? this.cpu.cs };
			case 'LoadLibrary':
				return { argBytes: 4, retVal: 32 }; // >= 32 = success
			case 'FreeLibrary':
				return { argBytes: 2, retVal: 0 };
			case 'Dos3Call':
				this.handleDosInt21();
				return { argBytes: 0, retVal: this.cpu.ax, customReturn: true };
			case 'OutputDebugString': {
				const p = this.pPtr(ss, argBase, 4, 0);
				this.callbacks.onDebugLog?.(this.mem.readCString(p.selector, p.offset));
				return { argBytes: 4, retVal: 0 };
			}
			case 'GetDOSEnvironment':
				return { argBytes: 0, retVal: (this.envSelector << 16) >>> 0, is32: true };
			case 'GetWindowsDirectory': {
				const lpBuf = this.pPtr(ss, argBase, 6, 0);
				const nSize = this.pU16(ss, argBase, 6, 4);
				return { argBytes: 6, retVal: this.mem.writeCString(lpBuf.selector, lpBuf.offset, 'C:\\WINDOWS', nSize) };
			}
			case 'GetSystemDirectory': {
				const lpBuf = this.pPtr(ss, argBase, 6, 0);
				const nSize = this.pU16(ss, argBase, 6, 4);
				return { argBytes: 6, retVal: this.mem.writeCString(lpBuf.selector, lpBuf.offset, 'C:\\WINDOWS\\SYSTEM', nSize) };
			}
			case 'GetDriveType':
				return { argBytes: 2, retVal: 3 }; // DRIVE_FIXED
			case 'WinExec':
				return { argBytes: 6, retVal: 32 };
			case 'IsDBCSLeadByte':
				return { argBytes: 2, retVal: 0 };
			case 'Yield':
				return { argBytes: 0, retVal: 0 };
			case 'LoadModule':
				return { argBytes: 8, retVal: 0 };
			case 'FreeModule':
				return { argBytes: 2, retVal: 0 };
			case 'InitAtomTable':
				return { argBytes: 2, retVal: 1 };
			case 'FindAtom': {
				const lpStr = this.pPtr(ss, argBase, 4, 0);
				const key = this.mem.readCString(lpStr.selector, lpStr.offset).toLowerCase();
				return { argBytes: 4, retVal: this.atoms.get(key) ?? 0 };
			}
			case 'AddAtom': {
				const lpStr = this.pPtr(ss, argBase, 4, 0);
				const raw = this.mem.readCString(lpStr.selector, lpStr.offset);
				const key = raw.toLowerCase();
				let atom = this.atoms.get(key);
				if (atom === undefined) {
					atom = this.nextAtom++;
					this.atoms.set(key, atom);
					this.atomNames.set(atom, raw);
				}
				return { argBytes: 4, retVal: atom & 0xffff };
			}
			case 'DeleteAtom': {
				return { argBytes: 2, retVal: 0 };
			}
			case 'GetAtomName': {
				const atom = this.pU16(ss, argBase, 8, 0);
				const lpBuf = this.pPtr(ss, argBase, 8, 2);
				const nSize = this.pU16(ss, argBase, 8, 6);
				const text = this.atomNames.get(atom) ?? '';
				return { argBytes: 8, retVal: this.mem.writeCString(lpBuf.selector, lpBuf.offset, text, nSize) };
			}
			case 'AnsiLower': {
				const p = this.pPtr(ss, argBase, 4, 0);
				if (p.selector === 0) {
					return { argBytes: 4, retVal: String.fromCharCode(p.offset & 0xff).toLowerCase().charCodeAt(0), is32: true };
				}
				const text = this.mem.readCString(p.selector, p.offset).toLowerCase();
				this.mem.writeCString(p.selector, p.offset, text, 65535);
				return { argBytes: 4, retVal: ((p.selector << 16) | p.offset) >>> 0, is32: true };
			}
			case 'DefineHandleTable':
				return { argBytes: 2, retVal: 1 };
			case 'SetErrorMode': {
				const prev = this.errorMode;
				this.errorMode = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: prev };
			}
			case 'GlobalWire': {
				const hMem = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: (hMem << 16) >>> 0, is32: true };
			}
			case 'GlobalUnWire':
				return { argBytes: 2, retVal: 1 };
			case 'LocalShrink':
				return { argBytes: 4, retVal: 0 };
			case 'GetExePtr':
				return { argBytes: 2, retVal: this.hModule };
			case 'GetFreeSpace':
				return { argBytes: 2, retVal: 0x0040_0000, is32: true };
			case 'GlobalPageLock':
				return { argBytes: 2, retVal: 1 };
			case 'GlobalPageUnlock':
				return { argBytes: 2, retVal: 0 };
			case 'SetHandleCount':
				return { argBytes: 2, retVal: this.pU16(ss, argBase, 2, 0) };
			case 'hmemcpy': {
				const dst = this.pPtr(ss, argBase, 12, 0);
				const src = this.pPtr(ss, argBase, 12, 4);
				const count = this.pU32(ss, argBase, 12, 8);
				const dstInfo = this.mem.selectors.get(dst.selector);
				const srcInfo = this.mem.selectors.get(src.selector);
				if (dstInfo && srcInfo && count > 0) {
					const maxBytes = Math.min(count, Math.max(0, dstInfo.size - dst.offset), Math.max(0, srcInfo.size - src.offset));
					const srcAddr = srcInfo.base + src.offset;
					const dstAddr = dstInfo.base + dst.offset;
					this.mem.memory.ram.copyWithin(dstAddr, srcAddr, srcAddr + maxBytes);
				}
				return { argBytes: 12, retVal: 0 };
			}
			default:
				return this.unresolvedApi('KERNEL', name);
		}
	}

	// -----------------------------------------------------------------------
	// USER API Implementation
	// -----------------------------------------------------------------------

	private dispatchUser(
		name: string,
		ss: number,
		argBase: number,
		retCs: number,
		retIp: number,
		sp: number,
	): { argBytes: number; retVal: number; is32?: boolean; suspended?: boolean } {
		switch (name) {
			case 'InitApp':
				return { argBytes: 2, retVal: 1 };
			case 'PostQuitMessage': {
				const code = this.pI16(ss, argBase, 2, 0);
				this.quitPosted = true;
				this.exitCode = code;
				this.msgQueue.push({
					hwnd: 0,
					message: WM16_QUIT,
					wParam: code & 0xffff,
					lParam: 0,
					time: this.getTickCount(),
					ptX: 0,
					ptY: 0,
				});
				return { argBytes: 2, retVal: 0 };
			}
			case 'MessageBox': {
				const hwnd = this.pU16(ss, argBase, 12, 0);
				const lpText = this.pPtr(ss, argBase, 12, 2);
				const lpCap = this.pPtr(ss, argBase, 12, 6);
				const type = this.pU16(ss, argBase, 12, 10);
				const text = this.mem.readCString(lpText.selector, lpText.offset);
				const caption = lpCap.selector ? this.mem.readCString(lpCap.selector, lpCap.offset) : 'Windows';
				this.callbacks.onMessageBox?.({ hwnd, text, caption, type });
				return { argBytes: 12, retVal: 1 }; // IDOK
			}
			case 'RegisterClass': {
				const lpWc = this.pPtr(ss, argBase, 4, 0);
				const style = this.mem.readU16(lpWc.selector, lpWc.offset + 0);
				const wndProcOff = this.mem.readU16(lpWc.selector, lpWc.offset + 2);
				const wndProcSeg = this.mem.readU16(lpWc.selector, lpWc.offset + 4);
				const clsExtra = this.mem.readI16(lpWc.selector, lpWc.offset + 6);
				const wndExtra = this.mem.readI16(lpWc.selector, lpWc.offset + 8);
				const hInstance = this.mem.readU16(lpWc.selector, lpWc.offset + 10);
				const hIcon = this.mem.readU16(lpWc.selector, lpWc.offset + 12);
				const hCursor = this.mem.readU16(lpWc.selector, lpWc.offset + 14);
				const hbrBackground = this.mem.readU16(lpWc.selector, lpWc.offset + 16);
				const menuOff = this.mem.readU16(lpWc.selector, lpWc.offset + 18);
				const menuSeg = this.mem.readU16(lpWc.selector, lpWc.offset + 20);
				const clsOff = this.mem.readU16(lpWc.selector, lpWc.offset + 22);
				const clsSeg = this.mem.readU16(lpWc.selector, lpWc.offset + 24);
				const className = clsSeg ? this.mem.readCString(clsSeg, clsOff) : `#${clsOff}`;
				const menuName =
					menuSeg === 0 ? menuOff : this.mem.readCString(menuSeg, menuOff);
				this.classes.set(className.toLowerCase(), {
					name: className,
					style,
					wndProc: { selector: wndProcSeg, offset: wndProcOff },
					clsExtra: Math.max(0, clsExtra),
					wndExtra: Math.max(0, wndExtra),
					hInstance,
					hIcon,
					hCursor,
					hbrBackground,
					menuName,
					extraBytes: new Uint8Array(Math.max(0, clsExtra)),
				});
				const atom = this.atoms.get(className.toLowerCase()) ?? this.nextAtom++;
				this.atoms.set(className.toLowerCase(), atom);
				return { argBytes: 4, retVal: atom };
			}
			case 'CreateWindow': {
				// 30 bytes: lpClass(4), lpName(4), dwStyle(4), x(2), y(2), w(2), h(2), hParent(2), hMenu(2), hInst(2), lpParam(4)
				const lpClass = this.pPtr(ss, argBase, 30, 0);
				const lpName = this.pPtr(ss, argBase, 30, 4);
				const dwStyle = this.pU32(ss, argBase, 30, 8);
				let x = this.pI16(ss, argBase, 30, 12);
				let y = this.pI16(ss, argBase, 30, 14);
				let w = this.pI16(ss, argBase, 30, 16);
				let h = this.pI16(ss, argBase, 30, 18);
				const hParent = this.pU16(ss, argBase, 30, 20);
				const hMenu = this.pU16(ss, argBase, 30, 22);
				const hInst = this.pU16(ss, argBase, 30, 24);
				const lpParam = this.pPtr(ss, argBase, 30, 26);

				const className = lpClass.selector
					? this.mem.readCString(lpClass.selector, lpClass.offset)
					: `#${lpClass.offset}`;
				const title = lpName.selector
					? this.mem.readCString(lpName.selector, lpName.offset)
					: '';

				if ((x & 0xffff) === CW_USEDEFAULT_16) x = 40;
				if ((y & 0xffff) === CW_USEDEFAULT_16) y = 40;
				if ((w & 0xffff) === CW_USEDEFAULT_16 || w <= 0) w = (dwStyle & WS_CHILD) ? 120 : 420;
				if ((h & 0xffff) === CW_USEDEFAULT_16 || h <= 0) h = (dwStyle & WS_CHILD) ? 24 : 320;

				const hwnd = this.createWindowInternal({
					className,
					title,
					style: dwStyle,
					exStyle: 0,
					x,
					y,
					width: w,
					height: h,
					parentHwnd: hParent,
					hMenu,
					hInstance: hInst || this.hInstance,
					lpParam,
				});
				return { argBytes: 30, retVal: hwnd };
			}
			case 'ShowWindow': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const nCmdShow = this.pI16(ss, argBase, 4, 2);
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 4, retVal: 0 };
				const wasVisible = win.visible ? 1 : 0;
				win.visible = nCmdShow !== 0;
				win.minimized = nCmdShow === 2 || nCmdShow === 6 || nCmdShow === 7;
				win.maximized = nCmdShow === 3;
				if (win.visible) {
					win.style |= WS_VISIBLE;
					win.needsPaint = true;
					if (win.parentHwnd === 0) {
						this.activeHwnd = hwnd;
						this.focusHwnd = hwnd;
					}
					this.sendMessageInternal(hwnd, WM16_SHOWWINDOW, 1, 0);
					this.sendMessageInternal(
						hwnd,
						WM16_SIZE,
						0,
						((win.clientHeight & 0xffff) << 16) | (win.clientWidth & 0xffff),
					);
					if (win.parentHwnd === 0 && nCmdShow !== 4 && nCmdShow !== 8) {
						this.sendMessageInternal(hwnd, WM16_ACTIVATE, 1, 0);
					}
				} else {
					win.style &= ~WS_VISIBLE;
				}
				this.treeDirty = true;
				return { argBytes: 4, retVal: wasVisible };
			}
			case 'UpdateWindow': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				const win = this.windows.get(hwnd);
				if (win && win.visible && win.needsPaint) {
					this.paintWindow(win);
				}
				return { argBytes: 2, retVal: 1 };
			}
			case 'DestroyWindow': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 2, retVal: 0 };
				this.sendMessageInternal(hwnd, WM16_DESTROY, 0, 0);
				win.destroyed = true;
				win.visible = false;
				this.windows.delete(hwnd);
				if (win.parentHwnd) {
					const parent = this.windows.get(win.parentHwnd);
					if (parent) parent.children = parent.children.filter((c) => c !== hwnd);
				}
				this.treeDirty = true;
				return { argBytes: 2, retVal: 1 };
			}
			case 'BeginPaint': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpPs = this.pPtr(ss, argBase, 6, 2);
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 6, retVal: 0 };
				const hdc32 = this.gdi.createWindowDc(hwnd, win.surface);
				const hdc16 = this.toGdi16(hdc32);
				// Erase background with class brush before painting.
				this.sendMessageInternal(hwnd, WM16_ERASEBKGND, hdc16, 0);
				// PAINTSTRUCT (16-bit): hdc(2), fErase(2), rcPaint(8: l,t,r,b), fRestore(2), fIncUpdate(2), rgbReserved(16)
				if (lpPs.selector) {
					this.mem.writeU16(lpPs.selector, lpPs.offset + 0, hdc16);
					this.mem.writeU16(lpPs.selector, lpPs.offset + 2, 1);
					this.mem.writeU16(lpPs.selector, lpPs.offset + 4, 0);
					this.mem.writeU16(lpPs.selector, lpPs.offset + 6, 0);
					this.mem.writeU16(lpPs.selector, lpPs.offset + 8, win.clientWidth & 0xffff);
					this.mem.writeU16(lpPs.selector, lpPs.offset + 10, win.clientHeight & 0xffff);
				}
				win.needsPaint = false;
				return { argBytes: 6, retVal: hdc16 };
			}
			case 'EndPaint': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpPs = this.pPtr(ss, argBase, 6, 2);
				if (lpPs.selector) {
					const hdc16 = this.mem.readU16(lpPs.selector, lpPs.offset);
					const hdc32 = this.toGdi32(hdc16);
					if (hdc32) this.gdi.deleteDc(hdc32);
				}
				this.dirtyFramebuffers.add(hwnd);
				return { argBytes: 6, retVal: 1 };
			}
			case 'GetDC':
			case 'GetWindowDC': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				const win = this.windows.get(hwnd) ?? this.getPrimaryWindow();
				const surface = win ? win.surface : createSurface(640, 480, 0x00ff_ffff);
				const hdc32 = this.gdi.createWindowDc(hwnd || 1, surface);
				return { argBytes: 2, retVal: this.toGdi16(hdc32) };
			}
			case 'ReleaseDC': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const hdc16 = this.pU16(ss, argBase, 4, 2);
				const hdc32 = this.toGdi32(hdc16);
				if (hdc32) this.gdi.deleteDc(hdc32);
				if (hwnd && this.windows.has(hwnd)) {
					this.dirtyFramebuffers.add(hwnd);
				}
				return { argBytes: 4, retVal: 1 };
			}
			case 'GetClientRect': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpRect = this.pPtr(ss, argBase, 6, 2);
				const win = this.windows.get(hwnd);
				if (lpRect.selector) {
					this.mem.writeU16(lpRect.selector, lpRect.offset + 0, 0);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 2, 0);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 4, (win?.clientWidth ?? 320) & 0xffff);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 6, (win?.clientHeight ?? 240) & 0xffff);
				}
				return { argBytes: 6, retVal: 1 };
			}
			case 'GetWindowRect': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpRect = this.pPtr(ss, argBase, 6, 2);
				const win = this.windows.get(hwnd);
				if (lpRect.selector) {
					const x = win?.x ?? 0;
					const y = win?.y ?? 0;
					const w = win?.width ?? 320;
					const h = win?.height ?? 240;
					this.mem.writeU16(lpRect.selector, lpRect.offset + 0, x & 0xffff);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 2, y & 0xffff);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 4, (x + w) & 0xffff);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 6, (y + h) & 0xffff);
				}
				return { argBytes: 6, retVal: 1 };
			}
			case 'MoveWindow': {
				const hwnd = this.pU16(ss, argBase, 12, 0);
				const x = this.pI16(ss, argBase, 12, 2);
				const y = this.pI16(ss, argBase, 12, 4);
				const w = Math.max(1, this.pI16(ss, argBase, 12, 6));
				const h = Math.max(1, this.pI16(ss, argBase, 12, 8));
				const repaint = this.pU16(ss, argBase, 12, 10);
				const win = this.windows.get(hwnd);
				if (win) {
					this.resizeWindowInternal(win, x, y, w, h);
					if (repaint) win.needsPaint = true;
					this.treeDirty = true;
				}
				return { argBytes: 12, retVal: 1 };
			}
			case 'SetWindowPos': {
				const hwnd = this.pU16(ss, argBase, 14, 0);
				const x = this.pI16(ss, argBase, 14, 4);
				const y = this.pI16(ss, argBase, 14, 6);
				const cx = this.pI16(ss, argBase, 14, 8);
				const cy = this.pI16(ss, argBase, 14, 10);
				const flags = this.pU16(ss, argBase, 14, 12);
				const win = this.windows.get(hwnd);
				if (win) {
					const nx = (flags & 0x0002) ? win.x : x; // SWP_NOMOVE
					const ny = (flags & 0x0002) ? win.y : y;
					const nw = (flags & 0x0001) ? win.width : Math.max(1, cx); // SWP_NOSIZE
					const nh = (flags & 0x0001) ? win.height : Math.max(1, cy);
					this.resizeWindowInternal(win, nx, ny, nw, nh);
					if (flags & 0x0040) win.visible = true;
					if (flags & 0x0080) win.visible = false;
					this.treeDirty = true;
				}
				return { argBytes: 14, retVal: 1 };
			}
			case 'SetWindowText': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpText = this.pPtr(ss, argBase, 6, 2);
				const win = this.windows.get(hwnd);
				if (win) {
					win.text = lpText.selector ? this.mem.readCString(lpText.selector, lpText.offset) : '';
					this.treeDirty = true;
				}
				return { argBytes: 6, retVal: 1 };
			}
			case 'GetWindowText': {
				const hwnd = this.pU16(ss, argBase, 8, 0);
				const lpBuf = this.pPtr(ss, argBase, 8, 2);
				const maxCount = this.pU16(ss, argBase, 8, 6);
				const win = this.windows.get(hwnd);
				const written = this.mem.writeCString(lpBuf.selector, lpBuf.offset, win?.text ?? '', maxCount);
				return { argBytes: 8, retVal: written };
			}
			case 'GetWindowTextLength': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.windows.get(hwnd)?.text.length ?? 0 };
			}
			case 'InvalidateRect': {
				const hwnd = this.pU16(ss, argBase, 8, 0);
				const win = this.windows.get(hwnd);
				if (win) win.needsPaint = true;
				return { argBytes: 8, retVal: 1 };
			}
			case 'InvalidateRgn': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const win = this.windows.get(hwnd);
				if (win) win.needsPaint = true;
				return { argBytes: 6, retVal: 1 };
			}
			case 'ValidateRect': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const win = this.windows.get(hwnd);
				if (win) win.needsPaint = false;
				return { argBytes: 6, retVal: 1 };
			}
			case 'ValidateRgn': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const win = this.windows.get(hwnd);
				if (win) win.needsPaint = false;
				return { argBytes: 4, retVal: 1 };
			}
			case 'GetUpdateRect': {
				const hwnd = this.pU16(ss, argBase, 8, 0);
				const lpRect = this.pPtr(ss, argBase, 8, 2);
				const win = this.windows.get(hwnd);
				if (!win || !win.needsPaint) return { argBytes: 8, retVal: 0 };
				if (lpRect.selector) {
					this.mem.writeU16(lpRect.selector, lpRect.offset + 0, 0);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 2, 0);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 4, win.clientWidth & 0xffff);
					this.mem.writeU16(lpRect.selector, lpRect.offset + 6, win.clientHeight & 0xffff);
				}
				return { argBytes: 8, retVal: 1 };
			}
			case 'DefWindowProc': {
				const hwnd = this.pU16(ss, argBase, 10, 0);
				const msg = this.pU16(ss, argBase, 10, 2);
				const wParam = this.pU16(ss, argBase, 10, 4);
				const lParam = this.pU32(ss, argBase, 10, 6);
				const res = this.defWindowProc(hwnd, msg, wParam, lParam);
				return { argBytes: 10, retVal: res >>> 0, is32: true };
			}
			case 'CallWindowProc': {
				const lpPrev = this.pPtr(ss, argBase, 14, 0);
				const hwnd = this.pU16(ss, argBase, 14, 4);
				const msg = this.pU16(ss, argBase, 14, 6);
				const wParam = this.pU16(ss, argBase, 14, 8);
				const lParam = this.pU32(ss, argBase, 14, 10);
				const res = this.callWndProc16(lpPrev, hwnd, msg, wParam, lParam);
				return { argBytes: 14, retVal: res >>> 0, is32: true };
			}
			case 'GetMessage': {
				// 10 bytes: lpMsg(4), hwnd(2), msgMin(2), msgMax(2)
				const lpMsg = this.pPtr(ss, argBase, 10, 0);
				const hwndFilter = this.pU16(ss, argBase, 10, 4);
				const msgMin = this.pU16(ss, argBase, 10, 6);
				const msgMax = this.pU16(ss, argBase, 10, 8);
				const msg = this.dequeueMessage(hwndFilter, msgMin, msgMax, true);
				if (msg) {
					this.writeMsg16(lpMsg.selector, lpMsg.offset, msg);
					return { argBytes: 10, retVal: msg.message === WM16_QUIT ? 0 : 1 };
				}
				// Suspend execution cleanly until the next host event or timer tick arrives!
				this.waitingForMessage = true;
				this.getMessageWaitState = {
					lpMsgSeg: lpMsg.selector,
					lpMsgOff: lpMsg.offset,
					hwndFilter,
					msgMin,
					msgMax,
					retCs,
					retIp,
					retSp: (sp + 4 + 10) & 0xffff,
				};
				return { argBytes: 10, retVal: 1, suspended: true };
			}
			case 'PeekMessage': {
				// 12 bytes: lpMsg(4), hwnd(2), msgMin(2), msgMax(2), wRemoveMsg(2)
				const lpMsg = this.pPtr(ss, argBase, 12, 0);
				const hwndFilter = this.pU16(ss, argBase, 12, 4);
				const msgMin = this.pU16(ss, argBase, 12, 6);
				const msgMax = this.pU16(ss, argBase, 12, 8);
				const remove = (this.pU16(ss, argBase, 12, 10) & 1) !== 0;
				const msg = this.dequeueMessage(hwndFilter, msgMin, msgMax, remove);
				if (!msg) return { argBytes: 12, retVal: 0 };
				this.writeMsg16(lpMsg.selector, lpMsg.offset, msg);
				return { argBytes: 12, retVal: 1 };
			}
			case 'WaitMessage':
				return { argBytes: 0, retVal: 0 };
			case 'PostMessage':
			case 'PostAppMessage': {
				const hwnd = this.pU16(ss, argBase, 10, 0);
				const message = this.pU16(ss, argBase, 10, 2);
				const wParam = this.pU16(ss, argBase, 10, 4);
				const lParam = this.pU32(ss, argBase, 10, 6);
				this.msgQueue.push({
					hwnd,
					message,
					wParam,
					lParam,
					time: this.getTickCount(),
					ptX: 0,
					ptY: 0,
				});
				return { argBytes: 10, retVal: 1 };
			}
			case 'SendMessage': {
				const hwnd = this.pU16(ss, argBase, 10, 0);
				const message = this.pU16(ss, argBase, 10, 2);
				const wParam = this.pU16(ss, argBase, 10, 4);
				const lParam = this.pU32(ss, argBase, 10, 6);
				const res = this.sendMessageInternal(hwnd, message, wParam, lParam);
				return { argBytes: 10, retVal: res >>> 0, is32: true };
			}
			case 'TranslateMessage':
				return { argBytes: 4, retVal: 0 };
			case 'DispatchMessage': {
				const lpMsg = this.pPtr(ss, argBase, 4, 0);
				const hwnd = this.mem.readU16(lpMsg.selector, lpMsg.offset + 0);
				const message = this.mem.readU16(lpMsg.selector, lpMsg.offset + 2);
				const wParam = this.mem.readU16(lpMsg.selector, lpMsg.offset + 4);
				const lParam = this.mem.readU32(lpMsg.selector, lpMsg.offset + 6);
				let res = 0;
				if (message === WM16_TIMER && lParam !== 0) {
					const timerProc: NeFarAddress = {
						offset: lParam & 0xffff,
						selector: (lParam >>> 16) & 0xffff,
					};
					res = this.callWndProc16(timerProc, hwnd, message, wParam, this.getTickCount());
				} else if (hwnd) {
					res = this.sendMessageInternal(hwnd, message, wParam, lParam);
				}
				return { argBytes: 4, retVal: res >>> 0, is32: true };
			}
			case 'SetTimer': {
				const hwnd = this.pU16(ss, argBase, 10, 0);
				const id = this.pU16(ss, argBase, 10, 2) || 1;
				const elapse = Math.max(50, this.pU16(ss, argBase, 10, 4));
				const lpFunc = this.pPtr(ss, argBase, 10, 6);
				const existing = this.timers.find((t) => t.hwnd === hwnd && t.id === id);
				const proc = lpFunc.selector ? lpFunc : null;
				if (existing) {
					existing.intervalMs = elapse;
					existing.timerProc = proc;
				} else {
					this.timers.push({
						hwnd,
						id,
						intervalMs: elapse,
						lastFiredMs: Date.now(),
						timerProc: proc,
					});
				}
				return { argBytes: 10, retVal: id };
			}
			case 'KillTimer': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const id = this.pU16(ss, argBase, 4, 2);
				const idx = this.timers.findIndex((t) => t.hwnd === hwnd && t.id === id);
				if (idx >= 0) this.timers.splice(idx, 1);
				return { argBytes: 4, retVal: idx >= 0 ? 1 : 0 };
			}
			case 'GetTickCount':
			case 'GetCurrentTime':
				return { argBytes: 0, retVal: this.getTickCount(), is32: true };
			case 'GetTimerResolution':
				return { argBytes: 0, retVal: 1000, is32: true };
			case 'SetFocus': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				const prev = this.focusHwnd;
				this.focusHwnd = hwnd;
				return { argBytes: 2, retVal: prev };
			}
			case 'GetFocus':
				return { argBytes: 0, retVal: this.focusHwnd };
			case 'GetActiveWindow':
				return { argBytes: 0, retVal: this.activeHwnd };
			case 'SetActiveWindow': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				const prev = this.activeHwnd;
				this.activeHwnd = hwnd;
				return { argBytes: 2, retVal: prev };
			}
			case 'SetCapture': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				const prev = this.captureHwnd;
				this.captureHwnd = hwnd;
				return { argBytes: 2, retVal: prev };
			}
			case 'ReleaseCapture':
				this.captureHwnd = 0;
				return { argBytes: 0, retVal: 0 };
			case 'ClientToScreen': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpPt = this.pPtr(ss, argBase, 6, 2);
				const win = this.windows.get(hwnd);
				if (win && lpPt.selector) {
					const x = this.mem.readI16(lpPt.selector, lpPt.offset);
					const y = this.mem.readI16(lpPt.selector, lpPt.offset + 2);
					this.mem.writeU16(lpPt.selector, lpPt.offset, (x + win.x) & 0xffff);
					this.mem.writeU16(lpPt.selector, lpPt.offset + 2, (y + win.y) & 0xffff);
				}
				return { argBytes: 6, retVal: 0 };
			}
			case 'ScreenToClient': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpPt = this.pPtr(ss, argBase, 6, 2);
				const win = this.windows.get(hwnd);
				if (win && lpPt.selector) {
					const x = this.mem.readI16(lpPt.selector, lpPt.offset);
					const y = this.mem.readI16(lpPt.selector, lpPt.offset + 2);
					this.mem.writeU16(lpPt.selector, lpPt.offset, (x - win.x) & 0xffff);
					this.mem.writeU16(lpPt.selector, lpPt.offset + 2, (y - win.y) & 0xffff);
				}
				return { argBytes: 6, retVal: 0 };
			}
			case 'IsIconic': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.windows.get(hwnd)?.minimized ? 1 : 0 };
			}
			case 'IsZoomed': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.windows.get(hwnd)?.maximized ? 1 : 0 };
			}
			case 'IsWindow': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.windows.has(hwnd) ? 1 : 0 };
			}
			case 'IsWindowVisible': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.windows.get(hwnd)?.visible ? 1 : 0 };
			}
			case 'IsWindowEnabled': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.windows.get(hwnd)?.enabled ? 1 : 0 };
			}
			case 'EnableWindow': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const enable = this.pU16(ss, argBase, 4, 2) !== 0;
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 4, retVal: 0 };
				const wasDisabled = win.enabled ? 0 : 1;
				win.enabled = enable;
				this.treeDirty = true;
				return { argBytes: 4, retVal: wasDisabled };
			}
			case 'GetParent': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.windows.get(hwnd)?.parentHwnd ?? 0 };
			}
			case 'IsChild': {
				const parent = this.pU16(ss, argBase, 4, 0);
				const child = this.pU16(ss, argBase, 4, 2);
				return { argBytes: 4, retVal: this.windows.get(child)?.parentHwnd === parent ? 1 : 0 };
			}
			case 'AnyPopup':
				return { argBytes: 0, retVal: 0 };
			case 'GetDesktopWindow':
				return { argBytes: 0, retVal: 0 };
			case 'GetLastActivePopup':
				return { argBytes: 2, retVal: this.pU16(ss, argBase, 2, 0) };
			case 'BringWindowToTop':
			case 'CloseWindow':
			case 'OpenIcon':
				return { argBytes: 2, retVal: 1 };
			case 'GetClassName': {
				const hwnd = this.pU16(ss, argBase, 8, 0);
				const lpBuf = this.pPtr(ss, argBase, 8, 2);
				const maxLen = this.pU16(ss, argBase, 8, 6);
				const win = this.windows.get(hwnd);
				return { argBytes: 8, retVal: this.mem.writeCString(lpBuf.selector, lpBuf.offset, win?.className ?? '', maxLen) };
			}
			case 'FindWindow':
				return { argBytes: 8, retVal: 0 };
			case 'GetScrollPos': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const bar = this.pU16(ss, argBase, 4, 2);
				const win = this.windows.get(hwnd);
				return { argBytes: 4, retVal: win ? (bar === 0 ? win.scrollPosH : win.scrollPosV) : 0 };
			}
			case 'SetScrollPos': {
				const hwnd = this.pU16(ss, argBase, 8, 0);
				const bar = this.pU16(ss, argBase, 8, 2);
				const pos = this.pI16(ss, argBase, 8, 4);
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 8, retVal: 0 };
				const prev = bar === 0 ? win.scrollPosH : win.scrollPosV;
				if (bar === 0) win.scrollPosH = pos;
				else win.scrollPosV = pos;
				return { argBytes: 8, retVal: prev & 0xffff };
			}
			case 'SetScrollRange': {
				const hwnd = this.pU16(ss, argBase, 10, 0);
				const bar = this.pU16(ss, argBase, 10, 2);
				const min = this.pI16(ss, argBase, 10, 4);
				const max = this.pI16(ss, argBase, 10, 6);
				const win = this.windows.get(hwnd);
				if (win) {
					if (bar === 0) { win.scrollMinH = min; win.scrollMaxH = max; }
					else { win.scrollMinV = min; win.scrollMaxV = max; }
				}
				return { argBytes: 10, retVal: 0 };
			}
			case 'GetScrollRange': {
				const hwnd = this.pU16(ss, argBase, 12, 0);
				const bar = this.pU16(ss, argBase, 12, 2);
				const lpMin = this.pPtr(ss, argBase, 12, 4);
				const lpMax = this.pPtr(ss, argBase, 12, 8);
				const win = this.windows.get(hwnd);
				if (win && lpMin.selector) this.mem.writeU16(lpMin.selector, lpMin.offset, bar === 0 ? win.scrollMinH : win.scrollMinV);
				if (win && lpMax.selector) this.mem.writeU16(lpMax.selector, lpMax.offset, bar === 0 ? win.scrollMaxH : win.scrollMaxV);
				return { argBytes: 12, retVal: 0 };
			}
			case 'ShowScrollBar':
				return { argBytes: 6, retVal: 0 };
			case 'ScrollWindow': {
				const hwnd = this.pU16(ss, argBase, 14, 0);
				const win = this.windows.get(hwnd);
				if (win) win.needsPaint = true;
				return { argBytes: 14, retVal: 0 };
			}
			case 'SetCursor':
				return { argBytes: 2, retVal: 1 };
			case 'ShowCursor':
				return { argBytes: 2, retVal: 0 };
			case 'SetCursorPos':
				return { argBytes: 4, retVal: 0 };
			case 'SetRect': {
				const lpR = this.pPtr(ss, argBase, 12, 0);
				if (lpR.selector) {
					this.mem.writeU16(lpR.selector, lpR.offset + 0, this.pU16(ss, argBase, 12, 4));
					this.mem.writeU16(lpR.selector, lpR.offset + 2, this.pU16(ss, argBase, 12, 6));
					this.mem.writeU16(lpR.selector, lpR.offset + 4, this.pU16(ss, argBase, 12, 8));
					this.mem.writeU16(lpR.selector, lpR.offset + 6, this.pU16(ss, argBase, 12, 10));
				}
				return { argBytes: 12, retVal: 0 };
			}
			case 'SetRectEmpty': {
				const lpR = this.pPtr(ss, argBase, 4, 0);
				if (lpR.selector) {
					for (let i = 0; i < 8; i += 2) this.mem.writeU16(lpR.selector, lpR.offset + i, 0);
				}
				return { argBytes: 4, retVal: 0 };
			}
			case 'CopyRect': {
				const dst = this.pPtr(ss, argBase, 8, 0);
				const src = this.pPtr(ss, argBase, 8, 4);
				if (dst.selector && src.selector) {
					for (let i = 0; i < 8; i += 2) {
						this.mem.writeU16(dst.selector, dst.offset + i, this.mem.readU16(src.selector, src.offset + i));
					}
				}
				return { argBytes: 8, retVal: 0 };
			}
			case 'IsRectEmpty': {
				const lpR = this.pPtr(ss, argBase, 4, 0);
				if (!lpR.selector) return { argBytes: 4, retVal: 1 };
				const l = this.mem.readI16(lpR.selector, lpR.offset + 0);
				const t = this.mem.readI16(lpR.selector, lpR.offset + 2);
				const r = this.mem.readI16(lpR.selector, lpR.offset + 4);
				const b = this.mem.readI16(lpR.selector, lpR.offset + 6);
				return { argBytes: 4, retVal: r <= l || b <= t ? 1 : 0 };
			}
			case 'PtInRect': {
				const lpR = this.pPtr(ss, argBase, 8, 0);
				const ptX = this.pI16(ss, argBase, 8, 4);
				const ptY = this.pI16(ss, argBase, 8, 6);
				if (!lpR.selector) return { argBytes: 8, retVal: 0 };
				const l = this.mem.readI16(lpR.selector, lpR.offset + 0);
				const t = this.mem.readI16(lpR.selector, lpR.offset + 2);
				const r = this.mem.readI16(lpR.selector, lpR.offset + 4);
				const b = this.mem.readI16(lpR.selector, lpR.offset + 6);
				return { argBytes: 8, retVal: ptX >= l && ptX < r && ptY >= t && ptY < b ? 1 : 0 };
			}
			case 'OffsetRect': {
				const lpR = this.pPtr(ss, argBase, 8, 0);
				const dx = this.pI16(ss, argBase, 8, 4);
				const dy = this.pI16(ss, argBase, 8, 6);
				if (lpR.selector) {
					this.mem.writeU16(lpR.selector, lpR.offset + 0, (this.mem.readI16(lpR.selector, lpR.offset + 0) + dx) & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 2, (this.mem.readI16(lpR.selector, lpR.offset + 2) + dy) & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 4, (this.mem.readI16(lpR.selector, lpR.offset + 4) + dx) & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 6, (this.mem.readI16(lpR.selector, lpR.offset + 6) + dy) & 0xffff);
				}
				return { argBytes: 8, retVal: 0 };
			}
			case 'InflateRect': {
				const lpR = this.pPtr(ss, argBase, 8, 0);
				const dx = this.pI16(ss, argBase, 8, 4);
				const dy = this.pI16(ss, argBase, 8, 6);
				if (lpR.selector) {
					this.mem.writeU16(lpR.selector, lpR.offset + 0, (this.mem.readI16(lpR.selector, lpR.offset + 0) - dx) & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 2, (this.mem.readI16(lpR.selector, lpR.offset + 2) - dy) & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 4, (this.mem.readI16(lpR.selector, lpR.offset + 4) + dx) & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 6, (this.mem.readI16(lpR.selector, lpR.offset + 6) + dy) & 0xffff);
				}
				return { argBytes: 8, retVal: 0 };
			}
			case 'IntersectRect': {
				const dst = this.pPtr(ss, argBase, 12, 0);
				const s1 = this.pPtr(ss, argBase, 12, 4);
				const s2 = this.pPtr(ss, argBase, 12, 8);
				const l = Math.max(this.mem.readI16(s1.selector, s1.offset), this.mem.readI16(s2.selector, s2.offset));
				const t = Math.max(this.mem.readI16(s1.selector, s1.offset + 2), this.mem.readI16(s2.selector, s2.offset + 2));
				const r = Math.min(this.mem.readI16(s1.selector, s1.offset + 4), this.mem.readI16(s2.selector, s2.offset + 4));
				const b = Math.min(this.mem.readI16(s1.selector, s1.offset + 6), this.mem.readI16(s2.selector, s2.offset + 6));
				const nonEmpty = r > l && b > t;
				if (dst.selector) {
					this.mem.writeU16(dst.selector, dst.offset + 0, nonEmpty ? l & 0xffff : 0);
					this.mem.writeU16(dst.selector, dst.offset + 2, nonEmpty ? t & 0xffff : 0);
					this.mem.writeU16(dst.selector, dst.offset + 4, nonEmpty ? r & 0xffff : 0);
					this.mem.writeU16(dst.selector, dst.offset + 6, nonEmpty ? b & 0xffff : 0);
				}
				return { argBytes: 12, retVal: nonEmpty ? 1 : 0 };
			}
			case 'UnionRect': {
				const dst = this.pPtr(ss, argBase, 12, 0);
				const s1 = this.pPtr(ss, argBase, 12, 4);
				const s2 = this.pPtr(ss, argBase, 12, 8);
				const l = Math.min(this.mem.readI16(s1.selector, s1.offset), this.mem.readI16(s2.selector, s2.offset));
				const t = Math.min(this.mem.readI16(s1.selector, s1.offset + 2), this.mem.readI16(s2.selector, s2.offset + 2));
				const r = Math.max(this.mem.readI16(s1.selector, s1.offset + 4), this.mem.readI16(s2.selector, s2.offset + 4));
				const b = Math.max(this.mem.readI16(s1.selector, s1.offset + 6), this.mem.readI16(s2.selector, s2.offset + 6));
				if (dst.selector) {
					this.mem.writeU16(dst.selector, dst.offset + 0, l & 0xffff);
					this.mem.writeU16(dst.selector, dst.offset + 2, t & 0xffff);
					this.mem.writeU16(dst.selector, dst.offset + 4, r & 0xffff);
					this.mem.writeU16(dst.selector, dst.offset + 6, b & 0xffff);
				}
				return { argBytes: 12, retVal: 1 };
			}
			case 'FillRect': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 8, 0));
				const lpR = this.pPtr(ss, argBase, 8, 2);
				const hbr = this.resolveBrush32(this.pU16(ss, argBase, 8, 6));
				if (hdc32 && lpR.selector) {
					this.gdi.fillRect(
						hdc32,
						this.mem.readI16(lpR.selector, lpR.offset),
						this.mem.readI16(lpR.selector, lpR.offset + 2),
						this.mem.readI16(lpR.selector, lpR.offset + 4),
						this.mem.readI16(lpR.selector, lpR.offset + 6),
						hbr,
					);
				}
				return { argBytes: 8, retVal: 1 };
			}
			case 'InvertRect': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const lpR = this.pPtr(ss, argBase, 6, 2);
				if (hdc32 && lpR.selector) {
					this.gdi.invertRect(
						hdc32,
						this.mem.readI16(lpR.selector, lpR.offset),
						this.mem.readI16(lpR.selector, lpR.offset + 2),
						this.mem.readI16(lpR.selector, lpR.offset + 4),
						this.mem.readI16(lpR.selector, lpR.offset + 6),
					);
				}
				return { argBytes: 6, retVal: 1 };
			}
			case 'FrameRect': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 8, 0));
				const lpR = this.pPtr(ss, argBase, 8, 2);
				const hbr = this.resolveBrush32(this.pU16(ss, argBase, 8, 6));
				if (hdc32 && lpR.selector) {
					this.gdi.frameRect(
						hdc32,
						this.mem.readI16(lpR.selector, lpR.offset),
						this.mem.readI16(lpR.selector, lpR.offset + 2),
						this.mem.readI16(lpR.selector, lpR.offset + 4),
						this.mem.readI16(lpR.selector, lpR.offset + 6),
						hbr,
					);
				}
				return { argBytes: 8, retVal: 1 };
			}
			case 'DrawIcon':
				return { argBytes: 8, retVal: 1 };
			case 'DrawText': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 14, 0));
				const lpStr = this.pPtr(ss, argBase, 14, 2);
				const nCount = this.pI16(ss, argBase, 14, 6);
				const lpR = this.pPtr(ss, argBase, 14, 8);
				const wFormat = this.pU16(ss, argBase, 14, 12);
				const text =
					nCount < 0
						? this.mem.readCString(lpStr.selector, lpStr.offset)
						: this.mem.readFixedString(lpStr.selector, lpStr.offset, nCount);
				if (hdc32 && lpR.selector) {
					const rect = {
						left: this.mem.readI16(lpR.selector, lpR.offset),
						top: this.mem.readI16(lpR.selector, lpR.offset + 2),
						right: this.mem.readI16(lpR.selector, lpR.offset + 4),
						bottom: this.mem.readI16(lpR.selector, lpR.offset + 6),
					};
					const h = this.gdi.drawText(hdc32, text, rect, wFormat);
					if ((wFormat & 0x0400) !== 0) {
						this.mem.writeU16(lpR.selector, lpR.offset + 0, rect.left & 0xffff);
						this.mem.writeU16(lpR.selector, lpR.offset + 2, rect.top & 0xffff);
						this.mem.writeU16(lpR.selector, lpR.offset + 4, rect.right & 0xffff);
						this.mem.writeU16(lpR.selector, lpR.offset + 6, rect.bottom & 0xffff);
					}
					return { argBytes: 14, retVal: h & 0xffff };
				}
				return { argBytes: 14, retVal: 12 };
			}
			case 'TabbedTextOut': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 20, 0));
				const x = this.pI16(ss, argBase, 20, 2);
				const y = this.pI16(ss, argBase, 20, 4);
				const lpStr = this.pPtr(ss, argBase, 20, 6);
				const nCount = this.pI16(ss, argBase, 20, 10);
				const text = this.mem.readFixedString(lpStr.selector, lpStr.offset, Math.max(0, nCount));
				if (hdc32) {
					this.gdi.textOut(hdc32, x, y, text.replace(/\t/g, '    '));
					const ext = this.gdi.getTextExtent(hdc32, text);
					return { argBytes: 20, retVal: (((ext.cy & 0xffff) << 16) | (ext.cx & 0xffff)) >>> 0, is32: true };
				}
				return { argBytes: 20, retVal: 0x000c_0040, is32: true };
			}
			case 'IconSize':
				return { argBytes: 0, retVal: 0x0020_0020, is32: true };
			case 'CreateDialog': {
				// 12 bytes: hInst(2), lpTemplate(4), hParent(2), lpDlgFunc(4)
				const hInst = this.pU16(ss, argBase, 12, 0);
				const lpTpl = this.pPtr(ss, argBase, 12, 2);
				const hParent = this.pU16(ss, argBase, 12, 6);
				const lpDlgFunc = this.pPtr(ss, argBase, 12, 8);
				const resId = lpTpl.selector === 0 ? lpTpl.offset : this.mem.readCString(lpTpl.selector, lpTpl.offset);
				const hwnd = this.createDialogFromResource(hInst || this.hInstance, resId, hParent, lpDlgFunc);
				return { argBytes: 12, retVal: hwnd };
			}
			case 'DialogBox': {
				// 12 bytes: hInst(2), lpTemplate(4), hParent(2), lpDlgFunc(4)
				const hInst = this.pU16(ss, argBase, 12, 0);
				const lpTpl = this.pPtr(ss, argBase, 12, 2);
				const hParent = this.pU16(ss, argBase, 12, 6);
				const lpDlgFunc = this.pPtr(ss, argBase, 12, 8);
				const resId = lpTpl.selector === 0 ? lpTpl.offset : this.mem.readCString(lpTpl.selector, lpTpl.offset);
				this.activeDialogEnded = false;
				this.activeDialogResult = 1;
				const hwnd = this.createDialogFromResource(hInst || this.hInstance, resId, hParent, lpDlgFunc);
				if (hwnd && !this.activeDialogEnded) {
					// Immediately close modal dialog with OK in headless / non-blocking mode if not ended.
					this.windows.delete(hwnd);
					this.treeDirty = true;
				}
				return { argBytes: 12, retVal: this.activeDialogResult & 0xffff };
			}
			case 'EndDialog': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const nResult = this.pI16(ss, argBase, 4, 2);
				this.activeDialogEnded = true;
				this.activeDialogResult = nResult;
				this.windows.delete(hwnd);
				this.treeDirty = true;
				return { argBytes: 4, retVal: 1 };
			}
			case 'IsDialogMessage':
				return { argBytes: 6, retVal: 0 };
			case 'GetDlgItem': {
				const hDlg = this.pU16(ss, argBase, 4, 0);
				const id = this.pU16(ss, argBase, 4, 2);
				const dlg = this.windows.get(hDlg);
				if (!dlg) return { argBytes: 4, retVal: 0 };
				for (const cid of dlg.children) {
					const child = this.windows.get(cid);
					if (child && child.controlId === id) return { argBytes: 4, retVal: child.hwnd };
				}
				return { argBytes: 4, retVal: 0 };
			}
			case 'SetDlgItemText': {
				const hDlg = this.pU16(ss, argBase, 8, 0);
				const id = this.pU16(ss, argBase, 8, 2);
				const lpText = this.pPtr(ss, argBase, 8, 4);
				const child = this.findDlgItem(hDlg, id);
				if (child) {
					child.text = lpText.selector ? this.mem.readCString(lpText.selector, lpText.offset) : '';
					this.treeDirty = true;
				}
				return { argBytes: 8, retVal: 1 };
			}
			case 'GetDlgItemText': {
				const hDlg = this.pU16(ss, argBase, 10, 0);
				const id = this.pU16(ss, argBase, 10, 2);
				const lpBuf = this.pPtr(ss, argBase, 10, 4);
				const maxLen = this.pU16(ss, argBase, 10, 8);
				const child = this.findDlgItem(hDlg, id);
				return { argBytes: 10, retVal: this.mem.writeCString(lpBuf.selector, lpBuf.offset, child?.text ?? '', maxLen) };
			}
			case 'SetDlgItemInt': {
				const hDlg = this.pU16(ss, argBase, 8, 0);
				const id = this.pU16(ss, argBase, 8, 2);
				const val = this.pU16(ss, argBase, 8, 4);
				const signed = this.pU16(ss, argBase, 8, 6) !== 0;
				const child = this.findDlgItem(hDlg, id);
				if (child) {
					const num = signed && val >= 0x8000 ? val - 0x10000 : val;
					child.text = String(num);
					this.treeDirty = true;
				}
				return { argBytes: 8, retVal: 1 };
			}
			case 'GetDlgItemInt': {
				const hDlg = this.pU16(ss, argBase, 10, 0);
				const id = this.pU16(ss, argBase, 10, 2);
				const lpTrans = this.pPtr(ss, argBase, 10, 4);
				const child = this.findDlgItem(hDlg, id);
				const n = child ? Number.parseInt(child.text, 10) : NaN;
				if (lpTrans.selector) this.mem.writeU16(lpTrans.selector, lpTrans.offset, Number.isNaN(n) ? 0 : 1);
				return { argBytes: 10, retVal: (Number.isNaN(n) ? 0 : n) & 0xffff };
			}
			case 'CheckDlgButton': {
				const hDlg = this.pU16(ss, argBase, 6, 0);
				const id = this.pU16(ss, argBase, 6, 2);
				const check = this.pU16(ss, argBase, 6, 4);
				const child = this.findDlgItem(hDlg, id);
				if (child) {
					child.checked = check;
					this.treeDirty = true;
				}
				return { argBytes: 6, retVal: 1 };
			}
			case 'CheckRadioButton': {
				const hDlg = this.pU16(ss, argBase, 8, 0);
				const firstId = this.pU16(ss, argBase, 8, 2);
				const lastId = this.pU16(ss, argBase, 8, 4);
				const checkId = this.pU16(ss, argBase, 8, 6);
				const dlg = this.windows.get(hDlg);
				if (dlg) {
					for (const cid of dlg.children) {
						const c = this.windows.get(cid);
						if (c && c.controlId >= firstId && c.controlId <= lastId) {
							c.checked = c.controlId === checkId ? 1 : 0;
						}
					}
					this.treeDirty = true;
				}
				return { argBytes: 8, retVal: 1 };
			}
			case 'IsDlgButtonChecked': {
				const hDlg = this.pU16(ss, argBase, 4, 0);
				const id = this.pU16(ss, argBase, 4, 2);
				return { argBytes: 4, retVal: this.findDlgItem(hDlg, id)?.checked ?? 0 };
			}
			case 'SendDlgItemMessage': {
				const hDlg = this.pU16(ss, argBase, 12, 0);
				const id = this.pU16(ss, argBase, 12, 2);
				const msg = this.pU16(ss, argBase, 12, 4);
				const wParam = this.pU16(ss, argBase, 12, 6);
				const lParam = this.pU32(ss, argBase, 12, 8);
				const child = this.findDlgItem(hDlg, id);
				const res = child ? this.sendMessageInternal(child.hwnd, msg, wParam, lParam) : 0;
				return { argBytes: 12, retVal: res >>> 0, is32: true };
			}
			case 'DlgDirSelect':
				return { argBytes: 8, retVal: 0 };
			case 'DlgDirList':
				return { argBytes: 12, retVal: 0 };
			case 'AdjustWindowRect': {
				// PASCAL: LPRECT(4), DWORD dwStyle(4), BOOL bMenu(2) -> 10 bytes
				const lpRect = this.pPtr(ss, argBase, 10, 0);
				this.adjustWindowRect16(lpRect, this.pU32(ss, argBase, 10, 4), this.pU16(ss, argBase, 10, 8) !== 0);
				return { argBytes: 10, retVal: 1 };
			}
			case 'MapDialogRect': {
				const lpR = this.pPtr(ss, argBase, 6, 2);
				if (lpR.selector) {
					const l = Math.round((this.mem.readI16(lpR.selector, lpR.offset + 0) * 8) / 4);
					const t = Math.round((this.mem.readI16(lpR.selector, lpR.offset + 2) * 16) / 8);
					const r = Math.round((this.mem.readI16(lpR.selector, lpR.offset + 4) * 8) / 4);
					const b = Math.round((this.mem.readI16(lpR.selector, lpR.offset + 6) * 16) / 8);
					this.mem.writeU16(lpR.selector, lpR.offset + 0, l & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 2, t & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 4, r & 0xffff);
					this.mem.writeU16(lpR.selector, lpR.offset + 6, b & 0xffff);
				}
				return { argBytes: 6, retVal: 1 };
			}
			case 'GetDialogBaseUnits':
				return { argBytes: 0, retVal: 0x0010_0008, is32: true }; // baseY=16, baseX=8
			case 'MessageBeep':
				return { argBytes: 2, retVal: 1 };
			case 'FlashWindow':
				return { argBytes: 4, retVal: 0 };
			case 'GetKeyState':
			case 'GetAsyncKeyState':
				return { argBytes: 2, retVal: 0 };
			case 'RegisterWindowMessage': {
				const lpStr = this.pPtr(ss, argBase, 4, 0);
				const key = this.mem.readCString(lpStr.selector, lpStr.offset).toLowerCase();
				let atom = this.atoms.get(key);
				if (atom == null) {
					atom = this.nextAtom++;
					this.atoms.set(key, atom);
				}
				return { argBytes: 4, retVal: atom };
			}
			case 'GetMessagePos':
				return { argBytes: 0, retVal: 0, is32: true };
			case 'GetMessageTime':
				return { argBytes: 0, retVal: this.getTickCount(), is32: true };
			case 'ReplyMessage':
				return { argBytes: 4, retVal: 0 };
			case 'GetWindowWord': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const idx = this.pI16(ss, argBase, 4, 2);
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 4, retVal: 0 };
				if (idx === -6) return { argBytes: 4, retVal: win.hInstance };
				if (idx === -8) return { argBytes: 4, retVal: win.parentHwnd };
				if (idx === -12) return { argBytes: 4, retVal: win.controlId };
				if (idx >= 0 && idx + 2 <= win.extraBytes.byteLength) {
					return { argBytes: 4, retVal: win.extraBytes[idx] | (win.extraBytes[idx + 1] << 8) };
				}
				return { argBytes: 4, retVal: 0 };
			}
			case 'SetWindowWord': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const idx = this.pI16(ss, argBase, 6, 2);
				const val = this.pU16(ss, argBase, 6, 4);
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 6, retVal: 0 };
				if (idx === -12) {
					const prev = win.controlId;
					win.controlId = val;
					return { argBytes: 6, retVal: prev };
				}
				if (idx >= 0 && idx + 2 <= win.extraBytes.byteLength) {
					const prev = win.extraBytes[idx] | (win.extraBytes[idx + 1] << 8);
					win.extraBytes[idx] = val & 0xff;
					win.extraBytes[idx + 1] = (val >>> 8) & 0xff;
					return { argBytes: 6, retVal: prev };
				}
				return { argBytes: 6, retVal: 0 };
			}
			case 'GetWindowLong': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const idx = this.pI16(ss, argBase, 4, 2);
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 4, retVal: 0, is32: true };
				if (idx === -4) return { argBytes: 4, retVal: ((win.wndProc.selector << 16) | win.wndProc.offset) >>> 0, is32: true };
				if (idx === -16) return { argBytes: 4, retVal: win.style >>> 0, is32: true };
				if (idx === -20) return { argBytes: 4, retVal: win.exStyle >>> 0, is32: true };
				if (idx >= 0 && idx + 4 <= win.extraBytes.byteLength) {
					const v =
						win.extraBytes[idx] |
						(win.extraBytes[idx + 1] << 8) |
						(win.extraBytes[idx + 2] << 16) |
						(win.extraBytes[idx + 3] << 24);
					return { argBytes: 4, retVal: v >>> 0, is32: true };
				}
				return { argBytes: 4, retVal: 0, is32: true };
			}
			case 'SetWindowLong': {
				const hwnd = this.pU16(ss, argBase, 8, 0);
				const idx = this.pI16(ss, argBase, 8, 2);
				const val = this.pU32(ss, argBase, 8, 4);
				const win = this.windows.get(hwnd);
				if (!win) return { argBytes: 8, retVal: 0, is32: true };
				if (idx === -4) {
					const prev = ((win.wndProc.selector << 16) | win.wndProc.offset) >>> 0;
					win.wndProc = { selector: (val >>> 16) & 0xffff, offset: val & 0xffff };
					return { argBytes: 8, retVal: prev, is32: true };
				}
				if (idx === -16) {
					const prev = win.style >>> 0;
					win.style = val >>> 0;
					this.treeDirty = true;
					return { argBytes: 8, retVal: prev, is32: true };
				}
				if (idx === -20) {
					const prev = win.exStyle >>> 0;
					win.exStyle = val >>> 0;
					return { argBytes: 8, retVal: prev, is32: true };
				}
				if (idx >= 0 && idx + 4 <= win.extraBytes.byteLength) {
					const prev =
						(win.extraBytes[idx] |
							(win.extraBytes[idx + 1] << 8) |
							(win.extraBytes[idx + 2] << 16) |
							(win.extraBytes[idx + 3] << 24)) >>> 0;
					win.extraBytes[idx] = val & 0xff;
					win.extraBytes[idx + 1] = (val >>> 8) & 0xff;
					win.extraBytes[idx + 2] = (val >>> 16) & 0xff;
					win.extraBytes[idx + 3] = (val >>> 24) & 0xff;
					return { argBytes: 8, retVal: prev, is32: true };
				}
				return { argBytes: 8, retVal: 0, is32: true };
			}
			case 'GetClassWord':
				return { argBytes: 4, retVal: 0 };
			case 'SetClassWord':
				return { argBytes: 6, retVal: 0 };
			case 'GetClassLong':
				return { argBytes: 4, retVal: 0, is32: true };
			case 'SetClassLong':
				return { argBytes: 8, retVal: 0, is32: true };
			case 'OpenClipboard':
				return { argBytes: 2, retVal: 1 };
			case 'CloseClipboard':
				return { argBytes: 0, retVal: 1 };
			case 'EmptyClipboard':
				this.clipboardData.clear();
				return { argBytes: 0, retVal: 1 };
			case 'SetClipboardData': {
				const fmt = this.pU16(ss, argBase, 4, 0);
				const hMem = this.pU16(ss, argBase, 4, 2);
				this.clipboardData.set(fmt, hMem);
				return { argBytes: 4, retVal: hMem };
			}
			case 'GetClipboardData': {
				const fmt = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.clipboardData.get(fmt) ?? 0 };
			}
			case 'IsClipboardFormatAvailable': {
				const fmt = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.clipboardData.has(fmt) ? 1 : 0 };
			}
			case 'EnumClipboardFormats': {
				const fmt = this.pU16(ss, argBase, 2, 0);
				const keys = Array.from(this.clipboardData.keys());
				if (fmt === 0) return { argBytes: 2, retVal: keys[0] ?? 0 };
				const idx = keys.indexOf(fmt);
				return { argBytes: 2, retVal: idx >= 0 && idx + 1 < keys.length ? keys[idx + 1] : 0 };
			}
			case 'CountClipboardFormats':
				return { argBytes: 0, retVal: this.clipboardData.size };
			case 'GetClipboardOwner':
				return { argBytes: 0, retVal: this.activeHwnd };
			case 'RegisterClipboardFormat': {
				const lpFmt = this.pPtr(ss, argBase, 4, 0);
				const key = `cf:${this.mem.readCString(lpFmt.selector, lpFmt.offset).toLowerCase()}`;
				let atom = this.atoms.get(key);
				if (atom == null) {
					atom = this.nextAtom++;
					this.atoms.set(key, atom);
				}
				return { argBytes: 4, retVal: atom };
			}
			case 'GetClipboardFormatName':
				return { argBytes: 8, retVal: 0 };
			case 'LoadMenu': {
				const lpName = this.pPtr(ss, argBase, 6, 2);
				const resId = lpName.selector === 0 ? lpName.offset : this.mem.readCString(lpName.selector, lpName.offset);
				return { argBytes: 6, retVal: this.loadMenuResource(resId) };
			}
			case 'CreateMenu':
			case 'CreatePopupMenu': {
				const hmenu = this.nextMenuHandle++;
				this.menus.set(hmenu, { hmenu, items: [] });
				return { argBytes: 0, retVal: hmenu };
			}
			case 'DestroyMenu': {
				const hmenu = this.pU16(ss, argBase, 2, 0);
				this.menus.delete(hmenu);
				return { argBytes: 2, retVal: 1 };
			}
			case 'GetMenu': {
				const hwnd = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.windows.get(hwnd)?.hMenu ?? 0 };
			}
			case 'SetMenu': {
				const hwnd = this.pU16(ss, argBase, 4, 0);
				const hmenu = this.pU16(ss, argBase, 4, 2);
				const win = this.windows.get(hwnd);
				if (win) {
					win.hMenu = hmenu;
					this.treeDirty = true;
				}
				return { argBytes: 4, retVal: 1 };
			}
			case 'GetSystemMenu': {
				const hmenu = this.nextMenuHandle++;
				this.menus.set(hmenu, { hmenu, items: [] });
				return { argBytes: 4, retVal: hmenu };
			}
			case 'GetSubMenu': {
				const hmenu = this.pU16(ss, argBase, 4, 0);
				const pos = this.pU16(ss, argBase, 4, 2);
				const menu = this.menus.get(hmenu);
				return { argBytes: 4, retVal: menu?.items[pos]?.subMenu ?? 0 };
			}
			case 'CheckMenuItem': {
				const hmenu = this.pU16(ss, argBase, 6, 0);
				const id = this.pU16(ss, argBase, 6, 2);
				const check = this.pU16(ss, argBase, 6, 4);
				const item = this.findMenuItem(hmenu, id);
				if (item) {
					if ((check & 0x0008) !== 0) item.flags |= 0x0008;
					else item.flags &= ~0x0008;
					this.treeDirty = true;
				}
				return { argBytes: 6, retVal: 0 };
			}
			case 'EnableMenuItem': {
				const hmenu = this.pU16(ss, argBase, 6, 0);
				const id = this.pU16(ss, argBase, 6, 2);
				const enable = this.pU16(ss, argBase, 6, 4);
				const item = this.findMenuItem(hmenu, id);
				if (item) {
					if ((enable & 0x0003) !== 0) item.flags |= 0x0001;
					else item.flags &= ~0x0003;
					this.treeDirty = true;
				}
				return { argBytes: 6, retVal: 0 };
			}
			case 'AppendMenu': {
				const hmenu = this.pU16(ss, argBase, 10, 0);
				const flags = this.pU16(ss, argBase, 10, 2);
				const id = this.pU16(ss, argBase, 10, 4);
				const lpNew = this.pPtr(ss, argBase, 10, 6);
				const menu = this.menus.get(hmenu);
				if (menu) {
					const text = lpNew.selector ? this.mem.readCString(lpNew.selector, lpNew.offset) : '';
					menu.items.push({ id, text, flags, subMenu: (flags & 0x0010) ? id : undefined });
					this.treeDirty = true;
				}
				return { argBytes: 10, retVal: 1 };
			}
			case 'ChangeMenu':
				return { argBytes: 12, retVal: 1 };
			case 'InsertMenu':
			case 'ModifyMenu':
				return { argBytes: 12, retVal: 1 };
			case 'DeleteMenu':
				return { argBytes: 6, retVal: 1 };
			case 'DrawMenuBar':
				this.treeDirty = true;
				return { argBytes: 2, retVal: 1 };
			case 'GetMenuItemCount': {
				const hmenu = this.pU16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.menus.get(hmenu)?.items.length ?? 0 };
			}
			case 'GetMenuItemID': {
				const hmenu = this.pU16(ss, argBase, 4, 0);
				const pos = this.pU16(ss, argBase, 4, 2);
				return { argBytes: 4, retVal: this.menus.get(hmenu)?.items[pos]?.id ?? 0xffff };
			}
			case 'GetMenuString': {
				const hmenu = this.pU16(ss, argBase, 12, 0);
				const id = this.pU16(ss, argBase, 12, 2);
				const lpBuf = this.pPtr(ss, argBase, 12, 4);
				const maxLen = this.pU16(ss, argBase, 12, 8);
				const item = this.findMenuItem(hmenu, id);
				return { argBytes: 12, retVal: this.mem.writeCString(lpBuf.selector, lpBuf.offset, item?.text ?? '', maxLen) };
			}
			case 'HiliteMenuItem':
				return { argBytes: 8, retVal: 1 };
			case 'CreateCaret':
				return { argBytes: 8, retVal: 0 };
			case 'DestroyCaret':
				return { argBytes: 0, retVal: 0 };
			case 'SetCaretPos':
				return { argBytes: 4, retVal: 0 };
			case 'HideCaret':
			case 'ShowCaret':
				return { argBytes: 2, retVal: 0 };
			case 'WinHelp':
				return { argBytes: 12, retVal: 1 };
			case 'LoadCursor':
				return { argBytes: 6, retVal: 1 };
			case 'LoadIcon':
				return { argBytes: 6, retVal: 1 };
			case 'LoadBitmap': {
				const lpName = this.pPtr(ss, argBase, 6, 2);
				const resId = lpName.selector === 0 ? lpName.offset : this.mem.readCString(lpName.selector, lpName.offset);
				const entry = findNeResource(this.image, NeResourceTypeId.RT_BITMAP, resId);
				if (entry) {
					const surface = this.gdi.decodeDibBytes(entry.data);
					if (surface) {
						return { argBytes: 6, retVal: this.toGdi16(this.gdi.createBitmapFromSurface(surface, 24)) };
					}
				}
				const fallback = this.gdi.createBitmap(16, 16, 1, 24);
				return { argBytes: 6, retVal: this.toGdi16(fallback) };
			}
			case 'LoadString': {
				const id = this.pU16(ss, argBase, 10, 2);
				const lpBuf = this.pPtr(ss, argBase, 10, 4);
				const maxLen = this.pU16(ss, argBase, 10, 8);
				const str = loadNeStringResource(this.image, id);
				if (str == null) return { argBytes: 10, retVal: 0 };
				return { argBytes: 10, retVal: this.mem.writeCString(lpBuf.selector, lpBuf.offset, str, maxLen) };
			}
			case 'LoadAccelerators': {
				const lpName = this.pPtr(ss, argBase, 6, 2);
				const resId = lpName.selector === 0 ? lpName.offset : this.mem.readCString(lpName.selector, lpName.offset);
				const entry = findNeResource(this.image, NeResourceTypeId.RT_ACCELERATOR, resId);
				if (!entry) return { argBytes: 6, retVal: 0 };
				const handle = this.nextAccelHandle++;
				this.accelerators.set(handle, parseNeAcceleratorResource(entry.data));
				return { argBytes: 6, retVal: handle };
			}
			case 'TranslateAccelerator': {
				const hwnd = this.pU16(ss, argBase, 8, 0);
				const hAcc = this.pU16(ss, argBase, 8, 2);
				const lpMsg = this.pPtr(ss, argBase, 8, 4);
				const table = this.accelerators.get(hAcc);
				if (!table || !lpMsg.selector) return { argBytes: 8, retVal: 0 };
				const msg = this.mem.readU16(lpMsg.selector, lpMsg.offset + 2);
				const wParam = this.mem.readU16(lpMsg.selector, lpMsg.offset + 4);
				if (msg === WM16_KEYDOWN || msg === WM16_CHAR) {
					for (const acc of table) {
						if (acc.key === wParam) {
							this.sendMessageInternal(hwnd, WM16_COMMAND, acc.cmd, 0x0001_0000);
							return { argBytes: 8, retVal: 1 };
						}
					}
				}
				return { argBytes: 8, retVal: 0 };
			}
			case 'GetSystemMetrics': {
				const idx = this.pI16(ss, argBase, 2, 0);
				if (idx >= 0 && isWin31WasmEnabled()) {
					const exp = getWin31WasmExports();
					if (exp) {
						return { argBytes: 2, retVal: exp.win31_get_system_metric(idx) & 0xffff };
					}
				}
				const metrics: Record<number, number> = {
					0: 640, // SM_CXSCREEN
					1: 480, // SM_CYSCREEN
					2: 16, // SM_CXVSCROLL
					3: 16, // SM_CYHSCROLL
					4: 19, // SM_CYCAPTION
					5: 1, // SM_CXBORDER
					6: 1, // SM_CYBORDER
					7: 4, // SM_CXDLGFRAME
					8: 4, // SM_CYDLGFRAME
					9: 16, // SM_CYVTHUMB
					10: 16, // SM_CXHTHUMB
					11: 32, // SM_CXICON
					12: 32, // SM_CYICON
					13: 32, // SM_CXCURSOR
					14: 32, // SM_CYCURSOR
					15: 18, // SM_CYMENU
					16: 640, // SM_CXFULLSCREEN
					17: 461, // SM_CYFULLSCREEN
					19: 1, // SM_MOUSEPRESENT
					20: 16, // SM_CYVSCROLL
					21: 16, // SM_CXHSCROLL
					28: 112, // SM_CXMIN
					29: 27, // SM_CYMIN
					30: 18, // SM_CXSIZE
					31: 18, // SM_CYSIZE
					32: 4, // SM_CXFRAME
					33: 4, // SM_CYFRAME
					34: 112, // SM_CXMINTRACK
					35: 27, // SM_CYMINTRACK
					36: 4, // SM_CXDOUBLECLK
					37: 4, // SM_CYDOUBLECLK
					38: 75, // SM_CXICONSPACING
					39: 75, // SM_CYICONSPACING
				};
				return { argBytes: 2, retVal: (metrics[idx] ?? 0) & 0xffff };
			}
			case 'GetSysColor': {
				const idx = this.pI16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.gdi.getSysColor(idx) >>> 0, is32: true };
			}
			case '_wsprintf': {
				// cdecl! Caller cleans stack (argBytes = 0).
				// Stack: [argBase+0] = lpOut (far ptr), [argBase+4] = lpFmt (far ptr), [argBase+8..] = varargs
				const outOff = this.mem.readU16(ss, argBase);
				const outSeg = this.mem.readU16(ss, argBase + 2);
				const fmtOff = this.mem.readU16(ss, argBase + 4);
				const fmtSeg = this.mem.readU16(ss, argBase + 6);
				const fmt = this.mem.readCString(fmtSeg, fmtOff);
				const formatted = this.formatPrintf16(fmt, ss, (argBase + 8) & 0xffff);
				const written = this.mem.writeCString(outSeg, outOff, formatted, 1024);
				return { argBytes: 0, retVal: written };
			}
			case 'wvsprintf': {
				const lpOut = this.pPtr(ss, argBase, 12, 0);
				const lpFmt = this.pPtr(ss, argBase, 12, 4);
				const lpArgs = this.pPtr(ss, argBase, 12, 8);
				const fmt = this.mem.readCString(lpFmt.selector, lpFmt.offset);
				const formatted = this.formatPrintf16(fmt, lpArgs.selector, lpArgs.offset);
				const written = this.mem.writeCString(lpOut.selector, lpOut.offset, formatted, 1024);
				return { argBytes: 12, retVal: written };
			}
			case 'lstrcmp': {
				const s1 = this.pPtr(ss, argBase, 8, 0);
				const s2 = this.pPtr(ss, argBase, 8, 4);
				const a = this.mem.readCString(s1.selector, s1.offset);
				const b = this.mem.readCString(s2.selector, s2.offset);
				return { argBytes: 8, retVal: (a < b ? -1 : a > b ? 1 : 0) & 0xffff };
			}
			case 'lstrcmpi': {
				const s1 = this.pPtr(ss, argBase, 8, 0);
				const s2 = this.pPtr(ss, argBase, 8, 4);
				const a = this.mem.readCString(s1.selector, s1.offset).toLowerCase();
				const b = this.mem.readCString(s2.selector, s2.offset).toLowerCase();
				return { argBytes: 8, retVal: (a < b ? -1 : a > b ? 1 : 0) & 0xffff };
			}
			case 'AnsiUpper': {
				const p = this.pPtr(ss, argBase, 4, 0);
				if (p.selector === 0) {
					return { argBytes: 4, retVal: String.fromCharCode(p.offset & 0xff).toUpperCase().charCodeAt(0), is32: true };
				}
				const text = this.mem.readCString(p.selector, p.offset).toUpperCase();
				this.mem.writeCString(p.selector, p.offset, text, 65535);
				return { argBytes: 4, retVal: ((p.selector << 16) | p.offset) >>> 0, is32: true };
			}
			case 'AnsiLower': {
				const p = this.pPtr(ss, argBase, 4, 0);
				if (p.selector === 0) {
					return { argBytes: 4, retVal: String.fromCharCode(p.offset & 0xff).toLowerCase().charCodeAt(0), is32: true };
				}
				const text = this.mem.readCString(p.selector, p.offset).toLowerCase();
				this.mem.writeCString(p.selector, p.offset, text, 65535);
				return { argBytes: 4, retVal: ((p.selector << 16) | p.offset) >>> 0, is32: true };
			}
			case 'AnsiNext': {
				const p = this.pPtr(ss, argBase, 4, 0);
				const ch = p.selector ? this.mem.readU8(p.selector, p.offset) : 0;
				const nextOff = ch !== 0 ? (p.offset + 1) & 0xffff : p.offset;
				return { argBytes: 4, retVal: ((p.selector << 16) | nextOff) >>> 0, is32: true };
			}
			case 'AnsiPrev': {
				const start = this.pPtr(ss, argBase, 8, 0);
				const cur = this.pPtr(ss, argBase, 8, 4);
				const prevOff = cur.offset > start.offset ? (cur.offset - 1) & 0xffff : start.offset;
				return { argBytes: 8, retVal: ((cur.selector << 16) | prevOff) >>> 0, is32: true };
			}
			case 'SetDoubleClickTime': {
				const ms = this.pU16(ss, argBase, 2, 0);
				this.doubleClickTime = ms > 0 ? ms : 500;
				return { argBytes: 2, retVal: 0 };
			}
			case 'GetDoubleClickTime':
				return { argBytes: 0, retVal: this.doubleClickTime };
			case 'SetProp': {
				const hwnd = this.pU16(ss, argBase, 8, 0);
				const lpStr = this.pPtr(ss, argBase, 8, 2);
				const hData = this.pU16(ss, argBase, 8, 6);
				const key = lpStr.selector === 0 ? `#${lpStr.offset}` : this.mem.readCString(lpStr.selector, lpStr.offset).toLowerCase();
				let map = this.windowProps.get(hwnd);
				if (!map) {
					map = new Map();
					this.windowProps.set(hwnd, map);
				}
				map.set(key, hData);
				return { argBytes: 8, retVal: 1 };
			}
			case 'GetProp': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpStr = this.pPtr(ss, argBase, 6, 2);
				const key = lpStr.selector === 0 ? `#${lpStr.offset}` : this.mem.readCString(lpStr.selector, lpStr.offset).toLowerCase();
				return { argBytes: 6, retVal: this.windowProps.get(hwnd)?.get(key) ?? 0 };
			}
			case 'RemoveProp': {
				const hwnd = this.pU16(ss, argBase, 6, 0);
				const lpStr = this.pPtr(ss, argBase, 6, 2);
				const key = lpStr.selector === 0 ? `#${lpStr.offset}` : this.mem.readCString(lpStr.selector, lpStr.offset).toLowerCase();
				const map = this.windowProps.get(hwnd);
				const prev = map?.get(key) ?? 0;
				map?.delete(key);
				return { argBytes: 6, retVal: prev };
			}
			case 'GetCaretPos': {
				const lpPt = this.pPtr(ss, argBase, 4, 0);
				this.mem.writeU16(lpPt.selector, lpPt.offset, 0);
				this.mem.writeU16(lpPt.selector, lpPt.offset + 2, 0);
				return { argBytes: 4, retVal: 0 };
			}
			case 'SwapMouseButton':
				return { argBytes: 2, retVal: 0 };
			case 'GetWindowTask':
				return { argBytes: 2, retVal: this.hInstance };
			case 'GetTopWindow': {
				const hwndParent = this.pU16(ss, argBase, 2, 0);
				if (hwndParent === 0) return { argBytes: 2, retVal: this.getPrimaryWindow()?.hwnd ?? 0 };
				for (const w of this.windows.values()) {
					if (w.parentHwnd === hwndParent) return { argBytes: 2, retVal: w.hwnd };
				}
				return { argBytes: 2, retVal: 0 };
			}
			case 'GetCapture':
				return { argBytes: 0, retVal: this.captureHwnd };
			case 'GetCursorPos': {
				const lpPt = this.pPtr(ss, argBase, 4, 0);
				this.mem.writeU16(lpPt.selector, lpPt.offset, 0);
				this.mem.writeU16(lpPt.selector, lpPt.offset + 2, 0);
				return { argBytes: 4, retVal: 0 };
			}
			case 'GetCursor':
				return { argBytes: 0, retVal: 1 };
			case 'GetMenuState':
				return { argBytes: 6, retVal: 0 };
			case 'MapWindowPoints':
				return { argBytes: 10, retVal: 0, is32: true };
			case 'GetMenuCheckMarkDimensions':
				return { argBytes: 0, retVal: ((13 << 16) | 13) >>> 0, is32: true };
			case 'GetFreeSystemResources':
				return { argBytes: 2, retVal: 85 };
			case 'DefDlgProc': {
				return this.dispatchUser('DefWindowProc', ss, argBase, retCs, retIp, sp);
			}
			case 'TrackPopupMenu':
				return { argBytes: 16, retVal: 0 };
			case 'CreateWindowEx': {
				// PASCAL: dwExStyle (4 bytes) pushed first (highest address), followed by CreateWindow's 30 bytes at argBase..argBase+29.
				const res = this.dispatchUser('CreateWindow', ss, argBase, retCs, retIp, sp);
				return { ...res, argBytes: 34 };
			}
			case 'AdjustWindowRectEx': {
				// PASCAL: LPRECT(4), DWORD dwStyle(4), BOOL bMenu(2), DWORD dwExStyle(4) -> 14 bytes total
				const lpRect = this.pPtr(ss, argBase, 14, 0);
				this.adjustWindowRect16(lpRect, this.pU32(ss, argBase, 14, 4), this.pU16(ss, argBase, 14, 8) !== 0);
				return { argBytes: 14, retVal: 1 };
			}
			case 'ClipCursor':
				return { argBytes: 4, retVal: 0 };
			case 'EnumWindows':
				return { argBytes: 8, retVal: 1 };
			case 'EnumChildWindows':
				return { argBytes: 10, retVal: 1 };
			case 'SetClipboardViewer':
				return { argBytes: 2, retVal: 0 };
			case 'GetClipboardViewer':
				return { argBytes: 0, retVal: 0 };
			case 'ChangeClipboardChain':
				return { argBytes: 4, retVal: 1 };
			case 'SetCaretBlinkTime':
				return { argBytes: 2, retVal: 0 };
			case 'GetCaretBlinkTime':
				return { argBytes: 0, retVal: 500 };
			case 'InSendMessage':
				return { argBytes: 0, retVal: 0 };
			case 'OpenComm':
				return { argBytes: 8, retVal: 0xffff };
			case 'SetCommState':
				return { argBytes: 4, retVal: 0 };
			case 'GetCommState':
			case 'GetCommError':
				return { argBytes: 6, retVal: 0 };
			case 'ReadComm':
			case 'WriteComm':
			case 'BuildCommDCB':
				return { argBytes: 8, retVal: 0 };
			case 'TransmitCommChar':
			case 'SetCommEventMask':
			case 'GetCommEventMask':
			case 'UngetCommChar':
			case 'EscapeCommFunction':
			case 'FlushComm':
				return { argBytes: 4, retVal: 0 };
			case 'CloseComm':
			case 'SetCommBreak':
			case 'ClearCommBreak':
				return { argBytes: 2, retVal: 0 };
			default:
				return this.unresolvedApi('USER', name);
		}
	}

	// -----------------------------------------------------------------------
	// GDI API Implementation (bridges directly into GdiSubsystem)
	// -----------------------------------------------------------------------

	private dispatchGdi(
		name: string,
		ss: number,
		argBase: number,
	): { argBytes: number; retVal: number; is32?: boolean } {
		switch (name) {
			case 'SetBkColor': {
				const dc = this.gdi.getDc(this.toGdi32(this.pU16(ss, argBase, 6, 0)));
				const color = this.pU32(ss, argBase, 6, 2);
				if (!dc) return { argBytes: 6, retVal: 0x00ff_ffff, is32: true };
				const prev = dc.bkColor;
				dc.bkColor = color & 0x00ff_ffff;
				return { argBytes: 6, retVal: prev >>> 0, is32: true };
			}
			case 'SetBkMode': {
				const dc = this.gdi.getDc(this.toGdi32(this.pU16(ss, argBase, 4, 0)));
				const mode = this.pI16(ss, argBase, 4, 2);
				if (!dc) return { argBytes: 4, retVal: OPAQUE };
				const prev = dc.bkMode;
				dc.bkMode = mode === TRANSPARENT ? TRANSPARENT : OPAQUE;
				return { argBytes: 4, retVal: prev };
			}
			case 'SetMapMode': {
				const dc = this.gdi.getDc(this.toGdi32(this.pU16(ss, argBase, 4, 0)));
				const mode = this.pI16(ss, argBase, 4, 2);
				if (!dc) return { argBytes: 4, retVal: 1 };
				const prev = dc.mapMode;
				dc.mapMode = mode;
				return { argBytes: 4, retVal: prev };
			}
			case 'SetROP2': {
				const dc = this.gdi.getDc(this.toGdi32(this.pU16(ss, argBase, 4, 0)));
				const rop = this.pI16(ss, argBase, 4, 2);
				if (!dc) return { argBytes: 4, retVal: 13 };
				const prev = dc.rop2;
				dc.rop2 = rop;
				return { argBytes: 4, retVal: prev };
			}
			case 'SetTextColor': {
				const dc = this.gdi.getDc(this.toGdi32(this.pU16(ss, argBase, 6, 0)));
				const color = this.pU32(ss, argBase, 6, 2);
				if (!dc) return { argBytes: 6, retVal: 0, is32: true };
				const prev = dc.textColor;
				dc.textColor = color & 0x00ff_ffff;
				return { argBytes: 6, retVal: prev >>> 0, is32: true };
			}
			case 'SetTextAlign': {
				const dc = this.gdi.getDc(this.toGdi32(this.pU16(ss, argBase, 4, 0)));
				const align = this.pU16(ss, argBase, 4, 2);
				if (!dc) return { argBytes: 4, retVal: 0 };
				const prev = dc.textAlign;
				dc.textAlign = align;
				return { argBytes: 4, retVal: prev };
			}
			case 'SetWindowOrg': {
				const dc = this.gdi.getDc(this.toGdi32(this.pU16(ss, argBase, 6, 0)));
				const x = this.pI16(ss, argBase, 6, 2);
				const y = this.pI16(ss, argBase, 6, 4);
				if (!dc) return { argBytes: 6, retVal: 0, is32: true };
				const prev = (((dc.windowOrgY & 0xffff) << 16) | (dc.windowOrgX & 0xffff)) >>> 0;
				dc.windowOrgX = x;
				dc.windowOrgY = y;
				return { argBytes: 6, retVal: prev, is32: true };
			}
			case 'SetWindowExt': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const x = this.pI16(ss, argBase, 6, 2);
				const y = this.pI16(ss, argBase, 6, 4);
				if (!hdc32) return { argBytes: 6, retVal: 0x0001_0001, is32: true };
				const ext = this.dcExtents.get(hdc32) ?? { wx: 1, wy: 1, vx: 1, vy: 1 };
				const prev = (((ext.wy & 0xffff) << 16) | (ext.wx & 0xffff)) >>> 0;
				if (x !== 0) ext.wx = x;
				if (y !== 0) ext.wy = y;
				this.dcExtents.set(hdc32, ext);
				return { argBytes: 6, retVal: prev, is32: true };
			}
			case 'SetViewportOrg': {
				const dc = this.gdi.getDc(this.toGdi32(this.pU16(ss, argBase, 6, 0)));
				const x = this.pI16(ss, argBase, 6, 2);
				const y = this.pI16(ss, argBase, 6, 4);
				if (!dc) return { argBytes: 6, retVal: 0, is32: true };
				const prev = (((dc.viewportOrgY & 0xffff) << 16) | (dc.viewportOrgX & 0xffff)) >>> 0;
				dc.viewportOrgX = x;
				dc.viewportOrgY = y;
				return { argBytes: 6, retVal: prev, is32: true };
			}
			case 'SetViewportExt': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const x = this.pI16(ss, argBase, 6, 2);
				const y = this.pI16(ss, argBase, 6, 4);
				if (!hdc32) return { argBytes: 6, retVal: 0x0001_0001, is32: true };
				const ext = this.dcExtents.get(hdc32) ?? { wx: 1, wy: 1, vx: 1, vy: 1 };
				const prev = (((ext.vy & 0xffff) << 16) | (ext.vx & 0xffff)) >>> 0;
				if (x !== 0) ext.vx = x;
				if (y !== 0) ext.vy = y;
				this.dcExtents.set(hdc32, ext);
				return { argBytes: 6, retVal: prev, is32: true };
			}
			case 'MoveTo': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const x = this.pI16(ss, argBase, 6, 2);
				const y = this.pI16(ss, argBase, 6, 4);
				const prev = this.gdi.moveToEx(hdc32, x, y);
				const packed = prev ? (((prev.prevY & 0xffff) << 16) | (prev.prevX & 0xffff)) >>> 0 : 0;
				return { argBytes: 6, retVal: packed, is32: true };
			}
			case 'LineTo': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const x = this.pI16(ss, argBase, 6, 2);
				const y = this.pI16(ss, argBase, 6, 4);
				return { argBytes: 6, retVal: this.gdi.lineTo(hdc32, x, y) ? 1 : 0 };
			}
			case 'Rectangle': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 10, 0));
				const ok = this.gdi.rectangle(
					hdc32,
					this.pI16(ss, argBase, 10, 2),
					this.pI16(ss, argBase, 10, 4),
					this.pI16(ss, argBase, 10, 6),
					this.pI16(ss, argBase, 10, 8),
				);
				return { argBytes: 10, retVal: ok ? 1 : 0 };
			}
			case 'RoundRect': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 14, 0));
				const ok = this.gdi.roundRect(
					hdc32,
					this.pI16(ss, argBase, 14, 2),
					this.pI16(ss, argBase, 14, 4),
					this.pI16(ss, argBase, 14, 6),
					this.pI16(ss, argBase, 14, 8),
					this.pI16(ss, argBase, 14, 10),
					this.pI16(ss, argBase, 14, 12),
				);
				return { argBytes: 14, retVal: ok ? 1 : 0 };
			}
			case 'Ellipse': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 10, 0));
				const ok = this.gdi.ellipse(
					hdc32,
					this.pI16(ss, argBase, 10, 2),
					this.pI16(ss, argBase, 10, 4),
					this.pI16(ss, argBase, 10, 6),
					this.pI16(ss, argBase, 10, 8),
				);
				return { argBytes: 10, retVal: ok ? 1 : 0 };
			}
			case 'Polygon':
			case 'Polyline': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 8, 0));
				const lpPts = this.pPtr(ss, argBase, 8, 2);
				const count = Math.min(1024, Math.max(0, this.pI16(ss, argBase, 8, 6)));
				const pts: Array<{ x: number; y: number }> = [];
				for (let i = 0; i < count; i++) {
					pts.push({
						x: this.mem.readI16(lpPts.selector, lpPts.offset + i * 4),
						y: this.mem.readI16(lpPts.selector, lpPts.offset + i * 4 + 2),
					});
				}
				const ok = name === 'Polygon' ? this.gdi.polygon(hdc32, pts) : this.gdi.polyline(hdc32, pts);
				return { argBytes: 8, retVal: ok ? 1 : 0 };
			}
			case 'SetPixel': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 10, 0));
				const x = this.pI16(ss, argBase, 10, 2);
				const y = this.pI16(ss, argBase, 10, 4);
				const col = this.pU32(ss, argBase, 10, 6);
				return { argBytes: 10, retVal: this.gdi.setPixel(hdc32, x, y, col) >>> 0, is32: true };
			}
			case 'GetPixel': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const x = this.pI16(ss, argBase, 6, 2);
				const y = this.pI16(ss, argBase, 6, 4);
				return { argBytes: 6, retVal: this.gdi.getPixel(hdc32, x, y) >>> 0, is32: true };
			}
			case 'TextOut': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 12, 0));
				const x = this.pI16(ss, argBase, 12, 2);
				const y = this.pI16(ss, argBase, 12, 4);
				const lpStr = this.pPtr(ss, argBase, 12, 6);
				const count = Math.max(0, this.pI16(ss, argBase, 12, 10));
				const text = this.mem.readFixedString(lpStr.selector, lpStr.offset, count);
				return { argBytes: 12, retVal: this.gdi.textOut(hdc32, x, y, text) ? 1 : 0 };
			}
			case 'ExtTextOut': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 22, 0));
				const x = this.pI16(ss, argBase, 22, 2);
				const y = this.pI16(ss, argBase, 22, 4);
				const options = this.pU16(ss, argBase, 22, 6);
				const lpRect = this.pPtr(ss, argBase, 22, 8);
				const lpStr = this.pPtr(ss, argBase, 22, 12);
				const count = Math.max(0, this.pI16(ss, argBase, 22, 16));
				const text = this.mem.readFixedString(lpStr.selector, lpStr.offset, count);
				const rect = lpRect.selector
					? {
							left: this.mem.readI16(lpRect.selector, lpRect.offset + 0),
							top: this.mem.readI16(lpRect.selector, lpRect.offset + 2),
							right: this.mem.readI16(lpRect.selector, lpRect.offset + 4),
							bottom: this.mem.readI16(lpRect.selector, lpRect.offset + 6),
						}
					: null;
				return { argBytes: 22, retVal: this.gdi.extTextOut(hdc32, x, y, options, rect, text) ? 1 : 0 };
			}
			case 'GetTextExtent': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 8, 0));
				const lpStr = this.pPtr(ss, argBase, 8, 2);
				const count = Math.max(0, this.pI16(ss, argBase, 8, 6));
				const text = this.mem.readFixedString(lpStr.selector, lpStr.offset, count);
				const ext = this.gdi.getTextExtent(hdc32, text);
				return { argBytes: 8, retVal: (((ext.cy & 0xffff) << 16) | (ext.cx & 0xffff)) >>> 0, is32: true };
			}
			case 'GetTextMetrics': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const lpTm = this.pPtr(ss, argBase, 6, 2);
				const tm = this.gdi.getTextMetrics(hdc32);
				if (lpTm.selector) {
					// 16-bit TEXTMETRIC struct (2-byte int fields for first 11 members)
					this.mem.writeU16(lpTm.selector, lpTm.offset + 0, tm.tmHeight & 0xffff);
					this.mem.writeU16(lpTm.selector, lpTm.offset + 2, tm.tmAscent & 0xffff);
					this.mem.writeU16(lpTm.selector, lpTm.offset + 4, tm.tmDescent & 0xffff);
					this.mem.writeU16(lpTm.selector, lpTm.offset + 6, tm.tmInternalLeading & 0xffff);
					this.mem.writeU16(lpTm.selector, lpTm.offset + 8, tm.tmExternalLeading & 0xffff);
					this.mem.writeU16(lpTm.selector, lpTm.offset + 10, tm.tmAveCharWidth & 0xffff);
					this.mem.writeU16(lpTm.selector, lpTm.offset + 12, tm.tmMaxCharWidth & 0xffff);
					this.mem.writeU16(lpTm.selector, lpTm.offset + 14, tm.tmWeight & 0xffff);
					this.mem.writeU8(lpTm.selector, lpTm.offset + 16, 0); // tmItalic
					this.mem.writeU8(lpTm.selector, lpTm.offset + 17, 0); // tmUnderlined
					this.mem.writeU8(lpTm.selector, lpTm.offset + 18, 0); // tmStruckOut
					this.mem.writeU8(lpTm.selector, lpTm.offset + 19, 32); // tmFirstChar
					this.mem.writeU8(lpTm.selector, lpTm.offset + 20, 255); // tmLastChar
					this.mem.writeU8(lpTm.selector, lpTm.offset + 21, 32); // tmDefaultChar
					this.mem.writeU8(lpTm.selector, lpTm.offset + 22, 32); // tmBreakChar
					this.mem.writeU8(lpTm.selector, lpTm.offset + 23, 0); // tmPitchAndFamily
					this.mem.writeU8(lpTm.selector, lpTm.offset + 24, 0); // tmCharSet
					this.mem.writeU16(lpTm.selector, lpTm.offset + 25, 0); // tmOverhang
					this.mem.writeU16(lpTm.selector, lpTm.offset + 27, 96); // tmDigitizedAspectX
					this.mem.writeU16(lpTm.selector, lpTm.offset + 29, 96); // tmDigitizedAspectY
				}
				return { argBytes: 6, retVal: 1 };
			}
			case 'BitBlt': {
				const dst = this.toGdi32(this.pU16(ss, argBase, 20, 0));
				const dx = this.pI16(ss, argBase, 20, 2);
				const dy = this.pI16(ss, argBase, 20, 4);
				const w = this.pI16(ss, argBase, 20, 6);
				const h = this.pI16(ss, argBase, 20, 8);
				const src = this.toGdi32(this.pU16(ss, argBase, 20, 10));
				const sx = this.pI16(ss, argBase, 20, 12);
				const sy = this.pI16(ss, argBase, 20, 14);
				const rop = this.pU32(ss, argBase, 20, 16) || SRCCOPY;
				return { argBytes: 20, retVal: this.gdi.bitBlt(dst, dx, dy, w, h, src, sx, sy, rop) ? 1 : 0 };
			}
			case 'PatBlt': {
				const dst = this.toGdi32(this.pU16(ss, argBase, 14, 0));
				const x = this.pI16(ss, argBase, 14, 2);
				const y = this.pI16(ss, argBase, 14, 4);
				const w = this.pI16(ss, argBase, 14, 6);
				const h = this.pI16(ss, argBase, 14, 8);
				const rop = this.pU32(ss, argBase, 14, 10);
				return { argBytes: 14, retVal: this.gdi.patBlt(dst, x, y, w, h, rop) ? 1 : 0 };
			}
			case 'StretchBlt': {
				const dst = this.toGdi32(this.pU16(ss, argBase, 24, 0));
				const dx = this.pI16(ss, argBase, 24, 2);
				const dy = this.pI16(ss, argBase, 24, 4);
				const dw = this.pI16(ss, argBase, 24, 6);
				const dh = this.pI16(ss, argBase, 24, 8);
				const src = this.toGdi32(this.pU16(ss, argBase, 24, 10));
				const sx = this.pI16(ss, argBase, 24, 12);
				const sy = this.pI16(ss, argBase, 24, 14);
				const sw = this.pI16(ss, argBase, 24, 16);
				const sh = this.pI16(ss, argBase, 24, 18);
				const rop = this.pU32(ss, argBase, 24, 20) || SRCCOPY;
				return { argBytes: 24, retVal: this.gdi.stretchBlt(dst, dx, dy, dw, dh, src, sx, sy, sw, sh, rop) ? 1 : 0 };
			}
			case 'GetStockObject': {
				const idx = this.pI16(ss, argBase, 2, 0);
				return { argBytes: 2, retVal: this.toGdi16(this.gdi.getStockObject(idx)) };
			}
			case 'SelectObject': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 4, 0));
				const hObj32 = this.toGdi32(this.pU16(ss, argBase, 4, 2));
				return { argBytes: 4, retVal: this.toGdi16(this.gdi.selectObject(hdc32, hObj32)) };
			}
			case 'DeleteObject': {
				const h16 = this.pU16(ss, argBase, 2, 0);
				const h32 = this.toGdi32(h16);
				const ok = h32 ? this.gdi.deleteObject(h32) : true;
				return { argBytes: 2, retVal: ok ? 1 : 0 };
			}
			case 'DeleteDC': {
				const h16 = this.pU16(ss, argBase, 2, 0);
				const h32 = this.toGdi32(h16);
				return { argBytes: 2, retVal: h32 && this.gdi.deleteDc(h32) ? 1 : 0 };
			}
			case 'SaveDC': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 2, 0));
				return { argBytes: 2, retVal: this.gdi.saveDc(hdc32) };
			}
			case 'RestoreDC': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 4, 0));
				const saved = this.pI16(ss, argBase, 4, 2);
				return { argBytes: 4, retVal: this.gdi.restoreDc(hdc32, saved) ? 1 : 0 };
			}
			case 'CreateCompatibleDC': {
				const ref32 = this.toGdi32(this.pU16(ss, argBase, 2, 0));
				return { argBytes: 2, retVal: this.toGdi16(this.gdi.createCompatibleDc(ref32)) };
			}
			case 'CreateDC':
			case 'CreateIC': {
				return { argBytes: 16, retVal: this.toGdi16(this.gdi.createCompatibleDc(0)) };
			}
			case 'CreateCompatibleBitmap':
			case 'CreateDiscardableBitmap': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const w = this.pI16(ss, argBase, 6, 2);
				const h = this.pI16(ss, argBase, 6, 4);
				return { argBytes: 6, retVal: this.toGdi16(this.gdi.createCompatibleBitmap(hdc32, w, h)) };
			}
			case 'CreateBitmap': {
				const w = this.pI16(ss, argBase, 12, 0);
				const h = this.pI16(ss, argBase, 12, 2);
				const planes = this.pU16(ss, argBase, 12, 4);
				const bpp = this.pU16(ss, argBase, 12, 6);
				const lpBits = this.pPtr(ss, argBase, 12, 8);
				const stride = Math.ceil((Math.max(1, w) * Math.max(1, bpp)) / 16) * 2;
				const bits = lpBits.selector ? this.mem.readBytes(lpBits.selector, lpBits.offset, stride * Math.max(1, h)) : undefined;
				return { argBytes: 12, retVal: this.toGdi16(this.gdi.createBitmap(w, h, planes, bpp, bits)) };
			}
			case 'CreatePen': {
				const style = this.pI16(ss, argBase, 8, 0);
				const width = this.pI16(ss, argBase, 8, 2);
				const color = this.pU32(ss, argBase, 8, 4);
				return { argBytes: 8, retVal: this.toGdi16(this.gdi.createPen(style, width, color)) };
			}
			case 'CreatePenIndirect': {
				const lpPen = this.pPtr(ss, argBase, 4, 0);
				const style = this.mem.readU16(lpPen.selector, lpPen.offset);
				const width = this.mem.readI16(lpPen.selector, lpPen.offset + 2);
				const color = this.mem.readU32(lpPen.selector, lpPen.offset + 6);
				return { argBytes: 4, retVal: this.toGdi16(this.gdi.createPen(style, width, color)) };
			}
			case 'CreateSolidBrush': {
				const color = this.pU32(ss, argBase, 4, 0);
				return { argBytes: 4, retVal: this.toGdi16(this.gdi.createSolidBrush(color)) };
			}
			case 'CreateBrushIndirect': {
				const lpLb = this.pPtr(ss, argBase, 4, 0);
				const style = this.mem.readU16(lpLb.selector, lpLb.offset + 0);
				const color = this.mem.readU32(lpLb.selector, lpLb.offset + 2);
				const hatch = this.mem.readU16(lpLb.selector, lpLb.offset + 6);
				const h32 =
					style === 1
						? this.gdi.getStockObject(5)
						: style === 2
							? this.gdi.createHatchBrush(hatch, color)
							: this.gdi.createSolidBrush(color);
				return { argBytes: 4, retVal: this.toGdi16(h32) };
			}
			case 'CreatePatternBrush': {
				const hBmp32 = this.toGdi32(this.pU16(ss, argBase, 2, 0));
				return { argBytes: 2, retVal: this.toGdi16(this.gdi.createPatternBrush(hBmp32)) };
			}
			case 'CreateFont': {
				// five ints, eight BYTE arguments pushed as words, then lpszFace: 30 bytes
				const height = this.pI16(ss, argBase, 30, 0);
				const width = this.pI16(ss, argBase, 30, 2);
				const weight = this.pI16(ss, argBase, 30, 8);
				const italic = (this.pU16(ss, argBase, 30, 10) & 0xff) !== 0;
				const underline = (this.pU16(ss, argBase, 30, 12) & 0xff) !== 0;
				const lpFace = this.pPtr(ss, argBase, 30, 26);
				const face = lpFace.selector ? this.mem.readCString(lpFace.selector, lpFace.offset) : 'MS Sans Serif';
				return { argBytes: 30, retVal: this.toGdi16(this.gdi.createFont(height, width, weight, italic, underline, face)) };
			}
			case 'CreateFontIndirect': {
				const lpLf = this.pPtr(ss, argBase, 4, 0);
				const height = this.mem.readI16(lpLf.selector, lpLf.offset + 0);
				const width = this.mem.readI16(lpLf.selector, lpLf.offset + 2);
				const weight = this.mem.readI16(lpLf.selector, lpLf.offset + 8);
				const italic = this.mem.readU8(lpLf.selector, lpLf.offset + 10) !== 0;
				const underline = this.mem.readU8(lpLf.selector, lpLf.offset + 11) !== 0;
				const face = this.mem.readCString(lpLf.selector, lpLf.offset + 18, 32) || 'MS Sans Serif';
				return { argBytes: 4, retVal: this.toGdi16(this.gdi.createFont(height, width, weight, italic, underline, face)) };
			}
			case 'GetObject': {
				const hObj32 = this.toGdi32(this.pU16(ss, argBase, 8, 0));
				const cbBuf = this.pI16(ss, argBase, 8, 2);
				const lpBuf = this.pPtr(ss, argBase, 8, 4);
				const obj = this.gdi.getObject(hObj32);
				if (!obj) return { argBytes: 8, retVal: 0 };
				if (obj.kind === 'bitmap' && lpBuf.selector && cbBuf >= 14) {
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 0, 0);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 2, obj.surface.width & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 4, obj.surface.height & 0xffff);
					this.mem.writeU16(lpBuf.selector, lpBuf.offset + 6, ((obj.surface.width * 3 + 1) & ~1) & 0xffff);
					this.mem.writeU8(lpBuf.selector, lpBuf.offset + 8, 1);
					this.mem.writeU8(lpBuf.selector, lpBuf.offset + 9, 24);
					return { argBytes: 8, retVal: 14 };
				}
				return { argBytes: 8, retVal: Math.min(cbBuf, 16) };
			}
			case 'GetDeviceCaps': {
				const idx = this.pI16(ss, argBase, 4, 2);
				const caps: Record<number, number> = {
					2: 1, // TECHNOLOGY = DT_RASDISPLAY
					4: 240, // HORZSIZE (mm)
					6: 180, // VERTSIZE (mm)
					8: 640, // HORZRES
					10: 480, // VERTRES
					12: 24, // BITSPIXEL
					14: 1, // PLANES
					24: 16, // NUMCOLORS
					40: 36, // ASPECTX
					42: 36, // ASPECTY
					44: 51, // ASPECTXY
					88: 96, // LOGPIXELSX
					90: 96, // LOGPIXELSY
				};
				return { argBytes: 4, retVal: (caps[idx] ?? 0) & 0xffff };
			}
			case 'GetDCOrg':
				return { argBytes: 2, retVal: 0, is32: true };
			case 'DPtoLP':
			case 'LPtoDP': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 8, 0));
				const lpPts = this.pPtr(ss, argBase, 8, 2);
				const count = Math.max(0, this.pI16(ss, argBase, 8, 6));
				const pts: Array<{ x: number; y: number }> = [];
				for (let i = 0; i < count; i++) {
					pts.push({
						x: this.mem.readI16(lpPts.selector, lpPts.offset + i * 4),
						y: this.mem.readI16(lpPts.selector, lpPts.offset + i * 4 + 2),
					});
				}
				if (name === 'DPtoLP') this.gdi.dpToLp(hdc32, pts);
				else this.gdi.lpToDp(hdc32, pts);
				for (let i = 0; i < count; i++) {
					this.mem.writeU16(lpPts.selector, lpPts.offset + i * 4, pts[i].x & 0xffff);
					this.mem.writeU16(lpPts.selector, lpPts.offset + i * 4 + 2, pts[i].y & 0xffff);
				}
				return { argBytes: 8, retVal: 1 };
			}
			case 'MulDiv': {
				const a = this.pI16(ss, argBase, 6, 0);
				const b = this.pI16(ss, argBase, 6, 2);
				const c = this.pI16(ss, argBase, 6, 4);
				if (c === 0) return { argBytes: 6, retVal: 0x8000 };
				return { argBytes: 6, retVal: Math.round((a * b) / c) & 0xffff };
			}
			case 'SetBrushOrg':
				return { argBytes: 6, retVal: 0, is32: true };
			case 'UnrealizeObject':
				return { argBytes: 2, retVal: 1 };
			case 'GetNearestColor': {
				const color = this.pU32(ss, argBase, 6, 2);
				return { argBytes: 6, retVal: color & 0x00ff_ffff, is32: true };
			}
			case 'Escape':
				return { argBytes: 14, retVal: 0 };
			case 'SetPolyFillMode':
				return { argBytes: 4, retVal: 1 };
			case 'SetStretchBltMode': {
				const prev = this.stretchBltMode;
				this.stretchBltMode = this.pU16(ss, argBase, 4, 2);
				return { argBytes: 4, retVal: prev };
			}
			case 'GetStretchBltMode':
				return { argBytes: 2, retVal: this.stretchBltMode };
			case 'SetTextCharacterExtra':
				return { argBytes: 4, retVal: 0 };
			case 'ExcludeClipRect':
			case 'IntersectClipRect':
				return { argBytes: 10, retVal: 2 }; // SIMPLEREGION
			case 'SelectClipRgn':
				return { argBytes: 4, retVal: 2 };
			case 'CombineRgn':
				return { argBytes: 8, retVal: 2 };
			case 'CreateHatchBrush': {
				const color = this.pU32(ss, argBase, 6, 2);
				const h32 = this.gdi.createSolidBrush(color);
				return { argBytes: 6, retVal: this.toGdi16(h32) };
			}
			case 'CreateRectRgn':
				return { argBytes: 8, retVal: (this.nextDummyRgn++) & 0xffff };
			case 'CreateRectRgnIndirect':
				return { argBytes: 4, retVal: (this.nextDummyRgn++) & 0xffff };
			case 'GetBkColor': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 2, 0));
				const dc = this.gdi.getDc(hdc32);
				return { argBytes: 2, retVal: (dc?.bkColor ?? 0x00ff_ffff) & 0x00ff_ffff, is32: true };
			}
			case 'GetBkMode': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 2, 0));
				const dc = this.gdi.getDc(hdc32);
				return { argBytes: 2, retVal: dc?.bkMode ?? 2 };
			}
			case 'GetTextColor': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 2, 0));
				const dc = this.gdi.getDc(hdc32);
				return { argBytes: 2, retVal: (dc?.textColor ?? 0) & 0x00ff_ffff, is32: true };
			}
			case 'GetClipBox': {
				const hdc32 = this.toGdi32(this.pU16(ss, argBase, 6, 0));
				const lpRect = this.pPtr(ss, argBase, 6, 2);
				const dc = this.gdi.getDc(hdc32);
				const win = dc ? this.windows.get(dc.hwnd) : undefined;
				const w = win?.clientWidth ?? 640;
				const h = win?.clientHeight ?? 480;
				this.mem.writeU16(lpRect.selector, lpRect.offset, 0);
				this.mem.writeU16(lpRect.selector, lpRect.offset + 2, 0);
				this.mem.writeU16(lpRect.selector, lpRect.offset + 4, w & 0xffff);
				this.mem.writeU16(lpRect.selector, lpRect.offset + 6, h & 0xffff);
				return { argBytes: 6, retVal: 2 };
			}
			case 'GetMapMode':
				return { argBytes: 2, retVal: 1 }; // MM_TEXT
			case 'GetROP2':
				return { argBytes: 2, retVal: 13 }; // R2_COPYPEN
			case 'GetTextAlign':
				return { argBytes: 2, retVal: 0 };
			case 'CreatePalette':
				return { argBytes: 4, retVal: (this.nextDummyRgn++) & 0xffff };
			case 'SelectPalette':
			case 'GDISelectPalette':
				return { argBytes: 6, retVal: 0 };
			case 'RealizePalette':
			case 'GDIRealizePalette':
				return { argBytes: 2, retVal: 0 };
			case 'StretchDIBits': {
				// hdc, xDest, yDest, wDest, hDest, xSrc, ySrc, wSrc, hSrc, lpBits, lpbmi, iUsage, dwRop: 32 bytes
				const hdc = this.toGdi32(this.pU16(ss, argBase, 32, 0));
				const bits = this.pPtr(ss, argBase, 32, 18);
				const bmi = this.pPtr(ss, argBase, 32, 22);
				if (!hdc || !bmi.selector) return { argBytes: 32, retVal: 0 };
				const lines = this.gdi.stretchDiBits(
					hdc,
					this.pI16(ss, argBase, 32, 2),
					this.pI16(ss, argBase, 32, 4),
					this.pI16(ss, argBase, 32, 6),
					this.pI16(ss, argBase, 32, 8),
					this.pI16(ss, argBase, 32, 10),
					this.pI16(ss, argBase, 32, 12),
					this.pI16(ss, argBase, 32, 14),
					this.pI16(ss, argBase, 32, 16),
					this.linearMemory(),
					this.mem.resolveFarPtr(bits.selector, bits.offset),
					this.mem.resolveFarPtr(bmi.selector, bmi.offset),
					this.pU32(ss, argBase, 32, 28) || SRCCOPY,
					this.pU16(ss, argBase, 32, 26),
				);
				return { argBytes: 32, retVal: lines & 0xffff };
			}
			case 'SetDIBitsToDevice': {
				// hdc, xDest, yDest, cx, cy, xSrc, ySrc, uStartScan, cScanLines, lpBits, lpbmi, fuColorUse: 28 bytes
				const hdc = this.toGdi32(this.pU16(ss, argBase, 28, 0));
				const bits = this.pPtr(ss, argBase, 28, 18);
				const bmi = this.pPtr(ss, argBase, 28, 22);
				if (!hdc || !bmi.selector) return { argBytes: 28, retVal: 0 };
				const lines = this.gdi.setDiBitsToDevice(
					hdc,
					this.pI16(ss, argBase, 28, 2),
					this.pI16(ss, argBase, 28, 4),
					this.pI16(ss, argBase, 28, 6),
					this.pI16(ss, argBase, 28, 8),
					this.pI16(ss, argBase, 28, 10),
					this.pI16(ss, argBase, 28, 12),
					this.linearMemory(),
					this.mem.resolveFarPtr(bits.selector, bits.offset),
					this.mem.resolveFarPtr(bmi.selector, bmi.offset),
					this.pU16(ss, argBase, 28, 14),
					this.pU16(ss, argBase, 28, 16),
					this.pU16(ss, argBase, 28, 26),
				);
				return { argBytes: 28, retVal: lines & 0xffff };
			}
			case 'GetDIBits':
				return { argBytes: 18, retVal: 0 };
			case 'CreateDIBitmap': {
				// PASCAL: HDC(2), LPBITMAPINFOHEADER(4), DWORD(4), LPCVOID(4), LPBITMAPINFO(4), UINT(2) = 20 bytes
				const lpHdr = this.pPtr(ss, argBase, 20, 2);
				let w = 16;
				let h = 16;
				if (lpHdr.selector) {
					const biSize = this.mem.readU32(lpHdr.selector, lpHdr.offset);
					if (biSize >= 40) {
						w = Math.max(1, Math.min(2048, this.mem.readU32(lpHdr.selector, lpHdr.offset + 4) | 0));
						h = Math.max(1, Math.min(2048, Math.abs(this.mem.readU32(lpHdr.selector, lpHdr.offset + 8) | 0)));
					} else {
						w = Math.max(1, this.mem.readU16(lpHdr.selector, lpHdr.offset + 4));
						h = Math.max(1, this.mem.readU16(lpHdr.selector, lpHdr.offset + 6));
					}
				}
				const h32 = this.gdi.createBitmap(w, h, 1, 24);
				return { argBytes: 20, retVal: this.toGdi16(h32) };
			}
			case 'SetDIBits': {
				// hdc, hbmp, uStartScan, cScanLines, lpBits, lpbmi, fuColorUse: 18 bytes
				const hdc = this.toGdi32(this.pU16(ss, argBase, 18, 0));
				const hbm = this.toGdi32(this.pU16(ss, argBase, 18, 2));
				const start = this.pU16(ss, argBase, 18, 4);
				const count = this.pU16(ss, argBase, 18, 6);
				const bits = this.pPtr(ss, argBase, 18, 8);
				const bmi = this.pPtr(ss, argBase, 18, 12);
				if (!hbm || !bmi.selector || !count) return { argBytes: 18, retVal: 0 };
				const bmiLin = this.mem.resolveFarPtr(bmi.selector, bmi.offset);
				const mem = this.linearMemory();
				const biSize = mem.readU32(bmiLin);
				const width = biSize === 12 ? mem.readU16(bmiLin + 4) : mem.readI32(bmiLin + 4);
				const rawH = biSize === 12 ? mem.readU16(bmiLin + 6) : mem.readI32(bmiLin + 8);
				const height = Math.abs(rawH);
				// bottom-up scan lines start at the bottom edge of the bitmap
				const destY = rawH < 0 ? start : height - start - count;
				const tmpDc = this.gdi.createCompatibleDc(hdc);
				const prev = this.gdi.selectObject(tmpDc, hbm);
				const lines = this.gdi.setDiBitsToDevice(
					tmpDc,
					0,
					destY,
					width,
					count,
					0,
					0,
					mem,
					this.mem.resolveFarPtr(bits.selector, bits.offset),
					bmiLin,
					start,
					count,
					this.pU16(ss, argBase, 18, 16),
				);
				if (prev) this.gdi.selectObject(tmpDc, prev);
				this.gdi.deleteDc(tmpDc);
				return { argBytes: 18, retVal: lines & 0xffff };
			}
			case 'SetTextJustification':
				return { argBytes: 6, retVal: 1 };
			case 'FloodFill':
				return { argBytes: 10, retVal: 1 };
			case 'ScanLR':
				return { argBytes: 12, retVal: 0 };
			case 'PlayMetaFile':
				return { argBytes: 4, retVal: 1 };
			case 'GetDCOrg':
				return { argBytes: 2, retVal: 0, is32: true };
			case 'SetBitmapDimension':
				return { argBytes: 6, retVal: 0, is32: true };
			case 'GetBitmapDimension':
				return { argBytes: 2, retVal: 0, is32: true };
			case 'GetBitmapBits':
				return { argBytes: 10, retVal: 0, is32: true };
			case 'SetBitmapBits': {
				const cb = this.pU32(ss, argBase, 10, 2);
				return { argBytes: 10, retVal: cb >>> 0, is32: true };
			}
			case 'CreateBitmapIndirect': {
				const lpBm = this.pPtr(ss, argBase, 4, 0);
				if (!lpBm.selector) return { argBytes: 4, retVal: 0 };
				const w = Math.max(1, this.mem.readI16(lpBm.selector, lpBm.offset + 2));
				const h = Math.max(1, this.mem.readI16(lpBm.selector, lpBm.offset + 4));
				const planes = this.mem.readU8(lpBm.selector, lpBm.offset + 8) || 1;
				const bpp = this.mem.readU8(lpBm.selector, lpBm.offset + 9) || 1;
				const h32 = this.gdi.createBitmap(w, h, planes, bpp);
				return { argBytes: 4, retVal: this.toGdi16(h32) };
			}
			case 'GetTextFace': {
				const nCount = this.pI16(ss, argBase, 8, 2);
				const lpFace = this.pPtr(ss, argBase, 8, 4);
				const face = 'System';
				if (lpFace.selector && nCount > 0) {
					this.mem.writeCString(lpFace.selector, lpFace.offset, face, nCount);
					return { argBytes: 8, retVal: Math.min(face.length, nCount - 1) };
				}
				return { argBytes: 8, retVal: face.length };
			}
			case 'GetCharWidth': {
				const first = this.pU16(ss, argBase, 10, 2);
				const last = this.pU16(ss, argBase, 10, 4);
				const lpBuf = this.pPtr(ss, argBase, 10, 6);
				if (lpBuf.selector && last >= first) {
					for (let ch = first, i = 0; ch <= last; ch++, i++) {
						this.mem.writeU16(lpBuf.selector, (lpBuf.offset + i * 2) & 0xffff, 8);
					}
				}
				return { argBytes: 10, retVal: 1 };
			}
			case 'EnumFonts': {
				const lpFaceName = this.pPtr(ss, argBase, 14, 2);
				const lpFontFunc = this.pPtr(ss, argBase, 14, 6);
				const lParam = this.pU32(ss, argBase, 14, 10);
				if (!lpFontFunc.selector) return { argBytes: 14, retVal: 0 };
				const filterFace = lpFaceName.selector
					? this.mem.readCString(lpFaceName.selector, lpFaceName.offset).toLowerCase()
					: '';
				const fonts = [
					{ face: 'System', height: 16, width: 8, pitch: 0x22, type: 1 },
					{ face: 'Helv', height: 14, width: 7, pitch: 0x22, type: 1 },
					{ face: 'Tms Rmn', height: 14, width: 7, pitch: 0x12, type: 1 },
					{ face: 'Courier', height: 14, width: 8, pitch: 0x31, type: 1 },
					{ face: 'Modern', height: 16, width: 8, pitch: 0x32, type: 0 },
					{ face: 'Roman', height: 16, width: 8, pitch: 0x12, type: 0 },
					{ face: 'Script', height: 16, width: 8, pitch: 0x42, type: 0 },
				];
				const scratchBlk = this.mem.allocBlock(128, false);
				const scratchSel = scratchBlk.selector;
				if (!scratchSel) return { argBytes: 14, retVal: 0 };
				const lfOff = 0;
				const tmOff = 64;
				let lastRet = 1;
				for (const f of fonts) {
					if (filterFace && f.face.toLowerCase() !== filterFace) continue;
					// Write 16-bit LOGFONT (50 bytes)
					for (let i = 0; i < 50; i++) this.mem.writeU8(scratchSel, lfOff + i, 0);
					this.mem.writeU16(scratchSel, lfOff + 0, f.height & 0xffff);
					this.mem.writeU16(scratchSel, lfOff + 2, f.width & 0xffff);
					this.mem.writeU16(scratchSel, lfOff + 8, 400); // FW_NORMAL
					this.mem.writeU8(scratchSel, lfOff + 17, f.pitch);
					this.mem.writeCString(scratchSel, lfOff + 18, f.face, 32);

					// Write 16-bit TEXTMETRIC (31 bytes)
					this.mem.writeU16(scratchSel, tmOff + 0, f.height);
					this.mem.writeU16(scratchSel, tmOff + 2, f.height - 3);
					this.mem.writeU16(scratchSel, tmOff + 4, 3);
					this.mem.writeU16(scratchSel, tmOff + 6, 2);
					this.mem.writeU16(scratchSel, tmOff + 8, 0);
					this.mem.writeU16(scratchSel, tmOff + 10, f.width);
					this.mem.writeU16(scratchSel, tmOff + 12, f.width + 4);
					this.mem.writeU16(scratchSel, tmOff + 14, 400);
					this.mem.writeU8(scratchSel, tmOff + 16, 0);
					this.mem.writeU8(scratchSel, tmOff + 17, 0);
					this.mem.writeU8(scratchSel, tmOff + 18, 0);
					this.mem.writeU8(scratchSel, tmOff + 19, 32);
					this.mem.writeU8(scratchSel, tmOff + 20, 255);
					this.mem.writeU8(scratchSel, tmOff + 21, 32);
					this.mem.writeU8(scratchSel, tmOff + 22, 32);
					this.mem.writeU8(scratchSel, tmOff + 23, f.pitch);
					this.mem.writeU8(scratchSel, tmOff + 24, 0);
					this.mem.writeU16(scratchSel, tmOff + 25, 0);
					this.mem.writeU16(scratchSel, tmOff + 27, 96);
					this.mem.writeU16(scratchSel, tmOff + 29, 96);

					// Pascal callback: EnumFontsProc(LPLOGFONT, LPTEXTMETRIC, short nFontType, LPARAM lParam)
					lastRet = this.callPascalCallback16(lpFontFunc, [
						scratchSel,
						lfOff,
						scratchSel,
						tmOff,
						f.type,
						(lParam >>> 16) & 0xffff,
						lParam & 0xffff,
					]);
					if (lastRet === 0) break;
				}
				return { argBytes: 14, retVal: lastRet & 0xffff };
			}
			default:
				return this.unresolvedApi('GDI', name);
		}
	}

	private dispatchKeyboard(name: string, ss: number, argBase: number): { argBytes: number; retVal: number; is32?: boolean } {
		if (name === 'AnsiToOem' || name === 'OemToAnsi') {
			const src = this.pPtr(ss, argBase, 8, 0);
			const dst = this.pPtr(ss, argBase, 8, 4);
			const s = this.mem.readCString(src.selector, src.offset);
			this.mem.writeCString(dst.selector, dst.offset, s, 65535);
			return { argBytes: 8, retVal: 1 };
		}
		if (name === 'GetKeyboardType') {
			const nType = this.pU16(ss, argBase, 2, 0);
			if (nType === 0) return { argBytes: 2, retVal: 4 }; // Enhanced 101/102-key
			if (nType === 2) return { argBytes: 2, retVal: 12 }; // 12 function keys
			return { argBytes: 2, retVal: 0 };
		}
		if (name === 'MapVirtualKey') {
			const code = this.pU16(ss, argBase, 4, 0);
			return { argBytes: 4, retVal: code };
		}
		return this.unresolvedApi('KEYBOARD', name);
	}

	private dispatchShell(name: string, ss: number, argBase: number): { argBytes: number; retVal: number; is32?: boolean } {
		switch (name) {
			case 'DragAcceptFiles':
				return { argBytes: 4, retVal: 0 };
			case 'DragQueryFile':
				return { argBytes: 10, retVal: 0 };
			case 'DragFinish':
				return { argBytes: 2, retVal: 0 };
			case 'ShellAbout': {
				const hwnd = this.pU16(ss, argBase, 12, 0);
				const lpApp = this.pPtr(ss, argBase, 12, 2);
				const lpOther = this.pPtr(ss, argBase, 12, 6);
				const caption = lpApp.selector ? this.mem.readCString(lpApp.selector, lpApp.offset) : 'About';
				const text = lpOther.selector ? this.mem.readCString(lpOther.selector, lpOther.offset) : caption;
				this.callbacks.onMessageBox?.({ hwnd, caption: `About ${caption}`, text, type: 0 });
				return { argBytes: 12, retVal: 1 };
			}
			default:
				return this.unresolvedApi('SHELL', name);
		}
	}

	private dispatchCommDlg(name: string, _ss: number, _argBase: number): { argBytes: number; retVal: number; is32?: boolean } {
		switch (name) {
			case 'GetOpenFileName':
			case 'GetSaveFileName':
			case 'FindText':
			case 'ChooseFont':
			case 'PrintDlg':
				return { argBytes: 4, retVal: 0 };
			case 'CommDlgExtendedError':
				return { argBytes: 0, retVal: 0, is32: true };
			default:
				return this.unresolvedApi('COMMDLG', name);
		}
	}

	// -----------------------------------------------------------------------
	// Window Creation, Dialogs, Menus, Painting, and Messaging
	// -----------------------------------------------------------------------

	private resolveBrush32(hbr16: number): number {
		if (hbr16 > 0 && hbr16 <= 25) {
			// In Win16, hbrBackground = COLOR_* + 1 (1..21)
			return this.gdi.getSysColorBrush(hbr16 - 1);
		}
		return this.toGdi32(hbr16) || this.gdi.getStockObject(WHITE_BRUSH);
	}

	private createWindowInternal(opts: {
		className: string;
		title: string;
		style: number;
		exStyle: number;
		x: number;
		y: number;
		width: number;
		height: number;
		parentHwnd: number;
		hMenu: number;
		hInstance: number;
		lpParam: NeFarAddress;
		dlgProc?: NeFarAddress | null;
	}): number {
		const lower = opts.className.toLowerCase();
		const cls = this.classes.get(lower);
		const isStd = STANDARD_CONTROL_CLASSES.has(lower);
		const hwnd = this.nextHwnd;
		this.nextHwnd += 4;

		const isChild = (opts.style & WS_CHILD) !== 0;
		const hasCaption = (opts.style & WS_CAPTION) === WS_CAPTION;
		const frameX = isChild ? 0 : (opts.style & WS_THICKFRAME) ? 8 : (opts.style & WS_BORDER) ? 2 : 0;
		const frameY = isChild ? 0 : (hasCaption ? 22 : 0) + ((opts.style & WS_THICKFRAME) ? 8 : (opts.style & WS_BORDER) ? 2 : 0);

		let hMenu = isChild ? 0 : opts.hMenu;
		if (!isChild && hMenu === 0 && cls && cls.menuName !== '' && cls.menuName !== 0) {
			hMenu = this.loadMenuResource(cls.menuName);
		}
		const menuH = !isChild && hMenu !== 0 ? 19 : 0;
		const clientWidth = Math.max(1, opts.width - frameX);
		const clientHeight = Math.max(1, opts.height - frameY - menuH);

		// Allocate a local edit buffer in DGROUP if this is an EDIT control.
		let editHandle = 0;
		if (lower === 'edit') {
			const off = this.localHeapTop;
			if (off + 256 < this.localHeapLimit) {
				this.localHeapTop += 256;
				this.localBlocks.set(off, { offset: off, size: 256, flags: 0, lockCount: 0 });
				this.mem.writeCString(this.dgroupSelector, off, opts.title, 256);
				editHandle = off;
			}
		}

		const win: Win16Window = {
			hwnd,
			parentHwnd: opts.parentHwnd,
			ownerHwnd: isChild ? 0 : opts.parentHwnd,
			className: cls?.name ?? opts.className,
			isStandardControl: isStd,
			text: opts.title,
			style: opts.style >>> 0,
			exStyle: opts.exStyle >>> 0,
			x: opts.x,
			y: opts.y,
			width: opts.width,
			height: opts.height,
			clientWidth,
			clientHeight,
			controlId: isChild ? opts.hMenu : 0,
			hInstance: opts.hInstance,
			hMenu,
			wndProc: cls?.wndProc ?? { selector: 0, offset: 0 },
			dlgProc: opts.dlgProc ?? null,
			visible: (opts.style & WS_VISIBLE) !== 0,
			enabled: (opts.style & WS_DISABLED) === 0,
			minimized: false,
			maximized: false,
			needsPaint: true,
			surface: createSurface(clientWidth, clientHeight, 0x00ff_ffff),
			extraBytes: new Uint8Array(Math.max(16, cls?.wndExtra ?? 0)),
			checked: 0,
			listItems: [],
			selectedIndex: -1,
			editHandle,
			editModified: false,
			editSelStart: 0,
			editSelEnd: 0,
			scrollPosH: 0,
			scrollMinH: 0,
			scrollMaxH: 100,
			scrollPosV: 0,
			scrollMinV: 0,
			scrollMaxV: 100,
			hFont: 0,
			children: [],
			destroyed: false,
		};

		this.windows.set(hwnd, win);
		if (opts.parentHwnd) {
			const parent = this.windows.get(opts.parentHwnd);
			if (parent) parent.children.push(hwnd);
		}
		if (!isChild && win.visible) {
			this.activeHwnd = hwnd;
			this.focusHwnd = hwnd;
		}
		this.treeDirty = true;

		// Dispatch WM_NCCREATE and WM_CREATE synchronously (if custom WndProc).
		if (win.wndProc.selector !== 0) {
			// Allocate a 16-bit CREATESTRUCT in global memory (28 bytes).
			const csBlk = this.mem.allocBlock(64, false);
			this.mem.writeU16(csBlk.selector, 0, opts.lpParam.offset);
			this.mem.writeU16(csBlk.selector, 2, opts.lpParam.selector);
			this.mem.writeU16(csBlk.selector, 4, win.hInstance);
			this.mem.writeU16(csBlk.selector, 6, opts.hMenu);
			this.mem.writeU16(csBlk.selector, 8, opts.parentHwnd);
			this.mem.writeU16(csBlk.selector, 10, win.height & 0xffff);
			this.mem.writeU16(csBlk.selector, 12, win.width & 0xffff);
			this.mem.writeU16(csBlk.selector, 14, win.y & 0xffff);
			this.mem.writeU16(csBlk.selector, 16, win.x & 0xffff);
			this.mem.writeU32(csBlk.selector, 18, win.style >>> 0);
			const lpCs = (csBlk.selector << 16) >>> 0;

			this.callWndProc16(win.wndProc, hwnd, WM16_NCCREATE, 0, lpCs);
			const createRes = this.callWndProc16(win.wndProc, hwnd, WM16_CREATE, 0, lpCs);
			if (createRes === -1) {
				this.windows.delete(hwnd);
				return 0;
			}
			this.callWndProc16(
				win.wndProc,
				hwnd,
				WM16_SIZE,
				0,
				((win.clientHeight & 0xffff) << 16) | (win.clientWidth & 0xffff),
			);
		}

		return hwnd;
	}

	private createDialogFromResource(
		hInstance: number,
		resId: number | string,
		parentHwnd: number,
		dlgProc: NeFarAddress,
	): number {
		const entry = findNeResource(this.image, NeResourceTypeId.RT_DIALOG, resId);
		if (!entry) return 0;
		const tpl: NeDialogTemplate | null = parseNeDialogResource(entry.data);
		if (!tpl) return 0;

		// Convert Win16 dialog units (baseX=8, baseY=16 -> pxX = x*2, pxY = y*2) to pixels.
		const dx = (u: number): number => Math.round((u * 8) / 4);
		const dy = (u: number): number => Math.round((u * 16) / 8);

		const hMenu = tpl.menuName ? this.loadMenuResource(tpl.menuName) : 0;
		const width = Math.max(120, dx(tpl.cx) + 12);
		const height = Math.max(80, dy(tpl.cy) + 28 + (hMenu ? 19 : 0));

		const hwnd = this.createWindowInternal({
			className: tpl.className || '#32770',
			title: tpl.caption,
			style: (tpl.style | WS_CAPTION | WS_SYSMENU) >>> 0,
			exStyle: 0,
			x: Math.max(20, dx(tpl.x)),
			y: Math.max(20, dy(tpl.y)),
			width,
			height,
			parentHwnd,
			hMenu,
			hInstance,
			lpParam: { selector: 0, offset: 0 },
			dlgProc: dlgProc.selector ? dlgProc : null,
		});

		const dlg = this.windows.get(hwnd);
		if (!dlg) return 0;

		for (const item of tpl.items) {
			this.createWindowInternal({
				className: item.className,
				title: item.text,
				style: (item.style | WS_CHILD | WS_VISIBLE) >>> 0,
				exStyle: 0,
				x: dx(item.x),
				y: dy(item.y),
				width: Math.max(12, dx(item.cx)),
				height: Math.max(12, dy(item.cy)),
				parentHwnd: hwnd,
				hMenu: item.id,
				hInstance,
				lpParam: { selector: 0, offset: 0 },
			});
		}

		if (dlg.dlgProc) {
			const firstChild = dlg.children[0] ?? 0;
			this.callWndProc16(dlg.dlgProc, hwnd, WM16_INITDIALOG, firstChild, 0);
		}
		if (dlg.visible) {
			this.paintWindow(dlg);
		}
		this.treeDirty = true;
		return hwnd;
	}

	private loadMenuResource(resId: number | string): number {
		const entry = findNeResource(this.image, NeResourceTypeId.RT_MENU, resId);
		if (!entry) return 0;
		const parsed = parseNeMenuResource(entry.data);
		const buildMenu = (items: NeMenuItemTemplate[]): number => {
			const hmenu = this.nextMenuHandle++;
			const menuItems: Win16MenuItem[] = items.map((it) => {
				if (it.children) {
					const sub = buildMenu(it.children);
					return { id: sub, text: it.text, flags: it.flags | 0x0010, subMenu: sub };
				}
				return { id: it.id, text: it.text, flags: it.flags };
			});
			this.menus.set(hmenu, { hmenu, items: menuItems });
			return hmenu;
		};
		return buildMenu(parsed);
	}

	private findMenuItem(hmenu: number, idOrPos: number): Win16MenuItem | null {
		const menu = this.menus.get(hmenu);
		if (!menu) return null;
		for (const item of menu.items) {
			if (item.id === idOrPos) return item;
			if (item.subMenu) {
				const found = this.findMenuItem(item.subMenu, idOrPos);
				if (found) return found;
			}
		}
		return null;
	}

	private findDlgItem(hDlg: number, id: number): Win16Window | null {
		const dlg = this.windows.get(hDlg);
		if (!dlg) return null;
		for (const cid of dlg.children) {
			const c = this.windows.get(cid);
			if (c && c.controlId === id) return c;
		}
		return null;
	}

	private resizeWindowInternal(win: Win16Window, x: number, y: number, w: number, h: number): void {
		win.x = x;
		win.y = y;
		win.width = Math.max(1, w);
		win.height = Math.max(1, h);
		const isChild = (win.style & WS_CHILD) !== 0;
		const hasCaption = (win.style & WS_CAPTION) === WS_CAPTION;
		const frameX = isChild ? 0 : (win.style & WS_THICKFRAME) ? 8 : (win.style & WS_BORDER) ? 2 : 0;
		const frameY = isChild ? 0 : (hasCaption ? 22 : 0) + ((win.style & WS_THICKFRAME) ? 8 : (win.style & WS_BORDER) ? 2 : 0);
		const menuH = !isChild && win.hMenu !== 0 ? 19 : 0;
		const cw = Math.max(1, win.width - frameX);
		const ch = Math.max(1, win.height - frameY - menuH);
		if (cw !== win.clientWidth || ch !== win.clientHeight) {
			win.clientWidth = cw;
			win.clientHeight = ch;
			win.surface = createSurface(cw, ch, 0x00ff_ffff);
			this.gdi.rebindWindowSurface(win.hwnd, win.surface);
			win.needsPaint = true;
			this.sendMessageInternal(win.hwnd, WM16_SIZE, 0, ((ch & 0xffff) << 16) | (cw & 0xffff));
		}
	}

	paintWindow(win: Win16Window): void {
		if (!win.visible || win.destroyed) return;
		win.needsPaint = false;
		if (win.wndProc.selector !== 0 || win.dlgProc) {
			this.sendMessageInternal(win.hwnd, WM16_PAINT, 0, 0);
		}
		this.dirtyFramebuffers.add(win.hwnd);
	}

	sendMessageInternal(hwnd: number, msg: number, wParam: number, lParam: number): number {
		const win = this.windows.get(hwnd);
		if (!win) return 0;

		// Handle standard control messages directly.
		if (win.isStandardControl) {
			const stdRes = this.handleStandardControlMessage(win, msg, wParam, lParam);
			if (stdRes !== null) return stdRes;
		}

		// If dialog has a dlgProc, invoke it first.
		if (win.dlgProc && win.dlgProc.selector !== 0) {
			const handled = this.callWndProc16(win.dlgProc, hwnd, msg, wParam, lParam);
			if (handled !== 0) return handled;
		}

		if (win.wndProc.selector !== 0) {
			return this.callWndProc16(win.wndProc, hwnd, msg, wParam, lParam);
		}
		return this.defWindowProc(hwnd, msg, wParam, lParam);
	}

	private handleStandardControlMessage(
		win: Win16Window,
		msg: number,
		wParam: number,
		lParam: number,
	): number | null {
		const cls = win.className.toLowerCase();
		if (msg === WM16_SETTEXT) {
			const seg = (lParam >>> 16) & 0xffff;
			const off = lParam & 0xffff;
			win.text = seg ? this.mem.readCString(seg, off) : '';
			if (cls === 'edit' && win.editHandle) {
				this.mem.writeCString(this.dgroupSelector, win.editHandle, win.text, 256);
			}
			this.treeDirty = true;
			return 1;
		}
		if (msg === WM16_GETTEXT) {
			const seg = (lParam >>> 16) & 0xffff;
			const off = lParam & 0xffff;
			return this.mem.writeCString(seg, off, win.text, wParam);
		}
		if (msg === WM16_GETTEXTLENGTH) {
			return win.text.length;
		}
		if (msg === WM16_SETFONT) {
			win.hFont = wParam;
			return 0;
		}
		if (msg === WM16_GETFONT) {
			return win.hFont;
		}

		if (cls === 'edit') {
			switch (msg) {
				case EM16_GETSEL:
					return ((win.editSelEnd & 0xffff) << 16) | (win.editSelStart & 0xffff);
				case EM16_SETSEL:
					win.editSelStart = lParam & 0xffff;
					win.editSelEnd = (lParam >>> 16) & 0xffff;
					return 0;
				case EM16_GETMODIFY:
					return win.editModified ? 1 : 0;
				case EM16_SETMODIFY:
					win.editModified = wParam !== 0;
					return 0;
				case EM16_GETLINECOUNT:
					return Math.max(1, win.text.split('\n').length);
				case EM16_LINEINDEX:
					return 0;
				case EM16_LINELENGTH:
					return win.text.length;
				case EM16_GETHANDLE:
					return win.editHandle;
				case EM16_SETHANDLE:
					win.editHandle = wParam;
					return 0;
				case EM16_REPLACESEL: {
					const seg = (lParam >>> 16) & 0xffff;
					const off = lParam & 0xffff;
					const ins = seg ? this.mem.readCString(seg, off) : '';
					win.text = ins;
					win.editModified = true;
					this.treeDirty = true;
					return 0;
				}
				case EM16_GETLINE: {
					const seg = (lParam >>> 16) & 0xffff;
					const off = lParam & 0xffff;
					const lines = win.text.split('\n');
					const line = lines[wParam] ?? '';
					const maxLen = seg ? this.mem.readU16(seg, off) : 0;
					return this.mem.writeCString(seg, off, line, maxLen || 256);
				}
				case EM16_LIMITTEXT:
				case EM16_SETTABSTOPS:
				case EM16_LINESCROLL:
				case EM16_SETRECT:
				case EM16_SETRECTNP:
				case EM16_GETRECT:
					return 0;
				case EM16_CANUNDO:
				case EM16_UNDO:
					return 0;
				default:
					return 0;
			}
		}

		if (cls === 'button') {
			switch (msg) {
				case BM16_GETCHECK:
					return win.checked;
				case BM16_SETCHECK:
					win.checked = wParam;
					this.treeDirty = true;
					return 0;
				case BM16_GETSTATE:
					return win.checked;
				case BM16_SETSTATE:
				case BM16_SETSTYLE:
					return 0;
				default:
					return 0;
			}
		}

		if (cls === 'listbox' || cls === 'combobox') {
			switch (msg) {
				case LB16_ADDSTRING: {
					const seg = (lParam >>> 16) & 0xffff;
					const off = lParam & 0xffff;
					const s = seg ? this.mem.readCString(seg, off) : '';
					win.listItems.push(s);
					this.treeDirty = true;
					return win.listItems.length - 1;
				}
				case LB16_INSERTSTRING: {
					const seg = (lParam >>> 16) & 0xffff;
					const off = lParam & 0xffff;
					const s = seg ? this.mem.readCString(seg, off) : '';
					const idx = wParam === 0xffff ? win.listItems.length : Math.min(wParam, win.listItems.length);
					win.listItems.splice(idx, 0, s);
					this.treeDirty = true;
					return idx;
				}
				case LB16_DELETESTRING:
					if (wParam < win.listItems.length) {
						win.listItems.splice(wParam, 1);
						this.treeDirty = true;
					}
					return win.listItems.length;
				case LB16_RESETCONTENT:
					win.listItems = [];
					win.selectedIndex = -1;
					this.treeDirty = true;
					return 0;
				case LB16_SETCURSEL:
				case LB16_SETSEL:
					win.selectedIndex = wParam === 0xffff ? -1 : wParam;
					this.treeDirty = true;
					return win.selectedIndex;
				case LB16_GETCURSEL:
				case LB16_GETSEL:
					return win.selectedIndex;
				case LB16_GETCOUNT:
					return win.listItems.length;
				case LB16_GETTEXT: {
					const seg = (lParam >>> 16) & 0xffff;
					const off = lParam & 0xffff;
					const s = win.listItems[wParam] ?? '';
					return this.mem.writeCString(seg, off, s, 1024);
				}
				case LB16_GETTEXTLEN:
					return (win.listItems[wParam] ?? '').length;
				case LB16_SELECTSTRING:
					return 0;
				default:
					return 0;
			}
		}

		return null;
	}

	defWindowProc(hwnd: number, msg: number, wParam: number, lParam: number): number {
		const win = this.windows.get(hwnd);
		switch (msg) {
			case WM16_NCCREATE:
				return 1;
			case WM16_ERASEBKGND: {
				if (!win) return 1;
				const hdc32 = this.toGdi32(wParam);
				if (hdc32) {
					const cls = this.classes.get(win.className.toLowerCase());
					const hbr32 = cls?.hbrBackground
						? this.resolveBrush32(cls.hbrBackground)
						: this.gdi.getStockObject(WHITE_BRUSH);
					this.gdi.fillRect(hdc32, 0, 0, win.clientWidth, win.clientHeight, hbr32);
				}
				return 1;
			}
			case WM16_PAINT: {
				if (win) win.needsPaint = false;
				return 0;
			}
			case WM16_CLOSE: {
				if (win) {
					this.sendMessageInternal(hwnd, WM16_DESTROY, 0, 0);
					win.destroyed = true;
					win.visible = false;
					this.windows.delete(hwnd);
					this.treeDirty = true;
				}
				return 0;
			}
			case WM16_SETTEXT: {
				if (win) {
					const seg = (lParam >>> 16) & 0xffff;
					const off = lParam & 0xffff;
					win.text = seg ? this.mem.readCString(seg, off) : '';
					this.treeDirty = true;
				}
				return 1;
			}
			case WM16_GETTEXT: {
				if (!win) return 0;
				const seg = (lParam >>> 16) & 0xffff;
				const off = lParam & 0xffff;
				return this.mem.writeCString(seg, off, win.text, wParam);
			}
			case WM16_GETTEXTLENGTH:
				return win?.text.length ?? 0;
			case WM16_QUERYENDSESSION:
				return 1;
			case WM16_SYSCOMMAND:
				if ((wParam & 0xfff0) === 0xf060) {
					this.sendMessageInternal(hwnd, WM16_CLOSE, 0, 0);
				}
				return 0;
			default:
				return 0;
		}
	}

	private dequeueMessage(
		hwndFilter: number,
		msgMin: number,
		msgMax: number,
		remove: boolean,
	): Win16QueuedMsg | null {
		// 1. Check queued messages first.
		for (let i = 0; i < this.msgQueue.length; i++) {
			const m = this.msgQueue[i];
			if (hwndFilter !== 0 && m.hwnd !== hwndFilter && m.message !== WM16_QUIT) continue;
			if ((msgMin !== 0 || msgMax !== 0) && (m.message < msgMin || m.message > msgMax)) continue;
			if (remove) this.msgQueue.splice(i, 1);
			return m;
		}

		// 2. Synthesize WM_PAINT for any visible window that needs painting.
		for (const win of this.windows.values()) {
			if (!win.visible || !win.needsPaint || win.destroyed) continue;
			if (hwndFilter !== 0 && win.hwnd !== hwndFilter) continue;
			if ((msgMin !== 0 || msgMax !== 0) && (WM16_PAINT < msgMin || WM16_PAINT > msgMax)) continue;
			if (remove) win.needsPaint = false;
			return {
				hwnd: win.hwnd,
				message: WM16_PAINT,
				wParam: 0,
				lParam: 0,
				time: this.getTickCount(),
				ptX: 0,
				ptY: 0,
			};
		}

		return null;
	}

	private writeMsg16(seg: number, off: number, msg: Win16QueuedMsg): void {
		if (!seg) return;
		// 16-bit MSG struct (18 bytes):
		// hwnd(2), message(2), wParam(2), lParam(4), time(4), pt.x(2), pt.y(2)
		this.mem.writeU16(seg, off + 0, msg.hwnd & 0xffff);
		this.mem.writeU16(seg, off + 2, msg.message & 0xffff);
		this.mem.writeU16(seg, off + 4, msg.wParam & 0xffff);
		this.mem.writeU32(seg, off + 6, msg.lParam >>> 0);
		this.mem.writeU32(seg, off + 10, msg.time >>> 0);
		this.mem.writeU16(seg, off + 14, msg.ptX & 0xffff);
		this.mem.writeU16(seg, off + 16, msg.ptY & 0xffff);
	}

	resumeIfMessageAvailable(): boolean {
		if (!this.waitingForMessage || !this.getMessageWaitState) return false;
		const st = this.getMessageWaitState;
		const msg = this.dequeueMessage(st.hwndFilter, st.msgMin, st.msgMax, true);
		if (!msg) return false;
		this.writeMsg16(st.lpMsgSeg, st.lpMsgOff, msg);
		this.cpu.ax = msg.message === WM16_QUIT ? 0 : 1;
		this.loadSeg(SREG_CS, st.retCs);
		this.cpu.eip = st.retIp;
		this.cpu.sp = st.retSp;
		this.waitingForMessage = false;
		this.getMessageWaitState = null;
		return true;
	}

	postMessage(hwnd: number, message: number, wParam: number, lParam: number): void {
		this.msgQueue.push({
			hwnd,
			message,
			wParam,
			lParam,
			time: this.getTickCount(),
			ptX: 0,
			ptY: 0,
		});
	}

	tickTimers(nowMs = Date.now()): void {
		for (const t of this.timers) {
			if (nowMs - t.lastFiredMs >= t.intervalMs) {
				t.lastFiredMs = nowMs;
				const lParam = t.timerProc ? ((t.timerProc.selector << 16) | t.timerProc.offset) >>> 0 : 0;
				this.postMessage(t.hwnd, WM16_TIMER, t.id, lParam);
			}
		}
	}

	getTickCount(): number {
		return (Date.now() - this.startTimeMs) >>> 0;
	}

	getPrimaryWindow(): Win16Window | null {
		for (const w of this.windows.values()) {
			if (w.visible && w.parentHwnd === 0 && !w.destroyed) return w;
		}
		for (const w of this.windows.values()) {
			if (w.parentHwnd === 0 && !w.destroyed) return w;
		}
		return null;
	}

	// -----------------------------------------------------------------------
	// Win32WindowTreeSnapshot + Framebuffer Emission for Win32HtmlRenderer
	// -----------------------------------------------------------------------

	getWindowTreeSnapshot(): Win32WindowTreeSnapshot {
		const buildMenuSnap = (hmenu: number): Win32MenuSnapshot | null => {
			const menu = this.menus.get(hmenu);
			if (!menu) return null;
			const mapItems = (items: Win16MenuItem[]): Win32MenuItemSnapshot[] =>
				items.map((it) => {
					const snap: Win32MenuItemSnapshot = {
						id: it.id,
						text: it.text,
						flags: it.flags,
					};
					if (it.subMenu) {
						snap.subMenu = it.subMenu;
						const sub = this.menus.get(it.subMenu);
						if (sub) snap.subItems = mapItems(sub.items);
					}
					return snap;
				});
			return { hmenu, items: mapItems(menu.items) };
		};

		const buildWinSnap = (w: Win16Window): Win32WindowSnapshot => ({
			hwnd: w.hwnd,
			parentHwnd: w.parentHwnd,
			className: w.className,
			isStandardControl: w.isStandardControl,
			text: w.text,
			rect: { left: w.x, top: w.y, right: w.x + w.width, bottom: w.y + w.height },
			clientRect: { left: 0, top: 0, right: w.clientWidth, bottom: w.clientHeight },
			style: w.style,
			exStyle: w.exStyle,
			controlId: w.controlId,
			visible: w.visible,
			enabled: w.enabled,
			menu: w.hMenu ? buildMenuSnap(w.hMenu) : null,
			children: w.children
				.map((cid) => this.windows.get(cid))
				.filter((c): c is Win16Window => Boolean(c && !c.destroyed))
				.map(buildWinSnap),
			listItems: w.listItems.length > 0 ? [...w.listItems] : undefined,
			selectedIndex: w.selectedIndex >= 0 ? w.selectedIndex : undefined,
			hasExplicitSize: true,
		});

		const roots: Win32WindowSnapshot[] = [];
		for (const w of this.windows.values()) {
			if (w.parentHwnd === 0 && !w.destroyed) {
				roots.push(buildWinSnap(w));
			}
		}
		return { windows: roots };
	}

	flushOutputs(): void {
		if (this.treeDirty) {
			this.treeDirty = false;
			this.callbacks.onWindowTree?.(this.getWindowTreeSnapshot());
		}
		// Include any window whose GDI surface was drawn to directly via a persistent
		// GetDC/CS_OWNDC handle (e.g. Windows 2.0 WRITE.EXE typing into MSWRITE_DOC).
		for (const win of this.windows.values()) {
			if (!win.destroyed && win.visible && win.surface.dirty) {
				this.dirtyFramebuffers.add(win.hwnd);
			}
		}
		if (this.dirtyFramebuffers.size > 0) {
			for (const hwnd of this.dirtyFramebuffers) {
				const win = this.windows.get(hwnd);
				if (win && !win.destroyed && win.visible) {
					win.surface.dirty = false;
					this.callbacks.onFramebuffer?.(
						win.hwnd,
						win.surface.width,
						win.surface.height,
						win.surface.rgba,
					);
				}
			}
			this.dirtyFramebuffers.clear();
		}
	}

	// -----------------------------------------------------------------------
	// 16-bit wsprintf / wvsprintf formatter
	// -----------------------------------------------------------------------

	private formatPrintf16(fmt: string, argSeg: number, argOff: number): string {
		let out = '';
		let curOff = argOff;
		let i = 0;
		while (i < fmt.length) {
			if (fmt[i] !== '%') {
				out += fmt[i++];
				continue;
			}
			i++;
			if (i < fmt.length && fmt[i] === '%') {
				out += '%';
				i++;
				continue;
			}
			let leftAlign = false;
			let zeroPad = false;
			while (i < fmt.length && (fmt[i] === '-' || fmt[i] === '+' || fmt[i] === ' ' || fmt[i] === '0')) {
				if (fmt[i] === '-') leftAlign = true;
				if (fmt[i] === '0') zeroPad = true;
				i++;
			}
			let width = 0;
			while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
				width = width * 10 + (fmt.charCodeAt(i++) - 48);
			}
			if (i < fmt.length && fmt[i] === '.') {
				i++;
				while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') i++;
			}
			let isLong = false;
			if (i < fmt.length && (fmt[i] === 'l' || fmt[i] === 'L')) {
				isLong = true;
				i++;
			}
			const spec = i < fmt.length ? fmt[i++] : '';
			let piece = '';
			if (spec === 'd' || spec === 'i') {
				const val = isLong ? this.mem.readI32(argSeg, curOff) : this.mem.readI16(argSeg, curOff);
				curOff = (curOff + (isLong ? 4 : 2)) & 0xffff;
				piece = String(val);
			} else if (spec === 'u') {
				const val = isLong ? this.mem.readU32(argSeg, curOff) : this.mem.readU16(argSeg, curOff);
				curOff = (curOff + (isLong ? 4 : 2)) & 0xffff;
				piece = String(val);
			} else if (spec === 'x' || spec === 'X') {
				const val = isLong ? this.mem.readU32(argSeg, curOff) : this.mem.readU16(argSeg, curOff);
				curOff = (curOff + (isLong ? 4 : 2)) & 0xffff;
				piece = val.toString(16);
				if (spec === 'X') piece = piece.toUpperCase();
			} else if (spec === 'c') {
				const ch = this.mem.readU16(argSeg, curOff) & 0xff;
				curOff = (curOff + 2) & 0xffff;
				piece = String.fromCharCode(ch);
			} else if (spec === 's') {
				if (isLong) {
					const sOff = this.mem.readU16(argSeg, curOff);
					const sSeg = this.mem.readU16(argSeg, (curOff + 2) & 0xffff);
					curOff = (curOff + 4) & 0xffff;
					piece = this.mem.readCString(sSeg, sOff);
				} else {
					const sOff = this.mem.readU16(argSeg, curOff);
					curOff = (curOff + 2) & 0xffff;
					piece = this.mem.readCString(this.cpu.ds, sOff);
				}
			}
			if (width > piece.length) {
				const padChar = zeroPad && !leftAlign ? '0' : ' ';
				const pad = padChar.repeat(width - piece.length);
				piece = leftAlign ? piece + pad : pad + piece;
			}
			out += piece;
		}
		return out;
	}
}
