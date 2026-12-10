// Dedicated ES module Web Worker entry point for vibeDOS.
// Owns VibeDosMachine and VibeDosWorkerRuntime off the main UI thread,
// synchronizing framebuffer output and lock-free keyboard/mouse input over SharedArrayBuffer + Atomics
// (with automatic transferable ImageData fallback when SharedArrayBuffer is unavailable).

import { VibeDosMachine } from './vibeDos';
import {
	CTRL_KEY_HEAD,
	CTRL_KEY_RING_BASE,
	CTRL_KEY_RING_MASK,
	CTRL_KEY_TAIL,
	SharedControlBridge,
	VibeDosWorkerRuntime,
	WORKER_STATE_EXITED,
	WORKER_STATE_HALTED,
	WORKER_STATE_IDLE,
	WORKER_STATE_RUNNING,
	createVibeDosBuffers,
	type VibeDosWorkerCommand,
	type VibeDosWorkerEvent,
} from './worker';

// Extended SharedControlBridge Int32 slots (within SHARED_CONTROL_BYTES = 4096 bytes).
export const CTRL_INSN_LO = 12;
export const CTRL_INSN_HI = 13;
export const CTRL_CPU_USER_MICROS = 14;
export const CTRL_CPU_SYS_MICROS = 15;

// Bit 16 in the shared key ring marks a raw PC AT Set-1 hardware scancode
// (bit 16 clear = BIOS scancode + ASCII pair from SharedControlBridge.pushKey).
export const KEY_RING_HARDWARE_FLAG = 0x10000;

const DEFAULT_CYCLES_PER_SLICE = 200_000;
const CHUNK_CYCLES = 25_000;
const MAX_SLICE_BUDGET_MS = 10;
const TARGET_SLICE_MS = 16;

export interface VibeDosCpuRegs {
	ax: number;
	bx: number;
	cx: number;
	dx: number;
	si: number;
	di: number;
	bp: number;
	sp: number;
	cs: number;
	ds: number;
	es: number;
	ss: number;
	ip: number;
	flags: number;
	halted: boolean;
	terminated: boolean;
	exitCode: number;
	cycles: number;
	instructionCount: number;
}

export type VibeDosWorkerHostMessage =
	| {
		type: 'boot';
		diskBytes: Uint8Array;
		bootDrive: number;
		fdaBytes?: Uint8Array | null;
		hdaBytes?: Uint8Array | null;
		memoryBuffer?: SharedArrayBuffer | ArrayBuffer;
		controlBuffer?: SharedArrayBuffer | ArrayBuffer;
		fbBuffer?: SharedArrayBuffer | ArrayBuffer;
		cyclesPerSlice?: number;
	}
	| { type: 'key'; scancode: number; ascii?: number; hardware?: boolean }
	| { type: 'wake' }
	| { type: 'mouse'; x: number; y: number; buttons: number }
	| { type: 'pause' }
	| { type: 'resume' }
	| { type: 'reset' }
	| { type: 'stop' }
	| { type: 'get-regs'; requestId?: number }
	| VibeDosWorkerCommand;

export type VibeDosWorkerOutMessage =
	| { type: 'booted'; isShared: boolean; width: number; height: number; mode: number }
	| {
		type: 'frame';
		seq: number;
		width: number;
		height: number;
		mode: number;
		halted: boolean;
		terminated: boolean;
		exitCode: number;
		instructionCount: number;
		userMicros: number;
		sysMicros: number;
		imageData?: ImageData;
		rgba?: Uint8ClampedArray;
	}
	| { type: 'regs'; requestId?: number; regs: VibeDosCpuRegs }
	| { type: 'terminated'; exitCode: number; instructionCount: number }
	| { type: 'state'; state: 'running' | 'paused' | 'stopped' | 'terminated'; exitCode?: number }
	| { type: 'error'; message: string }
	| VibeDosWorkerEvent;

interface WorkerScopeLike {
	postMessage(message: VibeDosWorkerOutMessage, transfer?: Transferable[]): void;
	onmessage: ((ev: { data: VibeDosWorkerHostMessage }) => void) | null;
}

