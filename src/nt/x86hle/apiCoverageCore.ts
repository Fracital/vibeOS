// Registry and call context for the Win32 export coverage packs (coverage*.ts).
//
// Each pack registers exports that no other handler in the Win32 HLE takes. The
// dispatcher (Win32HleSubsystem.dispatch) consults this table before its own
// routing, so a name registered here shadows any later handler with the same
// name: apiCoverage.test.mjs fails when another x86hle source file starts
// handling one of them, and the entry here must then go.
//
// Handlers read the subsystem through CoverageHost, a structural view of the
// Win32HleSubsystem members they need. apiCoverage.test.mjs checks that every
// member named there exists on a real instance.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import type { NtKernel } from '../ntoskrnl';
import type { HleImportRegistry } from './peLoader';

export interface CoverageFileHandle {
	ntHandle: number;
	posixPath: string;
	position: number;
}

// structural view of Win32HleSubsystem; private members are read through a cast
export interface CoverageHost {
	readonly kernel: NtKernel;
	readonly mem: GuestMemory;
	readonly imports: HleImportRegistry;
	readonly env: Map<string, string>;
	readonly fileHandles: Map<number, CoverageFileHandle>;
	readonly openProcessHandles: Map<number, number>;
	readonly windows: Map<number, CoverageWindow>;
	readonly menus: Map<number, { hmenu: number; items: unknown[] }>;
	readonly compatProfile: string;
	readonly pid: number;
	readonly screenWidth: number;
	readonly screenHeight: number;
	currentDir: string;
	dispatch(cpu: X86Cpu, thunkAddr: number): Promise<void>;
	tryDispatchSync(cpu: X86Cpu, thunkAddr: number): boolean;
	isX64Cpu(cpu: X86Cpu): boolean;
}

export interface CoverageWindow {
	hwnd: number;
	parentHwnd: number;
	className: string;
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
	style: number;
	exStyle: number;
	controlId: number;
	visible: boolean;
	enabled: boolean;
	wndProc: number;
	hMenu: number;
	userData: number;
	extraBytes: Map<number, number>;
}

export type CoverageHandler = (c: CoverageCall) => void | Promise<void>;

interface CoverageEntry {
	argc: number;
	cdecl: boolean;
	handler: CoverageHandler;
}

// keyed by function name first: the dispatcher probes this map on every HLE
// call, and a miss on the function name is one string hash
const TABLE = new Map<string, Map<string, CoverageEntry>>();

// stdcall export with a fixed argument count (the callee pops argc dwords)
export function def(
	dll: string | readonly string[],
	fn: string | readonly string[],
	argc: number,
	handler: CoverageHandler
): void {
	register(dll, fn, { argc, cdecl: false, handler });
}

// cdecl export: the caller pops, so variadic and CRT functions go here
export function defCdecl(
	dll: string | readonly string[],
	fn: string | readonly string[],
	handler: CoverageHandler
): void {
	register(dll, fn, { argc: 0, cdecl: true, handler });
}

// export with the same arguments as another one (a wrapper or an ordinal alias)
export function defForward(dll: string, fn: string, toDll: string, toFn: string): void {
	register(dll, fn, { argc: 0, cdecl: false, handler: (c) => c.tailCall(toDll, toFn) });
}

// stdcall export that only returns a constant
export function defConst(
	dll: string | readonly string[],
	fn: string | readonly string[],
	argc: number,
	value: number,
	lastError?: number
): void {
	register(dll, fn, {
		argc,
		cdecl: false,
		handler: (c) => {
			if (lastError !== undefined) c.mem.setLastError(lastError);
			c.ret(value);
		},
	});
}

function register(dll: string | readonly string[], fn: string | readonly string[], entry: CoverageEntry): void {
	const dlls = typeof dll === 'string' ? [dll] : dll;
	const fns = typeof fn === 'string' ? [fn] : fn;
	for (const f of fns) {
		let byDll = TABLE.get(f);
		if (!byDll) TABLE.set(f, (byDll = new Map()));
		for (const d of dlls) byDll.set(d, entry);
	}
}

let coverageEnabled = true;

// apiCoverage.test.mjs turns the table off to see which handler would take a name without it
export function setCoverageEnabled(on: boolean): void {
	coverageEnabled = on;
}

export function lookupCoverage(dll: string, fn: string): CoverageEntry | undefined {
	if (!coverageEnabled) return undefined;
	const byDll = TABLE.get(fn);
	if (byDll === undefined) return undefined;
	return byDll.get(dll);
}

