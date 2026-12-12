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

function rig() {
	const mem = new DosMemory({ memoryMb: 4 });
	const dma = new DualDmaController();
	dma.attachToMemory(mem);
	const demands = [];
	const audio = new AudioHardware({
		onMicDemandChange: (active) => demands.push(active),
	});
	audio.attachToMemory(mem, dma);
	let irqs = 0;
	const raise = mem.raiseIrq.bind(mem);
	mem.raiseIrq = (irq) => {
		if (irq === audio.sb16.irq) irqs++;
		raise(irq);
	};
	return { mem, dma, audio, irqs: () => irqs, demands };
}

// 8237 channel 1: device -> memory write (recording)
function programDma8Write(mem, addr, bytes, autoInit) {
	mem.out8(0x0a, 0x05); // mask ch1
	mem.out8(0x0c, 0x00); // clear flip-flop
	mem.out8(0x0b, (autoInit ? 0x54 : 0x44) | 1); // write to RAM
	mem.out8(0x02, addr & 0xff);
	mem.out8(0x02, (addr >>> 8) & 0xff);
	mem.out8(0x83, (addr >>> 16) & 0xff);
	const n = bytes - 1;
	mem.out8(0x03, n & 0xff);
	mem.out8(0x03, (n >>> 8) & 0xff);
	mem.out8(0x0a, 0x01); // unmask ch1
}

// 8237 slave channel 5 (16-bit): device -> memory write (recording)
function programDma16Write(mem, addr, words, autoInit) {
	mem.out8(0xd4, 0x05); // mask ch5 (ch1 on slave)
	mem.out8(0xd8, 0x00); // clear flip-flop
	mem.out8(0xd6, (autoInit ? 0x54 : 0x44) | 1); // write to RAM
	const wordAddr = (addr >>> 1) & 0xffff;
	mem.out8(0xc4, wordAddr & 0xff);
	mem.out8(0xc4, (wordAddr >>> 8) & 0xff);
	mem.out8(0x8b, (addr >>> 16) & 0xfe);
	const n = words - 1;
	mem.out8(0xc6, n & 0xff);
	mem.out8(0xc6, (n >>> 8) & 0xff);
	mem.out8(0xd4, 0x01); // unmask ch5
}

function dsp(mem, ...bytes) {
	for (const b of bytes) mem.out8(0x22c, b);
}

function mixerWrite(mem, reg, val) {
	mem.out8(0x224, reg);
	mem.out8(0x225, val);
}

function mixerRead(mem, reg) {
	mem.out8(0x224, reg);
	return mem.in8(0x225);
}

test('SB16 Direct ADC (0x20) returns pushed mic samples and 0x80 silence when empty', () => {
	const { mem, audio } = rig();

	// Empty ring returns unsigned 8-bit silence (0x80)
	dsp(mem, 0x20);
	assert.equal(mem.in8(0x22a), 0x80);

	// Push known samples at 22050 Hz (default input rate)
	audio.pushMicSamples(new Int16Array([16384, -16384, 32512, -32768]), 22050);

	dsp(mem, 0x20);
	const s0 = mem.in8(0x22a);
	dsp(mem, 0x20);
	const s1 = mem.in8(0x22a);
	dsp(mem, 0x20);
	const s2 = mem.in8(0x22a);
	dsp(mem, 0x20);
	const s3 = mem.in8(0x22a);

	assert.ok(Math.abs(s0 - 192) <= 2, `s0=${s0}`);
	assert.ok(Math.abs(s1 - 64) <= 2, `s1=${s1}`);
	assert.ok(s2 >= 250, `s2=${s2}`);
	assert.ok(s3 <= 4, `s3=${s3}`);
});

