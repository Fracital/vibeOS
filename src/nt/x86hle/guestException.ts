// Shared guest exception inspection, SEH3 scope-table walking, and structured
// fault reporting for x86-32 Win32 HLE (_CxxThrowException, RaiseException,
// RtlRaiseException, and CRT raise()).

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';

export const CXX_EXCEPTION_CODE = 0xe06d_7363;
export const EXCEPTION_NONCONTINUABLE = 0x0000_0001;
export const DBG_PRINTEXCEPTION_C = 0x4001_0006;
export const DBG_PRINTEXCEPTION_WIDE_C = 0x4001_000a;
export const MS_VC_EXCEPTION = 0x406d_1388;

export interface GuestExceptionReport {
	kind: 'cxx' | 'seh' | 'signal';
	code: number;
	eip: number;
	esp: number;
	ebp: number;
	exceptionObject: number;
	throwInfo: number;
	typeName: string | null;
	rawTypeName: string | null;
	what: string | null;
	signal?: number;
	signalName?: string;
	source: string;
	sehChainDepth: number;
}

export interface CxxCatchableTypeInfo {
	pType: number;
	rawName: string;
	name: string;
	size: number;
}

export interface CxxExceptionInfo {
	typeName: string | null;
	rawTypeName: string | null;
	what: string | null;
	catchableTypes: CxxCatchableTypeInfo[];
}

export interface Seh3ScopeEntry {
	level: number;
	prev: number;
	filter: number;
	handler: number;
}

function hex8(v: number): string {
	return `0x${(v >>> 0).toString(16).padStart(8, '0')}`;
}

function inGuestBounds(mem: GuestMemory, addr: number, size = 4): boolean {
	const u = addr >>> 0;
	return u >= 0x1000 && u + size <= mem.byteLength;
}

const PRIMITIVE_MSVC_TYPES: Record<string, string> = {
	'.H': 'int',
	'.I': 'unsigned int',
	'.J': 'long',
	'.K': 'unsigned long',
	'.D': 'char',
	'.E': 'unsigned char',
	'.F': 'short',
	'.G': 'unsigned short',
	'.M': 'float',
	'.N': 'double',
	'._N': 'bool',
	'._J': '__int64',
	'._K': 'unsigned __int64',
	'.PBD': 'const char *',
	'.PAD': 'char *',
	'.PAX': 'void *',
	'.PBX': 'const void *',
};

const MSVC_SIGNALS: Record<number, string> = {
	2: 'SIGINT',
	4: 'SIGILL',
	6: 'SIGABRT_COMPAT',
	8: 'SIGFPE',
	11: 'SIGSEGV',
	15: 'SIGTERM',
	21: 'SIGBREAK',
	22: 'SIGABRT',
};

/**
 * Converts an MSVC RTTI TypeDescriptor decorated name (such as
 * `.?AVruntime_error@std@@` or `.H`) into a readable C++ type name.
 */
export function formatMsvcTypeName(raw: string): string {
	if (!raw) return '';
	const prim = PRIMITIVE_MSVC_TYPES[raw];
	if (prim !== undefined) return prim;
	// Class/struct/union/enum RTTI names: .?AVname@ns@@, .?AUname@ns@@, .?AT..., .?AW4...
	const m = raw.match(/^\.\?A([VUT]|W4)(.+?)@@$/);
	if (m) {
		const parts = m[2].split('@').filter(Boolean);
		if (parts.length > 0) {
			return parts.reverse().join('::');
		}
	}
	return raw;
}

function readPrintableAsciiCString(mem: GuestMemory, ptr: number, maxLen = 256): string | null {
	const u = ptr >>> 0;
	if (!inGuestBounds(mem, u, 1)) return null;
	const limit = Math.min(maxLen, mem.byteLength - u);
	let out = '';
	for (let i = 0; i < limit; i++) {
		const b = mem.readU8((u + i) >>> 0);
		if (b === 0) return out.length > 0 ? out : null;
		if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) || b > 0x7e) return null;
		out += String.fromCharCode(b);
	}
	return null;
}

/**
 * Reads catchable type names and optional std::exception::what() text from an
 * MSVC x86-32 thrown C++ object and its _ThrowInfo descriptor.
 */
