// Minimal loader and typed wrapper for public/vibedos-wasm/vibe-explorer.wasm.
// Zero-import standalone WASM core usable from both browser and Node runtimes
// across winxp (32-bit) and winxp-x64 shells.

export interface ExplorerWasmExports {
	memory: WebAssembly.Memory;
	explorer_get_version(): number;
	explorer_scratch_ptr(): number;
	explorer_scratch_cap(): number;
	explorer_create(width: number, height: number, era: number): number;
	explorer_destroy(handle: number): void;
	explorer_set_root(handle: number, pathPtr: number, pathLen: number): number;
	explorer_clear_items(handle: number): void;
	explorer_add_item(
		handle: number,
		namePtr: number,
		nameLen: number,
		kind: number,
		sizeLo: number,
	): number;
	explorer_get_item_count(handle: number): number;
	explorer_get_selected_index(handle: number): number;
	explorer_get_root_ptr(handle: number): number;
	explorer_get_root_len(handle: number): number;
	explorer_get_item_name_ptr(handle: number, idx: number): number;
	explorer_get_item_name_len(handle: number, idx: number): number;
	explorer_get_item_kind(handle: number, idx: number): number;
	explorer_get_item_size(handle: number, idx: number): number;
	explorer_get_last_activated_index(handle: number): number;
	explorer_get_scroll_y(handle: number): number;
	explorer_get_focus_pane(handle: number): number;
	explorer_get_view_mode(handle: number): number;
	explorer_get_max_scroll_y(handle: number): number;
	explorer_set_scroll_y(handle: number, scrollY: number): number;
	explorer_get_scrollbar_visible(handle: number): number;
	explorer_get_scrollbar_thumb_y(handle: number): number;
	explorer_get_scrollbar_thumb_h(handle: number): number;
	explorer_hit_test_item(handle: number, x: number, y: number): number;
	explorer_rename_item(handle: number, idx: number, namePtr: number, nameLen: number): number;
	explorer_remove_item(handle: number, idx: number): number;
	explorer_handle_wheel(handle: number, deltaY: number): number;
	explorer_handle_scroll_drag(handle: number, y: number): number;
	explorer_resize(handle: number, width: number, height: number): void;
	explorer_set_view_mode(handle: number, mode: number): void;
	explorer_handle_key(handle: number, vk: number): number;
	explorer_handle_click(handle: number, x: number, y: number): number;
	explorer_handle_dblclick(handle: number, x: number, y: number): number;
	explorer_render(handle: number): number;
	explorer_fb_ptr(handle: number): number;
	explorer_fb_len(handle: number): number;
	explorer_width(handle: number): number;
	explorer_height(handle: number): number;
	explorer_get_dirty(handle: number): number;
	explorer_clear_dirty(handle: number): void;
}

export const EXPLORER_ITEM_KIND = {
	File: 0,
	Folder: 1,
	Drive: 2,
} as const;

export const EXPLORER_ERA = {
	XpLunaBlue: 0,
	Classic: 1,
} as const;

export const EXPLORER_VIEW_MODE = {
	Details: 0,
	Icons: 1,
	List: 2,
} as const;

export const EXPLORER_ACTION = {
	None: 0,
	Navigated: 1,
	Activated: 2,
	Selection: 3,
	Back: 4,
	Scroll: 5,
} as const;

import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const DEFAULT_EXPLORER_WASM_URL = '/vibedos-wasm/vibe-explorer.wasm';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let cachedExports: ExplorerWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<ExplorerWasmExports> | null = null;
let warmFailureWarned = false;

export function getExplorerWasmExports(): ExplorerWasmExports | null {
	return cachedExports;
}

export function isExplorerWasmReady(): boolean {
	return cachedExports !== null;
}

export function resetExplorerWasmForTest(): void {
	cachedExports = null;
	cachedModule = null;
	loadPromise = null;
	warmFailureWarned = false;
}

