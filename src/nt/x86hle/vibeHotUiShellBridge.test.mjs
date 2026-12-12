import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const wasmPath = fileURLToPath(new URL('../../../public/vibedos-wasm/vibe-hot.wasm', import.meta.url));
const wasmBytes = readFileSync(wasmPath);

const { initVibeHotFromBytes, isVibeHotReady, setVibeHotEnabled } = await import('../../dos/vibeHot.ts');
const bridge = await import('./vibeHotUiShellBridge.ts');

test('vibe-hot.wasm has zero imports and exports all ui_shell_fast symbols', async () => {
	const mod = await WebAssembly.compile(wasmBytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, 'vibe-hot.wasm must have zero WASM imports');

	const exportNames = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
	const required = [
		'hot_uxtheme_draw_bg',
		'hot_gdi_bitblt',
		'hot_gdi32_alpha_blend',
		'hot_gdi_gradient_fill',
		'hot_shell_str_cmp_logical',
		'hot_shell_path_match_spec',
		'hot_shell_format_byte_size',
		'hot_user32_system_metrics_dpi',
		'hot_comctl_listview_hittest',
	];
	for (const name of required) {
		assert.ok(exportNames.has(name), `missing WASM export: ${name}`);
	}

	const exportsObj = await initVibeHotFromBytes(wasmBytes);
	assert.ok(exportsObj, 'vibe-hot.wasm should instantiate');
	assert.equal(isVibeHotReady(), true);
});

test('uxtheme_exact: hot_uxtheme_draw_bg renders distinct era .msstyles buttons and enforces clip', () => {
	const w = 80;
	const h = 28;
	const BP_PUSHBUTTON = 1;
	const PBS_NORMAL = 1;
	const PBS_HOT = 2;

	const luna = new Uint8Array(w * h * 4).fill(0x40);
	const aero = new Uint8Array(w * h * 4).fill(0x40);
	const micaDark = new Uint8Array(w * h * 4).fill(0x40);

	assert.equal(
		bridge.hotUxthemeDrawBg(luna, {
			era: bridge.HOT_THEME_ERA.XpLunaBlue,
			classList: 'BUTTON',
			partId: BP_PUSHBUTTON,
			stateId: PBS_NORMAL,
			surfaceWidth: w,
			surfaceHeight: h,
			dest: { x: 2, y: 2, w: 76, h: 24 },
		}),
		true,
	);

	assert.equal(
		bridge.hotUxthemeDrawBg(aero, {
			era: bridge.HOT_THEME_ERA.Win7Aero,
			classList: 'BUTTON',
			partId: BP_PUSHBUTTON,
			stateId: PBS_HOT,
			surfaceWidth: w,
			surfaceHeight: h,
			dest: { x: 2, y: 2, w: 76, h: 24 },
		}),
		true,
	);

	assert.equal(
		bridge.hotUxthemeDrawBg(micaDark, {
			era: bridge.HOT_THEME_ERA.Win11MicaLight,
			classList: 'DarkMode_Explorer::BUTTON;BUTTON',
			partId: BP_PUSHBUTTON,
			stateId: PBS_NORMAL,
			surfaceWidth: w,
			surfaceHeight: h,
			dest: { x: 2, y: 2, w: 76, h: 24 },
			clip: { x: 2, y: 2, w: 40, h: 24 },
		}),
		true,
	);

	assert.notDeepEqual(luna, aero);
	assert.notDeepEqual(luna, micaDark);
	// Pixel outside dest rect at (0, 0) remains untouched 0x40.
	assert.deepEqual(Array.from(luna.subarray(0, 4)), [0x40, 0x40, 0x40, 0x40]);
	// Pixel clipped out on the right side of micaDark at (60, 10) remains untouched 0x40.
	const clippedOff = (10 * w + 60) * 4;
	assert.deepEqual(Array.from(micaDark.subarray(clippedOff, clippedOff + 4)), [0x40, 0x40, 0x40, 0x40]);
});

