import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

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
const { DosExtenders, EMS_PAGE_FRAME_SEG } = await import('./dosExtenders.ts');
const { VgaController } = await import('./vga.ts');
const {
	SVGA_MMIO_BASE,
	VBE_DISPI_ID5,
	VBE_DYNAMIC_MODE_16BPP,
	VBE_DYNAMIC_MODE_32BPP,
	buildSyntheticEdid,
} = await import('./svga.ts');
const {
	VBOX_VMMDEV_DEFAULT_IRQ,
	VBOX_VMMDEV_DEVICE_ID,
	VBOX_VMMDEV_IO_BASE,
	VBOX_VMMDEV_MMIO_BASE,
	VBOX_VMMDEV_VENDOR_ID,
	VINF_SUCCESS,
	VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST,
	VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST2,
	VMMDEV_MEMORY_VERSION,
	VMMDEV_REQUEST_HEADER_VERSION,
	VMMDevReq_AcknowledgeEvents,
	VMMDevReq_CtlGuestFilterMask,
	VMMDevReq_GetDisplayChangeRequest2,
	VMMDevReq_GetHostTime,
	VMMDevReq_GetMouseStatus,
	VMMDevReq_ReportGuestInfo,
	VMMDevReq_ReportGuestInfo2,
	VMMDevReq_SetMouseStatus,
} = await import('./vboxVmmDev.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');

function makeMockCpu() {
	const cpu = {
		ax: 0,
		bx: 0,
		cx: 0,
		dx: 0,
		si: 0,
		di: 0,
		bp: 0,
		sp: 0,
		es: 0,
		ds: 0,
		cs: 0,
		ss: 0,
		eax: 0,
		ebx: 0,
		ecx: 0,
		edx: 0,
		esi: 0,
		edi: 0,
		eflags: 0,
		carry: false,
		setInterruptCarry(cf) {
			this.carry = cf;
			if (cf) this.eflags |= 1;
			else this.eflags &= ~1;
		},
	};
	return cpu;
}

test('Dual 8237A DMA: 8-bit ch 1 & 16-bit ch 5 programming, page registers, auto-init wrap, and transfers', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const dma = new DualDmaController();
	dma.attachToMemory(mem);

	// Write test pattern at physical 0x021000 (page 0x02, offset 0x1000)
	const srcPhys = 0x021000;
	for (let i = 0; i < 4; i++) {
		mem.writePhys8(srcPhys + i, 0xA0 + i);
	}

	// Program Master DMA channel 1: mask, clear flip-flop, auto-init read mode (0x59), addr 0x1000, count 3 (4 bytes), page 0x02, unmask
	mem.out8(0x0A, 0x05); // Mask ch 1
	mem.out8(0x0C, 0x00); // Clear flip-flop
	mem.out8(0x0B, 0x59); // Single mode, increment, auto-init, read-from-mem, ch 1
	mem.out8(0x02, 0x00); // Addr lo
	mem.out8(0x02, 0x10); // Addr hi
	mem.out8(0x03, 0x03); // Count lo (4 bytes - 1)
	mem.out8(0x03, 0x00); // Count hi
	mem.out8(0x83, 0x02); // Page reg for ch 1
	mem.out8(0x0A, 0x01); // Unmask ch 1

	assert.equal(dma.getPhysicalAddress(1), 0x021000);
	assert.equal(dma.getRemainingBytes(1), 4);
	assert.equal(dma.isChannelAutoInit(1), true);

	// Read 6 bytes: should wrap after 4 bytes due to auto-init and set TC bit for ch 1
	const read8 = dma.readChannelBytes(1, 6, mem);
	assert.deepEqual(Array.from(read8), [0xA0, 0xA1, 0xA2, 0xA3, 0xA0, 0xA1]);
	const status = mem.in8(0x08);
	assert.equal((status & 0x02) !== 0, true, 'ch 1 TC bit should be set in DMA status');
	assert.equal((mem.in8(0x08) & 0x02), 0, 'reading DMA status clears TC bits');

	// Program Slave DMA channel 5 (16-bit): page 0x04 (128 KiB aligned), word addr 0x0200 -> phys 0x040400, 3 words (6 bytes), non-auto-init
	mem.out8(0xD4, 0x05); // Mask ch 5 (local ch 1)
	mem.out8(0xD8, 0x00); // Clear slave flip-flop
	mem.out8(0xD6, 0x45); // Single mode, increment, non-auto-init, write-to-mem, local ch 1 (ch 5)
	mem.out8(0xC4, 0x00); // Word addr lo
	mem.out8(0xC4, 0x02); // Word addr hi -> 0x0200 << 1 = 0x0400
	mem.out8(0xC6, 0x02); // Word count lo (3 words - 1 = 2)
	mem.out8(0xC6, 0x00); // Word count hi
	mem.out8(0x8B, 0x04); // Page reg for ch 5
	mem.out8(0xD4, 0x01); // Unmask ch 5

	assert.equal(dma.getPhysicalAddress(5), 0x040400);
	assert.equal(dma.getRemainingBytes(5), 6);

	const payload = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]);
	const written = dma.writeChannelBytes(5, payload, mem);
	assert.equal(written, 6, 'non-auto-init 16-bit channel stops at TC (6 bytes)');
	assert.equal(mem.readPhys16(0x040400), 0x2211);
	assert.equal(mem.readPhys16(0x040402), 0x4433);
	assert.equal(mem.readPhys16(0x040404), 0x6655);
	assert.equal(mem.readPhys8(0x040406), 0x00);
	assert.equal((mem.in8(0xD0) & 0x02) !== 0, true, 'ch 5 TC bit should be set');
});

