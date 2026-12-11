#!/usr/bin/env node
// Builds the data for the system analyzer page (public/analyzer/index.html):
//   public/analyzer/graph.json.br   symbol graph (tooling/compile-symbols.mjs) plus the views
//   tooling/data/analyzer-summary.txt  the human-readable summary (not served: it names
//                                     files in full, see redactCanaries in compile-symbols.mjs)
//   public/analyzer/brotli-decode.js  the vendored Brotli decoder (src/dos/brotliDecodeVendor.js)
//                                     for browsers without DecompressionStream('brotli')
//
// Views:
//   fs       volumes: the session root image (public/native/session/rootfs.json), every VM disk
//            in public/catalogs/vm-dir-index.json.br (children loaded by the page on demand),
//            the deployed site (dist/, else public/) and the vibeDOS catalog (program packs,
//            .vapp.br app bundles, AOT wasm modules)
//   arch     src/, rust/ and native/ files grouped into blocks and subsystems
//   targets  what the browser build and the vibeNative build include
//   pe       catalog programs the page can fetch and parse in full, and local PE files
//
// Brotli sizes are quality 5 (source files, dist/_astro) and cached in
// ~/.cache/vibeos-analyzer/br-cache.json by path, size and mtime, so a rerun takes seconds.
//
// Usage: node tooling/build-analyzer.mjs [--no-dist-br]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT, compileSymbols, summarize, writeGraph, FILE_DTS } from './compile-symbols.mjs';

const OUT_DIR = path.join(ROOT, 'public/analyzer');
const CACHE_PATH = path.join(os.homedir(), '.cache/vibeos-analyzer/br-cache.json');
const FILE_NATIVE = 4;
const args = process.argv.slice(2);
const log = (m) => console.error('[build-analyzer] ' + m);

// ---------------------------------------------------------------------------
// Brotli sizes with a persistent cache
let cache = {};
try {
	cache = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
} catch {
	cache = {};
}
let cacheDirty = false;
const brSize = (full, stat, quality = 5) => {
	const key = full;
	const sig = stat.size + ':' + Math.floor(stat.mtimeMs) + ':' + quality;
	const hit = cache[key];
	if (hit && hit[0] === sig) return hit[1];
	let size = stat.size;
	try {
		const buf = fs.readFileSync(full);
		size = zlib.brotliCompressSync(buf, {
			params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length },
		}).length;
	} catch {
		// unreadable: keep the raw size
	}
	cache[key] = [sig, size];
	cacheDirty = true;
	return size;
};
const PRECOMPRESSED = /\.(br|gz|xz|zst|zip|png|jpe?g|gif|webp|avif|woff2?|mp3|ogg|opus|mp4|webm|vds|vpack|jar|7z|ico|cur|ani)$/i;
const COMPRESSIBLE = /\.(m?js|cjs|css|html?|json|svg|txt|wasm|map|xml|ts|md|data|bin|ttf|otf|exe|dll|vds1|yaml|toml|ini|desktop|py|c|h)$/i;

// ---------------------------------------------------------------------------
// tree helpers: dir = [name, size, children, br?, meta?], file = [name, size, 0, br?, meta?]
const newDir = (name) => ({ name, dirs: new Map(), files: [] });
const insertPath = (root, parts, leaf) => {
	let cur = root;
	for (let i = 0; i < parts.length - 1; i++) {
		const p = parts[i];
		if (!cur.dirs.has(p)) cur.dirs.set(p, newDir(p));
		cur = cur.dirs.get(p);
	}
	cur.files.push(leaf);
};
const ensureDir = (root, parts) => {
	let cur = root;
	for (const p of parts) {
		if (!p) continue;
		if (!cur.dirs.has(p)) cur.dirs.set(p, newDir(p));
		cur = cur.dirs.get(p);
	}
	return cur;
};
// returns [encoded, size, br, fileCount]
const encodeDir = (d) => {
	const kids = [];
	let size = 0;
	let br = 0;
	let count = 0;
	for (const sub of d.dirs.values()) {
		const [enc, s, b, c] = encodeDir(sub);
		kids.push(enc);
		size += s;
		br += b;
		count += c;
	}
	for (const f of d.files) {
		kids.push(f);
		size += f[1];
		br += f[3] ?? f[1];
		count++;
	}
	kids.sort((a, b) => b[1] - a[1]);
	return [[d.name, size, kids, br], size, br, count];
};

