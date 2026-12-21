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

const { NtKernel } = await import('../ntoskrnl.ts');
const { GuestMemory, DEFAULT_IMAGE_BASE, STACK_TOP } = await import('./memory.ts');
const { X86Cpu, REG } = await import('./cpu.ts');
const { compileBasicBlock } = await import('./wasmJit.ts');
const { X86HleKernel, attachX86HleWorkerPort } = await import('./runner.ts');
const { SharedGuestMemory, SyscallMailbox, WAIT_OBJECT_0 } = await import('./threading.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Minimal in-memory NtFsLike for deterministic NtKernel tests.
 */
function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);

	function ensureParents(p) {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	}

	return {
		files,
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(path, data) {
			ensureParents(path);
			files.set(path, enc.encode(data));
		},
		async readFileBytes(path) {
			const b = files.get(path);
			if (!b) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(path, data) {
			ensureParents(path);
			files.set(path, new Uint8Array(data));
		},
		async readdir(path) {
			if (!dirs.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
			const prefix = path === '/' ? '/' : path + '/';
			const names = new Set();
			for (const d of dirs) {
				if (d !== path && d.startsWith(prefix)) {
					const seg = d.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const seg = f.slice(prefix.length).split('/')[0];
					if (seg) names.add(seg);
				}
			}
			return [...names];
		},
		async mkdir(path, opts) {
			if (opts?.recursive) ensureParents(path);
			dirs.add(path);
		},
		async stat(path) {
			if (dirs.has(path)) return { isDirectory: true, size: 0, mtimeMs: 0 };
			const f = files.get(path);
			if (f) return { isDirectory: false, size: f.length, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
		},
		async exists(path) {
			return dirs.has(path) || files.has(path);
		},
		async unlink(path) {
			files.delete(path);
		},
	};
}

/**
 * Tiny x86-32 machine-code assembler helper for tests.
 * Produces real i386 instruction bytes.
 */
class X86Asm {
	constructor() {
		this.bytes = [];
		this.relocOffsets = [];
	}

	u8(v) {
		this.bytes.push(v & 0xff);
	}

	u16(v) {
		this.bytes.push(v & 0xff, (v >>> 8) & 0xff);
	}

	u32(v) {
		this.bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
	}

	u32Reloc(v) {
		this.relocOffsets.push(this.bytes.length);
		this.u32(v);
	}

	pushImm8(v) {
		this.u8(0x6a);
		this.u8(v);
	}

	pushImm32(v, reloc = false) {
		this.u8(0x68);
		if (reloc) this.u32Reloc(v);
		else this.u32(v);
	}

	pushReg(r) {
		this.u8(0x50 + r);
	}

	popReg(r) {
		this.u8(0x58 + r);
	}

	movRegImm32(r, imm, reloc = false) {
		this.u8(0xb8 + r);
		if (reloc) this.u32Reloc(imm);
		else this.u32(imm);
	}

	movRegReg(dst, src) {
		this.u8(0x89);
		this.u8(0xc0 | (src << 3) | dst);
	}

	addEspImm8(v) {
		this.u8(0x83);
		this.u8(0xc4);
		this.u8(v);
	}

	subEspImm8(v) {
		this.u8(0x83);
		this.u8(0xec);
		this.u8(v);
	}

	// MOV [EBP + disp8], imm32
	movEbpDispImm32(disp8, imm) {
		this.u8(0xc7);
		this.u8(0x45);
		this.u8(disp8);
		this.u32(imm);
	}

	// LEA reg, [EBP + disp8]
	leaRegEbpDisp(reg, disp8) {
		this.u8(0x8d);
		this.u8(0x45 | (reg << 3));
		this.u8(disp8);
	}

	// CALL DWORD PTR [iatAddr] (FF 15 <imm32>)
	callIat(iatAddr, reloc = false) {
		this.u8(0xff);
		this.u8(0x15);
		if (reloc) this.u32Reloc(iatAddr);
		else this.u32(iatAddr);
	}

	build() {
		return new Uint8Array(this.bytes);
	}
}

/**
 * Real PE32 (i386) binary builder with .text, .rdata, .idata, and optional .reloc.
 * Section virtual addresses:
 *   .text  = RVA 0x1000
 *   .rdata = RVA 0x2000
 *   .idata = RVA 0x3000
 *   .reloc = RVA 0x4000 (when relocRvas is non-empty)
 */
function buildPe32({
	imageBase = DEFAULT_IMAGE_BASE,
	subsystem = 3, // WINDOWS_CUI
	isDll = false,
	entryPointRva = 0x1000,
	imports = [], // Array<{ dll: string, funcs: Array<string | number> }>
	exports = null, // { dllName: string, ordinalBase?: number, funcs: Array<{ name?: string, ordinal: number, rva: number }> }
	rdata = new Uint8Array(0),
	rsrc = null, // Uint8Array built for RVA 0x6000
	buildCode, // (ctx: { iat: Record<string, number>, rdataVa: number, textVa: number }) => { code: Uint8Array, relocOffsets?: number[] }
}) {
	const TEXT_RVA = 0x1000;
	const RDATA_RVA = 0x2000;
	const IDATA_RVA = 0x3000;
	const RELOC_RVA = 0x4000;
	const EDATA_RVA = 0x5000;
	const RSRC_RVA = 0x6000;

	// Build .idata section first so we know exact IAT virtual addresses for buildCode()
	const idata = new Uint8Array(0x2000);
	const idataView = new DataView(idata.buffer);
	const descCount = imports.length;
	const descTableSize = (descCount + 1) * 20;

	let cursor = descTableSize;
	const align4 = (n) => (n + 3) & ~3;

	const iatMap = {};
	const dllMeta = [];

	// Allocate IAT (FirstThunk) and ILT (OriginalFirstThunk) arrays
	for (const imp of imports) {
		cursor = align4(cursor);
		const iltOff = cursor;
		cursor += (imp.funcs.length + 1) * 4;
		const iatOff = cursor;
		cursor += (imp.funcs.length + 1) * 4;
		dllMeta.push({ dll: imp.dll, funcs: imp.funcs, iltOff, iatOff });
		for (let i = 0; i < imp.funcs.length; i++) {
			const f = imp.funcs[i];
			const key = typeof f === 'number'
				? `${imp.dll.toLowerCase()}!#${f}`
				: `${imp.dll.toLowerCase()}!${f}`;
			iatMap[key] = (imageBase + IDATA_RVA + iatOff + i * 4) >>> 0;
		}
	}

	// Write DLL names, Hint/Name entries, and descriptors
	const writeCString = (buf, off, str) => {
		for (let i = 0; i < str.length; i++) buf[off + i] = str.charCodeAt(i) & 0xff;
		buf[off + str.length] = 0;
		return off + str.length + 1;
	};

	for (let d = 0; d < dllMeta.length; d++) {
		const meta = dllMeta[d];
		const dllNameOff = cursor;
		cursor = writeCString(idata, cursor, meta.dll);
		cursor = align4(cursor);

		for (let i = 0; i < meta.funcs.length; i++) {
			const f = meta.funcs[i];
			if (typeof f === 'number') {
				const ordVal = (0x8000_0000 | (f & 0xffff)) >>> 0;
				idataView.setUint32(meta.iltOff + i * 4, ordVal, true);
				idataView.setUint32(meta.iatOff + i * 4, ordVal, true);
			} else {
				const hintNameOff = cursor;
				idataView.setUint16(hintNameOff, 0, true);
				cursor = writeCString(idata, hintNameOff + 2, f);
				cursor = align4(cursor);
				const hintNameRva = IDATA_RVA + hintNameOff;
				idataView.setUint32(meta.iltOff + i * 4, hintNameRva, true);
				idataView.setUint32(meta.iatOff + i * 4, hintNameRva, true);
			}
		}

		const descOff = d * 20;
		idataView.setUint32(descOff + 0, IDATA_RVA + meta.iltOff, true); // OriginalFirstThunk
		idataView.setUint32(descOff + 4, 0, true); // TimeDateStamp
		idataView.setUint32(descOff + 8, 0, true); // ForwarderChain
		idataView.setUint32(descOff + 12, IDATA_RVA + dllNameOff, true); // Name
		idataView.setUint32(descOff + 16, IDATA_RVA + meta.iatOff, true); // FirstThunk
	}

	const built = buildCode({
		iat: iatMap,
		rdataVa: (imageBase + RDATA_RVA) >>> 0,
		textVa: (imageBase + TEXT_RVA) >>> 0,
	});
	const codeBytes = built.code;
	const relocOffsets = built.relocOffsets ?? [];

	const hasReloc = relocOffsets.length > 0;
	let relocSec = new Uint8Array(0);
	let relocDirSize = 0;
	if (hasReloc) {
		relocSec = new Uint8Array(0x200);
		const rv = new DataView(relocSec.buffer);
		const paddedEntries = relocOffsets.length + (relocOffsets.length % 2);
		const blockSize = 8 + paddedEntries * 2;
		rv.setUint32(0, TEXT_RVA, true); // Page RVA
		rv.setUint32(4, blockSize, true);
		for (let i = 0; i < relocOffsets.length; i++) {
			// IMAGE_REL_BASED_HIGHLOW (3) << 12 | offset
			rv.setUint16(8 + i * 2, (3 << 12) | (relocOffsets[i] & 0xfff), true);
		}
		relocDirSize = blockSize;
	}

	// Build optional .edata export directory at EDATA_RVA
	let edataRawBytes = new Uint8Array(0);
	let edataDirSize = 0;
	if (exports && exports.funcs.length > 0) {
		const edata = new Uint8Array(0x1000);
		const ev = new DataView(edata.buffer);
		const ordinalBase = exports.ordinalBase ?? 1;
		const maxOrd = Math.max(...exports.funcs.map((f) => f.ordinal));
		const numFuncs = maxOrd - ordinalBase + 1;
		const namedFuncs = exports.funcs
			.filter((f) => typeof f.name === 'string' && f.name.length > 0)
			.sort((a, b) => a.name.localeCompare(b.name));

		let ecur = 40; // IMAGE_EXPORT_DIRECTORY is 40 bytes
		const eatOff = ecur;
		ecur += numFuncs * 4;
		const namesOff = ecur;
		ecur += namedFuncs.length * 4;
		const nameOrdsOff = ecur;
		ecur = align4(ecur + namedFuncs.length * 2);

		const dllNameOff = ecur;
		ecur = writeCString(edata, ecur, exports.dllName);
		ecur = align4(ecur);

		for (const f of exports.funcs) {
			const idx = f.ordinal - ordinalBase;
			ev.setUint32(eatOff + idx * 4, f.rva >>> 0, true);
		}
		for (let i = 0; i < namedFuncs.length; i++) {
			const f = namedFuncs[i];
			const symOff = ecur;
			ecur = writeCString(edata, ecur, f.name);
			ecur = align4(ecur);
			ev.setUint32(namesOff + i * 4, EDATA_RVA + symOff, true);
			ev.setUint16(nameOrdsOff + i * 2, (f.ordinal - ordinalBase) & 0xffff, true);
		}

		ev.setUint32(12, EDATA_RVA + dllNameOff, true); // Name
		ev.setUint32(16, ordinalBase >>> 0, true); // Base
		ev.setUint32(20, numFuncs >>> 0, true); // NumberOfFunctions
		ev.setUint32(24, namedFuncs.length >>> 0, true); // NumberOfNames
		ev.setUint32(28, EDATA_RVA + eatOff, true); // AddressOfFunctions
		ev.setUint32(32, EDATA_RVA + namesOff, true); // AddressOfNames
		ev.setUint32(36, EDATA_RVA + nameOrdsOff, true); // AddressOfNameOrdinals

		edataDirSize = ecur;
		edataRawBytes = edata.subarray(0, ecur);
	}

	const padFile = (arr) => {
		const len = Math.max(0x200, (arr.length + 0x1ff) & ~0x1ff);
		const out = new Uint8Array(len);
		out.set(arr);
		return out;
	};

	const textRaw = padFile(codeBytes);
	const rdataRaw = padFile(rdata);
	const idataRaw = padFile(idata.subarray(0, Math.max(0x200, cursor)));
	const relocRaw = hasReloc ? padFile(relocSec.subarray(0, relocDirSize)) : new Uint8Array(0);
	const edataRaw = edataDirSize > 0 ? padFile(edataRawBytes) : new Uint8Array(0);
	const rsrcRaw = rsrc && rsrc.length > 0 ? padFile(rsrc) : new Uint8Array(0);

	const sections = [
		{ name: '.text', rva: TEXT_RVA, raw: textRaw, vsize: Math.max(codeBytes.length, 0x200), chars: 0x6000_0020 },
		{ name: '.rdata', rva: RDATA_RVA, raw: rdataRaw, vsize: Math.max(rdata.length, 0x200), chars: 0xc000_0040 },
		{ name: '.idata', rva: IDATA_RVA, raw: idataRaw, vsize: Math.max(cursor, 0x200), chars: 0xc000_0040 },
	];
	if (hasReloc) {
		sections.push({ name: '.reloc', rva: RELOC_RVA, raw: relocRaw, vsize: relocDirSize, chars: 0x4200_0040 });
	}
	if (edataDirSize > 0) {
		sections.push({ name: '.edata', rva: EDATA_RVA, raw: edataRaw, vsize: edataDirSize, chars: 0x4000_0040 });
	}
	if (rsrc && rsrc.length > 0) {
		sections.push({ name: '.rsrc', rva: RSRC_RVA, raw: rsrcRaw, vsize: rsrc.length, chars: 0x4000_0040 });
	}

	const maxSecEnd = Math.max(...sections.map((s) => ((s.rva + s.vsize + 0xfff) & ~0xfff)));

	const headersSize = 0x400;
	let totalSize = headersSize;
	for (const s of sections) totalSize += s.raw.length;

	const pe = new Uint8Array(totalSize);
	const v = new DataView(pe.buffer);

	// DOS Header
	v.setUint16(0x00, 0x5a4d, true); // 'MZ'
	v.setUint32(0x3c, 0x80, true); // e_lfanew = 0x80

	// PE Signature
	v.setUint32(0x80, 0x0000_4550, true); // 'PE\0\0'

	// COFF Header (0x84..0x97)
	v.setUint16(0x84, 0x014c, true); // IMAGE_FILE_MACHINE_I386
	v.setUint16(0x86, sections.length, true); // NumberOfSections
	v.setUint16(0x94, 0xe0, true); // SizeOfOptionalHeader (224 bytes for PE32)
	v.setUint16(0x96, 0x0102 | (isDll ? 0x2000 : 0), true); // EXECUTABLE_IMAGE | 32BIT_MACHINE | (DLL)

	// Optional Header PE32 (0x98..0x177)
	const opt = 0x98;
	v.setUint16(opt + 0, 0x010b, true); // PE32 magic
	v.setUint32(opt + 16, entryPointRva >>> 0, true); // AddressOfEntryPoint
	v.setUint32(opt + 28, imageBase >>> 0, true); // ImageBase
	v.setUint32(opt + 32, 0x1000, true); // SectionAlignment
	v.setUint32(opt + 36, 0x200, true); // FileAlignment
	v.setUint16(opt + 40, 6, true); // MajorOperatingSystemVersion
	v.setUint32(opt + 56, maxSecEnd >>> 0, true); // SizeOfImage
	v.setUint32(opt + 60, headersSize, true); // SizeOfHeaders
	v.setUint16(opt + 68, subsystem, true); // Subsystem
	v.setUint32(opt + 92, 16, true); // NumberOfRvaAndSizes

	// Data Directory 0: Export Table
	if (edataDirSize > 0) {
		v.setUint32(opt + 96 + 0 * 8, EDATA_RVA, true);
		v.setUint32(opt + 96 + 0 * 8 + 4, edataDirSize, true);
	}

	// Data Directory 1: Import Table
	if (imports.length > 0) {
		v.setUint32(opt + 96 + 1 * 8, IDATA_RVA, true);
		v.setUint32(opt + 96 + 1 * 8 + 4, descTableSize, true);
	}

	// Data Directory 2: Resource Table
	if (rsrc && rsrc.length > 0) {
		v.setUint32(opt + 96 + 2 * 8, RSRC_RVA, true);
		v.setUint32(opt + 96 + 2 * 8 + 4, rsrc.length, true);
	}

	// Data Directory 5: Base Relocation Table
	if (hasReloc) {
		v.setUint32(opt + 96 + 5 * 8, RELOC_RVA, true);
		v.setUint32(opt + 96 + 5 * 8 + 4, relocDirSize, true);
	}

	// Section Headers (starting at opt + 0xe0 = 0x178)
	let fileCursor = headersSize;
	for (let i = 0; i < sections.length; i++) {
		const s = sections[i];
		const sh = opt + 0xe0 + i * 40;
		for (let c = 0; c < Math.min(8, s.name.length); c++) {
			pe[sh + c] = s.name.charCodeAt(c);
		}
		v.setUint32(sh + 8, s.vsize, true); // VirtualSize
		v.setUint32(sh + 12, s.rva, true); // VirtualAddress
		v.setUint32(sh + 16, s.raw.length, true); // SizeOfRawData
		v.setUint32(sh + 20, fileCursor, true); // PointerToRawData
		v.setUint32(sh + 36, s.chars, true); // Characteristics
		pe.set(s.raw, fileCursor);
		fileCursor += s.raw.length;
	}

	return pe;
}

// -----------------------------------------------------------------------------
// Test 1: Real x86-32 CUI PE binary: GetStdHandle(-11) -> WriteFile -> ExitProcess(0)
// -----------------------------------------------------------------------------
test('E2E: real x86-32 CUI PE binary prints via GetStdHandle + WriteFile + ExitProcess', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	const message = 'Hello from x86-32 Win32 HLE!\n';
	const rdata = enc.encode(message);

	const peBytes = buildPe32({
		imports: [
			{ dll: 'kernel32.dll', funcs: ['GetStdHandle', 'WriteFile', 'ExitProcess'] },
		],
		rdata,
		buildCode: ({ iat, rdataVa }) => {
			const asm = new X86Asm();
			// sub esp, 16 (reserve local DWORD written at [esp])
			asm.subEspImm8(16);
			// GetStdHandle(-11)
			asm.pushImm8(0xf5); // -11 sign-extended
			asm.callIat(iat['kernel32.dll!GetStdHandle']);
			// mov ebx, esp (pointer to written)
			asm.movRegReg(REG.EBX, REG.ESP);
			// WriteFile(hStdout=eax, lpBuffer=rdataVa, nBytes=message.length, lpWritten=ebx, lpOverlapped=0)
			asm.pushImm8(0);
			asm.pushReg(REG.EBX);
			asm.pushImm32(rdata.length);
			asm.pushImm32(rdataVa);
			asm.pushReg(REG.EAX);
			asm.callIat(iat['kernel32.dll!WriteFile']);
			// ExitProcess(0)
			asm.pushImm8(0);
			asm.callIat(iat['kernel32.dll!ExitProcess']);
			return { code: asm.build() };
		},
	});

	const runner = new X86HleKernel({ kernel });
	const res = await runner.runPe(peBytes);

	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 0);
	assert.equal(res.stdout, message);
	assert.equal(res.loadedImage.resolvedImports.length, 3);
});

