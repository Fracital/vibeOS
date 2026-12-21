// Byte-for-byte parity & benchmark suite for public/vibedos-wasm/vibe-winmine.wasm
// against an independent JavaScript reference derived directly from the disassembled
// Windows XP winmine.exe (0x01001000..0x01004a56).
//
// Run: node --test src/nt/winmine/winmineParity.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const wasmPath = resolve(repoRoot, 'public', 'vibedos-wasm', 'vibe-winmine.wasm');

const BOARD_STRIDE = 32;
const BOARD_LEN = 0x360;
const STEP_CAP = 100;
const MASK_BOMB = 0x80;
const MASK_VISIT = 0x40;
const MASK_DISPLAY = 0x1f;
const BLK_BOMB_DOWN = 0x0a;
const BLK_WRONG = 0x0b;
const BLK_BOMB_HIT = 0x0c;
const BLK_QUEST = 0x0d;
const BLK_FLAG = 0x0e;
const BLK_BLANK = 0x0f;
const BLK_BORDER = 0x10;
const STATUS_ACTIVE = 0x01;
const STATUS_PAUSED = 0x02;
const STATUS_GAME_OVER = 0x10;

// Independent JS reference implementation mirroring winmine.exe disassembly.
class WinmineJsRef {
	constructor() {
		this.rgBlk = new Uint8Array(BOARD_LEN);
		this.stepX = new Int32Array(STEP_CAP);
		this.stepY = new Int32Array(STEP_CAP);
		this.stepMac = 0;
		this.rng = 1;
		this.gameType = 0;
		this.cfgW = 9;
		this.cfgH = 9;
		this.cfgM = 10;
		this.w = 0;
		this.h = 0;
		this.status = STATUS_GAME_OVER;
		this.buttonCur = 0;
		this.timerRunning = 0;
		this.timerSaved = 0;
		this.markEnabled = 1;
		this.bombLeft = 10;
		this.sec = 0;
		this.boxVisitMac = 71;
		this.boxVisit = 0;
		this.bestTimes = [999, 999, 999];
	}
	srand(seed) {
		this.rng = seed >>> 0;
	}
	rand() {
		this.rng = (Math.imul(this.rng, 214013) + 2531011) >>> 0;
		return (this.rng >>> 16) & 0x7fff;
	}
	rnd(n) {
		return this.rand() % n;
	}
	setDifficulty(type, w, h, m) {
		if (type === 0) {
			this.gameType = 0;
			this.cfgW = 9;
			this.cfgH = 9;
			this.cfgM = 10;
		} else if (type === 1) {
			this.gameType = 1;
			this.cfgW = 16;
			this.cfgH = 16;
			this.cfgM = 40;
		} else if (type === 2) {
			this.gameType = 2;
			this.cfgW = 30;
			this.cfgH = 16;
			this.cfgM = 99;
		} else {
			this.gameType = 3;
			const ch = Math.max(9, Math.min(24, h));
			const cw = Math.max(9, Math.min(30, w));
			const maxM = Math.max(10, Math.min(999, (cw - 1) * (ch - 1)));
			const cm = Math.max(10, Math.min(maxM, m));
			this.cfgW = cw;
			this.cfgH = ch;
			this.cfgM = cm;
		}
	}
	clearField() {
		this.rgBlk.fill(BLK_BLANK);
		for (let x = 0; x < this.w + 2; x++) {
			this.rgBlk[x] = BLK_BORDER;
			this.rgBlk[(this.h + 1) * BOARD_STRIDE + x] = BLK_BORDER;
		}
		for (let y = 0; y < this.h + 2; y++) {
			this.rgBlk[y * BOARD_STRIDE] = BLK_BORDER;
			this.rgBlk[y * BOARD_STRIDE + this.w + 1] = BLK_BORDER;
		}
	}
	startGame() {
		this.timerRunning = 0;
		this.w = this.cfgW;
		this.h = this.cfgH;
		this.clearField();
		this.buttonCur = 0;
		let left = this.cfgM;
		while (left > 0) {
			const x = this.rnd(this.w) + 1;
			const y = this.rnd(this.h) + 1;
			const idx = y * BOARD_STRIDE + x;
			if ((this.rgBlk[idx] & MASK_BOMB) === 0) {
				this.rgBlk[idx] |= MASK_BOMB;
				left--;
			}
		}
		this.sec = 0;
		this.bombLeft = this.cfgM;
		this.boxVisit = 0;
		this.boxVisitMac = this.w * this.h - this.cfgM;
		this.status = STATUS_ACTIVE;
	}
	countBombs(x, y) {
		let c = 0;
		for (let yy = y - 1; yy <= y + 1; yy++) {
			const row = yy * BOARD_STRIDE;
			for (let xx = x - 1; xx <= x + 1; xx++) {
				if (this.rgBlk[row + xx] & MASK_BOMB) c++;
			}
		}
		return c;
	}
	countFlags(x, y) {
		let c = 0;
		for (let yy = y - 1; yy <= y + 1; yy++) {
			const row = yy * BOARD_STRIDE;
			for (let xx = x - 1; xx <= x + 1; xx++) {
				if ((this.rgBlk[row + xx] & MASK_DISPLAY) === BLK_FLAG) c++;
			}
		}
		return c;
	}
	stepBox(x, y) {
		const idx = y * BOARD_STRIDE + x;
		const cell = this.rgBlk[idx];
		if (cell & MASK_VISIT) return;
		const d = cell & MASK_DISPLAY;
		if (d === BLK_BORDER || d === BLK_FLAG) return;
		this.boxVisit++;
		const b = this.countBombs(x, y);
		this.rgBlk[idx] = MASK_VISIT | b;
		if (b === 0) {
			this.stepX[this.stepMac] = x;
			this.stepY[this.stepMac] = y;
			this.stepMac++;
			if (this.stepMac === STEP_CAP) this.stepMac = 0;
		}
	}
	stepSquare(x, y) {
		let cur = 1;
		this.stepMac = 1;
		this.stepX[0] = x;
		this.stepY[0] = y;
		this.stepBox(x, y);
		while (cur !== this.stepMac) {
			const px = this.stepX[cur];
			const py = this.stepY[cur];
			this.stepBox(px - 1, py - 1);
			this.stepBox(px, py - 1);
			this.stepBox(px + 1, py - 1);
			this.stepBox(px - 1, py);
			this.stepBox(px + 1, py);
			this.stepBox(px - 1, py + 1);
			this.stepBox(px, py + 1);
			this.stepBox(px + 1, py + 1);
			cur++;
			if (cur === STEP_CAP) cur = 0;
		}
	}
	showBombs(blk) {
		for (let y = 1; y <= this.h; y++) {
			const row = y * BOARD_STRIDE;
			for (let x = 1; x <= this.w; x++) {
				const idx = row + x;
				const c = this.rgBlk[idx];
				if (c & MASK_VISIT) continue;
				const d = c & MASK_DISPLAY;
				if (c & MASK_BOMB) {
					if (d !== BLK_FLAG) this.rgBlk[idx] = (c & 0xe0) | blk;
				} else if (d === BLK_FLAG) {
					this.rgBlk[idx] = (c & 0xe0) | BLK_WRONG;
				}
			}
		}
	}
	gameOver(win) {
		this.timerRunning = 0;
		this.buttonCur = win ? 3 : 2;
		this.showBombs(win ? BLK_FLAG : BLK_BOMB_DOWN);
		if (win) this.bombLeft = 0;
		this.status = STATUS_GAME_OVER;
		if (win && this.gameType >= 0 && this.gameType <= 2 && this.sec < this.bestTimes[this.gameType]) {
			this.bestTimes[this.gameType] = this.sec;
		}
	}
	doClick(x, y) {
		if (x <= 0 || y <= 0 || x > this.w || y > this.h || !(this.status & STATUS_ACTIVE)) return this.status;
		if (this.boxVisit === 0 && this.sec === 0) {
			this.sec = 1;
			this.timerRunning = 1;
		}
		const idx = y * BOARD_STRIDE + x;
		const cell = this.rgBlk[idx];
		if (cell & MASK_VISIT || (cell & MASK_DISPLAY) === BLK_FLAG) return this.status;
		if (cell & MASK_BOMB) {
			if (this.boxVisit === 0) {
				let found = false;
				for (let ny = 1; ny < this.h && !found; ny++) {
					for (let nx = 1; nx < this.w; nx++) {
						const nidx = ny * BOARD_STRIDE + nx;
						if ((this.rgBlk[nidx] & MASK_BOMB) === 0) {
							this.rgBlk[idx] = BLK_BLANK;
							this.rgBlk[nidx] |= MASK_BOMB;
							found = true;
							break;
						}
					}
				}
				if (found) this.stepSquare(x, y);
				return this.status;
			}
			this.rgBlk[idx] = (cell & 0xe0) | MASK_VISIT | BLK_BOMB_HIT;
			this.gameOver(false);
			return this.status;
		}
		this.stepSquare(x, y);
		if (this.boxVisit === this.boxVisitMac) this.gameOver(true);
		return this.status;
	}
	stepButtons(x, y) {
		if (x <= 0 || y <= 0 || x > this.w || y > this.h || !(this.status & STATUS_ACTIVE)) return this.status;
		const cell = this.rgBlk[y * BOARD_STRIDE + x];
		if (!(cell & MASK_VISIT)) return this.status;
		if ((cell & MASK_DISPLAY) !== this.countFlags(x, y)) return this.status;
		let hit = false;
		for (let yy = y - 1; yy <= y + 1; yy++) {
			for (let xx = x - 1; xx <= x + 1; xx++) {
				const idx = yy * BOARD_STRIDE + xx;
				const c = this.rgBlk[idx];
				if ((c & MASK_DISPLAY) !== BLK_FLAG && c & MASK_BOMB) {
					hit = true;
					this.rgBlk[idx] = (c & 0xe0) | MASK_VISIT | BLK_BOMB_HIT;
				} else {
					this.stepSquare(xx, yy);
				}
			}
		}
		if (hit) this.gameOver(false);
		else if (this.boxVisit === this.boxVisitMac) this.gameOver(true);
		return this.status;
	}
	makeGuess(x, y) {
		if (x <= 0 || y <= 0 || x > this.w || y > this.h || !(this.status & STATUS_ACTIVE)) return this.status;
		const idx = y * BOARD_STRIDE + x;
		const cell = this.rgBlk[idx];
		if (cell & MASK_VISIT) return this.status;
		const d = cell & MASK_DISPLAY;
		let nd;
		if (d === BLK_FLAG) {
			this.bombLeft++;
			nd = this.markEnabled ? BLK_QUEST : BLK_BLANK;
		} else if (d === BLK_QUEST) {
			nd = BLK_BLANK;
		} else {
			this.bombLeft--;
			nd = BLK_FLAG;
		}
		this.rgBlk[idx] = (cell & 0xe0) | nd;
		if (nd === BLK_FLAG && this.boxVisit === this.boxVisitMac) this.gameOver(true);
		return this.status;
	}
	doTimer() {
		if (this.timerRunning && this.sec < 999) this.sec++;
		return this.sec;
	}
}

