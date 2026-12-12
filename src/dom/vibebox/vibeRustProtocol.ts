// Messages between VibeRustSession on the page (vibeRustEngine.ts) and the machine Worker that runs
// vibe-core in vibeRustWorker.ts, and the setup message for its tile pool Workers.

import type { GuestWindowEra, GuestWindowInfo } from './vibeDosProtocol';

// page to machine worker
export type RustWorkerRequest =
	| { type: 'init'; module: WebAssembly.Module; threads: number; ramMb: number; cpuCount: number }
	| { type: 'diskBegin'; drive: number; size: number }
	// one DISK_CHUNK piece (the last one may be shorter); all-zero pieces may be skipped
	| { type: 'diskChunk'; drive: number; index: number; bytes: ArrayBuffer }
	// a whole image at once; the worker splits it into chunks
	| { type: 'diskWhole'; drive: number; bytes: ArrayBuffer }
	// a streamed disk: the extent map bytes (src/dos/catalogExtentBlockDevice.ts); the worker
	// fetches each pack the guest first touches, synchronously, while Rust waits for the sector
	| { type: 'diskVext'; drive: number; map: ArrayBuffer }
	| { type: 'restore'; vds: ArrayBuffer }
	| { type: 'run' }
	| { type: 'pause' }
	| { type: 'keys'; bytes: number[] }
	| { type: 'mouse'; dx: number; dy: number; buttons: number }
	// the page drew the last frame message; the worker may send the next
	| { type: 'ack' }
	// the canvas lost its pixels: the next frame lists every tile
	| { type: 'invalidate' }
	// measurement: n full-screen conversions on the tile path, and n on the old full-frame path
	| { type: 'bench'; n: number };

export interface RustRenderStats {
	// pool threads converting tiles (1 on the single-threaded build)
	threads: number;
	threaded: boolean;
	// frames sent to the page and guest run slices in the last stats window
	frames: number;
	slices: number;
	// tiles converted and the mean ms of present + convert + copy per sent frame
	tiles: number;
	convertMs: number;
	// mean ms the guest ran per slice, and guest instructions per second
	runMs: number;
	mips: number;
	windowMs: number;
}

// machine worker to page
export type RustWorkerEvent =
	| { type: 'ready'; threads: number; threaded: boolean }
	| { type: 'restored'; ms: number }
	// count tiles: rects holds x, y, w, h per tile (Uint16), pixels their R, G, B, A rows packed
	// one after another, w * h * 4 bytes each
	| { type: 'frame'; width: number; height: number; count: number; rects: ArrayBuffer; pixels: ArrayBuffer }
	// mouseReporting: the guest enabled PS/2 mouse reporting (motion is dropped until it does)
	| { type: 'stats'; totalInstructions: number; halted: boolean; mouseReporting: boolean; text: string; render: RustRenderStats }
	// the guest's window list, front to back, whenever it changes (era null: no list found)
	| { type: 'windows'; era: GuestWindowEra | null; windows: GuestWindowInfo[] }
	// packs a streamed disk fetched since the last report, for the progress line
	| { type: 'diskFetch'; drive: number; packs: number; bytes: number; ms: number }
	// ms per full screen: tiles = present (all tiles listed) + convert_batch + copy out of the atlas,
	// frame = vibe_get_framebuffer (one full RGBA frame, the path before the tile display) + copy
	| { type: 'bench'; width: number; height: number; tiles: number; tileMs: number; frameMs: number; threads: number }
	| { type: 'error'; message: string; panic: string };

// machine worker to each pool worker, as in rust/crates/vibe-dev/src/pool.rs: first this setup
// (the worker instantiates and answers 'instantiated'), then { handle } from rayon's spawn
export interface RustPoolSetup {
	module: WebAssembly.Module;
	memory: WebAssembly.Memory;
	stackTop: number;
	tls: number;
}

// bytes per disk chunk, vibe_wasm::DISK_CHUNK
export const RUST_DISK_CHUNK = 16 << 20;