test('Sound Blaster 16: DSP reset (0xAA), version (4.05), 8-bit & 16-bit DMA playback, IRQ5, and PCM output', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const dma = new DualDmaController();
	const audio = new AudioHardware({ irq: 5, dma8: 1, dma16: 5 });
	dma.attachToMemory(mem);
	audio.attachToMemory(mem, dma);

	// DSP Reset: write 1 then 0 to 0x226
	mem.out8(0x226, 1);
	mem.out8(0x226, 0);
	assert.equal((mem.in8(0x22E) & 0x80) !== 0, true, 'DSP read buffer should have data');
	assert.equal(mem.in8(0x22A), 0xAA, 'DSP reset returns 0xAA');

	// DSP Version (0xE1) -> 4.05
	mem.out8(0x22C, 0xE1);
	assert.equal(mem.in8(0x22A), 0x04);
	assert.equal(mem.in8(0x22A), 0x05);

	// DSP Identify (0xE0) and Test Register (0xE4 / 0xE8)
	mem.out8(0x22C, 0xE0);
	mem.out8(0x22C, 0x5A);
	assert.equal(mem.in8(0x22A), 0xA5);

	mem.out8(0x22C, 0xE4);
	mem.out8(0x22C, 0x3C);
	mem.out8(0x22C, 0xE8);
	assert.equal(mem.in8(0x22A), 0x3C);

	// Speaker on (0xD1) and status (0xD8)
	mem.out8(0x22C, 0xD1);
	mem.out8(0x22C, 0xD8);
	assert.equal(mem.in8(0x22A), 0xFF);

	// Prepare 8-bit unsigned PCM buffer at 0x010000 (64 samples alternating high/low)
	for (let i = 0; i < 64; i++) {
		mem.writePhys8(0x010000 + i, i % 2 === 0 ? 220 : 36);
	}
	mem.out8(0x0A, 0x05);
	mem.out8(0x0C, 0x00);
	mem.out8(0x0B, 0x49); // Single, read-from-mem, ch 1
	mem.out8(0x02, 0x00);
	mem.out8(0x02, 0x00);
	mem.out8(0x03, 63);
	mem.out8(0x03, 0);
	mem.out8(0x83, 0x01);
	mem.out8(0x0A, 0x01);

	// Set sample rate 44100 Hz (0x41 hi, lo) and start 8-bit single-cycle DMA (0x14, 63)
	mem.out8(0x22C, 0x41);
	mem.out8(0x22C, (44100 >> 8) & 0xFF);
	mem.out8(0x22C, 44100 & 0xFF);
	mem.out8(0x22C, 0x14);
	mem.out8(0x22C, 63);
	mem.out8(0x22C, 0);

	const pcm8 = audio.mixAudioSamples(128, 44100);
	let maxAbs8 = 0;
	for (let i = 0; i < pcm8.length; i++) {
		maxAbs8 = Math.max(maxAbs8, Math.abs(pcm8[i]));
	}
	assert.ok(maxAbs8 > 0.3, `expected non-zero 8-bit SB16 PCM audio, got peak ${maxAbs8}`);
	assert.equal((mem.picMaster.irr & (1 << 5)) !== 0, true, 'SB16 8-bit DMA completion should raise IRQ5');

	// Verify mixer IRQ status (0x82) and ack via 0x22E
	mem.out8(0x224, 0x82);
	assert.equal((mem.in8(0x225) & 0x01) !== 0, true, 'mixer reg 0x82 bit 0 indicates 8-bit IRQ');
	mem.in8(0x22E);
	mem.out8(0x224, 0x82);
	assert.equal(mem.in8(0x225) & 0x01, 0, 'reading 0x22E clears 8-bit IRQ status');

	// Clear PIC IRR for IRQ5 and test 16-bit signed stereo DMA on channel 5
	mem.picMaster.irr = 0;
	// 32 stereo frames = 64 16-bit samples = 128 bytes at phys 0x020000 (page 0x02, word addr 0)
	for (let i = 0; i < 64; i++) {
		const sample = (i % 2 === 0 ? 20000 : -20000) & 0xFFFF;
		mem.writePhys16(0x020000 + i * 2, sample);
	}
	mem.out8(0xD4, 0x05);
	mem.out8(0xD8, 0x00);
	mem.out8(0xD6, 0x49); // Single, read-from-mem, ch 5
	mem.out8(0xC4, 0x00);
	mem.out8(0xC4, 0x00);
	mem.out8(0xC6, 63); // 64 words - 1
	mem.out8(0xC6, 0x00);
	mem.out8(0x8B, 0x02);
	mem.out8(0xD4, 0x01);

	// SB16 16-bit single-cycle stereo signed DMA (cmd 0xB0, mode 0x30, len 63)
	mem.out8(0x22C, 0xB0);
	mem.out8(0x22C, 0x30); // stereo + signed
	mem.out8(0x22C, 63);
	mem.out8(0x22C, 0);

	const pcm16 = audio.mixAudioSamples(64, 44100);
	let maxAbs16 = 0;
	for (let i = 0; i < pcm16.length; i++) {
		maxAbs16 = Math.max(maxAbs16, Math.abs(pcm16[i]));
	}
	assert.ok(maxAbs16 > 0.3, `expected non-zero 16-bit SB16 PCM audio, got peak ${maxAbs16}`);
	assert.equal((mem.picMaster.irr & (1 << 5)) !== 0, true, 'SB16 16-bit DMA completion should raise IRQ5');

	mem.out8(0x224, 0x82);
	assert.equal((mem.in8(0x225) & 0x02) !== 0, true, 'mixer reg 0x82 bit 1 indicates 16-bit IRQ');
	mem.in8(0x22F);
	mem.out8(0x224, 0x82);
	assert.equal(mem.in8(0x225) & 0x02, 0, 'reading 0x22F clears 16-bit IRQ status');
});

