// Win32 High-Level Emulation (HLE) DLL implementations wired directly to NtKernel.
// Covers kernel32.dll, user32.dll, gdi32.dll, msvcrt.dll, and advapi32.dll.
// Emits both 1:1 RGBA GDI framebuffers and structured Win32 HWND/control/menu
// snapshots for pixel-perfect HTML/CSS rendering of standard Win32 controls.

import type { NtKernel } from '../ntoskrnl';
import {
	NtAccessMask,
	NtFileDisposition,
	ntSuccess,
	RegValueType,
	type NtFileDispositionValue,
} from '../types';
import { GuestMemory } from './memory';
import { HleImportRegistry } from './peLoader';
import { REG, X86Cpu } from './cpu';

// Standard Win32 handles
const STD_INPUT_HANDLE = 0xffff_fff6; // (DWORD)-10
const STD_OUTPUT_HANDLE = 0xffff_fff5; // (DWORD)-11
const STD_ERROR_HANDLE = 0xffff_fff4; // (DWORD)-12

const HANDLE_STDIN = 0x10;
const HANDLE_STDOUT = 0x11;
const HANDLE_STDERR = 0x12;
const INVALID_HANDLE_U32 = 0xffff_ffff;

// Predefined Win32 registry root keys
const HKEY_CLASSES_ROOT = 0x8000_0000;
const HKEY_CURRENT_USER = 0x8000_0001;
const HKEY_LOCAL_MACHINE = 0x8000_0002;
const HKEY_USERS = 0x8000_0003;

// CreateFile dwCreationDisposition
const CREATE_NEW = 1;
const CREATE_ALWAYS = 2;
const OPEN_EXISTING = 3;
const OPEN_ALWAYS = 4;
const TRUNCATE_EXISTING = 5;

// GDI Stock Objects
const WHITE_BRUSH = 0;
const LTGRAY_BRUSH = 1;
const GRAY_BRUSH = 2;
const DKGRAY_BRUSH = 3;
const BLACK_BRUSH = 4;
const NULL_BRUSH = 5;
const WHITE_PEN = 6;
const BLACK_PEN = 7;
const NULL_PEN = 8;

// Raster ops for BitBlt
const SRCCOPY = 0x00cc_0020;
const BLACKNESS = 0x0000_0042;
const WHITENESS = 0x00ff_0062;
const PATCOPY = 0x00f0_0021;

// Window styles
const WS_VISIBLE = 0x1000_0000;
const WS_DISABLED = 0x0800_0000;
const WS_CHILD = 0x4000_0000;

// Window messages
export const WM_NULL = 0x0000;
export const WM_PAINT = 0x000f;
export const WM_CLOSE = 0x0010;
export const WM_QUIT = 0x0012;
export const WM_KEYDOWN = 0x0100;
export const WM_KEYUP = 0x0101;
export const WM_CHAR = 0x0102;
export const WM_COMMAND = 0x0111;
export const WM_MOUSEMOVE = 0x0200;
export const WM_LBUTTONDOWN = 0x0201;
export const WM_LBUTTONUP = 0x0202;

const STANDARD_WIN32_CONTROL_CLASSES = new Set([
	'button',
	'edit',
	'static',
	'listbox',
	'combobox',
	'scrollbar',
]);

export interface Win32Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface Win32MenuItemSnapshot {
	id: number;
	text: string;
	flags: number;
}

export interface Win32MenuSnapshot {
	hmenu: number;
	items: Win32MenuItemSnapshot[];
}

export interface Win32WindowSnapshot {
	hwnd: number;
	parentHwnd: number;
	className: string;
	isStandardControl: boolean;
	text: string;
	rect: Win32Rect;
	clientRect: Win32Rect;
	style: number;
	exStyle: number;
	controlId: number;
	visible: boolean;
	enabled: boolean;
	menu: Win32MenuSnapshot | null;
	children: Win32WindowSnapshot[];
}

export interface Win32WindowTreeSnapshot {
	windows: Win32WindowSnapshot[];
}

export interface Win32MessageBoxEvent {
	hwnd: number;
	text: string;
	caption: string;
	type: number;
}

export interface Win32QueuedMessage {
	hwnd: number;
	message: number;
	wParam: number;
	lParam: number;
	time: number;
	ptX: number;
	ptY: number;
}

interface GuestWindowClass {
	className: string;
	wndProc: number;
	style: number;
	hBrush: number;
	isStandardControl: boolean;
}

export interface GuestWindow {
	hwnd: number;
	parentHwnd: number;
	className: string;
	isStandardControl: boolean;
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
	style: number;
	exStyle: number;
	controlId: number;
	visible: boolean;
	enabled: boolean;
	wndProc: number;
	hMenu: number;
	framebuffer: Uint8ClampedArray;
	dirty: boolean;
}

interface GdiObject {
	handle: number;
	kind: 'brush' | 'pen' | 'font';
	colorRef: number; // 0x00BBGGRR, or -1 for null/hollow
	stock: boolean;
}

interface DeviceContext {
	hdc: number;
	hwnd: number;
	brushHandle: number;
	penHandle: number;
	fontHandle: number;
	textColor: number;
	bkColor: number;
}

interface GuestMenu {
	hmenu: number;
	items: Win32MenuItemSnapshot[];
}

export interface Win32HleCallbacks {
	onStdout?: (text: string) => void;
	onStderr?: (text: string) => void;
	onFramebufferUpdate?: (hwnd: number, width: number, height: number, rgba: Uint8ClampedArray) => void;
	onWindowTreeUpdate?: (tree: Win32WindowTreeSnapshot) => void;
	onMessageBox?: (event: Win32MessageBoxEvent) => number | void;
	onInvokeWndProc?: (wndProc: number, hwnd: number, msg: number, wParam: number, lParam: number) => Promise<number>;
}

// Minimal 5x7 ASCII bitmap font (columns packed or rows packed: 7 rows of 5 bits, MSB on left).
const FONT_5X7: Record<number, readonly number[]> = {
	0x20: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // ' '
	0x21: [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04], // '!'
	0x2e: [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c], // '.'
	0x2f: [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10], // '/'
	0x30: [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e], // '0'
	0x31: [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e], // '1'
	0x32: [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f], // '2'
	0x33: [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e], // '3'
	0x34: [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02], // '4'
	0x35: [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e], // '5'
	0x36: [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e], // '6'
	0x37: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08], // '7'
	0x38: [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e], // '8'
	0x39: [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c], // '9'
	0x41: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11], // 'A'
	0x42: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e], // 'B'
	0x43: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e], // 'C'
	0x44: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c], // 'D'
	0x45: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f], // 'E'
	0x46: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10], // 'F'
	0x47: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f], // 'G'
	0x48: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11], // 'H'
	0x49: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e], // 'I'
	0x4a: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c], // 'J'
	0x4b: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11], // 'K'
	0x4c: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f], // 'L'
	0x4d: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11], // 'M'
	0x4e: [0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11], // 'N'
	0x4f: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e], // 'O'
	0x50: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10], // 'P'
	0x51: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d], // 'Q'
	0x52: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11], // 'R'
	0x53: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e], // 'S'
	0x54: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04], // 'T'
	0x55: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e], // 'U'
	0x56: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04], // 'V'
	0x57: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11], // 'W'
	0x58: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11], // 'X'
	0x59: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04], // 'Y'
	0x5a: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f], // 'Z'
};

