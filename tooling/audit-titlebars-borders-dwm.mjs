#!/usr/bin/env node
// Titlebar, Border, Outline & DWM Pixel Fidelity Auditor.
// Captures desktop and open-window states via vibebox --engine=native across
// representative Windows editions and audits pixel-level graphical fidelity.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";

const VIBEBOX_BIN = "/home/dev/.local/bin/vibebox";
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const REPLAY_INDEX_PATH = path.join(REPO_ROOT, "replays", "index.json");
const OUT_JSON_PATH = "/tmp/titlebar-dwm-audit.json";

const EDITIONS = [
	{
		preset: "win31",
		replayId: "win31",
		label: "Windows 3.1",
		expectedDwm: false,
		hasTaskbar: false,
		expectedTaskbarH: 0,
		expectedTitlebarH: 20,
		noTaskMgrOnDesktop: false,
		startCentered: false,
		classicSelection: false,
	},
	{
		preset: "win95",
		replayId: "win95",
		label: "Windows 95",
		expectedDwm: false,
		hasTaskbar: true,
		expectedTaskbarH: 28,
		expectedTitlebarH: 18,
		noTaskMgrOnDesktop: false,
		startCentered: false,
		classicSelection: true,
	},
	{
		preset: "win2k",
		replayId: "win2k",
		label: "Windows 2000",
		expectedDwm: false,
		hasTaskbar: true,
		expectedTaskbarH: 28,
		expectedTitlebarH: 18,
		noTaskMgrOnDesktop: false,
		startCentered: false,
		classicSelection: true,
	},
	{
		preset: "winxp",
		replayId: "winxp",
		label: "Windows XP",
		expectedDwm: false,
		hasTaskbar: true,
		expectedTaskbarH: 30,
		expectedTitlebarH: 26,
		noTaskMgrOnDesktop: false,
		startCentered: false,
		classicSelection: false,
	},
	{
		preset: "tiny7",
		replayId: "win7",
		label: "Windows 7",
		expectedDwm: true,
		hasTaskbar: true,
		expectedTaskbarH: 40,
		expectedTitlebarH: 28,
		noTaskMgrOnDesktop: true,
		startCentered: false,
		classicSelection: false,
	},
	{
		preset: "tiny81",
		replayId: "win81",
		label: "Windows 8.1",
		expectedDwm: true,
		hasTaskbar: true,
		expectedTaskbarH: 40,
		expectedTitlebarH: 28,
		noTaskMgrOnDesktop: true,
		startCentered: false,
		classicSelection: false,
	},
	{
		preset: "tiny10",
		replayId: "win10",
		label: "Windows 10",
		expectedDwm: true,
		hasTaskbar: true,
		expectedTaskbarH: 40,
		expectedTitlebarH: 32,
		noTaskMgrOnDesktop: true,
		startCentered: false,
		classicSelection: false,
	},
	{
		preset: "tiny11",
		replayId: "win11",
		label: "Windows 11",
		expectedDwm: true,
		hasTaskbar: true,
		expectedTaskbarH: 48,
		expectedTitlebarH: 32,
		noTaskMgrOnDesktop: true,
		startCentered: true,
		classicSelection: false,
	},
];

// ---------------------------------------------------------------------------
// Minimal pure-Node PNG decoder (8-bit RGB / RGBA / Grayscale, filter 0..4)
// ---------------------------------------------------------------------------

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
	const idatChunks = [];
	let offset = 8;

	while (offset < buf.length) {
		const len = buf.readUInt32BE(offset);
		const type = buf.toString("ascii", offset + 4, offset + 8);
		const dataStart = offset + 8;
		const dataEnd = dataStart + len;
		if (type === "IHDR") {
			width = buf.readUInt32BE(dataStart);
			height = buf.readUInt32BE(dataStart + 4);
			bitDepth = buf[dataStart + 8];
			colorType = buf[dataStart + 9];
		} else if (type === "IDAT") {
			idatChunks.push(buf.subarray(dataStart, dataEnd));
		} else if (type === "IEND") {
			break;
		}
		offset = dataEnd + 4;
	}

	if (bitDepth !== 8) {
		throw new Error(`Unsupported PNG bitDepth ${bitDepth} in ${filePath}`);
	}
	const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
	if (bpp === 0) {
		throw new Error(`Unsupported PNG colorType ${colorType} in ${filePath}`);
	}

	const raw = zlib.inflateSync(Buffer.concat(idatChunks));
	const stride = width * bpp;
	const recon = Buffer.allocUnsafe(height * stride);

	for (let y = 0; y < height; y++) {
		const rowIn = y * (stride + 1);
		const filter = raw[rowIn];
		const rowOut = y * stride;
		for (let x = 0; x < stride; x++) {
			const val = raw[rowIn + 1 + x];
			const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
			const b = y > 0 ? recon[rowOut - stride + x] : 0;
			const c = x >= bpp && y > 0 ? recon[rowOut - stride + x - bpp] : 0;
			let out = val;
			if (filter === 1) out = (val + a) & 0xff;
			else if (filter === 2) out = (val + b) & 0xff;
			else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) out = (val + paethPredictor(a, b, c)) & 0xff;
			recon[rowOut + x] = out;
		}
	}

	const rgba = new Uint8Array(width * height * 4);
	if (bpp === 4) {
		rgba.set(recon);
	} else if (bpp === 3) {
		for (let i = 0, j = 0; i < width * height; i++, j += 3) {
			const k = i * 4;
			rgba[k] = recon[j];
			rgba[k + 1] = recon[j + 1];
			rgba[k + 2] = recon[j + 2];
			rgba[k + 3] = 255;
		}
	} else {
		for (let i = 0; i < width * height; i++) {
			const v = recon[i];
			const k = i * 4;
			rgba[k] = v;
			rgba[k + 1] = v;
			rgba[k + 2] = v;
			rgba[k + 3] = 255;
		}
	}

	return { width, height, data: rgba };
}

// ---------------------------------------------------------------------------
// Pixel math helpers
// ---------------------------------------------------------------------------

