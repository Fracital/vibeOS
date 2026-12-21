// Minimal Win32-to-WASM `env` import host for executing real compiled NT5.1
// binaries (such as public/vibedos-wasm/nt51-notepad.wasm and nt51-calc.wasm)
// directly inside Node or a browser without x86/x64 CPU emulation.

export const WM_CREATE = 0x0001;
export const WM_DESTROY = 0x0002;
export const WM_SIZE = 0x0005;
export const WM_SETFOCUS = 0x0007;
export const WM_CLOSE = 0x0010;
export const WM_QUIT = 0x0012;
export const WM_PAINT = 0x000f;
export const WM_COMMAND = 0x0111;
export const EM_SETLIMITTEXT = 0x00c5;
export const EM_SETSEL = 0x00b1;
export const EM_GETSEL = 0x00b0;
export const EM_GETMODIFY = 0x00b8;
export const EM_SETMODIFY = 0x00b9;
export const EM_GETLINECOUNT = 0x00ba;
export const EM_LINEFROMCHAR = 0x00c9;
export const EM_LINEINDEX = 0x00bb;
export const EM_GETFIRSTVISIBLELINE = 0x00ce;
export const EM_SCROLLCARET = 0x00b7;
export const EM_POSFROMCHAR = 0x00d6;

const LMEM_ZEROINIT = 0x0040;
const GMEM_ZEROINIT = 0x0040;
const SIZE_RESTORED = 0;

export interface Win32Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface Win32WindowClass {
	name: string;
	style: number;
	wndProc: number;
	menuName: string;
}

export interface Win32Window {
	hwnd: number;
	className: string;
	title: string;
	style: number;
	exStyle: number;
	parent: number;
	x: number;
	y: number;
	width: number;
	height: number;
	visible: boolean;
	destroyed: boolean;
	wndProc: number;
	text: string;
	modified: boolean;
}

export interface Win32Message {
	hwnd: number;
	message: number;
	wParam: number;
	lParam: number;
	time?: number;
	ptX?: number;
	ptY?: number;
}

export interface Nt51WasmHostOptions {
	strings?: Record<number, string>;
	trace?: boolean;
	onCreateWindow?: (win: Win32Window) => void;
	onMoveWindow?: (win: Win32Window) => void;
	onSetWindowText?: (win: Win32Window, text: string) => void;
	onDestroyWindow?: (win: Win32Window) => void;
	onQuit?: (exitCode: number) => void;
}

type WndProcFn = (hwnd: number, msg: number, wParam: number, lParam: number) => number;

export class Nt51WasmHost {
	instance!: WebAssembly.Instance;
	memory!: WebAssembly.Memory;
	table!: WebAssembly.Table;

	readonly classes = new Map<string, Win32WindowClass>();
	readonly windows = new Map<number, Win32Window>();
	readonly messageQueue: Win32Message[] = [];
	readonly tracedCalls: string[] = [];
	readonly moveHistory: Array<{ hwnd: number; x: number; y: number; w: number; h: number }> = [];
	readonly dispatchedMessages: Array<{ hwnd: number; message: number; wParam: number; lParam: number }> = [];

	quitPosted = false;
	exitCode = 0;
	focusedHwnd = 0;

	private nextHwnd = 0x10010;
	private nextAtom = 0xc001;
	private heapCursor = 0;
	private readonly allocSizes = new Map<number, number>();
	private readonly strings: Record<number, string>;
	private readonly trace: boolean;
	private readonly hooks: Nt51WasmHostOptions;
	private lastError = 0;

	constructor(options: Nt51WasmHostOptions = {}) {
		this.strings = options.strings ?? {};
		this.trace = Boolean(options.trace);
		this.hooks = options;
	}

