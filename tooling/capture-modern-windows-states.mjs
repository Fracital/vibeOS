#!/usr/bin/env -S node --experimental-transform-types
// Headless boot and snapshot capture tool for ReactOS, Tiny 7, Tiny 8.1, Tiny 10, and Tiny 11.
// Uses VibeDosMachine with 32-bit superblock WASM JIT, 64-bit x64 WASM i64 JIT, and HltIdleWarper.
//
// Usage:
//   node --experimental-transform-types tooling/capture-modern-windows-states.mjs --os reactos
//   node --experimental-transform-types tooling/capture-modern-windows-states.mjs --os tiny7 --resume /tmp/tiny7-30b.vds.br
//   add --reboot-after-resume to cold boot from a checkpoint's disk writes (a checkpoint saved after a
//   guest reset the emulator dropped)

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine, inspectVibeDosSnapshot } = await import('../src/dos/vibeDos.ts');
const { WispNetworkStack } = await import('../src/dos/wispNet.ts');
const { IDE_SECTOR_SIZE } = await import('../src/dos/ide.ts');

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

const PRESETS = {
	reactos: {
		label: 'ReactOS (32-bit)',
		url: 'https://pages.eli.gift/vibedos/images/reactos.img',
		totalSize: 734_003_200,
		chunkSize: 262_144,
		drive: 0x80,
		memoryMb: 512,
		cpuCount: 2,
		maxInsns: 8_000_000_000,
		minInsns: 400_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [
			// Skip FreeLoader boot menu countdown
			{ atInsns: 10_000_000, kind: 'enter' },
		],
	},
	tiny7: {
		label: 'Windows 7 (Tiny 7 x86)',
		url: 'https://pages.eli.gift/vibedos/tiny7-x86.img',
		totalSize: 34_359_738_368,
		chunkSize: 262_144,
		drive: 0x80,
		memoryMb: 1024,
		cpuCount: 2,
		maxInsns: 60_000_000_000,
		minInsns: 5_000_000_000,
		minWidth: 800,
		minHeight: 600,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 30,
		keyEvents: [],
	},
	tiny81: {
		label: 'Windows 8.1 (Tiny 8.1 x64)',
		url: 'https://pages.eli.gift/vibedos/tiny81-x86.img',
		totalSize: 12_884_901_888,
		chunkSize: 262_144,
		drive: 0x80,
		memoryMb: 1536,
		cpuCount: 4,
		maxInsns: 60_000_000_000,
		minInsns: 5_000_000_000,
		minWidth: 800,
		minHeight: 600,
		minNonBlackRatio: 0.20,
		stableFramesNeeded: 30,
		keyEvents: [],
	},
	tiny10: {
		label: 'Windows 10 (Tiny 10 x86)',
		url: 'https://pages.eli.gift/vibedos/tiny10-x86.img',
		totalSize: 4_294_967_296,
		chunkSize: 262_144,
		drive: 0x80,
		memoryMb: 1536,
		cpuCount: 4,
		maxInsns: 60_000_000_000,
		minInsns: 5_000_000_000,
		minWidth: 800,
		minHeight: 600,
		minNonBlackRatio: 0.15,
		stableFramesNeeded: 30,
		keyEvents: [],
	},
	tiny11: {
		label: 'Windows 11 (Tiny 11 x64)',
		url: 'https://pages.eli.gift/vibedos/tiny11-x64.img',
		totalSize: 21_474_836_480,
		chunkSize: 262_144,
		drive: 0x80,
		memoryMb: 2048,
		cpuCount: 4,
		maxInsns: 60_000_000_000,
		minInsns: 5_000_000_000,
		minWidth: 800,
		minHeight: 600,
		minNonBlackRatio: 0.15,
		stableFramesNeeded: 30,
		keyEvents: [],
	},
};

function parseCount(raw, fallback) {
	if (!raw) return fallback;
	const clean = String(raw).trim().replace(/_/g, '');
	const match = clean.match(/^(\d+(?:\.\d+)?)([kKmMgGbB])?$/);
	if (!match) return fallback;
	const base = Number(match[1]);
	const suffix = (match[2] || '').toLowerCase();
	if (suffix === 'k') return Math.floor(base * 1_000);
	if (suffix === 'm') return Math.floor(base * 1_000_000);
	if (suffix === 'g' || suffix === 'b') return Math.floor(base * 1_000_000_000);
	return Math.floor(base);
}

function formatBytes(n) {
	if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
	if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
	return `${n} B`;
}

