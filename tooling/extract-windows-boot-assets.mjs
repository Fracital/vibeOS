#!/usr/bin/env -S node --experimental-transform-types
// Extracts the Windows boot screen assets used by src/dom/vibebox/osBootSplash.ts from the
// vibeBox guest disk images, and records the real boot screens the guests draw so the
// splash positions, sequences and timings can be checked against them.
//
// Three steps, each writing into a work directory (default /tmp/vibeos-boot-assets):
//
//   files    reads the boot binaries from the hosted raw disk images over HTTP Range
//            requests (NTFS, including WOF CompactOS files, which Tiny 10 uses; the LZX
//            and XPRESS chunks are decompressed with libwim through python3 ctypes) and
//            unpacks their resources with 7z: bootres.dll (Win7 activity.bmp, Win8.1/10/11
//            winlogo*.bmp), ntoskrnl.exe BITMAP resources (XP).
//   capture  cold boots one guest on VibeDosMachine and saves every distinct framebuffer
//            as PNG with the guest clock (guestTimeNs) in frames.tsv. Repeated frames are
//            logged by hash only. One VM at a time; Win7 reaches its boot animation after
//            about 25 s of wall time, Win8.1/10/11 after about 50 s.
//   build    writes public/vibedos-boot/ from the extracted files and the captures:
//            bitmaps unchanged from the guest files, and the pieces the boot code
//            rasterizes itself (winload text, segoe_slboot spinner glyphs) cropped from
//            the captured framebuffer at the measured positions.
//
// Usage:
//   node --experimental-transform-types tooling/extract-windows-boot-assets.mjs files [--work DIR]
//   node --experimental-transform-types tooling/extract-windows-boot-assets.mjs capture --os win7 [--work DIR] [--seconds 600]
//   node --experimental-transform-types tooling/extract-windows-boot-assets.mjs build [--work DIR]
//
// Requires curl, 7z and, for Tiny 10, python3 with libwim.so.15 (wimlib).

