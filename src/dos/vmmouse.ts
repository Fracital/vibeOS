// VMware VMMouse backdoor device (I/O port 0x5658, magic 0x564D5868 'VMXh').
// Supports CMD_GETVERSION (10), CMD_ABSPOINTER_DATA (39), CMD_ABSPOINTER_STATUS (40),
// and CMD_ABSPOINTER_COMMAND (41) with exact 0..65535 absolute coordinates and buttons.

import type { DosMemory, IoPortHandler, VmportCpuContext } from './memory';

export const VMPORT_PORT = 0x5658;
export const VMMOUSE_MAGIC = 0x564D5868; // 'VMXh'
export const VMMOUSE_VERSION = 6;
export const VMMOUSE_VERSION_ID = 0x3442554A; // 'JUB4'

export const VMMOUSE_CMD_GETVERSION = 10;
export const VMMOUSE_CMD_ABSPOINTER_DATA = 39;
export const VMMOUSE_CMD_ABSPOINTER_STATUS = 40;
export const VMMOUSE_CMD_ABSPOINTER_COMMAND = 41;

export const VMMOUSE_SUBCMD_ENABLE = 0x45414552;
export const VMMOUSE_SUBCMD_DISABLE = 0x000000F5;
export const VMMOUSE_SUBCMD_REQUEST_ABSOLUTE = 0x53424152;
export const VMMOUSE_SUBCMD_REQUEST_RELATIVE = 0x454C4552;

export const VMMOUSE_LEFT_BUTTON = 0x20;
export const VMMOUSE_RIGHT_BUTTON = 0x10;
export const VMMOUSE_MIDDLE_BUTTON = 0x08;
export const VMMOUSE_RELATIVE_PACKET = 0x00010000;
export const VMMOUSE_ERROR_STATUS = 0xFFFF0000;

const VMMOUSE_QUEUE_MAX_WORDS = 1024;

export interface VmMouseState {
	enabled: boolean;
	absolute: boolean;
	status: number;
	queue: number[];
	lastX: number;
	lastY: number;
	lastButtons: number;
}

export function scaleToVmMouseCoord(coord: number, screenSize: number): number {
	const span = Math.trunc(screenSize) - 1;
	if (span <= 0) return 0;
	const clamped = Math.max(0, Math.min(span, Math.round(coord)));
	return Math.max(0, Math.min(0xFFFF, Math.round((clamped * 0xFFFF) / span)));
}

export function encodeVmMouseButtons(buttons: number, relative = false): number {
	let flags = relative ? VMMOUSE_RELATIVE_PACKET : 0;
	if ((buttons & 0x01) !== 0) flags |= VMMOUSE_LEFT_BUTTON;
	if ((buttons & 0x02) !== 0) flags |= VMMOUSE_RIGHT_BUTTON;
	if ((buttons & 0x04) !== 0) flags |= VMMOUSE_MIDDLE_BUTTON;
	return flags >>> 0;
}

export class VmMouse implements IoPortHandler {
	private memory: DosMemory | null = null;
	private enabled = false;
	private absolute = false;
	private status = 0xFFFF;
	private readonly queue: number[] = [];
	private lastX = 0;
	private lastY = 0;
	private lastButtons = 0;

	attachToMemory(memory: DosMemory): void {
		this.memory = memory;
		memory.registerIoPortRange(VMPORT_PORT, VMPORT_PORT + 3, this);
		memory.vmportHandler = (cpu: VmportCpuContext) => this.handleBackdoor(cpu);
	}

