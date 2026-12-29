import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			const parentDir = context.parentURL ? path.dirname(fileURLToPath(context.parentURL)) : process.cwd();
			const candidate = path.resolve(parentDir, specifier);
			if (fs.existsSync(candidate + '.ts')) return next(specifier + '.ts', context);
			if (fs.existsSync(path.join(candidate, 'index.ts'))) return next(specifier + '/index.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory, PEB_ADDR, TEB_ADDR } = await import('./memory.ts');
const { HleImportRegistry, loadPe64, ModuleLoader } = await import('./peLoader.ts');
const { X64HleCpu } = await import('./x64Hle.ts');
const { classifyX64FaultStatus } = await import('./guestException.ts');
const { X86HleKernel } = await import('./runner.ts');
const { NtKernel } = await import('../ntoskrnl.ts');

const enc = new TextEncoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	return {
		async exists(p) { return files.has(p) || dirs.has(p); },
		async mkdir(p) { dirs.add(p); },
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtime: 0 };
			const b = files.get(p);
			return b ? { isDirectory: false, size: b.length, mtime: 0 } : null;
		},
		async readdir() { return []; },
		async readFile(p) { return new TextDecoder().decode(files.get(p) ?? new Uint8Array()); },
		async readFileBytes(p) { return files.get(p) ?? new Uint8Array(); },
		async writeFile(p, d) {
			files.set(p, typeof d === 'string' ? enc.encode(d) : new Uint8Array(d));
		},
		async unlink(p) { files.delete(p); },
		async rmdir(p) { dirs.delete(p); },
		async rename(a, b) {
			const v = files.get(a);
			if (v) {
				files.set(b, v);
				files.delete(a);
			}
		},
	};
}

/**
 * Minimal synthetic PE32+ (AMD64, Optional Header magic 0x020B) builder with
 * .text (RVA 0x1000), .rdata (RVA 0x2000, including 64-bit IAT + import table),
 * and .reloc (RVA 0x3000, IMAGE_REL_BASED_DIR64 entries).
 */
function buildPe64({
	imageBase = 0x1_4000_0000n,
	imports = [],
	code = new Uint8Array([0x31, 0xc0, 0xc3]),
	rdataPayload = new Uint8Array(0),
	relocOffsetsInRdata = [],
} = {}) {
	const FILE_ALIGN = 0x200;
	const TEXT_RVA = 0x1000;
	const RDATA_RVA = 0x2000;
	const RELOC_RVA = 0x3000;
	const SIZE_OF_IMAGE = 0x4000;

	const TEXT_RAW = 0x400;
	const RDATA_RAW = 0x800;
	const RELOC_RAW = 0xc00;
	const TOTAL_SIZE = 0x1000;

	const buf = new Uint8Array(TOTAL_SIZE);
	const view = new DataView(buf.buffer);

	// DOS header
	view.setUint16(0x00, 0x5a4d, true); // 'MZ'
	view.setUint32(0x3c, 0x80, true); // e_lfanew

	// PE signature + COFF header at 0x80
	const peOff = 0x80;
	view.setUint32(peOff, 0x0000_4550, true); // 'PE\0\0'
	const coffOff = peOff + 4;
	view.setUint16(coffOff + 0, 0x8664, true); // Machine = AMD64
	view.setUint16(coffOff + 2, 3, true); // NumberOfSections = 3 (.text, .rdata, .reloc)
	view.setUint16(coffOff + 16, 0xf0, true); // SizeOfOptionalHeader = 240 (PE32+)
	view.setUint16(coffOff + 18, 0x0022, true); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE

	// Optional Header (PE32+) at coffOff + 20 = 0x98
	const optOff = coffOff + 20;
	view.setUint16(optOff + 0, 0x020b, true); // PE32+ magic
	view.setUint32(optOff + 16, TEXT_RVA, true); // AddressOfEntryPoint
	view.setBigUint64(optOff + 24, imageBase, true); // 64-bit ImageBase
	view.setUint32(optOff + 32, 0x1000, true); // SectionAlignment
	view.setUint32(optOff + 36, FILE_ALIGN, true); // FileAlignment
	view.setUint16(optOff + 40, 10, true); // MajorOSVersion
	view.setUint32(optOff + 56, SIZE_OF_IMAGE, true); // SizeOfImage
	view.setUint32(optOff + 60, 0x400, true); // SizeOfHeaders
	view.setUint16(optOff + 68, 3, true); // WINDOWS_CUI
	view.setUint32(optOff + 108, 16, true); // NumberOfRvaAndSizes

	const dataDirOff = optOff + 112;

	// Build .rdata: [payload (aligned to 16)] [IAT (8-byte slots)] [Import Descriptors] [Hint/Names + DLL names]
	let rdataCursor = 0;
	buf.set(rdataPayload, RDATA_RAW + rdataCursor);
	rdataCursor = (rdataPayload.length + 15) & ~15;

	const iatSlots = new Map();
	if (imports.length > 0) {
		const iatStart = rdataCursor;
		const iatByDll = [];
		for (const group of imports) {
			const groupIatRva = RDATA_RVA + rdataCursor;
			iatByDll.push({ ...group, iatRva: groupIatRva, iatOff: rdataCursor });
			for (let i = 0; i < group.funcs.length; i++) {
				iatSlots.set(`${group.dll.toLowerCase()}!${group.funcs[i]}`, RDATA_RVA + rdataCursor);
				rdataCursor += 8;
			}
			rdataCursor += 8; // null terminator
		}

		const idtRva = RDATA_RVA + rdataCursor;
		const idtOff = rdataCursor;
		const idtSize = (imports.length + 1) * 20;
		rdataCursor += idtSize;

		// Write DLL names and Hint/Name entries
		for (let g = 0; g < iatByDll.length; g++) {
			const group = iatByDll[g];
			const dllNameRva = RDATA_RVA + rdataCursor;
			const dllBytes = enc.encode(group.dll + '\0');
			buf.set(dllBytes, RDATA_RAW + rdataCursor);
			rdataCursor = (rdataCursor + dllBytes.length + 1) & ~1;

			// Fill IAT with RVAs to Hint/Name entries (used as both ILT and IAT)
			for (let i = 0; i < group.funcs.length; i++) {
				const hnRva = RDATA_RVA + rdataCursor;
				view.setUint16(RDATA_RAW + rdataCursor, 0, true); // Hint
				const fnBytes = enc.encode(group.funcs[i] + '\0');
				buf.set(fnBytes, RDATA_RAW + rdataCursor + 2);
				rdataCursor = (rdataCursor + 2 + fnBytes.length + 1) & ~1;
				view.setBigUint64(RDATA_RAW + group.iatOff + i * 8, BigInt(hnRva), true);
			}

			const descOff = RDATA_RAW + idtOff + g * 20;
			view.setUint32(descOff + 0, group.iatRva, true); // OriginalFirstThunk
			view.setUint32(descOff + 12, dllNameRva, true); // Name
			view.setUint32(descOff + 16, group.iatRva, true); // FirstThunk
		}

		// Import Data Directory (index 1)
		view.setUint32(dataDirOff + 1 * 8 + 0, idtRva, true);
		view.setUint32(dataDirOff + 1 * 8 + 4, idtSize, true);
		// Keep iatStart referenced so lint is happy
		void iatStart;
	}

	// Build .reloc with IMAGE_REL_BASED_DIR64 (type 10) entries for RDATA_RVA
	if (relocOffsetsInRdata.length > 0) {
		const paddedCount = relocOffsetsInRdata.length + (relocOffsetsInRdata.length & 1);
		const blockSize = 8 + paddedCount * 2;
		view.setUint32(RELOC_RAW + 0, RDATA_RVA, true);
		view.setUint32(RELOC_RAW + 4, blockSize, true);
		for (let i = 0; i < relocOffsetsInRdata.length; i++) {
			const entry = (10 << 12) | (relocOffsetsInRdata[i] & 0x0fff);
			view.setUint16(RELOC_RAW + 8 + i * 2, entry, true);
		}
		view.setUint32(dataDirOff + 5 * 8 + 0, RELOC_RVA, true);
		view.setUint32(dataDirOff + 5 * 8 + 4, blockSize, true);
	}

	// Copy .text
	buf.set(code, TEXT_RAW);

	// Section headers at optOff + 0xf0 = 0x188
	const secOff = optOff + 0xf0;
	const sections = [
		{ name: '.text', vsize: 0x400, rva: TEXT_RVA, rsize: 0x400, raw: TEXT_RAW, chars: 0x6000_0020 },
		{ name: '.rdata', vsize: 0x400, rva: RDATA_RVA, rsize: 0x400, raw: RDATA_RAW, chars: 0x4000_0040 },
		{ name: '.reloc', vsize: 0x200, rva: RELOC_RVA, rsize: 0x200, raw: RELOC_RAW, chars: 0x4200_0040 },
	];
	for (let i = 0; i < sections.length; i++) {
		const s = sections[i];
		const o = secOff + i * 40;
		buf.set(enc.encode(s.name), o);
		view.setUint32(o + 8, s.vsize, true);
		view.setUint32(o + 12, s.rva, true);
		view.setUint32(o + 16, s.rsize, true);
		view.setUint32(o + 20, s.raw, true);
		view.setUint32(o + 36, s.chars, true);
	}

	return { bytes: buf, textRva: TEXT_RVA, rdataRva: RDATA_RVA, iatSlots };
}

