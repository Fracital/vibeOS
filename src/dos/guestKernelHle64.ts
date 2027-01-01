// 64-bit Live In-VM Windows 11 HRT Trap Bridge.
//
// Provides a 4-level x86-64 page-table walker (4 KiB, 2 MiB, 1 GiB pages), a PE32+ (0x020B)
// export table resolver, a Microsoft x64 calling convention helper, and a trap table that
// patches guest function prologues with a 2-byte trap opcode (default 0x0F 0x0B) and dispatches
// fast-path host handlers for hot Windows 11 boot and shell routines.

import {
	HOT_DWM_API_EDITION,
	HOT_DWM_ATTR_KIND,
	HOT_EXPLORER_EDITION,
	HotDwmDesktopManager,
	HotExplorerShell,
} from '../nt/x86hle/vibeHotBridges';
import type { HypervisorWasmAccelerator } from './hypervisorWasm';

const MASK64 = 0xFFFFFFFFFFFFFFFFn;
const CANONICAL_HIGH_MASK = 0xFFFF800000000000n;
const PTE_PRESENT = 0x1n;
const PTE_WRITABLE = 0x2n;
const PTE_USER = 0x4n;
const PTE_PAGE_SIZE = 0x80n;

const PHYS_MASK_4K = 0x000FFFFFFFFFF000n;
const PHYS_MASK_2M = 0x000FFFFFFFE00000n;
const PHYS_MASK_1G = 0x000FFFFFC0000000n;

export const PAGE_SIZE_4K = 0x1000;
export const PAGE_SIZE_2M = 0x200000;
export const PAGE_SIZE_1G = 0x40000000;

export const IMAGE_DOS_SIGNATURE = 0x5A4D;
export const IMAGE_NT_SIGNATURE = 0x00004550;
export const IMAGE_NT_OPTIONAL_HDR64_MAGIC = 0x020B;
export const IMAGE_SCN_MEM_EXECUTE = 0x20000000;
export const IMAGE_SCN_MEM_DISCARDABLE = 0x02000000;

export const STATUS_SUCCESS = 0n;
export const S_OK_64 = 0n;
export const E_INVALIDARG_64 = 0x80070057n;
export const DEFAULT_QPC_FREQUENCY_HZ = 10_000_000n;
export const DEFAULT_QPC_STEP_TICKS = 100n;

// dwmapi.dll DWMWINDOWATTRIBUTE constants and defaults
export const DWMWA64_NCRENDERING_ENABLED = 1;
export const DWMWA64_NCRENDERING_POLICY = 2;
export const DWMWA64_TRANSITIONS_FORCEDISABLED = 3;
export const DWMWA64_EXTENDED_FRAME_BOUNDS = 9;
export const DWMWA64_CLOAKED = 14;
export const DWMWA64_USE_IMMERSIVE_DARK_MODE = 20;
export const DWMWA64_WINDOW_CORNER_PREFERENCE = 33;
export const DWM64_DEFAULT_COLORIZATION_COLOR = 0xFF0078D7;

const DWM64_MAX_ATTR_BYTES = 256;
const DWM64_ATTR_CACHE_LIMIT = 512;

// shell32.dll Shell_NotifyIcon constants and x64 NOTIFYICONDATA field offsets
export const NIM64_ADD = 0x00000000;
export const NIM64_MODIFY = 0x00000001;
export const NIM64_DELETE = 0x00000002;
export const NIM64_SETFOCUS = 0x00000003;
export const NIM64_SETVERSION = 0x00000004;

export const NIF64_MESSAGE = 0x00000001;
export const NIF64_ICON = 0x00000002;
export const NIF64_TIP = 0x00000004;
export const NIF64_STATE = 0x00000008;
export const NIF64_INFO = 0x00000010;
export const NIF64_GUID = 0x00000020;
export const NIF64_REALTIME = 0x00000040;
export const NIF64_SHOWTIP = 0x00000080;

const NIF64_BALLOON_MASK = NIF64_INFO | NIF64_REALTIME;

export const NID64_CBSIZE = 0x00;
export const NID64_HWND = 0x08;
export const NID64_UID = 0x10;
export const NID64_UFLAGS = 0x14;

export const NID64_W_V2_SIZE = 0x3B8;
export const NID64_W_SZINFO = 0x130;
export const NID64_W_SZINFO_LEN = 512;
export const NID64_W_SZINFOTITLE = 0x334;
export const NID64_W_SZINFOTITLE_LEN = 128;
export const NID64_W_DWINFOFLAGS = 0x3B4;

export const NID64_A_V2_SIZE = 0x1F8;
export const NID64_A_SZINFO = 0xB0;
export const NID64_A_SZINFO_LEN = 256;
export const NID64_A_SZINFOTITLE = 0x1B4;
export const NID64_A_SZINFOTITLE_LEN = 64;
export const NID64_A_DWINFOFLAGS = 0x1F4;

// shell32.dll SHAppBarMessage messages, states, edges, and x64 APPBARDATA offsets
export const ABM64_NEW = 0x00000000;
export const ABM64_REMOVE = 0x00000001;
export const ABM64_QUERYPOS = 0x00000002;
export const ABM64_SETPOS = 0x00000003;
export const ABM64_GETSTATE = 0x00000004;
export const ABM64_GETTASKBARPOS = 0x00000005;
export const ABM64_ACTIVATE = 0x00000006;
export const ABM64_GETAUTOHIDEBAR = 0x00000007;
export const ABM64_SETAUTOHIDEBAR = 0x00000008;
export const ABM64_WINDOWPOSCHANGED = 0x00000009;
export const ABM64_SETSTATE = 0x0000000A;
export const ABM64_GETAUTOHIDEBAREX = 0x0000000B;
export const ABM64_SETAUTOHIDEBAREX = 0x0000000C;

export const ABS64_AUTOHIDE = 0x00000001;
export const ABS64_ALWAYSONTOP = 0x00000002;

export const ABE64_LEFT = 0;
export const ABE64_TOP = 1;
export const ABE64_RIGHT = 2;
export const ABE64_BOTTOM = 3;

export const ABD64_CBSIZE = 0x00;
export const ABD64_HWND = 0x08;
export const ABD64_UCALLBACKMESSAGE = 0x10;
export const ABD64_UEDGE = 0x14;
export const ABD64_RC = 0x18;
export const ABD64_LPARAM = 0x28;
export const ABD64_SIZE = 0x30;

export const TRAP_OPCODE_UD2 = new Uint8Array([0x0F, 0x0B]);
export const TRAP_OPCODE_INT3_NOP = new Uint8Array([0xCC, 0x90]);

export const REG64 = {
	RAX: 0,
	RCX: 1,
	RDX: 2,
	RBX: 3,
	RSP: 4,
	RBP: 5,
	RSI: 6,
	RDI: 7,
	R8: 8,
	R9: 9,
	R10: 10,
	R11: 11,
	R12: 12,
	R13: 13,
	R14: 14,
	R15: 15,
} as const;

export type Reg64Id = (typeof REG64)[keyof typeof REG64];

export const KNOWN_WIN11_MODULES = [
	'ntoskrnl.exe',
	'hal.dll',
	'ci.dll',
	'win32k.sys',
	'win32kfull.sys',
	'win32kbase.sys',
	'newdev.dll',
	'combase.dll',
	'StateRepository',
	'dxgkrnl.sys',
	'kernel32.dll',
	'kernelbase.dll',
	'ntdll.dll',
	'msvcrt.dll',
	'dwmapi.dll',
	'shell32.dll',
	'user32.dll',
] as const;

export interface GuestPhysMemory64 {
	readonly size: number;
	readPhysBytes(pa: bigint, out: Uint8Array): boolean;
	writePhysBytes(pa: bigint, data: Uint8Array): boolean;
	noteCodeWrite?(pa: bigint, len: number): void;
}

export class FlatGuestRam64 implements GuestPhysMemory64 {
	readonly ram: Uint8Array;
	readonly view: DataView;
	readonly size: number;
	codeWriteCount = 0;

	constructor(sizeOrBuffer: number | Uint8Array) {
		this.ram = typeof sizeOrBuffer === 'number' ? new Uint8Array(sizeOrBuffer) : sizeOrBuffer;
		this.view = new DataView(this.ram.buffer, this.ram.byteOffset, this.ram.byteLength);
		this.size = this.ram.byteLength;
	}

	readPhysBytes(pa: bigint, out: Uint8Array): boolean {
		const start = Number(pa);
		if (pa < 0n || !Number.isSafeInteger(start) || start + out.length > this.size) {
			return false;
		}
		out.set(this.ram.subarray(start, start + out.length));
		return true;
	}

	writePhysBytes(pa: bigint, data: Uint8Array): boolean {
		const start = Number(pa);
		if (pa < 0n || !Number.isSafeInteger(start) || start + data.length > this.size) {
			return false;
		}
		this.ram.set(data, start);
		return true;
	}

	noteCodeWrite(_pa: bigint, _len: number): void {
		this.codeWriteCount += 1;
	}
}

export interface TranslateOptions64 {
	write?: boolean;
	user?: boolean;
}

export interface TranslationResult64 {
	readonly pa: bigint;
	readonly pageSize: number;
	readonly writable: boolean;
	readonly user: boolean;
}

export function isCanonicalAddress64(va: bigint): boolean {
	const masked = va & MASK64;
	const bit47 = (masked >> 47n) & 1n;
	const high = masked & CANONICAL_HIGH_MASK;
	return bit47 === 0n ? high === 0n : high === CANONICAL_HIGH_MASK;
}

export class GuestPageWalker64 {
	readonly phys: GuestPhysMemory64;
	readonly cr3: bigint;
	private readonly scratch8 = new Uint8Array(8);
	private readonly scratchView = new DataView(this.scratch8.buffer);

	constructor(phys: GuestPhysMemory64, cr3: bigint) {
		this.phys = phys;
		this.cr3 = cr3 & PHYS_MASK_4K;
	}

	private readPhysU64(pa: bigint): bigint | null {
		if (!this.phys.readPhysBytes(pa, this.scratch8)) {
			return null;
		}
		return this.scratchView.getBigUint64(0, true);
	}

