// Win32 High-Level Emulation (HLE) DLL implementations wired directly to NtKernel.
// Covers kernel32.dll, user32.dll, gdi32.dll, msimg32.dll, winmm.dll, dsound.dll,
// msvcrt.dll, advapi32.dll, shell32.dll, comctl32.dll, ddraw.dll, cards.dll,
// hhctrl.ocx, and ntdll.dll.
// Delegates 32-bit RGBA software rendering to GdiEngine (gdi.ts) and multimedia
// audio playback to Win32AudioEngine (audio.ts).

import type { NtKernel } from '../ntoskrnl';
import {
	NtAccessMask,
	NtFileDisposition,
	ntSuccess,
	RegValueType,
	type NtFileDispositionValue,
	type RegValue,
} from '../types';
import { GuestMemory } from './memory';
import { HleImportRegistry } from './peLoader';
import { X86Cpu } from './cpu';
import {
	BLACK_PEN,
	BF_RECT,
	DT_CENTER,
	DT_SINGLELINE,
	DT_VCENTER,
	EDGE_RAISED,
	GdiEngine,
	SRCCOPY,
	TRANSPARENT,
	WHITE_BRUSH,
	createSurface,
	type GdiRect,
	type GdiSurface,
} from './gdi';
import { Win32AudioEngine, type OnAudioPlayCallback } from './audio';
import { Win32ThreadManager } from './threading';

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

// Window styles
const WS_VISIBLE = 0x1000_0000;
const WS_DISABLED = 0x0800_0000;
const WS_CHILD = 0x4000_0000;
const WS_MINIMIZE = 0x2000_0000;
const WS_MAXIMIZE = 0x0100_0000;
const WS_CAPTION = 0x00c0_0000;
const WS_BORDER = 0x0080_0000;
const WS_THICKFRAME = 0x0004_0000;

// Window messages
export const WM_NULL = 0x0000;
export const WM_CREATE = 0x0001;
export const WM_DESTROY = 0x0002;
export const WM_MOVE = 0x0003;
export const WM_SIZE = 0x0005;
export const WM_ACTIVATE = 0x0006;
export const WM_SETFOCUS = 0x0007;
export const WM_KILLFOCUS = 0x0008;
export const WM_SETTEXT = 0x000c;
export const WM_GETTEXT = 0x000d;
export const WM_GETTEXTLENGTH = 0x000e;
export const WM_PAINT = 0x000f;
export const WM_CLOSE = 0x0010;
export const WM_QUIT = 0x0012;
export const WM_ERASEBKGND = 0x0014;
export const WM_KEYDOWN = 0x0100;
export const WM_KEYUP = 0x0101;
export const WM_CHAR = 0x0102;
export const WM_INITDIALOG = 0x0110;
export const WM_COMMAND = 0x0111;
export const WM_SYSCOMMAND = 0x0112;
export const WM_TIMER = 0x0113;
export const WM_MOUSEMOVE = 0x0200;
export const WM_LBUTTONDOWN = 0x0201;
export const WM_LBUTTONUP = 0x0202;
export const WM_LBUTTONDBLCLK = 0x0203;
export const WM_RBUTTONDOWN = 0x0204;
export const WM_RBUTTONUP = 0x0205;
export const WM_RBUTTONDBLCLK = 0x0206;
export const WM_MBUTTONDOWN = 0x0207;
export const WM_MBUTTONUP = 0x0208;
export const BM_GETCHECK = 0x00f0;
export const BM_SETCHECK = 0x00f1;

// Resource types
const RT_BITMAP = 2;
const RT_MENU = 4;
const RT_DIALOG = 5;
const RT_STRING = 6;
const RT_ACCELERATOR = 9;

// DirectDraw return codes
const DD_OK = 0;
const DDERR_INVALIDPARAMS = 0x8007_0057;