import { execFileSync } from 'node:child_process';
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const command = args[0];
const argOf = (flag, fallback) => {
	const i = args.indexOf(flag);
	return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const work = resolve(argOf('--work', '/tmp/vibeos-boot-assets'));
const outDir = join(repoRoot, 'public/vibedos-boot');
const CHUNK = 262_144;

// raw images behind the .vext.br extent catalogs in src/dom/vibebox/model.ts and tinyPresets.ts
const GUESTS = {
	win7: { url: 'https://pages.eli.gift/vibedos/tiny7-x86.img', size: 34_359_738_368, memoryMb: 1024 },
	win81: { url: 'https://pages.eli.gift/vibedos/tiny81-x86.img', size: 12_884_901_888, memoryMb: 1536 },
	win10: { url: 'https://pages.eli.gift/vibedos/tiny10-x86.img', size: 4_294_967_296, memoryMb: 1536 },
	win11: { url: 'https://pages.eli.gift/vibedos/tiny11-x64.img', size: 21_474_836_480, memoryMb: 2048 },
	winxp: { url: 'https://pages.eli.gift/vibedos/images/xp.img', size: 2_684_215_296, memoryMb: 256 },
	winnt4: { url: 'https://pages.eli.gift/vibedos/images/winnt4.img', size: 523_837_440, memoryMb: 256 },
	win2k: { url: 'https://pages.eli.gift/vibedos/images/win2k.img', size: 2_147_483_648, memoryMb: 256 },
};

// [guest, partition index (largest first is not assumed), guest path, local name]
const GUEST_FILES = [
	['win7', 1, '/Windows/System32/bootres.dll', 'win7/bootres.dll'],
	['win7', 1, '/Windows/System32/en-US/winload.exe.mui', 'win7/winload.exe.mui'],
	['win81', 0, '/Windows/Boot/Resources/bootres.dll', 'win81/bootres.dll'],
	['win10', 0, '/Windows/Boot/Resources/bootres.dll', 'win10/bootres.dll'],
	['win11', 0, '/Windows/Boot/Resources/bootres.dll', 'win11/bootres.dll'],
	['winxp', 0, '/WINDOWS/system32/ntkrnlpa.exe', 'winxp/ntkrnlpa.exe'],
	['winxp', 0, '/WINDOWS/system32/user32.dll', 'winxp/user32.dll'],
	['win7', 1, '/Windows/Cursors/aero_arrow.cur', 'win7/aero_arrow.cur'],
	['win7', 1, '/Windows/Cursors/aero_link.cur', 'win7/aero_link.cur'],
	['winnt4', 0, '/WINNT/system32/user32.dll', 'winnt4/user32.dll'],
	['win2k', 0, '/WINNT/system32/user32.dll', 'win2k/user32.dll'],
	['win7', 1, '/Windows/System32/user32.dll', 'win7/user32.dll'],
	['win81', 0, '/Windows/System32/user32.dll', 'win81/user32.dll'],
	['win10', 0, '/Windows/System32/user32.dll', 'win10/user32.dll'],
	['win11', 0, '/Windows/System32/user32.dll', 'win11/user32.dll'],
];

// [guest, partition index, guest directory, local directory]: every .cur and .ani in it
const GUEST_DIRS = [
	['win7', 1, '/Windows/Cursors', 'win7/Cursors'],
	['win81', 0, '/Windows/Cursors', 'win81/Cursors'],
	['win10', 0, '/Windows/Cursors', 'win10/Cursors'],
	['win11', 0, '/Windows/Cursors', 'win11/Cursors'],
];

// ---------------------------------------------------------------- disk access

class RawImage {
	constructor(osKey) {
		const g = GUESTS[osKey];
		if (!g) throw new Error(`unknown guest ${osKey}`);
		this.url = g.url;
		this.size = g.size;
		this.sizeBytes = g.size;
		this.sectorSize = 512;
		this.readOnly = false;
		this.cacheDir = join(work, 'diskcache', osKey);
		mkdirSync(this.cacheDir, { recursive: true });
		this.mem = new Map();
		this.cow = new Map();
	}

	chunk(i) {
		const hit = this.mem.get(i);
		if (hit) return hit;
		const file = join(this.cacheDir, `chunk-${i}.bin`);
		let data = existsSync(file) ? readFileSync(file) : null;
		if (!data || data.byteLength !== CHUNK) {
			const start = i * CHUNK;
			const end = Math.min(this.size - 1, start + CHUNK - 1);
			const tmp = `${file}.${process.pid}.tmp`;
			execFileSync('curl', [
				'-fsSL',
				'--retry',
				'3',
				'--connect-timeout',
				'15',
				'-r',
				`${start}-${end}`,
				'-o',
				tmp,
				this.url,
			]);
			data = Buffer.alloc(CHUNK);
			readFileSync(tmp).copy(data);
			writeFileSync(tmp, data);
			renameSync(tmp, file);
		}
		const bytes = new Uint8Array(data);
		this.mem.set(i, bytes);
		if (this.mem.size > 1024) this.mem.delete(this.mem.keys().next().value);
		return bytes;
	}

	readBytes(offset, length) {
		const len = Math.max(0, Math.min(length, this.size - offset));
		const out = new Uint8Array(len);
		let p = 0;
		while (p < len) {
			const o = offset + p;
			const ci = Math.floor(o / CHUNK);
			const rel = o - ci * CHUNK;
			const n = Math.min(CHUNK - rel, len - p);
			out.set(this.chunk(ci).subarray(rel, rel + n), p);
			p += n;
		}
		return out;
	}

	// BlockDevice (src/storage/fs/blockDevice.ts)
	async read(offset, length) {
		return this.readBytes(offset, length);
	}

	// IdeBlockDevice (src/dos/ide.ts), copy on write so a capture never touches the cache
	readSectors(lba, count) {
		const out = this.readBytes(lba * 512, count * 512);
		for (let k = 0; k < count; k++) {
			const cw = this.cow.get(lba + k);
			if (cw) out.set(cw, k * 512);
		}
		return out;
	}

	writeSectors(lba, src) {
		for (let k = 0; k < Math.floor(src.byteLength / 512); k++) {
			this.cow.set(lba + k, src.slice(k * 512, (k + 1) * 512));
		}
	}

	clearDirtySectors() {
		this.cow.clear();
	}

	exportDirtySectors() {
		return [];
	}

	importDirtySectors() {}
}

async function openPartitions(osKey) {
	const { SliceBlockDevice } = await import(join(repoRoot, 'src/storage/fs/blockDevice.ts'));
	const { parsePartitionTable } = await import(join(repoRoot, 'src/storage/fs/partitionTable.ts'));
	const { openFilesystem } = await import(join(repoRoot, 'src/storage/fs/diskMountManager.ts'));
	const dev = new RawImage(osKey);
	const table = await parsePartitionTable(dev);
	const out = [];
	for (const p of table.partitions)
		out.push(await openFilesystem(new SliceBlockDevice(dev, p.offsetBytes, p.sizeBytes)));
	return out;
}

// Tiny 10 is CompactOS: the unnamed $DATA stream is sparse and the bytes live in the
// WofCompressedData stream, chunked per FILE_PROVIDER_EXTERNAL_INFO_V1.Algorithm.
async function readGuestFile(fs, path) {
	// the NT 4.0 disk is FAT16, which has no MFT records or WOF streams
	if (typeof fs.resolveRecord !== 'function') return fs.readFile(path);
	const rec = await fs.resolveRecord(path);
	const data = rec.attributes.find((a) => a.type === 0x80 && a.name === '');
	const wof = rec.attributes.find((a) => a.type === 0x80 && a.name === 'WofCompressedData');
	const reparse = rec.attributes.find((a) => a.type === 0xc0);
	if (!wof || !reparse?.residentData) return fs.readAttributeData(data);
	const rd = reparse.residentData;
	const dv = new DataView(rd.buffer, rd.byteOffset, rd.byteLength);
	if (dv.getUint32(0, true) !== 0x80000017) throw new Error(`${path}: unexpected reparse tag`);
	const algorithm = dv.getUint32(20, true);
	const chunkSize = { 0: 4096, 1: 32768, 2: 8192, 3: 16384 }[algorithm];
	const raw = await fs.readAttributeData(wof);
	const tmpIn = join(work, `wof-${process.pid}.in`);
	const tmpOut = join(work, `wof-${process.pid}.out`);
	writeFileSync(tmpIn, raw);
	execFileSync('python3', [
		'-I',
		'-c',
		WOF_PY,
		tmpIn,
		String(data.dataSize),
		String(chunkSize),
		algorithm === 1 ? '2' : '1',
		tmpOut,
	]);
	const out = new Uint8Array(readFileSync(tmpOut));
	unlinkSync(tmpIn);
	unlinkSync(tmpOut);
	return out;
}

const WOF_PY = `
import ctypes, struct, sys
w = ctypes.CDLL('libwim.so.15')
src = open(sys.argv[1], 'rb').read()
size, chunk, ctype = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
n = (size + chunk - 1) // chunk
esz = 8 if size > 0xffffffff else 4
ends = [struct.unpack_from('<Q' if esz == 8 else '<I', src, i * esz)[0] for i in range(n - 1)]
starts = [0] + ends
base = (n - 1) * esz
dec = ctypes.c_void_p()
assert w.wimlib_create_decompressor(ctype, chunk, ctypes.byref(dec)) == 0
out = bytearray()
for i in range(n):
    s = base + starts[i]
    e = base + ends[i] if i + 1 < n else len(src)
    usz = min(chunk, size - i * chunk)
    c = src[s:e]
    if len(c) == usz:
        out += c
        continue
    buf = ctypes.create_string_buffer(usz)
    assert w.wimlib_decompress(c, len(c), buf, usz, dec) == 0
    out += buf.raw
open(sys.argv[5], 'wb').write(out)
`;

async function commandFiles() {
	const byGuest = new Map();
	const only = argOf('--os', '');
	const match = argOf('--match', '');
	const entries = [...GUEST_FILES];
	for (const [osKey, part, dir, local] of GUEST_DIRS) {
		if (only && osKey !== only) continue;
		if (match && !dir.includes(match)) continue;
		if (!byGuest.has(osKey)) byGuest.set(osKey, await openPartitions(osKey));
		let names = [];
		try {
			names = await byGuest.get(osKey)[part].readdir(dir);
		} catch {
			// Tiny 8.1 and Tiny 10 removed C:\Windows\Cursors; user32.dll's cursors are all they have
			console.log(`${osKey}:${dir} not on the disk`);
		}
		for (const name of names) {
			if (/\.(cur|ani)$/i.test(name)) entries.push([osKey, part, `${dir}/${name}`, `${local}/${name.toLowerCase()}`]);
		}
	}
	for (const [osKey, part, path, local] of entries) {
		if (only && osKey !== only) continue;
		if (match && !path.includes(match)) continue;
		if (!byGuest.has(osKey)) byGuest.set(osKey, await openPartitions(osKey));
		const bytes = await readGuestFile(byGuest.get(osKey)[part], path);
		const dest = join(work, 'files', local);
		mkdirSync(dirname(dest), { recursive: true });
		writeFileSync(dest, bytes);
		if (!/\.(cur|ani)$/i.test(dest)) {
			const unpacked = `${dest}.x`;
			mkdirSync(unpacked, { recursive: true });
			execFileSync('7z', ['x', '-y', `-o${unpacked}`, dest], { stdio: 'ignore' });
		}
		console.log(`${osKey}:${path} -> ${dest} (${bytes.byteLength} bytes)`);
	}
}

// ---------------------------------------------------------------- images

let crcTable = null;
function crc32(buf) {
	if (!crcTable) {
		crcTable = new Uint32Array(256);
		for (let n = 0; n < 256; n++) {
			let c = n;
			for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
			crcTable[n] = c >>> 0;
		}
	}
	let c = 0xffffffff;
	for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, 'latin1');
	Buffer.from(data).copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}

