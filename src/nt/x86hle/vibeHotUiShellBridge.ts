// Typed TypeScript bridge to the 5 Rust Windows UI/Shell hot engines exported
// from public/vibedos-wasm/vibe-hot.wasm (rust/crates/vibe-hot/src/ui_shell_fast.rs):
// - uxtheme_exact: 9-slice era .msstyles background rendering
// - gdi32_hot::blitter: BitBlt, AlphaBlend, GradientFill
// - shell32_hot::pidl_paths: StrCmpLogicalW, PathMatchSpecW, StrFormatByteSizeW
// - user32_hot: GetSystemMetricsForDpi
// - comctl32_exact: O(1) virtual SysListView32 hit-testing
//
// Every wrapper degrades gracefully when WASM is not yet loaded or disabled.

import { getVibeHotExports, type VibeHotExports } from '../../dos/vibeHot';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function withScratchBytes<T>(
	ex: VibeHotExports,
	input: Uint8Array,
	fn: (ptr: number, len: number) => T,
): T {
	const len = input.byteLength;
	if (len === 0) {
		return fn(0, 0);
	}
	const ptr = ex.hot_alloc(len) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, ptr, len).set(input);
		return fn(ptr, len);
	} finally {
		ex.hot_free(ptr, len);
	}
}

function readResultString(ex: VibeHotExports, len: number): string | null {
	if (len < 0 || !ex.hot_result_ptr) return null;
	if (len === 0) return '';
	const ptr = ex.hot_result_ptr() >>> 0;
	const copy = new Uint8Array(len);
	copy.set(new Uint8Array(ex.memory.buffer, ptr, len));
	return textDecoder.decode(copy);
}

// ---------------------------------------------------------------------------
// 1. uxtheme_exact: 9-slice era .msstyles background renderer
// ---------------------------------------------------------------------------

export const HOT_THEME_ERA = {
	XpLunaBlue: 0,
	XpLunaOlive: 1,
	XpLunaSilver: 2,
	VistaAero: 3,
	Win7Aero: 4,
	Win81: 5,
	Win10Fluent: 6,
	Win11MicaLight: 7,
	Win11MicaDark: 8,
} as const;

export type HotThemeEraCode = (typeof HOT_THEME_ERA)[keyof typeof HOT_THEME_ERA];

export interface HotUiRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface HotUxthemeDrawBgParams {
	era: HotThemeEraCode | number;
	classList: string;
	partId: number;
	stateId: number;
	surfaceWidth: number;
	surfaceHeight: number;
	dest: HotUiRect;
	clip?: HotUiRect | null;
}

/**
 * Renders a 9-slice era `.msstyles` part/state into `rgbaOut` (`surfaceWidth * surfaceHeight * 4` bytes).
 * Returns `true` if rendered by Rust WASM, or `false` to fall back to JS.
 */
export function hotUxthemeDrawBg(
	rgbaOut: Uint8Array,
	params: HotUxthemeDrawBgParams,
): boolean {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_uxtheme_draw_bg) return false;

	const surfaceW = params.surfaceWidth >>> 0;
	const surfaceH = params.surfaceHeight >>> 0;
	const byteLen = surfaceW * surfaceH * 4;
	if (byteLen === 0 || rgbaOut.byteLength < byteLen) return false;

	const classBytes = textEncoder.encode(params.classList);
	const outPtr = ex.hot_alloc(byteLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, outPtr, byteLen).set(rgbaOut.subarray(0, byteLen));
		const clip = params.clip;
		const rc = withScratchBytes(ex, classBytes, (clsPtr, clsLen) =>
			ex.hot_uxtheme_draw_bg!(
				params.era >>> 0,
				clsPtr,
				clsLen,
				params.partId | 0,
				params.stateId | 0,
				outPtr,
				surfaceW,
				surfaceH,
				params.dest.x | 0,
				params.dest.y | 0,
				params.dest.w | 0,
				params.dest.h | 0,
				clip ? clip.x | 0 : 0,
				clip ? clip.y | 0 : 0,
				clip ? clip.w | 0 : 0,
				clip ? clip.h | 0 : 0,
			) | 0,
		);
		if (rc !== 0) return false;
		rgbaOut.set(new Uint8Array(ex.memory.buffer, outPtr, byteLen), 0);
		return true;
	} finally {
		ex.hot_free(outPtr, byteLen);
	}
}

