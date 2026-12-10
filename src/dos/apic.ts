// vibeDOS Local APIC (0xFEE00000) and I/O APIC (0xFEC00000) MMIO devices for SMP guest support.

import type { DosMemory, MmioHandler } from './memory';

export const LOCAL_APIC_BASE = 0xFEE00000;
export const LOCAL_APIC_SIZE = 0x1000;

export const IO_APIC_BASE = 0xFEC00000;
export const IO_APIC_SIZE = 0x1000;

export const APIC_DELIVERY_FIXED = 0;
export const APIC_DELIVERY_INIT = 5;
export const APIC_DELIVERY_SIPI = 6;

export const APIC_SHORTHAND_NONE = 0;
export const APIC_SHORTHAND_SELF = 1;
export const APIC_SHORTHAND_ALL_INCL = 2;
export const APIC_SHORTHAND_ALL_EXCL = 3;

export type LocalApicIpiHandler = (
	destApicId: number,
	deliveryMode: number,
	vector: number,
	shorthand: number,
) => void;

export interface LocalApicState {
	apicId: number;
	tpr: number;
	ldr: number;
	dfr: number;
	svr: number;
	isr: number[];
	tmr: number[];
	irr: number[];
	esr: number;
	icrLo: number;
	icrHi: number;
	lvtTimer: number;
	lvtThermal: number;
	lvtPerf: number;
	lvtLint0: number;
	lvtLint1: number;
	lvtError: number;
	timerInitialCount: number;
	timerCurrentCount: number;
	timerDivideConfig: number;
}

export class LocalApic implements MmioHandler {
	apicId: number;
	onIpi?: LocalApicIpiHandler;

	tpr = 0;
	ldr = 0;
	dfr = 0xFFFFFFFF;
	svr = 0x000000FF;
	readonly isr = new Uint32Array(8);
	readonly tmr = new Uint32Array(8);
	readonly irr = new Uint32Array(8);
	esr = 0;
	icrLo = 0;
	icrHi = 0;
	lvtTimer = 0x00010000;
	lvtThermal = 0x00010000;
	lvtPerf = 0x00010000;
	lvtLint0 = 0x00010000;
	lvtLint1 = 0x00010000;
	lvtError = 0x00010000;
	timerInitialCount = 0;
	timerCurrentCount = 0;
	timerDivideConfig = 0;

	constructor(apicId = 0, onIpi?: LocalApicIpiHandler) {
		this.apicId = apicId & 0xFF;
		this.onIpi = onIpi;
	}

	reset(): void {
		this.tpr = 0;
		this.ldr = 0;
		this.dfr = 0xFFFFFFFF;
		this.svr = 0x000000FF;
		this.isr.fill(0);
		this.tmr.fill(0);
		this.irr.fill(0);
		this.esr = 0;
		this.icrLo = 0;
		this.icrHi = 0;
		this.lvtTimer = 0x00010000;
		this.lvtThermal = 0x00010000;
		this.lvtPerf = 0x00010000;
		this.lvtLint0 = 0x00010000;
		this.lvtLint1 = 0x00010000;
		this.lvtError = 0x00010000;
		this.timerInitialCount = 0;
		this.timerCurrentCount = 0;
		this.timerDivideConfig = 0;
	}

	attachToMemory(memory: DosMemory, base = LOCAL_APIC_BASE): void {
		memory.registerMmio(base, LOCAL_APIC_SIZE, this);
	}

	private clearHighestIsr(): void {
		for (let i = 7; i >= 0; i--) {
			const word = this.isr[i];
			if (word !== 0) {
				for (let bit = 31; bit >= 0; bit--) {
					if ((word & (1 << bit)) !== 0) {
						this.isr[i] = (word & ~(1 << bit)) >>> 0;
						return;
					}
				}
			}
		}
	}

