// vibeDOS WASM32 Assembly & Hypervisor Acceleration Suite.
// Emits a self-contained, zero-dependency WASM32 module compiled synchronously once
// with optional SIMD128 v128 acceleration and i64 unrolled fallback, operating directly
// on shared guest WebAssembly.Memory (or a persistent internal arena) with zero per-call
// JS heap allocations. Also provides hypervisor runtime optimizers: HltIdleWarper,
// HyperVReferenceTscPage, HyperVApicAssistPage, and DirtyTileTracker.

export interface HypervisorWasmExports {
	repMovsBulk(dst: number, src: number, countBytes: number): void;
	repStosBulk(dst: number, val32: number, countDwords: number): void;
	repFillBytes(dst: number, byteVal: number, countBytes: number): void;
	repScasFind(addr: number, val: number, count: number, elemSize: number): number;
	repCmpsScan(a: number, b: number, count: number, elemSize: number): number;
	scanDirtyTiles(
		currOff: number,
		prevOff: number,
		width: number,
		height: number,
		tileMaskOff: number,
	): number;
	alphaBlendRect32(
		dstOff: number,
		srcOff: number,
		width: number,
		height: number,
		dstStride: number,
		srcStride: number,
	): void;
	alphaBlendRect32Premul(
		dstOff: number,
		srcOff: number,
		width: number,
		height: number,
		dstStride: number,
		srcStride: number,
	): void;
	tlbProbe32(tlbBaseOff: number, vaddr: number, isWrite: number, isUser: number): number;
	crc32cBulk(addr: number, len: number, seed: number): number;
	initCrc32cTable(tableOff: number): void;
}

export const WASM_PAGE_SIZE = 65536;
export const DEFAULT_HYPERVISOR_PAGES = 256; // 16 MiB persistent arena
export const CRC32C_TABLE_BYTES = 4096; // 4 x 256 x u32 slice-by-4 Castagnoli table
export const DIRTY_TILE_SIZE = 64;

// Direct-mapped 4096-entry TLB layout (8 bytes per entry, 32 KiB total)
export const TLB_ENTRIES = 4096;
export const TLB_ENTRY_BYTES = 8;
export const TLB_BYTE_SIZE = TLB_ENTRIES * TLB_ENTRY_BYTES;
export const TLB_FLAG_VALID = 1;
export const TLB_FLAG_WRITE = 2;
export const TLB_FLAG_USER = 4;

// Hyper-V TLFS synthetic MSRs and page layouts
export const HV_X64_MSR_REFERENCE_TSC = 0x40000021;
export const HV_X64_MSR_APIC_ASSIST_PAGE = 0x40000073;
export const HV_PAGE_SIZE = 4096;
export const HV_REF_TSC_SEQ_OFF = 0x00;
export const HV_REF_TSC_RESERVED1_OFF = 0x04;
export const HV_REF_TSC_SCALE_OFF = 0x08;
export const HV_REF_TSC_OFFSET_OFF = 0x10;
export const HV_APIC_ASSIST_NO_EOI_BIT = 1;

const OP = {
	TYPE_I32: 0x7F,
	TYPE_I64: 0x7E,
	TYPE_V128: 0x7B,
	FUNC_TYPE: 0x60,
	BLOCK_VOID: 0x40,
	BLOCK: 0x02,
	LOOP: 0x03,
	IF: 0x04,
	ELSE: 0x05,
	END: 0x0B,
	BR: 0x0C,
	BR_IF: 0x0D,
	RETURN: 0x0F,
	SELECT: 0x1B,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
	GLOBAL_GET: 0x23,
	GLOBAL_SET: 0x24,
	I32_LOAD: 0x28,
	I64_LOAD: 0x29,
	I32_LOAD8_U: 0x2D,
	I32_LOAD16_U: 0x2F,
	I32_STORE: 0x36,
	I64_STORE: 0x37,
	I32_STORE8: 0x3A,
	I32_CONST: 0x41,
	I64_CONST: 0x42,
	I32_EQZ: 0x45,
	I32_EQ: 0x46,
	I32_NE: 0x47,
	I32_LT_S: 0x48,
	I32_LT_U: 0x49,
	I32_GT_S: 0x4A,
	I32_LE_S: 0x4C,
	I32_GE_S: 0x4E,
	I32_GE_U: 0x4F,
	I64_EQZ: 0x50,
	I64_EQ: 0x51,
	I64_NE: 0x52,
	I32_ADD: 0x6A,
	I32_SUB: 0x6B,
	I32_MUL: 0x6C,
	I32_AND: 0x71,
	I32_OR: 0x72,
	I32_XOR: 0x73,
	I32_SHL: 0x74,
	I32_SHR_U: 0x76,
	I64_ADD: 0x7C,
	I64_SUB: 0x7D,
	I64_AND: 0x83,
	I64_OR: 0x84,
	I64_XOR: 0x85,
	I64_SHL: 0x86,
	I64_EXTEND_I32_U: 0xAD,
	PREFIX_MISC: 0xFC,
	MEMORY_COPY: 0x0A,
	MEMORY_FILL: 0x0B,
	PREFIX_SIMD: 0xFD,
	V128_LOAD: 0x00,
	V128_STORE: 0x0B,
	I32X4_SPLAT: 0x11,
	V128_OR: 0x50,
	V128_XOR: 0x51,
	V128_ANY_TRUE: 0x53,
} as const;

function pushU32(out: number[], value: number): void {
	let v = value >>> 0;
	do {
		let b = v & 0x7F;
		v >>>= 7;
		if (v !== 0) b |= 0x80;
		out.push(b);
	} while (v !== 0);
}

function pushS32(out: number[], value: number): void {
	let v = value | 0;
	for (;;) {
		const b = v & 0x7F;
		v >>= 7;
		const done = (v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0);
		out.push(done ? b : b | 0x80);
		if (done) break;
	}
}

function pushS64(out: number[], value: bigint): void {
	let v = BigInt.asIntN(64, value);
	for (;;) {
		const b = Number(v & 0x7Fn);
		v >>= 7n;
		const done = (v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0);
		out.push(done ? b : b | 0x80);
		if (done) break;
	}
}

function pushStr(out: number[], str: string): void {
	pushU32(out, str.length);
	for (let i = 0; i < str.length; i++) {
		out.push(str.charCodeAt(i) & 0x7F);
	}
}

function pushSection(out: number[], id: number, payload: number[]): void {
	out.push(id);
	pushU32(out, payload.length);
	for (let i = 0; i < payload.length; i++) out.push(payload[i]);
}

function encodeFuncBody(
	locals: ReadonlyArray<readonly [number, number]>,
	code: number[],
): number[] {
	const groups = locals.filter(([count]) => count > 0);
	const body: number[] = [];
	pushU32(body, groups.length);
	for (const [count, valType] of groups) {
		pushU32(body, count);
		body.push(valType);
	}
	for (let i = 0; i < code.length; i++) body.push(code[i]);
	body.push(OP.END);
	const wrapped: number[] = [];
	pushU32(wrapped, body.length);
	for (let i = 0; i < body.length; i++) wrapped.push(body[i]);
	return wrapped;
}

function emitI32Const(c: number[], val: number): void {
	c.push(OP.I32_CONST);
	pushS32(c, val);
}

function emitI64Const(c: number[], val: bigint): void {
	c.push(OP.I64_CONST);
	pushS64(c, val);
}

function emitGet(c: number[], idx: number): void {
	c.push(OP.LOCAL_GET);
	pushU32(c, idx);
}

function emitSet(c: number[], idx: number): void {
	c.push(OP.LOCAL_SET);
	pushU32(c, idx);
}

function emitTee(c: number[], idx: number): void {
	c.push(OP.LOCAL_TEE);
	pushU32(c, idx);
}

function emitMemOp(c: number[], opcode: number, align: number, offset: number): void {
	c.push(opcode);
	pushU32(c, align);
	pushU32(c, offset);
}

function emitSimdMemOp(c: number[], simdOp: number, align: number, offset: number): void {
	c.push(OP.PREFIX_SIMD);
	pushU32(c, simdOp);
	pushU32(c, align);
	pushU32(c, offset);
}

function emitSimdOp(c: number[], simdOp: number): void {
	c.push(OP.PREFIX_SIMD);
	pushU32(c, simdOp);
}

function emitMemCopy(c: number[]): void {
	c.push(OP.PREFIX_MISC, OP.MEMORY_COPY, 0x00, 0x00);
}

function emitMemFill(c: number[]): void {
	c.push(OP.PREFIX_MISC, OP.MEMORY_FILL, 0x00);
}

let cachedSimdSupport: boolean | undefined;

// Probe WASM32 SIMD128 support with a minimal 32-byte module so unsupported runtimes
// automatically fall back to the i64 unrolled kernels without throwing.
export function detectWasmSimd128(): boolean {
	if (cachedSimdSupport !== undefined) return cachedSimdSupport;
	if (typeof WebAssembly === 'undefined' || typeof WebAssembly.validate !== 'function') {
		cachedSimdSupport = false;
		return false;
	}
	const probe = new Uint8Array([
		0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00,
		0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7B,
		0x03, 0x02, 0x01, 0x00,
		0x0A, 0x16, 0x01, 0x14, 0x00,
		0xFD, 0x0C,
		0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
		0x0B,
	]);
	try {
		cachedSimdSupport = WebAssembly.validate(probe);
	} catch {
		cachedSimdSupport = false;
	}
	return cachedSimdSupport;
}

// Kernel 0: repMovsBulk(dst, src, countBytes)
// Delegates to WASM32 bulk-memory memory.copy for overlap-safe native memcpy/memmove speed.
function buildRepMovsBulkBody(): number[] {
	// Params: 0=dst, 1=src, 2=countBytes
	const c: number[] = [];
	emitGet(c, 2);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);
	emitGet(c, 0);
	emitGet(c, 1);
	emitGet(c, 2);
	emitMemCopy(c);
	return encodeFuncBody([], c);
}

