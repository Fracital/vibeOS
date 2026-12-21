// Parity & benchmark suite for public/vibedos-wasm/vibe-desktop.wasm
// Run: node --experimental-transform-types --test src/nt/desktop/desktopParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDesktopWasmFromBytes, resetDesktopWasmForTest } from './wasmDesktopLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-desktop.wasm');

test('zero imports, hit-test, Z-order raise, rect algebra, icon grid', async () => {
	resetDesktopWasmForTest();
	const exp = await initDesktopWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.desktop_version(), 1);

	const wins = new Int32Array(exp.memory.buffer, exp.desktop_wins_ptr(), 12);
	wins.set([
		101, 0, 0, 200, 200, 1,
		202, 50, 50, 200, 200, 1,
	]);
	exp.desktop_set_win_count(2);
	assert.equal(exp.desktop_hit_test(100, 100), 202);
	assert.equal(exp.desktop_raise_window(101), 1);
	assert.equal(exp.desktop_hit_test(100, 100), 101);

	assert.equal(exp.desktop_rect_union(10, 20, 50, 60, 30, 10, 80, 40), 1);
	const r = new Int32Array(exp.memory.buffer, exp.desktop_out_rect_ptr(), 4);
	assert.deepEqual([...r], [10, 10, 80, 60]);
	assert.equal(exp.desktop_rect_intersect(10, 20, 50, 60, 30, 10, 80, 40), 1);
	assert.deepEqual([...r], [30, 20, 50, 40]);

	const pos = exp.desktop_icon_grid_pos(11, 600, 60);
	assert.equal(pos & 0xffff, 1);
	assert.equal(pos >>> 16, 1);
});

test('microbenchmark: desktop hit_test 16 windows WASM vs JS', async () => {
	const exp = await initDesktopWasmFromBytes(readFileSync(wasmPath));
	const N = 16;
	const wins = new Int32Array(exp.memory.buffer, exp.desktop_wins_ptr(), N * 6);
	const jsWins = [];
	for (let i = 0; i < N; i++) {
		const w = { hwnd: i + 1, x: i * 10, y: i * 10, w: 300, h: 200, visible: 1 };
		jsWins.push(w);
		wins.set([w.hwnd, w.x, w.y, w.w, w.h, w.visible], i * 6);
	}
	exp.desktop_set_win_count(N);
	const ITERS = 200_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.desktop_hit_test(i & 255, (i * 3) & 255);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const px = i & 255, py = (i * 3) & 255;
		let hit = 0;
		for (let k = N - 1; k >= 0; k--) {
			const w = jsWins[k];
			if (w.visible && px >= w.x && py >= w.y && px < w.x + w.w && py < w.y + w.h) { hit = w.hwnd; break; }
		}
		accJ += hit;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench desktop] ${ITERS} hit_tests: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
