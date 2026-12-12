// Microsoft Serial Mouse (COM1 8250/16550 UART, 0x3F8..0x3FF, IRQ4)
// and Microsoft Bus/InPort Mouse (0x23C..0x23F, IRQ5) for vibeDOS.

import { BDA_EQUIPMENT, type DosMemory, type IoPortHandler } from './memory';
import { MAX_UNACCEL_MOUSE_STEP, SubpixelDeltaAccumulator, splitMouseDelta } from './mouseSync';

const MAX_RX_QUEUE = 4095; // Multiple of 3 (1365 3-byte MS Serial Mouse packets)
const MAX_INPORT_ACCUM = 4096;

function clampStep(v: number, limit: number): number {
	const n = Math.trunc(v);
	if (n > limit) return limit;
	if (n < -limit) return -limit;
	return n;
}

export class SerialMouse implements IoPortHandler {
	readonly basePort: number;
	readonly irq: number;

	private memory: DosMemory | null = null;
	private readonly rxQueue: number[] = [];

	// 8250/16550 UART registers
	private dll = 0x60; // 1200 baud default divisor (115200 / 1200 = 96 = 0x60)
	private dlm = 0x00;
	private ier = 0x00; // Interrupt Enable Register
	private lcr = 0x02; // Line Control Register (7N1 default for MS Serial Mouse)
	private mcr = 0x00; // Modem Control Register
	private scr = 0x00; // Scratch Register
	private threIntPending = false;

	private lastButtons = 0;
	private initEpoch = 0;
	private mouseAttached: boolean;
	private readonly frac = new SubpixelDeltaAccumulator();

	constructor(basePort = 0x3F8, irq = 4, mouseAttached = true) {
		this.basePort = basePort & 0xFFFF;
		this.irq = irq;
		this.mouseAttached = mouseAttached;
	}

	setMouseAttached(attached: boolean): void {
		this.mouseAttached = attached;
		if (!attached) {
			this.rxQueue.length = 0;
			this.frac.reset();
			this.updateIrq();
		}
	}

	isMouseAttached(): boolean {
		return this.mouseAttached;
	}

	attachToMemory(memory: DosMemory): void {
		this.memory = memory;
		memory.registerIoPortRange(this.basePort, this.basePort + 7, this);

		// Populate BDA COM1 port entry (0x0040:0x0000) and equipment word serial count
		if (this.basePort === 0x3F8) {
			memory.write16(0x0400, 0x03F8);
		} else if (this.basePort === 0x2F8) {
			memory.write16(0x0402, 0x02F8);
		}
		const eq = memory.read16(BDA_EQUIPMENT);
		const serialCount = (eq >> 9) & 0x07;
		if (serialCount === 0) {
			memory.write16(BDA_EQUIPMENT, (eq & ~0x0E00) | (1 << 9));
		}
	}

	reset(): void {
		this.rxQueue.length = 0;
		this.dll = 0x60;
		this.dlm = 0x00;
		this.ier = 0x00;
		this.lcr = 0x02;
		this.mcr = 0x00;
		this.scr = 0x00;
		this.threIntPending = false;
		this.lastButtons = 0;
		this.frac.reset();
	}

	isListening(): boolean {
		return this.mouseAttached && (this.ier & 0x01) !== 0;
	}

	hasPendingPacket(): boolean {
		return this.rxQueue.length > 0;
	}

	getInitEpoch(): number {
		return this.initEpoch;
	}

	resetFraction(): void {
		this.frac.reset();
	}

	private enqueueRx(byte: number): void {
		if (this.rxQueue.length >= MAX_RX_QUEUE) {
			this.rxQueue.shift();
		}
		this.rxQueue.push(byte & 0xFF);
	}

	private enqueuePacket(b0: number, b1: number, b2: number): void {
		while (this.rxQueue.length + 3 > MAX_RX_QUEUE) {
			// Preserve any partial in-flight 3-byte packet (or 'M' byte) at the front plus the
			// next byte visible to LSR polling, and drop the oldest complete queued packet.
			const rem = this.rxQueue.length % 3;
			const skip = rem > 0 ? rem : 3;
			if (this.rxQueue.length >= skip + 3) {
				this.rxQueue.splice(skip, 3);
			} else {
				break;
			}
		}
		this.rxQueue.push(b0 & 0xFF, b1 & 0xFF, b2 & 0xFF);
	}