// -----------------------------------------------------------------------------
// Test 2: Real x86-32 binary writing & reading C:\hello.txt on NtKernel VFS
// -----------------------------------------------------------------------------
test('E2E: real x86-32 PE binary writes C:\\hello.txt via CreateFileA + WriteFile + CloseHandle and reads it back', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	const pathStr = 'C:\\hello.txt\0';
	const payloadStr = 'VFS bytes from real i386 machine code!';
	const rdata = new Uint8Array(pathStr.length + payloadStr.length + 64);
	rdata.set(enc.encode(pathStr), 0);
	const payloadOff = pathStr.length;
	rdata.set(enc.encode(payloadStr), payloadOff);
	const readBufOff = payloadOff + payloadStr.length + 4;

	const peBytes = buildPe32({
		imports: [
			{
				dll: 'kernel32.dll',
				funcs: ['CreateFileA', 'WriteFile', 'ReadFile', 'CloseHandle', 'GetStdHandle', 'ExitProcess'],
			},
		],
		rdata,
		buildCode: ({ iat, rdataVa }) => {
			const asm = new X86Asm();
			asm.subEspImm8(16);
			asm.movRegReg(REG.EBP, REG.ESP); // [ebp] = written/read count

			// 1. CreateFileA("C:\\hello.txt", GENERIC_WRITE=0x40000000, 0, 0, CREATE_ALWAYS=2, 0x80, 0)
			asm.pushImm8(0);
			asm.pushImm32(0x80);
			asm.pushImm8(2); // CREATE_ALWAYS
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm32(0x4000_0000); // GENERIC_WRITE
			asm.pushImm32(rdataVa);
			asm.callIat(iat['kernel32.dll!CreateFileA']);
			asm.movRegReg(REG.ESI, REG.EAX); // esi = hFile

			// 2. WriteFile(esi, payload, len, ebp, 0)
			asm.pushImm8(0);
			asm.pushReg(REG.EBP);
			asm.pushImm32(payloadStr.length);
			asm.pushImm32(rdataVa + payloadOff);
			asm.pushReg(REG.ESI);
			asm.callIat(iat['kernel32.dll!WriteFile']);

			// 3. CloseHandle(esi)
			asm.pushReg(REG.ESI);
			asm.callIat(iat['kernel32.dll!CloseHandle']);

			// 4. Re-open with GENERIC_READ + OPEN_EXISTING (3), ReadFile, echo to stdout
			asm.pushImm8(0);
			asm.pushImm32(0x80);
			asm.pushImm8(3); // OPEN_EXISTING
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm32(0x8000_0000); // GENERIC_READ
			asm.pushImm32(rdataVa);
			asm.callIat(iat['kernel32.dll!CreateFileA']);
			asm.movRegReg(REG.ESI, REG.EAX);

			asm.pushImm8(0);
			asm.pushReg(REG.EBP);
			asm.pushImm32(payloadStr.length);
			asm.pushImm32(rdataVa + readBufOff);
			asm.pushReg(REG.ESI);
			asm.callIat(iat['kernel32.dll!ReadFile']);

			asm.pushReg(REG.ESI);
			asm.callIat(iat['kernel32.dll!CloseHandle']);

			// Print read buffer to stdout
			asm.pushImm8(0xf5);
			asm.callIat(iat['kernel32.dll!GetStdHandle']);
			asm.pushImm8(0);
			asm.pushReg(REG.EBP);
			asm.pushImm32(payloadStr.length);
			asm.pushImm32(rdataVa + readBufOff);
			asm.pushReg(REG.EAX);
			asm.callIat(iat['kernel32.dll!WriteFile']);

			// ExitProcess(0)
			asm.pushImm8(0);
			asm.callIat(iat['kernel32.dll!ExitProcess']);
			return { code: asm.build() };
		},
	});

	const runner = new X86HleKernel({ kernel });
	const res = await runner.runPe(peBytes);

	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 0);
	assert.equal(res.stdout, payloadStr);

	// Verify file exists on NtKernel VFS at C:\hello.txt
	const posixPath = kernel.objectManager.windowsToPosix('C:\\hello.txt');
	assert.equal(await fs.exists(posixPath), true);
	assert.equal(await fs.readFile(posixPath), payloadStr);
});

