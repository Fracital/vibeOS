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

const { VibeDosMachine, MemoryDosFs, parseNeHeader } = await import('./vibeDos.ts');
const { VBE_MODES } = await import('./bios.ts');
const {
	VibeDosWorkerRuntime,
	SharedControlBridge,
	createVibeDosBuffers,
	MAX_VIDEO_RGBA_BYTES,
	WORKER_STATE_EXITED,
} = await import('./worker.ts');

function asciiBytes(str) {
	const out = [];
	for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0xFF);
	return out;
}

function u16le(v) {
	return [v & 0xFF, (v >> 8) & 0xFF];
}

test('1. Real 16-bit .COM program executes INT 21h/09h and INT 21h/4Ch with exit code', () => {
	const vm = new VibeDosMachine();
	const fs = new MemoryDosFs();

	// .COM loaded at CS:0100h:
	//   MOV AH, 09h        (B4 09)
	//   MOV DX, 010Eh      (BA 0E 01)
	//   INT 21h            (CD 21)
	//   MOV AX, 4C2Ah      (B8 2A 4C) -> exit code 42
	//   INT 21h            (CD 21)
	// 010Eh: "Hello from vibeDOS!\r\n$"
	const msg = 'Hello from vibeDOS!\r\n$';
	const code = [
		0xB4, 0x09,
		0xBA, 0x0C, 0x01,
		0xCD, 0x21,
		0xB8, 0x2A, 0x4C,
		0xCD, 0x21,
		...asciiBytes(msg),
	];
	fs.writeFile('HELLO.COM', new Uint8Array(code));
	vm.mountDrive('C', fs);

	const loaded = vm.runProgram('C:\\HELLO.COM');
	assert.equal(loaded.ok, true);

	const res = vm.runUntilExit(100_000);
	assert.equal(res.terminated, true);
	assert.equal(res.exitCode, 42);
	assert.equal(vm.getConsoleOutput(), 'Hello from vibeDOS!\r\n');

	// Verify text VRAM at 0xB8000 contains 'H'
	assert.equal(vm.memory.ram[0xB8000], 'H'.charCodeAt(0));

	// Verify 720x400 RGBA text rendering (9-dot IBM VGA Mode 3) has non-zero glyph pixels
	const frame = vm.getVideoFrame();
	assert.equal(frame.width, 720);
	assert.equal(frame.height, 400);
	let nonBlack = 0;
	for (let i = 0; i < frame.rgba.length; i += 4) {
		if (frame.rgba[i] > 0 || frame.rgba[i + 1] > 0 || frame.rgba[i + 2] > 0) nonBlack++;
	}
	assert.ok(nonBlack > 100, 'Expected rendered text glyph pixels in 640x400 framebuffer');
});

