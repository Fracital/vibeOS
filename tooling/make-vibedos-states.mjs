#!/usr/bin/env -S node --experimental-transform-types
// Brotli-11 VM desktop snapshot generator CLI for vibeDOS.
// Usage:
//   node --experimental-transform-types tooling/make-vibedos-states.mjs --os win101
//   node --experimental-transform-types tooling/make-vibedos-states.mjs --os win31
//   node --experimental-transform-types tooling/make-vibedos-states.mjs --os all

import { execFileSync } from 'node:child_process';
import { existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { encodePreviewPng } from './preview-png.mjs';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine, MemoryIdeBlockDevice, inspectVibeDosSnapshot } = await import('../src/dos/vibeDos.ts');
const { WispNetworkStack } = await import('../src/dos/wispNet.ts');
const { applyStartupPlan } = await import('./startup-rewrite.mjs');
const { IDE_SECTOR_SIZE } = await import('../src/dos/ide.ts');

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

const OS_PRESETS = {
	msdos: {
		label: 'MS-DOS 4.01',
		kind: 'local',
		localPath: 'scripts/v86/images/msdos4.img',
		drive: 0x00,
		memoryMb: 16,
		maxInsns: 20_000_000,
		minInsns: 4_000_000,
		minWidth: 320,
		minHeight: 200,
		minNonBlackRatio: 0.005,
		allowTextMode: true,
		stableFramesNeeded: 8,
		keyEvents: [
			{ atInsns: 2_000_000, kind: 'hw-enter' },
			{ atInsns: 3_000_000, kind: 'hw-enter' },
		],
	},
	freedos: {
		label: 'FreeDOS 7.22',
		kind: 'local',
		localPath: 'scripts/v86/images/freedos722.img',
		drive: 0x00,
		memoryMb: 16,
		maxInsns: 20_000_000,
		minInsns: 500_000,
		minWidth: 320,
		minHeight: 200,
		minNonBlackRatio: 0.01,
		allowTextMode: true,
		stableFramesNeeded: 8,
		keyEvents: [],
	},
	win101: {
		label: 'Windows 1.01',
		kind: 'local',
		localPath: 'scripts/v86/images/windows101.img',
		extraHdaLocalPath: 'public/vibedos-disks/win101-extras.img',
		drive: 0x00,
		memoryMb: 16,
		maxInsns: 25_000_000,
		minInsns: 1_500_000,
		minWidth: 640,
		minHeight: 200,
		minNonBlackRatio: 0.05,
		stableFramesNeeded: 8,
		keyEvents: [],
	},
	win203: {
		label: 'Windows 2.03',
		kind: 'remote',
		url: 'https://i.copy.sh/windows2.img',
		totalSize: 4_177_920,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 16,
		maxInsns: 40_000_000,
		minInsns: 8_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.3,
		stableFramesNeeded: 10,
		keyEvents: [],
	},
	win30: {
		label: 'Windows 3.0',
		kind: 'remote',
		url: 'https://i.copy.sh/windows30.img',
		totalSize: 25_165_824,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 32,
		maxInsns: 80_000_000,
		minInsns: 12_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.3,
		stableFramesNeeded: 10,
		keyEvents: [],
		// Stock windows30.img sets PATH=C:\WINDOWS; without C:\, so launching DOS Prompt
		// (COMMAND.COM) fails to find C:\COMMAND.COM and asks to insert drive A:.
		fatRootPatches: [
			{
				filename83: 'AUTOEXECBAT',
				content: 'PATH C:\\WINDOWS;C:\\\r\nset TEMP=C:\\WINDOWS\\TEMP\r\nset COMSPEC=C:\\COMMAND.COM\r\nwin /r\r\n',
			},
		],
	},
	msdos622: {
		label: 'MS-DOS 6.22',
		kind: 'remote',
		url: 'https://i.copy.sh/msdos.img',
		totalSize: 8_388_608,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 16,
		maxInsns: 25_000_000,
		minInsns: 6_000_000,
		minWidth: 320,
		minHeight: 200,
		minNonBlackRatio: 0.004,
		allowTextMode: true,
		stableFramesNeeded: 8,
		keyEvents: [],
	},
	freegem: {
		label: 'FreeDOS 1.1 + FreeGEM',
		kind: 'remote',
		url: 'https://i.copy.sh/freegem/.bin',
		totalSize: 209_715_200,
		chunkSize: 262_144,
		useParts: true,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 32,
		maxInsns: 120_000_000,
		minInsns: 65_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.5,
		stableFramesNeeded: 10,
		keyEvents: [],
	},
	drdos: {
		label: 'DR DOS 9.0',
		kind: 'remote',
		url: 'https://i.copy.sh/drdos9_boot16_en.img',
		totalSize: 125_829_120,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 32,
		maxInsns: 30_000_000,
		minInsns: 8_000_000,
		minWidth: 320,
		minHeight: 200,
		minNonBlackRatio: 0.01,
		allowTextMode: true,
		stableFramesNeeded: 8,
		keyEvents: [],
	},
	win31: {
		label: 'Windows 3.1',
		kind: 'remote',
		url: 'https://i.copy.sh/win31.img',
		totalSize: 34_463_744,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 64,
		maxInsns: 120_000_000,
		minInsns: 35_000_000,
		minWidth: 1024,
		minHeight: 768,
		minNonBlackRatio: 0.2,
		stableFramesNeeded: 10,
		keyEvents: [],
	},
	win95: {
		label: 'Windows 95',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/images/win95.img',
		totalSize: 471_859_200,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 128,
		nicIrq: 10,
		maxInsns: 1_100_000_000,
		minInsns: 810_000_000,
		minWidth: 800,
		minHeight: 600,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 15,
		keyEvents: [
			{ atInsns: 700_000_000, kind: 'enter' },
			{ atInsns: 740_000_000, kind: 'enter' },
		],
	},
	win98: {
		label: 'Windows 98 SE',
		kind: 'remote',
		url: 'https://i.copy.sh/windows98/.img',
		totalSize: 314_572_800,
		chunkSize: 262_144,
		useParts: true,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 256,
		maxInsns: 1_800_000_000,
		minInsns: 1_100_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [],
	},
	winme: {
		label: 'Windows ME',
		kind: 'remote',
		url: 'https://i.copy.sh/windowsme-v3/.img',
		totalSize: 1_073_741_824,
		chunkSize: 262_144,
		useParts: true,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 256,
		maxInsns: 1_600_000_000,
		minInsns: 950_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [
			{ atInsns: 460_000_000, kind: 'enter' },
		],
	},
	winnt31: {
		label: 'Windows NT 3.1',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/images/winnt31.img',
		totalSize: 91_226_112,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 128,
		cpuidMaxBasicLeaf: 3,
		maxInsns: 320_000_000,
		minInsns: 235_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [
			// Wake logon screensaver if active
			{ atInsns: 150_000_000, kind: 'shift' },
			// Ctrl+Alt+Del on NT 3.1 Welcome screen
			{ atInsns: 153_000_000, kind: 'cad' },
			// Enter to submit default User logon (triggers expired password prompt)
			{ atInsns: 156_700_000, kind: 'enter' },
			// Enter on "Your password has expired" OK
			{ atInsns: 157_700_000, kind: 'enter' },
			// Enter on Change Password dialog (blank new password)
			{ atInsns: 159_000_000, kind: 'enter' },
			// Enter on "Your password has been changed" OK
			{ atInsns: 162_500_000, kind: 'enter' },
			// Enter on "Service Control Manager" startup notice so Program Manager is clean
			{ atInsns: 220_000_000, kind: 'enter' },
		],
	},
	winnt35: {
		label: 'Windows NT 3.51',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/images/winnt351.img',
		totalSize: 163_577_856,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 256,
		cpuidMaxBasicLeaf: 3,
		maxInsns: 550_000_000,
		minInsns: 280_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [
			// Skip OS Loader V3.51 30s countdown
			{ atInsns: 10_000_000, kind: 'enter' },
			// Wake logon screensaver if active
			{ atInsns: 215_000_000, kind: 'shift' },
			// Ctrl+Alt+Del on NT 3.51 Welcome screen
			{ atInsns: 216_000_000, kind: 'cad' },
			// Enter to submit default vm logon (triggers expired password prompt)
			{ atInsns: 218_000_000, kind: 'enter' },
			// Enter on "Your password has expired" OK
			{ atInsns: 220_000_000, kind: 'enter' },
			// Enter on Change Password dialog (blank new password)
			{ atInsns: 222_000_000, kind: 'enter' },
			// Enter on "Your password has been changed" OK
			{ atInsns: 224_000_000, kind: 'enter' },
		],
	},
	winnt4: {
		label: 'Windows NT 4.0',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/images/winnt4.img',
		totalSize: 523_837_440,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 256,
		cpuidMaxBasicLeaf: 3,
		maxInsns: 800_000_000,
		minInsns: 280_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [
			// Enter on AnaPa / boot menu banner
			{ atInsns: 5_000_000, kind: 'enter' },
			// Ctrl+Alt+Del on NT4 Begin Logon screen
			{ atInsns: 220_000_000, kind: 'cad' },
			// Enter to confirm Administrator logon with blank password
			{ atInsns: 245_000_000, kind: 'enter' },
		],
	},
	win2k: {
		label: 'Windows 2000',
		kind: 'remote',
		url: 'https://i.copy.sh/windows2k-v2/.img',
		totalSize: 2_147_483_648,
		chunkSize: 262_144,
		useParts: true,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 256,
		maxInsns: 3_800_000_000,
		minInsns: 3_400_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [
			{ atInsns: 700_000_000, kind: 'enter' },
			{ atInsns: 760_000_000, kind: 'cad' },
			{ atInsns: 800_000_000, kind: 'enter' },
			{ atInsns: 2_400_000_000, kind: 'enter' },
		],
	},
	winxp: {
		label: 'Windows XP (SandboXP)',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/images/xp.img',
		totalSize: 2_684_215_296,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 256,
		maxInsns: 2_200_000_000,
		minInsns: 1_100_000_000,
		minWidth: 800,
		minHeight: 600,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [
			{ atInsns: 850_000_000, kind: 'enter' },
			{ atInsns: 1_000_000_000, kind: 'enter' },
		],
	},
	'win2k-smp': {
		label: 'Windows 2000 (SMP 4-CPU)',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/win2k-smp.img',
		totalSize: 2_147_483_648,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 2048,
		cpuCount: 4,
		maxInsns: 4_500_000_000,
		minInsns: 3_000_000_000,
		minWidth: 640,
		minHeight: 480,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 20,
		keyEvents: [
			{ atInsns: 1_800_000_000, kind: 'enter' },
			{ atInsns: 2_500_000_000, kind: 'enter' },
		],
	},
	tiny7: {
		label: 'Windows 7 (Tiny 7 x86)',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/tiny7-x86.img',
		totalSize: 34_359_738_368,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 1024,
		cpuCount: 2,
		maxInsns: 25_000_000_000,
		minInsns: 6_500_000_000,
		minWidth: 800,
		minHeight: 600,
		minNonBlackRatio: 0.35,
		stableFramesNeeded: 40,
		keyEvents: [],
	},
	tiny10: {
		label: 'Windows 10 (Tiny 10 x86)',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/tiny10-x86.img',
		totalSize: 4_294_967_296,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 1536,
		cpuCount: 4,
		maxInsns: 30_000_000_000,
		minInsns: 9_000_000_000,
		minWidth: 1024,
		minHeight: 768,
		minNonBlackRatio: 0.02,
		stableFramesNeeded: 40,
		keyEvents: [],
	},
	tiny81: {
		label: 'Windows 8.1 (Tiny 8.1 x64)',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/tiny81-x86.img',
		totalSize: 12_884_901_888,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 1536,
		cpuCount: 4,
		maxInsns: 30_000_000_000,
		minInsns: 6_000_000_000,
		minWidth: 1024,
		minHeight: 768,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 40,
		keyEvents: [],
	},
	tiny11: {
		label: 'Windows 11 (Tiny 11 x64)',
		kind: 'remote',
		url: 'https://pages.eli.gift/vibedos/tiny11-x64.img',
		totalSize: 21_474_836_480,
		chunkSize: 262_144,
		useParts: false,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 2048,
		cpuCount: 4,
		maxInsns: 30_000_000_000,
		minInsns: 6_000_000_000,
		minWidth: 1024,
		minHeight: 768,
		minNonBlackRatio: 0.25,
		stableFramesNeeded: 40,
		keyEvents: [],
	},
};

