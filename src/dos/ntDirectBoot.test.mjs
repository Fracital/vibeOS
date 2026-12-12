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
const { bootNtKernelDirect, KIP0PCRADDRESS, KSEG0_BASE } = await import('./ntDirectBoot.ts');
const { parseBootIni, kernelLoadOptions } = await import('./ntDirectBootDisk.ts');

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

test('parseBootIni takes the default entry and kernelLoadOptions matches the kernel form', () => {
	const ini = [
		'[boot loader]',
		'timeout=30',
		'default=multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS',
		'[operating systems]',
		'multi(0)disk(0)rdisk(0)partition(2)\\WINNT="Windows 2000" /fastdetect',
		'multi(0)disk(0)rdisk(0)partition(1)\\WINDOWS="Windows XP Professional" /noexecute=optin /fastdetect',
	].join('\r\n');
	const e = parseBootIni(ini);
	assert.equal(e.arcPath, 'multi(0)disk(0)rdisk(0)partition(1)');
	assert.equal(e.systemRoot, '\\WINDOWS');
	assert.equal(kernelLoadOptions(e.options), 'NOEXECUTE=OPTIN  FASTDETECT');
	assert.equal(kernelLoadOptions(''), '');
});

test('bootNtKernelDirect maps and binds a kernel and HAL, builds the loader block and starts KiSystemStartup', () => {
	// hal.dll exporting HalGetMagic() -> mov eax, 0x13370000; ret
	const halSec = new Uint8Array(0x200);
	const hv = new DataView(halSec.buffer);
	halSec.set([0xb8, 0x00, 0x00, 0x37, 0x13, 0xc3], 0x00);
	hv.setUint32(0x40 + 16, 1, true);
	hv.setUint32(0x40 + 20, 1, true);
	hv.setUint32(0x40 + 24, 1, true);
	hv.setUint32(0x40 + 28, 0x1080, true);
	hv.setUint32(0x40 + 32, 0x1084, true);
	hv.setUint32(0x40 + 36, 0x1088, true);
	hv.setUint32(0x80, 0x1000, true);
	hv.setUint32(0x84, 0x1090, true);
	hv.setUint16(0x88, 0, true);
	const fnName = 'HalGetMagic\0';
	for (let i = 0; i < fnName.length; i++) halSec[0x90 + i] = fnName.charCodeAt(i);
	const halPe = buildMinimalPe32({ imageBase: 0x80010000, entryRva: 0x1000, sectionBytes: halSec, exportDir: { rva: 0x1040, size: 0x80 } });

	// ntoskrnl.exe at preferred base 0x400000 (relocated to KSEG0), importing hal.dll!HalGetMagic:
	//   mov ebx, [esp+4]            loader block
	//   mov ecx, [ebx+0x58]         Extension
	//   mov edx, [ecx+0x14]         MajorVersion
	//   shl edx, 8
	//   or  edx, [ecx+0x18]         MinorVersion
	//   mov dword fs:[0x1c], 0x1234 through the PCR selector
	//   mov esi, [0xffdff01c]       and back through the HAL page table
	//   call dword ptr [iat]        relocated
	//   or  eax, edx
	//   hlt
	const krnlSec = new Uint8Array(0x200);
	const kv = new DataView(krnlSec.buffer);
	const code = [
		0x8b, 0x5c, 0x24, 0x04,
		0x8b, 0x4b, 0x58,
		0x8b, 0x51, 0x14,
		0xc1, 0xe2, 0x08,
		0x0b, 0x51, 0x18,
		0x64, 0xc7, 0x05, 0x1c, 0x00, 0x00, 0x00, 0x34, 0x12, 0x00, 0x00,
		0x8b, 0x35, 0x1c, 0xf0, 0xdf, 0xff,
		0xff, 0x15, 0x80, 0x10, 0x40, 0x00,
		0x09, 0xd0,
		0xf4,
	];
	krnlSec.set(code, 0x00);
	const callOffset = code.length - 9;
	kv.setUint32(0x40 + 0, 0x1070, true);
	kv.setUint32(0x40 + 12, 0x1090, true);
	kv.setUint32(0x40 + 16, 0x1080, true);
	kv.setUint32(0x70, 0x10a0, true);
	const dllName = 'hal.dll\0';
	for (let i = 0; i < dllName.length; i++) krnlSec[0x90 + i] = dllName.charCodeAt(i);
	for (let i = 0; i < fnName.length; i++) krnlSec[0xa2 + i] = fnName.charCodeAt(i);
	kv.setUint32(0xc0, 0x1000, true);
	kv.setUint32(0xc4, 12, true);
	kv.setUint16(0xc8, (3 << 12) | (callOffset + 2), true);
	const krnlPe = buildMinimalPe32({
		imageBase: 0x00400000,
		entryRva: 0x1000,
		sectionBytes: krnlSec,
		importDir: { rva: 0x1040, size: 40 },
		relocDir: { rva: 0x10c0, size: 12 },
	});

	const machine = new VibeDosMachine({ memoryMb: 32 });
	const res = bootNtKernelDirect(machine, {
		ntMajor: 5,
		ntMinor: 1,
		arcBootDevice: 'multi(0)disk(0)rdisk(0)partition(1)',
		arcHalDevice: 'multi(0)disk(0)rdisk(0)partition(1)',
		ntBootPath: '\\WINDOWS\\',
		ntHalPath: '\\',
		loadOptions: 'FASTDETECT',
		kernel: { name: 'ntoskrnl.exe', fullPath: '\\WINDOWS\\system32\\ntoskrnl.exe', bytes: krnlPe },
		hal: { name: 'hal.dll', fullPath: '\\WINDOWS\\system32\\hal.dll', bytes: halPe },
		bootDrivers: [],
		resolveImport: () => null,
		systemHive: new Uint8Array(0x2000),
		ansiCodePage: new Uint8Array(0x100),
		oemCodePage: new Uint8Array(0x100),
		unicodeCaseTable: new Uint8Array(0x100),
		oemFont: null,
		infFile: null,
		driverDatabase: null,
		disks: [],
		fastDetect: true,
	});

	assert.equal(res.entryPointVa, (KSEG0_BASE + 0x401000) >>> 0, 'kernel at its preferred physical address, seen at KSEG0');
	assert.equal(res.modules.length, 2);
	const step = machine.stepFrame(100);
	assert.equal(step.halted, true, 'synthetic KiSystemStartup reaches HLT');
	assert.equal(machine.cpu.eax >>> 0, 0x13370501, 'HAL export result combined with the extension version');
	assert.equal(machine.cpu.esi >>> 0, 0x1234, 'FS points at the PCR mapped at KIP0PCRADDRESS');
	assert.equal(KIP0PCRADDRESS, 0xffdff000);
});