// -----------------------------------------------------------------------------
// Test 3: Real x86-32 GUI PE binary painting GDI framebuffer + HTML control tree
// -----------------------------------------------------------------------------
test('E2E: real x86-32 GUI PE binary paints RGBA framebuffer via GDI and emits Win32 HWND/control tree', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	const strings = ['MyWinClass\0', 'Win32 HLE Window\0', 'BUTTON\0', 'Click Me\0'];
	const offsets = [];
	let totalLen = 0;
	for (const s of strings) {
		offsets.push(totalLen);
		totalLen += s.length;
	}
	const rdata = new Uint8Array(totalLen);
	for (let i = 0; i < strings.length; i++) {
		rdata.set(enc.encode(strings[i]), offsets[i]);
	}

	const fbUpdates = [];
	const treeUpdates = [];

	const peBytes = buildPe32({
		subsystem: 2, // WINDOWS_GUI
		imports: [
			{ dll: 'kernel32.dll', funcs: ['ExitProcess'] },
			{ dll: 'user32.dll', funcs: ['CreateWindowExA', 'BeginPaint', 'FillRect', 'EndPaint'] },
			{ dll: 'gdi32.dll', funcs: ['CreateSolidBrush', 'DeleteObject'] },
		],
		rdata,
		buildCode: ({ iat, rdataVa }) => {
			const asm = new X86Asm();
			// Stack frame: [ebp-64] = PAINTSTRUCT (64 bytes), [ebp-80] = RECT (16 bytes)
			asm.pushReg(REG.EBP);
			asm.movRegReg(REG.EBP, REG.ESP);
			asm.subEspImm8(96);

			// 1. CreateWindowExA(0, "MyWinClass", "Win32 HLE Window", WS_POPUP | WS_VISIBLE=0x90000000, 10, 20, 64, 48, 0, 0, 0, 0)
			asm.pushImm8(0); // lpParam
			asm.pushImm8(0); // hInstance
			asm.pushImm8(0); // hMenu
			asm.pushImm8(0); // hWndParent
			asm.pushImm32(48); // height
			asm.pushImm32(64); // width
			asm.pushImm32(20); // y
			asm.pushImm32(10); // x
			asm.pushImm32(0x9000_0000); // WS_POPUP | WS_VISIBLE (no overlapped frame clamping)
			asm.pushImm32(rdataVa + offsets[1]); // title
			asm.pushImm32(rdataVa + offsets[0]); // className
			asm.pushImm8(0); // exStyle
			asm.callIat(iat['user32.dll!CreateWindowExA']);
			asm.movRegReg(REG.ESI, REG.EAX); // esi = main hwnd

			// 2. Create child BUTTON control inside main window (WS_CHILD | WS_VISIBLE = 0x50000000)
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm32(101); // controlId = 101
			asm.pushReg(REG.ESI); // hWndParent = main hwnd
			asm.pushImm32(24); // height
			asm.pushImm32(50); // width
			asm.pushImm32(4); // y
			asm.pushImm32(4); // x
			asm.pushImm32(0x5000_0000); // WS_CHILD | WS_VISIBLE
			asm.pushImm32(rdataVa + offsets[3]); // "Click Me"
			asm.pushImm32(rdataVa + offsets[2]); // "BUTTON"
			asm.pushImm8(0);
			asm.callIat(iat['user32.dll!CreateWindowExA']);

			// 3. BeginPaint(esi, &ps)
			asm.leaRegEbpDisp(REG.EBX, -64 & 0xff);
			asm.pushReg(REG.EBX);
			asm.pushReg(REG.ESI);
			asm.callIat(iat['user32.dll!BeginPaint']);
			asm.movRegReg(REG.EDI, REG.EAX); // edi = hdc

			// 4. CreateSolidBrush(0x00FF0000) -> COLORREF R=0, G=0, B=255
			asm.pushImm32(0x00ff_0000);
			asm.callIat(iat['gdi32.dll!CreateSolidBrush']);
			asm.pushReg(REG.EAX); // save hBrush on stack

			// Write RECT { left=4, top=6, right=20, bottom=18 } at [ebp-80]
			asm.movEbpDispImm32(-80 & 0xff, 4);
			asm.movEbpDispImm32(-76 & 0xff, 6);
			asm.movEbpDispImm32(-72 & 0xff, 20);
			asm.movEbpDispImm32(-68 & 0xff, 18);

			// 5. FillRect(edi=hdc, &rc, hBrush)
			asm.popReg(REG.ECX); // ecx = hBrush
			asm.pushReg(REG.ECX); // keep hBrush copy for DeleteObject
			asm.leaRegEbpDisp(REG.EDX, -80 & 0xff);
			asm.pushReg(REG.ECX);
			asm.pushReg(REG.EDX);
			asm.pushReg(REG.EDI);
			asm.callIat(iat['user32.dll!FillRect']);

			// 6. DeleteObject(hBrush)
			asm.callIat(iat['gdi32.dll!DeleteObject']);

			// 7. EndPaint(esi, &ps)
			asm.leaRegEbpDisp(REG.EBX, -64 & 0xff);
			asm.pushReg(REG.EBX);
			asm.pushReg(REG.ESI);
			asm.callIat(iat['user32.dll!EndPaint']);

			// 8. ExitProcess(0)
			asm.pushImm8(0);
			asm.callIat(iat['kernel32.dll!ExitProcess']);
			return { code: asm.build() };
		},
	});

	const runner = new X86HleKernel({
		kernel,
		callbacks: {
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				fbUpdates.push({ hwnd, width, height, rgba: new Uint8ClampedArray(rgba) });
			},
			onWindowTreeUpdate: (tree) => treeUpdates.push(tree),
		},
	});
	const res = await runner.runPe(peBytes);

	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 0);
	assert.equal(fbUpdates.length, 1);

	const fb = fbUpdates[0];
	assert.equal(fb.width, 64);
	assert.equal(fb.height, 48);

	// Inside painted rect (10, 10): COLORREF 0x00FF0000 -> R=0, G=0, B=255, A=255
	const insideOff = (10 * 64 + 10) * 4;
	assert.deepEqual(
		[fb.rgba[insideOff], fb.rgba[insideOff + 1], fb.rgba[insideOff + 2], fb.rgba[insideOff + 3]],
		[0, 0, 255, 255],
	);

	// Outside painted rect (0, 0): default white R=255, G=255, B=255, A=255
	assert.deepEqual([fb.rgba[0], fb.rgba[1], fb.rgba[2], fb.rgba[3]], [255, 255, 255, 255]);

	// Verify structured Win32 window + standard BUTTON control tree snapshot
	assert.equal(res.windowTree.windows.length, 1);
	const mainWin = res.windowTree.windows[0];
	assert.equal(mainWin.className, 'MyWinClass');
	assert.equal(mainWin.text, 'Win32 HLE Window');
	assert.equal(mainWin.isStandardControl, false);
	assert.equal(mainWin.children.length, 1);
	assert.equal(mainWin.children[0].className, 'BUTTON');
	assert.equal(mainWin.children[0].text, 'Click Me');
	assert.equal(mainWin.children[0].isStandardControl, true);
	assert.equal(mainWin.children[0].controlId, 101);
	assert.ok(treeUpdates.length >= 2);
});

