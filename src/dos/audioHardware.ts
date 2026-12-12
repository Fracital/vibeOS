// vibeDOS PC Audio and Peripheral Hardware:
// Sound Blaster 16 (CT1745 + DSP 4.05), AdLib/OPL2/OPL3 FM Synth, PC Speaker,
// MPU-401 MIDI, Gameport/Joystick, and MC146818 Real-Time Clock / CMOS.

import type { DualDmaController } from './dma';
import type { DosMemory, IoPortHandler } from './memory';
import {
	HOT_OPL_CH_STRIDE,
	HOT_SB16_FLAG_16BIT,
	HOT_SB16_FLAG_HAS_SOURCE,
	HOT_SB16_FLAG_SIGNED,
	HOT_SB16_FLAG_SPEAKER_ON,
	HOT_SB16_FLAG_STEREO,
	HOT_SB16_STATE_LEN,
	hotAudioOpl3RenderStereo,
	hotAudioSb16ResampleMix,
	isVibeHotReady,
} from './vibeHot';

const EMPTY_U8 = new Uint8Array(0);

const TWO_PI = Math.PI * 2;
const PIT_CLOCK_HZ = 1193182;
const OPL_SAMPLE_CLOCK_HZ = 49715.909;

// OPL operator frequency multiplier table (bits 0..3 of reg 0x20+slot).
const OPL_MULT_TABLE = [
	0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15,
];

// Modulator and carrier slot register offsets for the 9 channels in each OPL bank.
const OPL_MOD_OFFSETS = [0x00, 0x01, 0x02, 0x08, 0x09, 0x0A, 0x10, 0x11, 0x12];
const OPL_CAR_OFFSETS = [0x03, 0x04, 0x05, 0x0B, 0x0C, 0x0D, 0x13, 0x14, 0x15];

const ENV_OFF = 0;
const ENV_ATTACK = 1;
const ENV_DECAY = 2;
const ENV_SUSTAIN = 3;
const ENV_RELEASE = 4;

interface OplOperator {
	phase: number;
	envState: number;
	envLevel: number;
	prevOut1: number;
	prevOut2: number;
	mult: number;
	tlGain: number;
	ar: number;
	dr: number;
	slLevel: number;
	rr: number;
	egt: boolean;
	waveform: number;
}

interface OplChannel {
	mod: OplOperator;
	car: OplOperator;
	fnum: number;
	block: number;
	keyOn: boolean;
	feedback: number;
	additive: boolean;
	panLeft: boolean;
	panRight: boolean;
}

function makeOplOperator(): OplOperator {
	return {
		phase: 0,
		envState: ENV_OFF,
		envLevel: 0,
		prevOut1: 0,
		prevOut2: 0,
		mult: 1,
		tlGain: 1,
		ar: 0,
		dr: 0,
		slLevel: 1,
		rr: 0,
		egt: false,
		waveform: 0,
	};
}

function makeOplChannel(): OplChannel {
	return {
		mod: makeOplOperator(),
		car: makeOplOperator(),
		fnum: 0,
		block: 0,
		keyOn: false,
		feedback: 0,
		additive: false,
		panLeft: true,
		panRight: true,
	};
}

function nowMicros(): number {
	if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
		return performance.now() * 1000;
	}
	return Date.now() * 1000;
}

function evalOplWaveform(phase: number, ws: number, opl3Mode: boolean): number {
	const p = phase - Math.floor(phase);
	const w = opl3Mode ? (ws & 0x07) : (ws & 0x03);
	switch (w) {
		case 0: // Full sine
			return Math.sin(p * TWO_PI);
		case 1: // Half-sine (positive half only)
			return p < 0.5 ? Math.sin(p * TWO_PI) : 0;
		case 2: // Abs-sine (full-wave rectified)
			return Math.abs(Math.sin(p * TWO_PI));
		case 3: // Pulse-sine (quarter-period positive sine)
			if (p < 0.25) return Math.sin(p * TWO_PI);
			if (p >= 0.5 && p < 0.75) return Math.sin((p - 0.5) * TWO_PI);
			return 0;
		case 4: // OPL3 double-frequency sine in first half
			return p < 0.5 ? Math.sin(p * TWO_PI * 2) : 0;
		case 5: // OPL3 double-frequency abs-sine in first half
			return p < 0.5 ? Math.abs(Math.sin(p * TWO_PI * 2)) : 0;
		case 6: // OPL3 square wave
			return p < 0.5 ? 1 : -1;
		case 7: // OPL3 derived exponential saw
			return p < 0.5 ? 1 - p * 2 : -(p - 0.5) * 2;
		default:
			return Math.sin(p * TWO_PI);
	}
}

// Converts OPL 4-bit envelope rate (0..15) to per-sample step at sampleRate.
function oplRateStep(rate: number, sampleRate: number, isAttack: boolean): number {
	if (rate <= 0) return 0;
	if (rate >= 15) return 1.0;
	// Approximate YM3812/YMF262 envelope times: rate 15 ~ 0ms, rate 1 ~ 3-8s.
	const baseSec = isAttack ? 2.8 : 6.0;
	const durationSec = baseSec / Math.pow(2, rate - 1);
	return Math.min(1.0, 1.0 / Math.max(1, durationSec * sampleRate));
}

export interface Opl3SynthState {
	regs0: number[];
	regs1: number[];
	channels: OplChannel[];
	indexBank0: number;
	indexBank1: number;
	opl3Mode: boolean;
	timer1Preset: number;
	timer2Preset: number;
	timer1Running: boolean;
	timer2Running: boolean;
	timer1Masked: boolean;
	timer2Masked: boolean;
	timer1AccumUs: number;
	timer2AccumUs: number;
	statusReg: number;
}

export interface SoundBlaster16State {
	irq: number;
	dma8: number;
	dma16: number;
	mixerAddr: number;
	mixerRegs: number[];
	irqStatus: number;
	resetState: number;
	readQueue: number[];
	activeCmd: number;
	expectedParams: number;
	paramBuf: number[];
	testReg: number;
	speakerOn: boolean;
	sampleRate: number;
	inputSampleRate: number;
	dmaActive: boolean;
	dma16Active: boolean;
	dmaAutoInit: boolean;
	dmaExitAutoInit: boolean;
	dmaPaused8: boolean;
	dmaPaused16: boolean;
	dmaSigned: boolean;
	dmaStereo: boolean;
	dmaBlockSize: number;
	dmaRemaining: number;
	silenceRemaining: number;
	dmaSampleAccum: number;
	currentLeft: number;
	currentRight: number;
	directDacLevel: number;
	prevLeft?: number;
	prevRight?: number;
	outLeft?: number;
	outRight?: number;
	gate?: number;
	streaming?: boolean;
	adcActive?: boolean;
	adc16Active?: boolean;
	adcAutoInit?: boolean;
	adcExitAutoInit?: boolean;
	adcSigned?: boolean;
	adcStereo?: boolean;
	adcBlockSize?: number;
	adcRemaining?: number;
	adcSampleAccum?: number;
}

export interface AudioHardwareState {
	opl3: Opl3SynthState;
	sb16: SoundBlaster16State;
	mpu401: { uartMode: boolean; rxQueue: number[] };
	speaker: { enabled: boolean; frequencyHz: number; phase: number };
}

export class Opl3Synth {
	readonly regs: [Uint8Array, Uint8Array] = [new Uint8Array(256), new Uint8Array(256)];
	private readonly channels: OplChannel[] = [];
	private readonly hotChannelsBuf = new Float32Array(18 * HOT_OPL_CH_STRIDE);
	private indexBank0 = 0;
	private indexBank1 = 0;
	opl3Mode = false;

	// Timers 1 (80 us tick) & 2 (320 us tick) for AdLib / OPL detection.
	private timer1Preset = 0;
	private timer2Preset = 0;
	private timer1Running = false;
	private timer2Running = false;
	private timer1Masked = false;
	private timer2Masked = false;
	private timer1AccumUs = 0;
	private timer2AccumUs = 0;
	private statusReg = 0;
	private lastClockUs = nowMicros();

	private readonly portHandler: IoPortHandler;

	constructor() {
		for (let i = 0; i < 18; i++) {
			this.channels.push(makeOplChannel());
		}
		this.portHandler = {
			in8: (port: number) => this.in8(port),
			out8: (port: number, value: number) => this.out8(port, value),
		};
	}

	reset(): void {
		this.regs[0].fill(0);
		this.regs[1].fill(0);
		for (let i = 0; i < 18; i++) {
			this.channels[i] = makeOplChannel();
		}
		this.indexBank0 = 0;
		this.indexBank1 = 0;
		this.opl3Mode = false;
		this.timer1Preset = 0;
		this.timer2Preset = 0;
		this.timer1Running = false;
		this.timer2Running = false;
		this.timer1Masked = false;
		this.timer2Masked = false;
		this.timer1AccumUs = 0;
		this.timer2AccumUs = 0;
		this.statusReg = 0;
		this.lastClockUs = nowMicros();
	}

	// channels carry the live envelope and phase of every operator, which the register file
	// alone cannot rebuild: a note held across a snapshot keeps sounding instead of cutting out
	exportState(): Opl3SynthState {
		return {
			regs0: Array.from(this.regs[0]),
			regs1: Array.from(this.regs[1]),
			channels: this.channels.map((ch) => ({ ...ch, mod: { ...ch.mod }, car: { ...ch.car } })),
			indexBank0: this.indexBank0 & 0xFF,
			indexBank1: this.indexBank1 & 0xFF,
			opl3Mode: this.opl3Mode,
			timer1Preset: this.timer1Preset & 0xFF,
			timer2Preset: this.timer2Preset & 0xFF,
			timer1Running: this.timer1Running,
			timer2Running: this.timer2Running,
			timer1Masked: this.timer1Masked,
			timer2Masked: this.timer2Masked,
			timer1AccumUs: this.timer1AccumUs,
			timer2AccumUs: this.timer2AccumUs,
			statusReg: this.statusReg & 0xFF,
		};
	}

	importState(state: Opl3SynthState): void {
		this.reset();
		for (let i = 0; i < 256; i++) {
			this.regs[0][i] = (state.regs0?.[i] ?? 0) & 0xFF;
			this.regs[1][i] = (state.regs1?.[i] ?? 0) & 0xFF;
		}
		for (let i = 0; i < 18; i++) {
			const src = state.channels?.[i];
			if (!src) continue;
			this.channels[i] = {
				...makeOplChannel(),
				...src,
				mod: { ...makeOplOperator(), ...src.mod },
				car: { ...makeOplOperator(), ...src.car },
			};
		}
		this.indexBank0 = (state.indexBank0 ?? 0) & 0xFF;
		this.indexBank1 = (state.indexBank1 ?? 0) & 0xFF;
		this.opl3Mode = Boolean(state.opl3Mode);
		this.timer1Preset = (state.timer1Preset ?? 0) & 0xFF;
		this.timer2Preset = (state.timer2Preset ?? 0) & 0xFF;
		this.timer1Running = Boolean(state.timer1Running);
		this.timer2Running = Boolean(state.timer2Running);
		this.timer1Masked = Boolean(state.timer1Masked);
		this.timer2Masked = Boolean(state.timer2Masked);
		this.timer1AccumUs = state.timer1AccumUs ?? 0;
		this.timer2AccumUs = state.timer2AccumUs ?? 0;
		this.statusReg = (state.statusReg ?? 0) & 0xFF;
	}

