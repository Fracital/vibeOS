// win32k.sys HLE for Windows NT guests: the cursor and GDI entry points of the guest's own
// win32k.sys run as host code through the guest kernel HLE trap (guestKernelHle.ts), so the
// guest stops executing them as x86.
//
// Cursor: a display driver without a hardware pointer (framebuf.dll on the Bochs VBE adapter
// declines DrvSetPointerShape) leaves the pointer to GDI's software sprite, which win32k exports
// as EngSetPointerShape and EngMovePointer. Both are trapped: the host records the exact shape
// (monochrome AND/XOR, color plus AND mask through the XLATEOBJ, or the 32bpp alpha surface that
// carries XP's cursor shadow), the hot spot, the position and the visibility, answers
// SPS_ACCEPT_NOEXCLUDE and never creates the sprite. The guest therefore never draws a cursor into
// the framebuffer, and the host shows the shape as its own hardware cursor. A shape the host
// cannot convert is handed to the guest's sprite code, and EngMovePointer follows it until the next
// shape the host takes, which first tears the guest sprite down.
//
// Every trap has a kill switch (setTrapEnabled) and the drawing traps have a differential mode
// (setDiffMode): the host computes its result, the guest code runs as well, and the two are
// compared when the call returns, through a return trap placed in the hot patch padding in front
// of the function. A mismatch disables that trap and is logged with its arguments.
//
// win32k lives in session space: 0xbf800000 on XP and Server 2003, 0xa0000000 on NT 4.0 and 2000.
// It is mapped only while a process of the session runs, so discovery and revalidation run only
// when the current CR3 maps the image header.

import type {
	GuestHleCallContext,
	GuestHleResult,
	GuestHleTrap,
	GuestHleTrapSpec,
	GuestTrapManager,
} from './guestKernelHle';
import {
	GuestAddressSpace,
	findKernelFromIdt,
	IMAGE_SCN_MEM_DISCARDABLE,
	IMAGE_SCN_MEM_EXECUTE,
	loadModuleAt,
	sectionForRva,
	type GuestModule,
} from './guestPe';

const REG_EAX = 0;
const REG_ESP = 4;

// candidate image bases, newest Windows first
const WIN32K_BASES = [0xbf800000n, 0xa0000000n];
// the image may sit a little above the session space start on other builds
const WIN32K_SEARCH = 0x1000000n;
const WIN32K_SEARCH_STEP = 0x10000n;

// winddi.h
const SPS_ACCEPT_NOEXCLUDE = 2;
const SPS_ALPHA = 0x10;
const BMF_1BPP = 1;
const BMF_4BPP = 2;
const BMF_8BPP = 3;
const BMF_16BPP = 4;
const BMF_24BPP = 5;
const BMF_32BPP = 6;
const XO_TRIVIAL = 1;
const XO_TABLE = 2;

// SURFOBJ (x86): dhsurf, hsurf, dhpdev, hdev, sizlBitmap {cx, cy}, cjBits, pvBits, pvScan0,
// lDelta, iUniq, iBitmapFormat, iType (USHORT), fjBitmap (USHORT)
const SO_CX = 0x10;
const SO_CY = 0x14;
const SO_SCAN0 = 0x20;
const SO_DELTA = 0x24;
const SO_FORMAT = 0x2c;
// XLATEOBJ: iUniq, flXlate, iSrcType (USHORT), iDstType (USHORT), cEntries, pulXlate
const XO_FL = 0x04;
const XO_CENTRIES = 0x0c;
const XO_PULXLATE = 0x10;

// BLTINFO: pxlo, pjSrc, pjDst, xDir, cx, cy, yDir, lDeltaSrc, lDeltaDst, xSrcStart, xSrcEnd,
// xDstStart
const BI_PJSRC = 0x04;
const BI_PJDST = 0x08;
const BI_XDIR = 0x0c;
const BI_CX = 0x10;
const BI_CY = 0x14;
const BI_DELTA_SRC = 0x1c;
const BI_DELTA_DST = 0x20;
const BI_XSRC = 0x24;
const BI_XDST = 0x2c;

// ntddmou.h
const MOUSE_MOVE_ABSOLUTE = 1;
const MOUSE_WHEEL = 0x400;
const MOUSE_INPUT_DATA_SIZE = 0x18;
// ntddkbd.h
const KEY_BREAK = 1;
const KEY_E0 = 2;
const KEY_E1 = 4;
const KEYBOARD_INPUT_DATA_SIZE = 0x0c;
// records win32k's DEVICEINFO holds per read
const MAXIMUM_ITEMS_READ = 10;

// largest pointer GDI hands over (the shadowed alpha surface of a 64x64 cursor is about 70x70)
const MAX_POINTER = 256;

export interface Win32kCursorShape {
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	// straight (not premultiplied) RGBA, width * height * 4
	rgba: Uint8Array;
	// 1 where the guest shape inverts the screen (drawn black in rgba), or null when none does
	invert: Uint8Array | null;
	// 'mono' AND/XOR, 'color' color plus AND mask, 'alpha' per-pixel alpha (XP shadowed cursors)
	kind: 'mono' | 'color' | 'alpha';
	// no visible pixel: the shipped XP disk's system cursors are blank, because the host draws
	// those by name (guestCursorState.ts)
	empty: boolean;
}

export interface Win32kCursorState {
	visible: boolean;
	// the pointer position (hot spot) in screen pixels, as GDI last set it
	x: number;
	y: number;
	// bumps on every new shape or visibility change
	serial: number;
	shape: Win32kCursorShape | null;
}

export interface Win32kTrapInfo {
	name: string;
	group: Win32kTrapGroup;
	enabled: boolean;
	installed: boolean;
	active: boolean;
	calls: number;
	declines: number;
	va: number;
	diffChecks: number;
	diffMismatches: number;
}

// The display adapter's linear framebuffer (BochsSvga): drawing traps read VRAM directly and
// write it through the adapter so its dirty tracking sees every change.
export interface Win32kLfb {
	readonly lfbBase: number;
	readonly vramSize: number;
	readonly vram: Uint8Array;
	write8(offset: number, value: number): void;
	write32(offset: number, value: number): void;
}

export interface Win32kHleOptions {
	// trap names to leave alone, for example ['vSrcAlignCopyMemory']
	disable?: string[];
	diff?: boolean;
	log?: (msg: string) => void;
	lfb?: Win32kLfb;
}

export type Win32kTrapGroup = 'cursor' | 'gdi' | 'input';

// one trap target: an export of win32k.sys, or with `scan` a routine found by that signature in
// win32k's code (it must match exactly once)
interface Win32kTarget {
	name: string;
	group: Win32kTrapGroup;
	spec: GuestHleTrapSpec;
	scan?: string;
	// the differential check compares these bytes after the guest code returns
	diff?: (ctx: GuestHleCallContext) => DiffPlan | null;
}

// what a differential call recorded before the guest code ran
export interface DiffPlan {
	// guest ranges the host result covers: [va, len] per row
	rows: { va: number; len: number }[];
	// the host's bytes for those rows, concatenated
	expected: Uint8Array;
	note: string;
}

interface PendingDiff {
	target: Win32kTarget;
	plan: DiffPlan;
	returnTo: number;
	espAfter: number;
}

interface TargetState {
	target: Win32kTarget;
	enabled: boolean;
	trap: GuestHleTrap | null;
	diffChecks: number;
	diffMismatches: number;
}

function i32(v: number): number {
	return v | 0;
}