test('PE32+ loader rebases 64-bit ImageBase via IMAGE_REL_BASED_DIR64, patches 64-bit IAT, and initializes TEB64/PEB64', () => {
	const rdata = new Uint8Array(16);
	const rdataView = new DataView(rdata.buffer);
	// 64-bit pointer targeting ImageBase + 0x2008 (0x140002008)
	rdataView.setBigUint64(0, 0x1_4000_2008n, true);
	rdataView.setBigUint64(8, 0x1122_3344_5566_7788n, true);

	const { bytes, rdataRva, iatSlots } = buildPe64({
		imageBase: 0x1_4000_0000n,
		imports: [{ dll: 'kernel32.dll', funcs: ['GetCurrentProcessId', 'ExitProcess'] }],
		rdataPayload: rdata,
		relocOffsetsInRdata: [0],
	});

	const mem = new GuestMemory();
	const imports = new HleImportRegistry();
	const loaded = loadPe64(bytes, mem, imports);

	assert.equal(loaded.info.isPe32Plus, true);
	assert.equal(loaded.loadBase, 0x0040_0000);
	assert.equal(loaded.relocationsApplied, 1);

	// Verify DIR64 relocation rebased 0x1_4000_2008 -> 0x0040_2008
	const relocatedPtr = mem.readU64(loaded.loadBase + rdataRva);
	assert.equal(relocatedPtr, 0x0000_0000_0040_2008n);

	// Verify 64-bit IAT slot was patched with synthetic HLE thunk address
	const exitIatRva = iatSlots.get('kernel32.dll!ExitProcess');
	const patchedThunk = mem.readU64(loaded.loadBase + exitIatRva);
	const entry = imports.resolve(Number(patchedThunk));
	assert.equal(entry?.dllName, 'kernel32.dll');
	assert.equal(entry?.funcName, 'ExitProcess');

	// Verify TEB64 at GS:[0x30] (self) and GS:[0x60] (PEB64)
	assert.equal(mem.readU64(TEB_ADDR + 0x30), BigInt(TEB_ADDR));
	assert.equal(mem.readU64(TEB_ADDR + 0x60), BigInt(PEB_ADDR));
	assert.equal(mem.readU64(PEB_ADDR + 0x10), BigInt(loaded.loadBase));
});

test('X64HleCpu executes REX, RIP-relative loads, GS: TEB64 reads, and Windows x64 fastcall ABI', () => {
	const mem = new GuestMemory();
	mem.initTebPeb64(0x0040_0000, 1234, 5678);
	const cpu = new X64HleCpu(mem);

	// Place a 64-bit constant at 0x0040_1100 and code at 0x0040_1000:
	//   mov rax, gs:[0x30]              ; 65 48 8b 04 25 30 00 00 00
	//   mov r8,  gs:[0x60]              ; 65 4c 8b 04 25 60 00 00 00
	//   mov r9,  [rip + disp32]         ; 4c 8b 0d <disp32>  (loads from 0x401100)
	//   add rax, r9                     ; 4c 01 c8
	//   int3                            ; cc
	const codeAddr = 0x0040_1000;
	const dataAddr = 0x0040_1100;
	mem.ensureCapacity(0x0041_0000);
	mem.writeU64(dataAddr, 0x0000_0001_0000_0020n);

	// Length of first two instructions: 9 + 9 = 18; third instruction is 7 bytes -> next RIP = 0x401000 + 25 = 0x401019
	const disp = dataAddr - (codeAddr + 25);
	const code = new Uint8Array([
		0x65, 0x48, 0x8b, 0x04, 0x25, 0x30, 0x00, 0x00, 0x00,
		0x65, 0x4c, 0x8b, 0x04, 0x25, 0x60, 0x00, 0x00, 0x00,
		0x4c, 0x8b, 0x0d, disp & 0xff, (disp >> 8) & 0xff, (disp >> 16) & 0xff, (disp >> 24) & 0xff,
		0x4c, 0x01, 0xc8,
		0xcc,
	]);
	mem.writeBytes(codeAddr, code);
	cpu.rip = BigInt(codeAddr);

	let hitInt3 = false;
	for (let i = 0; i < 10; i++) {
		const res = cpu.step();
		if (res.kind === 'int3') {
			hitInt3 = true;
			break;
		}
	}

	assert.equal(hitInt3, true);
	assert.equal(cpu.r8, BigInt(PEB_ADDR));
	assert.equal(cpu.r9, 0x0000_0001_0000_0020n);
	assert.equal(cpu.rax, BigInt(TEB_ADDR) + 0x0000_0001_0000_0020n);

	// Verify Windows x64 fastcall ABI: RCX, RDX, R8, R9, [RSP+0x28], [RSP+0x30]
	const sp = 0x001f_e000;
	cpu.rsp = BigInt(sp);
	cpu.rcx = 0x11n;
	cpu.rdx = 0x22n;
	cpu.r8 = 0x33n;
	cpu.r9 = 0x44n;
	mem.writeU64(sp + 0x00, 0x0040_9999n); // return RIP
	mem.writeU64(sp + 0x28, 0x55n); // 5th arg (after 32-byte shadow space)
	mem.writeU64(sp + 0x30, 0x66n); // 6th arg

	assert.equal(cpu.readArg64(0), 0x11n);
	assert.equal(cpu.readArg64(1), 0x22n);
	assert.equal(cpu.readArg64(2), 0x33n);
	assert.equal(cpu.readArg64(3), 0x44n);
	assert.equal(cpu.readArg64(4), 0x55n);
	assert.equal(cpu.readArg64(5), 0x66n);

	// returnX64 sets RAX, pops 8-byte RIP, and leaves caller-owned shadow/arg stack untouched
	cpu.returnX64(0x1234_5678_9abc_def0n);
	assert.equal(cpu.rax, 0x1234_5678_9abc_def0n);
	assert.equal(cpu.rip, 0x0040_9999n);
	assert.equal(cpu.rsp, BigInt(sp + 8));
});

test('E2E: synthetic PE32+ (AMD64) binary calls GetStdHandle, WriteFile, and ExitProcess(42) in X86HleKernel', async () => {
	const msg = 'Hello from AMD64 PE32+ HLE!\n';
	const rdataPayload = enc.encode(msg);

	// Assemble x64 code:
	//   sub rsp, 0x38                       ; 48 83 ec 38 (32B shadow + 5th arg + 8B written + 16B align)
	//   mov ecx, -11                        ; b9 f5 ff ff ff (STD_OUTPUT_HANDLE)
	//   call qword ptr [rip + disp_GetStd]  ; ff 15 <disp32>
	//   mov rcx, rax                        ; 48 89 c1 (hFile)
	//   lea rdx, [rip + disp_msg]           ; 48 8d 15 <disp32> (lpBuffer)
	//   mov r8d, msg.length                 ; 41 b8 <u32> (nNumberOfBytesToWrite)
	//   lea r9, [rsp + 0x28]                ; 4c 8d 4c 24 28 (lpNumberOfBytesWritten)
	//   mov qword ptr [rsp + 0x20], 0       ; 48 c7 44 24 20 00 00 00 00 (lpOverlapped = NULL)
	//   call qword ptr [rip + disp_Write]   ; ff 15 <disp32>
	//   mov ecx, 42                         ; b9 2a 00 00 00
	//   call qword ptr [rip + disp_Exit]    ; ff 15 <disp32>
	const probe = buildPe64({
		imports: [{ dll: 'kernel32.dll', funcs: ['GetStdHandle', 'WriteFile', 'ExitProcess'] }],
		rdataPayload,
	});
	const getStdRva = probe.iatSlots.get('kernel32.dll!GetStdHandle');
	const writeRva = probe.iatSlots.get('kernel32.dll!WriteFile');
	const exitRva = probe.iatSlots.get('kernel32.dll!ExitProcess');
	const textRva = probe.textRva;
	const msgRva = probe.rdataRva;

	const codeBytes = [];
	const pushBytes = (...arr) => codeBytes.push(...arr);
	const pushI32 = (v) => pushBytes(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
	const curRva = () => textRva + codeBytes.length;

	pushBytes(0x48, 0x83, 0xec, 0x38); // sub rsp, 0x38
	pushBytes(0xb9, 0xf5, 0xff, 0xff, 0xff); // mov ecx, -11
	pushBytes(0xff, 0x15);
	pushI32(getStdRva - (curRva() + 4)); // call [rip + GetStdHandle]
	pushBytes(0x48, 0x89, 0xc1); // mov rcx, rax
	pushBytes(0x48, 0x8d, 0x15);
	pushI32(msgRva - (curRva() + 4)); // lea rdx, [rip + msg]
	pushBytes(0x41, 0xb8);
	pushI32(rdataPayload.length); // mov r8d, msg.length
	pushBytes(0x4c, 0x8d, 0x4c, 0x24, 0x28); // lea r9, [rsp + 0x28]
	pushBytes(0x48, 0xc7, 0x44, 0x24, 0x20, 0x00, 0x00, 0x00, 0x00); // mov qword [rsp+0x20], 0
	pushBytes(0xff, 0x15);
	pushI32(writeRva - (curRva() + 4)); // call [rip + WriteFile]
	pushBytes(0xb9, 42, 0x00, 0x00, 0x00); // mov ecx, 42
	pushBytes(0xff, 0x15);
	pushI32(exitRva - (curRva() + 4)); // call [rip + ExitProcess]

	const { bytes } = buildPe64({
		imports: [{ dll: 'kernel32.dll', funcs: ['GetStdHandle', 'WriteFile', 'ExitProcess'] }],
		code: new Uint8Array(codeBytes),
		rdataPayload,
	});

	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, enableJit: false });
	const loaded = runner.loadExe('hello64.exe', bytes);
	assert.equal(runner.is64Bit, true);
	assert.equal(loaded.info.isPe32Plus, true);

	const res = await runner.runLoaded(10_000);
	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 42);
	assert.equal(res.stdout, msg);
});

async function tryFetchDwm(version) {
	const url = `https://pages.eli.gift/vibedos/dwm/${version}/dwm.exe`;
	try {
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), 5000);
		const res = await fetch(url, { signal: ctrl.signal });
		clearTimeout(timer);
		if (!res.ok) return null;
		return new Uint8Array(await res.arrayBuffer());
	} catch {
		return null;
	}
}