// ---------------------------------------------------------------------------
// 2. gdi32_hot::blitter: BitBlt, AlphaBlend, GradientFill
// ---------------------------------------------------------------------------

export const HOT_GDI_ROP = {
	SRCCOPY: 0x00cc0020,
	SRCPAINT: 0x00ee0086,
	SRCAND: 0x008800c6,
	SRCINVERT: 0x00660046,
	SRCERASE: 0x00440328,
	NOTSRCCOPY: 0x00330008,
	PATCOPY: 0x00f00021,
	PATINVERT: 0x005a0049,
	DSTINVERT: 0x00550009,
	BLACKNESS: 0x00000042,
	WHITENESS: 0x00ff0062,
} as const;

export const HOT_GRADIENT_FILL = {
	RectH: 0,
	RectV: 1,
	Triangle: 2,
} as const;

export interface HotGdiBitBltParams {
	dstWidth: number;
	dstHeight: number;
	dstX: number;
	dstY: number;
	width: number;
	height: number;
	src?: Uint8Array | null;
	srcWidth?: number;
	srcHeight?: number;
	srcX?: number;
	srcY?: number;
	rop: number;
	/** Packed RGBA32 pattern color: r | (g << 8) | (b << 16) | (a << 24). */
	patternRgba?: number;
}

/**
 * Executes Win32 `BitBlt` (including overlap-safe self-blit when `params.src === dstRgba`)
 * through `vibe_win::gdi32_hot::blitter`. Returns `true` if handled by WASM, `false` for JS fallback.
 */
export function hotGdiBitBlt(dstRgba: Uint8Array, params: HotGdiBitBltParams): boolean {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_gdi_bitblt) return false;

	const dstW = params.dstWidth >>> 0;
	const dstH = params.dstHeight >>> 0;
	const dstLen = dstW * dstH * 4;
	if (dstLen === 0 || dstRgba.byteLength < dstLen) return false;

	const dstPtr = ex.hot_alloc(dstLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, dstPtr, dstLen).set(dstRgba.subarray(0, dstLen));
		const pat = (params.patternRgba ?? 0xff000000) >>> 0;
		const src = params.src ?? null;

		let rc: number;
		if (src === null) {
			rc =
				ex.hot_gdi_bitblt(
					dstPtr,
					dstW,
					dstH,
					params.dstX | 0,
					params.dstY | 0,
					params.width | 0,
					params.height | 0,
					0,
					0,
					0,
					(params.srcX ?? 0) | 0,
					(params.srcY ?? 0) | 0,
					params.rop >>> 0,
					pat,
				) | 0;
		} else if (src === dstRgba) {
			rc =
				ex.hot_gdi_bitblt(
					dstPtr,
					dstW,
					dstH,
					params.dstX | 0,
					params.dstY | 0,
					params.width | 0,
					params.height | 0,
					dstPtr,
					dstW,
					dstH,
					(params.srcX ?? 0) | 0,
					(params.srcY ?? 0) | 0,
					params.rop >>> 0,
					pat,
				) | 0;
		} else {
			const srcW = (params.srcWidth ?? dstW) >>> 0;
			const srcH = (params.srcHeight ?? dstH) >>> 0;
			const srcLen = srcW * srcH * 4;
			if (srcLen === 0 || src.byteLength < srcLen) return false;
			rc = withScratchBytes(ex, src.subarray(0, srcLen), (srcPtr) =>
				ex.hot_gdi_bitblt!(
					dstPtr,
					dstW,
					dstH,
					params.dstX | 0,
					params.dstY | 0,
					params.width | 0,
					params.height | 0,
					srcPtr,
					srcW,
					srcH,
					(params.srcX ?? 0) | 0,
					(params.srcY ?? 0) | 0,
					params.rop >>> 0,
					pat,
				) | 0,
			);
		}
		if (rc !== 1) return false;
		dstRgba.set(new Uint8Array(ex.memory.buffer, dstPtr, dstLen), 0);
		return true;
	} finally {
		ex.hot_free(dstPtr, dstLen);
	}
}