// win32k.sys's base from PsLoadedModuleList (KLDR_DATA_TABLE_ENTRY: DllBase 0x18, BaseDllName
// 0x2c on x86), read without parsing any image header, so a CR3 without session space can walk it.
// The list head comes from the KPCR (KdVersionBlock at 0x34, its PsLoadedModuleList at 0x18) or
// from ntoskrnl's export, ntoskrnl found through the IDT; the IDT route fails on kernels whose
// interrupt handlers sit in a separate shadow mapping (Windows 7 with the 2018 KVA shadow).
export function win32kBaseFromModuleList(space: GuestAddressSpace, idtBase: bigint, kpcr = 0n): bigint | null {
	let head = 0n;
	if (kpcr > 0n) {
		const kdv = space.readPtr(kpcr + 0x34n);
		if (kdv > 0n) {
			const list = space.readPtr(kdv + 0x18n);
			if (list > 0n && space.readPtr(list) > 0n) head = list;
		}
	}
	if (head === 0n) {
		const nt = findKernelFromIdt(space, idtBase);
		const exp = nt?.image.exports.get('PsLoadedModuleList');
		if (nt === null || exp === undefined || exp.forwarder) return null;
		head = nt.base + BigInt(exp.rva);
	}
	let e = space.readPtr(head);
	for (let i = 0; i < 512 && e > 0n && e !== head; i++) {
		const len = space.readU16(e + 0x2cn);
		const buf = space.readPtr(e + 0x30n);
		if (len > 0 && len <= 64 && buf > 0n) {
			const raw = space.readBytes(buf, len);
			if (raw !== null) {
				let name = '';
				for (let k = 0; k < len; k += 2) name += String.fromCharCode(raw[k] | (raw[k + 1] << 8));
				if (name.toLowerCase() === 'win32k.sys') {
					const base = space.readPtr(e + 0x18n);
					return base > 0n ? base : null;
				}
			}
		}
		e = space.readPtr(e);
	}
	return null;
}

function findBytes(hay: Uint8Array, needle: number[]): number {
	outer: for (let i = 0; i + needle.length <= hay.length; i++) {
		for (let k = 0; k < needle.length; k++) if (hay[i + k] !== needle[k]) continue outer;
		return i;
	}
	return -1;
}

export class Win32kHle {
	private mod: GuestModule | null = null;
	private readonly targets = new Map<string, TargetState>();
	private readonly log: ((msg: string) => void) | null;
	private diffMode: boolean;
	private returnTraps = new Map<string, GuestHleTrap>();
	private readonly pendingDiffs: PendingDiff[] = [];
	private cursor: Win32kCursorState = { visible: false, x: -1, y: -1, serial: 0, shape: null };
	// set while the guest's own sprite shows the pointer (a shape the host declined)
	private guestSprite = false;
	private sinceRevalidate = 0;
	private readonly lfb: Win32kLfb | null;
	private readonly srcChunks: { pa: number; len: number }[] = [];
	private readonly dstChunks: { pa: number; len: number }[] = [];
	private polls = 0;

	constructor(
		private readonly traps: GuestTrapManager,
		options?: Win32kHleOptions
	) {
		this.log = options?.log ?? null;
		this.diffMode = options?.diff ?? false;
		this.lfb = options?.lfb ?? null;
		for (const t of this.buildTargets())
			this.targets.set(t.name, { target: t, enabled: true, trap: null, diffChecks: 0, diffMismatches: 0 });
		for (const name of options?.disable ?? []) {
			const s = this.targets.get(name);
			if (s) s.enabled = false;
		}
	}

	get module(): GuestModule | null {
		return this.mod;
	}

	// ---------------------------------------------------------------------------------------
	// discovery and trap lifetime
	// ---------------------------------------------------------------------------------------

	// RAM was replaced: every trap is gone (the trap manager forgot them) and win32k is found again.
	reset(): void {
		this.mod = null;
		this.listedBase = -1n;
		this.unresolvable.clear();
		this.mouseQueue.length = 0;
		this.mouseButtons = 0;
		this.hostOwnsMouse = false;
		this.keyQueue.length = 0;
		this.keyPrefix = 0;
		this.keyDoorbells = 0;
		this.hostOwnsKeyboard = false;
		for (const s of this.targets.values()) s.trap = null;
		this.returnTraps.clear();
		this.pendingDiffs.length = 0;
		this.guestSprite = false;
		this.cursor = { visible: false, x: -1, y: -1, serial: this.cursor.serial + 1, shape: null };
	}

	// win32k.sys in this address space, or null while session space is not mapped. The fixed
	// bases cover NT 4.0, 2000, XP and 2003; Vista and later place session images elsewhere (Windows
	// 7 x86 near 0x95500000) and export PsLoadedModuleList, which `modules` walks.
	locate(space: GuestAddressSpace, listed?: () => bigint | null): GuestModule | null {
		for (const base of WIN32K_BASES) {
			for (let va = base; va < base + WIN32K_SEARCH; va += WIN32K_SEARCH_STEP) {
				if (space.readU16(va) !== 0x5a4d) continue;
				const mod = loadModuleAt(space, va);
				if (mod !== null && mod.name === 'win32k.sys') return mod;
			}
		}
		// the module list is walked through any CR3 (the kernel maps it everywhere) and its answer
		// kept, because the address space that walks it need not map session space
		if (this.listedBase < 0n) {
			const base = listed?.() ?? null;
			if (base === null) return null;
			this.listedBase = base;
			this.log?.(`win32k HLE: PsLoadedModuleList has win32k.sys at 0x${base.toString(16)}`);
		}
		if (space.readU16(this.listedBase) !== 0x5a4d) return null;
		const mod = loadModuleAt(space, this.listedBase, 'win32k.sys');
		return mod;
	}

	private listedBase = -1n;

	// whether the current address space maps win32k's image header
	mapsWin32k(space: GuestAddressSpace): boolean {
		return this.mod !== null && space.translate(this.mod.base) >= 0 && space.readU16(this.mod.base) === 0x5a4d;
	}

	// whether every enabled trap is installed (the poll then only revalidates, less often)
	allArmed(): boolean {
		if (this.mod === null) return false;
		for (const s of this.targets.values())
			if (s.enabled && s.trap === null && !this.unresolvable.has(s.target.name)) return false;
		return true;
	}

	// Called from GuestKernelHle.poll with the current paging state. Cheap when nothing changed:
	// a translation of the image base plus three per trap.
	// Answers false when this address space does not map win32k, so the caller can try another.
	poll(space: GuestAddressSpace, executed: number, listed?: () => bigint | null): boolean {
		this.sinceRevalidate += executed;
		if (space.is64 || space.paging.longMode) return false;
		this.cr4 = space.paging.cr4;
		if (this.mod === null) {
			const m = this.locate(space, listed);
			if (m === null) return false;
			this.mod = m;
			this.log?.(`win32k HLE: win32k.sys at 0x${m.base.toString(16)}`);
		}
		if (!this.mapsWin32k(space)) return false;
		this.polls++;
		this.traps.revalidate(
			() => space,
			(t) => t.spec.sessionSpace === true
		);
		for (const s of this.targets.values()) {
			if (!s.enabled || s.trap !== null || this.unresolvable.has(s.target.name)) continue;
			s.trap =
				s.target.scan === undefined
					? this.installExport(space, s.target)
					: this.installScanned(space, s.target, s.target.scan);
			if (s.trap !== null) this.log?.(`win32k HLE: trapped ${s.trap.spec.name} at 0x${s.trap.va.toString(16)}`);
		}
		return true;
	}