test('AdLib / OPL2 / OPL3: timer detection on 0x388 and real FM synth waveform generation', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const audio = new AudioHardware();
	audio.attachToMemory(mem);

	const writeOpl = (reg, val) => {
		mem.out8(0x388, reg);
		mem.out8(0x389, val);
	};

	// Standard AdLib detection protocol
	writeOpl(0x04, 0x60); // Reset timers 1 and 2
	writeOpl(0x04, 0x80); // Reset IRQ
	const st1 = mem.in8(0x388);
	assert.equal(st1 & 0xE0, 0x00, 'status before starting timer 1 must be 0x00');

	writeOpl(0x02, 0xFF); // Timer 1 = 0xFF (1 tick = 80 us)
	writeOpl(0x04, 0x21); // Mask timer 2, start timer 1
	audio.opl3.advanceTimers(100);
	const st2 = mem.in8(0x388);
	assert.equal(st2 & 0xE0, 0xC0, 'status after timer 1 overflow must be 0xC0');

	writeOpl(0x04, 0x60);
	writeOpl(0x04, 0x80);
	assert.equal(mem.in8(0x388) & 0xE0, 0x00);

	// Program channel 0 2-operator FM voice (440 Hz A4: block 4, fnum 0x241) and key-on
	writeOpl(0x20, 0x21); // Modulator: EGT=1, MULT=1
	writeOpl(0x40, 0x10); // Modulator TL
	writeOpl(0x60, 0xF0); // Modulator AR=15, DR=0
	writeOpl(0x80, 0x0F); // Modulator SL=0, RR=15
	writeOpl(0x23, 0x21); // Carrier: EGT=1, MULT=1
	writeOpl(0x43, 0x00); // Carrier TL=0 (max volume)
	writeOpl(0x63, 0xF0); // Carrier AR=15, DR=0
	writeOpl(0x83, 0x0F); // Carrier SL=0, RR=15
	writeOpl(0xC0, 0x04); // FM mode with feedback
	writeOpl(0xA0, 0x41); // F-Num low
	writeOpl(0xB0, 0x32); // Key-on (0x20) | Block 4 (0x10) | F-Num high (0x02)

	const buf = audio.mixAudioSamples(256, 44100);
	let peak = 0;
	let posCount = 0;
	let negCount = 0;
	for (let i = 0; i < buf.length; i += 2) {
		const s = buf[i];
		peak = Math.max(peak, Math.abs(s));
		if (s > 0.01) posCount++;
		if (s < -0.01) negCount++;
	}
	assert.ok(peak > 0.05, `expected audible OPL FM waveform, got peak ${peak}`);
	assert.ok(posCount > 10 && negCount > 10, 'OPL FM waveform should oscillate positive and negative');
});

test('PC Speaker, MPU-401, Gameport RC timing, and MC146818 RTC IRQ8', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const audio = new AudioHardware();
	audio.attachToMemory(mem);

	// 1. PC Speaker: 440 Hz on PIT Channel 2 (reload = 1193182 / 440 = 2712) + Port 0x61 gate/enable
	mem.out8(0x43, 0xB6); // Ch 2, lobyte/hibyte, mode 3 square wave
	mem.out8(0x42, 2712 & 0xFF);
	mem.out8(0x42, (2712 >> 8) & 0xFF);
	mem.out8(0x61, 0x03); // Enable PIT ch 2 gate + speaker data

	const spkBuf = audio.mixAudioSamples(256, 44100);
	let hasPos = false;
	let hasNeg = false;
	for (let i = 0; i < spkBuf.length; i += 2) {
		if (spkBuf[i] > 0.05) hasPos = true;
		if (spkBuf[i] < -0.05) hasNeg = true;
	}
	assert.equal(hasPos && hasNeg, true, 'PC Speaker should generate a bipolar square wave');

	// Disable speaker and verify silence
	mem.out8(0x61, 0x00);
	const silentBuf = audio.mixAudioSamples(64, 44100);
	assert.equal(silentBuf.every((v) => v === 0), true);

	// 2. MPU-401: reset (0xFF -> 0xFE ACK), UART mode (0x3F -> 0xFE ACK), MIDI TX
	mem.out8(0x331, 0xFF);
	assert.equal(mem.in8(0x331) & 0x80, 0x00, 'MPU-401 DSR should indicate ACK ready');
	assert.equal(mem.in8(0x330), 0xFE);
	mem.out8(0x331, 0x3F);
	assert.equal(mem.in8(0x330), 0xFE);
	assert.equal(audio.mpu401.uartMode, true);
	mem.out8(0x330, 0x90);
	mem.out8(0x330, 0x3C);
	mem.out8(0x330, 0x7F);
	assert.deepEqual(audio.mpu401.txBuffer, [0x90, 0x3C, 0x7F]);

	// 3. Gameport (0x201): axis RC discharge timing & active-low buttons
	audio.gameport.setGamepadState([-1.0, 0.0, 1.0, -0.5], [true, false, true, false]);
	audio.gameport.advanceTimeUs(0); // Switch to deterministic clock
	mem.out8(0x201, 0x00); // Trigger one-shot

	// At t = 0 us: all 4 axes still discharging (bits 0..3 = 1), buttons 0 & 2 pressed (bits 4,6 = 0; bits 5,7 = 1 -> 0xA0)
	const gp0 = mem.in8(0x201);
	assert.equal(gp0 & 0xF0, 0xA0);
	assert.equal(gp0 & 0x0F, 0x0F);

	// At t = 100 us: axis 0 (~24.2 us) discharged, axes 1 (~574 us), 2 (~1124 us), 3 (~299 us) still high
	audio.gameport.advanceTimeUs(100);
	const gp1 = mem.in8(0x201);
	assert.equal(gp1 & 0x0F, 0x0E);

	// At t = 1200 us: all 4 axes discharged
	audio.gameport.advanceTimeUs(1100);
	assert.equal(mem.in8(0x201) & 0x0F, 0x00);

	// 4. MC146818 RTC: BCD/binary date/time & IRQ8 periodic timer
	const fixedDate = new Date(2026, 11, 9, 15, 42, 30);
	assert.equal(audio.rtc.readRegister(0x00, fixedDate), 0x30); // BCD seconds
	assert.equal(audio.rtc.readRegister(0x02, fixedDate), 0x42); // BCD minutes
	assert.equal(audio.rtc.readRegister(0x04, fixedDate), 0x15); // BCD hours
	audio.rtc.writeRegister(0x0B, 0x46); // PIE=1, DM=binary, 24h=1
	assert.equal(audio.rtc.readRegister(0x02, fixedDate), 42); // Binary minutes
	const raised = audio.rtc.tick(2.0, mem);
	assert.equal(raised, true, 'RTC periodic timer should fire IRQ8');
	assert.equal((mem.picSlave.irr & 0x01) !== 0, true, 'IRQ8 sets bit 0 on slave PIC');
	assert.equal((audio.rtc.readRegister(0x0C) & 0xC0), 0xC0, 'Status C reports IRQF + PF');
	assert.equal(audio.rtc.readRegister(0x0C), 0x00, 'reading Status C clears flags');
});