	tick(): void {
		if (!this.memory || !this.isListening() || this.rxQueue.length === 0 || (this.mcr & 0x08) === 0) {
			return;
		}
		if (this.irq < 8 && (this.memory.picMaster.isr & (1 << this.irq)) !== 0) {
			return;
		}
		this.memory.raiseIrq(this.irq);
	}

	private updateIrq(): void {
		if (!this.memory) return;
		// On PC 8250/16550A UART hardware, MCR bit 3 (OUT2) gates the IRQ output to the PIC.
		const rdaPending = (this.ier & 0x01) !== 0 && this.rxQueue.length > 0;
		const threPending = (this.ier & 0x02) !== 0 && this.threIntPending;
		if ((this.mcr & 0x08) !== 0 && (rdaPending || threPending)) {
			this.memory.raiseIrq(this.irq);
		} else {
			this.memory.lowerIrq(this.irq);
		}
	}

	// Standard 2-button Microsoft Serial Mouse 3-byte packet (buttons: bit0=left, bit1=right)
	onPointerMove(
		dx: number,
		dy: number,
		buttons: number,
		maxStep = MAX_UNACCEL_MOUSE_STEP,
	): void {
		if (!this.mouseAttached) return;
		const prevButtons = this.lastButtons;
		const btn = buttons & 0x03;
		const { dx: ix, dy: iy } = this.frac.add(dx, dy);

		if (ix === 0 && iy === 0 && btn === prevButtons) {
			return;
		}
		this.lastButtons = btn;

		const steps = ix === 0 && iy === 0
			? [{ dx: 0, dy: 0 }]
			: splitMouseDelta(ix, iy, Math.min(127, Math.max(1, Math.trunc(maxStep))));

		// Split deltas into <= 3-mickey micro-steps so Windows 1.01/3.1 MOUSE.DRV never triggers
		// 2x mouse acceleration, keeping 1 mickey = 1 guest pixel in sync with the host cursor.
		for (let i = 0; i < steps.length; i++) {
			const step = steps[i];
			const stepBtn = i === steps.length - 1 ? btn : prevButtons;
			const bx = step.dx & 0xFF;
			const by = step.dy & 0xFF;
			const left = (stepBtn & 0x01) ? 1 : 0;
			const right = (stepBtn & 0x02) ? 1 : 0;

			const byte0 =
				0x40 |
				(left << 5) |
				(right << 4) |
				(((by >> 6) & 0x03) << 2) |
				((bx >> 6) & 0x03);
			const byte1 = bx & 0x3F;
			const byte2 = by & 0x3F;

			this.enqueuePacket(byte0, byte1, byte2);
		}

		this.updateIrq();
	}

	in8(port: number): number {
		const reg = (port - this.basePort) & 0x07;
		const dlab = (this.lcr & 0x80) !== 0;

		switch (reg) {
			case 0: {
				if (dlab) return this.dll;
				const byte = this.rxQueue.length > 0 ? (this.rxQueue.shift() as number) : 0x00;
				// Update IRQ4 line (re-raise if bytes remain, lower if RX queue drained)
				this.updateIrq();
				return byte;
			}
			case 1:
				return dlab ? this.dlm : this.ier;
			case 2: {
				// IIR (Interrupt Identification Register)
				if ((this.ier & 0x01) !== 0 && this.rxQueue.length > 0) {
					return 0x04; // Received Data Available
				}
				if ((this.ier & 0x02) !== 0 && this.threIntPending) {
					this.threIntPending = false;
					this.updateIrq();
					return 0x02; // Transmitter Holding Register Empty
				}
				return 0x01; // No interrupt pending
			}
			case 3:
				return this.lcr;
			case 4:
				return this.mcr;
			case 5:
				// LSR: THR empty (0x20), Transmitter empty (0x40), Data Ready (0x01)
				return 0x60 | (this.rxQueue.length > 0 ? 0x01 : 0x00);
			case 6: {
				// MSR: reflect MCR in loopback mode, otherwise CTS + DSR asserted only when a mouse is attached
				if (this.mcr & 0x10) {
					return (
						((this.mcr & 0x02) ? 0x10 : 0) |
						((this.mcr & 0x01) ? 0x20 : 0) |
						((this.mcr & 0x04) ? 0x40 : 0) |
						((this.mcr & 0x08) ? 0x80 : 0)
					);
				}
				return this.mouseAttached ? 0x30 : 0x00;
			}
			case 7:
				return this.scr;
			default:
				return 0xFF;
		}
	}