	read32(offset: number): number {
		const reg = offset & 0xFF0;
		if (reg >= 0x100 && reg <= 0x170) {
			return this.isr[(reg - 0x100) >>> 4] >>> 0;
		}
		if (reg >= 0x180 && reg <= 0x1F0) {
			return this.tmr[(reg - 0x180) >>> 4] >>> 0;
		}
		if (reg >= 0x200 && reg <= 0x270) {
			return this.irr[(reg - 0x200) >>> 4] >>> 0;
		}
		switch (reg) {
			case 0x020:
				return ((this.apicId & 0xFF) << 24) >>> 0;
			case 0x030:
				return 0x00050014;
			case 0x080:
				return this.tpr >>> 0;
			case 0x090:
				return 0;
			case 0x0A0:
				return this.tpr >>> 0;
			case 0x0B0:
				return 0;
			case 0x0D0:
				return this.ldr >>> 0;
			case 0x0E0:
				return this.dfr >>> 0;
			case 0x0F0:
				return this.svr >>> 0;
			case 0x280:
				return this.esr >>> 0;
			case 0x300:
				return this.icrLo >>> 0;
			case 0x310:
				return this.icrHi >>> 0;
			case 0x320:
				return this.lvtTimer >>> 0;
			case 0x330:
				return this.lvtThermal >>> 0;
			case 0x340:
				return this.lvtPerf >>> 0;
			case 0x350:
				return this.lvtLint0 >>> 0;
			case 0x360:
				return this.lvtLint1 >>> 0;
			case 0x370:
				return this.lvtError >>> 0;
			case 0x380:
				return this.timerInitialCount >>> 0;
			case 0x390:
				return this.timerCurrentCount >>> 0;
			case 0x3E0:
				return this.timerDivideConfig >>> 0;
			default:
				return 0;
		}
	}

	write32(offset: number, value: number): void {
		const reg = offset & 0xFF0;
		const v = value >>> 0;
		switch (reg) {
			case 0x020:
				this.apicId = (v >>> 24) & 0xFF;
				return;
			case 0x080:
				this.tpr = v & 0xFF;
				return;
			case 0x0B0:
				this.clearHighestIsr();
				return;
			case 0x0D0:
				this.ldr = (v & 0xFF000000) >>> 0;
				return;
			case 0x0E0:
				this.dfr = (v | 0x0FFFFFFF) >>> 0;
				return;
			case 0x0F0:
				this.svr = (v & 0x00001FFF) >>> 0;
				return;
			case 0x280:
				this.esr = 0;
				return;
			case 0x300: {
				// Clear Delivery Status bit (12) so guests polling ICR_LO see immediate delivery.
				this.icrLo = (v & ~(1 << 12)) >>> 0;
				const vector = v & 0xFF;
				const deliveryMode = (v >>> 8) & 0x07;
				const shorthand = (v >>> 18) & 0x03;
				const destApicId = (this.icrHi >>> 24) & 0xFF;
				// Skip INIT Level De-assert (deliveryMode=5, level=0, triggerMode=1).
				const isInitDeassert = deliveryMode === APIC_DELIVERY_INIT && ((v >>> 14) & 0x03) === 0x02;
				if (!isInitDeassert && this.onIpi) {
					this.onIpi(destApicId, deliveryMode, vector, shorthand);
				}
				return;
			}
			case 0x310:
				this.icrHi = (v & 0xFF000000) >>> 0;
				return;
			case 0x320:
				this.lvtTimer = v;
				return;
			case 0x330:
				this.lvtThermal = v;
				return;
			case 0x340:
				this.lvtPerf = v;
				return;
			case 0x350:
				this.lvtLint0 = v;
				return;
			case 0x360:
				this.lvtLint1 = v;
				return;
			case 0x370:
				this.lvtError = v;
				return;
			case 0x380:
				this.timerInitialCount = v;
				this.timerCurrentCount = v;
				return;
			case 0x3E0:
				this.timerDivideConfig = v & 0x0B;
				return;
			default:
				return;
		}
	}

