#!/usr/bin/env node
// Local zero-dependency HTTP mirror for offline Roblox Studio headless bakes,
// plus PNG viewport proof verification (Node built-ins only).
//
// Usage:
//   node tooling/studio-local-mirror.mjs [--port 0] [--host 127.0.0.1] [--root <repo>] [--stage-dir <dir>]

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_STAGE_DIR = path.join(os.homedir(), '.cache', 'vibeos-roblox-studio', 'stage');
const DEFAULT_SIDEBAR_ONLY_DIR = path.join(
	os.homedir(),
	'.cache',
	'vibeos-roblox-studio',
	'auth-snapshot-sidebar-only',
);

const MIME_TYPES = {
	'.bin': 'application/octet-stream',
	'.css': 'text/css; charset=utf-8',
	'.csv': 'text/csv; charset=utf-8',
	'.gz': 'application/gzip',
	'.html': 'text/html; charset=utf-8',
	'.ico': 'image/x-icon',
	'.js': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.otf': 'font/otf',
	'.png': 'image/png',
	'.rbxm': 'application/octet-stream',
	'.svg': 'image/svg+xml',
	'.ttf': 'font/ttf',
	'.txt': 'text/plain; charset=utf-8',
	'.wasm': 'application/wasm',
	'.xml': 'application/xml; charset=utf-8',
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function getContentType(filePath) {
	const ext = path.extname(filePath).toLowerCase();
	return MIME_TYPES[ext] || 'application/octet-stream';
}

function hasTraversalSegment(rawPath) {
	if (rawPath.includes('\0') || rawPath.includes('\\')) {
		return true;
	}
	const parts = rawPath.split('/');
	for (const part of parts) {
		if (part === '..') {
			return true;
		}
	}
	return false;
}

function safeResolveUnder(baseDir, relPath) {
	if (hasTraversalSegment(relPath)) {
		return { ok: false, status: 403, reason: 'path traversal rejected' };
	}
	const baseResolved = path.resolve(baseDir);
	const stripped = relPath.replace(/^\/+/, '');
	const target = path.resolve(baseResolved, stripped);
	if (target !== baseResolved && !target.startsWith(baseResolved + path.sep)) {
		return { ok: false, status: 403, reason: 'path traversal rejected' };
	}
	if (!fs.existsSync(baseResolved)) {
		return { ok: false, status: 404, reason: 'mount directory missing' };
	}
	if (!fs.existsSync(target)) {
		return { ok: false, status: 404, reason: 'not found' };
	}
	let realBase;
	let realTarget;
	try {
		realBase = fs.realpathSync(baseResolved);
		realTarget = fs.realpathSync(target);
	} catch {
		return { ok: false, status: 404, reason: 'not found' };
	}
	if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
		return { ok: false, status: 403, reason: 'symlink escape rejected' };
	}
	let stat;
	try {
		stat = fs.statSync(realTarget);
	} catch {
		return { ok: false, status: 404, reason: 'not found' };
	}
	if (!stat.isFile()) {
		return { ok: false, status: 404, reason: 'not a file' };
	}
	return { ok: true, filePath: realTarget, size: stat.size };
}

export function buildMirrorRoutes(options = {}) {
	const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
	const stageDir = path.resolve(options.stageDir || DEFAULT_STAGE_DIR);
	const bundleDir = path.resolve(
		options.bundleDir || path.join(rootDir, 'public', 'app-bundles', 'roblox-studio'),
	);
	const runtimeDir = path.resolve(
		options.runtimeDir || path.join(rootDir, 'dist', 'vibestudio-runtime'),
	);
	const wasmDir = path.resolve(
		options.wasmDir || path.join(rootDir, 'public', 'vibedos-wasm'),
	);
	const sidebarOnlyDir = path.resolve(
		options.sidebarOnlyDir ||
			(fs.existsSync(path.join(bundleDir, 'auth-snapshot-sidebar-only'))
				? path.join(bundleDir, 'auth-snapshot-sidebar-only')
				: DEFAULT_SIDEBAR_ONLY_DIR),
	);

	return [
		{
			prefix: '/roblox-studio/auth-snapshot-sidebar-only/',
			dirs: [path.join(bundleDir, 'auth-snapshot-sidebar-only'), sidebarOnlyDir],
		},
		{
			prefix: '/app-bundles/roblox-studio/auth-snapshot-sidebar-only/',
			dirs: [path.join(bundleDir, 'auth-snapshot-sidebar-only'), sidebarOnlyDir],
		},
		{
			prefix: '/roblox-studio/',
			dirs: [bundleDir],
		},
		{
			prefix: '/app-bundles/roblox-studio/',
			dirs: [bundleDir],
		},
		{
			prefix: '/vibestudio-runtime/',
			dirs: [runtimeDir],
		},
		{
			prefix: '/vibedos-wasm/',
			dirs: [wasmDir],
		},
		{
			prefix: '/content/',
			dirs: [path.join(stageDir, 'content')],
		},
		{
			prefix: '/translations/',
			dirs: [
				path.join(stageDir, 'content', 'translations'),
				path.join(stageDir, 'ExtraContent', 'translations'),
			],
			manifestPrefixes: [
				'content/translations/',
				'extracontent/translations/',
			],
		},
		{
			exact: '/RobloxStudioRibbon.xml',
			file: path.join(stageDir, 'RobloxStudioRibbon.xml'),
		},
	];
}

