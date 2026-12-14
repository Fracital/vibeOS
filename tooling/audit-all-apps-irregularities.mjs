#!/usr/bin/env node
// System-wide irregularity auditor for vibeDOS apps, taskbars, and bitmaps.
//
// Audits:
//   1. Bitmap and cross-era icon irregularities across public/icons/windows-real/{win31..win11} and apps/
//   2. Canonical taskbar icons and no invented idle button backgrounds on rendered taskbars
//   3. Anti-fake-shortcut and real boot guards (verify-real-boot-and-menu-cache.mjs + verify-port.mjs)
//   4. Windows real sound manifest coverage across all 11 editions and RIFF WAVE integrity
//
// Usage:
//   node tooling/audit-all-apps-irregularities.mjs [--out=/tmp/all-apps-irregularity-report.json] [--cached-taskbars] [--json]

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const ICONS_ROOT = path.join(REPO_ROOT, 'public', 'icons', 'windows-real');
const SOUNDS_ROOT = path.join(REPO_ROOT, 'public', 'sounds', 'windows-real');
const SOUNDS_MANIFEST_PATH = path.join(SOUNDS_ROOT, 'manifest.json');
const ERA_DIRS = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];
const CLASSIC_SHARED_ERAS = new Set(['win95', 'win98', 'winme', 'winnt4', 'win2k']);
const MODERN_ERAS = new Set(['winxp', 'win7', 'win81', 'win10', 'win11']);

const DEFAULT_REPORT_PATH = '/tmp/all-apps-irregularity-report.json';
const PAIRED_DIFFS_DIR = '/tmp/paired-app-diffs';

function parseArgs(argv) {
	const opts = {
		outPath: DEFAULT_REPORT_PATH,
		cachedTaskbars: false,
		jsonOnly: false,
	};
	for (const arg of argv) {
		if (arg.startsWith('--out=')) {
			opts.outPath = arg.slice('--out='.length);
		} else if (arg === '--cached-taskbars') {
			opts.cachedTaskbars = true;
		} else if (arg === '--json') {
			opts.jsonOnly = true;
		}
	}
	return opts;
}

// ---------------------------------------------------------------------------
// Pure-Node PNG decoder supporting color types 0, 2, 3, 4, 6 and bit depths 1, 2, 4, 8, 16
// ---------------------------------------------------------------------------

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paethPredictor(a, b, c) {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function decodePngFull(buf) {
	if (!Buffer.isBuffer(buf) || buf.length < 33) {
		throw new Error('File too small to be a valid PNG');
	}
	if (!buf.subarray(0, 8).equals(PNG_SIG)) {
		throw new Error('Invalid PNG signature');
	}

	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = -1;
	let interlace = 0;
	let seenIhdr = false;
	let seenIend = false;
	let plte = null;
	let trns = null;
	const idatChunks = [];

	while (offset + 12 <= buf.length) {
		const length = buf.readUInt32BE(offset);
		const type = buf.toString('ascii', offset + 4, offset + 8);
		const dataStart = offset + 8;
		const dataEnd = dataStart + length;
		if (dataEnd + 4 > buf.length) {
			throw new Error(`Truncated PNG chunk ${type} at offset ${offset}`);
		}
		const data = buf.subarray(dataStart, dataEnd);

		if (type === 'IHDR') {
			if (length !== 13) throw new Error(`Invalid IHDR length ${length}`);
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			const compression = data[10];
			const filterMethod = data[11];
			interlace = data[12];
			if (width === 0 || height === 0) throw new Error(`Zero dimension ${width}x${height}`);
			if (compression !== 0 || filterMethod !== 0) {
				throw new Error(`Unsupported compression=${compression} filter=${filterMethod}`);
			}
			if (interlace !== 0) {
				throw new Error(`Unsupported interlace method ${interlace}`);
			}
			seenIhdr = true;
		} else if (type === 'PLTE') {
			plte = data;
		} else if (type === 'tRNS') {
			trns = data;
		} else if (type === 'IDAT') {
			idatChunks.push(data);
		} else if (type === 'IEND') {
			seenIend = true;
			break;
		}
		offset = dataEnd + 4;
	}

	if (!seenIhdr) throw new Error('Missing IHDR chunk');
	if (!seenIend) throw new Error('Missing IEND chunk');
	if (idatChunks.length === 0) throw new Error('Missing IDAT chunk');

	const samplesPerPixel =
		colorType === 0 ? 1 :
		colorType === 2 ? 3 :
		colorType === 3 ? 1 :
		colorType === 4 ? 2 :
		colorType === 6 ? 4 : 0;
	if (samplesPerPixel === 0) {
		throw new Error(`Invalid PNG color type ${colorType}`);
	}

	const validDepths =
		colorType === 0 ? [1, 2, 4, 8, 16] :
		colorType === 3 ? [1, 2, 4, 8] :
		[8, 16];
	if (!validDepths.includes(bitDepth)) {
		throw new Error(`Invalid bitDepth=${bitDepth} for colorType=${colorType}`);
	}
	if (colorType === 3 && (!plte || plte.length < 3 || plte.length % 3 !== 0)) {
		throw new Error('Indexed PNG missing valid PLTE chunk');
	}

	const raw = zlib.inflateSync(Buffer.concat(idatChunks));
	const bitsPerPixel = samplesPerPixel * bitDepth;
	const stride = Math.ceil((width * bitsPerPixel) / 8);
	const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
	const expectedLen = height * (stride + 1);
	if (raw.length < expectedLen) {
		throw new Error(`Inflated IDAT too short (${raw.length} < ${expectedLen})`);
	}

	const prev = Buffer.alloc(stride);
	const cur = Buffer.alloc(stride);
	const rgba = new Uint8Array(width * height * 4);

	let trnsGray = -1;
	let trnsRgb = null;
	if (colorType === 0 && trns && trns.length >= 2) {
		trnsGray = trns.readUInt16BE(0);
	} else if (colorType === 2 && trns && trns.length >= 6) {
		trnsRgb = [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)];
	}

	for (let y = 0; y < height; y++) {
		const rowOffset = y * (stride + 1);
		const filter = raw[rowOffset];
		if (filter > 4) {
			throw new Error(`Invalid PNG filter ${filter} at row ${y}`);
		}
		for (let i = 0; i < stride; i++) {
			const x = raw[rowOffset + 1 + i];
			const a = i >= bpp ? cur[i - bpp] : 0;
			const b = prev[i];
			const c = i >= bpp ? prev[i - bpp] : 0;
			let val = x;
			if (filter === 1) val = (x + a) & 0xff;
			else if (filter === 2) val = (x + b) & 0xff;
			else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
			cur[i] = val;
		}

		for (let px = 0; px < width; px++) {
			const outIdx = (y * width + px) * 4;
			if (colorType === 6) {
				if (bitDepth === 8) {
					rgba[outIdx] = cur[px * 4];
					rgba[outIdx + 1] = cur[px * 4 + 1];
					rgba[outIdx + 2] = cur[px * 4 + 2];
					rgba[outIdx + 3] = cur[px * 4 + 3];
				} else {
					rgba[outIdx] = cur[px * 8];
					rgba[outIdx + 1] = cur[px * 8 + 2];
					rgba[outIdx + 2] = cur[px * 8 + 4];
					rgba[outIdx + 3] = cur[px * 8 + 6];
				}
			} else if (colorType === 2) {
				let r;
				let g;
				let b;
				let r16;
				let g16;
				let b16;
				if (bitDepth === 8) {
					r = cur[px * 3];
					g = cur[px * 3 + 1];
					b = cur[px * 3 + 2];
					r16 = r;
					g16 = g;
					b16 = b;
				} else {
					r16 = cur.readUInt16BE(px * 6);
					g16 = cur.readUInt16BE(px * 6 + 2);
					b16 = cur.readUInt16BE(px * 6 + 4);
					r = r16 >> 8;
					g = g16 >> 8;
					b = b16 >> 8;
				}
				const isTrans = trnsRgb && r16 === trnsRgb[0] && g16 === trnsRgb[1] && b16 === trnsRgb[2];
				rgba[outIdx] = r;
				rgba[outIdx + 1] = g;
				rgba[outIdx + 2] = b;
				rgba[outIdx + 3] = isTrans ? 0 : 255;
			} else if (colorType === 3) {
				let idx = 0;
				if (bitDepth === 8) {
					idx = cur[px];
				} else {
					const pixelsPerByte = 8 / bitDepth;
					const byteVal = cur[Math.floor(px / pixelsPerByte)];
					const shift = 8 - bitDepth * ((px % pixelsPerByte) + 1);
					const mask = (1 << bitDepth) - 1;
					idx = (byteVal >> shift) & mask;
				}
				if (idx * 3 + 2 >= plte.length) {
					throw new Error(`Palette index ${idx} out of range (PLTE entries=${plte.length / 3})`);
				}
				rgba[outIdx] = plte[idx * 3];
				rgba[outIdx + 1] = plte[idx * 3 + 1];
				rgba[outIdx + 2] = plte[idx * 3 + 2];
				rgba[outIdx + 3] = trns && idx < trns.length ? trns[idx] : 255;
			} else if (colorType === 0) {
				let sample = 0;
				let scaled = 0;
				if (bitDepth === 16) {
					sample = cur.readUInt16BE(px * 2);
					scaled = sample >> 8;
				} else if (bitDepth === 8) {
					sample = cur[px];
					scaled = sample;
				} else {
					const pixelsPerByte = 8 / bitDepth;
					const byteVal = cur[Math.floor(px / pixelsPerByte)];
					const shift = 8 - bitDepth * ((px % pixelsPerByte) + 1);
					const mask = (1 << bitDepth) - 1;
					sample = (byteVal >> shift) & mask;
					scaled = Math.round((sample * 255) / mask);
				}
				rgba[outIdx] = scaled;
				rgba[outIdx + 1] = scaled;
				rgba[outIdx + 2] = scaled;
				rgba[outIdx + 3] = sample === trnsGray ? 0 : 255;
			} else if (colorType === 4) {
				if (bitDepth === 8) {
					const g = cur[px * 2];
					const a = cur[px * 2 + 1];
					rgba[outIdx] = g;
					rgba[outIdx + 1] = g;
					rgba[outIdx + 2] = g;
					rgba[outIdx + 3] = a;
				} else {
					const g = cur[px * 4];
					const a = cur[px * 4 + 2];
					rgba[outIdx] = g;
					rgba[outIdx + 1] = g;
					rgba[outIdx + 2] = g;
					rgba[outIdx + 3] = a;
				}
			}
		}

		cur.copy(prev);
	}

	return { width, height, bitDepth, colorType, data: rgba };
}

