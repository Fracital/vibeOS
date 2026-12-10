// SSE and SSE2 opcode decoder for Cpu16 (0F two-byte opcode space).
// Dispatches to SimdUnit (src/dos/sse2.ts) using exact memory operand widths
// (4 bytes for scalar SS/MOVD, 8 bytes for scalar SD/MOVQ/MOVLP/MOVHP, 16 bytes for packed XMM)
// so accesses near page boundaries never trigger spurious page faults.

import type { SimdUnit, XmmSource } from './sse2';

export interface Sse2ModRm {
	mod: number;
	reg: number;
	rm: number;
	segIdx: number;
	off: number;
}

export interface Sse2Host {
	readonly simd: SimdUnit;
	decodeModRm(): Sse2ModRm;
	fetch8(): number;
	readMem32(segIdx: number, off: number): number;
	writeMem32(segIdx: number, off: number, val: number): void;
	getReg32(idx: number): number;
	setReg32(idx: number, val: number): void;
	setCmpFlags(zf: boolean, pf: boolean, cf: boolean): void;
	readRm32(m: Sse2ModRm): number;
	writeRm32(m: Sse2ModRm, val: number): void;
	// For MASKMOVDQU (66 0F F7): writes masked bytes to [DS/override:EDI]
	writeMem8(segIdx: number, off: number, val: number): void;
	getDefaultDataSeg(): number;
	getEdi(): number;
}

function readMem64ToScratch(host: Sse2Host, m: Sse2ModRm): Uint8Array {
	const buf = host.simd.srcU8;
	const dv = new DataView(buf.buffer, buf.byteOffset, 16);
	dv.setUint32(0, host.readMem32(m.segIdx, m.off) >>> 0, true);
	dv.setUint32(4, host.readMem32(m.segIdx, (m.off + 4) >>> 0) >>> 0, true);
	dv.setUint32(8, 0, true);
	dv.setUint32(12, 0, true);
	return buf;
}

function readMem32ToScratch(host: Sse2Host, m: Sse2ModRm): Uint8Array {
	const buf = host.simd.srcU8;
	const dv = new DataView(buf.buffer, buf.byteOffset, 16);
	dv.setUint32(0, host.readMem32(m.segIdx, m.off) >>> 0, true);
	dv.setUint32(4, 0, true);
	dv.setUint32(8, 0, true);
	dv.setUint32(12, 0, true);
	return buf;
}

function readMem128ToScratch(host: Sse2Host, m: Sse2ModRm): Uint8Array {
	const buf = host.simd.srcU8;
	const dv = new DataView(buf.buffer, buf.byteOffset, 16);
	dv.setUint32(0, host.readMem32(m.segIdx, m.off) >>> 0, true);
	dv.setUint32(4, host.readMem32(m.segIdx, (m.off + 4) >>> 0) >>> 0, true);
	dv.setUint32(8, host.readMem32(m.segIdx, (m.off + 8) >>> 0) >>> 0, true);
	dv.setUint32(12, host.readMem32(m.segIdx, (m.off + 12) >>> 0) >>> 0, true);
	return buf;
}

function writeMem128FromXmm(host: Sse2Host, m: Sse2ModRm, xmmReg: number): void {
	const u32 = host.simd.xmmU32;
	const base = (xmmReg & 7) << 2;
	host.writeMem32(m.segIdx, m.off, u32[base] >>> 0);
	host.writeMem32(m.segIdx, (m.off + 4) >>> 0, u32[base + 1] >>> 0);
	host.writeMem32(m.segIdx, (m.off + 8) >>> 0, u32[base + 2] >>> 0);
	host.writeMem32(m.segIdx, (m.off + 12) >>> 0, u32[base + 3] >>> 0);
}

function readSrc128(host: Sse2Host, m: Sse2ModRm): XmmSource {
	return m.mod === 3 ? m.rm : readMem128ToScratch(host, m);
}

function readSrc64(host: Sse2Host, m: Sse2ModRm): XmmSource {
	return m.mod === 3 ? m.rm : readMem64ToScratch(host, m);
}

function readSrc32(host: Sse2Host, m: Sse2ModRm): XmmSource {
	return m.mod === 3 ? m.rm : readMem32ToScratch(host, m);
}

