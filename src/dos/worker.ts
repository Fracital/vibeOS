// vibeDOS off-main-thread Web Worker runtime with SharedArrayBuffer + Atomics synchronization
// and automatic fallback to ArrayBuffer message passing when SharedArrayBuffer is unavailable.

import { MemoryDosFs } from './dosKernel';
import { MAX_MEMORY_MB, TOTAL_RAM_SIZE } from './memory';
import { VibeDosMachine, type VideoFrame } from './vibeDos';

export const SHARED_CONTROL_BYTES = 4096;
export const MAX_VIDEO_RGBA_BYTES = 2560 * 1440 * 4;

export const CTRL_STATE = 0; // 0=idle, 1=running, 2=halted, 3=exited
export const CTRL_EXIT_CODE = 1;
export const CTRL_FRAME_SEQ = 2;
export const CTRL_VIDEO_WIDTH = 3;
export const CTRL_VIDEO_HEIGHT = 4;
export const CTRL_VIDEO_MODE = 5;
export const CTRL_MOUSE_X = 6;
export const CTRL_MOUSE_Y = 7;
export const CTRL_MOUSE_BUTTONS = 8;
export const CTRL_MOUSE_SEQ = 9;
export const CTRL_KEY_HEAD = 10;
export const CTRL_KEY_TAIL = 11;
export const CTRL_KEY_RING_BASE = 16;
export const CTRL_KEY_RING_MASK = 63; // 64-entry lock-free ring buffer (slots 16..79)
export const CTRL_DIRTY_Y0 = 80;
export const CTRL_DIRTY_Y1 = 81;

export const WORKER_STATE_IDLE = 0;
export const WORKER_STATE_RUNNING = 1;
export const WORKER_STATE_HALTED = 2;
export const WORKER_STATE_EXITED = 3;

export interface VibeDosSharedBuffers {
	isShared: boolean;
	ramBuffer: ArrayBuffer | SharedArrayBuffer;
	controlBuffer: ArrayBuffer | SharedArrayBuffer;
	videoBuffer: ArrayBuffer | SharedArrayBuffer;
}

export function createVibeDosBuffers(preferShared = true, memoryMb?: number): VibeDosSharedBuffers {
	const ramBytes =
		memoryMb !== undefined && Number.isFinite(memoryMb) && memoryMb >= 1
			? Math.max(TOTAL_RAM_SIZE, Math.min(MAX_MEMORY_MB, Math.floor(memoryMb)) * 1024 * 1024)
			: TOTAL_RAM_SIZE;
	const useShared = preferShared && typeof SharedArrayBuffer !== 'undefined';
	if (useShared) {
		return {
			isShared: true,
			ramBuffer: new SharedArrayBuffer(ramBytes),
			controlBuffer: new SharedArrayBuffer(SHARED_CONTROL_BYTES),
			videoBuffer: new SharedArrayBuffer(MAX_VIDEO_RGBA_BYTES),
		};
	}
	return {
		isShared: false,
		ramBuffer: new ArrayBuffer(ramBytes),
		controlBuffer: new ArrayBuffer(SHARED_CONTROL_BYTES),
		videoBuffer: new ArrayBuffer(MAX_VIDEO_RGBA_BYTES),
	};
}

export class SharedControlBridge {
	readonly isShared: boolean;
	readonly ctrl: Int32Array;
	readonly videoBytes: Uint8ClampedArray;

	constructor(controlBuffer: ArrayBuffer | SharedArrayBuffer, videoBuffer: ArrayBuffer | SharedArrayBuffer) {
		this.isShared =
			typeof SharedArrayBuffer !== 'undefined' &&
			controlBuffer instanceof SharedArrayBuffer;
		this.ctrl = new Int32Array(controlBuffer);
		this.videoBytes = new Uint8ClampedArray(videoBuffer);
	}

	private load(idx: number): number {
		return this.isShared ? Atomics.load(this.ctrl, idx) : this.ctrl[idx];
	}

	private store(idx: number, val: number): void {
		if (this.isShared) Atomics.store(this.ctrl, idx, val);
		else this.ctrl[idx] = val;
	}

