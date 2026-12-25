#!/usr/bin/env node
// Standalone HLE2 place-snapshot baker for direct-to-map /studiowin/<placeId> routes.
// Loads auth-snapshot-v20-hle2, clicks the real template card on 0x10078, waits
// until the real RobloxIDEDoc opens and paints its 3D viewport, then saves a
// compact gzip-per-chunk HLE2 snapshot into --out.
//
// Usage:
//   node --experimental-transform-types tooling/vibestudio/bake-place-snapshot-hle2.mjs \
//     --place-id 95206881 \
//     --template-index 0 \
//     --in /home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v20-hle2 \
//     --out /home/dev/.cache/vibeos-roblox-studio/place-snapshots/95206881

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
	HLE2_SNAPSHOT_VERSION,
	decodeHleSnapshotFromChunks,
	encodeHle2Snapshot,
	restoreX86HleSnapshot,
	saveX86HleSnapshot,
} = await import('../../src/nt/x86hle/hleSnapshot.ts');
const { X86HleKernel } = await import('../../src/nt/x86hle/runner.ts');
const { NtKernel } = await import('../../src/nt/ntoskrnl.ts');
const { createFetchWinNetTransport } = await import('../../src/nt/x86hle/winNet.ts');

function parseArg(name, fallback) {
	const idx = process.argv.indexOf(name);
	if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
	return fallback;
}

const placeId = parseArg('--place-id', '95206881');
const templateIndex = Math.max(0, Number(parseArg('--template-index', '0')) || 0);
const baseUrl = parseArg('--base-url', 'https://roblox.in.net');
const inDir = parseArg('--in', '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v20-hle2');
const outDir = parseArg('--out', `/home/dev/.cache/vibeos-roblox-studio/place-snapshots/${placeId}`);
const maxWaitMs = Math.max(10_000, Number(parseArg('--max-wait-ms', '180000')) || 180_000);
const gzipLevel = Math.max(1, Math.min(9, Number(parseArg('--level', '6')) || 6));

const inManifestName = 'studio-auth-sidebar-only.manifest.json';
const inManifest = JSON.parse(fs.readFileSync(path.join(inDir, inManifestName), 'utf8'));

const t0 = performance.now();
console.log(`[bake-place] Loading ${inManifest.chunks.length} chunks from ${inDir}...`);
const chunks = inManifest.chunks.map((c) => {
	const gz = fs.readFileSync(path.join(inDir, c.name));
	const raw = inManifest.chunkedCodec === 'gzip-per-chunk' ? zlib.gunzipSync(gz) : gz;
	return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
});
const decoded = decodeHleSnapshotFromChunks(chunks);

const memFs = {
	readFile: async () => '',
	writeFile: async () => {},
	readFileBytes: async () => new Uint8Array(0),
	writeFileBytes: async () => {},
	readdir: async () => [],
	mkdir: async () => {},
	rm: async () => {},
	exists: async () => false,
	stat: async () => { throw new Error('ENOENT'); },
	rename: async () => {},
};
const nt = new NtKernel(memFs);
await nt.init();

const kernel = new X86HleKernel({
	kernel: nt,
	commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe"',
	pid: 1200,
	compatProfile: 'win10',
	jitTiering: 'eager',
	jitDeferJs: false,
	memoryMb: 256,
	maxMemoryMb: 1536,
	netTransport: createFetchWinNetTransport((url, init) => {
		const target = url.startsWith('/') ? `${baseUrl}${url}` : url;
		return fetch(target, init);
	}),
});
restoreX86HleSnapshot(kernel, decoded, { queueActivation: true, emitCallbacks: false });
kernel.cpu.jit.hotThreshold = 24;
if (decoded.pageChunks) decoded.pageChunks.length = 0;
decoded.pageBlob = new Uint8Array(0);
decoded.bitmapBlob = new Uint8Array(0);
if (decoded.heapBlob) decoded.heapBlob = new Uint8Array(0);

