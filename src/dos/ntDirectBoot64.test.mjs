import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	APIC_LOCAL_PHYS,
	BCD_GUID_BOOTMGR,
	BCD_GUID_CURRENT,
	CORE_BOOT_MODULES,
	DEFAULT_LFB_PHYS,
	EFER_LMA,
	EFER_LME,
	EFER_NXE,
	EFER_SCE,
	HV_ENLIGHTENMENT_DEFAULT,
	IMAGE_REL_BASED_DIR64,
	IMAGE_REL_BASED_HIGHLOW,
	IOAPIC_PHYS,
	KERNEL_VA_BASE_32,
	KERNEL_VA_BASE_64,
	LARGE_PAGE_SIZE_2M,
	PAGE_SIZE,
	PE32_MAGIC,
	PE32_PLUS_MAGIC,
	PTE_NX,
	buildBcdPlanForRelease,
	buildDefaultWin11BcdPlan,
	buildKernelPageTables64,
	buildLoaderParameterBlock64,
	detectKernelArch,
	loadPeImageIntoGuestRam,
	parseBcdElements,
	resolveModuleImports,
	walkPageTables64,
} from './ntDirectBoot64.ts';

function encodeUtf16LeZ(str) {
	const out = new Uint8Array((str.length + 1) * 2);
	const dv = new DataView(out.buffer);
	for (let i = 0; i < str.length; i++) dv.setUint16(i * 2, str.charCodeAt(i), true);
	return out;
}

function readUtf16Le(ram, phys, byteLen) {
	const dv = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
	let out = '';
	for (let i = 0; i < byteLen; i += 2) {
		out += String.fromCharCode(dv.getUint16(phys + i, true));
	}
	return out;
}

function readAsciiZ(ram, phys) {
	let out = '';
	for (let p = phys; p < ram.byteLength && ram[p] !== 0; p++) {
		out += String.fromCharCode(ram[p]);
	}
	return out;
}

// Build a synthetic PE32+ (x64) image with one .text section at RVA 0x1000.
function buildSyntheticPe64({
	imageBase = 0x140000000n,
	entryRva = 0x1000,
	osMajor = 10,
	osMinor = 0,
	sectionBytes,
	exportDir = { rva: 0, size: 0 },
	importDir = { rva: 0, size: 0 },
	relocDir = { rva: 0, size: 0 },
}) {
	const rawSize = Math.max(0x200, Math.ceil(sectionBytes.length / 0x200) * 0x200);
	const fileSize = 0x200 + rawSize;
	const sizeOfImage = 0x1000 + Math.max(0x1000, Math.ceil(sectionBytes.length / 0x1000) * 0x1000);
	const buf = new Uint8Array(fileSize);
	const dv = new DataView(buf.buffer);

	dv.setUint16(0, 0x5a4d, true); // MZ
	dv.setUint32(0x3c, 0x80, true); // e_lfanew

	const pe = 0x80;
	dv.setUint32(pe, 0x00004550, true); // PE\0\0
	dv.setUint16(pe + 4, 0x8664, true); // IMAGE_FILE_MACHINE_AMD64
	dv.setUint16(pe + 6, 1, true); // NumberOfSections
	dv.setUint32(pe + 8, 0x67001234, true); // TimeDateStamp
	dv.setUint16(pe + 20, 240, true); // SizeOfOptionalHeader (PE32+)
	dv.setUint16(pe + 22, 0x0022, true); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE

	const opt = pe + 24;
	dv.setUint16(opt, PE32_PLUS_MAGIC, true);
	dv.setUint32(opt + 16, entryRva, true);
	dv.setBigUint64(opt + 24, imageBase, true);
	dv.setUint32(opt + 32, 0x1000, true);
	dv.setUint32(opt + 36, 0x200, true);
	dv.setUint16(opt + 40, osMajor, true);
	dv.setUint16(opt + 42, osMinor, true);
	dv.setUint32(opt + 56, sizeOfImage, true);
	dv.setUint32(opt + 60, 0x200, true);
	dv.setUint32(opt + 64, 0x00aabbcc, true); // CheckSum
	dv.setUint16(opt + 68, 1, true); // IMAGE_SUBSYSTEM_NATIVE
	dv.setUint32(opt + 108, 16, true); // NumberOfRvaAndSizes

	// Data directories start at opt + 112 for PE32+.
	dv.setUint32(opt + 112 + 0, exportDir.rva, true);
	dv.setUint32(opt + 112 + 4, exportDir.size, true);
	dv.setUint32(opt + 112 + 8, importDir.rva, true);
	dv.setUint32(opt + 112 + 12, importDir.size, true);
	dv.setUint32(opt + 112 + 40, relocDir.rva, true);
	dv.setUint32(opt + 112 + 44, relocDir.size, true);

	const sec = opt + 240;
	const name = '.text';
	for (let i = 0; i < name.length; i++) buf[sec + i] = name.charCodeAt(i);
	dv.setUint32(sec + 8, sectionBytes.length, true);
	dv.setUint32(sec + 12, 0x1000, true);
	dv.setUint32(sec + 16, rawSize, true);
	dv.setUint32(sec + 20, 0x200, true);
	dv.setUint32(sec + 36, 0xe0000020, true);

	buf.set(sectionBytes, 0x200);
	return buf;
}

