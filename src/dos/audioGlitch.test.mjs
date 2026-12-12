import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { DosMemory } = await import('./memory.ts');
const { DualDmaController } = await import('./dma.ts');
const { AudioHardware } = await import('./audioHardware.ts');

const SR = 44100;

function rig() {
	const mem = new DosMemory({ memoryMb: 4 });
	const dma = new DualDmaController();
	dma.attachToMemory(mem);
	const audio = new AudioHardware();
	audio.attachToMemory(mem, dma);
	let irqs = 0;
	const raise = mem.raiseIrq.bind(mem);
	mem.raiseIrq = (irq) => { if (irq === audio.sb16.irq) irqs++; raise(irq); };
	return { mem, dma, audio, irqs: () => irqs };
}

// 8237 channel 1, single mode or auto-init read (memory to device)
function programDma8(mem, addr, bytes, autoInit) {
	mem.out8(0x0a, 0x05); // mask ch1
	mem.out8(0x0c, 0x00); // clear flip-flop
	mem.out8(0x0b, (autoInit ? 0x58 : 0x48) | 1);
	mem.out8(0x02, addr & 0xff);
	mem.out8(0x02, (addr >>> 8) & 0xff);
	mem.out8(0x83, (addr >>> 16) & 0xff);
	const n = bytes - 1;
	mem.out8(0x03, n & 0xff);
	mem.out8(0x03, (n >>> 8) & 0xff);
	mem.out8(0x0a, 0x01); // unmask ch1
}

function dsp(mem, ...bytes) {
	for (const b of bytes) mem.out8(0x22c, b);
}

function maxStep(buf, from = 0, to = buf.length / 2) {
	let worst = 0;
	for (let f = Math.max(1, from); f < to; f++) {
		worst = Math.max(worst, Math.abs(buf[f * 2] - buf[(f - 1) * 2]));
	}
	return worst;
}

function sine8(mem, addr, n, rate, hz, amp) {
	for (let i = 0; i < n; i++) {
		mem.writePhys8(addr + i, Math.round(128 + 127 * amp * Math.sin((2 * Math.PI * hz * i) / rate)));
	}
}

test('SB16 8-bit auto-init playback stays continuous across DMA wraps and block IRQs', () => {
	const { mem, audio, irqs } = rig();
	const rate = 11025;
	const hz = 441; // 25 samples per period, so the 1000 byte buffer wraps on a period boundary
	const bytes = 1000;
	sine8(mem, 0x20000, bytes, rate, hz, 0.8);
	programDma8(mem, 0x20000, bytes, true);
	dsp(mem, 0xd1, 0x41, rate >>> 8, rate & 0xff);
	dsp(mem, 0xc6, 0x00, (500 - 1) & 0xff, (500 - 1) >>> 8); // auto-init 8-bit, block 500
	const out = audio.mixAudioSamples(SR / 5, SR); // 200 ms: about 2205 DSP samples
	assert.ok(irqs() >= 4, `block IRQs: ${irqs()}`);
	// skip the 2 ms gate ramp; a 441 Hz sine at this level moves at most ~0.04 per output sample
	const step = maxStep(out, 100);
	assert.ok(step < 0.06, `largest sample step ${step.toFixed(3)}`);
});

test('a single-cycle block ending on a high sample decays instead of dropping to zero', () => {
	const { mem, audio } = rig();
	const rate = 22050;
	for (let i = 0; i < 400; i++) mem.writePhys8(0x30000 + i, 224); // +0.75 DC
	programDma8(mem, 0x30000, 400, false);
	dsp(mem, 0xd1, 0x41, rate >>> 8, rate & 0xff);
	dsp(mem, 0x14, (400 - 1) & 0xff, (400 - 1) >>> 8);
	const out = audio.mixAudioSamples(4096, SR); // block ends after ~800 output frames
	assert.equal(audio.sb16.dmaActive, false);
	const step = maxStep(out, 100);
	assert.ok(step < 0.05, `step at block end ${step.toFixed(3)} (the old drop to 0 was 0.75)`);
	assert.ok(Math.abs(out[4095 * 2]) < 0.01, 'output settles to silence');
});

