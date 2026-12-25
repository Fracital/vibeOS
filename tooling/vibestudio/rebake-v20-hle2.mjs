#!/usr/bin/env node
// Clean rebake: upgrades auth-snapshot-v19-hle2 -> auth-snapshot-v20-hle2 by
// clearing the stale timeSetEvent-backed QWindowPrivate::updateRequestPending
// byte ([0xed6cdb0 + 0xb1] = 0) so Qt5 arms SetTimer(0x10018, 35, 5) which
// persists cleanly in win32.timers. Leaves v19 and v19-hle2 untouched.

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

function parseArg(name, fallback) {
	const idx = process.argv.indexOf(name);
	if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
	return fallback;
}

const inDir = parseArg('--in', '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v19-hle2');
const outDir = parseArg('--out', '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-v20-hle2');
const gzipLevel = Math.max(1, Math.min(9, Number(parseArg('--level', '6')) || 6));

const manifestName = 'studio-auth-sidebar-only.manifest.json';
const inManifest = JSON.parse(fs.readFileSync(path.join(inDir, manifestName), 'utf8'));

const t0 = performance.now();
console.log(`[rebake-v20] Loading ${inManifest.chunks.length} chunks from ${inDir}...`);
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
});
restoreX86HleSnapshot(kernel, decoded, { queueActivation: true, emitCallbacks: false });
kernel.cpu.jit.hotThreshold = 24;
if (decoded.pageChunks) decoded.pageChunks.length = 0;
decoded.pageBlob = new Uint8Array(0);
decoded.bitmapBlob = new Uint8Array(0);
if (decoded.heapBlob) decoded.heapBlob = new Uint8Array(0);

// Clear the stale timeSetEvent-backed updateRequestPending byte so Qt5
// replaces it with a persistent SetTimer(0x10018, 35, 5) entry in win32.timers.
const QWIN_PRIV_B1_ADDR = 0x0ed6cdb0 + 0xb1;
const beforeB1 = kernel.mem.readU8(QWIN_PRIV_B1_ADDR);
kernel.mem.writeU8(QWIN_PRIV_B1_ADDR, 0);
console.log(`[rebake-v20] Cleared [0x${QWIN_PRIV_B1_ADDR.toString(16)}] (${beforeB1} -> 0)`);

// Also ensure updateRequestPending stays 0 cleanly on save (so the very next
// user click immediately arms SetTimer(0x10018, 35, 5) OR uses the armed one).
// Run a neutral click on "All Templates" (110, 52) to trigger QQuickWindow
// update timer registration without switching away from the default All Templates view.
kernel.injectMouseEvent(0x10078, 'move', 110, 52, 0);
kernel.injectMouseEvent(0x10078, 'ldown', 110, 52, 1);
kernel.injectMouseEvent(0x10078, 'lup', 110, 52, 0);

const win32Timers = kernel.win32.timers;
let armedTimer35 = false;
for (let f = 0; f < 160 && !kernel.win32.exited; f++) {
	await kernel.runFrame(8_000_000, 14);
	if (win32Timers && typeof win32Timers.has === 'function' && win32Timers.has('65560:35')) {
		armedTimer35 = true;
		break;
	}
}
const afterB1 = kernel.mem.readU8(QWIN_PRIV_B1_ADDR);
const timerKeys = win32Timers && typeof win32Timers.keys === 'function'
	? Array.from(win32Timers.keys())
	: [];
console.log(`[rebake-v20] After warmup: armedTimer35=${armedTimer35} b1=${afterB1} timers=${JSON.stringify(timerKeys)}`);

// Save as HLE2 snapshot.
// Note: if updateRequestPending is 1 with timer 65560:35 armed in win32.timers,
// both restore cleanly; if timer 65560:35 wasn't armed yet during warmup, keep b1=0.
if (!armedTimer35) {
	kernel.mem.writeU8(QWIN_PRIV_B1_ADDR, 0);
	console.log('[rebake-v20] Timer 65560:35 not yet armed; saved b1=0 so first click arms SetTimer(0x10018, 35, 5)');
}

const snap = saveX86HleSnapshot(kernel, {
	appId: inManifest.appId || 'roblox-studio',
	stage: decoded.header.stage || 'authenticated-sidebar-only',
	instructionsWarmed: kernel.cpu.instructionCount,
});
const rawBytes = encodeHle2Snapshot(snap);
console.log(`[rebake-v20] Encoded HLE2 snapshot: ${(rawBytes.byteLength / 1e6).toFixed(2)} MB raw`);

const chunkSize = Number(inManifest.chunkSize) || 25165824;
const basePrefix = manifestName.replace(/\.manifest\.json$/, '');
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
	...inManifest,
	format: 'HLE2',
	version: HLE2_SNAPSHOT_VERSION,
	repackedFrom: path.basename(inDir),
	bakedAt: new Date().toISOString(),
	fixApplied: 'cleared-stale-timesetevent-updateRequestPending-b1',
	armedTimer35,
	b1AtSave: kernel.mem.readU8(QWIN_PRIV_B1_ADDR),
	timerKeysAtSave: timerKeys,
	totalBytes: outTotalGz,
	rawBytes: rawBytes.byteLength,
	chunkSize,
	chunks: outChunksMeta,
};
fs.writeFileSync(path.join(outDir, manifestName), JSON.stringify(outManifest, null, 2) + '\n');

console.log(JSON.stringify({
	ok: true,
	outDir,
	elapsedMs: Math.round(performance.now() - t0),
	rawBytes: rawBytes.byteLength,
	gzBytes: outTotalGz,
	chunks: outChunksMeta.length,
	armedTimer35,
	b1AtSave: outManifest.b1AtSave,
	timers: timerKeys,
}, null, 2));
process.exit(0);