// Kernel 1: repStosBulk(dst, val32, countDwords)
// Uses memory.fill when all 4 bytes of val32 match, otherwise 4x unrolled v128.store
// (when SIMD128 is enabled) or 4x unrolled i64.store.
function buildRepStosBulkBody(useSimd: boolean): number[] {
	// Params: 0=dst, 1=val32, 2=countDwords
	// i32 locals: 3=end, 4=byteVal
	// i64 locals: 5=val64
	// v128 locals (if useSimd): 6=val128
	const c: number[] = [];

	// if (countDwords <= 0) return;
	emitGet(c, 2);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	// Fast path: if (val32 === (val32 & 0xFF) * 0x01010101), use memory.fill
	emitGet(c, 1);
	emitI32Const(c, 0xFF);
	c.push(OP.I32_AND);
	emitTee(c, 4);
	emitI32Const(c, 0x01010101);
	c.push(OP.I32_MUL);
	emitGet(c, 1);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 4);
	emitGet(c, 2);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL);
	emitMemFill(c);
	c.push(OP.RETURN, OP.END);

	if (useSimd) {
		// val128 = i32x4.splat(val32)
		emitGet(c, 1);
		emitSimdOp(c, OP.I32X4_SPLAT);
		emitSet(c, 6);

		// 4x unrolled v128.store (64 bytes = 16 dwords per iter)
		emitGet(c, 2);
		emitI32Const(c, 16);
		c.push(OP.I32_GE_U, OP.IF, OP.BLOCK_VOID);
		emitGet(c, 0);
		emitGet(c, 2);
		emitI32Const(c, ~15);
		c.push(OP.I32_AND);
		emitI32Const(c, 2);
		c.push(OP.I32_SHL, OP.I32_ADD);
		emitSet(c, 3);

		c.push(OP.LOOP, OP.BLOCK_VOID);
		for (let off = 0; off < 64; off += 16) {
			emitGet(c, 0);
			emitGet(c, 6);
			emitSimdMemOp(c, OP.V128_STORE, 2, off);
		}
		emitGet(c, 0);
		emitI32Const(c, 64);
		c.push(OP.I32_ADD);
		emitTee(c, 0);
		emitGet(c, 3);
		c.push(OP.I32_LT_U, OP.BR_IF, 0x00, OP.END);

		emitGet(c, 2);
		emitI32Const(c, 15);
		c.push(OP.I32_AND);
		emitSet(c, 2);
		c.push(OP.END);

		// 1x v128.store loop (4 dwords per iter)
		emitGet(c, 2);
		emitI32Const(c, 4);
		c.push(OP.I32_GE_U, OP.IF, OP.BLOCK_VOID);
		c.push(OP.LOOP, OP.BLOCK_VOID);
		emitGet(c, 0);
		emitGet(c, 6);
		emitSimdMemOp(c, OP.V128_STORE, 2, 0);
		emitGet(c, 0);
		emitI32Const(c, 16);
		c.push(OP.I32_ADD);
		emitSet(c, 0);
		emitGet(c, 2);
		emitI32Const(c, 4);
		c.push(OP.I32_SUB);
		emitTee(c, 2);
		emitI32Const(c, 4);
		c.push(OP.I32_GE_U, OP.BR_IF, 0x00, OP.END, OP.END);
	}

	// val64 = extend_u(val32) | (extend_u(val32) << 32)
	emitGet(c, 1);
	c.push(OP.I64_EXTEND_I32_U);
	emitTee(c, 5);
	emitGet(c, 5);
	emitI64Const(c, 32n);
	c.push(OP.I64_SHL, OP.I64_OR);
	emitSet(c, 5);

	if (!useSimd) {
		// 4x unrolled i64.store (32 bytes = 8 dwords per iter)
		emitGet(c, 2);
		emitI32Const(c, 8);
		c.push(OP.I32_GE_U, OP.IF, OP.BLOCK_VOID);
		emitGet(c, 0);
		emitGet(c, 2);
		emitI32Const(c, ~7);
		c.push(OP.I32_AND);
		emitI32Const(c, 2);
		c.push(OP.I32_SHL, OP.I32_ADD);
		emitSet(c, 3);

		c.push(OP.LOOP, OP.BLOCK_VOID);
		for (let off = 0; off < 32; off += 8) {
			emitGet(c, 0);
			emitGet(c, 5);
			emitMemOp(c, OP.I64_STORE, 2, off);
		}
		emitGet(c, 0);
		emitI32Const(c, 32);
		c.push(OP.I32_ADD);
		emitTee(c, 0);
		emitGet(c, 3);
		c.push(OP.I32_LT_U, OP.BR_IF, 0x00, OP.END);

		emitGet(c, 2);
		emitI32Const(c, 7);
		c.push(OP.I32_AND);
		emitSet(c, 2);
		c.push(OP.END);
	}

	// Remaining i64.store (2 dwords per iter)
	emitGet(c, 2);
	emitI32Const(c, 2);
	c.push(OP.I32_GE_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 5);
	emitMemOp(c, OP.I64_STORE, 2, 0);
	emitGet(c, 0);
	emitI32Const(c, 8);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 2);
	emitI32Const(c, 2);
	c.push(OP.I32_SUB);
	emitTee(c, 2);
	emitI32Const(c, 2);
	c.push(OP.I32_GE_U, OP.BR_IF, 0x00, OP.END, OP.END);

	// Tail single dword
	emitGet(c, 2);
	c.push(OP.IF, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 1);
	emitMemOp(c, OP.I32_STORE, 2, 0);
	c.push(OP.END);

	const locals: Array<readonly [number, number]> = [
		[2, OP.TYPE_I32],
		[1, OP.TYPE_I64],
	];
	if (useSimd) locals.push([1, OP.TYPE_V128]);
	return encodeFuncBody(locals, c);
}

// Kernel 2: repFillBytes(dst, byteVal, countBytes)
// Direct WASM32 memory.fill wrapper for REP STOSB.
function buildRepFillBytesBody(): number[] {
	// Params: 0=dst, 1=byteVal, 2=countBytes
	const c: number[] = [];
	emitGet(c, 2);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);
	emitGet(c, 0);
	emitGet(c, 1);
	emitGet(c, 2);
	emitMemFill(c);
	return encodeFuncBody([], c);
}

// Kernel 3: repScasFind(addr, val, count, elemSize) -> index or -1
// Scans count elements of size 1, 2, or 4 bytes for the first match of val.
// Uses 64-bit SWAR haszero for byte scans and 4x unrolled loops for word/dword scans.
function buildRepScasFindBody(): number[] {
	// Params: 0=addr, 1=val, 2=count, 3=elemSize
	// i32 locals: 4=idx, 5=limit
	// i64 locals: 6=splat64, 7=x64
	const c: number[] = [];

	// if (count <= 0) return -1;
	emitGet(c, 2);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, -1);
	c.push(OP.RETURN, OP.END);

	// Branch 1: elemSize === 1 (SWAR i64 8 bytes/iter + byte tail)
	emitGet(c, 3);
	emitI32Const(c, 1);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);

	// val &= 0xFF
	emitGet(c, 1);
	emitI32Const(c, 0xFF);
	c.push(OP.I32_AND);
	emitSet(c, 1);

	// splat64 = extend_u(val * 0x01010101) | (extend_u(val * 0x01010101) << 32)
	emitGet(c, 1);
	emitI32Const(c, 0x01010101);
	c.push(OP.I32_MUL, OP.I64_EXTEND_I32_U);
	emitTee(c, 6);
	emitGet(c, 6);
	emitI64Const(c, 32n);
	c.push(OP.I64_SHL, OP.I64_OR);
	emitSet(c, 6);

	emitI32Const(c, 0);
	emitSet(c, 4); // idx = 0

	// SWAR loop while idx + 8 <= count
	emitGet(c, 2);
	emitI32Const(c, 8);
	c.push(OP.I32_SUB);
	emitTee(c, 5); // limit = count - 8
	emitI32Const(c, 0);
	c.push(OP.I32_GE_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.BLOCK, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	// x64 = i64.load(addr + idx) ^ splat64
	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_ADD);
	emitMemOp(c, OP.I64_LOAD, 0, 0);
	emitGet(c, 6);
	c.push(OP.I64_XOR);
	emitTee(c, 7);
	// haszero(x64) = (x64 - 0x0101010101010101) & ~x64 & 0x8080808080808080
	emitI64Const(c, 0x0101010101010101n);
	c.push(OP.I64_SUB);
	emitGet(c, 7);
	emitI64Const(c, -1n);
	c.push(OP.I64_XOR, OP.I64_AND);
	emitI64Const(c, 0x8080808080808080n);
	c.push(OP.I64_AND);
	emitI64Const(c, 0n);
	c.push(OP.I64_NE, OP.BR_IF, 0x01); // break out of block to scalar tail

	emitGet(c, 4);
	emitI32Const(c, 8);
	c.push(OP.I32_ADD);
	emitTee(c, 4);
	emitGet(c, 5);
	c.push(OP.I32_LE_S, OP.BR_IF, 0x00, OP.END, OP.END, OP.END);

	// Scalar byte tail from idx to count
	emitGet(c, 4);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD8_U, 0, 0);
	emitGet(c, 1);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 4);
	c.push(OP.RETURN, OP.END);
	emitGet(c, 4);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 4);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END, OP.END);

	emitI32Const(c, -1);
	c.push(OP.RETURN, OP.END);

	// Branch 2: elemSize === 2 (4x unrolled i32.load16_u + tail)
	emitGet(c, 3);
	emitI32Const(c, 2);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);

	emitGet(c, 1);
	emitI32Const(c, 0xFFFF);
	c.push(OP.I32_AND);
	emitSet(c, 1);
	emitI32Const(c, 0);
	emitSet(c, 4);

	emitGet(c, 2);
	emitI32Const(c, 4);
	c.push(OP.I32_SUB);
	emitTee(c, 5);
	emitI32Const(c, 0);
	c.push(OP.I32_GE_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	for (let k = 0; k < 4; k++) {
		emitGet(c, 0);
		emitGet(c, 4);
		emitI32Const(c, 1);
		c.push(OP.I32_SHL, OP.I32_ADD);
		emitMemOp(c, OP.I32_LOAD16_U, 1, k * 2);
		emitGet(c, 1);
		c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
		emitGet(c, 4);
		if (k > 0) {
			emitI32Const(c, k);
			c.push(OP.I32_ADD);
		}
		c.push(OP.RETURN, OP.END);
	}
	emitGet(c, 4);
	emitI32Const(c, 4);
	c.push(OP.I32_ADD);
	emitTee(c, 4);
	emitGet(c, 5);
	c.push(OP.I32_LE_S, OP.BR_IF, 0x00, OP.END, OP.END);

	emitGet(c, 4);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 4);
	emitI32Const(c, 1);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD16_U, 1, 0);
	emitGet(c, 1);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 4);
	c.push(OP.RETURN, OP.END);
	emitGet(c, 4);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 4);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END, OP.END);

	emitI32Const(c, -1);
	c.push(OP.RETURN, OP.END);

	// Branch 3: elemSize === 4 (4x unrolled i32.load + tail)
	emitGet(c, 3);
	emitI32Const(c, 4);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);

	emitI32Const(c, 0);
	emitSet(c, 4);

	emitGet(c, 2);
	emitI32Const(c, 4);
	c.push(OP.I32_SUB);
	emitTee(c, 5);
	emitI32Const(c, 0);
	c.push(OP.I32_GE_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	for (let k = 0; k < 4; k++) {
		emitGet(c, 0);
		emitGet(c, 4);
		emitI32Const(c, 2);
		c.push(OP.I32_SHL, OP.I32_ADD);
		emitMemOp(c, OP.I32_LOAD, 2, k * 4);
		emitGet(c, 1);
		c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
		emitGet(c, 4);
		if (k > 0) {
			emitI32Const(c, k);
			c.push(OP.I32_ADD);
		}
		c.push(OP.RETURN, OP.END);
	}
	emitGet(c, 4);
	emitI32Const(c, 4);
	c.push(OP.I32_ADD);
	emitTee(c, 4);
	emitGet(c, 5);
	c.push(OP.I32_LE_S, OP.BR_IF, 0x00, OP.END, OP.END);

	emitGet(c, 4);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 4);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitGet(c, 1);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 4);
	c.push(OP.RETURN, OP.END);
	emitGet(c, 4);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 4);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END, OP.END);

	emitI32Const(c, -1);
	c.push(OP.RETURN, OP.END);

	// Unsupported elemSize
	emitI32Const(c, -1);
	return encodeFuncBody(
		[
			[2, OP.TYPE_I32],
			[2, OP.TYPE_I64],
		],
		c,
	);
}

