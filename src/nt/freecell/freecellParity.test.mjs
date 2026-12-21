// Byte-for-byte parity & benchmark suite for public/vibedos-wasm/vibe-freecell.wasm
// against an independent JavaScript reference derived directly from the disassembled
// Windows XP freecell.exe (0x01003153..0x01004331).
//
// Run: node --test src/nt/freecell/freecellParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-freecell.wasm');

const NUM_COLS = 9;
const MAX_ROWS = 21;
const BOARD_CELLS = NUM_COLS * MAX_ROWS;
const EMPTY = -1;

// Independent JS reference mirroring freecell.exe disassembly.
class FreecellJsRef {
	constructor() {
		this.cards = new Int32Array(BOARD_CELLS).fill(EMPTY);
		this.homeSlot = new Int32Array(4).fill(EMPTY);
		this.homeRank = new Int32Array(4).fill(EMPTY);
		this.cardsLeft = 52;
		this.rng = 1;
	}
	srand(seed) {
		this.rng = seed >>> 0;
	}
	rand() {
		this.rng = (Math.imul(this.rng, 214013) + 2531011) >>> 0;
		return (this.rng >>> 16) & 0x7fff;
	}
	pickGameNumber(seed) {
		this.srand(seed);
		this.rand();
		this.rand();
		for (;;) {
			const v = this.rand() >>> 0;
			if (v >= 1 && v <= 1000000) return v | 0;
		}
	}
	deal(gameNum) {
		this.cards.fill(EMPTY);
		this.homeSlot.fill(EMPTY);
		this.homeRank.fill(EMPTY);
		this.cardsLeft = 52;
		const deck = new Int32Array(52);
		for (let i = 0; i < 52; i++) deck[i] = i;

		if (gameNum === -1) {
			let eax = 0;
			let colBase = 1 * MAX_ROWS;
			for (let row = 0; row < 7; row++) {
				let pos = colBase;
				for (let c = 0; c < 4; c++) {
					this.cards[pos] = eax++;
					pos += MAX_ROWS;
				}
				eax += 4;
				colBase += 1;
			}
			let colBase2 = 5 * MAX_ROWS;
			for (let row = 0; row < 6; row++) {
				eax -= 12;
				let pos = colBase2;
				for (let c = 0; c < 4; c++) {
					this.cards[pos] = eax++;
					pos += MAX_ROWS;
				}
				colBase2 += 1;
			}
			return;
		}

		if (gameNum === -2) {
			let ecx = 3;
			for (let col = 1; col <= 4; col++) {
				this.cards[col * MAX_ROWS] = ecx--;
			}
			let val = 51;
			for (let row = 1; row <= 6; row++) {
				for (let col = 1; col <= 4; col++) {
					this.cards[col * MAX_ROWS + row] = val--;
				}
			}
			for (let row = 0; row < 6; row++) {
				for (let col = 5; col <= 8; col++) {
					this.cards[col * MAX_ROWS + row] = val--;
				}
			}
			return;
		}

		this.srand(gameNum >>> 0);
		let wLeft = 52;
		for (let i = 0; i < 52; i++) {
			const r = this.rand() >>> 0;
			const j = r % wLeft;
			const col = (i & 7) + 1;
			const row = i >>> 3;
			this.cards[col * MAX_ROWS + row] = deck[j];
			wLeft--;
			deck[j] = deck[wLeft];
		}
	}
	fitsUnder(top, bottom) {
		if (top < 0 || bottom < 0) return false;
		const tr = Math.trunc(top / 4);
		const ts = top % 4;
		const br = Math.trunc(bottom / 4);
		const bs = bottom % 4;
		if (br - tr !== 1) return false;
		const tred = ts === 1 || ts === 2;
		const bred = bs === 1 || bs === 2;
		return tred !== bred;
	}
	calcMaxMove(emptyFree, emptyCols) {
		if (emptyCols <= 0) return emptyFree + 1;
		return this.calcMaxMove(emptyFree, emptyCols - 1) + emptyFree + 1;
	}
}

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(mod);
	const inst = await WebAssembly.instantiate(mod, {});
	return { bytes, imports, ex: inst.exports };
}

