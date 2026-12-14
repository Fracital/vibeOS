#!/usr/bin/env node
// Captures real emulated Windows desktop PNGs via vibebox (--engine=rust) and
// extracts exact pixel-level ground-truth metrics into /tmp/real-emu-baselines/metrics.json.
// Falls back to verified real-boot reference PNGs when a preset snapshot is not cached locally.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VIBEBOX_BIN = process.env.VIBEBOX_BIN || '/home/dev/.local/bin/vibebox';
const OUT_DIR = process.env.OUT_DIR || '/tmp/real-emu-baselines';
const RUN_TIMEOUT_MS = Number(process.env.VIBEBOX_TIMEOUT_MS || 45000);
const FRAMES = Number(process.env.VIBEBOX_FRAMES || 2);

const TARGET_EDITIONS = [
	'win95',
	'win98',
	'win2k',
	'winxp',
	'tiny7',
	'tiny81',
	'tiny10',
	'tiny11',
];

const FALLBACK_NAME_HINTS = {
	win95: ['vibedos-win95.png', 'win95.png', 'Windows-95-chromium-1x.png'],
	win98: ['vibedos-win98.png', 'win98.png', 'Windows-98-chromium-1x.png'],
	win2k: ['vibedos-win2k.png', 'win2k.png', 'Windows-2000-chromium-1x.png'],
	winxp: ['vibedos-winxp.png', 'winxp.png'],
	tiny7: ['vibedos-tiny7.png', 'tiny7.png', 'win7.png'],
	tiny81: ['vibedos-tiny81.png', 'tiny81.png', 'win81.png'],
	tiny10: ['vibedos-tiny10.png', 'tiny10.png', 'win10.png'],
	tiny11: ['vibedos-tiny11.png', 'tiny11.png', 'win11.png'],
};