	private installExport(space: GuestAddressSpace, t: Win32kTarget): GuestHleTrap | null {
		const mod = this.mod;
		if (mod === null) return null;
		const exp = mod.image.exports.get(t.name);
		if (exp === undefined || exp.forwarder) return null;
		const sec = sectionForRva(mod.image, exp.rva);
		if (sec === null || (sec.characteristics & IMAGE_SCN_MEM_EXECUTE) === 0) return null;
		if ((sec.characteristics & IMAGE_SCN_MEM_DISCARDABLE) !== 0) return null;
		const va = mod.base + BigInt(exp.rva);
		if (space.translate(va) < 0 || space.translate(va + 2n) < 0) return null;
		return this.traps.installTrap(space, va, { ...t.spec, name: `win32k.sys!${t.name}`, sessionSpace: true });
	}

	// Signature search over win32k's executable, non-discardable sections, present pages only.
	// Answers null while a page that could hold the routine is out, so a later poll retries, and
	// when the signature matches more than once.
	private installScanned(space: GuestAddressSpace, t: Win32kTarget, sig: string): GuestHleTrap | null {
		const mod = this.mod;
		if (mod === null) return null;
		const pat =
			sig
				.replace(/\s+/g, '')
				.match(/../g)
				?.map((h) => (h === '??' ? -1 : parseInt(h, 16))) ?? [];
		if (pat.length === 0 || pat[0] < 0) return null;
		const hits: bigint[] = [];
		let missing = false;
		for (const sec of mod.image.sections) {
			if (
				(sec.characteristics & IMAGE_SCN_MEM_EXECUTE) === 0 ||
				(sec.characteristics & IMAGE_SCN_MEM_DISCARDABLE) !== 0
			)
				continue;
			const start = mod.base + BigInt(sec.rva);
			const buf = new Uint8Array(sec.size + pat.length);
			for (let o = 0; o < sec.size;) {
				const n = Math.min(0x1000 - ((sec.rva + o) & 0xfff), sec.size - o);
				const b = space.readBytes(start + BigInt(o), n);
				if (b === null) missing = true;
				else buf.set(b, o);
				o += n;
			}
			const first = pat[0];
			for (let p = 0; p + pat.length <= sec.size; p++) {
				if (buf[p] !== first) continue;
				let ok = true;
				for (let k = 1; k < pat.length; k++) {
					if (pat[k] >= 0 && buf[p + k] !== pat[k]) {
						ok = false;
						break;
					}
				}
				if (ok) hits.push(start + BigInt(p));
			}
		}
		if (hits.length !== 1) {
			if (hits.length > 1 || !missing) this.unresolvable.add(t.name);
			return null;
		}
		return this.traps.installTrap(space, hits[0], { ...t.spec, name: `win32k.sys!${t.name}`, sessionSpace: true });
	}

	// scanned targets whose signature matched more than once, or nowhere with every page present
	private readonly unresolvable = new Set<string>();

	setTrapEnabled(name: string, on: boolean): boolean {
		const s = this.targets.get(name);
		if (s === undefined) return false;
		s.enabled = on;
		if (!on && s.trap !== null) {
			const trap = s.trap;
			this.traps.removeTraps((t) => t === trap);
			s.trap = null;
			if (s.target.group === 'cursor') this.onCursorTrapRemoved();
		}
		return true;
	}

	setGroupEnabled(group: Win32kTrapGroup, on: boolean): void {
		for (const s of this.targets.values()) if (s.target.group === group) this.setTrapEnabled(s.target.name, on);
	}

	setDiffMode(on: boolean): void {
		this.diffMode = on;
	}

	isDiffMode(): boolean {
		return this.diffMode;
	}

	trapInfo(): Win32kTrapInfo[] {
		return [...this.targets.values()].map((s) => ({
			name: s.target.name,
			group: s.target.group,
			enabled: s.enabled,
			installed: s.trap !== null,
			active: s.trap?.active ?? false,
			calls: s.trap?.stats.calls ?? 0,
			declines: s.trap?.stats.declines ?? 0,
			va: s.trap === null ? 0 : Number(s.trap.va),
			diffChecks: s.diffChecks,
			diffMismatches: s.diffMismatches,
		}));
	}

	describe(): string {
		const base = this.mod === null ? 'not found' : `0x${this.mod.base.toString(16)}`;
		const lines = this.trapInfo().map(
			(t) =>
				`  ${t.name}: ${t.enabled ? (t.installed ? (t.active ? 'armed' : 'installed, page out') : 'pending') : 'off'} calls=${t.calls} declines=${t.declines}${t.diffChecks ? ` diff=${t.diffChecks}/${t.diffMismatches} bad` : ''}`
		);
		return `win32k.sys ${base}, polls=${this.polls}\n${lines.join('\n')}`;
	}

	// ---------------------------------------------------------------------------------------
	// cursor
	// ---------------------------------------------------------------------------------------

	// true while the host owns the guest pointer: both cursor traps are armed and the guest's own
	// sprite does not show the current shape
	isPointerTrapped(): boolean {
		const a = this.targets.get('EngSetPointerShape');
		const b = this.targets.get('EngMovePointer');
		return !!(a?.trap?.active && b?.trap?.active) && !this.guestSprite;
	}

	cursorState(): Win32kCursorState {
		return this.cursor;
	}

	// The pointer in the shape SvgaAdapter.getHardwareCursorBitmap reports, so the worker shows it
	// through the same 'mouse-cursor' path. Revisions are negative, apart from the adapter's. A
	// blank shape reports no cursor, so the host keeps drawing the system cursor by name.
	hardwareCursorBitmap(): {
		visible: boolean;
		width: number;
		height: number;
		hotX: number;
		hotY: number;
		revision: number;
		rgba: Uint8Array | null;
	} {
		const c = this.cursor;
		const s = c.visible && c.shape !== null && !c.shape.empty ? c.shape : null;
		return {
			visible: s !== null,
			width: s?.width ?? 0,
			height: s?.height ?? 0,
			hotX: s?.hotX ?? 0,
			hotY: s?.hotY ?? 0,
			revision: -1 - c.serial,
			rgba: s?.rgba ?? null,
		};
	}

	private onCursorTrapRemoved(): void {
		// the guest sprite takes over from the next EngSetPointerShape win32k makes
		this.guestSprite = true;
	}

	private setCursor(visible: boolean, x: number, y: number, shape: Win32kCursorShape | null | undefined): void {
		if (shape) {
			let any = false;
			for (let k = 3; k < shape.rgba.length && !any; k += 4) any = shape.rgba[k] !== 0;
			shape.empty = !any;
		}
		const c = this.cursor;
		const changed = c.visible !== visible || shape !== undefined;
		this.cursor = {
			visible,
			x,
			y,
			serial: changed ? c.serial + 1 : c.serial,
			shape: shape === undefined ? c.shape : shape,
		};
	}

	// EngSetPointerShape(pso, psoMask, psoColor, pxlo, xHot, yHot, x, y, prcl, fl)
	private setPointerShape(ctx: GuestHleCallContext): GuestHleResult {
		const pso = ctx.argU32(0);
		const psoMask = ctx.argU32(1);
		const psoColor = ctx.argU32(2);
		const pxlo = ctx.argU32(3);
		const x = i32(ctx.argU32(6));
		const y = i32(ctx.argU32(7));
		const fl = ctx.argU32(9);
		if (psoMask === 0 && psoColor === 0) {
			// tear down: the guest's sprite, if it shows one, hides itself
			if (this.guestSprite) {
				this.guestSprite = false;
				this.setCursor(false, x, y, undefined);
				return 'decline';
			}
			this.setCursor(false, x, y, undefined);
			ctx.ret(SPS_ACCEPT_NOEXCLUDE);
			return 'return';
		}
		const shape = this.readPointerShape(ctx, pso, psoMask, psoColor, pxlo, ctx.argU32(4), ctx.argU32(5), fl);
		if (shape === null) {
			// Never hand the pointer back to win32k's software sprite engine: always accept
			// with SPS_ACCEPT_NOEXCLUDE so the guest never draws a ghost cursor into VRAM or
			// burns CPU on save-under/blit/restore. Keep shape = null so the host renders its
			// crisp era cursor.
			if (this.guestSprite) {
				ctx.setStackArgU32(1, 0);
				ctx.setStackArgU32(2, 0);
				this.guestSprite = false;
				this.setCursor(false, x, y, null);
				return 'decline';
			}
			this.setCursor(false, x, y, null);
			ctx.ret(SPS_ACCEPT_NOEXCLUDE);
			return 'return';
		}
		if (this.guestSprite) {
			// take the pointer back: let the guest tear its sprite down (mask and color NULL) and
			// keep the shape on the host from here
			ctx.setStackArgU32(1, 0);
			ctx.setStackArgU32(2, 0);
			this.guestSprite = false;
			this.setCursor(x !== -1, x, y, shape);
			return 'decline';
		}
		this.setCursor(x !== -1, x, y, shape);
		ctx.ret(SPS_ACCEPT_NOEXCLUDE);
		return 'return';
	}

