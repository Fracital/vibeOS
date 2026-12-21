// Parity & benchmark suite for public/vibedos-wasm/vibe-mshearts.wasm
// Run: node --experimental-transform-types --test src/nt/mshearts/msheartsParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-mshearts.wasm');

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, points, pass direction, trick winner, Moon scoring, legality', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.mshearts_version(), 1);
	assert.equal(exp.mshearts_card_points(36), 13); // Q of Spades
	assert.equal(exp.mshearts_card_points(39), 1);  // 2 of Hearts
	assert.equal(exp.mshearts_card_points(0), 0);   // 2 of Clubs
	assert.deepEqual([0, 1, 2, 3, 4].map(i => exp.mshearts_pass_direction(i)), [0, 1, 2, 3, 0]);
	assert.equal(exp.mshearts_trick_winner(1, 2, 12, 39, 5), 2);
	assert.equal(exp.mshearts_score_round(0, 26, 0, 0) >>> 0, (26) | (0 << 8) | (26 << 16) | (26 << 24));
	assert.equal(exp.mshearts_is_legal_play((1n << 0n) | (1n << 5n), 0, -1, 0, 1), 1);
	assert.equal(exp.mshearts_is_legal_play((1n << 0n) | (1n << 5n), 5, -1, 0, 1), 0);
});

test('microbenchmark: mshearts trick_winner WASM vs JS', async () => {
	const { exp } = await loadWasm();
	const ITERS = 500_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.mshearts_trick_winner(i & 3, i % 52, (i + 7) % 52, (i + 13) % 52, (i + 29) % 52);
	const wasmMs = performance.now() - t0;

	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		const c0 = i % 52, c1 = (i + 7) % 52, c2 = (i + 13) % 52, c3 = (i + 29) % 52;
		const ls = (c0 / 13) | 0;
		let bi = 0, br = c0 % 13;
		if (((c1 / 13) | 0) === ls && c1 % 13 > br) { br = c1 % 13; bi = 1; }
		if (((c2 / 13) | 0) === ls && c2 % 13 > br) { br = c2 % 13; bi = 2; }
		if (((c3 / 13) | 0) === ls && c3 % 13 > br) { br = c3 % 13; bi = 3; }
		accJ += ((i & 3) + bi) & 3;
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench mshearts] ${ITERS} tricks: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
