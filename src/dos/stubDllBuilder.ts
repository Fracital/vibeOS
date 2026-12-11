// Builds drop-in replacement DLLs for guest startup modules that do work the vibeDOS desktop
// never needs (telemetry, CEIP/SQM, driver and Windows Update plumbing, error reporting,
// compatibility appraisers). The stub keeps the real DLL's machine, preferred image base,
// subsystem, export DLL name, ordinal base, every export name and ordinal and every
// forwarder, so the loader binds callers exactly as before; each code export becomes
// `mov eax, imm32; ret [n]` and each data export points at zeroed writable memory.
//
// x86 stdcall exports must pop their own arguments, so the stub's `ret n` comes from the
// real function: the return found by walking its code with a small instruction-length
// decoder from the export's entry (following jmp thunks and tail calls), or a table of
// well-known entry points. Plans can override any export.

export interface PeSection {
	name: string;
	virtualAddress: number;
	virtualSize: number;
	rawOffset: number;
	rawSize: number;
	characteristics: number;
}

export interface PeExport {
	ordinal: number;
	name: string | null;
	rva: number;
	forwarder: string | null;
	isData: boolean;
}

export interface PeImageInfo {
	machine: number;
	is64: boolean;
	imageBase: bigint;
	subsystem: number;
	dllCharacteristics: number;
	majorOs: number;
	minorOs: number;
	majorSubsystem: number;
	minorSubsystem: number;
	timeDateStamp: number;
	sections: PeSection[];
	dllName: string;
	ordinalBase: number;
	exports: PeExport[];
}

export interface StubExportSpec {
	// value left in eax/rax (HRESULT, BOOL, DWORD error code)
	ret?: number;
	// bytes of stack arguments a 32-bit stdcall export pops; inferred when absent
	argBytes?: number;
}

export interface StubDllOptions {
	defaultRet?: number;
	exports?: Record<string, StubExportSpec>;
	// recorded in the stub's export-section padding so a guest disk shows where it came from
	tag?: string;
}

export interface StubDllResult {
	bytes: Uint8Array;
	exports: { name: string | null; ordinal: number; kind: 'code' | 'data' | 'forward'; ret: number; argBytes: number; inferred: boolean }[];
}

export const IMAGE_FILE_MACHINE_I386 = 0x14c;
export const IMAGE_FILE_MACHINE_AMD64 = 0x8664;
const SCN_CODE = 0x00000020;
const SCN_IDATA = 0x00000040;
const SCN_EXEC = 0x20000000;
const SCN_READ = 0x40000000;
const SCN_WRITE = 0x80000000;
const FILE_ALIGN = 0x200;
const SECT_ALIGN = 0x1000;

function u16(b: Uint8Array, o: number): number {
	return b[o] | (b[o + 1] << 8);
}