// image = { width, height, rgb: Uint8Array (3 bytes per pixel) }; indexed when it has
// at most 256 colors, truecolor otherwise; both decode to the same pixels
function encodePng(image) {
	const { width, height, rgb } = image;
	const colors = new Map();
	for (let i = 0; i < rgb.length && colors.size <= 256; i += 3) {
		const key = (rgb[i] << 16) | (rgb[i + 1] << 8) | rgb[i + 2];
		if (!colors.has(key)) colors.set(key, colors.size);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
	let raw;
	if (colors.size <= 256) {
		const bits = colors.size <= 2 ? 1 : colors.size <= 4 ? 2 : colors.size <= 16 ? 4 : 8;
		const stride = Math.ceil((width * bits) / 8);
		raw = Buffer.alloc((stride + 1) * height);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const i = (y * width + x) * 3;
				const idx = colors.get((rgb[i] << 16) | (rgb[i + 1] << 8) | rgb[i + 2]);
				const bitPos = x * bits;
				raw[y * (stride + 1) + 1 + (bitPos >>> 3)] |= idx << (8 - bits - (bitPos & 7));
			}
		}
		ihdr[8] = bits;
		ihdr[9] = 3;
		const plte = Buffer.alloc(colors.size * 3);
		for (const [key, idx] of colors) {
			plte[idx * 3] = key >>> 16;
			plte[idx * 3 + 1] = (key >>> 8) & 0xff;
			plte[idx * 3 + 2] = key & 0xff;
		}
		parts.push(pngChunk('IHDR', ihdr), pngChunk('PLTE', plte));
	} else {
		// per-row adaptive filter (smallest absolute sum), which keeps the 105 frame
		// activity sheet near 1.2 MB instead of 2 MB unfiltered
		const stride = width * 3;
		raw = Buffer.alloc((stride + 1) * height);
		const cand = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride));
		for (let y = 0; y < height; y++) {
			const cur = rgb.subarray(y * stride, (y + 1) * stride);
			const prev = y > 0 ? rgb.subarray((y - 1) * stride, y * stride) : null;
			let best = 0;
			let bestSum = Infinity;
			for (let ft = 0; ft < 5; ft++) {
				const out = cand[ft];
				let sum = 0;
				for (let i = 0; i < stride; i++) {
					const a = i >= 3 ? cur[i - 3] : 0;
					const b = prev ? prev[i] : 0;
					const c = prev && i >= 3 ? prev[i - 3] : 0;
					let pred = 0;
					if (ft === 1) pred = a;
					else if (ft === 2) pred = b;
					else if (ft === 3) pred = (a + b) >>> 1;
					else if (ft === 4) {
						const p = a + b - c;
						const pa = Math.abs(p - a);
						const pb = Math.abs(p - b);
						const pc = Math.abs(p - c);
						pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
					}
					const v = (cur[i] - pred) & 0xff;
					out[i] = v;
					sum += v < 128 ? v : 256 - v;
				}
				if (sum < bestSum) {
					bestSum = sum;
					best = ft;
				}
			}
			raw[y * (stride + 1)] = best;
			cand[best].copy(raw, y * (stride + 1) + 1);
		}
		ihdr[8] = 8;
		ihdr[9] = 2;
		parts.push(pngChunk('IHDR', ihdr));
	}
	parts.push(pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0)));
	return Buffer.concat(parts);
}

// decodes the 8-bit RGB PNGs this script's capture step writes
function decodePng(bytes) {
	const buf = Buffer.from(bytes);
	let off = 8;
	let width = 0;
	let height = 0;
	let colorType = 0;
	const idat = [];
	while (off < buf.length) {
		const len = buf.readUInt32BE(off);
		const type = buf.toString('latin1', off + 4, off + 8);
		const data = buf.subarray(off + 8, off + 8 + len);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			colorType = data[9];
			if (data[8] !== 8 || (colorType !== 2 && colorType !== 6) || data[12] !== 0)
				throw new Error('unsupported PNG');
		} else if (type === 'IDAT') idat.push(data);
		off += 12 + len;
	}
	const bpp = colorType === 6 ? 4 : 3;
	const raw = inflateSync(Buffer.concat(idat));
	const stride = width * bpp;
	const cur = Buffer.alloc(stride);
	const prev = Buffer.alloc(stride);
	const rgb = new Uint8Array(width * height * 3);
	for (let y = 0; y < height; y++) {
		const ft = raw[y * (stride + 1)];
		const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
		for (let i = 0; i < stride; i++) {
			const a = i >= bpp ? cur[i - bpp] : 0;
			const b = prev[i];
			const c = i >= bpp ? prev[i - bpp] : 0;
			let v = line[i];
			if (ft === 1) v += a;
			else if (ft === 2) v += b;
			else if (ft === 3) v += (a + b) >>> 1;
			else if (ft === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			cur[i] = v & 0xff;
		}
		for (let x = 0; x < width; x++) {
			rgb[(y * width + x) * 3] = cur[x * bpp];
			rgb[(y * width + x) * 3 + 1] = cur[x * bpp + 1];
			rgb[(y * width + x) * 3 + 2] = cur[x * bpp + 2];
		}
		cur.copy(prev);
	}
	return { width, height, rgb };
}

