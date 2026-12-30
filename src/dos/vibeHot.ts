// Loads public/vibedos-wasm/vibe-hot.wasm (rust/crates/vibe-hot) with zero imports
// and exposes synchronous C-ABI wrappers for streaming RFC 7932 Brotli decode,
// bulk 32bpp RGBA GDI raster kernels, DIB/RLE/DrawIcon, HiDPI mip downscaling,
// and SB16/OPL3 audio resampling and mixing. Callers keep their TypeScript
// implementation as fallback while the module is loading or if WebAssembly
// instantiation fails.
import { getKernelHmr } from './kernelHmr.ts';

export interface VibeHotExports {
	memory: WebAssembly.Memory;
	hot_alloc(len: number): number;
	hot_free(ptr: number, len: number): void;
	hot_alloc_u32(len: number): number;
	hot_free_u32(ptr: number, len: number): void;
	hot_alloc_f32(len: number): number;
	hot_free_f32(ptr: number, len: number): void;
	hot_brotli_open(len: number): number;
	hot_brotli_in_ptr(job: number): number;
	hot_brotli_pull(job: number): number;
	hot_brotli_out_ptr(job: number): number;
	hot_brotli_status(job: number): number;
	hot_brotli_close(job: number): void;
	hot_gdi_alpha_blend(
		dst: number,
		dstSpan: number,
		dstRows: number,
		src: number,
		srcW: number,
		srcH: number,
		rowStart: number,
		colStart: number,
		dw: number,
		dh: number,
		sw: number,
		sh: number,
		srcOriginX: number,
		srcOriginY: number,
		sca: number,
		flags: number,
	): void;
	hot_gdi_rop3_blt(
		dst: number,
		src: number,
		count: number,
		ropIdx: number,
		solidPatRgb: number,
		flags: number,
	): void;
	hot_gdi_stretch_blt(
		dst: number,
		dstSpan: number,
		dstRows: number,
		src: number,
		srcW: number,
		srcH: number,
		rowStart: number,
		colStart: number,
		absDw: number,
		absDh: number,
		absSw: number,
		absSh: number,
		srcOriginX: number,
		srcOriginY: number,
		ropIdx: number,
		solidPatRgb: number,
		flags: number,
	): void;
	hot_gdi_transparent_blt(
		dst: number,
		dstSpan: number,
		dstRows: number,
		src: number,
		srcW: number,
		srcH: number,
		rowStart: number,
		colStart: number,
		dw: number,
		dh: number,
		sw: number,
		sh: number,
		srcOriginX: number,
		srcOriginY: number,
		keyRgb24: number,
	): void;
	hot_dib_decode_rgba(
		dst: number,
		src: number,
		srcLen: number,
		palette: number,
		paletteLen: number,
		width: number,
		height: number,
		stride: number,
		bpp: number,
		rMask: number,
		gMask: number,
		bMask: number,
		aMask: number,
		flags: number,
	): number;
	hot_dib_decode_rle(
		dst: number,
		src: number,
		srcLen: number,
		palette: number,
		paletteLen: number,
		width: number,
		height: number,
		flags: number,
	): number;
	hot_dib_draw_icon(
		dst: number,
		dstSpan: number,
		dstRows: number,
		color: number,
		colorW: number,
		colorH: number,
		mask: number,
		maskW: number,
		maskH: number,
		rowStart: number,
		colStart: number,
		outW: number,
		outH: number,
		flags: number,
	): void;
	hot_mip_downscale_rgba(
		dst: number,
		dstW: number,
		dstH: number,
		src: number,
		srcW: number,
		srcH: number,
		flags: number,
	): number;
	hot_mip_halve_rgba(
		dst: number,
		src: number,
		srcW: number,
		srcH: number,
		flags: number,
	): number;
	hot_audio_sb16_resample_mix(
		out: number,
		numFrames: number,
		src: number,
		srcBytes: number,
		state: number,
		srcRate: number,
		dstRate: number,
		gainL: number,
		gainR: number,
		flags: number,
	): number;
	hot_audio_opl3_render_stereo(
		out: number,
		numFrames: number,
		channels: number,
		numChannels: number,
		sampleRate: number,
		gainL: number,
		gainR: number,
		opl3Mode: number,
	): void;
	hot_audio_soft_gate_mix(
		dst: number,
		src: number,
		numFrames: number,
		gainL: number,
		gainR: number,
		gateStart: number,
		gateTarget: number,
		gateStep: number,
		clampOutput: number,
	): number;
	hot_result_ptr?: () => number;
	hot_result_len?: () => number;
	// vibe-gl exports
	hot_gl_optimize_stream?: (inPtr: number, inLen: number, statsOut: number) => number;
	hot_gl_transpile_glsl?: (srcPtr: number, srcLen: number, stage: number, target: number) => number;
	hot_gl_fixed_function_shader?: (keyBits: number, alphaFunc: number, stage: number, target: number) => number;
	// vibe-win exports
	hot_dwm_create?: (width: number, height: number, profile: number) => number;
	hot_dwm_destroy?: (handle: number) => void;
	hot_dwm_upsert_surface?: (
		handle: number,
		hwnd: number,
		left: number,
		top: number,
		right: number,
		bottom: number,
		zOrder: number,
		opacity: number,
		flags: number,
		pixelsPtr: number,
		pixelsLen: number,
		clientW: number,
		clientH: number,
	) => number;
	hot_dwm_remove_surface?: (handle: number, hwnd: number) => number;
	hot_dwm_mark_dirty?: (handle: number, left: number, top: number, right: number, bottom: number) => void;
	hot_dwm_compose?: (handle: number) => number;
	hot_dwm_fb_ptr?: (handle: number) => number;
	hot_wininet_crack_url?: (urlPtr: number, urlLen: number, flags: number) => number;
	hot_wininet_canonicalize_url?: (urlPtr: number, urlLen: number, flags: number) => number;
	hot_wininet_combine_url?: (
		basePtr: number,
		baseLen: number,
		relPtr: number,
		relLen: number,
		flags: number,
	) => number;
	hot_setup_parse_inf?: (bytesPtr: number, bytesLen: number) => number;
	hot_help_parse_chm_header?: (dataPtr: number, dataLen: number, outFields: number) => number;
	hot_help_parse_hlp_header?: (dataPtr: number, dataLen: number, outFields: number) => number;
	hot_help_zeck_decompress?: (dataPtr: number, dataLen: number) => number;
	hot_msvcrt_mb_to_wc?: (codePage: number, flags: number, inPtr: number, inLen: number) => number;
	hot_msvcrt_wc_to_mb?: (
		codePage: number,
		flags: number,
		inPtr: number,
		inLen: number,
		defaultChar: number,
		usedDefaultOut: number,
	) => number;
	// vibe-io exports
	hot_net_pkt_encode_connect?: (
		streamId: number,
		streamType: number,
		port: number,
		hostPtr: number,
		hostLen: number,
	) => number;
	hot_net_pkt_encode_data?: (streamId: number, payloadPtr: number, payloadLen: number) => number;
	hot_net_pkt_encode_close?: (streamId: number, reason: number) => number;
	hot_net_pkt_encode_vlan_join?: (
		roomPtr: number,
		roomLen: number,
		namePtr: number,
		nameLen: number,
		keyPtr: number,
		keyLen: number,
	) => number;
	hot_net_pkt_encode_vlan_listen?: (proto: number, port: number) => number;
	hot_net_pkt_decode?: (pktPtr: number, pktLen: number, outMeta: number) => number;
	hot_net_pkt_decode_vlan_accept?: (
		streamId: number,
		op: number,
		bodyPtr: number,
		bodyLen: number,
		outFields: number,
	) => number;
	hot_io_crc32_ieee?: (dataPtr: number, dataLen: number) => number;
	hot_io_parse_mbr?: (sectorPtr: number, sectorLen: number, outEntries: number) => number;
	hot_io_parse_fat_bpb?: (bootPtr: number, bootLen: number, outFields: number) => number;
	hot_io_parse_ntfs_boot?: (bootPtr: number, bootLen: number, outFields: number) => number;
	hot_io_ntfs_decode_runs?: (runsPtr: number, runsLen: number, startVcn: bigint) => number;
	hot_io_ntfs_lznt1_decompress?: (inPtr: number, inLen: number) => number;
	// vibe-win NT executive exports (nt_exec)
	hot_crypto_sha256?: (dataPtr: number, dataLen: number) => number;
	hot_crypto_hmac_sha256?: (keyPtr: number, keyLen: number, dataPtr: number, dataLen: number) => number;
	hot_crypto_aes256_cbc_encrypt?: (
		keyPtr: number,
		keyLen: number,
		ivPtr: number,
		ivLen: number,
		ptPtr: number,
		ptLen: number,
	) => number;
	hot_crypto_aes256_cbc_decrypt?: (
		keyPtr: number,
		keyLen: number,
		ivPtr: number,
		ivLen: number,
		ctPtr: number,
		ctLen: number,
	) => number;
	hot_crypto_dpapi_protect?: (
		dataPtr: number,
		dataLen: number,
		descPtr: number,
		descLen: number,
		entropyPtr: number,
		entropyLen: number,
		flags: number,
	) => number;
	hot_crypto_dpapi_unprotect?: (
		blobPtr: number,
		blobLen: number,
		entropyPtr: number,
		entropyLen: number,
		flags: number,
	) => number;
	hot_search_create?: (withDefaults: number) => number;
	hot_search_destroy?: (handle: number) => void;
	hot_search_upsert?: (
		handle: number,
		idPtr: number,
		idLen: number,
		titlePtr: number,
		titleLen: number,
		subtitlePtr: number,
		subtitleLen: number,
		keywordsPtr: number,
		keywordsLen: number,
		category: number,
		targetPtr: number,
		targetLen: number,
		useCount: number,
		lastUsedMs: bigint,
	) => number;
	hot_search_query?: (
		handle: number,
		queryPtr: number,
		queryLen: number,
		limit: number,
		categoryMask: number,
		nowMs: bigint,
	) => number;
	hot_wmi_exec_query?: (nsPtr: number, nsLen: number, wqlPtr: number, wqlLen: number) => number;
	hot_wow64_redirect_fs_path?: (pathPtr: number, pathLen: number, disabled: number) => number;
	hot_wow64_redirect_reg_path?: (
		pathPtr: number,
		pathLen: number,
		isWow64: number,
		samDesired: number,
	) => number;
	hot_scm_plan_boot_waves?: () => number;
	hot_boot_pipeline_run?: (eraCode: number) => number;
	// vibe-win DWM exact, DWM API, and Explorer shell exports (shell_dwm)
	hot_dwm_blur_3pass_dirty?: (
		srcPtr: number,
		dstPtr: number,
		width: number,
		height: number,
		dirtyX: number,
		dirtyY: number,
		dirtyW: number,
		dirtyH: number,
		sigma: number,
	) => number;
	hot_dwm_render_frame?: (
		style: number,
		backdropPtr: number,
		outPtr: number,
		surfaceW: number,
		surfaceH: number,
		winX: number,
		winY: number,
		winW: number,
		winH: number,
		flags: number,
		btnStates: number,
		titleWidth: number,
		dirtyX: number,
		dirtyY: number,
		dirtyW: number,
		dirtyH: number,
		outMetricsPtr: number,
	) => number;
	hot_dwm_api_create?: (edition: number, width: number, height: number) => number;
	hot_dwm_api_destroy?: (handle: number) => void;
	hot_dwm_api_register_window?: (
		handle: number,
		hwnd: bigint,
		x: number,
		y: number,
		w: number,
		h: number,
		zOrder: number,
	) => number;
	hot_dwm_api_enable_composition?: (handle: number, action: number) => number;
	hot_dwm_is_composition_enabled?: (handle: number) => number;
	hot_dwm_extend_frame?: (
		handle: number,
		hwnd: bigint,
		left: number,
		right: number,
		top: number,
		bottom: number,
	) => number;
	hot_dwm_set_attr?: (
		handle: number,
		hwnd: bigint,
		attr: number,
		valKind: number,
		valU32: number,
	) => number;
	hot_dwm_get_attr?: (
		handle: number,
		hwnd: bigint,
		attr: number,
		outBuf: number,
	) => number;
	hot_dwm_def_window_proc?: (
		handle: number,
		hwnd: bigint,
		msg: number,
		wparam: number,
		lparam: number,
		outLresult: number,
	) => number;
	hot_explorer_create?: (edition: number, screenW: number, screenH: number, dpi: number) => number;
	hot_explorer_destroy?: (handle: number) => void;
	hot_explorer_shellhook?: (
		handle: number,
		event: number,
		hwnd: bigint,
		titlePtr: number,
		titleLen: number,
	) => number;
	hot_explorer_taskbar_hittest?: (
		handle: number,
		x: number,
		y: number,
		outBuf: number,
	) => number;
	hot_explorer_notify_icon?: (
		handle: number,
		message: number,
		ownerHwnd: bigint,
		uid: number,
		flags: number,
		callbackMsg: number,
		iconHandle: bigint,
		tipPtr: number,
		tipLen: number,
		infoTitlePtr: number,
		infoTitleLen: number,
		infoTextPtr: number,
		infoTextLen: number,
		outBuf: number,
	) => number;
	hot_explorer_appbar_msg?: (
		handle: number,
		message: number,
		hwnd: bigint,
		callbackMsg: number,
		edge: number,
		lparam: number,
		rectInOut: number,
		workAreaOut: number,
	) => number;
	hot_explorer_start_toggle?: (handle: number, outBuf: number) => number;
	// vibe-win UI/Shell hot engines (ui_shell_fast)
	hot_uxtheme_draw_bg?: (
		eraCode: number,
		classPtr: number,
		classLen: number,
		partId: number,
		stateId: number,
		outPtr: number,
		surfaceW: number,
		surfaceH: number,
		dstX: number,
		dstY: number,
		dstW: number,
		dstH: number,
		clipX: number,
		clipY: number,
		clipW: number,
		clipH: number,
	) => number;
	hot_gdi_bitblt?: (
		dstPtr: number,
		dstW: number,
		dstH: number,
		dstX: number,
		dstY: number,
		width: number,
		height: number,
		srcPtr: number,
		srcW: number,
		srcH: number,
		srcX: number,
		srcY: number,
		rop: number,
		patternRgba: number,
	) => number;
	hot_gdi32_alpha_blend?: (
		dstPtr: number,
		dstW: number,
		dstH: number,
		dstX: number,
		dstY: number,
		dstRectW: number,
		dstRectH: number,
		srcPtr: number,
		srcW: number,
		srcH: number,
		srcX: number,
		srcY: number,
		srcRectW: number,
		srcRectH: number,
		sourceConstantAlpha: number,
		useSrcAlpha: number,
	) => number;
	hot_gdi_gradient_fill?: (
		dstPtr: number,
		dstW: number,
		dstH: number,
		verticesPtr: number,
		vertexCount: number,
		meshPtr: number,
		meshCount: number,
		mode: number,
	) => number;
	hot_shell_str_cmp_logical?: (
		aPtr: number,
		aLen: number,
		bPtr: number,
		bLen: number,
	) => number;
	hot_shell_path_match_spec?: (
		filePtr: number,
		fileLen: number,
		specPtr: number,
		specLen: number,
	) => number;
	hot_shell_format_byte_size?: (bytes: bigint) => number;
	hot_user32_system_metrics_dpi?: (index: number, dpi: number) => number;
	hot_comctl_listview_hittest?: (
		view: number,
		clientW: number,
		clientH: number,
		itemCount: number,
		rowHeight: number,
		headerHeight: number,
		scrollX: number,
		scrollY: number,
		colWidthsPtr: number,
		colCount: number,
		ptX: number,
		ptY: number,
		outBuf: number,
	) => number;
}

