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
	readonly moduleLookup?: { findModule?: (name: string) => number | { loadBase?: number } | undefined };
	readonly compatProfile: string;
	readonly pid: number;
	readonly screenWidth: number;
	readonly screenHeight: number;
	currentDir: string;
	// user32 state read by coverageUser32.ts
	readonly messageQueue: Array<{ hwnd: number; message: number; wParam: number; lParam: number; time: number }>;
	readonly keyState: Uint8Array;
	readonly accelTables: Map<number, Array<{ fVirt: number; key: number; cmd: number }>>;
	readonly clipboardFormats: Map<string, number>;
	readonly windowProps: Map<number, Map<string, number>>;
	captureHwnd: number;
	focusHwnd: number;
	activeHwnd: number;
	cursorX: number;
	cursorY: number;
	currentCursor: number;
	// gdi32 state read by coverageGdi32.ts
	readonly gdi: CoverageGdi;
	readonly brushOrgs: Map<number, { x: number; y: number }>;
	dispatch(cpu: X86Cpu, thunkAddr: number): Promise<void>;
	tryDispatchSync(cpu: X86Cpu, thunkAddr: number): boolean;
	isX64Cpu(cpu: X86Cpu): boolean;
	unresolvedImport(cpu: X86Cpu, dll: string, fn: string, cdecl?: boolean): void;
}

