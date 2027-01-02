// Winsock for Windows NT guests that have no network stack: no tcpip.sys, no NetBT, no NIC
// driver. The guest's own ws2_32.dll exports (every Winsock caller on NT 4.0 passes through them:
// wsock32.dll forwards its Winsock 1.1 functions there, and ws2_32 is the layer above msafd.dll
// and afd.sys) are redirected to host code through the guest HRT trap (guestKernelHle.ts). The host
// code is the Winsock engine of the Win32 HRT (src/nt/x86hle/winNet.ts), one instance per guest
// process, whose sockets are Wisp streams (wispStream.ts). TCP port 80 and the proxy address
// 10.0.2.2:8080 go to the host HTTP endpoint instead (guestHttpProxy.ts), which fetches over HTTPS,
// so Internet Explorer 2.0 loads modern sites over plain HTTP/1.0.
//
// ws2_32 is a user-mode DLL whose code pages are shared by every process that maps it, so a trap
// written into the physical page serves all of them; the handler tells processes apart by the
// TEB (ClientId) and keeps a socket table per process. Traps are installed from the module list in
// the PEB of whatever process runs at CPL 3 when the VM polls, and from inside the guest's own
// GetCommandLine (C runtime startup, before WinMain), GetMessage and PeekMessage calls, which also
// page in export entries that are not present yet.
//
// The guest never blocks inside host code. A call that has to wait (a blocking recv, connect or
// select) makes the guest thread call its own kernel32!Sleep and return to the trapped entry, so the
// guest scheduler runs other threads and the call runs again with the same arguments until it can
// finish. The same "inject a call that returns to the trap" step delivers WSAAsyncSelect and
// WSAAsyncGetHostByName results: the thread calls user32!PostMessageA with the reply, and a thread
// that waits in GetMessage while it has asynchronous sockets peeks and waits in short
// MsgWaitForMultipleObjects slices instead of blocking in the kernel, so a reply that arrives later
// still reaches its window. The engine's heap (hostent, inet_ntoa buffers) is 64 KiB that the
// process allocates with its own VirtualAlloc on first use.

import type { Cpu16 } from './cpu16';
import type { GuestHleCallContext, GuestHleHostMemory, GuestHleResult, GuestHleTrap, GuestHleTrapSpec, GuestTrapManager } from './guestKernelHle';
import { GuestAddressSpace, IMAGE_SCN_MEM_EXECUTE, sectionForRva, walkLoadedModuleList, type GuestModule, type GuestPagingState } from './guestPe';
import { openGuestHttpStream } from './guestHttpProxy';
import { CpuException } from './pmode';
import type { RetroFetcher } from './retroProxy';
import { X64Fault } from './x64';
import { Win32NetEngine, type WinNetTransport } from '../nt/x86hle/winNet';
import type { X86Cpu } from '../nt/x86hle/cpu';
import type { GuestMemory } from '../nt/x86hle/memory';
import { WispMux, createLoopbackPair, type WinNetStream, type WinNetStreamKind } from '../nt/x86hle/wispStream';

const TRAP_BYTES = 3;
const REG_EAX = 0;
const REG_ESP = 4;

// TEB and PEB fields (x86, NT 4.0 to XP)
const TEB_PID = 0x20;
const TEB_TID = 0x24;
const TEB_PEB = 0x30;
const TEB_LAST_ERROR = 0x34;
const PEB_LDR = 0x0c;
const LDR_LOAD_ORDER = 0x0c;

const SOCKET_ERROR = 0xffffffff;
const WSAEALREADY = 10037;
const WSAENOBUFS = 10055;
const WSAHOST_NOT_FOUND = 11001;
const WSASYSNOTREADY = 10091;
const PM_NOREMOVE = 0;
const QS_ALLINPUT = 0xff;
const WAIT_OBJECT_0 = 0;
const MEM_COMMIT_RESERVE = 0x3000;
const PAGE_READWRITE = 4;

const ARENA_SIZE = 0x10000;
// how long a parked blocking call sleeps before it runs again, and one GetMessage wait slice
const PARK_MS = 10;
const WAIT_SLICE_MS = 20;
// guest instructions between polls while a process still has traps to install, and after
const POLL_PENDING = 1_000_000;
const POLL_ARMED = 20_000_000;
const RESCAN_MS = 2000;
// process samples without an NT module list before the layer gives up on the guest
const GATE_MAX_MISSES = 200;
// DP8390 command register of the ISA NE2000 (ne2000.ts) and its START bit
const NE2000_ISA_CR = 0x300;
const NE2000_CR_STA = 0x02;

// ws2_32.dll exports run by the engine: [name, stdcall argument count]. inet_addr, the byte order
// helpers, __WSAFDIsSet and WSAGetLastError/WSASetLastError (the TEB's last error) stay guest code.
const WS2_ENGINE_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['WSAStartup', 2],
	['WSACleanup', 0],
	['socket', 3],
	['bind', 3],
	['listen', 2],
	['accept', 3],
	['connect', 3],
	['closesocket', 1],
	['shutdown', 2],
	['send', 4],
	['sendto', 6],
	['recv', 4],
	['recvfrom', 6],
	['select', 5],
	['ioctlsocket', 3],
	['setsockopt', 5],
	['getsockopt', 5],
	['getsockname', 3],
	['getpeername', 3],
	['gethostbyname', 1],
	['gethostbyaddr', 3],
	['gethostname', 2],
	['getservbyname', 2],
	['getservbyport', 2],
	['inet_ntoa', 1],
	['WSAAsyncSelect', 4],
	['WSAIsBlocking', 0],
	['WSASetBlockingHook', 1],
	['WSAUnhookBlockingHook', 0],
	['WSACancelBlockingCall', 0],
];

