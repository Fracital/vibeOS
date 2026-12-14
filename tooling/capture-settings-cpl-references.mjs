#!/usr/bin/env node
// Captures live vibebox reference screenshots of Control Panel (win7/win10) and
// UWP Settings (win10/win11) into /tmp/real-settings-cpl-refs/ and writes
// /tmp/real-settings-cpl-refs/report.json with pixel metrics and panel coverage.
//
// Usage:
//   node tooling/capture-settings-cpl-references.mjs
//     [--out=/tmp/real-settings-cpl-refs]
//     [--vibebox=/home/dev/.local/bin/vibebox]
//     [--timeout-ms=30000]
//     [--skip-emu]

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const DEFAULT_OUT_DIR = '/tmp/real-settings-cpl-refs';
const DEFAULT_VIBEBOX = '/home/dev/.local/bin/vibebox';
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function parseArgs(argv) {
	const get = (name, fallback) => {
		const prefix = `--${name}=`;
		const hit = argv.find((a) => a.startsWith(prefix));
		return hit ? hit.slice(prefix.length) : fallback;
	};
	const has = (name) => argv.includes(`--${name}`);
	const expandHome = (p) => (p ? resolve(p.replace(/^~/, homedir())) : p);

	return {
		outDir: expandHome(get('out', process.env.OUT_DIR || DEFAULT_OUT_DIR)),
		vibeboxBin: get('vibebox', process.env.VIBEBOX_BIN || DEFAULT_VIBEBOX),
		timeoutMs: Math.max(5000, Number(get('timeout-ms', process.env.VIBEBOX_TIMEOUT_MS || '30000')) || 30000),
		skipEmu: has('skip-emu'),
	};
}

function resolveVibeboxBin(explicit) {
	if (explicit && existsSync(explicit)) return explicit;
	const localBin = join(homedir(), '.local', 'bin', 'vibebox');
	if (existsSync(localBin)) return localBin;
	return explicit || 'vibebox';
}

function round2(v) {
	return Math.round(v * 100) / 100;
}

function round4(v) {
	return Math.round(v * 10000) / 10000;
}

function rgbToHex(rgb) {
	return (
		'#' +
		rgb
			.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0'))
			.join('')
	);
}

// ---------------------------------------------------------------------------
// Pure-Node PNG decoder and encoder (RGBA)
// ---------------------------------------------------------------------------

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
			c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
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
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const body = Buffer.concat([typeBuf, data]);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(body), 0);
	return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodePng(width, height, rgba) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		const dst = y * (stride + 1);
		raw[dst] = 0;
		const src = y * stride;
		raw.set(rgba.subarray(src, src + stride), dst + 1);
	}
	const compressed = deflateSync(raw, { level: 6 });

	return Buffer.concat([
		PNG_SIG,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', compressed),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function cropImage(img, rect) {
	const [rx, ry, rw, rh] = rect;
	const x0 = Math.max(0, Math.min(img.width - 1, rx));
	const y0 = Math.max(0, Math.min(img.height - 1, ry));
	const w = Math.max(1, Math.min(img.width - x0, rw));
	const h = Math.max(1, Math.min(img.height - y0, rh));
	const out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const src = ((y0 + y) * img.width + x0) * 4;
		out.set(img.data.subarray(src, src + w * 4), y * w * 4);
	}
	return { width: w, height: h, data: out };
}

// ---------------------------------------------------------------------------
// Pixel analysis, dirty-rect window extraction, and UI control metrics
// ---------------------------------------------------------------------------

function taskbarHeightForEdition(edition) {
	if (edition === 'win11') return 48;
	if (edition === 'win7' || edition === 'win10') return 40;
	return 30;
}