// Kernel 4: repCmpsScan(a, b, count, elemSize) -> first mismatching element index or -1
// Fast-skips matching 32-byte and 8-byte blocks via i64.load, then locates exact element.
function buildRepCmpsScanBody(): number[] {
	// Params: 0=a, 1=b, 2=count, 3=elemSize
	// i32 locals: 4=byteIdx, 5=totalBytes, 6=limit, 7=elemIdx, 8=shift
	const c: number[] = [];

	// if (count <= 0) return -1;
	emitGet(c, 2);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, -1);
	c.push(OP.RETURN, OP.END);

	// Compute shift (0 for 1, 1 for 2, 2 for 4)
	emitGet(c, 3);
	emitI32Const(c, 1);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, 0);
	emitSet(c, 8);
	c.push(OP.ELSE);
	emitGet(c, 3);
	emitI32Const(c, 2);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, 1);
	emitSet(c, 8);
	c.push(OP.ELSE);
	emitGet(c, 3);
	emitI32Const(c, 4);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, 2);
	emitSet(c, 8);
	c.push(OP.ELSE);
	emitI32Const(c, -1);
	c.push(OP.RETURN, OP.END, OP.END, OP.END);

	// totalBytes = count << shift
	emitGet(c, 2);
	emitGet(c, 8);
	c.push(OP.I32_SHL);
	emitSet(c, 5);
	emitI32Const(c, 0);
	emitSet(c, 4); // byteIdx = 0

	// 4x unrolled i64 fast-skip (32 bytes/iter)
	emitGet(c, 5);
	emitI32Const(c, 32);
	c.push(OP.I32_SUB);
	emitTee(c, 6);
	emitI32Const(c, 0);
	c.push(OP.I32_GE_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.BLOCK, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	for (let off = 0; off < 32; off += 8) {
		emitGet(c, 0);
		emitGet(c, 4);
		c.push(OP.I32_ADD);
		emitMemOp(c, OP.I64_LOAD, 0, off);
		emitGet(c, 1);
		emitGet(c, 4);
		c.push(OP.I32_ADD);
		emitMemOp(c, OP.I64_LOAD, 0, off);
		c.push(OP.I64_NE, OP.IF, OP.BLOCK_VOID);
		if (off > 0) {
			emitGet(c, 4);
			emitI32Const(c, off);
			c.push(OP.I32_ADD);
			emitSet(c, 4);
		}
		c.push(OP.BR, 0x02, OP.END);
	}
	emitGet(c, 4);
	emitI32Const(c, 32);
	c.push(OP.I32_ADD);
	emitTee(c, 4);
	emitGet(c, 6);
	c.push(OP.I32_LE_S, OP.BR_IF, 0x00, OP.END, OP.END, OP.END);

	// 1x i64 fast-skip (8 bytes/iter)
	emitGet(c, 5);
	emitI32Const(c, 8);
	c.push(OP.I32_SUB);
	emitTee(c, 6);
	emitGet(c, 4);
	c.push(OP.I32_GE_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.BLOCK, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_ADD);
	emitMemOp(c, OP.I64_LOAD, 0, 0);
	emitGet(c, 1);
	emitGet(c, 4);
	c.push(OP.I32_ADD);
	emitMemOp(c, OP.I64_LOAD, 0, 0);
	c.push(OP.I64_NE, OP.BR_IF, 0x01);
	emitGet(c, 4);
	emitI32Const(c, 8);
	c.push(OP.I32_ADD);
	emitTee(c, 4);
	emitGet(c, 6);
	c.push(OP.I32_LE_S, OP.BR_IF, 0x00, OP.END, OP.END, OP.END);

	// Exact element tail starting at elemIdx = byteIdx >>> shift
	emitGet(c, 4);
	emitGet(c, 8);
	c.push(OP.I32_SHR_U);
	emitTee(c, 7);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.IF, OP.BLOCK_VOID);

	// elemSize === 1
	emitGet(c, 3);
	emitI32Const(c, 1);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 7);
	c.push(OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD8_U, 0, 0);
	emitGet(c, 1);
	emitGet(c, 7);
	c.push(OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD8_U, 0, 0);
	c.push(OP.I32_NE, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 7);
	c.push(OP.RETURN, OP.END);
	emitGet(c, 7);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 7);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END);
	emitI32Const(c, -1);
	c.push(OP.RETURN, OP.END);

	// elemSize === 2
	emitGet(c, 3);
	emitI32Const(c, 2);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 7);
	emitI32Const(c, 1);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD16_U, 1, 0);
	emitGet(c, 1);
	emitGet(c, 7);
	emitI32Const(c, 1);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD16_U, 1, 0);
	c.push(OP.I32_NE, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 7);
	c.push(OP.RETURN, OP.END);
	emitGet(c, 7);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 7);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END);
	emitI32Const(c, -1);
	c.push(OP.RETURN, OP.END);

	// elemSize === 4
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitGet(c, 7);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitGet(c, 1);
	emitGet(c, 7);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	c.push(OP.I32_NE, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 7);
	c.push(OP.RETURN, OP.END);
	emitGet(c, 7);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 7);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END);
	c.push(OP.END);

	emitI32Const(c, -1);
	return encodeFuncBody([[5, OP.TYPE_I32]], c);
}

