// Feature-flagged loader for public/vibedos-wasm/vibe-freecell.wasm.
// Port of Windows XP FreeCell (WINDOWS/system32/freecell.exe) core engine in Rust.
// Flag: localStorage['vibebox.freecellWasm'] (default ON; set to '0' to opt out).

import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const FREECELL_WASM_FLAG = 'vibebox.freecellWasm';
export const DEFAULT_FREECELL_WASM_URL = '/vibedos-wasm/vibe-freecell.wasm';

export const FREECELL_NUM_COLS = 9;
export const FREECELL_MAX_ROWS = 21;
export const FREECELL_BOARD_CELLS = 189;
export const FREECELL_EMPTY = -1;

export interface FreecellWasmExports {
	memory: WebAssembly.Memory;
	freecell_get_version(): number;
	freecell_reset(): void;
	freecell_deal(gameNum: number): void;
	freecell_pick_game_number(seed: number): number;
	freecell_rand(): number;
	freecell_srand(seed: number): void;
	freecell_get_rng_state(): number;
	freecell_get_card(col: number, row: number): number;
	freecell_board_ptr(): number;
	freecell_board_len(): number;
	freecell_find_last(col: number): number;
	freecell_fits_under(top: number, bottom: number): number;
	freecell_calc_max_move(emptyFree: number, emptyCols: number): number;
	freecell_get_max_move(): number;
	freecell_safe_to_move_home(card: number): number;
	freecell_set_mode(mode: number): void;
	freecell_auto_move(): number;
	freecell_movable_count(fromCol: number, toCol: number): number;
	freecell_move_cascade(fromCol: number, toCol: number): number;
	freecell_legal_moves_count(): number;
	freecell_get_cards_left(): number;
	freecell_get_home_rank(suit: number): number;
	freecell_deal_batch(startGame: number, count: number, outChecksum: number): number;
}

export function isFreecellWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(FREECELL_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

let cachedExports: FreecellWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<FreecellWasmExports> | null = null;

export function getFreecellWasmExports(): FreecellWasmExports | null {
	return cachedExports;
}

export async function loadFreecellWasmFromBytes(bytes: BufferSource): Promise<FreecellWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as FreecellWasmExports;
	cachedExports = exports;
	return exports;
}

export function loadFreecellWasm(
	url = DEFAULT_FREECELL_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<FreecellWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<FreecellWasmExports> => {
		const manifest = await loadWasmManifest(resolveUrl);
		const resolved = resolveVersionedWasmUrl(resolveUrl(url), manifest);
		const res = await fetch(resolved);
		if (!res.ok) {
			throw new Error(`Failed to fetch ${resolved}: HTTP ${res.status}`);
		}
		if (!cachedModule) {
			const bytes = await res.arrayBuffer();
			cachedModule = await WebAssembly.compile(bytes);
		}
		const instance = await WebAssembly.instantiate(cachedModule, {});
		const exports = instance.exports as unknown as FreecellWasmExports;
		cachedExports = exports;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) loadPromise = null;
	});
	return pending;
}

export class FreecellWasmEngine {
	readonly exports: FreecellWasmExports;

	constructor(exports: FreecellWasmExports) {
		this.exports = exports;
	}

	reset(): void {
		this.exports.freecell_reset();
	}

	deal(gameNum: number): void {
		this.exports.freecell_deal(gameNum | 0);
	}

	getCard(col: number, row: number): number {
		return this.exports.freecell_get_card(col | 0, row | 0);
	}

	snapshotBoard(): Int32Array {
		const ptr = this.exports.freecell_board_ptr() >>> 0;
		const len = this.exports.freecell_board_len() >>> 0;
		return new Int32Array(this.exports.memory.buffer, ptr, len >>> 2).slice();
	}

	autoMove(): number {
		return this.exports.freecell_auto_move();
	}

	moveCascade(fromCol: number, toCol: number): number {
		return this.exports.freecell_move_cascade(fromCol | 0, toCol | 0);
	}

	legalMovesCount(): number {
		return this.exports.freecell_legal_moves_count();
	}

	getCardsLeft(): number {
		return this.exports.freecell_get_cards_left();
	}
}
