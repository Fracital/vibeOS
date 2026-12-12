// High Precision Event Timer (HPET) MMIO controller at 0xFED00000 (4 KiB).

import type { MmioHandler } from './memory';

export const HPET_BASE = 0xFED00000;
export const HPET_SIZE = 0x1000;

// 100,000,000 femtoseconds per tick = 100 ns/tick = 10 MHz.
export const HPET_CLK_PERIOD_FS = 100_000_000;
export const HPET_TICK_NS = 100;
export const HPET_FREQ_HZ = 10_000_000;
export const HPET_VENDOR_ID = 0x8086;
export const HPET_REV_ID = 0x01;
export const HPET_NUM_TIMERS = 3;

// Supported I/O APIC GSIs for timer routing: 2, 8, 10, 11.
export const HPET_IRQ_ROUTE_CAP = (1 << 2) | (1 << 8) | (1 << 10) | (1 << 11);

// Register offsets.
export const HPET_REG_GCAP_ID = 0x000;
export const HPET_REG_GEN_CONF = 0x010;
export const HPET_REG_GINTR_STA = 0x020;
export const HPET_REG_MAIN_CNT = 0x0F0;
export const HPET_REG_TIM0_BASE = 0x100;
export const HPET_TIM_STRIDE = 0x20;
export const HPET_TIM_CONF_OFF = 0x00;
export const HPET_TIM_CMP_OFF = 0x08;
export const HPET_TIM_FSB_OFF = 0x10;

// General Capabilities and ID (low 32 bits):
// REV_ID=1, NUM_TIM_CAP=2 (3 timers), COUNT_SIZE_CAP=1 (64-bit), LEG_RT_CAP=1, VENDOR_ID=0x8086.
export const HPET_GCAP_LO =
	((HPET_VENDOR_ID << 16) |
		(1 << 15) |
		(1 << 13) |
		((HPET_NUM_TIMERS - 1) << 8) |
		HPET_REV_ID) >>>
	0;
export const HPET_GCAP_HI = HPET_CLK_PERIOD_FS >>> 0;

// General Configuration bits.
export const HPET_GEN_CONF_ENABLE = 1 << 0;
export const HPET_GEN_CONF_LEGACY = 1 << 1;

// Timer Configuration bits (low 32 bits).
export const HPET_TN_INT_TYPE_LEVEL = 1 << 1;
export const HPET_TN_INT_ENB = 1 << 2;
export const HPET_TN_TYPE_PERIODIC = 1 << 3;
export const HPET_TN_PER_INT_CAP = 1 << 4;
export const HPET_TN_SIZE_CAP = 1 << 5;
export const HPET_TN_VAL_SET = 1 << 6;
export const HPET_TN_32MODE = 1 << 8;
export const HPET_TN_INT_ROUTE_SHIFT = 9;
export const HPET_TN_INT_ROUTE_MASK = 0x1F << HPET_TN_INT_ROUTE_SHIFT;

const MASK32 = 0xFFFFFFFFn;
const MASK64 = 0xFFFFFFFFFFFFFFFFn;
const MAX_PERIODIC_FIRES_PER_TICK = 1024;

// Writable bits in Timer N Configuration (low 32 bits).
const TIMER_CONF_WRITABLE_MASK =
	HPET_TN_INT_TYPE_LEVEL |
	HPET_TN_INT_ENB |
	HPET_TN_TYPE_PERIODIC |
	HPET_TN_VAL_SET |
	HPET_TN_32MODE |
	HPET_TN_INT_ROUTE_MASK;

// Read-only capability bits in Timer N Configuration (low 32 bits).
const TIMER_CONF_RO_CAP = HPET_TN_PER_INT_CAP | HPET_TN_SIZE_CAP;

export type HpetIrqHandler = (gsi: number, timerIndex: number) => void;

export interface HpetTimerState {
	config: number;
	comparator: bigint;
	period: bigint;
	fsbRoute: bigint;
	valSetPendingLo: boolean;
}

export interface HpetTimerSnapshot {
	config: number;
	comparator: string;
	period: string;
	fsbRoute: string;
	valSetPendingLo: boolean;
}

export interface HpetDeviceState {
	genConf: number;
	intStatus: number;
	mainCounter: string;
	nsRemainder: number;
	timers: HpetTimerSnapshot[];
}

function hex64(v: bigint): string {
	return (v & MASK64).toString(16);
}