const FALLBACK_GLYPH: readonly number[] = [0x1f, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1f];

function colorRefToRgba(colorRef: number): [number, number, number, number] {
	return [colorRef & 0xff, (colorRef >>> 8) & 0xff, (colorRef >>> 16) & 0xff, 255];
}

function mapCreateFileDisposition(dwCreationDisposition: number): NtFileDispositionValue {
	switch (dwCreationDisposition) {
		case CREATE_NEW:
			return NtFileDisposition.FILE_CREATE;
		case CREATE_ALWAYS:
			return NtFileDisposition.FILE_OVERWRITE_IF;
		case OPEN_EXISTING:
			return NtFileDisposition.FILE_OPEN;
		case OPEN_ALWAYS:
			return NtFileDisposition.FILE_OPEN_IF;
		case TRUNCATE_EXISTING:
			return NtFileDisposition.FILE_OVERWRITE;
		default:
			return NtFileDisposition.FILE_OPEN;
	}
}

export class Win32HleSubsystem {
	readonly kernel: NtKernel;
	readonly mem: GuestMemory;
	readonly imports: HleImportRegistry;
	readonly callbacks: Win32HleCallbacks;

	private readonly enc = new TextEncoder();
	private readonly dec = new TextDecoder();

	readonly env = new Map<string, string>();
	readonly loadedModules = new Map<string, number>();
	readonly moduleNamesByHandle = new Map<number, string>();
	readonly messageBoxes: Win32MessageBoxEvent[] = [];

	private stdoutParts: string[] = [];
	private stderrParts: string[] = [];
	private stdinBuffer: Uint8Array = new Uint8Array(0);
	private stdinPos = 0;

	private cmdLineAAddr = 0;
	private cmdLineWAddr = 0;
	private mainModuleBase = 0x0040_0000;
	private nextModuleHandle = 0x1000_0000;
	private readonly startTimeMs = Date.now();

	// File handles: guest Win32 handle -> NtKernel handle
	private nextGuestFileHandle = 0x100;
	private readonly fileHandles = new Map<number, number>();

	// Registry handles: guest HKEY -> { ntHandle, keyPath }
	private nextGuestRegHandle = 0x2000;
	private readonly regHandles = new Map<number, { ntHandle: number; keyPath: string }>();

	// Windowing & GDI state
	private readonly windowClasses = new Map<string, GuestWindowClass>();
	private readonly windows = new Map<number, GuestWindow>();
	private readonly menus = new Map<number, GuestMenu>();
	private readonly gdiObjects = new Map<number, GdiObject>();
	private readonly dcs = new Map<number, DeviceContext>();
	private readonly messageQueue: Win32QueuedMessage[] = [];
	private nextHwnd = 0x0001_0010;
	private nextMenu = 0x0002_0010;
	private nextGdiHandle = 0x0003_0100;
	private nextDcHandle = 0x0004_0010;

	exited = false;
	exitCode = 0;

	constructor(
		kernel: NtKernel,
		mem: GuestMemory,
		imports: HleImportRegistry,
		options: {
			commandLine?: string;
			imageBase?: number;
			env?: Record<string, string>;
			stdin?: string | Uint8Array;
			callbacks?: Win32HleCallbacks;
		} = {},
	) {
		this.kernel = kernel;
		this.mem = mem;
		this.imports = imports;
		this.callbacks = options.callbacks ?? {};
		this.mainModuleBase = (options.imageBase ?? 0x0040_0000) >>> 0;

		const cmdLine = options.commandLine ?? 'C:\\app.exe';
		this.cmdLineAAddr = mem.allocStaticStringA(cmdLine);
		this.cmdLineWAddr = mem.allocStaticStringW(cmdLine);

		// Default Windows environment
		this.env.set('OS', 'Windows_NT');
		this.env.set('SYSTEMROOT', 'C:\\Windows');
		this.env.set('WINDIR', 'C:\\Windows');
		this.env.set('COMSPEC', 'C:\\Windows\\System32\\cmd.exe');
		this.env.set('TEMP', 'C:\\Users\\user\\Temp');
		this.env.set('TMP', 'C:\\Users\\user\\Temp');
		if (options.env) {
			for (const [k, v] of Object.entries(options.env)) {
				this.env.set(k.toUpperCase(), v);
			}
		}

		if (options.stdin !== undefined) {
			this.stdinBuffer = typeof options.stdin === 'string' ? this.enc.encode(options.stdin) : options.stdin;
		}

		// Pre-register built-in standard Win32 control classes
		for (const cls of STANDARD_WIN32_CONTROL_CLASSES) {
			this.windowClasses.set(cls, {
				className: cls.toUpperCase(),
				wndProc: 0,
				style: 0,
				hBrush: WHITE_BRUSH,
				isStandardControl: true,
			});
		}

		// Pre-register GDI stock objects (handles 0x8000_0000 + stockId)
		const stockBrushes: Array<[number, number]> = [
			[WHITE_BRUSH, 0x00ff_ffff],
			[LTGRAY_BRUSH, 0x00c0_c0c0],
			[GRAY_BRUSH, 0x0080_8080],
			[DKGRAY_BRUSH, 0x0040_4040],
			[BLACK_BRUSH, 0x0000_0000],
			[NULL_BRUSH, -1],
		];
		for (const [id, colorRef] of stockBrushes) {
			const h = (0x8000_0000 | id) >>> 0;
			this.gdiObjects.set(h, { handle: h, kind: 'brush', colorRef, stock: true });
		}
		const stockPens: Array<[number, number]> = [
			[WHITE_PEN, 0x00ff_ffff],
			[BLACK_PEN, 0x0000_0000],
			[NULL_PEN, -1],
		];
		for (const [id, colorRef] of stockPens) {
			const h = (0x8000_0000 | id) >>> 0;
			this.gdiObjects.set(h, { handle: h, kind: 'pen', colorRef, stock: true });
		}
	}

	setImageBase(base: number): void {
		this.mainModuleBase = base >>> 0;
	}

	get stdout(): string {
		return this.stdoutParts.join('');
	}

	get stderr(): string {
		return this.stderrParts.join('');
	}

	getWindow(hwnd: number): GuestWindow | undefined {
		return this.windows.get(hwnd >>> 0);
	}

	getAllWindows(): GuestWindow[] {
		return [...this.windows.values()];
	}

	postMessage(msg: Win32QueuedMessage): void {
		this.messageQueue.push(msg);
	}

	getWindowTreeSnapshot(): Win32WindowTreeSnapshot {
		const byHwnd = new Map<number, Win32WindowSnapshot>();
		for (const w of this.windows.values()) {
			const menu = w.hMenu ? this.menus.get(w.hMenu) ?? null : null;
			byHwnd.set(w.hwnd, {
				hwnd: w.hwnd,
				parentHwnd: w.parentHwnd,
				className: w.className,
				isStandardControl: w.isStandardControl,
				text: w.text,
				rect: { left: w.x, top: w.y, right: w.x + w.width, bottom: w.y + w.height },
				clientRect: { left: 0, top: 0, right: w.width, bottom: w.height },
				style: w.style,
				exStyle: w.exStyle,
				controlId: w.controlId,
				visible: w.visible,
				enabled: w.enabled,
				menu: menu ? { hmenu: menu.hmenu, items: menu.items.map((it) => ({ ...it })) } : null,
				children: [],
			});
		}
		const roots: Win32WindowSnapshot[] = [];
		for (const snap of byHwnd.values()) {
			if (snap.parentHwnd !== 0 && byHwnd.has(snap.parentHwnd)) {
				byHwnd.get(snap.parentHwnd)!.children.push(snap);
			} else {
				roots.push(snap);
			}
		}
		return { windows: roots };
	}