	// EngMovePointer(pso, x, y, prcl)
	private movePointer(ctx: GuestHleCallContext): GuestHleResult {
		if (this.guestSprite) return 'decline';
		const x = i32(ctx.argU32(1));
		const y = i32(ctx.argU32(2));
		if (x === -1) this.setCursor(false, this.cursor.x, this.cursor.y, undefined);
		else this.setCursor(true, x, y, undefined);
		ctx.ret(0);
		return 'return';
	}

	// Reads the pointer GDI hands over into straight RGBA. Every guest read happens before any
	// state changes, so a page fault restarts the call cleanly. Answers null for formats the host
	// does not convert.
	private readPointerShape(
		ctx: GuestHleCallContext,
		pso: number,
		psoMask: number,
		psoColor: number,
		pxlo: number,
		xHotRaw: number,
		yHotRaw: number,
		fl: number
	): Win32kCursorShape | null {
		const hotX = i32(xHotRaw);
		const hotY = i32(yHotRaw);
		if (pso === 0) return null;
		const devFormat = ctx.readU32(pso + SO_FORMAT);
		if (psoMask === 0) {
			// alpha surface: 32bpp BGRA, premultiplied
			if ((fl & SPS_ALPHA) === 0 || psoColor === 0) return null;
			const s = this.readSurface(ctx, psoColor);
			if (s === null || s.format !== BMF_32BPP) return null;
			const rgba = new Uint8Array(s.cx * s.cy * 4);
			for (let yy = 0; yy < s.cy; yy++) {
				const row = s.rows[yy];
				for (let xx = 0; xx < s.cx; xx++) {
					const o = xx * 4;
					const a = row[o + 3];
					const d = (yy * s.cx + xx) * 4;
					if (a === 0) continue;
					const k = 255 / a;
					rgba[d] = Math.min(255, Math.round(row[o + 2] * k));
					rgba[d + 1] = Math.min(255, Math.round(row[o + 1] * k));
					rgba[d + 2] = Math.min(255, Math.round(row[o] * k));
					rgba[d + 3] = a;
				}
			}
			return { width: s.cx, height: s.cy, hotX, hotY, rgba, invert: null, kind: 'alpha', empty: false };
		}
		const m = this.readSurface(ctx, psoMask);
		if (m === null || m.format !== BMF_1BPP || (m.cy & 1) !== 0) return null;
		const w = m.cx;
		const h = m.cy >> 1;
		const andBit = (xx: number, yy: number) => (m.rows[yy][xx >> 3] >> (7 - (xx & 7))) & 1;
		const rgba = new Uint8Array(w * h * 4);
		let invert: Uint8Array | null = null;
		const markInvert = (i: number) => {
			if (invert === null) invert = new Uint8Array(w * h);
			invert[i] = 1;
		};
		if (psoColor === 0) {
			for (let yy = 0; yy < h; yy++) {
				for (let xx = 0; xx < w; xx++) {
					const a = andBit(xx, yy);
					const x1 = andBit(xx, yy + h);
					const i = yy * w + xx;
					if (a === 1 && x1 === 0) continue;
					rgba[i * 4 + 3] = 255;
					if (a === 0 && x1 === 1) {
						rgba[i * 4] = 255;
						rgba[i * 4 + 1] = 255;
						rgba[i * 4 + 2] = 255;
					} else if (a === 1) {
						markInvert(i);
					}
				}
			}
			return { width: w, height: h, hotX, hotY, rgba, invert, kind: 'mono', empty: false };
		}
		// color: device colors through the XLATEOBJ, so only a 32bpp device is converted here
		if (devFormat !== BMF_32BPP) return null;
		const c = this.readSurface(ctx, psoColor);
		if (c === null || c.cx !== w || c.cy !== h) return null;
		let flXlate = XO_TRIVIAL;
		let table: Uint32Array | null = null;
		if (pxlo !== 0) {
			flXlate = ctx.readU32(pxlo + XO_FL);
			if ((flXlate & XO_TABLE) !== 0) {
				const n = Math.min(256, ctx.readU32(pxlo + XO_CENTRIES));
				const p = ctx.readU32(pxlo + XO_PULXLATE);
				if (p === 0 || n === 0) return null;
				const raw = ctx.readBytes(p, n * 4);
				table = new Uint32Array(n);
				const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
				for (let k = 0; k < n; k++) table[k] = dv.getUint32(k * 4, true);
			}
		}
		const indexed = c.format === BMF_1BPP || c.format === BMF_4BPP || c.format === BMF_8BPP;
		if (indexed && table === null) return null;
		if (!indexed && (c.format !== BMF_32BPP || (flXlate & XO_TRIVIAL) === 0)) return null;
		for (let yy = 0; yy < h; yy++) {
			const row = c.rows[yy];
			for (let xx = 0; xx < w; xx++) {
				let v: number;
				if (c.format === BMF_32BPP) v = (row[xx * 4] | (row[xx * 4 + 1] << 8) | (row[xx * 4 + 2] << 16)) >>> 0;
				else {
					let idx: number;
					if (c.format === BMF_8BPP) idx = row[xx];
					else if (c.format === BMF_4BPP) idx = (row[xx >> 1] >> ((xx & 1) === 0 ? 4 : 0)) & 15;
					else idx = (row[xx >> 3] >> (7 - (xx & 7))) & 1;
					v = (table as Uint32Array)[Math.min(idx, (table as Uint32Array).length - 1)] & 0xffffff;
				}
				const i = yy * w + xx;
				const a = andBit(xx, yy);
				if (a === 1 && v === 0) continue;
				rgba[i * 4 + 3] = 255;
				if (a === 1) {
					markInvert(i);
					continue;
				}
				rgba[i * 4] = (v >>> 16) & 255;
				rgba[i * 4 + 1] = (v >>> 8) & 255;
				rgba[i * 4 + 2] = v & 255;
			}
		}
		return { width: w, height: h, hotX, hotY, rgba, invert, kind: 'color', empty: false };
	}

	private readSurface(
		ctx: GuestHleCallContext,
		so: number
	): { cx: number; cy: number; format: number; rows: Uint8Array[] } | null {
		const cx = ctx.readU32(so + SO_CX);
		const cy = ctx.readU32(so + SO_CY);
		const format = ctx.readU32(so + SO_FORMAT);
		const scan0 = ctx.readU32(so + SO_SCAN0);
		const delta = i32(ctx.readU32(so + SO_DELTA));
		if (cx === 0 || cy === 0 || cx > MAX_POINTER || cy > 2 * MAX_POINTER || scan0 === 0) return null;
		const bpp =
			format === BMF_1BPP
				? 1
				: format === BMF_4BPP
					? 4
					: format === BMF_8BPP
						? 8
						: format === BMF_16BPP
							? 16
							: format === BMF_24BPP
								? 24
								: format === BMF_32BPP
									? 32
									: 0;
		if (bpp === 0) return null;
		const rowBytes = (cx * bpp + 7) >> 3;
		if (Math.abs(delta) < rowBytes) return null;
		const rows: Uint8Array[] = [];
		for (let yy = 0; yy < cy; yy++) rows.push(ctx.readBytes((scan0 + yy * delta) >>> 0, rowBytes));
		return { cx, cy, format, rows };
	}