const STANDARD_WIN32_CONTROL_CLASSES = new Set([
	'button',
	'edit',
	'static',
	'listbox',
	'combobox',
	'scrollbar',
	'msctls_statusbar32',
	'toolbarwindow32',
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
	subMenu?: number;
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

export interface Win32ResourceLookupResult {
	data: Uint8Array;
	guestAddr?: number;
}

export interface Win32ModuleLookup {
	findModule?(name: string): number | null;
	loadModule?(name: string): Promise<number | null> | number | null;
	getProcAddress?(hModule: number, nameOrOrdinal: string | number): number | null;
	getModuleFileName?(hModule: number): string | null;
	findResource?(hModule: number, type: number | string, name: number | string): Win32ResourceLookupResult | null;
	loadString?(hModule: number, id: number): string | null;
}

interface GuestWindowClass {
	className: string;
	wndProc: number;
	style: number;
	hBrush: number;
	hIcon: number;
	hCursor: number;
	menuName: string | number;
	cbClsExtra: number;
	cbWndExtra: number;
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
	surface: GdiSurface;
	dirty: boolean;
	userData: number;
	checkedState: number;
	extraBytes: Map<number, number>;
}

interface GuestMenu {
	hmenu: number;
	items: Win32MenuItemSnapshot[];
}

interface GuestTimer {
	hwnd: number;
	idEvent: number;
	elapseMs: number;
	timerProc: number;
	nextFireMs: number;
}

interface GuestResourceHandle {
	handle: number;
	data: Uint8Array;
	guestAddr: number;
}

interface DirectDrawObject {
	objAddr: number;
	refCount: number;
	hwnd: number;
	width: number;
	height: number;
	bpp: number;
}

interface DirectDrawSurfaceObject {
	objAddr: number;
	refCount: number;
	dd: DirectDrawObject;
	width: number;
	height: number;
	bpp: number;
	pitch: number;
	pixelAddr: number;
	isPrimary: boolean;
	backBuffer: DirectDrawSurfaceObject | null;
	colorKey: number;
}

export interface Win32HleCallbacks {
	onStdout?: (text: string) => void;
	onStderr?: (text: string) => void;
	onFramebufferUpdate?: (hwnd: number, width: number, height: number, rgba: Uint8ClampedArray) => void;
	onWindowTreeUpdate?: (tree: Win32WindowTreeSnapshot) => void;
	onMessageBox?: (event: Win32MessageBoxEvent) => number | void;
	onInvokeWndProc?: (wndProc: number, hwnd: number, msg: number, wParam: number, lParam: number) => Promise<number>;
	onAudioPlay?: OnAudioPlayCallback;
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
	readonly gdi: GdiEngine;
	readonly audio: Win32AudioEngine;
	readonly threads: Win32ThreadManager;

	private moduleLookup?: Win32ModuleLookup;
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
	private mainModulePath = 'C:\\app.exe';
	private currentDir = 'C:\\';
	private nextModuleHandle = 0x1000_0000;
	private readonly startTimeMs = Date.now();
	private readonly pid = 1200;
	private readonly tid = 1204;

	// Standard handles (mutable via SetStdHandle)
	private stdInHandle = HANDLE_STDIN;
	private stdOutHandle = HANDLE_STDOUT;
	private stdErrHandle = HANDLE_STDERR;

	// File handles: guest Win32 handle -> { ntHandle, posixPath, position }
	private nextGuestFileHandle = 0x100;
	private readonly fileHandles = new Map<number, { ntHandle: number; posixPath: string; position: number }>();

	// Registry handles: guest HKEY -> { ntHandle, keyPath }
	private nextGuestRegHandle = 0x2000;
	private readonly regHandles = new Map<number, { ntHandle: number; keyPath: string }>();

	// Heap / Global / Local / TLS / Sync / INI / Resource state
	private nextHeapHandle = 0x0002_0000;
	private readonly customHeaps = new Set<number>();
	private readonly tlsSlots = new Map<number, number>();
	private nextTlsIndex = 0;
	private readonly iniStore = new Map<string, Map<string, Map<string, string>>>();
	private readonly resources = new Map<number, GuestResourceHandle>();
	private nextResourceHandle = 0x0005_0010;
	private nextSyncHandle = 0x0006_0010;
	private unhandledExceptionFilter = 0;

	// Windowing, input, timers, dialogs, clipboard
	private readonly windowClasses = new Map<string, GuestWindowClass>();
	private readonly windows = new Map<number, GuestWindow>();
	private readonly menus = new Map<number, GuestMenu>();
	private readonly timers = new Map<string, GuestTimer>();
	private readonly messageQueue: Win32QueuedMessage[] = [];
	private readonly keyState = new Uint8Array(256);
	private readonly clipboard = new Map<number, number>();
	private clipboardOpen = false;
	private captureHwnd = 0;
	private focusHwnd = 0;
	private activeHwnd = 0;
	private cursorX = 0;
	private cursorY = 0;
	private currentCursor = 0x0001_0001;
	private cursorShowCount = 0;
	private nextHwnd = 0x0001_0010;
	private nextMenu = 0x0002_0010;
	private nextAccel = 0x0008_0010;
	private activeDialogResult: number | null = null;
	private activeDialogHwnd = 0;

	// DirectDraw COM state
	private ddVtableAddr = 0;
	private ddsVtableAddr = 0;
	private readonly ddObjects = new Map<number, DirectDrawObject>();
	private readonly ddsObjects = new Map<number, DirectDrawSurfaceObject>();

	// MSVCRT state
	private randSeed = 1;
	private fmodeAddr = 0;
	private commodeAddr = 0;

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
			moduleLookup?: Win32ModuleLookup;
			threadManager?: Win32ThreadManager;
		} = {},
	) {
		this.kernel = kernel;
		this.mem = mem;
		this.imports = imports;
		this.callbacks = options.callbacks ?? {};
		this.moduleLookup = options.moduleLookup;
		this.mainModuleBase = (options.imageBase ?? 0x0040_0000) >>> 0;

		this.gdi = new GdiEngine();
		this.audio = new Win32AudioEngine(mem, imports, {
			onAudioPlay: this.callbacks.onAudioPlay,
			startTimeMs: this.startTimeMs,
		});
		this.threads = options.threadManager ?? new Win32ThreadManager(mem, {
			pid: this.pid,
			mainTid: this.tid,
		});

		const cmdLine = options.commandLine ?? 'C:\\app.exe';
		this.mainModulePath = cmdLine.split(/\s+/)[0]?.replace(/^"|"$/g, '') || 'C:\\app.exe';
		this.cmdLineAAddr = mem.allocStaticStringA(cmdLine);
		this.cmdLineWAddr = mem.allocStaticStringW(cmdLine);

		// Default Windows environment
		this.env.set('OS', 'Windows_NT');
		this.env.set('SYSTEMROOT', 'C:\\Windows');
		this.env.set('WINDIR', 'C:\\Windows');
		this.env.set('COMSPEC', 'C:\\Windows\\System32\\cmd.exe');
		this.env.set('TEMP', 'C:\\Users\\user\\Temp');
		this.env.set('TMP', 'C:\\Users\\user\\Temp');
		this.env.set('USERNAME', 'user');
		this.env.set('COMPUTERNAME', 'VIBEOS');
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
				hBrush: (0x8000_0000 | WHITE_BRUSH) >>> 0,
				hIcon: 0,
				hCursor: 0x0001_0001,
				menuName: 0,
				cbClsExtra: 0,
				cbWndExtra: 0,
				isStandardControl: true,
			});
		}
	}

	setModuleLookup(lookup: Win32ModuleLookup | undefined): void {
		this.moduleLookup = lookup;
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
		if (msg.message === WM_KEYDOWN) {
			this.keyState[msg.wParam & 0xff] = 0x81;
		} else if (msg.message === WM_KEYUP) {
			this.keyState[msg.wParam & 0xff] = 0x00;
		} else if (
			msg.message === WM_MOUSEMOVE ||
			msg.message === WM_LBUTTONDOWN ||
			msg.message === WM_LBUTTONUP ||
			msg.message === WM_RBUTTONDOWN ||
			msg.message === WM_RBUTTONUP
		) {
			this.cursorX = msg.ptX;
			this.cursorY = msg.ptY;
			if (msg.message === WM_LBUTTONDOWN) this.keyState[0x01] = 0x81;
			if (msg.message === WM_LBUTTONUP) this.keyState[0x01] = 0x00;
			if (msg.message === WM_RBUTTONDOWN) this.keyState[0x02] = 0x81;
			if (msg.message === WM_RBUTTONUP) this.keyState[0x02] = 0x00;
		}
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
		win.surface.dirty = false;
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

	private readStr(addr: number, isWide: boolean, maxLen = 4096): string {
		if (addr === 0) return '';
		return isWide ? this.mem.readWString(addr, maxLen) : this.mem.readCString(addr, maxLen);
	}

	private writeStr(addr: number, text: string, isWide: boolean, maxChars?: number): number {
		if (addr === 0) return 0;
		return isWide ? this.mem.writeWString(addr, text, maxChars) : this.mem.writeCString(addr, text, maxChars);
	}

	private readResIdOrName(ptr: number, isWide: boolean): number | string {
		const u = ptr >>> 0;
		if (u < 0x10000) return u;
		return this.readStr(u, isWide);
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
		if (dll === 'gdi32.dll' || dll === 'msimg32.dll') {
			this.dispatchGdi32(cpu, fn);
			return;
		}
		if (dll === 'winmm.dll') {
			const handled = await this.audio.dispatchWinmm(cpu, fn, {
				findWaveResource: (hmod, name) => {
					const mod = hmod === 0 ? this.mainModuleBase : hmod;
					const res = this.moduleLookup?.findResource?.(mod, 'WAVE', name)
						?? this.moduleLookup?.findResource?.(mod, 10, name); // RT_RCDATA
					return res ? res.data : null;
				},
				readWaveFile: async (path) => {
					try {
						const posix = this.kernel.objectManager.windowsToPosix(path);
						if (await this.kernel.fs.exists(posix)) {
							return await this.kernel.fs.readFileBytes(posix);
						}
					} catch {
						// Ignore missing sound files
					}
					return null;
				},
			});
			if (handled) return;
			throw new Error(`Unimplemented winmm.dll!${fn}`);
		}
		if (dll === 'dsound.dll') {
			if (this.audio.dispatchDsound(cpu, fn)) return;
			throw new Error(`Unimplemented dsound.dll!${fn}`);
		}
		if (dll === 'msvcrt.dll' || dll.startsWith('ucrtbase') || dll.startsWith('msvcr')) {
			this.dispatchMsvcrt(cpu, fn);
			return;
		}
		if (dll === 'advapi32.dll') {
			await this.dispatchAdvapi32(cpu, fn);
			return;
		}
		if (dll === 'shell32.dll') {
			this.dispatchShell32(cpu, fn);
			return;
		}
		if (dll === 'comctl32.dll') {
			this.dispatchComctl32(cpu, fn);
			return;
		}
		if (dll === 'ddraw.dll') {
			this.dispatchDirectDraw(cpu, fn);
			return;
		}
		if (dll === 'cards.dll') {
			this.dispatchCardsDll(cpu, fn);
			return;
		}
		if (dll === 'hhctrl.ocx') {
			if (fn === 'HtmlHelpA' || fn === 'HtmlHelpW') {
				this.returnStdcall(cpu, 0, 4);
				return;
			}
		}
		if (dll === 'ntdll.dll') {
			this.dispatchNtdll(cpu, fn);
			return;
		}

		throw new Error(`Unimplemented Win32 HLE import ${dll}!${fn}`);
	}

	// =========================================================================
	// kernel32.dll
	// =========================================================================
	private async dispatchKernel32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'ExitProcess': {
				const code = this.readArg(cpu, 0) | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				return;
			}

			case 'TerminateProcess': {
				const code = this.readArg(cpu, 1) | 0;
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetStdHandle': {
				const nStdHandle = this.readArg(cpu, 0) >>> 0;
				let h = INVALID_HANDLE_U32;
				if (nStdHandle === STD_INPUT_HANDLE) h = this.stdInHandle;
				else if (nStdHandle === STD_OUTPUT_HANDLE) h = this.stdOutHandle;
				else if (nStdHandle === STD_ERROR_HANDLE) h = this.stdErrHandle;
				this.returnStdcall(cpu, h, 1);
				return;
			}

			case 'SetStdHandle': {
				const nStdHandle = this.readArg(cpu, 0) >>> 0;
				const h = this.readArg(cpu, 1) >>> 0;
				if (nStdHandle === STD_INPUT_HANDLE) this.stdInHandle = h;
				else if (nStdHandle === STD_OUTPUT_HANDLE) this.stdOutHandle = h;
				else if (nStdHandle === STD_ERROR_HANDLE) this.stdErrHandle = h;
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'WriteFile': {
				const hFile = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nBytes = this.readArg(cpu, 2);
				const lpWritten = this.readArg(cpu, 3);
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

				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.mem.setLastError(6); // ERROR_INVALID_HANDLE
					this.returnStdcall(cpu, 0, 5);
					return;
				}

				const res = await this.kernel.NtWriteFile(rec.ntHandle, data, rec.position);
				if (!ntSuccess(res.status)) {
					this.mem.setLastError(5); // ERROR_ACCESS_DENIED
					if (lpWritten !== 0) this.mem.writeU32(lpWritten, 0);
					this.returnStdcall(cpu, 0, 5);
					return;
				}
				rec.position += res.bytesWritten;
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, res.bytesWritten);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'ReadFile': {
				const hFile = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nBytes = this.readArg(cpu, 2);
				const lpRead = this.readArg(cpu, 3);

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

				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, 0, 5);
					return;
				}

				const res = await this.kernel.NtReadFile(rec.ntHandle, nBytes, rec.position);
				if (res.bytesRead > 0) {
					this.mem.writeBytes(lpBuffer, res.data);
					rec.position += res.bytesRead;
				}
				if (lpRead !== 0) this.mem.writeU32(lpRead, res.bytesRead);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'CreateFileA':
			case 'CreateFileW': {
				const lpFileName = this.readArg(cpu, 0);
				const dwDesiredAccess = this.readArg(cpu, 1);
				const dwCreationDisposition = this.readArg(cpu, 4);

				const path = this.readStr(lpFileName, fn === 'CreateFileW');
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
				const posixPath = this.kernel.objectManager.windowsToPosix(path);
				this.fileHandles.set(guestHandle, { ntHandle: res.handle, posixPath, position: 0 });
				this.mem.setLastError(0);
				this.returnStdcall(cpu, guestHandle, 7);
				return;
			}

			case 'CloseHandle': {
				const hObject = this.readArg(cpu, 0);
				const rec = this.fileHandles.get(hObject);
				if (rec) {
					this.kernel.NtClose(rec.ntHandle);
					this.fileHandles.delete(hObject);
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (hObject === HANDLE_STDIN || hObject === HANDLE_STDOUT || hObject === HANDLE_STDERR) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (this.threads.closeHandle(hObject)) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				if (hObject >= 0x0006_0000 && hObject < this.nextSyncHandle) {
					this.returnStdcall(cpu, 1, 1);
					return;
				}
				this.mem.setLastError(6);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetFileType': {
				const hFile = this.readArg(cpu, 0);
				if (hFile === HANDLE_STDIN || hFile === HANDLE_STDOUT || hFile === HANDLE_STDERR) {
					this.returnStdcall(cpu, 2, 1); // FILE_TYPE_CHAR
					return;
				}
				if (this.fileHandles.has(hFile)) {
					this.returnStdcall(cpu, 1, 1); // FILE_TYPE_DISK
					return;
				}
				this.returnStdcall(cpu, 0, 1); // FILE_TYPE_UNKNOWN
				return;
			}

			case 'SetFilePointer': {
				const hFile = this.readArg(cpu, 0);
				const lDistanceToMove = this.readArg(cpu, 1) | 0;
				const lpDistanceToMoveHigh = this.readArg(cpu, 2);
				const dwMoveMethod = this.readArg(cpu, 3);
				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, INVALID_HANDLE_U32, 4);
					return;
				}
				let fileSize = 0;
				try {
					if (await this.kernel.fs.exists(rec.posixPath)) {
						fileSize = (await this.kernel.fs.stat(rec.posixPath)).size;
					}
				} catch {
					// Ignore stat errors
				}
				let newPos = rec.position;
				if (dwMoveMethod === 0) newPos = lDistanceToMove; // FILE_BEGIN
				else if (dwMoveMethod === 1) newPos = rec.position + lDistanceToMove; // FILE_CURRENT
				else if (dwMoveMethod === 2) newPos = fileSize + lDistanceToMove; // FILE_END
				rec.position = Math.max(0, newPos);
				if (lpDistanceToMoveHigh !== 0) this.mem.writeU32(lpDistanceToMoveHigh, 0);
				this.returnStdcall(cpu, rec.position >>> 0, 4);
				return;
			}

			case 'GetFileSize': {
				const hFile = this.readArg(cpu, 0);
				const lpFileSizeHigh = this.readArg(cpu, 1);
				const rec = this.fileHandles.get(hFile);
				if (!rec) {
					this.mem.setLastError(6);
					this.returnStdcall(cpu, INVALID_HANDLE_U32, 2);
					return;
				}
				let size = 0;
				try {
					if (await this.kernel.fs.exists(rec.posixPath)) {
						size = (await this.kernel.fs.stat(rec.posixPath)).size;
					}
				} catch {
					// Ignore
				}
				if (lpFileSizeHigh !== 0) this.mem.writeU32(lpFileSizeHigh, 0);
				this.returnStdcall(cpu, size >>> 0, 2);
				return;
			}

			case 'GetFileAttributesA':
			case 'GetFileAttributesW': {
				const lpFileName = this.readArg(cpu, 0);
				const path = this.readStr(lpFileName, fn === 'GetFileAttributesW');
				const posix = this.kernel.objectManager.windowsToPosix(path);
				try {
					if (await this.kernel.fs.exists(posix)) {
						const st = await this.kernel.fs.stat(posix);
						this.returnStdcall(cpu, st.isDirectory ? 0x10 : 0x80, 1);
						return;
					}
				} catch {
					// Ignore
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, INVALID_HANDLE_U32, 1);
				return;
			}

			case 'DeleteFileA':
			case 'DeleteFileW': {
				const lpFileName = this.readArg(cpu, 0);
				const path = this.readStr(lpFileName, fn === 'DeleteFileW');
				const posix = this.kernel.objectManager.windowsToPosix(path);
				try {
					if (await this.kernel.fs.exists(posix)) {
						await this.kernel.fs.unlink(posix);
						this.returnStdcall(cpu, 1, 1);
						return;
					}
				} catch {
					// Ignore
				}
				this.mem.setLastError(2);
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'FlushFileBuffers': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetHandleCount': {
				const uNumber = this.readArg(cpu, 0);
				this.returnStdcall(cpu, uNumber, 1);
				return;
			}

			case 'GetCommandLineA':
				this.returnStdcall(cpu, this.cmdLineAAddr, 0);
				return;

			case 'GetCommandLineW':
				this.returnStdcall(cpu, this.cmdLineWAddr, 0);
				return;

			case 'GetStartupInfoA':
			case 'GetStartupInfoW': {
				const lpInfo = this.readArg(cpu, 0);
				if (lpInfo !== 0) {
					this.mem.zero(lpInfo, 68);
					this.mem.writeU32(lpInfo + 0, 68); // cb
					this.mem.writeU32(lpInfo + 44, 0x0000_0001); // STARTF_USESHOWWINDOW
					this.mem.writeU16(lpInfo + 48, 1); // SW_SHOWNORMAL
					this.mem.writeU32(lpInfo + 56, this.stdInHandle);
					this.mem.writeU32(lpInfo + 60, this.stdOutHandle);
					this.mem.writeU32(lpInfo + 64, this.stdErrHandle);
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetEnvironmentStrings':
			case 'GetEnvironmentStringsA': {
				let block = '';
				for (const [k, v] of this.env.entries()) {
					block += `${k}=${v}\0`;
				}
				block += '\0';
				const addr = this.mem.heapAlloc(block.length, true);
				for (let i = 0; i < block.length; i++) {
					this.mem.writeU8(addr + i, block.charCodeAt(i) & 0xff);
				}
				this.returnStdcall(cpu, addr, 0);
				return;
			}

			case 'GetEnvironmentStringsW': {
				let block = '';
				for (const [k, v] of this.env.entries()) {
					block += `${k}=${v}\0`;
				}
				block += '\0';
				const addr = this.mem.heapAlloc(block.length * 2, true);
				for (let i = 0; i < block.length; i++) {
					this.mem.writeU16(addr + i * 2, block.charCodeAt(i) & 0xffff);
				}
				this.returnStdcall(cpu, addr, 0);
				return;
			}

			case 'FreeEnvironmentStringsA':
			case 'FreeEnvironmentStringsW': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.mem.heapFree(ptr);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetEnvironmentVariableA':
			case 'GetEnvironmentVariableW': {
				const isWide = fn === 'GetEnvironmentVariableW';
				const lpName = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const nSize = this.readArg(cpu, 2);
				const name = this.readStr(lpName, isWide).toUpperCase();
				const val = this.env.get(name);
				if (val === undefined) {
					this.mem.setLastError(203); // ERROR_ENVVAR_NOT_FOUND
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (lpBuffer !== 0 && nSize > val.length) {
					this.writeStr(lpBuffer, val, isWide, nSize);
					this.returnStdcall(cpu, val.length, 3);
				} else {
					this.returnStdcall(cpu, val.length + 1, 3);
				}
				return;
			}

			case 'SetEnvironmentVariableA':
			case 'SetEnvironmentVariableW': {
				const isWide = fn === 'SetEnvironmentVariableW';
				const lpName = this.readArg(cpu, 0);
				const lpValue = this.readArg(cpu, 1);
				const name = this.readStr(lpName, isWide).toUpperCase();
				if (lpValue === 0) {
					this.env.delete(name);
				} else {
					this.env.set(name, this.readStr(lpValue, isWide));
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetModuleHandleA':
			case 'GetModuleHandleW': {
				const lpName = this.readArg(cpu, 0);
				if (lpName === 0) {
					this.returnStdcall(cpu, this.mainModuleBase, 1);
					return;
				}
				const name = this.readStr(lpName, fn === 'GetModuleHandleW').toLowerCase();
				const found = this.moduleLookup?.findModule?.(name);
				if (found) {
					this.returnStdcall(cpu, found, 1);
					return;
				}
				const norm = name.endsWith('.dll') || name.endsWith('.exe') ? name : `${name}.dll`;
				const handle = this.ensureModuleHandle(norm);
				this.returnStdcall(cpu, handle, 1);
				return;
			}

			case 'GetModuleFileNameA':
			case 'GetModuleFileNameW': {
				const isWide = fn === 'GetModuleFileNameW';
				const hModule = this.readArg(cpu, 0);
				const lpFilename = this.readArg(cpu, 1);
				const nSize = this.readArg(cpu, 2);
				let path = this.mainModulePath;
				if (hModule !== 0 && hModule !== this.mainModuleBase) {
					path = this.moduleLookup?.getModuleFileName?.(hModule)
						?? (this.moduleNamesByHandle.has(hModule)
							? `C:\\Windows\\System32\\${this.moduleNamesByHandle.get(hModule)}`
							: this.mainModulePath);
				}
				const written = lpFilename !== 0 && nSize > 0 ? this.writeStr(lpFilename, path, isWide, nSize) : 0;
				this.returnStdcall(cpu, written, 3);
				return;
			}

			case 'LoadLibraryA':
			case 'LoadLibraryW':
			case 'LoadLibraryExA':
			case 'LoadLibraryExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 3 : 1;
				const lpName = this.readArg(cpu, 0);
				const name = this.readStr(lpName, isWide).toLowerCase();
				if (this.moduleLookup?.loadModule) {
					const loaded = await this.moduleLookup.loadModule(name);
					if (loaded) {
						this.returnStdcall(cpu, loaded, argc);
						return;
					}
				}
				const norm = name.endsWith('.dll') || name.endsWith('.ocx') ? name : `${name}.dll`;
				const handle = this.ensureModuleHandle(norm);
				this.returnStdcall(cpu, handle, argc);
				return;
			}

			case 'FreeLibrary': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetProcAddress': {
				const hModule = this.readArg(cpu, 0);
				const lpProcName = this.readArg(cpu, 1);
				const isOrd = (lpProcName >>> 0) < 0x10000;
				const nameOrOrd = isOrd ? (lpProcName & 0xffff) : this.mem.readCString(lpProcName);
				if (this.moduleLookup?.getProcAddress) {
					const resolved = this.moduleLookup.getProcAddress(hModule, nameOrOrd);
					if (resolved) {
						this.returnStdcall(cpu, resolved, 2);
						return;
					}
				}
				const dllName = this.moduleNamesByHandle.get(hModule) ?? 'kernel32.dll';
				const funcName = isOrd ? `Ordinal#${lpProcName & 0xffff}` : String(nameOrOrd);
				const entry = this.imports.register(dllName, funcName, isOrd ? (lpProcName & 0xffff) : null);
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

			case 'VirtualProtect': {
				// (lpAddress, dwSize, flNewProtect, lpflOldProtect)
				const lpflOldProtect = this.readArg(cpu, 3);
				if (lpflOldProtect !== 0) this.mem.writeU32(lpflOldProtect, 0x04); // PAGE_READWRITE
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'VirtualQuery': {
				const lpAddress = this.readArg(cpu, 0);
				const lpBuffer = this.readArg(cpu, 1);
				const dwLength = this.readArg(cpu, 2);
				if (lpBuffer !== 0 && dwLength >= 28) {
					const base = (lpAddress >>> 0) & ~0xfff;
					this.mem.writeU32(lpBuffer + 0, base); // BaseAddress
					this.mem.writeU32(lpBuffer + 4, base); // AllocationBase
					this.mem.writeU32(lpBuffer + 8, 0x04); // PAGE_READWRITE
					this.mem.writeU32(lpBuffer + 12, 0x10000); // RegionSize
					this.mem.writeU32(lpBuffer + 16, 0x1000); // MEM_COMMIT
					this.mem.writeU32(lpBuffer + 20, 0x04); // Protect
					this.mem.writeU32(lpBuffer + 24, 0x20000); // MEM_PRIVATE
					this.returnStdcall(cpu, 28, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'GetProcessHeap':
				this.returnStdcall(cpu, this.mem.defaultHeapHandle, 0);
				return;

			case 'HeapCreate': {
				const h = this.nextHeapHandle;
				this.nextHeapHandle += 0x1000;
				this.customHeaps.add(h);
				this.returnStdcall(cpu, h, 3);
				return;
			}

			case 'HeapDestroy': {
				const hHeap = this.readArg(cpu, 0);
				this.customHeaps.delete(hHeap);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'HeapAlloc': {
				const dwFlags = this.readArg(cpu, 1);
				const dwBytes = this.readArg(cpu, 2);
				const zeroInit = (dwFlags & 0x0000_0008) !== 0; // HEAP_ZERO_MEMORY
				const addr = this.mem.heapAlloc(dwBytes, zeroInit);
				this.returnStdcall(cpu, addr, 3);
				return;
			}

			case 'HeapReAlloc': {
				const dwFlags = this.readArg(cpu, 1);
				const lpMem = this.readArg(cpu, 2);
				const dwBytes = this.readArg(cpu, 3);
				const zeroInit = (dwFlags & 0x0000_0008) !== 0;
				const oldSize = lpMem !== 0 ? this.mem.heapSize(lpMem) : 0;
				const newAddr = this.mem.heapAlloc(dwBytes, zeroInit);
				if (newAddr !== 0 && lpMem !== 0 && oldSize > 0) {
					const copyLen = Math.min(oldSize, dwBytes);
					this.mem.writeBytes(newAddr, this.mem.readBytes(lpMem, copyLen));
					this.mem.heapFree(lpMem);
				}
				this.returnStdcall(cpu, newAddr, 4);
				return;
			}

			case 'HeapFree': {
				const lpMem = this.readArg(cpu, 2);
				const ok = this.mem.heapFree(lpMem);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'HeapSize': {
				const lpMem = this.readArg(cpu, 2);
				this.returnStdcall(cpu, this.mem.heapSize(lpMem), 3);
				return;
			}

			case 'GlobalAlloc':
			case 'LocalAlloc': {
				const uFlags = this.readArg(cpu, 0);
				const dwBytes = this.readArg(cpu, 1);
				const zeroInit = (uFlags & 0x0040) !== 0; // GMEM_ZEROINIT / LMEM_ZEROINIT
				const addr = this.mem.heapAlloc(Math.max(1, dwBytes), zeroInit);
				this.returnStdcall(cpu, addr, 2);
				return;
			}

			case 'GlobalReAlloc':
			case 'LocalReAlloc': {
				const hMem = this.readArg(cpu, 0);
				const dwBytes = this.readArg(cpu, 1);
				const uFlags = this.readArg(cpu, 2);
				const zeroInit = (uFlags & 0x0040) !== 0;
				const oldSize = hMem !== 0 ? this.mem.heapSize(hMem) : 0;
				const newAddr = this.mem.heapAlloc(Math.max(1, dwBytes), zeroInit);
				if (newAddr !== 0 && hMem !== 0 && oldSize > 0) {
					this.mem.writeBytes(newAddr, this.mem.readBytes(hMem, Math.min(oldSize, dwBytes)));
					this.mem.heapFree(hMem);
				}
				this.returnStdcall(cpu, newAddr, 3);
				return;
			}

			case 'GlobalLock':
			case 'LocalLock':
			case 'GlobalHandle': {
				const hMem = this.readArg(cpu, 0);
				this.returnStdcall(cpu, hMem, 1);
				return;
			}

			case 'GlobalUnlock':
			case 'LocalUnlock': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GlobalFree':
			case 'LocalFree': {
				const hMem = this.readArg(cpu, 0);
				if (hMem !== 0) this.mem.heapFree(hMem);
				this.returnStdcall(cpu, 0, 1); // NULL on success
				return;
			}

			case 'GlobalSize':
			case 'LocalSize': {
				const hMem = this.readArg(cpu, 0);
				this.returnStdcall(cpu, this.mem.heapSize(hMem), 1);
				return;
			}

			case 'GlobalFlags': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetLastError':
				this.returnStdcall(cpu, this.mem.getLastError(), 0);
				return;

			case 'SetLastError': {
				this.mem.setLastError(this.readArg(cpu, 0));
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetTickCount': {
				this.returnStdcall(cpu, (Date.now() - this.startTimeMs) >>> 0, 0);
				return;
			}

			case 'QueryPerformanceCounter': {
				const lpPerf = this.readArg(cpu, 0);
				if (lpPerf !== 0) {
					const us = BigInt(Date.now() - this.startTimeMs) * 1000n;
					this.mem.writeU32(lpPerf + 0, Number(us & 0xffff_ffffn));
					this.mem.writeU32(lpPerf + 4, Number((us >> 32n) & 0xffff_ffffn));
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'QueryPerformanceFrequency': {
				const lpFreq = this.readArg(cpu, 0);
				if (lpFreq !== 0) {
					this.mem.writeU32(lpFreq + 0, 1_000_000);
					this.mem.writeU32(lpFreq + 4, 0);
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetSystemTime':
			case 'GetLocalTime': {
				const lpSysTime = this.readArg(cpu, 0);
				if (lpSysTime !== 0) {
					const d = new Date();
					const utc = fn === 'GetSystemTime';
					this.mem.writeU16(lpSysTime + 0, utc ? d.getUTCFullYear() : d.getFullYear());
					this.mem.writeU16(lpSysTime + 2, (utc ? d.getUTCMonth() : d.getMonth()) + 1);
					this.mem.writeU16(lpSysTime + 4, utc ? d.getUTCDay() : d.getDay());
					this.mem.writeU16(lpSysTime + 6, utc ? d.getUTCDate() : d.getDate());
					this.mem.writeU16(lpSysTime + 8, utc ? d.getUTCHours() : d.getHours());
					this.mem.writeU16(lpSysTime + 10, utc ? d.getUTCMinutes() : d.getMinutes());
					this.mem.writeU16(lpSysTime + 12, utc ? d.getUTCSeconds() : d.getSeconds());
					this.mem.writeU16(lpSysTime + 14, utc ? d.getUTCMilliseconds() : d.getMilliseconds());
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetSystemTimeAsFileTime': {
				const lpFt = this.readArg(cpu, 0);
				if (lpFt !== 0) {
					// 100-ns intervals since 1601-01-01
					const ft = (BigInt(Date.now()) + 11644473600000n) * 10000n;
					this.mem.writeU32(lpFt + 0, Number(ft & 0xffff_ffffn));
					this.mem.writeU32(lpFt + 4, Number((ft >> 32n) & 0xffff_ffffn));
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'GetTimeZoneInformation': {
				const lpTzi = this.readArg(cpu, 0);
				if (lpTzi !== 0) {
					this.mem.zero(lpTzi, 172);
					this.mem.writeU32(lpTzi, new Date().getTimezoneOffset() >>> 0);
				}
				this.returnStdcall(cpu, 0, 1); // TIME_ZONE_ID_UNKNOWN
				return;
			}

			case 'GetVersion': {
				// Windows 2000 / NT 5.0 compatible (or 10.0)
				const ver = (26100 << 16) | (0 << 8) | 10;
				this.returnStdcall(cpu, ver, 0);
				return;
			}

			case 'GetVersionExA':
			case 'GetVersionExW': {
				const isWide = fn === 'GetVersionExW';
				const lpInfo = this.readArg(cpu, 0);
				if (lpInfo !== 0) {
					const cbSize = this.mem.readU32(lpInfo);
					if (cbSize >= 20) {
						this.mem.writeU32(lpInfo + 4, 5); // dwMajorVersion (Win2k/XP compatible)
						this.mem.writeU32(lpInfo + 8, 0); // dwMinorVersion
						this.mem.writeU32(lpInfo + 12, 2195); // dwBuildNumber
						this.mem.writeU32(lpInfo + 16, 2); // VER_PLATFORM_WIN32_NT
						if (isWide && cbSize >= 276) {
							this.mem.writeWString(lpInfo + 20, '', 128);
						} else if (!isWide && cbSize >= 148) {
							this.mem.writeCString(lpInfo + 20, '', 128);
						}
					}
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetACP':
				this.returnStdcall(cpu, 1252, 0);
				return;

			case 'GetOEMCP':
				this.returnStdcall(cpu, 437, 0);
				return;

			case 'IsValidCodePage':
				this.returnStdcall(cpu, 1, 1);
				return;

			case 'GetCPInfo': {
				const lpCPInfo = this.readArg(cpu, 1);
				if (lpCPInfo !== 0) {
					this.mem.zero(lpCPInfo, 20);
					this.mem.writeU32(lpCPInfo + 0, 1); // MaxCharSize = 1
					this.mem.writeU8(lpCPInfo + 4, 0x3f); // DefaultChar = '?'
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'MultiByteToWideChar': {
				// (CodePage, dwFlags, lpMultiByteStr, cbMultiByte, lpWideCharStr, cchWideChar)
				const lpMb = this.readArg(cpu, 2);
				const cbMb = this.readArg(cpu, 3) | 0;
				const lpWc = this.readArg(cpu, 4);
				const cchWc = this.readArg(cpu, 5) | 0;
				if (lpMb === 0) {
					this.returnStdcall(cpu, 0, 6);
					return;
				}
				let s: string;
				let includeNull = false;
				if (cbMb < 0) {
					s = this.mem.readCString(lpMb);
					includeNull = true;
				} else {
					const bytes = this.mem.readBytes(lpMb, cbMb);
					s = '';
					for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
				}
				const needed = s.length + (includeNull ? 1 : 0);
				if (cchWc === 0 || lpWc === 0) {
					this.returnStdcall(cpu, needed, 6);
					return;
				}
				const writeLen = Math.min(s.length, cchWc);
				for (let i = 0; i < writeLen; i++) {
					this.mem.writeU16(lpWc + i * 2, s.charCodeAt(i) & 0xffff);
				}
				if (includeNull && writeLen < cchWc) {
					this.mem.writeU16(lpWc + writeLen * 2, 0);
					this.returnStdcall(cpu, writeLen + 1, 6);
				} else {
					this.returnStdcall(cpu, writeLen, 6);
				}
				return;
			}

			case 'WideCharToMultiByte': {
				// (CodePage, dwFlags, lpWideCharStr, cchWideChar, lpMultiByteStr, cbMultiByte, lpDefaultChar, lpUsedDefaultChar)
				const lpWc = this.readArg(cpu, 2);
				const cchWc = this.readArg(cpu, 3) | 0;
				const lpMb = this.readArg(cpu, 4);
				const cbMb = this.readArg(cpu, 5) | 0;
				const lpUsedDef = this.readArg(cpu, 7);
				if (lpUsedDef !== 0) this.mem.writeU32(lpUsedDef, 0);
				if (lpWc === 0) {
					this.returnStdcall(cpu, 0, 8);
					return;
				}
				let s: string;
				let includeNull = false;
				if (cchWc < 0) {
					s = this.mem.readWString(lpWc);
					includeNull = true;
				} else {
					s = '';
					for (let i = 0; i < cchWc; i++) {
						s += String.fromCharCode(this.mem.readU16(lpWc + i * 2));
					}
				}
				const needed = s.length + (includeNull ? 1 : 0);
				if (cbMb === 0 || lpMb === 0) {
					this.returnStdcall(cpu, needed, 8);
					return;
				}
				const writeLen = Math.min(s.length, cbMb);
				for (let i = 0; i < writeLen; i++) {
					const ch = s.charCodeAt(i);
					this.mem.writeU8(lpMb + i, ch < 256 ? ch : 0x3f);
				}
				if (includeNull && writeLen < cbMb) {
					this.mem.writeU8(lpMb + writeLen, 0);
					this.returnStdcall(cpu, writeLen + 1, 8);
				} else {
					this.returnStdcall(cpu, writeLen, 8);
				}
				return;
			}

			case 'LCMapStringA':
			case 'LCMapStringW': {
				// (Locale, dwMapFlags, lpSrcStr, cchSrc, lpDestStr, cchDest)
				const isWide = fn === 'LCMapStringW';
				const dwMapFlags = this.readArg(cpu, 1);
				const lpSrc = this.readArg(cpu, 2);
				const cchSrc = this.readArg(cpu, 3) | 0;
				const lpDst = this.readArg(cpu, 4);
				const cchDst = this.readArg(cpu, 5) | 0;
				let s = cchSrc < 0
					? this.readStr(lpSrc, isWide)
					: this.readStr(lpSrc, isWide, cchSrc).slice(0, cchSrc);
				if (dwMapFlags & 0x0100) s = s.toLowerCase(); // LCMAP_LOWERCASE
				if (dwMapFlags & 0x0200) s = s.toUpperCase(); // LCMAP_UPPERCASE
				const needed = s.length + (cchSrc < 0 ? 1 : 0);
				if (cchDst === 0 || lpDst === 0) {
					this.returnStdcall(cpu, needed, 6);
					return;
				}
				this.writeStr(lpDst, s, isWide, cchDst);
				this.returnStdcall(cpu, Math.min(needed, cchDst), 6);
				return;
			}

			case 'GetStringTypeA':
			case 'GetStringTypeW':
			case 'GetStringTypeExA':
			case 'GetStringTypeExW': {
				const isWide = fn.endsWith('W');
				const isA = fn === 'GetStringTypeA';
				const isEx = fn.includes('Ex');
				// GetStringTypeW(dwInfoType, lpSrcStr, cchSrc, lpCharType) -> 4 args
				// GetStringTypeA / ExA / ExW(Locale, dwInfoType, lpSrcStr, cchSrc, lpCharType) -> 5 args
				const argc = (isA || isEx) ? 5 : 4;
				const base = argc === 5 ? 1 : 0;
				const lpSrc = this.readArg(cpu, base + 1);
				const cchSrc = this.readArg(cpu, base + 2) | 0;
				const lpCharType = this.readArg(cpu, base + 3);
				const s = cchSrc < 0 ? this.readStr(lpSrc, isWide) : this.readStr(lpSrc, isWide, cchSrc).slice(0, cchSrc);
				if (lpCharType !== 0) {
					for (let i = 0; i < s.length; i++) {
						const ch = s.charCodeAt(i);
						let mask = 0;
						if (ch >= 0x41 && ch <= 0x5a) mask |= 0x0001 | 0x0100; // C1_UPPER | C1_ALPHA
						if (ch >= 0x61 && ch <= 0x7a) mask |= 0x0002 | 0x0100; // C1_LOWER | C1_ALPHA
						if (ch >= 0x30 && ch <= 0x39) mask |= 0x0004 | 0x0080; // C1_DIGIT | C1_XDIGIT
						if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) mask |= 0x0008; // C1_SPACE
						if (ch < 0x20 || ch === 0x7f) mask |= 0x0020; // C1_CNTRL
						if (ch === 0x20 || ch === 0x09) mask |= 0x0040; // C1_BLANK
						if ((ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66)) mask |= 0x0080; // C1_XDIGIT
						this.mem.writeU16(lpCharType + i * 2, mask);
					}
				}
				this.returnStdcall(cpu, 1, argc);
				return;
			}

			case 'GetLocaleInfoA':
			case 'GetLocaleInfoW': {
				const isWide = fn === 'GetLocaleInfoW';
				const lcType = this.readArg(cpu, 1) & 0xffff;
				const lpLCData = this.readArg(cpu, 2);
				const cchData = this.readArg(cpu, 3) | 0;
				let val = '';
				if (lcType === 0x000e) val = '.'; // LOCALE_SDECIMAL
				else if (lcType === 0x000f) val = ','; // LOCALE_STHOUSAND
				else if (lcType === 0x0010) val = '3;0'; // LOCALE_SGROUPING
				else if (lcType === 0x0014) val = '$'; // LOCALE_SCURRENCY
				else if (lcType === 0x001d) val = '/'; // LOCALE_SDATE
				else if (lcType === 0x001e) val = ':'; // LOCALE_STIME
				else if (lcType === 0x001f) val = 'M/d/yyyy'; // LOCALE_SSHORTDATE
				else if (lcType === 0x1004) val = '1252'; // LOCALE_IDEFAULTANSICODEPAGE
				else val = 'en-US';
				if (cchData === 0 || lpLCData === 0) {
					this.returnStdcall(cpu, val.length + 1, 4);
					return;
				}
				const written = this.writeStr(lpLCData, val, isWide, cchData);
				this.returnStdcall(cpu, written + 1, 4);
				return;
			}

			case 'GetThreadLocale':
			case 'GetUserDefaultLCID':
			case 'GetSystemDefaultLCID': {
				this.returnStdcall(cpu, 0x0409, 0); // en-US
				return;
			}

			case 'InitializeCriticalSection':
			case 'EnterCriticalSection':
			case 'LeaveCriticalSection':
			case 'DeleteCriticalSection': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'InitializeCriticalSectionAndSpinCount': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'TryEnterCriticalSection': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'TlsAlloc': {
				const idx = this.nextTlsIndex++;
				this.tlsSlots.set(idx, 0);
				this.returnStdcall(cpu, idx, 0);
				return;
			}

			case 'TlsGetValue': {
				const idx = this.readArg(cpu, 0);
				const curThread = this.threads.getCurrentThread();
				this.mem.setLastError(0);
				this.threads.setThreadLastError(curThread.tid, 0);
				const val = curThread.tls.has(idx) ? (curThread.tls.get(idx) ?? 0) : (this.tlsSlots.get(idx) ?? 0);
				this.returnStdcall(cpu, val, 1);
				return;
			}

			case 'TlsSetValue': {
				const idx = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1);
				const curThread = this.threads.getCurrentThread();
				curThread.tls.set(idx, val);
				if (curThread.tid === this.threads.mainTid) {
					this.tlsSlots.set(idx, val);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'TlsFree': {
				const idx = this.readArg(cpu, 0);
				this.tlsSlots.delete(idx);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'InterlockedIncrement': {
				const ptr = this.readArg(cpu, 0);
				const next = ((this.mem.readI32(ptr) + 1) | 0) >>> 0;
				this.mem.writeU32(ptr, next);
				this.returnStdcall(cpu, next, 1);
				return;
			}

			case 'InterlockedDecrement': {
				const ptr = this.readArg(cpu, 0);
				const next = ((this.mem.readI32(ptr) - 1) | 0) >>> 0;
				this.mem.writeU32(ptr, next);
				this.returnStdcall(cpu, next, 1);
				return;
			}

			case 'InterlockedExchange': {
				const ptr = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1);
				const prev = this.mem.readU32(ptr);
				this.mem.writeU32(ptr, val);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'InterlockedCompareExchange': {
				const ptr = this.readArg(cpu, 0);
				const exch = this.readArg(cpu, 1);
				const comp = this.readArg(cpu, 2);
				const prev = this.mem.readU32(ptr);
				if (prev === comp) this.mem.writeU32(ptr, exch);
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			case 'GetCurrentThreadId':
				this.returnStdcall(cpu, this.threads.getCurrentTid(), 0);
				return;

			case 'GetCurrentProcessId':
				this.returnStdcall(cpu, this.pid, 0);
				return;

			case 'GetCurrentProcess':
				this.returnStdcall(cpu, 0xffff_ffff, 0);
				return;

			case 'GetCurrentThread':
				this.returnStdcall(cpu, 0xffff_fffe, 0);
				return;

			case 'GetPrivateProfileIntA':
			case 'GetPrivateProfileIntW': {
				const isWide = fn === 'GetPrivateProfileIntW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const nDefault = this.readArg(cpu, 2) | 0;
				const file = this.readStr(this.readArg(cpu, 3), isWide).toLowerCase() || 'win.ini';
				const raw = this.iniStore.get(file)?.get(sec)?.get(key);
				const val = raw !== undefined ? (parseInt(raw, 10) || 0) : nDefault;
				this.returnStdcall(cpu, val >>> 0, 4);
				return;
			}

			case 'GetPrivateProfileStringA':
			case 'GetPrivateProfileStringW': {
				const isWide = fn === 'GetPrivateProfileStringW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const defVal = this.readStr(this.readArg(cpu, 2), isWide);
				const lpRet = this.readArg(cpu, 3);
				const nSize = this.readArg(cpu, 4);
				const file = this.readStr(this.readArg(cpu, 5), isWide).toLowerCase() || 'win.ini';
				const val = this.iniStore.get(file)?.get(sec)?.get(key) ?? defVal;
				const written = lpRet !== 0 && nSize > 0 ? this.writeStr(lpRet, val, isWide, nSize) : 0;
				this.returnStdcall(cpu, written, 6);
				return;
			}

			case 'WritePrivateProfileStringA':
			case 'WritePrivateProfileStringW': {
				const isWide = fn === 'WritePrivateProfileStringW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const lpVal = this.readArg(cpu, 2);
				const file = this.readStr(this.readArg(cpu, 3), isWide).toLowerCase() || 'win.ini';
				let fMap = this.iniStore.get(file);
				if (!fMap) {
					fMap = new Map();
					this.iniStore.set(file, fMap);
				}
				let sMap = fMap.get(sec);
				if (!sMap) {
					sMap = new Map();
					fMap.set(sec, sMap);
				}
				if (lpVal === 0) sMap.delete(key);
				else sMap.set(key, this.readStr(lpVal, isWide));
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetProfileIntA':
			case 'GetProfileIntW': {
				const isWide = fn === 'GetProfileIntW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const nDefault = this.readArg(cpu, 2) | 0;
				const raw = this.iniStore.get('win.ini')?.get(sec)?.get(key);
				const val = raw !== undefined ? (parseInt(raw, 10) || 0) : nDefault;
				this.returnStdcall(cpu, val >>> 0, 3);
				return;
			}

			case 'GetProfileStringA':
			case 'GetProfileStringW': {
				const isWide = fn === 'GetProfileStringW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const defVal = this.readStr(this.readArg(cpu, 2), isWide);
				const lpRet = this.readArg(cpu, 3);
				const nSize = this.readArg(cpu, 4);
				const val = this.iniStore.get('win.ini')?.get(sec)?.get(key) ?? defVal;
				const written = lpRet !== 0 && nSize > 0 ? this.writeStr(lpRet, val, isWide, nSize) : 0;
				this.returnStdcall(cpu, written, 5);
				return;
			}

			case 'WriteProfileStringA':
			case 'WriteProfileStringW': {
				const isWide = fn === 'WriteProfileStringW';
				const sec = this.readStr(this.readArg(cpu, 0), isWide).toLowerCase();
				const key = this.readStr(this.readArg(cpu, 1), isWide).toLowerCase();
				const lpVal = this.readArg(cpu, 2);
				let fMap = this.iniStore.get('win.ini');
				if (!fMap) {
					fMap = new Map();
					this.iniStore.set('win.ini', fMap);
				}
				let sMap = fMap.get(sec);
				if (!sMap) {
					sMap = new Map();
					fMap.set(sec, sMap);
				}
				if (lpVal === 0) sMap.delete(key);
				else sMap.set(key, this.readStr(lpVal, isWide));
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'lstrlenA':
			case 'lstrlenW': {
				const lpStr = this.readArg(cpu, 0);
				const len = lpStr === 0 ? 0 : this.readStr(lpStr, fn === 'lstrlenW').length;
				this.returnStdcall(cpu, len, 1);
				return;
			}

			case 'lstrcpyA':
			case 'lstrcpyW': {
				const isWide = fn === 'lstrcpyW';
				const lpDst = this.readArg(cpu, 0);
				const lpSrc = this.readArg(cpu, 1);
				this.writeStr(lpDst, this.readStr(lpSrc, isWide), isWide);
				this.returnStdcall(cpu, lpDst, 2);
				return;
			}

			case 'lstrcpynA':
			case 'lstrcpynW': {
				const isWide = fn === 'lstrcpynW';
				const lpDst = this.readArg(cpu, 0);
				const lpSrc = this.readArg(cpu, 1);
				const maxChars = this.readArg(cpu, 2);
				if (lpDst !== 0 && maxChars > 0) {
					this.writeStr(lpDst, this.readStr(lpSrc, isWide), isWide, maxChars);
				}
				this.returnStdcall(cpu, lpDst, 3);
				return;
			}

			case 'lstrcatA':
			case 'lstrcatW': {
				const isWide = fn === 'lstrcatW';
				const lpDst = this.readArg(cpu, 0);
				const lpSrc = this.readArg(cpu, 1);
				const combined = this.readStr(lpDst, isWide) + this.readStr(lpSrc, isWide);
				this.writeStr(lpDst, combined, isWide);
				this.returnStdcall(cpu, lpDst, 2);
				return;
			}

			case 'lstrcmpA':
			case 'lstrcmpW':
			case 'lstrcmpiA':
			case 'lstrcmpiW': {
				const isWide = fn.endsWith('W');
				const ci = fn.includes('i');
				let a = this.readStr(this.readArg(cpu, 0), isWide);
				let b = this.readStr(this.readArg(cpu, 1), isWide);
				if (ci) {
					a = a.toLowerCase();
					b = b.toLowerCase();
				}
				const cmp = a < b ? -1 : a > b ? 1 : 0;
				this.returnStdcall(cpu, cmp >>> 0, 2);
				return;
			}

			case 'FindResourceA':
			case 'FindResourceW':
			case 'FindResourceExA':
			case 'FindResourceExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 4 : 3;
				const hModule = this.readArg(cpu, 0) || this.mainModuleBase;
				const nameArg = isEx ? this.readArg(cpu, 2) : this.readArg(cpu, 1);
				const typeArg = isEx ? this.readArg(cpu, 1) : this.readArg(cpu, 2);
				const name = this.readResIdOrName(nameArg, isWide);
				const type = this.readResIdOrName(typeArg, isWide);
				const found = this.moduleLookup?.findResource?.(hModule, type, name);
				if (!found) {
					this.mem.setLastError(1813); // ERROR_RESOURCE_TYPE_NOT_FOUND
					this.returnStdcall(cpu, 0, argc);
					return;
				}
				const handle = this.nextResourceHandle;
				this.nextResourceHandle += 4;
				this.resources.set(handle, {
					handle,
					data: found.data,
					guestAddr: found.guestAddr ?? 0,
				});
				this.returnStdcall(cpu, handle, argc);
				return;
			}

			case 'LoadResource': {
				const hResInfo = this.readArg(cpu, 1);
				this.returnStdcall(cpu, this.resources.has(hResInfo) ? hResInfo : 0, 2);
				return;
			}

			case 'LockResource': {
				const hResData = this.readArg(cpu, 0);
				const rec = this.resources.get(hResData);
				if (!rec) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				if (rec.guestAddr === 0 && rec.data.length > 0) {
					rec.guestAddr = this.mem.heapAlloc(rec.data.length, false);
					this.mem.writeBytes(rec.guestAddr, rec.data);
				}
				this.returnStdcall(cpu, rec.guestAddr, 1);
				return;
			}

			case 'SizeofResource': {
				const hResInfo = this.readArg(cpu, 1);
				const rec = this.resources.get(hResInfo);
				this.returnStdcall(cpu, rec ? rec.data.length : 0, 2);
				return;
			}

			case 'SetUnhandledExceptionFilter': {
				const prev = this.unhandledExceptionFilter;
				this.unhandledExceptionFilter = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'UnhandledExceptionFilter': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'IsProcessorFeaturePresent': {
				const feat = this.readArg(cpu, 0);
				// PF_FLOATING_POINT_PRECISION_ERRATA(0)=0, PF_MMX(3)=1, PF_XMMI(6)=1, PF_RDTSC(8)=1
				const supported = feat === 3 || feat === 6 || feat === 8 || feat === 10;
				this.returnStdcall(cpu, supported ? 1 : 0, 1);
				return;
			}

			case 'IsDebuggerPresent':
				this.returnStdcall(cpu, 0, 0);
				return;

			case 'OutputDebugStringA':
			case 'OutputDebugStringW': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Sleep': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'Beep': {
				const freq = this.readArg(cpu, 0);
				const dur = this.readArg(cpu, 1);
				this.audio.playTone(freq || 750, dur || 100);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'MulDiv': {
				const nNumber = this.readArg(cpu, 0) | 0;
				const nNumerator = this.readArg(cpu, 1) | 0;
				const nDenominator = this.readArg(cpu, 2) | 0;
				if (nDenominator === 0) {
					this.returnStdcall(cpu, 0xffff_ffff, 3);
					return;
				}
				const res = Math.round((nNumber * nNumerator) / nDenominator) | 0;
				this.returnStdcall(cpu, res >>> 0, 3);
				return;
			}

			case 'GetCurrentDirectoryA':
			case 'GetCurrentDirectoryW': {
				const isWide = fn === 'GetCurrentDirectoryW';
				const nBufLen = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				if (lpBuf !== 0 && nBufLen > this.currentDir.length) {
					this.writeStr(lpBuf, this.currentDir, isWide, nBufLen);
					this.returnStdcall(cpu, this.currentDir.length, 2);
				} else {
					this.returnStdcall(cpu, this.currentDir.length + 1, 2);
				}
				return;
			}

			case 'SetCurrentDirectoryA':
			case 'SetCurrentDirectoryW': {
				this.currentDir = this.readStr(this.readArg(cpu, 0), fn === 'SetCurrentDirectoryW') || 'C:\\';
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetWindowsDirectoryA':
			case 'GetWindowsDirectoryW': {
				const isWide = fn === 'GetWindowsDirectoryW';
				const lpBuf = this.readArg(cpu, 0);
				const uSize = this.readArg(cpu, 1);
				const val = 'C:\\Windows';
				const written = lpBuf !== 0 && uSize > 0 ? this.writeStr(lpBuf, val, isWide, uSize) : val.length + 1;
				this.returnStdcall(cpu, written, 2);
				return;
			}

			case 'GetSystemDirectoryA':
			case 'GetSystemDirectoryW': {
				const isWide = fn === 'GetSystemDirectoryW';
				const lpBuf = this.readArg(cpu, 0);
				const uSize = this.readArg(cpu, 1);
				const val = 'C:\\Windows\\System32';
				const written = lpBuf !== 0 && uSize > 0 ? this.writeStr(lpBuf, val, isWide, uSize) : val.length + 1;
				this.returnStdcall(cpu, written, 2);
				return;
			}

			case 'GetTempPathA':
			case 'GetTempPathW': {
				const isWide = fn === 'GetTempPathW';
				const nBufLen = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				const val = 'C:\\Users\\user\\Temp\\';
				const written = lpBuf !== 0 && nBufLen > 0 ? this.writeStr(lpBuf, val, isWide, nBufLen) : val.length + 1;
				this.returnStdcall(cpu, written, 2);
				return;
			}

			case 'FormatMessageA':
			case 'FormatMessageW': {
				const isWide = fn === 'FormatMessageW';
				const lpBuffer = this.readArg(cpu, 4);
				const nSize = this.readArg(cpu, 5);
				const msg = 'OK';
				const written = lpBuffer !== 0 && nSize > 0 ? this.writeStr(lpBuffer, msg, isWide, nSize) : 0;
				this.returnStdcall(cpu, written, 7);
				return;
			}

			case 'RtlZeroMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				if (dst !== 0 && len > 0) this.mem.zero(dst, len);
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RtlMoveMemory': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && len > 0) {
					this.mem.writeBytes(dst, this.mem.readBytes(src, len));
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RtlFillMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				const fill = this.readArg(cpu, 2) & 0xff;
				if (dst !== 0 && len > 0) {
					const buf = new Uint8Array(len);
					buf.fill(fill);
					this.mem.writeBytes(dst, buf);
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'CreateThread': {
				const dwStackSize = this.readArg(cpu, 1);
				const lpStartAddress = this.readArg(cpu, 2);
				const lpParameter = this.readArg(cpu, 3);
				const dwCreationFlags = this.readArg(cpu, 4);
				const lpThreadId = this.readArg(cpu, 5);
				const thread = this.threads.createThread(lpStartAddress, lpParameter, dwStackSize, dwCreationFlags);
				if (lpThreadId !== 0) {
					this.mem.writeU32(lpThreadId, thread.tid);
				}
				this.returnStdcall(cpu, thread.handle, 6);
				return;
			}

			case 'ExitThread': {
				const dwExitCode = this.readArg(cpu, 0);
				const curTid = this.threads.getCurrentTid();
				this.threads.exitThread(curTid, dwExitCode);
				if (curTid === this.threads.mainTid) {
					this.exitCode = dwExitCode >>> 0;
					this.exited = true;
				}
				cpu.eax = dwExitCode >>> 0;
				cpu.halted = true;
				return;
			}

			case 'GetExitCodeThread': {
				const hThread = this.readArg(cpu, 0);
				const lpExitCode = this.readArg(cpu, 1);
				const res = this.threads.getExitCodeThread(hThread);
				if (res.ok && lpExitCode !== 0) {
					this.mem.writeU32(lpExitCode, res.exitCode);
				}
				this.returnStdcall(cpu, res.ok ? 1 : 0, 2);
				return;
			}

			case 'ResumeThread': {
				const hThread = this.readArg(cpu, 0);
				const prev = this.threads.resumeThread(hThread);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'CreateEventA':
			case 'CreateEventW': {
				const bManualReset = this.readArg(cpu, 1) !== 0;
				const bInitialState = this.readArg(cpu, 2) !== 0;
				const lpName = this.readArg(cpu, 3);
				const name = lpName !== 0 ? this.readStr(lpName, fn === 'CreateEventW') : null;
				const h = this.threads.createEvent(bManualReset, bInitialState, name);
				this.returnStdcall(cpu, h, 4);
				return;
			}

			case 'CreateMutexA':
			case 'CreateMutexW': {
				const bInitialOwner = this.readArg(cpu, 1) !== 0;
				const lpName = this.readArg(cpu, 2);
				const name = lpName !== 0 ? this.readStr(lpName, fn === 'CreateMutexW') : null;
				const h = this.threads.createMutex(bInitialOwner, name, this.threads.getCurrentTid());
				this.returnStdcall(cpu, h, 3);
				return;
			}

			case 'SetEvent': {
				const hEvent = this.readArg(cpu, 0);
				const ok = this.threads.setEvent(hEvent);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'ResetEvent': {
				const hEvent = this.readArg(cpu, 0);
				const ok = this.threads.resetEvent(hEvent);
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'ReleaseMutex': {
				const hMutex = this.readArg(cpu, 0);
				const ok = this.threads.releaseMutex(hMutex, this.threads.getCurrentTid());
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'WaitForSingleObject': {
				const hHandle = this.readArg(cpu, 0);
				const dwMilliseconds = this.readArg(cpu, 1);
				const waitRes = await this.threads.waitForSingleObject(
					hHandle,
					dwMilliseconds,
					this.threads.getCurrentTid(),
				);
				this.returnStdcall(cpu, waitRes, 2);
				return;
			}

			case 'GetConsoleMode': {
				const lpMode = this.readArg(cpu, 1);
				if (lpMode !== 0) this.mem.writeU32(lpMode, 0x0003);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'SetConsoleMode': {
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'WriteConsoleA':
			case 'WriteConsoleW': {
				const isWide = fn === 'WriteConsoleW';
				const lpBuf = this.readArg(cpu, 1);
				const nChars = this.readArg(cpu, 2);
				const lpWritten = this.readArg(cpu, 3);
				const s = this.readStr(lpBuf, isWide, nChars).slice(0, nChars);
				this.writeStdout(s);
				if (lpWritten !== 0) this.mem.writeU32(lpWritten, s.length);
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'SetConsoleTitleA':
			case 'SetConsoleTitleW': {
				this.returnStdcall(cpu, 1, 1);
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

	// =========================================================================
	// user32.dll
	// =========================================================================
	private async dispatchUser32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'RegisterClassA':
			case 'RegisterClassW': {
				const isWide = fn === 'RegisterClassW';
				const lpWndClass = this.readArg(cpu, 0);
				const style = this.mem.readU32(lpWndClass + 0);
				const wndProc = this.mem.readU32(lpWndClass + 4);
				const cbClsExtra = this.mem.readI32(lpWndClass + 8);
				const cbWndExtra = this.mem.readI32(lpWndClass + 12);
				const hIcon = this.mem.readU32(lpWndClass + 20);
				const hCursor = this.mem.readU32(lpWndClass + 24);
				const hBrush = this.mem.readU32(lpWndClass + 28);
				const lpszMenuName = this.mem.readU32(lpWndClass + 32);
				const lpszClassName = this.mem.readU32(lpWndClass + 36);
				const className = this.readStr(lpszClassName, isWide);
				const key = className.toLowerCase();
				this.windowClasses.set(key, {
					className,
					wndProc,
					style,
					hBrush,
					hIcon,
					hCursor,
					menuName: lpszMenuName ? this.readResIdOrName(lpszMenuName, isWide) : 0,
					cbClsExtra,
					cbWndExtra,
					isStandardControl: STANDARD_WIN32_CONTROL_CLASSES.has(key),
				});
				this.returnStdcall(cpu, 0xc001, 1);
				return;
			}

			case 'RegisterClassExA':
			case 'RegisterClassExW': {
				const isWide = fn === 'RegisterClassExW';
				const lpWndClassEx = this.readArg(cpu, 0);
				const style = this.mem.readU32(lpWndClassEx + 4);
				const wndProc = this.mem.readU32(lpWndClassEx + 8);
				const cbClsExtra = this.mem.readI32(lpWndClassEx + 12);
				const cbWndExtra = this.mem.readI32(lpWndClassEx + 16);
				const hIcon = this.mem.readU32(lpWndClassEx + 24);
				const hCursor = this.mem.readU32(lpWndClassEx + 28);
				const hBrush = this.mem.readU32(lpWndClassEx + 32);
				const lpszMenuName = this.mem.readU32(lpWndClassEx + 36);
				const lpszClassName = this.mem.readU32(lpWndClassEx + 40);
				const className = this.readStr(lpszClassName, isWide);
				const key = className.toLowerCase();
				this.windowClasses.set(key, {
					className,
					wndProc,
					style,
					hBrush,
					hIcon,
					hCursor,
					menuName: lpszMenuName ? this.readResIdOrName(lpszMenuName, isWide) : 0,
					cbClsExtra,
					cbWndExtra,
					isStandardControl: STANDARD_WIN32_CONTROL_CLASSES.has(key),
				});
				this.returnStdcall(cpu, 0xc002, 1);
				return;
			}

			case 'UnregisterClassA':
			case 'UnregisterClassW': {
				const lpClass = this.readArg(cpu, 0);
				const name = this.readStr(lpClass, fn === 'UnregisterClassW').toLowerCase();
				this.windowClasses.delete(name);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'CreateWindowExA':
			case 'CreateWindowExW': {
				const isWide = fn === 'CreateWindowExW';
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

				const className = lpClassName !== 0 ? this.readStr(lpClassName, isWide) : 'Window';
				const text = lpWindowName !== 0 ? this.readStr(lpWindowName, isWide) : '';
				const cls = this.windowClasses.get(className.toLowerCase());

				const CW_USEDEFAULT = -2147483648;
				const x = rawX === CW_USEDEFAULT ? 64 : rawX;
				const y = rawY === CW_USEDEFAULT ? 64 : rawY;
				const width = Math.max(1, rawW === CW_USEDEFAULT || rawW <= 0 ? 320 : rawW);
				const height = Math.max(1, rawH === CW_USEDEFAULT || rawH <= 0 ? 240 : rawH);
				const isChild = (style & WS_CHILD) !== 0;

				const hwnd = this.nextHwnd;
				this.nextHwnd += 4;

				let bgColor = 0x00ff_ffff;
				if (cls && cls.hBrush) {
					const brushObj = this.gdi.getObject(cls.hBrush);
					if (brushObj && brushObj.kind === 'brush' && brushObj.colorRef >= 0) {
						bgColor = brushObj.colorRef;
					}
				}
				const surface = createSurface(width, height, bgColor);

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
					framebuffer: surface.rgba,
					surface,
					dirty: true,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
				};

				this.windows.set(hwnd, win);
				if (!isChild) {
					this.activeHwnd = hwnd;
					this.focusHwnd = hwnd;
				}
				this.emitWindowTree();
				this.returnStdcall(cpu, hwnd, 12);
				return;
			}

			case 'DestroyWindow': {
				const hwnd = this.readArg(cpu, 0);
				const existed = this.windows.delete(hwnd);
				if (this.captureHwnd === hwnd) this.captureHwnd = 0;
				if (this.focusHwnd === hwnd) this.focusHwnd = 0;
				if (this.activeHwnd === hwnd) this.activeHwnd = 0;
				if (existed) this.emitWindowTree();
				this.returnStdcall(cpu, existed ? 1 : 0, 1);
				return;
			}

			case 'ShowWindow': {
				const hwnd = this.readArg(cpu, 0);
				const nCmdShow = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					const wasVisible = win.visible;
					win.visible = nCmdShow !== 0;
					if (nCmdShow === 6 || nCmdShow === 2) win.style |= WS_MINIMIZE;
					else win.style &= ~WS_MINIMIZE;
					if (nCmdShow === 3) win.style |= WS_MAXIMIZE;
					else win.style &= ~WS_MAXIMIZE;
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

			case 'IsWindow': {
				this.returnStdcall(cpu, this.windows.has(this.readArg(cpu, 0)) ? 1 : 0, 1);
				return;
			}

			case 'IsWindowVisible': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win?.visible ? 1 : 0, 1);
				return;
			}

			case 'IsWindowEnabled': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win?.enabled ? 1 : 0, 1);
				return;
			}

			case 'IsIconic': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win && (win.style & WS_MINIMIZE) !== 0 ? 1 : 0, 1);
				return;
			}

			case 'IsZoomed': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win && (win.style & WS_MAXIMIZE) !== 0 ? 1 : 0, 1);
				return;
			}

			case 'SetWindowTextA':
			case 'SetWindowTextW': {
				const hwnd = this.readArg(cpu, 0);
				const lpText = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win) {
					win.text = this.readStr(lpText, fn === 'SetWindowTextW');
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'GetWindowTextA':
			case 'GetWindowTextW': {
				const hwnd = this.readArg(cpu, 0);
				const lpBuf = this.readArg(cpu, 1);
				const maxCount = this.readArg(cpu, 2);
				const win = this.windows.get(hwnd);
				if (win && lpBuf !== 0 && maxCount > 0) {
					const written = this.writeStr(lpBuf, win.text, fn === 'GetWindowTextW', maxCount);
					this.returnStdcall(cpu, written, 3);
				} else {
					this.returnStdcall(cpu, 0, 3);
				}
				return;
			}

			case 'GetWindowTextLengthA':
			case 'GetWindowTextLengthW': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.text.length : 0, 1);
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

			case 'SetFocus': {
				const prev = this.focusHwnd;
				this.focusHwnd = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'GetFocus': {
				this.returnStdcall(cpu, this.focusHwnd, 0);
				return;
			}

			case 'GetActiveWindow':
			case 'GetForegroundWindow': {
				this.returnStdcall(cpu, this.activeHwnd, 0);
				return;
			}

			case 'SetActiveWindow': {
				const prev = this.activeHwnd;
				this.activeHwnd = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'SetForegroundWindow':
			case 'BringWindowToTop': {
				this.activeHwnd = this.readArg(cpu, 0);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetParent': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.parentHwnd : 0, 1);
				return;
			}

			case 'GetDesktopWindow': {
				this.returnStdcall(cpu, 0x0001_0000, 0);
				return;
			}

			case 'SetWindowLongA':
			case 'SetWindowLongW': {
				const hwnd = this.readArg(cpu, 0);
				const nIndex = this.readArg(cpu, 1) | 0;
				const dwNewLong = this.readArg(cpu, 2);
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				let prev = 0;
				if (nIndex === -4) { // GWL_WNDPROC
					prev = win.wndProc;
					win.wndProc = dwNewLong;
				} else if (nIndex === -16) { // GWL_STYLE
					prev = win.style;
					win.style = dwNewLong;
				} else if (nIndex === -20) { // GWL_EXSTYLE
					prev = win.exStyle;
					win.exStyle = dwNewLong;
				} else if (nIndex === -21) { // GWL_USERDATA
					prev = win.userData;
					win.userData = dwNewLong;
				} else if (nIndex === -12) { // GWL_ID
					prev = win.controlId;
					win.controlId = dwNewLong;
				} else {
					prev = win.extraBytes.get(nIndex) ?? 0;
					win.extraBytes.set(nIndex, dwNewLong);
				}
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			case 'GetWindowLongA':
			case 'GetWindowLongW': {
				const hwnd = this.readArg(cpu, 0);
				const nIndex = this.readArg(cpu, 1) | 0;
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				let val = 0;
				if (nIndex === -4) val = win.wndProc;
				else if (nIndex === -16) val = win.style;
				else if (nIndex === -20) val = win.exStyle;
				else if (nIndex === -21) val = win.userData;
				else if (nIndex === -12) val = win.controlId;
				else val = win.extraBytes.get(nIndex) ?? 0;
				this.returnStdcall(cpu, val, 2);
				return;
			}

			case 'GetClassLongA':
			case 'GetClassLongW': {
				const hwnd = this.readArg(cpu, 0);
				const nIndex = this.readArg(cpu, 1) | 0;
				const win = this.windows.get(hwnd);
				const cls = win ? this.windowClasses.get(win.className.toLowerCase()) : undefined;
				let val = 0;
				if (cls) {
					if (nIndex === -10) val = cls.hBrush; // GCL_HBRBACKGROUND
					else if (nIndex === -12) val = cls.hCursor; // GCL_HCURSOR
					else if (nIndex === -14) val = cls.hIcon; // GCL_HICON
					else if (nIndex === -26) val = cls.style; // GCL_STYLE
				}
				this.returnStdcall(cpu, val, 2);
				return;
			}

			case 'SetClassLongA':
			case 'SetClassLongW': {
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			// Menus
			case 'CreateMenu':
			case 'CreatePopupMenu': {
				const hmenu = this.nextMenu;
				this.nextMenu += 4;
				this.menus.set(hmenu, { hmenu, items: [] });
				this.returnStdcall(cpu, hmenu, 0);
				return;
			}

			case 'DestroyMenu': {
				const ok = this.menus.delete(this.readArg(cpu, 0));
				this.returnStdcall(cpu, ok ? 1 : 0, 1);
				return;
			}

			case 'LoadMenuA':
			case 'LoadMenuW': {
				const hmenu = this.nextMenu;
				this.nextMenu += 4;
				this.menus.set(hmenu, { hmenu, items: [] });
				this.returnStdcall(cpu, hmenu, 2);
				return;
			}

			case 'AppendMenuA':
			case 'AppendMenuW': {
				const hmenu = this.readArg(cpu, 0);
				const uFlags = this.readArg(cpu, 1);
				const uIdNewItem = this.readArg(cpu, 2);
				const lpNewItem = this.readArg(cpu, 3);
				const menu = this.menus.get(hmenu);
				if (menu) {
					menu.items.push({
						id: uIdNewItem,
						text: lpNewItem !== 0 ? this.readStr(lpNewItem, fn === 'AppendMenuW') : '',
						flags: uFlags,
						subMenu: (uFlags & 0x0010) !== 0 ? uIdNewItem : undefined, // MF_POPUP
					});
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 4);
				} else {
					this.returnStdcall(cpu, 0, 4);
				}
				return;
			}

			case 'InsertMenuA':
			case 'InsertMenuW':
			case 'ModifyMenuA':
			case 'ModifyMenuW': {
				const hmenu = this.readArg(cpu, 0);
				const uPosition = this.readArg(cpu, 1);
				const uFlags = this.readArg(cpu, 2);
				const uIdNewItem = this.readArg(cpu, 3);
				const lpNewItem = this.readArg(cpu, 4);
				const menu = this.menus.get(hmenu);
				if (menu) {
					const text = lpNewItem !== 0 ? this.readStr(lpNewItem, fn.endsWith('W')) : '';
					if (fn.startsWith('Modify')) {
						const item = (uFlags & 0x0400) !== 0
							? menu.items[uPosition]
							: menu.items.find((it) => it.id === uPosition);
						if (item) {
							item.id = uIdNewItem;
							item.text = text;
							item.flags = uFlags;
						}
					} else {
						const idx = (uFlags & 0x0400) !== 0
							? Math.min(uPosition, menu.items.length)
							: Math.max(0, menu.items.findIndex((it) => it.id === uPosition));
						menu.items.splice(idx, 0, { id: uIdNewItem, text, flags: uFlags });
					}
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 5);
				} else {
					this.returnStdcall(cpu, 0, 5);
				}
				return;
			}

			case 'DeleteMenu':
			case 'RemoveMenu': {
				const hmenu = this.readArg(cpu, 0);
				const uPosition = this.readArg(cpu, 1);
				const uFlags = this.readArg(cpu, 2);
				const menu = this.menus.get(hmenu);
				if (menu) {
					const idx = (uFlags & 0x0400) !== 0
						? uPosition
						: menu.items.findIndex((it) => it.id === uPosition);
					if (idx >= 0 && idx < menu.items.length) {
						menu.items.splice(idx, 1);
						this.emitWindowTree();
						this.returnStdcall(cpu, 1, 3);
						return;
					}
				}
				this.returnStdcall(cpu, 0, 3);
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

			case 'GetMenu': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.hMenu : 0, 1);
				return;
			}

			case 'GetSubMenu': {
				const hmenu = this.readArg(cpu, 0);
				const nPos = this.readArg(cpu, 1);
				const menu = this.menus.get(hmenu);
				const item = menu?.items[nPos];
				if (item && item.subMenu) {
					this.returnStdcall(cpu, item.subMenu, 2);
					return;
				}
				// Create a sub-menu placeholder so apps can manipulate menu items safely
				const sub = this.nextMenu;
				this.nextMenu += 4;
				this.menus.set(sub, { hmenu: sub, items: [] });
				this.returnStdcall(cpu, sub, 2);
				return;
			}

			case 'CheckMenuItem': {
				const hmenu = this.readArg(cpu, 0);
				const uId = this.readArg(cpu, 1);
				const uCheck = this.readArg(cpu, 2);
				const menu = this.menus.get(hmenu);
				const item = menu
					? ((uCheck & 0x0400) !== 0 ? menu.items[uId] : menu.items.find((it) => it.id === uId))
					: undefined;
				let prev = 0;
				if (item) {
					prev = item.flags & 0x0008; // MF_CHECKED
					if (uCheck & 0x0008) item.flags |= 0x0008;
					else item.flags &= ~0x0008;
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			case 'CheckMenuRadioItem': {
				const hmenu = this.readArg(cpu, 0);
				const first = this.readArg(cpu, 1);
				const last = this.readArg(cpu, 2);
				const check = this.readArg(cpu, 3);
				const menu = this.menus.get(hmenu);
				if (menu) {
					for (const item of menu.items) {
						if (item.id >= first && item.id <= last) {
							if (item.id === check) item.flags |= 0x0008;
							else item.flags &= ~0x0008;
						}
					}
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'EnableMenuItem': {
				const hmenu = this.readArg(cpu, 0);
				const uId = this.readArg(cpu, 1);
				const uEnable = this.readArg(cpu, 2);
				const menu = this.menus.get(hmenu);
				const item = menu
					? ((uEnable & 0x0400) !== 0 ? menu.items[uId] : menu.items.find((it) => it.id === uId))
					: undefined;
				let prev = 0;
				if (item) {
					prev = item.flags & 0x0003; // MF_GRAYED | MF_DISABLED
					item.flags = (item.flags & ~0x0003) | (uEnable & 0x0003);
					this.emitWindowTree();
				}
				this.returnStdcall(cpu, prev, 3);
				return;
			}

			case 'GetMenuState': {
				const hmenu = this.readArg(cpu, 0);
				const uId = this.readArg(cpu, 1);
				const uFlags = this.readArg(cpu, 2);
				const menu = this.menus.get(hmenu);
				const item = menu
					? ((uFlags & 0x0400) !== 0 ? menu.items[uId] : menu.items.find((it) => it.id === uId))
					: undefined;
				this.returnStdcall(cpu, item ? item.flags : 0xffff_ffff, 3);
				return;
			}

			case 'GetMenuItemCount': {
				const menu = this.menus.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, menu ? menu.items.length : 0xffff_ffff, 1);
				return;
			}

			case 'DrawMenuBar': {
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'TrackPopupMenu': {
				this.returnStdcall(cpu, 1, 7);
				return;
			}

			case 'TrackPopupMenuEx': {
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			// Message loop & dispatch
			case 'DefWindowProcA':
			case 'DefWindowProcW': {
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				let ret = 0;
				if (msg === WM_CLOSE) {
					this.windows.delete(hwnd);
					this.emitWindowTree();
				} else if (msg === WM_ERASEBKGND) {
					const win = this.windows.get(hwnd);
					const cls = win ? this.windowClasses.get(win.className.toLowerCase()) : undefined;
					if (win && cls && cls.hBrush) {
						this.gdi.fillRect(wParam, 0, 0, win.width, win.height, cls.hBrush);
						ret = 1;
					}
				} else if (msg === WM_GETTEXT) {
					const win = this.windows.get(hwnd);
					if (win && lParam !== 0 && wParam > 0) {
						ret = this.writeStr(lParam, win.text, fn === 'DefWindowProcW', wParam);
					}
				} else if (msg === WM_GETTEXTLENGTH) {
					const win = this.windows.get(hwnd);
					ret = win ? win.text.length : 0;
				} else if (msg === WM_SETTEXT) {
					const win = this.windows.get(hwnd);
					if (win && lParam !== 0) {
						win.text = this.readStr(lParam, fn === 'DefWindowProcW');
						this.emitWindowTree();
						ret = 1;
					}
				}
				this.returnStdcall(cpu, ret, 4);
				return;
			}

			case 'CallWindowProcA':
			case 'CallWindowProcW': {
				const prevProc = this.readArg(cpu, 0);
				const hwnd = this.readArg(cpu, 1);
				const msg = this.readArg(cpu, 2);
				const wParam = this.readArg(cpu, 3);
				const lParam = this.readArg(cpu, 4);
				let res = 0;
				if (prevProc !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(prevProc, hwnd, msg, wParam, lParam);
				}
				this.returnStdcall(cpu, res, 5);
				return;
			}

			case 'SendMessageA':
			case 'SendMessageW': {
				const isWide = fn === 'SendMessageW';
				const hwnd = this.readArg(cpu, 0);
				const msg = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				const win = this.windows.get(hwnd);
				let res = 0;
				if (win) {
					if (msg === BM_GETCHECK) {
						res = win.checkedState;
					} else if (msg === BM_SETCHECK) {
						win.checkedState = wParam;
					} else if (msg === WM_SETTEXT && lParam !== 0) {
						win.text = this.readStr(lParam, isWide);
						this.emitWindowTree();
						res = 1;
					} else if (msg === WM_GETTEXT && lParam !== 0 && wParam > 0) {
						res = this.writeStr(lParam, win.text, isWide, wParam);
					} else if (msg === WM_GETTEXTLENGTH) {
						res = win.text.length;
					} else if (win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
						res = await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, msg, wParam, lParam);
					}
				}
				this.returnStdcall(cpu, res, 4);
				return;
			}

			case 'PostMessageA':
			case 'PostMessageW': {
				const hwnd = this.readArg(cpu, 0);
				const message = this.readArg(cpu, 1);
				const wParam = this.readArg(cpu, 2);
				const lParam = this.readArg(cpu, 3);
				this.messageQueue.push({
					hwnd,
					message,
					wParam,
					lParam,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				});
				this.returnStdcall(cpu, 1, 4);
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

			case 'GetMessageA':
			case 'GetMessageW': {
				const lpMsg = this.readArg(cpu, 0);
				this.pumpExpiredTimers();
				const msg = this.messageQueue.shift() ?? {
					hwnd: 0,
					message: WM_QUIT,
					wParam: 0,
					lParam: 0,
					time: (Date.now() - this.startTimeMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				};
				this.writeMsgStruct(lpMsg, msg);
				this.returnStdcall(cpu, msg.message === WM_QUIT ? 0 : 1, 4);
				return;
			}

			case 'PeekMessageA':
			case 'PeekMessageW': {
				const lpMsg = this.readArg(cpu, 0);
				const wRemoveMsg = this.readArg(cpu, 4);
				this.pumpExpiredTimers();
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
				const lpMsg = this.readArg(cpu, 0);
				if (lpMsg !== 0) {
					const message = this.mem.readU32(lpMsg + 4);
					if (message === WM_KEYDOWN) {
						const hwnd = this.mem.readU32(lpMsg + 0);
						const vk = this.mem.readU32(lpMsg + 8);
						if ((vk >= 0x20 && vk <= 0x7e) || vk === 0x08 || vk === 0x0d || vk === 0x1b) {
							this.messageQueue.unshift({
								hwnd,
								message: WM_CHAR,
								wParam: vk,
								lParam: this.mem.readU32(lpMsg + 12),
								time: (Date.now() - this.startTimeMs) >>> 0,
								ptX: this.cursorX,
								ptY: this.cursorY,
							});
							this.returnStdcall(cpu, 1, 1);
							return;
						}
					}
				}
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'DispatchMessageA':
			case 'DispatchMessageW': {
				const lpMsg = this.readArg(cpu, 0);
				const hwnd = this.mem.readU32(lpMsg + 0);
				const message = this.mem.readU32(lpMsg + 4);
				const wParam = this.mem.readU32(lpMsg + 8);
				const lParam = this.mem.readU32(lpMsg + 12);
				const win = this.windows.get(hwnd);
				let res = 0;
				if (message === WM_TIMER && lParam !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(lParam, hwnd, message, wParam, (Date.now() - this.startTimeMs) >>> 0);
				} else if (win && win.wndProc !== 0 && this.callbacks.onInvokeWndProc) {
					res = await this.callbacks.onInvokeWndProc(win.wndProc, hwnd, message, wParam, lParam);
				}
				this.returnStdcall(cpu, res, 1);
				return;
			}

			case 'WaitMessage': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			// Painting & DCs
			case 'BeginPaint': {
				const hwnd = this.readArg(cpu, 0);
				const lpPaint = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (!win) {
					this.returnStdcall(cpu, 0, 2);
					return;
				}
				const hdc = this.gdi.createWindowDc(hwnd, win.surface);
				if (lpPaint !== 0) {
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
					this.gdi.deleteDc(hdc);
				}
				const win = this.windows.get(hwnd);
				if (win) this.emitFramebuffer(win);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'GetDC':
			case 'GetWindowDC': {
				const hwnd = this.readArg(cpu, 0);
				const win = hwnd !== 0 ? this.windows.get(hwnd) : this.windows.values().next().value;
				if (!win) {
					// Return a synthetic screen memory DC
					const hdc = this.gdi.createCompatibleDc(0);
					this.returnStdcall(cpu, hdc, 1);
					return;
				}
				const hdc = this.gdi.createWindowDc(win.hwnd, win.surface);
				this.returnStdcall(cpu, hdc, 1);
				return;
			}

			case 'ReleaseDC': {
				const hwnd = this.readArg(cpu, 0);
				const hdc = this.readArg(cpu, 1);
				const deleted = this.gdi.deleteDc(hdc);
				const win = this.windows.get(hwnd);
				if (win && win.surface.dirty) {
					this.emitFramebuffer(win);
				}
				this.returnStdcall(cpu, deleted ? 1 : 0, 2);
				return;
			}

			case 'InvalidateRect': {
				const hwnd = this.readArg(cpu, 0);
				const win = this.windows.get(hwnd);
				if (win) {
					win.dirty = true;
					this.messageQueue.push({
						hwnd,
						message: WM_PAINT,
						wParam: 0,
						lParam: 0,
						time: (Date.now() - this.startTimeMs) >>> 0,
						ptX: this.cursorX,
						ptY: this.cursorY,
					});
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'InvalidateRgn': {
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'ValidateRect': {
				const win = this.windows.get(this.readArg(cpu, 0));
				if (win) win.dirty = false;
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'RedrawWindow': {
				const win = this.windows.get(this.readArg(cpu, 0));
				if (win) this.emitFramebuffer(win);
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			// User32 GDI drawing wrappers
			case 'FillRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const hBrush = this.readArg(cpu, 2);
				if (lpRect !== 0) {
					const ok = this.gdi.fillRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
						hBrush,
					);
					this.returnStdcall(cpu, ok ? 1 : 0, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'FrameRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const hBrush = this.readArg(cpu, 2);
				if (lpRect !== 0) {
					const ok = this.gdi.frameRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
						hBrush,
					);
					this.returnStdcall(cpu, ok ? 1 : 0, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'InvertRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				if (lpRect !== 0) {
					const ok = this.gdi.invertRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
					);
					this.returnStdcall(cpu, ok ? 1 : 0, 2);
					return;
				}
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'DrawEdge': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const edge = this.readArg(cpu, 2);
				const grfFlags = this.readArg(cpu, 3);
				if (lpRect !== 0) {
					const r: GdiRect = {
						left: this.mem.readI32(lpRect + 0),
						top: this.mem.readI32(lpRect + 4),
						right: this.mem.readI32(lpRect + 8),
						bottom: this.mem.readI32(lpRect + 12),
					};
					const ok = this.gdi.drawEdge(hdc, r, edge, grfFlags);
					this.mem.writeU32(lpRect + 0, r.left >>> 0);
					this.mem.writeU32(lpRect + 4, r.top >>> 0);
					this.mem.writeU32(lpRect + 8, r.right >>> 0);
					this.mem.writeU32(lpRect + 12, r.bottom >>> 0);
					this.returnStdcall(cpu, ok ? 1 : 0, 4);
					return;
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'DrawFrameControl': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const uType = this.readArg(cpu, 2);
				const uState = this.readArg(cpu, 3);
				if (lpRect !== 0) {
					const r: GdiRect = {
						left: this.mem.readI32(lpRect + 0),
						top: this.mem.readI32(lpRect + 4),
						right: this.mem.readI32(lpRect + 8),
						bottom: this.mem.readI32(lpRect + 12),
					};
					const ok = this.gdi.drawFrameControl(hdc, r, uType, uState);
					this.returnStdcall(cpu, ok ? 1 : 0, 4);
					return;
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'DrawTextA':
			case 'DrawTextW':
			case 'DrawTextExA':
			case 'DrawTextExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 6 : 5;
				const hdc = this.readArg(cpu, 0);
				const lpText = this.readArg(cpu, 1);
				const cch = this.readArg(cpu, 2) | 0;
				const lpRect = this.readArg(cpu, 3);
				const format = this.readArg(cpu, 4);
				if (lpText === 0 || lpRect === 0) {
					this.returnStdcall(cpu, 0, argc);
					return;
				}
				const text = cch < 0 ? this.readStr(lpText, isWide) : this.readStr(lpText, isWide, cch).slice(0, cch);
				const r: GdiRect = {
					left: this.mem.readI32(lpRect + 0),
					top: this.mem.readI32(lpRect + 4),
					right: this.mem.readI32(lpRect + 8),
					bottom: this.mem.readI32(lpRect + 12),
				};
				const h = this.gdi.drawText(hdc, text, r, format);
				this.mem.writeU32(lpRect + 0, r.left >>> 0);
				this.mem.writeU32(lpRect + 4, r.top >>> 0);
				this.mem.writeU32(lpRect + 8, r.right >>> 0);
				this.mem.writeU32(lpRect + 12, r.bottom >>> 0);
				this.returnStdcall(cpu, h, argc);
				return;
			}

			case 'DrawFocusRect': {
				const hdc = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				if (lpRect !== 0) {
					this.gdi.frameRect(
						hdc,
						this.mem.readI32(lpRect + 0),
						this.mem.readI32(lpRect + 4),
						this.mem.readI32(lpRect + 8),
						this.mem.readI32(lpRect + 12),
						this.gdi.getStockObject(BLACK_PEN),
					);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'DrawIcon': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'DrawIconEx': {
				this.returnStdcall(cpu, 1, 9);
				return;
			}

			// Geometry & coordinates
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

			case 'GetWindowRect': {
				const hwnd = this.readArg(cpu, 0);
				const lpRect = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win && lpRect !== 0) {
					this.mem.writeU32(lpRect + 0, win.x >>> 0);
					this.mem.writeU32(lpRect + 4, win.y >>> 0);
					this.mem.writeU32(lpRect + 8, (win.x + win.width) >>> 0);
					this.mem.writeU32(lpRect + 12, (win.y + win.height) >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'AdjustWindowRect':
			case 'AdjustWindowRectEx': {
				const isEx = fn === 'AdjustWindowRectEx';
				const argc = isEx ? 4 : 3;
				const lpRect = this.readArg(cpu, 0);
				const style = this.readArg(cpu, 1);
				const bMenu = this.readArg(cpu, 2) !== 0;
				if (lpRect !== 0) {
					let left = this.mem.readI32(lpRect + 0);
					let top = this.mem.readI32(lpRect + 4);
					let right = this.mem.readI32(lpRect + 8);
					let bottom = this.mem.readI32(lpRect + 12);
					const border = (style & WS_THICKFRAME) ? 4 : (style & WS_BORDER) ? 1 : 0;
					left -= border;
					right += border;
					bottom += border;
					top -= border;
					if ((style & WS_CAPTION) === WS_CAPTION) top -= 22;
					if (bMenu) top -= 19;
					this.mem.writeU32(lpRect + 0, left >>> 0);
					this.mem.writeU32(lpRect + 4, top >>> 0);
					this.mem.writeU32(lpRect + 8, right >>> 0);
					this.mem.writeU32(lpRect + 12, bottom >>> 0);
					this.returnStdcall(cpu, 1, argc);
					return;
				}
				this.returnStdcall(cpu, 0, argc);
				return;
			}

			case 'MoveWindow': {
				const hwnd = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const w = Math.max(1, this.readArg(cpu, 3) | 0);
				const h = Math.max(1, this.readArg(cpu, 4) | 0);
				const win = this.windows.get(hwnd);
				if (win) {
					this.resizeWindowSurface(win, x, y, w, h);
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 6);
				} else {
					this.returnStdcall(cpu, 0, 6);
				}
				return;
			}

			case 'SetWindowPos': {
				const hwnd = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 2) | 0;
				const y = this.readArg(cpu, 3) | 0;
				const cx = this.readArg(cpu, 4) | 0;
				const cy = this.readArg(cpu, 5) | 0;
				const uFlags = this.readArg(cpu, 6);
				const win = this.windows.get(hwnd);
				if (win) {
					const nx = (uFlags & 0x0002) !== 0 ? win.x : x; // SWP_NOMOVE
					const ny = (uFlags & 0x0002) !== 0 ? win.y : y;
					const nw = (uFlags & 0x0001) !== 0 ? win.width : Math.max(1, cx); // SWP_NOSIZE
					const nh = (uFlags & 0x0001) !== 0 ? win.height : Math.max(1, cy);
					if (uFlags & 0x0040) win.visible = true; // SWP_SHOWWINDOW
					if (uFlags & 0x0080) win.visible = false; // SWP_HIDEWINDOW
					this.resizeWindowSurface(win, nx, ny, nw, nh);
					this.emitWindowTree();
					this.returnStdcall(cpu, 1, 7);
				} else {
					this.returnStdcall(cpu, 0, 7);
				}
				return;
			}

			// Timers, capture, cursor, keyboard
			case 'SetTimer': {
				const hwnd = this.readArg(cpu, 0);
				const nIDEvent = this.readArg(cpu, 1) || 1;
				const uElapse = Math.max(10, this.readArg(cpu, 2));
				const lpTimerFunc = this.readArg(cpu, 3);
				const key = `${hwnd}:${nIDEvent}`;
				this.timers.set(key, {
					hwnd,
					idEvent: nIDEvent,
					elapseMs: uElapse,
					timerProc: lpTimerFunc,
					nextFireMs: Date.now() + uElapse,
				});
				this.returnStdcall(cpu, nIDEvent, 4);
				return;
			}

			case 'KillTimer': {
				const hwnd = this.readArg(cpu, 0);
				const uIDEvent = this.readArg(cpu, 1);
				const deleted = this.timers.delete(`${hwnd}:${uIDEvent}`);
				this.returnStdcall(cpu, deleted ? 1 : 0, 2);
				return;
			}

			case 'SetCapture': {
				const prev = this.captureHwnd;
				this.captureHwnd = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'ReleaseCapture': {
				this.captureHwnd = 0;
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'GetCapture': {
				this.returnStdcall(cpu, this.captureHwnd, 0);
				return;
			}

			case 'GetCursorPos': {
				const lpPoint = this.readArg(cpu, 0);
				if (lpPoint !== 0) {
					this.mem.writeU32(lpPoint + 0, this.cursorX >>> 0);
					this.mem.writeU32(lpPoint + 4, this.cursorY >>> 0);
				}
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'SetCursorPos': {
				this.cursorX = this.readArg(cpu, 0) | 0;
				this.cursorY = this.readArg(cpu, 1) | 0;
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'ScreenToClient': {
				const hwnd = this.readArg(cpu, 0);
				const lpPoint = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win && lpPoint !== 0) {
					const x = this.mem.readI32(lpPoint + 0) - win.x;
					const y = this.mem.readI32(lpPoint + 4) - win.y;
					this.mem.writeU32(lpPoint + 0, x >>> 0);
					this.mem.writeU32(lpPoint + 4, y >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'ClientToScreen': {
				const hwnd = this.readArg(cpu, 0);
				const lpPoint = this.readArg(cpu, 1);
				const win = this.windows.get(hwnd);
				if (win && lpPoint !== 0) {
					const x = this.mem.readI32(lpPoint + 0) + win.x;
					const y = this.mem.readI32(lpPoint + 4) + win.y;
					this.mem.writeU32(lpPoint + 0, x >>> 0);
					this.mem.writeU32(lpPoint + 4, y >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'GetKeyState':
			case 'GetAsyncKeyState': {
				const vk = this.readArg(cpu, 0) & 0xff;
				const down = (this.keyState[vk] & 0x80) !== 0;
				this.returnStdcall(cpu, down ? 0x8001 : 0, 1);
				return;
			}

			case 'GetKeyboardState': {
				const lpState = this.readArg(cpu, 0);
				if (lpState !== 0) this.mem.writeBytes(lpState, this.keyState);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'MapVirtualKeyA':
			case 'MapVirtualKeyW': {
				const uCode = this.readArg(cpu, 0);
				this.returnStdcall(cpu, uCode, 2);
				return;
			}

			// Resources: LoadString, LoadBitmap, LoadIcon, LoadCursor, LoadImage, Accelerators
			case 'LoadStringA':
			case 'LoadStringW': {
				const isWide = fn === 'LoadStringW';
				const hInstance = this.readArg(cpu, 0) || this.mainModuleBase;
				const uID = this.readArg(cpu, 1);
				const lpBuffer = this.readArg(cpu, 2);
				const cchMax = this.readArg(cpu, 3);
				let str = this.moduleLookup?.loadString?.(hInstance, uID) ?? null;
				if (str === null && this.moduleLookup?.findResource) {
					// Decode from RT_STRING block (16 strings per block, blockId = (uID >> 4) + 1)
					const blockId = (uID >>> 4) + 1;
					const res = this.moduleLookup.findResource(hInstance, RT_STRING, blockId);
					if (res) {
						str = this.extractStringFromResourceBlock(res.data, uID & 0x0f);
					}
				}
				if (str === null) {
					this.returnStdcall(cpu, 0, 4);
					return;
				}
				const written = lpBuffer !== 0 && cchMax > 0 ? this.writeStr(lpBuffer, str, isWide, cchMax) : 0;
				this.returnStdcall(cpu, written, 4);
				return;
			}

			case 'LoadBitmapA':
			case 'LoadBitmapW': {
				const hInstance = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpName = this.readArg(cpu, 1);
				const name = this.readResIdOrName(lpName, fn === 'LoadBitmapW');
				const res = this.moduleLookup?.findResource?.(hInstance, RT_BITMAP, name);
				if (res) {
					const surface = this.gdi.decodeDibBytes(res.data);
					if (surface) {
						const hBmp = this.gdi.createBitmapFromSurface(surface, 32);
						this.returnStdcall(cpu, hBmp, 2);
						return;
					}
				}
				// Fallback placeholder bitmap so apps don't crash on missing resources
				const hBmp = this.gdi.createCompatibleBitmap(0, 16, 16);
				this.returnStdcall(cpu, hBmp, 2);
				return;
			}

			case 'LoadImageA':
			case 'LoadImageW': {
				const hInst = this.readArg(cpu, 0) || this.mainModuleBase;
				const lpszName = this.readArg(cpu, 1);
				const uType = this.readArg(cpu, 2); // 0=IMAGE_BITMAP, 1=IMAGE_ICON, 2=IMAGE_CURSOR
				if (uType === 0) {
					const name = this.readResIdOrName(lpszName, fn === 'LoadImageW');
					const res = this.moduleLookup?.findResource?.(hInst, RT_BITMAP, name);
					if (res) {
						const surface = this.gdi.decodeDibBytes(res.data);
						if (surface) {
							this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, 32), 6);
							return;
						}
					}
					this.returnStdcall(cpu, this.gdi.createCompatibleBitmap(0, 16, 16), 6);
					return;
				}
				this.returnStdcall(cpu, uType === 1 ? 0x0001_0002 : 0x0001_0001, 6);
				return;
			}

			case 'LoadCursorA':
			case 'LoadCursorW':
				this.returnStdcall(cpu, 0x0001_0001, 2);
				return;

			case 'LoadIconA':
			case 'LoadIconW':
				this.returnStdcall(cpu, 0x0001_0002, 2);
				return;

			case 'DestroyIcon':
			case 'DestroyCursor':
				this.returnStdcall(cpu, 1, 1);
				return;

			case 'SetCursor': {
				const prev = this.currentCursor;
				this.currentCursor = this.readArg(cpu, 0);
				this.returnStdcall(cpu, prev, 1);
				return;
			}

			case 'ShowCursor': {
				const bShow = this.readArg(cpu, 0) !== 0;
				this.cursorShowCount += bShow ? 1 : -1;
				this.returnStdcall(cpu, this.cursorShowCount >>> 0, 1);
				return;
			}

			case 'LoadAcceleratorsA':
			case 'LoadAcceleratorsW': {
				const h = this.nextAccel;
				this.nextAccel += 4;
				this.returnStdcall(cpu, h, 2);
				return;
			}

			case 'TranslateAcceleratorA':
			case 'TranslateAcceleratorW': {
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			// Dialogs
			case 'DialogBoxParamA':
			case 'DialogBoxParamW': {
				// (hInstance, lpTemplateName, hWndParent, lpDialogFunc, dwInitParam)
				const hWndParent = this.readArg(cpu, 2);
				const lpDialogFunc = this.readArg(cpu, 3);
				const dwInitParam = this.readArg(cpu, 4);
				const dlgHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const surface = createSurface(240, 160, this.gdi.getSysColor(15));
				const dlgWin: GuestWindow = {
					hwnd: dlgHwnd,
					parentHwnd: hWndParent,
					className: '#32770',
					isStandardControl: false,
					text: 'Dialog',
					x: 80,
					y: 80,
					width: 240,
					height: 160,
					style: WS_VISIBLE,
					exStyle: 0,
					controlId: 0,
					visible: true,
					enabled: true,
					wndProc: lpDialogFunc,
					hMenu: 0,
					framebuffer: surface.rgba,
					surface,
					dirty: true,
					userData: dwInitParam,
					checkedState: 0,
					extraBytes: new Map(),
				};
				this.windows.set(dlgHwnd, dlgWin);
				this.activeDialogHwnd = dlgHwnd;
				this.activeDialogResult = null;
				if (lpDialogFunc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(lpDialogFunc, dlgHwnd, WM_INITDIALOG, 0, dwInitParam);
				}
				const result = this.activeDialogResult ?? 1; // IDOK
				this.windows.delete(dlgHwnd);
				this.activeDialogHwnd = 0;
				this.returnStdcall(cpu, result, 5);
				return;
			}

			case 'CreateDialogParamA':
			case 'CreateDialogParamW': {
				const hWndParent = this.readArg(cpu, 2);
				const lpDialogFunc = this.readArg(cpu, 3);
				const dwInitParam = this.readArg(cpu, 4);
				const dlgHwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const surface = createSurface(240, 160, this.gdi.getSysColor(15));
				this.windows.set(dlgHwnd, {
					hwnd: dlgHwnd,
					parentHwnd: hWndParent,
					className: '#32770',
					isStandardControl: false,
					text: 'Dialog',
					x: 80,
					y: 80,
					width: 240,
					height: 160,
					style: WS_VISIBLE,
					exStyle: 0,
					controlId: 0,
					visible: true,
					enabled: true,
					wndProc: lpDialogFunc,
					hMenu: 0,
					framebuffer: surface.rgba,
					surface,
					dirty: true,
					userData: dwInitParam,
					checkedState: 0,
					extraBytes: new Map(),
				});
				if (lpDialogFunc !== 0 && this.callbacks.onInvokeWndProc) {
					await this.callbacks.onInvokeWndProc(lpDialogFunc, dlgHwnd, WM_INITDIALOG, 0, dwInitParam);
				}
				this.emitWindowTree();
				this.returnStdcall(cpu, dlgHwnd, 5);
				return;
			}

			case 'EndDialog': {
				const hDlg = this.readArg(cpu, 0);
				const nResult = this.readArg(cpu, 1);
				if (hDlg === this.activeDialogHwnd || this.activeDialogHwnd !== 0) {
					this.activeDialogResult = nResult;
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'DefDlgProcA':
			case 'DefDlgProcW': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'GetDlgItem': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				this.returnStdcall(cpu, child.hwnd, 2);
				return;
			}

			case 'GetDlgCtrlID': {
				const win = this.windows.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, win ? win.controlId : 0, 1);
				return;
			}

			case 'SetDlgItemTextA':
			case 'SetDlgItemTextW': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const lpText = this.readArg(cpu, 2);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				child.text = this.readStr(lpText, fn === 'SetDlgItemTextW');
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'GetDlgItemTextA':
			case 'GetDlgItemTextW': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const lpBuf = this.readArg(cpu, 2);
				const maxCount = this.readArg(cpu, 3);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				const written = lpBuf !== 0 && maxCount > 0
					? this.writeStr(lpBuf, child.text, fn === 'GetDlgItemTextW', maxCount)
					: 0;
				this.returnStdcall(cpu, written, 4);
				return;
			}

			case 'SetDlgItemInt': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const uValue = this.readArg(cpu, 2);
				const bSigned = this.readArg(cpu, 3) !== 0;
				const child = this.findOrCreateDlgItem(hDlg, nID);
				child.text = String(bSigned ? (uValue | 0) : (uValue >>> 0));
				this.emitWindowTree();
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetDlgItemInt': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const lpTranslated = this.readArg(cpu, 2);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				const parsed = parseInt(child.text.trim(), 10);
				const ok = !Number.isNaN(parsed);
				if (lpTranslated !== 0) this.mem.writeU32(lpTranslated, ok ? 1 : 0);
				this.returnStdcall(cpu, ok ? (parsed >>> 0) : 0, 4);
				return;
			}

			case 'CheckDlgButton': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const uCheck = this.readArg(cpu, 2);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				child.checkedState = uCheck;
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'IsDlgButtonChecked': {
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				this.returnStdcall(cpu, child.checkedState, 2);
				return;
			}

			case 'CheckRadioButton': {
				const hDlg = this.readArg(cpu, 0);
				const first = this.readArg(cpu, 1);
				const last = this.readArg(cpu, 2);
				const check = this.readArg(cpu, 3);
				for (const w of this.windows.values()) {
					if (w.parentHwnd === hDlg && w.controlId >= first && w.controlId <= last) {
						w.checkedState = w.controlId === check ? 1 : 0;
					}
				}
				const target = this.findOrCreateDlgItem(hDlg, check);
				target.checkedState = 1;
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SendDlgItemMessageA':
			case 'SendDlgItemMessageW': {
				const isWide = fn === 'SendDlgItemMessageW';
				const hDlg = this.readArg(cpu, 0);
				const nID = this.readArg(cpu, 1);
				const msg = this.readArg(cpu, 2);
				const wParam = this.readArg(cpu, 3);
				const lParam = this.readArg(cpu, 4);
				const child = this.findOrCreateDlgItem(hDlg, nID);
				let res = 0;
				if (msg === BM_GETCHECK) res = child.checkedState;
				else if (msg === BM_SETCHECK) child.checkedState = wParam;
				else if (msg === WM_SETTEXT && lParam !== 0) {
					child.text = this.readStr(lParam, isWide);
					res = 1;
				} else if (msg === WM_GETTEXT && lParam !== 0 && wParam > 0) {
					res = this.writeStr(lParam, child.text, isWide, wParam);
				}
				this.returnStdcall(cpu, res, 5);
				return;
			}

			// Message boxes, beeps, system colors, metrics
			case 'MessageBoxA':
			case 'MessageBoxW':
			case 'MessageBoxExA':
			case 'MessageBoxExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 5 : 4;
				const hwnd = this.readArg(cpu, 0);
				const lpText = this.readArg(cpu, 1);
				const lpCaption = this.readArg(cpu, 2);
				const uType = this.readArg(cpu, 3);
				const event: Win32MessageBoxEvent = {
					hwnd,
					text: this.readStr(lpText, isWide),
					caption: this.readStr(lpCaption, isWide),
					type: uType,
				};
				this.messageBoxes.push(event);
				const ret = this.callbacks.onMessageBox?.(event) ?? 1; // IDOK
				this.returnStdcall(cpu, ret, argc);
				return;
			}

			case 'MessageBeep': {
				const uType = this.readArg(cpu, 0);
				const freq = uType === 0x10 ? 440 : uType === 0x30 ? 660 : 880;
				this.audio.playTone(freq, 80);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'GetSysColor': {
				this.returnStdcall(cpu, this.gdi.getSysColor(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'GetSysColorBrush': {
				this.returnStdcall(cpu, this.gdi.getSysColorBrush(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'GetSystemMetrics': {
				const idx = this.readArg(cpu, 0);
				let val = 0;
				if (idx === 0) val = 1024; // SM_CXSCREEN
				else if (idx === 1) val = 768; // SM_CYSCREEN
				else if (idx === 2) val = 16; // SM_CXVSCROLL
				else if (idx === 3) val = 16; // SM_CYHSCROLL
				else if (idx === 4) val = 22; // SM_CYCAPTION
				else if (idx === 5 || idx === 6) val = 1; // SM_CXBORDER / SM_CYBORDER
				else if (idx === 7 || idx === 8) val = 3; // SM_CXFIXEDFRAME / SM_CYFIXEDFRAME
				else if (idx === 11 || idx === 12) val = 32; // SM_CXICON / SM_CYICON
				else if (idx === 13 || idx === 14) val = 32; // SM_CXCURSOR / SM_CYCURSOR
				else if (idx === 15) val = 19; // SM_CYMENU
				else if (idx === 32 || idx === 33) val = 4; // SM_CXFRAME / SM_CYFRAME
				else if (idx === 45 || idx === 46) val = 2; // SM_CXEDGE / SM_CYEDGE
				else if (idx === 49 || idx === 50) val = 16; // SM_CXSMICON / SM_CYSMICON
				this.returnStdcall(cpu, val, 1);
				return;
			}

			case 'SystemParametersInfoA':
			case 'SystemParametersInfoW': {
				const uiAction = this.readArg(cpu, 0);
				const pvParam = this.readArg(cpu, 2);
				if (uiAction === 0x0030 && pvParam !== 0) { // SPI_GETWORKAREA
					this.mem.writeU32(pvParam + 0, 0);
					this.mem.writeU32(pvParam + 4, 0);
					this.mem.writeU32(pvParam + 8, 1024);
					this.mem.writeU32(pvParam + 12, 740);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			// Formatting: wsprintfA/W (cdecl!) and wvsprintfA/W (stdcall!)
			case 'wsprintfA':
			case 'wsprintfW': {
				const isWide = fn === 'wsprintfW';
				const lpOut = this.readArg(cpu, 0);
				const lpFmt = this.readArg(cpu, 1);
				const fmt = this.readStr(lpFmt, isWide);
				const formatted = this.formatPrintf(fmt, isWide, (i) => this.readArg(cpu, 2 + i));
				const written = lpOut !== 0 ? this.writeStr(lpOut, formatted, isWide) : 0;
				this.returnCdecl(cpu, written);
				return;
			}

			case 'wvsprintfA':
			case 'wvsprintfW': {
				const isWide = fn === 'wvsprintfW';
				const lpOut = this.readArg(cpu, 0);
				const lpFmt = this.readArg(cpu, 1);
				const argList = this.readArg(cpu, 2);
				const fmt = this.readStr(lpFmt, isWide);
				const formatted = this.formatPrintf(fmt, isWide, (i) =>
					argList !== 0 ? this.mem.readU32((argList + i * 4) >>> 0) : 0,
				);
				const written = lpOut !== 0 ? this.writeStr(lpOut, formatted, isWide) : 0;
				this.returnStdcall(cpu, written, 3);
				return;
			}

			// Clipboard
			case 'OpenClipboard': {
				this.clipboardOpen = true;
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'CloseClipboard': {
				this.clipboardOpen = false;
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'EmptyClipboard': {
				this.clipboard.clear();
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			case 'GetClipboardData': {
				const fmt = this.readArg(cpu, 0);
				this.returnStdcall(cpu, this.clipboard.get(fmt) ?? 0, 1);
				return;
			}

			case 'SetClipboardData': {
				const fmt = this.readArg(cpu, 0);
				const hMem = this.readArg(cpu, 1);
				this.clipboard.set(fmt, hMem);
				this.returnStdcall(cpu, hMem, 2);
				return;
			}

			case 'IsClipboardFormatAvailable': {
				const fmt = this.readArg(cpu, 0);
				this.returnStdcall(cpu, this.clipboard.has(fmt) ? 1 : 0, 1);
				return;
			}

			// Help stubs
			case 'WinHelpA':
			case 'WinHelpW':
			case 'HtmlHelpA':
			case 'HtmlHelpW': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			// Rect helpers
			case 'SetRect': {
				const lprc = this.readArg(cpu, 0);
				if (lprc !== 0) {
					this.mem.writeU32(lprc + 0, this.readArg(cpu, 1));
					this.mem.writeU32(lprc + 4, this.readArg(cpu, 2));
					this.mem.writeU32(lprc + 8, this.readArg(cpu, 3));
					this.mem.writeU32(lprc + 12, this.readArg(cpu, 4));
				}
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'SetRectEmpty': {
				const lprc = this.readArg(cpu, 0);
				if (lprc !== 0) this.mem.zero(lprc, 16);
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'CopyRect': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0 && src !== 0) this.mem.writeBytes(dst, this.mem.readBytes(src, 16));
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'InflateRect': {
				const lprc = this.readArg(cpu, 0);
				const dx = this.readArg(cpu, 1) | 0;
				const dy = this.readArg(cpu, 2) | 0;
				if (lprc !== 0) {
					this.mem.writeU32(lprc + 0, (this.mem.readI32(lprc + 0) - dx) >>> 0);
					this.mem.writeU32(lprc + 4, (this.mem.readI32(lprc + 4) - dy) >>> 0);
					this.mem.writeU32(lprc + 8, (this.mem.readI32(lprc + 8) + dx) >>> 0);
					this.mem.writeU32(lprc + 12, (this.mem.readI32(lprc + 12) + dy) >>> 0);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'OffsetRect': {
				const lprc = this.readArg(cpu, 0);
				const dx = this.readArg(cpu, 1) | 0;
				const dy = this.readArg(cpu, 2) | 0;
				if (lprc !== 0) {
					this.mem.writeU32(lprc + 0, (this.mem.readI32(lprc + 0) + dx) >>> 0);
					this.mem.writeU32(lprc + 4, (this.mem.readI32(lprc + 4) + dy) >>> 0);
					this.mem.writeU32(lprc + 8, (this.mem.readI32(lprc + 8) + dx) >>> 0);
					this.mem.writeU32(lprc + 12, (this.mem.readI32(lprc + 12) + dy) >>> 0);
				}
				this.returnStdcall(cpu, 1, 3);
				return;
			}

			case 'IntersectRect': {
				const dst = this.readArg(cpu, 0);
				const s1 = this.readArg(cpu, 1);
				const s2 = this.readArg(cpu, 2);
				const l = Math.max(this.mem.readI32(s1 + 0), this.mem.readI32(s2 + 0));
				const t = Math.max(this.mem.readI32(s1 + 4), this.mem.readI32(s2 + 4));
				const r = Math.min(this.mem.readI32(s1 + 8), this.mem.readI32(s2 + 8));
				const b = Math.min(this.mem.readI32(s1 + 12), this.mem.readI32(s2 + 12));
				const nonEmpty = l < r && t < b;
				if (dst !== 0) {
					if (nonEmpty) {
						this.mem.writeU32(dst + 0, l >>> 0);
						this.mem.writeU32(dst + 4, t >>> 0);
						this.mem.writeU32(dst + 8, r >>> 0);
						this.mem.writeU32(dst + 12, b >>> 0);
					} else {
						this.mem.zero(dst, 16);
					}
				}
				this.returnStdcall(cpu, nonEmpty ? 1 : 0, 3);
				return;
			}

			case 'UnionRect': {
				const dst = this.readArg(cpu, 0);
				const s1 = this.readArg(cpu, 1);
				const s2 = this.readArg(cpu, 2);
				const l = Math.min(this.mem.readI32(s1 + 0), this.mem.readI32(s2 + 0));
				const t = Math.min(this.mem.readI32(s1 + 4), this.mem.readI32(s2 + 4));
				const r = Math.max(this.mem.readI32(s1 + 8), this.mem.readI32(s2 + 8));
				const b = Math.max(this.mem.readI32(s1 + 12), this.mem.readI32(s2 + 12));
				if (dst !== 0) {
					this.mem.writeU32(dst + 0, l >>> 0);
					this.mem.writeU32(dst + 4, t >>> 0);
					this.mem.writeU32(dst + 8, r >>> 0);
					this.mem.writeU32(dst + 12, b >>> 0);
				}
				this.returnStdcall(cpu, l < r && t < b ? 1 : 0, 3);
				return;
			}

			case 'PtInRect': {
				const lprc = this.readArg(cpu, 0);
				const px = this.readArg(cpu, 1) | 0;
				const py = this.readArg(cpu, 2) | 0;
				const inside = lprc !== 0 &&
					px >= this.mem.readI32(lprc + 0) &&
					px < this.mem.readI32(lprc + 8) &&
					py >= this.mem.readI32(lprc + 4) &&
					py < this.mem.readI32(lprc + 12);
				this.returnStdcall(cpu, inside ? 1 : 0, 3);
				return;
			}

			case 'EqualRect': {
				const r1 = this.readArg(cpu, 0);
				const r2 = this.readArg(cpu, 1);
				const eq = r1 !== 0 && r2 !== 0 &&
					this.mem.readI32(r1 + 0) === this.mem.readI32(r2 + 0) &&
					this.mem.readI32(r1 + 4) === this.mem.readI32(r2 + 4) &&
					this.mem.readI32(r1 + 8) === this.mem.readI32(r2 + 8) &&
					this.mem.readI32(r1 + 12) === this.mem.readI32(r2 + 12);
				this.returnStdcall(cpu, eq ? 1 : 0, 2);
				return;
			}

			case 'IsRectEmpty': {
				const r = this.readArg(cpu, 0);
				const empty = r === 0 ||
					this.mem.readI32(r + 0) >= this.mem.readI32(r + 8) ||
					this.mem.readI32(r + 4) >= this.mem.readI32(r + 12);
				this.returnStdcall(cpu, empty ? 1 : 0, 1);
				return;
			}

			case 'CharUpperA':
			case 'CharUpperW':
			case 'CharLowerA':
			case 'CharLowerW': {
				const isWide = fn.endsWith('W');
				const upper = fn.includes('Upper');
				const arg = this.readArg(cpu, 0);
				if ((arg >>> 0) < 0x10000) {
					const s = String.fromCharCode(arg);
					const c = (upper ? s.toUpperCase() : s.toLowerCase()).charCodeAt(0);
					this.returnStdcall(cpu, c, 1);
					return;
				}
				const s = this.readStr(arg, isWide);
				this.writeStr(arg, upper ? s.toUpperCase() : s.toLowerCase(), isWide);
				this.returnStdcall(cpu, arg, 1);
				return;
			}

			case 'CharNextA':
			case 'CharNextW': {
				const isWide = fn === 'CharNextW';
				const ptr = this.readArg(cpu, 0);
				if (ptr === 0) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				const ch = isWide ? this.mem.readU16(ptr) : this.mem.readU8(ptr);
				this.returnStdcall(cpu, ch === 0 ? ptr : (ptr + (isWide ? 2 : 1)) >>> 0, 1);
				return;
			}

			case 'CharPrevA':
			case 'CharPrevW': {
				const isWide = fn === 'CharPrevW';
				const start = this.readArg(cpu, 0);
				const cur = this.readArg(cpu, 1);
				const step = isWide ? 2 : 1;
				this.returnStdcall(cpu, cur > start ? (cur - step) >>> 0 : start, 2);
				return;
			}

			case 'GetDoubleClickTime':
				this.returnStdcall(cpu, 500, 0);
				return;

			case 'FlashWindow':
				this.returnStdcall(cpu, 1, 2);
				return;

			default:
				throw new Error(`Unimplemented user32.dll!${fn}`);
		}
	}

	private resizeWindowSurface(win: GuestWindow, x: number, y: number, width: number, height: number): void {
		win.x = x;
		win.y = y;
		if (win.width !== width || win.height !== height) {
			const nextSurface = createSurface(width, height, 0x00ff_ffff);
			// Preserve overlapping pixels
			const copyW = Math.min(win.width, width);
			const copyH = Math.min(win.height, height);
			for (let row = 0; row < copyH; row++) {
				const srcOff = row * win.width * 4;
				const dstOff = row * width * 4;
				nextSurface.rgba.set(win.surface.rgba.subarray(srcOff, srcOff + copyW * 4), dstOff);
			}
			win.width = width;
			win.height = height;
			win.surface = nextSurface;
			win.framebuffer = nextSurface.rgba;
			win.dirty = true;
		}
	}

	private findOrCreateDlgItem(hDlg: number, nID: number): GuestWindow {
		for (const w of this.windows.values()) {
			if (w.parentHwnd === hDlg && w.controlId === nID) {
				return w;
			}
		}
		const hwnd = this.nextHwnd;
		this.nextHwnd += 4;
		const surface = createSurface(80, 24, this.gdi.getSysColor(15));
		const child: GuestWindow = {
			hwnd,
			parentHwnd: hDlg,
			className: 'STATIC',
			isStandardControl: true,
			text: '',
			x: 0,
			y: 0,
			width: 80,
			height: 24,
			style: WS_CHILD | WS_VISIBLE,
			exStyle: 0,
			controlId: nID,
			visible: true,
			enabled: true,
			wndProc: 0,
			hMenu: 0,
			framebuffer: surface.rgba,
			surface,
			dirty: false,
			userData: 0,
			checkedState: 0,
			extraBytes: new Map(),
		};
		this.windows.set(hwnd, child);
		return child;
	}

	private pumpExpiredTimers(): void {
		if (this.timers.size === 0) return;
		const now = Date.now();
		for (const timer of this.timers.values()) {
			if (now >= timer.nextFireMs) {
				timer.nextFireMs = now + timer.elapseMs;
				this.messageQueue.push({
					hwnd: timer.hwnd,
					message: WM_TIMER,
					wParam: timer.idEvent,
					lParam: timer.timerProc,
					time: (now - this.startTimeMs) >>> 0,
					ptX: this.cursorX,
					ptY: this.cursorY,
				});
			}
		}
	}

	private extractStringFromResourceBlock(data: Uint8Array, indexInBlock: number): string | null {
		const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
		let off = 0;
		for (let i = 0; i <= indexInBlock; i++) {
			if (off + 2 > data.length) return null;
			const len = view.getUint16(off, true);
			off += 2;
			if (i === indexInBlock) {
				let out = '';
				for (let j = 0; j < len && off + j * 2 + 2 <= data.length; j++) {
					out += String.fromCharCode(view.getUint16(off + j * 2, true));
				}
				return out;
			}
			off += len * 2;
		}
		return null;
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

	// Shared printf formatter supporting width, zero-pad, left-align, precision, l/h prefixes
	private formatPrintf(fmt: string, isWide: boolean, getArg: (index: number) => number): string {
		let argIdx = 0;
		let out = '';
		for (let i = 0; i < fmt.length; i++) {
			if (fmt[i] !== '%' || i + 1 >= fmt.length) {
				out += fmt[i];
				continue;
			}
			i++;
			if (fmt[i] === '%') {
				out += '%';
				continue;
			}
			let leftAlign = false;
			let zeroPad = false;
			while (i < fmt.length && (fmt[i] === '-' || fmt[i] === '+' || fmt[i] === ' ' || fmt[i] === '0' || fmt[i] === '#')) {
				if (fmt[i] === '-') leftAlign = true;
				if (fmt[i] === '0') zeroPad = true;
				i++;
			}
			let width = 0;
			if (i < fmt.length && fmt[i] === '*') {
				width = getArg(argIdx++) | 0;
				i++;
			} else {
				while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
					width = width * 10 + (fmt.charCodeAt(i) - 48);
					i++;
				}
			}
			let precision = -1;
			if (i < fmt.length && fmt[i] === '.') {
				i++;
				precision = 0;
				if (i < fmt.length && fmt[i] === '*') {
					precision = getArg(argIdx++) | 0;
					i++;
				} else {
					while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
						precision = precision * 10 + (fmt.charCodeAt(i) - 48);
						i++;
					}
				}
			}
			let longPrefix = false;
			while (i < fmt.length && (fmt[i] === 'l' || fmt[i] === 'h' || fmt[i] === 'I')) {
				if (fmt[i] === 'l') longPrefix = true;
				i++;
			}
			const spec = fmt[i] ?? '';
			let token = '';
			if (spec === 'd' || spec === 'i') {
				token = String(getArg(argIdx++) | 0);
			} else if (spec === 'u') {
				token = String(getArg(argIdx++) >>> 0);
			} else if (spec === 'x') {
				token = (getArg(argIdx++) >>> 0).toString(16);
			} else if (spec === 'X' || spec === 'p') {
				token = (getArg(argIdx++) >>> 0).toString(16).toUpperCase();
			} else if (spec === 's' || spec === 'S') {
				const p = getArg(argIdx++);
				const useWide = spec === 'S' ? !isWide : (isWide || longPrefix);
				token = p === 0 ? '(null)' : this.readStr(p, useWide);
				if (precision >= 0 && token.length > precision) token = token.slice(0, precision);
			} else if (spec === 'c' || spec === 'C') {
				token = String.fromCharCode(getArg(argIdx++) & 0xffff);
			} else {
				token = `%${spec}`;
			}
			if (width > token.length) {
				const padChar = zeroPad && !leftAlign ? '0' : ' ';
				const pad = padChar.repeat(width - token.length);
				token = leftAlign ? token + pad : pad + token;
			}
			out += token;
		}
		return out;
	}

	// =========================================================================
	// gdi32.dll & msimg32.dll (delegated to GdiEngine)
	// =========================================================================
	private dispatchGdi32(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'GetStockObject': {
				this.returnStdcall(cpu, this.gdi.getStockObject(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'CreateSolidBrush': {
				this.returnStdcall(cpu, this.gdi.createSolidBrush(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'CreateHatchBrush': {
				this.returnStdcall(cpu, this.gdi.createHatchBrush(this.readArg(cpu, 0), this.readArg(cpu, 1)), 2);
				return;
			}

			case 'CreatePatternBrush': {
				this.returnStdcall(cpu, this.gdi.createPatternBrush(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'CreateBrushIndirect': {
				const lplb = this.readArg(cpu, 0);
				const lbStyle = this.mem.readU32(lplb + 0);
				const lbColor = this.mem.readU32(lplb + 4);
				const lbHatch = this.mem.readU32(lplb + 8);
				let h: number;
				if (lbStyle === 1) h = this.gdi.getStockObject(5); // NULL_BRUSH
				else if (lbStyle === 2) h = this.gdi.createHatchBrush(lbHatch, lbColor);
				else h = this.gdi.createSolidBrush(lbColor);
				this.returnStdcall(cpu, h, 1);
				return;
			}

			case 'CreatePen': {
				this.returnStdcall(
					cpu,
					this.gdi.createPen(this.readArg(cpu, 0), this.readArg(cpu, 1), this.readArg(cpu, 2)),
					3,
				);
				return;
			}

			case 'CreatePenIndirect': {
				const lplp = this.readArg(cpu, 0);
				const style = this.mem.readU32(lplp + 0);
				const width = this.mem.readI32(lplp + 4);
				const color = this.mem.readU32(lplp + 12);
				this.returnStdcall(cpu, this.gdi.createPen(style, width, color), 1);
				return;
			}

			case 'CreateFontA':
			case 'CreateFontW': {
				const isWide = fn === 'CreateFontW';
				const h = this.gdi.createFont(
					this.readArg(cpu, 0) | 0,
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) !== 0,
					this.readArg(cpu, 6) !== 0,
					this.readStr(this.readArg(cpu, 13), isWide),
				);
				this.returnStdcall(cpu, h, 14);
				return;
			}

			case 'CreateFontIndirectA':
			case 'CreateFontIndirectW': {
				const isWide = fn === 'CreateFontIndirectW';
				const lplf = this.readArg(cpu, 0);
				const height = this.mem.readI32(lplf + 0);
				const width = this.mem.readI32(lplf + 4);
				const weight = this.mem.readI32(lplf + 16);
				const italic = this.mem.readU8(lplf + 20) !== 0;
				const underline = this.mem.readU8(lplf + 21) !== 0;
				const face = this.readStr(lplf + 28, isWide, 32);
				this.returnStdcall(cpu, this.gdi.createFont(height, width, weight, italic, underline, face), 1);
				return;
			}

			case 'CreateCompatibleDC': {
				this.returnStdcall(cpu, this.gdi.createCompatibleDc(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'CreateDCA':
			case 'CreateDCW': {
				this.returnStdcall(cpu, this.gdi.createCompatibleDc(0), 4);
				return;
			}

			case 'DeleteDC': {
				this.returnStdcall(cpu, this.gdi.deleteDc(this.readArg(cpu, 0)) ? 1 : 0, 1);
				return;
			}

			case 'SaveDC': {
				this.returnStdcall(cpu, this.gdi.saveDc(this.readArg(cpu, 0)), 1);
				return;
			}

			case 'RestoreDC': {
				this.returnStdcall(cpu, this.gdi.restoreDc(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0) ? 1 : 0, 2);
				return;
			}

			case 'CreateCompatibleBitmap': {
				this.returnStdcall(
					cpu,
					this.gdi.createCompatibleBitmap(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0),
					3,
				);
				return;
			}

			case 'CreateBitmap': {
				const w = this.readArg(cpu, 0) | 0;
				const h = this.readArg(cpu, 1) | 0;
				const planes = this.readArg(cpu, 2);
				const bpp = this.readArg(cpu, 3);
				const lpBits = this.readArg(cpu, 4);
				let bits: Uint8Array | undefined;
				if (lpBits !== 0 && w > 0 && h > 0) {
					const stride = Math.max(2, (((w * Math.max(1, bpp) + 15) >>> 4) * 2));
					bits = this.mem.readBytes(lpBits, stride * h);
				}
				this.returnStdcall(cpu, this.gdi.createBitmap(w, h, planes, bpp, bits), 5);
				return;
			}

			case 'CreateDIBSection': {
				// (hdc, pbmi, usage, ppvBits, hSection, offset)
				const pbmi = this.readArg(cpu, 1);
				const ppvBits = this.readArg(cpu, 3);
				const width = Math.max(1, pbmi !== 0 ? this.mem.readI32(pbmi + 4) : 16);
				const height = Math.max(1, pbmi !== 0 ? Math.abs(this.mem.readI32(pbmi + 8)) : 16);
				const bpp = pbmi !== 0 ? (this.mem.readU16(pbmi + 14) || 32) : 32;
				const stride = (((width * bpp + 31) >>> 5) << 2);
				const bitsAddr = this.mem.heapAlloc(Math.max(4, stride * height), true);
				if (ppvBits !== 0) this.mem.writeU32(ppvBits, bitsAddr);
				const surface = createSurface(width, height, 0x0000_0000);
				this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, bpp, bitsAddr), 6);
				return;
			}

			case 'CreateDIBitmap': {
				const lpbmih = this.readArg(cpu, 1);
				const lpbInit = this.readArg(cpu, 3);
				const lpbmi = this.readArg(cpu, 4);
				const surface = (lpbInit !== 0 && (lpbmi !== 0 || lpbmih !== 0))
					? this.gdi.decodeDib(this.mem, lpbmi || lpbmih, lpbInit)
					: null;
				if (surface) {
					this.returnStdcall(cpu, this.gdi.createBitmapFromSurface(surface, 32), 6);
				} else {
					const w = lpbmih !== 0 ? Math.max(1, this.mem.readI32(lpbmih + 4)) : 16;
					const h = lpbmih !== 0 ? Math.max(1, Math.abs(this.mem.readI32(lpbmih + 8))) : 16;
					this.returnStdcall(cpu, this.gdi.createCompatibleBitmap(0, w, h), 6);
				}
				return;
			}

			case 'CreatePalette': {
				const lplgpl = this.readArg(cpu, 0);
				const count = lplgpl !== 0 ? this.mem.readU16(lplgpl + 2) : 0;
				const entries = new Uint32Array(count);
				for (let i = 0; i < count; i++) {
					entries[i] = this.mem.readU32(lplgpl + 4 + i * 4);
				}
				this.returnStdcall(cpu, this.gdi.createPalette(entries), 1);
				return;
			}

			case 'SelectPalette': {
				this.returnStdcall(cpu, this.gdi.selectObject(this.readArg(cpu, 0), this.readArg(cpu, 1)), 3);
				return;
			}

			case 'RealizePalette': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'CreateRectRgn': {
				this.returnStdcall(
					cpu,
					this.gdi.createRectRgn(
						this.readArg(cpu, 0) | 0,
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
					),
					4,
				);
				return;
			}

			case 'CreateRectRgnIndirect': {
				const lprc = this.readArg(cpu, 0);
				const h = lprc !== 0
					? this.gdi.createRectRgn(
						this.mem.readI32(lprc + 0),
						this.mem.readI32(lprc + 4),
						this.mem.readI32(lprc + 8),
						this.mem.readI32(lprc + 12),
					)
					: 0;
				this.returnStdcall(cpu, h, 1);
				return;
			}

			case 'SelectClipRgn': {
				this.returnStdcall(cpu, this.gdi.selectClipRgn(this.readArg(cpu, 0), this.readArg(cpu, 1)), 2);
				return;
			}

			case 'IntersectClipRect': {
				this.returnStdcall(
					cpu,
					this.gdi.intersectClipRect(
						this.readArg(cpu, 0),
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
						this.readArg(cpu, 4) | 0,
					),
					5,
				);
				return;
			}

			case 'ExcludeClipRect': {
				this.returnStdcall(cpu, 2, 5); // SIMPLEREGION
				return;
			}

			case 'GetClipBox': {
				const hdc = this.readArg(cpu, 0);
				const lprc = this.readArg(cpu, 1);
				const dc = this.gdi.getDc(hdc);
				const surf = dc ? this.gdi.getActiveSurface(dc) : null;
				if (dc && surf && lprc !== 0) {
					const r = dc.clipRect ?? { left: 0, top: 0, right: surf.width, bottom: surf.height };
					this.mem.writeU32(lprc + 0, r.left >>> 0);
					this.mem.writeU32(lprc + 4, r.top >>> 0);
					this.mem.writeU32(lprc + 8, r.right >>> 0);
					this.mem.writeU32(lprc + 12, r.bottom >>> 0);
					this.returnStdcall(cpu, 2, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'DeleteObject': {
				this.returnStdcall(cpu, this.gdi.deleteObject(this.readArg(cpu, 0)) ? 1 : 0, 1);
				return;
			}

			case 'SelectObject': {
				this.returnStdcall(cpu, this.gdi.selectObject(this.readArg(cpu, 0), this.readArg(cpu, 1)), 2);
				return;
			}

			case 'GetCurrentObject': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const uType = this.readArg(cpu, 1);
				let h = 0;
				if (dc) {
					if (uType === 1) h = dc.selectedPen; // OBJ_PEN
					else if (uType === 2) h = dc.selectedBrush; // OBJ_BRUSH
					else if (uType === 5) h = dc.selectedPalette; // OBJ_PAL
					else if (uType === 6) h = dc.selectedFont; // OBJ_FONT
					else if (uType === 7) h = dc.selectedBitmap; // OBJ_BITMAP
				}
				this.returnStdcall(cpu, h, 2);
				return;
			}

			case 'GetObjectA':
			case 'GetObjectW': {
				const hObj = this.readArg(cpu, 0);
				const cbBuffer = this.readArg(cpu, 1);
				const lpvObject = this.readArg(cpu, 2);
				const obj = this.gdi.getObject(hObj);
				if (!obj) {
					this.returnStdcall(cpu, 0, 3);
					return;
				}
				if (obj.kind === 'bitmap') {
					// BITMAP struct = 24 bytes
					if (lpvObject !== 0 && cbBuffer >= 24) {
						this.mem.writeU32(lpvObject + 0, 0); // bmType
						this.mem.writeU32(lpvObject + 4, obj.surface.width);
						this.mem.writeU32(lpvObject + 8, obj.surface.height);
						this.mem.writeU32(lpvObject + 12, obj.surface.width * 4);
						this.mem.writeU16(lpvObject + 16, 1); // bmPlanes
						this.mem.writeU16(lpvObject + 18, obj.bpp);
						this.mem.writeU32(lpvObject + 20, obj.dibBitsAddr ?? 0);
					}
					this.returnStdcall(cpu, 24, 3);
					return;
				}
				if (obj.kind === 'font') {
					const size = fn === 'GetObjectW' ? 92 : 60;
					if (lpvObject !== 0 && cbBuffer >= size) {
						this.mem.zero(lpvObject, size);
						this.mem.writeU32(lpvObject + 0, (-obj.height) >>> 0);
						this.mem.writeU32(lpvObject + 4, obj.width);
						this.mem.writeU32(lpvObject + 16, obj.weight);
						this.writeStr(lpvObject + 28, obj.faceName, fn === 'GetObjectW', 32);
					}
					this.returnStdcall(cpu, size, 3);
					return;
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'GetObjectType': {
				const obj = this.gdi.getObject(this.readArg(cpu, 0));
				let t = 0;
				if (obj) {
					if (obj.kind === 'pen') t = 1;
					else if (obj.kind === 'brush') t = 2;
					else if (obj.kind === 'palette') t = 5;
					else if (obj.kind === 'font') t = 6;
					else if (obj.kind === 'bitmap') t = 7;
					else if (obj.kind === 'region') t = 8;
				}
				this.returnStdcall(cpu, t, 1);
				return;
			}

			case 'SetTextColor': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.textColor : 0xffff_ffff;
				if (dc) dc.textColor = this.readArg(cpu, 1) & 0x00ff_ffff;
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetTextColor': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.textColor : 0xffff_ffff, 1);
				return;
			}

			case 'SetBkColor': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.bkColor : 0xffff_ffff;
				if (dc) dc.bkColor = this.readArg(cpu, 1) & 0x00ff_ffff;
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetBkColor': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.bkColor : 0xffff_ffff, 1);
				return;
			}

			case 'SetBkMode': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.bkMode : 0;
				if (dc) dc.bkMode = this.readArg(cpu, 1);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetBkMode': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.bkMode : 0, 1);
				return;
			}

			case 'SetTextAlign': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.textAlign : 0xffff_ffff;
				if (dc) dc.textAlign = this.readArg(cpu, 1);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetTextAlign': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.textAlign : 0, 1);
				return;
			}

			case 'SetROP2': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.rop2 : 0;
				if (dc) dc.rop2 = this.readArg(cpu, 1);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetROP2': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.rop2 : 13, 1);
				return;
			}

			case 'SetMapMode': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const prev = dc ? dc.mapMode : 0;
				if (dc) dc.mapMode = this.readArg(cpu, 1);
				this.returnStdcall(cpu, prev, 2);
				return;
			}

			case 'GetMapMode': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dc ? dc.mapMode : 1, 1);
				return;
			}

			case 'SetViewportOrgEx': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const lpPt = this.readArg(cpu, 3);
				if (dc) {
					if (lpPt !== 0) {
						this.mem.writeU32(lpPt + 0, dc.viewportOrgX >>> 0);
						this.mem.writeU32(lpPt + 4, dc.viewportOrgY >>> 0);
					}
					dc.viewportOrgX = x;
					dc.viewportOrgY = y;
					this.returnStdcall(cpu, 1, 4);
				} else {
					this.returnStdcall(cpu, 0, 4);
				}
				return;
			}

			case 'GetViewportOrgEx': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const lpPt = this.readArg(cpu, 1);
				if (dc && lpPt !== 0) {
					this.mem.writeU32(lpPt + 0, dc.viewportOrgX >>> 0);
					this.mem.writeU32(lpPt + 4, dc.viewportOrgY >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'SetWindowOrgEx': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const lpPt = this.readArg(cpu, 3);
				if (dc) {
					if (lpPt !== 0) {
						this.mem.writeU32(lpPt + 0, dc.windowOrgX >>> 0);
						this.mem.writeU32(lpPt + 4, dc.windowOrgY >>> 0);
					}
					dc.windowOrgX = x;
					dc.windowOrgY = y;
					this.returnStdcall(cpu, 1, 4);
				} else {
					this.returnStdcall(cpu, 0, 4);
				}
				return;
			}

			case 'GetWindowOrgEx': {
				const dc = this.gdi.getDc(this.readArg(cpu, 0));
				const lpPt = this.readArg(cpu, 1);
				if (dc && lpPt !== 0) {
					this.mem.writeU32(lpPt + 0, dc.windowOrgX >>> 0);
					this.mem.writeU32(lpPt + 4, dc.windowOrgY >>> 0);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			case 'SetBrushOrgEx': {
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'SetStretchBltMode': {
				this.returnStdcall(cpu, 3, 2); // COLORONCOLOR
				return;
			}

			case 'GetDeviceCaps': {
				const idx = this.readArg(cpu, 1);
				let val = 0;
				if (idx === 8) val = 1024; // HORZRES
				else if (idx === 10) val = 768; // VERTRES
				else if (idx === 12) val = 32; // BITSPIXEL
				else if (idx === 14) val = 1; // PLANES
				else if (idx === 88 || idx === 90) val = 96; // LOGPIXELSX / LOGPIXELSY
				else if (idx === 24) val = 0; // NUMCOLORS (truecolor)
				this.returnStdcall(cpu, val, 2);
				return;
			}

			case 'SetPixel':
			case 'SetPixelV': {
				const res = this.gdi.setPixel(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3),
				);
				this.returnStdcall(cpu, fn === 'SetPixelV' ? (res !== 0xffff_ffff ? 1 : 0) : res, 4);
				return;
			}

			case 'GetPixel': {
				this.returnStdcall(
					cpu,
					this.gdi.getPixel(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0),
					3,
				);
				return;
			}

			case 'MoveToEx': {
				const res = this.gdi.moveToEx(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0);
				const lpPt = this.readArg(cpu, 3);
				if (res && lpPt !== 0) {
					this.mem.writeU32(lpPt + 0, res.prevX >>> 0);
					this.mem.writeU32(lpPt + 4, res.prevY >>> 0);
				}
				this.returnStdcall(cpu, res ? 1 : 0, 4);
				return;
			}

			case 'LineTo': {
				this.returnStdcall(
					cpu,
					this.gdi.lineTo(this.readArg(cpu, 0), this.readArg(cpu, 1) | 0, this.readArg(cpu, 2) | 0) ? 1 : 0,
					3,
				);
				return;
			}

			case 'Polyline':
			case 'Polygon': {
				const hdc = this.readArg(cpu, 0);
				const lpPts = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2) | 0;
				const pts: Array<{ x: number; y: number }> = [];
				for (let i = 0; i < count && lpPts !== 0; i++) {
					pts.push({
						x: this.mem.readI32(lpPts + i * 8),
						y: this.mem.readI32(lpPts + i * 8 + 4),
					});
				}
				const ok = fn === 'Polygon' ? this.gdi.polygon(hdc, pts) : this.gdi.polyline(hdc, pts);
				this.returnStdcall(cpu, ok ? 1 : 0, 3);
				return;
			}

			case 'Rectangle': {
				this.returnStdcall(
					cpu,
					this.gdi.rectangle(
						this.readArg(cpu, 0),
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
						this.readArg(cpu, 4) | 0,
					) ? 1 : 0,
					5,
				);
				return;
			}

			case 'RoundRect': {
				this.returnStdcall(
					cpu,
					this.gdi.roundRect(
						this.readArg(cpu, 0),
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
						this.readArg(cpu, 4) | 0,
						this.readArg(cpu, 5) | 0,
						this.readArg(cpu, 6) | 0,
					) ? 1 : 0,
					7,
				);
				return;
			}

			case 'Ellipse': {
				this.returnStdcall(
					cpu,
					this.gdi.ellipse(
						this.readArg(cpu, 0),
						this.readArg(cpu, 1) | 0,
						this.readArg(cpu, 2) | 0,
						this.readArg(cpu, 3) | 0,
						this.readArg(cpu, 4) | 0,
					) ? 1 : 0,
					5,
				);
				return;
			}

			case 'TextOutA':
			case 'TextOutW': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const lpStr = this.readArg(cpu, 3);
				const count = this.readArg(cpu, 4) | 0;
				if (lpStr !== 0 && count > 0) {
					const text = this.readStr(lpStr, fn === 'TextOutW', count).slice(0, count);
					const ok = this.gdi.textOut(hdc, x, y, text);
					this.returnStdcall(cpu, ok ? 1 : 0, 5);
				} else {
					this.returnStdcall(cpu, 0, 5);
				}
				return;
			}

			case 'ExtTextOutA':
			case 'ExtTextOutW': {
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const options = this.readArg(cpu, 3);
				const lprc = this.readArg(cpu, 4);
				const lpStr = this.readArg(cpu, 5);
				const count = this.readArg(cpu, 6) | 0;
				const rect: GdiRect | null = lprc !== 0
					? {
						left: this.mem.readI32(lprc + 0),
						top: this.mem.readI32(lprc + 4),
						right: this.mem.readI32(lprc + 8),
						bottom: this.mem.readI32(lprc + 12),
					}
					: null;
				const text = lpStr !== 0 && count > 0 ? this.readStr(lpStr, fn === 'ExtTextOutW', count).slice(0, count) : '';
				const ok = this.gdi.extTextOut(hdc, x, y, options, rect, text);
				this.returnStdcall(cpu, ok ? 1 : 0, 8);
				return;
			}

			case 'GetTextExtentPoint32A':
			case 'GetTextExtentPoint32W':
			case 'GetTextExtentPointA':
			case 'GetTextExtentPointW': {
				const hdc = this.readArg(cpu, 0);
				const lpStr = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2) | 0;
				const lpSize = this.readArg(cpu, 3);
				const text = lpStr !== 0 && count > 0 ? this.readStr(lpStr, fn.endsWith('W'), count).slice(0, count) : '';
				const ext = this.gdi.getTextExtent(hdc, text);
				if (lpSize !== 0) {
					this.mem.writeU32(lpSize + 0, ext.cx);
					this.mem.writeU32(lpSize + 4, ext.cy);
				}
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'GetTextMetricsA':
			case 'GetTextMetricsW': {
				const hdc = this.readArg(cpu, 0);
				const lptm = this.readArg(cpu, 1);
				const isWide = fn === 'GetTextMetricsW';
				if (lptm !== 0) {
					const tm = this.gdi.getTextMetrics(hdc);
					this.mem.zero(lptm, isWide ? 60 : 56);
					this.mem.writeU32(lptm + 0, tm.tmHeight);
					this.mem.writeU32(lptm + 4, tm.tmAscent);
					this.mem.writeU32(lptm + 8, tm.tmDescent);
					this.mem.writeU32(lptm + 12, tm.tmInternalLeading);
					this.mem.writeU32(lptm + 16, tm.tmExternalLeading);
					this.mem.writeU32(lptm + 20, tm.tmAveCharWidth);
					this.mem.writeU32(lptm + 24, tm.tmMaxCharWidth);
					this.mem.writeU32(lptm + 28, tm.tmWeight);
				}
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'BitBlt': {
				const ok = this.gdi.bitBlt(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8),
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 9);
				return;
			}

			case 'StretchBlt': {
				const ok = this.gdi.stretchBlt(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.readArg(cpu, 9) | 0,
					this.readArg(cpu, 10),
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 11);
				return;
			}

			case 'PatBlt': {
				const ok = this.gdi.patBlt(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 6);
				return;
			}

			case 'TransparentBlt': {
				const ok = this.gdi.transparentBlt(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.readArg(cpu, 9) | 0,
					this.readArg(cpu, 10),
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 11);
				return;
			}

			case 'StretchDIBits': {
				const lines = this.gdi.stretchDiBits(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.mem,
					this.readArg(cpu, 9),
					this.readArg(cpu, 10),
					this.readArg(cpu, 12),
				);
				this.returnStdcall(cpu, lines, 13);
				return;
			}

			case 'SetDIBitsToDevice': {
				const lines = this.gdi.setDiBitsToDevice(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5) | 0,
					this.readArg(cpu, 6) | 0,
					this.mem,
					this.readArg(cpu, 9),
					this.readArg(cpu, 10),
				);
				this.returnStdcall(cpu, lines, 12);
				return;
			}

			case 'SetDIBits':
			case 'GetDIBits': {
				this.returnStdcall(cpu, this.readArg(cpu, 3), 7);
				return;
			}

			case 'AlphaBlend': {
				const ok = this.gdi.stretchBlt(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1) | 0,
					this.readArg(cpu, 2) | 0,
					this.readArg(cpu, 3) | 0,
					this.readArg(cpu, 4) | 0,
					this.readArg(cpu, 5),
					this.readArg(cpu, 6) | 0,
					this.readArg(cpu, 7) | 0,
					this.readArg(cpu, 8) | 0,
					this.readArg(cpu, 9) | 0,
					SRCCOPY,
				);
				this.returnStdcall(cpu, ok ? 1 : 0, 11);
				return;
			}

			case 'GdiFlush': {
				this.returnStdcall(cpu, 1, 0);
				return;
			}

			default:
				throw new Error(`Unimplemented gdi32.dll!${fn}`);
		}
	}

	// =========================================================================
	// msvcrt.dll (cdecl!)
	// =========================================================================
	private dispatchMsvcrt(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'malloc': {
				this.returnCdecl(cpu, this.mem.heapAlloc(this.readArg(cpu, 0), false));
				return;
			}

			case 'calloc': {
				const total = (this.readArg(cpu, 0) * this.readArg(cpu, 1)) >>> 0;
				this.returnCdecl(cpu, this.mem.heapAlloc(total, true));
				return;
			}

			case 'realloc': {
				const ptr = this.readArg(cpu, 0);
				const newSize = this.readArg(cpu, 1);
				if (ptr === 0) {
					this.returnCdecl(cpu, this.mem.heapAlloc(newSize, false));
					return;
				}
				const oldSize = this.mem.heapSize(ptr);
				const next = this.mem.heapAlloc(newSize, false);
				if (next !== 0 && oldSize > 0) {
					this.mem.writeBytes(next, this.mem.readBytes(ptr, Math.min(oldSize, newSize)));
					this.mem.heapFree(ptr);
				}
				this.returnCdecl(cpu, next);
				return;
			}

			case 'free': {
				this.mem.heapFree(this.readArg(cpu, 0));
				this.returnCdecl(cpu, 0);
				return;
			}

			case 'memcpy':
			case 'memmove': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (len > 0) {
					this.mem.writeBytes(dst, this.mem.readBytes(src, len));
				}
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

			case 'memcmp': {
				const a = this.mem.readBytes(this.readArg(cpu, 0), this.readArg(cpu, 2));
				const b = this.mem.readBytes(this.readArg(cpu, 1), this.readArg(cpu, 2));
				let diff = 0;
				for (let i = 0; i < a.length; i++) {
					if (a[i] !== b[i]) {
						diff = a[i] - b[i];
						break;
					}
				}
				this.returnCdecl(cpu, diff >>> 0);
				return;
			}

			case 'strlen': {
				const str = this.readArg(cpu, 0);
				this.returnCdecl(cpu, str === 0 ? 0 : this.mem.readCString(str).length);
				return;
			}

			case 'wcslen': {
				const str = this.readArg(cpu, 0);
				this.returnCdecl(cpu, str === 0 ? 0 : this.mem.readWString(str).length);
				return;
			}

			case 'strcpy':
			case 'wcscpy': {
				const isWide = fn === 'wcscpy';
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				this.writeStr(dst, this.readStr(src, isWide), isWide);
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'strncpy':
			case 'wcsncpy': {
				const isWide = fn === 'wcsncpy';
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				const s = this.readStr(src, isWide, n);
				for (let i = 0; i < n; i++) {
					const code = i < s.length ? s.charCodeAt(i) : 0;
					if (isWide) this.mem.writeU16(dst + i * 2, code);
					else this.mem.writeU8(dst + i, code & 0xff);
				}
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'strcat':
			case 'wcscat': {
				const isWide = fn === 'wcscat';
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				this.writeStr(dst, this.readStr(dst, isWide) + this.readStr(src, isWide), isWide);
				this.returnCdecl(cpu, dst);
				return;
			}

			case 'strcmp':
			case 'wcscmp':
			case 'stricmp':
			case '_stricmp': {
				const isWide = fn === 'wcscmp';
				const ci = fn.includes('stricmp');
				let a = this.readStr(this.readArg(cpu, 0), isWide);
				let b = this.readStr(this.readArg(cpu, 1), isWide);
				if (ci) {
					a = a.toLowerCase();
					b = b.toLowerCase();
				}
				this.returnCdecl(cpu, (a < b ? -1 : a > b ? 1 : 0) >>> 0);
				return;
			}

			case 'strncmp': {
				const n = this.readArg(cpu, 2);
				const a = this.mem.readCString(this.readArg(cpu, 0), n).slice(0, n);
				const b = this.mem.readCString(this.readArg(cpu, 1), n).slice(0, n);
				this.returnCdecl(cpu, (a < b ? -1 : a > b ? 1 : 0) >>> 0);
				return;
			}

			case 'strchr':
			case 'strrchr': {
				const strPtr = this.readArg(cpu, 0);
				const ch = String.fromCharCode(this.readArg(cpu, 1) & 0xff);
				const s = this.mem.readCString(strPtr);
				const idx = fn === 'strrchr' ? s.lastIndexOf(ch) : s.indexOf(ch);
				this.returnCdecl(cpu, idx >= 0 ? (strPtr + idx) >>> 0 : 0);
				return;
			}

			case 'strstr': {
				const hPtr = this.readArg(cpu, 0);
				const nPtr = this.readArg(cpu, 1);
				const idx = this.mem.readCString(hPtr).indexOf(this.mem.readCString(nPtr));
				this.returnCdecl(cpu, idx >= 0 ? (hPtr + idx) >>> 0 : 0);
				return;
			}

			case 'puts': {
				const s = this.mem.readCString(this.readArg(cpu, 0));
				this.writeStdout(`${s}\n`);
				this.returnCdecl(cpu, s.length + 1);
				return;
			}

			case 'putchar': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.writeStdout(String.fromCharCode(c));
				this.returnCdecl(cpu, c);
				return;
			}

			case 'printf': {
				const fmt = this.mem.readCString(this.readArg(cpu, 0));
				const out = this.formatPrintf(fmt, false, (i) => this.readArg(cpu, 1 + i));
				this.writeStdout(out);
				this.returnCdecl(cpu, out.length);
				return;
			}

			case 'sprintf':
			case 'swprintf': {
				const isWide = fn === 'swprintf';
				const dst = this.readArg(cpu, 0);
				const fmt = this.readStr(this.readArg(cpu, 1), isWide);
				const out = this.formatPrintf(fmt, isWide, (i) => this.readArg(cpu, 2 + i));
				const written = this.writeStr(dst, out, isWide);
				this.returnCdecl(cpu, written);
				return;
			}

			case '_snprintf':
			case 'snprintf': {
				const dst = this.readArg(cpu, 0);
				const count = this.readArg(cpu, 1);
				const fmt = this.mem.readCString(this.readArg(cpu, 2));
				const out = this.formatPrintf(fmt, false, (i) => this.readArg(cpu, 3 + i));
				const written = count > 0 ? this.mem.writeCString(dst, out, count) : 0;
				this.returnCdecl(cpu, written);
				return;
			}

			case 'atoi':
			case 'atol': {
				const s = this.mem.readCString(this.readArg(cpu, 0)).trim();
				this.returnCdecl(cpu, (parseInt(s, 10) || 0) >>> 0);
				return;
			}

			case 'srand': {
				this.randSeed = this.readArg(cpu, 0) >>> 0;
				this.returnCdecl(cpu, 0);
				return;
			}

			case 'rand': {
				this.randSeed = (Math.imul(this.randSeed, 214013) + 2531011) >>> 0;
				this.returnCdecl(cpu, (this.randSeed >>> 16) & 0x7fff);
				return;
			}

			case 'time': {
				const pTime = this.readArg(cpu, 0);
				const sec = Math.floor(Date.now() / 1000) >>> 0;
				if (pTime !== 0) this.mem.writeU32(pTime, sec);
				this.returnCdecl(cpu, sec);
				return;
			}

			case 'clock': {
				this.returnCdecl(cpu, (Date.now() - this.startTimeMs) >>> 0);
				return;
			}

			case 'abs':
			case 'labs': {
				this.returnCdecl(cpu, Math.abs(this.readArg(cpu, 0) | 0) >>> 0);
				return;
			}

			case 'tolower': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.returnCdecl(cpu, c >= 65 && c <= 90 ? c + 32 : c);
				return;
			}

			case 'toupper': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.returnCdecl(cpu, c >= 97 && c <= 122 ? c - 32 : c);
				return;
			}

			case '_initterm':
			case '__set_app_type':
			case '_controlfp':
			case '_cexit':
			case '_c_exit':
			case '_XcptFilter': {
				this.returnCdecl(cpu, 0);
				return;
			}

			case '__p__fmode': {
				if (this.fmodeAddr === 0) this.fmodeAddr = this.mem.heapAlloc(4, true);
				this.returnCdecl(cpu, this.fmodeAddr);
				return;
			}

			case '__p__commode': {
				if (this.commodeAddr === 0) this.commodeAddr = this.mem.heapAlloc(4, true);
				this.returnCdecl(cpu, this.commodeAddr);
				return;
			}

			case '__getmainargs':
			case '__wgetmainargs': {
				const pArgc = this.readArg(cpu, 0);
				const pArgv = this.readArg(cpu, 1);
				const pEnv = this.readArg(cpu, 2);
				const isWide = fn === '__wgetmainargs';
				const arg0 = isWide ? this.mem.allocStaticStringW(this.mainModulePath) : this.mem.allocStaticStringA(this.mainModulePath);
				const argv = this.mem.heapAlloc(8, true);
				this.mem.writeU32(argv, arg0);
				const envp = this.mem.heapAlloc(4, true);
				if (pArgc !== 0) this.mem.writeU32(pArgc, 1);
				if (pArgv !== 0) this.mem.writeU32(pArgv, argv);
				if (pEnv !== 0) this.mem.writeU32(pEnv, envp);
				this.returnCdecl(cpu, 0);
				return;
			}

			case 'exit':
			case '_exit':
			case '_amsg_exit': {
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

	// =========================================================================
	// advapi32.dll (wired directly to NtKernel / NtRegistry)
	// =========================================================================
	private resolveHkeyPrefix(hKey: number): string | null {
		const u = hKey >>> 0;
		if (u === HKEY_CLASSES_ROOT) return 'HKCR';
		if (u === HKEY_CURRENT_USER) return 'HKCU';
		if (u === HKEY_LOCAL_MACHINE) return 'HKLM';
		if (u === HKEY_USERS) return 'HKU';
		const opened = this.regHandles.get(u);
		return opened ? opened.keyPath : null;
	}

	private async dispatchAdvapi32(cpu: X86Cpu, fn: string): Promise<void> {
		switch (fn) {
			case 'RegOpenKeyA':
			case 'RegOpenKeyW':
			case 'RegOpenKeyExA':
			case 'RegOpenKeyExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 5 : 3;
				const hKey = this.readArg(cpu, 0);
				const lpSubKey = this.readArg(cpu, 1);
				const phkResult = isEx ? this.readArg(cpu, 4) : this.readArg(cpu, 2);

				const basePath = this.resolveHkeyPrefix(hKey);
				if (!basePath) {
					this.returnStdcall(cpu, 6, argc); // ERROR_INVALID_HANDLE
					return;
				}
				const subKey = lpSubKey !== 0 ? this.readStr(lpSubKey, isWide) : '';
				const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
				const res = this.kernel.NtOpenKey(fullPath);
				if (!ntSuccess(res.status)) {
					this.returnStdcall(cpu, 2, argc); // ERROR_FILE_NOT_FOUND
					return;
				}
				const guestHkey = this.nextGuestRegHandle;
				this.nextGuestRegHandle += 4;
				this.regHandles.set(guestHkey, { ntHandle: res.handle, keyPath: fullPath });
				if (phkResult !== 0) this.mem.writeU32(phkResult, guestHkey);
				this.returnStdcall(cpu, 0, argc);
				return;
			}

			case 'RegCreateKeyA':
			case 'RegCreateKeyW':
			case 'RegCreateKeyExA':
			case 'RegCreateKeyExW': {
				const isEx = fn.includes('Ex');
				const isWide = fn.endsWith('W');
				const argc = isEx ? 9 : 3;
				const hKey = this.readArg(cpu, 0);
				const lpSubKey = this.readArg(cpu, 1);
				const phkResult = isEx ? this.readArg(cpu, 7) : this.readArg(cpu, 2);
				const lpdwDisp = isEx ? this.readArg(cpu, 8) : 0;

				const basePath = this.resolveHkeyPrefix(hKey);
				if (!basePath) {
					this.returnStdcall(cpu, 6, argc);
					return;
				}
				const subKey = lpSubKey !== 0 ? this.readStr(lpSubKey, isWide) : '';
				const fullPath = subKey ? `${basePath}\\${subKey}` : basePath;
				const res = this.kernel.NtCreateKey(fullPath);
				if (!ntSuccess(res.status)) {
					this.returnStdcall(cpu, 87, argc); // ERROR_INVALID_PARAMETER
					return;
				}
				const guestHkey = this.nextGuestRegHandle;
				this.nextGuestRegHandle += 4;
				this.regHandles.set(guestHkey, { ntHandle: res.handle, keyPath: fullPath });
				if (phkResult !== 0) this.mem.writeU32(phkResult, guestHkey);
				if (lpdwDisp !== 0) this.mem.writeU32(lpdwDisp, res.created ? 1 : 2);
				this.returnStdcall(cpu, 0, argc);
				return;
			}

			case 'RegQueryValueExA':
			case 'RegQueryValueExW': {
				const isWide = fn === 'RegQueryValueExW';
				const hKey = this.readArg(cpu, 0) >>> 0;
				const lpValueName = this.readArg(cpu, 1);
				const lpType = this.readArg(cpu, 3);
				const lpData = this.readArg(cpu, 4);
				const lpcbData = this.readArg(cpu, 5);

				const rec = this.regHandles.get(hKey);
				if (!rec) {
					this.returnStdcall(cpu, 6, 6);
					return;
				}
				const valueName = lpValueName !== 0 ? this.readStr(lpValueName, isWide) : '';
				const res = this.kernel.NtQueryValueKey(rec.ntHandle, valueName);
				if (!ntSuccess(res.status) || !res.value) {
					this.returnStdcall(cpu, 2, 6);
					return;
				}

				const val = res.value;
				if (lpType !== 0) this.mem.writeU32(lpType, val.type);

				let encoded: Uint8Array;
				if (val.type === RegValueType.REG_SZ || val.type === RegValueType.REG_EXPAND_SZ) {
					if (isWide) {
						const buf = new Uint8Array((val.data.length + 1) * 2);
						const dv = new DataView(buf.buffer);
						for (let i = 0; i < val.data.length; i++) dv.setUint16(i * 2, val.data.charCodeAt(i), true);
						encoded = buf;
					} else {
						const buf = new Uint8Array(val.data.length + 1);
						for (let i = 0; i < val.data.length; i++) buf[i] = val.data.charCodeAt(i) & 0xff;
						buf[val.data.length] = 0;
						encoded = buf;
					}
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
				this.returnStdcall(cpu, 0, 6);
				return;
			}

			case 'RegSetValueExA':
			case 'RegSetValueExW': {
				const isWide = fn === 'RegSetValueExW';
				const hKey = this.readArg(cpu, 0) >>> 0;
				const lpValueName = this.readArg(cpu, 1);
				const dwType = this.readArg(cpu, 3);
				const lpData = this.readArg(cpu, 4);
				const cbData = this.readArg(cpu, 5);

				const rec = this.regHandles.get(hKey);
				if (!rec) {
					this.returnStdcall(cpu, 6, 6);
					return;
				}
				const valueName = lpValueName !== 0 ? this.readStr(lpValueName, isWide) : '';
				let regVal: RegValue;
				if (dwType === RegValueType.REG_DWORD && lpData !== 0 && cbData >= 4) {
					regVal = { type: RegValueType.REG_DWORD, data: this.mem.readU32(lpData) };
				} else if (dwType === RegValueType.REG_SZ || dwType === RegValueType.REG_EXPAND_SZ) {
					const maxChars = isWide ? Math.floor(cbData / 2) : cbData;
					const str = lpData !== 0 ? this.readStr(lpData, isWide, maxChars) : '';
					regVal = {
						type: dwType === RegValueType.REG_EXPAND_SZ ? RegValueType.REG_EXPAND_SZ : RegValueType.REG_SZ,
						data: str,
					};
				} else {
					const bytes = lpData !== 0 && cbData > 0 ? this.mem.readBytes(lpData, cbData) : new Uint8Array(0);
					regVal = { type: RegValueType.REG_BINARY, data: bytes };
				}

				const st = await this.kernel.NtSetValueKey(rec.ntHandle, valueName, regVal);
				this.returnStdcall(cpu, ntSuccess(st) ? 0 : 87, 6);
				return;
			}

			case 'RegDeleteValueA':
			case 'RegDeleteValueW': {
				const hKey = this.readArg(cpu, 0) >>> 0;
				const lpValueName = this.readArg(cpu, 1);
				const rec = this.regHandles.get(hKey);
				if (!rec) {
					this.returnStdcall(cpu, 6, 2);
					return;
				}
				const valueName = lpValueName !== 0 ? this.readStr(lpValueName, fn === 'RegDeleteValueW') : '';
				const ok = this.kernel.registry.deleteValue(rec.keyPath, valueName);
				this.returnStdcall(cpu, ok ? 0 : 2, 2);
				return;
			}

			case 'RegDeleteKeyA':
			case 'RegDeleteKeyW': {
				const hKey = this.readArg(cpu, 0);
				const lpSubKey = this.readArg(cpu, 1);
				const base = this.resolveHkeyPrefix(hKey);
				if (!base) {
					this.returnStdcall(cpu, 6, 2);
					return;
				}
				const sub = lpSubKey !== 0 ? this.readStr(lpSubKey, fn === 'RegDeleteKeyW') : '';
				const ok = this.kernel.registry.deleteKey(sub ? `${base}\\${sub}` : base);
				this.returnStdcall(cpu, ok ? 0 : 2, 2);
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

			case 'GetUserNameA':
			case 'GetUserNameW': {
				const isWide = fn === 'GetUserNameW';
				const lpBuf = this.readArg(cpu, 0);
				const pcbBuf = this.readArg(cpu, 1);
				const user = this.env.get('USERNAME') ?? 'user';
				const maxChars = pcbBuf !== 0 ? this.mem.readU32(pcbBuf) : 0;
				if (pcbBuf !== 0) this.mem.writeU32(pcbBuf, user.length + 1);
				if (lpBuf !== 0 && maxChars > user.length) {
					this.writeStr(lpBuf, user, isWide, maxChars);
					this.returnStdcall(cpu, 1, 2);
				} else {
					this.returnStdcall(cpu, 0, 2);
				}
				return;
			}

			default:
				throw new Error(`Unimplemented advapi32.dll!${fn}`);
		}
	}

	// =========================================================================
	// shell32.dll
	// =========================================================================
	private dispatchShell32(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'ShellAboutA':
			case 'ShellAboutW': {
				const isWide = fn === 'ShellAboutW';
				const hwnd = this.readArg(cpu, 0);
				const szApp = this.readStr(this.readArg(cpu, 1), isWide);
				const szOther = this.readStr(this.readArg(cpu, 2), isWide);
				const event: Win32MessageBoxEvent = {
					hwnd,
					caption: `About ${szApp || 'Application'}`,
					text: szOther || `${szApp}\nvibeOS LiberNT Win32 HLE`,
					type: 0x0040, // MB_ICONINFORMATION
				};
				this.messageBoxes.push(event);
				this.callbacks.onMessageBox?.(event);
				this.returnStdcall(cpu, 1, 4);
				return;
			}

			case 'ShellExecuteA':
			case 'ShellExecuteW': {
				this.returnStdcall(cpu, 42, 6); // > 32 indicates success
				return;
			}

			case 'DragAcceptFiles': {
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'DragQueryFileA':
			case 'DragQueryFileW': {
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			case 'DragFinish': {
				this.returnStdcall(cpu, 0, 1);
				return;
			}

			case 'ExtractIconA':
			case 'ExtractIconW': {
				this.returnStdcall(cpu, 0x0001_0002, 3);
				return;
			}

			default:
				throw new Error(`Unimplemented shell32.dll!${fn}`);
		}
	}

	// =========================================================================
	// comctl32.dll
	// =========================================================================
	private dispatchComctl32(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'InitCommonControls': {
				this.returnStdcall(cpu, 0, 0);
				return;
			}

			case 'InitCommonControlsEx': {
				this.returnStdcall(cpu, 1, 1);
				return;
			}

			case 'CreateStatusWindowA':
			case 'CreateStatusWindowW': {
				const style = this.readArg(cpu, 0);
				const lpszText = this.readArg(cpu, 1);
				const hwndParent = this.readArg(cpu, 2);
				const wID = this.readArg(cpu, 3);
				const text = this.readStr(lpszText, fn === 'CreateStatusWindowW');
				const parent = this.windows.get(hwndParent);
				const w = parent ? parent.width : 320;
				const h = 20;
				const y = parent ? Math.max(0, parent.height - h) : 0;
				const hwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const surface = createSurface(w, h, this.gdi.getSysColor(15));
				this.windows.set(hwnd, {
					hwnd,
					parentHwnd: hwndParent,
					className: 'msctls_statusbar32',
					isStandardControl: true,
					text,
					x: 0,
					y,
					width: w,
					height: h,
					style: style | WS_CHILD,
					exStyle: 0,
					controlId: wID,
					visible: (style & WS_VISIBLE) !== 0,
					enabled: true,
					wndProc: 0,
					hMenu: 0,
					framebuffer: surface.rgba,
					surface,
					dirty: true,
					userData: 0,
					checkedState: 0,
					extraBytes: new Map(),
				});
				this.emitWindowTree();
				this.returnStdcall(cpu, hwnd, 4);
				return;
			}

			case 'DrawStatusTextA':
			case 'DrawStatusTextW': {
				const hdc = this.readArg(cpu, 0);
				const lprc = this.readArg(cpu, 1);
				const text = this.readStr(this.readArg(cpu, 2), fn === 'DrawStatusTextW');
				if (lprc !== 0) {
					const r: GdiRect = {
						left: this.mem.readI32(lprc + 0),
						top: this.mem.readI32(lprc + 4),
						right: this.mem.readI32(lprc + 8),
						bottom: this.mem.readI32(lprc + 12),
					};
					this.gdi.drawText(hdc, text, r, DT_SINGLELINE | DT_VCENTER);
				}
				this.returnStdcall(cpu, 0, 4);
				return;
			}

			default:
				throw new Error(`Unimplemented comctl32.dll!${fn}`);
		}
	}

	// =========================================================================
	// ddraw.dll (DirectDrawCreate + IDirectDraw & IDirectDrawSurface COM vtables)
	// =========================================================================
	private ensureDirectDrawVtables(): void {
		if (this.ddVtableAddr === 0) {
			const ddMethods = [
				'IDirectDraw::QueryInterface',
				'IDirectDraw::AddRef',
				'IDirectDraw::Release',
				'IDirectDraw::Compact',
				'IDirectDraw::CreateClipper',
				'IDirectDraw::CreatePalette',
				'IDirectDraw::CreateSurface',
				'IDirectDraw::DuplicateSurface',
				'IDirectDraw::EnumDisplayModes',
				'IDirectDraw::EnumSurfaces',
				'IDirectDraw::FlipToGDISurface',
				'IDirectDraw::GetCaps',
				'IDirectDraw::GetDisplayMode',
				'IDirectDraw::GetFourCCCodes',
				'IDirectDraw::GetGDISurface',
				'IDirectDraw::GetMonitorFrequency',
				'IDirectDraw::GetScanLine',
				'IDirectDraw::GetVerticalBlankStatus',
				'IDirectDraw::Initialize',
				'IDirectDraw::RestoreDisplayMode',
				'IDirectDraw::SetCooperativeLevel',
				'IDirectDraw::SetDisplayMode',
				'IDirectDraw::WaitForVerticalBlank',
			];
			this.ddVtableAddr = this.mem.heapAlloc(ddMethods.length * 4, true);
			for (let i = 0; i < ddMethods.length; i++) {
				const entry = this.imports.register('ddraw.dll', ddMethods[i]);
				this.mem.writeU32(this.ddVtableAddr + i * 4, entry.thunkAddr);
			}
		}

		if (this.ddsVtableAddr === 0) {
			const ddsMethods = [
				'IDirectDrawSurface::QueryInterface',
				'IDirectDrawSurface::AddRef',
				'IDirectDrawSurface::Release',
				'IDirectDrawSurface::AddAttachedSurface',
				'IDirectDrawSurface::AddOverlayDirtyRect',
				'IDirectDrawSurface::Blt',
				'IDirectDrawSurface::BltBatch',
				'IDirectDrawSurface::BltFast',
				'IDirectDrawSurface::DeleteAttachedSurface',
				'IDirectDrawSurface::EnumAttachedSurfaces',
				'IDirectDrawSurface::EnumOverlayZOrders',
				'IDirectDrawSurface::Flip',
				'IDirectDrawSurface::GetAttachedSurface',
				'IDirectDrawSurface::GetBltStatus',
				'IDirectDrawSurface::GetCaps',
				'IDirectDrawSurface::GetClipper',
				'IDirectDrawSurface::GetColorKey',
				'IDirectDrawSurface::GetDC',
				'IDirectDrawSurface::GetFlipStatus',
				'IDirectDrawSurface::GetOverlayPosition',
				'IDirectDrawSurface::GetPalette',
				'IDirectDrawSurface::GetPixelFormat',
				'IDirectDrawSurface::GetSurfaceDesc',
				'IDirectDrawSurface::Initialize',
				'IDirectDrawSurface::IsLost',
				'IDirectDrawSurface::Lock',
				'IDirectDrawSurface::ReleaseDC',
				'IDirectDrawSurface::Restore',
				'IDirectDrawSurface::SetClipper',
				'IDirectDrawSurface::SetColorKey',
				'IDirectDrawSurface::SetOverlayPosition',
				'IDirectDrawSurface::SetPalette',
				'IDirectDrawSurface::Unlock',
				'IDirectDrawSurface::UpdateOverlay',
				'IDirectDrawSurface::UpdateOverlayDisplay',
				'IDirectDrawSurface::UpdateOverlayZOrder',
			];
			this.ddsVtableAddr = this.mem.heapAlloc(ddsMethods.length * 4, true);
			for (let i = 0; i < ddsMethods.length; i++) {
				const entry = this.imports.register('ddraw.dll', ddsMethods[i]);
				this.mem.writeU32(this.ddsVtableAddr + i * 4, entry.thunkAddr);
			}
		}
	}

	private presentDirectDrawSurface(surf: DirectDrawSurfaceObject): void {
		const win = surf.dd.hwnd !== 0
			? this.windows.get(surf.dd.hwnd)
			: this.windows.values().next().value;
		if (!win) return;
		if (win.width !== surf.width || win.height !== surf.height) {
			this.resizeWindowSurface(win, win.x, win.y, surf.width, surf.height);
		}
		const bpp = surf.bpp;
		const dst = win.framebuffer;
		for (let y = 0; y < surf.height; y++) {
			const rowAddr = surf.pixelAddr + y * surf.pitch;
			for (let x = 0; x < surf.width; x++) {
				let r = 0;
				let g = 0;
				let b = 0;
				if (bpp === 32) {
					const off = rowAddr + x * 4;
					b = this.mem.readU8(off);
					g = this.mem.readU8(off + 1);
					r = this.mem.readU8(off + 2);
				} else if (bpp === 24) {
					const off = rowAddr + x * 3;
					b = this.mem.readU8(off);
					g = this.mem.readU8(off + 1);
					r = this.mem.readU8(off + 2);
				} else if (bpp === 16) {
					const px = this.mem.readU16(rowAddr + x * 2);
					r = ((px >>> 11) & 0x1f) * 8;
					g = ((px >>> 5) & 0x3f) * 4;
					b = (px & 0x1f) * 8;
				} else {
					const idx = this.mem.readU8(rowAddr + x);
					r = g = b = idx;
				}
				const dOff = (y * surf.width + x) * 4;
				dst[dOff] = r;
				dst[dOff + 1] = g;
				dst[dOff + 2] = b;
				dst[dOff + 3] = 255;
			}
		}
		this.emitFramebuffer(win);
	}

	private dispatchDirectDraw(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'DirectDrawCreate':
			case 'DirectDrawCreateEx': {
				const argc = fn === 'DirectDrawCreateEx' ? 4 : 3;
				const ppDD = this.readArg(cpu, 1);
				if (ppDD === 0) {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, argc);
					return;
				}
				this.ensureDirectDrawVtables();
				const objAddr = this.mem.heapAlloc(8, true);
				this.mem.writeU32(objAddr, this.ddVtableAddr);
				this.ddObjects.set(objAddr, {
					objAddr,
					refCount: 1,
					hwnd: 0,
					width: 640,
					height: 480,
					bpp: 32,
				});
				this.mem.writeU32(ppDD, objAddr);
				this.returnStdcall(cpu, DD_OK, argc);
				return;
			}

			case 'IDirectDraw::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const dd = this.ddObjects.get(self);
				if (dd && ppv !== 0) {
					dd.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, DD_OK, 3);
				} else {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 3);
				}
				return;
			}

			case 'IDirectDraw::AddRef': {
				const dd = this.ddObjects.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, dd ? ++dd.refCount : 1, 1);
				return;
			}

			case 'IDirectDraw::Release': {
				const self = this.readArg(cpu, 0);
				const dd = this.ddObjects.get(self);
				if (!dd) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				dd.refCount = Math.max(0, dd.refCount - 1);
				if (dd.refCount === 0) {
					this.ddObjects.delete(self);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, dd.refCount, 1);
				return;
			}

			case 'IDirectDraw::SetCooperativeLevel': {
				const dd = this.ddObjects.get(this.readArg(cpu, 0));
				const hwnd = this.readArg(cpu, 1);
				if (dd) dd.hwnd = hwnd;
				this.returnStdcall(cpu, DD_OK, 3);
				return;
			}

			case 'IDirectDraw::SetDisplayMode': {
				const dd = this.ddObjects.get(this.readArg(cpu, 0));
				const w = this.readArg(cpu, 1);
				const h = this.readArg(cpu, 2);
				const bpp = this.readArg(cpu, 3);
				if (dd) {
					if (w > 0) dd.width = w;
					if (h > 0) dd.height = h;
					if (bpp > 0) dd.bpp = bpp;
				}
				this.returnStdcall(cpu, DD_OK, 4);
				return;
			}

			case 'IDirectDraw::RestoreDisplayMode':
			case 'IDirectDraw::Compact':
			case 'IDirectDraw::FlipToGDISurface': {
				this.returnStdcall(cpu, DD_OK, 1);
				return;
			}

			case 'IDirectDraw::WaitForVerticalBlank': {
				this.returnStdcall(cpu, DD_OK, 3);
				return;
			}

			case 'IDirectDraw::CreateSurface': {
				// (this, lpDDSurfaceDesc, lplpDDSurface, pUnkOuter)
				const dd = this.ddObjects.get(this.readArg(cpu, 0));
				const lpDesc = this.readArg(cpu, 1);
				const ppSurf = this.readArg(cpu, 2);
				if (!dd || lpDesc === 0 || ppSurf === 0) {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 4);
					return;
				}
				this.ensureDirectDrawVtables();
				// DDSURFACEDESC: dwSize(0), dwFlags(4), dwHeight(8), dwWidth(12), lPitch(16), dwBackBufferCount(20), ddsCaps(104)
				const dwFlags = this.mem.readU32(lpDesc + 4);
				const h = (dwFlags & 0x0002) !== 0 ? (this.mem.readU32(lpDesc + 8) || dd.height) : dd.height;
				const w = (dwFlags & 0x0004) !== 0 ? (this.mem.readU32(lpDesc + 12) || dd.width) : dd.width;
				const caps = this.mem.readU32(lpDesc + 104);
				const isPrimary = (caps & 0x0000_0200) !== 0; // DDSCAPS_PRIMARYSURFACE
				const bytesPerPx = Math.max(1, dd.bpp >>> 3);
				const pitch = w * bytesPerPx;
				const pixelAddr = this.mem.heapAlloc(Math.max(4, pitch * h), true);
				const objAddr = this.mem.heapAlloc(8, true);
				this.mem.writeU32(objAddr, this.ddsVtableAddr);

				let backBuffer: DirectDrawSurfaceObject | null = null;
				if (isPrimary && (dwFlags & 0x0020) !== 0) { // DDSD_BACKBUFFERCOUNT
					const bbPixelAddr = this.mem.heapAlloc(Math.max(4, pitch * h), true);
					const bbObjAddr = this.mem.heapAlloc(8, true);
					this.mem.writeU32(bbObjAddr, this.ddsVtableAddr);
					backBuffer = {
						objAddr: bbObjAddr,
						refCount: 1,
						dd,
						width: w,
						height: h,
						bpp: dd.bpp,
						pitch,
						pixelAddr: bbPixelAddr,
						isPrimary: false,
						backBuffer: null,
						colorKey: 0,
					};
					this.ddsObjects.set(bbObjAddr, backBuffer);
				}

				const surf: DirectDrawSurfaceObject = {
					objAddr,
					refCount: 1,
					dd,
					width: w,
					height: h,
					bpp: dd.bpp,
					pitch,
					pixelAddr,
					isPrimary,
					backBuffer,
					colorKey: 0,
				};
				this.ddsObjects.set(objAddr, surf);
				this.mem.writeU32(ppSurf, objAddr);
				this.returnStdcall(cpu, DD_OK, 4);
				return;
			}

			// IDirectDrawSurface methods
			case 'IDirectDrawSurface::QueryInterface': {
				const self = this.readArg(cpu, 0);
				const ppv = this.readArg(cpu, 2);
				const s = this.ddsObjects.get(self);
				if (s && ppv !== 0) {
					s.refCount++;
					this.mem.writeU32(ppv, self);
					this.returnStdcall(cpu, DD_OK, 3);
				} else {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 3);
				}
				return;
			}

			case 'IDirectDrawSurface::AddRef': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				this.returnStdcall(cpu, s ? ++s.refCount : 1, 1);
				return;
			}

			case 'IDirectDrawSurface::Release': {
				const self = this.readArg(cpu, 0);
				const s = this.ddsObjects.get(self);
				if (!s) {
					this.returnStdcall(cpu, 0, 1);
					return;
				}
				s.refCount = Math.max(0, s.refCount - 1);
				if (s.refCount === 0) {
					this.ddsObjects.delete(self);
					this.mem.heapFree(s.pixelAddr);
					this.mem.heapFree(self);
				}
				this.returnStdcall(cpu, s.refCount, 1);
				return;
			}

			case 'IDirectDrawSurface::Lock': {
				// (this, lpDestRect, lpDDSurfaceDesc, dwFlags, hEvent)
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				const lpDesc = this.readArg(cpu, 2);
				if (!s || lpDesc === 0) {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 5);
					return;
				}
				this.mem.writeU32(lpDesc + 8, s.height);
				this.mem.writeU32(lpDesc + 12, s.width);
				this.mem.writeU32(lpDesc + 16, s.pitch);
				this.mem.writeU32(lpDesc + 36, s.pixelAddr); // lpSurface
				this.returnStdcall(cpu, DD_OK, 5);
				return;
			}

			case 'IDirectDrawSurface::Unlock': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				if (s && s.isPrimary) {
					this.presentDirectDrawSurface(s);
				}
				this.returnStdcall(cpu, DD_OK, 2);
				return;
			}

			case 'IDirectDrawSurface::Flip': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				if (s && s.backBuffer) {
					const tmp = s.pixelAddr;
					s.pixelAddr = s.backBuffer.pixelAddr;
					s.backBuffer.pixelAddr = tmp;
					this.presentDirectDrawSurface(s);
				} else if (s) {
					this.presentDirectDrawSurface(s);
				}
				this.returnStdcall(cpu, DD_OK, 3);
				return;
			}

			case 'IDirectDrawSurface::GetAttachedSurface': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				const ppOut = this.readArg(cpu, 2);
				if (s && s.backBuffer && ppOut !== 0) {
					this.mem.writeU32(ppOut, s.backBuffer.objAddr);
					this.returnStdcall(cpu, DD_OK, 3);
				} else {
					this.returnStdcall(cpu, DDERR_INVALIDPARAMS, 3);
				}
				return;
			}

			case 'IDirectDrawSurface::Blt': {
				// (this, lpDestRect, lpDDSrcSurface, lpSrcRect, dwFlags, lpDDBltFx)
				const dst = this.ddsObjects.get(this.readArg(cpu, 0));
				const lpDstRect = this.readArg(cpu, 1);
				const src = this.ddsObjects.get(this.readArg(cpu, 2));
				const lpSrcRect = this.readArg(cpu, 3);
				const dwFlags = this.readArg(cpu, 4);
				const lpBltFx = this.readArg(cpu, 5);
				if (dst) {
					const dx0 = lpDstRect !== 0 ? Math.max(0, this.mem.readI32(lpDstRect + 0)) : 0;
					const dy0 = lpDstRect !== 0 ? Math.max(0, this.mem.readI32(lpDstRect + 4)) : 0;
					const dx1 = lpDstRect !== 0 ? Math.min(dst.width, this.mem.readI32(lpDstRect + 8)) : dst.width;
					const dy1 = lpDstRect !== 0 ? Math.min(dst.height, this.mem.readI32(lpDstRect + 12)) : dst.height;
					const bytesPerPx = Math.max(1, dst.bpp >>> 3);
					if ((dwFlags & 0x0000_0400) !== 0 && lpBltFx !== 0) { // DDBLT_COLORFILL
						const fillColor = this.mem.readU32(lpBltFx + 80); // dwFillColor
						for (let y = dy0; y < dy1; y++) {
							for (let x = dx0; x < dx1; x++) {
								const off = dst.pixelAddr + y * dst.pitch + x * bytesPerPx;
								if (bytesPerPx === 4) this.mem.writeU32(off, fillColor);
								else if (bytesPerPx === 2) this.mem.writeU16(off, fillColor & 0xffff);
								else this.mem.writeU8(off, fillColor & 0xff);
							}
						}
					} else if (src) {
						const sx0 = lpSrcRect !== 0 ? Math.max(0, this.mem.readI32(lpSrcRect + 0)) : 0;
						const sy0 = lpSrcRect !== 0 ? Math.max(0, this.mem.readI32(lpSrcRect + 4)) : 0;
						const copyW = Math.min(dx1 - dx0, src.width - sx0);
						const copyH = Math.min(dy1 - dy0, src.height - sy0);
						for (let row = 0; row < copyH; row++) {
							const srcBytes = this.mem.readBytes(src.pixelAddr + (sy0 + row) * src.pitch + sx0 * bytesPerPx, copyW * bytesPerPx);
							this.mem.writeBytes(dst.pixelAddr + (dy0 + row) * dst.pitch + dx0 * bytesPerPx, srcBytes);
						}
					}
					if (dst.isPrimary) this.presentDirectDrawSurface(dst);
				}
				this.returnStdcall(cpu, DD_OK, 6);
				return;
			}

			case 'IDirectDrawSurface::BltFast': {
				// (this, dwX, dwY, lpDDSrcSurface, lpSrcRect, dwTrans)
				const dst = this.ddsObjects.get(this.readArg(cpu, 0));
				const dx0 = this.readArg(cpu, 1) | 0;
				const dy0 = this.readArg(cpu, 2) | 0;
				const src = this.ddsObjects.get(this.readArg(cpu, 3));
				const lpSrcRect = this.readArg(cpu, 4);
				if (dst && src) {
					const sx0 = lpSrcRect !== 0 ? Math.max(0, this.mem.readI32(lpSrcRect + 0)) : 0;
					const sy0 = lpSrcRect !== 0 ? Math.max(0, this.mem.readI32(lpSrcRect + 4)) : 0;
					const sx1 = lpSrcRect !== 0 ? Math.min(src.width, this.mem.readI32(lpSrcRect + 8)) : src.width;
					const sy1 = lpSrcRect !== 0 ? Math.min(src.height, this.mem.readI32(lpSrcRect + 12)) : src.height;
					const copyW = Math.min(sx1 - sx0, dst.width - dx0);
					const copyH = Math.min(sy1 - sy0, dst.height - dy0);
					const bytesPerPx = Math.max(1, dst.bpp >>> 3);
					if (copyW > 0 && copyH > 0) {
						for (let row = 0; row < copyH; row++) {
							const srcBytes = this.mem.readBytes(src.pixelAddr + (sy0 + row) * src.pitch + sx0 * bytesPerPx, copyW * bytesPerPx);
							this.mem.writeBytes(dst.pixelAddr + (dy0 + row) * dst.pitch + dx0 * bytesPerPx, srcBytes);
						}
					}
					if (dst.isPrimary) this.presentDirectDrawSurface(dst);
				}
				this.returnStdcall(cpu, DD_OK, 6);
				return;
			}

			case 'IDirectDrawSurface::IsLost':
			case 'IDirectDrawSurface::Restore': {
				this.returnStdcall(cpu, DD_OK, 1);
				return;
			}

			case 'IDirectDrawSurface::SetColorKey': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				const lpCK = this.readArg(cpu, 2);
				if (s && lpCK !== 0) s.colorKey = this.mem.readU32(lpCK);
				this.returnStdcall(cpu, DD_OK, 3);
				return;
			}

			case 'IDirectDrawSurface::GetDC': {
				const s = this.ddsObjects.get(this.readArg(cpu, 0));
				const phdc = this.readArg(cpu, 1);
				if (s && phdc !== 0) {
					const win = s.dd.hwnd !== 0 ? this.windows.get(s.dd.hwnd) : this.windows.values().next().value;
					const hdc = win ? this.gdi.createWindowDc(win.hwnd, win.surface) : this.gdi.createCompatibleDc(0);
					this.mem.writeU32(phdc, hdc);
				}
				this.returnStdcall(cpu, DD_OK, 2);
				return;
			}

			case 'IDirectDrawSurface::ReleaseDC': {
				this.gdi.deleteDc(this.readArg(cpu, 1));
				this.returnStdcall(cpu, DD_OK, 2);
				return;
			}

			default: {
				// Graceful COM fallback for rarely used DD/DDS query methods
				if (fn.startsWith('IDirectDraw::') || fn.startsWith('IDirectDrawSurface::')) {
					this.returnStdcall(cpu, DD_OK, 2);
					return;
				}
				throw new Error(`Unimplemented ddraw.dll!${fn}`);
			}
		}
	}

	// =========================================================================
	// cards.dll built-in HLE fallback (Solitaire / FreeCell playing cards)
	// =========================================================================
	private dispatchCardsDll(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'cdtInit': {
				// BOOL WINAPI cdtInit(int *pdxCard, int *pdyCard)
				const pdx = this.readArg(cpu, 0);
				const pdy = this.readArg(cpu, 1);
				if (pdx !== 0) this.mem.writeU32(pdx, 71);
				if (pdy !== 0) this.mem.writeU32(pdy, 96);
				this.returnStdcall(cpu, 1, 2);
				return;
			}

			case 'cdtDraw': {
				// BOOL WINAPI cdtDraw(HDC hdc, int x, int y, int cd, int md, DWORD rgbBgnd)
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const cd = this.readArg(cpu, 3) | 0;
				const md = this.readArg(cpu, 4) | 0;
				const rgbBgnd = this.readArg(cpu, 5);
				this.drawClassicCard(hdc, x, y, 71, 96, cd, md, rgbBgnd);
				this.returnStdcall(cpu, 1, 6);
				return;
			}

			case 'cdtDrawExt': {
				// BOOL WINAPI cdtDrawExt(HDC hdc, int x, int y, int dx, int dy, int cd, int md, DWORD rgbBgnd)
				const hdc = this.readArg(cpu, 0);
				const x = this.readArg(cpu, 1) | 0;
				const y = this.readArg(cpu, 2) | 0;
				const dx = this.readArg(cpu, 3) | 0;
				const dy = this.readArg(cpu, 4) | 0;
				const cd = this.readArg(cpu, 5) | 0;
				const md = this.readArg(cpu, 6) | 0;
				const rgbBgnd = this.readArg(cpu, 7);
				this.drawClassicCard(hdc, x, y, dx, dy, cd, md, rgbBgnd);
				this.returnStdcall(cpu, 1, 8);
				return;
			}

			case 'cdtAnimate': {
				// BOOL WINAPI cdtAnimate(HDC hdc, int cd, int x, int y, int ispr)
				this.returnStdcall(cpu, 1, 5);
				return;
			}

			case 'cdtTerm': {
				this.returnStdcall(cpu, 0, 0);
				return;
			}

			default:
				throw new Error(`Unimplemented cards.dll!${fn}`);
		}
	}

	private drawClassicCard(
		hdc: number,
		x: number,
		y: number,
		w: number,
		h: number,
		cd: number,
		md: number,
		rgbBgnd: number,
	): void {
		const dc = this.gdi.getDc(hdc);
		if (!dc) return;
		const saved = this.gdi.saveDc(hdc);
		const cw = Math.max(16, w);
		const ch = Math.max(24, h);

		// md: 0=face up, 1=face down (back), 2=hilite (inverted face), 3=ghost, 4=remove, 5=invisibleGhost, 6=deckX, 7=deckO
		if (md === 4) {
			const bgBrush = this.gdi.createSolidBrush(rgbBgnd);
			this.gdi.fillRect(hdc, x, y, x + cw, y + ch, bgBrush);
			this.gdi.deleteObject(bgBrush);
			this.gdi.restoreDc(hdc, saved);
			return;
		}

		if (md === 3 || md === 5 || md === 6 || md === 7) {
			// Empty slot / deck marker
			const greenPen = this.gdi.createPen(0, 1, 0x0000_4000);
			this.gdi.selectObject(hdc, greenPen);
			this.gdi.selectObject(hdc, this.gdi.getStockObject(5)); // NULL_BRUSH
			this.gdi.roundRect(hdc, x, y, x + cw, y + ch, 6, 6);
			if (md === 6) {
				// Red X
				const redPen = this.gdi.createPen(0, 3, 0x0000_00c0);
				this.gdi.selectObject(hdc, redPen);
				this.gdi.moveToEx(hdc, x + 16, y + 24);
				this.gdi.lineTo(hdc, x + cw - 16, y + ch - 24);
				this.gdi.moveToEx(hdc, x + cw - 16, y + 24);
				this.gdi.lineTo(hdc, x + 16, y + ch - 24);
				this.gdi.deleteObject(redPen);
			} else if (md === 7) {
				// Green O
				const oPen = this.gdi.createPen(0, 4, 0x0000_c000);
				this.gdi.selectObject(hdc, oPen);
				this.gdi.ellipse(hdc, x + 16, y + 26, x + cw - 16, y + ch - 26);
				this.gdi.deleteObject(oPen);
			}
			this.gdi.deleteObject(greenPen);
			this.gdi.restoreDc(hdc, saved);
			return;
		}

		// White rounded card body with 1px black border
		this.gdi.selectObject(hdc, this.gdi.getStockObject(WHITE_BRUSH));
		this.gdi.selectObject(hdc, this.gdi.getStockObject(BLACK_PEN));
		this.gdi.roundRect(hdc, x, y, x + cw, y + ch, 6, 6);

		if (md === 1 || cd >= 52) {
			// Classic card back (53..65)
			const backColors = [0x00a0_0000, 0x0000_00a0, 0x0000_6000, 0x0080_4000, 0x0080_0080];
			const color = backColors[Math.abs(cd) % backColors.length];
			const backBrush = this.gdi.createSolidBrush(color);
			this.gdi.fillRect(hdc, x + 4, y + 4, x + cw - 4, y + ch - 4, backBrush);
			this.gdi.drawEdge(hdc, { left: x + 4, top: y + 4, right: x + cw - 4, bottom: y + ch - 4 }, EDGE_RAISED, BF_RECT);
			// Inner crosshatch motif
			const whitePen = this.gdi.createPen(0, 1, 0x00ff_ffff);
			this.gdi.selectObject(hdc, whitePen);
			for (let i = 8; i < cw - 8; i += 8) {
				this.gdi.moveToEx(hdc, x + i, y + 6);
				this.gdi.lineTo(hdc, x + i, y + ch - 6);
			}
			for (let j = 8; j < ch - 8; j += 8) {
				this.gdi.moveToEx(hdc, x + 6, y + j);
				this.gdi.lineTo(hdc, x + cw - 6, y + j);
			}
			this.gdi.deleteObject(whitePen);
			this.gdi.deleteObject(backBrush);
		} else {
			// Classic cards.dll indexing: suit = cd % 4 (0=Clubs, 1=Diamonds, 2=Hearts, 3=Spades), rank = Math.floor(cd / 4) (0=Ace..12=King)
			const suit = cd & 3;
			const rank = (cd >>> 2) % 13;
			const isRed = suit === 1 || suit === 2;
			const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
			const suitChars = ['C', 'D', 'H', 'S'];
			const fgColor = isRed ? 0x0000_00d0 : 0x0000_0000;

			dc.bkMode = TRANSPARENT;
			dc.textColor = fgColor;
			const label = `${ranks[rank]}${suitChars[suit]}`;
			this.gdi.textOut(hdc, x + 5, y + 4, label);
			this.gdi.textOut(hdc, x + cw - 5 - label.length * 6, y + ch - 16, label);

			// Center pip / court emblem
			const cx = x + Math.floor(cw / 2);
			const cy = y + Math.floor(ch / 2);
			const pipBrush = this.gdi.createSolidBrush(fgColor);
			const pipPen = this.gdi.createPen(0, 1, fgColor);
			this.gdi.selectObject(hdc, pipBrush);
			this.gdi.selectObject(hdc, pipPen);
			if (suit === 1) {
				// Diamond
				this.gdi.polygon(hdc, [
					{ x: cx, y: cy - 12 },
					{ x: cx + 9, y: cy },
					{ x: cx, y: cy + 12 },
					{ x: cx - 9, y: cy },
				]);
			} else if (suit === 2) {
				// Heart
				this.gdi.ellipse(hdc, cx - 10, cy - 10, cx + 1, cy + 1);
				this.gdi.ellipse(hdc, cx - 1, cy - 10, cx + 10, cy + 1);
				this.gdi.polygon(hdc, [
					{ x: cx - 10, y: cy - 3 },
					{ x: cx + 10, y: cy - 3 },
					{ x: cx, y: cy + 12 },
				]);
			} else if (suit === 3) {
				// Spade
				this.gdi.polygon(hdc, [
					{ x: cx, y: cy - 12 },
					{ x: cx + 10, y: cy + 2 },
					{ x: cx - 10, y: cy + 2 },
				]);
				this.gdi.ellipse(hdc, cx - 10, cy - 2, cx + 1, cy + 8);
				this.gdi.ellipse(hdc, cx - 1, cy - 2, cx + 10, cy + 8);
				this.gdi.fillRect(hdc, cx - 2, cy + 5, cx + 3, cy + 13, pipBrush);
			} else {
				// Club
				this.gdi.ellipse(hdc, cx - 5, cy - 12, cx + 6, cy - 1);
				this.gdi.ellipse(hdc, cx - 11, cy - 3, cx, cy + 8);
				this.gdi.ellipse(hdc, cx, cy - 3, cx + 11, cy + 8);
				this.gdi.fillRect(hdc, cx - 2, cy + 4, cx + 3, cy + 13, pipBrush);
			}
			this.gdi.deleteObject(pipBrush);
			this.gdi.deleteObject(pipPen);

			if (md === 2) {
				this.gdi.invertRect(hdc, x + 1, y + 1, x + cw - 1, y + ch - 1);
			}
		}

		this.gdi.restoreDc(hdc, saved);
	}

	// =========================================================================
	// ntdll.dll forwarders
	// =========================================================================
	private dispatchNtdll(cpu: X86Cpu, fn: string): void {
		switch (fn) {
			case 'RtlZeroMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				if (dst !== 0 && len > 0) this.mem.zero(dst, len);
				this.returnStdcall(cpu, 0, 2);
				return;
			}

			case 'RtlMoveMemory':
			case 'RtlCopyMemory': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && len > 0) {
					this.mem.writeBytes(dst, this.mem.readBytes(src, len));
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RtlFillMemory': {
				const dst = this.readArg(cpu, 0);
				const len = this.readArg(cpu, 1);
				const fill = this.readArg(cpu, 2) & 0xff;
				if (dst !== 0 && len > 0) {
					const buf = new Uint8Array(len);
					buf.fill(fill);
					this.mem.writeBytes(dst, buf);
				}
				this.returnStdcall(cpu, 0, 3);
				return;
			}

			case 'RtlAllocateHeap': {
				const flags = this.readArg(cpu, 1);
				const bytes = this.readArg(cpu, 2);
				this.returnStdcall(cpu, this.mem.heapAlloc(bytes, (flags & 8) !== 0), 3);
				return;
			}

			case 'RtlFreeHeap': {
				this.returnStdcall(cpu, this.mem.heapFree(this.readArg(cpu, 2)) ? 1 : 0, 3);
				return;
			}

			case 'RtlGetLastWin32Error': {
				this.returnStdcall(cpu, this.mem.getLastError(), 0);
				return;
			}

			default:
				throw new Error(`Unimplemented ntdll.dll!${fn}`);
		}
	}
}