// Kernel 5: scanDirtyTiles(currOff, prevOff, width, height, tileMaskOff) -> dirtyTileCount
// Compares currOff vs prevOff in 64x64 pixel tiles, writes 1 bit per dirty tile into
// tileMaskOff, and updates prevOff for changed rows while avoiding writes on clean rows.
function buildScanDirtyTilesBody(useSimd: boolean): number[] {
	// Params: 0=currOff, 1=prevOff, 2=width, 3=height, 4=tileMaskOff
	// i32 locals:
	//   5=tilesX, 6=tilesY, 7=tx, 8=ty, 9=tileIdx, 10=dirtyCount,
	//   11=tileWBytes, 12=tileH, 13=ry, 14=rowStride, 15=cRow, 16=pRow,
	//   17=cPtr, 18=pPtr, 19=rem, 20=tileDirty, 21=rowDirty, 22=maskByteAddr
	// i64 locals: 23=acc64
	// v128 locals (if useSimd): 24=accV
	const c: number[] = [];

	// if (width <= 0 || height <= 0) return 0;
	emitGet(c, 2);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, 0);
	c.push(OP.RETURN, OP.END);
	emitGet(c, 3);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, 0);
	c.push(OP.RETURN, OP.END);

	// tilesX = (width + 63) >>> 6; tilesY = (height + 63) >>> 6
	emitGet(c, 2);
	emitI32Const(c, 63);
	c.push(OP.I32_ADD);
	emitI32Const(c, 6);
	c.push(OP.I32_SHR_U);
	emitSet(c, 5);

	emitGet(c, 3);
	emitI32Const(c, 63);
	c.push(OP.I32_ADD);
	emitI32Const(c, 6);
	c.push(OP.I32_SHR_U);
	emitSet(c, 6);

	// Clear tile mask bytes: ((tilesX * tilesY) + 7) >>> 3
	emitGet(c, 4);
	emitI32Const(c, 0);
	emitGet(c, 5);
	emitGet(c, 6);
	c.push(OP.I32_MUL);
	emitI32Const(c, 7);
	c.push(OP.I32_ADD);
	emitI32Const(c, 3);
	c.push(OP.I32_SHR_U);
	emitMemFill(c);

	// rowStride = width << 2
	emitGet(c, 2);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL);
	emitSet(c, 14);

	emitI32Const(c, 0);
	emitSet(c, 10); // dirtyCount = 0
	emitI32Const(c, 0);
	emitSet(c, 9); // tileIdx = 0
	emitI32Const(c, 0);
	emitSet(c, 8); // ty = 0

	// Outer loop: ty = 0 .. tilesY - 1
	c.push(OP.LOOP, OP.BLOCK_VOID);

	// tileH = min(64, height - (ty << 6))
	emitGet(c, 3);
	emitGet(c, 8);
	emitI32Const(c, 6);
	c.push(OP.I32_SHL, OP.I32_SUB);
	emitTee(c, 12);
	emitI32Const(c, 64);
	c.push(OP.I32_GT_S, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, 64);
	emitSet(c, 12);
	c.push(OP.END);

	emitI32Const(c, 0);
	emitSet(c, 7); // tx = 0

	// Inner tile loop: tx = 0 .. tilesX - 1
	c.push(OP.LOOP, OP.BLOCK_VOID);

	// tileWBytes = min(64, width - (tx << 6)) << 2
	emitGet(c, 2);
	emitGet(c, 7);
	emitI32Const(c, 6);
	c.push(OP.I32_SHL, OP.I32_SUB);
	emitTee(c, 11);
	emitI32Const(c, 64);
	c.push(OP.I32_GT_S, OP.IF, OP.BLOCK_VOID);
	emitI32Const(c, 64);
	emitSet(c, 11);
	c.push(OP.END);
	emitGet(c, 11);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL);
	emitSet(c, 11);

	// Base row offset for this tile: ((ty << 6) * rowStride) + (tx << 8)
	emitGet(c, 8);
	emitI32Const(c, 6);
	c.push(OP.I32_SHL);
	emitGet(c, 14);
	c.push(OP.I32_MUL);
	emitGet(c, 7);
	emitI32Const(c, 8);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitTee(c, 15); // temp base offset
	emitGet(c, 0);
	c.push(OP.I32_ADD);
	emitSet(c, 15); // cRow = currOff + base

	emitGet(c, 15);
	emitGet(c, 0);
	c.push(OP.I32_SUB);
	emitGet(c, 1);
	c.push(OP.I32_ADD);
	emitSet(c, 16); // pRow = prevOff + base

	emitI32Const(c, 0);
	emitSet(c, 20); // tileDirty = 0
	emitI32Const(c, 0);
	emitSet(c, 13); // ry = 0

	// Row loop: ry = 0 .. tileH - 1
	c.push(OP.LOOP, OP.BLOCK_VOID);

	emitGet(c, 15);
	emitSet(c, 17); // cPtr = cRow
	emitGet(c, 16);
	emitSet(c, 18); // pPtr = pRow
	emitGet(c, 11);
	emitSet(c, 19); // rem = tileWBytes
	emitI32Const(c, 0);
	emitSet(c, 21); // rowDirty = 0

	if (useSimd) {
		// 4x unrolled v128 diff (64 bytes = 16 pixels per iter)
		emitGet(c, 19);
		emitI32Const(c, 64);
		c.push(OP.I32_GE_U, OP.IF, OP.BLOCK_VOID);
		emitI32Const(c, 0);
		emitSimdOp(c, OP.I32X4_SPLAT);
		emitSet(c, 24); // accV = 0

		c.push(OP.LOOP, OP.BLOCK_VOID);
		for (let off = 0; off < 64; off += 16) {
			emitGet(c, 24);
			emitGet(c, 17);
			emitSimdMemOp(c, OP.V128_LOAD, 2, off);
			emitGet(c, 18);
			emitSimdMemOp(c, OP.V128_LOAD, 2, off);
			emitSimdOp(c, OP.V128_XOR);
			emitSimdOp(c, OP.V128_OR);
			emitSet(c, 24);
		}
		emitGet(c, 17);
		emitI32Const(c, 64);
		c.push(OP.I32_ADD);
		emitSet(c, 17);
		emitGet(c, 18);
		emitI32Const(c, 64);
		c.push(OP.I32_ADD);
		emitSet(c, 18);
		emitGet(c, 19);
		emitI32Const(c, 64);
		c.push(OP.I32_SUB);
		emitTee(c, 19);
		emitI32Const(c, 64);
		c.push(OP.I32_GE_U, OP.BR_IF, 0x00, OP.END);

		emitGet(c, 24);
		emitSimdOp(c, OP.V128_ANY_TRUE);
		emitSet(c, 21);
		c.push(OP.END);
	}

	// Remaining bytes via i64 (4x unrolled when !useSimd, then 8-byte chunks, then 4-byte tail)
	emitI64Const(c, 0n);
	emitSet(c, 23); // acc64 = 0

	if (!useSimd) {
		emitGet(c, 19);
		emitI32Const(c, 32);
		c.push(OP.I32_GE_U, OP.IF, OP.BLOCK_VOID);
		c.push(OP.LOOP, OP.BLOCK_VOID);
		for (let off = 0; off < 32; off += 8) {
			emitGet(c, 23);
			emitGet(c, 17);
			emitMemOp(c, OP.I64_LOAD, 2, off);
			emitGet(c, 18);
			emitMemOp(c, OP.I64_LOAD, 2, off);
			c.push(OP.I64_XOR, OP.I64_OR);
			emitSet(c, 23);
		}
		emitGet(c, 17);
		emitI32Const(c, 32);
		c.push(OP.I32_ADD);
		emitSet(c, 17);
		emitGet(c, 18);
		emitI32Const(c, 32);
		c.push(OP.I32_ADD);
		emitSet(c, 18);
		emitGet(c, 19);
		emitI32Const(c, 32);
		c.push(OP.I32_SUB);
		emitTee(c, 19);
		emitI32Const(c, 32);
		c.push(OP.I32_GE_U, OP.BR_IF, 0x00, OP.END, OP.END);
	}

	emitGet(c, 19);
	emitI32Const(c, 8);
	c.push(OP.I32_GE_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 23);
	emitGet(c, 17);
	emitMemOp(c, OP.I64_LOAD, 2, 0);
	emitGet(c, 18);
	emitMemOp(c, OP.I64_LOAD, 2, 0);
	c.push(OP.I64_XOR, OP.I64_OR);
	emitSet(c, 23);
	emitGet(c, 17);
	emitI32Const(c, 8);
	c.push(OP.I32_ADD);
	emitSet(c, 17);
	emitGet(c, 18);
	emitI32Const(c, 8);
	c.push(OP.I32_ADD);
	emitSet(c, 18);
	emitGet(c, 19);
	emitI32Const(c, 8);
	c.push(OP.I32_SUB);
	emitTee(c, 19);
	emitI32Const(c, 8);
	c.push(OP.I32_GE_U, OP.BR_IF, 0x00, OP.END, OP.END);

	// Optional final 4-byte pixel on odd-width right edge
	emitGet(c, 19);
	emitI32Const(c, 4);
	c.push(OP.I32_GE_U, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 21);
	emitGet(c, 17);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitGet(c, 18);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	c.push(OP.I32_XOR, OP.I32_OR);
	emitSet(c, 21);
	c.push(OP.END);

	// If rowDirty !== 0 || acc64 !== 0, copy changed row into prevOff and mark tileDirty = 1
	emitGet(c, 21);
	emitGet(c, 23);
	emitI64Const(c, 0n);
	c.push(OP.I64_NE, OP.I32_OR, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 16);
	emitGet(c, 15);
	emitGet(c, 11);
	emitMemCopy(c);
	emitI32Const(c, 1);
	emitSet(c, 20);
	c.push(OP.END);

	// Advance to next row within tile
	emitGet(c, 15);
	emitGet(c, 14);
	c.push(OP.I32_ADD);
	emitSet(c, 15);
	emitGet(c, 16);
	emitGet(c, 14);
	c.push(OP.I32_ADD);
	emitSet(c, 16);

	emitGet(c, 13);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 13);
	emitGet(c, 12);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END); // end row loop

	// If tileDirty !== 0, set bit (tileIdx & 7) in tileMaskOff + (tileIdx >>> 3)
	emitGet(c, 20);
	c.push(OP.IF, OP.BLOCK_VOID);
	emitGet(c, 4);
	emitGet(c, 9);
	emitI32Const(c, 3);
	c.push(OP.I32_SHR_U, OP.I32_ADD);
	emitTee(c, 22);
	emitGet(c, 22);
	emitMemOp(c, OP.I32_LOAD8_U, 0, 0);
	emitI32Const(c, 1);
	emitGet(c, 9);
	emitI32Const(c, 7);
	c.push(OP.I32_AND, OP.I32_SHL, OP.I32_OR);
	emitMemOp(c, OP.I32_STORE8, 0, 0);

	emitGet(c, 10);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitSet(c, 10);
	c.push(OP.END);

	// tileIdx++; tx++
	emitGet(c, 9);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitSet(c, 9);
	emitGet(c, 7);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 7);
	emitGet(c, 5);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END); // end tx loop

	// ty++
	emitGet(c, 8);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 8);
	emitGet(c, 6);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END); // end ty loop

	emitGet(c, 10);
	const locals: Array<readonly [number, number]> = [
		[18, OP.TYPE_I32],
		[1, OP.TYPE_I64],
	];
	if (useSimd) locals.push([1, OP.TYPE_V128]);
	return encodeFuncBody(locals, c);
}

// Kernel 6 & 7: alphaBlendRect32 / alphaBlendRect32Premul
// Porter-Duff src-over 32bpp RGBA compositor using packed R+B SWAR arithmetic.
function buildAlphaBlendRect32Body(premultiplied: boolean): number[] {
	// Params: 0=dstOff, 1=srcOff, 2=width, 3=height, 4=dstStride, 5=srcStride
	// i32 locals:
	//   6=y, 7=x, 8=dPtr, 9=sPtr, 10=srcPx, 11=dstPx, 12=sa, 13=invA,
	//   14=rb, 15=g, 16=a
	const c: number[] = [];

	// if (width <= 0 || height <= 0) return;
	emitGet(c, 2);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);
	emitGet(c, 3);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	emitI32Const(c, 0);
	emitSet(c, 6); // y = 0

	// Outer row loop
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 0);
	emitSet(c, 8); // dPtr = dstOff
	emitGet(c, 1);
	emitSet(c, 9); // sPtr = srcOff
	emitI32Const(c, 0);
	emitSet(c, 7); // x = 0

	// Inner pixel loop
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 9);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitTee(c, 10); // srcPx
	emitI32Const(c, 24);
	c.push(OP.I32_SHR_U);
	emitTee(c, 12); // sa

	// Skip fully transparent pixels (sa === 0)
	c.push(OP.IF, OP.BLOCK_VOID);

	// Fast path: opaque pixel (sa === 255)
	emitGet(c, 12);
	emitI32Const(c, 255);
	c.push(OP.I32_EQ, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 8);
	emitGet(c, 10);
	emitMemOp(c, OP.I32_STORE, 2, 0);
	c.push(OP.ELSE);

	// General src-over blend (0 < sa < 255)
	emitGet(c, 8);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitSet(c, 11); // dstPx

	emitI32Const(c, 255);
	emitGet(c, 12);
	c.push(OP.I32_SUB);
	emitSet(c, 13); // invA = 255 - sa

	if (!premultiplied) {
		// Straight-alpha: rb = (srcRB * sa + dstRB * invA + 0x00800080)
		emitGet(c, 10);
		emitI32Const(c, 0x00FF00FF);
		c.push(OP.I32_AND);
		emitGet(c, 12);
		c.push(OP.I32_MUL);
		emitGet(c, 11);
		emitI32Const(c, 0x00FF00FF);
		c.push(OP.I32_AND);
		emitGet(c, 13);
		c.push(OP.I32_MUL, OP.I32_ADD);
		emitI32Const(c, 0x00800080);
		c.push(OP.I32_ADD);
		emitTee(c, 14);
		emitGet(c, 14);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 0x00FF00FF);
		c.push(OP.I32_AND, OP.I32_ADD);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 0x00FF00FF);
		c.push(OP.I32_AND);
		emitSet(c, 14);

		// Green channel: g = (sg * sa + dg * invA + 128)
		emitGet(c, 10);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitGet(c, 12);
		c.push(OP.I32_MUL);
		emitGet(c, 11);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitGet(c, 13);
		c.push(OP.I32_MUL, OP.I32_ADD);
		emitI32Const(c, 128);
		c.push(OP.I32_ADD);
		emitTee(c, 15);
		emitGet(c, 15);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U, OP.I32_ADD);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 8);
		c.push(OP.I32_SHL);
		emitSet(c, 15);
	} else {
		// Pre-multiplied src-over: outC = min(255, sc + round(dc * invA / 255))
		// Red
		emitGet(c, 10);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitGet(c, 11);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitGet(c, 13);
		c.push(OP.I32_MUL);
		emitI32Const(c, 128);
		c.push(OP.I32_ADD);
		emitTee(c, 14);
		emitGet(c, 14);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U, OP.I32_ADD);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U, OP.I32_ADD);
		emitTee(c, 14);
		emitI32Const(c, 255);
		emitGet(c, 14);
		emitI32Const(c, 255);
		c.push(OP.I32_LT_U, OP.SELECT);
		emitSet(c, 14);

		// Blue (packed into local 14 at bits 16..23)
		emitGet(c, 10);
		emitI32Const(c, 16);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitGet(c, 11);
		emitI32Const(c, 16);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitGet(c, 13);
		c.push(OP.I32_MUL);
		emitI32Const(c, 128);
		c.push(OP.I32_ADD);
		emitTee(c, 15);
		emitGet(c, 15);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U, OP.I32_ADD);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U, OP.I32_ADD);
		emitTee(c, 15);
		emitI32Const(c, 255);
		emitGet(c, 15);
		emitI32Const(c, 255);
		c.push(OP.I32_LT_U, OP.SELECT);
		emitI32Const(c, 16);
		c.push(OP.I32_SHL);
		emitGet(c, 14);
		c.push(OP.I32_OR);
		emitSet(c, 14);

		// Green
		emitGet(c, 10);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitGet(c, 11);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitGet(c, 13);
		c.push(OP.I32_MUL);
		emitI32Const(c, 128);
		c.push(OP.I32_ADD);
		emitTee(c, 15);
		emitGet(c, 15);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U, OP.I32_ADD);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U, OP.I32_ADD);
		emitTee(c, 15);
		emitI32Const(c, 255);
		emitGet(c, 15);
		emitI32Const(c, 255);
		c.push(OP.I32_LT_U, OP.SELECT);
		emitI32Const(c, 8);
		c.push(OP.I32_SHL);
		emitSet(c, 15);
	}

	// Output alpha: outA = sa + round(da * invA / 255)
	emitGet(c, 11);
	emitI32Const(c, 24);
	c.push(OP.I32_SHR_U);
	emitGet(c, 13);
	c.push(OP.I32_MUL);
	emitI32Const(c, 128);
	c.push(OP.I32_ADD);
	emitTee(c, 16);
	emitGet(c, 16);
	emitI32Const(c, 8);
	c.push(OP.I32_SHR_U, OP.I32_ADD);
	emitI32Const(c, 8);
	c.push(OP.I32_SHR_U);
	emitGet(c, 12);
	c.push(OP.I32_ADD);
	emitI32Const(c, 24);
	c.push(OP.I32_SHL);
	emitSet(c, 16);

	// Store blended pixel
	emitGet(c, 8);
	emitGet(c, 14);
	emitGet(c, 15);
	c.push(OP.I32_OR);
	emitGet(c, 16);
	c.push(OP.I32_OR);
	emitMemOp(c, OP.I32_STORE, 2, 0);

	c.push(OP.END, OP.END); // end opaque else, end sa != 0 if

	emitGet(c, 8);
	emitI32Const(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 8);
	emitGet(c, 9);
	emitI32Const(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 9);
	emitGet(c, 7);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 7);
	emitGet(c, 2);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END); // end x loop

	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitGet(c, 5);
	c.push(OP.I32_ADD);
	emitSet(c, 1);
	emitGet(c, 6);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 6);
	emitGet(c, 3);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END); // end y loop

	return encodeFuncBody([[11, OP.TYPE_I32]], c);
}