class CachedRemoteBlockDevice {
	constructor(osKey, preset, cacheDir) {
		this.osKey = osKey;
		this.url = preset.url;
		this.sizeBytes = preset.totalSize;
		this.chunkSize = preset.chunkSize;
		this.drive = preset.drive;
		this.readOnly = false;
		this.totalChunks = Math.max(1, Math.ceil(this.sizeBytes / this.chunkSize));
		this.diskCacheDir = join(cacheDir, osKey);
		mkdirSync(this.diskCacheDir, { recursive: true });
		this.memCache = new Map();
		this.maxMemChunks = 512;
		this.cowOverlay = new Map();
		this.fetchedChunks = 0;
	}

	getChunk(chunkIndex) {
		if (chunkIndex < 0 || chunkIndex >= this.totalChunks) {
			return new Uint8Array(this.chunkSize);
		}
		const inMem = this.memCache.get(chunkIndex);
		if (inMem !== undefined) {
			this.memCache.delete(chunkIndex);
			this.memCache.set(chunkIndex, inMem);
			return inMem;
		}
		const cacheFile = join(this.diskCacheDir, `chunk-${chunkIndex}.bin`);
		let raw = null;
		if (existsSync(cacheFile)) {
			const cached = readFileSync(cacheFile);
			if (cached.byteLength === this.chunkSize) {
				raw = cached;
			}
		}
		if (raw === null) {
			raw = this.fetchChunkToDisk(chunkIndex, cacheFile);
			this.fetchedChunks++;
		}
		const normalized = new Uint8Array(this.chunkSize);
		if (raw && raw.byteLength > 0) {
			normalized.set(raw.subarray(0, Math.min(raw.byteLength, this.chunkSize)), 0);
		}
		this.memCache.set(chunkIndex, normalized);
		while (this.memCache.size > this.maxMemChunks) {
			const oldest = this.memCache.keys().next().value;
			if (oldest === undefined || oldest === 0) break;
			this.memCache.delete(oldest);
		}
		return normalized;
	}

