// Native TypeScript Win16 KERNEL.EXE + USER.EXE + GDI.EXE + DISPLAY.DRV + MOUSE.DRV +
// KEYBOARD.DRV + SYSTEM.DRV HLE kernel with 1:1 native host cursor and zero x86 DISPLAY.DRV rasterizer overhead.

import type { NeFarAddress, NeImportResolver } from './neLoader';

export type Win16ModuleName = 'KERNEL' | 'USER' | 'GDI' | 'DISPLAY' | 'MOUSE' | 'KEYBOARD' | 'SYSTEM';

export const WIN16_KERNEL_ORDINALS: Readonly<Record<number, string>> = {
	1: 'FatalExit',
	4: 'LocalInit',
	5: 'LocalAlloc',
	7: 'LocalFree',
	8: 'LocalLock',
	10: 'LocalUnlock',
	15: 'GlobalAlloc',
	17: 'GlobalFree',
	18: 'GlobalLock',
	19: 'GlobalUnlock',
	30: 'WaitEvent',
	47: 'GetModuleHandle',
	49: 'GetModuleFileName',
	50: 'GetProcAddress',
	91: 'InitTask',
	102: 'DOS3Call',
	132: 'GetWinFlags',
	135: 'GetVersion',
};

export const WIN16_USER_ORDINALS: Readonly<Record<number, string>> = {
	1: 'MessageBox',
	5: 'InitApp',
	6: 'PostQuitMessage',
	17: 'GetCursorPos',
	39: 'BeginPaint',
	40: 'EndPaint',
	41: 'CreateWindow',
	42: 'ShowWindow',
	53: 'DestroyWindow',
	57: 'RegisterClass',
	66: 'GetDC',
	68: 'ReleaseDC',
	69: 'SetCursor',
	70: 'SetCursorPos',
	107: 'DefWindowProc',
	108: 'GetMessage',
	109: 'PeekMessage',
	110: 'PostMessage',
	111: 'SendMessage',
	113: 'TranslateMessage',
	114: 'DispatchMessage',
	124: 'UpdateWindow',
	125: 'InvalidateRect',
	299: 'mouse_event',
};

export const WIN16_GDI_ORDINALS: Readonly<Record<number, string>> = {
	1: 'SetBkColor',
	2: 'SetBkMode',
	9: 'SetTextColor',
	19: 'LineTo',
	20: 'MoveTo',
	24: 'Ellipse',
	27: 'Rectangle',
	29: 'PatBlt',
	33: 'TextOut',
	34: 'BitBlt',
	45: 'SelectObject',
	61: 'CreatePen',
	66: 'CreateSolidBrush',
	69: 'DeleteObject',
	87: 'GetStockObject',
};

export const WIN16_DISPLAY_ORDINALS: Readonly<Record<number, string>> = {
	1: 'BitBlt',
	5: 'Enable',
	6: 'Disable',
	8: 'Output',
	101: 'Inquire',
	102: 'SetCursor',
	103: 'MoveCursor',
};

export const WIN16_MOUSE_ORDINALS: Readonly<Record<number, string>> = {
	1: 'Inquire',
	2: 'Enable',
	3: 'Disable',
	4: 'MouseGetIntVect',
};

export const WIN16_KEYBOARD_ORDINALS: Readonly<Record<number, string>> = {
	1: 'Inquire',
	2: 'Enable',
	3: 'Disable',
	4: 'ToAscii',
	5: 'AnsiToOem',
	6: 'OemToAnsi',
	128: 'OemKeyScan',
	129: 'VkKeyScan',
	130: 'GetKeyboardType',
};

export const WIN16_SYSTEM_ORDINALS: Readonly<Record<number, string>> = {
	1: 'InquireSystem',
	2: 'CreateSystemTimer',
	3: 'KillSystemTimer',
	6: 'GetSystemmsecCount',
};

export const WIN16_ORDINALS: Readonly<Record<Win16ModuleName, Readonly<Record<number, string>>>> = {
	KERNEL: WIN16_KERNEL_ORDINALS,
	USER: WIN16_USER_ORDINALS,
	GDI: WIN16_GDI_ORDINALS,
	DISPLAY: WIN16_DISPLAY_ORDINALS,
	MOUSE: WIN16_MOUSE_ORDINALS,
	KEYBOARD: WIN16_KEYBOARD_ORDINALS,
	SYSTEM: WIN16_SYSTEM_ORDINALS,
};

// Win16 DISPLAY!Output style codes.
export const DisplayOutputStyle = {
	OS_ARC: 3,
	OS_SCANLINES: 4,
	OS_RECTANGLE: 6,
	OS_ELLIPSE: 7,
	OS_POLYLINE: 18,
	OS_WINDPOLYGON: 20,
	OS_ALTPOLYGON: 22,
} as const;

export const Win16StockObject = {
	WHITE_BRUSH: 0,
	LTGRAY_BRUSH: 1,
	GRAY_BRUSH: 2,
	DKGRAY_BRUSH: 3,
	BLACK_BRUSH: 4,
	NULL_BRUSH: 5,
	WHITE_PEN: 6,
	BLACK_PEN: 7,
	NULL_PEN: 8,
	OEM_FIXED_FONT: 10,
	ANSI_FIXED_FONT: 11,
	ANSI_VAR_FONT: 12,
	SYSTEM_FONT: 13,
} as const;

export const Win16Msg = {
	WM_CREATE: 0x0001,
	WM_DESTROY: 0x0002,
	WM_PAINT: 0x000f,
	WM_CLOSE: 0x0010,
	WM_QUIT: 0x0012,
	WM_KEYDOWN: 0x0100,
	WM_KEYUP: 0x0101,
	WM_CHAR: 0x0102,
	WM_MOUSEMOVE: 0x0200,
	WM_LBUTTONDOWN: 0x0201,
	WM_LBUTTONUP: 0x0202,
	WM_RBUTTONDOWN: 0x0204,
	WM_RBUTTONUP: 0x0205,
} as const;

export const MouseEventFlag = {
	MOUSEEVENTF_MOVE: 0x0001,
	MOUSEEVENTF_LEFTDOWN: 0x0002,
	MOUSEEVENTF_LEFTUP: 0x0004,
	MOUSEEVENTF_RIGHTDOWN: 0x0008,
	MOUSEEVENTF_RIGHTUP: 0x0010,
	MOUSEEVENTF_ABSOLUTE: 0x8000,
} as const;

