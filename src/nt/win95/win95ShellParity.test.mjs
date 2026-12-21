// Parity, loader & benchmark suite for public/vibedos-wasm/vibe-win95-shell.wasm
// Run: node --experimental-transform-types --test src/nt/win95/win95ShellParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_WIN95_SHELL_WASM_URL,
	WIN95_SHELL_WASM_FLAG,
	initWin95ShellWasmFromBytes,
	isWin95ShellWasmEnabled,
	resetWin95ShellWasmForTest,
} from './wasmWin95ShellLoader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-win95-shell.wasm');

test('zero imports, .LNK header parser, taskbar state machine, and 3D bevel renderer', async () => {
	resetWin95ShellWasmForTest();
	assert.equal(WIN95_SHELL_WASM_FLAG, 'vibebox.win95ShellWasm');
	assert.equal(DEFAULT_WIN95_SHELL_WASM_URL, '/vibedos-wasm/vibe-win95-shell.wasm');
	assert.equal(isWin95ShellWasmEnabled(), true);

	const exp = await initWin95ShellWasmFromBytes(readFileSync(wasmPath));
	assert.equal(exp.win95_version(), 1);

	const lnk = new Uint8Array(76);
	lnk[0] = 0x4c;
	lnk.set([0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46], 4);
	lnk[20] = 0x03;
	lnk[60] = 1;
	new Uint8Array(exp.memory.buffer, exp.win95_in_ptr(), lnk.length).set(lnk);
	assert.equal(exp.win95_parse_lnk_header(lnk.length), 1);
	const ldv = new DataView(exp.memory.buffer, exp.win95_lnk_ptr(), 28);
	assert.equal(ldv.getUint32(4, true), 3);
	assert.equal(ldv.getUint32(20, true), 1);

	exp.win95_taskbar_reset();
	assert.equal(exp.win95_toggle_start_menu(), 1);
	assert.equal(exp.win95_toggle_start_menu(), 0);
	assert.equal(exp.win95_task_add(10), 1);
	assert.equal(exp.win95_task_add(20), 1);
	assert.equal(exp.win95_task_active(), 20);
	assert.equal(exp.win95_task_remove(20), 1);
	assert.equal(exp.win95_task_active(), 10);

	assert.equal(exp.win95_render_bevel_rect(120, 28, 0), 120 * 28);
	const px = new Uint32Array(exp.memory.buffer, exp.win95_chrome_ptr(), 120 * 28);
	assert.equal(px[0] >>> 0, 0xffffffff);
	assert.equal(px[27 * 120 + 119] >>> 0, 0xff000000);
});

test('microbenchmark: win95_render_bevel_rect 120x28 WASM vs JS', async () => {
	const exp = await initWin95ShellWasmFromBytes(readFileSync(wasmPath));
	const ITERS = 2_000;
	const W = 120, H = 28;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.win95_render_bevel_rect(W, H, i & 1);
	const wasmMs = performance.now() - t0;

	const buf = new Uint32Array(W * H);
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const s = i & 1;
		const hiO = s ? 0xff808080 : 0xffffffff;
		const hiI = s ? 0xff000000 : 0xffdfdfdf;
		const loO = s ? 0xffffffff : 0xff000000;
		const loI = s ? 0xffdfdfdf : 0xff808080;
		for (let y = 0; y < H; y++) {
			const row = y * W;
			for (let x = 0; x < W; x++) {
				let px = 0xffc0c0c0;
				if (y === 0 || x === 0) px = hiO;
				else if (y + 1 === H || x + 1 === W) px = loO;
				else if (y === 1 || x === 1) px = hiI;
				else if (y + 2 === H || x + 2 === W) px = loI;
				buf[row + x] = px;
			}
		}
		accJ += W * H;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench win95-shell] ${ITERS}x(120x28) bevel: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