function diffImages(baseImg, curImg, maskBottomPx = 0, channelTolerance = 10) {
	const w = Math.min(baseImg.width, curImg.width);
	const h = Math.min(baseImg.height, curImg.height);
	const maxY = Math.max(1, h - maskBottomPx);

	let changedPixels = 0;
	let minX = w;
	let minY = maxY;
	let maxX = -1;
	let maxYHit = -1;

	for (let y = 0; y < maxY; y++) {
		const baseRow = y * baseImg.width * 4;
		const curRow = y * curImg.width * 4;
		for (let x = 0; x < w; x++) {
			const bo = baseRow + x * 4;
			const co = curRow + x * 4;
			const dr = Math.abs(curImg.data[co] - baseImg.data[bo]);
			const dg = Math.abs(curImg.data[co + 1] - baseImg.data[bo + 1]);
			const db = Math.abs(curImg.data[co + 2] - baseImg.data[bo + 2]);
			if (dr > channelTolerance || dg > channelTolerance || db > channelTolerance) {
				changedPixels++;
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxYHit) maxYHit = y;
			}
		}
	}

	const totalPixels = w * maxY;
	const rect = maxX >= minX && maxYHit >= minY
		? [minX, minY, maxX - minX + 1, maxYHit - minY + 1]
		: null;

	return {
		changedPixels,
		changedPct: round2((changedPixels / Math.max(1, totalPixels)) * 100),
		rect,
	};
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
			rs.push(img.data[off]);
			gs.push(img.data[off + 1]);
			bs.push(img.data[off + 2]);
		}
	}
	if (rs.length === 0) return [0, 0, 0];
	rs.sort((a, b) => a - b);
	gs.sort((a, b) => a - b);
	bs.sort((a, b) => a - b);
	const mid = rs.length >> 1;
	return [rs[mid], gs[mid], bs[mid]];
}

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

	// Caption buttons in top-right titlebar strip.
	const capY0 = Math.min(4, h - 1);
	const capY1 = Math.min(28, h);
	const capX0 = Math.max(0, Math.floor(w * 0.65));
	let captionButtons = 0;
	let inButton = false;
	let runW = 0;
	for (let x = capX0; x < w - 3; x++) {
		let colEdges = 0;
		for (let y = capY0 + 1; y < capY1 - 1; y++) {
			const gx = Math.abs(luma[y * w + x] - luma[y * w + x - 1]);
			const gy = Math.abs(luma[y * w + x] - luma[(y - 1) * w + x]);
			if (gx > 20 || gy > 20) colEdges++;
		}
		if (colEdges >= 3) {
			if (!inButton) {
				inButton = true;
				runW = 1;
			} else {
				runW++;
			}
		} else {
			if (inButton && runW >= 10 && runW <= 54) captionButtons++;
			inButton = false;
			runW = 0;
		}
	}
	if (inButton && runW >= 10 && runW <= 54) captionButtons++;
	captionButtons = Math.min(4, captionButtons);

	const clientY0 = Math.min(30, h - 1);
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
			if (Math.abs(luma[y * w + x] - luma[(y - 1) * w + x]) > 18) strong++;
		}
		if (strong > clientW * 0.5 && y - lastHDiv >= 8) {
			horizontalDividers++;
			lastHDiv = y;
		}
	}

	let verticalDividers = 0;
	let lastVDiv = -10;
	for (let x = clientX0 + 1; x < clientX1 - 1; x++) {
		let strong = 0;
		for (let y = clientY0; y < clientY1; y++) {
			if (Math.abs(luma[y * w + x] - luma[y * w + x - 1]) > 18) strong++;
		}
		if (strong > clientH * 0.4 && x - lastVDiv >= 8) {
			verticalDividers++;
			lastVDiv = x;
		}
	}

	// Connected bordered control regions on a 4x4 grid.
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
					if (Math.abs(luma[idx] - luma[idx - w]) > 22) hEdge++;
					if (Math.abs(luma[idx] - luma[idx - 1]) > 22) vEdge++;
				}
			}
			if (hEdge >= 3 || vEdge >= 3) edgeGrid[gy * gw + gx] = 1;
		}
	}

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