// -----------------------------------------------------------------------------
// Test 4: Real wasmJit.ts compiling x86-32 arithmetic/loop basic block to WebAssembly.Module
// -----------------------------------------------------------------------------
test('wasmJit: compiles x86-32 arithmetic, memory, and loop basic blocks to real WebAssembly.Module matching interpreter', () => {
	// Program at 0x0040_1000: sum 1..100 into EAX, store result at [0x0040_2000], xor/or/and check
	//   00: B8 00 00 00 00       mov eax, 0
	//   05: B9 64 00 00 00       mov ecx, 100
	//   loop (0A):
	//   0A: 01 C8                add eax, ecx
	//   0C: 49                   dec ecx
	//   0D: 75 FB                jnz -5 (back to 0x0040_100A)
	//   done (0F):
	//   0F: BB 00 20 40 00       mov ebx, 0x0040_2000
	//   14: 89 03                mov [ebx], eax
	//   16: 8D 53 04             lea edx, [ebx + 4]
	//   19: 50                   push eax
	//   1A: 5E                   pop esi
	//   1B: 35 5A 00 00 00       xor eax, 0x5A
	//   20: CC                   int3
	const code = new Uint8Array([
		0xb8, 0x00, 0x00, 0x00, 0x00,
		0xb9, 0x64, 0x00, 0x00, 0x00,
		0x01, 0xc8,
		0x49,
		0x75, 0xfb,
		0xbb, 0x00, 0x20, 0x40, 0x00,
		0x89, 0x03,
		0x8d, 0x53, 0x04,
		0x50,
		0x5e,
		0x35, 0x5a, 0x00, 0x00, 0x00,
		0xcc,
	]);

	const codeAddr = 0x0040_1000;
	const dataAddr = 0x0040_2000;

	// Run via interpreter
	const memInterp = new GuestMemory(16);
	memInterp.writeBytes(codeAddr, code);
	const cpuInterp = new X86Cpu(memInterp);
	cpuInterp.eip = codeAddr;
	cpuInterp.esp = STACK_TOP;
	while (true) {
		const r = cpuInterp.step();
		if (r.kind === 'int3' || r.kind === 'halted') break;
	}

	// Run via real WebAssembly.Module compiled by wasmJit
	const memJit = new GuestMemory(16);
	memJit.writeBytes(codeAddr, code);
	const cpuJit = new X86Cpu(memJit);
	cpuJit.eip = codeAddr;
	cpuJit.esp = STACK_TOP;

	const compiledCache = new Map();
	let jitBlocksRun = 0;
	while (memJit.readU8(cpuJit.eip) !== 0xcc) {
		let blk = compiledCache.get(cpuJit.eip);
		if (!blk) {
			blk = compileBasicBlock(memJit, cpuJit.eip);
			assert.ok(blk !== null, `Expected wasmJit to compile block at 0x${cpuJit.eip.toString(16)}`);
			assert.equal(WebAssembly.validate(blk.wasmBytes), true);
			assert.ok(blk.module instanceof WebAssembly.Module);
			compiledCache.set(cpuJit.eip, blk);
		}
		cpuJit.syncToMemory();
		const nextEip = blk.run();
		cpuJit.syncFromMemory();
		cpuJit.eip = nextEip;
		jitBlocksRun++;
	}

	// Sum of 1..100 is 5050; 5050 ^ 0x5A = 5024
	assert.equal(memInterp.readU32(dataAddr), 5050);
	assert.equal(memJit.readU32(dataAddr), 5050);
	assert.equal(cpuInterp.eax, 5050 ^ 0x5a);
	assert.equal(cpuJit.eax, cpuInterp.eax);
	assert.equal(cpuJit.ecx, cpuInterp.ecx);
	assert.equal(cpuJit.edx, cpuInterp.edx);
	assert.equal(cpuJit.ebx, cpuInterp.ebx);
	assert.equal(cpuJit.esp, cpuInterp.esp);
	assert.equal(cpuJit.esi, cpuInterp.esi);
	assert.equal(cpuJit.eflags, cpuInterp.eflags);
	assert.ok(jitBlocksRun >= 100);
});

// -----------------------------------------------------------------------------
// Test 5: PE32 .reloc base relocations + advapi32 NtRegistry + msvcrt cdecl
// -----------------------------------------------------------------------------
test('E2E: PE32 .reloc relocation at non-default base + advapi32 NtRegistry + msvcrt printf', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	const subKey = 'Software\\Microsoft\\Windows NT\\CurrentVersion\0';
	const valName = 'ProductName\0';
	const fmtStr = 'OS=%s\n\0';
	const oSub = 0;
	const oVal = subKey.length;
	const oFmt = oVal + valName.length;
	const oOutBuf = oFmt + fmtStr.length + 4;
	const rdata = new Uint8Array(oOutBuf + 128);
	rdata.set(enc.encode(subKey), oSub);
	rdata.set(enc.encode(valName), oVal);
	rdata.set(enc.encode(fmtStr), oFmt);

	const peBytes = buildPe32({
		imageBase: 0x0040_0000,
		imports: [
			{ dll: 'advapi32.dll', funcs: ['RegOpenKeyExA', 'RegQueryValueExA', 'RegCloseKey'] },
			{ dll: 'msvcrt.dll', funcs: ['printf', 'exit'] },
		],
		rdata,
		buildCode: ({ iat, rdataVa }) => {
			const asm = new X86Asm();
			asm.pushReg(REG.EBP);
			asm.movRegReg(REG.EBP, REG.ESP);
			asm.subEspImm8(32);
			// [ebp-4] = phkResult, [ebp-8] = cbData = 128
			asm.movEbpDispImm32(-8 & 0xff, 128);

			// RegOpenKeyExA(HKEY_LOCAL_MACHINE=0x80000002, subKey, 0, KEY_READ=0x20019, &hk)
			asm.leaRegEbpDisp(REG.EAX, -4 & 0xff);
			asm.pushReg(REG.EAX);
			asm.pushImm32(0x0002_0019);
			asm.pushImm8(0);
			asm.pushImm32(rdataVa + oSub, true);
			asm.pushImm32(0x8000_0002);
			asm.callIat(iat['advapi32.dll!RegOpenKeyExA'], true);

			// RegQueryValueExA(hk, "ProductName", 0, 0, outBuf, &cbData)
			asm.leaRegEbpDisp(REG.ECX, -8 & 0xff);
			asm.pushReg(REG.ECX);
			asm.pushImm32(rdataVa + oOutBuf, true);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm32(rdataVa + oVal, true);
			// mov eax, [ebp-4]
			asm.u8(0x8b);
			asm.u8(0x45);
			asm.u8(-4 & 0xff);
			asm.pushReg(REG.EAX);
			asm.callIat(iat['advapi32.dll!RegQueryValueExA'], true);

			// RegCloseKey(hk)
			asm.u8(0x8b);
			asm.u8(0x45);
			asm.u8(-4 & 0xff);
			asm.pushReg(REG.EAX);
			asm.callIat(iat['advapi32.dll!RegCloseKey'], true);

			// printf("OS=%s\n", outBuf) (cdecl: caller cleans 8 bytes)
			asm.pushImm32(rdataVa + oOutBuf, true);
			asm.pushImm32(rdataVa + oFmt, true);
			asm.callIat(iat['msvcrt.dll!printf'], true);
			asm.addEspImm8(8);

			// exit(42)
			asm.pushImm8(42);
			asm.callIat(iat['msvcrt.dll!exit'], true);
			return { code: asm.build(), relocOffsets: asm.relocOffsets };
		},
	});

	// Load at relocated base 0x0050_0000 instead of default 0x0040_0000!
	const runner = new X86HleKernel({ kernel });
	const res = await runner.runPe(peBytes, { preferredBase: 0x0050_0000 });

	assert.equal(res.loadedImage.loadBase, 0x0050_0000);
	assert.ok(res.loadedImage.relocationsApplied >= 8);
	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 42);
	assert.ok(res.stdout.startsWith('OS=LiberNT'));
});