function parseHex64(s: string | undefined, fallback: bigint): bigint {
	if (typeof s !== 'string' || s.length === 0) return fallback;
	const prefixed = s.startsWith('0x') || s.startsWith('0X') ? s : '0x' + s;
	return BigInt(prefixed) & MASK64;
}

export interface HpetOptions {
	onIrq?: HpetIrqHandler;
	onReadMainCounter?: () => void;
}

export class HpetDevice implements MmioHandler {
	onIrq?: HpetIrqHandler;
	onReadMainCounter?: () => void;

	private genConf = 0;
	private intStatus = 0;
	private mainCounter = 0n;
	private nsRemainder = 0;
	private readonly timers: HpetTimerState[] = [];

	constructor(options: HpetOptions = {}) {
		this.onIrq = options.onIrq;
		this.onReadMainCounter = options.onReadMainCounter;
		for (let i = 0; i < HPET_NUM_TIMERS; i++) {
			this.timers.push(this.createTimerState());
		}
	}

	private createTimerState(): HpetTimerState {
		return {
			config: TIMER_CONF_RO_CAP,
			comparator: MASK64,
			period: 0n,
			fsbRoute: 0n,
			valSetPendingLo: false,
		};
	}

	reset(): void {
		this.genConf = 0;
		this.intStatus = 0;
		this.mainCounter = 0n;
		this.nsRemainder = 0;
		for (let i = 0; i < this.timers.length; i++) {
			this.timers[i] = this.createTimerState();
		}
	}

	exportState(): HpetDeviceState {
		return {
			genConf: this.genConf >>> 0,
			intStatus: this.intStatus >>> 0,
			mainCounter: hex64(this.mainCounter),
			nsRemainder: this.nsRemainder,
			timers: this.timers.map((t) => ({
				config: t.config >>> 0,
				comparator: hex64(t.comparator),
				period: hex64(t.period),
				fsbRoute: hex64(t.fsbRoute),
				valSetPendingLo: t.valSetPendingLo,
			})),
		};
	}

	importState(state: Partial<HpetDeviceState> | null | undefined): void {
		if (!state) {
			this.reset();
			return;
		}
		this.genConf = (state.genConf ?? 0) & (HPET_GEN_CONF_ENABLE | HPET_GEN_CONF_LEGACY);
		this.intStatus = (state.intStatus ?? 0) >>> 0;
		this.mainCounter = parseHex64(state.mainCounter, 0n);
		this.nsRemainder =
			typeof state.nsRemainder === 'number' && Number.isFinite(state.nsRemainder)
				? Math.max(0, state.nsRemainder)
				: 0;
		for (let i = 0; i < this.timers.length; i++) {
			const src = state.timers?.[i];
			if (src) {
				this.timers[i] = {
					config: (((src.config ?? 0) & TIMER_CONF_WRITABLE_MASK) | TIMER_CONF_RO_CAP) >>> 0,
					comparator: parseHex64(src.comparator, MASK64),
					period: parseHex64(src.period, 0n),
					fsbRoute: parseHex64(src.fsbRoute, 0n),
					valSetPendingLo: Boolean(src.valSetPendingLo),
				};
			} else {
				this.timers[i] = this.createTimerState();
			}
		}
	}

	isEnabled(): boolean {
		return (this.genConf & HPET_GEN_CONF_ENABLE) !== 0;
	}

	isLegacyRoute(): boolean {
		return (this.genConf & HPET_GEN_CONF_LEGACY) !== 0;
	}

	getMainCounter(): bigint {
		return this.mainCounter;
	}

	getInterruptStatus(): number {
		return this.intStatus;
	}

	getTimerGsi(index: number): number {
		if (this.isLegacyRoute()) {
			if (index === 0) return 2;
			if (index === 1) return 8;
		}
		const timer = this.timers[index];
		return (timer.config & HPET_TN_INT_ROUTE_MASK) >>> HPET_TN_INT_ROUTE_SHIFT;
	}

	// Nanoseconds until the earliest interrupt-enabled comparator fires, or null when disabled
	// or when no comparator has TN_INT_ENB set.
	nextDeadlineNs(): number | null {
		if (!this.isEnabled()) return null;
		let best: number | null = null;
		for (let i = 0; i < this.timers.length; i++) {
			const timer = this.timers[i];
			if ((timer.config & HPET_TN_INT_ENB) === 0) continue;
			const mask = (timer.config & HPET_TN_32MODE) !== 0 ? MASK32 : MASK64;
			const cmp = timer.comparator & mask;
			const curr = this.mainCounter & mask;
			const dist = ((cmp - curr - 1n) & mask) + 1n;
			const ns = Math.max(HPET_TICK_NS, Number(dist) * HPET_TICK_NS - this.nsRemainder);
			if (best === null || ns < best) {
				best = ns;
			}
		}
		return best;
	}

