#!/usr/bin/env node
// Lossless HLE1 snapshot shrinker and precompressed sidecar packer.
//
// Reads an existing HLE1 chunked snapshot (manifest + chunks), applies lossless
// HLE1 container compaction:
//   1. Zeroes bytes inside freed heapBlocks (free === true) and drops 4 KiB
//      pages that become all-zero, updating header.mem.pageIndices and pageBlob.
//   2. Compacts header.mem.heapBlocks by omitting redundant "bucket" (recomputed
//      by heapBucketForSize in src/nt/x86hle/hleSnapshot.ts) and "free":false
//      (falsy by default across memory.ts and hleSnapshot.ts).
//
// Then splits and packs chunks in one of three modes:
//   - http-sidecars (default): codec="none", emits .bin.zst (zstd -19),
//     .bin.br (brotli), and .bin.gz (gzip) sidecars for holyWisp edge
//     Content-Encoding negotiation (src/server/site.c:open_with_precompress).
//     Zero runtime code changes needed in entry.ts or win32Runner.ts.
//   - gzip-per-chunk: legacy codec="gzip", chunkedCodec="gzip-per-chunk" at level 9.
//   - zstd-stream: single-stream zstd -19 --long=29 split into <=24 MiB chunks
//     (smallest wire size; requires runtime zstd stream decoder in entry.ts /
//     win32Runner.ts).
//
// Usage:
//   node tooling/pack-hle1-snapshot.mjs \
//     --in /path/to/studio-auth-sidebar-only.manifest.json \
//     --out-dir /path/to/output-dir \
//     [--mode=http-sidecars|gzip-per-chunk|zstd-stream] \
//     [--chunk-mib=24] [--zstd-level=19] [--br-quality=6] [--keep-raw-bin]

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

const PAGE_SIZE = 4096;
const HLE1_MAGIC = 'HLE1\0\0\0\0';
const DEFAULT_MAX_HEADER_BYTES = 10 * 1024 * 1024; // 10485760 bytes

function decodePageIndicesRle(raw) {
	if (!Array.isArray(raw) || raw.length === 0) return [];
	if (typeof raw[0] === 'number') return raw;
	const out = [];
	for (let i = 0; i < raw.length; i++) {
		const entry = raw[i];
		if (Array.isArray(entry) && entry.length === 2) {
			const start = entry[0] >>> 0;
			const count = entry[1] >>> 0;
			for (let j = 0; j < count; j++) out.push(start + j);
		}
	}
	return out;
}

function encodePageIndicesRle(pageIndices) {
	const runs = [];
	for (let i = 0; i < pageIndices.length; ) {
		const start = pageIndices[i];
		let count = 1;
		while (i + count < pageIndices.length && pageIndices[i + count] === start + count) {
			count++;
		}
		runs.push([start, count]);
		i += count;
	}
	return runs;
}

function compactCommittedBits(raw) {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw === 'object' && typeof raw.b64 === 'string') {
		return { __hleType: 'Uint32Array', b64: raw.b64 };
	}
	let arr;
	if (Array.isArray(raw)) {
		arr = new Uint32Array(raw);
	} else if (typeof raw === 'object' && Array.isArray(raw.data)) {
		arr = new Uint32Array(raw.data);
	} else if (typeof raw === 'object') {
		const keys = Object.keys(raw);
		if (keys.length === 0) {
			arr = new Uint32Array(0);
		} else {
			let maxIdx = -1;
			for (let i = 0; i < keys.length; i++) {
				const idx = Number(keys[i]);
				if (Number.isInteger(idx) && idx >= 0 && idx > maxIdx) maxIdx = idx;
			}
			if (maxIdx < 0) return raw;
			arr = new Uint32Array(maxIdx + 1);
			for (let i = 0; i < keys.length; i++) {
				const idx = Number(keys[i]);
				if (Number.isInteger(idx) && idx >= 0) arr[idx] = Number(raw[keys[i]]) >>> 0;
			}
		}
	} else {
		return raw;
	}
	const bytes = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
	return { __hleType: 'Uint32Array', b64: bytes.toString('base64') };
}

function compactBlockEntries(entries) {
	if (!Array.isArray(entries)) return entries;
	return entries.map(([k, v]) => {
		if (!v || typeof v !== 'object') return [k, v];
		const out = { base: v.base, size: v.size, protect: v.protect };
		if (v.state !== undefined) out.state = v.state;
		if (v.committedBits !== undefined) {
			out.committedBits = compactCommittedBits(v.committedBits);
		}
		return [k, out];
	});
}

