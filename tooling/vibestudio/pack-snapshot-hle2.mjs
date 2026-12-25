#!/usr/bin/env node
// Standalone repacker: converts a chunked HLE1 snapshot directory into a
// compact HLE2 snapshot directory (binary heapBlocks section) without re-baking.
// Preserves pageBlob, bitmapBlob, and all non-heapBlocks header fields verbatim.
//
// Usage:
//   node --experimental-transform-types tooling/vibestudio/pack-snapshot-hle2.mjs \
//     --in /home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v19 \
//     --out /home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v19-hle2

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	HLE2_SNAPSHOT_MAGIC,
	HLE2_SNAPSHOT_VERSION,
	encodeHeapBlocksBinary,
} = await import('../../src/nt/x86hle/hleSnapshot.ts');

function parseArg(name, fallback) {
	const idx = process.argv.indexOf(name);
	if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
	return fallback;
}

const inDir = parseArg('--in', '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v19');
const outDir = parseArg('--out', '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v19-hle2');
const gzipLevel = Math.max(1, Math.min(9, Number(parseArg('--level', '6')) || 6));

const manifestFiles = fs.readdirSync(inDir).filter((f) => f.endsWith('.manifest.json'));
if (manifestFiles.length === 0) {
	throw new Error(`No *.manifest.json found in ${inDir}`);
}
const manifestName = manifestFiles[0];
const inManifest = JSON.parse(fs.readFileSync(path.join(inDir, manifestName), 'utf8'));
if (inManifest.format !== 'HLE1') {
	throw new Error(`Expected input format HLE1, got ${inManifest.format}`);
}

const t0 = performance.now();
console.log(`[pack-hle2] Reading ${inManifest.chunks.length} chunks from ${inDir}...`);
const inChunks = [];
let inTotalRaw = 0;
let inTotalGz = 0;
for (const c of inManifest.chunks) {
	const gzBuf = fs.readFileSync(path.join(inDir, c.name));
	inTotalGz += gzBuf.byteLength;
	const rawBuf = inManifest.chunkedCodec === 'gzip-per-chunk'
		? zlib.gunzipSync(gzBuf)
		: gzBuf;
	inChunks.push(new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength));
	inTotalRaw += rawBuf.byteLength;
}

// Helper: copy byte range across chunk list.
function readRange(startOff, byteLen) {
	const out = new Uint8Array(byteLen);
	let dst = 0;
	let rem = byteLen;
	let want = startOff;
	let cur = 0;
	for (let i = 0; i < inChunks.length && rem > 0; i++) {
		const c = inChunks[i];
		const end = cur + c.byteLength;
		if (want < end) {
			const rel = Math.max(0, want - cur);
			const take = Math.min(rem, c.byteLength - rel);
			out.set(c.subarray(rel, rel + take), dst);
			dst += take;
			rem -= take;
			want += take;
		}
		cur = end;
	}
	return out;
}

function readU32LE(off) {
	const b = readRange(off, 4);
	return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
}

const prefix = readRange(0, 8);
const magicStr = Buffer.from(prefix).toString('latin1');
if (magicStr !== 'HLE1\0\0\0\0') {
	throw new Error(`Expected HLE1 magic, got ${JSON.stringify(magicStr)}`);
}

let pos = 8;
const inHeaderLen = readU32LE(pos);
pos += 4;
const inHeaderBytes = readRange(pos, inHeaderLen);
pos += inHeaderLen;
const inHeader = JSON.parse(new TextDecoder().decode(inHeaderBytes));

const pageBlobLen = readU32LE(pos);
pos += 4;
const pageBlobStart = pos;
pos += pageBlobLen;

const bitmapBlobLen = readU32LE(pos);
pos += 4;
const bitmapBlobStart = pos;
pos += bitmapBlobLen;

const heapEntries = Array.isArray(inHeader.mem?.heapBlocks) ? inHeader.mem.heapBlocks : [];
const heapBlob = encodeHeapBlocksBinary(heapEntries);
console.log(
	`[pack-hle2] Encoded ${heapEntries.length} heapBlocks -> ${(heapBlob.byteLength / 1e6).toFixed(2)} MB binary`,
);

// Build HLE2 JSON header with empty heapBlocks, preserving pageIndices RLE verbatim.
const outHeaderObj = {
	...inHeader,
	version: HLE2_SNAPSHOT_VERSION,
	mem: {
		...inHeader.mem,
		heapBlocks: [],
	},
};
const outHeaderBytes = Buffer.from(JSON.stringify(outHeaderObj), 'utf8');