export interface HotGdi32AlphaBlendParams {
	dstWidth: number;
	dstHeight: number;
	dstX: number;
	dstY: number;
	dstRectW: number;
	dstRectH: number;
	srcWidth: number;
	srcHeight: number;
	srcX: number;
	srcY: number;
	srcRectW: number;
	srcRectH: number;
	sourceConstantAlpha?: number;
	useSrcAlpha?: boolean;
}

/**
 * Executes Win32 `msimg32!AlphaBlend` through `vibe_win::gdi32_hot::blitter`
 * (integer Porter-Duff + bilinear scaling). Returns `true` if handled by WASM.
 */
export function hotGdi32AlphaBlend(
	dstRgba: Uint8Array,
	srcRgba: Uint8Array,
	params: HotGdi32AlphaBlendParams,
): boolean {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_gdi32_alpha_blend) return false;

	const dstW = params.dstWidth >>> 0;
	const dstH = params.dstHeight >>> 0;
	const srcW = params.srcWidth >>> 0;
	const srcH = params.srcHeight >>> 0;
	const dstLen = dstW * dstH * 4;
	const srcLen = srcW * srcH * 4;
	if (dstLen === 0 || srcLen === 0 || dstRgba.byteLength < dstLen || srcRgba.byteLength < srcLen) {
		return false;
	}

	const sca = (params.sourceConstantAlpha ?? 255) & 0xff;
	const useSrcAlpha = params.useSrcAlpha ? 1 : 0;

	const dstPtr = ex.hot_alloc(dstLen) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, dstPtr, dstLen).set(dstRgba.subarray(0, dstLen));
		let rc: number;
		if (srcRgba === dstRgba && srcW === dstW && srcH === dstH) {
			rc =
				ex.hot_gdi32_alpha_blend(
					dstPtr,
					dstW,
					dstH,
					params.dstX | 0,
					params.dstY | 0,
					params.dstRectW | 0,
					params.dstRectH | 0,
					dstPtr,
					srcW,
					srcH,
					params.srcX | 0,
					params.srcY | 0,
					params.srcRectW | 0,
					params.srcRectH | 0,
					sca,
					useSrcAlpha,
				) | 0;
		} else {
			rc = withScratchBytes(ex, srcRgba.subarray(0, srcLen), (srcPtr) =>
				ex.hot_gdi32_alpha_blend!(
					dstPtr,
					dstW,
					dstH,
					params.dstX | 0,
					params.dstY | 0,
					params.dstRectW | 0,
					params.dstRectH | 0,
					srcPtr,
					srcW,
					srcH,
					params.srcX | 0,
					params.srcY | 0,
					params.srcRectW | 0,
					params.srcRectH | 0,
					sca,
					useSrcAlpha,
				) | 0,
			);
		}
		if (rc !== 1) return false;
		dstRgba.set(new Uint8Array(ex.memory.buffer, dstPtr, dstLen), 0);
		return true;
	} finally {
		ex.hot_free(dstPtr, dstLen);
	}
}

export interface HotTriVertex {
	x: number;
	y: number;
	/** 16-bit Win32 channel (0x0000..0xFF00). */
	red: number;
	green: number;
	blue: number;
	alpha: number;
}

export interface HotGradientRect {
	upperLeft: number;
	lowerRight: number;
}

export interface HotGradientTriangle {
	vertex1: number;
	vertex2: number;
	vertex3: number;
}

/**
 * Executes Win32 `msimg32!GradientFill` (horizontal rect, vertical rect, or
 * barycentric triangle shading) through `vibe_win::gdi32_hot::blitter`.
 * Returns `true` if handled by WASM, `false` for JS fallback.
 */