test('Real Windows 11 x64 PE32+ dwm.exe and Windows 10/7 x86 dwm.exe execute cleanly in X86HleKernel', async (t) => {
	const [win11Bytes, win10Bytes, win7Bytes] = await Promise.all([
		tryFetchDwm('win11'),
		tryFetchDwm('win10'),
		tryFetchDwm('win7'),
	]);
	if (!win11Bytes || !win10Bytes || !win7Bytes) {
		t.skip('Remote dwm.exe test binaries not reachable in this environment');
		return;
	}

	// 1. Real Windows 11 dwm.exe (AMD64 PE32+)
	{
		const kernel = new NtKernel(createMemoryFs());
		await kernel.init();
		const runner = new X86HleKernel({
			kernel,
			commandLine: 'C:\\Windows\\System32\\dwm.exe',
			enableJit: false,
		});
		const loaded = runner.loadExe('dwm.exe', win11Bytes);
		assert.equal(runner.is64Bit, true);
		assert.equal(loaded.info.isPe32Plus, true);
		assert.ok(loaded.relocationsApplied > 0, 'Windows 11 dwm.exe should apply DIR64 relocations');
		const res = await runner.runLoaded(50_000);
		assert.equal(res.exited, true);
		assert.equal(res.exitCode, 0);
		assert.ok(res.instructions > 1000);
	}

	// 2. Real Windows 10 dwm.exe (i386 PE32)
	{
		const kernel = new NtKernel(createMemoryFs());
		await kernel.init();
		const runner = new X86HleKernel({
			kernel,
			commandLine: 'C:\\Windows\\System32\\dwm.exe',
			enableJit: false,
		});
		const loaded = runner.loadExe('dwm.exe', win10Bytes);
		assert.equal(runner.is64Bit, false);
		assert.equal(loaded.info.isPe32Plus, false);
		const res = await runner.runLoaded(50_000);
		assert.equal(res.exited, true);
		assert.equal(res.exitCode, 0);
		assert.ok(res.instructions > 1000);
	}

	// 3. Real Windows 7 dwm.exe (i386 PE32)
	{
		const kernel = new NtKernel(createMemoryFs());
		await kernel.init();
		const runner = new X86HleKernel({
			kernel,
			commandLine: 'C:\\Windows\\System32\\dwm.exe',
			enableJit: false,
		});
		runner.loadExe('dwm.exe', win7Bytes);
		const res = await runner.runLoaded(50_000);
		assert.equal(res.exited, true);
		assert.ok(res.instructions > 2000);
		assert.ok(res.windowTree.windows.length >= 1, 'Windows 7 dwm.exe should create its Dwm window');
	}
});

test('GuestMemory.heapAlloc preserves 16-byte alignment for x64 movdqa after large allocations', () => {
	const mem = new GuestMemory();
	mem.initTebPeb64(0x0040_0000, 1234, 5678);
	const cpu = new X64HleCpu(mem);

	// Odd multiple of 8 (> 4096 bytes) previously knocked heapCursor to +8 mod 16,
	// making subsequent HeapAlloc returns fault on SSE movdqa [rax], xmm1.
	const large1 = mem.heapAlloc(0x1008, false);
	const small = mem.heapAlloc(0x80, false);
	const large2 = mem.heapAlloc(0x2008, false);
	assert.equal(large1 & 0xf, 0);
	assert.equal(small & 0xf, 0);
	assert.equal(large2 & 0xf, 0);

	// Split a freed large block with another odd multiple of 8 and check the remainder.
	mem.heapFree(large2);
	const splitA = mem.heapAlloc(0x1008, false);
	const splitB = mem.heapAlloc(0x1000, false);
	assert.equal(splitA & 0xf, 0);
	assert.equal(splitB & 0xf, 0);

	// Fill target buffer with non-zero bytes, then execute pxor xmm1, xmm1; movdqa [rax], xmm1; int3.
	mem.writeBytes(small, new Uint8Array(16).fill(0xaa));
	const codeAddr = 0x0040_1000;
	mem.ensureCapacity(0x0041_0000);
	mem.writeBytes(codeAddr, new Uint8Array([0x66, 0x0f, 0xef, 0xc9, 0x66, 0x0f, 0x7f, 0x08, 0xcc]));
	cpu.rax = BigInt(small);
	cpu.rip = BigInt(codeAddr);

	let hitInt3 = false;
	for (let i = 0; i < 10; i++) {
		const res = cpu.step();
		if (res.kind === 'int3') {
			hitInt3 = true;
			break;
		}
	}
	assert.equal(hitInt3, true);
	assert.deepEqual(Array.from(mem.readBytes(small, 16)), new Array(16).fill(0));
});

test('x64 OUTSD/OUTSW (0x6F) faults with #GP(0) when CPL > IOPL without IOPB and completes when IOPL permits', () => {
	const mem = new GuestMemory();
	mem.initTebPeb64(0x0040_0000, 1234, 5678);
	const cpu = new X64HleCpu(mem);

	const codeAddr = 0x0040_1000;
	const dataAddr = 0x0040_1100;
	mem.ensureCapacity(0x0041_0000);
	mem.writeU32(dataAddr, 0x1234_5678);
	// outsd (6f), outsw (66 6f), int3 (cc)
	mem.writeBytes(codeAddr, new Uint8Array([0x6f, 0x66, 0x6f, 0xcc]));

	// Privileged user-mode case: CPL=3, IOPL=0, no TSS I/O bitmap -> #GP(0).
	cpu.engine.cpl = 3;
	cpu.rflags = 0x202n;
	cpu.rsi = BigInt(dataAddr);
	cpu.rdx = 0x80n;
	cpu.rip = BigInt(codeAddr);
	assert.throws(
		() => cpu.step(),
		(err) => err && err.name === 'X64Fault' && err.vector === 13 && err.errorCode === 0,
	);

	// Permitted case: IOPL=3 allows OUTSD (advances RSI by 4) and 16-bit OUTSW (advances RSI by 2).
	cpu.rflags = 0x3202n;
	cpu.rsi = BigInt(dataAddr);
	cpu.rdx = 0x80n;
	cpu.rip = BigInt(codeAddr);
	assert.equal(cpu.step().kind, 'ok');
	assert.equal(cpu.rsi, BigInt(dataAddr + 4));
	assert.equal(cpu.step().kind, 'ok');
	assert.equal(cpu.rsi, BigInt(dataAddr + 6));
	assert.equal(cpu.step().kind, 'int3');
});

test('E2E: x64 INT 3 dispatches EXCEPTION_BREAKPOINT to AddVectoredExceptionHandler and resumes execution', async () => {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({
		kernel,
		commandLine: 'C:\\veh_bp_test.exe',
		enableJit: false,
	});

	const imports = [
		{
			dll: 'kernel32.dll',
			funcs: ['AddVectoredExceptionHandler', 'RemoveVectoredExceptionHandler', 'ExitProcess'],
		},
	];
	const rdataPayload = new Uint8Array(0x10); // +0x00: observed ExceptionCode, +0x08: observed ExceptionAddress
	const probe = buildPe64({ imports, rdataPayload });
	const addRva = probe.iatSlots.get('kernel32.dll!AddVectoredExceptionHandler');
	const remRva = probe.iatSlots.get('kernel32.dll!RemoveVectoredExceptionHandler');
	const exitRva = probe.iatSlots.get('kernel32.dll!ExitProcess');
	const textRva = probe.textRva;
	const obsCodeRva = probe.rdataRva;
	const obsAddrRva = probe.rdataRva + 0x08;

	const code = new Uint8Array(0x100);
	const dv = new DataView(code.buffer);
	let o = 0;
	const emit = (...bs) => { for (const b of bs) code[o++] = b; };
	const emitRel = (targetRva) => {
		dv.setInt32(o, targetRva - (textRva + o + 4), true);
		o += 4;
	};

	// Entry (textRva): register VEH handler, trigger INT 3 (handled -> sets rax=0x1337, rip+=1),
	// remove VEH handler, exit with rax.
	emit(0x48, 0x83, 0xec, 0x28);                   // sub rsp, 0x28
	emit(0xb9, 0x01, 0x00, 0x00, 0x00);             // mov ecx, 1 (First = TRUE)
	emit(0x48, 0x8d, 0x15); emitRel(textRva + 0x80);// lea rdx, [rip + veh]
	emit(0xff, 0x15); emitRel(addRva);              // call [rip + AddVectoredExceptionHandler]
	emit(0x49, 0x89, 0xc4);                         // mov r12, rax
	const int3Rva = textRva + o;
	emit(0xcc);                                     // int3
	emit(0x4c, 0x89, 0xe1);                         // mov rcx, r12
	emit(0x49, 0x89, 0xc5);                         // mov r13, rax
	emit(0xff, 0x15); emitRel(remRva);              // call [rip + RemoveVectoredExceptionHandler]
	emit(0x4c, 0x89, 0xe9);                         // mov rcx, r13
	emit(0xff, 0x15); emitRel(exitRva);             // call [rip + ExitProcess]
	emit(0xc3);

	// VEH handler (textRva + 0x80): record ExceptionCode & ExceptionAddress, bump Rip by 1, set Rax=0x1337, return -1.
	o = 0x80;
	emit(0x4c, 0x8b, 0x01);                         // mov r8, [rcx + 0x00] (ExceptionRecord)
	emit(0x4c, 0x8b, 0x49, 0x08);                   // mov r9, [rcx + 0x08] (ContextRecord)
	emit(0x41, 0x8b, 0x00);                         // mov eax, [r8 + 0x00] (ExceptionCode)
	emit(0x89, 0x05); emitRel(obsCodeRva);          // mov [rip + obs_code], eax
	emit(0x4d, 0x8b, 0x50, 0x10);                   // mov r10, [r8 + 0x10] (ExceptionAddress)
	emit(0x4c, 0x89, 0x15); emitRel(obsAddrRva);    // mov [rip + obs_addr], r10
	emit(0x49, 0x83, 0x81, 0xf8, 0x00, 0x00, 0x00, 0x01); // add qword [r9 + 0xf8], 1 (Rip += 1)
	emit(0x49, 0xc7, 0x81, 0x78, 0x00, 0x00, 0x00, 0x37, 0x13, 0x00, 0x00); // mov qword [r9 + 0x78], 0x1337
	emit(0xb8, 0xff, 0xff, 0xff, 0xff);             // mov eax, -1 (EXCEPTION_CONTINUE_EXECUTION)
	emit(0xc3);                                     // ret

	const { bytes } = buildPe64({ imports, code, rdataPayload });
	const loaded = runner.loadExe('veh_bp_test.exe', bytes);
	const res = await runner.runLoaded(5_000);
	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 0x1337);
	assert.equal(runner.mem.readU32(loaded.loadBase + obsCodeRva), 0x8000_0003);
	assert.equal(runner.mem.readU64(loaded.loadBase + obsAddrRva), BigInt(loaded.loadBase + int3Rva));
});

