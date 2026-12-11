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

const { VibeDosMachine } = await import('./vibeDos.ts');
const { bootNtKernelDirect, KPCR_VA, KSEG0_BASE } = await import('./ntDirectBoot.ts');

// Build a minimal valid PE32 image with 1 section (.text at RVA 0x1000, file offset 0x200).
function buildMinimalPe32({
	imageBase = 0x00400000,
	entryRva = 0x1000,
	sectionBytes,
	exportDir = { rva: 0, size: 0 },
	importDir = { rva: 0, size: 0 },
	relocDir = { rva: 0, size: 0 },
}) {
	const fileSize = 0x200 + Math.max(0x200, Math.ceil(sectionBytes.length / 0x200) * 0x200);
	const sizeOfImage = 0x1000 + Math.max(0x1000, Math.ceil(sectionBytes.length / 0x1000) * 0x1000);
	const buf = new Uint8Array(fileSize);
	const v = new DataView(buf.buffer);

	// DOS header
	v.setUint16(0, 0x5a4d, true); // MZ
	v.setUint32(0x3c, 0x80, true); // e_lfanew

	// PE header at 0x80
	const pe = 0x80;
	v.setUint32(pe, 0x00004550, true); // PE\0\0
	v.setUint16(pe + 4, 0x014c, true); // IMAGE_FILE_MACHINE_I386
	v.setUint16(pe + 6, 1, true); // NumberOfSections
	v.setUint16(pe + 20, 224, true); // SizeOfOptionalHeader
	v.setUint16(pe + 22, 0x0102, true); // EXECUTABLE_IMAGE | 32BIT_MACHINE

	// Optional header at pe + 24 (0x98)
	const opt = pe + 24;
	v.setUint16(opt, 0x010b, true); // PE32
	v.setUint32(opt + 16, entryRva, true); // AddressOfEntryPoint
	v.setUint32(opt + 28, imageBase >>> 0, true); // ImageBase
	v.setUint32(opt + 32, 0x1000, true); // SectionAlignment
	v.setUint32(opt + 36, 0x200, true); // FileAlignment
	v.setUint32(opt + 56, sizeOfImage, true); // SizeOfImage
	v.setUint32(opt + 60, 0x200, true); // SizeOfHeaders
	v.setUint16(opt + 68, 1, true); // IMAGE_SUBSYSTEM_NATIVE
	v.setUint32(opt + 92, 16, true); // NumberOfRvaAndSizes

	// Data directories (opt + 96)
	v.setUint32(opt + 96 + 0, exportDir.rva, true);
	v.setUint32(opt + 96 + 4, exportDir.size, true);
	v.setUint32(opt + 96 + 8, importDir.rva, true);
	v.setUint32(opt + 96 + 12, importDir.size, true);
	v.setUint32(opt + 96 + 40, relocDir.rva, true);
	v.setUint32(opt + 96 + 44, relocDir.size, true);

	// Section header (.text) at opt + 224
	const sec = opt + 224;
	const name = '.text';
	for (let i = 0; i < name.length; i++) buf[sec + i] = name.charCodeAt(i);
	v.setUint32(sec + 8, sectionBytes.length, true); // VirtualSize
	v.setUint32(sec + 12, 0x1000, true); // VirtualAddress
	v.setUint32(sec + 16, Math.ceil(sectionBytes.length / 0x200) * 0x200, true); // SizeOfRawData
	v.setUint32(sec + 20, 0x200, true); // PointerToRawData
	v.setUint32(sec + 36, 0xe0000020, true); // CODE | R | W | X

	buf.set(sectionBytes, 0x200);
	return buf;
}