const KERNEL32_START_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['GetCommandLineA', 0],
	['GetCommandLineW', 0],
];

// user32 entries the message delivery hooks: [name, argument count]
const USER32_MESSAGE_EXPORTS: ReadonlyArray<readonly [string, number]> = [
	['GetMessageA', 4],
	['GetMessageW', 4],
	['PeekMessageA', 5],
	['PeekMessageW', 5],
];

type ResumeKind = 'park' | 'alloc' | 'post' | 'peek' | 'wait' | 'pending';

interface PendingCall {
	settled: boolean;
	recorded: { value: number; argc: number } | null;
	mem: CtxMemory;
}

interface Resume {
	kind: ResumeKind;
	pending?: PendingCall;
}

interface ProcFns {
	sleep: number;
	virtualAlloc: number;
	postMessageA: number;
	peekMessageA: number;
	peekMessageW: number;
	msgWait: number;
}

interface GuestProc {
	pid: number;
	peb: number;
	engine: Win32NetEngine;
	fns: ProcFns | null;
	arena: number;
	arenaUsed: number;
	arenaFailed: boolean;
	posts: Array<[number, number, number, number]>;
	resumes: Map<string, Resume>;
	asyncSockets: Set<number>;
	nextAsyncHandle: number;
}

interface ScanState {
	// module base -> export names not installed yet (entry page not present)
	pending: Map<string, Set<string>>;
	done: boolean;
}

export interface GuestWinsockHleOptions {
	enabled?: boolean;
	log?: (msg: string) => void;
	// host fetch for the HTTP endpoint (the page's libcurl/Stomp bridge in the browser)
	httpFetcher?: RetroFetcher;
	// Wisp relay for every other TCP and UDP connection
	wispUrl?: string;
}

function isCpuFault(err: unknown): boolean {
	return err instanceof CpuException || err instanceof X64Fault;
}

function pagingOf(cpu: Cpu16): GuestPagingState {
	return { cr0: cpu.mmu.cr0, cr3: BigInt(cpu.mmu.cr3 >>> 0), cr4: cpu.mmu.cr4, longMode: cpu.mmu.eferLma };
}

function u32(space: GuestAddressSpace, va: number): number {
	const b = space.readBytes(BigInt(va >>> 0), 4);
	return b === null ? -1 : (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
}

// The engine's view of guest memory during one trapped call: reads and writes go through the
// calling thread's MMU. A not-present page is remembered instead of thrown, because the engine is
// async code whose exceptions would turn into rejected promises; the handler rethrows it as the
// restartable page fault once the engine returns. After the synchronous part of a call (a timed out
// select finishing in a microtask) writes are queued and replayed in the thread's next hit.
class CtxMemory {
	ctx: GuestHleCallContext | null = null;
	fault: unknown = null;
	space: GuestAddressSpace | null = null;
	deferred: Array<[number, Uint8Array]> | null = null;

	constructor(private readonly proc: GuestProc) {}

	private guard<T>(fn: (ctx: GuestHleCallContext) => T, fallback: T): T {
		if (this.fault !== null || this.ctx === null) return fallback;
		try {
			return fn(this.ctx);
		} catch (err) {
			if (!isCpuFault(err)) throw err;
			this.fault = err;
			return fallback;
		}
	}

	readBytes(addr: number, len: number): Uint8Array {
		if (this.ctx === null) return this.space?.readBytes(BigInt(addr >>> 0), len) ?? new Uint8Array(len);
		return this.guard((c) => c.readBytes(addr >>> 0, len), new Uint8Array(len));
	}

	writeBytes(addr: number, data: Uint8Array): void {
		if (this.ctx === null) {
			this.deferred?.push([addr >>> 0, data.slice()]);
			return;
		}
		this.guard((c) => c.writeBytes(addr >>> 0, data), undefined);
	}

	readU8(addr: number): number {
		return this.readBytes(addr, 1)[0];
	}

	readU16(addr: number): number {
		const b = this.readBytes(addr, 2);
		return b[0] | (b[1] << 8);
	}

	readU32(addr: number): number {
		const b = this.readBytes(addr, 4);
		return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
	}

	writeU8(addr: number, v: number): void {
		this.writeBytes(addr, Uint8Array.of(v & 0xff));
	}

	writeU16(addr: number, v: number): void {
		this.writeBytes(addr, Uint8Array.of(v & 0xff, (v >>> 8) & 0xff));
	}

	writeU32(addr: number, v: number): void {
		this.writeBytes(addr, Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff));
	}

	zero(addr: number, len: number): void {
		if (len > 0) this.writeBytes(addr, new Uint8Array(len));
	}

	readCString(addr: number, maxLen = 4096): string {
		let s = '';
		for (let i = 0; i < maxLen; i++) {
			const c = this.readU8((addr + i) >>> 0);
			if (c === 0 || this.fault !== null) break;
			s += String.fromCharCode(c);
		}
		return s;
	}

	writeCString(addr: number, text: string, maxBytes?: number): number {
		const len = Math.min(text.length, maxBytes !== undefined ? Math.max(0, maxBytes - 1) : text.length);
		const out = new Uint8Array(len + 1);
		for (let i = 0; i < len; i++) out[i] = text.charCodeAt(i) & 0xff;
		this.writeBytes(addr, out);
		return len;
	}

	readWString(addr: number, maxChars = 4096): string {
		let s = '';
		for (let i = 0; i < maxChars; i++) {
			const c = this.readU16((addr + i * 2) >>> 0);
			if (c === 0 || this.fault !== null) break;
			s += String.fromCharCode(c);
		}
		return s;
	}

	writeWString(addr: number, text: string, maxChars?: number): number {
		const len = Math.min(text.length, maxChars !== undefined ? Math.max(0, maxChars - 1) : text.length);
		const out = new Uint8Array((len + 1) * 2);
		for (let i = 0; i < len; i++) {
			out[i * 2] = text.charCodeAt(i) & 0xff;
			out[i * 2 + 1] = text.charCodeAt(i) >>> 8;
		}
		this.writeBytes(addr, out);
		return len;
	}

	// bump allocation in the process's arena; the engine only keeps a few fixed buffers there
	heapAlloc(size: number, zeroInit = false): number {
		const p = this.proc;
		const start = (p.arenaUsed + 7) & ~7;
		if (p.arena === 0 || start + size > ARENA_SIZE) return 0;
		p.arenaUsed = start + size;
		const addr = (p.arena + start) >>> 0;
		if (zeroInit) this.zero(addr, size);
		return addr;
	}

	heapFree(_addr: number): boolean {
		return true;
	}

	setLastError(err: number): void {
		const c = this.ctx;
		if (c === null) return;
		this.guard((x) => x.writeU32((Number(x.cpu.fsBase()) + TEB_LAST_ERROR) >>> 0, err >>> 0), undefined);
	}
}

