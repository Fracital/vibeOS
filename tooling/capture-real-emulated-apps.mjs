#!/usr/bin/env node
// Launches and captures real Windows inbox apps (calc, notepad, taskmgr, mspaint, explorer)
// via `vibebox capture-ui` / `vibebox run --engine=rust` vs `vibebox run --engine=native`,
// writing paired app PNGs and structured comparison metrics to /tmp/real-emu-apps/report.json.
//
// Usage:
//   node tooling/capture-real-emulated-apps.mjs
//     [--presets=winxp]
//     [--apps=calc,notepad,taskmgr,mspaint,explorer]
//     [--out=/tmp/real-emu-apps]
//     [--vibebox=/home/dev/.local/bin/vibebox]
//     [--timeout-ms=120000]
//     [--native-timeout-ms=15000]
//     [--skip-emu]

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const DEFAULT_APPS = ['calc', 'notepad', 'taskmgr', 'mspaint', 'explorer'];
const DEFAULT_OUT_DIR = '/tmp/real-emu-apps';
const DEFAULT_VIBEBOX = '/home/dev/.local/bin/vibebox';

const APP_SPECS = {
	calc: { exe: 'calc', searchQuery: 'calculator' },
	notepad: { exe: 'notepad', searchQuery: 'notepad' },
	taskmgr: { exe: 'taskmgr', searchQuery: 'task manager' },
	mspaint: { exe: 'mspaint', searchQuery: 'paint' },
	explorer: { exe: 'explorer', searchQuery: 'explorer' },
	cmd: { exe: 'cmd', searchQuery: 'command prompt' },
	wordpad: { exe: 'wordpad', searchQuery: 'wordpad' },
	regedit: { exe: 'regedit', searchQuery: 'registry editor' },
};

function parseArgs(argv) {
	const get = (name, fallback) => {
		const prefix = `--${name}=`;
		const hit = argv.find((a) => a.startsWith(prefix));
		return hit ? hit.slice(prefix.length) : fallback;
	};
	const has = (name) => argv.includes(`--${name}`);
	const expandHome = (p) => (p ? resolve(p.replace(/^~/, homedir())) : p);

	const presetsRaw = get('presets', '');
	const appsRaw = get('apps', '');
	const apps = appsRaw
		? appsRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
		: DEFAULT_APPS;

	return {
		presetsRaw,
		apps,
		outDir: expandHome(get('out', process.env.OUT_DIR || DEFAULT_OUT_DIR)),
		vibeboxBin: get('vibebox', process.env.VIBEBOX_BIN || DEFAULT_VIBEBOX),
		timeoutMs: Math.max(10000, Number(get('timeout-ms', process.env.VIBEBOX_TIMEOUT_MS || '120000')) || 120000),
		nativeTimeoutMs: Math.max(3000, Number(get('native-timeout-ms', '15000')) || 15000),
		skipEmu: has('skip-emu'),
	};
}

function resolveVibeboxBin(explicit) {
	if (explicit && existsSync(explicit)) return explicit;
	const localBin = join(homedir(), '.local', 'bin', 'vibebox');
	if (existsSync(localBin)) return localBin;
	return explicit || 'vibebox';
}

// ---------------------------------------------------------------------------
// Preset discovery via `vibebox list`
// ---------------------------------------------------------------------------

function discoverPresets(vibeboxBin) {
	const res = spawnSync(vibeboxBin, ['list'], {
		encoding: 'utf8',
		timeout: 15000,
	});
	if (res.error) {
		throw new Error(`Failed to execute ${vibeboxBin} list: ${res.error.message}`);
	}
	if (res.status !== 0) {
		throw new Error(`${vibeboxBin} list exited with status ${res.status}: ${res.stderr || res.stdout}`);
	}

	const presets = [];
	const lines = (res.stdout || '').split(/\r?\n/);
	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('preset')) continue;
		const match = /^([a-z0-9_-]+)\s+(.+?)\s+(remote|[0-9.]+\s+MB)\s+(.+)$/i.exec(trimmed);
		if (!match) continue;
		const id = match[1];
		const system = match[2].trim();
		const state = match[3].trim();
		const disk = match[4].trim();
		const isLocal = state.toLowerCase() !== 'remote';
		const isWindows = /^(win|tiny)/i.test(id);
		presets.push({ id, system, state, disk, isLocal, isWindows });
	}
	return presets;
}