function analyzeSurfacePixels(img) {
	const w = img.width;
	const h = img.height;
	const n = Math.max(1, w * h);
	const luma = new Float32Array(n);

	let rSum = 0;
	let gSum = 0;
	let bSum = 0;
	let lumaSum = 0;
	let brightCount = 0;
	let darkCount = 0;
	let accentBlueCount = 0;
	const uniqueBuckets = new Set();

	for (let i = 0; i < n; i++) {
		const o = i * 4;
		const r = img.data[o];
		const g = img.data[o + 1];
		const b = img.data[o + 2];
		const y = 0.299 * r + 0.587 * g + 0.114 * b;
		luma[i] = y;
		rSum += r;
		gSum += g;
		bSum += b;
		lumaSum += y;
		if (y >= 220) brightCount++;
		if (y <= 45) darkCount++;
		if (b >= 120 && b - r >= 45 && b - g >= 15) accentBlueCount++;
		if ((i & 7) === 0) {
			uniqueBuckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
		}
	}

	const meanRgb = [Math.round(rSum / n), Math.round(gSum / n), Math.round(bSum / n)];
	const meanLuma = lumaSum / n;

	let varSum = 0;
	for (let i = 0; i < n; i++) {
		const d = luma[i] - meanLuma;
		varSum += d * d;
	}
	const lumaStdDev = Math.sqrt(varSum / n);

	let edgePixels = 0;
	for (let y = 1; y < h; y++) {
		const row = y * w;
		for (let x = 1; x < w; x++) {
			const idx = row + x;
			const gx = Math.abs(luma[idx] - luma[idx - 1]);
			const gy = Math.abs(luma[idx] - luma[idx - w]);
			if (gx > 20 || gy > 20) edgePixels++;
		}
	}

	const titlebarRgb = medianRegionRgb(img, 8, 4, Math.max(16, w - 8), Math.min(h, 28));
	const sidebarRight = Math.min(w - 4, Math.max(32, Math.floor(w * 0.28)));
	const sidebarBgRgb = medianRegionRgb(img, 8, Math.min(h - 4, 40), sidebarRight, Math.max(44, h - 8));
	const clientBgRgb = medianRegionRgb(img, sidebarRight, Math.min(h - 4, 48), Math.max(sidebarRight + 8, w - 8), Math.max(52, h - 8));

	const edgeDensityPct = round2((edgePixels / n) * 100);
	const nonBlank = lumaStdDev >= 5.0 && uniqueBuckets.size >= 6 && edgeDensityPct >= 0.4;

	return {
		size: [w, h],
		meanRgb,
		meanHex: rgbToHex(meanRgb),
		meanLuma: round2(meanLuma),
		lumaStdDev: round2(lumaStdDev),
		brightPixelPct: round2((brightCount / n) * 100),
		darkPixelPct: round2((darkCount / n) * 100),
		accentBluePct: round2((accentBlueCount / n) * 100),
		edgeDensityPct,
		colorBucketCount: uniqueBuckets.size,
		titlebarRgb,
		titlebarHex: rgbToHex(titlebarRgb),
		sidebarBgRgb,
		sidebarBgHex: rgbToHex(sidebarBgRgb),
		clientBgRgb,
		clientBgHex: rgbToHex(clientBgRgb),
		nonBlank,
		estimatedControls: estimateControlCount(img),
	};
}

// ---------------------------------------------------------------------------
// vibebox runner helpers
// ---------------------------------------------------------------------------

function clickSteps(x, y, settleFrames = 3) {
	return [
		'--abs', `${x},${y},1`,
		'--frames', '1',
		'--abs', `${x},${y},0`,
		'--frames', String(settleFrames),
	];
}

function rightClickSteps(x, y, settleFrames = 2) {
	return [
		'--abs', `${x},${y},2`,
		'--frames', '1',
		'--abs', `${x},${y},0`,
		'--frames', String(settleFrames),
	];
}

