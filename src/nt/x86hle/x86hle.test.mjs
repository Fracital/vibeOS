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
	imports = [], // Array<{ dll: string, funcs: string[] }>
	rdata = new Uint8Array(0),
	buildCode, // (ctx: { iat: Record<string, number>, rdataVa: number, textVa: number }) => { code: Uint8Array, relocOffsets?: number[] }
}) {
	const TEXT_RVA = 0x1000;
	const RDATA_RVA = 0x2000;
	const IDATA_RVA = 0x3000;
	const RELOC_RVA = 0x4000;

	// Build .idata section first so we know exact IAT virtual addresses for buildCode()
	const idata = new Uint8Array(0x1000);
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
			const key = `${imp.dll.toLowerCase()}!${imp.funcs[i]}`;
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
			const hintNameOff = cursor;
			idataView.setUint16(hintNameOff, 0, true);
			cursor = writeCString(idata, hintNameOff + 2, meta.funcs[i]);
			cursor = align4(cursor);
			const hintNameRva = IDATA_RVA + hintNameOff;
			idataView.setUint32(meta.iltOff + i * 4, hintNameRva, true);
			idataView.setUint32(meta.iatOff + i * 4, hintNameRva, true);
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

	const sections = [
		{ name: '.text', rva: TEXT_RVA, raw: textRaw, vsize: Math.max(codeBytes.length, 0x200), chars: 0x6000_0020 },
		{ name: '.rdata', rva: RDATA_RVA, raw: rdataRaw, vsize: Math.max(rdata.length, 0x200), chars: 0x4000_0040 },
		{ name: '.idata', rva: IDATA_RVA, raw: idataRaw, vsize: Math.max(cursor, 0x200), chars: 0xc000_0040 },
	];
	if (hasReloc) {
		sections.push({ name: '.reloc', rva: RELOC_RVA, raw: relocRaw, vsize: relocDirSize, chars: 0x4200_0040 });
	}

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
	v.setUint16(0x96, 0x0102, true); // EXECUTABLE_IMAGE | 32BIT_MACHINE

	// Optional Header PE32 (0x98..0x177)
	const opt = 0x98;
	v.setUint16(opt + 0, 0x010b, true); // PE32 magic
	v.setUint32(opt + 16, TEXT_RVA, true); // AddressOfEntryPoint
	v.setUint32(opt + 28, imageBase >>> 0, true); // ImageBase
	v.setUint32(opt + 32, 0x1000, true); // SectionAlignment
	v.setUint32(opt + 36, 0x200, true); // FileAlignment
	v.setUint16(opt + 40, 6, true); // MajorOperatingSystemVersion
	v.setUint32(opt + 56, hasReloc ? 0x5000 : 0x4000, true); // SizeOfImage
	v.setUint32(opt + 60, headersSize, true); // SizeOfHeaders
	v.setUint16(opt + 68, subsystem, true); // Subsystem
	v.setUint32(opt + 92, 16, true); // NumberOfRvaAndSizes

	// Data Directory 1: Import Table
	v.setUint32(opt + 96 + 1 * 8, IDATA_RVA, true);
	v.setUint32(opt + 96 + 1 * 8 + 4, descTableSize, true);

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

			// 1. CreateWindowExA(0, "MyWinClass", "Win32 HLE Window", WS_VISIBLE=0x10000000, 10, 20, 64, 48, 0, 0, 0, 0)
			asm.pushImm8(0); // lpParam
			asm.pushImm8(0); // hInstance
			asm.pushImm8(0); // hMenu
			asm.pushImm8(0); // hWndParent
			asm.pushImm32(48); // height
			asm.pushImm32(64); // width
			asm.pushImm32(20); // y
			asm.pushImm32(10); // x
			asm.pushImm32(0x1000_0000); // WS_VISIBLE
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