function normalizeManifestKey(rawPath) {
	return String(rawPath).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

function createBundleManifestChecker(bundleDir) {
	const manifestPath = path.join(bundleDir, 'manifest.json');
	let cachedMtimeMs = -1;
	let cachedKeys = null;

	return function checkManifestKey(manifestKey) {
		let stat;
		try {
			stat = fs.statSync(manifestPath);
		} catch (err) {
			return {
				ok: false,
				error: 'manifest_unavailable',
				message: `Could not stat manifest.json at ${manifestPath}: ${err.message}`,
				manifestPath,
				manifestKey,
			};
		}

		if (cachedKeys === null || stat.mtimeMs !== cachedMtimeMs) {
			try {
				const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
				if (!Array.isArray(parsed?.files)) {
					return {
						ok: false,
						error: 'manifest_invalid',
						message: `manifest.json at ${manifestPath} is missing a files array`,
						manifestPath,
						manifestKey,
					};
				}
				const keys = new Set();
				for (const entry of parsed.files) {
					const entryPath = typeof entry === 'string' ? entry : entry?.path;
					if (typeof entryPath === 'string' && entryPath.length > 0) {
						keys.add(normalizeManifestKey(entryPath));
					}
				}
				cachedKeys = keys;
				cachedMtimeMs = stat.mtimeMs;
			} catch (err) {
				return {
					ok: false,
					error: 'manifest_invalid',
					message: `Could not parse manifest.json at ${manifestPath}: ${err.message}`,
					manifestPath,
					manifestKey,
				};
			}
		}

		if (!cachedKeys.has(manifestKey)) {
			return {
				ok: false,
				error: 'unmanifested_translation_file',
				message: `Translation file exists on disk but is missing from manifest.json (${manifestKey})`,
				manifestPath,
				manifestKey,
			};
		}

		return { ok: true, manifestPath, manifestKey };
	};
}

function sendJson(res, status, payload, isHead) {
	const body = Buffer.from(JSON.stringify(payload), 'utf8');
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': body.length,
		'Cache-Control': 'no-store',
		'Access-Control-Allow-Origin': '*',
	});
	res.end(isHead ? undefined : body);
}

function sendText(res, status, message, isHead) {
	const body = Buffer.from(message, 'utf8');
	res.writeHead(status, {
		'Content-Type': 'text/plain; charset=utf-8',
		'Content-Length': body.length,
		'Cache-Control': 'no-store',
		'Access-Control-Allow-Origin': '*',
	});
	res.end(isHead ? undefined : body);
}

function resolveRequestTarget(rawUrl, routes) {
	const queryIdx = rawUrl.indexOf('?');
	const rawPathname = queryIdx >= 0 ? rawUrl.slice(0, queryIdx) : rawUrl;
	if (!rawPathname.startsWith('/')) {
		return { ok: false, status: 400, reason: 'invalid request target' };
	}
	// Check raw pathname before decoding or normalization to catch encoded or literal traversal.
	if (hasTraversalSegment(rawPathname)) {
		return { ok: false, status: 403, reason: 'path traversal rejected' };
	}
	let decoded;
	try {
		decoded = decodeURIComponent(rawPathname);
	} catch {
		return { ok: false, status: 400, reason: 'malformed url encoding' };
	}
	if (hasTraversalSegment(decoded)) {
		return { ok: false, status: 403, reason: 'path traversal rejected' };
	}

	for (const route of routes) {
		if (route.exact && decoded === route.exact) {
			return safeResolveUnder(path.dirname(route.file), path.basename(route.file));
		}
		if (route.prefix && decoded.startsWith(route.prefix)) {
			const rel = decoded.slice(route.prefix.length);
			if (!rel || rel.endsWith('/')) {
				return { ok: false, status: 404, reason: 'directory listing disabled' };
			}
			let sawForbidden = false;
			for (let i = 0; i < route.dirs.length; i++) {
				const dir = route.dirs[i];
				const result = safeResolveUnder(dir, rel);
				if (result.ok) {
					const manifestPrefix = Array.isArray(route.manifestPrefixes)
						? route.manifestPrefixes[i]
						: null;
					if (manifestPrefix) {
						return {
							...result,
							urlPath: decoded,
							manifestKey: normalizeManifestKey(manifestPrefix + rel),
						};
					}
					return result;
				}
				if (result.status === 403) {
					sawForbidden = true;
				}
			}
			return sawForbidden
				? { ok: false, status: 403, reason: 'path traversal rejected' }
				: { ok: false, status: 404, reason: 'not found' };
		}
	}

	return { ok: false, status: 404, reason: 'not found' };
}