test('NtDirectBootLoader maps PE32 kernel + HAL, resolves imports/relocs, sets up KSEG0 paging + KPCR + LPB, and executes KiSystemStartup', () => {
	// Build synthetic hal.dll exporting HalGetMagic() -> mov eax, 0x13370000; ret
	const halSec = new Uint8Array(0x200);
	const hv = new DataView(halSec.buffer);
	// Code at RVA 0x1000: B8 00 00 37 13 C3
	halSec.set([0xb8, 0x00, 0x00, 0x37, 0x13, 0xc3], 0x00);
	// Export dir at RVA 0x1040 (offset 0x40)
	hv.setUint32(0x40 + 16, 1, true); // OrdinalBase = 1
	hv.setUint32(0x40 + 20, 1, true); // NumberOfFunctions = 1
	hv.setUint32(0x40 + 24, 1, true); // NumberOfNames = 1
	hv.setUint32(0x40 + 28, 0x1080, true); // AddressOfFunctions
	hv.setUint32(0x40 + 32, 0x1084, true); // AddressOfNames
	hv.setUint32(0x40 + 36, 0x1088, true); // AddressOfNameOrdinals
	hv.setUint32(0x80, 0x1000, true); // func[0] = RVA 0x1000
	hv.setUint32(0x84, 0x1090, true); // name[0] = RVA 0x1090
	hv.setUint16(0x88, 0, true); // ord[0] = 0
	const fnName = 'HalGetMagic\0';
	for (let i = 0; i < fnName.length; i++) halSec[0x90 + i] = fnName.charCodeAt(i);
	const halPe = buildMinimalPe32({
		imageBase: 0x80010000,
		entryRva: 0x1000,
		sectionBytes: halSec,
		exportDir: { rva: 0x1040, size: 0x80 },
	});

	// Build synthetic ntoskrnl.exe importing hal.dll!HalGetMagic at IAT RVA 0x1080.
	// KiSystemStartup at RVA 0x1000:
	//   mov ebx, [esp+4]       ; 8B 5C 24 04 -> PLOADER_PARAMETER_BLOCK
	//   mov ecx, [ebx+0x58]    ; 8B 4B 58    -> Extension
	//   mov edx, [ecx+4]       ; 8B 51 04    -> MajorVersion (5)
	//   shl edx, 8             ; C1 E2 08
	//   or  edx, [ecx+8]       ; 0B 51 08    -> (5<<8)|1 = 0x0501
	//   mov esi, fs:[0x1c]     ; 64 8B 35 1C 00 00 00 -> KPCR_VA (0xFFDFF000)
	//   call dword ptr [0x00401080] ; FF 15 80 10 40 00 (relocated!) -> eax = 0x13370000
	//   or  eax, edx           ; 09 D0       -> eax = 0x13370501
	//   hlt                    ; F4
	const krnlSec = new Uint8Array(0x200);
	const kv = new DataView(krnlSec.buffer);
	const code = [
		0x8b, 0x5c, 0x24, 0x04,
		0x8b, 0x4b, 0x58,
		0x8b, 0x51, 0x04,
		0xc1, 0xe2, 0x08,
		0x0b, 0x51, 0x08,
		0x64, 0x8b, 0x35, 0x1c, 0x00, 0x00, 0x00,
		0xff, 0x15, 0x80, 0x10, 0x40, 0x00,
		0x09, 0xd0,
		0xf4,
	];
	krnlSec.set(code, 0x00);

	// Import directory at RVA 0x1040 (offset 0x40)
	kv.setUint32(0x40 + 0, 0x1070, true); // OriginalFirstThunk
	kv.setUint32(0x40 + 12, 0x1090, true); // Name ("hal.dll")
	kv.setUint32(0x40 + 16, 0x1080, true); // FirstThunk (IAT)
	kv.setUint32(0x70, 0x10a0, true); // ILT[0] -> hint/name at RVA 0x10a0
	const dllName = 'hal.dll\0';
	for (let i = 0; i < dllName.length; i++) krnlSec[0x90 + i] = dllName.charCodeAt(i);
	kv.setUint16(0xa0, 0, true); // hint
	for (let i = 0; i < fnName.length; i++) krnlSec[0xa2 + i] = fnName.charCodeAt(i);

	// Base relocation at RVA 0x10c0 (offset 0xc0): relocate dword at RVA 0x1000 + 25 (call [iat])
	kv.setUint32(0xc0, 0x1000, true); // PageRVA
	kv.setUint32(0xc4, 12, true); // BlockSize
	kv.setUint16(0xc8, (3 << 12) | 25, true); // HIGHLOW at offset 25
	kv.setUint16(0xca, 0, true); // padding

	const krnlPe = buildMinimalPe32({
		imageBase: 0x00400000,
		entryRva: 0x1000,
		sectionBytes: krnlSec,
		importDir: { rva: 0x1040, size: 40 },
		relocDir: { rva: 0x10c0, size: 12 },
	});

	const machine = new VibeDosMachine({ ramBytes: 16 * 1024 * 1024 });
	const res = bootNtKernelDirect(machine, {
		majorVersion: 5,
		minorVersion: 1,
		kernel: { name: 'ntoskrnl.exe', fullDllPath: '\\WINDOWS\\system32\\ntoskrnl.exe', bytes: krnlPe },
		hal: { name: 'hal.dll', fullDllPath: '\\WINDOWS\\system32\\hal.dll', bytes: halPe },
	});

	assert.ok(res.entryPointVa >= KSEG0_BASE, 'kernel mapped in KSEG0');
	assert.equal(res.modules.length, 2);
	assert.ok(res.elapsedMs < 200, `direct boot preload should be fast, got ${res.elapsedMs}ms`);

	const step = machine.stepFrame(100);
	assert.equal(step.halted, true, 'synthetic KiSystemStartup should reach HLT');
	assert.equal(machine.cpu.eax >>> 0, 0x13370501, 'EAX combines HAL export + LPB NT 5.1 version');
	assert.equal(machine.cpu.esi >>> 0, KPCR_VA, 'FS:[0x1C] resolves KPCR_VA through paging');
});