let cachedExports: VibeHotExports | null = null;
let loadPromise: Promise<VibeHotExports | null> | null = null;
let disabled = false;

// Reusable scratch buffers in WASM linear memory so hot kernels do zero per-call allocs.
let gdiDstPtr = 0;
let gdiDstCap = 0;
let gdiSrcPtr = 0;
let gdiSrcCap = 0;
let auxU32Ptr = 0;
let auxU32Cap = 0;
let byteScratchPtr = 0;
let byteScratchCap = 0;
let f32OutPtr = 0;
let f32OutCap = 0;
let f32AuxPtr = 0;
let f32AuxCap = 0;

// Cached TypedArray views over ex.memory.buffer to avoid per-call view wrapper allocations.
let cachedMemBuf: ArrayBufferLike | null = null;
let cachedMemU8: Uint8Array | null = null;
let cachedMemU32: Uint32Array | null = null;
let cachedMemF32: Float32Array | null = null;

function refreshMemViews(buf: ArrayBufferLike): void {
	cachedMemBuf = buf;
	cachedMemU8 = new Uint8Array(buf);
	cachedMemU32 = new Uint32Array(buf);
	cachedMemF32 = new Float32Array(buf);
}

function getMemU8(ex: VibeHotExports): Uint8Array {
	const buf = ex.memory.buffer;
	if (buf !== cachedMemBuf || !cachedMemU8) refreshMemViews(buf);
	return cachedMemU8!;
}