export function hotGdiGradientFill(
	dstRgba: Uint8Array,
	dstWidth: number,
	dstHeight: number,
	vertices: readonly HotTriVertex[],
	mesh: readonly HotGradientRect[] | readonly HotGradientTriangle[],
	mode: number,
): boolean {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_gdi_gradient_fill) return false;

	const dstW = dstWidth >>> 0;
	const dstH = dstHeight >>> 0;
	const dstLen = dstW * dstH * 4;
	if (dstLen === 0 || dstRgba.byteLength < dstLen || vertices.length === 0 || mesh.length === 0) {
		return false;
	}

	const isTri = mode === HOT_GRADIENT_FILL.Triangle;
	const vCount = vertices.length;
	const mCount = mesh.length;
	const mStride = isTri ? 3 : 2;

	const dstPtr = ex.hot_alloc(dstLen) >>> 0;
	const vPtr = ex.hot_alloc_u32(vCount * 6) >>> 0;
	const mPtr = ex.hot_alloc_u32(mCount * mStride) >>> 0;
	try {
		new Uint8Array(ex.memory.buffer, dstPtr, dstLen).set(dstRgba.subarray(0, dstLen));
		const vView = new Int32Array(ex.memory.buffer, vPtr, vCount * 6);
		for (let i = 0; i < vCount; i++) {
			const v = vertices[i];
			const base = i * 6;
			vView[base] = v.x | 0;
			vView[base + 1] = v.y | 0;
			vView[base + 2] = v.red & 0xffff;
			vView[base + 3] = v.green & 0xffff;
			vView[base + 4] = v.blue & 0xffff;
			vView[base + 5] = v.alpha & 0xffff;
		}
		const mView = new Uint32Array(ex.memory.buffer, mPtr, mCount * mStride);
		if (isTri) {
			const tris = mesh as readonly HotGradientTriangle[];
			for (let i = 0; i < mCount; i++) {
				mView[i * 3] = tris[i].vertex1 >>> 0;
				mView[i * 3 + 1] = tris[i].vertex2 >>> 0;
				mView[i * 3 + 2] = tris[i].vertex3 >>> 0;
			}
		} else {
			const rects = mesh as readonly HotGradientRect[];
			for (let i = 0; i < mCount; i++) {
				mView[i * 2] = rects[i].upperLeft >>> 0;
				mView[i * 2 + 1] = rects[i].lowerRight >>> 0;
			}
		}

		const rc =
			ex.hot_gdi_gradient_fill(dstPtr, dstW, dstH, vPtr, vCount, mPtr, mCount, mode >>> 0) | 0;
		if (rc !== 1) return false;
		dstRgba.set(new Uint8Array(ex.memory.buffer, dstPtr, dstLen), 0);
		return true;
	} finally {
		ex.hot_free_u32(mPtr, mCount * mStride);
		ex.hot_free_u32(vPtr, vCount * 6);
		ex.hot_free(dstPtr, dstLen);
	}
}

// ---------------------------------------------------------------------------
// 3. shell32_hot::pidl_paths: StrCmpLogicalW, PathMatchSpecW, StrFormatByteSizeW
// ---------------------------------------------------------------------------

function jsFallbackStrCmpLogical(a: string, b: string): number {
	const isDigit = (ch: string) => ch >= '0' && ch <= '9';
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (isDigit(a[i]) && isDigit(b[j])) {
			const si = i;
			while (i < a.length && isDigit(a[i])) i++;
			const sj = j;
			while (j < b.length && isDigit(b[j])) j++;
			const na = a.slice(si, i);
			const nb = b.slice(sj, j);
			const ta = na.replace(/^0+/, '');
			const tb = nb.replace(/^0+/, '');
			if (ta.length !== tb.length) return ta.length < tb.length ? -1 : 1;
			if (ta !== tb) return ta < tb ? -1 : 1;
			if (na.length !== nb.length) return nb.length < na.length ? -1 : 1;
		} else {
			const ca = a[i].toLowerCase();
			const cb = b[j].toLowerCase();
			if (ca !== cb) return ca < cb ? -1 : 1;
			i++;
			j++;
		}
	}
	const ra = a.length - i;
	const rb = b.length - j;
	return ra < rb ? -1 : ra > rb ? 1 : 0;
}

