#!/usr/bin/env node
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let k = 0; k < 8; k++) {
		c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	}
	CRC_TABLE[i] = c >>> 0;
}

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
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
	const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		const rowStart = y * (stride + 1);
		raw[rowStart] = 0; // filter: None
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
	}
	const idat = zlib.deflateSync(raw, { level: 6 });
	return Buffer.concat([
		sig,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', idat),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function getRepoRoot() {
	if (process.env.VIBEOS_ROOT && fs.existsSync(path.join(process.env.VIBEOS_ROOT, 'src/dom/apps.ts'))) {
		return path.resolve(process.env.VIBEOS_ROOT);
	}
	return DEFAULT_REPO_ROOT;
}

function resolveAssetUrlToLocal(url, repoRoot) {
	if (!url || typeof url !== 'string') return null;
	if (path.isAbsolute(url) && fs.existsSync(url)) return url;

	const mappings = [
		['/roblox-studio/', ['/home/dev/.cache/vibeos-roblox-studio/stage', '/tmp/roblox-studio-build/stage/RobloxStudio', '/tmp/roblox-studio-build/stage']],
		['/roblox-player/', ['/home/dev/.cache/vibeos-roblox-player/stage']],
		['/win32-games/', [path.join(repoRoot, 'public/win32-games')]],
		['/appfiles/', [path.join(repoRoot, 'appfiles'), path.join(repoRoot, 'public/appfiles')]],
		['/', [path.join(repoRoot, 'public')]],
	];

	for (const [prefix, roots] of mappings) {
		if (!url.startsWith(prefix)) continue;
		const rel = url.slice(prefix.length).replace(/^\/+/, '');
		for (const root of roots) {
			const candidate = path.join(root, rel);
			if (fs.existsSync(candidate)) return candidate;
		}
		return path.join(roots[0], rel);
	}
	return null;
}

function readAssetBytes(localPath, url) {
	const raw = fs.readFileSync(localPath);
	if (url && url.toLowerCase().endsWith('.gz')) {
		return new Uint8Array(zlib.gunzipSync(raw));
	}
	return new Uint8Array(raw);
}

function findMatchingBrace(text, openIndex) {
	let depth = 0;
	let inSingle = false;
	let inDouble = false;
	let inTemplate = false;
	let inLineComment = false;
	let inBlockComment = false;

	for (let i = openIndex; i < text.length; i++) {
		const ch = text[i];
		const next = text[i + 1];

		if (inLineComment) {
			if (ch === '\n') inLineComment = false;
			continue;
		}
		if (inBlockComment) {
			if (ch === '*' && next === '/') {
				inBlockComment = false;
				i++;
			}
			continue;
		}
		if (inSingle) {
			if (ch === '\\') i++;
			else if (ch === "'") inSingle = false;
			continue;
		}
		if (inDouble) {
			if (ch === '\\') i++;
			else if (ch === '"') inDouble = false;
			continue;
		}
		if (inTemplate) {
			if (ch === '\\') i++;
			else if (ch === '`') inTemplate = false;
			continue;
		}
		if (ch === '/' && next === '/') {
			inLineComment = true;
			i++;
			continue;
		}
		if (ch === '/' && next === '*') {
			inBlockComment = true;
			i++;
			continue;
		}
		if (ch === "'") {
			inSingle = true;
			continue;
		}
		if (ch === '"') {
			inDouble = true;
			continue;
		}
		if (ch === '`') {
			inTemplate = true;
			continue;
		}
		if (ch === '{' || ch === '[' || ch === '(') {
			depth++;
		} else if (ch === '}' || ch === ']' || ch === ')') {
			depth--;
			if (depth === 0) return i;
		}
	}
	return -1;
}

function unescapeStringLiteral(raw) {
	return raw.replace(/\\\\/g, '\\').replace(/\\'/g, "'").replace(/\\"/g, '"');
}

function extractStringField(block, field) {
	const re = new RegExp(`\\b${field}\\s*:\\s*(['"])((?:\\\\.|(?!\\1).)*)\\1`);
	const m = block.match(re);
	return m ? unescapeStringLiteral(m[2]) : undefined;
}

function extractNumberField(block, field) {
	const re = new RegExp(`\\b${field}\\s*:\\s*(\\d+(?:\\.\\d+)?)`);
	const m = block.match(re);
	return m ? Number(m[1]) : undefined;
}

function extractStringArrayField(block, field) {
	const re = new RegExp(`\\b${field}\\s*:\\s*\\[`);
	const m = block.match(re);
	if (!m) return [];
	const openIdx = m.index + m[0].length - 1;
	const closeIdx = findMatchingBrace(block, openIdx);
	if (closeIdx < 0) return [];
	const inner = block.slice(openIdx + 1, closeIdx);
	const out = [];
	const strRe = /(['"])((?:\\.|(?!\1).)*)\1/g;
	let sm;
	while ((sm = strRe.exec(inner))) {
		out.push(unescapeStringLiteral(sm[2]));
	}
	return out;
}

function extractEnvField(block) {
	const m = block.match(/\benv\s*:\s*\{/);
	if (!m) return {};
	const openIdx = m.index + m[0].length - 1;
	const closeIdx = findMatchingBrace(block, openIdx);
	if (closeIdx < 0) return {};
	const inner = block.slice(openIdx + 1, closeIdx);
	const out = {};
	const kvRe = /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(['"])((?:\\.|(?!\2).)*)\2/g;
	let km;
	while ((km = kvRe.exec(inner))) {
		out[km[1]] = unescapeStringLiteral(km[3]);
	}
	return out;
}

function extractUrlNameListField(block, field) {
	const re = new RegExp(`\\b${field}\\s*:\\s*\\[`);
	const m = block.match(re);
	if (!m) return [];
	const openIdx = m.index + m[0].length - 1;
	const closeIdx = findMatchingBrace(block, openIdx);
	if (closeIdx < 0) return [];
	const inner = block.slice(openIdx + 1, closeIdx);
	const out = [];
	const objRe = /\{([^}]*)\}/g;
	let om;
	while ((om = objRe.exec(inner))) {
		const url = extractStringField(om[1], 'url');
		const name = extractStringField(om[1], 'name');
		if (url && name) out.push({ url, name });
	}
	return out;
}

function extractExtraFilesField(block) {
	return extractUrlNameListField(block, 'extraFiles');
}

function extractExtraDirsField(block) {
	return extractUrlNameListField(block, 'extraDirs');
}

function collectFilesRecursive(rootDir, namePrefix) {
	const out = [];
	const cleanPrefix = String(namePrefix || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	const walk = (dir, relBase) => {
		const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const fullPath = path.join(dir, entry.name);
			const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				walk(fullPath, rel);
			} else if (entry.isFile()) {
				out.push({ fullPath, name: cleanPrefix ? `${cleanPrefix}/${rel}` : rel });
			}
		}
	};
	walk(rootDir, '');
	return out;
}

function extractIconConstants(source) {
	const map = new Map();
	const re = /const\s+([A-Z0-9_]+_ICON)\s*=\s*(['"])((?:\\.|(?!\2).)*)\2/g;
	let m;
	while ((m = re.exec(source))) {
		map.set(m[1], unescapeStringLiteral(m[3]));
	}
	return map;
}

function parseBundledApps(repoRoot) {
	const appsPath = path.join(repoRoot, 'src/dom/apps.ts');
	const source = fs.readFileSync(appsPath, 'utf8');
	const iconConsts = extractIconConstants(source);
	const apps = [];

	let cursor = 0;
	while (cursor < source.length) {
		const idx = source.indexOf('openBundledWin32App(', cursor);
		if (idx < 0) break;
		cursor = idx + 'openBundledWin32App('.length;
		// Skip helper definition in loadWin32Runner().then(...)
		const parenClose = findMatchingBrace(source, idx + 'openBundledWin32App'.length);
		if (parenClose < 0) continue;
		const callBody = source.slice(idx, parenClose + 1);
		const objIdx = callBody.indexOf('{');
		if (objIdx < 0) continue;
		const objClose = findMatchingBrace(callBody, objIdx);
		if (objClose < 0) continue;
		const specText = callBody.slice(objIdx, objClose + 1);

		const id = extractStringField(specText, 'id');
		const exeUrl = extractStringField(specText, 'exeUrl');
		const exeName = extractStringField(specText, 'exeName');
		if (!id || !exeUrl || !exeName) continue;

		let iconUrl = extractStringField(specText, 'icon');
		if (!iconUrl) {
			const iconRef = specText.match(/\bicon\s*:\s*([A-Z0-9_]+_ICON)\b/);
			if (iconRef && iconConsts.has(iconRef[1])) {
				iconUrl = iconConsts.get(iconRef[1]);
			} else {
				const winxpRef = specText.match(/\bicon\s*:\s*winxpIcon\(\s*['"]([^'"]+)['"]\s*\)/);
				if (winxpRef) iconUrl = `/icons/windows-xp/${winxpRef[1]}`;
			}
		}

		apps.push({
			id,
			title: extractStringField(specText, 'title') ?? id,
			exeUrl,
			exeName,
			cwd: extractStringField(specText, 'cwd') ?? `C:\\${exeName.replace(/\.exe$/i, '')}`,
			extraFiles: extractExtraFilesField(specText),
			extraDirs: extractExtraDirsField(specText),
			args: extractStringArrayField(specText, 'args'),
			env: extractEnvField(specText),
			memoryMb: extractNumberField(specText, 'memoryMb') ?? 48,
			maxMemoryMb: extractNumberField(specText, 'maxMemoryMb') ?? 128,
			iconUrl: iconUrl ?? null,
		});
	}

	return { apps, source, iconConsts };
}

function summarizeBundledApps(repoRoot) {
	const { apps } = parseBundledApps(repoRoot);
	return apps.map((app) => {
		const localExePath = resolveAssetUrlToLocal(app.exeUrl, repoRoot);
		const staged = Boolean(localExePath && fs.existsSync(localExePath));
		const missingExtraFiles = [];
		for (const f of app.extraFiles) {
			const lp = resolveAssetUrlToLocal(f.url, repoRoot);
			if (!lp || !fs.existsSync(lp)) missingExtraFiles.push({ name: f.name, url: f.url, expected: lp });
		}
		const missingExtraDirs = [];
		for (const d of app.extraDirs ?? []) {
			const lp = resolveAssetUrlToLocal(d.url, repoRoot);
			if (!lp || !fs.existsSync(lp) || !fs.statSync(lp).isDirectory()) {
				missingExtraDirs.push({ name: d.name, url: d.url, expected: lp });
			}
		}
		return {
			id: app.id,
			title: app.title,
			exe_url: app.exeUrl,
			exe_name: app.exeName,
			local_exe_path: localExePath,
			staged,
			cwd: app.cwd,
			extra_files_count: app.extraFiles.length,
			extra_dirs_count: (app.extraDirs ?? []).length,
			missing_extra_files: missingExtraFiles,
			missing_extra_dirs: missingExtraDirs,
			args: app.args,
			env: app.env,
			memory_mb: app.memoryMb,
			max_memory_mb: app.maxMemoryMb,
			icon_url: app.iconUrl,
		};
	});
}

function verifyMenu(repoRoot) {
	const { apps, source, iconConsts } = parseBundledApps(repoRoot);
	const games = [];

	// game('id', 'Name', 'url', w, h, [...], gameIcon('...'))
	const gameRe = /\bgame\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*['"][^'"]+['"][^\n]*?gameIcon\(\s*['"]([^'"]+)['"]\s*\)\s*\)/g;
	let m;
	while ((m = gameRe.exec(source))) {
		const iconArg = m[3];
		const url = iconArg.startsWith('/') ? iconArg : `/icons/games/${iconArg}`;
		games.push({ id: m[1], name: m[2], icon_url: url, source: 'game()' });
	}

	// vmGame('Name', 'profile', gameIcon('...'))
	const vmGameRe = /\bvmGame\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*gameIcon\(\s*['"]([^'"]+)['"]\s*\)\s*\)/g;
	while ((m = vmGameRe.exec(source))) {
		const iconArg = m[3];
		const url = iconArg.startsWith('/') ? iconArg : `/icons/games/${iconArg}`;
		games.push({ id: `vm-${m[2]}`, name: m[1], icon_url: url, source: 'vmGame()' });
	}

	// Explicit Game objects: DOOM, Roblox (Web), Serial Experiments Lain (PSX), Roblox Studio, Roblox Player
	const seenIds = new Set(games.map((g) => g.id));
	const inlineObjRe = /\{\s*id\s*:\s*['"]([^'"]+)['"]/g;
	while ((m = inlineObjRe.exec(source))) {
		const id = m[1];
		const closeIdx = findMatchingBrace(source, m.index);
		if (closeIdx < 0) continue;
		const block = source.slice(m.index, closeIdx + 1);
		if (!/\bapi\.openWebApp\s*\(/.test(block)) continue;
		const name = extractStringField(block, 'name') || id;
		const iconCall = block.match(/\bicon\s*:\s*gameIcon\(\s*(?:(['"])([^'"]+)\1|([A-Za-z_][A-Za-z0-9_]*))\s*\)/);
		if (!iconCall) continue;
		const iconArg = iconCall[2] ?? iconConsts.get(iconCall[3]);
		if (!iconArg) continue;
		const url = iconArg.startsWith('/') ? iconArg : `/icons/games/${iconArg}`;
		if (seenIds.has(id)) continue;
		seenIds.add(id);
		games.push({ id, name, icon_url: url, source: 'openWebApp' });
	}
	for (const app of apps) {
		if (app.iconUrl && !seenIds.has(app.id)) {
			seenIds.add(app.id);
			games.push({ id: app.id, name: app.title, icon_url: app.iconUrl, source: 'openBundledWin32App' });
		}
	}

	const missingIcons = [];
	const iconToIds = new Map();
	for (const g of games) {
		const lp = resolveAssetUrlToLocal(g.icon_url, repoRoot);
		const exists = lp && fs.existsSync(lp);
		const size = exists ? fs.statSync(lp).size : 0;
		if (!exists || size <= 0) {
			missingIcons.push({ id: g.id, name: g.name, icon_url: g.icon_url, expected: lp });
		}
		if (!iconToIds.has(g.icon_url)) iconToIds.set(g.icon_url, []);
		iconToIds.get(g.icon_url).push(g.id);
	}

	const duplicateIcons = [];
	for (const [iconUrl, ids] of iconToIds.entries()) {
		if (ids.length > 1) duplicateIcons.push({ icon_url: iconUrl, ids });
	}

	const appsChecked = summarizeBundledApps(repoRoot).map((a) => ({
		id: a.id,
		title: a.title,
		staged: a.staged,
		extra_files_count: a.extra_files_count,
		extra_dirs_count: a.extra_dirs_count,
		missing_extra_files_count: a.missing_extra_files.length,
		missing_extra_files: a.missing_extra_files,
		missing_extra_dirs_count: a.missing_extra_dirs.length,
		missing_extra_dirs: a.missing_extra_dirs,
		has_qt_plugin_env: a.id === 'roblox-studio'
			? Boolean(a.env.QT_PLUGIN_PATH && a.env.QML2_IMPORT_PATH)
			: undefined,
	}));

	const appsOk = appsChecked.every((a) => a.staged && a.missing_extra_files_count === 0 && a.missing_extra_dirs_count === 0);
	const ok = missingIcons.length === 0 && duplicateIcons.length === 0 && appsOk;

	return {
		ok,
		total_games: games.length,
		unique_icons: iconToIds.size,
		missing_icons: missingIcons,
		duplicate_icons: duplicateIcons,
		games,
		apps_checked: appsChecked,
	};
}

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	return {
		files,
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			const pfx = p === '/' ? '/' : p + '/';
			const out = new Set();
			for (const d of dirs) {
				if (d !== p && d.startsWith(pfx)) out.add(d.slice(pfx.length).split('/')[0]);
			}
			for (const f of files.keys()) {
				if (f.startsWith(pfx)) out.add(f.slice(pfx.length).split('/')[0]);
			}
			return [...out];
		},
		async mkdir(p, opts) {
			if (opts?.recursive) ensureParents(p + '/_');
			dirs.add(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 0 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
		},
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
}

function quoteWinArg(arg) {
	if (/[\s"]/.test(arg)) return `"${arg.replace(/"/g, '\\"')}"`;
	return arg;
}

async function runApp(repoRoot, opts) {
	const { apps } = parseBundledApps(repoRoot);
	const spec = opts.app_id ? apps.find((a) => a.id === opts.app_id) : null;
	if (opts.app_id && !spec) {
		return { ok: false, app_id: opts.app_id, error: `Unknown app_id: ${opts.app_id}` };
	}

	const exePath = opts.exe_path ?? (spec ? resolveAssetUrlToLocal(spec.exeUrl, repoRoot) : null);
	if (!exePath || !fs.existsSync(exePath)) {
		return {
			ok: false,
			app_id: opts.app_id ?? null,
			exe: exePath,
			error: `Executable not found locally: ${exePath}`,
		};
	}

	const exeName = spec?.exeName ?? path.basename(exePath);
	const cwd = opts.cwd ?? spec?.cwd ?? `C:\\${exeName.replace(/\.exe$/i, '')}`;
	const args = Array.isArray(opts.args) ? opts.args : (spec?.args ?? []);
	const env = { ...(spec?.env ?? {}), ...(opts.env ?? {}) };
	const extraFilesSpec = Array.isArray(opts.extra_files) ? opts.extra_files : (spec?.extraFiles ?? []);
	const extraDirsSpec = Array.isArray(opts.extra_dirs) ? opts.extra_dirs : (spec?.extraDirs ?? []);
	const memoryMb = Number(opts.memory_mb ?? spec?.memoryMb ?? 48);
	const maxMemoryMb = Number(opts.max_memory_mb ?? spec?.maxMemoryMb ?? 128);
	const frames = Math.max(1, Number(opts.frames ?? 60));
	const maxInsnsPerFrame = Math.max(1000, Number(opts.max_insns_per_frame ?? 200_000));
	const maxWallMs = Math.max(50, Number(opts.max_wall_ms ?? 1000));
	const jitTiering = opts.jit_tiering ?? 'eager';
	const screenshotFormat = opts.screenshot_format ?? 'path';
	const ephemeralDir = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'vibebox', 'snapshots', 'ephemeral');

	const files = { [exeName]: new Uint8Array(fs.readFileSync(exePath)) };
	const missingExtra = [];
	for (const ef of extraFilesSpec) {
		const lp = ef.path ?? resolveAssetUrlToLocal(ef.url, repoRoot);
		if (!lp || !fs.existsSync(lp)) {
			missingExtra.push({ name: ef.name, url: ef.url, expected: lp });
			continue;
		}
		files[ef.name] = readAssetBytes(lp, ef.url);
	}
	for (const ed of extraDirsSpec) {
		const lp = ed.path ?? resolveAssetUrlToLocal(ed.url, repoRoot);
		if (!lp || !fs.existsSync(lp) || !fs.statSync(lp).isDirectory()) {
			missingExtra.push({ name: ed.name, url: ed.url, expected: lp });
			continue;
		}
		for (const item of collectFilesRecursive(lp, ed.name)) {
			if (!(item.name in files)) {
				files[item.name] = new Uint8Array(fs.readFileSync(item.fullPath));
			}
		}
	}

	const { NtKernel } = await import('../src/nt/ntoskrnl.ts');
	const { X86HleKernel } = await import('../src/nt/x86hle/runner.ts');
	const { createFetchWinNetTransport } = await import('../src/nt/x86hle/winNet.ts');

	const stdoutChunks = [];
	const stderrChunks = [];
	let lastFramebuffer = null;
	let exitInfo = null;
	let runtimeError = null;
	let runtimeErrorStack = null;

	const exeWinPath = `${cwd.replace(/\\+$/, '')}\\${exeName}`;
	const commandLine = args.length > 0
		? [quoteWinArg(exeWinPath), ...args.map(quoteWinArg)].join(' ')
		: quoteWinArg(exeWinPath);

function createNodeTcpStreamOpener() {
	return (host, port, kind) => {
		if (kind !== 'tcp') {
			throw new Error(`Unsupported stream kind: ${kind}`);
		}
		const chunks = [];
		let queuedBytes = 0;
		let closed = false;
		let closeReason = 0;
		let established = false;
		let onReadable = null;
		const waiters = [];
		const estWaiters = [];
		const wake = (list) => {
			while (list.length > 0) list.shift()();
		};
		const notify = () => {
			wake(waiters);
			if (established || closed) wake(estWaiters);
			onReadable?.();
		};
		const sock = net.createConnection({ host, port });
		sock.setNoDelay(true);
		sock.on('connect', () => {
			established = true;
			notify();
		});
		sock.on('data', (buf) => {
			chunks.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice());
			queuedBytes += buf.byteLength;
			notify();
		});
		sock.on('end', () => {
			closed = true;
			closeReason = 0x02;
			notify();
		});
		sock.on('close', (hadError) => {
			closed = true;
			if (closeReason === 0) closeReason = hadError ? 0x03 : 0x02;
			notify();
		});
		sock.on('error', (err) => {
			closed = true;
			closeReason = err?.code === 'ECONNREFUSED' ? 0x44 : err?.code === 'ETIMEDOUT' ? 0x43 : 0x03;
			notify();
		});
		return {
			kind,
			host,
			port,
			get available() { return queuedBytes; },
			get closed() { return closed; },
			get closeReason() { return closeReason; },
			get established() { return established; },
			get bufferedAmount() { return sock.writableLength; },
			get onReadable() { return onReadable; },
			set onReadable(fn) { onReadable = fn; },
			send(data) {
				if (!closed) sock.write(data);
			},
			read(max, peek = false) {
				if (queuedBytes === 0 || max <= 0) return null;
				const out = new Uint8Array(Math.min(max, queuedBytes));
				let off = 0;
				let ci = 0;
				while (off < out.length && ci < chunks.length) {
					const c = chunks[ci];
					const take = Math.min(c.length, out.length - off);
					out.set(c.subarray(0, take), off);
					off += take;
					if (!peek) {
						if (take === c.length) chunks.shift();
						else chunks[0] = c.subarray(take);
						queuedBytes -= take;
					} else {
						ci++;
					}
				}
				return out.subarray(0, off);
			},
			waitReadable(timeoutMs = 0) {
				if (queuedBytes > 0 || closed) return Promise.resolve();
				return new Promise((resolve) => {
					const done = () => {
						if (timer) clearTimeout(timer);
						resolve();
					};
					waiters.push(done);
					const timer = timeoutMs > 0 ? setTimeout(done, timeoutMs) : null;
				});
			},
			waitEstablished(timeoutMs = 0) {
				if (established || closed) return Promise.resolve();
				return new Promise((resolve) => {
					const done = () => {
						if (timer) clearTimeout(timer);
						resolve();
					};
					estWaiters.push(done);
					const timer = timeoutMs > 0 ? setTimeout(done, timeoutMs) : null;
				});
			},
			waitWritable() {
				return Promise.resolve();
			},
			close() {
				closed = true;
				if (closeReason === 0) closeReason = 0x02;
				sock.destroy();
				notify();
			},
		};
	};
}

	const baseNet = createFetchWinNetTransport((url, init) => fetch(url, init));
	const kernel = new NtKernel(createMemoryFs());
	const runner = new X86HleKernel({
		kernel,
		commandLine,
		jitTiering,
		memoryMb,
		maxMemoryMb,
		env,
		netTransport: {
			fetch: baseNet.fetch,
			openStream: createNodeTcpStreamOpener(),
		},
		callbacks: {
			onStdout: (t) => { if (stdoutChunks.length < 128) stdoutChunks.push(t); },
			onStderr: (t) => { if (stderrChunks.length < 128) stderrChunks.push(t); },
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				if (width > 0 && height > 0 && rgba && rgba.length >= width * height * 4) {
					lastFramebuffer = { hwnd, width, height, rgba: new Uint8Array(rgba) };
				}
			},
		},
	});

	const t0 = performance.now();
	let totalInstructions = 0;
	let lastRes = null;
	const apiCounts = new Map();

	if (runner.win32?.tryDispatchSync) {
		const origSync = runner.win32.tryDispatchSync.bind(runner.win32);
		const origDisp = runner.win32.dispatch.bind(runner.win32);
		const record = (thunkAddr) => {
			const e = runner.imports.resolve(thunkAddr);
			const key = e ? `${e.dllName}!${e.funcName}` : `0x${(thunkAddr >>> 0).toString(16)}`;
			apiCounts.set(key, (apiCounts.get(key) ?? 0) + 1);
		};
		runner.win32.tryDispatchSync = (cpu, thunkAddr) => { record(thunkAddr); return origSync(cpu, thunkAddr); };
		runner.win32.dispatch = (cpu, thunkAddr) => { record(thunkAddr); return origDisp(cpu, thunkAddr); };
	}

	try {
		await runner.loadBundle({ exeName, files, cwd });

		for (let f = 0; f < frames; f++) {
			const res = await runner.runFrame(maxInsnsPerFrame, maxWallMs);
			lastRes = res;
			// res.instructions is the cumulative cpu.instructionCount, not a per-frame delta.
			totalInstructions = res.instructions;
			if (res.exited || res.halted) {
				exitInfo = { exited: Boolean(res.exited), exit_code: res.exitCode ?? 0, halted: Boolean(res.halted) };
				break;
			}
			await new Promise((resolve) => setImmediate(resolve));
		}
	} catch (err) {
		runtimeError = err instanceof Error ? err.message : String(err);
		runtimeErrorStack = err instanceof Error ? err.stack ?? null : null;
		const activeInsns = runner.x64Cpu ? runner.x64Cpu.instructionCount : runner.cpu.instructionCount;
		if (activeInsns > totalInstructions) totalInstructions = activeInsns;
	}

	const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
	const mips = elapsedMs > 0 ? Math.round((totalInstructions / (elapsedMs / 1000)) / 1e4) / 100 : 0;
	const stderr = (stderrChunks.join('') || lastRes?.stderr || '').trim();
	const stdout = (stdoutChunks.join('') || lastRes?.stdout || '').trim();

	let loadedModules = [];
	let importStats = null;
	let windows = [];
	try { loadedModules = runner.moduleLoader.listModules().map((m) => m.name); } catch {}
	try { importStats = runner.moduleLoader.importStats; } catch {}
	try {
		windows = (runner.getWindowTreeSnapshot?.().windows ?? []).map((w) => ({
			hwnd: w.hwnd,
			title: w.title,
			class_name: w.className,
			visible: w.visible,
			width: w.width,
			height: w.height,
		}));
	} catch {}

	if (!lastFramebuffer) {
		try {
			const snap = runner.getWindowTreeSnapshot?.();
			for (const w of snap?.windows ?? []) {
				const fb = w.framebuffer;
				if (w.width > 0 && w.height > 0 && fb && fb.length >= w.width * w.height * 4) {
					lastFramebuffer = { hwnd: w.hwnd, width: w.width, height: w.height, rgba: new Uint8Array(fb) };
					break;
				}
			}
		} catch {}
	}

	let screenshotPath = null;
	let base64 = undefined;
	if (lastFramebuffer && screenshotFormat !== 'none') {
		const png = encodeRgbaPng(lastFramebuffer.width, lastFramebuffer.height, lastFramebuffer.rgba);
		if (opts.screenshot_path || screenshotFormat === 'path') {
			const safeId = String(opts.app_id ?? path.basename(exePath, path.extname(exePath))).replace(/[^a-zA-Z0-9_-]/g, '_');
			const targetPath = opts.screenshot_path ?? path.join(ephemeralDir, `app-${safeId}-${Date.now()}.png`);
			fs.mkdirSync(path.dirname(targetPath), { recursive: true });
			fs.writeFileSync(targetPath, png);
			screenshotPath = targetPath;
		}
		if (screenshotFormat === 'base64') {
			base64 = png.toString('base64');
		}
	}

	const exitedNonZero = Boolean(exitInfo?.exited && exitInfo.exit_code !== 0);
	const ok = !runtimeError && !exitedNonZero;

	const result = {
		ok,
		headless: true,
		acceleration: jitTiering,
		app_id: opts.app_id ?? null,
		exe: exePath,
		cwd,
		args,
		env,
		missing_extra_files: missingExtra,
		elapsed_ms: elapsedMs,
		instructions: totalInstructions,
		mips,
		exited: Boolean(lastRes?.exited),
		exit_code: lastRes?.exitCode ?? null,
		halted: Boolean(lastRes?.halted),
		error: runtimeError,
		error_stack: runtimeErrorStack,
		stdout: stdout.slice(0, 4000),
		stderr: stderr.slice(0, 4000),
		mem_mb: Math.round((runner.mem.byteLength / 1048576) * 10) / 10,
		import_stats: importStats,
		loaded_modules: loadedModules,
		windows,
		unique_apis: apiCounts.size,
		top_apis: [...apiCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20),
		framebuffer: lastFramebuffer ? { hwnd: lastFramebuffer.hwnd, width: lastFramebuffer.width, height: lastFramebuffer.height } : null,
		screenshot_path: screenshotPath,
	};
	if (base64) result.base64 = base64;
	return result;
}

async function smokeTest(repoRoot, opts) {
	const menu = verifyMenu(repoRoot);
	const requested = opts.app_ids;
	let ids;
	if (requested === 'all') {
		ids = summarizeBundledApps(repoRoot).filter((a) => a.staged).map((a) => a.id);
	} else if (Array.isArray(requested) && requested.length > 0) {
		ids = requested;
	} else {
		ids = ['game-doom-win32', 'roblox-studio'];
	}

	const results = [];
	for (const id of ids) {
		const res = await runApp(repoRoot, {
			app_id: id,
			frames: opts.frames ?? (id === 'roblox-studio' ? 80 : 30),
			max_insns_per_frame: opts.max_insns_per_frame ?? 200_000,
			max_wall_ms: opts.max_wall_ms ?? 1000,
		});
		results.push(res);
	}
	const ok = menu.ok && results.every((r) => r.ok);
	return { ok, menu, results };
}

async function main() {
	const repoRoot = getRepoRoot();
	const subcmd = process.argv[2] ?? 'list';
	const rawArg = process.argv[3];
	let opts = {};
	if (rawArg) {
		opts = JSON.parse(rawArg);
	} else if (!process.stdin.isTTY) {
		const chunks = [];
		for await (const chunk of process.stdin) chunks.push(chunk);
		const text = Buffer.concat(chunks).toString('utf8').trim();
		if (text) opts = JSON.parse(text);
	}

	let output;
	switch (subcmd) {
		case 'list':
			output = { ok: true, repo_root: repoRoot, apps: summarizeBundledApps(repoRoot) };
			break;
		case 'run':
			output = await runApp(repoRoot, opts);
			break;
		case 'verify-menu':
			output = verifyMenu(repoRoot);
			break;
		case 'smoke-test':
			output = await smokeTest(repoRoot, opts);
			break;
		default:
			throw new Error(`Unknown subcommand: ${subcmd} (expected list, run, verify-menu, smoke-test)`);
	}

	process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

main().catch((err) => {
	process.stderr.write(`[mcp-app-runner] ${err?.stack ?? err}\n`);
	process.exit(1);
});