	setState(state: number, exitCode?: number): void {
		if (exitCode !== undefined) this.store(CTRL_EXIT_CODE, exitCode);
		this.store(CTRL_STATE, state);
		if (this.isShared) Atomics.notify(this.ctrl, CTRL_STATE);
	}

	getState(): { state: number; exitCode: number } {
		return {
			state: this.load(CTRL_STATE),
			exitCode: this.load(CTRL_EXIT_CODE),
		};
	}

	pushKey(scancode: number, ascii: number): boolean {
		const head = this.load(CTRL_KEY_HEAD);
		const tail = this.load(CTRL_KEY_TAIL);
		const nextTail = (tail + 1) & CTRL_KEY_RING_MASK;
		if (nextTail === head) return false;
		const packed = ((scancode & 0xFF) << 8) | (ascii & 0xFF);
		this.store(CTRL_KEY_RING_BASE + tail, packed);
		this.store(CTRL_KEY_TAIL, nextTail);
		return true;
	}

	popKey(): { scancode: number; ascii: number } | null {
		const head = this.load(CTRL_KEY_HEAD);
		const tail = this.load(CTRL_KEY_TAIL);
		if (head === tail) return null;
		const packed = this.load(CTRL_KEY_RING_BASE + head);
		this.store(CTRL_KEY_HEAD, (head + 1) & CTRL_KEY_RING_MASK);
		return {
			scancode: (packed >> 8) & 0xFF,
			ascii: packed & 0xFF,
		};
	}

	setMouse(x: number, y: number, buttons: number): void {
		this.store(CTRL_MOUSE_X, x | 0);
		this.store(CTRL_MOUSE_Y, y | 0);
		this.store(CTRL_MOUSE_BUTTONS, buttons & 0x07);
		if (this.isShared) Atomics.add(this.ctrl, CTRL_MOUSE_SEQ, 1);
		else this.ctrl[CTRL_MOUSE_SEQ]++;
	}

	pollMouse(lastSeq: number): { seq: number; x: number; y: number; buttons: number } | null {
		const seq = this.load(CTRL_MOUSE_SEQ);
		if (seq === lastSeq) return null;
		return {
			seq,
			x: this.load(CTRL_MOUSE_X),
			y: this.load(CTRL_MOUSE_Y),
			buttons: this.load(CTRL_MOUSE_BUTTONS),
		};
	}

	publishFrame(frame: VideoFrame, dirtyY0?: number, dirtyY1?: number): number {
		const isDirectTarget =
			frame.rgba.buffer === this.videoBytes.buffer &&
			frame.rgba.byteOffset === this.videoBytes.byteOffset;
		if (!isDirectTarget) {
			const byteLen = Math.min(frame.rgba.length, this.videoBytes.length);
			this.videoBytes.set(frame.rgba.subarray(0, byteLen), 0);
		}
		this.store(CTRL_VIDEO_WIDTH, frame.width);
		this.store(CTRL_VIDEO_HEIGHT, frame.height);
		this.store(CTRL_VIDEO_MODE, frame.mode);
		this.store(CTRL_DIRTY_Y0, dirtyY0 !== undefined ? dirtyY0 | 0 : 0);
		this.store(CTRL_DIRTY_Y1, dirtyY1 !== undefined ? dirtyY1 | 0 : frame.height | 0);
		if (this.isShared) {
			const seq = Atomics.add(this.ctrl, CTRL_FRAME_SEQ, 1) + 1;
			Atomics.notify(this.ctrl, CTRL_FRAME_SEQ);
			return seq;
		}
		this.ctrl[CTRL_FRAME_SEQ]++;
		return this.ctrl[CTRL_FRAME_SEQ];
	}

	readFrameMeta(): {
		seq: number;
		width: number;
		height: number;
		mode: number;
		dirtyY0: number;
		dirtyY1: number;
	} {
		return {
			seq: this.load(CTRL_FRAME_SEQ),
			width: this.load(CTRL_VIDEO_WIDTH),
			height: this.load(CTRL_VIDEO_HEIGHT),
			mode: this.load(CTRL_VIDEO_MODE),
			dirtyY0: this.load(CTRL_DIRTY_Y0),
			dirtyY1: this.load(CTRL_DIRTY_Y1),
		};
	}
}