/**
 * Natural numeric string comparison (`shlwapi!StrCmpLogicalW`).
 * Uses Rust WASM when loaded, with an exact pure-JS fallback.
 */
export function hotShellStrCmpLogical(a: string, b: string): number {
	const ex = getVibeHotExports();
	if (ex && ex.hot_shell_str_cmp_logical) {
		const aBytes = textEncoder.encode(a);
		const bBytes = textEncoder.encode(b);
		const rc = withScratchBytes(ex, aBytes, (aPtr, aLen) =>
			withScratchBytes(ex, bBytes, (bPtr, bLen) =>
				ex.hot_shell_str_cmp_logical!(aPtr, aLen, bPtr, bLen) | 0,
			),
		);
		if (rc >= -1 && rc <= 1) return rc;
	}
	return jsFallbackStrCmpLogical(a, b);
}

function jsFallbackGlobMatchCi(text: string, pattern: string): boolean {
	const t = text.toLowerCase();
	const p = pattern.toLowerCase();
	let ti = 0;
	let pi = 0;
	let starPi = -1;
	let starTi = 0;
	while (ti < t.length) {
		if (pi < p.length && (p[pi] === '?' || p[pi] === t[ti])) {
			ti++;
			pi++;
		} else if (pi < p.length && p[pi] === '*') {
			starPi = pi;
			starTi = ti;
			pi++;
		} else if (starPi !== -1) {
			pi = starPi + 1;
			starTi++;
			ti = starTi;
		} else {
			return false;
		}
	}
	while (pi < p.length && p[pi] === '*') pi++;
	return pi === p.length;
}

function jsFallbackPathMatchSpec(file: string, spec: string): boolean {
	if (!spec) return false;
	for (const rawPat of spec.split(';')) {
		const pat = rawPat.trimStart();
		if (!pat) continue;
		if (pat === '*' || pat === '*.*') return true;
		if (jsFallbackGlobMatchCi(file, pat)) return true;
	}
	return false;
}

/**
 * Wildcard path matching (`shlwapi!PathMatchSpecW`, semicolon-delimited patterns).
 * Uses Rust WASM when loaded, with an exact pure-JS fallback.
 */
export function hotShellPathMatchSpec(file: string, spec: string): boolean {
	const ex = getVibeHotExports();
	if (ex && ex.hot_shell_path_match_spec) {
		const fileBytes = textEncoder.encode(file);
		const specBytes = textEncoder.encode(spec);
		const rc = withScratchBytes(ex, fileBytes, (fPtr, fLen) =>
			withScratchBytes(ex, specBytes, (sPtr, sLen) =>
				ex.hot_shell_path_match_spec!(fPtr, fLen, sPtr, sLen) | 0,
			),
		);
		if (rc === 0 || rc === 1) return rc === 1;
	}
	return jsFallbackPathMatchSpec(file, spec);
}