// BITMAPFILEHEADER + BITMAPINFOHEADER: 24/32 bpp BI_RGB, 4 bpp BI_RGB or BI_RLE4.
// Returns palette indices for 4 bpp so the caller can apply the palette the OS uses.
function decodeBmp(bytes) {
	const b = Buffer.from(bytes);
	const pixOff = b.readUInt32LE(10);
	const hdr = b.readUInt32LE(14);
	const width = b.readInt32LE(18);
	const rawH = b.readInt32LE(22);
	const height = Math.abs(rawH);
	const bpp = b.readUInt16LE(28);
	const comp = b.readUInt32LE(30);
	const bottomUp = rawH > 0;
	const row = (y) => (bottomUp ? height - 1 - y : y);
	if (bpp === 24 || bpp === 32) {
		const stride = Math.ceil((width * bpp) / 32) * 4;
		const rgb = new Uint8Array(width * height * 3);
		for (let y = 0; y < height; y++) {
			const src = pixOff + row(y) * stride;
			for (let x = 0; x < width; x++) {
				const s = src + x * (bpp / 8);
				const d = (y * width + x) * 3;
				rgb[d] = b[s + 2];
				rgb[d + 1] = b[s + 1];
				rgb[d + 2] = b[s];
			}
		}
		return { width, height, rgb };
	}
	if (bpp !== 4) throw new Error(`unsupported BMP ${bpp} bpp`);
	const palette = [];
	for (let i = 0; i < 16; i++) {
		const p = 14 + hdr + i * 4;
		palette.push([b[p + 2], b[p + 1], b[p]]);
	}
	const index = new Uint8Array(width * height);
	if (comp === 0) {
		const stride = Math.ceil(width / 8) * 4;
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const v = b[pixOff + row(y) * stride + (x >> 1)];
				index[y * width + x] = x & 1 ? v & 15 : v >> 4;
			}
		}
	} else if (comp === 2) {
		let p = pixOff;
		let x = 0;
		let y = 0;
		const put = (v) => {
			if (x < width && y < height) index[row(y) * width + x] = v;
			x++;
		};
		for (;;) {
			const n = b[p++];
			const v = b[p++];
			if (n > 0) {
				for (let i = 0; i < n; i++) put(i & 1 ? v & 15 : v >> 4);
			} else if (v === 0) {
				x = 0;
				y++;
			} else if (v === 1) break;
			else if (v === 2) {
				x += b[p++];
				y += b[p++];
			} else {
				for (let i = 0; i < v; i++) {
					const byte = b[p + (i >> 1)];
					put(i & 1 ? byte & 15 : byte >> 4);
				}
				p += (((v + 1) >> 1) + 1) & ~1;
			}
		}
	} else throw new Error(`unsupported BMP compression ${comp}`);
	return { width, height, index, palette };
}

function crop(img, x, y, w, h) {
	const rgb = new Uint8Array(w * h * 3);
	for (let yy = 0; yy < h; yy++) {
		rgb.set(img.rgb.subarray(((y + yy) * img.width + x) * 3, ((y + yy) * img.width + x + w) * 3), yy * w * 3);
	}
	return { width: w, height: h, rgb };
}

function paste(dst, src, x, y) {
	for (let yy = 0; yy < src.height; yy++) {
		dst.rgb.set(src.rgb.subarray(yy * src.width * 3, (yy + 1) * src.width * 3), ((y + yy) * dst.width + x) * 3);
	}
}

const blank = (width, height) => ({ width, height, rgb: new Uint8Array(width * height * 3) });

// ---------------------------------------------------------------- capture

async function commandCapture() {
	const osKey = argOf('--os', '');
	const guest = GUESTS[osKey];
	if (!guest) throw new Error(`--os must be one of ${Object.keys(GUESTS).join(', ')}`);
	const seconds = Number(argOf('--seconds', '900'));
	const dir = join(work, 'capture', osKey);
	mkdirSync(dir, { recursive: true });
	const { VibeDosMachine } = await import(join(repoRoot, 'src/dos/vibeDos.ts'));
	const { WispNetworkStack } = await import(join(repoRoot, 'src/dos/wispNet.ts'));
	const disk = new RawImage(osKey);
	const vm = new VibeDosMachine({ memoryMb: guest.memoryMb, cpuCount: 1 });
	const net = new WispNetworkStack(vm.nic, {
		webSocketFactory: () => ({ binaryType: 'arraybuffer', readyState: 3, send() {}, close() {} }),
	});
	if (!vm.bootDiskImage(disk, 0x80)) throw new Error('boot failed');
	const log = join(dir, 'frames.tsv');
	writeFileSync(log, 'idx\tguestMs\tw\th\thash\tpng\n');
	const seen = new Set();
	const t0 = performance.now();
	let lastHash = -1;
	let changes = 0;
	let lastReport = t0;
	while (performance.now() - t0 < seconds * 1000) {
		const r = vm.stepFrame(50_000);
		if (r.terminated) break;
		if (vm.isVideoDirty()) {
			const f = vm.renderFrame();
			let h = 0x811c9dc5;
			for (let i = 0; i < f.rgba.length; i += 4) {
				h = Math.imul(h ^ f.rgba[i] ^ (f.rgba[i + 1] << 8) ^ (f.rgba[i + 2] << 16), 0x01000193) >>> 0;
			}
			h = (h ^ f.width ^ (f.height << 16)) >>> 0;
			if (h !== lastHash) {
				lastHash = h;
				changes++;
				const fresh = !seen.has(h);
				seen.add(h);
				if (fresh) {
					const rgb = new Uint8Array(f.width * f.height * 3);
					for (let i = 0, j = 0; i < f.width * f.height * 4; i += 4, j += 3) {
						rgb[j] = f.rgba[i];
						rgb[j + 1] = f.rgba[i + 1];
						rgb[j + 2] = f.rgba[i + 2];
					}
					writeFileSync(
						join(dir, `f${String(changes).padStart(6, '0')}.png`),
						encodePng({ width: f.width, height: f.height, rgb })
					);
				}
				appendFileSync(
					log,
					`${changes}\t${(vm.guestTimeNs / 1e6).toFixed(3)}\t${f.width}\t${f.height}\t${h}\t${fresh ? 1 : 0}\n`
				);
			}
		}
		const now = performance.now();
		if (now - lastReport > 10_000) {
			lastReport = now;
			console.log(
				`${((now - t0) / 1000).toFixed(0)}s guest=${(vm.guestTimeNs / 1e9).toFixed(2)}s frames=${changes} distinct=${seen.size}`
			);
		}
	}
	net.close();
	console.log(`${osKey}: ${changes} frame changes, ${seen.size} distinct, in ${dir}`);
}

// ---------------------------------------------------------------- build

