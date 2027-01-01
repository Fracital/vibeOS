// vibeDOS Local APIC (0xFEE00000) and I/O APIC (0xFEC00000) MMIO devices for SMP guest support.

import type { DosMemory, MmioHandler } from './memory';
import type { HyperVApicAssistPage } from './hypervisorWasm';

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

export type LocalApicEoiHandler = (vector: number) => void;

export type IoApicDeliverHandler = (
	vector: number,
	dest: number,
	destMode: number,
	deliveryMode: number,
	levelTriggered: boolean,
) => void;

const TIMER_DIVISORS = [2, 4, 8, 16, 32, 64, 128, 1] as const;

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
	timerCycleAccumulator?: number;
}

export class LocalApic implements MmioHandler {
	apicId: number;
	onIpi?: LocalApicIpiHandler;
	onEoi?: LocalApicEoiHandler;
	onPendingUnmasked?: () => void;
	getCr8?: () => number;
	setCr8?: (cr8: number) => void;
	apicAssistPage: HyperVApicAssistPage | null = null;
	private assistGuestRam: Uint8Array | null = null;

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
	timerCycleAccumulator = 0;

	constructor(apicId = 0, onIpi?: LocalApicIpiHandler, onEoi?: LocalApicEoiHandler) {
		this.apicId = apicId & 0xFF;
		this.onIpi = onIpi;
		this.onEoi = onEoi;
	}

	reset(): void {
		this.tpr = 0;
		this.setCr8?.(0);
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
		this.timerCycleAccumulator = 0;
	}

	attachToMemory(memory: DosMemory, base = LOCAL_APIC_BASE): void {
		memory.registerMmio(base, LOCAL_APIC_SIZE, this);
		this.assistGuestRam = memory.ram;
	}

	attachApicAssist(page: HyperVApicAssistPage | null, guestRam?: Uint8Array): void {
		this.apicAssistPage = page;
		if (guestRam) this.assistGuestRam = guestRam;
	}

	private syncApicAssistEoi(): void {
		if (!this.apicAssistPage || !this.assistGuestRam) return;
		if (this.apicAssistPage.consumeEoiAssist(this.assistGuestRam)) {
			const vec = this.clearHighestIsr();
			if (vec >= 0 && this.onEoi) {
				this.onEoi(vec);
			}
		}
	}

	getNextTimerDeadlineCycles(): number | null {
		if (this.timerInitialCount === 0 || this.timerCurrentCount === 0) return null;
		if ((this.lvtTimer & 0x10000) !== 0) return null; // masked
		const timerMode = (this.lvtTimer >>> 17) & 0x03;
		if (timerMode > 1) return null;
		const divisor = this.getTimerDivisor();
		return Math.max(1, this.timerCurrentCount * divisor - this.timerCycleAccumulator);
	}

	isEnabled(): boolean {
		return (this.svr & 0x100) !== 0;
	}

	getTimerDivisor(): number {
		const code = ((this.timerDivideConfig & 0x08) >>> 1) | (this.timerDivideConfig & 0x03);
		return TIMER_DIVISORS[code];
	}

	tick(cycles: number): void {
		if (cycles <= 0 || this.timerInitialCount === 0 || this.timerCurrentCount === 0) {
			return;
		}
		const timerMode = (this.lvtTimer >>> 17) & 0x03;
		if (timerMode > 1) {
			return;
		}
		const divisor = this.getTimerDivisor();
		const totalCycles = this.timerCycleAccumulator + cycles;
		const ticks = Math.floor(totalCycles / divisor);
		this.timerCycleAccumulator = totalCycles - ticks * divisor;
		if (ticks <= 0) {
			return;
		}
		if (ticks < this.timerCurrentCount) {
			this.timerCurrentCount = (this.timerCurrentCount - ticks) >>> 0;
			return;
		}
		// Timer reached zero: fire LVT timer vector if unmasked.
		if ((this.lvtTimer & 0x10000) === 0) {
			this.raiseVector(this.lvtTimer & 0xFF);
		}
		if (timerMode === 1) {
			// Periodic mode reloads initial count and carries over remaining ticks.
			const remaining = ticks - this.timerCurrentCount;
			const mod = remaining % this.timerInitialCount;
			this.timerCurrentCount = (this.timerInitialCount - mod) >>> 0;
			return;
		}
		// One-shot mode stops at zero.
		this.timerCurrentCount = 0;
		this.timerCycleAccumulator = 0;
	}