function getMemU32(ex: VibeHotExports): Uint32Array {
	const buf = ex.memory.buffer;
	if (buf !== cachedMemBuf || !cachedMemU32) refreshMemViews(buf);
	return cachedMemU32!;
}

function getMemF32(ex: VibeHotExports): Float32Array {
	const buf = ex.memory.buffer;
	if (buf !== cachedMemBuf || !cachedMemF32) refreshMemViews(buf);
	return cachedMemF32!;
}

// Static lookup table for ROP3 dispatch: bit 0 = fast ROP, bit 1 = write-only (ignores dst).
const ROP3_FAST_BIT = 1;
const ROP3_WRITE_ONLY_BIT = 2;
const ROP3_FLAGS = new Uint8Array(256);
for (const rop of [0xcc, 0xee, 0x88, 0x66, 0x33, 0x44, 0x11, 0xbb, 0xc0, 0x5a, 0xf0, 0x55, 0x00, 0xff]) {
	ROP3_FLAGS[rop] |= ROP3_FAST_BIT;
}
for (const rop of [0x00, 0xff, 0xf0, 0xcc, 0x33, 0xc0]) {
	ROP3_FLAGS[rop] |= ROP3_WRITE_ONLY_BIT;
}

export const HOT_DIB_FLAG_TOP_DOWN = 1 << 0;
export const HOT_DIB_FLAG_BITFIELDS = 1 << 1;
export const HOT_DIB_FLAG_PRESERVE_ALPHA = 1 << 2;

export const HOT_RLE_FLAG_TOP_DOWN = 1 << 0;
export const HOT_RLE_FLAG_IS_RLE4 = 1 << 1;
export const HOT_RLE_FLAG_CLEAR_BG = 1 << 2;

export const HOT_ICON_FLAG_DI_MASK = 1 << 0;
export const HOT_ICON_FLAG_DI_IMAGE = 1 << 1;
export const HOT_ICON_FLAG_EXPLICIT_ALPHA = 1 << 2;
export const HOT_ICON_FLAG_HAS_MASK = 1 << 3;

export const HOT_MIP_FLAG_FORCE_OPAQUE = 1 << 0;
export const HOT_MIP_FLAG_BOX_FINAL = 1 << 1;

export const HOT_SB16_STATE_LEN = 8;
export const HOT_SB16_FLAG_16BIT = 1 << 0;
export const HOT_SB16_FLAG_STEREO = 1 << 1;
export const HOT_SB16_FLAG_SIGNED = 1 << 2;
export const HOT_SB16_FLAG_SPEAKER_ON = 1 << 3;
export const HOT_SB16_FLAG_HAS_SOURCE = 1 << 4;
export const HOT_OPL_CH_STRIDE = 32;

// Minimum pixel count before crossing the JS-to-WASM copy boundary.
const HOT_GDI_ALPHA_MIN_PIXELS = 256;
const HOT_GDI_ROP3_GENERAL_MIN_PIXELS = 64;
const HOT_GDI_ROP3_FAST_MIN_PIXELS = 1024;
const HOT_GDI_STRETCH_MIN_PIXELS = 512;
const HOT_GDI_TRANSPARENT_MIN_PIXELS = 512;

function ensureGdiScratch(ex: VibeHotExports, dstPixels: number, srcPixels: number): boolean {
	if (dstPixels > gdiDstCap) {
		const nextCap = Math.max(dstPixels, gdiDstCap === 0 ? 4096 : gdiDstCap * 2);
		if (gdiDstPtr !== 0) {
			ex.hot_free_u32(gdiDstPtr, gdiDstCap);
			gdiDstPtr = 0;
			gdiDstCap = 0;
		}
		const p = ex.hot_alloc_u32(nextCap) >>> 0;
		if (p === 0) return false;
		gdiDstPtr = p;
		gdiDstCap = nextCap;
	}
	if (srcPixels > gdiSrcCap) {
		const nextCap = Math.max(srcPixels, gdiSrcCap === 0 ? 4096 : gdiSrcCap * 2);
		if (gdiSrcPtr !== 0) {
			ex.hot_free_u32(gdiSrcPtr, gdiSrcCap);
			gdiSrcPtr = 0;
			gdiSrcCap = 0;
		}
		const p = ex.hot_alloc_u32(nextCap) >>> 0;
		if (p === 0) return false;
		gdiSrcPtr = p;
		gdiSrcCap = nextCap;
	}
	return true;
}

function packRectU32(
	src: Uint32Array,
	srcW: number,
	x0: number,
	y0: number,
	span: number,
	rows: number,
	out: Uint32Array,
	outBase = 0,
): void {
	if (span === srcW && x0 === 0) {
		const off = y0 * srcW;
		const len = span * rows;
		out.set(off === 0 && len === src.length ? src : src.subarray(off, off + len), outBase);
		return;
	}
	if (span <= 32) {
		for (let r = 0; r < rows; r++) {
			const sOff = (y0 + r) * srcW + x0;
			const dOff = outBase + r * span;
			for (let c = 0; c < span; c++) {
				out[dOff + c] = src[sOff + c];
			}
		}
		return;
	}
	for (let r = 0; r < rows; r++) {
		const sOff = (y0 + r) * srcW + x0;
		out.set(src.subarray(sOff, sOff + span), outBase + r * span);
	}
}