export interface Win16Point {
	x: number;
	y: number;
}

export interface Win16Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface Win16Message {
	hwnd: number;
	message: number;
	wParam: number;
	lParam: number;
	time: number;
	pt: Win16Point;
}

export interface Win16WindowClass {
	className: string;
	style: number;
	wndProc: number;
	hInstance: number;
	hCursor: number;
	hbrBackground: number;
}

export interface Win16Window {
	hwnd: number;
	className: string;
	title: string;
	style: number;
	x: number;
	y: number;
	width: number;
	height: number;
	parent: number;
	visible: boolean;
	needsPaint: boolean;
	invalidRect: Win16Rect | null;
	dcHandle: number;
	wndProc: number;
}

export interface Win16GdiObject {
	handle: number;
	kind: 'brush' | 'pen' | 'font' | 'bitmap';
	color: number;
	width: number;
	style: number;
	stock: boolean;
}

export interface Win16Dc {
	handle: number;
	hwnd: number;
	penX: number;
	penY: number;
	selectedBrush: number;
	selectedPen: number;
	selectedFont: number;
	textColor: number;
	bkColor: number;
	bkMode: number;
}

export interface Win16TextRecord {
	hdc: number;
	x: number;
	y: number;
	text: string;
	color: number;
}

export interface Win16MessageBoxEvent {
	hwnd: number;
	text: string;
	caption: string;
	type: number;
}

export interface Win16DispatchResult {
	handled: boolean;
	moduleName: string;
	ordinal: number;
	procName: string | null;
	returnValue: unknown;
}

export interface Win16KernelOptions {
	width?: number;
	height?: number;
	bitsPerPixel?: number;
	onMessageBox?: (ev: Win16MessageBoxEvent) => number;
	onCursorMove?: (x: number, y: number) => void;
	onCursorShape?: (hCursor: number) => void;
	onDispatchMessage?: (msg: Win16Message, wndProc: number) => number;
	onMouseEventProc?: (flags: number, x: number, y: number, buttons: number) => void;
	nowMs?: () => number;
}

const MODULE_ORDER: readonly Win16ModuleName[] = [
	'KERNEL',
	'USER',
	'GDI',
	'DISPLAY',
	'MOUSE',
	'KEYBOARD',
	'SYSTEM',
];

const THUNK_SELECTOR_BASE = 0xf007;

function colorRefToRgb(colorRef: number): [number, number, number] {
	return [colorRef & 0xff, (colorRef >>> 8) & 0xff, (colorRef >>> 16) & 0xff];
}

export class Win16Kernel {
	readonly width: number;
	readonly height: number;
	readonly bitsPerPixel: number;
	readonly framebuffer: Uint8ClampedArray;

	// 1:1 native host cursor state.
	cursorX = 0;
	cursorY = 0;
	currentCursor = 1;
	displayEnabled = false;
	mouseEnabled = false;
	mouseEventProc = 0;
	keyboardEnabled = false;

	readonly textLog: Win16TextRecord[] = [];
	readonly messageBoxes: Win16MessageBoxEvent[] = [];

	private readonly onMessageBox: ((ev: Win16MessageBoxEvent) => number) | null;
	private readonly onCursorMove: ((x: number, y: number) => void) | null;
	private readonly onCursorShape: ((hCursor: number) => void) | null;
	private readonly onDispatchMessage: ((msg: Win16Message, wndProc: number) => number) | null;
	private readonly onMouseEventProc: ((flags: number, x: number, y: number, buttons: number) => void) | null;
	private readonly nowMs: () => number;
	private readonly bootMs: number;

	private nextHwnd = 0x0100;
	private nextDc = 0x0400;
	private nextGdiObj = 0x0800;
	private nextMemHandle = 0x1000;
	private nextTimerId = 1;

	private readonly classes = new Map<string, Win16WindowClass>();
	private readonly windows = new Map<number, Win16Window>();
	private readonly dcs = new Map<number, Win16Dc>();
	private readonly gdiObjects = new Map<number, Win16GdiObject>();
	private readonly stockHandles = new Map<number, number>();
	private readonly messageQueue: Win16Message[] = [];
	private readonly heapBlocks = new Map<number, Uint8Array>();
	private readonly timers = new Map<number, { rateMs: number; callback: number }>();
	private readonly moduleHandles = new Map<string, number>();

	private readonly screenDc: number;

	constructor(options: Win16KernelOptions = {}) {
		this.width = options.width ?? 640;
		this.height = options.height ?? 480;
		this.bitsPerPixel = options.bitsPerPixel ?? 32;
		this.framebuffer = new Uint8ClampedArray(this.width * this.height * 4);
		this.onMessageBox = options.onMessageBox ?? null;
		this.onCursorMove = options.onCursorMove ?? null;
		this.onCursorShape = options.onCursorShape ?? null;
		this.onDispatchMessage = options.onDispatchMessage ?? null;
		this.onMouseEventProc = options.onMouseEventProc ?? null;
		this.nowMs = options.nowMs ?? (() => Date.now());
		this.bootMs = this.nowMs();

		for (let i = 0; i < MODULE_ORDER.length; i++) {
			this.moduleHandles.set(MODULE_ORDER[i], 0x0010 + i * 0x10);
		}

		this.initStockObjects();
		this.screenDc = this.allocDc(0);
	}