// ---------------------------------------------------------------------------
// Section 1: Bitmap & Cross-Era Icon Irregularities
// ---------------------------------------------------------------------------

function colorDiff(r1, g1, b1, r2, g2, b2) {
	return Math.max(Math.abs(r1 - r2), Math.abs(g1 - g2), Math.abs(b1 - b2));
}

function getPixel(img, x, y) {
	const i = (y * img.width + x) * 4;
	return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

function auditBitmaps() {
	const dirsToScan = [];
	for (const era of ERA_DIRS) {
		const full = path.join(ICONS_ROOT, era);
		if (fs.existsSync(full)) {
			dirsToScan.push({ group: era, isEra: true, dir: full });
		}
	}
	const appsIconDir = path.join(ICONS_ROOT, 'apps');
	if (fs.existsSync(appsIconDir)) {
		dirsToScan.push({ group: 'apps', isEra: false, dir: appsIconDir });
	}
	const rootAppsDir = path.join(REPO_ROOT, 'apps');
	if (fs.existsSync(rootAppsDir)) {
		dirsToScan.push({ group: 'root-apps', isEra: false, dir: rootAppsDir });
	}

	const corruptPngs = [];
	const undersizedIcons = [];
	const dimensionMismatches = [];
	const opaqueCornerCutouts = [];
	const darkSilhouettes = [];
	const eraHashes = new Map(); // sha256 -> Array<{ era, file, relPath }>
	let totalScanned = 0;

	for (const target of dirsToScan) {
		const entries = fs.readdirSync(target.dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const ent of entries) {
			if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.png')) continue;
			totalScanned++;
			const fullPath = path.join(target.dir, ent.name);
			const relPath = path.relative(REPO_ROOT, fullPath);
			const buf = fs.readFileSync(fullPath);
			const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

			if (target.isEra) {
				if (!eraHashes.has(sha256)) eraHashes.set(sha256, []);
				eraHashes.get(sha256).push({ era: target.group, file: ent.name, relPath });
			}

			let img;
			try {
				img = decodePngFull(buf);
			} catch (err) {
				corruptPngs.push({
					group: target.group,
					file: ent.name,
					relPath,
					bytes: buf.length,
					error: err.message,
				});
				continue;
			}

			// Undersized check
			if (img.width < 16 || img.height < 16) {
				undersizedIcons.push({
					group: target.group,
					file: ent.name,
					relPath,
					width: img.width,
					height: img.height,
				});
			}

			// Filename size suffix vs actual dimension check (e.g. foo-32.png should be 32x32)
			const sizeMatch = ent.name.match(/-(\d+)\.png$/i);
			if (sizeMatch) {
				const expected = Number(sizeMatch[1]);
				if ([16, 24, 32, 48, 64, 128, 256].includes(expected)) {
					if (img.width !== expected || img.height !== expected) {
						dimensionMismatches.push({
							group: target.group,
							file: ent.name,
							relPath,
							expected: `${expected}x${expected}`,
							actual: `${img.width}x${img.height}`,
						});
					}
				}
			}

			// Solid opaque-corner cutout check:
			// Flag when all 4 corners are opaque (a >= 245), share a near-identical color,
			// at least 75% of the outer 1px border matches that corner color, and the icon
			// interior actually contains non-background artwork (so we catch solid-background cutouts
			// rather than blank/transparent icons).
			const c00 = getPixel(img, 0, 0);
			const c10 = getPixel(img, img.width - 1, 0);
			const c01 = getPixel(img, 0, img.height - 1);
			const c11 = getPixel(img, img.width - 1, img.height - 1);
			const cornersOpaque = c00[3] >= 245 && c10[3] >= 245 && c01[3] >= 245 && c11[3] >= 245;
			if (cornersOpaque) {
				const cornersUniform =
					colorDiff(c00[0], c00[1], c00[2], c10[0], c10[1], c10[2]) <= 12 &&
					colorDiff(c00[0], c00[1], c00[2], c01[0], c01[1], c01[2]) <= 12 &&
					colorDiff(c00[0], c00[1], c00[2], c11[0], c11[1], c11[2]) <= 12;
				if (cornersUniform) {
					let borderTotal = 0;
					let borderMatch = 0;
					let transparentPixels = 0;
					for (let x = 0; x < img.width; x++) {
						for (const y of [0, img.height - 1]) {
							const p = getPixel(img, x, y);
							borderTotal++;
							if (p[3] >= 245 && colorDiff(p[0], p[1], p[2], c00[0], c00[1], c00[2]) <= 12) {
								borderMatch++;
							}
						}
					}
					for (let y = 1; y < img.height - 1; y++) {
						for (const x of [0, img.width - 1]) {
							const p = getPixel(img, x, y);
							borderTotal++;
							if (p[3] >= 245 && colorDiff(p[0], p[1], p[2], c00[0], c00[1], c00[2]) <= 12) {
								borderMatch++;
							}
						}
					}
					let nonCornerPixels = 0;
					const totalPixels = img.width * img.height;
					for (let i = 0; i < img.data.length; i += 4) {
						if (img.data[i + 3] < 245) transparentPixels++;
						else if (colorDiff(img.data[i], img.data[i + 1], img.data[i + 2], c00[0], c00[1], c00[2]) > 20) {
							nonCornerPixels++;
						}
					}
					const borderMatchPct = borderTotal > 0 ? (borderMatch / borderTotal) * 100 : 0;
					const transparentPct = (transparentPixels / totalPixels) * 100;
					// Classic full-bleed tiles with zero transparency and solid uniform border are cutouts
					if (borderMatchPct >= 75 && transparentPct < 5 && nonCornerPixels > 0) {
						opaqueCornerCutouts.push({
							group: target.group,
							file: ent.name,
							relPath,
							width: img.width,
							height: img.height,
							cornerRgb: [c00[0], c00[1], c00[2]],
							borderMatchPct: Number(borderMatchPct.toFixed(1)),
						});
					}
				}
			}

			// >85% dark silhouette check (among visible pixels with alpha >= 32)
			let visibleCount = 0;
			let darkCount = 0;
			for (let i = 0; i < img.data.length; i += 4) {
				const a = img.data[i + 3];
				if (a < 32) continue;
				visibleCount++;
				const luma = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
				if (luma < 36) darkCount++;
			}
			if (visibleCount > 0) {
				const darkPct = (darkCount / visibleCount) * 100;
				if (darkPct > 85) {
					darkSilhouettes.push({
						group: target.group,
						file: ent.name,
						relPath,
						width: img.width,
						height: img.height,
						darkPct: Number(darkPct.toFixed(1)),
						visiblePixels: visibleCount,
					});
				}
			}
		}
	}

	// Cross-era SHA-256 duplicates
	const modernCrossEraDuplicates = [];
	const classicCrossEraDuplicates = [];

	for (const [sha256, items] of eraHashes.entries()) {
		const distinctEras = [...new Set(items.map((x) => x.era))];
		if (distinctEras.length < 2) continue;

		const hasModern = distinctEras.some((e) => MODERN_ERAS.has(e));
		const allClassicShared = distinctEras.every((e) => CLASSIC_SHARED_ERAS.has(e));
		const entry = {
			sha256: sha256.slice(0, 16),
			eras: distinctEras,
			files: items.map((x) => x.relPath),
		};

		if (hasModern) {
			modernCrossEraDuplicates.push(entry);
		} else if (allClassicShared) {
			classicCrossEraDuplicates.push(entry);
		} else {
			modernCrossEraDuplicates.push(entry);
		}
	}

	modernCrossEraDuplicates.sort((a, b) => b.eras.length - a.eras.length || a.files[0].localeCompare(b.files[0]));
	classicCrossEraDuplicates.sort((a, b) => b.eras.length - a.eras.length || a.files[0].localeCompare(b.files[0]));

	return {
		totalScanned,
		corruptPngs,
		undersizedIcons,
		dimensionMismatches,
		opaqueCornerCutouts,
		darkSilhouettes,
		modernCrossEraDuplicates,
		classicCrossEraDuplicatesCount: classicCrossEraDuplicates.length,
		classicCrossEraDuplicatesSample: classicCrossEraDuplicates.slice(0, 10),
	};
}

// ---------------------------------------------------------------------------
// Section 2: Canonical Taskbar Icons & No Invented Idle Icon Backgrounds
// ---------------------------------------------------------------------------

// Taskbar geometry mirrors rust/crates/vibe-box/src/native_win_engine.rs (pinned_taskbar_rects).
const TASKBAR_SPECS = [
	{
		id: 'win7',
		label: 'Windows 7 Aero',
		vibeboxPreset: 'win7',
		cachedPng: path.join(PAIRED_DIFFS_DIR, 'native-tiny7.png'),
		enforceNoIdleBg: true,
		taskbarHeight: 40,
		startRect: (w, h) => ({ x: 0, y: h - 40, w: 54, h: 40 }),
		pinnedSlots: (w, h) => {
			// compute_win7_taskbar_metrics: start_orb.right() + 4 = 58, 60x38, step 62
			const names = ['Internet Explorer', 'File Explorer', 'Notepad'];
			const ty = h - 40;
			return names.map((name, idx) => ({
				name,
				x: 58 + idx * 62,
				y: ty + 1,
				w: 60,
				h: 38,
			}));
		},
		emptySampleX: (w) => Math.min(w - 220, 320),
	},
	{
		id: 'tiny10',
		label: 'Windows 10',
		vibeboxPreset: 'tiny10',
		cachedPng: path.join(PAIRED_DIFFS_DIR, 'native-tiny10.png'),
		enforceNoIdleBg: true,
		taskbarHeight: 40,
		startRect: (w, h) => ({ x: 0, y: h - 40, w: 48, h: 40 }),
		pinnedSlots: (w, h) => {
			// Start(48) + SearchBox(240) + TaskView(48) = 336; each slot 48x40
			const names = ['File Explorer', 'Notepad', 'Command Prompt', 'Task Manager'];
			const ty = h - 40;
			return names.map((name, idx) => ({
				name,
				x: 336 + idx * 48,
				y: ty,
				w: 48,
				h: 40,
			}));
		},
		emptySampleX: (w) => Math.min(w - 220, 560),
	},
	{
		id: 'tiny11',
		label: 'Windows 11',
		vibeboxPreset: 'tiny11',
		cachedPng: path.join(PAIRED_DIFFS_DIR, 'native-tiny11.png'),
		enforceNoIdleBg: true,
		taskbarHeight: 48,
		startRect: (w, h) => {
			// group_w = 40 + 6 + 136 + 6 + 40 + 4 + 4*44 = 408
			const groupW = 40 + 6 + 136 + 6 + 40 + 4 + 4 * 44;
			const sx = Math.max(12, Math.floor((w - groupW) / 2));
			return { x: sx, y: h - 48 + 4, w: 40, h: 40 };
		},
		pinnedSlots: (w, h) => {
			const groupW = 40 + 6 + 136 + 6 + 40 + 4 + 4 * 44;
			const sx = Math.max(12, Math.floor((w - groupW) / 2));
			const startX = sx + 40 + 6 + 136 + 6 + 40 + 4;
			const names = ['File Explorer', 'Notepad', 'Command Prompt', 'Task Manager'];
			const ty = h - 48;
			return names.map((name, idx) => ({
				name,
				x: startX + idx * 44,
				y: ty + 4,
				w: 40,
				h: 40,
			}));
		},
		emptySampleX: () => 24,
	},
	{
		id: 'tiny81',
		label: 'Windows 8.1',
		vibeboxPreset: 'tiny81',
		cachedPng: path.join(PAIRED_DIFFS_DIR, 'native-tiny81.png'),
		enforceNoIdleBg: false,
		taskbarHeight: 40,
		startRect: (w, h) => ({ x: 0, y: h - 40, w: 48, h: 40 }),
		pinnedSlots: (w, h) => {
			const names = ['File Explorer', 'Notepad', 'Command Prompt', 'Task Manager'];
			const ty = h - 40;
			return names.map((name, idx) => ({
				name,
				x: 52 + idx * 44,
				y: ty,
				w: 44,
				h: 40,
			}));
		},
		emptySampleX: (w) => Math.min(w - 220, 320),
	},
	{
		id: 'winxp',
		label: 'Windows XP',
		vibeboxPreset: 'winxp',
		cachedPng: path.join(PAIRED_DIFFS_DIR, 'native-winxp.png'),
		enforceNoIdleBg: false,
		taskbarHeight: 30,
		startRect: (w, h) => ({ x: 0, y: h - 30, w: 98, h: 30 }),
		pinnedSlots: (w, h) => {
			const names = ['File Explorer', 'Internet Explorer', 'Command Prompt'];
			const ty = h - 30;
			return names.map((name, idx) => ({
				name,
				x: 108 + idx * 26,
				y: ty + 3,
				w: 24,
				h: 24,
			}));
		},
		emptySampleX: (w) => Math.min(w - 180, 260),
	},
	{
		id: 'win2k',
		label: 'Windows 2000',
		vibeboxPreset: 'win2k',
		cachedPng: path.join(PAIRED_DIFFS_DIR, 'native-win2k.png'),
		enforceNoIdleBg: false,
		taskbarHeight: 28,
		startRect: (w, h) => ({ x: 2, y: h - 28 + 4, w: 55, h: 22 }),
		pinnedSlots: (w, h) => {
			const names = ['File Explorer', 'Internet Explorer', 'Command Prompt'];
			const ty = h - 28;
			return names.map((name, idx) => ({
				name,
				x: 71 + idx * 23,
				y: ty + 4,
				w: 22,
				h: 22,
			}));
		},
		emptySampleX: (w) => Math.min(w - 160, 220),
	},
];

function findVibeboxBin() {
	const candidates = [
		'/home/dev/.local/bin/vibebox',
		'/home/dev/.cache/vibeos-cargo-target/release/vibebox',
	];
	for (const c of candidates) {
		if (fs.existsSync(c)) return c;
	}
	return 'vibebox';
}

function captureTaskbarPng(spec, opts, tmpDir) {
	if (!opts.cachedTaskbars) {
		const bin = findVibeboxBin();
		const outPng = path.join(tmpDir, `audit-${spec.id}.png`);
		const res = spawnSync(
			bin,
			['run', '--engine=native', spec.vibeboxPreset, '--frames', '1', '--png', outPng],
			{ cwd: REPO_ROOT, encoding: 'utf8', timeout: 20000 }
		);
		if (res.status === 0 && fs.existsSync(outPng)) {
			return { pngPath: outPng, source: 'live-vibebox-native' };
		}
	}
	if (fs.existsSync(spec.cachedPng)) {
		return { pngPath: spec.cachedPng, source: 'cached-paired-app-diffs' };
	}
	return { pngPath: null, source: 'unavailable' };
}

function sampleRowBackground(img, sampleX, y, span = 40) {
	const rs = [];
	const gs = [];
	const bs = [];
	const xStart = Math.max(0, sampleX);
	const xEnd = Math.min(img.width - 1, sampleX + span);
	for (let x = xStart; x <= xEnd; x++) {
		const p = getPixel(img, x, y);
		rs.push(p[0]);
		gs.push(p[1]);
		bs.push(p[2]);
	}
	rs.sort((a, b) => a - b);
	gs.sort((a, b) => a - b);
	bs.sort((a, b) => a - b);
	const mid = Math.floor(rs.length / 2);
	return [rs[mid] ?? 0, gs[mid] ?? 0, bs[mid] ?? 0];
}

function auditTaskbarCapture(spec, pngPath, source) {
	const buf = fs.readFileSync(pngPath);
	const img = decodePngFull(buf);
	const th = spec.taskbarHeight;
	const ty = img.height - th;
	const sampleX = spec.emptySampleX(img.width);

	// Precompute per-scanline neutral taskbar background RGB across the taskbar height
	const rowBg = new Map();
	for (let y = Math.max(0, ty); y < img.height; y++) {
		rowBg.set(y, sampleRowBackground(img, sampleX, y, 48));
	}

	// Verify Start button is rendered
	const sr = spec.startRect(img.width, img.height);
	let startChanged = 0;
	let startTotal = 0;
	for (let y = Math.max(0, sr.y); y < Math.min(img.height, sr.y + sr.h); y++) {
		const bg = rowBg.get(y) || [0, 0, 0];
		for (let x = Math.max(0, sr.x); x < Math.min(img.width, sr.x + sr.w); x++) {
			const p = getPixel(img, x, y);
			startTotal++;
			if (colorDiff(p[0], p[1], p[2], bg[0], bg[1], bg[2]) > 18) {
				startChanged++;
			}
		}
	}
	const startPresent = startTotal > 0 && startChanged / startTotal >= 0.05;

	const slots = spec.pinnedSlots(img.width, img.height);
	const slotResults = [];
	const issues = [];

	if (!startPresent) {
		issues.push({
			kind: 'missing_start_button',
			severity: 'critical',
			edition: spec.id,
			message: `${spec.label}: Start button area (${sr.x},${sr.y},${sr.w}x${sr.h}) appears blank`,
		});
	}

	for (const slot of slots) {
		// 1. Inner icon presence check (central 60% of the slot)
		const insetX = Math.max(3, Math.floor(slot.w * 0.2));
		const insetY = Math.max(3, Math.floor(slot.h * 0.2));
		let innerTotal = 0;
		let innerChanged = 0;
		const uniqueBuckets = new Set();

		for (let y = slot.y + insetY; y < slot.y + slot.h - insetY; y++) {
			if (y < 0 || y >= img.height) continue;
			const bg = rowBg.get(y) || [0, 0, 0];
			for (let x = slot.x + insetX; x < slot.x + slot.w - insetX; x++) {
				if (x < 0 || x >= img.width) continue;
				const p = getPixel(img, x, y);
				innerTotal++;
				const diff = colorDiff(p[0], p[1], p[2], bg[0], bg[1], bg[2]);
				if (diff > 18) {
					innerChanged++;
					uniqueBuckets.add(((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4));
				}
			}
		}
		const iconCoveragePct = innerTotal > 0 ? (innerChanged / innerTotal) * 100 : 0;
		const iconPresent = iconCoveragePct >= 5 && uniqueBuckets.size >= 2;

		if (!iconPresent) {
			issues.push({
				kind: 'missing_taskbar_icon',
				severity: 'critical',
				edition: spec.id,
				slot: slot.name,
				message: `${spec.label}: canonical pinned icon "${slot.name}" missing/blank at (${slot.x},${slot.y},${slot.w}x${slot.h}) [coverage=${iconCoveragePct.toFixed(1)}%]`,
			});
		}

		// 2. Idle pinned button invented border/background check (outer 1px perimeter & 4 corners)
		// On Win 7/10/11, idle unhovered pinned buttons must sit directly on the taskbar glass/mica
		// without an opaque rectangular plate or border box.
		const corners = [
			[slot.x + 1, slot.y + 1],
			[slot.x + slot.w - 2, slot.y + 1],
			[slot.x + 1, slot.y + slot.h - 2],
			[slot.x + slot.w - 2, slot.y + slot.h - 2],
		];
		let cornerDeltaSum = 0;
		for (const [cx, cy] of corners) {
			const p = getPixel(img, cx, cy);
			const bg = rowBg.get(cy) || [0, 0, 0];
			cornerDeltaSum += colorDiff(p[0], p[1], p[2], bg[0], bg[1], bg[2]);
		}
		const cornerDelta = cornerDeltaSum / corners.length;

		let perimTotal = 0;
		let perimDeltaSum = 0;
		let perimChanged = 0;
		const x0 = slot.x;
		const x1 = slot.x + slot.w - 1;
		const y0 = slot.y;
		const y1 = slot.y + slot.h - 1;

		for (let x = x0; x <= x1; x++) {
			for (const y of [y0, y1]) {
				if (x < 0 || x >= img.width || y < 0 || y >= img.height) continue;
				const p = getPixel(img, x, y);
				const bg = rowBg.get(y) || [0, 0, 0];
				const d = colorDiff(p[0], p[1], p[2], bg[0], bg[1], bg[2]);
				perimTotal++;
				perimDeltaSum += d;
				if (d > 14) perimChanged++;
			}
		}
		for (let y = y0 + 1; y < y1; y++) {
			for (const x of [x0, x1]) {
				if (x < 0 || x >= img.width || y < 0 || y >= img.height) continue;
				const p = getPixel(img, x, y);
				const bg = rowBg.get(y) || [0, 0, 0];
				const d = colorDiff(p[0], p[1], p[2], bg[0], bg[1], bg[2]);
				perimTotal++;
				perimDeltaSum += d;
				if (d > 14) perimChanged++;
			}
		}
		const perimDelta = perimTotal > 0 ? perimDeltaSum / perimTotal : 0;
		const perimChangedPct = perimTotal > 0 ? (perimChanged / perimTotal) * 100 : 0;
		const hasInventedBg =
			spec.enforceNoIdleBg && (perimChangedPct >= 45 || (cornerDelta > 16 && perimDelta > 14));

		if (hasInventedBg) {
			issues.push({
				kind: 'invented_idle_taskbar_button_bg',
				severity: 'high',
				edition: spec.id,
				slot: slot.name,
				message: `${spec.label}: idle pinned button "${slot.name}" draws invented border/background (cornerDelta=${cornerDelta.toFixed(1)}, perimDelta=${perimDelta.toFixed(1)}, perimChanged=${perimChangedPct.toFixed(1)}%)`,
			});
		}

		slotResults.push({
			name: slot.name,
			rect: { x: slot.x, y: slot.y, w: slot.w, h: slot.h },
			iconPresent,
			iconCoveragePct: Number(iconCoveragePct.toFixed(1)),
			colorBuckets: uniqueBuckets.size,
			cornerDelta: Number(cornerDelta.toFixed(1)),
			perimDelta: Number(perimDelta.toFixed(1)),
			perimChangedPct: Number(perimChangedPct.toFixed(1)),
			hasInventedBg,
		});
	}

	return {
		id: spec.id,
		label: spec.label,
		source,
		resolution: `${img.width}x${img.height}`,
		taskbarHeight: th,
		startPresent,
		enforceNoIdleBg: spec.enforceNoIdleBg,
		pinnedExpected: slots.length,
		pinnedPresent: slotResults.filter((s) => s.iconPresent).length,
		inventedBgCount: slotResults.filter((s) => s.hasInventedBg).length,
		slots: slotResults,
		issues,
	};
}

function auditTaskbars(opts) {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeos-taskbar-audit-'));
	const editions = [];
	const allIssues = [];
	try {
		for (const spec of TASKBAR_SPECS) {
			const cap = captureTaskbarPng(spec, opts, tmpDir);
			if (!cap.pngPath) {
				const miss = {
					kind: 'taskbar_capture_unavailable',
					severity: 'medium',
					edition: spec.id,
					message: `${spec.label}: could not capture live taskbar or find cached PNG`,
				};
				allIssues.push(miss);
				editions.push({
					id: spec.id,
					label: spec.label,
					source: 'unavailable',
					resolution: 'n/a',
					taskbarHeight: spec.taskbarHeight,
					startPresent: false,
					enforceNoIdleBg: spec.enforceNoIdleBg,
					pinnedExpected: 0,
					pinnedPresent: 0,
					inventedBgCount: 0,
					slots: [],
					issues: [miss],
				});
				continue;
			}
			const result = auditTaskbarCapture(spec, cap.pngPath, cap.source);
			editions.push(result);
			allIssues.push(...result.issues);
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
	return { editions, issues: allIssues };
}

// ---------------------------------------------------------------------------
// Section 3: Anti-Fake-Shortcut & Real Boot Guard
// ---------------------------------------------------------------------------

function runSubAudits() {
	// 1. verify-real-boot-and-menu-cache.mjs --json
	const realBootRes = spawnSync(
		process.execPath,
		[path.join(REPO_ROOT, 'tooling', 'verify-real-boot-and-menu-cache.mjs'), '--json'],
		{ cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000 }
	);
	let realBootParsed = null;
	let realBootError = null;
	try {
		realBootParsed = JSON.parse(realBootRes.stdout || '{}');
	} catch (err) {
		realBootError = `Failed to parse verify-real-boot-and-menu-cache.mjs JSON: ${err.message}`;
	}
	const realBootOk = realBootRes.status === 0 && Boolean(realBootParsed?.ok);

	// 2. port-pipeline/verify-port.mjs
	const portReportPath = '/tmp/port-pipeline-report.json';
	const verifyPortRes = spawnSync(
		process.execPath,
		[
			path.join(REPO_ROOT, 'tooling', 'port-pipeline', 'verify-port.mjs'),
			`--out=${portReportPath}`,
		],
		{ cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000 }
	);
	let portReport = null;
	let portError = null;
	if (fs.existsSync(portReportPath)) {
		try {
			portReport = JSON.parse(fs.readFileSync(portReportPath, 'utf8'));
		} catch (err) {
			portError = `Failed to parse ${portReportPath}: ${err.message}`;
		}
	} else {
		portError = `verify-port.mjs did not produce ${portReportPath}`;
	}

	const antiFakeFindings = Array.isArray(portReport?.auditFindings)
		? portReport.auditFindings
		: Array.isArray(portReport?.antiFakeShortcutFindings)
			? portReport.antiFakeShortcutFindings
			: [];
	const verifyPortOk = verifyPortRes.status === 0 && !portError && antiFakeFindings.length === 0;

	return {
		realBootGuard: {
			ok: realBootOk,
			exitCode: realBootRes.status,
			error: realBootError,
			checks: realBootParsed?.checks || null,
		},
		portVerification: {
			ok: verifyPortOk,
			exitCode: verifyPortRes.status,
			error: portError,
			reportPath: portReportPath,
			scannedRustFiles: portReport?.scannedRustFiles ?? null,
			portRefTags: portReport?.totalPortRefTags ?? portReport?.portRefCount ?? null,
			totals: portReport?.totals ?? null,
			antiFakeShortcutFindingsCount: antiFakeFindings.length,
			antiFakeShortcutFindings: antiFakeFindings,
		},
	};
}

// ---------------------------------------------------------------------------
// Section 4: Windows Real Sound Manifest & RIFF WAVE Integrity
// ---------------------------------------------------------------------------

function validateRiffWave(buf) {
	if (!Buffer.isBuffer(buf) || buf.length < 12) {
		return { ok: false, error: 'File too small to contain RIFF WAVE header (< 12 bytes)' };
	}
	const riffId = buf.toString('ascii', 0, 4);
	if (riffId !== 'RIFF') {
		return { ok: false, error: `Invalid RIFF magic "${riffId}" (expected "RIFF")` };
	}
	const riffSize = buf.readUInt32LE(4);
	if (riffSize < 4) {
		return { ok: false, error: `Invalid RIFF chunk size ${riffSize}` };
	}
	const formatId = buf.toString('ascii', 8, 12);
	if (formatId !== 'WAVE') {
		return { ok: false, error: `Invalid RIFF format "${formatId}" (expected "WAVE")` };
	}

	let offset = 12;
	let hasFmt = false;
	let hasData = false;
	let audioFormat = 0;
	let channels = 0;
	let sampleRate = 0;
	let bitsPerSample = 0;
	let dataBytes = 0;

	while (offset + 8 <= buf.length) {
		const chunkId = buf.toString('ascii', offset, offset + 4);
		const chunkSize = buf.readUInt32LE(offset + 4);
		const dataStart = offset + 8;
		const dataEnd = dataStart + chunkSize;
		if (dataEnd > buf.length) {
			return {
				ok: false,
				error: `Truncated WAVE chunk "${chunkId}" at offset ${offset} (needs ${dataEnd}, file is ${buf.length} bytes)`,
			};
		}

		if (chunkId === 'fmt ') {
			if (chunkSize < 16) {
				return { ok: false, error: `Invalid fmt chunk size ${chunkSize} (< 16)` };
			}
			audioFormat = buf.readUInt16LE(dataStart);
			channels = buf.readUInt16LE(dataStart + 2);
			sampleRate = buf.readUInt32LE(dataStart + 4);
			bitsPerSample = buf.readUInt16LE(dataStart + 14);
			if (channels < 1 || sampleRate === 0) {
				return {
					ok: false,
					error: `Invalid fmt parameters (channels=${channels}, sampleRate=${sampleRate})`,
				};
			}
			hasFmt = true;
		} else if (chunkId === 'data') {
			hasData = true;
			dataBytes = chunkSize;
		}

		offset = dataEnd + (chunkSize & 1);
	}

	if (!hasFmt) {
		return { ok: false, error: 'Missing required "fmt " chunk in RIFF WAVE' };
	}
	if (!hasData || dataBytes === 0) {
		return { ok: false, error: 'Missing or empty "data" chunk in RIFF WAVE' };
	}

	return {
		ok: true,
		audioFormat,
		channels,
		sampleRate,
		bitsPerSample,
		dataBytes,
	};
}

function auditWindowsRealSounds() {
	const manifestRel = path.relative(REPO_ROOT, SOUNDS_MANIFEST_PATH);
	const issues = [];
	const missingEditions = [];
	const emptyEditions = [];
	const missingFiles = [];
	const invalidWaveFiles = [];
	const manifestMismatches = [];
	const editionStats = [];

	if (!fs.existsSync(SOUNDS_MANIFEST_PATH)) {
		issues.push({
			kind: 'missing_sound_manifest',
			severity: 'critical',
			target: manifestRel,
			message: `Sound manifest not found at ${manifestRel}`,
		});
		return {
			manifestPath: manifestRel,
			manifestOk: false,
			expectedEditions: ERA_DIRS.length,
			coveredEditions: 0,
			missingEditions: [...ERA_DIRS],
			emptyEditions,
			totalEventMappings: 0,
			uniqueFilesChecked: 0,
			validWaveFiles: 0,
			missingFiles,
			invalidWaveFiles,
			manifestMismatches,
			editions: editionStats,
			issues,
		};
	}

	let manifest = null;
	try {
		manifest = JSON.parse(fs.readFileSync(SOUNDS_MANIFEST_PATH, 'utf8'));
	} catch (err) {
		issues.push({
			kind: 'invalid_sound_manifest_json',
			severity: 'critical',
			target: manifestRel,
			message: `Failed to parse ${manifestRel}: ${err.message}`,
		});
		return {
			manifestPath: manifestRel,
			manifestOk: false,
			expectedEditions: ERA_DIRS.length,
			coveredEditions: 0,
			missingEditions: [...ERA_DIRS],
			emptyEditions,
			totalEventMappings: 0,
			uniqueFilesChecked: 0,
			validWaveFiles: 0,
			missingFiles,
			invalidWaveFiles,
			manifestMismatches,
			editions: editionStats,
			issues,
		};
	}

	const manifestEditions = manifest && typeof manifest.editions === 'object' && manifest.editions !== null
		? manifest.editions
		: {};
	const manifestFiles = manifest && typeof manifest.files === 'object' && manifest.files !== null
		? manifest.files
		: {};

	const publicRoot = path.join(REPO_ROOT, 'public');
	const fileCheckCache = new Map(); // resolved fullPath -> { ok, relPath, bytes, sha256, error }

	function checkSoundFile(fullPath, contextLabel) {
		const resolved = path.resolve(fullPath);
		const relPath = path.relative(REPO_ROOT, resolved);
		if (fileCheckCache.has(resolved)) {
			return fileCheckCache.get(resolved);
		}
		if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
			const result = { ok: false, missing: true, relPath, error: 'File not found on disk' };
			fileCheckCache.set(resolved, result);
			missingFiles.push({ relPath, context: contextLabel });
			issues.push({
				kind: 'missing_sound_file',
				severity: 'critical',
				target: relPath,
				message: `Missing sound file referenced by ${contextLabel}: ${relPath}`,
			});
			return result;
		}

		const buf = fs.readFileSync(resolved);
		const parsed = validateRiffWave(buf);
		const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
		if (!parsed.ok) {
			const result = { ok: false, missing: false, relPath, bytes: buf.length, sha256, error: parsed.error };
			fileCheckCache.set(resolved, result);
			invalidWaveFiles.push({ relPath, bytes: buf.length, error: parsed.error, context: contextLabel });
			issues.push({
				kind: 'invalid_riff_wave',
				severity: 'critical',
				target: relPath,
				message: `Invalid RIFF WAVE (${buf.length} B): ${parsed.error}`,
			});
			return result;
		}

		const result = {
			ok: true,
			missing: false,
			relPath,
			bytes: buf.length,
			sha256,
			sampleRate: parsed.sampleRate,
			channels: parsed.channels,
			bitsPerSample: parsed.bitsPerSample,
		};
		fileCheckCache.set(resolved, result);
		return result;
	}

	let coveredEditions = 0;
	let totalEventMappings = 0;

	for (const edition of ERA_DIRS) {
		const mapping = manifestEditions[edition];
		if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
			missingEditions.push(edition);
			issues.push({
				kind: 'missing_sound_edition',
				severity: 'critical',
				target: `${manifestRel}#editions.${edition}`,
				message: `Edition "${edition}" is missing from ${manifestRel}`,
			});
			editionStats.push({
				edition,
				covered: false,
				eventCount: 0,
				uniqueFiles: 0,
				validFiles: 0,
			});
			continue;
		}

		const entries = Object.entries(mapping);
		if (entries.length === 0) {
			emptyEditions.push(edition);
			issues.push({
				kind: 'empty_sound_edition',
				severity: 'critical',
				target: `${manifestRel}#editions.${edition}`,
				message: `Edition "${edition}" has 0 sound event mappings in ${manifestRel}`,
			});
			editionStats.push({
				edition,
				covered: false,
				eventCount: 0,
				uniqueFiles: 0,
				validFiles: 0,
			});
			continue;
		}

		const editionFiles = new Set();
		let editionValidFiles = 0;
		for (const [eventName, urlPath] of entries) {
			totalEventMappings++;
			if (typeof urlPath !== 'string' || !urlPath.trim()) {
				issues.push({
					kind: 'invalid_sound_mapping',
					severity: 'critical',
					target: `${manifestRel}#editions.${edition}.${eventName}`,
					message: `Edition "${edition}" event "${eventName}" has an invalid sound path`,
				});
				continue;
			}
			const cleanRel = urlPath.replace(/^\/+/, '');
			const fullPath = path.resolve(publicRoot, cleanRel);
			if (!fullPath.startsWith(publicRoot + path.sep)) {
				issues.push({
					kind: 'invalid_sound_mapping',
					severity: 'critical',
					target: `${manifestRel}#editions.${edition}.${eventName}`,
					message: `Sound path "${urlPath}" escapes public/ directory`,
				});
				continue;
			}
			const res = checkSoundFile(fullPath, `editions.${edition}.${eventName}`);
			if (!editionFiles.has(res.relPath)) {
				editionFiles.add(res.relPath);
				if (res.ok) editionValidFiles++;
			}
		}

		const editionOk = editionValidFiles === editionFiles.size && editionFiles.size > 0;
		if (editionOk) coveredEditions++;
		editionStats.push({
			edition,
			covered: editionOk,
			eventCount: entries.length,
			uniqueFiles: editionFiles.size,
			validFiles: editionValidFiles,
		});
	}

	// Verify all files listed in manifest.files as well, including byte size and SHA-256
	for (const [relFile, meta] of Object.entries(manifestFiles)) {
		const fullPath = path.resolve(SOUNDS_ROOT, relFile);
		const res = checkSoundFile(fullPath, `files.${relFile}`);
		if (!res.ok || !meta || typeof meta !== 'object') continue;

		if (typeof meta.bytes === 'number' && meta.bytes !== res.bytes) {
			manifestMismatches.push({
				relPath: res.relPath,
				field: 'bytes',
				expected: meta.bytes,
				actual: res.bytes,
			});
			issues.push({
				kind: 'sound_manifest_mismatch',
				severity: 'high',
				target: res.relPath,
				message: `Manifest bytes mismatch for ${res.relPath}: expected ${meta.bytes}, actual ${res.bytes}`,
			});
		}
		if (typeof meta.sha256 === 'string' && meta.sha256 !== res.sha256) {
			manifestMismatches.push({
				relPath: res.relPath,
				field: 'sha256',
				expected: meta.sha256,
				actual: res.sha256,
			});
			issues.push({
				kind: 'sound_manifest_mismatch',
				severity: 'high',
				target: res.relPath,
				message: `Manifest sha256 mismatch for ${res.relPath}`,
			});
		}
	}

	const uniqueFilesChecked = fileCheckCache.size;
	let validWaveFiles = 0;
	for (const res of fileCheckCache.values()) {
		if (res.ok) validWaveFiles++;
	}

	return {
		manifestPath: manifestRel,
		manifestOk: issues.length === 0,
		expectedEditions: ERA_DIRS.length,
		coveredEditions,
		missingEditions,
		emptyEditions,
		totalEventMappings,
		uniqueFilesChecked,
		validWaveFiles,
		missingFiles,
		invalidWaveFiles,
		manifestMismatches,
		editions: editionStats,
		issues,
	};
}

// ---------------------------------------------------------------------------
// Scorecard aggregation & loud CLI output
// ---------------------------------------------------------------------------

function buildUnifiedFindings(bitmaps, taskbars, guards, sounds) {
	const findings = [];

	for (const x of bitmaps.corruptPngs) {
		findings.push({
			section: 'bitmaps',
			kind: 'corrupt_png',
			severity: 'critical',
			target: x.relPath,
			message: `Corrupt PNG (${x.bytes} B): ${x.error}`,
		});
	}
	for (const x of bitmaps.undersizedIcons) {
		findings.push({
			section: 'bitmaps',
			kind: 'undersized_icon',
			severity: 'high',
			target: x.relPath,
			message: `Undersized icon ${x.width}x${x.height} (< 16x16)`,
		});
	}
	for (const x of bitmaps.dimensionMismatches) {
		findings.push({
			section: 'bitmaps',
			kind: 'dimension_mismatch',
			severity: 'medium',
			target: x.relPath,
			message: `Filename expects ${x.expected} but PNG is ${x.actual}`,
		});
	}
	for (const x of bitmaps.opaqueCornerCutouts) {
		findings.push({
			section: 'bitmaps',
			kind: 'opaque_corner_cutout',
			severity: 'high',
			target: x.relPath,
			message: `Solid opaque-corner cutout rgb(${x.cornerRgb.join(',')}) across ${x.borderMatchPct}% of border (${x.width}x${x.height})`,
		});
	}
	for (const x of bitmaps.darkSilhouettes) {
		findings.push({
			section: 'bitmaps',
			kind: 'dark_silhouette',
			severity: 'medium',
			target: x.relPath,
			message: `${x.darkPct}% dark visible pixels (luma < 36) in ${x.width}x${x.height}`,
		});
	}
	for (const x of bitmaps.modernCrossEraDuplicates) {
		findings.push({
			section: 'bitmaps',
			kind: 'cross_era_duplicate',
			severity: 'high',
			target: x.files.join(', '),
			message: `Cross-era SHA-256 duplicate (${x.sha256}) across [${x.eras.join(', ')}]`,
		});
	}

	for (const x of taskbars.issues) {
		findings.push({
			section: 'taskbar',
			kind: x.kind,
			severity: x.severity,
			target: x.slot ? `${x.edition}:${x.slot}` : x.edition,
			message: x.message,
		});
	}

	if (!guards.realBootGuard.ok) {
		findings.push({
			section: 'guards',
			kind: 'real_boot_guard_failed',
			severity: 'critical',
			target: 'tooling/verify-real-boot-and-menu-cache.mjs',
			message: guards.realBootGuard.error || `Exited with status ${guards.realBootGuard.exitCode}`,
		});
	}
	if (!guards.portVerification.ok) {
		if (guards.portVerification.error) {
			findings.push({
				section: 'guards',
				kind: 'verify_port_error',
				severity: 'critical',
				target: 'tooling/port-pipeline/verify-port.mjs',
				message: guards.portVerification.error,
			});
		}
		for (const f of guards.portVerification.antiFakeShortcutFindings) {
			findings.push({
				section: 'guards',
				kind: f.kind || 'anti_fake_shortcut',
				severity: f.severity || 'high',
				target: `${f.file || 'unknown'}:${f.line || 0}`,
				message: f.message || 'Anti-fake-shortcut finding',
			});
		}
	}

	for (const iss of sounds.issues) {
		findings.push({
			section: 'sounds',
			kind: iss.kind,
			severity: iss.severity,
			target: iss.target,
			message: iss.message,
		});
	}

	return findings;
}

function pad(str, len) {
	const s = String(str);
	return s.length >= len ? s : s + ' '.repeat(len - s.length);
}

function printScorecard(report, outPath) {
	const sev = report.summary.bySeverity;
	const verdict = report.ok ? 'PASS (0 CRITICAL/HIGH IRREGULARITIES)' : 'FAIL (IRREGULARITIES DETECTED)';
	const bar = '='.repeat(88);
	const sub = '-'.repeat(88);

	console.log(bar);
	console.log(`VIBEDOS SYSTEM-WIDE IRREGULARITY AUDIT SCORECARD: ${verdict}`);
	console.log(bar);
	console.log(
		`Totals: ${report.summary.totalFindings} findings | ` +
		`CRITICAL: ${sev.critical} | HIGH: ${sev.high} | MEDIUM: ${sev.medium} | LOW: ${sev.low}`
	);
	console.log('');

	// Section 1
	const b = report.sections.bitmaps;
	console.log('[1] BITMAP & CROSS-ERA ICON IRREGULARITIES');
	console.log(sub);
	console.log(`Scanned PNGs:                ${b.totalScanned}`);
	console.log(`Corrupt PNGs:                ${b.corruptPngs.length}`);
	console.log(`Undersized (<16x16):         ${b.undersizedIcons.length}`);
	console.log(`Filename/Dim Mismatches:     ${b.dimensionMismatches.length}`);
	console.log(`Opaque-Corner Cutouts:       ${b.opaqueCornerCutouts.length}`);
	console.log(`Dark Silhouettes (>85%):     ${b.darkSilhouettes.length}`);
	console.log(`Modern Cross-Era Duplicates: ${b.modernCrossEraDuplicates.length}`);
	console.log(`Classic 9x/2k Shared Icons:  ${b.classicCrossEraDuplicatesCount} (informational)`);

	if (b.corruptPngs.length > 0) {
		console.log('  Corrupt PNGs:');
		for (const x of b.corruptPngs.slice(0, 15)) {
			console.log(`    [CRIT] ${x.relPath}: ${x.error}`);
		}
	}
	if (b.undersizedIcons.length > 0) {
		console.log('  Undersized Icons:');
		for (const x of b.undersizedIcons.slice(0, 15)) {
			console.log(`    [HIGH] ${x.relPath} (${x.width}x${x.height})`);
		}
	}
	if (b.opaqueCornerCutouts.length > 0) {
		console.log('  Opaque-Corner Cutouts:');
		for (const x of b.opaqueCornerCutouts.slice(0, 20)) {
			console.log(`    [HIGH] ${x.relPath} (${x.width}x${x.height}, rgb(${x.cornerRgb.join(',')}), border=${x.borderMatchPct}%)`);
		}
		if (b.opaqueCornerCutouts.length > 20) {
			console.log(`    ... and ${b.opaqueCornerCutouts.length - 20} more in JSON report`);
		}
	}
	if (b.darkSilhouettes.length > 0) {
		console.log('  Dark Silhouettes (>85% dark visible pixels):');
		for (const x of b.darkSilhouettes.slice(0, 20)) {
			console.log(`    [MED]  ${x.relPath} (${x.width}x${x.height}, dark=${x.darkPct}%)`);
		}
		if (b.darkSilhouettes.length > 20) {
			console.log(`    ... and ${b.darkSilhouettes.length - 20} more in JSON report`);
		}
	}
	if (b.modernCrossEraDuplicates.length > 0) {
		console.log('  Modern Cross-Era SHA-256 Duplicates:');
		for (const x of b.modernCrossEraDuplicates.slice(0, 25)) {
			console.log(`    [HIGH] [${x.eras.join(' == ')}] ${x.files.join(' | ')}`);
		}
		if (b.modernCrossEraDuplicates.length > 25) {
			console.log(`    ... and ${b.modernCrossEraDuplicates.length - 25} more in JSON report`);
		}
	}
	console.log('');

	// Section 2
	console.log('[2] CANONICAL TASKBAR ICONS & NO INVENTED IDLE BUTTON BACKGROUNDS');
	console.log(sub);
	console.log(
		`${pad('Edition', 16)} | ${pad('Source', 23)} | ${pad('Res', 9)} | ${pad('Start', 5)} | ${pad('Pinned', 6)} | ${pad('IdleBg', 6)} | Status`
	);
	console.log(
		`${'-'.repeat(16)}-+-${'-'.repeat(23)}-+-${'-'.repeat(9)}-+-${'-'.repeat(5)}-+-${'-'.repeat(6)}-+-${'-'.repeat(6)}-+--------`
	);
	for (const ed of report.sections.taskbars.editions) {
		const status = ed.issues.length === 0 ? 'OK' : `FAIL (${ed.issues.length})`;
		console.log(
			`${pad(ed.label, 16)} | ${pad(ed.source, 23)} | ${pad(ed.resolution, 9)} | ` +
			`${pad(ed.startPresent ? 'OK' : 'MISS', 5)} | ` +
			`${pad(`${ed.pinnedPresent}/${ed.pinnedExpected}`, 6)} | ` +
			`${pad(ed.enforceNoIdleBg ? String(ed.inventedBgCount) : 'n/a', 6)} | ${status}`
		);
	}
	if (report.sections.taskbars.issues.length > 0) {
		console.log('  Taskbar Issues:');
		for (const iss of report.sections.taskbars.issues) {
			console.log(`    [${iss.severity.toUpperCase()}] ${iss.message}`);
		}
	}
	console.log('');

	// Section 3
	const g = report.sections.guards;
	console.log('[3] ANTI-FAKE-SHORTCUT & REAL BOOT GUARD');
	console.log(sub);
	console.log(
		`verify-real-boot-and-menu-cache.mjs: ${g.realBootGuard.ok ? 'PASS' : 'FAIL'} ` +
		`(runtimeGuard=${g.realBootGuard.checks?.runtimeGuard?.passed ?? 0} passed, ` +
		`vibe-wasm issues=${g.realBootGuard.checks?.vibeWasmNoFakeFallbacks?.issues?.length ?? 'n/a'}, ` +
		`vibe-box issues=${g.realBootGuard.checks?.vibeBoxNoFakeFallbacks?.issues?.length ?? 'n/a'})`
	);
	console.log(
		`port-pipeline/verify-port.mjs:       ${g.portVerification.ok ? 'PASS' : 'FAIL'} ` +
		`(anti-fake-shortcut findings=${g.portVerification.antiFakeShortcutFindingsCount})`
	);
	console.log('');

	// Section 4
	const s = report.sections.sounds;
	console.log('[4] WINDOWS REAL SOUND MANIFEST & RIFF WAVE INTEGRITY');
	console.log(sub);
	console.log(`Manifest:                    ${s.manifestPath} (${s.manifestOk ? 'PASS' : 'FAIL'})`);
	console.log(`Editions Covered:            ${s.coveredEditions}/${s.expectedEditions}`);
	console.log(`Sound Event Mappings:        ${s.totalEventMappings}`);
	console.log(`Valid RIFF WAVE Files:       ${s.validWaveFiles}/${s.uniqueFilesChecked}`);
	console.log(`Missing Sound Files:         ${s.missingFiles.length}`);
	console.log(`Invalid RIFF WAVE Files:     ${s.invalidWaveFiles.length}`);
	console.log(`Manifest Metadata Mismatch:  ${s.manifestMismatches.length}`);
	if (s.issues.length > 0) {
		console.log('  Sound Issues:');
		for (const iss of s.issues.slice(0, 20)) {
			console.log(`    [${iss.severity.toUpperCase()}] ${iss.message}`);
		}
		if (s.issues.length > 20) {
			console.log(`    ... and ${s.issues.length - 20} more in JSON report`);
		}
	}
	console.log('');
	console.log(bar);
	console.log(`Full JSON report written to: ${outPath}`);
	console.log(bar);
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	const bitmaps = auditBitmaps();
	const taskbars = auditTaskbars(opts);
	const guards = runSubAudits();
	const sounds = auditWindowsRealSounds();
	const findings = buildUnifiedFindings(bitmaps, taskbars, guards, sounds);

	const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
	for (const f of findings) {
		if (f.severity in bySeverity) bySeverity[f.severity]++;
		else bySeverity.low++;
	}

	const ok = bySeverity.critical === 0 && bySeverity.high === 0;
	const report = {
		generatedAt: new Date().toISOString(),
		repoRoot: REPO_ROOT,
		ok,
		summary: {
			totalFindings: findings.length,
			bySeverity,
		},
		sections: {
			bitmaps,
			taskbars,
			guards,
			sounds,
		},
		findings,
	};

	fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

	if (opts.jsonOnly) {
		console.log(JSON.stringify(report, null, 2));
	} else {
		printScorecard(report, opts.outPath);
	}
}

main();