export async function loadExplorerWasmFromBytes(
	bytes: BufferSource,
): Promise<ExplorerWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as ExplorerWasmExports;
	cachedExports = exports;
	warmFailureWarned = false;
	return exports;
}

export function loadExplorerWasm(
	url = DEFAULT_EXPLORER_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<ExplorerWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<ExplorerWasmExports> => {
		const manifest = await loadWasmManifest(resolveUrl);
		const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
		const res = await fetch(resolved);
		if (!res.ok) {
			throw new Error(`Failed to fetch ${resolved}: HTTP ${res.status}`);
		}
		if (!cachedModule) {
			if (
				typeof WebAssembly.compileStreaming === 'function' &&
				res.headers?.get?.('content-type')?.includes('application/wasm')
			) {
				cachedModule = await WebAssembly.compileStreaming(res);
			} else {
				const bytes = await res.arrayBuffer();
				cachedModule = await WebAssembly.compile(bytes);
			}
		}
		const instance = await WebAssembly.instantiate(cachedModule, {});
		const exports = instance.exports as unknown as ExplorerWasmExports;
		cachedExports = exports;
		warmFailureWarned = false;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) {
			loadPromise = null;
		}
	});
	return pending;
}

// Non-blocking boot-time preload of vibe-explorer.wasm.
// Shares the same in-flight promise as loadExplorerWasm so opening Explorer never double-fetches.
export function warmExplorerWasm(
	url = DEFAULT_EXPLORER_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<ExplorerWasmExports | null> {
	if (cachedExports) return Promise.resolve(cachedExports);
	return loadExplorerWasm(url, resolveUrl).catch((err) => {
		if (!warmFailureWarned) {
			warmFailureWarned = true;
			const msg = err instanceof Error ? err.message : String(err);
			console.warn(`[vibe-explorer.wasm] warm preload failed (${msg}); will retry on open`);
		}
		return null;
	});
}

export class ExplorerWasmInstance {
	readonly exports: ExplorerWasmExports;
	readonly handle: number;

	constructor(exports: ExplorerWasmExports, width = 640, height = 420, era: number = EXPLORER_ERA.XpLunaBlue) {
		this.exports = exports;
		this.handle = exports.explorer_create(width, height, era);
		if (this.handle === 0) {
			throw new Error('vibe-explorer.wasm: no free instance slots');
		}
	}

	private writeScratch(text: string): { ptr: number; len: number } {
		const encoded = textEncoder.encode(text);
		const cap = this.exports.explorer_scratch_cap();
		const len = Math.min(encoded.byteLength, cap);
		const ptr = this.exports.explorer_scratch_ptr() >>> 0;
		new Uint8Array(this.exports.memory.buffer, ptr, len).set(encoded.subarray(0, len));
		return { ptr, len };
	}

	setRoot(path: string): void {
		const { ptr, len } = this.writeScratch(path);
		this.exports.explorer_set_root(this.handle, ptr, len);
	}

	getRoot(): string {
		const ptr = this.exports.explorer_get_root_ptr(this.handle) >>> 0;
		const len = this.exports.explorer_get_root_len(this.handle) >>> 0;
		return textDecoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, len));
	}

	clearItems(): void {
		this.exports.explorer_clear_items(this.handle);
	}

	addItem(name: string, kind: number = EXPLORER_ITEM_KIND.File, sizeLo = 0): number {
		const { ptr, len } = this.writeScratch(name);
		return this.exports.explorer_add_item(this.handle, ptr, len, kind, sizeLo);
	}

	handleKey(vk: number): number {
		return this.exports.explorer_handle_key(this.handle, vk);
	}

	handleClick(x: number, y: number): number {
		return this.exports.explorer_handle_click(this.handle, x, y);
	}

	handleDoubleClick(x: number, y: number): number {
		return this.exports.explorer_handle_dblclick(this.handle, x, y);
	}

	resize(width: number, height: number): void {
		this.exports.explorer_resize(this.handle, Math.floor(width), Math.floor(height));
	}

	getItemName(idx: number): string {
		const ptr = this.exports.explorer_get_item_name_ptr(this.handle, idx) >>> 0;
		const len = this.exports.explorer_get_item_name_len(this.handle, idx) >>> 0;
		if (ptr === 0 || len === 0) return '';
		return textDecoder.decode(new Uint8Array(this.exports.memory.buffer, ptr, len));
	}

	getItemKind(idx: number): number {
		return this.exports.explorer_get_item_kind(this.handle, idx) >>> 0;
	}

	getItemSize(idx: number): number {
		return this.exports.explorer_get_item_size(this.handle, idx) >>> 0;
	}

	getLastActivatedIndex(): number {
		return this.exports.explorer_get_last_activated_index(this.handle) >>> 0;
	}

	getScrollY(): number {
		return this.exports.explorer_get_scroll_y(this.handle) >>> 0;
	}

	getFocusPane(): number {
		return this.exports.explorer_get_focus_pane(this.handle) >>> 0;
	}

	width(): number {
		return this.exports.explorer_width(this.handle) >>> 0;
	}

	height(): number {
		return this.exports.explorer_height(this.handle) >>> 0;
	}

	setViewMode(mode: number): void {
		this.exports.explorer_set_view_mode(this.handle, mode);
	}

	getViewMode(): number {
		return this.exports.explorer_get_view_mode(this.handle) >>> 0;
	}

	getMaxScrollY(): number {
		return this.exports.explorer_get_max_scroll_y(this.handle) >>> 0;
	}

	setScrollY(scrollY: number): number {
		return this.exports.explorer_set_scroll_y(this.handle, Math.max(0, Math.floor(scrollY))) >>> 0;
	}

	isScrollbarVisible(): boolean {
		return (this.exports.explorer_get_scrollbar_visible(this.handle) >>> 0) !== 0;
	}

	getScrollbarThumb(): { visible: boolean; y: number; h: number } {
		return {
			visible: this.isScrollbarVisible(),
			y: this.exports.explorer_get_scrollbar_thumb_y(this.handle),
			h: this.exports.explorer_get_scrollbar_thumb_h(this.handle),
		};
	}

	hitTestItem(x: number, y: number): number {
		return this.exports.explorer_hit_test_item(this.handle, Math.floor(x), Math.floor(y));
	}

	renameItem(idx: number, newName: string): boolean {
		const { ptr, len } = this.writeScratch(newName);
		return this.exports.explorer_rename_item(this.handle, idx, ptr, len) !== 0;
	}

	removeItem(idx: number): boolean {
		return this.exports.explorer_remove_item(this.handle, idx) !== 0;
	}

	handleWheel(deltaY: number): number {
		return this.exports.explorer_handle_wheel(this.handle, Math.trunc(deltaY));
	}

	handleScrollDrag(y: number): number {
		return this.exports.explorer_handle_scroll_drag(this.handle, Math.floor(y));
	}

	isDirty(): boolean {
		return (this.exports.explorer_get_dirty(this.handle) >>> 0) !== 0;
	}

	clearDirty(): void {
		this.exports.explorer_clear_dirty(this.handle);
	}

	render(): number {
		return this.exports.explorer_render(this.handle);
	}

	getSelectedIndex(): number {
		return this.exports.explorer_get_selected_index(this.handle);
	}

	getItemCount(): number {
		return this.exports.explorer_get_item_count(this.handle);
	}

	getFramebuffer(): Uint8ClampedArray {
		const ptr = this.exports.explorer_fb_ptr(this.handle) >>> 0;
		const len = this.exports.explorer_fb_len(this.handle) >>> 0;
		return new Uint8ClampedArray(this.exports.memory.buffer, ptr, len);
	}

	dispose(): void {
		this.exports.explorer_destroy(this.handle);
	}
}