const isWorkerScope =
	typeof globalThis !== 'undefined' &&
	typeof (globalThis as { postMessage?: unknown }).postMessage === 'function' &&
	typeof (globalThis as { document?: unknown }).document === 'undefined';

export class VibeDosDedicatedWorker {
	private machine: VibeDosMachine | null = null;
	private bridge: SharedControlBridge | null = null;
	private legacyRuntime: VibeDosWorkerRuntime | null = null;

	private memoryBuffer: SharedArrayBuffer | ArrayBuffer | undefined;
	private controlBuffer: SharedArrayBuffer | ArrayBuffer | undefined;
	private fbBuffer: SharedArrayBuffer | ArrayBuffer | undefined;

	private lastDiskBytes: Uint8Array | null = null;
	private lastBootDrive = 0x00;
	private lastFdaBytes: Uint8Array | null = null;
	private lastHdaBytes: Uint8Array | null = null;

	private cyclesPerSlice = DEFAULT_CYCLES_PER_SLICE;
	private loopTimer: ReturnType<typeof setTimeout> | null = null;
	private inSlice = false;
	private running = false;
	private paused = false;
	private lastMouseSeq = 0;
	private instructionCount = 0;
	private cpuUserMicros = 0;
	private cpuSysMicros = 0;

	private readonly post: (msg: VibeDosWorkerOutMessage, transfer?: Transferable[]) => void;

	constructor(post: (msg: VibeDosWorkerOutMessage, transfer?: Transferable[]) => void) {
		this.post = post;
	}

	handleMessage(msg: VibeDosWorkerHostMessage): void {
		if (!msg || typeof msg !== 'object') return;

		switch (msg.type) {
			case 'boot': {
				this.handleBoot(msg);
				return;
			}

			case 'key': {
				if (!this.machine) {
					if (this.legacyRuntime) {
						this.legacyRuntime.handleCommand({
							type: 'key',
							scancode: msg.scancode,
							ascii: msg.ascii ?? 0,
						});
					}
					return;
				}
				if ('hardware' in msg && msg.hardware) {
					this.machine.injectHardwareScancode(msg.scancode & 0xff);
				} else {
					this.machine.injectKey(msg.scancode & 0xff, (msg.ascii ?? 0) & 0xff);
				}
				this.wakeNow();
				return;
			}

			case 'wake': {
				this.wakeNow();
				return;
			}

			case 'mouse': {
				if (!this.machine) {
					if (this.legacyRuntime) {
						this.legacyRuntime.handleCommand(msg);
					}
					return;
				}
				this.machine.setMouseState(msg.x, msg.y, msg.buttons & 0x07);
				this.wakeNow();
				return;
			}

			case 'pause': {
				this.paused = true;
				this.clearLoop();
				this.bridge?.setState(WORKER_STATE_IDLE);
				this.post({ type: 'state', state: 'paused' });
				return;
			}

			case 'resume': {
				if (!this.machine || this.machine.cpu.terminated) return;
				this.paused = false;
				this.running = true;
				this.bridge?.setState(WORKER_STATE_RUNNING);
				this.post({ type: 'state', state: 'running' });
				this.scheduleNextSlice(0);
				return;
			}

			case 'reset': {
				if (!this.lastDiskBytes) {
					this.post({ type: 'error', message: 'Cannot reset vibeDOS worker before boot.' });
					return;
				}
				this.handleBoot({
					type: 'boot',
					diskBytes: this.lastDiskBytes,
					bootDrive: this.lastBootDrive,
					fdaBytes: this.lastFdaBytes,
					hdaBytes: this.lastHdaBytes,
					memoryBuffer: this.memoryBuffer,
					controlBuffer: this.controlBuffer,
					fbBuffer: this.fbBuffer,
					cyclesPerSlice: this.cyclesPerSlice,
				});
				return;
			}

			case 'stop': {
				this.clearLoop();
				this.running = false;
				this.paused = false;
				this.bridge?.setState(WORKER_STATE_IDLE);
				if (this.legacyRuntime) {
					this.legacyRuntime.handleCommand({ type: 'stop' });
				}
				this.post({ type: 'state', state: 'stopped' });
				return;
			}

			case 'get-regs': {
				this.post({
					type: 'regs',
					requestId: msg.requestId,
					regs: this.readCpuRegs(),
				});
				return;
			}

			case 'init':
			case 'mountFiles':
			case 'bootDisk':
			case 'runProgram':
			case 'step':
			case 'start': {
				if (!this.legacyRuntime) {
					this.legacyRuntime = new VibeDosWorkerRuntime((ev) => this.post(ev));
				}
				this.legacyRuntime.handleCommand(msg);
				return;
			}
		}
	}

