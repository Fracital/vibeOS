// vibeDOS WASM32 Linear-Memory Assembly Driver Accelerator.
// Emits a tiny, self-contained, zero-dependency WASM32 module compiled synchronously once
// with a reusable persistent linear memory arena (zero per-frame allocations) for hot
// Bochs SVGA and VGA pixel blitting kernels.

export interface DriverWasmExports {
	svgaBlit32(srcOff: number, dstOff: number, count: number): void;
	svgaBlit16(srcOff: number, dstOff: number, count: number): void;
	svgaBlit24(srcOff: number, dstOff: number, count: number): void;
	vgaBlitPlanar4(
		plane0Off: number,
		plane1Off: number,
		plane2Off: number,
		plane3Off: number,
		palOff: number,
		dstOff: number,
		byteCount: number,
	): void;
	vgaBlitPlanar4Lut(
		plane0Off: number,
		plane1Off: number,
		plane2Off: number,
		plane3Off: number,
		spreadOff: number,
		pal2Off: number,
		dstOff: number,
		byteCount: number,
	): void;
	vgaBlitPal8(srcOff: number, palOff: number, dstOff: number, count: number): void;
}

const WASM_PAGE_SIZE = 65536;
const DEFAULT_INITIAL_PAGES = 128; // 8 MiB persistent arena
const STRIP_PIXELS = 16384; // 64 KiB strip for L2-cache-resident in-place 32bpp transforms
const PLANAR_LUT_RESERVE_BYTES = 3072; // 1024 B SPREAD[256] + 2048 B pal2[256]