	// ---------------------------------------------------------------------------------------
	// input
	// ---------------------------------------------------------------------------------------

	// win32k's raw input thread reads MOUSE_INPUT_DATA records from mouclass into its DEVICEINFO
	// and hands them to ProcessMouseInput, which moves the cursor (xxxMoveEventAbsolute: hit
	// testing, WM_MOUSEMOVE, WM_SETCURSOR, hover and drag tracking) and queues the buttons and
	// wheel for the desktop thread. While that routine is trapped, the host's own records replace
	// whatever the device delivered: absolute moves (MOUSE_MOVE_ABSOLUTE, scaled so win32k lands on
	// the exact pixel, with no acceleration), button transitions and wheel deltas. The PS/2 packet
	// the machine still sends only completes the pending read; its content is discarded.

	isInputTrapped(): boolean {
		return this.targets.get('ProcessMouseInput')?.trap?.active ?? false;
	}

	pendingMouseRecords(): number {
		return this.mouseQueue.length;
	}

	// Queues the pointer at (x, y) on a w x h screen with `buttons` (bit 0 left, 1 right, 2 middle,
	// 3 X1, 4 X2) and a wheel delta in WHEEL_DELTA units (120 per notch, positive away from the user).
	pushMouse(x: number, y: number, buttons: number, wheel: number, w: number, h: number): void {
		const cx = Math.max(1, w);
		const cy = Math.max(1, h);
		const px = Math.max(0, Math.min(cx - 1, Math.round(x)));
		const py = Math.max(0, Math.min(cy - 1, Math.round(y)));
		// win32k computes (v * cxScreen) >> 16, so the smallest v that lands on the pixel
		let lx = Math.ceil((px * 65536) / cx);
		let ly = Math.ceil((py * 65536) / cy);
		// a record with LastX == LastY == 0 is taken as no movement
		if (lx === 0 && ly === 0) ly = 1;
		lx = Math.min(lx, 0xffff);
		ly = Math.min(ly, 0xffff);
		let flags = 0;
		const changed = (buttons ^ this.mouseButtons) & 0x1f;
		for (let b = 0; b < 5; b++) {
			if ((changed & (1 << b)) === 0) continue;
			flags |= (buttons & (1 << b)) !== 0 ? 1 << (2 * b) : 2 << (2 * b);
		}
		this.mouseButtons = buttons & 0x1f;
		this.mouseX = lx;
		this.mouseY = ly;
		this.hostOwnsMouse = true;
		const q = this.mouseQueue;
		const last = q.length > 0 ? q[q.length - 1] : null;
		if (flags === 0 && wheel === 0 && last !== null && last.buttonFlags === 0) {
			// a move after a move: only the newest position matters
			last.x = lx;
			last.y = ly;
			return;
		}
		q.push({ x: lx, y: ly, buttonFlags: flags, buttonData: 0 });
		if (wheel !== 0)
			q.push({
				x: lx,
				y: ly,
				buttonFlags: MOUSE_WHEEL,
				buttonData: Math.max(-32768, Math.min(32767, Math.round(wheel))) & 0xffff,
			});
		if (q.length > 256) q.splice(0, q.length - 256);
	}

	private readonly mouseQueue: { x: number; y: number; buttonFlags: number; buttonData: number }[] = [];
	private mouseButtons = 0;
	private mouseX = 0;
	private mouseY = 1;
	private hostOwnsMouse = false;

	// ProcessMouseInput(PDEVICEINFO pMouseInfo): rewrites the record buffer, then the guest code runs
	private processMouseInput(ctx: GuestHleCallContext): GuestHleResult {
		const q = this.mouseQueue;
		// the device's own records stay as they are until the host delivers input this way
		if (!this.hostOwnsMouse) return 'decline';
		// a doorbell after its records were delivered: the guest still processes one record, so it
		// gets the current position again, which moves nothing
		if (q.length === 0) q.push({ x: this.mouseX, y: this.mouseY, buttonFlags: 0, buttonData: 0 });
		const info = ctx.argU32(0);
		if (info === 0) return 'decline';
		const iosbOff = Number(ctx.trap.data.iosb);
		const dataOff = Number(ctx.trap.data.data);
		if (i32(ctx.readU32(info + iosbOff)) < 0) return 'decline';
		const n = Math.min(q.length, MAXIMUM_ITEMS_READ);
		const buf = new Uint8Array(n * MOUSE_INPUT_DATA_SIZE);
		const dv = new DataView(buf.buffer);
		for (let k = 0; k < n; k++) {
			const r = q[k];
			const o = k * MOUSE_INPUT_DATA_SIZE;
			// UnitId, Flags, ButtonFlags, ButtonData, RawButtons, LastX, LastY, ExtraInformation
			dv.setUint16(o + 2, MOUSE_MOVE_ABSOLUTE, true);
			dv.setUint16(o + 4, r.buttonFlags, true);
			dv.setUint16(o + 6, r.buttonData, true);
			dv.setInt32(o + 12, r.x, true);
			dv.setInt32(o + 16, r.y, true);
		}
		ctx.writeBytes(info + dataOff, buf);
		ctx.writeU32(info + iosbOff + 4, buf.length);
		q.splice(0, n);
		return 'decline';
	}

	// Keyboard: ProcessKeyboardInput(PDEVICEINFO) gets the KEYBOARD_INPUT_DATA records the same way.
	// Host keys queue as records and one PS/2 key per batch rings the guest: i8042prt and kbdclass
	// complete win32k's read with that key, and the trap hands win32k up to ten queued records in
	// its place, so a burst of keys costs one interrupt and one read instead of one per byte.
	// While the host owns the keyboard, every record the guest delivers is a doorbell.

	isKeyboardTrapped(): boolean {
		return this.targets.get('ProcessKeyboardInput')?.trap?.active ?? false;
	}

	// set by the machine: puts scancode bytes in the 8042 output queue (the doorbell)
	ringKeyboard: ((bytes: number[]) => void) | null = null;

	// One set 1 scancode byte from the host (0xE0 and 0xE1 prefixes as their own bytes).
	pushScancode(byte: number): void {
		const b = byte & 0xff;
		if (b === 0xe0 || b === 0xe1) {
			this.keyPrefix = b;
			return;
		}
		const flags =
			(b & 0x80 ? KEY_BREAK : 0) |
			(this.keyPrefix === 0xe0 ? KEY_E0 : 0) |
			(this.keyPrefix === 0xe1 ? KEY_E1 : 0);
		const bytes = this.keyPrefix === 0xe0 ? [0xe0, b] : [b];
		this.keyPrefix = 0;
		this.hostOwnsKeyboard = true;
		this.keyQueue.push({ makeCode: b & 0x7f, flags, bytes });
		if (this.keyQueue.length > 256) this.keyQueue.splice(0, this.keyQueue.length - 256);
		this.ringIfIdle();
	}

	pendingKeyRecords(): number {
		return this.keyQueue.length;
	}

	private ringIfIdle(): void {
		if (this.keyDoorbells > 0 || this.keyQueue.length === 0 || this.ringKeyboard === null) return;
		this.keyDoorbells++;
		this.ringKeyboard(this.keyQueue[0].bytes);
	}