	attachToMemory(memory: DosMemory): void {
		memory.registerIoPortRange(0x388, 0x38B, this.portHandler);
	}

	detachFromMemory(memory: DosMemory): void {
		memory.unregisterIoPortRange(0x388, 0x38B);
	}

	advanceTimers(deltaUs: number): void {
		if (deltaUs <= 0) return;
		if (this.timer1Running) {
			const periodUs = (256 - this.timer1Preset) * 80;
			this.timer1AccumUs += deltaUs;
			if (this.timer1AccumUs >= periodUs) {
				this.timer1AccumUs %= periodUs;
				if (!this.timer1Masked) {
					this.statusReg |= 0xC0; // IRQ + Timer 1 overflow
				}
			}
		}
		if (this.timer2Running) {
			const periodUs = (256 - this.timer2Preset) * 320;
			this.timer2AccumUs += deltaUs;
			if (this.timer2AccumUs >= periodUs) {
				this.timer2AccumUs %= periodUs;
				if (!this.timer2Masked) {
					this.statusReg |= 0xA0; // IRQ + Timer 2 overflow
				}
			}
		}
	}

	private syncClock(pollBonusUs = 0): void {
		const now = nowMicros();
		const wallDelta = Math.max(0, now - this.lastClockUs);
		this.lastClockUs = now;
		this.advanceTimers(wallDelta + pollBonusUs);
	}

	readStatus(): number {
		// Classic AdLib detection polls status 35 times as a ~80 us hardware delay.
		// Adding a small 10 us step on each poll when a timer runs satisfies tight poll loops
		// while leaving an immediate single read right after start still pre-overflow.
		const pollBonus = (this.timer1Running || this.timer2Running) ? 10 : 0;
		this.syncClock(pollBonus);
		return this.statusReg & 0xE0;
	}

	in8(port: number): number {
		const offset = port & 0x03;
		if (offset === 0) {
			return this.readStatus();
		}
		return 0x00;
	}

	out8(port: number, value: number): void {
		const v = value & 0xFF;
		const offset = port & 0x03;
		if (offset === 0) {
			this.indexBank0 = v;
		} else if (offset === 1) {
			this.writeRegister(0, this.indexBank0, v);
		} else if (offset === 2) {
			this.indexBank1 = v;
		} else if (offset === 3) {
			this.writeRegister(1, this.indexBank1, v);
		}
	}

	writeRegister(bank: number, reg: number, value: number): void {
		const b = bank & 1;
		const r = reg & 0xFF;
		const v = value & 0xFF;
		this.regs[b][r] = v;

		if (b === 0) {
			if (r === 0x02) {
				this.timer1Preset = v;
				return;
			}
			if (r === 0x03) {
				this.timer2Preset = v;
				return;
			}
			if (r === 0x04) {
				this.syncClock(0);
				if ((v & 0x80) !== 0) {
					this.statusReg = 0;
					return;
				}
				this.timer1Masked = (v & 0x40) !== 0;
				this.timer2Masked = (v & 0x20) !== 0;
				const t1Start = (v & 0x01) !== 0;
				const t2Start = (v & 0x02) !== 0;
				if (t1Start && !this.timer1Running) {
					this.timer1AccumUs = 0;
				}
				if (t2Start && !this.timer2Running) {
					this.timer2AccumUs = 0;
				}
				this.timer1Running = t1Start;
				this.timer2Running = t2Start;
				return;
			}
		} else if (r === 0x05) {
			this.opl3Mode = (v & 0x01) !== 0;
			return;
		}

		// Operator registers: 0x20..0x95 and 0xE0..0xF5
		const baseReg = r & 0xE0;
		const slot = r & 0x1F;
		if (
			baseReg === 0x20 ||
			baseReg === 0x40 ||
			baseReg === 0x60 ||
			baseReg === 0x80 ||
			baseReg === 0xE0
		) {
			const op = this.findOperator(b, slot);
			if (op !== null) {
				this.applyOperatorReg(op, baseReg, v);
			}
			return;
		}

		// Channel registers: 0xA0..0xA8, 0xB0..0xB8, 0xC0..0xC8
		const chLocal = r & 0x0F;
		if (chLocal < 9) {
			const ch = this.channels[b * 9 + chLocal];
			if (r >= 0xA0 && r <= 0xA8) {
				ch.fnum = (ch.fnum & 0x300) | v;
			} else if (r >= 0xB0 && r <= 0xB8) {
				ch.fnum = (ch.fnum & 0x0FF) | ((v & 0x03) << 8);
				ch.block = (v >> 2) & 0x07;
				const nextKeyOn = (v & 0x20) !== 0;
				if (nextKeyOn && !ch.keyOn) {
					this.keyOnOperator(ch.mod);
					this.keyOnOperator(ch.car);
				} else if (!nextKeyOn && ch.keyOn) {
					this.keyOffOperator(ch.mod);
					this.keyOffOperator(ch.car);
				}
				ch.keyOn = nextKeyOn;
			} else if (r >= 0xC0 && r <= 0xC8) {
				ch.additive = (v & 0x01) !== 0;
				ch.feedback = (v >> 1) & 0x07;
				if (this.opl3Mode) {
					ch.panLeft = (v & 0x10) !== 0;
					ch.panRight = (v & 0x20) !== 0;
				} else {
					ch.panLeft = true;
					ch.panRight = true;
				}
			}
		}
	}

	private findOperator(bank: number, slot: number): OplOperator | null {
		for (let c = 0; c < 9; c++) {
			if (OPL_MOD_OFFSETS[c] === slot) return this.channels[bank * 9 + c].mod;
			if (OPL_CAR_OFFSETS[c] === slot) return this.channels[bank * 9 + c].car;
		}
		return null;
	}

	private applyOperatorReg(op: OplOperator, baseReg: number, v: number): void {
		switch (baseReg) {
			case 0x20:
				op.egt = (v & 0x20) !== 0;
				op.mult = OPL_MULT_TABLE[v & 0x0F];
				break;
			case 0x40: {
				const tl = v & 0x3F;
				op.tlGain = Math.pow(10, (-tl * 0.75) / 20);
				break;
			}
			case 0x60:
				op.ar = (v >> 4) & 0x0F;
				op.dr = v & 0x0F;
				break;
			case 0x80: {
				const sl = (v >> 4) & 0x0F;
				op.slLevel = sl === 15 ? 0 : Math.pow(10, (-sl * 3.0) / 20);
				op.rr = v & 0x0F;
				break;
			}
			case 0xE0:
				op.waveform = v & 0x07;
				break;
		}
	}

	private keyOnOperator(op: OplOperator): void {
		op.phase = 0;
		op.prevOut1 = 0;
		op.prevOut2 = 0;
		if (op.ar >= 15) {
			op.envLevel = 1.0;
			op.envState = ENV_DECAY;
		} else if (op.ar > 0) {
			op.envState = ENV_ATTACK;
		} else {
			op.envState = ENV_OFF;
		}
	}

	private keyOffOperator(op: OplOperator): void {
		if (op.envState !== ENV_OFF) {
			op.envState = ENV_RELEASE;
		}
	}

	private stepEnvelope(op: OplOperator, sampleRate: number): number {
		switch (op.envState) {
			case ENV_OFF:
				return 0;
			case ENV_ATTACK: {
				const step = oplRateStep(op.ar, sampleRate, true);
				op.envLevel += step;
				if (op.envLevel >= 1.0) {
					op.envLevel = 1.0;
					op.envState = ENV_DECAY;
				}
				return op.envLevel;
			}
			case ENV_DECAY: {
				const step = oplRateStep(op.dr, sampleRate, false);
				op.envLevel -= step;
				if (op.envLevel <= op.slLevel) {
					op.envLevel = op.slLevel;
					op.envState = op.egt ? ENV_SUSTAIN : ENV_RELEASE;
				}
				return op.envLevel;
			}
			case ENV_SUSTAIN:
				return op.envLevel;
			case ENV_RELEASE: {
				const step = oplRateStep(op.rr, sampleRate, false);
				op.envLevel -= step;
				if (op.envLevel <= 0.0001) {
					op.envLevel = 0;
					op.envState = ENV_OFF;
				}
				return op.envLevel;
			}
			default:
				return 0;
		}
	}