function argValue(name, fallback) {
	const eq = `--${name}=`;
	for (let i = 2; i < process.argv.length; i++) {
		const a = process.argv[i];
		if (a.startsWith(eq)) return a.slice(eq.length);
		if (a === `--${name}` && i + 1 < process.argv.length) return process.argv[i + 1];
	}
	return fallback;
}

function hasFlag(name) {
	return process.argv.includes(`--${name}`);
}

function sha256Hex(buf) {
	return crypto.createHash('sha256').update(buf).digest('hex');
}

function runZstd(buf, args) {
	return new Promise((resolve, reject) => {
		const child = spawn('/usr/bin/zstd', args, { stdio: ['pipe', 'pipe', 'pipe'] });
		const out = [];
		let err = '';
		child.stdout.on('data', (d) => out.push(d));
		child.stderr.on('data', (d) => { err += d; });
		child.on('error', reject);
		child.on('close', (code) => {
			if (code === 0) resolve(Buffer.concat(out));
			else reject(new Error(`zstd exited ${code}: ${err.trim()}`));
		});
		child.stdin.end(buf);
	});
}

function brotliAsync(buf, quality) {
	return new Promise((resolve, reject) => {
		zlib.brotliCompress(
			buf,
			{
				params: {
					[zlib.constants.BROTLI_PARAM_QUALITY]: quality,
					[zlib.constants.BROTLI_PARAM_LGWIN]: 22,
				},
			},
			(err, res) => (err ? reject(err) : resolve(res)),
		);
	});
}

function gzipAsync(buf, level) {
	return new Promise((resolve, reject) => {
		zlib.gzip(buf, { level }, (err, res) => (err ? reject(err) : resolve(res)));
	});
}

function loadInputHle1(manifestPath) {
	const inDir = path.dirname(manifestPath);
	const manifestBytes = fs.readFileSync(manifestPath);
	const manifest = JSON.parse(manifestBytes.toString('utf8'));
	if (!manifest || manifest.format !== 'HLE1' || !Array.isArray(manifest.chunks) || manifest.chunks.length === 0) {
		throw new Error(`Invalid HLE1 manifest: ${manifestPath}`);
	}
	const parts = [];
	let inputWireBytes = 0;
	for (const chunk of manifest.chunks) {
		const base = path.join(inDir, chunk.name);
		let buf;
		if (fs.existsSync(base)) {
			buf = fs.readFileSync(base);
		} else if (fs.existsSync(`${base}.zst`)) {
			buf = zlib.zstdDecompressSync(fs.readFileSync(`${base}.zst`));
		} else if (fs.existsSync(`${base}.br`)) {
			buf = zlib.brotliDecompressSync(fs.readFileSync(`${base}.br`));
		} else if (fs.existsSync(`${base}.gz`)) {
			buf = zlib.gunzipSync(fs.readFileSync(`${base}.gz`));
		} else {
			throw new Error(`Missing chunk file: ${base}`);
		}
		inputWireBytes += buf.byteLength;
		if (manifest.chunkedCodec === 'gzip-per-chunk') {
			parts.push(zlib.gunzipSync(buf));
		} else if (manifest.chunkedCodec === 'zstd-per-chunk') {
			parts.push(zlib.zstdDecompressSync(buf));
		} else if (manifest.chunkedCodec === 'brotli-per-chunk') {
			parts.push(zlib.brotliDecompressSync(buf));
		} else {
			parts.push(buf);
		}
	}
	let raw = Buffer.concat(parts);
	if (manifest.codec === 'gzip' && !manifest.chunkedCodec) raw = zlib.gunzipSync(raw);
	else if (manifest.codec === 'zstd' && !manifest.chunkedCodec) raw = zlib.zstdDecompressSync(raw);
	else if (manifest.codec === 'brotli' && !manifest.chunkedCodec) raw = zlib.brotliDecompressSync(raw);
	return { manifest, manifestSha256: sha256Hex(manifestBytes), raw, inputWireBytes };
}