	private readonly keyQueue: { makeCode: number; flags: number; bytes: number[] }[] = [];
	private keyPrefix = 0;
	private keyDoorbells = 0;
	private hostOwnsKeyboard = false;

	// ProcessKeyboardInput(PDEVICEINFO pDeviceInfo)
	private processKeyboardInput(ctx: GuestHleCallContext): GuestHleResult {
		if (!this.hostOwnsKeyboard) return 'decline';
		const info = ctx.argU32(0);
		if (info === 0) return 'decline';
		const iosbOff = Number(ctx.trap.data.iosb);
		const dataOff = Number(ctx.trap.data.data);
		if (i32(ctx.readU32(info + iosbOff)) < 0) return 'decline';
		const guestRecords = Math.floor(ctx.readU32(info + iosbOff + 4) / KEYBOARD_INPUT_DATA_SIZE);
		const q = this.keyQueue;
		const n = Math.min(q.length, MAXIMUM_ITEMS_READ);
		const buf = new Uint8Array(n * KEYBOARD_INPUT_DATA_SIZE);
		const dv = new DataView(buf.buffer);
		for (let k = 0; k < n; k++) {
			// UnitId, MakeCode, Flags, Reserved, ExtraInformation
			dv.setUint16(k * KEYBOARD_INPUT_DATA_SIZE + 2, q[k].makeCode, true);
			dv.setUint16(k * KEYBOARD_INPUT_DATA_SIZE + 4, q[k].flags, true);
		}
		if (n > 0) ctx.writeBytes(info + dataOff, buf);
		ctx.writeU32(info + iosbOff + 4, buf.length);
		q.splice(0, n);
		this.keyDoorbells = Math.max(0, this.keyDoorbells - Math.max(1, guestRecords));
		this.ringIfIdle();
		return 'decline';
	}

	// ---------------------------------------------------------------------------------------
	// GDI: guest memory and VRAM
	// ---------------------------------------------------------------------------------------

	private isRam(ctx: GuestHleCallContext, pa: number, len: number): boolean {
		return pa + len <= ctx.mem.ramSize && (pa + len <= 0xa0000 || pa >= 0x100000);
	}

	// offset into VRAM, or -1 when [pa, pa+len) is not inside the linear framebuffer
	private lfbOffset(pa: number, len: number): number {
		const lfb = this.lfb;
		if (lfb === null) return -1;
		const off = pa - lfb.lfbBase;
		return off >= 0 && off + len <= lfb.vramSize ? off : -1;
	}

	// Copies bytes into VRAM through the adapter, one dword at a time where aligned, skipping
	// dwords that already hold the value (the adapter would only compare them again).
	private writeLfb(off: number, src: Uint8Array, so: number, len: number): void {
		const lfb = this.lfb as Win32kLfb;
		const vram = lfb.vram;
		let k = 0;
		while (k < len && ((off + k) & 3) !== 0) {
			if (vram[off + k] !== src[so + k]) lfb.write8(off + k, src[so + k]);
			k++;
		}
		for (; k + 4 <= len; k += 4) {
			const o = off + k;
			const a = so + k;
			if (
				vram[o] === src[a] &&
				vram[o + 1] === src[a + 1] &&
				vram[o + 2] === src[a + 2] &&
				vram[o + 3] === src[a + 3]
			)
				continue;
			lfb.write32(o, (src[a] | (src[a + 1] << 8) | (src[a + 2] << 16) | (src[a + 3] << 24)) >>> 0);
		}
		for (; k < len; k++) if (vram[off + k] !== src[so + k]) lfb.write8(off + k, src[so + k]);
	}

	// The bytes of a physical range that is RAM or VRAM, or null for other MMIO.
	private physView(ctx: GuestHleCallContext, pa: number, len: number): Uint8Array | null {
		if (this.isRam(ctx, pa, len)) return ctx.mem.ram.subarray(pa, pa + len);
		const off = this.lfbOffset(pa, len);
		return off >= 0 ? (this.lfb as Win32kLfb).vram.subarray(off, off + len) : null;
	}

	private writePhys(ctx: GuestHleCallContext, pa: number, src: Uint8Array, so: number, len: number): void {
		if (this.isRam(ctx, pa, len)) {
			ctx.mem.ram.set(src.subarray(so, so + len), pa);
			ctx.mem.noteRamWrite(pa, len);
			return;
		}
		const off = this.lfbOffset(pa, len);
		if (off >= 0) {
			this.writeLfb(off, src, so, len);
			return;
		}
		for (let k = 0; k < len; k++) ctx.mem.writePhys8(pa + k, src[so + k]);
	}

	// memmove of guest linear memory, RAM and VRAM at host speed. Every page is translated before
	// anything is written, so a page fault restarts the call with no guest state changed.
	private moveGuest(ctx: GuestHleCallContext, dst: number, src: number, n: number): void {
		if (n <= 0 || dst === src) return;
		const sp = ctx.probe(src, n, false, this.srcChunks);
		const dp = ctx.probe(dst, n, true, this.dstChunks);
		// gather the source first: overlapping moves and VRAM to VRAM scrolls then need no care
		let data: Uint8Array;
		if (sp.length === 1) {
			const v = this.physView(ctx, sp[0].pa, n);
			data = v !== null ? v.slice() : ctx.readBytes(src, n);
		} else {
			data = new Uint8Array(n);
			let o = 0;
			for (const c of sp) {
				const v = this.physView(ctx, c.pa, c.len);
				if (v !== null) data.set(v, o);
				else for (let k = 0; k < c.len; k++) data[o + k] = ctx.mem.readPhys8(c.pa + k);
				o += c.len;
			}
		}
		let o = 0;
		for (const c of dp) {
			this.writePhys(ctx, c.pa, data, o, c.len);
			o += c.len;
		}
	}

	// reads [va, va+n) as one array (RAM, VRAM or MMIO)
	private readGuest(ctx: GuestHleCallContext, va: number, n: number): Uint8Array {
		const sp = ctx.probe(va, n, false, this.srcChunks);
		if (sp.length === 1) {
			const v = this.physView(ctx, sp[0].pa, n);
			if (v !== null) return v;
		}
		return ctx.readBytes(va, n);
	}

	// vSrcAlignCopyMemory(pjDst, pjSrc, c): GDI's per-scanline copy for source copy blts, the
	// window drag and scroll hot path. memmove semantics (RtlMoveMemory when the source overlaps the
	// destination from below, a forward copy otherwise).
	private srcAlignCopy(ctx: GuestHleCallContext, target: Win32kTarget): GuestHleResult {
		const dst = ctx.argU32(0);
		const src = ctx.argU32(1);
		const n = ctx.argU32(2);
		if (n > 0x1000000) return 'decline';
		if (this.diffMode) {
			const plan: DiffPlan = {
				rows: [{ va: dst, len: n }],
				expected: this.readGuest(ctx, src, n).slice(),
				note: `dst=0x${dst.toString(16)} src=0x${src.toString(16)} n=${n}`,
			};
			return this.beginDiff(ctx, target, plan, 3);
		}
		this.moveGuest(ctx, dst, src, n);
		ctx.ret(0);
		return 'return';
	}