	// Mixes 2-operator FM synth output into an interleaved stereo Float32Array.
	renderStereo(
		out: Float32Array,
		numFrames: number,
		sampleRate = 44100,
		gainL = 1.0,
		gainR = 1.0,
	): void {
		if (numFrames <= 0) return;
		const activeChannels = this.opl3Mode ? 18 : 9;

		let anyActive = false;
		for (let c = 0; c < activeChannels; c++) {
			const ch = this.channels[c];
			if (ch.mod.envState !== ENV_OFF || ch.car.envState !== ENV_OFF) {
				anyActive = true;
				break;
			}
		}
		if (!anyActive) return;

		if (isVibeHotReady()) {
			const buf = this.hotChannelsBuf;
			for (let c = 0; c < activeChannels; c++) {
				const ch = this.channels[c];
				const base = c * HOT_OPL_CH_STRIDE;
				buf[base + 0] = ch.fnum;
				buf[base + 1] = ch.block;
				buf[base + 2] = ch.feedback;
				buf[base + 3] = ch.additive ? 1 : 0;
				buf[base + 4] = ch.panLeft ? 1 : 0;
				buf[base + 5] = ch.panRight ? 1 : 0;

				const mod = ch.mod;
				buf[base + 6] = mod.phase;
				buf[base + 7] = mod.mult;
				buf[base + 8] = mod.tlGain;
				buf[base + 9] = mod.waveform;
				buf[base + 10] = mod.ar;
				buf[base + 11] = mod.dr;
				buf[base + 12] = mod.slLevel;
				buf[base + 13] = mod.rr;
				buf[base + 14] = mod.egt ? 1 : 0;
				buf[base + 15] = mod.envState;
				buf[base + 16] = mod.envLevel;
				buf[base + 17] = mod.prevOut1;
				buf[base + 18] = mod.prevOut2;

				const car = ch.car;
				buf[base + 19] = car.phase;
				buf[base + 20] = car.mult;
				buf[base + 21] = car.tlGain;
				buf[base + 22] = car.waveform;
				buf[base + 23] = car.ar;
				buf[base + 24] = car.dr;
				buf[base + 25] = car.slLevel;
				buf[base + 26] = car.rr;
				buf[base + 27] = car.egt ? 1 : 0;
				buf[base + 28] = car.envState;
				buf[base + 29] = car.envLevel;
				buf[base + 30] = car.prevOut1;
				buf[base + 31] = car.prevOut2;
			}
			if (hotAudioOpl3RenderStereo(out, numFrames, buf, activeChannels, sampleRate, gainL, gainR, this.opl3Mode)) {
				for (let c = 0; c < activeChannels; c++) {
					const ch = this.channels[c];
					const base = c * HOT_OPL_CH_STRIDE;
					ch.mod.phase = buf[base + 6];
					ch.mod.envState = buf[base + 15] | 0;
					ch.mod.envLevel = buf[base + 16];
					ch.mod.prevOut1 = buf[base + 17];
					ch.mod.prevOut2 = buf[base + 18];
					ch.car.phase = buf[base + 19];
					ch.car.envState = buf[base + 28] | 0;
					ch.car.envLevel = buf[base + 29];
				}
				return;
			}
		}

		const channelScale = 0.22;

		for (let f = 0; f < numFrames; f++) {
			let sumL = 0;
			let sumR = 0;

			for (let c = 0; c < activeChannels; c++) {
				const ch = this.channels[c];
				const modEnv = this.stepEnvelope(ch.mod, sampleRate);
				const carEnv = this.stepEnvelope(ch.car, sampleRate);
				if (modEnv === 0 && carEnv === 0) continue;

				const baseFreq = (ch.fnum * OPL_SAMPLE_CLOCK_HZ) / (1 << (20 - ch.block));
				const modInc = (baseFreq * ch.mod.mult) / sampleRate;
				const carInc = (baseFreq * ch.car.mult) / sampleRate;

				// Modulator with self-feedback
				const fbScale = ch.feedback > 0 ? Math.pow(2, ch.feedback - 7) : 0;
				const fbMod = fbScale * (ch.mod.prevOut1 + ch.mod.prevOut2) * 0.5;
				const modOut =
					evalOplWaveform(ch.mod.phase + fbMod, ch.mod.waveform, this.opl3Mode) *
					modEnv *
					ch.mod.tlGain;
				ch.mod.prevOut2 = ch.mod.prevOut1;
				ch.mod.prevOut1 = modOut;
				ch.mod.phase = (ch.mod.phase + modInc) % 1;

				// Carrier (phase-modulated by modulator or additive)
				let sample: number;
				if (ch.additive) {
					const carOut =
						evalOplWaveform(ch.car.phase, ch.car.waveform, this.opl3Mode) *
						carEnv *
						ch.car.tlGain;
					sample = (modOut + carOut) * 0.5;
				} else {
					const pm = modOut * 0.5;
					sample =
						evalOplWaveform(ch.car.phase + pm, ch.car.waveform, this.opl3Mode) *
						carEnv *
						ch.car.tlGain;
				}
				ch.car.phase = (ch.car.phase + carInc) % 1;

				const scaled = sample * channelScale;
				if (!this.opl3Mode || ch.panLeft) sumL += scaled;
				if (!this.opl3Mode || ch.panRight) sumR += scaled;
			}

			out[f * 2] += sumL * gainL;
			out[f * 2 + 1] += sumR * gainR;
		}
	}
}

export interface SoundBlaster16Options {
	basePort?: number;
	irq?: number;
	dma8?: number;
	dma16?: number;
	opl3?: Opl3Synth;
	onIrq?: (irq: number, is16Bit: boolean) => void;
	onMicDemandChange?: (active: boolean) => void;
}

const MIC_RING_CAP = 65536;
const MIC_RING_MASK = MIC_RING_CAP - 1;

export class SoundBlaster16 {
	readonly basePort: number;
	irq: number;
	dma8: number;
	dma16: number;
	readonly opl3: Opl3Synth;
	private readonly onIrq?: (irq: number, is16Bit: boolean) => void;
	private onMicDemandChange: ((active: boolean) => void) | null = null;
	private lastMicDemand = false;

	// CT1745 Mixer state
	private mixerAddr = 0;
	private readonly mixerRegs = new Uint8Array(256);
	private irqStatus = 0; // bit 0 = 8-bit DMA/DSP, bit 1 = 16-bit DMA, bit 2 = MPU

	// DSP v4.05 state
	private resetState = 0;
	private readonly readQueue: number[] = [];
	private activeCmd = 0;
	private expectedParams = 0;
	private readonly paramBuf: number[] = [];
	private testReg = 0;
	speakerOn = false;
	sampleRate = 22050;
	inputSampleRate = 22050;

	// DMA playback state
	dmaActive = false;
	dma16Active = false;
	dmaAutoInit = false;
	dmaExitAutoInit = false;
	dmaPaused8 = false;
	dmaPaused16 = false;
	dmaSigned = false;
	dmaStereo = false;
	dmaBlockSize = 0x800; // samples per block
	dmaRemaining = 0;
	private silenceRemaining = 0;
	private dmaSampleAccum = 0;
	private currentLeft = 0;
	private currentRight = 0;
	private directDacLevel = 0;
	// output smoothing, render-side only (not part of the snapshot: it settles within 5 ms).
	// prev* is the DSP sample before current*, so output interpolates between them instead of a
	// zero-order hold; out* is the last level sent, held and decayed when the DSP stops between
	// single-cycle blocks or pauses, where dropping straight to 0 clicked; gate ramps speaker
	// on/off over 2 ms
	private prevLeft = 0;
	private prevRight = 0;
	private outLeft = 0;
	private outRight = 0;
	private gate = 0;
	private readonly hotSb16State = new Float32Array(HOT_SB16_STATE_LEN);
	private streaming = false;

	// DMA ADC / recording state
	adcActive = false;
	adc16Active = false;
	adcAutoInit = false;
	adcExitAutoInit = false;
	adcSigned = false;
	adcStereo = false;
	adcBlockSize = 0x800;
	adcRemaining = 0;
	private adcSampleAccum = 0;
	private readonly adcFrameBuf = new Uint8Array(4);

	// Host microphone PCM input ring buffer (mono Int16) + linear resampler state
	private readonly micRing = new Int16Array(MIC_RING_CAP);
	private micHead = 0;
	private micTail = 0;
	private micCount = 0;
	private micFrac = 0;
	private micSampleRate = 48000;

	private attachedMemory: DosMemory | null = null;
	private readonly portHandler: IoPortHandler;

	constructor(options?: SoundBlaster16Options) {
		this.basePort = options?.basePort ?? 0x220;
		this.irq = options?.irq ?? 5;
		this.dma8 = options?.dma8 ?? 1;
		this.dma16 = options?.dma16 ?? 5;
		this.opl3 = options?.opl3 ?? new Opl3Synth();
		this.onIrq = options?.onIrq;
		this.onMicDemandChange = options?.onMicDemandChange ?? null;

		this.portHandler = {
			in8: (port: number) => this.in8(port),
			out8: (port: number, value: number) => this.out8(port, value),
		};

		this.resetMixer();
		this.resetDsp();
	}

	// a capture in the middle of a DMA block keeps its position, so the resumed guest gets its
	// end-of-block IRQ at the right sample instead of a fresh, silent DSP
	exportState(): SoundBlaster16State {
		return {
			irq: this.irq,
			dma8: this.dma8,
			dma16: this.dma16,
			mixerAddr: this.mixerAddr & 0xFF,
			mixerRegs: Array.from(this.mixerRegs),
			irqStatus: this.irqStatus & 0x07,
			resetState: this.resetState,
			readQueue: this.readQueue.slice(),
			activeCmd: this.activeCmd & 0xFF,
			expectedParams: this.expectedParams,
			paramBuf: this.paramBuf.slice(),
			testReg: this.testReg & 0xFF,
			speakerOn: this.speakerOn,
			sampleRate: this.sampleRate,
			inputSampleRate: this.inputSampleRate,
			dmaActive: this.dmaActive,
			dma16Active: this.dma16Active,
			dmaAutoInit: this.dmaAutoInit,
			dmaExitAutoInit: this.dmaExitAutoInit,
			dmaPaused8: this.dmaPaused8,
			dmaPaused16: this.dmaPaused16,
			dmaSigned: this.dmaSigned,
			dmaStereo: this.dmaStereo,
			dmaBlockSize: this.dmaBlockSize,
			dmaRemaining: this.dmaRemaining,
			silenceRemaining: this.silenceRemaining,
			dmaSampleAccum: this.dmaSampleAccum,
			currentLeft: this.currentLeft,
			currentRight: this.currentRight,
			directDacLevel: this.directDacLevel,
			prevLeft: this.prevLeft,
			prevRight: this.prevRight,
			outLeft: this.outLeft,
			outRight: this.outRight,
			gate: this.gate,
			streaming: this.streaming,
			adcActive: this.adcActive,
			adc16Active: this.adc16Active,
			adcAutoInit: this.adcAutoInit,
			adcExitAutoInit: this.adcExitAutoInit,
			adcSigned: this.adcSigned,
			adcStereo: this.adcStereo,
			adcBlockSize: this.adcBlockSize,
			adcRemaining: this.adcRemaining,
			adcSampleAccum: this.adcSampleAccum,
		};
	}

	importState(state: SoundBlaster16State): void {
		this.resetMixer();
		this.resetDsp();
		this.irq = state.irq ?? this.irq;
		this.dma8 = state.dma8 ?? this.dma8;
		this.dma16 = state.dma16 ?? this.dma16;
		this.mixerAddr = (state.mixerAddr ?? 0) & 0xFF;
		if (state.mixerRegs) {
			for (let i = 0; i < 256; i++) this.mixerRegs[i] = (state.mixerRegs[i] ?? 0) & 0xFF;
		}
		this.irqStatus = (state.irqStatus ?? 0) & 0x07;
		this.resetState = state.resetState ?? 0;
		this.readQueue.push(...(state.readQueue ?? []).map((b) => b & 0xFF));
		this.activeCmd = (state.activeCmd ?? 0) & 0xFF;
		this.expectedParams = state.expectedParams ?? 0;
		this.paramBuf.push(...(state.paramBuf ?? []).map((b) => b & 0xFF));
		this.testReg = (state.testReg ?? 0) & 0xFF;
		this.speakerOn = Boolean(state.speakerOn);
		this.sampleRate = state.sampleRate ?? 22050;
		this.inputSampleRate = state.inputSampleRate ?? 22050;
		this.dmaActive = Boolean(state.dmaActive);
		this.dma16Active = Boolean(state.dma16Active);
		this.dmaAutoInit = Boolean(state.dmaAutoInit);
		this.dmaExitAutoInit = Boolean(state.dmaExitAutoInit);
		this.dmaPaused8 = Boolean(state.dmaPaused8);
		this.dmaPaused16 = Boolean(state.dmaPaused16);
		this.dmaSigned = Boolean(state.dmaSigned);
		this.dmaStereo = Boolean(state.dmaStereo);
		this.dmaBlockSize = state.dmaBlockSize ?? 0x800;
		this.dmaRemaining = state.dmaRemaining ?? 0;
		this.silenceRemaining = state.silenceRemaining ?? 0;
		this.dmaSampleAccum = state.dmaSampleAccum ?? 0;
		this.currentLeft = state.currentLeft ?? 0;
		this.currentRight = state.currentRight ?? 0;
		this.directDacLevel = state.directDacLevel ?? 0;
		this.prevLeft = state.prevLeft ?? this.currentLeft;
		this.prevRight = state.prevRight ?? this.currentRight;
		this.outLeft = state.outLeft ?? this.currentLeft;
		this.outRight = state.outRight ?? this.currentRight;
		this.gate = state.gate ?? (this.speakerOn && (this.dmaActive || this.dma16Active) ? 1 : 0);
		this.streaming = state.streaming ?? (this.dmaActive || this.dma16Active);
		this.adcActive = Boolean(state.adcActive);
		this.adc16Active = Boolean(state.adc16Active);
		this.adcAutoInit = Boolean(state.adcAutoInit);
		this.adcExitAutoInit = Boolean(state.adcExitAutoInit);
		this.adcSigned = Boolean(state.adcSigned);
		this.adcStereo = Boolean(state.adcStereo);
		this.adcBlockSize = state.adcBlockSize ?? 0x800;
		this.adcRemaining = state.adcRemaining ?? 0;
		this.adcSampleAccum = state.adcSampleAccum ?? 0;
		this.notifyMicDemand();
	}