test('2. Real 16-bit MZ .EXE with relocation table tests file I/O, FindFirst/FindNext, and MCB alloc/resize/free', () => {
	const vm = new VibeDosMachine();
	const fs = new MemoryDosFs();

	// Build a real MZ .EXE with 2 paragraphs of header (32 bytes) and 1 relocation entry.
	// Load module layout (at loadSeg:0000):
	//   Paragraph 0..15 (0x0000..0x00FF): Code segment (CS = loadSeg + 0)
	//   Paragraph 16    (0x0100..0x01FF): Data segment (DS = loadSeg + 0x10)
	//     0x0000: "C:\\TEST.TXT\0" (12 bytes)
	//     0x0010: "VIBE16" (6 bytes)
	//     0x0020: "C:\\*.TXT\0" (9 bytes)
	//     0x0030: readback buffer (16 bytes)
	//     0x0040: saved handle (word)
	//     0x0042: saved MCB seg (word)
	//     0x0044: saved PSP seg (word)
	//
	// Relocation entry #0 points to CS:0001 (the immediate word of `MOV AX, 0x0010`),
	// so DOS adds `loadSeg` to 0x0010 -> AX = loadSeg + 0x10!

	const code = [];
	const emit = (...bytes) => code.push(...bytes);

	// 0000: MOV AX, 0x0010 (relocated to loadSeg + 0x10)
	emit(0xB8, ...u16le(0x0010));
	// Save initial PSP (ES) before changing DS
	// MOV DX, ES
	emit(0x8C, 0xC2);
	// MOV DS, AX
	emit(0x8E, 0xD8);
	// MOV [0044h], DX  (save PSP)
	emit(0x89, 0x16, ...u16le(0x0044));

	// 1) Shrink program MCB to 0x0080 paragraphs: INT 21h/4Ah (ES=PSP, BX=0x0080)
	emit(0xBB, ...u16le(0x0080));
	emit(0xB4, 0x4A);
	emit(0xCD, 0x21);
	emit(0x72, 0x60); // JC fail (placeholder patched below)
	const jc1 = code.length - 1;

	// 2) Allocate 16 paragraphs: INT 21h/48h (BX=0x0010)
	emit(0xBB, ...u16le(0x0010));
	emit(0xB4, 0x48);
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc2 = code.length - 1;
	// MOV [0042h], AX
	emit(0xA3, ...u16le(0x0042));

	// 3) Resize allocated MCB to 32 paragraphs: INT 21h/4Ah (ES=AX, BX=0x0020)
	emit(0x8E, 0xC0); // MOV ES, AX
	emit(0xBB, ...u16le(0x0020));
	emit(0xB4, 0x4A);
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc3 = code.length - 1;

	// 4) Free allocated MCB: INT 21h/49h (ES=block)
	emit(0xB4, 0x49);
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc4 = code.length - 1;

	// 5) Create C:\TEST.TXT: INT 21h/3Ch (DS:DX=0000h, CX=0)
	emit(0xBA, ...u16le(0x0000));
	emit(0xB9, ...u16le(0x0000));
	emit(0xB4, 0x3C);
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc5 = code.length - 1;
	emit(0xA3, ...u16le(0x0040)); // save handle
	emit(0x89, 0xC3); // MOV BX, AX

	// 6) Write "VIBE16" (6 bytes): INT 21h/40h
	emit(0xBA, ...u16le(0x0010));
	emit(0xB9, ...u16le(0x0006));
	emit(0xB4, 0x40);
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc6 = code.length - 1;

	// 7) Close handle: INT 21h/3Eh
	emit(0xB4, 0x3E);
	emit(0xCD, 0x21);

	// 8) Open C:\TEST.TXT read-only: INT 21h/3Dh (AL=0)
	emit(0xBA, ...u16le(0x0000));
	emit(0xB8, ...u16le(0x3D00));
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc7 = code.length - 1;
	emit(0x89, 0xC3); // MOV BX, AX

	// 9) Read 6 bytes into DS:0030h: INT 21h/3Fh
	emit(0xBA, ...u16le(0x0030));
	emit(0xB9, ...u16le(0x0006));
	emit(0xB4, 0x3F);
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc8 = code.length - 1;

	// 10) Close handle
	emit(0xB4, 0x3E);
	emit(0xCD, 0x21);

	// 11) FindFirst C:\*.TXT: INT 21h/4Eh (DS:DX=0020h, CX=0x0020)
	emit(0xBA, ...u16le(0x0020));
	emit(0xB9, ...u16le(0x0020));
	emit(0xB4, 0x4E);
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc9 = code.length - 1;

	// 12) Delete C:\TEST.TXT: INT 21h/41h (DS:DX=0000h)
	emit(0xBA, ...u16le(0x0000));
	emit(0xB4, 0x41);
	emit(0xCD, 0x21);
	emit(0x72, 0x00);
	const jc10 = code.length - 1;

	// Success exit: INT 21h/4Ch (AL=0)
	emit(0xB8, ...u16le(0x4C00));
	emit(0xCD, 0x21);

	// Fail exit: INT 21h/4Ch (AL=0xFF)
	const failOff = code.length;
	emit(0xB8, ...u16le(0x4CFF));
	emit(0xCD, 0x21);

	for (const jcPos of [jc1, jc2, jc3, jc4, jc5, jc6, jc7, jc8, jc9, jc10]) {
		code[jcPos] = (failOff - (jcPos + 1)) & 0xFF;
	}

	assert.ok(code.length < 0x100, 'Code fits in first 256 bytes');

	// Assemble load module (512 bytes: 0x100 code + 0x100 data)
	const loadModule = new Uint8Array(512);
	loadModule.set(code, 0);
	loadModule.set(asciiBytes('C:\\TEST.TXT\0'), 0x100 + 0x00);
	loadModule.set(asciiBytes('VIBE16'), 0x100 + 0x10);
	loadModule.set(asciiBytes('C:\\*.TXT\0'), 0x100 + 0x20);

	// Build 32-byte MZ header (headerParas = 2) + 1 relocation entry at offset 28
	const totalBytes = 32 + loadModule.length;
	const exe = new Uint8Array(totalBytes);
	const dv = new DataView(exe.buffer);
	dv.setUint16(0, 0x5A4D, true); // 'MZ'
	dv.setUint16(2, totalBytes % 512, true);
	dv.setUint16(4, Math.ceil(totalBytes / 512), true);
	dv.setUint16(6, 1, true);      // 1 relocation entry
	dv.setUint16(8, 2, true);      // header = 2 paragraphs (32 bytes)
	dv.setUint16(10, 0x0020, true); // minAlloc
	dv.setUint16(12, 0xFFFF, true); // maxAlloc
	dv.setUint16(14, 0x0020, true); // initSs
	dv.setUint16(16, 0x0200, true); // initSp
	dv.setUint16(20, 0x0000, true); // initIp
	dv.setUint16(22, 0x0000, true); // initCs
	dv.setUint16(24, 28, true);     // relocTableOffset
	// Relocation #0: offset = 0x0001, seg = 0x0000
	dv.setUint16(28, 0x0001, true);
	dv.setUint16(30, 0x0000, true);
	exe.set(loadModule, 32);

	fs.writeFile('FILETEST.EXE', exe);
	vm.mountDrive('C', fs);

	const loaded = vm.runProgram('C:\\FILETEST.EXE');
	assert.equal(loaded.ok, true);

	const res = vm.runUntilExit(200_000);
	assert.equal(res.terminated, true);
	assert.equal(res.exitCode, 0, 'Expected MZ EXE to exit with code 0');

	// Verify read-back buffer at dataSeg:0030 contains "VIBE16"
	const dataSeg = (loaded.pspSeg + 0x10 + 0x10) & 0xFFFF;
	const readBack = String.fromCharCode(...vm.memory.readBlock(dataSeg, 0x0030, 6));
	assert.equal(readBack, 'VIBE16');

	// Verify FindFirst wrote "TEST.TXT" into DTA at PSP:0080 + 0x1E
	const dtaName = vm.memory.readAsciiZ(loaded.pspSeg, 0x0080 + 0x1E, 13);
	assert.equal(dtaName, 'TEST.TXT');

	// Verify file was deleted from C:
	assert.equal(fs.stat('TEST.TXT'), null);
});