	private emitWindowTree(): void {
		if (this.callbacks.onWindowTreeUpdate) {
			this.callbacks.onWindowTreeUpdate(this.getWindowTreeSnapshot());
		}
	}

	private emitFramebuffer(win: GuestWindow): void {
		win.dirty = false;
		if (this.callbacks.onFramebufferUpdate) {
			this.callbacks.onFramebufferUpdate(win.hwnd, win.width, win.height, win.framebuffer);
		}
	}

	private readArg(cpu: X86Cpu, index: number): number {
		return this.mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
	}

	private returnStdcall(cpu: X86Cpu, retVal: number, argCount: number): void {
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4 + argCount * 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	private returnCdecl(cpu: X86Cpu, retVal: number): void {
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr;
	}

	private writeStdout(text: string): void {
		this.stdoutParts.push(text);
		if (this.callbacks.onStdout) this.callbacks.onStdout(text);
	}

	private writeStderr(text: string): void {
		this.stderrParts.push(text);
		if (this.callbacks.onStderr) this.callbacks.onStderr(text);
	}

	async dispatch(cpu: X86Cpu, thunkAddr: number): Promise<void> {
		const entry = this.imports.resolve(thunkAddr);
		if (!entry) {
			throw new Error(`Unknown HLE thunk address 0x${(thunkAddr >>> 0).toString(16).padStart(8, '0')}`);
		}

		const dll = entry.dllName.toLowerCase();
		const fn = entry.funcName;

		if (dll === 'kernel32.dll' || dll === 'kernelbase.dll') {
			await this.dispatchKernel32(cpu, fn);
			return;
		}
		if (dll === 'user32.dll') {
			await this.dispatchUser32(cpu, fn);
			return;
		}
		if (dll === 'gdi32.dll') {
			this.dispatchGdi32(cpu, fn);
			return;
		}
		if (dll === 'msvcrt.dll' || dll.startsWith('ucrtbase') || dll.startsWith('msvcr')) {
			this.dispatchMsvcrt(cpu, fn);
			return;
		}
		if (dll === 'advapi32.dll') {
			this.dispatchAdvapi32(cpu, fn);
			return;
		}

		throw new Error(`Unimplemented Win32 HLE import ${dll}!${fn}`);
	}

	// -------------------------------------------------------------------------
	// kernel32.dll
	// -------------------------------------------------------------------------
	private async dispatchKernel32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'ExitProcess': {
				const code = this.readArg(cpu, 0) | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				return;
			}

			case 'GetStdHandle': {
				const nStdHandle = this.readArg(cpu, 0) >>> 0;
				let h = INVALID_HANDLE_U32;
				if (nStdHandle === STD_INPUT_HANDLE) h = HANDLE_STDIN;
				else if (nStdHandle === STD_OUTPUT_HANDLE) h = HANDLE_STDOUT;
				else if (nStdHandle === STD_ERROR_HANDLE) h = HANDLE_STDERR;
				this.returnStdcall(cpu, h, 1);
				return;
			}

			case 'WriteFile': {
				const hFile = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nBytes = this.readArg(cpu, 2);
				const lpWritten = this.readArg(cpu, 3);
				// arg 4 = lpOverlapped
				const data = this.mem.readBytes(lpBuffer, nBytes);

				if (hFile === HANDLE_STDOUT) {
					this.writeStdout(this.dec.decode(data));
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, data.length);
					this.returnStdcall(cpu, 1, 5);
					return;
				}
				if (hFile === HANDLE_STDERR) {
					this.writeStderr(this.dec.decode(data));
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, data.length);
					this.returnStdcall(cpu, 1, 5);
					return;
				}

				const ntHandle = this.fileHandles.get(hFile);
				if (ntHandle === undefined) {
					this.mem.setLastError(6); // ERROR_INVALID_HANDLE
					this.returnStdcall(cpu, 0, 5);
					return;
				}

