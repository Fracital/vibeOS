// Shared types, constants, and x86-32 calling-convention helpers for the
// Unified Windows CRT Library Suite (src/nt/crt/).

import type { X86Cpu } from '../x86hle/cpu';
import type { GuestMemory } from '../x86hle/memory';

// Standard Windows/MSVC errno constants
export const EPERM = 1;
export const ENOENT = 2;
export const ESRCH = 3;
export const EINTR = 4;
export const EIO = 5;
export const ENXIO = 6;
export const E2BIG = 7;
export const ENOEXEC = 8;
export const EBADF = 9;
export const ECHILD = 10;
export const EAGAIN = 11;
export const ENOMEM = 12;
export const EACCES = 13;
export const EFAULT = 14;
export const EBUSY = 16;
export const EEXIST = 17;
export const EXDEV = 18;
export const ENODEV = 19;
export const ENOTDIR = 20;
export const EISDIR = 21;
export const EINVAL = 22;
export const ENFILE = 23;
export const EMFILE = 24;
export const ENOTTY = 25;
export const EFBIG = 27;
export const ENOSPC = 28;
export const ESPIPE = 29;
export const EROFS = 30;
export const EMLINK = 31;
export const EPIPE = 32;
export const EDOM = 33;
export const ERANGE = 34;
export const EDEADLK = 36;
export const ENAMETOOLONG = 38;
export const ENOLCK = 39;
export const ENOSYS = 40;
export const ENOTEMPTY = 41;
export const EILSEQ = 42;
export const STRUNCATE = 80;

export const ERRNO_STRINGS: Readonly<Record<number, string>> = {
	0: 'No error',
	[EPERM]: 'Operation not permitted',
	[ENOENT]: 'No such file or directory',
	[ESRCH]: 'No such process',
	[EINTR]: 'Interrupted function call',
	[EIO]: 'Input/output error',
	[ENXIO]: 'No such device or address',
	[E2BIG]: 'Arg list too long',
	[ENOEXEC]: 'Exec format error',
	[EBADF]: 'Bad file descriptor',
	[ECHILD]: 'No child processes',
	[EAGAIN]: 'Resource temporarily unavailable',
	[ENOMEM]: 'Not enough space',
	[EACCES]: 'Permission denied',
	[EFAULT]: 'Bad address',
	[EBUSY]: 'Resource device',
	[EEXIST]: 'File exists',
	[EXDEV]: 'Improper link',
	[ENODEV]: 'No such device',
	[ENOTDIR]: 'Not a directory',
	[EISDIR]: 'Is a directory',
	[EINVAL]: 'Invalid argument',
	[ENFILE]: 'Too many open files in system',
	[EMFILE]: 'Too many open files',
	[ENOTTY]: 'Inappropriate I/O control operation',
	[EFBIG]: 'File too large',
	[ENOSPC]: 'No space left on device',
	[ESPIPE]: 'Invalid seek',
	[EROFS]: 'Read-only file system',
	[EMLINK]: 'Too many links',
	[EPIPE]: 'Broken pipe',
	[EDOM]: 'Domain error',
	[ERANGE]: 'Result too large',
	[EDEADLK]: 'Resource deadlock avoided',
	[ENAMETOOLONG]: 'Filename too long',
	[ENOLCK]: 'No locks available',
	[ENOSYS]: 'Function not implemented',
	[ENOTEMPTY]: 'Directory not empty',
	[EILSEQ]: 'Illegal byte sequence',
	[STRUNCATE]: 'String truncated',
};

export interface CrtRuntimeContext {
	readonly mem: GuestMemory;
	readonly env: Map<string, string>;
	getErrno(): number;
	setErrno(err: number): void;
	getErrnoAddr(): number;
	getDosErrno(): number;
	setDosErrno(err: number): void;
	getDosErrnoAddr(): number;
	getRandSeed(): number;
	setRandSeed(seed: number): void;
	getStrtokState(): number;
	setStrtokState(ptr: number): void;
	getWcstokState(): number;
	setWcstokState(ptr: number): void;
	getStartTimeMs(): number;
	getHleThunkCallback(): ((addr: number) => Promise<void> | void) | undefined;
	onProcessExit(code: number): void;
}

// =============================================================================
// x86-32 Argument Readers & Return Helpers
// =============================================================================