// Build a synthetic PE32 (x86) image with one .text section at RVA 0x1000.
function buildSyntheticPe32({
	imageBase = 0x00400000,
	entryRva = 0x1000,
	osMajor = 6,
	osMinor = 1,
	sectionBytes,
	exportDir = { rva: 0, size: 0 },
	importDir = { rva: 0, size: 0 },
	relocDir = { rva: 0, size: 0 },
}) {
	const rawSize = Math.max(0x200, Math.ceil(sectionBytes.length / 0x200) * 0x200);
	const fileSize = 0x200 + rawSize;
	const sizeOfImage = 0x1000 + Math.max(0x1000, Math.ceil(sectionBytes.length / 0x1000) * 0x1000);
	const buf = new Uint8Array(fileSize);
	const dv = new DataView(buf.buffer);

	dv.setUint16(0, 0x5a4d, true);
	dv.setUint32(0x3c, 0x80, true);

	const pe = 0x80;
	dv.setUint32(pe, 0x00004550, true);
	dv.setUint16(pe + 4, 0x014c, true); // i386
	dv.setUint16(pe + 6, 1, true);
	dv.setUint16(pe + 20, 224, true); // PE32 optional header size
	dv.setUint16(pe + 22, 0x0102, true);

	const opt = pe + 24;
	dv.setUint16(opt, PE32_MAGIC, true);
	dv.setUint32(opt + 16, entryRva, true);
	dv.setUint32(opt + 28, imageBase >>> 0, true);
	dv.setUint32(opt + 32, 0x1000, true);
	dv.setUint32(opt + 36, 0x200, true);
	dv.setUint16(opt + 40, osMajor, true);
	dv.setUint16(opt + 42, osMinor, true);
	dv.setUint32(opt + 56, sizeOfImage, true);
	dv.setUint32(opt + 60, 0x200, true);
	dv.setUint16(opt + 68, 1, true);
	dv.setUint32(opt + 92, 16, true);

	dv.setUint32(opt + 96 + 0, exportDir.rva, true);
	dv.setUint32(opt + 96 + 4, exportDir.size, true);
	dv.setUint32(opt + 96 + 8, importDir.rva, true);
	dv.setUint32(opt + 96 + 12, importDir.size, true);
	dv.setUint32(opt + 96 + 40, relocDir.rva, true);
	dv.setUint32(opt + 96 + 44, relocDir.size, true);

	const sec = opt + 224;
	const name = '.text';
	for (let i = 0; i < name.length; i++) buf[sec + i] = name.charCodeAt(i);
	dv.setUint32(sec + 8, sectionBytes.length, true);
	dv.setUint32(sec + 12, 0x1000, true);
	dv.setUint32(sec + 16, rawSize, true);
	dv.setUint32(sec + 20, 0x200, true);
	dv.setUint32(sec + 36, 0xe0000020, true);

	buf.set(sectionBytes, 0x200);
	return buf;
}

