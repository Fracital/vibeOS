// Byte-for-byte parity & benchmark suite for public/vibedos-wasm/vibe-sol.wasm
// against an independent JavaScript reference derived directly from the disassembled
// Windows XP sol.exe (0x01001471..0x01005186, .data 0x01007034).
//
// Run: node --test src/nt/sol/solParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-sol.wasm');

const DECK_LEN = 52;
const CARD_FACE_UP = 0x8000;
const CARD_ID_MASK = 0x7fff;

// Independent JS reference mirroring sol.exe disassembly.
class SolJsRef {
	constructor() {
		this.deck = new Uint16Array(DECK_LEN);
		this.rng = 1;
	}
	srand(seed) {
		this.rng = seed >>> 0;
	}
	rand() {
		this.rng = (Math.imul(this.rng, 214013) + 2531011) >>> 0;
		return (this.rng >>> 16) & 0x7fff;
	}
	shuffle(seed) {
		this.srand((seed & 0x7fff) >>> 0);
		for (let i = 0; i < DECK_LEN; i++) this.deck[i] = i;
		// Exact 5-pass naive swap shuffle from sol.exe (0x01003dfe..0x01003e69)
		for (let pass = 0; pass < 5; pass++) {
			for (let i = 0; i < DECK_LEN; i++) {
				const j = this.rand() % DECK_LEN;
				const tmp = this.deck[i];
				this.deck[i] = this.deck[j];
				this.deck[j] = tmp;
			}
		}
	}
	canStackTableau(moving, target, targetEmpty) {
		const mr = (moving & CARD_ID_MASK) >> 2;
		if (targetEmpty) return mr === 12;
		if ((target & CARD_FACE_UP) === 0) return false;
		const tr = (target & CARD_ID_MASK) >> 2;
		const ms = moving & 3;
		const ts = target & 3;
		return tr === mr + 1 && (ms === 1 || ms === 2) !== (ts === 1 || ts === 2);
	}
	canStackFoundation(moving, target, targetEmpty) {
		const mr = (moving & CARD_ID_MASK) >> 2;
		if (targetEmpty) return mr === 0;
		const tr = (target & CARD_ID_MASK) >> 2;
		return (moving & 3) === (target & 3) && mr === tr + 1;
	}
	calcWinBonus(timed, sec) {
		if (!timed || sec < 120) return 0;
		return Math.trunc(20000 / (sec >> 2)) * 35;
	}
}

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(mod);
	const inst = await WebAssembly.instantiate(mod, {});
	return { bytes, imports, ex: inst.exports };
}

test('vibe-sol.wasm is standalone with zero host imports', async () => {
	const { bytes, imports, ex } = await loadWasm();
	assert.equal(imports.length, 0, `expected 0 imports, got ${JSON.stringify(imports)}`);
	assert.equal(ex.sol_get_version(), 1);
	assert.equal(ex.sol_deck_len(), DECK_LEN);
	const br = brotliCompressSync(bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } });
	console.log(`vibe-sol.wasm size: raw=${bytes.length} B, brotli-11=${br.length} B`);
});

test('byte-for-byte 5-pass shuffle parity across 256 seeds', async () => {
	const { ex } = await loadWasm();
	const ref = new SolJsRef();
	let matchedBytes = 0;
	let totalBytes = 0;

	for (let s = 0; s < 256; s++) {
		const seed = (s * 131 + 7) & 0x7fff;
		ex.sol_deal(seed);
		ref.shuffle(seed);
		const ptr = ex.sol_deck_ptr() >>> 0;
		const wasmBytes = new Uint8Array(ex.memory.buffer, ptr, DECK_LEN * 2);
		const refBytes = new Uint8Array(ref.deck.buffer, ref.deck.byteOffset, ref.deck.byteLength);
		for (let i = 0; i < wasmBytes.length; i++) {
			totalBytes++;
			if (wasmBytes[i] === refBytes[i]) matchedBytes++;
		}
		assert.deepEqual(Array.from(wasmBytes), Array.from(refBytes), `shuffle mismatch seed=${seed}`);
		assert.equal(ex.sol_get_rng_state() >>> 0, ref.rng >>> 0);
		assert.equal(ex.sol_get_stock_len(), 24);
	}
	assert.equal(matchedBytes, totalBytes);
	console.log(`Parity: ${matchedBytes}/${totalBytes} deck bytes matched (100.00%) across 256 deals`);
});

