// Standalone msvcrt.dll C stdio, stdlib, string, ctype, and MinGW CRT runtime
// backed by NtKernel VFS and GuestMemory for the x86-32 Win32 HLE runner.

import type { NtKernel } from '../ntoskrnl';
import type { GuestMemory } from './memory';
import type { ResolvedImportRecord } from './peLoader';
import type { X86Cpu } from './cpu';

const FILE_STRUCT_SIZE = 32;
const SEEK_SET = 0;
const SEEK_CUR = 1;
const SEEK_END = 2;
const EOF = -1;

// Standard errno constants
const ENOENT = 2;
const EBADF = 9;
const EACCES = 13;
const EEXIST = 17;
const EINVAL = 22;

// Standard _stat st_mode flags
const S_IFDIR = 0x4000;
const S_IFREG = 0x8000;

interface MsvcrtFileStream {
	filePtr: number;
	fd: number;
	kind: 'stdin' | 'stdout' | 'stderr' | 'file';
	posixPath: string;
	readable: boolean;
	writable: boolean;
	append: boolean;
	data: Uint8Array;
	size: number;
	pos: number;
	eof: boolean;
	error: boolean;
	dirty: boolean;
	ungetByte: number; // -1 if none
	mode: number;
}

export interface MsvcrtStdioOptions {
	kernel: NtKernel;
	mem: GuestMemory;
	env?: Map<string, string>;
	getCwdPosix?: () => string;
	getMainModulePath?: () => string;
	getCommandLine?: () => string;
	onStdout?: (text: string) => void;
	onStderr?: (text: string) => void;
	onExit?: (code: number) => void;
	onHleThunk?: (thunkAddr: number) => Promise<void> | void;
	createThread?: (startAddr: number, param: number, stackSize: number, flags: number) => { handle: number; tid: number };
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function splitCommandLine(cmdLine: string): string[] {
	const args: string[] = [];
	let i = 0;
	const n = cmdLine.length;
	while (i < n) {
		while (i < n && (cmdLine[i] === ' ' || cmdLine[i] === '\t')) i++;
		if (i >= n) break;
		let arg = '';
		let inQuotes = false;
		while (i < n) {
			const ch = cmdLine[i];
			if (ch === '"') {
				inQuotes = !inQuotes;
				i++;
			} else if (!inQuotes && (ch === ' ' || ch === '\t')) {
				break;
			} else {
				arg += ch;
				i++;
			}
		}
		args.push(arg);
	}
	return args;
}

function isSpaceCode(c: number): boolean {
	return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0b || c === 0x0c || c === 0x0d;
}

function isDigitCode(c: number): boolean {
	return c >= 0x30 && c <= 0x39;
}

function isUpperCode(c: number): boolean {
	return c >= 0x41 && c <= 0x5a;
}

function isLowerCode(c: number): boolean {
	return c >= 0x61 && c <= 0x7a;
}

function isAlphaCode(c: number): boolean {
	return isUpperCode(c) || isLowerCode(c);
}

function isAlnumCode(c: number): boolean {
	return isAlphaCode(c) || isDigitCode(c);
}

function isXdigitCode(c: number): boolean {
	return isDigitCode(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
}

function isPrintCode(c: number): boolean {
	return c >= 0x20 && c <= 0x7e;
}

function isCntrlCode(c: number): boolean {
	return (c >= 0x00 && c <= 0x1f) || c === 0x7f;
}

function isGraphCode(c: number): boolean {
	return c >= 0x21 && c <= 0x7e;
}

function isPunctCode(c: number): boolean {
	return isGraphCode(c) && !isAlnumCode(c);
}

const ERRNO_MESSAGES: Record<number, string> = {
	0: 'No error',
	1: 'Operation not permitted',
	2: 'No such file or directory',
	5: 'Input/output error',
	9: 'Bad file descriptor',
	12: 'Not enough space',
	13: 'Permission denied',
	17: 'File exists',
	20: 'Not a directory',
	21: 'Is a directory',
	22: 'Invalid argument',
	24: 'Too many open files',
	28: 'No space left on device',
	34: 'Result too large',
};

// data exports a coverage pack owns (iostream statics, time zone variables):
// the pack names the size and fills the value in the block this class allocates,
// so patchDataImports and the pack's own code see one address per process
interface PackDataExport {
	size: number;
	init?: (mem: GuestMemory, addr: number) => void;
}
const packDataExports = new Map<string, PackDataExport>();

export function registerCrtDataExport(name: string, size: number, init?: (mem: GuestMemory, addr: number) => void): void {
	packDataExports.set(name, { size, init });
}

export class MsvcrtStdio {
	readonly kernel: NtKernel;
	readonly mem: GuestMemory;
	readonly env: Map<string, string>;
	private readonly getCwdPosix: () => string;
	private readonly getMainModulePath: () => string;
	private readonly getCommandLine: () => string;
	private readonly onStdout: (text: string) => void;
	private readonly onStderr: (text: string) => void;
	private readonly onExit: (code: number) => void;
	private onHleThunk?: (thunkAddr: number) => Promise<void> | void;
	private readonly createThread?: (startAddr: number, param: number, stackSize: number, flags: number) => { handle: number; tid: number };

	private readonly streamsByPtr = new Map<number, MsvcrtFileStream>();
	private readonly streamsByFd = new Map<number, MsvcrtFileStream>();
	private nextFd = 3;

	// Guest addresses for CRT global data objects
	private iobBaseAddr = 0;
	private errnoAddr = 0;
	private fmodeAddr = 0;
	private commodeAddr = 0;
	private mbCurMaxAddr = 0;
	private initenvAddr = 0;
	private environAddr = 0;
	private winitenvAddr = 0;
	private wenvironAddr = 0;
	private acmdlnAddr = 0;
	private wcmdlnAddr = 0;
	private wargvAddr = 0;
	private mbctypeAddr = 0;
	private hugeAddr = 0;
	private argcAddr = 0;
	private argvAddr = 0;
	private lconvAddr = 0;
	private localeCStrAddr = 0;
	private pctypePtrAddr = 0;
	private pctypeTableAddr = 0;
	private sysNerrAddr = 0;
	private readonly packDataAddrs = new Map<string, number>();

	private readonly envStringCache = new Map<string, number>();
	private readonly strerrorCache = new Map<number, number>();
	private readonly signalHandlers = new Map<number, number>();
	private readonly atexitHandlers: number[] = [];

	private randSeed = 1;
	private readonly startTimeMs = Date.now();
	private exitCode = 0;
	private exited = false;

	constructor(options: MsvcrtStdioOptions) {
		this.kernel = options.kernel;
		this.mem = options.mem;
		this.env = options.env ?? new Map<string, string>();
		this.getCwdPosix = options.getCwdPosix ?? (() => this.kernel.objectManager.windowsToPosix('C:\\'));
		this.getMainModulePath = options.getMainModulePath ?? (() => 'C:\\app.exe');
		this.getCommandLine = options.getCommandLine ?? (() => this.env.get('VIBEOS_CMDLINE') ?? this.getMainModulePath());
		this.onStdout = options.onStdout ?? (() => {});
		this.onStderr = options.onStderr ?? (() => {});
		this.onExit = options.onExit ?? (() => {});
		this.onHleThunk = options.onHleThunk;
		this.createThread = options.createThread;
	}

	setHleThunkCallback(cb: (thunkAddr: number) => Promise<void> | void): void {
		this.onHleThunk = cb;
	}

	getExitState(): { exited: boolean; exitCode: number } {
		return { exited: this.exited, exitCode: this.exitCode };
	}

	// =========================================================================
	// CRT Global Data Allocation & PE IAT Data-Import Patching
	// =========================================================================

	ensureIob(): number {
		if (this.iobBaseAddr !== 0) return this.iobBaseAddr;
		this.iobBaseAddr = this.mem.heapAlloc(FILE_STRUCT_SIZE * 3, true);
		const kinds: Array<'stdin' | 'stdout' | 'stderr'> = ['stdin', 'stdout', 'stderr'];
		for (let i = 0; i < 3; i++) {
			const ptr = (this.iobBaseAddr + i * FILE_STRUCT_SIZE) >>> 0;
			this.mem.writeU32(ptr + 16, i); // _file = fd
			const stream: MsvcrtFileStream = {
				filePtr: ptr,
				fd: i,
				kind: kinds[i],
				posixPath: '',
				readable: i === 0,
				writable: i !== 0,
				append: false,
				data: new Uint8Array(0),
				size: 0,
				pos: 0,
				eof: false,
				error: false,
				dirty: false,
				ungetByte: -1,
				mode: 0x4000, // _O_TEXT
			};
			this.streamsByPtr.set(ptr, stream);
			this.streamsByFd.set(i, stream);
		}
		return this.iobBaseAddr;
	}

	private ensureErrno(): number {
		if (this.errnoAddr === 0) {
			this.errnoAddr = this.mem.heapAlloc(4, true);
		}
		return this.errnoAddr;
	}

	private setErrno(code: number): void {
		this.mem.writeU32(this.ensureErrno(), code >>> 0);
	}

	private ensureFmode(): number {
		if (this.fmodeAddr === 0) {
			this.fmodeAddr = this.mem.heapAlloc(4, true);
		}
		return this.fmodeAddr;
	}

	private ensureCommode(): number {
		if (this.commodeAddr === 0) {
			this.commodeAddr = this.mem.heapAlloc(4, true);
		}
		return this.commodeAddr;
	}

	private ensureMbCurMax(): number {
		if (this.mbCurMaxAddr === 0) {
			this.mbCurMaxAddr = this.mem.heapAlloc(4, true);
			this.mem.writeU32(this.mbCurMaxAddr, 1);
		}
		return this.mbCurMaxAddr;
	}

	private buildEnvpArray(): number {
		const entries: string[] = [];
		for (const [k, v] of this.env.entries()) {
			entries.push(`${k}=${v}`);
		}
		const arr = this.mem.heapAlloc((entries.length + 1) * 4, true);
		for (let i = 0; i < entries.length; i++) {
			const sPtr = this.mem.allocStaticStringA(entries[i]);
			this.mem.writeU32(arr + i * 4, sPtr);
		}
		this.mem.writeU32(arr + entries.length * 4, 0);
		return arr;
	}

	private buildWideEnvpArray(): number {
		const entries: string[] = [];
		for (const [k, v] of this.env.entries()) {
			entries.push(`${k}=${v}`);
		}
		const arr = this.mem.heapAlloc((entries.length + 1) * 4, true);
		for (let i = 0; i < entries.length; i++) {
			const sPtr = this.mem.allocStaticStringW(entries[i]);
			this.mem.writeU32(arr + i * 4, sPtr);
		}
		this.mem.writeU32(arr + entries.length * 4, 0);
		return arr;
	}

	private ensureInitenv(): number {
		if (this.initenvAddr === 0) {
			this.initenvAddr = this.mem.heapAlloc(4, true);
			this.mem.writeU32(this.initenvAddr, this.buildEnvpArray());
		}
		return this.initenvAddr;
	}

	private ensureEnviron(): number {
		if (this.environAddr === 0) {
			this.environAddr = this.mem.heapAlloc(4, true);
			this.mem.writeU32(this.environAddr, this.buildEnvpArray());
		}
		return this.environAddr;
	}

	private ensureWinitenv(): number {
		if (this.winitenvAddr === 0) {
			this.winitenvAddr = this.mem.heapAlloc(4, true);
			this.mem.writeU32(this.winitenvAddr, this.buildWideEnvpArray());
		}
		return this.winitenvAddr;
	}

	private ensureWenviron(): number {
		if (this.wenvironAddr === 0) {
			this.wenvironAddr = this.mem.heapAlloc(4, true);
			this.mem.writeU32(this.wenvironAddr, this.buildWideEnvpArray());
		}
		return this.wenvironAddr;
	}

	private ensureAcmdln(): number {
		if (this.acmdlnAddr === 0) {
			this.acmdlnAddr = this.mem.heapAlloc(4, true);
			const strPtr = this.mem.allocStaticStringA(this.getCommandLine());
			this.mem.writeU32(this.acmdlnAddr, strPtr);
		}
		return this.acmdlnAddr;
	}

	private ensureWcmdln(): number {
		if (this.wcmdlnAddr === 0) {
			this.wcmdlnAddr = this.mem.heapAlloc(4, true);
			const strPtr = this.mem.allocStaticStringW(this.getCommandLine());
			this.mem.writeU32(this.wcmdlnAddr, strPtr);
		}
		return this.wcmdlnAddr;
	}

	private ensurePctype(): number {
		if (this.pctypePtrAddr === 0) {
			this.pctypeTableAddr = this.mem.heapAlloc(257 * 2, true);
			// Fill standard MSVC _pctype flags for ASCII 0..255
			// _UPPER=0x01, _LOWER=0x02, _DIGIT=0x04, _SPACE=0x08,
			// _PUNCT=0x10, _CONTROL=0x20, _BLANK=0x40, _HEX=0x80, _ALPHA=0x0103
			for (let c = 0; c < 256; c++) {
				let mask = 0;
				if (isUpperCode(c)) mask |= 0x01 | 0x0100;
				if (isLowerCode(c)) mask |= 0x02 | 0x0100;
				if (isDigitCode(c)) mask |= 0x04;
				if (isSpaceCode(c)) mask |= 0x08;
				if (isPunctCode(c)) mask |= 0x10;
				if (isCntrlCode(c)) mask |= 0x20;
				if (c === 0x20 || c === 0x09) mask |= 0x40;
				if (isXdigitCode(c)) mask |= 0x80;
				this.mem.writeU16(this.pctypeTableAddr + (c + 1) * 2, mask);
			}
			this.pctypePtrAddr = this.mem.heapAlloc(4, true);
			this.mem.writeU32(this.pctypePtrAddr, (this.pctypeTableAddr + 2) >>> 0);
		}
		return this.pctypePtrAddr;
	}

	private ensureLconv(): number {
		if (this.lconvAddr !== 0) return this.lconvAddr;
		// struct lconv on Win32 x86 (10 char* fields + 8 char fields = 48 bytes)
		this.lconvAddr = this.mem.heapAlloc(64, true);
		const dot = this.mem.allocStaticStringA('.');
		const empty = this.mem.allocStaticStringA('');
		this.mem.writeU32(this.lconvAddr + 0, dot); // decimal_point
		this.mem.writeU32(this.lconvAddr + 4, empty); // thousands_sep
		this.mem.writeU32(this.lconvAddr + 8, empty); // grouping
		this.mem.writeU32(this.lconvAddr + 12, empty); // int_curr_symbol
		this.mem.writeU32(this.lconvAddr + 16, empty); // currency_symbol
		this.mem.writeU32(this.lconvAddr + 20, empty); // mon_decimal_point
		this.mem.writeU32(this.lconvAddr + 24, empty); // mon_thousands_sep
		this.mem.writeU32(this.lconvAddr + 28, empty); // mon_grouping
		this.mem.writeU32(this.lconvAddr + 32, empty); // positive_sign
		this.mem.writeU32(this.lconvAddr + 36, empty); // negative_sign
		for (let i = 40; i < 48; i++) {
			this.mem.writeU8(this.lconvAddr + i, 0x7f); // CHAR_MAX
		}
		return this.lconvAddr;
	}

	private ensureLocaleCStr(): number {
		if (this.localeCStrAddr === 0) {
			this.localeCStrAddr = this.mem.allocStaticStringA('C');
		}
		return this.localeCStrAddr;
	}

	getDataExportAddress(funcName: string): number | null {
		const norm = funcName.endsWith('_dll') ? funcName.slice(0, -4) : funcName;
		switch (norm) {
			case '_iob':
				return this.ensureIob();
			case '__mb_cur_max':
				return this.ensureMbCurMax();
			case '_commode':
				return this.ensureCommode();
			case '_fmode':
				return this.ensureFmode();
			case '_adjust_fdiv':
				return this.ensureCommode();
			case '__initenv':
				return this.ensureInitenv();
			case '_environ':
				return this.ensureEnviron();
			case '__winitenv':
				return this.ensureWinitenv();
			case '_wenviron':
				return this.ensureWenviron();
			case '_acmdln':
				return this.ensureAcmdln();
			case '_wcmdln':
				return this.ensureWcmdln();
			case '_pctype':
			case '_pwctype':
				return this.ensurePctype();
			case '_mbctype':
				if (this.mbctypeAddr === 0) this.mbctypeAddr = this.mem.heapAlloc(257, true);
				return this.mbctypeAddr;
			case '__argc':
				if (this.argcAddr === 0) this.argcAddr = this.mem.heapAlloc(4, true);
				return this.argcAddr;
			case '__argv':
				if (this.argvAddr === 0) this.argvAddr = this.mem.heapAlloc(4, true);
				return this.argvAddr;
			case '__wargv':
				if (this.wargvAddr === 0) this.wargvAddr = this.mem.heapAlloc(4, true);
				return this.wargvAddr;
			case '_HUGE':
				if (this.hugeAddr === 0) {
					this.hugeAddr = this.mem.heapAlloc(8, true);
					this.mem.writeF64(this.hugeAddr, Number.POSITIVE_INFINITY);
				}
				return this.hugeAddr;
			case '_sys_nerr':
				if (this.sysNerrAddr === 0) {
					this.sysNerrAddr = this.mem.heapAlloc(4, true);
					this.mem.writeU32(this.sysNerrAddr, 43);
				}
				return this.sysNerrAddr;
			default: {
				const pack = packDataExports.get(norm);
				if (!pack) return null;
				let addr = this.packDataAddrs.get(norm);
				if (addr === undefined) {
					addr = this.mem.heapAlloc(Math.max(4, pack.size), true);
					pack.init?.(this.mem, addr);
					this.packDataAddrs.set(norm, addr);
				}
				return addr;
			}
		}
	}

	// Patch PE32 IAT slots for msvcrt.dll data imports so guest code dereferencing
	// __imp___iob, __imp____mb_cur_max, __imp___fmode, etc. gets real guest RAM pointers.
	patchDataImports(resolvedImports: ResolvedImportRecord[]): number {
		let patched = 0;
		for (const imp of resolvedImports) {
			const dll = imp.dllName.toLowerCase();
			if (
				dll !== 'msvcrt.dll' &&
				dll !== 'crtdll.dll' &&
				dll !== 'pncrt.dll' &&
				!dll.startsWith('msvcr') &&
				!dll.startsWith('ucrtbase')
			) {
				continue;
			}
			const dataAddr = this.getDataExportAddress(imp.funcName);
			if (dataAddr !== null) {
				this.mem.writeU32(imp.iatAddr, dataAddr);
				patched++;
			}
		}
		return patched;
	}

	// =========================================================================
	// Calling Convention Helpers (cdecl)
	// =========================================================================

	private readArg(cpu: X86Cpu, index: number): number {
		const x64 = cpu as unknown as { isX64?: boolean; readArg?: (i: number) => number };
		if (x64.isX64 && x64.readArg) return x64.readArg(index);
		return this.mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
	}

	private returnCdecl(cpu: X86Cpu, retVal: number): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number) => void };
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(retVal);
			return;
		}
		const retAddr = this.mem.readU32(cpu.esp);
		cpu.esp = (cpu.esp + 4) >>> 0;
		cpu.eax = retVal >>> 0;
		cpu.eip = retAddr >>> 0;
	}

	private returnCdecl64(cpu: X86Cpu, retVal: bigint): void {
		const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: bigint) => void };
		if (x64.isX64 && x64.returnX64) {
			x64.returnX64(BigInt.asUintN(64, retVal));
			return;
		}
		const low = Number(retVal & 0xffff_ffffn) >>> 0;
		const high = Number((retVal >> 32n) & 0xffff_ffffn) >>> 0;
		cpu.edx = high;
		this.returnCdecl(cpu, low);
	}

	// =========================================================================
	// VFS Path Resolution (Windows + relative + case-insensitive fallback)
	// =========================================================================

	private async resolvePosixPath(rawPath: string): Promise<string> {
		const trimmed = rawPath.trim();
		const cwd = this.getCwdPosix();
		let posixPath: string;
		if (trimmed === '' || trimmed === '.') {
			posixPath = cwd;
		} else if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('\\') || trimmed.startsWith('/')) {
			posixPath = this.kernel.objectManager.windowsToPosix(trimmed, cwd);
		} else {
			const normalizedRel = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
			posixPath = this.kernel.objectManager.windowsToPosix(normalizedRel, cwd);
		}

		if (await this.kernel.fs.exists(posixPath)) {
			return posixPath;
		}

		// Case-insensitive lookup in parent directory (Windows filesystems are case-insensitive)
		const slashIdx = posixPath.lastIndexOf('/');
		if (slashIdx >= 0) {
			const parentDir = slashIdx === 0 ? '/' : posixPath.slice(0, slashIdx);
			const targetLower = posixPath.slice(slashIdx + 1).toLowerCase();
			try {
				if (await this.kernel.fs.exists(parentDir)) {
					const entries = await this.kernel.fs.readdir(parentDir);
					for (const entry of entries) {
						if (entry.toLowerCase() === targetLower) {
							return parentDir === '/' ? `/${entry}` : `${parentDir}/${entry}`;
						}
					}
				}
			} catch {
				// Ignore unreadable parent directory
			}
		}

		return posixPath;
	}

	private async flushStream(stream: MsvcrtFileStream): Promise<void> {
		if (stream.kind !== 'file' || !stream.dirty) return;
		const slashIdx = stream.posixPath.lastIndexOf('/');
		if (slashIdx > 0) {
			const parent = stream.posixPath.slice(0, slashIdx);
			try {
				await this.kernel.fs.mkdir(parent, { recursive: true });
			} catch {
				// Ignore if already exists
			}
		}
		const payload = stream.size === stream.data.byteLength
			? stream.data
			: stream.data.subarray(0, stream.size);
		await this.kernel.fs.writeFileBytes(stream.posixPath, new Uint8Array(payload));
		stream.dirty = false;
	}

	private ensureStreamCapacity(stream: MsvcrtFileStream, needed: number): void {
		if (needed <= stream.data.byteLength) return;
		let nextCap = Math.max(4096, stream.data.byteLength);
		while (nextCap < needed) nextCap *= 2;
		const grown = new Uint8Array(nextCap);
		if (stream.size > 0) {
			grown.set(stream.data.subarray(0, stream.size));
		}
		stream.data = grown;
	}

	// =========================================================================
	// C Printf & Scanf Formatters
	// =========================================================================

	private formatPrintfFromSlots(
		fmt: string,
		readU32AtOffset: (byteOffset: number) => number,
		readF64AtOffset: (byteOffset: number) => number,
		wide = false,
	): string {
		let out = '';
		let offset = 0;
		let i = 0;
		while (i < fmt.length) {
			if (fmt[i] !== '%') {
				out += fmt[i++];
				continue;
			}
			i++;
			if (i >= fmt.length) break;
			if (fmt[i] === '%') {
				out += '%';
				i++;
				continue;
			}

			// Flags
			let leftAlign = false;
			let plusSign = false;
			let spaceSign = false;
			let altForm = false;
			let zeroPad = false;
			while (i < fmt.length) {
				const ch = fmt[i];
				if (ch === '-') leftAlign = true;
				else if (ch === '+') plusSign = true;
				else if (ch === ' ') spaceSign = true;
				else if (ch === '#') altForm = true;
				else if (ch === '0') zeroPad = true;
				else break;
				i++;
			}

			// Width
			let width = 0;
			if (fmt[i] === '*') {
				width = readU32AtOffset(offset) | 0;
				offset += 4;
				if (width < 0) {
					leftAlign = true;
					width = -width;
				}
				i++;
			} else {
				while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
					width = width * 10 + (fmt.charCodeAt(i) - 48);
					i++;
				}
			}

			// Precision
			let precision = -1;
			if (fmt[i] === '.') {
				i++;
				if (fmt[i] === '*') {
					precision = readU32AtOffset(offset) | 0;
					offset += 4;
					i++;
				} else {
					precision = 0;
					while (i < fmt.length && fmt[i] >= '0' && fmt[i] <= '9') {
						precision = precision * 10 + (fmt.charCodeAt(i) - 48);
						i++;
					}
				}
			}

			// Length modifiers
			let isLongLong = false;
			let charLenMod = '';
			if (fmt.startsWith('I64', i)) {
				isLongLong = true;
				i += 3;
			} else if (fmt.startsWith('ll', i)) {
				isLongLong = true;
				i += 2;
			} else if (fmt.startsWith('hh', i)) {
				i += 2;
			} else if (fmt[i] === 'l' || fmt[i] === 'h' || fmt[i] === 'z' || fmt[i] === 't' || fmt[i] === 'j') {
				charLenMod = fmt[i];
				i++;
			}

			const spec = fmt[i++] ?? '';
			let piece = '';

			switch (spec) {
				case 'd':
				case 'i': {
					let numStr: string;
					let neg = false;
					if (isLongLong) {
						const lo = BigInt(readU32AtOffset(offset) >>> 0);
						const hi = BigInt(readU32AtOffset(offset + 4) | 0);
						offset += 8;
						let val = (hi << 32n) | lo;
						if (val < 0n) {
							neg = true;
							val = -val;
						}
						numStr = val.toString(10);
					} else {
						const v = readU32AtOffset(offset) | 0;
						offset += 4;
						neg = v < 0;
						numStr = Math.abs(v).toString(10);
					}
					if (precision === 0 && numStr === '0') numStr = '';
					if (precision > numStr.length) numStr = numStr.padStart(precision, '0');
					const sign = neg ? '-' : plusSign ? '+' : spaceSign ? ' ' : '';
					if (zeroPad && !leftAlign && precision < 0 && width > sign.length + numStr.length) {
						piece = sign + numStr.padStart(width - sign.length, '0');
					} else {
						piece = sign + numStr;
					}
					break;
				}
				case 'u': {
					let numStr: string;
					if (isLongLong) {
						const lo = BigInt(readU32AtOffset(offset) >>> 0);
						const hi = BigInt(readU32AtOffset(offset + 4) >>> 0);
						offset += 8;
						numStr = ((hi << 32n) | lo).toString(10);
					} else {
						numStr = (readU32AtOffset(offset) >>> 0).toString(10);
						offset += 4;
					}
					if (precision === 0 && numStr === '0') numStr = '';
					if (precision > numStr.length) numStr = numStr.padStart(precision, '0');
					piece = numStr;
					break;
				}
				case 'x':
				case 'X': {
					let numStr: string;
					let isZero = false;
					if (isLongLong) {
						const lo = BigInt(readU32AtOffset(offset) >>> 0);
						const hi = BigInt(readU32AtOffset(offset + 4) >>> 0);
						offset += 8;
						const val = (hi << 32n) | lo;
						isZero = val === 0n;
						numStr = val.toString(16);
					} else {
						const v = readU32AtOffset(offset) >>> 0;
						offset += 4;
						isZero = v === 0;
						numStr = v.toString(16);
					}
					if (spec === 'X') numStr = numStr.toUpperCase();
					if (precision === 0 && isZero) numStr = '';
					if (precision > numStr.length) numStr = numStr.padStart(precision, '0');
					const prefix = altForm && !isZero ? (spec === 'X' ? '0X' : '0x') : '';
					if (zeroPad && !leftAlign && precision < 0 && width > prefix.length + numStr.length) {
						piece = prefix + numStr.padStart(width - prefix.length, '0');
					} else {
						piece = prefix + numStr;
					}
					break;
				}
				case 'o': {
					const v = readU32AtOffset(offset) >>> 0;
					offset += 4;
					let numStr = v.toString(8);
					if (altForm && v !== 0 && !numStr.startsWith('0')) numStr = '0' + numStr;
					if (precision > numStr.length) numStr = numStr.padStart(precision, '0');
					piece = numStr;
					break;
				}
				case 'p': {
					const v = readU32AtOffset(offset) >>> 0;
					offset += 4;
					piece = '0x' + v.toString(16).padStart(8, '0');
					break;
				}
				case 's': {
					const ptr = readU32AtOffset(offset) >>> 0;
					offset += 4;
					const useWide = wide ? charLenMod !== 'h' : charLenMod === 'l';
					let s = ptr === 0 ? '(null)' : useWide ? this.mem.readWString(ptr) : this.mem.readCString(ptr);
					if (precision >= 0 && s.length > precision) s = s.slice(0, precision);
					piece = s;
					break;
				}
				case 'S': {
					const ptr = readU32AtOffset(offset) >>> 0;
					offset += 4;
					let s = ptr === 0 ? '(null)' : wide ? this.mem.readCString(ptr) : this.mem.readWString(ptr);
					if (precision >= 0 && s.length > precision) s = s.slice(0, precision);
					piece = s;
					break;
				}
				case 'c':
				case 'C': {
					const ch = readU32AtOffset(offset) & (wide ? 0xffff : 0xff);
					offset += 4;
					piece = String.fromCharCode(ch);
					break;
				}
				case 'f':
				case 'F':
				case 'e':
				case 'E':
				case 'g':
				case 'G': {
					const val = readF64AtOffset(offset);
					offset += 8;
					const prec = precision >= 0 ? precision : 6;
					if (!Number.isFinite(val)) {
						piece = String(val);
					} else if (spec === 'f' || spec === 'F') {
						piece = val.toFixed(prec);
					} else if (spec === 'e' || spec === 'E') {
						piece = val.toExponential(prec);
						if (spec === 'E') piece = piece.toUpperCase();
					} else {
						const p = Math.max(1, prec);
						piece = Number(val.toPrecision(p)).toString();
						if (spec === 'G') piece = piece.toUpperCase();
					}
					if (!piece.startsWith('-')) {
						if (plusSign) piece = '+' + piece;
						else if (spaceSign) piece = ' ' + piece;
					}
					break;
				}
				case 'n': {
					const ptr = readU32AtOffset(offset) >>> 0;
					offset += 4;
					if (ptr !== 0) this.mem.writeU32(ptr, out.length >>> 0);
					piece = '';
					break;
				}
				default:
					piece = '%' + spec;
					break;
			}

			if (width > piece.length) {
				if (leftAlign) {
					piece = piece.padEnd(width, ' ');
				} else {
					const padChar = zeroPad && precision < 0 && 'duxXofFeEgG'.includes(spec) ? '0' : ' ';
					piece = piece.padStart(width, padChar);
				}
			}
			out += piece;
		}
		return out;
	}

	private formatPrintfArgs(cpu: X86Cpu, fmt: string, firstArgIdx: number, wide = false): string {
		const baseEsp = (cpu.esp + 4 + firstArgIdx * 4) >>> 0;
		return this.formatPrintfFromSlots(
			fmt,
			(off) => this.mem.readU32((baseEsp + off) >>> 0),
			(off) => this.mem.readF64((baseEsp + off) >>> 0),
			wide,
		);
	}

	private formatPrintfVaList(fmt: string, vaListPtr: number, wide = false): string {
		return this.formatPrintfFromSlots(
			fmt,
			(off) => this.mem.readU32((vaListPtr + off) >>> 0),
			(off) => this.mem.readF64((vaListPtr + off) >>> 0),
			wide,
		);
	}

	private executeSscanf(
		input: string,
		fmt: string,
		getOutPtr: (idx: number) => number,
		isWide = false,
	): number {
		let si = 0;
		let fi = 0;
		let outIdx = 0;
		let assigned = 0;

		while (fi < fmt.length) {
			const fc = fmt[fi];
			if (isSpaceCode(fc.charCodeAt(0))) {
				while (fi < fmt.length && isSpaceCode(fmt.charCodeAt(fi))) fi++;
				while (si < input.length && isSpaceCode(input.charCodeAt(si))) si++;
				continue;
			}
			if (fc !== '%') {
				if (si >= input.length || input[si] !== fc) break;
				si++;
				fi++;
				continue;
			}

			fi++;
			if (fi >= fmt.length) break;
			if (fmt[fi] === '%') {
				if (si >= input.length || input[si] !== '%') break;
				si++;
				fi++;
				continue;
			}

			let suppress = false;
			if (fmt[fi] === '*') {
				suppress = true;
				fi++;
			}

			let maxWidth = 0;
			while (fi < fmt.length && fmt[fi] >= '0' && fmt[fi] <= '9') {
				maxWidth = maxWidth * 10 + (fmt.charCodeAt(fi) - 48);
				fi++;
			}

			let isLong = false;
			let isShort = false;
			if (fmt[fi] === 'l') {
				isLong = true;
				fi++;
				if (fmt[fi] === 'l') fi++;
			} else if (fmt[fi] === 'h') {
				isShort = true;
				fi++;
				if (fmt[fi] === 'h') fi++;
			}

			const spec = fmt[fi++] ?? '';
			if (spec === 'n') {
				if (!suppress) {
					const ptr = getOutPtr(outIdx++);
					if (ptr !== 0) this.mem.writeU32(ptr, si >>> 0);
				}
				continue;
			}

			if (spec !== 'c' && spec !== '[') {
				while (si < input.length && isSpaceCode(input.charCodeAt(si))) si++;
			}
			if (si >= input.length) {
				return assigned === 0 ? EOF : assigned;
			}

			const sliceEnd = maxWidth > 0 ? Math.min(input.length, si + maxWidth) : input.length;

			if (spec === 'd' || spec === 'i' || spec === 'u' || spec === 'x' || spec === 'X' || spec === 'o') {
				const sub = input.slice(si, sliceEnd);
				let re: RegExp;
				let radix = 10;
				if (spec === 'x' || spec === 'X') {
					re = /^[+-]?(?:0[xX])?[0-9a-fA-F]+/;
					radix = 16;
				} else if (spec === 'o') {
					re = /^[+-]?[0-7]+/;
					radix = 8;
				} else if (spec === 'i') {
					re = /^[+-]?(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/;
					radix = 0;
				} else {
					re = /^[+-]?[0-9]+/;
					radix = 10;
				}
				const m = re.exec(sub);
				if (!m) break;
				const token = m[0];
				si += token.length;
				let val: number;
				if (radix === 0) {
					if (/^[+-]?0[xX]/.test(token)) val = parseInt(token, 16);
					else if (/^[+-]?0[0-7]+/.test(token)) val = parseInt(token, 8);
					else val = parseInt(token, 10);
				} else {
					val = parseInt(token, radix);
				}
				if (!suppress) {
					const ptr = getOutPtr(outIdx++);
					if (ptr !== 0) {
						if (isShort) this.mem.writeU16(ptr, val & 0xffff);
						else this.mem.writeU32(ptr, val >>> 0);
					}
					assigned++;
				}
			} else if (spec === 'f' || spec === 'e' || spec === 'g' || spec === 'F' || spec === 'E' || spec === 'G') {
				const sub = input.slice(si, sliceEnd);
				const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(sub);
				if (!m) break;
				si += m[0].length;
				const val = parseFloat(m[0]);
				if (!suppress) {
					const ptr = getOutPtr(outIdx++);
					if (ptr !== 0) {
						if (isLong) this.mem.writeF64(ptr, val);
						else this.mem.writeF32(ptr, val);
					}
					assigned++;
				}
			} else if (spec === 's') {
				let end = si;
				while (end < sliceEnd && !isSpaceCode(input.charCodeAt(end))) end++;
				if (end === si) break;
				const token = input.slice(si, end);
				si = end;
				if (!suppress) {
					const ptr = getOutPtr(outIdx++);
					if (ptr !== 0) {
						if (isWide && !isShort) this.mem.writeWString(ptr, token);
						else this.mem.writeCString(ptr, token);
					}
					assigned++;
				}
			} else if (spec === 'c') {
				const count = maxWidth > 0 ? maxWidth : 1;
				if (si + count > input.length) break;
				const token = input.slice(si, si + count);
				si += count;
				if (!suppress) {
					const ptr = getOutPtr(outIdx++);
					if (ptr !== 0) {
						if (isWide && !isShort) {
							for (let k = 0; k < token.length; k++) {
								this.mem.writeU16(ptr + k * 2, token.charCodeAt(k) & 0xffff);
							}
						} else {
							for (let k = 0; k < token.length; k++) {
								this.mem.writeU8(ptr + k, token.charCodeAt(k) & 0xff);
							}
						}
					}
					assigned++;
				}
			} else if (spec === '[') {
				let invert = false;
				if (fmt[fi] === '^') {
					invert = true;
					fi++;
				}
				const set = new Set<string>();
				if (fmt[fi] === ']') {
					set.add(']');
					fi++;
				}
				while (fi < fmt.length && fmt[fi] !== ']') {
					if (fi + 2 < fmt.length && fmt[fi + 1] === '-' && fmt[fi + 2] !== ']') {
						const startC = fmt.charCodeAt(fi);
						const endC = fmt.charCodeAt(fi + 2);
						for (let c = startC; c <= endC; c++) set.add(String.fromCharCode(c));
						fi += 3;
					} else {
						set.add(fmt[fi++]);
					}
				}
				if (fmt[fi] === ']') fi++;
				let end = si;
				while (end < sliceEnd) {
					const inSet = set.has(input[end]);
					if (invert ? inSet : !inSet) break;
					end++;
				}
				if (end === si) break;
				const token = input.slice(si, end);
				si = end;
				if (!suppress) {
					const ptr = getOutPtr(outIdx++);
					if (ptr !== 0) {
						if (isWide && !isShort) this.mem.writeWString(ptr, token);
						else this.mem.writeCString(ptr, token);
					}
					assigned++;
				}
			} else {
				break;
			}
		}
		return assigned;
	}

	// =========================================================================
	// strtol / strtoul
	// =========================================================================

	private parseCInteger(strPtr: number, endPtrOut: number, base: number, unsigned: boolean): number {
		if (strPtr === 0) {
			if (endPtrOut !== 0) this.mem.writeU32(endPtrOut, 0);
			return 0;
		}
		const raw = this.mem.readCString(strPtr);
		let i = 0;
		while (i < raw.length && isSpaceCode(raw.charCodeAt(i))) i++;

		let neg = false;
		if (raw[i] === '-') {
			neg = true;
			i++;
		} else if (raw[i] === '+') {
			i++;
		}

		let radix = base;
		if (radix === 0) {
			if (raw[i] === '0' && (raw[i + 1] === 'x' || raw[i + 1] === 'X')) {
				radix = 16;
				i += 2;
			} else if (raw[i] === '0') {
				radix = 8;
			} else {
				radix = 10;
			}
		} else if (radix === 16 && raw[i] === '0' && (raw[i + 1] === 'x' || raw[i + 1] === 'X')) {
			i += 2;
		}

		if (radix < 2 || radix > 36) {
			if (endPtrOut !== 0) this.mem.writeU32(endPtrOut, strPtr >>> 0);
			return 0;
		}

		let acc = 0n;
		const startDigits = i;
		while (i < raw.length) {
			const c = raw.charCodeAt(i);
			let digit = -1;
			if (c >= 48 && c <= 57) digit = c - 48;
			else if (c >= 65 && c <= 90) digit = c - 55;
			else if (c >= 97 && c <= 122) digit = c - 87;
			if (digit < 0 || digit >= radix) break;
			acc = acc * BigInt(radix) + BigInt(digit);
			i++;
		}

		const endOffset = i === startDigits ? 0 : i;
		if (endPtrOut !== 0) {
			this.mem.writeU32(endPtrOut, (strPtr + endOffset) >>> 0);
		}
		if (endOffset === 0) return 0;

		if (neg) acc = -acc;
		if (unsigned) {
			return Number(BigInt.asUintN(32, acc)) >>> 0;
		}
		if (acc > 0x7fff_ffffn) return 0x7fff_ffff;
		if (acc < -0x8000_0000n) return 0x8000_0000;
		return Number(acc) >>> 0;
	}

	private parseCInteger64(strPtr: number, endPtrOut: number, base: number, unsigned: boolean, wide: boolean): bigint {
		if (strPtr === 0) {
			if (endPtrOut !== 0) this.mem.writeU32(endPtrOut, 0);
			return 0n;
		}
		const raw = wide ? this.mem.readWString(strPtr, 512) : this.mem.readCString(strPtr, 512);
		const charStride = wide ? 2 : 1;
		let i = 0;
		while (i < raw.length && isSpaceCode(raw.charCodeAt(i))) i++;

		let neg = false;
		if (raw[i] === '-') {
			neg = true;
			i++;
		} else if (raw[i] === '+') {
			i++;
		}

		let radix = base;
		if (radix === 0) {
			if (raw[i] === '0' && (raw[i + 1] === 'x' || raw[i + 1] === 'X')) {
				radix = 16;
				i += 2;
			} else if (raw[i] === '0') {
				radix = 8;
			} else {
				radix = 10;
			}
		} else if (radix === 16 && raw[i] === '0' && (raw[i + 1] === 'x' || raw[i + 1] === 'X')) {
			i += 2;
		}

		if (radix < 2 || radix > 36) {
			if (endPtrOut !== 0) this.mem.writeU32(endPtrOut, strPtr >>> 0);
			return 0n;
		}

		let acc = 0n;
		const startDigits = i;
		const bRadix = BigInt(radix);
		while (i < raw.length) {
			const c = raw.charCodeAt(i);
			let digit = -1;
			if (c >= 48 && c <= 57) digit = c - 48;
			else if (c >= 65 && c <= 90) digit = c - 55;
			else if (c >= 97 && c <= 122) digit = c - 87;
			if (digit < 0 || digit >= radix) break;
			acc = acc * bRadix + BigInt(digit);
			i++;
		}

		const endOffset = i === startDigits ? 0 : i;
		if (endPtrOut !== 0) {
			this.mem.writeU32(endPtrOut, (strPtr + endOffset * charStride) >>> 0);
		}
		if (endOffset === 0) return 0n;

		if (neg) acc = -acc;
		if (unsigned) {
			const maxU64 = 0xffff_ffff_ffff_ffffn;
			if (acc > maxU64) {
				this.setErrno(34); // ERANGE
				return maxU64;
			}
			return BigInt.asUintN(64, acc);
		}
		const maxI64 = 0x7fff_ffff_ffff_ffffn;
		const minI64 = -0x8000_0000_0000_0000n;
		if (acc > maxI64) {
			this.setErrno(34);
			return maxI64;
		}
		if (acc < minI64) {
			this.setErrno(34);
			return BigInt.asUintN(64, minI64);
		}
		return BigInt.asUintN(64, acc);
	}

	// =========================================================================
	// Main msvcrt.dll Dispatcher (async for VFS-backed stdio)
	// Returns true if the function was handled, false otherwise.
	// =========================================================================

	async dispatch(cpu: X86Cpu, fn: string): Promise<boolean> {
		switch (fn) {
			// ---- CRT Data / Startup ----
			case '__p__iob':
			case '__iob_func': {
				this.returnCdecl(cpu, this.ensureIob());
				return true;
			}

			case '_errno': {
				this.returnCdecl(cpu, this.ensureErrno());
				return true;
			}

			case '__p__fmode': {
				this.returnCdecl(cpu, this.ensureFmode());
				return true;
			}

			case '__p__commode': {
				this.returnCdecl(cpu, this.ensureCommode());
				return true;
			}

			case '__p___argc': {
				this.returnCdecl(cpu, this.getDataExportAddress('__argc')!);
				return true;
			}

			case '__p___argv': {
				this.returnCdecl(cpu, this.getDataExportAddress('__argv')!);
				return true;
			}

			case '__p___wargv': {
				this.returnCdecl(cpu, this.getDataExportAddress('__wargv')!);
				return true;
			}

			case '__p__acmdln': {
				this.returnCdecl(cpu, this.ensureAcmdln());
				return true;
			}

			case '__p__wcmdln': {
				this.returnCdecl(cpu, this.ensureWcmdln());
				return true;
			}

			case '__p___initenv': {
				this.returnCdecl(cpu, this.ensureInitenv());
				return true;
			}

			case '__p__environ': {
				this.returnCdecl(cpu, this.ensureEnviron());
				return true;
			}

			case '__p___winitenv': {
				this.returnCdecl(cpu, this.ensureWinitenv());
				return true;
			}

			case '__p__wenviron': {
				this.returnCdecl(cpu, this.ensureWenviron());
				return true;
			}

			case '_get_initial_narrow_environment': {
				const envPtrSlot = this.ensureInitenv();
				this.returnCdecl(cpu, this.mem.readU32(envPtrSlot));
				return true;
			}

			case '_get_initial_wide_environment': {
				const wenvPtrSlot = this.ensureWinitenv();
				this.returnCdecl(cpu, this.mem.readU32(wenvPtrSlot));
				return true;
			}

			case '_initialize_narrow_environment': {
				this.ensureInitenv();
				this.ensureEnviron();
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_initialize_wide_environment': {
				this.ensureWinitenv();
				this.ensureWenviron();
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_get_narrow_winmain_command_line': {
				const slot = this.ensureAcmdln();
				this.returnCdecl(cpu, this.mem.readU32(slot));
				return true;
			}

			case '_get_wide_winmain_command_line': {
				const slot = this.ensureWcmdln();
				this.returnCdecl(cpu, this.mem.readU32(slot));
				return true;
			}

			case '_local_unwind4': {
				// void __cdecl _local_unwind4(uint32_t *CookiePointer, EH4_REGISTRATION *RN, int StopState)
				const cookiePtr = this.readArg(cpu, 0) >>> 0;
				const rnPtr = this.readArg(cpu, 1) >>> 0;
				const stopState = this.readArg(cpu, 2) | 0;
				const retAddr = this.mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;
				if (rnPtr !== 0 && this.mem.isMapped(rnPtr, 16)) {
					const cookie = cookiePtr !== 0 && this.mem.isMapped(cookiePtr, 4) ? this.mem.readU32(cookiePtr) : 0;
					const encodedScope = this.mem.readU32((rnPtr + 8) >>> 0);
					const scopeTable = (encodedScope ^ cookie) >>> 0;
					let tryLevel = this.mem.readU32((rnPtr + 12) >>> 0) | 0;
					const savedEbp = cpu.ebp >>> 0;
					const frameEbp = (rnPtr + 16) >>> 0;
					for (let guard = 0; guard < 64 && tryLevel !== -2 && tryLevel !== stopState; guard++) {
						if (tryLevel < 0 || scopeTable === 0) break;
						const recAddr = (scopeTable + 16 + tryLevel * 12) >>> 0;
						if (!this.mem.isMapped(recAddr, 12)) break;
						const enclosing = this.mem.readU32(recAddr) | 0;
						const filterFn = this.mem.readU32((recAddr + 4) >>> 0);
						const handlerFn = this.mem.readU32((recAddr + 8) >>> 0);
						this.mem.writeU32((rnPtr + 12) >>> 0, enclosing >>> 0);
						tryLevel = enclosing;
						if (filterFn === 0 && handlerFn !== 0 && handlerFn < this.mem.byteLength) {
							cpu.ebp = frameEbp;
							await cpu.callGuestCdeclAsync(handlerFn, [], this.onHleThunk);
						}
					}
					cpu.ebp = savedEbp;
				}
				cpu.eax = 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}

			case '_local_unwind2': {
				// void __cdecl _local_unwind2(EH3_REGISTRATION *RN, int StopState)
				const rnPtr = this.readArg(cpu, 0) >>> 0;
				const stopState = this.readArg(cpu, 1) | 0;
				const retAddr = this.mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;
				if (rnPtr !== 0 && this.mem.isMapped(rnPtr, 16)) {
					const scopeTable = this.mem.readU32((rnPtr + 8) >>> 0);
					let tryLevel = this.mem.readU32((rnPtr + 12) >>> 0) | 0;
					const savedEbp = cpu.ebp >>> 0;
					const frameEbp = (rnPtr + 16) >>> 0;
					for (let guard = 0; guard < 64 && tryLevel !== -1 && tryLevel !== stopState; guard++) {
						if (tryLevel < 0 || scopeTable === 0) break;
						const recAddr = (scopeTable + tryLevel * 12) >>> 0;
						if (!this.mem.isMapped(recAddr, 12)) break;
						const enclosing = this.mem.readU32(recAddr) | 0;
						const filterFn = this.mem.readU32((recAddr + 4) >>> 0);
						const handlerFn = this.mem.readU32((recAddr + 8) >>> 0);
						this.mem.writeU32((rnPtr + 12) >>> 0, enclosing >>> 0);
						tryLevel = enclosing;
						if (filterFn === 0 && handlerFn !== 0 && handlerFn < this.mem.byteLength) {
							cpu.ebp = frameEbp;
							await cpu.callGuestCdeclAsync(handlerFn, [], this.onHleThunk);
						}
					}
					cpu.ebp = savedEbp;
				}
				cpu.eax = 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}

			case '__p___mb_cur_max':
			case '___mb_cur_max_func': {
				this.returnCdecl(cpu, fn === '___mb_cur_max_func' ? 1 : this.ensureMbCurMax());
				return true;
			}

			case '___lc_codepage_func': {
				this.returnCdecl(cpu, 1252);
				return true;
			}

			case '__set_app_type':
			case '_set_error_mode':
			case '_controlfp':
			case '_fpreset':
			case '__setusermatherr':
			case '_lock':
			case '_unlock':
			case '_cexit':
			case '_c_exit':
			case '_XcptFilter': {
				if (fn === '_fpreset') cpu.fpuInit();
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_initterm': {
				const startPtr = this.readArg(cpu, 0);
				const endPtr = this.readArg(cpu, 1);
				const x64 = cpu as unknown as {
					isX64?: boolean;
					pop64?: () => bigint;
					rax?: bigint;
					rip?: bigint;
					callGuestX64Async?: (
						addr: number,
						args: readonly number[],
						onHle?: (thunkAddr: number) => Promise<void> | void,
					) => Promise<number>;
				};
				if (x64.isX64 && x64.pop64 && x64.callGuestX64Async) {
					const retAddr64 = x64.pop64();
					if (startPtr !== 0 && endPtr > startPtr && endPtr - startPtr < 0x400000) {
						for (let p = startPtr; p < endPtr; p = (p + 8) >>> 0) {
							const fnPtr = Number(this.mem.readU64(p) & 0xffff_ffffn) >>> 0;
							if (fnPtr !== 0 && fnPtr < this.mem.byteLength) {
								await x64.callGuestX64Async(fnPtr, [], this.onHleThunk);
							}
						}
					}
					x64.rax = 0n;
					x64.rip = retAddr64;
					return true;
				}
				// Pop return address before invoking guest callbacks
				const retAddr = this.mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;
				if (startPtr !== 0 && endPtr > startPtr && endPtr - startPtr < 0x400000) {
					for (let p = startPtr; p < endPtr; p = (p + 4) >>> 0) {
						const fnPtr = this.mem.readU32(p);
						if (fnPtr !== 0 && fnPtr < this.mem.byteLength) {
							await cpu.callGuestCdeclAsync(fnPtr, [], this.onHleThunk);
						}
					}
				}
				cpu.eax = 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}

			case '__GetMainArgs':
			case '__getmainargs':
			case '__wgetmainargs': {
				const pArgc = this.readArg(cpu, 0);
				const pArgv = this.readArg(cpu, 1);
				const pEnv = this.readArg(cpu, 2);
				const isWide = fn === '__wgetmainargs';
				const rawCmd = this.getCommandLine();
				const parsed = splitCommandLine(rawCmd);
				const argList = parsed.length > 0 ? parsed : [this.getMainModulePath()];
				const argv = this.mem.heapAlloc((argList.length + 1) * 4, true);
				for (let i = 0; i < argList.length; i++) {
					const sPtr = isWide
						? this.mem.allocStaticStringW(argList[i])
						: this.mem.allocStaticStringA(argList[i]);
					this.mem.writeU32(argv + i * 4, sPtr);
				}
				this.mem.writeU32(argv + argList.length * 4, 0);
				const envp = this.buildEnvpArray();
				if (pArgc !== 0) this.mem.writeU32(pArgc, argList.length >>> 0);
				if (pArgv !== 0) this.mem.writeU32(pArgv, argv >>> 0);
				if (pEnv !== 0) this.mem.writeU32(pEnv, envp >>> 0);
				if (this.argcAddr !== 0) this.mem.writeU32(this.argcAddr, argList.length >>> 0);
				if (isWide) {
					if (this.wargvAddr !== 0) this.mem.writeU32(this.wargvAddr, argv >>> 0);
				} else {
					if (this.argvAddr !== 0) this.mem.writeU32(this.argvAddr, argv >>> 0);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_CIacos':
			case '_CIasin':
			case '_CIatan':
			case '_CIcos':
			case '_CIsin':
			case '_CItan':
			case '_CIexp':
			case '_CIlog':
			case '_CIlog10':
			case '_CIsqrt': {
				const x = cpu.fpuPop();
				let r = 0;
				if (fn === '_CIacos') r = Math.acos(x);
				else if (fn === '_CIasin') r = Math.asin(x);
				else if (fn === '_CIatan') r = Math.atan(x);
				else if (fn === '_CIcos') r = Math.cos(x);
				else if (fn === '_CIsin') r = Math.sin(x);
				else if (fn === '_CItan') r = Math.tan(x);
				else if (fn === '_CIexp') r = Math.exp(x);
				else if (fn === '_CIlog') r = Math.log(x);
				else if (fn === '_CIlog10') r = Math.log10(x);
				else if (fn === '_CIsqrt') r = Math.sqrt(x);
				cpu.fpuPush(r);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_CIpow':
			case '_CIatan2':
			case '_CIfmod': {
				const st0 = cpu.fpuPop();
				const st1 = cpu.fpuPop();
				const r = fn === '_CIpow' ? Math.pow(st1, st0) : fn === '_CIatan2' ? Math.atan2(st1, st0) : st1 % st0;
				cpu.fpuPush(r);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'floor':
			case 'ceil':
			case 'fabs':
			case 'sqrt':
			case 'sin':
			case 'cos':
			case 'tan':
			case 'log':
			case 'log10':
			case 'exp': {
				const x = this.mem.readF64((cpu.esp + 4) >>> 0);
				let r = 0;
				if (fn === 'floor') r = Math.floor(x);
				else if (fn === 'ceil') r = Math.ceil(x);
				else if (fn === 'fabs') r = Math.abs(x);
				else if (fn === 'sqrt') r = Math.sqrt(x);
				else if (fn === 'sin') r = Math.sin(x);
				else if (fn === 'cos') r = Math.cos(x);
				else if (fn === 'tan') r = Math.tan(x);
				else if (fn === 'log') r = Math.log(x);
				else if (fn === 'log10') r = Math.log10(x);
				else if (fn === 'exp') r = Math.exp(x);
				cpu.fpuPush(r);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'atan2':
			case 'pow':
			case 'fmod': {
				const a = this.mem.readF64((cpu.esp + 4) >>> 0);
				const b = this.mem.readF64((cpu.esp + 12) >>> 0);
				const r = fn === 'atan2' ? Math.atan2(a, b) : fn === 'pow' ? Math.pow(a, b) : a % b;
				cpu.fpuPush(r);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_libm_sse2_sin_precise':
			case '_libm_sse2_cos_precise':
			case '_libm_sse2_tan_precise':
			case '_libm_sse2_asin_precise':
			case '_libm_sse2_acos_precise':
			case '_libm_sse2_atan_precise':
			case '_libm_sse2_exp_precise':
			case '_libm_sse2_log_precise':
			case '_libm_sse2_log10_precise':
			case '_libm_sse2_sqrt_precise': {
				const x = cpu.xmmF64[0];
				let r = 0;
				if (fn === '_libm_sse2_sin_precise') r = Math.sin(x);
				else if (fn === '_libm_sse2_cos_precise') r = Math.cos(x);
				else if (fn === '_libm_sse2_tan_precise') r = Math.tan(x);
				else if (fn === '_libm_sse2_asin_precise') r = Math.asin(x);
				else if (fn === '_libm_sse2_acos_precise') r = Math.acos(x);
				else if (fn === '_libm_sse2_atan_precise') r = Math.atan(x);
				else if (fn === '_libm_sse2_exp_precise') r = Math.exp(x);
				else if (fn === '_libm_sse2_log_precise') r = Math.log(x);
				else if (fn === '_libm_sse2_log10_precise') r = Math.log10(x);
				else if (fn === '_libm_sse2_sqrt_precise') r = Math.sqrt(x);
				cpu.xmmF64[0] = r;
				this.returnCdecl(cpu, cpu.eax);
				return true;
			}

			case '_libm_sse2_pow_precise':
			case '_libm_sse2_atan2_precise': {
				const a = cpu.xmmF64[0];
				const b = cpu.xmmF64[2];
				cpu.xmmF64[0] = fn === '_libm_sse2_pow_precise' ? Math.pow(a, b) : Math.atan2(a, b);
				this.returnCdecl(cpu, cpu.eax);
				return true;
			}

			case 'modf': {
				const x = this.mem.readF64((cpu.esp + 4) >>> 0);
				const iptr = this.mem.readU32((cpu.esp + 12) >>> 0);
				const intPart = Math.trunc(x);
				if (iptr !== 0) this.mem.writeF64(iptr, intPart);
				cpu.fpuPush(x - intPart);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_ftol':
			case '_ftol2':
			case '_ftol2_sse': {
				const v = Math.trunc(cpu.fpuPop());
				const bi = Number.isFinite(v) ? BigInt(v) : 0n;
				const low = Number(bi & 0xffff_ffffn) >>> 0;
				const high = Number((bi >> 32n) & 0xffff_ffffn) >>> 0;
				cpu.edx = high;
				this.returnCdecl(cpu, low);
				return true;
			}

			case '_beginthreadex': {
				const stackSize = this.readArg(cpu, 1);
				const startAddr = this.readArg(cpu, 2);
				const argList = this.readArg(cpu, 3);
				const initFlag = this.readArg(cpu, 4);
				const thrdAddrPtr = this.readArg(cpu, 5);
				if (this.createThread && startAddr !== 0) {
					const t = this.createThread(startAddr, argList, stackSize, initFlag);
					if (thrdAddrPtr !== 0) this.mem.writeU32(thrdAddrPtr, t.tid);
					this.returnCdecl(cpu, t.handle);
					return true;
				}
				if (thrdAddrPtr !== 0) this.mem.writeU32(thrdAddrPtr, 0x0500);
				this.returnCdecl(cpu, 0x000b_0001);
				return true;
			}

			case '_endthreadex':
			case '_endthread': {
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'atexit':
			case '_onexit':
			case '__dllonexit': {
				const fnPtr = this.readArg(cpu, 0);
				if (fnPtr !== 0) this.atexitHandlers.push(fnPtr);
				this.returnCdecl(cpu, fn === 'atexit' ? 0 : fnPtr);
				return true;
			}

			case 'exit':
			case '_exit':
			case '_amsg_exit': {
				const code = this.readArg(cpu, 0) | 0;
				for (const s of this.streamsByPtr.values()) {
					if (s.dirty) await this.flushStream(s);
				}
				this.exitCode = code;
				this.exited = true;
				cpu.halted = true;
				this.onExit(code);
				return true;
			}

			case 'abort': {
				this.exitCode = 3;
				this.exited = true;
				cpu.halted = true;
				this.onExit(3);
				return true;
			}

			// ---- Heap & Memory ----
			case 'malloc':
			case '??2@YAPAXI@Z':
			case '??_U@YAPAXI@Z': {
				const size = this.readArg(cpu, 0);
				this.returnCdecl(cpu, this.mem.heapAlloc(Math.max(1, size), false));
				return true;
			}

			case 'calloc': {
				const nmemb = this.readArg(cpu, 0);
				const size = this.readArg(cpu, 1);
				const total = Math.max(1, (nmemb * size) >>> 0);
				this.returnCdecl(cpu, this.mem.heapAlloc(total, true));
				return true;
			}

			case 'realloc': {
				const ptr = this.readArg(cpu, 0);
				const newSize = this.readArg(cpu, 1);
				this.returnCdecl(cpu, this.mem.heapRealloc(ptr, newSize, false));
				return true;
			}

			case 'free':
			case '??3@YAXPAX@Z':
			case '??_V@YAXPAX@Z': {
				const ptr = this.readArg(cpu, 0);
				if (ptr !== 0) this.mem.heapFree(ptr);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'memcpy':
			case 'memmove': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				if (len > 0 && dst !== src) {
					this.mem.copyBlock(dst, src, len);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'memcpy_s':
			case 'memmove_s': {
				const dst = this.readArg(cpu, 0);
				const dstSize = this.readArg(cpu, 1) >>> 0;
				const src = this.readArg(cpu, 2);
				const count = this.readArg(cpu, 3) >>> 0;
				if (count === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				if (dst === 0 || src === 0 || count > dstSize) {
					if (dst !== 0 && dstSize > 0 && count > dstSize) {
						this.mem.fillBlock(dst, 0, dstSize);
					}
					this.returnCdecl(cpu, 22); // EINVAL
					return true;
				}
				if (dst !== src) {
					this.mem.copyBlock(dst, src, count);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'memset': {
				const dst = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1) & 0xff;
				const len = this.readArg(cpu, 2);
				if (len > 0) {
					this.mem.ensureCapacity(dst + len);
					this.mem.fillBlock(dst, val, len);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'memcmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				const len = this.readArg(cpu, 2);
				this.returnCdecl(cpu, this.mem.compareBlock(aPtr, bPtr, len) >>> 0);
				return true;
			}

			case 'memchr': {
				const ptr = this.readArg(cpu, 0);
				const ch = this.readArg(cpu, 1) & 0xff;
				const len = this.readArg(cpu, 2);
				this.returnCdecl(cpu, this.mem.memchrFast(ptr, ch, len));
				return true;
			}

			case 'wmemcpy':
			case 'wmemmove': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2);
				if (count > 0 && dst !== src) {
					this.mem.copyBlock(dst, src, (count * 2) >>> 0);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'wmemset': {
				const dst = this.readArg(cpu, 0);
				const val = this.readArg(cpu, 1) & 0xffff;
				const count = this.readArg(cpu, 2);
				if (count > 0) {
					this.mem.fillBlock16(dst, val, count);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'wmemcmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2);
				this.returnCdecl(cpu, this.mem.compareBlock16(aPtr, bPtr, count) >>> 0);
				return true;
			}

			case 'wmemchr': {
				const ptr = this.readArg(cpu, 0);
				const ch = this.readArg(cpu, 1) & 0xffff;
				const count = this.readArg(cpu, 2);
				this.returnCdecl(cpu, this.mem.wmemchrFast(ptr, ch, count));
				return true;
			}

			// ---- File I/O (stdio) ----
			case 'fopen':
			case '_wfopen':
			case 'freopen':
			case '_wfreopen': {
				const isWide = fn === '_wfopen' || fn === '_wfreopen';
				const isReopen = fn === 'freopen' || fn === '_wfreopen';
				const pathPtr = this.readArg(cpu, 0);
				const modePtr = this.readArg(cpu, 1);
				const existingFilePtr = isReopen ? this.readArg(cpu, 2) : 0;
				if (pathPtr === 0 || modePtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, 0);
					return true;
				}
				const rawPath = isWide ? this.mem.readWString(pathPtr) : this.mem.readCString(pathPtr);
				const modeStr = isWide ? this.mem.readWString(modePtr) : this.mem.readCString(modePtr);
				const filePtr = await this.openFileStream(rawPath, modeStr, existingFilePtr);
				this.returnCdecl(cpu, filePtr >>> 0);
				return true;
			}

			case '_open':
			case 'open':
			case '_wopen':
			case '_sopen':
			case '_wsopen': {
				const isWide = fn === '_wopen' || fn === '_wsopen';
				const pathPtr = this.readArg(cpu, 0);
				const oflag = this.readArg(cpu, 1) | 0;
				if (pathPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const rawPath = isWide ? this.mem.readWString(pathPtr) : this.mem.readCString(pathPtr);
				const posixPath = await this.resolvePosixPath(rawPath);
				const accMode = oflag & 3; // 0=O_RDONLY, 1=O_WRONLY, 2=O_RDWR
				const isCreat = (oflag & 0x0100) !== 0;
				const isTrunc = (oflag & 0x0200) !== 0;
				const isExcl = (oflag & 0x0400) !== 0;
				const isAppend = (oflag & 0x0008) !== 0;
				const exists = await this.kernel.fs.exists(posixPath);

				if (exists && isCreat && isExcl) {
					this.setErrno(EEXIST);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				if (!exists && !isCreat) {
					this.setErrno(ENOENT);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}

				let data = new Uint8Array(4096);
				let size = 0;
				let pos = 0;
				let dirty = false;

				if (exists && !isTrunc) {
					const st = await this.kernel.fs.stat(posixPath);
					if (st.isDirectory) {
						this.setErrno(EACCES);
						this.returnCdecl(cpu, -1 >>> 0);
						return true;
					}
					const bytes = await this.kernel.fs.readFileBytes(posixPath);
					data = new Uint8Array(Math.max(4096, bytes.byteLength));
					data.set(bytes);
					size = bytes.byteLength;
					pos = isAppend ? size : 0;
				} else {
					dirty = true;
				}

				this.ensureIob();
				const filePtr = this.mem.heapAlloc(FILE_STRUCT_SIZE, true);
				const fd = this.nextFd++;
				this.mem.writeU32(filePtr + 16, fd);
				const stream: MsvcrtFileStream = {
					filePtr,
					fd,
					kind: 'file',
					posixPath,
					readable: accMode === 0 || accMode === 2,
					writable: accMode === 1 || accMode === 2,
					append: isAppend,
					data,
					size,
					pos,
					eof: false,
					error: false,
					dirty,
					ungetByte: -1,
					mode: (oflag & 0x8000) !== 0 ? 0x8000 : 0x4000,
				};
				this.streamsByPtr.set(filePtr, stream);
				this.streamsByFd.set(fd, stream);
				this.returnCdecl(cpu, fd >>> 0);
				return true;
			}

			case '_close':
			case 'close': {
				const fd = this.readArg(cpu, 0) | 0;
				const stream = this.streamsByFd.get(fd);
				if (!stream) {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				await this.flushStream(stream);
				if (stream.kind === 'file') {
					this.streamsByFd.delete(fd);
					this.streamsByPtr.delete(stream.filePtr);
					this.mem.heapFree(stream.filePtr);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_read':
			case 'read': {
				const fd = this.readArg(cpu, 0) | 0;
				const dstPtr = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2) >>> 0;
				const stream = this.streamsByFd.get(fd);
				if (!stream || dstPtr === 0) {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				if (stream.kind === 'stdin') {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const avail = Math.max(0, stream.size - stream.pos);
				const toRead = Math.min(count, avail);
				if (toRead > 0) {
					this.mem.writeBytes(dstPtr, stream.data.subarray(stream.pos, stream.pos + toRead));
					stream.pos += toRead;
				}
				if (toRead < count) stream.eof = true;
				this.returnCdecl(cpu, toRead >>> 0);
				return true;
			}

			case '_write':
			case 'write': {
				const fd = this.readArg(cpu, 0) | 0;
				const srcPtr = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2) >>> 0;
				const stream = this.streamsByFd.get(fd);
				if (!stream || srcPtr === 0) {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const bytes = this.mem.readBytes(srcPtr, count);
				if (stream.kind === 'stdout') {
					this.onStdout?.(textDecoder.decode(bytes));
					this.returnCdecl(cpu, count >>> 0);
					return true;
				}
				if (stream.kind === 'stderr') {
					this.onStderr?.(textDecoder.decode(bytes));
					this.returnCdecl(cpu, count >>> 0);
					return true;
				}
				if (stream.append) stream.pos = stream.size;
				const end = stream.pos + count;
				if (end > stream.data.byteLength) {
					const grown = new Uint8Array(Math.max(end, stream.data.byteLength * 2));
					grown.set(stream.data.subarray(0, stream.size));
					stream.data = grown;
				}
				stream.data.set(bytes, stream.pos);
				stream.pos = end;
				if (end > stream.size) stream.size = end;
				stream.dirty = true;
				this.returnCdecl(cpu, count >>> 0);
				return true;
			}

			case '_lseek':
			case 'lseek': {
				const fd = this.readArg(cpu, 0) | 0;
				const offset = this.readArg(cpu, 1) | 0;
				const origin = this.readArg(cpu, 2) | 0;
				const stream = this.streamsByFd.get(fd);
				if (!stream) {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				let next = stream.pos;
				if (origin === SEEK_SET) next = offset;
				else if (origin === SEEK_CUR) next = stream.pos + offset;
				else if (origin === SEEK_END) next = stream.size + offset;
				if (next < 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				stream.pos = next;
				stream.eof = false;
				this.returnCdecl(cpu, next >>> 0);
				return true;
			}

			case '_lseeki64': {
				const fd = this.readArg(cpu, 0) | 0;
				const offLo = this.readArg(cpu, 1) | 0;
				const origin = this.readArg(cpu, 3) | 0;
				const stream = this.streamsByFd.get(fd);
				if (!stream) {
					this.setErrno(EBADF);
					cpu.regs[2] = -1 >>> 0; // EDX
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				let next = stream.pos;
				if (origin === SEEK_SET) next = offLo;
				else if (origin === SEEK_CUR) next = stream.pos + offLo;
				else if (origin === SEEK_END) next = stream.size + offLo;
				if (next < 0) {
					this.setErrno(EINVAL);
					cpu.regs[2] = -1 >>> 0;
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				stream.pos = next;
				stream.eof = false;
				cpu.regs[2] = 0;
				this.returnCdecl(cpu, next >>> 0);
				return true;
			}

			case '_tell':
			case 'tell': {
				const stream = this.streamsByFd.get(this.readArg(cpu, 0) | 0);
				this.returnCdecl(cpu, stream ? (stream.pos >>> 0) : (-1 >>> 0));
				return true;
			}

			case '_filelength':
			case 'filelength': {
				const stream = this.streamsByFd.get(this.readArg(cpu, 0) | 0);
				this.returnCdecl(cpu, stream ? (stream.size >>> 0) : (-1 >>> 0));
				return true;
			}

			case '_filelengthi64': {
				const stream = this.streamsByFd.get(this.readArg(cpu, 0) | 0);
				if (!stream) {
					cpu.regs[2] = -1 >>> 0;
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					cpu.regs[2] = 0;
					this.returnCdecl(cpu, stream.size >>> 0);
				}
				return true;
			}

			case '_eof':
			case 'eof': {
				const stream = this.streamsByFd.get(this.readArg(cpu, 0) | 0);
				this.returnCdecl(cpu, !stream ? (-1 >>> 0) : stream.pos >= stream.size ? 1 : 0);
				return true;
			}

			case '_fdopen':
			case 'fdopen': {
				const fd = this.readArg(cpu, 0) | 0;
				const stream = this.streamsByFd.get(fd);
				this.returnCdecl(cpu, stream ? stream.filePtr : 0);
				return true;
			}

			case '_get_osfhandle': {
				const fd = this.readArg(cpu, 0) | 0;
				const stream = this.streamsByFd.get(fd);
				this.returnCdecl(cpu, stream ? (0x1000 + fd) >>> 0 : (-1 >>> 0));
				return true;
			}

			case '_open_osfhandle': {
				const osf = this.readArg(cpu, 0) | 0;
				if (osf === -1) {
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				this.ensureIob();
				const filePtr = this.mem.heapAlloc(FILE_STRUCT_SIZE, true);
				const fd = this.nextFd++;
				this.mem.writeU32(filePtr + 16, fd);
				const stream: MsvcrtFileStream = {
					filePtr,
					fd,
					kind: 'file',
					posixPath: '',
					readable: true,
					writable: true,
					append: false,
					data: new Uint8Array(0),
					size: 0,
					pos: 0,
					eof: false,
					error: false,
					dirty: false,
					ungetByte: -1,
					mode: 0x8000,
				};
				this.streamsByPtr.set(filePtr, stream);
				this.streamsByFd.set(fd, stream);
				this.returnCdecl(cpu, fd >>> 0);
				return true;
			}

			case '_getcwd':
			case 'getcwd':
			case '_wgetcwd':
			case '_getdcwd': {
				const isWide = fn === '_wgetcwd';
				const bufArgIdx = fn === '_getdcwd' ? 1 : 0;
				const lenArgIdx = fn === '_getdcwd' ? 2 : 1;
				let bufPtr = this.readArg(cpu, bufArgIdx);
				const maxLen = this.readArg(cpu, lenArgIdx) >>> 0;
				const winCwd = this.kernel.objectManager.posixToWindows(this.getCwdPosix());
				const needed = winCwd.length + 1;
				if (bufPtr === 0) {
					const allocChars = Math.max(needed, maxLen || needed);
					bufPtr = this.mem.heapAlloc(allocChars * (isWide ? 2 : 1), true);
				} else if (maxLen > 0 && needed > maxLen) {
					this.setErrno(34); // ERANGE
					this.returnCdecl(cpu, 0);
					return true;
				}
				if (isWide) {
					this.mem.writeWString(bufPtr, winCwd, maxLen || needed);
				} else {
					this.mem.writeCString(bufPtr, winCwd, maxLen || needed);
				}
				this.returnCdecl(cpu, bufPtr);
				return true;
			}

			case '_chdir':
			case 'chdir':
			case '_wchdir': {
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_mkdir':
			case 'mkdir':
			case '_wmkdir': {
				const isWide = fn === '_wmkdir';
				const p = this.readArg(cpu, 0);
				if (p === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const raw = isWide ? this.mem.readWString(p) : this.mem.readCString(p);
				const posix = await this.resolvePosixPath(raw);
				try {
					if (await this.kernel.fs.exists(posix)) {
						this.setErrno(EEXIST);
						this.returnCdecl(cpu, -1 >>> 0);
					} else {
						await this.kernel.fs.mkdir(posix, { recursive: true });
						this.returnCdecl(cpu, 0);
					}
				} catch {
					this.setErrno(EACCES);
					this.returnCdecl(cpu, -1 >>> 0);
				}
				return true;
			}

			case '_rmdir':
			case 'rmdir':
			case '_wrmdir':
			case '_chmod':
			case 'chmod':
			case '_wchmod': {
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_unlink':
			case 'unlink':
			case '_wunlink': {
				const isWide = fn === '_wunlink';
				const p = this.readArg(cpu, 0);
				if (p === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const raw = isWide ? this.mem.readWString(p) : this.mem.readCString(p);
				const posix = await this.resolvePosixPath(raw);
				try {
					await this.kernel.fs.rm(posix);
					this.returnCdecl(cpu, 0);
				} catch {
					this.setErrno(ENOENT);
					this.returnCdecl(cpu, -1 >>> 0);
				}
				return true;
			}

			case '_access':
			case 'access':
			case '_waccess': {
				const isWide = fn === '_waccess';
				const p = this.readArg(cpu, 0);
				if (p === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const raw = isWide ? this.mem.readWString(p) : this.mem.readCString(p);
				const posix = await this.resolvePosixPath(raw);
				const ok = await this.kernel.fs.exists(posix);
				if (!ok) this.setErrno(ENOENT);
				this.returnCdecl(cpu, ok ? 0 : (-1 >>> 0));
				return true;
			}

			case 'setvbuf':
			case 'setbuf': {
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_findfirst':
			case '_findfirst32':
			case '_findfirst64':
			case '_findfirsti64':
			case '_findfirst32i64':
			case '_findfirst64i32':
			case '_wfindfirst':
			case '_wfindfirst32':
			case '_wfindfirst64':
			case '_wfindfirsti64':
			case '_wfindfirst32i64':
			case '_wfindfirst64i32': {
				this.setErrno(ENOENT);
				this.returnCdecl(cpu, -1 >>> 0);
				return true;
			}

			case '_findnext':
			case '_findnext32':
			case '_findnext64':
			case '_findnexti64':
			case '_findnext32i64':
			case '_findnext64i32':
			case '_wfindnext':
			case '_wfindnext32':
			case '_wfindnext64':
			case '_wfindnexti64':
			case '_wfindnext32i64':
			case '_wfindnext64i32': {
				this.setErrno(ENOENT);
				this.returnCdecl(cpu, -1 >>> 0);
				return true;
			}

			case '_findclose': {
				this.returnCdecl(cpu, 0);
				return true;
			}

			// ---- Multibyte string helpers (_mbs* / _ismbb*) ----
			case '_mbsstr': {
				const haystackPtr = this.readArg(cpu, 0);
				const needlePtr = this.readArg(cpu, 1);
				if (haystackPtr === 0 || needlePtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const hay = this.mem.readCString(haystackPtr);
				const needle = this.mem.readCString(needlePtr);
				const idx = hay.indexOf(needle);
				this.returnCdecl(cpu, idx >= 0 ? (haystackPtr + idx) >>> 0 : 0);
				return true;
			}

			case '_mbschr': {
				const sPtr = this.readArg(cpu, 0);
				const ch = this.readArg(cpu, 1) & 0xff;
				if (sPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				let off = 0;
				while (true) {
					const b = this.mem.readU8(sPtr + off);
					if (b === ch) {
						this.returnCdecl(cpu, (sPtr + off) >>> 0);
						return true;
					}
					if (b === 0) break;
					off++;
				}
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_mbsrchr': {
				const sPtr = this.readArg(cpu, 0);
				const ch = this.readArg(cpu, 1) & 0xff;
				if (sPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				let last = 0;
				let off = 0;
				while (true) {
					const b = this.mem.readU8(sPtr + off);
					if (b === ch) last = (sPtr + off) >>> 0;
					if (b === 0) break;
					off++;
				}
				this.returnCdecl(cpu, last);
				return true;
			}

			case '_mbscmp':
			case '_mbsicmp': {
				const s1 = this.mem.readCString(this.readArg(cpu, 0));
				const s2 = this.mem.readCString(this.readArg(cpu, 1));
				const a = fn === '_mbsicmp' ? s1.toLowerCase() : s1;
				const b = fn === '_mbsicmp' ? s2.toLowerCase() : s2;
				this.returnCdecl(cpu, a < b ? (-1 >>> 0) : a > b ? 1 : 0);
				return true;
			}

			case '_mbsncmp':
			case '_mbsnbcmp':
			case '_mbsnicmp':
			case '_mbsnbicmp': {
				const n = this.readArg(cpu, 2) >>> 0;
				const s1 = this.mem.readCString(this.readArg(cpu, 0)).slice(0, n);
				const s2 = this.mem.readCString(this.readArg(cpu, 1)).slice(0, n);
				const ci = fn === '_mbsnicmp' || fn === '_mbsnbicmp';
				const a = ci ? s1.toLowerCase() : s1;
				const b = ci ? s2.toLowerCase() : s2;
				this.returnCdecl(cpu, a < b ? (-1 >>> 0) : a > b ? 1 : 0);
				return true;
			}

			case '_mbslen': {
				const sPtr = this.readArg(cpu, 0);
				this.returnCdecl(cpu, sPtr !== 0 ? this.mem.readCString(sPtr).length : 0);
				return true;
			}

			case '_mbscpy': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0 && src !== 0) {
					const s = this.mem.readCString(src);
					this.mem.writeCString(dst, s, s.length + 1);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case '_mbsncpy':
			case '_mbsnbcpy': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2) >>> 0;
				if (dst !== 0 && src !== 0) {
					const s = this.mem.readCString(src);
					for (let i = 0; i < n; i++) {
						this.mem.writeU8(dst + i, i < s.length ? s.charCodeAt(i) & 0xff : 0);
					}
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case '_mbscat': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0 && src !== 0) {
					const d = this.mem.readCString(dst);
					const s = this.mem.readCString(src);
					this.mem.writeCString(dst, d + s, d.length + s.length + 1);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case '_mbsinc': {
				const p = this.readArg(cpu, 0);
				this.returnCdecl(cpu, p !== 0 ? (p + 1) >>> 0 : 0);
				return true;
			}

			case '_mbsdec': {
				const start = this.readArg(cpu, 0);
				const cur = this.readArg(cpu, 1);
				this.returnCdecl(cpu, cur > start ? (cur - 1) >>> 0 : 0);
				return true;
			}

			case '_mbsnextc': {
				const p = this.readArg(cpu, 0);
				this.returnCdecl(cpu, p !== 0 ? this.mem.readU8(p) : 0);
				return true;
			}

			case '_ismbblead':
			case '_ismbbtrail': {
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_mbslwr':
			case '_mbsupr': {
				const p = this.readArg(cpu, 0);
				if (p !== 0) {
					const s = this.mem.readCString(p);
					const out = fn === '_mbslwr' ? s.toLowerCase() : s.toUpperCase();
					this.mem.writeCString(p, out, out.length + 1);
				}
				this.returnCdecl(cpu, p);
				return true;
			}

			case 'fclose': {
				const filePtr = this.readArg(cpu, 0);
				const stream = this.streamsByPtr.get(filePtr);
				if (!stream) {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				if (stream.dirty) {
					await this.flushStream(stream);
				}
				if (stream.kind === 'file') {
					this.streamsByPtr.delete(filePtr);
					this.streamsByFd.delete(stream.fd);
					this.mem.heapFree(filePtr);
				}
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'fflush': {
				const filePtr = this.readArg(cpu, 0);
				if (filePtr === 0) {
					for (const s of this.streamsByPtr.values()) {
						if (s.dirty) await this.flushStream(s);
					}
					this.returnCdecl(cpu, 0);
					return true;
				}
				const stream = this.streamsByPtr.get(filePtr);
				if (!stream) {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				if (stream.dirty) await this.flushStream(stream);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'fread': {
				const dstPtr = this.readArg(cpu, 0);
				const itemSize = this.readArg(cpu, 1);
				const itemCount = this.readArg(cpu, 2);
				const filePtr = this.readArg(cpu, 3);
				const stream = this.streamsByPtr.get(filePtr);
				if (!stream || !stream.readable || itemSize === 0 || itemCount === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const totalWanted = itemSize * itemCount;
				let bytesRead = 0;

				if (stream.ungetByte >= 0 && totalWanted > 0) {
					this.mem.writeU8(dstPtr, stream.ungetByte);
					stream.ungetByte = -1;
					bytesRead = 1;
				}

				const remainingWanted = totalWanted - bytesRead;
				const available = Math.max(0, stream.size - stream.pos);
				const toCopy = Math.min(remainingWanted, available);
				if (toCopy > 0) {
					this.mem.writeBytes(
						(dstPtr + bytesRead) >>> 0,
						stream.data.subarray(stream.pos, stream.pos + toCopy),
					);
					stream.pos += toCopy;
					bytesRead += toCopy;
				}
				if (bytesRead < totalWanted) {
					stream.eof = true;
				}
				this.returnCdecl(cpu, Math.floor(bytesRead / itemSize) >>> 0);
				return true;
			}

			case 'fwrite': {
				const srcPtr = this.readArg(cpu, 0);
				const itemSize = this.readArg(cpu, 1);
				const itemCount = this.readArg(cpu, 2);
				const filePtr = this.readArg(cpu, 3);
				const stream = this.streamsByPtr.get(filePtr);
				if (!stream || !stream.writable || itemSize === 0 || itemCount === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const totalBytes = itemSize * itemCount;
				const bytes = this.mem.readBytes(srcPtr, totalBytes);
				if (stream.kind === 'stdout') {
					this.onStdout(textDecoder.decode(bytes));
					this.returnCdecl(cpu, itemCount >>> 0);
					return true;
				}
				if (stream.kind === 'stderr') {
					this.onStderr(textDecoder.decode(bytes));
					this.returnCdecl(cpu, itemCount >>> 0);
					return true;
				}
				if (stream.append) {
					stream.pos = stream.size;
				}
				this.ensureStreamCapacity(stream, stream.pos + totalBytes);
				stream.data.set(bytes, stream.pos);
				stream.pos += totalBytes;
				if (stream.pos > stream.size) stream.size = stream.pos;
				stream.dirty = true;
				stream.ungetByte = -1;
				this.returnCdecl(cpu, itemCount >>> 0);
				return true;
			}

			case 'fseek': {
				const filePtr = this.readArg(cpu, 0);
				const offset = this.readArg(cpu, 1) | 0;
				const origin = this.readArg(cpu, 2) | 0;
				const stream = this.streamsByPtr.get(filePtr);
				if (!stream || stream.kind !== 'file') {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				let nextPos = stream.pos;
				if (origin === SEEK_SET) nextPos = offset;
				else if (origin === SEEK_CUR) nextPos = stream.pos + offset;
				else if (origin === SEEK_END) nextPos = stream.size + offset;
				else {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				if (nextPos < 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				stream.pos = nextPos;
				stream.eof = false;
				stream.ungetByte = -1;
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'ftell': {
				const filePtr = this.readArg(cpu, 0);
				const stream = this.streamsByPtr.get(filePtr);
				if (!stream || stream.kind !== 'file') {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const pos = stream.ungetByte >= 0 ? Math.max(0, stream.pos - 1) : stream.pos;
				this.returnCdecl(cpu, pos >>> 0);
				return true;
			}

			case 'rewind': {
				const filePtr = this.readArg(cpu, 0);
				const stream = this.streamsByPtr.get(filePtr);
				if (stream && stream.kind === 'file') {
					stream.pos = 0;
					stream.eof = false;
					stream.error = false;
					stream.ungetByte = -1;
				}
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'feof': {
				const stream = this.streamsByPtr.get(this.readArg(cpu, 0));
				this.returnCdecl(cpu, stream && stream.eof ? 1 : 0);
				return true;
			}

			case 'ferror': {
				const stream = this.streamsByPtr.get(this.readArg(cpu, 0));
				this.returnCdecl(cpu, stream && stream.error ? 1 : 0);
				return true;
			}

			case 'clearerr': {
				const stream = this.streamsByPtr.get(this.readArg(cpu, 0));
				if (stream) {
					stream.eof = false;
					stream.error = false;
				}
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'fgetc':
			case 'getc': {
				const stream = this.streamsByPtr.get(this.readArg(cpu, 0));
				if (!stream || !stream.readable) {
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				if (stream.ungetByte >= 0) {
					const b = stream.ungetByte;
					stream.ungetByte = -1;
					this.returnCdecl(cpu, b);
					return true;
				}
				if (stream.pos >= stream.size) {
					stream.eof = true;
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				const b = stream.data[stream.pos++];
				this.returnCdecl(cpu, b);
				return true;
			}

			case 'ungetc': {
				const ch = this.readArg(cpu, 0) | 0;
				const stream = this.streamsByPtr.get(this.readArg(cpu, 1));
				if (!stream || ch === EOF) {
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				stream.ungetByte = ch & 0xff;
				stream.eof = false;
				this.returnCdecl(cpu, ch & 0xff);
				return true;
			}

			case 'fputc':
			case 'putc': {
				const ch = this.readArg(cpu, 0) & 0xff;
				const stream = this.streamsByPtr.get(this.readArg(cpu, 1));
				if (!stream || !stream.writable) {
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				if (stream.kind === 'stdout') {
					this.onStdout(String.fromCharCode(ch));
				} else if (stream.kind === 'stderr') {
					this.onStderr(String.fromCharCode(ch));
				} else {
					if (stream.append) stream.pos = stream.size;
					this.ensureStreamCapacity(stream, stream.pos + 1);
					stream.data[stream.pos++] = ch;
					if (stream.pos > stream.size) stream.size = stream.pos;
					stream.dirty = true;
				}
				this.returnCdecl(cpu, ch);
				return true;
			}

			case 'fputs': {
				const strPtr = this.readArg(cpu, 0);
				const stream = this.streamsByPtr.get(this.readArg(cpu, 1));
				if (!stream || !stream.writable || strPtr === 0) {
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				const text = this.mem.readCString(strPtr);
				if (stream.kind === 'stdout') {
					this.onStdout(text);
				} else if (stream.kind === 'stderr') {
					this.onStderr(text);
				} else {
					const bytes = textEncoder.encode(text);
					if (stream.append) stream.pos = stream.size;
					this.ensureStreamCapacity(stream, stream.pos + bytes.byteLength);
					stream.data.set(bytes, stream.pos);
					stream.pos += bytes.byteLength;
					if (stream.pos > stream.size) stream.size = stream.pos;
					stream.dirty = true;
				}
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'fgets': {
				const dstPtr = this.readArg(cpu, 0);
				const maxLen = this.readArg(cpu, 1) | 0;
				const stream = this.streamsByPtr.get(this.readArg(cpu, 2));
				if (!stream || !stream.readable || dstPtr === 0 || maxLen <= 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const want = maxLen - 1;
				let written = 0;
				let done = false;
				if (want > 0 && stream.ungetByte >= 0) {
					const b = stream.ungetByte;
					stream.ungetByte = -1;
					this.mem.writeU8(dstPtr, b);
					written = 1;
					if (b === 0x0a) done = true;
				}
				const rem = want - written;
				if (!done && rem > 0) {
					const start = stream.pos;
					if (start < stream.size) {
						const limit = Math.min(stream.size, start + rem);
						const nl = stream.data.indexOf(0x0a, start);
						const end = nl >= 0 && nl < limit ? nl + 1 : limit;
						if (end > start) {
							this.mem.writeBytes(dstPtr + written, stream.data.subarray(start, end));
							stream.pos = end;
							written += end - start;
						}
					} else {
						stream.eof = true;
					}
				}
				if (written === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				this.mem.writeU8(dstPtr + written, 0);
				this.returnCdecl(cpu, dstPtr);
				return true;
			}

			case 'puts': {
				const ptr = this.readArg(cpu, 0);
				const s = ptr === 0 ? '' : this.mem.readCString(ptr);
				this.onStdout(`${s}\n`);
				this.returnCdecl(cpu, s.length + 1);
				return true;
			}

			case 'putchar': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.onStdout(String.fromCharCode(c));
				this.returnCdecl(cpu, c);
				return true;
			}

			case 'printf': {
				const fmtPtr = this.readArg(cpu, 0);
				const fmt = fmtPtr === 0 ? '' : this.mem.readCString(fmtPtr);
				const out = this.formatPrintfArgs(cpu, fmt, 1);
				this.onStdout(out);
				this.returnCdecl(cpu, out.length >>> 0);
				return true;
			}

			case 'vprintf': {
				const fmtPtr = this.readArg(cpu, 0);
				const vaPtr = this.readArg(cpu, 1);
				const fmt = fmtPtr === 0 ? '' : this.mem.readCString(fmtPtr);
				const out = this.formatPrintfVaList(fmt, vaPtr);
				this.onStdout(out);
				this.returnCdecl(cpu, out.length >>> 0);
				return true;
			}

			case 'fprintf':
			case 'vfprintf': {
				const filePtr = this.readArg(cpu, 0);
				const fmtPtr = this.readArg(cpu, 1);
				const fmt = fmtPtr === 0 ? '' : this.mem.readCString(fmtPtr);
				const out = fn === 'vfprintf'
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 2))
					: this.formatPrintfArgs(cpu, fmt, 2);
				const stream = this.streamsByPtr.get(filePtr);
				if (!stream || stream.kind === 'stdout') {
					this.onStdout(out);
				} else if (stream.kind === 'stderr') {
					this.onStderr(out);
				} else if (stream.writable) {
					const bytes = textEncoder.encode(out);
					if (stream.append) stream.pos = stream.size;
					this.ensureStreamCapacity(stream, stream.pos + bytes.byteLength);
					stream.data.set(bytes, stream.pos);
					stream.pos += bytes.byteLength;
					if (stream.pos > stream.size) stream.size = stream.pos;
					stream.dirty = true;
				}
				this.returnCdecl(cpu, out.length >>> 0);
				return true;
			}

			case 'sprintf':
			case 'vsprintf': {
				const dstPtr = this.readArg(cpu, 0);
				const fmtPtr = this.readArg(cpu, 1);
				const fmt = fmtPtr === 0 ? '' : this.mem.readCString(fmtPtr);
				const out = fn === 'vsprintf'
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 2))
					: this.formatPrintfArgs(cpu, fmt, 2);
				this.mem.writeCString(dstPtr, out);
				this.returnCdecl(cpu, out.length >>> 0);
				return true;
			}

			case 'sprintf_s':
			case 'vsprintf_s': {
				const dstPtr = this.readArg(cpu, 0);
				const bufSize = this.readArg(cpu, 1);
				const fmtPtr = this.readArg(cpu, 2);
				if (dstPtr === 0 || bufSize === 0 || fmtPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const fmt = this.mem.readCString(fmtPtr);
				const out = fn === 'vsprintf_s'
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 3))
					: this.formatPrintfArgs(cpu, fmt, 3);
				if (out.length >= bufSize) {
					this.mem.writeCString(dstPtr, out, bufSize);
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					this.mem.writeCString(dstPtr, out, bufSize);
					this.returnCdecl(cpu, out.length >>> 0);
				}
				return true;
			}

			case '_snprintf_s':
			case '_vsnprintf_s': {
				const dstPtr = this.readArg(cpu, 0);
				const bufSize = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2);
				const fmtPtr = this.readArg(cpu, 3);
				if (dstPtr === 0 || bufSize === 0 || fmtPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const fmt = this.mem.readCString(fmtPtr);
				const out = fn === '_vsnprintf_s'
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 4))
					: this.formatPrintfArgs(cpu, fmt, 4);
				const limit = count === 0xffff_ffff ? bufSize : Math.min(bufSize, count + 1);
				this.mem.writeCString(dstPtr, out, limit);
				if (out.length >= limit) {
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					this.returnCdecl(cpu, out.length >>> 0);
				}
				return true;
			}

			case 'swprintf_s':
			case 'vswprintf_s': {
				const dstPtr = this.readArg(cpu, 0);
				const bufCount = this.readArg(cpu, 1);
				const fmtPtr = this.readArg(cpu, 2);
				if (dstPtr === 0 || bufCount === 0 || fmtPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const fmt = this.mem.readWString(fmtPtr);
				const out = fn === 'vswprintf_s'
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 3), true)
					: this.formatPrintfArgs(cpu, fmt, 3, true);
				this.mem.writeWString(dstPtr, out, bufCount);
				if (out.length >= bufCount) {
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					this.returnCdecl(cpu, out.length >>> 0);
				}
				return true;
			}

			case '_snwprintf_s':
			case '_vsnwprintf_s': {
				const dstPtr = this.readArg(cpu, 0);
				const bufCount = this.readArg(cpu, 1);
				const count = this.readArg(cpu, 2);
				const fmtPtr = this.readArg(cpu, 3);
				if (dstPtr === 0 || bufCount === 0 || fmtPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const fmt = this.mem.readWString(fmtPtr);
				const out = fn === '_vsnwprintf_s'
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 4), true)
					: this.formatPrintfArgs(cpu, fmt, 4, true);
				const limit = count === 0xffff_ffff ? bufCount : Math.min(bufCount, count + 1);
				this.mem.writeWString(dstPtr, out, limit);
				if (out.length >= limit) {
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					this.returnCdecl(cpu, out.length >>> 0);
				}
				return true;
			}

			case 'snwprintf':
			case '_snwprintf':
			case 'vsnwprintf':
			case '_vsnwprintf': {
				const dstPtr = this.readArg(cpu, 0);
				const count = this.readArg(cpu, 1);
				const fmtPtr = this.readArg(cpu, 2);
				const fmt = fmtPtr === 0 ? '' : this.mem.readWString(fmtPtr);
				const isV = fn === 'vsnwprintf' || fn === '_vsnwprintf';
				const out = isV
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 3), true)
					: this.formatPrintfArgs(cpu, fmt, 3, true);
				if (dstPtr !== 0 && count > 0) {
					this.mem.writeWString(dstPtr, out, count);
				}
				const isUnderscore = fn.startsWith('_');
				if (isUnderscore && count > 0 && out.length >= count) {
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					this.returnCdecl(cpu, out.length >>> 0);
				}
				return true;
			}

			case '__stdio_common_vswprintf':
			case '__stdio_common_vswprintf_s':
			case '__stdio_common_vsnwprintf_s': {
				const isN = fn === '__stdio_common_vsnwprintf_s';
				const optionsLo = this.readArg(cpu, 0);
				const dstPtr = this.readArg(cpu, 2);
				const bufCount = this.readArg(cpu, 3);
				const maxCount = isN ? this.readArg(cpu, 4) : bufCount;
				const fmtPtr = this.readArg(cpu, isN ? 5 : 4);
				const vaPtr = this.readArg(cpu, isN ? 7 : 6);
				const fmt = fmtPtr === 0 ? '' : this.mem.readWString(fmtPtr);
				const out = this.formatPrintfVaList(fmt, vaPtr, true);
				const limit = bufCount > 0 ? Math.min(bufCount, maxCount === 0xffff_ffff ? bufCount : maxCount + 1) : 0;
				if (dstPtr !== 0 && limit > 0) {
					this.mem.writeWString(dstPtr, out, limit);
				}
				// _CRT_INTERNAL_PRINTF_STANDARD_SNPRINTF_BEHAVIOR (0x2) returns needed length;
				// legacy behavior returns -1 on truncation when dstPtr != 0.
				const stdBehavior = (optionsLo & 0x2) !== 0;
				if (!stdBehavior && dstPtr !== 0 && limit > 0 && out.length >= limit) {
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					this.returnCdecl(cpu, out.length >>> 0);
				}
				return true;
			}

			case '__stdio_common_vsprintf':
			case '__stdio_common_vsprintf_s':
			case '__stdio_common_vsnprintf_s': {
				const isN = fn === '__stdio_common_vsnprintf_s';
				const optionsLo = this.readArg(cpu, 0);
				const dstPtr = this.readArg(cpu, 2);
				const bufCount = this.readArg(cpu, 3);
				const maxCount = isN ? this.readArg(cpu, 4) : bufCount;
				const fmtPtr = this.readArg(cpu, isN ? 5 : 4);
				const vaPtr = this.readArg(cpu, isN ? 7 : 6);
				const fmt = fmtPtr === 0 ? '' : this.mem.readCString(fmtPtr);
				const out = this.formatPrintfVaList(fmt, vaPtr, false);
				const limit = bufCount > 0 ? Math.min(bufCount, maxCount === 0xffff_ffff ? bufCount : maxCount + 1) : 0;
				if (dstPtr !== 0 && limit > 0) {
					this.mem.writeCString(dstPtr, out, limit);
				}
				const stdBehavior = (optionsLo & 0x2) !== 0;
				if (!stdBehavior && dstPtr !== 0 && limit > 0 && out.length >= limit) {
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					this.returnCdecl(cpu, out.length >>> 0);
				}
				return true;
			}

			case 'swprintf':
			case 'vswprintf': {
				const dstPtr = this.readArg(cpu, 0);
				const fmtPtr = this.readArg(cpu, 1);
				const fmt = fmtPtr === 0 ? '' : this.mem.readWString(fmtPtr);
				const out =
					fn === 'vswprintf'
						? this.formatPrintfVaList(fmt, this.readArg(cpu, 2), true)
						: this.formatPrintfArgs(cpu, fmt, 2, true);
				if (dstPtr !== 0) {
					this.mem.writeWString(dstPtr, out);
				}
				this.returnCdecl(cpu, out.length >>> 0);
				return true;
			}

			case '_scprintf':
			case '_vscprintf': {
				const fmtPtr = this.readArg(cpu, 0);
				const fmt = fmtPtr === 0 ? '' : this.mem.readCString(fmtPtr);
				const out = fn === '_vscprintf'
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 1))
					: this.formatPrintfArgs(cpu, fmt, 1);
				this.returnCdecl(cpu, out.length >>> 0);
				return true;
			}

			case '_scwprintf':
			case '_vscwprintf': {
				const fmtPtr = this.readArg(cpu, 0);
				const fmt = fmtPtr === 0 ? '' : this.mem.readWString(fmtPtr);
				const out = fn === '_vscwprintf'
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 1), true)
					: this.formatPrintfArgs(cpu, fmt, 1, true);
				this.returnCdecl(cpu, out.length >>> 0);
				return true;
			}

			case 'snprintf':
			case '_snprintf':
			case 'vsnprintf':
			case '_vsnprintf': {
				const dstPtr = this.readArg(cpu, 0);
				const count = this.readArg(cpu, 1);
				const fmtPtr = this.readArg(cpu, 2);
				const fmt = fmtPtr === 0 ? '' : this.mem.readCString(fmtPtr);
				const isV = fn === 'vsnprintf' || fn === '_vsnprintf';
				const out = isV
					? this.formatPrintfVaList(fmt, this.readArg(cpu, 3))
					: this.formatPrintfArgs(cpu, fmt, 3);
				if (dstPtr !== 0 && count > 0) {
					this.mem.writeCString(dstPtr, out, count);
				}
				const isUnderscore = fn.startsWith('_');
				if (isUnderscore && count > 0 && out.length >= count) {
					this.returnCdecl(cpu, -1 >>> 0);
				} else {
					this.returnCdecl(cpu, out.length >>> 0);
				}
				return true;
			}

			case 'sscanf': {
				const strPtr = this.readArg(cpu, 0);
				const fmtPtr = this.readArg(cpu, 1);
				if (strPtr === 0 || fmtPtr === 0) {
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				const input = this.mem.readCString(strPtr);
				const fmt = this.mem.readCString(fmtPtr);
				const n = this.executeSscanf(input, fmt, (idx) => this.readArg(cpu, 2 + idx));
				this.returnCdecl(cpu, n >>> 0);
				return true;
			}

			case 'vsscanf': {
				const strPtr = this.readArg(cpu, 0);
				const fmtPtr = this.readArg(cpu, 1);
				const vaPtr = this.readArg(cpu, 2);
				if (strPtr === 0 || fmtPtr === 0) {
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				const input = this.mem.readCString(strPtr);
				const fmt = this.mem.readCString(fmtPtr);
				const n = this.executeSscanf(input, fmt, (idx) => this.mem.readU32((vaPtr + idx * 4) >>> 0));
				this.returnCdecl(cpu, n >>> 0);
				return true;
			}

			case 'swscanf': {
				const strPtr = this.readArg(cpu, 0);
				const fmtPtr = this.readArg(cpu, 1);
				if (strPtr === 0 || fmtPtr === 0) {
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				const input = this.mem.readWString(strPtr);
				const fmt = this.mem.readWString(fmtPtr);
				const n = this.executeSscanf(input, fmt, (idx) => this.readArg(cpu, 2 + idx), true);
				this.returnCdecl(cpu, n >>> 0);
				return true;
			}

			case 'vswscanf': {
				const strPtr = this.readArg(cpu, 0);
				const fmtPtr = this.readArg(cpu, 1);
				const vaPtr = this.readArg(cpu, 2);
				if (strPtr === 0 || fmtPtr === 0) {
					this.returnCdecl(cpu, EOF >>> 0);
					return true;
				}
				const input = this.mem.readWString(strPtr);
				const fmt = this.mem.readWString(fmtPtr);
				const n = this.executeSscanf(input, fmt, (idx) => this.mem.readU32((vaPtr + idx * 4) >>> 0), true);
				this.returnCdecl(cpu, n >>> 0);
				return true;
			}

			// ---- Filesystem Operations ----
			case 'remove':
			case 'unlink':
			case '_unlink': {
				const pathPtr = this.readArg(cpu, 0);
				if (pathPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const posixPath = await this.resolvePosixPath(this.mem.readCString(pathPtr));
				if (!(await this.kernel.fs.exists(posixPath))) {
					this.setErrno(ENOENT);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				await this.kernel.fs.rm(posixPath);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'rename': {
				const oldPtr = this.readArg(cpu, 0);
				const newPtr = this.readArg(cpu, 1);
				if (oldPtr === 0 || newPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const oldPosix = await this.resolvePosixPath(this.mem.readCString(oldPtr));
				const newPosix = await this.resolvePosixPath(this.mem.readCString(newPtr));
				if (!(await this.kernel.fs.exists(oldPosix))) {
					this.setErrno(ENOENT);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				await this.kernel.fs.rename(oldPosix, newPosix);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'mkdir':
			case '_mkdir': {
				const pathPtr = this.readArg(cpu, 0);
				if (pathPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const posixPath = await this.resolvePosixPath(this.mem.readCString(pathPtr));
				if (await this.kernel.fs.exists(posixPath)) {
					this.setErrno(EEXIST);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				await this.kernel.fs.mkdir(posixPath, { recursive: true });
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'stat':
			case '_stat':
			case '_stat32':
			case '_stat64i32': {
				const pathPtr = this.readArg(cpu, 0);
				const bufPtr = this.readArg(cpu, 1);
				if (pathPtr === 0 || bufPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const posixPath = await this.resolvePosixPath(this.mem.readCString(pathPtr));
				if (!(await this.kernel.fs.exists(posixPath))) {
					this.setErrno(ENOENT);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const st = await this.kernel.fs.stat(posixPath);
				// MSVC struct _stat (36 bytes):
				// 0: st_dev(4), 4: st_ino(2), 6: st_mode(2), 8: st_nlink(2),
				// 10: st_uid(2), 12: st_gid(2), 14: pad(2), 16: st_rdev(4),
				// 20: st_size(4), 24: st_atime(4), 28: st_mtime(4), 32: st_ctime(4)
				this.mem.zero(bufPtr, 36);
				const mode = (st.isDirectory ? S_IFDIR : S_IFREG) | 0o666;
				const mtimeSec = Math.floor(st.mtimeMs / 1000) >>> 0;
				this.mem.writeU16(bufPtr + 6, mode);
				this.mem.writeU16(bufPtr + 8, 1);
				this.mem.writeU32(bufPtr + 20, st.size >>> 0);
				this.mem.writeU32(bufPtr + 24, mtimeSec);
				this.mem.writeU32(bufPtr + 28, mtimeSec);
				this.mem.writeU32(bufPtr + 32, mtimeSec);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case '_access':
			case 'access': {
				const pathPtr = this.readArg(cpu, 0);
				if (pathPtr === 0) {
					this.setErrno(EINVAL);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const posixPath = await this.resolvePosixPath(this.mem.readCString(pathPtr));
				const exists = await this.kernel.fs.exists(posixPath);
				if (!exists) this.setErrno(ENOENT);
				this.returnCdecl(cpu, exists ? 0 : (-1 >>> 0));
				return true;
			}

			case '_fileno':
			case 'fileno': {
				const stream = this.streamsByPtr.get(this.readArg(cpu, 0));
				this.returnCdecl(cpu, stream ? (stream.fd >>> 0) : (-1 >>> 0));
				return true;
			}

			case '_isatty':
			case 'isatty': {
				const fd = this.readArg(cpu, 0) | 0;
				this.returnCdecl(cpu, fd >= 0 && fd <= 2 ? 1 : 0);
				return true;
			}

			case '_setmode': {
				const fd = this.readArg(cpu, 0) | 0;
				const newMode = this.readArg(cpu, 1) | 0;
				const stream = this.streamsByFd.get(fd);
				if (!stream) {
					this.setErrno(EBADF);
					this.returnCdecl(cpu, -1 >>> 0);
					return true;
				}
				const prev = stream.mode;
				stream.mode = newMode;
				this.returnCdecl(cpu, prev >>> 0);
				return true;
			}

			// ---- Environment, Locale, Signal, Time ----
			case 'getenv': {
				const namePtr = this.readArg(cpu, 0);
				if (namePtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const name = this.mem.readCString(namePtr);
				let value = this.env.get(name);
				if (value === undefined) {
					const upper = name.toUpperCase();
					for (const [k, v] of this.env.entries()) {
						if (k.toUpperCase() === upper) {
							value = v;
							break;
						}
					}
				}
				if (value === undefined) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const cacheKey = `${name.toUpperCase()}=${value}`;
				let ptr = this.envStringCache.get(cacheKey);
				if (ptr === undefined) {
					ptr = this.mem.allocStaticStringA(value);
					this.envStringCache.set(cacheKey, ptr);
				}
				this.returnCdecl(cpu, ptr);
				return true;
			}

			case 'localeconv': {
				this.returnCdecl(cpu, this.ensureLconv());
				return true;
			}

			case 'setlocale': {
				this.returnCdecl(cpu, this.ensureLocaleCStr());
				return true;
			}

			case 'signal': {
				const sig = this.readArg(cpu, 0) | 0;
				const handler = this.readArg(cpu, 1);
				const prev = this.signalHandlers.get(sig) ?? 0;
				this.signalHandlers.set(sig, handler);
				this.returnCdecl(cpu, prev);
				return true;
			}

			case 'strerror': {
				const errNum = this.readArg(cpu, 0) | 0;
				let ptr = this.strerrorCache.get(errNum);
				if (ptr === undefined) {
					const msg = ERRNO_MESSAGES[errNum] ?? `Unknown error (${errNum})`;
					ptr = this.mem.allocStaticStringA(msg);
					this.strerrorCache.set(errNum, ptr);
				}
				this.returnCdecl(cpu, ptr);
				return true;
			}

			case 'time': {
				const pTime = this.readArg(cpu, 0);
				const sec = Math.floor(Date.now() / 1000) >>> 0;
				if (pTime !== 0) this.mem.writeU32(pTime, sec);
				this.returnCdecl(cpu, sec);
				return true;
			}

			case 'clock': {
				this.returnCdecl(cpu, (Date.now() - this.startTimeMs) >>> 0);
				return true;
			}

			// ---- Numeric Conversion, Math, Random, Sort/Search ----
			case 'atoi':
			case 'atol': {
				const ptr = this.readArg(cpu, 0);
				const s = ptr === 0 ? '' : this.mem.readCString(ptr).trim();
				const v = parseInt(s, 10);
				this.returnCdecl(cpu, (Number.isNaN(v) ? 0 : v) >>> 0);
				return true;
			}

			case 'atof': {
				const ptr = this.readArg(cpu, 0);
				const s = ptr === 0 ? '' : this.mem.readCString(ptr).trim();
				const v = parseFloat(s);
				cpu.fpuPush(Number.isNaN(v) ? 0 : v);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'strtod': {
				const ptr = this.readArg(cpu, 0);
				const endPtr = this.readArg(cpu, 1);
				const s = ptr === 0 ? '' : this.mem.readCString(ptr);
				const m = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s);
				const val = m ? parseFloat(m[0]) : 0;
				if (endPtr !== 0) {
					this.mem.writeU32(endPtr, (ptr + (m ? m[0].length : 0)) >>> 0);
				}
				cpu.fpuPush(Number.isNaN(val) ? 0 : val);
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'strtol': {
				const val = this.parseCInteger(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1),
					this.readArg(cpu, 2) | 0,
					false,
				);
				this.returnCdecl(cpu, val);
				return true;
			}

			case 'strtoul': {
				const val = this.parseCInteger(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1),
					this.readArg(cpu, 2) | 0,
					true,
				);
				this.returnCdecl(cpu, val);
				return true;
			}

			case 'strtoll':
			case '_strtoi64': {
				const val = this.parseCInteger64(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1),
					this.readArg(cpu, 2) | 0,
					false,
					false,
				);
				this.returnCdecl64(cpu, val);
				return true;
			}

			case 'strtoull':
			case '_strtoui64': {
				const val = this.parseCInteger64(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1),
					this.readArg(cpu, 2) | 0,
					true,
					false,
				);
				this.returnCdecl64(cpu, val);
				return true;
			}

			case 'wcstoll':
			case '_wcstoi64': {
				const val = this.parseCInteger64(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1),
					this.readArg(cpu, 2) | 0,
					false,
					true,
				);
				this.returnCdecl64(cpu, val);
				return true;
			}

			case 'wcstoull':
			case '_wcstoui64': {
				const val = this.parseCInteger64(
					this.readArg(cpu, 0),
					this.readArg(cpu, 1),
					this.readArg(cpu, 2) | 0,
					true,
					true,
				);
				this.returnCdecl64(cpu, val);
				return true;
			}

			case '_wtoi':
			case '_wtol': {
				const strPtr = this.readArg(cpu, 0);
				const text = strPtr === 0 ? '' : this.mem.readWString(strPtr, 128).trim();
				const parsed = Number.parseInt(text, 10);
				this.returnCdecl(cpu, (Number.isNaN(parsed) ? 0 : parsed | 0) >>> 0);
				return true;
			}

			case 'wcstol':
			case 'wcstoul': {
				const strPtr = this.readArg(cpu, 0);
				const endPtrOut = this.readArg(cpu, 1);
				let base = this.readArg(cpu, 2) | 0;
				const unsigned = fn === 'wcstoul';
				if (strPtr === 0) {
					if (endPtrOut !== 0) this.mem.writeU32(endPtrOut, 0);
					this.returnCdecl(cpu, 0);
					return true;
				}
				const text = this.mem.readWString(strPtr, 512);
				let i = 0;
				while (i < text.length && /\s/.test(text[i])) i++;
				let neg = false;
				if (text[i] === '+') i++;
				else if (text[i] === '-') {
					neg = true;
					i++;
				}
				if (base === 0) {
					if (text[i] === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
						base = 16;
						i += 2;
					} else if (text[i] === '0') {
						base = 8;
					} else {
						base = 10;
					}
				} else if (base === 16 && text[i] === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
					i += 2;
				}
				let acc = 0;
				let digits = 0;
				while (i < text.length) {
					const ch = text.charCodeAt(i);
					let d = -1;
					if (ch >= 48 && ch <= 57) d = ch - 48;
					else if (ch >= 65 && ch <= 90) d = ch - 55;
					else if (ch >= 97 && ch <= 122) d = ch - 87;
					if (d < 0 || d >= base) break;
					acc = acc * base + d;
					digits++;
					i++;
				}
				if (endPtrOut !== 0) {
					this.mem.writeU32(endPtrOut, digits > 0 ? (strPtr + i * 2) >>> 0 : strPtr >>> 0);
				}
				const result = neg ? (-acc) | 0 : unsigned ? acc >>> 0 : acc | 0;
				this.returnCdecl(cpu, result >>> 0);
				return true;
			}

			case 'abs':
			case 'labs': {
				this.returnCdecl(cpu, Math.abs(this.readArg(cpu, 0) | 0) >>> 0);
				return true;
			}

			case 'srand': {
				this.randSeed = this.readArg(cpu, 0) >>> 0;
				this.returnCdecl(cpu, 0);
				return true;
			}

			case 'rand': {
				this.randSeed = (Math.imul(this.randSeed, 214013) + 2531011) >>> 0;
				this.returnCdecl(cpu, (this.randSeed >>> 16) & 0x7fff);
				return true;
			}

			case 'qsort': {
				const base = this.readArg(cpu, 0);
				const nmemb = this.readArg(cpu, 1);
				const size = this.readArg(cpu, 2);
				const compar = this.readArg(cpu, 3);
				const retAddr = this.mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;

				if (base !== 0 && nmemb > 1 && size > 0 && compar !== 0) {
					const items: Uint8Array[] = [];
					for (let i = 0; i < nmemb; i++) {
						items.push(this.mem.readBytes((base + i * size) >>> 0, size));
					}
					const tmpA = this.mem.heapAlloc(size, false);
					const tmpB = this.mem.heapAlloc(size, false);
					items.sort((a, b) => {
						this.mem.writeBytes(tmpA, a);
						this.mem.writeBytes(tmpB, b);
						return cpu.callGuestCdecl(compar, [tmpA, tmpB], (addr) => {
							void this.onHleThunk?.(addr);
						}) | 0;
					});
					for (let i = 0; i < nmemb; i++) {
						this.mem.writeBytes((base + i * size) >>> 0, items[i]);
					}
					this.mem.heapFree(tmpA);
					this.mem.heapFree(tmpB);
				}
				cpu.eax = 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}

			case 'bsearch': {
				const key = this.readArg(cpu, 0);
				const base = this.readArg(cpu, 1);
				const nmemb = this.readArg(cpu, 2);
				const size = this.readArg(cpu, 3);
				const compar = this.readArg(cpu, 4);
				const retAddr = this.mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;

				let found = 0;
				if (base !== 0 && nmemb > 0 && size > 0 && compar !== 0) {
					let lo = 0;
					let hi = nmemb - 1;
					while (lo <= hi) {
						const mid = (lo + hi) >>> 1;
						const elemPtr = (base + mid * size) >>> 0;
						const cmp = cpu.callGuestCdecl(compar, [key, elemPtr], (addr) => {
							void this.onHleThunk?.(addr);
						}) | 0;
						if (cmp === 0) {
							found = elemPtr;
							break;
						}
						if (cmp < 0) hi = mid - 1;
						else lo = mid + 1;
					}
				}
				cpu.eax = found >>> 0;
				cpu.eip = retAddr >>> 0;
				return true;
			}

			// ---- Character Classification (ctype) ----
			case 'tolower': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.returnCdecl(cpu, isUpperCode(c) ? c + 32 : c);
				return true;
			}

			case 'toupper': {
				const c = this.readArg(cpu, 0) & 0xff;
				this.returnCdecl(cpu, isLowerCode(c) ? c - 32 : c);
				return true;
			}

			case 'isspace': {
				this.returnCdecl(cpu, isSpaceCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'isdigit': {
				this.returnCdecl(cpu, isDigitCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'isalpha': {
				this.returnCdecl(cpu, isAlphaCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'isalnum': {
				this.returnCdecl(cpu, isAlnumCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'islower': {
				this.returnCdecl(cpu, isLowerCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'isupper': {
				this.returnCdecl(cpu, isUpperCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'isxdigit': {
				this.returnCdecl(cpu, isXdigitCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'isprint': {
				this.returnCdecl(cpu, isPrintCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'iscntrl': {
				this.returnCdecl(cpu, isCntrlCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'ispunct': {
				this.returnCdecl(cpu, isPunctCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			case 'isgraph': {
				this.returnCdecl(cpu, isGraphCode(this.readArg(cpu, 0) & 0xff) ? 1 : 0);
				return true;
			}

			// ---- Strings ----
			case 'strlen': {
				const ptr = this.readArg(cpu, 0);
				this.returnCdecl(cpu, ptr === 0 ? 0 : this.mem.strlenFast(ptr));
				return true;
			}

			case 'wcslen': {
				const ptr = this.readArg(cpu, 0);
				this.returnCdecl(cpu, ptr === 0 ? 0 : this.mem.wcslenFast(ptr));
				return true;
			}

			case 'strcpy': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0 && src !== 0) {
					const len = this.mem.strlenFast(src);
					this.mem.copyBlock(dst, src, len + 1);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'strncpy': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				if (dst !== 0 && n > 0) {
					const len = src !== 0 ? this.mem.strlenFast(src, n) : 0;
					if (len > 0) this.mem.copyBlock(dst, src, len);
					if (len < n) this.mem.fillBlock((dst + len) >>> 0, 0, n - len);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'strcat': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0 && src !== 0) {
					const dstLen = this.mem.strlenFast(dst);
					const srcLen = this.mem.strlenFast(src);
					this.mem.copyBlock((dst + dstLen) >>> 0, src, srcLen + 1);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'strncat': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && n > 0) {
					const dstLen = this.mem.strlenFast(dst);
					const srcLen = this.mem.strlenFast(src, n);
					if (srcLen > 0) this.mem.copyBlock((dst + dstLen) >>> 0, src, srcLen);
					this.mem.writeU8((dst + dstLen + srcLen) >>> 0, 0);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'wcscpy': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0 && src !== 0) {
					const len = this.mem.wcslenFast(src);
					this.mem.copyBlock(dst, src, (len + 1) * 2);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'wcsncpy': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				if (dst !== 0 && n > 0) {
					const len = src !== 0 ? this.mem.wcslenFast(src, n) : 0;
					if (len > 0) this.mem.copyBlock(dst, src, len * 2);
					if (len < n) this.mem.fillBlock16((dst + len * 2) >>> 0, 0, n - len);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'wcscat': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				if (dst !== 0 && src !== 0) {
					const dstLen = this.mem.wcslenFast(dst);
					const srcLen = this.mem.wcslenFast(src);
					this.mem.copyBlock((dst + dstLen * 2) >>> 0, src, (srcLen + 1) * 2);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'wcsncat': {
				const dst = this.readArg(cpu, 0);
				const src = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				if (dst !== 0 && src !== 0 && n > 0) {
					const dstLen = this.mem.wcslenFast(dst);
					const srcLen = this.mem.wcslenFast(src, n);
					if (srcLen > 0) this.mem.copyBlock((dst + dstLen * 2) >>> 0, src, srcLen * 2);
					this.mem.writeU16((dst + (dstLen + srcLen) * 2) >>> 0, 0);
				}
				this.returnCdecl(cpu, dst);
				return true;
			}

			case 'strcmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				if (aPtr === bPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const aLen = this.mem.strlenFast(aPtr);
				const bLen = this.mem.strlenFast(bPtr);
				const minLen = aLen < bLen ? aLen : bLen;
				let diff = minLen > 0 ? this.mem.compareBlock(aPtr, bPtr, minLen) : 0;
				if (diff === 0) diff = aLen - bLen;
				this.returnCdecl(cpu, (diff < 0 ? -1 : diff > 0 ? 1 : 0) >>> 0);
				return true;
			}

			case 'strcasecmp':
			case 'stricmp':
			case '_stricmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				if (aPtr === bPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const u8 = this.mem.u8;
				const memLen = u8.byteLength;
				let ia = this.mem.toPhysical(aPtr, 1);
				let ib = this.mem.toPhysical(bPtr, 1);
				let diff = 0;
				if (ia >= 0 && ib >= 0) {
					while (ia < memLen && ib < memLen) {
						let ca = u8[ia++];
						let cb = u8[ib++];
						if (ca >= 65 && ca <= 90) ca += 32;
						if (cb >= 65 && cb <= 90) cb += 32;
						if (ca !== cb) {
							diff = ca < cb ? -1 : 1;
							break;
						}
						if (ca === 0) break;
					}
				}
				this.returnCdecl(cpu, diff >>> 0);
				return true;
			}

			case 'strncmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				if (n === 0 || aPtr === bPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const aLen = this.mem.strlenFast(aPtr, n);
				const bLen = this.mem.strlenFast(bPtr, n);
				const minLen = aLen < bLen ? aLen : bLen;
				let diff = minLen > 0 ? this.mem.compareBlock(aPtr, bPtr, minLen) : 0;
				if (diff === 0) diff = aLen - bLen;
				this.returnCdecl(cpu, (diff < 0 ? -1 : diff > 0 ? 1 : 0) >>> 0);
				return true;
			}

			case 'strncasecmp':
			case 'strnicmp':
			case '_strnicmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				if (n === 0 || aPtr === bPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const u8 = this.mem.u8;
				const memLen = u8.byteLength;
				let ia = this.mem.toPhysical(aPtr, 1);
				let ib = this.mem.toPhysical(bPtr, 1);
				let rem = n >>> 0;
				let diff = 0;
				if (ia >= 0 && ib >= 0) {
					while (rem > 0 && ia < memLen && ib < memLen) {
						let ca = u8[ia++];
						let cb = u8[ib++];
						if (ca >= 65 && ca <= 90) ca += 32;
						if (cb >= 65 && cb <= 90) cb += 32;
						if (ca !== cb) {
							diff = ca < cb ? -1 : 1;
							break;
						}
						if (ca === 0) break;
						rem--;
					}
				}
				this.returnCdecl(cpu, diff >>> 0);
				return true;
			}

			case 'wcscmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				if (aPtr === bPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const aLen = this.mem.wcslenFast(aPtr);
				const bLen = this.mem.wcslenFast(bPtr);
				const minLen = aLen < bLen ? aLen : bLen;
				let diff = minLen > 0 ? this.mem.compareBlock16(aPtr, bPtr, minLen) : 0;
				if (diff === 0) diff = aLen - bLen;
				this.returnCdecl(cpu, (diff < 0 ? -1 : diff > 0 ? 1 : 0) >>> 0);
				return true;
			}

			case 'wcsncmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2);
				if (n === 0 || aPtr === bPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const aLen = this.mem.wcslenFast(aPtr, n);
				const bLen = this.mem.wcslenFast(bPtr, n);
				const minLen = aLen < bLen ? aLen : bLen;
				let diff = minLen > 0 ? this.mem.compareBlock16(aPtr, bPtr, minLen) : 0;
				if (diff === 0) diff = aLen - bLen;
				this.returnCdecl(cpu, (diff < 0 ? -1 : diff > 0 ? 1 : 0) >>> 0);
				return true;
			}

			case 'strchr':
			case 'strrchr': {
				const strPtr = this.readArg(cpu, 0);
				const chCode = this.readArg(cpu, 1) & 0xff;
				if (strPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const len = this.mem.strlenFast(strPtr);
				if (chCode === 0) {
					this.returnCdecl(cpu, (strPtr + len) >>> 0);
					return true;
				}
				if (len === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				if (fn === 'strchr') {
					this.returnCdecl(cpu, this.mem.memchrFast(strPtr, chCode, len));
				} else {
					const phys = this.mem.toPhysical(strPtr, len);
					if (phys < 0) {
						this.returnCdecl(cpu, 0);
					} else {
						const idx = this.mem.u8.lastIndexOf(chCode, phys + len - 1);
						this.returnCdecl(cpu, idx >= phys ? ((strPtr >>> 0) + (idx - phys)) >>> 0 : 0);
					}
				}
				return true;
			}

			case 'wcschr':
			case 'wcsrchr': {
				const strPtr = this.readArg(cpu, 0);
				const chCode = this.readArg(cpu, 1) & 0xffff;
				if (strPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const len = this.mem.wcslenFast(strPtr);
				if (chCode === 0) {
					this.returnCdecl(cpu, (strPtr + len * 2) >>> 0);
					return true;
				}
				if (len === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				if (fn === 'wcschr') {
					this.returnCdecl(cpu, this.mem.wmemchrFast(strPtr, chCode, len));
				} else {
					const u = strPtr >>> 0;
					const phys = this.mem.toPhysical(u, len * 2);
					let found = 0;
					if (phys >= 0 && (phys & 1) === 0) {
						const start = phys >>> 1;
						const idx = this.mem.u16.lastIndexOf(chCode, start + len - 1);
						if (idx >= start) found = (u + (idx - start) * 2) >>> 0;
					} else if (phys >= 0) {
						for (let i = len - 1; i >= 0; i--) {
							if (this.mem.readU16(u + i * 2) === chCode) {
								found = (u + i * 2) >>> 0;
								break;
							}
						}
					}
					this.returnCdecl(cpu, found);
				}
				return true;
			}

			case 'strstr': {
				const hPtr = this.readArg(cpu, 0);
				const nPtr = this.readArg(cpu, 1);
				if (hPtr === 0 || nPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const nLen = this.mem.strlenFast(nPtr);
				if (nLen === 0) {
					this.returnCdecl(cpu, hPtr);
					return true;
				}
				if (nLen === 1) {
					const hLen = this.mem.strlenFast(hPtr);
					this.returnCdecl(cpu, this.mem.memchrFast(hPtr, this.mem.readU8(nPtr), hLen));
					return true;
				}
				const hay = this.mem.readCString(hPtr);
				const needle = this.mem.readCString(nPtr);
				const idx = hay.indexOf(needle);
				this.returnCdecl(cpu, idx >= 0 ? (hPtr + idx) >>> 0 : 0);
				return true;
			}

			case 'wcsstr': {
				const hPtr = this.readArg(cpu, 0);
				const nPtr = this.readArg(cpu, 1);
				if (hPtr === 0 || nPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const nLen = this.mem.wcslenFast(nPtr);
				if (nLen === 0) {
					this.returnCdecl(cpu, hPtr);
					return true;
				}
				if (nLen === 1) {
					const hLen = this.mem.wcslenFast(hPtr);
					this.returnCdecl(cpu, this.mem.wmemchrFast(hPtr, this.mem.readU16(nPtr), hLen));
					return true;
				}
				const hay = this.mem.readWString(hPtr);
				const needle = this.mem.readWString(nPtr);
				const idx = hay.indexOf(needle);
				this.returnCdecl(cpu, idx >= 0 ? (hPtr + idx * 2) >>> 0 : 0);
				return true;
			}

			case '_itoa':
			case '_ltoa':
			case '_ultoa':
			case '_itow':
			case '_ltow':
			case '_ultow': {
				const isWide = fn.endsWith('w');
				const isUnsigned = fn.startsWith('_ul');
				const rawVal = this.readArg(cpu, 0);
				const bufPtr = this.readArg(cpu, 1);
				const radix = Math.max(2, Math.min(36, this.readArg(cpu, 2) | 0));
				const str = isUnsigned ? (rawVal >>> 0).toString(radix) : (rawVal | 0).toString(radix);
				if (bufPtr !== 0) {
					if (isWide) this.mem.writeWString(bufPtr, str);
					else this.mem.writeCString(bufPtr, str);
				}
				this.returnCdecl(cpu, bufPtr);
				return true;
			}

			case '_wcsicmp':
			case 'wcsicmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				if (aPtr === bPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const physA = this.mem.toPhysical(aPtr, 2);
				const physB = this.mem.toPhysical(bPtr, 2);
				if (physA >= 0 && physB >= 0 && (physA & 1) === 0 && (physB & 1) === 0) {
					const u16 = this.mem.u16;
					const maxU16 = u16.length;
					let ia = physA >>> 1;
					let ib = physB >>> 1;
					let diff = 0;
					while (ia < maxU16 && ib < maxU16) {
						let ca = u16[ia++];
						let cb = u16[ib++];
						if (ca >= 65 && ca <= 90) ca += 32;
						if (cb >= 65 && cb <= 90) cb += 32;
						if (ca !== cb) {
							diff = ca < cb ? -1 : 1;
							break;
						}
						if (ca === 0) break;
					}
					this.returnCdecl(cpu, diff >>> 0);
					return true;
				}
				const a = this.mem.readWString(aPtr).toLowerCase();
				const b = this.mem.readWString(bPtr).toLowerCase();
				this.returnCdecl(cpu, (a < b ? -1 : a > b ? 1 : 0) >>> 0);
				return true;
			}

			case '_wcsnicmp':
			case 'wcsnicmp': {
				const aPtr = this.readArg(cpu, 0);
				const bPtr = this.readArg(cpu, 1);
				const n = this.readArg(cpu, 2) >>> 0;
				if (n === 0 || aPtr === bPtr) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const physA = this.mem.toPhysical(aPtr, 2);
				const physB = this.mem.toPhysical(bPtr, 2);
				if (physA >= 0 && physB >= 0 && (physA & 1) === 0 && (physB & 1) === 0) {
					const u16 = this.mem.u16;
					const maxU16 = u16.length;
					let ia = physA >>> 1;
					let ib = physB >>> 1;
					let rem = n;
					let diff = 0;
					while (rem > 0 && ia < maxU16 && ib < maxU16) {
						let ca = u16[ia++];
						let cb = u16[ib++];
						if (ca >= 65 && ca <= 90) ca += 32;
						if (cb >= 65 && cb <= 90) cb += 32;
						if (ca !== cb) {
							diff = ca < cb ? -1 : 1;
							break;
						}
						if (ca === 0) break;
						rem--;
					}
					this.returnCdecl(cpu, diff >>> 0);
					return true;
				}
				const a = this.mem.readWString(aPtr, n).slice(0, n).toLowerCase();
				const b = this.mem.readWString(bPtr, n).slice(0, n).toLowerCase();
				this.returnCdecl(cpu, (a < b ? -1 : a > b ? 1 : 0) >>> 0);
				return true;
			}

			case 'strdup':
			case '_strdup': {
				const srcPtr = this.readArg(cpu, 0);
				if (srcPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const len = this.mem.strlenFast(srcPtr);
				const copy = this.mem.heapAlloc(len + 1, false);
				if (copy !== 0) this.mem.copyBlock(copy, srcPtr, len + 1);
				this.returnCdecl(cpu, copy);
				return true;
			}

			case 'wcsdup':
			case '_wcsdup': {
				const srcPtr = this.readArg(cpu, 0);
				if (srcPtr === 0) {
					this.returnCdecl(cpu, 0);
					return true;
				}
				const len = this.mem.wcslenFast(srcPtr);
				const copy = this.mem.heapAlloc((len + 1) * 2, false);
				if (copy !== 0) this.mem.copyBlock(copy, srcPtr, (len + 1) * 2);
				this.returnCdecl(cpu, copy);
				return true;
			}

			default:
				return false;
		}
	}

	getStreamByPtr(filePtr: number): MsvcrtFileStream | undefined {
		return this.streamsByPtr.get(filePtr >>> 0);
	}

	async openFileStream(rawPath: string, modeStr: string, existingFilePtr = 0): Promise<number> {
		const posixPath = await this.resolvePosixPath(rawPath);

		const baseMode = modeStr.replace(/[bt]/g, '');
		const isRead = baseMode.startsWith('r');
		const isWrite = baseMode.startsWith('w');
		const isAppend = baseMode.startsWith('a');
		const hasPlus = baseMode.includes('+');

		let data = new Uint8Array(0);
		let size = 0;
		let pos = 0;
		let dirty = false;

		const exists = await this.kernel.fs.exists(posixPath);
		if (isRead) {
			if (!exists) {
				this.setErrno(ENOENT);
				return 0;
			}
			const st = await this.kernel.fs.stat(posixPath);
			if (st.isDirectory) {
				this.setErrno(EACCES);
				return 0;
			}
			const bytes = await this.kernel.fs.readFileBytes(posixPath);
			data = new Uint8Array(bytes);
			size = bytes.byteLength;
			pos = 0;
		} else if (isWrite) {
			data = new Uint8Array(4096);
			size = 0;
			pos = 0;
			dirty = true;
		} else if (isAppend) {
			if (exists) {
				const bytes = await this.kernel.fs.readFileBytes(posixPath);
				data = new Uint8Array(Math.max(4096, bytes.byteLength));
				data.set(bytes);
				size = bytes.byteLength;
				pos = size;
			} else {
				data = new Uint8Array(4096);
				size = 0;
				pos = 0;
				dirty = true;
			}
		} else {
			this.setErrno(EINVAL);
			return 0;
		}

		this.ensureIob();
		let filePtr = existingFilePtr;
		let fd: number;
		if (existingFilePtr !== 0 && this.streamsByPtr.has(existingFilePtr)) {
			const oldStream = this.streamsByPtr.get(existingFilePtr)!;
			await this.flushStream(oldStream);
			fd = oldStream.fd;
		} else {
			filePtr = this.mem.heapAlloc(FILE_STRUCT_SIZE, true);
			fd = this.nextFd++;
			this.mem.writeU32(filePtr + 16, fd);
		}

		const stream: MsvcrtFileStream = {
			filePtr,
			fd,
			kind: 'file',
			posixPath,
			readable: isRead || hasPlus,
			writable: isWrite || isAppend || hasPlus,
			append: isAppend,
			data,
			size,
			pos,
			eof: false,
			error: false,
			dirty,
			ungetByte: -1,
			mode: modeStr.includes('b') ? 0x8000 : 0x4000,
		};
		this.streamsByPtr.set(filePtr, stream);
		this.streamsByFd.set(fd, stream);
		return filePtr;
	}
}
