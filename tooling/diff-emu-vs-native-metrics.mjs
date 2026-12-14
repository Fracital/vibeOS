#!/usr/bin/env node
// Compare real emulated Windows baselines against live `vibebox run --engine=native`
// captures across every target edition (win2k, winxp, tiny7, tiny81, tiny10, tiny11).
//
// Outputs:
//   /tmp/emu-vs-native-parity/<edition>-native.png
//   /tmp/emu-vs-native-parity/report.json
//
// Usage:
//   node tooling/diff-emu-vs-native-metrics.mjs
//     [--editions=win2k,winxp,tiny7,tiny81,tiny10,tiny11]
//     [--baselines=/tmp/real-emu-baselines]
//     [--out=/tmp/emu-vs-native-parity]
//     [--frames=2]
//     [--vibebox=vibebox]
//     [--skip-capture]

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');

const DEFAULT_EDITIONS = ['win2k', 'winxp', 'tiny7', 'tiny81', 'tiny10', 'tiny11'];

const EDITION_SPECS = {
	win2k: {
		label: 'Windows 2000',
		aliases: ['win2k', 'w2k', 'windows2000'],
		taskbarHeight: 28,
		startButton: (w, h, tbH) => ({ x: 0, y: h - tbH, w: Math.min(w, 68), h: tbH }),
	},
	winxp: {
		label: 'Windows XP',
		aliases: ['winxp', 'xp', 'windowsxp'],
		taskbarHeight: 30,
		startButton: (w, h, tbH) => ({ x: 0, y: h - tbH, w: Math.min(w, 106), h: tbH }),
	},
	tiny7: {
		label: 'Windows 7 (Tiny 7)',
		aliases: ['tiny7', 'win7', 'windows7'],
		taskbarHeight: 36,
		startButton: (w, h, tbH) => {
			const top = Math.max(0, h - tbH - 6);
			return { x: 0, y: top, w: Math.min(w, 58), h: h - top };
		},
	},
	tiny81: {
		label: 'Windows 8.1 (Tiny 8.1)',
		aliases: ['tiny81', 'win81', 'windows81'],
		taskbarHeight: 40,
		startButton: (w, h, tbH) => ({ x: 0, y: h - tbH, w: Math.min(w, 56), h: tbH }),
	},
	tiny10: {
		label: 'Windows 10 (Tiny 10)',
		aliases: ['tiny10', 'win10', 'windows10'],
		taskbarHeight: 40,
		startButton: (w, h, tbH) => ({ x: 0, y: h - tbH, w: Math.min(w, 56), h: tbH }),
	},
	tiny11: {
		label: 'Windows 11 (Tiny 11)',
		aliases: ['tiny11', 'win11', 'windows11'],
		taskbarHeight: 48,
		// Windows 11 centers the taskbar icons; cover the centered Start button band.
		startButton: (w, h, tbH) => {
			const sx = Math.round(w * 0.34);
			const sw = Math.round(w * 0.18);
			return { x: sx, y: h - tbH, w: Math.min(w - sx, sw), h: tbH };
		},
	},
};

function parseArgs(argv) {
	const get = (name, fallback) => {
		const prefix = `--${name}=`;
		const hit = argv.find((a) => a.startsWith(prefix));
		return hit ? hit.slice(prefix.length) : fallback;
	};
	const has = (name) => argv.includes(`--${name}`);
	const expandHome = (p) => (p ? resolve(p.replace(/^~/, homedir())) : p);
	const editionsArg = get('editions', '');
	const editions = editionsArg
		? editionsArg.split(',').map((s) => s.trim()).filter(Boolean)
		: DEFAULT_EDITIONS;
	return {
		editions,
		baselinesDir: get('baselines', '') ? expandHome(get('baselines', '')) : null,
		outDir: expandHome(get('out', '/tmp/emu-vs-native-parity')),
		frames: Math.max(1, Number(get('frames', '2')) || 2),
		vibebox: get('vibebox', ''),
		skipCapture: has('skip-capture'),
	};
}

function resolveVibeboxBin(explicit) {
	if (explicit) return explicit;
	const localBin = join(homedir(), '.local', 'bin', 'vibebox');
	if (existsSync(localBin)) return localBin;
	return 'vibebox';
}