function u32(b: Uint8Array, o: number): number {
	return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function cstr(b: Uint8Array, o: number, max = 512): string {
	let s = '';
	for (let i = 0; i < max && o + i < b.length && b[o + i] !== 0; i++) s += String.fromCharCode(b[o + i]);
	return s;
}

function align(n: number, a: number): number {
	return Math.ceil(n / a) * a;
}

export function rvaToOffset(sections: PeSection[], rva: number): number {
	for (const s of sections) {
		const size = Math.max(s.virtualSize, s.rawSize);
		if (rva >= s.virtualAddress && rva < s.virtualAddress + size) {
			const off = rva - s.virtualAddress;
			return off < s.rawSize ? s.rawOffset + off : -1;
		}
	}
	return -1;
}

export function parsePeImage(pe: Uint8Array): PeImageInfo {
	if (u16(pe, 0) !== 0x5a4d) throw new Error('pe: missing MZ');
	const nt = u32(pe, 0x3c);
	if (u32(pe, nt) !== 0x4550) throw new Error('pe: missing PE signature');
	const machine = u16(pe, nt + 4);
	const nsec = u16(pe, nt + 6);
	const timeDateStamp = u32(pe, nt + 8);
	const optSize = u16(pe, nt + 0x14);
	const opt = nt + 0x18;
	const magic = u16(pe, opt);
	const is64 = magic === 0x20b;
	const imageBase = is64 ? BigInt(u32(pe, opt + 0x18)) | (BigInt(u32(pe, opt + 0x1c)) << 32n) : BigInt(u32(pe, opt + 0x1c));
	const ddOff = opt + (is64 ? 0x70 : 0x60);
	const sections: PeSection[] = [];
	const st = opt + optSize;
	for (let i = 0; i < nsec; i++) {
		const s = st + i * 40;
		sections.push({
			name: cstr(pe, s, 8),
			virtualSize: u32(pe, s + 8),
			virtualAddress: u32(pe, s + 12),
			rawSize: u32(pe, s + 16),
			rawOffset: u32(pe, s + 20),
			characteristics: u32(pe, s + 36),
		});
	}
	const expRva = u32(pe, ddOff);
	const expSize = u32(pe, ddOff + 4);
	const info: PeImageInfo = {
		machine,
		is64,
		imageBase,
		subsystem: u16(pe, opt + 0x44),
		dllCharacteristics: u16(pe, opt + 0x46),
		majorOs: u16(pe, opt + 0x28),
		minorOs: u16(pe, opt + 0x2a),
		majorSubsystem: u16(pe, opt + 0x30),
		minorSubsystem: u16(pe, opt + 0x32),
		timeDateStamp,
		sections,
		dllName: '',
		ordinalBase: 1,
		exports: [],
	};
	if (expRva === 0) return info;
	const eo = rvaToOffset(sections, expRva);
	if (eo < 0) return info;
	info.dllName = cstr(pe, rvaToOffset(sections, u32(pe, eo + 12)));
	info.ordinalBase = u32(pe, eo + 16);
	const nFuncs = u32(pe, eo + 20);
	const nNames = u32(pe, eo + 24);
	const eat = rvaToOffset(sections, u32(pe, eo + 28));
	const names = rvaToOffset(sections, u32(pe, eo + 32));
	const ords = rvaToOffset(sections, u32(pe, eo + 36));
	const nameOf = new Map<number, string>();
	for (let i = 0; i < nNames; i++) {
		nameOf.set(u16(pe, ords + i * 2), cstr(pe, rvaToOffset(sections, u32(pe, names + i * 4))));
	}
	for (let i = 0; i < nFuncs; i++) {
		const rva = u32(pe, eat + i * 4);
		if (rva === 0) continue;
		const isForward = rva >= expRva && rva < expRva + expSize;
		const sec = sections.find((s) => rva >= s.virtualAddress && rva < s.virtualAddress + Math.max(s.virtualSize, s.rawSize));
		info.exports.push({
			ordinal: info.ordinalBase + i,
			name: nameOf.get(i) ?? null,
			rva,
			forwarder: isForward ? cstr(pe, rvaToOffset(sections, rva)) : null,
			isData: !isForward && (!sec || (sec.characteristics & SCN_EXEC) === 0),
		});
	}
	return info;
}

// stack bytes of well-known DLL entry points whose bodies often end in shared epilogues
export const KNOWN_STDCALL_ARG_BYTES: Readonly<Record<string, number>> = {
	DllCanUnloadNow: 0,
	DllGetClassObject: 12,
	DllRegisterServer: 0,
	DllUnregisterServer: 0,
	DllInstall: 8,
	DllMain: 12,
	DllGetActivationFactory: 8,
	ServiceMain: 8,
	SvchostPushServiceGlobals: 4,
	SvcEntry_Main: 8,
};

// one-byte opcodes followed by a ModRM byte (32-bit code)
const MODRM_1 = new Set<number>([
	0x00, 0x01, 0x02, 0x03, 0x08, 0x09, 0x0a, 0x0b, 0x10, 0x11, 0x12, 0x13, 0x18, 0x19, 0x1a, 0x1b, 0x20, 0x21, 0x22, 0x23,
	0x28, 0x29, 0x2a, 0x2b, 0x30, 0x31, 0x32, 0x33, 0x38, 0x39, 0x3a, 0x3b, 0x62, 0x63, 0x69, 0x6b, 0x80, 0x81, 0x82, 0x83,
	0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8d, 0x8e, 0x8f, 0xc0, 0xc1, 0xc4, 0xc5, 0xc6, 0xc7, 0xd0, 0xd1,
	0xd2, 0xd3, 0xd8, 0xd9, 0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf, 0xf6, 0xf7, 0xfe, 0xff,
]);
const IMM8_1 = new Set<number>([0x04, 0x0c, 0x14, 0x1c, 0x24, 0x2c, 0x34, 0x3c, 0x6a, 0xa8, 0xcd, 0xd4, 0xd5, 0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xeb]);
const IMMZ_1 = new Set<number>([0x05, 0x0d, 0x15, 0x1d, 0x25, 0x2d, 0x35, 0x3d, 0x68, 0xa9, 0xe8, 0xe9]);

// length of the x86 (32-bit) instruction at `o`, or -1 for bytes this decoder does not know
export function x86InstructionLength(b: Uint8Array, o: number): number {
	const start = o;
	let opSize16 = false;
	let addr16 = false;
	for (let n = 0; n < 15; n++) {
		const p = b[o];
		if (p === 0x66) opSize16 = true;
		else if (p === 0x67) addr16 = true;
		else if (p !== 0xf0 && p !== 0xf2 && p !== 0xf3 && p !== 0x2e && p !== 0x36 && p !== 0x3e && p !== 0x26 && p !== 0x64 && p !== 0x65) break;
		o++;
	}
	const immZ = opSize16 ? 2 : 4;
	const modrmLen = (at: number): number => {
		const m = b[at];
		const mod = m >> 6;
		const rm = m & 7;
		if (addr16) {
			if (mod === 3) return 1;
			if (mod === 0 && rm === 6) return 3;
			return 1 + (mod === 1 ? 1 : mod === 2 ? 2 : 0);
		}
		let len = 1;
		if (mod === 3) return len;
		if (rm === 4) {
			len++;
			if (mod === 0 && (b[at + 1] & 7) === 5) len += 4;
		}
		if (mod === 0 && rm === 5) len += 4;
		if (mod === 1) len += 1;
		if (mod === 2) len += 4;
		return len;
	};
	const op = b[o++];
	if (op === 0x0f) {
		const op2 = b[o++];
		if (op2 >= 0x80 && op2 <= 0x8f) return o + 4 - start;
		if (op2 === 0x38) return o + 1 + modrmLen(o + 1) - start;
		if (op2 === 0x3a) return o + 1 + modrmLen(o + 1) + 1 - start;
		const noModrm = op2 === 0x05 || op2 === 0x06 || op2 === 0x07 || op2 === 0x08 || op2 === 0x09 || op2 === 0x0b || op2 === 0x30 || op2 === 0x31 || op2 === 0x32 || op2 === 0x33 || op2 === 0x34 || op2 === 0x35 || op2 === 0x77 || op2 === 0xa0 || op2 === 0xa1 || op2 === 0xa2 || op2 === 0xa8 || op2 === 0xa9 || op2 === 0xaa || (op2 >= 0xc8 && op2 <= 0xcf);
		if (noModrm) return o - start;
		const imm8 = op2 === 0x70 || op2 === 0x71 || op2 === 0x72 || op2 === 0x73 || op2 === 0xa4 || op2 === 0xac || op2 === 0xba || op2 === 0xc2 || op2 === 0xc4 || op2 === 0xc5 || op2 === 0xc6;
		return o + modrmLen(o) + (imm8 ? 1 : 0) - start;
	}
	if (MODRM_1.has(op)) {
		let len = o + modrmLen(o) - start;
		if (op === 0x80 || op === 0x82 || op === 0x83 || op === 0x6b || op === 0xc0 || op === 0xc1 || op === 0xc6) len += 1;
		else if (op === 0x81 || op === 0x69 || op === 0xc7) len += immZ;
		else if (op === 0xf6 && ((b[o] >> 3) & 7) < 2) len += 1;
		else if (op === 0xf7 && ((b[o] >> 3) & 7) < 2) len += immZ;
		return len;
	}
	if (IMM8_1.has(op) || (op >= 0x70 && op <= 0x7f) || (op >= 0xb0 && op <= 0xb7)) return o + 1 - start;
	if (IMMZ_1.has(op) || (op >= 0xb8 && op <= 0xbf)) return o + immZ - start;
	if (op >= 0xa0 && op <= 0xa3) return o + (addr16 ? 2 : 4) - start;
	if (op === 0xc2 || op === 0xca) return o + 2 - start;
	if (op === 0xc8) return o + 3 - start;
	if (op === 0x9a || op === 0xea) return o + immZ + 2 - start;
	// remaining one-byte opcodes without operands (push/pop/inc/dec/xchg/string ops, ...)
	return o - start;
}

// MSVC __SEH_prolog4 frame: push imm8|imm32 (frame size), push imm32 (scope table), call
function isSehPrologue(b: Uint8Array, o: number): boolean {
	if (b[o] === 0x6a && b[o + 2] === 0x68 && b[o + 7] === 0xe8) return true;
	return b[o] === 0x68 && b[o + 5] === 0x68 && b[o + 10] === 0xe8;
}

// bytes a 32-bit export pops on return, or null when its code could not be followed to a ret.
// The first `ret imm16` or bare `ret` ends the scan, except in an SEH-framed function: its
// exception filters sit inline and end in a bare `ret` that is not the function's own return,
// so there the scan runs on to a `ret imm16` or to a bare `ret` followed by padding.
export function inferStdcallArgBytes(pe: Uint8Array, info: PeImageInfo, rva: number): number | null {
	let cur = rva;
	for (let hop = 0; hop < 4; hop++) {
		const startOff = rvaToOffset(info.sections, cur);
		if (startOff < 0) return null;
		let off = startOff;
		if (pe[off] === 0x8b && pe[off + 1] === 0xff) off += 2;
		const seh = isSehPrologue(pe, off);
		const end = Math.min(pe.length - 16, off + 0x4000);
		let sawBareRet = false;
		let next: number | null = null;
		while (off < end) {
			const op = pe[off];
			const len = op === 0xf3 && pe[off + 1] === 0xc3 ? 2 : x86InstructionLength(pe, off);
			if (len <= 0) break;
			const after = pe[off + len];
			if (op === 0xc2) return u16(pe, off + 1);
			if (op === 0xc3 || (len === 2 && op === 0xf3)) {
				if (!seh || after === 0xcc || after === 0x90) return 0;
				sawBareRet = true;
			} else if (op === 0xe9 && (off === startOff || after === 0xcc || after === 0x90 || !seh)) {
				// a leading thunk or a tail call ending the function
				next = cur + (off - startOff) + 5 + (u32(pe, off + 1) | 0);
				break;
			}
			off += len;
		}
		if (next === null) return sawBareRet ? 0 : null;
		cur = next;
	}
	return null;
}

function writeU16(b: Uint8Array, o: number, v: number): void {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
}

function writeU32(b: Uint8Array, o: number, v: number): void {
	b[o] = v & 0xff;
	b[o + 1] = (v >>> 8) & 0xff;
	b[o + 2] = (v >>> 16) & 0xff;
	b[o + 3] = (v >>> 24) & 0xff;
}

function writeAscii(b: Uint8Array, o: number, s: string): number {
	for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i) & 0x7f;
	b[o + s.length] = 0;
	return s.length + 1;
}