	translateDetailed(va: bigint, options: TranslateOptions64 = {}): TranslationResult64 | null {
		const addr = va & MASK64;
		if (!isCanonicalAddress64(addr)) {
			return null;
		}
		const requireWrite = options.write === true;
		const requireUser = options.user === true;

		const pml4Idx = (addr >> 39n) & 0x1FFn;
		const pdptIdx = (addr >> 30n) & 0x1FFn;
		const pdIdx = (addr >> 21n) & 0x1FFn;
		const ptIdx = (addr >> 12n) & 0x1FFn;

		const pml4e = this.readPhysU64(this.cr3 + pml4Idx * 8n);
		if (pml4e === null || (pml4e & PTE_PRESENT) === 0n) {
			return null;
		}
		let writable = (pml4e & PTE_WRITABLE) !== 0n;
		let user = (pml4e & PTE_USER) !== 0n;

		const pdptBase = pml4e & PHYS_MASK_4K;
		const pdpte = this.readPhysU64(pdptBase + pdptIdx * 8n);
		if (pdpte === null || (pdpte & PTE_PRESENT) === 0n) {
			return null;
		}
		writable = writable && (pdpte & PTE_WRITABLE) !== 0n;
		user = user && (pdpte & PTE_USER) !== 0n;

		// 1 GiB huge page when PDPTE.PS (bit 7) is set.
		if ((pdpte & PTE_PAGE_SIZE) !== 0n) {
			if ((requireWrite && !writable) || (requireUser && !user)) {
				return null;
			}
			const pa = (pdpte & PHYS_MASK_1G) | (addr & 0x3FFFFFFFn);
			return { pa, pageSize: PAGE_SIZE_1G, writable, user };
		}

		const pdBase = pdpte & PHYS_MASK_4K;
		const pde = this.readPhysU64(pdBase + pdIdx * 8n);
		if (pde === null || (pde & PTE_PRESENT) === 0n) {
			return null;
		}
		writable = writable && (pde & PTE_WRITABLE) !== 0n;
		user = user && (pde & PTE_USER) !== 0n;

		// 2 MiB large page when PDE.PS (bit 7) is set.
		if ((pde & PTE_PAGE_SIZE) !== 0n) {
			if ((requireWrite && !writable) || (requireUser && !user)) {
				return null;
			}
			const pa = (pde & PHYS_MASK_2M) | (addr & 0x1FFFFFn);
			return { pa, pageSize: PAGE_SIZE_2M, writable, user };
		}

		const ptBase = pde & PHYS_MASK_4K;
		const pte = this.readPhysU64(ptBase + ptIdx * 8n);
		if (pte === null || (pte & PTE_PRESENT) === 0n) {
			return null;
		}
		writable = writable && (pte & PTE_WRITABLE) !== 0n;
		user = user && (pte & PTE_USER) !== 0n;
		if ((requireWrite && !writable) || (requireUser && !user)) {
			return null;
		}
		const pa = (pte & PHYS_MASK_4K) | (addr & 0xFFFn);
		return { pa, pageSize: PAGE_SIZE_4K, writable, user };
	}

	translate(va: bigint, options: TranslateOptions64 = {}): bigint | null {
		const res = this.translateDetailed(va, options);
		return res === null ? null : res.pa;
	}

	readBytes(va: bigint, len: number, options: TranslateOptions64 = {}): Uint8Array | null {
		if (len < 0) return null;
		if (len === 0) return new Uint8Array(0);
		const out = new Uint8Array(len);
		let offset = 0;
		let curVa = va & MASK64;

		while (offset < len) {
			const xlat = this.translateDetailed(curVa, options);
			if (xlat === null) return null;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(curVa & pageMask);
			const chunk = Math.min(len - offset, xlat.pageSize - inPage);
			const slice = out.subarray(offset, offset + chunk);
			if (!this.phys.readPhysBytes(xlat.pa, slice)) {
				return null;
			}
			offset += chunk;
			curVa = (curVa + BigInt(chunk)) & MASK64;
		}
		return out;
	}

	// Probes every destination page before writing so a missing page leaves guest RAM untouched.
	writeBytes(va: bigint, data: Uint8Array, options: TranslateOptions64 = {}): boolean {
		if (data.length === 0) return true;
		const spans: Array<{ pa: bigint; offset: number; len: number }> = [];
		let offset = 0;
		let curVa = va & MASK64;

		while (offset < data.length) {
			const xlat = this.translateDetailed(curVa, options);
			if (xlat === null) return false;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(curVa & pageMask);
			const chunk = Math.min(data.length - offset, xlat.pageSize - inPage);
			if (xlat.pa + BigInt(chunk) > BigInt(this.phys.size)) {
				return false;
			}
			spans.push({ pa: xlat.pa, offset, len: chunk });
			offset += chunk;
			curVa = (curVa + BigInt(chunk)) & MASK64;
		}

		for (const span of spans) {
			if (!this.phys.writePhysBytes(span.pa, data.subarray(span.offset, span.offset + span.len))) {
				return false;
			}
		}
		return true;
	}

	readU8(va: bigint): number | null {
		const b = this.readBytes(va, 1);
		return b === null ? null : b[0];
	}

	readU16(va: bigint): number | null {
		const b = this.readBytes(va, 2);
		if (b === null) return null;
		return new DataView(b.buffer, b.byteOffset, 2).getUint16(0, true);
	}

	readU32(va: bigint): number | null {
		const b = this.readBytes(va, 4);
		if (b === null) return null;
		return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
	}

	readU64(va: bigint): bigint | null {
		const b = this.readBytes(va, 8);
		if (b === null) return null;
		return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true);
	}

	readI64(va: bigint): bigint | null {
		const b = this.readBytes(va, 8);
		if (b === null) return null;
		return new DataView(b.buffer, b.byteOffset, 8).getBigInt64(0, true);
	}

	writeU32(va: bigint, value: number, options: TranslateOptions64 = {}): boolean {
		const buf = new Uint8Array(4);
		new DataView(buf.buffer).setUint32(0, value >>> 0, true);
		return this.writeBytes(va, buf, options);
	}

	writeU64(va: bigint, value: bigint, options: TranslateOptions64 = {}): boolean {
		const buf = new Uint8Array(8);
		new DataView(buf.buffer).setBigUint64(0, value & MASK64, true);
		return this.writeBytes(va, buf, options);
	}

	readCString(va: bigint, maxLen = 256): string | null {
		if (va === 0n) return null;
		const chars: number[] = [];
		for (let i = 0; i < maxLen; i++) {
			const b = this.readU8((va + BigInt(i)) & MASK64);
			if (b === null) {
				return chars.length > 0 ? String.fromCharCode(...chars) : null;
			}
			if (b === 0) break;
			chars.push(b);
		}
		return String.fromCharCode(...chars);
	}

	// Probes every destination page before filling so a missing/read-only page leaves RAM untouched.
	fillBytes(
		va: bigint,
		byte: number,
		len: number,
		options: TranslateOptions64 = { write: true },
		bulk?: HypervisorWasmAccelerator | null
	): boolean {
		if (len < 0) return false;
		if (len === 0) return true;
		const spans: Array<{ pa: bigint; len: number }> = [];
		let offset = 0;
		let curVa = va & MASK64;
		while (offset < len) {
			const xlat = this.translateDetailed(curVa, { ...options, write: true });
			if (xlat === null) return false;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(curVa & pageMask);
			const chunk = Math.min(len - offset, xlat.pageSize - inPage);
			if (xlat.pa + BigInt(chunk) > BigInt(this.phys.size)) return false;
			spans.push({ pa: xlat.pa, len: chunk });
			offset += chunk;
			curVa = (curVa + BigInt(chunk)) & MASK64;
		}
		const fillVal = byte & 0xFF;
		const flat = this.phys instanceof FlatGuestRam64 ? this.phys.ram : null;
		for (const span of spans) {
			const start = Number(span.pa);
			if (bulk && span.len >= 256 && flat && start + span.len <= flat.byteLength) {
				bulk.repStosB(start, fillVal, span.len);
				this.phys.noteCodeWrite?.(span.pa, span.len);
			} else if (flat && start + span.len <= flat.byteLength) {
				flat.fill(fillVal, start, start + span.len);
				this.phys.noteCodeWrite?.(span.pa, span.len);
			} else {
				const buf = new Uint8Array(span.len);
				if (fillVal !== 0) buf.fill(fillVal);
				if (!this.phys.writePhysBytes(span.pa, buf)) return false;
				this.phys.noteCodeWrite?.(span.pa, span.len);
			}
		}
		return true;
	}

	// Overlap-safe memmove: probes ALL source and destination pages before writing any byte.
	moveBytes(
		dst: bigint,
		src: bigint,
		len: number,
		options: TranslateOptions64 = {},
		bulk?: HypervisorWasmAccelerator | null
	): boolean {
		if (len < 0) return false;
		if (len === 0) return true;
		const d = dst & MASK64;
		const s = src & MASK64;
		const srcSpans: Array<{ pa: bigint; len: number }> = [];
		const dstSpans: Array<{ pa: bigint; len: number }> = [];
		let off = 0;
		let curS = s;
		while (off < len) {
			const xlat = this.translateDetailed(curS, { ...options, write: false });
			if (xlat === null) return false;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(curS & pageMask);
			const chunk = Math.min(len - off, xlat.pageSize - inPage);
			if (xlat.pa + BigInt(chunk) > BigInt(this.phys.size)) return false;
			srcSpans.push({ pa: xlat.pa, len: chunk });
			off += chunk;
			curS = (curS + BigInt(chunk)) & MASK64;
		}
		off = 0;
		let curD = d;
		while (off < len) {
			const xlat = this.translateDetailed(curD, { ...options, write: true });
			if (xlat === null) return false;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(curD & pageMask);
			const chunk = Math.min(len - off, xlat.pageSize - inPage);
			if (xlat.pa + BigInt(chunk) > BigInt(this.phys.size)) return false;
			dstSpans.push({ pa: xlat.pa, len: chunk });
			off += chunk;
			curD = (curD + BigInt(chunk)) & MASK64;
		}
		if (d === s) return true;
		const flat = this.phys instanceof FlatGuestRam64 ? this.phys.ram : null;
		const overlaps = d > s && d < s + BigInt(len);
		if (!flat || overlaps) {
			const tmp = this.readBytes(s, len, { ...options, write: false });
			if (tmp === null) return false;
			return this.writeBytes(d, tmp, { ...options, write: true });
		}
		let si = 0, di = 0, so = 0, doff = 0;
		while (si < srcSpans.length && di < dstSpans.length) {
			const sc = srcSpans[si];
			const dc = dstSpans[di];
			const n = Math.min(sc.len - so, dc.len - doff);
			const spa = Number(sc.pa) + so;
			const dpa = Number(dc.pa) + doff;
			if (bulk && n >= 256) bulk.repMovsBulk(dpa, spa, n);
			else flat.copyWithin(dpa, spa, spa + n);
			this.phys.noteCodeWrite?.(dc.pa + BigInt(doff), n);
			so += n;
			doff += n;
			if (so === sc.len) { si++; so = 0; }
			if (doff === dc.len) { di++; doff = 0; }
		}
		return true;
	}

	memcmpBytes(a: bigint, b: bigint, len: number, options: TranslateOptions64 = {}): number | null {
		if (len < 0) return null;
		if (len === 0) return 0;
		const x = this.readBytes(a, len, { ...options, write: false });
		if (x === null) return null;
		const y = this.readBytes(b, len, { ...options, write: false });
		if (y === null) return null;
		for (let i = 0; i < len; i++) {
			const diff = x[i] - y[i];
			if (diff !== 0) return diff;
		}
		return 0;
	}

	cStrLen(va: bigint, maxLen = 0x100000, options: TranslateOptions64 = {}): number | null {
		if (va === 0n) return null;
		let count = 0;
		const flat = this.phys instanceof FlatGuestRam64 ? this.phys.ram : null;
		while (count < maxLen) {
			const cur = (va + BigInt(count)) & MASK64;
			const xlat = this.translateDetailed(cur, { ...options, write: false });
			if (xlat === null) return null;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(cur & pageMask);
			const n = Math.min(xlat.pageSize - inPage, maxLen - count);
			const start = Number(xlat.pa);
			if (flat && start + n <= flat.byteLength) {
				for (let k = 0; k < n; k++) {
					if (flat[start + k] === 0) return count + k;
				}
			} else {
				const buf = new Uint8Array(n);
				if (!this.phys.readPhysBytes(xlat.pa, buf)) return null;
				for (let k = 0; k < n; k++) {
					if (buf[k] === 0) return count + k;
				}
			}
			count += n;
		}
		return null;
	}

	wStrLen(va: bigint, maxChars = 0x80000, options: TranslateOptions64 = {}): number | null {
		if (va === 0n) return null;
		let chars = 0;
		const flat = this.phys instanceof FlatGuestRam64 ? this.phys.ram : null;
		while (chars < maxChars) {
			const cur = (va + BigInt(chars * 2)) & MASK64;
			const xlat = this.translateDetailed(cur, { ...options, write: false });
			if (xlat === null) return null;
			const pageMask = BigInt(xlat.pageSize - 1);
			const inPage = Number(cur & pageMask);
			if (inPage + 2 > xlat.pageSize) {
				const lo = this.readU8(cur);
				const hi = this.readU8((cur + 1n) & MASK64);
				if (lo === null || hi === null) return null;
				if ((lo | hi) === 0) return chars;
				chars++;
				continue;
			}
			const availChars = Math.min((xlat.pageSize - inPage) >>> 1, maxChars - chars);
			const start = Number(xlat.pa);
			if (flat && start + availChars * 2 <= flat.byteLength) {
				for (let k = 0; k < availChars; k++) {
					if (flat[start + k * 2] === 0 && flat[start + k * 2 + 1] === 0) return chars + k;
				}
			} else {
				const buf = new Uint8Array(availChars * 2);
				if (!this.phys.readPhysBytes(xlat.pa, buf)) return null;
				for (let k = 0; k < availChars; k++) {
					if (buf[k * 2] === 0 && buf[k * 2 + 1] === 0) return chars + k;
				}
			}
			chars += availChars;
		}
		return null;
	}
}