export function createStudioLocalMirrorServer(options = {}) {
	const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
	const bundleDir = path.resolve(
		options.bundleDir || path.join(rootDir, 'public', 'app-bundles', 'roblox-studio'),
	);
	const enforceTranslationManifest = options.enforceTranslationManifest !== false;
	const checkManifestKey = createBundleManifestChecker(bundleDir);
	const stats = {
		unmanifestedTranslationHits: 0,
		unmanifestedTranslationKeys: [],
	};
	const routes = buildMirrorRoutes({ ...options, rootDir, bundleDir });
	const server = http.createServer((req, res) => {
		const method = req.method || 'GET';
		const isHead = method === 'HEAD';
		if (method === 'OPTIONS') {
			res.writeHead(204, {
				'Access-Control-Allow-Origin': '*',
				'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
				'Access-Control-Allow-Headers': '*',
			});
			res.end();
			return;
		}
		if (method !== 'GET' && method !== 'HEAD') {
			sendText(res, 405, 'method not allowed', isHead);
			return;
		}

		const resolved = resolveRequestTarget(req.url || '/', routes);
		if (!resolved.ok) {
			sendText(res, resolved.status, resolved.reason, isHead);
			return;
		}

		if (resolved.manifestKey) {
			const check = checkManifestKey(resolved.manifestKey);
			if (!check.ok) {
				stats.unmanifestedTranslationHits++;
				if (!stats.unmanifestedTranslationKeys.includes(resolved.manifestKey)) {
					stats.unmanifestedTranslationKeys.push(resolved.manifestKey);
				}
				if (enforceTranslationManifest) {
					console.error(`[studio-local-mirror] ${check.message} (url=${resolved.urlPath})`);
					sendJson(
						res,
						500,
						{
							error: check.error,
							message: check.message,
							urlPath: resolved.urlPath,
							manifestKey: check.manifestKey,
							manifestPath: check.manifestPath,
						},
						isHead,
					);
					return;
				}
			}
		}

		res.writeHead(200, {
			'Content-Type': getContentType(resolved.filePath),
			'Content-Length': resolved.size,
			'Cache-Control': 'no-store',
			'Access-Control-Allow-Origin': '*',
		});
		if (isHead) {
			res.end();
			return;
		}
		const stream = fs.createReadStream(resolved.filePath);
		stream.on('error', () => {
			if (!res.headersSent) {
				sendText(res, 500, 'read error', false);
			} else {
				res.destroy();
			}
		});
		stream.pipe(res);
	});
	server.stats = stats;
	return server;
}

export async function startStudioLocalMirror(options = {}) {
	const host = options.host || '127.0.0.1';
	const port = options.port ?? 0;
	const server = createStudioLocalMirrorServer(options);

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, host, () => {
			server.off('error', reject);
			resolve();
		});
	});

	const addr = server.address();
	const actualPort = typeof addr === 'object' && addr ? addr.port : port;
	const baseUrl = `http://${host}:${actualPort}`;
	const close = () =>
		new Promise((resolve, reject) => {
			server.close(err => (err ? reject(err) : resolve()));
		});

	return { server, host, port: actualPort, baseUrl, stats: server.stats, close };
}