	private handleBoot(msg: Extract<VibeDosWorkerHostMessage, { type: 'boot' }>): void {
		this.clearLoop();
		this.running = false;
		this.paused = false;

		this.lastDiskBytes = msg.diskBytes;
		this.lastBootDrive = msg.bootDrive;
		this.lastFdaBytes = msg.fdaBytes ?? null;
		this.lastHdaBytes = msg.hdaBytes ?? null;
		this.cyclesPerSlice = Math.max(
			10_000,
			Math.min(500_000, msg.cyclesPerSlice ?? DEFAULT_CYCLES_PER_SLICE)
		);

		this.memoryBuffer = msg.memoryBuffer;
		this.controlBuffer = msg.controlBuffer;
		this.fbBuffer = msg.fbBuffer;

		try {
			let ramBuf: SharedArrayBuffer | ArrayBuffer;
			let ctrlBuf: SharedArrayBuffer | ArrayBuffer;
			let videoBuf: SharedArrayBuffer | ArrayBuffer;

			if (msg.memoryBuffer && msg.controlBuffer && msg.fbBuffer) {
				ramBuf = msg.memoryBuffer;
				ctrlBuf = msg.controlBuffer;
				videoBuf = msg.fbBuffer;
			} else {
				const allocated = createVibeDosBuffers(false);
				ramBuf = msg.memoryBuffer ?? allocated.ramBuffer;
				ctrlBuf = msg.controlBuffer ?? allocated.controlBuffer;
				videoBuf = msg.fbBuffer ?? allocated.videoBuffer;
			}

			// Clear RAM so a warm reset into an existing shared buffer starts clean.
			new Uint8Array(ramBuf).fill(0);

			const machine = new VibeDosMachine({ memoryBuffer: ramBuf });
			if (this.lastFdaBytes) {
				machine.attachDiskImage(0x00, this.lastFdaBytes, false);
			}
			if (this.lastHdaBytes) {
				machine.attachDiskImage(0x80, this.lastHdaBytes, false);
			}

			const ok = machine.bootDiskImage(msg.diskBytes, msg.bootDrive);
			if (!ok) {
				this.post({
					type: 'error',
					message: 'Disk image does not contain a valid 0x55AA boot sector.',
				});
				return;
			}

			const bridge = new SharedControlBridge(ctrlBuf, videoBuf);
			this.machine = machine;
			this.bridge = bridge;
			this.lastMouseSeq = bridge.isShared
				? Atomics.load(bridge.ctrl, 9)
				: bridge.ctrl[9];
			this.instructionCount = 0;
			this.cpuUserMicros = 0;
			this.cpuSysMicros = 0;
			this.storeTelemetry();

			const initialFrame = machine.getVideoFrame();
			const seq = bridge.publishFrame(initialFrame);
			bridge.setState(WORKER_STATE_RUNNING, 0);

			this.running = true;
			this.paused = false;

			this.post({
				type: 'booted',
				isShared: bridge.isShared,
				width: initialFrame.width,
				height: initialFrame.height,
				mode: initialFrame.mode,
			});

			if (!bridge.isShared) {
				this.postTransferableFrame(seq, initialFrame, false, false, 0);
			}

			this.scheduleNextSlice(0);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.post({ type: 'error', message });
		}
	}