export type VibeDosWorkerCommand =
	| {
		type: 'init';
		ramBuffer?: ArrayBuffer | SharedArrayBuffer;
		controlBuffer?: ArrayBuffer | SharedArrayBuffer;
		videoBuffer?: ArrayBuffer | SharedArrayBuffer;
	}
	| {
		type: 'mountFiles';
		drive: string;
		files: Array<{ path: string; data: Uint8Array }>;
	}
	| { type: 'bootDisk'; drive?: number; imageBytes: Uint8Array }
	| { type: 'runProgram'; path: string; args?: string }
	| { type: 'step'; cycles?: number }
	| { type: 'start'; cyclesPerTick?: number }
	| { type: 'stop' }
	| { type: 'key'; scancode: number; ascii: number }
	| { type: 'mouse'; x: number; y: number; buttons: number };

export type VibeDosWorkerEvent =
	| { type: 'ready'; isShared: boolean }
	| {
		type: 'frame';
		seq: number;
		width: number;
		height: number;
		mode: number;
		halted: boolean;
		terminated: boolean;
		exitCode: number;
		rgba?: Uint8ClampedArray;
	}
	| { type: 'error'; message: string };

export class VibeDosWorkerRuntime {
	private machine: VibeDosMachine | null = null;
	private bridge: SharedControlBridge | null = null;
	private lastMouseSeq = 0;
	private hasPublishedFrame = false;
	private timer: ReturnType<typeof setInterval> | null = null;
	private readonly post: (ev: VibeDosWorkerEvent, transfer?: Transferable[]) => void;

	constructor(post: (ev: VibeDosWorkerEvent, transfer?: Transferable[]) => void) {
		this.post = post;
	}

	handleCommand(cmd: VibeDosWorkerCommand): void {
		switch (cmd.type) {
			case 'init': {
				this.stopLoop();
				const bufs = cmd.ramBuffer && cmd.controlBuffer && cmd.videoBuffer
					? {
						isShared:
							typeof SharedArrayBuffer !== 'undefined' &&
							cmd.ramBuffer instanceof SharedArrayBuffer,
						ramBuffer: cmd.ramBuffer,
						controlBuffer: cmd.controlBuffer,
						videoBuffer: cmd.videoBuffer,
					}
					: createVibeDosBuffers(true);

				this.machine = new VibeDosMachine({ memoryBuffer: bufs.ramBuffer });
				this.bridge = new SharedControlBridge(bufs.controlBuffer, bufs.videoBuffer);
				this.lastMouseSeq = 0;
				this.hasPublishedFrame = false;
				this.bridge.setState(WORKER_STATE_IDLE, 0);
				this.post({ type: 'ready', isShared: bufs.isShared });
				return;
			}

			case 'mountFiles': {
				if (!this.machine) return;
				const fs = new MemoryDosFs();
				for (const f of cmd.files) {
					const parts = f.path.replace(/\\/g, '/').split('/').filter(Boolean);
					for (let i = 0; i < parts.length - 1; i++) {
						fs.mkdir(parts.slice(0, i + 1).join('/'));
					}
					fs.writeFile(f.path, f.data);
				}
				this.machine.mountDrive(cmd.drive, fs);
				return;
			}

			case 'bootDisk': {
				if (!this.machine) return;
				const ok = this.machine.bootDiskImage(cmd.imageBytes, cmd.drive ?? 0x00);
				if (!ok) {
					this.post({ type: 'error', message: 'Invalid boot disk image (missing 0xAA55 signature).' });
				}
				return;
			}

			case 'runProgram': {
				if (!this.machine) return;
				const res = this.machine.runProgram(cmd.path, cmd.args ?? '');
				if (!res.ok) {
					this.post({ type: 'error', message: `Failed to load ${cmd.path} (DOS error ${res.errorCode}).` });
				}
				return;
			}

			case 'key': {
				if (this.machine) this.machine.injectKey(cmd.scancode, cmd.ascii);
				return;
			}

			case 'mouse': {
				if (this.machine) this.machine.injectMouse(cmd.x, cmd.y, cmd.buttons);
				return;
			}

			case 'step': {
				this.runTick(cmd.cycles ?? 50000, true);
				return;
			}

			case 'start': {
				this.stopLoop();
				const cycles = cmd.cyclesPerTick ?? 50000;
				this.bridge?.setState(WORKER_STATE_RUNNING);
				this.timer = setInterval(() => this.runTick(cycles, false), 16);
				return;
			}

			case 'stop': {
				this.stopLoop();
				this.bridge?.setState(WORKER_STATE_IDLE);
				return;
			}
		}
	}