	read8(offset: number): number {
		const word = this.read32(offset & ~3);
		return (word >>> ((offset & 3) * 8)) & 0xFF;
	}

	read16(offset: number): number {
		const word = this.read32(offset & ~3);
		return (word >>> ((offset & 3) * 8)) & 0xFFFF;
	}

	write8(offset: number, value: number): void {
		const aligned = offset & ~3;
		const shift = (offset & 3) * 8;
		const cur = this.read32(aligned);
		const next = ((cur & ~(0xFF << shift)) | ((value & 0xFF) << shift)) >>> 0;
		this.write32(aligned, next);
	}

	write16(offset: number, value: number): void {
		const aligned = offset & ~3;
		const shift = (offset & 3) * 8;
		const cur = this.read32(aligned);
		const next = ((cur & ~(0xFFFF << shift)) | ((value & 0xFFFF) << shift)) >>> 0;
		this.write32(aligned, next);
	}

	exportState(): LocalApicState {
		return {
			apicId: this.apicId,
			tpr: this.tpr,
			ldr: this.ldr,
			dfr: this.dfr,
			svr: this.svr,
			isr: Array.from(this.isr),
			tmr: Array.from(this.tmr),
			irr: Array.from(this.irr),
			esr: this.esr,
			icrLo: this.icrLo,
			icrHi: this.icrHi,
			lvtTimer: this.lvtTimer,
			lvtThermal: this.lvtThermal,
			lvtPerf: this.lvtPerf,
			lvtLint0: this.lvtLint0,
			lvtLint1: this.lvtLint1,
			lvtError: this.lvtError,
			timerInitialCount: this.timerInitialCount,
			timerCurrentCount: this.timerCurrentCount,
			timerDivideConfig: this.timerDivideConfig,
		};
	}

	importState(state: Partial<LocalApicState>): void {
		this.apicId = (state.apicId ?? 0) & 0xFF;
		this.tpr = (state.tpr ?? 0) & 0xFF;
		this.ldr = (state.ldr ?? 0) >>> 0;
		this.dfr = (state.dfr ?? 0xFFFFFFFF) >>> 0;
		this.svr = (state.svr ?? 0x000000FF) >>> 0;
		for (let i = 0; i < 8; i++) {
			this.isr[i] = (state.isr?.[i] ?? 0) >>> 0;
			this.tmr[i] = (state.tmr?.[i] ?? 0) >>> 0;
			this.irr[i] = (state.irr?.[i] ?? 0) >>> 0;
		}
		this.esr = (state.esr ?? 0) >>> 0;
		this.icrLo = (state.icrLo ?? 0) >>> 0;
		this.icrHi = (state.icrHi ?? 0) >>> 0;
		this.lvtTimer = (state.lvtTimer ?? 0x00010000) >>> 0;
		this.lvtThermal = (state.lvtThermal ?? 0x00010000) >>> 0;
		this.lvtPerf = (state.lvtPerf ?? 0x00010000) >>> 0;
		this.lvtLint0 = (state.lvtLint0 ?? 0x00010000) >>> 0;
		this.lvtLint1 = (state.lvtLint1 ?? 0x00010000) >>> 0;
		this.lvtError = (state.lvtError ?? 0x00010000) >>> 0;
		this.timerInitialCount = (state.timerInitialCount ?? 0) >>> 0;
		this.timerCurrentCount = (state.timerCurrentCount ?? 0) >>> 0;
		this.timerDivideConfig = (state.timerDivideConfig ?? 0) & 0x0B;
	}
}

export interface IoApicState {
	ioApicId: number;
	regSel: number;
	redirLo: number[];
	redirHi: number[];
}

export class IoApic implements MmioHandler {
	static readonly NUM_ENTRIES = 24;

	ioApicId: number;
	regSel = 0;
	readonly redirLo = new Uint32Array(IoApic.NUM_ENTRIES);
	readonly redirHi = new Uint32Array(IoApic.NUM_ENTRIES);