	// Advance the HPET main counter by deltaNs nanoseconds and fire any crossed timers.
	tick(deltaNs: number): void {
		if (!this.isEnabled() || deltaNs <= 0) return;

		const totalNs = this.nsRemainder + deltaNs;
		const ticks = Math.floor(totalNs / HPET_TICK_NS);
		this.nsRemainder = totalNs - ticks * HPET_TICK_NS;
		if (ticks <= 0) return;

		const oldCnt = this.mainCounter;
		const newCnt = (oldCnt + BigInt(ticks)) & MASK64;
		this.mainCounter = newCnt;

		for (let i = 0; i < this.timers.length; i++) {
			this.updateTimer(i, oldCnt, newCnt, BigInt(ticks));
		}
	}

	private updateTimer(index: number, oldCnt: bigint, newCnt: bigint, deltaTicks: bigint): void {
		const timer = this.timers[index];
		const is32 = (timer.config & HPET_TN_32MODE) !== 0;
		const mask = is32 ? MASK32 : MASK64;
		const periodic = (timer.config & HPET_TN_TYPE_PERIODIC) !== 0;
		const intEnabled = (timer.config & HPET_TN_INT_ENB) !== 0;
		const levelTriggered = (timer.config & HPET_TN_INT_TYPE_LEVEL) !== 0;

		const cmp = timer.comparator & mask;
		const prev = oldCnt & mask;
		const curr = newCnt & mask;

		if (!this.didCross(prev, curr, cmp, deltaTicks, mask)) {
			return;
		}

		if (!periodic) {
			if (intEnabled) {
				this.fireTimer(index, levelTriggered);
			}
			return;
		}

		const period = timer.period & mask;
		if (period === 0n) {
			if (intEnabled) {
				this.fireTimer(index, levelTriggered);
			}
			return;
		}

		// Compute how many periodic boundaries were crossed in (prev, prev + deltaTicks].
		const distToFirst = ((cmp - prev - 1n) & mask) + 1n;
		const remaining = deltaTicks - distToFirst;
		const totalFires = 1n + remaining / period;

		timer.comparator = (cmp + totalFires * period) & mask;

		if (!intEnabled) return;

		const fireCount =
			totalFires > BigInt(MAX_PERIODIC_FIRES_PER_TICK)
				? MAX_PERIODIC_FIRES_PER_TICK
				: Number(totalFires);
		for (let f = 0; f < fireCount; f++) {
			this.fireTimer(index, levelTriggered);
		}
	}

	private didCross(
		prev: bigint,
		curr: bigint,
		cmp: bigint,
		deltaTicks: bigint,
		mask: bigint,
	): boolean {
		const span = mask + 1n;
		if (deltaTicks >= span) return true;
		if (curr > prev) {
			return cmp > prev && cmp <= curr;
		}
		if (curr < prev) {
			return cmp > prev || cmp <= curr;
		}
		return false;
	}

	private fireTimer(index: number, levelTriggered: boolean): void {
		if (levelTriggered) {
			this.intStatus |= 1 << index;
		}
		const gsi = this.getTimerGsi(index);
		this.onIrq?.(gsi, index);
	}

	read64(offset: number): bigint {
		const off = offset & 0xFFF;
		const lo = BigInt(this.read32(off) >>> 0);
		const hi = BigInt(this.read32(off + 4) >>> 0);
		return lo | (hi << 32n);
	}

	write64(offset: number, value: bigint): void {
		const off = offset & 0xFFF;
		const v = value & MASK64;
		if (off === HPET_REG_GEN_CONF) {
			this.write32(off, Number(v & MASK32));
			return;
		}
		if (off === HPET_REG_GINTR_STA) {
			this.write32(off, Number(v & MASK32));
			return;
		}
		if (off === HPET_REG_MAIN_CNT) {
			this.mainCounter = v;
			return;
		}
		if (off >= HPET_REG_TIM0_BASE) {
			const rel = off - HPET_REG_TIM0_BASE;
			const timerIdx = Math.floor(rel / HPET_TIM_STRIDE);
			const regOff = rel % HPET_TIM_STRIDE;
			if (timerIdx < this.timers.length) {
				const timer = this.timers[timerIdx];
				if (regOff === HPET_TIM_CONF_OFF) {
					this.writeTimerConfigLo(timer, Number(v & MASK32));
					return;
				}
				if (regOff === HPET_TIM_CMP_OFF) {
					this.writeTimerComparator64(timer, v);
					return;
				}
				if (regOff === HPET_TIM_FSB_OFF) {
					timer.fsbRoute = v;
					return;
				}
			}
		}
	}

