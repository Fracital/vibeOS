// IA-32e x86-64 Long Mode WebAssembly i64 Basic Block / Superblock JIT Compiler.
// Compiles hot 64-bit basic blocks, self-loops, and multi-branch superblocks directly
// into WebAssembly i64 machine code with zero per-instruction JS BigInt allocations.

import type { X64Engine } from './x64';

const MASK64 = 0xFFFFFFFFFFFFFFFFn;
const EFER_LMA = 1n << 10n;
const FLAG_TF = 1n << 8n;

const WASM = {
	TYPE_I32: 0x7F,
	TYPE_I64: 0x7E,
	BLOCK_VOID: 0x40,
	BLOCK: 0x02,
	LOOP: 0x03,
	IF: 0x04,
	ELSE: 0x05,
	END: 0x0B,
	BR: 0x0C,
	BR_IF: 0x0D,
	RETURN: 0x0F,
	CALL: 0x10,
	SELECT: 0x1B,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
	I32_LOAD: 0x28,
	I64_LOAD: 0x29,
	I32_LOAD8_U: 0x2D,
	I32_LOAD16_U: 0x2F,
	I64_LOAD8_U: 0x31,
	I64_LOAD16_U: 0x33,
	I64_LOAD32_U: 0x35,
	I32_STORE: 0x36,
	I64_STORE: 0x37,
	I32_STORE8: 0x3A,
	I32_STORE16: 0x3B,
	I64_STORE8: 0x3C,
	I64_STORE16: 0x3D,
	I64_STORE32: 0x3E,
	I32_CONST: 0x41,
	I64_CONST: 0x42,
	I32_EQZ: 0x45,
	I32_EQ: 0x46,
	I32_NE: 0x47,
	I32_LT_S: 0x48,
	I32_LT_U: 0x49,
	I32_GT_S: 0x4A,
	I32_GT_U: 0x4B,
	I32_LE_S: 0x4C,
	I32_LE_U: 0x4D,
	I32_GE_S: 0x4E,
	I32_GE_U: 0x4F,
	I64_EQZ: 0x50,
	I64_EQ: 0x51,
	I64_NE: 0x52,
	I64_LT_S: 0x53,
	I64_LT_U: 0x54,
	I64_GT_S: 0x55,
	I64_GT_U: 0x56,
	I64_LE_S: 0x57,
	I64_LE_U: 0x58,
	I64_GE_S: 0x59,
	I64_GE_U: 0x5A,
	I32_POPCNT: 0x69,
	I32_ADD: 0x6A,
	I32_SUB: 0x6B,
	I32_MUL: 0x6C,
	I32_AND: 0x71,
	I32_OR: 0x72,
	I32_XOR: 0x73,
	I32_SHL: 0x74,
	I32_SHR_S: 0x75,
	I32_SHR_U: 0x76,
	I32_ROTL: 0x77,
	I32_ROTR: 0x78,
	I64_CLZ: 0x79,
	I64_CTZ: 0x7A,
	I64_ADD: 0x7C,
	I64_SUB: 0x7D,
	I64_MUL: 0x7E,
	I64_DIV_U: 0x80,
	I64_REM_U: 0x82,
	I64_AND: 0x83,
	I64_OR: 0x84,
	I64_XOR: 0x85,
	I64_SHL: 0x86,
	I64_SHR_S: 0x87,
	I64_SHR_U: 0x88,
	I64_ROTL: 0x89,
	I64_ROTR: 0x8A,
	I32_WRAP_I64: 0xA7,
	I64_EXTEND_I32_S: 0xAC,
	I64_EXTEND_I32_U: 0xAD,
} as const;

// Imported JS memory helpers (zero BigInt on 8/16/32/64-bit calls: addresses passed as lo/hi i32,
// and 64-bit values transferred via STATE_OFF.MEM_VAL in linear memory).
const IMP = {
	R8: 0,  // (lo: i32, hi: i32) -> i32
	R16: 1, // (lo: i32, hi: i32) -> i32
	R32: 2, // (lo: i32, hi: i32) -> i32
	R64: 3, // (lo: i32, hi: i32) -> void (writes STATE_OFF.MEM_VAL)
	W8: 4,  // (lo: i32, hi: i32, val: i32) -> void
	W16: 5, // (lo: i32, hi: i32, val: i32) -> void
	W32: 6, // (lo: i32, hi: i32, val: i32) -> void
	W64: 7, // (lo: i32, hi: i32) -> void (reads STATE_OFF.MEM_VAL)
} as const;

// Byte offsets inside the 64 KiB metadata page at `metaBase`.
const STATE_OFF = {
	REGS: 0,          // 16 * 8 = 128 bytes (RAX..R15)
	RIP: 128,         // i64
	RFLAGS: 136,      // i64
	FS_BASE: 144,     // i64
	GS_BASE: 152,     // i64
	MEM_VAL: 160,     // i64 (scratch for fallback R64/W64)
	SMC_NEXT_RIP: 168, // i64 (next instruction RIP for intra-block SMC bailout)
	CR8: 176,         // i64 (APIC TPR / IRQL, 4-bit value)
	XMM: 256,         // 16 * 16 = 256 bytes (XMM0..XMM15, 32 x i64)
} as const;

const SMC_BAILOUT = { isSmcBailout: true };

const TLB_SLOTS = 2048;
const TLB_MASK = TLB_SLOTS - 1;
const TLB_VPN_OFF = 4096;    // 2048 * 8 = 16384 bytes (i64 VPN) -> 4096..20479
const TLB_PHYS_OFF = 20480;  // 2048 * 4 = 8192 bytes (i32 phys page base) -> 20480..28671
const TLB_FLAGS_OFF = 28672; // 2048 * 4 = 8192 bytes (i32 flags) -> 28672..36863

const FAST_BLOCK_SLOTS = 4096;
const FAST_BLOCK_MASK = FAST_BLOCK_SLOTS - 1;

const X64_TLB_READ = 1;
const X64_TLB_WRITE = 2;
const X64_TLB_USER = 4;

// Fixed locals in compiled function `(param maxInstrs: i32) -> (result i32)`.
const LOC = {
	MAX_INSTRS: 0, // param i32
	// i64 locals: 1..28 (28 i64 locals)
	RAX: 1,        // 1..16 = RAX..R15
	RFLAGS: 17,
	NEXT_RIP: 18,
	TMP_A: 19,
	TMP_B: 20,
	TMP_RES: 21,
	TMP_ADDR: 22,
	MEM_ADDR: 23,
	MEM_VAL: 24,
	MEM_VPN: 25,
	FS_BASE: 26,
	GS_BASE: 27,
	TMP_C: 28,
	// i32 locals: 29..32 (4 i32 locals)
	ITERS: 29,
	TMP_I32: 30,
	MEM_PHYS: 31,
	TLB_SLOT: 32,
	I64_COUNT: 28,
	I32_COUNT: 4,
} as const;

const F_CF = 0x0001;
const F_PF = 0x0004;
const F_AF = 0x0010;
const F_ZF = 0x0040;
const F_SF = 0x0080;
const F_IF = 0x0200;
const F_DF = 0x0400;
const F_OF = 0x0800;

const F_ARITH_MASK = F_CF | F_PF | F_AF | F_ZF | F_SF | F_OF;
const F_INC_MASK = F_PF | F_AF | F_ZF | F_SF | F_OF;

const MAX_BLOCK_INSTRS = 128;
const MAX_CACHE_BLOCKS = 32768;
const MAX_LOOP_INSTRS = 65536;

// Tracks which X64WasmJit instance currently owns the shared metaBase TLB in a given WebAssembly.Memory
// so SMP CPUs switching bursts with different CR3/code pages never read stale inline TLB entries.
const activeMetaTlbOwner = new WeakMap<WebAssembly.Memory, X64WasmJit>();

function pushU32Leb(out: number[], val: number): void {
	let v = val >>> 0;
	do {
		let b = v & 0x7F;
		v >>>= 7;
		if (v !== 0) b |= 0x80;
		out.push(b);
	} while (v !== 0);
}

function pushI32Leb(out: number[], val: number): void {
	let v = val | 0;
	while (true) {
		const b = v & 0x7F;
		v >>= 7;
		if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) {
			out.push(b);
			break;
		}
		out.push(b | 0x80);
	}
}

function pushI64Leb(out: number[], val: bigint): void {
	// Sign-interpret 64-bit value
	let v = BigInt.asIntN(64, val);
	while (true) {
		const b = Number(v & 0x7Fn);
		v >>= 7n;
		if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) {
			out.push(b);
			break;
		}
		out.push(b | 0x80);
	}
}

function pushSection(out: number[], sectionId: number, payload: number[]): void {
	out.push(sectionId);
	pushU32Leb(out, payload.length);
	for (let i = 0; i < payload.length; i++) out.push(payload[i]);
}

function pushAscii(out: number[], str: string): void {
	pushU32Leb(out, str.length);
	for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0x7F);
}

interface X64ModRm {
	mod: number;
	reg: number; // 0..15 (includes REX.R)
	rm: number;  // 0..15 (includes REX.B)
	isMem: boolean;
	ripRel: boolean;
	hasSib: boolean;
	sibScale: number;
	sibIndex: number; // -1 if none, else 0..15
	sibBase: number;  // -1 if disp32-only, else 0..15
	disp: number;     // signed i32
}

interface X64Prefixes {
	rex: number;
	hasRex: boolean;
	rexW: boolean;
	rexR: boolean;
	rexX: boolean;
	rexB: boolean;
	op16: boolean;
	seg: number; // 0=none, 0x64=FS, 0x65=GS
	rep: number; // 0=none, 0xF2=REPNE, 0xF3=REP/REPE
	lock: boolean;
}

class X64WasmEmitter {
	readonly code: number[] = [];
	readonly metaBase: number;

	constructor(metaBase: number) {
		this.metaBase = metaBase >>> 0;
	}

	op(b: number): void {
		this.code.push(b);
	}

	truncate(len: number): void {
		this.code.length = len;
	}

	append(other: X64WasmEmitter): void {
		const src = other.code;
		for (let i = 0; i < src.length; i++) this.code.push(src[i]);
	}

	localGet(idx: number): void {
		this.code.push(WASM.LOCAL_GET);
		pushU32Leb(this.code, idx);
	}

	localSet(idx: number): void {
		this.code.push(WASM.LOCAL_SET);
		pushU32Leb(this.code, idx);
	}

	localTee(idx: number): void {
		this.code.push(WASM.LOCAL_TEE);
		pushU32Leb(this.code, idx);
	}

	regGet(r: number): void {
		this.localGet(LOC.RAX + (r & 15));
	}

	regSet(r: number): void {
		this.localSet(LOC.RAX + (r & 15));
	}

	regTee(r: number): void {
		this.localTee(LOC.RAX + (r & 15));
	}

	i32Const(v: number): void {
		this.code.push(WASM.I32_CONST);
		pushI32Leb(this.code, v | 0);
	}

	i64Const(v: bigint): void {
		this.code.push(WASM.I64_CONST);
		pushI64Leb(this.code, v);
	}

	i64ConstN(v: number): void {
		this.i64Const(BigInt(v));
	}

	call(fnIdx: number): void {
		this.code.push(WASM.CALL);
		pushU32Leb(this.code, fnIdx);
	}

	br(depth: number): void {
		this.code.push(WASM.BR);
		pushU32Leb(this.code, depth);
	}

	brIf(depth: number): void {
		this.code.push(WASM.BR_IF);
		pushU32Leb(this.code, depth);
	}

	loadMem(opcode: number, alignLog2: number, offset: number): void {
		this.code.push(opcode, alignLog2);
		pushU32Leb(this.code, offset >>> 0);
	}

	storeMem(opcode: number, alignLog2: number, offset: number): void {
		this.code.push(opcode, alignLog2);
		pushU32Leb(this.code, offset >>> 0);
	}

	loadStateI64(off: number): void {
		this.i32Const(0);
		this.loadMem(WASM.I64_LOAD, 0x03, this.metaBase + off);
	}

	storeStateI64(off: number, loc: number): void {
		this.i32Const(0);
		this.localGet(loc);
		this.storeMem(WASM.I64_STORE, 0x03, this.metaBase + off);
	}

	storeStateI64Const(off: number, val: bigint): void {
		this.i32Const(0);
		this.i64Const(val);
		this.storeMem(WASM.I64_STORE, 0x03, this.metaBase + off);
	}

	emitSpillState(instrRip: bigint): void {
		for (let r = 0; r < 16; r++) {
			this.storeStateI64(STATE_OFF.REGS + r * 8, LOC.RAX + r);
		}
		this.storeStateI64(STATE_OFF.RFLAGS, LOC.RFLAGS);
		this.storeStateI64Const(STATE_OFF.RIP, instrRip);
	}

	// Read a register of size 1, 2, 4, or 8 bytes; leaves zero-extended i64 on stack.
	emitReadReg(r: number, sz: 1 | 2 | 4 | 8, hasRex: boolean): void {
		if (sz === 8) {
			this.regGet(r);
			return;
		}
		if (sz === 4) {
			this.regGet(r);
			this.i64Const(0xFFFFFFFFn);
			this.op(WASM.I64_AND);
			return;
		}
		if (sz === 2) {
			this.regGet(r);
			this.i64Const(0xFFFFn);
			this.op(WASM.I64_AND);
			return;
		}
		// sz === 1
		if (!hasRex && r >= 4 && r <= 7) {
			this.regGet(r - 4);
			this.i64Const(8n);
			this.op(WASM.I64_SHR_U);
			this.i64Const(0xFFn);
			this.op(WASM.I64_AND);
		} else {
			this.regGet(r);
			this.i64Const(0xFFn);
			this.op(WASM.I64_AND);
		}
	}

	// Write value in `valLoc` (i64) to register `r` of size 1, 2, 4, or 8 bytes.
	// 32-bit writes zero-extend to 64 bits; 16-bit and 8-bit preserve upper bits.
	emitWriteRegFromLocal(r: number, sz: 1 | 2 | 4 | 8, hasRex: boolean, valLoc: number): void {
		if (sz === 8) {
			this.localGet(valLoc);
			this.regSet(r);
			return;
		}
		if (sz === 4) {
			this.localGet(valLoc);
			this.i64Const(0xFFFFFFFFn);
			this.op(WASM.I64_AND);
			this.regSet(r);
			return;
		}
		if (sz === 2) {
			this.regGet(r);
			this.i64Const(~0xFFFFn);
			this.op(WASM.I64_AND);
			this.localGet(valLoc);
			this.i64Const(0xFFFFn);
			this.op(WASM.I64_AND);
			this.op(WASM.I64_OR);
			this.regSet(r);
			return;
		}
		// sz === 1
		if (!hasRex && r >= 4 && r <= 7) {
			const base = r - 4;
			this.regGet(base);
			this.i64Const(~0xFF00n);
			this.op(WASM.I64_AND);
			this.localGet(valLoc);
			this.i64Const(0xFFn);
			this.op(WASM.I64_AND);
			this.i64Const(8n);
			this.op(WASM.I64_SHL);
			this.op(WASM.I64_OR);
			this.regSet(base);
		} else {
			this.regGet(r);
			this.i64Const(~0xFFn);
			this.op(WASM.I64_AND);
			this.localGet(valLoc);
			this.i64Const(0xFFn);
			this.op(WASM.I64_AND);
			this.op(WASM.I64_OR);
			this.regSet(r);
		}
	}

	// Compute 64-bit effective address into LOC.TMP_ADDR (i64).
	emitEffAddr(m: X64ModRm, nextRip: bigint, seg: number): void {
		let hasTerm = false;
		if (m.ripRel) {
			this.i64Const((nextRip + BigInt(m.disp)) & MASK64);
			hasTerm = true;
		} else if (m.hasSib) {
			if (m.sibBase >= 0) {
				this.regGet(m.sibBase);
				hasTerm = true;
			}
			if (m.sibIndex >= 0) {
				this.regGet(m.sibIndex);
				if (m.sibScale > 0) {
					this.i64Const(BigInt(m.sibScale));
					this.op(WASM.I64_SHL);
				}
				if (hasTerm) this.op(WASM.I64_ADD);
				hasTerm = true;
			}
			if (m.disp !== 0 || !hasTerm) {
				this.i64Const(BigInt(m.disp));
				if (hasTerm) this.op(WASM.I64_ADD);
				hasTerm = true;
			}
		} else {
			this.regGet(m.rm);
			hasTerm = true;
			if (m.disp !== 0) {
				this.i64Const(BigInt(m.disp));
				this.op(WASM.I64_ADD);
			}
		}
		if (seg === 0x64) {
			this.localGet(LOC.FS_BASE);
			this.op(WASM.I64_ADD);
		} else if (seg === 0x65) {
			this.localGet(LOC.GS_BASE);
			this.op(WASM.I64_ADD);
		}
		this.localSet(LOC.TMP_ADDR);
	}

	// Pops 64-bit vaddr from stack, leaves zero-extended i64 loaded value on stack.
	emitMemLoad(sz: 1 | 2 | 4 | 8, inlineMem: boolean, isUser: boolean, instrRip: bigint): void {
		this.localSet(LOC.MEM_ADDR);
		const reqFlags = X64_TLB_READ | (isUser ? X64_TLB_USER : 0);

		const emitFallbackCall = (): void => {
			this.emitSpillState(instrRip);
			this.localGet(LOC.MEM_ADDR);
			this.op(WASM.I32_WRAP_I64);
			this.localGet(LOC.MEM_ADDR);
			this.i64Const(32n);
			this.op(WASM.I64_SHR_U);
			this.op(WASM.I32_WRAP_I64);
			if (sz === 8) {
				this.call(IMP.R64);
				this.loadStateI64(STATE_OFF.MEM_VAL);
			} else {
				this.call(sz === 1 ? IMP.R8 : sz === 2 ? IMP.R16 : IMP.R32);
				this.op(WASM.I64_EXTEND_I32_U);
			}
		};

		if (!inlineMem) {
			emitFallbackCall();
			return;
		}

		// Fast path: non-page-crossing && TLB hit -> direct linear-memory load!
		this.localGet(LOC.MEM_ADDR);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TMP_I32); // pageOff
		this.i32Const(0x1000 - sz);
		this.op(WASM.I32_LE_U);