test('vibe-freecell.wasm is standalone with zero host imports', async () => {
	const { bytes, imports, ex } = await loadWasm();
	assert.equal(imports.length, 0, `expected 0 imports, got ${JSON.stringify(imports)}`);
	assert.equal(ex.freecell_get_version(), 1);
	assert.equal(ex.freecell_board_len(), BOARD_CELLS * 4);
	const br = brotliCompressSync(bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } });
	console.log(`vibe-freecell.wasm size: raw=${bytes.length} B, brotli-11=${br.length} B`);
});

test('vibe-freecell.wasm matches MSVC CRT rand()/srand() and pickGameNumber()', async () => {
	const { ex } = await loadWasm();
	const ref = new FreecellJsRef();
	for (const seed of [0, 1, 42, 617, 11982, 32000, 0xdeadbeef]) {
		ex.freecell_srand(seed >>> 0);
		ref.srand(seed >>> 0);
		for (let i = 0; i < 64; i++) {
			assert.equal(ex.freecell_rand(), ref.rand());
			assert.equal(ex.freecell_get_rng_state() >>> 0, ref.rng >>> 0);
		}
		assert.equal(ex.freecell_pick_game_number(seed >>> 0), ref.pickGameNumber(seed >>> 0));
	}
});

test('byte-for-byte deal parity across 200 games (including -1, -2, #1, #617, #11982, #32000)', async () => {
	const { ex } = await loadWasm();
	const ref = new FreecellJsRef();
	const games = [-1, -2, 1, 617, 11982, 32000, 1000000];
	for (let g = 2; g < 195; g++) games.push(g);

	let matchedBytes = 0;
	let totalBytes = 0;

	for (const gn of games) {
		ex.freecell_deal(gn);
		ref.deal(gn);
		const ptr = ex.freecell_board_ptr() >>> 0;
		const len = ex.freecell_board_len() >>> 0;
		const wasmBytes = new Uint8Array(ex.memory.buffer, ptr, len);
		const refBytes = new Uint8Array(ref.cards.buffer, ref.cards.byteOffset, ref.cards.byteLength);
		for (let i = 0; i < len; i++) {
			totalBytes++;
			if (wasmBytes[i] === refBytes[i]) matchedBytes++;
		}
		assert.deepEqual(Array.from(wasmBytes), Array.from(refBytes), `deal mismatch for game #${gn}`);
	}
	assert.equal(matchedBytes, totalBytes);
	console.log(`Parity: ${matchedBytes}/${totalBytes} board bytes matched (100.00%) across ${games.length} deals`);
});

test('fitsUnder and XP linear supermove formula parity', async () => {
	const { ex } = await loadWasm();
	const ref = new FreecellJsRef();
	for (let a = 0; a < 52; a++) {
		for (let b = 0; b < 52; b++) {
			assert.equal(ex.freecell_fits_under(a, b), ref.fitsUnder(a, b) ? 1 : 0);
		}
	}
	for (let f = 0; f <= 4; f++) {
		for (let c = 0; c <= 8; c++) {
			assert.equal(ex.freecell_calc_max_move(f, c), ref.calcMaxMove(f, c));
		}
	}
});

test('benchmark: vibe-freecell.wasm vs JS reference (deal + checksum)', async () => {
	const { ex } = await loadWasm();
	const ref = new FreecellJsRef();
	const count = 20000;

	// Warmup
	for (let i = 1; i <= 200; i++) {
		ex.freecell_deal(i);
		ref.deal(i);
	}

	const tJs0 = performance.now();
	let jsSum = 0;
	for (let i = 0; i < count; i++) {
		ref.deal(1 + i);
		for (let k = 0; k < BOARD_CELLS; k++) {
			const c = ref.cards[k];
			if (c >= 0) jsSum = (Math.imul(jsSum, 31) + c + 1) >>> 0;
		}
	}
	const jsMs = performance.now() - tJs0;

	const tWasm0 = performance.now();
	let wasmSum = 0;
	for (let i = 0; i < count; i++) {
		ex.freecell_deal(1 + i);
		const ptr = ex.freecell_board_ptr() >>> 0;
		const view = new Int32Array(ex.memory.buffer, ptr, BOARD_CELLS);
		for (let k = 0; k < BOARD_CELLS; k++) {
			const c = view[k];
			if (c >= 0) wasmSum = (Math.imul(wasmSum, 31) + c + 1) >>> 0;
		}
	}
	const wasmMs = performance.now() - tWasm0;

	const tBatch0 = performance.now();
	const batchSum = ex.freecell_deal_batch(1, count, 0) >>> 0;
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