// Build a minimal valid PE32+ (x86-64) image with 1 section (.text at RVA 0x1000, file offset 0x200).
function buildMinimalPe64({
	imageBase = 0xfffff80000000000n,
	entryRva = 0x1000,
	sectionBytes,
	exportDir = { rva: 0, size: 0 },
	importDir = { rva: 0, size: 0 },
	relocDir = { rva: 0, size: 0 },
}) {
	const fileSize = 0x200 + Math.max(0x200, Math.ceil(sectionBytes.length / 0x200) * 0x200);
	const sizeOfImage = 0x1000 + Math.max(0x1000, Math.ceil(sectionBytes.length / 0x1000) * 0x1000);
	const buf = new Uint8Array(fileSize);
	const v = new DataView(buf.buffer);

	v.setUint16(0, 0x5a4d, true);
	v.setUint32(0x3c, 0x80, true);

	const pe = 0x80;
	v.setUint32(pe, 0x00004550, true);
	v.setUint16(pe + 4, 0x8664, true); // IMAGE_FILE_MACHINE_AMD64
	v.setUint16(pe + 6, 1, true);
	v.setUint16(pe + 20, 240, true); // SizeOfOptionalHeader (PE32+)
	v.setUint16(pe + 22, 0x0022, true); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE

	const opt = pe + 24;
	v.setUint16(opt, 0x020b, true); // PE32+
	v.setUint32(opt + 16, entryRva, true);
	v.setBigUint64(opt + 24, imageBase, true); // ImageBase (64-bit)
	v.setUint32(opt + 32, 0x1000, true);
	v.setUint32(opt + 36, 0x200, true);
	v.setUint32(opt + 56, sizeOfImage, true);
	v.setUint32(opt + 60, 0x200, true);
	v.setUint16(opt + 68, 1, true); // NATIVE
	v.setUint32(opt + 108, 16, true); // NumberOfRvaAndSizes

	// Data directories at opt + 112
	v.setUint32(opt + 112 + 0, exportDir.rva, true);
	v.setUint32(opt + 112 + 4, exportDir.size, true);
	v.setUint32(opt + 112 + 8, importDir.rva, true);
	v.setUint32(opt + 112 + 12, importDir.size, true);
	v.setUint32(opt + 112 + 40, relocDir.rva, true);
	v.setUint32(opt + 112 + 44, relocDir.size, true);

	const sec = opt + 240;
	const name = '.text';
	for (let i = 0; i < name.length; i++) buf[sec + i] = name.charCodeAt(i);
	v.setUint32(sec + 8, sectionBytes.length, true);
	v.setUint32(sec + 12, 0x1000, true);
	v.setUint32(sec + 16, Math.ceil(sectionBytes.length / 0x200) * 0x200, true);
	v.setUint32(sec + 20, 0x200, true);
	v.setUint32(sec + 36, 0xe0000020, true);

	buf.set(sectionBytes, 0x200);
	return buf;
}

const { bootNtKernelDirect64, KSEG0_BASE_64 } = await import('./ntDirectBoot.ts');