	raiseVector(vector: number, levelTriggered = false): void {
		const vec = vector & 0xFF;
		if (vec < 16) {
			return;
		}
		const idx = vec >>> 5;
		const mask = (1 << (vec & 31)) >>> 0;
		this.irr[idx] = (this.irr[idx] | mask) >>> 0;
		if (levelTriggered) {
			this.tmr[idx] = (this.tmr[idx] | mask) >>> 0;
		} else {
			this.tmr[idx] = (this.tmr[idx] & ~mask) >>> 0;
		}
	}

	private findHighestVector(regs: Uint32Array): number {
		for (let i = 7; i >= 0; i--) {
			const word = regs[i];
			if (word !== 0) {
				const vec = (i << 5) | (31 - Math.clz32(word));
				return vec >= 16 ? vec : -1;
			}
		}
		return -1;
	}

	setTprFromCr8(cr8: number): void {
		const oldTpr = this.tpr;
		this.tpr = ((cr8 & 0x0F) << 4) >>> 0;
		this.setCr8?.(cr8 & 0x0F);
		if (this.tpr < oldTpr && this.hasPendingInterrupt()) {
			this.onPendingUnmasked?.();
		}
	}

	getCr8FromTpr(): number {
		return (this.tpr >>> 4) & 0x0F;
	}

	private getEffectiveTprClass(): number {
		// CR8 aliases APIC.TPR[7:4]; when wired to CPU CR8, read CR8 directly so
		// lowering CR8 via MOV CR8 is never shadowed by a stale MMIO TPR write.
		if (this.getCr8) {
			return this.getCr8() & 0x0F;
		}
		return (this.tpr >>> 4) & 0x0F;
	}

	getPendingVector(): number {
		this.syncApicAssistEoi();
		if (!this.isEnabled()) {
			return -1;
		}
		const vec = this.findHighestVector(this.irr);
		if (vec < 16) {
			return -1;
		}
		const highestIsr = this.findHighestVector(this.isr);
		const isrPriority = highestIsr >= 16 ? (highestIsr >>> 4) : 0;
		const minPriority = Math.max(this.getEffectiveTprClass(), isrPriority);
		if ((vec >>> 4) <= minPriority) {
			return -1;
		}
		return vec;
	}

	hasPendingInterrupt(): boolean {
		return this.getPendingVector() >= 16;
	}

	acknowledgeVector(vector: number): boolean {
		const vec = vector & 0xFF;
		if (vec < 16) {
			return false;
		}
		const idx = vec >>> 5;
		const mask = (1 << (vec & 31)) >>> 0;
		if ((this.irr[idx] & mask) === 0) {
			return false;
		}
		this.irr[idx] = (this.irr[idx] & ~mask) >>> 0;
		this.isr[idx] = (this.isr[idx] | mask) >>> 0;
		return true;
	}

	takePendingVector(): number {
		const vec = this.getPendingVector();
		if (vec < 16) {
			return -1;
		}
		this.acknowledgeVector(vec);
		if (this.apicAssistPage && this.assistGuestRam) {
			const idx = vec >>> 5;
			const mask = (1 << (vec & 31)) >>> 0;
			// Edge-triggered interrupts are eligible for Hyper-V zero-trap NoEOIRequired assist.
			if ((this.tmr[idx] & mask) === 0) {
				this.apicAssistPage.armNoEoi(this.assistGuestRam);
			}
		}
		return vec;
	}

