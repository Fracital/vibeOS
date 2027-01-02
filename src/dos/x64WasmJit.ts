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
	TYPE_F32: 0x7D,
	TYPE_F64: 0x7C,
	TYPE_V128: 0x7B,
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
	RETURN_CALL_INDIRECT: 0x13,
	DROP: 0x1A,
	SELECT: 0x1B,
	LOCAL_GET: 0x20,
	LOCAL_SET: 0x21,
	LOCAL_TEE: 0x22,
	GLOBAL_GET: 0x23,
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
	F32_CONST: 0x43,
	F64_CONST: 0x44,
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
	F32_EQ: 0x5B,
	F32_NE: 0x5C,
	F32_LT: 0x5D,
	F32_GT: 0x5E,
	F32_LE: 0x5F,
	F32_GE: 0x60,
	F64_EQ: 0x61,
	F64_NE: 0x62,
	F64_LT: 0x63,
	F64_GT: 0x64,
	F64_LE: 0x65,
	F64_GE: 0x66,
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
	I64_DIV_S: 0x7F,
	I64_DIV_U: 0x80,
	I64_REM_S: 0x81,
	I64_REM_U: 0x82,
	I64_AND: 0x83,
	I64_OR: 0x84,
	I64_XOR: 0x85,
	I64_SHL: 0x86,
	I64_SHR_S: 0x87,
	I64_SHR_U: 0x88,
	I64_ROTL: 0x89,
	I64_ROTR: 0x8A,
	F32_TRUNC: 0x8F,
	F32_NEAREST: 0x90,
	F32_SQRT: 0x91,
	F32_ADD: 0x92,
	F32_SUB: 0x93,
	F32_MUL: 0x94,
	F32_DIV: 0x95,
	F64_FLOOR: 0x9C,
	F64_TRUNC: 0x9D,
	F64_NEAREST: 0x9E,
	F64_SQRT: 0x9F,
	F64_ADD: 0xA0,
	F64_SUB: 0xA1,
	F64_MUL: 0xA2,
	F64_DIV: 0xA3,
	I32_WRAP_I64: 0xA7,
	I64_EXTEND_I32_S: 0xAC,
	I64_EXTEND_I32_U: 0xAD,
	F32_CONVERT_I32_S: 0xB2,
	F32_CONVERT_I64_S: 0xB4,
	F32_DEMOTE_F64: 0xB6,
	F64_CONVERT_I32_S: 0xB7,
	F64_CONVERT_I64_S: 0xB9,
	F64_PROMOTE_F32: 0xBB,
	I32_REINTERPRET_F32: 0xBC,
	I64_REINTERPRET_F64: 0xBD,
	F32_REINTERPRET_I32: 0xBE,
	F64_REINTERPRET_I64: 0xBF,
	MISC_PREFIX: 0xFC,
	SIMD_PREFIX: 0xFD,
	I32_TRUNC_SAT_F64_S: 0x02,
	I64_TRUNC_SAT_F64_S: 0x06,
	MEMORY_COPY: 0x0A,
	MEMORY_FILL: 0x0B,
} as const;

const SIMD = {
	V128_LOAD: 0x00,
	V128_STORE: 0x0B,
	I8X16_SHUFFLE: 0x0D,
	I8X16_SWIZZLE: 0x0E,
	I8X16_SPLAT: 0x0F,
	I16X8_SPLAT: 0x10,
	I32X4_SPLAT: 0x11,
	I64X2_SPLAT: 0x12,
	F32X4_SPLAT: 0x13,
	F64X2_SPLAT: 0x14,
	I16X8_EXTRACT_LANE_U: 0x19,
	I16X8_REPLACE_LANE: 0x1A,
	I32X4_EXTRACT_LANE: 0x1B,
	I32X4_REPLACE_LANE: 0x1C,
	I64X2_EXTRACT_LANE: 0x1D,
	I64X2_REPLACE_LANE: 0x1E,
	I8X16_EQ: 0x23,
	I8X16_GT_S: 0x25,
	I16X8_EQ: 0x2D,
	I16X8_GT_S: 0x2F,
	I32X4_EQ: 0x37,
	I32X4_GT_S: 0x39,
	F32X4_EQ: 0x41,
	F32X4_NE: 0x42,
	F32X4_LT: 0x43,
	F32X4_GT: 0x44,
	F32X4_LE: 0x45,
	F64X2_EQ: 0x47,
	F64X2_NE: 0x48,
	F64X2_LT: 0x49,
	F64X2_GT: 0x4A,
	F64X2_LE: 0x4B,
	V128_NOT: 0x4D,
	V128_AND: 0x4E,
	V128_ANDNOT: 0x4F,
	V128_OR: 0x50,
	V128_XOR: 0x51,
	V128_BITSELECT: 0x52,
	V128_ANY_TRUE: 0x53,
	F32X4_DEMOTE_F64X2_ZERO: 0x5E,
	F64X2_PROMOTE_LOW_F32X4: 0x5F,
	I8X16_BITMASK: 0x64,
	I8X16_NARROW_I16X8_S: 0x65,
	I8X16_NARROW_I16X8_U: 0x66,
	F32X4_TRUNC: 0x69,
	F32X4_NEAREST: 0x6A,
	I8X16_ADD: 0x6E,
	I8X16_ADD_SAT_S: 0x6F,
	I8X16_ADD_SAT_U: 0x70,
	I8X16_SUB: 0x71,
	I8X16_SUB_SAT_S: 0x72,
	I8X16_SUB_SAT_U: 0x73,
	I8X16_MIN_S: 0x76,
	I8X16_MIN_U: 0x77,
	I8X16_MAX_S: 0x78,
	I8X16_MAX_U: 0x79,
	F64X2_TRUNC: 0x7A,
	I8X16_AVGR_U: 0x7B,
	I16X8_NARROW_I32X4_S: 0x85,
	I16X8_NARROW_I32X4_U: 0x86,
	I16X8_EXTEND_LOW_I8X16_U: 0x89,
	I16X8_SHL: 0x8B,
	I16X8_SHR_S: 0x8C,
	I16X8_SHR_U: 0x8D,
	I16X8_ADD: 0x8E,
	I16X8_ADD_SAT_S: 0x8F,
	I16X8_ADD_SAT_U: 0x90,
	I16X8_SUB: 0x91,
	I16X8_SUB_SAT_S: 0x92,
	I16X8_SUB_SAT_U: 0x93,
	F64X2_NEAREST: 0x94,
	I16X8_MUL: 0x95,
	I16X8_MIN_S: 0x96,
	I16X8_MIN_U: 0x97,
	I16X8_MAX_S: 0x98,
	I16X8_MAX_U: 0x99,
	I16X8_AVGR_U: 0x9B,
	I32X4_BITMASK: 0xA4,
	I32X4_SHL: 0xAB,
	I32X4_SHR_S: 0xAC,
	I32X4_SHR_U: 0xAD,
	I32X4_ADD: 0xAE,
	I32X4_SUB: 0xB1,
	I32X4_MUL: 0xB5,
	I32X4_MIN_S: 0xB6,
	I32X4_MIN_U: 0xB7,
	I32X4_MAX_S: 0xB8,
	I32X4_MAX_U: 0xB9,
	I64X2_BITMASK: 0xC4,
	I64X2_SHL: 0xCB,
	I64X2_SHR_U: 0xCD,
	I64X2_ADD: 0xCE,
	I64X2_SUB: 0xD1,
	F32X4_SQRT: 0xE3,
	F32X4_ADD: 0xE4,
	F32X4_SUB: 0xE5,
	F32X4_MUL: 0xE6,
	F32X4_DIV: 0xE7,
	F64X2_SQRT: 0xEF,
	F64X2_ADD: 0xF0,
	F64X2_SUB: 0xF1,
	F64X2_MUL: 0xF2,
	F64X2_DIV: 0xF3,
	I32X4_TRUNC_SAT_F32X4_S: 0xF8,
	F32X4_CONVERT_I32X4_S: 0xFA,
	I32X4_TRUNC_SAT_F64X2_S_ZERO: 0xFC,
	F64X2_CONVERT_LOW_I32X4_S: 0xFE,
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
	HLE_CALL: 8, // (rip: i64) -> i32 (direct guest HRT trap 0xFE 0x38 0xC0)
	AUX: 9, // (op: i32, arg: i32) -> i32 (AES-NI, RDRAND, VERR/VERW, CR write, RDMSR)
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
	CR8: 176,            // i64 (APIC TPR / IRQL, 4-bit value)
	EXECUTED: 184,       // i32 (accumulated instructions across tail-called blocks before spill)
	TSC: 192,            // i64 (base TSC at burst entry)
	TSC_AUX: 200,        // i64 (IA32_TSC_AUX for RDTSCP)
	KERNEL_GS_BASE: 208, // i64 (IA32_KERNEL_GS_BASE for SWAPGS)
	MXCSR: 216,          // i32 (MXCSR for LDMXCSR/STMXCSR)
	XMM_SYNCED: 220,     // i32 (1 when xmmStateU64 matches engine.xmm)
	YMM_ZERO_MASK: 224,  // i32 bitmask: bit r set when VEX L=0 / VZEROUPPER zeroed YMM[r] bits 255:128
	YMM_SYNCED: 228,     // i32 (1 when ymmHiStateU8 matches engine.ymmHi)
	XMM: 256,            // 16 * 16 = 256 bytes (XMM0..XMM15, 32 x i64)
	YMM_HI: 12800,       // 16 * 16 = 256 bytes (YMM0..YMM15 bits 255:128, free gap 12800..16383)
	CR0: 14080,          // i64
	CR2: 14088,          // i64
	CR3: 14096,          // i64
	CR4: 14104,          // i64
	SREG_SEL: 14112,     // 8 * u16 = 16 bytes (ES, CS, SS, DS, FS, GS, 0, 0)
	AES_SCRATCH: 14128,  // 32 bytes, 16-byte aligned ([0..15] state/dst, [16..31] key/src)
} as const;

const RCP_DELTA_OFF = 13056; // 1024 bytes (4096 x 2-bit deltas for exact rcp32Bits)
const RCP_DELTA_B64 =
	'CgBQVQoAUFUKAFBVCgAKAFBVUFVQBVBVCABQAFABUAVQBVAFUAFQABAAAABQBVAAVRVQAVUVUABRBRAAUAAIqKIgAASCABAU' +
	'giAABARFUVUCQBAEBEFRFBRFURQURVEUBEEQBAAAAIAEQRAAFEUQBBRFEAQUQQCABAEIohVFEIAiABFRIhARVSIQEVEiABAR' +
	'ABFVVSIAABEAERERABEREQAREREAEQAARFVVEQARAQBEERERRFUREUVVERFEFREBggBBFBBEUVWCAEAQAARBFBAEURQQBEEU' +
	'AABBEIIAAAAQBEEQAAAAAAAAAAAQBEEAEARBABAEAAAAAAiCFEVBAAoIAAQCAQEFQEFBRUBBQUVAQUFFQEEBBQABAARUUVFF' +
	'QAEBBFBRQQUAAAggAAEAIAABACAAAQggAAAooFRBAQQAAFAAFUBVVIAAQAAQAFQAFABVABUAVQAVAFQAFABQAAAAAAIVQFUA' +
	'FAAAABUAVQCAAACqFQAAChUAAAIVAAACAAAAQAAAAABAVVVVAAAAVQAAAAAAAABAVVVVVQAAAAAAAAAAAAAAAAAAAAAAAAAA' +
	'AAAAAFVVVVUVAAAAAAAAAAAQAAAAUFVVqAoAAAAAAAAAUAEAAFAFAABQBQAAUAEAAAAAAIAKAAAAUFUAABAAAAVQVQEAEAAA' +
	'AVAFAAAKAKhABVAVQBVQVSoACgAqAAoAQBVQFUAFUAVAAVAAAAAAAEFVUAVAARAAIAAKoEABEABBFVABAAAIgEAAAABABRAA' +
	'CCAAAAggAAAIIAAACCCAAFBBBRVQQAEFEEAAAQgggABQQAEFAACAAFBBAQEAIICAUEAAAFFBAQUAIKCgEACAgAAQEBAAUFBQ' +
	'QFBQEAAQEBAAEBAQIAAAACAICAhBUFBQABAQACAACAhAUBAQIAAICEAQEAAgCAgKABAACEFQEAAAAEAQAARBUBAEQVEQBEVR' +
	'EARFURAERVEQBEFREARBEAAAQBAAAAAACIIgCBAEQRAAAAAAURRFURAAAAAIgiAIogiCAAAQABAEUQRRggCCAAAAABAAEAQQ' +
	'BBEEUQRRFFGCCIIIggiCAIIIggiCCIIIFFEEUQQRBBEEEAQQAAAAAIAAAggUUUQRBBBAAIAAAggEEUQQAAAACAQRRBAAAAII' +
	'BBFAAIAIIogEAAAIBBFAABVRRBCAACKIBAAACAQQAAAiAogAIgAIACIACAAiAAgAIgCIACICiAhERBERREQQEQBEABAAAAAA' +
	'IgCICEREEBEAQAAAIgCIiEREABAAAIgARAQAEQCAiABEBAAQAICIiEAEAABEBBERAICIiEAEAABEBAAAVBUREQCAiIgAgIiI' +
	'RAQAAEQEAABEBAAARAQAAA==';
const RCP_DELTA_BYTES: Uint8Array = (() => {
	const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	const out = new Uint8Array(1024);
	let o = 0;
	for (let i = 0; i < RCP_DELTA_B64.length && o < 1024; i += 4) {
		const a = B64.indexOf(RCP_DELTA_B64[i]);
		const b = B64.indexOf(RCP_DELTA_B64[i + 1]);
		const c = RCP_DELTA_B64[i + 2] === '=' ? -1 : B64.indexOf(RCP_DELTA_B64[i + 2]);
		const d = RCP_DELTA_B64[i + 3] === '=' ? -1 : B64.indexOf(RCP_DELTA_B64[i + 3]);
		out[o++] = ((a << 2) | (b >>> 4)) & 0xFF;
		if (c >= 0 && o < 1024) out[o++] = (((b & 15) << 4) | (c >>> 2)) & 0xFF;
		if (d >= 0 && o < 1024) out[o++] = (((c & 3) << 6) | d) & 0xFF;
	}
	return out;
})();

// Precomputed FIPS-197 AES lookup tables for zero-allocation AES-NI execution in WASM JIT.
const AES_SBOX = new Uint8Array([
	0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
	0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
	0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
	0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
	0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
	0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
	0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
	0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
	0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
	0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
	0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
	0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
	0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
	0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
	0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
	0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);
const AES_INV_SBOX = new Uint8Array(256);
const AES_TE0 = new Uint32Array(256);
const AES_TE1 = new Uint32Array(256);
const AES_TE2 = new Uint32Array(256);
const AES_TE3 = new Uint32Array(256);
const AES_TD0 = new Uint32Array(256);
const AES_TD1 = new Uint32Array(256);
const AES_TD2 = new Uint32Array(256);
const AES_TD3 = new Uint32Array(256);
const AES_IMC0 = new Uint32Array(256);
const AES_IMC1 = new Uint32Array(256);
const AES_IMC2 = new Uint32Array(256);
const AES_IMC3 = new Uint32Array(256);
(() => {
	const xt = (x: number): number => ((x << 1) ^ ((x & 0x80) !== 0 ? 0x1b : 0)) & 0xFF;
	for (let i = 0; i < 256; i++) {
		const s = AES_SBOX[i];
		AES_INV_SBOX[s] = i;
		const s2 = xt(s);
		const s3 = s2 ^ s;
		AES_TE0[i] = ((s3 << 24) | (s << 16) | (s << 8) | s2) >>> 0;
		AES_TE1[i] = ((s << 24) | (s << 16) | (s2 << 8) | s3) >>> 0;
		AES_TE2[i] = ((s << 24) | (s2 << 16) | (s3 << 8) | s) >>> 0;
		AES_TE3[i] = ((s2 << 24) | (s3 << 16) | (s << 8) | s) >>> 0;
	}
	for (let i = 0; i < 256; i++) {
		const is = AES_INV_SBOX[i];
		const is2 = xt(is), is4 = xt(is2), is8 = xt(is4);
		const is9 = is8 ^ is, isB = is9 ^ is2, isD = is9 ^ is4, isE = is8 ^ is4 ^ is2;
		AES_TD0[i] = ((isB << 24) | (isD << 16) | (is9 << 8) | isE) >>> 0;
		AES_TD1[i] = ((isD << 24) | (is9 << 16) | (isE << 8) | isB) >>> 0;
		AES_TD2[i] = ((is9 << 24) | (isE << 16) | (isB << 8) | isD) >>> 0;
		AES_TD3[i] = ((isE << 24) | (isB << 16) | (isD << 8) | is9) >>> 0;
		const c2 = xt(i), c4 = xt(c2), c8 = xt(c4);
		const c9 = c8 ^ i, cB = c9 ^ c2, cD = c9 ^ c4, cE = c8 ^ c4 ^ c2;
		AES_IMC0[i] = ((cB << 24) | (cD << 16) | (c9 << 8) | cE) >>> 0;
		AES_IMC1[i] = ((cD << 24) | (c9 << 16) | (cE << 8) | cB) >>> 0;
		AES_IMC2[i] = ((c9 << 24) | (cE << 16) | (cB << 8) | cD) >>> 0;
		AES_IMC3[i] = ((cE << 24) | (cB << 16) | (cD << 8) | c9) >>> 0;
	}
})();

const SMC_BAILOUT = { isSmcBailout: true };

const TLB_SLOTS = 1024;
const TLB_MASK = TLB_SLOTS - 1;
const TLB_VPN_OFF = 512;          // 1024 * 8 = 8192 bytes (i64 VPN) -> 512..8703
const TLB_PHYS_FLAGS_OFF = 8704;  // 1024 * 4 = 4096 bytes (u32 physPage | flags) -> 8704..12799

// In-WASM direct-mapped tail-call block dispatch table inside metaBase (16384..65535).
// Each slot holds (startRip: i64, taggedTableIdx: i32) where bit 31 = isUser and 0 = empty.
const DISPATCH_SLOTS = 4096;
const DISPATCH_MASK = DISPATCH_SLOTS - 1;
const DISPATCH_RIP_OFF = 16384; // 4096 * 8 = 32768 bytes -> 16384..49151
const DISPATCH_IDX_OFF = 49152; // 4096 * 4 = 16384 bytes -> 49152..65535

// Keep funcTable fixed-size so V8 never runs WebAssemblyTableGrow / NewWasmDispatchTable
// across thousands of live instances (O(instances * tableLength) heap blowup).
// Overflow blocks compile with useTailCall=false and omit the table import entirely.
const FUNC_TABLE_INIT = 1024;
const FUNC_TABLE_MAX = 1024;

const HAS_WASM_TAIL_CALL = (() => {
	try {
		const probe = new Uint8Array([
			0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00,
			0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7F,
			0x03, 0x02, 0x01, 0x00,
			0x04, 0x04, 0x01, 0x70, 0x00, 0x01,
			0x0A, 0x09, 0x01, 0x07, 0x00, 0x41, 0x00, 0x13, 0x00, 0x00, 0x0B,
		]);
		return WebAssembly.validate(probe);
	} catch {
		return false;
	}
})();

const HAS_WASM_SIMD = (() => {
	try {
		const probe = new Uint8Array([
			0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00,
			0x01, 0x07, 0x01, 0x60, 0x02, 0x7B, 0x7B, 0x01, 0x7B,
			0x03, 0x02, 0x01, 0x00,
			0x0A, 0x0D, 0x01, 0x0B, 0x00, 0x20, 0x00, 0x20, 0x01, 0xFD, 0x4E, 0xFD, 0x89, 0x01, 0x0B,
		]);
		return WebAssembly.validate(probe);
	} catch {
		return false;
	}
})();

const FAST_BLOCK_SLOTS = 65536;
const FAST_BLOCK_MASK = FAST_BLOCK_SLOTS - 1;
const EXEC_TLB_SLOTS = 4096;
const EXEC_TLB_MASK = EXEC_TLB_SLOTS - 1;
const HIT_TABLE_SLOTS = 65536;
const HIT_TABLE_MASK = HIT_TABLE_SLOTS - 1;

const X64_TLB_READ = 1;
const X64_TLB_WRITE = 2;
const X64_TLB_USER = 4;

// Fixed locals in compiled function `(param maxInstrs: i32, prevExec: i32) -> (result i32)`.
const LOC = {
	MAX_INSTRS: 0, // param i32
	PREV_EXEC: 1,  // param i32
	// i64 locals: 2..29 (28 i64 locals)
	RAX: 2,        // 2..17 = RAX..R15
	RFLAGS: 18,
	NEXT_RIP: 19,
	TMP_A: 20,
	TMP_B: 21,
	TMP_RES: 22,
	TMP_ADDR: 23,
	MEM_ADDR: 24,
	MEM_VAL: 25,
	MEM_VPN: 26,
	FS_BASE: 27,
	GS_BASE: 28,
	TMP_C: 29,
	// i32 locals: 30..33 (4 i32 locals)
	ITERS: 30,
	TMP_I32: 31,
	MEM_PHYS: 32,
	TLB_SLOT: 33,
	// f32 locals: 34..35 (2 f32 locals)
	TMP_F32_A: 34,
	TMP_F32_B: 35,
	// f64 locals: 36..37 (2 f64 locals)
	TMP_F64_A: 36,
	TMP_F64_B: 37,
	// v128 locals: 38..39 (2 v128 locals, declared when HAS_WASM_SIMD)
	TMP_V128_A: 38,
	TMP_V128_B: 39,
	I64_COUNT: 28,
	I32_COUNT: 4,
	F32_COUNT: 2,
	F64_COUNT: 2,
	V128_COUNT: 2,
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
const MAX_CACHE_BLOCKS = 98304;
const MAX_LOOP_INSTRS = 131072;

// Tracks which X64WasmJit instance currently owns a given (wasmMemory, metaBase) TLB region
// so SMP CPUs with dedicated metaBase pages never flush each other, while shared metaBase stays coherent.
const activeMetaTlbOwner = new WeakMap<WebAssembly.Memory, Map<number, X64WasmJit>>();

interface SharedCompiledX64Module {
	physStart: bigint;
	physStartNum: number;
	physPage: bigint;
	secondPhysPage: bigint;
	byteLen: number;
	codeBytes: Uint8Array;
	startRip: bigint;
	endRip: bigint;
	instrCount: number;
	isSelfLoop: boolean;
	isUser: boolean;
	usesXmm: boolean;
	usesYmm: boolean;
	usesAvx: boolean;
	memPages: number;
	isShared: boolean;
	inlineMem: boolean;
	useTailCall: boolean;
	targetRip: bigint;
	fallthroughRip: bigint;
	exportName: string;
	mod: WebAssembly.Module;
}

const COHERENCY_BITMAP_PAGES = 1048576; // 4 GiB / 4 KiB pages

// Machine-wide coherency domain shared by all X64WasmJit instances that execute from the same
// physical RAM so any CPU's write to a compiled code page invalidates every CPU's cached blocks,
// prevents other CPUs from keeping writable TLB entries for compiled code pages, and shares
// compiled WebAssembly.Module objects across SMP CPUs.
export class X64JitCoherencyDomain {
	private readonly members = new Set<X64WasmJit>();
	private readonly pageRefCounts = new Map<bigint, number>();
	private readonly sharedModules = new Map<number, SharedCompiledX64Module[]>();
	private readonly sharedModulesByPage = new Map<bigint, Set<SharedCompiledX64Module>>();
	private readonly codePageBits = new Uint32Array(COHERENCY_BITMAP_PAGES >>> 5);
	private highCodePages = 0;
	private sharedModuleCount = 0;
	private smcEpoch = 0;

	private markBitmap(page: bigint): void {
		if (page >= 0n && page < BigInt(COHERENCY_BITMAP_PAGES) << 12n) {
			const pn = Number(page >> 12n);
			this.codePageBits[pn >>> 5] |= 1 << (pn & 31);
		} else {
			this.highCodePages++;
		}
	}

	private maybeUnmarkBitmap(page: bigint): void {
		if (this.pageRefCounts.has(page) || this.sharedModulesByPage.has(page)) return;
		if (page >= 0n && page < BigInt(COHERENCY_BITMAP_PAGES) << 12n) {
			const pn = Number(page >> 12n);
			this.codePageBits[pn >>> 5] &= ~(1 << (pn & 31));
		} else if (this.highCodePages > 0) {
			this.highCodePages--;
		}
	}

	get hasCompiledCode(): boolean {
		return this.pageRefCounts.size > 0;
	}

	getSmcEpoch(): number {
		return this.smcEpoch;
	}

	hasSharedPhys(physStart: bigint): boolean {
		return this.sharedModules.has(Number(physStart));
	}

	isCodePage(physPage: bigint): boolean {
		return this.pageRefCounts.has(physPage);
	}

	register(jit: X64WasmJit): void {
		this.members.add(jit);
	}

	unregister(jit: X64WasmJit): void {
		this.members.delete(jit);
	}

	markCodePage(physPage: bigint): void {
		const prev = this.pageRefCounts.get(physPage) ?? 0;
		this.pageRefCounts.set(physPage, prev + 1);
		if (prev === 0) {
			this.markBitmap(physPage);
			for (const member of this.members) {
				member.clearTlbWriteForPhysPage(physPage);
			}
		}
	}

	unmarkCodePage(physPage: bigint): void {
		const prev = this.pageRefCounts.get(physPage);
		if (prev === undefined) return;
		if (prev <= 1) {
			this.pageRefCounts.delete(physPage);
			this.maybeUnmarkBitmap(physPage);
		} else {
			this.pageRefCounts.set(physPage, prev - 1);
		}
	}

	private deleteSharedModule(entry: SharedCompiledX64Module): void {
		const list = this.sharedModules.get(entry.physStartNum);
		if (list !== undefined) {
			const idx = list.indexOf(entry);
			if (idx >= 0) {
				list.splice(idx, 1);
				this.sharedModuleCount--;
				if (list.length === 0) {
					this.sharedModules.delete(entry.physStartNum);
				}
			}
		}
		const s1 = this.sharedModulesByPage.get(entry.physPage);
		if (s1) {
			s1.delete(entry);
			if (s1.size === 0) {
				this.sharedModulesByPage.delete(entry.physPage);
				this.maybeUnmarkBitmap(entry.physPage);
			}
		}
		if (entry.secondPhysPage >= 0n && entry.secondPhysPage !== entry.physPage) {
			const s2 = this.sharedModulesByPage.get(entry.secondPhysPage);
			if (s2) {
				s2.delete(entry);
				if (s2.size === 0) {
					this.sharedModulesByPage.delete(entry.secondPhysPage);
					this.maybeUnmarkBitmap(entry.secondPhysPage);
				}
			}
		}
	}

	lookupSharedModule(
		physStartNum: number,
		startRip: bigint,
		isUser: boolean,
		secondPhysPage: bigint,
		memPages: number,
		isShared: boolean,
		inlineMem: boolean,
		useTailCall: boolean,
		codeBuf: Uint8Array,
	): SharedCompiledX64Module | undefined {
		const list = this.sharedModules.get(physStartNum);
		if (list === undefined) return undefined;
		for (let i = 0; i < list.length; i++) {
			const entry = list[i];
			if (
				entry.startRip !== startRip ||
				entry.isUser !== isUser ||
				entry.secondPhysPage !== secondPhysPage ||
				entry.memPages !== memPages ||
				entry.isShared !== isShared ||
				entry.inlineMem !== inlineMem ||
				entry.useTailCall !== useTailCall
			) {
				continue;
			}
			const len = entry.byteLen;
			const expected = entry.codeBytes;
			let match = true;
			for (let j = 0; j < len; j++) {
				if (codeBuf[j] !== expected[j]) {
					match = false;
					break;
				}
			}
			if (!match) {
				this.deleteSharedModule(entry);
				return undefined;
			}
			return entry;
		}
		return undefined;
	}

	getCodePageBits(): Uint32Array {
		return this.codePageBits;
	}

	getMemberCount(): number {
		return this.members.size;
	}

	storeSharedModule(entry: SharedCompiledX64Module, expectedEpoch: number): void {
		if (this.smcEpoch !== expectedEpoch) return;
		if (this.sharedModuleCount >= MAX_CACHE_BLOCKS) {
			let toEvict = MAX_CACHE_BLOCKS >>> 2;
			for (const list of this.sharedModules.values()) {
				for (const old of [...list]) {
					if (toEvict-- <= 0) break;
					this.deleteSharedModule(old);
				}
				if (toEvict <= 0) break;
			}
		}
		let list = this.sharedModules.get(entry.physStartNum);
		if (list === undefined) {
			list = [entry];
			this.sharedModules.set(entry.physStartNum, list);
		} else {
			for (let i = 0; i < list.length; i++) {
				const prev = list[i];
				if (
					prev.startRip === entry.startRip &&
					prev.isUser === entry.isUser &&
					prev.memPages === entry.memPages &&
					prev.isShared === entry.isShared &&
					prev.inlineMem === entry.inlineMem &&
					prev.useTailCall === entry.useTailCall
				) {
					this.deleteSharedModule(prev);
					break;
				}
			}
			list = this.sharedModules.get(entry.physStartNum);
			if (list === undefined) {
				list = [entry];
				this.sharedModules.set(entry.physStartNum, list);
			} else {
				list.push(entry);
			}
		}
		this.sharedModuleCount++;
		let s1 = this.sharedModulesByPage.get(entry.physPage);
		if (!s1) {
			s1 = new Set();
			this.sharedModulesByPage.set(entry.physPage, s1);
			this.markBitmap(entry.physPage);
		}
		s1.add(entry);
		if (entry.secondPhysPage >= 0n && entry.secondPhysPage !== entry.physPage) {
			let s2 = this.sharedModulesByPage.get(entry.secondPhysPage);
			if (!s2) {
				s2 = new Set();
				this.sharedModulesByPage.set(entry.secondPhysPage, s2);
				this.markBitmap(entry.secondPhysPage);
			}
			s2.add(entry);
		}
	}

	clearSharedModules(): void {
		this.sharedModules.clear();
		this.sharedModulesByPage.clear();
		this.sharedModuleCount = 0;
		this.smcEpoch++;
		this.codePageBits.fill(0);
		this.highCodePages = 0;
		for (const page of this.pageRefCounts.keys()) {
			this.markBitmap(page);
		}
	}

	isCodePageNum(pageNum: number): boolean {
		if (pageNum >= 0 && pageNum < COHERENCY_BITMAP_PAGES) {
			return (this.codePageBits[pageNum >>> 5] & (1 << (pageNum & 31))) !== 0;
		}
		if (this.highCodePages === 0) return false;
		return this.isCodePage(BigInt(pageNum) * 4096n);
	}

	hasSharedPhysNum(paddrNum: number): boolean {
		if (this.sharedModuleCount === 0) return false;
		const pageNum = paddrNum < 0x100000000 ? (paddrNum >>> 12) : Math.floor(paddrNum / 4096);
		if (!this.isCodePageNum(pageNum)) return false;
		return this.sharedModules.has(paddrNum);
	}

	invalidateCodePageNum(pageNum: number): void {
		if (pageNum >= 0 && pageNum < COHERENCY_BITMAP_PAGES) {
			if ((this.codePageBits[pageNum >>> 5] & (1 << (pageNum & 31))) === 0) return;
		} else if (this.highCodePages === 0) {
			return;
		}
		this.invalidateCodePage(BigInt(pageNum) * 4096n);
	}

	invalidateCodePage(physPage: bigint): void {
		const page = physPage & ~0xFFFn;
		if (page >= 0n && page < BigInt(COHERENCY_BITMAP_PAGES) << 12n) {
			const pn = Number(page >> 12n);
			if ((this.codePageBits[pn >>> 5] & (1 << (pn & 31))) === 0) return;
		} else if (this.highCodePages === 0) {
			return;
		}
		this.smcEpoch++;
		const sharedSet = this.sharedModulesByPage.get(page);
		if (sharedSet) {
			for (const entry of [...sharedSet]) {
				this.deleteSharedModule(entry);
			}
		}
		if (!this.pageRefCounts.has(page)) return;
		for (const member of this.members) {
			member.invalidateCodePageLocal(page);
		}
	}
}

const coherencyByWasmMem = new WeakMap<WebAssembly.Memory, X64JitCoherencyDomain>();

class WasmByteBuf {
	buf: Uint8Array;
	length = 0;

	constructor(initialCap = 8192) {
		this.buf = new Uint8Array(initialCap);
	}

	private grow(minCap: number): void {
		let cap = this.buf.length;
		while (cap < minCap) cap <<= 1;
		const next = new Uint8Array(cap);
		next.set(this.buf.subarray(0, this.length));
		this.buf = next;
	}

	push(a: number, b?: number, c?: number): void {
		const n = c !== undefined ? 3 : (b !== undefined ? 2 : 1);
		if (this.length + n > this.buf.length) this.grow(this.length + n);
		this.buf[this.length++] = a;
		if (b !== undefined) {
			this.buf[this.length++] = b;
			if (c !== undefined) this.buf[this.length++] = c;
		}
	}

	pushBytes(src: Uint8Array, srcLen = src.length): void {
		if (this.length + srcLen > this.buf.length) this.grow(this.length + srcLen);
		this.buf.set(src.subarray(0, srcLen), this.length);
		this.length += srcLen;
	}
}

function u32LebLength(val: number): number {
	let v = val >>> 0;
	let n = 0;
	do {
		v >>>= 7;
		n++;
	} while (v !== 0);
	return n;
}

function pushU32Leb(out: number[] | WasmByteBuf, val: number): void {
	let v = val >>> 0;
	do {
		let b = v & 0x7F;
		v >>>= 7;
		if (v !== 0) b |= 0x80;
		out.push(b);
	} while (v !== 0);
}

function pushI32Leb(out: number[] | WasmByteBuf, val: number): void {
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

function pushI64Leb(out: number[] | WasmByteBuf, val: bigint): void {
	if (val >= -2147483648n && val <= 2147483647n) {
		pushI32Leb(out, Number(val));
		return;
	}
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

function pushI64LebPair(out: number[] | WasmByteBuf, lo: number, hi: number): void {
	const uLo = lo >>> 0;
	const sHi = hi | 0;
	if ((sHi === 0 && (uLo & 0x80000000) === 0) || (sHi === -1 && (uLo & 0x80000000) !== 0)) {
		pushI32Leb(out, uLo | 0);
		return;
	}
	out.push((uLo & 0x7F) | 0x80);
	out.push(((uLo >>> 7) & 0x7F) | 0x80);
	out.push(((uLo >>> 14) & 0x7F) | 0x80);
	out.push(((uLo >>> 21) & 0x7F) | 0x80);
	const b4 = ((uLo >>> 28) | ((sHi & 7) << 4)) & 0x7F;
	const v = sHi >> 3;
	if ((v === 0 && (b4 & 0x40) === 0) || (v === -1 && (b4 & 0x40) !== 0)) {
		out.push(b4);
		return;
	}
	out.push(b4 | 0x80);
	pushI32Leb(out, v);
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
	readonly code = new WasmByteBuf(8192);
	dirtyRegsMask = 0;
	dirtyRflags = false;
	readRegsMask = 0;
	readRflags = false;
	usesFsBase = false;
	usesGsBase = false;
	spillCount = 0;
	firstSpillMask = 0;
	firstSpillRflags = false;

	reset(seedDirtyMask = 0, seedDirtyRflags = false): void {
		this.code.length = 0;
		this.dirtyRegsMask = seedDirtyMask;
		this.dirtyRflags = seedDirtyRflags;
		this.readRegsMask = 0;
		this.readRflags = false;
		this.usesFsBase = false;
		this.usesGsBase = false;
		this.spillCount = 0;
		this.firstSpillMask = 0;
		this.firstSpillRflags = false;
	}

	op(b: number): void {
		this.code.push(b);
	}

	truncate(len: number): void {
		this.code.length = len;
	}

	append(other: X64WasmEmitter): void {
		this.code.pushBytes(other.code.buf, other.code.length);
	}

	localGet(idx: number): void {
		if (idx >= LOC.RAX && idx < LOC.RAX + 16) {
			this.readRegsMask |= 1 << (idx - LOC.RAX);
		} else if (idx === LOC.RFLAGS) {
			this.readRflags = true;
		} else if (idx === LOC.FS_BASE) {
			this.usesFsBase = true;
		} else if (idx === LOC.GS_BASE) {
			this.usesGsBase = true;
		}
		this.code.push(WASM.LOCAL_GET);
		pushU32Leb(this.code, idx);
	}

	localSet(idx: number): void {
		if (idx >= LOC.RAX && idx < LOC.RAX + 16) {
			this.dirtyRegsMask |= 1 << (idx - LOC.RAX);
		} else if (idx === LOC.RFLAGS) {
			this.dirtyRflags = true;
		}
		this.code.push(WASM.LOCAL_SET);
		pushU32Leb(this.code, idx);
	}

	localTee(idx: number): void {
		if (idx >= LOC.RAX && idx < LOC.RAX + 16) {
			this.dirtyRegsMask |= 1 << (idx - LOC.RAX);
		} else if (idx === LOC.RFLAGS) {
			this.dirtyRflags = true;
		}
		this.code.push(WASM.LOCAL_TEE);
		pushU32Leb(this.code, idx);
	}

	globalGet(idx: number): void {
		this.code.push(WASM.GLOBAL_GET);
		pushU32Leb(this.code, idx);
	}

	metaAddr(): void {
		this.globalGet(0);
	}

	metaOffsetAddr(): void {
		this.code.push(WASM.GLOBAL_GET, 0, WASM.I32_ADD);
	}

	regGet(r: number): void {
		this.localGet(LOC.RAX + (r & 15));
	}

	regSet(r: number): void {
		const idx = r & 15;
		this.dirtyRegsMask |= 1 << idx;
		this.code.push(WASM.LOCAL_SET);
		pushU32Leb(this.code, LOC.RAX + idx);
	}

	regTee(r: number): void {
		const idx = r & 15;
		this.dirtyRegsMask |= 1 << idx;
		this.code.push(WASM.LOCAL_TEE);
		pushU32Leb(this.code, LOC.RAX + idx);
	}

	i32Const(v: number): void {
		this.code.push(WASM.I32_CONST);
		pushI32Leb(this.code, v | 0);
	}

	i64Const32(v: number): void {
		this.code.push(WASM.I64_CONST);
		pushI32Leb(this.code, v | 0);
	}

	i64ConstU32(v: number): void {
		const u = v >>> 0;
		if (u < 0x80000000) {
			this.code.push(WASM.I64_CONST);
			pushI32Leb(this.code, u | 0);
		} else {
			this.code.push(WASM.I64_CONST);
			pushI64LebPair(this.code, u, 0);
		}
	}

	i64Const(v: bigint): void {
		this.code.push(WASM.I64_CONST);
		pushI64Leb(this.code, v);
	}

	i64ConstPair(lo: number, hi: number): void {
		this.code.push(WASM.I64_CONST);
		pushI64LebPair(this.code, lo, hi);
	}

	i64ConstN(v: number): void {
		if (v >= -2147483648 && v <= 2147483647) {
			this.i64Const32(v | 0);
		} else {
			this.i64Const(BigInt(v));
		}
	}

	f32Const(v: number): void {
		this.code.push(WASM.F32_CONST);
		const dv = F_CONST_DV;
		dv.setFloat32(0, v, true);
		for (let i = 0; i < 4; i++) this.code.push(F_CONST_U8[i]);
	}

	f64Const(v: number): void {
		this.code.push(WASM.F64_CONST);
		const dv = F_CONST_DV;
		dv.setFloat64(0, v, true);
		for (let i = 0; i < 8; i++) this.code.push(F_CONST_U8[i]);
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

	simdOp(op: number): void {
		this.code.push(WASM.SIMD_PREFIX);
		pushU32Leb(this.code, op);
	}

	simdMem(op: number, alignLog2: number, offset: number): void {
		this.simdOp(op);
		this.code.push(alignLog2);
		pushU32Leb(this.code, offset >>> 0);
	}

	loadStateI64(off: number): void {
		this.metaAddr();
		this.loadMem(WASM.I64_LOAD, 0x03, off);
	}

	storeStateI64(off: number, loc: number): void {
		this.metaAddr();
		this.localGet(loc);
		this.storeMem(WASM.I64_STORE, 0x03, off);
	}

	storeStateI64Const(off: number, val: bigint): void {
		this.metaAddr();
		this.i64Const(val);
		this.storeMem(WASM.I64_STORE, 0x03, off);
	}

	emitSpillState(instrRip: bigint): void {
		if (this.spillCount === 0) {
			this.firstSpillMask = this.dirtyRegsMask;
			this.firstSpillRflags = this.dirtyRflags;
		}
		this.spillCount++;
		const mask = this.dirtyRegsMask;
		if (mask !== 0) {
			for (let r = 0; r < 16; r++) {
				if ((mask & (1 << r)) !== 0) {
					this.storeStateI64(STATE_OFF.REGS + r * 8, LOC.RAX + r);
				}
			}
		}
		if (this.dirtyRflags) {
			this.storeStateI64(STATE_OFF.RFLAGS, LOC.RFLAGS);
		}
		this.storeStateI64Const(STATE_OFF.RIP, instrRip);
		this.metaAddr();
		this.localGet(LOC.PREV_EXEC);
		this.localGet(LOC.ITERS);
		this.op(WASM.I32_ADD);
		this.storeMem(WASM.I32_STORE, 0x02, STATE_OFF.EXECUTED);
	}

	// Read a register of size 1, 2, 4, or 8 bytes; leaves zero-extended i64 on stack.
	emitReadReg(r: number, sz: 1 | 2 | 4 | 8, hasRex: boolean): void {
		if (sz === 8) {
			this.regGet(r);
			return;
		}
		if (sz === 4) {
			this.regGet(r);
			this.i64ConstU32(0xFFFFFFFF);
			this.op(WASM.I64_AND);
			return;
		}
		if (sz === 2) {
			this.regGet(r);
			this.i64Const32(0xFFFF);
			this.op(WASM.I64_AND);
			return;
		}
		// sz === 1
		if (!hasRex && r >= 4 && r <= 7) {
			this.regGet(r - 4);
			this.i64Const32(8);
			this.op(WASM.I64_SHR_U);
			this.i64Const32(0xFF);
			this.op(WASM.I64_AND);
		} else {
			this.regGet(r);
			this.i64Const32(0xFF);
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
			this.i64ConstU32(0xFFFFFFFF);
			this.op(WASM.I64_AND);
			this.regSet(r);
			return;
		}
		if (sz === 2) {
			this.regGet(r);
			this.i64Const32(~0xFFFF);
			this.op(WASM.I64_AND);
			this.localGet(valLoc);
			this.i64Const32(0xFFFF);
			this.op(WASM.I64_AND);
			this.op(WASM.I64_OR);
			this.regSet(r);
			return;
		}
		// sz === 1
		if (!hasRex && r >= 4 && r <= 7) {
			const base = r - 4;
			this.regGet(base);
			this.i64Const32(~0xFF00);
			this.op(WASM.I64_AND);
			this.localGet(valLoc);
			this.i64Const32(0xFF);
			this.op(WASM.I64_AND);
			this.i64Const32(8);
			this.op(WASM.I64_SHL);
			this.op(WASM.I64_OR);
			this.regSet(base);
		} else {
			this.regGet(r);
			this.i64Const32(~0xFF);
			this.op(WASM.I64_AND);
			this.localGet(valLoc);
			this.i64Const32(0xFF);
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
					this.i64Const32(m.sibScale);
					this.op(WASM.I64_SHL);
				}
				if (hasTerm) this.op(WASM.I64_ADD);
				hasTerm = true;
			}
			if (m.disp !== 0 || !hasTerm) {
				this.i64Const32(m.disp);
				if (hasTerm) this.op(WASM.I64_ADD);
				hasTerm = true;
			}
		} else {
			this.regGet(m.rm);
			hasTerm = true;
			if (m.disp !== 0) {
				this.i64Const32(m.disp);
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
			this.i64Const32(32);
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
		this.i64Const32(12);
		this.op(WASM.I64_SHR_U);
		this.localTee(LOC.MEM_VPN);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(TLB_MASK);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TLB_SLOT);
		this.i32Const(3);
		this.op(WASM.I32_SHL);
		this.metaOffsetAddr();
		this.loadMem(WASM.I64_LOAD, 0x03, TLB_VPN_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I64_EQ);
		this.op(WASM.I32_AND);

		this.localGet(LOC.TLB_SLOT);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.metaOffsetAddr();
		this.loadMem(WASM.I32_LOAD, 0x02, TLB_PHYS_FLAGS_OFF);
		this.localTee(LOC.MEM_PHYS);
		this.i32Const(reqFlags);
		this.op(WASM.I32_AND);
		this.i32Const(reqFlags);
		this.op(WASM.I32_EQ);
		this.op(WASM.I32_AND);

		this.code.push(WASM.IF, WASM.TYPE_I64);
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(~0xFFF);
		this.op(WASM.I32_AND);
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
				this.i64Const32(32);
				this.op(WASM.I64_SHR_U);
				this.op(WASM.I32_WRAP_I64);
				this.call(IMP.W64);
			} else {
				this.localGet(LOC.MEM_ADDR);
				this.op(WASM.I32_WRAP_I64);
				this.localGet(LOC.MEM_ADDR);
				this.i64Const32(32);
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
		this.i64Const32(12);
		this.op(WASM.I64_SHR_U);
		this.localTee(LOC.MEM_VPN);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(TLB_MASK);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TLB_SLOT);
		this.i32Const(3);
		this.op(WASM.I32_SHL);
		this.metaOffsetAddr();
		this.loadMem(WASM.I64_LOAD, 0x03, TLB_VPN_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I64_EQ);
		this.op(WASM.I32_AND);

		this.localGet(LOC.TLB_SLOT);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.metaOffsetAddr();
		this.loadMem(WASM.I32_LOAD, 0x02, TLB_PHYS_FLAGS_OFF);
		this.localTee(LOC.MEM_PHYS);
		this.i32Const(reqFlags);
		this.op(WASM.I32_AND);
		this.i32Const(reqFlags);
		this.op(WASM.I32_EQ);
		this.op(WASM.I32_AND);

		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(~0xFFF);
		this.op(WASM.I32_AND);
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
		const signBit = sz === 8 ? 63 : sz === 4 ? 31 : sz === 2 ? 15 : 7;
		// ZF = (res == 0) ? F_ZF : 0
		this.i32Const(F_ZF);
		this.i32Const(0);
		this.localGet(resLoc);
		this.op(WASM.I64_EQZ);
		this.op(WASM.SELECT);

		// SF = ((res >> signBit) & 1) ? F_SF : 0
		this.localGet(resLoc);
		this.i64Const32(signBit);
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

	// Load 128-bit XMM/YMM_HI or memory operand onto the WASM stack as v128.
	// When addrComputed is true and m.isMem is true, LOC.TMP_ADDR must already hold the address
	// and alignment (if required) must already be checked.
	emitLoadV128(
		m: X64ModRm,
		p: X64Prefixes,
		nextRip: bigint,
		inlineMem: boolean,
		isUser: boolean,
		instrRip: bigint,
		instrCount: number,
		aligned16: boolean,
		addrComputed = false,
		regBaseOff: number = STATE_OFF.XMM,
		memAdd16 = false,
	): void {
		if (!m.isMem) {
			this.metaAddr();
			this.simdMem(SIMD.V128_LOAD, 0x00, regBaseOff + m.rm * 16);
			return;
		}
		if (!addrComputed) {
			this.emitEffAddr(m, nextRip, p.seg);
			if (aligned16) this.emitBailMisaligned16(instrRip, instrCount);
		}
		const emitAddr = (): void => {
			this.localGet(LOC.TMP_ADDR);
			if (memAdd16) {
				this.i64Const(16n);
				this.op(WASM.I64_ADD);
			}
		};
		const emitFallback128 = (): void => {
			emitAddr();
			this.emitMemLoad(8, false, isUser, instrRip);
			this.localSet(LOC.TMP_A);
			emitAddr();
			this.i64Const(8n);
			this.op(WASM.I64_ADD);
			this.emitMemLoad(8, false, isUser, instrRip);
			this.localSet(LOC.TMP_B);
			this.localGet(LOC.TMP_A);
			this.simdOp(SIMD.I64X2_SPLAT);
			this.localGet(LOC.TMP_B);
			this.simdOp(SIMD.I64X2_REPLACE_LANE);
			this.op(1);
		};
		if (!inlineMem) {
			emitFallback128();
			return;
		}
		const reqFlags = X64_TLB_READ | (isUser ? X64_TLB_USER : 0);
		emitAddr();
		this.localTee(LOC.MEM_ADDR);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TMP_I32);
		this.i32Const(0xFF0);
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
		this.metaOffsetAddr();
		this.loadMem(WASM.I64_LOAD, 0x03, TLB_VPN_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I64_EQ);
		this.op(WASM.I32_AND);

		this.localGet(LOC.TLB_SLOT);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.metaOffsetAddr();
		this.loadMem(WASM.I32_LOAD, 0x02, TLB_PHYS_FLAGS_OFF);
		this.localTee(LOC.MEM_PHYS);
		this.i32Const(reqFlags);
		this.op(WASM.I32_AND);
		this.i32Const(reqFlags);
		this.op(WASM.I32_EQ);
		this.op(WASM.I32_AND);

		this.code.push(WASM.IF, WASM.TYPE_V128);
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(~0xFFF);
		this.op(WASM.I32_AND);
		this.localGet(LOC.TMP_I32);
		this.op(WASM.I32_OR);
		this.simdMem(SIMD.V128_LOAD, 0x00, 0);
		this.op(WASM.ELSE);
		emitFallback128();
		this.op(WASM.END);
	}

	// Store XMM/YMM_HI[srcReg] (128 bits) to the virtual address already in LOC.TMP_ADDR (+ 16 if memAdd16).
	emitStoreV128FromXmm(
		srcReg: number,
		inlineMem: boolean,
		isUser: boolean,
		instrRip: bigint,
		nextRip: bigint,
		regBaseOff: number = STATE_OFF.XMM,
		memAdd16 = false,
	): void {
		const srcOff = regBaseOff + (srcReg & 15) * 16;
		const emitAddr = (): void => {
			this.localGet(LOC.TMP_ADDR);
			if (memAdd16) {
				this.i64Const(16n);
				this.op(WASM.I64_ADD);
			}
		};
		const emitFallbackStore128 = (): void => {
			this.loadStateI64(srcOff);
			this.localSet(LOC.TMP_A);
			this.loadStateI64(srcOff + 8);
			this.localSet(LOC.TMP_B);
			emitAddr();
			this.localGet(LOC.TMP_A);
			// Pass instrRip (not nextRip) on the first half so SMC_BAILOUT re-executes the
			// instruction and never skips writing the upper bytes.
			this.emitMemStore(8, false, isUser, instrRip, instrRip);
			emitAddr();
			this.i64Const(8n);
			this.op(WASM.I64_ADD);
			this.localGet(LOC.TMP_B);
			this.emitMemStore(8, false, isUser, instrRip, nextRip);
		};
		if (!inlineMem) {
			emitFallbackStore128();
			return;
		}
		const reqFlags = X64_TLB_WRITE | (isUser ? X64_TLB_USER : 0);
		emitAddr();
		this.localTee(LOC.MEM_ADDR);
		this.op(WASM.I32_WRAP_I64);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TMP_I32);
		this.i32Const(0xFF0);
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
		this.metaOffsetAddr();
		this.loadMem(WASM.I64_LOAD, 0x03, TLB_VPN_OFF);
		this.localGet(LOC.MEM_VPN);
		this.op(WASM.I64_EQ);
		this.op(WASM.I32_AND);

		this.localGet(LOC.TLB_SLOT);
		this.i32Const(2);
		this.op(WASM.I32_SHL);
		this.metaOffsetAddr();
		this.loadMem(WASM.I32_LOAD, 0x02, TLB_PHYS_FLAGS_OFF);
		this.localTee(LOC.MEM_PHYS);
		this.i32Const(reqFlags);
		this.op(WASM.I32_AND);
		this.i32Const(reqFlags);
		this.op(WASM.I32_EQ);
		this.op(WASM.I32_AND);

		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(~0xFFF);
		this.op(WASM.I32_AND);
		this.localGet(LOC.TMP_I32);
		this.op(WASM.I32_OR);
		this.metaAddr();
		this.simdMem(SIMD.V128_LOAD, 0x00, srcOff);
		this.simdMem(SIMD.V128_STORE, 0x00, 0);
		this.op(WASM.ELSE);
		emitFallbackStore128();
		this.op(WASM.END);
	}

	emitBailAt(instrRip: bigint, instrCount: number): void {
		this.emitSpillState(instrRip);
		this.localGet(LOC.PREV_EXEC);
		this.localGet(LOC.ITERS);
		this.op(WASM.I32_ADD);
		if (instrCount > 0) {
			this.i32Const(instrCount);
			this.op(WASM.I32_ADD);
		}
		this.op(WASM.RETURN);
	}

	// returns to the interpreter at instrRip when TMP_ADDR is not aligned to mask+1 bytes
	emitBailMisaligned(mask: bigint, instrRip: bigint, instrCount: number): void {
		this.localGet(LOC.TMP_ADDR);
		this.i64Const(mask);
		this.op(WASM.I64_AND);
		this.i64Const(0n);
		this.op(WASM.I64_NE);
		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		this.emitBailAt(instrRip, instrCount);
		this.op(WASM.END);
	}

	emitBailMisaligned16(instrRip: bigint, instrCount: number): void {
		this.emitBailMisaligned(0xFn, instrRip, instrCount);
	}

	emitBailIfMxcsrNonDefault(instrRip: bigint, instrCount: number): void {
		this.metaAddr();
		this.loadMem(WASM.I32_LOAD, 0x02, STATE_OFF.MXCSR);
		this.i32Const(0xFFC0);
		this.op(WASM.I32_AND);
		this.i32Const(0x1F80);
		this.op(WASM.I32_NE);
		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		this.emitBailAt(instrRip, instrCount);
		this.op(WASM.END);
	}

	emitBailIfNaNF(loc: number, isF64: boolean, instrRip: bigint, instrCount: number): void {
		this.localGet(loc);
		this.localGet(loc);
		this.op(isF64 ? WASM.F64_NE : WASM.F32_NE);
		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		this.emitBailAt(instrRip, instrCount);
		this.op(WASM.END);
	}

	emitBailIfV128NaN(loc: number, isF64: boolean, instrRip: bigint, instrCount: number): void {
		this.localGet(loc);
		this.localGet(loc);
		this.simdOp(isF64 ? SIMD.F64X2_EQ : SIMD.F32X4_EQ);
		this.simdOp(SIMD.V128_NOT);
		this.simdOp(SIMD.V128_ANY_TRUE);
		this.code.push(WASM.IF, WASM.BLOCK_VOID);
		this.emitBailAt(instrRip, instrCount);
		this.op(WASM.END);
	}

	// Pops i32 raw float32 bits `b`, leaves exact Ryzen-reference `rcp32Bits(b)` i32 on stack.
	emitRcp32(): void {
		// Use TMP_I32 (b), TLB_SLOT (e), MEM_PHYS (sign), TMP_F64_A (tmp)
		this.localSet(LOC.TMP_I32);
		this.localGet(LOC.TMP_I32);
		this.i32Const(0x80000000 | 0);
		this.op(WASM.I32_AND);
		this.localSet(LOC.MEM_PHYS); // sign

		this.localGet(LOC.TMP_I32);
		this.i32Const(23);
		this.op(WASM.I32_SHR_U);
		this.i32Const(0xFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TLB_SLOT); // e

		this.i32Const(0xFF);
		this.op(WASM.I32_EQ);
		this.code.push(WASM.IF, WASM.TYPE_I32);
		// e === 0xFF: NaN -> b | 0x400000, Inf -> sign
		this.localGet(LOC.TMP_I32);
		this.i32Const(0x7FFFFF);
		this.op(WASM.I32_AND);
		this.code.push(WASM.IF, WASM.TYPE_I32);
		this.localGet(LOC.TMP_I32);
		this.i32Const(0x400000);
		this.op(WASM.I32_OR);
		this.op(WASM.ELSE);
		this.localGet(LOC.MEM_PHYS);
		this.op(WASM.END);
		this.op(WASM.ELSE);
		this.localGet(LOC.TLB_SLOT);
		this.op(WASM.I32_EQZ);
		this.code.push(WASM.IF, WASM.TYPE_I32);
		// e === 0: return sign | 0x7F800000
		this.localGet(LOC.MEM_PHYS);
		this.i32Const(0x7F800000);
		this.op(WASM.I32_OR);
		this.op(WASM.ELSE);
		// oe = 253 - e
		this.i32Const(253);
		this.localGet(LOC.TLB_SLOT);
		this.op(WASM.I32_SUB);
		this.localTee(LOC.TLB_SLOT); // oe
		this.i32Const(0);
		this.op(WASM.I32_LE_S);
		this.code.push(WASM.IF, WASM.TYPE_I32);
		this.localGet(LOC.MEM_PHYS);
		this.op(WASM.ELSE);
		// i = (b >>> 11) & 0xFFF -> TMP_I32
		this.localGet(LOC.TMP_I32);
		this.i32Const(11);
		this.op(WASM.I32_SHR_U);
		this.i32Const(0xFFF);
		this.op(WASM.I32_AND);
		this.localTee(LOC.TMP_I32);
		// base = floor((2.0 / (1.0 + (f64(i) + 0.5) / 4096.0) - 1.0) * 4096.0 + 0.5)
		this.op(WASM.F64_CONVERT_I32_S);
		this.f64Const(0.5);
		this.op(WASM.F64_ADD);
		this.f64Const(4096.0);
		this.op(WASM.F64_DIV);
		this.f64Const(1.0);
		this.op(WASM.F64_ADD);
		this.f64Const(2.0);
		this.localSet(LOC.TMP_F64_A);
		this.localSet(LOC.TMP_F64_B);
		this.localGet(LOC.TMP_F64_A);
		this.localGet(LOC.TMP_F64_B);
		this.op(WASM.F64_DIV);
		this.f64Const(1.0);
		this.op(WASM.F64_SUB);
		this.f64Const(4096.0);
		this.op(WASM.F64_MUL);
		this.f64Const(0.5);
		this.op(WASM.F64_ADD);
		this.op(WASM.F64_FLOOR);
		this.op(WASM.MISC_PREFIX);
		this.op(WASM.I32_TRUNC_SAT_F64_S);
		// + delta from RCP_DELTA_OFF: c = (u8[metaBase + RCP_DELTA_OFF + (i >> 2)] >>> ((i & 3) * 2)) & 3
		this.localGet(LOC.TMP_I32);
		this.i32Const(2);
		this.op(WASM.I32_SHR_U);
		this.metaOffsetAddr();
		this.loadMem(WASM.I32_LOAD8_U, 0x00, RCP_DELTA_OFF);
		this.localGet(LOC.TMP_I32);
		this.i32Const(3);
		this.op(WASM.I32_AND);
		this.i32Const(1);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_SHR_U);
		this.i32Const(3);
		this.op(WASM.I32_AND);
		this.localSet(LOC.TMP_I32);
		// delta = (c === 1) ? 1 : ((c === 2) ? -1 : 0)
		this.i32Const(1);
		this.i32Const(-1);
		this.i32Const(0);
		this.localGet(LOC.TMP_I32);
		this.i32Const(2);
		this.op(WASM.I32_EQ);
		this.op(WASM.SELECT);
		this.localGet(LOC.TMP_I32);
		this.i32Const(1);
		this.op(WASM.I32_EQ);
		this.op(WASM.SELECT);
		this.op(WASM.I32_ADD); // m = base + delta
		this.i32Const(11);
		this.op(WASM.I32_SHL);
		this.localGet(LOC.TLB_SLOT); // oe
		this.i32Const(23);
		this.op(WASM.I32_SHL);
		this.op(WASM.I32_OR);
		this.localGet(LOC.MEM_PHYS); // sign
		this.op(WASM.I32_OR);
		this.op(WASM.END);
		this.op(WASM.END);
		this.op(WASM.END);
	}

	// sign-extends the sz-byte value on top of the stack to i64
	emitSext(sz: 1 | 2 | 4 | 8): void {
		if (sz === 8) return;
		const sh = BigInt(64 - sz * 8);
		this.i64Const(sh);
		this.op(WASM.I64_SHL);
		this.i64Const(sh);
		this.op(WASM.I64_SHR_S);
	}

	// two and three operand IMUL: CF = OF = the signed product of TMP_A and TMP_B (both
	// sign-extended) does not fit in sz bytes; TMP_RES holds the wrapped 64-bit product.
	// SF, ZF, AF and PF stay as they were, as in the interpreter.
	emitImulFlags(sz: 1 | 2 | 4 | 8): void {
		if (sz === 8) {
			// 64-bit: the product overflowed iff dividing it by TMP_A does not give TMP_B back
			this.localGet(LOC.TMP_A);
			this.i64Const(-1n);
			this.op(WASM.I64_EQ);
			this.code.push(WASM.IF, WASM.TYPE_I32);
			this.localGet(LOC.TMP_B);
			this.i64Const(-0x8000000000000000n);
			this.op(WASM.I64_EQ);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_A);
			this.op(WASM.I64_EQZ);
			this.code.push(WASM.IF, WASM.TYPE_I32);
			this.i32Const(0);
			this.op(WASM.ELSE);
			this.localGet(LOC.TMP_RES);
			this.localGet(LOC.TMP_A);
			this.op(WASM.I64_DIV_S);
			this.localGet(LOC.TMP_B);
			this.op(WASM.I64_NE);
			this.op(WASM.END);
			this.op(WASM.END);
		} else {
			this.localGet(LOC.TMP_RES);
			this.emitSext(sz);
			this.localGet(LOC.TMP_RES);
			this.op(WASM.I64_NE);
		}
		this.localSet(LOC.TMP_I32);
		this.localGet(LOC.RFLAGS);
		this.i64Const(BigInt(~(F_CF | F_OF)));
		this.op(WASM.I64_AND);
		this.localGet(LOC.TMP_I32);
		this.i32Const(F_CF | F_OF);
		this.op(WASM.I32_MUL);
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

const wasmPrefixCache = new Map<string, Uint8Array>();
const wasmHeaderCache = new Map<string, Uint8Array>();

function getWasmModulePrefix(memPages: number, sharedMem: boolean, useTailCall: boolean, edgeGlobals: 0 | 1 | 2 = 0): Uint8Array {
	const cacheKey = `${memPages}:${sharedMem ? 1 : 0}:${useTailCall ? 1 : 0}:${edgeGlobals}`;
	const cached = wasmPrefixCache.get(cacheKey);
	if (cached) return cached;

	const out: number[] = [0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00];

	// Type section (id=1):
	// type 0: (i32, i32) -> i32        (run)
	// type 1: (i32, i32) -> i32        (r8, r16, r32)
	// type 2: (i32, i32) -> void       (r64, w64)
	// type 3: (i32, i32, i32) -> void  (w8, w16, w32)
	// type 4: (i64) -> i32             (hleCall)
	const typeSec: number[] = [
		5,
		0x60, 2, WASM.TYPE_I32, WASM.TYPE_I32, 1, WASM.TYPE_I32,
		0x60, 2, WASM.TYPE_I32, WASM.TYPE_I32, 1, WASM.TYPE_I32,
		0x60, 2, WASM.TYPE_I32, WASM.TYPE_I32, 0,
		0x60, 3, WASM.TYPE_I32, WASM.TYPE_I32, WASM.TYPE_I32, 0,
		0x60, 1, WASM.TYPE_I64, 1, WASM.TYPE_I32,
	];
	pushSection(out, 1, typeSec);

	// Import section (id=2): mem + metaBase global + 10 functions (+ optional funcref table + edge globals for tail-call chaining)
	const impSec: number[] = [];
	pushU32Leb(impSec, (useTailCall ? 13 : 12) + edgeGlobals);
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
	pushAscii(impSec, 'e');
	pushAscii(impSec, 'b');
	impSec.push(0x03, WASM.TYPE_I32, 0x00);
	if (useTailCall) {
		pushAscii(impSec, 'e');
		pushAscii(impSec, 't');
		impSec.push(0x01, 0x70, 0x01);
		pushU32Leb(impSec, FUNC_TABLE_INIT);
		pushU32Leb(impSec, FUNC_TABLE_MAX);
	}
	if (edgeGlobals >= 1) {
		pushAscii(impSec, 'e');
		pushAscii(impSec, 'g0');
		impSec.push(0x03, WASM.TYPE_I32, 0x01); // mutable i32 global idx 1
	}
	if (edgeGlobals >= 2) {
		pushAscii(impSec, 'e');
		pushAscii(impSec, 'g1');
		impSec.push(0x03, WASM.TYPE_I32, 0x01); // mutable i32 global idx 2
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
		['hleCall', 4],
		['aux', 1],
	];
	for (const [name, typeIdx] of fnImports) {
		pushAscii(impSec, 'e');
		pushAscii(impSec, name);
		impSec.push(0x00, typeIdx);
	}
	pushSection(out, 2, impSec);

	const prefix = new Uint8Array(out);
	wasmPrefixCache.set(cacheKey, prefix);
	return prefix;
}

function getWasmModuleHeader(memPages: number, sharedMem: boolean, useTailCall: boolean, edgeGlobals: 0 | 1 | 2 = 0): Uint8Array {
	const cacheKey = `${memPages}:${sharedMem ? 1 : 0}:${useTailCall ? 1 : 0}:${edgeGlobals}`;
	const cached = wasmHeaderCache.get(cacheKey);
	if (cached) return cached;

	const prefix = getWasmModulePrefix(memPages, sharedMem, useTailCall, edgeGlobals);
	const out: number[] = Array.from(prefix);

	// Function section (id=3): 1 function of type 0
	pushSection(out, 3, [1, 0]);

	// Export section (id=7): export "run" -> func idx 10
	const expSec: number[] = [1];
	pushAscii(expSec, 'run');
	expSec.push(0x00, 10);
	pushSection(out, 7, expSec);

	const header = new Uint8Array(out);
	wasmHeaderCache.set(cacheKey, header);
	return header;
}

const F_CONST_BUF = new ArrayBuffer(8);
const F_CONST_U8 = new Uint8Array(F_CONST_BUF);
const F_CONST_DV = new DataView(F_CONST_BUF);

const LOCALS_HEADER_BASE = new Uint8Array([
	4, // 4 local groups: i64, i32, f32, f64
	LOC.I64_COUNT, WASM.TYPE_I64,
	LOC.I32_COUNT, WASM.TYPE_I32,
	LOC.F32_COUNT, WASM.TYPE_F32,
	LOC.F64_COUNT, WASM.TYPE_F64,
]);

const LOCALS_HEADER_SIMD = new Uint8Array([
	5, // 5 local groups: i64, i32, f32, f64, v128
	LOC.I64_COUNT, WASM.TYPE_I64,
	LOC.I32_COUNT, WASM.TYPE_I32,
	LOC.F32_COUNT, WASM.TYPE_F32,
	LOC.F64_COUNT, WASM.TYPE_F64,
	LOC.V128_COUNT, WASM.TYPE_V128,
]);

const PROLOGUE_REGS_BYTES = (() => {
	const e = new X64WasmEmitter();
	for (let r = 0; r < 16; r++) {
		e.loadStateI64(STATE_OFF.REGS + r * 8);
		e.regSet(r);
	}
	e.loadStateI64(STATE_OFF.RFLAGS);
	e.localSet(LOC.RFLAGS);
	e.loadStateI64(STATE_OFF.FS_BASE);
	e.localSet(LOC.FS_BASE);
	e.loadStateI64(STATE_OFF.GS_BASE);
	e.localSet(LOC.GS_BASE);
	return e.code.buf.slice(0, e.code.length);
})();

const EPILOGUE_REGS_BYTES = (() => {
	const e = new X64WasmEmitter();
	for (let r = 0; r < 16; r++) {
		e.storeStateI64(STATE_OFF.REGS + r * 8, LOC.RAX + r);
	}
	e.storeStateI64(STATE_OFF.RFLAGS, LOC.RFLAGS);
	return e.code.buf.slice(0, e.code.length);
})();

// Build a single-function WASM module exporting `run(maxInstrs: i32, prevExec: i32) -> i32`.
function buildX64WasmModuleBytes(bodyCode: WasmByteBuf, memPages: number, sharedMem = false, useTailCall = false, edgeGlobals: 0 | 1 | 2 = 0): Uint8Array {
	const header = getWasmModuleHeader(memPages, sharedMem, useTailCall, edgeGlobals);
	const localsHdr = HAS_WASM_SIMD ? LOCALS_HEADER_SIMD : LOCALS_HEADER_BASE;
	const bodyLen = bodyCode.length;
	const fnBodyLen = localsHdr.length + bodyLen + 1;

	const fnLenLeb: number[] = [];
	pushU32Leb(fnLenLeb, fnBodyLen);
	const codeSecPayloadLen = 1 + fnLenLeb.length + fnBodyLen;
	const secLenLeb: number[] = [];
	pushU32Leb(secLenLeb, codeSecPayloadLen);

	const totalLen = header.length + 1 + secLenLeb.length + codeSecPayloadLen;
	const out = new Uint8Array(totalLen);
	out.set(header, 0);
	let p = header.length;
	out[p++] = 10; // Code section id
	for (let i = 0; i < secLenLeb.length; i++) out[p++] = secLenLeb[i];
	out[p++] = 1; // 1 function
	for (let i = 0; i < fnLenLeb.length; i++) out[p++] = fnLenLeb[i];
	out.set(localsHdr, p);
	p += localsHdr.length;
	out.set(bodyCode.buf.subarray(0, bodyLen), p);
	out[p + bodyLen] = WASM.END;
	return out;
}

// Build a batched WASM module exporting `f0`..`f(N-1)` of type `(maxInstrs: i32, prevExec: i32) -> i32`.
function buildBatchedX64WasmModuleBytes(
	bodies: readonly { wasmCode: Uint8Array }[],
	memPages: number,
	sharedMem = false,
	useTailCall = false,
): Uint8Array {
	const count = blocksLen(bodies);
	const prefix = getWasmModulePrefix(memPages, sharedMem, useTailCall);
	const localsHdr = HAS_WASM_SIMD ? LOCALS_HEADER_SIMD : LOCALS_HEADER_BASE;
	const localsLen = localsHdr.length;

	// Function section (id=3): `count` functions, all of type 0.
	const funcSecPayload: number[] = [];
	pushU32Leb(funcSecPayload, count);
	for (let i = 0; i < count; i++) funcSecPayload.push(0);
	const funcSec: number[] = [];
	pushSection(funcSec, 3, funcSecPayload);

	// Export section (id=7): export "f0" -> 10, "f1" -> 11, ...
	const expSecPayload: number[] = [];
	pushU32Leb(expSecPayload, count);
	for (let i = 0; i < count; i++) {
		pushAscii(expSecPayload, `f${i}`);
		expSecPayload.push(0x00);
		pushU32Leb(expSecPayload, 10 + i);
	}
	const expSec: number[] = [];
	pushSection(expSec, 7, expSecPayload);

	// Code section (id=10) exact length.
	let codePayloadLen = u32LebLength(count);
	for (let i = 0; i < count; i++) {
		const bodyLen = localsLen + bodies[i].wasmCode.length + 1;
		codePayloadLen += u32LebLength(bodyLen) + bodyLen;
	}
	const codeSecLen = 1 + u32LebLength(codePayloadLen) + codePayloadLen;

	const totalLen = prefix.length + funcSec.length + expSec.length + codeSecLen;
	const out = new Uint8Array(totalLen);
	let p = 0;
	out.set(prefix, p); p += prefix.length;
	for (let i = 0; i < funcSec.length; i++) out[p++] = funcSec[i];
	for (let i = 0; i < expSec.length; i++) out[p++] = expSec[i];

	out[p++] = 10; // Code section id
	const secLenBytes: number[] = [];
	pushU32Leb(secLenBytes, codePayloadLen);
	for (let i = 0; i < secLenBytes.length; i++) out[p++] = secLenBytes[i];
	const countBytes: number[] = [];
	pushU32Leb(countBytes, count);
	for (let i = 0; i < countBytes.length; i++) out[p++] = countBytes[i];

	const fnLenBytes: number[] = [];
	for (let i = 0; i < count; i++) {
		const wc = bodies[i].wasmCode;
		const fnBodyLen = localsLen + wc.length + 1;
		fnLenBytes.length = 0;
		pushU32Leb(fnLenBytes, fnBodyLen);
		for (let j = 0; j < fnLenBytes.length; j++) out[p++] = fnLenBytes[j];
		out.set(localsHdr, p); p += localsLen;
		out.set(wc, p); p += wc.length;
		out[p++] = WASM.END;
	}
	return out;
}

function blocksLen<T>(arr: readonly T[]): number {
	return arr.length;
}

export interface X64WasmMemoryHost {
	readonly wasmMemory?: WebAssembly.Memory;
	readonly ramSize?: number;
	readonly metaBase?: number;
	readonly coherencyDomain?: X64JitCoherencyDomain;
}

export interface CompiledX64Block {
	key: string;
	startRip: bigint;
	startLo: number;
	startHi: number;
	startVpn: bigint;
	dispatchSlot: number;
	execSlot: number;
	endRip: bigint;
	physPage: bigint;
	physPageNum: number;
	secondPhysPage: bigint;
	secondPhysPageNum: number;
	physStart: bigint;
	physStartNum: number;
	physEnd: bigint;
	instrCount: number;
	isSelfLoop: boolean;
	isUser: boolean;
	usesXmm: boolean;
	usesYmm: boolean;
	usesAvx: boolean;
	cacheGen: number;
	lastUsed: number;
	targetRip: bigint;
	fallthroughRip: bigint;
	hasFallthrough: boolean;
	fallthroughLo: number;
	fallthroughHi: number;
	nextTaken: CompiledX64Block | null;
	nextFallthrough: CompiledX64Block | null;
	takenGlobal: WebAssembly.Global | null;
	fallthroughGlobal: WebAssembly.Global | null;
	incomingEdges: WebAssembly.Global[] | null;
	tableIdx: number;
	fn: (maxInstrs: number, prevExec: number) => number;
}

function computeUnpackLanes(elemBytes: 1 | 2 | 4 | 8, high: boolean): number[] {
	const lanes: number[] = new Array(16);
	const off = high ? 8 : 0;
	for (let i = 0, o = 0; i < 8; i += elemBytes, o += 2 * elemBytes) {
		for (let k = 0; k < elemBytes; k++) {
			lanes[o + k] = off + i + k;
			lanes[o + elemBytes + k] = 16 + off + i + k;
		}
	}
	return lanes;
}

function computeShuffle128Lanes(kind: 'd' | 'lw' | 'hw' | 'ps' | 'pd', imm: number): number[] {
	const lanes: number[] = new Array(16);
	if (kind === 'd') {
		for (let i = 0; i < 4; i++) {
			const s = ((imm >> (i * 2)) & 3) * 4;
			for (let k = 0; k < 4; k++) lanes[i * 4 + k] = s + k;
		}
	} else if (kind === 'lw') {
		for (let i = 0; i < 4; i++) {
			const s = ((imm >> (i * 2)) & 3) * 2;
			lanes[i * 2] = s;
			lanes[i * 2 + 1] = s + 1;
		}
		for (let i = 8; i < 16; i++) lanes[i] = i;
	} else if (kind === 'hw') {
		for (let i = 0; i < 8; i++) lanes[i] = i;
		for (let i = 0; i < 4; i++) {
			const s = 8 + ((imm >> (i * 2)) & 3) * 2;
			lanes[8 + i * 2] = s;
			lanes[8 + i * 2 + 1] = s + 1;
		}
	} else if (kind === 'ps') {
		for (let i = 0; i < 2; i++) {
			const s = ((imm >> (i * 2)) & 3) * 4;
			for (let k = 0; k < 4; k++) lanes[i * 4 + k] = s + k;
		}
		for (let i = 2; i < 4; i++) {
			const s = 16 + ((imm >> (i * 2)) & 3) * 4;
			for (let k = 0; k < 4; k++) lanes[i * 4 + k] = s + k;
		}
	} else {
		const s0 = (imm & 1) * 8;
		const s1 = 16 + ((imm >> 1) & 1) * 8;
		for (let k = 0; k < 8; k++) {
			lanes[k] = s0 + k;
			lanes[8 + k] = s1 + k;
		}
	}
	return lanes;
}

const UNPACK_LANES_BY_OP: Record<number, readonly number[]> = {
	0x60: computeUnpackLanes(1, false),
	0x61: computeUnpackLanes(2, false),
	0x62: computeUnpackLanes(4, false),
	0x6C: computeUnpackLanes(8, false),
	0x68: computeUnpackLanes(1, true),
	0x69: computeUnpackLanes(2, true),
	0x6A: computeUnpackLanes(4, true),
	0x6D: computeUnpackLanes(8, true),
};

const SSE_INT_BIN_OPS: Record<number, number> = {
	0x63: SIMD.I8X16_NARROW_I16X8_S,
	0x64: SIMD.I8X16_GT_S,
	0x65: SIMD.I16X8_GT_S,
	0x66: SIMD.I32X4_GT_S,
	0x67: SIMD.I8X16_NARROW_I16X8_U,
	0x6B: SIMD.I16X8_NARROW_I32X4_S,
	0x74: SIMD.I8X16_EQ,
	0x75: SIMD.I16X8_EQ,
	0x76: SIMD.I32X4_EQ,
	0xD4: SIMD.I64X2_ADD,
	0xD5: SIMD.I16X8_MUL,
	0xD8: SIMD.I8X16_SUB_SAT_U,
	0xD9: SIMD.I16X8_SUB_SAT_U,
	0xDA: SIMD.I8X16_MIN_U,
	0xDB: SIMD.V128_AND,
	0xDC: SIMD.I8X16_ADD_SAT_U,
	0xDD: SIMD.I16X8_ADD_SAT_U,
	0xDE: SIMD.I8X16_MAX_U,
	0xDF: SIMD.V128_ANDNOT,
	0xE0: SIMD.I8X16_AVGR_U,
	0xE3: SIMD.I16X8_AVGR_U,
	0xE8: SIMD.I8X16_SUB_SAT_S,
	0xE9: SIMD.I16X8_SUB_SAT_S,
	0xEA: SIMD.I16X8_MIN_S,
	0xEB: SIMD.V128_OR,
	0xEC: SIMD.I8X16_ADD_SAT_S,
	0xED: SIMD.I16X8_ADD_SAT_S,
	0xEE: SIMD.I16X8_MAX_S,
	0xEF: SIMD.V128_XOR,
	0xF8: SIMD.I8X16_SUB,
	0xF9: SIMD.I16X8_SUB,
	0xFA: SIMD.I32X4_SUB,
	0xFB: SIMD.I64X2_SUB,
	0xFC: SIMD.I8X16_ADD,
	0xFD: SIMD.I16X8_ADD,
	0xFE: SIMD.I32X4_ADD,
};

export interface X64WasmJitStats {
	compiledBlocks: number;
	jitExecutions: number;
	jitInstructions: number;
	cacheFlushes: number;
	smcInvalidations: number;
}

interface X64BlockMeta {
	endRip: bigint;
	secondPhysPage: bigint;
	byteLen: number;
	instrCount: number;
	isSelfLoop: boolean;
	usesXmm: boolean;
	usesYmm: boolean;
	usesAvx: boolean;
	targetRip: bigint;
	fallthroughRip: bigint;
	edgeGlobals?: 0 | 1 | 2;
}

interface EmittedX64Block extends X64BlockMeta {
	startRip: bigint;
	physStart: bigint;
	physStartNum: number;
	physPage: bigint;
	paddrNum: number;
	fastSlot: number;
	isUser: boolean;
	codeSnapshot: Uint8Array;
	wasmCode: Uint8Array;
}

interface WarmCompileCandidate {
	startRip: bigint;
	paddrNum: number;
	physPageNum: number;
	fastSlot: number;
}

export class X64WasmJit {
	enabled = true;
	asyncCompile = false;
	hotThreshold = 16;
	warmThreshold = 8;
	maxCompileMsPerBurst = 8;
	private burstCompileMs = 0;
	private readonly pendingCompilesK = new Set<number>();
	private readonly pendingCompilesU = new Set<number>();
	private readonly pendingCompilePromises = new Set<Promise<void>>();
	private readonly warmQueueK: WarmCompileCandidate[] = [];
	private readonly warmQueueU: WarmCompileCandidate[] = [];
	private readonly warmQueuedK = new Set<number>();
	private readonly warmQueuedU = new Set<number>();
	private readonly bodyEmitter = new X64WasmEmitter();
	private readonly fullEmitter = new X64WasmEmitter();
	private readonly sharedKernelInsts = new WeakMap<WebAssembly.Module, WebAssembly.Instance>();
	private readonly sharedUserInsts = new WeakMap<WebAssembly.Module, WebAssembly.Instance>();

	private readonly engine: X64Engine;
	private readonly wasmMem: WebAssembly.Memory;
	private readonly funcTable: WebAssembly.Table | null;
	private nextTableIdx = 1;
	private readonly freeTableSlots: number[] = [];
	private readonly crossPageEdgeGlobals: WebAssembly.Global[] = [];
	private readonly memPages: number;
	private readonly isShared: boolean;
	private readonly metaBase: number;
	private readonly inlineMem: boolean;
	private readonly ramSize: number;

	private stateU64: BigUint64Array;
	private stateRegsU32: Uint32Array;
	private stateU32: Uint32Array;
	private xmmStateU64: BigUint64Array;
	private ymmHiStateU8: Uint8Array;
	private aesScratchU8: Uint8Array;
	private aesScratchU32: Uint32Array;
	private sregSelU16: Uint16Array;
	private crStateU64: BigUint64Array;
	private crStateU32: Uint32Array;
	private readonly engXmmU64: BigUint64Array;
	private ramU8: Uint8Array | null;
	private readonly codeBuf = new Uint8Array(512);
	private tlbVpn: BigUint64Array;
	private tlbVpnU32: Uint32Array;
	private tlbPhysFlags: Uint32Array;
	private dispatchRip: BigUint64Array;
	private dispatchRipU32: Uint32Array;
	private dispatchIdx: Uint32Array;
	// Fast JS TLB for !inlineMem (and fallback misses) to avoid BigInt joinAddr + mmu.translate on every access.
	private readonly jsTlbLo = new Int32Array(2048);
	private readonly jsTlbHi = new Int32Array(2048);
	private readonly jsTlbPhysNum = new Float64Array(2048);
	private readonly jsTlbFlags = new Uint8Array(2048);
	// Dedicated fast exec TLB with O(1) generation-counter flush for code page translations.
	private readonly execTlbVpn = new BigUint64Array(EXEC_TLB_SLOTS);
	// Int32 / Float64 mirrors of execTlbVpn / execTlbPhys for BigInt-free lookups and cold misses.
	private readonly execTlbPageLo = new Int32Array(EXEC_TLB_SLOTS);
	private readonly execTlbPageHi = new Int32Array(EXEC_TLB_SLOTS);
	private readonly execTlbPhysNum = new Float64Array(EXEC_TLB_SLOTS);
	private readonly execTlbPhysLo = new Uint32Array(EXEC_TLB_SLOTS);
	// 1 when any block was installed or attempted for a hit-table slot (conservative; cleared on cache flush).
	private readonly slotKnown = new Uint8Array(HIT_TABLE_SLOTS);
	private readonly execTlbPhys = new BigUint64Array(EXEC_TLB_SLOTS);
	private readonly execTlbGen = new Uint32Array(EXEC_TLB_SLOTS);
	private execTlbCurGen = 1;
	private metaOwnerMap: Map<number, X64WasmJit> | null = null;

	private readonly kernelImports: WebAssembly.Imports;
	private readonly userImports: WebAssembly.Imports;

	private readonly blocks = new Map<number, CompiledX64Block>();
	private readonly blocksAlias = new Map<string, CompiledX64Block>();
	private readonly fastBlocks: (CompiledX64Block | null)[] = new Array(FAST_BLOCK_SLOTS).fill(null);
	private readonly blocksByPage = new Map<bigint, Set<CompiledX64Block>>();
	private readonly jitCodePages = new Set<bigint>();
	private coherency: X64JitCoherencyDomain;
	private readonly uncompilableK = new Set<number>();
	private readonly uncompilableU = new Set<number>();
	private readonly hitTags = new Uint32Array(HIT_TABLE_SLOTS);
	private readonly hitCounts = new Uint8Array(HIT_TABLE_SLOTS);

	private cacheGen = 1;
	private lastCr3Lo = -1;
	private lastCr3Hi = -1;
	private lastCr0Lo = -1;
	private lastCr0Hi = -1;
	private lastCr4Lo = -1;
	private lastCr4Hi = -1;
	private lastEferLo = -1;
	private lastEferHi = -1;
	private lastTlbVersion = -1;
	private lastAvxAllowed = false;
	private smcInvalidatedInRun = false;
	private irqUnmaskedInRun = false;
	hasPendingIrq: (() => boolean) | null = null;
	private coldSkipRem = 0;
	private coldSkipLastLo = 0;
	private coldSkipLastHi = 0;
	private coldSkipCpl = -1;
	private coldSkipCr3Lo = 0;
	private coldSkipCr3Hi = 0;
	private lastColdMissLo = 0;
	private lastColdMissHi = 0;
	private lastColdMissCpl = -1;
	private lastColdMissGen = 0;
	private lastLookupCold = false;
	private burstXmmSynced = false;
	private burstYmmSynced = false;
	private readonly compilePfx: X64Prefixes = {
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
	private readonly jitModRm: X64ModRm = {
		mod: 0,
		reg: 0,
		rm: 0,
		isMem: false,
		ripRel: false,
		hasSib: false,
		sibScale: 0,
		sibIndex: -1,
		sibBase: -1,
		disp: 0,
	};
	private readonly tmpWin = { firstPageBytes: 0, maxBytes: 0, secondPhysPage: -1n };

	getCodePageBits(): Uint32Array {
		return this.coherency.getCodePageBits();
	}

	get hasCompiledCode(): boolean {
		return this.coherency.hasCompiledCode;
	}

	getCoherencyDomain(): X64JitCoherencyDomain {
		return this.coherency;
	}

	setCoherencyDomain(domain: X64JitCoherencyDomain): void {
		if (domain === this.coherency) return;
		for (const page of this.jitCodePages) {
			this.coherency.unmarkCodePage(page);
		}
		this.coherency.unregister(this);
		this.coherency = domain;
		this.coherency.register(this);
		this.engine.jitCodeBits = domain.getCodePageBits();
		for (const page of this.jitCodePages) {
			this.coherency.markCodePage(page);
		}
		this.flushTlb();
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
		this.stateRegsU32 = new Uint32Array(this.wasmMem.buffer, this.metaBase, 32);
		this.stateU32 = new Uint32Array(this.wasmMem.buffer, this.metaBase, 64);
		this.xmmStateU64 = new BigUint64Array(this.wasmMem.buffer, this.metaBase + STATE_OFF.XMM, 32);
		this.ymmHiStateU8 = new Uint8Array(this.wasmMem.buffer, this.metaBase + STATE_OFF.YMM_HI, 256);
		this.aesScratchU8 = new Uint8Array(this.wasmMem.buffer, this.metaBase + STATE_OFF.AES_SCRATCH, 32);
		this.aesScratchU32 = new Uint32Array(this.wasmMem.buffer, this.metaBase + STATE_OFF.AES_SCRATCH, 8);
		this.sregSelU16 = new Uint16Array(this.wasmMem.buffer, this.metaBase + STATE_OFF.SREG_SEL, 8);
		this.crStateU64 = new BigUint64Array(this.wasmMem.buffer, this.metaBase + STATE_OFF.CR0, 4);
		this.crStateU32 = new Uint32Array(this.wasmMem.buffer, this.metaBase + STATE_OFF.CR0, 8);
		new Uint8Array(this.wasmMem.buffer, this.metaBase + RCP_DELTA_OFF, 1024).set(RCP_DELTA_BYTES);
		this.engXmmU64 = new BigUint64Array(engine.xmm.buffer, engine.xmm.byteOffset, 32);
		this.ramU8 = this.inlineMem ? new Uint8Array(this.wasmMem.buffer, 0, this.ramSize) : null;
		this.tlbVpn = new BigUint64Array(this.wasmMem.buffer, this.metaBase + TLB_VPN_OFF, TLB_SLOTS);
		this.tlbVpnU32 = new Uint32Array(this.wasmMem.buffer, this.metaBase + TLB_VPN_OFF, TLB_SLOTS * 2);
		this.tlbPhysFlags = new Uint32Array(this.wasmMem.buffer, this.metaBase + TLB_PHYS_FLAGS_OFF, TLB_SLOTS);
		this.dispatchRip = new BigUint64Array(this.wasmMem.buffer, this.metaBase + DISPATCH_RIP_OFF, DISPATCH_SLOTS);
		this.dispatchRipU32 = new Uint32Array(this.wasmMem.buffer, this.metaBase + DISPATCH_RIP_OFF, DISPATCH_SLOTS * 2);
		this.dispatchIdx = new Uint32Array(this.wasmMem.buffer, this.metaBase + DISPATCH_IDX_OFF, DISPATCH_SLOTS);
		this.tlbVpn.fill(MASK64);
		this.dispatchIdx.fill(0);
		if (this.inlineMem) {
			let byMeta = activeMetaTlbOwner.get(this.wasmMem);
			if (!byMeta) {
				byMeta = new Map();
				activeMetaTlbOwner.set(this.wasmMem, byMeta);
			}
			this.metaOwnerMap = byMeta;
		}

		this.funcTable = HAS_WASM_TAIL_CALL
			? new WebAssembly.Table({ initial: FUNC_TABLE_INIT, maximum: FUNC_TABLE_MAX, element: 'anyfunc' })
			: null;

		if (host.coherencyDomain instanceof X64JitCoherencyDomain) {
			this.coherency = host.coherencyDomain;
		} else if (this.inlineMem) {
			let domain = coherencyByWasmMem.get(this.wasmMem);
			if (!domain) {
				domain = new X64JitCoherencyDomain();
				coherencyByWasmMem.set(this.wasmMem, domain);
			}
			this.coherency = domain;
		} else {
			this.coherency = new X64JitCoherencyDomain();
		}
		this.coherency.register(this);

		this.kernelImports = this.makeImports(0);
		this.userImports = this.makeImports(3);
	}

	getStats(): X64WasmJitStats {
		return { ...this.stats };
	}

	flushTlb(): void {
		// Clearing tlbPhysFlags invalidates every inline WASM TLB slot (reqFlags always has READ or WRITE bit set).
		this.tlbPhysFlags.fill(0);
		this.jsTlbFlags.fill(0);
		this.dispatchIdx.fill(0);
		this.clearCrossPageEdges();
		this.execTlbCurGen++;
		if (this.execTlbCurGen >= 0x7FFFFFFF) {
			this.execTlbGen.fill(0);
			this.execTlbCurGen = 1;
		}
		if (this.metaOwnerMap !== null) {
			this.metaOwnerMap.set(this.metaBase, this);
		}
	}

	private clearCrossPageEdges(): void {
		const edges = this.crossPageEdgeGlobals;
		for (let i = 0; i < edges.length; i++) {
			edges[i].value = 0;
		}
		edges.length = 0;
	}

	private resetAllDirectEdges(): void {
		this.clearCrossPageEdges();
		for (const b of this.blocks.values()) {
			if (b.takenGlobal !== null) b.takenGlobal.value = 0;
			if (b.fallthroughGlobal !== null) b.fallthroughGlobal.value = 0;
		}
		for (const b of this.blocksAlias.values()) {
			if (b.takenGlobal !== null) b.takenGlobal.value = 0;
			if (b.fallthroughGlobal !== null) b.fallthroughGlobal.value = 0;
		}
	}

	private linkDirectEdge(
		src: CompiledX64Block,
		isTaken: boolean,
		dst: CompiledX64Block,
		sseAllowed: boolean,
		avxAllowed: boolean,
	): void {
		const g = isTaken ? src.takenGlobal : src.fallthroughGlobal;
		if (g === null || dst.cacheGen === 0 || dst.tableIdx <= 0 || dst.isUser !== src.isUser) return;
		const expectRip = isTaken ? src.targetRip : src.fallthroughRip;
		if (expectRip < 0n || dst.startRip !== expectRip) return;
		if ((!sseAllowed && dst.usesXmm) || (!avxAllowed && dst.usesAvx)) return;
		const samePage =
			dst.secondPhysPageNum < 0 &&
			(dst.startLo & ~0xFFF) === (src.startLo & ~0xFFF) &&
			dst.startHi === src.startHi;
		if (!samePage) {
			if (dst.secondPhysPageNum >= 0) return;
			const expectGen = (this.execTlbCurGen << 1) | (dst.isUser ? 1 : 0);
			const sPageLo = dst.startLo & ~0xFFF;
			const sPageHi = dst.startHi | 0;
			if (
				this.execTlbGen[dst.execSlot] !== expectGen ||
				this.execTlbPageLo[dst.execSlot] !== sPageLo ||
				this.execTlbPageHi[dst.execSlot] !== sPageHi ||
				this.execTlbPhysNum[dst.execSlot] !== dst.physPageNum
			) {
				return;
			}
			if ((g.value | 0) !== dst.tableIdx) {
				this.crossPageEdgeGlobals.push(g);
			}
		}
		if ((g.value | 0) === dst.tableIdx) return;
		g.value = dst.tableIdx;
		if (dst.incomingEdges === null) dst.incomingEdges = [g];
		else dst.incomingEdges.push(g);
	}

	private flushSharedMetaTlb(): void {
		this.tlbPhysFlags.fill(0);
		this.dispatchIdx.fill(0);
		if (this.metaOwnerMap !== null) {
			this.metaOwnerMap.set(this.metaBase, this);
		}
	}

	private canAllocateTableSlot(): boolean {
		return this.funcTable !== null && (this.freeTableSlots.length > 0 || this.nextTableIdx < FUNC_TABLE_MAX);
	}

	private releaseTableSlot(b: CompiledX64Block): void {
		if (b.tableIdx > 0 && this.funcTable !== null) {
			this.funcTable.set(b.tableIdx, null);
			this.freeTableSlots.push(b.tableIdx);
			b.tableIdx = 0;
		}
	}

	// a retired block drops its successor links so evicted blocks cannot pin each other (and their
	// WebAssembly instances) in long chains; live blocks drop links to retired ones when they meet them
	private retireBlock(b: CompiledX64Block): void {
		b.cacheGen = 0;
		b.nextTaken = null;
		b.nextFallthrough = null;
		if (b.takenGlobal !== null) b.takenGlobal.value = 0;
		if (b.fallthroughGlobal !== null) b.fallthroughGlobal.value = 0;
		if (b.incomingEdges !== null) {
			const edges = b.incomingEdges;
			for (let i = 0; i < edges.length; i++) edges[i].value = 0;
			b.incomingEdges = null;
		}
		this.releaseTableSlot(b);
	}

	private removeBlockFromPages(b: CompiledX64Block): void {
		const p1 = this.blocksByPage.get(b.physPage);
		if (p1) {
			p1.delete(b);
			if (p1.size === 0) {
				this.blocksByPage.delete(b.physPage);
				if (this.jitCodePages.delete(b.physPage)) {
					this.coherency.unmarkCodePage(b.physPage);
				}
			}
		}
		if (b.secondPhysPage >= 0n) {
			const p2 = this.blocksByPage.get(b.secondPhysPage);
			if (p2) {
				p2.delete(b);
				if (p2.size === 0) {
					this.blocksByPage.delete(b.secondPhysPage);
					if (this.jitCodePages.delete(b.secondPhysPage)) {
						this.coherency.unmarkCodePage(b.secondPhysPage);
					}
				}
			}
		}
	}

	private evictOldestBlocks(count: number): void {
		// Approximate LRU eviction: sample 256 blocks to estimate the 25th-percentile lastUsed
		// threshold, then evict only cold blocks without bumping cacheGen (so surviving hot blocks
		// keep their fastBlocks slots and direct block chains intact).
		const total = this.blocks.size;
		if (total === 0) return;
		const sampleSize = Math.min(256, total);
		const stride = Math.max(1, Math.floor(total / sampleSize));
		const sample: number[] = [];
		let idx = 0;
		for (const b of this.blocks.values()) {
			if (idx % stride === 0) {
				sample.push(b.lastUsed);
				if (sample.length >= sampleSize) break;
			}
			idx++;
		}
		sample.sort((a, b) => a - b);
		const threshold = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.25))] ?? 0;

		let removed = 0;
		for (const [paddr, b] of this.blocks) {
			if (removed >= count) break;
			if (b.lastUsed <= threshold) {
				this.retireBlock(b);
				this.blocks.delete(paddr);
				this.removeBlockFromPages(b);
				removed++;
			}
		}
		if (this.blocksAlias.size > 0 && removed < count) {
			for (const [aliasKey, b] of this.blocksAlias) {
				if (removed >= count) break;
				if (b.lastUsed <= threshold) {
					this.retireBlock(b);
					this.blocksAlias.delete(aliasKey);
					this.removeBlockFromPages(b);
					removed++;
				}
			}
		}
		// Fallback pass if lastUsed values were heavily tied.
		if (removed < (count >>> 1)) {
			for (const [paddr, b] of this.blocks) {
				if (removed >= count) break;
				this.retireBlock(b);
				this.blocks.delete(paddr);
				this.removeBlockFromPages(b);
				removed++;
			}
		}
		if (removed > 0) {
			const fast = this.fastBlocks;
			for (let i = 0; i < fast.length; i++) {
				const fb = fast[i];
				if (fb !== null && fb.cacheGen === 0) fast[i] = null;
			}
			this.dispatchIdx.fill(0);
			this.stats.cacheFlushes++;
		}
	}

	// Wait for all in-flight async WebAssembly.instantiate compiles to settle.
	async waitForPendingCompiles(): Promise<void> {
		while (this.pendingCompilePromises.size > 0) {
			await Promise.all(Array.from(this.pendingCompilePromises));
		}
	}

	clearCache(): void {
		if (
			this.blocks.size > 0 ||
			this.blocksAlias.size > 0 ||
			this.uncompilableK.size > 0 ||
			this.uncompilableU.size > 0 ||
			this.pendingCompilesK.size > 0 ||
			this.pendingCompilesU.size > 0
		) {
			for (const b of this.blocks.values()) this.retireBlock(b);
			for (const b of this.blocksAlias.values()) this.retireBlock(b);
			for (const page of this.jitCodePages) {
				this.coherency.unmarkCodePage(page);
			}
			this.blocks.clear();
			this.blocksAlias.clear();
			this.crossPageEdgeGlobals.length = 0;
			this.fastBlocks.fill(null);
			this.blocksByPage.clear();
			this.jitCodePages.clear();
			this.uncompilableK.clear();
			this.uncompilableU.clear();
			this.pendingCompilesK.clear();
			this.pendingCompilesU.clear();
			this.warmQueueK.length = 0;
			this.warmQueueU.length = 0;
			this.warmQueuedK.clear();
			this.warmQueuedU.clear();
			this.hitTags.fill(0);
			this.hitCounts.fill(0);
			this.slotKnown.fill(0);
			this.cacheGen++;
			this.stats.cacheFlushes++;
			this.coherency.clearSharedModules();
		}
		this.coldSkipRem = 0;
		this.flushTlb();
	}

	invalidateCodePage(physPage: bigint): void {
		this.coherency.invalidateCodePage(physPage);
	}

	invalidateCodePageNum(pageNum: number): void {
		this.coherency.invalidateCodePageNum(pageNum);
	}

	invalidateCodePageLocal(physPage: bigint): void {
		const page = physPage & ~0xFFFn;
		const set = this.blocksByPage.get(page);
		if (!set) return;
		for (const b of set) {
			this.retireBlock(b);
			if (this.blocks.get(b.physStartNum) === b) {
				this.blocks.delete(b.physStartNum);
			} else if (b.key.length > 0) {
				this.blocksAlias.delete(b.key);
			}
			const otherPage = b.physPage === page ? b.secondPhysPage : b.physPage;
			if (otherPage >= 0n && otherPage !== page) {
				const otherSet = this.blocksByPage.get(otherPage);
				if (otherSet) {
					otherSet.delete(b);
					if (otherSet.size === 0) {
						this.blocksByPage.delete(otherPage);
						if (this.jitCodePages.delete(otherPage)) {
							this.coherency.unmarkCodePage(otherPage);
						}
					}
				}
			}
		}
		const pageNum = Number(page);
		if (this.uncompilableK.size > 0) {
			for (const p of this.uncompilableK) {
				if (p - (p & 0xFFF) === pageNum) this.uncompilableK.delete(p);
			}
		}
		if (this.uncompilableU.size > 0) {
			for (const p of this.uncompilableU) {
				if (p - (p & 0xFFF) === pageNum) this.uncompilableU.delete(p);
			}
		}
		this.blocksByPage.delete(page);
		if (this.jitCodePages.delete(page)) {
			this.coherency.unmarkCodePage(page);
		}
		this.dispatchIdx.fill(0);
		this.warmQueueK.length = 0;
		this.warmQueueU.length = 0;
		this.warmQueuedK.clear();
		this.warmQueuedU.clear();
		this.coldSkipRem = 0;
		this.smcInvalidatedInRun = true;
		this.stats.smcInvalidations++;
	}

	private joinAddr(lo: number, hi: number): bigint {
		return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
	}

	private populateTlbSlotNum(uLo: number, uHi: number, physPageNum: number, cpl: number, writable: boolean): void {
		if (!this.inlineMem) return;
		if (physPageNum < 0 || physPageNum + 0x1000 > this.ramSize || physPageNum >= 0x100000000) return;
		// Never bypass VGA/BIOS MMIO hole (0xA0000..0xFFFFF) with direct RAM loads/stores.
		if (physPageNum >= 0xA0000 && physPageNum < 0x100000) return;
		const vpnLo = ((uLo >>> 12) | ((uHi & 0xFFF) << 20)) >>> 0;
		const vpnHi = (uHi >>> 12) >>> 0;
		const slot = vpnLo & TLB_MASK;
		let flags = X64_TLB_READ;
		if (writable && !this.coherency.isCodePageNum(physPageNum >>> 12)) {
			flags |= X64_TLB_WRITE;
		}
		if (cpl === 3) flags |= X64_TLB_USER;
		const s2 = slot * 2;
		this.tlbVpnU32[s2] = vpnLo;
		this.tlbVpnU32[s2 + 1] = vpnHi;
		this.tlbPhysFlags[slot] = ((physPageNum >>> 0) | flags) >>> 0;
	}

	clearTlbWriteForPhysPage(physPage: bigint): void {
		const physPageNum = Number(physPage);
		for (let i = 0; i < 2048; i++) {
			if ((this.jsTlbFlags[i] & X64_TLB_WRITE) !== 0 && this.jsTlbPhysNum[i] === physPageNum) {
				this.jsTlbFlags[i] &= ~X64_TLB_WRITE;
			}
		}
		if (!this.inlineMem) return;
		const p32 = Number(physPage) >>> 0;
		for (let i = 0; i < TLB_SLOTS; i++) {
			const pf = this.tlbPhysFlags[i];
			if ((pf & X64_TLB_WRITE) !== 0 && ((pf & ~0xFFF) >>> 0) === p32) {
				this.tlbPhysFlags[i] = (pf & ~X64_TLB_WRITE) >>> 0;
			}
		}
	}

	private makeImports(cpl: number): WebAssembly.Imports {
		const eng = this.engine;
		const reqR = X64_TLB_READ | (cpl === 3 ? X64_TLB_USER : 0);
		const reqW = X64_TLB_WRITE | (cpl === 3 ? X64_TLB_USER : 0);
		const jsLo = this.jsTlbLo;
		const jsHi = this.jsTlbHi;
		const jsPhysNum = this.jsTlbPhysNum;
		const jsFlags = this.jsTlbFlags;
		const ramSize = eng.ramSize;
		const memIdx = STATE_OFF.MEM_VAL >>> 2;

		const fillJsTlbNum = (uLo: number, uHi: number, physPageNum: number, writable: boolean): void => {
			const slot = (uLo >>> 12) & 0x7FF;
			let f = X64_TLB_READ;
			const pageNum = physPageNum < 0x100000000 ? (physPageNum >>> 12) : Math.floor(physPageNum / 4096);
			if (writable && !this.coherency.isCodePageNum(pageNum)) f |= X64_TLB_WRITE;
			if (cpl === 3) f |= X64_TLB_USER;
			jsLo[slot] = uLo & ~0xFFF;
			jsHi[slot] = uHi | 0;
			jsPhysNum[slot] = physPageNum;
			jsFlags[slot] = f;
		};

		const translateReadFastNum = (lo: number, hi: number): number => {
			const uLo = lo >>> 0;
			const uHi = hi >>> 0;
			const off = uLo & 0xFFF;
			const pageLo = uLo & ~0xFFF;
			const slot = (uLo >>> 12) & 0x7FF;
			const f = jsFlags[slot];
			if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (f & reqR) === reqR) {
				const physPageNum = jsPhysNum[slot];
				if (this.inlineMem) {
					this.populateTlbSlotNum(uLo, uHi, physPageNum, cpl, (f & X64_TLB_WRITE) !== 0);
				}
				return physPageNum + off;
			}
			const p = eng.mmu.translateNum(uLo, uHi, 0, cpl);
			const physPageNum = p - off;
			const writable = eng.mmu.lastTranslateWritable;
			fillJsTlbNum(uLo, uHi, physPageNum, writable);
			this.populateTlbSlotNum(uLo, uHi, physPageNum, cpl, writable);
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
			let hitSelfSmc = false;
			for (let i = 0; i < sz; i++) {
				const p = paddrs[i];
				const physPage = p & ~0xFFFn;
				eng.phys.writeU8(p, Number((val >> BigInt(i * 8)) & 0xFFn));
				if (this.coherency.isCodePage(physPage)) {
					if (this.jitCodePages.has(physPage)) hitSelfSmc = true;
					this.coherency.invalidateCodePage(physPage);
				}
			}
			if (hitSelfSmc) throw SMC_BAILOUT;
		};

		const writeSlowNum = (lo: number, hi: number, sz: 1 | 2 | 4 | 8, valNum: number): void => {
			const uLo = lo >>> 0;
			const uHi = hi >>> 0;
			const off = uLo & 0xFFF;
			const p = eng.mmu.translateNum(uLo, uHi, 1, cpl);
			const physPageNum = p - off;
			const pageNum = physPageNum < 0x100000000 ? (physPageNum >>> 12) : Math.floor(physPageNum / 4096);
			const hitAnySmc = this.coherency.isCodePageNum(pageNum);
			let hitSelfSmc = false;
			const ramU8 = eng.ramU8;
			const ramView = eng.ramView;
			if (ramU8 !== null && ramView !== null && p >= 0 && p + sz <= ramSize && (p + sz <= 0xA0000 || p >= 0x100000)) {
				if (sz === 1) ramU8[p] = valNum & 0xFF;
				else if (sz === 2) ramView.setUint16(p, valNum & 0xFFFF, true);
				else if (sz === 4) ramView.setUint32(p, valNum >>> 0, true);
				else {
					ramView.setUint32(p, this.stateU32[memIdx], true);
					ramView.setUint32(p + 4, this.stateU32[memIdx + 1], true);
				}
			} else {
				const pBig = BigInt(p);
				if (sz === 1) eng.phys.writeU8(pBig, valNum & 0xFF);
				else if (sz === 2) eng.phys.writeU16(pBig, valNum & 0xFFFF);
				else if (sz === 4) eng.phys.writeU32(pBig, valNum >>> 0);
				else eng.phys.writeU64(pBig, this.stateU64[STATE_OFF.MEM_VAL >>> 3] & MASK64);
			}
			if (hitAnySmc) {
				const physPage = BigInt(physPageNum);
				hitSelfSmc = this.jitCodePages.has(physPage);
				this.coherency.invalidateCodePage(physPage);
				if (hitSelfSmc) throw SMC_BAILOUT;
			}
			fillJsTlbNum(uLo, uHi, physPageNum, true);
			this.populateTlbSlotNum(uLo, uHi, physPageNum, cpl, true);
		};

		const metaGlobal = new WebAssembly.Global({ value: 'i32', mutable: false }, this.metaBase | 0);
		return {
			e: {
				m: this.wasmMem,
				b: metaGlobal,
				...(this.funcTable ? { t: this.funcTable } : {}),
				r8: (lo: number, hi: number): number => {
					const p = translateReadFastNum(lo, hi);
					const ramU8 = eng.ramU8;
					if (ramU8 !== null && p >= 0 && p < ramSize && (p < 0xA0000 || p >= 0x100000)) {
						return ramU8[p];
					}
					return eng.phys.readU8(BigInt(p));
				},
				r16: (lo: number, hi: number): number => {
					if ((lo & 0xFFF) <= 0xFFE) {
						const p = translateReadFastNum(lo, hi);
						const ramView = eng.ramView;
						if (ramView !== null && p >= 0 && p + 2 <= ramSize && (p + 2 <= 0xA0000 || p >= 0x100000)) {
							return ramView.getUint16(p, true);
						}
						return eng.phys.readU16(BigInt(p));
					}
					return Number(readCross(lo, hi, 2));
				},
				r32: (lo: number, hi: number): number => {
					if ((lo & 0xFFF) <= 0xFFC) {
						const p = translateReadFastNum(lo, hi);
						const ramView = eng.ramView;
						if (ramView !== null && p >= 0 && p + 4 <= ramSize && (p + 4 <= 0xA0000 || p >= 0x100000)) {
							return ramView.getInt32(p, true);
						}
						return eng.phys.readU32(BigInt(p)) | 0;
					}
					return Number(readCross(lo, hi, 4)) | 0;
				},
				r64: (lo: number, hi: number): void => {
					if ((lo & 0xFFF) <= 0xFF8) {
						const p = translateReadFastNum(lo, hi);
						const ramView = eng.ramView;
						if (ramView !== null && p >= 0 && p + 8 <= ramSize && (p + 8 <= 0xA0000 || p >= 0x100000)) {
							this.stateU32[memIdx] = ramView.getUint32(p, true);
							this.stateU32[memIdx + 1] = ramView.getUint32(p + 4, true);
							return;
						}
						this.stateU64[STATE_OFF.MEM_VAL >>> 3] = eng.phys.readU64(BigInt(p));
						return;
					}
					this.stateU64[STATE_OFF.MEM_VAL >>> 3] = readCross(lo, hi, 8);
				},
				w8: (lo: number, hi: number, v: number): void => {
					const pageLo = lo & ~0xFFF;
					const slot = (lo >>> 12) & 0x7FF;
					if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (jsFlags[slot] & reqW) === reqW) {
						const physPageNum = jsPhysNum[slot];
						if (this.inlineMem) {
							this.populateTlbSlotNum(lo >>> 0, hi >>> 0, physPageNum, cpl, true);
						}
						const p = physPageNum + (lo & 0xFFF);
						const ramU8 = eng.ramU8;
						if (ramU8 !== null && p >= 0 && p < ramSize && (p < 0xA0000 || p >= 0x100000)) {
							ramU8[p] = v & 0xFF;
						} else {
							eng.phys.writeU8(BigInt(p), v & 0xFF);
						}
						return;
					}
					writeSlowNum(lo, hi, 1, v);
				},
				w16: (lo: number, hi: number, v: number): void => {
					const off = lo & 0xFFF;
					if (off <= 0xFFE) {
						const pageLo = lo & ~0xFFF;
						const slot = (lo >>> 12) & 0x7FF;
						if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (jsFlags[slot] & reqW) === reqW) {
							const physPageNum = jsPhysNum[slot];
							if (this.inlineMem) {
								this.populateTlbSlotNum(lo >>> 0, hi >>> 0, physPageNum, cpl, true);
							}
							const p = physPageNum + off;
							const ramView = eng.ramView;
							if (ramView !== null && p >= 0 && p + 2 <= ramSize && (p + 2 <= 0xA0000 || p >= 0x100000)) {
								ramView.setUint16(p, v & 0xFFFF, true);
							} else {
								eng.phys.writeU16(BigInt(p), v & 0xFFFF);
							}
							return;
						}
						writeSlowNum(lo, hi, 2, v);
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
							const physPageNum = jsPhysNum[slot];
							if (this.inlineMem) {
								this.populateTlbSlotNum(lo >>> 0, hi >>> 0, physPageNum, cpl, true);
							}
							const p = physPageNum + off;
							const ramView = eng.ramView;
							if (ramView !== null && p >= 0 && p + 4 <= ramSize && (p + 4 <= 0xA0000 || p >= 0x100000)) {
								ramView.setUint32(p, v >>> 0, true);
							} else {
								eng.phys.writeU32(BigInt(p), v >>> 0);
							}
							return;
						}
						writeSlowNum(lo, hi, 4, v);
						return;
					}
					writeCross(lo, hi, 4, BigInt(v >>> 0));
				},
				w64: (lo: number, hi: number): void => {
					const off = lo & 0xFFF;
					if (off <= 0xFF8) {
						const pageLo = lo & ~0xFFF;
						const slot = (lo >>> 12) & 0x7FF;
						if (jsLo[slot] === pageLo && jsHi[slot] === (hi | 0) && (jsFlags[slot] & reqW) === reqW) {
							const physPageNum = jsPhysNum[slot];
							if (this.inlineMem) {
								this.populateTlbSlotNum(lo >>> 0, hi >>> 0, physPageNum, cpl, true);
							}
							const p = physPageNum + off;
							const ramView = eng.ramView;
							if (ramView !== null && p >= 0 && p + 8 <= ramSize && (p + 8 <= 0xA0000 || p >= 0x100000)) {
								ramView.setUint32(p, this.stateU32[memIdx], true);
								ramView.setUint32(p + 4, this.stateU32[memIdx + 1], true);
							} else {
								eng.phys.writeU64(BigInt(p), this.stateU64[STATE_OFF.MEM_VAL >>> 3]);
							}
							return;
						}
						writeSlowNum(lo, hi, 8, 0);
						return;
					}
					writeCross(lo, hi, 8, this.stateU64[STATE_OFF.MEM_VAL >>> 3]);
				},
				hleCall: (nextRip: bigint): number => {
					const s = this.stateU64;
					const trapRip = (BigInt.asUintN(64, nextRip) - 3n) & MASK64;
					for (let r = 0; r < 16; r++) eng.regs[r] = s[r];
					eng.rflags = s[STATE_OFF.RFLAGS >>> 3];
					eng.cr8 = s[STATE_OFF.CR8 >>> 3] & 0xFn;
					eng.rip = BigInt.asUintN(64, nextRip);
					if (eng.hleCallback === null) {
						eng.rip = trapRip;
						s[STATE_OFF.RIP >>> 3] = trapRip;
						return -1;
					}
					let rc: number;
					try {
						rc = eng.hleCallback(eng.rip) | 0;
					} catch (err) {
						eng.rip = trapRip;
						s[STATE_OFF.RIP >>> 3] = trapRip;
						throw err;
					}
					if (rc !== 0) {
						eng.rip = trapRip;
						s[STATE_OFF.RIP >>> 3] = trapRip;
						return rc;
					}
					for (let r = 0; r < 16; r++) s[r] = eng.regs[r];
					s[STATE_OFF.RFLAGS >>> 3] = eng.rflags;
					s[STATE_OFF.CR8 >>> 3] = eng.cr8 & 0xFn;
					s[STATE_OFF.RIP >>> 3] = eng.rip & MASK64;
					return 0;
				},
				aux: (op: number, arg: number): number => {
					const s8 = this.aesScratchU8;
					const s32 = this.aesScratchU32;
					if (op === 0) {
						// AESENC: state in s8[0..15], roundKey in s8[16..31]
						const t0 = AES_TE0[s8[0]] ^ AES_TE1[s8[5]] ^ AES_TE2[s8[10]] ^ AES_TE3[s8[15]] ^ s32[4];
						const t1 = AES_TE0[s8[4]] ^ AES_TE1[s8[9]] ^ AES_TE2[s8[14]] ^ AES_TE3[s8[3]] ^ s32[5];
						const t2 = AES_TE0[s8[8]] ^ AES_TE1[s8[13]] ^ AES_TE2[s8[2]] ^ AES_TE3[s8[7]] ^ s32[6];
						const t3 = AES_TE0[s8[12]] ^ AES_TE1[s8[1]] ^ AES_TE2[s8[6]] ^ AES_TE3[s8[11]] ^ s32[7];
						s32[0] = t0; s32[1] = t1; s32[2] = t2; s32[3] = t3;
						return 0;
					}
					if (op === 1) {
						// AESENCLAST
						const t0 = AES_SBOX[s8[0]] | (AES_SBOX[s8[5]] << 8) | (AES_SBOX[s8[10]] << 16) | (AES_SBOX[s8[15]] << 24);
						const t1 = AES_SBOX[s8[4]] | (AES_SBOX[s8[9]] << 8) | (AES_SBOX[s8[14]] << 16) | (AES_SBOX[s8[3]] << 24);
						const t2 = AES_SBOX[s8[8]] | (AES_SBOX[s8[13]] << 8) | (AES_SBOX[s8[2]] << 16) | (AES_SBOX[s8[7]] << 24);
						const t3 = AES_SBOX[s8[12]] | (AES_SBOX[s8[1]] << 8) | (AES_SBOX[s8[6]] << 16) | (AES_SBOX[s8[11]] << 24);
						s32[0] = t0 ^ s32[4]; s32[1] = t1 ^ s32[5]; s32[2] = t2 ^ s32[6]; s32[3] = t3 ^ s32[7];
						return 0;
					}
					if (op === 2) {
						// AESDEC
						const t0 = AES_TD0[s8[0]] ^ AES_TD1[s8[13]] ^ AES_TD2[s8[10]] ^ AES_TD3[s8[7]] ^ s32[4];
						const t1 = AES_TD0[s8[4]] ^ AES_TD1[s8[1]] ^ AES_TD2[s8[14]] ^ AES_TD3[s8[11]] ^ s32[5];
						const t2 = AES_TD0[s8[8]] ^ AES_TD1[s8[5]] ^ AES_TD2[s8[2]] ^ AES_TD3[s8[15]] ^ s32[6];
						const t3 = AES_TD0[s8[12]] ^ AES_TD1[s8[9]] ^ AES_TD2[s8[6]] ^ AES_TD3[s8[3]] ^ s32[7];
						s32[0] = t0; s32[1] = t1; s32[2] = t2; s32[3] = t3;
						return 0;
					}
					if (op === 3) {
						// AESDECLAST
						const t0 = AES_INV_SBOX[s8[0]] | (AES_INV_SBOX[s8[13]] << 8) | (AES_INV_SBOX[s8[10]] << 16) | (AES_INV_SBOX[s8[7]] << 24);
						const t1 = AES_INV_SBOX[s8[4]] | (AES_INV_SBOX[s8[1]] << 8) | (AES_INV_SBOX[s8[14]] << 16) | (AES_INV_SBOX[s8[11]] << 24);
						const t2 = AES_INV_SBOX[s8[8]] | (AES_INV_SBOX[s8[5]] << 8) | (AES_INV_SBOX[s8[2]] << 16) | (AES_INV_SBOX[s8[15]] << 24);
						const t3 = AES_INV_SBOX[s8[12]] | (AES_INV_SBOX[s8[9]] << 8) | (AES_INV_SBOX[s8[6]] << 16) | (AES_INV_SBOX[s8[3]] << 24);
						s32[0] = t0 ^ s32[4]; s32[1] = t1 ^ s32[5]; s32[2] = t2 ^ s32[6]; s32[3] = t3 ^ s32[7];
						return 0;
					}
					if (op === 4) {
						// AESIMC: src in s8[16..31] -> dst in s8[0..15]
						s32[0] = AES_IMC0[s8[16]] ^ AES_IMC1[s8[17]] ^ AES_IMC2[s8[18]] ^ AES_IMC3[s8[19]];
						s32[1] = AES_IMC0[s8[20]] ^ AES_IMC1[s8[21]] ^ AES_IMC2[s8[22]] ^ AES_IMC3[s8[23]];
						s32[2] = AES_IMC0[s8[24]] ^ AES_IMC1[s8[25]] ^ AES_IMC2[s8[26]] ^ AES_IMC3[s8[27]];
						s32[3] = AES_IMC0[s8[28]] ^ AES_IMC1[s8[29]] ^ AES_IMC2[s8[30]] ^ AES_IMC3[s8[31]];
						return 0;
					}
					if (op === 5) {
						// AESKEYGENASSIST: src in s8[16..31], arg = rcon -> dst in s8[0..15]
						const rc = arg & 0xFF;
						const s10 = AES_SBOX[s8[20]], s11 = AES_SBOX[s8[21]], s12 = AES_SBOX[s8[22]], s13 = AES_SBOX[s8[23]];
						const s30 = AES_SBOX[s8[28]], s31 = AES_SBOX[s8[29]], s32b = AES_SBOX[s8[30]], s33 = AES_SBOX[s8[31]];
						s32[0] = s10 | (s11 << 8) | (s12 << 16) | (s13 << 24);
						s32[1] = (s11 ^ rc) | (s12 << 8) | (s13 << 16) | (s10 << 24);
						s32[2] = s30 | (s31 << 8) | (s32b << 16) | (s33 << 24);
						s32[3] = (s31 ^ rc) | (s32b << 8) | (s33 << 16) | (s30 << 24);
						return 0;
					}
					if (op === 6) {
						// RDRAND / RDSEED: 64-bit random value -> STATE_OFF.MEM_VAL
						const hi = BigInt((Math.random() * 0x100000000) >>> 0);
						const lo = BigInt((Math.random() * 0x100000000) >>> 0);
						this.stateU64[STATE_OFF.MEM_VAL >>> 3] = (hi << 32n) | lo;
						return 0;
					}
					if (op === 7) {
						// VERR / VERW: arg = (isVerw ? 0x10000 : 0) | (sel & 0xFFFF)
						const sel = arg & 0xFFFF;
						if ((sel & 0xFFFC) === 0) return 0;
						const off = sel & 0xFFF8;
						const ldt = (sel & 4) !== 0;
						const base = ldt ? eng.ldtr.base : eng.gdtr.base;
						const limit = ldt ? eng.ldtr.limit : eng.gdtr.limit;
						if (off + 7 > limit) return 0;
						const dAddr = (base + BigInt(off)) & MASK64;
						const p = eng.mmu.translate(dAddr, 'read', 0);
						const d = eng.phys.readU64(p);
						if (((d >> 44n) & 1n) === 0n) return 0;
						const type = Number((d >> 40n) & 0xFn);
						const dpl = Number((d >> 45n) & 3n);
						const code = (type & 8) !== 0;
						if (!((code && (type & 4) !== 0) || (dpl >= eng.cpl && dpl >= (sel & 3)))) return 0;
						const isVerw = (arg & 0x10000) !== 0;
						return (isVerw ? (!code && (type & 2) !== 0) : (!code || (type & 2) !== 0)) ? 1 : 0;
					}
					if (op === 8) {
						// MOV CR3 / CR4, val (arg = crNum, STATE_OFF.MEM_VAL = val)
						const val = this.stateU64[STATE_OFF.MEM_VAL >>> 3] & MASK64;
						if (arg === 3) {
							eng.cr3 = val;
							eng.syncMmu();
							eng.mmu.flushTlb(false);
							this.crStateU64[2] = val;
							this.checkMmuSync();
						} else if (arg === 4) {
							const oldPge = (eng.cr4 & (1n << 7n)) !== 0n;
							eng.cr4 = val;
							eng.syncMmu();
							if (oldPge !== ((val & (1n << 7n)) !== 0n)) eng.mmu.flushTlb(true);
							this.crStateU64[3] = val;
							this.checkMmuSync();
						}
						return 0;
					}
					if (op === 9) {
						// RDMSR: arg = msrId -> STATE_OFF.MEM_VAL
						const msrId = arg >>> 0;
						let val: bigint;
						if (msrId === 0xC0000100) val = this.stateU64[STATE_OFF.FS_BASE >>> 3];
						else if (msrId === 0xC0000101) val = this.stateU64[STATE_OFF.GS_BASE >>> 3];
						else if (msrId === 0xC0000102) val = this.stateU64[STATE_OFF.KERNEL_GS_BASE >>> 3];
						else if (msrId === 0xC0000103) val = this.stateU64[STATE_OFF.TSC_AUX >>> 3];
						else if (
							msrId === 0xC0000080 || msrId === 0xC0000081 ||
							msrId === 0xC0000082 || msrId === 0xC0000083 || msrId === 0xC0000084
						) {
							val = eng.msr.read(msrId);
						} else {
							const delegated = eng.onMsrRead ? eng.onMsrRead(msrId) : null;
							val = delegated !== null ? (delegated & MASK64) : eng.msr.read(msrId);
						}
						this.stateU64[STATE_OFF.MEM_VAL >>> 3] = val & MASK64;
						return 0;
					}
					return 0;
				},
			},
		};
	}

	private checkMmuSync(checkSharedMeta = true): void {
		const eng = this.engine;
		const mmuChanged =
			this.lastCr3Lo !== eng.cr3U32[0] ||
			this.lastCr3Hi !== eng.cr3U32[1] ||
			this.lastCr0Lo !== eng.cr0U32[0] ||
			this.lastCr0Hi !== eng.cr0U32[1] ||
			this.lastCr4Lo !== eng.cr4U32[0] ||
			this.lastCr4Hi !== eng.cr4U32[1] ||
			this.lastEferLo !== eng.msr.eferU32[0] ||
			this.lastEferHi !== eng.msr.eferU32[1] ||
			this.lastTlbVersion !== eng.mmu.tlbVersion;
		if (mmuChanged) {
			eng.syncMmu();
			this.lastCr3Lo = eng.cr3U32[0];
			this.lastCr3Hi = eng.cr3U32[1];
			this.lastCr0Lo = eng.cr0U32[0];
			this.lastCr0Hi = eng.cr0U32[1];
			this.lastCr4Lo = eng.cr4U32[0];
			this.lastCr4Hi = eng.cr4U32[1];
			this.lastEferLo = eng.msr.eferU32[0];
			this.lastEferHi = eng.msr.eferU32[1];
			this.lastTlbVersion = eng.mmu.tlbVersion;
			this.flushTlb();
		} else if (checkSharedMeta && this.metaOwnerMap !== null && this.metaOwnerMap.get(this.metaBase) !== this) {
			this.flushSharedMetaTlb();
		}
	}

	private translateExecFastNum(uLo: number, uHi: number, isUser: boolean): number {
		const pageLo = uLo & ~0xFFF;
		const pageHi = uHi | 0;
		const slot = (uLo >>> 12) & EXEC_TLB_MASK;
		const expectGen = (this.execTlbCurGen << 1) | (isUser ? 1 : 0);
		if (this.execTlbGen[slot] === expectGen && this.execTlbPageLo[slot] === pageLo && this.execTlbPageHi[slot] === pageHi) {
			return this.execTlbPhysNum[slot] + (uLo & 0xFFF);
		}
		const paddr = this.engine.mmu.translateNum(uLo, uHi, 2, isUser ? 3 : 0);
		const physPageNum = paddr - (uLo & 0xFFF);
		this.execTlbPageLo[slot] = pageLo;
		this.execTlbPageHi[slot] = pageHi;
		this.execTlbPhysNum[slot] = physPageNum;
		this.execTlbPhysLo[slot] = physPageNum >>> 0;
		this.execTlbGen[slot] = expectGen;
		return paddr;
	}

	private insertDispatchEntry(b: CompiledX64Block, isUser: boolean, sseAllowed: boolean, avxAllowed: boolean): void {
		if (b.tableIdx > 0 && (sseAllowed || !b.usesXmm) && (avxAllowed || !b.usesAvx)) {
			const dSlot = b.dispatchSlot;
			const d2 = dSlot * 2;
			this.dispatchRipU32[d2] = b.startLo;
			this.dispatchRipU32[d2 + 1] = b.startHi;
			this.dispatchIdx[dSlot] = isUser ? ((b.tableIdx | 0x80000000) >>> 0) : b.tableIdx;
		}
	}

	private preseedDispatchSuccessor(
		sBlk: CompiledX64Block | null,
		parentPageLo: number,
		parentPageHi: number,
		isUser: boolean,
		sseAllowed: boolean,
		avxAllowed: boolean,
		expectGen: number,
	): void {
		if (sBlk === null || sBlk.cacheGen === 0 || sBlk.isUser !== isUser || sBlk.secondPhysPageNum >= 0) return;
		const sPageLo = sBlk.startLo & ~0xFFF;
		const sPageHi = sBlk.startHi | 0;
		if (
			(sPageLo === parentPageLo && sPageHi === parentPageHi) ||
			(this.execTlbGen[sBlk.execSlot] === expectGen &&
				this.execTlbPageLo[sBlk.execSlot] === sPageLo &&
				this.execTlbPageHi[sBlk.execSlot] === sPageHi &&
				this.execTlbPhysNum[sBlk.execSlot] === sBlk.physPageNum)
		) {
			this.insertDispatchEntry(sBlk, isUser, sseAllowed, avxAllowed);
		}
	}

	private applyYmmZeroMask(): void {
		const ymmZeroMask = this.stateU32[STATE_OFF.YMM_ZERO_MASK >>> 2] & 0xFFFF;
		if (ymmZeroMask === 0) return;
		const eng = this.engine;
		const hi = eng.ymmHi;
		const base = eng.ymmHiBase;
		const stride = eng.ymmHiStride;
		if (ymmZeroMask === 0xFFFF && base === 0 && stride === 16) {
			hi.fill(0, 0, 256);
		} else {
			for (let m = ymmZeroMask; m !== 0; ) {
				const lsb = m & -m;
				const r = 31 - Math.clz32(lsb);
				m ^= lsb;
				const hb = base + r * stride;
				hi.fill(0, hb, hb + 16);
			}
		}
		this.stateU32[STATE_OFF.YMM_ZERO_MASK >>> 2] = 0;
	}

	private syncXmmToWasm(sseAllowed: boolean): boolean {
		if (!sseAllowed) return false;
		if (!this.burstXmmSynced) {
			this.xmmStateU64.set(this.engXmmU64);
			this.stateU32[STATE_OFF.XMM_SYNCED >>> 2] = 1;
			this.burstXmmSynced = true;
		}
		return true;
	}

	private syncYmmToWasm(sseAllowed: boolean, avxAllowed: boolean): boolean {
		if (!avxAllowed || !this.syncXmmToWasm(sseAllowed)) return false;
		if (!this.burstYmmSynced) {
			this.applyYmmZeroMask();
			const eng = this.engine;
			const hi = eng.ymmHi;
			const base = eng.ymmHiBase;
			const stride = eng.ymmHiStride;
			if (base === 0 && stride === 16) {
				this.ymmHiStateU8.set(hi.subarray(0, 256));
			} else {
				for (let r = 0; r < 16; r++) {
					const hb = base + r * stride;
					this.ymmHiStateU8.set(hi.subarray(hb, hb + 16), r * 16);
				}
			}
			this.stateU32[STATE_OFF.YMM_SYNCED >>> 2] = 1;
			this.burstYmmSynced = true;
		}
		return true;
	}

	private flushXmmOut(): void {
		if (this.burstXmmSynced) {
			this.engXmmU64.set(this.xmmStateU64);
		}
		if (this.burstYmmSynced) {
			const eng = this.engine;
			const hi = eng.ymmHi;
			const base = eng.ymmHiBase;
			const stride = eng.ymmHiStride;
			if (base === 0 && stride === 16) {
				hi.set(this.ymmHiStateU8);
			} else {
				for (let r = 0; r < 16; r++) {
					hi.set(this.ymmHiStateU8.subarray(r * 16, r * 16 + 16), base + r * stride);
				}
			}
		} else {
			this.applyYmmZeroMask();
		}
	}

	private commitBurstExit(
		done: number,
		ripSrcIdx: number,
		origGsLo: number,
		origGsHi: number,
		origKgsLo: number,
		origKgsHi: number,
		origCr8: number,
		origCr2Lo: number,
		origCr2Hi: number,
		tscLo: number,
		tscHi: number,
	): void {
		const eng = this.engine;
		const s = this.stateU64;
		const s32 = this.stateU32;
		eng.regsU32.set(this.stateRegsU32);
		this.flushXmmOut();
		eng.mxcsr = s32[STATE_OFF.MXCSR >>> 2] >>> 0;
		if (this.crStateU32[2] !== origCr2Lo || this.crStateU32[3] !== origCr2Hi) {
			eng.cr2U32[0] = this.crStateU32[2];
			eng.cr2U32[1] = this.crStateU32[3];
		}
		const gsIdx = STATE_OFF.GS_BASE >>> 2;
		if (s32[gsIdx] !== origGsLo || s32[gsIdx + 1] !== origGsHi) {
			eng.msr.gsBaseU32[0] = s32[gsIdx];
			eng.msr.gsBaseU32[1] = s32[gsIdx + 1];
			if (eng.onMsrWrite) eng.onMsrWrite(0xC0000101, s[STATE_OFF.GS_BASE >>> 3]);
		}
		const kgsIdx = STATE_OFF.KERNEL_GS_BASE >>> 2;
		if (s32[kgsIdx] !== origKgsLo || s32[kgsIdx + 1] !== origKgsHi) {
			eng.msr.kernelGsBaseU32[0] = s32[kgsIdx];
			eng.msr.kernelGsBaseU32[1] = s32[kgsIdx + 1];
			if (eng.onMsrWrite) eng.onMsrWrite(0xC0000102, s[STATE_OFF.KERNEL_GS_BASE >>> 3]);
		}
		eng.ripU32[0] = s32[ripSrcIdx];
		eng.ripU32[1] = s32[ripSrcIdx + 1];
		const rflagsIdx = STATE_OFF.RFLAGS >>> 2;
		eng.rflagsU32[0] = s32[rflagsIdx];
		eng.rflagsU32[1] = s32[rflagsIdx + 1];
		const newCr8 = s32[STATE_OFF.CR8 >>> 2] & 0xF;
		if (newCr8 !== origCr8) {
			eng.cr8U32[0] = newCr8;
			eng.cr8U32[1] = 0;
		}
		const newTscLo = tscLo + done;
		eng.tscU32[0] = newTscLo >>> 0;
		eng.tscU32[1] = (tscHi + Math.floor(newTscLo / 0x100000000)) >>> 0;
		eng.addInsnCount(done);
		this.stats.jitInstructions += done;
	}

	private refreshWasmViews(): void {
		const buf = this.wasmMem.buffer;
		this.stateU64 = new BigUint64Array(buf, this.metaBase, 32);
		this.stateRegsU32 = new Uint32Array(buf, this.metaBase, 32);
		this.stateU32 = new Uint32Array(buf, this.metaBase, 64);
		this.xmmStateU64 = new BigUint64Array(buf, this.metaBase + STATE_OFF.XMM, 32);
		this.ymmHiStateU8 = new Uint8Array(buf, this.metaBase + STATE_OFF.YMM_HI, 256);
		this.aesScratchU8 = new Uint8Array(buf, this.metaBase + STATE_OFF.AES_SCRATCH, 32);
		this.aesScratchU32 = new Uint32Array(buf, this.metaBase + STATE_OFF.AES_SCRATCH, 8);
		this.sregSelU16 = new Uint16Array(buf, this.metaBase + STATE_OFF.SREG_SEL, 8);
		this.crStateU64 = new BigUint64Array(buf, this.metaBase + STATE_OFF.CR0, 4);
		this.crStateU32 = new Uint32Array(buf, this.metaBase + STATE_OFF.CR0, 8);
		this.ramU8 = this.inlineMem ? new Uint8Array(buf, 0, this.ramSize) : null;
		this.tlbVpn = new BigUint64Array(buf, this.metaBase + TLB_VPN_OFF, TLB_SLOTS);
		this.tlbVpnU32 = new Uint32Array(buf, this.metaBase + TLB_VPN_OFF, TLB_SLOTS * 2);
		this.tlbPhysFlags = new Uint32Array(buf, this.metaBase + TLB_PHYS_FLAGS_OFF, TLB_SLOTS);
		this.dispatchRip = new BigUint64Array(buf, this.metaBase + DISPATCH_RIP_OFF, DISPATCH_SLOTS);
		this.dispatchRipU32 = new Uint32Array(buf, this.metaBase + DISPATCH_RIP_OFF, DISPATCH_SLOTS * 2);
		this.dispatchIdx = new Uint32Array(buf, this.metaBase + DISPATCH_IDX_OFF, DISPATCH_SLOTS);
		if (this.inlineMem) {
			this.engine.refreshRamViews(this.wasmMem, this.ramSize);
		}
	}

	// Exits the active burst after the current block so a newly unmasked IRQ delivers promptly.
	notifyIrqUnmasked(): void {
		this.irqUnmaskedInRun = true;
	}

	tryExecuteBurst(maxInstrs: number): number {
		if (!this.enabled || maxInstrs <= 0) return 0;
		if (this.inlineMem && this.stateU32.buffer !== this.wasmMem.buffer) {
			this.refreshWasmViews();
		}
		const eng = this.engine;
		if (eng.halted) return 0;
		if ((eng.msr.eferU32[0] & 0x400) === 0) return 0;
		if ((eng.rflagsU32[0] & 0x100) !== 0) return 0;
		const cpl = eng.cpl;
		if (cpl !== 0 && cpl !== 3) return 0;

		const isUser = cpl === 3;
		let entryRipLo = eng.ripU32[0];
		let entryRipHi = eng.ripU32[1];
		if (this.coldSkipRem > 0 && this.hotThreshold > 1) {
			const d = entryRipHi === this.coldSkipLastHi
				? (entryRipLo - this.coldSkipLastLo)
				: (entryRipHi === ((this.coldSkipLastHi + 1) >>> 0) ? (entryRipLo + 0x100000000 - this.coldSkipLastLo) : -1);
			if (d > 0 && d <= 15 && cpl === this.coldSkipCpl && eng.cr3U32[0] === this.coldSkipCr3Lo && eng.cr3U32[1] === this.coldSkipCr3Hi) {
				const fb = this.fastBlocks[(entryRipLo ^ (entryRipLo >>> 16)) & FAST_BLOCK_MASK];
				if (fb === null || fb.cacheGen === 0 || fb.startLo !== entryRipLo || fb.startHi !== entryRipHi || fb.isUser !== isUser) {
					this.coldSkipRem--;
					this.coldSkipLastLo = entryRipLo;
					this.coldSkipLastHi = entryRipHi;
					return 0;
				}
			}
			this.coldSkipRem = 0;
		}

		this.burstCompileMs = 0;
		this.checkMmuSync(false);
		this.lastLookupCold = false;
		let coldExecuted = 0;
		let block: CompiledX64Block | null = null;
		if (
			this.lastColdMissCpl === cpl &&
			this.lastColdMissLo === entryRipLo &&
			this.lastColdMissHi === entryRipHi &&
			this.lastColdMissGen === this.cacheGen
		) {
			this.lastColdMissCpl = -1;
		} else {
			block = this.lookupOrCompileNum(entryRipLo, entryRipHi, isUser);
		}
		if (!block) {
			if (this.hotThreshold <= 1) return 0;
			const coldLimit = maxInstrs < 1024 ? maxInstrs : 1024;
			coldExecuted = eng.stepColdBurst(coldLimit, isUser);
			block = eng.coldBurstNextBlock;
			if (!block || coldExecuted >= maxInstrs) {
				return coldExecuted;
			}
			entryRipLo = eng.ripU32[0];
			entryRipHi = eng.ripU32[1];
		}
		if (this.metaOwnerMap !== null && this.metaOwnerMap.get(this.metaBase) !== this) {
			this.flushSharedMetaTlb();
		}

		// CR0.EM=0, CR0.TS=0 and CR4.OSFXSR=1; otherwise blocks that touch XMM run in the
		// interpreter, which raises the #UD or #NM. AVX also requires CR4.OSXSAVE=1 and XCR0[2:1]=3.
		const s32 = this.stateU32;
		const ripIdx = STATE_OFF.RIP >>> 2;
		const rflagsIdx = STATE_OFF.RFLAGS >>> 2;
		const fsIdx = STATE_OFF.FS_BASE >>> 2;
		const gsIdx = STATE_OFF.GS_BASE >>> 2;
		const kgsIdx = STATE_OFF.KERNEL_GS_BASE >>> 2;
		const tscIdx = STATE_OFF.TSC >>> 2;
		const tscAuxIdx = STATE_OFF.TSC_AUX >>> 2;
		const cr32 = this.crStateU32;
		const useTailCall = this.funcTable !== null;
		const expectGen = (this.execTlbCurGen << 1) | (isUser ? 1 : 0);

		let remaining = maxInstrs - coldExecuted;
		while (block !== null && remaining > 0) {
			const cr0Lo = eng.cr0U32[0];
			const cr4Lo = eng.cr4U32[0];
			const sseAllowed = (cr0Lo & 0x0C) === 0 && (cr4Lo & 0x200) !== 0;
			const avxAllowed = (cr0Lo & 0x08) === 0 && (cr4Lo & 0x40000) !== 0 && (eng.xcr0U32[0] & 6) === 6;
			if (avxAllowed !== this.lastAvxAllowed) {
				this.dispatchIdx.fill(0);
				this.resetAllDirectEdges();
				this.lastAvxAllowed = avxAllowed;
			}
			if (block.usesAvx && !avxAllowed) return coldExecuted;
			this.burstXmmSynced = false;
			this.burstYmmSynced = false;
			s32[STATE_OFF.YMM_ZERO_MASK >>> 2] = 0;
			if (block.usesXmm) {
				if (!this.syncXmmToWasm(sseAllowed)) return coldExecuted;
			} else {
				// Skip the 256-byte XMM copy when the entry block does not touch XMM;
				// any tail-called XMM block checks XMM_SYNCED and returns to JS to sync lazily.
				s32[STATE_OFF.XMM_SYNCED >>> 2] = 0;
			}
			if (block.usesYmm) {
				if (!this.syncYmmToWasm(sseAllowed, avxAllowed)) return coldExecuted;
			} else {
				s32[STATE_OFF.YMM_SYNCED >>> 2] = 0;
			}

			// Load CPU state into shared WASM linear memory once for the whole burst.
			this.stateRegsU32.set(eng.regsU32);
			const origGsLo = eng.msr.gsBaseU32[0];
			const origGsHi = eng.msr.gsBaseU32[1];
			const origKgsLo = eng.msr.kernelGsBaseU32[0];
			const origKgsHi = eng.msr.kernelGsBaseU32[1];
			let origCr8 = eng.cr8U32[0] & 0xF;
			const tscLo = eng.tscU32[0];
			const tscHi = eng.tscU32[1];
			s32[ripIdx] = entryRipLo;
			s32[ripIdx + 1] = entryRipHi;
			s32[rflagsIdx] = eng.rflagsU32[0];
			s32[rflagsIdx + 1] = eng.rflagsU32[1];
			s32[fsIdx] = eng.msr.fsBaseU32[0];
			s32[fsIdx + 1] = eng.msr.fsBaseU32[1];
			s32[gsIdx] = origGsLo;
			s32[gsIdx + 1] = origGsHi;
			s32[kgsIdx] = origKgsLo;
			s32[kgsIdx + 1] = origKgsHi;
			s32[STATE_OFF.CR8 >>> 2] = origCr8;
			s32[(STATE_OFF.CR8 >>> 2) + 1] = 0;
			s32[tscIdx] = tscLo;
			s32[tscIdx + 1] = tscHi;
			s32[tscAuxIdx] = eng.msr.tscAuxU32[0];
			s32[tscAuxIdx + 1] = eng.msr.tscAuxU32[1];
			cr32[0] = cr0Lo;
			cr32[1] = eng.cr0U32[1];
			const origCr2Lo = eng.cr2U32[0];
			const origCr2Hi = eng.cr2U32[1];
			cr32[2] = origCr2Lo;
			cr32[3] = origCr2Hi;
			cr32[4] = eng.cr3U32[0];
			cr32[5] = eng.cr3U32[1];
			cr32[6] = cr4Lo;
			cr32[7] = eng.cr4U32[1];
			this.sregSelU16[0] = eng.es & 0xFFFF;
			this.sregSelU16[1] = eng.cs & 0xFFFF;
			this.sregSelU16[2] = eng.ss & 0xFFFF;
			this.sregSelU16[3] = eng.ds & 0xFFFF;
			this.sregSelU16[4] = eng.fs & 0xFFFF;
			this.sregSelU16[5] = eng.gs & 0xFFFF;
			s32[STATE_OFF.MXCSR >>> 2] = eng.mxcsr >>> 0;
			s32[STATE_OFF.EXECUTED >>> 2] = 0;

			let totalExecuted = 0;
			while (block !== null && remaining > 0) {
				if (totalExecuted > 0 && block.instrCount > remaining) break;
				if (block.usesAvx && !avxAllowed) break;
				if (block.usesXmm && !this.syncXmmToWasm(sseAllowed)) break;
				if (block.usesYmm && !this.syncYmmToWasm(sseAllowed, avxAllowed)) break;
				if (useTailCall) {
					const parentPageLo = block.startLo & ~0xFFF;
					const parentPageHi = block.startHi | 0;
					const g0 = block.takenGlobal;
					const g1 = block.fallthroughGlobal;
					const g0Linked = g0 !== null && (g0.value | 0) !== 0;
					const g1Linked = g1 !== null && (g1.value | 0) !== 0;
					this.insertDispatchEntry(block, isUser, sseAllowed, avxAllowed);
					// Pre-seed verified successors only when not already linked via direct mutable global.
					if (!g0Linked && block.nextTaken !== null) {
						if (g0 !== null) this.linkDirectEdge(block, true, block.nextTaken, sseAllowed, avxAllowed);
						else this.preseedDispatchSuccessor(block.nextTaken, parentPageLo, parentPageHi, isUser, sseAllowed, avxAllowed, expectGen);
					}
					if (!g1Linked && block.nextFallthrough !== null) {
						if (g1 !== null) this.linkDirectEdge(block, false, block.nextFallthrough, sseAllowed, avxAllowed);
						else this.preseedDispatchSuccessor(block.nextFallthrough, parentPageLo, parentPageHi, isUser, sseAllowed, avxAllowed, expectGen);
					}
				}
				if (totalExecuted > 0) {
					const curTscLo = tscLo + totalExecuted;
					s32[tscIdx] = curTscLo >>> 0;
					s32[tscIdx + 1] = (tscHi + Math.floor(curTscLo / 0x100000000)) >>> 0;
				}
				const budget = block.isSelfLoop ? Math.min(Math.max(remaining, block.instrCount), MAX_LOOP_INSTRS) : Math.max(remaining, block.instrCount);
				this.smcInvalidatedInRun = false;
				this.irqUnmaskedInRun = false;
				const ifBefore = s32[rflagsIdx] & 0x200;
				const cr8Before = s32[STATE_OFF.CR8 >>> 2] & 0xF;

				let ran: number;
				try {
					ran = block.fn(budget, 0) >>> 0;
				} catch (err) {
					if (err === SMC_BAILOUT) {
						// Intra-block SMC: store already committed; resume cleanly at nextRip.
						const done = totalExecuted + (s32[STATE_OFF.EXECUTED >>> 2] >>> 0) + 1;
						this.commitBurstExit(done, STATE_OFF.SMC_NEXT_RIP >>> 2, origGsLo, origGsHi, origKgsLo, origKgsHi, origCr8, origCr2Lo, origCr2Hi, tscLo, tscHi);
						return coldExecuted + done;
					}
					if (err instanceof Error && err.name === 'X64Fault') {
						// Roll back CPU state from the spill emitted before the faulting helper call.
						const done = totalExecuted + (s32[STATE_OFF.EXECUTED >>> 2] >>> 0);
						this.commitBurstExit(done, ripIdx, origGsLo, origGsHi, origKgsLo, origKgsHi, origCr8, origCr2Lo, origCr2Hi, tscLo, tscHi);
						// Let interpreter execute the faulting instruction cleanly to deliver IDT / CR2.
						return coldExecuted + done;
					}
					throw err;
				}

				if (ran === 0) break;
				totalExecuted += ran;
				remaining -= ran;
				const execTick = ++this.stats.jitExecutions;
				block.lastUsed = execTick;

				if (this.smcInvalidatedInRun || remaining <= 0) break;
				if ((s32[rflagsIdx] & 0x100) !== 0) break;
				const cr8After = s32[STATE_OFF.CR8 >>> 2] & 0xF;
				const ifAfter = s32[rflagsIdx] & 0x200;
				const cr8Lowered = cr8After < cr8Before;
				if (this.irqUnmaskedInRun || (ifAfter !== 0 && (ifBefore === 0 || cr8Lowered))) {
					// Only mirror s32[CR8] when the block itself lowered CR8; an MMIO APIC.TPR write
					// updates eng.cr8 directly while leaving the WASM CR8 slot stale.
					if (cr8Lowered && cr8After !== (eng.cr8U32[0] & 0xF)) {
						eng.cr8U32[0] = cr8After;
						eng.cr8U32[1] = 0;
						// Keep origCr8 in sync so commitBurstExit still writes a later lowering
						// back to eng.cr8 even when the final CR8 matches the burst-entry value.
						origCr8 = cr8After;
					}
					this.irqUnmaskedInRun = false;
					if (ifAfter !== 0 && (this.hasPendingIrq === null || this.hasPendingIrq())) break;
				}

				const nextLo = s32[ripIdx];
				const nextHi = s32[ripIdx + 1];
				const prev: CompiledX64Block = block;
				if (prev.nextTaken !== null && prev.nextTaken.cacheGen === 0) prev.nextTaken = null;
				if (prev.nextFallthrough !== null && prev.nextFallthrough.cacheGen === 0) prev.nextFallthrough = null;
				let chained: CompiledX64Block | null = null;
				if (
					prev.nextTaken !== null &&
					prev.nextTaken.cacheGen !== 0 &&
					prev.nextTaken.startLo === nextLo &&
					prev.nextTaken.startHi === nextHi &&
					prev.nextTaken.isUser === isUser
				) {
					chained = prev.nextTaken;
				} else if (
					prev.nextFallthrough !== null &&
					prev.nextFallthrough.cacheGen !== 0 &&
					prev.nextFallthrough.startLo === nextLo &&
					prev.nextFallthrough.startHi === nextHi &&
					prev.nextFallthrough.isUser === isUser
				) {
					chained = prev.nextFallthrough;
				}

				// Re-verify code page translation via fast execTlb when crossing 4 KiB pages (and secondPhysPage if block spans 2 pages).
				if (chained !== null && ((chained.startLo & ~0xFFF) !== (prev.startLo & ~0xFFF) || chained.startHi !== prev.startHi)) {
					try {
						const p = this.translateExecFastNum(nextLo, nextHi, isUser);
						if ((p - (p & 0xFFF)) !== chained.physPageNum) chained = null;
					} catch {
						chained = null;
					}
				}
				if (chained !== null && chained.secondPhysPageNum >= 0) {
					try {
						const n2Lo = ((chained.startLo & ~0xFFF) + 0x1000) >>> 0;
						const n2Hi = (n2Lo === 0 ? (chained.startHi + 1) : chained.startHi) >>> 0;
						const p2 = this.translateExecFastNum(n2Lo, n2Hi, isUser);
						if ((p2 - (p2 & 0xFFF)) !== chained.secondPhysPageNum) chained = null;
					} catch {
						chained = null;
					}
				}

				if (chained !== null) {
					if (useTailCall && ran === prev.instrCount) {
						const isFt = prev.hasFallthrough && nextLo === prev.fallthroughLo && nextHi === prev.fallthroughHi;
						this.linkDirectEdge(prev, !isFt, chained, sseAllowed, avxAllowed);
					}
					block = chained;
				} else {
					block = this.lookupOrCompileNum(nextLo, nextHi, isUser);
					if (block !== null && ran === prev.instrCount) {
						if (prev.hasFallthrough && nextLo === prev.fallthroughLo && nextHi === prev.fallthroughHi) {
							prev.nextFallthrough = block;
							if (useTailCall) this.linkDirectEdge(prev, false, block, sseAllowed, avxAllowed);
						} else {
							prev.nextTaken = block;
							if (useTailCall) this.linkDirectEdge(prev, true, block, sseAllowed, avxAllowed);
						}
					} else if (block === null) {
						this.lastColdMissLo = nextLo;
						this.lastColdMissHi = nextHi;
						this.lastColdMissCpl = cpl;
						this.lastColdMissGen = this.cacheGen;
					}
				}
			}

			// Store CPU state back once after the WASM burst.
			this.commitBurstExit(totalExecuted, ripIdx, origGsLo, origGsHi, origKgsLo, origKgsHi, origCr8, origCr2Lo, origCr2Hi, tscLo, tscHi);
			coldExecuted += totalExecuted;
			// If interrupts and TF are disabled, step cold directly and resume WASM without bouncing to Cpu16.
			if (
				block === null &&
				remaining > 0 &&
				totalExecuted > 0 &&
				!this.smcInvalidatedInRun &&
				this.hotThreshold > 1 &&
				(eng.rflagsU32[0] & 0x300) === 0
			) {
				const c2 = eng.stepColdBurst(remaining < 1024 ? remaining : 1024, isUser);
				coldExecuted += c2;
				remaining -= c2;
				block = eng.coldBurstNextBlock;
				if (block !== null && remaining > 0 && !eng.halted && (eng.msr.eferU32[0] & 0x400) !== 0 && eng.cpl === cpl && (eng.rflagsU32[0] & 0x100) === 0) {
					entryRipLo = eng.ripU32[0];
					entryRipHi = eng.ripU32[1];
					continue;
				}
			}
			return coldExecuted;
		}
		return coldExecuted;
	}

	lookupOrCompileCold(uLo: number, uHi: number, isUser: boolean): CompiledX64Block | null {
		const eng = this.engine;
		if (
			eng.mmu.tlbVersion !== this.lastTlbVersion ||
			eng.cr3U32[0] !== this.lastCr3Lo ||
			eng.cr3U32[1] !== this.lastCr3Hi
		) {
			this.checkMmuSync(false);
		}
		return this.lookupOrCompileNum(uLo, uHi, isUser);
	}

	private lookupOrCompileNum(uLo: number, uHi: number, isUser: boolean): CompiledX64Block | null {
		// Fast zero-allocation direct-mapped lookup using execTlb verification for single-page blocks.
		const fastSlot = (uLo ^ (uLo >>> 16)) & FAST_BLOCK_MASK;
		const fb = this.fastBlocks[fastSlot];
		const eSlot = (uLo >>> 12) & EXEC_TLB_MASK;
		const expectGen = (this.execTlbCurGen << 1) | (isUser ? 1 : 0);
		const pageLo = uLo & ~0xFFF;
		const pageHi = uHi | 0;
		const execHit =
			this.execTlbGen[eSlot] === expectGen &&
			this.execTlbPageLo[eSlot] === pageLo &&
			this.execTlbPageHi[eSlot] === pageHi;

		if (
			execHit &&
			fb !== null &&
			fb.cacheGen !== 0 &&
			fb.startLo === uLo &&
			fb.startHi === uHi &&
			fb.isUser === isUser &&
			fb.secondPhysPageNum < 0 &&
			this.execTlbPhysNum[eSlot] === fb.physPageNum
		) {
			return fb;
		}

		// BigInt-free cold-miss fast path: if no block was ever installed or attempted in this hit-table
		// slot, there is nothing to look up, so only the hotness counter needs updating.
		let physPageNum: number;
		let paddrNum: number;
		const off = uLo & 0xFFF;
		if (execHit) {
			physPageNum = this.execTlbPhysNum[eSlot];
			paddrNum = physPageNum + off;
			if (this.hotThreshold > 1) {
				const pl = (this.execTlbPhysLo[eSlot] | off) >>> 0;
				const hs = (pl ^ (pl >>> 12)) & HIT_TABLE_MASK;
				if (this.slotKnown[hs] === 0) {
					if (this.hitTags[hs] !== pl) {
						this.hitTags[hs] = pl;
						this.hitCounts[hs] = 1;
						this.lastLookupCold = true;
						return null;
					}
					const h = this.hitCounts[hs] + 1;
					if (h < this.hotThreshold) {
						this.hitCounts[hs] = h;
						this.lastLookupCold = true;
						return null;
					}
				}
			}
		} else {
			try {
				paddrNum = this.engine.mmu.translateNum(uLo, uHi, 2, isUser ? 3 : 0);
			} catch {
				return null;
			}
			physPageNum = paddrNum - off;
			this.execTlbPageLo[eSlot] = pageLo;
			this.execTlbPageHi[eSlot] = pageHi;
			this.execTlbPhysNum[eSlot] = physPageNum;
			this.execTlbPhysLo[eSlot] = physPageNum >>> 0;
			this.execTlbGen[eSlot] = expectGen;
			if (this.hotThreshold > 1) {
				const pl = paddrNum >>> 0;
				const hs = (pl ^ (pl >>> 12)) & HIT_TABLE_MASK;
				if (this.slotKnown[hs] === 0) {
					if (this.hitTags[hs] !== pl) {
						this.hitTags[hs] = pl;
						this.hitCounts[hs] = 1;
						this.lastLookupCold = true;
						return null;
					}
					const h = this.hitCounts[hs] + 1;
					if (h < this.hotThreshold) {
						this.hitCounts[hs] = h;
						this.lastLookupCold = true;
						return null;
					}
				}
			}
		}

		if (
			fb !== null &&
			fb.cacheGen !== 0 &&
			fb.startLo === uLo &&
			fb.startHi === uHi &&
			fb.isUser === isUser &&
			fb.physPageNum === physPageNum &&
			fb.secondPhysPageNum < 0
		) {
			return fb;
		}

		let cached: CompiledX64Block | undefined;
		const primary = this.blocks.get(paddrNum);
		if (primary !== undefined && primary.startLo === uLo && primary.startHi === uHi && primary.isUser === isUser) {
			cached = primary;
		} else if (this.blocksAlias.size > 0) {
			const startRip = this.joinAddr(uLo, uHi);
			const paddr = BigInt(paddrNum);
			cached = this.blocksAlias.get(`${isUser ? 'u' : 'k'}:${startRip.toString(16)}:${paddr.toString(16)}`);
		}
		if (cached !== undefined && cached.cacheGen !== 0) {
			if (cached.secondPhysPageNum >= 0) {
				try {
					const n2Lo = ((uLo & ~0xFFF) + 0x1000) >>> 0;
					const n2Hi = (n2Lo === 0 ? (uHi + 1) : uHi) >>> 0;
					const p2 = this.translateExecFastNum(n2Lo, n2Hi, isUser);
					if ((p2 - (p2 & 0xFFF)) !== cached.secondPhysPageNum) {
						this.retireBlock(cached);
						if (this.blocks.get(paddrNum) === cached) this.blocks.delete(paddrNum);
						else if (cached.key.length > 0) this.blocksAlias.delete(cached.key);
						this.removeBlockFromPages(cached);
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

		const uncompSet = isUser ? this.uncompilableU : this.uncompilableK;
		if (uncompSet.has(paddrNum)) return null;

		const pLo32 = paddrNum >>> 0;
		const hitSlot = (pLo32 ^ (pLo32 >>> 12)) & HIT_TABLE_MASK;
		if (!this.coherency.hasSharedPhysNum(paddrNum)) {
			if (this.hitTags[hitSlot] !== pLo32) {
				this.hitTags[hitSlot] = pLo32;
				this.hitCounts[hitSlot] = 1;
				if (this.hotThreshold > 1) { this.lastLookupCold = true; return null; }
			} else {
				const hits = this.hitCounts[hitSlot] + 1;
				if (hits < this.hotThreshold) {
					this.hitCounts[hitSlot] = hits;
					this.lastLookupCold = true;
					return null;
				}
			}
		}

		const startRip = this.joinAddr(uLo, uHi);
		const paddr = BigInt(paddrNum);
		const physPage = BigInt(physPageNum);
		if (this.asyncCompile) {
			const pendingSet = isUser ? this.pendingCompilesU : this.pendingCompilesK;
			if (pendingSet.has(paddrNum) || (this.pendingCompilesK.size + this.pendingCompilesU.size) >= 256) {
				return null;
			}
			this.hitCounts[hitSlot] = 0;
			const hasPrimary = this.blocks.has(paddrNum);
			const key = hasPrimary ? `${isUser ? 'u' : 'k'}:${startRip.toString(16)}:${paddr.toString(16)}` : '';
			const scheduled = this.compileBlock(key, startRip, paddr, physPage, isUser, {
				paddrNum,
				isUser,
				physPage,
				fastSlot,
				gen: this.cacheGen,
				smcVer: this.stats.smcInvalidations,
			});
			if (scheduled !== null) {
				this.installCompiledBlock(scheduled, paddrNum, physPage, fastSlot);
				return scheduled;
			}
			if (!pendingSet.has(paddrNum)) {
				uncompSet.add(paddrNum);
				this.slotKnown[hitSlot] = 1;
			}
			return null;
		}

		if (this.hotThreshold > 1 && this.maxCompileMsPerBurst > 0 && this.burstCompileMs >= this.maxCompileMsPerBurst) {
			return null;
		}
		this.hitCounts[hitSlot] = 0;

		const hasPrimary = this.blocks.has(paddrNum);
		const key = hasPrimary ? `${isUser ? 'u' : 'k'}:${startRip.toString(16)}:${paddr.toString(16)}` : '';
		const compileT0 = this.maxCompileMsPerBurst > 0 && typeof performance !== 'undefined' ? performance.now() : 0;
		const compiled = this.compileHotWithWarmBatch(key, startRip, paddr, physPage, paddrNum, fastSlot, isUser);
		if (compileT0 > 0) {
			this.burstCompileMs += performance.now() - compileT0;
		}
		if (!compiled) {
			uncompSet.add(paddrNum);
			this.slotKnown[hitSlot] = 1;
			return null;
		}
		return compiled;
	}

	private enqueueWarmBlock(
		uLo: number,
		uHi: number,
		paddrNum: number,
		physPageNum: number,
		fastSlot: number,
		isUser: boolean,
		hitSlot: number,
	): CompiledX64Block | null {
		const wq = isUser ? this.warmQueueU : this.warmQueueK;
		const wSet = isUser ? this.warmQueuedU : this.warmQueuedK;
		if (!wSet.has(paddrNum) && wq.length < 16) {
			wSet.add(paddrNum);
			wq.push({
				startRip: this.joinAddr(uLo, uHi),
				paddrNum,
				physPageNum,
				fastSlot,
			});
		}
		if (wq.length < 8) return null;
		if (this.hotThreshold > 1 && this.maxCompileMsPerBurst > 0 && this.burstCompileMs >= this.maxCompileMsPerBurst) {
			return null;
		}
		const compileT0 = this.maxCompileMsPerBurst > 0 && typeof performance !== 'undefined' ? performance.now() : 0;
		const compiled = this.flushWarmQueue(isUser, paddrNum);
		if (compileT0 > 0) {
			this.burstCompileMs += performance.now() - compileT0;
		}
		if (compiled === null && (isUser ? this.uncompilableU : this.uncompilableK).has(paddrNum)) {
			this.slotKnown[hitSlot] = 1;
		}
		return compiled;
	}

	private flushWarmQueue(isUser: boolean, targetPaddrNum: number): CompiledX64Block | null {
		const wq = isUser ? this.warmQueueU : this.warmQueueK;
		const wSet = isUser ? this.warmQueuedU : this.warmQueuedK;
		if (wq.length === 0) return null;
		const items = wq.splice(0, wq.length);
		wSet.clear();
		return this.compileCandidateBatch(items, isUser, targetPaddrNum, '');
	}

	private compileHotWithWarmBatch(
		rootKey: string,
		rootRip: bigint,
		rootPhysStart: bigint,
		rootPhysPage: bigint,
		rootPaddrNum: number,
		rootFastSlot: number,
		isUser: boolean,
	): CompiledX64Block | null {
		return this.compileSingleBlock(rootKey, rootRip, rootPhysStart, rootPhysPage, rootPaddrNum, rootFastSlot, isUser);
	}

	private compileCandidateBatch(
		items: readonly WarmCompileCandidate[],
		isUser: boolean,
		targetPaddrNum: number,
		rootKey: string,
	): CompiledX64Block | null {
		const useTailCall = this.canAllocateTableSlot();
		const imports = isUser ? this.userImports : this.kernelImports;
		const smcEpochAtStart = this.coherency.getSmcEpoch();
		const uncompSet = isUser ? this.uncompilableU : this.uncompilableK;
		const batch: EmittedX64Block[] = [];
		let targetBlock: CompiledX64Block | null = null;

		for (let i = 0; i < items.length; i++) {
			const it = items[i];
			if (this.blocks.has(it.paddrNum)) {
				if (it.paddrNum === targetPaddrNum) {
					const b = this.blocks.get(it.paddrNum)!;
					if (b.startRip === it.startRip && b.isUser === isUser) targetBlock = b;
				}
				continue;
			}
			if (uncompSet.has(it.paddrNum)) continue;
			const physStart = BigInt(it.paddrNum);
			const physPage = BigInt(it.physPageNum);
			const win = this.readCodeWindow(it.startRip, physStart, isUser);
			if (win === null) continue;

			const sharedHit = this.coherency.lookupSharedModule(
				it.paddrNum,
				it.startRip,
				isUser,
				win.secondPhysPage,
				this.memPages,
				this.isShared,
				this.inlineMem,
				useTailCall,
				this.codeBuf,
			);
			if (sharedHit !== undefined) {
				try {
					const fn = this.instantiateSharedExport(sharedHit, imports, isUser);
					const key = it.paddrNum === targetPaddrNum ? rootKey : '';
					const compiled = this.buildCompiledBlock(key, it.startRip, physStart, physPage, isUser, fn, sharedHit, null, null, useTailCall);
					this.installCompiledBlock(compiled, it.paddrNum, physPage, it.fastSlot);
					if (it.paddrNum === targetPaddrNum) targetBlock = compiled;
					continue;
				} catch {
					// Fall through to emit.
				}
			}

			const em = this.emitBlockBodyOnly(it.startRip, physStart, win.secondPhysPage, win.firstPageBytes, win.maxBytes, isUser, useTailCall);
			if (em === null) {
				uncompSet.add(it.paddrNum);
				continue;
			}
			batch.push({
				...em.meta,
				startRip: it.startRip,
				physStart,
				physStartNum: it.paddrNum,
				physPage,
				paddrNum: it.paddrNum,
				fastSlot: it.fastSlot,
				isUser,
				codeSnapshot: em.codeSnapshot,
				wasmCode: this.fullEmitter.code.buf.slice(0, this.fullEmitter.code.length),
			});
		}

		if (batch.length === 0) return targetBlock;
		if (batch.length === 1) {
			const b = batch[0];
			const compiled = this.instantiateSingleEmitted(b, smcEpochAtStart, imports, useTailCall, b.paddrNum === targetPaddrNum ? rootKey : '');
			return compiled !== null && b.paddrNum === targetPaddrNum ? compiled : targetBlock;
		}
		const installed = this.instantiateCompiledBatch(batch, isUser, smcEpochAtStart, imports, useTailCall, rootKey);
		for (let i = 0; i < installed.length; i++) {
			if (installed[i].physStartNum === targetPaddrNum) {
				targetBlock = installed[i];
				break;
			}
		}
		return targetBlock;
	}

	private compileSingleBlock(
		rootKey: string,
		rootRip: bigint,
		rootPhysStart: bigint,
		rootPhysPage: bigint,
		rootPaddrNum: number,
		rootFastSlot: number,
		isUser: boolean,
	): CompiledX64Block | null {
		const rootWin = this.readCodeWindow(rootRip, rootPhysStart, isUser);
		if (rootWin === null) return null;
		const useTailCall = this.canAllocateTableSlot();
		const imports = isUser ? this.userImports : this.kernelImports;
		if (this.coherency.getMemberCount() > 1) {
			const sharedHit = this.coherency.lookupSharedModule(
				rootPaddrNum,
				rootRip,
				isUser,
				rootWin.secondPhysPage,
				this.memPages,
				this.isShared,
				this.inlineMem,
				useTailCall,
				this.codeBuf,
			);
			if (sharedHit !== undefined) {
				try {
					const fn = this.instantiateSharedExport(sharedHit, imports, isUser);
					const compiled = this.buildCompiledBlock(rootKey, rootRip, rootPhysStart, rootPhysPage, isUser, fn, sharedHit, null, null, useTailCall);
					this.installCompiledBlock(compiled, rootPaddrNum, rootPhysPage, rootFastSlot);
					return compiled;
				} catch {
					// Fall through to emit.
				}
			}
		}
		const useDirectEdges = useTailCall && this.coherency.getMemberCount() === 1;
		const smcEpochAtStart = this.coherency.getSmcEpoch();
		const em = this.emitBlockBodyOnly(rootRip, rootPhysStart, rootWin.secondPhysPage, rootWin.firstPageBytes, rootWin.maxBytes, isUser, useTailCall, useDirectEdges);
		if (em === null) return null;
		try {
			const edgeGlobals: 0 | 1 | 2 = useDirectEdges ? (em.meta.edgeGlobals ?? 0) : 0;
			const bytes = buildX64WasmModuleBytes(this.fullEmitter.code, this.memPages, this.isShared, useTailCall, edgeGlobals);
			const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
			if (this.coherency.getMemberCount() > 1) {
				this.coherency.storeSharedModule(
					{
						physStart: rootPhysStart,
						physStartNum: rootPaddrNum,
						physPage: rootPhysPage,
						secondPhysPage: em.meta.secondPhysPage,
						byteLen: em.meta.byteLen,
						codeBytes: em.codeSnapshot,
						startRip: rootRip,
						endRip: em.meta.endRip,
						instrCount: em.meta.instrCount,
						isSelfLoop: em.meta.isSelfLoop,
						isUser,
						usesXmm: em.meta.usesXmm,
						usesYmm: em.meta.usesYmm,
						usesAvx: em.meta.usesAvx,
						memPages: this.memPages,
						isShared: this.isShared,
						inlineMem: this.inlineMem,
						useTailCall,
						targetRip: em.meta.targetRip,
						fallthroughRip: em.meta.fallthroughRip,
						exportName: 'run',
						mod,
					},
					smcEpochAtStart,
				);
			}
			let takenGlobal: WebAssembly.Global | null = null;
			let fallthroughGlobal: WebAssembly.Global | null = null;
			if (edgeGlobals >= 1) {
				takenGlobal = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
				(imports.e as Record<string, unknown>).g0 = takenGlobal;
			}
			if (edgeGlobals >= 2) {
				fallthroughGlobal = new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
				(imports.e as Record<string, unknown>).g1 = fallthroughGlobal;
			}
			const inst = new WebAssembly.Instance(mod, imports);
			const fn = inst.exports.run as (maxInstrs: number, prevExec: number) => number;
			const compiled = this.buildCompiledBlock(rootKey, rootRip, rootPhysStart, rootPhysPage, isUser, fn, em.meta, takenGlobal, fallthroughGlobal, useTailCall);
			this.installCompiledBlock(compiled, rootPaddrNum, rootPhysPage, rootFastSlot);
			if (edgeGlobals >= 1 && compiled.targetRip >= 0n) {
				const tLo = Number(BigInt.asUintN(32, compiled.targetRip));
				const tHi = Number(BigInt.asUintN(32, compiled.targetRip >> 32n));
				const tBlk = this.fastBlocks[(tLo ^ (tLo >>> 16)) & FAST_BLOCK_MASK];
				if (tBlk !== null && tBlk.cacheGen !== 0 && tBlk.startLo === tLo && tBlk.startHi === tHi && tBlk.isUser === isUser) {
					compiled.nextTaken = tBlk;
				}
			}
			if (edgeGlobals >= 2 && compiled.hasFallthrough) {
				const fBlk = this.fastBlocks[(compiled.fallthroughLo ^ (compiled.fallthroughLo >>> 16)) & FAST_BLOCK_MASK];
				if (fBlk !== null && fBlk.cacheGen !== 0 && fBlk.startLo === compiled.fallthroughLo && fBlk.startHi === compiled.fallthroughHi && fBlk.isUser === isUser) {
					compiled.nextFallthrough = fBlk;
				}
			}
			return compiled;
		} catch {
			return null;
		}
	}

	private instantiateSingleEmitted(
		b: EmittedX64Block,
		smcEpochAtStart: number,
		imports: WebAssembly.Imports,
		useTailCall: boolean,
		key: string,
	): CompiledX64Block | null {
		try {
			const singleBytes = buildX64WasmModuleBytes(
				{ buf: b.wasmCode, length: b.wasmCode.length } as unknown as WasmByteBuf,
				this.memPages,
				this.isShared,
				useTailCall,
			);
			const mod = new WebAssembly.Module(singleBytes as unknown as BufferSource);
			this.coherency.storeSharedModule(
				{
					physStart: b.physStart,
					physStartNum: b.physStartNum,
					physPage: b.physPage,
					secondPhysPage: b.secondPhysPage,
					byteLen: b.byteLen,
					codeBytes: b.codeSnapshot,
					startRip: b.startRip,
					endRip: b.endRip,
					instrCount: b.instrCount,
					isSelfLoop: b.isSelfLoop,
					isUser: b.isUser,
					usesXmm: b.usesXmm,
					usesYmm: b.usesYmm,
					usesAvx: b.usesAvx,
					memPages: this.memPages,
					isShared: this.isShared,
					inlineMem: this.inlineMem,
					useTailCall,
					targetRip: b.targetRip,
					fallthroughRip: b.fallthroughRip,
					exportName: 'run',
					mod,
				},
				smcEpochAtStart,
			);
			const inst = new WebAssembly.Instance(mod, imports);
			const fn = inst.exports.run as (maxInstrs: number, prevExec: number) => number;
			const compiled = this.buildCompiledBlock(key, b.startRip, b.physStart, b.physPage, b.isUser, fn, b, null, null, useTailCall);
			this.installCompiledBlock(compiled, b.paddrNum, b.physPage, b.fastSlot);
			return compiled;
		} catch {
			return null;
		}
	}

	/** Precompile reachable hot-path blocks starting at current RIP in batched WASM modules. */
	aotCompileReachable(opts?: { maxBlocks?: number; maxTimeMs?: number }): number {
		if (!this.enabled || this.asyncCompile) return 0;
		const eng = this.engine;
		if (eng.halted || (eng.msr.eferU32[0] & 0x400) === 0) return 0;
		const cpl = eng.cpl;
		if (cpl !== 0 && cpl !== 3) return 0;
		this.checkMmuSync(false);
		const isUser = cpl === 3;
		const maxBlocks = opts?.maxBlocks ?? 64;
		const maxTimeMs = opts?.maxTimeMs ?? 10;
		const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
		const rootLo = eng.ripU32[0];
		const rootHi = eng.ripU32[1];
		const visited = new Set<number>();
		const queue: bigint[] = [this.joinAddr(rootLo, rootHi)];
		let compiledTotal = 0;

		while (queue.length > 0 && compiledTotal < maxBlocks) {
			if (maxTimeMs > 0 && compiledTotal > 0 && typeof performance !== 'undefined' && (performance.now() - t0) >= maxTimeMs) {
				break;
			}
			const rip = queue.shift()!;
			const lo = Number(BigInt.asUintN(32, rip));
			const hi = Number(BigInt.asUintN(32, rip >> 32n));
			let paddrNum: number;
			try {
				paddrNum = this.translateExecFastNum(lo, hi, isUser);
			} catch {
				continue;
			}
			if (visited.has(paddrNum)) continue;
			visited.add(paddrNum);
			if (this.blocks.has(paddrNum)) {
				const existing = this.blocks.get(paddrNum)!;
				if (existing.targetRip >= 0n) queue.push(existing.targetRip);
				if (existing.fallthroughRip >= 0n) queue.push(existing.fallthroughRip);
				continue;
			}
			const uncompSet = isUser ? this.uncompilableU : this.uncompilableK;
			if (uncompSet.has(paddrNum)) continue;
			const physPageNum = paddrNum - (lo & 0xFFF);
			const fastSlot = (lo ^ (lo >>> 16)) & FAST_BLOCK_MASK;
			const batchCap = Math.min(16, maxBlocks - compiledTotal);
			const installed = this.compileBatchInto(
				'',
				rip,
				BigInt(paddrNum),
				BigInt(physPageNum),
				paddrNum,
				fastSlot,
				isUser,
				batchCap,
				visited,
				queue,
			);
			compiledTotal += installed;
		}
		return compiledTotal;
	}

	private installCompiledBlock(
		compiled: CompiledX64Block,
		paddrNum: number,
		physPage: bigint,
		fastSlot: number,
	): void {
		if (this.blocks.size + this.blocksAlias.size >= MAX_CACHE_BLOCKS) {
			this.evictOldestBlocks(MAX_CACHE_BLOCKS >>> 2);
		}
		{ const pl = paddrNum >>> 0; this.slotKnown[(pl ^ (pl >>> 12)) & HIT_TABLE_MASK] = 1; }
		if (!this.blocks.has(paddrNum)) {
			compiled.key = '';
			this.blocks.set(paddrNum, compiled);
		} else {
			if (compiled.key.length === 0) {
				compiled.key = `${compiled.isUser ? 'u' : 'k'}:${compiled.startRip.toString(16)}:${compiled.physStart.toString(16)}`;
			}
			const prevAlias = this.blocksAlias.get(compiled.key);
			if (prevAlias !== undefined && prevAlias !== compiled) {
				this.retireBlock(prevAlias);
			}
			this.blocksAlias.set(compiled.key, compiled);
		}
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
			this.coherency.markCodePage(physPage);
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
				this.coherency.markCodePage(compiled.secondPhysPage);
			}
		}
		this.stats.compiledBlocks++;
	}

	private compileBlock(
		key: string,
		startRip: bigint,
		physStart: bigint,
		physPage: bigint,
		isUser: boolean,
		asyncInstall?: {
			paddrNum: number;
			isUser: boolean;
			physPage: bigint;
			fastSlot: number;
			gen: number;
			smcVer: number;
		},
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

		const codeBuf = this.codeBuf;
		const ramU8 = this.ramU8;
		const p1Num = Number(physStart);
		if (ramU8 !== null && p1Num >= 0 && p1Num + firstPageBytes <= this.ramSize && (p1Num + firstPageBytes <= 0xA0000 || p1Num >= 0x100000)) {
			codeBuf.set(ramU8.subarray(p1Num, p1Num + firstPageBytes), 0);
		} else {
			for (let i = 0; i < firstPageBytes; i++) {
				codeBuf[i] = this.engine.phys.readU8(physStart + BigInt(i));
			}
		}
		if (secondPhysPage >= 0n) {
			const secondBytes = maxBytes - firstPageBytes;
			const p2Num = Number(secondPhysPage);
			if (ramU8 !== null && p2Num >= 0 && p2Num + secondBytes <= this.ramSize && (p2Num + secondBytes <= 0xA0000 || p2Num >= 0x100000)) {
				codeBuf.set(ramU8.subarray(p2Num, p2Num + secondBytes), firstPageBytes);
			} else {
				for (let i = 0; i < secondBytes; i++) {
					codeBuf[firstPageBytes + i] = this.engine.phys.readU8(secondPhysPage + BigInt(i));
				}
			}
		}

		const useTailCall = this.canAllocateTableSlot();
		const imports = isUser ? this.userImports : this.kernelImports;
		const startLo32 = Number(BigInt.asUintN(32, startRip));
		const startHi32 = Number(BigInt.asUintN(32, startRip >> 32n));
		const physPageNum = Number(physPage);
		const physStartNum = Number(physStart);
		const buildBlock = (
			fn: (maxInstrs: number, prevExec: number) => number,
			meta: X64BlockMeta,
		): CompiledX64Block => this.buildCompiledBlock(key, startRip, physStart, physPage, isUser, fn, meta, null, null, useTailCall);

		const sharedHit = this.coherency.lookupSharedModule(
			physStartNum,
			startRip,
			isUser,
			secondPhysPage,
			this.memPages,
			this.isShared,
			this.inlineMem,
			useTailCall,
			codeBuf,
		);
		if (sharedHit !== undefined) {
			try {
				const fn = this.instantiateSharedExport(sharedHit, imports, isUser);
				return buildBlock(fn, sharedHit);
			} catch {
				// Fall through to full recompile if instantiation failed.
			}
		}

		const smcEpochAtStart = this.coherency.getSmcEpoch();
		const emitted = this.emitBlockBodyOnly(startRip, physStart, secondPhysPage, firstPageBytes, maxBytes, isUser, useTailCall);
		if (emitted === null) return null;
		const { meta, codeSnapshot } = emitted;

		try {
			const bytes = buildX64WasmModuleBytes(this.fullEmitter.code, this.memPages, this.isShared, useTailCall);
			if (asyncInstall) {
				const pendingSet = asyncInstall.isUser ? this.pendingCompilesU : this.pendingCompilesK;
				pendingSet.add(asyncInstall.paddrNum);
				const compilePromise: Promise<void> = WebAssembly.instantiate(bytes as unknown as BufferSource, imports)
					.then((res) => {
						if (this.cacheGen === asyncInstall.gen) pendingSet.delete(asyncInstall.paddrNum);
						this.coherency.storeSharedModule(
							{
								physStart,
								physStartNum,
								physPage,
								secondPhysPage,
								byteLen: meta.byteLen,
								codeBytes: codeSnapshot,
								startRip,
								endRip: meta.endRip,
								instrCount: meta.instrCount,
								isSelfLoop: meta.isSelfLoop,
								isUser,
								usesXmm: meta.usesXmm,
								usesYmm: meta.usesYmm,
								usesAvx: meta.usesAvx,
								memPages: this.memPages,
								isShared: this.isShared,
								inlineMem: this.inlineMem,
								useTailCall,
								targetRip: meta.targetRip,
								fallthroughRip: meta.fallthroughRip,
								exportName: 'run',
								mod: res.module,
							},
							smcEpochAtStart,
						);
						if (
							!this.enabled ||
							this.cacheGen !== asyncInstall.gen ||
							this.stats.smcInvalidations !== asyncInstall.smcVer
						) {
							return;
						}
						const fn = res.instance.exports.run as (maxInstrs: number, prevExec: number) => number;
						const compiled = buildBlock(fn, meta);
						this.installCompiledBlock(compiled, asyncInstall.paddrNum, asyncInstall.physPage, asyncInstall.fastSlot);
					})
					.catch(() => {
						if (this.cacheGen === asyncInstall.gen) pendingSet.delete(asyncInstall.paddrNum);
					})
					.finally(() => {
						this.pendingCompilePromises.delete(compilePromise);
					});
				this.pendingCompilePromises.add(compilePromise);
				return null;
			}
			const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
			this.coherency.storeSharedModule(
				{
					physStart,
					physStartNum,
					physPage,
					secondPhysPage,
					byteLen: meta.byteLen,
					codeBytes: codeSnapshot,
					startRip,
					endRip: meta.endRip,
					instrCount: meta.instrCount,
					isSelfLoop: meta.isSelfLoop,
					isUser,
					usesXmm: meta.usesXmm,
					usesYmm: meta.usesYmm,
					usesAvx: meta.usesAvx,
					memPages: this.memPages,
					isShared: this.isShared,
					inlineMem: this.inlineMem,
					useTailCall,
					targetRip: meta.targetRip,
					fallthroughRip: meta.fallthroughRip,
					exportName: 'run',
					mod,
				},
				smcEpochAtStart,
			);
			const inst = new WebAssembly.Instance(mod, imports);
			const fn = inst.exports.run as (maxInstrs: number, prevExec: number) => number;
			return buildBlock(fn, meta);
		} catch {
			return null;
		}
	}

	private buildCompiledBlock(
		key: string,
		startRip: bigint,
		physStart: bigint,
		physPage: bigint,
		isUser: boolean,
		fn: (maxInstrs: number, prevExec: number) => number,
		meta: X64BlockMeta,
		takenGlobal: WebAssembly.Global | null = null,
		fallthroughGlobal: WebAssembly.Global | null = null,
		allocateTableSlot = true,
	): CompiledX64Block {
		const startLo32 = Number(BigInt.asUintN(32, startRip));
		const startHi32 = Number(BigInt.asUintN(32, startRip >> 32n));
		const physPageNum = Number(physPage);
		const physStartNum = Number(physStart);
		let tableIdx = 0;
		if (allocateTableSlot && this.funcTable !== null) {
			const recycled = this.freeTableSlots.pop();
			if (recycled !== undefined) {
				tableIdx = recycled;
			} else if (this.nextTableIdx < FUNC_TABLE_MAX) {
				if (this.nextTableIdx >= this.funcTable.length) {
					const growBy = Math.min(256, FUNC_TABLE_MAX - this.funcTable.length);
					if (growBy > 0) this.funcTable.grow(growBy);
				}
				if (this.nextTableIdx < this.funcTable.length) {
					tableIdx = this.nextTableIdx++;
				}
			}
			if (tableIdx > 0) {
				this.funcTable.set(tableIdx, fn);
			}
		}
		const hasFallthrough = meta.fallthroughRip >= 0n;
		return {
			key,
			startRip,
			startLo: startLo32 >>> 0,
			startHi: startHi32 >>> 0,
			startVpn: startRip >> 12n,
			dispatchSlot: (Math.imul(startLo32, 0x9E3779B1) >>> 20) & DISPATCH_MASK,
			execSlot: (startLo32 >>> 12) & EXEC_TLB_MASK,
			endRip: meta.endRip,
			physPage,
			physPageNum,
			secondPhysPage: meta.secondPhysPage,
			secondPhysPageNum: meta.secondPhysPage < 0n ? -1 : Number(meta.secondPhysPage),
			physStart,
			physStartNum,
			physEnd: physStart + BigInt(meta.byteLen),
			instrCount: meta.instrCount,
			isSelfLoop: meta.isSelfLoop,
			isUser,
			usesXmm: meta.usesXmm,
			usesYmm: meta.usesYmm,
			usesAvx: meta.usesAvx,
			cacheGen: this.cacheGen,
			lastUsed: this.stats.jitExecutions,
			targetRip: meta.targetRip,
			fallthroughRip: meta.fallthroughRip,
			hasFallthrough,
			fallthroughLo: hasFallthrough ? Number(BigInt.asUintN(32, meta.fallthroughRip)) : 0,
			fallthroughHi: hasFallthrough ? Number(BigInt.asUintN(32, meta.fallthroughRip >> 32n)) : 0,
			nextTaken: null,
			nextFallthrough: null,
			takenGlobal,
			fallthroughGlobal,
			incomingEdges: null,
			tableIdx,
			fn,
		};
	}

	private instantiateSharedExport(
		sharedHit: SharedCompiledX64Module,
		imports: WebAssembly.Imports,
		isUser: boolean,
	): (maxInstrs: number, prevExec: number) => number {
		const cache = isUser ? this.sharedUserInsts : this.sharedKernelInsts;
		let inst = cache.get(sharedHit.mod);
		if (inst === undefined) {
			inst = new WebAssembly.Instance(sharedHit.mod, imports);
			cache.set(sharedHit.mod, inst);
		}
		return inst.exports[sharedHit.exportName] as (maxInstrs: number, prevExec: number) => number;
	}

	private readCodeWindow(startRip: bigint, physStart: bigint, isUser: boolean): { firstPageBytes: number; maxBytes: number; secondPhysPage: bigint } | null {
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

		const codeBuf = this.codeBuf;
		const ramU8 = this.ramU8;
		const p1Num = Number(physStart);
		if (ramU8 !== null && p1Num >= 0 && p1Num + firstPageBytes <= this.ramSize && (p1Num + firstPageBytes <= 0xA0000 || p1Num >= 0x100000)) {
			codeBuf.set(ramU8.subarray(p1Num, p1Num + firstPageBytes), 0);
		} else {
			for (let i = 0; i < firstPageBytes; i++) {
				codeBuf[i] = this.engine.phys.readU8(physStart + BigInt(i));
			}
		}
		if (secondPhysPage >= 0n) {
			const secondBytes = maxBytes - firstPageBytes;
			const p2Num = Number(secondPhysPage);
			if (ramU8 !== null && p2Num >= 0 && p2Num + secondBytes <= this.ramSize && (p2Num + secondBytes <= 0xA0000 || p2Num >= 0x100000)) {
				codeBuf.set(ramU8.subarray(p2Num, p2Num + secondBytes), firstPageBytes);
			} else {
				for (let i = 0; i < secondBytes; i++) {
					codeBuf[firstPageBytes + i] = this.engine.phys.readU8(secondPhysPage + BigInt(i));
				}
			}
		}
		const win = this.tmpWin;
		win.firstPageBytes = firstPageBytes;
		win.maxBytes = maxBytes;
		win.secondPhysPage = secondPhysPage;
		return win;
	}

	private compileBatchInto(
		rootKey: string,
		rootRip: bigint,
		rootPhysStart: bigint,
		rootPhysPage: bigint,
		rootPaddrNum: number,
		rootFastSlot: number,
		isUser: boolean,
		maxBatch: number,
		visited: Set<number>,
		outerQueue: bigint[],
	): number {
		const useTailCall = this.canAllocateTableSlot();
		const imports = isUser ? this.userImports : this.kernelImports;
		const smcEpochAtStart = this.coherency.getSmcEpoch();
		const uncompSet = isUser ? this.uncompilableU : this.uncompilableK;

		const batch: EmittedX64Block[] = [];
		const localQueue: { rip: bigint; paddrNum: number; physStart: bigint; physPage: bigint; fastSlot: number }[] = [{
			rip: rootRip,
			paddrNum: rootPaddrNum,
			physStart: rootPhysStart,
			physPage: rootPhysPage,
			fastSlot: rootFastSlot,
		}];
		let totalWasmBytes = 0;

		while (localQueue.length > 0 && batch.length < maxBatch && totalWasmBytes < 16384) {
			const item = localQueue.shift()!;
			const win = this.readCodeWindow(item.rip, item.physStart, isUser);
			if (win === null) continue;
			const em = this.emitBlockBodyOnly(item.rip, item.physStart, win.secondPhysPage, win.firstPageBytes, win.maxBytes, isUser, useTailCall);
			if (em === null) {
				uncompSet.add(item.paddrNum);
				continue;
			}
			const wLen = this.fullEmitter.code.length;
			batch.push({
				...em.meta,
				startRip: item.rip,
				physStart: item.physStart,
				physStartNum: item.paddrNum,
				physPage: item.physPage,
				paddrNum: item.paddrNum,
				fastSlot: item.fastSlot,
				isUser,
				codeSnapshot: em.codeSnapshot,
				wasmCode: this.fullEmitter.code.buf.slice(0, wLen),
			});
			totalWasmBytes += wLen;

			for (const succ of [em.meta.targetRip, em.meta.fallthroughRip]) {
				if (succ < 0n) continue;
				const sLo = Number(BigInt.asUintN(32, succ));
				const sHi = Number(BigInt.asUintN(32, succ >> 32n));
				let sp: number;
				try {
					sp = this.translateExecFastNum(sLo, sHi, isUser);
				} catch {
					continue;
				}
				if (visited.has(sp)) continue;
				visited.add(sp);
				if (this.blocks.has(sp) || uncompSet.has(sp)) continue;
				if (batch.length + localQueue.length < maxBatch) {
					const pp = sp - (sLo & 0xFFF);
					localQueue.push({
						rip: succ,
						paddrNum: sp,
						physStart: BigInt(sp),
						physPage: BigInt(pp),
						fastSlot: (sLo ^ (sLo >>> 16)) & FAST_BLOCK_MASK,
					});
				} else {
					outerQueue.push(succ);
				}
			}
		}

		if (batch.length === 0) return 0;
		const installed = this.instantiateCompiledBatch(batch, isUser, smcEpochAtStart, imports, useTailCall, rootKey);
		for (let i = 0; i < installed.length; i++) {
			const b = installed[i];
			if (b.targetRip >= 0n) outerQueue.push(b.targetRip);
			if (b.fallthroughRip >= 0n) outerQueue.push(b.fallthroughRip);
		}
		return installed.length;
	}

	private instantiateCompiledBatch(
		batch: readonly EmittedX64Block[],
		isUser: boolean,
		smcEpochAtStart: number,
		imports: WebAssembly.Imports,
		useTailCall: boolean,
		rootKey: string,
	): CompiledX64Block[] {
		try {
			const bytes = buildBatchedX64WasmModuleBytes(batch, this.memPages, this.isShared, useTailCall);
			const mod = new WebAssembly.Module(bytes as unknown as BufferSource);
			const inst = new WebAssembly.Instance(mod, imports);
			const isSmp = this.coherency.getMemberCount() > 1;
			if (isSmp) {
				const cache = isUser ? this.sharedUserInsts : this.sharedKernelInsts;
				cache.set(mod, inst);
			}
			const exportsObj = inst.exports as Record<string, (maxInstrs: number, prevExec: number) => number>;
			const out: CompiledX64Block[] = new Array(batch.length);
			for (let i = 0; i < batch.length; i++) {
				const b = batch[i];
				const exportName = `f${i}`;
				const fn = exportsObj[exportName];
				if (isSmp) {
					this.coherency.storeSharedModule(
						{
							physStart: b.physStart,
							physStartNum: b.physStartNum,
							physPage: b.physPage,
							secondPhysPage: b.secondPhysPage,
							byteLen: b.byteLen,
							codeBytes: b.codeSnapshot,
							startRip: b.startRip,
							endRip: b.endRip,
							instrCount: b.instrCount,
							isSelfLoop: b.isSelfLoop,
							isUser,
							usesXmm: b.usesXmm,
							usesYmm: b.usesYmm,
							usesAvx: b.usesAvx,
							memPages: this.memPages,
							isShared: this.isShared,
							inlineMem: this.inlineMem,
							useTailCall,
							targetRip: b.targetRip,
							fallthroughRip: b.fallthroughRip,
							exportName,
							mod,
						},
						smcEpochAtStart,
					);
				}
				const key = i === 0 ? rootKey : '';
				const compiled = this.buildCompiledBlock(key, b.startRip, b.physStart, b.physPage, isUser, fn, b, null, null, useTailCall);
				this.installCompiledBlock(compiled, b.paddrNum, b.physPage, b.fastSlot);
				out[i] = compiled;
			}
			// Link intra-batch successors so preseedDispatchSuccessor activates tail-calls immediately.
			const byRip = new Map<bigint, CompiledX64Block>();
			for (let i = 0; i < out.length; i++) byRip.set(out[i].startRip, out[i]);
			for (let i = 0; i < out.length; i++) {
				const blk = out[i];
				if (blk.targetRip >= 0n) {
					const t = byRip.get(blk.targetRip);
					if (t !== undefined) blk.nextTaken = t;
				}
				if (blk.hasFallthrough) {
					const f = byRip.get(blk.fallthroughRip);
					if (f !== undefined) blk.nextFallthrough = f;
				}
			}
			return out;
		} catch {
			// Fallback to per-block compilation if any single block in the batch fails validation.
			const out: CompiledX64Block[] = [];
			for (let i = 0; i < batch.length; i++) {
				const b = batch[i];
				try {
					const singleBytes = buildX64WasmModuleBytes(
						{ buf: b.wasmCode, length: b.wasmCode.length } as unknown as WasmByteBuf,
						this.memPages,
						this.isShared,
						useTailCall,
					);
					const mod = new WebAssembly.Module(singleBytes as unknown as BufferSource);
					if (this.coherency.getMemberCount() > 1) {
						this.coherency.storeSharedModule(
							{
								physStart: b.physStart,
								physStartNum: b.physStartNum,
								physPage: b.physPage,
								secondPhysPage: b.secondPhysPage,
								byteLen: b.byteLen,
								codeBytes: b.codeSnapshot,
								startRip: b.startRip,
								endRip: b.endRip,
								instrCount: b.instrCount,
								isSelfLoop: b.isSelfLoop,
								isUser,
								usesXmm: b.usesXmm,
								usesYmm: b.usesYmm,
								usesAvx: b.usesAvx,
								memPages: this.memPages,
								isShared: this.isShared,
								inlineMem: this.inlineMem,
								useTailCall,
								targetRip: b.targetRip,
								fallthroughRip: b.fallthroughRip,
								exportName: 'run',
								mod,
							},
							smcEpochAtStart,
						);
					}
					const inst = new WebAssembly.Instance(mod, imports);
					const fn = inst.exports.run as (maxInstrs: number, prevExec: number) => number;
					const key = i === 0 ? rootKey : '';
					const compiled = this.buildCompiledBlock(key, b.startRip, b.physStart, b.physPage, isUser, fn, b, null, null, useTailCall);
					this.installCompiledBlock(compiled, b.paddrNum, b.physPage, b.fastSlot);
					out.push(compiled);
				} catch {
					// Skip invalid single block.
				}
			}
			return out;
		}
	}

	private emitBlockBodyOnly(
		startRip: bigint,
		physStart: bigint,
		secondPhysPage: bigint,
		firstPageBytes: number,
		maxBytes: number,
		isUser: boolean,
		useTailCall: boolean,
		useDirectEdges = false,
	): { meta: X64BlockMeta; codeSnapshot: Uint8Array } | null {
		const codeBuf = this.codeBuf;
		const body = this.bodyEmitter;
		body.reset(0, false);
		let cursor = 0;
		let instrCount = 0;
		let isSelfLoop = false;
		let sideExits = 0;
		let terminated = false;
		let hadInterruptOp = false;
		let usesXmm = false;
		let usesYmm = false;
		let usesAvx = false;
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
			const m = this.jitModRm;
			m.mod = mod;
			m.reg = reg;
			m.rm = rm;
			if (mod === 3) {
				m.isMem = false;
				m.ripRel = false;
				m.hasSib = false;
				m.sibScale = 0;
				m.sibIndex = -1;
				m.sibBase = -1;
				m.disp = 0;
				return m;
			}
			if (mod === 0 && rmLow === 5) {
				if (cursor + 4 > maxBytes) return null;
				m.isMem = true;
				m.ripRel = true;
				m.hasSib = false;
				m.sibScale = 0;
				m.sibIndex = -1;
				m.sibBase = -1;
				m.disp = readS32();
				return m;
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
			m.isMem = true;
			m.ripRel = false;
			m.hasSib = hasSib;
			m.sibScale = sibScale;
			m.sibIndex = sibIndex;
			m.sibBase = sibBase;
			m.disp = disp;
			return m;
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

		let seedDirtyMask = 0;
		let seedDirtyRflags = false;
		for (let pass = 0; pass < 2; pass++) {
			body.reset(seedDirtyMask, seedDirtyRflags);
			cursor = 0;
			instrCount = 0;
			isSelfLoop = false;
			sideExits = 0;
			terminated = false;
			hadInterruptOp = false;
			usesXmm = false;
			usesYmm = false;
			usesAvx = false;
			blockTargetRip = -1n;
			blockFallthroughRip = -1n;

			while (instrCount < MAX_BLOCK_INSTRS && cursor < maxBytes) {
			const instrStart = cursor;
			const codeMark = body.code.length;
			const instrRip = (startRip + BigInt(instrStart)) & MASK64;

			// Decode prefixes
			const p = this.compilePfx;
			p.rex = 0;
			p.hasRex = false;
			p.rexW = false;
			p.rexR = false;
			p.rexX = false;
			p.rexB = false;
			p.op16 = false;
			p.seg = 0;
			p.rep = 0;
			p.lock = false;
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

				const emitSlowRepLoop = (): void => {
					body.dirtyRegsMask |= (1 << 0) | (1 << 1) | (1 << 6) | (1 << 7);
					body.dirtyRflags = true;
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
				};

				if (p.rep !== 0) {
					const canBulk =
						this.inlineMem &&
						(op === 0xA4 || op === 0xA5 || op === 0xAA || op === 0xAB) &&
						(sz === 1 || sz === 4 || sz === 8);
					body.regGet(1); // RCX
					body.i64Const(0n);
					body.op(WASM.I64_NE);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					if (canBulk) {
						const reqR = X64_TLB_READ | (isUser ? X64_TLB_USER : 0);
						const reqW = X64_TLB_WRITE | (isUser ? X64_TLB_USER : 0);
						const shiftLog = sz === 8 ? 3 : sz === 4 ? 2 : 0;
						// Fast bulk path when DF == 0; fallback to slow loop when DF == 1.
						body.localGet(LOC.RFLAGS);
						body.op(WASM.I32_WRAP_I64);
						body.i32Const(F_DF);
						body.op(WASM.I32_AND);
						body.op(WASM.I32_EQZ);
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.code.push(WASM.LOOP, WASM.BLOCK_VOID);
						if (op === 0xAA || op === 0xAB) {
							// Bulk REP STOSB / REP STOSQ (DF == 0)
							body.regGet(7); // RDI
							body.op(WASM.I32_WRAP_I64);
							body.i32Const(0xFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_I32); // dstOff
							body.i32Const(0x1000);
							body.localGet(LOC.TMP_I32);
							body.op(WASM.I32_SUB);
							if (shiftLog > 0) {
								body.i32Const(shiftLog);
								body.op(WASM.I32_SHR_U);
							}
							body.op(WASM.I64_EXTEND_I32_U);
							body.localTee(LOC.TMP_A); // pageRem (elements)
							body.i64Const(0n);
							body.op(WASM.I64_GT_U);

							// Check RDI TLB (write)
							body.regGet(7);
							body.i64Const(12n);
							body.op(WASM.I64_SHR_U);
							body.localTee(LOC.MEM_VPN);
							body.op(WASM.I32_WRAP_I64);
							body.i32Const(TLB_MASK);
							body.op(WASM.I32_AND);
							body.localTee(LOC.TLB_SLOT);
							body.i32Const(3);
							body.op(WASM.I32_SHL);
							body.metaOffsetAddr();
							body.loadMem(WASM.I64_LOAD, 0x03, TLB_VPN_OFF);
							body.localGet(LOC.MEM_VPN);
							body.op(WASM.I64_EQ);
							body.op(WASM.I32_AND);

							body.localGet(LOC.TLB_SLOT);
							body.i32Const(2);
							body.op(WASM.I32_SHL);
							body.metaOffsetAddr();
							body.loadMem(WASM.I32_LOAD, 0x02, TLB_PHYS_FLAGS_OFF);
							body.localTee(LOC.MEM_PHYS);
							body.i32Const(reqW);
							body.op(WASM.I32_AND);
							body.i32Const(reqW);
							body.op(WASM.I32_EQ);
							body.op(WASM.I32_AND);

							body.code.push(WASM.IF, WASM.BLOCK_VOID);
							// chunk = min(RCX, pageRem) -> TMP_A
							body.regGet(1);
							body.localGet(LOC.TMP_A);
							body.regGet(1);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_LT_U);
							body.op(WASM.SELECT);
							body.localTee(LOC.TMP_A);
							if (shiftLog > 0) {
								body.i64Const(BigInt(shiftLog));
								body.op(WASM.I64_SHL);
							}
							body.localSet(LOC.TMP_B); // chunkBytes

							// dstPhys = (MEM_PHYS & ~0xFFF) | TMP_I32 -> MEM_PHYS
							body.localGet(LOC.MEM_PHYS);
							body.i32Const(~0xFFF);
							body.op(WASM.I32_AND);
							body.localGet(LOC.TMP_I32);
							body.op(WASM.I32_OR);
							body.localSet(LOC.MEM_PHYS);

							if (sz === 1) {
								body.localGet(LOC.MEM_PHYS);
								body.regGet(0);
								body.op(WASM.I32_WRAP_I64);
								body.localGet(LOC.TMP_B);
								body.op(WASM.I32_WRAP_I64);
								body.op(WASM.MISC_PREFIX);
								body.op(WASM.MEMORY_FILL);
								body.op(0x00);
							} else if (sz === 4) {
								body.regGet(0);
								body.op(WASM.I32_WRAP_I64);
								body.localTee(LOC.TMP_I32);
								body.localGet(LOC.TMP_I32);
								body.i32Const(8);
								body.op(WASM.I32_ROTR);
								body.op(WASM.I32_EQ);
								body.code.push(WASM.IF, WASM.BLOCK_VOID);
								body.localGet(LOC.MEM_PHYS);
								body.localGet(LOC.TMP_I32);
								body.localGet(LOC.TMP_B);
								body.op(WASM.I32_WRAP_I64);
								body.op(WASM.MISC_PREFIX);
								body.op(WASM.MEMORY_FILL);
								body.op(0x00);
								body.op(WASM.ELSE);
								body.localGet(LOC.TMP_A);
								body.op(WASM.I32_WRAP_I64);
								body.localSet(LOC.TLB_SLOT);
								body.code.push(WASM.LOOP, WASM.BLOCK_VOID);
								body.localGet(LOC.MEM_PHYS);
								body.localGet(LOC.TMP_I32);
								body.storeMem(WASM.I32_STORE, 0x00, 0);
								body.localGet(LOC.MEM_PHYS);
								body.i32Const(4);
								body.op(WASM.I32_ADD);
								body.localSet(LOC.MEM_PHYS);
								body.localGet(LOC.TLB_SLOT);
								body.i32Const(1);
								body.op(WASM.I32_SUB);
								body.localTee(LOC.TLB_SLOT);
								body.brIf(0);
								body.op(WASM.END);
								body.op(WASM.END);
							} else {
								body.regGet(0);
								body.op(WASM.I64_EQZ);
								body.code.push(WASM.IF, WASM.BLOCK_VOID);
								body.localGet(LOC.MEM_PHYS);
								body.i32Const(0);
								body.localGet(LOC.TMP_B);
								body.op(WASM.I32_WRAP_I64);
								body.op(WASM.MISC_PREFIX);
								body.op(WASM.MEMORY_FILL);
								body.op(0x00);
								body.op(WASM.ELSE);
								body.localGet(LOC.TMP_A);
								body.op(WASM.I32_WRAP_I64);
								body.localSet(LOC.TLB_SLOT);
								body.code.push(WASM.LOOP, WASM.BLOCK_VOID);
								body.localGet(LOC.MEM_PHYS);
								body.regGet(0);
								body.storeMem(WASM.I64_STORE, 0x00, 0);
								body.localGet(LOC.MEM_PHYS);
								body.i32Const(8);
								body.op(WASM.I32_ADD);
								body.localSet(LOC.MEM_PHYS);
								body.localGet(LOC.TLB_SLOT);
								body.i32Const(1);
								body.op(WASM.I32_SUB);
								body.localTee(LOC.TLB_SLOT);
								body.brIf(0);
								body.op(WASM.END);
								body.op(WASM.END);
							}
							// RDI += chunkBytes, RCX -= chunk
							body.regGet(7);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I64_ADD);
							body.regSet(7);
							body.regGet(1);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_SUB);
							body.regSet(1);
							body.op(WASM.ELSE);
							emitStrStep();
							body.regGet(1);
							body.i64Const(1n);
							body.op(WASM.I64_SUB);
							body.regSet(1);
							body.op(WASM.END);
						} else {
							// Bulk REP MOVSB / REP MOVSQ (DF == 0)
							body.regGet(6); // RSI
							body.op(WASM.I32_WRAP_I64);
							body.i32Const(0xFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.TMP_I32); // srcOff

							body.i32Const(0x1000);
							body.localGet(LOC.TMP_I32);
							body.op(WASM.I32_SUB);
							if (shiftLog > 0) {
								body.i32Const(shiftLog);
								body.op(WASM.I32_SHR_U);
							}
							body.op(WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.TMP_A); // srcRem

							body.regGet(7); // RDI
							body.op(WASM.I32_WRAP_I64);
							body.i32Const(0xFFF);
							body.op(WASM.I32_AND);
							body.localSet(LOC.MEM_PHYS); // dstOff (temp)

							body.i32Const(0x1000);
							body.localGet(LOC.MEM_PHYS);
							body.op(WASM.I32_SUB);
							if (shiftLog > 0) {
								body.i32Const(shiftLog);
								body.op(WASM.I32_SHR_U);
							}
							body.op(WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.TMP_B); // dstRem

							// pageRem = min(srcRem, dstRem) -> TMP_A
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I64_LT_U);
							body.op(WASM.SELECT);
							body.localTee(LOC.TMP_A);
							body.i64Const(0n);
							body.op(WASM.I64_GT_U);

							// Check RSI TLB (read)
							body.regGet(6);
							body.i64Const(12n);
							body.op(WASM.I64_SHR_U);
							body.localTee(LOC.MEM_VPN);
							body.op(WASM.I32_WRAP_I64);
							body.i32Const(TLB_MASK);
							body.op(WASM.I32_AND);
							body.localTee(LOC.TLB_SLOT);
							body.i32Const(3);
							body.op(WASM.I32_SHL);
							body.metaOffsetAddr();
							body.loadMem(WASM.I64_LOAD, 0x03, TLB_VPN_OFF);
							body.localGet(LOC.MEM_VPN);
							body.op(WASM.I64_EQ);
							body.op(WASM.I32_AND);

							body.localGet(LOC.TLB_SLOT);
							body.i32Const(2);
							body.op(WASM.I32_SHL);
							body.metaOffsetAddr();
							body.loadMem(WASM.I32_LOAD, 0x02, TLB_PHYS_FLAGS_OFF);
							body.localTee(LOC.TLB_SLOT); // srcPhysFlags
							body.i32Const(reqR);
							body.op(WASM.I32_AND);
							body.i32Const(reqR);
							body.op(WASM.I32_EQ);
							body.op(WASM.I32_AND);

							// Save srcPhys (u64) into TMP_RES before checking RDI TLB
							body.localGet(LOC.TLB_SLOT);
							body.i32Const(~0xFFF);
							body.op(WASM.I32_AND);
							body.localGet(LOC.TMP_I32);
							body.op(WASM.I32_OR);
							body.op(WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.TMP_RES);

							// Save dstOff into TMP_I32 before overwriting MEM_PHYS
							body.localGet(LOC.MEM_PHYS);
							body.localSet(LOC.TMP_I32);

							// Check RDI TLB (write)
							body.regGet(7);
							body.i64Const(12n);
							body.op(WASM.I64_SHR_U);
							body.localTee(LOC.MEM_VPN);
							body.op(WASM.I32_WRAP_I64);
							body.i32Const(TLB_MASK);
							body.op(WASM.I32_AND);
							body.localTee(LOC.TLB_SLOT);
							body.i32Const(3);
							body.op(WASM.I32_SHL);
							body.metaOffsetAddr();
							body.loadMem(WASM.I64_LOAD, 0x03, TLB_VPN_OFF);
							body.localGet(LOC.MEM_VPN);
							body.op(WASM.I64_EQ);
							body.op(WASM.I32_AND);

							body.localGet(LOC.TLB_SLOT);
							body.i32Const(2);
							body.op(WASM.I32_SHL);
							body.metaOffsetAddr();
							body.loadMem(WASM.I32_LOAD, 0x02, TLB_PHYS_FLAGS_OFF);
							body.localTee(LOC.MEM_PHYS);
							body.i32Const(reqW);
							body.op(WASM.I32_AND);
							body.i32Const(reqW);
							body.op(WASM.I32_EQ);
							body.op(WASM.I32_AND);

							body.code.push(WASM.IF, WASM.BLOCK_VOID);
							// chunk = min(RCX, pageRem) -> TMP_A
							body.regGet(1);
							body.localGet(LOC.TMP_A);
							body.regGet(1);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_LT_U);
							body.op(WASM.SELECT);
							body.localTee(LOC.TMP_A);
							if (shiftLog > 0) {
								body.i64Const(BigInt(shiftLog));
								body.op(WASM.I64_SHL);
							}
							body.localSet(LOC.TMP_B); // chunkBytes

							// dstPhys = (MEM_PHYS & ~0xFFF) | dstOff -> MEM_PHYS (i32) & MEM_ADDR (i64)
							body.localGet(LOC.MEM_PHYS);
							body.i32Const(~0xFFF);
							body.op(WASM.I32_AND);
							body.localGet(LOC.TMP_I32);
							body.op(WASM.I32_OR);
							body.localTee(LOC.MEM_PHYS);
							body.op(WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.MEM_ADDR);

							// Safe for memory.copy iff dstPhys <= srcPhys || dstPhys >= srcPhys + chunkBytes
							body.localGet(LOC.MEM_ADDR);
							body.localGet(LOC.TMP_RES);
							body.op(WASM.I64_LE_U);
							body.localGet(LOC.MEM_ADDR);
							body.localGet(LOC.TMP_RES);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I64_ADD);
							body.op(WASM.I64_GE_U);
							body.op(WASM.I32_OR);
							body.code.push(WASM.IF, WASM.BLOCK_VOID);
							body.localGet(LOC.MEM_PHYS);
							body.localGet(LOC.TMP_RES);
							body.op(WASM.I32_WRAP_I64);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I32_WRAP_I64);
							body.op(WASM.MISC_PREFIX);
							body.op(WASM.MEMORY_COPY);
							body.op(0x00);
							body.op(0x00);
							body.regGet(6);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I64_ADD);
							body.regSet(6);
							body.regGet(7);
							body.localGet(LOC.TMP_B);
							body.op(WASM.I64_ADD);
							body.regSet(7);
							body.regGet(1);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_SUB);
							body.regSet(1);
							body.op(WASM.ELSE);
							emitStrStep();
							body.regGet(1);
							body.i64Const(1n);
							body.op(WASM.I64_SUB);
							body.regSet(1);
							body.op(WASM.END);
							body.op(WASM.ELSE);
							emitStrStep();
							body.regGet(1);
							body.i64Const(1n);
							body.op(WASM.I64_SUB);
							body.regSet(1);
							body.op(WASM.END);
						}
						body.regGet(1);
						body.i64Const(0n);
						body.op(WASM.I64_NE);
						body.brIf(0);
						body.op(WASM.END); // end bulk loop
						body.op(WASM.ELSE);
						emitSlowRepLoop();
						body.op(WASM.END); // end if DF == 0
					} else {
						emitSlowRepLoop();
					}
					body.op(WASM.END); // end if RCX != 0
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

			// MOV r/m16, Sreg (0x8C /r)
			if (op === 0x8C && !p.lock) {
				const m = decodeModRm(p);
				if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
				const nextRip = (startRip + BigInt(cursor)) & MASK64;
				const sregIdx = m.reg & 7;
				const dstSz = m.isMem ? 2 : opSize(p);
				body.metaAddr();
				body.loadMem(WASM.I64_LOAD16_U, 0x01, STATE_OFF.SREG_SEL + sregIdx * 2);
				body.localSet(LOC.TMP_RES);
				emitStoreRm(m, dstSz, p, LOC.TMP_RES, instrRip, false, nextRip);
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
				body.emitSext(sz);
				body.localSet(LOC.TMP_A);
				body.i64Const(imm);
				body.localSet(LOC.TMP_B);
				body.localGet(LOC.TMP_A);
				body.localGet(LOC.TMP_B);
				body.op(WASM.I64_MUL);
				body.localSet(LOC.TMP_RES);
				body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
				body.emitImulFlags(sz);
				instrCount++;
				continue;
			}

			// Group 3: TEST (/0,/1), NOT (/2), NEG (/3), MUL (/4), IMUL (/5), DIV (/6), IDIV (/7) (0xF6, 0xF7)
			if (op === 0xF6 || op === 0xF7) {
				const sz: 1 | 2 | 4 | 8 = op === 0xF6 ? 1 : opSize(p);
				const m = decodeModRm(p);
				const sub = m ? (m.reg & 7) : -1;
				const isDiv = (sub === 6 || sub === 7) && op === 0xF7 && (sz === 4 || sz === 8) && !p.lock;
				const isMul = (sub === 4 || sub === 5) && op === 0xF7 && (sz === 4 || sz === 8) && !p.lock;
				if (!m || (!isDiv && !isMul && (sub > 3 || (p.lock && (!m.isMem || sub < 2))))) {
					cursor = instrStart; body.truncate(codeMark); break;
				}
				if (isDiv) {
					const isSigned = sub === 7;
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					if (isSigned && sz === 4) body.emitSext(4);
					body.localSet(LOC.TMP_B); // divisor
					if (sz === 8) {
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_EQZ);
						if (isSigned) {
							body.regGet(2);
							body.regGet(0);
							body.i64Const(63n);
							body.op(WASM.I64_SHR_S);
							body.op(WASM.I64_NE);
							body.op(WASM.I32_OR);
							body.regGet(0);
							body.i64Const(-0x8000000000000000n);
							body.op(WASM.I64_EQ);
							body.localGet(LOC.TMP_B);
							body.i64Const(-1n);
							body.op(WASM.I64_EQ);
							body.op(WASM.I32_AND);
							body.op(WASM.I32_OR);
						} else {
							body.regGet(2); // RDX
							body.i64Const(0n);
							body.op(WASM.I64_NE);
							body.op(WASM.I32_OR);
						}
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.emitBailAt(instrRip, instrCount);
						body.op(WASM.END);
						body.regGet(0); // RAX
						body.localTee(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(isSigned ? WASM.I64_DIV_S : WASM.I64_DIV_U);
						body.regSet(0); // RAX = quot
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(isSigned ? WASM.I64_REM_S : WASM.I64_REM_U);
						body.regSet(2); // RDX = rem
					} else {
						// 32-bit DIV / IDIV: dividend = (EDX << 32) | EAX
						body.regGet(2);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.i64Const(32n);
						body.op(WASM.I64_SHL);
						body.regGet(0);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.op(WASM.I64_OR);
						body.localSet(LOC.TMP_A); // 64-bit dividend
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_EQZ);
						if (isSigned) {
							body.localGet(LOC.TMP_A);
							body.i64Const(-0x8000000000000000n);
							body.op(WASM.I64_EQ);
							body.localGet(LOC.TMP_B);
							body.i64Const(-1n);
							body.op(WASM.I64_EQ);
							body.op(WASM.I32_AND);
							body.op(WASM.I32_OR);
						}
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.emitBailAt(instrRip, instrCount);
						body.op(WASM.END);
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(isSigned ? WASM.I64_DIV_S : WASM.I64_DIV_U);
						body.localSet(LOC.TMP_RES); // quotient
						if (isSigned) {
							body.localGet(LOC.TMP_RES);
							body.i64Const(-0x80000000n);
							body.op(WASM.I64_LT_S);
							body.localGet(LOC.TMP_RES);
							body.i64Const(0x7FFFFFFFn);
							body.op(WASM.I64_GT_S);
							body.op(WASM.I32_OR);
						} else {
							body.localGet(LOC.TMP_RES);
							body.i64Const(32n);
							body.op(WASM.I64_SHR_U);
							body.i64Const(0n);
							body.op(WASM.I64_NE);
						}
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.emitBailAt(instrRip, instrCount);
						body.op(WASM.END);
						body.localGet(LOC.TMP_RES);
						if (isSigned) {
							body.i64Const(0xFFFFFFFFn);
							body.op(WASM.I64_AND);
						}
						body.regSet(0); // RAX = zero-extended 32-bit quot
						body.localGet(LOC.TMP_A);
						body.localGet(LOC.TMP_B);
						body.op(isSigned ? WASM.I64_REM_S : WASM.I64_REM_U);
						if (isSigned) {
							body.i64Const(0xFFFFFFFFn);
							body.op(WASM.I64_AND);
						}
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
					// MUL (/4) or IMUL (/5) r/m32 or r/m64 -> RDX:RAX = RAX * src
					const isSigned = sub === 5;
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.localSet(LOC.TMP_B);
					if (sz === 4) {
						if (isSigned) {
							body.emitReadReg(0, 4, false);
							body.emitSext(4);
							body.localGet(LOC.TMP_B);
							body.emitSext(4);
							body.op(WASM.I64_MUL);
							body.localTee(LOC.TMP_RES);
							body.i64Const(0xFFFFFFFFn);
							body.op(WASM.I64_AND);
							body.localTee(LOC.TMP_A);
							body.regSet(0);
							body.localGet(LOC.TMP_RES);
							body.i64Const(32n);
							body.op(WASM.I64_SHR_U);
							body.regSet(2);
							// CF = OF = (sext32(lo) != prod) -> TMP_A != 0
							body.localGet(LOC.TMP_A);
							body.emitSext(4);
							body.localGet(LOC.TMP_RES);
							body.op(WASM.I64_NE);
							body.op(WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.TMP_A);
						} else {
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
						}
					} else {
						// 64x64 -> 128-bit mul via 32-bit limbs:
						// Save original b in TMP_ADDR for signed hi correction.
						if (isSigned) {
							body.localGet(LOC.TMP_B);
							body.localSet(LOC.TMP_ADDR);
						}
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

						// lo64 = (p0 & 0xFFFFFFFF) | ((mid & 0xFFFFFFFF) << 32) -> MEM_ADDR
						body.localGet(LOC.MEM_ADDR);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.localGet(LOC.TMP_C);
						body.i64Const(32n);
						body.op(WASM.I64_SHL);
						body.op(WASM.I64_OR);
						body.localSet(LOC.MEM_ADDR);

						// uHi = (aHi * bHi) + (p1 >> 32) + (p2 >> 32) + (mid >> 32) -> TMP_A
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
						if (isSigned) {
							// signedHi = uHi - ((a <s 0) ? b : 0) - ((b <s 0) ? a : 0)
							body.localGet(LOC.TMP_ADDR);
							body.i64Const(0n);
							body.regGet(0);
							body.i64Const(0n);
							body.op(WASM.I64_LT_S);
							body.op(WASM.SELECT);
							body.op(WASM.I64_SUB);
							body.regGet(0);
							body.i64Const(0n);
							body.localGet(LOC.TMP_ADDR);
							body.i64Const(0n);
							body.op(WASM.I64_LT_S);
							body.op(WASM.SELECT);
							body.op(WASM.I64_SUB);
						}
						body.localTee(LOC.TMP_A);
						body.regSet(2); // RDX = hi
						body.localGet(LOC.MEM_ADDR);
						body.regSet(0); // RAX = lo
						if (isSigned) {
							// CF = OF = ((lo >>s 63) != signedHi)
							body.localGet(LOC.MEM_ADDR);
							body.i64Const(63n);
							body.op(WASM.I64_SHR_S);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_NE);
							body.op(WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.TMP_A);
						}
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
			// Also handles the 3-byte guest HRT callback trap 0xFE 0x38 0xC0 (CB_GUEST_HLE) directly in WASM.
			if (op === 0xFE || op === 0xFF) {
				if (
					op === 0xFE &&
					!p.hasRex &&
					!p.op16 &&
					p.seg === 0 &&
					!p.lock &&
					p.rep === 0 &&
					cursor + 2 <= maxBytes &&
					codeBuf[cursor] === 0x38 &&
					codeBuf[cursor + 1] === 0xC0
				) {
					cursor += 2;
					const trapRip = (startRip + BigInt(instrStart)) & MASK64;
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					body.emitSpillState(trapRip);
					body.i64Const(nextRip);
					body.call(IMP.HLE_CALL);
					body.i32Const(0);
					body.op(WASM.I32_EQ);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					for (let r = 0; r < 16; r++) {
						body.loadStateI64(STATE_OFF.REGS + r * 8);
						body.localSet(LOC.RAX + r);
					}
					body.loadStateI64(STATE_OFF.RFLAGS);
					body.localSet(LOC.RFLAGS);
					body.loadStateI64(STATE_OFF.RIP);
					body.localSet(LOC.NEXT_RIP);
					body.code.push(WASM.ELSE);
					body.localGet(LOC.PREV_EXEC);
					body.i32Const(instrCount);
					body.op(WASM.I32_ADD);
					body.op(WASM.RETURN);
					body.op(WASM.END);
					instrCount++;
					terminated = true;
					break;
				}
				if (
					op === 0xFE &&
					!p.hasRex &&
					!p.op16 &&
					p.seg === 0 &&
					!p.lock &&
					p.rep === 0 &&
					cursor + 2 <= maxBytes &&
					codeBuf[cursor] === 0x38 &&
					(codeBuf[cursor + 1] === 0xC1 || codeBuf[cursor + 1] === 0xC2)
				) {
					// Exit cleanly at the 0xFE byte so x64.ts dispatches onHostCallback(0xC1/0xC2).
					const trapRip = (startRip + BigInt(instrStart)) & MASK64;
					body.emitSpillState(trapRip);
					body.localGet(LOC.PREV_EXEC);
					body.i32Const(instrCount);
					body.op(WASM.I32_ADD);
					body.op(WASM.RETURN);
					terminated = true;
					break;
				}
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

			// VEX-encoded AVX instructions (0xC5 2-byte, 0xC4 3-byte)
			if (op === 0xC4 || op === 0xC5) {
				if (p.op16 || p.rep !== 0 || p.lock || p.hasRex) {
					cursor = instrStart; body.truncate(codeMark); break;
				}
				const needBytes = op === 0xC5 ? 2 : 3;
				if (cursor + needBytes > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				let map = 1;
				let R = 0;
				let X = 0;
				let Bx = 0;
				let W = 0;
				let vv = 0;
				let L = 0;
				let pp = 0;
				if (op === 0xC5) {
					const b1 = readU8();
					R = (~b1 >>> 7) & 1;
					vv = (~b1 >>> 3) & 15;
					L = (b1 >>> 2) & 1;
					pp = b1 & 3;
				} else {
					const b1 = readU8();
					const b2 = readU8();
					R = (~b1 >>> 7) & 1;
					X = (~b1 >>> 6) & 1;
					Bx = (~b1 >>> 5) & 1;
					map = b1 & 31;
					W = (b2 >>> 7) & 1;
					vv = (~b2 >>> 3) & 15;
					L = (b2 >>> 2) & 1;
					pp = b2 & 3;
				}
				const vexOp = readU8();
				if (map < 1 || map > 3) {
					cursor = instrStart; body.truncate(codeMark); break;
				}

				const emitSetYmmZeroBit = (regIdx: number): void => {
					body.metaAddr();
					body.metaAddr();
					body.loadMem(WASM.I32_LOAD, 0x02, STATE_OFF.YMM_ZERO_MASK);
					body.i32Const(1 << (regIdx & 15));
					body.op(WASM.I32_OR);
					body.storeMem(WASM.I32_STORE, 0x02, STATE_OFF.YMM_ZERO_MASK);
				};
				const emitZeroYmmHi = (regIdx: number): void => {
					body.metaAddr();
					body.loadMem(WASM.I32_LOAD, 0x02, STATE_OFF.YMM_SYNCED);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					body.storeStateI64Const(STATE_OFF.YMM_HI + (regIdx & 15) * 16, 0n);
					body.storeStateI64Const(STATE_OFF.YMM_HI + (regIdx & 15) * 16 + 8, 0n);
					body.op(WASM.ELSE);
					emitSetYmmZeroBit(regIdx);
					body.op(WASM.END);
				};

				// VZEROUPPER (L=0) / VZEROALL (L=1) (C5 F8/FC 77 / C4 E1 78/7C 77)
				if (map === 1 && vexOp === 0x77) {
					if (pp !== 0 || vv !== 0) {
						cursor = instrStart; body.truncate(codeMark); break;
					}
					if (L === 1) {
						body.metaAddr();
						body.i32Const(STATE_OFF.XMM);
						body.op(WASM.I32_ADD);
						body.i32Const(0);
						body.i32Const(256);
						body.op(WASM.MISC_PREFIX);
						body.op(WASM.MEMORY_FILL);
						body.op(0x00);
						usesXmm = true;
					}
					body.metaAddr();
					body.loadMem(WASM.I32_LOAD, 0x02, STATE_OFF.YMM_SYNCED);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					body.metaAddr();
					body.i32Const(STATE_OFF.YMM_HI);
					body.op(WASM.I32_ADD);
					body.i32Const(0);
					body.i32Const(256);
					body.op(WASM.MISC_PREFIX);
					body.op(WASM.MEMORY_FILL);
					body.op(0x00);
					body.op(WASM.ELSE);
					body.metaAddr();
					body.i32Const(0xFFFF);
					body.storeMem(WASM.I32_STORE, 0x02, STATE_OFF.YMM_ZERO_MASK);
					body.op(WASM.END);
					usesAvx = true;
					instrCount++;
					continue;
				}

				const vexPfx: X64Prefixes = {
					rex: 0,
					hasRex: false,
					rexW: W !== 0,
					rexR: R !== 0,
					rexX: X !== 0,
					rexB: Bx !== 0,
					op16: false,
					seg: p.seg,
					rep: 0,
					lock: false,
				};

				// Map 1 (0F) instructions
				if (map === 1) {
					// VMOVD / VMOVQ xmm, r/m32|64 (66 0F 6E) & r/m32|64, xmm (66 0F 7E)
					if (L === 0 && (vexOp === 0x6E || vexOp === 0x7E) && pp === 1 && vv === 0) {
						const m = decodeModRm(vexPfx);
						if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						const sz: 4 | 8 = vexPfx.rexW ? 8 : 4;
						const xmmOff = STATE_OFF.XMM + m.reg * 16;
						if (vexOp === 0x6E) {
							emitLoadRm(m, sz, vexPfx, nextRip, instrRip);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(xmmOff, LOC.TMP_A);
							body.storeStateI64Const(xmmOff + 8, 0n);
							emitZeroYmmHi(m.reg);
						} else {
							body.loadStateI64(xmmOff);
							if (sz === 4) {
								body.i64Const(0xFFFFFFFFn);
								body.op(WASM.I64_AND);
							}
							body.localSet(LOC.TMP_RES);
							emitStoreRm(m, sz, vexPfx, LOC.TMP_RES, instrRip, false, nextRip);
						}
						usesXmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}

					// VMOVQ xmm, xmm/m64 (F3 0F 7E) & VMOVQ xmm/m64, xmm (66 0F D6)
					if (L === 0 && ((vexOp === 0x7E && pp === 2) || (vexOp === 0xD6 && pp === 1)) && vv === 0) {
						const m = decodeModRm(vexPfx);
						if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						if (vexOp === 0x7E) {
							if (!m.isMem) {
								body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
							} else {
								body.emitEffAddr(m, nextRip, vexPfx.seg);
								body.localGet(LOC.TMP_ADDR);
								body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
							}
							body.localSet(LOC.TMP_A);
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							body.storeStateI64(dstOff, LOC.TMP_A);
							body.storeStateI64Const(dstOff + 8, 0n);
							emitZeroYmmHi(m.reg);
						} else {
							body.loadStateI64(STATE_OFF.XMM + m.reg * 16);
							body.localSet(LOC.TMP_A);
							if (!m.isMem) {
								const rmOff = STATE_OFF.XMM + m.rm * 16;
								body.storeStateI64(rmOff, LOC.TMP_A);
								body.storeStateI64Const(rmOff + 8, 0n);
								emitZeroYmmHi(m.rm);
							} else {
								body.emitEffAddr(m, nextRip, vexPfx.seg);
								body.localGet(LOC.TMP_ADDR);
								body.localGet(LOC.TMP_A);
								body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
							}
						}
						usesXmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}

					// VMOVSS / VMOVSD (0x10/0x11, pp=2|3, L=0)
					if (L === 0 && (vexOp === 0x10 || vexOp === 0x11) && (pp === 2 || pp === 3)) {
						const m = decodeModRm(vexPfx);
						if (!m || (m.isMem && vv !== 0)) { cursor = instrStart; body.truncate(codeMark); break; }
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						const isSd = pp === 3;
						const sz: 4 | 8 = isSd ? 8 : 4;
						if (m.isMem) {
							body.emitEffAddr(m, nextRip, vexPfx.seg);
							if (vexOp === 0x10) {
								body.localGet(LOC.TMP_ADDR);
								body.emitMemLoad(sz, this.inlineMem, isUser, instrRip);
								body.localSet(LOC.TMP_A);
								const dstOff = STATE_OFF.XMM + m.reg * 16;
								body.storeStateI64(dstOff, LOC.TMP_A);
								body.storeStateI64Const(dstOff + 8, 0n);
								emitZeroYmmHi(m.reg);
							} else {
								body.loadStateI64(STATE_OFF.XMM + m.reg * 16);
								if (!isSd) { body.i64Const(0xFFFFFFFFn); body.op(WASM.I64_AND); }
								body.localSet(LOC.TMP_A);
								body.localGet(LOC.TMP_ADDR);
								body.localGet(LOC.TMP_A);
								body.emitMemStore(sz, this.inlineMem, isUser, instrRip, nextRip);
							}
						} else {
							const srcReg = vexOp === 0x11 ? m.reg : m.rm;
							const dstReg = vexOp === 0x11 ? m.rm : m.reg;
							const dstOff = STATE_OFF.XMM + dstReg * 16;
							const vvOff = STATE_OFF.XMM + vv * 16;
							body.loadStateI64(vvOff + 8);
							body.localSet(LOC.TMP_B);
							body.loadStateI64(STATE_OFF.XMM + srcReg * 16);
							if (!isSd) {
								body.i64Const(0xFFFFFFFFn);
								body.op(WASM.I64_AND);
								body.loadStateI64(vvOff);
								body.i64Const(0xFFFFFFFF00000000n);
								body.op(WASM.I64_AND);
								body.op(WASM.I64_OR);
							}
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
							body.storeStateI64(dstOff + 8, LOC.TMP_B);
							emitZeroYmmHi(dstReg);
						}
						usesXmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}

					if (HAS_WASM_SIMD) {
						// VPMOVMSKB r32/r64, xmm/ymm (66 0F D7, L=0|1)
						if (vexOp === 0xD7 && pp === 1 && vv === 0) {
							const m = decodeModRm(vexPfx);
							if (!m || m.isMem) { cursor = instrStart; body.truncate(codeMark); break; }
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + m.rm * 16);
							body.simdOp(SIMD.I8X16_BITMASK);
							if (L === 1) {
								body.metaAddr();
								body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.YMM_HI + m.rm * 16);
								body.simdOp(SIMD.I8X16_BITMASK);
								body.i32Const(16);
								body.op(WASM.I32_SHL);
								body.op(WASM.I32_OR);
								usesYmm = true;
							}
							body.op(WASM.I64_EXTEND_I32_U);
							body.regSet(m.reg);
							usesXmm = true;
							usesAvx = true;
							instrCount++;
							continue;
						}

						// 128-bit & 256-bit VEX loads/stores/moves:
						// VMOVUPS/VMOVUPD (0x10/0x11, pp=0|1), VMOVAPS/VMOVAPD (0x28/0x29, pp=0|1),
						// VMOVDQA (0x6F/0x7F, pp=1), VMOVDQU (0x6F/0x7F, pp=2),
						// VMOVNTPS/PD (0x2B, pp=0|1), VMOVNTDQ (0xE7, pp=1)
						const isVexVecLoad =
							((vexOp === 0x10 || vexOp === 0x28) && pp <= 1) ||
							(vexOp === 0x6F && (pp === 1 || pp === 2));
						const isVexVecStore =
							((vexOp === 0x11 || vexOp === 0x29 || vexOp === 0x2B) && pp <= 1) ||
							(vexOp === 0x7F && (pp === 1 || pp === 2)) ||
							(vexOp === 0xE7 && pp === 1);
						if ((isVexVecLoad || isVexVecStore) && vv === 0) {
							const m = decodeModRm(vexPfx);
							if (!m || ((vexOp === 0x2B || vexOp === 0xE7) && !m.isMem)) {
								cursor = instrStart; body.truncate(codeMark); break;
							}
							const nextRip = (startRip + BigInt(cursor)) & MASK64;
							const aligned = vexOp === 0x28 || vexOp === 0x29 || vexOp === 0x2B || vexOp === 0xE7 || ((vexOp === 0x6F || vexOp === 0x7F) && pp === 1);
							if (L === 0) {
								if (isVexVecLoad) {
									body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, aligned);
									body.localSet(LOC.TMP_V128_A);
									body.metaAddr();
									body.localGet(LOC.TMP_V128_A);
									body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
									emitZeroYmmHi(m.reg);
								} else if (!m.isMem) {
									if (m.rm !== m.reg) {
										body.metaAddr();
										body.metaAddr();
										body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + m.reg * 16);
										body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.rm * 16);
									}
									emitZeroYmmHi(m.rm);
								} else {
									body.emitEffAddr(m, nextRip, vexPfx.seg);
									if (aligned) body.emitBailMisaligned16(instrRip, instrCount);
									body.emitStoreV128FromXmm(m.reg, this.inlineMem, isUser, instrRip, nextRip);
								}
							} else {
								if (isVexVecLoad) {
									if (m.isMem) {
										body.emitEffAddr(m, nextRip, vexPfx.seg);
										if (aligned) body.emitBailMisaligned(0x1Fn, instrRip, instrCount);
									}
									body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false, true, STATE_OFF.XMM, false);
									body.localSet(LOC.TMP_V128_A);
									body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false, true, STATE_OFF.YMM_HI, true);
									body.localSet(LOC.TMP_V128_B);
									body.metaAddr();
									body.localGet(LOC.TMP_V128_A);
									body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
									body.metaAddr();
									body.localGet(LOC.TMP_V128_B);
									body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.YMM_HI + m.reg * 16);
								} else if (!m.isMem) {
									if (m.rm !== m.reg) {
										body.metaAddr();
										body.metaAddr();
										body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + m.reg * 16);
										body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.rm * 16);
										body.metaAddr();
										body.metaAddr();
										body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.YMM_HI + m.reg * 16);
										body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.YMM_HI + m.rm * 16);
									}
								} else {
									body.emitEffAddr(m, nextRip, vexPfx.seg);
									if (aligned) body.emitBailMisaligned(0x1Fn, instrRip, instrCount);
									body.emitStoreV128FromXmm(m.reg, this.inlineMem, isUser, instrRip, instrRip, STATE_OFF.XMM, false);
									body.emitStoreV128FromXmm(m.reg, this.inlineMem, isUser, instrRip, nextRip, STATE_OFF.YMM_HI, true);
								}
								usesYmm = true;
							}
							usesXmm = true;
							usesAvx = true;
							instrCount++;
							continue;
						}

						// VEX shuffle imm8: VPSHUFD (66 0F 70), VPSHUFLW (F2 0F 70), VPSHUFHW (F3 0F 70),
						// VSHUFPS (0F C6), VSHUFPD (66 0F C6)
						if ((vexOp === 0x70 && pp >= 1) || (vexOp === 0xC6 && pp <= 1)) {
							const isOneSrc = vexOp === 0x70;
							if (isOneSrc && vv !== 0) { cursor = instrStart; body.truncate(codeMark); break; }
							const m = decodeModRm(vexPfx);
							if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
							const imm = readU8();
							const nextRip = (startRip + BigInt(cursor)) & MASK64;
							const kind = vexOp === 0x70
								? (pp === 1 ? 'd' : pp === 2 ? 'hw' : 'lw')
								: (pp === 0 ? 'ps' : 'pd');
							const lanes = computeShuffle128Lanes(kind, imm);
							const emitLane = (baseOff: number, memAdd16: boolean, outLoc: number): void => {
								if (isOneSrc) {
									body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false, true, baseOff, memAdd16);
									body.localTee(outLoc);
									body.localGet(outLoc);
								} else {
									body.metaAddr();
									body.simdMem(SIMD.V128_LOAD, 0x00, baseOff + vv * 16);
									body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false, true, baseOff, memAdd16);
								}
								body.simdOp(SIMD.I8X16_SHUFFLE);
								for (let i = 0; i < 16; i++) body.op(lanes[i]);
								body.localSet(outLoc);
							};
							if (m.isMem) body.emitEffAddr(m, nextRip, vexPfx.seg);
							emitLane(STATE_OFF.XMM, false, LOC.TMP_V128_A);
							if (L === 1) {
								emitLane(STATE_OFF.YMM_HI, true, LOC.TMP_V128_B);
								body.metaAddr();
								body.localGet(LOC.TMP_V128_B);
								body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.YMM_HI + m.reg * 16);
								usesYmm = true;
							} else {
								emitZeroYmmHi(m.reg);
							}
							body.metaAddr();
							body.localGet(LOC.TMP_V128_A);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
							usesXmm = true;
							usesAvx = true;
							instrCount++;
							continue;
						}

						// 3-operand 128-bit & 256-bit VEX bitwise / integer / unpack ops:
						let vexSimdOp = -1;
						let vexShuffle: readonly number[] | undefined;
						if (pp === 1) {
							if (vexOp in SSE_INT_BIN_OPS) vexSimdOp = SSE_INT_BIN_OPS[vexOp];
							else if (vexOp in UNPACK_LANES_BY_OP) {
								vexSimdOp = SIMD.I8X16_SHUFFLE;
								vexShuffle = UNPACK_LANES_BY_OP[vexOp];
							}
						}
						if (vexSimdOp < 0 && pp <= 1) {
							if (vexOp === 0x54) vexSimdOp = SIMD.V128_AND;
							else if (vexOp === 0x55) vexSimdOp = SIMD.V128_ANDNOT;
							else if (vexOp === 0x56) vexSimdOp = SIMD.V128_OR;
							else if (vexOp === 0x57) vexSimdOp = SIMD.V128_XOR;
							else if (vexOp === 0x14 || vexOp === 0x15) {
								vexSimdOp = SIMD.I8X16_SHUFFLE;
								vexShuffle = computeUnpackLanes(pp === 1 ? 8 : 4, vexOp === 0x15);
							}
						}
						if (vexSimdOp >= 0) {
							const m = decodeModRm(vexPfx);
							if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
							const nextRip = (startRip + BigInt(cursor)) & MASK64;
							const isXor = vexSimdOp === SIMD.V128_XOR;
							const isAndNot = vexSimdOp === SIMD.V128_ANDNOT;
							if (isXor && !m.isMem && vv === m.rm) {
								const dstOff = STATE_OFF.XMM + m.reg * 16;
								body.storeStateI64Const(dstOff, 0n);
								body.storeStateI64Const(dstOff + 8, 0n);
								if (L === 1) {
									const hiOff = STATE_OFF.YMM_HI + m.reg * 16;
									body.storeStateI64Const(hiOff, 0n);
									body.storeStateI64Const(hiOff + 8, 0n);
									usesYmm = true;
								} else {
									emitZeroYmmHi(m.reg);
								}
							} else {
								if (m.isMem) body.emitEffAddr(m, nextRip, vexPfx.seg);
								const emitBinLane = (baseOff: number, memAdd16: boolean, outLoc: number): void => {
									if (isAndNot) {
										body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false, true, baseOff, memAdd16);
										body.metaAddr();
										body.simdMem(SIMD.V128_LOAD, 0x00, baseOff + vv * 16);
									} else {
										body.metaAddr();
										body.simdMem(SIMD.V128_LOAD, 0x00, baseOff + vv * 16);
										body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false, true, baseOff, memAdd16);
									}
									body.simdOp(vexSimdOp);
									if (vexShuffle) {
										for (let i = 0; i < 16; i++) body.op(vexShuffle[i]);
									}
									body.localSet(outLoc);
								};
								emitBinLane(STATE_OFF.XMM, false, LOC.TMP_V128_A);
								if (L === 1) {
									emitBinLane(STATE_OFF.YMM_HI, true, LOC.TMP_V128_B);
									body.metaAddr();
									body.localGet(LOC.TMP_V128_B);
									body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.YMM_HI + m.reg * 16);
									usesYmm = true;
								} else {
									emitZeroYmmHi(m.reg);
								}
								body.metaAddr();
								body.localGet(LOC.TMP_V128_A);
								body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
							}
							usesXmm = true;
							usesAvx = true;
							instrCount++;
							continue;
						}
					}
				}

				// Map 2 (0F 38) VEX instructions: VPSHUFB (00), VBROADCAST* / VPBROADCAST* (18/19/1A/58/59/5A/78/79)
				if (map === 2 && HAS_WASM_SIMD && pp === 1) {
					if (vexOp === 0x00) {
						const m = decodeModRm(vexPfx);
						if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						if (m.isMem) body.emitEffAddr(m, nextRip, vexPfx.seg);
						const emitPshufbLane = (baseOff: number, memAdd16: boolean, outLoc: number): void => {
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, baseOff + vv * 16);
							body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false, true, baseOff, memAdd16);
							body.i32Const(0x8F);
							body.simdOp(SIMD.I8X16_SPLAT);
							body.simdOp(SIMD.V128_AND);
							body.simdOp(SIMD.I8X16_SWIZZLE);
							body.localSet(outLoc);
						};
						emitPshufbLane(STATE_OFF.XMM, false, LOC.TMP_V128_A);
						if (L === 1) {
							emitPshufbLane(STATE_OFF.YMM_HI, true, LOC.TMP_V128_B);
							body.metaAddr();
							body.localGet(LOC.TMP_V128_B);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.YMM_HI + m.reg * 16);
							usesYmm = true;
						} else {
							emitZeroYmmHi(m.reg);
						}
						body.metaAddr();
						body.localGet(LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
						usesXmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}

					// VBROADCASTSS (18), VBROADCASTSD (19), VBROADCASTF128 (1A), VPBROADCASTD (58), VPBROADCASTQ (59),
					// VBROADCASTI128 (5A), VPBROADCASTB (78), VPBROADCASTW (79)
					if (
						vv === 0 &&
						(vexOp === 0x18 || vexOp === 0x19 || vexOp === 0x1A || vexOp === 0x58 || vexOp === 0x59 || vexOp === 0x5A || vexOp === 0x78 || vexOp === 0x79)
					) {
						const hasW0Rule = vexOp === 0x18 || vexOp === 0x19 || vexOp === 0x1A || vexOp === 0x5A;
						const needL1 = vexOp === 0x19 || vexOp === 0x1A || vexOp === 0x5A;
						const needMem = vexOp === 0x18 || vexOp === 0x19 || vexOp === 0x1A || vexOp === 0x5A;
						if ((hasW0Rule && W !== 0) || (needL1 && L !== 1)) {
							cursor = instrStart; body.truncate(codeMark); break;
						}
						const m = decodeModRm(vexPfx);
						if (!m || (needMem && !m.isMem)) { cursor = instrStart; body.truncate(codeMark); break; }
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						if (vexOp === 0x1A || vexOp === 0x5A) {
							body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false);
							body.localSet(LOC.TMP_V128_A);
							body.metaAddr();
							body.localGet(LOC.TMP_V128_A);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
							body.metaAddr();
							body.localGet(LOC.TMP_V128_A);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.YMM_HI + m.reg * 16);
							usesYmm = true;
						} else {
							const bSize: 1 | 2 | 4 | 8 =
								vexOp === 0x78 ? 1 : vexOp === 0x79 ? 2 : (vexOp === 0x18 || vexOp === 0x58) ? 4 : 8;
							if (m.isMem) {
								body.emitEffAddr(m, nextRip, vexPfx.seg);
								body.localGet(LOC.TMP_ADDR);
								body.emitMemLoad(bSize, this.inlineMem, isUser, instrRip);
							} else {
								body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
							}
							if (bSize === 8) {
								body.simdOp(SIMD.I64X2_SPLAT);
							} else {
								body.op(WASM.I32_WRAP_I64);
								body.simdOp(bSize === 1 ? SIMD.I8X16_SPLAT : bSize === 2 ? SIMD.I16X8_SPLAT : SIMD.I32X4_SPLAT);
							}
							body.localSet(LOC.TMP_V128_A);
							body.metaAddr();
							body.localGet(LOC.TMP_V128_A);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
							if (L === 1) {
								body.metaAddr();
								body.localGet(LOC.TMP_V128_A);
								body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.YMM_HI + m.reg * 16);
								usesYmm = true;
							} else {
								emitZeroYmmHi(m.reg);
							}
						}
						usesXmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}
					// VAESENC (DC), VAESENCLAST (DD), VAESDEC (DE), VAESDECLAST (DF), VAESIMC (DB) (VEX.128.66.0F38)
					if (vexOp >= 0xDB && vexOp <= 0xDF && L === 0) {
						const isImc = vexOp === 0xDB;
						if (isImc && vv !== 0) { cursor = instrStart; body.truncate(codeMark); break; }
						const m = decodeModRm(vexPfx);
						if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false);
						body.localSet(LOC.TMP_V128_B);
						if (!isImc) {
							body.metaAddr();
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + vv * 16);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.AES_SCRATCH);
						}
						body.metaAddr();
						body.localGet(LOC.TMP_V128_B);
						body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.AES_SCRATCH + 16);
						body.i32Const(vexOp === 0xDB ? 4 : vexOp - 0xDC);
						body.i32Const(0);
						body.call(IMP.AUX);
						body.op(WASM.DROP);
						body.metaAddr();
						body.metaAddr();
						body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.AES_SCRATCH);
						body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
						emitZeroYmmHi(m.reg);
						usesXmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}
				}

				// Map 3 (0F 3A) VEX instructions: VINSERTF128/I128 (18/38), VEXTRACTF128/I128 (19/39), VAESKEYGENASSIST (DF)
				if (map === 3 && HAS_WASM_SIMD && pp === 1) {
					if (vexOp === 0xDF && L === 0 && vv === 0) {
						const m = decodeModRm(vexPfx);
						if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
						const imm = readU8();
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false);
						body.localSet(LOC.TMP_V128_B);
						body.metaAddr();
						body.localGet(LOC.TMP_V128_B);
						body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.AES_SCRATCH + 16);
						body.i32Const(5);
						body.i32Const(imm);
						body.call(IMP.AUX);
						body.op(WASM.DROP);
						body.metaAddr();
						body.metaAddr();
						body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.AES_SCRATCH);
						body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
						emitZeroYmmHi(m.reg);
						usesXmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}
				}
				if (map === 3 && HAS_WASM_SIMD && pp === 1 && L === 1 && W === 0) {
					if (vexOp === 0x18 || vexOp === 0x38) {
						const m = decodeModRm(vexPfx);
						if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
						const imm = readU8() & 1;
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						body.emitLoadV128(m, vexPfx, nextRip, this.inlineMem, isUser, instrRip, instrCount, false);
						body.localSet(LOC.TMP_V128_B);
						body.metaAddr();
						body.simdMem(SIMD.V128_LOAD, 0x00, (imm === 0 ? STATE_OFF.YMM_HI : STATE_OFF.XMM) + vv * 16);
						body.localSet(LOC.TMP_V128_A);
						body.metaAddr();
						body.localGet(imm === 0 ? LOC.TMP_V128_B : LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
						body.metaAddr();
						body.localGet(imm === 0 ? LOC.TMP_V128_A : LOC.TMP_V128_B);
						body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.YMM_HI + m.reg * 16);
						usesXmm = true;
						usesYmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}
					if ((vexOp === 0x19 || vexOp === 0x39) && vv === 0) {
						const m = decodeModRm(vexPfx);
						if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
						const imm = readU8() & 1;
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						const srcOff = (imm === 0 ? STATE_OFF.XMM : STATE_OFF.YMM_HI) + m.reg * 16;
						if (!m.isMem) {
							body.metaAddr();
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, srcOff);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.rm * 16);
							emitZeroYmmHi(m.rm);
						} else {
							body.emitEffAddr(m, nextRip, vexPfx.seg);
							body.emitStoreV128FromXmm(m.reg, this.inlineMem, isUser, instrRip, nextRip, imm === 0 ? STATE_OFF.XMM : STATE_OFF.YMM_HI, false);
						}
						usesXmm = true;
						usesYmm = true;
						usesAvx = true;
						instrCount++;
						continue;
					}
				}

				cursor = instrStart; body.truncate(codeMark); break;
			}

			// Two-byte 0x0F opcodes
			if (op === 0x0F) {
				if (cursor >= maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
				const op2 = readU8();
				const lockAllowed0F =
					op2 === 0xAB || op2 === 0xB3 || op2 === 0xBB || op2 === 0xBA ||
					op2 === 0xB0 || op2 === 0xB1 || op2 === 0xC0 || op2 === 0xC1 ||
					op2 === 0xC7;
				if (p.lock && !lockAllowed0F) { cursor = instrStart; body.truncate(codeMark); break; }

				// Group 6: VERR / VERW (0F 00 /4, /5)
				if (op2 === 0x00 && !p.op16 && !p.rep) {
					const m = decodeModRm(p);
					const sub = m ? (m.reg & 7) : -1;
					if (!m || (sub !== 4 && sub !== 5)) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					emitLoadRm(m, 2, p, nextRip, instrRip);
					body.op(WASM.I32_WRAP_I64);
					body.i32Const(sub === 5 ? 0x10000 : 0);
					body.op(WASM.I32_OR);
					body.localSet(LOC.TMP_I32);
					body.i32Const(7);
					body.localGet(LOC.TMP_I32);
					body.call(IMP.AUX);
					body.localSet(LOC.TMP_I32);
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(~F_ZF));
					body.op(WASM.I64_AND);
					body.i64Const(BigInt(F_ZF));
					body.i64Const(0n);
					body.localGet(LOC.TMP_I32);
					body.op(WASM.SELECT);
					body.op(WASM.I64_OR);
					body.localSet(LOC.RFLAGS);
					instrCount++;
					continue;
				}

				// Group 7: SWAPGS (0F 01 F8, CPL=0) & RDTSCP (0F 01 F9)
				if (op2 === 0x01 && !p.op16 && !p.rep) {
					if (cursor >= maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					const modrm = codeBuf[cursor];
					if (modrm === 0xF8 && !isUser) {
						cursor++;
						body.localGet(LOC.GS_BASE);
						body.localSet(LOC.TMP_A);
						body.loadStateI64(STATE_OFF.KERNEL_GS_BASE);
						body.localSet(LOC.GS_BASE);
						body.storeStateI64(STATE_OFF.KERNEL_GS_BASE, LOC.TMP_A);
						body.storeStateI64(STATE_OFF.GS_BASE, LOC.GS_BASE);
						instrCount++;
						continue;
					}
					if (modrm === 0xF9) {
						cursor++;
						body.loadStateI64(STATE_OFF.TSC);
						body.localGet(LOC.PREV_EXEC);
						body.localGet(LOC.ITERS);
						body.op(WASM.I32_ADD);
						if (instrCount > 0) {
							body.i32Const(instrCount);
							body.op(WASM.I32_ADD);
						}
						body.op(WASM.I64_EXTEND_I32_U);
						body.op(WASM.I64_ADD);
						body.localTee(LOC.TMP_A);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.regSet(0); // RAX = lo32
						body.localGet(LOC.TMP_A);
						body.i64Const(32n);
						body.op(WASM.I64_SHR_U);
						body.regSet(2); // RDX = hi32
						body.loadStateI64(STATE_OFF.TSC_AUX);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.regSet(1); // RCX = tscAux & 0xFFFFFFFF
						instrCount++;
						continue;
					}
					cursor = instrStart; body.truncate(codeMark); break;
				}

				// RDTSC (0F 31) & RDMSR (0F 32, CPL=0)
				if (op2 === 0x31 && !p.rep) {
					body.loadStateI64(STATE_OFF.TSC);
					body.localGet(LOC.PREV_EXEC);
					body.localGet(LOC.ITERS);
					body.op(WASM.I32_ADD);
					if (instrCount > 0) {
						body.i32Const(instrCount);
						body.op(WASM.I32_ADD);
					}
					body.op(WASM.I64_EXTEND_I32_U);
					body.op(WASM.I64_ADD);
					body.localTee(LOC.TMP_A);
					body.i64Const(0xFFFFFFFFn);
					body.op(WASM.I64_AND);
					body.regSet(0); // RAX = lo32
					body.localGet(LOC.TMP_A);
					body.i64Const(32n);
					body.op(WASM.I64_SHR_U);
					body.regSet(2); // RDX = hi32
					instrCount++;
					continue;
				}
				if (op2 === 0x32 && !isUser && !p.rep) {
					body.i32Const(9);
					body.regGet(1); // ECX
					body.op(WASM.I32_WRAP_I64);
					body.call(IMP.AUX);
					body.op(WASM.DROP);
					body.loadStateI64(STATE_OFF.MEM_VAL);
					body.localTee(LOC.TMP_A);
					body.i64Const(0xFFFFFFFFn);
					body.op(WASM.I64_AND);
					body.regSet(0); // RAX = lo32
					body.localGet(LOC.TMP_A);
					body.i64Const(32n);
					body.op(WASM.I64_SHR_U);
					body.regSet(2); // RDX = hi32
					instrCount++;
					continue;
				}

				// Group 9: CMPXCHG8B/16B (0F C7 /1), RDRAND (/6), RDSEED (/7), RDPID (F3 0F C7 /7)
				if (op2 === 0xC7) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const sub = m.reg & 7;
					if (!m.isMem) {
						if (sub === 7 && p.rep === 0xF3) {
							body.loadStateI64(STATE_OFF.TSC_AUX);
							body.i64Const(0xFFFFFFFFn);
							body.op(WASM.I64_AND);
							body.regSet(m.rm);
							instrCount++;
							continue;
						}
						if ((sub === 6 || sub === 7) && (p.rep === 0 || (sub === 6 && p.rep === 0xF3))) {
							const sz = opSize(p);
							body.i32Const(6);
							body.i32Const(0);
							body.call(IMP.AUX);
							body.op(WASM.DROP);
							body.loadStateI64(STATE_OFF.MEM_VAL);
							body.localSet(LOC.TMP_RES);
							body.emitWriteRegFromLocal(m.rm, sz, p.hasRex, LOC.TMP_RES);
							body.localGet(LOC.RFLAGS);
							body.i64Const(BigInt(~F_ARITH_MASK));
							body.op(WASM.I64_AND);
							body.i64Const(BigInt(F_CF));
							body.op(WASM.I64_OR);
							body.localSet(LOC.RFLAGS);
							instrCount++;
							continue;
						}
						cursor = instrStart; body.truncate(codeMark); break;
					}
					if (p.rep !== 0 || sub !== 1) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					body.emitEffAddr(m, nextRip, p.seg);
					if (p.rexW) {
						// CMPXCHG16B requires 16-byte alignment; bail cleanly at instrRip if unaligned so interpreter raises #GP(0).
						body.localGet(LOC.TMP_ADDR);
						body.i64Const(0xFn);
						body.op(WASM.I64_AND);
						body.i64Const(0n);
						body.op(WASM.I64_NE);
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.emitSpillState(instrRip);
						body.localGet(LOC.PREV_EXEC);
						body.localGet(LOC.ITERS);
						body.op(WASM.I32_ADD);
						if (instrCount > 0) {
							body.i32Const(instrCount);
							body.op(WASM.I32_ADD);
						}
						body.op(WASM.RETURN);
						body.op(WASM.END);

						body.localGet(LOC.TMP_ADDR);
						body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_A); // memLo
						body.localGet(LOC.TMP_ADDR);
						body.i64Const(8n);
						body.op(WASM.I64_ADD);
						body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_B); // memHi

						body.regGet(0); // RAX
						body.localGet(LOC.TMP_A);
						body.op(WASM.I64_EQ);
						body.regGet(2); // RDX
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_EQ);
						body.op(WASM.I32_AND);
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						// Match: store RBX:RCX (fault-safe before updating ZF)
						body.localGet(LOC.TMP_ADDR);
						body.regGet(3); // RBX
						body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
						body.localGet(LOC.TMP_ADDR);
						body.i64Const(8n);
						body.op(WASM.I64_ADD);
						body.regGet(1); // RCX
						body.emitMemStore(8, this.inlineMem, isUser, instrRip, nextRip);
						body.localGet(LOC.RFLAGS);
						body.i64Const(BigInt(F_ZF));
						body.op(WASM.I64_OR);
						body.localSet(LOC.RFLAGS);
						body.op(WASM.ELSE);
						body.localGet(LOC.TMP_A);
						body.regSet(0); // RAX = memLo
						body.localGet(LOC.TMP_B);
						body.regSet(2); // RDX = memHi
						body.localGet(LOC.RFLAGS);
						body.i64Const(BigInt(~F_ZF));
						body.op(WASM.I64_AND);
						body.localSet(LOC.RFLAGS);
						body.op(WASM.END);
					} else {
						// CMPXCHG8B m64
						body.localGet(LOC.TMP_ADDR);
						body.emitMemLoad(4, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_A); // memLo
						body.localGet(LOC.TMP_ADDR);
						body.i64Const(4n);
						body.op(WASM.I64_ADD);
						body.emitMemLoad(4, this.inlineMem, isUser, instrRip);
						body.localSet(LOC.TMP_B); // memHi

						body.regGet(0);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.localGet(LOC.TMP_A);
						body.op(WASM.I64_EQ);
						body.regGet(2);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.localGet(LOC.TMP_B);
						body.op(WASM.I64_EQ);
						body.op(WASM.I32_AND);
						body.code.push(WASM.IF, WASM.BLOCK_VOID);
						body.localGet(LOC.TMP_ADDR);
						body.regGet(3); // EBX
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.emitMemStore(4, this.inlineMem, isUser, instrRip, nextRip);
						body.localGet(LOC.TMP_ADDR);
						body.i64Const(4n);
						body.op(WASM.I64_ADD);
						body.regGet(1); // ECX
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.emitMemStore(4, this.inlineMem, isUser, instrRip, nextRip);
						body.localGet(LOC.RFLAGS);
						body.i64Const(BigInt(F_ZF));
						body.op(WASM.I64_OR);
						body.localSet(LOC.RFLAGS);
						body.op(WASM.ELSE);
						body.localGet(LOC.TMP_A);
						body.regSet(0); // RAX = zero-ext memLo
						body.localGet(LOC.TMP_B);
						body.regSet(2); // RDX = zero-ext memHi
						body.localGet(LOC.RFLAGS);
						body.i64Const(BigInt(~F_ZF));
						body.op(WASM.I64_AND);
						body.localSet(LOC.RFLAGS);
						body.op(WASM.END);
					}
					instrCount++;
					continue;
				}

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

				// MOV r64, CR0/2/3/4/8 (0F 20 /r) & MOV CR2/3/4/8, r64 (0F 22 /r) (CPL=0)
				if ((op2 === 0x20 || op2 === 0x22) && !isUser && !p.rep) {
					const m = decodeModRm(p);
					const cr = m ? (m.reg & 15) : -1;
					const validRead = cr === 0 || cr === 2 || cr === 3 || cr === 4 || cr === 8;
					const validWrite = cr === 2 || cr === 3 || cr === 4 || cr === 8;
					if (!m || m.isMem || !(op2 === 0x20 ? validRead : validWrite)) {
						cursor = instrStart; body.truncate(codeMark); break;
					}
					if (op2 === 0x20) {
						const off =
							cr === 0 ? STATE_OFF.CR0 :
							cr === 2 ? STATE_OFF.CR2 :
							cr === 3 ? STATE_OFF.CR3 :
							cr === 4 ? STATE_OFF.CR4 : STATE_OFF.CR8;
						body.loadStateI64(off);
						body.regSet(m.rm);
					} else if (cr === 8) {
						body.regGet(m.rm);
						body.i64Const(0xFn);
						body.op(WASM.I64_AND);
						body.localSet(LOC.TMP_RES);
						body.storeStateI64(STATE_OFF.CR8, LOC.TMP_RES);
					} else if (cr === 2) {
						body.regGet(m.rm);
						body.localSet(LOC.TMP_RES);
						body.storeStateI64(STATE_OFF.CR2, LOC.TMP_RES);
					} else {
						// CR3 or CR4 write updates MMU and flushes TLB; terminate block cleanly at nextRip.
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						body.regGet(m.rm);
						body.localSet(LOC.TMP_RES);
						body.storeStateI64(STATE_OFF.MEM_VAL, LOC.TMP_RES);
						body.i32Const(8);
						body.i32Const(cr);
						body.call(IMP.AUX);
						body.op(WASM.DROP);
						blockTargetRip = nextRip;
						body.i64Const(nextRip);
						body.localSet(LOC.NEXT_RIP);
						instrCount++;
						terminated = true;
						break;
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

				// MOVSS xmm, xmm/m32 (F3 0F 10 /r) & MOVSS xmm/m32, xmm (F3 0F 11 /r)
				if ((op2 === 0x10 || op2 === 0x11) && p.rep === 0xF3 && !p.op16) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					if (op2 === 0x10) {
						if (!m.isMem) {
							// Reg-reg: replace low 32 bits of dst, preserve bits 32..127.
							body.loadStateI64(dstOff);
							body.i64Const(0xFFFFFFFF00000000n);
							body.op(WASM.I64_AND);
							body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
							body.i64Const(0xFFFFFFFFn);
							body.op(WASM.I64_AND);
							body.op(WASM.I64_OR);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(4, this.inlineMem, isUser, instrRip);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
							body.storeStateI64Const(dstOff + 8, 0n);
						}
					} else {
						body.loadStateI64(dstOff);
						body.i64Const(0xFFFFFFFFn);
						body.op(WASM.I64_AND);
						body.localSet(LOC.TMP_A);
						if (!m.isMem) {
							const rmOff = STATE_OFF.XMM + m.rm * 16;
							body.loadStateI64(rmOff);
							body.i64Const(0xFFFFFFFF00000000n);
							body.op(WASM.I64_AND);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_OR);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(rmOff, LOC.TMP_A);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.localGet(LOC.TMP_A);
							body.emitMemStore(4, this.inlineMem, isUser, instrRip, nextRip);
						}
					}
					usesXmm = true;
					instrCount++;
					continue;
				}

				// SSE 128-bit moves: MOVDQU (F3 0F 6F/7F), MOVDQA (66 0F 6F/7F), MOVNTDQ (66 0F E7),
				// MOVUPS/MOVUPD (0F 10/11, 66 0F 10/11), MOVAPS/MOVAPD (0F 28/29, 66 0F 28/29), MOVNTPS/MOVNTPD (0F 2B, 66 0F 2B)
				const isSse128Load =
					((op2 === 0x10 || op2 === 0x28) && p.rep === 0) ||
					(op2 === 0x6F && (p.rep === 0xF3 || (p.rep === 0 && p.op16)));
				const isSse128Store =
					((op2 === 0x11 || op2 === 0x29 || op2 === 0x2B) && p.rep === 0) ||
					(op2 === 0x7F && (p.rep === 0xF3 || (p.rep === 0 && p.op16))) ||
					(op2 === 0xE7 && p.rep === 0 && p.op16);
				if (isSse128Load || isSse128Store) {
					const m = decodeModRm(p);
					if (!m || ((op2 === 0xE7 || op2 === 0x2B) && !m.isMem)) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					const aligned = op2 === 0x28 || op2 === 0x29 || op2 === 0x2B || op2 === 0xE7 || ((op2 === 0x6F || op2 === 0x7F) && p.rep === 0);
					if (isSse128Load) {
						if (!m.isMem) {
							const srcOff = STATE_OFF.XMM + m.rm * 16;
							body.loadStateI64(srcOff);
							body.localSet(LOC.TMP_A);
							body.loadStateI64(srcOff + 8);
							body.localSet(LOC.TMP_B);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							if (aligned) body.emitBailMisaligned16(instrRip, instrCount);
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
							if (aligned) body.emitBailMisaligned16(instrRip, instrCount);
							body.localGet(LOC.TMP_ADDR);
							body.localGet(LOC.TMP_A);
							// Pass instrRip (not nextRip) for the first half of the 16-byte store so an
							// SMC_BAILOUT on a reused code page re-executes the instruction and never
							// skips the upper 8 bytes at [addr + 8].
							body.emitMemStore(8, this.inlineMem, isUser, instrRip, instrRip);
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

				// PREFETCHh / HINT_NOP / ENDBR64 (0F 18..1F, with or without F2/F3/66)
				if (op2 >= 0x18 && op2 <= 0x1F) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					instrCount++;
					continue;
				}

				// MOVQ xmm, xmm/m64 (F3 0F 7E) & MOVQ xmm/m64, xmm (66 0F D6)
				if ((op2 === 0x7E && p.rep === 0xF3 && !p.op16) || (op2 === 0xD6 && p.rep === 0 && p.op16)) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					if (op2 === 0x7E) {
						if (!m.isMem) {
							body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
						}
						body.localSet(LOC.TMP_A);
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						body.storeStateI64(dstOff, LOC.TMP_A);
						body.storeStateI64Const(dstOff + 8, 0n);
					} else {
						body.loadStateI64(STATE_OFF.XMM + m.reg * 16);
						body.localSet(LOC.TMP_A);
						if (!m.isMem) {
							const rmOff = STATE_OFF.XMM + m.rm * 16;
							body.storeStateI64(rmOff, LOC.TMP_A);
							body.storeStateI64Const(rmOff + 8, 0n);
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

				// LDDQU xmm, m128 (F2 0F F0 /r, !op16)
				if (op2 === 0xF0 && p.rep === 0xF2 && !p.op16) {
					const m = decodeModRm(p);
					if (!m || !m.isMem) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					body.emitEffAddr(m, nextRip, p.seg);
					body.localGet(LOC.TMP_ADDR);
					body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
					body.localSet(LOC.TMP_A);
					body.localGet(LOC.TMP_ADDR);
					body.i64Const(8n);
					body.op(WASM.I64_ADD);
					body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
					body.localSet(LOC.TMP_B);
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					body.storeStateI64(dstOff, LOC.TMP_A);
					body.storeStateI64(dstOff + 8, LOC.TMP_B);
					usesXmm = true;
					instrCount++;
					continue;
				}

				// Scalar FP arithmetic: ADDSS/SD (58), SUBSS/SD (5C), MULSS/SD (59), DIVSS/SD (5E),
				// SQRTSS/SD (51), MINSS/SD (5D), MAXSS/SD (5F), RCPSS (53)
				if (
					(p.rep === 0xF3 || p.rep === 0xF2) &&
					!p.op16 &&
					(op2 === 0x51 || op2 === 0x58 || op2 === 0x59 || op2 === 0x5C || op2 === 0x5D || op2 === 0x5E || op2 === 0x5F || (op2 === 0x53 && p.rep === 0xF3))
				) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const isF64 = p.rep === 0xF2;
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					if (op2 === 0x53) {
						// RCPSS: exact rcp32Bits(b) into low 32 bits of dst, preserving upper 96 bits.
						if (!m.isMem) {
							body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(4, this.inlineMem, isUser, instrRip);
						}
						body.op(WASM.I32_WRAP_I64);
						body.emitRcp32();
						body.op(WASM.I64_EXTEND_I32_U);
						body.localSet(LOC.TMP_A);
						body.loadStateI64(dstOff);
						body.i64Const(0xFFFFFFFF00000000n);
						body.op(WASM.I64_AND);
						body.localGet(LOC.TMP_A);
						body.op(WASM.I64_OR);
						body.localSet(LOC.TMP_A);
						body.storeStateI64(dstOff, LOC.TMP_A);
						usesXmm = true;
						instrCount++;
						continue;
					}
					body.emitBailIfMxcsrNonDefault(instrRip, instrCount);
					if (!m.isMem) {
						body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
					} else {
						body.emitEffAddr(m, nextRip, p.seg);
						body.localGet(LOC.TMP_ADDR);
						body.emitMemLoad(isF64 ? 8 : 4, this.inlineMem, isUser, instrRip);
					}
					if (isF64) {
						body.op(WASM.F64_REINTERPRET_I64);
						body.localSet(LOC.TMP_F64_B);
						body.emitBailIfNaNF(LOC.TMP_F64_B, true, instrRip, instrCount);
						if (op2 !== 0x51) {
							body.loadStateI64(dstOff);
							body.op(WASM.F64_REINTERPRET_I64);
							body.localSet(LOC.TMP_F64_A);
							body.emitBailIfNaNF(LOC.TMP_F64_A, true, instrRip, instrCount);
						}
						if (op2 === 0x51) {
							body.localGet(LOC.TMP_F64_B);
							body.op(WASM.F64_SQRT);
						} else if (op2 === 0x5D || op2 === 0x5F) {
							body.localGet(LOC.TMP_F64_A);
							body.localGet(LOC.TMP_F64_B);
							body.localGet(LOC.TMP_F64_A);
							body.localGet(LOC.TMP_F64_B);
							body.op(op2 === 0x5D ? WASM.F64_LT : WASM.F64_GT);
							body.op(WASM.SELECT);
						} else {
							body.localGet(LOC.TMP_F64_A);
							body.localGet(LOC.TMP_F64_B);
							body.op(op2 === 0x58 ? WASM.F64_ADD : op2 === 0x5C ? WASM.F64_SUB : op2 === 0x59 ? WASM.F64_MUL : WASM.F64_DIV);
						}
						body.localSet(LOC.TMP_F64_A);
						body.emitBailIfNaNF(LOC.TMP_F64_A, true, instrRip, instrCount);
						body.localGet(LOC.TMP_F64_A);
						body.op(WASM.I64_REINTERPRET_F64);
						body.localSet(LOC.TMP_A);
						body.storeStateI64(dstOff, LOC.TMP_A);
					} else {
						body.op(WASM.I32_WRAP_I64);
						body.op(WASM.F32_REINTERPRET_I32);
						body.localSet(LOC.TMP_F32_B);
						body.emitBailIfNaNF(LOC.TMP_F32_B, false, instrRip, instrCount);
						if (op2 !== 0x51) {
							body.loadStateI64(dstOff);
							body.op(WASM.I32_WRAP_I64);
							body.op(WASM.F32_REINTERPRET_I32);
							body.localSet(LOC.TMP_F32_A);
							body.emitBailIfNaNF(LOC.TMP_F32_A, false, instrRip, instrCount);
						}
						if (op2 === 0x51) {
							body.localGet(LOC.TMP_F32_B);
							body.op(WASM.F32_SQRT);
						} else if (op2 === 0x5D || op2 === 0x5F) {
							body.localGet(LOC.TMP_F32_A);
							body.localGet(LOC.TMP_F32_B);
							body.localGet(LOC.TMP_F32_A);
							body.localGet(LOC.TMP_F32_B);
							body.op(op2 === 0x5D ? WASM.F32_LT : WASM.F32_GT);
							body.op(WASM.SELECT);
						} else {
							body.localGet(LOC.TMP_F32_A);
							body.localGet(LOC.TMP_F32_B);
							body.op(op2 === 0x58 ? WASM.F32_ADD : op2 === 0x5C ? WASM.F32_SUB : op2 === 0x59 ? WASM.F32_MUL : WASM.F32_DIV);
						}
						body.localSet(LOC.TMP_F32_A);
						body.emitBailIfNaNF(LOC.TMP_F32_A, false, instrRip, instrCount);
						body.localGet(LOC.TMP_F32_A);
						body.op(WASM.I32_REINTERPRET_F32);
						body.op(WASM.I64_EXTEND_I32_U);
						body.localSet(LOC.TMP_A);
						body.loadStateI64(dstOff);
						body.i64Const(0xFFFFFFFF00000000n);
						body.op(WASM.I64_AND);
						body.localGet(LOC.TMP_A);
						body.op(WASM.I64_OR);
						body.localSet(LOC.TMP_A);
						body.storeStateI64(dstOff, LOC.TMP_A);
					}
					usesXmm = true;
					instrCount++;
					continue;
				}

				// Scalar FP <-> Integer / Float conversions:
				// CVTSI2SS (F3 0F 2A), CVTSI2SD (F2 0F 2A),
				// CVTTSS2SI (F3 0F 2C), CVTTSD2SI (F2 0F 2C), CVTSS2SI (F3 0F 2D), CVTSD2SI (F2 0F 2D),
				// CVTSS2SD (F3 0F 5A), CVTSD2SS (F2 0F 5A)
				if ((p.rep === 0xF3 || p.rep === 0xF2) && !p.op16 && (op2 === 0x2A || op2 === 0x2C || op2 === 0x2D || op2 === 0x5A)) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const isF64 = p.rep === 0xF2;
					body.emitBailIfMxcsrNonDefault(instrRip, instrCount);
					if (op2 === 0x2A) {
						const sz: 4 | 8 = p.rexW ? 8 : 4;
						emitLoadRm(m, sz, p, nextRip, instrRip);
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						if (isF64) {
							if (sz === 4) { body.op(WASM.I32_WRAP_I64); body.op(WASM.F64_CONVERT_I32_S); }
							else { body.op(WASM.F64_CONVERT_I64_S); }
							body.op(WASM.I64_REINTERPRET_F64);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
						} else {
							if (sz === 4) { body.op(WASM.I32_WRAP_I64); body.op(WASM.F32_CONVERT_I32_S); }
							else { body.op(WASM.F32_CONVERT_I64_S); }
							body.op(WASM.I32_REINTERPRET_F32);
							body.op(WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.TMP_A);
							body.loadStateI64(dstOff);
							body.i64Const(0xFFFFFFFF00000000n);
							body.op(WASM.I64_AND);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_OR);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
						}
					} else if (op2 === 0x2C || op2 === 0x2D) {
						const sz: 4 | 8 = p.rexW ? 8 : 4;
						if (!m.isMem) {
							body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(isF64 ? 8 : 4, this.inlineMem, isUser, instrRip);
						}
						if (isF64) {
							body.op(WASM.F64_REINTERPRET_I64);
						} else {
							body.op(WASM.I32_WRAP_I64);
							body.op(WASM.F32_REINTERPRET_I32);
							body.op(WASM.F64_PROMOTE_F32);
						}
						body.op(op2 === 0x2C ? WASM.F64_TRUNC : WASM.F64_NEAREST);
						body.localTee(LOC.TMP_F64_A);
						// Check range [-2^31, 2^31-1] or [-2^63, 2^63)
						body.f64Const(sz === 8 ? -9223372036854775808.0 : -2147483648.0);
						body.op(WASM.F64_GE);
						body.localGet(LOC.TMP_F64_A);
						if (sz === 8) {
							body.f64Const(9223372036854775808.0);
							body.op(WASM.F64_LT);
						} else {
							body.f64Const(2147483647.0);
							body.op(WASM.F64_LE);
						}
						body.op(WASM.I32_AND);
						body.code.push(WASM.IF, WASM.TYPE_I64);
						body.localGet(LOC.TMP_F64_A);
						body.op(WASM.MISC_PREFIX);
						if (sz === 8) {
							body.op(WASM.I64_TRUNC_SAT_F64_S);
						} else {
							body.op(WASM.I32_TRUNC_SAT_F64_S);
							body.op(WASM.I64_EXTEND_I32_U);
						}
						body.op(WASM.ELSE);
						body.i64Const(sz === 8 ? -0x8000000000000000n : 0x80000000n);
						body.op(WASM.END);
						body.regSet(m.reg);
					} else {
						// CVTSS2SD (F3 0F 5A) / CVTSD2SS (F2 0F 5A)
						const srcIsF64 = isF64;
						if (!m.isMem) {
							body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(srcIsF64 ? 8 : 4, this.inlineMem, isUser, instrRip);
						}
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						if (!srcIsF64) {
							body.op(WASM.I32_WRAP_I64);
							body.op(WASM.F32_REINTERPRET_I32);
							body.localSet(LOC.TMP_F32_A);
							body.emitBailIfNaNF(LOC.TMP_F32_A, false, instrRip, instrCount);
							body.localGet(LOC.TMP_F32_A);
							body.op(WASM.F64_PROMOTE_F32);
							body.op(WASM.I64_REINTERPRET_F64);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
						} else {
							body.op(WASM.F64_REINTERPRET_I64);
							body.localSet(LOC.TMP_F64_A);
							body.emitBailIfNaNF(LOC.TMP_F64_A, true, instrRip, instrCount);
							body.localGet(LOC.TMP_F64_A);
							body.op(WASM.F32_DEMOTE_F64);
							body.op(WASM.I32_REINTERPRET_F32);
							body.op(WASM.I64_EXTEND_I32_U);
							body.localSet(LOC.TMP_A);
							body.loadStateI64(dstOff);
							body.i64Const(0xFFFFFFFF00000000n);
							body.op(WASM.I64_AND);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_OR);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
						}
					}
					usesXmm = true;
					instrCount++;
					continue;
				}

				// CMPPS / CMPPD / CMPSS / CMPSD (0F C2 imm8)
				if (op2 === 0xC2) {
					const m = decodeModRm(p);
					if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					const pred = readU8() & 7;
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					if (p.rep === 0xF3 || p.rep === 0xF2) {
						const isF64 = p.rep === 0xF2;
						body.emitBailIfMxcsrNonDefault(instrRip, instrCount);
						if (!m.isMem) {
							body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(isF64 ? 8 : 4, this.inlineMem, isUser, instrRip);
						}
						if (isF64) {
							body.op(WASM.F64_REINTERPRET_I64);
							body.localSet(LOC.TMP_F64_B);
							body.loadStateI64(dstOff);
							body.op(WASM.F64_REINTERPRET_I64);
							body.localSet(LOC.TMP_F64_A);
							const a = LOC.TMP_F64_A, b = LOC.TMP_F64_B;
							if (pred === 3 || pred === 7) {
								body.localGet(a); body.localGet(a); body.op(WASM.F64_EQ);
								body.localGet(b); body.localGet(b); body.op(WASM.F64_EQ);
								body.op(WASM.I32_AND);
								if (pred === 3) body.op(WASM.I32_EQZ);
							} else {
								const basePred = pred >= 4 ? pred - 4 : pred;
								body.localGet(a); body.localGet(b);
								body.op(basePred === 0 ? WASM.F64_EQ : basePred === 1 ? WASM.F64_LT : WASM.F64_LE);
								if (pred >= 4) body.op(WASM.I32_EQZ);
							}
							body.i64Const(-1n);
							body.i64Const(0n);
							body.localSet(LOC.TMP_B);
							body.localSet(LOC.TMP_A);
							body.localSet(LOC.TMP_I32);
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.localGet(LOC.TMP_I32);
							body.op(WASM.SELECT);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
						} else {
							body.op(WASM.I32_WRAP_I64);
							body.op(WASM.F32_REINTERPRET_I32);
							body.localSet(LOC.TMP_F32_B);
							body.loadStateI64(dstOff);
							body.op(WASM.I32_WRAP_I64);
							body.op(WASM.F32_REINTERPRET_I32);
							body.localSet(LOC.TMP_F32_A);
							const a = LOC.TMP_F32_A, b = LOC.TMP_F32_B;
							if (pred === 3 || pred === 7) {
								body.localGet(a); body.localGet(a); body.op(WASM.F32_EQ);
								body.localGet(b); body.localGet(b); body.op(WASM.F32_EQ);
								body.op(WASM.I32_AND);
								if (pred === 3) body.op(WASM.I32_EQZ);
							} else {
								const basePred = pred >= 4 ? pred - 4 : pred;
								body.localGet(a); body.localGet(b);
								body.op(basePred === 0 ? WASM.F32_EQ : basePred === 1 ? WASM.F32_LT : WASM.F32_LE);
								if (pred >= 4) body.op(WASM.I32_EQZ);
							}
							body.i64Const(0xFFFFFFFFn);
							body.i64Const(0n);
							body.localSet(LOC.TMP_B);
							body.localSet(LOC.TMP_A);
							body.localSet(LOC.TMP_I32);
							body.localGet(LOC.TMP_A);
							body.localGet(LOC.TMP_B);
							body.localGet(LOC.TMP_I32);
							body.op(WASM.SELECT);
							body.localSet(LOC.TMP_A);
							body.loadStateI64(dstOff);
							body.i64Const(0xFFFFFFFF00000000n);
							body.op(WASM.I64_AND);
							body.localGet(LOC.TMP_A);
							body.op(WASM.I64_OR);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(dstOff, LOC.TMP_A);
						}
						usesXmm = true;
						instrCount++;
						continue;
					} else if (HAS_WASM_SIMD) {
						const isF64 = p.op16;
						body.emitBailIfMxcsrNonDefault(instrRip, instrCount);
						if (m.isMem) {
							body.emitEffAddr(m, nextRip, p.seg);
							body.emitBailMisaligned16(instrRip, instrCount);
						}
						body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true, true);
						body.localSet(LOC.TMP_V128_B);
						body.metaAddr();
						body.simdMem(SIMD.V128_LOAD, 0x00, dstOff);
						body.localSet(LOC.TMP_V128_A);
						if (pred === 3 || pred === 7) {
							body.localGet(LOC.TMP_V128_A);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(isF64 ? SIMD.F64X2_EQ : SIMD.F32X4_EQ);
							body.localGet(LOC.TMP_V128_B);
							body.localGet(LOC.TMP_V128_B);
							body.simdOp(isF64 ? SIMD.F64X2_EQ : SIMD.F32X4_EQ);
							body.simdOp(SIMD.V128_AND);
							if (pred === 3) body.simdOp(SIMD.V128_NOT);
						} else {
							const basePred = pred >= 4 ? pred - 4 : pred;
							body.localGet(LOC.TMP_V128_A);
							body.localGet(LOC.TMP_V128_B);
							body.simdOp(
								isF64
									? (basePred === 0 ? SIMD.F64X2_EQ : basePred === 1 ? SIMD.F64X2_LT : SIMD.F64X2_LE)
									: (basePred === 0 ? SIMD.F32X4_EQ : basePred === 1 ? SIMD.F32X4_LT : SIMD.F32X4_LE),
							);
							if (pred >= 4) body.simdOp(SIMD.V128_NOT);
						}
						body.localSet(LOC.TMP_V128_A);
						body.metaAddr();
						body.localGet(LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
						usesXmm = true;
						instrCount++;
						continue;
					}
					cursor = instrStart; body.truncate(codeMark); break;
				}

				// Packed shuffles with imm8: PSHUFD (66 0F 70), PSHUFLW (F2 0F 70), PSHUFHW (F3 0F 70)
				if (op2 === 0x70 && HAS_WASM_SIMD && (p.rep === 0xF2 || p.rep === 0xF3 || p.op16)) {
					const m = decodeModRm(p);
					if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
					const imm = readU8();
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const kind = p.rep === 0xF2 ? 'lw' : p.rep === 0xF3 ? 'hw' : 'd';
					const lanes = computeShuffle128Lanes(kind, imm);
					body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true);
					body.localTee(LOC.TMP_V128_A);
					body.localGet(LOC.TMP_V128_A);
					body.simdOp(SIMD.I8X16_SHUFFLE);
					for (let i = 0; i < 16; i++) body.op(lanes[i]);
					body.localSet(LOC.TMP_V128_A);
					body.metaAddr();
					body.localGet(LOC.TMP_V128_A);
					body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
					usesXmm = true;
					instrCount++;
					continue;
				}

				// Packed conversions with F2/F3/66/none:
				// CVTPS2PD (0F 5A), CVTPD2PS (66 0F 5A), CVTDQ2PS (0F 5B), CVTPS2DQ (66 0F 5B), CVTTPS2DQ (F3 0F 5B),
				// CVTTPD2DQ (66 0F E6), CVTDQ2PD (F3 0F E6), CVTPD2DQ (F2 0F E6)
				if (HAS_WASM_SIMD && ((op2 === 0x5A && (p.rep === 0)) || (op2 === 0x5B && (p.rep === 0 || p.rep === 0xF3)) || (op2 === 0xE6 && (p.rep === 0xF3 || p.rep === 0xF2 || p.op16)))) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const dstOff = STATE_OFF.XMM + m.reg * 16;
					body.emitBailIfMxcsrNonDefault(instrRip, instrCount);
					if (op2 === 0x5B) {
						body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true);
						if (p.rep === 0 && !p.op16) {
							body.simdOp(SIMD.F32X4_CONVERT_I32X4_S);
						} else {
							body.simdOp(p.rep === 0xF3 ? SIMD.F32X4_TRUNC : SIMD.F32X4_NEAREST);
							body.localSet(LOC.TMP_V128_A);
							// valid = (-2147483648.0 <= r) & (r < 2147483648.0)
							body.f32Const(-2147483648.0);
							body.simdOp(SIMD.F32X4_SPLAT);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.F32X4_LE);
							body.localGet(LOC.TMP_V128_A);
							body.f32Const(2147483648.0);
							body.simdOp(SIMD.F32X4_SPLAT);
							body.simdOp(SIMD.F32X4_LT);
							body.simdOp(SIMD.V128_AND);
							body.localSet(LOC.TMP_V128_B);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.I32X4_TRUNC_SAT_F32X4_S);
							body.i32Const(0x80000000 | 0);
							body.simdOp(SIMD.I32X4_SPLAT);
							body.localGet(LOC.TMP_V128_B);
							body.simdOp(SIMD.V128_BITSELECT);
						}
						body.localSet(LOC.TMP_V128_A);
						body.metaAddr();
						body.localGet(LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
					} else if ((op2 === 0x5A && !p.op16) || (op2 === 0xE6 && p.rep === 0xF3)) {
						// CVTPS2PD (0F 5A) / CVTDQ2PD (F3 0F E6): reads 64-bit low half (no 16-byte align)
						if (!m.isMem) {
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + m.rm * 16);
						} else {
							body.emitEffAddr(m, nextRip, p.seg);
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
							body.simdOp(SIMD.I64X2_SPLAT);
						}
						body.localSet(LOC.TMP_V128_A);
						if (op2 === 0x5A) {
							// Check low 2 f32 lanes for NaN
							body.localGet(LOC.TMP_V128_A);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.I8X16_SHUFFLE);
							for (const l of [0,1,2,3, 4,5,6,7, 0,1,2,3, 4,5,6,7]) body.op(l);
							body.localSet(LOC.TMP_V128_B);
							body.emitBailIfV128NaN(LOC.TMP_V128_B, false, instrRip, instrCount);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.F64X2_PROMOTE_LOW_F32X4);
						} else {
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.F64X2_CONVERT_LOW_I32X4_S);
						}
						body.localSet(LOC.TMP_V128_A);
						body.metaAddr();
						body.localGet(LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
					} else if (op2 === 0x5A && p.op16) {
						// CVTPD2PS (66 0F 5A)
						body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true);
						body.localSet(LOC.TMP_V128_A);
						body.emitBailIfV128NaN(LOC.TMP_V128_A, true, instrRip, instrCount);
						body.localGet(LOC.TMP_V128_A);
						body.simdOp(SIMD.F32X4_DEMOTE_F64X2_ZERO);
						body.localSet(LOC.TMP_V128_A);
						body.metaAddr();
						body.localGet(LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
					} else {
						// CVTTPD2DQ (66 0F E6) / CVTPD2DQ (F2 0F E6)
						body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true);
						body.simdOp(p.rep === 0xF2 ? SIMD.F64X2_NEAREST : SIMD.F64X2_TRUNC);
						body.localSet(LOC.TMP_V128_A);
						body.f64Const(-2147483648.0);
						body.simdOp(SIMD.F64X2_SPLAT);
						body.localGet(LOC.TMP_V128_A);
						body.simdOp(SIMD.F64X2_LE);
						body.localGet(LOC.TMP_V128_A);
						body.f64Const(2147483647.0);
						body.simdOp(SIMD.F64X2_SPLAT);
						body.simdOp(SIMD.F64X2_LE);
						body.simdOp(SIMD.V128_AND);
						// Compact 64-bit masks to low two 32-bit lanes [0..3, 8..11], zero upper 64 bits
						body.i32Const(0);
						body.simdOp(SIMD.I32X4_SPLAT);
						body.simdOp(SIMD.I8X16_SHUFFLE);
						for (const l of [0,1,2,3, 8,9,10,11, 16,17,18,19, 16,17,18,19]) body.op(l);
						body.localSet(LOC.TMP_V128_B);
						body.localGet(LOC.TMP_V128_A);
						body.simdOp(SIMD.I32X4_TRUNC_SAT_F64X2_S_ZERO);
						body.i32Const(0x80000000 | 0);
						body.simdOp(SIMD.I32X4_SPLAT);
						body.localGet(LOC.TMP_V128_B);
						body.simdOp(SIMD.V128_BITSELECT);
						body.i64Const(0n);
						body.simdOp(SIMD.I64X2_REPLACE_LANE);
						body.op(1);
						body.localSet(LOC.TMP_V128_A);
						body.metaAddr();
						body.localGet(LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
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
				if (!HAS_WASM_SIMD && (op2 === 0x57 || (op2 === 0xEF && p.op16))) {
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
							body.emitBailMisaligned16(instrRip, instrCount);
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

				// LFENCE/MFENCE/SFENCE (0F AE E8..FF), LDMXCSR m32 (0F AE /2), STMXCSR m32 (0F AE /3)
				if (op2 === 0xAE && !p.op16) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const sub = m.reg & 7;
					if (!m.isMem && sub >= 5) {
						instrCount++;
						continue;
					}
					if (m.isMem && (sub === 2 || sub === 3)) {
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						body.emitEffAddr(m, nextRip, p.seg);
						if (sub === 2) {
							// LDMXCSR m32
							body.localGet(LOC.TMP_ADDR);
							body.emitMemLoad(4, this.inlineMem, isUser, instrRip);
							body.op(WASM.I32_WRAP_I64);
							body.localSet(LOC.TMP_I32);
							// bits outside MXCSR_MASK: leave it to the interpreter, which raises #GP(0)
							body.localGet(LOC.TMP_I32);
							body.i32Const(0xFFFF0000 | 0);
							body.op(WASM.I32_AND);
							body.code.push(WASM.IF, WASM.BLOCK_VOID);
							body.emitSpillState(instrRip);
							body.localGet(LOC.PREV_EXEC);
							body.localGet(LOC.ITERS);
							body.op(WASM.I32_ADD);
							if (instrCount > 0) {
								body.i32Const(instrCount);
								body.op(WASM.I32_ADD);
							}
							body.op(WASM.RETURN);
							body.op(WASM.END);
							body.metaAddr();
							body.localGet(LOC.TMP_I32);
							body.storeMem(WASM.I32_STORE, 0x02, STATE_OFF.MXCSR);
						} else {
							// STMXCSR m32
							body.localGet(LOC.TMP_ADDR);
							body.metaAddr();
							body.loadMem(WASM.I32_LOAD, 0x02, STATE_OFF.MXCSR);
							body.op(WASM.I64_EXTEND_I32_U);
							body.emitMemStore(4, this.inlineMem, isUser, instrRip, nextRip);
						}
						instrCount++;
						continue;
					}
					cursor = instrStart; body.truncate(codeMark); break;
				}

				// UCOMISS/COMISS (0F 2E/2F) & UCOMISD/COMISD (66 0F 2E/2F)
				if (op2 === 0x2E || op2 === 0x2F) {
					const m = decodeModRm(p);
					if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
					const nextRip = (startRip + BigInt(cursor)) & MASK64;
					const isF64 = p.op16;
					body.loadStateI64(STATE_OFF.XMM + m.reg * 16);
					body.localSet(LOC.TMP_A);
					if (!m.isMem) {
						body.loadStateI64(STATE_OFF.XMM + m.rm * 16);
					} else {
						body.emitEffAddr(m, nextRip, p.seg);
						body.localGet(LOC.TMP_ADDR);
						body.emitMemLoad(isF64 ? 8 : 4, this.inlineMem, isUser, instrRip);
					}
					body.localSet(LOC.TMP_B);

					// a NaN or denormal operand sets MXCSR flags (IE, DE) or raises #XM: the
					// interpreter handles those, the JIT only compares ordinary values
					const absMask = isF64 ? 0x7FFFFFFFFFFFFFFFn : 0x7FFFFFFFn;
					const minNormal = isF64 ? 0x0010000000000000n : 0x00800000n;
					const infBits = isF64 ? 0x7FF0000000000000n : 0x7F800000n;
					for (const loc of [LOC.TMP_A, LOC.TMP_B]) {
						body.localGet(loc);
						body.i64Const(absMask);
						body.op(WASM.I64_AND);
						body.localSet(LOC.TMP_RES);
						body.localGet(LOC.TMP_RES);
						body.i64Const(1n);
						body.op(WASM.I64_SUB);
						body.i64Const(minNormal - 1n);
						body.op(WASM.I64_LT_U);
						body.localGet(LOC.TMP_RES);
						body.i64Const(infBits);
						body.op(WASM.I64_GT_U);
						body.op(WASM.I32_OR);
					}
					body.op(WASM.I32_OR);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					body.emitSpillState(instrRip);
					body.localGet(LOC.PREV_EXEC);
					body.localGet(LOC.ITERS);
					body.op(WASM.I32_ADD);
					if (instrCount > 0) {
						body.i32Const(instrCount);
						body.op(WASM.I32_ADD);
					}
					body.op(WASM.RETURN);
					body.op(WASM.END);

					// Clear OF, SF, AF, ZF, PF, CF first
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(~F_ARITH_MASK));
					body.op(WASM.I64_AND);
					body.localSet(LOC.RFLAGS);

					const emitPushF = (loc: number): void => {
						body.localGet(loc);
						if (isF64) {
							body.op(WASM.F64_REINTERPRET_I64);
						} else {
							body.op(WASM.I32_WRAP_I64);
							body.op(WASM.F32_REINTERPRET_I32);
						}
					};

					// if (a == b) -> ZF=1
					emitPushF(LOC.TMP_A);
					emitPushF(LOC.TMP_B);
					body.op(isF64 ? WASM.F64_EQ : WASM.F32_EQ);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(F_ZF));
					body.op(WASM.I64_OR);
					body.localSet(LOC.RFLAGS);
					body.op(WASM.ELSE);
					// else if (a < b) -> CF=1
					emitPushF(LOC.TMP_A);
					emitPushF(LOC.TMP_B);
					body.op(isF64 ? WASM.F64_LT : WASM.F32_LT);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(F_CF));
					body.op(WASM.I64_OR);
					body.localSet(LOC.RFLAGS);
					body.op(WASM.ELSE);
					// else if (!(a > b)) -> unordered (NaN): ZF=PF=CF=1
					emitPushF(LOC.TMP_A);
					emitPushF(LOC.TMP_B);
					body.op(isF64 ? WASM.F64_GT : WASM.F32_GT);
					body.op(WASM.I32_EQZ);
					body.code.push(WASM.IF, WASM.BLOCK_VOID);
					body.localGet(LOC.RFLAGS);
					body.i64Const(BigInt(F_ZF | F_PF | F_CF));
					body.op(WASM.I64_OR);
					body.localSet(LOC.RFLAGS);
					body.op(WASM.END);
					body.op(WASM.END);
					body.op(WASM.END);
					usesXmm = true;
					instrCount++;
					continue;
				}

				// PSRLDQ (66 0F 73 /3 ib), PSLLDQ (66 0F 73 /7 ib), PSRLQ (66 0F 73 /2 ib), PSLLQ (66 0F 73 /6 ib)
				if (op2 === 0x73 && p.op16) {
					const m = decodeModRm(p);
					const sub = m ? (m.reg & 7) : -1;
					if (!m || m.isMem || (sub !== 2 && sub !== 3 && sub !== 6 && sub !== 7) || cursor + 1 > maxBytes) {
						cursor = instrStart; body.truncate(codeMark); break;
					}
					const imm = readU8();
					const xmmOff = STATE_OFF.XMM + m.rm * 16;
					if (sub === 2 || sub === 6) {
						if (imm > 0) {
							if (imm >= 64) {
								body.storeStateI64Const(xmmOff, 0n);
								body.storeStateI64Const(xmmOff + 8, 0n);
							} else {
								const shOp = sub === 2 ? WASM.I64_SHR_U : WASM.I64_SHL;
								for (const laneOff of [xmmOff, xmmOff + 8]) {
									body.loadStateI64(laneOff);
									body.i64Const(BigInt(imm));
									body.op(shOp);
									body.localSet(LOC.TMP_RES);
									body.storeStateI64(laneOff, LOC.TMP_RES);
								}
							}
						}
						usesXmm = true;
						instrCount++;
						continue;
					}
					const bytes = Math.min(imm, 16);
					if (bytes === 16) {
						body.storeStateI64Const(xmmOff, 0n);
						body.storeStateI64Const(xmmOff + 8, 0n);
					} else if (bytes === 8) {
						if (sub === 3) {
							body.loadStateI64(xmmOff + 8);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(xmmOff, LOC.TMP_A);
							body.storeStateI64Const(xmmOff + 8, 0n);
						} else {
							body.loadStateI64(xmmOff);
							body.localSet(LOC.TMP_A);
							body.storeStateI64(xmmOff + 8, LOC.TMP_A);
							body.storeStateI64Const(xmmOff, 0n);
						}
					} else if (bytes > 0 && bytes < 8) {
						const sh = BigInt(bytes * 8);
						const inv = BigInt(64 - bytes * 8);
						body.loadStateI64(xmmOff);
						body.localSet(LOC.TMP_A); // lo
						body.loadStateI64(xmmOff + 8);
						body.localSet(LOC.TMP_B); // hi
						if (sub === 3) {
							// newLo = (lo >>> sh) | (hi << inv); newHi = hi >>> sh
							body.localGet(LOC.TMP_A);
							body.i64Const(sh);
							body.op(WASM.I64_SHR_U);
							body.localGet(LOC.TMP_B);
							body.i64Const(inv);
							body.op(WASM.I64_SHL);
							body.op(WASM.I64_OR);
							body.localSet(LOC.TMP_RES);
							body.storeStateI64(xmmOff, LOC.TMP_RES);
							body.localGet(LOC.TMP_B);
							body.i64Const(sh);
							body.op(WASM.I64_SHR_U);
							body.localSet(LOC.TMP_RES);
							body.storeStateI64(xmmOff + 8, LOC.TMP_RES);
						} else {
							// newHi = (hi << sh) | (lo >>> inv); newLo = lo << sh
							body.localGet(LOC.TMP_B);
							body.i64Const(sh);
							body.op(WASM.I64_SHL);
							body.localGet(LOC.TMP_A);
							body.i64Const(inv);
							body.op(WASM.I64_SHR_U);
							body.op(WASM.I64_OR);
							body.localSet(LOC.TMP_RES);
							body.storeStateI64(xmmOff + 8, LOC.TMP_RES);
							body.localGet(LOC.TMP_A);
							body.i64Const(sh);
							body.op(WASM.I64_SHL);
							body.localSet(LOC.TMP_RES);
							body.storeStateI64(xmmOff, LOC.TMP_RES);
						}
					} else if (bytes > 8) {
						const sh = BigInt((bytes - 8) * 8);
						if (sub === 3) {
							body.loadStateI64(xmmOff + 8);
							body.i64Const(sh);
							body.op(WASM.I64_SHR_U);
							body.localSet(LOC.TMP_RES);
							body.storeStateI64(xmmOff, LOC.TMP_RES);
							body.storeStateI64Const(xmmOff + 8, 0n);
						} else {
							body.loadStateI64(xmmOff);
							body.i64Const(sh);
							body.op(WASM.I64_SHL);
							body.localSet(LOC.TMP_RES);
							body.storeStateI64(xmmOff + 8, LOC.TMP_RES);
							body.storeStateI64Const(xmmOff, 0n);
						}
					}
					usesXmm = true;
					instrCount++;
					continue;
				}

				if (HAS_WASM_SIMD) {
					const emitBinarySse128 = (
						m: X64ModRm,
						simdOp: number,
						shuffleLanes?: readonly number[],
					): void => {
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						if (m.isMem) {
							body.emitEffAddr(m, nextRip, p.seg);
							body.emitBailMisaligned16(instrRip, instrCount);
						}
						if (simdOp === SIMD.V128_ANDNOT) {
							body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true, true);
							body.localSet(LOC.TMP_V128_A);
							body.metaAddr();
							body.localGet(LOC.TMP_V128_A);
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, dstOff);
						} else {
							body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true, true);
							body.localSet(LOC.TMP_V128_A);
							body.metaAddr();
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, dstOff);
							body.localGet(LOC.TMP_V128_A);
						}
						body.simdOp(simdOp);
						if (shuffleLanes) {
							for (let i = 0; i < 16; i++) body.op(shuffleLanes[i]);
						}
						body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
					};

					// MOVMSKPS / MOVMSKPD (0F 50 / 66 0F 50) & PMOVMSKB (66 0F D7)
					if (op2 === 0x50 || (op2 === 0xD7 && p.op16)) {
						const m = decodeModRm(p);
						if (!m || m.isMem) { cursor = instrStart; body.truncate(codeMark); break; }
						body.metaAddr();
						body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + m.rm * 16);
						body.simdOp(op2 === 0xD7 ? SIMD.I8X16_BITMASK : p.op16 ? SIMD.I64X2_BITMASK : SIMD.I32X4_BITMASK);
						body.op(WASM.I64_EXTEND_I32_U);
						body.regSet(m.reg);
						usesXmm = true;
						instrCount++;
						continue;
					}

					// PINSRW (66 0F C4 ib) & PEXTRW (66 0F C5 ib)
					if ((op2 === 0xC4 || op2 === 0xC5) && p.op16) {
						const m = decodeModRm(p);
						if (!m || (op2 === 0xC5 && m.isMem) || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
						const lane = readU8() & 7;
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						if (op2 === 0xC4) {
							emitLoadRm(m, 2, p, nextRip, instrRip);
							body.op(WASM.I32_WRAP_I64);
							body.localSet(LOC.TMP_I32);
							body.metaAddr();
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + m.reg * 16);
							body.localGet(LOC.TMP_I32);
							body.simdOp(SIMD.I16X8_REPLACE_LANE);
							body.op(lane);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
						} else {
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + m.rm * 16);
							body.simdOp(SIMD.I16X8_EXTRACT_LANE_U);
							body.op(lane);
							body.op(WASM.I64_EXTEND_I32_U);
							body.regSet(m.reg);
						}
						usesXmm = true;
						instrCount++;
						continue;
					}

					// SHUFPS (0F C6 ib) / SHUFPD (66 0F C6 ib)
					if (op2 === 0xC6) {
						const m = decodeModRm(p);
						if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
						const imm = readU8();
						const lanes = computeShuffle128Lanes(p.op16 ? 'pd' : 'ps', imm);
						emitBinarySse128(m, SIMD.I8X16_SHUFFLE, lanes);
						usesXmm = true;
						instrCount++;
						continue;
					}

					// RCPPS (0F 53, !op16)
					if (op2 === 0x53 && !p.op16) {
						const m = decodeModRm(p);
						if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true);
						body.localSet(LOC.TMP_V128_A);
						body.localGet(LOC.TMP_V128_A);
						body.simdOp(SIMD.I32X4_EXTRACT_LANE); body.op(0);
						body.emitRcp32();
						body.simdOp(SIMD.I32X4_SPLAT);
						for (let lane = 1; lane < 4; lane++) {
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.I32X4_EXTRACT_LANE); body.op(lane);
							body.emitRcp32();
							body.simdOp(SIMD.I32X4_REPLACE_LANE); body.op(lane);
						}
						body.localSet(LOC.TMP_V128_A);
						body.metaAddr();
						body.localGet(LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
						usesXmm = true;
						instrCount++;
						continue;
					}

					// Packed FP arithmetic: ADDPS/PD (58), MULPS/PD (59), SUBPS/PD (5C), DIVPS/PD (5E),
					// SQRTPS/PD (51), MINPS/PD (5D), MAXPS/PD (5F)
					if (op2 === 0x51 || op2 === 0x58 || op2 === 0x59 || op2 === 0x5C || op2 === 0x5D || op2 === 0x5E || op2 === 0x5F) {
						const m = decodeModRm(p);
						if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
						const nextRip = (startRip + BigInt(cursor)) & MASK64;
						const isF64 = p.op16;
						const dstOff = STATE_OFF.XMM + m.reg * 16;
						body.emitBailIfMxcsrNonDefault(instrRip, instrCount);
						if (m.isMem) {
							body.emitEffAddr(m, nextRip, p.seg);
							body.emitBailMisaligned16(instrRip, instrCount);
						}
						body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true, true);
						body.localSet(LOC.TMP_V128_B);
						body.emitBailIfV128NaN(LOC.TMP_V128_B, isF64, instrRip, instrCount);
						if (op2 !== 0x51) {
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, dstOff);
							body.localSet(LOC.TMP_V128_A);
							body.emitBailIfV128NaN(LOC.TMP_V128_A, isF64, instrRip, instrCount);
						}
						if (op2 === 0x51) {
							body.localGet(LOC.TMP_V128_B);
							body.simdOp(isF64 ? SIMD.F64X2_SQRT : SIMD.F32X4_SQRT);
						} else if (op2 === 0x5D || op2 === 0x5F) {
							body.localGet(LOC.TMP_V128_A);
							body.localGet(LOC.TMP_V128_B);
							body.localGet(LOC.TMP_V128_A);
							body.localGet(LOC.TMP_V128_B);
							body.simdOp(isF64 ? (op2 === 0x5D ? SIMD.F64X2_LT : SIMD.F64X2_GT) : (op2 === 0x5D ? SIMD.F32X4_LT : SIMD.F32X4_GT));
							body.simdOp(SIMD.V128_BITSELECT);
						} else {
							body.localGet(LOC.TMP_V128_A);
							body.localGet(LOC.TMP_V128_B);
							body.simdOp(
								isF64
									? (op2 === 0x58 ? SIMD.F64X2_ADD : op2 === 0x59 ? SIMD.F64X2_MUL : op2 === 0x5C ? SIMD.F64X2_SUB : SIMD.F64X2_DIV)
									: (op2 === 0x58 ? SIMD.F32X4_ADD : op2 === 0x59 ? SIMD.F32X4_MUL : op2 === 0x5C ? SIMD.F32X4_SUB : SIMD.F32X4_DIV),
							);
						}
						body.localSet(LOC.TMP_V128_A);
						body.emitBailIfV128NaN(LOC.TMP_V128_A, isF64, instrRip, instrCount);
						body.metaAddr();
						body.localGet(LOC.TMP_V128_A);
						body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
						usesXmm = true;
						instrCount++;
						continue;
					}

					// Two-operand 128-bit packed bitwise, integer, and unpack SSE/SSE2 ops:
					let simdBinOp = -1;
					let shuffleLanes: readonly number[] | undefined;
					if (op2 === 0x54) simdBinOp = SIMD.V128_AND;
					else if (op2 === 0x55) simdBinOp = SIMD.V128_ANDNOT;
					else if (op2 === 0x56) simdBinOp = SIMD.V128_OR;
					else if (op2 === 0x57) simdBinOp = SIMD.V128_XOR;
					else if (op2 === 0x14 || op2 === 0x15) {
						simdBinOp = SIMD.I8X16_SHUFFLE;
						shuffleLanes = computeUnpackLanes(p.op16 ? 8 : 4, op2 === 0x15);
					} else if (p.op16) {
						if (op2 in SSE_INT_BIN_OPS) simdBinOp = SSE_INT_BIN_OPS[op2];
						else if (op2 in UNPACK_LANES_BY_OP) {
							simdBinOp = SIMD.I8X16_SHUFFLE;
							shuffleLanes = UNPACK_LANES_BY_OP[op2];
						}
					}
					if (simdBinOp >= 0) {
						const m = decodeModRm(p);
						if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
						if (simdBinOp === SIMD.V128_XOR && !m.isMem && m.reg === m.rm) {
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							body.storeStateI64Const(dstOff, 0n);
							body.storeStateI64Const(dstOff + 8, 0n);
						} else {
							emitBinarySse128(m, simdBinOp, shuffleLanes);
						}
						usesXmm = true;
						instrCount++;
						continue;
					}

					// PSRLW/PSRAW/PSLLW (66 0F 71 /2,/4,/6 ib) & PSRLD/PSRAD/PSLLD (66 0F 72 /2,/4,/6 ib)
					if ((op2 === 0x71 || op2 === 0x72) && p.op16) {
						const m = decodeModRm(p);
						const sub = m ? (m.reg & 7) : -1;
						if (!m || m.isMem || (sub !== 2 && sub !== 4 && sub !== 6) || cursor + 1 > maxBytes) {
							cursor = instrStart; body.truncate(codeMark); break;
						}
						const imm = readU8();
						const bits = op2 === 0x71 ? 16 : 32;
						const xmmOff = STATE_OFF.XMM + m.rm * 16;
						if (imm > 0) {
							if ((sub === 2 || sub === 6) && imm >= bits) {
								body.storeStateI64Const(xmmOff, 0n);
								body.storeStateI64Const(xmmOff + 8, 0n);
							} else {
								const shiftAmt = sub === 4 ? Math.min(imm, bits - 1) : imm;
								const shiftOp = op2 === 0x71
									? (sub === 2 ? SIMD.I16X8_SHR_U : sub === 4 ? SIMD.I16X8_SHR_S : SIMD.I16X8_SHL)
									: (sub === 2 ? SIMD.I32X4_SHR_U : sub === 4 ? SIMD.I32X4_SHR_S : SIMD.I32X4_SHL);
								body.metaAddr();
								body.metaAddr();
								body.simdMem(SIMD.V128_LOAD, 0x00, xmmOff);
								body.i32Const(shiftAmt);
								body.simdOp(shiftOp);
								body.simdMem(SIMD.V128_STORE, 0x00, xmmOff);
							}
						}
						usesXmm = true;
						instrCount++;
						continue;
					}

					// Three-byte 0F 38: PSHUFB (00), PACKUSDW (2B), PMOVZXBW (30), PMINSD (39), PMAXSD (3D), PMULLD (40)
					if (op2 === 0x38 && p.op16) {
						if (cursor >= maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
						const op3 = readU8();
						if (op3 === 0x00) {
							const m = decodeModRm(p);
							if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
							const nextRip = (startRip + BigInt(cursor)) & MASK64;
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							if (m.isMem) {
								body.emitEffAddr(m, nextRip, p.seg);
								body.emitBailMisaligned16(instrRip, instrCount);
							}
							body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true, true);
							body.i32Const(0x8F);
							body.simdOp(SIMD.I8X16_SPLAT);
							body.simdOp(SIMD.V128_AND);
							body.localSet(LOC.TMP_V128_A);
							body.metaAddr();
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, dstOff);
							body.localGet(LOC.TMP_V128_A);
							body.simdOp(SIMD.I8X16_SWIZZLE);
							body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
							usesXmm = true;
							instrCount++;
							continue;
						}
						if (op3 === 0x30) {
							const m = decodeModRm(p);
							if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
							const nextRip = (startRip + BigInt(cursor)) & MASK64;
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							if (m.isMem) {
								body.emitEffAddr(m, nextRip, p.seg);
								body.localGet(LOC.TMP_ADDR);
								body.emitMemLoad(8, this.inlineMem, isUser, instrRip);
								body.localSet(LOC.TMP_A);
								body.metaAddr();
								body.localGet(LOC.TMP_A);
								body.simdOp(SIMD.I64X2_SPLAT);
							} else {
								body.metaAddr();
								body.metaAddr();
								body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.XMM + m.rm * 16);
							}
							body.simdOp(SIMD.I16X8_EXTEND_LOW_I8X16_U);
							body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
							usesXmm = true;
							instrCount++;
							continue;
						}
						if (op3 === 0x2B || (op3 >= 0x38 && op3 <= 0x40)) {
							const m = decodeModRm(p);
							if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
							const simdOp =
								op3 === 0x2B ? SIMD.I16X8_NARROW_I32X4_U :
								op3 === 0x38 ? SIMD.I8X16_MIN_S :
								op3 === 0x39 ? SIMD.I32X4_MIN_S :
								op3 === 0x3A ? SIMD.I16X8_MIN_U :
								op3 === 0x3B ? SIMD.I32X4_MIN_U :
								op3 === 0x3C ? SIMD.I8X16_MAX_S :
								op3 === 0x3D ? SIMD.I32X4_MAX_S :
								op3 === 0x3E ? SIMD.I16X8_MAX_U :
								op3 === 0x3F ? SIMD.I32X4_MAX_U : SIMD.I32X4_MUL;
							emitBinarySse128(m, simdOp);
							usesXmm = true;
							instrCount++;
							continue;
						}
						// AES-NI (66 0F 38 DB..DF)
						if (op3 >= 0xDB && op3 <= 0xDF && p.rep === 0) {
							const m = decodeModRm(p);
							if (!m) { cursor = instrStart; body.truncate(codeMark); break; }
							const nextRip = (startRip + BigInt(cursor)) & MASK64;
							const dstOff = STATE_OFF.XMM + m.reg * 16;
							body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true);
							body.localSet(LOC.TMP_V128_B);
							if (op3 !== 0xDB) {
								body.metaAddr();
								body.metaAddr();
								body.simdMem(SIMD.V128_LOAD, 0x00, dstOff);
								body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.AES_SCRATCH);
							}
							body.metaAddr();
							body.localGet(LOC.TMP_V128_B);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.AES_SCRATCH + 16);
							body.i32Const(op3 === 0xDB ? 4 : op3 - 0xDC);
							body.i32Const(0);
							body.call(IMP.AUX);
							body.op(WASM.DROP);
							body.metaAddr();
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.AES_SCRATCH);
							body.simdMem(SIMD.V128_STORE, 0x00, dstOff);
							usesXmm = true;
							instrCount++;
							continue;
						}
						cursor = instrStart; body.truncate(codeMark); break;
					}

					// Three-byte 0F 3A: PEXTRD/Q (66 0F 3A 16), PINSRD/Q (66 0F 3A 22), AESKEYGENASSIST (66 0F 3A DF)
					if (op2 === 0x3A && p.op16) {
						if (cursor >= maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
						const op3 = readU8();
						if (op3 === 0xDF && p.rep === 0) {
							const m = decodeModRm(p);
							if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
							const imm = readU8();
							const nextRip = (startRip + BigInt(cursor)) & MASK64;
							body.emitLoadV128(m, p, nextRip, this.inlineMem, isUser, instrRip, instrCount, true);
							body.localSet(LOC.TMP_V128_B);
							body.metaAddr();
							body.localGet(LOC.TMP_V128_B);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.AES_SCRATCH + 16);
							body.i32Const(5);
							body.i32Const(imm);
							body.call(IMP.AUX);
							body.op(WASM.DROP);
							body.metaAddr();
							body.metaAddr();
							body.simdMem(SIMD.V128_LOAD, 0x00, STATE_OFF.AES_SCRATCH);
							body.simdMem(SIMD.V128_STORE, 0x00, STATE_OFF.XMM + m.reg * 16);
							usesXmm = true;
							instrCount++;
							continue;
						}
						if (op3 === 0x16 || op3 === 0x22) {
							const m = decodeModRm(p);
							if (!m || cursor + 1 > maxBytes) { cursor = instrStart; body.truncate(codeMark); break; }
							const imm = readU8();
							const nextRip = (startRip + BigInt(cursor)) & MASK64;
							const sz: 4 | 8 = p.rexW ? 8 : 4;
							const lane = sz === 8 ? (imm & 1) : (imm & 3);
							const xmmOff = STATE_OFF.XMM + m.reg * 16;
							if (op3 === 0x16) {
								body.metaAddr();
								body.simdMem(SIMD.V128_LOAD, 0x00, xmmOff);
								if (sz === 8) {
									body.simdOp(SIMD.I64X2_EXTRACT_LANE);
									body.op(lane);
								} else {
									body.simdOp(SIMD.I32X4_EXTRACT_LANE);
									body.op(lane);
									body.op(WASM.I64_EXTEND_I32_U);
								}
								body.localSet(LOC.TMP_RES);
								emitStoreRm(m, sz, p, LOC.TMP_RES, instrRip, false, nextRip);
							} else {
								emitLoadRm(m, sz, p, nextRip, instrRip);
								body.localSet(LOC.TMP_A);
								body.metaAddr();
								body.metaAddr();
								body.simdMem(SIMD.V128_LOAD, 0x00, xmmOff);
								body.localGet(LOC.TMP_A);
								if (sz === 8) {
									body.simdOp(SIMD.I64X2_REPLACE_LANE);
									body.op(lane);
								} else {
									body.op(WASM.I32_WRAP_I64);
									body.simdOp(SIMD.I32X4_REPLACE_LANE);
									body.op(lane);
								}
								body.simdMem(SIMD.V128_STORE, 0x00, xmmOff);
							}
							usesXmm = true;
							instrCount++;
							continue;
						}
						cursor = instrStart; body.truncate(codeMark); break;
					}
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
					emitLoadRm(m, sz, p, nextRip, instrRip);
					body.emitSext(sz);
					body.localSet(LOC.TMP_B);
					body.emitReadReg(m.reg, sz, p.hasRex);
					body.emitSext(sz);
					body.localSet(LOC.TMP_A);
					body.localGet(LOC.TMP_A);
					body.localGet(LOC.TMP_B);
					body.op(WASM.I64_MUL);
					body.localSet(LOC.TMP_RES);
					body.emitWriteRegFromLocal(m.reg, sz, p.hasRex, LOC.TMP_RES);
					body.emitImulFlags(sz);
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
					if (sideExits < 8 && !hadInterruptOp && instrCount < MAX_BLOCK_INSTRS - 4) {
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
				if (sideExits < 8 && !hadInterruptOp && instrCount < MAX_BLOCK_INSTRS - 4) {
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
			if (
				pass === 0 &&
				isSelfLoop &&
				body.spillCount > 0 &&
				(body.dirtyRegsMask !== body.firstSpillMask || (body.dirtyRflags && !body.firstSpillRflags))
			) {
				seedDirtyMask = body.dirtyRegsMask;
				seedDirtyRflags = body.dirtyRflags;
				continue;
			}
			break;
		}

		if (instrCount === 0) return null;
		const endRip = (startRip + BigInt(cursor)) & MASK64;
		if (cursor <= firstPageBytes) secondPhysPage = -1n;
		if (!terminated) blockFallthroughRip = endRip;

		// Assemble full function: prologue + loop/superblock wrapper + epilogue.
		const full = this.fullEmitter;
		full.reset(0, false);
		if (usesXmm) {
			full.metaAddr();
			full.loadMem(WASM.I32_LOAD, 0x02, STATE_OFF.XMM_SYNCED);
			full.op(WASM.I32_EQZ);
			full.code.push(WASM.IF, WASM.BLOCK_VOID);
			full.localGet(LOC.PREV_EXEC);
			full.op(WASM.RETURN);
			full.op(WASM.END);
		}
		if (usesYmm) {
			full.metaAddr();
			full.loadMem(WASM.I32_LOAD, 0x02, STATE_OFF.YMM_SYNCED);
			full.op(WASM.I32_EQZ);
			full.code.push(WASM.IF, WASM.BLOCK_VOID);
			full.localGet(LOC.PREV_EXEC);
			full.op(WASM.RETURN);
			full.op(WASM.END);
		}
		const readMask = body.readRegsMask | (sideExits > 0 ? body.dirtyRegsMask : 0);
		for (let r = 0; r < 16; r++) {
			if ((readMask & (1 << r)) !== 0) {
				full.loadStateI64(STATE_OFF.REGS + r * 8);
				full.regSet(r);
			}
		}
		if (body.readRflags || body.dirtyRflags || useTailCall) {
			full.loadStateI64(STATE_OFF.RFLAGS);
			full.localSet(LOC.RFLAGS);
		}
		if (body.usesFsBase) {
			full.loadStateI64(STATE_OFF.FS_BASE);
			full.localSet(LOC.FS_BASE);
		}
		if (body.usesGsBase) {
			full.loadStateI64(STATE_OFF.GS_BASE);
			full.localSet(LOC.GS_BASE);
		}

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
				full.localGet(LOC.PREV_EXEC);
				full.localGet(LOC.ITERS);
				full.op(WASM.I32_ADD);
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

		const dirtyMask = body.dirtyRegsMask;
		if (dirtyMask !== 0) {
			for (let r = 0; r < 16; r++) {
				if ((dirtyMask & (1 << r)) !== 0) {
					full.storeStateI64(STATE_OFF.REGS + r * 8, LOC.RAX + r);
				}
			}
		}
		if (body.dirtyRflags) {
			full.storeStateI64(STATE_OFF.RFLAGS, LOC.RFLAGS);
		}
		full.storeStateI64(STATE_OFF.RIP, LOC.NEXT_RIP);

		// Compute totalExecuted = PREV_EXEC + ITERS -> LOC.ITERS
		full.localGet(LOC.PREV_EXEC);
		full.localGet(LOC.ITERS);
		full.op(WASM.I32_ADD);
		full.localSet(LOC.ITERS);

		const edgeGlobals: 0 | 1 | 2 = (useTailCall && useDirectEdges && blockTargetRip >= 0n)
			? (blockFallthroughRip >= 0n ? 2 : 1)
			: 0;

		if (useTailCall) {
			// If totalExecuted < MAX_INSTRS && (RFLAGS & FLAG_TF) == 0, try direct mutable-global
			// edge chaining first (zero hash, zero collisions), then fall back to DISPATCH_RIP table.
			full.localGet(LOC.ITERS);
			full.localGet(LOC.MAX_INSTRS);
			full.op(WASM.I32_LT_S);
			full.localGet(LOC.RFLAGS);
			full.i64Const(FLAG_TF);
			full.op(WASM.I64_AND);
			full.op(WASM.I64_EQZ);
			full.op(WASM.I32_AND);
			full.code.push(WASM.IF, WASM.BLOCK_VOID);

			if (edgeGlobals >= 1) {
				full.localGet(LOC.NEXT_RIP);
				full.i64Const(blockTargetRip);
				full.op(WASM.I64_EQ);
				full.code.push(WASM.IF, WASM.BLOCK_VOID);
				full.globalGet(1);
				full.localTee(LOC.TMP_I32);
				full.i32Const(0);
				full.op(WASM.I32_GT_S);
				full.code.push(WASM.IF, WASM.BLOCK_VOID);
				full.localGet(LOC.MAX_INSTRS);
				full.localGet(LOC.ITERS);
				full.localGet(LOC.TMP_I32);
				full.code.push(WASM.RETURN_CALL_INDIRECT, 0x00, 0x00);
				full.op(WASM.END);
				if (edgeGlobals === 2) {
					full.op(WASM.ELSE);
					full.localGet(LOC.NEXT_RIP);
					full.i64Const(blockFallthroughRip);
					full.op(WASM.I64_EQ);
					full.code.push(WASM.IF, WASM.BLOCK_VOID);
					full.globalGet(2);
					full.localTee(LOC.TMP_I32);
					full.i32Const(0);
					full.op(WASM.I32_GT_S);
					full.code.push(WASM.IF, WASM.BLOCK_VOID);
					full.localGet(LOC.MAX_INSTRS);
					full.localGet(LOC.ITERS);
					full.localGet(LOC.TMP_I32);
					full.code.push(WASM.RETURN_CALL_INDIRECT, 0x00, 0x00);
					full.op(WASM.END);
					full.op(WASM.END);
				}
				full.op(WASM.END);
			}

			full.localGet(LOC.NEXT_RIP);
			full.op(WASM.I32_WRAP_I64);
			full.i32Const(-1640531535);
			full.op(WASM.I32_MUL);
			full.i32Const(20);
			full.op(WASM.I32_SHR_U);
			full.localTee(LOC.TLB_SLOT);
			full.i32Const(3);
			full.op(WASM.I32_SHL);
			full.metaOffsetAddr();
			full.loadMem(WASM.I64_LOAD, 0x03, DISPATCH_RIP_OFF);
			full.localGet(LOC.NEXT_RIP);
			full.op(WASM.I64_EQ);
			full.code.push(WASM.IF, WASM.BLOCK_VOID);
			full.localGet(LOC.TLB_SLOT);
			full.i32Const(2);
			full.op(WASM.I32_SHL);
			full.metaOffsetAddr();
			full.loadMem(WASM.I32_LOAD, 0x02, DISPATCH_IDX_OFF);
			full.localTee(LOC.TMP_I32);
			full.i32Const(0);
			full.op(isUser ? WASM.I32_LT_S : WASM.I32_GT_S);
			full.code.push(WASM.IF, WASM.BLOCK_VOID);
			full.localGet(LOC.MAX_INSTRS);
			full.localGet(LOC.ITERS);
			full.localGet(LOC.TMP_I32);
			if (isUser) {
				full.i32Const(0x7FFFFFFF);
				full.op(WASM.I32_AND);
			}
			full.code.push(WASM.RETURN_CALL_INDIRECT, 0x00, 0x00);
			full.op(WASM.END);
			full.op(WASM.END);
			full.op(WASM.END);
		}
		full.localGet(LOC.ITERS);

		return {
			meta: {
				endRip,
				secondPhysPage,
				byteLen: cursor,
				instrCount,
				isSelfLoop,
				usesXmm,
				usesYmm,
				usesAvx,
				targetRip: blockTargetRip,
				fallthroughRip: blockFallthroughRip,
				edgeGlobals,
			},
			codeSnapshot: codeBuf.slice(0, cursor),
		};
	}
}
