// Parity & benchmark suite for public/vibedos-wasm/vibe-osk.wasm
// Run: node --experimental-transform-types --test src/nt/osk/oskParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-osk.wasm');
const decoder = new TextDecoder();

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	assert.equal(WebAssembly.Module.imports(mod).length, 0);
	const inst = await WebAssembly.instantiate(mod, {});
	return { exp: inst.exports };
}

test('zero imports, modifiers, SendKeys tokens, and dwell timer', async () => {
	const { exp } = await loadWasm();
	assert.equal(exp.osk_version(), 1);
	exp.osk_reset();
	assert.equal(exp.osk_is_uppercase(), 0);
	exp.osk_toggle_mod(1); // SHIFT
	assert.equal(exp.osk_is_uppercase(), 1);
	exp.osk_toggle_mod(16); // CAPSLOCK
	assert.equal(exp.osk_is_uppercase(), 0);
	exp.osk_consume_latched();
	assert.equal(exp.osk_is_uppercase(), 1);

	for (const [vk, expected] of [
		[0x08, '{BS}'],
		[0x09, '{TAB}'],
		[0x0d, '{enter}'],
		[0x14, '{caplock}'],
		[0x24, '{HOME}'],
		[0x25, '{LEFT}'],
		[0x27, '{RIGHT}'],
		[0x2e, '{DEL}'],
		[0x90, '{NUMLOCK}'],
	]) {
		const n = exp.osk_vk_to_sendkeys(vk);
		const got = decoder.decode(new Uint8Array(exp.memory.buffer, exp.osk_out_ptr(), n));
		assert.equal(got, expected);
	}

	exp.osk_set_dwell_ms(500);
	assert.equal(exp.osk_dwell_tick(0x41, 300), 0);
	assert.equal(exp.osk_dwell_tick(0x41, 300), 0); // first tick resets? wait test logic:
	// First tick sets dwell_key=0x41 elapsed=0; second tick elapsed=300; third tick elapsed=550 >= 500 -> fire
	assert.equal(exp.osk_dwell_tick(0x41, 250), 0x41);
});

test('microbenchmark: osk dwell_tick state machine WASM vs JS', async () => {
	const { exp } = await loadWasm();
	exp.osk_reset();
	exp.osk_set_dwell_ms(500);
	const ITERS = 500_000;
	const t0 = performance.now();
	let accW = 0;
	for (let i = 0; i < ITERS; i++) accW += exp.osk_dwell_tick(0x41, 100);
	const wasmMs = performance.now() - t0;

	let key = 0, elapsed = 0;
	const t1 = performance.now();
	let accJ = 0;
	for (let i = 0; i < ITERS; i++) {
		if (key !== 0x41) { key = 0x41; elapsed = 0; }
		else { elapsed += 100; if (elapsed >= 500) { elapsed = 0; accJ += 0x41; } }
	}
	const jsMs = performance.now() - t1;
	assert.equal(accW, accJ);
	console.log(`[bench osk] ${ITERS} ticks: WASM ${wasmMs.toFixed(2)} ms vs JS ${jsMs.toFixed(2)} ms (${(jsMs / wasmMs).toFixed(2)}x)`);
});