	private initStockObjects(): void {
		const addStock = (id: number, kind: Win16GdiObject['kind'], color: number, style = 0): void => {
			const handle = this.nextGdiObj;
			this.nextGdiObj += 2;
			this.gdiObjects.set(handle, { handle, kind, color, width: 1, style, stock: true });
			this.stockHandles.set(id, handle);
		};
		addStock(Win16StockObject.WHITE_BRUSH, 'brush', 0x00ffffff);
		addStock(Win16StockObject.LTGRAY_BRUSH, 'brush', 0x00c0c0c0);
		addStock(Win16StockObject.GRAY_BRUSH, 'brush', 0x00808080);
		addStock(Win16StockObject.DKGRAY_BRUSH, 'brush', 0x00404040);
		addStock(Win16StockObject.BLACK_BRUSH, 'brush', 0x00000000);
		addStock(Win16StockObject.NULL_BRUSH, 'brush', 0x00000000, 1);
		addStock(Win16StockObject.WHITE_PEN, 'pen', 0x00ffffff);
		addStock(Win16StockObject.BLACK_PEN, 'pen', 0x00000000);
		addStock(Win16StockObject.NULL_PEN, 'pen', 0x00000000, 5);
		addStock(Win16StockObject.OEM_FIXED_FONT, 'font', 0);
		addStock(Win16StockObject.ANSI_FIXED_FONT, 'font', 0);
		addStock(Win16StockObject.ANSI_VAR_FONT, 'font', 0);
		addStock(Win16StockObject.SYSTEM_FONT, 'font', 0);
	}

	private allocDc(hwnd: number): number {
		const handle = this.nextDc;
		this.nextDc += 2;
		this.dcs.set(handle, {
			handle,
			hwnd,
			penX: 0,
			penY: 0,
			selectedBrush: this.stockHandles.get(Win16StockObject.WHITE_BRUSH) ?? 0,
			selectedPen: this.stockHandles.get(Win16StockObject.BLACK_PEN) ?? 0,
			selectedFont: this.stockHandles.get(Win16StockObject.SYSTEM_FONT) ?? 0,
			textColor: 0x00000000,
			bkColor: 0x00ffffff,
			bkMode: 2,
		});
		return handle;
	}

	getWindow(hwnd: number): Win16Window | null {
		return this.windows.get(hwnd) ?? null;
	}

	getPixel(x: number, y: number): number {
		const px = x | 0;
		const py = y | 0;
		if (px < 0 || py < 0 || px >= this.width || py >= this.height) return 0xffffffff;
		const idx = (py * this.width + px) * 4;
		return (
			(this.framebuffer[idx + 2] << 16) |
			(this.framebuffer[idx + 1] << 8) |
			this.framebuffer[idx]
		);
	}

	private setPixelRgb(x: number, y: number, r: number, g: number, b: number): void {
		const px = x | 0;
		const py = y | 0;
		if (px < 0 || py < 0 || px >= this.width || py >= this.height) return;
		const idx = (py * this.width + px) * 4;
		this.framebuffer[idx] = r;
		this.framebuffer[idx + 1] = g;
		this.framebuffer[idx + 2] = b;
		this.framebuffer[idx + 3] = 255;
	}

	private drawLineRgb(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number): void {
		let cx = x0 | 0;
		let cy = y0 | 0;
		const tx = x1 | 0;
		const ty = y1 | 0;
		const dx = Math.abs(tx - cx);
		const dy = -Math.abs(ty - cy);
		const sx = cx < tx ? 1 : -1;
		const sy = cy < ty ? 1 : -1;
		let err = dx + dy;
		while (true) {
			this.setPixelRgb(cx, cy, r, g, b);
			if (cx === tx && cy === ty) break;
			const e2 = 2 * err;
			if (e2 >= dy) {
				err += dy;
				cx += sx;
			}
			if (e2 <= dx) {
				err += dx;
				cy += sy;
			}
		}
	}

	private getDcOrigin(hdc: number): Win16Point {
		const dc = this.dcs.get(hdc);
		if (!dc || dc.hwnd === 0) return { x: 0, y: 0 };
		const win = this.windows.get(dc.hwnd);
		return win ? { x: win.x, y: win.y } : { x: 0, y: 0 };
	}

	// Host pointer injection: 1:1 cursor update with zero x86 DISPLAY.DRV/MOUSE.DRV overhead.
	injectHostPointer(x: number, y: number, buttons = 0, flags: number = MouseEventFlag.MOUSEEVENTF_MOVE): void {
		const cx = Math.max(0, Math.min(this.width - 1, x | 0));
		const cy = Math.max(0, Math.min(this.height - 1, y | 0));
		this.cursorX = cx;
		this.cursorY = cy;
		if (this.onCursorMove) this.onCursorMove(cx, cy);
		if (this.mouseEnabled && this.onMouseEventProc) {
			this.onMouseEventProc(flags, cx, cy, buttons);
		}
		const target = this.hitTestWindow(cx, cy);
		if (target !== 0) {
			const win = this.windows.get(target)!;
			const lParam = (((cy - win.y) & 0xffff) << 16) | ((cx - win.x) & 0xffff);
			if ((flags & MouseEventFlag.MOUSEEVENTF_MOVE) !== 0) {
				this.postMessage(target, Win16Msg.WM_MOUSEMOVE, buttons, lParam);
			}
			if ((flags & MouseEventFlag.MOUSEEVENTF_LEFTDOWN) !== 0) {
				this.postMessage(target, Win16Msg.WM_LBUTTONDOWN, buttons, lParam);
			}
			if ((flags & MouseEventFlag.MOUSEEVENTF_LEFTUP) !== 0) {
				this.postMessage(target, Win16Msg.WM_LBUTTONUP, buttons, lParam);
			}
			if ((flags & MouseEventFlag.MOUSEEVENTF_RIGHTDOWN) !== 0) {
				this.postMessage(target, Win16Msg.WM_RBUTTONDOWN, buttons, lParam);
			}
			if ((flags & MouseEventFlag.MOUSEEVENTF_RIGHTUP) !== 0) {
				this.postMessage(target, Win16Msg.WM_RBUTTONUP, buttons, lParam);
			}
		}
	}

	hitTestWindow(x: number, y: number): number {
		let hit = 0;
		for (const win of this.windows.values()) {
			if (!win.visible) continue;
			if (x >= win.x && x < win.x + win.width && y >= win.y && y < win.y + win.height) {
				hit = win.hwnd;
			}
		}
		return hit;
	}

	private postMessage(hwnd: number, message: number, wParam: number, lParam: number): number {
		this.messageQueue.push({
			hwnd,
			message: message & 0xffff,
			wParam: wParam & 0xffff,
			lParam: lParam >>> 0,
			time: (this.nowMs() - this.bootMs) >>> 0,
			pt: { x: this.cursorX, y: this.cursorY },
		});
		return 1;
	}