function unpackRectU32(
	buf: Uint32Array,
	bufBase: number,
	dst: Uint32Array,
	dstW: number,
	x0: number,
	y0: number,
	span: number,
	rows: number,
): void {
	if (span === dstW && x0 === 0) {
		dst.set(buf.subarray(bufBase, bufBase + span * rows), y0 * dstW);
		return;
	}
	if (span <= 32) {
		for (let r = 0; r < rows; r++) {
			const sOff = bufBase + r * span;
			const dOff = (y0 + r) * dstW + x0;
			for (let c = 0; c < span; c++) {
				dst[dOff + c] = buf[sOff + c];
			}
		}
		return;
	}
	for (let r = 0; r < rows; r++) {
		const sOff = bufBase + r * span;
		const dOff = (y0 + r) * dstW + x0;
		dst.set(buf.subarray(sOff, sOff + span), dOff);
	}
}

export function setVibeHotEnabled(enabled: boolean): void {
	disabled = !enabled;
}

export function isVibeHotReady(): boolean {
	return !disabled && cachedExports !== null;
}

export function getVibeHotExports(): VibeHotExports | null {
	return disabled ? null : cachedExports;
}

interface ResizableArrayBuffer extends ArrayBuffer {
	readonly maxByteLength: number;
	readonly resizable?: boolean;
	resize(newByteLength: number): void;
	transferToFixedLength?(newByteLength?: number): ArrayBuffer;
}

interface ResizableArrayBufferConstructor {
	new (byteLength: number, options?: { maxByteLength?: number }): ResizableArrayBuffer;
}

// Only use ResizableArrayBuffer when transferToFixedLength is also available: Blink's
// TextDecoder.decode() throws TypeError on resizable ArrayBuffers, so we convert the
// grown buffer back to a fixed-length ArrayBuffer in O(1) before returning it.
const SUPPORTS_RESIZABLE_ARRAY_BUFFER =
	typeof ArrayBuffer === 'function' &&
	typeof (ArrayBuffer.prototype as Partial<ResizableArrayBuffer>).resize === 'function' &&
	typeof (ArrayBuffer.prototype as Partial<ResizableArrayBuffer>).transferToFixedLength === 'function';

function resetScratchPointers(): void {
	gdiDstPtr = 0;
	gdiDstCap = 0;
	gdiSrcPtr = 0;
	gdiSrcCap = 0;
	auxU32Ptr = 0;
	auxU32Cap = 0;
	byteScratchPtr = 0;
	byteScratchCap = 0;
	f32OutPtr = 0;
	f32OutCap = 0;
	f32AuxPtr = 0;
	f32AuxCap = 0;
	cachedMemBuf = null;
	cachedMemU8 = null;
	cachedMemU32 = null;
	cachedMemF32 = null;
}

export async function initVibeHotFromBytes(bytes: Uint8Array | ArrayBuffer): Promise<VibeHotExports | null> {
	if (cachedExports) return cachedExports;
	try {
		const buf = bytes instanceof Uint8Array
			? bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
				? bytes.buffer
				: bytes.slice().buffer
			: bytes;
		const { instance } = await WebAssembly.instantiate(buf as ArrayBuffer, {});
		resetScratchPointers();
		cachedExports = instance.exports as unknown as VibeHotExports;
		return cachedExports;
	} catch {
		return null;
	}
}

export async function reloadVibeHot(url = `/vibedos-wasm/vibe-hot.wasm?t=${Date.now()}`): Promise<VibeHotExports | null> {
	if (disabled || typeof fetch !== 'function' || typeof WebAssembly === 'undefined') {
		return null;
	}
	try {
		const res = await fetch(url, { cache: 'no-store' });
		if (!res.ok) return null;
		const buf = await res.arrayBuffer();
		const { instance } = await WebAssembly.instantiate(buf, {});
		resetScratchPointers();
		cachedExports = instance.exports as unknown as VibeHotExports;
		loadPromise = Promise.resolve(cachedExports);
		return cachedExports;
	} catch {
		return null;
	}
}

getKernelHmr().registerWasmReloader('vibe-hot', async (event) => {
	const next = await reloadVibeHot(event.url);
	if (!next) throw new Error(`Failed to hot-reload vibe-hot.wasm from ${event.url}`);
});

const VIBE_HOT_CACHE_NAME = 'vibeos-vm-assets-v1';

function normalizeVibeHotUrl(url: string): string {
	const q = url.indexOf('?');
	if (q === -1) return url;
	const base = url.slice(0, q);
	const params = new URLSearchParams(url.slice(q + 1));
	params.delete('v');
	params.delete('h');
	const rest = params.toString();
	return rest ? `${base}?${rest}` : base;
}

function getSharedVibeHotBytePromises(): Map<string, Promise<ArrayBuffer | null>> {
	const g = globalThis as { __vibeHotBytePromises?: Map<string, Promise<ArrayBuffer | null>> };
	if (!g.__vibeHotBytePromises) {
		g.__vibeHotBytePromises = new Map();
	}
	return g.__vibeHotBytePromises;
}

async function fetchVibeHotBytesDedupe(url: string): Promise<ArrayBuffer | null> {
	const key = normalizeVibeHotUrl(url);
	const shared = getSharedVibeHotBytePromises();
	const inflight = shared.get(key);
	if (inflight) return inflight;

	const promise = (async (): Promise<ArrayBuffer | null> => {
		let cache: Cache | null = null;
		if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
			try {
				cache = await caches.open(VIBE_HOT_CACHE_NAME);
				const hit = await cache.match(key);
				if (hit && hit.ok) {
					return await hit.arrayBuffer();
				}
			} catch {
				cache = null;
			}
		}
		const res = await fetch(url);
		if (!res.ok) return null;
		const buf = await res.arrayBuffer();
		if (cache) {
			try {
				void cache
					.put(
						key,
						new Response(buf.slice(0), { headers: { 'content-type': 'application/wasm' } }),
					)
					.catch(() => {
						// Ignore Cache API quota or opaque-storage errors.
					});
			} catch {
				// Ignore Cache API errors.
			}
		}
		return buf;
	})();

	shared.set(key, promise);
	promise.then((buf) => {
		if (!buf && shared.get(key) === promise) shared.delete(key);
	}, () => {
		if (shared.get(key) === promise) shared.delete(key);
	});
	return promise;
}

export function ensureVibeHotLoaded(url = '/vibedos-wasm/vibe-hot.wasm'): Promise<VibeHotExports | null> {
	if (disabled) return Promise.resolve(null);
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;
	if (typeof fetch !== 'function' || typeof WebAssembly === 'undefined') {
		return Promise.resolve(null);
	}
	loadPromise = (async () => {
		try {
			const buf = await fetchVibeHotBytesDedupe(url);
			if (!buf) {
				loadPromise = null;
				return null;
			}
			return await initVibeHotFromBytes(buf);
		} catch {
			loadPromise = null;
			return null;
		}
	})();
	return loadPromise;
}