function readMemU64(host: Sse2Host, m: Sse2ModRm): bigint {
	const lo = BigInt(host.readMem32(m.segIdx, m.off) >>> 0);
	const hi = BigInt(host.readMem32(m.segIdx, (m.off + 4) >>> 0) >>> 0);
	return lo | (hi << 32n);
}

function writeMemU64(host: Sse2Host, m: Sse2ModRm, val: bigint): void {
	host.writeMem32(m.segIdx, m.off, Number(val & 0xFFFFFFFFn) >>> 0);
	host.writeMem32(m.segIdx, (m.off + 4) >>> 0, Number((val >> 32n) & 0xFFFFFFFFn) >>> 0);
}

// Returns true if the 0F opcode was decoded and executed as an SSE/SSE2/MMX instruction,
// or false if the caller should continue checking other 0F opcodes / raise #UD.
export function execSse2Opcode0F(
	host: Sse2Host,
	op2: number,
	prefix: 0 | 0x66 | 0xF2 | 0xF3,
): boolean {
	const simd = host.simd;

	switch (op2) {
		// MOVUPS / MOVUPD / MOVSS / MOVSD (load: xmm, xmm/m)
		case 0x10: {
			const m = host.decodeModRm();
			if (prefix === 0xF3) {
				simd.movss(m.reg, readSrc32(host, m), m.mod !== 3);
			} else if (prefix === 0xF2) {
				simd.movsd(m.reg, readSrc64(host, m), m.mod !== 3);
			} else if (prefix === 0x66) {
				simd.movupd(m.reg, readSrc128(host, m));
			} else {
				simd.movups(m.reg, readSrc128(host, m));
			}
			return true;
		}

		// MOVUPS / MOVUPD / MOVSS / MOVSD (store: xmm/m, xmm)
		case 0x11: {
			const m = host.decodeModRm();
			if (m.mod === 3) {
				if (prefix === 0xF3) simd.movss(m.rm, m.reg, false);
				else if (prefix === 0xF2) simd.movsd(m.rm, m.reg, false);
				else if (prefix === 0x66) simd.movupd(m.rm, m.reg);
				else simd.movups(m.rm, m.reg);
			} else {
				const base = (m.reg & 7) << 2;
				if (prefix === 0xF3) {
					host.writeMem32(m.segIdx, m.off, simd.xmmU32[base] >>> 0);
				} else if (prefix === 0xF2) {
					host.writeMem32(m.segIdx, m.off, simd.xmmU32[base] >>> 0);
					host.writeMem32(m.segIdx, (m.off + 4) >>> 0, simd.xmmU32[base + 1] >>> 0);
				} else {
					writeMem128FromXmm(host, m, m.reg);
				}
			}
			return true;
		}

		// MOVLPS / MOVHLPS / MOVLPD (0F 12)
		case 0x12: {
			const m = host.decodeModRm();
			if (prefix === 0x66) {
				if (m.mod === 3) return false;
				simd.movlpd(m.reg, readMemU64(host, m));
			} else if (prefix === 0) {
				if (m.mod === 3) simd.movhlps(m.reg, m.rm);
				else simd.movlps(m.reg, readMemU64(host, m));
			} else {
				return false;
			}
			return true;
		}

		// MOVLPS / MOVLPD m64, xmm (0F 13)
		case 0x13: {
			const m = host.decodeModRm();
			if (m.mod === 3) return false;
			writeMemU64(host, m, simd.movqToGpr(m.reg));
			return true;
		}

		// UNPCKLPS / UNPCKLPD (0F 14)
		case 0x14: {
			const m = host.decodeModRm();
			const src = readSrc128(host, m);
			if (prefix === 0x66) simd.unpcklpd(m.reg, src);
			else simd.unpcklps(m.reg, src);
			return true;
		}

		// UNPCKHPS / UNPCKHPD (0F 15)
		case 0x15: {
			const m = host.decodeModRm();
			const src = readSrc128(host, m);
			if (prefix === 0x66) simd.unpckhpd(m.reg, src);
			else simd.unpckhps(m.reg, src);
			return true;
		}

		// MOVHPS / MOVLHPS / MOVHPD (0F 16)
		case 0x16: {
			const m = host.decodeModRm();
			if (prefix === 0x66) {
				if (m.mod === 3) return false;
				simd.movhpd(m.reg, readMemU64(host, m));
			} else if (prefix === 0) {
				if (m.mod === 3) simd.movlhps(m.reg, m.rm);
				else simd.movhps(m.reg, readMemU64(host, m));
			} else {
				return false;
			}
			return true;
		}

		// MOVHPS / MOVHPD m64, xmm (0F 17)
		case 0x17: {
			const m = host.decodeModRm();
			if (m.mod === 3) return false;
			const base = (m.reg & 7) << 2;
			host.writeMem32(m.segIdx, m.off, simd.xmmU32[base + 2] >>> 0);
			host.writeMem32(m.segIdx, (m.off + 4) >>> 0, simd.xmmU32[base + 3] >>> 0);
			return true;
		}

		// PREFETCH / Hint NOPs (0F 18 .. 0F 1F)
		case 0x18: case 0x19: case 0x1A: case 0x1B:
		case 0x1C: case 0x1D: case 0x1E: case 0x1F: {
			host.decodeModRm();
			return true;
		}

		// MOVAPS / MOVAPD (load: 0F 28)
		case 0x28: {
			const m = host.decodeModRm();
			const src = readSrc128(host, m);
			if (prefix === 0x66) simd.movapd(m.reg, src);
			else simd.movaps(m.reg, src);
			return true;
		}

		// MOVAPS / MOVAPD (store: 0F 29) & MOVNTPS / MOVNTPD (0F 2B)
		case 0x29:
		case 0x2B: {
			const m = host.decodeModRm();
			if (m.mod === 3) {
				if (prefix === 0x66) simd.movapd(m.rm, m.reg);
				else simd.movaps(m.rm, m.reg);
			} else {
				writeMem128FromXmm(host, m, m.reg);
			}
			return true;
		}

		// CVTSI2SS (F3), CVTSI2SD (F2) (0F 2A)
		case 0x2A: {
			const m = host.decodeModRm();
			if (prefix === 0xF3) {
				simd.cvtsi2ss(m.reg, host.readRm32(m) | 0);
				return true;
			}
			if (prefix === 0xF2) {
				simd.cvtsi2sd(m.reg, host.readRm32(m) | 0);
				return true;
			}
			return false;
		}

		// CVTTSS2SI (F3), CVTTSD2SI (F2) (0F 2C)
		case 0x2C: {
			const m = host.decodeModRm();
			if (prefix === 0xF3) {
				const val = simd.cvttss2si(readSrc32(host, m), false);
				host.setReg32(m.reg, Number(val & 0xFFFFFFFFn) >>> 0);
				return true;
			}
			if (prefix === 0xF2) {
				const val = simd.cvttsd2si(readSrc64(host, m), false);
				host.setReg32(m.reg, Number(val & 0xFFFFFFFFn) >>> 0);
				return true;
			}
			return false;
		}

		// CVTSS2SI (F3), CVTSD2SI (F2) (0F 2D)
		case 0x2D: {
			const m = host.decodeModRm();
			if (prefix === 0xF3) {
				const val = simd.cvtss2si(readSrc32(host, m), false);
				host.setReg32(m.reg, Number(val & 0xFFFFFFFFn) >>> 0);
				return true;
			}
			if (prefix === 0xF2) {
				const val = simd.cvtsd2si(readSrc64(host, m), false);
				host.setReg32(m.reg, Number(val & 0xFFFFFFFFn) >>> 0);
				return true;
			}
			return false;
		}

		// UCOMISS / UCOMISD (0F 2E) and COMISS / COMISD (0F 2F)
		case 0x2E:
		case 0x2F: {
			const m = host.decodeModRm();
			const f = prefix === 0x66
				? (op2 === 0x2E ? simd.ucomisd(m.reg, readSrc64(host, m)) : simd.comisd(m.reg, readSrc64(host, m)))
				: (op2 === 0x2E ? simd.ucomiss(m.reg, readSrc32(host, m)) : simd.comiss(m.reg, readSrc32(host, m)));
			host.setCmpFlags(f.zf, f.pf, f.cf);
			return true;
		}

		// MOVMSKPS / MOVMSKPD (0F 50)
		case 0x50: {
			const m = host.decodeModRm();
			const mask = prefix === 0x66 ? simd.movmskpd(m.rm) : simd.movmskps(m.rm);
			host.setReg32(m.reg, mask >>> 0);
			return true;
		}

		// SQRT / RSQRT / RCP / AND / ANDN / OR / XOR / ADD / MUL / CVT / SUB / MIN / DIV / MAX (0F 51..5F)
		case 0x51: case 0x52: case 0x53: case 0x54: case 0x55:
		case 0x56: case 0x57: case 0x58: case 0x59: case 0x5A:
		case 0x5B: case 0x5C: case 0x5D: case 0x5E: case 0x5F: {
			const m = host.decodeModRm();
			const src = prefix === 0xF3
				? readSrc32(host, m)
				: prefix === 0xF2
					? readSrc64(host, m)
					: readSrc128(host, m);
			switch (op2) {
				case 0x51:
					if (prefix === 0xF3) simd.sqrtss(m.reg, src);
					else if (prefix === 0xF2) simd.sqrtsd(m.reg, src);
					else if (prefix === 0x66) simd.sqrtpd(m.reg, src);
					else simd.sqrtps(m.reg, src);
					return true;
				case 0x52:
					if (prefix === 0xF3) simd.rsqrtss(m.reg, src);
					else simd.rsqrtps(m.reg, src);
					return true;
				case 0x53:
					if (prefix === 0xF3) simd.rcpss(m.reg, src);
					else simd.rcpps(m.reg, src);
					return true;
				case 0x54:
					if (prefix === 0x66) simd.andpd(m.reg, src);
					else simd.andps(m.reg, src);
					return true;
				case 0x55:
					if (prefix === 0x66) simd.andnpd(m.reg, src);
					else simd.andnps(m.reg, src);
					return true;
				case 0x56:
					if (prefix === 0x66) simd.orpd(m.reg, src);
					else simd.orps(m.reg, src);
					return true;
				case 0x57:
					if (prefix === 0x66) simd.xorpd(m.reg, src);
					else simd.xorps(m.reg, src);
					return true;
				case 0x58:
					if (prefix === 0xF3) simd.addss(m.reg, src);
					else if (prefix === 0xF2) simd.addsd(m.reg, src);
					else if (prefix === 0x66) simd.addpd(m.reg, src);
					else simd.addps(m.reg, src);
					return true;
				case 0x59:
					if (prefix === 0xF3) simd.mulss(m.reg, src);
					else if (prefix === 0xF2) simd.mulsd(m.reg, src);
					else if (prefix === 0x66) simd.mulpd(m.reg, src);
					else simd.mulps(m.reg, src);
					return true;
				case 0x5A:
					if (prefix === 0xF3) simd.cvtss2sd(m.reg, src);
					else if (prefix === 0xF2) simd.cvtsd2ss(m.reg, src);
					else if (prefix === 0x66) simd.cvtpd2ps(m.reg, src);
					else simd.cvtps2pd(m.reg, readSrc64(host, m));
					return true;
				case 0x5B:
					if (prefix === 0xF3) simd.cvttps2dq(m.reg, readSrc128(host, m));
					else if (prefix === 0x66) simd.cvtps2dq(m.reg, src);
					else simd.cvtdq2ps(m.reg, src);
					return true;
				case 0x5C:
					if (prefix === 0xF3) simd.subss(m.reg, src);
					else if (prefix === 0xF2) simd.subsd(m.reg, src);
					else if (prefix === 0x66) simd.subpd(m.reg, src);
					else simd.subps(m.reg, src);
					return true;
				case 0x5D:
					if (prefix === 0xF3) simd.minss(m.reg, src);
					else if (prefix === 0xF2) simd.minsd(m.reg, src);
					else if (prefix === 0x66) simd.minpd(m.reg, src);
					else simd.minps(m.reg, src);
					return true;
				case 0x5E:
					if (prefix === 0xF3) simd.divss(m.reg, src);
					else if (prefix === 0xF2) simd.divsd(m.reg, src);
					else if (prefix === 0x66) simd.divpd(m.reg, src);
					else simd.divps(m.reg, src);
					return true;
				case 0x5F:
					if (prefix === 0xF3) simd.maxss(m.reg, src);
					else if (prefix === 0xF2) simd.maxsd(m.reg, src);
					else if (prefix === 0x66) simd.maxpd(m.reg, src);
					else simd.maxps(m.reg, src);
					return true;
			}
			return false;
		}

		// Packed integer unpack / pack / compare (0F 60..6B = 64-bit MMX when prefix===0, 66 0F 60..6D = 128-bit SSE2)
		case 0x60: { const m = host.decodeModRm(); simd.punpcklbw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x61: { const m = host.decodeModRm(); simd.punpcklwd(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x62: { const m = host.decodeModRm(); simd.punpckldq(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x63: { const m = host.decodeModRm(); simd.packsswb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x64: { const m = host.decodeModRm(); simd.pcmpgtb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x65: { const m = host.decodeModRm(); simd.pcmpgtw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x66: { const m = host.decodeModRm(); simd.pcmpgtd(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x67: { const m = host.decodeModRm(); simd.packuswb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x68: { const m = host.decodeModRm(); simd.punpckhbw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x69: { const m = host.decodeModRm(); simd.punpckhwd(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x6A: { const m = host.decodeModRm(); simd.punpckhdq(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x6B: { const m = host.decodeModRm(); simd.packssdw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x6C: { const m = host.decodeModRm(); simd.punpcklqdq(m.reg, readSrc128(host, m)); return true; }
		case 0x6D: { const m = host.decodeModRm(); simd.punpckhqdq(m.reg, readSrc128(host, m)); return true; }

		// MOVD mm/xmm, r/m32 (0F 6E / 66 0F 6E)
		case 0x6E: {
			const m = host.decodeModRm();
			simd.movdFromGpr(m.reg, host.readRm32(m));
			return true;
		}

		// MOVQ mm, mm/m64 (0F 6F), MOVDQA (66 0F 6F), MOVDQU (F3 0F 6F)
		case 0x6F: {
			const m = host.decodeModRm();
			if (prefix === 0) {
				simd.movq(m.reg, readSrc64(host, m));
			} else if (prefix === 0xF3) {
				simd.movdqu(m.reg, readSrc128(host, m));
			} else {
				simd.movdqa(m.reg, readSrc128(host, m));
			}
			return true;
		}

		// PSHUFW (0F 70, 64-bit MMX), PSHUFD (66), PSHUFHW (F3), PSHUFLW (F2)
		case 0x70: {
			const m = host.decodeModRm();
			const src = prefix === 0 ? readSrc64(host, m) : readSrc128(host, m);
			const imm = host.fetch8();
			if (prefix === 0) simd.pshuflw(m.reg, src, imm);
			else if (prefix === 0xF3) simd.pshufhw(m.reg, src, imm);
			else if (prefix === 0xF2) simd.pshuflw(m.reg, src, imm);
			else simd.pshufd(m.reg, src, imm);
			return true;
		}

		// Shift immediate groups: 0F 71 (W), 0F 72 (D), 0F 73 (Q/DQ)
		case 0x71: {
			const m = host.decodeModRm();
			const imm = host.fetch8();
			if (m.reg === 2) simd.psrlw(m.rm, imm);
			else if (m.reg === 4) simd.psraw(m.rm, imm);
			else if (m.reg === 6) simd.psllw(m.rm, imm);
			else return false;
			return true;
		}
		case 0x72: {
			const m = host.decodeModRm();
			const imm = host.fetch8();
			if (m.reg === 2) simd.psrld(m.rm, imm);
			else if (m.reg === 4) simd.psrad(m.rm, imm);
			else if (m.reg === 6) simd.pslld(m.rm, imm);
			else return false;
			return true;
		}
		case 0x73: {
			const m = host.decodeModRm();
			const imm = host.fetch8();
			if (m.reg === 2) simd.psrlq(m.rm, imm);
			else if (m.reg === 3) simd.psrldq(m.rm, imm);
			else if (m.reg === 6) simd.psllq(m.rm, imm);
			else if (m.reg === 7) simd.pslldq(m.rm, imm);
			else return false;
			return true;
		}

		// PCMPEQB/W/D (0F 74..76: 64-bit MMX when prefix===0, 128-bit SSE2 when 0x66)
		case 0x74: { const m = host.decodeModRm(); simd.pcmpeqb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x75: { const m = host.decodeModRm(); simd.pcmpeqw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0x76: { const m = host.decodeModRm(); simd.pcmpeqd(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }

		// EMMS (0F 77)
		case 0x77:
			return true;

		// MOVD r/m32, mm/xmm (0F 7E / 66 0F 7E) / MOVQ xmm, xmm/m64 (F3 0F 7E)
		case 0x7E: {
			const m = host.decodeModRm();
			if (prefix === 0xF3) {
				simd.movq(m.reg, readSrc64(host, m));
			} else {
				host.writeRm32(m, simd.movdToGpr(m.reg));
			}
			return true;
		}

		// MOVQ mm/m64, mm (0F 7F) / MOVDQA / MOVDQU store (66/F3 0F 7F)
		case 0x7F: {
			const m = host.decodeModRm();
			if (m.mod === 3) {
				if (prefix === 0) simd.movq(m.rm, m.reg);
				else if (prefix === 0xF3) simd.movdqu(m.rm, m.reg);
				else simd.movdqa(m.rm, m.reg);
			} else if (prefix === 0) {
				writeMemU64(host, m, simd.movqToGpr(m.reg));
			} else {
				writeMem128FromXmm(host, m, m.reg);
			}
			return true;
		}

		// CMPPS / CMPPD / CMPSS / CMPSD (0F C2)
		case 0xC2: {
			const m = host.decodeModRm();
			const src = prefix === 0xF3 ? readSrc32(host, m) : prefix === 0xF2 ? readSrc64(host, m) : readSrc128(host, m);
			const imm = host.fetch8();
			if (prefix === 0xF3) simd.cmpss(m.reg, src, imm);
			else if (prefix === 0xF2) simd.cmpsd(m.reg, src, imm);
			else if (prefix === 0x66) simd.cmppd(m.reg, src, imm);
			else simd.cmpps(m.reg, src, imm);
			return true;
		}

		// MOVNTI m32, r32 (0F C3)
		case 0xC3: {
			const m = host.decodeModRm();
			host.writeRm32(m, host.getReg32(m.reg));
			return true;
		}

		// PINSRW (66 0F C4)
		case 0xC4: {
			const m = host.decodeModRm();
			const val = host.readRm32(m) & 0xFFFF;
			const imm = host.fetch8() & 7;
			simd.xmmU16[((m.reg & 7) << 3) + imm] = val;
			return true;
		}

		// PEXTRW (66 0F C5)
		case 0xC5: {
			const m = host.decodeModRm();
			const imm = host.fetch8() & 7;
			host.setReg32(m.reg, simd.xmmU16[((m.rm & 7) << 3) + imm] & 0xFFFF);
			return true;
		}

		// SHUFPS / SHUFPD (0F C6)
		case 0xC6: {
			const m = host.decodeModRm();
			const src = readSrc128(host, m);
			const imm = host.fetch8();
			if (prefix === 0x66) simd.shufpd(m.reg, src, imm);
			else simd.shufps(m.reg, src, imm);
			return true;
		}

		// Packed shifts, arithmetic, logical, conversions (0F D1..FF: 64-bit MMX when prefix===0, 128-bit SSE2 when 0x66)
		case 0xD1: { const m = host.decodeModRm(); simd.psrlwXmm(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xD2: { const m = host.decodeModRm(); simd.psrldXmm(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xD3: { const m = host.decodeModRm(); simd.psrlqXmm(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xD4: { const m = host.decodeModRm(); simd.paddq(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xD5: { const m = host.decodeModRm(); simd.pmullw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }

		// MOVQ xmm/m64, xmm (66 0F D6)
		case 0xD6: {
			const m = host.decodeModRm();
			if (m.mod === 3) {
				simd.movq(m.rm, m.reg);
			} else {
				writeMemU64(host, m, simd.movqToGpr(m.reg));
			}
			return true;
		}

		// PMOVMSKB r32, mm/xmm (0F D7 / 66 0F D7)
		case 0xD7: {
			const m = host.decodeModRm();
			const bits = simd.pmovmskb(m.rm) >>> 0;
			host.setReg32(m.reg, prefix === 0x66 ? bits : (bits & 0xFF));
			return true;
		}

		case 0xD8: { const m = host.decodeModRm(); simd.psubusb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xD9: { const m = host.decodeModRm(); simd.psubusw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xDA: { const m = host.decodeModRm(); simd.pminub(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xDB: { const m = host.decodeModRm(); simd.pand(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xDC: { const m = host.decodeModRm(); simd.paddusb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xDD: { const m = host.decodeModRm(); simd.paddusw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xDE: { const m = host.decodeModRm(); simd.pmaxub(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xDF: { const m = host.decodeModRm(); simd.pandn(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xE0: { const m = host.decodeModRm(); simd.pavgb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xE1: { const m = host.decodeModRm(); simd.psrawXmm(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xE2: { const m = host.decodeModRm(); simd.psradXmm(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xE3: { const m = host.decodeModRm(); simd.pavgw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xE4: { const m = host.decodeModRm(); simd.pmulhuw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xE5: { const m = host.decodeModRm(); simd.pmulhw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }

		// CVTTPD2DQ (66), CVTDQ2PD (F3), CVTPD2DQ (F2) (0F E6)
		case 0xE6: {
			const m = host.decodeModRm();
			if (prefix === 0xF3) simd.cvtdq2pd(m.reg, readSrc64(host, m));
			else if (prefix === 0xF2) simd.cvtpd2dq(m.reg, readSrc128(host, m));
			else simd.cvttpd2dq(m.reg, readSrc128(host, m));
			return true;
		}

		// MOVNTQ m64, mm (0F E7) / MOVNTDQ m128, xmm (66 0F E7)
		case 0xE7: {
			const m = host.decodeModRm();
			if (m.mod === 3) return false;
			if (prefix === 0) writeMemU64(host, m, simd.movqToGpr(m.reg));
			else writeMem128FromXmm(host, m, m.reg);
			return true;
		}

		case 0xE8: { const m = host.decodeModRm(); simd.psubsb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xE9: { const m = host.decodeModRm(); simd.psubsw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xEA: { const m = host.decodeModRm(); simd.pminsw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xEB: { const m = host.decodeModRm(); simd.por(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xEC: { const m = host.decodeModRm(); simd.paddsb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xED: { const m = host.decodeModRm(); simd.paddsw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xEE: { const m = host.decodeModRm(); simd.pmaxsw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xEF: { const m = host.decodeModRm(); simd.pxor(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xF1: { const m = host.decodeModRm(); simd.psllwXmm(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xF2: { const m = host.decodeModRm(); simd.pslldXmm(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xF3: { const m = host.decodeModRm(); simd.psllqXmm(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xF4: { const m = host.decodeModRm(); simd.pmuludq(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xF5: { const m = host.decodeModRm(); simd.pmaddwd(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xF6: { const m = host.decodeModRm(); simd.psadbw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }

		// MASKMOVQ mm1, mm2 (0F F7, 8 bytes) / MASKMOVDQU xmm1, xmm2 (66 0F F7, 16 bytes)
		case 0xF7: {
			const m = host.decodeModRm();
			const srcOff = (m.reg & 7) << 4;
			const maskOff = (m.rm & 7) << 4;
			const seg = host.getDefaultDataSeg();
			const edi = host.getEdi();
			const len = prefix === 0x66 ? 16 : 8;
			for (let i = 0; i < len; i++) {
				if ((simd.xmmU8[maskOff + i] & 0x80) !== 0) {
					host.writeMem8(seg, (edi + i) >>> 0, simd.xmmU8[srcOff + i]);
				}
			}
			return true;
		}

		case 0xF8: { const m = host.decodeModRm(); simd.psubb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xF9: { const m = host.decodeModRm(); simd.psubw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xFA: { const m = host.decodeModRm(); simd.psubd(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xFB: { const m = host.decodeModRm(); simd.psubq(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xFC: { const m = host.decodeModRm(); simd.paddb(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xFD: { const m = host.decodeModRm(); simd.paddw(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }
		case 0xFE: { const m = host.decodeModRm(); simd.paddd(m.reg, prefix === 0x66 ? readSrc128(host, m) : readSrc64(host, m)); return true; }

		default:
			return false;
	}
}