function captureFrames(osKey) {
	const dir = join(work, 'capture', osKey);
	const rows = readFileSync(join(dir, 'frames.tsv'), 'utf8')
		.trim()
		.split('\n')
		.slice(1)
		.map((l) => l.split('\t'));
	const pngOf = new Map(
		rows.filter((r) => r[5] === '1').map((r) => [r[4], join(dir, `f${r[0].padStart(6, '0')}.png`)])
	);
	const cache = new Map();
	return rows.map((r) => ({
		idx: Number(r[0]),
		guestMs: Number(r[1]),
		width: Number(r[2]),
		height: Number(r[3]),
		hash: r[4],
		image: () => {
			if (!cache.has(r[4])) cache.set(r[4], decodePng(readFileSync(pngOf.get(r[4]))));
			return cache.get(r[4]);
		},
	}));
}

const sameRgb = (a, b) => a.rgb.length === b.rgb.length && Buffer.from(a.rgb).equals(Buffer.from(b.rgb));
const isBlack = (img) => img.rgb.every((v) => v === 0);

// distinct crops of one screen region in the order the guest first draws them
function distinctCrops(frames, box) {
	const out = [];
	for (const f of frames) {
		const c = crop(f.image(), box.x, box.y, box.w, box.h);
		if (!out.some((o) => sameRgb(o, c))) out.push(c);
	}
	return out;
}

function writeAsset(name, image) {
	writeFileSync(join(outDir, name), encodePng(image));
	console.log(`${name} ${image.width}x${image.height}`);
}

function sheetOf(cells, cols) {
	const w = cells[0].width;
	const h = cells[0].height;
	const sheet = blank(w * cols, h * Math.ceil(cells.length / cols));
	cells.forEach((c, i) => paste(sheet, c, (i % cols) * w, Math.floor(i / cols) * h));
	return sheet;
}

function commandBuild() {
	const files = join(work, 'files');

	// Windows 7: bootres.dll RCDATA is a WIM holding activity.bmp, 105 frames of 200x200
	// stacked vertically; the sheet keeps the frame numbers (15 per row)
	const activity = decodeBmp(readFileSync(join(files, 'win7/bootres.dll.x/activity.bmp')));
	const frames7 = [];
	for (let i = 0; i < 105; i++) frames7.push(crop(activity, 0, i * 200, 200, 200));
	writeAsset('win7-activity.png', sheetOf(frames7, 15));
	// winload.exe rasterizes these two lines with wgl4_boot.ttf before the kernel starts the
	// animation: the first 1024x768 frame that shows both is cropped as the guest drew it
	const cap7 = captureFrames('win7').filter((f) => f.width === 1024);
	const text7 = cap7.find((f) => !isBlack(crop(f.image(), 419, 525, 186, 24)));
	writeAsset('win7-starting-windows.png', crop(text7.image(), 419, 525, 186, 24));
	writeAsset('win7-copyright.png', crop(text7.image(), 431, 720, 162, 15));

	// Windows 8.1 and Tiny 10 draw the same boot screen at 1024x768: winlogo3n.bmp at
	// (463, 236) and the segoe_slboot spinner at (501, 587), 117 glyph frames then a blank
	writeAsset('win81-winlogo3n.png', decodeBmp(readFileSync(join(files, 'win81/bootres.dll.x/winlogo3n.bmp'))));
	const spin81 = distinctCrops(
		captureFrames('win81').filter((f) => f.width === 1024),
		{ x: 501, y: 587, w: 23, h: 30 }
	).filter((c) => !isBlack(c));
	writeAsset('win81-spinner.png', sheetOf(spin81, spin81.length));
	const spin10 = distinctCrops(
		captureFrames('win10').filter((f) => f.width === 1024),
		{ x: 501, y: 587, w: 23, h: 30 }
	).filter((c) => !isBlack(c));
	console.log(
		`win10 spinner identical to win81: ${spin10.length === spin81.length && spin10.every((c, i) => sameRgb(c, spin81[i]))}`
	);

	// Windows 11: 32 bpp winlogo3n.bmp (alpha 255 everywhere) at (468, 236), 119 spinner frames
	writeAsset('win11-winlogo3n.png', decodeBmp(readFileSync(join(files, 'win11/bootres.dll.x/winlogo3n.bmp'))));
	const spin11 = distinctCrops(
		captureFrames('win11').filter((f) => f.width === 1024),
		{ x: 501, y: 587, w: 23, h: 30 }
	).filter((c) => !isBlack(c));
	writeAsset('win11-spinner.png', sheetOf(spin11, spin11.length));

	buildWinXp(files);
}

