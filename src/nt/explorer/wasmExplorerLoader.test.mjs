import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.resolve(__dirname, '../../../public/vibedos-wasm/vibe-explorer.wasm');

test('vibe-explorer.wasm loads, handles keys, and renders XP shell view', async () => {
	assert.ok(fs.existsSync(wasmPath), `missing WASM artifact at ${wasmPath}`);
	const bytes = fs.readFileSync(wasmPath);

	const t0 = performance.now();
	const mod = await WebAssembly.compile(bytes);
	const tCompile = performance.now();
	const inst = await WebAssembly.instantiate(mod, {});
	const tInstantiate = performance.now();

	const ex = inst.exports;
	assert.equal(WebAssembly.Module.imports(mod).length, 0, 'expected zero imports');
	assert.equal(ex.explorer_get_version() >>> 0, 0x00010001);

	const h = ex.explorer_create(640, 420, 0);
	assert.ok(h > 0, 'explorer_create must return a non-zero handle');

	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const writeScratch = (s) => {
		const buf = enc.encode(s);
		const ptr = ex.explorer_scratch_ptr() >>> 0;
		new Uint8Array(ex.memory.buffer, ptr, buf.byteLength).set(buf);
		return { ptr, len: buf.byteLength };
	};

	const root = writeScratch('C:\\WINDOWS');
	assert.equal(ex.explorer_set_root(h, root.ptr, root.len), 1);

	const items = [
		['system32', 1, 0],
		['explorer.exe', 0, 1033728],
		['notepad.exe', 0, 69120],
		['regedit.exe', 0, 146432],
	];
	for (const [name, kind, size] of items) {
		const s = writeScratch(name);
		assert.ok(ex.explorer_add_item(h, s.ptr, s.len, kind, size) > 0);
	}
	assert.equal(ex.explorer_get_item_count(h), 4);
	assert.equal(ex.explorer_get_selected_index(h), 0);

	// VK_DOWN moves selection to index 1
	assert.equal(ex.explorer_handle_key(h, 0x28), 3);
	assert.equal(ex.explorer_get_selected_index(h), 1);

	// VK_RETURN activates index 1
	assert.equal(ex.explorer_handle_key(h, 0x0d), 2);

	// Navigate forward then VK_BACK returns to previous root
	const root2 = writeScratch('C:\\WINDOWS\\system32');
	ex.explorer_set_root(h, root2.ptr, root2.len);
	assert.equal(ex.explorer_handle_key(h, 0x08), 4);
	const rPtr = ex.explorer_get_root_ptr(h) >>> 0;
	const rLen = ex.explorer_get_root_len(h) >>> 0;
	assert.equal(dec.decode(new Uint8Array(ex.memory.buffer, rPtr, rLen)), 'C:\\WINDOWS');

	const tRender0 = performance.now();
	const drawn = ex.explorer_render(h);
	const tRender1 = performance.now();
	assert.equal(drawn, 4);

	// Verify warm render timing
	const tWarm0 = performance.now();
	ex.explorer_render(h);
	const tWarm1 = performance.now();

	const fbPtr = ex.explorer_fb_ptr(h) >>> 0;
	const fbLen = ex.explorer_fb_len(h) >>> 0;
	assert.equal(fbLen, 640 * 420 * 4);
	const fb = new Uint8Array(ex.memory.buffer, fbPtr, fbLen);
	const nonWhite = fb.some((v, idx) => idx % 4 !== 3 && v !== 255);
	assert.ok(nonWhite, 'rendered framebuffer must contain non-white shell pixels');

	ex.explorer_destroy(h);

	console.log(
		JSON.stringify({
			wasmBytes: bytes.byteLength,
			compileMs: Number((tCompile - t0).toFixed(3)),
			instantiateMs: Number((tInstantiate - tCompile).toFixed(3)),
			totalLoadMs: Number((tInstantiate - t0).toFixed(3)),
			firstRenderMs: Number((tRender1 - tRender0).toFixed(3)),
			warmRenderMs: Number((tWarm1 - tWarm0).toFixed(3)),
		}),
	);
});