	// vSrcCopyS32D32Identity(PBLTINFO psb): a 32bpp source copy blt with no color translation, one
	// call per clipped rectangle (window drags, scrolls, cached bitmaps to the screen). Each row is
	// a memmove (vSrcAlignCopyMemory or RtlMoveMemory in the guest), done in the guest's row order
	// so overlapping scrolls come out the same.
	private srcCopyS32D32(ctx: GuestHleCallContext, target: Win32kTarget): GuestHleResult {
		const psb = ctx.argU32(0);
		const pjSrc = ctx.readU32(psb + BI_PJSRC);
		const pjDst = ctx.readU32(psb + BI_PJDST);
		const xDir = i32(ctx.readU32(psb + BI_XDIR));
		const cx = i32(ctx.readU32(psb + BI_CX));
		const cy = i32(ctx.readU32(psb + BI_CY));
		const dSrc = i32(ctx.readU32(psb + BI_DELTA_SRC));
		const dDst = i32(ctx.readU32(psb + BI_DELTA_DST));
		const xs = i32(ctx.readU32(psb + BI_XSRC));
		const xd = i32(ctx.readU32(psb + BI_XDST));
		// the guest loop never ends for cy 0
		if (cx <= 0 || cy <= 0 || cx > 0x10000 || cy > 0x10000) return 'decline';
		const back = xDir < 0 ? cx - 1 : 0;
		const src0 = (pjSrc + 4 * (xs - back)) >>> 0;
		const dst0 = (pjDst + 4 * (xd - back)) >>> 0;
		const n = cx * 4;
		if (this.diffMode) {
			// replay the row moves over an overlay of the bytes already written
			const overlay = new Map<number, number>();
			const rows: { va: number; len: number }[] = [];
			const parts: Uint8Array[] = [];
			for (let y = 0; y < cy; y++) {
				const sv = (src0 + y * dSrc) >>> 0;
				const dv = (dst0 + y * dDst) >>> 0;
				const got = ctx.readBytes(sv, n).slice();
				for (let k = 0; k < n; k++) {
					const o = overlay.get((sv + k) >>> 0);
					if (o !== undefined) got[k] = o;
				}
				for (let k = 0; k < n; k++) overlay.set((dv + k) >>> 0, got[k]);
				rows.push({ va: dv, len: n });
			}
			for (const r of rows) {
				const b = new Uint8Array(n);
				for (let k = 0; k < n; k++) b[k] = overlay.get((r.va + k) >>> 0) as number;
				parts.push(b);
			}
			const expected = new Uint8Array(n * cy);
			parts.forEach((b, k) => expected.set(b, k * n));
			return this.beginDiff(
				ctx,
				target,
				{ rows, expected, note: `cx=${cx} cy=${cy} xDir=${xDir} dSrc=${dSrc} dDst=${dDst}` },
				1
			);
		}
		// every page first: a fault after some rows moved would replay overlapping rows wrongly
		for (let y = 0; y < cy; y++) {
			ctx.probe((src0 + y * dSrc) >>> 0, n, false, this.srcChunks);
			ctx.probe((dst0 + y * dDst) >>> 0, n, true, this.dstChunks);
		}
		for (let y = 0; y < cy; y++) this.moveGuest(ctx, (dst0 + y * dDst) >>> 0, (src0 + y * dSrc) >>> 0, n);
		ctx.ret(0);
		return 'return';
	}

	// vSrcOpaqCopyS1D32(pjSrcIn, SrcLeft, DeltaSrcIn, pjDstIn, DstLeft, DstRight, DeltaDstIn, cy,
	// uF, uB, pSurf): expands a 1bpp source (glyphs, mono bitmaps) into a 32bpp destination, set
	// bits uF and clear bits uB. Opaque text in Notepad and every menu and dialog goes through it.
	private opaqueS1D32(ctx: GuestHleCallContext, target: Win32kTarget, transparent = false): GuestHleResult {
		const pjSrc = ctx.argU32(0);
		const srcLeft = i32(ctx.argU32(1));
		const deltaSrc = i32(ctx.argU32(2));
		const pjDst = ctx.argU32(3);
		const dstLeft = i32(ctx.argU32(4));
		const dstRight = i32(ctx.argU32(5));
		const deltaDst = i32(ctx.argU32(6));
		const cy = i32(ctx.argU32(7));
		const uF = ctx.argU32(8);
		const uB = ctx.argU32(9);
		const cx = dstRight - dstLeft;
		// the guest loops never end for an empty rectangle, so it never passes one
		if (cx <= 0 || cy <= 0 || cx > 0x10000 || cy > 0x10000 || srcLeft < 0) return 'decline';
		const ix = srcLeft & 7;
		const srcBytes = (cx + ix + 7) >> 3;
		const row = new Uint8Array(cx * 4);
		const fb = [
			uB & 255,
			(uB >>> 8) & 255,
			(uB >>> 16) & 255,
			uB >>> 24,
			uF & 255,
			(uF >>> 8) & 255,
			(uF >>> 16) & 255,
			uF >>> 24,
		];
		const rows: { va: number; len: number }[] = [];
		const out: Uint8Array[] = [];
		// read every source row first: a fault leaves the guest untouched
		const srcRows: Uint8Array[] = [];
		for (let y = 0; y < cy; y++)
			srcRows.push(this.readGuest(ctx, (pjSrc + (srcLeft >> 3) + y * deltaSrc) >>> 0, srcBytes));
		for (let y = 0; y < cy; y++) {
			const bits = srcRows[y];
			const va = (pjDst + dstLeft * 4 + y * deltaDst) >>> 0;
			// transparent: clear bits keep the destination, so the row starts as the guest's own
			if (transparent) row.set(this.readGuest(ctx, va, cx * 4));
			for (let i = 0; i < cx; i++) {
				const b = ix + i;
				const c = ((bits[b >> 3] >> (7 - (b & 7))) & 1) << 2;
				if (transparent && c === 0) continue;
				const o = i * 4;
				row[o] = fb[c];
				row[o + 1] = fb[c + 1];
				row[o + 2] = fb[c + 2];
				row[o + 3] = fb[c + 3];
			}
			rows.push({ va, len: cx * 4 });
			out.push(row.slice());
		}
		if (this.diffMode) {
			const expected = new Uint8Array(cx * 4 * cy);
			out.forEach((r, k) => expected.set(r, k * cx * 4));
			return this.beginDiff(ctx, target, { rows, expected, note: `cx=${cx} cy=${cy} srcLeft=${srcLeft}` }, 11);
		}
		// translate every destination page before the first write
		for (const r of rows) ctx.probe(r.va, r.len, true, this.dstChunks);
		for (let y = 0; y < cy; y++) {
			const dp = ctx.probe(rows[y].va, rows[y].len, true, this.dstChunks);
			let o = 0;
			for (const c of dp) {
				this.writePhys(ctx, c.pa, out[y], o, c.len);
				o += c.len;
			}
		}
		ctx.ret(0);
		return 'return';
	}

	// ---------------------------------------------------------------------------------------
	// differential mode
	// ---------------------------------------------------------------------------------------

	// Runs the guest code of a drawing trap after the host computed its result into `plan`, and
	// compares when the guest returns: the return address is redirected to a return trap in the
	// five padding bytes in front of the function (every hot patchable win32k function has them).
	protected beginDiff(
		ctx: GuestHleCallContext,
		target: Win32kTarget,
		plan: DiffPlan,
		stackArgs: number
	): GuestHleResult {
		const trap = ctx.trap;
		const retTrap = this.returnTrapFor(trap);
		if (retTrap === null) return 'decline';
		const esp = ctx.cpu.reg32(REG_ESP);
		const returnTo = ctx.readU32(esp);
		ctx.writeU32(esp, Number(retTrap.va) >>> 0);
		this.pendingDiffs.push({ target, plan, returnTo, espAfter: (esp + 4 + stackArgs * 4) >>> 0 });
		if (this.pendingDiffs.length > 64) this.pendingDiffs.shift();
		return 'decline';
	}