// -----------------------------------------------------------------------------
// Test 6: Worker / separate-origin postMessage protocol test
// -----------------------------------------------------------------------------
test('runner: attachX86HleWorkerPort streams stdout and exit over postMessage protocol', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	const rdata = enc.encode('worker-origin-ok\0');
	const peBytes = buildPe32({
		imports: [{ dll: 'msvcrt.dll', funcs: ['puts', 'exit'] }],
		rdata,
		buildCode: ({ iat, rdataVa }) => {
			const asm = new X86Asm();
			asm.pushImm32(rdataVa);
			asm.callIat(iat['msvcrt.dll!puts']);
			asm.addEspImm8(4);
			asm.pushImm8(0);
			asm.callIat(iat['msvcrt.dll!exit']);
			return { code: asm.build() };
		},
	});

	const outbound = [];
	const port = {
		postMessage(msg) {
			outbound.push(msg);
		},
	};
	const dispatchMsg = attachX86HleWorkerPort(port, kernel);
	await dispatchMsg({ type: 'run-pe', peBytes: peBytes.buffer });

	assert.ok(outbound.some((m) => m.type === 'stdout' && m.text === 'worker-origin-ok\n'));
	assert.ok(outbound.some((m) => m.type === 'exit' && m.exitCode === 0));
});

/**
 * Helper: build a real 3-level PE32 .rsrc section mapped at rsrcRva (default 0x6000).
 */
function buildRsrcSection(entries, rsrcRva = 0x6000) {
	// Group by typeId -> nameId -> langId
	const byType = new Map();
	for (const e of entries) {
		if (!byType.has(e.typeId)) byType.set(e.typeId, []);
		byType.get(e.typeId).push({
			nameId: e.nameId,
			langId: e.langId ?? 0x0409,
			data: e.data,
		});
	}

	const buf = new Uint8Array(0x2000);
	const v = new DataView(buf.buffer);
	const align4 = (n) => (n + 3) & ~3;

	const typeIds = [...byType.keys()].sort((a, b) => a - b);
	let cursor = 16 + typeIds.length * 8;

	// Root directory (offset 0)
	v.setUint16(12, 0, true); // NumberOfNamedEntries
	v.setUint16(14, typeIds.length, true); // NumberOfIdEntries

	for (let ti = 0; ti < typeIds.length; ti++) {
		const typeId = typeIds[ti];
		const items = byType.get(typeId).sort((a, b) => a.nameId - b.nameId);
		const nameDirOff = cursor;
		cursor += 16 + items.length * 8;

		// Root entry
		const rootEnt = 16 + ti * 8;
		v.setUint32(rootEnt + 0, typeId >>> 0, true);
		v.setUint32(rootEnt + 4, (0x8000_0000 | nameDirOff) >>> 0, true);

		// Name directory
		v.setUint16(nameDirOff + 12, 0, true);
		v.setUint16(nameDirOff + 14, items.length, true);

		for (let ni = 0; ni < items.length; ni++) {
			const item = items[ni];
			const langDirOff = cursor;
			cursor += 16 + 8; // 1 language entry
			const dataEntryOff = cursor;
			cursor += 16; // IMAGE_RESOURCE_DATA_ENTRY
			cursor = align4(cursor);
			const payloadOff = cursor;
			buf.set(item.data, payloadOff);
			cursor = align4(cursor + item.data.length);

			// Name entry -> lang subdir
			const nameEnt = nameDirOff + 16 + ni * 8;
			v.setUint32(nameEnt + 0, item.nameId >>> 0, true);
			v.setUint32(nameEnt + 4, (0x8000_0000 | langDirOff) >>> 0, true);

			// Lang directory
			v.setUint16(langDirOff + 12, 0, true);
			v.setUint16(langDirOff + 14, 1, true);
			v.setUint32(langDirOff + 16, item.langId >>> 0, true);
			v.setUint32(langDirOff + 20, dataEntryOff >>> 0, true);

			// Data entry
			v.setUint32(dataEntryOff + 0, (rsrcRva + payloadOff) >>> 0, true); // DataRva
			v.setUint32(dataEntryOff + 4, item.data.length >>> 0, true); // Size
			v.setUint32(dataEntryOff + 8, 1252, true); // CodePage
			v.setUint32(dataEntryOff + 12, 0, true); // Reserved
		}
	}

	return buf.subarray(0, cursor);
}

/**
 * Helper: build a real 16-entry RT_STRING block containing a single string at indexInBlock.
 */
function buildStringTableBlock(indexInBlock, text) {
	const totalBytes = 16 * 2 + text.length * 2;
	const out = new Uint8Array(totalBytes);
	const v = new DataView(out.buffer);
	let pos = 0;
	for (let i = 0; i < 16; i++) {
		if (i === indexInBlock) {
			v.setUint16(pos, text.length, true);
			pos += 2;
			for (let c = 0; c < text.length; c++) {
				v.setUint16(pos, text.charCodeAt(c), true);
				pos += 2;
			}
		} else {
			v.setUint16(pos, 0, true);
			pos += 2;
		}
	}
	return out;
}

/**
 * Helper: build a real 16-bit mono PCM RIFF/WAVE file in memory.
 */
function buildTestWav(sampleRate = 22050, sampleCount = 64) {
	const dataBytes = sampleCount * 2;
	const buf = new Uint8Array(44 + dataBytes);
	const v = new DataView(buf.buffer);
	buf.set(enc.encode('RIFF'), 0);
	v.setUint32(4, 36 + dataBytes, true);
	buf.set(enc.encode('WAVE'), 8);
	buf.set(enc.encode('fmt '), 12);
	v.setUint32(16, 16, true); // fmt chunk size
	v.setUint16(20, 1, true); // PCM
	v.setUint16(22, 1, true); // mono
	v.setUint32(24, sampleRate, true);
	v.setUint32(28, sampleRate * 2, true); // byte rate
	v.setUint16(32, 2, true); // block align
	v.setUint16(34, 16, true); // bits per sample
	buf.set(enc.encode('data'), 36);
	v.setUint32(40, dataBytes, true);
	for (let i = 0; i < sampleCount; i++) {
		const sample = Math.round(Math.sin((i / sampleCount) * Math.PI * 2) * 16000);
		v.setInt16(44 + i * 2, sample, true);
	}
	return buf;
}

// -----------------------------------------------------------------------------
// Test 7: Multi-DLL + .reloc + DllMain + Export by Name & Ordinal
// -----------------------------------------------------------------------------
test('E2E: Multi-DLL bundle rebases helper.dll via .reloc, runs DllMain, and calls exports by name and ordinal', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	let addTwoOff = 0;
	let getFlagOff = 0;

	// Build helper.dll with same preferred ImageBase (0x00400000) as app.exe so ModuleLoader MUST rebase it!
	const dllBytes = buildPe32({
		imageBase: DEFAULT_IMAGE_BASE,
		isDll: true,
		entryPointRva: 0x1000,
		rdata: new Uint8Array(16), // [rdataVa + 0] stores DllMain init flag
		buildCode: ({ rdataVa }) => {
			const asm = new X86Asm();
			// DllMain(hModule, fdwReason, lpvReserved) at offset 0:
			// MOV DWORD PTR [rdataVa], 0xCAFEBABE (C7 05 <addr32(reloc)> <imm32>)
			asm.u8(0xc7);
			asm.u8(0x05);
			asm.u32Reloc(rdataVa);
			asm.u32(0xcafe_babe);
			// MOV EAX, 1; RET 12
			asm.movRegImm32(REG.EAX, 1);
			asm.u8(0xc2);
			asm.u16(12);

			// Export 1 (by name "AddTwo", ordinal 1): int __stdcall AddTwo(int a, int b)
			addTwoOff = asm.bytes.length;
			// MOV EAX, [ESP + 4]
			asm.u8(0x8b);
			asm.u8(0x44);
			asm.u8(0x24);
			asm.u8(0x04);
			// ADD EAX, [ESP + 8]
			asm.u8(0x03);
			asm.u8(0x44);
			asm.u8(0x24);
			asm.u8(0x08);
			// RET 8
			asm.u8(0xc2);
			asm.u16(8);

			// Export 2 (by ordinal 2): DWORD __stdcall GetInitFlag(void)
			getFlagOff = asm.bytes.length;
			// MOV EAX, [rdataVa] (A1 <addr32(reloc)>)
			asm.u8(0xa1);
			asm.u32Reloc(rdataVa);
			// RET
			asm.u8(0xc3);

			return { code: asm.build(), relocOffsets: asm.relocOffsets };
		},
		exports: {
			dllName: 'helper.dll',
			ordinalBase: 1,
			funcs: [
				{ name: 'AddTwo', ordinal: 1, rva: 0x1000 + 18 },
				{ ordinal: 2, rva: 0x1000 + 29 },
			],
		},
	});
	// Verify our computed export offsets match the emitted code offsets
	assert.equal(addTwoOff, 18);
	assert.equal(getFlagOff, 29);

	// Build app.exe importing helper.dll!AddTwo (by name) and helper.dll!#2 (by ordinal)
	const exeBytes = buildPe32({
		imageBase: DEFAULT_IMAGE_BASE,
		imports: [
			{ dll: 'helper.dll', funcs: ['AddTwo', 2] },
			{ dll: 'kernel32.dll', funcs: ['ExitProcess'] },
		],
		buildCode: ({ iat }) => {
			const asm = new X86Asm();
			// Call helper.dll!#2 (GetInitFlag) -> must return 0xCAFEBABE
			asm.callIat(iat['helper.dll!#2']);
			// CMP EAX, 0xCAFEBABE (3D BE BA FE CA)
			asm.u8(0x3d);
			asm.u32(0xcafe_babe);
			// JZ +8 (skip failure exit)
			asm.u8(0x74);
			asm.u8(8);
			asm.pushImm8(99);
			asm.callIat(iat['kernel32.dll!ExitProcess']);

			// Call helper.dll!AddTwo(19, 23) -> 42
			asm.pushImm8(23);
			asm.pushImm8(19);
			asm.callIat(iat['helper.dll!AddTwo']);
			// ExitProcess(eax)
			asm.pushReg(REG.EAX);
			asm.callIat(iat['kernel32.dll!ExitProcess']);
			return { code: asm.build() };
		},
	});

	const runner = new X86HleKernel({ kernel });
	const res = await runner.runBundle({
		exeName: 'app.exe',
		files: {
			'app.exe': exeBytes,
			'helper.dll': dllBytes,
		},
	});

	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 42);

	const helperMod = runner.moduleLoader.getModule('helper.dll');
	assert.ok(helperMod !== null);
	assert.notEqual(helperMod.loadBase, DEFAULT_IMAGE_BASE, 'helper.dll should be rebased away from app.exe');
	assert.ok(helperMod.relocationsApplied >= 2, 'helper.dll .reloc entries should be applied');
	assert.equal(runner.mem.readU32(helperMod.loadBase + 0x2000), 0xcafe_babe, 'DllMain should have initialized helper.dll data');
});