	attachToMemory(memory: DosMemory): void {
		this.attachedMemory = memory;
		memory.registerIoPortRange(this.basePort, this.basePort + 0x0F, this.portHandler);
	}

	detachFromMemory(memory: DosMemory): void {
		memory.unregisterIoPortRange(this.basePort, this.basePort + 0x0F);
		if (this.attachedMemory === memory) {
			this.attachedMemory = null;
		}
	}

	resetMixer(): void {
		this.mixerRegs.fill(0);
		this.mixerAddr = 0;
		// Default SB16 volumes: full (0xF8 in 5-bit SB16 regs, 0xCC in SB Pro regs)
		this.mixerRegs[0x04] = 0xCC; // Voice
		this.mixerRegs[0x0A] = 0x06; // SBPro Mic level
		this.mixerRegs[0x0C] = 0x00; // SBPro Input filter/source (Mic)
		this.mixerRegs[0x22] = 0xCC; // Master
		this.mixerRegs[0x26] = 0xCC; // FM
		this.mixerRegs[0x30] = 0xF8; // Master L
		this.mixerRegs[0x31] = 0xF8; // Master R
		this.mixerRegs[0x32] = 0xF8; // Voice L
		this.mixerRegs[0x33] = 0xF8; // Voice R
		this.mixerRegs[0x34] = 0xF8; // FM L
		this.mixerRegs[0x35] = 0xF8; // FM R
		this.mixerRegs[0x3A] = 0xF8; // SB16 Mic volume
		this.mixerRegs[0x3D] = 0x01; // SB16 Input Switch L (Mic enabled)
		this.mixerRegs[0x3E] = 0x01; // SB16 Input Switch R (Mic enabled)
		this.mixerRegs[0x3F] = 0x00; // SB16 Input Gain L (1x)
		this.mixerRegs[0x40] = 0x00; // SB16 Input Gain R (1x)
		this.mixerRegs[0x43] = 0x01; // SB16 Mic AGC enabled
		this.syncIrqDmaMixerRegs();
	}

	private syncIrqDmaMixerRegs(): void {
		let irqMask = 0x02; // IRQ 5
		if (this.irq === 2 || this.irq === 9) irqMask = 0x01;
		else if (this.irq === 5) irqMask = 0x02;
		else if (this.irq === 7) irqMask = 0x04;
		else if (this.irq === 10) irqMask = 0x08;
		this.mixerRegs[0x80] = irqMask;

		let dmaMask = 0;
		if (this.dma8 === 0) dmaMask |= 0x01;
		else if (this.dma8 === 1) dmaMask |= 0x02;
		else if (this.dma8 === 3) dmaMask |= 0x08;
		if (this.dma16 === 5) dmaMask |= 0x20;
		else if (this.dma16 === 6) dmaMask |= 0x40;
		else if (this.dma16 === 7) dmaMask |= 0x80;
		this.mixerRegs[0x81] = dmaMask;
	}

	resetDsp(): void {
		this.readQueue.length = 0;
		this.activeCmd = 0;
		this.expectedParams = 0;
		this.paramBuf.length = 0;
		this.speakerOn = false;
		this.dmaActive = false;
		this.dma16Active = false;
		this.dmaAutoInit = false;
		this.dmaExitAutoInit = false;
		this.dmaPaused8 = false;
		this.dmaPaused16 = false;
		this.dmaSigned = false;
		this.dmaStereo = false;
		this.dmaRemaining = 0;
		this.silenceRemaining = 0;
		this.dmaSampleAccum = 0;
		this.currentLeft = 0;
		this.currentRight = 0;
		this.directDacLevel = 0;
		this.streaming = false;
		this.adcActive = false;
		this.adc16Active = false;
		this.adcAutoInit = false;
		this.adcExitAutoInit = false;
		this.adcSigned = false;
		this.adcStereo = false;
		this.adcRemaining = 0;
		this.adcSampleAccum = 0;
		this.irqStatus = 0;
		this.notifyMicDemand();
	}

	setOnMicDemandChange(cb: ((active: boolean) => void) | null): void {
		this.onMicDemandChange = cb;
	}

	isRecording(): boolean {
		if (!this.adcActive) return false;
		const paused = this.adc16Active ? this.dmaPaused16 : this.dmaPaused8;
		return !paused;
	}

	private notifyMicDemand(): void {
		const active = this.isRecording();
		if (active === this.lastMicDemand) return;
		this.lastMicDemand = active;
		if (this.onMicDemandChange) {
			this.onMicDemandChange(active);
		}
	}

	pushMicSamples(samples: Int16Array, sampleRate = 48000): void {
		if (samples.length === 0) return;
		if (Number.isFinite(sampleRate) && sampleRate > 0) {
			this.micSampleRate = Math.max(4000, Math.min(192000, Math.round(sampleRate)));
		}
		for (let i = 0; i < samples.length; i++) {
			if (this.micCount >= MIC_RING_CAP) {
				this.micHead = (this.micHead + 1) & MIC_RING_MASK;
				this.micCount--;
				this.micFrac = 0;
			}
			this.micRing[this.micTail] = samples[i];
			this.micTail = (this.micTail + 1) & MIC_RING_MASK;
			this.micCount++;
		}
	}

	clearMicBuffer(): void {
		this.micHead = 0;
		this.micTail = 0;
		this.micCount = 0;
		this.micFrac = 0;
	}

	getMicInputGain(): [number, number] {
		const micVol = ((this.mixerRegs[0x3A] >> 3) & 0x1F) / 31;
		const enL = (this.mixerRegs[0x3D] & 0x01) !== 0;
		const enR = (this.mixerRegs[0x3E] & 0x01) !== 0;
		const gainL = enL ? micVol * (1 << ((this.mixerRegs[0x3F] >> 6) & 0x03)) : 0;
		const gainR = enR ? micVol * (1 << ((this.mixerRegs[0x40] >> 6) & 0x03)) : 0;
		return [gainL, gainR];
	}

	private pullResampledMicSample(): number {
		if (this.micCount === 0) return 0;
		const s0 = this.micRing[this.micHead];
		const s1 = this.micCount > 1 ? this.micRing[(this.micHead + 1) & MIC_RING_MASK] : s0;
		const sample = s0 + (s1 - s0) * this.micFrac;
		const stepF = this.micSampleRate / Math.max(1, this.inputSampleRate);
		this.micFrac += stepF;
		const step = Math.floor(this.micFrac);
		this.micFrac -= step;
		if (step >= this.micCount) {
			this.micHead = this.micTail;
			this.micCount = 0;
			this.micFrac = 0;
		} else if (step > 0) {
			this.micHead = (this.micHead + step) & MIC_RING_MASK;
			this.micCount -= step;
		}
		return sample;
	}

	private encode8BitSample(sample: number, signed: boolean): number {
		const clamped = Math.max(-32768, Math.min(32767, Math.round(sample)));
		if (signed) {
			return (clamped >> 8) & 0xFF;
		}
		return Math.max(0, Math.min(255, (clamped >> 8) + 128)) & 0xFF;
	}

	private encode16BitSample(sample: number, signed: boolean): number {
		const clamped = Math.max(-32768, Math.min(32767, Math.round(sample)));
		if (signed) {
			return clamped & 0xFFFF;
		}
		return (clamped + 32768) & 0xFFFF;
	}

	getMasterVolume(): [number, number] {
		return [
			((this.mixerRegs[0x30] >> 3) & 0x1F) / 31,
			((this.mixerRegs[0x31] >> 3) & 0x1F) / 31,
		];
	}

	getVoiceVolume(): [number, number] {
		return [
			((this.mixerRegs[0x32] >> 3) & 0x1F) / 31,
			((this.mixerRegs[0x33] >> 3) & 0x1F) / 31,
		];
	}

	getFmVolume(): [number, number] {
		return [
			((this.mixerRegs[0x34] >> 3) & 0x1F) / 31,
			((this.mixerRegs[0x35] >> 3) & 0x1F) / 31,
		];
	}

	getIrqStatus(): number {
		return this.irqStatus;
	}

	private pushRead(byte: number): void {
		this.readQueue.push(byte & 0xFF);
	}

	private triggerIrq(is16Bit: boolean, mem?: DosMemory | null): void {
		this.irqStatus |= is16Bit ? 0x02 : 0x01;
		const targetMem = mem ?? this.attachedMemory;
		if (targetMem !== null) {
			targetMem.raiseIrq(this.irq);
		}
		if (this.onIrq) {
			this.onIrq(this.irq, is16Bit);
		}
	}

	in8(port: number): number {
		const offset = (port - this.basePort) & 0x0F;
		switch (offset) {
			case 0x00:
			case 0x01:
			case 0x02:
			case 0x03:
				return this.opl3.in8(offset);
			case 0x04:
				return this.mixerAddr;
			case 0x05:
				return this.readMixer(this.mixerAddr);
			case 0x08:
			case 0x09:
				return this.opl3.in8(offset & 0x01);
			case 0x0A: // DSP Read Data
				return this.readQueue.length > 0 ? this.readQueue.shift()! : 0xAA;
			case 0x0C: // DSP Write-Buffer Status (bit 7 = 0 ready)
				return 0x7F;
			case 0x0E: // DSP Read-Buffer Status + 8-bit IRQ acknowledge
				this.irqStatus &= ~0x01;
				return this.readQueue.length > 0 ? 0xFF : 0x7F;
			case 0x0F: // 16-bit IRQ acknowledge
				this.irqStatus &= ~0x02;
				return 0xFF;
			default:
				return 0xFF;
		}
	}