	private getPpr(): number {
		const highestIsr = this.findHighestVector(this.isr);
		const isrClass = highestIsr >= 16 ? (highestIsr >>> 4) : 0;
		const tprClass = this.getEffectiveTprClass();
		if (tprClass >= isrClass) {
			const effectiveTpr = tprClass > ((this.tpr >>> 4) & 0x0F) ? (tprClass << 4) : this.tpr;
			return effectiveTpr >>> 0;
		}
		return (isrClass << 4) >>> 0;
	}

	private clearHighestIsr(): number {
		for (let i = 7; i >= 0; i--) {
			const word = this.isr[i];
			if (word !== 0) {
				const bit = 31 - Math.clz32(word);
				this.isr[i] = (word & ~(1 << bit)) >>> 0;
				return (i << 5) | bit;
			}
		}
		return -1;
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
				return this.getPpr();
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
			case 0x080: {
				const oldTpr = this.tpr;
				this.tpr = v & 0xFF;
				this.setCr8?.((v >>> 4) & 0x0F);
				if (this.tpr < oldTpr && this.hasPendingInterrupt()) {
					this.onPendingUnmasked?.();
				}
				return;
			}
			case 0x0B0: {
				if (this.apicAssistPage && this.assistGuestRam) {
					this.apicAssistPage.disarm(this.assistGuestRam);
				}
				const vec = this.clearHighestIsr();
				if (vec >= 0 && this.onEoi) {
					this.onEoi(vec);
				}
				if (this.hasPendingInterrupt()) {
					this.onPendingUnmasked?.();
				}
				return;
			}
			case 0x0D0:
				this.ldr = (v & 0xFF000000) >>> 0;
				return;
			case 0x0E0:
				this.dfr = (v | 0x0FFFFFFF) >>> 0;
				return;
			case 0x0F0: {
				const wasEnabled = this.isEnabled();
				this.svr = (v & 0x00001FFF) >>> 0;
				if (!wasEnabled && this.isEnabled() && this.hasPendingInterrupt()) {
					this.onPendingUnmasked?.();
				}
				return;
			}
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
				if (this.hasPendingInterrupt()) {
					this.onPendingUnmasked?.();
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
				this.timerCycleAccumulator = 0;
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
			timerCycleAccumulator: this.timerCycleAccumulator,
		};
	}

	importState(state: Partial<LocalApicState>): void {
		this.apicId = (state.apicId ?? 0) & 0xFF;
		this.tpr = (state.tpr ?? 0) & 0xFF;
		this.setCr8?.((this.tpr >>> 4) & 0x0F);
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
		this.timerCycleAccumulator = Math.max(0, state.timerCycleAccumulator ?? 0);
	}

	saveState(): LocalApicState {
		return this.exportState();
	}

	restoreState(state: Partial<LocalApicState>): void {
		this.importState(state);
	}
}

export interface IoApicState {
	ioApicId: number;
	regSel: number;
	redirLo: number[];
	redirHi: number[];
	irqLineState?: number;
	remoteIrr?: number;
}

export class IoApic implements MmioHandler {
	static readonly NUM_ENTRIES = 24;

	ioApicId: number;
	onDeliverVector?: IoApicDeliverHandler;
	regSel = 0;
	readonly redirLo = new Uint32Array(IoApic.NUM_ENTRIES);
	readonly redirHi = new Uint32Array(IoApic.NUM_ENTRIES);
	irqLineState = 0;
	remoteIrr = 0;

	constructor(ioApicId = 0, onDeliverVector?: IoApicDeliverHandler) {
		this.ioApicId = ioApicId & 0xFF;
		this.onDeliverVector = onDeliverVector;
		this.reset();
	}

	reset(): void {
		this.regSel = 0;
		this.redirLo.fill(0x00010000); // Masked by default
		this.redirHi.fill(0);
		this.irqLineState = 0;
		this.remoteIrr = 0;
	}