async function loadWasm() {
	const bytes = readFileSync(wasmPath);
	const mod = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(mod);
	const inst = await WebAssembly.instantiate(mod, {});
	return { bytes, mod, imports, ex: inst.exports };
}

test('vibe-winmine.wasm is standalone with zero host imports', async () => {
	const { bytes, imports, ex } = await loadWasm();
	assert.equal(imports.length, 0, `expected 0 imports, got ${JSON.stringify(imports)}`);
	assert.equal(ex.winmine_get_version(), 1);
	assert.equal(ex.winmine_board_len(), BOARD_LEN);
	const br = brotliCompressSync(bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } });
	console.log(`vibe-winmine.wasm size: raw=${bytes.length} B, brotli-11=${br.length} B`);
});

test('vibe-winmine.wasm matches MSVC CRT rand()/srand() and winmine Rnd() sequence', async () => {
	const { ex } = await loadWasm();
	const ref = new WinmineJsRef();
	for (const seed of [0, 1, 42, 12345, 0xffff, 0xdeadbeef]) {
		ex.winmine_reset(seed >>> 0);
		ref.srand(seed >>> 0);
		for (let i = 0; i < 64; i++) {
			assert.equal(ex.winmine_rand(), ref.rand());
			assert.equal(ex.winmine_get_rng_state() >>> 0, ref.rng >>> 0);
		}
		assert.equal(ex.winmine_rnd(30), ref.rnd(30));
		assert.equal(ex.winmine_rnd(16), ref.rnd(16));
	}
});

