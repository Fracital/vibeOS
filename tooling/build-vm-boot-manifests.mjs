#!/usr/bin/env -S node --experimental-transform-types
// Static boot manifests for vibeBox presets streamed from extent maps
// (.vext.br). Opens each guest disk through its extent map and the local pack
// cache, reads the NTFS or FAT volume, and walks what a cold boot to the
// desktop loads: the boot chain, every driver and auto-start service the
// SYSTEM hive names, the shell (explorer.exe, or progman.exe on 3.x and
// NT 3.x) and every DLL in the static import tables (PE import directory, NE
// module reference table, API sets resolved through apisetschema.dll),
// recursively, plus registry hives, the fonts the Fonts key or WIN.INI lists,
// the wallpaper, theme, cursors, logon sounds, icon cache and the Start menu
// and desktop shortcuts. Every file is resolved to the packs and decompressed
// byte ranges that hold it. The recorded working sets (vm-working-sets.json)
// only list packs one probe run happened to touch; this list comes from the
// disk itself, so it covers presets nobody recorded and reads a recording
// missed. Output:
//   public/catalogs/vm-boot-manifests.json.br  per preset: files (path, size,
//     reason, [pack, offset, length] ranges) and packs with compressed sizes
//   public/catalogs/vm-working-sets.json  a "manifest" pack list per preset,
//     which vmBootPrefetch.ts merges with the recorded lists at VM start
//
//   node --experimental-transform-types tooling/build-vm-boot-manifests.mjs
//     [--os winxp,win98] [--cache-dir ~/.cache/vibeos-vpack] [--no-write] [--verbose]
//     [--detail public/catalogs/vm-boot-manifests.json.br] [--working-sets public/catalogs/vm-working-sets.json]
//
// --os takes vibeBox preset keys with or without "vibedos-"; the default is
// every vibeDOS preset whose first hard disk streams from an extent map and
// holds a Windows shell. Packs the walk must read are downloaded into the
// cache (same file names as tooling/record-vm-boot-manifest.mjs); packs it
// only maps are sized with a HEAD request.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.endsWith('.css')) return { url: 'data:text/javascript,', shortCircuit: true };
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { parseCatalogExtentMap } = await import('../src/dos/catalogExtentBlockDevice.ts');
const { findNtfsPartitions, readNtfsVolume, ntfsPath, ntfsFileOffsetToLba, decodeRuns } = await import('../src/dos/ntfsExtentMap.ts');
const { parseRegfHive, isRegfHive } = await import('../src/nt/regfParser.ts');
const { vibeBoxStore } = await import('../src/dom/vibebox/model.ts');

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : fallback;
};
const cacheDir = option('--cache-dir', join(os.homedir(), '.cache/vibeos-vpack'));
const write = !args.includes('--no-write');
const verbose = args.includes('--verbose');
const detailOut = resolve(option('--detail', join(root, 'public/catalogs/vm-boot-manifests.json.br')));
const setsFile = resolve(option('--working-sets', join(root, 'public/catalogs/vm-working-sets.json')));
// decoded packs kept in memory; a walk touches 30 to 90 packs of 15 to 30 MB decoded
const PACK_LRU_BYTES = 2.5 * 1024 ** 3;
const SPARSE_NEED_BYTES = 16 * 1024;
const SPARSE_PACK_BYTES = 2 * 1024 * 1024;
// logon loads every font the Fonts key lists but reads little more than the table directory
// and naming tables of each; glyph data is read for the fonts the shell draws with
const FONT_FULL_BYTES = 256 * 1024;
const FONT_HEAD_BYTES = 64 * 1024;
const UI_FONT = /^(tahoma|tahomabd|segoeui|segoeuib|micross|marlett|sserif|serife|vga|app|cga|ega|8514|dos|courf|coure|smalle|smallf|modern)/i;
const headRuns = (runs, bytes) => {
	const out = [];
	let left = Math.ceil(bytes / 512);
	for (const [lba, n] of runs) {
		if (left <= 0) break;
		out.push([lba, Math.min(n, left)]);
		left -= n;
	}
	return out;
};

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u48 = (b, o) => u32(b, o) + u16(b, o + 4) * 0x100000000;
const ascii = (b, o, max = 260) => {
	let s = '';
	for (let i = o; i < b.length && i < o + max && b[i]; i++) s += String.fromCharCode(b[i]);
	return s;
};
const utf16 = (b, o, bytes) => {
	let s = '';
	for (let i = 0; i + 1 < bytes; i += 2) s += String.fromCharCode(u16(b, o + i));
	return s;
};

// ---- pack cache and the streamed disk ----

mkdirSync(cacheDir, { recursive: true });
const cachePath = (url) => join(cacheDir, url.replace(/^https?:\/\//, '').replace(/[^A-Za-z0-9._-]+/g, '_'));
const downloadSync = (url) => {
	const file = cachePath(url);
	if (!existsSync(file)) {
		const tmp = `${file}.${process.pid}.tmp`;
		execFileSync('curl', ['-fsSL', '--retry', '3', '--connect-timeout', '15', '--max-time', '300', '-o', tmp, url], { stdio: ['ignore', 'ignore', 'pipe'] });
		renameSync(tmp, file);
	}
	return file;
};
const downloadAsync = async (url) => {
	const file = cachePath(url);
	if (existsSync(file)) return file;
	for (let attempt = 0; ; attempt++) {
		try {
			const res = await fetch(url);
			if (!res.ok) throw Error(`HTTP ${res.status} for ${url}`);
			const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
			writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
			renameSync(tmp, file);
			return file;
		} catch (err) {
			if (attempt >= 2) throw err;
		}
	}
};
const parallel = async (items, limit, fn) => {
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) await fn(items[next++]);
		})
	);
};
const remoteSizes = new Map();
const packSize = async (url) => {
	const file = cachePath(url);
	if (existsSync(file)) return statSync(file).size;
	if (remoteSizes.has(url)) return remoteSizes.get(url);
	let size = 0;
	try {
		const res = await fetch(url, { method: 'HEAD' });
		size = Number(res.headers.get('content-length')) || 0;
	} catch {
		size = 0;
	}
	remoteSizes.set(url, size);
	return size;
};

class StreamedDisk {
	constructor(mapUrl) {
		this.mapUrl = mapUrl;
		const map = parseCatalogExtentMap(new Uint8Array(readFileSync(downloadSync(mapUrl))));
		this.extents = map.extents;
		this.count = map.extents.length >>> 2;
		this.totalSectors = map.totalSectors;
		this.packUrls = map.packUrls.map((u) => new URL(u, mapUrl).href);
		this.decoded = new Map();
		this.decodedBytes = 0;
		this.touched = new Set();
	}