				const res = await this.kernel.NtWriteFile(ntHandle, data);
				if (!ntSuccess(res.status)) {
					this.mem.setLastError(5); // ERROR_ACCESS_DENIED
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, 0);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, res.bytesWritten);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'ReadFile': {
				const hFile = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nBytes = this.readArg(cpu, 2);
				const lpRead = this.readArg(cpu, 3);
				// arg 4 = lpOverlapped

				if (hFile === HANDLE_STDIN) {
					const avail = Math.max(0, this.stdinBuffer.length - this.stdinPos);
					const take = Math.min(avail, nBytes);
					if (take > 0) {
						this.mem.writeBytes(lpBuffer, this.stdinBuffer.subarray(this.stdinPos, this.stdinPos + take));
						this.stdinPos += take;
					}
					if (lpRead !== 0) this.mem.writeU32(lpRead, take);
					this.returnStdcall(cpu, 1, 5);
					return;
				}

				const ntHandle = this.fileHandles.get(hFile);
				if (ntHandle === undefined) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 5);
					return;
				}

				const res = await this.kernel.NtReadFile(ntHandle, nBytes);
				if (res.bytesRead > 0) {
					this.mem.writeBytes(lpBuffer, res.data);
				}
				if (lpRead !== 0) this.mem.writeU32(lpRead, res.bytesRead);
				// Win32 ReadFile returns TRUE with bytesRead=0 on EOF
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'CreateFileA':
			case 'CreateFileW': {
				const lpFileName = this.readArg(cpu, 0);
				const dwDesiredAccess = this.readArg(cpu, 1);
				// arg 2 = dwShareMode, arg 3 = lpSecurityAttributes
				const dwCreationDisposition = this.readArg(cpu, 4);
				// arg 5 = dwFlagsAndAttributes, arg 6 = hTemplateFile

				const path = fn === 'CreateFileW'
					? this.mem.readWString(lpFileName)
					: this.mem.readCString(lpFileName);
				const disp = mapCreateFileDisposition(dwCreationDisposition);
				const access = dwDesiredAccess || NtAccessMask.GENERIC_READ;

				const res = await this.kernel.NtCreateFile(path, access, disp, false);
				if (!ntSuccess(res.status)) {
					this.mem.setLastError(2); // ERROR_FILE_NOT_FOUND
					this.returnStdcall(cpu, INVALID_HANDLE_U32, 7);
					return;
				}

				const guestHandle = this.nextGuestFileHandle;
				this.nextGuestFileHandle += 4;
				this.fileHandles.set(guestHandle, res.handle);
				this.mem.setLastError(0);
				this.returnStdcall(cpu, guestHandle, 7);
				return;
			}

			case 'CloseHandle': {
				const hObject = this.readArg(cpu, 0);
				const ntHandle = this.fileHandles.get(hObject);
				if (ntHandle !== undefined) {
					this.kernel.NtClose(ntHandle);
					this.fileHandles.delete(hObject);
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (hObject === HANDLE_STDIN || hObject === HANDLE_STDOUT || hObject === HANDLE_STDERR) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				this.mem.setLastError(6);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetCommandLineA':
				this.returnStdcall(cpu, this.cmdLineAAddr, 0);
				return;

			case 'GetCommandLineW':
				this.returnStdcall(cpu, this.cmdLineWAddr, 0);
				return;

			case 'GetModuleHandleA':
			case 'GetModuleHandleW': {
				const lpName = this.readArg(cpu, 0);
				if (lpName === 0) {
					this.returnStdcall(cpu, this.mainModuleBase, 1);
					return;
				}
				const name = (fn === 'GetModuleHandleW'
					? this.mem.readWString(lpName)
					: this.mem.readCString(lpName)
				).toLowerCase();
				const norm = name.endsWith('.dll') ? name : `${name}.dll`;
				const handle = this.ensureModuleHandle(norm);
				this.returnStdcall(cpu, handle, 1);
				return;
			}

			case 'LoadLibraryA': {
				const lpName = this.readArg(cpu, 0);
				const name = this.mem.readCString(lpName).toLowerCase();
				const norm = name.endsWith('.dll') ? name : `${name}.dll`;
				const handle = this.ensureModuleHandle(norm);
				this.returnStdcall(cpu, handle, 1);
				return;
			}

			case 'GetProcAddress': {
				const hModule = this.readArg(cpu, 0);
				const lpProcName = this.readArg(cpu, 1);
				const dllName = this.moduleNamesByHandle.get(hModule) ?? 'kernel32.dll';
				const funcName = (lpProcName >>> 0) < 0x10000
					? `Ordinal#${lpProcName & 0xffff}`
					: this.mem.readCString(lpProcName);
				const entry = this.imports.register(dllName, funcName, (lpProcName >>> 0) < 0x10000 ? (lpProcName & 0xffff) : null);
				this.returnStdcall(cpu, entry.thunkAddr, 2);
				return;
			}

			case 'VirtualAlloc': {
				const lpAddress = this.readArg(cpu, 0);
				const dwSize = this.readArg(cpu, 1);
				const flAllocationType = this.readArg(cpu, 2);
				const flProtect = this.readArg(cpu, 3);
				const addr = this.mem.virtualAlloc(lpAddress, dwSize, flAllocationType, flProtect);
				this.returnStdcall(cpu, addr, 4);
				return;
			}

			case 'VirtualFree': {
				const lpAddress = this.readArg(cpu, 0);
				const dwSize = this.readArg(cpu, 1);
				const dwFreeType = this.readArg(cpu, 2);
				const ok = this.mem.virtualFree(lpAddress, dwSize, dwFreeType);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'GetProcessHeap':
				this.returnStdcall(cpu, this.mem.defaultHeapHandle, 0);
				return;

			case 'HeapAlloc': {
				// arg 0 = hHeap
				const dwFlags = this.readArg(cpu, 1);
				const dwBytes = this.readArg(cpu, 2);
				const zeroInit = (dwFlags & 0x0000_0008) !== 0; // HEAP_ZERO_MEMORY
				const addr = this.mem.heapAlloc(dwBytes, zeroInit);
				this.returnStdcall(cpu, addr, 3);
				return;
			}

			case 'HeapFree': {
				// arg 0 = hHeap, arg 1 = dwFlags
				const lpMem = this.readArg(cpu, 2);
				const ok = this.mem.heapFree(lpMem);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'GetLastError':
				this.returnStdcall(cpu, this.mem.getLastError(), 0);
				return;

			case 'SetLastError': {
				const err = this.readArg(cpu, 0);
				this.mem.setLastError(err);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetTickCount': {
				const elapsed = (Date.now() - this.startTimeMs) >>> 0;
				this.returnStdcall(cpu, elapsed, 0);
				return;
			}

			case 'GetVersion': {
				// Windows 10/11 compatible: major=10, minor=0, build=26100
				const ver = (26100 << 16) | (0 << 8) | 10;
				this.returnStdcall(cpu, ver, 0);
				return;
			}

			case 'GetVersionExA': {
				const lpInfo = this.readArg(cpu, 0);
				if (lpInfo !== 0) {
					const cbSize = this.mem.readU32(lpInfo);
					if (cbSize >= 148) {
						this.mem.writeU32(lpInfo + 4, 10); // dwMajorVersion
						this.mem.writeU32(lpInfo + 8, 0); // dwMinorVersion
						this.mem.writeU32(lpInfo + 12, 26100); // dwBuildNumber
						this.mem.writeU32(lpInfo + 16, 2); // VER_PLATFORM_WIN32_NT
						this.mem.writeCString(lpInfo + 20, '', 128);
					}
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetEnvironmentVariableA': {
				const lpName = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nSize = this.readArg(cpu, 2);
				const name = this.mem.readCString(lpName).toUpperCase();
				const val = this.env.get(name);
				if (val === undefined) {
					this.mem.setLastError(203); // ERROR_ENVVAR_NOT_FOUND
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (lpBuffer !== 0 && nSize > val.length) {
					this.mem.writeCString(lpBuffer, val, nSize);
					this.returnStdcall(cpu, val.length, 3);
				} else {
					this.returnStdcall(cpu, val.length + 1, 3);
				}
				return;
			}

			case 'lstrlenA': {
				const lpStr = this.readArg(cpu, 0);
				const len = lpStr === 0 ? 0 : this.mem.readCString(lpStr).length;
				this.returnStdcall(cpu, len, 1);
				return;
			}

			case 'lstrcpyA': {
				const lpDst = this.readArg(cpu, 0);
				const lpSrc = this.readArg(cpu, 1);
				const s = this.mem.readCString(lpSrc);
				this.mem.writeCString(lpDst, s);
				this.returnStdcall(cpu, lpDst, 2);
				return;
			}

			case 'Sleep': {
				// Non-blocking in HLE unless host explicitly awaits
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			default:
				throw new Error(`Unimplemented kernel32.dll!${fn}`);
		}
	}

	private ensureModuleHandle(dllLower: string): number {
		let h = this.loadedModules.get(dllLower);
		if (h === undefined) {
			h = this.nextModuleHandle;
			this.nextModuleHandle += 0x0010_0000;
			this.loadedModules.set(dllLower, h);
			this.moduleNamesByHandle.set(h, dllLower);
		}
		return h;
	}

	// -------------------------------------------------------------------------
	// user32.dll
	// -------------------------------------------------------------------------
	private async dispatchUser32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'RegisterClassA': {
				const lpWndClass = this.readArg(cpu, 0);
				const style = this.mem.readU32(lpWndClass + 0);
				const wndProc = this.mem.readU32(lpWndClass + 4);
				const hBrush = this.mem.readU32(lpWndClass + 28);
				const lpszClassName = this.mem.readU32(lpWndClass + 36);
				const className = this.mem.readCString(lpszClassName);
				const key = className.toLowerCase();
				this.windowClasses.set(key, {
					className,
					wndProc,
					style,
					hBrush,
					isStandardControl: STANDARD_WIN32_CONTROL_CLASSES.has(key),
				});
				this.returnStdcall(cpu, 0xc001, 1); // non-zero ATOM
				return;
			}

			case 'RegisterClassExA': {
				const lpWndClassEx = this.readArg(cpu, 0);
				// cbSize(0), style(4), lpfnWndProc(8), ..., hbrBackground(32), lpszMenuName(36), lpszClassName(40)
				const style = this.mem.readU32(lpWndClassEx + 4);
				const wndProc = this.mem.readU32(lpWndClassEx + 8);
				const hBrush = this.mem.readU32(lpWndClassEx + 32);
				const lpszClassName = this.mem.readU32(lpWndClassEx + 40);
				const className = this.mem.readCString(lpszClassName);
				const key = className.toLowerCase();
				this.windowClasses.set(key, {
					className,
					wndProc,
					style,
					hBrush,
					isStandardControl: STANDARD_WIN32_CONTROL_CLASSES.has(key),
				});
				this.returnStdcall(cpu, 0xc002, 1);
				return;
			}

			case 'CreateWindowExA': {
				const exStyle = this.readArg(cpu, 0);
				const lpClassName = this.readArg(cpu, 1);
				const lpWindowName = this.readArg(cpu, 2);
				const style = this.readArg(cpu, 3);
				const rawX = this.readArg(cpu, 4) | 0;
				const rawY = this.readArg(cpu, 5) | 0;
				const rawW = this.readArg(cpu, 6) | 0;
				const rawH = this.readArg(cpu, 7) | 0;
				const hWndParent = this.readArg(cpu, 8);
				const hMenuOrId = this.readArg(cpu, 9);
				// arg 10 = hInstance, arg 11 = lpParam

				const className = lpClassName !== 0 ? this.mem.readCString(lpClassName) : 'Window';
				const text = lpWindowName !== 0 ? this.mem.readCString(lpWindowName) : '';
				const cls = this.windowClasses.get(className.toLowerCase());

				const CW_USEDEFAULT = -2147483648;
				const x = rawX === CW_USEDEFAULT ? 64 : rawX;
				const y = rawY === CW_USEDEFAULT ? 64 : rawY;
				const width = Math.max(1, rawW === CW_USEDEFAULT || rawW <= 0 ? 320 : rawW);
				const height = Math.max(1, rawH === CW_USEDEFAULT || rawH <= 0 ? 240 : rawH);
				const isChild = (style & WS_CHILD) !== 0;

				const hwnd = this.nextHwnd;
				this.nextHwnd += 4;

				const framebuffer = new Uint8ClampedArray(width * height * 4);
				// Default opaque white background
				for (let i = 0; i < framebuffer.length; i += 4) {
					framebuffer[i] = 255;
					framebuffer[i + 1] = 255;
					framebuffer[i + 2] = 255;
					framebuffer[i + 3] = 255;
				}

				const win: GuestWindow = {
					hwnd,
					parentHwnd: hWndParent,
					className: cls?.className ?? className,
					isStandardControl: cls?.isStandardControl ?? STANDARD_WIN32_CONTROL_CLASSES.has(className.toLowerCase()),
					text,
					x,
					y,
					width,
					height,
					style,
					exStyle,
					controlId: isChild ? hMenuOrId : 0,
					visible: (style & WS_VISIBLE) !== 0,
					enabled: (style & WS_DISABLED) === 0,
					wndProc: cls?.wndProc ?? 0,
					hMenu: isChild ? 0 : hMenuOrId,
					framebuffer,
					dirty: true,
				};

				this.windows.set(hwnd, win);
				this.emitWindowTree();
				this.returnStdcall(cpu, hwnd, 12);
				return;
			}

			case 'ShowWindow': {
				const hwnd = this.readArg(cpu, 0);
				const nCmdShow = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					const wasVisible = win.visible;
					win.visible = nCmdShow !== 0;
					this.emitWindowTree();
					this.returnStdcall(cpu, wasVisible ? 1 : 0, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'UpdateWindow': {
				const hwnd = this.readArg(cpu, 0);
				const win = this.windows.get(hwnd);
				if (win) {
					this.emitFramebuffer(win);
				}
				this.returnStdcall(cpu, win ? 1 : 0, 1);
				return;
			}

			case 'SetWindowTextA': {
				const hwnd = this.readArg(cpu, 0);
				const lpText = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					win.text = this.mem.readCString(lpText);
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'GetWindowTextA': {
				const hwnd = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				const maxCount = this.readArg(cpu, 2);
				const win = this.windows.get(hwnd);
				if (win && lpBuf !== 0 && maxCount > 0) {
					const written = this.mem.writeCString(lpBuf, win.text, maxCount);
					this.returnStdcall(cpu, written, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'EnableWindow': {
				const hwnd = this.readArg(cpu, 0);
				const bEnable = this.readArg(cpu, 1) !== 0;
				const win = this.windows.get(hwnd);
				if (win) {
					const wasDisabled = !win.enabled;
					win.enabled = bEnable;
					this.emitWindowTree();
					this.returnStdcall(cpu, wasDisabled ? 1 : 0, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'CreateMenu': {
				const hmenu = this.nextMenu;
				this.nextMenu += 4;
				this.menus.set(hmenu, { hmenu, items: [] });
				this.returnStdcall(cpu, hmenu, 0);
				return;
			}

			case 'AppendMenuA': {
				const hmenu = this.readArg(cpu, 0);
				const uFlags = this.readArg(cpu, 1);
				const uIdNewItem = this.readArg(cpu, 2);
				const lpNewItem = this.readArg(cpu, 3);
				const menu = this.menus.get(hmenu);
				if (menu) {
					menu.items.push({
						id: uIdNewItem,
						text: lpNewItem !== 0 ? this.mem.readCString(lpNewItem) : '',
						flags: uFlags,
					});
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 4);
				} else {
					this.returnStdcall(cpu, 0, 4);
				}
				return;
			}

			case 'SetMenu': {
				const hwnd = this.readArg(cpu, 0);
				const hmenu = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					win.hMenu = hmenu;
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'DefWindowProcA': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'PostQuitMessage': {
				const code = this.readArg(cpu, 0);
				this.messageQueue.push({
					hwnd: 0,
					message: WM_QUIT,
					wParam: code,
					lParam: 0,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: 0,
					ptY: 0,
				});
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetMessageA': {
				const lpMsg = this.readArg(cpu, 0);
				// arg 1 = hWnd, arg 2 = min, arg 3 = max
				const msg = this.messageQueue.shift() ?? {
					hwnd: 0,
					message: WM_QUIT,
					wParam: 0,
					lParam: 0,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: 0,
					ptY: 0,
				};
				this.writeMsgStruct(lpMsg, msg);
				this.returnStdcall(cpu, msg.message === WM_QUIT ? 0 : 1, 4);
				return;
			}

			case 'PeekMessageA': {
				const lpMsg = this.readArg(cpu, 0);
				// arg 1 = hWnd, arg 2 = min, arg 3 = max
				const wRemoveMsg = this.readArg(cpu, 4);
				if (this.messageQueue.length === 0) {
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const msg = (wRemoveMsg & 1) !== 0 ? this.messageQueue.shift()! : this.messageQueue[0];
				this.writeMsgStruct(lpMsg, msg);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'TranslateMessage': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'DispatchMessageA': {
				const lpMsg = this.readArg(cpu, 0);
				const hwnd = this.mem.readU32(lpMsg + 0);
				const message = this.mem.readU32(lpMsg + 4);
				const wParam = this.mem.readU32(lpMsg + 8);
				const lParam = this.mem.readU32(lpMsg + 12);
				const win = this.windows.get(hwnd);
				let res = 0;
				if (win && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, message, wParam, lParam);
				}
				this.returnStdcall(cpu, res, 1);
				return;
			}

			case 'BeginPaint': {
				const hwnd = this.readArg(cpu, 0);
				const lpPaint = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const hdc = this.nextDcHandle;
				this.nextDcHandle += 4;
				this.dcs.set(hdc, {
					hdc,
					hwnd,
					brushHandle: (0x8000_0000 | WHITE_BRUSH) >>> 0,
					penHandle: (0x8000_0000 | BLACK_PEN) >>> 0,
					fontHandle: 0,
					textColor: 0x0000_0000,
					bkColor: 0x00ff_ffff,
				});
				if (lpPaint !== 0) {
					// PAINTSTRUCT: hdc(0), fErase(4), rcPaint(8..23)
					this.mem.writeU32(lpPaint + 0, hdc);
					this.mem.writeU32(lpPaint + 4, 1);
					this.mem.writeU32(lpPaint + 8, 0);
					this.mem.writeU32(lpPaint + 12, 0);
					this.mem.writeU32(lpPaint + 16, win.width);
					this.mem.writeU32(lpPaint + 20, win.height);
				}
				this.returnStdcall(cpu, hdc, 2);
				return;
			}

			case 'EndPaint': {
				const hwnd = this.readArg(cpu, 0);
				const lpPaint = this.readArg(cpu, 1);
				if (lpPaint !== 0) {
					const hdc = this.mem.readU32(lpPaint);
					this.dcs.delete(hdc);
				}
				const win = this.windows.get(hwnd);
				if (win) this.emitFramebuffer(win);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'FillRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const hBrush = this.readArg(cpu, 2);
				const dc = this.dcs.get(hdc);
				const win = dc ? this.windows.get(dc.hwnd) : undefined;
				const brush = this.gdiObjects.get(hBrush >>> 0);
				if (win && lpRect !== 0 && brush && brush.colorRef >= 0) {
					const left = this.mem.readI32(lpRect + 0);
					const top = this.mem.readI32(lpRect + 4);
					const right = this.mem.readI32(lpRect + 8);
					const bottom = this.mem.readI32(lpRect + 12);
					this.rasterFillRect(win, left, top, right, bottom, brush.colorRef);
					this.returnStdcall(cpu, 1, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'GetClientRect': {
				const hwnd = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win && lpRect !== 0) {
					this.mem.writeU32(lpRect + 0, 0);
					this.mem.writeU32(lpRect + 4, 0);
					this.mem.writeU32(lpRect + 8, win.width);
					this.mem.writeU32(lpRect + 12, win.height);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'MessageBoxA': {
				const hwnd = this.readArg(cpu, 0);
				const lpText = this.readArg(cpu, 1);
				const lpCaption = this.readArg(cpu, 2);
				const uType = this.readArg(cpu, 3);
				const event: Win32MessageBoxEvent = {
					hwnd,
					text: lpText !== 0 ? this.mem.readCString(lpText) : '',
					caption: lpCaption !== 0 ? this.mem.readCString(lpCaption) : '',
					type: uType,
				};
				this.messageBoxes.push(event);
				const ret = this.callbacks.onMessageBox?.(event) ?? 1; // IDOK
				this.returnStdcall(cpu, ret, 4);
				return;
			}

			case 'LoadCursorA':
				this.returnStdcall(cpu, 0x0001_0001, 2);
				return;

			case 'LoadIconA':
				this.returnStdcall(cpu, 0x0001_0002, 2);
				return;

			case 'GetSystemMetrics': {
				const idx = this.readArg(cpu, 0);
				let val = 0;
				if (idx === 0) val = 1024; // SM_CXSCREEN
				else if (idx === 1) val = 768; // SM_CYSCREEN
				else if (idx === 4) val = 22; // SM_CYCAPTION
				else if (idx === 15) val = 19; // SM_CYMENU
				this.returnStdcall(cpu, val, 1);
				return;
			}

			default:
				throw new Error(`Unimplemented user32.dll!${fn}`);
		}
	}

	private writeMsgStruct(lpMsg: number, msg: Win32QueuedMessage): void {
		if (lpMsg === 0) return;
		this.mem.writeU32(lpMsg + 0, msg.hwnd);
		this.mem.writeU32(lpMsg + 4, msg.message);
		this.mem.writeU32(lpMsg + 8, msg.wParam);
		this.mem.writeU32(lpMsg + 12, msg.lParam);
		this.mem.writeU32(lpMsg + 16, msg.time);
		this.mem.writeU32(lpMsg + 20, msg.ptX);
		this.mem.writeU32(lpMsg + 24, msg.ptY);
	}

	// -------------------------------------------------------------------------
	// gdi32.dll
	// -------------------------------------------------------------------------
	private dispatchGdi32(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'GetStockObject': {
				const idx = this.readArg(cpu, 0);
				const h = (0x8000_0000 | (idx & 0xff)) >>> 0;
				this.returnStdcall(cpu, this.gdiObjects.has(h) ? h : 0, 1);
				return;
			}

			case 'CreateSolidBrush': {
				const colorRef = this.readArg(cpu, 0) & 0x00ff_ffff;
				const handle = this.nextGdiHandle;
				this.nextGdiHandle += 4;
				this.gdiObjects.set(handle, { handle, kind: 'brush', colorRef, stock: false });
				this.returnStdcall(cpu, handle, 1);
				return;
			}

			case 'DeleteObject': {
				const handle = this.readArg(cpu, 0) >>> 0;
				const obj = this.gdiObjects.get(handle);
				if (obj && !obj.stock) {
					this.gdiObjects.delete(handle);
				}
				this.returnStdcall(cpu, obj ? 1 : 0, 1);
				return;
			}

			case 'SelectObject': {
				const hdc = this.readArg(cpu, 0);
				const hObj = this.readArg(cpu, 1) >>> 0;
				const dc = this.dcs.get(hdc);
				const obj = this.gdiObjects.get(hObj);
				if (!dc || !obj) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				let prev = 0;
				if (obj.kind === 'brush') {
					prev = dc.brushHandle;
					dc.brushHandle = hObj;
				} else if (obj.kind === 'pen') {
					prev = dc.penHandle;
					dc.penHandle = hObj;
				} else if (obj.kind === 'font') {
					prev = dc.fontHandle;
					dc.fontHandle = hObj;
				}
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'SetTextColor': {
				const hdc = this.readArg(cpu, 0);
				const colorRef = this.readArg(cpu, 1) & 0x00ff_ffff;
				const dc = this.dcs.get(hdc);
				const prev = dc ? dc.textColor : 0xffff_ffff;
				if (dc) dc.textColor = colorRef;
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'SetBkColor': {
				const hdc = this.readArg(cpu, 0);
				const colorRef = this.readArg(cpu, 1) & 0x00ff_ffff;
				const dc = this.dcs.get(hdc);
				const prev = dc ? dc.bkColor : 0xffff_ffff;
				if (dc) dc.bkColor = colorRef;
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'SetPixel': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const colorRef = this.readArg(cpu, 3) & 0x00ff_ffff;
				const dc = this.dcs.get(hdc);
				const win = dc ? this.windows.get(dc.hwnd) : undefined;
				if (win && x >= 0 && y >= 0 && x < win.width && y < win.height) {
					const [r, g, b, a] = colorRefToRgba(colorRef);
					const off = (y * win.width + x) * 4;
					win.framebuffer[off] = r;
					win.framebuffer[off + 1] = g;
					win.framebuffer[off + 2] = b;
					win.framebuffer[off + 3] = a;
					win.dirty = true;
					this.returnStdcall(cpu, colorRef, 4);
				} else {
					this.returnStdcall(cpu, 0xffff_ffff, 4);
				}
				return;
			}

			case 'Rectangle': {
				const hdc = this.readArg(cpu, 0);
				const left = this.readArg(cpu, 1) | 0;
				const top = this.readArg(cpu, 2) | 0;
				const right = this.readArg(cpu, 3) | 0;
				const bottom = this.readArg(cpu, 4) | 0;
				const dc = this.dcs.get(hdc);
				const win = dc ? this.windows.get(dc.hwnd) : undefined;
				if (!dc || !win) {
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				const brush = this.gdiObjects.get(dc.brushHandle);
				if (brush && brush.colorRef >= 0) {
					this.rasterFillRect(win, left, top, right, bottom, brush.colorRef);
				}
				const pen = this.gdiObjects.get(dc.penHandle);
				if (pen && pen.colorRef >= 0) {
					this.rasterStrokeRect(win, left, top, right, bottom, pen.colorRef);
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'TextOutA': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const lpString = this.readArg(cpu, 3);
				const count = this.readArg(cpu, 4) | 0;
				const dc = this.dcs.get(hdc);
				const win = dc ? this.windows.get(dc.hwnd) : undefined;
				if (dc && win && lpString !== 0 && count > 0) {
					const text = this.mem.readCString(lpString, count).slice(0, count);
					this.rasterText(win, x, y, text, dc.textColor);
					this.returnStdcall(cpu, 1, 5);
				} else {
					this.returnStdcall(cpu, 0, 5);
				}
				return;
			}

			case 'BitBlt': {
				const hdcDest = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const cx = this.readArg(cpu, 3) | 0;
				const cy = this.readArg(cpu, 4) | 0;
				const hdcSrc = this.readArg(cpu, 5);
				const x1 = this.readArg(cpu, 6) | 0;
				const y1 = this.readArg(cpu, 7) | 0;
				const rop = this.readArg(cpu, 8) >>> 0;

				const dstDc = this.dcs.get(hdcDest);
				const dstWin = dstDc ? this.windows.get(dstDc.hwnd) : undefined;
				if (!dstDc || !dstWin) {
					this.returnStdcall(cpu, 0, 9);
					return;
				}
				if (rop === BLACKNESS) {
					this.rasterFillRect(dstWin, x, y, x + cx, y + cy, 0x0000_0000);
				} else if (rop === WHITENESS) {
					this.rasterFillRect(dstWin, x, y, x + cx, y + cy, 0x00ff_ffff);
				} else if (rop === PATCOPY) {
					const brush = this.gdiObjects.get(dstDc.brushHandle);
					if (brush && brush.colorRef >= 0) {
						this.rasterFillRect(dstWin, x, y, x + cx, y + cy, brush.colorRef);
					}
				} else if (rop === SRCCOPY) {
					const srcDc = this.dcs.get(hdcSrc);
					const srcWin = srcDc ? this.windows.get(srcDc.hwnd) : undefined;
					if (srcWin) {
						for (let row = 0; row < cy; row++) {
							const sy = y1 + row;
							const dy = y + row;
							if (sy < 0 || sy >= srcWin.height || dy < 0 || dy >= dstWin.height) continue;
							for (let col = 0; col < cx; col++) {
								const sx = x1 + col;
								const dx = x + col;
								if (sx < 0 || sx >= srcWin.width || dx < 0 || dx >= dstWin.width) continue;
								const sOff = (sy * srcWin.width + sx) * 4;
								const dOff = (dy * dstWin.width + dx) * 4;
								dstWin.framebuffer[dOff] = srcWin.framebuffer[sOff];
								dstWin.framebuffer[dOff + 1] = srcWin.framebuffer[sOff + 1];
								dstWin.framebuffer[dOff + 2] = srcWin.framebuffer[sOff + 2];
								dstWin.framebuffer[dOff + 3] = srcWin.framebuffer[sOff + 3];
							}
						}
						dstWin.dirty = true;
					}
				}
				this.returnStdcall(cpu, 1, 9);
				return;
			}

			default:
				throw new Error(`Unimplemented gdi32.dll!${fn}`);
		}
	}

	private rasterFillRect(win: GuestWindow, left: number, top: number, right: number, bottom: number, colorRef: number): void {
		const x0 = Math.max(0, left);
		const y0 = Math.max(0, top);
		const x1 = Math.min(win.width, right);
		const y1 = Math.min(win.height, bottom);
		if (x0 >= x1 || y0 >= y1) return;
		const [r, g, b, a] = colorRefToRgba(colorRef);
		for (let y = y0; y < y1; y++) {
			let off = (y * win.width + x0) * 4;
			for (let x = x0; x < x1; x++) {
				win.framebuffer[off] = r;
				win.framebuffer[off + 1] = g;
				win.framebuffer[off + 2] = b;
				win.framebuffer[off + 3] = a;
				off += 4;
			}
		}
		win.dirty = true;
	}

	private rasterStrokeRect(win: GuestWindow, left: number, top: number, right: number, bottom: number, colorRef: number): void {
		if (right <= left || bottom <= top) return;
		this.rasterFillRect(win, left, top, right, top + 1, colorRef);
		this.rasterFillRect(win, left, bottom - 1, right, bottom, colorRef);
		this.rasterFillRect(win, left, top, left + 1, bottom, colorRef);
		this.rasterFillRect(win, right - 1, top, right, bottom, colorRef);
	}

	private rasterText(win: GuestWindow, startX: number, startY: number, text: string, colorRef: number): void {
		const [r, g, b, a] = colorRefToRgba(colorRef);
		let penX = startX;
		for (let i = 0; i < text.length; i++) {
			const code = text.toUpperCase().charCodeAt(i);
			const glyph = FONT_5X7[code] ?? FALLBACK_GLYPH;
			for (let row = 0; row < 7; row++) {
				const py = startY + row;
				if (py < 0 || py >= win.height) continue;
				const bits = glyph[row];
				for (let col = 0; col < 5; col++) {
					if ((bits & (0x10 >>> col)) === 0) continue;
					const px = penX + col;
					if (px < 0 || px >= win.width) continue;
					const off = (py * win.width + px) * 4;
					win.framebuffer[off] = r;
					win.framebuffer[off + 1] = g;
					win.framebuffer[off + 2] = b;
					win.framebuffer[off + 3] = a;
				}
			}
			penX += 6;
		}
		win.dirty = true;
	}

	// -------------------------------------------------------------------------
	// msvcrt.dll (cdecl!)
	// -------------------------------------------------------------------------
	private dispatchMsvcrt(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'malloc': {
				const size = this.readArg(cpu, 0);
				this.returnCdecl(cpu, this.mem.heapAlloc(size, false));
				return;
			}

			case 'free': {
				const ptr = this.readArg(cpu, 0);
				this.mem.heapFree(ptr);
				this.returnCdecl(cpu, 0);
				return;
			}

			case 'memcpy': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				const bytes = this.mem.readBytes(src, len);
				this.mem.writeBytes(dst, bytes);
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'memset': {
				const dst = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1) & 0xff;
				const len = this.readArg(cpu, 2);
				if (len > 0) {
					const fill = new Uint8Array(len);
					fill.fill(val);
					this.mem.writeBytes(dst, fill);
				}
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'strlen': {
				const str = this.readArg(cpu, 0);
				const len = str === 0 ? 0 : this.mem.readCString(str).length;
				this.returnCdecl(cpu, len);
				return;
			}

			case 'puts': {
				const strPtr = this.readArg(cpu, 0);
				const s = this.mem.readCString(strPtr);
				this.writeStdout(`${s}\n`);
				this.returnCdecl(cpu, s.length + 1);
				return;
			}

			case 'printf': {
				const fmtPtr = this.readArg(cpu, 0);
				const fmt = this.mem.readCString(fmtPtr);
				let argIdx = 1;
				let out = '';
				for (let i = 0; i < fmt.length; i++) {
					if (fmt[i] === '%' && i + 1 < fmt.length) {
						const spec = fmt[++i];
						if (spec === '%') {
							out += '%';
						} else if (spec === 'd' || spec === 'i') {
							out += String(this.readArg(cpu, argIdx++) | 0);
						} else if (spec === 'u') {
							out += String(this.readArg(cpu, argIdx++) >>> 0);
						} else if (spec === 'x') {
							out += (this.readArg(cpu, argIdx++) >>> 0).toString(16);
						} else if (spec === 'X') {
							out += (this.readArg(cpu, argIdx++) >>> 0).toString(16).toUpperCase();
						} else if (spec === 's') {
							const p = this.readArg(cpu, argIdx++);
							out += p === 0 ? '(null)' : this.mem.readCString(p);
						} else if (spec === 'c') {
							out += String.fromCharCode(this.readArg(cpu, argIdx++) & 0xff);
						} else {
							out += `%${spec}`;
						}
					} else {
						out += fmt[i];
					}
				}
				this.writeStdout(out);
				this.returnCdecl(cpu, out.length);
				return;
			}

			case 'exit':
			case '_exit': {
				const code = this.readArg(cpu, 0) | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				return;
			}

			default:
				throw new Error(`Unimplemented msvcrt.dll!${fn}`);
		}
	}

	// -------------------------------------------------------------------------
	// advapi32.dll (wired directly to NtKernel / NtRegistry)
	// -------------------------------------------------------------------------
	private resolveHkeyPrefix(hKey: number): string | null {
		const u = hKey >>> 0;
		if (u === HKEY_CLASSES_ROOT) return 'HKCR';
		if (u === HKEY_CURRENT_USER) return 'HKCU';
		if (u === HKEY_LOCAL_MACHINE) return 'HKLM';
		if (u === HKEY_USERS) return 'HKU';
		const opened = this.regHandles.get(u);
		return opened ? opened.keyPath : null;
	}

	private dispatchAdvapi32(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'RegOpenKeyExA': {
				const hKey = this.readArg(cpu, 0);
				const lpSubKey = this.readArg(cpu, 1);
				// arg 2 = ulOptions, arg 3 = samDesired
				const phkResult = this.readArg(cpu, 4);

				const basePath = this.resolveHkeyPrefix(hKey);
				if (!basePath) {
					this.returnStdcall(cpu, 6, 5); // ERROR_INVALID_HANDLE
					return;
				}
				const subKey = lpSubKey !== 0 ? this.mem.readCString(lpSubKey) : '';
				const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
				const res = this.kernel.NtOpenKey(fullPath);
				if (!ntSuccess(res.status)) {
					this.returnStdcall(cpu, 2, 5); // ERROR_FILE_NOT_FOUND
					return;
				}
				const guestHkey = this.nextGuestRegHandle;
				this.nextGuestRegHandle += 4;
				this.regHandles.set(guestHkey, { ntHandle: res.handle, keyPath: fullPath });
				if (phkResult !== 0) this.mem.writeU32(phkResult, guestHkey);
				this.returnStdcall(cpu, 0, 5); // ERROR_SUCCESS
				return;
			}

			case 'RegQueryValueExA': {
				const hKey = this.readArg(cpu, 0) >>> 0;
				const lpValueName = this.readArg(cpu, 1);
				// arg 2 = lpReserved
				const lpType = this.readArg(cpu, 3);
				const lpData = this.readArg(cpu, 4);
				const lpcbData = this.readArg(cpu, 5);

				const rec = this.regHandles.get(hKey);
				if (!rec) {
					this.returnStdcall(cpu, 6, 6);
					return;
				}
				const valueName = lpValueName !== 0 ? this.mem.readCString(lpValueName) : '';
				const res = this.kernel.NtQueryValueKey(rec.ntHandle, valueName);
				if (!ntSuccess(res.status) || !res.value) {
					this.returnStdcall(cpu, 2, 6); // ERROR_FILE_NOT_FOUND
					return;
				}

				const val = res.value;
				if (lpType !== 0) this.mem.writeU32(lpType, val.type);

				let encoded: Uint8Array;
				if (val.type === RegValueType.REG_SZ || val.type === RegValueType.REG_EXPAND_SZ) {
					const buf = new Uint8Array(val.data.length + 1);
					for (let i = 0; i < val.data.length; i++) buf[i] = val.data.charCodeAt(i) & 0xff;
					buf[val.data.length] = 0;
					encoded = buf;
				} else if (val.type === RegValueType.REG_DWORD) {
					const buf = new Uint8Array(4);
					new DataView(buf.buffer).setUint32(0, val.data >>> 0, true);
					encoded = buf;
				} else if (val.type === RegValueType.REG_BINARY || val.type === RegValueType.REG_NONE) {
					encoded = val.data;
				} else {
					encoded = new Uint8Array(0);
				}

				const bufSize = lpcbData !== 0 ? this.mem.readU32(lpcbData) : 0;
				if (lpcbData !== 0) this.mem.writeU32(lpcbData, encoded.length);
				if (lpData !== 0) {
					if (bufSize < encoded.length) {
						this.returnStdcall(cpu, 234, 6); // ERROR_MORE_DATA
						return;
					}
					this.mem.writeBytes(lpData, encoded);
				}
				this.returnStdcall(cpu, 0, 6); // ERROR_SUCCESS
				return;
			}

			case 'RegCloseKey': {
				const hKey = this.readArg(cpu, 0) >>> 0;
				const rec = this.regHandles.get(hKey);
				if (rec) {
					this.kernel.NtClose(rec.ntHandle);
					this.regHandles.delete(hKey);
					this.returnStdcall(cpu, 0, 1);
				} else {
					this.returnStdcall(cpu, 6, 1);
				}
				return;
			}

			default:
				throw new Error(`Unimplemented advapi32.dll!${fn}`);
		}
	}
}