test('3. Real 16-bit boot sector (0xAA55) loads sector 2 via INT 13h, renders VGA 13h/CGA 06h/EGA 12h, and reads INT 33h mouse', () => {
	const vm = new VibeDosMachine();
	const floppy = new Uint8Array(1474560); // 1.44 MB floppy image

	// Sector 1 (boot sector at 0000:7C00):
	//   MOV AX, 0201h   (AH=02h read sectors, AL=1 sector)
	//   MOV CX, 0002h   (CH=cyl 0, CL=sector 2)
	//   MOV DH, 00h     (head 0; DL already set by BIOS to boot drive 0x00)
	//   MOV BX, 7E00h   (ES:BX = 0000:7E00)
	//   INT 13h
	//   JMP 0000:7E00
	const bootSector = [
		0xB8, 0x01, 0x02,
		0xB9, 0x02, 0x00,
		0xB6, 0x00,
		0xBB, 0x00, 0x7E,
		0xCD, 0x13,
		0xEA, 0x00, 0x7E, 0x00, 0x00,
	];
	floppy.set(bootSector, 0);
	floppy[510] = 0x55;
	floppy[511] = 0xAA;

	// Sector 2 (at 0000:7E00):
	//   1) Set VGA Mode 13h (320x200x256): INT 10h/00h AL=13h
	//   2) Plot pixel (10, 20) color 14 (Yellow) via INT 10h/0Ch
	//   3) Write pixel (11, 20) color 12 (Light Red) directly to A000:(20*320+11) = A000:190Bh
	//   4) Query INT 33h/03h mouse state and store BX, CX, DX at 0000:0500..0505
	//   5) HLT
	const stage2 = [
		// MOV AX, 0013h; INT 10h
		0xB8, 0x13, 0x00,
		0xCD, 0x10,
		// MOV AX, 0C0Eh; MOV BH, 0; MOV CX, 10; MOV DX, 20; INT 10h
		0xB8, 0x0E, 0x0C,
		0xB7, 0x00,
		0xB9, ...u16le(10),
		0xBA, ...u16le(20),
		0xCD, 0x10,
		// MOV AX, A000h; MOV ES, AX; MOV BYTE PTR ES:[190Bh], 0Ch
		0xB8, ...u16le(0xA000),
		0x8E, 0xC0,
		0x26, 0xC6, 0x06, ...u16le(20 * 320 + 11), 0x0C,
		// MOV AX, 0003h; INT 33h
		0xB8, 0x03, 0x00,
		0xCD, 0x33,
		// Store BX, CX, DX at DS:0500h, 0502h, 0504h
		0x89, 0x1E, ...u16le(0x0500),
		0x89, 0x0E, ...u16le(0x0502),
		0x89, 0x16, ...u16le(0x0504),
		// HLT
		0xF4,
	];
	floppy.set(stage2, 512);

	assert.equal(vm.bootDiskImage(floppy, 0x00), true);
	// Inject mouse state before stage 2 queries INT 33h/03h
	vm.injectMouse(123, 77, 1);

	const res = vm.runUntilExit(50_000);
	assert.equal(res.halted, true);

	// Verify mouse state read by guest CPU via INT 33h/03h
	assert.equal(vm.memory.read16(0x0500), 1);   // buttons
	assert.equal(vm.memory.read16(0x0502), 123); // x
	assert.equal(vm.memory.read16(0x0504), 77);  // y

	// Verify Mode 13h RGBA framebuffer output
	const frame13 = vm.getVideoFrame();
	assert.equal(frame13.width, 320);
	assert.equal(frame13.height, 200);
	const offYellow = (20 * 320 + 10) * 4;
	assert.deepEqual(
		[frame13.rgba[offYellow], frame13.rgba[offYellow + 1], frame13.rgba[offYellow + 2], frame13.rgba[offYellow + 3]],
		[255, 255, 85, 255],
	);
	const offRed = (20 * 320 + 11) * 4;
	assert.deepEqual(
		[frame13.rgba[offRed], frame13.rgba[offRed + 1], frame13.rgba[offRed + 2], frame13.rgba[offRed + 3]],
		[255, 85, 85, 255],
	);

	// Verify Mode 06h (Windows 1.0 640x200 2-color CGA)
	vm.vga.setMode(0x06);
	vm.vga.plotPixel(5, 3, 1); // odd scanline -> bank 0x2000
	const frame06 = vm.getVideoFrame();
	assert.equal(frame06.width, 640);
	assert.equal(frame06.height, 200);
	const offCga = (3 * 640 + 5) * 4;
	assert.deepEqual(
		[frame06.rgba[offCga], frame06.rgba[offCga + 1], frame06.rgba[offCga + 2], frame06.rgba[offCga + 3]],
		[255, 255, 255, 255],
	);

	// Verify Mode 12h (Windows 1.0/3.0 640x480 16-color planar VGA) via hardware ports + planar write
	vm.vga.setMode(0x12);
	// Enable plane 1 (Green) + plane 2 (Red) -> color 6 (Brown: 0xAA, 0x55, 0x00)
	vm.memory.out8(0x3C4, 0x02);
	vm.memory.out8(0x3C5, 0x06);
	vm.memory.write8(0xA0000, 0x80); // pixel (0, 0)
	const frame12 = vm.getVideoFrame();
	assert.equal(frame12.width, 640);
	assert.equal(frame12.height, 480);
	assert.deepEqual(
		[frame12.rgba[0], frame12.rgba[1], frame12.rgba[2], frame12.rgba[3]],
		[0xAA, 0x55, 0x00, 255],
	);
});