const OP = {
	TYPE_I32: 0x7F,
	FUNC_TYPE: 0x60,
	BLOCK_VOID: 0x40,
	BLOCK: 0x02,
	LOOP: 0x03,
	IF: 0x04,
	END: 0x0B,
	BR_IF: 0x0D,
	RETURN: 0x0F,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
	I32_LOAD: 0x28,
	I64_LOAD: 0x29,
	I32_LOAD8_U: 0x2D,
	I32_LOAD16_U: 0x2F,
	I32_STORE: 0x36,
	I64_STORE: 0x37,
	I32_CONST: 0x41,
	I32_LT_U: 0x49,
	I32_LE_S: 0x4C,
	I32_GE_S: 0x4E,
	I32_ADD: 0x6A,
	I32_SUB: 0x6B,
	I32_AND: 0x71,
	I32_OR: 0x72,
	I32_SHL: 0x74,
	I32_SHR_U: 0x76,
	I32_ROTL: 0x77,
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
		out.push(done ? b : (b | 0x80));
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

function encodeFuncBody(localI32Count: number, code: number[]): number[] {
	const body: number[] = [];
	if (localI32Count > 0) {
		pushU32(body, 1);
		pushU32(body, localI32Count);
		body.push(OP.TYPE_I32);
	} else {
		pushU32(body, 0);
	}
	for (let i = 0; i < code.length; i++) body.push(code[i]);
	body.push(OP.END);
	const wrapped: number[] = [];
	pushU32(wrapped, body.length);
	for (let i = 0; i < body.length; i++) wrapped.push(body[i]);
	return wrapped;
}

function emitConst(c: number[], val: number): void {
	c.push(OP.I32_CONST);
	pushS32(c, val);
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

// Kernel 0: svgaBlit32(srcOff, dstOff, count)
// Converts 32-bit BGRA pixels to RGBA with alpha forced to 0xFF.
// Supports in-place conversion (srcOff === dstOff) and 4x unrolling.
function buildSvgaBlit32Body(): number[] {
	// Params: 0=src, 1=dst, 2=count
	// Locals: 3=px, 4=end
	const c: number[] = [];

	// if (count <= 0) return;
	emitGet(c, 2);
	emitConst(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	// 4x unrolled pixel conversion helper
	const emitPixel = (off: number): void => {
		emitGet(c, 1); // dst addr
		emitGet(c, 0); // src addr
		emitMemOp(c, OP.I32_LOAD, 2, off);
		emitTee(c, 3); // px
		// rotl(px & 0x00FF00FF, 16) swaps R and B bytes in 2 instructions
		emitConst(c, 0x00FF00FF);
		c.push(OP.I32_AND);
		emitConst(c, 16);
		c.push(OP.I32_ROTL);
		// keep green byte (px & 0x0000FF00)
		emitGet(c, 3);
		emitConst(c, 0x0000FF00);
		c.push(OP.I32_AND, OP.I32_OR);
		// force opaque alpha 0xFF000000
		emitConst(c, 0xFF000000 | 0);
		c.push(OP.I32_OR);
		emitMemOp(c, OP.I32_STORE, 2, off);
	};

	// end = src + ((count & ~3) << 2)
	emitGet(c, 0);
	emitGet(c, 2);
	emitConst(c, ~3);
	c.push(OP.I32_AND);
	emitConst(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitSet(c, 4);

	// if (src < end) { loop ... }
	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_LT_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitPixel(0);
	emitPixel(4);
	emitPixel(8);
	emitPixel(12);
	emitGet(c, 0);
	emitConst(c, 16);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitConst(c, 16);
	c.push(OP.I32_ADD);
	emitSet(c, 1);
	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END); // end loop
	c.push(OP.END); // end if

	// Scalar tail for (count & 3)
	emitGet(c, 0);
	emitGet(c, 2);
	emitConst(c, 3);
	c.push(OP.I32_AND);
	emitConst(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitSet(c, 4);

	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_LT_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitPixel(0);
	emitGet(c, 0);
	emitConst(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitConst(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 1);
	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);
	c.push(OP.END);

	return encodeFuncBody(2, c);
}

// Kernel 1: svgaBlit16(srcOff, dstOff, count)
// Converts RGB565 u16 pixels to RGBA u32 with 5->8 and 6->8 bit replication.
function buildSvgaBlit16Body(): number[] {
	// Params: 0=src, 1=dst, 2=count
	// Locals: 3=px, 4=ch, 5=acc, 6=end
	const c: number[] = [];

	emitGet(c, 2);
	emitConst(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	const emitPixel = (srcOff: number, dstOff: number): void => {
		// px = i32.load16_u(src + srcOff)
		emitGet(c, 0);
		emitMemOp(c, OP.I32_LOAD16_U, 1, srcOff);
		emitTee(c, 3);

		// r5 = px >>> 11; r = (r5 << 3) | (r5 >>> 2)
		emitConst(c, 11);
		c.push(OP.I32_SHR_U);
		emitTee(c, 4);
		emitConst(c, 3);
		c.push(OP.I32_SHL);
		emitGet(c, 4);
		emitConst(c, 2);
		c.push(OP.I32_SHR_U, OP.I32_OR);
		emitConst(c, 0xFF000000 | 0);
		c.push(OP.I32_OR);
		emitSet(c, 5); // acc = 0xFF000000 | r

		// g6 = (px >>> 5) & 0x3F; g = (g6 << 2) | (g6 >>> 4)
		emitGet(c, 3);
		emitConst(c, 5);
		c.push(OP.I32_SHR_U);
		emitConst(c, 0x3F);
		c.push(OP.I32_AND);
		emitTee(c, 4);
		emitConst(c, 2);
		c.push(OP.I32_SHL);
		emitGet(c, 4);
		emitConst(c, 4);
		c.push(OP.I32_SHR_U, OP.I32_OR);
		emitConst(c, 8);
		c.push(OP.I32_SHL);
		emitGet(c, 5);
		c.push(OP.I32_OR);
		emitSet(c, 5); // acc |= g << 8

		// b5 = px & 0x1F; b = (b5 << 3) | (b5 >>> 2)
		emitGet(c, 1); // dst addr for store
		emitGet(c, 3);
		emitConst(c, 0x1F);
		c.push(OP.I32_AND);
		emitTee(c, 4);
		emitConst(c, 3);
		c.push(OP.I32_SHL);
		emitGet(c, 4);
		emitConst(c, 2);
		c.push(OP.I32_SHR_U, OP.I32_OR);
		emitConst(c, 16);
		c.push(OP.I32_SHL);
		emitGet(c, 5);
		c.push(OP.I32_OR);
		emitMemOp(c, OP.I32_STORE, 2, dstOff);
	};

	// end = src + ((count & ~3) << 1)
	emitGet(c, 0);
	emitGet(c, 2);
	emitConst(c, ~3);
	c.push(OP.I32_AND);
	emitConst(c, 1);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitSet(c, 6);

	emitGet(c, 0);
	emitGet(c, 6);
	c.push(OP.I32_LT_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitPixel(0, 0);
	emitPixel(2, 4);
	emitPixel(4, 8);
	emitPixel(6, 12);
	emitGet(c, 0);
	emitConst(c, 8);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitConst(c, 16);
	c.push(OP.I32_ADD);
	emitSet(c, 1);
	emitGet(c, 0);
	emitGet(c, 6);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);
	c.push(OP.END);

	// Tail for (count & 3)
	emitGet(c, 0);
	emitGet(c, 2);
	emitConst(c, 3);
	c.push(OP.I32_AND);
	emitConst(c, 1);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitSet(c, 6);

	emitGet(c, 0);
	emitGet(c, 6);
	c.push(OP.I32_LT_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitPixel(0, 0);
	emitGet(c, 0);
	emitConst(c, 2);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitConst(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 1);
	emitGet(c, 0);
	emitGet(c, 6);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);
	c.push(OP.END);

	return encodeFuncBody(4, c);
}

// Kernel 2: svgaBlit24(srcOff, dstOff, count)
// Converts packed 24-bit BGR pixels (3 bytes/px) to RGBA u32.
function buildSvgaBlit24Body(): number[] {
	// Params: 0=src, 1=dst, 2=count
	// Locals: 3=end (dst byte end)
	const c: number[] = [];

	emitGet(c, 2);
	emitConst(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	const emitPixel = (srcOff: number, dstOff: number): void => {
		emitGet(c, 1); // dst addr
		// (0xFF000000 | (b << 16) | (g << 8) | r)
		emitGet(c, 0);
		emitMemOp(c, OP.I32_LOAD8_U, 0, srcOff); // b
		emitConst(c, 16);
		c.push(OP.I32_SHL);
		emitGet(c, 0);
		emitMemOp(c, OP.I32_LOAD8_U, 0, srcOff + 1); // g
		emitConst(c, 8);
		c.push(OP.I32_SHL, OP.I32_OR);
		emitGet(c, 0);
		emitMemOp(c, OP.I32_LOAD8_U, 0, srcOff + 2); // r
		c.push(OP.I32_OR);
		emitConst(c, 0xFF000000 | 0);
		c.push(OP.I32_OR);
		emitMemOp(c, OP.I32_STORE, 2, dstOff);
	};

	// end = dst + ((count & ~3) << 2)
	emitGet(c, 1);
	emitGet(c, 2);
	emitConst(c, ~3);
	c.push(OP.I32_AND);
	emitConst(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitSet(c, 3);

	emitGet(c, 1);
	emitGet(c, 3);
	c.push(OP.I32_LT_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitPixel(0, 0);
	emitPixel(3, 4);
	emitPixel(6, 8);
	emitPixel(9, 12);
	emitGet(c, 0);
	emitConst(c, 12);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitConst(c, 16);
	c.push(OP.I32_ADD);
	emitSet(c, 1);
	emitGet(c, 1);
	emitGet(c, 3);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);
	c.push(OP.END);

	// Tail for (count & 3)
	emitGet(c, 1);
	emitGet(c, 2);
	emitConst(c, 3);
	c.push(OP.I32_AND);
	emitConst(c, 2);
	c.push(OP.I32_SHL, OP.I32_ADD);
	emitSet(c, 3);

	emitGet(c, 1);
	emitGet(c, 3);
	c.push(OP.I32_LT_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitPixel(0, 0);
	emitGet(c, 0);
	emitConst(c, 3);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 1);
	emitConst(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 1);
	emitGet(c, 1);
	emitGet(c, 3);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);
	c.push(OP.END);

	return encodeFuncBody(1, c);
}

// Kernel 3: vgaBlitPlanar4(plane0Off, plane1Off, plane2Off, plane3Off, palOff, dstOff, byteCount)
// Compact reference kernel: extracts 8 pixels per byte across 4 EGA/VGA bitplanes via palOff[0..15].
function buildVgaBlitPlanar4Body(): number[] {
	// Params: 0=p0, 1=p1, 2=p2, 3=p3, 4=palOff, 5=dst, 6=byteCount
	// Locals: 7=b0, 8=b1, 9=b2, 10=b3, 11=end, 12=bit
	const c: number[] = [];

	emitGet(c, 6);
	emitConst(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	// end = p0 + byteCount
	emitGet(c, 0);
	emitGet(c, 6);
	c.push(OP.I32_ADD);
	emitSet(c, 11);

	c.push(OP.LOOP, OP.BLOCK_VOID);
	for (let p = 0; p < 4; p++) {
		emitGet(c, p);
		emitMemOp(c, OP.I32_LOAD8_U, 0, 0);
		emitSet(c, 7 + p);
	}

	// Inner loop: bit = 7 down to 0
	emitConst(c, 7);
	emitSet(c, 12);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitGet(c, 5); // dst addr
	emitGet(c, 4); // palOff
	for (let p = 0; p < 4; p++) {
		emitGet(c, 7 + p);
		emitGet(c, 12);
		c.push(OP.I32_SHR_U);
		emitConst(c, 1);
		c.push(OP.I32_AND);
		emitConst(c, p + 2);
		c.push(OP.I32_SHL);
		if (p > 0) c.push(OP.I32_OR);
	}
	c.push(OP.I32_ADD);
	emitMemOp(c, OP.I32_LOAD, 2, 0);
	emitMemOp(c, OP.I32_STORE, 2, 0);

	emitGet(c, 5);
	emitConst(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 5);

	emitGet(c, 12);
	emitConst(c, 1);
	c.push(OP.I32_SUB);
	emitTee(c, 12);
	emitConst(c, 0);
	c.push(OP.I32_GE_S, OP.BR_IF, 0);
	c.push(OP.END);

	// Advance all 4 plane pointers by 1
	for (let p = 0; p < 4; p++) {
		emitGet(c, p);
		emitConst(c, 1);
		c.push(OP.I32_ADD);
		emitSet(c, p);
	}

	emitGet(c, 0);
	emitGet(c, 11);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);

	return encodeFuncBody(6, c);
}

// Kernel 3b: vgaBlitPlanar4Lut(p0, p1, p2, p3, spreadOff, pal2Off, dst, byteCount)
// Fast 2-pixel-at-a-time planar VGA blit using a 256-entry u32 SPREAD LUT and a
// 256-entry u64 paired-color palette table (4x i64.load + 4x i64.store per 8 pixels).
function buildVgaBlitPlanar4LutBody(): number[] {
	// Params: 0=p0, 1=p1, 2=p2, 3=p3, 4=spreadOff, 5=pal2Off, 6=dst, 7=byteCount
	// Locals: 8=w, 9=end
	const c: number[] = [];

	emitGet(c, 7);
	emitConst(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	// end = p0 + byteCount
	emitGet(c, 0);
	emitGet(c, 7);
	c.push(OP.I32_ADD);
	emitSet(c, 9);

	c.push(OP.LOOP, OP.BLOCK_VOID);
	// w = spread[p0[0]] | (spread[p1[0]] << 1) | (spread[p2[0]] << 2) | (spread[p3[0]] << 3)
	for (let p = 0; p < 4; p++) {
		emitGet(c, 4);
		emitGet(c, p);
		emitMemOp(c, OP.I32_LOAD8_U, 0, 0);
		emitConst(c, 2);
		c.push(OP.I32_SHL, OP.I32_ADD);
		emitMemOp(c, OP.I32_LOAD, 2, 0);
		if (p > 0) {
			emitConst(c, p);
			c.push(OP.I32_SHL, OP.I32_OR);
		}
	}
	emitSet(c, 8);

	// Emit 4 pixel pairs via i64.load/i64.store (byte offset in pal2 = pairIdx << 3, mask 0x7F8)
	for (let pair = 0; pair < 4; pair++) {
		const shift = 21 - pair * 8; // 21, 13, 5, -3
		emitGet(c, 6);
		emitGet(c, 5);
		emitGet(c, 8);
		if (shift > 0) {
			emitConst(c, shift);
			c.push(OP.I32_SHR_U);
		} else {
			emitConst(c, -shift);
			c.push(OP.I32_SHL);
		}
		emitConst(c, 0x7F8);
		c.push(OP.I32_AND, OP.I32_ADD);
		emitMemOp(c, OP.I64_LOAD, 3, 0);
		emitMemOp(c, OP.I64_STORE, 3, pair * 8);
	}

	// Advance all 4 plane pointers by 1 and dst by 32 bytes (8 u32 pixels)
	for (let p = 0; p < 4; p++) {
		emitGet(c, p);
		emitConst(c, 1);
		c.push(OP.I32_ADD);
		emitSet(c, p);
	}
	emitGet(c, 6);
	emitConst(c, 32);
	c.push(OP.I32_ADD);
	emitSet(c, 6);

	emitGet(c, 0);
	emitGet(c, 9);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);

	return encodeFuncBody(2, c);
}

// Kernel 4: vgaBlitPal8(srcOff, palOff, dstOff, count)
// Maps 8-bit indexed pixels through a 256-entry RGBA u32 palette at palOff.
function buildVgaBlitPal8Body(): number[] {
	// Params: 0=src, 1=palOff, 2=dst, 3=count
	// Locals: 4=end
	const c: number[] = [];

	emitGet(c, 3);
	emitConst(c, 0);
	c.push(OP.I32_LE_S, OP.IF, OP.BLOCK_VOID, OP.RETURN, OP.END);

	const emitPixel = (srcOff: number, dstOff: number): void => {
		emitGet(c, 2); // dst addr
		emitGet(c, 1); // palOff
		emitGet(c, 0);
		emitMemOp(c, OP.I32_LOAD8_U, 0, srcOff);
		emitConst(c, 2);
		c.push(OP.I32_SHL, OP.I32_ADD);
		emitMemOp(c, OP.I32_LOAD, 2, 0);
		emitMemOp(c, OP.I32_STORE, 2, dstOff);
	};

	// end = src + (count & ~3)
	emitGet(c, 0);
	emitGet(c, 3);
	emitConst(c, ~3);
	c.push(OP.I32_AND, OP.I32_ADD);
	emitSet(c, 4);

	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_LT_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitPixel(0, 0);
	emitPixel(1, 4);
	emitPixel(2, 8);
	emitPixel(3, 12);
	emitGet(c, 0);
	emitConst(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 2);
	emitConst(c, 16);
	c.push(OP.I32_ADD);
	emitSet(c, 2);
	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);
	c.push(OP.END);

	// Tail for (count & 3)
	emitGet(c, 0);
	emitGet(c, 3);
	emitConst(c, 3);
	c.push(OP.I32_AND, OP.I32_ADD);
	emitSet(c, 4);

	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_LT_U, OP.IF, OP.BLOCK_VOID);
	c.push(OP.LOOP, OP.BLOCK_VOID);
	emitPixel(0, 0);
	emitGet(c, 0);
	emitConst(c, 1);
	c.push(OP.I32_ADD);
	emitSet(c, 0);
	emitGet(c, 2);
	emitConst(c, 4);
	c.push(OP.I32_ADD);
	emitSet(c, 2);
	emitGet(c, 0);
	emitGet(c, 4);
	c.push(OP.I32_LT_U, OP.BR_IF, 0);
	c.push(OP.END);
	c.push(OP.END);

	return encodeFuncBody(1, c);
}

export function buildDriverWasmBytes(): Uint8Array {
	const out: number[] = [
		0x00, 0x61, 0x73, 0x6D, // \0asm
		0x01, 0x00, 0x00, 0x00, // version 1
	];

	// Section 1: Type section
	const typeSec: number[] = [];
	pushU32(typeSec, 4);
	// Type 0: (i32, i32, i32) -> ()
	typeSec.push(OP.FUNC_TYPE, 3, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, 0);
	// Type 1: (i32, i32, i32, i32, i32, i32, i32) -> ()
	typeSec.push(
		OP.FUNC_TYPE,
		7,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		0,
	);
	// Type 2: (i32, i32, i32, i32) -> ()
	typeSec.push(OP.FUNC_TYPE, 4, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, OP.TYPE_I32, 0);
	// Type 3: (i32 x 8) -> ()
	typeSec.push(
		OP.FUNC_TYPE,
		8,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		OP.TYPE_I32,
		0,
	);
	pushSection(out, 1, typeSec);

	// Section 2: Import section (env.memory, min 1 page, unbounded max for dynamic growth)
	const importSec: number[] = [];
	pushU32(importSec, 1);
	pushStr(importSec, 'env');
	pushStr(importSec, 'memory');
	importSec.push(0x02, 0x00); // kind=memory, limits=min-only
	pushU32(importSec, 1);
	pushSection(out, 2, importSec);

	// Section 3: Function section
	const funcSec: number[] = [];
	pushU32(funcSec, 6);
	funcSec.push(0, 0, 0, 1, 2, 3);
	pushSection(out, 3, funcSec);

	// Section 7: Export section
	const exportSec: number[] = [];
	pushU32(exportSec, 6);
	const names = ['svgaBlit32', 'svgaBlit16', 'svgaBlit24', 'vgaBlitPlanar4', 'vgaBlitPal8', 'vgaBlitPlanar4Lut'];
	for (let i = 0; i < names.length; i++) {
		pushStr(exportSec, names[i]);
		exportSec.push(0x00); // kind=func
		pushU32(exportSec, i);
	}
	pushSection(out, 7, exportSec);

	// Section 10: Code section
	const codeSec: number[] = [];
	pushU32(codeSec, 6);
	const bodies = [
		buildSvgaBlit32Body(),
		buildSvgaBlit16Body(),
		buildSvgaBlit24Body(),
		buildVgaBlitPlanar4Body(),
		buildVgaBlitPal8Body(),
		buildVgaBlitPlanar4LutBody(),
	];
	for (let i = 0; i < bodies.length; i++) {
		const b = bodies[i];
		for (let j = 0; j < b.length; j++) codeSec.push(b[j]);
	}
	pushSection(out, 10, codeSec);

	return new Uint8Array(out);
}

let cachedModule: WebAssembly.Module | null = null;
let moduleCompileFailed = false;

function getCompiledModule(): WebAssembly.Module | null {
	if (cachedModule !== null) return cachedModule;
	if (moduleCompileFailed) return null;
	if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
		moduleCompileFailed = true;
		return null;
	}
	try {
		const bytes = buildDriverWasmBytes();
		cachedModule = new WebAssembly.Module(bytes as unknown as BufferSource);
		return cachedModule;
	} catch {
		moduleCompileFailed = true;
		return null;
	}
}

export class DriverWasmAccelerator {
	readonly memory: WebAssembly.Memory;
	readonly exports: DriverWasmExports;
	private cachedBuffer: ArrayBuffer;
	private planarLutBaseOff = -1;
	private readonly cachedPlanarPal16 = new Uint32Array(16);
	private planarPal2Valid = false;
	u8: Uint8Array;
	u32: Uint32Array;

	constructor(mod: WebAssembly.Module, initialPages = DEFAULT_INITIAL_PAGES) {
		this.memory = new WebAssembly.Memory({ initial: Math.max(1, initialPages) });
		const instance = new WebAssembly.Instance(mod, {
			env: { memory: this.memory },
		});
		const raw = instance.exports as unknown as DriverWasmExports;
		this.exports = {
			svgaBlit32: raw.svgaBlit32,
			svgaBlit16: raw.svgaBlit16,
			svgaBlit24: raw.svgaBlit24,
			vgaBlitPlanar4: raw.vgaBlitPlanar4,
			vgaBlitPlanar4Lut: raw.vgaBlitPlanar4Lut,
			vgaBlitPal8: raw.vgaBlitPal8,
		};
		this.cachedBuffer = this.memory.buffer;
		this.u8 = new Uint8Array(this.cachedBuffer);
		this.u32 = new Uint32Array(this.cachedBuffer);
	}

	invalidatePlanarLut(): void {
		this.planarLutBaseOff = -1;
		this.planarPal2Valid = false;
	}

	private maybeInvalidatePlanarLut(dstOff: number, byteLen: number): void {
		if (this.planarLutBaseOff < 0 || byteLen <= 0) return;
		const dstStart = dstOff >>> 0;
		const dstEnd = dstStart + byteLen;
		const lutStart = this.planarLutBaseOff;
		const lutEnd = lutStart + PLANAR_LUT_RESERVE_BYTES;
		if (dstEnd > lutStart && dstStart < lutEnd) {
			this.invalidatePlanarLut();
		}
	}

	ensureCapacity(byteLength: number): void {
		if (this.cachedBuffer !== this.memory.buffer) {
			this.cachedBuffer = this.memory.buffer;
			this.u8 = new Uint8Array(this.cachedBuffer);
			this.u32 = new Uint32Array(this.cachedBuffer);
			this.invalidatePlanarLut();
		}
		if (byteLength <= this.cachedBuffer.byteLength) return;
		const neededPages = Math.ceil((byteLength - this.cachedBuffer.byteLength) / WASM_PAGE_SIZE);
		this.memory.grow(neededPages);
		this.cachedBuffer = this.memory.buffer;
		this.u8 = new Uint8Array(this.cachedBuffer);
		this.u32 = new Uint32Array(this.cachedBuffer);
		this.invalidatePlanarLut();
	}

	svgaBlit32(srcOff: number, dstOff: number, count: number): void {
		if (count > 0) this.maybeInvalidatePlanarLut(dstOff, count * 4);
		this.exports.svgaBlit32(srcOff, dstOff, count);
	}

	svgaBlit16(srcOff: number, dstOff: number, count: number): void {
		if (count > 0) this.maybeInvalidatePlanarLut(dstOff, count * 4);
		this.exports.svgaBlit16(srcOff, dstOff, count);
	}

	svgaBlit24(srcOff: number, dstOff: number, count: number): void {
		if (count > 0) this.maybeInvalidatePlanarLut(dstOff, count * 4);
		this.exports.svgaBlit24(srcOff, dstOff, count);
	}

	vgaBlitPlanar4(
		plane0Off: number,
		plane1Off: number,
		plane2Off: number,
		plane3Off: number,
		palOff: number,
		dstOff: number,
		byteCount: number,
	): void {
		if (byteCount > 0) this.maybeInvalidatePlanarLut(dstOff, byteCount * 32);
		this.exports.vgaBlitPlanar4(plane0Off, plane1Off, plane2Off, plane3Off, palOff, dstOff, byteCount);
	}

	vgaBlitPal8(srcOff: number, palOff: number, dstOff: number, count: number): void {
		if (count > 0) this.maybeInvalidatePlanarLut(dstOff, count * 4);
		this.exports.vgaBlitPal8(srcOff, palOff, dstOff, count);
	}

	// Zero-allocation strip-chunked 32bpp BGRA -> RGBA blit from vram32 into out32.
	// Transforms in-place inside a 64 KiB L2-hot arena strip.
	blitSvga32Span(
		vram32: Uint32Array,
		src32: number,
		out32: Uint32Array,
		dst32: number,
		pixelCount: number,
	): void {
		if (pixelCount <= 0) return;
		const strip = Math.min(pixelCount, STRIP_PIXELS);
		this.ensureCapacity(strip * 4);
		const arena32 = this.u32;
		const fn = this.exports.svgaBlit32;
		let remaining = pixelCount;
		let s = src32;
		let d = dst32;
		while (remaining > 0) {
			const n = remaining < strip ? remaining : strip;
			arena32.set(vram32.subarray(s, s + n), 0);
			fn(0, 0, n);
			out32.set(arena32.subarray(0, n), d);
			s += n;
			d += n;
			remaining -= n;
		}
	}

	// Zero-allocation strip-chunked 24bpp BGR -> RGBA blit from vram into out32.
	blitSvga24Span(
		vram: Uint8Array,
		srcByte: number,
		out32: Uint32Array,
		dst32: number,
		pixelCount: number,
	): void {
		if (pixelCount <= 0) return;
		const strip = Math.min(pixelCount, STRIP_PIXELS);
		const dstOff = ((strip * 3 + 15) & ~15);
		this.ensureCapacity(dstOff + strip * 4);
		const arena8 = this.u8;
		const arena32 = this.u32;
		const dstOff32 = dstOff >>> 2;
		const fn = this.exports.svgaBlit24;
		let remaining = pixelCount;
		let s = srcByte;
		let d = dst32;
		while (remaining > 0) {
			const n = remaining < strip ? remaining : strip;
			arena8.set(vram.subarray(s, s + n * 3), 0);
			fn(0, dstOff, n);
			out32.set(arena32.subarray(dstOff32, dstOff32 + n), d);
			s += n * 3;
			d += n;
			remaining -= n;
		}
	}

	// Zero-allocation strip-chunked 16bpp RGB565 -> RGBA blit from vram into out32.
	blitSvga16Span(
		vram: Uint8Array,
		srcByte: number,
		out32: Uint32Array,
		dst32: number,
		pixelCount: number,
	): void {
		if (pixelCount <= 0) return;
		const strip = Math.min(pixelCount, STRIP_PIXELS);
		const dstOff = ((strip * 2 + 15) & ~15);
		this.ensureCapacity(dstOff + strip * 4);
		const arena8 = this.u8;
		const arena32 = this.u32;
		const dstOff32 = dstOff >>> 2;
		const fn = this.exports.svgaBlit16;
		let remaining = pixelCount;
		let s = srcByte;
		let d = dst32;
		while (remaining > 0) {
			const n = remaining < strip ? remaining : strip;
			arena8.set(vram.subarray(s, s + n * 2), 0);
			fn(0, dstOff, n);
			out32.set(arena32.subarray(dstOff32, dstOff32 + n), d);
			s += n * 2;
			d += n;
			remaining -= n;
		}
	}

	// Zero-allocation 8bpp paletted -> RGBA blit from srcBytes into out32.
	// Loads the 256-entry palette once at offset 0 (applying optional dacMask).
	blitPal8Span(
		srcBytes: Uint8Array,
		srcByte: number,
		palette32: Uint32Array,
		out32: Uint32Array,
		dst32: number,
		pixelCount: number,
		dacMask = 0xFF,
	): void {
		if (pixelCount <= 0) return;
		const strip = Math.min(pixelCount, STRIP_PIXELS);
		const palOff = 0;
		const srcOff = 1024; // 256 * 4
		const dstOff = (srcOff + strip + 15) & ~15;
		this.ensureCapacity(dstOff + strip * 4);
		const arena8 = this.u8;
		const arena32 = this.u32;
		if ((dacMask & 0xFF) === 0xFF) {
			arena32.set(palette32.subarray(0, 256), 0);
		} else {
			const m = dacMask & 0xFF;
			for (let i = 0; i < 256; i++) {
				arena32[i] = palette32[i & m];
			}
		}
		const dstOff32 = dstOff >>> 2;
		const fn = this.exports.vgaBlitPal8;
		let remaining = pixelCount;
		let s = srcByte;
		let d = dst32;
		while (remaining > 0) {
			const n = remaining < strip ? remaining : strip;
			arena8.set(srcBytes.subarray(s, s + n), srcOff);
			fn(srcOff, palOff, dstOff, n);
			out32.set(arena32.subarray(dstOff32, dstOff32 + n), d);
			s += n;
			d += n;
			remaining -= n;
		}
	}

	// Zero-allocation 4-plane EGA/VGA planar -> RGBA blit into out32.
	// Uses a 256-entry SPREAD LUT and cached 256-entry u64 paired-color table placed
	// at the top of the arena so direct low-offset callers never collide with it.
	// Handles 64 KiB plane wrap-around when startAddr + byteCount > 65536.
	blitVgaPlanar4Frame(
		planes: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array],
		startAddr: number,
		byteCount: number,
		pal16: Uint32Array,
		out32: Uint32Array,
	): void {
		if (byteCount <= 0) return;
		const planeStride = (byteCount + 15) & ~15;
		const p0Off = 0;
		const p1Off = p0Off + planeStride;
		const p2Off = p1Off + planeStride;
		const p3Off = p2Off + planeStride;
		const dstOff = p3Off + planeStride;
		const pixelCount = byteCount * 8;
		this.ensureCapacity(dstOff + pixelCount * 4 + PLANAR_LUT_RESERVE_BYTES);

		const arena8 = this.u8;
		const arena32 = this.u32;
		const spreadOff = (this.cachedBuffer.byteLength - PLANAR_LUT_RESERVE_BYTES) & ~15;
		const pal2Off = spreadOff + 1024;

		if (this.planarLutBaseOff !== spreadOff) {
			const spreadIdx = spreadOff >>> 2;
			for (let b = 0; b < 256; b++) {
				const v =
					(((b >> 7) & 1) << 24) | (((b >> 6) & 1) << 28) |
					(((b >> 5) & 1) << 16) | (((b >> 4) & 1) << 20) |
					(((b >> 3) & 1) << 8) | (((b >> 2) & 1) << 12) |
					(((b >> 1) & 1) << 0) | (((b >> 0) & 1) << 4);
				arena32[spreadIdx + b] = v >>> 0;
			}
			this.planarLutBaseOff = spreadOff;
			this.planarPal2Valid = false;
		}

		let palChanged = !this.planarPal2Valid;
		if (!palChanged) {
			for (let i = 0; i < 16; i++) {
				if (this.cachedPlanarPal16[i] !== pal16[i]) {
					palChanged = true;
					break;
				}
			}
		}
		if (palChanged) {
			for (let i = 0; i < 16; i++) this.cachedPlanarPal16[i] = pal16[i];
			const pal2Idx = pal2Off >>> 2;
			for (let c0 = 0; c0 < 16; c0++) {
				const lo = pal16[c0];
				for (let c1 = 0; c1 < 16; c1++) {
					const idx = pal2Idx + ((c0 | (c1 << 4)) << 1);
					arena32[idx] = lo;
					arena32[idx + 1] = pal16[c1];
				}
			}
			this.planarPal2Valid = true;
		}

		const start = startAddr & 0xFFFF;
		if (start + byteCount <= 0x10000) {
			arena8.set(planes[0].subarray(start, start + byteCount), p0Off);
			arena8.set(planes[1].subarray(start, start + byteCount), p1Off);
			arena8.set(planes[2].subarray(start, start + byteCount), p2Off);
			arena8.set(planes[3].subarray(start, start + byteCount), p3Off);
		} else {
			const first = 0x10000 - start;
			const second = byteCount - first;
			arena8.set(planes[0].subarray(start, 0x10000), p0Off);
			arena8.set(planes[0].subarray(0, second), p0Off + first);
			arena8.set(planes[1].subarray(start, 0x10000), p1Off);
			arena8.set(planes[1].subarray(0, second), p1Off + first);
			arena8.set(planes[2].subarray(start, 0x10000), p2Off);
			arena8.set(planes[2].subarray(0, second), p2Off + first);
			arena8.set(planes[3].subarray(start, 0x10000), p3Off);
			arena8.set(planes[3].subarray(0, second), p3Off + first);
		}

		this.exports.vgaBlitPlanar4Lut(p0Off, p1Off, p2Off, p3Off, spreadOff, pal2Off, dstOff, byteCount);
		const dstOff32 = dstOff >>> 2;
		out32.set(arena32.subarray(dstOff32, dstOff32 + pixelCount), 0);
	}
}

let singletonAccelerator: DriverWasmAccelerator | null | undefined;
let acceleratorEnabled = true;

export function createDriverWasm(initialPages = DEFAULT_INITIAL_PAGES): DriverWasmAccelerator | null {
	const mod = getCompiledModule();
	if (mod === null) return null;
	try {
		return new DriverWasmAccelerator(mod, initialPages);
	} catch {
		return null;
	}
}

export function getDriverWasm(): DriverWasmAccelerator | null {
	if (!acceleratorEnabled) return null;
	if (singletonAccelerator !== undefined) return singletonAccelerator;
	singletonAccelerator = createDriverWasm(DEFAULT_INITIAL_PAGES);
	return singletonAccelerator;
}

export function setDriverWasmEnabled(enabled: boolean): void {
	acceleratorEnabled = enabled;
}

export function isDriverWasmEnabled(): boolean {
	return acceleratorEnabled;
}