	// Creates a NeImportResolver that binds Win16 NE imports to deterministic HLE thunks.
	createImportResolver(): NeImportResolver {
		return (moduleName, target): NeFarAddress | null => {
			const upper = moduleName.toUpperCase() as Win16ModuleName;
			const modIdx = MODULE_ORDER.indexOf(upper);
			if (modIdx < 0) return null;
			const table = WIN16_ORDINALS[upper];
			let ordinal = -1;
			if (target.kind === 'ordinal') {
				if (table[target.ordinal]) ordinal = target.ordinal;
			} else {
				const wanted = target.procName.toLowerCase();
				for (const [ordStr, name] of Object.entries(table)) {
					if (name.toLowerCase() === wanted) {
						ordinal = Number(ordStr);
						break;
					}
				}
			}
			if (ordinal < 0) return null;
			return {
				selector: THUNK_SELECTOR_BASE + modIdx * 8,
				offset: ordinal * 4,
			};
		};
	}

	dispatchThunk(selector: number, offset: number, args: readonly unknown[] = []): Win16DispatchResult {
		const modIdx = Math.floor((selector - THUNK_SELECTOR_BASE) / 8);
		const moduleName = MODULE_ORDER[modIdx];
		if (!moduleName) {
			return { handled: false, moduleName: 'UNKNOWN', ordinal: 0, procName: null, returnValue: 0 };
		}
		const ordinal = Math.floor(offset / 4);
		return this.dispatchOrdinal(moduleName, ordinal, args);
	}

	dispatchByName(moduleName: string, procName: string, args: readonly unknown[] = []): Win16DispatchResult {
		const upper = moduleName.toUpperCase() as Win16ModuleName;
		const table = WIN16_ORDINALS[upper];
		if (!table) {
			return { handled: false, moduleName: upper, ordinal: 0, procName: null, returnValue: 0 };
		}
		const wanted = procName.toLowerCase();
		for (const [ordStr, name] of Object.entries(table)) {
			if (name.toLowerCase() === wanted) {
				return this.dispatchOrdinal(upper, Number(ordStr), args);
			}
		}
		return { handled: false, moduleName: upper, ordinal: 0, procName: null, returnValue: 0 };
	}

	dispatchOrdinal(moduleName: string, ordinal: number, args: readonly unknown[] = []): Win16DispatchResult {
		const upper = moduleName.toUpperCase() as Win16ModuleName;
		const table = WIN16_ORDINALS[upper];
		if (!table) {
			return { handled: false, moduleName: upper, ordinal, procName: null, returnValue: 0 };
		}
		const procName = table[ordinal] ?? null;
		if (!procName) {
			return { handled: false, moduleName: upper, ordinal, procName: null, returnValue: 0 };
		}

		let returnValue: unknown = 0;
		switch (upper) {
			case 'KERNEL':
				returnValue = this.handleKernel(procName, args);
				break;
			case 'USER':
				returnValue = this.handleUser(procName, args);
				break;
			case 'GDI':
				returnValue = this.handleGdi(procName, args);
				break;
			case 'DISPLAY':
				returnValue = this.handleDisplay(procName, args);
				break;
			case 'MOUSE':
				returnValue = this.handleMouse(procName, args);
				break;
			case 'KEYBOARD':
				returnValue = this.handleKeyboard(procName, args);
				break;
			case 'SYSTEM':
				returnValue = this.handleSystem(procName, args);
				break;
		}
		return { handled: true, moduleName: upper, ordinal, procName, returnValue };
	}

	// --- KERNEL.EXE ---

	private handleKernel(proc: string, args: readonly unknown[]): unknown {
		switch (proc) {
			case 'GetVersion':
				return 0x0a03; // Windows 3.10
			case 'GetWinFlags':
				return 0x0039; // WF_PMODE | WF_CPU386 | WF_STANDARD | WF_ENHANCED
			case 'InitTask':
				return { hInstance: 0x0100, hPrevInstance: 0, cmdShow: 1 };
			case 'WaitEvent':
				return 1;
			case 'LocalInit':
				return 1;
			case 'LocalAlloc':
			case 'GlobalAlloc': {
				const size = Math.max(1, Number(args[1] ?? 16) | 0);
				const handle = this.nextMemHandle;
				this.nextMemHandle += 4;
				this.heapBlocks.set(handle, new Uint8Array(size));
				return handle;
			}
			case 'LocalFree':
			case 'GlobalFree': {
				const handle = Number(args[0] ?? 0);
				return this.heapBlocks.delete(handle) ? 0 : handle;
			}
			case 'LocalLock':
			case 'GlobalLock': {
				const handle = Number(args[0] ?? 0);
				return this.heapBlocks.get(handle) ?? null;
			}
			case 'LocalUnlock':
			case 'GlobalUnlock':
				return 0;
			case 'GetModuleHandle': {
				const name = String(args[0] ?? '').toUpperCase().replace(/\.(EXE|DLL|DRV)$/, '');
				return this.moduleHandles.get(name) ?? 0;
			}
			case 'GetModuleFileName': {
				const handle = Number(args[0] ?? 0);
				for (const [name, h] of this.moduleHandles.entries()) {
					if (h === handle) return `C:\\WINDOWS\\SYSTEM\\${name}.EXE`;
				}
				return '';
			}
			case 'GetProcAddress': {
				const hMod = Number(args[0] ?? 0);
				const procArg = args[1];
				let modName: Win16ModuleName | null = null;
				for (const [name, h] of this.moduleHandles.entries()) {
					if (h === hMod) {
						modName = name as Win16ModuleName;
						break;
					}
				}
				if (!modName) return null;
				const resolver = this.createImportResolver();
				if (typeof procArg === 'number') {
					return resolver(modName, { kind: 'ordinal', ordinal: procArg });
				}
				return resolver(modName, { kind: 'name', procName: String(procArg ?? '') });
			}
			case 'DOS3Call':
				return 0;
			case 'FatalExit':
				return Number(args[0] ?? 0);
			default:
				return 0;
		}
	}

	// --- USER.EXE ---