test('tableau, foundation, and win-bonus rule parity', async () => {
	const { ex } = await loadWasm();
	const ref = new SolJsRef();
	for (let a = 0; a < 52; a++) {
		const ma = a | CARD_FACE_UP;
		assert.equal(ex.sol_can_stack_tableau(ma, 0, 1), ref.canStackTableau(ma, 0, true) ? 1 : 0);
		assert.equal(ex.sol_can_stack_foundation(ma, 0, 1), ref.canStackFoundation(ma, 0, true) ? 1 : 0);
		for (let b = 0; b < 52; b++) {
			const mb = b | CARD_FACE_UP;
			assert.equal(ex.sol_can_stack_tableau(ma, mb, 0), ref.canStackTableau(ma, mb, false) ? 1 : 0);
			assert.equal(ex.sol_can_stack_tableau(ma, b, 0), ref.canStackTableau(ma, b, false) ? 1 : 0);
			assert.equal(ex.sol_can_stack_foundation(ma, mb, 0), ref.canStackFoundation(ma, mb, false) ? 1 : 0);
		}
	}
	for (const sec of [0, 30, 119, 120, 121, 240, 1000, 32766]) {
		assert.equal(ex.sol_calc_win_bonus(1, sec), ref.calcWinBonus(true, sec));
		assert.equal(ex.sol_calc_win_bonus(0, sec), ref.calcWinBonus(false, sec));
	}
});

test('benchmark: vibe-sol.wasm vs JS reference (5-pass shuffle + deal)', async () => {
	const { ex } = await loadWasm();
	const ref = new SolJsRef();
	const count = 15000;

	for (let i = 0; i < 200; i++) {
		ex.sol_deal(i);
		ref.shuffle(i);
	}

	const tJs0 = performance.now();
	let jsSum = 0;
	for (let i = 0; i < count; i++) {
		ref.shuffle(i);
		for (let k = 0; k < DECK_LEN; k++) {
			jsSum = (Math.imul(jsSum, 31) + ref.deck[k] + 1) >>> 0;
		}
	}
	const jsMs = performance.now() - tJs0;

	const tWasm0 = performance.now();
	let wasmSum = 0;
	for (let i = 0; i < count; i++) {
		ex.sol_deal(i);
		const ptr = ex.sol_deck_ptr() >>> 0;
		const view = new Uint16Array(ex.memory.buffer, ptr, DECK_LEN);
		for (let k = 0; k < DECK_LEN; k++) {
			wasmSum = (Math.imul(wasmSum, 31) + view[k] + 1) >>> 0;
		}
	}
	const wasmMs = performance.now() - tWasm0;

	const tBatch0 = performance.now();
	const batchSum = ex.sol_deal_batch(0, count, 0) >>> 0;
	const batchMs = performance.now() - tBatch0;

	assert.equal(wasmSum, jsSum);
	assert.equal(batchSum, jsSum);

	const jsNs = (jsMs * 1e6) / count;
	const wasmNs = (wasmMs * 1e6) / count;
	const batchNs = (batchMs * 1e6) / count;
	console.log(
		`Benchmark (${count} deals): ` +
			`JS=${jsMs.toFixed(2)} ms (${jsNs.toFixed(1)} ns/deal), ` +
			`WASM-per-call=${wasmMs.toFixed(2)} ms (${wasmNs.toFixed(1)} ns/deal, ${(jsMs / wasmMs).toFixed(2)}x), ` +
			`WASM-batch=${batchMs.toFixed(2)} ms (${batchNs.toFixed(1)} ns/deal, ${(jsMs / batchMs).toFixed(2)}x)`,
	);
});