test('XMS 3.0 (HIMEM.SYS): detect, alloc, lock, move EMB, unlock, free, and UMBs', () => {
	const mem = new DosMemory({ memoryMb: 8 });
	const ext = new DosExtenders(mem);
	ext.install();

	const cpu = makeMockCpu();

	// INT 2Fh AX=4300h detection
	cpu.ax = 0x4300;
	assert.equal(ext.handleInt2F(cpu), true);
	assert.equal(cpu.ax & 0xFF, 0x80);

	// INT 2Fh AX=4310h get entry point
	cpu.ax = 0x4310;
	assert.equal(ext.handleInt2F(cpu), true);
	assert.equal(cpu.es, 0xF000);

	// XMS 00h: version 3.00
	cpu.ax = 0x0000;
	ext.xms.dispatchXms(cpu);
	assert.equal(cpu.ax, 0x0300);
	assert.equal(cpu.dx, 0x0001);

	// XMS 08h: query free extended memory
	cpu.ax = 0x0800;
	ext.xms.dispatchXms(cpu);
	assert.ok(cpu.ax > 1000, 'should report > 1000 KiB free extended memory');

	// XMS 09h: allocate 64 KiB EMB
	cpu.ax = 0x0900;
	cpu.dx = 64;
	ext.xms.dispatchXms(cpu);
	assert.equal(cpu.ax, 1);
	const handle = cpu.dx;
	assert.ok(handle >= 1);

	// XMS 0Ch: lock EMB and verify physical address >= 0x110000
	cpu.ax = 0x0C00;
	cpu.dx = handle;
	ext.xms.dispatchXms(cpu);
	assert.equal(cpu.ax, 1);
	const embPhys = ((cpu.dx << 16) | cpu.bx) >>> 0;
	assert.ok(embPhys >= 0x110000);

	// Prepare conventional buffer at 0x2000:0000 with 16 bytes
	for (let i = 0; i < 16; i++) {
		mem.writeSeg8(0x2000, i, 0x30 + i);
	}

	// Build 16-byte XMS Move struct at 0x2000:0100: copy 16 bytes from 0x2000:0000 to EMB offset 0x100
	const pMove = mem.physAddr(0x2000, 0x0100);
	mem.writePhys32(pMove + 0, 16);             // length
	mem.writePhys16(pMove + 4, 0);              // srcHandle = 0 (conventional)
	mem.writePhys32(pMove + 6, 0x20000000);     // src seg:off = 2000:0000
	mem.writePhys16(pMove + 10, handle);        // dstHandle = EMB
	mem.writePhys32(pMove + 12, 0x00000100);    // dstOffset = 0x100

	cpu.ax = 0x0B00;
	cpu.ds = 0x2000;
	cpu.si = 0x0100;
	ext.xms.dispatchXms(cpu);
	assert.equal(cpu.ax, 1);

	// Verify data landed in extended memory at embPhys + 0x100
	for (let i = 0; i < 16; i++) {
		assert.equal(mem.readPhys8(embPhys + 0x100 + i), 0x30 + i);
	}

	// Copy back from EMB offset 0x100 to conventional 0x2000:0200
	mem.writePhys32(pMove + 0, 16);
	mem.writePhys16(pMove + 4, handle);
	mem.writePhys32(pMove + 6, 0x00000100);
	mem.writePhys16(pMove + 10, 0);
	mem.writePhys32(pMove + 12, 0x20000200);
	cpu.ax = 0x0B00;
	ext.xms.dispatchXms(cpu);
	assert.equal(cpu.ax, 1);
	for (let i = 0; i < 16; i++) {
		assert.equal(mem.readSeg8(0x2000, 0x0200 + i), 0x30 + i);
	}

	// Free while locked must fail with BL=0xAB
	cpu.ax = 0x0A00;
	cpu.dx = handle;
	ext.xms.dispatchXms(cpu);
	assert.equal(cpu.ax, 0);
	assert.equal(cpu.bx & 0xFF, 0xAB);

	// Unlock then free
	cpu.ax = 0x0D00;
	cpu.dx = handle;
	ext.xms.dispatchXms(cpu);
	assert.equal(cpu.ax, 1);

	cpu.ax = 0x0A00;
	cpu.dx = handle;
	ext.xms.dispatchXms(cpu);
	assert.equal(cpu.ax, 1);
});

