// Windows cursor files as RGBA: .cur (an icon directory of DIB images with hot spots, as stored
// in C:\Windows\Cursors and in user32.dll CURSOR resources) and .ani (a RIFF ACON list of .cur
// frames with per-step rates and an optional step sequence). tooling/extract-windows-boot-assets.mjs
// turns the guest's own files into the PNGs and timing in public/vibedos-boot/cursors-<era>, and
// vibeDosHost.ts plays the animated ones.

export interface CursorImage {
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	// straight alpha, rows top down
	rgba: Uint8Array;
}

export interface AniCursor {
	// distinct images in file order
	frames: CursorImage[];
	// one entry per displayed step: the frame shown and how long, in jiffies (1/60 s)
	sequence: number[];
	rates: number[];
	// anih iDispRate, the rate of a step without its own entry in 'rate'
	defaultRate: number;
}

const rd16 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8);
const rd32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const fourcc = (b: Uint8Array, o: number): string => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

// A DIB with doubled height (color rows, then the 1 bpp AND mask), as stored in a .cur entry and
// a CURSOR resource. 32 bpp carries its own alpha; when every alpha byte is 0 the AND mask
// decides, as in GDI. For 1, 4 and 8 bpp, AND 1 with color 0 is transparent and AND 0 takes the
// palette color; AND 1 with another color inverts the screen, which a CSS cursor cannot do, so
// it is drawn black (the I-beam and the cross are such cursors).
export function decodeCursorDib(b: Uint8Array, off: number, hotX: number, hotY: number): CursorImage {
	const headerSize = rd32(b, off);
	const width = rd32(b, off + 4) | 0;
	const height = (rd32(b, off + 8) | 0) >> 1;
	const bpp = rd16(b, off + 14);
	if (width <= 0 || height <= 0 || width > 256 || height > 256) throw new Error(`bad cursor size ${width}x${height}`);
	const rgba = new Uint8Array(width * height * 4);
	const used = bpp <= 8 ? rd32(b, off + 32) || 1 << bpp : 0;
	const palette = off + headerSize;
	const xorAt = palette + used * 4;
	const xorStride = Math.ceil((width * bpp) / 32) * 4;
	const andAt = xorAt + xorStride * height;
	const andStride = Math.ceil(width / 32) * 4;
	const andBit = (x: number, row: number): number => {
		const at = andAt + row * andStride + (x >> 3);
		return at < b.length ? (b[at] >> (7 - (x & 7))) & 1 : 0;
	};
	if (bpp === 32) {
		let anyAlpha = false;
		for (let i = 0; i < width * height; i++) {
			if (b[xorAt + i * 4 + 3] !== 0) {
				anyAlpha = true;
				break;
			}
		}
		for (let y = 0; y < height; y++) {
			const row = height - 1 - y;
			for (let x = 0; x < width; x++) {
				const s = xorAt + row * xorStride + x * 4;
				const d = (y * width + x) * 4;
				rgba[d] = b[s + 2];
				rgba[d + 1] = b[s + 1];
				rgba[d + 2] = b[s];
				rgba[d + 3] = anyAlpha ? b[s + 3] : andBit(x, row) ? 0 : 255;
			}
		}
		return { width, height, hotX, hotY, rgba };
	}
	if (bpp !== 1 && bpp !== 4 && bpp !== 8) throw new Error(`${bpp} bpp cursors are not handled`);
	for (let y = 0; y < height; y++) {
		const row = height - 1 - y;
		for (let x = 0; x < width; x++) {
			const bit = (x * bpp) & 7;
			const index = (b[xorAt + row * xorStride + ((x * bpp) >> 3)] >> (8 - bpp - bit)) & ((1 << bpp) - 1);
			const and = andBit(x, row);
			const p = palette + index * 4;
			const colored = b[p] | b[p + 1] | b[p + 2];
			if (and && !colored) continue;
			const d = (y * width + x) * 4;
			if (!and) {
				rgba[d] = b[p + 2];
				rgba[d + 1] = b[p + 1];
				rgba[d + 2] = b[p];
			}
			rgba[d + 3] = 255;
		}
	}
	return { width, height, hotX, hotY, rgba };
}

export interface CursorDirEntry {
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	bpp: number;
	offset: number;
	png: boolean;
}