// Kernel 8: tlbProbe32(tlbBaseOff, vaddr, isWrite, isUser) -> paddr or -1
// Branchless direct-mapped 4096-entry TLB lookup (8 bytes/entry: [vpn|flags, physPageBase]).
function buildTlbProbe32Body(): number[] {
	// Params: 0=tlbBaseOff, 1=vaddr, 2=isWrite, 3=isUser
	// i32 locals: 4=entryAddr, 5=tagWord, 6=reqFlags
	const c: number[] = [];

	// entryAddr = tlbBaseOff + (((vaddr >>> 12) & 0xFFF) << 3)
	emitGet(c, 0);
	emitGet(c, 1);
	emitI32Const(c, 12);
	c.push(OP.I32_SHR_U);
	emitI32Const(c, 0xFFF);
	c.push(OP.I32_AND);
	emitI32Const(c, 3);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitTee(c, 4);

	// tagWord = i32.load(entryAddr, 0)
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitSet(c, 5);

	// reqFlags = 1 | ((isWrite != 0) << 1) | ((isUser != 0) << 2)
	emitI32Const(c, TLB_FLAG_VALID);
	emitGet(c, 2);
	emitI32Const(c, 0);
	c.push(OP.I32_NE);
	emitI32Const(c, 1);
	c.push(OP.I32_SHL, OP.I32_OR);
	emitGet(c, 3);
	emitI32Const(c, 0);
	c.push(OP.I32_NE);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_OR);
	emitSet(c, 6);

	// Candidate physical address: i32.load(entryAddr, 4) | (vaddr & 0xFFF)
	emitGet(c, 4);
	emitMemOp(c, OP.I32_LOAD, 2, 4);
	emitGet(c, 1);
	emitI32Const(c, 0xFFF);
	c.push(OP.I32_AND, OP.I32_OR);

	// Miss sentinel: -1
	emitI32Const(c, -1);

	// Condition: ((tagWord & 0xFFFFF000) === (vaddr & 0xFFFFF000)) & ((tagWord & reqFlags) === reqFlags)
	emitGet(c, 5);
	emitI32Const(c, ~0xFFF);
	c.push(OP.I32_AND);
	emitGet(c, 1);
	emitI32Const(c, ~0xFFF);
	c.push(OP.I32_AND, OP.I32_EQ);

	emitGet(c, 5);
	emitGet(c, 6);
	c.push(OP.I32_AND);
	emitGet(c, 6);
	c.push(OP.I32_EQ, OP.I32_AND, OP.SELECT);

	return encodeFuncBody([[3, OP.TYPE_I32]], c);
}

// Kernel 9: crc32cBulk(addr, len, seed) -> Castagnoli CRC32C
// Uses slice-by-4 lookup tables when global 0 (crcTableOff) >= 0, or a zero-memory
// bitwise fallback when no table offset is configured.
function buildCrc32cBulkBody(): number[] {
	// Params: 0=addr, 1=len, 2=seed
	// i32 locals: 3=crc, 4=tbl, 5=bit
	const c: number[] = [];

	// crc = seed ^ 0xFFFFFFFF
	emitGet(c, 2);
	emitI32Const(c, -1);
	c.push(OP.I32_XOR);
	emitSet(c, 3);

	// if (len <= 0) return crc ^ 0xFFFFFFFF
	emitGet(c, 1);
	emitI32Const(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID);
	emitGet(c, 3);
	emitI32Const(c, -1);
	c.push(OP.I32_XOR, OP.RETURN, OP.END);

	c.push(OP.GLOBAL_GET, 0x00);
	emitTee(c, 4);
	emitI32Const(c, 0);
	c.push(OP.I32_GE_S, OP.IF, OP.BLOCK_VOID);

	// Fast slice-by-4 loop: 4 bytes per iteration
	emitGet(c, 1);
	emitI32Const(c, 4);
	c.push(OP.I32_GE_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	// crc ^= i32.load(addr)
	emitGet(c, 3);
	emitGet(c, 0);
	emitMemOp(c, OP.I32_LOAD, 0, 0);
	c.push(OP.I32_XOR);
	emitSet(c, 3);

	// T3[crc & 0xFF] ^ T2[(crc >>> 8) & 0xFF] ^ T1[(crc >>> 16) & 0xFF] ^ T0[crc >>> 24]
	emitGet(c, 4);
	emitGet(c, 3);
	emitI32Const(c, 0xFF);
	c.push(OP.I32_AND);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 3072);

	emitGet(c, 4);
	emitGet(c, 3);
	emitI32Const(c, 8);
	c.push(OP.I32_SHR_U);
	emitI32Const(c, 0xFF);
	c.push(OP.I32_AND);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 2048);
	c.push(OP.I32_XOR);

	emitGet(c, 4);
	emitGet(c, 3);
	emitI32Const(c, 16);
	c.push(OP.I32_SHR_U);
	emitI32Const(c, 0xFF);
	c.push(OP.I32_AND);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 1024);
	c.push(OP.I32_XOR);

	emitGet(c, 4);
	emitGet(c, 3);
	emitI32Const(c, 24);
	c.push(OP.I32_SHR_U);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	c.push(OP.I32_XOR);
	emitSet(c, 3);

	emitGet(c, 0);
	emitI32Const(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitI32Const(c, 4);
	c.push(OP.I32_SUB);
	emitTee(c, 1);
	emitI32Const(c, 4);
	c.push(OP.I32_GE_S, OP.BR_IF, 0x00, OP.END, OP.END);

	// 1-byte table tail
	emitGet(c, 1);
	emitI32Const(c, 0);
	c.push(OP.I32_GT_S, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 4);
	emitGet(c, 3);
	emitGet(c, 0);
	emitMemOp(c, OP.I32_LOAD8_U, 0, 0);
	c.push(OP.I32_XOR);
	emitI32Const(c, 0xFF);
	c.push(OP.I32_AND);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitGet(c, 3);
	emitI32Const(c, 8);
	c.push(OP.I32_SHR_U, OP.I32_XOR);
	emitSet(c, 3);

	emitGet(c, 0);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitI32Const(c, 1);
	c.push(OP.I32_SUB);
	emitTee(c, 1);
	emitI32Const(c, 0);
	c.push(OP.I32_GT_S, OP.BR_IF, 0x00, OP.END, OP.END);

	c.push(OP.ELSE);

	// Zero-memory bitwise fallback when crcTableOff < 0
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 3);
	emitGet(c, 0);
	emitMemOp(c, OP.I32_LOAD8_U, 0, 0);
	c.push(OP.I32_XOR);
	emitSet(c, 3);

	emitI32Const(c, 8);
	emitSet(c, 5);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 3);
	emitI32Const(c, 1);
	c.push(OP.I32_SHR_U);
	emitI32Const(c, 0);
	emitGet(c, 3);
	emitI32Const(c, 1);
	c.push(OP.I32_AND, OP.I32_SUB);
	emitI32Const(c, 0x82F63B78 | 0);
	c.push(OP.I32_AND, OP.I32_XOR);
	emitSet(c, 3);
	emitGet(c, 5);
	emitI32Const(c, 1);
	c.push(OP.I32_SUB);
	emitTee(c, 5);
	c.push(OP.BR_IF, 0x00, OP.END);

	emitGet(c, 0);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitI32Const(c, 1);
	c.push(OP.I32_SUB);
	emitTee(c, 1);
	emitI32Const(c, 0);
	c.push(OP.I32_GT_S, OP.BR_IF, 0x00, OP.END);

	c.push(OP.END);

	emitGet(c, 3);
	emitI32Const(c, -1);
	c.push(OP.I32_XOR);
	return encodeFuncBody([[3, OP.TYPE_I32]], c);
}

// Kernel 10: initCrc32cTable(tableOff)
// Populates the 4 KiB slice-by-4 Castagnoli CRC32C table at tableOff and stores tableOff
// in global 0. Passing tableOff < 0 disables the table and selects the zero-memory fallback.
function buildInitCrc32cTableBody(): number[] {
	// Params: 0=tableOff
	// i32 locals: 1=i, 2=k, 3=c
	const c: number[] = [];

	emitGet(c, 0);
	c.push(OP.GLOBAL_SET, 0x00);

	emitGet(c, 0);
	emitI32Const(c, 0);
	c.push(OP.I32_LT_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	// Populate T0[0..255]
	emitI32Const(c, 0);
	emitSet(c, 1);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 1);
	emitSet(c, 3);
	emitI32Const(c, 8);
	emitSet(c, 2);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 3);
	emitI32Const(c, 1);
	c.push(OP.I32_SHR_U);
	emitI32Const(c, 0);
	emitGet(c, 3);
	emitI32Const(c, 1);
	c.push(OP.I32_AND, OP.I32_SUB);
	emitI32Const(c, 0x82F63B78 | 0);
	c.push(OP.I32_AND, OP.I32_XOR);
	emitSet(c, 3);
	emitGet(c, 2);
	emitI32Const(c, 1);
	c.push(OP.I32_SUB);
	emitTee(c, 2);
	c.push(OP.BR_IF, 0x00, OP.END);

	emitGet(c, 0);
	emitGet(c, 1);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitGet(c, 3);
	emitMemOp(c, OP.I32_STORE, 2, 0);

	emitGet(c, 1);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 1);
	emitI32Const(c, 256);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END);

	// Populate T1, T2, T3 from T0
	emitI32Const(c, 0);
	emitSet(c, 1);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	// c = T0[i]
	emitGet(c, 0);
	emitGet(c, 1);
	emitI32Const(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitSet(c, 3);

	for (const sliceOff of [1024, 2048, 3072]) {
		// c = T0[c & 0xFF] ^ (c >>> 8)
		emitGet(c, 0);
		emitGet(c, 3);
		emitI32Const(c, 0xFF);
		c.push(OP.I32_AND);
		emitI32Const(c, 2);
		c.push(OP.I32_SHL, OP.I32_ADD);
		emitMemOp(c, OP.I32_LOAD, 2, 0);
		emitGet(c, 3);
		emitI32Const(c, 8);
		c.push(OP.I32_SHR_U, OP.I32_XOR);
		emitSet(c, 3);

		emitGet(c, 0);
		emitGet(c, 1);
		emitI32Const(c, 2);
		c.push(OP.I32_SHL, OP.I32_ADD);
		emitGet(c, 3);
		emitMemOp(c, OP.I32_STORE, 2, sliceOff);
	}

	emitGet(c, 1);
	emitI32Const(c, 1);
	c.push(OP.I32_ADD);
	emitTee(c, 1);
	emitI32Const(c, 256);
	c.push(OP.I32_LT_S, OP.BR_IF, 0x00, OP.END);

	return encodeFuncBody([[3, OP.TYPE_I32]], c);
}