export function readCxxExceptionInfo(mem: GuestMemory, pObj: number, pThrowInfo: number): CxxExceptionInfo {
	const obj = pObj >>> 0;
	const throwInfo = pThrowInfo >>> 0;
	const catchableTypes: CxxCatchableTypeInfo[] = [];

	if (throwInfo !== 0 && inGuestBounds(mem, throwInfo, 16)) {
		const pCta = mem.readU32((throwInfo + 12) >>> 0);
		if (inGuestBounds(mem, pCta, 8)) {
			const count = Math.min(mem.readU32(pCta), 32);
			for (let i = 0; i < count; i++) {
				const slotAddr = (pCta + 4 + i * 4) >>> 0;
				if (!inGuestBounds(mem, slotAddr, 4)) break;
				const pCt = mem.readU32(slotAddr);
				if (!inGuestBounds(mem, pCt, 28)) continue;
				const pType = mem.readU32((pCt + 4) >>> 0);
				const size = mem.readU32((pCt + 20) >>> 0);
				const rawName = inGuestBounds(mem, pType, 10) ? mem.readCString((pType + 8) >>> 0, 256) : '';
				catchableTypes.push({
					pType,
					rawName,
					name: formatMsvcTypeName(rawName),
					size,
				});
			}
		}
	}

	const first = catchableTypes[0];
	const rawTypeName = first && first.rawName.length > 0 ? first.rawName : null;
	const typeName = first && first.name.length > 0 ? first.name : rawTypeName;

	// Best-effort read of std::exception::_What at [pObj + 4] when the thrown
	// object inherits from exception (or looks like an MSVC exception object).
	let what: string | null = null;
	const looksLikeStdException = catchableTypes.some((ct) => /exception|error|failure|bad_/i.test(ct.rawName));
	if (obj !== 0 && looksLikeStdException && inGuestBounds(mem, obj, 8)) {
		const whatPtr = mem.readU32((obj + 4) >>> 0);
		what = readPrintableAsciiCString(mem, whatPtr, 256);
	}

	return { typeName, rawTypeName, what, catchableTypes };
}

/**
 * Walks the VC SEH3 scope table attached to registration node `rn`
 * (`[rn+8] = scopetable`, `[rn+12] = trylevel`) from the current try level
 * outward to -1. Shared by `coverageMsvcrt.ts!_except_handler3` and fault
 * reporting so there is a single SEH3 scope-table walker.
 */
export function walkSeh3ScopeTable(mem: GuestMemory, rn: number): Seh3ScopeEntry[] {
	if (!inGuestBounds(mem, rn, 16)) return [];
	const scope = mem.readU32((rn + 8) >>> 0);
	let level = mem.readI32((rn + 12) >>> 0);
	const out: Seh3ScopeEntry[] = [];
	for (let guard = 0; guard < 256 && level !== -1; guard++) {
		if (level < 0 || level > 0x10000) break;
		const entry = (scope + level * 12) >>> 0;
		if (!inGuestBounds(mem, entry, 12)) break;
		const prev = mem.readI32(entry);
		const filter = mem.readU32((entry + 4) >>> 0);
		const handler = mem.readU32((entry + 8) >>> 0);
		out.push({ level, prev, filter, handler });
		level = prev;
	}
	return out;
}

/**
 * Counts the number of valid SEH registration frames currently linked at FS:[0].
 */
export function countSehChainDepth(mem: GuestMemory, fsBase: number): number {
	const fs = fsBase >>> 0;
	if (!inGuestBounds(mem, fs, 4)) return 0;
	let node = mem.readU32(fs);
	let depth = 0;
	while (depth < 64 && node !== 0 && node !== 0xffff_ffff && inGuestBounds(mem, node, 8)) {
		depth++;
		const next = mem.readU32(node);
		if (next <= node) break;
		node = next;
	}
	return depth;
}

/**
 * Returns true for continuable debugger-notification exceptions that Windows
 * ignores when no debugger is attached and no SEH handler claims them.
 */
export function isInformationalException(code: number, flags: number): boolean {
	if ((flags & EXCEPTION_NONCONTINUABLE) !== 0) return false;
	const c = code >>> 0;
	return c === DBG_PRINTEXCEPTION_C || c === DBG_PRINTEXCEPTION_WIDE_C || c === MS_VC_EXCEPTION;
}