// ---------------------------------------------------------------------------
// fs view
function rootfsVolume() {
	const p = path.join(ROOT, 'public/native/session/rootfs.json');
	if (!fs.existsSync(p)) return null;
	const j = JSON.parse(fs.readFileSync(p, 'utf8'));
	const root = newDir('/');
	for (const [dir] of j.dirs) ensureDir(root, dir.split('/'));
	for (const f of j.files) {
		const parts = f[0].split('/').filter(Boolean);
		// [path, mode, start, end] into rootfs.data
		insertPath(root, parts, [parts[parts.length - 1], Math.max(0, (f[3] ?? 0) - (f[2] ?? 0)), 0]);
	}
	const [tree, size, , files] = encodeDir(root);
	tree[0] = '/';
	return { name: '/', label: 'session root image (rootfs.json)', kind: 'rootfs', size, files, tree };
}

function vmVolumes() {
	const p = path.join(ROOT, 'public/catalogs/vm-dir-index.json.br');
	if (!fs.existsSync(p)) return [];
	const j = JSON.parse(zlib.brotliDecompressSync(fs.readFileSync(p)).toString('utf8'));
	const out = [];
	for (const [osId, o] of Object.entries(j.oses)) {
		let size = 0;
		let files = 0;
		for (const entries of Object.values(o.dirs)) {
			for (const e of entries) {
				if (e[2] === 1) continue;
				size += e[1];
				files++;
			}
		}
		const drive = /^(win|winnt)/.test(osId) && o.fsType ? 'C:\\' : 'A:\\';
		out.push({ name: '/mnt/vm/' + osId, label: `${drive} ${o.osName} (${o.fsType})`, kind: 'vm', os: osId, size, files, lazy: 'vm:' + osId });
	}
	out.sort((a, b) => b.size - a.size);
	return out;
}

function webVolume(noBr) {
	const base = fs.existsSync(path.join(ROOT, 'dist/index.html')) ? 'dist' : 'public';
	const root = newDir(base);
	let compressed = 0;
	const walk = (dir, parts) => {
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (e.name === 'analyzer' && parts.length === 0) continue;
			const full = path.join(dir, e.name);
			let st;
			try {
				st = fs.statSync(full);
			} catch {
				continue;
			}
			if (st.isDirectory()) walk(full, [...parts, e.name]);
			else if (st.isFile()) {
				let br;
				if (PRECOMPRESSED.test(e.name)) br = st.size;
				else if (!noBr && COMPRESSIBLE.test(e.name) && st.size < 24 * 1024 * 1024) {
					br = brSize(full, st, parts[0] === '_astro' ? 5 : 3);
					compressed++;
				}
				const leaf = [e.name, st.size, 0];
				if (br !== undefined) leaf.push(br);
				insertPath(root, [...parts, e.name], leaf);
			}
		}
	};
	walk(path.join(ROOT, base), []);
	const [tree, size, br, files] = encodeDir(root);
	tree[0] = '/';
	log(`web root ${base}/: ${files} files, ${compressed} measured with Brotli`);
	return { name: '/srv/www', label: `deployed site (${base}/)`, kind: 'web', size, br, files, tree };
}