export function readArg(cpu: X86Cpu, mem: GuestMemory, index: number): number {
	const x64 = cpu as unknown as { isX64?: boolean; readArg?: (i: number) => number };
	if (x64.isX64 && x64.readArg) return x64.readArg(index);
	return mem.readU32((cpu.esp + 4 + index * 4) >>> 0);
}

export function readArgI32(cpu: X86Cpu, mem: GuestMemory, index: number): number {
	return readArg(cpu, mem, index) | 0;
}

export function readArgF32(cpu: X86Cpu, mem: GuestMemory, byteOffset: number): number {
	return mem.readF32((cpu.esp + 4 + byteOffset) >>> 0);
}

export function readArgF64(cpu: X86Cpu, mem: GuestMemory, byteOffset: number): number {
	return mem.readF64((cpu.esp + 4 + byteOffset) >>> 0);
}

export function readArgU64(cpu: X86Cpu, mem: GuestMemory, byteOffset: number): bigint {
	const x64 = cpu as unknown as { isX64?: boolean; readArg64?: (i: number) => bigint };
	if (x64.isX64 && x64.readArg64) return x64.readArg64(byteOffset >>> 3);
	const lo = BigInt(mem.readU32((cpu.esp + 4 + byteOffset) >>> 0));
	const hi = BigInt(mem.readU32((cpu.esp + 4 + byteOffset + 4) >>> 0));
	return (hi << 32n) | lo;
}

export function readArgI64(cpu: X86Cpu, mem: GuestMemory, byteOffset: number): bigint {
	const u = readArgU64(cpu, mem, byteOffset);
	return BigInt.asIntN(64, u);
}

export function returnCdecl(cpu: X86Cpu, mem: GuestMemory, retVal: number): void {
	const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: number) => void };
	if (x64.isX64 && x64.returnX64) {
		x64.returnX64(retVal);
		return;
	}
	const retAddr = mem.readU32(cpu.esp);
	cpu.esp = (cpu.esp + 4) >>> 0;
	cpu.eax = retVal >>> 0;
	cpu.eip = retAddr >>> 0;
}

export function returnCdecl64(cpu: X86Cpu, mem: GuestMemory, retVal: bigint): void {
	const x64 = cpu as unknown as { isX64?: boolean; returnX64?: (v: bigint) => void };
	if (x64.isX64 && x64.returnX64) {
		x64.returnX64(BigInt.asUintN(64, retVal));
		return;
	}
	const retAddr = mem.readU32(cpu.esp);
	cpu.esp = (cpu.esp + 4) >>> 0;
	const u = BigInt.asUintN(64, retVal);
	cpu.eax = Number(u & 0xffff_ffffn) >>> 0;
	cpu.edx = Number((u >> 32n) & 0xffff_ffffn) >>> 0;
	cpu.eip = retAddr >>> 0;
}

export function returnCdeclF64(cpu: X86Cpu, mem: GuestMemory, retVal: number): void {
	const retAddr = mem.readU32(cpu.esp);
	cpu.esp = (cpu.esp + 4) >>> 0;
	cpu.fpuPush(retVal);
	cpu.eip = retAddr >>> 0;
}

export function returnStdcall(cpu: X86Cpu, mem: GuestMemory, retVal: number, argDwords: number): void {
	const retAddr = mem.readU32(cpu.esp);
	cpu.esp = (cpu.esp + 4 + argDwords * 4) >>> 0;
	cpu.eax = retVal >>> 0;
	cpu.eip = retAddr >>> 0;
}

export function returnStdcall64(cpu: X86Cpu, mem: GuestMemory, retVal: bigint, argDwords: number): void {
	const retAddr = mem.readU32(cpu.esp);
	cpu.esp = (cpu.esp + 4 + argDwords * 4) >>> 0;
	const u = BigInt.asUintN(64, retVal);
	cpu.eax = Number(u & 0xffff_ffffn) >>> 0;
	cpu.edx = Number((u >> 32n) & 0xffff_ffffn) >>> 0;
	cpu.eip = retAddr >>> 0;
}

export function returnVoid(cpu: X86Cpu, mem: GuestMemory): void {
	const retAddr = mem.readU32(cpu.esp);
	cpu.esp = (cpu.esp + 4) >>> 0;
	cpu.eip = retAddr >>> 0;
}