		// Compute vpn and slot
		this.localGet(LOC.MEM_ADDR);
		this.i64Const(12n);
		this.op(WASM.I64_SHR_U);
		this.localTee(LOC.MEM_VPN);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(TLB_MASK);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TLB_SLOT);
		this.i32Const(3);
		this.op(WASM.I32_SHL);
		this.loadMem(WASM.I64_LOAD, 0x03, this.metaBase + TLB_VPN_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I64_EQ);
		this.op(WASM.I32_AND);

		this.localGet(LOC.TLB_SLOT);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.loadMem(WASM.I32_LOAD, 0x02, this.metaBase + TLB_FLAGS_OFF);
		this.i32Const(reqFlags);
		this.op(WASM.I32_AND);
		this.i32Const(reqFlags);
		this.op(WASM.I32_EQ);
		this.op(WASM.I32_AND);

		this.code.push(WASM.IF, WASM.TYPE_I64);
		this.localGet(LOC.TLB_SLOT);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.loadMem(WASM.I32_LOAD, 0x02, this.metaBase + TLB_PHYS_OFF);
		this.localGet(LOC.TMP_I32);
		this.op(WASM.I32_OR);
		if (sz === 1) this.loadMem(WASM.I64_LOAD8_U, 0x00, 0);
		else if (sz === 2) this.loadMem(WASM.I64_LOAD16_U, 0x00, 0);
		else if (sz === 4) this.loadMem(WASM.I64_LOAD32_U, 0x00, 0);
		else this.loadMem(WASM.I64_LOAD, 0x00, 0);
		this.op(WASM.ELSE);
		emitFallbackCall();
		this.op(WASM.END);
	}

	// Pops value (i64), then 64-bit vaddr (i64) from stack, and stores.
	emitMemStore(sz: 1 | 2 | 4 | 8, inlineMem: boolean, isUser: boolean, instrRip: bigint, nextRip: bigint): void {
		this.localSet(LOC.MEM_VAL);
		this.localSet(LOC.MEM_ADDR);
		const reqFlags = X64_TLB_WRITE | (isUser ? X64_TLB_USER : 0);

		const emitFallbackCall = (): void => {
			this.emitSpillState(instrRip);
			this.storeStateI64Const(STATE_OFF.SMC_NEXT_RIP, nextRip);
			if (sz === 8) {
				this.storeStateI64(STATE_OFF.MEM_VAL, LOC.MEM_VAL);
				this.localGet(LOC.MEM_ADDR);
				this.op(WASM.I32_WRAP_I64);
				this.localGet(LOC.MEM_ADDR);
				this.i64Const(32n);
				this.op(WASM.I64_SHR_U);
				this.op(WASM.I32_WRAP_I64);
				this.call(IMP.W64);
			} else {
				this.localGet(LOC.MEM_ADDR);
				this.op(WASM.I32_WRAP_I64);
				this.localGet(LOC.MEM_ADDR);
				this.i64Const(32n);
				this.op(WASM.I64_SHR_U);
				this.op(WASM.I32_WRAP_I64);
				this.localGet(LOC.MEM_VAL);
				this.op(WASM.I32_WRAP_I64);
				this.call(sz === 1 ? IMP.W8 : sz === 2 ? IMP.W16 : IMP.W32);
			}
		};

		if (!inlineMem) {
			emitFallbackCall();
			return;
		}

		this.localGet(LOC.MEM_ADDR);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TMP_I32); // pageOff
		this.i32Const(0x1000 - sz);
		this.op(WASM.I32_LE_U);

		this.localGet(LOC.MEM_ADDR);
		this.i64Const(12n);
		this.op(WASM.I64_SHR_U);
		this.localTee(LOC.MEM_VPN);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(TLB_MASK);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TLB_SLOT);
		this.i32Const(3);
		this.op(WASM.I32_SHL);
		this.loadMem(WASM.I64_LOAD, 0x03, this.metaBase + TLB_VPN_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I64_EQ);
		this.op(WASM.I32_AND);

		this.localGet(LOC.TLB_SLOT);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.loadMem(WASM.I32_LOAD, 0x02, this.metaBase + TLB_FLAGS_OFF);
		this.i32Const(reqFlags);
		this.op(WASM.I32_AND);
		this.i32Const(reqFlags);
		this.op(WASM.I32_EQ);
		this.op(WASM.I32_AND);

		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		this.localGet(LOC.TLB_SLOT);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.loadMem(WASM.I32_LOAD, 0x02, this.metaBase + TLB_PHYS_OFF);
		this.localGet(LOC.TMP_I32);
		this.op(WASM.I32_OR);
		this.localGet(LOC.MEM_VAL);
		if (sz === 1) this.storeMem(WASM.I64_STORE8, 0x00, 0);
		else if (sz === 2) this.storeMem(WASM.I64_STORE16, 0x00, 0);
		else if (sz === 4) this.storeMem(WASM.I64_STORE32, 0x00, 0);
		else this.storeMem(WASM.I64_STORE, 0x00, 0);
		this.op(WASM.ELSE);
		emitFallbackCall();
		this.op(WASM.END);
	}

	// Emit SZP flags into TMP_I32 (i32) from `resLoc` (i64, already masked to `sz` bytes).
	private emitSzpIntoTmpI32(resLoc: number, sz: 1 | 2 | 4 | 8): void {
		const signBit = sz === 8 ? 63n : sz === 4 ? 31n : sz === 2 ? 15n : 7n;
		// ZF = (res == 0) ? F_ZF : 0
		this.i32Const(F_ZF);
		this.i32Const(0);
		this.localGet(resLoc);
		this.op(WASM.I64_EQZ);
		this.op(WASM.SELECT);

		// SF = ((res >> signBit) & 1) ? F_SF : 0
		this.localGet(resLoc);
		this.i64Const(signBit);
		this.op(WASM.I64_SHR_U);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(1);
		this.op(WASM.I32_AND);
		this.i32Const(7); // F_SF = 1 << 7
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		// PF = ((popcnt(res & 0xFF) & 1) == 0) ? F_PF : 0
		this.i32Const(F_PF);
		this.i32Const(0);
		this.localGet(resLoc);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(0xFF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_POPCNT);
		this.i32Const(1);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_EQZ);
		this.op(WASM.SELECT);
		this.op(WASM.I32_OR);

		this.localSet(LOC.TMP_I32);
	}

	// Logic flags: SF, ZF, PF from resLoc; CF=0, OF=0, AF=0.
	emitLogicFlags(resLoc: number, sz: 1 | 2 | 4 | 8): void {
		this.emitSzpIntoTmpI32(resLoc, sz);
		this.localGet(LOC.RFLAGS);
		this.i64Const(BigInt(~F_ARITH_MASK));
		this.op(WASM.I64_AND);
		this.localGet(LOC.TMP_I32);
		this.op(WASM.I64_EXTEND_I32_U);
		this.op(WASM.I64_OR);
		this.localSet(LOC.RFLAGS);
	}

	// ADD / ADC / INC flags: TMP_A = dst, TMP_B = src, TMP_RES = masked result.
	emitAddFlags(sz: 1 | 2 | 4 | 8, preserveCf: boolean, withCarryIn = false): void {
		const signBit = sz === 8 ? 63n : sz === 4 ? 31n : sz === 2 ? 15n : 7n;
		this.emitSzpIntoTmpI32(LOC.TMP_RES, sz);

		// AF = ((a ^ b ^ res) & 0x10)
		this.localGet(LOC.TMP_I32);
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I64_XOR);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I64_XOR);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(F_AF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);

		// OF = (((~(a ^ b)) & (a ^ res)) >> signBit) & 1 -> << 11
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I64_XOR);
		this.i64Const(-1n);
		this.op(WASM.I64_XOR);
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I64_XOR);
		this.op(WASM.I64_AND);
		this.i64Const(signBit);
		this.op(WASM.I64_SHR_U);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(1);
		this.op(WASM.I32_AND);
		this.i32Const(11);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		if (!preserveCf) {
			if (sz === 8) {
				// For 64-bit ADD: CF = (res <u a) || (withCarryIn && carryIn && res == a)
				if (!withCarryIn) {
					this.localGet(LOC.TMP_RES);
					this.localGet(LOC.TMP_A);
					this.op(WASM.I64_LT_U);
				} else {
					// carry = (res <u a) || (res == a && b_plus_c_wrapped => cf_in != 0)
					// Actually for ADC: if cf_in=0 then res <u a; if cf_in=1 then res <=u a.
					this.localGet(LOC.TMP_RES);
					this.localGet(LOC.TMP_A);
					this.op(WASM.I64_LE_U);
					this.localGet(LOC.TMP_RES);
					this.localGet(LOC.TMP_A);
					this.op(WASM.I64_LT_U);
					this.localGet(LOC.RFLAGS);
					this.op(WASM.I32_WRAP_I64);
					this.i32Const(F_CF);
					this.op(WASM.I32_AND);
					this.op(WASM.SELECT);
				}
			} else {
				const shift = sz === 4 ? 32n : sz === 2 ? 16n : 8n;
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I64_ADD);
				if (withCarryIn) {
					this.localGet(LOC.RFLAGS);
					this.i64Const(1n);
					this.op(WASM.I64_AND);
					this.op(WASM.I64_ADD);
				}
				this.i64Const(shift);
				this.op(WASM.I64_SHR_U);
				this.op(WASM.I32_WRAP_I64);
				this.i32Const(1);
				this.op(WASM.I32_AND);
			}
			this.op(WASM.I32_OR);
		}
		this.localSet(LOC.TMP_I32);

		const clearMask = preserveCf ? F_INC_MASK : F_ARITH_MASK;
		this.localGet(LOC.RFLAGS);
		this.i64Const(BigInt(~clearMask));
		this.op(WASM.I64_AND);
		this.localGet(LOC.TMP_I32);
		this.op(WASM.I64_EXTEND_I32_U);
		this.op(WASM.I64_OR);
		this.localSet(LOC.RFLAGS);
	}

	// SUB / CMP / SBB / DEC flags: TMP_A = dst, TMP_B = src, TMP_RES = masked result.
	emitSubFlags(sz: 1 | 2 | 4 | 8, preserveCf: boolean, withBorrowIn = false): void {
		const signBit = sz === 8 ? 63n : sz === 4 ? 31n : sz === 2 ? 15n : 7n;
		this.emitSzpIntoTmpI32(LOC.TMP_RES, sz);

		// AF = ((a ^ b ^ res) & 0x10)
		this.localGet(LOC.TMP_I32);
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I64_XOR);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I64_XOR);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(F_AF);
		this.op(WASM.I32_AND);
		this.op(WASM.I32_OR);

		// OF = (((a ^ b) & (a ^ res)) >> signBit) & 1 -> << 11
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_B);
		this.op(WASM.I64_XOR);
		this.localGet(LOC.TMP_A);
		this.localGet(LOC.TMP_RES);
		this.op(WASM.I64_XOR);
		this.op(WASM.I64_AND);
		this.i64Const(signBit);
		this.op(WASM.I64_SHR_U);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(1);
		this.op(WASM.I32_AND);
		this.i32Const(11);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);

		if (!preserveCf) {
			if (!withBorrowIn) {
				// CF = (a <u b)
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I64_LT_U);
			} else {
				// For SBB: if cf_in=0 -> (a <u b); if cf_in=1 -> (a <=u b)
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I64_LE_U);
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_B);
				this.op(WASM.I64_LT_U);
				this.localGet(LOC.RFLAGS);
				this.op(WASM.I32_WRAP_I64);
				this.i32Const(F_CF);
				this.op(WASM.I32_AND);
				this.op(WASM.SELECT);
			}
			this.op(WASM.I32_OR);
		}
		this.localSet(LOC.TMP_I32);

		const clearMask = preserveCf ? F_INC_MASK : F_ARITH_MASK;
		this.localGet(LOC.RFLAGS);
		this.i64Const(BigInt(~clearMask));
		this.op(WASM.I64_AND);
		this.localGet(LOC.TMP_I32);
		this.op(WASM.I64_EXTEND_I32_U);
		this.op(WASM.I64_OR);
		this.localSet(LOC.RFLAGS);
	}

	// Execute ALU op (0=ADD, 1=OR, 2=ADC, 3=SBB, 4=AND, 5=SUB, 6=XOR, 7=CMP)
	// on TMP_A (dst) and TMP_B (src), storing result in TMP_RES and updating RFLAGS.
	emitAlu(aluOp: number, sz: 1 | 2 | 4 | 8): void {
		const mask = sz === 8 ? MASK64 : sz === 4 ? 0xFFFFFFFFn : sz === 2 ? 0xFFFFn : 0xFFn;
		const maskVal = (): void => {
			if (sz !== 8) {
				this.i64Const(mask);
				this.op(WASM.I64_AND);
			}
		};

		if (aluOp === 0 || aluOp === 2) {
			// ADD / ADC
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I64_ADD);
			if (aluOp === 2) {
				this.localGet(LOC.RFLAGS);
				this.i64Const(1n);
				this.op(WASM.I64_AND);
				this.op(WASM.I64_ADD);
			}
			maskVal();
			this.localSet(LOC.TMP_RES);
			this.emitAddFlags(sz, false, aluOp === 2);
		} else if (aluOp === 5 || aluOp === 7 || aluOp === 3) {
			// SUB / CMP / SBB
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I64_SUB);
			if (aluOp === 3) {
				this.localGet(LOC.RFLAGS);
				this.i64Const(1n);
				this.op(WASM.I64_AND);
				this.op(WASM.I64_SUB);
			}
			maskVal();
			this.localSet(LOC.TMP_RES);
			this.emitSubFlags(sz, false, aluOp === 3);
		} else {
			// OR (1), AND (4), XOR (6)
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_B);
			this.op(aluOp === 1 ? WASM.I64_OR : aluOp === 4 ? WASM.I64_AND : WASM.I64_XOR);
			maskVal();
			this.localSet(LOC.TMP_RES);
			this.emitLogicFlags(LOC.TMP_RES, sz);
		}
	}

	// Emit x86 condition code (0..15) as i32 (0 or 1) onto the stack.
	emitCond(cc: number): void {
		const base = cc & 0x0E;
		const invert = (cc & 1) !== 0;

		const testFlag = (flag: number): void => {
			this.localGet(LOC.RFLAGS);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(flag);
			this.op(WASM.I32_AND);
			this.i32Const(0);
			this.op(WASM.I32_NE);
		};

		if (base === 0x0) {
			testFlag(F_OF);
		} else if (base === 0x2) {
			testFlag(F_CF);
		} else if (base === 0x4) {
			testFlag(F_ZF);
		} else if (base === 0x6) {
			// CF || ZF
			this.localGet(LOC.RFLAGS);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(F_CF | F_ZF);
			this.op(WASM.I32_AND);
			this.i32Const(0);
			this.op(WASM.I32_NE);
		} else if (base === 0x8) {
			testFlag(F_SF);
		} else if (base === 0xA) {
			testFlag(F_PF);
		} else if (base === 0xC) {
			// SF != OF
			this.localGet(LOC.RFLAGS);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(7);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.RFLAGS);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(11);
			this.op(WASM.I32_SHR_U);
			this.op(WASM.I32_XOR);
			this.i32Const(1);
			this.op(WASM.I32_AND);
		} else {
			// base === 0xE: ZF || (SF != OF)
			this.localGet(LOC.RFLAGS);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(7);
			this.op(WASM.I32_SHR_U);
			this.localGet(LOC.RFLAGS);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(11);
			this.op(WASM.I32_SHR_U);
			this.op(WASM.I32_XOR);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			testFlag(F_ZF);
			this.op(WASM.I32_OR);
		}

		if (invert) {
			this.op(WASM.I32_EQZ);
		}
	}

	// Emit ROL (0), ROR (1), SHL (4), SHR (5), SAR (7) on TMP_A by count in TMP_B (i64), result in TMP_RES.
	emitShift(mode: number, sz: 1 | 2 | 4 | 8): void {
		const bits = sz * 8;
		const mask = sz === 8 ? MASK64 : sz === 4 ? 0xFFFFFFFFn : sz === 2 ? 0xFFFFn : 0xFFn;
		const countMask = sz === 8 ? 63n : 31n;

		// cnt = TMP_B & countMask -> TMP_C
		this.localGet(LOC.TMP_B);
		this.i64Const(countMask);
		this.op(WASM.I64_AND);
		this.localTee(LOC.TMP_C);
		this.op(WASM.I64_EQZ);
		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		// count == 0: result = TMP_A, flags unchanged
		this.localGet(LOC.TMP_A);
		this.localSet(LOC.TMP_RES);
		this.op(WASM.ELSE);

		if (mode === 0 || mode === 1) {
			// ROL (0) / ROR (1)
			if (sz === 8) {
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_C);
				this.op(mode === 0 ? WASM.I64_ROTL : WASM.I64_ROTR);
				this.localSet(LOC.TMP_RES);
			} else if (sz === 4) {
				this.localGet(LOC.TMP_A);
				this.op(WASM.I32_WRAP_I64);
				this.localGet(LOC.TMP_C);
				this.op(WASM.I32_WRAP_I64);
				this.op(mode === 0 ? WASM.I32_ROTL : WASM.I32_ROTR);
				this.op(WASM.I64_EXTEND_I32_U);
				this.localSet(LOC.TMP_RES);
			} else {
				// 8-bit or 16-bit rotate: r = cnt & (bits - 1)
				this.localGet(LOC.TMP_C);
				this.i64Const(BigInt(bits - 1));
				this.op(WASM.I64_AND);
				this.localTee(LOC.MEM_VPN); // r
				this.op(WASM.I64_EQZ);
				this.code.push(WASM.IF, WASM.TYPE_I64);
				this.localGet(LOC.TMP_A);
				this.op(WASM.ELSE);
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.MEM_VPN);
				this.op(mode === 0 ? WASM.I64_SHL : WASM.I64_SHR_U);
				this.localGet(LOC.TMP_A);
				this.i64Const(BigInt(bits));
				this.localGet(LOC.MEM_VPN);
				this.op(WASM.I64_SUB);
				this.op(mode === 0 ? WASM.I64_SHR_U : WASM.I64_SHL);
				this.op(WASM.I64_OR);
				this.i64Const(mask);
				this.op(WASM.I64_AND);
				this.op(WASM.END);
				this.localSet(LOC.TMP_RES);
			}

			// CF: ROL -> res & 1; ROR -> (res >> (bits - 1)) & 1
			this.localGet(LOC.TMP_RES);
			if (mode === 1) {
				this.i64Const(BigInt(bits - 1));
				this.op(WASM.I64_SHR_U);
			}
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localSet(LOC.MEM_PHYS); // CF (0 or 1)

			// If cnt == 1: OF = (ROL: MSB(res) ^ CF; ROR: MSB(res) ^ MSB2(res))
			this.localGet(LOC.TMP_C);
			this.i64Const(1n);
			this.op(WASM.I64_EQ);
			this.code.push(WASM.IF, WASM.BLOCK_VOID);
			this.localGet(LOC.TMP_RES);
			this.i64Const(BigInt(mode === 0 ? bits - 1 : bits - 2));
			this.op(WASM.I64_SHR_U);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localGet(LOC.MEM_PHYS);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.localGet(LOC.MEM_PHYS);
			this.op(WASM.I32_OR);
			this.localSet(LOC.TMP_I32);
			this.localGet(LOC.RFLAGS);
			this.i64Const(BigInt(~(F_CF | F_OF)));
			this.op(WASM.I64_AND);
			this.localGet(LOC.TMP_I32);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_OR);
			this.localSet(LOC.RFLAGS);
			this.op(WASM.ELSE);
			this.localGet(LOC.RFLAGS);
			this.i64Const(BigInt(~F_CF));
			this.op(WASM.I64_AND);
			this.localGet(LOC.MEM_PHYS);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_OR);
			this.localSet(LOC.RFLAGS);
			this.op(WASM.END);
		} else if (mode === 4) {
			// SHL
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_C);
			this.op(WASM.I64_SHL);
			if (sz !== 8) {
				this.i64Const(mask);
				this.op(WASM.I64_AND);
			}
			this.localSet(LOC.TMP_RES);
			this.emitSzpIntoTmpI32(LOC.TMP_RES, sz);

			// CF = (cnt <= bits) ? ((TMP_A >> (bits - cnt)) & 1) : 0
			this.localGet(LOC.TMP_C);
			this.i64Const(BigInt(bits));
			this.op(WASM.I64_LE_U);
			this.code.push(WASM.IF, WASM.TYPE_I32);
			this.localGet(LOC.TMP_A);
			this.i64Const(BigInt(bits));
			this.localGet(LOC.TMP_C);
			this.op(WASM.I64_SUB);
			this.op(WASM.I64_SHR_U);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.op(WASM.ELSE);
			this.i32Const(0);
			this.op(WASM.END);
			this.localTee(LOC.MEM_PHYS); // reuse MEM_PHYS for CF
			this.localGet(LOC.TMP_I32);
			this.op(WASM.I32_OR);
			this.localSet(LOC.TMP_I32);

			// If cnt == 1: OF = ((res >> (bits-1)) & 1) ^ CF
			this.localGet(LOC.TMP_C);
			this.i64Const(1n);
			this.op(WASM.I64_EQ);
			this.code.push(WASM.IF, WASM.BLOCK_VOID);
			this.localGet(LOC.TMP_RES);
			this.i64Const(BigInt(bits - 1));
			this.op(WASM.I64_SHR_U);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.localGet(LOC.MEM_PHYS);
			this.op(WASM.I32_XOR);
			this.i32Const(11);
			this.op(WASM.I32_SHL);
			this.localGet(LOC.TMP_I32);
			this.op(WASM.I32_OR);
			this.localSet(LOC.TMP_I32);
			this.localGet(LOC.RFLAGS);
			this.i64Const(BigInt(~(F_CF | F_PF | F_ZF | F_SF | F_OF)));
			this.op(WASM.I64_AND);
			this.localGet(LOC.TMP_I32);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_OR);
			this.localSet(LOC.RFLAGS);
			this.op(WASM.ELSE);
			this.localGet(LOC.RFLAGS);
			this.i64Const(BigInt(~(F_CF | F_PF | F_ZF | F_SF)));
			this.op(WASM.I64_AND);
			this.localGet(LOC.TMP_I32);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_OR);
			this.localSet(LOC.RFLAGS);
			this.op(WASM.END);
		} else {
			// SHR (5) or SAR (7)
			if (mode === 5) {
				this.localGet(LOC.TMP_A);
				this.localGet(LOC.TMP_C);
				this.op(WASM.I64_SHR_U);
				if (sz !== 8) {
					this.i64Const(mask);
					this.op(WASM.I64_AND);
				}
			} else {
				// SAR: sign-extend TMP_A from `bits` to 64, shift arithmetic right, then mask
				const extShift = BigInt(64 - bits);
				this.localGet(LOC.TMP_A);
				if (extShift > 0n) {
					this.i64Const(extShift);
					this.op(WASM.I64_SHL);
					this.i64Const(extShift);
					this.op(WASM.I64_SHR_S);
				}
				this.localGet(LOC.TMP_C);
				this.op(WASM.I64_SHR_S);
				if (sz !== 8) {
					this.i64Const(mask);
					this.op(WASM.I64_AND);
				}
			}
			this.localSet(LOC.TMP_RES);
			this.emitSzpIntoTmpI32(LOC.TMP_RES, sz);

			// CF = ((TMP_A >> (cnt - 1)) & 1) (for SAR when cnt >= bits, sign bit)
			this.localGet(LOC.TMP_C);
			this.i64Const(BigInt(bits));
			this.op(WASM.I64_LE_U);
			this.code.push(WASM.IF, WASM.TYPE_I32);
			this.localGet(LOC.TMP_A);
			this.localGet(LOC.TMP_C);
			this.i64Const(1n);
			this.op(WASM.I64_SUB);
			this.op(WASM.I64_SHR_U);
			this.op(WASM.I32_WRAP_I64);
			this.i32Const(1);
			this.op(WASM.I32_AND);
			this.op(WASM.ELSE);
			if (mode === 7) {
				this.localGet(LOC.TMP_A);
				this.i64Const(BigInt(bits - 1));
				this.op(WASM.I64_SHR_U);
				this.op(WASM.I32_WRAP_I64);
				this.i32Const(1);
				this.op(WASM.I32_AND);
			} else {
				this.i32Const(0);
			}
			this.op(WASM.END);
			this.localGet(LOC.TMP_I32);
			this.op(WASM.I32_OR);
			this.localSet(LOC.TMP_I32);

			// If cnt == 1: SHR OF = MSB(TMP_A); SAR OF = 0
			this.localGet(LOC.TMP_C);
			this.i64Const(1n);
			this.op(WASM.I64_EQ);
			this.code.push(WASM.IF, WASM.BLOCK_VOID);
			if (mode === 5) {
				this.localGet(LOC.TMP_A);
				this.i64Const(BigInt(bits - 1));
				this.op(WASM.I64_SHR_U);
				this.op(WASM.I32_WRAP_I64);
				this.i32Const(1);
				this.op(WASM.I32_AND);
				this.i32Const(11);
				this.op(WASM.I32_SHL);
				this.localGet(LOC.TMP_I32);
				this.op(WASM.I32_OR);
				this.localSet(LOC.TMP_I32);
			}
			this.localGet(LOC.RFLAGS);
			this.i64Const(BigInt(~(F_CF | F_PF | F_ZF | F_SF | F_OF)));
			this.op(WASM.I64_AND);
			this.localGet(LOC.TMP_I32);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_OR);
			this.localSet(LOC.RFLAGS);
			this.op(WASM.ELSE);
			this.localGet(LOC.RFLAGS);
			this.i64Const(BigInt(~(F_CF | F_PF | F_ZF | F_SF)));
			this.op(WASM.I64_AND);
			this.localGet(LOC.TMP_I32);
			this.op(WASM.I64_EXTEND_I32_U);
			this.op(WASM.I64_OR);
			this.localSet(LOC.RFLAGS);
			this.op(WASM.END);
		}

		this.op(WASM.END);
	}
}