// Synchronous streaming Brotli decode via vibe-hot.wasm.
// Returns null if WASM is not loaded yet or if the stream is invalid (caller falls back to JS).
export function hotBrotliDecode(input: Uint8Array): Uint8Array | null {
	const ex = cachedExports;
	if (disabled || !ex) return null;
	const job = ex.hot_brotli_open(input.byteLength) >>> 0;
	if (job === 0) return null;
	try {
		const inPtr = ex.hot_brotli_in_ptr(job) >>> 0;
		getMemU8(ex).set(input, inPtr);

		// Fast path for streams that finish in a single pull (<= 8 MiB output):
		// avoids both intermediate chunk arrays and ResizableArrayBuffer reservation.
		const firstLen = ex.hot_brotli_pull(job) >>> 0;
		const firstStatus = ex.hot_brotli_status(job) | 0;
		if (firstStatus === 1) {
			const out = new Uint8Array(firstLen);
			if (firstLen > 0) {
				const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
				out.set(getMemU8(ex).subarray(outPtr, outPtr + firstLen));
			}
			return out;
		}
		if (firstStatus !== 0) return null;

		// Multi-chunk streaming path (> 8 MiB, e.g. 10-180 MiB .vds.br snapshots).
		// Grow a single ResizableArrayBuffer in place so each pull copies straight from
		// WASM linear memory into the final exact-sized buffer with zero merge copy
		// and half the peak memory of chunk-then-concat.
		if (SUPPORTS_RESIZABLE_ARRAY_BUFFER) {
			const ResizableCtor = ArrayBuffer as unknown as ResizableArrayBufferConstructor;
			let maxLen = Math.min(Math.max(input.byteLength * 16, firstLen * 4, 32 << 20), 1024 << 20);
			if (maxLen < firstLen) maxLen = firstLen;
			let ab = new ResizableCtor(firstLen, { maxByteLength: maxLen });
			let out = new Uint8Array(ab);
			let total = firstLen;
			if (firstLen > 0) {
				const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
				out.set(getMemU8(ex).subarray(outPtr, outPtr + firstLen), 0);
			}
			for (;;) {
				const n = ex.hot_brotli_pull(job) >>> 0;
				if (n > 0) {
					const nextTotal = total + n;
					if (nextTotal > ab.maxByteLength) {
						const nextMax = Math.max(nextTotal * 2, ab.maxByteLength * 2);
						const nextAb = new ResizableCtor(nextTotal, { maxByteLength: nextMax });
						const nextOut = new Uint8Array(nextAb);
						nextOut.set(out);
						ab = nextAb;
						out = nextOut;
					} else {
						ab.resize(nextTotal);
					}
					const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
					out.set(getMemU8(ex).subarray(outPtr, outPtr + n), total);
					total = nextTotal;
				}
				const status = ex.hot_brotli_status(job) | 0;
				if (status === 1) break;
				if (status !== 0) return null;
			}
			const fixed = ab.transferToFixedLength!(total);
			return new Uint8Array(fixed);
		}

		// Fallback for JS engines without ResizableArrayBuffer.
		const chunks: Uint8Array[] = [];
		let total = 0;
		if (firstLen > 0) {
			const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
			const copy = new Uint8Array(firstLen);
			copy.set(getMemU8(ex).subarray(outPtr, outPtr + firstLen));
			chunks.push(copy);
			total = firstLen;
		}
		for (;;) {
			const n = ex.hot_brotli_pull(job) >>> 0;
			if (n > 0) {
				const outPtr = ex.hot_brotli_out_ptr(job) >>> 0;
				const copy = new Uint8Array(n);
				copy.set(getMemU8(ex).subarray(outPtr, outPtr + n));
				chunks.push(copy);
				total += n;
			}
			const status = ex.hot_brotli_status(job) | 0;
			if (status === 1) break;
			if (status !== 0) return null;
		}
		if (chunks.length === 1) return chunks[0];
		const out = new Uint8Array(total);
		let off = 0;
		for (const c of chunks) {
			out.set(c, off);
			off += c.byteLength;
		}
		return out;
	} catch {
		return null;
	} finally {
		ex.hot_brotli_close(job);
	}
}

