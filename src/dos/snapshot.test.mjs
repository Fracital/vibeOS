import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine, MemoryDosFs, inspectVibeDosSnapshot } = await import('./vibeDos.ts');
const { CR0_PE, CR0_PG, CR0_ET } = await import('./mmu.ts');
const { SREG_CS, SREG_DS, SREG_SS, SREG_ES, REG_EAX, REG_EBX, REG_ECX, REG_EDX, REG_ESP } = await import('./cpu16.ts');
const {
	VBE_DISPI_IOPORT_INDEX,
	VBE_DISPI_IOPORT_DATA,
	VBE_DISPI_INDEX_XRES,
	VBE_DISPI_INDEX_YRES,
	VBE_DISPI_INDEX_BPP,
	VBE_DISPI_INDEX_ENABLE,
	VBE_DISPI_ENABLED,
	VBE_DISPI_LFB_ENABLED,
	SVGA_LFB_BASE,
} = await import('./svga.ts');

function writeGdtEntry(mem, base, index, segBase, limit, access, gran) {
	const off = base + index * 8;
	mem.write16(off, limit & 0xFFFF);
	mem.write16(off + 2, segBase & 0xFFFF);
	mem.write8(off + 4, (segBase >>> 16) & 0xFF);
	mem.write8(off + 5, access & 0xFF);
	mem.write8(off + 6, ((limit >>> 16) & 0x0F) | (gran & 0xF0));
	mem.write8(off + 7, (segBase >>> 24) & 0xFF);
}

test('1. Real Mode DOS snapshot round-trip through Brotli-11 matches bit-for-bit', () => {
	const vm1 = new VibeDosMachine({ memoryMb: 16 });
	const fs1 = new MemoryDosFs();

	// 16-bit .COM program that runs a counting loop, prints "OK\r\n$", and exits with code 77.
	//   0100: MOV CX, 2000       (B9 D0 07)
	//   0103: XOR AX, AX         (31 C0)
	//   0105: ADD AX, CX         (01 C8)
	//   0107: LOOP 0105          (E2 FC)
	//   0109: MOV [0120h], AX    (A3 20 01)
	//   010C: MOV AH, 09h        (B4 09)
	//   010E: MOV DX, 0119h      (BA 19 01)
	//   0111: INT 21h            (CD 21)
	//   0113: MOV AX, 4C4Dh      (B8 4D 4C)
	//   0116: INT 21h            (CD 21)
	//   0118: NOP                (90)
	//   0119: "OK\r\n$"
	const code = new Uint8Array([
		0xB9, 0xD0, 0x07,
		0x31, 0xC0,
		0x01, 0xC8,
		0xE2, 0xFC,
		0xA3, 0x20, 0x01,
		0xB4, 0x09,
		0xBA, 0x19, 0x01,
		0xCD, 0x21,
		0xB8, 0x4D, 0x4C,
		0xCD, 0x21,
		0x90,
		0x4F, 0x4B, 0x0D, 0x0A, 0x24,
	]);
	fs1.writeFile('LOOP.COM', code);
	vm1.mountDrive('C', fs1);
	assert.equal(vm1.runProgram('C:\\LOOP.COM').ok, true);

	// Pause mid-loop after 500 instructions
	vm1.cpu.run(500);
	assert.equal(vm1.cpu.terminated, false);
	assert.ok(vm1.cpu.cx > 0 && vm1.cpu.cx < 2000, 'Should be paused mid-loop');

	const snapRaw = vm1.saveState();
	const summary = inspectVibeDosSnapshot(snapRaw);
	assert.equal(summary.version, 1);
	assert.ok(summary.numRamPages > 0 && summary.numRamPages < 500);

	// Brotli-11 compress -> decompress
	const snapBr = zlib.brotliCompressSync(snapRaw, {
		params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
	});
	assert.ok(snapBr.byteLength < snapRaw.byteLength);
	const decompressed = new Uint8Array(zlib.brotliDecompressSync(snapBr));

	// Restore into a brand-new VibeDosMachine
	const vm2 = new VibeDosMachine({ memoryMb: 16 });
	vm2.restoreState(decompressed);

	// Compare registers, flags, and framebuffer immediately after restore
	assert.deepEqual(Array.from(vm2.cpu.regs), Array.from(vm1.cpu.regs));
	assert.deepEqual(Array.from(vm2.cpu.sregs), Array.from(vm1.cpu.sregs));
	assert.equal(vm2.cpu.eip, vm1.cpu.eip);
	assert.equal(vm2.cpu.eflags, vm1.cpu.eflags);
	const f1Before = vm1.renderFrame();
	const f2Before = vm2.renderFrame();
	assert.equal(f2Before.width, f1Before.width);
	assert.equal(f2Before.height, f1Before.height);
	assert.deepEqual(f2Before.rgba, f1Before.rgba);

	// Continue both machines to completion and verify bit-for-bit identical outcome
	const res1 = vm1.runUntilExit(200_000);
	const res2 = vm2.runUntilExit(200_000);
	assert.equal(res1.terminated, true);
	assert.equal(res2.terminated, true);
	assert.equal(res2.exitCode, 77);
	assert.equal(res1.exitCode, res2.exitCode);
	assert.equal(vm2.getConsoleOutput(), 'OK\r\n');
	assert.equal(vm2.getConsoleOutput(), vm1.getConsoleOutput());
	assert.deepEqual(Array.from(vm2.cpu.regs), Array.from(vm1.cpu.regs));
	assert.deepEqual(vm2.renderFrame().rgba, vm1.renderFrame().rgba);
});