test('EMS 4.0 (EMM386) & DPMI 0.9: page frame mapping, read/write isolation, and DPMI services', () => {
	const mem = new DosMemory({ memoryMb: 8 });
	const ext = new DosExtenders(mem);
	ext.install();

	const cpu = makeMockCpu();

	// EMS 40h status, 41h page frame (0xE000), 46h version (0x40)
	cpu.ax = 0x4000;
	ext.ems.handleInt67(cpu);
	assert.equal((cpu.ax >> 8) & 0xFF, 0x00);

	cpu.ax = 0x4100;
	ext.ems.handleInt67(cpu);
	assert.equal((cpu.ax >> 8) & 0xFF, 0x00);
	assert.equal(cpu.bx, EMS_PAGE_FRAME_SEG);

	cpu.ax = 0x4600;
	ext.ems.handleInt67(cpu);
	assert.equal(cpu.ax, 0x0040);

	// EMS 43h: allocate 4 logical pages
	cpu.ax = 0x4300;
	cpu.bx = 4;
	ext.ems.handleInt67(cpu);
	assert.equal((cpu.ax >> 8) & 0xFF, 0x00);
	const emsHandle = cpu.dx;

	// Map logical page 0 into physical page 0 (0xE000:0000) and write pattern
	cpu.ax = 0x4400; // AH=44h, AL=0 (phys page 0)
	cpu.bx = 0;      // logical page 0
	cpu.dx = emsHandle;
	ext.ems.handleInt67(cpu);
	assert.equal((cpu.ax >> 8) & 0xFF, 0x00);
	mem.writeSeg16(EMS_PAGE_FRAME_SEG, 0x0000, 0xCAFE);
	assert.equal(mem.readSeg16(EMS_PAGE_FRAME_SEG, 0x0000), 0xCAFE);

	// Map logical page 1 into physical page 0 -> should read 0x0000 (isolated page)
	cpu.ax = 0x4400;
	cpu.bx = 1;
	cpu.dx = emsHandle;
	ext.ems.handleInt67(cpu);
	assert.equal(mem.readSeg16(EMS_PAGE_FRAME_SEG, 0x0000), 0x0000);
	mem.writeSeg16(EMS_PAGE_FRAME_SEG, 0x0000, 0xBEEF);

	// Save page map (47h), switch back to logical page 0, verify 0xCAFE, restore (48h), verify 0xBEEF
	cpu.ax = 0x4700;
	cpu.dx = emsHandle;
	ext.ems.handleInt67(cpu);
	assert.equal((cpu.ax >> 8) & 0xFF, 0x00);

	cpu.ax = 0x4400;
	cpu.bx = 0;
	cpu.dx = emsHandle;
	ext.ems.handleInt67(cpu);
	assert.equal(mem.readSeg16(EMS_PAGE_FRAME_SEG, 0x0000), 0xCAFE);

	cpu.ax = 0x4800;
	cpu.dx = emsHandle;
	ext.ems.handleInt67(cpu);
	assert.equal(mem.readSeg16(EMS_PAGE_FRAME_SEG, 0x0000), 0xBEEF);

	// Deallocate EMS handle (45h)
	cpu.ax = 0x4500;
	cpu.dx = emsHandle;
	ext.ems.handleInt67(cpu);
	assert.equal((cpu.ax >> 8) & 0xFF, 0x00);

	// DPMI 0.9: INT 2Fh AX=1687h detection
	cpu.ax = 0x1687;
	assert.equal(ext.handleInt2F(cpu), true);
	assert.equal(cpu.ax, 0x0000);
	assert.equal(cpu.dx, 0x005A);

	// DPMI INT 31h: allocate LDT descriptor, set/get base & limit, free
	cpu.ax = 0x0000;
	cpu.cx = 1;
	ext.dpmi.handleInt31(cpu);
	assert.equal(cpu.carry, false);
	const sel = cpu.ax;

	cpu.ax = 0x0007;
	cpu.bx = sel;
	cpu.cx = 0x0012;
	cpu.dx = 0x3456;
	ext.dpmi.handleInt31(cpu);
	assert.equal(cpu.carry, false);

	cpu.ax = 0x0006;
	cpu.bx = sel;
	ext.dpmi.handleInt31(cpu);
	assert.equal(((cpu.cx << 16) | cpu.dx) >>> 0, 0x00123456);

	// DPMI 0501h / 0503h / 0502h: extended memory block alloc, resize, free
	cpu.ax = 0x0501;
	cpu.bx = 0x0001; // 64 KiB
	cpu.cx = 0x0000;
	ext.dpmi.handleInt31(cpu);
	assert.equal(cpu.carry, false);
	const linAddr = ((cpu.bx << 16) | cpu.cx) >>> 0;
	const memHandleHi = cpu.si;
	const memHandleLo = cpu.di;
	assert.ok(linAddr >= 0x200000);

	cpu.ax = 0x0503;
	cpu.bx = 0x0002; // Resize to 128 KiB
	cpu.cx = 0x0000;
	cpu.si = memHandleHi;
	cpu.di = memHandleLo;
	ext.dpmi.handleInt31(cpu);
	assert.equal(cpu.carry, false);

	cpu.ax = 0x0502;
	cpu.si = memHandleHi;
	cpu.di = memHandleLo;
	ext.dpmi.handleInt31(cpu);
	assert.equal(cpu.carry, false);
});

test('VGA controller: IBM BIOS mode register presets (03h and 12h) and planar latch-fill', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const vga = new VgaController(mem);
	mem.video = vga;

	// Mode 03h (80x25 text): GC[6]=0x0E (text B8000h), GC[8]=0xFF, CRTC[0x09]=0x4F (16 scanlines)
	vga.setMode(0x03);
	mem.out8(0x3CE, 0x06);
	assert.equal(mem.in8(0x3CF), 0x0E);
	mem.out8(0x3CE, 0x08);
	assert.equal(mem.in8(0x3CF), 0xFF);
	mem.out8(0x3D4, 0x09);
	assert.equal(mem.in8(0x3D5), 0x4F);
	assert.equal(mem.in8(0x3CA), 0x00);

	// Mode 12h (640x480 16-color planar): SEQ[2]=0x0F, SEQ[4]=0x06, GC[6]=0x05, GC[8]=0xFF, CRTC[0x13]=0x28
	vga.setMode(0x12);
	mem.out8(0x3C4, 0x02);
	assert.equal(mem.in8(0x3C5), 0x0F);
	mem.out8(0x3C4, 0x04);
	assert.equal(mem.in8(0x3C5), 0x06);
	mem.out8(0x3CE, 0x06);
	assert.equal(mem.in8(0x3CF), 0x05);
	mem.out8(0x3CE, 0x08);
	assert.equal(mem.in8(0x3CF), 0xFF);
	mem.out8(0x3D4, 0x13);
	assert.equal(mem.in8(0x3D5), 0x28);

	// Windows VGA.DRV solid-fill sequence: write color 3 (teal: planes 0+1) to 0xA0000 with GC[8]=0xFF,
	// then set GC[8]=0x00, read 0xA0000 to load latches, and fill 0xA0001..0xA0003 with all 8 pixels solid.
	mem.out8(0x3CE, 0x08);
	mem.out8(0x3CF, 0xFF);
	for (let p = 0; p < 4; p++) {
		mem.out8(0x3C4, 0x02);
		mem.out8(0x3C5, 1 << p);
		vga.writeMem(0xA0000, p < 2 ? 0xFF : 0x00);
	}
	mem.out8(0x3C4, 0x02);
	mem.out8(0x3C5, 0x0F);
	mem.out16(0x3CE, 0x0008); // GC[8] = 0x00 (latch copy)
	vga.readMem(0xA0000);
	vga.writeMem(0xA0001, 0x00);
	vga.writeMem(0xA0002, 0x00);
	assert.equal(vga.planes[0][1], 0xFF);
	assert.equal(vga.planes[1][1], 0xFF);
	assert.equal(vga.planes[2][1], 0x00);
	assert.equal(vga.planes[3][1], 0x00);
	assert.equal(vga.planes[0][2], 0xFF);
	assert.equal(vga.planes[1][2], 0xFF);
});

