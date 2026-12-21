// Interactive DOM window bridge for real compiled NT5.1 WASM applications.
// Mounts a native Win32 app (currently public/vibedos-wasm/nt51-notepad.wasm)
// into a container element with zero x86/x64 CPU emulation.

import {
	EM_SETMODIFY,
	Nt51WasmHost,
	WM_CLOSE,
	WM_SETFOCUS,
	WM_SIZE,
	type Win32Window,
} from './nt51WasmHost.ts';

export interface Nt51DomNotepadHandle {
	host: Nt51WasmHost;
	mainHwnd: number;
	editHwnd: number;
	textarea: HTMLTextAreaElement;
	resize: (width: number, height: number) => void;
	setText: (text: string) => void;
	getText: () => string;
	focus: () => void;
	close: () => void;
}

export async function mountNt51Notepad(
	container: HTMLElement,
	options?: {
		wasmUrl?: string;
		wasmBytes?: ArrayBuffer | Uint8Array;
		initialText?: string;
		onTitleChange?: (title: string) => void;
		onClose?: (exitCode: number) => void;
	}
): Promise<Nt51DomNotepadHandle> {
	let wasmBytes = options?.wasmBytes;
	if (!wasmBytes) {
		const url = options?.wasmUrl ?? '/vibedos-wasm/nt51-notepad.wasm';
		const res = await fetch(url);
		if (!res.ok) {
			throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
		}
		wasmBytes = new Uint8Array(await res.arrayBuffer());
	}

	const textarea = document.createElement('textarea');
	textarea.spellcheck = false;
	textarea.style.position = 'absolute';
	textarea.style.left = '0px';
	textarea.style.top = '0px';
	textarea.style.width = '100%';
	textarea.style.height = '100%';
	textarea.style.border = '0';
	textarea.style.margin = '0';
	textarea.style.padding = '4px 6px';
	textarea.style.boxSizing = 'border-box';
	textarea.style.resize = 'none';
	textarea.style.outline = 'none';
	textarea.style.background = '#ffffff';
	textarea.style.color = '#000000';
	textarea.style.fontFamily = '"Lucida Console", "Consolas", monospace';
	textarea.style.fontSize = '13px';

	container.style.position = container.style.position || 'relative';
	container.style.overflow = 'hidden';
	container.appendChild(textarea);

	let mainHwnd = 0;
	let editHwnd = 0;

	const syncEditRect = (win: Win32Window): void => {
		if (win.hwnd !== editHwnd) return;
		textarea.style.left = `${win.x}px`;
		textarea.style.top = `${win.y}px`;
		textarea.style.width = `${Math.max(1, win.width)}px`;
		textarea.style.height = `${Math.max(1, win.height)}px`;
	};

	const host = new Nt51WasmHost({
		onCreateWindow: (win) => {
			const cls = win.className.toLowerCase();
			if (cls === 'notepad') mainHwnd = win.hwnd;
			if (cls === 'edit') {
				editHwnd = win.hwnd;
				syncEditRect(win);
			}
		},
		onMoveWindow: syncEditRect,
		onSetWindowText: (win, text) => {
			if (win.hwnd === mainHwnd) options?.onTitleChange?.(text);
			if (win.hwnd === editHwnd && textarea.value !== text) textarea.value = text;
		},
		onQuit: (code) => {
			options?.onClose?.(code);
		},
	});

	await host.instantiate(wasmBytes);

	// Initialize Notepad using real compiled WinMain (returns immediately when queue is empty).
	const winMain = host.exports.WinMain as (
		hInst: number,
		hPrev: number,
		cmdLine: number,
		cmdShow: number
	) => number;
	winMain(0x00400000, 0, host.writeUtf16(''), 5);

	mainHwnd = mainHwnd || host.findWindowByClass('Notepad')?.hwnd || 0;
	editHwnd = editHwnd || host.findWindowByClass('Edit')?.hwnd || 0;

	const resize = (width: number, height: number): void => {
		const w = Math.max(1, Math.round(width));
		const h = Math.max(1, Math.round(height));
		if (!mainHwnd) return;
		const mainWin = host.windows.get(mainHwnd);
		if (mainWin) {
			mainWin.width = w;
			mainWin.height = h;
		}
		host.dispatchMessage(mainHwnd, WM_SIZE, Nt51WasmHost.sizeRestored, host.packLParam(w, h));
	};

	const setText = (text: string): void => {
		textarea.value = text;
		if (editHwnd) {
			const win = host.windows.get(editHwnd);
			if (win) win.text = text;
		}
	};

	if (options?.initialText !== undefined) setText(options.initialText);

	const onInput = (): void => {
		if (!editHwnd) return;
		const win = host.windows.get(editHwnd);
		if (win) win.text = textarea.value;
		host.dispatchMessage(editHwnd, EM_SETMODIFY, 1, 0);
	};
	textarea.addEventListener('input', onInput);

	const onFocus = (): void => {
		if (mainHwnd) host.dispatchMessage(mainHwnd, WM_SETFOCUS, 0, 0);
	};
	textarea.addEventListener('focus', onFocus);

	const ro =
		typeof ResizeObserver !== 'undefined'
			? new ResizeObserver((entries) => {
					const rect = entries[0]?.contentRect;
					if (rect && rect.width > 0 && rect.height > 0) {
						resize(rect.width, rect.height);
					}
				})
			: null;
	ro?.observe(container);

	const initialW = container.clientWidth || 640;
	const initialH = container.clientHeight || 420;
	resize(initialW, initialH);

	return {
		host,
		mainHwnd,
		editHwnd,
		textarea,
		resize,
		setText,
		getText: () => textarea.value,
		focus: () => textarea.focus(),
		close: () => {
			ro?.disconnect();
			textarea.removeEventListener('input', onInput);
			textarea.removeEventListener('focus', onFocus);
			if (mainHwnd) host.dispatchMessage(mainHwnd, WM_CLOSE, 0, 0);
			textarea.remove();
		},
	};
}

