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
} from './nt51WasmHost';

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