// Build a single-function WASM module exporting `run(maxInstrs: i32) -> i32`.
function buildX64WasmModuleBytes(bodyCode: number[], memPages: number, sharedMem = false): Uint8Array {
	const out: number[] = [0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00];

	// Type section (id=1):
	// type 0: (i32) -> i32             (run)
	// type 1: (i32, i32) -> i32        (r8, r16, r32)
	// type 2: (i32, i32) -> void       (r64, w64)
	// type 3: (i32, i32, i32) -> void  (w8, w16, w32)
	const typeSec: number[] = [
		4,
		0x60, 1, WASM.TYPE_I32, 1, WASM.TYPE_I32,
		0x60, 2, WASM.TYPE_I32, WASM.TYPE_I32, 1, WASM.TYPE_I32,
		0x60, 2, WASM.TYPE_I32, WASM.TYPE_I32, 0,
		0x60, 3, WASM.TYPE_I32, WASM.TYPE_I32, WASM.TYPE_I32, 0,
	];
	pushSection(out, 1, typeSec);

	// Import section (id=2): mem + 8 functions
	const impSec: number[] = [];
	pushU32Leb(impSec, 9);
	// memory "e"."m"
	pushAscii(impSec, 'e');
	pushAscii(impSec, 'm');
	if (sharedMem) {
		impSec.push(0x02, 0x03);
		pushU32Leb(impSec, memPages);
		pushU32Leb(impSec, memPages);
	} else {
		impSec.push(0x02, 0x00);
		pushU32Leb(impSec, memPages);
	}

	const fnImports: [string, number][] = [
		['r8', 1],
		['r16', 1],
		['r32', 1],
		['r64', 2],
		['w8', 3],
		['w16', 3],
		['w32', 3],
		['w64', 2],
	];
	for (const [name, typeIdx] of fnImports) {
		pushAscii(impSec, 'e');
		pushAscii(impSec, name);
		impSec.push(0x00, typeIdx);
	}
	pushSection(out, 2, impSec);

	// Function section (id=3): 1 function of type 0
	pushSection(out, 3, [1, 0]);

	// Export section (id=7): export "run" -> func idx 8
	const expSec: number[] = [1];
	pushAscii(expSec, 'run');
	expSec.push(0x00, 8);
	pushSection(out, 7, expSec);

	// Code section (id=10)
	const localsHeader: number[] = [
		2, // 2 local groups: i64s then i32s
		LOC.I64_COUNT, WASM.TYPE_I64,
		LOC.I32_COUNT, WASM.TYPE_I32,
	];
	const fnBodyLen = localsHeader.length + bodyCode.length + 1;
	const codeSec: number[] = [1];
	pushU32Leb(codeSec, fnBodyLen);
	for (let i = 0; i < localsHeader.length; i++) codeSec.push(localsHeader[i]);
	for (let i = 0; i < bodyCode.length; i++) codeSec.push(bodyCode[i]);
	codeSec.push(WASM.END);
	pushSection(out, 10, codeSec);

	return new Uint8Array(out);
}

export interface X64WasmMemoryHost {
	readonly wasmMemory?: WebAssembly.Memory;
	readonly ramSize?: number;
	readonly metaBase?: number;
}

export interface CompiledX64Block {
	key: string;
	startRip: bigint;
	endRip: bigint;
	physPage: bigint;
	secondPhysPage: bigint;
	physStart: bigint;
	physEnd: bigint;
	instrCount: number;
	isSelfLoop: boolean;
	isUser: boolean;
	usesXmm: boolean;
	cacheGen: number;
	targetRip: bigint;
	fallthroughRip: bigint;
	nextTaken: CompiledX64Block | null;
	nextFallthrough: CompiledX64Block | null;
	fn: (maxInstrs: number) => number;
}

export interface X64WasmJitStats {
	compiledBlocks: number;
	jitExecutions: number;
	jitInstructions: number;
	cacheFlushes: number;
	smcInvalidations: number;
}

export class X64WasmJit {
	enabled = true;
	hotThreshold = 8;

	private readonly engine: X64Engine;
	private readonly wasmMem: WebAssembly.Memory;
	private readonly memPages: number;
	private readonly isShared: boolean;
	private readonly metaBase: number;
	private readonly inlineMem: boolean;
	private readonly ramSize: number;

	private readonly stateU64: BigUint64Array;
	private readonly xmmStateU64: BigUint64Array;
	private readonly tlbVpn: BigUint64Array;
	private readonly tlbPhys: Uint32Array;
	private readonly tlbFlags: Uint32Array;
	// Fast JS TLB for !inlineMem (and fallback misses) to avoid BigInt joinAddr + mmu.translate on every access.
	private readonly jsTlbLo = new Int32Array(2048);
	private readonly jsTlbHi = new Int32Array(2048);
	private readonly jsTlbPhys: bigint[] = new Array<bigint>(2048).fill(0n);
	private readonly jsTlbFlags = new Uint8Array(2048);

	private readonly kernelImports: WebAssembly.Imports;
	private readonly userImports: WebAssembly.Imports;

	private readonly blocks = new Map<string, CompiledX64Block>();
	private readonly fastBlocks: (CompiledX64Block | null)[] = new Array(FAST_BLOCK_SLOTS).fill(null);
	private readonly blocksByPage = new Map<bigint, Set<CompiledX64Block>>();
	private readonly jitCodePages = new Set<bigint>();
	private readonly uncompilable = new Set<string>();
	private readonly hitCounts = new Map<string, number>();

	private cacheGen = 1;
	private lastCr3 = -1n;
	private lastCr0 = -1n;
	private lastCr4 = -1n;
	private lastEfer = -1n;
	private lastTlbVersion = -1;
	private smcInvalidatedInRun = false;

	get hasCompiledCode(): boolean {
		return this.jitCodePages.size > 0;
	}

	private readonly stats: X64WasmJitStats = {
		compiledBlocks: 0,
		jitExecutions: 0,
		jitInstructions: 0,
		cacheFlushes: 0,
		smcInvalidations: 0,
	};

	constructor(engine: X64Engine) {
		this.engine = engine;
		const host = engine.phys as unknown as X64WasmMemoryHost;
		if (
			host.wasmMemory instanceof WebAssembly.Memory &&
			typeof host.ramSize === 'number' &&
			typeof host.metaBase === 'number' &&
			host.metaBase + 65536 <= host.wasmMemory.buffer.byteLength
		) {
			this.wasmMem = host.wasmMemory;
			this.ramSize = host.ramSize;
			this.metaBase = host.metaBase;
			this.memPages = this.wasmMem.buffer.byteLength >>> 16;
			this.isShared =
				typeof SharedArrayBuffer !== 'undefined' &&
				this.wasmMem.buffer instanceof SharedArrayBuffer;
			this.inlineMem = true;
		} else {
			this.wasmMem = new WebAssembly.Memory({ initial: 1 });
			this.ramSize = 0;
			this.metaBase = 0;
			this.memPages = 1;
			this.isShared = false;
			this.inlineMem = false;
		}

		this.stateU64 = new BigUint64Array(this.wasmMem.buffer, this.metaBase, 32);
		this.xmmStateU64 = new BigUint64Array(this.wasmMem.buffer, this.metaBase + STATE_OFF.XMM, 32);
		this.tlbVpn = new BigUint64Array(this.wasmMem.buffer, this.metaBase + TLB_VPN_OFF, TLB_SLOTS);
		this.tlbPhys = new Uint32Array(this.wasmMem.buffer, this.metaBase + TLB_PHYS_OFF, TLB_SLOTS);
		this.tlbFlags = new Uint32Array(this.wasmMem.buffer, this.metaBase + TLB_FLAGS_OFF, TLB_SLOTS);
		this.tlbVpn.fill(MASK64);

		this.kernelImports = this.makeImports(0);
		this.userImports = this.makeImports(3);
	}

	getStats(): X64WasmJitStats {
		return { ...this.stats };
	}

	flushTlb(): void {
		this.tlbVpn.fill(MASK64);
		this.tlbFlags.fill(0);
		this.jsTlbFlags.fill(0);
		if (this.inlineMem) {
			activeMetaTlbOwner.set(this.wasmMem, this);
		}
	}

	private evictOldestBlocks(count: number): void {
		let removed = 0;
		for (const [key, b] of this.blocks) {
			if (removed >= count) break;
			this.blocks.delete(key);
			const p1 = this.blocksByPage.get(b.physPage);
			if (p1) {
				p1.delete(b);
				if (p1.size === 0) {
					this.blocksByPage.delete(b.physPage);
					this.jitCodePages.delete(b.physPage);
				}
			}
			if (b.secondPhysPage >= 0n) {
				const p2 = this.blocksByPage.get(b.secondPhysPage);
				if (p2) {
					p2.delete(b);
					if (p2.size === 0) {
						this.blocksByPage.delete(b.secondPhysPage);
						this.jitCodePages.delete(b.secondPhysPage);
					}
				}
			}
			removed++;
		}
		if (removed > 0) {
			this.cacheGen++;
			this.stats.cacheFlushes++;
		}
	}

	clearCache(): void {
		if (this.blocks.size > 0 || this.uncompilable.size > 0) {
			this.blocks.clear();
			this.fastBlocks.fill(null);
			this.blocksByPage.clear();
			this.jitCodePages.clear();
			this.uncompilable.clear();
			this.hitCounts.clear();
			this.cacheGen++;
			this.stats.cacheFlushes++;
		}
		this.flushTlb();
	}