	private handleUser(proc: string, args: readonly unknown[]): unknown {
		switch (proc) {
			case 'InitApp':
				return 1;
			case 'RegisterClass': {
				const spec = (args[0] ?? {}) as Partial<Win16WindowClass>;
				const className = spec.className ?? 'Win16Class';
				this.classes.set(className.toLowerCase(), {
					className,
					style: spec.style ?? 0,
					wndProc: spec.wndProc ?? 0,
					hInstance: spec.hInstance ?? 0,
					hCursor: spec.hCursor ?? 1,
					hbrBackground: spec.hbrBackground ?? (this.stockHandles.get(Win16StockObject.WHITE_BRUSH) ?? 0),
				});
				return 1;
			}
			case 'CreateWindow': {
				const className = String(args[0] ?? 'Win16Class');
				const title = String(args[1] ?? '');
				const style = Number(args[2] ?? 0);
				const x = Number(args[3] ?? 0) | 0;
				const y = Number(args[4] ?? 0) | 0;
				const width = Math.max(1, Number(args[5] ?? 320) | 0);
				const height = Math.max(1, Number(args[6] ?? 200) | 0);
				const parent = Number(args[7] ?? 0);
				const cls = this.classes.get(className.toLowerCase());
				const hwnd = this.nextHwnd;
				this.nextHwnd += 4;
				const dcHandle = this.allocDc(hwnd);
				const win: Win16Window = {
					hwnd,
					className,
					title,
					style,
					x,
					y,
					width,
					height,
					parent,
					visible: (style & 0x10000000) !== 0,
					needsPaint: true,
					invalidRect: { left: 0, top: 0, right: width, bottom: height },
					dcHandle,
					wndProc: cls?.wndProc ?? 0,
				};
				this.windows.set(hwnd, win);
				this.postMessage(hwnd, Win16Msg.WM_CREATE, 0, 0);
				return hwnd;
			}
			case 'DestroyWindow': {
				const hwnd = Number(args[0] ?? 0);
				const win = this.windows.get(hwnd);
				if (!win) return 0;
				this.postMessage(hwnd, Win16Msg.WM_DESTROY, 0, 0);
				this.dcs.delete(win.dcHandle);
				this.windows.delete(hwnd);
				return 1;
			}
			case 'ShowWindow': {
				const hwnd = Number(args[0] ?? 0);
				const cmdShow = Number(args[1] ?? 1);
				const win = this.windows.get(hwnd);
				if (!win) return 0;
				const wasVisible = win.visible ? 1 : 0;
				win.visible = cmdShow !== 0;
				if (win.visible) {
					win.needsPaint = true;
					win.invalidRect = { left: 0, top: 0, right: win.width, bottom: win.height };
				}
				return wasVisible;
			}
			case 'UpdateWindow': {
				const hwnd = Number(args[0] ?? 0);
				const win = this.windows.get(hwnd);
				if (!win) return 0;
				if (win.needsPaint) {
					this.postMessage(hwnd, Win16Msg.WM_PAINT, 0, 0);
				}
				return 1;
			}
			case 'InvalidateRect': {
				const hwnd = Number(args[0] ?? 0);
				const rect = (args[1] as Win16Rect | null) ?? null;
				const win = this.windows.get(hwnd);
				if (!win) return 0;
				win.needsPaint = true;
				win.invalidRect = rect ? { ...rect } : { left: 0, top: 0, right: win.width, bottom: win.height };
				return 1;
			}
			case 'BeginPaint': {
				const hwnd = Number(args[0] ?? 0);
				const win = this.windows.get(hwnd);
				if (!win) return null;
				const rcPaint = win.invalidRect ?? { left: 0, top: 0, right: win.width, bottom: win.height };
				win.needsPaint = false;
				win.invalidRect = null;
				return { hdc: win.dcHandle, fErase: true, rcPaint };
			}
			case 'EndPaint':
				return 1;
			case 'GetDC': {
				const hwnd = Number(args[0] ?? 0);
				if (hwnd === 0) return this.screenDc;
				return this.windows.get(hwnd)?.dcHandle ?? 0;
			}
			case 'ReleaseDC':
				return 1;
			case 'PostMessage':
				return this.postMessage(
					Number(args[0] ?? 0),
					Number(args[1] ?? 0),
					Number(args[2] ?? 0),
					Number(args[3] ?? 0),
				);
			case 'PostQuitMessage':
				return this.postMessage(0, Win16Msg.WM_QUIT, Number(args[0] ?? 0), 0);
			case 'SendMessage': {
				const hwnd = Number(args[0] ?? 0);
				const msg: Win16Message = {
					hwnd,
					message: Number(args[1] ?? 0),
					wParam: Number(args[2] ?? 0),
					lParam: Number(args[3] ?? 0),
					time: (this.nowMs() - this.bootMs) >>> 0,
					pt: { x: this.cursorX, y: this.cursorY },
				};
				const win = this.windows.get(hwnd);
				if (this.onDispatchMessage && win) {
					return this.onDispatchMessage(msg, win.wndProc);
				}
				return 0;
			}
			case 'PeekMessage': {
				const hwndFilter = Number(args[0] ?? 0);
				const remove = Number(args[3] ?? 1) !== 0;
				for (let i = 0; i < this.messageQueue.length; i++) {
					const m = this.messageQueue[i];
					if (hwndFilter !== 0 && m.hwnd !== hwndFilter) continue;
					if (remove) this.messageQueue.splice(i, 1);
					return m;
				}
				return null;
			}
			case 'GetMessage': {
				const hwndFilter = Number(args[0] ?? 0);
				for (let i = 0; i < this.messageQueue.length; i++) {
					const m = this.messageQueue[i];
					if (hwndFilter !== 0 && m.hwnd !== hwndFilter) continue;
					this.messageQueue.splice(i, 1);
					return { ok: m.message !== Win16Msg.WM_QUIT, msg: m };
				}
				return { ok: false, msg: null };
			}
			case 'TranslateMessage': {
				const msg = args[0] as Win16Message | undefined;
				if (msg && msg.message === Win16Msg.WM_KEYDOWN && msg.wParam >= 0x20 && msg.wParam <= 0x7e) {
					this.postMessage(msg.hwnd, Win16Msg.WM_CHAR, msg.wParam, msg.lParam);
					return 1;
				}
				return 0;
			}
			case 'DispatchMessage': {
				const msg = args[0] as Win16Message | undefined;
				if (!msg) return 0;
				const win = this.windows.get(msg.hwnd);
				if (this.onDispatchMessage && win) {
					return this.onDispatchMessage(msg, win.wndProc);
				}
				return 0;
			}
			case 'DefWindowProc': {
				const hwnd = Number(args[0] ?? 0);
				const message = Number(args[1] ?? 0);
				if (message === Win16Msg.WM_CLOSE) {
					this.handleUser('DestroyWindow', [hwnd]);
				}
				return 0;
			}
			case 'MessageBox': {
				const ev: Win16MessageBoxEvent = {
					hwnd: Number(args[0] ?? 0),
					text: String(args[1] ?? ''),
					caption: String(args[2] ?? ''),
					type: Number(args[3] ?? 0),
				};
				this.messageBoxes.push(ev);
				return this.onMessageBox ? this.onMessageBox(ev) : 1; // IDOK
			}
			case 'GetCursorPos':
				return { x: this.cursorX, y: this.cursorY };
			case 'SetCursorPos': {
				const x = Number(args[0] ?? 0) | 0;
				const y = Number(args[1] ?? 0) | 0;
				this.cursorX = Math.max(0, Math.min(this.width - 1, x));
				this.cursorY = Math.max(0, Math.min(this.height - 1, y));
				if (this.onCursorMove) this.onCursorMove(this.cursorX, this.cursorY);
				return 1;
			}
			case 'SetCursor': {
				const prev = this.currentCursor;
				this.currentCursor = Number(args[0] ?? 0);
				if (this.onCursorShape) this.onCursorShape(this.currentCursor);
				return prev;
			}
			case 'mouse_event': {
				const flags = Number(args[0] ?? 0);
				const dx = Number(args[1] ?? 0) | 0;
				const dy = Number(args[2] ?? 0) | 0;
				const buttons = Number(args[3] ?? 0);
				const nx = (flags & MouseEventFlag.MOUSEEVENTF_ABSOLUTE) !== 0 ? dx : this.cursorX + dx;
				const ny = (flags & MouseEventFlag.MOUSEEVENTF_ABSOLUTE) !== 0 ? dy : this.cursorY + dy;
				this.injectHostPointer(nx, ny, buttons, flags);
				return 1;
			}
			default:
				return 0;
		}
	}