	out8(port: number, value: number): void {
		const offset = (port - this.basePort) & 0x0F;
		const v = value & 0xFF;
		switch (offset) {
			case 0x00:
			case 0x01:
			case 0x02:
			case 0x03:
				this.opl3.out8(offset, v);
				break;
			case 0x04:
				this.mixerAddr = v;
				break;
			case 0x05:
				this.writeMixer(this.mixerAddr, v);
				break;
			case 0x06: // DSP Reset
				if ((v & 0x01) !== 0) {
					this.resetState = 1;
				} else if (this.resetState === 1) {
					this.resetState = 0;
					this.resetDsp();
					this.pushRead(0xAA);
				}
				break;
			case 0x08:
			case 0x09:
				this.opl3.out8(offset & 0x01, v);
				break;
			case 0x0C: // DSP Write Command / Data
				this.handleDspWrite(v);
				break;
		}
	}

	private readMixer(reg: number): number {
		const r = reg & 0xFF;
		if (r === 0x82) {
			return 0x20 | (this.irqStatus & 0x07);
		}
		return this.mixerRegs[r];
	}

	private writeMixer(reg: number, value: number): void {
		const r = reg & 0xFF;
		const v = value & 0xFF;
		if (r === 0x00) {
			this.resetMixer();
			return;
		}
		this.mixerRegs[r] = v;

		// Mirror SB Pro 4-bit volume regs to SB16 5-bit regs and vice versa.
		if (r === 0x04) {
			this.mixerRegs[0x32] = (v & 0xF0) | ((v & 0x10) >> 1);
			this.mixerRegs[0x33] = ((v & 0x0F) << 4) | ((v & 0x01) << 3);
		} else if (r === 0x0A) {
			const lvl = v & 0x07;
			this.mixerRegs[0x3A] = (lvl << 5) | (lvl !== 0 ? 0x18 : 0);
		} else if (r === 0x0C) {
			const src = (v >> 1) & 0x03;
			if (src === 1) {
				this.mixerRegs[0x3D] = 0x04;
				this.mixerRegs[0x3E] = 0x02;
			} else if (src === 3) {
				this.mixerRegs[0x3D] = 0x10;
				this.mixerRegs[0x3E] = 0x08;
			} else {
				this.mixerRegs[0x3D] = 0x01;
				this.mixerRegs[0x3E] = 0x01;
			}
		} else if (r === 0x22) {
			this.mixerRegs[0x30] = (v & 0xF0) | ((v & 0x10) >> 1);
			this.mixerRegs[0x31] = ((v & 0x0F) << 4) | ((v & 0x01) << 3);
		} else if (r === 0x26) {
			this.mixerRegs[0x34] = (v & 0xF0) | ((v & 0x10) >> 1);
			this.mixerRegs[0x35] = ((v & 0x0F) << 4) | ((v & 0x01) << 3);
		} else if (r === 0x3A) {
			this.mixerRegs[0x0A] = (v >> 5) & 0x07;
		} else if (r === 0x80) {
			if (v & 0x01) this.irq = 2;
			else if (v & 0x02) this.irq = 5;
			else if (v & 0x04) this.irq = 7;
			else if (v & 0x08) this.irq = 10;
		} else if (r === 0x81) {
			if (v & 0x01) this.dma8 = 0;
			else if (v & 0x02) this.dma8 = 1;
			else if (v & 0x08) this.dma8 = 3;
			if (v & 0x20) this.dma16 = 5;
			else if (v & 0x40) this.dma16 = 6;
			else if (v & 0x80) this.dma16 = 7;
		}
	}

	private handleDspWrite(val: number): void {
		if (this.expectedParams > 0) {
			this.paramBuf.push(val);
			this.expectedParams--;
			if (this.expectedParams === 0) {
				this.executeDspCommand(this.activeCmd, this.paramBuf);
				this.activeCmd = 0;
				this.paramBuf.length = 0;
			}
			return;
		}

		// Determine parameter count for new DSP command.
		const cmd = val & 0xFF;
		if ((cmd >= 0xB0 && cmd <= 0xBF) || (cmd >= 0xC0 && cmd <= 0xCF)) {
			this.activeCmd = cmd;
			this.expectedParams = 3;
			this.paramBuf.length = 0;
			return;
		}

		switch (cmd) {
			case 0x10: // Direct 8-bit DAC
			case 0x40: // Set time constant
			case 0xE0: // DSP identify
			case 0xE4: // Write test register
				this.activeCmd = cmd;
				this.expectedParams = 1;
				this.paramBuf.length = 0;
				return;
			case 0x14: // Single-cycle 8-bit DMA DAC
			case 0x24: // Single-cycle 8-bit DMA ADC
			case 0x41: // Set output sample rate
			case 0x42: // Set input sample rate
			case 0x48: // Set DMA block size
			case 0x80: // Silence DAC
				this.activeCmd = cmd;
				this.expectedParams = 2;
				this.paramBuf.length = 0;
				return;
			default:
				this.executeDspCommand(cmd, []);
				return;
		}
	}

	private executeDspCommand(cmd: number, params: number[]): void {
		// SB16 16-bit DMA commands (0xB0..0xBF) and 8-bit DMA commands (0xC0..0xCF)
		if ((cmd >= 0xB0 && cmd <= 0xBF) || (cmd >= 0xC0 && cmd <= 0xCF)) {
			const is16 = cmd < 0xC0;
			const isAdc = (cmd & 0x08) !== 0;
			const autoInit = (cmd & 0x04) !== 0;
			const mode = params[0] & 0xFF;
			const len = ((params[2] << 8) | params[1]) + 1;
			if (isAdc) {
				this.adc16Active = is16;
				this.adcActive = true;
				this.adcAutoInit = autoInit;
				this.adcExitAutoInit = false;
				if (is16) this.dmaPaused16 = false;
				else this.dmaPaused8 = false;
				this.adcStereo = (mode & 0x20) !== 0;
				this.adcSigned = (mode & 0x10) !== 0;
				this.adcBlockSize = len;
				this.adcRemaining = len;
				this.adcSampleAccum = 0;
				this.notifyMicDemand();
			} else {
				this.dma16Active = is16;
				this.dmaActive = true;
				this.dmaAutoInit = autoInit;
				this.dmaExitAutoInit = false;
				if (is16) this.dmaPaused16 = false;
				else this.dmaPaused8 = false;
				this.dmaStereo = (mode & 0x20) !== 0;
				this.dmaSigned = (mode & 0x10) !== 0;
				this.dmaBlockSize = len;
				this.dmaRemaining = len;
				this.speakerOn = true;
			}
			return;
		}

		switch (cmd) {
			case 0x10: // Direct 8-bit DAC
				this.directDacLevel = ((params[0] & 0xFF) - 128) / 128;
				break;
			case 0x14: { // Single-cycle 8-bit DMA
				const len = ((params[1] << 8) | params[0]) + 1;
				this.dma16Active = false;
				this.dmaActive = true;
				this.dmaAutoInit = false;
				this.dmaExitAutoInit = false;
				this.dmaPaused8 = false;
				this.dmaStereo = false;
				this.dmaSigned = false;
				this.dmaBlockSize = len;
				this.dmaRemaining = len;
				break;
			}
			case 0x1C: // Auto-init 8-bit DMA
			case 0x90: // High-speed auto-init 8-bit DMA
				this.dma16Active = false;
				this.dmaActive = true;
				this.dmaAutoInit = true;
				this.dmaExitAutoInit = false;
				this.dmaPaused8 = false;
				this.dmaStereo = false;
				this.dmaSigned = false;
				this.dmaRemaining = this.dmaBlockSize;
				break;
			case 0x20: { // Direct 8-bit ADC
				const raw = this.pullResampledMicSample();
				const [gainL, gainR] = this.getMicInputGain();
				const gain = Math.max(gainL, gainR);
				this.pushRead(this.encode8BitSample(raw * gain, false));
				break;
			}
			case 0x24: { // Single-cycle 8-bit DMA ADC
				const len = ((params[1] << 8) | params[0]) + 1;
				this.adc16Active = false;
				this.adcActive = true;
				this.adcAutoInit = false;
				this.adcExitAutoInit = false;
				this.dmaPaused8 = false;
				this.adcStereo = false;
				this.adcSigned = false;
				this.adcBlockSize = len;
				this.adcRemaining = len;
				this.adcSampleAccum = 0;
				this.notifyMicDemand();
				break;
			}
			case 0x2C: // Auto-init 8-bit DMA ADC
			case 0x98: // High-speed auto-init 8-bit DMA ADC
				this.adc16Active = false;
				this.adcActive = true;
				this.adcAutoInit = true;
				this.adcExitAutoInit = false;
				this.dmaPaused8 = false;
				this.adcStereo = false;
				this.adcSigned = false;
				this.adcBlockSize = this.dmaBlockSize;
				this.adcRemaining = this.dmaBlockSize;
				this.adcSampleAccum = 0;
				this.notifyMicDemand();
				break;
			case 0x99: // High-speed single-cycle 8-bit DMA ADC
				this.adc16Active = false;
				this.adcActive = true;
				this.adcAutoInit = false;
				this.adcExitAutoInit = false;
				this.dmaPaused8 = false;
				this.adcStereo = false;
				this.adcSigned = false;
				this.adcBlockSize = this.dmaBlockSize;
				this.adcRemaining = this.dmaBlockSize;
				this.adcSampleAccum = 0;
				this.notifyMicDemand();
				break;
			case 0x91: // High-speed single-cycle 8-bit DMA
				this.dma16Active = false;
				this.dmaActive = true;
				this.dmaAutoInit = false;
				this.dmaExitAutoInit = false;
				this.dmaPaused8 = false;
				this.dmaStereo = false;
				this.dmaSigned = false;
				this.dmaRemaining = this.dmaBlockSize;
				break;
			case 0x40: { // Set time constant (applies to both output and input sample rates)
				const tc = params[0] & 0xFF;
				const rate = Math.max(4000, Math.min(48000, Math.round(1000000 / Math.max(1, 256 - tc))));
				this.sampleRate = rate;
				this.inputSampleRate = rate;
				break;
			}
			case 0x41: { // Set output sample rate (big-endian)
				const rate = (params[0] << 8) | params[1];
				this.sampleRate = Math.max(4000, Math.min(48000, rate));
				break;
			}
			case 0x42: { // Set input sample rate (big-endian)
				const rate = (params[0] << 8) | params[1];
				this.inputSampleRate = Math.max(4000, Math.min(48000, rate));
				break;
			}
			case 0x48: // Set DMA block size
				this.dmaBlockSize = ((params[1] << 8) | params[0]) + 1;
				break;
			case 0x80: // Silence DAC for len + 1 samples, then raise IRQ
				this.silenceRemaining = ((params[1] << 8) | params[0]) + 1;
				break;
			case 0xD0:
				this.dmaPaused8 = true;
				this.notifyMicDemand();
				break;
			case 0xD1:
				this.speakerOn = true;
				break;
			case 0xD3:
				this.speakerOn = false;
				break;
			case 0xD4:
				this.dmaPaused8 = false;
				this.notifyMicDemand();
				break;
			case 0xD5:
				this.dmaPaused16 = true;
				this.notifyMicDemand();
				break;
			case 0xD6:
				this.dmaPaused16 = false;
				this.notifyMicDemand();
				break;
			case 0xD8:
				this.pushRead(this.speakerOn ? 0xFF : 0x00);
				break;
			case 0xD9:
				if (this.dma16Active) this.dmaExitAutoInit = true;
				if (this.adcActive && this.adc16Active) this.adcExitAutoInit = true;
				break;
			case 0xDA:
				if (!this.dma16Active) this.dmaExitAutoInit = true;
				if (this.adcActive && !this.adc16Active) this.adcExitAutoInit = true;
				break;
			case 0xE0: // DSP Identification
				this.pushRead(~params[0] & 0xFF);
				break;
			case 0xE1: // DSP Version 4.05
				this.pushRead(0x04);
				this.pushRead(0x05);
				break;
			case 0xE4:
				this.testReg = params[0] & 0xFF;
				break;
			case 0xE8:
				this.pushRead(this.testReg);
				break;
			case 0xF2:
				this.triggerIrq(false);
				break;
			case 0xF3:
				this.triggerIrq(true);
				break;
		}
	}