export type RatpakBinaryOp = 'add' | 'sub' | 'mul' | 'div' | 'pow';
export type RatpakUnaryOp = 'fact' | 'sin' | 'cos' | 'tan' | 'exp' | 'ln' | 'sqrt' | 'pi';
export type RatpakAngleUnit = 'deg' | 'rad' | 'grad';

const BINARY_OP_CODE: Record<RatpakBinaryOp, number> = {
	add: 0,
	sub: 1,
	mul: 2,
	div: 3,
	pow: 4,
};

const UNARY_OP_CODE: Record<RatpakUnaryOp, number> = {
	fact: 0,
	sin: 1,
	cos: 2,
	tan: 3,
	exp: 4,
	ln: 5,
	sqrt: 6,
	pi: 7,
};

const ANGLE_CODE: Record<RatpakAngleUnit, number> = {
	deg: 0,
	rad: 1,
	grad: 2,
};

/**
 * Typed wrapper around the real compiled Microsoft Windows XP SP1 `ratpak`
 * arbitrary-precision math engine (`public/vibedos-wasm/nt51-ratpak.wasm`).
 */
export class Nt51RatpakEngine {
	private instance!: WebAssembly.Instance;
	private memory!: WebAssembly.Memory;
	private precision = 32;
	private radix = 10;

	async instantiate(wasmBytes?: ArrayBuffer | Uint8Array, wasmUrl = '/vibedos-wasm/nt51-ratpak.wasm'): Promise<this> {
		let bytes = wasmBytes;
		if (!bytes) {
			const res = await fetch(wasmUrl);
			if (!res.ok) throw new Error(`Failed to fetch ${wasmUrl}: HTTP ${res.status}`);
			bytes = new Uint8Array(await res.arrayBuffer());
		}
		const { instance } = await WebAssembly.instantiate(bytes, {});
		this.instance = instance;
		this.memory = instance.exports.memory as WebAssembly.Memory;
		(instance.exports.ratpak_init as (radix: number, precision: number) => void)(this.radix, this.precision);
		return this;
	}

	private writeCStr(s: string): number {
		const enc = new TextEncoder().encode(`${s}\0`);
		const alloc = this.instance.exports.ratpak_alloc_buf as (n: number) => number;
		const ptr = alloc(enc.length);
		new Uint8Array(this.memory.buffer, ptr, enc.length).set(enc);
		return ptr;
	}

	private readCStr(ptr: number): string {
		const view = new Uint8Array(this.memory.buffer);
		let end = ptr;
		while (end < view.length && view[end] !== 0) end++;
		return new TextDecoder().decode(view.subarray(ptr, end));
	}

	private freeBuf(ptr: number): void {
		(this.instance.exports.ratpak_free_buf as (p: number) => void)(ptr);
	}

	private formatResult(raw: string): string {
		const trimmed = raw.trim();
		return trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
	}

	binary(op: RatpakBinaryOp, a: string, b: string): string {
		const pa = this.writeCStr(a);
		const pb = this.writeCStr(b);
		try {
			const fn = this.instance.exports.ratpak_eval_binary as (
				op: number,
				a: number,
				b: number,
				radix: number,
				precision: number
			) => number;
			return this.formatResult(this.readCStr(fn(BINARY_OP_CODE[op], pa, pb, this.radix, this.precision)));
		} finally {
			this.freeBuf(pa);
			this.freeBuf(pb);
		}
	}

	unary(op: RatpakUnaryOp, a: string, angleUnit: RatpakAngleUnit = 'deg'): string {
		const pa = this.writeCStr(a);
		try {
			const fn = this.instance.exports.ratpak_eval_unary as (
				op: number,
				a: number,
				angle: number,
				radix: number,
				precision: number
			) => number;
			return this.formatResult(
				this.readCStr(fn(UNARY_OP_CODE[op], pa, ANGLE_CODE[angleUnit], this.radix, this.precision))
			);
		} finally {
			this.freeBuf(pa);
		}
	}
}