function writeAscii(buf, offset, str) {
	for (let i = 0; i < str.length; i++) buf[offset + i] = str.charCodeAt(i);
	buf[offset + str.length] = 0;
}

test('BCD store resolver parses {bootmgr}, {default}/{current}, options and detects x86 vs x64', () => {
	const pe64 = buildSyntheticPe64({ sectionBytes: new Uint8Array(0x100), osMajor: 10, osMinor: 0 });
	const pe32 = buildSyntheticPe32({ sectionBytes: new Uint8Array(0x100), osMajor: 6, osMinor: 1 });
	assert.equal(detectKernelArch(pe64), 'x64');
	assert.equal(detectKernelArch(pe32), 'x86');

	const nxAlwaysOn = new Uint8Array(8);
	new DataView(nxAlwaysOn.buffer).setBigUint64(0, 3n, true);
	const hvAuto = new Uint8Array(8);
	new DataView(hvAuto.buffer).setBigUint64(0, 1n, true);

	const plan64 = parseBcdElements(
		{
			[BCD_GUID_BOOTMGR]: {
				'23000003': encodeUtf16LeZ(BCD_GUID_CURRENT),
				'25000004': 5,
			},
			'{bootloadersettings}': {
				'26000010': true,
				'26000020': true,
			},
			[BCD_GUID_CURRENT]: {
				'14000006': ['{bootloadersettings}'],
				'12000004': encodeUtf16LeZ('Windows 11 Pro'),
				'22000002': encodeUtf16LeZ('\\Windows'),
				'25000020': nxAlwaysOn,
				'250000f0': hvAuto,
			},
		},
		{ ntoskrnlBytes: pe64 }
	);

	assert.equal(plan64.targetGuid, BCD_GUID_CURRENT);
	assert.equal(plan64.description, 'Windows 11 Pro');
	assert.equal(plan64.systemRoot, '\\Windows');
	assert.equal(plan64.nxPolicy, 'AlwaysOn');
	assert.equal(plan64.hypervisorLaunchType, 'Auto');
	assert.equal(plan64.arch, 'x64');
	assert.equal(plan64.timeoutSeconds, 5);
	assert.match(plan64.osLoaderOptions, /\/FASTDETECT/);
	assert.match(plan64.osLoaderOptions, /\/NOEXECUTE=ALWAYSON/);
	assert.match(plan64.osLoaderOptions, /\/QUIETBOOT/);
	assert.match(plan64.osLoaderOptions, /\/NOVGA/);

	const plan32 = parseBcdElements(
		{
			'{bootmgr}': { DefaultObject: '{default}' },
			'{default}': {
				SystemRoot: '\\Windows',
				OsLoaderOptions: '/FASTDETECT /NOEXECUTE=OPTIN',
			},
		},
		{ ntoskrnlBytes: pe32 }
	);
	assert.equal(plan32.arch, 'x86');
	assert.equal(plan32.osMajorVersion, 6);
	assert.equal(plan32.osMinorVersion, 1);

	const defWin11 = buildDefaultWin11BcdPlan();
	assert.equal(defWin11.systemRoot, '\\Windows');
	assert.equal(defWin11.osLoaderOptions, '/FASTDETECT /NOEXECUTE=OPTIN /QUIETBOOT /NOVGA');
	assert.equal(defWin11.nxPolicy, 'OptIn');
	assert.equal(defWin11.hypervisorLaunchType, 'Off');
	assert.equal(defWin11.arch, 'x64');
	assert.equal(CORE_BOOT_MODULES.includes('ntoskrnl.exe'), true);
	assert.equal(CORE_BOOT_MODULES.includes('ci.dll'), true);
});