export function shrinkHle1Container(full) {
	if (full.byteLength < 20 || full.subarray(0, 8).toString('ascii') !== HLE1_MAGIC) {
		throw new Error('Invalid HLE1 magic header');
	}
	let pos = 8;
	const oldHeaderLen = full.readUInt32LE(pos); pos += 4;
	const header = JSON.parse(full.subarray(pos, pos + oldHeaderLen).toString('utf8')); pos += oldHeaderLen;
	const oldPageBlobLen = full.readUInt32LE(pos); pos += 4;
	const pageBlob = Buffer.from(full.subarray(pos, pos + oldPageBlobLen)); pos += oldPageBlobLen;
	const bitmapBlobLen = full.readUInt32LE(pos); pos += 4;
	const bitmapBlob = full.subarray(pos, pos + bitmapBlobLen);

	// 1. Merge freed heapBlocks ranges (free === true) and zero dead bytes in pageBlob.
	const freeRanges = [];
	if (Array.isArray(header.mem?.heapBlocks)) {
		for (const [, b] of header.mem.heapBlocks) {
			if (b && b.free) {
				freeRanges.push([b.addr >>> 0, (b.addr + b.size) >>> 0]);
			}
		}
	}
	freeRanges.sort((a, b) => a[0] - b[0]);
	const mergedFree = [];
	for (const [s, e] of freeRanges) {
		if (mergedFree.length && mergedFree[mergedFree.length - 1][1] >= s) {
			mergedFree[mergedFree.length - 1][1] = Math.max(mergedFree[mergedFree.length - 1][1], e);
		} else {
			mergedFree.push([s, e]);
		}
	}

	const oldIndices = decodePageIndicesRle(header.mem.pageIndices);
	const newIndices = [];
	const keptPages = [];
	let droppedPages = 0;
	let zeroedFreedBytes = 0;
	let fIdx = 0;

	for (let i = 0; i < oldIndices.length; i++) {
		const p = oldIndices[i];
		const pStart = (p * PAGE_SIZE) >>> 0;
		const pEnd = pStart + PAGE_SIZE;
		const pageSlice = pageBlob.subarray(i * PAGE_SIZE, (i + 1) * PAGE_SIZE);

		while (fIdx < mergedFree.length && mergedFree[fIdx][1] <= pStart) fIdx++;
		let j = fIdx;
		while (j < mergedFree.length && mergedFree[j][0] < pEnd) {
			const ovLo = Math.max(pStart, mergedFree[j][0]);
			const ovHi = Math.min(pEnd, mergedFree[j][1]);
			if (ovHi > ovLo) {
				pageSlice.fill(0, ovLo - pStart, ovHi - pStart);
				zeroedFreedBytes += (ovHi - ovLo);
			}
			j++;
		}

		let nonZero = false;
		for (let k = 0; k < PAGE_SIZE; k += 8) {
			if (pageSlice.readBigUInt64LE(k) !== 0n) {
				nonZero = true;
				break;
			}
		}
		if (!nonZero) {
			droppedPages++;
		} else {
			newIndices.push(p);
			keptPages.push(pageSlice);
		}
	}

	const newPageBlob = Buffer.concat(keptPages);
	header.mem.pageIndices = encodePageIndicesRle(newIndices);
	header.mem.virtualBlocks = compactBlockEntries(header.mem.virtualBlocks);
	header.mem.imageBlocks = compactBlockEntries(header.mem.imageBlocks);

	// 2. Compact header.mem.heapBlocks: omit redundant "bucket" (recomputed by
	//    heapBucketForSize on restore) and "free":false (falsy by default).
	if (Array.isArray(header.mem?.heapBlocks)) {
		header.mem.heapBlocks = header.mem.heapBlocks.map(([k, v]) =>
			v.free ? [k, { addr: v.addr, size: v.size, free: true }] : [k, { addr: v.addr, size: v.size }],
		);
	}

	const newHeaderBytes = Buffer.from(JSON.stringify(header), 'utf8');
	const totalLen = 8 + 4 + newHeaderBytes.byteLength + 4 + newPageBlob.byteLength + 4 + bitmapBlob.byteLength;
	const out = Buffer.allocUnsafe(totalLen);
	let w = 0;
	out.write(HLE1_MAGIC, 0, 8, 'ascii'); w += 8;
	out.writeUInt32LE(newHeaderBytes.byteLength, w); w += 4;
	newHeaderBytes.copy(out, w); w += newHeaderBytes.byteLength;
	out.writeUInt32LE(newPageBlob.byteLength, w); w += 4;
	newPageBlob.copy(out, w); w += newPageBlob.byteLength;
	out.writeUInt32LE(bitmapBlob.byteLength, w); w += 4;
	bitmapBlob.copy(out, w);

	return {
		raw: out,
		stats: {
			oldRawBytes: full.byteLength,
			newRawBytes: out.byteLength,
			oldHeaderBytes: oldHeaderLen,
			newHeaderBytes: newHeaderBytes.byteLength,
			oldPageCount: oldIndices.length,
			newPageCount: newIndices.length,
			droppedPages,
			zeroedFreedBytes,
			bitmapBlobBytes: bitmapBlob.byteLength,
		},
	};
}