export interface Pe64Section {
	readonly name: string;
	readonly virtualSize: number;
	readonly virtualAddress: number;
	readonly rawSize: number;
	readonly rawAddress: number;
	readonly characteristics: number;
}

export interface Pe64Header {
	readonly imageBase: bigint;
	readonly sizeOfImage: number;
	readonly exportDirRva: number;
	readonly exportDirSize: number;
	readonly sections: readonly Pe64Section[];
}

export interface Pe64Export {
	readonly name: string;
	readonly ordinal: number;
	readonly rva: number;
	readonly va: bigint;
	readonly forwarded: boolean;
	readonly forwarder: string | null;
}

export interface Pe64ExportTable {
	readonly moduleName: string;
	readonly imageBase: bigint;
	readonly exportsByName: ReadonlyMap<string, Pe64Export>;
	readonly exports: readonly Pe64Export[];
}

export function parsePe64Header(mem: GuestPageWalker64, imageBase: bigint): Pe64Header | null {
	const dosMagic = mem.readU16(imageBase);
	if (dosMagic !== IMAGE_DOS_SIGNATURE) return null;

	const eLfanew = mem.readU32(imageBase + 0x3Cn);
	if (eLfanew === null || eLfanew < 0x40 || eLfanew > 0x4000) return null;

	const ntBase = (imageBase + BigInt(eLfanew)) & MASK64;
	const ntSig = mem.readU32(ntBase);
	if (ntSig !== IMAGE_NT_SIGNATURE) return null;

	const numberOfSections = mem.readU16(ntBase + 6n);
	const sizeOfOptionalHeader = mem.readU16(ntBase + 20n);
	if (numberOfSections === null || sizeOfOptionalHeader === null || sizeOfOptionalHeader < 0x78) {
		return null;
	}

	const optBase = (ntBase + 24n) & MASK64;
	const optMagic = mem.readU16(optBase);
	if (optMagic !== IMAGE_NT_OPTIONAL_HDR64_MAGIC) return null;

	const sizeOfImage = mem.readU32(optBase + 56n);
	const numRvaAndSizes = mem.readU32(optBase + 108n);
	if (sizeOfImage === null || numRvaAndSizes === null) return null;

	let exportDirRva = 0;
	let exportDirSize = 0;
	if (numRvaAndSizes >= 1 && sizeOfOptionalHeader >= 0x78) {
		const rva = mem.readU32(optBase + 112n);
		const size = mem.readU32(optBase + 116n);
		if (rva === null || size === null) return null;
		exportDirRva = rva;
		exportDirSize = size;
	}

	const sections: Pe64Section[] = [];
	const secTableBase = (optBase + BigInt(sizeOfOptionalHeader)) & MASK64;
	const clampedSections = Math.min(numberOfSections, 96);
	for (let i = 0; i < clampedSections; i++) {
		const raw = mem.readBytes((secTableBase + BigInt(i * 40)) & MASK64, 40);
		if (raw === null) break;
		const view = new DataView(raw.buffer, raw.byteOffset, 40);
		let name = '';
		for (let j = 0; j < 8; j++) {
			if (raw[j] === 0) break;
			name += String.fromCharCode(raw[j]);
		}
		sections.push({
			name,
			virtualSize: view.getUint32(8, true),
			virtualAddress: view.getUint32(12, true),
			rawSize: view.getUint32(16, true),
			rawAddress: view.getUint32(20, true),
			characteristics: view.getUint32(36, true),
		});
	}

	return {
		imageBase: imageBase & MASK64,
		sizeOfImage,
		exportDirRva,
		exportDirSize,
		sections,
	};
}

export function isExecutableSectionRva(header: Pe64Header, rva: number): boolean {
	if (header.sections.length === 0) return true;
	for (const sec of header.sections) {
		const span = Math.max(sec.virtualSize, sec.rawSize);
		if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
			const exec = (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) !== 0;
			const discardable = (sec.characteristics & IMAGE_SCN_MEM_DISCARDABLE) !== 0;
			return exec && !discardable;
		}
	}
	return false;
}

export function resolvePe64Exports(mem: GuestPageWalker64, imageBase: bigint): Pe64ExportTable | null {
	const header = parsePe64Header(mem, imageBase);
	if (header === null || header.exportDirRva === 0 || header.exportDirSize === 0) {
		return null;
	}

	const expVa = (header.imageBase + BigInt(header.exportDirRva)) & MASK64;
	const dirBytes = mem.readBytes(expVa, 40);
	if (dirBytes === null) return null;
	const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, 40);

	const nameRva = dirView.getUint32(12, true);
	const ordinalBase = dirView.getUint32(16, true);
	const numberOfFunctions = dirView.getUint32(20, true);
	const numberOfNames = dirView.getUint32(24, true);
	const addressOfFunctions = dirView.getUint32(28, true);
	const addressOfNames = dirView.getUint32(32, true);
	const addressOfNameOrdinals = dirView.getUint32(36, true);

	if (numberOfNames > 65536 || numberOfFunctions > 65536) {
		return null;
	}

	const moduleName = nameRva !== 0
		? (mem.readCString((header.imageBase + BigInt(nameRva)) & MASK64, 128) ?? '')
		: '';

	const exportsByName = new Map<string, Pe64Export>();
	const exportsList: Pe64Export[] = [];
	const expStart = header.exportDirRva;
	const expEnd = header.exportDirRva + header.exportDirSize;

	const namesBase = (header.imageBase + BigInt(addressOfNames)) & MASK64;
	const ordsBase = (header.imageBase + BigInt(addressOfNameOrdinals)) & MASK64;
	const funcsBase = (header.imageBase + BigInt(addressOfFunctions)) & MASK64;

	for (let i = 0; i < numberOfNames; i++) {
		const fnNameRva = mem.readU32((namesBase + BigInt(i * 4)) & MASK64);
		const ordIndex = mem.readU16((ordsBase + BigInt(i * 2)) & MASK64);
		if (fnNameRva === null || ordIndex === null || ordIndex >= numberOfFunctions) {
			continue;
		}
		const fnName = mem.readCString((header.imageBase + BigInt(fnNameRva)) & MASK64, 256);
		if (fnName === null || fnName.length === 0) continue;

		const fnRva = mem.readU32((funcsBase + BigInt(ordIndex * 4)) & MASK64);
		if (fnRva === null || fnRva === 0) continue;

		const forwarded = fnRva >= expStart && fnRva < expEnd;
		const forwarder = forwarded
			? mem.readCString((header.imageBase + BigInt(fnRva)) & MASK64, 256)
			: null;
		const entry: Pe64Export = {
			name: fnName,
			ordinal: ordinalBase + ordIndex,
			rva: fnRva,
			va: (header.imageBase + BigInt(fnRva)) & MASK64,
			forwarded,
			forwarder,
		};
		exportsByName.set(fnName, entry);
		exportsList.push(entry);
	}

	return {
		moduleName,
		imageBase: header.imageBase,
		exportsByName,
		exports: exportsList,
	};
}

export function resolvePe64Export(
	mem: GuestPageWalker64,
	imageBase: bigint,
	exportName: string,
): Pe64Export | null {
	const table = resolvePe64Exports(mem, imageBase);
	if (table === null) return null;
	return table.exportsByName.get(exportName) ?? null;
}

export interface GuestCpu64 {
	getReg(id: Reg64Id): bigint;
	setReg(id: Reg64Id, value: bigint): void;
	getRip(): bigint;
	setRip(value: bigint): void;
	getCr3(): bigint;
	getCpl(): number;
}

export class MockCpu64 implements GuestCpu64 {
	readonly regs = new BigUint64Array(16);
	rip = 0n;
	cr3 = 0n;
	cpl = 0;

	getReg(id: Reg64Id): bigint {
		return this.regs[id];
	}

	setReg(id: Reg64Id, value: bigint): void {
		this.regs[id] = value & MASK64;
	}

	getRip(): bigint {
		return this.rip;
	}

	setRip(value: bigint): void {
		this.rip = value & MASK64;
	}

	getCr3(): bigint {
		return this.cr3;
	}

	getCpl(): number {
		return this.cpl;
	}
}

export type Hle64Action =
	| { readonly kind: 'return'; readonly value?: bigint }
	| { readonly kind: 'decline' }
	| { readonly kind: 'retry' };

export class Hle64CallContext {
	readonly cpu: GuestCpu64;
	readonly mem: GuestPageWalker64;
	readonly trap: InstalledTrap64;
	private savedUsThisCall = 0;

	constructor(cpu: GuestCpu64, mem: GuestPageWalker64, trap: InstalledTrap64) {
		this.cpu = cpu;
		this.mem = mem;
		this.trap = trap;
	}

	// Microsoft x64 ABI: RCX, RDX, R8, R9, then [RSP + 0x28 + (index - 4) * 8].
	readArg(index: number): bigint | null {
		if (index < 0) return null;
		if (index === 0) return this.cpu.getReg(REG64.RCX);
		if (index === 1) return this.cpu.getReg(REG64.RDX);
		if (index === 2) return this.cpu.getReg(REG64.R8);
		if (index === 3) return this.cpu.getReg(REG64.R9);
		const rsp = this.cpu.getReg(REG64.RSP);
		const stackAddr = (rsp + 0x28n + BigInt((index - 4) * 8)) & MASK64;
		return this.mem.readU64(stackAddr);
	}

