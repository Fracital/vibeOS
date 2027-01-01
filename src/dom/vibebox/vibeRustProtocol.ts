// Messages between VibeRustSession on the page (vibeRustEngine.ts) and the machine Worker that runs
// vibe-core in vibeRustWorker.ts, and the setup message for its tile pool Workers.

import type { WispNetStats } from '../../dos/wispNet';
import type { GuestWindowEra, GuestWindowInfo } from './vibeDosProtocol';

// page to machine worker
export type RustWorkerRequest =
	| { type: 'init'; module: WebAssembly.Module; threads: number; ramMb: number; cpuCount: number; wispUrl?: string; guestIp?: number; guestName?: string; netEnabled?: boolean }
	| { type: 'diskBegin'; drive: number; size: number }
	// one DISK_CHUNK piece (the last one may be shorter); all-zero pieces may be skipped
	| { type: 'diskChunk'; drive: number; index: number; bytes: ArrayBuffer }
	// a whole image at once; the worker splits it into chunks
	| { type: 'diskWhole'; drive: number; bytes: ArrayBuffer }
	// a streamed disk: the extent map bytes (src/dos/catalogExtentBlockDevice.ts); the worker
	// fetches each pack the guest first touches, synchronously, while Rust waits for the sector
	| { type: 'diskVext'; drive: number; map: ArrayBuffer }
	| { type: 'restore'; vds: ArrayBuffer }
	| { type: 'save' }
	| { type: 'run' }
	| { type: 'pause' }
	| { type: 'keys'; bytes: number[] }
	| { type: 'mouse'; dx: number; dy: number; buttons: number }
	// the host pointer at guest pixel (x, y): written into the guest's own cursor position when the
	// worker knows it (src/dos/guestMouseSync.ts), else sent as relative PS/2 motion
	| { type: 'pointer'; x: number; y: number; buttons: number }
	// wheel notches, positive down (DOM deltaY), as IntelliMouse packets
	| { type: 'wheel'; notches: number }
	// the PS/2 mouse protocol: 0 (3-byte packets) or 3 (IntelliMouse 4-byte packets)
	| { type: 'mouseProtocol'; id: number }
	// the host display size the guest's EDID and dynamic VBE modes report
	| { type: 'displayResize'; width: number; height: number }
	// the page drew the last frame message; the worker may send the next
	| { type: 'ack' }
	// the canvas lost its pixels: the next frame lists every tile
	| { type: 'invalidate' }
	// measurement: n full-screen conversions on the tile path, and n on the old full-frame path
	| { type: 'bench'; n: number }
	// mono Int16 PCM captured from the host browser microphone for guest SB16 ADC recording
	| { type: 'micPcm'; samples: Int16Array; sampleRate: number }
	// host audio mute gate: worker skips mixing/posting PCM while muted
	| { type: 'audioMuted'; muted: boolean }
	// live virtual network cable toggle
	| { type: 'setCableConnected'; connected: boolean }
	// host-side response for an HTTP/HTTPS proxy request made by WispNetworkStack
	| {
			type: 'http-proxy-response';
			requestId: number;
			ok: boolean;
			status?: number;
			statusText?: string;
			headers?: Record<string, string>;
			body?: Uint8Array;
			url?: string;
			error?: string;
	  };

export interface RustJitStats {
	enabled: boolean;
	jitInsns: number;
	interpInsns: number;
	compiledBatches: number;
	compiledBlocks: number;
	chains: number;
	bails: number;
	smcInvalidations: number;
	compileErrors: number;
}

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
	// optional WASM dynamic block JIT telemetry snapshot
	jit?: RustJitStats;
}

// Binary packet emitted over port 0x51C by a real guest Win16/Win32 HWND.
// opcode: 1 = HWND_SYNC (geometry/state), 2 = HWND_DESTROY, 3 = HWND_META_CHUNK (8B UTF-8 payload).
// flags (op 1/2): bit 0 = visible, bit 1 = focused, bit 2 = minimized, bit 3 = maximized.
// flags (op 3): bits 0..3 = seq (0..15), bit 4 = kind (0=appId, 1=title), bit 5 = final.
export interface GuestHwndSyncEvent {
	opcode: 1 | 2 | 3;
	flags: number;
	hwnd: number;
	clientX: number;
	clientY: number;
	clientW: number;
	clientH: number;
	// Raw 8-byte UTF-8 metadata chunk (NUL-padded on final chunk) when opcode === 3.
	metaChunk?: Uint8Array;
}

// machine worker to page
export type RustWorkerEvent =
	| { type: 'ready'; threads: number; threaded: boolean }
	| { type: 'restored'; ms: number }
	| { type: 'saved'; vds: ArrayBuffer }
	// count tiles: rects holds x, y, w, h per tile (Uint16), pixels their R, G, B, A rows packed
	// one after another, w * h * 4 bytes each
	| { type: 'frame'; width: number; height: number; count: number; rects: ArrayBuffer; pixels: ArrayBuffer }
	// mouseReporting: the guest enabled PS/2 mouse reporting (motion is dropped until it does)
	// kernelMouse: the guest cursor the pointer is written to (GuestKernelMouseKind), null when none;
	// wheel: whether the last wheel input reached the guest (null before any)
	| { type: 'stats'; totalInstructions: number; halted: boolean; mouseReporting: boolean; kernelMouse: string | null; wheel: boolean | null; inputState: number; inputState2: number; inputState3: number; text: string; render: RustRenderStats; net?: WispNetStats }
	// the guest's window list, front to back, whenever it changes (era null: no list found)
	| { type: 'windows'; era: GuestWindowEra | null; windows: GuestWindowInfo[] }
	// packs a streamed disk fetched since the last report, for the progress line
	| { type: 'diskFetch'; drive: number; packs: number; bytes: number; ms: number }
	// ms per full screen: tiles = present (all tiles listed) + convert_batch + copy out of the atlas,
	// frame = vibe_get_framebuffer (one full RGBA frame, the path before the tile display) + copy
	| { type: 'bench'; width: number; height: number; tiles: number; tileMs: number; frameMs: number; threads: number }
	// the guest's cursor: a system cursor by name from public/vibedos-boot/cursors-<set> (name null for
	// an application cursor), a Win16/9x cursor image read from guest memory (rgba null: none known),
	// or cursorGuestOwned when the guest paints an unsuppressed software cursor into VGA/SVGA VRAM
	// and the host DOM cursor must hide (`cursor: none`) to prevent double cursors.
	| { type: 'cursorShape'; set: string; name: string | null; hidden: boolean }
	| { type: 'cursorImage'; id: number; width: number; height: number; hotX: number; hotY: number; rgba: Uint8Array | null }
	| { type: 'cursorGuestOwned'; active: boolean }
	// true while the guest has an active unpaused SB16 ADC DMA recording transfer
	| { type: 'micDemand'; active: boolean }
	// interleaved stereo Float32 PCM mixed by vibe_mix_audio_samples (transferred zero-copy)
	| { type: 'audioPcm'; pcm: ArrayBuffer; sampleRate: number }
	// guest requested launching a host vibeOS app via port 0x51A or CPUID 0x40000099
	| { type: 'hostLaunchApp'; appId: string }
	// real guest Win16/Win32 HWND client-rect sync or destroy emitted via port 0x51C
	| { type: 'hwndSync'; event: GuestHwndSyncEvent }
	// worker-side WispNetworkStack HTTP/HTTPS proxy request forwarded to host stompFetch
	| {
			type: 'http-proxy-request';
			requestId: number;
			method: string;
			url: string;
			headers: Record<string, string>;
			body?: Uint8Array;
	  }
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