test('4. Real INT 21h/35h + 25h interrupt hooking and chaining back to DOSBox callback stub', () => {
	const vm = new VibeDosMachine();
	const fs = new MemoryDosFs();

	// .COM at CS:0100h:
	//   1) INT 21h/35h AL=21h -> save ES:BX to [old_vec]
	//   2) INT 21h/25h AL=21h DS:DX=hook_isr
	//   3) Call INT 21h/09h twice with "OK!"
	//   4) Restore old INT 21h vector via INT 21h/25h
	//   5) Exit with AL = [hook_count] (should be 2!)
	//
	// hook_isr:
	//   CMP AH, 09h
	//   JNE chain
	//   INC BYTE PTR CS:[hook_count]
	// chain:
	//   JMP FAR CS:[old_vec]
	const code = [];
	const emit = (...b) => code.push(...b);

	// 0100: MOV AX, 3521h; INT 21h
	emit(0xB8, 0x21, 0x35);
	emit(0xCD, 0x21);
	// Save BX -> [old_vec], ES -> [old_vec+2] (patched once offsets known)
	emit(0x89, 0x1E); const pOldOff1 = code.length; emit(0, 0);
	emit(0x8C, 0x06); const pOldSeg1 = code.length; emit(0, 0);

	// Install hook: MOV AX, 2521h; MOV DX, hook_isr; INT 21h
	emit(0xB8, 0x21, 0x25);
	emit(0xBA); const pHookAddr = code.length; emit(0, 0);
	emit(0xCD, 0x21);

	// Call INT 21h/09h twice
	emit(0xB4, 0x09);
	emit(0xBA); const pMsg1 = code.length; emit(0, 0);
	emit(0xCD, 0x21);
	emit(0xB4, 0x09);
	emit(0xBA); const pMsg2 = code.length; emit(0, 0);
	emit(0xCD, 0x21);

	// Restore original INT 21h vector: PUSH DS; LDS DX, [old_vec]; MOV AX, 2521h; INT 21h; POP DS
	emit(0x1E);
	emit(0xC5, 0x16); const pOldRestore = code.length; emit(0, 0);
	emit(0xB8, 0x21, 0x25);
	emit(0xCD, 0x21);
	emit(0x1F);

	// Exit with AL = [hook_count]
	emit(0xA0); const pCountExit = code.length; emit(0, 0);
	emit(0xB4, 0x4C);
	emit(0xCD, 0x21);

	// hook_isr:
	const hookOff = 0x0100 + code.length;
	emit(0x80, 0xFC, 0x09); // CMP AH, 09h
	emit(0x75, 0x05);       // JNE +5 (skip CS: INC BYTE PTR [hook_count])
	emit(0x2E, 0xFE, 0x06); const pCountInc = code.length; emit(0, 0);
	// JMP FAR CS:[old_vec] (2E FF 2E <off>)
	emit(0x2E, 0xFF, 0x2E); const pOldJmp = code.length; emit(0, 0);

	// Data area
	const oldVecOff = 0x0100 + code.length;
	emit(0, 0, 0, 0);
	const countOff = 0x0100 + code.length;
	emit(0);
	const msgOff = 0x0100 + code.length;
	emit(...asciiBytes('CHAIN!$'));

	// Patch offsets
	const patch16 = (pos, val) => {
		code[pos] = val & 0xFF;
		code[pos + 1] = (val >> 8) & 0xFF;
	};
	patch16(pOldOff1, oldVecOff);
	patch16(pOldSeg1, oldVecOff + 2);
	patch16(pHookAddr, hookOff);
	patch16(pMsg1, msgOff);
	patch16(pMsg2, msgOff);
	patch16(pOldRestore, oldVecOff);
	patch16(pCountExit, countOff);
	patch16(pCountInc, countOff);
	patch16(pOldJmp, oldVecOff);

	fs.writeFile('HOOK.COM', new Uint8Array(code));
	vm.mountDrive('C', fs);

	assert.equal(vm.runProgram('C:\\HOOK.COM').ok, true);
	const res = vm.runUntilExit(100_000);
	assert.equal(res.terminated, true);
	assert.equal(res.exitCode, 2, 'Expected hooked INT 21h/09h count to be 2');
	assert.equal(vm.getConsoleOutput(), 'CHAIN!CHAIN!');
});