	reset(): void {
		this.enabled = false;
		this.absolute = false;
		this.status = 0xFFFF;
		this.queue.length = 0;
		this.lastX = 0;
		this.lastY = 0;
		this.lastButtons = 0;
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	isAbsoluteActive(): boolean {
		return this.enabled && this.absolute;
	}

	isRelativeRequested(): boolean {
		return this.enabled && !this.absolute;
	}

	getQueueLength(): number {
		return this.queue.length;
	}

	private pushWord(word: number): void {
		if (this.queue.length >= VMMOUSE_QUEUE_MAX_WORDS) {
			// Drop oldest 4-word event to keep latest pointer state fresh.
			this.queue.splice(0, Math.min(4, this.queue.length));
		}
		this.queue.push(word >>> 0);
	}

	// Queue a 4-word absolute pointer packet (0..65535 scaled x, y) and wake PS/2 IRQ12 if enabled.
	setAbsolutePosition(
		x: number,
		y: number,
		screenWidth: number,
		screenHeight: number,
		buttons: number,
		wheel = 0,
	): void {
		const sx = scaleToVmMouseCoord(x, screenWidth);
		const sy = scaleToVmMouseCoord(y, screenHeight);
		const btn = buttons & 0x07;
		const z = Math.max(-127, Math.min(127, Math.trunc(wheel))) | 0;
		this.lastX = sx;
		this.lastY = sy;
		this.lastButtons = btn;

		if (!this.enabled) return;

		const statusWord = encodeVmMouseButtons(btn, !this.absolute);
		this.pushWord(statusWord);
		this.pushWord(sx);
		this.pushWord(sy);
		this.pushWord(z >>> 0);

		// Wake guest VMMouse IRQ12 handler with a zero-delta PS/2 doorbell packet.
		if (this.memory && this.memory.isAuxEnabled() && this.memory.isAuxReporting()) {
			this.memory.pushPs2MousePacket(0, 0, btn);
		}
	}

	// Queue a 4-word packet flagged VMMOUSE_RELATIVE_PACKET (signed dx, dy) even while the guest
	// asked for absolute mode: guest drivers add it to their cursor as a plain delta, which kernel
	// cursor sync needs for its single-pixel nudge.
	// wheel: VMMouse Z, negative scrolls up
	pushRelativePacket(dx: number, dy: number, buttons: number, wheel = 0): void {
		if (!this.enabled) return;
		const btn = buttons & 0x07;
		this.lastButtons = btn;
		this.pushWord(encodeVmMouseButtons(btn, true));
		this.pushWord(Math.trunc(dx) >>> 0);
		this.pushWord(Math.trunc(dy) >>> 0);
		this.pushWord((Math.max(-127, Math.min(127, Math.trunc(wheel))) | 0) >>> 0);
		if (this.memory && this.memory.isAuxEnabled() && this.memory.isAuxReporting()) {
			this.memory.pushPs2MousePacket(0, 0, btn);
		}
	}

	handleBackdoor(cpu: VmportCpuContext): boolean {
		if ((cpu.eax >>> 0) !== VMMOUSE_MAGIC) {
			return false;
		}
		const cmd = cpu.ecx & 0xFFFF;
		switch (cmd) {
			case VMMOUSE_CMD_GETVERSION: {
				cpu.eax = VMMOUSE_VERSION;
				cpu.ebx = VMMOUSE_MAGIC;
				cpu.ecx = 0x00010000;
				return true;
			}
			case VMMOUSE_CMD_ABSPOINTER_STATUS: {
				if (this.status === 0xFFFF) {
					cpu.eax = VMMOUSE_ERROR_STATUS;
				} else {
					cpu.eax = (((this.status & 0xFFFF) << 16) | (this.queue.length & 0xFFFF)) >>> 0;
				}
				return true;
			}
			case VMMOUSE_CMD_ABSPOINTER_DATA: {
				const size = cpu.ebx & 0xFFFF;
				const words = Math.min(4, size);
				if (words >= 1) cpu.eax = (this.queue.shift() ?? 0) >>> 0;
				if (words >= 2) cpu.ebx = (this.queue.shift() ?? 0) >>> 0;
				if (words >= 3) cpu.ecx = (this.queue.shift() ?? 0) >>> 0;
				if (words >= 4) cpu.edx = (this.queue.shift() ?? 0) >>> 0;
				return true;
			}
			case VMMOUSE_CMD_ABSPOINTER_COMMAND: {
				const subcmd = cpu.ebx >>> 0;
				switch (subcmd) {
					case VMMOUSE_SUBCMD_ENABLE: {
						this.queue.length = 0;
						this.enabled = true;
						this.status = 0;
						this.pushWord(VMMOUSE_VERSION_ID);
						break;
					}
					case VMMOUSE_SUBCMD_DISABLE: {
						this.queue.length = 0;
						this.enabled = false;
						this.absolute = false;
						this.status = 0xFFFF;
						break;
					}
					case VMMOUSE_SUBCMD_REQUEST_ABSOLUTE: {
						this.enabled = true;
						this.absolute = true;
						this.status = 0;
						break;
					}
					case VMMOUSE_SUBCMD_REQUEST_RELATIVE: {
						this.enabled = true;
						this.absolute = false;
						this.status = 0;
						break;
					}
					default:
						break;
				}
				return true;
			}
			default:
				return false;
		}
	}

	in32(_port: number): number {
		return 0xFFFFFFFF;
	}

	out32(_port: number, _value: number): void {
		// Handled via Cpu16 vmportHandler when EAX === VMMOUSE_MAGIC.
	}

	exportState(): VmMouseState {
		return {
			enabled: this.enabled,
			absolute: this.absolute,
			status: this.status & 0xFFFF,
			queue: this.queue.slice(),
			lastX: this.lastX & 0xFFFF,
			lastY: this.lastY & 0xFFFF,
			lastButtons: this.lastButtons & 0x07,
		};
	}

	importState(state: Partial<VmMouseState> | null | undefined): void {
		if (!state) {
			this.reset();
			return;
		}
		this.enabled = Boolean(state.enabled);
		this.absolute = Boolean(state.absolute);
		this.status = typeof state.status === 'number' ? state.status & 0xFFFF : (this.enabled ? 0 : 0xFFFF);
		this.queue.length = 0;
		if (Array.isArray(state.queue)) {
			const limit = Math.min(VMMOUSE_QUEUE_MAX_WORDS, state.queue.length);
			for (let i = 0; i < limit; i++) {
				this.queue.push(state.queue[i] >>> 0);
			}
		}
		this.lastX = (state.lastX ?? 0) & 0xFFFF;
		this.lastY = (state.lastY ?? 0) & 0xFFFF;
		this.lastButtons = (state.lastButtons ?? 0) & 0x07;
	}
}