test('gdi32_hot::blitter: hot_gdi_bitblt, hot_gdi32_alpha_blend, and hot_gdi_gradient_fill', () => {
	// 1. PATCOPY + SRCCOPY + overlap-safe self BitBlt
	const dst = new Uint8Array(8 * 8 * 4);
	const patRgba = 0xff_11_22_33; // R=0x33, G=0x22, B=0x11, A=0xFF
	assert.equal(
		bridge.hotGdiBitBlt(dst, {
			dstWidth: 8,
			dstHeight: 8,
			dstX: 1,
			dstY: 1,
			width: 4,
			height: 4,
			rop: bridge.HOT_GDI_ROP.PATCOPY,
			patternRgba: patRgba,
		}),
		true,
	);
	const patOff = (2 * 8 + 2) * 4;
	assert.deepEqual(Array.from(dst.subarray(patOff, patOff + 4)), [0x33, 0x22, 0x11, 0xff]);

	const src = new Uint8Array(4 * 4 * 4).fill(0xcc);
	assert.equal(
		bridge.hotGdiBitBlt(dst, {
			dstWidth: 8,
			dstHeight: 8,
			dstX: 0,
			dstY: 0,
			width: 2,
			height: 2,
			src,
			srcWidth: 4,
			srcHeight: 4,
			srcX: 0,
			srcY: 0,
			rop: bridge.HOT_GDI_ROP.SRCCOPY,
		}),
		true,
	);
	assert.deepEqual(Array.from(dst.subarray(0, 4)), [0xcc, 0xcc, 0xcc, 0xcc]);

	// Overlap-safe self-blit (shift (0,0)-(2,2) right by 1px to (1,0))
	assert.equal(
		bridge.hotGdiBitBlt(dst, {
			dstWidth: 8,
			dstHeight: 8,
			dstX: 1,
			dstY: 0,
			width: 2,
			height: 2,
			src: dst,
			srcX: 0,
			srcY: 0,
			rop: bridge.HOT_GDI_ROP.SRCCOPY,
		}),
		true,
	);
	assert.deepEqual(Array.from(dst.subarray(2 * 4, 3 * 4)), [0xcc, 0xcc, 0xcc, 0xcc]);

	// 2. AlphaBlend (50% constant alpha white over black)
	const abDst = new Uint8Array(4 * 4 * 4);
	const abSrc = new Uint8Array(4 * 4 * 4).fill(255);
	assert.equal(
		bridge.hotGdi32AlphaBlend(abDst, abSrc, {
			dstWidth: 4,
			dstHeight: 4,
			dstX: 0,
			dstY: 0,
			dstRectW: 4,
			dstRectH: 4,
			srcWidth: 4,
			srcHeight: 4,
			srcX: 0,
			srcY: 0,
			srcRectW: 4,
			srcRectH: 4,
			sourceConstantAlpha: 128,
			useSrcAlpha: false,
		}),
		true,
	);
	assert.deepEqual(Array.from(abDst.subarray(0, 4)), [128, 128, 128, 128]);

	// 3. GradientFill (horizontal rect black -> white)
	const grad = new Uint8Array(4 * 4 * 4);
	assert.equal(
		bridge.hotGdiGradientFill(
			grad,
			4,
			4,
			[
				{ x: 0, y: 0, red: 0x0000, green: 0x0000, blue: 0x0000, alpha: 0xff00 },
				{ x: 4, y: 4, red: 0xff00, green: 0xff00, blue: 0xff00, alpha: 0xff00 },
			],
			[{ upperLeft: 0, lowerRight: 1 }],
			bridge.HOT_GRADIENT_FILL.RectH,
		),
		true,
	);
	assert.equal(grad[0], 0);
	assert.equal(grad[3 * 4], 255);
	assert.ok(grad[1 * 4] > 0 && grad[1 * 4] < grad[2 * 4] && grad[2 * 4] < 255);
});

test('shell32_hot::pidl_paths: logical compare, glob match, and byte-size formatting', () => {
	assert.equal(bridge.hotShellStrCmpLogical('file2.txt', 'file10.txt'), -1);
	assert.equal(bridge.hotShellStrCmpLogical('file10.txt', 'file2.txt'), 1);
	assert.equal(bridge.hotShellStrCmpLogical('README.TXT', 'readme.txt'), 0);
	assert.equal(bridge.hotShellStrCmpLogical('01', '1'), -1);

	assert.equal(bridge.hotShellPathMatchSpec('report.DOCX', '*.txt;*.docx'), true);
	assert.equal(bridge.hotShellPathMatchSpec('notes.md', '*.txt;*.docx'), false);
	assert.equal(bridge.hotShellPathMatchSpec('anything', '*.*'), true);

	assert.equal(bridge.hotShellFormatByteSize(512), '512 bytes');
	assert.equal(bridge.hotShellFormatByteSize(1_572_864), '1.50 MB');
	assert.equal(bridge.hotShellFormatByteSize(43_008), '42.0 KB');
});

test('user32_hot: hot_user32_system_metrics_dpi scales metrics cleanly', () => {
	const SM_CXSCREEN = 0;
	const SM_CXVSCROLL = 2;
	const SM_CYCAPTION = 4;

	assert.equal(bridge.hotUser32SystemMetricsDpi(SM_CXSCREEN, 96), 1920);
	assert.equal(bridge.hotUser32SystemMetricsDpi(SM_CYCAPTION, 96), 23);
	assert.equal(bridge.hotUser32SystemMetricsDpi(SM_CYCAPTION, 192), 46);
	assert.equal(bridge.hotUser32SystemMetricsDpi(SM_CXVSCROLL, 144), 26);
});