function catalogVolume() {
	const load = (f) => {
		const p = path.join(ROOT, 'public/catalogs', f);
		return fs.existsSync(p) ? JSON.parse(zlib.brotliDecompressSync(fs.readFileSync(p)).toString('utf8')) : null;
	};
	const idx = load('index.json.br');
	const apps = load('apps-index.json.br');
	const aot = load('aot-index.json.br');
	const kids = [];
	let total = 0;
	let files = 0;
	const programs = [];
	if (idx) {
		const progKids = [];
		let progSize = 0;
		for (const p of Object.values(idx.programs)) {
			const ratio = p.compressionRatio || 1;
			const vers = p.versions.map((v, vi) => {
				const label = `${p.name} [${v.osIds.join(',')}]${v.fileVersion ? ' ' + v.fileVersion : ''}`;
				return [label, v.size, 0, Math.round(v.size / ratio), { prog: p.id, v: vi }];
			});
			vers.sort((a, b) => b[1] - a[1]);
			const size = vers.reduce((a, v) => a + v[1], 0);
			progKids.push([p.id + '.vpack.br', size, vers, p.packCompressedBytes, { pack: p.id }]);
			progSize += size;
			files += vers.length;
			programs.push({
				id: p.id,
				name: p.name,
				category: p.category,
				packUrl: p.packUrl,
				packBr: p.packCompressedBytes,
				ratio,
				versions: p.versions.map((v) => [v.osIds, v.packOffset, v.size, v.arch, v.fileVersion ?? '', v.fileDescription ?? '']),
			});
		}
		progKids.sort((a, b) => b[1] - a[1]);
		kids.push(['programs', progSize, progKids, progKids.reduce((a, k) => a + k[3], 0)]);
		total += progSize;
	}
	if (apps) {
		const appKids = Object.values(apps.apps).map((a) => [a.appId + '.vapp.br', a.vappRawBytes, 0, a.vappBrBytes, { app: a.appId, title: a.displayName, manifest: a.manifestUrl, files: a.fileCount, os: a.osIds }]);
		appKids.sort((a, b) => b[1] - a[1]);
		const size = appKids.reduce((a, k) => a + k[1], 0);
		kids.push(['apps', size, appKids, appKids.reduce((a, k) => a + k[3], 0)]);
		total += size;
		files += appKids.length;
	}
	if (aot) {
		const byProg = new Map();
		for (const m of Object.values(aot.modules)) {
			const list = byProg.get(m.programId) ?? [];
			list.push([m.name + ' ' + m.sha256.slice(0, 8) + '.wasm.br', m.wasmBytes, 0, m.compressedBytes, { aot: m.sha256, blocks: m.blockCount, insns: m.totalInsns }]);
			byProg.set(m.programId, list);
		}
		const aotKids = [...byProg].map(([id, list]) => [id, list.reduce((a, k) => a + k[1], 0), list.sort((a, b) => b[1] - a[1]), list.reduce((a, k) => a + k[3], 0)]);
		aotKids.sort((a, b) => b[1] - a[1]);
		const size = aotKids.reduce((a, k) => a + k[1], 0);
		kids.push(['aot', size, aotKids, aotKids.reduce((a, k) => a + k[3], 0)]);
		total += size;
		files += Object.keys(aot.modules).length;
	}
	kids.sort((a, b) => b[1] - a[1]);
	const tree = ['catalog', total, kids, kids.reduce((a, k) => a + k[3], 0)];
	return { volume: { name: 'catalog://vibedos', label: 'vibeDOS catalog (pages.eli.gift)', kind: 'catalog', size: total, files, tree }, programs };
}

// ---------------------------------------------------------------------------
// native sources (rust/, native/) appended to the file table
function nativeFiles(g) {
	const added = [];
	const walk = (dir) => {
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (e.name.startsWith('.') || e.name === 'target' || e.name === 'node_modules' || e.name === '__pycache__') continue;
			const full = path.join(dir, e.name);
			if (e.isDirectory()) walk(full);
			else if (e.isFile() && /\.(rs|c|h|cc|cpp|hpp|frag|vert|glsl|ld|S|asm|toml)$/.test(e.name)) {
				const rel = path.relative(ROOT, full).split(path.sep).join('/');
				const text = fs.readFileSync(full);
				const lines = text.toString('latin1').split('\n').length;
				g.files.path.push(rel);
				g.files.bytes.push(text.length);
				g.files.lines.push(lines);
				g.files.kind.push(FILE_NATIVE);
				added.push(g.files.path.length - 1);
			}
		}
	};
	walk(path.join(ROOT, 'rust/crates'));
	walk(path.join(ROOT, 'native'));
	walk(path.join(ROOT, 'wasm/vibeos-kernel/src'));
	walk(path.join(ROOT, 'wasm/vibeos-kernel/include'));
	return added;
}