test('5. Win16 NE header parser and SharedArrayBuffer/Atomics worker bridge', () => {
	// Construct a minimal valid Win16 NE header embedded after MZ header
	const neImg = new Uint8Array(256);
	const dv = new DataView(neImg.buffer);
	dv.setUint16(0, 0x5A4D, true);  // 'MZ'
	dv.setUint32(60, 0x40, true);   // e_lfanew = 0x40
	const base = 0x40;
	dv.setUint16(base, 0x454E, true); // 'NE'
	neImg[base + 2] = 4;              // linker v4.0
	dv.setUint16(base + 0x10, 0x0800, true); // heapSize
	dv.setUint16(base + 0x12, 0x1000, true); // stackSize
	dv.setUint16(base + 0x14, 0x0010, true); // initIp
	dv.setUint16(base + 0x16, 0x0001, true); // initCs
	dv.setUint16(base + 0x1C, 1, true);      // 1 segment
	dv.setUint16(base + 0x22, 0x40, true);   // segTableOffset
	dv.setUint16(base + 0x26, 0x48, true);   // resNameTableOffset
	neImg[base + 0x36] = 0x02;               // targetOs = Windows
	// Segment #1 entry at base + 0x40
	dv.setUint16(base + 0x40, 0x0002, true);
	dv.setUint16(base + 0x42, 0x0400, true);
	dv.setUint16(base + 0x44, 0x0000, true);
	dv.setUint16(base + 0x46, 0x0400, true);
	// Resident module name at base + 0x48: "KERNEL"
	neImg[base + 0x48] = 6;
	neImg.set(asciiBytes('KERNEL'), base + 0x49);

	const ne = parseNeHeader(neImg);
	assert.ok(ne);
	assert.equal(ne.moduleName, 'KERNEL');
	assert.equal(ne.targetOs, 0x02);
	assert.equal(ne.segments.length, 1);
	assert.equal(ne.initCs, 1);
	assert.equal(ne.initIp, 0x10);

	// Test SharedArrayBuffer + Atomics worker bridge
	const bufs = createVibeDosBuffers(true);
	assert.equal(bufs.isShared, typeof SharedArrayBuffer !== 'undefined');
	const bridge = new SharedControlBridge(bufs.controlBuffer, bufs.videoBuffer);
	const events = [];
	const worker = new VibeDosWorkerRuntime((ev) => events.push(ev));

	worker.handleCommand({
		type: 'init',
		ramBuffer: bufs.ramBuffer,
		controlBuffer: bufs.controlBuffer,
		videoBuffer: bufs.videoBuffer,
	});
	assert.equal(events[0].type, 'ready');
	assert.equal(events[0].isShared, bufs.isShared);

	// Mount a tiny .COM that exits with code 7
	worker.handleCommand({
		type: 'mountFiles',
		drive: 'C',
		files: [{ path: 'EXIT7.COM', data: new Uint8Array([0xB8, 0x07, 0x4C, 0xCD, 0x21]) }],
	});
	worker.handleCommand({ type: 'runProgram', path: 'C:\\EXIT7.COM' });
	worker.handleCommand({ type: 'step', cycles: 1000 });

	const state = bridge.getState();
	assert.equal(state.state, WORKER_STATE_EXITED);
	assert.equal(state.exitCode, 7);
	const meta = bridge.readFrameMeta();
	assert.equal(meta.seq, 1);
	assert.equal(meta.width, 720);
	assert.equal(meta.height, 400);
});