function jsFallbackFormatByteSize(bytes: bigint): string {
	if (bytes < 1024n) {
		return `${bytes} bytes`;
	}
	const units = ['KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
	let val = Number(bytes) / 1024;
	let unitIdx = 0;
	while (val >= 1024 && unitIdx + 1 < units.length) {
		val /= 1024;
		unitIdx++;
	}
	if (val < 10) return `${val.toFixed(2)} ${units[unitIdx]}`;
	if (val < 100) return `${val.toFixed(1)} ${units[unitIdx]}`;
	return `${val.toFixed(0)} ${units[unitIdx]}`;
}

/**
 * Human-readable byte size formatting (`shlwapi!StrFormatByteSizeW`).
 * Uses Rust WASM when loaded, with an exact pure-JS fallback.
 */
export function hotShellFormatByteSize(bytes: number | bigint): string {
	const u64 = typeof bytes === 'bigint' ? bytes : BigInt(Math.max(0, Math.trunc(bytes)));
	const ex = getVibeHotExports();
	if (ex && ex.hot_shell_format_byte_size && ex.hot_result_ptr) {
		const len = ex.hot_shell_format_byte_size(u64) | 0;
		const res = readResultString(ex, len);
		if (res !== null) return res;
	}
	return jsFallbackFormatByteSize(u64);
}

// ---------------------------------------------------------------------------
// 4. user32_hot: GetSystemMetricsForDpi
// ---------------------------------------------------------------------------

/**
 * Queries DPI-scaled Win32 `GetSystemMetricsForDpi(index, dpi)` via Rust WASM.
 * Returns `null` when WASM is unavailable so callers can fall back to JS.
 */
export function hotUser32SystemMetricsDpi(index: number, dpi = 96): number | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_user32_system_metrics_dpi) return null;
	return ex.hot_user32_system_metrics_dpi(index | 0, dpi >>> 0) | 0;
}

// ---------------------------------------------------------------------------
// 5. comctl32_exact: O(1) virtual SysListView32 hit-testing
// ---------------------------------------------------------------------------

export const HOT_LV_VIEW = {
	Icon: 0,
	Details: 1,
	SmallIcon: 2,
	List: 3,
	Tile: 4,
} as const;

export const HOT_LVHT = {
	Nowhere: 0x0001,
	OnItemIcon: 0x0002,
	OnItemLabel: 0x0004,
	OnItemStateIcon: 0x0008,
	Below: 0x0010,
	ToRight: 0x0020,
	ToLeft: 0x0040,
} as const;

export interface HotListViewHitTestParams {
	view: number;
	clientWidth: number;
	clientHeight: number;
	itemCount: number;
	rowHeight?: number;
	/** > 0 sets Details header height, 0 disables header (LVS_NOCOLUMNHEADER), < 0 uses default 22px. */
	headerHeight?: number;
	scrollX?: number;
	scrollY?: number;
	columnWidths?: readonly number[];
	x: number;
	y: number;
}

export interface HotListViewHitTestResult {
	item: number;
	subItem: number;
	flags: number;
}

/**
 * O(1) virtual `SysListView32` hit-testing via `vibe_win::comctl32_exact`.
 * Returns `null` when WASM is unavailable or arguments are invalid.
 */
export function hotComctlListViewHitTest(
	params: HotListViewHitTestParams,
): HotListViewHitTestResult | null {
	const ex = getVibeHotExports();
	if (!ex || !ex.hot_comctl_listview_hittest) return null;

	const cols = params.columnWidths ?? [];
	const colCount = cols.length;
	const colPtr = colCount > 0 ? ex.hot_alloc_u32(colCount) >>> 0 : 0;
	const outPtr = ex.hot_alloc_u32(3) >>> 0;
	try {
		if (colCount > 0) {
			const colView = new Int32Array(ex.memory.buffer, colPtr, colCount);
			for (let i = 0; i < colCount; i++) {
				colView[i] = cols[i] | 0;
			}
		}
		const rc =
			ex.hot_comctl_listview_hittest(
				params.view >>> 0,
				params.clientWidth | 0,
				params.clientHeight | 0,
				params.itemCount >>> 0,
				(params.rowHeight ?? 20) | 0,
				(params.headerHeight ?? -1) | 0,
				(params.scrollX ?? 0) | 0,
				(params.scrollY ?? 0) | 0,
				colPtr,
				colCount,
				params.x | 0,
				params.y | 0,
				outPtr,
			) | 0;
		if (rc === -2) return null;
		const out = new Int32Array(ex.memory.buffer, outPtr, 3);
		return {
			item: out[0],
			subItem: out[1],
			flags: out[2] >>> 0,
		};
	} finally {
		ex.hot_free_u32(outPtr, 3);
		if (colPtr !== 0) {
			ex.hot_free_u32(colPtr, colCount);
		}
	}
}