	private decode8BitSample(byte: number): number {
		if (this.dmaSigned) {
			const s = byte >= 128 ? byte - 256 : byte;
			return s / 128;
		}
		return (byte - 128) / 128;
	}

	private decode16BitSample(lo: number, hi: number): number {
		const u16 = lo | (hi << 8);
		if (this.dmaSigned) {
			const s = u16 >= 32768 ? u16 - 65536 : u16;
			return s / 32768;
		}
		return (u16 - 32768) / 32768;
	}

	// Advances SB16 ADC DMA recording by elapsedSec, writing resampled PCM from the mic ring
	// into guest RAM via ISA DMA and raising the SB16 IRQ at block completion.
	stepRecording(
		elapsedSec: number,
		dma?: DualDmaController | null,
		mem?: DosMemory | null,
	): void {
		if (!this.adcActive || elapsedSec <= 0) return;
		const targetMem = mem ?? this.attachedMemory;
		const paused = this.adc16Active ? this.dmaPaused16 : this.dmaPaused8;
		if (paused || dma == null || targetMem == null) return;
		const rate = Math.max(1, this.inputSampleRate);
		this.adcSampleAccum += rate * elapsedSec;
		while (this.adcSampleAccum >= 1 && this.adcActive) {
			this.adcSampleAccum -= 1;
			this.pushAdcFrame(dma, targetMem);
		}
	}

	private pushAdcFrame(dma: DualDmaController, mem: DosMemory): void {
		const ch = this.adc16Active ? this.dma16 : this.dma8;
		if (dma.isChannelMasked(ch)) {
			return;
		}
		const sampleCount = this.adcStereo ? 2 : 1;
		const raw = this.pullResampledMicSample();
		const [gainL, gainR] = this.getMicInputGain();
		const buf = this.adcFrameBuf;
		let byteLen = 0;

		if (this.adc16Active) {
			if (this.adcStereo) {
				const l = this.encode16BitSample(raw * gainL, this.adcSigned);
				const r = this.encode16BitSample(raw * gainR, this.adcSigned);
				buf[0] = l & 0xFF;
				buf[1] = (l >> 8) & 0xFF;
				buf[2] = r & 0xFF;
				buf[3] = (r >> 8) & 0xFF;
				byteLen = 4;
			} else {
				const mono = this.encode16BitSample(raw * Math.max(gainL, gainR), this.adcSigned);
				buf[0] = mono & 0xFF;
				buf[1] = (mono >> 8) & 0xFF;
				byteLen = 2;
			}
		} else {
			if (this.adcStereo) {
				buf[0] = this.encode8BitSample(raw * gainL, this.adcSigned);
				buf[1] = this.encode8BitSample(raw * gainR, this.adcSigned);
				byteLen = 2;
			} else {
				buf[0] = this.encode8BitSample(raw * Math.max(gainL, gainR), this.adcSigned);
				byteLen = 1;
			}
		}

		const written = dma.writeChannelBytes(ch, buf.subarray(0, byteLen), mem);
		if (written === 0) {
			return;
		}

		this.adcRemaining -= sampleCount;
		if (this.adcRemaining <= 0) {
			const is16 = this.adc16Active;
			this.triggerIrq(is16, mem);
			if (this.adcAutoInit && !this.adcExitAutoInit) {
				this.adcRemaining = this.adcBlockSize;
			} else {
				this.adcActive = false;
				this.adcExitAutoInit = false;
				this.adcRemaining = 0;
				this.notifyMicDemand();
			}
		}
	}

	// Pulls DMA audio samples from DualDmaController + DosMemory and mixes into stereo PCM.
	renderStereo(
		out: Float32Array,
		numFrames: number,
		outputSampleRate = 44100,
		dma?: DualDmaController | null,
		mem?: DosMemory | null,
	): void {
		if (numFrames <= 0) return;
		const targetMem = mem ?? this.attachedMemory;
		if (this.adcActive) {
			this.stepRecording(numFrames / Math.max(1, outputSampleRate), dma, targetMem);
		}
		const pausedNow = this.dma16Active ? this.dmaPaused16 : this.dmaPaused8;
		const canDmaNow = this.dmaActive && !pausedNow && dma != null && targetMem != null;
		const gateSettled = this.speakerOn ? this.gate >= 1 : this.gate <= 0;
		if (
			!canDmaNow &&
			this.silenceRemaining === 0 &&
			this.directDacLevel === 0 &&
			gateSettled &&
			Math.abs(this.outLeft) < 1e-7 &&
			Math.abs(this.outRight) < 1e-7
		) {
			this.streaming = false;
			this.outLeft = 0;
			this.outRight = 0;
			return;
		}
		const [masterL, masterR] = this.getMasterVolume();
		const [voiceL, voiceR] = this.getVoiceVolume();
		const gainL = masterL * voiceL;
		const gainR = masterR * voiceR;

		const rate = Math.max(1, outputSampleRate);
		const rateRatio = Math.max(1, this.sampleRate) / rate;
		const gateStep = 1 / (0.002 * rate);
		const holdDecay = Math.exp(-1 / (0.005 * rate));

		let frameOff = 0;

		if (isVibeHotReady() && this.silenceRemaining === 0) {
			const safeDstRate = Math.fround(rate);
			const rateRatioF32 = Math.fround(Math.fround(Math.max(1, this.sampleRate)) / safeDstRate);

			while (frameOff < numFrames && this.silenceRemaining === 0) {
				const remFrames = numFrames - frameOff;
				const paused = this.dma16Active ? this.dmaPaused16 : this.dmaPaused8;
				const canDma = this.dmaActive && !paused && dma != null && targetMem != null;

				if (canDma) {
					if (!this.streaming) {
						this.streaming = true;
						this.currentLeft = this.outLeft;
						this.currentRight = this.outRight;
						this.prevLeft = this.outLeft;
						this.prevRight = this.outRight;
					}

					const sampleCount = this.dmaStereo ? 2 : 1;
					const frameBytes = this.dma16Active ? sampleCount * 2 : sampleCount;
					const maxSafeDmaFrames = Math.max(0, Math.ceil(this.dmaRemaining / sampleCount) - 1);

					let simAccum = Math.fround(this.dmaSampleAccum);
					let chunkFrames = 0;
					let dmaFramesToPull = 0;
					while (chunkFrames < remFrames) {
						let nextAccum = Math.fround(simAccum + rateRatioF32);
						let pullsThisFrame = 0;
						while (nextAccum >= 1) {
							nextAccum = Math.fround(nextAccum - 1);
							pullsThisFrame++;
						}
						if (dmaFramesToPull + pullsThisFrame > maxSafeDmaFrames) {
							break;
						}
						simAccum = nextAccum;
						dmaFramesToPull += pullsThisFrame;
						chunkFrames++;
					}

					if (chunkFrames > 0) {
						const ch = this.dma16Active ? this.dma16 : this.dma8;
						const bytesWanted = dmaFramesToPull * frameBytes;
						const dmaBytes = bytesWanted > 0 ? dma.readChannelBytes(ch, bytesWanted, targetMem) : EMPTY_U8;

						const st = this.hotSb16State;
						st[0] = this.dmaSampleAccum;
						st[1] = this.prevLeft;
						st[2] = this.prevRight;
						st[3] = this.currentLeft;
						st[4] = this.currentRight;
						st[5] = this.outLeft;
						st[6] = this.outRight;
						st[7] = this.gate;

						const sbFlags =
							(this.dma16Active ? HOT_SB16_FLAG_16BIT : 0) |
							(this.dmaStereo ? HOT_SB16_FLAG_STEREO : 0) |
							(this.dmaSigned ? HOT_SB16_FLAG_SIGNED : 0) |
							(this.speakerOn ? HOT_SB16_FLAG_SPEAKER_ON : 0) |
							HOT_SB16_FLAG_HAS_SOURCE;

						const outView =
							frameOff === 0 && chunkFrames === numFrames
								? out
								: out.subarray(frameOff * 2, (frameOff + chunkFrames) * 2);
						const consumed = hotAudioSb16ResampleMix(
							outView,
							chunkFrames,
							dmaBytes,
							st,
							this.sampleRate,
							outputSampleRate,
							gainL,
							gainR,
							sbFlags,
						);
						if (consumed >= 0) {
							this.dmaSampleAccum = st[0];
							this.prevLeft = st[1];
							this.prevRight = st[2];
							this.currentLeft = st[3];
							this.currentRight = st[4];
							this.outLeft = st[5];
							this.outRight = st[6];
							this.gate = st[7];
							const framesConsumed = Math.floor(consumed / frameBytes);
							if (framesConsumed > 0) {
								this.dmaRemaining -= framesConsumed * sampleCount;
							}
							frameOff += chunkFrames;
							continue;
						}
					}

					this.renderSingleFrameJs(out, frameOff, rateRatio, holdDecay, gateStep, gainL, gainR, dma, targetMem);
					frameOff++;
					continue;
				}

				if (this.directDacLevel === 0) {
					this.streaming = false;
					const st = this.hotSb16State;
					st[0] = this.dmaSampleAccum;
					st[1] = this.prevLeft;
					st[2] = this.prevRight;
					st[3] = this.currentLeft;
					st[4] = this.currentRight;
					st[5] = this.outLeft;
					st[6] = this.outRight;
					st[7] = this.gate;
					const outView =
						frameOff === 0 && remFrames === numFrames
							? out
							: out.subarray(frameOff * 2, (frameOff + remFrames) * 2);
					const consumed = hotAudioSb16ResampleMix(
						outView,
						remFrames,
						EMPTY_U8,
						st,
						this.sampleRate,
						outputSampleRate,
						gainL,
						gainR,
						this.speakerOn ? HOT_SB16_FLAG_SPEAKER_ON : 0,
					);
					if (consumed >= 0) {
						this.outLeft = st[5];
						this.outRight = st[6];
						this.gate = st[7];
						return;
					}
				}

				break;
			}
		}

		for (let f = frameOff; f < numFrames; f++) {
			this.renderSingleFrameJs(out, f, rateRatio, holdDecay, gateStep, gainL, gainR, dma, targetMem);
		}
	}