test('PE32+ loading applies IMAGE_REL_BASED_DIR64 and resolves bidirectional ntoskrnl.exe <-> hal.dll IAT imports', () => {
	const ram = new Uint8Array(8 * 1024 * 1024);
	const ramView = new DataView(ram.buffer);

	// Synthetic hal.dll exporting HalQueryPerformanceCounter at RVA 0x1010 and importing ntoskrnl.exe!KeBugCheckEx.
	const halSec = new Uint8Array(0x400);
	const hv = new DataView(halSec.buffer);
	// Code stub at RVA 0x1010.
	halSec.set([0x48, 0xb8, 0x78, 0x56, 0x34, 0x12, 0x00, 0x00, 0x00, 0x00, 0xc3], 0x10);
	// Export directory at RVA 0x1040.
	hv.setUint32(0x40 + 16, 1, true); // Base
	hv.setUint32(0x40 + 20, 1, true); // NumberOfFunctions
	hv.setUint32(0x40 + 24, 1, true); // NumberOfNames
	hv.setUint32(0x40 + 28, 0x1080, true); // AddressOfFunctions
	hv.setUint32(0x40 + 32, 0x1084, true); // AddressOfNames
	hv.setUint32(0x40 + 36, 0x1088, true); // AddressOfNameOrdinals
	hv.setUint32(0x80, 0x1010, true); // HalQueryPerformanceCounter RVA
	hv.setUint32(0x84, 0x1090, true); // Name RVA
	hv.setUint16(0x88, 0, true);
	writeAscii(halSec, 0x90, 'HalQueryPerformanceCounter');

	// Import directory at RVA 0x1100 importing ntoskrnl.exe!KeBugCheckEx (64-bit thunk).
	hv.setUint32(0x100 + 0, 0x1140, true); // ILT RVA
	hv.setUint32(0x100 + 12, 0x1160, true); // DLL Name RVA
	hv.setUint32(0x100 + 16, 0x1150, true); // IAT RVA
	hv.setBigUint64(0x140, 0x1180n, true); // Hint/Name RVA
	hv.setBigUint64(0x148, 0n, true);
	writeAscii(halSec, 0x160, 'ntoskrnl.exe');
	hv.setUint16(0x180, 0, true);
	writeAscii(halSec, 0x182, 'KeBugCheckEx');

	// Base relocation block at RVA 0x1200 patching a 64-bit absolute pointer at RVA 0x1028.
	const halPreferred = 0x180000000n;
	hv.setBigUint64(0x28, halPreferred + 0x1010n, true);
	hv.setUint32(0x200, 0x1000, true); // PageRva
	hv.setUint32(0x204, 12, true); // BlockSize (8 + 2 entries)
	hv.setUint16(0x208, (IMAGE_REL_BASED_DIR64 << 12) | 0x028, true);
	hv.setUint16(0x20a, 0, true); // ABSOLUTE padding

	const halPe = buildSyntheticPe64({
		imageBase: halPreferred,
		entryRva: 0x1010,
		sectionBytes: halSec,
		exportDir: { rva: 0x1040, size: 0x80 },
		importDir: { rva: 0x1100, size: 40 },
		relocDir: { rva: 0x1200, size: 12 },
	});

	// Synthetic ntoskrnl.exe exporting KeBugCheckEx at RVA 0x1020 and importing hal.dll!HalQueryPerformanceCounter.
	const krnlSec = new Uint8Array(0x400);
	const kv = new DataView(krnlSec.buffer);
	const krnlPreferred = 0x140000000n;
	// Absolute 64-bit pointer at RVA 0x1008 to be relocated by DIR64.
	kv.setBigUint64(0x08, krnlPreferred + 0x1020n, true);
	// Export directory at RVA 0x1040.
	kv.setUint32(0x40 + 16, 1, true);
	kv.setUint32(0x40 + 20, 1, true);
	kv.setUint32(0x40 + 24, 1, true);
	kv.setUint32(0x40 + 28, 0x1080, true);
	kv.setUint32(0x40 + 32, 0x1084, true);
	kv.setUint32(0x40 + 36, 0x1088, true);
	kv.setUint32(0x80, 0x1020, true); // KeBugCheckEx RVA
	kv.setUint32(0x84, 0x1090, true);
	kv.setUint16(0x88, 0, true);
	writeAscii(krnlSec, 0x90, 'KeBugCheckEx');

	// Import directory at RVA 0x1100 importing hal.dll!HalQueryPerformanceCounter.
	kv.setUint32(0x100 + 0, 0x1140, true);
	kv.setUint32(0x100 + 12, 0x1160, true);
	kv.setUint32(0x100 + 16, 0x1150, true);
	kv.setBigUint64(0x140, 0x1180n, true);
	kv.setBigUint64(0x148, 0n, true);
	writeAscii(krnlSec, 0x160, 'hal.dll');
	kv.setUint16(0x180, 0, true);
	writeAscii(krnlSec, 0x182, 'HalQueryPerformanceCounter');

	// Relocation block at RVA 0x1200 for RVA 0x1008.
	kv.setUint32(0x200, 0x1000, true);
	kv.setUint32(0x204, 12, true);
	kv.setUint16(0x208, (IMAGE_REL_BASED_DIR64 << 12) | 0x008, true);
	kv.setUint16(0x20a, 0, true);

	const krnlPe = buildSyntheticPe64({
		imageBase: krnlPreferred,
		entryRva: 0x1000,
		sectionBytes: krnlSec,
		exportDir: { rva: 0x1040, size: 0x80 },
		importDir: { rva: 0x1100, size: 40 },
		relocDir: { rva: 0x1200, size: 12 },
	});

	const krnlMod = loadPeImageIntoGuestRam(ram, {
		name: 'ntoskrnl.exe',
		bytes: krnlPe,
		physBase: 0x100000,
	});
	const halMod = loadPeImageIntoGuestRam(ram, {
		name: 'hal.dll',
		bytes: halPe,
		physBase: 0x110000,
	});

	assert.equal(krnlMod.arch, 'x64');
	assert.equal(krnlMod.vaBase, KERNEL_VA_BASE_64 + 0x100000n);
	assert.equal(halMod.vaBase, KERNEL_VA_BASE_64 + 0x110000n);
	assert.equal(krnlMod.relocationsApplied, 1);
	assert.equal(halMod.relocationsApplied, 1);

	// Verify DIR64 relocations updated 64-bit pointers to higher-half kernel VAs.
	assert.equal(ramView.getBigUint64(krnlMod.physBase + 0x1008, true), krnlMod.vaBase + 0x1020n);
	assert.equal(ramView.getBigUint64(halMod.physBase + 0x1028, true), halMod.vaBase + 0x1010n);

	// Resolve bidirectional IATs.
	const stats = resolveModuleImports(ram, [krnlMod, halMod]);
	assert.equal(stats.resolvedCount, 2);
	assert.equal(stats.modulesBound, 2);
	assert.equal(ramView.getBigUint64(krnlMod.physBase + 0x1150, true), halMod.vaBase + 0x1010n);
	assert.equal(ramView.getBigUint64(halMod.physBase + 0x1150, true), krnlMod.vaBase + 0x1020n);
});

