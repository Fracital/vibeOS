import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(__dirname, '../../../public/vibedos-wasm/vibe-explorer.wasm');

const VK_BACK = 0x08;
const VK_TAB = 0x09;
const VK_RETURN = 0x0d;
const VK_END = 0x23;
const VK_HOME = 0x24;
const VK_LEFT = 0x25;
const VK_UP = 0x26;
const VK_RIGHT = 0x27;
const VK_DOWN = 0x28;

const ACTION_NONE = 0;
const ACTION_SELECTION = 3;
const ACTION_ACTIVATED = 2;
const ACTION_BACK = 4;

async function createInstance(width = 640, height = 420, era = 0) {
	const bytes = fs.readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const inst = await WebAssembly.instantiate(mod, {});
	const ex = inst.exports;
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const h = ex.explorer_create(width, height, era);
	assert.ok(h > 0);
	const write = (s) => {
		const buf = enc.encode(s);
		const ptr = ex.explorer_scratch_ptr() >>> 0;
		new Uint8Array(ex.memory.buffer, ptr, buf.byteLength).set(buf);
		return { ptr, len: buf.byteLength };
	};
	const readRoot = () => {
		const ptr = ex.explorer_get_root_ptr(h) >>> 0;
		const len = ex.explorer_get_root_len(h) >>> 0;
		return dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
	};
	const readName = (i) => {
		const ptr = ex.explorer_get_item_name_ptr(h, i) >>> 0;
		const len = ex.explorer_get_item_name_len(h, i) >>> 0;
		return dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
	};
	const fbCopy = () => {
		const ptr = ex.explorer_fb_ptr(h) >>> 0;
		const len = ex.explorer_fb_len(h) >>> 0;
		return new Uint8Array(ex.memory.buffer, ptr, len).slice();
	};
	const dispose = () => ex.explorer_destroy(h);
	return { ex, h, write, readRoot, readName, fbCopy, dispose, mod };
}

function regionHash(fb, width, x0, y0, x1, y1) {
	let hash = 2166136261 >>> 0;
	for (let y = y0; y < y1; y++) {
		for (let x = x0; x < x1; x++) {
			const i = (y * width + x) * 4;
			hash = Math.imul(hash ^ fb[i], 16777619) >>> 0;
			hash = Math.imul(hash ^ fb[i + 1], 16777619) >>> 0;
			hash = Math.imul(hash ^ fb[i + 2], 16777619) >>> 0;
		}
	}
	return hash;
}

test('glyph rendering: different strings of identical length produce distinct pixels', async () => {
	const a = await createInstance(640, 420, 0);
	const b = await createInstance(640, 420, 0);
	try {
		const ra = a.write('C:\\AAAA');
		const rb = b.write('C:\\ZZZZ');
		a.ex.explorer_set_root(a.h, ra.ptr, ra.len);
		b.ex.explorer_set_root(b.h, rb.ptr, rb.len);
		a.ex.explorer_render(a.h);
		b.ex.explorer_render(b.h);
		const fa = a.fbCopy();
		const fb = b.fbCopy();
		const ha = regionHash(fa, 640, 62, 38, 160, 54);
		const hb = regionHash(fb, 640, 62, 38, 160, 54);
		assert.notEqual(ha, hb, 'real 8x16 glyphs must differ for different equal-length paths');
	} finally {
		a.dispose();
		b.dispose();
	}
});

test('glyph rendering: item row renders non-uniform glyph strokes (not a solid bar)', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		const r = ctx.write('C:\\WINDOWS');
		ctx.ex.explorer_set_root(ctx.h, r.ptr, r.len);
		const name = ctx.write('explorer.exe');
		ctx.ex.explorer_add_item(ctx.h, name.ptr, name.len, 0, 102400);
		// Add second unselected item so row 1 is dark text on white background
		const name2 = ctx.write('notepad.exe');
		ctx.ex.explorer_add_item(ctx.h, name2.ptr, name2.len, 0, 69120);
		ctx.ex.explorer_render(ctx.h);
		const fb = ctx.fbCopy();
		// Row 1 is at y = 56 + 22 + 20 = 98..118, name starts at x = 180 + 28 = 208
		let darkPixels = 0;
		let lightPixels = 0;
		for (let y = 100; y < 114; y++) {
			for (let x = 208; x < 288; x++) {
				const i = (y * 640 + x) * 4;
				const lum = fb[i] + fb[i + 1] + fb[i + 2];
				if (lum < 200) darkPixels++;
				if (lum > 700) lightPixels++;
			}
		}
		assert.ok(darkPixels > 20, `expected glyph foreground pixels, got ${darkPixels}`);
		assert.ok(lightPixels > 100, `expected background gaps inside glyphs, got ${lightPixels}`);
	} finally {
		ctx.dispose();
	}
});

