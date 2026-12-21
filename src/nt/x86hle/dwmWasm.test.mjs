import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const dwm = await import('./dwmCompositor.ts');
const dwmWasm = await import('./dwmWasm.ts');

const wasmPath = fileURLToPath(
	new URL('../../../public/vibedos-wasm/vibe-dwm.wasm', import.meta.url),
);
const wasmBytes = readFileSync(wasmPath);

function makePatternSurface(width, height, seed = 17) {
	const rgba = new Uint8ClampedArray(width * height * 4);
	let s = seed >>> 0;
	for (let i = 0; i < rgba.length; i += 4) {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		rgba[i] = (s >>> 24) & 0xff;
		rgba[i + 1] = (s >>> 16) & 0xff;
		rgba[i + 2] = (s >>> 8) & 0xff;
		rgba[i + 3] = 200 + (s & 55);
	}
	return { width, height, rgba, dirty: false };
}

function cloneSurface(src) {
	return {
		width: src.width,
		height: src.height,
		rgba: new Uint8ClampedArray(src.rgba),
		dirty: src.dirty,
	};
}

function assertBytesEqual(actual, expected, label) {
	assert.equal(actual.length, expected.length, `${label}: length mismatch`);
	for (let i = 0; i < actual.length; i++) {
		if (actual[i] !== expected[i]) {
			const px = i >> 2;
			const ch = i & 3;
			assert.fail(
				`${label}: mismatch at byte ${i} (pixel ${px} ch ${ch}): wasm=${actual[i]} ts=${expected[i]}`,
			);
		}
	}
}

function withFlagDisabled(fn) {
	const prev = globalThis.localStorage;
	globalThis.localStorage = {
		getItem(k) {
			return k === dwmWasm.DWM_WASM_FLAG ? '0' : null;
		},
	};
	try {
		return fn();
	} finally {
		if (prev === undefined) {
			delete globalThis.localStorage;
		} else {
			globalThis.localStorage = prev;
		}
	}
}

test('vibe-dwm.wasm has zero external imports and expected exports', async () => {
	const mod = await WebAssembly.compile(wasmBytes);
	const imports = WebAssembly.Module.imports(mod);
	assert.equal(imports.length, 0, `expected 0 imports, got ${JSON.stringify(imports)}`);

	dwmWasm.resetDwmWasmForTest();
	assert.equal(dwmWasm.isDwmWasmEnabled(), true);
	assert.equal(dwmWasm.DEFAULT_DWM_WASM_URL, '/vibedos-wasm/vibe-dwm.wasm');

	const ex = await dwmWasm.initDwmWasmFromBytes(wasmBytes);
	assert.equal(ex.dwm_get_version(), 1);
	assert.equal(ex.dwm_buf_cap() >>> 0, 4 * 1024 * 1024);
	assert.ok((ex.dwm_buf_ptr() >>> 0) > 0);
});

test('localStorage vibebox.dwmWasm=0 opts out cleanly and resetDwmWasmForTest clears cache', async () => {
	await dwmWasm.initDwmWasmFromBytes(wasmBytes);
	assert.ok(dwmWasm.getDwmWasmExports() !== null);

	withFlagDisabled(() => {
		assert.equal(dwmWasm.isDwmWasmEnabled(), false);
		assert.equal(dwmWasm.getDwmWasmExports(), null);
	});

	assert.equal(dwmWasm.isDwmWasmEnabled(), true);
	assert.ok(dwmWasm.getDwmWasmExports() !== null);

	dwmWasm.resetDwmWasmForTest();
	assert.equal(dwmWasm.getDwmWasmExports(), null);
	await dwmWasm.initDwmWasmFromBytes(wasmBytes);
});