function runVibebox(vibeboxBin, args, timeoutMs) {
	const t0 = Date.now();
	const res = spawnSync(vibeboxBin, args, {
		encoding: 'utf8',
		timeout: timeoutMs,
		maxBuffer: 16 * 1024 * 1024,
	});
	const wallMs = Date.now() - t0;
	const ok = !res.error && res.status === 0;
	const errText = res.error
		? res.error.message
		: res.status !== 0
			? (res.stderr || res.stdout || '').trim().slice(0, 400)
			: null;
	return { ok, exitCode: res.status ?? -1, wallMs, error: errText };
}

function discoverLocalPresets(vibeboxBin) {
	const res = spawnSync(vibeboxBin, ['list'], {
		encoding: 'utf8',
		timeout: 15000,
	});
	const map = new Map();
	if (res.error || res.status !== 0) return map;
	for (const line of (res.stdout || '').split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('preset')) continue;
		const m = /^([a-z0-9_-]+)\s+(.+?)\s+(remote|[0-9.]+\s+MB)\s+(.+)$/i.exec(trimmed);
		if (!m) continue;
		map.set(m[1], {
			id: m[1],
			system: m[2].trim(),
			state: m[3].trim(),
			disk: m[4].trim(),
			isLocal: m[3].trim().toLowerCase() !== 'remote',
		});
	}
	return map;
}

// ---------------------------------------------------------------------------
// Reference capture plan: Control Panel (win7/win10) and UWP Settings (win10/win11)
// ---------------------------------------------------------------------------

const TARGET_SPECS = [
	{
		id: 'win7-control-panel',
		category: 'control-panel',
		edition: 'win7',
		preset: 'tiny7',
		label: 'Windows 7 Control Panel',
		panels: [
			{
				id: 'category',
				label: 'Category View',
				isPrimary: true,
				steps: [
					...clickSteps(24, 748, 2),
					...clickSteps(300, 505, 3),
				],
			},
			{
				id: 'large-icons',
				label: 'Large Icons View',
				isPrimary: false,
				steps: [
					...clickSteps(24, 748, 2),
					...clickSteps(300, 505, 3),
					...clickSteps(780, 132, 2),
					...clickSteps(780, 184, 3),
				],
			},
			{
				id: 'small-icons',
				label: 'Small Icons View',
				isPrimary: false,
				steps: [
					...clickSteps(24, 748, 2),
					...clickSteps(300, 505, 3),
					...clickSteps(780, 132, 2),
					...clickSteps(780, 208, 3),
				],
			},
		],
	},
	{
		id: 'win10-control-panel',
		category: 'control-panel',
		edition: 'win10',
		preset: 'tiny10',
		label: 'Windows 10 Control Panel',
		panels: [
			{
				id: 'category',
				label: 'Category View',
				isPrimary: true,
				steps: [
					...clickSteps(24, 748, 2),
					...clickSteps(555, 580, 3),
				],
			},
			{
				id: 'large-icons',
				label: 'Large Icons View',
				isPrimary: false,
				steps: [
					...clickSteps(24, 748, 2),
					...clickSteps(555, 580, 3),
					...clickSteps(780, 160, 2),
					...clickSteps(780, 212, 3),
				],
			},
			{
				id: 'small-icons',
				label: 'Small Icons View',
				isPrimary: false,
				steps: [
					...clickSteps(24, 748, 2),
					...clickSteps(555, 580, 3),
					...clickSteps(780, 160, 2),
					...clickSteps(780, 236, 3),
				],
			},
		],
	},
	{
		id: 'win10-uwp-settings',
		category: 'uwp-settings',
		edition: 'win10',
		preset: 'tiny10',
		label: 'Windows 10 UWP Settings',
		panels: [
			{
				id: 'home',
				label: 'Settings Home',
				isPrimary: true,
				steps: [
					...rightClickSteps(680, 180, 2),
					...clickSteps(720, 395, 3),
				],
			},
			{
				id: 'system-focus',
				label: 'System Category Focused',
				isPrimary: false,
				steps: [
					...rightClickSteps(680, 180, 2),
					...clickSteps(720, 395, 3),
					...clickSteps(480, 365, 3),
				],
			},
		],
	},
	{
		id: 'win11-uwp-settings',
		category: 'uwp-settings',
		edition: 'win11',
		preset: 'tiny11',
		label: 'Windows 11 UWP Settings',
		panels: [
			{
				id: 'system',
				label: 'System',
				isPrimary: true,
				steps: [
					...clickSteps(328, 744, 2),
					...clickSteps(720, 368, 3),
				],
			},
			{
				id: 'home',
				label: 'Home',
				isPrimary: false,
				steps: [
					...clickSteps(328, 744, 2),
					...clickSteps(720, 368, 3),
					...clickSteps(370, 336, 3),
				],
			},
			{
				id: 'network',
				label: 'Network and Internet',
				isPrimary: false,
				steps: [
					...clickSteps(328, 744, 2),
					...clickSteps(720, 368, 3),
					...clickSteps(370, 448, 3),
				],
			},
			{
				id: 'personalization',
				label: 'Personalization',
				isPrimary: false,
				steps: [
					...clickSteps(328, 744, 2),
					...clickSteps(720, 368, 3),
					...clickSteps(370, 485, 3),
				],
			},
			{
				id: 'apps',
				label: 'Apps',
				isPrimary: false,
				steps: [
					...clickSteps(328, 744, 2),
					...clickSteps(720, 368, 3),
					...clickSteps(370, 522, 3),
				],
			},
		],
	},
];