// XP: BITMAP 1 has an all-black palette; the kernel programs the DAC itself while it
// fades the screen in, so every captured fade frame is BITMAP 1 under one palette
function buildWinXp(files) {
	const res = join(files, 'winxp/ntkrnlpa.exe.x/.rsrc/BITMAP');
	const screen = decodeBmp(readFileSync(join(res, '1.bmp')));
	const cell = decodeBmp(readFileSync(join(res, '8.bmp')));
	const bar = { x: 259, y: 354, w: 118, h: 9 };
	const inBar = (i) => {
		const x = i % 640;
		const y = Math.floor(i / 640);
		return x >= bar.x && x < bar.x + bar.w && y >= bar.y && y < bar.y + bar.h;
	};
	const palettes = [];
	for (const f of captureFrames('winxp').filter((fr) => fr.width === 640)) {
		const img = f.image();
		const pal = new Array(16).fill(null);
		let consistent = true;
		for (let i = 0; i < 640 * 480 && consistent; i++) {
			if (inBar(i)) continue;
			const k = screen.index[i];
			const c = (img.rgb[i * 3] << 16) | (img.rgb[i * 3 + 1] << 8) | img.rgb[i * 3 + 2];
			if (pal[k] === null) pal[k] = c;
			else if (pal[k] !== c) consistent = false;
		}
		if (!consistent || pal.every((c) => c === 0 || c === null)) {
			if (palettes.length > 0) break;
			continue;
		}
		const key = pal.join(',');
		if (palettes.length === 0 || palettes[palettes.length - 1].join(',') !== key) palettes.push(pal);
		if (!isBlack(crop(img, bar.x, bar.y, bar.w, bar.h))) break;
	}
	const final = palettes[palettes.length - 1].map((c) => c ?? 0);
	const strip = blank(16, palettes.length);
	palettes.forEach((pal, y) =>
		pal.forEach((c, x) => {
			const o = (y * 16 + x) * 3;
			strip.rgb[o] = (c ?? 0) >> 16;
			strip.rgb[o + 1] = ((c ?? 0) >> 8) & 0xff;
			strip.rgb[o + 2] = (c ?? 0) & 0xff;
		})
	);
	writeAsset('winxp-fade.png', strip);
	const paint = (bmp) => {
		const out = blank(bmp.width, bmp.height);
		bmp.index.forEach((k, i) => {
			out.rgb[i * 3] = final[k] >> 16;
			out.rgb[i * 3 + 1] = (final[k] >> 8) & 0xff;
			out.rgb[i * 3 + 2] = final[k] & 0xff;
		});
		return out;
	};
	writeAsset('winxp-boot.png', paint(screen));

	// InbvRotationThread with the square cells: 18 positions, position n erases the
	// 8 px column n-3 and draws the 22 px sprite at (n-2)*8, clipped on both ends
	const sprite = paint(cell);
	const state = blank(bar.w, bar.h);
	const cells = [];
	for (let n = 0; n < 18; n++) {
		if (n >= 3) paste(state, blank(Math.min(8, bar.w - (n - 3) * 8), bar.h), (n - 3) * 8, 0);
		if (n < 2) paste(state, crop(sprite, 8 * (2 - n), 0, 22 - 8 * (2 - n), 9), 0, 0);
		else if (n >= 15 && n < 17) paste(state, crop(sprite, 0, 0, 22 - 8 * (4 - (18 - n)), 9), (n - 2) * 8, 0);
		else if (n < 17) paste(state, sprite, (n - 2) * 8, 0);
		cells.push(crop(state, 0, 0, bar.w, bar.h));
	}
	writeAsset('winxp-bar.png', sheetOf(cells, 18));
	const seen = captureFrames('winxp')
		.filter((f) => f.width === 640)
		.map((f) => cells.findIndex((c) => sameRgb(c, crop(f.image(), bar.x, bar.y, bar.w, bar.h))))
		.filter((n, i, all) => n >= 0 && n !== all[i - 1]);
	console.log(`winxp fade steps ${palettes.length}, captured bar positions ${seen.join(' ')}`);
}

// ---------------------------------------------------------------- cursors

// vibeDosHost.ts draws these arrows while a guest has no cursor shape to copy (no hardware
// cursor on the Bochs display and nothing painted into the framebuffer): user32.dll
// GROUP_CURSOR 100, the IDC_ARROW the XP default scheme loads, a 32x32 monochrome
// AND/XOR cursor with its hot spot at (10, 10). Written as an indexed PNG with a tRNS entry
// for the transparent pixels; pixels the cursor would invert are written black.
function decodeMonoCursor(bytes) {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const hotX = dv.getUint16(0, true);
	const hotY = dv.getUint16(2, true);
	const headerSize = dv.getUint32(4, true);
	const width = dv.getInt32(8, true);
	const height = dv.getInt32(12, true) / 2;
	if (dv.getUint16(18, true) !== 1) throw new Error('only monochrome cursors are handled');
	const palette = 4 + headerSize;
	const white = (i) => bytes[palette + i * 4] + bytes[palette + i * 4 + 1] + bytes[palette + i * 4 + 2] > 382;
	const stride = Math.ceil(width / 32) * 4;
	const xorAt = palette + 8;
	const andAt = xorAt + stride * height;
	// 0 transparent, 1 black, 2 white
	const index = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) {
		const row = height - 1 - y;
		for (let x = 0; x < width; x++) {
			const bit = 7 - (x & 7);
			const a = (bytes[andAt + row * stride + (x >> 3)] >> bit) & 1;
			const v = (bytes[xorAt + row * stride + (x >> 3)] >> bit) & 1;
			index[y * width + x] = a && !v ? 0 : !a && white(v) ? 2 : 1;
		}
	}
	return { width, height, hotX, hotY, index };
}

function encodeCursorPng(c) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(c.width, 0);
	ihdr.writeUInt32BE(c.height, 4);
	ihdr[8] = 8;
	ihdr[9] = 3;
	const raw = Buffer.alloc((c.width + 1) * c.height);
	for (let y = 0; y < c.height; y++) Buffer.from(c.index.subarray(y * c.width, (y + 1) * c.width)).copy(raw, y * (c.width + 1) + 1);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		pngChunk('IHDR', ihdr),
		pngChunk('PLTE', Buffer.from([0, 0, 0, 0, 0, 0, 255, 255, 255])),
		pngChunk('tRNS', Buffer.from([0])),
		pngChunk('IDAT', deflateSync(raw, { level: 9 })),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

// a .cur file's 32x32 32 bpp entry (Vista and later cursors: BGRA with straight alpha, rows
// bottom up, the AND mask after it) as RGBA with its hot spot
function decodeCur32(bytes) {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const count = dv.getUint16(4, true);
	for (let i = 0; i < count; i++) {
		const e = 6 + i * 16;
		const width = bytes[e] || 256;
		const height = bytes[e + 1] || 256;
		if (width !== 32 || height !== 32) continue;
		const hotX = dv.getUint16(e + 4, true);
		const hotY = dv.getUint16(e + 6, true);
		const off = dv.getUint32(e + 12, true);
		if (dv.getUint16(off + 14, true) !== 32) throw new Error('only 32 bpp cursor entries are handled');
		const pixels = off + dv.getUint32(off, true);
		const rgba = new Uint8Array(width * height * 4);
		for (let y = 0; y < height; y++) {
			const src = pixels + (height - 1 - y) * width * 4;
			for (let x = 0; x < width; x++) {
				const s = src + x * 4;
				const d = (y * width + x) * 4;
				rgba[d] = bytes[s + 2];
				rgba[d + 1] = bytes[s + 1];
				rgba[d + 2] = bytes[s];
				rgba[d + 3] = bytes[s + 3];
			}
		}
		return { width, height, hotX, hotY, rgba };
	}
	throw new Error('no 32x32 entry');
}