// Bulk GDI AlphaBlend via vibe-hot.wasm. Returns true if handled, false to fall back to TS.
export function hotGdiAlphaBlend(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	srcU32: Uint32Array,
	srcW: number,
	srcH: number,
	rowStart: number,
	colStart: number,
	dw: number,
	dh: number,
	sw: number,
	sh: number,
	srcX0: number,
	srcY0: number,
	sca: number,
	useSrcAlpha: boolean,
	preserveDstAlpha: boolean,
): boolean {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_gdi_alpha_blend) return false;
	const dstPixels = span * rows;
	if (dstPixels < HOT_GDI_ALPHA_MIN_PIXELS) return false;

	const rawMinCol = srcX0 + Math.floor((colStart * sw) / dw);
	const rawMaxCol = srcX0 + Math.floor(((colStart + span - 1) * sw) / dw);
	const rawMinRow = srcY0 + Math.floor((rowStart * sh) / dh);
	const rawMaxRow = srcY0 + Math.floor(((rowStart + rows - 1) * sh) / dh);
	const cMin = Math.max(0, rawMinCol);
	const cMax = Math.min(srcW - 1, rawMaxCol);
	const rMin = Math.max(0, rawMinRow);
	const rMax = Math.min(srcH - 1, rawMaxRow);
	if (cMin > cMax || rMin > rMax) return true;

	const cropW = cMax - cMin + 1;
	const cropH = rMax - rMin + 1;
	const srcPixels = cropW * cropH;
	if (!ensureGdiScratch(ex, dstPixels, srcPixels)) return false;

	const memU32 = getMemU32(ex);
	const dstBase = gdiDstPtr >>> 2;
	packRectU32(dstU32, dstW, dstX, dstY, span, rows, memU32, dstBase);
	packRectU32(srcU32, srcW, cMin, rMin, cropW, cropH, memU32, gdiSrcPtr >>> 2);

	const flags = (useSrcAlpha ? 1 : 0) | (preserveDstAlpha ? 2 : 0);
	ex.hot_gdi_alpha_blend(
		gdiDstPtr,
		span,
		rows,
		gdiSrcPtr,
		cropW,
		cropH,
		rowStart,
		colStart,
		dw,
		dh,
		sw,
		sh,
		srcX0 - cMin,
		srcY0 - rMin,
		sca & 0xff,
		flags,
	);
	unpackRectU32(getMemU32(ex), dstBase, dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

// Bulk 1:1 GDI BitBlt / PatBlt for all 256 Win32 ternary ROP3 codes with a solid brush.
// Returns true if handled, false to fall back to TS.
export function hotGdiRop3Blt(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	srcU32: Uint32Array | null,
	srcW: number,
	srcX: number,
	srcY: number,
	ropIdx: number,
	solidPatRgb: number,
	preserveSrcAlpha: boolean,
): boolean {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_gdi_rop3_blt) return false;
	const count = span * rows;
	const r = ropIdx & 0xff;
	const ropMeta = ROP3_FLAGS[r];
	if (count < ((ropMeta & ROP3_FAST_BIT) !== 0 ? HOT_GDI_ROP3_FAST_MIN_PIXELS : HOT_GDI_ROP3_GENERAL_MIN_PIXELS)) {
		return false;
	}

	const hasSrc = srcU32 !== null;
	if (!ensureGdiScratch(ex, count, hasSrc ? count : 0)) return false;

	const memU32 = getMemU32(ex);
	const dstBase = gdiDstPtr >>> 2;
	// Write-only ROPs do not depend on destination pixels, so skip copying dst into WASM.
	if ((ropMeta & ROP3_WRITE_ONLY_BIT) === 0) {
		packRectU32(dstU32, dstW, dstX, dstY, span, rows, memU32, dstBase);
	}
	if (hasSrc) {
		packRectU32(srcU32, srcW, srcX, srcY, span, rows, memU32, gdiSrcPtr >>> 2);
	}
	const flags = (preserveSrcAlpha ? 1 : 0) | (hasSrc ? 2 : 0);
	ex.hot_gdi_rop3_blt(gdiDstPtr, hasSrc ? gdiSrcPtr : 0, count, r, solidPatRgb & 0x00ff_ffff, flags);
	unpackRectU32(getMemU32(ex), dstBase, dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

// Bulk GDI StretchBlt (SRCCOPY and all 256 solid-pattern ROP3 codes, with flip X/Y).
// Returns true if handled, false to fall back to TS.
export function hotGdiStretchBlt(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	srcU32: Uint32Array | null,
	srcW: number,
	srcH: number,
	rowStart: number,
	colStart: number,
	absDw: number,
	absDh: number,
	absSw: number,
	absSh: number,
	srcX0: number,
	srcY0: number,
	flipX: boolean,
	flipY: boolean,
	ropIdx: number,
	solidPatRgb: number,
	preserveDstAlpha: boolean,
): boolean {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_gdi_stretch_blt) return false;
	const dstPixels = span * rows;
	const r = ropIdx & 0xff;
	if (dstPixels < (r === 0xcc ? HOT_GDI_STRETCH_MIN_PIXELS : HOT_GDI_ROP3_GENERAL_MIN_PIXELS)) {
		return false;
	}

	let cropW = 0;
	let cropH = 0;
	let cMin = 0;
	let rMin = 0;
	let hasSrcCrop = false;
	if (srcU32 !== null && srcW > 0 && srcH > 0) {
		const mc0 = Math.floor((colStart * absSw) / absDw);
		const mc1 = Math.floor(((colStart + span - 1) * absSw) / absDw);
		const scA = srcX0 + (flipX ? absSw - 1 - mc0 : mc0);
		const scB = srcX0 + (flipX ? absSw - 1 - mc1 : mc1);
		const mr0 = Math.floor((rowStart * absSh) / absDh);
		const mr1 = Math.floor(((rowStart + rows - 1) * absSh) / absDh);
		const srA = srcY0 + (flipY ? absSh - 1 - mr0 : mr0);
		const srB = srcY0 + (flipY ? absSh - 1 - mr1 : mr1);
		cMin = Math.max(0, Math.min(scA, scB));
		const cMax = Math.min(srcW - 1, Math.max(scA, scB));
		rMin = Math.max(0, Math.min(srA, srB));
		const rMax = Math.min(srcH - 1, Math.max(srA, srB));
		if (cMin <= cMax && rMin <= rMax) {
			cropW = cMax - cMin + 1;
			cropH = rMax - rMin + 1;
			hasSrcCrop = true;
		}
	}

	const srcPixels = hasSrcCrop ? cropW * cropH : 0;
	if (!ensureGdiScratch(ex, dstPixels, srcPixels)) return false;

	const memU32 = getMemU32(ex);
	const dstBase = gdiDstPtr >>> 2;
	if (r !== 0xcc) {
		packRectU32(dstU32, dstW, dstX, dstY, span, rows, memU32, dstBase);
	}
	if (hasSrcCrop && srcU32 !== null) {
		packRectU32(srcU32, srcW, cMin, rMin, cropW, cropH, memU32, gdiSrcPtr >>> 2);
	}

	const flags =
		(flipX ? 1 : 0) |
		(flipY ? 2 : 0) |
		(preserveDstAlpha ? 4 : 0) |
		(hasSrcCrop ? 8 : 0);
	ex.hot_gdi_stretch_blt(
		gdiDstPtr,
		span,
		rows,
		hasSrcCrop ? gdiSrcPtr : 0,
		cropW,
		cropH,
		rowStart,
		colStart,
		absDw,
		absDh,
		absSw,
		absSh,
		srcX0 - cMin,
		srcY0 - rMin,
		r,
		solidPatRgb & 0x00ff_ffff,
		flags,
	);
	unpackRectU32(getMemU32(ex), dstBase, dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

// Bulk GDI TransparentBlt via vibe-hot.wasm. Returns true if handled, false to fall back to TS.
export function hotGdiTransparentBlt(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	srcU32: Uint32Array,
	srcW: number,
	srcH: number,
	rowStart: number,
	colStart: number,
	dw: number,
	dh: number,
	sw: number,
	sh: number,
	srcX0: number,
	srcY0: number,
	keyRgb24: number,
): boolean {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_gdi_transparent_blt) return false;
	const dstPixels = span * rows;
	if (dstPixels < HOT_GDI_TRANSPARENT_MIN_PIXELS) return false;

	const rawMinCol = srcX0 + Math.floor((colStart * sw) / dw);
	const rawMaxCol = srcX0 + Math.floor(((colStart + span - 1) * sw) / dw);
	const rawMinRow = srcY0 + Math.floor((rowStart * sh) / dh);
	const rawMaxRow = srcY0 + Math.floor(((rowStart + rows - 1) * sh) / dh);
	const cMin = Math.max(0, rawMinCol);
	const cMax = Math.min(srcW - 1, rawMaxCol);
	const rMin = Math.max(0, rawMinRow);
	const rMax = Math.min(srcH - 1, rawMaxRow);
	if (cMin > cMax || rMin > rMax) return true;

	const cropW = cMax - cMin + 1;
	const cropH = rMax - rMin + 1;
	const srcPixels = cropW * cropH;
	if (!ensureGdiScratch(ex, dstPixels, srcPixels)) return false;

	const memU32 = getMemU32(ex);
	const dstBase = gdiDstPtr >>> 2;
	packRectU32(dstU32, dstW, dstX, dstY, span, rows, memU32, dstBase);
	packRectU32(srcU32, srcW, cMin, rMin, cropW, cropH, memU32, gdiSrcPtr >>> 2);

	ex.hot_gdi_transparent_blt(
		gdiDstPtr,
		span,
		rows,
		gdiSrcPtr,
		cropW,
		cropH,
		rowStart,
		colStart,
		dw,
		dh,
		sw,
		sh,
		srcX0 - cMin,
		srcY0 - rMin,
		keyRgb24 & 0x00ff_ffff,
	);
	unpackRectU32(getMemU32(ex), dstBase, dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

function ensureAuxU32(ex: VibeHotExports, len: number): boolean {
	if (len <= auxU32Cap) return true;
	const nextCap = Math.max(len, auxU32Cap === 0 ? 1024 : auxU32Cap * 2);
	if (auxU32Ptr !== 0) {
		ex.hot_free_u32(auxU32Ptr, auxU32Cap);
		auxU32Ptr = 0;
		auxU32Cap = 0;
	}
	const p = ex.hot_alloc_u32(nextCap) >>> 0;
	if (p === 0) return false;
	auxU32Ptr = p;
	auxU32Cap = nextCap;
	return true;
}

function ensureByteScratch(ex: VibeHotExports, len: number): boolean {
	if (len <= byteScratchCap) return true;
	const nextCap = Math.max(len, byteScratchCap === 0 ? 4096 : byteScratchCap * 2);
	if (byteScratchPtr !== 0) {
		ex.hot_free(byteScratchPtr, byteScratchCap);
		byteScratchPtr = 0;
		byteScratchCap = 0;
	}
	const p = ex.hot_alloc(nextCap) >>> 0;
	if (p === 0) return false;
	byteScratchPtr = p;
	byteScratchCap = nextCap;
	return true;
}

function ensureF32Scratch(ex: VibeHotExports, outLen: number, auxLen: number): boolean {
	if (!ex.hot_alloc_f32 || !ex.hot_free_f32) return false;
	if (outLen > f32OutCap) {
		const nextCap = Math.max(outLen, f32OutCap === 0 ? 4096 : f32OutCap * 2);
		if (f32OutPtr !== 0) {
			ex.hot_free_f32(f32OutPtr, f32OutCap);
			f32OutPtr = 0;
			f32OutCap = 0;
		}
		const p = ex.hot_alloc_f32(nextCap) >>> 0;
		if (p === 0) return false;
		f32OutPtr = p;
		f32OutCap = nextCap;
	}
	if (auxLen > f32AuxCap) {
		const nextCap = Math.max(auxLen, f32AuxCap === 0 ? 1024 : f32AuxCap * 2);
		if (f32AuxPtr !== 0) {
			ex.hot_free_f32(f32AuxPtr, f32AuxCap);
			f32AuxPtr = 0;
			f32AuxCap = 0;
		}
		const p = ex.hot_alloc_f32(nextCap) >>> 0;
		if (p === 0) return false;
		f32AuxPtr = p;
		f32AuxCap = nextCap;
	}
	return true;
}

// Fast 1/4/8/15/16/24/32bpp DIB -> RGBA u32 decoder via vibe-hot.wasm.
// Returns decoded pixel count (width * height), or 0 if WASM is unavailable or args invalid.
export function hotDibDecodeRgba(
	dstU32: Uint32Array,
	srcBytes: Uint8Array,
	width: number,
	height: number,
	bpp: number,
	stride = 0,
	paletteU32: Uint32Array | null = null,
	rMask = 0,
	gMask = 0,
	bMask = 0,
	aMask = 0,
	flags = 0,
): number {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_dib_decode_rgba) return 0;
	const total = width * height;
	if (total <= 0 || dstU32.length < total) return 0;

	const palLen = paletteU32 ? paletteU32.length : 0;
	if (!ensureGdiScratch(ex, total, 0)) return 0;
	if (srcBytes.byteLength > 0 && !ensureByteScratch(ex, srcBytes.byteLength)) return 0;
	if (palLen > 0 && !ensureAuxU32(ex, palLen)) return 0;

	if (srcBytes.byteLength > 0) {
		getMemU8(ex).set(srcBytes, byteScratchPtr);
	}
	if (paletteU32 && palLen > 0) {
		getMemU32(ex).set(paletteU32, auxU32Ptr >>> 2);
	}

	const written = ex.hot_dib_decode_rgba(
		gdiDstPtr,
		srcBytes.byteLength > 0 ? byteScratchPtr : 0,
		srcBytes.byteLength,
		palLen > 0 ? auxU32Ptr : 0,
		palLen,
		width,
		height,
		stride,
		bpp,
		rMask >>> 0,
		gMask >>> 0,
		bMask >>> 0,
		aMask >>> 0,
		flags >>> 0,
	) >>> 0;
	if (written === 0) return 0;
	const dstBase = gdiDstPtr >>> 2;
	dstU32.set(getMemU32(ex).subarray(dstBase, dstBase + total), 0);
	return written;
}

// Fast BI_RLE8 / BI_RLE4 decompressor directly to RGBA u32 via vibe-hot.wasm.
// Returns source bytes consumed, or -1 if WASM is unavailable.
export function hotDibDecodeRle(
	dstU32: Uint32Array,
	srcBytes: Uint8Array,
	paletteU32: Uint32Array,
	width: number,
	height: number,
	flags: number,
): number {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_dib_decode_rle) return -1;
	const total = width * height;
	if (total <= 0 || dstU32.length < total) return -1;

	if (!ensureGdiScratch(ex, total, 0)) return -1;
	if (srcBytes.byteLength > 0 && !ensureByteScratch(ex, srcBytes.byteLength)) return -1;
	if (paletteU32.length > 0 && !ensureAuxU32(ex, paletteU32.length)) return -1;

	const memU32 = getMemU32(ex);
	const dstBase = gdiDstPtr >>> 2;
	if ((flags & HOT_RLE_FLAG_CLEAR_BG) === 0) {
		memU32.set(dstU32.length === total ? dstU32 : dstU32.subarray(0, total), dstBase);
	}
	if (srcBytes.byteLength > 0) {
		getMemU8(ex).set(srcBytes, byteScratchPtr);
	}
	if (paletteU32.length > 0) {
		memU32.set(paletteU32, auxU32Ptr >>> 2);
	}

	const consumed = ex.hot_dib_decode_rle(
		gdiDstPtr,
		srcBytes.byteLength > 0 ? byteScratchPtr : 0,
		srcBytes.byteLength,
		paletteU32.length > 0 ? auxU32Ptr : 0,
		paletteU32.length,
		width,
		height,
		flags >>> 0,
	) >>> 0;
	dstU32.set(getMemU32(ex).subarray(dstBase, dstBase + total), 0);
	return consumed;
}

// Fast Win32 DrawIcon / DrawIconEx AND+XOR and 32bpp ARGB compositor via vibe-hot.wasm.
// Returns true if handled, false to fall back to TS.
export function hotDibDrawIcon(
	dstU32: Uint32Array,
	dstW: number,
	dstX: number,
	dstY: number,
	span: number,
	rows: number,
	colorU32: Uint32Array,
	colorW: number,
	colorH: number,
	maskU32: Uint32Array | null,
	maskW: number,
	maskH: number,
	rowStart: number,
	colStart: number,
	outW: number,
	outH: number,
	flags: number,
): boolean {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_dib_draw_icon) return false;
	const dstPixels = span * rows;
	const colorPixels = colorW * colorH;
	if (dstPixels <= 0 || colorPixels <= 0) return false;

	const hasMask = maskU32 !== null && maskW > 0 && maskH > 0;
	const maskPixels = hasMask ? maskW * maskH : 0;
	if (!ensureGdiScratch(ex, dstPixels, colorPixels)) return false;
	if (hasMask && !ensureAuxU32(ex, maskPixels)) return false;

	const memU32 = getMemU32(ex);
	const dstBase = gdiDstPtr >>> 2;
	packRectU32(dstU32, dstW, dstX, dstY, span, rows, memU32, dstBase);
	memU32.set(colorU32.length === colorPixels ? colorU32 : colorU32.subarray(0, colorPixels), gdiSrcPtr >>> 2);
	if (hasMask && maskU32) {
		memU32.set(maskU32.length === maskPixels ? maskU32 : maskU32.subarray(0, maskPixels), auxU32Ptr >>> 2);
	}

	const effFlags = hasMask ? (flags | HOT_ICON_FLAG_HAS_MASK) : (flags & ~HOT_ICON_FLAG_HAS_MASK);
	ex.hot_dib_draw_icon(
		gdiDstPtr,
		span,
		rows,
		gdiSrcPtr,
		colorW,
		colorH,
		hasMask ? auxU32Ptr : 0,
		maskW,
		maskH,
		rowStart,
		colStart,
		outW,
		outH,
		effFlags >>> 0,
	);
	unpackRectU32(getMemU32(ex), dstBase, dstU32, dstW, dstX, dstY, span, rows);
	return true;
}

// Fast iterative 2x box-filter mip downscaler + bilinear/box final resample via vibe-hot.wasm.
// Returns true if handled, false to fall back to TS.
export function hotMipDownscaleRgba(
	dstU32: Uint32Array,
	dstW: number,
	dstH: number,
	srcU32: Uint32Array,
	srcW: number,
	srcH: number,
	flags = 0,
): boolean {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_mip_downscale_rgba) return false;
	const dstPixels = dstW * dstH;
	const srcPixels = srcW * srcH;
	if (dstPixels <= 0 || srcPixels <= 0 || dstU32.length < dstPixels || srcU32.length < srcPixels) return false;

	if (!ensureGdiScratch(ex, dstPixels, srcPixels)) return false;

	getMemU32(ex).set(srcU32.length === srcPixels ? srcU32 : srcU32.subarray(0, srcPixels), gdiSrcPtr >>> 2);
	const written = ex.hot_mip_downscale_rgba(gdiDstPtr, dstW, dstH, gdiSrcPtr, srcW, srcH, flags >>> 0) >>> 0;
	if (written === 0) return false;
	const dstBase = gdiDstPtr >>> 2;
	dstU32.set(getMemU32(ex).subarray(dstBase, dstBase + dstPixels), 0);
	return true;
}