// -----------------------------------------------------------------------------
// Test 8: Real .rsrc RT_STRING + RT_BITMAP + CreateCompatibleDC + BitBlt SRCCOPY & SRCINVERT
// -----------------------------------------------------------------------------
test('E2E: real .rsrc RT_STRING and RT_BITMAP with LoadStringA, LoadBitmapA, CreateCompatibleDC, and BitBlt SRCCOPY/SRCINVERT', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	// Build 4x4 24-bit bottom-up DIB (40-byte BITMAPINFOHEADER + 4 rows * 12 bytes = 88 bytes)
	const dib = new Uint8Array(40 + 4 * 12);
	const dv = new DataView(dib.buffer);
	dv.setUint32(0, 40, true); // biSize
	dv.setInt32(4, 4, true); // biWidth
	dv.setInt32(8, 4, true); // biHeight (positive = bottom-up)
	dv.setUint16(12, 1, true); // biPlanes
	dv.setUint16(14, 24, true); // biBitCount
	dv.setUint32(16, 0, true); // biCompression = BI_RGB
	for (let row = 0; row < 4; row++) {
		for (let x = 0; x < 4; x++) {
			const off = 40 + row * 12 + x * 3;
			// Default pixel (R=0x40, G=0x80, B=0xC0) stored as BGR
			dib[off + 0] = 0xc0;
			dib[off + 1] = 0x80;
			dib[off + 2] = 0x40;
		}
	}
	// Bottom-up row 3 is top row (y = 0):
	// (x=0, y=0) -> R=0x11, G=0x22, B=0x33
	dib[40 + 3 * 12 + 0] = 0x33;
	dib[40 + 3 * 12 + 1] = 0x22;
	dib[40 + 3 * 12 + 2] = 0x11;
	// (x=3, y=0) -> R=0xAA, G=0xBB, B=0xCC
	dib[40 + 3 * 12 + 9] = 0xcc;
	dib[40 + 3 * 12 + 10] = 0xbb;
	dib[40 + 3 * 12 + 11] = 0xaa;

	const expectedStr = 'Hello Resource!';
	const rsrcBytes = buildRsrcSection([
		{ typeId: 6, nameId: 1, data: buildStringTableBlock(5, expectedStr) }, // RT_STRING ID 5
		{ typeId: 2, nameId: 101, data: dib }, // RT_BITMAP ID 101
	]);

	const classStr = 'RsrcWin\0';
	const titleStr = 'RsrcTest\0';
	const rdata = new Uint8Array(128);
	rdata.set(enc.encode(classStr), 0);
	const titleOff = classStr.length;
	rdata.set(enc.encode(titleStr), titleOff);
	const strBufOff = 32; // writable buffer in .rdata for LoadStringA

	const fbUpdates = [];
	const peBytes = buildPe32({
		subsystem: 2,
		rdata,
		rsrc: rsrcBytes,
		imports: [
			{ dll: 'kernel32.dll', funcs: ['GetStdHandle', 'WriteFile', 'ExitProcess'] },
			{ dll: 'user32.dll', funcs: ['CreateWindowExA', 'BeginPaint', 'EndPaint', 'LoadStringA', 'LoadBitmapA'] },
			{ dll: 'gdi32.dll', funcs: ['CreateCompatibleDC', 'SelectObject', 'BitBlt', 'DeleteDC', 'DeleteObject'] },
		],
		buildCode: ({ iat, rdataVa }) => {
			const asm = new X86Asm();
			asm.pushReg(REG.EBP);
			asm.movRegReg(REG.EBP, REG.ESP);
			asm.subEspImm8(96);

			// 1. LoadStringA(0, 5, strBuf, 64) -> eax = length
			asm.pushImm8(64);
			asm.pushImm32(rdataVa + strBufOff);
			asm.pushImm8(5);
			asm.pushImm8(0);
			asm.callIat(iat['user32.dll!LoadStringA']);
			asm.movRegReg(REG.ESI, REG.EAX); // esi = strLen

			// Write loaded string to stdout
			asm.pushImm8(0xf5);
			asm.callIat(iat['kernel32.dll!GetStdHandle']);
			asm.leaRegEbpDisp(REG.EDX, -4 & 0xff);
			asm.pushImm8(0);
			asm.pushReg(REG.EDX);
			asm.pushReg(REG.ESI);
			asm.pushImm32(rdataVa + strBufOff);
			asm.pushReg(REG.EAX);
			asm.callIat(iat['kernel32.dll!WriteFile']);

			// 2. CreateWindowExA(0, "RsrcWin", "RsrcTest", WS_POPUP | WS_VISIBLE, 0, 0, 32, 32, 0, 0, 0, 0)
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm32(32);
			asm.pushImm32(32);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm32(0x9000_0000);
			asm.pushImm32(rdataVa + titleOff);
			asm.pushImm32(rdataVa);
			asm.pushImm8(0);
			asm.callIat(iat['user32.dll!CreateWindowExA']);
			asm.movRegReg(REG.ESI, REG.EAX); // esi = hwnd

			// 3. BeginPaint(hwnd, &ps at [ebp-80])
			asm.leaRegEbpDisp(REG.EBX, -80 & 0xff);
			asm.pushReg(REG.EBX);
			asm.pushReg(REG.ESI);
			asm.callIat(iat['user32.dll!BeginPaint']);
			asm.movRegReg(REG.EDI, REG.EAX); // edi = hdc

			// 4. LoadBitmapA(0, 101) -> [ebp-8] = hBmp
			asm.pushImm32(101);
			asm.pushImm8(0);
			asm.callIat(iat['user32.dll!LoadBitmapA']);
			// mov [ebp-8], eax
			asm.u8(0x89);
			asm.u8(0x45);
			asm.u8(-8 & 0xff);

			// 5. CreateCompatibleDC(hdc) -> ebx = memDc
			asm.pushReg(REG.EDI);
			asm.callIat(iat['gdi32.dll!CreateCompatibleDC']);
			asm.movRegReg(REG.EBX, REG.EAX);

			// 6. SelectObject(memDc, hBmp)
			asm.u8(0x8b);
			asm.u8(0x45);
			asm.u8(-8 & 0xff);
			asm.pushReg(REG.EAX);
			asm.pushReg(REG.EBX);
			asm.callIat(iat['gdi32.dll!SelectObject']);

			// 7. BitBlt(hdc, 2, 3, 4, 4, memDc, 0, 0, SRCCOPY=0x00CC0020)
			asm.pushImm32(0x00cc_0020);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushReg(REG.EBX);
			asm.pushImm8(4);
			asm.pushImm8(4);
			asm.pushImm8(3);
			asm.pushImm8(2);
			asm.pushReg(REG.EDI);
			asm.callIat(iat['gdi32.dll!BitBlt']);

			// 8. BitBlt(hdc, 10, 3, 4, 4, memDc, 0, 0, SRCINVERT=0x00660046)
			asm.pushImm32(0x0066_0046);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushReg(REG.EBX);
			asm.pushImm8(4);
			asm.pushImm8(4);
			asm.pushImm8(3);
			asm.pushImm8(10);
			asm.pushReg(REG.EDI);
			asm.callIat(iat['gdi32.dll!BitBlt']);

			// 9. Cleanup + EndPaint + ExitProcess(0)
			asm.pushReg(REG.EBX);
			asm.callIat(iat['gdi32.dll!DeleteDC']);
			asm.u8(0x8b);
			asm.u8(0x45);
			asm.u8(-8 & 0xff);
			asm.pushReg(REG.EAX);
			asm.callIat(iat['gdi32.dll!DeleteObject']);
			asm.leaRegEbpDisp(REG.EDX, -80 & 0xff);
			asm.pushReg(REG.EDX);
			asm.pushReg(REG.ESI);
			asm.callIat(iat['user32.dll!EndPaint']);
			asm.pushImm8(0);
			asm.callIat(iat['kernel32.dll!ExitProcess']);
			return { code: asm.build() };
		},
	});

	const runner = new X86HleKernel({
		kernel,
		callbacks: {
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				fbUpdates.push({ hwnd, width, height, rgba: new Uint8ClampedArray(rgba) });
			},
		},
	});
	const res = await runner.runPe(peBytes);

	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 0);
	assert.equal(res.stdout, expectedStr);
	assert.equal(fbUpdates.length, 1);

	const fb = fbUpdates[0];
	const px = (x, y) => {
		const o = (y * fb.width + x) * 4;
		return [fb.rgba[o], fb.rgba[o + 1], fb.rgba[o + 2], fb.rgba[o + 3]];
	};
	// SRCCOPY at (2, 3) and (5, 3)
	assert.deepEqual(px(2, 3), [0x11, 0x22, 0x33, 255]);
	assert.deepEqual(px(5, 3), [0xaa, 0xbb, 0xcc, 255]);
	assert.deepEqual(px(3, 4), [0x40, 0x80, 0xc0, 255]);
	// SRCINVERT against white (255, 255, 255) at (10, 3) and (13, 3)
	assert.deepEqual(px(10, 3), [0xff ^ 0x11, 0xff ^ 0x22, 0xff ^ 0x33, 255]);
	assert.deepEqual(px(13, 3), [0xff ^ 0xaa, 0xff ^ 0xbb, 0xff ^ 0xcc, 255]);
});