test('comctl32_exact: hot_comctl_listview_hittest O(1) virtual 100k+ rows across views', () => {
	// Details view: 100,000 virtual rows, scrolled to row 85,000
	const detailsIcon = bridge.hotComctlListViewHitTest({
		view: bridge.HOT_LV_VIEW.Details,
		clientWidth: 600,
		clientHeight: 422,
		itemCount: 100_000,
		rowHeight: 20,
		headerHeight: 22,
		scrollY: 85_000 * 20,
		columnWidths: [240, 100, 160],
		x: 8,
		y: 22 + 5 * 20 + 4,
	});
	assert.deepEqual(detailsIcon, {
		item: 85_005,
		subItem: 0,
		flags: bridge.HOT_LVHT.OnItemIcon,
	});

	const detailsCol2 = bridge.hotComctlListViewHitTest({
		view: bridge.HOT_LV_VIEW.Details,
		clientWidth: 600,
		clientHeight: 422,
		itemCount: 100_000,
		rowHeight: 20,
		headerHeight: 22,
		scrollY: 85_000 * 20,
		columnWidths: [240, 100, 160],
		x: 260,
		y: 22 + 5 * 20 + 4,
	});
	assert.deepEqual(detailsCol2, {
		item: 85_005,
		subItem: 1,
		flags: bridge.HOT_LVHT.OnItemLabel,
	});

	// Icon view: 600 / 75 = 8 cols -> (3, 2) = row 2 * 8 + 3 = 19
	const iconHit = bridge.hotComctlListViewHitTest({
		view: bridge.HOT_LV_VIEW.Icon,
		clientWidth: 600,
		clientHeight: 422,
		itemCount: 100_000,
		x: 75 * 3 + 10,
		y: 75 * 2 + 10,
	});
	assert.equal(iconHit?.item, 19);
	assert.equal(iconHit?.flags, bridge.HOT_LVHT.OnItemIcon);
});

test('graceful JS fallback when vibe-hot WASM is disabled', () => {
	setVibeHotEnabled(false);
	try {
		const buf = new Uint8Array(16);
		assert.equal(
			bridge.hotUxthemeDrawBg(buf, {
				era: bridge.HOT_THEME_ERA.Win10Fluent,
				classList: 'BUTTON',
				partId: 1,
				stateId: 1,
				surfaceWidth: 2,
				surfaceHeight: 2,
				dest: { x: 0, y: 0, w: 2, h: 2 },
			}),
			false,
		);
		assert.equal(
			bridge.hotGdiBitBlt(buf, {
				dstWidth: 2,
				dstHeight: 2,
				dstX: 0,
				dstY: 0,
				width: 2,
				height: 2,
				rop: bridge.HOT_GDI_ROP.PATCOPY,
			}),
			false,
		);
		assert.equal(
			bridge.hotGdi32AlphaBlend(buf, buf, {
				dstWidth: 2,
				dstHeight: 2,
				dstX: 0,
				dstY: 0,
				dstRectW: 2,
				dstRectH: 2,
				srcWidth: 2,
				srcHeight: 2,
				srcX: 0,
				srcY: 0,
				srcRectW: 2,
				srcRectH: 2,
			}),
			false,
		);
		assert.equal(
			bridge.hotGdiGradientFill(
				buf,
				2,
				2,
				[
					{ x: 0, y: 0, red: 0, green: 0, blue: 0, alpha: 0xff00 },
					{ x: 2, y: 2, red: 0xff00, green: 0xff00, blue: 0xff00, alpha: 0xff00 },
				],
				[{ upperLeft: 0, lowerRight: 1 }],
				bridge.HOT_GRADIENT_FILL.RectH,
			),
			false,
		);
		// Pure JS fallbacks still return exact results when WASM is off.
		assert.equal(bridge.hotShellStrCmpLogical('file2.txt', 'file10.txt'), -1);
		assert.equal(bridge.hotShellPathMatchSpec('photo.PNG', '*.jpg;*.png'), true);
		assert.equal(bridge.hotShellFormatByteSize(1_572_864), '1.50 MB');
		assert.equal(bridge.hotUser32SystemMetricsDpi(4, 96), null);
		assert.equal(
			bridge.hotComctlListViewHitTest({
				view: bridge.HOT_LV_VIEW.Details,
				clientWidth: 400,
				clientHeight: 200,
				itemCount: 100,
				x: 10,
				y: 30,
			}),
			null,
		);
	} finally {
		setVibeHotEnabled(true);
	}
});