test('Synthetic EDID v1.3: buildSyntheticEdid(1366, 768) header, checksum, preferred timing, and monitor name', () => {
	const edid = buildSyntheticEdid(1366, 768);
	assert.equal(edid.length, 128);
	assert.deepEqual(Array.from(edid.subarray(0, 8)), [0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00]);
	assert.equal(edid[18], 1, 'EDID version must be 1');
	assert.equal(edid[19], 3, 'EDID revision must be 3');

	// Verify byte-127 checksum: sum of all 128 bytes mod 256 === 0
	let sum = 0;
	for (let i = 0; i < 128; i++) sum += edid[i];
	assert.equal(sum & 0xFF, 0, 'EDID checksum must sum to 0 mod 256');

	// Verify Preferred Timing Descriptor at bytes 54..71 decodes to 1366x768
	const hActive = edid[56] | ((edid[58] & 0xF0) << 4);
	const vActive = edid[59] | ((edid[61] & 0xF0) << 4);
	assert.equal(hActive, 1366);
	assert.equal(vActive, 768);

	// Verify Monitor Name descriptor (tag 0xFC) at bytes 90..107
	assert.equal(edid[93], 0xFC);
	const nameBytes = Array.from(edid.subarray(95, 108));
	const nameStr = String.fromCharCode(...nameBytes);
	assert.ok(nameStr.startsWith('vibeBox Displ'), `unexpected monitor name: ${nameStr}`);
});

test('Dynamic VBE mode 0x0161, real-mode ROM table C000:0200, INT 10h AX=4F15h EDID, and Bochs PCI BAR2 MMIO', () => {
	const machine = new VibeDosMachine({ memoryMb: 8 });
	const mem = machine.memory;
	const cpu = machine.cpu;

	// Live resize to 1440x900
	const resized = machine.requestDisplayResize(1440, 900);
	assert.deepEqual(resized, { width: 1440, height: 900 });

	// 1. Verify C000:0200 real-mode VBE ROM descriptor table updated in place for 0x0160 and 0x0161
	let found160 = null;
	let found161 = null;
	for (let i = 0; i < 64; i++) {
		const phys = 0xC0200 + i * 16;
		const mode = mem.readPhys16(phys);
		if (mode === 0) break;
		if (mode === VBE_DYNAMIC_MODE_16BPP) {
			found160 = {
				width: mem.readPhys16(phys + 2),
				height: mem.readPhys16(phys + 4),
				bpp: mem.readPhys8(phys + 6),
				pitch: mem.readPhys16(phys + 8),
			};
		} else if (mode === VBE_DYNAMIC_MODE_32BPP) {
			found161 = {
				width: mem.readPhys16(phys + 2),
				height: mem.readPhys16(phys + 4),
				bpp: mem.readPhys8(phys + 6),
				pitch: mem.readPhys16(phys + 8),
			};
		}
	}
	assert.deepEqual(found160, { width: 1440, height: 900, bpp: 16, pitch: 1440 * 2 });
	assert.deepEqual(found161, { width: 1440, height: 900, bpp: 32, pitch: 1440 * 4 });

	// Helper to run a small real-mode INT 10h snippet through IVT[0x10] (C000:0600 -> F000:F065)
	const runInt10 = (ax, bx, cx, dx, es, di) => {
		const codePhys = 0x20000;
		mem.writePhys8(codePhys + 0, 0xCD); // INT 10h
		mem.writePhys8(codePhys + 1, 0x10);
		mem.writePhys8(codePhys + 2, 0xF4); // HLT
		cpu.reset();
		cpu.cs = 0x2000;
		cpu.ip = 0x0000;
		cpu.ss = 0x3000;
		cpu.sp = 0x1000;
		cpu.ax = ax;
		cpu.bx = bx;
		cpu.cx = cx;
		cpu.dx = dx;
		cpu.es = es;
		cpu.di = di;
		cpu.run(5000);
	};

	// 2. Real-mode INT 10h AX=4F01h CX=0x0161 (via C000:0600 ROM table) returns 1440x900x32
	runInt10(0x4F01, 0, VBE_DYNAMIC_MODE_32BPP, 0, 0x2100, 0x0000);
	assert.equal(cpu.ax, 0x004F);
	assert.equal(mem.readPhys16(0x21000 + 0x12), 1440);
	assert.equal(mem.readPhys16(0x21000 + 0x14), 900);
	assert.equal(mem.readPhys8(0x21000 + 0x19), 32);

	// 3. Direct BIOS INT 10h handler at F000:F065 (bios.ts) also resolves 0x0161 dynamically
	{
		const codePhys = 0x20100;
		mem.writePhys8(codePhys + 0, 0x9C); // PUSHF
		mem.writePhys8(codePhys + 1, 0x9A); // CALL FAR F000:F065
		mem.writePhys16(codePhys + 2, 0xF065);
		mem.writePhys16(codePhys + 4, 0xF000);
		mem.writePhys8(codePhys + 6, 0xF4); // HLT
		cpu.reset();
		cpu.cs = 0x2010;
		cpu.ip = 0x0000;
		cpu.ss = 0x3000;
		cpu.sp = 0x1000;
		cpu.ax = 0x4F01;
		cpu.cx = VBE_DYNAMIC_MODE_32BPP;
		cpu.es = 0x2200;
		cpu.di = 0x0000;
		cpu.run(5000);
		assert.equal(cpu.ax, 0x004F);
		assert.equal(mem.readPhys16(0x22000 + 0x12), 1440);
		assert.equal(mem.readPhys16(0x22000 + 0x14), 900);
		assert.equal(mem.readPhys8(0x22000 + 0x19), 32);
	}

	// 3b. Real-mode INT 10h AX=4F02h BX=0x4161 switches SVGA into 1440x900x32 LFB
	runInt10(0x4F02, 0x4000 | VBE_DYNAMIC_MODE_32BPP, 0, 0, 0, 0);
	assert.equal(cpu.ax, 0x004F);
	assert.equal(machine.svga.getMode().width, 1440);
	assert.equal(machine.svga.getMode().height, 900);
	assert.equal(machine.svga.getMode().bpp, 32);

	// 3c. INT 10h AX=4F15h BL=00h (chains C000:0600 -> F000:F065 -> bios.ts)
	runInt10(0x4F15, 0x0000, 0, 0, 0x2100, 0x0000);
	assert.equal(cpu.ax, 0x004F);
	assert.equal(cpu.bx, 0x0101, '4F15h BL=00h must return BH=1, BL=1');

	// 4. INT 10h AX=4F15h BL=01h reads 128-byte EDID for 1440x900 into ES:DI
	runInt10(0x4F15, 0x0001, 0, 0, 0x2300, 0x0000);
	assert.equal(cpu.ax, 0x004F);
	const edidBuf = new Uint8Array(128);
	for (let i = 0; i < 128; i++) edidBuf[i] = mem.readPhys8(0x23000 + i);
	assert.deepEqual(Array.from(edidBuf.subarray(0, 8)), [0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00]);
	assert.equal(edidBuf[56] | ((edidBuf[58] & 0xF0) << 4), 1440);
	assert.equal(edidBuf[59] | ((edidBuf[61] & 0xF0) << 4), 900);
	let edidSum = 0;
	for (let i = 0; i < 128; i++) edidSum += edidBuf[i];
	assert.equal(edidSum & 0xFF, 0);

	// 5. Bochs PCI 00:02.0 BAR2 MMIO exposes live EDID at 0x000..0x07F and DISPI ID at 0x500
	mem.out32(0xCF8, 0x80001018); // Bus 0, Slot 2, Func 0, BAR2 (offset 0x18)
	const bar2 = mem.in32(0xCFC) & ~0xF;
	assert.equal(bar2 >>> 0, SVGA_MMIO_BASE);
	assert.equal(mem.readPhys8(bar2 + 0), 0x00);
	assert.equal(mem.readPhys8(bar2 + 1), 0xFF);
	assert.equal(mem.readPhys8(bar2 + 56) | ((mem.readPhys8(bar2 + 58) & 0xF0) << 4), 1440);
	assert.equal(mem.readPhys8(bar2 + 59) | ((mem.readPhys8(bar2 + 61) & 0xF0) << 4), 900);
	assert.equal(mem.readPhys16(bar2 + 0x500), VBE_DISPI_ID5);
});

