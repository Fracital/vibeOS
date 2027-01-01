#!/usr/bin/env node
// Automated multi-edition Windows audit harness for vibeBox Native.
// Zero external dependencies (Node built-ins only).
//
// Usage:
//   node tooling/vibebox-audit-matrix.mjs [options]
//
// Options:
//   --presets LIST        Comma-separated presets (default: all local win*.vds.br)
//   --resize WxH          Target display resize (default: 1280x720)
//   --frames N            Frames to run after resize (default: 60)
//   --out-dir DIR         Output directory for PNGs/logs
//                         (default: /home/dev/.cache/vibebox/snapshots/ephemeral/audit-matrix)
//   --bin PATH            Path to vibebox binary (default: freshest available build)
//   --host-bench          Run presets remotely in parallel over ssh host-bench (< 12G RAM)
//   --timeout-ms N        Per-preset timeout in ms (default: 60000)
//   --check-games-group   Inspect VDS1 snapshot for duplicate VGAMES.GRP / GAMES.GRP and SkiFree
//   --keep-pngs           Keep captured PNGs in --out-dir instead of deleting after analysis
//   --json                Emit JSON report to stdout
//   --help                Show this help text

import { spawn, spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { brotliDecompressSync, inflateSync } from 'node:zlib';

const DEFAULT_OUT_DIR = '/home/dev/.cache/vibebox/snapshots/ephemeral/audit-matrix';
const STATES_DIR = resolve('public/vibedos-states');
const HOST_BENCH_MEM_BUDGET_MB = 10_240; // Stay safely under MemoryHigh 12G on host-bench

const ESTIMATED_RSS_MB = {
	win101: 128,
	win203: 160,
	win30: 256,
	win31: 320,
	win95: 768,
	win98: 1024,
	winme: 1024,
	winnt31: 768,
	winnt35: 768,
	winnt4: 1024,
	win2k: 1536,
	'win2k-smp': 2048,
	winxp: 1536,
	tiny7: 3072,
	tiny81: 3072,
	tiny10: 3584,
	tiny11: 4096,
};

const FIXED_RES_PRESETS = new Set([
	'win101',
	'win95',
	'win98',
	'winme',
	'winnt31',
	'winnt35',
]);

const ERROR_PATTERN =
	/\b(BSOD|bugcheck|BUGCHECK|GPF|general protection|PAGE_FAULT|KERNEL_DATA_INPAGE|INACCESSIBLE_BOOT_DEVICE|fatal error|panic(?:ked)?|segfault|abort(?:ed)?|timed out after|giving up USER32|USER\.EXE)\b/i;

function printHelp() {
	console.log(`Usage: node tooling/vibebox-audit-matrix.mjs [options]

Options:
  --presets LIST        Comma-separated presets (default: all local win*.vds.br)
  --resize WxH          Target display resize (default: 1280x720)
  --frames N            Frames to run after resize (default: 60)
  --out-dir DIR         Output dir (default: ${DEFAULT_OUT_DIR})
  --bin PATH            Path to vibebox binary
  --host-bench          Offload parallel runs to ssh host-bench (< 12G RAM)
  --timeout-ms N        Per-preset timeout in ms (default: 60000)
  --check-games-group   Check VDS1 snapshot for duplicate VGAMES.GRP/GAMES.GRP and SkiFree
  --keep-pngs           Keep captured PNGs after inspection
  --json                Emit JSON output instead of ASCII table
  --help                Show help`);
}

function parseArgs(argv) {
	const opts = {
		presets: null,
		resize: '1280x720',
		frames: 60,
		outDir: DEFAULT_OUT_DIR,
		bin: null,
		hostBench: false,
		timeoutMs: 60_000,
		checkGamesGroup: false,
		keepPngs: false,
		json: false,
		help: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`);
			return argv[++i];
		};
		if (a === '--help' || a === '-h') opts.help = true;
		else if (a === '--presets') opts.presets = next().split(',').map((s) => s.trim()).filter(Boolean);
		else if (a.startsWith('--presets=')) opts.presets = a.slice(10).split(',').map((s) => s.trim()).filter(Boolean);
		else if (a === '--resize') opts.resize = next();
		else if (a.startsWith('--resize=')) opts.resize = a.slice(9);
		else if (a === '--frames') opts.frames = Number(next());
		else if (a.startsWith('--frames=')) opts.frames = Number(a.slice(9));
		else if (a === '--out-dir') opts.outDir = resolve(next());
		else if (a.startsWith('--out-dir=')) opts.outDir = resolve(a.slice(10));
		else if (a === '--bin') opts.bin = resolve(next());
		else if (a.startsWith('--bin=')) opts.bin = resolve(a.slice(6));
		else if (a === '--timeout-ms') opts.timeoutMs = Number(next());
		else if (a.startsWith('--timeout-ms=')) opts.timeoutMs = Number(a.slice(13));
		else if (a === '--host-bench') opts.hostBench = true;
		else if (a === '--check-games-group') opts.checkGamesGroup = true;
		else if (a === '--keep-pngs') opts.keepPngs = true;
		else if (a === '--json') opts.json = true;
		else throw new Error(`Unknown option: ${a}`);
	}

	if (!/^\d+[xX]\d+$/.test(opts.resize)) {
		throw new Error(`Invalid --resize value "${opts.resize}", expected WxH`);
	}
	if (!Number.isFinite(opts.frames) || opts.frames < 1) {
		throw new Error(`Invalid --frames value "${opts.frames}"`);
	}
	if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs < 1000) {
		throw new Error(`Invalid --timeout-ms value "${opts.timeoutMs}"`);
	}
	return opts;
}

function discoverLocalWindowsPresets() {
	if (!existsSync(STATES_DIR)) return [];
	return readdirSync(STATES_DIR)
		.filter((f) => /^win.*\.vds\.br$/i.test(f))
		.map((f) => f.replace(/\.vds\.br$/i, ''))
		.sort();
}

function resolveVibeboxBin(explicit) {
	if (explicit) {
		if (!existsSync(explicit)) throw new Error(`vibebox binary not found at ${explicit}`);
		return explicit;
	}
	const candidates = [
		'/home/dev/.cache/vibeos-cargo-target/release/vibebox',
		'/home/dev/.local/bin/vibebox',
		'/usr/local/bin/vibebox',
	].filter((p) => existsSync(p));

	if (candidates.length > 0) {
		// Pick the newest binary to avoid silently auditing a stale install.
		candidates.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
		return candidates[0];
	}
	return 'vibebox';
}

function verifyCliFlags(binPath) {
	const res = spawnSync(binPath, ['run', '--help'], { encoding: 'utf8', timeout: 10_000 });
	const text = `${res.stdout || ''}\n${res.stderr || ''}`;
	const required = ['--interp', '--resize', '--frames', '--png'];
	const missing = required.filter((f) => !text.includes(f));
	if (missing.length > 0) {
		throw new Error(`Binary ${binPath} missing required CLI flags: ${missing.join(', ')}`);
	}
}

function hasGnuTime() {
	return existsSync('/usr/bin/time');
}

function paethPredictor(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function analyzePng(pngPath) {
	if (!existsSync(pngPath)) {
		return { ok: false, error: 'missing PNG file' };
	}
	const buf = readFileSync(pngPath);
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	if (buf.length < 33 || !buf.subarray(0, 8).equals(sig)) {
		return { ok: false, error: 'invalid PNG signature' };
	}
	const ihdrLen = buf.readUInt32BE(8);
	const ihdrType = buf.subarray(12, 16).toString('ascii');
	if (ihdrType !== 'IHDR' || ihdrLen < 13) {
		return { ok: false, error: 'missing IHDR chunk' };
	}
	const width = buf.readUInt32BE(16);
	const height = buf.readUInt32BE(20);
	const bitDepth = buf[24];
	const colorType = buf[25];
	const interlace = buf[28];

	const idatParts = [];
	let palette = null;
	let pos = 8;
	while (pos + 8 <= buf.length) {
		const len = buf.readUInt32BE(pos);
		const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
		const dataStart = pos + 8;
		const dataEnd = dataStart + len;
		if (dataEnd + 4 > buf.length) break;
		if (type === 'IDAT') idatParts.push(buf.subarray(dataStart, dataEnd));
		else if (type === 'PLTE') palette = buf.subarray(dataStart, dataEnd);
		else if (type === 'IEND') break;
		pos = dataEnd + 4;
	}

	const stats = {
		ok: true,
		width,
		height,
		bitDepth,
		colorType,
		bytes: buf.length,
		blackRatio: 0,
		blueRatio: 0,
		uniformRatio: 0,
		uniqueSampleColors: 0,
		blankHeuristic: null,
	};

	if (bitDepth !== 8 || interlace !== 0 || idatParts.length === 0) {
		return stats;
	}
	const bppMap = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
	const bpp = bppMap[colorType];
	if (!bpp) return stats;

	let raw;
	try {
		raw = inflateSync(Buffer.concat(idatParts));
	} catch (err) {
		stats.decodeWarning = String(err.message || err);
		return stats;
	}

	const stride = width * bpp;
	if (raw.length < (stride + 1) * height) {
		stats.decodeWarning = 'truncated PNG IDAT payload';
		return stats;
	}

	const prevRow = Buffer.alloc(stride);
	const curRow = Buffer.alloc(stride);
	const stepY = Math.max(1, Math.floor(height / 120));
	const stepX = Math.max(1, Math.floor(width / 160));
	let sampled = 0;
	let black = 0;
	let blue = 0;
	const hist = new Map();

	for (let y = 0; y < height; y++) {
		const rowStart = y * (stride + 1);
		const filter = raw[rowStart];
		for (let i = 0; i < stride; i++) {
			const x = raw[rowStart + 1 + i];
			const left = i >= bpp ? curRow[i - bpp] : 0;
			const up = prevRow[i];
			const upLeft = i >= bpp ? prevRow[i - bpp] : 0;
			let val;
			if (filter === 0) val = x;
			else if (filter === 1) val = (x + left) & 0xff;
			else if (filter === 2) val = (x + up) & 0xff;
			else if (filter === 3) val = (x + ((left + up) >> 1)) & 0xff;
			else if (filter === 4) val = (x + paethPredictor(left, up, upLeft)) & 0xff;
			else val = x;
			curRow[i] = val;
		}
		if (y % stepY === 0) {
			for (let x = 0; x < width; x += stepX) {
				const off = x * bpp;
				let r = 0, g = 0, b = 0;
				if (colorType === 6 || colorType === 2) {
					r = curRow[off];
					g = curRow[off + 1];
					b = curRow[off + 2];
				} else if (colorType === 3 && palette) {
					const idx = curRow[off] * 3;
					r = palette[idx] || 0;
					g = palette[idx + 1] || 0;
					b = palette[idx + 2] || 0;
				} else {
					r = g = b = curRow[off];
				}
				sampled++;
				if (r <= 8 && g <= 8 && b <= 8) black++;
				if (b >= 120 && r <= 40 && g <= 60) blue++;
				const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
				hist.set(key, (hist.get(key) || 0) + 1);
			}
		}
		curRow.copy(prevRow);
	}

	if (sampled > 0) {
		stats.blackRatio = Number((black / sampled).toFixed(4));
		stats.blueRatio = Number((blue / sampled).toFixed(4));
		let maxBucket = 0;
		for (const c of hist.values()) if (c > maxBucket) maxBucket = c;
		stats.uniformRatio = Number((maxBucket / sampled).toFixed(4));
		stats.uniqueSampleColors = hist.size;

		if (stats.blackRatio >= 0.98) stats.blankHeuristic = 'black-screen';
		else if (stats.blueRatio >= 0.72 && stats.uniqueSampleColors <= 40) stats.blankHeuristic = 'possible-bsod';
		else if (stats.uniformRatio >= 0.995 && stats.uniqueSampleColors <= 2) stats.blankHeuristic = 'blank-solid';
	}
	return stats;
}

function checkGamesGroupInSnapshot(preset) {
	const vdsPath = join(STATES_DIR, `${preset}.vds.br`);
	if (!existsSync(vdsPath)) {
		return { checked: false, reason: 'snapshot not local' };
	}
	let raw;
	try {
		raw = brotliDecompressSync(readFileSync(vdsPath));
	} catch (err) {
		return { checked: true, ok: false, reason: `brotli decode failed: ${err.message}` };
	}
	if (raw.length < 24 || raw.subarray(0, 4).toString('ascii') !== 'VDS1') {
		return { checked: true, ok: false, reason: 'invalid VDS1 magic' };
	}
	const metaLen = raw.readUInt32LE(8);
	const metaEnd = 12 + metaLen;
	if (metaEnd > raw.length) {
		return { checked: true, ok: false, reason: 'truncated VDS1 metadata' };
	}

	// Scan both metadata text (dirty sectors) and RAM pages for Progman group names and SkiFree markers.
	const haystacks = [raw.subarray(12, metaEnd)];
	let pos = metaEnd;
	if (pos + 4 <= raw.length) {
		const ramCount = raw.readUInt32LE(pos);
		pos += 4;
		for (let i = 0; i < ramCount && pos + 4100 <= raw.length; i++) {
			haystacks.push(raw.subarray(pos + 4, pos + 4100));
			pos += 4100;
		}
	}

	const combinedFlags = {
		hasGamesGrp: false,
		hasVgamesGrp: false,
		hasVibeosGamesLabel: false,
		hasSkiFree: false,
		pmccHits: 0,
	};

	for (const chunk of haystacks) {
		const txt = chunk.toString('latin1');
		if (/PMCC/.test(txt)) combinedFlags.pmccHits++;
		if (/GAMES\.GRP/i.test(txt)) combinedFlags.hasGamesGrp = true;
		if (/VGAMES\.GRP/i.test(txt)) combinedFlags.hasVgamesGrp = true;
		if (/vibeOS Games/i.test(txt)) combinedFlags.hasVibeosGamesLabel = true;
		if (/SKI(?:FREE|32)?\.EXE/i.test(txt)) combinedFlags.hasSkiFree = true;
	}

	const duplicateGroup = combinedFlags.hasGamesGrp && (combinedFlags.hasVgamesGrp || combinedFlags.hasVibeosGamesLabel);
	const expectsSkiFree = /^win(203|30|31|95|98|me|nt35|nt4|xp)$/i.test(preset);
	const ok = !duplicateGroup && (!expectsSkiFree || combinedFlags.hasSkiFree);
	const notes = [];
	if (duplicateGroup) notes.push('duplicate VGAMES.GRP / vibeOS Games alongside GAMES.GRP');
	if (expectsSkiFree && !combinedFlags.hasSkiFree) notes.push('SkiFree marker missing');
	return { checked: true, ok, ...combinedFlags, notes };
}

function parseRunOutput(stdout, stderr, wallMs) {
	const text = `${stdout}\n${stderr}`;
	const lines = text.split(/\r?\n/);

	let alignedResize = null;
	let frameMs = null;
	let hostStallMs = null;
	let peakRssMb = null;
	let resizeActiveSeen = false;
	let resizeTimedOut = false;
	const errors = [];
	const resizeLogs = [];

	for (const line of lines) {
		const rMatch = line.match(/requested display resize \d+x\d+ \(aligned (\d+x\d+)\)/i);
		if (rMatch) alignedResize = rMatch[1];

		if (line.includes('[display-resize]')) {
			resizeLogs.push(line.trim());
			// Ignore normal "armed N USER32 hooks" messages; only flag stuck/timed-out or
			// unfinished in-flight resize operations.
			if (/timed out|aborted|still active|resize.*stuck/i.test(line)) {
				resizeTimedOut = true;
				resizeActiveSeen = true;
			} else if (/invoking ChangeDisplaySettings|resize batch|in-flight/i.test(line)) {
				resizeActiveSeen = true;
			} else if (/ChangeDisplaySettings.*returned|shell realign done|Win3\.1 resized|giving up|bailing cleanly|restoring registers and disarming/i.test(line)) {
				resizeActiveSeen = resizeTimedOut;
			}
		}

		const rssKbMatch = line.match(/Maximum resident set size \(kbytes\):\s*(\d+)/i);
		if (rssKbMatch) peakRssMb = Number((Number(rssKbMatch[1]) / 1024).toFixed(1));

		const rssMbMatch = line.match(/\[vibebox\].*?peak RSS\s+([\d.]+)\s*MB/i);
		if (rssMbMatch && peakRssMb === null) peakRssMb = Number(rssMbMatch[1]);

		const ranMatch = line.match(/ran \d+ instructions in ([\d.]+) ms/i);
		if (ranMatch) {
			const ms = Number(ranMatch[1]);
			if (hostStallMs === null || ms > hostStallMs) hostStallMs = ms;
		}

		const avgRenderMatch = line.match(/render avg\s+([\d.]+)\s*ms\s+p95\s+([\d.]+)\s*ms/i);
		if (avgRenderMatch) {
			frameMs = Number(avgRenderMatch[2]);
		} else {
			const renderMatch = line.match(/(?:frame|render)[^0-9]*([\d.]+)\s*ms/i);
			if (renderMatch) {
				const ms = Number(renderMatch[1]);
				if (frameMs === null || ms > frameMs) frameMs = ms;
			}
		}

		if (ERROR_PATTERN.test(line) || /^C:\\(?:WINDOWS)?>$/i.test(line.trim())) {
			errors.push(line.trim());
		}
	}

	if (frameMs === null && wallMs > 0) {
		frameMs = Number((wallMs / 60).toFixed(2));
	}
	return { alignedResize, frameMs, hostStallMs, peakRssMb, resizeActiveSeen, errors, resizeLogs };
}

function runOneLocal(binPath, preset, opts) {
	return new Promise((resolvePromise) => {
		mkdirSync(opts.outDir, { recursive: true });
		const pngPath = join(opts.outDir, `${preset}.png`);
		const isFixedRes = FIXED_RES_PRESETS.has(preset.toLowerCase());
		const vibeArgs = [
			'run',
			'--interp',
			preset,
			...(isFixedRes ? [] : ['--resize', opts.resize]),
			'--frames',
			String(opts.frames),
			'--png',
			pngPath,
		];
		const useTime = hasGnuTime();
		const cmd = useTime ? '/usr/bin/time' : binPath;
		const args = useTime ? ['-v', binPath, ...vibeArgs] : vibeArgs;

		const t0 = Date.now();
		let stdout = '';
		let stderr = '';
		let timedOut = false;

		const child = spawn(cmd, args, {
			env: { ...process.env, VIBEBOX_RESIZE_LOG: '1' },
			stdio: ['ignore', 'pipe', 'pipe'],
		});

		const timer = setTimeout(() => {
			timedOut = true;
			child.kill('SIGKILL');
		}, opts.timeoutMs);

		child.stdout.on('data', (chunk) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk.toString('utf8');
		});

		child.on('close', (code, signal) => {
			clearTimeout(timer);
			const wallMs = Date.now() - t0;
			const parsed = parseRunOutput(stdout, stderr, wallMs);
			const png = analyzePng(pngPath);
			if (!opts.keepPngs && existsSync(pngPath)) {
				try {
					rmSync(pngPath, { force: true });
				} catch {}
			}

			const gamesGroup = opts.checkGamesGroup ? checkGamesGroupInSnapshot(preset) : null;
			const failReasons = [];
			if (timedOut) failReasons.push(`timeout>${opts.timeoutMs}ms`);
			else if (code !== 0) failReasons.push(`exit=${code ?? signal}`);
			if (!png.ok) failReasons.push(`png:${png.error}`);
			else if (png.blankHeuristic) failReasons.push(png.blankHeuristic);
			if (
				/^win(203|30|31|95|98|me|nt31|nt35|nt4|2k|xp)$/i.test(preset) &&
				png.ok &&
				png.width === 720 &&
				png.height === 400
			) {
				failReasons.push('crash-to-dos-720x400');
			}
			if (parsed.errors.length > 0) failReasons.push(`log:${parsed.errors[0].slice(0, 80)}`);
			if (gamesGroup && gamesGroup.checked && !gamesGroup.ok) {
				failReasons.push(`grp:${(gamesGroup.notes || [gamesGroup.reason]).join('; ')}`);
			}

			const pngDims = png.ok ? `${png.width}x${png.height}` : '-';
			const resizeMismatch = Boolean(
				png.ok && parsed.alignedResize && pngDims !== parsed.alignedResize,
			);
			const status =
				failReasons.length > 0 ? 'FAIL' : resizeMismatch ? 'RESIZE_MISMATCH' : 'PASS';

			resolvePromise({
				preset,
				status,
				fixedRes: isFixedRes,
				resizeMismatch,
				wallMs,
				frameMs: parsed.frameMs,
				hostStallMs: parsed.hostStallMs,
				peakRssMb: parsed.peakRssMb,
				alignedResize: parsed.alignedResize,
				pngDims,
				blankHeuristic: png.ok ? png.blankHeuristic : null,
				resizeActiveSeen: parsed.resizeActiveSeen,
				gamesGroup,
				failReasons,
				pngPath: opts.keepPngs ? pngPath : null,
			});
		});
	});
}

function runOneHostBench(preset, opts) {
	return new Promise((resolvePromise) => {
		const remoteCmd = [
			'cd ~/src/vibeos &&',
			`VIBEBOX_RESIZE_LOG=1 node tooling/vibebox-audit-matrix.mjs`,
			`--presets ${preset}`,
			`--resize ${opts.resize}`,
			`--frames ${opts.frames}`,
			`--timeout-ms ${opts.timeoutMs}`,
			opts.checkGamesGroup ? '--check-games-group' : '',
			opts.keepPngs ? '--keep-pngs' : '',
			'--json',
		]
			.filter(Boolean)
			.join(' ');

		const t0 = Date.now();
		let stdout = '';
		let stderr = '';
		const child = spawn('ssh', ['-o', 'BatchMode=yes', 'host-bench', remoteCmd], {
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
		}, opts.timeoutMs + 15_000);
		child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
		child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
		child.on('close', (code) => {
			clearTimeout(timer);
			try {
				const parsed = JSON.parse(stdout.trim());
				if (Array.isArray(parsed.results) && parsed.results[0]) {
					resolvePromise({ ...parsed.results[0], remote: 'host-bench' });
					return;
				}
			} catch {}
			resolvePromise({
				preset,
				status: 'FAIL',
				wallMs: Date.now() - t0,
				frameMs: null,
				hostStallMs: null,
				peakRssMb: null,
				alignedResize: null,
				pngDims: '-',
				blankHeuristic: null,
				resizeActiveSeen: false,
				gamesGroup: null,
				failReasons: [`host-bench exit=${code}: ${(stderr || stdout).trim().slice(0, 120)}`],
				remote: 'host-bench',
			});
		});
	});
}

async function runHostBenchPool(presets, opts) {
	const results = [];
	const queue = [...presets];
	let usedMemMb = 0;

	await new Promise((done) => {
		const active = new Set();
		const pump = () => {
			if (queue.length === 0 && active.size === 0) {
				done();
				return;
			}
			for (let i = 0; i < queue.length; ) {
				const p = queue[i];
				const est = ESTIMATED_RSS_MB[p] || 1536;
				if (active.size === 0 || usedMemMb + est <= HOST_BENCH_MEM_BUDGET_MB) {
					queue.splice(i, 1);
					usedMemMb += est;
					const job = runOneHostBench(p, opts).then((res) => {
						usedMemMb -= est;
						active.delete(job);
						results.push(res);
						pump();
					});
					active.add(job);
				} else {
					i++;
				}
			}
		};
		pump();
	});

	const order = new Map(presets.map((p, idx) => [p, idx]));
	results.sort((a, b) => (order.get(a.preset) ?? 0) - (order.get(b.preset) ?? 0));
	return results;
}

function formatTable(results) {
	const header = [
		'PRESET'.padEnd(10),
		'STATUS'.padEnd(15),
		'WALL(ms)'.padStart(9),
		'FRAME(ms)'.padStart(10),
		'STALL(ms)'.padStart(10),
		'RSS(MB)'.padStart(8),
		'PNG'.padEnd(11),
		'NOTES',
	].join(' ');
	const sep = '-'.repeat(header.length + 24);
	const rows = results.map((r) => {
		const notes = [
			r.fixedRes ? 'fixed-res' : null,
			r.alignedResize ? `aligned=${r.alignedResize}` : null,
			r.resizeMismatch ? `resize-mismatch(${r.pngDims}!=${r.alignedResize})` : null,
			r.resizeActiveSeen ? 'resize-active' : null,
			r.retriedFrames ? `retried=${r.retriedFrames}f` : null,
			r.gamesGroup?.checked ? (r.gamesGroup.ok ? 'grp=ok' : null) : null,
			r.remote ? r.remote : null,
			...r.failReasons,
		]
			.filter(Boolean)
			.join(' | ');
		return [
			r.preset.padEnd(10),
			r.status.padEnd(15),
			String(r.wallMs).padStart(9),
			(r.frameMs === null ? '-' : String(r.frameMs)).padStart(10),
			(r.hostStallMs === null ? '-' : String(r.hostStallMs)).padStart(10),
			(r.peakRssMb === null ? '-' : String(r.peakRssMb)).padStart(8),
			String(r.pngDims).padEnd(11),
			notes,
		].join(' ');
	});
	return [header, sep, ...rows].join('\n');
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		printHelp();
		process.exit(0);
	}

	const presets = opts.presets && opts.presets.length > 0 ? opts.presets : discoverLocalWindowsPresets();
	if (presets.length === 0) {
		throw new Error(`No Windows presets found in ${STATES_DIR}`);
	}

	const binPath = opts.hostBench ? null : resolveVibeboxBin(opts.bin);
	if (!opts.hostBench) {
		verifyCliFlags(binPath);
	}

	let results;
	if (opts.hostBench) {
		results = await runHostBenchPool(presets, opts);
	} else {
		results = [];
		for (const preset of presets) {
			let res = await runOneLocal(binPath, preset, opts);
			// Under heavy host CPU load, 60 paced 16.67 ms frames can finish while a live
			// ChangeDisplaySettings mode switch is still mid-repaint (VRAM cleared to black).
			// Retry once with more frames only when that exact mid-resize transient occurs;
			// real black-screen bugs, crashes, or error logs still fail.
			if (
				res.status === 'FAIL' &&
				res.resizeActiveSeen &&
				res.failReasons.length === 1 &&
				res.failReasons[0] === 'black-screen'
			) {
				const retryFrames = Math.max(opts.frames * 2, 120);
				res = await runOneLocal(binPath, preset, { ...opts, frames: retryFrames });
				res.retriedFrames = retryFrames;
			}
			results.push(res);
		}
	}

	const failed = results.filter((r) => r.status === 'FAIL').length;
	const mismatched = results.filter((r) => r.status === 'RESIZE_MISMATCH').length;
	const passed = results.length - failed - mismatched;
	if (opts.json) {
		console.log(
			JSON.stringify(
				{
					bin: binPath,
					resize: opts.resize,
					frames: opts.frames,
					hostBench: opts.hostBench,
					total: results.length,
					passed,
					resizeMismatch: mismatched,
					failed,
					results,
				},
				null,
				2,
			),
		);
	} else {
		console.log(`vibebox-audit-matrix | bin=${binPath || 'host-bench'} | resize=${opts.resize} | frames=${opts.frames}`);
		console.log(formatTable(results));
		console.log(`Summary: ${passed}/${results.length} passed, ${mismatched} resize-mismatch, ${failed} failed`);
	}

	process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
	console.error(`[vibebox-audit-matrix] ${err.message || err}`);
	process.exit(2);
});