test('byte-for-byte rgBlk board parity across 120 random games (Beginner/Intermediate/Expert/Custom)', async () => {
	const { ex } = await loadWasm();
	const ref = new WinmineJsRef();
	const configs = [
		[0, 9, 9, 10],
		[1, 16, 16, 40],
		[2, 30, 16, 99],
		[3, 12, 14, 33],
		[3, 30, 24, 999], // clamped to 667
		[3, 2, 100, 1], // clamped to 9x24/10
	];
	let matchedBytes = 0;
	let totalBytes = 0;
	let movesExecuted = 0;

	for (let ci = 0; ci < configs.length; ci++) {
		const [type, w, h, m] = configs[ci];
		for (let trial = 0; trial < 20; trial++) {
			const seed = ((ci * 9973 + trial * 131 + 17) & 0xffff) >>> 0;
			ex.winmine_reset(seed);
			ref.srand(seed);
			ex.winmine_set_difficulty(type, w, h, m);
			ref.setDifficulty(type, w, h, m);
			ex.winmine_set_mark_enabled(trial % 2);
			ref.markEnabled = trial % 2;
			ex.winmine_start_game();
			ref.startGame();

			const boardPtr = ex.winmine_board_ptr() >>> 0;
			const wasmMem = new Uint8Array(ex.memory.buffer, boardPtr, BOARD_LEN);
			assert.deepEqual(Array.from(wasmMem), Array.from(ref.rgBlk), `init board mismatch ci=${ci} trial=${trial}`);

			// Deterministic pseudo-random move driver (clicks, right-clicks, chords, ticks)
			let moveRng = seed ^ 0x5a5a;
			const nextMove = () => {
				moveRng = (Math.imul(moveRng, 1664525) + 1013904223) >>> 0;
				return moveRng;
			};

			for (let step = 0; step < 80; step++) {
				const r = nextMove();
				const op = r & 3;
				const mx = ((r >>> 4) % ref.w) + 1;
				const my = ((r >>> 12) % ref.h) + 1;
				if (op === 0) {
					assert.equal(ex.winmine_click(mx, my), ref.doClick(mx, my));
				} else if (op === 1) {
					assert.equal(ex.winmine_right_click(mx, my), ref.makeGuess(mx, my));
				} else if (op === 2) {
					assert.equal(ex.winmine_chord(mx, my), ref.stepButtons(mx, my));
				} else {
					assert.equal(ex.winmine_tick_timer(), ref.doTimer());
				}
				movesExecuted++;
				assert.equal(ex.winmine_get_status(), ref.status);
				assert.equal(ex.winmine_get_button_cur(), ref.buttonCur);
				assert.equal(ex.winmine_get_bombs_left(), ref.bombLeft);
				assert.equal(ex.winmine_get_sec(), ref.sec);
				assert.equal(ex.winmine_get_box_visit(), ref.boxVisit);
				assert.equal(ex.winmine_get_box_visit_mac(), ref.boxVisitMac);
				assert.equal(ex.winmine_get_rng_state() >>> 0, ref.rng >>> 0);
			}

			for (let i = 0; i < BOARD_LEN; i++) {
				totalBytes++;
				if (wasmMem[i] === ref.rgBlk[i]) matchedBytes++;
			}
			assert.deepEqual(Array.from(wasmMem), Array.from(ref.rgBlk), `final board mismatch ci=${ci} trial=${trial}`);
		}
	}
	assert.equal(matchedBytes, totalBytes);
	console.log(`Parity: ${matchedBytes}/${totalBytes} rgBlk bytes matched (100.00%) across 120 games / ${movesExecuted} moves`);
});