function getPx(img, x, y) {
	const cx = Math.max(0, Math.min(img.width - 1, x | 0));
	const cy = Math.max(0, Math.min(img.height - 1, y | 0));
	const i = (cy * img.width + cx) * 4;
	return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

function rgbDist(a, b) {
	return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

function srgbToLinear(c) {
	const v = c / 255;
	return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function relLum(rgb) {
	return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

function contrastRatio(rgb1, rgb2) {
	const l1 = relLum(rgb1);
	const l2 = relLum(rgb2);
	const hi = Math.max(l1, l2);
	const lo = Math.min(l1, l2);
	return (hi + 0.05) / (lo + 0.05);
}

function avgRgb(img, x0, y0, x1, y1) {
	let r = 0;
	let g = 0;
	let b = 0;
	let n = 0;
	const sx0 = Math.max(0, x0 | 0);
	const sy0 = Math.max(0, y0 | 0);
	const sx1 = Math.min(img.width - 1, x1 | 0);
	const sy1 = Math.min(img.height - 1, y1 | 0);
	for (let y = sy0; y <= sy1; y++) {
		for (let x = sx0; x <= sx1; x++) {
			const i = (y * img.width + x) * 4;
			r += img.data[i];
			g += img.data[i + 1];
			b += img.data[i + 2];
			n++;
		}
	}
	if (n === 0) return [0, 0, 0];
	return [r / n, g / n, b / n];
}

function hexOf(rgb) {
	const h = (v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");
	return `#${h(rgb[0])}${h(rgb[1])}${h(rgb[2])}`;
}

function isNearColor(rgb, target, tol) {
	return rgbDist(rgb, target) <= tol;
}

// ---------------------------------------------------------------------------
// Subprocess capture runner
// ---------------------------------------------------------------------------

function runVibebox(args) {
	return new Promise((resolve, reject) => {
		const proc = spawn(VIBEBOX_BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		proc.stdout.on("data", (d) => {
			stdout += d.toString();
		});
		proc.stderr.on("data", (d) => {
			stderr += d.toString();
		});
		proc.on("error", reject);
		proc.on("close", (code) => {
			if (code !== 0) {
				reject(new Error(`vibebox exited ${code}: ${stderr || stdout}`));
			} else {
				resolve({ stdout, stderr });
			}
		});
	});
}

async function captureEdition(spec, tmpDir) {
	const deskPath = path.join(tmpDir, `${spec.preset}-desk.png`);
	const winPath = path.join(tmpDir, `${spec.preset}-win.png`);
	const t0 = Date.now();

	if (spec.preset === "win31") {
		await runVibebox([
			"run",
			"--engine=native",
			spec.preset,
			"--frames",
			"2",
			"--png",
			deskPath,
		]);
		return { deskPath, winPath: deskPath, elapsedMs: Date.now() - t0 };
	}

	await runVibebox([
		"run",
		"--engine=native",
		spec.preset,
		"--frames",
		"2",
		"--png",
		deskPath,
		"--abs",
		"48,35,1",
		"--frames",
		"1",
		"--abs",
		"48,35,0",
		"--frames",
		"1",
		"--abs",
		"48,35,1",
		"--frames",
		"1",
		"--abs",
		"48,35,0",
		"--frames",
		"1",
		"--abs",
		"512,384,0",
		"--frames",
		"2",
		"--png",
		winPath,
	]);
	return { deskPath, winPath, elapsedMs: Date.now() - t0 };
}

// ---------------------------------------------------------------------------
// Replay metadata loader
// ---------------------------------------------------------------------------

function loadReplaySpecs() {
	const indexData = JSON.parse(fs.readFileSync(REPLAY_INDEX_PATH, "utf8"));
	const byEdition = new Map();
	for (const entry of indexData.editions || []) {
		let bootEdition = null;
		const bootFile = entry.files && entry.files["boot-sequence.replay.json"]?.path;
		if (bootFile && fs.existsSync(bootFile)) {
			try {
				const bootData = JSON.parse(fs.readFileSync(bootFile, "utf8"));
				bootEdition = bootData.edition || null;
			} catch {
				bootEdition = null;
			}
		}
		byEdition.set(entry.edition, { indexEntry: entry, bootEdition });
	}
	return byEdition;
}

// ---------------------------------------------------------------------------
// Audit 1: Desktop icon label contrast, left-edge clipping, selection geometry
// ---------------------------------------------------------------------------

function auditDesktopIconsWin31(deskImg) {
	const findings = [];
	const metrics = {};
	const NAVY = [0, 0, 128];

	// Locate the active icon selection highlight inside Program Manager's Main group
	// (below the Main group titlebar, roughly y=225..310, x=155..320).
	let minX = deskImg.width;
	let maxX = -1;
	let minY = deskImg.height;
	let maxY = -1;
	let navyCount = 0;
	for (let y = 225; y <= 310; y++) {
		for (let x = 155; x <= 320; x++) {
			const px = getPx(deskImg, x, y);
			if (isNearColor(px, NAVY, 12)) {
				navyCount++;
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			}
		}
	}

	if (navyCount < 40) {
		findings.push({
			severity: "WARN",
			category: "icon_selection",
			message: "Win 3.1 Main group active icon selection highlight not found",
			coords: { x0: 155, y0: 225, x1: 320, y1: 310 },
		});
		return { status: "WARN", findings, metrics };
	}

	// Measure bright text pixels inside the navy selection box.
	let textMinX = maxX;
	let textMaxX = minX;
	let textMinY = maxY;
	let textMaxY = minY;
	let textPxCount = 0;
	for (let y = minY; y <= maxY; y++) {
		for (let x = minX; x <= maxX; x++) {
			const px = getPx(deskImg, x, y);
			if (relLum(px) > 0.35) {
				textPxCount++;
				if (x < textMinX) textMinX = x;
				if (x > textMaxX) textMaxX = x;
				if (y < textMinY) textMinY = y;
				if (y > textMaxY) textMaxY = y;
			}
		}
	}

	const selW = maxX - minX + 1;
	const selH = maxY - minY + 1;
	const textW = textPxCount > 0 ? textMaxX - textMinX + 1 : 0;
	const textH = textPxCount > 0 ? textMaxY - textMinY + 1 : 0;
	const leftPad = textPxCount > 0 ? textMinX - minX : 0;
	const rightPad = textPxCount > 0 ? maxX - textMaxX : 0;
	const horizAsymmetry = Math.abs(rightPad - leftPad);

	metrics.selectionRect = { x0: minX, y0: minY, x1: maxX, y1: maxY, w: selW, h: selH };
	metrics.selectionTextRect = { x0: textMinX, y0: textMinY, x1: textMaxX, y1: textMaxY, w: textW, h: textH };
	metrics.leftPadPx = leftPad;
	metrics.rightPadPx = rightPad;

	if (rightPad > 8 || leftPad > 8 || horizAsymmetry > 6) {
		findings.push({
			severity: "FAIL",
			category: "icon_selection",
			message: `Oversized/misaligned Win 3.1 selection highlight (box ${selW}x${selH} vs text ${textW}x${textH}, leftPad=${leftPad}px, rightPad=${rightPad}px)`,
			coords: { x0: minX, y0: minY, x1: maxX, y1: maxY },
		});
	}

	// Check label contrast for the active label (white on #000080).
	const contrast = contrastRatio([255, 255, 255], NAVY);
	metrics.activeLabelContrast = Number(contrast.toFixed(2));

	const status = findings.some((f) => f.severity === "FAIL")
		? "FAIL"
		: findings.some((f) => f.severity === "WARN")
			? "WARN"
			: "PASS";
	return { status, findings, metrics };
}

function detectDesktopIconSlots(deskImg) {
	// Dynamically locate desktop icon clusters in column x=22..76 (top 5 slots live in y=6..450)
	// by comparing local edge energy against the clear wallpaper column x=132..186.
	const maxY = Math.min(450, deskImg.height - 64);
	const rowActive = new Uint8Array(maxY);

	for (let y = 6; y < maxY; y++) {
		let iconEdge = 0;
		let refEdge = 0;
		for (let x = 22; x <= 76; x++) {
			const c = getPx(deskImg, x, y);
			const cx = getPx(deskImg, x + 1, y);
			const cy = getPx(deskImg, x, y + 1);
			iconEdge += rgbDist(c, cx) + rgbDist(c, cy);

			const r = getPx(deskImg, x + 110, y);
			const rxx = getPx(deskImg, x + 111, y);
			const ryy = getPx(deskImg, x + 110, y + 1);
			refEdge += rgbDist(r, rxx) + rgbDist(r, ryy);
		}
		const edgeDelta = (iconEdge - refEdge) / 55;
		if (edgeDelta > 5) {
			rowActive[y] = 1;
		}
	}

	// Merge small internal gaps (<= 11px between 32px glyph and label below) into icon clusters.
	const rawRuns = [];
	let start = -1;
	let gap = 0;
	for (let y = 6; y < maxY; y++) {
		if (rowActive[y]) {
			if (start < 0) start = y;
			gap = 0;
		} else if (start >= 0) {
			gap++;
			if (gap > 11) {
				const end = y - gap;
				if (end - start >= 36) {
					rawRuns.push({ y0: start, y1: end });
				}
				start = -1;
				gap = 0;
			}
		}
	}
	if (start >= 0) {
		const end = maxY - 1 - gap;
		if (end - start >= 36) rawRuns.push({ y0: start, y1: end });
	}

	const slots = [];
	for (const run of rawRuns) {
		// Filter out wallpaper creases that lack a bright icon label in the lower half.
		const labelY0 = Math.min(run.y1 - 8, run.y0 + 34);
		const labelY1 = Math.min(maxY - 1, run.y1 + 2);
		let brightLabelPx = 0;
		for (let y = labelY0; y <= labelY1; y++) {
			for (let x = 14; x <= 84; x++) {
				const px = getPx(deskImg, x, y);
				if (relLum(px) > 0.55) brightLabelPx++;
			}
		}
		if (brightLabelPx < 10) continue;

		// Count bright green CRT/graph pixels in the glyph region (top 38px of cluster).
		let greenMonitorPx = 0;
		for (let y = run.y0; y <= Math.min(run.y1, run.y0 + 38); y++) {
			for (let x = 24; x <= 72; x++) {
				const c = getPx(deskImg, x, y);
				if (c[1] > 115 && c[1] - c[0] > 35 && c[1] - c[2] > 35) {
					greenMonitorPx++;
				}
			}
		}
		slots.push({
			slotIdx: slots.length,
			present: true,
			rect: { x0: 10, y0: run.y0, x1: 86, y1: run.y1 },
			labelRect: { x0: 10, y0: labelY0, x1: 86, y1: labelY1 },
			greenMonitorPx,
		});
	}
	return slots;
}

function auditDesktopIconsModern(spec, deskImg, winImg) {
	const findings = [];
	const metrics = {};

	const slots = detectDesktopIconSlots(deskImg);
	const activeSlots = slots.filter((s) => s.present);
	metrics.detectedIconCount = activeSlots.length;
	metrics.slots = slots.map((s) => ({
		slot: s.slotIdx,
		y0: s.rect.y0,
		y1: s.rect.y1,
		greenMonitorPx: s.greenMonitorPx,
	}));

	// 1. Left-edge clipping check at x=0 inside detected icon label bands.
	// Require white/bright text-like pixel at x=0 that breaks vertical continuity
	// (so diagonal wallpaper stripes at x=0 do not false-positive).
	const clippedRows = [];
	for (const slot of activeSlots) {
		for (let y = slot.labelRect.y0; y <= slot.labelRect.y1; y++) {
			const p0 = getPx(deskImg, 0, y);
			const pUp = getPx(deskImg, 0, Math.max(0, y - 3));
			const pDn = getPx(deskImg, 0, Math.min(deskImg.height - 1, y + 3));
			const isBrightNeutral = relLum(p0) > 0.65 && Math.max(...p0) - Math.min(...p0) < 40;
			if (isBrightNeutral && rgbDist(p0, pUp) > 85 && rgbDist(p0, pDn) > 85) {
				clippedRows.push(y);
			}
		}
	}
	metrics.leftEdgeClippedRows = clippedRows.length;
	if (clippedRows.length >= 3) {
		findings.push({
			severity: "FAIL",
			category: "icon_clipping",
			message: `Desktop icon/label clipped at left edge x=0 (${clippedRows.length} rows)`,
			coords: { x: 0, y0: clippedRows[0], y1: clippedRows[clippedRows.length - 1] },
		});
	}

	// 2. Desktop icon label contrast against wallpaper background.
	const labelContrasts = [];
	for (const slot of activeSlots) {
		const ly0 = slot.labelRect.y0;
		const ly1 = slot.labelRect.y1;
		// Reference wallpaper color from adjacent clear columns just left/right of label.
		const bgRgb = avgRgb(deskImg, 108, ly0, 132, ly1);
		// Find brightest text pixels (top 2.5% luminance) inside the label box.
		const lums = [];
		for (let y = ly0; y <= ly1; y++) {
			for (let x = 10; x <= 86; x++) {
				const px = getPx(deskImg, x, y);
				lums.push({ lum: relLum(px), rgb: px });
			}
		}
		lums.sort((a, b) => b.lum - a.lum);
		const topN = Math.max(8, Math.floor(lums.length * 0.025));
		let fr = 0;
		let fg = 0;
		let fb = 0;
		for (let i = 0; i < topN; i++) {
			fr += lums[i].rgb[0];
			fg += lums[i].rgb[1];
			fb += lums[i].rgb[2];
		}
		const fgRgb = [fr / topN, fg / topN, fb / topN];
		const cr = contrastRatio(fgRgb, bgRgb);
		labelContrasts.push({
			slot: slot.slotIdx,
			contrast: Number(cr.toFixed(2)),
			bgHex: hexOf(bgRgb),
			fgHex: hexOf(fgRgb),
			coords: { x0: 10, y0: ly0, x1: 86, y1: ly1 },
		});
	}

	const minContrastEntry = labelContrasts.reduce(
		(acc, cur) => (!acc || cur.contrast < acc.contrast ? cur : acc),
		null,
	);
	metrics.minLabelContrast = minContrastEntry ? minContrastEntry.contrast : null;
	metrics.labelContrasts = labelContrasts;

	if (minContrastEntry && minContrastEntry.contrast < 2.2) {
		findings.push({
			severity: "FAIL",
			category: "icon_contrast",
			message: `Low desktop icon label contrast ${minContrastEntry.contrast}:1 (${minContrastEntry.fgHex} on ${minContrastEntry.bgHex}) at slot ${minContrastEntry.slot}`,
			coords: minContrastEntry.coords,
		});
	} else if (minContrastEntry && minContrastEntry.contrast < 2.8) {
		findings.push({
			severity: "WARN",
			category: "icon_contrast",
			message: `Borderline desktop icon label contrast ${minContrastEntry.contrast}:1 (${minContrastEntry.fgHex} on ${minContrastEntry.bgHex}) at slot ${minContrastEntry.slot}`,
			coords: minContrastEntry.coords,
		});
	}

	// 3. Selection highlight geometry (from winImg where icon 0 was clicked).
	if (winImg && winImg !== deskImg) {
		let selMinX = winImg.width;
		let selMaxX = -1;
		let selMinY = winImg.height;
		let selMaxY = -1;
		let diffCount = 0;
		for (let y = 2; y <= 105; y++) {
			for (let x = 0; x <= 96; x++) {
				const d = rgbDist(getPx(deskImg, x, y), getPx(winImg, x, y));
				if (d > 22) {
					diffCount++;
					if (x < selMinX) selMinX = x;
					if (x > selMaxX) selMaxX = x;
					if (y < selMinY) selMinY = y;
					if (y > selMaxY) selMaxY = y;
				}
			}
		}

		if (diffCount > 40) {
			const selW = selMaxX - selMinX + 1;
			const selH = selMaxY - selMinY + 1;
			metrics.selectionHighlight = { x0: selMinX, y0: selMinY, x1: selMaxX, y1: selMaxY, w: selW, h: selH };

			if (selMinX === 0) {
				findings.push({
					severity: "WARN",
					category: "icon_selection",
					message: `Icon selection highlight touches left viewport edge x=0`,
					coords: { x0: selMinX, y0: selMinY, x1: selMaxX, y1: selMaxY },
				});
			}

			// Classic Win95/Win2k: check if navy label highlight box is oversized vertically
			// compared to the actual white text pixels inside its interior (excluding the 1px focus border).
			if (spec.classicSelection) {
				let nMinY = selMaxY;
				let nMaxY = selMinY;
				let nCount = 0;
				for (let y = Math.max(40, selMinY); y <= selMaxY; y++) {
					for (let x = selMinX; x <= selMaxX; x++) {
						const px = getPx(winImg, x, y);
						if (px[2] > 90 && px[0] < 35 && px[1] < 55) {
							nCount++;
							if (y < nMinY) nMinY = y;
							if (y > nMaxY) nMaxY = y;
						}
					}
				}
				let tMinY = nMaxY;
				let tMaxY = nMinY;
				let tCount = 0;
				for (let y = nMinY + 2; y <= nMaxY - 2; y++) {
					for (let x = selMinX + 2; x <= selMaxX - 2; x++) {
						const px = getPx(winImg, x, y);
						if (relLum(px) > 0.45) {
							tCount++;
							if (y < tMinY) tMinY = y;
							if (y > tMaxY) tMaxY = y;
						}
					}
				}
				if (nCount > 60 && tCount > 15) {
					const boxH = nMaxY - nMinY + 1;
					const textH = tMaxY - tMinY + 1;
					const bottomExcess = nMaxY - tMaxY;
					metrics.classicSelectionBoxH = boxH;
					metrics.classicSelectionTextH = textH;
					metrics.classicSelectionBottomExcessPx = bottomExcess;
					if (bottomExcess > 10) {
						findings.push({
							severity: "WARN",
							category: "icon_selection",
							message: `Classic label selection box extends ${bottomExcess}px below text (boxH=${boxH}px vs textH=${textH}px)`,
							coords: { x0: selMinX, y0: nMinY, x1: selMaxX, y1: nMaxY },
						});
					}
				}
			}
		}
	}

	const status = findings.some((f) => f.severity === "FAIL")
		? "FAIL"
		: findings.some((f) => f.severity === "WARN")
			? "WARN"
			: "PASS";
	return { status, findings, metrics, slots };
}

// ---------------------------------------------------------------------------
// Audit 2: Taskbar border crispness, color smoothness, Start & clock
// ---------------------------------------------------------------------------

function auditTaskbar(spec, deskImg) {
	const findings = [];
	const metrics = {};

	if (!spec.hasTaskbar) {
		// Win 3.1 should have no bottom taskbar (desktop gray #c0c0c0 across bottom).
		const avgBot = avgRgb(deskImg, 100, deskImg.height - 20, deskImg.width - 100, deskImg.height - 4);
		metrics.bottomBandHex = hexOf(avgBot);
		return { status: "PASS", findings, metrics };
	}

	const H = deskImg.height;
	const W = deskImg.width;
	const yTop = H - spec.expectedTaskbarH;

	// 1. Check 1px top bevel / divider crispness across clean open taskbar span.
	// Avoid Win 11 centered icons (x=300..700) and Win 10 search+pinned icons (x=0..530).
	const spanX0 = spec.startCentered ? 80 : spec.preset === "tiny10" ? 560 : 420;
	const spanX1 = spec.startCentered ? 240 : spec.preset === "tiny10" ? 760 : 680;

	const rowAbove = avgRgb(deskImg, spanX0, yTop - 2, spanX1, yTop - 1);
	const rowEdge0 = avgRgb(deskImg, spanX0, yTop, spanX1, yTop);
	const rowEdge1 = avgRgb(deskImg, spanX0, yTop + 1, spanX1, yTop + 1);
	const rowBody = avgRgb(deskImg, spanX0, yTop + 4, spanX1, yTop + 8);

	const edgeJumpAbove = rgbDist(rowEdge0, rowAbove);
	const bevelJumpBody = Math.max(rgbDist(rowEdge0, rowBody), rgbDist(rowEdge1, rowBody));

	metrics.yTop = yTop;
	metrics.topEdgeHex = hexOf(rowEdge0);
	metrics.bodyHex = hexOf(rowBody);
	metrics.edgeJumpAbove = Number(edgeJumpAbove.toFixed(1));
	metrics.bevelJumpBody = Number(bevelJumpBody.toFixed(1));

	if (edgeJumpAbove < 12 && bevelJumpBody < 12) {
		findings.push({
			severity: "FAIL",
			category: "taskbar_border",
			message: `Taskbar top 1px border at y=${yTop} lacks crisp separation (edgeJump=${edgeJumpAbove.toFixed(1)}, bevelJump=${bevelJumpBody.toFixed(1)})`,
			coords: { x0: spanX0, y: yTop, x1: spanX1 },
		});
	} else if (bevelJumpBody < 8) {
		findings.push({
			severity: "WARN",
			category: "taskbar_border",
			message: `Taskbar top 1px bevel/hairline at y=${yTop} has low contrast against body (delta=${bevelJumpBody.toFixed(1)})`,
			coords: { x0: spanX0, y: yTop, x1: spanX1 },
		});
	}

	// 2. Color shift smoothness along open horizontal taskbar band (detect unintended seams).
	const midY = yTop + Math.floor(spec.expectedTaskbarH / 2);
	let maxHorizJump = 0;
	let maxHorizJumpX = spanX0;
	for (let x = spanX0; x < spanX1; x++) {
		const d = rgbDist(getPx(deskImg, x, midY), getPx(deskImg, x + 1, midY));
		if (d > maxHorizJump) {
			maxHorizJump = d;
			maxHorizJumpX = x;
		}
	}
	metrics.maxOpenBandHorizJump = maxHorizJump;
	if (maxHorizJump > 42) {
		findings.push({
			severity: "WARN",
			category: "taskbar_seam",
			message: `Abrupt horizontal color seam on open taskbar band (delta=${maxHorizJump} at x=${maxHorizJumpX}, y=${midY})`,
			coords: { x: maxHorizJumpX, y: midY },
		});
	}

	// 3. Start button alignment check.
	const startRect = spec.startCentered
		? { x0: 308, y0: yTop + 4, x1: 344, y1: H - 4 }
		: { x0: 0, y0: yTop + 1, x1: 95, y1: H - 2 };
	let startDiffPx = 0;
	for (let y = startRect.y0; y <= startRect.y1; y++) {
		for (let x = startRect.x0; x <= startRect.x1; x++) {
			if (rgbDist(getPx(deskImg, x, y), rowBody) > 25) startDiffPx++;
		}
	}
	metrics.startButtonPx = startDiffPx;
	if (startDiffPx < 80) {
		findings.push({
			severity: "FAIL",
			category: "taskbar_start",
			message: `Start button missing or misaligned in expected region (${startDiffPx} active px)`,
			coords: startRect,
		});
	}

	// 4. System tray clock readability check.
	const clockRect = { x0: W - 92, y0: yTop + 4, x1: W - 12, y1: H - 4 };
	const clockBg = avgRgb(deskImg, clockRect.x0, clockRect.y0, clockRect.x0 + 6, clockRect.y1);
	const clockBgLum = relLum(clockBg);
	const clockSamples = [];
	let clockInkPx = 0;
	for (let y = clockRect.y0; y <= clockRect.y1; y++) {
		for (let x = clockRect.x0; x <= clockRect.x1; x++) {
			const px = getPx(deskImg, x, y);
			const d = rgbDist(px, clockBg);
			if (d > 35) {
				clockInkPx++;
				clockSamples.push({ lum: relLum(px), rgb: px, diffLum: Math.abs(relLum(px) - clockBgLum) });
			}
		}
	}
	clockSamples.sort((a, b) => b.diffLum - a.diffLum);
	const topClockN = Math.max(6, Math.floor(clockSamples.length * 0.15));
	let clockContrast = 1.0;
	if (clockSamples.length >= 6) {
		let cr = 0;
		let cg = 0;
		let cb = 0;
		for (let i = 0; i < topClockN; i++) {
			cr += clockSamples[i].rgb[0];
			cg += clockSamples[i].rgb[1];
			cb += clockSamples[i].rgb[2];
		}
		clockContrast = contrastRatio([cr / topClockN, cg / topClockN, cb / topClockN], clockBg);
	}
	metrics.clockInkPx = clockInkPx;
	metrics.clockContrast = Number(clockContrast.toFixed(2));
	if (clockInkPx < 25) {
		findings.push({
			severity: "FAIL",
			category: "taskbar_clock",
			message: `System tray clock text not readable (${clockInkPx} ink px)`,
			coords: clockRect,
		});
	} else if (clockContrast < 3.0) {
		findings.push({
			severity: "WARN",
			category: "taskbar_clock",
			message: `Low system tray clock contrast (${clockContrast.toFixed(2)}:1)`,
			coords: clockRect,
		});
	}

	const status = findings.some((f) => f.severity === "FAIL")
		? "FAIL"
		: findings.some((f) => f.severity === "WARN")
			? "WARN"
			: "PASS";
	return { status, findings, metrics };
}

// ---------------------------------------------------------------------------
// Audit 3: No bogus desktop shortcuts (Task Manager must NOT be on desktop)
// ---------------------------------------------------------------------------

function auditBogusShortcuts(spec, slots) {
	const findings = [];
	const metrics = { checked: spec.noTaskMgrOnDesktop };
	if (!spec.noTaskMgrOnDesktop || !slots) {
		return { status: "PASS", findings, metrics };
	}

	// Win 7 / Win 8.1 / Win 10 / Win 11 default desktop has at most 4 icons
	// (Computer/This PC, Recycle Bin, Command Prompt, Notepad). Slot 4 (y=342..418)
	// is where a bogus Task Manager shortcut appears.
	const extraSlots = slots.filter((s) => s.slotIdx >= 4 && s.present);
	metrics.extraSlotCount = extraSlots.length;
	for (const s of extraSlots) {
		const isTaskMgrLike = s.greenMonitorPx >= 20;
		findings.push({
			severity: "FAIL",
			category: "bogus_shortcut",
			message: isTaskMgrLike
				? `Bogus Task Manager shortcut present on desktop at slot ${s.slotIdx} (greenMonitorPx=${s.greenMonitorPx})`
				: `Unexpected extra desktop shortcut present at slot ${s.slotIdx}`,
			coords: s.rect,
		});
	}

	return {
		status: findings.length > 0 ? "FAIL" : "PASS",
		findings,
		metrics,
	};
}

// ---------------------------------------------------------------------------
// Audit 4: Titlebar, Border, Outline & DWM Spec Verification
// ---------------------------------------------------------------------------

function auditTitlebarAndDwmWin31(spec, deskImg, replayInfo) {
	const findings = [];
	const metrics = {};
	const BLACK = [0, 0, 0];
	const NAVY = [0, 0, 128];

	// 1. Cross-check replays/index.json & boot-sequence.replay.json invariants.
	const idxDwm = replayInfo?.indexEntry?.dwmEnabled;
	const bootTb = replayInfo?.bootEdition?.titlebarHeight;
	const bootTaskbar = replayInfo?.bootEdition?.taskbarHeight;
	metrics.replayDwmEnabled = idxDwm;
	metrics.replayTitlebarHeight = bootTb;
	metrics.replayTaskbarHeight = bootTaskbar;

	if (idxDwm !== spec.expectedDwm) {
		findings.push({
			severity: "FAIL",
			category: "dwm_spec",
			message: `replays/index.json dwmEnabled=${idxDwm} does not match expected ${spec.expectedDwm}`,
			coords: null,
		});
	}

	// 2. Locate Program Manager outer 1px black border by scanning from desktop margins.
	const midX = Math.floor(deskImg.width / 2);
	const midY = Math.floor(deskImg.height / 2);
	let winY0 = -1;
	let winY1 = -1;
	let winX0 = -1;
	let winX1 = -1;
	for (let y = 10; y < midY; y++) {
		if (isNearColor(getPx(deskImg, midX, y), BLACK, 10)) {
			winY0 = y;
			break;
		}
	}
	for (let y = deskImg.height - 10; y > midY; y--) {
		if (isNearColor(getPx(deskImg, midX, y), BLACK, 10)) {
			winY1 = y;
			break;
		}
	}
	for (let x = 10; x < midX; x++) {
		if (isNearColor(getPx(deskImg, x, midY), BLACK, 10)) {
			winX0 = x;
			break;
		}
	}
	for (let x = deskImg.width - 10; x > midX; x--) {
		if (isNearColor(getPx(deskImg, x, midY), BLACK, 10)) {
			winX1 = x;
			break;
		}
	}

	metrics.programManagerRect = { x0: winX0, y0: winY0, x1: winX1, y1: winY1 };
	if (winX0 < 0 || winY0 < 0 || winX1 < 0 || winY1 < 0) {
		findings.push({
			severity: "FAIL",
			category: "win31_border",
			message: "Program Manager outer 1px black border not detected",
			coords: null,
		});
		return { status: "FAIL", findings, metrics };
	}

	// Verify continuous 1px black outer border along all 4 sides.
	let topBlackRatio = 0;
	let botBlackRatio = 0;
	let leftBlackRatio = 0;
	let rightBlackRatio = 0;
	const wSpan = winX1 - winX0 + 1;
	const hSpan = winY1 - winY0 + 1;
	for (let x = winX0; x <= winX1; x++) {
		if (isNearColor(getPx(deskImg, x, winY0), BLACK, 12)) topBlackRatio++;
		if (isNearColor(getPx(deskImg, x, winY1), BLACK, 12)) botBlackRatio++;
	}
	for (let y = winY0; y <= winY1; y++) {
		if (isNearColor(getPx(deskImg, winX0, y), BLACK, 12)) leftBlackRatio++;
		if (isNearColor(getPx(deskImg, winX1, y), BLACK, 12)) rightBlackRatio++;
	}
	topBlackRatio /= wSpan;
	botBlackRatio /= wSpan;
	leftBlackRatio /= hSpan;
	rightBlackRatio /= hSpan;
	metrics.outerBlackBorderRatios = {
		top: Number(topBlackRatio.toFixed(3)),
		bottom: Number(botBlackRatio.toFixed(3)),
		left: Number(leftBlackRatio.toFixed(3)),
		right: Number(rightBlackRatio.toFixed(3)),
	};
	if (Math.min(topBlackRatio, botBlackRatio, leftBlackRatio, rightBlackRatio) < 0.95) {
		findings.push({
			severity: "FAIL",
			category: "win31_border",
			message: `Program Manager 1px black outer border incomplete (min ratio ${Math.min(topBlackRatio, botBlackRatio, leftBlackRatio, rightBlackRatio).toFixed(2)})`,
			coords: { x0: winX0, y0: winY0, x1: winX1, y1: winY1 },
		});
	}

	// 3. Measure all #000080 navy titlebar bands in the top 60px of Program Manager.
	const bands = [];
	let curBand = null;
	for (let y = winY0 + 1; y <= winY0 + 60; y++) {
		let navyHits = 0;
		const sampleStart = winX0 + 30;
		const sampleEnd = winX1 - 60;
		for (let x = sampleStart; x <= sampleEnd; x++) {
			if (isNearColor(getPx(deskImg, x, y), NAVY, 12)) navyHits++;
		}
		const ratio = navyHits / Math.max(1, sampleEnd - sampleStart + 1);
		if (ratio > 0.7) {
			if (!curBand) curBand = { y0: y, y1: y, puritySum: ratio, rows: 1 };
			else {
				curBand.y1 = y;
				curBand.puritySum += ratio;
				curBand.rows++;
			}
		} else if (curBand) {
			bands.push({
				y0: curBand.y0,
				y1: curBand.y1,
				height: curBand.y1 - curBand.y0 + 1,
				navyPurity: Number((curBand.puritySum / curBand.rows).toFixed(3)),
			});
			curBand = null;
		}
	}
	if (curBand) {
		bands.push({
			y0: curBand.y0,
			y1: curBand.y1,
			height: curBand.y1 - curBand.y0 + 1,
			navyPurity: Number((curBand.puritySum / curBand.rows).toFixed(3)),
		});
	}

	metrics.titlebarBands = bands;
	if (bands.length === 0) {
		findings.push({
			severity: "FAIL",
			category: "win31_titlebar",
			message: "Program Manager #000080 navy titlebar not detected",
			coords: { x0: winX0, y0: winY0, x1: winX1, y1: winY0 + 40 },
		});
	} else {
		const primary = bands[0];
		metrics.renderedTitlebarHeight = primary.height;
		if (Math.abs(primary.height - spec.expectedTitlebarH) > 3) {
			findings.push({
				severity: "WARN",
				category: "win31_titlebar",
				message: `Program Manager titlebar height ${primary.height}px differs from spec ${spec.expectedTitlebarH}px`,
				coords: { x0: winX0, y0: primary.y0, x1: winX1, y1: primary.y1 },
			});
		}
		if (bands.length > 1) {
			findings.push({
				severity: "FAIL",
				category: "win31_double_titlebar",
				message: `Duplicate stacked Program Manager titlebars detected (${bands.length} navy bands: y=${bands[0].y0}..${bands[0].y1} and y=${bands[1].y0}..${bands[1].y1})`,
				coords: { x0: winX0, y0: bands[0].y0, x1: winX1, y1: bands[1].y1 },
			});
		}
	}

	const status = findings.some((f) => f.severity === "FAIL")
		? "FAIL"
		: findings.some((f) => f.severity === "WARN")
			? "WARN"
			: "PASS";
	return { status, findings, metrics };
}

function auditTitlebarAndDwmModern(spec, deskImg, winImg, replayInfo) {
	const findings = [];
	const metrics = {};

	// 1. Verify replays/index.json and boot-sequence.replay.json invariants.
	const idxDwm = replayInfo?.indexEntry?.dwmEnabled;
	const bootDwm = replayInfo?.bootEdition?.dwmEnabled;
	const bootTb = replayInfo?.bootEdition?.titlebarHeight;
	const bootTaskbar = replayInfo?.bootEdition?.taskbarHeight;

	metrics.replayDwmEnabled = idxDwm;
	metrics.replayTitlebarHeight = bootTb;
	metrics.replayTaskbarHeight = bootTaskbar;

	if (idxDwm !== spec.expectedDwm) {
		findings.push({
			severity: "FAIL",
			category: "dwm_spec",
			message: `replays/index.json dwmEnabled=${idxDwm} does not match expected ${spec.expectedDwm}`,
			coords: null,
		});
	}
	if (bootDwm !== undefined && bootDwm !== idxDwm) {
		findings.push({
			severity: "FAIL",
			category: "dwm_spec",
			message: `boot-sequence.replay.json dwmEnabled=${bootDwm} mismatches index.json ${idxDwm}`,
			coords: null,
		});
	}
	if (bootTaskbar !== undefined && bootTaskbar !== spec.expectedTaskbarH) {
		findings.push({
			severity: "WARN",
			category: "taskbar_spec",
			message: `Replay taskbarHeight=${bootTaskbar}px differs from rendered ${spec.expectedTaskbarH}px`,
			coords: null,
		});
	}

	// 2. Locate open window bounding box by diffing winImg vs deskImg outside icon column and taskbar.
	const yLimit = deskImg.height - spec.expectedTaskbarH - 2;
	let wx0 = deskImg.width;
	let wx1 = -1;
	let wy0 = yLimit;
	let wy1 = -1;
	let diffPixels = 0;

	// Use strong diff (> 55) for the solid opaque window frame (excluding soft shadow halo).
	for (let y = 8; y < yLimit; y++) {
		for (let x = 104; x < deskImg.width - 8; x++) {
			const d = rgbDist(getPx(deskImg, x, y), getPx(winImg, x, y));
			if (d > 55) {
				diffPixels++;
				if (x < wx0) wx0 = x;
				if (x > wx1) wx1 = x;
				if (y < wy0) wy0 = y;
				if (y > wy1) wy1 = y;
			}
		}
	}

	if (diffPixels < 5000 || wx1 <= wx0 || wy1 <= wy0) {
		findings.push({
			severity: "FAIL",
			category: "window_capture",
			message: `Open window did not render or could not be segmented (diffPixels=${diffPixels})`,
			coords: null,
		});
		return { status: "FAIL", findings, metrics };
	}

	metrics.windowRect = { x0: wx0, y0: wy0, x1: wx1, y1: wy1, w: wx1 - wx0 + 1, h: wy1 - wy0 + 1 };

	// 3. Check DWM outer drop shadow presence outside right & bottom edges of the solid window.
	let shadowPxCount = 0;
	let shadowSamples = 0;
	for (let y = wy0 + 16; y <= wy1 - 16; y += 2) {
		for (let dx = 1; dx <= 8; dx++) {
			const sx = wx1 + dx;
			if (sx < deskImg.width - 2) {
				const dBase = getPx(deskImg, sx, y);
				const dWin = getPx(winImg, sx, y);
				// Shadow darkens the desktop pixel smoothly (even on dark wallpapers).
				const darkened =
					dWin[0] <= dBase[0] &&
					dWin[1] <= dBase[1] &&
					dWin[2] <= dBase[2] &&
					rgbDist(dBase, dWin) >= 3;
				if (darkened) shadowPxCount++;
				shadowSamples++;
			}
		}
	}
	const shadowCoverage = shadowSamples > 0 ? shadowPxCount / shadowSamples : 0;
	metrics.dwmShadowCoverage = Number(shadowCoverage.toFixed(3));

	if (spec.expectedDwm && shadowCoverage < 0.25) {
		findings.push({
			severity: "WARN",
			category: "dwm_shadow",
			message: `DWM-enabled edition has weak/missing outer window drop shadow (coverage=${(shadowCoverage * 100).toFixed(1)}%)`,
			coords: { x0: wx1 + 1, y0: wy0, x1: wx1 + 8, y1: wy1 },
		});
	}

	// 4. Measure outer window border crispness across the top frame band (wy0..wy0+3).
	let maxTopBorderDelta = 0;
	for (let dy = 0; dy <= 3; dy++) {
		let sum = 0;
		let n = 0;
		for (let x = wx0 + 24; x <= wx1 - 24; x += 4) {
			const outside = getPx(winImg, x, Math.max(0, wy0 - 3));
			const edge = getPx(winImg, x, wy0 + dy);
			sum += rgbDist(outside, edge);
			n++;
		}
		if (n > 0 && sum / n > maxTopBorderDelta) maxTopBorderDelta = sum / n;
	}
	metrics.topBorderDelta = Number(maxTopBorderDelta.toFixed(1));
	if (maxTopBorderDelta < 20) {
		findings.push({
			severity: "WARN",
			category: "window_border",
			message: `Window top border edge at y=${wy0} has low contrast (delta=${maxTopBorderDelta.toFixed(1)})`,
			coords: { x0: wx0, y: wy0, x1: wx1 },
		});
	}

	// 5. Detect rendered titlebar height by finding the first horizontal chrome transition
	// below wy0 inside the window (scanning rows wy0+14..wy0+52 across the middle span).
	const tbX0 = wx0 + 40;
	const tbX1 = Math.min(wx1 - 120, wx0 + 260);
	let detectedTitlebarH = null;
	let maxRowTransition = 0;
	let maxRowY = wy0 + spec.expectedTitlebarH;
	for (let y = wy0 + 16; y <= wy0 + 48; y++) {
		const rPrev = avgRgb(winImg, tbX0, y - 1, tbX1, y - 1);
		const rCurr = avgRgb(winImg, tbX0, y, tbX1, y);
		const jump = rgbDist(rPrev, rCurr);
		if (jump > maxRowTransition) {
			maxRowTransition = jump;
			maxRowY = y;
		}
	}
	if (maxRowTransition >= 12) {
		detectedTitlebarH = maxRowY - wy0;
	}
	metrics.detectedTitlebarHeight = detectedTitlebarH;
	metrics.titlebarTransitionDelta = Number(maxRowTransition.toFixed(1));

	// 6. Win 11 specific check: detect duplicate tab bar in Explorer chrome (two stacked
	// rounded tab rows right below wy0, e.g. y=wy0+4..wy0+34 and y=wy0+36..wy0+64).
	if (spec.preset === "tiny11") {
		const row1Mid = wy0 + 18;
		const row2Mid = wy0 + 50;
		// Check if both rows have a tab close 'x' / folder icon signature around x=wx0+20..wx0+240.
		let row1IconPx = 0;
		let row2IconPx = 0;
		for (let y = row1Mid - 6; y <= row1Mid + 6; y++) {
			for (let x = wx0 + 14; x <= wx0 + 36; x++) {
				const px = getPx(winImg, x, y);
				if (px[2] > px[0] + 25 || (px[0] > 180 && px[1] > 130 && px[2] < 80)) row1IconPx++;
			}
		}
		for (let y = row2Mid - 6; y <= row2Mid + 6; y++) {
			for (let x = wx0 + 14; x <= wx0 + 36; x++) {
				const px = getPx(winImg, x, y);
				if (px[0] > 170 && px[1] > 120 && px[2] < 80) row2IconPx++;
			}
		}
		metrics.win11TabRow1IconPx = row1IconPx;
		metrics.win11TabRow2IconPx = row2IconPx;
		if (row1IconPx >= 25 && row2IconPx >= 25) {
			findings.push({
				severity: "FAIL",
				category: "win11_double_tabbar",
				message: `Duplicate Explorer tab bar rendered in Win 11 titlebar chrome (row1 y=${row1Mid}, row2 y=${row2Mid})`,
				coords: { x0: wx0, y0: wy0, x1: wx1, y1: wy0 + 66 },
			});
		}
	}

	const status = findings.some((f) => f.severity === "FAIL")
		? "FAIL"
		: findings.some((f) => f.severity === "WARN")
			? "WARN"
			: "PASS";
	return { status, findings, metrics };
}

// ---------------------------------------------------------------------------
// Concurrency runner & main orchestration
// ---------------------------------------------------------------------------

async function mapWithConcurrency(items, limit, fn) {
	const results = new Array(items.length);
	let nextIdx = 0;
	async function worker() {
		while (true) {
			const idx = nextIdx++;
			if (idx >= items.length) return;
			results[idx] = await fn(items[idx], idx);
		}
	}
	const workers = [];
	for (let i = 0; i < Math.min(limit, items.length); i++) {
		workers.push(worker());
	}
	await Promise.all(workers);
	return results;
}

function worstStatus(statuses) {
	if (statuses.includes("FAIL")) return "FAIL";
	if (statuses.includes("WARN")) return "WARN";
	return "PASS";
}

function formatCoords(c) {
	if (!c) return "-";
	if (c.x0 !== undefined && c.y0 !== undefined && c.x1 !== undefined && c.y1 !== undefined) {
		return `(${c.x0},${c.y0})-(${c.x1},${c.y1})`;
	}
	if (c.x0 !== undefined && c.y !== undefined && c.x1 !== undefined) {
		return `x=${c.x0}..${c.x1},y=${c.y}`;
	}
	if (c.x !== undefined && c.y !== undefined) {
		return `(${c.x},${c.y})`;
	}
	if (c.x !== undefined && c.y0 !== undefined) {
		return `x=${c.x},y=${c.y0}..${c.y1}`;
	}
	return JSON.stringify(c);
}

async function main() {
	const tStart = Date.now();
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vibeos-titlebar-audit-"));
	const replaySpecs = loadReplaySpecs();

	try {
		const captures = await mapWithConcurrency(EDITIONS, 4, async (spec) => {
			const cap = await captureEdition(spec, tmpDir);
			return { spec, ...cap };
		});

		const editionReports = [];

		for (const item of captures) {
			const { spec, deskPath, winPath, elapsedMs } = item;
			const deskImg = decodePng(deskPath);
			const winImg = winPath === deskPath ? deskImg : decodePng(winPath);
			const replayInfo = replaySpecs.get(spec.replayId) || null;

			const iconAudit =
				spec.preset === "win31"
					? auditDesktopIconsWin31(deskImg)
					: auditDesktopIconsModern(spec, deskImg, winImg);
			const taskbarAudit = auditTaskbar(spec, deskImg);
			const shortcutAudit = auditBogusShortcuts(spec, iconAudit.slots);
			const titlebarDwmAudit =
				spec.preset === "win31"
					? auditTitlebarAndDwmWin31(spec, deskImg, replayInfo)
					: auditTitlebarAndDwmModern(spec, deskImg, winImg, replayInfo);

			const allFindings = [
				...iconAudit.findings,
				...taskbarAudit.findings,
				...shortcutAudit.findings,
				...titlebarDwmAudit.findings,
			];
			const overall = worstStatus([
				iconAudit.status,
				taskbarAudit.status,
				shortcutAudit.status,
				titlebarDwmAudit.status,
			]);

			editionReports.push({
				preset: spec.preset,
				replayId: spec.replayId,
				label: spec.label,
				resolution: `${deskImg.width}x${deskImg.height}`,
				captureMs: elapsedMs,
				overall,
				checks: {
					desktopIcons: { status: iconAudit.status, metrics: iconAudit.metrics },
					taskbar: { status: taskbarAudit.status, metrics: taskbarAudit.metrics },
					noBogusShortcuts: { status: shortcutAudit.status, metrics: shortcutAudit.metrics },
					titlebarAndDwm: { status: titlebarDwmAudit.status, metrics: titlebarDwmAudit.metrics },
				},
				findings: allFindings,
			});
		}

		const totalMs = Date.now() - tStart;
		const summary = {
			passCount: editionReports.filter((r) => r.overall === "PASS").length,
			warnCount: editionReports.filter((r) => r.overall === "WARN").length,
			failCount: editionReports.filter((r) => r.overall === "FAIL").length,
			totalFindings: editionReports.reduce((acc, r) => acc + r.findings.length, 0),
		};

		const report = {
			schemaVersion: "1.0.0",
			generatedAt: new Date().toISOString(),
			totalElapsedMs: totalMs,
			summary,
			editions: editionReports,
		};

		fs.writeFileSync(OUT_JSON_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf8");

		// Print concise scorecard table.
		const pad = (s, n) => String(s).padEnd(n, " ");
		console.log("");
		console.log("Titlebar, Border, Outline & DWM Pixel Fidelity Audit");
		console.log("=".repeat(96));
		console.log(
			`${pad("Edition", 14)} ${pad("Icons", 7)} ${pad("Taskbar", 8)} ${pad("NoBogus", 8)} ${pad("TB/DWM", 8)} ${pad("Overall", 8)} Key Metrics`,
		);
		console.log("-".repeat(96));

		for (const r of editionReports) {
			const c = r.checks;
			const parts = [];
			if (r.preset === "win31") {
				const bands = c.titlebarAndDwm.metrics.titlebarBands || [];
				parts.push(`tbBands=${bands.length}`);
				if (c.desktopIcons.metrics.selectionRect) {
					const sr = c.desktopIcons.metrics.selectionRect;
					parts.push(`sel=${sr.w}x${sr.h}(rPad=${c.desktopIcons.metrics.rightPadPx}px)`);
				}
			} else {
				parts.push(`icons=${c.desktopIcons.metrics.detectedIconCount}`);
				if (c.desktopIcons.metrics.minLabelContrast !== null) {
					parts.push(`minCR=${c.desktopIcons.metrics.minLabelContrast}:1`);
				}
				parts.push(`clkCR=${c.taskbar.metrics.clockContrast}:1`);
				if (c.titlebarAndDwm.metrics.dwmShadowCoverage !== undefined) {
					parts.push(`dwmShd=${Math.round(c.titlebarAndDwm.metrics.dwmShadowCoverage * 100)}%`);
				}
			}
			console.log(
				`${pad(`${r.preset}`, 14)} ${pad(c.desktopIcons.status, 7)} ${pad(c.taskbar.status, 8)} ${pad(c.noBogusShortcuts.status, 8)} ${pad(c.titlebarAndDwm.status, 8)} ${pad(r.overall, 8)} ${parts.join(", ")}`,
			);
		}
		console.log("-".repeat(96));
		console.log(
			`Summary: ${summary.passCount} PASS, ${summary.warnCount} WARN, ${summary.failCount} FAIL | ${summary.totalFindings} finding(s) | ${(totalMs / 1000).toFixed(2)}s`,
		);
		console.log(`JSON report written to ${OUT_JSON_PATH}`);

		const allDefects = editionReports.flatMap((r) =>
			r.findings.map((f) => ({ preset: r.preset, ...f })),
		);
		if (allDefects.length > 0) {
			console.log("");
			console.log("Remaining Graphical Defects:");
			for (const d of allDefects) {
				console.log(`  [${d.severity}] ${d.preset} (${d.category}) @ ${formatCoords(d.coords)}: ${d.message}`);
			}
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