export class GuestWinsockHle {
	private enabled: boolean;
	private readonly log: ((msg: string) => void) | null;
	private httpFetcher: RetroFetcher | null;
	private wispUrl: string | null;
	private mux: WispMux | null = null;
	private cpu16: Cpu16 | null = null;
	private since = POLL_PENDING;
	private readonly procs = new Map<number, GuestProc>();
	private readonly scans = new Map<string, ScanState>();
	private readonly mine = new Set<GuestHleTrap>();
	private readonly walked = new Map<string, number>();
	private gate: 'unknown' | 'on' | 'off' = 'unknown';
	private gateMisses = 0;
	private sysFns: ProcFns | null = null;
	private user32Armed = false;
	// set by the engine's yieldThread hook during a call
	private parkRequested = false;
	private curTid = 0;
	private readonly stats = { calls: 0, parks: 0, posts: 0, waits: 0 };

	constructor(
		private readonly traps: GuestTrapManager,
		private readonly host: GuestHleHostMemory,
		options?: GuestWinsockHleOptions,
	) {
		this.enabled = options?.enabled ?? true;
		this.log = options?.log ?? null;
		this.httpFetcher = options?.httpFetcher ?? null;
		this.wispUrl = options?.wispUrl ?? null;
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	setEnabled(on: boolean): void {
		if (on === this.enabled) return;
		this.enabled = on;
		if (!on) this.dropTraps();
	}

	setNetwork(options: { httpFetcher?: RetroFetcher; wispUrl?: string }): void {
		if (options.httpFetcher) this.httpFetcher = options.httpFetcher;
		if (options.wispUrl && options.wispUrl !== this.wispUrl) {
			this.wispUrl = options.wispUrl;
			this.mux = null;
		}
	}

	// RAM was replaced (snapshot restore or reset): every trap and socket is gone
	reset(): void {
		this.procs.clear();
		this.scans.clear();
		this.walked.clear();
		this.gate = 'unknown';
		this.gateMisses = 0;
		this.sysFns = null;
		this.mine.clear();
		this.user32Armed = false;
		this.since = POLL_PENDING;
	}

	// removes every Winsock and message trap and forgets the processes (AP workers that cannot
	// dispatch traps started running guest code)
	dropTraps(): void {
		if (this.mine.size === 0 && this.procs.size === 0) return;
		const mine = this.mine;
		this.traps.removeTraps((t) => mine.has(t));
		this.reset();
	}

	summary(): string {
		const active = [...this.mine].filter((t) => t.active).length;
		return `winsock traps=${active} procs=${this.procs.size} calls=${this.stats.calls} parks=${this.stats.parks} posts=${this.stats.posts} waits=${this.stats.waits}`;
	}

	// ---------------------------------------------------------------------------------------------
	// discovery

	poll(cpu: Cpu16, executed: number, allowed: boolean): void {
		if (!this.enabled) return;
		this.cpu16 = cpu;
		if (!allowed) return;
		this.since += executed;
		const pending = !this.user32Armed || [...this.scans.values()].some((s) => !s.done);
		if (this.since < (pending ? POLL_PENDING : POLL_ARMED)) return;
		if (cpu.cpl !== 3 || cpu.isLongMode64() || ((cpu.mmu.cr0 & 0x80000001) >>> 0) !== 0x80000001) return;
		this.since = 0;
		const space = new GuestAddressSpace(this.host, pagingOf(cpu), 4);
		const teb = cpu.segCache[4].base >>> 0;
		const pid = u32(space, teb + TEB_PID);
		const peb = u32(space, teb + TEB_PEB);
		if (pid <= 0 || peb <= 0) return;
		this.scanProcess(space, pid, peb, null);
	}

	private scanKey(pid: number, peb: number): string {
		return `${pid}:${peb}`;
	}

	// Only guests without a network stack of their own: NT 4.0 (kernel32 image version 4 next to ntdll)
	// whose NE2000 was never started by a driver. A guest with tcpip.sys and the NE2000 driver
	// keeps its own Winsock, which reaches the relay through the NIC (wispNet.ts).
	private decideGate(space: GuestAddressSpace, mods: GuestModule[]): void {
		if (this.gate !== 'unknown') return;
		const k32 = mods.find((m) => m.name === 'kernel32.dll');
		if (k32 === undefined || !mods.some((m) => m.name === 'ntdll.dll')) {
			// Windows 9x keeps no NT loader list behind fs:[0x30]; stop walking after a while
			if (++this.gateMisses >= GATE_MAX_MISSES) this.gate = 'off';
			return;
		}
		const lfanew = u32(space, Number(k32.base) + 0x3c);
		const verBytes = lfanew > 0 ? space.readBytes(k32.base + BigInt(lfanew + 24 + 40), 2) : null;
		if (verBytes === null) return;
		const osMajor = verBytes[0] | (verBytes[1] << 8);
		const cr = this.host.in8 ? this.host.in8(NE2000_ISA_CR) & 0xff : 0xff;
		const nicStarted = cr !== 0xff && (cr & NE2000_CR_STA) !== 0;
		this.gate = osMajor === 4 && !nicStarted ? 'on' : 'off';
		this.log?.(`guest winsock: ${this.gate} (kernel32 OS version ${osMajor}, NE2000 ${nicStarted ? 'started' : 'idle'})`);
	}

	// installs the ws2_32 and user32 traps this process maps; with a call context, a pending
	// export entry is touched so the guest pages it in and the trap goes in on the next hit
	private scanProcess(space: GuestAddressSpace, pid: number, peb: number, ctx: GuestHleCallContext | null): void {
		if (this.gate === 'off') return;
		const key = this.scanKey(pid, peb);
		let scan = this.scans.get(key);
		if (scan?.done) {
			if (ctx === null) this.revalidate(space);
			return;
		}
		// a process without ws2_32 is walked again at most every RESCAN_MS: GetMessage runs often
		const now = Date.now();
		if (scan === undefined && this.user32Armed && now - (this.walked.get(key) ?? -Infinity) < RESCAN_MS) return;
		this.walked.set(key, now);
		if (this.walked.size > 512) this.walked.clear();
		const ldr = u32(space, peb + PEB_LDR);
		if (ldr <= 0) return;
		const mods = walkLoadedModuleList(space, BigInt(ldr + LDR_LOAD_ORDER));
		this.decideGate(space, mods);
		if (this.gate !== 'on') return;
		if (this.sysFns === null) this.fnsFrom(mods, null);
		const ws2 = mods.find((m) => m.name === 'ws2_32.dll');
		const user32 = mods.find((m) => m.name === 'user32.dll');
		const kernel32 = mods.find((m) => m.name === 'kernel32.dll');
		if (user32 && kernel32 && (!this.user32Armed || scan)) {
			const left = this.installAll(space, user32, USER32_MESSAGE_EXPORTS, (name, argc) => this.messageSpec(name, argc), ctx);
			const leftK = this.installAll(space, kernel32, KERNEL32_START_EXPORTS, (name) => this.startSpec(name), ctx);
			if (left.size === 0 && leftK.size === 0) this.user32Armed = true;
		}
		if (!ws2) return;
		if (!scan) {
			scan = { pending: new Map([[ws2.base.toString(16), new Set(WS2_ENGINE_EXPORTS.map((e) => e[0]).concat(['WSAAsyncGetHostByName', 'WSACancelAsyncRequest']))]]), done: false };
			this.scans.set(key, scan);
			this.log?.(`guest winsock: pid ${pid} maps ws2_32.dll at 0x${ws2.base.toString(16)}`);
		}
		const wanted = scan.pending.get(ws2.base.toString(16)) ?? new Set<string>();
		const specs: Array<readonly [string, number]> = [
			...WS2_ENGINE_EXPORTS.filter((e) => wanted.has(e[0])),
			...(wanted.has('WSAAsyncGetHostByName') ? [['WSAAsyncGetHostByName', 5] as const] : []),
			...(wanted.has('WSACancelAsyncRequest') ? [['WSACancelAsyncRequest', 1] as const] : []),
		];
		const left = this.installAll(space, ws2, specs, (name, argc) => this.winsockSpec(name, argc), ctx);
		scan.pending.set(ws2.base.toString(16), left);
		if (left.size === 0) {
			scan.done = true;
			this.log?.(`guest winsock: ws2_32.dll trapped for pid ${pid} (${this.mine.size} traps)`);
		}
	}

	// returns the names still pending
	private installAll(
		space: GuestAddressSpace,
		mod: GuestModule,
		names: ReadonlyArray<readonly [string, number]>,
		specFor: (name: string, argc: number) => GuestHleTrapSpec,
		ctx: GuestHleCallContext | null,
	): Set<string> {
		const left = new Set<string>();
		for (const [name, argc] of names) {
			const exp = mod.image.exports.get(name);
			if (exp === undefined || exp.forwarder) continue;
			const sec = sectionForRva(mod.image, exp.rva);
			if (sec === null || (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) === 0) continue;
			const va = mod.base + BigInt(exp.rva);
			const pa = space.translate(va);
			if (pa < 0 || space.translate(va + BigInt(TRAP_BYTES - 1)) < 0) {
				left.add(name);
				if (ctx !== null) {
					// a read fault here is restartable: the guest pages the entry in and the
					// trapped call that touched it runs again
					ctx.readBytes(Number(va), TRAP_BYTES);
				}
				continue;
			}
			const existing = this.traps.findByPhys(pa);
			if (existing !== null) {
				this.mine.add(existing);
				continue;
			}
			const trap = this.traps.installTrap(space, va, { ...specFor(name, argc), name: `${mod.name}!${name}` });
			if (trap !== null) this.mine.add(trap);
		}
		return left;
	}

	// a code page that was discarded and read back loses its trap; re-arm through this process
	private revalidate(space: GuestAddressSpace): void {
		const mine = this.mine;
		this.traps.revalidate(
			() => space,
			(t) => mine.has(t) && space.paging.cr3 === t.cr3 && space.translate(t.va) >= 0,
		);
	}

	private winsockSpec(name: string, argc: number): GuestHleTrapSpec {
		return {
			name,
			convention: 'stdcall',
			argCount: argc,
			signatures: [''],
			userMode: true,
			processImage: true,
			handler: (ctx) => this.onWinsock(ctx, name),
		};
	}

	// GetCommandLineA/W are "mov eax,[global]; ret": the C runtime startup calls one of them before
	// WinMain, after the loader mapped every static import, so a program that links wsock32 gets its
	// ws2_32 traps before its first Winsock call
	private startSpec(name: string): GuestHleTrapSpec {
		return {
			name,
			convention: 'stdcall',
			argCount: 0,
			signatures: ['a1????????c3'],
			prepare: (b) => ({ global: (b[1] | (b[2] << 8) | (b[3] << 16) | (b[4] << 24)) >>> 0 }),
			userMode: true,
			processImage: true,
			handler: (ctx) => {
				const value = ctx.readU32(Number(ctx.trap.data.global));
				const id = this.identify(ctx);
				if (id !== null && this.cpu16 !== null) {
					const space = new GuestAddressSpace(this.host, pagingOf(this.cpu16), 4);
					if (u32(space, Number(ctx.cpu.fsBase()) + TEB_PID) === id.pid) this.scanProcess(space, id.pid, id.peb, ctx);
				}
				ctx.ret(value);
				return 'return';
			},
		};
	}

	private messageSpec(name: string, argc: number): GuestHleTrapSpec {
		return {
			name,
			convention: 'stdcall',
			argCount: argc,
			signatures: [''],
			userMode: true,
			mayDecline: true,
			processImage: true,
			handler: (ctx) => this.onMessage(ctx, name),
		};
	}

	// ---------------------------------------------------------------------------------------------
	// processes

	private transport(): WinNetTransport {
		return {
			fetch: async (url, init) => {
				const f = this.httpFetcher;
				if (f === null) throw new Error('no host fetch');
				const r = await f({ method: init?.method ?? 'GET', url, headers: init?.headers ?? {}, body: init?.body });
				return { status: r.status, statusText: r.statusText, headers: r.headers, body: r.body };
			},
			openStream: (host, port, kind) => this.openStream(host, port, kind),
		};
	}

	private openStream(host: string, port: number, kind: WinNetStreamKind): WinNetStream {
		if (kind === 'tcp' && this.httpFetcher !== null && (port === 80 || (host === '10.0.2.2' && port === 8080))) {
			return openGuestHttpStream(host, port, this.httpFetcher);
		}
		if (this.mux === null && this.wispUrl !== null && typeof WebSocket === 'function') {
			this.mux = new WispMux(undefined, this.wispUrl, undefined, { vlan: false });
		}
		if (this.mux !== null) return this.mux.openStream(host, port, kind);
		// no relay in this context: the connection opens and closes at once
		const [guest, server] = createLoopbackPair('10.0.2.15', 1024, host, port);
		server.close();
		return guest;
	}

	private procFor(pid: number, peb: number): GuestProc {
		let p = this.procs.get(pid);
		if (p !== undefined && p.peb === peb) return p;
		const engine = new Win32NetEngine(this.transport());
		p = {
			pid,
			peb,
			engine,
			fns: null,
			arena: 0,
			arenaUsed: 0,
			arenaFailed: false,
			posts: [],
			resumes: new Map(),
			asyncSockets: new Set(),
			nextAsyncHandle: 0x1000,
		};
		const proc = p;
		engine.setHostHooks({
			postMessage: (hwnd, msg, wParam, lParam) => {
				proc.posts.push([hwnd >>> 0, msg >>> 0, wParam >>> 0, lParam >>> 0]);
			},
			yieldThread: () => {
				this.parkRequested = true;
				return true;
			},
			threadId: () => this.curTid,
			now: () => Date.now(),
		});
		this.procs.set(pid, p);
		return p;
	}

	// kernel32 and user32 entry points of the calling process, from its PEB module list
	private resolveFns(ctx: GuestHleCallContext, proc: GuestProc): ProcFns | null {
		if (proc.fns !== null) return proc.fns;
		// kernel32 and user32 sit at the same base in every NT 4.0 process
		if (this.sysFns !== null) {
			proc.fns = this.sysFns;
			return proc.fns;
		}
		const cpu = this.cpu16;
		if (cpu === null) return null;
		const space = new GuestAddressSpace(this.host, pagingOf(cpu), 4);
		const teb = Number(ctx.cpu.fsBase()) >>> 0;
		// the CPU the poll saw must be the one in this process
		if (u32(space, teb + TEB_PID) !== proc.pid) return null;
		const ldr = u32(space, proc.peb + PEB_LDR);
		if (ldr <= 0) return null;
		const mods = walkLoadedModuleList(space, BigInt(ldr + LDR_LOAD_ORDER));
		return this.fnsFrom(mods, proc);
	}

	// The entry points from one process's module list; cached for every process once kernel32 and
	// user32 are both there. The early PEB walk of a starting process can come back empty (loader
	// data not paged in), so the cache from any earlier scan is what most calls use.
	private fnsFrom(mods: GuestModule[], proc: GuestProc | null): ProcFns | null {
		const at = (mod: string, name: string): number => {
			const m = mods.find((x) => x.name === mod);
			const e = m?.image.exports.get(name);
			return m !== undefined && e !== undefined && !e.forwarder ? Number(m.base + BigInt(e.rva)) >>> 0 : 0;
		};
		const fns: ProcFns = {
			sleep: at('kernel32.dll', 'Sleep'),
			virtualAlloc: at('kernel32.dll', 'VirtualAlloc'),
			postMessageA: at('user32.dll', 'PostMessageA'),
			peekMessageA: at('user32.dll', 'PeekMessageA'),
			peekMessageW: at('user32.dll', 'PeekMessageW'),
			msgWait: at('user32.dll', 'MsgWaitForMultipleObjects'),
		};
		if (fns.sleep === 0 || fns.virtualAlloc === 0) return null;
		// user32 may load after the first Winsock call; resolve again until it is there
		if (fns.postMessageA !== 0) {
			this.sysFns ??= fns;
			if (proc !== null) proc.fns = fns;
		}
		return fns;
	}

	// The thread calls `target` (stdcall) and returns to the trapped entry with the stack it has
	// now, so the trap runs again with the same arguments.
	private inject(ctx: GuestHleCallContext, proc: GuestProc, tid: number, target: number, args: number[], resume: Resume): GuestHleResult {
		const esp = ctx.cpu.reg32(REG_ESP);
		const frame = new Uint8Array(4 * (args.length + 1));
		const dv = new DataView(frame.buffer);
		dv.setUint32(0, Number(ctx.trap.va) >>> 0, true);
		for (let i = 0; i < args.length; i++) dv.setUint32(4 + 4 * i, args[i] >>> 0, true);
		const newEsp = (esp - frame.length) >>> 0;
		ctx.writeBytes(newEsp, frame);
		proc.resumes.set(this.resumeKey(tid, ctx.trap, esp), resume);
		ctx.cpu.setReg32(REG_ESP, newEsp);
		ctx.cpu.setIp32(target);
		return 'return';
	}

	private resumeKey(tid: number, trap: GuestHleTrap, esp: number): string {
		return `${tid}:${trap.va.toString(16)}:${esp >>> 0}`;
	}

	private takeResume(ctx: GuestHleCallContext, proc: GuestProc, tid: number): Resume | null {
		if (proc.resumes.size === 0) return null;
		const key = this.resumeKey(tid, ctx.trap, ctx.cpu.reg32(REG_ESP));
		const r = proc.resumes.get(key);
		if (r === undefined) return null;
		proc.resumes.delete(key);
		return r;
	}

	private flushPost(ctx: GuestHleCallContext, proc: GuestProc, tid: number, fns: ProcFns | null): GuestHleResult | null {
		if (proc.posts.length === 0 || fns === null || fns.postMessageA === 0) return null;
		const [hwnd, msg, wParam, lParam] = proc.posts[0];
		const res = this.inject(ctx, proc, tid, fns.postMessageA, [hwnd, msg, wParam, lParam], { kind: 'post' });
		proc.posts.shift();
		this.stats.posts++;
		return res;
	}

	private identify(ctx: GuestHleCallContext): { pid: number; tid: number; peb: number } | null {
		if (ctx.cpu.cpl !== 3 || ctx.is64) return null;
		const teb = Number(ctx.cpu.fsBase()) >>> 0;
		if (teb === 0) return null;
		return { pid: ctx.readU32(teb + TEB_PID), tid: ctx.readU32(teb + TEB_TID), peb: ctx.readU32(teb + TEB_PEB) };
	}

	// ---------------------------------------------------------------------------------------------
	// user32 message hooks

	private onMessage(ctx: GuestHleCallContext, name: string): GuestHleResult {
		const id = this.identify(ctx);
		if (id === null) return 'decline';
		// this process may map ws2_32 with entries that are not trapped yet
		const scan = this.scans.get(this.scanKey(id.pid, id.peb));
		if ((scan === undefined || !scan.done) && this.cpu16 !== null) {
			const space = new GuestAddressSpace(this.host, pagingOf(this.cpu16), 4);
			if (u32(space, Number(ctx.cpu.fsBase()) + TEB_PID) === id.pid) this.scanProcess(space, id.pid, id.peb, ctx);
		}
		const proc = this.procs.get(id.pid);
		if (proc === undefined || proc.peb !== id.peb) return 'decline';
		const resume = this.takeResume(ctx, proc, id.tid);
		const eax = ctx.cpu.reg32(REG_EAX);
		const fns = this.resolveFns(ctx, proc);
		const posted = this.flushPost(ctx, proc, id.tid, fns);
		if (posted !== null) return posted;
		if (name.startsWith('Peek') || fns === null || fns.msgWait === 0) return 'decline';
		// GetMessage: a thread with asynchronous sockets must not sleep in the kernel, where a reply
		// that arrives later could not reach it
		if (resume?.kind === 'peek' && eax !== 0) return 'decline';
		if (resume?.kind === 'wait' && eax === WAIT_OBJECT_0) return 'decline';
		if (proc.asyncSockets.size === 0) return 'decline';
		if (resume?.kind === 'peek') {
			this.stats.waits++;
			return this.inject(ctx, proc, id.tid, fns.msgWait, [0, 0, 0, WAIT_SLICE_MS, QS_ALLINPUT], { kind: 'wait' });
		}
		const peek = name.endsWith('W') ? fns.peekMessageW : fns.peekMessageA;
		if (peek === 0) return 'decline';
		return this.inject(
			ctx,
			proc,
			id.tid,
			peek,
			[ctx.argU32(0), ctx.argU32(1), ctx.argU32(2), ctx.argU32(3), PM_NOREMOVE],
			{ kind: 'peek' },
		);
	}

	// ---------------------------------------------------------------------------------------------
	// Winsock calls

	private onWinsock(ctx: GuestHleCallContext, fn: string): GuestHleResult {
		const id = this.identify(ctx);
		if (id === null) {
			// not a 32-bit user-mode caller: fail the call rather than run ws2_32 without providers
			ctx.ret(SOCKET_ERROR);
			return 'return';
		}
		const proc = this.procFor(id.pid, id.peb);
		const resume = this.takeResume(ctx, proc, id.tid);
		if (resume?.kind === 'alloc') {
			const base = ctx.cpu.reg32(REG_EAX);
			if (base === 0) proc.arenaFailed = true;
			else proc.arena = base;
		}
		if (resume?.kind === 'pending' && resume.pending) {
			const p = resume.pending;
			if (!p.settled || p.recorded === null) {
				if (p.settled) {
					// the engine gave up without an answer
					ctx.ret(SOCKET_ERROR);
					return 'return';
				}
				return this.park(ctx, proc, id.tid, { kind: 'pending', pending: p }, 1);
			}
			p.mem.ctx = ctx;
			for (const [va, data] of p.mem.deferred ?? []) ctx.writeBytes(va, data);
			p.mem.ctx = null;
			this.finish(ctx, proc, fn, p.recorded.value);
			return 'return';
		}
		const fns = this.resolveFns(ctx, proc);
		if (fns === null) {
			// kernel32 not found yet: fail the call (a retry here would spin this thread at the
			// trap without guest time passing)
			ctx.writeU32((Number(ctx.cpu.fsBase()) + TEB_LAST_ERROR) >>> 0, WSASYSNOTREADY);
			ctx.ret(SOCKET_ERROR);
			return 'return';
		}
		const posted = this.flushPost(ctx, proc, id.tid, fns);
		if (posted !== null) return posted;
		if (proc.arena === 0 && !proc.arenaFailed) {
			return this.inject(ctx, proc, id.tid, fns.virtualAlloc, [0, ARENA_SIZE, MEM_COMMIT_RESERVE, PAGE_READWRITE], { kind: 'alloc' });
		}
		this.probeArgs(ctx, fn, proc);
		this.stats.calls++;
		if (fn === 'WSAAsyncGetHostByName') return this.asyncGetHostByName(ctx, proc);
		if (fn === 'WSACancelAsyncRequest') return this.cancelAsyncRequest(ctx, proc);
		return this.runEngine(ctx, proc, id.tid, fn);
	}

	private park(ctx: GuestHleCallContext, proc: GuestProc, tid: number, resume: Resume, ms: number): GuestHleResult {
		const fns = proc.fns ?? this.resolveFns(ctx, proc);
		if (fns === null) {
			ctx.ret(SOCKET_ERROR);
			return 'return';
		}
		this.stats.parks++;
		return this.inject(ctx, proc, tid, fns.sleep, [ms], resume);
	}

	private runEngine(ctx: GuestHleCallContext, proc: GuestProc, tid: number, fn: string): GuestHleResult {
		const mem = new CtxMemory(proc);
		mem.ctx = ctx;
		const pending: PendingCall = { settled: false, recorded: null, mem };
		const readArg = (_cpu: X86Cpu, i: number): number => ctx.argU32(i);
		const returnStdcall = (_cpu: X86Cpu, value: number, argc: number): void => {
			pending.recorded = { value: value >>> 0, argc };
		};
		this.parkRequested = false;
		this.curTid = tid;
		const promise = proc.engine.dispatch('ws2_32.dll', fn, {} as X86Cpu, mem as unknown as GuestMemory, readArg, returnStdcall);
		mem.ctx = null;
		if (mem.fault !== null) throw mem.fault;
		const parked = this.parkRequested;
		this.parkRequested = false;
		if (pending.recorded !== null) {
			pending.settled = true;
			this.finish(ctx, proc, fn, pending.recorded.value);
			return 'return';
		}
		if (parked) return this.park(ctx, proc, tid, { kind: 'park' }, PARK_MS);
		// the answer comes from a microtask (a wait that timed out): sleep briefly and pick it up
		mem.space = this.cpu16 !== null ? new GuestAddressSpace(this.host, pagingOf(this.cpu16), 4) : null;
		mem.deferred = [];
		void promise.then(
			() => {
				pending.settled = true;
			},
			() => {
				pending.settled = true;
			},
		);
		return this.park(ctx, proc, tid, { kind: 'pending', pending }, 1);
	}

	// completes a call: the result, the TEB's last error on failure, and the async socket set
	private finish(ctx: GuestHleCallContext, proc: GuestProc, fn: string, value: number): void {
		let err = 0;
		void proc.engine.dispatch('ws2_32.dll', 'WSAGetLastError', {} as X86Cpu, null as unknown as GuestMemory, () => 0, (_c, v) => {
			err = v >>> 0;
		});
		if (fn === 'WSAAsyncSelect' && value === 0) {
			if (ctx.argU32(1) !== 0 && ctx.argU32(3) !== 0) proc.asyncSockets.add(ctx.argU32(0));
			else proc.asyncSockets.delete(ctx.argU32(0));
		}
		if (fn === 'closesocket' && value === 0) proc.asyncSockets.delete(ctx.argU32(0));
		if (err !== 0) ctx.writeU32((Number(ctx.cpu.fsBase()) + TEB_LAST_ERROR) >>> 0, err);
		ctx.ret(value);
	}

	// Pages the call will read or write are touched before the engine changes any state, so a
	// not-present page faults (restartably) here and not halfway through the call.
	private probeArgs(ctx: GuestHleCallContext, fn: string, proc: GuestProc): void {
		const a = (i: number): number => ctx.argU32(i);
		const rw = (ptr: number, len: number, write: boolean): void => {
			if (ptr !== 0 && len > 0) ctx.probe(ptr, Math.min(len, 0x100000), write);
		};
		if (proc.arena !== 0 && proc.arenaUsed > 0) rw(proc.arena, proc.arenaUsed, true);
		switch (fn) {
			case 'WSAStartup':
				rw(a(1), 400, true);
				break;
			case 'connect':
			case 'bind':
				rw(a(1), 16, false);
				break;
			case 'accept':
			case 'getsockname':
			case 'getpeername':
				rw(a(2), 4, true);
				rw(a(1), 16, true);
				break;
			case 'send':
				rw(a(1), a(2), false);
				break;
			case 'sendto':
				rw(a(1), a(2), false);
				rw(a(4), 16, false);
				break;
			case 'recv':
				rw(a(1), a(2), true);
				break;
			case 'recvfrom':
				rw(a(1), a(2), true);
				rw(a(5), 4, true);
				rw(a(4), 16, true);
				break;
			case 'select':
				for (const i of [1, 2, 3]) {
					const set = a(i);
					if (set !== 0) rw(set, 4 + 4 * Math.min(64, ctx.readU32(set)), true);
				}
				rw(a(4), 8, false);
				break;
			case 'ioctlsocket':
				rw(a(2), 4, true);
				break;
			case 'setsockopt':
				rw(a(3), a(4), false);
				break;
			case 'getsockopt':
				rw(a(4), 4, true);
				if (a(4) !== 0) rw(a(3), ctx.readU32(a(4)), true);
				break;
			case 'gethostname':
				rw(a(0), a(1), true);
				break;
			case 'WSAAsyncGetHostByName':
				rw(a(3), a(4), true);
				break;
			default:
				break;
		}
	}

	// Names resolve on the relay when a socket connects, so the lookup itself always answers at
	// once with the engine's synthetic address; the reply message goes out through PostMessageA.
	private asyncGetHostByName(ctx: GuestHleCallContext, proc: GuestProc): GuestHleResult {
		const hwnd = ctx.argU32(0);
		const msg = ctx.argU32(1);
		const namePtr = ctx.argU32(2);
		const buf = ctx.argU32(3);
		const buflen = ctx.argU32(4);
		const mem = new CtxMemory(proc);
		mem.ctx = ctx;
		const name = namePtr !== 0 ? mem.readCString(namePtr, 256) : '';
		let hostent = 0;
		if (name.length > 0) {
			void proc.engine.dispatch('ws2_32.dll', 'gethostbyname', {} as X86Cpu, mem as unknown as GuestMemory, () => namePtr, (_c, v) => {
				hostent = v >>> 0;
			});
		}
		const ip = hostent !== 0 ? mem.readU32(mem.readU32(mem.readU32(hostent + 12))) : 0;
		mem.ctx = null;
		if (mem.fault !== null) throw mem.fault;
		const needed = 16 + 4 + 8 + 4 + name.length + 1;
		let err = 0;
		if (hostent === 0) err = WSAHOST_NOT_FOUND;
		else if (buf === 0 || buflen < needed) err = WSAENOBUFS;
		else {
			// hostent, h_aliases {NULL}, h_addr_list {addr, NULL}, the address, the name
			const out = new Uint8Array(needed);
			const dv = new DataView(out.buffer);
			const aliases = buf + 16;
			const list = buf + 20;
			const addr = buf + 28;
			const nameAt = buf + 32;
			dv.setUint32(0, nameAt, true);
			dv.setUint32(4, aliases, true);
			dv.setUint16(8, 2, true);
			dv.setUint16(10, 4, true);
			dv.setUint32(12, list, true);
			dv.setUint32(20, addr, true);
			dv.setUint32(28, ip, true);
			for (let i = 0; i < name.length; i++) out[32 + i] = name.charCodeAt(i) & 0xff;
			ctx.writeBytes(buf, out);
		}
		const handle = proc.nextAsyncHandle;
		proc.nextAsyncHandle = proc.nextAsyncHandle >= 0xfff0 ? 0x1000 : proc.nextAsyncHandle + 1;
		// WSAMAKEASYNCREPLY(buflen, error)
		proc.posts.push([hwnd, msg, handle, ((err & 0xffff) << 16 | (needed & 0xffff)) >>> 0]);
		ctx.ret(handle);
		return 'return';
	}

	private cancelAsyncRequest(ctx: GuestHleCallContext, proc: GuestProc): GuestHleResult {
		const handle = ctx.argU32(0);
		const i = proc.posts.findIndex((p) => p[2] === handle);
		if (i >= 0) {
			proc.posts.splice(i, 1);
			ctx.ret(0);
			return 'return';
		}
		ctx.writeU32((Number(ctx.cpu.fsBase()) + TEB_LAST_ERROR) >>> 0, WSAEALREADY);
		ctx.ret(SOCKET_ERROR);
		return 'return';
	}
}