const chunkSize = Number(inManifest.chunkSize) || 25165824;
const basePrefix = manifestName.replace(/\.manifest\.json$/, '');
fs.mkdirSync(outDir, { recursive: true });
for (const existing of fs.readdirSync(outDir)) {
	if (existing.startsWith(basePrefix) || existing === manifestName) {
		fs.unlinkSync(path.join(outDir, existing));
	}
}

// Stream all sections into fixed-size raw chunks, gzipping each chunk as soon as full.
const outChunksMeta = [];
let outTotalRaw = 0;
let outTotalGz = 0;
let pendingParts = [];
let pendingBytes = 0;
let chunkIdx = 0;

function flushChunk(buf) {
	const name = `${basePrefix}.hle2.part${String(chunkIdx).padStart(3, '0')}.gz`;
	const gz = zlib.gzipSync(buf, { level: gzipLevel });
	const sha256 = crypto.createHash('sha256').update(gz).digest('hex');
	fs.writeFileSync(path.join(outDir, name), gz);
	outChunksMeta.push({
		name,
		byteLength: gz.byteLength,
		rawByteLength: buf.byteLength,
		codec: 'gzip',
		sha256,
	});
	outTotalRaw += buf.byteLength;
	outTotalGz += gz.byteLength;
	chunkIdx++;
}

function pushBytes(bytes) {
	let off = 0;
	while (off < bytes.byteLength) {
		const space = chunkSize - pendingBytes;
		const take = Math.min(space, bytes.byteLength - off);
		pendingParts.push(bytes.subarray(off, off + take));
		pendingBytes += take;
		off += take;
		if (pendingBytes === chunkSize) {
			flushChunk(Buffer.concat(pendingParts, chunkSize));
			pendingParts = [];
			pendingBytes = 0;
		}
	}
}

function pushU32LE(val) {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setUint32(0, val >>> 0, true);
	pushBytes(b);
}

function pushInputRange(startOff, byteLen) {
	let rem = byteLen;
	let want = startOff;
	let cur = 0;
	for (let i = 0; i < inChunks.length && rem > 0; i++) {
		const c = inChunks[i];
		const end = cur + c.byteLength;
		if (want < end) {
			const rel = Math.max(0, want - cur);
			const take = Math.min(rem, c.byteLength - rel);
			pushBytes(c.subarray(rel, rel + take));
			rem -= take;
			want += take;
		}
		cur = end;
	}
}

// Write HLE2 binary stream.
pushBytes(Buffer.from(HLE2_SNAPSHOT_MAGIC, 'latin1'));
pushU32LE(outHeaderBytes.byteLength);
pushBytes(outHeaderBytes);
pushU32LE(heapBlob.byteLength);
pushBytes(heapBlob);
pushU32LE(pageBlobLen);
pushInputRange(pageBlobStart, pageBlobLen);
pushU32LE(bitmapBlobLen);
pushInputRange(bitmapBlobStart, bitmapBlobLen);

if (pendingBytes > 0) {
	flushChunk(Buffer.concat(pendingParts, pendingBytes));
}

const outManifest = {
	...inManifest,
	format: 'HLE2',
	version: HLE2_SNAPSHOT_VERSION,
	repackedFrom: path.basename(inDir),
	repackedAt: new Date().toISOString(),
	headerBytes: outHeaderBytes.byteLength,
	heapBlobBytes: heapBlob.byteLength,
	heapBlockCount: heapEntries.length,
	totalBytes: outTotalGz,
	rawBytes: outTotalRaw,
	chunkSize,
	chunks: outChunksMeta,
};
fs.writeFileSync(path.join(outDir, manifestName), JSON.stringify(outManifest, null, 2) + '\n');

const elapsedMs = Math.round(performance.now() - t0);
console.log(JSON.stringify({
	ok: true,
	inDir,
	outDir,
	elapsedMs,
	headerBytesBefore: inHeaderLen,
	headerBytesAfter: outHeaderBytes.byteLength,
	heapBlobBytes: heapBlob.byteLength,
	rawBytesBefore: inTotalRaw,
	rawBytesAfter: outTotalRaw,
	gzBytesBefore: inTotalGz,
	gzBytesAfter: outTotalGz,
	chunksBefore: inManifest.chunks.length,
	chunksAfter: outChunksMeta.length,
}, null, 2));