// standard PE image checksum (16-bit folded sum plus file length)
export function peChecksum(pe: Uint8Array, checksumOffset: number): number {
	let sum = 0;
	for (let i = 0; i < pe.length; i += 2) {
		if (i === checksumOffset || i === checksumOffset + 2) continue;
		sum += pe[i] | ((i + 1 < pe.length ? pe[i + 1] : 0) << 8);
		sum = (sum & 0xffff) + (sum >>> 16);
	}
	sum = (sum & 0xffff) + (sum >>> 16);
	return (sum + pe.length) >>> 0;
}

export function buildStubDll(real: Uint8Array, options: StubDllOptions = {}): StubDllResult {
	const info = parsePeImage(real);
	if (info.machine !== IMAGE_FILE_MACHINE_I386 && info.machine !== IMAGE_FILE_MACHINE_AMD64) {
		throw new Error(`stub: unsupported machine 0x${info.machine.toString(16)}`);
	}
	const is64 = info.is64;
	const defaultRet = options.defaultRet ?? 0;
	const specs = options.exports ?? {};

	// code: DllMain first, then one stub per distinct (ret, argBytes)
	const code: number[] = [];
	const stubAt = new Map<string, number>();
	const emit = (ret: number, argBytes: number): number => {
		const key = `${ret >>> 0}:${argBytes}`;
		const known = stubAt.get(key);
		if (known !== undefined) return known;
		const at = code.length;
		code.push(0xb8, ret & 0xff, (ret >>> 8) & 0xff, (ret >>> 16) & 0xff, (ret >>> 24) & 0xff);
		if (!is64 && argBytes > 0) code.push(0xc2, argBytes & 0xff, (argBytes >>> 8) & 0xff);
		else code.push(0xc3);
		while (code.length % 8 !== 0) code.push(0xcc);
		stubAt.set(key, at);
		return at;
	};
	const dllMainAt = emit(1, is64 ? 0 : 12);

	const result: StubDllResult['exports'] = [];
	const exportPlan: { ordinal: number; name: string | null; codeOff: number; dataOff: number; forwarder: string | null }[] = [];
	let dataBytes = 0;
	for (const e of info.exports) {
		const spec = (e.name && specs[e.name]) || specs[`#${e.ordinal}`] || {};
		if (e.forwarder) {
			exportPlan.push({ ordinal: e.ordinal, name: e.name, codeOff: -1, dataOff: -1, forwarder: e.forwarder });
			result.push({ name: e.name, ordinal: e.ordinal, kind: 'forward', ret: 0, argBytes: 0, inferred: false });
			continue;
		}
		if (e.isData) {
			exportPlan.push({ ordinal: e.ordinal, name: e.name, codeOff: -1, dataOff: dataBytes, forwarder: null });
			dataBytes += 64;
			result.push({ name: e.name, ordinal: e.ordinal, kind: 'data', ret: 0, argBytes: 0, inferred: false });
			continue;
		}
		const ret = spec.ret ?? defaultRet;
		const known = e.name !== null ? KNOWN_STDCALL_ARG_BYTES[e.name] : undefined;
		let argBytes = spec.argBytes ?? known ?? 0;
		let inferred = false;
		if (!is64 && spec.argBytes === undefined && known === undefined) {
			argBytes = inferStdcallArgBytes(real, info, e.rva) ?? 0;
			inferred = true;
		}
		exportPlan.push({ ordinal: e.ordinal, name: e.name, codeOff: emit(ret, argBytes), dataOff: -1, forwarder: null });
		result.push({ name: e.name, ordinal: e.ordinal, kind: 'code', ret: ret >>> 0, argBytes, inferred });
	}

	// layout: headers | .text | .rdata (exports) | .data (zeroed data exports) | .reloc
	const nSections = dataBytes > 0 ? 4 : 3;
	const optSize = is64 ? 0xf0 : 0xe0;
	const ntOff = 0x80;
	const headersSize = align(ntOff + 4 + 20 + optSize + nSections * 40, FILE_ALIGN);
	const textRva = SECT_ALIGN;
	const textRaw = align(Math.max(code.length, 1), FILE_ALIGN);
	const rdataRva = textRva + align(code.length, SECT_ALIGN);

	// export section contents
	const named = exportPlan.filter((e) => e.name !== null).sort((a, b) => (a.name! < b.name! ? -1 : a.name! > b.name! ? 1 : 0));
	const maxOrdinal = exportPlan.reduce((m, e) => Math.max(m, e.ordinal), info.ordinalBase - 1);
	const nFuncs = Math.max(0, maxOrdinal - info.ordinalBase + 1);
	const dllName = info.dllName || 'stub.dll';
	const tag = options.tag ?? '';
	let strBytes = dllName.length + 1 + (tag ? tag.length + 1 : 0);
	for (const e of named) strBytes += e.name!.length + 1;
	for (const e of exportPlan) if (e.forwarder) strBytes += e.forwarder.length + 1;
	const edataSize = 40 + nFuncs * 4 + named.length * 4 + named.length * 2 + strBytes;
	const rdata = new Uint8Array(align(edataSize, 4));
	const eatOff = 40;
	const namesOff = eatOff + nFuncs * 4;
	const ordsOff = namesOff + named.length * 4;
	let strOff = ordsOff + named.length * 2;
	const dataRva = rdataRva + align(rdata.length, SECT_ALIGN);
	const relocRva = dataBytes > 0 ? dataRva + align(dataBytes, SECT_ALIGN) : dataRva;

	writeU32(rdata, 4, info.timeDateStamp);
	writeU32(rdata, 16, info.ordinalBase);
	writeU32(rdata, 20, nFuncs);
	writeU32(rdata, 24, named.length);
	writeU32(rdata, 28, rdataRva + eatOff);
	writeU32(rdata, 32, rdataRva + namesOff);
	writeU32(rdata, 36, rdataRva + ordsOff);
	writeU32(rdata, 12, rdataRva + strOff);
	strOff += writeAscii(rdata, strOff, dllName);
	if (tag) strOff += writeAscii(rdata, strOff, tag);
	for (const e of exportPlan) {
		const slot = eatOff + (e.ordinal - info.ordinalBase) * 4;
		if (e.forwarder) {
			writeU32(rdata, slot, rdataRva + strOff);
			strOff += writeAscii(rdata, strOff, e.forwarder);
		} else if (e.dataOff >= 0) {
			writeU32(rdata, slot, dataRva + e.dataOff);
		} else {
			writeU32(rdata, slot, textRva + e.codeOff);
		}
	}
	named.forEach((e, i) => {
		writeU32(rdata, namesOff + i * 4, rdataRva + strOff);
		strOff += writeAscii(rdata, strOff, e.name!);
		writeU16(rdata, ordsOff + i * 2, e.ordinal - info.ordinalBase);
	});

	// one empty base relocation block: the image is position independent but stays relocatable
	const reloc = new Uint8Array(8);
	writeU32(reloc, 0, textRva);
	writeU32(reloc, 4, 8);

	const rdataRaw = align(rdata.length, FILE_ALIGN);
	const dataRaw = 0;
	const relocRaw = FILE_ALIGN;
	const textFile = headersSize;
	const rdataFile = textFile + textRaw;
	const relocFile = rdataFile + rdataRaw;
	const total = relocFile + relocRaw;
	const imageSize = relocRva + SECT_ALIGN;
	const out = new Uint8Array(total);

	// DOS header with a stub that only carries the "MZ" and e_lfanew
	writeU16(out, 0, 0x5a4d);
	writeU16(out, 2, 0x90);
	writeU16(out, 4, 3);
	writeU16(out, 8, 4);
	writeU16(out, 0x0c, 0xffff);
	writeU16(out, 0x10, 0xb8);
	writeU16(out, 0x18, 0x40);
	writeU32(out, 0x3c, ntOff);
	writeU32(out, ntOff, 0x4550);
	const coff = ntOff + 4;
	writeU16(out, coff, info.machine);
	writeU16(out, coff + 2, nSections);
	writeU32(out, coff + 4, info.timeDateStamp);
	writeU16(out, coff + 16, optSize);
	// executable image, DLL, plus 32BIT_MACHINE or LARGE_ADDRESS_AWARE
	writeU16(out, coff + 18, 0x2002 | (is64 ? 0x0020 : 0x0100));
	const opt = coff + 20;
	writeU16(out, opt, is64 ? 0x20b : 0x10b);
	out[opt + 2] = 14;
	writeU32(out, opt + 4, textRaw);
	writeU32(out, opt + 8, rdataRaw + relocRaw);
	writeU32(out, opt + 16, textRva + dllMainAt);
	writeU32(out, opt + 20, textRva);
	if (is64) {
		writeU32(out, opt + 24, Number(info.imageBase & 0xffffffffn));
		writeU32(out, opt + 28, Number(info.imageBase >> 32n));
	} else {
		writeU32(out, opt + 24, rdataRva);
		writeU32(out, opt + 28, Number(info.imageBase));
	}
	writeU32(out, opt + 32, SECT_ALIGN);
	writeU32(out, opt + 36, FILE_ALIGN);
	writeU16(out, opt + 40, info.majorOs);
	writeU16(out, opt + 42, info.minorOs);
	writeU16(out, opt + 48, info.majorSubsystem);
	writeU16(out, opt + 50, info.minorSubsystem);
	writeU32(out, opt + 56, imageSize);
	writeU32(out, opt + 60, headersSize);
	writeU16(out, opt + 68, info.subsystem);
	// keep DYNAMIC_BASE and NX_COMPAT, drop FORCE_INTEGRITY and GUARD_CF (the stub is unsigned and has no CFG table)
	writeU16(out, opt + 70, info.dllCharacteristics & 0x0140);
	const sizes = opt + 72;
	if (is64) {
		writeU32(out, sizes, 0x40000);
		writeU32(out, sizes + 8, 0x1000);
		writeU32(out, sizes + 16, 0x100000);
		writeU32(out, sizes + 24, 0x1000);
		writeU32(out, sizes + 36, 16);
	} else {
		writeU32(out, sizes, 0x40000);
		writeU32(out, sizes + 4, 0x1000);
		writeU32(out, sizes + 8, 0x100000);
		writeU32(out, sizes + 12, 0x1000);
		writeU32(out, sizes + 20, 16);
	}
	const dd = opt + (is64 ? 0x70 : 0x60);
	writeU32(out, dd, rdataRva);
	writeU32(out, dd + 4, edataSize);
	writeU32(out, dd + 5 * 8, relocRva);
	writeU32(out, dd + 5 * 8 + 4, reloc.length);

	let sh = opt + optSize;
	const section = (name: string, vsize: number, rva: number, rawSize: number, rawOff: number, flags: number): void => {
		for (let i = 0; i < 8; i++) out[sh + i] = i < name.length ? name.charCodeAt(i) : 0;
		writeU32(out, sh + 8, vsize);
		writeU32(out, sh + 12, rva);
		writeU32(out, sh + 16, rawSize);
		writeU32(out, sh + 20, rawOff);
		writeU32(out, sh + 36, flags);
		sh += 40;
	};
	section('.text', code.length, textRva, textRaw, textFile, SCN_CODE | SCN_EXEC | SCN_READ);
	section('.rdata', edataSize, rdataRva, rdataRaw, rdataFile, SCN_IDATA | SCN_READ);
	if (dataBytes > 0) section('.data', dataBytes, dataRva, dataRaw, 0, 0x80 | SCN_READ | SCN_WRITE);
	section('.reloc', reloc.length, relocRva, relocRaw, relocFile, SCN_IDATA | SCN_READ | 0x02000000);

	out.set(code, textFile);
	out.set(rdata, rdataFile);
	out.set(reloc, relocFile);
	writeU32(out, opt + 64, peChecksum(out, opt + 64));
	return { bytes: out, exports: result };
}
