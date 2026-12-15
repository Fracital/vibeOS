import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, readdir, stat, lstat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestName, verifyManifest } from './immutable-assets.mjs';

// Check original asset path parity and the native HTML5 desktop produced by Astro.
// --source inspects TypeScript sources without first building Astro.
// --lite checks the lite variant in dist-lite/ (docs/BUILD_VARIANTS.md): no
// /native/ runtimes, no native menu entries, the same isolation headers.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceOnly = process.argv.includes('--source');
const lite = process.argv.includes('--lite');
const unknown = process.argv.slice(2).filter((arg) => arg !== '--source' && arg !== '--lite' && arg !== '--protected');
const maxFileBytes = 25 * 1024 * 1024;
const maxFiles = 20000;
const vendorScripts = [
	'/scripts/net/libcurl.js',
	'/scripts/stomp/Controller.js',
	'/scripts/v86/libv86.js',
];
const domSources = ['desktop.ts', 'types.ts', 'apps.ts', 'browser.ts', 'emulator.ts', 'mouse.ts', 'catalog.ts', 'bookmarks.ts', 'chromeTabStrip.ts', 'chrome-tabs.d.ts'];
const cursorFiles = [
	'left_ptr', 'pointer', 'hand2', 'text', 'grab', 'grabbing', 'wait', 'crosshair',
	'n-resize', 's-resize', 'e-resize', 'w-resize', 'ew-resize', 'ns-resize', 'nwse-resize',
	'nesw-resize', 'not_allowed', 'help', 'move', 'progress', 'pencil', 'all-scroll', 'half-busy',
];
const stompBookmarkIcons = [
	'fracital.svg', 'vibeos.png', 'estrogen.png', 'krunker.png', 'reddit.png',
	'google.png', 'youtube.svg', 'discord.png', 'chromewebstore.png', 'nsvg.png',
];
const staticDirectories = ['tango', 'themes', 'appfiles', 'scripts/net', 'scripts/stomp', 'scripts/v86'];
const rootAssets = ['favicon.png', 'README.md', 'LICENSE.md'];
const keyAssets = [
	'scripts/net/libcurl.js',
	'scripts/net/libcurl.wasm',
	'scripts/stomp/Controller.js',
	'scripts/stomp/serviceWorker.js',
	'scripts/stomp/transportWorker.js',
	'scripts/stomp/transport.mjs',
	'scripts/stomp/epoxy/index.mjs',
	'scripts/stomp/SOURCE',
	'scripts/v86/libv86.js',
	'scripts/v86/v86.wasm',
	'scripts/v86/bios/seabios.bin',
	'scripts/v86/bios/vgabios.bin',
	'scripts/v86/images/freedos722.img',
	'appfiles/2048/index.html',
	'appfiles/tetris/index.html',
	'appfiles/breakout/index.html',
	'tango/wallpapers/a.png',
	'tango/cursor/pointer.cur',
	'tango/window/close_idle.png',
	'themes/arc/COPYING',
	'themes/arc/SOURCE',
	'themes/arc/xfwm4/light/themerc',
	'themes/arc/xfwm4/dark/themerc',
	'themes/arc/gtk-3.0/_colors.scss',
];
const failures = [];
const report = (message) => failures.push(message);
const publicRoot = join(root, 'public');
// An alternate Astro output path permits parity checks when the source disk
// is busy, without changing the default Cloudflare Pages dist directory.
const distRoot = process.env.VIBEOS_DIST_ROOT ? resolve(process.env.VIBEOS_DIST_ROOT) : join(root, lite ? 'dist-lite' : 'dist');
const protectedOutput = process.argv.includes('--protected') || (!sourceOnly && existsSync(join(distRoot, manifestName)));
const pathAt = (base, urlPath) => join(base, ...urlPath.split('/'));

const readText = async (path) => {
	try {
		return await readFile(path, 'utf8');
	} catch (err) {
		report(`Cannot read ${relative(root, path)}: ${err.code ?? err.message}`);
		return null;
	}
};

const readJson = async (path) => {
	const value = await readText(path);
	if(value == null)return null;
	try {
		return JSON.parse(value);
	} catch (err) {
		report(`Invalid JSON in ${relative(root, path)}: ${err.message}`);
		return null;
	}
};