	private drainSharedInputs(): void {
		if (!this.machine || !this.bridge) return;
		const bridge = this.bridge;
		const ctrl = bridge.ctrl;
		const isShared = bridge.isShared;

		// Drain the lock-free atomic keyboard ring buffer (supports both hardware scancodes and BIOS keys).
		let head = isShared ? Atomics.load(ctrl, CTRL_KEY_HEAD) : ctrl[CTRL_KEY_HEAD];
		const tail = isShared ? Atomics.load(ctrl, CTRL_KEY_TAIL) : ctrl[CTRL_KEY_TAIL];
		while (head !== tail) {
			const slotIdx = CTRL_KEY_RING_BASE + head;
			const packed = isShared ? Atomics.load(ctrl, slotIdx) : ctrl[slotIdx];
			head = (head + 1) & CTRL_KEY_RING_MASK;
			if (isShared) {
				Atomics.store(ctrl, CTRL_KEY_HEAD, head);
			} else {
				ctrl[CTRL_KEY_HEAD] = head;
			}
			const scancode = (packed >> 8) & 0xff;
			if ((packed & KEY_RING_HARDWARE_FLAG) !== 0) {
				this.machine.injectHardwareScancode(scancode);
			} else {
				const ascii = packed & 0xff;
				this.machine.injectKey(scancode, ascii);
			}
		}

		// Drain atomic mouse state if updated since last slice.
		const mouse = bridge.pollMouse(this.lastMouseSeq);
		if (mouse) {
			this.lastMouseSeq = mouse.seq;
			this.machine.injectMouse(mouse.x, mouse.y, mouse.buttons);
		}
	}

	private storeTelemetry(): void {
		if (!this.bridge) return;
		const ctrl = this.bridge.ctrl;
		const lo = this.instructionCount >>> 0;
		const hi = Math.floor(this.instructionCount / 0x100000000) >>> 0;
		const userUs = this.cpuUserMicros | 0;
		const sysUs = this.cpuSysMicros | 0;
		if (this.bridge.isShared) {
			Atomics.store(ctrl, CTRL_INSN_LO, lo | 0);
			Atomics.store(ctrl, CTRL_INSN_HI, hi | 0);
			Atomics.store(ctrl, CTRL_CPU_USER_MICROS, userUs);
			Atomics.store(ctrl, CTRL_CPU_SYS_MICROS, sysUs);
		} else {
			ctrl[CTRL_INSN_LO] = lo | 0;
			ctrl[CTRL_INSN_HI] = hi | 0;
			ctrl[CTRL_CPU_USER_MICROS] = userUs;
			ctrl[CTRL_CPU_SYS_MICROS] = sysUs;
		}
	}

	private postTransferableFrame(
		seq: number,
		frame: { width: number; height: number; mode: number; rgba: Uint8ClampedArray },
		halted: boolean,
		terminated: boolean,
		exitCode: number
	): void {
		const copy = new Uint8ClampedArray(frame.rgba.length);
		copy.set(frame.rgba);

		if (typeof ImageData !== 'undefined') {
			const imageData = new ImageData(copy, frame.width, frame.height);
			this.post(
				{
					type: 'frame',
					seq,
					width: frame.width,
					height: frame.height,
					mode: frame.mode,
					halted,
					terminated,
					exitCode,
					instructionCount: this.instructionCount,
					userMicros: this.cpuUserMicros,
					sysMicros: this.cpuSysMicros,
					imageData,
				},
				[imageData.data.buffer]
			);
			return;
		}

		this.post(
			{
				type: 'frame',
				seq,
				width: frame.width,
				height: frame.height,
				mode: frame.mode,
				halted,
				terminated,
				exitCode,
				instructionCount: this.instructionCount,
				userMicros: this.cpuUserMicros,
				sysMicros: this.cpuSysMicros,
				rgba: copy,
			},
			[copy.buffer]
		);
	}

	private wakeNow(): void {
		if (!this.running || this.paused || !this.machine || !this.bridge || this.inSlice) return;
		this.clearLoop();
		this.runSlice();
	}