// ---------------------------------------------------------------------------
// architecture view: block -> subsystem rules, first match wins
const ARCH = [
	{
		id: 'dom',
		name: 'vibeOS Interface',
		root: 'src/dom/',
		color: '#4c8bd6',
		subs: [
			['Window Manager', /^src\/dom\/(xfwm\w*|gtkWm|wmHost|windowMoveResize|windowContextMenu|windowIdentity|nativeWindowIdentity|broadwayRootBacking|pointerLockCursor|workspaces)\./],
			['Panel', /^src\/dom\/(panel\w*|docklike|xfceLayout|browserDock|xfceLauncherDialog|xfceCommandShortcuts)\./],
			['Desktop', /^src\/dom\/(desktop\w*|welcome|variant|embed|screenshotSnapshot|sessionActions|wallpaper\w*)\./],
			['File Manager', /^src\/dom\/(fileManager|trash|directoryMenu|guestFs|guestVfs|nativeFs|fsPromises|vmDiskMount|v86files|googleDriveSync|guestDrag|ristretto)\./],
			['Terminal', /^src\/dom\/(terminal\w*|shellCompletion|jobControl|childProcess|processTools|processSignalDisposition|waitStatus|kernel|npmCli|git|pythonStream|javaRunner|procSecurity|hostProcessRegistry|guestExec)\./],
			['Settings', /^src\/dom\/(xfceSettings|appearanceSettings|gtkTheme|gtkCursor|cursorTheme|xcursor|xfconf|nativeXsettings|xfceIconChooser|tangoIndex|tangoLarge|winxpIcons|xdgMenu)\./],
			['Browser', /^src\/dom\/(browser|stompFetch|chromeTabStrip|chrome-tabs|jsRewriter|relayEndpoints|bookmarks|clipboard\w*|guestClipboard)\./],
			['Emulator', /^src\/dom\/(emulator|vibebox\/|win32Runner|win16Process|win32ProcessRegistry|ntUtility\w*|snapshotBridge|guestNetworkCounters|mouse)/],
			['Native Session', /^src\/dom\/(native\w*|nativeGtk|gtkMenubar|pythonGui\w*|remmina|gnomeDisks)/],
			['Apps', /^src\/dom\/(apps|appRegistry|appFinder|appInfoModel|catalog|wasmApps|desktopEntry|systemAnalyzer)\./],
			['Shared', /^src\/dom\//],
			['Legacy Canvas Desktop', /^src\/desktop\//],
			['Storage', /^src\/(storage|gvfs)\//],
		],
	},
	{
		id: 'dos',
		name: 'vibeDOS Hypervisor',
		root: 'src/dos/',
		color: '#d65a4c',
		subs: [
			['CPU', /^src\/dos\/(cpu16|x64|x64WasmJit|dosWasmJit|sse2\w*|x87Mmx|avxFmaCrypto|xsaveSystem|cpuidMsr|pmode|cpuDiffHarness|shaBlocks|debugger|hypervisorWasm)\./],
			['Memory', /^src\/dos\/(memory|mmu|pae)\./],
			['Devices', /^src\/dos\/(vga|svga|ide|ahci|apic|hpet|acpi|pci|dma|serialMouse|vmmouse|usb\w*|audioHardware|vboxVmmDev|hyperv|bios|driverWasm|mouseSync|guestMouseSync|guestCursorSprite)\./],
			['Network', /^src\/dos\/(wispNet|ne2000|retroProxy)\./],
			['Storage', /^src\/dos\/(catalogExtentBlockDevice|vmdkBlock|ntfsExtentMap|fatPatch|hivePatch)\./],
			['Snapshot', /^src\/dos\/(snapshot|brotliDecode\w*|bootProfiler)\./],
			['Guest Kernel', /^src\/dos\/(dosKernel|dosExtenders|ntDirectBoot|guestKernelHle|guestPe|stubDllBuilder)\./],
			['Workers', /^src\/dos\//],
		],
	},
	{
		id: 'nt',
		name: 'NT Kernel',
		root: 'src/nt/',
		color: '#3fa36b',
		subs: [
			['Object Manager', /^src\/nt\/(objectManager|alpc|types|ntoskrnl)\./],
			['Registry', /^src\/nt\/(registry|regfParser|prefixManager)\./],
			['ntdll', /^src\/nt\/ntdll\//],
			['Win32 HLE', /^src\/nt\/x86hle\//],
			['Win16 HLE', /^src\/nt\/win16\//],
			['Drivers', /^src\/nt\/(drivers|win32k)\//],
			['Boot Daemons', /^src\/nt\/(smss|csrss|wininit|services|svchost|lsass|userinit)\./],
			['CLR', /^src\/nt\/clr\//],
			['Java', /^src\/nt\/java\//],
			['COM', /^src\/nt\/com\//],
			['UWP', /^src\/nt\/uwp\//],
			['CRT', /^src\/nt\/crt\//],
			['Fonts', /^src\/nt\/(fonts\/|fontEngine)/],
			['PE and Catalog', /^src\/nt\/(pe|vibePe|peStubPack|windowsCatalog|appPackageManager|windowsFileAssoc)\./],
			['Shell Tools', /^src\/nt\//],
		],
	},
	{
		id: 'gtk',
		name: 'XFCE/GTK Layer',
		root: 'src/vgtk/',
		color: '#a865c9',
		subs: [
			['vgtk platform', /^src\/vgtk\/platform\//],
			['vgtk widgets', /^src\/vgtk\/widgets\//],
			['vgtk theme', /^src\/vgtk\/theme\//],
			['vgtk core', /^src\/vgtk\//],
			['vqt', /^src\/vqt\//],
			['$xfce', /^src\/xfce\/([^/]+)\//],
		],
	},
	{
		id: 'native',
		name: 'vibeNative',
		root: 'rust/',
		color: '#d9973b',
		subs: [
			['$crate', /^rust\/crates\/([^/]+)\//],
			['vibe-html engine', /^native\/vibe-html\/src\//],
			['vibe-html tools', /^native\/vibe-html\/(tools|include|shaders)\//],
			['vibe-html third_party', /^native\/vibe-html\/third_party\//],
			['vibe-html', /^native\//],
		],
	},
	{
		id: 'user',
		name: 'Userland',
		root: 'src/userland/',
		color: '#6f8f9f',
		subs: [
			['$userland', /^src\/userland\/([^/]+)\//],
			['C kernel (vibeos-kfs.wasm)', /^wasm\/vibeos-kernel\//],
			['commands', /^src\/userland\//],
			['Electron', /^src\/electron\//],
		],
	},
];

function archView(g, dllBytes) {
	const blocks = ARCH.map((b) => ({ id: b.id, name: b.name, color: b.color, subs: new Map() }));
	const unplaced = [];
	g.files.path.forEach((p, fi) => {
		const kind = g.files.kind[fi];
		if (kind !== 0 && kind !== FILE_DTS && kind !== FILE_NATIVE) return;
		for (let bi = 0; bi < ARCH.length; bi++) {
			for (const [label, re] of ARCH[bi].subs) {
				const m = re.exec(p);
				if (!m) continue;
				const name = label.startsWith('$') ? m[1] : label;
				const subs = blocks[bi].subs;
				if (!subs.has(name)) subs.set(name, []);
				subs.get(name).push(fi);
				return;
			}
		}
		unplaced.push(fi);
	});
	return {
		blocks: blocks.map((b) => ({ id: b.id, name: b.name, color: b.color, subs: [...b.subs].map(([name, files]) => ({ name, files })) })),
		unplaced,
		dlls: dllBytes,
	};
}

// DLL boxes for the Win32 HLE: bytes of each dispatch function split over the DLLs it serves
function dllWeights(g) {
	const symMods = new Map();
	for (const [mod, list] of Object.entries(g.dispatch)) {
		for (const [, , sym] of list) {
			const s = symMods.get(sym) ?? new Set();
			s.add(mod);
			symMods.set(sym, s);
		}
	}
	const bytes = new Map();
	for (const [sym, mods] of symMods) {
		const fi = g.symbols.file[sym];
		const perLine = g.files.lines[fi] ? g.files.bytes[fi] / g.files.lines[fi] : 40;
		const share = (g.symbols.lines[sym] * perLine) / mods.size;
		for (const m of mods) bytes.set(m, (bytes.get(m) ?? 0) + share);
	}
	return Object.entries(g.dispatch)
		.map(([mod, list]) => [mod, Math.round(bytes.get(mod) ?? 0), list.length, list.filter((e) => e[1] !== 2).length, list.filter((e) => e[1] === 2).length])
		.sort((a, b) => b[1] - a[1]);
}

// ---------------------------------------------------------------------------
// compilation targets
function cargoDeps(crateDir) {
	try {
		const text = fs.readFileSync(path.join(crateDir, 'Cargo.toml'), 'utf8');
		const deps = [];
		let inDeps = false;
		for (const line of text.split('\n')) {
			if (/^\[/.test(line)) inDeps = /dependencies\]$/.test(line.trim()) && !/dev-dependencies/.test(line);
			else if (inDeps) {
				const m = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
				if (m) deps.push(m[1]);
			}
		}
		return [...new Set(deps)];
	} catch {
		return [];
	}
}

function targetsView(g, chunks) {
	const sumFiles = (pred) => {
		let bytes = 0;
		let br = 0;
		let lines = 0;
		let files = 0;
		g.files.path.forEach((p, i) => {
			if (!pred(p, g.files.kind[i])) return;
			bytes += g.files.bytes[i];
			br += g.files.br[i] ?? g.files.bytes[i];
			lines += g.files.lines[i];
			files++;
		});
		return { bytes, br, lines, files };
	};
	const srcAreas = [...new Set(g.files.path.filter((p, i) => g.files.kind[i] <= FILE_DTS).map((p) => p.split('/')[1]))].sort();
	const browser = [];
	for (const area of srcAreas) {
		const st = sumFiles((p, k) => k <= FILE_DTS && p.startsWith('src/' + area + '/'));
		let status = 'used';
		let note = 'TypeScript compiled by Astro into dist/_astro';
		if (area === 'dom') {
			status = 'shared';
			note = 'DOM and CSS of the live desktop; vibe-html renders the same HTML and CSS natively (tooling/vibe-html-snapshot.mjs)';
		}
		if (area === 'desktop') {
			status = 'unneeded';
			note = 'historical canvas desktop kept for reference (tsconfig.desktop.json), not the production entry';
		}
		browser.push({ name: 'src/' + area, ...st, status, note });
	}
	const sessionDir = path.join(ROOT, 'public/native/session');
	let wasmBytes = 0;
	let wasmCount = 0;
	try {
		for (const f of fs.readdirSync(sessionDir)) {
			if (!f.endsWith('.wasm')) continue;
			wasmBytes += fs.statSync(path.join(sessionDir, f)).size;
			wasmCount++;
		}
	} catch {
		// no staged session
	}
	browser.push({ name: 'public/native/session/*.wasm', bytes: wasmBytes, br: null, lines: 0, files: wasmCount, status: 'used', note: 'XFCE, GTK and tool ports built from wasm/xfce by Emscripten' });
	const kfs = sumFiles((p, k) => k === FILE_NATIVE && p.startsWith('wasm/vibeos-kernel/'));
	browser.push({ name: 'wasm/vibeos-kernel (C kernel)', ...kfs, status: 'used', note: 'compiled to vibeos-kfs.wasm (npm run build:kernel)' });
	const chunkBytes = chunks.reduce((a, c) => a + c.bytes, 0);
	const chunkBr = chunks.reduce((a, c) => a + c.br, 0);
	browser.push({ name: 'dist/_astro (bundle output)', bytes: chunkBytes, br: chunkBr, lines: 0, files: chunks.length, status: 'used', note: 'protected chunks served from Cloudflare Pages' });

	const native = [];
	const crateRoot = path.join(ROOT, 'rust/crates');
	let crates = [];
	try {
		crates = fs.readdirSync(crateRoot).filter((c) => fs.existsSync(path.join(crateRoot, c, 'Cargo.toml'))).sort();
	} catch {
		crates = [];
	}
	const crateInfo = {
		'vibe-cpu': ['shared', 'x86 interpreter core; the workspace builds it for x86_64 and wasm32-unknown-unknown'],
		'vibe-pe': ['shared', 'PE parser; wasm32 build loaded by src/nt/vibePe.ts in the browser'],
		'vibe-dev': ['used', 'device layer and VDS1 snapshot resume for the native hypervisor'],
		'vibe-jit': ['unneeded-web', 'Cranelift JIT emitting host machine code: native only, the browser uses the wasm JITs in src/dos'],
		'vibe-kernel': ['unneeded-web', 'bare metal kernel for x86_64-unknown-none and UEFI (bios/, efi/): drivers the web build never loads'],
		'vibe-cpu-diff': ['unneeded-web', 'differential test harness against the TypeScript CPU'],
		'vibe-box': ['used', 'native VM box runner'],
	};
	for (const c of crates) {
		const st = sumFiles((p, k) => k === FILE_NATIVE && p.startsWith(`rust/crates/${c}/`));
		const [status, note] = crateInfo[c] ?? ['used', 'Rust crate'];
		native.push({ name: 'rust/crates/' + c, ...st, status, note, deps: cargoDeps(path.join(crateRoot, c)) });
	}
	const htmlEngine = sumFiles((p, k) => k === FILE_NATIVE && p.startsWith('native/vibe-html/') && !p.includes('/third_party/'));
	native.push({ name: 'native/vibe-html', ...htmlEngine, status: 'shared', note: 'HTML/CSS engine that renders the desktop markup and src/dom CSS without a browser', deps: ['freetype', 'lexbor', 'nanosvg', 'simplewebp', 'stb'] });
	const third = sumFiles((p, k) => k === FILE_NATIVE && p.startsWith('native/vibe-html/third_party/'));
	native.push({ name: 'native/vibe-html/third_party', ...third, status: 'unneeded-web', note: 'FreeType, Lexbor, NanoSVG, simplewebp, stb_image: the browser has its own', deps: [] });
	const domTs = sumFiles((p, k) => k <= FILE_DTS && p.startsWith('src/dom/'));
	native.push({ name: 'src/dom TypeScript', ...domTs, status: 'unneeded-native', note: 'vibe-html runs no JavaScript (<script> is ignored): the DOM code stays browser only', deps: [] });
	return { browser, native };
}

function astroChunks() {
	const dir = path.join(ROOT, 'dist/_astro');
	const out = [];
	let entries = [];
	try {
		entries = fs.readdirSync(dir);
	} catch {
		return out;
	}
	const named = {
		'd.': 'desktop entry chunk (src/dom/desktop.ts)',
		'e.': 'page entry (src/pages/index.astro)',
		'vh.': 'vibeDOS host page (src/pages/vibedos-host.astro)',
		'r.': 'rolldown runtime',
		'c.': 'shared chunk',
		'a.': 'asset',
		'vgtk-': 'src/vgtk',
		'xfce-': 'src/xfce',
		vibeDos: 'src/dos worker',
		javaWorker: 'src/nt/java',
		'vibeos-kfs': 'wasm/vibeos-kernel',
	};
	for (const f of entries) {
		const full = path.join(dir, f);
		const st = fs.statSync(full);
		if (!st.isFile()) continue;
		let group = 'other';
		for (const [prefix, label] of Object.entries(named)) {
			if (f.startsWith(prefix)) {
				group = label;
				break;
			}
		}
		const short = f.replace(/\.[0-9a-f]{64}\./, '.');
		out.push({ name: short, file: f, bytes: st.size, br: brSize(full, st, 5), group });
	}
	return out.sort((a, b) => b.bytes - a.bytes);
}

function localPeFiles() {
	const out = [];
	const walk = (dir) => {
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			const full = path.join(dir, e.name);
			if (e.isDirectory()) {
				if (e.name === 'node_modules' || e.name === 'analyzer') continue;
				walk(full);
			} else if (e.isFile() && /\.(exe|dll|ocx|cpl|drv|sys|scr)$/i.test(e.name)) {
				const st = fs.statSync(full);
				const rel = path.relative(path.join(ROOT, 'public'), full).split(path.sep).join('/');
				out.push({ name: e.name, url: '/' + rel, bytes: st.size, br: brSize(full, st, 5) });
			}
		}
	};
	walk(path.join(ROOT, 'public'));
	return out;
}

// ---------------------------------------------------------------------------
const t0 = Date.now();
const g = compileSymbols({ log });
const nativeIdx = nativeFiles(g);
log(`native sources: ${nativeIdx.length} files`);

// per-file Brotli for sources
g.files.br = g.files.path.map((p, i) => {
	const kind = g.files.kind[i];
	if (kind === 3) return 0;
	const full = path.join(ROOT, p);
	try {
		return brSize(full, fs.statSync(full), 5);
	} catch {
		return g.files.bytes[i];
	}
});
log(`source Brotli sizes in ${Date.now() - t0} ms`);

const noDistBr = args.includes('--no-dist-br');
const chunks = astroChunks();
const volumes = [];
const rootfs = rootfsVolume();
if (rootfs) volumes.push(rootfs);
volumes.push(...vmVolumes());
volumes.push(webVolume(noDistBr));
const { volume: catalog, programs } = catalogVolume();
volumes.push(catalog);
log(`filesystem volumes: ${volumes.length}`);

g.views = {
	fs: { volumes },
	arch: archView(g, dllWeights(g)),
	targets: targetsView(g, chunks),
	chunks,
	pe: { programs, local: localPeFiles() },
};

fs.mkdirSync(OUT_DIR, { recursive: true });
const sizes = writeGraph(g, path.join(OUT_DIR, 'graph.json.br'));
const vendor = fs.readFileSync(path.join(ROOT, 'src/dos/brotliDecodeVendor.js'));
fs.writeFileSync(path.join(OUT_DIR, 'brotli-decode.js'), vendor);

const fmt = (v) => v.toLocaleString('en-US');
const extra = [
	'filesystem volumes',
	...volumes.map((v) => `  ${v.name.padEnd(22)} ${fmt(v.files).padStart(8)} files ${fmt(v.size).padStart(15)} bytes  ${v.label}`),
	'',
	'dist/_astro chunks (raw / Brotli 5)',
	...chunks.slice(0, 20).map((c) => `  ${c.name.padEnd(36)} ${fmt(c.bytes).padStart(12)} ${fmt(c.br).padStart(11)}  ${c.group}`),
	'',
	'compilation targets',
	...g.views.targets.browser.map((t) => `  browser  ${t.status.padEnd(16)} ${t.name.padEnd(34)} ${fmt(t.files).padStart(6)} files ${fmt(t.bytes).padStart(12)} bytes`),
	...g.views.targets.native.map((t) => `  native   ${t.status.padEnd(16)} ${t.name.padEnd(34)} ${fmt(t.files).padStart(6)} files ${fmt(t.bytes).padStart(12)} bytes`),
	'',
	`graph.json.br: ${fmt(sizes.raw)} bytes JSON, ${fmt(sizes.br)} bytes Brotli, ${fmt(sizes.redacted)} leak canary matches masked`,
	'',
];
const text = summarize(g, extra);
fs.writeFileSync(path.join(ROOT, 'tooling/data/analyzer-summary.txt'), text);
process.stdout.write(text);
if (cacheDirty) {
	fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
	fs.writeFileSync(CACHE_PATH, JSON.stringify(cache));
}
log(`done in ${Date.now() - t0} ms`);