test('parity: all 10 DWM style profiles x all 12 UxTheme classes and part/state matrix', async () => {
	await dwmWasm.initDwmWasmFromBytes(wasmBytes);

	const cases = [
		['BUTTON', dwm.BP_PUSHBUTTON, dwm.PBS_NORMAL],
		['BUTTON', dwm.BP_PUSHBUTTON, dwm.PBS_HOT],
		['BUTTON', dwm.BP_PUSHBUTTON, dwm.PBS_PRESSED],
		['BUTTON', dwm.BP_PUSHBUTTON, dwm.PBS_DISABLED],
		['BUTTON', dwm.BP_PUSHBUTTON, dwm.PBS_DEFAULTED],
		['BUTTON', dwm.BP_CHECKBOX, dwm.CBS_UNCHECKEDNORMAL],
		['BUTTON', dwm.BP_CHECKBOX, dwm.CBS_CHECKEDNORMAL],
		['BUTTON', dwm.BP_RADIOBUTTON, dwm.CBS_CHECKEDHOT],
		['BUTTON', dwm.BP_GROUPBOX, 1],
		['EDIT', dwm.EP_EDITTEXT, dwm.ETS_NORMAL],
		['EDIT', dwm.EP_EDITTEXT, dwm.ETS_FOCUSED],
		['EDIT', dwm.EP_EDITTEXT, dwm.ETS_DISABLED],
		['TAB', dwm.TABP_TABITEM, dwm.TIS_NORMAL],
		['TAB', dwm.TABP_TABITEM, dwm.TIS_HOT],
		['TAB', dwm.TABP_TABITEM, dwm.TIS_SELECTED],
		['TAB', dwm.TABP_PANE, 1],
		['TRACKBAR', dwm.TKP_TRACK, 1],
		['TRACKBAR', dwm.TKP_THUMB, 2],
		['TRACKBAR', dwm.TKP_THUMB, 3],
		['PROGRESS', dwm.PP_BAR, 1],
		['PROGRESS', dwm.PP_CHUNK, 1],
		['SCROLLBAR', dwm.SBP_LOWERTRACKHORZ, 1],
		['SCROLLBAR', dwm.SBP_THUMBBTNHORZ, 2],
		['SCROLLBAR', dwm.SBP_THUMBBTNVERT, 3],
		['LISTVIEW', dwm.LVP_LISTITEM, dwm.LISS_NORMAL],
		['LISTVIEW', dwm.LVP_LISTITEM, dwm.LISS_HOT],
		['LISTVIEW', dwm.LVP_LISTITEM, dwm.LISS_SELECTED],
		['TREEVIEW', dwm.TVP_TREEITEM, dwm.TREIS_HOT],
		['TREEVIEW', dwm.TVP_GLYPH, dwm.GLPS_CLOSED],
		['TREEVIEW', dwm.TVP_GLYPH, dwm.GLPS_OPENED],
		['TOOLBAR', dwm.TP_BUTTON, dwm.TS_NORMAL],
		['TOOLBAR', dwm.TP_BUTTON, dwm.TS_HOT],
		['TOOLBAR', dwm.TP_BUTTON, dwm.TS_PRESSED],
		['TOOLBAR', dwm.TP_SEPARATOR, 1],
		['HEADER', dwm.HP_HEADERITEM, dwm.HIS_NORMAL],
		['HEADER', dwm.HP_HEADERITEM, dwm.HIS_HOT],
		['HEADER', dwm.HP_HEADERITEM, dwm.HIS_PRESSED],
		['STATUS', dwm.SP_PANE, 1],
		['STATUS', dwm.SP_GRIPPER, 1],
		['WINDOW', dwm.WP_CAPTION, 1],
		['WINDOW', dwm.WP_CAPTION, 2],
		['WINDOW', dwm.WP_CLOSEBUTTON, 1],
		['WINDOW', dwm.WP_CLOSEBUTTON, 2],
		['WINDOW', dwm.WP_CLOSEBUTTON, 3],
		['WINDOW', dwm.WP_MINBUTTON, 1],
		['WINDOW', dwm.WP_FRAMELEFT, 1],
		['UNKNOWN_CLASS', 1, 1],
	];

	const base = makePatternSurface(120, 48, 42);
	const rect = { left: 7, top: 5, right: 111, bottom: 41 };

	let checks = 0;
	for (const profile of dwm.DWM_STYLE_PROFILES) {
		for (const [cls, partId, stateId] of cases) {
			const sTs = cloneSurface(base);
			const sWasm = cloneSurface(base);

			withFlagDisabled(() => {
				dwm.UxThemeRenderer.drawThemeBackgroundToRgba(sTs, cls, partId, stateId, rect, profile);
			});
			dwm.UxThemeRenderer.drawThemeBackgroundToRgba(sWasm, cls, partId, stateId, rect, profile);

			assertBytesEqual(
				sWasm.rgba,
				sTs.rgba,
				`${profile} ${cls} part=${partId} state=${stateId}`,
			);
			checks++;
		}
	}
	assert.equal(checks, dwm.DWM_STYLE_PROFILES.length * cases.length);
});