test('PEB64->Ldr populates InLoadOrder/InMemoryOrder/InInitializationOrder lists and x64 callback return address is readable', async () => {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({
		kernel,
		commandLine: 'C:\\ldr_check.exe',
		enableJit: false,
	});

	// Entry reads return address from [rsp], reads [ret - 0x128] (must not OOB fault),
	// reads PEB64->Ldr->InLoadOrderModuleList.Flink, stores DllBase into rdata[0], returns 1.
	const rdataPayload = new Uint8Array(0x10);
	const probe = buildPe64({
		imports: [{ dll: 'kernel32.dll', funcs: ['ExitProcess'] }],
		rdataPayload,
	});
	const exitRva = probe.iatSlots.get('kernel32.dll!ExitProcess');
	const textRva = probe.textRva;
	const outBaseRva = probe.rdataRva;
	const outProbeRva = probe.rdataRva + 8;

	const code = new Uint8Array(0x80);
	const dv = new DataView(code.buffer);
	let o = 0;
	const emit = (...bs) => { for (const b of bs) code[o++] = b; };
	const emitRel = (targetRva) => {
		dv.setInt32(o, targetRva - (textRva + o + 4), true);
		o += 4;
	};
	// Callback target at textRva + 0x40: reads [rsp], then [ret - 0x128], saves to outProbeRva, returns 7.
	emit(0x48, 0x83, 0xec, 0x28);                   // sub rsp, 0x28
	emit(0x65, 0x48, 0x8b, 0x04, 0x25, 0x60, 0x00, 0x00, 0x00); // mov rax, gs:[0x60] (PEB64)
	emit(0x48, 0x8b, 0x40, 0x18);                   // mov rax, [rax + 0x18] (Ldr)
	emit(0x48, 0x8b, 0x40, 0x10);                   // mov rax, [rax + 0x10] (InLoadOrderModuleList.Flink)
	emit(0x48, 0x8b, 0x40, 0x30);                   // mov rax, [rax + 0x30] (DllBase)
	emit(0x48, 0x89, 0x05); emitRel(outBaseRva);    // mov [rip + outBase], rax
	emit(0xb9, 0x00, 0x00, 0x00, 0x00);             // mov ecx, 0
	emit(0xff, 0x15); emitRel(exitRva);             // call [rip + ExitProcess]

	o = 0x40;
	emit(0x4c, 0x8b, 0x14, 0x24);                   // mov r10, [rsp]
	emit(0x4d, 0x8b, 0x92, 0xd8, 0xfe, 0xff, 0xff); // mov r10, [r10 - 0x128]
	emit(0x4c, 0x89, 0x15); emitRel(outProbeRva);   // mov [rip + outProbe], r10
	emit(0xb8, 0x07, 0x00, 0x00, 0x00);             // mov eax, 7
	emit(0xc3);                                     // ret

	const { bytes } = buildPe64({
		imports: [{ dll: 'kernel32.dll', funcs: ['ExitProcess'] }],
		code,
		rdataPayload,
	});
	const loaded = runner.loadExe('ldr_check.exe', bytes);

	const ldrAddr = Number(runner.mem.readU64(PEB_ADDR + 0x18));
	assert.equal(ldrAddr, PEB_ADDR + 0x400);
	const firstLoad = Number(runner.mem.readU64(ldrAddr + 0x10));
	assert.notEqual(firstLoad, ldrAddr + 0x10);
	assert.equal(runner.mem.readU64(firstLoad + 0x30), BigInt(loaded.loadBase));

	const cbRet = await runner.x64Cpu.callGuestX64Async(loaded.loadBase + textRva + 0x40, []);
	assert.equal(cbRet, 7);
	assert.equal(runner.mem.readU64(loaded.loadBase + outProbeRva), 0x9090_9090_9090_9090n);

	const res = await runner.runLoaded(5_000);
	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 0);
	assert.equal(runner.mem.readU64(loaded.loadBase + outBaseRva), BigInt(loaded.loadBase));
});

test('classifyX64FaultStatus maps privileged #GP(0) opcodes to STATUS_PRIVILEGED_INSTRUCTION (0xC0000096)', () => {
	const mem = new GuestMemory();
	const addr = 0x0040_1000;
	mem.ensureCapacity(0x0040_2000);

	// Privileged opcodes with #GP(0) -> STATUS_PRIVILEGED_INSTRUCTION (0xC0000096)
	const privSamples = [
		[0x6c],             // INSB
		[0x6d],             // INSD
		[0x6e],             // OUTSB
		[0x6f],             // OUTSD
		[0x66, 0x6f],       // OUTSW
		[0xf3, 0x6f],       // REP OUTSD
		[0xfa],             // CLI
		[0xfb],             // STI
		[0xf4],             // HLT
		[0x0f, 0x32],       // RDMSR
	];
	for (const bytes of privSamples) {
		mem.writeBytes(addr, new Uint8Array(bytes));
		assert.equal(classifyX64FaultStatus(mem, 13, 0, addr), 0xc000_0096);
	}

	// Non-zero error code or non-privileged opcode -> STATUS_ACCESS_VIOLATION (0xC0000005)
	mem.writeBytes(addr, new Uint8Array([0x6f]));
	assert.equal(classifyX64FaultStatus(mem, 13, 0x80, addr), 0xc000_0005);
	mem.writeBytes(addr, new Uint8Array([0x89, 0x01])); // mov [rcx], eax
	assert.equal(classifyX64FaultStatus(mem, 13, 0, addr), 0xc000_0005);
	assert.equal(classifyX64FaultStatus(mem, 14, 0, addr), 0xc000_0005);
	assert.equal(classifyX64FaultStatus(mem, 0, undefined, addr), 0xc000_0094);
	assert.equal(classifyX64FaultStatus(mem, 6, undefined, addr), 0xc000_001d);
});

test('E2E: unhandled INT 3 padding halts x64 runFrame instead of sliding into ASCII OUTSD #GP(0)', async () => {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({
		kernel,
		commandLine: 'C:\\int3_pad.exe',
		enableJit: false,
	});

	// Mimic RobloxPlayerBeta.exe entry stub: 16x INT 3, zero padding, then "RobloxPlayerBeta.dll" (0x52 0x6f = push rdx; outsd).
	const code = new Uint8Array(0x40);
	code.fill(0xcc, 0, 16);
	// 0x10..0x27 stay 0x00 (add [rax], al)
	const ascii = new TextEncoder().encode('RobloxPlayerBeta.dll');
	code.set(ascii, 0x28);

	const { bytes } = buildPe64({ code });
	const loaded = runner.loadExe('int3_pad.exe', bytes);
	const startRip = loaded.entryPoint;

	const f0 = await runner.runFrame(10_000, 1000);
	assert.equal(f0.halted, true);
	// Must halt on the very first unhandled INT 3 instead of continuing across frames into OUTSD.
	assert.equal(runner.x64Cpu.eip, (startRip + 1) >>> 0);

	const f1 = await runner.runFrame(10_000, 1000);
	assert.equal(f1.halted, true);
	assert.equal(runner.x64Cpu.eip, (startRip + 1) >>> 0);
});

test('X64HleCpu raises #PF (vector 14, CR2=RIP) when execution falls past a mapped section into unallocated memory', () => {
	const mem = new GuestMemory(64, 128);
	mem.initTebPeb64(0x0040_0000, 1234, 5678);
	const cpu = new X64HleCpu(mem);

	const sectionSize = 0x30000;
	const mapped = mem.virtualAlloc(0, sectionSize, 0x3000, 0x40);
	assert.ok(mapped >= 0x0080_0000);
	const endAddr = (mapped + sectionSize) >>> 0;
	assert.equal(mem.isAllocatedCodeAddress(mapped), true);
	assert.equal(mem.isAllocatedCodeAddress(endAddr - 2), true);
	assert.equal(mem.isAllocatedCodeAddress(endAddr), false);

	// Place CPUID (0F A2) in the last two bytes of the mapped section.
	mem.writeBytes(endAddr - 2, new Uint8Array([0x0f, 0xa2]));
	cpu.rip = BigInt(endAddr - 2);
	cpu.rax = 0n;
	assert.equal(cpu.step().kind, 'ok');
	assert.equal(cpu.rip, BigInt(endAddr));

	// runBurst must decline to execute unallocated memory.
	assert.equal(cpu.runBurst(100), 0);

	// step() must fault with #PF (vector 14, errorCode 0x14, cr2 = endAddr) instead of running zeroed bytes.
	assert.throws(
		() => cpu.step(),
		(err) => err && err.name === 'X64Fault' && err.vector === 14 && err.errorCode === 0x14 && err.cr2 === BigInt(endAddr),
	);
});