test('PE32 (x86) loading applies IMAGE_REL_BASED_HIGHLOW and resolves 32-bit IATs', () => {
	const ram = new Uint8Array(4 * 1024 * 1024);
	const ramView = new DataView(ram.buffer);

	const sec = new Uint8Array(0x300);
	const sv = new DataView(sec.buffer);
	sv.setUint32(0x10, 0x00401080, true);
	sv.setUint32(0x100, 0x1000, true);
	sv.setUint32(0x104, 12, true);
	sv.setUint16(0x108, (IMAGE_REL_BASED_HIGHLOW << 12) | 0x010, true);
	sv.setUint16(0x10a, 0, true);

	const pe32 = buildSyntheticPe32({
		imageBase: 0x00400000,
		entryRva: 0x1000,
		sectionBytes: sec,
		relocDir: { rva: 0x1100, size: 12 },
	});

	const mod = loadPeImageIntoGuestRam(ram, {
		name: 'ntoskrnl.exe',
		bytes: pe32,
		physBase: 0x100000,
	});
	assert.equal(mod.arch, 'x86');
	assert.equal(mod.vaBase, KERNEL_VA_BASE_32 + 0x100000n);
	assert.equal(mod.relocationsApplied, 1);
	assert.equal(ramView.getUint32(mod.physBase + 0x1010, true), Number(mod.vaBase + 0x1080n) >>> 0);
});