function sha256Hex(buffer) {
	return crypto.createHash('sha256').update(buffer).digest('hex');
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

function decodePngRgba(buffer) {
	if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
		throw new Error('Invalid PNG signature');
	}
	let offset = 8;
	let ihdr = null;
	let palette = null;
	const idatChunks = [];

	while (offset + 8 <= buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const dataStart = offset + 8;
		const dataEnd = dataStart + length;
		if (dataEnd + 4 > buffer.length) {
			throw new Error(`Truncated PNG chunk: ${type}`);
		}
		const chunkData = buffer.subarray(dataStart, dataEnd);
		if (type === 'IHDR') {
			if (length !== 13) {
				throw new Error('Invalid PNG IHDR length');
			}
			ihdr = {
				width: chunkData.readUInt32BE(0),
				height: chunkData.readUInt32BE(4),
				bitDepth: chunkData[8],
				colorType: chunkData[9],
				compression: chunkData[10],
				filter: chunkData[11],
				interlace: chunkData[12],
			};
		} else if (type === 'PLTE') {
			palette = chunkData;
		} else if (type === 'IDAT') {
			idatChunks.push(chunkData);
		} else if (type === 'IEND') {
			break;
		}
		offset = dataEnd + 4;
	}

	if (!ihdr) {
		throw new Error('Missing PNG IHDR chunk');
	}
	if (ihdr.width === 0 || ihdr.height === 0) {
		throw new Error('PNG has zero dimensions');
	}
	if (ihdr.compression !== 0 || ihdr.filter !== 0) {
		throw new Error(`Unsupported PNG compression/filter: ${ihdr.compression}/${ihdr.filter}`);
	}
	if (ihdr.interlace !== 0) {
		throw new Error(`Interlaced PNG is not supported (interlace=${ihdr.interlace})`);
	}
	if (ihdr.bitDepth !== 8) {
		throw new Error(`Unsupported PNG bit depth: ${ihdr.bitDepth}`);
	}

	let bpp;
	switch (ihdr.colorType) {
		case 0: // grayscale
		case 3: // indexed
			bpp = 1;
			break;
		case 2: // RGB
			bpp = 3;
			break;
		case 4: // grayscale + alpha
			bpp = 2;
			break;
		case 6: // RGBA
			bpp = 4;
			break;
		default:
			throw new Error(`Unsupported PNG color type: ${ihdr.colorType}`);
	}
	if (ihdr.colorType === 3 && !palette) {
		throw new Error('Indexed PNG is missing PLTE chunk');
	}

	const raw = zlib.inflateSync(Buffer.concat(idatChunks));
	const stride = ihdr.width * bpp;
	const expected = (stride + 1) * ihdr.height;
	if (raw.length < expected) {
		throw new Error(`Inflated PNG data too short: got ${raw.length}, expected ${expected}`);
	}

	const unfilter = new Uint8Array(stride * ihdr.height);
	for (let y = 0; y < ihdr.height; y++) {
		const filterType = raw[y * (stride + 1)];
		const rowIn = y * (stride + 1) + 1;
		const rowOut = y * stride;
		const prevRowOut = (y - 1) * stride;
		for (let x = 0; x < stride; x++) {
			const val = raw[rowIn + x];
			const left = x >= bpp ? unfilter[rowOut + x - bpp] : 0;
			const up = y > 0 ? unfilter[prevRowOut + x] : 0;
			const upLeft = y > 0 && x >= bpp ? unfilter[prevRowOut + x - bpp] : 0;
			let out;
			switch (filterType) {
				case 0:
					out = val;
					break;
				case 1:
					out = (val + left) & 0xff;
					break;
				case 2:
					out = (val + up) & 0xff;
					break;
				case 3:
					out = (val + ((left + up) >> 1)) & 0xff;
					break;
				case 4:
					out = (val + paethPredictor(left, up, upLeft)) & 0xff;
					break;
				default:
					throw new Error(`Invalid PNG scanline filter type: ${filterType}`);
			}
			unfilter[rowOut + x] = out;
		}
	}

	const rgba = new Uint8Array(ihdr.width * ihdr.height * 4);
	for (let y = 0; y < ihdr.height; y++) {
		for (let x = 0; x < ihdr.width; x++) {
			const src = y * stride + x * bpp;
			const dst = (y * ihdr.width + x) * 4;
			if (ihdr.colorType === 0) {
				const g = unfilter[src];
				rgba[dst] = g;
				rgba[dst + 1] = g;
				rgba[dst + 2] = g;
				rgba[dst + 3] = 255;
			} else if (ihdr.colorType === 2) {
				rgba[dst] = unfilter[src];
				rgba[dst + 1] = unfilter[src + 1];
				rgba[dst + 2] = unfilter[src + 2];
				rgba[dst + 3] = 255;
			} else if (ihdr.colorType === 3) {
				const pIdx = unfilter[src] * 3;
				rgba[dst] = palette[pIdx] ?? 0;
				rgba[dst + 1] = palette[pIdx + 1] ?? 0;
				rgba[dst + 2] = palette[pIdx + 2] ?? 0;
				rgba[dst + 3] = 255;
			} else if (ihdr.colorType === 4) {
				const g = unfilter[src];
				rgba[dst] = g;
				rgba[dst + 1] = g;
				rgba[dst + 2] = g;
				rgba[dst + 3] = unfilter[src + 1];
			} else {
				rgba[dst] = unfilter[src];
				rgba[dst + 1] = unfilter[src + 1];
				rgba[dst + 2] = unfilter[src + 2];
				rgba[dst + 3] = unfilter[src + 3];
			}
		}
	}

	return { width: ihdr.width, height: ihdr.height, rgba };
}

