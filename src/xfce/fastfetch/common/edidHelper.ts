// fastfetch 2.71.0 src/common/edidHelper.h and src/common/impl/edidHelper.c.
// EDID is a byte string (one char per byte); bytes past its end read as 0,
// where C would read the rest of its fixed buffer.
import { FFstrbuf, ffStrbufAppendC, ffStrbufAppendF, ffStrbufAppendNS, ffStrbufClear, ffStrbufSetF, ffStrbufTrim } from './FFstrbuf';

const b = (edid: string, i: number): number => (i < edid.length ? edid.charCodeAt(i) & 0xff : 0);

export function ffEdidGetPhysicalResolution(edid: string): [number, number] {
	const dtd = 54;
	return [(((b(edid, dtd + 4) >> 4) << 8) | b(edid, dtd + 2)) >>> 0, (((b(edid, dtd + 7) >> 4) << 8) | b(edid, dtd + 5)) >>> 0];
}

// [width, height, refreshRate], or null when no detailed timing descriptor sets them
export function ffEdidGetPreferredResolutionAndRefreshRate(edid: string): [number, number, number] | null {
	for (let i = 0x36; i < 0x7e; i += 0x12) {
		if (b(edid, i) !== 0x00 && b(edid, i + 1) !== 0x00) {
			const hactive = b(edid, i + 2) + ((b(edid, i + 4) & 0xf0) << 4);
			const hblank = b(edid, i + 3) + ((b(edid, i + 4) & 0x0f) << 8);
			const vactive = b(edid, i + 5) + ((b(edid, i + 7) & 0xf0) << 4);
			const vblank = b(edid, i + 6) + ((b(edid, i + 7) & 0x0f) << 8);
			const pixclk = (b(edid, i + 1) << 8) | b(edid, i);
			return [hactive, vactive, pixclk * 10000 / (hactive + hblank) / (vactive + vblank)];
		}
	}
	return null;
}

export function ffEdidGetVendorAndModel(edid: string, result: FFstrbuf): void {
	ffStrbufAppendF(result, '%c%c%c%04X',
		((b(edid, 8) >> 2 & 0x1f) + 65 - 1) & 0xff,
		((((b(edid, 8) & 0x3) << 3) | ((b(edid, 9) & 0xe0) >> 5)) + 65 - 1) & 0xff,
		((b(edid, 9) & 0x1f) + 65 - 1) & 0xff,
		(b(edid, 10) + (b(edid, 11) << 8)) >>> 0);
}

export function ffEdidGetName(edid: string, name: FFstrbuf): boolean {
	for (let i = 0x36; i < 0x7e; i += 0x12) {
		if (b(edid, i) === 0x00) {
			if (b(edid, i + 3) === 0xfc) {
				for (let j = 0; j < 13; j++) {
					if (b(edid, i + 5 + j) === 0x0a) {
						ffStrbufAppendNS(name, j, edid.slice(i + 5, i + 5 + j));
						return true;
					}
				}
			}
		}
	}
	ffEdidGetVendorAndModel(edid, name);
	return false;
}

export function ffEdidGetPhysicalSize(edid: string): [number, number] {
	const dw = ((b(edid, 68) & 0xf0) << 4) + b(edid, 66);
	const dh = ((b(edid, 68) & 0x0f) << 8) + b(edid, 67);
	const bw = b(edid, 21) * 10;
	const bh = b(edid, 22) * 10;
	if (Math.abs(dw - bw) < 10 && Math.abs(dh - bh) < 10) return [dw, dh];
	return [bw, bh];
}

export function ffEdidGetManufactureDate(edid: string): [number, number] {
	if (b(edid, 17) > 0 && b(edid, 17) < 0xff) {
		const year = (b(edid, 17) + 1990) & 0xffff;
		let week = b(edid, 16);
		if (week === 0xff) week = 0;
		return [year, week];
	}
	return [0, 0];
}

export function ffEdidGetSerial(edid: string, result: FFstrbuf): boolean {
	for (const offset of [54, 72, 90, 108]) {
		if (b(edid, offset) === 0x00 && b(edid, offset + 1) === 0x00) {
			const tag = b(edid, offset + 3);
			if (tag === 0xff) {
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
		// uint8_t i: the index wraps at 256
		for (let i = 4; i < offset;) {
			const blkLen = b(edid, cta + i) & 0x1f;
			if (blkLen > 0) {
				const blkTag = (b(edid, cta + i) & 0xe0) >> 5;
				if (blkTag === 0x07) {
					const extendedTag = b(edid, cta + i + 1);
					if (extendedTag === 6 || extendedTag === 7) return true;
				}
			}
			i = (i + ((blkLen + 1) & 0xff)) & 0xff;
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