test('VirtualBox VMMDev (0x80EE:0xCAFE): PCI discovery, display resize IRQ, AcknowledgeEvents, and GetDisplayChangeRequest2', () => {
	const machine = new VibeDosMachine({ memoryMb: 8, enableVmmDev: true });
	const mem = machine.memory;

	// 1. Verify PCI 00:05.0 vendor/device ID, BAR0 (I/O), BAR1 (MMIO), and IRQ 9
	mem.out32(0xCF8, 0x80002800); // Bus 0, Slot 5, Func 0, reg 0x00
	const id = mem.in32(0xCFC);
	assert.equal(id & 0xFFFF, VBOX_VMMDEV_VENDOR_ID);
	assert.equal((id >>> 16) & 0xFFFF, VBOX_VMMDEV_DEVICE_ID);

	mem.out32(0xCF8, 0x80002810); // BAR0
	const bar0 = mem.in32(0xCFC);
	assert.equal(bar0 & 1, 1, 'VMMDev BAR0 must be I/O');
	assert.equal(bar0 & ~0x1F, VBOX_VMMDEV_IO_BASE);

	mem.out32(0xCF8, 0x80002814); // BAR1
	const bar1 = mem.in32(0xCFC);
	assert.equal(bar1 & 1, 0, 'VMMDev BAR1 must be MMIO');
	assert.equal((bar1 & ~0xF) >>> 0, VBOX_VMMDEV_MMIO_BASE);

	// Verify VMMDevMemory MMIO header
	assert.equal(mem.readPhys32(VBOX_VMMDEV_MMIO_BASE + 0x00), 0x1000);
	assert.equal(mem.readPhys32(VBOX_VMMDEV_MMIO_BASE + 0x04), VMMDEV_MEMORY_VERSION);
	assert.equal(mem.readPhys32(VBOX_VMMDEV_MMIO_BASE + 0x08), 0);

	// Helper to submit a VMMDev request packet at physical address reqPhys
	const submitReq = (reqPhys, size, reqType) => {
		mem.writePhys32(reqPhys + 0, size);
		mem.writePhys32(reqPhys + 4, VMMDEV_REQUEST_HEADER_VERSION);
		mem.writePhys32(reqPhys + 8, reqType);
		mem.writePhys32(reqPhys + 12, 0xFFFFFFFF);
		mem.writePhys32(reqPhys + 16, 0);
		mem.writePhys32(reqPhys + 20, 0);
		mem.out32(VBOX_VMMDEV_IO_BASE, reqPhys);
		return mem.readPhys32(reqPhys + 12) | 0;
	};

	const reqPhys = 0x40000;

	// 2. Enable guest event filter for display change requests via CtlGuestFilterMask
	mem.writePhys32(reqPhys + 24, VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST | VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST2);
	mem.writePhys32(reqPhys + 28, 0);
	assert.equal(submitReq(reqPhys, 32, VMMDevReq_CtlGuestFilterMask), VINF_SUCCESS);

	// 3. Trigger display change request (1440x900x32) -> sets events, fHaveEvents=1, raises IRQ 9
	mem.picSlave.irr = 0;
	machine.vmmDev.setDisplayChangeRequest(1440, 900, 32);
	assert.equal(mem.readPhys32(VBOX_VMMDEV_MMIO_BASE + 0x08), 1, 'fHaveEvents must be 1');
	assert.equal(
		(mem.picSlave.irr & (1 << (VBOX_VMMDEV_DEFAULT_IRQ - 8))) !== 0,
		true,
		'VMMDev must raise PCI IRQ 9 on slave PIC',
	);

	// 4. AcknowledgeEvents returns both display change event bits and clears pending events
	mem.writePhys32(reqPhys + 24, 0);
	assert.equal(submitReq(reqPhys, 28, VMMDevReq_AcknowledgeEvents), VINF_SUCCESS);
	const acked = mem.readPhys32(reqPhys + 24);
	assert.equal(
		acked & (VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST | VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST2),
		VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST | VMMDEV_EVENT_DISPLAY_CHANGE_REQUEST2,
	);
	assert.equal(mem.readPhys32(VBOX_VMMDEV_MMIO_BASE + 0x08), 0, 'fHaveEvents must clear after AcknowledgeEvents');

	// 5. GetDisplayChangeRequest2 returns 1440x900x32 on display 0
	mem.writePhys32(reqPhys + 36, 1); // eventAck = 1
	assert.equal(submitReq(reqPhys, 44, VMMDevReq_GetDisplayChangeRequest2), VINF_SUCCESS);
	assert.equal(mem.readPhys32(reqPhys + 24), 1440);
	assert.equal(mem.readPhys32(reqPhys + 28), 900);
	assert.equal(mem.readPhys32(reqPhys + 32), 32);
	assert.equal(mem.readPhys32(reqPhys + 40), 0);

	// 6. ReportGuestInfo, ReportGuestInfo2, GetHostTime, SetMouseStatus/GetMouseStatus
	mem.writePhys32(reqPhys + 24, 0x00010004);
	mem.writePhys32(reqPhys + 28, 0x00033000);
	assert.equal(submitReq(reqPhys, 32, VMMDevReq_ReportGuestInfo), VINF_SUCCESS);

	mem.writePhys16(reqPhys + 24, 7);
	mem.writePhys16(reqPhys + 26, 0);
	mem.writePhys32(reqPhys + 28, 12);
	mem.writePhys32(reqPhys + 32, 160000);
	mem.writePhys32(reqPhys + 36, 1);
	assert.equal(submitReq(reqPhys, 40, VMMDevReq_ReportGuestInfo2), VINF_SUCCESS);
	assert.equal(machine.vmmDev.getGuestInfo().additionsMajor, 7);

	assert.equal(submitReq(reqPhys, 32, VMMDevReq_GetHostTime), VINF_SUCCESS);
	const lo = BigInt(mem.readPhys32(reqPhys + 24));
	const hi = BigInt(mem.readPhys32(reqPhys + 28));
	const hostTimeMs = Number((hi << 32n) | lo);
	assert.ok(hostTimeMs > 1_700_000_000_000, `expected valid epoch ms, got ${hostTimeMs}`);

	mem.writePhys32(reqPhys + 24, 0x05);
	assert.equal(submitReq(reqPhys, 36, VMMDevReq_SetMouseStatus), VINF_SUCCESS);
	machine.vmmDev.setMousePosition(32768, 16384);
	assert.equal(submitReq(reqPhys, 36, VMMDevReq_GetMouseStatus), VINF_SUCCESS);
	assert.equal(mem.readPhys32(reqPhys + 24), 0x05);
	assert.equal(mem.readPhys32(reqPhys + 28), 32768);
	assert.equal(mem.readPhys32(reqPhys + 32), 16384);
});