	attachToMemory(memory: DosMemory, base = IO_APIC_BASE): void {
		memory.registerMmio(base, IO_APIC_SIZE, this);
	}

	private deliverEntry(gsi: number): void {
		const redirLo = this.redirLo[gsi];
		const redirHi = this.redirHi[gsi];
		const vector = redirLo & 0xFF;
		const deliveryMode = (redirLo >>> 8) & 0x07;
		const destMode = (redirLo >>> 11) & 0x01;
		const triggerMode = (redirLo >>> 15) & 0x01;
		const dest = (redirHi >>> 24) & 0xFF;
		if (this.onDeliverVector) {
			this.onDeliverVector(vector, dest, destMode, deliveryMode, triggerMode === 1);
		}
	}

	setIrqLevel(gsi: number, high: boolean): void {
		if (gsi < 0 || gsi >= IoApic.NUM_ENTRIES) {
			return;
		}
		const bit = (1 << gsi) >>> 0;
		const wasHigh = (this.irqLineState & bit) !== 0;
		if (!high) {
			this.irqLineState = (this.irqLineState & ~bit) >>> 0;
			return;
		}
		this.irqLineState = (this.irqLineState | bit) >>> 0;

		const redirLo = this.redirLo[gsi];
		if ((redirLo & 0x10000) !== 0) {
			return;
		}
		const triggerMode = (redirLo >>> 15) & 0x01;
		if (triggerMode === 0) {
			// Edge-triggered: deliver only on low-to-high transition.
			if (wasHigh) {
				return;
			}
			this.deliverEntry(gsi);
			return;
		}
		// Level-triggered: suppress re-delivery while Remote IRR is set.
		if ((this.remoteIrr & bit) !== 0) {
			return;
		}
		this.remoteIrr = (this.remoteIrr | bit) >>> 0;
		this.redirLo[gsi] = (this.redirLo[gsi] | (1 << 14)) >>> 0;
		this.deliverEntry(gsi);
	}

	raiseIrq(gsi: number): void {
		this.setIrqLevel(gsi, true);
	}

	lowerIrq(gsi: number): void {
		this.setIrqLevel(gsi, false);
	}

	handleEoi(vector: number): void {
		const vec = vector & 0xFF;
		for (let gsi = 0; gsi < IoApic.NUM_ENTRIES; gsi++) {
			const bit = (1 << gsi) >>> 0;
			if ((this.remoteIrr & bit) === 0) {
				continue;
			}
			const redirLo = this.redirLo[gsi];
			if ((redirLo & 0xFF) !== vec) {
				continue;
			}
			this.remoteIrr = (this.remoteIrr & ~bit) >>> 0;
			this.redirLo[gsi] = (this.redirLo[gsi] & ~(1 << 14)) >>> 0;
			const isLevel = ((redirLo >>> 15) & 0x01) === 1;
			const isUnmasked = (redirLo & 0x10000) === 0;
			if (isLevel && isUnmasked && (this.irqLineState & bit) !== 0) {
				this.remoteIrr = (this.remoteIrr | bit) >>> 0;
				this.redirLo[gsi] = (this.redirLo[gsi] | (1 << 14)) >>> 0;
				this.deliverEntry(gsi);
			}
		}
	}

	private readIndirect(sel: number): number {
		if (sel === 0x00) {
			return ((this.ioApicId & 0xFF) << 24) >>> 0;
		}
		if (sel === 0x01) {
			// Version 0x11, Max Redirection Entry = 23 (24 entries)
			return 0x00170011;
		}
		if (sel === 0x02) {
			return ((this.ioApicId & 0xFF) << 24) >>> 0;
		}
		if (sel >= 0x10 && sel <= 0x3F) {
			const idx = (sel - 0x10) >>> 1;
			if (idx < IoApic.NUM_ENTRIES) {
				if ((sel & 1) === 0) {
					const remoteBit = ((this.remoteIrr >>> idx) & 1) << 14;
					return ((this.redirLo[idx] & ~(1 << 14)) | remoteBit) >>> 0;
				}
				return this.redirHi[idx] >>> 0;
			}
		}
		return 0;
	}

