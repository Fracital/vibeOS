// src/dos/audioHardware.ts AudioHardware (SB16, OPL3, PC speaker, MPU-401, gameport, the
// unattached RTC) for dev_trace.mjs, with a DualDmaController for SB16 DMA playback.
//
// The TS reads wall time through performance.now(); this adapter replaces it with a clock
// the scenario sets ({ fn: 'clock', us }), in multiples of 125 us so us / 1000 * 1000 is
// exact and the Rust side (guest ns / 1000) sees the same microseconds.
// audioHardware.ts has no exportState, so state() below builds the shape vibe_dev::audio
// exports from the TS fields.
import path from 'node:path';
import { fnv } from './util.mjs';


let clockUs = 0;
performance.now = () => clockUs / 1000;

const op = (o) => ({
	phase: o.phase, envState: o.envState, envLevel: o.envLevel, prevOut1: o.prevOut1, prevOut2: o.prevOut2,
	mult: o.mult, tlGain: o.tlGain, ar: o.ar, dr: o.dr, slLevel: o.slLevel, rr: o.rr, egt: o.egt, waveform: o.waveform,
});

function state(a) {
	const o = a.opl3;
	const s = a.sb16;
	return {
		opl3: {
			regs: [Array.from(o.regs[0]), Array.from(o.regs[1])],
			channels: o.channels.map((c) => ({
				mod: op(c.mod), car: op(c.car), fnum: c.fnum, block: c.block, keyOn: c.keyOn,
				feedback: c.feedback, additive: c.additive, panLeft: c.panLeft, panRight: c.panRight,
			})),
			indexBank0: o.indexBank0, indexBank1: o.indexBank1, opl3Mode: o.opl3Mode,
			timer1Preset: o.timer1Preset, timer2Preset: o.timer2Preset,
			timer1Running: o.timer1Running, timer2Running: o.timer2Running,
			timer1Masked: o.timer1Masked, timer2Masked: o.timer2Masked,
			timer1AccumUs: o.timer1AccumUs, timer2AccumUs: o.timer2AccumUs,
			statusReg: o.statusReg, lastClockUs: o.lastClockUs,
		},
		sb16: {
			basePort: s.basePort, irq: s.irq, dma8: s.dma8, dma16: s.dma16, mixerAddr: s.mixerAddr,
			mixerRegs: Array.from(s.mixerRegs), irqStatus: s.irqStatus, resetState: s.resetState,
			readQueue: s.readQueue.slice(), activeCmd: s.activeCmd, expectedParams: s.expectedParams,
			paramBuf: s.paramBuf.slice(), testReg: s.testReg, speakerOn: s.speakerOn,
			sampleRate: s.sampleRate, inputSampleRate: s.inputSampleRate, dmaActive: s.dmaActive,
			dma16Active: s.dma16Active, dmaAutoInit: s.dmaAutoInit, dmaExitAutoInit: s.dmaExitAutoInit,
			dmaPaused8: s.dmaPaused8, dmaPaused16: s.dmaPaused16, dmaSigned: s.dmaSigned, dmaStereo: s.dmaStereo,
			dmaBlockSize: s.dmaBlockSize, dmaRemaining: s.dmaRemaining, silenceRemaining: s.silenceRemaining,
			dmaSampleAccum: s.dmaSampleAccum, currentLeft: s.currentLeft, currentRight: s.currentRight,
			directDacLevel: s.directDacLevel,
		},
		speaker: { enabled: a.speaker.enabled, frequencyHz: a.speaker.frequencyHz, gain: a.speaker.gain, phase: a.speaker.phase },
		mpu401: { uartMode: a.mpu401.uartMode, txBuffer: a.mpu401.txBuffer.slice(), rxQueue: a.mpu401.rxQueue.slice() },
		gameport: {
			axes: Array.from(a.gameport.axes), buttonsMask: a.gameport.buttonsMask, triggerUs: a.gameport.triggerUs,
			triggered: a.gameport.triggered, syntheticUs: a.gameport.syntheticUs, useSyntheticClock: a.gameport.useSyntheticClock,
		},
		rtc: { cmos: Array.from(a.rtc.cmos), index: a.rtc.index, periodicAccumMs: a.rtc.periodicAccumMs, updateAccumMs: a.rtc.updateAccumMs },
	};
}

export default async ({ repo, mem }) => {
	clockUs = 0;
	const { AudioHardware } = await import(path.join(repo, 'src/dos/audioHardware.ts'));
	const { DualDmaController } = await import(path.join(repo, 'src/dos/dma.ts'));
	const dma = new DualDmaController();
	const dev = new AudioHardware();
	dev.attachToMemory(mem, dma);
	dev.exportState = () => state(dev);
	const dmaOut = (port, v) => {
		if (port <= 0x0F) dma.masterHandler.out8(port, v);
		else if (port >= 0x81 && port <= 0x8F) dma.pageHandler.out8(port, v);
		else dma.slaveHandler.out8(port, v);
	};
	const call = (o) => {
		switch (o.fn) {
			case 'clock':
				if ((o.us / 1000) * 1000 !== o.us) throw new Error(`clock ${o.us} us is not exact in ms`);
				clockUs = o.us;
				return null;
			case 'dma_out':
				for (const [p, v] of o.writes) dmaOut(p, v);
				return null;
			case 'dma_state':
				return dma.exportState();
			case 'mix': {
				// syncFromMemory reads port 0x61 and the PIT channel 2 reload through DosMemory
				const in8 = mem.in8;
				mem.in8 = (p) => (p === 0x61 ? o.port61 ?? 0 : in8.call(mem, p));
				mem.pit = { channels: [{}, {}, { reload: o.reload ?? 0 }] };
				const out = dev.mixAudioSamples(o.frames, o.rate);
				mem.in8 = in8;
				const head = Array.from(out.subarray(0, 8));
				return [out.length, fnv(new Uint8Array(out.buffer, out.byteOffset, out.byteLength)), head];
			}
			case 'gamepad':
				dev.gameport.setGamepadState(o.axes, o.buttons);
				return null;
			case 'gameport_advance':
				dev.gameport.advanceTimeUs(o.us);
				return null;
			case 'discharge':
				return [0, 1, 2, 3].map((i) => dev.gameport.getAxisDischargeUs(i));
			case 'volumes':
				return [dev.sb16.getMasterVolume(), dev.sb16.getVoiceVolume(), dev.sb16.getFmVolume(), dev.sb16.getIrqStatus()];
			case 'rtc_out':
				dev.rtc.out8(o.port, o.value);
				return null;
			case 'rtc_read':
				return dev.rtc.readRegister(o.reg);
			case 'rtc_tick':
				return dev.rtc.tick(o.ms, o.mem ? mem : null);
			case 'rtc_rate':
				return dev.rtc.getPeriodicRateHz();
			case 'speaker':
				dev.speaker.setFrequency(o.hz);
				dev.speaker.setEnabled(o.on);
				return null;
			case 'reset':
				dev.reset();
				return null;
			case 'opl_advance':
				dev.opl3.advanceTimers(o.us);
				return null;
		}
		throw new Error(`audio: unknown call ${o.fn}`);
	};
	return { dev, call };
};