test('SB16 Single-cycle 8-bit DMA ADC (0x24) resamples 48 kHz mic to guest RAM and fires IRQ', () => {
	const { mem, audio, irqs, demands } = rig();

	// Win 3.1 Sound Recorder sets sample rate with time constant 0x40 (11025 Hz -> tc = 165)
	dsp(mem, 0x40, 165);
	assert.ok(Math.abs(audio.sb16.inputSampleRate - 10989) <= 10);

	// Push 48 kHz sine wave into mic ring
	const micLen = 4800;
	const mic = new Int16Array(micLen);
	for (let i = 0; i < micLen; i++) {
		mic[i] = Math.round(24000 * Math.sin((2 * Math.PI * 440 * i) / 48000));
	}
	audio.pushMicSamples(mic, 48000);

	const dst = 0x20000;
	const count = 256;
	programDma8Write(mem, dst, count, false);
	dsp(mem, 0x24, (count - 1) & 0xff, (count - 1) >>> 8);

	assert.equal(audio.isRecording(), true);
	assert.deepEqual(demands, [true]);

	// Advance via mixAudioSamples (50 ms at 44100 Hz -> > 500 ADC samples, finishes 256-byte block)
	audio.mixAudioSamples(2205, 44100);

	assert.equal(audio.isRecording(), false);
	assert.deepEqual(demands, [true, false]);
	assert.equal(irqs(), 1);
	assert.equal(audio.sb16.getIrqStatus() & 0x01, 0x01);

	let min = 255;
	let max = 0;
	for (let i = 0; i < count; i++) {
		const b = mem.readPhys8(dst + i);
		if (b < min) min = b;
		if (b > max) max = b;
	}
	assert.ok(max > 190 && min < 65, `expected non-silent sine in guest RAM, got range ${min}..${max}`);
});

test('SB16 Auto-init 8-bit DMA ADC (0x2C and 0xCE) writes continuous blocks, fires IRQs, and halts/exits cleanly', () => {
	const { mem, audio, irqs } = rig();
	const dst = 0x24000;
	const block = 128;

	// 1) Classic 0x48 + 0x2C auto-init 8-bit ADC
	dsp(mem, 0x42, 22050 >>> 8, 22050 & 0xff);
	const mic = new Int16Array(4096);
	mic.fill(18000);
	audio.pushMicSamples(mic, 22050);

	programDma8Write(mem, dst, block * 2, true);
	dsp(mem, 0x48, (block - 1) & 0xff, (block - 1) >>> 8);
	dsp(mem, 0x2c);
	assert.equal(audio.isRecording(), true);

	audio.stepRecording(0.02); // ~441 samples -> >= 3 blocks
	assert.ok(irqs() >= 3, `expected >= 3 auto-init IRQs, got ${irqs()}`);
	assert.equal(audio.isRecording(), true);

	const expectedU8 = (18000 >> 8) + 128;
	assert.ok(Math.abs(mem.readPhys8(dst) - expectedU8) <= 2);

	// Pause (0xD0), resume (0xD4), exit auto-init (0xDA)
	dsp(mem, 0xd0);
	assert.equal(audio.isRecording(), false);
	const irqsPaused = irqs();
	audio.stepRecording(0.02);
	assert.equal(irqs(), irqsPaused, 'paused 8-bit ADC must not advance');

	dsp(mem, 0xd4);
	assert.equal(audio.isRecording(), true);
	dsp(mem, 0xda);
	audio.stepRecording(0.02);
	assert.equal(audio.isRecording(), false, '0xDA exits 8-bit auto-init ADC cleanly');

	// 2) SB16 0xCE auto-init 8-bit signed stereo ADC
	const dst2 = 0x28000;
	audio.sb16.clearMicBuffer();
	const mic2 = new Int16Array(4096);
	mic2.fill(-12800);
	audio.pushMicSamples(mic2, 22050);
	programDma8Write(mem, dst2, 256, true);
	dsp(mem, 0xce, 0x30, 127, 0x00); // signed + stereo, 128 samples (64 stereo frames)
	const irqsBefore = irqs();
	audio.stepRecording(0.01); // ~220 frames -> >= 3 blocks
	assert.ok(irqs() - irqsBefore >= 3, '0xCE auto-init raises block IRQs');
	const s8 = mem.readPhys8(dst2);
	const signedVal = s8 >= 128 ? s8 - 256 : s8;
	assert.ok(Math.abs(signedVal - -50) <= 2, `expected ~-50 signed 8-bit, got ${signedVal}`);
});