export function verifyViewportProofPng(pngPath, startPagePngPath) {
	const pngBytes = fs.readFileSync(pngPath);
	const sha256 = sha256Hex(pngBytes);

	let startPageSha256 = null;
	if (startPagePngPath) {
		const startBytes = fs.readFileSync(startPagePngPath);
		startPageSha256 = sha256Hex(startBytes);
		if (sha256 === startPageSha256) {
			throw new Error(
				`Viewport proof PNG ${pngPath} matches start page SHA-256 (${sha256})`,
			);
		}
	}

	const decoded = decodePngRgba(pngBytes);
	const { width, height, rgba } = decoded;
	const rectX = Math.floor(width * 0.25);
	const rectY = Math.floor(height * 0.25);
	const rectW = Math.max(1, Math.floor(width * 0.5));
	const rectH = Math.max(1, Math.floor(height * 0.5));

	const firstIdx = (rectY * width + rectX) * 4;
	const r0 = rgba[firstIdx];
	const g0 = rgba[firstIdx + 1];
	const b0 = rgba[firstIdx + 2];
	const a0 = rgba[firstIdx + 3];

	let nonUniform = false;
	const seenColors = new Set();
	for (let y = rectY; y < rectY + rectH; y++) {
		for (let x = rectX; x < rectX + rectW; x++) {
			const idx = (y * width + x) * 4;
			const r = rgba[idx];
			const g = rgba[idx + 1];
			const b = rgba[idx + 2];
			const a = rgba[idx + 3];
			if (r !== r0 || g !== g0 || b !== b0 || a !== a0) {
				nonUniform = true;
			}
			if (seenColors.size < 256) {
				seenColors.add((r << 24) | (g << 16) | (b << 8) | a);
			}
		}
	}

	if (!nonUniform) {
		throw new Error(
			`Viewport proof PNG ${pngPath} has a uniform central viewport rect (${rectX},${rectY},${rectW}x${rectH}) rgba=(${r0},${g0},${b0},${a0})`,
		);
	}

	return {
		ok: true,
		sha256,
		startPageSha256,
		width,
		height,
		centralRect: { x: rectX, y: rectY, width: rectW, height: rectH },
		uniqueColorsCapped: seenColors.size,
	};
}

function parseCliArgs(argv) {
	const opts = {
		host: '127.0.0.1',
		port: 0,
		rootDir: DEFAULT_ROOT,
		stageDir: DEFAULT_STAGE_DIR,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--port' && i + 1 < argv.length) {
			opts.port = Number(argv[++i]);
		} else if (arg.startsWith('--port=')) {
			opts.port = Number(arg.slice('--port='.length));
		} else if (arg === '--host' && i + 1 < argv.length) {
			opts.host = argv[++i];
		} else if (arg.startsWith('--host=')) {
			opts.host = arg.slice('--host='.length);
		} else if (arg === '--root' && i + 1 < argv.length) {
			opts.rootDir = argv[++i];
		} else if (arg.startsWith('--root=')) {
			opts.rootDir = arg.slice('--root='.length);
		} else if (arg === '--stage-dir' && i + 1 < argv.length) {
			opts.stageDir = argv[++i];
		} else if (arg.startsWith('--stage-dir=')) {
			opts.stageDir = arg.slice('--stage-dir='.length);
		}
	}
	return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
	const opts = parseCliArgs(process.argv.slice(2));
	startStudioLocalMirror(opts).then(
		mirror => {
			console.log(`[studio-local-mirror] listening on ${mirror.baseUrl}`);
			const shutdown = () => {
				mirror.close().finally(() => process.exit(0));
			};
			process.on('SIGINT', shutdown);
			process.on('SIGTERM', shutdown);
		},
		err => {
			console.error(`[studio-local-mirror] failed to start: ${err.message}`);
			process.exit(1);
		},
	);
}