// Assemble the complete WASM32 binary module.
export function buildHypervisorWasmBytes(useSimd = detectWasmSimd128()): Uint8Array {
	const out: number[] = [
		0x00, 0x61, 0x73, 0x6D, // "\0asm"
		0x01, 0x00, 0x00, 0x00, // version 1
	];

	// Section 1: Type section
	const typeSec: number[] = [];
	const pushType = (params: number[], results: number[]): void => {
		typeSec.push(OP.FUNC_TYPE);
		pushU32(typeSec, params.length);
		for (const p of params) typeSec.push(p);
		pushU32(typeSec, results.length);
		for (const r of results) typeSec.push(r);
	};
	pushU32(typeSec, 6);
	pushType([OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32], []); // 0: (3) -> ()
	pushType([OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32], [OP.TYPE_I32]); // 1: (4) -> i32
	pushType([OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32], [OP.TYPE_I32]); // 2: (5) -> i32
	pushType(
		[OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32],
		[],
	); // 3: (6) -> ()
	pushType([OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32], [OP.TYPE_I32]); // 4: (3) -> i32
	pushType([OP.TYPE_I32], []); // 5: (1) -> ()
	pushSection(out, 1, typeSec);

	// Section 2: Import section (env.memory, min 1 page, no max so any guest memory binds)
	const importSec: number[] = [];
	pushU32(importSec, 1);
	pushStr(importSec, 'env');
	pushStr(importSec, 'memory');
	importSec.push(0x02, 0x00);
	pushU32(importSec, 1);
	pushSection(out, 2, importSec);

	// Section 3: Function section
	const funcTypes = [0, 0, 0, 1, 1, 2, 3, 3, 1, 4, 5];
	const funcSec: number[] = [];
	pushU32(funcSec, funcTypes.length);
	for (const t of funcTypes) pushU32(funcSec, t);
	pushSection(out, 3, funcSec);

	// Section 6: Global section (global 0: mutable i32 crcTableOff = -1)
	const globalSec: number[] = [];
	pushU32(globalSec, 1);
	globalSec.push(OP.TYPE_I32, 0x01, OP.I32_CONST);
	pushS32(globalSec, -1);
	globalSec.push(OP.END);
	pushSection(out, 6, globalSec);

	// Section 7: Export section
	const exportNames = [
		'repMovsBulk',
		'repStosBulk',
		'repFillBytes',
		'repScasFind',
		'repCmpsScan',
		'scanDirtyTiles',
		'alphaBlendRect32',
		'alphaBlendRect32Premul',
		'tlbProbe32',
		'crc32cBulk',
		'initCrc32cTable',
	];
	const exportSec: number[] = [];
	pushU32(exportSec, exportNames.length);
	for (let i = 0; i < exportNames.length; i++) {
		pushStr(exportSec, exportNames[i]);
		exportSec.push(0x00);
		pushU32(exportSec, i);
	}
	pushSection(out, 7, exportSec);

	// Section 10: Code section
	const bodies = [
		buildRepMovsBulkBody(),
		buildRepStosBulkBody(useSimd),
		buildRepFillBytesBody(),
		buildRepScasFindBody(),
		buildRepCmpsScanBody(),
		buildScanDirtyTilesBody(useSimd),
		buildAlphaBlendRect32Body(false),
		buildAlphaBlendRect32Body(true),
		buildTlbProbe32Body(),
		buildCrc32cBulkBody(),
		buildInitCrc32cTableBody(),
	];
	const codeSec: number[] = [];
	pushU32(codeSec, bodies.length);
	for (const b of bodies) {
		for (let i = 0; i < b.length; i++) codeSec.push(b[i]);
	}
	pushSection(out, 10, codeSec);

	return new Uint8Array(out);
}

let cachedSimdModule: WebAssembly.Module | null | undefined;
let cachedScalarModule: WebAssembly.Module | null | undefined;

function getCompiledHypervisorModule(useSimd: boolean): WebAssembly.Module | null {
	if (useSimd && cachedSimdModule !== undefined) return cachedSimdModule;
	if (!useSimd && cachedScalarModule !== undefined) return cachedScalarModule;
	if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
		if (useSimd) cachedSimdModule = null;
		else cachedScalarModule = null;
		return null;
	}
	try {
		const bytes = buildHypervisorWasmBytes(useSimd);
		const mod = new WebAssembly.Module(bytes.buffer as ArrayBuffer);
		if (useSimd) cachedSimdModule = mod;
		else cachedScalarModule = mod;
		return mod;
	} catch {
		if (useSimd) cachedSimdModule = null;
		else cachedScalarModule = null;
		return null;
	}
}

export interface HypervisorWasmOptions {
	memory?: WebAssembly.Memory;
	initialPages?: number;
	useSimd?: boolean;
	crcTableOff?: number;
}

export class HypervisorWasmAccelerator {
	readonly memory: WebAssembly.Memory;
	readonly exports: HypervisorWasmExports;
	readonly simdEnabled: boolean;
	readonly ownsMemory: boolean;
	readonly arenaBaseOff: number;

	private u8: Uint8Array;
	private u32: Uint32Array;
	private currentBytes: number;

	constructor(mod: WebAssembly.Module, simdEnabled: boolean, options?: HypervisorWasmOptions) {
		this.simdEnabled = simdEnabled;
		if (options?.memory) {
			this.memory = options.memory;
			this.ownsMemory = false;
		} else {
			const pages = Math.max(1, options?.initialPages ?? DEFAULT_HYPERVISOR_PAGES);
			this.memory = new WebAssembly.Memory({ initial: pages });
			this.ownsMemory = true;
		}
		const instance = new WebAssembly.Instance(mod, { env: { memory: this.memory } });
		this.exports = instance.exports as unknown as HypervisorWasmExports;
		this.u8 = new Uint8Array(this.memory.buffer);
		this.u32 = new Uint32Array(this.memory.buffer);
		this.currentBytes = this.memory.buffer.byteLength;

		// Reserve offset 0..4095 for the slice-by-4 CRC32C table when using our own arena,
		// or bind to a caller-supplied scratch offset on shared guest memory.
		if (options?.crcTableOff !== undefined) {
			this.exports.initCrc32cTable(options.crcTableOff);
			this.arenaBaseOff = 0;
		} else if (this.ownsMemory) {
			this.exports.initCrc32cTable(0);
			this.arenaBaseOff = CRC32C_TABLE_BYTES;
		} else {
			this.exports.initCrc32cTable(-1);
			this.arenaBaseOff = 0;
		}
	}

	private refreshViews(): void {
		if (this.u8.buffer !== this.memory.buffer) {
			this.u8 = new Uint8Array(this.memory.buffer);
			this.u32 = new Uint32Array(this.memory.buffer);
			this.currentBytes = this.memory.buffer.byteLength;
		}
	}

	get bytes(): Uint8Array {
		this.refreshViews();
		return this.u8;
	}

	get dwords(): Uint32Array {
		this.refreshViews();
		return this.u32;
	}

	ensureCapacity(byteLength: number): void {
		this.refreshViews();
		if (byteLength <= this.currentBytes) return;
		const neededPages = Math.ceil((byteLength - this.currentBytes) / WASM_PAGE_SIZE);
		this.memory.grow(neededPages);
		this.refreshViews();
	}

	repMovsBulk(dst: number, src: number, countBytes: number): void {
		this.exports.repMovsBulk(dst, src, countBytes);
	}

	repStosBulk(dst: number, val32: number, countDwords: number): void {
		this.exports.repStosBulk(dst, val32 | 0, countDwords);
	}

	repStosB(dst: number, val8: number, countBytes: number): void {
		this.exports.repFillBytes(dst, val8 & 0xFF, countBytes);
	}

	repStosW(dst: number, val16: number, countWords: number): void {
		if (countWords <= 0) return;
		const w = val16 & 0xFFFF;
		const dwords = countWords >>> 1;
		if (dwords > 0) {
			this.exports.repStosBulk(dst, (w | (w << 16)) | 0, dwords);
		}
		if ((countWords & 1) !== 0) {
			this.refreshViews();
			const tail = dst + (dwords << 2);
			this.u8[tail] = w & 0xFF;
			this.u8[tail + 1] = (w >>> 8) & 0xFF;
		}
	}

	repScasFind(addr: number, val: number, count: number, elemSize: 1 | 2 | 4): number {
		return this.exports.repScasFind(addr, val | 0, count, elemSize);
	}

	repCmpsScan(a: number, b: number, count: number, elemSize: 1 | 2 | 4): number {
		return this.exports.repCmpsScan(a, b, count, elemSize);
	}

	scanDirtyTiles(
		currOff: number,
		prevOff: number,
		width: number,
		height: number,
		tileMaskOff: number,
	): number {
		return this.exports.scanDirtyTiles(currOff, prevOff, width, height, tileMaskOff);
	}

	alphaBlendRect32(
		dstOff: number,
		srcOff: number,
		width: number,
		height: number,
		dstStride = width * 4,
		srcStride = width * 4,
	): void {
		this.exports.alphaBlendRect32(dstOff, srcOff, width, height, dstStride, srcStride);
	}

	alphaBlendRect32Premul(
		dstOff: number,
		srcOff: number,
		width: number,
		height: number,
		dstStride = width * 4,
		srcStride = width * 4,
	): void {
		this.exports.alphaBlendRect32Premul(dstOff, srcOff, width, height, dstStride, srcStride);
	}

	tlbProbe32(tlbBaseOff: number, vaddr: number, isWrite: boolean, isUser: boolean): number {
		const res = this.exports.tlbProbe32(
			tlbBaseOff,
			vaddr | 0,
			isWrite ? 1 : 0,
			isUser ? 1 : 0,
		);
		return res === -1 ? -1 : res >>> 0;
	}