test('4-level x86-64 page table builder maps identity, higher-half kernel, NX regions, APIC MMIO and LFB', () => {
	const ramSize = 16 * 1024 * 1024;
	const ram = new Uint8Array(ramSize);

	const nxDataVa = KERNEL_VA_BASE_64 + 0x01000000n;
	const nxDataPhys = 0x00400000n;
	const lfbSize = 4 * 1024 * 1024;

	const pt = buildKernelPageTables64(ram, {
		ramSize,
		tablePoolPhys: 0x20000,
		mapKseg0Direct: true,
		mapApicMmio: true,
		lfbPhys: DEFAULT_LFB_PHYS,
		lfbSize,
		useLargePagesForIdentity: true,
		kernelRegions: [
			{
				vaBase: nxDataVa,
				physBase: nxDataPhys,
				size: BigInt(PAGE_SIZE * 4),
				writable: true,
				executable: false,
				largePage: false,
			},
		],
	});

	assert.equal(pt.cr3Phys, 0x20000);
	assert.ok(pt.pagesAllocated >= 4);

	// 1. Identity low memory walk (2 MiB large page).
	const lowWalk = walkPageTables64(ram, pt.cr3Phys, 0x00201234n);
	assert.equal(lowWalk.present, true);
	assert.equal(lowWalk.physAddr, 0x00201234n);
	assert.equal(lowWalk.pageSize, LARGE_PAGE_SIZE_2M);
	assert.equal(lowWalk.executable, true);
	assert.equal(lowWalk.nx, false);

	// 2. Higher-half kernel direct window walk (0xFFFFF80000000000 + 0x100567).
	const highWalk = walkPageTables64(ram, pt.cr3Phys, KERNEL_VA_BASE_64 + 0x00100567n);
	assert.equal(highWalk.present, true);
	assert.equal(highWalk.physAddr, 0x00100567n);
	assert.equal(highWalk.pageSize, LARGE_PAGE_SIZE_2M);
	assert.equal(highWalk.executable, true);

	// 3. Explicit 4 KiB NX region (bit 63 set).
	const nxWalk = walkPageTables64(ram, pt.cr3Phys, nxDataVa + 0x1abcn);
	assert.equal(nxWalk.present, true);
	assert.equal(nxWalk.physAddr, nxDataPhys + 0x1abcn);
	assert.equal(nxWalk.pageSize, PAGE_SIZE);
	assert.equal(nxWalk.nx, true);
	assert.equal(nxWalk.executable, false);
	assert.notEqual(nxWalk.rawPte & PTE_NX, 0n);

	// 4. Local APIC and IOAPIC MMIO (both identity and higher-half, PCD | PWT | NX).
	const apicWalk = walkPageTables64(ram, pt.cr3Phys, pt.apicLocalVa + 0x20n);
	assert.equal(apicWalk.present, true);
	assert.equal(apicWalk.physAddr, APIC_LOCAL_PHYS + 0x20n);
	assert.equal(apicWalk.cacheDisable, true);
	assert.equal(apicWalk.writeThrough, true);
	assert.equal(apicWalk.nx, true);

	const ioapicWalk = walkPageTables64(ram, pt.cr3Phys, IOAPIC_PHYS + 0x10n);
	assert.equal(ioapicWalk.present, true);
	assert.equal(ioapicWalk.physAddr, IOAPIC_PHYS + 0x10n);
	assert.equal(ioapicWalk.cacheDisable, true);
	assert.equal(ioapicWalk.nx, true);

	// 5. Framebuffer LFB mapping (2 MiB large pages, PWT | NX).
	const lfbWalk = walkPageTables64(ram, pt.cr3Phys, pt.lfbVa + 0x12340n);
	assert.equal(lfbWalk.present, true);
	assert.equal(lfbWalk.physAddr, DEFAULT_LFB_PHYS + 0x12340n);
	assert.equal(lfbWalk.writeThrough, true);
	assert.equal(lfbWalk.nx, true);

	// 6. Unmapped canonical address returns present=false.
	const unmapped = walkPageTables64(ram, pt.cr3Phys, 0xffff900000000000n);
	assert.equal(unmapped.present, false);
});