// Self-contained PNG decoder supporting 8-bit grayscale (0), RGB (2), indexed (3),
// gray+alpha (4), and RGBA (6). Always outputs an RGBA Uint8Array.
function decodePng(buffer) {
	if (
		buffer.length < 24 ||
		buffer[0] !== 0x89 ||
		buffer[1] !== 0x50 ||
		buffer[2] !== 0x4e ||
		buffer[3] !== 0x47
	) {
		throw new Error('Invalid PNG signature');
	}
	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let palette = null;
	let trns = null;
	const idatChunks = [];

	while (offset + 8 <= buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const data = buffer.subarray(offset + 8, offset + 8 + length);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			if (bitDepth !== 8) {
				throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
			}
			if (data[12] !== 0) {
				throw new Error(`Unsupported interlaced PNG (interlace=${data[12]})`);
			}
		} else if (type === 'PLTE') {
			palette = data;
		} else if (type === 'tRNS') {
			trns = data;
		} else if (type === 'IDAT') {
			idatChunks.push(data);
		} else if (type === 'IEND') {
			break;
		}
		offset += 12 + length;
	}

	let bpp = 0;
	if (colorType === 0) bpp = 1;
	else if (colorType === 2) bpp = 3;
	else if (colorType === 3) bpp = 1;
	else if (colorType === 4) bpp = 2;
	else if (colorType === 6) bpp = 4;
	else throw new Error(`Unsupported PNG color type: ${colorType}`);

	const raw = inflateSync(Buffer.concat(idatChunks));
	const stride = width * bpp;
	const out = new Uint8Array(width * height * 4);
	const prev = new Uint8Array(stride);
	const line = new Uint8Array(stride);

	for (let y = 0; y < height; y++) {
		const rowStart = y * (stride + 1);
		const filter = raw[rowStart];
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? line[x - bpp] : 0;
			const b = prev[x];
			const c = x >= bpp ? prev[x - bpp] : 0;
			let val = raw[rowStart + 1 + x];
			if (filter === 1) val += a;
			else if (filter === 2) val += b;
			else if (filter === 3) val += (a + b) >> 1;
			else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				val += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			line[x] = val & 0xff;
		}

		for (let x = 0; x < width; x++) {
			const dst = (y * width + x) * 4;
			if (colorType === 6) {
				const s = x * 4;
				out[dst] = line[s];
				out[dst + 1] = line[s + 1];
				out[dst + 2] = line[s + 2];
				out[dst + 3] = line[s + 3];
			} else if (colorType === 2) {
				const s = x * 3;
				out[dst] = line[s];
				out[dst + 1] = line[s + 1];
				out[dst + 2] = line[s + 2];
				out[dst + 3] = 255;
			} else if (colorType === 0) {
				const g = line[x];
				out[dst] = g;
				out[dst + 1] = g;
				out[dst + 2] = g;
				out[dst + 3] = 255;
			} else if (colorType === 4) {
				const s = x * 2;
				const g = line[s];
				out[dst] = g;
				out[dst + 1] = g;
				out[dst + 2] = g;
				out[dst + 3] = line[s + 1];
			} else if (colorType === 3) {
				const idx = line[x];
				out[dst] = palette ? palette[idx * 3] : 0;
				out[dst + 1] = palette ? palette[idx * 3 + 1] : 0;
				out[dst + 2] = palette ? palette[idx * 3 + 2] : 0;
				out[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
			}
		}
		prev.set(line);
	}

	return { width, height, data: out };
}

// Bilinear resize for RGBA images when native and baseline resolutions differ.
function resizeBilinear(img, dstW, dstH) {
	if (img.width === dstW && img.height === dstH) return img;
	const out = new Uint8Array(dstW * dstH * 4);
	const scaleX = img.width / dstW;
	const scaleY = img.height / dstH;
	const src = img.data;
	const srcW = img.width;
	const srcH = img.height;

	for (let y = 0; y < dstH; y++) {
		const fy = (y + 0.5) * scaleY - 0.5;
		const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
		const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
		const wy = Math.max(0, Math.min(1, fy - y0));
		const wy0 = 1 - wy;

		for (let x = 0; x < dstW; x++) {
			const fx = (x + 0.5) * scaleX - 0.5;
			const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
			const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
			const wx = Math.max(0, Math.min(1, fx - x0));
			const wx0 = 1 - wx;

			const i00 = (y0 * srcW + x0) * 4;
			const i10 = (y0 * srcW + x1) * 4;
			const i01 = (y1 * srcW + x0) * 4;
			const i11 = (y1 * srcW + x1) * 4;
			const dst = (y * dstW + x) * 4;

			for (let c = 0; c < 4; c++) {
				const top = src[i00 + c] * wx0 + src[i10 + c] * wx;
				const bot = src[i01 + c] * wx0 + src[i11 + c] * wx;
				out[dst + c] = Math.round(top * wy0 + bot * wy);
			}
		}
	}
	return { width: dstW, height: dstH, data: out };
}