test('10. VBE 2.0 advertises 1080p & widescreen modes with 16 MiB VRAM and switches to 1920x1080x32', () => {
	const requiredModes = [
		[1280, 720, 16],
		[1280, 720, 32],
		[1280, 800, 16],
		[1280, 800, 32],
		[1280, 1024, 16],
		[1280, 1024, 32],
		[1366, 768, 16],
		[1366, 768, 32],
		[1440, 900, 16],
		[1440, 900, 32],
		[1600, 900, 16],
		[1600, 900, 32],
		[1680, 1050, 16],
		[1680, 1050, 32],
		[1920, 1080, 16],
		[1920, 1080, 32],
		[2560, 1440, 32],
	];
	for (const [w, h, bpp] of requiredModes) {
		const found = VBE_MODES.find((m) => m.width === w && m.height === h && m.bpp === bpp);
		assert.ok(found, `Expected VBE_MODES to include ${w}x${h}x${bpp}`);
	}

	assert.ok(MAX_VIDEO_RGBA_BYTES >= 2560 * 1440 * 4, 'MAX_VIDEO_RGBA_BYTES must fit 2560x1440x32');

	const mode1080 = VBE_MODES.find((m) => m.width === 1920 && m.height === 1080 && m.bpp === 32);
	assert.ok(mode1080);

	const vm = new VibeDosMachine();
	const fs = new MemoryDosFs();

	// Real-mode .COM that queries VBE controller info (4F00h -> ES:0400h),
	// queries 1920x1080x32 mode info (4F01h -> ES:0600h), and activates 1920x1080x32 LFB (4F02h).
	const code = [
		// AX=4F00h, DI=0400h, INT 10h
		0xB8, ...u16le(0x4F00),
		0xBF, ...u16le(0x0400),
		0xCD, 0x10,
		// AX=4F01h, CX=mode1080, DI=0600h, INT 10h
		0xB8, ...u16le(0x4F01),
		0xB9, ...u16le(mode1080.mode),
		0xBF, ...u16le(0x0600),
		0xCD, 0x10,
		// AX=4F02h, BX=mode1080 | 0x4000 (LFB), INT 10h
		0xB8, ...u16le(0x4F02),
		0xBB, ...u16le(mode1080.mode | 0x4000),
		0xCD, 0x10,
		// Exit 0
		0xB8, ...u16le(0x4C00),
		0xCD, 0x21,
	];
	fs.writeFile('VBE1080.COM', new Uint8Array(code));
	vm.mountDrive('C', fs);

	const loaded = vm.runProgram('C:\\VBE1080.COM');
	assert.equal(loaded.ok, true);
	const res = vm.runUntilExit(100_000);
	assert.equal(res.terminated, true);
	assert.equal(res.exitCode, 0);

	const esBase = vm.cpu.segCache[0].base;
	const ctrlOff = esBase + 0x0400;
	const totalMem64k = vm.memory.read16(ctrlOff + 0x12);
	assert.equal(totalMem64k, 256, 'VBE TotalMemory must report 16 MiB (256 x 64 KiB blocks)');

	// Verify VideoModePtr ROM list contains mode1080.mode
	const modeListPtr = vm.memory.read32(ctrlOff + 0x0E);
	const listPhys = (((modeListPtr >>> 16) & 0xFFFF) << 4) + (modeListPtr & 0xFFFF);
	const romModes = [];
	for (let i = 0; i < 64; i++) {
		const m = vm.memory.read16(listPhys + i * 2);
		if (m === 0xFFFF) break;
		romModes.push(m);
	}
	assert.ok(romModes.includes(mode1080.mode), 'ROM VideoModePtr list must contain 1920x1080x32');

	// Verify VBE ModeInfoBlock for 1920x1080x32
	const infoOff = esBase + 0x0600;
	assert.equal(vm.memory.read16(infoOff + 0x10), 1920 * 4);
	assert.equal(vm.memory.read16(infoOff + 0x12), 1920);
	assert.equal(vm.memory.read16(infoOff + 0x14), 1080);
	assert.equal(vm.memory.read8(infoOff + 0x19), 32);
	assert.equal(vm.memory.read32(infoOff + 0x28) >>> 0, vm.svga.lfbBase >>> 0);

	// Verify BochsSvga switched to 1920x1080x32 LFB and renders a full 1920x1080 frame cleanly
	const mode = vm.svga.getMode();
	assert.equal(mode.enabled, true);
	assert.equal(mode.lfbEnabled, true);
	assert.equal(mode.width, 1920);
	assert.equal(mode.height, 1080);
	assert.equal(mode.bpp, 32);

	// Write a bright pixel in LFB and verify render output
	vm.svga.write32(0, 0x00112233);
	const frame = vm.getVideoFrame();
	assert.equal(frame.width, 1920);
	assert.equal(frame.height, 1080);
	assert.equal(frame.rgba.length, 1920 * 1080 * 4);
	assert.equal(frame.rgba[0], 0x11);
	assert.equal(frame.rgba[1], 0x22);
	assert.equal(frame.rgba[2], 0x33);
	assert.equal(frame.rgba[3], 0xFF);
});
