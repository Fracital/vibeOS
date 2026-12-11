// Unified ReactOS/LibreNT-faithful ntdll.dll subsystem barrel & facade.
// Combines Rtl* runtime library (rtl.ts), Nt*/Zw* executive syscalls (syscalls.ts),
// and Ldr* image loader + NTDLL C-runtime/64-bit intrinsics (ldrCrt.ts).

export * from './rtl';
export * from './syscalls';
export * from './ldrCrt';
export * from './hleBridge';

import { NtdllRtlRuntime, type NtdllMemoryView, type RtlRuntimeOptions } from './rtl';
import { NtdllSyscallTable, type NtdllSyscallOptions } from './syscalls';
import { NtdllLoader, NtdllCrt, type NtdllLoaderOptions, type LdrCrtMemory } from './ldrCrt';

export interface NtdllSubsystemOptions {
	memory: NtdllMemoryView & LdrCrtMemory;
	rtl?: RtlRuntimeOptions;
	syscalls?: NtdllSyscallOptions;
	loader?: NtdllLoaderOptions;
}

export class NtdllSubsystem {
	readonly rtl: NtdllRtlRuntime;
	readonly syscalls: NtdllSyscallTable;
	readonly loader: NtdllLoader;
	readonly crt: NtdllCrt;

	constructor(options: NtdllSubsystemOptions) {
		this.rtl = new NtdllRtlRuntime(options.memory, options.rtl);
		this.syscalls = new NtdllSyscallTable(options.syscalls);
		this.loader = new NtdllLoader(options.loader);
		this.crt = new NtdllCrt(options.memory);
	}
}