	async instantiate(wasmBytes: ArrayBuffer | Uint8Array): Promise<this> {
		const mod = await WebAssembly.compile(wasmBytes);
		const envObj = this.createEnvImports();
		const imports = WebAssembly.Module.imports(mod);
		const importObj: Record<string, Record<string, WebAssembly.ImportValue>> = {};
		for (const imp of imports) {
			if (!importObj[imp.module]) importObj[imp.module] = {};
			if (imp.module === 'env') {
				importObj.env[imp.name] = (envObj as Record<string, WebAssembly.ImportValue>)[imp.name];
			}
		}
		this.instance = await WebAssembly.instantiate(mod, importObj);
		this.memory = this.instance.exports.memory as WebAssembly.Memory;
		this.table = this.instance.exports.__indirect_function_table as WebAssembly.Table;

		const heapBaseExp = this.instance.exports.__heap_base as WebAssembly.Global | number | undefined;
		const heapBase =
			typeof heapBaseExp === 'number'
				? heapBaseExp
				: heapBaseExp && typeof heapBaseExp.value === 'number'
					? heapBaseExp.value
					: 1024 * 1024;
		this.heapCursor = (heapBase + 0x1000) & ~15;

		const ctors = this.instance.exports.__wasm_call_ctors as (() => void) | undefined;
		if (typeof ctors === 'function') ctors();
		return this;
	}

	get exports(): Record<string, unknown> {
		return this.instance.exports as Record<string, unknown>;
	}

	private u8(): Uint8Array {
		return new Uint8Array(this.memory.buffer);
	}

	private dv(): DataView {
		return new DataView(this.memory.buffer);
	}

	private ensureCapacity(end: number): void {
		const cur = this.memory.buffer.byteLength;
		if (end <= cur) return;
		const pages = Math.ceil((end - cur) / 65536);
		this.memory.grow(Math.max(4, pages));
	}

	alloc(bytes: number, zero = false): number {
		const aligned = Math.max(8, (Math.ceil(bytes) + 7) & ~7);
		const ptr = this.heapCursor;
		this.ensureCapacity(ptr + aligned + 64);
		this.heapCursor = ptr + aligned;
		this.allocSizes.set(ptr, aligned);
		if (zero) this.u8().fill(0, ptr, ptr + aligned);
		return ptr;
	}

	free(ptr: number): void {
		this.allocSizes.delete(ptr >>> 0);
	}

	readUtf16(ptr: number, maxChars = 4096): string {
		if (!ptr || ptr < 0x10000 && ptr !== 0) {
			// Skip small integer resource IDs (MAKEINTRESOURCEW) cleanly.
			if (ptr < 0x10000) return `#${ptr}`;
		}
		if (!ptr) return '';
		const mem = this.memory.buffer;
		if (ptr < 0 || ptr + 2 > mem.byteLength) return '';
		const view = new DataView(mem);
		let out = '';
		for (let i = 0; i < maxChars; i++) {
			const off = ptr + i * 2;
			if (off + 2 > mem.byteLength) break;
			const ch = view.getUint16(off, true);
			if (ch === 0) break;
			out += String.fromCharCode(ch);
		}
		return out;
	}

	writeUtf16(str: string, dstPtr?: number, maxChars?: number): number {
		const limit = maxChars !== undefined ? Math.max(0, maxChars - 1) : str.length;
		const len = Math.min(str.length, limit);
		const ptr = dstPtr ?? this.alloc((len + 1) * 2, true);
		this.ensureCapacity(ptr + (len + 1) * 2);
		const view = this.dv();
		for (let i = 0; i < len; i++) {
			view.setUint16(ptr + i * 2, str.charCodeAt(i), true);
		}
		view.setUint16(ptr + len * 2, 0, true);
		return ptr;
	}

	writeBytes(bytes: Uint8Array): number {
		const ptr = this.alloc(bytes.length, false);
		this.u8().set(bytes, ptr);
		return ptr;
	}

	postMessage(msg: Win32Message): void {
		this.messageQueue.push(msg);
	}

	dispatchMessage(hwnd: number, message: number, wParam = 0, lParam = 0): number {
		const target = hwnd || this.findMainWindow()?.hwnd || 0;
		const win = this.windows.get(target);
		if (win?.wndProc) {
			return this.callWndProc(win.wndProc, target, message >>> 0, wParam | 0, lParam | 0);
		}
		return this.defWindowProc(target, message >>> 0, wParam | 0, lParam | 0);
	}

	private callWndProc(wndProc: number, hwnd: number, message: number, wParam: number, lParam: number): number {
		if (!wndProc || !this.table || wndProc >= this.table.length) return 0;
		const fn = this.table.get(wndProc) as WndProcFn | null;
		if (typeof fn !== 'function') return 0;
		this.dispatchedMessages.push({ hwnd, message, wParam, lParam });
		return fn(hwnd, message, wParam, lParam) | 0;
	}