	read32(offset: number): number {
		const off = offset & 0xFFC;
		switch (off) {
			case HPET_REG_GCAP_ID:
				return HPET_GCAP_LO;
			case HPET_REG_GCAP_ID + 4:
				return HPET_GCAP_HI;
			case HPET_REG_GEN_CONF:
				return this.genConf >>> 0;
			case HPET_REG_GEN_CONF + 4:
				return 0;
			case HPET_REG_GINTR_STA:
				return this.intStatus >>> 0;
			case HPET_REG_GINTR_STA + 4:
				return 0;
			case HPET_REG_MAIN_CNT:
				this.onReadMainCounter?.();
				return Number(this.mainCounter & MASK32) >>> 0;
			case HPET_REG_MAIN_CNT + 4:
				return Number((this.mainCounter >> 32n) & MASK32) >>> 0;
			default:
				break;
		}

		if (off >= HPET_REG_TIM0_BASE) {
			const rel = off - HPET_REG_TIM0_BASE;
			const timerIdx = Math.floor(rel / HPET_TIM_STRIDE);
			const regOff = rel % HPET_TIM_STRIDE;
			if (timerIdx < this.timers.length) {
				const timer = this.timers[timerIdx];
				switch (regOff) {
					case HPET_TIM_CONF_OFF:
						return timer.config >>> 0;
					case HPET_TIM_CONF_OFF + 4:
						return HPET_IRQ_ROUTE_CAP >>> 0;
					case HPET_TIM_CMP_OFF:
						return Number(timer.comparator & MASK32) >>> 0;
					case HPET_TIM_CMP_OFF + 4:
						return Number((timer.comparator >> 32n) & MASK32) >>> 0;
					case HPET_TIM_FSB_OFF:
						return Number(timer.fsbRoute & MASK32) >>> 0;
					case HPET_TIM_FSB_OFF + 4:
						return Number((timer.fsbRoute >> 32n) & MASK32) >>> 0;
					default:
						return 0;
				}
			}
		}

		return 0;
	}

	write32(offset: number, value: number): void {
		const off = offset & 0xFFC;
		const v = value >>> 0;

		switch (off) {
			case HPET_REG_GEN_CONF:
				this.genConf = v & (HPET_GEN_CONF_ENABLE | HPET_GEN_CONF_LEGACY);
				return;
			case HPET_REG_GINTR_STA:
				// Write-1-to-clear interrupt status bits.
				this.intStatus &= ~v;
				return;
			case HPET_REG_MAIN_CNT:
				this.mainCounter = (this.mainCounter & (MASK32 << 32n)) | BigInt(v);
				return;
			case HPET_REG_MAIN_CNT + 4:
				this.mainCounter = (this.mainCounter & MASK32) | (BigInt(v) << 32n);
				return;
			default:
				break;
		}

		if (off >= HPET_REG_TIM0_BASE) {
			const rel = off - HPET_REG_TIM0_BASE;
			const timerIdx = Math.floor(rel / HPET_TIM_STRIDE);
			const regOff = rel % HPET_TIM_STRIDE;
			if (timerIdx < this.timers.length) {
				const timer = this.timers[timerIdx];
				switch (regOff) {
					case HPET_TIM_CONF_OFF:
						this.writeTimerConfigLo(timer, v);
						return;
					case HPET_TIM_CMP_OFF:
						this.writeTimerComparatorLo(timer, v);
						return;
					case HPET_TIM_CMP_OFF + 4:
						this.writeTimerComparatorHi(timer, v);
						return;
					case HPET_TIM_FSB_OFF:
						timer.fsbRoute = (timer.fsbRoute & (MASK32 << 32n)) | BigInt(v);
						return;
					case HPET_TIM_FSB_OFF + 4:
						timer.fsbRoute = (timer.fsbRoute & MASK32) | (BigInt(v) << 32n);
						return;
					default:
						return;
				}
			}
		}
	}