	out8(port: number, value: number): void {
		const v = value & 0xFF;
		const reg = (port - this.basePort) & 0x07;
		const dlab = (this.lcr & 0x80) !== 0;

		switch (reg) {
			case 0:
				if (dlab) {
					this.dll = v;
				} else if (this.mcr & 0x10) {
					// UART loopback mode
					this.enqueueRx(v);
					this.updateIrq();
				} else {
					// Transmit immediately completes
					this.threIntPending = true;
					this.updateIrq();
				}
				return;
			case 1:
				if (dlab) {
					this.dlm = v;
				} else {
					const prevIer = this.ier;
					this.ier = v & 0x0F;
					if ((this.ier & 0x02) !== 0 && (prevIer & 0x02) === 0) {
						this.threIntPending = true;
					}
					this.updateIrq();
				}
				return;
			case 2:
				// FCR (FIFO Control Register)
				if (v & 0x02) {
					this.rxQueue.length = 0;
					this.updateIrq();
				}
				return;
			case 3:
				this.lcr = v;
				return;
			case 4: {
				const prevMcr = this.mcr;
				this.mcr = v & 0x1F;
				const wasPowered = (prevMcr & 0x03) === 0x03;
				const nowPowered = (this.mcr & 0x03) === 0x03;
				const rtsRose = (prevMcr & 0x02) === 0 && (this.mcr & 0x02) !== 0;
				// Microsoft Serial Mouse emits 'M' (0x4D) when RTS/DTR transitions low->high
				if (this.mouseAttached && ((!wasPowered && nowPowered) || rtsRose)) {
					this.rxQueue.length = 0;
					this.frac.reset();
					this.initEpoch++;
					this.enqueueRx(0x4D);
				}
				this.updateIrq();
				return;
			}
			case 7:
				this.scr = v;
				return;
		}
	}

	exportState(): {
		rxQueue: number[];
		dll: number;
		dlm: number;
		ier: number;
		lcr: number;
		mcr: number;
		scr: number;
		threIntPending: boolean;
		lastButtons: number;
		mouseAttached: boolean;
	} {
		return {
			rxQueue: this.rxQueue.slice(),
			dll: this.dll & 0xFF,
			dlm: this.dlm & 0xFF,
			ier: this.ier & 0xFF,
			lcr: this.lcr & 0xFF,
			mcr: this.mcr & 0xFF,
			scr: this.scr & 0xFF,
			threIntPending: this.threIntPending,
			lastButtons: this.lastButtons & 0x03,
			mouseAttached: this.mouseAttached,
		};
	}

	importState(state: Omit<ReturnType<SerialMouse['exportState']>, 'mouseAttached'> & { mouseAttached?: boolean }): void {
		this.rxQueue.length = 0;
		for (const b of state.rxQueue) this.rxQueue.push(b & 0xFF);
		this.dll = state.dll & 0xFF;
		this.dlm = state.dlm & 0xFF;
		this.ier = state.ier & 0xFF;
		this.lcr = state.lcr & 0xFF;
		this.mcr = state.mcr & 0xFF;
		this.scr = state.scr & 0xFF;
		this.threIntPending = Boolean(state.threIntPending);
		this.lastButtons = state.lastButtons & 0x03;
		if (typeof state.mouseAttached === 'boolean') {
			this.mouseAttached = state.mouseAttached;
		}
		this.frac.reset();
		this.initEpoch++;
	}
}

// Microsoft Bus / InPort Mouse (0x23C..0x23F, IRQ5)
export class InPortMouse implements IoPortHandler {
	readonly basePort: number;
	readonly irq: number;

	private memory: DosMemory | null = null;
	private addrReg = 0;
	private modeReg = 0;
	private idToggle = false;

	private accumDx = 0;
	private accumDy = 0;
	private buttons = 0;
	private lastLatchedButtons = 0;
	private latchedStatus = 0;
	private latchedDx = 0;
	private latchedDy = 0;
	private mouseAttached: boolean;
	private readonly frac = new SubpixelDeltaAccumulator();

