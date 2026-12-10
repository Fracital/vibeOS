#!/usr/bin/env -S node --experimental-transform-types
// CLI Multi-OS Boot Debugger for vibeDOS.
// Usage:
//   node --experimental-transform-types tooling/vibedos-trace.mjs --os freedos --max-insns 2000000
//   node --experimental-transform-types tooling/vibedos-trace.mjs --os win95 --max-insns 10000000 --trace-ports --dump-vga /tmp/win95.ppm

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine } = await import('../src/dos/vibeDos.ts');
const { IDE_SECTOR_SIZE } = await import('../src/dos/ide.ts');
const { VibeDosDebugger, detectCpuMode } = await import('../src/dos/debugger.ts');

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

const OS_PRESETS = {
	msdos: {
		label: 'MS-DOS 4.0',
		kind: 'local',
		localPath: 'scripts/v86/images/msdos4.img',
		drive: 0x00,
		memoryMb: 16,
	},
	freedos: {
		label: 'FreeDOS 722K',
		kind: 'local',
		localPath: 'scripts/v86/images/freedos722.img',
		drive: 0x00,
		memoryMb: 16,
	},
	win101: {
		label: 'Windows 1.01',
		kind: 'local',
		localPath: 'scripts/v86/images/windows101.img',
		drive: 0x00,
		memoryMb: 16,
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
		memoryMb: 32,
	},
	win95: {
		label: 'Windows 95',
		kind: 'remote',
		url: 'https://i.copy.sh/windows95-v3/.img',
		totalSize: 471_859_200,
		chunkSize: 262_144,
		useParts: true,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 64,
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
		memoryMb: 128,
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
		memoryMb: 128,
	},
	winnt4: {
		label: 'Windows NT 4.0',
		kind: 'remote',
		url: 'https://i.copy.sh/winnt4_noacpi/.img',
		totalSize: 523_837_440,
		chunkSize: 262_144,
		useParts: true,
		partfileFormat: 'range',
		drive: 0x80,
		memoryMb: 128,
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
	},
	winxp: {
		label: 'Windows XP (SandboXP)',
		kind: 'remote',
		url: 'https://pixelsuft.github.io/SandboXP/xp_out/xp.img',
		totalSize: 2_684_215_296,
		chunkSize: 134_211,
		useParts: true,
		partfileFormat: 'start',
		drive: 0x80,
		memoryMb: 128,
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

function printUsage() {
	const osList = Object.keys(OS_PRESETS).join('|');
	console.log(`Usage: node --experimental-transform-types tooling/vibedos-trace.mjs [options]

Options:
  --os <name>              Target OS (${osList}) [default: freedos]
  --max-insns <N>          Max instructions to execute (supports k/M suffix) [default: 5000000]
  --dump-vga <path.ppm>    Write final VGA/SVGA framebuffer as binary P6 PPM
  --trace-ports            Track I/O port reads/writes and hot-port spin loops
  --trace-ints             Track hardware IRQs and software interrupts
  --trace-insns            Record per-instruction trace ring buffer (slower, full history)
  --cache-dir <dir>        Disk cache directory for remote chunks [default: /tmp/vibedos-cache]
  --report-interval <N>    Progress print interval in instructions [default: 500000]
  --no-stop-on-stall       Continue running even after stall detector triggers
  --help                   Show this help text`);
}

function parseArgs(argv) {
	const opts = {
		os: 'freedos',
		maxInsns: 5_000_000,
		dumpVga: null,
		tracePorts: false,
		traceInts: false,
		traceInsns: false,
		cacheDir: '/tmp/vibedos-cache',
		reportInterval: 500_000,
		stopOnStall: true,
		help: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		switch (arg) {
			case '--os':
				opts.os = (argv[++i] || '').toLowerCase();
				break;
			case '--max-insns':
				opts.maxInsns = parseCount(argv[++i], opts.maxInsns);
				break;
			case '--dump-vga':
				opts.dumpVga = argv[++i] || null;
				break;
			case '--trace-ports':
				opts.tracePorts = true;
				break;
			case '--trace-ints':
				opts.traceInts = true;
				break;
			case '--trace-insns':
				opts.traceInsns = true;
				break;
			case '--cache-dir':
				opts.cacheDir = argv[++i] || opts.cacheDir;
				break;
			case '--report-interval':
				opts.reportInterval = Math.max(10_000, parseCount(argv[++i], opts.reportInterval));
				break;
			case '--no-stop-on-stall':
				opts.stopOnStall = false;
				break;
			case '--help':
			case '-h':
				opts.help = true;
				break;
			default:
				console.error(`Unknown argument: ${arg}`);
				opts.help = true;
				break;
		}
	}
	return opts;
}

class CachedRemoteBlockDevice {
	constructor(osKey, preset, cacheDir, dbg, getCycle) {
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
		this.dbg = dbg;
		this.getCycle = getCycle;
		this.sectorsRead = 0;
		this.sectorsWritten = 0;
		this.chunksFromDisk = 0;
		this.chunksFromNetwork = 0;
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
			raw = readFileSync(cacheFile);
			this.chunksFromDisk++;
		} else {
			raw = this.fetchChunkToDisk(chunkIndex, cacheFile);
			this.chunksFromNetwork++;
		}

		// Zero-pad short chunks (required for SandboXP short-chunk-padded xp-<start>.img files).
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
			const chunkUrl = buildRemoteChunkUrl(this.url, chunkIndex, this.chunkSize, this.partfileFormat);
			curlArgs.push(chunkUrl);
		} else {
			const start = chunkIndex * this.chunkSize;
			const end = Math.min(this.sizeBytes - 1, start + this.chunkSize - 1);
			curlArgs.push('-r', `${start}-${end}`, this.url);
		}

		try {
			execFileSync('curl', curlArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
			const bytes = readFileSync(tmpFile);
			// Persist padded chunk so subsequent reads never re-fetch short chunks.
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
			// Sparse/missing tail partfiles on SandboXP return 404 for all-zero regions.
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

		this.sectorsRead += count;
		this.dbg.recordDiskIo('ata', 0x20, this.drive, lba, count, 'read', 0, this.getCycle());
		return out;
	}

	writeSectors(lba, src) {
		const count = Math.floor(src.byteLength / IDE_SECTOR_SIZE);
		for (let i = 0; i < count; i++) {
			const sectorLba = lba + i;
			this.cowOverlay.set(
				sectorLba,
				src.slice(i * IDE_SECTOR_SIZE, (i + 1) * IDE_SECTOR_SIZE)
			);
		}
		this.sectorsWritten += count;
		this.dbg.recordDiskIo('ata', 0x30, this.drive, lba, count, 'write', 0, this.getCycle());
	}
}

class LocalTrackedBlockDevice {
	constructor(imageBytes, drive, dbg, getCycle) {
		this.data = new Uint8Array(imageBytes);
		this.sizeBytes = this.data.byteLength;
		this.drive = drive;
		this.readOnly = false;
		this.dbg = dbg;
		this.getCycle = getCycle;
		this.sectorsRead = 0;
		this.sectorsWritten = 0;
	}

	readSectors(lba, count) {
		const out = new Uint8Array(count * IDE_SECTOR_SIZE);
		const byteOff = lba * IDE_SECTOR_SIZE;
		if (byteOff >= 0 && byteOff < this.data.byteLength) {
			const avail = Math.min(out.byteLength, this.data.byteLength - byteOff);
			out.set(this.data.subarray(byteOff, byteOff + avail), 0);
		}
		this.sectorsRead += count;
		this.dbg.recordDiskIo('int13', 0x02, this.drive, lba, count, 'read', 0, this.getCycle());
		return out;
	}

	writeSectors(lba, src) {
		const count = Math.floor(src.byteLength / IDE_SECTOR_SIZE);
		const byteOff = lba * IDE_SECTOR_SIZE;
		if (byteOff >= 0 && byteOff < this.data.byteLength) {
			const avail = Math.min(src.byteLength, this.data.byteLength - byteOff);
			this.data.set(src.subarray(0, avail), byteOff);
		}
		this.sectorsWritten += count;
		this.dbg.recordDiskIo('int13', 0x03, this.drive, lba, count, 'write', 0, this.getCycle());
	}
}

function captureCpuSnapshot(machine) {
	const cpu = machine.cpu;
	const cs = cpu.sregs[1] & 0xFFFF;
	const eip = cpu.eip >>> 0;
	const csCache = cpu.segCache?.[1];
	const csBase = csCache ? csCache.base : (cs << 4);
	const csIs32 = csCache ? csCache.is32 : false;
	const linearPc = (csBase + eip) >>> 0;
	const mode = detectCpuMode(cpu.cr0, cpu.eflags, csIs32);
	return {
		cycle: cpu.cycles,
		cs,
		eip,
		linearPc,
		eax: cpu.regs[0] >>> 0,
		ecx: cpu.regs[1] >>> 0,
		edx: cpu.regs[2] >>> 0,
		ebx: cpu.regs[3] >>> 0,
		esp: cpu.regs[4] >>> 0,
		ebp: cpu.regs[5] >>> 0,
		esi: cpu.regs[6] >>> 0,
		edi: cpu.regs[7] >>> 0,
		eflags: cpu.eflags >>> 0,
		cr0: cpu.cr0 >>> 0,
		cr2: cpu.cr2 >>> 0,
		cr3: cpu.cr3 >>> 0,
		mode,
		halted: cpu.halted,
	};
}

function computeFrameHash(rgba) {
	let hash = 2166136261;
	const stride = Math.max(4, Math.floor(rgba.byteLength / 2048));
	for (let i = 0; i < rgba.byteLength; i += stride) {
		hash ^= rgba[i];
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return hash;
}

function writePpm(filePath, frame) {
	const { width, height, rgba } = frame;
	const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
	const rgb = Buffer.allocUnsafe(width * height * 3);
	for (let i = 0, j = 0; i < width * height * 4; i += 4, j += 3) {
		rgb[j] = rgba[i];
		rgb[j + 1] = rgba[i + 1];
		rgb[j + 2] = rgba[i + 2];
	}
	mkdirSync(dirname(resolve(filePath)), { recursive: true });
	writeFileSync(filePath, Buffer.concat([header, rgb]));
}

function hex(v, w) {
	return (v >>> 0).toString(16).toUpperCase().padStart(w, '0');
}

function formatInsns(n) {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return String(n);
}

function attachPicTrace(machine, dbg) {
	const cpu = machine.cpu;
	for (const pic of [machine.memory.picMaster, machine.memory.picSlave]) {
		const origGetPending = pic.getPendingVector.bind(pic);
		pic.getPendingVector = () => {
			const vec = origGetPending();
			if (vec >= 0 && dbg.enabled) {
				dbg.recordInterrupt(vec, 'hw_irq', cpu.sregs[1], cpu.eip, cpu.cycles);
			}
			return vec;
		};
	}
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		printUsage();
		process.exit(0);
	}

	const preset = OS_PRESETS[opts.os];
	if (!preset) {
		console.error(`Unknown --os "${opts.os}". Valid choices: ${Object.keys(OS_PRESETS).join(', ')}`);
		process.exit(1);
	}

	console.log(`vibeDOS Trace: ${preset.label} (--os ${opts.os}, max=${opts.maxInsns}, ram=${preset.memoryMb}MB)`);

	const machine = new VibeDosMachine({ memoryMb: preset.memoryMb });
	let stallDetected = null;
	const dbg = new VibeDosDebugger({
		enabled: true,
		onStall: (report) => {
			stallDetected = report;
		},
	});

	dbg.attachToMachine(machine, {
		tracePorts: opts.tracePorts,
		traceInstructions: opts.traceInsns,
	});

	if (opts.traceInts) {
		attachPicTrace(machine, dbg);
	}

	let blockDevice;
	if (preset.kind === 'local') {
		const imgPath = resolve(REPO_ROOT, preset.localPath);
		if (!existsSync(imgPath)) {
			console.error(`Local image not found: ${imgPath}`);
			process.exit(1);
		}
		const bytes = new Uint8Array(readFileSync(imgPath));
		blockDevice = new LocalTrackedBlockDevice(bytes, preset.drive, dbg, () => machine.cpu.cycles);
	} else {
		blockDevice = new CachedRemoteBlockDevice(
			opts.os,
			preset,
			opts.cacheDir,
			dbg,
			() => machine.cpu.cycles
		);
	}

	const booted = machine.bootDiskImage(blockDevice, preset.drive);
	if (!booted) {
		console.error(`Failed to boot ${preset.label}: missing 0x55AA boot signature on drive 0x${hex(preset.drive, 2)}`);
		process.exit(1);
	}

	const startTime = performance.now();
	let totalExecuted = 0;
	let nextReportAt = opts.reportInterval;
	let lastVideoHash = 0;
	let haltFrames = 0;
	const stepChunk = opts.traceInsns ? 5_000 : 50_000;

	while (totalExecuted < opts.maxInsns && !machine.cpu.terminated) {
		const budget = Math.min(stepChunk, opts.maxInsns - totalExecuted);
		const res = machine.stepFrame(budget);
		totalExecuted += res.executed;

		if (res.halted && res.executed === 0) {
			haltFrames++;
			if (haltFrames > 200) {
				console.log(`[halt] CPU stayed halted for ${haltFrames} frames; stopping.`);
				break;
			}
		} else {
			haltFrames = 0;
		}

		const snap = captureCpuSnapshot(machine);
		if (!opts.traceInsns) {
			dbg.sampleBatchProgress(snap, res.executed);
		}

		if (totalExecuted >= nextReportAt || stallDetected) {
			const elapsedSec = Math.max(0.001, (performance.now() - startTime) / 1000);
			const mips = (totalExecuted / 1_000_000) / elapsedSec;
			const frame = machine.renderFrame();
			const vHash = computeFrameHash(frame.rgba);
			if (vHash !== lastVideoHash) {
				lastVideoHash = vHash;
				dbg.markVideoProgress();
			}
			const screen = machine.getScreenSize();
			console.log(
				`[ ${formatInsns(totalExecuted).padStart(7, ' ')} insns | ${mips.toFixed(2).padStart(6, ' ')} MIPS | ${snap.mode.padEnd(5, ' ')} | CR0=0x${hex(snap.cr0, 8)} | CS:EIP=${hex(snap.cs, 4)}:${hex(snap.eip, 8)} | VGA ${screen.width}x${screen.height} | sectors=${blockDevice.sectorsRead} | halted=${snap.halted} ]`
			);
			nextReportAt = totalExecuted + opts.reportInterval;
		}

		if (stallDetected && opts.stopOnStall) {
			console.log(`[stall] ${stallDetected.reason}`);
			break;
		}
	}

	const elapsedSec = Math.max(0.001, (performance.now() - startTime) / 1000);
	const avgMips = (totalExecuted / 1_000_000) / elapsedSec;

	// Refresh final snapshot before printing report.
	const finalSnap = captureCpuSnapshot(machine);
	dbg.sampleBatchProgress(finalSnap, 0);

	if (opts.dumpVga) {
		const frame = machine.renderFrame();
		writePpm(opts.dumpVga, frame);
		console.log(`Saved VGA framebuffer (${frame.width}x${frame.height}) to ${opts.dumpVga}`);
	}

	console.log('');
	console.log(
		`Summary: ${totalExecuted} insns in ${elapsedSec.toFixed(2)}s (${avgMips.toFixed(2)} MIPS), sectorsRead=${blockDevice.sectorsRead}, sectorsWritten=${blockDevice.sectorsWritten}` +
		(preset.kind === 'remote'
			? `, chunks(cache=${blockDevice.chunksFromDisk}, net=${blockDevice.chunksFromNetwork})`
			: '')
	);
	console.log('');
	console.log(dbg.formatReport({ title: `vibeDOS Trace (${preset.label})` }));

	dbg.detachFromMachine();
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