test('benchmark: vibe-winmine.wasm vs JS reference (Expert board generation + flood-fill clicks)', async () => {
	const { ex } = await loadWasm();
	const ref = new WinmineJsRef();
	const games = 2000;
	const clicksPerGame = 16;

	// Warmup
	for (let g = 0; g < 100; g++) {
		ex.winmine_set_difficulty(2, 30, 16, 99);
		ex.winmine_start_game_seeded(g + 1);
		ex.winmine_click(15, 8);
		ref.setDifficulty(2, 30, 16, 99);
		ref.srand(g + 1);
		ref.startGame();
		ref.doClick(15, 8);
	}

	const tJs0 = performance.now();
	for (let g = 0; g < games; g++) {
		ref.setDifficulty(2, 30, 16, 99);
		ref.srand((g + 1) & 0xffff);
		ref.startGame();
		for (let c = 0; c < clicksPerGame; c++) {
			ref.doClick(((c * 7) % 30) + 1, ((c * 5) % 16) + 1);
		}
	}
	const jsMs = performance.now() - tJs0;

	const tWasm0 = performance.now();
	for (let g = 0; g < games; g++) {
		ex.winmine_set_difficulty(2, 30, 16, 99);
		ex.winmine_start_game_seeded((g + 1) & 0xffff);
		for (let c = 0; c < clicksPerGame; c++) {
			ex.winmine_click(((c * 7) % 30) + 1, ((c * 5) % 16) + 1);
		}
	}
	const wasmMs = performance.now() - tWasm0;

	// Batch benchmark via winmine_play_sequence (eliminates per-click JS<->WASM boundary crossing)
	const movesPtr = ex.winmine_board_ptr() + 1024;
	const movesBuf = new Int32Array(ex.memory.buffer, movesPtr, clicksPerGame * 3);
	for (let c = 0; c < clicksPerGame; c++) {
		movesBuf[c * 3] = 0; // OP_CLICK
		movesBuf[c * 3 + 1] = ((c * 7) % 30) + 1;
		movesBuf[c * 3 + 2] = ((c * 5) % 16) + 1;
	}
	const tBatch0 = performance.now();
	for (let g = 0; g < games; g++) {
		ex.winmine_set_difficulty(2, 30, 16, 99);
		ex.winmine_start_game_seeded((g + 1) & 0xffff);
		ex.winmine_play_sequence(movesPtr, clicksPerGame);
	}
	const batchMs = performance.now() - tBatch0;

	const jsNs = (jsMs * 1e6) / (games * clicksPerGame);
	const wasmNs = (wasmMs * 1e6) / (games * clicksPerGame);
	const batchNs = (batchMs * 1e6) / (games * clicksPerGame);
	console.log(
		`Benchmark (${games} Expert games x ${clicksPerGame} clicks): ` +
			`JS=${jsMs.toFixed(2)} ms (${jsNs.toFixed(1)} ns/click), ` +
			`WASM-per-call=${wasmMs.toFixed(2)} ms (${wasmNs.toFixed(1)} ns/click, ${(jsMs / wasmMs).toFixed(2)}x), ` +
			`WASM-batch=${batchMs.toFixed(2)} ms (${batchNs.toFixed(1)} ns/click, ${(jsMs / batchMs).toFixed(2)}x)`,
	);
	assert.ok(wasmMs > 0 && jsMs > 0 && batchMs > 0);
});