	readArg32(index: number): number | null {
		const v = this.readArg(index);
		return v === null ? null : Number(v & 0xFFFFFFFFn);
	}

	setReturnValue(value: bigint): void {
		this.cpu.setReg(REG64.RAX, value & MASK64);
	}

	// Pops return RIP from [RSP], advances RSP by 8, and optionally sets RAX.
	returnToCaller(returnValue?: bigint): boolean {
		const rsp = this.cpu.getReg(REG64.RSP);
		const returnRip = this.mem.readU64(rsp);
		if (returnRip === null) {
			return false;
		}
		if (returnValue !== undefined) {
			this.cpu.setReg(REG64.RAX, returnValue & MASK64);
		}
		this.cpu.setRip(returnRip);
		this.cpu.setReg(REG64.RSP, (rsp + 8n) & MASK64);
		return true;
	}

	recordSavedUs(us: number): void {
		if (us > 0 && Number.isFinite(us)) {
			this.savedUsThisCall += us;
		}
	}

	consumeSavedUs(): number {
		const v = this.savedUsThisCall;
		this.savedUsThisCall = 0;
		return v;
	}
}

export type Hle64Handler = (ctx: Hle64CallContext) => Hle64Action;

export interface Hle64TrapSpec {
	readonly moduleName: string;
	readonly exportName: string;
	readonly handler: Hle64Handler;
	readonly userMode?: boolean;
}

export interface Hle64TrapStats {
	hits: number;
	declines: number;
	retries: number;
	savedUs: number;
}

export interface InstalledTrap64 {
	readonly key: string;
	readonly moduleName: string;
	readonly exportName: string;
	readonly va: bigint;
	readonly pa: bigint;
	readonly cr3: bigint;
	readonly originalBytes: Uint8Array;
	readonly trapBytes: Uint8Array;
	readonly userMode: boolean;
	readonly handler: Hle64Handler;
	readonly stats: Hle64TrapStats;
	active: boolean;
}

export interface Hle64Telemetry {
	readonly totalHits: number;
	readonly totalDeclines: number;
	readonly totalRetries: number;
	readonly totalSavedUs: number;
	readonly rustWasmHits: number;
	readonly perTrap: Record<string, Hle64TrapStats>;
}

export type GuestHle64Profile = 'win11' | 'nt52' | 'auto';

export function isNt52GuestHint(hint?: string | null): boolean {
	if (!hint) return false;
	return /winxp[-_ ]?x64|xp[-_ ]?x64|nt52|nt5\.2|2003.*x64/i.test(hint);
}

export interface GuestKernelHle64Options {
	readonly trapOpcode?: Uint8Array;
	readonly qpcFrequencyHz?: bigint;
	readonly qpcInitialTicks?: bigint;
	readonly qpcStepTicks?: bigint;
	readonly maxBootSleepMs?: number;
	readonly maxDebugLogEntries?: number;
	readonly profile?: GuestHle64Profile;
	readonly registerDefaultWin11Traps?: boolean;
	readonly registerDefaultNt52Traps?: boolean;
	readonly dwmCompositionEnabled?: boolean;
	readonly dwmColorizationColor?: number;
	readonly dwmOpaqueBlend?: boolean;
}

export interface DebugPrintRecord64 {
	readonly componentId: number;
	readonly level: number;
	readonly format: string;
}

function normalizeModuleName(name: string): string {
	return name.trim().toLowerCase();
}

export class GuestKernelHle64 {
	readonly phys: GuestPhysMemory64;
	readonly trapOpcode: Uint8Array;
	readonly qpcFrequencyHz: bigint;
	readonly qpcStepTicks: bigint;
	readonly maxBootSleepMs: number;
	readonly maxDebugLogEntries: number;
	readonly dwmCompositionEnabled: boolean;
	readonly dwmColorizationColor: number;
	readonly dwmOpaqueBlend: boolean;
	readonly profile: GuestHle64Profile;

	readonly shellHookWindows = new Set<bigint>();
	taskmanWindow = 0n;
	progmanWindow = 0n;

	private qpcCounter: bigint;
	private activeTrapCount = 0;
	private balloonsBlocked = 0;
	private rustWasmHits = 0;
	private appBarState = BigInt(ABS64_ALWAYSONTOP);
	private appBarEdge = ABE64_BOTTOM;
	private appBarRect: [number, number, number, number] = [0, 728, 1024, 768];
	private cursor64 = { visible: false, x: 0, y: 0, shapeSerial: 0, moveCount: 0 };
	private readonly specs = new Map<string, Hle64TrapSpec>();
	private readonly trapsByVa = new Map<bigint, InstalledTrap64>();
	private readonly debugLog: DebugPrintRecord64[] = [];
	private readonly dwmAttrs = new Map<string, Uint8Array>();
	private hotDwm: HotDwmDesktopManager | null = null;
	private hotShell: HotExplorerShell | null = null;
	private readonly hotDwmWindows = new Set<bigint>();

	constructor(phys: GuestPhysMemory64, options: GuestKernelHle64Options = {}) {
		this.phys = phys;
		const opcode = options.trapOpcode ?? TRAP_OPCODE_UD2;
		if (opcode.length === 0) {
			throw new Error('trapOpcode must contain at least 1 byte');
		}
		this.trapOpcode = new Uint8Array(opcode);
		this.qpcFrequencyHz = options.qpcFrequencyHz ?? DEFAULT_QPC_FREQUENCY_HZ;
		this.qpcCounter = options.qpcInitialTicks ?? 1000n;
		this.qpcStepTicks = options.qpcStepTicks ?? DEFAULT_QPC_STEP_TICKS;
		this.maxBootSleepMs = options.maxBootSleepMs ?? 5000;
		this.maxDebugLogEntries = options.maxDebugLogEntries ?? 256;
		this.dwmCompositionEnabled = options.dwmCompositionEnabled ?? false;
		this.dwmColorizationColor = (options.dwmColorizationColor ?? DWM64_DEFAULT_COLORIZATION_COLOR) >>> 0;
		this.dwmOpaqueBlend = options.dwmOpaqueBlend ?? true;

		this.profile = options.profile ?? 'auto';
		if (this.profile === 'nt52') {
			// NT 5.2 x64 stays kernel-only so hot user-mode ntdll/msvcrt/kernel32/shell32/user32
			// paths never hit UD2 traps (mirroring rust/crates/vibe-dev/src/hle64.rs:1509-1548).
			if (options.registerDefaultNt52Traps !== false) {
				this.registerDefaultNt52Traps();
			}
		} else {
			if (options.registerDefaultWin11Traps !== false) {
				this.registerDefaultWin11Traps();
			}
			if (options.registerDefaultNt52Traps ?? (options.registerDefaultWin11Traps !== false)) {
				this.registerDefaultNt52Traps();
			}
		}
	}

	static trapKey(moduleName: string, exportName: string): string {
		return `${normalizeModuleName(moduleName)}!${exportName}`;
	}

	registerSpec(spec: Hle64TrapSpec): void {
		const key = GuestKernelHle64.trapKey(spec.moduleName, spec.exportName);
		this.specs.set(key, spec);
	}

	getSpec(moduleName: string, exportName: string): Hle64TrapSpec | undefined {
		return this.specs.get(GuestKernelHle64.trapKey(moduleName, exportName));
	}

	isActive(): boolean {
		return this.activeTrapCount > 0;
	}

	getBalloonsBlocked(): number {
		return this.balloonsBlocked;
	}

	getCursorState64(): { visible: boolean; x: number; y: number; shapeSerial: number; moveCount: number } {
		return { ...this.cursor64 };
	}

	private getHotDwm(): HotDwmDesktopManager | null {
		if (this.hotDwm !== null) return this.hotDwm;
		const dm = HotDwmDesktopManager.create(HOT_DWM_API_EDITION.Windows7, 1920, 1080);
		if (dm === null) return null;
		dm.enableComposition(this.dwmCompositionEnabled ? 1 : 0);
		this.hotDwm = dm;
		return dm;
	}

	private ensureHotDwmWindow(dm: HotDwmDesktopManager, hwnd: bigint): void {
		const key = hwnd & MASK64;
		if (key === 0n || this.hotDwmWindows.has(key)) return;
		dm.registerWindow(key, 0, 0, 800, 600, 0);
		this.hotDwmWindows.add(key);
	}

	private getHotShell(): HotExplorerShell | null {
		if (this.hotShell !== null) return this.hotShell;
		const shell = HotExplorerShell.create(HOT_EXPLORER_EDITION.Win11, 1920, 1080, 96);
		if (shell === null) return null;
		this.hotShell = shell;
		return shell;
	}

	private destroyHotBridges(): void {
		if (this.hotDwm !== null) {
			this.hotDwm.destroy();
			this.hotDwm = null;
		}
		if (this.hotShell !== null) {
			this.hotShell.destroy();
			this.hotShell = null;
		}
		this.hotDwmWindows.clear();
	}

	onReset(): void {
		this.trapsByVa.clear();
		this.activeTrapCount = 0;
		this.debugLog.length = 0;
		this.dwmAttrs.clear();
		this.destroyHotBridges();
		this.shellHookWindows.clear();
		this.taskmanWindow = 0n;
		this.progmanWindow = 0n;
		this.balloonsBlocked = 0;
		this.rustWasmHits = 0;
		this.appBarState = BigInt(ABS64_ALWAYSONTOP);
		this.appBarEdge = ABE64_BOTTOM;
		this.appBarRect = [0, 728, 1024, 768];
		this.cursor64 = { visible: false, x: 0, y: 0, shapeSerial: 0, moveCount: 0 };
	}

	onRestore(): void {
		this.trapsByVa.clear();
		this.activeTrapCount = 0;
		this.debugLog.length = 0;
		this.dwmAttrs.clear();
		this.destroyHotBridges();
		this.shellHookWindows.clear();
		this.taskmanWindow = 0n;
		this.progmanWindow = 0n;
		this.balloonsBlocked = 0;
		this.rustWasmHits = 0;
		this.appBarState = BigInt(ABS64_ALWAYSONTOP);
		this.appBarEdge = ABE64_BOTTOM;
		this.appBarRect = [0, 728, 1024, 768];
		this.cursor64 = { visible: false, x: 0, y: 0, shapeSerial: 0, moveCount: 0 };
	}

	getDebugLog(): readonly DebugPrintRecord64[] {
		return this.debugLog;
	}

	clearDebugLog(): void {
		this.debugLog.length = 0;
	}

	advanceQpc(ticks = this.qpcStepTicks): bigint {
		this.qpcCounter = (this.qpcCounter + ticks) & MASK64;
		return this.qpcCounter;
	}