// -----------------------------------------------------------------------------
// Test 9: Real x87 FPU + SSE2 inside PE32
// -----------------------------------------------------------------------------
test('E2E: real x87 FPU (FLD/FMUL/FADDP/FSQRT/FCOMP/FNSTSW/SAHF) + SSE2 (CVTSI2SD/ADDSD/CVTTSD2SI) inside PE32', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	const rdata = new Uint8Array(24);
	const rv = new DataView(rdata.buffer);
	rv.setFloat64(0, 3.0, true);
	rv.setFloat64(8, 4.0, true);
	rv.setFloat64(16, 5.0, true);

	const peBytes = buildPe32({
		rdata,
		imports: [{ dll: 'kernel32.dll', funcs: ['ExitProcess'] }],
		buildCode: ({ iat, rdataVa }) => {
			const asm = new X86Asm();
			// x87 FPU: compute sqrt(3.0^2 + 4.0^2) and compare against 5.0
			// FLD QWORD PTR [rdataVa + 0] (DD 05 <addr>)
			asm.u8(0xdd);
			asm.u8(0x05);
			asm.u32(rdataVa);
			// FMUL ST(0), ST(0) (D8 C8)
			asm.u8(0xd8);
			asm.u8(0xc8);
			// FLD QWORD PTR [rdataVa + 8]
			asm.u8(0xdd);
			asm.u8(0x05);
			asm.u32(rdataVa + 8);
			// FMUL ST(0), ST(0)
			asm.u8(0xd8);
			asm.u8(0xc8);
			// FADDP ST(1), ST(0) (DE C1) -> ST(0) = 25.0
			asm.u8(0xde);
			asm.u8(0xc1);
			// FSQRT (D9 FA) -> ST(0) = 5.0
			asm.u8(0xd9);
			asm.u8(0xfa);
			// FCOMP QWORD PTR [rdataVa + 16] (DC 1D <addr>)
			asm.u8(0xdc);
			asm.u8(0x1d);
			asm.u32(rdataVa + 16);
			// FNSTSW AX (DF E0) + SAHF (9E)
			asm.u8(0xdf);
			asm.u8(0xe0);
			asm.u8(0x9e);
			// JZ +8 (skip failure exit)
			asm.u8(0x74);
			asm.u8(8);
			asm.pushImm8(99);
			asm.callIat(iat['kernel32.dll!ExitProcess']);

			// SSE2: CVTSI2SD XMM0, ECX (17) + CVTSI2SD XMM1, EDX (25) -> ADDSD -> CVTTSD2SI EAX, XMM0 (42)
			asm.movRegImm32(REG.ECX, 17);
			asm.movRegImm32(REG.EDX, 25);
			// CVTSI2SD XMM0, ECX (F2 0F 2A C1)
			asm.u8(0xf2);
			asm.u8(0x0f);
			asm.u8(0x2a);
			asm.u8(0xc1);
			// CVTSI2SD XMM1, EDX (F2 0F 2A CA)
			asm.u8(0xf2);
			asm.u8(0x0f);
			asm.u8(0x2a);
			asm.u8(0xca);
			// ADDSD XMM0, XMM1 (F2 0F 58 C1)
			asm.u8(0xf2);
			asm.u8(0x0f);
			asm.u8(0x58);
			asm.u8(0xc1);
			// CVTTSD2SI EAX, XMM0 (F2 0F 2C C0)
			asm.u8(0xf2);
			asm.u8(0x0f);
			asm.u8(0x2c);
			asm.u8(0xc0);

			asm.pushReg(REG.EAX);
			asm.callIat(iat['kernel32.dll!ExitProcess']);
			return { code: asm.build() };
		},
	});

	const runner = new X86HleKernel({ kernel });
	const res = await runner.runPe(peBytes);

	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 42);
});

// -----------------------------------------------------------------------------
// Test 10: cards.dll + winmm.dll PlaySoundA + ddraw.dll COM + CreateThread/WaitForSingleObject + SharedArrayBuffer SyscallMailbox
// -----------------------------------------------------------------------------
test('E2E: cards.dll + winmm.dll WAV PlaySoundA + ddraw.dll DirectDrawCreate + CreateThread/WaitForSingleObject + SharedArrayBuffer SyscallMailbox', async () => {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();

	// Part A: SharedGuestMemory + SyscallMailbox Atomics round-trip
	const sharedMem = new SharedGuestMemory(16, 32);
	assert.equal(sharedMem.isShared, typeof SharedArrayBuffer !== 'undefined');
	const mailbox = new SyscallMailbox();
	assert.equal(mailbox.isShared, typeof SharedArrayBuffer !== 'undefined');

	const pendingRpc = mailbox.requestSyscallAsync(7, 0x001f_f000, 1208, 1000);
	const serviced = mailbox.servicePendingSyscall((req) => {
		assert.equal(req.thunkId, 7);
		assert.equal(req.esp, 0x001f_f000);
		assert.equal(req.tid, 1208);
		return { eax: 0x1337, esp: (req.esp + 8) >>> 0, errorCode: 0, ok: true };
	});
	assert.equal(serviced, true);
	const rpcResult = await pendingRpc;
	assert.equal(rpcResult.ok, true);
	assert.equal(rpcResult.eax, 0x1337);
	assert.equal(rpcResult.esp, 0x001f_f008);

	// Part B: Real PE32 exercising cards.dll, winmm.dll PlaySoundA, ddraw.dll DirectDrawCreate,
	// and CreateEventA + CreateThread + SetEvent + WaitForSingleObject + GetExitCodeThread.
	const wavBytes = buildTestWav(22050, 64);
	const classStr = 'FullWin\0';
	const rdata = new Uint8Array(32 + wavBytes.length);
	rdata.set(enc.encode(classStr), 0);
	const wavOff = 32;
	rdata.set(wavBytes, wavOff);

	const audioEvents = [];
	const fbUpdates = [];

	const peBytes = buildPe32({
		subsystem: 2,
		rdata,
		imports: [
			{
				dll: 'kernel32.dll',
				funcs: ['CreateEventA', 'SetEvent', 'CreateThread', 'WaitForSingleObject', 'GetExitCodeThread', 'CloseHandle', 'ExitProcess'],
			},
			{ dll: 'user32.dll', funcs: ['CreateWindowExA', 'BeginPaint', 'EndPaint'] },
			{ dll: 'cards.dll', funcs: ['cdtInit', 'cdtDraw', 'cdtTerm'] },
			{ dll: 'winmm.dll', funcs: ['PlaySoundA'] },
			{ dll: 'ddraw.dll', funcs: ['DirectDrawCreate'] },
		],
		buildCode: ({ iat, rdataVa, textVa }) => {
			const asm = new X86Asm();
			// Jump over inline ThreadProc placed at the start of .text so its address is known statically.
			// JMP rel8 (patched right after ThreadProc)
			asm.u8(0xeb);
			const jmpPatchIdx = asm.bytes.length;
			asm.u8(0);

			// ThreadProc(LPVOID lpParam = hEvent): calls SetEvent(lpParam) and returns 77
			const threadProcVa = (textVa + asm.bytes.length) >>> 0;
			// push dword ptr [esp + 4] (FF 74 24 04)
			asm.u8(0xff);
			asm.u8(0x74);
			asm.u8(0x24);
			asm.u8(0x04);
			asm.callIat(iat['kernel32.dll!SetEvent']);
			asm.movRegImm32(REG.EAX, 77);
			asm.u8(0xc2);
			asm.u16(4); // RET 4

			// Patch JMP rel8 target to main entry
			asm.bytes[jmpPatchIdx] = (asm.bytes.length - (jmpPatchIdx + 1)) & 0xff;

			asm.pushReg(REG.EBP);
			asm.movRegReg(REG.EBP, REG.ESP);
			asm.subEspImm8(112);

			// 1. cards.dll!cdtInit(&dx at [ebp-4], &dy at [ebp-8])
			asm.leaRegEbpDisp(REG.EDX, -8 & 0xff);
			asm.leaRegEbpDisp(REG.ECX, -4 & 0xff);
			asm.pushReg(REG.EDX);
			asm.pushReg(REG.ECX);
			asm.callIat(iat['cards.dll!cdtInit']);

			// Create window (100x120) and draw card via cards.dll!cdtDraw
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm32(120);
			asm.pushImm32(100);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm32(0x1000_0000);
			asm.pushImm32(rdataVa);
			asm.pushImm32(rdataVa);
			asm.pushImm8(0);
			asm.callIat(iat['user32.dll!CreateWindowExA']);
			asm.movRegReg(REG.ESI, REG.EAX); // esi = hwnd

			asm.leaRegEbpDisp(REG.EBX, -88 & 0xff);
			asm.pushReg(REG.EBX);
			asm.pushReg(REG.ESI);
			asm.callIat(iat['user32.dll!BeginPaint']);
			asm.movRegReg(REG.EDI, REG.EAX); // edi = hdc

			// cdtDraw(hdc, 4, 4, 0 /* Ace of Clubs */, 0 /* face up */, 0x00FFFFFF)
			asm.pushImm32(0x00ff_ffff);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm8(4);
			asm.pushImm8(4);
			asm.pushReg(REG.EDI);
			asm.callIat(iat['cards.dll!cdtDraw']);

			asm.leaRegEbpDisp(REG.EBX, -88 & 0xff);
			asm.pushReg(REG.EBX);
			asm.pushReg(REG.ESI);
			asm.callIat(iat['user32.dll!EndPaint']);
			asm.callIat(iat['cards.dll!cdtTerm']);

			// 2. winmm.dll!PlaySoundA(wavPtr, 0, SND_MEMORY=0x0004)
			asm.pushImm32(0x0004);
			asm.pushImm8(0);
			asm.pushImm32(rdataVa + wavOff);
			asm.callIat(iat['winmm.dll!PlaySoundA']);

			// 3. ddraw.dll!DirectDrawCreate(0, &lpDD at [ebp-12], 0)
			asm.leaRegEbpDisp(REG.ECX, -12 & 0xff);
			asm.pushImm8(0);
			asm.pushReg(REG.ECX);
			asm.pushImm8(0);
			asm.callIat(iat['ddraw.dll!DirectDrawCreate']);
			// Call lpDD->SetCooperativeLevel(hwnd, DDSCL_NORMAL=8) via COM vtable slot 20 (offset 0x50)
			// mov eax, [ebp-12] (lpDD)
			asm.u8(0x8b);
			asm.u8(0x45);
			asm.u8(-12 & 0xff);
			// mov edx, [eax] (vtable)
			asm.u8(0x8b);
			asm.u8(0x10);
			asm.pushImm8(8); // DDSCL_NORMAL
			asm.pushReg(REG.ESI); // hwnd
			asm.pushReg(REG.EAX); // this = lpDD
			// call dword ptr [edx + 0x50] (FF 52 50)
			asm.u8(0xff);
			asm.u8(0x52);
			asm.u8(0x50);
			// Call lpDD->Release() via COM vtable slot 2 (offset 0x08)
			asm.u8(0x8b);
			asm.u8(0x45);
			asm.u8(-12 & 0xff);
			asm.u8(0x8b);
			asm.u8(0x10);
			asm.pushReg(REG.EAX);
			asm.u8(0xff);
			asm.u8(0x52);
			asm.u8(0x08);

			// 4. CreateEventA(0, manualReset=1, initialState=0, 0) -> ebx = hEvent
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.pushImm8(1);
			asm.pushImm8(0);
			asm.callIat(iat['kernel32.dll!CreateEventA']);
			asm.movRegReg(REG.EBX, REG.EAX);

			// CreateThread(0, 0, threadProcVa, hEvent, 0, &tid at [ebp-16]) -> edi = hThread
			asm.leaRegEbpDisp(REG.EDX, -16 & 0xff);
			asm.pushReg(REG.EDX);
			asm.pushImm8(0);
			asm.pushReg(REG.EBX); // lpParameter = hEvent
			asm.pushImm32(threadProcVa);
			asm.pushImm8(0);
			asm.pushImm8(0);
			asm.callIat(iat['kernel32.dll!CreateThread']);
			asm.movRegReg(REG.EDI, REG.EAX);

			// WaitForSingleObject(hThread, INFINITE)
			asm.pushImm32(0xffff_ffff);
			asm.pushReg(REG.EDI);
			asm.callIat(iat['kernel32.dll!WaitForSingleObject']);

			// WaitForSingleObject(hEvent, 0) -> must be WAIT_OBJECT_0 (0) since thread called SetEvent
			asm.pushImm8(0);
			asm.pushReg(REG.EBX);
			asm.callIat(iat['kernel32.dll!WaitForSingleObject']);
			// TEST EAX, EAX; JZ +8; ExitProcess(98)
			asm.u8(0x85);
			asm.u8(0xc0);
			asm.u8(0x74);
			asm.u8(8);
			asm.pushImm8(98);
			asm.callIat(iat['kernel32.dll!ExitProcess']);

			// GetExitCodeThread(hThread, &exitCode at [ebp-20])
			asm.leaRegEbpDisp(REG.ECX, -20 & 0xff);
			asm.pushReg(REG.ECX);
			asm.pushReg(REG.EDI);
			asm.callIat(iat['kernel32.dll!GetExitCodeThread']);

			// CloseHandle(hThread), CloseHandle(hEvent)
			asm.pushReg(REG.EDI);
			asm.callIat(iat['kernel32.dll!CloseHandle']);
			asm.pushReg(REG.EBX);
			asm.callIat(iat['kernel32.dll!CloseHandle']);

			// ExitProcess([ebp-20]) -> 77
			asm.u8(0x8b);
			asm.u8(0x45);
			asm.u8(-20 & 0xff);
			asm.pushReg(REG.EAX);
			asm.callIat(iat['kernel32.dll!ExitProcess']);
			return { code: asm.build() };
		},
	});

	const runner = new X86HleKernel({
		kernel,
		sharedMemory: true,
		callbacks: {
			onAudioPlay: (pcm, sampleRate, channels) => {
				audioEvents.push({ length: pcm.length, sampleRate, channels });
			},
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				fbUpdates.push({ hwnd, width, height, rgba: new Uint8ClampedArray(rgba) });
			},
		},
	});
	const res = await runner.runPe(peBytes);

	assert.equal(res.exited, true);
	assert.equal(res.exitCode, 77);
	assert.equal(audioEvents.length, 1);
	assert.equal(audioEvents[0].sampleRate, 22050);
	assert.equal(audioEvents[0].channels, 1);
	assert.equal(audioEvents[0].length, 64);
	assert.equal(fbUpdates.length, 1);
	// Verify cards.dll actually drew non-white pixels onto the window framebuffer
	const hasDrawnCardPixel = fbUpdates[0].rgba.some((val, idx) => (idx % 4) !== 3 && val !== 255);
	assert.equal(hasDrawnCardPixel, true);
	// Verify WAIT_OBJECT_0 constant exported cleanly
	assert.equal(WAIT_OBJECT_0, 0);
});