	// --- GDI.EXE ---

	private handleGdi(proc: string, args: readonly unknown[]): unknown {
		switch (proc) {
			case 'GetStockObject':
				return this.stockHandles.get(Number(args[0] ?? 0)) ?? 0;
			case 'CreateSolidBrush': {
				const handle = this.nextGdiObj;
				this.nextGdiObj += 2;
				this.gdiObjects.set(handle, {
					handle,
					kind: 'brush',
					color: Number(args[0] ?? 0) & 0x00ffffff,
					width: 0,
					style: 0,
					stock: false,
				});
				return handle;
			}
			case 'CreatePen': {
				const handle = this.nextGdiObj;
				this.nextGdiObj += 2;
				this.gdiObjects.set(handle, {
					handle,
					kind: 'pen',
					style: Number(args[0] ?? 0),
					width: Math.max(1, Number(args[1] ?? 1) | 0),
					color: Number(args[2] ?? 0) & 0x00ffffff,
					stock: false,
				});
				return handle;
			}
			case 'SelectObject': {
				const hdc = Number(args[0] ?? 0);
				const hObj = Number(args[1] ?? 0);
				const dc = this.dcs.get(hdc);
				const obj = this.gdiObjects.get(hObj);
				if (!dc || !obj) return 0;
				if (obj.kind === 'brush') {
					const prev = dc.selectedBrush;
					dc.selectedBrush = hObj;
					return prev;
				}
				if (obj.kind === 'pen') {
					const prev = dc.selectedPen;
					dc.selectedPen = hObj;
					return prev;
				}
				if (obj.kind === 'font') {
					const prev = dc.selectedFont;
					dc.selectedFont = hObj;
					return prev;
				}
				return 0;
			}
			case 'DeleteObject': {
				const hObj = Number(args[0] ?? 0);
				const obj = this.gdiObjects.get(hObj);
				if (!obj) return 0;
				if (obj.stock) return 1;
				this.gdiObjects.delete(hObj);
				return 1;
			}
			case 'SetTextColor': {
				const dc = this.dcs.get(Number(args[0] ?? 0));
				if (!dc) return 0;
				const prev = dc.textColor;
				dc.textColor = Number(args[1] ?? 0) & 0x00ffffff;
				return prev;
			}
			case 'SetBkColor': {
				const dc = this.dcs.get(Number(args[0] ?? 0));
				if (!dc) return 0;
				const prev = dc.bkColor;
				dc.bkColor = Number(args[1] ?? 0) & 0x00ffffff;
				return prev;
			}
			case 'SetBkMode': {
				const dc = this.dcs.get(Number(args[0] ?? 0));
				if (!dc) return 0;
				const prev = dc.bkMode;
				dc.bkMode = Number(args[1] ?? 2);
				return prev;
			}
			case 'MoveTo': {
				const dc = this.dcs.get(Number(args[0] ?? 0));
				if (!dc) return 0;
				const prev = ((dc.penY & 0xffff) << 16) | (dc.penX & 0xffff);
				dc.penX = Number(args[1] ?? 0) | 0;
				dc.penY = Number(args[2] ?? 0) | 0;
				return prev >>> 0;
			}
			case 'LineTo': {
				const hdc = Number(args[0] ?? 0);
				const dc = this.dcs.get(hdc);
				if (!dc) return 0;
				const origin = this.getDcOrigin(hdc);
				const pen = this.gdiObjects.get(dc.selectedPen);
				const [r, g, b] = colorRefToRgb(pen?.color ?? 0);
				const nx = Number(args[1] ?? 0) | 0;
				const ny = Number(args[2] ?? 0) | 0;
				this.drawLineRgb(origin.x + dc.penX, origin.y + dc.penY, origin.x + nx, origin.y + ny, r, g, b);
				dc.penX = nx;
				dc.penY = ny;
				return 1;
			}
			case 'Rectangle': {
				const hdc = Number(args[0] ?? 0);
				const dc = this.dcs.get(hdc);
				if (!dc) return 0;
				const origin = this.getDcOrigin(hdc);
				const left = origin.x + (Number(args[1] ?? 0) | 0);
				const top = origin.y + (Number(args[2] ?? 0) | 0);
				const right = origin.x + (Number(args[3] ?? 0) | 0);
				const bottom = origin.y + (Number(args[4] ?? 0) | 0);
				const brush = this.gdiObjects.get(dc.selectedBrush);
				const pen = this.gdiObjects.get(dc.selectedPen);
				if (brush && brush.style !== 1) {
					const [br, bg, bb] = colorRefToRgb(brush.color);
					for (let py = top; py < bottom; py++) {
						for (let px = left; px < right; px++) {
							this.setPixelRgb(px, py, br, bg, bb);
						}
					}
				}
				if (pen && pen.style !== 5) {
					const [pr, pg, pb] = colorRefToRgb(pen.color);
					this.drawLineRgb(left, top, right - 1, top, pr, pg, pb);
					this.drawLineRgb(left, bottom - 1, right - 1, bottom - 1, pr, pg, pb);
					this.drawLineRgb(left, top, left, bottom - 1, pr, pg, pb);
					this.drawLineRgb(right - 1, top, right - 1, bottom - 1, pr, pg, pb);
				}
				return 1;
			}
			case 'Ellipse': {
				const hdc = Number(args[0] ?? 0);
				const dc = this.dcs.get(hdc);
				if (!dc) return 0;
				const origin = this.getDcOrigin(hdc);
				const left = origin.x + (Number(args[1] ?? 0) | 0);
				const top = origin.y + (Number(args[2] ?? 0) | 0);
				const right = origin.x + (Number(args[3] ?? 0) | 0);
				const bottom = origin.y + (Number(args[4] ?? 0) | 0);
				const rx = (right - left) / 2;
				const ry = (bottom - top) / 2;
				if (rx <= 0 || ry <= 0) return 0;
				const cx = left + rx;
				const cy = top + ry;
				const brush = this.gdiObjects.get(dc.selectedBrush);
				const [br, bg, bb] = colorRefToRgb(brush?.color ?? 0x00ffffff);
				for (let py = top; py < bottom; py++) {
					for (let px = left; px < right; px++) {
						const nx = (px + 0.5 - cx) / rx;
						const ny = (py + 0.5 - cy) / ry;
						if (nx * nx + ny * ny <= 1.0) {
							this.setPixelRgb(px, py, br, bg, bb);
						}
					}
				}
				return 1;
			}
			case 'PatBlt': {
				const hdc = Number(args[0] ?? 0);
				const dc = this.dcs.get(hdc);
				if (!dc) return 0;
				const origin = this.getDcOrigin(hdc);
				const x = origin.x + (Number(args[1] ?? 0) | 0);
				const y = origin.y + (Number(args[2] ?? 0) | 0);
				const w = Number(args[3] ?? 0) | 0;
				const h = Number(args[4] ?? 0) | 0;
				const rop = Number(args[5] ?? 0x00f00021);
				const brush = this.gdiObjects.get(dc.selectedBrush);
				const [br, bg, bb] = colorRefToRgb(brush?.color ?? 0x00ffffff);
				for (let py = y; py < y + h; py++) {
					for (let px = x; px < x + w; px++) {
						if (rop === 0x00000042) {
							this.setPixelRgb(px, py, 0, 0, 0);
						} else if (rop === 0x00ff0062) {
							this.setPixelRgb(px, py, 255, 255, 255);
						} else {
							this.setPixelRgb(px, py, br, bg, bb);
						}
					}
				}
				return 1;
			}
			case 'BitBlt': {
				const hdcDst = Number(args[0] ?? 0);
				const dstOrig = this.getDcOrigin(hdcDst);
				const xDst = dstOrig.x + (Number(args[1] ?? 0) | 0);
				const yDst = dstOrig.y + (Number(args[2] ?? 0) | 0);
				const w = Number(args[3] ?? 0) | 0;
				const h = Number(args[4] ?? 0) | 0;
				const hdcSrc = Number(args[5] ?? 0);
				const srcOrig = this.getDcOrigin(hdcSrc);
				const xSrc = srcOrig.x + (Number(args[6] ?? 0) | 0);
				const ySrc = srcOrig.y + (Number(args[7] ?? 0) | 0);
				return this.handleDisplay('BitBlt', [xDst, yDst, w, h, xSrc, ySrc, Number(args[8] ?? 0x00cc0020)]);
			}
			case 'TextOut': {
				const hdc = Number(args[0] ?? 0);
				const dc = this.dcs.get(hdc);
				if (!dc) return 0;
				const origin = this.getDcOrigin(hdc);
				const x = origin.x + (Number(args[1] ?? 0) | 0);
				const y = origin.y + (Number(args[2] ?? 0) | 0);
				const text = String(args[3] ?? '');
				this.textLog.push({ hdc, x, y, text, color: dc.textColor });
				return 1;
			}
			default:
				return 0;
		}
	}