function rgbToHex(r, g, b) {
	const hex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
	return `#${hex(r)}${hex(g)}${hex(b)}`;
}

// Convert sRGB [0..255] to CIE Lab (D65) for Delta E (CIE76).
function rgbToLab(r, g, b) {
	const lin = (v) => {
		const s = v / 255;
		return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
	};
	const rl = lin(r);
	const gl = lin(g);
	const bl = lin(b);

	const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
	const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.0;
	const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;

	const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
	const fx = f(x);
	const fy = f(y);
	const fz = f(z);
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function deltaE76(rgb1, rgb2) {
	const [l1, a1, b1] = rgbToLab(rgb1[0], rgb1[1], rgb1[2]);
	const [l2, a2, b2] = rgbToLab(rgb2[0], rgb2[1], rgb2[2]);
	const dl = l1 - l2;
	const da = a1 - a2;
	const db = b1 - b2;
	return Math.sqrt(dl * dl + da * da + db * db);
}

function clampRect(rect, width, height) {
	const x = Math.max(0, Math.min(width - 1, Math.floor(rect.x)));
	const y = Math.max(0, Math.min(height - 1, Math.floor(rect.y)));
	const w = Math.max(1, Math.min(width - x, Math.floor(rect.w)));
	const h = Math.max(1, Math.min(height - y, Math.floor(rect.h)));
	return { x, y, w, h };
}

// Compute SSIM (%), MAE (%), mean RGB delta, and CIE76 Delta E over a rectangular region.
function computeRegionMetrics(base, nat, rawRect) {
	const rect = clampRect(rawRect, base.width, base.height);
	const { x: rx, y: ry, w: rw, h: rh } = rect;
	const strideW = base.width;
	const a = base.data;
	const b = nat.data;

	const n = rw * rh;
	let sumAbs = 0;
	let sumSq = 0;
	let diffOver16 = 0;
	let rA = 0;
	let gA = 0;
	let bA = 0;
	let rB = 0;
	let gB = 0;
	let bB = 0;

	// Precompute Rec. 601 luma plane for windowed SSIM.
	const lumA = new Float64Array(n);
	const lumB = new Float64Array(n);

	for (let dy = 0; dy < rh; dy++) {
		const rowOffset = (ry + dy) * strideW + rx;
		const localRow = dy * rw;
		for (let dx = 0; dx < rw; dx++) {
			const idx = (rowOffset + dx) * 4;
			const ar = a[idx];
			const ag = a[idx + 1];
			const ab = a[idx + 2];
			const br = b[idx];
			const bg = b[idx + 1];
			const bb = b[idx + 2];

			const dr = Math.abs(ar - br);
			const dg = Math.abs(ag - bg);
			const db = Math.abs(ab - bb);
			sumAbs += dr + dg + db;
			sumSq += dr * dr + dg * dg + db * db;
			if (Math.max(dr, dg, db) > 16) diffOver16++;

			rA += ar;
			gA += ag;
			bA += ab;
			rB += br;
			gB += bg;
			bB += bb;

			lumA[localRow + dx] = 0.299 * ar + 0.587 * ag + 0.114 * ab;
			lumB[localRow + dx] = 0.299 * br + 0.587 * bg + 0.114 * bb;
		}
	}

	// Windowed SSIM using 8x8 blocks (Wang et al. 2004 constants for 8-bit luma).
	const C1 = 6.5025;
	const C2 = 58.5225;
	const win = 8;
	let ssimSum = 0;
	let winCount = 0;

	const stepY = rh < win ? rh : win;
	const stepX = rw < win ? rw : win;
	for (let wy = 0; wy < rh; wy += stepY) {
		const bh = Math.min(stepY, rh - wy);
		if (bh < 2 && rh >= 2) continue;
		for (let wx = 0; wx < rw; wx += stepX) {
			const bw = Math.min(stepX, rw - wx);
			if (bw < 2 && rw >= 2) continue;
			const count = bw * bh;
			let meanA = 0;
			let meanB = 0;
			for (let iy = 0; iy < bh; iy++) {
				const off = (wy + iy) * rw + wx;
				for (let ix = 0; ix < bw; ix++) {
					meanA += lumA[off + ix];
					meanB += lumB[off + ix];
				}
			}
			meanA /= count;
			meanB /= count;

			let varA = 0;
			let varB = 0;
			let cov = 0;
			for (let iy = 0; iy < bh; iy++) {
				const off = (wy + iy) * rw + wx;
				for (let ix = 0; ix < bw; ix++) {
					const da = lumA[off + ix] - meanA;
					const db = lumB[off + ix] - meanB;
					varA += da * da;
					varB += db * db;
					cov += da * db;
				}
			}
			const denom = count > 1 ? count - 1 : 1;
			varA /= denom;
			varB /= denom;
			cov /= denom;

			const num = (2 * meanA * meanB + C1) * (2 * cov + C2);
			const den = (meanA * meanA + meanB * meanB + C1) * (varA + varB + C2);
			ssimSum += den > 0 ? num / den : 1;
			winCount++;
		}
	}

	const ssim = winCount > 0 ? ssimSum / winCount : 1;
	const maeRaw = sumAbs / (n * 3);
	const maePct = (maeRaw / 255) * 100;
	const rmse = Math.sqrt(sumSq / (n * 3));
	const meanRgbA = [rA / n, gA / n, bA / n];
	const meanRgbB = [rB / n, gB / n, bB / n];
	const rgbDist = Math.sqrt(
		Math.pow(meanRgbA[0] - meanRgbB[0], 2) +
			Math.pow(meanRgbA[1] - meanRgbB[1], 2) +
			Math.pow(meanRgbA[2] - meanRgbB[2], 2)
	);
	const colorDeltaE = deltaE76(meanRgbA, meanRgbB);

	return {
		rect,
		pixelCount: n,
		ssimPct: Number((ssim * 100).toFixed(2)),
		maePct: Number(maePct.toFixed(2)),
		maeRaw: Number(maeRaw.toFixed(2)),
		rmse: Number(rmse.toFixed(2)),
		diffOver16Pct: Number(((diffOver16 / n) * 100).toFixed(2)),
		deltaE: Number(colorDeltaE.toFixed(2)),
		rgbDelta: Number(rgbDist.toFixed(2)),
		baselineMeanRgb: meanRgbA.map((v) => Math.round(v)),
		nativeMeanRgb: meanRgbB.map((v) => Math.round(v)),
		baselineMeanHex: rgbToHex(meanRgbA[0], meanRgbA[1], meanRgbA[2]),
		nativeMeanHex: rgbToHex(meanRgbB[0], meanRgbB[1], meanRgbB[2]),
	};
}

function buildNamedRegions(edition, width, height) {
	const spec = EDITION_SPECS[edition] || EDITION_SPECS.winxp;
	const tbH = Math.min(height, spec.taskbarHeight);
	const startRect = clampRect(spec.startButton(width, height, tbH), width, height);
	const trayW = Math.min(width, Math.max(120, Math.round(width * 0.16)));
	const trayRect = clampRect(
		{ x: width - trayW, y: height - tbH, w: trayW, h: tbH },
		width,
		height
	);
	const desktopH = Math.max(1, height - tbH);
	const iconsW = Math.min(width, Math.round(width * 0.22));
	const iconsH = Math.min(desktopH, Math.round(desktopH * 0.72));
	const taskbarMidX = edition === 'tiny11' ? 0 : startRect.x + startRect.w;
	const taskbarMidW =
		edition === 'tiny11'
			? Math.max(1, startRect.x)
			: Math.max(1, trayRect.x - taskbarMidX);

	return {
		taskbar_strip: { x: 0, y: height - tbH, w: width, h: tbH },
		start_button: startRect,
		desktop_icons_top_left: { x: 0, y: 0, w: iconsW, h: iconsH },
		system_tray: trayRect,
		taskbar_middle: { x: taskbarMidX, y: height - tbH, w: taskbarMidW, h: tbH },
		desktop_wallpaper_center: {
			x: iconsW,
			y: Math.round(desktopH * 0.15),
			w: Math.max(1, width - iconsW - Math.round(width * 0.1)),
			h: Math.max(1, Math.round(desktopH * 0.7)),
		},
		desktop_top_right: {
			x: Math.round(width * 0.7),
			y: 0,
			w: Math.max(1, width - Math.round(width * 0.7)),
			h: Math.max(1, Math.round(desktopH * 0.35)),
		},
		desktop_bottom_left_above_taskbar: {
			x: 0,
			y: iconsH,
			w: iconsW,
			h: Math.max(1, desktopH - iconsH),
		},
	};
}

function classifyTileZone(rect, width, height, tbH) {
	const cy = rect.y + rect.h / 2;
	const cx = rect.x + rect.w / 2;
	if (cy >= height - tbH - 4) {
		if (cx < width * 0.18) return 'taskbar_left_start';
		if (cx > width * 0.82) return 'taskbar_right_tray';
		return 'taskbar_center';
	}
	if (cx < width * 0.25 && cy < (height - tbH) * 0.75) return 'desktop_icons_top_left';
	if (cy < (height - tbH) * 0.33) return 'desktop_upper';
	if (cy > (height - tbH) * 0.67) return 'desktop_lower';
	return 'desktop_center';
}

function computeWorstGridTiles(base, nat, edition, cols = 8, rows = 6) {
	const spec = EDITION_SPECS[edition] || EDITION_SPECS.winxp;
	const tbH = Math.min(base.height, spec.taskbarHeight);
	const tileW = Math.floor(base.width / cols);
	const tileH = Math.floor(base.height / rows);
	const tiles = [];

	for (let r = 0; r < rows; r++) {
		const y = r * tileH;
		const h = r === rows - 1 ? base.height - y : tileH;
		for (let c = 0; c < cols; c++) {
			const x = c * tileW;
			const w = c === cols - 1 ? base.width - x : tileW;
			const m = computeRegionMetrics(base, nat, { x, y, w, h });
			tiles.push({
				tile: `r${r}c${c}`,
				zone: classifyTileZone(m.rect, base.width, base.height, tbH),
				...m,
			});
		}
	}

	tiles.sort((a, b) => b.maePct - a.maePct || a.ssimPct - b.ssimPct);
	return tiles;
}

function findBaselinePng(edition, customBaselinesDir) {
	const spec = EDITION_SPECS[edition] || { aliases: [edition] };
	const names = Array.from(new Set([edition, ...(spec.aliases || [])]));
	const candidates = [];

	if (customBaselinesDir) {
		for (const n of names) candidates.push(join(customBaselinesDir, `${n}.png`));
	}
	for (const n of names) candidates.push(`/tmp/real-emu-baselines/${n}.png`);
	for (const n of names) candidates.push(`/tmp/real-boot/${n}.png`);
	for (const n of names) candidates.push(`/tmp/ref-real-${n}.png`);
	for (const n of names) candidates.push(`/tmp/real-ref-${n}.png`);
	for (const n of names) candidates.push(`/tmp/check-${n}.png`);
	for (const n of names) candidates.push(`/tmp/before-${n}.png`);
	for (const n of names) {
		candidates.push(join(REPO_ROOT, '.parity', 'real-emu-baselines', `${n}.png`));
		candidates.push(join(REPO_ROOT, '.parity', 'real-boot', `${n}.png`));
		candidates.push(join(REPO_ROOT, '.parity', `${n}-real.png`));
		candidates.push(join(REPO_ROOT, '.parity', `${n}.png`));
	}

	for (const p of candidates) {
		if (existsSync(p)) return p;
	}
	return null;
}

function captureNative(vibeboxBin, edition, frames, outPng) {
	const args = ['run', '--engine=native', edition, '--frames', String(frames), '--png', outPng];
	const t0 = performance.now();
	const res = spawnSync(vibeboxBin, args, {
		cwd: REPO_ROOT,
		encoding: 'utf8',
		timeout: 120000,
	});
	const wallMs = Number((performance.now() - t0).toFixed(1));
	const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
	if (res.status !== 0 || !existsSync(outPng)) {
		throw new Error(
			`vibebox native capture failed for ${edition} (status=${res.status}): ${combined.slice(0, 400)}`
		);
	}
	return { wallMs, command: `${vibeboxBin} ${args.join(' ')}` };
}

function pad(str, len, alignRight = false) {
	const s = String(str);
	return alignRight ? s.padStart(len) : s.padEnd(len);
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	const vibeboxBin = resolveVibeboxBin(opts.vibebox);
	mkdirSync(opts.outDir, { recursive: true });

	const editionsReport = [];
	const failures = [];

	console.log('=== Real Emulated Baseline vs Native Engine Parity Metrics ===');
	console.log(`Output directory: ${opts.outDir}`);
	console.log(`Vibebox binary:   ${vibeboxBin}`);
	console.log('');

	for (const edition of opts.editions) {
		const spec = EDITION_SPECS[edition] || { label: edition, taskbarHeight: 36 };
		const nativePngPath = join(opts.outDir, `${edition}-native.png`);
		let captureMeta = { wallMs: 0, command: 'skipped' };

		try {
			if (!opts.skipCapture || !existsSync(nativePngPath)) {
				captureMeta = captureNative(vibeboxBin, edition, opts.frames, nativePngPath);
			}
		} catch (err) {
			failures.push({ edition, stage: 'capture', error: String(err.message || err) });
			console.error(`[FAIL] ${edition}: ${err.message || err}`);
			continue;
		}

		const baselinePath = findBaselinePng(edition, opts.baselinesDir);
		if (!baselinePath) {
			failures.push({ edition, stage: 'baseline', error: 'No real emulated baseline PNG found' });
			console.error(`[FAIL] ${edition}: no real emulated baseline PNG found`);
			continue;
		}

		const baseImg = decodePng(readFileSync(baselinePath));
		const nativeImgRaw = decodePng(readFileSync(nativePngPath));
		const resampled =
			baseImg.width !== nativeImgRaw.width || baseImg.height !== nativeImgRaw.height;
		const nativeAligned = resampled
			? resizeBilinear(nativeImgRaw, baseImg.width, baseImg.height)
			: nativeImgRaw;

		const fullFrame = computeRegionMetrics(baseImg, nativeAligned, {
			x: 0,
			y: 0,
			w: baseImg.width,
			h: baseImg.height,
		});

		const namedRects = buildNamedRegions(edition, baseImg.width, baseImg.height);
		const regions = {};
		const namedRanked = [];
		for (const [name, rect] of Object.entries(namedRects)) {
			const m = computeRegionMetrics(baseImg, nativeAligned, rect);
			regions[name] = m;
			namedRanked.push({ region: name, ...m });
		}
		namedRanked.sort((a, b) => b.maePct - a.maePct || a.ssimPct - b.ssimPct);

		const worstGridTiles = computeWorstGridTiles(baseImg, nativeAligned, edition, 8, 6).slice(0, 10);

		const entry = {
			edition,
			label: spec.label,
			baselinePath,
			nativePath: nativePngPath,
			captureMs: captureMeta.wallMs,
			baselineResolution: [baseImg.width, baseImg.height],
			nativeResolution: [nativeImgRaw.width, nativeImgRaw.height],
			comparedResolution: [baseImg.width, baseImg.height],
			resampledNativeToBaseline: resampled,
			fullFrame: {
				ssimPct: fullFrame.ssimPct,
				maePct: fullFrame.maePct,
				maeRaw: fullFrame.maeRaw,
				rmse: fullFrame.rmse,
				diffOver16Pct: fullFrame.diffOver16Pct,
				deltaE: fullFrame.deltaE,
				baselineMeanHex: fullFrame.baselineMeanHex,
				nativeMeanHex: fullFrame.nativeMeanHex,
			},
			taskbarStrip: regions.taskbar_strip,
			startButton: regions.start_button,
			desktopIconsTopLeft: regions.desktop_icons_top_left,
			systemTray: regions.system_tray,
			worstDivergingRegions: namedRanked,
			worstDivergingTiles: worstGridTiles,
			topPixelGap: {
				namedRegion: namedRanked[0]
					? {
							region: namedRanked[0].region,
							maePct: namedRanked[0].maePct,
							ssimPct: namedRanked[0].ssimPct,
							deltaE: namedRanked[0].deltaE,
							rect: namedRanked[0].rect,
							baselineMeanHex: namedRanked[0].baselineMeanHex,
							nativeMeanHex: namedRanked[0].nativeMeanHex,
						}
					: null,
				gridTile: worstGridTiles[0]
					? {
							tile: worstGridTiles[0].tile,
							zone: worstGridTiles[0].zone,
							maePct: worstGridTiles[0].maePct,
							ssimPct: worstGridTiles[0].ssimPct,
							deltaE: worstGridTiles[0].deltaE,
							rect: worstGridTiles[0].rect,
							baselineMeanHex: worstGridTiles[0].baselineMeanHex,
							nativeMeanHex: worstGridTiles[0].nativeMeanHex,
						}
					: null,
			},
		};

		editionsReport.push(entry);
	}

	const header = [
		pad('Edition', 8),
		pad('Full SSIM', 10, true),
		pad('Full MAE', 9, true),
		pad('TB SSIM', 9, true),
		pad('TB dE', 7, true),
		pad('Start', 8, true),
		pad('Icons', 8, true),
		pad('Tray', 8, true),
		'Top Diverging Region',
	].join('  ');
	console.log(header);
	console.log('-'.repeat(header.length + 28));

	for (const e of editionsReport) {
		const top = e.topPixelGap.namedRegion;
		const topDesc = top
			? `${top.region} (MAE ${top.maePct.toFixed(1)}%, SSIM ${top.ssimPct.toFixed(1)}%, dE ${top.deltaE.toFixed(1)})`
			: 'n/a';
		console.log(
			[
				pad(e.edition, 8),
				pad(`${e.fullFrame.ssimPct.toFixed(2)}%`, 10, true),
				pad(`${e.fullFrame.maePct.toFixed(2)}%`, 9, true),
				pad(`${e.taskbarStrip.ssimPct.toFixed(2)}%`, 9, true),
				pad(e.taskbarStrip.deltaE.toFixed(1), 7, true),
				pad(`${e.startButton.ssimPct.toFixed(2)}%`, 8, true),
				pad(`${e.desktopIconsTopLeft.ssimPct.toFixed(2)}%`, 8, true),
				pad(`${e.systemTray.ssimPct.toFixed(2)}%`, 8, true),
				topDesc,
			].join('  ')
		);
	}

	const rankedByWorstFullFrame = [...editionsReport]
		.sort((a, b) => b.fullFrame.maePct - a.fullFrame.maePct || a.fullFrame.ssimPct - b.fullFrame.ssimPct)
		.map((e) => ({
			edition: e.edition,
			fullFrameSsimPct: e.fullFrame.ssimPct,
			fullFrameMaePct: e.fullFrame.maePct,
			taskbarSsimPct: e.taskbarStrip.ssimPct,
			taskbarDeltaE: e.taskbarStrip.deltaE,
			topRegion: e.topPixelGap.namedRegion ? e.topPixelGap.namedRegion.region : null,
			topRegionMaePct: e.topPixelGap.namedRegion ? e.topPixelGap.namedRegion.maePct : null,
		}));

	const avg = (arr) =>
		arr.length ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(2)) : 0;

	const report = {
		generatedAt: new Date().toISOString(),
		vibeboxBin,
		frames: opts.frames,
		outDir: opts.outDir,
		summary: {
			editionsCompared: editionsReport.length,
			editionsFailed: failures.length,
			meanFullFrameSsimPct: avg(editionsReport.map((e) => e.fullFrame.ssimPct)),
			meanFullFrameMaePct: avg(editionsReport.map((e) => e.fullFrame.maePct)),
			meanTaskbarSsimPct: avg(editionsReport.map((e) => e.taskbarStrip.ssimPct)),
			meanTaskbarDeltaE: avg(editionsReport.map((e) => e.taskbarStrip.deltaE)),
			meanStartButtonSsimPct: avg(editionsReport.map((e) => e.startButton.ssimPct)),
			meanDesktopIconsSsimPct: avg(editionsReport.map((e) => e.desktopIconsTopLeft.ssimPct)),
			meanSystemTraySsimPct: avg(editionsReport.map((e) => e.systemTray.ssimPct)),
			rankedByWorstFullFrame,
		},
		editions: editionsReport,
		failures,
	};

	const reportPath = join(opts.outDir, 'report.json');
	writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
	console.log('');
	console.log(`Wrote report: ${reportPath}`);

	if (failures.length > 0) {
		process.exitCode = 1;
	}
}

main();