	registerDefaultWin11Traps(): void {
		const stallHandler: Hle64Handler = (ctx) => {
			const us = ctx.readArg32(0) ?? 0;
			ctx.recordSavedUs(us);
			return { kind: 'return', value: 0n };
		};

		const qpcHandler: Hle64Handler = (ctx) => {
			const freqPtr = ctx.readArg(0);
			if (freqPtr !== null && freqPtr !== 0n) {
				if (!ctx.mem.writeU64(freqPtr, this.qpcFrequencyHz, { write: true })) {
					return { kind: 'decline' };
				}
			}
			const now = this.advanceQpc();
			return { kind: 'return', value: now };
		};

		const ciSuccessHandler: Hle64Handler = (ctx) => {
			ctx.recordSavedUs(250);
			return { kind: 'return', value: STATUS_SUCCESS };
		};

		const newdevSilentTrueHandler: Hle64Handler = (ctx) => {
			ctx.recordSavedUs(50_000);
			return { kind: 'return', value: 1n };
		};

		const dbgPrintExHandler: Hle64Handler = (ctx) => {
			const componentId = ctx.readArg32(0) ?? 0;
			const level = ctx.readArg32(1) ?? 0;
			const fmtPtr = ctx.readArg(2) ?? 0n;
			const format = fmtPtr !== 0n ? (ctx.mem.readCString(fmtPtr, 256) ?? '') : '';
			if (this.debugLog.length >= this.maxDebugLogEntries) {
				this.debugLog.shift();
			}
			this.debugLog.push({ componentId, level, format });
			ctx.recordSavedUs(5);
			return { kind: 'return', value: STATUS_SUCCESS };
		};

		const kdNotPresentHandler: Hle64Handler = (ctx) => {
			ctx.recordSavedUs(10);
			return { kind: 'return', value: 1n };
		};

		const sleepHandler: Hle64Handler = (ctx) => {
			const ms = ctx.readArg32(0) ?? 0;
			const boundedMs = Math.min(ms, this.maxBootSleepMs);
			ctx.recordSavedUs(boundedMs * 1000);
			return { kind: 'return', value: 0n };
		};

		const ntDelayExecutionHandler: Hle64Handler = (ctx) => {
			const intervalPtr = ctx.readArg(1);
			if (intervalPtr === null || intervalPtr === 0n) {
				return { kind: 'decline' };
			}
			const interval = ctx.mem.readI64(intervalPtr);
			if (interval === null) {
				return { kind: 'decline' };
			}
			// Negative NT interval is a relative delay in 100-nanosecond ticks.
			if (interval < 0n) {
				const us = Number(-interval / 10n);
				const cappedUs = Math.min(us, this.maxBootSleepMs * 1000);
				ctx.recordSavedUs(cappedUs);
			}
			return { kind: 'return', value: STATUS_SUCCESS };
		};

		this.registerSpec({
			moduleName: 'ntoskrnl.exe',
			exportName: 'KeStallExecutionProcessor',
			handler: stallHandler,
		});
		this.registerSpec({
			moduleName: 'hal.dll',
			exportName: 'KeStallExecutionProcessor',
			handler: stallHandler,
		});
		this.registerSpec({
			moduleName: 'ntoskrnl.exe',
			exportName: 'KeQueryPerformanceCounter',
			handler: qpcHandler,
		});
		this.registerSpec({
			moduleName: 'ci.dll',
			exportName: 'CiValidateImageHeader',
			handler: ciSuccessHandler,
		});
		this.registerSpec({
			moduleName: 'ci.dll',
			exportName: 'CiCheckSignedFile',
			handler: ciSuccessHandler,
		});
		this.registerSpec({
			moduleName: 'newdev.dll',
			exportName: 'ClientSideInstall',
			handler: newdevSilentTrueHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'newdev.dll',
			exportName: 'InstallNewDevice',
			handler: newdevSilentTrueHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'newdev.dll',
			exportName: 'DiInstallDevice',
			handler: newdevSilentTrueHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'ntoskrnl.exe',
			exportName: 'DbgPrintEx',
			handler: dbgPrintExHandler,
		});
		this.registerSpec({
			moduleName: 'ntoskrnl.exe',
			exportName: 'KdRefreshDebuggerNotPresent',
			handler: kdNotPresentHandler,
		});
		this.registerSpec({
			moduleName: 'kernelbase.dll',
			exportName: 'Sleep',
			handler: sleepHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'kernel32.dll',
			exportName: 'Sleep',
			handler: sleepHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'ntdll.dll',
			exportName: 'NtDelayExecution',
			handler: ntDelayExecutionHandler,
			userMode: true,
		});

		// dwmapi.dll 64-bit user-mode fast paths
		const dwmIsCompositionEnabledHandler: Hle64Handler = (ctx) => {
			const pfEnabled = ctx.readArg(0);
			if (pfEnabled === null || pfEnabled === 0n) {
				return { kind: 'return', value: E_INVALIDARG_64 };
			}
			let enabled = this.dwmCompositionEnabled;
			const dm = this.getHotDwm();
			if (dm !== null) {
				const hotEnabled = dm.isCompositionEnabled();
				if (hotEnabled !== null) {
					this.rustWasmHits += 1;
					enabled = hotEnabled;
				}
			}
			if (!ctx.mem.writeU32(pfEnabled, enabled ? 1 : 0, { write: true })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(20);
			return { kind: 'return', value: S_OK_64 };
		};

		const dwmExtendFrameHandler: Hle64Handler = (ctx) => {
			const hwnd = ctx.readArg(0) ?? 0n;
			const pMarInset = ctx.readArg(1) ?? 0n;
			if (hwnd === 0n || pMarInset === 0n) {
				return { kind: 'return', value: E_INVALIDARG_64 };
			}
			const dm = this.getHotDwm();
			if (dm !== null) {
				const raw = ctx.mem.readBytes(pMarInset, 16);
				if (raw !== null) {
					const dv = new DataView(raw.buffer, raw.byteOffset, 16);
					const left = dv.getInt32(0, true);
					const right = dv.getInt32(4, true);
					const top = dv.getInt32(8, true);
					const bottom = dv.getInt32(12, true);
					this.ensureHotDwmWindow(dm, hwnd);
					const hr = dm.extendFrameIntoClientArea(hwnd, left, right, top, bottom);
					if (hr !== null) {
						this.rustWasmHits += 1;
						ctx.recordSavedUs(50);
						return { kind: 'return', value: this.dwmCompositionEnabled ? BigInt(hr >>> 0) : S_OK_64 };
					}
				}
			}
			ctx.recordSavedUs(50);
			return { kind: 'return', value: S_OK_64 };
		};

		const dwmEnableBlurBehindHandler: Hle64Handler = (ctx) => {
			const hwnd = ctx.readArg(0) ?? 0n;
			const pBlurBehind = ctx.readArg(1) ?? 0n;
			if (hwnd === 0n || pBlurBehind === 0n) {
				return { kind: 'return', value: E_INVALIDARG_64 };
			}
			ctx.recordSavedUs(100);
			return { kind: 'return', value: S_OK_64 };
		};

		const dwmSetWindowAttributeHandler: Hle64Handler = (ctx) => {
			const hwnd = ctx.readArg(0) ?? 0n;
			const dwAttribute = ctx.readArg32(1) ?? 0;
			const pvAttribute = ctx.readArg(2) ?? 0n;
			const cbAttribute = ctx.readArg32(3) ?? 0;
			if (hwnd === 0n || pvAttribute === 0n || cbAttribute === 0 || cbAttribute > DWM64_MAX_ATTR_BYTES) {
				return { kind: 'return', value: E_INVALIDARG_64 };
			}
			const raw = ctx.mem.readBytes(pvAttribute, cbAttribute);
			if (raw === null) {
				return { kind: 'decline' };
			}
			if (this.dwmAttrs.size >= DWM64_ATTR_CACHE_LIMIT) {
				this.dwmAttrs.clear();
			}
			this.dwmAttrs.set(`${hwnd.toString(16)}:${dwAttribute >>> 0}`, raw);
			const dm = this.getHotDwm();
			if (dm !== null && cbAttribute === 4) {
				const valU32 = new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
				this.ensureHotDwmWindow(dm, hwnd);
				const hr = dm.setWindowAttribute(hwnd, dwAttribute, valU32, HOT_DWM_ATTR_KIND.U32);
				if (hr !== null) {
					this.rustWasmHits += 1;
				}
			}
			ctx.recordSavedUs(30);
			return { kind: 'return', value: S_OK_64 };
		};

		const dwmGetWindowAttributeHandler: Hle64Handler = (ctx) => {
			const hwnd = ctx.readArg(0) ?? 0n;
			const dwAttribute = ctx.readArg32(1) ?? 0;
			const pvAttribute = ctx.readArg(2) ?? 0n;
			const cbAttribute = ctx.readArg32(3) ?? 0;
			if (hwnd === 0n || pvAttribute === 0n || cbAttribute === 0 || cbAttribute > DWM64_MAX_ATTR_BYTES) {
				return { kind: 'return', value: E_INVALIDARG_64 };
			}
			let out: Uint8Array | null = null;
			const dm = this.getHotDwm();
			if (dm !== null) {
				this.ensureHotDwmWindow(dm, hwnd);
				const res = dm.getWindowAttribute(hwnd, dwAttribute);
				if (res !== null) {
					this.rustWasmHits += 1;
					if (res.hr === 0 && res.attr !== null) {
						if (res.attr.kind === 'rect' && cbAttribute >= 16) {
							out = new Uint8Array(cbAttribute);
							const dv = new DataView(out.buffer);
							dv.setInt32(0, res.attr.value.left, true);
							dv.setInt32(4, res.attr.value.top, true);
							dv.setInt32(8, res.attr.value.right, true);
							dv.setInt32(12, res.attr.value.bottom, true);
						} else if (
							(res.attr.kind === 'bool' || res.attr.kind === 'u32' || res.attr.kind === 'color') &&
							cbAttribute >= 4
						) {
							out = new Uint8Array(cbAttribute);
							const outVal = res.attr.kind === 'bool' ? (res.attr.value ? 1 : 0) : (res.attr.value >>> 0);
							new DataView(out.buffer).setUint32(0, outVal, true);
						}
					}
				}
			}
			if (out === null) {
				const cached = this.dwmAttrs.get(`${hwnd.toString(16)}:${dwAttribute >>> 0}`);
				if (cached !== undefined && cached.length === cbAttribute) {
					out = cached;
				} else {
					out = new Uint8Array(cbAttribute);
					if (dwAttribute === DWMWA64_NCRENDERING_ENABLED && cbAttribute >= 4) {
						new DataView(out.buffer).setUint32(0, this.dwmCompositionEnabled ? 1 : 0, true);
					}
				}
			}
			if (!ctx.mem.writeBytes(pvAttribute, out, { write: true })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(30);
			return { kind: 'return', value: S_OK_64 };
		};

		const dwmDefWindowProcHandler: Hle64Handler = (ctx) => {
			const hwnd = ctx.readArg(0) ?? 0n;
			const msg = ctx.readArg32(1) ?? 0;
			const wparam = ctx.readArg32(2) ?? 0;
			const lparam = (ctx.readArg32(3) ?? 0) | 0;
			const plResult = ctx.readArg(4) ?? 0n;
			const dm = this.getHotDwm();
			if (dm !== null) {
				if (hwnd !== 0n) {
					this.ensureHotDwmWindow(dm, hwnd);
				}
				const res = dm.defWindowProc(hwnd, msg, wparam, lparam);
				if (res !== null) {
					this.rustWasmHits += 1;
					if (res.handled && plResult !== 0n) {
						if (!ctx.mem.writeU64(plResult, BigInt.asUintN(64, BigInt(res.lresult)), { write: true })) {
							return { kind: 'decline' };
						}
					}
					ctx.recordSavedUs(10);
					return { kind: 'return', value: res.handled ? 1n : 0n };
				}
			}
			ctx.recordSavedUs(10);
			return { kind: 'return', value: 0n };
		};

		const dwmGetColorizationColorHandler: Hle64Handler = (ctx) => {
			const pcrColorization = ctx.readArg(0) ?? 0n;
			const pfOpaqueBlend = ctx.readArg(1) ?? 0n;
			if (pcrColorization === 0n || pfOpaqueBlend === 0n) {
				return { kind: 'return', value: E_INVALIDARG_64 };
			}
			if (
				!ctx.mem.writeU32(pcrColorization, this.dwmColorizationColor, { write: true }) ||
				!ctx.mem.writeU32(pfOpaqueBlend, this.dwmOpaqueBlend ? 1 : 0, { write: true })
			) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(20);
			return { kind: 'return', value: S_OK_64 };
		};

		const dwmFlushHandler: Hle64Handler = (ctx) => {
			ctx.recordSavedUs(16_000);
			return { kind: 'return', value: S_OK_64 };
		};

		for (const [exportName, handler] of [
			['DwmIsCompositionEnabled', dwmIsCompositionEnabledHandler],
			['DwmExtendFrameIntoClientArea', dwmExtendFrameHandler],
			['DwmEnableBlurBehindWindow', dwmEnableBlurBehindHandler],
			['DwmGetWindowAttribute', dwmGetWindowAttributeHandler],
			['DwmSetWindowAttribute', dwmSetWindowAttributeHandler],
			['DwmDefWindowProc', dwmDefWindowProcHandler],
			['DwmGetColorizationColor', dwmGetColorizationColorHandler],
			['DwmFlush', dwmFlushHandler],
		] as const) {
			this.registerSpec({
				moduleName: 'dwmapi.dll',
				exportName,
				handler,
				userMode: true,
			});
		}

		// shell32.dll 64-bit user-mode handlers: Shell_NotifyIconW/A and SHAppBarMessage
		const makeShellNotifyIconHandler = (wide: boolean): Hle64Handler => (ctx) => {
			const dwMessage = ctx.readArg32(0);
			const lpData = ctx.readArg(1);
			if (dwMessage === null || lpData === null || lpData === 0n) {
				return { kind: 'decline' };
			}
			const cbSize = ctx.mem.readU32((lpData + BigInt(NID64_CBSIZE)) & MASK64);
			if (cbSize === null || cbSize < 0x20) {
				return { kind: 'decline' };
			}
			const hwnd = ctx.mem.readU64((lpData + BigInt(NID64_HWND)) & MASK64) ?? 0n;
			const uid = ctx.mem.readU32((lpData + BigInt(NID64_UID)) & MASK64) ?? 0;
			const uFlags = ctx.mem.readU32((lpData + BigInt(NID64_UFLAGS)) & MASK64);
			if (uFlags === null) {
				return { kind: 'decline' };
			}

			const shell = this.getHotShell();
			if (shell !== null) {
				const hotRes = shell.notifyIcon({
					message: dwMessage,
					ownerHwnd: hwnd,
					uid,
					flags: uFlags,
				});
				if (hotRes !== null) {
					this.rustWasmHits += 1;
				}
			}

			if ((uFlags & NIF64_BALLOON_MASK) === 0) {
				return { kind: 'decline' };
			}

			const newFlags = (uFlags & ~NIF64_BALLOON_MASK) >>> 0;
			if (dwMessage === NIM64_MODIFY && newFlags === 0) {
				this.balloonsBlocked += 1;
				ctx.recordSavedUs(500);
				return { kind: 'return', value: 1n };
			}

			const hasV2 = wide ? cbSize >= NID64_W_V2_SIZE : cbSize >= NID64_A_V2_SIZE;
			const szInfoOff = wide ? NID64_W_SZINFO : NID64_A_SZINFO;
			const szInfoLen = wide ? NID64_W_SZINFO_LEN : NID64_A_SZINFO_LEN;
			const szTitleOff = wide ? NID64_W_SZINFOTITLE : NID64_A_SZINFOTITLE;
			const szTitleLen = wide ? NID64_W_SZINFOTITLE_LEN : NID64_A_SZINFOTITLE_LEN;
			const dwInfoFlagsOff = wide ? NID64_W_DWINFOFLAGS : NID64_A_DWINFOFLAGS;

			if (!ctx.mem.writeU32((lpData + BigInt(NID64_UFLAGS)) & MASK64, newFlags, { write: true })) {
				return { kind: 'decline' };
			}
			if (hasV2) {
				ctx.mem.writeBytes((lpData + BigInt(szInfoOff)) & MASK64, new Uint8Array(szInfoLen), { write: true });
				ctx.mem.writeBytes((lpData + BigInt(szTitleOff)) & MASK64, new Uint8Array(szTitleLen), { write: true });
				ctx.mem.writeU32((lpData + BigInt(dwInfoFlagsOff)) & MASK64, 0, { write: true });
			}
			this.balloonsBlocked += 1;
			return { kind: 'decline' };
		};

		const shAppBarMessageHandler: Hle64Handler = (ctx) => {
			const dwMessage = ctx.readArg32(0);
			const pData = ctx.readArg(1);
			if (dwMessage === null) {
				return { kind: 'decline' };
			}
			if (pData === null || pData === 0n) {
				return { kind: 'return', value: 0n };
			}
			if (dwMessage > ABM64_SETAUTOHIDEBAREX) {
				return { kind: 'decline' };
			}

			const shell = this.getHotShell();
			if (shell !== null) {
				const cbSize = ctx.mem.readU32((pData + BigInt(ABD64_CBSIZE)) & MASK64) ?? 0;
				const hwnd = ctx.mem.readU64((pData + BigInt(ABD64_HWND)) & MASK64) ?? 0n;
				const callbackMessage = ctx.mem.readU32((pData + BigInt(ABD64_UCALLBACKMESSAGE)) & MASK64) ?? 0;
				const edge = ctx.mem.readU32((pData + BigInt(ABD64_UEDGE)) & MASK64) ?? 0;
				const rcBytes = ctx.mem.readBytes((pData + BigInt(ABD64_RC)) & MASK64, 16);
				const rect = { left: 0, top: 0, right: 0, bottom: 0 };
				if (rcBytes !== null) {
					const dv = new DataView(rcBytes.buffer, rcBytes.byteOffset, 16);
					rect.left = dv.getInt32(0, true);
					rect.top = dv.getInt32(4, true);
					rect.right = dv.getInt32(8, true);
					rect.bottom = dv.getInt32(12, true);
				}
				const lpRaw = cbSize >= ABD64_SIZE ? (ctx.mem.readU64((pData + BigInt(ABD64_LPARAM)) & MASK64) ?? 0n) : 0n;
				const lparam = Number(lpRaw & 0xFFFFFFFFn) | 0;
				const res = shell.appBarMessage(dwMessage, hwnd, edge, rect, callbackMessage, lparam);
				if (res !== null) {
					this.rustWasmHits += 1;
					if (dwMessage === ABM64_GETTASKBARPOS) {
						const buf = new Uint8Array(20);
						const dv = new DataView(buf.buffer);
						dv.setUint32(0, this.appBarEdge >>> 0, true);
						dv.setInt32(4, res.rect.left, true);
						dv.setInt32(8, res.rect.top, true);
						dv.setInt32(12, res.rect.right, true);
						dv.setInt32(16, res.rect.bottom, true);
						if (!ctx.mem.writeBytes((pData + BigInt(ABD64_UEDGE)) & MASK64, buf, { write: true })) {
							return { kind: 'decline' };
						}
					} else if (dwMessage === ABM64_QUERYPOS || dwMessage === ABM64_SETPOS) {
						const buf = new Uint8Array(16);
						const dv = new DataView(buf.buffer);
						dv.setInt32(0, res.rect.left, true);
						dv.setInt32(4, res.rect.top, true);
						dv.setInt32(8, res.rect.right, true);
						dv.setInt32(12, res.rect.bottom, true);
						if (!ctx.mem.writeBytes((pData + BigInt(ABD64_RC)) & MASK64, buf, { write: true })) {
							return { kind: 'decline' };
						}
						if (dwMessage === ABM64_SETPOS && edge <= ABE64_BOTTOM) {
							this.appBarEdge = edge;
						}
					} else if (dwMessage === ABM64_SETSTATE && cbSize >= ABD64_SIZE) {
						this.appBarState = lpRaw & BigInt(ABS64_AUTOHIDE | ABS64_ALWAYSONTOP);
					}
					ctx.recordSavedUs(60);
					return { kind: 'return', value: BigInt(res.result >>> 0) };
				}
			}

			switch (dwMessage) {
				case ABM64_GETSTATE:
					ctx.recordSavedUs(50);
					return { kind: 'return', value: this.appBarState };

				case ABM64_GETAUTOHIDEBAR:
				case ABM64_GETAUTOHIDEBAREX:
					ctx.recordSavedUs(50);
					return { kind: 'return', value: 0n };

				case ABM64_GETTASKBARPOS: {
					const buf = new Uint8Array(20);
					const dv = new DataView(buf.buffer);
					dv.setUint32(0, this.appBarEdge >>> 0, true);
					dv.setInt32(4, this.appBarRect[0], true);
					dv.setInt32(8, this.appBarRect[1], true);
					dv.setInt32(12, this.appBarRect[2], true);
					dv.setInt32(16, this.appBarRect[3], true);
					if (!ctx.mem.writeBytes((pData + BigInt(ABD64_UEDGE)) & MASK64, buf, { write: true })) {
						return { kind: 'decline' };
					}
					ctx.recordSavedUs(80);
					return { kind: 'return', value: 1n };
				}

				case ABM64_SETSTATE: {
					const cbSize = ctx.mem.readU32((pData + BigInt(ABD64_CBSIZE)) & MASK64);
					if (cbSize !== null && cbSize >= ABD64_SIZE) {
						const lp = ctx.mem.readU64((pData + BigInt(ABD64_LPARAM)) & MASK64);
						if (lp !== null) {
							this.appBarState = lp & BigInt(ABS64_AUTOHIDE | ABS64_ALWAYSONTOP);
						}
					}
					ctx.recordSavedUs(50);
					return { kind: 'return', value: 1n };
				}

				case ABM64_SETPOS: {
					const edge = ctx.mem.readU32((pData + BigInt(ABD64_UEDGE)) & MASK64);
					const rcBytes = ctx.mem.readBytes((pData + BigInt(ABD64_RC)) & MASK64, 16);
					if (edge !== null && edge <= ABE64_BOTTOM) {
						this.appBarEdge = edge;
					}
					if (rcBytes !== null) {
						const dv = new DataView(rcBytes.buffer, rcBytes.byteOffset, 16);
						const left = dv.getInt32(0, true);
						const top = dv.getInt32(4, true);
						const right = dv.getInt32(8, true);
						const bottom = dv.getInt32(12, true);
						if (right > left && bottom > top) {
							this.appBarRect = [left, top, right, bottom];
						}
					}
					ctx.recordSavedUs(80);
					return { kind: 'return', value: 1n };
				}

				case ABM64_NEW:
				case ABM64_REMOVE:
				case ABM64_QUERYPOS:
				case ABM64_ACTIVATE:
				case ABM64_SETAUTOHIDEBAR:
				case ABM64_WINDOWPOSCHANGED:
				case ABM64_SETAUTOHIDEBAREX:
					ctx.recordSavedUs(50);
					return { kind: 'return', value: 1n };

				default:
					return { kind: 'decline' };
			}
		};

		this.registerSpec({
			moduleName: 'shell32.dll',
			exportName: 'Shell_NotifyIconW',
			handler: makeShellNotifyIconHandler(true),
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'shell32.dll',
			exportName: 'Shell_NotifyIconA',
			handler: makeShellNotifyIconHandler(false),
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'shell32.dll',
			exportName: 'SHAppBarMessage',
			handler: shAppBarMessageHandler,
			userMode: true,
		});

		// user32.dll 64-bit explorer shell window registration handlers
		const registerShellHookWindowHandler: Hle64Handler = (ctx) => {
			const hwnd = ctx.readArg(0) ?? 0n;
			if (hwnd === 0n) {
				return { kind: 'return', value: 0n };
			}
			this.shellHookWindows.add(hwnd);
			ctx.recordSavedUs(40);
			return { kind: 'return', value: 1n };
		};

		const setTaskmanWindowHandler: Hle64Handler = (ctx) => {
			this.taskmanWindow = ctx.readArg(0) ?? 0n;
			ctx.recordSavedUs(40);
			return { kind: 'return', value: 1n };
		};

		const setProgmanWindowHandler: Hle64Handler = (ctx) => {
			this.progmanWindow = ctx.readArg(0) ?? 0n;
			ctx.recordSavedUs(40);
			return { kind: 'return', value: 1n };
		};

		this.registerSpec({
			moduleName: 'user32.dll',
			exportName: 'RegisterShellHookWindow',
			handler: registerShellHookWindowHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'user32.dll',
			exportName: 'SetTaskmanWindow',
			handler: setTaskmanWindowHandler,
			userMode: true,
		});
		this.registerSpec({
			moduleName: 'user32.dll',
			exportName: 'SetProgmanWindow',
			handler: setProgmanWindowHandler,
			userMode: true,
		});

		// 64-bit win32k software cursor suppression traps: always return SPS_ACCEPT_NOEXCLUDE (2)
		// from EngSetPointerShape and swallow EngMovePointer so x64 Windows 7/8.1/10/11 guests
		// never paint ghost software mice into VRAM or burn CPU on cursor save-under/blit loops.
		const SPS64_ACCEPT_NOEXCLUDE = 2n;
		const engSetPointerShape64Handler: Hle64Handler = (ctx) => {
			const psoMask = ctx.readArg(1) ?? 0n;
			const psoColor = ctx.readArg(2) ?? 0n;
			const x = (ctx.readArg32(6) ?? 0) | 0;
			const y = (ctx.readArg32(7) ?? 0) | 0;
			if (psoMask === 0n && psoColor === 0n) {
				this.cursor64.visible = false;
			} else {
				this.cursor64.visible = x !== -1;
				if (x !== -1) {
					this.cursor64.x = x;
					this.cursor64.y = y;
				}
			}
			this.cursor64.shapeSerial += 1;
			ctx.recordSavedUs(25);
			return { kind: 'return', value: SPS64_ACCEPT_NOEXCLUDE };
		};
		const engMovePointer64Handler: Hle64Handler = (ctx) => {
			const x = (ctx.readArg32(1) ?? 0) | 0;
			const y = (ctx.readArg32(2) ?? 0) | 0;
			if (x === -1) {
				this.cursor64.visible = false;
			} else {
				this.cursor64.visible = true;
				this.cursor64.x = x;
				this.cursor64.y = y;
			}
			this.cursor64.moveCount += 1;
			ctx.recordSavedUs(12);
			return { kind: 'return', value: 0n };
		};
		for (const win32kMod of ['win32k.sys', 'win32kfull.sys', 'win32kbase.sys']) {
			this.registerSpec({
				moduleName: win32kMod,
				exportName: 'EngSetPointerShape',
				handler: engSetPointerShape64Handler,
			});
			this.registerSpec({
				moduleName: win32kMod,
				exportName: 'EngMovePointer',
				handler: engMovePointer64Handler,
			});
		}

		// Hot user-mode bulk memory & string HRT handlers (ntdll.dll, msvcrt.dll, kernel32.dll).
		// Every handler probes all touched pages before mutating RAM so page faults decline cleanly.
		const MAX_BULK64_BYTES = 16 * 1024 * 1024;
		const readSafeLen = (raw: bigint | null): number | null => {
			if (raw === null || raw > BigInt(MAX_BULK64_BYTES)) return null;
			return Number(raw);
		};

		const rtlZeroMemoryHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const len = readSafeLen(ctx.readArg(1));
			if (dst === null || len === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.fillBytes(dst, 0, len, { write: true, user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: 0n };
		};

		const rtlFillMemoryHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const len = readSafeLen(ctx.readArg(1));
			const fill = ctx.readArg32(2);
			if (dst === null || len === null || fill === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.fillBytes(dst, fill & 0xFF, len, { write: true, user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: 0n };
		};

		const rtlMoveMemoryHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const src = ctx.readArg(1);
			const len = readSafeLen(ctx.readArg(2));
			if (dst === null || src === null || len === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.moveBytes(dst, src, len, { user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: 0n };
		};

		const crtMemsetHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const fill = ctx.readArg32(1);
			const len = readSafeLen(ctx.readArg(2));
			if (dst === null || fill === null || len === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.fillBytes(dst, fill & 0xFF, len, { write: true, user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: dst };
		};

		const crtMemcpyHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const src = ctx.readArg(1);
			const len = readSafeLen(ctx.readArg(2));
			if (dst === null || src === null || len === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.moveBytes(dst, src, len, { user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: dst };
		};

		const crtMemcmpHandler: Hle64Handler = (ctx) => {
			const a = ctx.readArg(0);
			const b = ctx.readArg(1);
			const len = readSafeLen(ctx.readArg(2));
			if (a === null || b === null || len === null) return { kind: 'decline' };
			const diff = ctx.mem.memcmpBytes(a, b, len, { user: ctx.cpu.getCpl() === 3 });
			if (diff === null) return { kind: 'decline' };
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: BigInt.asUintN(64, BigInt(diff | 0)) };
		};

		const crtStrlenHandler: Hle64Handler = (ctx) => {
			const s = ctx.readArg(0);
			if (s === null) return { kind: 'decline' };
			const len = ctx.mem.cStrLen(s, 0x100000, { user: ctx.cpu.getCpl() === 3 });
			if (len === null) return { kind: 'decline' };
			ctx.recordSavedUs(Math.max(1, len >>> 8));
			return { kind: 'return', value: BigInt(len) };
		};

		const crtWcslenHandler: Hle64Handler = (ctx) => {
			const s = ctx.readArg(0);
			if (s === null) return { kind: 'decline' };
			const len = ctx.mem.wStrLen(s, 0x80000, { user: ctx.cpu.getCpl() === 3 });
			if (len === null) return { kind: 'decline' };
			ctx.recordSavedUs(Math.max(1, len >>> 7));
			return { kind: 'return', value: BigInt(len) };
		};

		for (const mod of ['ntdll.dll', 'kernel32.dll']) {
			this.registerSpec({ moduleName: mod, exportName: 'RtlZeroMemory', handler: rtlZeroMemoryHandler, userMode: true });
			this.registerSpec({ moduleName: mod, exportName: 'RtlFillMemory', handler: rtlFillMemoryHandler, userMode: true });
			this.registerSpec({ moduleName: mod, exportName: 'RtlMoveMemory', handler: rtlMoveMemoryHandler, userMode: true });
			this.registerSpec({ moduleName: mod, exportName: 'RtlCopyMemory', handler: rtlMoveMemoryHandler, userMode: true });
		}
		for (const mod of ['ntdll.dll', 'msvcrt.dll']) {
			this.registerSpec({ moduleName: mod, exportName: 'memset', handler: crtMemsetHandler, userMode: true });
			this.registerSpec({ moduleName: mod, exportName: 'memcpy', handler: crtMemcpyHandler, userMode: true });
			this.registerSpec({ moduleName: mod, exportName: 'memmove', handler: crtMemcpyHandler, userMode: true });
			this.registerSpec({ moduleName: mod, exportName: 'memcmp', handler: crtMemcmpHandler, userMode: true });
			this.registerSpec({ moduleName: mod, exportName: 'strlen', handler: crtStrlenHandler, userMode: true });
			this.registerSpec({ moduleName: mod, exportName: 'wcslen', handler: crtWcslenHandler, userMode: true });
		}
	}

	// NT 5.2 x64 (Windows XP Professional x64 SP2 / Server 2003 x64) kernel and HAL HRT traps.
	// Adds HAL QPC forwarding, variadic DbgPrint, and CPL 0 ntoskrnl bulk memory/CRT fast paths.
	registerDefaultNt52Traps(): void {
		const stallHandler: Hle64Handler = (ctx) => {
			const us = ctx.readArg32(0) ?? 0;
			ctx.recordSavedUs(us);
			return { kind: 'return', value: 0n };
		};
		const qpcHandler: Hle64Handler = (ctx) => {
			const freqPtr = ctx.readArg(0);
			if (freqPtr !== null && freqPtr !== 0n) {
				if (!ctx.mem.writeU64(freqPtr, this.qpcFrequencyHz, { write: true })) {
					return { kind: 'decline' };
				}
			}
			return { kind: 'return', value: this.advanceQpc() };
		};
		const dbgPrintHandler: Hle64Handler = (ctx) => {
			const fmtPtr = ctx.readArg(0) ?? 0n;
			const format = fmtPtr !== 0n ? (ctx.mem.readCString(fmtPtr, 256) ?? '') : '';
			if (this.debugLog.length >= this.maxDebugLogEntries) {
				this.debugLog.shift();
			}
			this.debugLog.push({ componentId: 0, level: 0, format });
			ctx.recordSavedUs(5);
			return { kind: 'return', value: STATUS_SUCCESS };
		};
		const dbgPrintExHandler: Hle64Handler = (ctx) => {
			const componentId = ctx.readArg32(0) ?? 0;
			const level = ctx.readArg32(1) ?? 0;
			const fmtPtr = ctx.readArg(2) ?? 0n;
			const format = fmtPtr !== 0n ? (ctx.mem.readCString(fmtPtr, 256) ?? '') : '';
			if (this.debugLog.length >= this.maxDebugLogEntries) {
				this.debugLog.shift();
			}
			this.debugLog.push({ componentId, level, format });
			ctx.recordSavedUs(5);
			return { kind: 'return', value: STATUS_SUCCESS };
		};
		const kdNotPresentHandler: Hle64Handler = (ctx) => {
			ctx.recordSavedUs(10);
			return { kind: 'return', value: 1n };
		};
		const MAX_BULK64_BYTES = 16 * 1024 * 1024;
		const readSafeLen = (raw: bigint | null): number | null => {
			if (raw === null || raw > BigInt(MAX_BULK64_BYTES)) return null;
			return Number(raw);
		};
		const rtlZeroMemoryHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const len = readSafeLen(ctx.readArg(1));
			if (dst === null || len === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.fillBytes(dst, 0, len, { write: true, user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: 0n };
		};
		const rtlFillMemoryHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const len = readSafeLen(ctx.readArg(1));
			const fill = ctx.readArg32(2);
			if (dst === null || len === null || fill === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.fillBytes(dst, fill & 0xFF, len, { write: true, user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: 0n };
		};
		const rtlMoveMemoryHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const src = ctx.readArg(1);
			const len = readSafeLen(ctx.readArg(2));
			if (dst === null || src === null || len === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.moveBytes(dst, src, len, { user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: 0n };
		};
		const crtMemsetHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const fill = ctx.readArg32(1);
			const len = readSafeLen(ctx.readArg(2));
			if (dst === null || fill === null || len === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.fillBytes(dst, fill & 0xFF, len, { write: true, user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: dst };
		};
		const crtMemcpyHandler: Hle64Handler = (ctx) => {
			const dst = ctx.readArg(0);
			const src = ctx.readArg(1);
			const len = readSafeLen(ctx.readArg(2));
			if (dst === null || src === null || len === null) return { kind: 'decline' };
			if (len > 0 && !ctx.mem.moveBytes(dst, src, len, { user: ctx.cpu.getCpl() === 3 })) {
				return { kind: 'decline' };
			}
			ctx.recordSavedUs(Math.max(1, len >>> 10));
			return { kind: 'return', value: dst };
		};

		this.registerSpec({ moduleName: 'hal.dll', exportName: 'KeQueryPerformanceCounter', handler: qpcHandler });
		this.registerSpec({ moduleName: 'hal.dll', exportName: 'KeStallExecutionProcessor', handler: stallHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'KeStallExecutionProcessor', handler: stallHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'KeQueryPerformanceCounter', handler: qpcHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'DbgPrint', handler: dbgPrintHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'DbgPrintEx', handler: dbgPrintExHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'KdRefreshDebuggerNotPresent', handler: kdNotPresentHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'RtlZeroMemory', handler: rtlZeroMemoryHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'RtlFillMemory', handler: rtlFillMemoryHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'RtlMoveMemory', handler: rtlMoveMemoryHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'RtlCopyMemory', handler: rtlMoveMemoryHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'memset', handler: crtMemsetHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'memcpy', handler: crtMemcpyHandler });
		this.registerSpec({ moduleName: 'ntoskrnl.exe', exportName: 'memmove', handler: crtMemcpyHandler });
		const SPS64_ACCEPT_NOEXCLUDE = 2n;
		const engSetPointerShape64Handler: Hle64Handler = (ctx) => {
			const psoMask = ctx.readArg(1) ?? 0n;
			const psoColor = ctx.readArg(2) ?? 0n;
			const x = (ctx.readArg32(6) ?? 0) | 0;
			const y = (ctx.readArg32(7) ?? 0) | 0;
			if (psoMask === 0n && psoColor === 0n) {
				this.cursor64.visible = false;
			} else {
				this.cursor64.visible = x !== -1;
				if (x !== -1) {
					this.cursor64.x = x;
					this.cursor64.y = y;
				}
			}
			this.cursor64.shapeSerial += 1;
			ctx.recordSavedUs(25);
			return { kind: 'return', value: SPS64_ACCEPT_NOEXCLUDE };
		};
		const engMovePointer64Handler: Hle64Handler = (ctx) => {
			const x = (ctx.readArg32(1) ?? 0) | 0;
			const y = (ctx.readArg32(2) ?? 0) | 0;
			if (x === -1) {
				this.cursor64.visible = false;
			} else {
				this.cursor64.visible = true;
				this.cursor64.x = x;
				this.cursor64.y = y;
			}
			this.cursor64.moveCount += 1;
			ctx.recordSavedUs(12);
			return { kind: 'return', value: 0n };
		};
		for (const win32kMod of ['win32k.sys', 'win32kfull.sys', 'win32kbase.sys']) {
			this.registerSpec({ moduleName: win32kMod, exportName: 'EngSetPointerShape', handler: engSetPointerShape64Handler });
			this.registerSpec({ moduleName: win32kMod, exportName: 'EngMovePointer', handler: engMovePointer64Handler });
		}
	}

	installTrapAtVa(
		va: bigint,
		cr3: bigint,
		spec: Hle64TrapSpec,
		opcodeOverride?: Uint8Array,
	): InstalledTrap64 | null {
		const targetVa = va & MASK64;
		if (this.trapsByVa.has(targetVa)) {
			return this.trapsByVa.get(targetVa) ?? null;
		}
		const trapBytes = opcodeOverride ? new Uint8Array(opcodeOverride) : new Uint8Array(this.trapOpcode);
		if (trapBytes.length === 0) return null;

		const walker = new GuestPageWalker64(this.phys, cr3);
		const pa = walker.translate(targetVa);
		if (pa === null) return null;

		// Ensure the entire trap sequence stays in the same physical page so patching is atomic.
		const endPa = walker.translate((targetVa + BigInt(trapBytes.length - 1)) & MASK64);
		if (endPa === null || endPa !== pa + BigInt(trapBytes.length - 1)) {
			return null;
		}

		const originalBytes = new Uint8Array(trapBytes.length);
		if (!this.phys.readPhysBytes(pa, originalBytes)) {
			return null;
		}
		if (!this.phys.writePhysBytes(pa, trapBytes)) {
			return null;
		}
		this.phys.noteCodeWrite?.(pa, trapBytes.length);

		const installed: InstalledTrap64 = {
			key: GuestKernelHle64.trapKey(spec.moduleName, spec.exportName),
			moduleName: normalizeModuleName(spec.moduleName),
			exportName: spec.exportName,
			va: targetVa,
			pa,
			cr3: cr3 & PHYS_MASK_4K,
			originalBytes,
			trapBytes,
			userMode: spec.userMode === true,
			handler: spec.handler,
			stats: { hits: 0, declines: 0, retries: 0, savedUs: 0 },
			active: true,
		};
		this.trapsByVa.set(targetVa, installed);
		this.activeTrapCount += 1;
		return installed;
	}

	installModuleTraps(moduleName: string, imageBase: bigint, cr3: bigint): InstalledTrap64[] {
		const walker = new GuestPageWalker64(this.phys, cr3);
		const header = parsePe64Header(walker, imageBase);
		if (header === null) return [];
		const table = resolvePe64Exports(walker, imageBase);
		if (table === null) return [];

		const normMod = normalizeModuleName(moduleName || table.moduleName);
		const installed: InstalledTrap64[] = [];

		for (const exp of table.exports) {
			if (exp.forwarded) continue;
			if (!isExecutableSectionRva(header, exp.rva)) continue;
			const spec = this.specs.get(GuestKernelHle64.trapKey(normMod, exp.name));
			if (!spec) continue;
			const trap = this.installTrapAtVa(exp.va, cr3, spec);
			if (trap !== null) {
				installed.push(trap);
			}
		}
		return installed;
	}

	uninstallTrap(va: bigint): boolean {
		const targetVa = va & MASK64;
		const trap = this.trapsByVa.get(targetVa);
		if (!trap) return false;
		if (trap.active) {
			this.phys.writePhysBytes(trap.pa, trap.originalBytes);
			this.phys.noteCodeWrite?.(trap.pa, trap.originalBytes.length);
			trap.active = false;
			this.activeTrapCount = Math.max(0, this.activeTrapCount - 1);
		}
		this.trapsByVa.delete(targetVa);
		return true;
	}

	detachAll(): number {
		let count = 0;
		for (const va of Array.from(this.trapsByVa.keys())) {
			if (this.uninstallTrap(va)) {
				count += 1;
			}
		}
		return count;
	}

	withUnpatched<T>(fn: () => T): T {
		const activeTraps: InstalledTrap64[] = [];
		for (const trap of this.trapsByVa.values()) {
			if (trap.active) {
				this.phys.writePhysBytes(trap.pa, trap.originalBytes);
				this.phys.noteCodeWrite?.(trap.pa, trap.originalBytes.length);
				trap.active = false;
				this.activeTrapCount = Math.max(0, this.activeTrapCount - 1);
				activeTraps.push(trap);
			}
		}
		try {
			return fn();
		} finally {
			for (const trap of activeTraps) {
				this.phys.writePhysBytes(trap.pa, trap.trapBytes);
				this.phys.noteCodeWrite?.(trap.pa, trap.trapBytes.length);
				trap.active = true;
				this.activeTrapCount += 1;
			}
		}
	}

	findTrapForRip(rip: bigint): InstalledTrap64 | null {
		const addr = rip & MASK64;
		const direct = this.trapsByVa.get(addr);
		if (direct && direct.active) {
			return direct;
		}
		// INT3 / post-trap RIP may point right after the trap opcode (or 1 byte after 0xCC).
		const afterTrap = this.trapsByVa.get((addr - BigInt(this.trapOpcode.length)) & MASK64);
		if (afterTrap && afterTrap.active && addr === ((afterTrap.va + BigInt(afterTrap.trapBytes.length)) & MASK64)) {
			return afterTrap;
		}
		const afterInt3 = this.trapsByVa.get((addr - 1n) & MASK64);
		if (afterInt3 && afterInt3.active && afterInt3.trapBytes[0] === 0xCC) {
			return afterInt3;
		}
		return null;
	}

	// Dispatches a live trap hit from the CPU. Returns true if the trap was handled.
	handleTrap(cpu: GuestCpu64): boolean {
		const trap = this.findTrapForRip(cpu.getRip());
		if (trap === null) return false;
		if (!trap.userMode && cpu.getCpl() !== 0) {
			trap.stats.declines += 1;
			return false;
		}

		const walker = new GuestPageWalker64(this.phys, cpu.getCr3());
		const ctx = new Hle64CallContext(cpu, walker, trap);
		const action = trap.handler(ctx);

		if (action.kind === 'return') {
			if (!ctx.returnToCaller(action.value)) {
				trap.stats.declines += 1;
				return false;
			}
			trap.stats.hits += 1;
			trap.stats.savedUs += ctx.consumeSavedUs();
			return true;
		}
		if (action.kind === 'retry') {
			cpu.setRip(trap.va);
			trap.stats.retries += 1;
			return true;
		}
		trap.stats.declines += 1;
		return false;
	}

	getInstalledTraps(): readonly InstalledTrap64[] {
		return Array.from(this.trapsByVa.values());
	}

	getStats(): Hle64Telemetry {
		return this.getTelemetry();
	}

	getTelemetry(): Hle64Telemetry {
		let totalHits = 0;
		let totalDeclines = 0;
		let totalRetries = 0;
		let totalSavedUs = 0;
		const perTrap: Record<string, Hle64TrapStats> = {};

		for (const trap of this.trapsByVa.values()) {
			totalHits += trap.stats.hits;
			totalDeclines += trap.stats.declines;
			totalRetries += trap.stats.retries;
			totalSavedUs += trap.stats.savedUs;
			perTrap[trap.key] = { ...trap.stats };
		}

		return {
			totalHits,
			totalDeclines,
			totalRetries,
			totalSavedUs,
			rustWasmHits: this.rustWasmHits,
			perTrap,
		};
	}
}
