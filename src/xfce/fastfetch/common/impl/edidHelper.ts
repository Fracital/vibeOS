// fastfetch 2.71.0 src/common/edidHelper.h and src/common/impl/edidHelper.c.
// EDID is a byte string (one char per byte); out parameters are returned.
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendNS, ffStrbufClear, ffStrbufSetF, ffStrbufTrim } from '../FFstrbuf';

const b = (edid: string, i: number): number => (edid.charCodeAt(i) || 0) & 0xff;

export function ffEdidGetPhysicalResolution(edid: string): { width: number; height: number } {
	const dtd = 54;
	return { width: ((b(edid, dtd + 4) >> 4) << 8) | b(edid, dtd + 2), height: ((b(edid, dtd + 7) >> 4) << 8) | b(edid, dtd + 5) };
}

// null when no descriptor block is a DTD (the outputs stay untouched)
export function ffEdidGetPreferredResolutionAndRefreshRate(edid: string): { width: number; height: number; refreshRate: number } | null {
	for (let i = 0x36; i < 0x7e; i += 0x12) {
		if (b(edid, i) !== 0x00 && b(edid, i + 1) !== 0x00) {
			const hactive = b(edid, i + 2) + ((b(edid, i + 4) & 0xf0) << 4);
			const hblank = b(edid, i + 3) + ((b(edid, i + 4) & 0x0f) << 8);
			const vactive = b(edid, i + 5) + ((b(edid, i + 7) & 0xf0) << 4);
			const vblank = b(edid, i + 6) + ((b(edid, i + 7) & 0x0f) << 8);
			const pixclk = (b(edid, i + 1) << 8) | b(edid, i);
			return { width: hactive, height: vactive, refreshRate: pixclk * 10000 / (hactive + hblank) / (vactive + vblank) };
		}
	}
	return null;
}

export function ffEdidGetVendorAndModel(edid: string, result: FFstrbuf): void {
	ffStrbufAppendF(result, '%c%c%c%04X', ((b(edid, 8) >> 2) & 0x1f) + 64, ((((b(edid, 8) & 0x3) << 3) | ((b(edid, 9) & 0xe0) >> 5)) + 64) & 0xff, ((b(edid, 9) & 0x1f) + 64) & 0xff, (b(edid, 10) + (b(edid, 11) << 8)) >>> 0);
}

export function ffEdidGetName(edid: string, name: FFstrbuf): boolean {
	for (let i = 0x36; i < 0x7e; i += 0x12) {
		if (b(edid, i) === 0x00) {
			if (b(edid, i + 3) === 0xfc) {
				for (let j = 0; j < 13; j++) {
					if (b(edid, i + 5 + j) === 0x0a) {
						ffStrbufAppendNS(name, j, edid.slice(i + 5));
						return true;
					}
				}
			}
		}
	}
	ffEdidGetVendorAndModel(edid, name);
	return false;
}

export function ffEdidGetPhysicalSize(edid: string): { width: number; height: number } {
	const dw = ((b(edid, 68) & 0xf0) << 4) + b(edid, 66);
	const dh = ((b(edid, 68) & 0x0f) << 8) + b(edid, 67);
	const bw = b(edid, 21) * 10;
	const bh = b(edid, 22) * 10;
	// Some monitors report invalid data in DTD (fastfetch #1406)
	if (Math.abs(dw - bw) < 10 && Math.abs(dh - bh) < 10) return { width: dw, height: dh };
	return { width: bw, height: bh };
}

export function ffEdidGetManufactureDate(edid: string): { year: number; week: number } {
	if (b(edid, 17) > 0 && b(edid, 17) < 0xff) {
		const week = b(edid, 16);
		return { year: b(edid, 17) + 1990, week: week === 0xff ? 0 : week };
	}
	return { year: 0, week: 0 };
}

export function ffEdidGetSerial(edid: string, result: FFstrbuf): boolean {
	for (const offset of [54, 72, 90, 108]) {
		if (b(edid, offset) === 0x00 && b(edid, offset + 1) === 0x00) {
			if (b(edid, offset + 3) === 0xff) {
				ffStrbufClear(result);
				for (let j = 0; j < 13; j++) {
					const ch = b(edid, offset + 5 + j);
					if (ch === 0x0a || ch === 0x00) break;
					ffStrbufAppendC(result, String.fromCharCode(ch));
				}
				ffStrbufTrim(result, ' ');
				if (result.length > 0) return true;
			}
		}
	}
	const intSerial = (b(edid, 12) | (b(edid, 13) << 8) | (b(edid, 14) << 16) | (b(edid, 15) << 24)) >>> 0;
	if (intSerial !== 0 && intSerial !== 0xffffffff) {
		ffStrbufSetF(result, '0x%08X', intSerial);
		return true;
	}
	return false;
}

export function ffEdidGetHdrCompatible(edid: string, length: number): boolean {
	if (length <= 128) return false;
	for (let cta = 128; cta < length; cta += 128) {
		if (b(edid, cta) !== 0x02) continue;
		if (b(edid, cta + 1) < 0x03) continue;
		const offset = b(edid, cta + 2);
		if (offset <= 4) continue;
		for (let i = 4; i < offset;) {
			const blkLen = b(edid, cta + i) & 0x1f;
			if (blkLen > 0) {
				const blkTag = (b(edid, cta + i) & 0xe0) >> 5;
				if (blkTag === 0x07) {
					const extendedTag = b(edid, cta + i + 1);
					if (extendedTag === 6 || extendedTag === 7) return true;
				}
			}
			i = (i + blkLen + 1) & 0xff;
		}
	}
	return false;
}

export function ffEdidIsValid(edid: string, length: number): boolean {
	if (length < 128 || length % 128 !== 0) return false;
	if (edid.slice(0, 8) !== '\x00\xff\xff\xff\xff\xff\xff\x00') return false;
	let sum = 0;
	for (let i = 0; i < 128; i++) sum = (sum + b(edid, i)) & 0xff;
	return sum === 0;
}