// Single 2x2 box-filter mip halving step via vibe-hot.wasm.
// Returns true if handled, false to fall back to TS.
export function hotMipHalveRgba(
	dstU32: Uint32Array,
	srcU32: Uint32Array,
	srcW: number,
	srcH: number,
	flags = 0,
): boolean {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_mip_halve_rgba) return false;
	const dstW = Math.max(1, srcW >>> 1);
	const dstH = Math.max(1, srcH >>> 1);
	const dstPixels = dstW * dstH;
	const srcPixels = srcW * srcH;
	if (srcPixels <= 0 || dstU32.length < dstPixels || srcU32.length < srcPixels) return false;

	if (!ensureGdiScratch(ex, dstPixels, srcPixels)) return false;

	getMemU32(ex).set(srcU32.length === srcPixels ? srcU32 : srcU32.subarray(0, srcPixels), gdiSrcPtr >>> 2);
	const written = ex.hot_mip_halve_rgba(gdiDstPtr, gdiSrcPtr, srcW, srcH, flags >>> 0) >>> 0;
	if (written === 0) return false;
	const dstBase = gdiDstPtr >>> 2;
	dstU32.set(getMemU32(ex).subarray(dstBase, dstBase + dstPixels), 0);
	return true;
}

// Fast SB16 8/16-bit PCM resampler + soft-gate ramp stereo mixer via vibe-hot.wasm.
// Mixes additively into interleaved stereo `out` and updates `state` (8 floats) in place.
// Returns source bytes consumed, or -1 if WASM is unavailable.
export function hotAudioSb16ResampleMix(
	out: Float32Array,
	numFrames: number,
	srcBytes: Uint8Array,
	state: Float32Array,
	srcRate: number,
	dstRate: number,
	gainL: number,
	gainR: number,
	flags: number,
): number {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_audio_sb16_resample_mix) return -1;
	const outSamples = numFrames * 2;
	if (numFrames <= 0 || out.length < outSamples || state.length < HOT_SB16_STATE_LEN) return -1;

	if (!ensureF32Scratch(ex, outSamples, HOT_SB16_STATE_LEN)) return -1;
	if (srcBytes.byteLength > 0 && !ensureByteScratch(ex, srcBytes.byteLength)) return -1;

	const memF32 = getMemF32(ex);
	const outBase = f32OutPtr >>> 2;
	const auxBase = f32AuxPtr >>> 2;
	memF32.set(out.length === outSamples ? out : out.subarray(0, outSamples), outBase);
	memF32.set(state.length === HOT_SB16_STATE_LEN ? state : state.subarray(0, HOT_SB16_STATE_LEN), auxBase);
	if (srcBytes.byteLength > 0) {
		getMemU8(ex).set(srcBytes, byteScratchPtr);
	}

	const consumed = ex.hot_audio_sb16_resample_mix(
		f32OutPtr,
		numFrames,
		srcBytes.byteLength > 0 ? byteScratchPtr : 0,
		srcBytes.byteLength,
		f32AuxPtr,
		srcRate,
		dstRate,
		gainL,
		gainR,
		flags >>> 0,
	) >>> 0;

	const postF32 = getMemF32(ex);
	out.set(postF32.subarray(outBase, outBase + outSamples), 0);
	state.set(postF32.subarray(auxBase, auxBase + HOT_SB16_STATE_LEN), 0);
	return consumed;
}