	// first extent whose end lies past lba
	firstAtOrAfter(lba) {
		let lo = 0;
		let hi = this.count;
		const e = this.extents;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (e[mid * 4] + e[mid * 4 + 1] <= lba) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	pack(id) {
		const hit = this.decoded.get(id);
		if (hit) {
			this.decoded.delete(id);
			this.decoded.set(id, hit);
			return hit;
		}
		this.touched.add(id);
		const url = this.packUrls[id];
		const raw = readFileSync(downloadSync(url));
		const data = url.endsWith('.br') ? zlib.brotliDecompressSync(raw) : raw;
		this.decoded.set(id, data);
		this.decodedBytes += data.length;
		for (const [old, buf] of this.decoded) {
			if (this.decodedBytes <= PACK_LRU_BYTES || old === id) break;
			this.decoded.delete(old);
			this.decodedBytes -= buf.length;
		}
		return data;
	}

	read(lba, n) {
		const out = new Uint8Array(n * 512);
		const end = lba + n;
		const e = this.extents;
		for (let i = this.firstAtOrAfter(lba); i < this.count && e[i * 4] < end; i++) {
			const start = e[i * 4];
			const s = Math.max(lba, start);
			const t = Math.min(end, start + e[i * 4 + 1]);
			if (t <= s) continue;
			const data = this.pack(e[i * 4 + 2]);
			const off = e[i * 4 + 3] + (s - start) * 512;
			out.set(data.subarray(off, off + (t - s) * 512), (s - lba) * 512);
		}
		return out;
	}

	// [packId, decompressed offset, length] for every extent piece under the runs, coalesced
	ranges(runs) {
		const out = [];
		const e = this.extents;
		for (const [lba, n] of runs) {
			const end = lba + n;
			for (let i = this.firstAtOrAfter(lba); i < this.count && e[i * 4] < end; i++) {
				const start = e[i * 4];
				const s = Math.max(lba, start);
				const t = Math.min(end, start + e[i * 4 + 1]);
				if (t <= s) continue;
				out.push([e[i * 4 + 2], e[i * 4 + 3] + (s - start) * 512, (t - s) * 512]);
			}
		}
		out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
		const merged = [];
		for (const r of out) {
			const last = merged[merged.length - 1];
			if (last && last[0] === r[0] && r[1] <= last[1] + last[2]) last[2] = Math.max(last[2], r[1] + r[2] - last[1]);
			else merged.push([...r]);
		}
		return merged;
	}

	async ensure(runs) {
		const ids = [...new Set(this.ranges(runs).map((r) => r[0]))];
		await parallel(ids.map((id) => this.packUrls[id]), 8, downloadAsync);
	}
}

// ---- volumes: a common entry shape over NTFS and FAT ----
// entry: { path, name, size, isDir, parent (entry|null), dataRuns: [[lba, n]], recordRuns(): [[lba, n]] }
// volume: { entries, byPath, byName, children, readEntry(e), lookupRuns(dir, name): [[lba, n]] }

const lower = (p) => p.toLowerCase().replace(/\//g, '\\');

function indexEntries(entries) {
	const byPath = new Map();
	const byName = new Map();
	const children = new Map();
	for (const f of entries) {
		byPath.set(lower(f.path), f);
		const n = f.name.toLowerCase();
		if (!byName.has(n)) byName.set(n, []);
		byName.get(n).push(f);
		if (f.parent) {
			if (!children.has(f.parent)) children.set(f.parent, []);
			children.get(f.parent).push(f);
		}
	}
	return { byPath, byName, children };
}

// MS-XCA LZ77+Huffman ("XPRESS Huffman"), the codec of WOF XPRESS4K/8K/16K chunks that
// compacted Windows 8.1 and 10 installs store system files in
function xpressHuffmanDecode(src, outLen) {
	const out = new Uint8Array(outLen);
	let pos = 0;
	let op = 0;
	const lens = new Uint8Array(512);
	const table = new Uint16Array(1 << 15);
	while (op < outLen) {
		if (pos + 260 > src.length) throw Error('xpress: truncated table');
		for (let i = 0; i < 256; i++) {
			lens[i * 2] = src[pos + i] & 15;
			lens[i * 2 + 1] = src[pos + i] >> 4;
		}
		pos += 256;
		// canonical codes in (length, symbol) order; table entry = symbol << 4 | length
		table.fill(0);
		let code = 0;
		for (let len = 1; len <= 15; len++) {
			for (let sym = 0; sym < 512; sym++) {
				if (lens[sym] !== len) continue;
				const span = 1 << (15 - len);
				const base = code << (15 - len);
				if (base + span > table.length) throw Error('xpress: bad code lengths');
				table.fill((sym << 4) | len, base, base + span);
				code++;
			}
			code <<= 1;
		}
		let bits = ((src[pos] | (src[pos + 1] << 8)) << 16) | src[pos + 2] | (src[pos + 3] << 8);
		bits >>>= 0;
		pos += 4;
		let extra = 16;
		const consume = (n) => {
			bits = (bits << n) >>> 0;
			extra -= n;
			if (extra < 0) {
				bits = (bits | ((src[pos] | (src[pos + 1] << 8)) << -extra)) >>> 0;
				pos += 2;
				extra += 16;
			}
		};
		const blockEnd = Math.min(outLen, op + 65536);
		while (op < blockEnd) {
			const t = table[bits >>> 17];
			const len = t & 15;
			if (!len) throw Error('xpress: invalid code');
			let sym = t >> 4;
			consume(len);
			if (sym < 256) {
				out[op++] = sym;
				continue;
			}
			sym -= 256;
			let length = sym & 15;
			const offBits = sym >> 4;
			if (length === 15) {
				length = src[pos++];
				if (length === 255) {
					length = src[pos] | (src[pos + 1] << 8);
					pos += 2;
					if (length === 0) {
						length = u32(src, pos);
						pos += 4;
					}
					length -= 15;
				}
				length += 15;
			}
			length += 3;
			const offset = (offBits ? bits >>> (32 - offBits) : 0) + (1 << offBits);
			if (offBits) consume(offBits);
			if (offset > op) throw Error('xpress: offset before start');
			for (let i = 0; i < length && op < outLen; i++, op++) out[op] = out[op - offset];
		}
	}
	return out;
}

// WOF LZX (32 KiB chunks, Tiny 10's CompactOS files) through wimlib's decompressor, the same
// libwim.so.15 and python3 ctypes route tooling/extract-windows-boot-assets.mjs takes
const LZX_PY = `
import ctypes, struct, sys
size = int(sys.argv[1])
data = sys.stdin.buffer.read()
w = ctypes.CDLL('libwim.so.15')
w.wimlib_create_decompressor.argtypes = [ctypes.c_int, ctypes.c_size_t, ctypes.POINTER(ctypes.c_void_p)]
w.wimlib_decompress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p]
dec = ctypes.c_void_p()
assert w.wimlib_create_decompressor(2, 32768, ctypes.byref(dec)) == 0
n = (size + 32767) // 32768
wide = size > 0xffffffff
fmt = '<%d%s' % (n - 1, 'Q' if wide else 'I')
base = (n - 1) * (8 if wide else 4)
table = [0] + list(struct.unpack(fmt, data[:base])) + [len(data) - base]
out = sys.stdout.buffer
for i in range(n):
    c = data[base + table[i]:base + table[i + 1]]
    want = min(32768, size - i * 32768)
    if len(c) == want:
        out.write(c)
        continue
    buf = ctypes.create_string_buffer(want)
    assert w.wimlib_decompress(c, len(c), buf, want, dec) == 0
    out.write(buf.raw)
`;
let lzxBroken = false;
function lzxWofDecode(raw, size) {
	if (lzxBroken) return null;
	try {
		return new Uint8Array(execFileSync('python3', ['-I', '-c', LZX_PY, String(size)], { input: raw, maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }));
	} catch (err) {
		lzxBroken = true;
		console.log(`  WOF LZX decode unavailable (${String(err.message).split('\n')[0]}): compacted files are mapped but not walked`);
		return null;
	}
}

function openNtfs(disk, partLba) {
	const read = (lba, n) => disk.read(lba, n);
	const vol = readNtfsVolume(read, partLba);
	const spc = vol.clusterBytes / 512;
	const mft = vol.files.get(0);
	const recordSectors = vol.recordBytes / 512;
	const recordLba = (rec) => ntfsFileOffsetToLba(vol, mft, rec * vol.recordBytes);
	const fixup = (b) => {
		const usaOff = u16(b, 4);
		const usaCount = u16(b, 6);
		for (let i = 1; i < usaCount; i++) {
			const end = i * 512 - 2;
			if (end + 2 > b.length) break;
			b[end] = b[usaOff + i * 2];
			b[end + 1] = b[usaOff + i * 2 + 1];
		}
		return b;
	};
	const recordBytes = (rec) => {
		const lba = recordLba(rec);
		if (lba < 0) return null;
		const b = fixup(read(lba, recordSectors).slice());
		return u32(b, 0) === 0x454c4946 ? b : null;
	};
	// attributes the shared parser skips: the $I30 index root and allocation of a directory,
	// named streams (WofCompressedData on compacted Windows 8.1 and 10 files), the WOF reparse
	// point and resident data
	const attributes = (b) => {
		const out = { i30: [], indexRoot: null, streams: [], resident: null, wofAlgorithm: -1 };
		let o = u16(b, 0x14);
		while (o + 16 <= b.length) {
			const type = u32(b, o);
			if (type === 0xffffffff) break;
			const len = u32(b, o + 4);
			if (len < 16 || o + len > b.length) break;
			const nonRes = b[o + 8];
			const nameLen = b[o + 9];
			const name = nameLen ? utf16(b, o + u16(b, o + 10), nameLen * 2) : '';
			if (nonRes) {
				const startVcn = Number(u48(b, o + 0x10));
				const runs = decodeRuns(b, o + u16(b, o + 0x20), o + len, startVcn);
				if (type === 0xa0 && name === '$I30') out.i30.push(...runs);
				else if (type === 0x80 && name) out.streams.push({ name, runs, size: startVcn === 0 ? Number(u48(b, o + 0x30)) : 0 });
			} else {
				const value = o + u16(b, o + 0x14);
				const valueLen = u32(b, o + 0x10);
				if (type === 0x80 && !name) out.resident = b.slice(value, value + valueLen);
				else if (type === 0x90 && name === '$I30') out.indexRoot = b.slice(value, value + valueLen);
				// IO_REPARSE_TAG_WOF, file provider: algorithm after the WOF and provider versions
				else if (type === 0xc0 && u32(b, value) === 0x80000017 && u32(b, value + 12) === 2) out.wofAlgorithm = u32(b, value + 20);
			}
			o += len;
		}
		return out;
	};
	const toLba = (runs, maxBytes = Infinity) => {
		const out = [];
		const limit = Math.ceil(maxBytes / vol.clusterBytes);
		for (const [vcn, lcn, len] of runs) {
			const take = Math.min(len, limit - vcn);
			if (take > 0 && lcn >= 0) out.push([partLba + lcn * spc, take * spc]);
		}
		return out;
	};
	// bytes of a run list placed by VCN, so sparse holes and extension-record order are kept
	const readRuns = (runs, size) => {
		const out = new Uint8Array(size);
		for (const [vcn, lcn, len] of runs) {
			const at = vcn * vol.clusterBytes;
			if (lcn < 0 || at >= size) continue;
			const n = Math.min(len * vol.clusterBytes, size - at);
			out.set(read(partLba + lcn * spc, Math.ceil(n / 512)).subarray(0, n), at);
		}
		return out;
	};
	const hasData = (f) => f.runs.some((r) => r[1] >= 0);
	const wofCache = new Map();
	const wofOf = (e) => {
		if (!wofCache.has(e.record)) {
			const b = !e.isDir && !e.file.resident && !hasData(e.file) && e.size > 0 ? recordBytes(e.record) : null;
			const a = b ? attributes(b) : null;
			const stream = a?.streams.find((s) => s.name === 'WofCompressedData');
			wofCache.set(e.record, stream && a.wofAlgorithm >= 0 ? { ...stream, algorithm: a.wofAlgorithm } : null);
		}
		return wofCache.get(e.record);
	};
	const readWof = (e, wof) => {
		const raw = readRuns(wof.runs, wof.size);
		if (wof.algorithm === 1) return lzxWofDecode(raw, e.size);
		const chunk = { 0: 4096, 2: 8192, 3: 16384 }[wof.algorithm];
		if (!chunk) return null;
		const n = Math.ceil(e.size / chunk);
		const wide = e.size > 0xffffffff;
		const tableBytes = (n - 1) * (wide ? 8 : 4);
		const at = (i) => (i === 0 ? 0 : wide ? Number(u48(raw, (i - 1) * 8)) : u32(raw, (i - 1) * 4));
		const out = new Uint8Array(e.size);
		for (let i = 0; i < n; i++) {
			const start = tableBytes + at(i);
			const end = i === n - 1 ? raw.length : tableBytes + at(i + 1);
			const want = Math.min(chunk, e.size - i * chunk);
			const src = raw.subarray(start, end);
			out.set(src.length === want ? src : xpressHuffmanDecode(src, want), i * chunk);
		}
		return out;
	};
	const entries = [];
	const byRecord = new Map();
	for (const f of vol.files.values()) {
		let dataRuns = null;
		const e = {
			path: f.record === 5 ? '\\' : ntfsPath(vol, f.record),
			name: f.record === 5 ? '' : f.name,
			size: f.size,
			isDir: f.isDir,
			record: f.record,
			file: f,
			parent: null,
			// a compacted file keeps its bytes in the WofCompressedData stream, its $DATA is sparse
			get dataRuns() {
				if (dataRuns === null) {
					if (f.isDir) dataRuns = [];
					else if (hasData(f)) dataRuns = toLba(f.runs, f.size || Infinity);
					else dataRuns = toLba(wofOf(e)?.runs ?? []);
				}
				return dataRuns;
			},
			recordRuns() {
				const lba = recordLba(f.record);
				return lba >= 0 ? [[lba, recordSectors]] : [];
			},
		};
		entries.push(e);
		byRecord.set(f.record, e);
	}
	for (const e of entries) if (e.record !== 5) e.parent = byRecord.get(e.file.parent) ?? null;
	// index blocks a lookup of NAME in DIR reads: a descent of the $I30 B+ tree from its root,
	// comparing upcased names the way NTFS collates them
	const lookupRuns = (dir, name) => {
		const b = recordBytes(dir.record);
		const a = b ? attributes(b) : null;
		if (!a?.indexRoot) return [];
		const blockBytes = u32(a.indexRoot, 8);
		const target = name.toUpperCase();
		const visited = [];
		let node = a.indexRoot;
		let hdr = 16;
		for (let depth = 0; depth < 12; depth++) {
			let e = hdr + u32(node, hdr);
			const end = hdr + u32(node, hdr + 4);
			let next = -1;
			while (e + 16 <= end) {
				const entryLen = u16(node, e + 8);
				const flags = u16(node, e + 12);
				if (entryLen < 16) break;
				const sub = flags & 1 ? Number(u48(node, e + entryLen - 8)) : -1;
				if (flags & 2) {
					next = sub;
					break;
				}
				const key = utf16(node, e + 16 + 66, node[e + 16 + 64] * 2).toUpperCase();
				if (key === target) return visited;
				if (target < key) {
					next = sub;
					break;
				}
				e += entryLen;
			}
			if (next < 0) return visited;
			const byteOff = blockBytes >= vol.clusterBytes ? next * vol.clusterBytes : next * 512;
			const cvcn = Math.floor(byteOff / vol.clusterBytes);
			const run = a.i30.find(([v, l, n]) => l >= 0 && cvcn >= v && cvcn < v + n);
			if (!run) return visited;
			const lba = partLba + (run[1] + cvcn - run[0]) * spc + Math.floor((byteOff % vol.clusterBytes) / 512);
			visited.push([lba, blockBytes / 512]);
			node = fixup(read(lba, blockBytes / 512).slice());
			if (ascii(node, 0, 4) !== 'INDX') return visited;
			hdr = 0x18;
		}
		return visited;
	};
	const readEntry = (e) => {
		if (e.file.compressed) return null;
		if (e.file.resident) {
			const b = recordBytes(e.record);
			return b ? attributes(b).resident : null;
		}
		if (!hasData(e.file)) {
			const wof = wofOf(e);
			return wof ? readWof(e, wof) : null;
		}
		return readRuns(e.file.runs, e.size);
	};
	return { fsType: 'ntfs', entries, readEntry, lookupRuns, ...indexEntries(entries) };
}

function openFat(disk, vbrLba) {
	const read = (lba, n) => disk.read(lba, n);
	const vbr = read(vbrLba, 1);
	const bps = u16(vbr, 11);
	const spc = vbr[13];
	const reserved = u16(vbr, 14);
	const nfats = vbr[16];
	const rootEntries = u16(vbr, 17);
	const total = u16(vbr, 19) || u32(vbr, 32);
	const fatSize = u16(vbr, 22) || u32(vbr, 36);
	const spb = bps / 512;
	const rootSectors = Math.ceil((rootEntries * 32) / bps);
	const firstData = reserved + nfats * fatSize + rootSectors;
	const clusters = Math.floor((total - firstData) / spc);
	const kind = rootEntries === 0 ? 32 : clusters < 4085 ? 12 : 16;
	const fatLba = vbrLba + reserved * spb;
	const fat = read(fatLba, fatSize * spb);
	const next = (c) => {
		if (kind === 32) return u32(fat, c * 4) & 0x0fffffff;
		if (kind === 16) return u16(fat, c * 2);
		const v = u16(fat, Math.floor((c * 3) / 2));
		return c & 1 ? v >> 4 : v & 0xfff;
	};
	const eoc = kind === 32 ? 0x0ffffff8 : kind === 16 ? 0xfff8 : 0xff8;
	const clusterLba = (c) => vbrLba + (firstData + (c - 2) * spc) * spb;
	const chain = (c, maxBytes = Infinity) => {
		const runs = [];
		const seen = new Set();
		let left = Math.ceil(maxBytes / (spc * bps));
		while (c >= 2 && c < eoc && !seen.has(c) && left-- > 0) {
			seen.add(c);
			const lba = clusterLba(c);
			const last = runs[runs.length - 1];
			if (last && last[0] + last[1] === lba) last[1] += spc * spb;
			else runs.push([lba, spc * spb]);
			c = next(c);
		}
		return runs;
	};
	const readRuns = (runs) => {
		const parts = runs.map(([l, n]) => read(l, n));
		const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
		let at = 0;
		for (const p of parts) {
			out.set(p, at);
			at += p.length;
		}
		return out;
	};
	const rootRuns = kind === 32 ? chain(u32(vbr, 44)) : [[vbrLba + (reserved + nfats * fatSize) * spb, rootSectors * spb]];
	const rootEntry = { path: '\\', name: '', size: 0, isDir: true, parent: null, dataRuns: [], dirRuns: rootRuns };
	const entries = [rootEntry];
	const walk = (dir, depth) => {
		const bytes = readRuns(dir.dirRuns);
		let lfn = '';
		for (let o = 0; o + 32 <= bytes.length; o += 32) {
			const first = bytes[o];
			if (first === 0) break;
			const attr = bytes[o + 11];
			if (first === 0xe5) {
				lfn = '';
				continue;
			}
			if (attr === 0x0f) {
				let part = '';
				for (const off of [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]) {
					const ch = u16(bytes, o + off);
					if (ch === 0 || ch === 0xffff) break;
					part += String.fromCharCode(ch);
				}
				lfn = first & 0x40 ? part : part + lfn;
				continue;
			}
			if (attr & 0x08) {
				lfn = '';
				continue;
			}
			const base = ascii(bytes.subarray(o, o + 8), 0, 8).trimEnd();
			const ext = ascii(bytes.subarray(o + 8, o + 11), 0, 3).trimEnd();
			const short = ext ? `${base}.${ext}` : base;
			const name = lfn || short;
			lfn = '';
			if (short === '.' || short === '..') continue;
			const cluster = (kind === 32 ? u16(bytes, o + 20) << 16 : 0) | u16(bytes, o + 26);
			const size = u32(bytes, o + 28);
			const isDir = Boolean(attr & 0x10);
			const e = {
				path: (dir.path === '\\' ? '' : dir.path) + '\\' + name,
				name,
				short,
				size,
				isDir,
				parent: dir,
				dataRuns: isDir ? [] : chain(cluster, size),
				dirRuns: isDir ? chain(cluster) : [],
			};
			entries.push(e);
			if (isDir && depth < 24) walk(e, depth + 1);
		}
	};
	walk(rootEntry, 0);
	for (const e of entries) e.recordRuns = () => [];
	const index = indexEntries(entries);
	// 8.3 aliases: 16-bit Windows and the ini files name files by their short names
	for (const e of entries) {
		if (!e.short || e.short.toLowerCase() === e.name.toLowerCase()) continue;
		const parentPath = e.parent && e.parent.path !== '\\' ? lower(e.parent.path) : '';
		index.byPath.set(`${parentPath}\\${e.short.toLowerCase()}`, e);
		const n = e.short.toLowerCase();
		if (!index.byName.has(n)) index.byName.set(n, []);
		index.byName.get(n).push(e);
	}
	const readEntry = (e) => {
		const bytes = readRuns(e.dataRuns);
		return bytes.subarray(0, Math.min(e.size, bytes.length));
	};
	const fatEntry = { path: '$fat', name: '$fat', size: fatSize * bps, isDir: false, parent: null, dataRuns: [[fatLba, fatSize * spb]], recordRuns: () => [] };
	// a FAT lookup scans the whole directory
	return { fsType: `fat${kind}`, entries, readEntry, fatEntry, lookupRuns: (dir) => dir.dirRuns, ...index };
}

function openVolume(disk) {
	const mbr = disk.read(0, 1);
	const isNtfs = (b) => ascii(b, 3, 4) === 'NTFS';
	const looksLikeFat = (b) => (b[0] === 0xeb || b[0] === 0xe9) && u16(b, 11) >= 512 && b[13] > 0;
	const ntfs = findNtfsPartitions((lba, n) => disk.read(lba, n));
	if (ntfs.length > 0) {
		// the system volume is the largest NTFS partition (Windows 7 and later boot from a small one)
		let best = ntfs[0];
		let bestSize = -1;
		for (const lba of ntfs) {
			const b = disk.read(lba, 1);
			const size = u32(b, 0x28) + u32(b, 0x2c) * 0x100000000;
			if (size > bestSize) {
				best = lba;
				bestSize = size;
			}
		}
		return { ...openNtfs(disk, best), partitions: ntfs };
	}
	if (looksLikeFat(mbr) && !isNtfs(mbr) && !(mbr[0x1be + 4] && u32(mbr, 0x1be + 8))) return openFat(disk, 0);
	for (let i = 0; i < 4; i++) {
		const e = 0x1be + i * 16;
		const start = u32(mbr, e + 8);
		if (!mbr[e + 4] || !start) continue;
		const b = disk.read(start, 1);
		if (looksLikeFat(b)) return openFat(disk, start);
	}
	return null;
}

// ---- executable import tables ----

function peSections(b, lfanew) {
	const nsec = u16(b, lfanew + 6);
	const sizeOpt = u16(b, lfanew + 20);
	const opt = lfanew + 24;
	const secs = [];
	for (let i = 0; i < nsec; i++) {
		const s = opt + sizeOpt + i * 40;
		if (s + 40 > b.length) break;
		secs.push({ name: ascii(b, s, 8), vsize: u32(b, s + 8), va: u32(b, s + 12), rawSize: u32(b, s + 16), raw: u32(b, s + 20) });
	}
	return { opt, secs };
}

function rvaToOffset(secs, rva) {
	for (const s of secs) if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawSize)) return rva - s.va + s.raw;
	return rva;
}