// the directory of a .cur file (type 2; entries carry the hot spot in place of planes and bpp)
export function readCursorDirectory(b: Uint8Array, base = 0): CursorDirEntry[] {
	if (rd16(b, base) !== 0 || (rd16(b, base + 2) !== 2 && rd16(b, base + 2) !== 1)) throw new Error('not a cursor file');
	const count = rd16(b, base + 4);
	const out: CursorDirEntry[] = [];
	for (let i = 0; i < count; i++) {
		const e = base + 6 + i * 16;
		const offset = base + rd32(b, e + 12);
		const png = rd32(b, offset) === 0x474e5089;
		out.push({
			width: b[e] || 256,
			height: b[e + 1] || 256,
			hotX: rd16(b, e + 4),
			hotY: rd16(b, e + 6),
			bpp: png ? 32 : rd16(b, offset + 14),
			offset,
			png,
		});
	}
	return out;
}

// The image win32k picks for a size (32 at 96 DPI): that size at the deepest color depth, else
// the smallest larger one, else the largest. Hot spots of 0xffff (two Windows 7 _xl files have
// them) are clamped into the image.
export function decodeCursorFile(b: Uint8Array, size = 32, base = 0): CursorImage {
	const entries = readCursorDirectory(b, base).filter((e) => !e.png);
	if (entries.length === 0) throw new Error('no DIB cursor image');
	const score = (e: CursorDirEntry): number => {
		const d = e.width === size ? 0 : e.width > size ? e.width - size : 1000 + size - e.width;
		return d * 64 - e.bpp;
	};
	const pick = entries.reduce((a, e) => (score(e) < score(a) ? e : a));
	const img = decodeCursorDib(b, pick.offset, pick.hotX, pick.hotY);
	img.hotX = Math.min(img.hotX, img.width - 1);
	img.hotY = Math.min(img.hotY, img.height - 1);
	return img;
}

// RIFF 'ACON': 'anih' (cbSize, nFrames, nSteps, cx, cy, bpp, planes, iDispRate, flags; flag 1:
// frames are cursor files, flag 2: a 'seq ' chunk orders the steps), optional 'rate' and 'seq '
// with one dword per step, and LIST 'fram' holding one 'icon' chunk per frame.
export function parseAniCursor(b: Uint8Array, size = 32): AniCursor {
	if (fourcc(b, 0) !== 'RIFF' || fourcc(b, 8) !== 'ACON') throw new Error('not an animated cursor');
	const end = Math.min(b.length, 8 + rd32(b, 4));
	let nFrames = 0;
	let nSteps = 0;
	let defaultRate = 10;
	let rates: number[] | null = null;
	let seq: number[] | null = null;
	const frames: CursorImage[] = [];
	const walk = (from: number, to: number): void => {
		let p = from;
		while (p + 8 <= to) {
			const id = fourcc(b, p);
			const len = rd32(b, p + 4);
			const data = p + 8;
			if (id === 'anih') {
				nFrames = rd32(b, data + 4);
				nSteps = rd32(b, data + 8);
				defaultRate = rd32(b, data + 28) || defaultRate;
			} else if (id === 'rate' || id === 'seq ') {
				const list: number[] = [];
				for (let i = 0; i + 4 <= len; i += 4) list.push(rd32(b, data + i));
				if (id === 'rate') rates = list;
				else seq = list;
			} else if (id === 'LIST' && fourcc(b, data) === 'fram') {
				walk(data + 4, Math.min(to, data + len));
			} else if (id === 'icon') {
				frames.push(decodeCursorFile(b, size, data));
			}
			p = data + len + (len & 1);
		}
	};
	walk(12, end);
	if (frames.length === 0) throw new Error('animated cursor without frames');
	if (nFrames === 0) nFrames = frames.length;
	if (nSteps === 0) nSteps = seq ? (seq as number[]).length : frames.length;
	const sequence: number[] = [];
	const stepRates: number[] = [];
	for (let i = 0; i < nSteps; i++) {
		const f = seq ? (seq as number[])[i] ?? i : i;
		sequence.push(Math.min(frames.length - 1, f));
		stepRates.push((rates ? (rates as number[])[i] : 0) || defaultRate);
	}
	return { frames, sequence, rates: stepRates, defaultRate };
}