test('speaker off mid-stream ramps down over about 2 ms', () => {
	const { mem, audio } = rig();
	const rate = 22050;
	for (let i = 0; i < 8000; i++) mem.writePhys8(0x40000 + i, 224);
	programDma8(mem, 0x40000, 8000, true);
	dsp(mem, 0xd1, 0x41, rate >>> 8, rate & 0xff);
	dsp(mem, 0xc6, 0x00, 0xff, 0x0f);
	const a = audio.mixAudioSamples(1000, SR);
	dsp(mem, 0xd3);
	const b = audio.mixAudioSamples(1000, SR);
	const joined = new Float32Array(4000);
	joined.set(a, 0);
	joined.set(b, 2000);
	const step = maxStep(joined, 200);
	assert.ok(step < 0.02, `speaker-off step ${step.toFixed(3)}`);
	assert.equal(b[999 * 2], 0);
});

function opl(mem, reg, val) {
	mem.out8(0x388, reg);
	mem.out8(0x389, val);
}

test('OPL FM note: sustained tone, frequency change and release have no discontinuities', () => {
	const { mem, audio } = rig();
	// channel 0: carrier only (modulator at full attenuation), sustaining envelope
	opl(mem, 0x20, 0x21);
	opl(mem, 0x23, 0x21);
	opl(mem, 0x40, 0x3f);
	opl(mem, 0x43, 0x00);
	opl(mem, 0x60, 0xa0);
	opl(mem, 0x63, 0xa0); // attack rate 10, decay 0
	opl(mem, 0x80, 0x06);
	opl(mem, 0x83, 0x06); // sustain level 0, release rate 6
	opl(mem, 0xc0, 0x01);
	const fnum = 580; // ~440 Hz at block 4
	opl(mem, 0xa0, fnum & 0xff);
	opl(mem, 0xb0, 0x20 | (4 << 2) | (fnum >>> 8));
	const on = audio.mixAudioSamples(SR / 4, SR);
	let peak = 0;
	for (let f = 0; f < on.length / 2; f++) peak = Math.max(peak, Math.abs(on[f * 2]));
	assert.ok(peak > 0.05, `note sounds (peak ${peak.toFixed(3)})`);
	const bound = (2 * Math.PI * 900 * peak) / SR + 0.01;
	assert.ok(maxStep(on) < bound, `attack/sustain step ${maxStep(on).toFixed(4)} < ${bound.toFixed(4)}`);

	// glide the pitch up an octave mid-note: the phase must carry on
	opl(mem, 0xb0, 0x20 | (5 << 2) | (fnum >>> 8));
	const up = audio.mixAudioSamples(2048, SR);
	const join1 = new Float32Array(4096 + 4096);
	join1.set(on.subarray(on.length - 4096), 0);
	join1.set(up.subarray(0, 4096), 4096);
	assert.ok(maxStep(join1) < bound, `frequency change step ${maxStep(join1).toFixed(4)}`);

	// key off: release from the sustain level, ending in silence without a step
	opl(mem, 0xb0, (5 << 2) | (fnum >>> 8));
	const off = audio.mixAudioSamples(SR, SR);
	const join2 = new Float32Array(4096 + off.length);
	join2.set(up.subarray(up.length - 4096), 0);
	join2.set(off, 4096);
	assert.ok(maxStep(join2) < bound, `release step ${maxStep(join2).toFixed(4)}`);
	assert.ok(Math.abs(off[off.length - 2]) < 0.001, 'release reaches silence');
});