test('2. 32-bit Paged Protected Mode + SVGA + IDE dirty sectors + hardware round-trip through Brotli-11', () => {
	const diskBytes1 = new Uint8Array(64 * 512);
	diskBytes1[510] = 0x55;
	diskBytes1[511] = 0xAA;

	const vm1 = new VibeDosMachine({ memoryMb: 16, hdaBytes: diskBytes1 });
	const mem1 = vm1.memory;

	// Program SVGA 640x480x32 LFB via Bochs DISPI ports
	mem1.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_ENABLE);
	mem1.out16(VBE_DISPI_IOPORT_DATA, 0);
	mem1.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_XRES);
	mem1.out16(VBE_DISPI_IOPORT_DATA, 640);
	mem1.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_YRES);
	mem1.out16(VBE_DISPI_IOPORT_DATA, 480);
	mem1.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_BPP);
	mem1.out16(VBE_DISPI_IOPORT_DATA, 32);
	mem1.out16(VBE_DISPI_IOPORT_INDEX, VBE_DISPI_INDEX_ENABLE);
	mem1.out16(VBE_DISPI_IOPORT_DATA, VBE_DISPI_ENABLED | VBE_DISPI_LFB_ENABLED);

	// Paint a colorful gradient band into SVGA LFB
	for (let y = 0; y < 32; y++) {
		for (let x = 0; x < 640; x++) {
			const px = ((0xFF << 24) | ((x & 0xFF) << 16) | ((y * 8) << 8) | 0x42) >>> 0;
			mem1.writePhys32((SVGA_LFB_BASE + (y * 640 + x) * 4) >>> 0, px);
		}
	}

	// Write distinctive data into VGA planes
	vm1.vga.planes[0][0] = 0xAA;
	vm1.vga.planes[1][4096] = 0x55;
	vm1.vga.planes[2][8192] = 0xCC;
	vm1.vga.planes[3][12288] = 0x33;

	// Write a dirty sector (LBA 5) through ATA PIO write command (0x30)
	mem1.out8(0x1F6, 0xE0); // LBA mode, drive 0
	mem1.out8(0x1F2, 1);    // sector count = 1
	mem1.out8(0x1F3, 5);    // LBA low = 5
	mem1.out8(0x1F4, 0);
	mem1.out8(0x1F5, 0);
	mem1.out8(0x1F7, 0x30); // WRITE SECTORS
	for (let w = 0; w < 256; w++) {
		mem1.out16(0x1F0, (0xBE00 + w) & 0xFFFF);
	}

	// Configure DMA ch 1 and NE2000 SRAM + registers
	mem1.out8(0x0A, 0x05); // mask ch 1
	mem1.out8(0x0C, 0x00); // clear flip-flop
	mem1.out8(0x02, 0x34); // addr lo
	mem1.out8(0x02, 0x12); // addr hi -> 0x1234
	mem1.out8(0x83, 0x05); // page 5
	vm1.nic.sram[0x123] = 0x9E;
	vm1.nic.imr = 0x1F;

	// Set up GDT at 0x10000: flat 32-bit code (0x08) and data (0x10)
	const gdtBase = 0x10000;
	writeGdtEntry(mem1, gdtBase, 0, 0, 0, 0, 0);
	writeGdtEntry(mem1, gdtBase, 1, 0, 0xFFFFF, 0x9A, 0xCF);
	writeGdtEntry(mem1, gdtBase, 2, 0, 0xFFFFF, 0x92, 0xCF);

	// Set up 2-level paging: PD at 0x20000, PT0 at 0x21000 (identity 0..4MiB), PT_HI at 0x22000 (0xC0000000 -> 0x100000)
	const pdBase = 0x20000;
	const pt0Base = 0x21000;
	const ptHiBase = 0x22000;
	mem1.writePhys32(pdBase + 0 * 4, pt0Base | 0x03);
	mem1.writePhys32(pdBase + 768 * 4, ptHiBase | 0x03); // 768 * 4MiB = 0xC0000000
	for (let i = 0; i < 1024; i++) {
		mem1.writePhys32(pt0Base + i * 4, (i * 4096) | 0x03);
	}
	mem1.writePhys32(ptHiBase + 0 * 4, 0x00100000 | 0x03);

	// 32-bit Protected Mode code at 0x30000:
	//   0x30000: ADD EAX, ECX                 (01 C8)
	//   0x30002: MOV [0xC0000000], EAX        (A3 00 00 00 C0)
	//   0x30007: DEC ECX                      (49)
	//   0x30008: JNZ -10 (0x30000)            (75 F6)
	//   0x3000A: HLT                          (F4)
	const pmCode = [0x01, 0xC8, 0xA3, 0x00, 0x00, 0x00, 0xC0, 0x49, 0x75, 0xF6, 0xF4];
	for (let i = 0; i < pmCode.length; i++) {
		mem1.writePhys8(0x30000 + i, pmCode[i]);
	}

	const cpu1 = vm1.cpu;
	cpu1.gdtr = { base: gdtBase, limit: 23 };
	cpu1.cr3 = pdBase;
	cpu1.cr0 = (CR0_ET | CR0_PE | CR0_PG) >>> 0;
	cpu1.sregs[SREG_CS] = 0x08;
	cpu1.segCache[SREG_CS] = {
		selector: 0x08, base: 0, limit: 0xFFFFFFFF, access: 0x9A, granularity: 0xCF,
		is32: true, dpl: 0, present: true, type: 0x0A,
	};
	for (const s of [SREG_DS, SREG_ES, SREG_SS]) {
		cpu1.sregs[s] = 0x10;
		cpu1.segCache[s] = {
			selector: 0x10, base: 0, limit: 0xFFFFFFFF, access: 0x92, granularity: 0xCF,
			is32: true, dpl: 0, present: true, type: 0x02,
		};
	}
	cpu1.regs[REG_EAX] = 0;
	cpu1.regs[REG_ECX] = 5000;
	cpu1.regs[REG_EBX] = 0x13572468;
	cpu1.regs[REG_EDX] = 0xCAFEBABE;
	cpu1.regs[REG_ESP] = 0x00090000;
	cpu1.eip = 0x30000;
	cpu1.eflags = 0x00000002; // IF=0 so timer IRQ doesn't interrupt synthetic PM test

	// Run partway through the 32-bit paged loop (triggers WASM JIT + TLB population)
	cpu1.run(4000);
	assert.equal(cpu1.pmode, true);
	assert.equal(cpu1.mmu.pagingActive, true);
	assert.ok(cpu1.regs[REG_ECX] > 0 && cpu1.regs[REG_ECX] < 5000);

	const snapRaw = vm1.saveState();
	const snapBr = zlib.brotliCompressSync(snapRaw, {
		params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
	});
	const decompressed = new Uint8Array(zlib.brotliDecompressSync(snapBr));

	// Restore into a fresh machine with a CLEAN unmodified disk image
	const cleanDiskBytes2 = new Uint8Array(64 * 512);
	cleanDiskBytes2[510] = 0x55;
	cleanDiskBytes2[511] = 0xAA;
	const vm2 = new VibeDosMachine({ memoryMb: 16, hdaBytes: cleanDiskBytes2 });
	vm2.restoreState(decompressed);

	// Verify CPU/MMU state
	assert.deepEqual(Array.from(vm2.cpu.regs), Array.from(vm1.cpu.regs));
	assert.equal(vm2.cpu.eip, vm1.cpu.eip);
	assert.equal(vm2.cpu.eflags, vm1.cpu.eflags);
	assert.equal(vm2.cpu.cr0, vm1.cpu.cr0);
	assert.equal(vm2.cpu.cr3, vm1.cpu.cr3);
	assert.equal(vm2.cpu.pmode, true);
	assert.equal(vm2.cpu.mmu.pagingActive, true);
	assert.deepEqual(vm2.cpu.gdtr, vm1.cpu.gdtr);

	// Verify SVGA framebuffer matches bit-for-bit
	const svga1 = vm1.renderFrame();
	const svga2 = vm2.renderFrame();
	assert.equal(svga2.width, 640);
	assert.equal(svga2.height, 480);
	assert.deepEqual(svga2.rgba, svga1.rgba);

	// Verify VGA planes match
	assert.equal(vm2.vga.planes[0][0], 0xAA);
	assert.equal(vm2.vga.planes[1][4096], 0x55);
	assert.equal(vm2.vga.planes[2][8192], 0xCC);
	assert.equal(vm2.vga.planes[3][12288], 0x33);

	// Verify DMA + NE2000 state
	assert.equal(vm2.dma.getChannel(1).baseAddr, 0x1234);
	assert.equal(vm2.dma.getChannel(1).page, 0x05);
	assert.equal(vm2.nic.sram[0x123], 0x9E);
	assert.equal(vm2.nic.imr, 0x1F);

	// Verify IDE dirty sector LBA 5 was restored onto vm2's clean disk
	const sector5 = vm2.ide.getDrive(0).readSectors(5, 1);
	assert.equal(sector5[0] | (sector5[1] << 8), 0xBE00);
	assert.equal(sector5[510] | (sector5[511] << 8), 0xBEFF);

	// Continue executing the 32-bit paged loop to HLT on both VMs and compare bit-for-bit
	vm1.cpu.run(50_000);
	vm2.cpu.run(50_000);
	assert.equal(vm1.cpu.halted, true);
	assert.equal(vm2.cpu.halted, true);
	assert.equal(vm2.cpu.regs[REG_ECX], 0);
	assert.equal(vm2.cpu.regs[REG_EAX], vm1.cpu.regs[REG_EAX]);
	assert.equal(vm2.memory.readPhys32(0x00100000), vm1.memory.readPhys32(0x00100000));
	assert.equal(vm2.memory.readPhys32(0x00100000), (5000 * 5001) / 2);
});

test('3. Snapshot serialization is deterministic and rejects corrupted headers', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const s1 = vm.saveState();
	const s2 = vm.saveState();
	assert.deepEqual(s1, s2);

	assert.throws(() => vm.restoreState(new Uint8Array([0, 1, 2, 3])), /truncated/i);
	const badMagic = new Uint8Array(s1);
	badMagic[0] = 0x00;
	assert.throws(() => vm.restoreState(badMagic), /bad magic/i);

	const smallVm = new VibeDosMachine({ memoryMb: 1 });
	assert.throws(() => smallVm.restoreState(s1), /RAM/i);
});