function selectTargetPresets(discovered, presetsRaw) {
	const byId = new Map(discovered.map((p) => [p.id, p]));
	const localWindows = discovered.filter((p) => p.isWindows && p.isLocal);

	if (!presetsRaw) {
		// Default to winxp when cached locally for a fast bounded verification run;
		// otherwise fall back to the first local Windows preset.
		if (byId.get('winxp')?.isLocal) return ['winxp'];
		if (localWindows.length > 0) return [localWindows[0].id];
		return [];
	}

	if (presetsRaw.toLowerCase() === 'all') {
		return localWindows.map((p) => p.id);
	}

	return presetsRaw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

// ---------------------------------------------------------------------------
// Pure-Node PNG decoder and encoder (RGBA)
// ---------------------------------------------------------------------------

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePng(filePath) {
	const buffer = readFileSync(filePath);
	if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIG)) {
		throw new Error(`Invalid PNG signature in ${filePath}`);
	}

	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let palette = null;
	let trns = null;
	const idatChunks = [];

	while (offset + 12 <= buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const data = buffer.subarray(offset + 8, offset + 8 + length);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			if (bitDepth !== 8 || data[12] !== 0) {
				throw new Error(`Unsupported PNG format in ${filePath} (bitDepth=${bitDepth}, interlace=${data[12]})`);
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
	else throw new Error(`Unsupported PNG colorType=${colorType} in ${filePath}`);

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

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const typeBuf = Buffer.from(type, 'ascii');
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = width * 4;
	const raw = Buffer.alloc(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		const dst = y * (stride + 1);
		raw[dst] = 0; // filter None
		const src = y * stride;
		for (let i = 0; i < stride; i++) {
			raw[dst + 1 + i] = rgba[src + i];
		}
	}

	const idat = deflateSync(raw, { level: 6 });
	return Buffer.concat([
		PNG_SIG,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', idat),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function cropRgba(img, rect) {
	const x0 = Math.max(0, Math.min(img.width - 1, Math.floor(rect[0])));
	const y0 = Math.max(0, Math.min(img.height - 1, Math.floor(rect[1])));
	const w = Math.max(1, Math.min(img.width - x0, Math.floor(rect[2])));
	const h = Math.max(1, Math.min(img.height - y0, Math.floor(rect[3])));
	const out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const srcOff = ((y0 + y) * img.width + x0) * 4;
		const dstOff = y * w * 4;
		out.set(img.data.subarray(srcOff, srcOff + w * 4), dstOff);
	}
	return { width: w, height: h, data: out };
}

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

// ---------------------------------------------------------------------------
// Window diff extraction, SSIM, and visual control-count estimation
// ---------------------------------------------------------------------------

function taskbarHeightForPreset(preset) {
	if (preset === 'tiny11') return 48;
	if (preset === 'tiny10' || preset === 'tiny81') return 40;
	if (preset === 'tiny7' || preset === 'winxp') return 30;
	return 28;
}

// Extracts the tight bounding box of the newly opened window by diffing the
// app frame against desktop_idle while ignoring the taskbar strip and small cursor noise.
function extractWindowRect(baseImg, appImg, preset) {
	const w = Math.min(baseImg.width, appImg.width);
	const h = Math.min(baseImg.height, appImg.height);
	const workH = Math.max(32, h - taskbarHeightForPreset(preset));

	const rowCounts = new Int32Array(workH);
	const colCounts = new Int32Array(w);
	let changedPixels = 0;

	for (let y = 0; y < workH; y++) {
		const rowA = y * baseImg.width * 4;
		const rowB = y * appImg.width * 4;
		for (let x = 0; x < w; x++) {
			const ia = rowA + x * 4;
			const ib = rowB + x * 4;
			const diff =
				Math.abs(baseImg.data[ia] - appImg.data[ib]) +
				Math.abs(baseImg.data[ia + 1] - appImg.data[ib + 1]) +
				Math.abs(baseImg.data[ia + 2] - appImg.data[ib + 2]);
			if (diff > 24) {
				rowCounts[y]++;
				colCounts[x]++;
				changedPixels++;
			}
		}
	}

	if (changedPixels < 600) {
		return { rect: null, changedPixels };
	}

	// Filter out isolated cursor pixels by requiring at least 12 changed pixels
	// in a row or column to anchor the window frame.
	const minSpan = 12;
	let minY = -1;
	let maxY = -1;
	for (let y = 0; y < workH; y++) {
		if (rowCounts[y] >= minSpan) {
			if (minY === -1) minY = y;
			maxY = y;
		}
	}
	let minX = -1;
	let maxX = -1;
	for (let x = 0; x < w; x++) {
		if (colCounts[x] >= minSpan) {
			if (minX === -1) minX = x;
			maxX = x;
		}
	}

	if (minX < 0 || minY < 0 || maxX - minX < 32 || maxY - minY < 32) {
		return { rect: null, changedPixels };
	}

	return {
		rect: [minX, minY, maxX - minX + 1, maxY - minY + 1],
		changedPixels,
	};
}

// Compute windowed 8x8 Rec. 601 luma SSIM, MAE, PSNR, and pixel diff rate.
function computeImageMetrics(emuImg, nativeImg) {
	const resizedNative =
		emuImg.width === nativeImg.width && emuImg.height === nativeImg.height
			? nativeImg
			: resizeBilinear(nativeImg, emuImg.width, emuImg.height);

	const rw = emuImg.width;
	const rh = emuImg.height;
	const n = rw * rh;
	const a = emuImg.data;
	const b = resizedNative.data;

	const lumA = new Float64Array(n);
	const lumB = new Float64Array(n);
	let sumAbs = 0;
	let sumSq = 0;
	let diffOver16 = 0;

	for (let i = 0; i < n; i++) {
		const idx = i * 4;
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

		lumA[i] = 0.299 * ar + 0.587 * ag + 0.114 * ab;
		lumB[i] = 0.299 * br + 0.587 * bg + 0.114 * bb;
	}

	const C1 = 6.5025;
	const C2 = 58.5225;
	const win = 8;
	const stepY = rh < win ? rh : win;
	const stepX = rw < win ? rw : win;
	let ssimSum = 0;
	let winCount = 0;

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

	const ssim = winCount > 0 ? ssimSum / winCount : 0;
	const mse = sumSq / Math.max(1, n * 3);
	const psnrDb = mse > 0 ? 10 * Math.log10((255 * 255) / mse) : 99.99;
	const maePct = (sumAbs / Math.max(1, n * 3 * 255)) * 100;
	const diffPixelsOver16Pct = (diffOver16 / Math.max(1, n)) * 100;

	return {
		comparedSize: [rw, rh],
		resizedNative: emuImg.width !== nativeImg.width || emuImg.height !== nativeImg.height,
		ssim: round4(ssim),
		ssimPct: round2(ssim * 100),
		maePct: round2(maePct),
		psnrDb: round2(psnrDb),
		diffPixelsOver16Pct: round2(diffPixelsOver16Pct),
	};
}

// Deterministic visual UI control estimator for a cropped Windows app window.
// Detects:
//   1. Caption buttons in the title bar strip (top 4..26px, right third).
//   2. Distinct bordered rectangular UI controls inside the client area using
//      luma gradient edge clustering and connected-component bounding boxes.
function estimateControlCount(img) {
	const w = img.width;
	const h = img.height;
	if (w < 40 || h < 40) {
		return { total: 0, captionButtons: 0, clientControls: 0, horizontalDividers: 0, verticalDividers: 0 };
	}

	const luma = new Float32Array(w * h);
	for (let i = 0; i < w * h; i++) {
		const o = i * 4;
		luma[i] = 0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2];
	}

	// 1. Estimate caption buttons in the top-right title bar band.
	const capY0 = Math.min(4, h - 1);
	const capY1 = Math.min(26, h);
	const capX0 = Math.max(0, Math.floor(w * 0.65));
	let captionButtons = 0;
	let inButton = false;
	let runW = 0;
	for (let x = capX0; x < w - 3; x++) {
		let colEdges = 0;
		for (let y = capY0 + 1; y < capY1 - 1; y++) {
			const gx = Math.abs(luma[y * w + x] - luma[y * w + x - 1]);
			const gy = Math.abs(luma[y * w + x] - luma[(y - 1) * w + x]);
			if (gx > 22 || gy > 22) colEdges++;
		}
		if (colEdges >= 3) {
			if (!inButton) {
				inButton = true;
				runW = 1;
			} else {
				runW++;
			}
		} else {
			if (inButton && runW >= 10 && runW <= 48) {
				captionButtons++;
			}
			inButton = false;
			runW = 0;
		}
	}
	if (inButton && runW >= 10 && runW <= 48) captionButtons++;
	captionButtons = Math.min(4, captionButtons);

	// 2. Count strong horizontal and vertical structural dividers in client area.
	const clientY0 = Math.min(28, h - 1);
	const clientY1 = Math.max(clientY0 + 1, h - 4);
	const clientX0 = 4;
	const clientX1 = Math.max(clientX0 + 1, w - 4);
	const clientW = clientX1 - clientX0;
	const clientH = clientY1 - clientY0;

	let horizontalDividers = 0;
	let lastHDiv = -10;
	for (let y = clientY0 + 1; y < clientY1 - 1; y++) {
		let strong = 0;
		for (let x = clientX0; x < clientX1; x++) {
			if (Math.abs(luma[y * w + x] - luma[(y - 1) * w + x]) > 20) strong++;
		}
		if (strong > clientW * 0.55 && y - lastHDiv >= 8) {
			horizontalDividers++;
			lastHDiv = y;
		}
	}

	let verticalDividers = 0;
	let lastVDiv = -10;
	for (let x = clientX0 + 1; x < clientX1 - 1; x++) {
		let strong = 0;
		for (let y = clientY0; y < clientY1; y++) {
			if (Math.abs(luma[y * w + x] - luma[y * w + x - 1]) > 20) strong++;
		}
		if (strong > clientH * 0.45 && x - lastVDiv >= 8) {
			verticalDividers++;
			lastVDiv = x;
		}
	}

	// 3. Detect bordered rectangular controls via 4x4 cell edge-map connected components.
	// Coarsening to 4x4 blocks merges 3D bevel borders cleanly while keeping adjacent
	// buttons (such as Calculator keys or Paint palette tools) distinct when separated by gaps.
	const cell = 4;
	const gw = Math.max(1, Math.floor(clientW / cell));
	const gh = Math.max(1, Math.floor(clientH / cell));
	const edgeGrid = new Uint8Array(gw * gh);

	for (let gy = 0; gy < gh; gy++) {
		for (let gx = 0; gx < gw; gx++) {
			let hEdge = 0;
			let vEdge = 0;
			const py0 = clientY0 + gy * cell;
			const px0 = clientX0 + gx * cell;
			for (let dy = 0; dy < cell; dy++) {
				const py = py0 + dy;
				if (py <= 0 || py >= h - 1) continue;
				for (let dx = 0; dx < cell; dx++) {
					const px = px0 + dx;
					if (px <= 0 || px >= w - 1) continue;
					const idx = py * w + px;
					if (Math.abs(luma[idx] - luma[idx - w]) > 24) hEdge++;
					if (Math.abs(luma[idx] - luma[idx - 1]) > 24) vEdge++;
				}
			}
			if (hEdge >= 3 || vEdge >= 3) {
				edgeGrid[gy * gw + gx] = 1;
			}
		}
	}

	// Find enclosed interior components (non-edge or bordered islands) with control-like size.
	const visited = new Uint8Array(gw * gh);
	const queue = new Int32Array(gw * gh);
	let clientControls = 0;

	for (let gy = 0; gy < gh; gy++) {
		for (let gx = 0; gx < gw; gx++) {
			const start = gy * gw + gx;
			if (visited[start] || edgeGrid[start] !== 0) continue;
			let head = 0;
			let tail = 0;
			queue[tail++] = start;
			visited[start] = 1;

			let minX = gx;
			let maxX = gx;
			let minY = gy;
			let maxY = gy;
			let area = 0;
			let borderTouches = 0;
			let touchesEdge = 0;

			while (head < tail) {
				const cur = queue[head++];
				const cx = cur % gw;
				const cy = (cur - cx) / gw;
				area++;
				if (cx < minX) minX = cx;
				if (cx > maxX) maxX = cx;
				if (cy < minY) minY = cy;
				if (cy > maxY) maxY = cy;
				if (cx === 0 || cy === 0 || cx === gw - 1 || cy === gh - 1) borderTouches++;

				const nbrs = [
					cx > 0 ? cur - 1 : -1,
					cx + 1 < gw ? cur + 1 : -1,
					cy > 0 ? cur - gw : -1,
					cy + 1 < gh ? cur + gw : -1,
				];
				for (const nb of nbrs) {
					if (nb < 0) continue;
					if (edgeGrid[nb] === 1) {
						touchesEdge++;
					} else if (!visited[nb]) {
						visited[nb] = 1;
						queue[tail++] = nb;
					}
				}
			}

			const bwPx = (maxX - minX + 1) * cell;
			const bhPx = (maxY - minY + 1) * cell;
			const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
			const fillRatio = area / Math.max(1, bboxArea);

			// Count rectangular bordered regions that look like UI controls (buttons,
			// edits, panes, tabs, swatches, listboxes) while ignoring the outer window backdrop.
			const isWindowBackdrop = borderTouches > (gw + gh) * 0.4 && bwPx > clientW * 0.85 && bhPx > clientH * 0.85;
			if (!isWindowBackdrop && bwPx >= 12 && bhPx >= 12 && touchesEdge >= 4 && fillRatio >= 0.45) {
				clientControls++;
			}
		}
	}

	return {
		total: captionButtons + clientControls,
		captionButtons,
		clientControls,
		horizontalDividers,
		verticalDividers,
	};
}

function computeRectIou(a, b) {
	if (!a || !b) return 0;
	const ax1 = a[0] + a[2];
	const ay1 = a[1] + a[3];
	const bx1 = b[0] + b[2];
	const by1 = b[1] + b[3];
	const ix = Math.max(0, Math.min(ax1, bx1) - Math.max(a[0], b[0]));
	const iy = Math.max(0, Math.min(ay1, by1) - Math.max(a[1], b[1]));
	const inter = ix * iy;
	const union = a[2] * a[3] + b[2] * b[3] - inter;
	return union > 0 ? round4(inter / union) : 0;
}

function compareGeometry(emuRect, nativeRect) {
	if (!emuRect || !nativeRect) return null;
	const emuArea = emuRect[2] * emuRect[3];
	const natArea = nativeRect[2] * nativeRect[3];
	const emuAspect = emuRect[2] / Math.max(1, emuRect[3]);
	const natAspect = nativeRect[2] / Math.max(1, nativeRect[3]);
	return {
		emuRect,
		nativeRect,
		widthDelta: nativeRect[2] - emuRect[2],
		heightDelta: nativeRect[3] - emuRect[3],
		widthRatio: round4(nativeRect[2] / Math.max(1, emuRect[2])),
		heightRatio: round4(nativeRect[3] / Math.max(1, emuRect[3])),
		areaRatio: round4(natArea / Math.max(1, emuArea)),
		emuAspectRatio: round4(emuAspect),
		nativeAspectRatio: round4(natAspect),
		aspectRatioDelta: round4(natAspect - emuAspect),
		screenIou: computeRectIou(emuRect, nativeRect),
	};
}

function round2(v) {
	return Math.round(v * 100) / 100;
}

function round4(v) {
	return Math.round(v * 10000) / 10000;
}

// ---------------------------------------------------------------------------
// Native engine launch steps per Windows edition
// ---------------------------------------------------------------------------

function buildNativeLaunchSteps(preset, appId, width, height) {
	const spec = APP_SPECS[appId] || { exe: appId, searchQuery: appId };
	const th = taskbarHeightForPreset(preset);
	const taskbarY = height - th;

	const click = (x, y) => [
		'--abs', `${Math.round(x)},${Math.round(y)},1`,
		'--frames', '1',
		'--abs', `${Math.round(x)},${Math.round(y)},0`,
		'--frames', '1',
	];

	if (preset === 'tiny7' || preset === 'tiny81' || preset === 'tiny10' || preset === 'tiny11') {
		let startX = 24;
		let startY = taskbarY + Math.floor(th / 2);
		if (preset === 'tiny11') {
			// 4 default pinned items -> center group width 408px
			const groupW = 408;
			startX = Math.max(12, Math.floor((width - groupW) / 2)) + 20;
			startY = taskbarY + 24;
		}
		return [
			...click(startX, startY),
			'--type', `${spec.searchQuery}\\r`,
			'--frames', '3',
		];
	}

	if (preset === 'winxp') {
		const startX = 40;
		const startY = taskbarY + 15;
		const menuH = Math.min(440, Math.max(120, taskbarY - 8));
		const menuY = Math.max(0, taskbarY - menuH);
		const runX = 250;
		const runY = menuY + 332 + 11;
		return [
			...click(startX, startY),
			...click(runX, runY),
			'--type', `${spec.exe}\\r`,
			'--frames', '3',
		];
	}

	// Classic Start Menu (win95, win98, winme, winnt4, win2k)
	const hasWindowsUpdate = preset === 'win98' || preset === 'winme' || preset === 'win2k';
	const baseH = hasWindowsUpdate ? 277 : 238;
	const menuH = Math.min(baseH, Math.max(120, taskbarY - 8));
	const menuY = Math.max(0, taskbarY - menuH);
	const runOffset = (hasWindowsUpdate ? 39 : 0) + 160;
	const runX = 80;
	const runY = menuY + 3 + runOffset + 16;

	return [
		...click(28, taskbarY + 15),
		...click(runX, runY),
		'--type', `${spec.exe}\\r`,
		'--frames', '3',
	];
}

// ---------------------------------------------------------------------------
// Emulated and Native capture runners
// ---------------------------------------------------------------------------

function captureEmulatedPreset(vibeboxBin, preset, apps, presetDir, opts) {
	const emuRawDir = join(presetDir, 'emu-raw');
	const sweepReportPath = join(emuRawDir, 'apps', 'sweep-report.json');
	mkdirSync(emuRawDir, { recursive: true });

	const t0 = Date.now();
	let method = 'vibebox capture-ui';
	let exitCode = 0;
	let timedOut = false;
	let error = null;

	if (!opts.skipEmu || !existsSync(sweepReportPath)) {
		const args = ['capture-ui', preset, '--apps', apps.join(','), '--out', emuRawDir];
		const res = spawnSync(vibeboxBin, args, {
			encoding: 'utf8',
			timeout: opts.timeoutMs,
			maxBuffer: 16 * 1024 * 1024,
		});
		exitCode = res.status ?? -1;
		timedOut = res.error?.code === 'ETIMEDOUT';
		if (res.error) {
			error = res.error.message;
		} else if (res.status !== 0) {
			error = (res.stderr || res.stdout || '').trim().slice(0, 400);
		}
	}

	let sweepReport = null;
	if (existsSync(sweepReportPath)) {
		try {
			sweepReport = JSON.parse(readFileSync(sweepReportPath, 'utf8'));
		} catch (e) {
			error = `Failed to parse ${sweepReportPath}: ${e.message}`;
		}
	}

	// Copy desktop_idle.png if produced; otherwise run a fast bounded `--engine=rust` fallback.
	const desktopEmuPng = join(presetDir, 'desktop-emu.png');
	const rawIdlePng = join(emuRawDir, 'apps', 'desktop_idle.png');
	if (existsSync(rawIdlePng)) {
		copyFileSync(rawIdlePng, desktopEmuPng);
	} else {
		method = 'vibebox run --engine=rust (fallback)';
		const fbRes = spawnSync(
			vibeboxBin,
			['run', '--engine=rust', preset, '--frames', '2', '--png', desktopEmuPng],
			{ encoding: 'utf8', timeout: Math.min(opts.timeoutMs, 30000) }
		);
		if (fbRes.status !== 0 && !error) {
			error = (fbRes.stderr || fbRes.stdout || fbRes.error?.message || 'rust fallback failed').trim().slice(0, 400);
		}
	}

	let desktopWidth = sweepReport?.desktop_width || 800;
	let desktopHeight = sweepReport?.desktop_height || 600;
	if (!sweepReport && existsSync(desktopEmuPng)) {
		const dec = decodePng(desktopEmuPng);
		desktopWidth = dec.width;
		desktopHeight = dec.height;
	}

	const appMap = new Map();
	for (const app of apps) {
		const summary = sweepReport?.apps?.find((a) => a.app === app) || null;
		const manifestPath = join(emuRawDir, 'apps', app, 'manifest.json');
		const rawWinPng = join(emuRawDir, 'apps', app, 'window_normal.png');
		const pairedEmuPng = join(presetDir, `${app}-emu.png`);

		let manifest = null;
		if (existsSync(manifestPath)) {
			try {
				manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
			} catch {
				manifest = null;
			}
		}

		let captured = false;
		if (existsSync(rawWinPng)) {
			copyFileSync(rawWinPng, pairedEmuPng);
			captured = true;
		}

		appMap.set(app, {
			captured,
			pngPath: captured ? pairedEmuPng : null,
			windowRect: summary?.window_rect || manifest?.window_rect || null,
			changedPixels: summary?.window_changed_pixels || manifest?.window_changed_pixels || 0,
			menuRect: summary?.menu_rect || manifest?.menu_rect || null,
			hoverRect: summary?.hover_rect || manifest?.hover_rect || null,
			drawCallCount: summary?.draw_call_count || manifest?.draw_calls?.length || 0,
			stateCount: manifest?.states ? Object.keys(manifest.states).length : 0,
			captureMs: summary?.capture_ms || manifest?.capture_ms || 0,
		});
	}

	return {
		method,
		exitCode,
		timedOut,
		error,
		elapsedMs: Date.now() - t0,
		desktopWidth,
		desktopHeight,
		desktopPngPath: existsSync(desktopEmuPng) ? desktopEmuPng : null,
		sweepReportPath: existsSync(sweepReportPath) ? sweepReportPath : null,
		apps: appMap,
	};
}

function captureNativePreset(vibeboxBin, preset, apps, presetDir, width, height, opts) {
	const t0 = Date.now();
	const desktopNativePng = join(presetDir, 'desktop-native.png');
	const idleRes = spawnSync(
		vibeboxBin,
		['run', '--engine=native', preset, '--resize', `${width}x${height}`, '--frames', '2', '--png', desktopNativePng],
		{ encoding: 'utf8', timeout: opts.nativeTimeoutMs }
	);

	if (idleRes.status !== 0 || !existsSync(desktopNativePng)) {
		return {
			error: (idleRes.stderr || idleRes.stdout || idleRes.error?.message || 'native desktop capture failed').trim().slice(0, 400),
			elapsedMs: Date.now() - t0,
			desktopPngPath: null,
			apps: new Map(),
		};
	}

	const baseImg = decodePng(desktopNativePng);
	const appMap = new Map();

	for (const app of apps) {
		const appT0 = Date.now();
		const fullPng = join(presetDir, `${app}-native-full.png`);
		const croppedPng = join(presetDir, `${app}-native.png`);
		const steps = buildNativeLaunchSteps(preset, app, baseImg.width, baseImg.height);
		const args = [
			'run',
			'--engine=native',
			preset,
			'--resize',
			`${baseImg.width}x${baseImg.height}`,
			'--frames',
			'2',
			...steps,
			'--png',
			fullPng,
		];

		const res = spawnSync(vibeboxBin, args, {
			encoding: 'utf8',
			timeout: opts.nativeTimeoutMs,
		});

		if (res.status !== 0 || !existsSync(fullPng)) {
			appMap.set(app, {
				captured: false,
				pngPath: null,
				fullPngPath: null,
				windowRect: null,
				changedPixels: 0,
				captureMs: Date.now() - appT0,
				error: (res.stderr || res.stdout || res.error?.message || 'native app run failed').trim().slice(0, 300),
			});
			continue;
		}

		const appImg = decodePng(fullPng);
		const { rect, changedPixels } = extractWindowRect(baseImg, appImg, preset);
		if (!rect) {
			appMap.set(app, {
				captured: false,
				pngPath: null,
				fullPngPath: fullPng,
				windowRect: null,
				changedPixels,
				captureMs: Date.now() - appT0,
				error: 'No app window diff detected against native desktop_idle',
			});
			continue;
		}

		const cropped = cropRgba(appImg, rect);
		writeFileSync(croppedPng, encodePngRgba(cropped.width, cropped.height, cropped.data));

		appMap.set(app, {
			captured: true,
			pngPath: croppedPng,
			fullPngPath: fullPng,
			windowRect: rect,
			changedPixels,
			captureMs: Date.now() - appT0,
			error: null,
		});
	}

	return {
		error: null,
		elapsedMs: Date.now() - t0,
		desktopPngPath: desktopNativePng,
		apps: appMap,
	};
}

// ---------------------------------------------------------------------------
// Main orchestration
// ---------------------------------------------------------------------------

function main() {
	const opts = parseArgs(process.argv.slice(2));
	const vibeboxBin = resolveVibeboxBin(opts.vibeboxBin);
	mkdirSync(opts.outDir, { recursive: true });

	const discoveredPresets = discoverPresets(vibeboxBin);
	const availableWindowsPresets = discoveredPresets.filter((p) => p.isWindows && p.isLocal).map((p) => p.id);
	const targetPresets = selectTargetPresets(discoveredPresets, opts.presetsRaw);

	const presetReports = [];
	let totalPairs = 0;
	let emuCapturedTotal = 0;
	let nativeCapturedTotal = 0;
	let pairedTotal = 0;
	const ssimValues = [];
	const controlRatios = [];
	const widthRatios = [];
	const heightRatios = [];

	for (const preset of targetPresets) {
		const meta = discoveredPresets.find((p) => p.id === preset);
		const presetDir = join(opts.outDir, preset);
		mkdirSync(presetDir, { recursive: true });

		if (!meta || !meta.isLocal) {
			presetReports.push({
				preset,
				system: meta?.system || preset,
				skipped: true,
				reason: !meta ? 'Preset not found in vibebox list' : `Preset state is ${meta.state} (not cached locally)`,
				apps: [],
			});
			continue;
		}

		console.log(`[capture-real-emulated-apps] capturing ${preset} (${opts.apps.join(', ')})...`);
		const emu = captureEmulatedPreset(vibeboxBin, preset, opts.apps, presetDir, opts);
		const nat = captureNativePreset(vibeboxBin, preset, opts.apps, presetDir, emu.desktopWidth, emu.desktopHeight, opts);

		let desktopSsim = null;
		if (emu.desktopPngPath && nat.desktopPngPath) {
			desktopSsim = computeImageMetrics(decodePng(emu.desktopPngPath), decodePng(nat.desktopPngPath));
		}

		const appReports = [];
		for (const app of opts.apps) {
			totalPairs++;
			const emuApp = emu.apps.get(app) || { captured: false, pngPath: null, windowRect: null, changedPixels: 0 };
			const natApp = nat.apps.get(app) || { captured: false, pngPath: null, windowRect: null, changedPixels: 0 };

			if (emuApp.captured) emuCapturedTotal++;
			if (natApp.captured) nativeCapturedTotal++;

			let emuImg = null;
			let natImg = null;
			let emuControls = null;
			let natControls = null;
			let ssimMetrics = null;
			let geometry = null;
			let controlComparison = null;

			if (emuApp.captured && emuApp.pngPath) {
				emuImg = decodePng(emuApp.pngPath);
				emuControls = estimateControlCount(emuImg);
			}
			if (natApp.captured && natApp.pngPath) {
				natImg = decodePng(natApp.pngPath);
				natControls = estimateControlCount(natImg);
			}

			if (emuImg && natImg) {
				pairedTotal++;
				ssimMetrics = computeImageMetrics(emuImg, natImg);
				ssimValues.push(ssimMetrics.ssim);

				const emuRect = emuApp.windowRect || [0, 0, emuImg.width, emuImg.height];
				const natRect = natApp.windowRect || [0, 0, natImg.width, natImg.height];
				geometry = compareGeometry(emuRect, natRect);
				if (geometry) {
					widthRatios.push(geometry.widthRatio);
					heightRatios.push(geometry.heightRatio);
				}

				const ratio = round4((natControls.total + 1) / (emuControls.total + 1));
				controlRatios.push(ratio);
				controlComparison = {
					emuControlCount: emuControls.total,
					nativeControlCount: natControls.total,
					delta: natControls.total - emuControls.total,
					ratio,
					emuDrawCallCount: emuApp.drawCallCount || 0,
					emuStateCount: emuApp.stateCount || 0,
				};
			}

			appReports.push({
				app,
				paired: Boolean(emuImg && natImg),
				emu: {
					captured: emuApp.captured,
					pngPath: emuApp.pngPath,
					windowRect: emuApp.windowRect,
					changedPixels: emuApp.changedPixels,
					menuRect: emuApp.menuRect || null,
					hoverRect: emuApp.hoverRect || null,
					drawCallCount: emuApp.drawCallCount || 0,
					stateCount: emuApp.stateCount || 0,
					captureMs: emuApp.captureMs || 0,
					controls: emuControls,
				},
				native: {
					captured: natApp.captured,
					pngPath: natApp.pngPath,
					fullPngPath: natApp.fullPngPath || null,
					windowRect: natApp.windowRect,
					changedPixels: natApp.changedPixels,
					captureMs: natApp.captureMs || 0,
					error: natApp.error || null,
					controls: natControls,
				},
				geometry,
				controlComparison,
				ssim: ssimMetrics,
			});

			const ssimStr = ssimMetrics ? `${ssimMetrics.ssimPct.toFixed(2)}%` : 'n/a';
			const geomStr = geometry
				? `emu=${geometry.emuRect[2]}x${geometry.emuRect[3]} nat=${geometry.nativeRect[2]}x${geometry.nativeRect[3]}`
				: `emu=${emuApp.captured ? 'ok' : 'miss'} nat=${natApp.captured ? 'ok' : 'miss'}`;
			const ctrlStr = controlComparison
				? `ctrl=${controlComparison.emuControlCount}/${controlComparison.nativeControlCount}`
				: 'ctrl=n/a';
			console.log(`  [${preset}/${app}] ${geomStr} ${ctrlStr} SSIM=${ssimStr}`);
		}

		presetReports.push({
			preset,
			system: meta.system,
			skipped: false,
			desktopSize: [emu.desktopWidth, emu.desktopHeight],
			emuCaptureMethod: emu.method,
			emuElapsedMs: emu.elapsedMs,
			emuError: emu.error,
			nativeElapsedMs: nat.elapsedMs,
			nativeError: nat.error,
			desktopEmuPng: emu.desktopPngPath,
			desktopNativePng: nat.desktopPngPath,
			desktopSsim,
			apps: appReports,
		});
	}

	const avg = (arr) => (arr.length > 0 ? arr.reduce((s, v) => s + v, 0) / arr.length : null);
	const meanSsim = avg(ssimValues);
	const report = {
		generatedAt: new Date().toISOString(),
		vibeboxBin,
		outDir: opts.outDir,
		requestedPresets: targetPresets,
		requestedApps: opts.apps,
		discoveredPresets,
		availableWindowsPresets,
		summary: {
			presetsEvaluated: presetReports.filter((p) => !p.skipped).length,
			totalAppSlots: totalPairs,
			emuCaptured: emuCapturedTotal,
			nativeCaptured: nativeCapturedTotal,
			pairedCompared: pairedTotal,
			meanSsim: meanSsim !== null ? round4(meanSsim) : null,
			meanSsimPct: meanSsim !== null ? round2(meanSsim * 100) : null,
			meanControlRatio: avg(controlRatios) !== null ? round4(avg(controlRatios)) : null,
			meanWidthRatio: avg(widthRatios) !== null ? round4(avg(widthRatios)) : null,
			meanHeightRatio: avg(heightRatios) !== null ? round4(avg(heightRatios)) : null,
		},
		presets: presetReports,
	};

	const reportPath = join(opts.outDir, 'report.json');
	writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
	console.log(
		`[capture-real-emulated-apps] wrote ${reportPath} (paired ${pairedTotal}/${totalPairs}, mean SSIM=${report.summary.meanSsimPct ?? 'n/a'}%)`
	);
}

main();