	constructor(basePort = 0x23C, irq = 5, mouseAttached = true) {
		this.basePort = basePort & 0xFFFF;
		this.irq = irq;
		this.mouseAttached = mouseAttached;
	}

	setMouseAttached(attached: boolean): void {
		this.mouseAttached = attached;
		if (!attached) {
			this.reset();
		}
	}

	isMouseAttached(): boolean {
		return this.mouseAttached;
	}

	attachToMemory(memory: DosMemory): void {
		this.memory = memory;
		memory.registerIoPortRange(this.basePort, this.basePort + 3, this);
	}

	reset(): void {
		this.addrReg = 0;
		this.modeReg = 0;
		this.idToggle = false;
		this.accumDx = 0;
		this.accumDy = 0;
		this.buttons = 0;
		this.lastLatchedButtons = 0;
		this.latchedStatus = 0;
		this.latchedDx = 0;
		this.latchedDy = 0;
		this.frac.reset();
	}

	isListening(): boolean {
		return this.mouseAttached && (this.modeReg & 0x19) !== 0;
	}

	resetFraction(): void {
		this.frac.reset();
	}

	private buildStatusByte(moved: boolean, buttons: number, prevButtons: number): number {
		const leftNow = (buttons & 0x01) !== 0;
		const rightNow = (buttons & 0x02) !== 0;
		const midNow = (buttons & 0x04) !== 0;
		const leftPrev = (prevButtons & 0x01) !== 0;
		const rightPrev = (prevButtons & 0x02) !== 0;
		const midPrev = (prevButtons & 0x04) !== 0;
		return (
			(moved ? 0x40 : 0) |
			(leftNow !== leftPrev ? 0x20 : 0) |
			(midNow !== midPrev ? 0x10 : 0) |
			(rightNow !== rightPrev ? 0x08 : 0) |
			(leftNow ? 0x04 : 0) |
			(midNow ? 0x02 : 0) |
			(rightNow ? 0x01 : 0)
		);
	}

	tick(): void {
		if (!this.mouseAttached || !this.memory) return;
		if ((this.modeReg & 0x20) !== 0) return; // HOLD active: ISR is currently reading latched data
		if ((this.modeReg & 0x19) === 0) return; // Interrupts disabled
		if (this.accumDx === 0 && this.accumDy === 0 && this.buttons === this.lastLatchedButtons) {
			return;
		}
		if (this.irq < 8 && (this.memory.picMaster.isr & (1 << this.irq)) !== 0) {
			return; // Previous IRQ5 ISR still in service
		}
		this.memory.raiseIrq(this.irq);
	}

	onPointerMove(dx: number, dy: number, buttons: number): void {
		if (!this.mouseAttached) return;
		const btn = buttons & 0x07;
		const { dx: ix, dy: iy } = this.frac.add(dx, dy);
		this.accumDx = clampStep(this.accumDx + ix, MAX_INPORT_ACCUM);
		this.accumDy = clampStep(this.accumDy + iy, MAX_INPORT_ACCUM);
		this.buttons = btn;

		if ((this.modeReg & 0x20) === 0) {
			// Not held: expose full signed 8-bit InPort step so Windows 1.0x/2.0x bus mouse
			// moves instantaneously without multi-second 3px/IRQ lag.
			const stepX = clampStep(this.accumDx, 127);
			const stepY = clampStep(this.accumDy, 127);
			const moved = stepX !== 0 || stepY !== 0;
			this.latchedStatus = this.buildStatusByte(moved, btn, this.lastLatchedButtons);
			this.latchedDx = stepX & 0xFF;
			this.latchedDy = stepY & 0xFF;
		}

		// Raise IRQ5 when data or timer interrupts are enabled (modeReg bit 0, bit 3, or bit 4)
		if (this.memory && (this.modeReg & 0x19) !== 0) {
			this.memory.raiseIrq(this.irq);
		}
	}