	invalidateCodePage(physPage: bigint): void {
		const page = physPage & ~0xFFFn;
		const set = this.blocksByPage.get(page);
		if (!set) return;
		for (const b of set) {
			b.cacheGen = 0;
			this.blocks.delete(b.key);
			this.uncompilable.delete(b.key);
		}
		this.blocksByPage.delete(page);
		this.jitCodePages.delete(page);
		this.cacheGen++;
		this.smcInvalidatedInRun = true;
		this.stats.smcInvalidations++;
	}

	private joinAddr(lo: number, hi: number): bigint {
		return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
	}

	private populateTlbSlot(vaddr: bigint, paddr: bigint, cpl: number, writable: boolean): void {
		if (!this.inlineMem) return;
		const pNum = Number(paddr);
		if (pNum < 0 || pNum + 0x1000 > this.ramSize) return;
		// Never bypass VGA/BIOS MMIO hole (0xA0000..0xFFFFF) with direct RAM loads/stores.
		if (pNum >= 0xA0000 && pNum < 0x100000) return;
		const vpn = vaddr >> 12n;
		const slot = Number(vpn & BigInt(TLB_MASK));
		const physPage = paddr & ~0xFFFn;
		let flags = X64_TLB_READ;
		if (writable && !this.jitCodePages.has(physPage)) {
			flags |= X64_TLB_WRITE;
		}
		if (cpl === 3) flags |= X64_TLB_USER;
		this.tlbVpn[slot] = vpn;
		this.tlbPhys[slot] = Number(physPage) >>> 0;
		this.tlbFlags[slot] = flags;
	}

	private clearTlbWriteForPhysPage(physPage: bigint): void {
		for (let i = 0; i < 2048; i++) {
			if ((this.jsTlbFlags[i] & X64_TLB_WRITE) !== 0 && this.jsTlbPhys[i] === physPage) {
				this.jsTlbFlags[i] &= ~X64_TLB_WRITE;
			}
		}
		if (!this.inlineMem) return;
		const p32 = Number(physPage) >>> 0;
		for (let i = 0; i < TLB_SLOTS; i++) {
			if (this.tlbPhys[i] === p32 && (this.tlbFlags[i] & X64_TLB_WRITE) !== 0) {
				this.tlbFlags[i] &= ~X64_TLB_WRITE;
			}
		}
	}

	private makeImports(cpl: number): WebAssembly.Imports {
		const eng = this.engine;
		const reqR = X64_TLB_READ | (cpl === 3 ? X64_TLB_USER : 0);
		const reqW = X64_TLB_WRITE | (cpl === 3 ? X64_TLB_USER : 0);
		const jsLo = this.jsTlbLo;
		const jsHi = this.jsTlbHi;
		const jsPhys = this.jsTlbPhys;
		const jsFlags = this.jsTlbFlags;

		const fillJsTlb = (lo: number, hi: number, physPage: bigint, writable: boolean): void => {
			const slot = (lo >>> 12) & 0x7FF;
			let f = X64_TLB_READ;
			if (writable && !this.jitCodePages.has(physPage)) f |= X64_TLB_WRITE;
			if (cpl === 3) f |= X64_TLB_USER;
			jsLo[slot] = lo & ~0xFFF;
			jsHi[slot] = hi | 0;
			jsPhys[slot] = physPage;
			jsFlags[slot] = f;
		};

		const translateReadFast = (lo: number, hi: number): bigint => {
			const off = lo & 0xFFF;
			const pageLo = lo & ~0xFFF;
			const slot = (lo >>> 12) & 0x7FF;
			if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (jsFlags[slot] & reqR) === reqR) {
				return jsPhys[slot] | BigInt(off);
			}
			const vaddr = this.joinAddr(lo, hi);
			const p = eng.mmu.translate(vaddr, 'read', cpl);
			const physPage = p & ~0xFFFn;
			fillJsTlb(lo, hi, physPage, false);
			this.populateTlbSlot(vaddr, p, cpl, false);
			return p;
		};

		const readCross = (lo: number, hi: number, sz: 2 | 4 | 8): bigint => {
			const vaddr = this.joinAddr(lo, hi);
			let out = 0n;
			for (let i = 0; i < sz; i++) {
				const p = eng.mmu.translate((vaddr + BigInt(i)) & MASK64, 'read', cpl);
				out |= BigInt(eng.phys.readU8(p)) << BigInt(i * 8);
			}
			return out;
		};

		const writeCross = (lo: number, hi: number, sz: 2 | 4 | 8, val: bigint): void => {
			const vaddr = this.joinAddr(lo, hi);
			const paddrs: bigint[] = [];
			for (let i = 0; i < sz; i++) {
				paddrs.push(eng.mmu.translate((vaddr + BigInt(i)) & MASK64, 'write', cpl));
			}
			let hitSmc = false;
			for (let i = 0; i < sz; i++) {
				const p = paddrs[i];
				const physPage = p & ~0xFFFn;
				eng.phys.writeU8(p, Number((val >> BigInt(i * 8)) & 0xFFn));
				if (this.jitCodePages.has(physPage)) {
					this.invalidateCodePage(physPage);
					hitSmc = true;
				}
			}
			if (hitSmc) throw SMC_BAILOUT;
		};

		const writeSlow = (lo: number, hi: number, sz: 1 | 2 | 4 | 8, valNum: number, valBig: bigint): void => {
			const vaddr = this.joinAddr(lo, hi);
			const p = eng.mmu.translate(vaddr, 'write', cpl);
			const physPage = p & ~0xFFFn;
			const hitSmc = this.jitCodePages.has(physPage);
			if (sz === 1) eng.phys.writeU8(p, valNum & 0xFF);
			else if (sz === 2) eng.phys.writeU16(p, valNum & 0xFFFF);
			else if (sz === 4) eng.phys.writeU32(p, valNum >>> 0);
			else eng.phys.writeU64(p, valBig & MASK64);
			if (hitSmc) {
				this.invalidateCodePage(physPage);
				throw SMC_BAILOUT;
			}
			fillJsTlb(lo, hi, physPage, true);
			this.populateTlbSlot(vaddr, p, cpl, true);
		};

