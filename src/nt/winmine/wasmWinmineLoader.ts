// Feature-flagged loader for public/vibedos-wasm/vibe-winmine.wasm.
// Port of Windows XP Minesweeper (WINDOWS/system32/winmine.exe) core engine in Rust.
// Flag: localStorage['vibebox.winmineWasm'] (default ON; set to '0' to opt out).

import { loadWasmManifest, resolveVersionedWasmUrl } from '../x86hle/wasmManifest';

export const WINMINE_WASM_FLAG = 'vibebox.winmineWasm';
export const DEFAULT_WINMINE_WASM_URL = '/vibedos-wasm/vibe-winmine.wasm';

export const WINMINE_BOARD_STRIDE = 32;
export const WINMINE_BOARD_ROWS = 27;
export const WINMINE_BOARD_LEN = 0x360;

export const WINMINE_MASK_BOMB = 0x80;
export const WINMINE_MASK_VISIT = 0x40;
export const WINMINE_MASK_DISPLAY = 0x1f;

export const WINMINE_BLK_QUEST_DOWN = 0x09;
export const WINMINE_BLK_BOMB_DOWN = 0x0a;
export const WINMINE_BLK_WRONG = 0x0b;
export const WINMINE_BLK_BOMB_HIT = 0x0c;
export const WINMINE_BLK_QUEST = 0x0d;
export const WINMINE_BLK_FLAG = 0x0e;
export const WINMINE_BLK_BLANK = 0x0f;
export const WINMINE_BLK_BORDER = 0x10;

export const WINMINE_STATUS_ACTIVE = 0x01;
export const WINMINE_STATUS_PAUSED = 0x02;
export const WINMINE_STATUS_GAME_OVER = 0x10;

export const WINMINE_BUTTON_HAPPY = 0;
export const WINMINE_BUTTON_OOH = 1;
export const WINMINE_BUTTON_LOSE = 2;
export const WINMINE_BUTTON_WIN = 3;

export const WINMINE_GAME_BEGINNER = 0;
export const WINMINE_GAME_INTERMEDIATE = 1;
export const WINMINE_GAME_EXPERT = 2;
export const WINMINE_GAME_CUSTOM = 3;

export interface WinmineWasmExports {
	memory: WebAssembly.Memory;
	winmine_get_version(): number;
	winmine_reset(seed: number): void;
	winmine_set_difficulty(gameType: number, width: number, height: number, mines: number): void;
	winmine_set_mark_enabled(enabled: number): void;
	winmine_start_game(): void;
	winmine_start_game_seeded(seed: number): void;
	winmine_click(x: number, y: number): number;
	winmine_chord(x: number, y: number): number;
	winmine_right_click(x: number, y: number): number;
	winmine_tick_timer(): number;
	winmine_pause(): void;
	winmine_resume(): void;
	winmine_count_bombs(x: number, y: number): number;
	winmine_count_flags(x: number, y: number): number;
	winmine_get_cell(x: number, y: number): number;
	winmine_board_ptr(): number;
	winmine_board_len(): number;
	winmine_get_width(): number;
	winmine_get_height(): number;
	winmine_get_mines(): number;
	winmine_get_bombs_left(): number;
	winmine_get_status(): number;
	winmine_get_button_cur(): number;
	winmine_get_sec(): number;
	winmine_get_box_visit(): number;
	winmine_get_box_visit_mac(): number;
	winmine_get_best_time(gameType: number): number;
	winmine_get_rng_state(): number;
	winmine_set_rng_state(state: number): void;
	winmine_rand(): number;
	winmine_rnd(n: number): number;
	winmine_play_sequence(movesPtr: number, moveCount: number): number;
}

export function isWinmineWasmEnabled(): boolean {
	try {
		return typeof localStorage === 'undefined' || localStorage.getItem(WINMINE_WASM_FLAG) !== '0';
	} catch {
		return true;
	}
}

let cachedExports: WinmineWasmExports | null = null;
let cachedModule: WebAssembly.Module | null = null;
let loadPromise: Promise<WinmineWasmExports> | null = null;

export function getWinmineWasmExports(): WinmineWasmExports | null {
	return cachedExports;
}

export async function loadWinmineWasmFromBytes(bytes: BufferSource): Promise<WinmineWasmExports> {
	if (!cachedModule) {
		cachedModule = await WebAssembly.compile(bytes);
	}
	const instance = await WebAssembly.instantiate(cachedModule, {});
	const exports = instance.exports as unknown as WinmineWasmExports;
	cachedExports = exports;
	return exports;
}

export function loadWinmineWasm(
	url = DEFAULT_WINMINE_WASM_URL,
	resolveUrl: (path: string) => string = (p) => p,
): Promise<WinmineWasmExports> {
	if (cachedExports) return Promise.resolve(cachedExports);
	if (loadPromise) return loadPromise;

	const pending = (async (): Promise<WinmineWasmExports> => {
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
		const exports = instance.exports as unknown as WinmineWasmExports;
		cachedExports = exports;
		return exports;
	})();

	loadPromise = pending;
	pending.catch(() => {
		if (loadPromise === pending) loadPromise = null;
	});
	return pending;
}

export class WinmineWasmEngine {
	readonly exports: WinmineWasmExports;

	constructor(exports: WinmineWasmExports) {
		this.exports = exports;
	}

	reset(seed = 1): void {
		this.exports.winmine_reset(seed >>> 0);
	}

	setDifficulty(gameType: number, width = 9, height = 9, mines = 10): void {
		this.exports.winmine_set_difficulty(gameType | 0, width | 0, height | 0, mines | 0);
	}

	setMarkEnabled(enabled: boolean): void {
		this.exports.winmine_set_mark_enabled(enabled ? 1 : 0);
	}

	startGame(seed?: number): void {
		if (seed === undefined) {
			this.exports.winmine_start_game();
		} else {
			this.exports.winmine_start_game_seeded(seed >>> 0);
		}
	}

	click(x: number, y: number): number {
		return this.exports.winmine_click(x | 0, y | 0);
	}

	chord(x: number, y: number): number {
		return this.exports.winmine_chord(x | 0, y | 0);
	}

	rightClick(x: number, y: number): number {
		return this.exports.winmine_right_click(x | 0, y | 0);
	}

	tickTimer(): number {
		return this.exports.winmine_tick_timer();
	}

	pause(): void {
		this.exports.winmine_pause();
	}

	resume(): void {
		this.exports.winmine_resume();
	}

	getCell(x: number, y: number): number {
		return this.exports.winmine_get_cell(x | 0, y | 0);
	}

	snapshotBoard(): Uint8Array {
		const ptr = this.exports.winmine_board_ptr() >>> 0;
		const len = this.exports.winmine_board_len() >>> 0;
		return new Uint8Array(this.exports.memory.buffer, ptr, len).slice();
	}

	getWidth(): number {
		return this.exports.winmine_get_width();
	}

	getHeight(): number {
		return this.exports.winmine_get_height();
	}

	getBombsLeft(): number {
		return this.exports.winmine_get_bombs_left();
	}

	getStatus(): number {
		return this.exports.winmine_get_status();
	}

	getButtonCur(): number {
		return this.exports.winmine_get_button_cur();
	}

	getSec(): number {
		return this.exports.winmine_get_sec();
	}

	getBoxVisit(): number {
		return this.exports.winmine_get_box_visit();
	}

	getBoxVisitMac(): number {
		return this.exports.winmine_get_box_visit_mac();
	}

	getBestTime(gameType: number): number {
		return this.exports.winmine_get_best_time(gameType | 0);
	}
}