export function signalNameOf(sig: number): string {
	return MSVC_SIGNALS[sig] ?? `SIG_${sig}`;
}

export class GuestExceptionError extends Error {
	readonly report: GuestExceptionReport;
	readonly eip: number;
	readonly code: number;
	readonly typeName: string | null;
	readonly what: string | null;

	constructor(report: GuestExceptionReport) {
		let msg: string;
		if (report.kind === 'cxx') {
			const typePart = report.typeName ?? 'unknown';
			const whatPart = report.what !== null ? `, what=${JSON.stringify(report.what)}` : '';
			msg =
				`Unhandled C++ exception (${hex8(report.code)}) at EIP=${hex8(report.eip)} ` +
				`[type=${typePart}${whatPart}, pObj=${hex8(report.exceptionObject)}, ` +
				`pThrowInfo=${hex8(report.throwInfo)}, source=${report.source}, sehFrames=${report.sehChainDepth}]`;
		} else if (report.kind === 'signal') {
			const sigName = report.signalName ?? signalNameOf(report.signal ?? report.code);
			msg =
				`Unhandled guest signal ${sigName} (${report.signal ?? report.code}) ` +
				`at EIP=${hex8(report.eip)} [source=${report.source}]`;
		} else {
			msg =
				`Unhandled structured exception (${hex8(report.code)}) at EIP=${hex8(report.eip)} ` +
				`[source=${report.source}, sehFrames=${report.sehChainDepth}]`;
		}
		super(msg);
		this.name = 'GuestExceptionError';
		this.report = report;
		this.eip = report.eip >>> 0;
		this.code = report.code >>> 0;
		this.typeName = report.typeName;
		this.what = report.what;
	}
}

/**
 * Halts the CPU at the actual C++ throw site and throws a structured
 * GuestExceptionError with the C++ exception type name and what() text.
 */
export function haltWithCxxFault(
	cpu: X86Cpu,
	mem: GuestMemory,
	pObj: number,
	pThrowInfo: number,
	throwSite: number,
	source: string,
	sehChainDepth?: number,
): never {
	const info = readCxxExceptionInfo(mem, pObj, pThrowInfo);
	const site = throwSite >>> 0;
	const depth = sehChainDepth ?? countSehChainDepth(mem, cpu.fsBase);
	cpu.eip = site;
	cpu.halted = true;
	throw new GuestExceptionError({
		kind: 'cxx',
		code: CXX_EXCEPTION_CODE,
		eip: site,
		esp: cpu.esp >>> 0,
		ebp: cpu.ebp >>> 0,
		exceptionObject: pObj >>> 0,
		throwInfo: pThrowInfo >>> 0,
		typeName: info.typeName,
		rawTypeName: info.rawTypeName,
		what: info.what,
		source,
		sehChainDepth: depth,
	});
}

/**
 * Halts the CPU at the actual structured-exception raise site and throws a
 * structured GuestExceptionError.
 */
export function haltWithSehFault(
	cpu: X86Cpu,
	mem: GuestMemory,
	code: number,
	raiseSite: number,
	source: string,
	sehChainDepth?: number,
	pObj = 0,
	pThrowInfo = 0,
): never {
	if ((code >>> 0) === CXX_EXCEPTION_CODE) {
		haltWithCxxFault(cpu, mem, pObj, pThrowInfo, raiseSite, source, sehChainDepth);
	}
	const site = raiseSite >>> 0;
	const depth = sehChainDepth ?? countSehChainDepth(mem, cpu.fsBase);
	cpu.eip = site;
	cpu.halted = true;
	throw new GuestExceptionError({
		kind: 'seh',
		code: code >>> 0,
		eip: site,
		esp: cpu.esp >>> 0,
		ebp: cpu.ebp >>> 0,
		exceptionObject: 0,
		throwInfo: 0,
		typeName: null,
		rawTypeName: null,
		what: null,
		source,
		sehChainDepth: depth,
	});
}