test('parity: clipped, negative-origin, odd/even, and degenerate rects', async () => {
	await dwmWasm.initDwmWasmFromBytes(wasmBytes);

	const base = makePatternSurface(64, 48, 99);
	const rects = [
		{ left: -12, top: -8, right: 40, bottom: 24 },
		{ left: 30, top: 20, right: 80, bottom: 60 },
		{ left: -10, top: -10, right: 80, bottom: 60 },
		{ left: 10, top: 10, right: 11, bottom: 11 },
		{ left: 10, top: 10, right: 13, bottom: 13 },
		{ left: 10, top: 10, right: 14, bottom: 14 },
		{ left: 5, top: 5, right: 54, bottom: 30 },
		{ left: 5, top: 5, right: 55, bottom: 31 },
		{ left: 70, top: 50, right: 90, bottom: 70 },
	];

	const testSpecs = [
		['aero-glass', 'BUTTON', dwm.BP_PUSHBUTTON, dwm.PBS_HOT],
		['aero-glass', 'WINDOW', dwm.WP_CAPTION, 1],
		['classic98', 'WINDOW', dwm.WP_CAPTION, 1],
		['classic95', 'BUTTON', dwm.BP_PUSHBUTTON, dwm.PBS_PRESSED],
		['luna-blue', 'BUTTON', dwm.BP_PUSHBUTTON, dwm.PBS_HOT],
		['mica-11', 'LISTVIEW', dwm.LVP_LISTITEM, dwm.LISS_HOT],
	];

	for (const rect of rects) {
		for (const [profile, cls, partId, stateId] of testSpecs) {
			const sTs = cloneSurface(base);
			const sWasm = cloneSurface(base);

			withFlagDisabled(() => {
				dwm.UxThemeRenderer.drawThemeBackgroundToRgba(sTs, cls, partId, stateId, rect, profile);
			});
			dwm.UxThemeRenderer.drawThemeBackgroundToRgba(sWasm, cls, partId, stateId, rect, profile);

			assertBytesEqual(
				sWasm.rgba,
				sTs.rgba,
				`clipped ${profile} ${cls} rect=${JSON.stringify(rect)}`,
			);
		}
	}
});

test('parity: direct alpha gradients, lerp_color, and full-width band fast path', async () => {
	const ex = await dwmWasm.initDwmWasmFromBytes(wasmBytes);

	// Check dwm_lerp_color across 256 steps against JS Math.round reference
	const c0 = { r: 17, g: 240, b: 93, a: 45 };
	const c1 = { r: 233, g: 19, b: 188, a: 211 };
	const p0 = dwmWasm.packDwmRgba(c0);
	const p1 = dwmWasm.packDwmRgba(c1);
	for (let i = -5; i <= 260; i++) {
		const t = i / 255;
		const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
		const er = Math.round(c0.r + (c1.r - c0.r) * clamped);
		const eg = Math.round(c0.g + (c1.g - c0.g) * clamped);
		const eb = Math.round(c0.b + (c1.b - c0.b) * clamped);
		const ea = Math.round(c0.a + (c1.a - c0.a) * clamped);
		const expected = (er | (eg << 8) | (eb << 16) | (ea << 24)) >>> 0;
		const got = ex.dwm_lerp_color(p0, p1, t) >>> 0;
		assert.equal(got, expected, `dwm_lerp_color mismatch at step ${i} (t=${t})`);
	}

	// Full-width band fast path (bx0 === 0 && bw === width)
	const base = makePatternSurface(128, 64, 7);
	const fullRect = { left: 0, top: 8, right: 128, bottom: 56 };
	for (const [profile, cls, part, state] of [
		['aero-glass', 'WINDOW', dwm.WP_CAPTION, 1],
		['classic2k', 'WINDOW', dwm.WP_CAPTION, 1],
		['luna-olive', 'PROGRESS', dwm.PP_CHUNK, 1],
		['fluent-10', 'LISTVIEW', dwm.LVP_LISTITEM, dwm.LISS_HOT],
	]) {
		const sTs = cloneSurface(base);
		const sWasm = cloneSurface(base);
		withFlagDisabled(() => {
			dwm.UxThemeRenderer.drawThemeBackgroundToRgba(sTs, cls, part, state, fullRect, profile);
		});
		dwm.UxThemeRenderer.drawThemeBackgroundToRgba(sWasm, cls, part, state, fullRect, profile);
		assertBytesEqual(sWasm.rgba, sTs.rgba, `full-width ${profile} ${cls}`);
	}
});

