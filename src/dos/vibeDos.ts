// vibeDOS machine orchestrator: wires DosMemory, VgaController, Cpu16, PcBios, and DosKernel.

import { PcBios, type DiskImage } from './bios';
import { Cpu16 } from './cpu16';
import { DosKernel, MemoryDosFs, parseMzHeader, parseNeHeader, type DosFsLike } from './dosKernel';
import { DosMemory, type DosMemoryOptions } from './memory';
import { VgaController, type VideoFrame } from './vga';

export {
	Cpu16,
	DosKernel,
	DosMemory,
	MemoryDosFs,
	PcBios,
	VgaController,
	parseMzHeader,
	parseNeHeader,
};
export type { DiskImage, DosFsLike, DosMemoryOptions, VideoFrame };

export interface VibeDosOptions {
	shared?: boolean;
	memoryBuffer?: ArrayBuffer | SharedArrayBuffer;
}

export interface StepFrameResult {
	executed: number;
	halted: boolean;
	terminated: boolean;
	exitCode: number;
}

export class VibeDosMachine {
	readonly memory: DosMemory;
	readonly vga: VgaController;
	readonly cpu: Cpu16;
	readonly bios: PcBios;
	readonly dos: DosKernel;

	private pitCycleAccum = 0;

	constructor(options?: VibeDosOptions) {
		this.memory = new DosMemory({
			shared: options?.shared,
			buffer: options?.memoryBuffer,
		});
		this.vga = new VgaController(this.memory);
		this.memory.video = this.vga;
		this.cpu = new Cpu16(this.memory);
		this.bios = new PcBios(this.memory, this.vga);
		this.dos = new DosKernel(this.memory, this.bios);
	}

	mountDrive(letter: string, fs: DosFsLike): void {
		this.dos.mountDrive(letter, fs);
	}

	attachDiskImage(drive: number, imageBytes: Uint8Array, readOnly = false): DiskImage {
		return this.bios.attachDisk(drive, imageBytes, readOnly);
	}

	// Load a 512-byte boot sector (MBR / VBR) at 0000:7C00 with DL=drive and prepare real BIOS boot.
	bootDiskImage(imageBytes: Uint8Array, drive = 0x00): boolean {
		if (imageBytes.length < 512) return false;
		if (imageBytes[510] !== 0x55 || imageBytes[511] !== 0xAA) return false;

		this.bios.attachDisk(drive, imageBytes, false);
		this.cpu.reset();

		for (let i = 0; i < 512; i++) {
			this.memory.write8(0x7C00 + i, imageBytes[i]);
		}

		this.cpu.cs = 0x0000;
		this.cpu.ip = 0x7C00;
		this.cpu.ds = 0x0000;
		this.cpu.es = 0x0000;
		this.cpu.ss = 0x0000;
		this.cpu.sp = 0x7C00;
		this.cpu.dx = drive & 0xFF;
		this.cpu.halted = false;
		this.cpu.terminated = false;
		return true;
	}

	runProgram(path: string, args = ''): { ok: boolean; errorCode: number; pspSeg: number } {
		return this.dos.loadProgram(path, args, this.cpu, false);
	}

	stepFrame(cycles = 50000): StepFrameResult {
		const executed = this.cpu.run(cycles);
		this.pitCycleAccum += Math.max(1, executed);
		if (this.pitCycleAccum >= 50000) {
			this.pitCycleAccum = 0;
			if (this.memory.pit.tick(65536)) {
				this.memory.picMaster.raiseIrq(0);
			}
		}
		return {
			executed,
			halted: this.cpu.halted,
			terminated: this.cpu.terminated,
			exitCode: this.cpu.exitCode,
		};
	}

	runUntilExit(maxSteps = 5_000_000): StepFrameResult {
		let total = 0;
		const chunk = 50000;
		while (total < maxSteps && !this.cpu.terminated && !this.cpu.halted) {
			const stepCount = Math.min(chunk, maxSteps - total);
			const res = this.stepFrame(stepCount);
			total += res.executed;
			if (res.executed === 0) break;
		}
		return {
			executed: total,
			halted: this.cpu.halted,
			terminated: this.cpu.terminated,
			exitCode: this.cpu.exitCode,
		};
	}

	injectKey(scancode: number, ascii: number): void {
		this.bios.enqueueBiosKey(scancode, ascii);
		this.cpu.halted = false;
	}

	injectHardwareScancode(scancode: number): void {
		this.memory.pushHardwareScancode(scancode);
		this.cpu.halted = false;
	}

	injectMouse(x: number, y: number, buttons: number): void {
		this.bios.updateMouse(x, y, buttons, this.cpu);
	}

	getVideoFrame(): VideoFrame {
		return this.vga.renderRgba();
	}

	getConsoleOutput(): string {
		return this.bios.consoleOutput;
	}
}