// module names an executable imports at load time: PE import directory or NE module references
function importedModules(b) {
	if (!b || b.length < 64 || b[0] !== 0x4d || b[1] !== 0x5a) return { kind: 'none', names: [] };
	const lfanew = u32(b, 0x3c);
	if (lfanew + 64 > b.length) return { kind: 'mz', names: [] };
	if (u32(b, lfanew) === 0x00004550) {
		const { opt, secs } = peSections(b, lfanew);
		const magic = u16(b, opt);
		const dirs = opt + (magic === 0x20b ? 112 : 96);
		const count = u32(b, opt + (magic === 0x20b ? 108 : 92));
		if (count < 2) return { kind: 'pe', names: [] };
		const importRva = u32(b, dirs + 8);
		if (!importRva) return { kind: 'pe', names: [] };
		const names = [];
		for (let d = rvaToOffset(secs, importRva); d + 20 <= b.length; d += 20) {
			const nameRva = u32(b, d + 12);
			if (!nameRva && !u32(b, d + 16)) break;
			const name = ascii(b, rvaToOffset(secs, nameRva), 128);
			if (name) names.push(name);
			if (names.length > 512) break;
		}
		return { kind: 'pe', names };
	}
	if (u16(b, lfanew) === 0x454e) {
		const modCount = u16(b, lfanew + 0x1e);
		const modTable = lfanew + u16(b, lfanew + 0x28);
		const namesTable = lfanew + u16(b, lfanew + 0x2a);
		const names = [];
		for (let i = 0; i < modCount; i++) {
			const at = namesTable + u16(b, modTable + i * 2);
			const len = b[at];
			if (!len || at + 1 + len > b.length) continue;
			names.push(ascii(b, at + 1, len));
		}
		return { kind: 'ne', names };
	}
	return { kind: 'mz', names: [] };
}