	private writeTimerConfigLo(timer: HpetTimerState, value: number): void {
		const next = (value & TIMER_CONF_WRITABLE_MASK) | TIMER_CONF_RO_CAP;
		timer.config = next >>> 0;
		if ((next & HPET_TN_VAL_SET) !== 0) {
			timer.valSetPendingLo = false;
		}
		if ((next & HPET_TN_32MODE) !== 0) {
			timer.comparator &= MASK32;
			timer.period &= MASK32;
		}
	}

	private writeTimerComparator64(timer: HpetTimerState, value: bigint): void {
		const is32 = (timer.config & HPET_TN_32MODE) !== 0;
		const v = is32 ? value & MASK32 : value & MASK64;
		const periodic = (timer.config & HPET_TN_TYPE_PERIODIC) !== 0;

		if (!periodic) {
			timer.comparator = v;
			timer.config &= ~HPET_TN_VAL_SET;
			timer.valSetPendingLo = false;
			return;
		}

		if ((timer.config & HPET_TN_VAL_SET) !== 0) {
			timer.comparator = v;
			timer.period = v;
			timer.config &= ~HPET_TN_VAL_SET;
			timer.valSetPendingLo = false;
		} else {
			timer.period = v;
			if (timer.comparator === MASK64) {
				timer.comparator = (this.mainCounter + v) & (is32 ? MASK32 : MASK64);
			}
		}
	}

	private writeTimerComparatorLo(timer: HpetTimerState, value: number): void {
		const v = BigInt(value >>> 0);
		const is32 = (timer.config & HPET_TN_32MODE) !== 0;
		const periodic = (timer.config & HPET_TN_TYPE_PERIODIC) !== 0;

		if (is32) {
			this.writeTimerComparator64(timer, v);
			return;
		}

		if (!periodic) {
			timer.comparator = (timer.comparator & (MASK32 << 32n)) | v;
			timer.config &= ~HPET_TN_VAL_SET;
			timer.valSetPendingLo = false;
			return;
		}

		if ((timer.config & HPET_TN_VAL_SET) !== 0) {
			if (!timer.valSetPendingLo) {
				timer.comparator = (timer.comparator & (MASK32 << 32n)) | v;
				timer.period = (timer.period & (MASK32 << 32n)) | v;
				timer.valSetPendingLo = true;
			} else {
				// Second 32-bit write without high-half write sets the period.
				timer.config &= ~HPET_TN_VAL_SET;
				timer.valSetPendingLo = false;
				timer.period = (timer.period & (MASK32 << 32n)) | v;
			}
		} else {
			timer.period = (timer.period & (MASK32 << 32n)) | v;
		}
	}

	private writeTimerComparatorHi(timer: HpetTimerState, value: number): void {
		const is32 = (timer.config & HPET_TN_32MODE) !== 0;
		if (is32) return;

		const v = BigInt(value >>> 0) << 32n;
		const periodic = (timer.config & HPET_TN_TYPE_PERIODIC) !== 0;

		if (!periodic) {
			timer.comparator = (timer.comparator & MASK32) | v;
			timer.config &= ~HPET_TN_VAL_SET;
			timer.valSetPendingLo = false;
			return;
		}

		if ((timer.config & HPET_TN_VAL_SET) !== 0) {
			timer.comparator = (timer.comparator & MASK32) | v;
			timer.period = (timer.period & MASK32) | v;
			timer.config &= ~HPET_TN_VAL_SET;
			timer.valSetPendingLo = false;
		} else {
			timer.period = (timer.period & MASK32) | v;
		}
	}

	read8(offset: number): number {
		const shift = (offset & 3) * 8;
		return (this.read32(offset & ~3) >>> shift) & 0xFF;
	}

	write8(offset: number, value: number): void {
		const aligned = offset & ~3;
		const shift = (offset & 3) * 8;
		const mask = ~(0xFF << shift);
		const cur = this.read32(aligned);
		this.write32(aligned, (cur & mask) | ((value & 0xFF) << shift));
	}

	read16(offset: number): number {
		const shift = (offset & 2) * 8;
		return (this.read32(offset & ~3) >>> shift) & 0xFFFF;
	}

	write16(offset: number, value: number): void {
		const aligned = offset & ~3;
		const shift = (offset & 2) * 8;
		const mask = ~(0xFFFF << shift);
		const cur = this.read32(aligned);
		this.write32(aligned, (cur & mask) | ((value & 0xFFFF) << shift));
	}
}