	tlbInsert32(
		tlbBaseOff: number,
		vaddr: number,
		paddr: number,
		writable: boolean,
		user: boolean,
	): void {
		this.refreshViews();
		const index = (vaddr >>> 12) & 0xFFF;
		const wordIdx = (tlbBaseOff >>> 2) + (index << 1);
		const flags =
			TLB_FLAG_VALID | (writable ? TLB_FLAG_WRITE : 0) | (user ? TLB_FLAG_USER : 0);
		this.u32[wordIdx] = ((vaddr & 0xFFFFF000) | flags) >>> 0;
		this.u32[wordIdx + 1] = (paddr & 0xFFFFF000) >>> 0;
	}

	tlbFlush32(tlbBaseOff: number): void {
		this.exports.repFillBytes(tlbBaseOff, 0, TLB_BYTE_SIZE);
	}

	crc32cBulk(addr: number, len: number, seed = 0): number {
		return this.exports.crc32cBulk(addr, len, seed | 0) >>> 0;
	}
}

let singletonHypervisor: HypervisorWasmAccelerator | null | undefined;

export function createHypervisorWasm(
	options?: HypervisorWasmOptions,
): HypervisorWasmAccelerator | null {
	const wantSimd = options?.useSimd ?? detectWasmSimd128();
	const useSimd = wantSimd && detectWasmSimd128();
	const mod = getCompiledHypervisorModule(useSimd) ?? (useSimd ? getCompiledHypervisorModule(false) : null);
	if (mod === null) return null;
	const actualSimd = mod === cachedSimdModule && useSimd;
	try {
		return new HypervisorWasmAccelerator(mod, actualSimd, options);
	} catch {
		return null;
	}
}

export function getHypervisorWasm(): HypervisorWasmAccelerator | null {
	if (singletonHypervisor !== undefined) return singletonHypervisor;
	singletonHypervisor = createHypervisorWasm();
	return singletonHypervisor;
}

// ---------------------------------------------------------------------------
// Hypervisor Runtime Optimizer 1: HltIdleWarper
// Computes exact virtual time/cycle warps when a vCPU hits HLT with IF=1 so
// boot-logo waits and idle loops advance directly to the next timer deadline
// while clamping warp duration to keep interactive input responsive.
// ---------------------------------------------------------------------------

export type TimerDeadlineSource = 'pit' | 'rtc' | 'hpet' | 'lapic' | 'external';

export interface TimerDeadlines {
	pitNs?: number | null;
	rtcNs?: number | null;
	hpetNs?: number | null;
	lapicNs?: number | null;
	externalNs?: number | null;
}

export interface HltIdleWarperOptions {
	cpuHz?: number;
	maxWarpNs?: number;
	minWarpNs?: number;
	inputCooldownNs?: number;
	inputMaxWarpNs?: number;
}

export interface HltWarpDecision {
	canWarp: boolean;
	warpNs: number;
	warpCycles: number;
	source: TimerDeadlineSource | 'clamp' | 'none';
	clamped: boolean;
}

export class HltIdleWarper {
	readonly cpuHz: number;
	readonly maxWarpNs: number;
	readonly minWarpNs: number;
	readonly inputCooldownNs: number;
	readonly inputMaxWarpNs: number;

	totalWarps = 0;
	totalWarpedNs = 0;
	totalWarpedCycles = 0;
	clampedWarps = 0;

	private lastInputNs = -Infinity;

	constructor(options?: HltIdleWarperOptions) {
		this.cpuHz = Math.max(1, options?.cpuHz ?? 1_000_000_000);
		this.maxWarpNs = Math.max(1, options?.maxWarpNs ?? 8_000_000); // 8 ms cap
		this.minWarpNs = Math.max(0, options?.minWarpNs ?? 1_000); // 1 us floor
		this.inputCooldownNs = Math.max(0, options?.inputCooldownNs ?? 2_000_000);
		this.inputMaxWarpNs = Math.max(1, options?.inputMaxWarpNs ?? 1_000_000); // 1 ms during input
	}

	notifyInput(nowNs: number): void {
		this.lastInputNs = nowNs;
	}

	reset(): void {
		this.totalWarps = 0;
		this.totalWarpedNs = 0;
		this.totalWarpedCycles = 0;
		this.clampedWarps = 0;
		this.lastInputNs = -Infinity;
	}

	computeWarp(
		interruptFlag: boolean,
		deadlines: TimerDeadlines,
		pendingIrq = false,
		nowNs = Infinity,
	): HltWarpDecision {
		if (!interruptFlag || pendingIrq) {
			return { canWarp: false, warpNs: 0, warpCycles: 0, source: 'none', clamped: false };
		}

		let bestNs = Infinity;
		let bestSource: TimerDeadlineSource | 'clamp' = 'clamp';

		const consider = (src: TimerDeadlineSource, val: number | null | undefined): void => {
			if (val == null || !Number.isFinite(val) || val < 0) return;
			if (val < bestNs) {
				bestNs = val;
				bestSource = src;
			}
		};

		consider('pit', deadlines.pitNs);
		consider('rtc', deadlines.rtcNs);
		consider('hpet', deadlines.hpetNs);
		consider('lapic', deadlines.lapicNs);
		consider('external', deadlines.externalNs);

		const inInputWindow =
			Number.isFinite(nowNs) &&
			Number.isFinite(this.lastInputNs) &&
			nowNs - this.lastInputNs >= 0 &&
			nowNs - this.lastInputNs <= this.inputCooldownNs;
		const capNs = inInputWindow ? Math.min(this.maxWarpNs, this.inputMaxWarpNs) : this.maxWarpNs;

		let clamped = false;
		let warpNs = bestNs;
		if (!Number.isFinite(warpNs) || warpNs > capNs) {
			warpNs = capNs;
			clamped = true;
			if (!Number.isFinite(bestNs)) {
				bestSource = 'clamp';
			}
		}

		if (warpNs < this.minWarpNs) {
			return { canWarp: false, warpNs: 0, warpCycles: 0, source: 'none', clamped: false };
		}

		const warpCycles = Math.floor((warpNs * this.cpuHz) / 1_000_000_000);
		this.totalWarps += 1;
		this.totalWarpedNs += warpNs;
		this.totalWarpedCycles += warpCycles;
		if (clamped) this.clampedWarps += 1;

		return {
			canWarp: true,
			warpNs,
			warpCycles,
			source: bestSource,
			clamped,
		};
	}
}

// ---------------------------------------------------------------------------
// Hypervisor Runtime Optimizer 2: HyperVReferenceTscPage & HyperVApicAssistPage
// Implements Microsoft Hyper-V TLFS 4 KiB enlightenment pages:
//   - HV_X64_MSR_REFERENCE_TSC (0x40000021): zero-exit 100ns time from RDTSC
//   - HV_X64_MSR_APIC_ASSIST_PAGE (0x40000073): zero-trap EOI fast path
// ---------------------------------------------------------------------------

export interface Msr64Value {
	lo: number;
	hi: number;
}

export interface HyperVReferenceTscPageState {
	msrLo: number;
	msrHi: number;
	tscSequence: number;
	// hex; tscOffset is signed and may carry a leading '-'
	tscScale: string;
	tscOffset: string;
	tscFreqHz: number;
}

export interface HyperVApicAssistPageState {
	msrLo: number;
	msrHi: number;
	armed: boolean;
	armedCount: number;
	fastEoiCount: number;
}

function parseSignedHex(s: string): bigint {
	return s.startsWith('-') ? -BigInt('0x' + s.slice(1)) : BigInt('0x' + s);
}

export class HyperVReferenceTscPage {
	enabled = false;
	gpa = 0n;
	tscSequence = 1;
	tscScale = 0n;
	tscOffset = 0n;
	tscFreqHz: number;

	private msrLo = 0;
	private msrHi = 0;

	constructor(tscFreqHz = 2_000_000_000, tscOffset100ns = 0n) {
		this.tscFreqHz = Math.max(10_000_001, Math.floor(tscFreqHz));
		this.tscScale = HyperVReferenceTscPage.computeTscScale(this.tscFreqHz);
		this.tscOffset = BigInt.asIntN(64, tscOffset100ns);
	}

	// TLFS formula: TscScale = round((10_000_000 * 2^64) / tscFreqHz)
	static computeTscScale(tscFreqHz: number): bigint {
		const hz = BigInt(Math.max(10_000_001, Math.floor(tscFreqHz)));
		return BigInt.asUintN(64, ((10_000_000n << 64n) + (hz >> 1n)) / hz);
	}

	reset(): void {
		this.enabled = false;
		this.gpa = 0n;
		this.msrLo = 0;
		this.msrHi = 0;
		this.tscSequence = 1;
		this.tscScale = HyperVReferenceTscPage.computeTscScale(this.tscFreqHz);
		this.tscOffset = 0n;
	}

	readMsr(): Msr64Value {
		return { lo: this.msrLo >>> 0, hi: this.msrHi >>> 0 };
	}

	// the page bytes live in guest RAM and come back with it; this is the MSR and the values
	// the next recalibrate or rewrite puts in the page
	exportState(): HyperVReferenceTscPageState {
		return {
			msrLo: this.msrLo >>> 0,
			msrHi: this.msrHi >>> 0,
			tscSequence: this.tscSequence >>> 0,
			tscScale: BigInt.asUintN(64, this.tscScale).toString(16),
			tscOffset: BigInt.asIntN(64, this.tscOffset).toString(16),
			tscFreqHz: this.tscFreqHz,
		};
	}

	importState(state: HyperVReferenceTscPageState): void {
		this.msrLo = (state.msrLo ?? 0) >>> 0;
		this.msrHi = (state.msrHi ?? 0) >>> 0;
		this.enabled = (this.msrLo & 1) !== 0;
		this.gpa = ((BigInt(this.msrHi) << 32n) | BigInt(this.msrLo)) & ~0xFFFn;
		this.tscSequence = (state.tscSequence ?? 1) >>> 0;
		if (typeof state.tscFreqHz === 'number') this.tscFreqHz = Math.max(10_000_001, Math.floor(state.tscFreqHz));
		this.tscScale = state.tscScale
			? BigInt.asUintN(64, BigInt('0x' + state.tscScale))
			: HyperVReferenceTscPage.computeTscScale(this.tscFreqHz);
		this.tscOffset = state.tscOffset ? BigInt.asIntN(64, parseSignedHex(state.tscOffset)) : 0n;
	}

	writeMsr(lo: number, hi: number, guestMem?: Uint8Array): void {
		this.msrLo = lo >>> 0;
		this.msrHi = hi >>> 0;
		this.enabled = (this.msrLo & 1) !== 0;
		const full = (BigInt(this.msrHi) << 32n) | BigInt(this.msrLo);
		this.gpa = full & ~0xFFFn;
		if (this.enabled && guestMem) {
			if (this.tscSequence === 0 || this.tscSequence === 0xFFFFFFFF) {
				this.tscSequence = 1;
			}
			this.writeToGuestMemory(guestMem);
		}
	}

	recalibrate(tscFreqHz: number, tscOffset100ns = this.tscOffset, guestMem?: Uint8Array): void {
		this.tscFreqHz = Math.max(10_000_001, Math.floor(tscFreqHz));
		this.tscScale = HyperVReferenceTscPage.computeTscScale(this.tscFreqHz);
		this.tscOffset = BigInt.asIntN(64, tscOffset100ns);
		let nextSeq = (this.tscSequence + 1) >>> 0;
		if (nextSeq === 0 || nextSeq === 0xFFFFFFFF) nextSeq = 1;
		this.tscSequence = nextSeq;
		if (this.enabled && guestMem) {
			this.writeToGuestMemory(guestMem);
		}
	}