async function main() {
	const t0 = performance.now();
	const inManifestPath = path.resolve(
		argValue('in', '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-staging/studio-auth-sidebar-only.manifest.json'),
	);
	const outDir = path.resolve(
		argValue('out-dir', '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-packed'),
	);
	const mode = argValue('mode', 'http-sidecars');
	const chunkMiB = Math.max(1, Number(argValue('chunk-mib', '24')));
	const chunkSize = chunkMiB * 1024 * 1024;
	const zstdLevel = Math.max(1, Math.min(19, Number(argValue('zstd-level', '19'))));
	const brQuality = Math.max(1, Math.min(11, Number(argValue('br-quality', '6'))));
	const maxHeaderBytes = Math.max(1, Number(argValue('max-header-bytes', String(DEFAULT_MAX_HEADER_BYTES))));
	const keepRawBin = hasFlag('keep-raw-bin');

	const { manifest: inManifest, manifestSha256: inSha, raw: inRaw, inputWireBytes } = loadInputHle1(inManifestPath);
	const { raw: shrunkRaw, stats } = shrinkHle1Container(inRaw);
	if (stats.newHeaderBytes >= maxHeaderBytes) {
		throw new Error(
			`HLE1 header size ${stats.newHeaderBytes} bytes exceeds budget (< ${maxHeaderBytes} bytes)`,
		);
	}

	fs.mkdirSync(outDir, { recursive: true });
	const manifestFileName = path.basename(inManifestPath);
	const snapBaseName = manifestFileName.replace(/\.manifest\.json$/, '');

	// Clean previous parts for this snapshot base name in outDir.
	const cleanRe = new RegExp(`^${snapBaseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.hle1\\.part\\d+\\.(gz|bin|zst|br)(\\.(zst|br|gz))?$`);
	for (const f of fs.readdirSync(outDir)) {
		if (cleanRe.test(f)) fs.unlinkSync(path.join(outDir, f));
	}

	const outManifest = { ...inManifest };
	delete outManifest.chunkedCodec;
	delete outManifest.precompressedSidecars;
	delete outManifest.wireBytesZstd;
	delete outManifest.wireBytesBr;
	delete outManifest.wireBytesGzip;

	let chunksMeta = [];
	let summaryWireBytes = 0;

	if (mode === 'http-sidecars') {
		const slices = [];
		for (let off = 0; off < shrunkRaw.byteLength; off += chunkSize) {
			slices.push(shrunkRaw.subarray(off, Math.min(shrunkRaw.byteLength, off + chunkSize)));
		}
		const longArg = chunkMiB >= 48 ? ['--long=27'] : [];
		const zstdArgs = [`-${zstdLevel}`, ...longArg, '-c'];

		const results = await Promise.all(
			slices.map(async (slice, idx) => {
				const name = `${snapBaseName}.hle1.part${String(idx).padStart(3, '0')}.bin`;
				const [zstBuf, brBuf, gzBuf] = await Promise.all([
					runZstd(slice, zstdArgs),
					brotliAsync(slice, brQuality),
					gzipAsync(slice, 6),
				]);
				if (keepRawBin) fs.writeFileSync(path.join(outDir, name), slice);
				fs.writeFileSync(path.join(outDir, `${name}.zst`), zstBuf);
				fs.writeFileSync(path.join(outDir, `${name}.br`), brBuf);
				fs.writeFileSync(path.join(outDir, `${name}.gz`), gzBuf);
				return {
					name,
					byteLength: slice.byteLength,
					rawByteLength: slice.byteLength,
					zstdByteLength: zstBuf.byteLength,
					brByteLength: brBuf.byteLength,
					gzipByteLength: gzBuf.byteLength,
					sha256: sha256Hex(slice),
					zstdSha256: sha256Hex(zstBuf),
					brSha256: sha256Hex(brBuf),
					gzipSha256: sha256Hex(gzBuf),
				};
			}),
		);

		const wireZst = results.reduce((a, r) => a + r.zstdByteLength, 0);
		const wireBr = results.reduce((a, r) => a + r.brByteLength, 0);
		const wireGz = results.reduce((a, r) => a + r.gzipByteLength, 0);
		summaryWireBytes = wireZst;

		outManifest.codec = 'none';
		outManifest.precompressedSidecars = ['zstd', 'br', 'gzip'];
		outManifest.totalBytes = shrunkRaw.byteLength;
		outManifest.rawBytes = shrunkRaw.byteLength;
		outManifest.wireBytesZstd = wireZst;
		outManifest.wireBytesBr = wireBr;
		outManifest.wireBytesGzip = wireGz;
		outManifest.chunkSize = chunkSize;
		outManifest.packedAt = new Date().toISOString();
		outManifest.packedFromManifestSha256 = inSha;
		outManifest.chunks = results;
		chunksMeta = results;
	} else if (mode === 'gzip-per-chunk') {
		const slices = [];
		for (let off = 0; off < shrunkRaw.byteLength; off += chunkSize) {
			slices.push(shrunkRaw.subarray(off, Math.min(shrunkRaw.byteLength, off + chunkSize)));
		}
		const results = await Promise.all(
			slices.map(async (slice, idx) => {
				const gz = await gzipAsync(slice, 9);
				const name = `${snapBaseName}.hle1.part${String(idx).padStart(3, '0')}.gz`;
				fs.writeFileSync(path.join(outDir, name), gz);
				return {
					name,
					byteLength: gz.byteLength,
					rawByteLength: slice.byteLength,
					codec: 'gzip',
					sha256: sha256Hex(gz),
				};
			}),
		);
		summaryWireBytes = results.reduce((a, r) => a + r.byteLength, 0);
		outManifest.codec = 'gzip';
		outManifest.chunkedCodec = 'gzip-per-chunk';
		outManifest.totalBytes = summaryWireBytes;
		outManifest.rawBytes = shrunkRaw.byteLength;
		outManifest.chunkSize = chunkSize;
		outManifest.packedAt = new Date().toISOString();
		outManifest.packedFromManifestSha256 = inSha;
		outManifest.chunks = results;
		chunksMeta = results;
	} else if (mode === 'zstd-stream') {
		const zstStream = await runZstd(shrunkRaw, [`-${zstdLevel}`, '--long=29', '-T0', '-c']);
		const maxWireChunk = Math.min(chunkSize, 24 * 1024 * 1024);
		const results = [];
		for (let off = 0, idx = 0; off < zstStream.byteLength; off += maxWireChunk, idx++) {
			const slice = zstStream.subarray(off, Math.min(zstStream.byteLength, off + maxWireChunk));
			const name = `${snapBaseName}.hle1.part${String(idx).padStart(3, '0')}.zst`;
			fs.writeFileSync(path.join(outDir, name), slice);
			results.push({
				name,
				byteLength: slice.byteLength,
				codec: 'zstd',
				sha256: sha256Hex(slice),
			});
		}
		summaryWireBytes = zstStream.byteLength;
		outManifest.codec = 'zstd';
		outManifest.totalBytes = summaryWireBytes;
		outManifest.rawBytes = shrunkRaw.byteLength;
		outManifest.chunkSize = maxWireChunk;
		outManifest.packedAt = new Date().toISOString();
		outManifest.packedFromManifestSha256 = inSha;
		outManifest.chunks = results;
		chunksMeta = results;
	} else {
		throw new Error(`Unknown --mode=${mode}`);
	}

	const outManifestPath = path.join(outDir, manifestFileName);
	const outManifestJson = JSON.stringify(outManifest, null, 2) + '\n';
	fs.writeFileSync(outManifestPath, outManifestJson);
	const outManifestSha = sha256Hex(Buffer.from(outManifestJson, 'utf8'));

	console.log(JSON.stringify({
		mode,
		inManifestPath,
		inManifestSha256: inSha,
		outManifestPath,
		outManifestSha256: outManifestSha,
		chunkCount: chunksMeta.length,
		chunkSizeBytes: chunkSize,
		inputWireBytes,
		outputWireBytes: summaryWireBytes,
		wireReductionPct: Number((((inputWireBytes - summaryWireBytes) / inputWireBytes) * 100).toFixed(2)),
		wireBytesZstd: outManifest.wireBytesZstd ?? null,
		wireBytesBr: outManifest.wireBytesBr ?? null,
		wireBytesGzip: outManifest.wireBytesGzip ?? null,
		containerStats: stats,
		rawReductionPct: Number((((stats.oldRawBytes - stats.newRawBytes) / stats.oldRawBytes) * 100).toFixed(2)),
		elapsedSec: Number(((performance.now() - t0) / 1000).toFixed(1)),
	}, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
	main().catch((err) => {
		console.error('[pack-hle1-snapshot] FAILED:', err);
		process.exit(1);
	});
}
