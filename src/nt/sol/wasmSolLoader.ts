// Feature-flagged loader for public/vibedos-wasm/vibe-sol.wasm.
// Port of Windows XP Solitaire (WINDOWS/system32/sol.exe) core engine in Rust.
// Flag: localStorage['vibebox.solWasm'] (default ON; set to '0' to opt out).

import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const SOL_WASM_FLAG = 'vibebox.solWasm';
export const DEFAULT_SOL_WASM_URL = '/vibedos-wasm/vibe-sol.wasm';

export const SOL_SCORE_STANDARD = 0x12e;
export const SOL_SCORE_VEGAS = 0x12f;
export const SOL_SCORE_NONE = 0x130;
export const SOL_CARD_FACE_UP = 0x8000;

export interface SolWasmExports {
	memory: WebAssembly.Memory;
	sol_get_version(): number;
	sol_reset(): void;
	sol_set_options(scoreMode: number, drawCount: number, timed: number): void;
	sol_deal(seed: number): void;
	sol_deck_ptr(): number;
	sol_deck_len(): number;
	sol_get_stock_len(): number;
	sol_get_waste_len(): number;
	sol_get_tableau_len(col: number): number;
	sol_get_tableau_card(col: number, row: number): number;
	sol_get_foundation_len(fIdx: number): number;
	sol_can_stack_tableau(moving: number, target: number, targetEmpty: number): number;
	sol_can_stack_foundation(moving: number, target: number, targetEmpty: number): number;
	sol_calc_win_bonus(timed: number, sec: number): number;
	sol_draw_stock(): number;
	sol_waste_to_foundation(fIdx: number): number;
	sol_waste_to_tableau(tIdx: number): number;
	sol_tableau_to_foundation(src: number, fIdx: number): number;
	sol_tick_timer(): number;
	sol_apply_score_event(event: number): number;
	sol_get_score(): number;
	sol_get_sec(): number;
	sol_get_passes(): number;
	sol_get_rng_state(): number;
	sol_rand(): number;
	sol_is_won(): number;
	sol_deal_batch(startSeed: number, count: number, outChecksum: number): number;
}

export function isSolWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(SOL_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

let cachedExports: SolWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<SolWasmExports> | null = null;

export function getSolWasmExports(): SolWasmExports | null {
	return cachedExports;
}

export async function loadSolWasmFromBytes(bytes: BufferSource): Promise<SolWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as SolWasmExports;
	cachedExports = exports;
	return exports;
}

export function loadSolWasm(
	url = DEFAULT_SOL_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<SolWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<SolWasmExports> => {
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
		const exports = instance.exports as unknown as SolWasmExports;
		cachedExports = exports;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) loadPromise = null;
	});
	return pending;
}

export class SolWasmEngine {
	readonly exports: SolWasmExports;

	constructor(exports: SolWasmExports) {
		this.exports = exports;
	}

	reset(): void {
		this.exports.sol_reset();
	}

	setOptions(scoreMode: number, drawCount: number, timed: boolean): void {
		this.exports.sol_set_options(scoreMode | 0, drawCount | 0, timed ? 1 : 0);
	}

	deal(seed: number): void {
		this.exports.sol_deal(seed >>> 0);
	}

	snapshotDeck(): Uint16Array {
		const ptr = this.exports.sol_deck_ptr() >>> 0;
		const len = this.exports.sol_deck_len() >>> 0;
		return new Uint16Array(this.exports.memory.buffer, ptr, len).slice();
	}

	drawStock(): number {
		return this.exports.sol_draw_stock();
	}

	getScore(): number {
		return this.exports.sol_get_score();
	}

	getSec(): number {
		return this.exports.sol_get_sec();
	}

	isWon(): boolean {
		return this.exports.sol_is_won() !== 0;
	}
}