test('vibe-hot WASM SB16 and OPL3 render paths match JS fallback closely and preserve snapshot state', async () => {
	const { readFileSync } = await import('node:fs');
	const { fileURLToPath } = await import('node:url');
	const { dirname, resolve } = await import('node:path');
	const { initVibeHotFromBytes, setVibeHotEnabled, isVibeHotReady } = await import('./vibeHot.ts');

	const here = dirname(fileURLToPath(import.meta.url));
	const wasmBytes = readFileSync(resolve(here, '../../public/vibedos-wasm/vibe-hot.wasm'));
	const exports = await initVibeHotFromBytes(wasmBytes);
	assert.ok(exports, 'vibe-hot.wasm must instantiate');

	const runSb16Scenario = (useWasm) => {
		setVibeHotEnabled(useWasm);
		assert.equal(isVibeHotReady(), useWasm);
		const { mem, audio, irqs } = rig();
		const rate = 11025;
		const bytes = 1000;
		sine8(mem, 0x20000, bytes, rate, 441, 0.8);
		programDma8(mem, 0x20000, bytes, true);
		dsp(mem, 0xd1, 0x41, rate >>> 8, rate & 0xff);
		dsp(mem, 0xc6, 0x00, (500 - 1) & 0xff, (500 - 1) >>> 8);
		const a = audio.mixAudioSamples(2048, SR);
		dsp(mem, 0xd3); // speaker off mid-stream
		const b = audio.mixAudioSamples(1024, SR);
		return { a, b, irqs: irqs(), state: audio.sb16.exportState() };
	};

	const sbJs = runSb16Scenario(false);
	const sbWasm = runSb16Scenario(true);
	assert.equal(sbWasm.irqs, sbJs.irqs, 'SB16 IRQ count must match between WASM and JS');
	assert.equal(sbWasm.state.dmaRemaining, sbJs.state.dmaRemaining, 'SB16 dmaRemaining must match');
	let maxSbDiff = 0;
	for (let i = 0; i < sbJs.a.length; i++) {
		maxSbDiff = Math.max(maxSbDiff, Math.abs(sbWasm.a[i] - sbJs.a[i]));
	}
	for (let i = 0; i < sbJs.b.length; i++) {
		maxSbDiff = Math.max(maxSbDiff, Math.abs(sbWasm.b[i] - sbJs.b[i]));
	}
	assert.ok(maxSbDiff < 1e-4, `SB16 WASM vs JS max diff ${maxSbDiff} should be < 1e-4`);

	const runOplScenario = (useWasm) => {
		setVibeHotEnabled(useWasm);
		assert.equal(isVibeHotReady(), useWasm);
		const { mem, audio } = rig();
		opl(mem, 0x20, 0x21);
		opl(mem, 0x23, 0x21);
		opl(mem, 0x40, 0x10);
		opl(mem, 0x43, 0x00);
		opl(mem, 0x60, 0xf4);
		opl(mem, 0x63, 0xf4);
		opl(mem, 0x80, 0x77);
		opl(mem, 0x83, 0x77);
		opl(mem, 0xa0, 0x98);
		opl(mem, 0xb0, 0x31);
		const on = audio.mixAudioSamples(2048, SR);
		// Round-trip snapshot state mid-note and verify deterministic continuation
		const snap = audio.exportState();
		const { audio: audio2 } = rig();
		audio2.importState(snap);
		const cont1 = audio.mixAudioSamples(1024, SR);
		const cont2 = audio2.mixAudioSamples(1024, SR);
		assert.deepEqual(Array.from(cont2), Array.from(cont1));
		return { on, cont1 };
	};

	const oplJs = runOplScenario(false);
	const oplWasm = runOplScenario(true);
	let maxOplDiff = 0;
	for (let i = 0; i < oplJs.on.length; i++) {
		maxOplDiff = Math.max(maxOplDiff, Math.abs(oplWasm.on[i] - oplJs.on[i]));
	}
	assert.ok(maxOplDiff < 1e-3, `OPL3 WASM vs JS max diff ${maxOplDiff} should be < 1e-3`);

	setVibeHotEnabled(true);
});

test('SB16 high-speed 8-bit DMA (0x90/0x91) plays audio and raises block IRQs, and DSP reset clears streaming', () => {
	const { mem, audio, irqs } = rig();
	const rate = 22050;
	const bytes = 1000;
	sine8(mem, 0x20000, bytes, rate, 441, 0.8);
	programDma8(mem, 0x20000, bytes, true);
	dsp(mem, 0xd1, 0x41, rate >>> 8, rate & 0xff);
	dsp(mem, 0x48, (500 - 1) & 0xff, (500 - 1) >>> 8); // block size 500
	dsp(mem, 0x90); // high-speed auto-init 8-bit DMA
	const out90 = audio.mixAudioSamples(SR / 10, SR);
	assert.ok(irqs() >= 4, `0x90 auto-init IRQs: ${irqs()}`);
	assert.ok(out90.some((s) => Math.abs(s) > 0.2), '0x90 produces audible output');

	// Reset DSP mid-stream: streaming flag must clear so next stream resumes cleanly
	mem.out8(0x226, 1);
	mem.out8(0x226, 0);
	assert.equal(audio.sb16.exportState().streaming, false);
	assert.equal(mem.in8(0x22a), 0xaa);

	// High-speed single-cycle 8-bit DMA (0x91)
	const beforeIrqs = irqs();
	programDma8(mem, 0x20000, 500, false);
	dsp(mem, 0xd1, 0x41, rate >>> 8, rate & 0xff);
	dsp(mem, 0x48, (500 - 1) & 0xff, (500 - 1) >>> 8);
	dsp(mem, 0x91);
	const out91 = audio.mixAudioSamples(2048, SR);
	assert.equal(audio.sb16.dmaActive, false, '0x91 single-cycle stops after one block');
	assert.ok(irqs() > beforeIrqs, '0x91 raises completion IRQ');
	assert.ok(out91.some((s) => Math.abs(s) > 0.2), '0x91 produces audible output');
});