test('wasmJit: high-mapped KUSER_SHARED_DATA read, FS: override, LEAVE, FF /2, ADC/SBB, 8-bit ALU, BSWAP, NOT/NEG, and SMC invalidation', async () => {
	const { WasmJitCache } = await import('./wasmJit.ts');
	const memInterp = new GuestMemory(16, 64);
	const memJit = new GuestMemory(16, 64);
	for (const m of [memInterp, memJit]) {
		m.initTebPeb(DEFAULT_IMAGE_BASE, 100, 101);
	}

	const codeAddr = 0x0040_2000;
	const subAddr = 0x0040_2100;
	const iatSlot = 0x0040_3000;
	const code = [
		// Read KUSER_SHARED_DATA.NtMajorVersion at 0x7FFE026C (high-mapped, would OOB without bounds fallback)
		0xa1, 0x6c, 0x02, 0xfe, 0x7f,             // mov eax, [0x7ffe026c] -> 5
		// FS:[0x18] reads TEB self-pointer
		0x64, 0x8b, 0x1d, 0x18, 0x00, 0x00, 0x00, // mov ebx, fs:[0x18]
		// 8-bit ALU + MOV r8, imm8 + TEST AL, imm8
		0xb1, 0x12,                               // mov cl, 0x12
		0x80, 0xc1, 0x0e,                         // add cl, 0x0e -> 0x20
		0xa8, 0x01,                               // test al, 1
		// ADC / SBB + NOT / NEG + BSWAP + XCHG
		0xba, 0xff, 0xff, 0xff, 0xff,             // mov edx, 0xffffffff
		0x83, 0xc2, 0x01,                         // add edx, 1 (sets CF=1)
		0x13, 0xc2,                               // adc eax, edx -> 5 + 0 + 1 = 6
		0xf7, 0xd8,                               // neg eax -> -6
		0xf7, 0xd0,                               // not eax -> 5
		0x0f, 0xc8,                               // bswap eax -> 0x05000000
		0x91,                                     // xchg eax, ecx
		// Indirect CALL [iatSlot] -> subAddr
		0xff, 0x15, iatSlot & 0xff, (iatSlot >>> 8) & 0xff, (iatSlot >>> 16) & 0xff, (iatSlot >>> 24) & 0xff,
		0xf4,                                     // hlt
	];
	const subCode = [
		0x55,                                     // push ebp
		0x89, 0xe5,                               // mov ebp, esp
		0x83, 0xc0, 0x07,                         // add eax, 7
		0xc9,                                     // leave
		0xc3,                                     // ret
	];

	for (const m of [memInterp, memJit]) {
		m.writeBytes(codeAddr, new Uint8Array(code));
		m.writeBytes(subAddr, new Uint8Array(subCode));
		m.writeU32(iatSlot, subAddr);
	}

	const cpuInterp = new X86Cpu(memInterp);
	const cpuJit = new X86Cpu(memJit);
	for (const c of [cpuInterp, cpuJit]) {
		c.eip = codeAddr;
		c.regs[REG.ESP] = STACK_TOP;
		c.fsBase = 0x0000_2000;
	}

	while (!cpuInterp.halted) cpuInterp.step();

	const jit = new WasmJitCache(1);
	while (!cpuJit.halted) {
		const ran = jit.tryExecuteBurst(cpuJit, 100);
		if (ran === 0) cpuJit.step();
	}

	for (let r = 0; r < 8; r++) {
		assert.equal(cpuJit.regs[r] >>> 0, cpuInterp.regs[r] >>> 0, `GPR ${r} mismatch`);
	}
	assert.equal(cpuJit.eflags >>> 0, cpuInterp.eflags >>> 0, 'EFLAGS mismatch');
	assert.ok(jit.getStats().jitInstructionsExecuted >= 14, 'Expected wasmJit to execute full sequence');

	// Verify SMC range invalidation evicts modified block automatically
	memJit.writeBytes(subAddr, new Uint8Array([0x55, 0x89, 0xe5, 0x83, 0xc0, 0x0a, 0xc9, 0xc3]));
	cpuJit.eip = subAddr;
	cpuJit.regs[REG.EAX] = 10;
	cpuJit.regs[REG.ESP] = STACK_TOP - 4;
	memJit.writeU32(STACK_TOP - 4, codeAddr + code.length - 1); // return to HLT
	cpuJit.halted = false;
	jit.tryExecuteBurst(cpuJit, 20);
	assert.equal(cpuJit.regs[REG.EAX] >>> 0, 20, 'SMC write must invalidate stale compiled block');
});