test('LOADER_PARAMETER_BLOCK, LoadOrderListHead and InitialCpuState64 synthesize cleanly for Win 7, 8.1, 10 and 11', () => {
	const cases = [
		{ release: 'win7', major: 6, minor: 1, build: 7601, hasWin8Lists: false },
		{ release: 'win81', major: 6, minor: 3, build: 9600, hasWin8Lists: true },
		{ release: 'win10', major: 10, minor: 0, build: 19045, hasWin8Lists: true },
		{ release: 'win11', major: 10, minor: 0, build: 22631, hasWin8Lists: true },
	];

	for (const tc of cases) {
		const ramSize = 16 * 1024 * 1024;
		const ram = new Uint8Array(ramSize);
		const dv = new DataView(ram.buffer);

		const plan = buildBcdPlanForRelease(tc.release);
		const krnlPe = buildSyntheticPe64({
			entryRva: 0x1040,
			osMajor: tc.major,
			osMinor: tc.minor,
			sectionBytes: new Uint8Array(0x200),
		});
		const halPe = buildSyntheticPe64({
			entryRva: 0x1010,
			osMajor: tc.major,
			osMinor: tc.minor,
			sectionBytes: new Uint8Array(0x200),
		});
		const ciPe = buildSyntheticPe64({
			entryRva: 0x1020,
			osMajor: tc.major,
			osMinor: tc.minor,
			sectionBytes: new Uint8Array(0x200),
		});

		const krnl = loadPeImageIntoGuestRam(ram, { name: 'ntoskrnl.exe', bytes: krnlPe, physBase: 0x100000 });
		const hal = loadPeImageIntoGuestRam(ram, { name: 'hal.dll', bytes: halPe, physBase: 0x110000 });
		const ci = loadPeImageIntoGuestRam(ram, { name: 'ci.dll', bytes: ciPe, physBase: 0x120000 });
		const modules = [krnl, hal, ci];

		const pt = buildKernelPageTables64(ram, {
			ramSize,
			tablePoolPhys: 0x20000,
			lfbSize: 2 * 1024 * 1024,
		});

		const systemHive = new Uint8Array(0x2000);
		writeAscii(systemHive, 0, 'regf');
		const ansiNls = new Uint8Array([0x0d, 0x00, 0xe4, 0x04]); // c_1252.nls header stub
		const oemNls = new Uint8Array([0x0d, 0x00, 0xb5, 0x01]);
		const uniNls = new Uint8Array([0x55, 0x4e, 0x49, 0x43]); // l_intl.nls stub

		const res = buildLoaderParameterBlock64({
			ram,
			plan,
			modules,
			e820Map: [
				{ base: 0x0n, length: 0x9f000n, type: 1 },
				{ base: 0x100000n, length: 0xf00000n, type: 1 },
				{ base: 0xfe000000n, length: 0x2000000n, type: 2 },
			],
			systemHive,
			nls: {
				ansiCodePage: ansiNls,
				oemCodePage: oemNls,
				unicodeCaseTable: uniNls,
				ansiFileName: 'c_1252.nls',
				unicodeFileName: 'l_intl.nls',
			},
			cr3Phys: pt.cr3Phys,
			heapBasePhys: 0x200000,
			acpiRsdpPhys: 0x000e0000n,
			acpiTableSize: 0x24,
			bootDrivers: [
				{
					name: 'ci.dll',
					filePath: '\\Windows\\system32\\ci.dll',
					registryPath: '\\Registry\\Machine\\System\\CurrentControlSet\\Services\\CI',
					module: ci,
				},
			],
		});

		// Verify OS version fields in LOADER_PARAMETER_BLOCK.
		assert.equal(dv.getUint32(res.lpbPhys + res.lpbOffsets.osMajorVersion, true), tc.major);
		assert.equal(dv.getUint32(res.lpbPhys + res.lpbOffsets.osMinorVersion, true), tc.minor);
		assert.equal(res.lpbOffsets.earlyLaunchListHead !== null, tc.hasWin8Lists);

		// Walk LoadOrderListHead doubly-linked circular list forward and backward.
		const headVa = res.lpbVa + BigInt(res.lpbOffsets.loadOrderListHead);
		const walkedNames = [];
		let curVa = dv.getBigUint64(res.lpbPhys + res.lpbOffsets.loadOrderListHead, true);
		while (curVa !== headVa) {
			const entryPhys = Number(curVa - KERNEL_VA_BASE_64);
			const baseNameLen = dv.getUint16(entryPhys + 0x58, true);
			const baseNameBufVa = dv.getBigUint64(entryPhys + 0x60, true);
			walkedNames.push(readUtf16Le(ram, Number(baseNameBufVa - KERNEL_VA_BASE_64), baseNameLen));
			curVa = dv.getBigUint64(entryPhys, true);
			assert.ok(walkedNames.length <= modules.length);
		}
		assert.deepEqual(walkedNames, ['ntoskrnl.exe', 'hal.dll', 'ci.dll']);

		// Verify RegistryBase / RegistryLength.
		assert.equal(dv.getUint32(res.lpbPhys + res.lpbOffsets.registryLength, true), systemHive.byteLength);
		assert.equal(dv.getBigUint64(res.lpbPhys + res.lpbOffsets.registryBase, true), res.registryVa);
		assert.equal(readAsciiZ(ram, res.registryPhys), 'regf');

		// Verify NLS_DATA_BLOCK pointers.
		assert.equal(dv.getBigUint64(res.lpbPhys + res.lpbOffsets.nlsData, true), res.nlsBlockVa);
		assert.equal(dv.getBigUint64(res.nlsBlockPhys, true), res.ansiNlsVa);
		assert.equal(dv.getBigUint64(res.nlsBlockPhys + 8, true), res.oemNlsVa);
		assert.equal(dv.getBigUint64(res.nlsBlockPhys + 16, true), res.unicodeNlsVa);

		// Verify LOADER_PARAMETER_EXTENSION (Size, ACPI RSDP, Hyper-V enlightenments, BuildNumber).
		assert.equal(dv.getBigUint64(res.lpbPhys + res.lpbOffsets.extension, true), res.extensionVa);
		assert.equal(
			dv.getUint32(res.extensionPhys + res.extensionOffsets.size, true),
			res.extensionOffsets.totalSize
		);
		assert.equal(dv.getUint32(res.extensionPhys + res.extensionOffsets.buildNumber, true), tc.build);
		assert.equal(dv.getBigUint64(res.extensionPhys + res.extensionOffsets.acpiRsdp, true), 0x000e0000n);
		assert.equal(
			dv.getUint32(res.extensionPhys + res.extensionOffsets.hypervisorEnlightenments, true),
			HV_ENLIGHTENMENT_DEFAULT
		);

		// Verify InitialCpuState64 (CR3, RIP = KiSystemStartup, RCX = LpbVa, RSP, GDT, EFER).
		const cpu = res.cpuState;
		assert.equal(cpu.cr3, BigInt(pt.cr3Phys));
		assert.equal(cpu.rip, krnl.entryVa);
		assert.equal(cpu.rcx, res.lpbVa);
		assert.equal(cpu.rsp & 0xfn, 0n, 'initial x64 stack is 16-byte aligned');
		assert.equal(cpu.efer, EFER_SCE | EFER_LME | EFER_LMA | EFER_NXE);
		assert.equal(cpu.cs, 0x0010);
		assert.equal(cpu.gdt.codeSelector, 0x0010);
		assert.equal(dv.getBigUint64(cpu.gdt.basePhys + 0x10, true), 0x00209a0000000000n);

		// Verify LPB VA and RIP are mapped by the page tables we built.
		assert.equal(walkPageTables64(ram, pt.cr3Phys, cpu.rcx).present, true);
		assert.equal(walkPageTables64(ram, pt.cr3Phys, cpu.rip).present, true);
		assert.equal(walkPageTables64(ram, pt.cr3Phys, cpu.rsp).present, true);
	}
});