	private returnTrapFor(trap: GuestHleTrap): GuestHleTrap | null {
		const key = trap.spec.name;
		const have = this.returnTraps.get(key);
		if (have !== undefined) return have.active ? have : null;
		const mod = this.mod;
		if (mod === null) return null;
		const va = trap.va - 5n;
		const space = new GuestAddressSpace(this.traps.mem, {
			cr0: 0x80000001,
			cr3: trap.cr3,
			cr4: this.cr4,
			longMode: false,
		});
		const spec: GuestHleTrapSpec = {
			name: `${key}:return`,
			convention: 'cdecl',
			argCount: 0,
			signatures: ['909090', 'cccccc'],
			sessionSpace: true,
			handler: (c) => this.diffReturn(c),
		};
		const rt = this.traps.installTrap(space, va, spec);
		if (rt === null) return null;
		this.returnTraps.set(key, rt);
		return rt;
	}

	// cr4 of the guest at the last poll (PAE matters for the return trap's page walk)
	cr4 = 0;

	private diffReturn(ctx: GuestHleCallContext): GuestHleResult {
		const esp = ctx.cpu.reg32(REG_ESP);
		const idx = this.pendingDiffs.findIndex((p) => p.espAfter === esp);
		if (idx < 0) {
			// no record (lost to the 64-entry cap): nothing to return to safely
			ctx.cpu.raiseInvalidOpcode();
		}
		const p = this.pendingDiffs[idx];
		this.pendingDiffs.splice(idx, 1);
		const s = this.targets.get(p.target.name);
		let off = 0;
		let bad = -1;
		for (const r of p.plan.rows) {
			const got = ctx.readBytes(r.va, r.len);
			for (let k = 0; k < r.len; k++) {
				if (got[k] !== p.plan.expected[off + k]) {
					bad = off + k;
					break;
				}
			}
			if (bad >= 0) break;
			off += r.len;
		}
		if (s) {
			s.diffChecks++;
			if (bad >= 0) {
				s.diffMismatches++;
				this.log?.(`win32k HLE diff: ${p.target.name} differs at byte ${bad} (${p.plan.note}); trap disabled`);
				this.setTrapEnabled(p.target.name, false);
			}
		}
		ctx.cpu.setIp32(p.returnTo);
		void REG_EAX;
		return 'return';
	}

	// ---------------------------------------------------------------------------------------
	// targets
	// ---------------------------------------------------------------------------------------

	private gdiTarget(
		name: string,
		scan: string,
		argCount: number,
		prepare: ((entry: Uint8Array) => Record<string, number> | null) | null,
		handler: (ctx: GuestHleCallContext, t: Win32kTarget) => GuestHleResult
	): Win32kTarget {
		const t: Win32kTarget = {
			name,
			group: 'gdi',
			scan,
			spec: {
				name: `win32k.sys!${name}`,
				convention: 'stdcall',
				argCount,
				signatures: ['8bff558bec'],
				mayDecline: true,
				prepare: prepare ?? undefined,
				handler: (ctx) => handler(ctx, t),
			},
		};
		return t;
	}

	private buildTargets(): Win32kTarget[] {
		// XP SP2 and later builds start every function with the hot patch mov edi,edi; NT 4.0 and
		// 2000 start with push ebp; mov ebp,esp
		const hotPatch = ['8bff558bec', '558bec'];
		return [
			{
				name: 'EngSetPointerShape',
				group: 'cursor',
				spec: {
					name: 'win32k.sys!EngSetPointerShape',
					convention: 'stdcall',
					argCount: 10,
					signatures: hotPatch,
					mayDecline: true,
					handler: (ctx) => this.setPointerShape(ctx),
				},
			},
			{
				name: 'EngMovePointer',
				group: 'cursor',
				spec: {
					name: 'win32k.sys!EngMovePointer',
					convention: 'stdcall',
					argCount: 4,
					signatures: hotPatch,
					mayDecline: true,
					handler: (ctx) => this.movePointer(ctx),
				},
			},
			{
				// not exported: found by its entry and the DEVICEINFO accesses that follow it, which
				// also give the iosb and record buffer offsets (0x28 and 0x58 on XP SP3)
				name: 'ProcessMouseInput',
				group: 'input',
				scan: '8bff558bec 5151 53 e8???????? 33db 391d???????? a3???????? 0f85',
				spec: {
					name: 'win32k.sys!ProcessMouseInput',
					convention: 'stdcall',
					argCount: 1,
					signatures: ['8bff558bec'],
					mayDecline: true,
					prepare: (entry) => {
						let iosb = -1;
						let data = -1;
						for (let k = 0; k + 3 < entry.length; k++) {
							// cmp [edi+iosb.Status], ebx; jl
							if (
								iosb < 0 &&
								entry[k] === 0x39 &&
								entry[k + 1] === 0x5f &&
								entry[k + 3] === 0x0f &&
								entry[k + 4] === 0x8c
							)
								iosb = entry[k + 2];
							// lea esi, [edi+mouse.Data]
							if (data < 0 && entry[k] === 0x8d && entry[k + 1] === 0x77) data = entry[k + 2];
						}
						return iosb > 0 && data > iosb ? { iosb, data } : null;
					},
					handler: (ctx) => this.processMouseInput(ctx),
				},
			},
			{
				// not exported: its entry, then mov edi,[esi+iosb.Information] and
				// lea eax,[esi+keyboard.Data] (0x2C and 0x70 on XP SP3)
				name: 'ProcessKeyboardInput',
				group: 'input',
				scan: '8bff558bec 53 56 57 e8???????? a1???????? 85c0 8b7508 74?? 8378??00 77?? 8b7e?? 8d46??',
				spec: {
					name: 'win32k.sys!ProcessKeyboardInput',
					convention: 'stdcall',
					argCount: 1,
					signatures: ['8bff558bec'],
					mayDecline: true,
					prepare: (entry) => {
						const at = findBytes(entry, [0x03, 0xf8, 0x3b, 0xc7]);
						if (
							at < 6 ||
							entry[at - 6] !== 0x8b ||
							entry[at - 5] !== 0x7e ||
							entry[at - 3] !== 0x8d ||
							entry[at - 2] !== 0x46
						)
							return null;
						const iosb = entry[at - 4] - 4;
						const data = entry[at - 1];
						return iosb > 0 && data > iosb ? { iosb, data } : null;
					},
					handler: (ctx) => this.processKeyboardInput(ctx),
				},
			},
			this.gdiTarget(
				'vSrcAlignCopyMemory',
				'8bff558bec 8b450c 8b4d08 3bc1 72',
				3,
				(entry) => (findBytes(entry, [0x0f, 0x6f, 0x06, 0x0f, 0x7f, 0x07]) >= 0 ? {} : null),
				(ctx, t) => this.srcAlignCopy(ctx, t)
			),
			this.gdiTarget(
				'vSrcCopyS32D32Identity',
				'8bff558bec 51 53 56 8b7508 837e0c00 8b4624 8b4e04 57 8d3c81 8b462c 8b4e08 8d1c81',
				1,
				null,
				(ctx, t) => this.srcCopyS32D32(ctx, t)
			),
			this.gdiTarget(
				'vSrcTranCopyS1D32',
				'8bff558bec 8b450c 8b4d18 8b5514 53 56 8b7520 57 8bf8 c1f803 034508 8d148a',
				11,
				null,
				(ctx, t) => this.opaqueS1D32(ctx, t, true)
			),
			this.gdiTarget(
				'vSrcOpaqCopyS1D32',
				'8bff558bec 83ec24 8b550c a1???????? 8b4d18 53 56 8bf2 c1fa03 035508 8945fc 8b4514 8d0488',
				11,
				null,
				(ctx, t) => this.opaqueS1D32(ctx, t)
			),
		];
	}
}