// Click the real template card on 0x10078.
const col = templateIndex % 7;
const row = Math.floor(templateIndex / 7);
const cardX = 205 + col * 172;
const cardY = 220 + row * 226;
console.log(`[bake-place] Clicking template idx=${templateIndex} at (${cardX},${cardY}) for placeId=${placeId}...`);
kernel.injectMouseEvent(0x10078, 'move', cardX, cardY, 0);
kernel.injectMouseEvent(0x10078, 'ldown', cardX, cardY, 1);
kernel.injectMouseEvent(0x10078, 'lup', cardX, cardY, 0);

const baseWins = kernel.getWindowTreeSnapshot().windows.length;
const waitStart = performance.now();
let frames = 0;
let ideReadyAtMs = -1;
while (performance.now() - waitStart < maxWaitMs && !kernel.win32.exited) {
	await kernel.runFrame(8_000_000, 14);
	frames++;
	if ((frames & 31) === 0) {
		const wins = kernel.getWindowTreeSnapshot().windows.length;
		if (ideReadyAtMs < 0 && wins > baseWins) {
			ideReadyAtMs = Math.round(performance.now() - waitStart);
			console.log(`[bake-place] IDE window detected at +${ideReadyAtMs}ms (wins=${wins})`);
		}
		if (ideReadyAtMs > 0 && performance.now() - waitStart > ideReadyAtMs + 15_000) {
			break;
		}
	}
}

const snap = saveX86HleSnapshot(kernel, {
	appId: 'roblox-studio',
	stage: 'running',
	instructionsWarmed: kernel.cpu.instructionCount,
});
const rawBytes = encodeHle2Snapshot(snap);
console.log(`[bake-place] Encoded HLE2 place snapshot: ${(rawBytes.byteLength / 1e6).toFixed(2)} MB raw`);

const chunkSize = Number(inManifest.chunkSize) || 25165824;
const basePrefix = `studio-place-${placeId}`;
const manifestName = `${basePrefix}.manifest.json`;
fs.mkdirSync(outDir, { recursive: true });
for (const existing of fs.readdirSync(outDir)) {
	if (existing.startsWith(basePrefix) || existing === manifestName) {
		fs.unlinkSync(path.join(outDir, existing));
	}
}

const outChunksMeta = [];
let outTotalGz = 0;
let chunkIdx = 0;
for (let off = 0; off < rawBytes.byteLength; off += chunkSize) {
	const slice = rawBytes.subarray(off, Math.min(off + chunkSize, rawBytes.byteLength));
	const name = `${basePrefix}.hle2.part${String(chunkIdx).padStart(3, '0')}.gz`;
	const gz = zlib.gzipSync(slice, { level: gzipLevel });
	const sha256 = crypto.createHash('sha256').update(gz).digest('hex');
	fs.writeFileSync(path.join(outDir, name), gz);
	outChunksMeta.push({
		name,
		byteLength: gz.byteLength,
		rawByteLength: slice.byteLength,
		codec: 'gzip',
		sha256,
	});
	outTotalGz += gz.byteLength;
	chunkIdx++;
}

const outManifest = {
	format: 'HLE2',
	version: HLE2_SNAPSHOT_VERSION,
	appId: 'roblox-studio',
	stage: 'place-ide',
	placeId,
	templateIndex,
	codec: 'gzip',
	chunkedCodec: 'gzip-per-chunk',
	bakedAt: new Date().toISOString(),
	repackedFrom: path.basename(inDir),
	totalBytes: outTotalGz,
	rawBytes: rawBytes.byteLength,
	chunkSize,
	chunks: outChunksMeta,
};
fs.writeFileSync(path.join(outDir, manifestName), JSON.stringify(outManifest, null, 2) + '\n');

console.log(JSON.stringify({
	ok: true,
	placeId,
	outDir,
	manifestName,
	elapsedMs: Math.round(performance.now() - t0),
	frames,
	rawBytes: rawBytes.byteLength,
	gzBytes: outTotalGz,
	chunks: outChunksMeta.length,
}, null, 2));
process.exit(0);