// RGBA (color type 6), so pixels outside the cursor stay transparent
function encodeRgbaPng(c) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(c.width, 0);
	ihdr.writeUInt32BE(c.height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const stride = c.width * 4;
	const raw = Buffer.alloc((stride + 1) * c.height);
	for (let y = 0; y < c.height; y++) Buffer.from(c.rgba.subarray(y * stride, (y + 1) * stride)).copy(raw, y * (stride + 1) + 1);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', deflateSync(raw, { level: 9 })),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

// a CURSOR resource (hot spot words, then a DIB with doubled height: 1, 4 or 8 bpp color
// with its palette, then the AND mask) as RGBA. AND 1 and color 0 is transparent; AND 1 with
// another color inverts the screen, which a CSS cursor cannot do, so it is drawn black.
function decodeDibCursor(bytes) {
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const hotX = dv.getUint16(0, true);
	const hotY = dv.getUint16(2, true);
	const headerSize = dv.getUint32(4, true);
	const width = dv.getInt32(8, true);
	const height = dv.getInt32(12, true) / 2;
	const bpp = dv.getUint16(18, true);
	if (bpp !== 1 && bpp !== 4 && bpp !== 8) throw new Error(`${bpp} bpp cursors are not handled`);
	const used = dv.getUint32(36, true) || 1 << bpp;
	const palette = 4 + headerSize;
	const xorAt = palette + used * 4;
	const xorStride = Math.ceil((width * bpp) / 32) * 4;
	const andAt = xorAt + xorStride * height;
	const andStride = Math.ceil(width / 32) * 4;
	const rgba = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		const row = height - 1 - y;
		for (let x = 0; x < width; x++) {
			const bit = (x * bpp) & 7;
			const index = (bytes[xorAt + row * xorStride + ((x * bpp) >> 3)] >> (8 - bpp - bit)) & ((1 << bpp) - 1);
			const and = (bytes[andAt + row * andStride + (x >> 3)] >> (7 - (x & 7))) & 1;
			const d = (y * width + x) * 4;
			const p = palette + index * 4;
			const colored = bytes[p] | bytes[p + 1] | bytes[p + 2];
			if (and && !colored) continue;
			if (!and) {
				rgba[d] = bytes[p + 2];
				rgba[d + 1] = bytes[p + 1];
				rgba[d + 2] = bytes[p];
			}
			rgba[d + 3] = 255;
		}
	}
	return { width, height, hotX, hotY, rgba };
}

// user32.dll CURSOR groups 100 to 116 (OCR_ARROW_DEFAULT to OCR_AUTORUN_DEFAULT), the images
// win32k loads as the system cursors of the default scheme, in that order
const XP_SYSTEM_CURSORS = [
	'arrow', 'ibeam', 'wait', 'cross', 'uparrow', 'sizenwse', 'sizenesw', 'sizewe', 'sizens',
	'sizeall', 'no', 'appstarting', 'help', 'nwpen', 'hand', 'icon', 'autorun',
];

// NT 4.0 and 2000 have their own user32.dll images: NT 4.0 ships groups 100 to 114 (no hand,
// so the icon cursor is 114, and no autorun cursor) with the hot spots of the original 32x32
// art (arrow at 0, 0), 2000 groups 100 to 115 drawn around (10, 10) like XP, plus the OCR_RDR*
// wheel panning cursors as groups 32652 to 32662, which win32k loads as system cursors under
// those ids
const RDR_CURSORS = [
	'rdrvert', 'rdrhorz', 'rdr2dim', 'rdrnorth', 'rdrsouth', 'rdrwest', 'rdreast',
	'rdrnorthwest', 'rdrnortheast', 'rdrsouthwest', 'rdrsoutheast',
];
const ERA_CURSOR_SETS = [
	{
		os: 'winnt4',
		dir: 'cursors-nt4',
		groups: [...XP_SYSTEM_CURSORS.slice(0, 14).map((name, i) => [name, 100 + i]), ['icon', 114]],
	},
	{
		os: 'win2k',
		dir: 'cursors-win2k',
		groups: [
			...XP_SYSTEM_CURSORS.slice(0, 16).map((name, i) => [name, 100 + i]),
			...RDR_CURSORS.map((name, i) => [name, 32652 + i]),
		],
	},
];

function writeEraCursors() {
	for (const set of ERA_CURSOR_SETS) {
		const res = join(work, 'files', `${set.os}/user32.dll.x/.rsrc`);
		if (!existsSync(res)) {
			console.log(`${set.dir}: skipped, run files --os ${set.os} first`);
			continue;
		}
		mkdirSync(join(outDir, set.dir), { recursive: true });
		const manifest = {};
		for (const [name, groupId] of set.groups) {
			const grp = readFileSync(join(res, `GROUP_CURSOR/${groupId}`));
			const cur = decodeDibCursor(new Uint8Array(readFileSync(join(res, `CURSOR/${grp.readUInt16LE(6 + 12)}`))));
			writeFileSync(join(outDir, set.dir, `${name}.png`), encodeRgbaPng(cur));
			manifest[name] = { resource: groupId, width: cur.width, height: cur.height, hotX: cur.hotX, hotY: cur.hotY };
		}
		writeFileSync(join(outDir, set.dir, 'cursors.json'), JSON.stringify(manifest, null, '\t') + '\n');
		console.log(`${set.dir}: ${set.groups.length} system cursors`);
	}
}

// Windows 7 to 11. Every .cur and .ani in C:\Windows\Cursors becomes <name>.png at the 32x32
// image win32k picks at 96 DPI (an .ani as a strip of its frames left to right) and an entry in
// files.json. cursors.json maps each system cursor to the image it shows by default: the
// "Windows Default" scheme file where the scheme names one, otherwise (Crosshair and IBeam are
// blank in that scheme, and Tiny 8.1 and Tiny 10 ship no Cursors folder at all) user32.dll's own
// CURSOR group, written as <system name>.png. Animated entries add frames, sequence (the frame of
// each step) and rates (jiffies of 1/60 s per step) for vibeDosHost.ts to play.
const MODERN_CURSOR_ERAS = ['win7', 'win81', 'win10', 'win11'];
// user32.dll GROUP_CURSOR ids of the OCR_ system cursors, XP order, then pin and person (117 and
// 118, Windows 10 and later)
const USER32_SYSTEM_GROUPS = [...XP_SYSTEM_CURSORS.map((name, i) => [name, 100 + i]), ['pin', 117], ['person', 118]];
const DEFAULT_SCHEME_FILES = {
	arrow: 'aero_arrow.cur',
	help: 'aero_helpsel.cur',
	appstarting: 'aero_working.ani',
	wait: 'aero_busy.ani',
	nwpen: 'aero_pen.cur',
	no: 'aero_unavail.cur',
	sizens: 'aero_ns.cur',
	sizewe: 'aero_ew.cur',
	sizenwse: 'aero_nwse.cur',
	sizenesw: 'aero_nesw.cur',
	sizeall: 'aero_move.cur',
	uparrow: 'aero_up.cur',
	hand: 'aero_link.cur',
	pin: 'aero_pin.cur',
	person: 'aero_person.cur',
};