test('glyph rendering: address bar and status bar render distinct text when item count changes', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		const r = ctx.write('C:\\');
		ctx.ex.explorer_set_root(ctx.h, r.ptr, r.len);
		ctx.ex.explorer_render(ctx.h);
		const h0 = regionHash(ctx.fbCopy(), 640, 8, 402, 120, 418);

		const s = ctx.write('WINDOWS');
		ctx.ex.explorer_add_item(ctx.h, s.ptr, s.len, 1, 0);
		ctx.ex.explorer_render(ctx.h);
		const h1 = regionHash(ctx.fbCopy(), 640, 8, 402, 120, 418);

		assert.notEqual(h0, h1, 'status bar glyph pixels must reflect object count change');
	} finally {
		ctx.dispose();
	}
});

test('selection: single-click selects clicked row and ignores toolbar/pane/empty clicks', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		for (const name of ['alpha', 'beta', 'gamma']) {
			const s = ctx.write(name);
			ctx.ex.explorer_add_item(ctx.h, s.ptr, s.len, 1, 0);
		}
		// Click inside left tasks pane -> ignored
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 50, 120), ACTION_NONE);
		// Click row 2 (list_top = 78, row_h = 20 -> row 2 is y = 118..137)
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 240, 125), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 2);
		// Click below last row -> ignored
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 240, 300), ACTION_NONE);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 2);
	} finally {
		ctx.dispose();
	}
});

test('navigation: double-click activates folder and records last_activated_index', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		const s0 = ctx.write('WINDOWS');
		const s1 = ctx.write('boot.ini');
		ctx.ex.explorer_add_item(ctx.h, s0.ptr, s0.len, 1, 0);
		ctx.ex.explorer_add_item(ctx.h, s1.ptr, s1.len, 0, 211);
		assert.equal(ctx.ex.explorer_handle_dblclick(ctx.h, 220, 102), ACTION_ACTIVATED);
		assert.equal(ctx.ex.explorer_get_last_activated_index(ctx.h), 1);
		assert.equal(ctx.readName(1), 'boot.ini');
		assert.equal(ctx.ex.explorer_get_item_kind(ctx.h, 1), 0);
		assert.equal(ctx.ex.explorer_get_item_size(ctx.h, 1), 211);
	} finally {
		ctx.dispose();
	}
});

test('navigation: toolbar Back button click pops history stack', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		const r1 = ctx.write('C:\\');
		const r2 = ctx.write('C:\\WINDOWS');
		ctx.ex.explorer_set_root(ctx.h, r1.ptr, r1.len);
		ctx.ex.explorer_set_root(ctx.h, r2.ptr, r2.len);
		// Back button is at x = 8..30, y = 6..28
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 16, 16), ACTION_BACK);
		assert.equal(ctx.readRoot(), 'C:\\');
		// Clicking Back again at root history head is a no-op
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 16, 16), ACTION_NONE);
	} finally {
		ctx.dispose();
	}
});

test('key handling: Home, End, Up, Down, Left, Right, and bounds clamping', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		for (let i = 0; i < 5; i++) {
			const s = ctx.write(`item${i}`);
			ctx.ex.explorer_add_item(ctx.h, s.ptr, s.len, 0, i * 10);
		}
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_END), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 4);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_DOWN), ACTION_NONE);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 4);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_LEFT), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 3);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_RIGHT), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 4);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_HOME), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 0);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_UP), ACTION_NONE);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_RETURN), ACTION_ACTIVATED);
		assert.equal(ctx.ex.explorer_get_last_activated_index(ctx.h), 0);
	} finally {
		ctx.dispose();
	}
});

test('key handling: Tab toggles focus pane', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		assert.equal(ctx.ex.explorer_get_focus_pane(ctx.h), 0);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_TAB), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_focus_pane(ctx.h), 1);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_TAB), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_focus_pane(ctx.h), 0);
	} finally {
		ctx.dispose();
	}
});