test('SB16 16-bit DMA ADC (0xB8 single-cycle and 0xBE auto-init) writes 16-bit PCM via DMA5 and fires 16-bit IRQ', () => {
	const { mem, audio, irqs } = rig();
	dsp(mem, 0x42, 22050 >>> 8, 22050 & 0xff);

	// 0xB8 single-cycle 16-bit signed mono
	const dst = 0x30000;
	const samples = 64;
	const mic = new Int16Array(2048);
	mic.fill(15000);
	audio.pushMicSamples(mic, 22050);

	programDma16Write(mem, dst, samples, false);
	dsp(mem, 0xb8, 0x10, (samples - 1) & 0xff, (samples - 1) >>> 8); // signed mono
	assert.equal(audio.isRecording(), true);

	audio.stepRecording(0.01);
	assert.equal(audio.isRecording(), false);
	assert.equal(irqs(), 1);
	assert.equal(audio.sb16.getIrqStatus() & 0x02, 0x02);
	const lo = mem.readPhys8(dst);
	const hi = mem.readPhys8(dst + 1);
	const u16 = lo | (hi << 8);
	const s16 = u16 >= 32768 ? u16 - 65536 : u16;
	assert.ok(Math.abs(s16 - 15000) <= 2, `expected ~15000, got ${s16}`);

	// Ack 16-bit IRQ via port 0x22F
	mem.in8(0x22f);
	assert.equal(audio.sb16.getIrqStatus() & 0x02, 0x00);

	// 0xBE auto-init 16-bit signed mono + 0xD5/0xD6/0xD9
	const dstAuto = 0x34000;
	audio.sb16.clearMicBuffer();
	const mic2 = new Int16Array(4096);
	mic2.fill(-10000);
	audio.pushMicSamples(mic2, 22050);
	programDma16Write(mem, dstAuto, 128, true);
	dsp(mem, 0xbe, 0x10, 63, 0x00);
	audio.stepRecording(0.01);
	assert.ok(irqs() >= 3, '0xBE auto-init raises multiple 16-bit IRQs');

	dsp(mem, 0xd5);
	assert.equal(audio.isRecording(), false);
	dsp(mem, 0xd6);
	assert.equal(audio.isRecording(), true);
	dsp(mem, 0xd9);
	audio.stepRecording(0.01);
	assert.equal(audio.isRecording(), false, '0xD9 exits 16-bit auto-init ADC cleanly');
});

test('SB16 Mixer input registers (0x3D/0x3E/0x3A/0x3F/0x40/0x0C/0x43) route and scale mic input', () => {
	const { mem, audio } = rig();

	// Default mixer state has Mic enabled on L and R at full volume
	assert.equal(mixerRead(mem, 0x3d) & 0x01, 0x01);
	assert.equal(mixerRead(mem, 0x3e) & 0x01, 0x01);
	assert.equal(mixerRead(mem, 0x3a), 0xf8);
	assert.equal(mixerRead(mem, 0x43) & 0x01, 0x01);

	// Disable Mic on both L and R -> direct ADC returns 0x80 silence even with loud mic input
	mixerWrite(mem, 0x3d, 0x00);
	mixerWrite(mem, 0x3e, 0x00);
	audio.pushMicSamples(new Int16Array([24000, 24000, 24000]), 22050);
	dsp(mem, 0x20);
	assert.equal(mem.in8(0x22a), 0x80, 'muted mic input must produce 0x80 silence');

	// Re-enable Mic via SBPro 0x0C (input source = 0 = Mic) and set 50% mic volume (0x3A = 0x80)
	mixerWrite(mem, 0x0c, 0x00);
	assert.equal(mixerRead(mem, 0x3d) & 0x01, 0x01);
	mixerWrite(mem, 0x3a, 0x80); // 16/31 ~= 0.516
	dsp(mem, 0x20);
	const halfSample = mem.in8(0x22a);
	assert.ok(halfSample > 165 && halfSample < 190, `expected ~50% level (~176), got ${halfSample}`);

	// Apply 2x input gain via 0x3F/0x40 (bits 7:6 = 01 -> 0x40)
	mixerWrite(mem, 0x3f, 0x40);
	mixerWrite(mem, 0x40, 0x40);
	dsp(mem, 0x20);
	const boostedSample = mem.in8(0x22a);
	assert.ok(boostedSample > 210, `expected 2x boosted sample (~225), got ${boostedSample}`);
});