function paethPredictor(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function decodePng(filePath) {
	const buf = fs.readFileSync(filePath);
	const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	for (let i = 0; i < 8; i++) {
		if (buf[i] !== sig[i]) {
			throw new Error(`Invalid PNG signature in ${filePath}`);
		}
	}

	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let interlace = 0;
	let palette = null;
	const idatChunks = [];

	let pos = 8;
	while (pos + 12 <= buf.length) {
		const len = buf.readUInt32BE(pos);
		const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
		const dataStart = pos + 8;
		const dataEnd = dataStart + len;
		if (dataEnd > buf.length) break;

		if (type === 'IHDR') {
			width = buf.readUInt32BE(dataStart);
			height = buf.readUInt32BE(dataStart + 4);
			bitDepth = buf[dataStart + 8];
			colorType = buf[dataStart + 9];
			interlace = buf[dataStart + 12];
		} else if (type === 'PLTE') {
			palette = buf.subarray(dataStart, dataEnd);
		} else if (type === 'IDAT') {
			idatChunks.push(buf.subarray(dataStart, dataEnd));
		} else if (type === 'IEND') {
			break;
		}
		pos = dataEnd + 4;
	}

	if (!width || !height) {
		throw new Error(`Missing IHDR in ${filePath}`);
	}
	if (bitDepth !== 8 || interlace !== 0) {
		throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, interlace=${interlace}) in ${filePath}`);
	}

	let bpp;
	if (colorType === 0) bpp = 1;
	else if (colorType === 2) bpp = 3;
	else if (colorType === 3) bpp = 1;
	else if (colorType === 4) bpp = 2;
	else if (colorType === 6) bpp = 4;
	else throw new Error(`Unsupported PNG colorType=${colorType} in ${filePath}`);

	const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
	const stride = width * bpp;
	const raw = new Uint8Array(height * stride);

	for (let y = 0; y < height; y++) {
		const inRow = y * (stride + 1);
		const filter = inflated[inRow];
		const outRow = y * stride;

		for (let i = 0; i < stride; i++) {
			const x = inflated[inRow + 1 + i];
			const a = i >= bpp ? raw[outRow + i - bpp] : 0;
			const b = y > 0 ? raw[outRow - stride + i] : 0;
			const c = y > 0 && i >= bpp ? raw[outRow - stride + i - bpp] : 0;

			let val;
			if (filter === 0) val = x;
			else if (filter === 1) val = (x + a) & 0xff;
			else if (filter === 2) val = (x + b) & 0xff;
			else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
			else throw new Error(`Unknown PNG filter ${filter} at row ${y}`);
			raw[outRow + i] = val;
		}
	}

	const rgba = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const dst = (y * width + x) * 4;
			const src = y * stride + x * bpp;
			if (colorType === 6) {
				rgba[dst] = raw[src];
				rgba[dst + 1] = raw[src + 1];
				rgba[dst + 2] = raw[src + 2];
				rgba[dst + 3] = raw[src + 3];
			} else if (colorType === 2) {
				rgba[dst] = raw[src];
				rgba[dst + 1] = raw[src + 1];
				rgba[dst + 2] = raw[src + 2];
				rgba[dst + 3] = 255;
			} else if (colorType === 3) {
				const idx = raw[src] * 3;
				rgba[dst] = palette ? palette[idx] : 0;
				rgba[dst + 1] = palette ? palette[idx + 1] : 0;
				rgba[dst + 2] = palette ? palette[idx + 2] : 0;
				rgba[dst + 3] = 255;
			} else if (colorType === 0) {
				const v = raw[src];
				rgba[dst] = v;
				rgba[dst + 1] = v;
				rgba[dst + 2] = v;
				rgba[dst + 3] = 255;
			} else if (colorType === 4) {
				const v = raw[src];
				rgba[dst] = v;
				rgba[dst + 1] = v;
				rgba[dst + 2] = v;
				rgba[dst + 3] = raw[src + 1];
			}
		}
	}

	return { width, height, rgba };
}

function rgbToHex(rgb) {
	return (
		'#' +
		rgb
			.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0'))
			.join('')
	);
}

function avgRegionRgb(img, x0, y0, x1, y1) {
	const minX = Math.max(0, Math.min(img.width - 1, Math.floor(x0)));
	const maxX = Math.max(minX + 1, Math.min(img.width, Math.ceil(x1)));
	const minY = Math.max(0, Math.min(img.height - 1, Math.floor(y0)));
	const maxY = Math.max(minY + 1, Math.min(img.height, Math.ceil(y1)));

	let r = 0;
	let g = 0;
	let b = 0;
	let count = 0;
	for (let y = minY; y < maxY; y++) {
		const rowOff = y * img.width * 4;
		for (let x = minX; x < maxX; x++) {
			const off = rowOff + x * 4;
			r += img.rgba[off];
			g += img.rgba[off + 1];
			b += img.rgba[off + 2];
			count++;
		}
	}
	if (count === 0) return [0, 0, 0];
	return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

function medianRegionRgb(img, x0, y0, x1, y1, step = 2) {
	const minX = Math.max(0, Math.min(img.width - 1, Math.floor(x0)));
	const maxX = Math.max(minX + 1, Math.min(img.width, Math.ceil(x1)));
	const minY = Math.max(0, Math.min(img.height - 1, Math.floor(y0)));
	const maxY = Math.max(minY + 1, Math.min(img.height, Math.ceil(y1)));

	const rs = [];
	const gs = [];
	const bs = [];
	for (let y = minY; y < maxY; y += step) {
		const rowOff = y * img.width * 4;
		for (let x = minX; x < maxX; x += step) {
			const off = rowOff + x * 4;
			rs.push(img.rgba[off]);
			gs.push(img.rgba[off + 1]);
			bs.push(img.rgba[off + 2]);
		}
	}
	if (rs.length === 0) return [0, 0, 0];
	rs.sort((a, b) => a - b);
	gs.sort((a, b) => a - b);
	bs.sort((a, b) => a - b);
	const mid = rs.length >> 1;
	return [rs[mid], gs[mid], bs[mid]];
}

function rowStats(img, y, x0, x1) {
	let r = 0;
	let g = 0;
	let b = 0;
	const n = Math.max(1, x1 - x0);
	const rowOff = y * img.width * 4;
	for (let x = x0; x < x1; x++) {
		const off = rowOff + x * 4;
		r += img.rgba[off];
		g += img.rgba[off + 1];
		b += img.rgba[off + 2];
	}
	const mr = r / n;
	const mg = g / n;
	const mb = b / n;

	let varSum = 0;
	for (let x = x0; x < x1; x++) {
		const off = rowOff + x * 4;
		varSum +=
			Math.abs(img.rgba[off] - mr) +
			Math.abs(img.rgba[off + 1] - mg) +
			Math.abs(img.rgba[off + 2] - mb);
	}
	return { mean: [mr, mg, mb], spread: varSum / n };
}

function rowTransitionDiff(img, yAbove, yBelow, x0, x1) {
	const n = Math.max(1, x1 - x0);
	const offA = yAbove * img.width * 4;
	const offB = yBelow * img.width * 4;
	let sum = 0;
	let strongPixels = 0;
	for (let x = x0; x < x1; x++) {
		const a = offA + x * 4;
		const b = offB + x * 4;
		const d =
			Math.abs(img.rgba[a] - img.rgba[b]) +
			Math.abs(img.rgba[a + 1] - img.rgba[b + 1]) +
			Math.abs(img.rgba[a + 2] - img.rgba[b + 2]);
		sum += d;
		if (d >= 18) strongPixels++;
	}
	return { meanDiff: sum / n, strongRatio: strongPixels / n };
}

function detectTaskbarTopY(img) {
	const { width, height } = img;
	const x0 = Math.floor(width * 0.15);
	const x1 = Math.floor(width * 0.80);
	const minY = Math.max(2, height - 76);
	const maxY = Math.max(minY + 1, height - 18);

	// Score candidate horizontal edge rows where the desktop transitions into the taskbar.
	// Using both immediate row jump (y-1 -> y) and neighborhood contrast (y-3 -> y+3)
	// avoids mistaking an inner 1px bevel line for the outer top edge.
	const candidates = [];
	for (let y = minY; y <= maxY; y++) {
		const step1 = rowTransitionDiff(img, y - 1, y, x0, x1);
		const stepWide = rowTransitionDiff(
			img,
			Math.max(0, y - 3),
			Math.min(height - 1, y + 3),
			x0,
			x1
		);
		const thisRow = rowStats(img, y, x0, x1);
		const uniformityBonus = 1 / (1 + thisRow.spread / 30);
		const score =
			(step1.meanDiff * 0.65 + stepWide.meanDiff * 0.35) *
			(0.4 + 0.6 * step1.strongRatio) *
			(0.6 + 0.4 * uniformityBonus);
		candidates.push({
			y,
			score,
			step1Mean: step1.meanDiff,
			step1Ratio: step1.strongRatio,
			stepWideMean: stepWide.meanDiff,
		});
	}

	let best = candidates[0];
	for (const c of candidates) {
		if (c.score > best.score) best = c;
	}

	// When the desktop background and taskbar body share the exact same solid color
	// (e.g. Tiny 10 black desktop + black taskbar), the interior horizontal edge score
	// is near zero. Fall back to finding the top of the bottom-anchored taskbar chrome
	// (such as the far-right Show Desktop separator or tray/Start glyphs).
	if (best.score < 1.0) {
		const bgRef = medianRegionRgb(img, width * 0.15, Math.max(0, minY - 12), width * 0.85, minY, 2);
		for (let y = minY; y <= maxY; y++) {
			let hasChrome = false;
			const rowOff = y * width * 4;
			for (let x = 0; x < width; x++) {
				const off = rowOff + x * 4;
				const d =
					Math.abs(img.rgba[off] - bgRef[0]) +
					Math.abs(img.rgba[off + 1] - bgRef[1]) +
					Math.abs(img.rgba[off + 2] - bgRef[2]);
				if (d > 15) {
					hasChrome = true;
					break;
				}
			}
			if (hasChrome) {
				// Confirm chrome continues down toward the bottom edge.
				let activeRows = 0;
				for (let yy = y; yy < height; yy++) {
					const rOff = yy * width * 4;
					for (let x = 0; x < width; x++) {
						const off = rOff + x * 4;
						const d =
							Math.abs(img.rgba[off] - bgRef[0]) +
							Math.abs(img.rgba[off + 1] - bgRef[1]) +
							Math.abs(img.rgba[off + 2] - bgRef[2]);
						if (d > 15) {
							activeRows++;
							break;
						}
					}
				}
				if (activeRows >= Math.floor((height - y) * 0.8)) {
					return y;
				}
			}
		}
	}

	// If a classic 3D bevel has a crisp outer edge 1-2px above the strongest inner highlight,
	// step up to the topmost row in that immediate 2px band that already shows a clear edge.
	let yTop = best.y;
	for (let dy = 1; dy <= 2; dy++) {
		const prev = candidates.find((c) => c.y === best.y - dy);
		if (prev && prev.step1Mean >= Math.max(20, best.step1Mean * 0.35) && prev.step1Ratio >= 0.5) {
			yTop = prev.y;
		}
	}

	return yTop;
}

function measureDesktopMetrics(edition, pngPath) {
	const img = decodePng(pngPath);
	const { width, height } = img;

	const taskbarTopY = detectTaskbarTopY(img);
	const taskbarHeightPx = height - taskbarTopY;

	const bodyY0 = Math.min(height - 2, taskbarTopY + 3);
	const bodyY1 = Math.max(bodyY0 + 1, height - 1);

	// Top border row of the taskbar sampled across clear horizontal span.
	const taskbarTopBorderRgb = avgRegionRgb(
		img,
		width * 0.15,
		taskbarTopY,
		width * 0.80,
		taskbarTopY + 1
	);

	// Taskbar surface average: avoid centered icons on Win11 by sampling clear left/right spans.
	let taskbarAvgRgb;
	if (edition === 'tiny11') {
		taskbarAvgRgb = avgRegionRgb(img, width * 0.04, bodyY0, width * 0.28, bodyY1);
	} else {
		taskbarAvgRgb = avgRegionRgb(img, width * 0.25, bodyY0, width * 0.72, bodyY1);
	}

	// Start button region: Win11 centers its taskbar icons; earlier editions place Start at bottom-left.
	let startRegion;
	if (edition === 'tiny11') {
		// Find the leftmost icon cluster near the center of the Win11 taskbar,
		// falling back to the centered Start button slot.
		const bg = taskbarAvgRgb;
		const scanX0 = Math.floor(width * 0.25);
		const scanX1 = Math.floor(width * 0.55);
		let firstIconX = -1;
		for (let x = scanX0; x < scanX1; x++) {
			let diffPixels = 0;
			for (let y = bodyY0; y < bodyY1; y++) {
				const off = (y * width + x) * 4;
				const d =
					Math.abs(img.rgba[off] - bg[0]) +
					Math.abs(img.rgba[off + 1] - bg[1]) +
					Math.abs(img.rgba[off + 2] - bg[2]);
				if (d > 35) diffPixels++;
			}
			if (diffPixels >= Math.max(4, Math.floor((bodyY1 - bodyY0) * 0.2))) {
				firstIconX = x;
				break;
			}
		}
		const sx0 = firstIconX > 0 ? Math.max(0, firstIconX - 4) : Math.floor(width * 0.44);
		const sx1 = Math.min(width, sx0 + Math.max(28, Math.round(taskbarHeightPx * 0.75)));
		startRegion = { x0: sx0, y0: taskbarTopY + 2, x1: sx1, y1: height - 2 };
	} else if (edition === 'winxp') {
		startRegion = { x0: 2, y0: taskbarTopY + 2, x1: Math.min(96, Math.round(width * 0.1)), y1: height - 2 };
	} else if (edition === 'win95' || edition === 'win98' || edition === 'win2k') {
		startRegion = { x0: 2, y0: taskbarTopY + 2, x1: Math.min(58, Math.round(width * 0.08)), y1: height - 2 };
	} else {
		startRegion = { x0: 2, y0: taskbarTopY + 2, x1: Math.min(48, Math.round(width * 0.06)), y1: height - 2 };
	}
	const startButtonAvgRgb = avgRegionRgb(
		img,
		startRegion.x0,
		startRegion.y0,
		startRegion.x1,
		startRegion.y1
	);

	// Median center/clear desktop background color above the taskbar.
	const desktopBgRgb = medianRegionRgb(
		img,
		width * 0.25,
		height * 0.15,
		width * 0.75,
		Math.max(height * 0.2 + 10, taskbarTopY - height * 0.12),
		2
	);

	// System tray area at the bottom-right of the taskbar.
	const trayWidth = Math.min(120, Math.max(64, Math.round(width * 0.12)));
	const trayAreaAvgRgb = avgRegionRgb(
		img,
		width - trayWidth,
		bodyY0,
		width - 4,
		bodyY1
	);

	return {
		width,
		height,
		taskbarHeightPx,
		taskbarAvgRgb,
		taskbarAvgHex: rgbToHex(taskbarAvgRgb),
		taskbarTopBorderRgb,
		taskbarTopBorderHex: rgbToHex(taskbarTopBorderRgb),
		startButtonAvgRgb,
		startButtonAvgHex: rgbToHex(startButtonAvgRgb),
		desktopBgRgb,
		desktopBgHex: rgbToHex(desktopBgRgb),
		trayAreaAvgRgb,
		trayAreaAvgHex: rgbToHex(trayAreaAvgRgb),
	};
}

function listVibeboxPresets() {
	const raw = execFileSync(VIBEBOX_BIN, ['list'], {
		cwd: ROOT,
		encoding: 'utf8',
		timeout: 15000,
	});
	const presets = new Map();
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('preset')) continue;
		const cols = trimmed.split(/\s{2,}/);
		if (cols.length < 3) continue;
		const name = cols[0].trim();
		const system = cols[1].trim();
		const state = cols[2].trim();
		const disk = cols[3] ? cols[3].trim() : '';
		const cached = state.toLowerCase() !== 'remote';
		presets.set(name, { name, system, state, disk, cached });
	}
	return presets;
}

function findFallbackPng(edition) {
	const hints = FALLBACK_NAME_HINTS[edition] || [`vibedos-${edition}.png`, `${edition}.png`];

	// 1. Verified vibeDOS real-boot previews in public/vibedos-previews/
	for (const name of hints) {
		const candidate = path.join(ROOT, 'public', 'vibedos-previews', name);
		if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) {
			return candidate;
		}
	}

	// 2. Verified reference PNGs in .parity/
	const parityDirs = [
		path.join(ROOT, '.parity'),
		path.join(ROOT, '.parity', 'release-merged', 'w95'),
		path.join(ROOT, '.parity', 'composition-9', 'w95'),
	];
	for (const dir of parityDirs) {
		for (const name of hints) {
			const candidate = path.join(dir, name);
			if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) {
				return candidate;
			}
		}
	}

	// 3. Optional artifact directory override or local brain scratch references
	const artifactDirs = [];
	if (process.env.ARTIFACT_DIR) artifactDirs.push(process.env.ARTIFACT_DIR);
	const brainRoot = '/home/dev/.gemini/antigravity/brain';
	if (fs.existsSync(brainRoot)) {
		try {
			for (const entry of fs.readdirSync(brainRoot)) {
				const scratchDir = path.join(brainRoot, entry, 'scratch');
				if (fs.existsSync(scratchDir)) artifactDirs.push(scratchDir);
			}
		} catch {
			// Ignore unreadable directories.
		}
	}
	for (const dir of artifactDirs) {
		for (const name of hints) {
			const candidate = path.join(dir, name);
			if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) {
				return candidate;
			}
		}
	}

	return null;
}

function captureEdition(edition, presetInfo) {
	const outPng = path.join(OUT_DIR, `${edition}.png`);
	if (fs.existsSync(outPng)) fs.unlinkSync(outPng);

	if (presetInfo && presetInfo.cached) {
		try {
			const t0 = Date.now();
			execFileSync(
				VIBEBOX_BIN,
				['run', '--engine=rust', edition, '--frames', String(FRAMES), '--png', outPng],
				{
					cwd: ROOT,
					timeout: RUN_TIMEOUT_MS,
					stdio: ['ignore', 'pipe', 'pipe'],
				}
			);
			const elapsedMs = Date.now() - t0;
			if (fs.existsSync(outPng) && fs.statSync(outPng).size > 0) {
				return {
					source: 'vibebox-rust',
					sourcePath: outPng,
					captureMs: elapsedMs,
					presetState: presetInfo.state,
				};
			}
		} catch (err) {
			const reason = err && err.killed ? `timeout (${RUN_TIMEOUT_MS}ms)` : (err.message || String(err)).split('\n')[0];
			process.stderr.write(`[warn] vibebox run ${edition} failed (${reason}); checking fallback references\n`);
		}
	}

	const fallback = findFallbackPng(edition);
	if (fallback) {
		fs.copyFileSync(fallback, outPng);
		return {
			source: 'fallback-reference',
			sourcePath: fallback,
			captureMs: null,
			presetState: presetInfo ? presetInfo.state : 'unlisted',
		};
	}

	return {
		source: 'missing',
		sourcePath: null,
		captureMs: null,
		presetState: presetInfo ? presetInfo.state : 'unlisted',
	};
}

function pad(str, len) {
	const s = String(str);
	return s.length >= len ? s : s + ' '.repeat(len - s.length);
}

function main() {
	fs.mkdirSync(OUT_DIR, { recursive: true });
	const presets = listVibeboxPresets();

	const results = {
		generatedAt: new Date().toISOString(),
		vibeboxBin: VIBEBOX_BIN,
		outDir: OUT_DIR,
		editions: {},
	};

	const rows = [];
	for (const edition of TARGET_EDITIONS) {
		const presetInfo = presets.get(edition) || null;
		const capture = captureEdition(edition, presetInfo);
		const outPng = path.join(OUT_DIR, `${edition}.png`);

		if (capture.source === 'missing') {
			results.editions[edition] = {
				edition,
				system: presetInfo ? presetInfo.system : edition,
				...capture,
				metrics: null,
			};
			rows.push({
				edition,
				source: 'missing',
				size: 'n/a',
				tbH: 'n/a',
				tbHex: 'n/a',
				borderHex: 'n/a',
				startHex: 'n/a',
				bgHex: 'n/a',
				trayHex: 'n/a',
			});
			continue;
		}

		const metrics = measureDesktopMetrics(edition, outPng);
		results.editions[edition] = {
			edition,
			system: presetInfo ? presetInfo.system : edition,
			pngPath: outPng,
			...capture,
			...metrics,
		};

		rows.push({
			edition,
			source: capture.source === 'vibebox-rust' ? 'rust' : 'fallback',
			size: `${metrics.width}x${metrics.height}`,
			tbH: `${metrics.taskbarHeightPx}px`,
			tbHex: metrics.taskbarAvgHex,
			borderHex: metrics.taskbarTopBorderHex,
			startHex: metrics.startButtonAvgHex,
			bgHex: metrics.desktopBgHex,
			trayHex: metrics.trayAreaAvgHex,
		});
	}

	const metricsPath = path.join(OUT_DIR, 'metrics.json');
	fs.writeFileSync(metricsPath, JSON.stringify(results, null, 2) + '\n', 'utf8');

	const header = [
		pad('edition', 8),
		pad('source', 10),
		pad('size', 11),
		pad('tbH', 6),
		pad('tbAvg', 9),
		pad('tbTop', 9),
		pad('start', 9),
		pad('deskBg', 9),
		pad('tray', 9),
	].join(' ');
	console.log(header);
	console.log('-'.repeat(header.length));
	for (const r of rows) {
		console.log(
			[
				pad(r.edition, 8),
				pad(r.source, 10),
				pad(r.size, 11),
				pad(r.tbH, 6),
				pad(r.tbHex, 9),
				pad(r.borderHex, 9),
				pad(r.startHex, 9),
				pad(r.bgHex, 9),
				pad(r.trayHex, 9),
			].join(' ')
		);
	}
	console.log(`\nWrote ${metricsPath}`);
}

main();