export function listCoverage(): Array<{ dll: string; fn: string; argc: number; cdecl: boolean }> {
	const out: Array<{ dll: string; fn: string; argc: number; cdecl: boolean }> = [];
	for (const [fn, byDll] of TABLE) {
		for (const [dll, e] of byDll) out.push({ dll, fn, argc: e.argc, cdecl: e.cdecl });
	}
	return out;
}

export async function runCoverage(
	entry: CoverageEntry,
	host: CoverageHost,
	cpu: X86Cpu,
	dll: string,
	fn: string
): Promise<void> {
	const call = new CoverageCall(host, cpu, dll, fn, entry.argc, entry.cdecl);
	await entry.handler(call);
	if (!call.returned) call.ret(0);
}

const FILETIME_UNIX_EPOCH = 116444736000000000n;

export class CoverageCall {
	readonly host: CoverageHost;
	readonly cpu: X86Cpu;
	readonly dll: string;
	readonly fn: string;
	readonly mem: GuestMemory;
	// true for the W member of an A/W export pair
	readonly wide: boolean;
	returned = false;
	private readonly argc: number;
	private readonly cdecl: boolean;

	constructor(host: CoverageHost, cpu: X86Cpu, dll: string, fn: string, argc: number, cdecl: boolean) {
		this.host = host;
		this.cpu = cpu;
		this.dll = dll;
		this.fn = fn;
		this.mem = host.mem;
		this.argc = argc;
		this.cdecl = cdecl;
		this.wide = fn.endsWith('W');
	}

	get x64(): boolean {
		return this.host.isX64Cpu(this.cpu);
	}

	// argument i as an unsigned 32-bit value (pointer-sized on x86)
	arg(i: number): number {
		const x = this.cpu as unknown as { isX64?: boolean; readArg?: (i: number) => number };
		if (x.isX64 && x.readArg) return x.readArg(i) >>> 0;
		return this.mem.readU32((this.cpu.esp + 4 + i * 4) >>> 0) >>> 0;
	}

	argI(i: number): number {
		return this.arg(i) | 0;
	}

	// 64-bit argument passed in two x86 stack slots starting at slot i
	arg64(i: number): bigint {
		const x = this.cpu as unknown as { isX64?: boolean; readArg64?: (i: number) => bigint };
		if (x.isX64 && x.readArg64) return x.readArg64(i);
		return (BigInt(this.arg(i + 1)) << 32n) | BigInt(this.arg(i));
	}

	ret(value: number): void {
		if (this.returned) return;
		this.returned = true;
		const x = this.cpu as unknown as { isX64?: boolean; returnX64?: (v: number | bigint) => void };
		if (x.isX64 && x.returnX64) {
			x.returnX64(value >>> 0);
			return;
		}
		const retAddr = this.mem.readU32(this.cpu.esp);
		this.cpu.esp = (this.cpu.esp + 4 + (this.cdecl ? 0 : this.argc * 4)) >>> 0;
		this.cpu.eax = value >>> 0;
		this.cpu.eip = retAddr;
	}

	// 64-bit return in EDX:EAX (RAX on x64)
	ret64(value: bigint): void {
		if (this.returned) return;
		const v = value & 0xffff_ffff_ffff_ffffn;
		const x = this.cpu as unknown as { isX64?: boolean; returnX64?: (v: number | bigint) => void };
		if (x.isX64 && x.returnX64) {
			this.returned = true;
			x.returnX64(v);
			return;
		}
		this.cpu.edx = Number(v >> 32n) >>> 0;
		this.ret(Number(v & 0xffff_ffffn));
	}

	// failure: SetLastError(err) and return value (FALSE by default)
	fail(err: number, value = 0): void {
		this.mem.setLastError(err);
		this.ret(value);
	}

	ok(value = 1): void {
		this.ret(value);
	}

	str(addr: number, wide = this.wide, max = 4096): string {
		if (addr === 0) return '';
		return wide ? this.mem.readWString(addr, max) : this.mem.readCString(addr, max);
	}

	argStr(i: number, wide = this.wide): string {
		return this.str(this.arg(i), wide);
	}

	// writes text plus NUL into a buffer of maxChars characters; returns chars written without the NUL
	putStr(addr: number, text: string, maxChars: number, wide = this.wide): number {
		if (addr === 0 || maxChars <= 0) return 0;
		const t = text.length >= maxChars ? text.slice(0, maxChars - 1) : text;
		if (wide) this.mem.writeWString(addr, t, maxChars);
		else this.mem.writeCString(addr, t, maxChars);
		return t.length;
	}

	// GetXxx(buf, size) convention: returns length without NUL on success, the
	// required size with NUL when the buffer is too small
	retBufStr(addr: number, maxChars: number, text: string, wide = this.wide): void {
		if (addr === 0 || maxChars <= text.length) {
			this.ret(text.length + 1);
			return;
		}
		this.putStr(addr, text, maxChars, wide);
		this.ret(text.length);
	}

