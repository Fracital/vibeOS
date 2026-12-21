// Parity & benchmark suite for public/vibedos-wasm/vibe-mspaint.wasm
// Run: node --experimental-transform-types --test src/nt/mspaint/mspaintParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-mspaint.wasm');

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, line/circle, scanline flood-fill, and transforms', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.mspaint_version(), 1);
	const W = 16;
	const H = 16;
	exp.mspaint_clear(W, H, 0);
	exp.mspaint_draw_line(W, H, 0, 0, 15, 0, 1);
	exp.mspaint_draw_line(W, H, 0, 15, 15, 15, 1);
	exp.mspaint_draw_line(W, H, 0, 0, 0, 15, 1);
	exp.mspaint_draw_line(W, H, 15, 0, 15, 15, 1);
	const filled = exp.mspaint_flood_fill(W, H, 8, 8, 0xff00ff00);
	assert.equal(filled, 14 * 14);
	exp.mspaint_invert_colors(W, H);
	const px = new Uint32Array(exp.memory.buffer, exp.mspaint_canvas_ptr(), W * H);
	assert.equal(px[8 * W + 8] >>> 0, 0xffff00ff);

	exp.mspaint_clear(4, 2, 0);
	const p2 = new Uint32Array(exp.memory.buffer, exp.mspaint_canvas_ptr(), 8);
	p2[0] = 0x11;
	exp.mspaint_flip_horizontal(4, 2);
	assert.equal(p2[3], 0x11);
	exp.mspaint_flip_vertical(4, 2);
	assert.equal(p2[7], 0x11);
	exp.mspaint_rotate_180(4, 2);
	assert.equal(p2[0], 0x11);
});

test('microbenchmark: mspaint 64x64 flood fill WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const W = 64;
	const H = 64;
	const ITERS = 2_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) {
		exp.mspaint_clear(W, H, i & 1);
		accW += exp.mspaint_flood_fill(W, H, 32, 32, (i & 1) ^ 1);
	}
	const wasmMs = performance.now() - t0;

	const buf = new Uint32Array(W * H);
	const st = new Int32Array(W * H * 2);
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const target = i & 1;
		const fill = target ^ 1;
		buf.fill(target);
		let sp = 0;
		st[sp++] = 32;
		st[sp++] = 32;
		let count = 0;
		while (sp > 0) {
			const y = st[--sp];
			const x = st[--sp];
			const row = y * W;
			if (buf[row + x] !== target) continue;
			let xl = x;
			while (xl > 0 && buf[row + xl - 1] === target) xl--;
			let xr = x;
			while (xr + 1 < W && buf[row + xr + 1] === target) xr++;
			let up = false, dn = false;
			for (let xi = xl; xi <= xr; xi++) {
				buf[row + xi] = fill;
				count++;
				if (y > 0) {
					const m = buf[(y - 1) * W + xi] === target;
					if (m && !up) { st[sp++] = xi; st[sp++] = y - 1; up = true; } else if (!m) up = false;
				}
				if (y + 1 < H) {
					const m = buf[(y + 1) * W + xi] === target;
					if (m && !dn) { st[sp++] = xi; st[sp++] = y + 1; dn = true; } else if (!m) dn = false;
				}
			}
		}
		accJ += count;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench mspaint] ${ITERS}x(64x64) flood fill: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