async function writeModernCursors() {
	const { decodeCursorDib, decodeCursorFile, parseAniCursor } = await import(
		join(repoRoot, 'src/dom/vibebox/windowsCursorFile.ts')
	);
	const strip = (frames) => {
		const w = frames[0].width;
		const h = frames[0].height;
		const rgba = new Uint8Array(w * frames.length * h * 4);
		frames.forEach((f, i) => {
			for (let y = 0; y < h; y++) rgba.set(f.rgba.subarray(y * w * 4, (y + 1) * w * 4), (y * w * frames.length + i * w) * 4);
		});
		return { width: w * frames.length, height: h, rgba };
	};
	for (const os of MODERN_CURSOR_ERAS) {
		const res = join(work, 'files', `${os}/user32.dll.x/.rsrc`);
		if (!existsSync(res)) {
			console.log(`cursors-${os}: skipped, run files --os ${os} first`);
			continue;
		}
		const dir = join(outDir, `cursors-${os}`);
		mkdirSync(dir, { recursive: true });
		const files = {};
		const cursorDir = join(work, 'files', `${os}/Cursors`);
		for (const name of existsSync(cursorDir) ? readdirSync(cursorDir).sort() : []) {
			const bytes = new Uint8Array(readFileSync(join(cursorDir, name)));
			const base = name.replace(/\.(cur|ani)$/, '');
			if (name.endsWith('.ani')) {
				const ani = parseAniCursor(bytes);
				const f0 = ani.frames[0];
				writeFileSync(join(dir, `${base}.png`), encodeRgbaPng(strip(ani.frames)));
				files[name] = {
					file: `${base}.png`,
					width: f0.width,
					height: f0.height,
					hotX: f0.hotX,
					hotY: f0.hotY,
					frames: ani.frames.length,
					sequence: ani.sequence,
					rates: ani.rates,
				};
			} else {
				const cur = decodeCursorFile(bytes);
				writeFileSync(join(dir, `${base}.png`), encodeRgbaPng(cur));
				files[name] = { file: `${base}.png`, width: cur.width, height: cur.height, hotX: cur.hotX, hotY: cur.hotY };
			}
		}
		const manifest = {};
		for (const [name, groupId] of USER32_SYSTEM_GROUPS) {
			const scheme = DEFAULT_SCHEME_FILES[name];
			if (scheme && files[scheme]) {
				manifest[name] = { source: `C:\\Windows\\Cursors\\${scheme}`, ...files[scheme] };
				continue;
			}
			if (!existsSync(join(res, `GROUP_CURSOR/${groupId}`))) continue;
			const grp = readFileSync(join(res, `GROUP_CURSOR/${groupId}`));
			let id = grp.readUInt16LE(6 + 12);
			for (let i = 0; i < grp.readUInt16LE(4); i++) {
				if (grp.readUInt16LE(6 + i * 14) === 32) id = grp.readUInt16LE(6 + i * 14 + 12);
			}
			const raw = new Uint8Array(readFileSync(join(res, `CURSOR/${id}`)));
			const cur = decodeCursorDib(raw, 4, raw[0] | (raw[1] << 8), raw[2] | (raw[3] << 8));
			writeFileSync(join(dir, `${name}.png`), encodeRgbaPng(cur));
			manifest[name] = {
				source: `user32.dll GROUP_CURSOR ${groupId}`,
				resource: groupId,
				file: `${name}.png`,
				width: cur.width,
				height: cur.height,
				hotX: cur.hotX,
				hotY: cur.hotY,
			};
		}
		writeFileSync(join(dir, 'cursors.json'), JSON.stringify(manifest, null, '\t') + '\n');
		writeFileSync(join(dir, 'files.json'), JSON.stringify(files, null, '\t') + '\n');
		console.log(`cursors-${os}: ${Object.keys(manifest).length} system cursors, ${Object.keys(files).length} files`);
	}
}

async function commandCursors() {
	await writeModernCursors();
	writeEraCursors();
	if (!existsSync(join(work, 'files', 'winxp/user32.dll.x/.rsrc'))) return;
	// Tiny 7 C:\Windows\Cursors: the Aero arrow and link select the host draws for Windows 7 to 11
	for (const [file, out] of [
		['win7/aero_arrow.cur', 'cursor-aero-arrow.png'],
		['win7/aero_link.cur', 'cursor-aero-link.png'],
	]) {
		const cur = decodeCur32(new Uint8Array(readFileSync(join(work, 'files', file))));
		writeFileSync(join(outDir, out), encodeRgbaPng(cur));
		console.log(`${out} ${cur.width}x${cur.height} hot ${cur.hotX},${cur.hotY}`);
	}
	const res = join(work, 'files', 'winxp/user32.dll.x/.rsrc');
	mkdirSync(join(outDir, 'cursors-xp'), { recursive: true });
	const manifest = {};
	XP_SYSTEM_CURSORS.forEach((name, i) => {
		const groupId = 100 + i;
		const grp = readFileSync(join(res, `GROUP_CURSOR/${groupId}`));
		const cur = decodeDibCursor(new Uint8Array(readFileSync(join(res, `CURSOR/${grp.readUInt16LE(6 + 12)}`))));
		writeFileSync(join(outDir, 'cursors-xp', `${name}.png`), encodeRgbaPng(cur));
		manifest[name] = { resource: groupId, width: cur.width, height: cur.height, hotX: cur.hotX, hotY: cur.hotY };
	});
	writeFileSync(join(outDir, 'cursors-xp', 'cursors.json'), JSON.stringify(manifest, null, '\t') + '\n');
	console.log(`cursors-xp: ${XP_SYSTEM_CURSORS.length} system cursors`);
	const group = readFileSync(join(res, 'GROUP_CURSOR/100'));
	const id = group.readUInt16LE(6 + 12);
	const arrow = decodeMonoCursor(new Uint8Array(readFileSync(join(res, `CURSOR/${id}`))));
	writeFileSync(join(outDir, 'cursor-xp-arrow.png'), encodeCursorPng(arrow));
	console.log(`cursor-xp-arrow.png ${arrow.width}x${arrow.height} hot ${arrow.hotX},${arrow.hotY}`);
}

if (command === 'files') await commandFiles();
else if (command === 'cursors') await commandCursors();
else if (command === 'capture') await commandCapture();
else if (command === 'build') commandBuild();
else {
	console.error('usage: extract-windows-boot-assets.mjs files|capture|build|cursors [--work DIR] [--os KEY] [--seconds N]');
	process.exit(1);
}