/**
 * Returns true if the instruction at `rip` is a user-mode privileged opcode
 * whose #GP(0) fault maps to STATUS_PRIVILEGED_INSTRUCTION (0xC0000096) on
 * Windows x64 rather than STATUS_ACCESS_VIOLATION (0xC0000005).
 */
export function isPrivilegedX64Opcode(mem: GuestMemory, rip: number): boolean {
	const base = rip >>> 0;
	if (base >= mem.byteLength) return false;
	let off = 0;
	while (off < 8 && base + off < mem.byteLength) {
		const b = mem.readU8(base + off);
		// Legacy prefixes: operand/address size, segment overrides, lock/rep
		if (
			b === 0x66 || b === 0x67 ||
			b === 0x26 || b === 0x2e || b === 0x36 || b === 0x3e || b === 0x64 || b === 0x65 ||
			b === 0xf0 || b === 0xf2 || b === 0xf3
		) {
			off++;
			continue;
		}
		break;
	}
	if (base + off < mem.byteLength) {
		const rex = mem.readU8(base + off);
		if (rex >= 0x40 && rex <= 0x4f) off++;
	}
	if (base + off >= mem.byteLength) return false;
	const op = mem.readU8(base + off);
	// INSB/INSW/INSD/OUTSB/OUTSW/OUTSD, IN/OUT imm8/DX, HLT, CLI, STI
	if (
		(op >= 0x6c && op <= 0x6f) ||
		(op >= 0xe4 && op <= 0xe7) ||
		(op >= 0xec && op <= 0xef) ||
		op === 0xf4 || op === 0xfa || op === 0xfb
	) {
		return true;
	}
	if (op === 0x0f && base + off + 1 < mem.byteLength) {
		const op2 = mem.readU8(base + off + 1);
		// CLTS, INVD, WBINVD, MOV CR/DR, WRMSR, RDMSR
		if (
			op2 === 0x06 || op2 === 0x08 || op2 === 0x09 ||
			(op2 >= 0x20 && op2 <= 0x23) ||
			op2 === 0x30 || op2 === 0x32
		) {
			return true;
		}
		// LGDT/LIDT (0F 01 /2, /3)
		if (op2 === 0x01 && base + off + 2 < mem.byteLength) {
			const reg = (mem.readU8(base + off + 2) >> 3) & 7;
			if (reg === 2 || reg === 3) return true;
		}
	}
	return false;
}

/**
 * Maps an x86-64 hardware fault vector/error code at `rip` to the matching
 * Windows NTSTATUS exception code for VEH/SEH dispatch.
 */
export function classifyX64FaultStatus(
	mem: GuestMemory,
	vector: number,
	errorCode: number | undefined,
	rip: number,
): number {
	switch (vector) {
		case 0: return 0xc000_0094; // STATUS_INTEGER_DIVIDE_BY_ZERO
		case 3: return 0x8000_0003; // STATUS_BREAKPOINT
		case 6: return 0xc000_001d; // STATUS_ILLEGAL_INSTRUCTION
		case 13:
			if ((errorCode ?? 0) === 0 && isPrivilegedX64Opcode(mem, rip)) {
				return 0xc000_0096; // STATUS_PRIVILEGED_INSTRUCTION
			}
			return 0xc000_0005; // STATUS_ACCESS_VIOLATION
		case 14: return 0xc000_0005; // STATUS_ACCESS_VIOLATION
		default: return 0xc000_0001; // STATUS_UNSUCCESSFUL
	}
}

/**
 * Halts the CPU at the CRT raise() call site and throws a structured
 * GuestExceptionError for an unhandled SIG_DFL signal.
 */
export function haltWithSignalFault(cpu: X86Cpu, sig: number, raiseSite: number, source = 'raise'): never {
	const site = raiseSite >>> 0;
	const name = signalNameOf(sig);
	cpu.eip = site;
	cpu.halted = true;
	throw new GuestExceptionError({
		kind: 'signal',
		code: sig >>> 0,
		eip: site,
		esp: cpu.esp >>> 0,
		ebp: cpu.ebp >>> 0,
		exceptionObject: 0,
		throwInfo: 0,
		typeName: null,
		rawTypeName: null,
		what: null,
		signal: sig,
		signalName: name,
		source,
		sehChainDepth: 0,
	});
}