		return {
			e: {
				m: this.wasmMem,
				r8: (lo: number, hi: number): number => eng.phys.readU8(translateReadFast(lo, hi)),
				r16: (lo: number, hi: number): number => {
					if ((lo & 0xFFF) <= 0xFFE) return eng.phys.readU16(translateReadFast(lo, hi));
					return Number(readCross(lo, hi, 2));
				},
				r32: (lo: number, hi: number): number => {
					if ((lo & 0xFFF) <= 0xFFC) return eng.phys.readU32(translateReadFast(lo, hi)) | 0;
					return Number(readCross(lo, hi, 4)) | 0;
				},
				r64: (lo: number, hi: number): void => {
					this.stateU64[STATE_OFF.MEM_VAL >>> 3] = (lo & 0xFFF) <= 0xFF8
						? eng.phys.readU64(translateReadFast(lo, hi))
						: readCross(lo, hi, 8);
				},
				w8: (lo: number, hi: number, v: number): void => {
					const pageLo = lo & ~0xFFF;
					const slot = (lo >>> 12) & 0x7FF;
					if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (jsFlags[slot] & reqW) === reqW) {
						eng.phys.writeU8(jsPhys[slot] | BigInt(lo & 0xFFF), v & 0xFF);
						return;
					}
					writeSlow(lo, hi, 1, v, 0n);
				},
				w16: (lo: number, hi: number, v: number): void => {
					const off = lo & 0xFFF;
					if (off <= 0xFFE) {
						const pageLo = lo & ~0xFFF;
						const slot = (lo >>> 12) & 0x7FF;
						if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (jsFlags[slot] & reqW) === reqW) {
							eng.phys.writeU16(jsPhys[slot] | BigInt(off), v & 0xFFFF);
							return;
						}
						writeSlow(lo, hi, 2, v, 0n);
						return;
					}
					writeCross(lo, hi, 2, BigInt(v & 0xFFFF));
				},
				w32: (lo: number, hi: number, v: number): void => {
					const off = lo & 0xFFF;
					if (off <= 0xFFC) {
						const pageLo = lo & ~0xFFF;
						const slot = (lo >>> 12) & 0x7FF;
						if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (jsFlags[slot] & reqW) === reqW) {
							eng.phys.writeU32(jsPhys[slot] | BigInt(off), v >>> 0);
							return;
						}
						writeSlow(lo, hi, 4, v, 0n);
						return;
					}
					writeCross(lo, hi, 4, BigInt(v >>> 0));
				},
				w64: (lo: number, hi: number): void => {
					const val = this.stateU64[STATE_OFF.MEM_VAL >>> 3];
					const off = lo & 0xFFF;
					if (off <= 0xFF8) {
						const pageLo = lo & ~0xFFF;
						const slot = (lo >>> 12) & 0x7FF;
						if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (jsFlags[slot] & reqW) === reqW) {
							eng.phys.writeU64(jsPhys[slot] | BigInt(off), val);
							return;
						}
						writeSlow(lo, hi, 8, 0, val);
						return;
					}
					writeCross(lo, hi, 8, val);
				},
			},
		};
	}

	private checkMmuSync(): void {
		const eng = this.engine;
		if (
			this.lastCr3 !== eng.cr3 ||
			this.lastCr0 !== eng.cr0 ||
			this.lastCr4 !== eng.cr4 ||
			this.lastEfer !== eng.msr.efer ||
			this.lastTlbVersion !== eng.mmu.tlbVersion ||
			(this.inlineMem && activeMetaTlbOwner.get(this.wasmMem) !== this)
		) {
			eng.syncMmu();
			this.lastCr3 = eng.cr3;
			this.lastCr0 = eng.cr0;
			this.lastCr4 = eng.cr4;
			this.lastEfer = eng.msr.efer;
			this.lastTlbVersion = eng.mmu.tlbVersion;
			this.flushTlb();
		}
	}

	// Execute up to `maxInstrs` instructions in compiled WASM i64 blocks.
	// Returns number of instructions executed (0 if caller should step interpreter).
	tryExecuteBurst(maxInstrs: number): number {
		if (!this.enabled || maxInstrs <= 0) return 0;
		const eng = this.engine;
		if (eng.halted) return 0;
		if ((eng.msr.efer & EFER_LMA) === 0n) return 0;
		if ((eng.rflags & FLAG_TF) !== 0n) return 0;
		if (eng.cpl !== 0 && eng.cpl !== 3) return 0;

		this.checkMmuSync();
		const isUser = eng.cpl === 3;
		let block = this.lookupOrCompile(eng.rip, isUser);
		if (!block) return 0;

		const sseAllowed = (eng.cr0 & 0x0Cn) === 0n; // CR0.EM=0 && CR0.TS=0
		let xmmSynced = false;
		let engXmmU64: BigUint64Array | null = null;
		const ensureXmmSynced = (): boolean => {
			if (!sseAllowed) return false;
			if (!xmmSynced) {
				engXmmU64 = new BigUint64Array(eng.xmm.buffer, eng.xmm.byteOffset, 32);
				this.xmmStateU64.set(engXmmU64);
				xmmSynced = true;
			}
			return true;
		};
		const flushXmmOut = (): void => {
			if (xmmSynced && engXmmU64 !== null) {
				engXmmU64.set(this.xmmStateU64);
			}
		};
		if (block.usesXmm && !ensureXmmSynced()) return 0;

		// Load CPU state into shared WASM linear memory once for the whole burst.
		const s = this.stateU64;
		for (let r = 0; r < 16; r++) s[r] = eng.regs[r];
		s[STATE_OFF.RIP >>> 3] = eng.rip;
		s[STATE_OFF.RFLAGS >>> 3] = eng.rflags;
		s[STATE_OFF.FS_BASE >>> 3] = eng.msr.fsBase;
		s[STATE_OFF.GS_BASE >>> 3] = eng.msr.gsBase;
		s[STATE_OFF.CR8 >>> 3] = eng.cr8;

		let totalExecuted = 0;
		let remaining = maxInstrs;

		while (block !== null && remaining > 0) {
			if (totalExecuted > 0 && block.instrCount > remaining) break;
			if (block.usesXmm && !ensureXmmSynced()) break;
			const budget = block.isSelfLoop ? Math.min(Math.max(remaining, block.instrCount), MAX_LOOP_INSTRS) : Math.max(remaining, block.instrCount);
			this.smcInvalidatedInRun = false;

			let ran: number;
			try {
				ran = block.fn(budget) >>> 0;
			} catch (err) {
				if (err === SMC_BAILOUT) {
					// Intra-block SMC: store already committed; resume cleanly at nextRip.
					for (let r = 0; r < 16; r++) eng.regs[r] = s[r];
					flushXmmOut();
					eng.rflags = s[STATE_OFF.RFLAGS >>> 3];
					eng.cr8 = s[STATE_OFF.CR8 >>> 3] & 0xFn;
					eng.rip = s[STATE_OFF.SMC_NEXT_RIP >>> 3];
					const done = totalExecuted + 1;
					eng.tsc = (eng.tsc + BigInt(done)) & MASK64;
					eng.instructionCount += BigInt(done);
					this.stats.jitInstructions += done;
					return done;
				}
				if (err instanceof Error && err.name === 'X64Fault') {
					// Roll back CPU state from the spill emitted before the faulting helper call.
					for (let r = 0; r < 16; r++) eng.regs[r] = s[r];
					flushXmmOut();
					eng.rflags = s[STATE_OFF.RFLAGS >>> 3];
					eng.cr8 = s[STATE_OFF.CR8 >>> 3] & 0xFn;
					eng.rip = s[STATE_OFF.RIP >>> 3];
					eng.tsc = (eng.tsc + BigInt(totalExecuted)) & MASK64;
					eng.instructionCount += BigInt(totalExecuted);
					this.stats.jitInstructions += totalExecuted;
					// Let interpreter execute the faulting instruction cleanly to deliver IDT / CR2.
					return totalExecuted;
				}
				throw err;
			}

			if (ran === 0) break;
			totalExecuted += ran;
			remaining -= ran;
			this.stats.jitExecutions++;

			if (this.smcInvalidatedInRun || remaining <= 0) break;
			if ((s[STATE_OFF.RFLAGS >>> 3] & FLAG_TF) !== 0n) break;

			const nextRip = s[STATE_OFF.RIP >>> 3];
			const prev: CompiledX64Block = block;
			const curGen = this.cacheGen;
			let chained: CompiledX64Block | null = null;
			if (nextRip === prev.targetRip && prev.nextTaken && prev.nextTaken.cacheGen === curGen) {
				chained = prev.nextTaken;
			} else if (nextRip === prev.fallthroughRip && prev.nextFallthrough && prev.nextFallthrough.cacheGen === curGen) {
				chained = prev.nextFallthrough;
			}

			// Re-verify code page translation when crossing 4 KiB pages (and secondPhysPage if block spans 2 pages).
			if (chained !== null && ((nextRip ^ prev.startRip) >> 12n) !== 0n) {
				try {
					const p = eng.mmu.translate(nextRip, 'exec', eng.cpl);
					if ((p & ~0xFFFn) !== chained.physPage) chained = null;
				} catch {
					chained = null;
				}
			}
			if (chained !== null && chained.secondPhysPage >= 0n) {
				try {
					const nextPageVaddr = ((chained.startRip & ~0xFFFn) + 0x1000n) & MASK64;
					const p2 = eng.mmu.translate(nextPageVaddr, 'exec', eng.cpl);
					if ((p2 & ~0xFFFn) !== chained.secondPhysPage) chained = null;
				} catch {
					chained = null;
				}
			}

			if (chained !== null) {
				block = chained;
			} else {
				block = this.lookupOrCompile(nextRip, isUser);
				if (block !== null) {
					if (nextRip === prev.targetRip) prev.nextTaken = block;
					else if (nextRip === prev.fallthroughRip) prev.nextFallthrough = block;
				}
			}
		}

		// Store CPU state back once after the entire burst.
		for (let r = 0; r < 16; r++) eng.regs[r] = s[r];
		flushXmmOut();
		eng.rip = s[STATE_OFF.RIP >>> 3];
		eng.rflags = s[STATE_OFF.RFLAGS >>> 3];
		eng.cr8 = s[STATE_OFF.CR8 >>> 3] & 0xFn;
		eng.tsc = (eng.tsc + BigInt(totalExecuted)) & MASK64;
		eng.instructionCount += BigInt(totalExecuted);
		this.stats.jitInstructions += totalExecuted;
		return totalExecuted;
	}

	private lookupOrCompile(startRip: bigint, isUser: boolean): CompiledX64Block | null {
		// Fast zero-allocation direct-mapped lookup using inline TLB verification for single-page blocks.
		const fastSlot = (Number(startRip & 0xFFFn) ^ Number((startRip >> 12n) & 0xFFFn)) & FAST_BLOCK_MASK;
		const fb = this.fastBlocks[fastSlot];
		if (
			fb !== null &&
			fb.startRip === startRip &&
			fb.isUser === isUser &&
			fb.cacheGen === this.cacheGen &&
			fb.secondPhysPage < 0n
		) {
			const vpn = startRip >> 12n;
			const tSlot = Number(vpn) & TLB_MASK;
			if (
				this.tlbVpn[tSlot] === vpn &&
				(this.tlbFlags[tSlot] & (X64_TLB_READ | (isUser ? X64_TLB_USER : 0))) === (X64_TLB_READ | (isUser ? X64_TLB_USER : 0)) &&
				BigInt(this.tlbPhys[tSlot]) === fb.physPage
			) {
				return fb;
			}
		}

		let paddr: bigint;
		try {
			paddr = this.engine.mmu.translate(startRip, 'exec', isUser ? 3 : 0);
		} catch {
			return null;
		}
		const physPage = paddr & ~0xFFFn;
		if (
			fb !== null &&
			fb.startRip === startRip &&
			fb.isUser === isUser &&
			fb.cacheGen === this.cacheGen &&
			fb.physPage === physPage &&
			fb.secondPhysPage < 0n
		) {
			return fb;
		}
		const key = `${isUser ? 'u' : 'k'}:${startRip.toString(16)}:${paddr.toString(16)}`;
		const cached = this.blocks.get(key);
		if (cached) {
			if (cached.secondPhysPage >= 0n) {
				try {
					const nextPageVaddr = ((startRip & ~0xFFFn) + 0x1000n) & MASK64;
					const p2 = this.engine.mmu.translate(nextPageVaddr, 'exec', isUser ? 3 : 0);
					if ((p2 & ~0xFFFn) !== cached.secondPhysPage) {
						this.blocks.delete(key);
					} else {
						return cached;
					}
				} catch {
					return null;
				}
			} else {
				this.fastBlocks[fastSlot] = cached;
				return cached;
			}
		}
		if (this.uncompilable.has(key)) return null;

		const hits = (this.hitCounts.get(key) ?? 0) + 1;
		if (hits < this.hotThreshold) {
			this.hitCounts.set(key, hits);
			return null;
		}
		this.hitCounts.delete(key);

		const compiled = this.compileBlock(key, startRip, paddr, physPage, isUser);
		if (!compiled) {
			this.uncompilable.add(key);
			return null;
		}

		if (this.blocks.size >= MAX_CACHE_BLOCKS) {
			this.evictOldestBlocks(MAX_CACHE_BLOCKS >>> 2);
		}
		this.blocks.set(key, compiled);
		if (compiled.secondPhysPage < 0n) {
			this.fastBlocks[fastSlot] = compiled;
		}
		let pageSet = this.blocksByPage.get(physPage);
		if (!pageSet) {
			pageSet = new Set();
			this.blocksByPage.set(physPage, pageSet);
		}
		pageSet.add(compiled);
		if (!this.jitCodePages.has(physPage)) {
			this.jitCodePages.add(physPage);
			this.clearTlbWriteForPhysPage(physPage);
		}
		if (compiled.secondPhysPage >= 0n) {
			let pageSet2 = this.blocksByPage.get(compiled.secondPhysPage);
			if (!pageSet2) {
				pageSet2 = new Set();
				this.blocksByPage.set(compiled.secondPhysPage, pageSet2);
			}
			pageSet2.add(compiled);
			if (!this.jitCodePages.has(compiled.secondPhysPage)) {
				this.jitCodePages.add(compiled.secondPhysPage);
				this.clearTlbWriteForPhysPage(compiled.secondPhysPage);
			}
		}
		this.stats.compiledBlocks++;
		return compiled;
	}

	private compileBlock(
		key: string,
		startRip: bigint,
		physStart: bigint,
		physPage: bigint,
		isUser: boolean,
	): CompiledX64Block | null {
		const pageOff = Number(startRip & 0xFFFn);
		const firstPageBytes = Math.min(0x1000 - pageOff, 512);
		let maxBytes = firstPageBytes;
		let secondPhysPage = -1n;
		if (firstPageBytes < 512) {
			const nextPageVaddr = ((startRip & ~0xFFFn) + 0x1000n) & MASK64;
			try {
				const p2 = this.engine.mmu.translate(nextPageVaddr, 'exec', isUser ? 3 : 0);
				secondPhysPage = p2 & ~0xFFFn;
				maxBytes = 512;
			} catch {
				// Second page not mapped; stay within first page.
			}
		}
		if (maxBytes <= 0) return null;

		const codeBuf = new Uint8Array(maxBytes);
		for (let i = 0; i < firstPageBytes; i++) {
			codeBuf[i] = this.engine.phys.readU8(physStart + BigInt(i));
		}
		if (secondPhysPage >= 0n) {
			for (let i = firstPageBytes; i < maxBytes; i++) {
				codeBuf[i] = this.engine.phys.readU8(secondPhysPage + BigInt(i - firstPageBytes));
			}
		}

		const body = new X64WasmEmitter(this.metaBase);
		let cursor = 0;
		let instrCount = 0;
		let isSelfLoop = false;
		let sideExits = 0;
		let terminated = false;
		let hadInterruptOp = false;
		let usesXmm = false;
		let blockTargetRip = -1n;
		let blockFallthroughRip = -1n;

		const readU8 = (): number => codeBuf[cursor++];
		const readS8 = (): number => ((codeBuf[cursor++] << 24) >> 24);
		const readU16 = (): number => {
			const v = codeBuf[cursor] | (codeBuf[cursor + 1] << 8);
			cursor += 2;
			return v;
		};
		const readU32 = (): number => {
			const v = (
				codeBuf[cursor] |
				(codeBuf[cursor + 1] << 8) |
				(codeBuf[cursor + 2] << 16) |
				(codeBuf[cursor + 3] << 24)
			) >>> 0;
			cursor += 4;
			return v;
		};
		const readS32 = (): number => readU32() | 0;
		const readU64 = (): bigint => {
			const lo = BigInt(readU32());
			const hi = BigInt(readU32());
			return (hi << 32n) | lo;
		};

		const decodeModRm = (p: X64Prefixes): X64ModRm | null => {
			if (cursor >= maxBytes) return null;
			const b = readU8();
			const mod = (b >> 6) & 3;
			const reg = ((b >> 3) & 7) | (p.rexR ? 8 : 0);
			const rmLow = b & 7;
			const rm = rmLow | (p.rexB ? 8 : 0);
			if (mod === 3) {
				return { mod, reg, rm, isMem: false, ripRel: false, hasSib: false, sibScale: 0, sibIndex: -1, sibBase: -1, disp: 0 };
			}
			if (mod === 0 && rmLow === 5) {
				if (cursor + 4 > maxBytes) return null;
				const disp = readS32();
				return { mod, reg, rm, isMem: true, ripRel: true, hasSib: false, sibScale: 0, sibIndex: -1, sibBase: -1, disp };
			}
			let hasSib = false;
			let sibScale = 0;
			let sibIndex = -1;
			let sibBase = -1;
			let disp = 0;
			if (rmLow === 4) {
				if (cursor >= maxBytes) return null;
				hasSib = true;
				const sib = readU8();
				sibScale = (sib >> 6) & 3;
				const idxRaw = ((sib >> 3) & 7) | (p.rexX ? 8 : 0);
				sibIndex = idxRaw === 4 ? -1 : idxRaw;
				const baseLow = sib & 7;
				const baseRaw = baseLow | (p.rexB ? 8 : 0);
				if (mod === 0 && baseLow === 5) {
					sibBase = -1;
					if (cursor + 4 > maxBytes) return null;
					disp = readS32();
				} else {
					sibBase = baseRaw;
				}
			}
			if (mod === 1) {
				if (cursor + 1 > maxBytes) return null;
				disp = readS8();
			} else if (mod === 2) {
				if (cursor + 4 > maxBytes) return null;
				disp = readS32();
			}
			return { mod, reg, rm, isMem: true, ripRel: false, hasSib, sibScale, sibIndex, sibBase, disp };
		};

		const opSize = (p: X64Prefixes): 2 | 4 | 8 => (p.rexW ? 8 : (p.op16 ? 2 : 4));

		const emitLoadRm = (m: X64ModRm, sz: 1 | 2 | 4 | 8, p: X64Prefixes, nextRip: bigint, instrRip: bigint): void => {
			if (!m.isMem) {
				body.emitReadReg(m.rm, sz, p.hasRex);
			} else {
				body.emitEffAddr(m, nextRip, p.seg);
				body.localGet(LOC.TMP_ADDR);
				body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
			}
		};

		const emitStoreRm = (m: X64ModRm, sz: 1 | 2 | 4 | 8, p: X64Prefixes, valLoc: number, instrRip: bigint, addrComputed: boolean, nextRip: bigint): void => {
			if (!m.isMem) {
				body.emitWriteRegFromLocal(m.rm, sz, p.hasRex, valLoc);
			} else {
				if (!addrComputed) body.emitEffAddr(m, nextRip, p.seg);
				body.localGet(LOC.TMP_ADDR);
				body.localGet(valLoc);
				body.emitMemStore(sz, this.inlineMem, isUser, instrRip, nextRip);
			}
		};

		while (instrCount < MAX_BLOCK_INSTRS && cursor < maxBytes) {
			const instrStart = cursor;
			const codeMark = body.code.length;
			const instrRip = (startRip + BigInt(instrStart)) & MASK64;

			// Decode prefixes
			const p: X64Prefixes = {
				rex: 0,
				hasRex: false,
				rexW: false,
				rexR: false,
				rexX: false,
				rexB: false,
				op16: false,
				seg: 0,
				rep: 0,
				lock: false,
			};
			let badPrefix = false;
			while (cursor < maxBytes) {
				const b = codeBuf[cursor];
				if (b === 0x66) { p.op16 = true; cursor++; }
				else if (b === 0x64 || b === 0x65) { p.seg = b; cursor++; }
				else if (b === 0xF2 || b === 0xF3) { p.rep = b; cursor++; }
				else if (b === 0xF0) { p.lock = true; cursor++; }
				else if (b === 0x26 || b === 0x2E || b === 0x36 || b === 0x3E) { cursor++; }
				else if (b === 0x67) { badPrefix = true; break; } // 32-bit address override -> interpreter
				else break;
			}
			if (badPrefix || cursor >= maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
			if (codeBuf[cursor] >= 0x40 && codeBuf[cursor] <= 0x4F) {
				p.rex = readU8();
				p.hasRex = true;
				p.rexW = (p.rex & 8) !== 0;
				p.rexR = (p.rex & 4) !== 0;
				p.rexX = (p.rex & 2) !== 0;
				p.rexB = (p.rex & 1) !== 0;
			}
			if (cursor >= maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
			const op = readU8();

			// NOP (0x90, or F3 90 PAUSE) when !rexB
			if (op === 0x90 && !p.rexB && !p.lock) {
				instrCount++;
				continue;
			}

			// String ops: MOVS (A4/A5), CMPS (A6/A7), STOS (AA/AB), LODS (AC/AD), SCAS (AE/AF)
			if (
				op === 0xA4 || op === 0xA5 || op === 0xA6 || op === 0xA7 ||
				op === 0xAA || op === 0xAB || op === 0xAC || op === 0xAD ||
				op === 0xAE || op === 0xAF
			) {
				if (p.lock || p.seg !== 0) { cursor = instrStart; body.truncate(codeMark); break; }
				const isByte = op === 0xA4 || op === 0xA6 || op === 0xAA || op === 0xAC || op === 0xAE;
				const sz: 1 | 2 | 4 | 8 = isByte ? 1 : opSize(p);
				const isCompare = op === 0xA6 || op === 0xA7 || op === 0xAE || op === 0xAF;

				// delta = (RFLAGS & DF) ? -sz : +sz -> TMP_C
				body.i64Const(BigInt(-sz));
				body.i64Const(BigInt(sz));
				body.localGet(LOC.RFLAGS);
				body.op(WASM.I32_WRAP_I64);
				body.i32Const(F_DF);
				body.op(WASM.I32_AND);
				body.op(WASM.SELECT);
				body.localSet(LOC.TMP_C);

				const strNextRip = (startRip + BigInt(cursor)) & MASK64;
				const emitStrStep = (): void => {
					if (op === 0xA4 || op === 0xA5) {
						// MOVS: [RDI] = [RSI]
						body.regGet(6);
						body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_RES);
						body.regGet(7);
						body.localGet(LOC.TMP_RES);
						body.emitMemStore(sz, this.inlineMem, isUser, instrRip, p.rep !== 0 ? instrRip : strNextRip);
						body.regGet(6);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_ADD);
						body.regSet(6);
						body.regGet(7);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_ADD);
						body.regSet(7);
					} else if (op === 0xAA || op === 0xAB) {
						// STOS: [RDI] = RAX
						body.regGet(7);
						body.emitReadReg(0, sz, false);
						body.emitMemStore(sz, this.inlineMem, isUser, instrRip, p.rep !== 0 ? instrRip : strNextRip);
						body.regGet(7);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_ADD);
						body.regSet(7);
					} else if (op === 0xAC || op === 0xAD) {
						// LODS: RAX = [RSI]
						body.regGet(6);
						body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_RES);
						body.emitWriteRegFromLocal(0, sz, false, LOC.TMP_RES);
						body.regGet(6);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_ADD);
						body.regSet(6);
					} else if (op === 0xA6 || op === 0xA7) {
						// CMPS: CMP [RSI], [RDI]
						body.regGet(6);
						body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_A);
						body.regGet(7);
						body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_B);
						body.emitAlu(7, sz);
						body.regGet(6);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_ADD);
						body.regSet(6);
						body.regGet(7);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_ADD);
						body.regSet(7);
					} else {
						// SCAS: CMP RAX, [RDI]
						body.regGet(7);
						body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_B);
						body.emitReadReg(0, sz, false);
						body.localSet(LOC.TMP_A);
						body.emitAlu(7, sz);
						body.regGet(7);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_ADD);
						body.regSet(7);
					}
				};

				if (p.rep !== 0) {
					body.regGet(1); // RCX
					body.i64Const(0n);
					body.op(WASM.I64_NE);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					body.code.push(WASM.LOOP, WASM.BLOCK_VOID);
					emitStrStep();
					body.regGet(1);
					body.i64Const(1n);
					body.op(WASM.I64_SUB);
					body.regTee(1);
					body.i64Const(0n);
					body.op(WASM.I64_NE);
					if (isCompare) {
						body.localGet(LOC.RFLAGS);
						body.op(WASM.I32_WRAP_I64);
						body.i32Const(F_ZF);
						body.op(WASM.I32_AND);
						if (p.rep === 0xF3) {
							body.i32Const(0);
							body.op(WASM.I32_NE);
						} else {
							body.op(WASM.I32_EQZ);
						}
						body.op(WASM.I32_AND);
					}
					body.brIf(0);
					body.op(WASM.END); // end loop
					body.op(WASM.END); // end if
				} else {
					emitStrStep();
				}
				instrCount++;
				continue;
			}

			if (p.rep !== 0 && op !== 0x0F) { cursor = instrStart; body.truncate(codeMark); break; }

			// Flag ops: CLD (FC), STD (FD), CLC (F8), STC (F9), CMC (F5), CLI (FA), STI (FB)
			if (op === 0xFC || op === 0xFD || op === 0xF8 || op === 0xF9 || op === 0xF5) {
				if (p.lock) { cursor = instrStart; body.truncate(codeMark); break; }
				body.localGet(LOC.RFLAGS);
				if (op === 0xFC) { body.i64Const(BigInt(~F_DF)); body.op(WASM.I64_AND); }
				else if (op === 0xFD) { body.i64Const(BigInt(F_DF)); body.op(WASM.I64_OR); }
				else if (op === 0xF8) { body.i64Const(BigInt(~F_CF)); body.op(WASM.I64_AND); }
				else if (op === 0xF9) { body.i64Const(BigInt(F_CF)); body.op(WASM.I64_OR); }
				else { body.i64Const(BigInt(F_CF)); body.op(WASM.I64_XOR); }
				body.localSet(LOC.RFLAGS);
				instrCount++;
				continue;
			}
			if (op === 0xFA && !isUser && !p.lock) {
				body.localGet(LOC.RFLAGS);
				body.i64Const(BigInt(~F_IF));
				body.op(WASM.I64_AND);
				body.localSet(LOC.RFLAGS);
				hadInterruptOp = true;
				instrCount++;
				continue;
			}
			if (op === 0xFB && !isUser && !p.lock) {
				if (cursor >= maxBytes || codeBuf[cursor] === 0xF4) {
					cursor = instrStart; body.truncate(codeMark); break;
				}
				body.localGet(LOC.RFLAGS);
				body.i64Const(BigInt(F_IF));
				body.op(WASM.I64_OR);
				body.localSet(LOC.RFLAGS);
				hadInterruptOp = true;
				instrCount++;
				continue;
			}

			// ALU block 0x00..0x3D
			if (op < 0x40 && (op & 7) < 6) {
				const aluOp = (op >> 3) & 7;
				const sub = op & 7;
				if (p.lock && (sub !== 0 && sub !== 1)) { cursor = instrStart; body.truncate(codeMark); break; }
				if (sub === 0 || sub === 1) {
					const sz: 1 | 2 | 4 | 8 = sub === 0 ? 1 : opSize(p);
					const m = decodeModRm(p);
					if (!m || (p.lock && !m.isMem)) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_A);
					body.emitReadReg(m.reg, sz, p.hasRex);
					body.localSet(LOC.TMP_B);
					body.emitAlu(aluOp, sz);
					if (aluOp !== 7) emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
					instrCount++;
					continue;
				}
				if (sub === 2 || sub === 3) {
					const sz: 1 | 2 | 4 | 8 = sub === 2 ? 1 : opSize(p);
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					body.emitReadReg(m.reg, sz, p.hasRex);
					body.localSet(LOC.TMP_A);
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_B);
					body.emitAlu(aluOp, sz);
					if (aluOp !== 7) body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
					instrCount++;
					continue;
				}
				if (sub === 4 || sub === 5) {
					const sz: 1 | 2 | 4 | 8 = sub === 4 ? 1 : opSize(p);
					const immBytes = sz === 1 ? 1 : sz === 2 ? 2 : 4;
					if (cursor + immBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					const imm = sz === 1
						? BigInt(readU8())
						: sz === 2
							? BigInt(readU16())
							: sz === 4
								? BigInt(readU32())
								: BigInt(readS32()) & MASK64;
					body.emitReadReg(0, sz, false);
					body.localSet(LOC.TMP_A);
					body.i64Const(imm);
					body.localSet(LOC.TMP_B);
					body.emitAlu(aluOp, sz);
					if (aluOp !== 7) body.emitWriteRegFromLocal(0, sz, false, LOC.TMP_RES);
					instrCount++;
					continue;
				}
			}

			// Group 1 ALU r/m, imm (0x80, 0x81, 0x83)
			if (op === 0x80 || op === 0x81 || op === 0x83) {
				const sz: 1 | 2 | 4 | 8 = op === 0x80 ? 1 : opSize(p);
				const m = decodeModRm(p);
				if (!m || (p.lock && !m.isMem)) { cursor = instrStart; body.truncate(codeMark); break; }
				const immBytes = op === 0x81 ? (sz === 2 ? 2 : 4) : 1;
				if (cursor + immBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				let imm: bigint;
				if (op === 0x80) imm = BigInt(readU8());
				else if (op === 0x83) {
					const s8 = BigInt(readS8());
					imm = sz === 8 ? (s8 & MASK64) : sz === 4 ? (s8 & 0xFFFFFFFFn) : (s8 & 0xFFFFn);
				} else {
					imm = sz === 2 ? BigInt(readU16()) : (sz === 4 ? BigInt(readU32()) : (BigInt(readS32()) & MASK64));
				}
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				const aluOp = m.reg & 7;
				emitLoadRm(m, sz, p, nextRip, instrRip);
				body.localSet(LOC.TMP_A);
				body.i64Const(imm);
				body.localSet(LOC.TMP_B);
				body.emitAlu(aluOp, sz);
				if (aluOp !== 7) emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
				instrCount++;
				continue;
			}

			// TEST r/m, r (0x84, 0x85)
			if (op === 0x84 || op === 0x85) {
				if (p.lock) { cursor = instrStart; body.truncate(codeMark); break; }
				const sz: 1 | 2 | 4 | 8 = op === 0x84 ? 1 : opSize(p);
				const m = decodeModRm(p);
				if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				emitLoadRm(m, sz, p, nextRip, instrRip);
				body.emitReadReg(m.reg, sz, p.hasRex);
				body.op(WASM.I64_AND);
				body.localSet(LOC.TMP_RES);
				body.emitLogicFlags(LOC.TMP_RES, sz);
				instrCount++;
				continue;
			}

			// TEST AL/rAX, imm (0xA8, 0xA9)
			if (op === 0xA8 || op === 0xA9) {
				if (p.lock) { cursor = instrStart; body.truncate(codeMark); break; }
				const sz: 1 | 2 | 4 | 8 = op === 0xA8 ? 1 : opSize(p);
				const immBytes = sz === 1 ? 1 : sz === 2 ? 2 : 4;
				if (cursor + immBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const imm = sz === 1 ? BigInt(readU8()) : sz === 2 ? BigInt(readU16()) : (sz === 4 ? BigInt(readU32()) : (BigInt(readS32()) & MASK64));
				body.emitReadReg(0, sz, false);
				body.i64Const(imm);
				body.op(WASM.I64_AND);
				body.localSet(LOC.TMP_RES);
				body.emitLogicFlags(LOC.TMP_RES, sz);
				instrCount++;
				continue;
			}

			// MOV AL/rAX, moffs64 (0xA0, 0xA1) & MOV moffs64, AL/rAX (0xA2, 0xA3)
			if (op >= 0xA0 && op <= 0xA3 && !p.lock) {
				if (cursor + 8 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const sz: 1 | 2 | 4 | 8 = (op & 1) === 0 ? 1 : opSize(p);
				const addr = readU64();
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				body.i64Const(addr);
				if (p.seg === 0x64) { body.localGet(LOC.FS_BASE); body.op(WASM.I64_ADD); }
				else if (p.seg === 0x65) { body.localGet(LOC.GS_BASE); body.op(WASM.I64_ADD); }
				if (op === 0xA0 || op === 0xA1) {
					body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
					body.localSet(LOC.TMP_RES);
					body.emitWriteRegFromLocal(0, sz, p.hasRex, LOC.TMP_RES);
				} else {
					body.emitReadReg(0, sz, p.hasRex);
					body.emitMemStore(sz, this.inlineMem, isUser, instrRip, nextRip);
				}
				instrCount++;
				continue;
			}

			// MOV r/m, r (0x88, 0x89) & MOV r, r/m (0x8A, 0x8B)
			if (op === 0x88 || op === 0x89 || op === 0x8A || op === 0x8B) {
				if (p.lock) { cursor = instrStart; body.truncate(codeMark); break; }
				const sz: 1 | 2 | 4 | 8 = (op === 0x88 || op === 0x8A) ? 1 : opSize(p);
				const m = decodeModRm(p);
				if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				if (op === 0x88 || op === 0x89) {
					body.emitReadReg(m.reg, sz, p.hasRex);
					body.localSet(LOC.TMP_RES);
					emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, false, nextRip);
				} else {
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_RES);
					body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
				}
				instrCount++;
				continue;
			}

			// LEA r, m (0x8D)
			if (op === 0x8D && !p.lock) {
				const sz = opSize(p);
				const m = decodeModRm(p);
				if (!m || !m.isMem) { cursor = instrStart; body.truncate(codeMark); break; }
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				body.emitEffAddr(m, nextRip, 0);
				body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_ADDR);
				instrCount++;
				continue;
			}

			// MOVSXD r64/32, r/m32 (0x63)
			if (op === 0x63 && !p.lock) {
				const sz = opSize(p);
				const m = decodeModRm(p);
				if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				emitLoadRm(m, 4, p, nextRip, instrRip);
				if (sz === 8) {
					body.op(WASM.I32_WRAP_I64);
					body.op(WASM.I64_EXTEND_I32_S);
				}
				body.localSet(LOC.TMP_RES);
				body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
				instrCount++;
				continue;
			}

			// MOV r8, imm8 (0xB0..0xB7)
			if (op >= 0xB0 && op <= 0xB7 && !p.lock) {
				if (cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const r = (op & 7) | (p.rexB ? 8 : 0);
				body.i64Const(BigInt(readU8()));
				body.localSet(LOC.TMP_RES);
				body.emitWriteRegFromLocal(r, 1, p.hasRex, LOC.TMP_RES);
				instrCount++;
				continue;
			}

			// MOV r16/32/64, imm16/32/64 (0xB8..0xBF)
			if (op >= 0xB8 && op <= 0xBF && !p.lock) {
				const sz = opSize(p);
				if (cursor + sz > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const r = (op & 7) | (p.rexB ? 8 : 0);
				const imm = sz === 8 ? readU64() : sz === 4 ? BigInt(readU32()) : BigInt(readU16());
				body.i64Const(imm);
				body.localSet(LOC.TMP_RES);
				body.emitWriteRegFromLocal(r, sz, p.hasRex, LOC.TMP_RES);
				instrCount++;
				continue;
			}

			// MOV r/m8, imm8 (0xC6 /0) & MOV r/m16/32/64, imm16/32 (0xC7 /0)
			if ((op === 0xC6 || op === 0xC7) && !p.lock) {
				const sz: 1 | 2 | 4 | 8 = op === 0xC6 ? 1 : opSize(p);
				const m = decodeModRm(p);
				if (!m || (m.reg & 7) !== 0) { cursor = instrStart; body.truncate(codeMark); break; }
				const immBytes = sz === 1 ? 1 : sz === 2 ? 2 : 4;
				if (cursor + immBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const imm = sz === 1 ? BigInt(readU8()) : sz === 2 ? BigInt(readU16()) : (sz === 4 ? BigInt(readU32()) : (BigInt(readS32()) & MASK64));
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				body.i64Const(imm);
				body.localSet(LOC.TMP_RES);
				emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, false, nextRip);
				instrCount++;
				continue;
			}

			// PUSH r64 (0x50..0x57) / POP r64 (0x58..0x5F)
			if (op >= 0x50 && op <= 0x57 && !p.lock && !p.op16) {
				const r = (op & 7) | (p.rexB ? 8 : 0);
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				body.regGet(4);
				body.i64Const(8n);
				body.op(WASM.I64_SUB);
				body.localTee(LOC.TMP_ADDR);
				body.regGet(r);
				body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
				body.localGet(LOC.TMP_ADDR);
				body.regSet(4);
				instrCount++;
				continue;
			}
			if (op >= 0x58 && op <= 0x5F && !p.lock && !p.op16) {
				const r = (op & 7) | (p.rexB ? 8 : 0);
				body.regGet(4);
				body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
				body.localSet(LOC.TMP_RES);
				body.regGet(4);
				body.i64Const(8n);
				body.op(WASM.I64_ADD);
				body.regSet(4);
				body.localGet(LOC.TMP_RES);
				body.regSet(r);
				instrCount++;
				continue;
			}

			// PUSH imm32 (0x68) / PUSH imm8 (0x6A)
			if ((op === 0x68 || op === 0x6A) && !p.lock && !p.op16) {
				const immBytes = op === 0x68 ? 4 : 1;
				if (cursor + immBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const imm = BigInt(op === 0x68 ? readS32() : readS8()) & MASK64;
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				body.regGet(4);
				body.i64Const(8n);
				body.op(WASM.I64_SUB);
				body.localTee(LOC.TMP_ADDR);
				body.i64Const(imm);
				body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
				body.localGet(LOC.TMP_ADDR);
				body.regSet(4);
				instrCount++;
				continue;
			}

			// XCHG r/m, r (0x86, 0x87) - LOCK allowed on memory operand
			if (op === 0x86 || op === 0x87) {
				const sz: 1 | 2 | 4 | 8 = op === 0x86 ? 1 : opSize(p);
				const m = decodeModRm(p);
				if (!m || (p.lock && !m.isMem)) { cursor = instrStart; body.truncate(codeMark); break; }
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				emitLoadRm(m, sz, p, nextRip, instrRip);
				body.localSet(LOC.TMP_A);
				body.emitReadReg(m.reg, sz, p.hasRex);
				body.localSet(LOC.TMP_B);
				// Store to memory before updating m.reg so a page fault leaves all GPRs unmodified.
				emitStoreRm(m, sz, p, LOC.TMP_B, instrRip, m.isMem, nextRip);
				body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_A);
				instrCount++;
				continue;
			}

			// XCHG rAX, r (0x90..0x97)
			if (op >= 0x90 && op <= 0x97 && !p.lock) {
				const r = (op & 7) | (p.rexB ? 8 : 0);
				const sz = opSize(p);
				body.emitReadReg(0, sz, false);
				body.localSet(LOC.TMP_A);
				body.emitReadReg(r, sz, p.hasRex);
				body.localSet(LOC.TMP_B);
				body.emitWriteRegFromLocal(0, sz, false, LOC.TMP_B);
				body.emitWriteRegFromLocal(r, sz, p.hasRex, LOC.TMP_A);
				instrCount++;
				continue;
			}

			// PUSHFQ (0x9C)
			if (op === 0x9C && !p.lock && !p.op16) {
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				body.regGet(4); // RSP
				body.i64Const(8n);
				body.op(WASM.I64_SUB);
				body.localTee(LOC.TMP_ADDR);
				body.localGet(LOC.RFLAGS);
				body.i64Const(0x3F7FD7n); // clear VM/RF per x86 PUSHFQ
				body.op(WASM.I64_AND);
				body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
				body.localGet(LOC.TMP_ADDR);
				body.regSet(4);
				instrCount++;
				continue;
			}

			// CBW/CWDE/CDQE (0x98) & CWD/CDQ/CQO (0x99)
			if (op === 0x98 && !p.lock) {
				const sz = opSize(p);
				if (sz === 8) {
					body.regGet(0);
					body.op(WASM.I32_WRAP_I64);
					body.op(WASM.I64_EXTEND_I32_S);
					body.regSet(0);
				} else if (sz === 4) {
					body.regGet(0);
					body.i64Const(48n);
					body.op(WASM.I64_SHL);
					body.i64Const(48n);
					body.op(WASM.I64_SHR_S);
					body.i64Const(0xFFFFFFFFn);
					body.op(WASM.I64_AND);
					body.regSet(0);
				} else {
					body.regGet(0);
					body.i64Const(56n);
					body.op(WASM.I64_SHL);
					body.i64Const(56n);
					body.op(WASM.I64_SHR_S);
					body.localSet(LOC.TMP_RES);
					body.emitWriteRegFromLocal(0, 2, false, LOC.TMP_RES);
				}
				instrCount++;
				continue;
			}
			if (op === 0x99 && !p.lock) {
				const sz = opSize(p);
				if (sz === 8) {
					body.regGet(0);
					body.i64Const(63n);
					body.op(WASM.I64_SHR_S);
					body.regSet(2);
				} else if (sz === 4) {
					body.regGet(0);
					body.op(WASM.I32_WRAP_I64);
					body.i32Const(31);
					body.op(WASM.I32_SHR_S);
					body.op(WASM.I64_EXTEND_I32_U);
					body.regSet(2);
				} else {
					body.regGet(0);
					body.i64Const(48n);
					body.op(WASM.I64_SHL);
					body.i64Const(63n);
					body.op(WASM.I64_SHR_S);
					body.localSet(LOC.TMP_RES);
					body.emitWriteRegFromLocal(2, 2, false, LOC.TMP_RES);
				}
				instrCount++;
				continue;
			}

			// Shifts & Rotates: ROL/ROR/SHL/SHR/SAR (0xC0, 0xC1, 0xD0, 0xD1, 0xD2, 0xD3)
			if ((op === 0xC0 || op === 0xC1 || op === 0xD0 || op === 0xD1 || op === 0xD2 || op === 0xD3) && !p.lock) {
				const isByte = op === 0xC0 || op === 0xD0 || op === 0xD2;
				const sz: 1 | 2 | 4 | 8 = isByte ? 1 : opSize(p);
				const m = decodeModRm(p);
				const mode = m ? (m.reg & 7) : -1;
				if (!m || (mode !== 0 && mode !== 1 && mode !== 4 && mode !== 5 && mode !== 7)) {
					cursor = instrStart; body.truncate(codeMark); break;
				}
				let imm = 1;
				if (op === 0xC0 || op === 0xC1) {
					if (cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					imm = readU8();
				}
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				emitLoadRm(m, sz, p, nextRip, instrRip);
				body.localSet(LOC.TMP_A);
				if (op === 0xD2 || op === 0xD3) body.emitReadReg(1, 1, false);
				else body.i64Const(BigInt(imm));
				body.localSet(LOC.TMP_B);
				body.emitShift(mode, sz);
				emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
				instrCount++;
				continue;
			}

			// IMUL r, r/m, imm32 (0x69) / imm8 (0x6B)
			if ((op === 0x69 || op === 0x6B) && !p.lock) {
				const sz = opSize(p);
				const m = decodeModRm(p);
				if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
				const immBytes = op === 0x6B ? 1 : (sz === 2 ? 2 : 4);
				if (cursor + immBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const imm = BigInt(op === 0x6B ? readS8() : (sz === 2 ? ((readU16() << 16) >> 16) : readS32()));
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				emitLoadRm(m, sz, p, nextRip, instrRip);
				body.i64Const(imm);
				body.op(WASM.I64_MUL);
				body.localSet(LOC.TMP_RES);
				body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
				instrCount++;
				continue;
			}

			// Group 3: TEST (/0,/1), NOT (/2), NEG (/3), MUL (/4), DIV (/6) (0xF6, 0xF7)
			if (op === 0xF6 || op === 0xF7) {
				const sz: 1 | 2 | 4 | 8 = op === 0xF6 ? 1 : opSize(p);
				const m = decodeModRm(p);
				const sub = m ? (m.reg & 7) : -1;
				const isDiv = sub === 6 && op === 0xF7 && (sz === 4 || sz === 8) && !p.lock;
				if (!m || (!isDiv && (sub > 4 || (sub === 4 && (op === 0xF6 || sz === 2 || p.lock)) || (p.lock && (!m.isMem || sub < 2))))) {
					cursor = instrStart; body.truncate(codeMark); break;
				}
				if (isDiv) {
					// DIV r/m32 or r/m64: fast inline WASM path when divisor != 0 && (sz === 4 || RDX === 0).
					// On rare 128-bit dividend (RDX != 0 in 64-bit) or #DE (divisor == 0 / 32-bit overflow),
					// spill state at instrRip and return early to let interpreter handle it cleanly.
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_B); // divisor
					if (sz === 8) {
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_EQZ);
						body.regGet(2); // RDX
						body.i64Const(0n);
						body.op(WASM.I64_NE);
						body.op(WASM.I32_OR);
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.emitSpillState(instrRip);
						body.localGet(LOC.ITERS);
						body.i32Const(instrCount);
						body.op(WASM.I32_ADD);
						body.op(WASM.RETURN);
						body.op(WASM.END);
						body.regGet(0); // RAX
						body.localTee(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_DIV_U);
						body.regSet(0); // RAX = quot
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_REM_U);
						body.regSet(2); // RDX = rem
					} else {
						// 32-bit unsigned DIV: dividend = (EDX << 32) | EAX
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_EQZ);
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.emitSpillState(instrRip);
						body.localGet(LOC.ITERS);
						body.i32Const(instrCount);
						body.op(WASM.I32_ADD);
						body.op(WASM.RETURN);
						body.op(WASM.END);
						body.regGet(2);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.i64Const(32n);
						body.op(WASM.I64_SHL);
						body.regGet(0);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.op(WASM.I64_OR);
						body.localTee(LOC.TMP_A); // 64-bit dividend
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_DIV_U);
						body.localTee(LOC.TMP_RES); // quotient
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.i64Const(0n);
						body.op(WASM.I64_NE);
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.emitSpillState(instrRip);
						body.localGet(LOC.ITERS);
						body.i32Const(instrCount);
						body.op(WASM.I32_ADD);
						body.op(WASM.RETURN);
						body.op(WASM.END);
						body.localGet(LOC.TMP_RES);
						body.regSet(0); // RAX = zero-extended 32-bit quot
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_REM_U);
						body.regSet(2); // RDX = zero-extended 32-bit rem
					}
					instrCount++;
					continue;
				}
				if (sub === 0 || sub === 1) {
					const immBytes = sz === 1 ? 1 : sz === 2 ? 2 : 4;
					if (cursor + immBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					const imm = sz === 1 ? BigInt(readU8()) : sz === 2 ? BigInt(readU16()) : (sz === 4 ? BigInt(readU32()) : (BigInt(readS32()) & MASK64));
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.i64Const(imm);
					body.op(WASM.I64_AND);
					body.localSet(LOC.TMP_RES);
					body.emitLogicFlags(LOC.TMP_RES, sz);
				} else if (sub === 2) {
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.i64Const(-1n);
					body.op(WASM.I64_XOR);
					body.localSet(LOC.TMP_RES);
					emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
				} else if (sub === 3) {
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					body.i64Const(0n);
					body.localSet(LOC.TMP_A);
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_B);
					body.emitAlu(5, sz); // 0 - val
					emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
				} else {
					// MUL r/m32 or r/m64 -> RDX:RAX = RAX * src; CF = OF = (hi != 0)
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_B);
					if (sz === 4) {
						body.emitReadReg(0, 4, false);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_MUL);
						body.localTee(LOC.TMP_RES);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.regSet(0);
						body.localGet(LOC.TMP_RES);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.localTee(LOC.TMP_A); // hi32
						body.regSet(2);
					} else {
						// 64x64 -> 128-bit unsigned mul via 32-bit limbs:
						// TMP_A = aLo, MEM_VPN = aHi, TMP_C = bLo, TMP_RES = bHi
						body.regGet(0);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.localSet(LOC.TMP_A);
						body.regGet(0);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.localSet(LOC.MEM_VPN);
						body.localGet(LOC.TMP_B);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.localSet(LOC.TMP_C);
						body.localGet(LOC.TMP_B);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.localSet(LOC.TMP_RES);

						// p0 = aLo * bLo -> MEM_ADDR; p1 = aLo * bHi -> TMP_B; p2 = aHi * bLo -> MEM_VAL
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_MUL);
						body.localSet(LOC.MEM_ADDR);
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_RES);
						body.op(WASM.I64_MUL);
						body.localSet(LOC.TMP_B);
						body.localGet(LOC.MEM_VPN);
						body.localGet(LOC.TMP_C);
						body.op(WASM.I64_MUL);
						body.localSet(LOC.MEM_VAL);

						// mid = (p0 >> 32) + (p1 & 0xFFFFFFFF) + (p2 & 0xFFFFFFFF) -> TMP_C
						body.localGet(LOC.MEM_ADDR);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.localGet(LOC.TMP_B);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.op(WASM.I64_ADD);
						body.localGet(LOC.MEM_VAL);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.op(WASM.I64_ADD);
						body.localSet(LOC.TMP_C);

						// RAX = (p0 & 0xFFFFFFFF) | ((mid & 0xFFFFFFFF) << 32)
						body.localGet(LOC.MEM_ADDR);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.localGet(LOC.TMP_C);
						body.i64Const(32n);
						body.op(WASM.I64_SHL);
						body.op(WASM.I64_OR);
						body.regSet(0);

						// RDX = (aHi * bHi) + (p1 >> 32) + (p2 >> 32) + (mid >> 32) -> TMP_A
						body.localGet(LOC.MEM_VPN);
						body.localGet(LOC.TMP_RES);
						body.op(WASM.I64_MUL);
						body.localGet(LOC.TMP_B);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.op(WASM.I64_ADD);
						body.localGet(LOC.MEM_VAL);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.op(WASM.I64_ADD);
						body.localGet(LOC.TMP_C);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.op(WASM.I64_ADD);
						body.localTee(LOC.TMP_A);
						body.regSet(2);
					}
					// CF = OF = (TMP_A !== 0n)
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(~(F_CF | F_OF)));
					body.op(WASM.I64_AND);
					body.i64Const(BigInt(F_CF | F_OF));
					body.i64Const(0n);
					body.localGet(LOC.TMP_A);
					body.i64Const(0n);
					body.op(WASM.I64_NE);
					body.op(WASM.SELECT);
					body.op(WASM.I64_OR);
					body.localSet(LOC.RFLAGS);
				}
				instrCount++;
				continue;
			}

			// Group 4/5: INC (/0), DEC (/1), CALL r/m64 (/2), JMP r/m64 (/4), PUSH r/m64 (/6) (0xFE, 0xFF)
			if (op === 0xFE || op === 0xFF) {
				const sz: 1 | 2 | 4 | 8 = op === 0xFE ? 1 : opSize(p);
				const m = decodeModRm(p);
				const sub = m ? (m.reg & 7) : -1;
				if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
				if (sub === 0 || sub === 1) {
					if (p.lock && !m.isMem) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const mask = sz === 8 ? MASK64 : sz === 4 ? 0xFFFFFFFFn : sz === 2 ? 0xFFFFn : 0xFFn;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localTee(LOC.TMP_A);
					body.i64Const(1n);
					body.localTee(LOC.TMP_B);
					body.op(sub === 0 ? WASM.I64_ADD : WASM.I64_SUB);
					if (sz !== 8) { body.i64Const(mask); body.op(WASM.I64_AND); }
					body.localSet(LOC.TMP_RES);
					if (sub === 0) body.emitAddFlags(sz, true);
					else body.emitSubFlags(sz, true);
					emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
					instrCount++;
					continue;
				}
				if (op === 0xFF && !p.lock && !p.op16 && (sub === 2 || sub === 4 || sub === 6)) {
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, 8, p, nextRip, instrRip);
					body.localSet(LOC.TMP_RES);
					if (sub === 6) {
						// PUSH r/m64
						body.regGet(4);
						body.i64Const(8n);
						body.op(WASM.I64_SUB);
						body.localTee(LOC.TMP_ADDR);
						body.localGet(LOC.TMP_RES);
						body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
						body.localGet(LOC.TMP_ADDR);
						body.regSet(4);
						instrCount++;
						continue;
					}
					if (sub === 2) {
						// CALL r/m64
						body.regGet(4);
						body.i64Const(8n);
						body.op(WASM.I64_SUB);
						body.localTee(LOC.TMP_ADDR);
						body.i64Const(nextRip);
						body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
						body.localGet(LOC.TMP_ADDR);
						body.regSet(4);
					}
					body.localGet(LOC.TMP_RES);
					body.localSet(LOC.NEXT_RIP);
					instrCount++;
					terminated = true;
					break;
				}
				cursor = instrStart; body.truncate(codeMark); break;
			}

			// Two-byte 0x0F opcodes
			if (op === 0x0F) {
				if (cursor >= maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const op2 = readU8();
				const lockAllowed0F =
					op2 === 0xAB || op2 === 0xB3 || op2 === 0xBB || op2 === 0xBA ||
					op2 === 0xB0 || op2 === 0xB1 || op2 === 0xC0 || op2 === 0xC1;
				if (p.lock && !lockAllowed0F) { cursor = instrStart; body.truncate(codeMark); break; }

				// PREFETCHW / PREFETCH (0F 0D /r) and PREFETCHT0/T1/T2/NTA / HINT_NOP (0F 18 /r)
				if (op2 === 0x0D || op2 === 0x18) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					instrCount++;
					continue;
				}

				// [LOCK] CMPXCHG r/m, r (0F B0 /r, 0F B1 /r)
				if (op2 === 0xB0 || op2 === 0xB1) {
					const sz: 1 | 2 | 4 | 8 = op2 === 0xB0 ? 1 : opSize(p);
					const m = decodeModRm(p);
					if (!m || (p.lock && !m.isMem)) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_B); // dst
					body.emitReadReg(0, sz, p.hasRex);
					body.localSet(LOC.TMP_A); // acc (RAX)
					body.localGet(LOC.TMP_A);
					body.localGet(LOC.TMP_B);
					body.op(WASM.I64_EQ);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					// Equal: store src (m.reg) into dst FIRST (fault-safe before updating RFLAGS)
					body.emitReadReg(m.reg, sz, p.hasRex);
					body.localSet(LOC.TMP_RES);
					emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, m.isMem, nextRip);
					body.op(WASM.ELSE);
					// Not equal: load dst into RAX
					body.emitWriteRegFromLocal(0, sz, p.hasRex, LOC.TMP_B);
					body.op(WASM.END);
					// Update flags for CMP(acc, dst)
					body.emitAlu(7, sz);
					instrCount++;
					continue;
				}

				// [LOCK] XADD r/m, r (0F C0 /r, 0F C1 /r)
				if (op2 === 0xC0 || op2 === 0xC1) {
					const sz: 1 | 2 | 4 | 8 = op2 === 0xC0 ? 1 : opSize(p);
					const m = decodeModRm(p);
					if (!m || (p.lock && !m.isMem)) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_A); // old dst
					body.emitReadReg(m.reg, sz, p.hasRex);
					body.localSet(LOC.TMP_B); // old src
					body.localGet(LOC.TMP_A);
					body.localGet(LOC.TMP_B);
					body.op(WASM.I64_ADD);
					body.localSet(LOC.TMP_RES);
					if (m.isMem) {
						// Fault-safe: store sum to memory before modifying RFLAGS or m.reg.
						emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
						body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_A);
					} else {
						// Register-to-register: write m.reg = oldDst first, then m.rm = sum (matches x86 when reg === rm).
						body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_A);
						body.emitWriteRegFromLocal(m.rm, sz, p.hasRex, LOC.TMP_RES);
					}
					body.emitAlu(0, sz);
					instrCount++;
					continue;
				}

				// MOV r64, CR8 (0F 20 /r with REX.R, reg=8) & MOV CR8, r64 (0F 22 /r with REX.R, reg=8)
				if ((op2 === 0x20 || op2 === 0x22) && !isUser && p.rexR) {
					const m = decodeModRm(p);
					if (!m || m.isMem || m.reg !== 8) { cursor = instrStart; body.truncate(codeMark); break; }
					if (op2 === 0x20) {
						body.loadStateI64(STATE_OFF.CR8);
						body.regSet(m.rm);
					} else {
						body.regGet(m.rm);
						body.i64Const(0xFn);
						body.op(WASM.I64_AND);
						body.localSet(LOC.TMP_RES);
						body.storeStateI64(STATE_OFF.CR8, LOC.TMP_RES);
					}
					instrCount++;
					continue;
				}

				// MOVSD xmm, xmm/m64 (F2 0F 10 /r) & MOVSD xmm/m64, xmm (F2 0F 11 /r)
				if ((op2 === 0x10 || op2 === 0x11) && p.rep === 0xF2 && !p.op16) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					if (op2 === 0x10) {
						if (!m.isMem) {
							body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
							body.storeStateI64Const(dstOff + 8, 0n);
						}
					} else {
						body.loadStateI64(dstOff);
						body.localSet(LOC.TMP_A);
						if (!m.isMem) {
							body.storeStateI64(STATE_OFF.XMM + m.rm * 16, LOC.TMP_A);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.localGet(LOC.TMP_A);
							body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
						}
					}
					usesXmm = true;
					instrCount++;
					continue;
				}

				// SSE 128-bit moves: MOVDQU (F3 0F 6F/7F), MOVDQA (66 0F 6F/7F), MOVNTDQ (66 0F E7), MOVUPS (0F 10/11), MOVAPS (0F 28/29)
				const isSse128Load =
					((op2 === 0x10 || op2 === 0x28) && p.rep === 0 && !p.op16) ||
					(op2 === 0x6F && (p.rep === 0xF3 || (p.rep === 0 && p.op16)));
				const isSse128Store =
					((op2 === 0x11 || op2 === 0x29) && p.rep === 0 && !p.op16) ||
					(op2 === 0x7F && (p.rep === 0xF3 || (p.rep === 0 && p.op16))) ||
					(op2 === 0xE7 && p.rep === 0 && p.op16);
				if (isSse128Load || isSse128Store) {
					const m = decodeModRm(p);
					if (!m || (op2 === 0xE7 && !m.isMem)) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					if (isSse128Load) {
						if (!m.isMem) {
							const srcOff = STATE_OFF.XMM + m.rm * 16;
							body.loadStateI64(srcOff);
							body.localSet(LOC.TMP_A);
							body.loadStateI64(srcOff + 8);
							body.localSet(LOC.TMP_B);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
							body.localSet(LOC.TMP_A);
							body.localGet(LOC.TMP_ADDR);
							body.i64Const(8n);
							body.op(WASM.I64_ADD);
							body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
							body.localSet(LOC.TMP_B);
						}
						body.storeStateI64(dstOff, LOC.TMP_A);
						body.storeStateI64(dstOff + 8, LOC.TMP_B);
					} else {
						body.loadStateI64(dstOff);
						body.localSet(LOC.TMP_A);
						body.loadStateI64(dstOff + 8);
						body.localSet(LOC.TMP_B);
						if (!m.isMem) {
							const rmOff = STATE_OFF.XMM + m.rm * 16;
							body.storeStateI64(rmOff, LOC.TMP_A);
							body.storeStateI64(rmOff + 8, LOC.TMP_B);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.localGet(LOC.TMP_A);
							body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
							body.localGet(LOC.TMP_ADDR);
							body.i64Const(8n);
							body.op(WASM.I64_ADD);
							body.localGet(LOC.TMP_B);
							body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
						}
					}
					usesXmm = true;
					instrCount++;
					continue;
				}

				// Reject REP prefix for all other 0x0F opcodes.
				if (p.rep !== 0) { cursor = instrStart; body.truncate(codeMark); break; }

				// MOVD / MOVQ xmm, r/m32|64 (66 0F 6E) & MOVD / MOVQ r/m32|64, xmm (66 0F 7E)
				if ((op2 === 0x6E || op2 === 0x7E) && p.op16) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const sz: 4 | 8 = p.rexW ? 8 : 4;
					const xmmOff = STATE_OFF.XMM + m.reg * 16;
					if (op2 === 0x6E) {
						emitLoadRm(m, sz, p, nextRip, instrRip);
						body.localSet(LOC.TMP_A);
						body.storeStateI64(xmmOff, LOC.TMP_A);
						body.storeStateI64Const(xmmOff + 8, 0n);
					} else {
						body.loadStateI64(xmmOff);
						if (sz === 4) {
							body.i64Const(0xFFFFFFFFn);
							body.op(WASM.I64_AND);
						}
						body.localSet(LOC.TMP_RES);
						emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, false, nextRip);
					}
					usesXmm = true;
					instrCount++;
					continue;
				}

				// MOVLHPS xmm, xmm (0F 16, reg-reg, !op16)
				if (op2 === 0x16 && !p.op16) {
					const m = decodeModRm(p);
					if (!m || m.isMem) { cursor = instrStart; body.truncate(codeMark); break; }
					body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
					body.localSet(LOC.TMP_A);
					body.storeStateI64(STATE_OFF.XMM + m.reg * 16 + 8, LOC.TMP_A);
					usesXmm = true;
					instrCount++;
					continue;
				}

				// XORPS/XORPD (0F 57) & PXOR (66 0F EF)
				if (op2 === 0x57 || (op2 === 0xEF && p.op16)) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					if (!m.isMem && m.reg === m.rm) {
						body.storeStateI64Const(dstOff, 0n);
						body.storeStateI64Const(dstOff + 8, 0n);
					} else {
						if (!m.isMem) {
							const srcOff = STATE_OFF.XMM + m.rm * 16;
							body.loadStateI64(srcOff);
							body.localSet(LOC.TMP_A);
							body.loadStateI64(srcOff + 8);
							body.localSet(LOC.TMP_B);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
							body.localSet(LOC.TMP_A);
							body.localGet(LOC.TMP_ADDR);
							body.i64Const(8n);
							body.op(WASM.I64_ADD);
							body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
							body.localSet(LOC.TMP_B);
						}
						body.loadStateI64(dstOff);
						body.localGet(LOC.TMP_A);
						body.op(WASM.I64_XOR);
						body.localSet(LOC.TMP_A);
						body.loadStateI64(dstOff + 8);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_XOR);
						body.localSet(LOC.TMP_B);
						body.storeStateI64(dstOff, LOC.TMP_A);
						body.storeStateI64(dstOff + 8, LOC.TMP_B);
					}
					usesXmm = true;
					instrCount++;
					continue;
				}

				// PREFETCHh (0F 18 /0..3) & Multi-byte NOP (0F 1F /0)
				if (op2 === 0x18 || op2 === 0x1F) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					instrCount++;
					continue;
				}

				// LFENCE (0F AE E8..EF), MFENCE (0F AE F0..F7), SFENCE (0F AE F8..FF)
				if (op2 === 0xAE && !p.op16) {
					if (cursor >= maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					const modrm = codeBuf[cursor];
					if ((modrm & 0xC0) === 0xC0 && ((modrm >> 3) & 7) >= 5) {
						cursor++;
						instrCount++;
						continue;
					}
					cursor = instrStart; body.truncate(codeMark); break;
				}

				// BT (0F A3), BTS (0F AB), BTR (0F B3), BTC (0F BB), and Group 8 (0F BA /4..7)
				if (op2 === 0xA3 || op2 === 0xAB || op2 === 0xB3 || op2 === 0xBB || op2 === 0xBA) {
					const sz = opSize(p);
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					let btKind = op2;
					let isImm = false;
					let immVal = 0;
					if (op2 === 0xBA) {
						const sub = m.reg & 7;
						if (sub < 4) { cursor = instrStart; body.truncate(codeMark); break; }
						if (cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
						immVal = readU8();
						btKind = sub === 4 ? 0xA3 : sub === 5 ? 0xAB : sub === 6 ? 0xB3 : 0xBB;
						isImm = true;
					}
					if (p.lock && (!m.isMem || btKind === 0xA3)) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const bits = sz * 8;
					const bitShift = sz === 8 ? 6n : sz === 4 ? 5n : 4n;
					const log2Sz = sz === 8 ? 3n : sz === 4 ? 2n : 1n;

					if (isImm) {
						const bitPos = BigInt(immVal & (bits - 1));
						emitLoadRm(m, sz, p, nextRip, instrRip);
						body.localTee(LOC.TMP_A);
						body.i64Const(bitPos);
						body.op(WASM.I64_SHR_U);
						body.i64Const(1n);
						body.op(WASM.I64_AND);
						body.localSet(LOC.TMP_C); // CF (0 or 1)
						if (btKind !== 0xA3) {
							const bitMask = 1n << bitPos;
							body.localGet(LOC.TMP_A);
							if (btKind === 0xAB) { body.i64Const(bitMask); body.op(WASM.I64_OR); }
							else if (btKind === 0xB3) { body.i64Const(~bitMask); body.op(WASM.I64_AND); }
							else { body.i64Const(bitMask); body.op(WASM.I64_XOR); }
							body.localSet(LOC.TMP_RES);
							emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
						}
					} else {
						// Sign-extend bit index from sz to i64 -> TMP_B
						body.emitReadReg(m.reg, sz, p.hasRex);
						if (sz === 4) {
							body.op(WASM.I32_WRAP_I64);
							body.op(WASM.I64_EXTEND_I32_S);
						} else if (sz === 2) {
							body.i64Const(48n);
							body.op(WASM.I64_SHL);
							body.i64Const(48n);
							body.op(WASM.I64_SHR_S);
						}
						body.localSet(LOC.TMP_B);

						if (!m.isMem) {
							body.emitReadReg(m.rm, sz, p.hasRex);
							body.localSet(LOC.TMP_A);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							// TMP_ADDR += (TMP_B >>s bitShift) << log2Sz
							body.localGet(LOC.TMP_ADDR);
							body.localGet(LOC.TMP_B);
							body.i64Const(bitShift);
							body.op(WASM.I64_SHR_S);
							body.i64Const(log2Sz);
							body.op(WASM.I64_SHL);
							body.op(WASM.I64_ADD);
							body.localTee(LOC.TMP_ADDR);
							body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
							body.localSet(LOC.TMP_A);
						}

						// bitPos = TMP_B & (bits - 1) -> TMP_B
						body.localGet(LOC.TMP_B);
						body.i64Const(BigInt(bits - 1));
						body.op(WASM.I64_AND);
						body.localTee(LOC.TMP_B);
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_SHR_U);
						body.i64Const(1n);
						body.op(WASM.I64_AND);
						body.localSet(LOC.TMP_C); // CF (0 or 1)
						// Drop extra TMP_B from localTee: actually let's avoid extra stack item!
						body.op(0x1A); // DROP

						if (btKind !== 0xA3) {
							// bitMask = 1n << TMP_B
							body.i64Const(1n);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I64_SHL);
							body.localSet(LOC.TMP_B);
							body.localGet(LOC.TMP_A);
							if (btKind === 0xAB) { body.localGet(LOC.TMP_B); body.op(WASM.I64_OR); }
							else if (btKind === 0xB3) { body.localGet(LOC.TMP_B); body.i64Const(-1n); body.op(WASM.I64_XOR); body.op(WASM.I64_AND); }
							else { body.localGet(LOC.TMP_B); body.op(WASM.I64_XOR); }
							body.localSet(LOC.TMP_RES);
							emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, true, nextRip);
						}
					}

					// Update CF in RFLAGS
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(~F_CF));
					body.op(WASM.I64_AND);
					body.localGet(LOC.TMP_C);
					body.op(WASM.I64_OR);
					body.localSet(LOC.RFLAGS);
					instrCount++;
					continue;
				}

				// BSF (0F BC) / BSR (0F BD) r, r/m
				if (op2 === 0xBC || op2 === 0xBD) {
					const sz = opSize(p);
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localTee(LOC.TMP_A);
					body.op(WASM.I64_EQZ);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					// src == 0: ZF = 1, dest unchanged
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(F_ZF));
					body.op(WASM.I64_OR);
					body.localSet(LOC.RFLAGS);
					body.op(WASM.ELSE);
					// src != 0: ZF = 0, dest = ctz(src) or (63 - clz(src))
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(~F_ZF));
					body.op(WASM.I64_AND);
					body.localSet(LOC.RFLAGS);
					if (op2 === 0xBC) {
						body.localGet(LOC.TMP_A);
						body.op(WASM.I64_CTZ);
					} else {
						body.i64Const(63n);
						body.localGet(LOC.TMP_A);
						body.op(WASM.I64_CLZ);
						body.op(WASM.I64_SUB);
					}
					body.localSet(LOC.TMP_RES);
					body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
					body.op(WASM.END);
					instrCount++;
					continue;
				}

				// CMOVcc r, r/m (0F 40..4F)
				if (op2 >= 0x40 && op2 <= 0x4F) {
					const sz = opSize(p);
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_B);
					body.emitReadReg(m.reg, sz, p.hasRex);
					body.localSet(LOC.TMP_A);
					body.localGet(LOC.TMP_B);
					body.localGet(LOC.TMP_A);
					body.emitCond(op2 & 0x0F);
					body.op(WASM.SELECT);
					body.localSet(LOC.TMP_RES);
					// Note: in x86-64, 32-bit CMOVcc always zero-extends dest even when condition is false!
					body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// SETcc r/m8 (0F 90..9F)
				if (op2 >= 0x90 && op2 <= 0x9F) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					body.emitCond(op2 & 0x0F);
					body.op(WASM.I64_EXTEND_I32_U);
					body.localSet(LOC.TMP_RES);
					emitStoreRm(m, 1, p, LOC.TMP_RES, instrRip, false, nextRip);
					instrCount++;
					continue;
				}

				// IMUL r, r/m (0F AF)
				if (op2 === 0xAF) {
					const sz = opSize(p);
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					body.emitReadReg(m.reg, sz, p.hasRex);
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.op(WASM.I64_MUL);
					body.localSet(LOC.TMP_RES);
					body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// MOVZX (0F B6/B7) & MOVSX (0F BE/BF)
				if (op2 === 0xB6 || op2 === 0xB7 || op2 === 0xBE || op2 === 0xBF) {
					const dstSz = opSize(p);
					const srcSz: 1 | 2 = (op2 === 0xB6 || op2 === 0xBE) ? 1 : 2;
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, srcSz, p, nextRip, instrRip);
					if (op2 === 0xBE || op2 === 0xBF) {
						const sh = srcSz === 1 ? 56n : 48n;
						body.i64Const(sh);
						body.op(WASM.I64_SHL);
						body.i64Const(sh);
						body.op(WASM.I64_SHR_S);
					}
					body.localSet(LOC.TMP_RES);
					body.emitWriteRegFromLocal(m.reg, dstSz, p.hasRex, LOC.TMP_RES);
					instrCount++;
					continue;
				}

				// MOVNTI m32/m64, r32/r64 (0F C3 /r)
				if (op2 === 0xC3 && !p.op16) {
					const sz: 4 | 8 = p.rexW ? 8 : 4;
					const m = decodeModRm(p);
					if (!m || !m.isMem) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					body.emitReadReg(m.reg, sz, p.hasRex);
					body.localSet(LOC.TMP_RES);
					emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, false, nextRip);
					instrCount++;
					continue;
				}

				// BSWAP r32/r64 (0F C8..CF)
				if (op2 >= 0xC8 && op2 <= 0xCF && !p.op16) {
					const r = (op2 & 7) | (p.rexB ? 8 : 0);
					const emitBswap32 = (): void => {
						// Expects i32 on stack -> leaves byte-swapped i32 on stack (uses TMP_I32).
						body.localTee(LOC.TMP_I32);
						body.i32Const(24);
						body.op(WASM.I32_SHL);
						body.localGet(LOC.TMP_I32);
						body.i32Const(0xFF00);
						body.op(WASM.I32_AND);
						body.i32Const(8);
						body.op(WASM.I32_SHL);
						body.op(WASM.I32_OR);
						body.localGet(LOC.TMP_I32);
						body.i32Const(8);
						body.op(WASM.I32_SHR_U);
						body.i32Const(0xFF00);
						body.op(WASM.I32_AND);
						body.op(WASM.I32_OR);
						body.localGet(LOC.TMP_I32);
						body.i32Const(24);
						body.op(WASM.I32_SHR_U);
						body.op(WASM.I32_OR);
					};
					if (p.rexW) {
						// 64-bit BSWAP: (bswap32(lo) << 32) | bswap32(hi)
						body.regGet(r);
						body.op(WASM.I32_WRAP_I64);
						emitBswap32();
						body.op(WASM.I64_EXTEND_I32_U);
						body.i64Const(32n);
						body.op(WASM.I64_SHL);
						body.regGet(r);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.op(WASM.I32_WRAP_I64);
						emitBswap32();
						body.op(WASM.I64_EXTEND_I32_U);
						body.op(WASM.I64_OR);
						body.regSet(r);
					} else {
						body.regGet(r);
						body.op(WASM.I32_WRAP_I64);
						emitBswap32();
						body.op(WASM.I64_EXTEND_I32_U);
						body.regSet(r);
					}
					instrCount++;
					continue;
				}

				// Jcc rel32 (0F 80..8F)
				if (op2 >= 0x80 && op2 <= 0x8F) {
					if (cursor + 4 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					const rel = readS32();
					const fallthrough = (startRip + BigInt(cursor)) & MASK64;
					const target = (fallthrough + BigInt(rel)) & MASK64;
					blockTargetRip = target;
					blockFallthroughRip = fallthrough;
					instrCount++;
					if (target === startRip) {
						isSelfLoop = true;
						body.emitCond(op2 & 0x0F);
						terminated = true;
						break;
					}
					if (sideExits < 4 && !hadInterruptOp && instrCount < MAX_BLOCK_INSTRS - 4) {
						sideExits++;
						body.emitCond(op2 & 0x0F);
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.i64Const(target);
						body.localSet(LOC.NEXT_RIP);
						body.localGet(LOC.ITERS);
						body.i32Const(instrCount);
						body.op(WASM.I32_ADD);
						body.localSet(LOC.ITERS);
						body.br(2); // exit if -> loop -> block $exit
						body.op(WASM.END);
						continue;
					}
					body.i64Const(target);
					body.i64Const(fallthrough);
					body.emitCond(op2 & 0x0F);
					body.op(WASM.SELECT);
					body.localSet(LOC.NEXT_RIP);
					terminated = true;
					break;
				}

				cursor = instrStart; body.truncate(codeMark); break;
			}

			if (p.lock) { cursor = instrStart; body.truncate(codeMark); break; }

			// Jcc rel8 (0x70..0x7F)
			if (op >= 0x70 && op <= 0x7F) {
				if (cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const rel = readS8();
				const fallthrough = (startRip + BigInt(cursor)) & MASK64;
				const target = (fallthrough + BigInt(rel)) & MASK64;
				blockTargetRip = target;
				blockFallthroughRip = fallthrough;
				instrCount++;
				if (target === startRip) {
					isSelfLoop = true;
					body.emitCond(op & 0x0F);
					terminated = true;
					break;
				}
				if (sideExits < 4 && !hadInterruptOp && instrCount < MAX_BLOCK_INSTRS - 4) {
					sideExits++;
					body.emitCond(op & 0x0F);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					body.i64Const(target);
					body.localSet(LOC.NEXT_RIP);
					body.localGet(LOC.ITERS);
					body.i32Const(instrCount);
					body.op(WASM.I32_ADD);
					body.localSet(LOC.ITERS);
					body.br(2);
					body.op(WASM.END);
					continue;
				}
				body.i64Const(target);
				body.i64Const(fallthrough);
				body.emitCond(op & 0x0F);
				body.op(WASM.SELECT);
				body.localSet(LOC.NEXT_RIP);
				terminated = true;
				break;
			}

			// JMP rel8 (0xEB) / JMP rel32 (0xE9)
			if (op === 0xEB || op === 0xE9) {
				const immBytes = op === 0xEB ? 1 : 4;
				if (cursor + immBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const rel = op === 0xEB ? readS8() : readS32();
				const target = (startRip + BigInt(cursor) + BigInt(rel)) & MASK64;
				blockTargetRip = target;
				instrCount++;
				if (target === startRip) {
					isSelfLoop = true;
					body.i32Const(1);
					terminated = true;
					break;
				}
				// Inline short forward jump on same page
				const nextOff = Number(target - startRip);
				if (nextOff > cursor && nextOff < maxBytes && ((target ^ startRip) >> 12n) === 0n && instrCount < MAX_BLOCK_INSTRS - 2) {
					cursor = nextOff;
					continue;
				}
				body.i64Const(target);
				body.localSet(LOC.NEXT_RIP);
				terminated = true;
				break;
			}

			// CALL rel32 (0xE8)
			if (op === 0xE8 && !p.op16) {
				if (cursor + 4 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const rel = readS32();
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				const target = (nextRip + BigInt(rel)) & MASK64;
				blockTargetRip = target;
				body.regGet(4);
				body.i64Const(8n);
				body.op(WASM.I64_SUB);
				body.localTee(LOC.TMP_ADDR);
				body.i64Const(nextRip);
				body.emitMemStore(8, this.inlineMem, isUser, instrRip, target);
				body.localGet(LOC.TMP_ADDR);
				body.regSet(4);
				body.i64Const(target);
				body.localSet(LOC.NEXT_RIP);
				instrCount++;
				terminated = true;
				break;
			}

			// LEAVE (0xC9)
			if (op === 0xC9 && !p.op16) {
				body.regGet(5); // RBP
				body.regSet(4); // RSP = RBP
				body.regGet(4);
				body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
				body.regSet(5); // RBP = [RSP]
				body.regGet(4);
				body.i64Const(8n);
				body.op(WASM.I64_ADD);
				body.regSet(4); // RSP += 8
				instrCount++;
				continue;
			}

			// RET (0xC3) / RET imm16 (0xC2)
			if ((op === 0xC3 || op === 0xC2) && !p.op16) {
				let popBytes = 8n;
				if (op === 0xC2) {
					if (cursor + 2 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					popBytes += BigInt(readU16());
				}
				body.regGet(4);
				body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
				body.localSet(LOC.NEXT_RIP);
				body.regGet(4);
				body.i64Const(popBytes);
				body.op(WASM.I64_ADD);
				body.regSet(4);
				instrCount++;
				terminated = true;
				break;
			}

			// Unlowered opcode: stop block before this instruction.
			cursor = instrStart;
			body.truncate(codeMark);
			break;
		}

		if (instrCount === 0) return null;
		const endRip = (startRip + BigInt(cursor)) & MASK64;
		if (cursor <= firstPageBytes) secondPhysPage = -1n;
		if (!terminated) blockFallthroughRip = endRip;

		// Assemble full function: prologue + loop/superblock wrapper + epilogue.
		const full = new X64WasmEmitter(this.metaBase);
		for (let r = 0; r < 16; r++) {
			full.loadStateI64(STATE_OFF.REGS + r * 8);
			full.regSet(r);
		}
		full.loadStateI64(STATE_OFF.RFLAGS);
		full.localSet(LOC.RFLAGS);
		full.loadStateI64(STATE_OFF.FS_BASE);
		full.localSet(LOC.FS_BASE);
		full.loadStateI64(STATE_OFF.GS_BASE);
		full.localSet(LOC.GS_BASE);

		full.i32Const(0);
		full.localSet(LOC.ITERS);
		full.i64Const(endRip);
		full.localSet(LOC.NEXT_RIP);

		if (sideExits > 0 || isSelfLoop) {
			full.code.push(WASM.BLOCK, WASM.BLOCK_VOID); // $exit
			full.code.push(WASM.LOOP, WASM.BLOCK_VOID);  // $head
			full.append(body);

			if (isSelfLoop) {
				full.localSet(LOC.TMP_I32); // branch condition on stack
				full.localGet(LOC.ITERS);
				full.i32Const(instrCount);
				full.op(WASM.I32_ADD);
				full.localSet(LOC.ITERS);

				full.localGet(LOC.TMP_I32);
				full.code.push(WASM.IF, WASM.BLOCK_VOID);
				full.localGet(LOC.ITERS);
				full.i32Const(instrCount);
				full.op(WASM.I32_ADD);
				full.localGet(LOC.MAX_INSTRS);
				full.op(WASM.I32_LE_S);
				full.brIf(1); // continue $head
				full.i64Const(startRip);
				full.localSet(LOC.NEXT_RIP);
				full.op(WASM.END);
			} else {
				if (!terminated) {
					full.i64Const(endRip);
					full.localSet(LOC.NEXT_RIP);
				}
				full.localGet(LOC.ITERS);
				full.i32Const(instrCount);
				full.op(WASM.I32_ADD);
				full.localSet(LOC.ITERS);
			}

			full.op(WASM.END); // end loop
			full.op(WASM.END); // end block
		} else {
			full.append(body);
			if (!terminated) {
				full.i64Const(endRip);
				full.localSet(LOC.NEXT_RIP);
			}
			full.i32Const(instrCount);
			full.localSet(LOC.ITERS);
		}

		for (let r = 0; r < 16; r++) {
			full.storeStateI64(STATE_OFF.REGS + r * 8, LOC.RAX + r);
		}
		full.storeStateI64(STATE_OFF.RFLAGS, LOC.RFLAGS);
		full.storeStateI64(STATE_OFF.RIP, LOC.NEXT_RIP);
		full.localGet(LOC.ITERS);

		try {
			const bytes = buildX64WasmModuleBytes(full.code, this.memPages, this.isShared);
			const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
			const inst = new WebAssembly.Instance(mod, isUser ? this.userImports : this.kernelImports);
			const fn = inst.exports.run as (maxInstrs: number) => number;
			return {
				key,
				startRip,
				endRip,
				physPage,
				secondPhysPage,
				physStart,
				physEnd: physStart + BigInt(cursor),
				instrCount,
				isSelfLoop,
				isUser,
				usesXmm,
				cacheGen: this.cacheGen,
				targetRip: blockTargetRip,
				fallthroughRip: blockFallthroughRip,
				nextTaken: null,
				nextFallthrough: null,
				fn,
			};
		} catch {
			return null;
		}
	}
}