test('x64 cooperative CreateThread worker receives Windows x64 ABI (RCX=param, RSP%16==8, GS=TEB64) and restores caller context', async () => {
	const kernel = new NtKernel();
	const runner = new X86HleKernel({ kernel, memoryMb: 64, maxMemoryMb: 128 });
	runner.mem.initTebPeb64(0x0040_0000, 1234, 5678);
	const x64 = new X64HleCpu(runner.mem);
	runner.x64Cpu = x64;

	const codeAddr = runner.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	const outAddr = runner.mem.virtualAlloc(0, 0x1000, 0x3000, 0x04);
	assert.ok(codeAddr !== 0 && outAddr !== 0);

	// mov rax, imm64 (outAddr)
	// mov [rax+0x00], rcx      ; param
	// mov [rax+0x08], rsp      ; entry RSP
	// mov rdx, gs:[0x30]       ; TEB64 self pointer
	// mov [rax+0x10], rdx
	// mov rdx, gs:[0x60]       ; PEB64 pointer
	// mov [rax+0x18], rdx
	// mov [rsp+0x08], rcx      ; write shadow space slot 0
	// mov eax, 0x42
	// ret
	const b = [];
	const push = (...bytes) => b.push(...bytes);
	const pushU64 = (v) => {
		const buf = new Uint8Array(8);
		new DataView(buf.buffer).setBigUint64(0, BigInt(v), true);
		b.push(...buf);
	};
	push(0x48, 0xb8); pushU64(outAddr);             // mov rax, outAddr
	push(0x48, 0x89, 0x08);                         // mov [rax], rcx
	push(0x48, 0x89, 0x60, 0x08);                   // mov [rax+8], rsp
	push(0x65, 0x48, 0x8b, 0x14, 0x25, 0x30, 0, 0, 0); // mov rdx, gs:[0x30]
	push(0x48, 0x89, 0x50, 0x10);                   // mov [rax+0x10], rdx
	push(0x65, 0x48, 0x8b, 0x14, 0x25, 0x60, 0, 0, 0); // mov rdx, gs:[0x60]
	push(0x48, 0x89, 0x50, 0x18);                   // mov [rax+0x18], rdx
	push(0x48, 0x89, 0x4c, 0x24, 0x08);             // mov [rsp+8], rcx
	push(0xb8, 0x42, 0x00, 0x00, 0x00);             // mov eax, 0x42
	push(0xc3);                                     // ret
	runner.mem.writeBytes(codeAddr, new Uint8Array(b));

	const savedRip = 0x1234_5678n;
	const savedRsp = 0x001f_f000n;
	const savedRcx = 0xdead_beefn;
	const savedGs = BigInt(TEB_ADDR >>> 0);
	x64.rip = savedRip;
	x64.rsp = savedRsp;
	x64.rcx = savedRcx;
	x64.gsBase = savedGs;

	const param = 0x1234_5678;
	const thread = runner.threads.createThread(codeAddr, param);
	const exitCode = await runner.threads.runThreadCooperative(thread);

	assert.equal(exitCode, 0x42);
	assert.equal(runner.mem.readU64(outAddr + 0x00), BigInt(param));
	const entryRsp = runner.mem.readU64(outAddr + 0x08);
	assert.equal(entryRsp % 16n, 8n);
	assert.ok(entryRsp >= BigInt(thread.stackLimit >>> 0) && entryRsp <= BigInt(thread.stackBase >>> 0));
	assert.equal(runner.mem.readU64(outAddr + 0x10), BigInt(thread.tebAddr >>> 0));
	assert.equal(runner.mem.readU64(outAddr + 0x18), BigInt(PEB_ADDR >>> 0));
	assert.equal(x64.rip, savedRip);
	assert.equal(x64.rsp, savedRsp);
	assert.equal(x64.rcx, savedRcx);
	assert.equal(x64.gsBase, savedGs);
});

test('PE64 defBoth coverage for SRWLock and ConditionVariable including SleepConditionVariableSRW', async () => {
	const { lookupCoverage, runCoverage } = await import('./apiCoverage.ts');

	const expected = [
		'InitializeConditionVariable',
		'WakeConditionVariable',
		'WakeAllConditionVariable',
		'SleepConditionVariableCS',
		'SleepConditionVariableSRW',
		'InitializeSRWLock',
		'AcquireSRWLockExclusive',
		'AcquireSRWLockShared',
		'ReleaseSRWLockExclusive',
		'ReleaseSRWLockShared',
		'TryAcquireSRWLockExclusive',
		'TryAcquireSRWLockShared',
	];
	for (const fn of expected) {
		for (const dll of ['kernel32.dll', 'kernelbase.dll']) {
			const entry = lookupCoverage(dll, fn);
			assert.ok(entry, `missing coverage entry for ${dll}!${fn}`);
			assert.equal(entry.x64, true, `${dll}!${fn} must be registered with defBoth (x64: true)`);
		}
	}

	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, enableJit: false });
	const mem = runner.mem;
	const x64 = new X64HleCpu(mem);
	const win32 = runner.win32;
	const stack = mem.heapAlloc(0x2000, true);
	const retStub = mem.heapAlloc(16, true);
	const cv = mem.heapAlloc(8, true);
	const srw = mem.heapAlloc(8, true);
	const cs = mem.heapAlloc(40, true);
	mem.writeU64(cv, 0x1122_3344_5566_7788n);
	mem.writeU64(srw, 0x8877_6655_4433_2211n);

	const callX64 = async (fn, args = []) => {
		const sp = stack + 0x1000;
		x64.rsp = BigInt(sp);
		mem.writeU64(sp, BigInt(retStub));
		if (args.length > 0) x64.rcx = BigInt(args[0] >>> 0);
		if (args.length > 1) x64.rdx = BigInt(args[1] >>> 0);
		if (args.length > 2) x64.r8 = BigInt(args[2] >>> 0);
		if (args.length > 3) x64.r9 = BigInt(args[3] >>> 0);
		x64.rax = 0xdeadn;
		const entry = lookupCoverage('kernel32.dll', fn);
		await runCoverage(entry, win32, x64, 'kernel32.dll', fn);
		return Number(x64.rax & 0xffff_ffffn);
	};

	assert.equal(await callX64('InitializeConditionVariable', [cv]), 0);
	assert.equal(mem.readU64(cv), 0n);
	assert.equal(await callX64('InitializeSRWLock', [srw]), 0);
	assert.equal(mem.readU64(srw), 0n);

	assert.equal(await callX64('AcquireSRWLockExclusive', [srw]), 0);
	assert.equal(await callX64('ReleaseSRWLockExclusive', [srw]), 0);
	assert.equal(await callX64('AcquireSRWLockShared', [srw]), 0);
	assert.equal(await callX64('ReleaseSRWLockShared', [srw]), 0);
	assert.equal(await callX64('TryAcquireSRWLockExclusive', [srw]), 1);
	assert.equal(await callX64('TryAcquireSRWLockShared', [srw]), 1);

	// Null pointer returns FALSE with ERROR_INVALID_PARAMETER (87)
	assert.equal(await callX64('SleepConditionVariableSRW', [0, srw, 10, 0]), 0);
	assert.equal(mem.getLastError(), 87);
	assert.equal(await callX64('SleepConditionVariableCS', [cv, 0, 10]), 0);
	assert.equal(mem.getLastError(), 87);

	// Zero timeout returns FALSE with ERROR_TIMEOUT (1460)
	assert.equal(await callX64('SleepConditionVariableSRW', [cv, srw, 0, 0]), 0);
	assert.equal(mem.getLastError(), 1460);
	assert.equal(await callX64('SleepConditionVariableCS', [cv, cs, 0]), 0);
	assert.equal(mem.getLastError(), 1460);

	// WakeConditionVariable / WakeAllConditionVariable bump sequence word
	assert.equal(await callX64('WakeConditionVariable', [cv]), 0);
	assert.equal(mem.readU32(cv), 1);
	assert.equal(await callX64('WakeAllConditionVariable', [cv]), 0);
	assert.equal(mem.readU32(cv), 2);

	// Cooperative thread parks on SleepConditionVariableSRW and wakes on WakeAllConditionVariable
	const worker = win32.threads.createThread(retStub, 0);
	const savedTid = win32.threads.currentTid;
	win32.threads.currentTid = worker.tid;
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	await callX64('SleepConditionVariableSRW', [cv, srw, 1000, 1]);
	assert.equal(win32.yieldCooperativeThread, true);
	assert.equal(win32.threads.hasWaitBlockedCooperativeThread(savedTid), true);

	// Wake from main thread sets yieldMainThread and bumps seq
	win32.threads.currentTid = savedTid;
	win32.inCooperativeThread = false;
	win32.yieldMainThread = false;
	await callX64('WakeAllConditionVariable', [cv]);
	assert.equal(mem.readU32(cv), 3);
	assert.equal(win32.yieldMainThread, true);

	// Resume cooperative thread: detects seq change and returns TRUE (1)
	win32.threads.currentTid = worker.tid;
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	const woken = await callX64('SleepConditionVariableSRW', [cv, srw, 1000, 1]);
	assert.equal(woken, 1);
	assert.equal(win32.yieldCooperativeThread, false);
	win32.threads.currentTid = savedTid;
	win32.inCooperativeThread = false;
});