function buildRemoteChunkUrl(baseUrl, chunkIndex, chunkSize, partfileFormat = 'range') {
	const extMatch = baseUrl.match(/\.[^.]+(\.zst)?$/);
	const ext = extMatch ? extMatch[0] : '';
	let prefix = baseUrl.substring(0, baseUrl.length - ext.length);
	if (!prefix.endsWith('/')) prefix += '-';
	const start = chunkIndex * chunkSize;
	if (partfileFormat === 'start') {
		return `${prefix}${start}${ext}`;
	}
	const end = start + chunkSize;
	return `${prefix}${start}-${end}${ext}`;
}

function parseCount(raw, fallback) {
	if (!raw) return fallback;
	const clean = String(raw).trim().replace(/_/g, '');
	const match = clean.match(/^(\d+(?:\.\d+)?)([kKmMgG])?$/);
	if (!match) return fallback;
	const base = Number(match[1]);
	const suffix = (match[2] || '').toLowerCase();
	if (suffix === 'k') return Math.floor(base * 1_000);
	if (suffix === 'm') return Math.floor(base * 1_000_000);
	if (suffix === 'g') return Math.floor(base * 1_000_000_000);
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
		this.useParts = preset.useParts;
		this.partfileFormat = preset.partfileFormat || 'range';
		this.drive = preset.drive;
		this.readOnly = false;
		this.totalChunks = Math.max(1, Math.ceil(this.sizeBytes / this.chunkSize));
		this.diskCacheDir = join(cacheDir, osKey);
		mkdirSync(this.diskCacheDir, { recursive: true });

		this.memCache = new Map();
		this.maxMemChunks = 256;
		this.cowOverlay = new Map();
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
		const curlArgs = ['-fsSL', '--retry', '2', '--connect-timeout', '15', '--max-time', '45', '-o', tmpFile];
		if (this.useParts) {
			curlArgs.push(buildRemoteChunkUrl(this.url, chunkIndex, this.chunkSize, this.partfileFormat));
		} else {
			const start = chunkIndex * this.chunkSize;
			const end = Math.min(this.sizeBytes - 1, start + this.chunkSize - 1);
			curlArgs.push('-r', `${start}-${end}`, this.url);
		}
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
				// Ignore cleanup error.
			}
			if (this.partfileFormat === 'start') {
				const zeroChunk = new Uint8Array(this.chunkSize);
				writeFileSync(cacheFile, zeroChunk);
				return zeroChunk;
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

class FileIdeBlockDevice {
	constructor(filePath, drive = 0x80) {
		this.filePath = filePath;
		this.drive = drive;
		this.readOnly = false;
		this.fd = openSync(filePath, 'r');
		this.sizeBytes = fstatSync(this.fd).size;
		this.cowOverlay = new Map();
	}

	readSectors(lba, count) {
		const out = new Uint8Array(count * IDE_SECTOR_SIZE);
		if (count <= 0 || lba < 0) return out;
		const byteOff = lba * IDE_SECTOR_SIZE;
		if (byteOff < this.sizeBytes) {
			const toRead = Math.min(out.byteLength, this.sizeBytes - byteOff);
			readSync(this.fd, out, 0, toRead, byteOff);
		}
		if (this.cowOverlay.size > 0) {
			for (let i = 0; i < count; i++) {
				const cow = this.cowOverlay.get(lba + i);
				if (cow !== undefined) {
					out.set(cow, i * IDE_SECTOR_SIZE);
				}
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

function applyFatRootPatches(disk, patches) {
	if (!patches || patches.length === 0) return;
	const mbr = disk.readSectors(0, 1);
	const partLba = (mbr[446 + 8] | (mbr[446 + 9] << 8) | (mbr[446 + 10] << 16) | (mbr[446 + 11] << 24)) >>> 0;
	const bpb = disk.readSectors(partLba, 1);
	const spc = bpb[13];
	const rsvd = bpb[14] | (bpb[15] << 8);
	const fats = bpb[16];
	const rootEnts = bpb[17] | (bpb[18] << 8);
	const spf = bpb[22] | (bpb[23] << 8);
	const rootLba = partLba + rsvd + fats * spf;
	const rootSecCount = Math.floor((rootEnts * 32) / IDE_SECTOR_SIZE);
	const dataLba = rootLba + rootSecCount;
	const rootSectors = disk.readSectors(rootLba, rootSecCount);

	for (const patch of patches) {
		const payload = Buffer.from(patch.content, 'ascii');
		if (payload.length > spc * IDE_SECTOR_SIZE) {
			throw new Error(`FAT root patch for ${patch.filename83} exceeds 1 cluster`);
		}
		let found = false;
		for (let i = 0; i < rootSectors.length; i += 32) {
			const name = Buffer.from(rootSectors.subarray(i, i + 11)).toString('ascii');
			if (name !== patch.filename83) continue;
			const cl = rootSectors[i + 26] | (rootSectors[i + 27] << 8);
			const fileLba = dataLba + (cl - 2) * spc;
			const clusterBuf = new Uint8Array(spc * IDE_SECTOR_SIZE);
			clusterBuf.set(payload, 0);
			disk.writeSectors(fileLba, clusterBuf);

			const secIdx = Math.floor(i / IDE_SECTOR_SIZE);
			const offInSec = i % IDE_SECTOR_SIZE;
			const dirSec = new Uint8Array(
				rootSectors.subarray(secIdx * IDE_SECTOR_SIZE, (secIdx + 1) * IDE_SECTOR_SIZE),
			);
			const len = payload.length;
			dirSec[offInSec + 28] = len & 0xff;
			dirSec[offInSec + 29] = (len >>> 8) & 0xff;
			dirSec[offInSec + 30] = (len >>> 16) & 0xff;
			dirSec[offInSec + 31] = (len >>> 24) & 0xff;
			disk.writeSectors(rootLba + secIdx, dirSec);
			found = true;
			break;
		}
		if (!found) {
			throw new Error(`FAT root patch target not found: ${patch.filename83}`);
		}
	}
}

function createDiskSource(osKey, preset, cacheDir, localImage = null) {
	let disk;
	if (localImage) {
		const fullPath = resolve(localImage);
		if (!existsSync(fullPath)) {
			throw new Error(`Missing --local-image disk image: ${fullPath}`);
		}
		disk = new FileIdeBlockDevice(fullPath, preset.drive);
	} else if (preset.kind === 'local') {
		const fullPath = resolve(REPO_ROOT, preset.localPath);
		if (!existsSync(fullPath)) {
			throw new Error(`Missing local disk image: ${fullPath}`);
		}
		disk = new MemoryIdeBlockDevice(new Uint8Array(readFileSync(fullPath)), false);
	} else {
		disk = new CachedRemoteBlockDevice(osKey, preset, cacheDir);
	}
	if (preset.fatRootPatches) {
		applyFatRootPatches(disk, preset.fatRootPatches);
	}
	return disk;
}

function injectKeyEvent(vm, kind) {
	if (kind === 'hw-enter') {
		// Enter through the 8042 only. 'enter' also queues a BIOS key, so a DOS prompt that
		// reads INT 16h gets two Enters (msdos.vds.br captured three "A>" lines that way).
		vm.injectHardwareScancode(0x1C);
		vm.injectHardwareScancode(0x9C);
	} else if (kind === 'enter') {
		vm.injectKey(0x1C, 0x0D);
		vm.injectHardwareScancode(0x1C);
		vm.injectHardwareScancode(0x9C);
	} else if (kind === 'shift') {
		vm.injectHardwareScancode(0x2A);
		vm.injectHardwareScancode(0xAA);
	} else if (kind === 'cad') {
		// Ctrl down (0x1D), Alt down (0x38), Extended Del down (0xE0 0x53), release all
		for (const sc of [0x1D, 0x38, 0xE0, 0x53, 0xE0, 0xD3, 0xB8, 0x9D]) {
			vm.injectHardwareScancode(sc);
		}
	}
}

// The stable-frame check stops wherever the guest happens to be. A snapshot taken mid-IRQ
// (PIC in-service bit set), with an unread 8042 byte or with keys left in the BIOS buffer
// resumes into a guest that waits for an EOI or input that never comes (freegem.vds.br
// before 2026-12-11: IRQ 14 in service, PS/2 mouse never enabled). Step a little further
// until the guest is idle: first try for an idle HLT with IF=1, then accept any point
// between interrupts. Returns the instructions executed.
function snapshotIdleState(vm) {
	const mem = vm.memory;
	const ram = mem.ram;
	const kbdHead = ram[0x41A] | (ram[0x41B] << 8);
	const kbdTail = ram[0x41C] | (ram[0x41D] << 8);
	const clean =
		mem.picMaster.isr === 0 &&
		mem.picSlave.isr === 0 &&
		mem.isKeyboardControllerIdle() &&
		kbdHead === kbdTail;
	const ifSet = vm.cpu.isLongMode64() ? (vm.cpu.x64.rflags & 0x200n) !== 0n : (vm.cpu.eflags & 0x200) !== 0;
	return { clean, halted: clean && vm.cpu.halted && ifSet };
}

function quiesceForSnapshot(vm, osKey, budget = 20_000_000) {
	let executed = 0;
	let state = snapshotIdleState(vm);
	while (!state.halted && executed < budget / 2) {
		const res = vm.stepFrame(5_000);
		executed += res.executed > 0 ? res.executed : 5_000;
		state = snapshotIdleState(vm);
	}
	while (!state.clean && executed < budget) {
		const res = vm.stepFrame(1_000);
		executed += res.executed > 0 ? res.executed : 1_000;
		state = snapshotIdleState(vm);
	}
	const m = vm.memory;
	console.log(
		`  [${osKey}] quiesce: ${state.halted ? 'idle HLT' : state.clean ? 'between interrupts' : 'NOT idle'} after ` +
		`${executed.toLocaleString()} insns (isr ${m.picMaster.isr.toString(16)}/${m.picSlave.isr.toString(16)})`,
	);
	return executed;
}

function computeFrameStats(frame) {
	const rgba = frame.rgba;
	const pixels = frame.width * frame.height;
	let nonBlack = 0;
	let hash = 0x811C9DC5;
	// Sample every pixel for nonBlack and FNV-1a hash every 16th pixel for fast stability detection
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

function isGraphicsDesktopCandidate(vm, stats, preset) {
	const svgaOn = vm.svga.isEnabled();
	const vgaMode = vm.vga.mode;
	const isGraphics = svgaOn || (vgaMode !== 0x03 && vgaMode !== 0x02 && vgaMode !== 0x07);
	if (!preset.allowTextMode && !isGraphics) return false;
	if (stats.width < preset.minWidth || stats.height < preset.minHeight) return false;
	if (stats.nonBlackRatio < preset.minNonBlackRatio) return false;
	return true;
}

function generateOsSnapshot(osKey, opts) {
	const basePreset = OS_PRESETS[osKey];
	if (!basePreset) {
		throw new Error(`Unknown OS: ${osKey}. Valid options: ${Object.keys(OS_PRESETS).join(', ')}`);
	}
	const preset = {
		...basePreset,
		...(opts.memoryMb ? { memoryMb: opts.memoryMb } : {}),
		...(opts.cpus ? { cpuCount: opts.cpus } : {}),
	};
	const maxInsns = opts.maxInsns ?? preset.maxInsns;
	const outDir = resolve(REPO_ROOT, opts.outDir);
	mkdirSync(outDir, { recursive: true });
	const outPath = join(outDir, `${osKey}.vds.br`);

	console.log(`\n=== [${osKey}] ${preset.label} (RAM ${preset.memoryMb} MiB, max ${maxInsns.toLocaleString()} insns) ===`);
	const tStart = performance.now();

	const disk = createDiskSource(osKey, preset, opts.cacheDir, opts.localImage);
	const vm = new VibeDosMachine({
		memoryMb: preset.memoryMb,
		cpuCount: preset.cpuCount ?? 2,
		nicIrq: preset.nicIrq,
		cpuidMaxBasicLeaf: preset.cpuidMaxBasicLeaf,
	});
	// Attach an offline local network stack so guest DHCP/ARP/ICMP during boot complete immediately
	// without making any external WebSocket connections.
	// bound to vm.netNic once the cold boot or a resume has picked the adapter (NE2000 or 82540EM)
	const makeNet = () => new WispNetworkStack(vm.netNic, {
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
	if (preset.extraHdaLocalPath && preset.drive < 0x80) {
		const extraPath = resolve(REPO_ROOT, preset.extraHdaLocalPath);
		if (!existsSync(extraPath)) {
			throw new Error(`Missing extra HDA disk image: ${extraPath}`);
		}
		vm.attachHda(new Uint8Array(readFileSync(extraPath)), false);
	}
	const booted = vm.bootDiskImage(disk, preset.drive);
	if (!booted) {
		throw new Error(`Failed to boot ${osKey} disk image`);
	}
	if (!opts.resume) {
		const patched = vm.applyColdBootDiskPatches();
		if (patched?.applied) console.log(`  [${osKey}] ${patched.path}: ${patched.reason}`);
		// registry and service edits land in the disk overlay before the kernel reads its hives,
		// and the overlay is saved with the snapshot
		// several plans apply in command line order (startup-rewrite-<os>.json, then boot-accel-<os>.json)
		for (const file of opts.startupPlan) {
			const plan = JSON.parse(readFileSync(resolve(REPO_ROOT, file), 'utf8'));
			applyStartupPlan(disk, plan, { log: (line) => console.log(`  [${osKey}] plan ${line}`) });
		}
	}
	if (opts.resume) {
		const resumeBuf = readFileSync(opts.resume);
		const rawSnap = opts.resume.endsWith('.br')
			? new Uint8Array(zlib.brotliDecompressSync(resumeBuf))
			: new Uint8Array(resumeBuf);
		vm.restoreState(rawSnap);
		vm.cpu.halted = false;
		vm.cpu.x64.halted = false;
		vm.cpu.lastX64Fault = null;
		console.log(`  [${osKey}] Resumed from checkpoint ${opts.resume}`);
	}
	const localNet = makeNet();

	const pendingKeys = (opts.noKeys ? [] : preset.keyEvents).map((ev) => ({ ...ev, fired: false }));
	const frameChunk = 50_000;
	let totalInsns = 0;
	let lastHash = -1;
	let stableCount = 0;
	let reachedDesktop = false;
	let lastReportInsns = 0;
	let ckptSaved = false;

	const effectiveMinInsns = opts.minInsns ?? (opts.resume ? 0 : preset.minInsns);

	while (totalInsns < maxInsns) {
		const res = vm.stepFrame(frameChunk);
		totalInsns += res.executed > 0 ? res.executed : frameChunk;

		if (opts.saveCkptAt && opts.saveCkptPath && !ckptSaved && totalInsns >= opts.saveCkptAt) {
			ckptSaved = true;
			writeFileSync(opts.saveCkptPath, vm.saveState());
			console.log(`  [${osKey}] Saved raw checkpoint at ${totalInsns.toLocaleString()} insns -> ${opts.saveCkptPath}`);
		}

		for (const ev of pendingKeys) {
			if (!ev.fired && totalInsns >= ev.atInsns) {
				ev.fired = true;
				injectKeyEvent(vm, ev.kind);
				console.log(`  [${osKey}] injected '${ev.kind}' at ${totalInsns.toLocaleString()} insns`);
			}
		}

		if (res.terminated) {
			console.log(`  [${osKey}] VM terminated at ${totalInsns.toLocaleString()} insns`);
			break;
		}
		if (vm.cpu.lastX64Fault) {
			const f = vm.cpu.lastX64Fault;
			const rip = vm.cpu.x64.rip;
			const bytes = [];
			for (let k = 0; k < 12; k++) {
				try {
					const pa = vm.cpu.x64.mmu.translate(rip + BigInt(k), false, false, false);
					bytes.push(vm.memory.read8(Number(pa)).toString(16).padStart(2, '0'));
				} catch {
					bytes.push('??');
				}
			}
			console.error(
				`  [${osKey}] X64 FAULT at ${totalInsns.toLocaleString()} insns: ${f.message} ` +
				`vec=0x${f.vector?.toString(16)} err=0x${f.errorCode?.toString(16)} cr2=0x${f.cr2?.toString(16)} ` +
				`rip=0x${rip.toString(16)} bytes=[${bytes.join(' ')}] cr0=0x${vm.cpu.x64.cr0.toString(16)} ` +
				`cr3=0x${vm.cpu.x64.cr3.toString(16)} cr4=0x${vm.cpu.x64.cr4.toString(16)} efer=0x${vm.cpu.x64.msr.efer.toString(16)}`,
			);
			break;
		}

		// Check desktop stability every 1M insns (avoid per-HLT full RGBA render overhead)
		if (totalInsns >= effectiveMinInsns && (totalInsns % 1_000_000) < frameChunk) {
			const frame = vm.renderFrame();
			const stats = computeFrameStats(frame);
			if (isGraphicsDesktopCandidate(vm, stats, preset)) {
				if (stats.hash === lastHash) {
					stableCount++;
					if (stableCount >= preset.stableFramesNeeded) {
						reachedDesktop = true;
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

		if (totalInsns - lastReportInsns >= 5_000_000) {
			lastReportInsns = totalInsns;
			const size = vm.getScreenSize();
			const lmInfo = vm.cpu.isLongMode64()
				? ` LM64 rip=0x${vm.cpu.x64.rip.toString(16)}`
				: ` cs:eip=0x${vm.cpu.cs.toString(16)}:0x${(vm.cpu.eip >>> 0).toString(16)} cpl=${vm.cpu.cpl}`;
			let nbInfo = '';
			if ((totalInsns % 250_000_000) < 5_000_000) {
				const liveFrame = vm.renderFrame();
				const liveStats = computeFrameStats(liveFrame);
				nbInfo = ` nonBlack=${(liveStats.nonBlackRatio * 100).toFixed(1)}%`;
				try {
					writeFileSync(`/tmp/${osKey}-live.png`, encodePreviewPng(liveFrame));
				} catch {
					// ignore
				}
			}
			console.log(
				`  [${osKey}] ${(totalInsns / 1e6).toFixed(1)}M insns | ${size.width}x${size.height} | ` +
				`mode=0x${vm.vga.mode.toString(16)} svga=${vm.svga.isEnabled()} halted=${res.halted} stable=${stableCount}${nbInfo}${lmInfo}`,
			);
		}
	}

	totalInsns += quiesceForSnapshot(vm, osKey);
	localNet.close();
	const bootMs = performance.now() - tStart;
	const finalFrame = vm.renderFrame();
	const finalStats = computeFrameStats(finalFrame);
	console.log(
		`  [${osKey}] Boot phase done in ${(bootMs / 1000).toFixed(2)}s (${totalInsns.toLocaleString()} insns, ` +
		`desktop=${reachedDesktop}, ${finalFrame.width}x${finalFrame.height}, mode=0x${finalFrame.mode.toString(16)}, ` +
		`nonBlack=${(finalStats.nonBlackRatio * 100).toFixed(1)}%)`,
	);

	// Save VDS1 snapshot
	const tSave = performance.now();
	const sparseSnapshot = vm.saveState();
	const saveMs = performance.now() - tSave;
	const summary = inspectVibeDosSnapshot(sparseSnapshot);

	// Compress with Brotli-11
	const tBr = performance.now();
	const compressed = zlib.brotliCompressSync(sparseSnapshot, {
		params: {
			[zlib.constants.BROTLI_PARAM_QUALITY]: 11,
		},
	});
	const brMs = performance.now() - tBr;
	writeFileSync(outPath, compressed);

	if (opts.previewDir) {
		const prevDir = resolve(REPO_ROOT, opts.previewDir);
		mkdirSync(prevDir, { recursive: true });
		const prevPath = join(prevDir, `vibedos-${osKey}.png`);
		writeFileSync(prevPath, encodePreviewPng(finalFrame));
		console.log(`  [${osKey}] Saved preview ${prevPath}`);
	}

	const rawTotalBytes = vm.memory.ramSize + vm.svga.vramSize + 4 * 65536;
	const sparseBytes = sparseSnapshot.byteLength;
	const brBytes = compressed.byteLength;
	const rawRatio = rawTotalBytes / brBytes;
	const sparseRatio = sparseBytes / brBytes;

	console.log(
		`  [${osKey}] Saved ${outPath}:\n` +
		`    Raw VM memory:  ${formatBytes(rawTotalBytes)} (${rawTotalBytes.toLocaleString()} B)\n` +
		`    Sparse VDS1:    ${formatBytes(sparseBytes)} (${sparseBytes.toLocaleString()} B) ` +
		`[RAM=${summary.numRamPages}p, VRAM=${summary.numVramPages}p, VGA=${summary.numVgaPlanePages}p, meta=${summary.metaJsonLen}B, save=${saveMs.toFixed(1)}ms]\n` +
		`    Brotli-11:      ${formatBytes(brBytes)} (${brBytes.toLocaleString()} B) ` +
		`[ratio ${rawRatio.toFixed(1)}x vs raw, ${sparseRatio.toFixed(2)}x vs sparse, br11=${(brMs / 1000).toFixed(2)}s]`,
	);

	// Round-trip verification
	if (!opts.skipVerify) {
		const tRestore = performance.now();
		const disk2 = createDiskSource(osKey, preset, opts.cacheDir, opts.localImage);
		const vm2 = new VibeDosMachine({
			memoryMb: preset.memoryMb,
			cpuCount: preset.cpuCount ?? 2,
			nicIrq: preset.nicIrq,
			cpuidMaxBasicLeaf: preset.cpuidMaxBasicLeaf,
		});
		if (preset.drive >= 0x80) {
			vm2.attachHda(disk2, false);
		} else {
			vm2.bios.attachBlockDevice(preset.drive, disk2, false);
			if (preset.extraHdaLocalPath) {
				const extraPath = resolve(REPO_ROOT, preset.extraHdaLocalPath);
				vm2.attachHda(new Uint8Array(readFileSync(extraPath)), false);
			}
		}
		const loadedBr = readFileSync(outPath);
		const decompressed = new Uint8Array(zlib.brotliDecompressSync(loadedBr));
		vm2.restoreState(decompressed);
		const restoreMs = performance.now() - tRestore;

		const restoredFrame = vm2.renderFrame();
		if (restoredFrame.width !== finalFrame.width || restoredFrame.height !== finalFrame.height) {
			throw new Error(
				`[${osKey}] Restored resolution mismatch: ${restoredFrame.width}x${restoredFrame.height} != ${finalFrame.width}x${finalFrame.height}`,
			);
		}
		let diffBytes = 0;
		for (let i = 0; i < finalFrame.rgba.length; i++) {
			if (restoredFrame.rgba[i] !== finalFrame.rgba[i]) diffBytes++;
		}
		if (diffBytes !== 0) {
			throw new Error(`[${osKey}] Restored framebuffer mismatch: ${diffBytes} differing RGBA bytes`);
		}

		// Step 100k instructions to confirm live execution with 0 crashes
		let stepped = 0;
		for (let i = 0; i < 2; i++) {
			const r = vm2.stepFrame(50_000);
			stepped += r.executed;
			if (r.terminated) {
				throw new Error(`[${osKey}] Restored VM terminated unexpectedly during verification`);
			}
		}
		const postFrame = vm2.renderFrame();
		if (postFrame.width !== finalFrame.width || postFrame.height !== finalFrame.height) {
			throw new Error(
				`[${osKey}] Post-step resolution changed: ${postFrame.width}x${postFrame.height} != ${finalFrame.width}x${finalFrame.height}`,
			);
		}
		console.log(
			`  [${osKey}] Verified round-trip OK in ${restoreMs.toFixed(1)}ms ` +
			`(0 pixel diffs, stepped ${stepped.toLocaleString()} insns, ${postFrame.width}x${postFrame.height}, 0 crashes)`,
		);
	}

	return { osKey, rawTotalBytes, sparseBytes, brBytes, rawRatio, sparseRatio, outPath };
}

function parseArgs(argv) {
	const opts = {
		os: 'win101',
		cacheDir: '/tmp/vibedos-cache',
		outDir: 'public/vibedos-states',
		localImage: null,
		previewDir: null,
		resume: null,
		saveCkptAt: null,
		saveCkptPath: null,
		maxInsns: null,
		memoryMb: null,
		cpus: null,
		skipVerify: false,
		startupPlan: [],
		noKeys: false,
		minInsns: null,
		help: false,
	};
	for (let i = 2; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--os') {
			opts.os = argv[++i] || opts.os;
		} else if (arg === '--cache-dir') {
			opts.cacheDir = argv[++i] || opts.cacheDir;
		} else if (arg === '--local-image') {
			opts.localImage = argv[++i] || null;
		} else if (arg === '--out-dir') {
			opts.outDir = argv[++i] || opts.outDir;
		} else if (arg === '--preview-dir') {
			opts.previewDir = argv[++i] || opts.previewDir;
		} else if (arg === '--resume') {
			opts.resume = argv[++i] || opts.resume;
		} else if (arg === '--save-ckpt-at') {
			opts.saveCkptAt = parseCount(argv[++i], null);
			opts.saveCkptPath = argv[++i] || null;
		} else if (arg === '--max-insns') {
			opts.maxInsns = parseCount(argv[++i], null);
		} else if (arg === '--memory-mb') {
			opts.memoryMb = Number(argv[++i]) || null;
		} else if (arg === '--cpus') {
			opts.cpus = Number(argv[++i]) || null;
		} else if (arg === '--skip-verify') {
			opts.skipVerify = true;
		} else if (arg === '--startup-plan') {
			if (argv[i + 1]) opts.startupPlan.push(argv[++i]);
		} else if (arg === '--no-keys') {
			opts.noKeys = true;
		} else if (arg === '--min-insns') {
			opts.minInsns = parseCount(argv[++i], null);
		} else if (arg === '--help' || arg === '-h') {
			opts.help = true;
		} else {
			console.error(`Unknown argument: ${arg}`);
			opts.help = true;
		}
	}
	return opts;
}

const opts = parseArgs(process.argv);
if (opts.help) {
	console.log(
		`Usage: node --experimental-transform-types tooling/make-vibedos-states.mjs [options]\n` +
		`  --os <win101|win31|win95|win98|winme|winnt4|win2k|winxp|all>\n` +
		`  --cache-dir <dir>    (default: /tmp/vibedos-cache)\n` +
		`  --local-image <file> (boot from a local raw disk image via COW file reader instead of remote URL)\n` +
		`  --out-dir <dir>      (default: public/vibedos-states)\n` +
		`  --max-insns <N>      (override instruction limit, e.g. 50m)\n` +
		`  --memory-mb <N>      (override guest RAM; 4096 clamps to 3584)\n` +
		`  --cpus <N>           (override CPU count)\n` +
		`  --skip-verify        (skip round-trip restore check)\n` +
		`  --startup-plan <f>   (apply tooling/data/startup-rewrite-<os>.json to the disk overlay at cold boot;\n` +
		`                        repeat for tooling/data/boot-accel-<os>.json)\n` +
		`  --no-keys            (skip the preset's key presses, for a plan that turns on auto-logon)\n` +
		`  --min-insns <N>      (do not take the desktop before N instructions, e.g. 3g)`,
	);
	process.exit(0);
}

const targets = opts.os === 'all' ? Object.keys(OS_PRESETS) : opts.os.split(',').map((s) => s.trim()).filter(Boolean);
const results = [];
for (const osKey of targets) {
	results.push(generateOsSnapshot(osKey, opts));
}

if (results.length > 1) {
	console.log('\n=== Snapshot Summary ===');
	for (const r of results) {
		console.log(
			`  ${r.osKey.padEnd(8)} raw=${formatBytes(r.rawTotalBytes).padStart(10)} ` +
			`sparse=${formatBytes(r.sparseBytes).padStart(10)} br11=${formatBytes(r.brBytes).padStart(9)} ` +
			`(${r.rawRatio.toFixed(1)}x raw / ${r.sparseRatio.toFixed(2)}x sparse)`,
		);
	}
}