	private writeIndirect(sel: number, value: number): void {
		const v = value >>> 0;
		if (sel === 0x00) {
			this.ioApicId = (v >>> 24) & 0xFF;
			return;
		}
		if (sel >= 0x10 && sel <= 0x3F) {
			const idx = (sel - 0x10) >>> 1;
			if (idx < IoApic.NUM_ENTRIES) {
				if ((sel & 1) === 0) {
					const bit = (1 << idx) >>> 0;
					const isLevel = ((v >>> 15) & 0x01) === 1;
					if (!isLevel) {
						this.remoteIrr = (this.remoteIrr & ~bit) >>> 0;
					}
					const remoteBit = ((this.remoteIrr >>> idx) & 1) << 14;
					// Delivery Status (bit 12) and Remote IRR (bit 14) are read-only.
					this.redirLo[idx] = ((v & ~((1 << 12) | (1 << 14))) | remoteBit) >>> 0;
					// Unmasking an already-asserted level-triggered line delivers immediately.
					if (isLevel && (this.redirLo[idx] & 0x10000) === 0 && (this.irqLineState & bit) !== 0 && (this.remoteIrr & bit) === 0) {
						this.remoteIrr = (this.remoteIrr | bit) >>> 0;
						this.redirLo[idx] = (this.redirLo[idx] | (1 << 14)) >>> 0;
						this.deliverEntry(idx);
					}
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
			irqLineState: this.irqLineState,
			remoteIrr: this.remoteIrr,
		};
	}

	importState(state: Partial<IoApicState>): void {
		this.ioApicId = (state.ioApicId ?? 0) & 0xFF;
		this.regSel = (state.regSel ?? 0) & 0xFF;
		for (let i = 0; i < IoApic.NUM_ENTRIES; i++) {
			this.redirLo[i] = (state.redirLo?.[i] ?? 0x00010000) >>> 0;
			this.redirHi[i] = (state.redirHi?.[i] ?? 0) >>> 0;
		}
		this.irqLineState = (state.irqLineState ?? 0) >>> 0;
		this.remoteIrr = (state.remoteIrr ?? 0) >>> 0;
	}

	saveState(): IoApicState {
		return this.exportState();
	}

	restoreState(state: Partial<IoApicState>): void {
		this.importState(state);
	}

	/**
	 * Clears orphaned level-triggered `remoteIrr` bits (and mirrored bit 14 of `redirLo`)
	 * for any GSI whose vector is not currently set in `activeVecs` (the OR of every LAPIC's
	 * IRR and ISR bitmaps). Without this, a snapshot captured with a stale `remoteIrr` bit
	 * (such as winxp-x64 GSI 10 / UHCI vector 0x51) wedges that shared PCI GSI forever because
	 * no EOI can ever arrive. Returns the bitmask of GSIs cleared.
	 */
	repairOrphanedRemoteIrr(activeVecs: Uint32Array): number {
		let cleared = 0;
		for (let g = 0; g < IoApic.NUM_ENTRIES; g++) {
			const bit = (1 << g) >>> 0;
			const lo = this.redirLo[g];
			if ((this.remoteIrr & bit) === 0 && (lo & (1 << 14)) === 0) {
				continue;
			}
			const vec = lo & 0xFF;
			const inFlight = (activeVecs[vec >>> 5] & (1 << (vec & 31))) !== 0;
			if (!inFlight) {
				this.remoteIrr = (this.remoteIrr & ~bit) >>> 0;
				this.redirLo[g] = (lo & ~(1 << 14)) >>> 0;
				cleared = (cleared | bit) >>> 0;
			}
		}
		return cleared;
	}
}