const fileInfo = async (path, label) => {
	try {
		const info = await stat(path);
		if(!info.isFile())throw new Error('not a regular file');
		return info;
	} catch (err) {
		report(`${label}: ${err.code ?? err.message}`);
		return null;
	}
};

const digest = async (path) => {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path))hash.update(chunk);
	return hash.digest('hex');
};

const expectedAssetPaths = async () => {
	const all = [...rootAssets];
	const visit = async (dir, prefix) => {
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch (err) {
			report(`Cannot list original assets at ${relative(root, dir)}: ${err.code ?? err.message}`);
			return;
		}
		for(const entry of entries){
			const name = `${prefix}/${entry.name}`;
			if(entry.isDirectory())await visit(join(dir, entry.name), name);
			else if(entry.isFile())all.push(name);
			else report(`Unexpected original asset type: ${name}`);
		}
	};
	for(const dir of staticDirectories)await visit(pathAt(root, dir), dir);
	return all.sort();
};

const checkHtml = async (path, label) => {
	const html = await readText(path);
	if(html == null)return;
	if(!/<div\b[^>]*\bid=["']vibeos-root["']/i.test(html))report(`${label}: missing native HTML desktop #vibeos-root`);
	if(/<canvas\b/i.test(html))report(`${label}: desktop must not render on canvas`);
	if(/\bid=["'](?:mCanvas|overlay|webViews)["']/i.test(html))report(`${label}: legacy canvas DOM detected`);
	const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((match) => {
		const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(match[1]);
		return src?.[1] ?? '(inline script)';
	});
	const foundVendor = scripts.filter((src) => src.startsWith('/scripts/'));
	if(JSON.stringify(foundVendor) !== JSON.stringify(vendorScripts)){
		report(`${label}: vendor script order expected ${vendorScripts.join(' -> ')}, got ${foundVendor.join(' -> ')}`);
	}
	for(const asset of vendorScripts){
		const local = pathAt(sourceOnly ? publicRoot : distRoot, asset.slice(1));
		await fileInfo(local, `${label}: script ${asset}`);
	}
	if(!scripts.some((script) => script === '(inline script)' || script.startsWith('/_astro/'))){
		report(`${label}: missing native TypeScript module bootstrap`);
	}
};

const checkSources = async () => {
	const config = await readJson(join(root, 'tsconfig.dom.json'));
	const packageJson = await readJson(join(root, 'package.json'));
	const entry = await readText(join(root, 'src/pages/index.astro'));
	if(config == null || entry == null || packageJson == null)return;
	if(packageJson.dependencies?.['chrome-tabs'] !== '5.4.0'){
		report('Native browser must use the pinned chrome-tabs@5.4.0 dependency');
	}
	if(config.compilerOptions?.strict !== true || config.compilerOptions?.noEmit !== true){
		report('tsconfig.dom.json must strictly typecheck the native desktop without emitting legacy scripts');
	}
	if(!entry.includes("import { bootDesktop } from '../dom/desktop'")){
		report('Astro entry must boot the native TypeScript desktop');
	}
	for(const name of domSources)await fileInfo(join(root, 'src/dom', name), `Native TypeScript source src/dom/${name}`);
	for(const name of ['desktop.css', 'apps.css', 'browser.css', 'emulator.css', 'mouse.css', 'catalog.css']){
		await fileInfo(join(root, 'src/dom', name), `Native desktop stylesheet src/dom/${name}`);
	}
	for(const name of ['chrome-tabs.txt', 'draggabilly.txt']){
		const source = pathAt(publicRoot, `licenses/${name}`);
		const info = await fileInfo(source, `MIT license notice ${name}`);
		if(sourceOnly || !info)continue;
		const dist = pathAt(distRoot, `licenses/${name}`);
		const copy = await fileInfo(dist, `Built MIT license notice ${name}`);
		if(copy && (copy.size !== info.size || await digest(source) !== await digest(dist))){
			report(`Built MIT license notice ${name} does not match its source`);
		}
	}
};

const checkRuntime = async () => {
	if(sourceOnly)return;
	const jsFiles = [];
	const visit = async (directory) => {
		for(const item of await readdir(directory, {withFileTypes: true})){
			const filename = join(directory, item.name);
			if(item.isDirectory())await visit(filename);
			else if(item.isFile() && item.name.endsWith('.js'))jsFiles.push(filename);
		}
	};
	try { await visit(join(distRoot, '_astro')); } catch(err) {
		report(`Cannot inspect native runtime dist/_astro/: ${err.code ?? err.message}`);
		return;
	}
	if(!jsFiles.length)report('Astro did not emit a JavaScript module for the native desktop');
	const js = (await Promise.all(jsFiles.map((path) => readText(path)))).filter(Boolean).join('\n');
	for(const marker of ['vo-applications', 'vo-window', 'vo-wallpaper', 'vibeos.wallpaper', 'vibe-browser-tabstrip', 'vibeos.mouse.settings', 'vibeos.installed-apps.v1']){
		if(!js.includes(marker))report(`Bundled native desktop runtime missing ${marker}`);
	}
	// the native menu entries and their loader exist only in the full variant
	for(const marker of ['/native/session/', 'Native runtime not built']){
		if(lite && js.includes(marker))report(`Lite build bundles the native runtime entry ${JSON.stringify(marker)}`);
		if(!lite && !js.includes(marker))report(`Full build is missing the native runtime entry ${JSON.stringify(marker)}`);
	}
	try {
		await stat(join(distRoot, 'vibeos.js'));
		report('Old canvas-based dist/vibeos.js is still deployed');
	} catch(err) { if(err.code !== 'ENOENT')report(`Checking legacy bundle: ${err.message}`); }
};

const checkFallback = async (base, label) => {
	const redirects = await readText(join(base, '_redirects'));
	if(redirects == null)return;
	const rules = redirects.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
	if(!rules.some((line) => /^\/\*\s+\/index\.html\s+200(?:\s|$)/.test(line))){
		report(`${label}: _redirects needs an SPA fallback: /* /index.html 200`);
	}
};

const checkAssetParity = async (paths, base, label) => {
	let matched = 0;
	for(const item of paths){
		const originalPath = pathAt(root, item);
		const copiedPath = pathAt(base, item);
		const original = await fileInfo(originalPath, `Original asset ${item}`);
		const copied = await fileInfo(copiedPath, `${label}: missing original URL /${item}`);
		if(original == null || copied == null)continue;
		if(original.size !== copied.size){
			report(`${label}: size mismatch /${item} (${copied.size} vs ${original.size} bytes)`);
			continue;
		}
		try {
			if(await digest(originalPath) !== await digest(copiedPath)){
				report(`${label}: SHA256 mismatch /${item}`);
				continue;
			}
			matched++;
		} catch (err) {
			report(`${label}: cannot hash /${item}: ${err.code ?? err.message}`);
		}
	}
	return matched;
};

const checkMouseTheme = async () => {
	for(const name of cursorFiles){
		const filename = `cursors/kittydog/${name}.png`;
		const source = pathAt(publicRoot, filename);
		const info = await fileInfo(source, `Kittydog Crystal pointer ${name}`);
		if(info && (info.size < 100 || info.size > 100000))report(`Kittydog pointer ${name} has an unexpected size`);
		if(sourceOnly)continue;
		const copied = pathAt(distRoot, filename);
		const dist = await fileInfo(copied, `Built Kittydog Crystal pointer ${name}`);
		if(info && dist && (info.size !== dist.size || await digest(source) !== await digest(copied))){
			report(`Kittydog pointer /${filename} does not match source SHA256`);
		}
	}
	const manifest = await readJson(pathAt(publicRoot, 'cursors/kittydog/hotspots.json'));
	if(!manifest || cursorFiles.some((name) => !Array.isArray(manifest[name]) || manifest[name].length !== 2)){
		report('Kittydog cursor hotspots manifest is incomplete');
	}
};

const checkBookmarkIcons = async () => {
	const source = await readText(pathAt(publicRoot, 'stomp-bookmarks/SOURCE'));
	if(source == null)return;
	if(!source.includes('058c7e729c67f1a2f31b09ed3919652572aa315c')){
		report('STomp bookmarks must document a pinned upstream revision');
	}
	for(const filename of stompBookmarkIcons){
		const relativePath = `stomp-bookmarks/icons/${filename}`;
		const path = pathAt(publicRoot, relativePath);
		const expected = new RegExp(`([a-f0-9]{64})\\s+icons/${filename.replace('.', '\\.')}`).exec(source)?.[1];
		const info = await fileInfo(path, `Curated STomp bookmark icon ${filename}`);
		if(!expected)report(`Missing upstream SHA-256 for STomp bookmark icon ${filename}`);
		if(info && expected && await digest(path) !== expected)report(`Curated bookmark icon ${filename} differs from pinned upstream source`);
		if(sourceOnly)continue;
		const target = pathAt(distRoot, relativePath);
		const built = await fileInfo(target, `Built STomp bookmark icon ${filename}`);
		if(info && built && (info.size !== built.size || await digest(path) !== await digest(target))){
			report(`Dist STomp bookmark icon ${filename} differs from source SHA-256`);
		}
	}
};

// Vendored Arc theme files must match the SHA-256 list pinned in themes/arc/SOURCE.
const checkArcTheme = async () => {
	const source = await readText(join(root, 'themes/arc/SOURCE'));
	if(source == null)return;
	if(!source.includes('264570cc90a13b88d181334fb325f99a6ddc2a45392aa9ed7dba312aea042bb0')){
		report('Arc theme SOURCE must pin the 20221218 release tarball SHA-256');
	}
	const listed = [...source.matchAll(/^([a-f0-9]{64})\s+(\S+)$/gm)].map((match) => ({hash: match[1], path: match[2]}));
	if(listed.length < 90)report(`Arc theme SOURCE lists only ${listed.length} files`);
	for(const item of listed){
		const path = pathAt(root, `themes/arc/${item.path}`);
		const info = await fileInfo(path, `Vendored Arc theme file ${item.path}`);
		if(info && await digest(path) !== item.hash)report(`Arc theme file ${item.path} differs from the pinned release`);
	}
};

// The native runtime (the shared session) is staged from ignored .parity
// outputs by tooling/stage-native.mjs into public/native/session/, so it may
// be absent. Every directory present under public/native/
// must carry a manifest; every file must be listed in it with a matching
// SHA-256 in public/ and dist/, the (L)GPL notices must ship with it, and
// nothing unlisted may be deployed.
const nativeRoot = 'native';
const nativeRuntimes = {session: 'session'};
// the per-app runtimes the shared session replaced and the GTK demo and
// combined desktop runtimes (docs/VIBEOS_NATIVE_SESSION.md): their programs
// ship in /native/session/ only
const retiredNativeRuntimes = ['broadway', 'xfce-panel', 'xfce-session', 'xfce-desktop', 'xfdesktop', 'xfce-settings', 'thunar', 'mousepad', 'appfinder', 'notifyd', 'terminal'];
const listTree = async (root) => {
	const present = [];
	const visit = async (dir) => {
		for(const entry of await readdir(dir, {withFileTypes: true})){
			const path = join(dir, entry.name);
			if(entry.isDirectory())await visit(path);
			else present.push(relative(root, path).split(sep).join('/'));
		}
	};
	await visit(root);
	return present;
};
const checkNativeRuntime = async (id) => {
	const nativeDir = `${nativeRoot}/${id}`;
	const base = pathAt(publicRoot, nativeDir);
	let manifest;
	try {
		manifest = JSON.parse(await readFile(join(base, 'manifest.json'), 'utf8'));
	} catch (err) {
		report(`Native runtime /${nativeDir} has no readable manifest: ${err.code ?? err.message}`);
		return null;
	}
	if(manifest?.version !== 1 || typeof manifest.runtime !== 'string' || typeof manifest.entry !== 'string' || !Array.isArray(manifest.files) || !Array.isArray(manifest.modules)){
		report(`Native runtime /${nativeDir} manifest has an unexpected format`);
		return null;
	}
	if(manifest.id !== id)report(`Native runtime /${nativeDir} manifest names id ${manifest.id}`);
	if(nativeRuntimes[id] != null && manifest.runtime !== nativeRuntimes[id])report(`Native runtime /${nativeDir} must be the ${nativeRuntimes[id]} runtime, found ${manifest.runtime}`);
	const listed = new Set(manifest.files.map((item) => item.path));
	for(const required of [manifest.entry, 'NOTICE.txt', 'SOURCE-OFFER.txt', ...manifest.modules]){
		if(!listed.has(required))report(`Native runtime /${nativeDir} manifest does not list ${required}`);
	}
	for(const component of manifest.components ?? []){
		if(/GPL/.test(component.license) && ![...listed].some((path) => path.startsWith(`licenses/${component.id}/`))){
			report(`Native runtime /${nativeDir} ships ${component.name} (${component.license}) without its license text`);
		}
	}
	let bytes = 0;
	const verify = async (root, label) => {
		for(const item of manifest.files){
			if(typeof item.path !== 'string' || item.path.includes('..') || !/^[a-f0-9]{64}$/.test(item.sha256 ?? '') || !item.source){
				report(`Native runtime /${nativeDir} manifest entry is invalid: ${JSON.stringify(item)}`);
				continue;
			}
			const path = join(root, ...item.path.split('/'));
			const info = await fileInfo(path, `${label}: native runtime file /${nativeDir}/${item.path}`);
			if(info == null)continue;
			if(info.size !== item.bytes || await digest(path) !== item.sha256)report(`${label}: /${nativeDir}/${item.path} differs from its manifest SHA-256`);
			if(label === 'public')bytes += info.size;
		}
		let present = [];
		try { present = await listTree(root); } catch(err) { report(`${label}: cannot list /${nativeDir}: ${err.code ?? err.message}`); }
		for(const path of present)if(path !== 'manifest.json' && !listed.has(path))report(`${label}: /${nativeDir}/${path} is not listed in the native manifest`);
	};
	await verify(base, 'public');
	if(!sourceOnly)await verify(pathAt(distRoot, nativeDir), 'dist');
	return {id, files: manifest.files.length + 1, bytes, app: manifest.app ?? id};
};
const checkNative = async () => {
	// the lite variant ships no native runtime, whatever public/native/ holds
	if(lite){
		if(!sourceOnly){
			try {
				await stat(pathAt(distRoot, nativeRoot));
				report(`Lite build contains /${nativeRoot}/`);
			} catch(err) { if(err.code !== 'ENOENT')report(`Checking lite /${nativeRoot}: ${err.message}`); }
		}
		return [];
	}
	const names = async (root) => {
		try {
			return (await readdir(pathAt(root, nativeRoot), {withFileTypes: true})).map((entry) => (entry.isDirectory() ? entry.name : `file:${entry.name}`));
		} catch (err) {
			if(err.code !== 'ENOENT')report(`Cannot list /${nativeRoot}: ${err.code ?? err.message}`);
			return [];
		}
	};
	const staged = await names(publicRoot);
	for(const name of staged)if(name.startsWith('file:'))report(`public/${nativeRoot}/${name.slice(5)} is not part of a native runtime`);
	for(const name of staged)if(retiredNativeRuntimes.includes(name))report(`public/${nativeRoot}/${name} is a retired runtime: its programs run in /${nativeRoot}/session/ (run node tooling/stage-native.mjs)`);
	if(!sourceOnly){
		for(const name of await names(distRoot)){
			if(!staged.includes(name))report(`dist contains /${nativeRoot}/${name.replace(/^file:/, '')} without a staged runtime in public/`);
		}
	}
	const results = [];
	for(const id of staged.filter((name) => !name.startsWith('file:')).sort()){
		const result = await checkNativeRuntime(id);
		if(result)results.push(result);
	}
	return results;
};

// Both variants are cross-origin isolated: the browser kernel (Terminal, file
// manager, desktop icons) and the native runtimes need SharedArrayBuffer.
// _headers rules for /native/ only belong to the full variant.
// ?kernel=c loads the C kernel's filesystem (wasm/vibeos-kernel/build/vibeos-kfs.*).
// build/ is gitignored and Vite leaves a missing module's URL unresolved, so a
// full build made before npm run build:kernel would ship a flag that always
// falls back to the JS server. The lite build has no native session.
const checkKernelFs = async () => {
	let names = [];
	try { names = await readdir(join(distRoot, '_astro')); } catch(err) {
		report(`Cannot list dist/_astro/ for the C kernel module: ${err.code ?? err.message}`);
		return null;
	}
	const wasm = names.find((name) => /^vibeos-kfs\.[^.]+\.wasm$/.test(name));
	const module = names.find((name) => /^vibeos-kfs\.[^.]+\.mjs$/.test(name));
	if(!wasm || !module){
		report(`Full build has no C kernel module in dist/_astro/ (${!wasm ? 'vibeos-kfs.*.wasm' : 'vibeos-kfs.*.mjs'} missing): run npm run build:kernel, then npm run build (wasm/vibeos-kernel/BUILD.txt)`);
		return null;
	}
	return wasm;
};

const checkHeaders = async () => {
	const text = await readText(join(distRoot, '_headers'));
	if(text == null)return;
	if(!/^\/\*\s*$/m.test(text) || !/^\s+Cross-Origin-Opener-Policy:\s*same-origin\s*$/m.test(text) || !/^\s+Cross-Origin-Embedder-Policy:\s*credentialless\s*$/m.test(text)){
		report('dist _headers must send COOP same-origin and COEP credentialless on /*');
	}
	const nativeRule = /^\/native\//m.test(text);
	if(lite && nativeRule)report('Lite _headers still has /native/ rules');
	if(!lite && !nativeRule)report('Full _headers lost its /native/* rule');
};

// the per-app launch bundles (tooling/build-app-bundles.mjs, src/nt/appBundles.ts): every
// file the index names is there with its size and SHA-256 and fits a Pages file. A build
// without network or traces has an empty index or none, and launches use the per-file paths.
const checkAppBundles = async (base, label) => {
	const indexPath = join(base, 'app-bundles', 'index.json');
	if(!existsSync(indexPath))return null;
	const index = await readJson(indexPath);
	if(index == null || typeof index.bundles !== 'object'){
		report(`${label} app-bundles/index.json has no bundles table`);
		return null;
	}
	let bytes = 0;
	for(const [key, entry] of Object.entries(index.bundles)){
		const file = pathAt(base, entry.url.replace(/^\//, ''));
		let data;
		try {
			data = await readFile(file);
		} catch {
			report(`${label} app bundle ${key} is missing: ${entry.url}`);
			continue;
		}
		if(data.byteLength !== entry.bytes || createHash('sha256').update(data).digest('hex') !== entry.sha256)report(`${label} app bundle ${key} does not match its index entry: ${entry.url}`);
		if(data.byteLength > maxFileBytes)report(`${label} app bundle ${key} is over 25 MiB: ${entry.url}`);
		if(data.subarray(0, 4).toString('latin1') !== 'VAB1')report(`${label} app bundle ${key} is not a VAB1 file: ${entry.url}`);
		if(entry.base && !index.bundles[entry.base])report(`${label} app bundle ${key} names a missing base bundle ${entry.base}`);
		bytes += data.byteLength;
	}
	return {count: Object.keys(index.bundles).length, bytes};
};

const checkDistLimits = async () => {
	let files = 0;
	let largest = {path: '', bytes: 0};
	const visit = async (dir) => {
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch (err) {
			report(`Cannot inspect dist: ${err.code ?? err.message}`);
			return;
		}
		for(const entry of entries){
			const path = join(dir, entry.name);
			const name = relative(distRoot, path).split(sep).join('/');
			if(entry.isDirectory())await visit(path);
			else if(entry.isFile()){
				files++;
				const info = await lstat(path);
				if(info.size > largest.bytes)largest = {path: name, bytes: info.size};
				if(info.size > maxFileBytes)report(`Cloudflare Pages file limit exceeded: /${name} (${info.size} bytes)`);
			}else report(`dist contains a non-file or symlink: /${name}`);
		}
	};
	await visit(distRoot);
	if(files >= maxFiles)report(`Cloudflare Pages file count exceeded: ${files} (limit below ${maxFiles})`);
	return {files, largest};
};

if(protectedOutput){
	try {
		if(unknown.length || sourceOnly)throw Error('Invalid arguments for --protected');
		const previous = process.env.VIBEOS_PREVIOUS_IMMUTABLE_MANIFEST;
		const manifest = verifyManifest(distRoot, previous ? JSON.parse(await readFile(previous, 'utf8')) : null);
		await checkHeaders();
		await checkDistLimits();
		if(!lite)await checkKernelFs();
		if(lite && await stat(join(distRoot, 'native')).then(() => true, error => {if(error.code === 'ENOENT')return false; throw error;}))throw Error('Lite build contains /native/');
		if(failures.length)throw Error(failures.join('\n'));
		console.log(`Protected build checks passed: ${Object.keys(manifest.files).length} immutable addresses`);
	} catch(error){
		console.error('Protected build check failed: ' + error.message);
		process.exitCode = 1;
	}
	process.exit(process.exitCode ?? 0);
}

if(unknown.length)report(`Unexpected arguments: ${unknown.join(' ')}`);
const sourceHtml = join(root, 'src/pages/index.astro');
await checkHtml(sourceHtml, 'Astro source');
await checkSources();
await checkRuntime();
await checkFallback(publicRoot, 'public');
await checkMouseTheme();
await checkBookmarkIcons();
await checkArcTheme();
const assets = await expectedAssetPaths();
for(const key of keyAssets)if(!assets.includes(key))report(`Key original asset missing: ${key}`);
const publicMatched = await checkAssetParity(assets, publicRoot, 'public');
const native = await checkNative();
const appBundles = await checkAppBundles(publicRoot, 'public');

let distMatched = 0;
let limits = null;
let kernelFs = null;
if(!sourceOnly){
	await checkHtml(join(distRoot, 'index.html'), 'Astro dist');
	await checkFallback(distRoot, 'dist');
	distMatched = await checkAssetParity(assets, distRoot, 'dist');
	await checkHeaders();
	if(!lite)kernelFs = await checkKernelFs();
	limits = await checkDistLimits();
	if(appBundles != null && await checkAppBundles(distRoot, 'dist') == null)report('dist has no app-bundles/index.json although public has one');
}

console.log(`Asset parity: public ${publicMatched}/${assets.length} SHA256 matches${sourceOnly ? '' : `, dist ${distMatched}/${assets.length} SHA256 matches`}`);
if(lite)console.log(`Native runtimes: none (lite variant${sourceOnly ? '' : `, ${relative(root, distRoot)}/ has no /${nativeRoot}/`})`);
else if(!native.length)console.log('Native runtimes: not staged (no .parity native builds); the native apps report "Native runtime not built"');
for(const e of native)console.log(`Native runtime: /${nativeRoot}/${e.id} (${e.app}), ${e.files} files, ${(e.bytes / 1024 / 1024).toFixed(2)} MiB, manifest SHA-256 verified in public${sourceOnly ? '' : ' and dist'}`);
if(appBundles != null)console.log(`App launch bundles: ${appBundles.count} in /app-bundles/, ${(appBundles.bytes / 1024 / 1024).toFixed(1)} MiB, SHA-256 verified in public${sourceOnly ? '' : ' and dist'}`);
else console.log('App launch bundles: not built (tooling/build-app-bundles.mjs); launches use the per-file paths');
if(kernelFs != null)console.log(`C kernel module (?kernel=c): /_astro/${kernelFs}`);
if(limits != null)console.log(`Cloudflare Pages: ${limits.files} files (limit < ${maxFiles}), largest /${limits.largest.path} (${(limits.largest.bytes / 1024 / 1024).toFixed(2)} MiB; limit 25 MiB)`);
if(failures.length){
	for(const message of failures.slice(0, 40))console.error(`FAIL: ${message}`);
	if(failures.length > 40)console.error(`... ${failures.length - 40} more failures`);
	console.error(`Build checks failed: ${failures.length} problem(s).`);
	process.exitCode = 1;
}else{
	console.log(`Build checks passed (${sourceOnly ? 'source' : relative(root, distRoot) || 'dist'}${lite ? ', lite' : ''}).`);
}