	private renderSingleFrameJs(
		out: Float32Array,
		f: number,
		rateRatio: number,
		holdDecay: number,
		gateStep: number,
		gainL: number,
		gainR: number,
		dma: DualDmaController | null | undefined,
		targetMem: DosMemory | null,
	): void {
		let haveSource = false;
		let srcL = 0;
		let srcR = 0;
		if (this.silenceRemaining > 0) {
			this.dmaSampleAccum += rateRatio;
			while (this.dmaSampleAccum >= 1 && this.silenceRemaining > 0) {
				this.dmaSampleAccum -= 1;
				this.silenceRemaining--;
				if (this.silenceRemaining === 0) {
					this.triggerIrq(false, targetMem);
				}
			}
			this.streaming = false;
		} else {
			const paused = this.dma16Active ? this.dmaPaused16 : this.dmaPaused8;
			if (this.dmaActive && !paused && dma != null && targetMem != null) {
				if (!this.streaming) {
					// resume from the level the output decayed to, not from a stale sample
					this.streaming = true;
					this.currentLeft = this.outLeft;
					this.currentRight = this.outRight;
					this.prevLeft = this.outLeft;
					this.prevRight = this.outRight;
				}
				this.dmaSampleAccum += rateRatio;
				while (this.dmaSampleAccum >= 1 && this.dmaActive) {
					this.dmaSampleAccum -= 1;
					this.prevLeft = this.currentLeft;
					this.prevRight = this.currentRight;
					this.pullDmaFrame(dma, targetMem);
				}
				const t = Math.min(1, this.dmaSampleAccum);
				srcL = this.prevLeft + (this.currentLeft - this.prevLeft) * t;
				srcR = this.prevRight + (this.currentRight - this.prevRight) * t;
				haveSource = true;
			} else {
				this.streaming = false;
				if (this.directDacLevel !== 0) {
					srcL = this.directDacLevel;
					srcR = this.directDacLevel;
					haveSource = true;
				}
			}
		}

		if (haveSource) {
			this.outLeft = srcL;
			this.outRight = srcR;
		} else {
			this.outLeft *= holdDecay;
			this.outRight *= holdDecay;
			if (Math.abs(this.outLeft) < 1e-7) this.outLeft = 0;
			if (Math.abs(this.outRight) < 1e-7) this.outRight = 0;
		}
		if (this.speakerOn) this.gate = Math.min(1, this.gate + gateStep);
		else this.gate = Math.max(0, this.gate - gateStep);
		if (this.gate > 0) {
			out[f * 2] += this.outLeft * this.gate * gainL;
			out[f * 2 + 1] += this.outRight * this.gate * gainR;
		}
	}

	private pullDmaFrame(dma: DualDmaController, mem: DosMemory): void {
		const ch = this.dma16Active ? this.dma16 : this.dma8;
		const sampleCount = this.dmaStereo ? 2 : 1;
		const bytesNeeded = this.dma16Active ? sampleCount * 2 : sampleCount;
		const bytes = dma.readChannelBytes(ch, bytesNeeded, mem);
		if (bytes.length === 0) {
			return;
		}

		if (this.dma16Active) {
			const left = bytes.length >= 2 ? this.decode16BitSample(bytes[0], bytes[1]) : 0;
			const right = this.dmaStereo && bytes.length >= 4
				? this.decode16BitSample(bytes[2], bytes[3])
				: left;
			this.currentLeft = left;
			this.currentRight = right;
		} else {
			const left = this.decode8BitSample(bytes[0]);
			const right = this.dmaStereo && bytes.length >= 2
				? this.decode8BitSample(bytes[1])
				: left;
			this.currentLeft = left;
			this.currentRight = right;
		}

		this.dmaRemaining -= sampleCount;
		if (this.dmaRemaining <= 0) {
			const is16 = this.dma16Active;
			this.triggerIrq(is16, mem);
			if (this.dmaAutoInit && !this.dmaExitAutoInit) {
				this.dmaRemaining = this.dmaBlockSize;
			} else {
				this.dmaActive = false;
				this.dmaExitAutoInit = false;
				this.dmaRemaining = 0;
			}
		}
	}
}

export class PcSpeaker {
	enabled = false;
	frequencyHz = 0;
	gain = 0.18;
	private phase = 0;

	reset(): void {
		this.enabled = false;
		this.frequencyHz = 0;
		this.phase = 0;
	}

	exportState(): AudioHardwareState['speaker'] {
		return { enabled: this.enabled, frequencyHz: this.frequencyHz, phase: this.phase };
	}

	importState(state: AudioHardwareState['speaker']): void {
		this.enabled = Boolean(state.enabled);
		this.frequencyHz = state.frequencyHz ?? 0;
		this.phase = state.phase ?? 0;
	}

	setFrequency(hz: number): void {
		this.frequencyHz = Number.isFinite(hz) && hz > 0 ? hz : 0;
	}

	setEnabled(on: boolean): void {
		this.enabled = on;
	}

	// Syncs speaker gate/enable and frequency from DosMemory PIT Channel 2 and Port 0x61.
	syncFromMemory(memory: DosMemory): void {
		const port61 = memory.in8(0x61);
		const gateAndData = (port61 & 0x03) === 0x03;
		this.enabled = gateAndData;
		if (!gateAndData) return;
		const ch2 = memory.pit.channels[2];
		const reload = ch2.reload > 0 ? ch2.reload : 0x10000;
		this.frequencyHz = PIT_CLOCK_HZ / reload;
	}

	renderStereo(out: Float32Array, numFrames: number, sampleRate = 44100): void {
		if (!this.enabled || this.frequencyHz < 20 || this.frequencyHz > 20000) {
			return;
		}
		const phaseInc = this.frequencyHz / Math.max(1, sampleRate);
		for (let f = 0; f < numFrames; f++) {
			const sample = this.phase < 0.5 ? this.gain : -this.gain;
			out[f * 2] += sample;
			out[f * 2 + 1] += sample;
			this.phase = (this.phase + phaseInc) % 1;
		}
	}
}

export interface Mpu401Options {
	basePort?: number;
	onMidiByte?: (byte: number) => void;
}

export class Mpu401 {
	readonly basePort: number;
	uartMode = false;
	readonly txBuffer: number[] = [];
	private readonly rxQueue: number[] = [];
	private readonly onMidiByte?: (byte: number) => void;
	private readonly portHandler: IoPortHandler;

	constructor(options?: Mpu401Options) {
		this.basePort = options?.basePort ?? 0x330;
		this.onMidiByte = options?.onMidiByte;
		this.portHandler = {
			in8: (port: number) => this.in8(port),
			out8: (port: number, value: number) => this.out8(port, value),
		};
	}

	reset(): void {
		this.uartMode = false;
		this.rxQueue.length = 0;
		this.txBuffer.length = 0;
	}

	// txBuffer is the outgoing MIDI log the host drains, so it is not guest state
	exportState(): AudioHardwareState['mpu401'] {
		return { uartMode: this.uartMode, rxQueue: this.rxQueue.slice() };
	}

	importState(state: AudioHardwareState['mpu401']): void {
		this.uartMode = Boolean(state.uartMode);
		this.rxQueue.length = 0;
		this.rxQueue.push(...(state.rxQueue ?? []).map((b) => b & 0xFF));
	}

	attachToMemory(memory: DosMemory): void {
		memory.registerIoPortRange(this.basePort, this.basePort + 1, this.portHandler);
	}

	detachFromMemory(memory: DosMemory): void {
		memory.unregisterIoPortRange(this.basePort, this.basePort + 1);
	}

	in8(port: number): number {
		const offset = (port - this.basePort) & 0x01;
		if (offset === 0) {
			return this.rxQueue.length > 0 ? this.rxQueue.shift()! : 0x00;
		}
		// Status port (0x331): bit 7 = 0 if RX data available, bit 6 = 0 if ready for TX/cmd.
		return this.rxQueue.length > 0 ? 0x3F : 0xBF;
	}

	out8(port: number, value: number): void {
		const offset = (port - this.basePort) & 0x01;
		const v = value & 0xFF;
		if (offset === 0) {
			this.txBuffer.push(v);
			if (this.onMidiByte) {
				this.onMidiByte(v);
			}
			return;
		}
		// Command port (0x331)
		if (v === 0xFF) {
			// Reset MPU-401 to intelligent mode and enqueue ACK (0xFE).
			this.uartMode = false;
			this.rxQueue.length = 0;
			this.rxQueue.push(0xFE);
		} else if (v === 0x3F) {
			// Enter UART mode and enqueue ACK (0xFE).
			this.uartMode = true;
			this.rxQueue.push(0xFE);
		} else if (!this.uartMode) {
			this.rxQueue.push(0xFE);
		}
	}
}

export class Gameport {
	readonly port: number;
	private readonly axes = new Float32Array(4); // -1.0 .. +1.0 (0 = centered)
	private buttonsMask = 0; // bit 0..3 = 1 when pressed
	private triggerUs = 0;
	private triggered = false;
	private syntheticUs = 0;
	private useSyntheticClock = false;
	private readonly portHandler: IoPortHandler;

	constructor(port = 0x201) {
		this.port = port & 0xFFFF;
		this.portHandler = {
			in8: () => this.readStatus(),
			out8: () => this.trigger(),
		};
	}

	attachToMemory(memory: DosMemory): void {
		memory.registerIoPortRange(this.port, this.port, this.portHandler);
	}

	detachFromMemory(memory: DosMemory): void {
		memory.unregisterIoPortRange(this.port, this.port);
	}

	// axes: up to 4 values in [-1, 1]; buttons: array of booleans or 4-bit pressed mask.
	setGamepadState(axes: readonly number[], buttons: readonly boolean[] | number): void {
		for (let i = 0; i < 4; i++) {
			const v = i < axes.length ? axes[i] : 0;
			this.axes[i] = Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
		}
		if (typeof buttons === 'number') {
			this.buttonsMask = buttons & 0x0F;
		} else {
			let mask = 0;
			for (let i = 0; i < 4 && i < buttons.length; i++) {
				if (buttons[i]) mask |= 1 << i;
			}
			this.buttonsMask = mask;
		}
	}