test('bootNtKernelDirect64 maps PE32+ x64 Win10/11 kernel + HAL, sets up 4-level PML4 + GS_BASE KPCR, and executes x64 KiSystemStartup(RCX=LPB)', () => {
	// Synthetic x64 hal.dll exporting HalGetMagic64() -> mov eax, 0x64000000; ret
	const halSec = new Uint8Array(0x200);
	const hv = new DataView(halSec.buffer);
	halSec.set([0xb8, 0x00, 0x00, 0x00, 0x64, 0xc3], 0x00);
	hv.setUint32(0x40 + 16, 1, true);
	hv.setUint32(0x40 + 20, 1, true);
	hv.setUint32(0x40 + 24, 1, true);
	hv.setUint32(0x40 + 28, 0x1080, true);
	hv.setUint32(0x40 + 32, 0x1084, true);
	hv.setUint32(0x40 + 36, 0x1088, true);
	hv.setUint32(0x80, 0x1000, true);
	hv.setUint32(0x84, 0x1090, true);
	hv.setUint16(0x88, 0, true);
	const fnName = 'HalGetMagic64\0';
	for (let i = 0; i < fnName.length; i++) halSec[0x90 + i] = fnName.charCodeAt(i);
	const halPe = buildMinimalPe64({
		imageBase: 0xfffff80000100000n,
		entryRva: 0x1000,
		sectionBytes: halSec,
		exportDir: { rva: 0x1040, size: 0x80 },
	});

	// Synthetic x64 ntoskrnl.exe importing hal.dll!HalGetMagic64 at IAT RVA 0x1080:
	//   mov edx, [rcx]         ; 8B 11 -> OsMajorVersion (10 = 0x0A)
	//   mov rsi, gs:[0x18]     ; 65 48 8B 34 25 18 00 00 00 -> KPCR.Self
	//   call qword ptr [rip+0x6b] ; FF 15 6B 00 00 00 (RIP after insn = 0x1015, +0x6B = 0x1080!)
	//   or  eax, edx           ; 09 D0 -> 0x6400000A
	//   hlt                    ; F4
	const krnlSec = new Uint8Array(0x200);
	const kv = new DataView(krnlSec.buffer);
	krnlSec.set([
		0x8b, 0x11,
		0x65, 0x48, 0x8b, 0x34, 0x25, 0x18, 0x00, 0x00, 0x00,
		0xff, 0x15, 0x6f, 0x00, 0x00, 0x00,
		0x09, 0xd0,
		0xf4,
	], 0x00);

	// Import directory at RVA 0x1040
	kv.setUint32(0x40 + 0, 0x1070, true); // OriginalFirstThunk
	kv.setUint32(0x40 + 12, 0x1090, true); // Name ("hal.dll")
	kv.setUint32(0x40 + 16, 0x1080, true); // FirstThunk (IAT)
	kv.setBigUint64(0x70, 0x10a0n, true); // ILT[0] (64-bit)
	const dllName = 'hal.dll\0';
	for (let i = 0; i < dllName.length; i++) krnlSec[0x90 + i] = dllName.charCodeAt(i);
	kv.setUint16(0xa0, 0, true);
	for (let i = 0; i < fnName.length; i++) krnlSec[0xa2 + i] = fnName.charCodeAt(i);

	const krnlPe = buildMinimalPe64({
		imageBase: 0xfffff80000000000n,
		entryRva: 0x1000,
		sectionBytes: krnlSec,
		importDir: { rva: 0x1040, size: 40 },
	});

	const machine = new VibeDosMachine({ ramBytes: 16 * 1024 * 1024 });
	const res = bootNtKernelDirect64(machine, {
		majorVersion: 10,
		minorVersion: 0,
		kernel: { name: 'ntoskrnl.exe', fullDllPath: '\\Windows\\system32\\ntoskrnl.exe', bytes: krnlPe },
		hal: { name: 'hal.dll', fullDllPath: '\\Windows\\system32\\hal.dll', bytes: halPe },
	});

	assert.ok(res.entryPointVa >= KSEG0_BASE_64, 'x64 kernel mapped in canonical high VA');
	assert.equal(res.modules.length, 2);

	const step = machine.stepFrame(100);
	assert.equal(step.halted, true, 'x64 KiSystemStartup should reach HLT');
	assert.equal(machine.cpu.x64?.regs[0], 0x6400000an, 'RAX combines x64 HAL export + LPB Win10/11 MajorVersion');
	assert.equal(machine.cpu.x64?.regs[6], res.kpcrVa, 'GS:[0x18] resolves 64-bit KPCR.Self through 4-level PML4');
});