// ---------------------------------------------------------------------------
// Main execution
// ---------------------------------------------------------------------------

function main() {
	const opts = parseArgs(process.argv.slice(2));
	const vibeboxBin = resolveVibeboxBin(opts.vibeboxBin);
	mkdirSync(opts.outDir, { recursive: true });

	const startedAt = new Date().toISOString();
	const runStartMs = Date.now();
	const discoveredPresets = discoverLocalPresets(vibeboxBin);

	// 1. Capture clean native desktop baselines once per preset (tiny7, tiny10, tiny11).
	const nativeDesktopCache = new Map();
	const uniquePresets = [...new Set(TARGET_SPECS.map((t) => t.preset))];
	for (const preset of uniquePresets) {
		const desktopPath = join(opts.outDir, `native-${preset}-desktop.png`);
		const run = runVibebox(
			vibeboxBin,
			['run', '--engine=native', preset, '--frames', '2', '--png', desktopPath],
			opts.timeoutMs
		);
		if (!run.ok || !existsSync(desktopPath)) {
			throw new Error(`Failed to capture native desktop baseline for ${preset}: ${run.error || 'PNG missing'}`);
		}
		nativeDesktopCache.set(preset, {
			filePath: desktopPath,
			wallMs: run.wallMs,
			img: decodePng(desktopPath),
		});
	}

	// 2. Capture all Control Panel (win7/win10) and UWP Settings (win10/win11) panels.
	const targetsReport = [];
	for (const target of TARGET_SPECS) {
		const baseEntry = nativeDesktopCache.get(target.preset);
		const maskBottom = taskbarHeightForEdition(target.edition);
		const panelResults = [];
		let primaryImg = null;
		let primaryCropImg = null;

		for (const panel of target.panels) {
			const fullPngPath = join(opts.outDir, `${target.id}-${panel.id}.png`);
			const cropPngPath = join(opts.outDir, `${target.id}-${panel.id}-crop.png`);

			const args = [
				'run',
				'--engine=native',
				target.preset,
				...panel.steps,
				'--png',
				fullPngPath,
			];
			const run = runVibebox(vibeboxBin, args, opts.timeoutMs);

			if (!run.ok || !existsSync(fullPngPath)) {
				panelResults.push({
					id: panel.id,
					label: panel.label,
					isPrimary: panel.isPrimary,
					captured: false,
					captureMs: run.wallMs,
					error: run.error || 'PNG missing',
					filePath: fullPngPath,
					cropPath: null,
				});
				continue;
			}

			const fullImg = decodePng(fullPngPath);
			const diffDesktop = diffImages(baseEntry.img, fullImg, maskBottom, 10);
			const windowRect = diffDesktop.rect;
			let cropImg = null;
			let cropSaved = false;
			if (windowRect && windowRect[2] >= 120 && windowRect[3] >= 120) {
				cropImg = cropImage(fullImg, windowRect);
				writeFileSync(cropPngPath, encodePng(cropImg.width, cropImg.height, cropImg.data));
				cropSaved = true;
			}

			const surfaceForMetrics = cropImg || fullImg;
			const pixelMetrics = analyzeSurfacePixels(surfaceForMetrics);
			const captured = Boolean(
				cropSaved &&
				diffDesktop.changedPixels >= 10000 &&
				pixelMetrics.nonBlank
			);

			let diffFromPrimary = null;
			if (panel.isPrimary) {
				primaryImg = fullImg;
				primaryCropImg = cropImg;
			} else if (primaryImg) {
				const d = primaryCropImg && cropImg
					? diffImages(primaryCropImg, cropImg, 0, 10)
					: diffImages(primaryImg, fullImg, maskBottom, 10);
				diffFromPrimary = {
					changedPixels: d.changedPixels,
					changedPct: d.changedPct,
					distinctFromPrimary: d.changedPixels >= 500,
				};
			}

			const fileSizeBytes = statSync(fullPngPath).size;
			const cropSizeBytes = cropSaved ? statSync(cropPngPath).size : 0;

			panelResults.push({
				id: panel.id,
				label: panel.label,
				isPrimary: panel.isPrimary,
				captured,
				captureMs: run.wallMs,
				filePath: fullPngPath,
				fileSizeBytes,
				cropPath: cropSaved ? cropPngPath : null,
				cropSizeBytes,
				desktopSize: [fullImg.width, fullImg.height],
				windowRect,
				changedPixelsFromDesktop: diffDesktop.changedPixels,
				changedPctFromDesktop: diffDesktop.changedPct,
				diffFromPrimary,
				pixelMetrics,
			});
		}

		const capturedPanels = panelResults.filter((p) => p.captured);
		const missingPanels = panelResults.filter((p) => !p.captured).map((p) => p.id);
		const distinctSubPanels = panelResults.filter(
			(p) => !p.isPrimary && p.captured && p.diffFromPrimary?.distinctFromPrimary
		).length;

		targetsReport.push({
			id: target.id,
			category: target.category,
			edition: target.edition,
			preset: target.preset,
			label: target.label,
			engine: 'native',
			desktopBaselinePath: baseEntry.filePath,
			captured: capturedPanels.length > 0,
			panelsExpected: panelResults.length,
			panelsCaptured: capturedPanels.length,
			panelCoveragePct: round2((capturedPanels.length / Math.max(1, panelResults.length)) * 100),
			distinctSubPanelsVerified: distinctSubPanels,
			missingPanels,
			panels: panelResults,
		});
	}

	// 3. Optionally capture real emulated (--engine=rust) desktop baselines for tiny7, tiny10, tiny11
	//    so report.json records live emulated ground-truth resolution and palette telemetry.
	const emulatedBaselines = [];
	if (!opts.skipEmu) {
		for (const preset of uniquePresets) {
			const info = discoveredPresets.get(preset);
			const edition = preset === 'tiny7' ? 'win7' : preset === 'tiny10' ? 'win10' : 'win11';
			const emuPath = join(opts.outDir, `emu-${preset}-desktop.png`);
			const run = runVibebox(
				vibeboxBin,
				['run', '--engine=rust', preset, '--frames', '2', '--png', emuPath],
				Math.max(opts.timeoutMs, 25000)
			);
			if (run.ok && existsSync(emuPath)) {
				const img = decodePng(emuPath);
				emulatedBaselines.push({
					preset,
					edition,
					stateListedAs: info?.state || 'unknown',
					captured: true,
					captureMs: run.wallMs,
					filePath: emuPath,
					fileSizeBytes: statSync(emuPath).size,
					pixelMetrics: analyzeSurfacePixels(img),
				});
			} else {
				emulatedBaselines.push({
					preset,
					edition,
					stateListedAs: info?.state || 'unknown',
					captured: false,
					captureMs: run.wallMs,
					error: run.error || 'Emulated capture failed',
					filePath: null,
				});
			}
		}
	}

	// 4. Aggregate panel coverage summary.
	const targetsExpected = targetsReport.length;
	const targetsCaptured = targetsReport.filter((t) => t.captured).length;
	const panelsExpected = targetsReport.reduce((acc, t) => acc + t.panelsExpected, 0);
	const panelsCaptured = targetsReport.reduce((acc, t) => acc + t.panelsCaptured, 0);
	const distinctSubPanelsVerified = targetsReport.reduce((acc, t) => acc + t.distinctSubPanelsVerified, 0);

	const perTarget = {};
	for (const t of targetsReport) {
		perTarget[t.id] = {
			category: t.category,
			edition: t.edition,
			preset: t.preset,
			captured: t.captured,
			panelsCaptured: t.panelsCaptured,
			panelsExpected: t.panelsExpected,
			panelCoveragePct: t.panelCoveragePct,
			distinctSubPanelsVerified: t.distinctSubPanelsVerified,
			missingPanels: t.missingPanels,
		};
	}

	const panelCoverage = {
		targetsExpected,
		targetsCaptured,
		targetCoveragePct: round2((targetsCaptured / Math.max(1, targetsExpected)) * 100),
		panelsExpected,
		panelsCaptured,
		panelCoveragePct: round2((panelsCaptured / Math.max(1, panelsExpected)) * 100),
		distinctSubPanelsVerified,
		controlPanelEditions: {
			win7: Boolean(perTarget['win7-control-panel']?.captured),
			win10: Boolean(perTarget['win10-control-panel']?.captured),
		},
		uwpSettingsEditions: {
			win10: Boolean(perTarget['win10-uwp-settings']?.captured),
			win11: Boolean(perTarget['win11-uwp-settings']?.captured),
		},
		allRequiredTargetsCaptured: targetsCaptured === targetsExpected,
		perTarget,
	};

	const report = {
		schemaVersion: 1,
		generatedAt: startedAt,
		totalWallMs: Date.now() - runStartMs,
		vibeboxBin,
		outDir: opts.outDir,
		panelCoverage,
		targets: targetsReport,
		emulatedBaselines,
	};

	const reportPath = join(opts.outDir, 'report.json');
	writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

	// Print concise summary to stdout.
	console.log(`Wrote ${reportPath} in ${report.totalWallMs} ms`);
	console.log(
		`Targets: ${targetsCaptured}/${targetsExpected} (${panelCoverage.targetCoveragePct}%), ` +
		`Panels: ${panelsCaptured}/${panelsExpected} (${panelCoverage.panelCoveragePct}%), ` +
		`Distinct sub-panels: ${distinctSubPanelsVerified}`
	);
	for (const t of targetsReport) {
		const primary = t.panels.find((p) => p.isPrimary);
		const rectStr = primary?.windowRect ? primary.windowRect.join(',') : 'none';
		console.log(
			`  - ${t.id}: ${t.panelsCaptured}/${t.panelsExpected} panels, ` +
			`primary rect=[${rectStr}], ` +
			`controls=${primary?.pixelMetrics?.estimatedControls?.total ?? 0}, ` +
			`distinctSubPanels=${t.distinctSubPanelsVerified}`
		);
	}
	if (emulatedBaselines.length > 0) {
		const emuOk = emulatedBaselines.filter((e) => e.captured).length;
		console.log(`Emulated baselines (--engine=rust): ${emuOk}/${emulatedBaselines.length} captured`);
	}

	if (!panelCoverage.allRequiredTargetsCaptured) {
		process.exitCode = 1;
	}
}

main();