	allocStr(text: string, wide = this.wide): number {
		const bytes = (text.length + 1) * (wide ? 2 : 1);
		const p = this.mem.heapAlloc(bytes, true);
		if (wide) this.mem.writeWString(p, text, text.length + 1);
		else this.mem.writeCString(p, text, text.length + 1);
		return p;
	}

	// calls another HLE export with x86 stack arguments and returns EAX. The
	// forwarded handler pops its own frame; ESP and EIP are restored afterwards.
	async callHle(dll: string, fn: string, args: readonly number[]): Promise<number> {
		const cpu = this.cpu;
		const savedEsp = cpu.esp >>> 0;
		const savedEip = cpu.eip >>> 0;
		const frame = (savedEsp - 0x40 - (args.length + 1) * 4) >>> 0;
		this.mem.writeU32(frame, savedEip);
		for (let i = 0; i < args.length; i++) this.mem.writeU32(frame + 4 + i * 4, args[i] >>> 0);
		cpu.esp = frame;
		const thunk = this.host.imports.register(dll, fn).thunkAddr;
		try {
			if (!this.host.tryDispatchSync(cpu, thunk)) await this.host.dispatch(cpu, thunk);
		} finally {
			cpu.esp = savedEsp;
			cpu.eip = savedEip;
		}
		return cpu.eax >>> 0;
	}

	// hands the untouched frame to another export with the same arguments. The
	// target pops its own frame and may yield (GetMessage, modal loops) by leaving
	// EIP on this thunk, in which case the call is simply re-entered later.
	async tailCall(dll: string, fn: string): Promise<void> {
		this.returned = true;
		const thunk = this.host.imports.register(dll, fn).thunkAddr;
		if (!this.host.tryDispatchSync(this.cpu, thunk)) await this.host.dispatch(this.cpu, thunk);
	}

	// a scratch guest buffer, freed by the caller with mem.heapFree
	scratch(bytes: number): number {
		return this.mem.heapAlloc(Math.max(4, bytes), true);
	}

	winToPosix(path: string): string {
		return this.host.kernel.objectManager.windowsToPosix(path);
	}

	// full Windows path for a possibly relative one, against the current directory
	fullPath(path: string): string {
		let p = path.replace(/\//g, '\\');
		if (/^[a-zA-Z]:\\/.test(p) || p.startsWith('\\\\')) return normalizeDots(p);
		const cwd = this.host.currentDir || 'C:\\';
		if (/^[a-zA-Z]:$/.test(p)) return `${p}\\`;
		if (/^[a-zA-Z]:[^\\]/.test(p)) p = `${p.slice(0, 2)}\\${p.slice(2)}`;
		else if (p.startsWith('\\')) p = `${cwd.slice(0, 2)}${p}`;
		else p = `${cwd.replace(/\\$/, '')}\\${p}`;
		return normalizeDots(p);
	}

	async exists(winPath: string): Promise<boolean> {
		try {
			return await this.host.kernel.fs.exists(this.winToPosix(winPath));
		} catch {
			return false;
		}
	}

	writeFileTime(addr: number, ms: number): void {
		if (addr === 0) return;
		const ft = BigInt(Math.floor(ms)) * 10000n + FILETIME_UNIX_EPOCH;
		this.mem.writeU32(addr, Number(ft & 0xffff_ffffn) >>> 0);
		this.mem.writeU32(addr + 4, Number(ft >> 32n) >>> 0);
	}

	readFileTime(addr: number): bigint {
		return (BigInt(this.mem.readU32(addr + 4)) << 32n) | BigInt(this.mem.readU32(addr));
	}
}

export function fileTimeToMs(ft: bigint): number {
	return Number((ft - FILETIME_UNIX_EPOCH) / 10000n);
}

export function msToFileTime(ms: number): bigint {
	return BigInt(Math.floor(ms)) * 10000n + FILETIME_UNIX_EPOCH;
}

function normalizeDots(p: string): string {
	const unc = p.startsWith('\\\\');
	const parts = p.split('\\');
	const out: string[] = [];
	for (let i = 0; i < parts.length; i++) {
		const s = parts[i];
		if (i === 0) {
			out.push(s);
			continue;
		}
		if (s === '' && !(unc && i < 2) && i !== parts.length - 1) continue;
		if (s === '.') continue;
		if (s === '..') {
			if (out.length > 1) out.pop();
			continue;
		}
		out.push(s);
	}
	let r = out.join('\\');
	if (/^[a-zA-Z]:$/.test(r)) r += '\\';
	return r;
}