	constructor(ioApicId = 0) {
		this.ioApicId = ioApicId & 0x0F;
		this.reset();
	}

	reset(): void {
		this.regSel = 0;
		this.redirLo.fill(0x00010000); // Masked by default
		this.redirHi.fill(0);
	}

	attachToMemory(memory: DosMemory, base = IO_APIC_BASE): void {
		memory.registerMmio(base, IO_APIC_SIZE, this);
	}

	private readIndirect(sel: number): number {
		if (sel === 0x00) {
			return ((this.ioApicId & 0x0F) << 24) >>> 0;
		}
		if (sel === 0x01) {
			// Version 0x11, Max Redirection Entry = 23 (24 entries)
			return 0x00170011;
		}
		if (sel === 0x02) {
			return ((this.ioApicId & 0x0F) << 24) >>> 0;
		}
		if (sel >= 0x10 && sel <= 0x3F) {
			const idx = (sel - 0x10) >>> 1;
			if (idx < IoApic.NUM_ENTRIES) {
				return ((sel & 1) === 0 ? this.redirLo[idx] : this.redirHi[idx]) >>> 0;
			}
		}
		return 0;
	}

	private writeIndirect(sel: number, value: number): void {
		const v = value >>> 0;
		if (sel === 0x00) {
			this.ioApicId = (v >>> 24) & 0x0F;
			return;
		}
		if (sel >= 0x10 && sel <= 0x3F) {
			const idx = (sel - 0x10) >>> 1;
			if (idx < IoApic.NUM_ENTRIES) {
				if ((sel & 1) === 0) {
					this.redirLo[idx] = v;
				} else {
					this.redirHi[idx] = (v & 0xFF000000) >>> 0;
				}
			}
		}
	}

	read32(offset: number): number {
		const reg = offset & 0xFF0;
		if (reg === 0x00) {
			return this.regSel & 0xFF;
		}
		if (reg === 0x10) {
			return this.readIndirect(this.regSel);
		}
		return 0;
	}

	write32(offset: number, value: number): void {
		const reg = offset & 0xFF0;
		if (reg === 0x00) {
			this.regSel = value & 0xFF;
			return;
		}
		if (reg === 0x10) {
			this.writeIndirect(this.regSel, value);
		}
	}

	read8(offset: number): number {
		const word = this.read32(offset & ~3);
		return (word >>> ((offset & 3) * 8)) & 0xFF;
	}

	read16(offset: number): number {
		const word = this.read32(offset & ~3);
		return (word >>> ((offset & 3) * 8)) & 0xFFFF;
	}

	write8(offset: number, value: number): void {
		const aligned = offset & ~3;
		const shift = (offset & 3) * 8;
		const cur = this.read32(aligned);
		const next = ((cur & ~(0xFF << shift)) | ((value & 0xFF) << shift)) >>> 0;
		this.write32(aligned, next);
	}

	write16(offset: number, value: number): void {
		const aligned = offset & ~3;
		const shift = (offset & 3) * 8;
		const cur = this.read32(aligned);
		const next = ((cur & ~(0xFFFF << shift)) | ((value & 0xFFFF) << shift)) >>> 0;
		this.write32(aligned, next);
	}

	exportState(): IoApicState {
		return {
			ioApicId: this.ioApicId,
			regSel: this.regSel,
			redirLo: Array.from(this.redirLo),
			redirHi: Array.from(this.redirHi),
		};
	}

	importState(state: Partial<IoApicState>): void {
		this.ioApicId = (state.ioApicId ?? 0) & 0x0F;
		this.regSel = (state.regSel ?? 0) & 0xFF;
		for (let i = 0; i < IoApic.NUM_ENTRIES; i++) {
			this.redirLo[i] = (state.redirLo?.[i] ?? 0x00010000) >>> 0;
			this.redirHi[i] = (state.redirHi?.[i] ?? 0) >>> 0;
		}
	}
}