	// --- DISPLAY.DRV ---

	private handleDisplay(proc: string, args: readonly unknown[]): unknown {
		switch (proc) {
			case 'Enable':
				this.displayEnabled = true;
				return {
					dpVersion: 0x030a,
					dpTechnology: 1, // DT_RASDISPLAY
					dpHorzRes: this.width,
					dpVertRes: this.height,
					dpBitsPixel: this.bitsPerPixel,
					dpPlanes: 1,
					dpNumColors: 256,
				};
			case 'Disable':
				this.displayEnabled = false;
				return 1;
			case 'Inquire':
				return { dpXRate: 1, dpYRate: 1 };
			case 'SetCursor': {
				const hCursor = Number(args[0] ?? 0);
				this.currentCursor = hCursor;
				if (this.onCursorShape) this.onCursorShape(hCursor);
				return 1;
			}
			case 'MoveCursor': {
				const x = Math.max(0, Math.min(this.width - 1, Number(args[0] ?? 0) | 0));
				const y = Math.max(0, Math.min(this.height - 1, Number(args[1] ?? 0) | 0));
				this.cursorX = x;
				this.cursorY = y;
				if (this.onCursorMove) this.onCursorMove(x, y);
				return 1;
			}
			case 'BitBlt': {
				const xDst = Number(args[0] ?? 0) | 0;
				const yDst = Number(args[1] ?? 0) | 0;
				const w = Number(args[2] ?? 0) | 0;
				const h = Number(args[3] ?? 0) | 0;
				const xSrc = Number(args[4] ?? 0) | 0;
				const ySrc = Number(args[5] ?? 0) | 0;
				if (w <= 0 || h <= 0) return 0;
				// Copy via temporary buffer so overlapping self-blits stay exact.
				const temp = new Uint8ClampedArray(w * h * 4);
				for (let row = 0; row < h; row++) {
					const sy = ySrc + row;
					if (sy < 0 || sy >= this.height) continue;
					for (let col = 0; col < w; col++) {
						const sx = xSrc + col;
						if (sx < 0 || sx >= this.width) continue;
						const sIdx = (sy * this.width + sx) * 4;
						const tIdx = (row * w + col) * 4;
						temp[tIdx] = this.framebuffer[sIdx];
						temp[tIdx + 1] = this.framebuffer[sIdx + 1];
						temp[tIdx + 2] = this.framebuffer[sIdx + 2];
						temp[tIdx + 3] = 255;
					}
				}
				for (let row = 0; row < h; row++) {
					const dy = yDst + row;
					if (dy < 0 || dy >= this.height) continue;
					for (let col = 0; col < w; col++) {
						const dx = xDst + col;
						if (dx < 0 || dx >= this.width) continue;
						const dIdx = (dy * this.width + dx) * 4;
						const tIdx = (row * w + col) * 4;
						this.framebuffer[dIdx] = temp[tIdx];
						this.framebuffer[dIdx + 1] = temp[tIdx + 1];
						this.framebuffer[dIdx + 2] = temp[tIdx + 2];
						this.framebuffer[dIdx + 3] = 255;
					}
				}
				return 1;
			}
			case 'Output': {
				const style = Number(args[0] ?? 0);
				const points = (args[1] as Win16Point[] | undefined) ?? [];
				const colorRef = Number(args[2] ?? 0x00ffffff);
				const [r, g, b] = colorRefToRgb(colorRef);
				if (style === DisplayOutputStyle.OS_RECTANGLE && points.length >= 2) {
					const left = Math.min(points[0].x, points[1].x) | 0;
					const right = Math.max(points[0].x, points[1].x) | 0;
					const top = Math.min(points[0].y, points[1].y) | 0;
					const bottom = Math.max(points[0].y, points[1].y) | 0;
					for (let py = top; py < bottom; py++) {
						for (let px = left; px < right; px++) {
							this.setPixelRgb(px, py, r, g, b);
						}
					}
					return 1;
				}
				if (style === DisplayOutputStyle.OS_POLYLINE && points.length >= 2) {
					for (let i = 0; i < points.length - 1; i++) {
						this.drawLineRgb(points[i].x, points[i].y, points[i + 1].x, points[i + 1].y, r, g, b);
					}
					return 1;
				}
				if (style === DisplayOutputStyle.OS_SCANLINES && points.length >= 2) {
					const y = points[0].y | 0;
					const x0 = Math.min(points[0].x, points[1].x) | 0;
					const x1 = Math.max(points[0].x, points[1].x) | 0;
					for (let px = x0; px <= x1; px++) {
						this.setPixelRgb(px, y, r, g, b);
					}
					return 1;
				}
				return 0;
			}
			default:
				return 0;
		}
	}