	in8(port: number): number {
		if (!this.mouseAttached) return 0xFF;
		const reg = (port - this.basePort) & 0x03;
		switch (reg) {
			case 0:
				return this.addrReg;
			case 1: {
				switch (this.addrReg & 0x07) {
					case 0:
						return this.latchedStatus;
					case 1:
						return this.latchedDx;
					case 2:
						return this.latchedDy;
					case 7:
						return this.modeReg;
					default:
						return 0x00;
				}
			}
			case 2: {
				// Microsoft InPort ID signature alternates 0xDE and 0x12
				this.idToggle = !this.idToggle;
				return this.idToggle ? 0xDE : 0x12;
			}
			case 3:
				return 0x00;
			default:
				return 0xFF;
		}
	}

	out8(port: number, value: number): void {
		if (!this.mouseAttached) return;
		const v = value & 0xFF;
		const reg = (port - this.basePort) & 0x03;
		if (reg === 0) {
			if (v & 0x80) {
				// Reset InPort chip
				this.reset();
			} else {
				this.addrReg = v & 0x07;
			}
			return;
		}
		if (reg === 1 && (this.addrReg & 0x07) === 7) {
			const prevHold = (this.modeReg & 0x20) !== 0;
			const nextHold = (v & 0x20) !== 0;
			if (!prevHold && nextHold) {
				// Latch full signed 8-bit InPort step (-127..127) on hold 0->1 for instant response.
				const stepX = clampStep(this.accumDx, 127);
				const stepY = clampStep(this.accumDy, 127);
				const moved = stepX !== 0 || stepY !== 0;
				this.latchedStatus = this.buildStatusByte(moved, this.buttons, this.lastLatchedButtons);
				this.lastLatchedButtons = this.buttons;
				this.latchedDx = stepX & 0xFF;
				this.latchedDy = stepY & 0xFF;
				this.accumDx -= stepX;
				this.accumDy -= stepY;
			}
			this.modeReg = v;
			// When a driver probes the InPort IRQ line using timer/test interrupt mode:
			// 0x16 asserts the IRQ pin high, and 0x10 / 0x00 deasserts it low so PIC IRR
			// polling detects IRQ5 cleanly.
			if (this.memory) {
				if ((v & 0x10) !== 0 && (v & 0x07) >= 0x06) {
					this.memory.raiseIrq(this.irq);
				} else if ((v & 0x07) === 0x00 && this.irq < 8) {
					this.memory.picMaster.irr &= ~(1 << this.irq);
				}
				// Do NOT synchronously re-raise IRQ5 on HOLD release: Windows 1.01 MOUSE.DRV
				// sends PIC EOI + STI before releasing HOLD, so an immediate IRQ5 nests recursively
				// and overflows the 16-bit kernel stack into code. Remaining micro-steps drain via tick().
			}
		}
	}

	exportState(): {
		addrReg: number;
		modeReg: number;
		idToggle: boolean;
		accumDx: number;
		accumDy: number;
		buttons: number;
		lastLatchedButtons: number;
		latchedStatus: number;
		latchedDx: number;
		latchedDy: number;
		mouseAttached: boolean;
	} {
		return {
			addrReg: this.addrReg & 0x07,
			modeReg: this.modeReg & 0xFF,
			idToggle: this.idToggle,
			accumDx: this.accumDx,
			accumDy: this.accumDy,
			buttons: this.buttons & 0x07,
			lastLatchedButtons: this.lastLatchedButtons & 0x07,
			latchedStatus: this.latchedStatus & 0xFF,
			latchedDx: this.latchedDx & 0xFF,
			latchedDy: this.latchedDy & 0xFF,
			mouseAttached: this.mouseAttached,
		};
	}

	importState(state: Omit<ReturnType<InPortMouse['exportState']>, 'mouseAttached'> & { mouseAttached?: boolean }): void {
		this.addrReg = state.addrReg & 0x07;
		this.modeReg = state.modeReg & 0xFF;
		this.idToggle = Boolean(state.idToggle);
		this.accumDx = state.accumDx;
		this.accumDy = state.accumDy;
		this.buttons = state.buttons & 0x07;
		this.lastLatchedButtons = state.lastLatchedButtons & 0x07;
		this.latchedStatus = state.latchedStatus & 0xFF;
		this.latchedDx = state.latchedDx & 0xFF;
		this.latchedDy = state.latchedDy & 0xFF;
		if (typeof state.mouseAttached === 'boolean') {
			this.mouseAttached = state.mouseAttached;
		}
		this.frac.reset();
	}
}