test('benchmark: WASM vs TS on Aero gloss, gradients, and alpha compositing', async () => {
	await dwmWasm.initDwmWasmFromBytes(wasmBytes);

	const benchmarks = [
		{
			name: 'Aero gloss 512x128 (rounded)',
			w: 512,
			h: 128,
			iters: 80,
			run(s) {
				dwm.UxThemeRenderer.drawThemeBackgroundToRgba(
					s,
					'WINDOW',
					dwm.WP_CAPTION,
					1,
					{ left: 0, top: 0, right: 512, bottom: 128 },
					'aero-glass',
				);
			},
		},
		{
			name: 'Horizontal gradient 640x120 (Win2k caption)',
			w: 640,
			h: 120,
			iters: 80,
			run(s) {
				dwm.UxThemeRenderer.drawThemeBackgroundToRgba(
					s,
					'WINDOW',
					dwm.WP_CAPTION,
					1,
					{ left: 0, top: 0, right: 640, bottom: 120 },
					'classic2k',
				);
			},
		},
		{
			name: 'Vertical gradient 512x128 (Luna rounded)',
			w: 512,
			h: 128,
			iters: 80,
			run(s) {
				dwm.UxThemeRenderer.drawThemeBackgroundToRgba(
					s,
					'BUTTON',
					dwm.BP_PUSHBUTTON,
					dwm.PBS_HOT,
					{ left: 0, top: 0, right: 512, bottom: 128 },
					'luna-blue',
				);
			},
		},
		{
			name: 'Alpha blend ListView hot 512x128',
			w: 512,
			h: 128,
			iters: 60,
			run(s) {
				dwm.UxThemeRenderer.drawThemeBackgroundToRgba(
					s,
					'LISTVIEW',
					dwm.LVP_LISTITEM,
					dwm.LISS_HOT,
					{ left: 0, top: 0, right: 512, bottom: 128 },
					'fluent-10',
				);
			},
		},
	];

	for (const b of benchmarks) {
		const sTs = makePatternSurface(b.w, b.h, 123);
		const sWasm = cloneSurface(sTs);

		// Warmup
		for (let i = 0; i < 5; i++) {
			withFlagDisabled(() => b.run(sTs));
			b.run(sWasm);
		}
		assertBytesEqual(sWasm.rgba, sTs.rgba, `bench parity ${b.name}`);

		const t0 = performance.now();
		withFlagDisabled(() => {
			for (let i = 0; i < b.iters; i++) b.run(sTs);
		});
		const tsMs = performance.now() - t0;

		const t1 = performance.now();
		for (let i = 0; i < b.iters; i++) b.run(sWasm);
		const wasmMs = performance.now() - t1;

		const speedup = tsMs / Math.max(0.001, wasmMs);
		console.log(
			`[bench] ${b.name}: TS=${tsMs.toFixed(2)}ms WASM=${wasmMs.toFixed(2)}ms speedup=${speedup.toFixed(2)}x`,
		);
	}
});