	// --- MOUSE.DRV ---

	private handleMouse(proc: string, args: readonly unknown[]): unknown {
		switch (proc) {
			case 'Inquire':
				return {
					msExist: 1,
					msRelative: 0, // 1:1 absolute host pointer
					msNumButtons: 2,
					msRate: 60,
					msXThresh: 0,
					msYThresh: 0,
				};
			case 'Enable':
				this.mouseEventProc = Number(args[0] ?? 0);
				this.mouseEnabled = true;
				return 1;
			case 'Disable':
				this.mouseEnabled = false;
				this.mouseEventProc = 0;
				return 1;
			case 'MouseGetIntVect':
				return 0xffff; // HLE virtualized mouse, no legacy IRQ12/COM1 vector
			default:
				return 0;
		}
	}

	// --- KEYBOARD.DRV ---

	private handleKeyboard(proc: string, args: readonly unknown[]): unknown {
		switch (proc) {
			case 'Inquire':
				return { kbBegin: 0x01, kbEnd: 0x58, kbStateSize: 256 };
			case 'Enable':
				this.keyboardEnabled = true;
				return 1;
			case 'Disable':
				this.keyboardEnabled = false;
				return 1;
			case 'ToAscii': {
				const vk = Number(args[0] ?? 0) & 0xff;
				if (vk >= 0x20 && vk <= 0x7e) return String.fromCharCode(vk);
				return '';
			}
			case 'AnsiToOem':
			case 'OemToAnsi':
				return String(args[0] ?? '');
			case 'OemKeyScan':
			case 'VkKeyScan':
				return Number(args[0] ?? 0) & 0xff;
			case 'GetKeyboardType': {
				const typeFlag = Number(args[0] ?? 0);
				if (typeFlag === 0) return 4; // Enhanced 101/102-key keyboard
				if (typeFlag === 1) return 0; // Subtype
				return 12; // 12 function keys
			}
			default:
				return 0;
		}
	}

	// --- SYSTEM.DRV ---

	private handleSystem(proc: string, args: readonly unknown[]): unknown {
		switch (proc) {
			case 'InquireSystem':
				return { resolutionMs: 55 };
			case 'CreateSystemTimer': {
				const id = this.nextTimerId++;
				this.timers.set(id, {
					rateMs: Number(args[0] ?? 55),
					callback: Number(args[1] ?? 0),
				});
				return id;
			}
			case 'KillSystemTimer': {
				const id = Number(args[0] ?? 0);
				return this.timers.delete(id) ? 0 : id;
			}
			case 'GetSystemmsecCount':
				return (this.nowMs() - this.bootMs) >>> 0;
			default:
				return 0;
		}
	}
}