export interface CoverageGdi {
	getDc(hdc: number):
		| {
				hdc: number;
				hwnd: number;
				curX: number;
				curY: number;
				clipRect: { left: number; top: number; right: number; bottom: number } | null;
		  }
		| undefined;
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
	// a forward only re-dispatches the untouched frame, so it is safe on x64 too
	forward?: boolean;
	// the handler reads arguments with arg()/arg64() and returns with ret()/ret64()
	// or sets the registers itself, so it also runs for x64 callers
	x64?: boolean;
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

// stdcall export whose handler is also valid for x64 callers (x64 unwind data,
// pure argument and memory work); argc only matters on x86
export function defBoth(
	dll: string | readonly string[],
	fn: string | readonly string[],
	argc: number,
	handler: CoverageHandler
): void {
	register(dll, fn, { argc, cdecl: false, handler, x64: true });
}

// cdecl export whose handler is also valid for x64 callers
export function defCdeclBoth(
	dll: string | readonly string[],
	fn: string | readonly string[],
	handler: CoverageHandler
): void {
	register(dll, fn, { argc: 0, cdecl: true, handler, x64: true });
}

// export with the same arguments as another one (a wrapper or an ordinal alias)
export function defForward(dll: string, fn: string, toDll: string, toFn: string): void {
	register(dll, fn, { argc: 0, cdecl: false, forward: true, handler: (c) => c.tailCall(toDll, toFn) });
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
	const slash = Math.max(dll.lastIndexOf('\\'), dll.lastIndexOf('/'));
	const base = slash >= 0 ? dll.slice(slash + 1) : dll;
	const hit = TABLE.get(fn)?.get(dll) ?? (base !== dll ? TABLE.get(fn)?.get(base) : undefined);
	if (hit !== undefined || !(base === 'msvcrt.dll' || base.startsWith('ucrtbase'))) return hit;
	// api-ms-win-crt-* resolve to msvcrt.dll and share its dispatcher with ucrtbase; the
	// private set's _o_<name> exports are the plain functions, and the UCRT-only ones
	// (__stdio_common_*, _seh_filter_*) are registered under ucrtbase.dll
	const m = TABLE.get(fn.startsWith('_o_') ? fn.slice(3) : fn);
	return m?.get('ucrtbase.dll') ?? m?.get('msvcrt.dll');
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
	// the handlers build x86 stack frames for the exports they call (callHle); an
	// x64 caller keeps the behaviour it had before this table existed
	if (!entry.forward && !entry.x64 && host.isX64Cpu(cpu)) {
		host.unresolvedImport(cpu, dll, fn, entry.cdecl);
		return;
	}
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

	// runs a guest stdcall callback; HLE calls it makes are dispatched as usual
	callGuest(addr: number, args: readonly number[], cdecl = false): Promise<number> {
		const onThunk = async (thunk: number): Promise<void> => {
			if (!this.host.tryDispatchSync(this.cpu, thunk)) await this.host.dispatch(this.cpu, thunk);
		};
		return cdecl
			? this.cpu.callGuestCdeclAsync(addr, [...args], onThunk)
			: this.cpu.callGuestStdcallAsync(addr, [...args], onThunk);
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

// ---------------------------------------------------------------------------
// COM objects implemented here: a vtable of HLE thunks (module vibe-com.dll)
// over a guest object [vtable, refcount]. State lives on the JS side by address.

const E_NOINTERFACE = 0x8000_4002;
const E_POINTER = 0x8000_4003;
export const IID_IUNKNOWN = '{00000000-0000-0000-C000-000000000046}';

export function readGuid(mem: GuestMemory, p: number): string {
	const h = (v: number, n: number): string => v.toString(16).toUpperCase().padStart(n, '0');
	const b = (i: number): string => h(mem.readU8(p + i), 2);
	return `{${h(mem.readU32(p), 8)}-${h(mem.readU16(p + 4), 4)}-${h(mem.readU16(p + 6), 4)}-${b(8)}${b(9)}-${b(10)}${b(11)}${b(12)}${b(13)}${b(14)}${b(15)}}`;
}

export function writeGuid(mem: GuestMemory, p: number, guid: string): boolean {
	const m = /^\{?([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\}?$/i.exec(guid.trim());
	if (!m) return false;
	mem.writeU32(p, parseInt(m[1], 16) >>> 0);
	mem.writeU16(p + 4, parseInt(m[2], 16));
	mem.writeU16(p + 6, parseInt(m[3], 16));
	const tail = m[4] + m[5];
	for (let i = 0; i < 8; i++) mem.writeU8(p + 8 + i, parseInt(tail.slice(i * 2, i * 2 + 2), 16));
	return true;
}

export interface ComMethod<S> {
	name: string;
	// stack arguments after `this`
	argc: number;
	fn: (c: CoverageCall, self: number, state: S) => void | Promise<void>;
}

export class ComClass<S> {
	readonly name: string;
	private readonly iids: Set<string>;
	private readonly methods: ComMethod<S>[];
	// one vtable per guest address space: a page can run several HLE processes, each with its
	// own GuestMemory, and a vtable address from one points at unrelated bytes in another
	private readonly vtables = new WeakMap<GuestMemory, number>();
	private readonly states = new Map<number, S>();
	onFinalRelease: ((c: CoverageCall, self: number, state: S) => void | Promise<void>) | null = null;
	// extra QueryInterface answers (another object for a second interface)
	onQueryInterface: ((c: CoverageCall, self: number, state: S, iid: string) => number) | null = null;

	constructor(name: string, iids: readonly string[], methods: ComMethod<S>[]) {
		this.name = name;
		this.iids = new Set([IID_IUNKNOWN, ...iids.map((s) => s.toUpperCase())]);
		this.methods = methods;
		const dll = 'vibe-com.dll';
		def(dll, `${name}::QueryInterface`, 3, (c) => {
			const [self, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
			if (ppv === 0) return c.ret(E_POINTER);
			const iid = riid !== 0 ? readGuid(c.mem, riid) : '';
			let out = this.iids.has(iid) ? self : 0;
			const st = this.states.get(self);
			if (out === 0 && this.onQueryInterface && st !== undefined) out = this.onQueryInterface(c, self, st, iid);
			c.mem.writeU32(ppv, out);
			if (out === 0) return c.ret(E_NOINTERFACE);
			if (out === self) c.mem.writeU32(self + 4, c.mem.readU32(self + 4) + 1);
			c.ret(0);
		});
		def(dll, `${name}::AddRef`, 1, (c) => {
			const self = c.arg(0);
			const n = c.mem.readU32(self + 4) + 1;
			c.mem.writeU32(self + 4, n);
			c.ret(n);
		});
		def(dll, `${name}::Release`, 1, async (c) => {
			const self = c.arg(0);
			const n = Math.max(0, c.mem.readU32(self + 4) - 1);
			c.mem.writeU32(self + 4, n);
			if (n === 0) {
				const st = this.states.get(self);
				if (st !== undefined && this.onFinalRelease) await this.onFinalRelease(c, self, st);
				this.states.delete(self);
				c.mem.writeU32(self, 0);
			}
			c.ret(n);
		});
		for (const m of methods) {
			def(dll, `${name}::${m.name}`, m.argc + 1, async (c) => {
				const self = c.arg(0);
				const st = this.states.get(self);
				if (st === undefined) return c.ret(0x8000_ffff); // E_UNEXPECTED: released object
				await m.fn(c, self, st);
			});
		}
	}

	create(c: CoverageCall, state: S): number {
		let vtable = this.vtables.get(c.mem) ?? 0;
		if (vtable === 0) {
			const names = ['QueryInterface', 'AddRef', 'Release', ...this.methods.map((m) => m.name)];
			vtable = c.mem.heapAlloc(names.length * 4, true);
			names.forEach((n, i) =>
				c.mem.writeU32(
					vtable + i * 4,
					c.host.imports.register('vibe-com.dll', `${this.name}::${n}`).thunkAddr
				)
			);
			this.vtables.set(c.mem, vtable);
		}
		const obj = c.mem.heapAlloc(16, true);
		c.mem.writeU32(obj, vtable);
		c.mem.writeU32(obj + 4, 1);
		this.states.set(obj, state);
		return obj;
	}

	stateOf(obj: number): S | undefined {
		return this.states.get(obj);
	}
}

// calls method `slot` of a guest COM interface pointer
export function callComMethod(c: CoverageCall, obj: number, slot: number, args: readonly number[]): Promise<number> {
	const vtbl = c.mem.readU32(obj);
	return c.callGuest(c.mem.readU32(vtbl + slot * 4), [obj, ...args]);
}