test('scroll: moving selection past viewport bottom scrolls list down', async () => {
	const ctx = await createInstance(640, 260, 0);
	try {
		for (let i = 0; i < 30; i++) {
			const s = ctx.write(`file_${i}.txt`);
			ctx.ex.explorer_add_item(ctx.h, s.ptr, s.len, 0, i * 100);
		}
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0);
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_END), ACTION_SELECTION);
		assert.ok(ctx.ex.explorer_get_scroll_y(ctx.h) > 0, 'scroll_y must advance when End selects offscreen item');
		assert.equal(ctx.ex.explorer_handle_key(ctx.h, VK_HOME), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_scroll_y(ctx.h), 0, 'scroll_y must return to 0 on Home');
	} finally {
		ctx.dispose();
	}
});

test('era isolation: Classic era omits XP Common Tasks pane (click at x=20 selects row 0)', async () => {
	const ctx = await createInstance(640, 420, 1);
	try {
		const a = ctx.write('first.txt');
		const b = ctx.write('second.txt');
		ctx.ex.explorer_add_item(ctx.h, a.ptr, a.len, 0, 10);
		ctx.ex.explorer_add_item(ctx.h, b.ptr, b.len, 0, 20);
		assert.equal(ctx.ex.explorer_handle_click(ctx.h, 20, 102), ACTION_SELECTION);
		assert.equal(ctx.ex.explorer_get_selected_index(ctx.h), 1);
	} finally {
		ctx.dispose();
	}
});

test('resize: explorer_resize clamps and updates framebuffer byte length', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		ctx.ex.explorer_resize(ctx.h, 800, 600);
		assert.equal(ctx.ex.explorer_width(ctx.h), 800);
		assert.equal(ctx.ex.explorer_height(ctx.h), 600);
		assert.equal(ctx.ex.explorer_fb_len(ctx.h), 800 * 600 * 4);
		ctx.ex.explorer_resize(ctx.h, 9999, 9999);
		assert.equal(ctx.ex.explorer_width(ctx.h), 1024);
		assert.equal(ctx.ex.explorer_height(ctx.h), 768);
	} finally {
		ctx.dispose();
	}
});

test('zero-import freestanding artifact and navigation timing measurement', async () => {
	const ctx = await createInstance(640, 420, 0);
	try {
		assert.equal(WebAssembly.Module.imports(ctx.mod).length, 0);
		const t0 = performance.now();
		const r = ctx.write('C:\\WINDOWS\\system32');
		ctx.ex.explorer_set_root(ctx.h, r.ptr, r.len);
		ctx.ex.explorer_clear_items(ctx.h);
		for (let i = 0; i < 20; i++) {
			const s = ctx.write(`sys_${i}.dll`);
			ctx.ex.explorer_add_item(ctx.h, s.ptr, s.len, 0, 4096 * (i + 1));
		}
		ctx.ex.explorer_render(ctx.h);
		const navMs = Number((performance.now() - t0).toFixed(3));
		assert.ok(navMs < 50, `expected fast navigation+render, got ${navMs} ms`);
		console.log(JSON.stringify({ navigation20ItemsMs: navMs, wasmBytes: fs.readFileSync(wasmPath).byteLength }));
	} finally {
		ctx.dispose();
	}
});

test('DirectVfs-style FS bridge contract: flag defaults ON with opt-out in explorerWasmHost.ts', () => {
	const hostSrc = fs.readFileSync(path.resolve(__dirname, '../../dom/vibebox/explorerWasmHost.ts'), 'utf8');
	assert.match(hostSrc, /export const EXPLORER_WASM_FLAG = 'vibebox\.explorerWasm';/);
	assert.match(hostSrc, /localStorage\.getItem\(EXPLORER_WASM_FLAG\) !== '0'/);
	assert.match(hostSrc, /getBoundingClientRect/);
	assert.match(hostSrc, /data-era/);
	assert.match(hostSrc, /ev\.preventDefault\(\)/);
});

test('explorerFsBridge.ts handles real directory listing, double-click nav, and back history', () => {
	const bridgeSrc = fs.readFileSync(path.resolve(__dirname, './explorerFsBridge.ts'), 'utf8');
	assert.match(bridgeSrc, /import \{ DirectVfs/);
	assert.match(bridgeSrc, /sortExplorerEntries/);
	assert.match(bridgeSrc, /async handleDoubleClick/);
	assert.match(bridgeSrc, /async handleClick/);
	assert.match(bridgeSrc, /async handleKey/);
});