// API set schema in apisetschema.dll's .apiset section: versions 2 (Windows 7), 4 (8.1) and 6 (10)
function parseApiSetSchema(b) {
	const lfanew = u32(b, 0x3c);
	const { secs } = peSections(b, lfanew);
	const sec = secs.find((s) => s.name === '.apiset');
	if (!sec) return null;
	const base = sec.raw;
	const version = u32(b, base);
	const map = new Map();
	const strip = (n) => n.toLowerCase().replace(/\.dll$/, '').replace(/^(api-|ext-)/, '');
	const stripVersion = (n) => n.replace(/-\d+$/, '');
	if (version === 2) {
		const count = u32(b, base + 4);
		for (let i = 0; i < count; i++) {
			const e = base + 8 + i * 12;
			const name = utf16(b, base + u32(b, e), u32(b, e + 4));
			const data = base + u32(b, e + 8);
			if (u32(b, data) === 0) continue;
			const host = utf16(b, base + u32(b, data + 4 + 8), u32(b, data + 4 + 12));
			map.set(stripVersion(strip(name)), host);
		}
	} else if (version === 4) {
		const count = u32(b, base + 12);
		for (let i = 0; i < count; i++) {
			const e = base + 16 + i * 24;
			const name = utf16(b, base + u32(b, e + 4), u32(b, e + 8));
			const data = base + u32(b, e + 20);
			if (u32(b, data + 4) === 0) continue;
			const host = utf16(b, base + u32(b, data + 8 + 12), u32(b, data + 8 + 16));
			map.set(stripVersion(strip(name)), host);
		}
	} else if (version === 6) {
		const count = u32(b, base + 12);
		const entryOff = u32(b, base + 16);
		for (let i = 0; i < count; i++) {
			const e = base + entryOff + i * 24;
			const name = utf16(b, base + u32(b, e + 4), u32(b, e + 12));
			if (u32(b, e + 20) === 0) continue;
			const v = base + u32(b, e + 16);
			const host = utf16(b, base + u32(b, v + 12), u32(b, v + 16));
			// v6 names stop before the last version digit ("api-ms-win-core-file-l1-2")
			map.set(strip(name), host);
		}
	} else return null;
	return { version, resolve: (dll) => map.get(stripVersion(strip(dll))) ?? null };
}

// ---- registry ----

const subkey = (k, path) => {
	let cur = k;
	for (const part of path.split('\\').filter(Boolean)) {
		cur = cur?.subkeys.find((s) => s.name.toLowerCase() === part.toLowerCase()) ?? null;
		if (!cur) return null;
	}
	return cur;
};
const regValue = (k, name) => k?.values.find((v) => v.name.toLowerCase() === name.toLowerCase())?.value?.data ?? null;

// Windows 9x CREG hives (SYSTEM.DAT, USER.DAT): RGDB blocks hold every key's leaf name and
// its values; key paths live in the RGKN tree, which the leaf names are enough to skip here
function cregValues(b) {
	const out = [];
	if (!b || ascii(b, 0, 4) !== 'CREG') return out;
	for (let at = 0; (at = b.indexOf(0x52, at)) >= 0 && at + 32 < b.length; at++) {
		if (ascii(b, at, 4) !== 'RGDB') continue;
		const size = u32(b, at + 4);
		const end = Math.min(b.length, at + size);
		let o = at + 0x20;
		while (o + 20 <= end) {
			const recSize = u32(b, o);
			if (recSize < 20 || o + recSize > end) break;
			const nameLen = u16(b, o + 12);
			const nValues = u16(b, o + 14);
			const keyName = ascii(b, o + 20, nameLen);
			let v = o + 20 + nameLen;
			for (let i = 0; i < nValues && v + 12 <= o + recSize; i++) {
				const type = u32(b, v);
				const vNameLen = u16(b, v + 8);
				const dataLen = u16(b, v + 10);
				const name = ascii(b, v + 12, vNameLen);
				const data = type === 1 || type === 2 ? ascii(b, v + 12 + vNameLen, dataLen) : null;
				out.push({ key: keyName, name, data });
				v += 12 + vNameLen + dataLen;
			}
			o += recSize;
		}
		at = end - 1;
	}
	return out;
}