	private defWindowProc(hwnd: number, message: number, wParam: number, lParam: number): number {
		const win = this.windows.get(hwnd);
		if (message === WM_CLOSE) {
			if (win) {
				win.destroyed = true;
				this.hooks.onDestroyWindow?.(win);
			}
			if (win && win.parent === 0) {
				this.quitPosted = true;
				this.exitCode = 0;
				this.hooks.onQuit?.(0);
			}
			return 0;
		}
		if (message === WM_DESTROY) {
			if (win) {
				win.destroyed = true;
				this.hooks.onDestroyWindow?.(win);
			}
			return 0;
		}
		void wParam;
		void lParam;
		return 0;
	}

	private resolveClassName(classPtrOrAtom: number): string {
		if (!classPtrOrAtom) return '';
		if (classPtrOrAtom < 0x10000) return `#${classPtrOrAtom}`;
		return this.readUtf16(classPtrOrAtom);
	}

	private createEnvImports(): Record<string, (...args: number[]) => number> {
		const base: Record<string, (...args: number[]) => number> = {
			// Heap & memory
			malloc: (n) => this.alloc(n >>> 0, false),
			calloc: (c, s) => this.alloc((c >>> 0) * (s >>> 0), true),
			realloc: (ptr, size) => {
				const sz = size >>> 0;
				if (!ptr) return this.alloc(sz, false);
				if (!sz) {
					this.free(ptr);
					return 0;
				}
				const oldSz = this.allocSizes.get(ptr >>> 0) ?? 0;
				const np = this.alloc(sz, false);
				if (oldSz > 0) this.u8().copyWithin(np, ptr >>> 0, (ptr >>> 0) + Math.min(oldSz, sz));
				return np;
			},
			free: (ptr) => {
				this.free(ptr);
				return 0;
			},
			LocalAlloc: (flags, bytes) => this.alloc(bytes >>> 0, Boolean(flags & LMEM_ZEROINIT)),
			LocalFree: (ptr) => {
				this.free(ptr);
				return 0;
			},
			LocalReAlloc: (ptr, bytes, flags) => {
				const sz = bytes >>> 0;
				if (!ptr) return this.alloc(sz, Boolean(flags & LMEM_ZEROINIT));
				const oldSz = this.allocSizes.get(ptr >>> 0) ?? 0;
				const np = this.alloc(sz, Boolean(flags & LMEM_ZEROINIT));
				if (oldSz > 0) this.u8().copyWithin(np, ptr >>> 0, (ptr >>> 0) + Math.min(oldSz, sz));
				return np;
			},
			LocalLock: (ptr) => ptr >>> 0,
			LocalUnlock: () => 1,
			LocalSize: (ptr) => this.allocSizes.get(ptr >>> 0) ?? 0,
			GlobalAlloc: (flags, bytes) => this.alloc(bytes >>> 0, Boolean(flags & GMEM_ZEROINIT)),
			GlobalFree: (ptr) => {
				this.free(ptr);
				return 0;
			},
			GlobalLock: (ptr) => ptr >>> 0,
			GlobalUnlock: () => 1,
			GetLastError: () => this.lastError,
			SetLastError: (e) => {
				this.lastError = e >>> 0;
				return 0;
			},
			memset: (dst, val, n) => {
				this.u8().fill(val & 0xff, dst >>> 0, (dst >>> 0) + (n >>> 0));
				return dst >>> 0;
			},
			memcpy: (dst, src, n) => {
				const d = dst >>> 0;
				const s = src >>> 0;
				const len = n >>> 0;
				this.u8().set(this.u8().subarray(s, s + len), d);
				return d;
			},
			memmove: (dst, src, n) => {
				const d = dst >>> 0;
				const s = src >>> 0;
				const len = n >>> 0;
				this.u8().copyWithin(d, s, s + len);
				return d;
			},
			memcmp: (a, b, n) => {
				const u = this.u8();
				const pa = a >>> 0;
				const pb = b >>> 0;
				const len = n >>> 0;
				for (let i = 0; i < len; i++) {
					if (u[pa + i] !== u[pb + i]) return u[pa + i] - u[pb + i];
				}
				return 0;
			},

			// Strings
			lstrlenW: (s) => this.readUtf16(s >>> 0).length,
			wcslen: (s) => this.readUtf16(s >>> 0).length,
			lstrcpyW: (dst, src) => {
				this.writeUtf16(this.readUtf16(src >>> 0), dst >>> 0);
				return dst >>> 0;
			},
			wcscpy: (dst, src) => {
				this.writeUtf16(this.readUtf16(src >>> 0), dst >>> 0);
				return dst >>> 0;
			},
			lstrcpynW: (dst, src, maxChars) => {
				this.writeUtf16(this.readUtf16(src >>> 0), dst >>> 0, maxChars >>> 0);
				return dst >>> 0;
			},
			wcsncpy: (dst, src, maxChars) => {
				const s = this.readUtf16(src >>> 0);
				const d = dst >>> 0;
				const n = maxChars >>> 0;
				const view = this.dv();
				for (let i = 0; i < n; i++) {
					view.setUint16(d + i * 2, i < s.length ? s.charCodeAt(i) : 0, true);
				}
				return d;
			},
			lstrcatW: (dst, src) => {
				this.writeUtf16(this.readUtf16(dst >>> 0) + this.readUtf16(src >>> 0), dst >>> 0);
				return dst >>> 0;
			},
			lstrcmpW: (a, b) => {
				const sa = this.readUtf16(a >>> 0);
				const sb = this.readUtf16(b >>> 0);
				return sa < sb ? -1 : sa > sb ? 1 : 0;
			},
			wcscmp: (a, b) => {
				const sa = this.readUtf16(a >>> 0);
				const sb = this.readUtf16(b >>> 0);
				return sa < sb ? -1 : sa > sb ? 1 : 0;
			},
			lstrcmpiW: (a, b) => {
				const sa = this.readUtf16(a >>> 0).toLowerCase();
				const sb = this.readUtf16(b >>> 0).toLowerCase();
				return sa < sb ? -1 : sa > sb ? 1 : 0;
			},
			wcschr: (s, ch) => {
				const str = this.readUtf16(s >>> 0);
				const c = String.fromCharCode(ch & 0xffff);
				const idx = c === '\0' ? str.length : str.indexOf(c);
				return idx < 0 ? 0 : (s >>> 0) + idx * 2;
			},
			wcsrchr: (s, ch) => {
				const str = this.readUtf16(s >>> 0);
				const c = String.fromCharCode(ch & 0xffff);
				const idx = c === '\0' ? str.length : str.lastIndexOf(c);
				return idx < 0 ? 0 : (s >>> 0) + idx * 2;
			},
			CharNextW: (s) => {
				const p = s >>> 0;
				if (!p) return 0;
				return this.dv().getUint16(p, true) === 0 ? p : p + 2;
			},
			CharUpperW: (p) => {
				const v = p >>> 0;
				if (v < 0x10000) return String.fromCharCode(v).toUpperCase().charCodeAt(0);
				this.writeUtf16(this.readUtf16(v).toUpperCase(), v);
				return v;
			},
			CharLowerW: (p) => {
				const v = p >>> 0;
				if (v < 0x10000) return String.fromCharCode(v).toLowerCase().charCodeAt(0);
				this.writeUtf16(this.readUtf16(v).toLowerCase(), v);
				return v;
			},

			// Resources & metrics
			LoadStringW: (_hInst, id, bufPtr, maxChars) => {
				const s = this.strings[id >>> 0] ?? `STR_${id >>> 0}`;
				if (bufPtr && maxChars > 0) {
					this.writeUtf16(s, bufPtr >>> 0, maxChars >>> 0);
					return Math.min(s.length, Math.max(0, (maxChars >>> 0) - 1));
				}
				return 0;
			},
			LoadIconW: (_hInst, id) => 0x20000 + (id & 0xffff),
			LoadCursorW: (_hInst, id) => 0x30000 + (id & 0xffff),
			LoadAcceleratorsW: () => 0x40001,
			GetSystemMetrics: (idx) => {
				switch (idx) {
					case 0: return 1024; // SM_CXSCREEN
					case 1: return 768;  // SM_CYSCREEN
					case 2: return 17;   // SM_CXVSCROLL
					case 3: return 17;   // SM_CYHSCROLL
					case 4: return 26;   // SM_CYCAPTION
					case 5: return 1;    // SM_CXBORDER
					case 6: return 1;    // SM_CYBORDER
					case 15: return 19;  // SM_CYMENU
					default: return 0;
				}
			},
			GetCommandLineW: () => this.writeUtf16('notepad.exe'),
			GetModuleHandleW: () => 0x00400000,
			GetProcAddress: () => 0,
			GetLocaleInfoW: () => 0,
			GetProfileIntW: (_s, _k, def) => def | 0,
			GetProfileStringW: (_s, _k, defPtr, outPtr, size) => {
				const def = defPtr ? this.readUtf16(defPtr >>> 0) : '';
				if (outPtr && size > 0) this.writeUtf16(def, outPtr >>> 0, size >>> 0);
				return def.length;
			},

			// Window classes & windows
			RegisterWindowMessageW: () => this.nextAtom++,
			InitCommonControls: () => 1,
			InitCommonControlsEx: () => 1,
			GetStockObject: (id) => 0x70000 + (id & 0xff),
			GetSysColorBrush: (id) => 0x71000 + (id & 0xff),
			CreateFontIndirectW: () => 0x80001,
			CreateSolidBrush: () => 0x90001,
			GetDeviceCaps: (_hdc, idx) => (idx === 88 || idx === 90 ? 96 : 32),
			RegisterClassW: (wcPtr) => {
				const view = this.dv();
				const p = wcPtr >>> 0;
				const style = view.getUint32(p, true);
				const wndProc = view.getUint32(p + 4, true);
				const menuName = this.resolveClassName(view.getUint32(p + 32, true));
				const name = this.resolveClassName(view.getUint32(p + 36, true));
				this.classes.set(name.toLowerCase(), { name, style, wndProc, menuName });
				return this.nextAtom++;
			},
			RegisterClassExW: (wcPtr) => {
				const view = this.dv();
				const p = wcPtr >>> 0;
				const style = view.getUint32(p + 4, true);
				const wndProc = view.getUint32(p + 8, true);
				const menuName = this.resolveClassName(view.getUint32(p + 36, true));
				const name = this.resolveClassName(view.getUint32(p + 40, true));
				this.classes.set(name.toLowerCase(), { name, style, wndProc, menuName });
				return this.nextAtom++;
			},
			CreateWindowExW: (exStyle, classPtr, titlePtr, style, x, y, w, h, parent) => {
				const className = this.resolveClassName(classPtr >>> 0);
				const title = titlePtr ? this.readUtf16(titlePtr >>> 0) : '';
				const cls = this.classes.get(className.toLowerCase());
				const hwnd = this.nextHwnd++;
				const win: Win32Window = {
					hwnd,
					className,
					title,
					style: style >>> 0,
					exStyle: exStyle >>> 0,
					parent: parent >>> 0,
					x: x === 0x80000000 ? 0 : x | 0,
					y: y === 0x80000000 ? 0 : y | 0,
					width: w === 0x80000000 || w <= 0 ? 800 : w | 0,
					height: h === 0x80000000 || h <= 0 ? 600 : h | 0,
					visible: Boolean(style & 0x10000000),
					destroyed: false,
					wndProc: cls?.wndProc ?? 0,
					text: title,
					modified: false,
				};
				this.windows.set(hwnd, win);
				if (win.wndProc) {
					const cs = this.alloc(48, true);
					const view = this.dv();
					view.setInt32(cs + 20, win.height, true);
					view.setInt32(cs + 24, win.width, true);
					view.setInt32(cs + 28, win.y, true);
					view.setInt32(cs + 32, win.x, true);
					view.setUint32(cs + 36, win.style, true);
					view.setUint32(cs + 40, titlePtr >>> 0, true);
					view.setUint32(cs + 44, classPtr >>> 0, true);
					this.callWndProc(win.wndProc, hwnd, WM_CREATE, 0, cs);
					this.free(cs);
				}
				this.hooks.onCreateWindow?.(win);
				return hwnd;
			},
			DestroyWindow: (hwnd) => {
				const win = this.windows.get(hwnd >>> 0);
				if (!win) return 0;
				if (win.wndProc) this.callWndProc(win.wndProc, win.hwnd, WM_DESTROY, 0, 0);
				win.destroyed = true;
				this.hooks.onDestroyWindow?.(win);
				return 1;
			},
			ShowWindow: (hwnd, cmd) => {
				const win = this.windows.get(hwnd >>> 0);
				if (!win) return 0;
				win.visible = cmd !== 0;
				return 1;
			},
			UpdateWindow: () => 1,
			MoveWindow: (hwnd, x, y, w, h) => {
				const win = this.windows.get(hwnd >>> 0);
				if (!win) return 0;
				win.x = x | 0;
				win.y = y | 0;
				win.width = w | 0;
				win.height = h | 0;
				this.moveHistory.push({ hwnd: win.hwnd, x: win.x, y: win.y, w: win.width, h: win.height });
				this.hooks.onMoveWindow?.(win);
				return 1;
			},
			GetClientRect: (hwnd, rectPtr) => {
				const win = this.windows.get(hwnd >>> 0);
				const view = this.dv();
				const p = rectPtr >>> 0;
				view.setInt32(p, 0, true);
				view.setInt32(p + 4, 0, true);
				view.setInt32(p + 8, win ? win.width : 800, true);
				view.setInt32(p + 12, win ? win.height : 600, true);
				return 1;
			},
			GetWindowRect: (hwnd, rectPtr) => {
				const win = this.windows.get(hwnd >>> 0);
				const view = this.dv();
				const p = rectPtr >>> 0;
				const x = win ? win.x : 0;
				const y = win ? win.y : 0;
				view.setInt32(p, x, true);
				view.setInt32(p + 4, y, true);
				view.setInt32(p + 8, x + (win ? win.width : 800), true);
				view.setInt32(p + 12, y + (win ? win.height : 600), true);
				return 1;
			},
			SetWindowTextW: (hwnd, textPtr) => {
				const win = this.windows.get(hwnd >>> 0);
				if (!win) return 0;
				const t = textPtr ? this.readUtf16(textPtr >>> 0) : '';
				win.title = t;
				win.text = t;
				this.hooks.onSetWindowText?.(win, t);
				return 1;
			},
			GetWindowTextW: (hwnd, outPtr, maxChars) => {
				const win = this.windows.get(hwnd >>> 0);
				const t = win ? win.text : '';
				if (outPtr && maxChars > 0) this.writeUtf16(t, outPtr >>> 0, maxChars >>> 0);
				return Math.min(t.length, Math.max(0, (maxChars >>> 0) - 1));
			},
			GetWindowTextLengthW: (hwnd) => this.windows.get(hwnd >>> 0)?.text.length ?? 0,
			SetFocus: (hwnd) => {
				const prev = this.focusedHwnd;
				this.focusedHwnd = hwnd >>> 0;
				return prev;
			},
			GetFocus: () => this.focusedHwnd,
			InvalidateRect: () => 1,
			GetMenu: () => 0x50001,
			GetSubMenu: () => 0x50002,
			EnableMenuItem: () => 0,
			CheckMenuItem: () => 0,
			GetDC: () => 0x60001,
			ReleaseDC: () => 1,
			MessageBoxW: () => 1,
			SendMessageW: (hwnd, message, wParam, lParam) => {
				const win = this.windows.get(hwnd >>> 0);
				if (!win) return 0;
				if (message === EM_GETMODIFY) return win.modified ? 1 : 0;
				if (message === EM_SETMODIFY) {
					win.modified = Boolean(wParam);
					return 0;
				}
				if (message === EM_GETLINECOUNT) {
					return Math.max(1, win.text.split('\n').length);
				}
				if (message === EM_SETLIMITTEXT || message === EM_SETSEL || message === EM_SCROLLCARET) {
					return 0;
				}
				if (win.wndProc) return this.callWndProc(win.wndProc, win.hwnd, message >>> 0, wParam | 0, lParam | 0);
				return 0;
			},
			PostMessageW: (hwnd, message, wParam, lParam) => {
				this.postMessage({ hwnd: hwnd >>> 0, message: message >>> 0, wParam: wParam | 0, lParam: lParam | 0 });
				return 1;
			},
			PostQuitMessage: (code) => {
				this.quitPosted = true;
				this.exitCode = code | 0;
				this.hooks.onQuit?.(this.exitCode);
				return 0;
			},
			GetMessageW: (msgPtr) => {
				if (this.quitPosted && this.messageQueue.length === 0) {
					const view = this.dv();
					view.setUint32(msgPtr >>> 0, 0, true);
					view.setUint32((msgPtr >>> 0) + 4, WM_QUIT, true);
					view.setInt32((msgPtr >>> 0) + 8, this.exitCode, true);
					return 0;
				}
				const next = this.messageQueue.shift();
				if (!next) return 0;
				const mainHwnd = next.hwnd || this.findMainWindow()?.hwnd || 0;
				const view = this.dv();
				const p = msgPtr >>> 0;
				view.setUint32(p, mainHwnd, true);
				view.setUint32(p + 4, next.message >>> 0, true);
				view.setInt32(p + 8, next.wParam | 0, true);
				view.setInt32(p + 12, next.lParam | 0, true);
				view.setUint32(p + 16, next.time ?? 0, true);
				view.setInt32(p + 20, next.ptX ?? 0, true);
				view.setInt32(p + 24, next.ptY ?? 0, true);
				return next.message === WM_QUIT ? 0 : 1;
			},
			TranslateMessage: () => 0,
			TranslateAcceleratorW: () => 0,
			DispatchMessageW: (msgPtr) => {
				const view = this.dv();
				const p = msgPtr >>> 0;
				const hwnd = view.getUint32(p, true);
				const message = view.getUint32(p + 4, true);
				const wParam = view.getInt32(p + 8, true);
				const lParam = view.getInt32(p + 12, true);
				const win = this.windows.get(hwnd);
				if (win?.wndProc) {
					return this.callWndProc(win.wndProc, hwnd, message, wParam, lParam);
				}
				return this.defWindowProc(hwnd, message, wParam, lParam);
			},
			DefWindowProcW: (hwnd, message, wParam, lParam) =>
				this.defWindowProc(hwnd >>> 0, message >>> 0, wParam | 0, lParam | 0),
			IsWindow: (hwnd) => {
				const w = this.windows.get(hwnd >>> 0);
				return w && !w.destroyed ? 1 : 0;
			},
			IsChild: (parent, child) => {
				const w = this.windows.get(child >>> 0);
				return w && w.parent === (parent >>> 0) ? 1 : 0;
			},
			GetParent: (hwnd) => this.windows.get(hwnd >>> 0)?.parent ?? 0,
			CreateStatusWindowW: (_style, _text, parent) => {
				const hwnd = this.nextHwnd++;
				this.windows.set(hwnd, {
					hwnd,
					className: 'msctls_statusbar32',
					title: '',
					style: 0,
					exStyle: 0,
					parent: parent >>> 0,
					x: 0,
					y: 0,
					width: 800,
					height: 20,
					visible: false,
					destroyed: false,
					wndProc: 0,
					text: '',
					modified: false,
				});
				return hwnd;
			},
		};

		return new Proxy(base, {
			get: (target, prop) => {
				if (typeof prop === 'string' && prop in target) {
					const fn = target[prop];
					if (!this.trace) return fn;
					return (...args: number[]) => {
						this.tracedCalls.push(prop);
						return fn(...args);
					};
				}
				if (typeof prop === 'string') {
					return () => {
						if (this.trace) this.tracedCalls.push(`stub:${prop}`);
						return 0;
					};
				}
				return undefined;
			},
		});
	}

	findMainWindow(): Win32Window | undefined {
		for (const w of this.windows.values()) {
			if (w.parent === 0 && !w.destroyed) return w;
		}
		return undefined;
	}

	findWindowByClass(className: string): Win32Window | undefined {
		const want = className.toLowerCase();
		for (const w of this.windows.values()) {
			if (w.className.toLowerCase() === want) return w;
		}
		return undefined;
	}

	packLParam(lo: number, hi: number): number {
		return ((hi & 0xffff) << 16) | (lo & 0xffff);
	}

	static sizeRestored = SIZE_RESTORED;
}