test('PE64 defBoth coverage for WaitOnAddress, WakeByAddressSingle, and WakeByAddressAll', async () => {
	const { lookupCoverage, runCoverage } = await import('./apiCoverage.ts');

	for (const fn of ['WaitOnAddress', 'WakeByAddressSingle', 'WakeByAddressAll']) {
		for (const dll of ['kernel32.dll', 'kernelbase.dll']) {
			const entry = lookupCoverage(dll, fn);
			assert.ok(entry, `missing coverage entry for ${dll}!${fn}`);
			assert.equal(entry.x64, true, `${dll}!${fn} must be registered with defBoth (x64: true)`);
		}
	}

	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, enableJit: false });
	const mem = runner.mem;
	const x64 = new X64HleCpu(mem);
	const win32 = runner.win32;
	const stack = mem.heapAlloc(0x2000, true);
	const retStub = mem.heapAlloc(16, true);
	const valPtr = mem.heapAlloc(8, true);
	const cmpPtr = mem.heapAlloc(8, true);

	const callX64 = async (fn, args = []) => {
		const sp = stack + 0x1000;
		x64.rsp = BigInt(sp);
		mem.writeU64(sp, BigInt(retStub));
		if (args.length > 0) x64.rcx = BigInt(args[0] >>> 0);
		if (args.length > 1) x64.rdx = BigInt(args[1] >>> 0);
		if (args.length > 2) x64.r8 = BigInt(args[2] >>> 0);
		if (args.length > 3) x64.r9 = BigInt(args[3] >>> 0);
		x64.rax = 0xdeadn;
		const entry = lookupCoverage('kernel32.dll', fn);
		await runCoverage(entry, win32, x64, 'kernel32.dll', fn);
		return Number(x64.rax & 0xffff_ffffn);
	};

	// Invalid arguments return FALSE with ERROR_INVALID_PARAMETER (87)
	assert.equal(await callX64('WaitOnAddress', [0, cmpPtr, 4, 10]), 0);
	assert.equal(mem.getLastError(), 87);
	assert.equal(await callX64('WaitOnAddress', [valPtr, 0, 4, 10]), 0);
	assert.equal(mem.getLastError(), 87);
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 3, 10]), 0);
	assert.equal(mem.getLastError(), 87);

	// Different values return TRUE immediately for sizes 1, 2, 4, 8
	mem.writeU64(valPtr, 0x0102_0304_0506_0708n);
	mem.writeU64(cmpPtr, 0x0102_0304_0506_0709n);
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 1, 0]), 1);
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 2, 0]), 1);
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 4, 0]), 1);
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 8, 0]), 1);

	// Equal values with zero timeout return FALSE with ERROR_TIMEOUT (1460)
	mem.writeU64(cmpPtr, 0x0102_0304_0506_0708n);
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 4, 0]), 0);
	assert.equal(mem.getLastError(), 1460);
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 8, 0]), 0);
	assert.equal(mem.getLastError(), 1460);

	// Cooperative worker parks when equal; WakeByAddressSingle wakes one waiter
	const w1 = win32.threads.createThread(retStub, 0);
	const w2 = win32.threads.createThread(retStub, 0);
	const savedTid = win32.threads.currentTid;

	win32.threads.currentTid = w1.tid;
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	await callX64('WaitOnAddress', [valPtr, cmpPtr, 4, 1000]);
	assert.equal(win32.yieldCooperativeThread, true);

	win32.threads.currentTid = w2.tid;
	win32.yieldCooperativeThread = false;
	await callX64('WaitOnAddress', [valPtr, cmpPtr, 4, 1000]);
	assert.equal(win32.yieldCooperativeThread, true);

	win32.threads.currentTid = savedTid;
	win32.inCooperativeThread = false;
	win32.yieldMainThread = false;
	await callX64('WakeByAddressSingle', [valPtr]);
	assert.equal(win32.yieldMainThread, true);

	win32.threads.currentTid = w1.tid;
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 4, 1000]), 1);
	assert.equal(win32.yieldCooperativeThread, false);

	// w2 is still parked until WakeByAddressAll
	win32.threads.currentTid = w2.tid;
	win32.yieldCooperativeThread = false;
	await callX64('WaitOnAddress', [valPtr, cmpPtr, 4, 1000]);
	assert.equal(win32.yieldCooperativeThread, true);

	win32.threads.currentTid = savedTid;
	win32.inCooperativeThread = false;
	await callX64('WakeByAddressAll', [valPtr]);

	win32.threads.currentTid = w2.tid;
	win32.inCooperativeThread = true;
	win32.yieldCooperativeThread = false;
	assert.equal(await callX64('WaitOnAddress', [valPtr, cmpPtr, 4, 1000]), 1);
	assert.equal(win32.yieldCooperativeThread, false);

	win32.threads.currentTid = savedTid;
	win32.inCooperativeThread = false;
});

test('PE64 getaddrinfo/GetAddrInfoW writes 48-byte x64 ADDRINFO struct without hitting heap canary', async () => {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, enableJit: false });
	const mem = runner.mem;
	const x64 = new X64HleCpu(mem);
	const win32 = runner.win32;
	const stack = mem.heapAlloc(0x2000, true);
	const retStub = mem.heapAlloc(16, true);
	const hostA = mem.allocStaticStringA('127.0.0.1');
	const svcA = mem.allocStaticStringA('443');
	const resPtr = mem.heapAlloc(8, true);
	mem.writeU64(resPtr, 0xffff_ffff_ffff_ffffn);

	const callWs2 = async (fn, args) => {
		const sp = stack + 0x1000;
		x64.rsp = BigInt(sp);
		mem.writeU64(sp, BigInt(retStub));
		if (args.length > 0) x64.rcx = BigInt(args[0] >>> 0);
		if (args.length > 1) x64.rdx = BigInt(args[1] >>> 0);
		if (args.length > 2) x64.r8 = BigInt(args[2] >>> 0);
		if (args.length > 3) x64.r9 = BigInt(args[3] >>> 0);
		const thunk = runner.imports.register('ws2_32.dll', fn).thunkAddr;
		await win32.dispatch(x64, thunk);
		return Number(x64.rax & 0xffff_ffffn);
	};

	assert.equal(await callWs2('getaddrinfo', [hostA, svcA, 0, resPtr]), 0);
	const ai64 = mem.readU64(resPtr);
	assert.ok(ai64 > 0n && ai64 < 0x1_0000_0000n, `expected 32-bit guest pointer, got 0x${ai64.toString(16)}`);
	const ai = Number(ai64) >>> 0;
	assert.equal(mem.readU32(ai + 0x00), 0); // ai_flags
	assert.equal(mem.readU32(ai + 0x04), 2); // AF_INET
	assert.equal(mem.readU32(ai + 0x08), 1); // SOCK_STREAM
	assert.equal(mem.readU32(ai + 0x0c), 6); // IPPROTO_TCP
	assert.equal(mem.readU64(ai + 0x10), 16n); // ai_addrlen (8-byte size_t)
	const canon = mem.readU64(ai + 0x18);
	const sockaddr = mem.readU64(ai + 0x20);
	const next = mem.readU64(ai + 0x28);
	assert.ok(canon > 0n && canon < 0x1_0000_0000n);
	assert.ok(sockaddr > 0n && sockaddr < 0x1_0000_0000n && sockaddr !== 0xdeadbeefcafebaben);
	assert.equal(next, 0n);
	assert.equal(mem.readU16(Number(sockaddr) >>> 0), 2); // AF_INET
	assert.equal(await callWs2('freeaddrinfo', [ai]), 0);
});

test('PE64 defBoth coverage for FreeLibraryAndExitThread exits worker with dwExitCode', async () => {
	const { lookupCoverage, runCoverage } = await import('./apiCoverage.ts');
	for (const dll of ['kernel32.dll', 'kernelbase.dll']) {
		const entry = lookupCoverage(dll, 'FreeLibraryAndExitThread');
		assert.ok(entry, `missing coverage entry for ${dll}!FreeLibraryAndExitThread`);
		assert.equal(entry.x64, true, `${dll}!FreeLibraryAndExitThread must be registered with defBoth (x64: true)`);
	}

	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, enableJit: false });
	const mem = runner.mem;
	const x64 = new X64HleCpu(mem);
	const win32 = runner.win32;
	const stack = mem.heapAlloc(0x2000, true);
	const retStub = mem.heapAlloc(16, true);
	const worker = win32.threads.createThread(retStub, 0);
	const savedTid = win32.threads.currentTid;

	win32.threads.currentTid = worker.tid;
	win32.inCooperativeThread = true;
	x64.rsp = BigInt(stack + 0x1000);
	mem.writeU64(stack + 0x1000, BigInt(retStub));
	x64.rcx = 0x12340000n; // hLibModule
	x64.rdx = 0x42n; // dwExitCode
	x64.halted = false;

	const entry = lookupCoverage('kernel32.dll', 'FreeLibraryAndExitThread');
	await runCoverage(entry, win32, x64, 'kernel32.dll', 'FreeLibraryAndExitThread');

	assert.equal(x64.halted, true);
	assert.equal(Number(x64.rax & 0xffff_ffffn), 0x42);
	const status = win32.threads.getExitCodeThread(worker.handle);
	assert.equal(status.ok, true);
	assert.equal(status.exitCode, 0x42);
	assert.equal(win32.exited, false);

	win32.threads.currentTid = savedTid;
	win32.inCooperativeThread = false;
});