// Fast OPL2/OPL3 2-operator FM synth & stereo mixer via vibe-hot.wasm.
// Mixes additively into `out` and updates packed `channels` (numChannels * 32 floats) in place.
// Returns true if handled, false to fall back to TS.
export function hotAudioOpl3RenderStereo(
	out: Float32Array,
	numFrames: number,
	channels: Float32Array,
	numChannels: number,
	sampleRate: number,
	gainL: number,
	gainR: number,
	opl3Mode: boolean,
): boolean {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_audio_opl3_render_stereo) return false;
	const outSamples = numFrames * 2;
	const chFloats = numChannels * HOT_OPL_CH_STRIDE;
	if (numFrames <= 0 || numChannels <= 0 || out.length < outSamples || channels.length < chFloats) return false;

	if (!ensureF32Scratch(ex, outSamples, chFloats)) return false;

	const memF32 = getMemF32(ex);
	const outBase = f32OutPtr >>> 2;
	const auxBase = f32AuxPtr >>> 2;
	memF32.set(out.length === outSamples ? out : out.subarray(0, outSamples), outBase);
	memF32.set(channels.length === chFloats ? channels : channels.subarray(0, chFloats), auxBase);

	ex.hot_audio_opl3_render_stereo(
		f32OutPtr,
		numFrames,
		f32AuxPtr,
		numChannels,
		sampleRate,
		gainL,
		gainR,
		opl3Mode ? 1 : 0,
	);

	const postF32 = getMemF32(ex);
	out.set(postF32.subarray(outBase, outBase + outSamples), 0);
	channels.set(postF32.subarray(auxBase, auxBase + chFloats), 0);
	return true;
}

// Stereo f32 soft-gate ramp + additive bus mixer via vibe-hot.wasm.
// Returns the final gate value, or null if WASM is unavailable.
export function hotAudioSoftGateMix(
	dst: Float32Array,
	src: Float32Array,
	numFrames: number,
	gainL: number,
	gainR: number,
	gateStart: number,
	gateTarget: number,
	gateStep: number,
	clampOutput = false,
): number | null {
	const ex = cachedExports;
	if (disabled || !ex || !ex.hot_audio_soft_gate_mix) return null;
	const samples = numFrames * 2;
	if (numFrames <= 0 || dst.length < samples || src.length < samples) return null;

	if (!ensureF32Scratch(ex, samples, samples)) return null;

	const memF32 = getMemF32(ex);
	const outBase = f32OutPtr >>> 2;
	const auxBase = f32AuxPtr >>> 2;
	memF32.set(dst.length === samples ? dst : dst.subarray(0, samples), outBase);
	memF32.set(src.length === samples ? src : src.subarray(0, samples), auxBase);

	const endGate = ex.hot_audio_soft_gate_mix(
		f32OutPtr,
		f32AuxPtr,
		numFrames,
		gainL,
		gainR,
		gateStart,
		gateTarget,
		gateStep,
		clampOutput ? 1 : 0,
	);
	dst.set(getMemF32(ex).subarray(outBase, outBase + samples), 0);
	return endGate;
}

// Load vibe-hot.wasm on demand via ensureVibeHotLoaded() rather than eagerly at
// module import time so unrelated main-thread/worker imports do not issue duplicate fetches.