test('requestDisplayResize snaps width to multiples of 8, clamps to desktop bounds, and ignores invalid inputs', () => {
	const machine = new VibeDosMachine({ memoryMb: 8 });

	// Non-multiple-of-8 width (1366) snaps to 1368; odd height (743) snaps to 744
	assert.deepEqual(machine.requestDisplayResize(1366, 743), { width: 1368, height: 744 });

	// Below desktop minimum clamps to 640x480
	assert.deepEqual(machine.requestDisplayResize(200, 150), { width: 640, height: 480 });

	// Above max clamps to 2560x1600
	assert.deepEqual(machine.requestDisplayResize(4096, 2160), { width: 2560, height: 1600 });

	// Invalid / non-positive inputs leave preferred size unchanged
	assert.deepEqual(machine.requestDisplayResize(0, 768), { width: 2560, height: 1600 });
	assert.deepEqual(machine.requestDisplayResize(Number.NaN, 768), { width: 2560, height: 1600 });
	assert.deepEqual(machine.requestDisplayResize(-1024, 768), { width: 2560, height: 1600 });
});

test('PIT Channel 2 Mode 0 OUT2 transitions low->high on port 0x61 bit 5 at terminal count', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	// Program PIT Channel 2 in Mode 0 (one-shot terminal count), lobyte/hibyte, count = 40
	mem.out8(0x43, 0xB0);
	mem.out8(0x42, 40);
	mem.out8(0x42, 0);
	// Enable gate 2 (bit 0)
	mem.out8(0x61, 0x01);
	// First poll advances by 17 ticks (40 -> 23): OUT2 must still be LOW (bit 5 == 0)
	assert.equal(mem.in8(0x61) & 0x20, 0x00);
	// Second poll (23 -> 6): still LOW
	assert.equal(mem.in8(0x61) & 0x20, 0x00);
	// Third poll (6 -> <=0): terminal count reached, OUT2 must go HIGH (bit 5 == 0x20)
	assert.equal(mem.in8(0x61) & 0x20, 0x20);
	// Subsequent polls stay HIGH until reloaded
	assert.equal(mem.in8(0x61) & 0x20, 0x20);
});

test('i8042 port 0x64 clears AUXB (bit 5) when output buffer is empty', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	// Write a byte to aux output buffer via 0xD3
	mem.out8(0x64, 0xD3);
	mem.out8(0x60, 0xFA);
	assert.equal(mem.in8(0x64) & 0x21, 0x21, 'OBF and AUXB must both be set when aux byte is queued');
	assert.equal(mem.in8(0x60), 0xFA);
	// Once drained, both OBF (bit 0) and AUXB (bit 5) must be 0
	assert.equal(mem.in8(0x64) & 0x21, 0x00, 'AUXB must clear when output buffer is empty');
});

test('IDE drive/head select (0x1F6) preserves DRQ status when re-selecting the active drive', () => {
	const machine = new VibeDosMachine({ memoryMb: 4 });
	const disk = new Uint8Array(1024 * 1024);
	disk[510] = 0x55;
	disk[511] = 0xAA;
	assert.equal(machine.bootDiskImage(disk, 0x80), true);
	const mem = machine.memory;
	// Select drive 0 and issue IDENTIFY DEVICE (0xEC)
	mem.out8(0x1F6, 0xA0);
	mem.out8(0x1F7, 0xEC);
	assert.equal((mem.in8(0x1F7) & 0x08) !== 0, true, 'DRQ must be set after IDENTIFY');
	// Re-selecting the same drive (as NetBSD __wdccommand_intr does) must preserve DRQ
	mem.out8(0x1F6, 0xA0);
	assert.equal((mem.in8(0x1F7) & 0x08) !== 0, true, 'DRQ must remain set after re-selecting same drive');
	// Read first IDENTIFY word (0x0040 fixed disk)
	assert.equal(mem.in16(0x1F0), 0x0040);
});