test('PE64 defBoth coverage for Studio64 fallback APIs and x64 TRUSTEE_W/PHANDLE layouts', async () => {
	const { lookupCoverage, runCoverage } = await import('./apiCoverage.ts');
	const checks = [
		['kernel32.dll', 'LockFileEx'],
		['kernel32.dll', 'UnlockFileEx'],
		['kernel32.dll', 'K32GetProcessImageFileNameA'],
		['advapi32.dll', 'BuildTrusteeWithSidW'],
		['advapi32.dll', 'DuplicateToken'],
		['user32.dll', 'AddClipboardFormatListener'],
		['wintab32.dll', 'WTInfoW'],
		['wintab32.dll', 'WTOpenW'],
	];
	for (const [dll, fn] of checks) {
		const entry = lookupCoverage(dll, fn);
		assert.ok(entry, `missing coverage entry for ${dll}!${fn}`);
		assert.equal(entry.x64, true, `${dll}!${fn} must be registered with defBoth (x64: true)`);
	}

	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, commandLine: 'C:\\RobloxStudio64\\RobloxStudioBeta.exe', enableJit: false });
	const mem = runner.mem;
	const x64 = new X64HleCpu(mem);
	const win32 = runner.win32;
	const stack = mem.heapAlloc(0x2000, true);
	const retStub = mem.heapAlloc(16, true);

	const callX64 = async (dll, fn, args = []) => {
		const sp = stack + 0x1000;
		x64.rsp = BigInt(sp);
		mem.writeU64(sp, BigInt(retStub));
		if (args.length > 0) x64.rcx = BigInt(args[0]);
		if (args.length > 1) x64.rdx = BigInt(args[1]);
		if (args.length > 2) x64.r8 = BigInt(args[2]);
		if (args.length > 3) x64.r9 = BigInt(args[3]);
		x64.rax = 0xdeadn;
		const entry = lookupCoverage(dll, fn);
		await runCoverage(entry, win32, x64, dll, fn);
		return Number(x64.rax & 0xffff_ffffn);
	};

	// BuildTrusteeWithSidW x64 layout: 32 bytes, ptstrName at offset +24
	const pTrustee = mem.heapAlloc(32, true);
	for (let i = 0; i < 32; i += 4) mem.writeU32(pTrustee + i, 0xaaaaaaaa);
	assert.equal(await callX64('advapi32.dll', 'BuildTrusteeWithSidW', [pTrustee, 0x12345678]), 0);
	assert.equal(mem.readU32(pTrustee + 0), 0);
	assert.equal(mem.readU32(pTrustee + 16), 0);
	assert.equal(mem.readU64(pTrustee + 24), 0x12345678n);

	// DuplicateToken writes 8-byte PHANDLE on x64
	const pToken = mem.heapAlloc(8, true);
	mem.writeU64(pToken, 0xffff_ffff_ffff_ffffn);
	assert.equal(await callX64('advapi32.dll', 'DuplicateToken', [0x5555, 2, pToken]), 1);
	assert.equal(mem.readU64(pToken), 0x5555n);

	// K32GetProcessImageFileNameA returns NT device path without x86 callHle crash
	const pName = mem.heapAlloc(260, true);
	const written = await callX64('kernel32.dll', 'K32GetProcessImageFileNameA', [0xffff_ffff, pName, 260]);
	assert.ok(written > 0);
	assert.equal(mem.readCString(pName, 260), '\\Device\\HarddiskVolume1\\RobloxStudio64\\RobloxStudioBeta.exe');

	// wintab32 WTInfoW / WTOpenW report no tablet hardware cleanly
	assert.equal(await callX64('wintab32.dll', 'WTInfoW', [0, 0, 0]), 0);
	assert.equal(await callX64('wintab32.dll', 'WTOpenW', [0, 0, 0]), 0);

	// user32 AddClipboardFormatListener returns TRUE
	assert.equal(await callX64('user32.dll', 'AddClipboardFormatListener', [0x1000]), 1);
});

test('PE64 ws2_32 __WSAFDIsSet and WSAWaitForMultipleEvents use 8-byte handle stride', async () => {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, enableJit: false });
	const mem = runner.mem;
	const x64 = new X64HleCpu(mem);
	const win32 = runner.win32;
	const stack = mem.heapAlloc(0x2000, true);
	const retStub = mem.heapAlloc(16, true);

	const callWs2 = async (fn, args = []) => {
		const sp = stack + 0x1000;
		x64.rsp = BigInt(sp);
		mem.writeU64(sp, BigInt(retStub));
		if (args.length > 0) x64.rcx = BigInt(args[0]);
		if (args.length > 1) x64.rdx = BigInt(args[1]);
		if (args.length > 2) x64.r8 = BigInt(args[2]);
		if (args.length > 3) x64.r9 = BigInt(args[3]);
		const thunk = runner.imports.register('ws2_32.dll', fn).thunkAddr;
		await win32.dispatch(x64, thunk);
		return Number(x64.rax & 0xffff_ffffn);
	};

	// Win64 fd_set: fd_count at +0 (u32), 4-byte pad, SOCKET fd_array at +8 (8 bytes each)
	const fdSet = mem.heapAlloc(8 + 2 * 8, true);
	mem.writeU32(fdSet + 0, 2);
	mem.writeU64(fdSet + 8, 0x101n);
	mem.writeU64(fdSet + 16, 0x202n);
	assert.equal(await callWs2('__WSAFDIsSet', [0x101, fdSet]), 1);
	assert.equal(await callWs2('__WSAFDIsSet', [0x202, fdSet]), 1);
	assert.equal(await callWs2('__WSAFDIsSet', [0x303, fdSet]), 0);

	// WSAWaitForMultipleEvents: 2nd event is at lphEvents + 8 on x64
	const ev1 = await callWs2('WSACreateEvent', []);
	const ev2 = await callWs2('WSACreateEvent', []);
	assert.ok(ev1 > 0 && ev2 > 0);
	assert.equal(await callWs2('WSASetEvent', [ev2]), 1);
	const evArr = mem.heapAlloc(16, true);
	mem.writeU64(evArr + 0, BigInt(ev1));
	mem.writeU64(evArr + 8, BigInt(ev2));
	// Non-blocking poll (timeout=0) must return WSA_WAIT_EVENT_0 + 1 (index 1)
	assert.equal(await callWs2('WSAWaitForMultipleEvents', [2, evArr, 0, 0, 0]), 1);
});

test('X64HleCpu opt-in aotDispatcher intercepts runBurst/step and falls back cleanly on null or abort', () => {
	const mem = new GuestMemory();
	mem.initTebPeb64(0x0040_0000, 1234, 5678);
	const cpu = new X64HleCpu(mem);

	const codeAddr = mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	// mov eax, 0x11; ret
	mem.writeBytes(codeAddr, new Uint8Array([0xb8, 0x11, 0x00, 0x00, 0x00, 0xc3]));
	const haltAddr = mem.heapAlloc(16, true);
	mem.writeU8(haltAddr, 0xf4);
	const stack = mem.heapAlloc(0x1000, true) + 0x800;

	const calls = [];
	const mockResult = { returnedCleanly: true };
	const dispatcher = {
		enabled: true,
		tryDispatch(c, rip) {
			calls.push(rip);
			if (mockResult.returnedCleanly) {
				c.rax = 0x42n;
				c.rip = BigInt(haltAddr);
				return { returnedCleanly: true };
			}
			return { returnedCleanly: false };
		},
	};

	cpu.attachAotDispatcher(dispatcher);
	mem.writeU64(stack, BigInt(haltAddr));
	cpu.rsp = BigInt(stack);
	cpu.rip = BigInt(codeAddr);

	// 1. runBurst hits dispatcher cleanly
	assert.equal(cpu.runBurst(100), 1);
	assert.equal(cpu.rax, 0x42n);
	assert.equal(cpu.rip, BigInt(haltAddr));
	assert.equal(calls.length, 1);

	// 2. step hits dispatcher cleanly
	cpu.rip = BigInt(codeAddr);
	cpu.rax = 0n;
	assert.equal(cpu.step().kind, 'ok');
	assert.equal(cpu.rax, 0x42n);
	assert.equal(cpu.rip, BigInt(haltAddr));
	assert.equal(calls.length, 2);

	// 3. When dispatcher returns { returnedCleanly: false }, step falls through to real instruction execution
	mockResult.returnedCleanly = false;
	cpu.jitEnabled = false;
	cpu.rip = BigInt(codeAddr);
	cpu.rax = 0n;
	assert.equal(cpu.step().kind, 'ok');
	assert.equal(cpu.rax, 0x11n);
	assert.equal(calls.length, 3);

	// 4. When disabled or detached, dispatcher is never called
	dispatcher.enabled = false;
	cpu.rip = BigInt(codeAddr);
	cpu.rax = 0n;
	assert.equal(cpu.step().kind, 'ok');
	assert.equal(cpu.rax, 0x11n);
	assert.equal(calls.length, 3);
	cpu.attachAotDispatcher(null);
	assert.equal(cpu.aotDispatcher, null);
});