	private runSlice(): void {
		this.loopTimer = null;
		if (!this.running || this.paused || !this.machine || !this.bridge || this.inSlice) return;

		this.inSlice = true;
		const t0 = performance.now();
		let remaining = this.cyclesPerSlice;
		let executed = 0;
		let halted = false;
		let terminated = false;
		let exitCode = 0;

		try {
			while (remaining > 0) {
				this.drainSharedInputs();
				const stepCycles = Math.min(CHUNK_CYCLES, remaining);
				const res = this.machine.stepFrame(stepCycles);
				executed += res.executed;
				remaining -= stepCycles;
				halted = res.halted;
				terminated = res.terminated;
				exitCode = res.exitCode;
				if (terminated || halted) break;
				if (performance.now() - t0 >= MAX_SLICE_BUDGET_MS) break;
			}

			this.instructionCount += executed;
			const tStep = performance.now();

			const frame = this.machine.getVideoFrame();
			const seq = this.bridge.publishFrame(frame);
			const tEnd = performance.now();

			this.cpuUserMicros += Math.max(0, Math.round((tStep - t0) * 1000));
			this.cpuSysMicros += Math.max(0, Math.round((tEnd - tStep) * 1000));
			this.storeTelemetry();

			if (!this.bridge.isShared) {
				this.postTransferableFrame(seq, frame, halted, terminated, exitCode);
			}

			if (terminated) {
				this.running = false;
				this.paused = false;
				this.bridge.setState(WORKER_STATE_EXITED, exitCode);
				this.post({
					type: 'terminated',
					exitCode,
					instructionCount: this.instructionCount,
				});
				return;
			}

			this.bridge.setState(halted ? WORKER_STATE_HALTED : WORKER_STATE_RUNNING);

			const elapsed = tEnd - t0;
			const delay = elapsed >= TARGET_SLICE_MS ? 0 : Math.max(0, Math.floor(TARGET_SLICE_MS - elapsed));
			this.scheduleNextSlice(delay);
		} finally {
			this.inSlice = false;
		}
	}

	private scheduleNextSlice(delayMs: number): void {
		if (this.loopTimer !== null || !this.running || this.paused) return;
		this.loopTimer = setTimeout(() => this.runSlice(), delayMs);
	}

	private clearLoop(): void {
		if (this.loopTimer !== null) {
			clearTimeout(this.loopTimer);
			this.loopTimer = null;
		}
	}

	private readCpuRegs(): VibeDosCpuRegs {
		const cpu = this.machine?.cpu;
		if (!cpu) {
			return {
				ax: 0,
				bx: 0,
				cx: 0,
				dx: 0,
				si: 0,
				di: 0,
				bp: 0,
				sp: 0,
				cs: 0,
				ds: 0,
				es: 0,
				ss: 0,
				ip: 0,
				flags: 0,
				halted: false,
				terminated: false,
				exitCode: 0,
				cycles: 0,
				instructionCount: this.instructionCount,
			};
		}
		return {
			ax: cpu.ax,
			bx: cpu.bx,
			cx: cpu.cx,
			dx: cpu.dx,
			si: cpu.si,
			di: cpu.di,
			bp: cpu.bp,
			sp: cpu.sp,
			cs: cpu.cs,
			ds: cpu.ds,
			es: cpu.es,
			ss: cpu.ss,
			ip: cpu.ip,
			flags: cpu.flags,
			halted: cpu.halted,
			terminated: cpu.terminated,
			exitCode: cpu.exitCode,
			cycles: cpu.cycles,
			instructionCount: this.instructionCount,
		};
	}
}

// Replace worker.ts's default onmessage when running inside a dedicated Web Worker.
if (isWorkerScope) {
	const scope = globalThis as unknown as WorkerScopeLike;
	const dedicated = new VibeDosDedicatedWorker((msg, transfer) => {
		if (transfer && transfer.length > 0) {
			scope.postMessage(msg, transfer);
		} else {
			scope.postMessage(msg);
		}
	});
	scope.onmessage = (ev) => {
		dedicated.handleMessage(ev.data);
	};
}