	fetchChunkToDisk(chunkIndex, cacheFile) {
		const tmpFile = `${cacheFile}.${process.pid}.tmp`;
		const start = chunkIndex * this.chunkSize;
		const end = Math.min(this.sizeBytes - 1, start + this.chunkSize - 1);
		const curlArgs = [
			'-fsSL',
			'--retry', '2',
			'--connect-timeout', '15',
			'--max-time', '45',
			'-r', `${start}-${end}`,
			'-o', tmpFile,
			this.url,
		];
		try {
			execFileSync('curl', curlArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
			const bytes = readFileSync(tmpFile);
			const padded = new Uint8Array(this.chunkSize);
			padded.set(bytes.subarray(0, Math.min(bytes.byteLength, this.chunkSize)), 0);
			writeFileSync(tmpFile, padded);
			renameSync(tmpFile, cacheFile);
			return padded;
		} catch (err) {
			try {
				if (existsSync(tmpFile)) unlinkSync(tmpFile);
			} catch {
				// ignore
			}
			const msg = err instanceof Error ? err.message : String(err);
			throw new Error(`Failed to fetch chunk ${chunkIndex} for ${this.osKey}: ${msg}`);
		}
	}

	readSectors(lba, count) {
		const out = new Uint8Array(count * IDE_SECTOR_SIZE);
		if (count <= 0 || lba < 0) return out;
		for (let i = 0; i < count; i++) {
			const sectorLba = lba + i;
			const destOff = i * IDE_SECTOR_SIZE;
			const cow = this.cowOverlay.get(sectorLba);
			if (cow !== undefined) {
				out.set(cow, destOff);
				continue;
			}
			const byteOff = sectorLba * IDE_SECTOR_SIZE;
			if (byteOff >= this.sizeBytes) continue;
			const chunkIndex = Math.floor(byteOff / this.chunkSize);
			const offInChunk = byteOff - chunkIndex * this.chunkSize;
			const firstAvail = Math.min(IDE_SECTOR_SIZE, this.chunkSize - offInChunk);
			const chunk = this.getChunk(chunkIndex);
			out.set(chunk.subarray(offInChunk, offInChunk + firstAvail), destOff);
			if (firstAvail < IDE_SECTOR_SIZE) {
				const nextChunk = this.getChunk(chunkIndex + 1);
				out.set(nextChunk.subarray(0, IDE_SECTOR_SIZE - firstAvail), destOff + firstAvail);
			}
		}
		return out;
	}

	writeSectors(lba, src) {
		const count = Math.floor(src.byteLength / IDE_SECTOR_SIZE);
		for (let i = 0; i < count; i++) {
			this.cowOverlay.set(
				lba + i,
				src.slice(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE),
			);
		}
	}

	clearDirtySectors() {
		this.cowOverlay.clear();
	}

	exportDirtySectors() {
		return Array.from(this.cowOverlay.entries())
			.sort((a, b) => a[0] - b[0])
			.map(([lba, data]) => ({ lba, data: new Uint8Array(data) }));
	}

	importDirtySectors(sectors) {
		this.cowOverlay.clear();
		for (const entry of sectors) {
			this.cowOverlay.set(entry.lba, new Uint8Array(entry.data));
		}
	}
}

const PNG_CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function pngCrc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c = PNG_CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcInput = Buffer.concat([typeBuf, data]);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(pngCrc32(crcInput), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(frame, maxW = 0, maxH = 0) {
	const srcW = frame.width;
	const srcH = frame.height;
	const dstW = maxW > 0 ? maxW : srcW;
	const dstH = maxH > 0 ? maxH : srcH;
	const rgba = frame.rgba;
	const raw = Buffer.alloc(dstH * (1 + dstW * 3));
	for (let y = 0; y < dstH; y++) {
		const sy = dstH === srcH ? y : Math.min(srcH - 1, Math.floor((y * srcH) / dstH));
		const rowOff = y * (1 + dstW * 3);
		raw[rowOff] = 0;
		for (let x = 0; x < dstW; x++) {
			const sx = dstW === srcW ? x : Math.min(srcW - 1, Math.floor((x * srcW) / dstW));
			const srcIdx = (sy * srcW + sx) * 4;
			const dstIdx = rowOff + 1 + x * 3;
			raw[dstIdx] = rgba[srcIdx];
			raw[dstIdx + 1] = rgba[srcIdx + 1];
			raw[dstIdx + 2] = rgba[srcIdx + 2];
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(dstW, 0);
	ihdr.writeUInt32BE(dstH, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const idat = zlib.deflateSync(raw, { level: 6 });
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		makePngChunk('IHDR', ihdr),
		makePngChunk('IDAT', idat),
		makePngChunk('IEND', Buffer.alloc(0)),
	]);
}

function computeFrameStats(frame) {
	const rgba = frame.rgba;
	const pixels = frame.width * frame.height;
	let nonBlack = 0;
	let hash = 0x811c9dc5;
	for (let i = 0; i < rgba.length; i += 4) {
		const r = rgba[i];
		const g = rgba[i + 1];
		const b = rgba[i + 2];
		if (r > 0 || g > 0 || b > 0) nonBlack++;
		if ((i & 63) === 0) {
			hash = Math.imul(hash ^ r, 0x01000193) >>> 0;
			hash = Math.imul(hash ^ g, 0x01000193) >>> 0;
			hash = Math.imul(hash ^ b, 0x01000193) >>> 0;
		}
	}
	return {
		width: frame.width,
		height: frame.height,
		mode: frame.mode,
		nonBlackRatio: pixels > 0 ? nonBlack / pixels : 0,
		hash,
	};
}

function injectKeyEvent(vm, kind) {
	if (kind === 'enter') {
		vm.injectKey(0x1c, 0x0d);
		vm.injectHardwareScancode(0x1c);
		vm.injectHardwareScancode(0x9c);
	} else if (kind === 'space') {
		vm.injectKey(0x39, 0x20);
		vm.injectHardwareScancode(0x39);
		vm.injectHardwareScancode(0xb9);
	} else if (kind === 'esc') {
		vm.injectKey(0x01, 0x1b);
		vm.injectHardwareScancode(0x01);
		vm.injectHardwareScancode(0x81);
	} else if (kind === 'cad') {
		for (const sc of [0x1d, 0x38, 0xe0, 0x53, 0xe0, 0xd3, 0xb8, 0x9d]) {
			vm.injectHardwareScancode(sc);
		}
	}
}

function parseArgs(argv) {
	const opts = {
		os: 'reactos',
		resume: null,
		cacheDir: '/tmp/vibedos-cache',
		outPath: null,
		previewPath: null,
		livePngPath: null,
		ckptOutPath: null,
		maxInsns: null,
		minInsns: null,
		timeLimitSec: 300,
		quality: 9,
		skipVerify: false,
		onlySaveIfDesktop: false,
		fixLegacyApApic: false,
		cpus: null,
		rebootAfterResume: false,
	};
	for (let i = 2; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--os') opts.os = argv[++i];
		else if (a === '--resume') opts.resume = argv[++i];
		else if (a === '--cache-dir') opts.cacheDir = argv[++i];
		else if (a === '--out') opts.outPath = argv[++i];
		else if (a === '--preview') opts.previewPath = argv[++i];
		else if (a === '--live-png') opts.livePngPath = argv[++i];
		else if (a === '--ckpt-out') opts.ckptOutPath = argv[++i];
		else if (a === '--max-insns') opts.maxInsns = parseCount(argv[++i], null);
		else if (a === '--min-insns') opts.minInsns = parseCount(argv[++i], null);
		else if (a === '--time-limit') opts.timeLimitSec = Number(argv[++i]) || 300;
		else if (a === '--quality') opts.quality = Number(argv[++i]) || 9;
		else if (a === '--skip-verify') opts.skipVerify = true;
		else if (a === '--only-save-if-desktop') opts.onlySaveIfDesktop = true;
		else if (a === '--fix-legacy-ap-apic') opts.fixLegacyApApic = true;
		else if (a === '--cpus') opts.cpus = Number(argv[++i]) || null;
		else if (a === '--reboot-after-resume') opts.rebootAfterResume = true;
	}
	return opts;
}

function main() {
	const opts = parseArgs(process.argv);
	const preset = PRESETS[opts.os];
	if (!preset) {
		throw new Error(`Unknown --os ${opts.os}. Valid: ${Object.keys(PRESETS).join(', ')}`);
	}

	const cpuCount = opts.cpus ?? preset.cpuCount;
	const maxInsns = opts.maxInsns ?? preset.maxInsns;
	const minInsns = opts.minInsns ?? (opts.resume ? 0 : preset.minInsns);
	const livePngPath = opts.livePngPath ?? `/tmp/capture-${opts.os}-live.png`;

	console.log(
		`=== [${opts.os}] ${preset.label} | RAM=${preset.memoryMb}MiB CPUs=${cpuCount} ` +
		`maxInsns=${maxInsns.toLocaleString()} timeLimit=${opts.timeLimitSec}s ===`,
	);

	const disk = new CachedRemoteBlockDevice(opts.os, preset, opts.cacheDir);
	const makeNet = (machine) => new WispNetworkStack(machine.nic, {
		webSocketFactory: () => ({
			binaryType: 'arraybuffer',
			readyState: 3,
			onopen: null,
			onmessage: null,
			onerror: null,
			onclose: null,
			send() {},
			close() {},
		}),
	});
	let vm = new VibeDosMachine({
		memoryMb: preset.memoryMb,
		cpuCount,
	});
	let localNet = makeNet(vm);

	if (!vm.bootDiskImage(disk, preset.drive)) {
		throw new Error(`Failed to boot ${opts.os}`);
	}

	// a guest reboot (windows setup reboots after "getting devices ready") needs a fresh post, so
	// build a new machine on the same disk object, whose copy-on-write overlay holds the guest's writes
	let reboots = 0;
	const rebootMachine = (why) => {
		localNet.close();
		vm = new VibeDosMachine({ memoryMb: preset.memoryMb, cpuCount });
		localNet = makeNet(vm);
		if (!vm.bootDiskImage(disk, preset.drive)) {
			throw new Error(`Failed to reboot ${opts.os}`);
		}
		reboots++;
		console.log(`  [${opts.os}] machine reboot #${reboots} (${why}), disk overlay ${disk.cowOverlay.size} sectors`);
	};

	if (opts.resume) {
		const tRes = performance.now();
		const buf = readFileSync(opts.resume);
		const raw = opts.resume.endsWith('.br')
			? new Uint8Array(zlib.brotliDecompressSync(buf))
			: new Uint8Array(buf);
		vm.restoreState(raw);
		if (opts.fixLegacyApApic && vm.apApics.length > 0) {
			vm.apApics[0].svr = 0x11f;
			vm.apApics[0].ldr = 0x02000000;
			console.log(`  [${opts.os}] Applied legacy AP APIC fix (svr=0x11f, ldr=0x02000000)`);
		}
		vm.cpu.halted = false;
		vm.cpu.x64.halted = false;
		vm.cpu.lastX64Fault = null;
		console.log(`  [${opts.os}] Resumed ${opts.resume} in ${((performance.now() - tRes) / 1000).toFixed(2)}s`);
		if (opts.rebootAfterResume) {
			rebootMachine('--reboot-after-resume');
		}
	}

	const pendingKeys = opts.resume ? [] : preset.keyEvents.map((e) => ({ ...e, fired: false }));
	const frameChunk = 100_000;
	const tStart = performance.now();
	let totalInsns = 0;
	let actualExecuted = 0;
	let lastReportTime = tStart;
	let lastReportInsns = 0;
	let lastLivePngTime = tStart;
	let lastHash = -1;
	let stableCount = 0;
	let reachedDesktop = false;
	let stopReason = 'maxInsns';

	while (totalInsns < maxInsns) {
		const res = vm.stepFrame(frameChunk);
		const step = res.executed > 0 ? res.executed : frameChunk;
		totalInsns += step;
		actualExecuted += res.executed;

		for (const ev of pendingKeys) {
			if (!ev.fired && totalInsns >= ev.atInsns) {
				ev.fired = true;
				injectKeyEvent(vm, ev.kind);
				console.log(`  [${opts.os}] injected '${ev.kind}' at ${(totalInsns / 1e6).toFixed(1)}M insns`);
			}
		}

		if (res.terminated && vm.resetRequested) {
			rebootMachine(`guest reset at ${(totalInsns / 1e6).toFixed(1)}M insns`);
			lastHash = -1;
			stableCount = 0;
			continue;
		}

		if (res.terminated) {
			stopReason = 'terminated';
			console.log(`  [${opts.os}] VM terminated at ${(totalInsns / 1e6).toFixed(1)}M insns`);
			break;
		}

		if (vm.cpu.lastX64Fault) {
			stopReason = 'x64fault';
			const f = vm.cpu.lastX64Fault;
			console.error(
				`  [${opts.os}] X64 FAULT at ${(totalInsns / 1e6).toFixed(1)}M insns: ${f.message} ` +
				`vec=0x${f.vector?.toString(16)} err=0x${f.errorCode?.toString(16)} cr2=0x${f.cr2?.toString(16)} ` +
				`rip=0x${vm.cpu.x64.rip.toString(16)}`,
			);
			break;
		}

		const now = performance.now();
		if (now - tStart >= opts.timeLimitSec * 1000) {
			stopReason = 'timeLimit';
			break;
		}

		if (totalInsns >= minInsns && (totalInsns % 2_000_000) < frameChunk) {
			const frame = vm.renderFrame();
			const stats = computeFrameStats(frame);
			const isGraphics = vm.svga.isEnabled() || (vm.vga.mode !== 0x03 && vm.vga.mode !== 0x02 && vm.vga.mode !== 0x07);
			if (isGraphics && stats.width >= preset.minWidth && stats.height >= preset.minHeight && stats.nonBlackRatio >= preset.minNonBlackRatio) {
				if (stats.hash === lastHash) {
					stableCount++;
					if (stableCount >= preset.stableFramesNeeded) {
						reachedDesktop = true;
						stopReason = 'desktop';
						break;
					}
				} else {
					lastHash = stats.hash;
					stableCount = 0;
				}
			} else {
				lastHash = -1;
				stableCount = 0;
			}
		}

		if (now - lastReportTime >= 5000) {
			const dtSec = (now - lastReportTime) / 1000;
			const dInsns = totalInsns - lastReportInsns;
			const mips = (dInsns / 1e6) / dtSec;
			const avgMips = (totalInsns / 1e6) / ((now - tStart) / 1000);
			lastReportTime = now;
			lastReportInsns = totalInsns;

			const size = vm.getScreenSize();
			const is64 = vm.cpu.isLongMode64();
			const loc = is64
				? `LM64 rip=0x${vm.cpu.x64.rip.toString(16)}`
				: `PM32 cs:eip=0x${vm.cpu.cs.toString(16)}:0x${(vm.cpu.eip >>> 0).toString(16)} cpl=${vm.cpu.cpl}`;

			let nbStr = '';
			if (now - lastLivePngTime >= 15000) {
				lastLivePngTime = now;
				const liveFrame = vm.renderFrame();
				const liveStats = computeFrameStats(liveFrame);
				nbStr = ` nonBlack=${(liveStats.nonBlackRatio * 100).toFixed(1)}%`;
				writeFileSync(livePngPath, encodePng(liveFrame));
			}

			console.log(
				`  [${opts.os}] ${(totalInsns / 1e6).toFixed(1)}M insns | ${mips.toFixed(1)} MIPS (avg ${avgMips.toFixed(1)}) | ` +
				`${size.width}x${size.height} svga=${vm.svga.isEnabled()} halted=${res.halted} warps=${vm.hltWarper.totalWarps} ` +
				`stable=${stableCount}${nbStr} ${loc}`,
			);
		}
	}

	localNet.close();
	const elapsedSec = (performance.now() - tStart) / 1000;
	const avgMips = (totalInsns / 1e6) / Math.max(0.001, elapsedSec);
	const finalFrame = vm.renderFrame();
	const finalStats = computeFrameStats(finalFrame);

	writeFileSync(livePngPath, encodePng(finalFrame));
	console.log(
		`  [${opts.os}] DONE (${stopReason}) in ${elapsedSec.toFixed(2)}s | ` +
		`stepped=${totalInsns.toLocaleString()} (exec=${actualExecuted.toLocaleString()}) | ` +
		`avg=${avgMips.toFixed(1)} MIPS | warps=${vm.hltWarper.totalWarps} | ` +
		`desktop=${reachedDesktop} | ${finalFrame.width}x${finalFrame.height} nonBlack=${(finalStats.nonBlackRatio * 100).toFixed(1)}% | ` +
		`fetchedChunks=${disk.fetchedChunks}`,
	);
	console.log(`  [${opts.os}] Live PNG saved: ${livePngPath}`);

	if (opts.ckptOutPath) {
		const rawState = vm.saveState();
		mkdirSync(dirname(resolve(opts.ckptOutPath)), { recursive: true });
		writeFileSync(opts.ckptOutPath, rawState);
		console.log(`  [${opts.os}] Saved raw checkpoint: ${opts.ckptOutPath} (${formatBytes(rawState.byteLength)})`);
	}

	if (opts.previewPath && (!opts.onlySaveIfDesktop || reachedDesktop)) {
		const pPath = resolve(REPO_ROOT, opts.previewPath);
		mkdirSync(dirname(pPath), { recursive: true });
		writeFileSync(pPath, encodePng(finalFrame));
		console.log(`  [${opts.os}] Saved preview PNG: ${pPath}`);
	}

	if (opts.outPath && (!opts.onlySaveIfDesktop || reachedDesktop)) {
		const oPath = resolve(REPO_ROOT, opts.outPath);
		mkdirSync(dirname(oPath), { recursive: true });
		const tSave = performance.now();
		const sparse = vm.saveState();
		const summary = inspectVibeDosSnapshot(sparse);
		const tBr = performance.now();
		const compressed = zlib.brotliCompressSync(sparse, {
			params: {
				[zlib.constants.BROTLI_PARAM_QUALITY]: opts.quality,
			},
		});
		const brSec = (performance.now() - tBr) / 1000;
		writeFileSync(oPath, compressed);
		console.log(
			`  [${opts.os}] Saved ${oPath}: sparse=${formatBytes(sparse.byteLength)} ` +
			`[RAM=${summary.numRamPages}p VRAM=${summary.numVramPages}p] -> ` +
			`br${opts.quality}=${formatBytes(compressed.byteLength)} (${compressed.byteLength} B) in ${brSec.toFixed(1)}s ` +
			`(save=${(tBr - tSave).toFixed(0)}ms)`,
		);

		if (!opts.skipVerify) {
			const tVer = performance.now();
			const disk2 = new CachedRemoteBlockDevice(opts.os, preset, opts.cacheDir);
			const vm2 = new VibeDosMachine({
				memoryMb: preset.memoryMb,
				cpuCount,
			});
			vm2.attachHda(disk2, false);
			const decomp = new Uint8Array(zlib.brotliDecompressSync(readFileSync(oPath)));
			vm2.restoreState(decomp);
			const f2 = vm2.renderFrame();
			let diff = 0;
			for (let i = 0; i < finalFrame.rgba.length; i++) {
				if (f2.rgba[i] !== finalFrame.rgba[i]) diff++;
			}
			if (diff !== 0) {
				throw new Error(`[${opts.os}] Round-trip pixel mismatch: ${diff} bytes`);
			}
			const r2 = vm2.stepFrame(100_000);
			if (r2.terminated) {
				throw new Error(`[${opts.os}] Restored VM terminated during verification`);
			}
			console.log(
				`  [${opts.os}] Verified round-trip OK in ${((performance.now() - tVer) / 1000).toFixed(2)}s ` +
				`(0 pixel diffs, stepped ${r2.executed} insns)`,
			);
		}
	}
}

main();