const parseIni = (text) => {
	const sections = new Map();
	let cur = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.replace(/;.*$/, '').trim();
		if (!line) continue;
		const m = line.match(/^\[(.+)\]$/);
		if (m) {
			cur = m[1].toLowerCase();
			if (!sections.has(cur)) sections.set(cur, []);
			continue;
		}
		const eq = line.indexOf('=');
		if (cur && eq > 0) sections.get(cur).push([line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim()]);
	}
	return {
		get: (s, k) => sections.get(s.toLowerCase())?.find((e) => e[0] === k.toLowerCase())?.[1] ?? null,
		all: (s, k) => (sections.get(s.toLowerCase()) ?? []).filter((e) => !k || e[0] === k.toLowerCase()).map((e) => e[1]),
		entries: (s) => sections.get(s.toLowerCase()) ?? [],
	};
};

// file names inside a command line or a value ("rundll32.exe shell32.dll,Control_RunDLL")
const FILE_TOKEN = /[A-Za-z0-9_\\:%. ~$()#{}&+-]+?\.(?:exe|dll|sys|drv|cpl|ocx|scr|com|tsk|mod|386|vxd|ime|acm|ax|msstyles|ttf|ttc|fon|fnt|otf|bmp|jpg|cur|ani|wav|nls|grp|ini|pif|lnk)\b/gi;
const fileTokens = (s) => (typeof s === 'string' ? [...s.replace(/"/g, ' ').matchAll(FILE_TOKEN)].map((m) => m[0].trim()) : []);

// ---- one preset ----

async function buildPreset(vm) {
	const presetKey = vm.presetKey ?? vm.id;
	const mapUrl = vm.storage.hda.url;
	const disk = new StreamedDisk(mapUrl);
	const vol = openVolume(disk);
	if (!vol) return { presetKey, skipped: 'no FAT or NTFS volume' };
	const files = new Map();
	const order = [];
	const missing = [];
	const add = (e, reason) => {
		if (!e || e.isDir) return null;
		if (!files.has(e)) {
			files.set(e, reason);
			order.push(e);
		}
		return e;
	};
	const look = (path) => (path ? vol.byPath.get(lower(path.startsWith('\\') ? path : '\\' + path)) ?? null : null);
	const list = (dirPath) => vol.children.get(look(dirPath) ?? (dirPath === '\\' ? vol.byPath.get('\\') : null)) ?? [];
	const readFile = async (e) => {
		if (!e) return null;
		await disk.ensure(e.dataRuns);
		try {
			return vol.readEntry(e);
		} catch {
			return null;
		}
	};

	// windows directory and family
	const rootDirs = list('\\').filter((e) => e.isDir);
	let win = null;
	let family = null;
	for (const d of rootDirs) {
		if (look(`${d.path}\\system32\\ntoskrnl.exe`)) {
			win = d.path;
			family = 'nt';
			break;
		}
	}
	if (!win)
		for (const d of rootDirs) {
			if (look(`${d.path}\\system\\kernel32.dll`) && look(`${d.path}\\explorer.exe`)) {
				win = d.path;
				family = '9x';
				break;
			}
			if (look(`${d.path}\\progman.exe`) && (look(`${d.path}\\system\\krnl386.exe`) || look(`${d.path}\\system\\user.exe`) || look(`${d.path}\\krnl386.exe`))) {
				win = d.path;
				family = '3x';
			}
		}
	if (!win) return { presetKey, skipped: `no Windows directory on ${vol.fsType}` };
	const sys = family === 'nt' ? `${win}\\system32` : `${win}\\system`;
	console.log(`${presetKey}: ${vol.fsType}, ${vol.entries.length} entries, windows ${win} (${family}), ${disk.packUrls.length} packs`);

	let apiSet = null;
	const apiSetFile = family === 'nt' ? look(`${sys}\\apisetschema.dll`) : null;
	if (apiSetFile) {
		const bytes = await readFile(apiSetFile);
		apiSet = bytes ? parseApiSetSchema(bytes) : null;
		add(apiSetFile, 'boot');
	}

	// 16-bit module names that are not file names
	const neAliases = new Map([
		['kernel', ['krnl386.exe', 'krnl286.exe', 'kernel.exe']],
		['user', ['user.exe']],
		['gdi', ['gdi.exe']],
	]);
	const iniDrivers = new Map();

	const searchDirs = (fromDir) => [fromDir, sys, family === 'nt' ? `${win}\\system` : null, win, family === 'nt' ? `${sys}\\drivers` : null].filter(Boolean);
	const findModule = (name, fromDir) => {
		let n = name.toLowerCase().trim();
		if (!n) return null;
		if (apiSet && /^(api|ext)-ms-/.test(n)) {
			const host = apiSet.resolve(n);
			if (!host) return null;
			n = host.toLowerCase();
		}
		const candidates = n.includes('.') ? [n] : [...(neAliases.get(n) ?? []), ...(iniDrivers.has(n) ? [iniDrivers.get(n)] : []), `${n}.dll`, `${n}.exe`, `${n}.drv`];
		for (const c of candidates)
			for (const d of searchDirs(fromDir)) {
				const hit = look(`${d}\\${c}`);
				if (hit && !hit.isDir) return hit;
			}
		// Windows 10 keeps one MFT name per file, often the WinSxS hard link, so fall back to the
		// file name under the Windows directory
		for (const c of candidates) {
			const hits = (vol.byName.get(c) ?? []).filter((e) => !e.isDir && lower(e.path).startsWith(lower(win)));
			if (hits.length) return hits.find((e) => /system32|system\\/i.test(e.path)) ?? hits[0];
		}
		return null;
	};

	const expand = (raw, ctx = {}) => {
		if (typeof raw !== 'string') return null;
		let p = raw.trim().replace(/^"|"$/g, '');
		p = p
			.replace(/^\\\?\?\\/, '')
			.replace(/%systemroot%|%windir%/gi, win)
			.replace(/^\\systemroot/i, win)
			.replace(/%systemdrive%/gi, '')
			.replace(/%programfiles%/gi, '\\Program Files')
			.replace(/%commonprogramfiles%/gi, '\\Program Files\\Common Files')
			.replace(/%userprofile%/gi, ctx.profile ?? '\\$noprofile')
			.replace(/%allusersprofile%/gi, ctx.allUsers ?? '\\$noprofile')
			.replace(/^[a-z]:/i, '');
		if (/%[a-z]+%/i.test(p)) return null;
		return p;
	};
	// a path or bare name from the registry or an ini file to a disk entry
	const resolveFile = (raw, ctx = {}) => {
		const p = expand(raw, ctx);
		if (!p) return null;
		if (p.includes('\\')) {
			const abs = p.startsWith('\\') ? p : `${win}\\${p}`;
			return look(abs) ?? (p.startsWith('\\') ? null : look(`\\${p}`));
		}
		return findModule(p, ctx.dir ?? win);
	};

	// recursive import walk; the queue keeps discovery order so the boot chain comes first
	const walked = new Set();
	const queue = [];
	const root = (e, reason) => {
		if (!add(e, reason)) return;
		if (!walked.has(e)) {
			walked.add(e);
			queue.push(e);
		}
	};
	const rootName = (raw, reason, ctx) => {
		if (typeof raw !== 'string' || !raw.trim()) return;
		// "%SystemRoot%\system32\svchost -k netsvcs": the program without its extension
		const bare = raw.trim().replace(/^"([^"]*)".*$/, '$1').split(/\s+/)[0];
		const tokens = fileTokens(raw);
		for (const t of tokens.length ? tokens : [/\.[a-z0-9]{2,3}$/i.test(bare) ? bare : `${bare}.exe`]) {
			const e = resolveFile(t, ctx);
			if (e) root(e, reason);
			else if (verbose && t) missing.push(`${reason}:${t}`);
		}
	};
	const drain = async () => {
		while (queue.length) {
			const batch = queue.splice(0, 16);
			await disk.ensure(batch.flatMap((e) => e.dataRuns));
			for (const e of batch) {
				const bytes = await readFile(e);
				const { names } = importedModules(bytes);
				const dir = e.parent?.path ?? win;
				for (const n of names) {
					const dep = findModule(n, dir);
					if (dep) root(dep, 'import');
					else if (verbose) missing.push(`import:${e.name}->${n}`);
				}
			}
		}
	};
	const addPath = (raw, reason, ctx) => {
		const e = resolveFile(raw, ctx);
		if (e) add(e, reason);
		else if (verbose && raw) missing.push(`${reason}:${raw}`);
		return e;
	};
	const addTree = (dirPath, reason, test = () => true, depth = 0) => {
		const dir = look(dirPath);
		if (!dir || !dir.isDir || depth > 8) return;
		for (const c of vol.children.get(dir) ?? []) {
			if (c.isDir) addTree(c.path, reason, test, depth + 1);
			else if (test(c)) add(c, reason);
		}
	};
	const shortcut = (e) => /\.(lnk|pif|url)$|^desktop\.ini$/i.test(e.name);

	let shell = null;
	if (family === 'nt') {
		for (const p of ['\\ntldr', '\\boot.ini', '\\ntdetect.com', '\\bootmgr', '\\Boot\\BCD', '\\osloader.exe']) addPath(p, 'boot');
		const bootIni = look('\\boot.ini');
		const bootText = bootIni ? Buffer.from((await readFile(bootIni)) ?? []).toString('latin1') : '';
		const pae = /\/(pae|noexecute)/i.test(bootText) && look(`${sys}\\ntkrnlpa.exe`);
		rootName(`${sys}\\${pae ? 'ntkrnlpa.exe' : 'ntoskrnl.exe'}`, 'boot');
		for (const n of ['winload.exe', 'hal.dll', 'bootvid.dll', 'kdcom.dll', 'ntdll.dll', 'smss.exe', 'csrss.exe', 'winlogon.exe', 'services.exe', 'lsass.exe', 'userinit.exe', 'win32k.sys'])
			if (look(`${sys}\\${n}`)) rootName(`${sys}\\${n}`, 'boot');
		const hiveDir = `${sys}\\config`;
		for (const h of ['SYSTEM', 'SOFTWARE', 'DEFAULT', 'SAM', 'SECURITY']) {
			addPath(`${hiveDir}\\${h}`, 'hive');
			addPath(`${hiveDir}\\${h}.LOG`, 'hive');
		}
		const hive = async (path) => {
			const e = look(path);
			const bytes = e ? await readFile(e) : null;
			if (!bytes || !isRegfHive(bytes)) return null;
			try {
				return parseRegfHive(bytes, { maxKeys: 2_000_000 }).root;
			} catch {
				return null;
			}
		};
		const system = await hive(`${hiveDir}\\SYSTEM`);
		const software = await hive(`${hiveDir}\\SOFTWARE`);
		const current = regValue(subkey(system, 'Select'), 'Current') ?? 1;
		const cs = subkey(system, `ControlSet${String(current).padStart(3, '0')}`);
		const control = subkey(cs, 'Control');
		const sm = subkey(control, 'Session Manager');

		// csrss server DLLs and the kernel-mode half from the SubSystems values
		const subsystems = subkey(sm, 'SubSystems');
		rootName(regValue(subsystems, 'Kmode'), 'boot');
		for (const m of String(regValue(subsystems, 'Windows') ?? '').matchAll(/ServerDll=([^,: ]+)/gi)) rootName(`${m[1]}.dll`, 'boot', { dir: sys });
		// smss maps every KnownDLL at boot
		for (const v of subkey(sm, 'KnownDLLs')?.values ?? []) if (typeof v.value?.data === 'string' && /\.dll$/i.test(v.value.data)) rootName(v.value.data, 'boot', { dir: sys });

		// NLS tables the kernel and the first processes map
		const nls = subkey(control, 'Nls');
		const cp = subkey(nls, 'CodePage');
		for (const name of ['ACP', 'OEMCP', 'MACCP']) {
			const id = regValue(cp, name);
			if (id) addPath(`${sys}\\${regValue(cp, String(id)) ?? `c_${id}.nls`}`, 'nls');
		}
		const lang = subkey(nls, 'Language');
		const langId = regValue(lang, 'Default');
		if (langId) addPath(`${sys}\\${regValue(lang, String(langId)) ?? 'l_intl.nls'}`, 'nls');
		for (const n of ['unicode.nls', 'locale.nls', 'sortkey.nls', 'sorttbls.nls', 'ctype.nls', 'sortdefault.nls']) if (look(`${sys}\\${n}`)) addPath(`${sys}\\${n}`, 'nls');

		// drivers (boot, system and auto start) and auto-start services
		for (const s of subkey(cs, 'Services')?.subkeys ?? []) {
			const type = regValue(s, 'Type');
			const start = regValue(s, 'Start');
			if (typeof type !== 'number' || typeof start !== 'number' || start > 2) continue;
			const image = regValue(s, 'ImagePath');
			if (type & 0x3) {
				const e = image ? resolveFile(image, { dir: `${sys}\\drivers` }) : look(`${sys}\\drivers\\${s.name}.sys`);
				if (e) root(e, 'driver');
			} else if (type & 0x30 && start === 2) {
				if (image) rootName(image, 'service', { dir: sys });
				const dll = regValue(subkey(s, 'Parameters'), 'ServiceDll') ?? regValue(s, 'ServiceDll');
				if (dll) rootName(dll, 'service', { dir: sys });
			}
		}

		// logon: gina, notification packages, the logon UI, userinit and the shell
		const winlogon = subkey(software, 'Microsoft\\Windows NT\\CurrentVersion\\Winlogon');
		rootName(regValue(winlogon, 'GinaDLL') ?? 'msgina.dll', 'logon', { dir: sys });
		rootName(regValue(winlogon, 'UIHost'), 'logon', { dir: sys });
		for (const n of subkey(winlogon, 'Notify')?.subkeys ?? []) rootName(regValue(n, 'DllName'), 'logon', { dir: sys });
		rootName(regValue(winlogon, 'Userinit') ?? 'userinit.exe', 'logon', { dir: sys });
		shell = resolveFile(fileTokens(regValue(winlogon, 'Shell') ?? 'explorer.exe')[0] ?? 'explorer.exe', { dir: win }) ?? look(`${win}\\explorer.exe`) ?? look(`${sys}\\progman.exe`);
		root(shell, 'shell');
		rootName(regValue(subkey(software, 'Microsoft\\Windows NT\\CurrentVersion\\Windows'), 'AppInit_DLLs'), 'shell', { dir: sys });
		// shell service objects explorer starts with the tray (stobject.dll, webcheck.dll)
		const clsids = subkey(software, 'Classes\\CLSID');
		for (const v of subkey(software, 'Microsoft\\Windows\\CurrentVersion\\ShellServiceObjectDelayLoad')?.values ?? []) {
			const server = regValue(subkey(clsids, `${v.value?.data}\\InprocServer32`), '');
			rootName(server, 'shell', { dir: sys });
		}
		for (const v of subkey(software, 'Microsoft\\Windows\\CurrentVersion\\Run')?.values ?? []) rootName(v.value?.data, 'run', { dir: sys });

		// fonts: the Fonts key, the font drivers and the DPI fonts of the hardware profile
		const fontsKey = subkey(software, 'Microsoft\\Windows NT\\CurrentVersion\\Fonts');
		for (const v of fontsKey?.values ?? []) {
			const f = String(v.value?.data ?? '');
			if (!f) continue;
			if (!addPath(f.includes('\\') ? f : `${win}\\Fonts\\${f}`, 'font')) addPath(f, 'font');
		}
		for (const v of subkey(software, 'Microsoft\\Windows NT\\CurrentVersion\\Font Drivers')?.values ?? []) rootName(v.value?.data, 'font', { dir: sys });
		for (const v of subkey(software, 'Microsoft\\Windows NT\\CurrentVersion\\GRE_Initialize')?.values ?? [])
			if (/\.fon$/i.test(String(v.value?.data))) addPath(`${win}\\Fonts\\${v.value.data}`, 'font');
		for (const v of subkey(cs, 'Hardware Profiles\\Current\\Software\\Fonts')?.values ?? [])
			if (/\.fon$/i.test(String(v.value?.data))) addPath(`${win}\\Fonts\\${v.value.data}`, 'font');

		// profiles: the autologon user when set, else every local user
		const profileList = subkey(software, 'Microsoft\\Windows NT\\CurrentVersion\\ProfileList');
		const profilesDir = expand(regValue(profileList, 'ProfilesDirectory') ?? '') || '\\Documents and Settings';
		const allUsersName = regValue(profileList, 'AllUsersProfile');
		const allUsersDir =
			expand(regValue(profileList, 'ProgramData') ?? '') ||
			(allUsersName ? `${profilesDir}\\${allUsersName}` : look(`${win}\\Profiles\\All Users`) ? `${win}\\Profiles\\All Users` : `${profilesDir}\\All Users`);
		let profiles = (profileList?.subkeys ?? [])
			.filter((k) => /^S-1-5-21-/.test(k.name))
			.map((k) => expand(regValue(k, 'ProfileImagePath')))
			.filter((p) => p && look(`${p}\\NTUSER.DAT`));
		if (profiles.length === 0)
			for (const base of ['\\Documents and Settings', '\\Users', `${win}\\Profiles`])
				for (const d of list(base)) if (d.isDir && look(`${d.path}\\NTUSER.DAT`) && !/^(default|all users|default user|public)$/i.test(d.name)) profiles.push(d.path);
		const autoUser = String(regValue(winlogon, 'DefaultUserName') ?? '').toLowerCase();
		const auto = profiles.filter((p) => p.toLowerCase().endsWith(`\\${autoUser}`));
		if (auto.length) profiles = auto;
		const softwareShellFolders = subkey(software, 'Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders');
		const commonDirs = ['Common Start Menu', 'Common Desktop', 'Common Programs', 'Common Startup']
			.map((n) => expand(regValue(softwareShellFolders, n), { allUsers: allUsersDir }))
			.filter(Boolean);
		if (commonDirs.length === 0) commonDirs.push(`${allUsersDir}\\Start Menu`, `${allUsersDir}\\Desktop`, `${allUsersDir}\\Microsoft\\Windows\\Start Menu`);
		for (const d of commonDirs) addTree(d, /desktop/i.test(d) ? 'desktop' : 'startmenu', /desktop/i.test(d) ? (e) => e.size < 1 << 20 : shortcut);

		for (const profile of profiles) {
			for (const p of ['NTUSER.DAT', 'ntuser.dat.LOG', 'NTUSER.DAT.LOG1', 'Local Settings\\Application Data\\Microsoft\\Windows\\UsrClass.dat', 'AppData\\Local\\Microsoft\\Windows\\UsrClass.dat'])
				if (look(`${profile}\\${p}`)) addPath(`${profile}\\${p}`, 'hive');
			const user = await hive(`${profile}\\NTUSER.DAT`);
			const ctx = { profile, allUsers: allUsersDir, dir: sys };
			const desktopKey = subkey(user, 'Control Panel\\Desktop');
			for (const name of ['Wallpaper', 'OriginalWallpaper', 'ConvertedWallpaper', 'TranscodedImageCache'])
				if (typeof regValue(desktopKey, name) === 'string' && regValue(desktopKey, name)) addPath(regValue(desktopKey, name), 'wallpaper', ctx);
			rootName(regValue(desktopKey, 'SCRNSAVE.EXE'), 'wallpaper', ctx);
			const theme = subkey(user, 'Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager');
			addPath(regValue(theme, 'DllName'), 'theme', ctx);
			for (const v of subkey(user, 'Control Panel\\Cursors')?.values ?? []) if (v.name && typeof v.value?.data === 'string' && v.value.data) addPath(v.value.data, 'cursor', ctx);
			for (const ev of ['SystemStart', 'WindowsLogon'])
				addPath(regValue(subkey(user, `AppEvents\\Schemes\\Apps\\.Default\\${ev}\\.Current`), ''), 'sound', ctx);
			for (const v of subkey(user, 'Software\\Microsoft\\Windows\\CurrentVersion\\Run')?.values ?? []) rootName(v.value?.data, 'run', ctx);
			const userShellFolders = subkey(user, 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders');
			const dirs = ['Start Menu', 'Desktop', 'Programs', 'Startup'].map((n) => expand(regValue(userShellFolders, n), ctx)).filter(Boolean);
			if (dirs.length === 0) dirs.push(`${profile}\\Start Menu`, `${profile}\\Desktop`, `${profile}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu`);
			for (const d of dirs) addTree(d, /desktop/i.test(d) ? 'desktop' : 'startmenu', /desktop/i.test(d) ? (e) => e.size < 1 << 20 : shortcut);
			for (const p of ['Local Settings\\Application Data\\IconCache.db', 'AppData\\Local\\IconCache.db']) if (look(`${profile}\\${p}`)) addPath(`${profile}\\${p}`, 'iconcache');
			for (const e of list(`${profile}\\AppData\\Local\\Microsoft\\Windows\\Explorer`)) if (/^iconcache_.*\.db$/i.test(e.name)) add(e, 'iconcache');
		}
		addPath(`${win}\\ShellIconCache`, 'iconcache');
	} else {
		// MS-DOS boot files, then win.com and the ini files
		const config = look('\\CONFIG.SYS');
		for (const p of ['\\IO.SYS', '\\MSDOS.SYS', '\\COMMAND.COM', '\\CONFIG.SYS', '\\AUTOEXEC.BAT', '\\DBLSPACE.BIN', '\\DRVSPACE.BIN']) addPath(p, 'boot');
		const configText = config ? Buffer.from((await readFile(config)) ?? []).toString('latin1') : '';
		for (const m of configText.matchAll(/^\s*(?:device|devicehigh|install|shell)\s*=\s*(\S+)/gim)) addPath(m[1], 'boot');
		const autoexec = look('\\AUTOEXEC.BAT');
		const autoText = autoexec ? Buffer.from((await readFile(autoexec)) ?? []).toString('latin1') : '';
		for (const m of autoText.matchAll(/^\s*(?:lh\s+|loadhigh\s+)?([a-z]:)?(\\?[\w\\~$-]+\.(?:exe|com))/gim)) addPath(m[2], 'boot');
		const iniText = async (name) => {
			const e = look(`${win}\\${name}`);
			add(e, 'config');
			return e ? parseIni(Buffer.from((await readFile(e)) ?? []).toString('latin1')) : parseIni('');
		};
		addPath(`${win}\\WIN.COM`, 'boot');
		const systemIni = await iniText('SYSTEM.INI');
		const winIni = await iniText('WIN.INI');
		for (const [k, v] of systemIni.entries('boot')) {
			if (/\.(drv|dll)$/i.test(v)) iniDrivers.set(k.replace(/\.drv$/, ''), v.toLowerCase());
		}
		for (const [k, v] of systemIni.entries('boot')) {
			if (k === 'shell') continue;
			if (k === 'drivers') {
				for (const d of v.split(/\s+/)) rootName(/\./.test(d) ? d : `${d}.dll`, 'boot', { dir: sys });
				continue;
			}
			if (/\.(drv|dll|exe|fon|386|mod)$/i.test(v)) {
				const e = resolveFile(v, { dir: sys });
				if (e) /\.fon$/i.test(v) ? add(e, 'font') : root(e, 'boot');
			}
		}
		for (const v of systemIni.all('386enh', 'device')) if (!v.startsWith('*')) addPath(v, 'boot', { dir: sys });
		for (const [, v] of systemIni.entries('drivers')) if (/\./.test(v)) rootName(v, 'boot', { dir: sys });
		for (const n of ['win386.exe', 'dosx.exe', 'krnl386.exe', 'krnl286.exe', 'user.exe', 'gdi.exe', 'vmm32.vxd', 'kernel32.dll', 'user32.dll', 'gdi32.dll', 'advapi32.dll', 'msgsrv32.exe', 'mprexe.exe', 'mmtask.tsk', 'systray.exe'])
			if (look(`${sys}\\${n}`)) rootName(`${sys}\\${n}`, 'boot');
		if (family === '9x') {
			addTree(`${sys}\\VMM32`, 'boot');
			addTree(`${sys}\\IOSUBSYS`, 'boot');
		}
		const shellName = systemIni.get('boot', 'shell') ?? (family === '9x' ? 'Explorer.exe' : 'progman.exe');
		shell = resolveFile(shellName, { dir: win });
		root(shell, 'shell');
		for (const k of ['load', 'run']) for (const t of fileTokens(winIni.get('windows', k))) rootName(t, 'run', { dir: win });
		for (const [, v] of winIni.entries('fonts')) addPath(v.includes('\\') ? v : `${win}\\${family === '3x' ? 'system' : 'fonts'}\\${v}`, 'font') ?? addPath(v, 'font', { dir: sys });
		const wallpaper = winIni.get('desktop', 'wallpaper');
		if (wallpaper && !/^\(none\)$/i.test(wallpaper)) addPath(wallpaper, 'wallpaper', { dir: win });
		if (family === '3x') {
			const progman = await iniText('PROGMAN.INI');
			for (const [, v] of progman.entries('groups')) addPath(v, 'startmenu', { dir: win });
			addPath(`${win}\\REG.DAT`, 'hive');
			addPath(`${win}\\CONTROL.INI`, 'config');
		} else {
			for (const name of ['SYSTEM.DAT', 'USER.DAT', 'CLASSES.DAT']) addPath(`${win}\\${name}`, 'hive');
			const sysDat = look(`${win}\\SYSTEM.DAT`);
			const userDat = look(`${win}\\USER.DAT`);
			const sysValues = cregValues(sysDat ? await readFile(sysDat) : null);
			const userValues = cregValues(userDat ? await readFile(userDat) : null);
			for (const v of sysValues) {
				if (v.key.toLowerCase() === 'fonts' && v.data && /\.(ttf|fon|ttc|otf)$/i.test(v.data))
					addPath(v.data.includes('\\') ? v.data : `${win}\\Fonts\\${v.data}`, 'font');
				if (/^run(services)?$/i.test(v.key) && v.data) rootName(v.data, 'run', { dir: sys });
				if (v.key.toLowerCase() === 'shellserviceobjectdelayload' && v.data) {
					const clsid = v.data.toLowerCase();
					const server = sysValues.find((x, i) => x.key.toLowerCase() === 'inprocserver32' && sysValues[i - 1]?.key.toLowerCase() === clsid);
					if (server?.data) rootName(server.data, 'shell', { dir: sys });
				}
			}
			for (const v of userValues) {
				if (v.key.toLowerCase() === 'desktop' && /^(wallpaper|scrnsave\.exe)$/i.test(v.name) && v.data) addPath(v.data, 'wallpaper', { dir: win });
				if (/^run$/i.test(v.key) && v.data) rootName(v.data, 'run', { dir: sys });
			}
			for (const d of [`${win}\\Start Menu`, `${win}\\All Users\\Start Menu`]) addTree(d, 'startmenu', shortcut);
			for (const d of [`${win}\\Desktop`, `${win}\\All Users\\Desktop`]) addTree(d, 'desktop', (e) => e.size < 1 << 20);
			for (const d of list(`${win}\\Profiles`)) {
				if (!d.isDir) continue;
				addPath(`${d.path}\\USER.DAT`, 'hive');
				addTree(`${d.path}\\Start Menu`, 'startmenu', shortcut);
				addTree(`${d.path}\\Desktop`, 'desktop', (e) => e.size < 1 << 20);
			}
			addPath(`${win}\\ShellIconCache`, 'iconcache');
		}
	}
	await drain();

	// pack order: first use along the walk, each file preceded by the metadata an open of it
	// reads (its MFT record, the directories on its path, the FAT), so the boot chain's packs
	// come first and a byte cap trims Start menu and font packs before kernel ones
	const packIndex = new Map();
	const packOrder = [];
	const metaNeed = new Map();
	const dataNeed = new Map();
	const usePack = (id) => {
		if (!packIndex.has(id)) {
			packIndex.set(id, packOrder.length);
			packOrder.push(id);
		}
		return packIndex.get(id);
	};
	const meta = vol.fatEntry ? [...vol.fatEntry.dataRuns] : [];
	const metaSeen = new Set();
	const rows = [];
	const noteMeta = (runs) => {
		for (const [id, , len] of disk.ranges(runs)) {
			usePack(id);
			metaNeed.set(id, (metaNeed.get(id) ?? 0) + len);
		}
	};
	noteMeta(meta);
	for (const e of order) {
		// the MFT records on the path and the directory index blocks each lookup reads
		const own = [];
		for (let cur = e; cur; cur = cur.parent) {
			if (metaSeen.has(cur)) break;
			metaSeen.add(cur);
			own.push(...cur.recordRuns());
			if (cur.parent) own.push(...vol.lookupRuns(cur.parent, cur.name));
		}
		meta.push(...own);
		noteMeta(own);
		const ranges = disk.ranges(files.get(e) === 'font' && e.size > FONT_FULL_BYTES && !UI_FONT.test(e.name) ? headRuns(e.dataRuns, FONT_HEAD_BYTES) : e.dataRuns);
		for (const [id, , len] of ranges) dataNeed.set(id, (dataNeed.get(id) ?? 0) + len);
		rows.push([e.path, e.size, files.get(e), ranges.flatMap(([id, off, len]) => [usePack(id), off, len])]);
	}
	rows.unshift([
		'$meta',
		meta.reduce((s, r) => s + r[1] * 512, 0),
		'meta',
		disk.ranges(meta).flatMap(([id, off, len]) => [usePack(id), off, len]),
	]);
	const packUrls = packOrder.map((id) => disk.packUrls[id]);
	const packBytes = [];
	await parallel(
		packUrls.map((u, i) => [u, i]),
		16,
		async ([u, i]) => {
			packBytes[i] = await packSize(u);
		}
	);
	// the extent packer stores a sector shared by several files once, so a DLL can map a few
	// sectors into another program's pack (shdocvw.dll on winxp has one sector in the 5.7 MB
	// mspaint pack); the guest demand-pages images and rarely reads those, so a large pack
	// holding under SPARSE_NEED_BYTES of manifest data and no metadata is left out
	const skipped = [];
	packOrder.forEach((id, i) => {
		if (!metaNeed.has(id) && (dataNeed.get(id) ?? 0) < SPARSE_NEED_BYTES && packBytes[i] > SPARSE_PACK_BYTES) skipped.push(i);
	});
	const fileBytes = order.reduce((s, e) => s + e.size, 0);
	const skippedSet = new Set(skipped);
	const totalPackBytes = packBytes.reduce((s, b, i) => s + (skippedSet.has(i) ? 0 : b), 0);
	const byReason = {};
	for (const e of order) {
		const r = files.get(e);
		byReason[r] = (byReason[r] ?? 0) + 1;
	}
	console.log(
		`  ${order.length} files (${(fileBytes / 1048576).toFixed(1)} MB), shell ${shell?.path ?? 'NOT FOUND'}, ` +
			`${packUrls.length - skipped.length} packs (${(totalPackBytes / 1048576).toFixed(1)} MB compressed, ${skipped.length} sparse packs left out), read ${disk.touched.size} packs; ` +
			Object.entries(byReason)
				.map(([k, v]) => `${k} ${v}`)
				.join(', ')
	);
	if (verbose && missing.length) console.log(`  unresolved: ${[...new Set(missing)].join(' ')}`);
	disk.decoded.clear();
	return {
		presetKey,
		extentMap: mapUrl,
		family,
		windowsDir: win,
		fsType: vol.fsType,
		shell: shell?.path ?? null,
		files: rows,
		fileBytes,
		packUrls,
		packBytes,
		totalPackBytes,
		sparse: skipped,
	};
}

// URL of TARGET relative to the extent map BASE ("winxp-base-000.vpack.br", "../programs/calc.vpack.br")
const relativeTo = (base, target) => {
	const b = new URL(base);
	const t = new URL(target);
	if (b.origin !== t.origin) return target;
	const from = b.pathname.split('/').slice(0, -1);
	const to = t.pathname.split('/');
	let i = 0;
	while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
	return '../'.repeat(from.length - i) + to.slice(i).join('/');
};

const wanted = (option('--os', '') || '')
	.split(',')
	.filter(Boolean)
	.map((k) => vibeBoxStore.resolveVm(k)?.presetKey ?? k);
const seenKeys = new Set();
const vms = [];
for (const vm of vibeBoxStore.vms) {
	const key = vm.presetKey ?? vm.id;
	if (vm.engine !== 'vibedos' || seenKeys.has(key)) continue;
	const slot = vm.storage?.hda;
	if (slot?.source !== 'remote' || !/\.vext(\.br)?$/.test(slot.url ?? '')) continue;
	if (wanted.length && !wanted.includes(key)) continue;
	seenKeys.add(key);
	vms.push(vm);
}
const results = [];
for (const vm of vms) {
	try {
		const r = await buildPreset(vm);
		if (r.skipped) console.log(`${r.presetKey}: skipped, ${r.skipped}`);
		else results.push(r);
	} catch (err) {
		console.log(`${vm.presetKey ?? vm.id}: failed, ${err.message}`);
	}
}

if (write && results.length) {
	const recorded = new Date().toISOString().slice(0, 10);
	const detail = existsSync(detailOut) ? JSON.parse(zlib.brotliDecompressSync(readFileSync(detailOut)).toString('utf8')) : { version: 1, presets: {} };
	detail.tool = 'tooling/build-vm-boot-manifests.mjs';
	detail.fileColumns = ['path', 'size', 'reason', 'ranges: [packIndex, decompressed offset, length]...'];
	for (const r of results) {
		detail.presets[r.presetKey] = {
			recorded,
			extentMap: r.extentMap,
			family: r.family,
			fsType: r.fsType,
			windowsDir: r.windowsDir,
			shell: r.shell,
			totals: { files: r.files.length - 1, fileBytes: r.fileBytes, packs: r.packUrls.length - r.sparse.length, packBytes: r.totalPackBytes },
			packs: r.packUrls.map((u) => relativeTo(r.extentMap, u)),
			packBytes: r.packBytes,
			// indexes into packs the prefetch list leaves out (large pack, a few shared sectors)
			sparse: r.sparse,
			files: r.files,
		};
	}
	detail.presets = Object.fromEntries(Object.entries(detail.presets).sort(([a], [b]) => a.localeCompare(b)));
	writeFileSync(detailOut, zlib.brotliCompressSync(Buffer.from(JSON.stringify(detail)), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }));
	console.log(`wrote ${detailOut} (${statSync(detailOut).size} bytes)`);

	// re-read just before writing: the waterfall probe merges into the same file
	const doc = existsSync(setsFile) ? JSON.parse(readFileSync(setsFile, 'utf8')) : { version: 1, sets: {} };
	for (const r of results) {
		const entry = (doc.sets[r.presetKey] ??= {});
		if (entry.extentMap && entry.extentMap !== r.extentMap) {
			delete entry.resume;
			delete entry.cold;
		}
		entry.extentMap = r.extentMap;
		const keep = r.packUrls.map((u, i) => i).filter((i) => !r.sparse.includes(i));
		entry.manifest = {
			recorded,
			files: r.files.length - 1,
			packs: keep.map((i) => relativeTo(r.extentMap, r.packUrls[i])),
			bytes: keep.map((i) => r.packBytes[i]),
		};
	}
	doc.sets = Object.fromEntries(Object.entries(doc.sets).sort(([a], [b]) => a.localeCompare(b)));
	const tmp = `${setsFile}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(doc, null, '\t') + '\n');
	renameSync(tmp, setsFile);
	console.log(`merged ${results.length} manifest pack lists into ${setsFile}`);
}