test('PE64 WebView2Engine uses 8-byte COM vtables, Win64 RECT*/XMM1 ABI, and callGuestX64Sync AddRef', async () => {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, enableJit: false });
	const mem = runner.mem;
	const x64 = new X64HleCpu(mem);
	runner.x64Cpu = x64;
	const stack = mem.heapAlloc(0x2000, true);
	const retStub = mem.heapAlloc(16, true);
	x64.rsp = BigInt(stack + 0x1000);
	mem.writeU64(stack + 0x1000, BigInt(retStub));

	// 1. Test callGuestX64Sync directly: mov eax, ecx; add eax, 1; ret (89 c8 83 c0 01 c3)
	const fnAddr = mem.heapAlloc(16, true);
	mem.writeBytes(fnAddr, new Uint8Array([0x89, 0xc8, 0x83, 0xc0, 0x01, 0xc3]));
	x64.rcx = 0x5555n;
	const syncRet = x64.callGuestX64Sync(fnAddr, [0x41]);
	assert.equal(syncRet, 0x42);
	assert.equal(x64.rcx, 0x5555n);

	// 2. GetAvailableCoreWebView2BrowserVersionString writes full 8-byte pointer (zeroing upper 32 bits)
	const verOutPtr = mem.heapAlloc(16, true);
	mem.writeU64(verOutPtr, 0xdeadbeef_cafebaben);
	const callWv2 = (fn, args, xmm1F64) => {
		const entry = runner.win32.imports.register('webview2loader.dll', fn);
		x64.rsp = BigInt(stack + 0x1000);
		mem.writeU64(stack + 0x1000, BigInt(retStub));
		x64.rcx = BigInt((args[0] ?? 0) >>> 0);
		x64.rdx = BigInt((args[1] ?? 0) >>> 0);
		x64.r8 = BigInt((args[2] ?? 0) >>> 0);
		x64.r9 = BigInt((args[3] ?? 0) >>> 0);
		for (let i = 4; i < args.length; i++) {
			mem.writeU64(stack + 0x1000 + 8 + 0x20 + (i - 4) * 8, BigInt((args[i] ?? 0) >>> 0));
		}
		if (xmm1F64 !== undefined) {
			new DataView(x64.xmm.buffer, x64.xmm.byteOffset + 16, 8).setFloat64(0, xmm1F64, true);
		}
		assert.equal(runner.win32.tryDispatchSync(x64, entry.thunkAddr), true);
		return Number(x64.rax & 0xffff_ffffn) >>> 0;
	};
	assert.equal(callWv2('GetAvailableCoreWebView2BrowserVersionString', [0, verOutPtr]), 0);
	const verPtr64 = mem.readU64(verOutPtr);
	assert.ok(verPtr64 > 0n && verPtr64 < 0x1_0000_0000n, `expected zero-extended 64-bit LPWSTR, got 0x${verPtr64.toString(16)}`);
	assert.ok(mem.readWString(Number(verPtr64) >>> 0).includes('.'));

	// 3. CreateCoreWebView2EnvironmentWithOptions with an x64 COM handler (8-byte vtable slots)
	// AddRef stub: inc dword ptr [rcx + 8]; mov eax, [rcx + 8]; ret
	const addRefStub = mem.heapAlloc(32, true);
	mem.writeBytes(addRefStub, new Uint8Array([0xff, 0x41, 0x08, 0x8b, 0x41, 0x08, 0xc3]));
	// Release stub: dec dword ptr [rcx + 8]; mov eax, [rcx + 8]; ret
	const releaseStub = mem.heapAlloc(32, true);
	mem.writeBytes(releaseStub, new Uint8Array([0xff, 0x49, 0x08, 0x8b, 0x41, 0x08, 0xc3]));
	// Invoke stub: mov [rcx + 16], r8; xor eax, eax; ret (stores created env/ctrl pointer at handler+16)
	const invokeStub = mem.heapAlloc(32, true);
	mem.writeBytes(invokeStub, new Uint8Array([0x4c, 0x89, 0x41, 0x10, 0x31, 0xc0, 0xc3]));

	const handlerVtbl = mem.heapAlloc(64, true);
	mem.writeU64(handlerVtbl + 8, BigInt(addRefStub));
	mem.writeU64(handlerVtbl + 16, BigInt(releaseStub));
	mem.writeU64(handlerVtbl + 24, BigInt(invokeStub));

	const envHandler = mem.heapAlloc(32, true);
	mem.writeU64(envHandler, BigInt(handlerVtbl));
	mem.writeU32(envHandler + 8, 1);

	assert.equal(callWv2('CreateCoreWebView2EnvironmentWithOptions', [0, 0, 0, envHandler]), 0);
	// AddRef ran synchronously via callGuestX64Sync so refCount is now 2
	assert.equal(mem.readU32(envHandler + 8), 2);
	await runner.win32.webview2.drainPendingComCallbacks((addr, args) => x64.callGuestX64Async(addr, args));
	// Release ran after Invoke so refCount is back to 1 and env pointer was stored at +16
	assert.equal(mem.readU32(envHandler + 8), 1);
	const envAddr = Number(mem.readU64(envHandler + 16) & 0xffff_ffffn) >>> 0;
	assert.ok(envAddr > 0);

	// Verify 8-byte COM object layout: lpVtbl at +0 has zero upper 32 bits (not clobbered by refCount=1!)
	const envVtbl64 = mem.readU64(envAddr);
	assert.ok(envVtbl64 > 0n && envVtbl64 < 0x1_0000_0000n, `env lpVtbl corrupted: 0x${envVtbl64.toString(16)}`);
	assert.equal(mem.readU32(envAddr + 8), 1);

	// 4. CreateCoreWebView2Controller -> put_Bounds(RECT*) -> put_ZoomFactor(XMM1) -> get_CoreWebView2
	const ctrlHandler = mem.heapAlloc(32, true);
	mem.writeU64(ctrlHandler, BigInt(handlerVtbl));
	mem.writeU32(ctrlHandler + 8, 1);
	assert.equal(callWv2('ICoreWebView2Environment::CreateCoreWebView2Controller', [envAddr, 0x10080, ctrlHandler]), 0);
	await runner.win32.webview2.drainPendingComCallbacks((addr, args) => x64.callGuestX64Async(addr, args));
	const ctrlAddr = Number(mem.readU64(ctrlHandler + 16) & 0xffff_ffffn) >>> 0;
	assert.ok(ctrlAddr > 0);

	const rectPtr = mem.heapAlloc(16, true);
	mem.writeU32(rectPtr, 0);
	mem.writeU32(rectPtr + 4, 0);
	mem.writeU32(rectPtr + 8, 500);
	mem.writeU32(rectPtr + 12, 614);
	assert.equal(callWv2('ICoreWebView2Controller::put_Bounds', [ctrlAddr, rectPtr]), 0);
	assert.deepEqual(runner.win32.webview2.getControllerState(ctrlAddr)?.bounds, { left: 0, top: 0, right: 500, bottom: 614 });

	assert.equal(callWv2('ICoreWebView2Controller::put_ZoomFactor', [ctrlAddr], 1.25), 0);
	assert.equal(runner.win32.webview2.getControllerState(ctrlAddr)?.zoomFactor, 1.25);

	const wvOutPtr = mem.heapAlloc(16, true);
	mem.writeU64(wvOutPtr, 0xdeadbeef_cafebaben);
	assert.equal(callWv2('ICoreWebView2Controller::get_CoreWebView2', [ctrlAddr, wvOutPtr]), 0);
	const wvPtr64 = mem.readU64(wvOutPtr);
	assert.ok(wvPtr64 > 0n && wvPtr64 < 0x1_0000_0000n, `expected zero-extended 64-bit ICoreWebView2*, got 0x${wvPtr64.toString(16)}`);
});

test('PE64 WSASend/WSARecv use 16-byte WSABUF and 32-byte OVERLAPPED layouts', async () => {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const runner = new X86HleKernel({ kernel, enableJit: false });
	const mem = runner.mem;
	const x64 = new X64HleCpu(mem);
	const stack = mem.heapAlloc(0x2000, true);
	const retStub = mem.heapAlloc(16, true);

	const callWs2 = async (fn, args) => {
		const entry = runner.win32.imports.register('ws2_32.dll', fn);
		x64.rsp = BigInt(stack + 0x1000);
		mem.writeU64(stack + 0x1000, BigInt(retStub));
		x64.rcx = BigInt((args[0] ?? 0) >>> 0);
		x64.rdx = BigInt((args[1] ?? 0) >>> 0);
		x64.r8 = BigInt((args[2] ?? 0) >>> 0);
		x64.r9 = BigInt((args[3] ?? 0) >>> 0);
		for (let i = 4; i < args.length; i++) {
			mem.writeU64(stack + 0x1000 + 8 + 0x20 + (i - 4) * 8, BigInt((args[i] ?? 0) >>> 0));
		}
		await runner.win32.dispatch(x64, entry.thunkAddr);
		return Number(x64.rax & 0xffff_ffffn) >>> 0;
	};

	const wsaData = mem.heapAlloc(512, true);
	assert.equal(await callWs2('WSAStartup', [0x0202, wsaData]), 0);
	const srv = await callWs2('socket', [2, 1, 6]);
	const sin = mem.heapAlloc(16, true);
	mem.writeU16(sin, 2); // AF_INET
	mem.writeU16(sin + 2, 0); // port 0
	mem.writeU32(sin + 4, 0x0100007f); // 127.0.0.1
	assert.equal(await callWs2('bind', [srv, sin, 16]), 0);
	assert.equal(await callWs2('listen', [srv, 4]), 0);
	const boundSin = mem.heapAlloc(16, true);
	const boundLen = mem.heapAlloc(8, true);
	mem.writeU32(boundLen, 16);
	assert.equal(await callWs2('getsockname', [srv, boundSin, boundLen]), 0);

	const cli = await callWs2('socket', [2, 1, 6]);
	assert.equal(await callWs2('connect', [cli, boundSin, 16]), 0);
	const peer = await callWs2('accept', [srv, 0, 0]);

	// 16-byte x64 WSABUF: len at +0 (u32), padding at +4, buf pointer at +8 (u64)
	const payload = new TextEncoder().encode('hello-x64');
	const sendData = mem.heapAlloc(32, true);
	mem.writeBytes(sendData, payload);
	const sendWsaBuf = mem.heapAlloc(16, true);
	mem.writeU32(sendWsaBuf, payload.byteLength);
	mem.writeU32(sendWsaBuf + 4, 0);
	mem.writeU64(sendWsaBuf + 8, BigInt(sendData));
	const sentOut = mem.heapAlloc(8, true);
	assert.equal(await callWs2('WSASend', [cli, sendWsaBuf, 1, sentOut, 0, 0, 0]), 0);
	assert.equal(mem.readU32(sentOut), payload.byteLength);

	// 32-byte x64 OVERLAPPED: Internal +0 (u64), InternalHigh +8 (u64), Offset +16 (u32), hEvent +24 (u64)
	const recvData = mem.heapAlloc(32, true);
	const recvWsaBuf = mem.heapAlloc(16, true);
	mem.writeU32(recvWsaBuf, 32);
	mem.writeU64(recvWsaBuf + 8, BigInt(recvData));
	const recvdOut = mem.heapAlloc(8, true);
	const flagsOut = mem.heapAlloc(8, true);
	const ov = mem.heapAlloc(32, true);
	const hEvent = await callWs2('WSACreateEvent', []);
	mem.writeU64(ov + 24, BigInt(hEvent));
	assert.equal(await callWs2('WSARecv', [peer, recvWsaBuf, 1, recvdOut, flagsOut, ov, 0]), 0);
	assert.equal(mem.readU32(recvdOut), payload.byteLength);
	assert.equal(new TextDecoder().decode(mem.readBytes(recvData, payload.byteLength)), 'hello-x64');
	// WSAGetOverlappedResult reads InternalHigh at +8 (u64) on x64
	const ovTransfer = mem.heapAlloc(8, true);
	const ovFlags = mem.heapAlloc(8, true);
	assert.equal(await callWs2('WSAGetOverlappedResult', [peer, ov, ovTransfer, 0, ovFlags]), 1);
	assert.equal(mem.readU32(ovTransfer), payload.byteLength);
});