	private drainSharedInputs(): void {
		if (!this.machine || !this.bridge) return;
		let key = this.bridge.popKey();
		while (key) {
			this.machine.injectKey(key.scancode, key.ascii);
			key = this.bridge.popKey();
		}
		const mouse = this.bridge.pollMouse(this.lastMouseSeq);
		if (mouse) {
			this.lastMouseSeq = mouse.seq;
			this.machine.injectMouse(mouse.x, mouse.y, mouse.buttons);
		}
	}

	private runTick(cycles: number, forcePublish = false): void {
		if (!this.machine || !this.bridge) return;
		this.drainSharedInputs();
		const res = this.machine.stepFrame(cycles);

		if (res.terminated) {
			this.stopLoop();
			this.bridge.setState(WORKER_STATE_EXITED, res.exitCode);
		} else if (res.halted) {
			this.bridge.setState(WORKER_STATE_HALTED);
		} else {
			this.bridge.setState(WORKER_STATE_RUNNING);
		}

		const mustPublish = forcePublish || !this.hasPublishedFrame || res.terminated;
		if (!mustPublish && !this.machine.isVideoDirty()) return;
		const forceFull = mustPublish || !this.bridge.isShared;
		const rendered = this.machine.renderDirtyFrame(
			this.bridge.isShared ? this.bridge.videoBytes : undefined,
			forceFull
		);
		if (!rendered && !mustPublish) return;

		const frame = rendered
			? rendered.frame
			: this.machine.getVideoFrame(this.bridge.isShared ? this.bridge.videoBytes : undefined);
		const dirtyY0 = rendered ? rendered.dirtyY0 : 0;
		const dirtyY1 = rendered ? rendered.dirtyY1 : frame.height;
		const seq = this.bridge.publishFrame(frame, dirtyY0, dirtyY1);
		this.hasPublishedFrame = true;

		// Transfer RGBA buffer zero-copy when not backed by SharedArrayBuffer.
		if (this.bridge.isShared) {
			this.post({
				type: 'frame',
				seq,
				width: frame.width,
				height: frame.height,
				mode: frame.mode,
				halted: res.halted,
				terminated: res.terminated,
				exitCode: res.exitCode,
			});
		} else {
			const copy = new Uint8ClampedArray(frame.rgba);
			this.post(
				{
					type: 'frame',
					seq,
					width: frame.width,
					height: frame.height,
					mode: frame.mode,
					halted: res.halted,
					terminated: res.terminated,
					exitCode: res.exitCode,
					rgba: copy,
				},
				[copy.buffer]
			);
		}
	}

	private stopLoop(): void {
		if (this.timer !== null) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}
}

// Auto-bind when executed inside a Web Worker global scope.
if (
	typeof globalThis !== 'undefined' &&
	typeof (globalThis as { postMessage?: unknown }).postMessage === 'function' &&
	typeof (globalThis as { document?: unknown }).document === 'undefined'
) {
	const workerScope = globalThis as unknown as {
		postMessage: (msg: VibeDosWorkerEvent, transfer?: Transferable[]) => void;
		onmessage: ((ev: { data: VibeDosWorkerCommand }) => void) | null;
	};
	const runtime = new VibeDosWorkerRuntime((ev, transfer) =>
		transfer && transfer.length > 0 ? workerScope.postMessage(ev, transfer) : workerScope.postMessage(ev)
	);
	workerScope.onmessage = (ev) => runtime.handleCommand(ev.data);
}