	// Computes IBM PC gameport RC discharge duration in microseconds (24.2 us to ~1124 us).
	getAxisDischargeUs(axisIndex: number): number {
		const norm = (this.axes[axisIndex & 3] + 1) * 0.5; // 0..1
		return 24.2 + norm * 1100;
	}

	// Deterministic microsecond clock advance for tests or cycle-counted stepping.
	advanceTimeUs(deltaUs: number): void {
		if (!this.useSyntheticClock) {
			this.useSyntheticClock = true;
			this.syntheticUs = this.triggered ? this.triggerUs : 0;
		}
		this.syntheticUs += Math.max(0, deltaUs);
	}

	private currentTimeUs(): number {
		return this.useSyntheticClock ? this.syntheticUs : nowMicros();
	}

	trigger(): void {
		this.triggered = true;
		this.triggerUs = this.currentTimeUs();
	}

	readStatus(): number {
		// Buttons are active-low in bits 4..7 (0 = pressed, 1 = released).
		let val = (~this.buttonsMask & 0x0F) << 4;
		if (this.triggered) {
			const elapsed = Math.max(0, this.currentTimeUs() - this.triggerUs);
			let anyHigh = false;
			for (let i = 0; i < 4; i++) {
				if (elapsed < this.getAxisDischargeUs(i)) {
					val |= 1 << i;
					anyHigh = true;
				}
			}
			if (!anyHigh) {
				this.triggered = false;
			}
		}
		return val & 0xFF;
	}
}

function toBcdByte(n: number): number {
	const v = Math.max(0, Math.floor(n)) % 100;
	return (((Math.floor(v / 10) % 10) << 4) | (v % 10)) & 0xFF;
}

export class Mc146818Rtc {
	readonly cmos = new Uint8Array(128);
	private index = 0;
	private periodicAccumMs = 0;
	private updateAccumMs = 0;
	private readonly portHandler: IoPortHandler;

	constructor() {
		this.reset();
		this.portHandler = {
			in8: (port: number) => this.in8(port),
			out8: (port: number, value: number) => this.out8(port, value),
		};
	}

	reset(): void {
		this.cmos.fill(0);
		this.index = 0;
		this.periodicAccumMs = 0;
		this.updateAccumMs = 0;
		this.cmos[0x0A] = 0x26; // 32.768 kHz divider, 1024 Hz periodic rate (RS=6)
		this.cmos[0x0B] = 0x02; // 24-hour BCD mode
		this.cmos[0x0C] = 0x00; // Status C (IRQ flags)
		this.cmos[0x0D] = 0x80; // Status D (VRT battery valid)
	}

	attachToMemory(memory: DosMemory): void {
		memory.registerIoPortRange(0x70, 0x71, this.portHandler);
	}

	detachFromMemory(memory: DosMemory): void {
		memory.unregisterIoPortRange(0x70, 0x71);
	}

	in8(port: number): number {
		if ((port & 0xFF) === 0x71) {
			return this.readRegister(this.index);
		}
		return 0xFF;
	}

	out8(port: number, value: number): void {
		const v = value & 0xFF;
		if ((port & 0xFF) === 0x70) {
			this.index = v & 0x7F;
		} else if ((port & 0xFF) === 0x71) {
			this.writeRegister(this.index, v);
		}
	}

	readRegister(reg: number, date?: Date): number {
		const r = reg & 0x7F;
		const statusB = this.cmos[0x0B];
		const isBinary = (statusB & 0x04) !== 0;
		const is24Hour = (statusB & 0x02) !== 0;
		const enc = (n: number): number => (isBinary ? n & 0xFF : toBcdByte(n));

		if (r <= 0x09 || r === 0x32) {
			const now = date ?? new Date();
			switch (r) {
				case 0x00: return enc(now.getSeconds());
				case 0x02: return enc(now.getMinutes());
				case 0x04: {
					const h = now.getHours();
					if (is24Hour) return enc(h);
					const pm = h >= 12 ? 0x80 : 0x00;
					const h12 = h % 12 === 0 ? 12 : h % 12;
					return enc(h12) | pm;
				}
				case 0x06: return enc(now.getDay() + 1);
				case 0x07: return enc(now.getDate());
				case 0x08: return enc(now.getMonth() + 1);
				case 0x09: return enc(now.getFullYear() % 100);
				case 0x32: return enc(Math.floor(now.getFullYear() / 100));
				default:
					return this.cmos[r];
			}
		}

		if (r === 0x0C) {
			// Reading Status Register C clears all pending interrupt flags.
			const val = this.cmos[0x0C];
			this.cmos[0x0C] = 0;
			return val;
		}
		if (r === 0x0D) {
			return 0x80;
		}
		return this.cmos[r];
	}

	writeRegister(reg: number, value: number): void {
		const r = reg & 0x7F;
		const v = value & 0xFF;
		if (r === 0x0C || r === 0x0D) return; // Read-only status registers
		if (r === 0x0A) {
			this.cmos[0x0A] = v & 0x7F; // Bit 7 (UIP) is read-only
			return;
		}
		this.cmos[r] = v;
	}

	getPeriodicRateHz(): number {
		const rs = this.cmos[0x0A] & 0x0F;
		if (rs === 0) return 0;
		if (rs === 1) return 256;
		if (rs === 2) return 128;
		return 32768 >> (rs - 1);
	}

	// Advances RTC periodic and update-ended timers; raises IRQ8 on memory when enabled.
	tick(elapsedMs: number, memory?: DosMemory | null): boolean {
		if (elapsedMs <= 0) return false;
		let raised = false;
		const statusB = this.cmos[0x0B];

		const rateHz = this.getPeriodicRateHz();
		if (rateHz > 0) {
			const periodMs = 1000 / rateHz;
			this.periodicAccumMs += elapsedMs;
			if (this.periodicAccumMs >= periodMs) {
				this.periodicAccumMs %= periodMs;
				this.cmos[0x0C] |= 0x40; // PF
				if ((statusB & 0x40) !== 0) {
					this.cmos[0x0C] |= 0x80; // IRQF
					if (memory != null) memory.raiseIrq(8);
					raised = true;
				}
			}
		}

		this.updateAccumMs += elapsedMs;
		if (this.updateAccumMs >= 1000) {
			this.updateAccumMs %= 1000;
			this.cmos[0x0C] |= 0x10; // UF
			if ((statusB & 0x10) !== 0) {
				this.cmos[0x0C] |= 0x80; // IRQF
				if (memory != null) memory.raiseIrq(8);
				raised = true;
			}
		}

		return raised;
	}
}

export class AudioHardware {
	readonly opl3: Opl3Synth;
	readonly sb16: SoundBlaster16;
	readonly speaker: PcSpeaker;
	readonly mpu401: Mpu401;
	readonly gameport: Gameport;
	readonly rtc: Mc146818Rtc;

	private memory: DosMemory | null = null;
	private dma: DualDmaController | null = null;

	constructor(options?: SoundBlaster16Options & { onMidiByte?: (byte: number) => void }) {
		this.opl3 = options?.opl3 ?? new Opl3Synth();
		this.sb16 = new SoundBlaster16({ ...options, opl3: this.opl3 });
		this.speaker = new PcSpeaker();
		this.mpu401 = new Mpu401({ onMidiByte: options?.onMidiByte });
		this.gameport = new Gameport();
		this.rtc = new Mc146818Rtc();
	}

	attachToMemory(memory: DosMemory, dma?: DualDmaController | null): void {
		this.memory = memory;
		this.dma = dma ?? null;
		this.sb16.attachToMemory(memory);
		this.opl3.attachToMemory(memory);
		this.mpu401.attachToMemory(memory);
		this.gameport.attachToMemory(memory);
	}

	detachFromMemory(memory: DosMemory): void {
		this.sb16.detachFromMemory(memory);
		this.opl3.detachFromMemory(memory);
		this.mpu401.detachFromMemory(memory);
		this.gameport.detachFromMemory(memory);
		if (this.memory === memory) {
			this.memory = null;
			this.dma = null;
		}
	}

	reset(): void {
		this.opl3.reset();
		this.sb16.resetMixer();
		this.sb16.resetDsp();
		this.speaker.reset();
		this.mpu401.reset();
		this.rtc.reset();
	}

	// the gameport is host input and the MC146818 here is not on the bus (DosMemory owns the
	// CMOS), so neither is part of the snapshot
	exportState(): AudioHardwareState {
		return {
			opl3: this.opl3.exportState(),
			sb16: this.sb16.exportState(),
			mpu401: this.mpu401.exportState(),
			speaker: this.speaker.exportState(),
		};
	}

	importState(state: AudioHardwareState): void {
		if (state.opl3) this.opl3.importState(state.opl3);
		else this.opl3.reset();
		if (state.sb16) {
			this.sb16.importState(state.sb16);
		} else {
			this.sb16.resetMixer();
			this.sb16.resetDsp();
		}
		if (state.mpu401) this.mpu401.importState(state.mpu401);
		else this.mpu401.reset();
		if (state.speaker) this.speaker.importState(state.speaker);
		else this.speaker.reset();
	}

	pushMicSamples(samples: Int16Array, sampleRate = 48000): void {
		this.sb16.pushMicSamples(samples, sampleRate);
	}

	isRecording(): boolean {
		return this.sb16.isRecording();
	}

	setOnMicDemandChange(cb: ((active: boolean) => void) | null): void {
		this.sb16.setOnMicDemandChange(cb);
	}

	stepRecording(elapsedSec: number): void {
		this.sb16.stepRecording(elapsedSec, this.dma, this.memory);
	}

	// Mixes SB16 DMA/DAC + OPL3 FM Synth + PC Speaker into an interleaved stereo Float32Array.
	mixAudioSamples(numFrames: number, sampleRate = 44100): Float32Array {
		const out = new Float32Array(numFrames * 2);
		if (numFrames <= 0) return out;

		this.sb16.renderStereo(out, numFrames, sampleRate, this.dma, this.memory);

		const [masterL, masterR] = this.sb16.getMasterVolume();
		const [fmL, fmR] = this.sb16.getFmVolume();
		this.opl3.renderStereo(out, numFrames, sampleRate, masterL * fmL, masterR * fmR);

		if (this.memory !== null) {
			this.speaker.syncFromMemory(this.memory);
		}
		this.speaker.renderStereo(out, numFrames, sampleRate);

		// Clamp output to [-1.0, 1.0] for AudioWorklet safety.
		for (let i = 0; i < out.length; i++) {
			const s = out[i];
			if (s > 1) out[i] = 1;
			else if (s < -1) out[i] = -1;
		}
		return out;
	}
}