	invalidate(guestMem?: Uint8Array): void {
		this.tscSequence = 0;
		if (this.enabled && guestMem) {
			this.writeToGuestMemory(guestMem);
		}
	}

	writeToGuestMemory(guestMem: Uint8Array, baseAddr?: number): boolean {
		const off = baseAddr ?? Number(this.gpa);
		if (!Number.isSafeInteger(off) || off < 0 || off + HV_PAGE_SIZE > guestMem.byteLength) {
			return false;
		}
		guestMem.fill(0, off, off + HV_PAGE_SIZE);
		const dv = new DataView(guestMem.buffer, guestMem.byteOffset + off, HV_PAGE_SIZE);
		dv.setUint32(HV_REF_TSC_SEQ_OFF, this.tscSequence >>> 0, true);
		dv.setUint32(HV_REF_TSC_RESERVED1_OFF, 0, true);
		dv.setBigUint64(HV_REF_TSC_SCALE_OFF, BigInt.asUintN(64, this.tscScale), true);
		dv.setBigInt64(HV_REF_TSC_OFFSET_OFF, BigInt.asIntN(64, this.tscOffset), true);
		return true;
	}

	// Exact Hyper-V TLFS guest formula: ((RDTSC * TscScale) >> 64) + TscOffset
	computeReferenceTime100ns(tsc: bigint): bigint {
		const uTsc = BigInt.asUintN(64, tsc);
		const uScale = BigInt.asUintN(64, this.tscScale);
		const scaled = (uTsc * uScale) >> 64n;
		return BigInt.asIntN(64, scaled + this.tscOffset);
	}
}

export class HyperVApicAssistPage {
	enabled = false;
	gpa = 0n;
	armed = false;
	armedCount = 0;
	fastEoiCount = 0;

	private msrLo = 0;
	private msrHi = 0;

	reset(): void {
		this.enabled = false;
		this.gpa = 0n;
		this.armed = false;
		this.armedCount = 0;
		this.fastEoiCount = 0;
		this.msrLo = 0;
		this.msrHi = 0;
	}

	readMsr(): Msr64Value {
		return { lo: this.msrLo >>> 0, hi: this.msrHi >>> 0 };
	}

	// armed must survive: an interrupt delivered with NoEOIRequired set before capture is only
	// retired by consumeEoiAssist, and a dropped armed flag would leave its ISR bit set forever
	exportState(): HyperVApicAssistPageState {
		return {
			msrLo: this.msrLo >>> 0,
			msrHi: this.msrHi >>> 0,
			armed: this.armed,
			armedCount: this.armedCount,
			fastEoiCount: this.fastEoiCount,
		};
	}

	importState(state: HyperVApicAssistPageState): void {
		this.msrLo = (state.msrLo ?? 0) >>> 0;
		this.msrHi = (state.msrHi ?? 0) >>> 0;
		this.enabled = (this.msrLo & 1) !== 0;
		this.gpa = ((BigInt(this.msrHi) << 32n) | BigInt(this.msrLo)) & ~0xFFFn;
		this.armed = Boolean(state.armed) && this.enabled;
		this.armedCount = state.armedCount ?? 0;
		this.fastEoiCount = state.fastEoiCount ?? 0;
	}

	writeMsr(lo: number, hi: number, guestMem?: Uint8Array): void {
		this.msrLo = lo >>> 0;
		this.msrHi = hi >>> 0;
		this.enabled = (this.msrLo & 1) !== 0;
		const full = (BigInt(this.msrHi) << 32n) | BigInt(this.msrLo);
		this.gpa = full & ~0xFFFn;
		this.armed = false;
		if (this.enabled && guestMem) {
			const off = Number(this.gpa);
			if (Number.isSafeInteger(off) && off >= 0 && off + HV_PAGE_SIZE <= guestMem.byteLength) {
				guestMem.fill(0, off, off + HV_PAGE_SIZE);
			}
		}
	}

	// Arm NoEOIRequired (bit 0) before delivering an eligible edge-triggered interrupt.
	armNoEoi(guestMem: Uint8Array, baseAddr?: number): boolean {
		if (!this.enabled) return false;
		const off = baseAddr ?? Number(this.gpa);
		if (!Number.isSafeInteger(off) || off < 0 || off + 4 > guestMem.byteLength) return false;
		const dv = new DataView(guestMem.buffer, guestMem.byteOffset + off, 4);
		const cur = dv.getUint32(0, true);
		dv.setUint32(0, (cur | HV_APIC_ASSIST_NO_EOI_BIT) >>> 0, true);
		this.armed = true;
		this.armedCount += 1;
		return true;
	}

	// Check whether the guest cleared NoEOIRequired instead of trapping on EOI.
	consumeEoiAssist(guestMem: Uint8Array, baseAddr?: number): boolean {
		if (!this.enabled || !this.armed) return false;
		const off = baseAddr ?? Number(this.gpa);
		if (!Number.isSafeInteger(off) || off < 0 || off + 4 > guestMem.byteLength) return false;
		const dv = new DataView(guestMem.buffer, guestMem.byteOffset + off, 4);
		const cur = dv.getUint32(0, true);
		if ((cur & HV_APIC_ASSIST_NO_EOI_BIT) === 0) {
			this.armed = false;
			this.fastEoiCount += 1;
			return true;
		}
		return false;
	}

	disarm(guestMem: Uint8Array, baseAddr?: number): void {
		this.armed = false;
		if (!this.enabled) return;
		const off = baseAddr ?? Number(this.gpa);
		if (!Number.isSafeInteger(off) || off < 0 || off + 4 > guestMem.byteLength) return;
		const dv = new DataView(guestMem.buffer, guestMem.byteOffset + off, 4);
		const cur = dv.getUint32(0, true);
		dv.setUint32(0, (cur & ~HV_APIC_ASSIST_NO_EOI_BIT) >>> 0, true);
	}
}

// ---------------------------------------------------------------------------
// Hypervisor Runtime Optimizer 3: DirtyTileTracker
// Wraps scanDirtyTiles to produce merged 64x64 dirty bounding rects and returns
// an empty array on idle frames so zero pixels cross the worker boundary.
// ---------------------------------------------------------------------------

export interface DirtyRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface DirtyTileTrackerOptions {
	accel?: HypervisorWasmAccelerator;
	baseOff?: number;
	mergeAdjacent?: boolean;
}

export class DirtyTileTracker {
	private readonly accel: HypervisorWasmAccelerator;
	private readonly baseOff: number;
	private readonly mergeAdjacent: boolean;

	private width = 0;
	private height = 0;
	private currOff = 0;
	private prevOff = 0;
	private tileMaskOff = 0;
	private initialized = false;

	constructor(options?: DirtyTileTrackerOptions) {
		const accel = options?.accel ?? getHypervisorWasm();
		if (accel === null) {
			throw new Error('HypervisorWasmAccelerator unavailable for DirtyTileTracker');
		}
		this.accel = accel;
		this.baseOff = options?.baseOff ?? accel.arenaBaseOff;
		this.mergeAdjacent = options?.mergeAdjacent ?? true;
	}

	invalidate(): void {
		this.initialized = false;
	}

	private ensureLayout(width: number, height: number): void {
		if (this.width === width && this.height === height && this.initialized) return;
		const frameBytes = width * height * 4;
		const tilesX = (width + DIRTY_TILE_SIZE - 1) >>> 6;
		const tilesY = (height + DIRTY_TILE_SIZE - 1) >>> 6;
		const maskBytes = ((tilesX * tilesY + 7) >>> 3) + 16;

		this.currOff = (this.baseOff + 15) & ~15;
		this.prevOff = (this.currOff + frameBytes + 15) & ~15;
		this.tileMaskOff = (this.prevOff + frameBytes + 15) & ~15;
		this.accel.ensureCapacity(this.tileMaskOff + maskBytes);

		this.width = width;
		this.height = height;
		this.initialized = false;
	}

	// Copy an external 32bpp RGBA framebuffer into the WASM arena and return dirty rects.
	updateFromRgba32(rgba32: Uint32Array, width: number, height: number): DirtyRect[] {
		if (width <= 0 || height <= 0) return [];
		this.ensureLayout(width, height);
		const pixelCount = width * height;
		const currOff32 = this.currOff >>> 2;
		this.accel.dwords.set(rgba32.subarray(0, pixelCount), currOff32);

		if (!this.initialized) {
			this.accel.repMovsBulk(this.prevOff, this.currOff, pixelCount * 4);
			this.initialized = true;
			return [{ x: 0, y: 0, w: width, h: height }];
		}

		return this.scanInPlace(this.currOff, this.prevOff, width, height, this.tileMaskOff);
	}

	// Zero-copy scan when currOff and prevOff already live in the WASM linear memory.
	scanInPlace(
		currOff: number,
		prevOff: number,
		width: number,
		height: number,
		tileMaskOff = this.tileMaskOff,
	): DirtyRect[] {
		if (width <= 0 || height <= 0) return [];
		const dirtyCount = this.accel.scanDirtyTiles(currOff, prevOff, width, height, tileMaskOff);
		if (dirtyCount === 0) return [];

		const tilesX = (width + DIRTY_TILE_SIZE - 1) >>> 6;
		const tilesY = (height + DIRTY_TILE_SIZE - 1) >>> 6;
		const mem = this.accel.bytes;
		const rowRects: DirtyRect[] = [];

		for (let ty = 0; ty < tilesY; ty++) {
			const y = ty * DIRTY_TILE_SIZE;
			const h = Math.min(DIRTY_TILE_SIZE, height - y);
			let runStart = -1;

			for (let tx = 0; tx <= tilesX; tx++) {
				let isDirty = false;
				if (tx < tilesX) {
					const idx = ty * tilesX + tx;
					isDirty = (mem[tileMaskOff + (idx >>> 3)] & (1 << (idx & 7))) !== 0;
				}
				if (isDirty) {
					if (runStart < 0) runStart = tx;
					if (!this.mergeAdjacent) {
						const x = tx * DIRTY_TILE_SIZE;
						const w = Math.min(DIRTY_TILE_SIZE, width - x);
						rowRects.push({ x, y, w, h });
						runStart = -1;
					}
				} else if (runStart >= 0) {
					const x = runStart * DIRTY_TILE_SIZE;
					const endX = Math.min(tx * DIRTY_TILE_SIZE, width);
					rowRects.push({ x, y, w: endX - x, h });
					runStart = -1;
				}
			}
		}

		if (!this.mergeAdjacent || rowRects.length <= 1) return rowRects;

		// Merge vertically adjacent rects with identical (x, w) spans.
		const merged: DirtyRect[] = [];
		for (const r of rowRects) {
			let combined = false;
			for (let i = merged.length - 1; i >= 0; i--) {
				const prev = merged[i];
				if (prev.y + prev.h < r.y) break;
				if (prev.x === r.x && prev.w === r.w && prev.y + prev.h === r.y) {
					prev.h += r.h;
					combined = true;
					break;
				}
			}
			if (!combined) merged.push(r);
		}
		return merged;
	}
}
