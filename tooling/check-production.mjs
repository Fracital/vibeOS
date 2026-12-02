// Production readiness check for the Cloudflare Pages build in dist/.
//
// Run after `npm run build`:
//
//   node tooling/check-production.mjs              static checks, then a headless Chromium run
//   node tooling/check-production.mjs --no-browser static checks only
//   node tooling/check-production.mjs --serve      serve dist like Cloudflare Pages and wait
//
// Options: --dist <dir> (default dist/ or VIBEOS_DIST_ROOT), --cdp-port <port>
// (default 9421), --chrome <path>, --offline (skip the proxied page that needs
// the public wisp relay), --json <file> (write every result as JSON),
// --headers <file> (evaluate a candidate _headers file instead of dist/_headers;
// dist is never modified), --lite (check the lite variant, default dist-lite/:
// no /native/ runtimes and no native menu entries, see docs/BUILD_VARIANTS.md),
// --native-app <path> (the applications menu path, separated by /, opened
// after GTK (native) in the full variant, default "Accessories/Mousepad").
//
// Static checks: file sizes and counts against the Pages limits, source map and
// .parity leaks, _headers and _redirects parsed with Cloudflare's documented
// rules (100 header rules, 2,000 characters per line, one splat, values of
// repeated headers joined with a comma, redirects before headers, the ignored
// `/* /index.html` rule), cross-origin isolation headers on every path that
// needs them, asset URLs referenced from built HTML, CSS and JavaScript, and the
// Content-Type every file gets. The browser run serves dist with a small
// node:http server that follows the Pages asset server (redirects, HTML
// handling, single-page fallback, default headers, _headers), launches its own
// headless Chromium with a profile under /tmp, boots the desktop and its
// native XFCE shell, opens a native application, the emulator and a proxied vibeBrowser tab, and stops both.
// docs/PRODUCTION_CHECKS.md describes every check and the latest results.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, rmSync } from 'node:fs';
import { lstat, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
	const index = argv.indexOf(name);
	return index !== -1 && argv[index + 1] != null ? argv[index + 1] : fallback;
};
const lite = flag('--lite');
const distRoot = resolve(option('--dist', process.env.VIBEOS_DIST_ROOT ?? join(root, lite ? 'dist-lite' : 'dist')));
const nativeAppPath = option('--native-app', 'Accessories/Mousepad').split('/');
const nativeAppLabel = nativeAppPath[nativeAppPath.length - 1];
const cdpPort = Number(option('--cdp-port', process.env.VIBEOS_CDP_PORT ?? '9421'));
const chromePath = option('--chrome', process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'));
const jsonOut = option('--json', null);
const headersOverride = option('--headers', null);
const serveOnly = flag('--serve');
const skipBrowser = flag('--no-browser');
const offline = flag('--offline');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// Cloudflare Pages limits (developers.cloudflare.com/pages/platform/limits/)
const mib = 1024 * 1024;
const maxFileBytes = 25 * mib;
const maxFiles = 20000;
const comfortableFiles = 15000;
const maxHeaderRules = 100;
const maxHeaderLine = 2000;
const maxStaticRedirects = 2000;
const maxDynamicRedirects = 100;
const maxRedirectLine = 1000;
// configuration files Pages reads at deploy time and never serves
const configFiles = new Set(['_headers', '_redirects', '_routes.json', '_worker.js']);
// vendored or staged third-party trees: kept as upstream ships them, so their
// findings are warnings rather than failures (AGENTS.md, Vendored code)
const vendoredPrefixes = ['appfiles/', 'scripts/v86/', 'scripts/net/', 'scripts/stomp/', 'tango/', 'themes/', 'dusk/'];
const isVendored = (path) => vendoredPrefixes.some((prefix) => path.startsWith(prefix));

const results = [];
const record = (status, id, message, detail) => {
	results.push({status, id, message, ...(detail === undefined ? {} : {detail})});
	console.log(`${status.padEnd(4)} ${id}: ${message}`);
	if(detail !== undefined && status !== 'PASS'){
		const lines = Array.isArray(detail) ? detail : [detail];
		for(const line of lines.slice(0, 25))console.log(`       ${typeof line === 'string' ? line : JSON.stringify(line)}`);
		if(lines.length > 25)console.log(`       ... ${lines.length - 25} more`);
	}
};
const pass = (id, message, detail) => record('PASS', id, message, detail);
const fail = (id, message, detail) => record('FAIL', id, message, detail);
const warn = (id, message, detail) => record('WARN', id, message, detail);
const info = (id, message, detail) => record('INFO', id, message, detail);
const formatMiB = (bytes) => `${(bytes / mib).toFixed(2)} MiB`;

// Content types. Pages and Workers static assets take the type from the `mime`
// package (mime-db, standard and other types) and fall back to
// application/octet-stream; text types carry charset=utf-8. This table covers
// the extensions a vibeOS build ships; anything else is reported as assumed.
const mimeTypes = {
	html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
	css: 'text/css', json: 'application/json', map: 'application/json', wasm: 'application/wasm',
	png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
	svg: 'image/svg+xml', ico: 'image/vnd.microsoft.icon', bmp: 'image/bmp',
	woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
	txt: 'text/plain', md: 'text/markdown', xml: 'application/xml', csv: 'text/csv',
	mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm',
	zip: 'application/zip', gz: 'application/gzip', zst: 'application/zstd', pdf: 'application/pdf',
	swf: 'application/x-shockwave-flash', iso: 'application/x-iso9660-image', scss: 'text/x-scss',
	c: 'text/x-c', h: 'text/x-c', in: 'text/plain', 1: 'text/troff', ts: 'video/mp2t',
	bin: 'application/octet-stream', img: 'application/octet-stream', exe: 'application/octet-stream',
};
const extensionOf = (path) => {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};
const contentTypeOf = (path) => {
	const type = mimeTypes[extensionOf(path)] ?? 'application/octet-stream';
	return /^text\/|^application\/(json|javascript|xml)/.test(type) ? `${type}; charset=utf-8` : type;
};
const jsTypes = new Set(['text/javascript', 'application/javascript', 'application/x-javascript', 'application/ecmascript', 'text/ecmascript']);
const baseType = (value) => String(value ?? '').split(';')[0].trim().toLowerCase();

// inventory ------------------------------------------------------------------

const files = new Map();
const symlinks = [];
const walk = async (directory, prefix = '') => {
	for(const entry of await readdir(directory, {withFileTypes: true})){
		const path = prefix + entry.name;
		const full = join(directory, entry.name);
		const info = await lstat(full);
		if(info.isSymbolicLink()){
			symlinks.push(path);
			const target = await stat(full).catch(() => null);
			if(target?.isDirectory())await walk(full, path + '/');
			else if(target?.isFile())files.set(path, {size: target.size, mtime: target.mtimeMs, full});
		}
		else if(info.isDirectory())await walk(full, path + '/');
		else if(info.isFile())files.set(path, {size: info.size, mtime: info.mtimeMs, full});
	}
};
const textExtensions = new Set(['html', 'htm', 'js', 'mjs', 'cjs', 'css', 'json', 'map', 'txt', 'md', 'xml', 'svg', 'scss', 'c', 'h', 'in', '']);
const textCache = new Map();
const readText = async (path) => {
	if(!textCache.has(path))textCache.set(path, await readFile(files.get(path).full, 'utf8'));
	return textCache.get(path);
};
const existsInDist = (path) => files.has(path) && !configFiles.has(path);

// _headers and _redirects with Cloudflare's parser rules ----------------------

const parseHeadersFile = (text) => {
	const rules = [];
	const problems = [];
	let rule = null;
	const lines = text.split(/\r?\n/);
	for(let i = 0; i < lines.length; i++){
		const raw = lines[i];
		const line = raw.trim();
		if(!line || line.startsWith('#'))continue;
		if(raw.length > maxHeaderLine){
			problems.push(`line ${i + 1} exceeds ${maxHeaderLine} characters and is ignored by Pages`);
			continue;
		}
		if(/^([^\s]+:\/\/|\/)/.test(line)){
			if(rule && !Object.keys(rule.set).length && !rule.unset.length)problems.push(`line ${rule.line}: rule ${rule.path} has no headers`);
			if(rules.length >= maxHeaderRules){
				problems.push(`line ${i + 1}: more than ${maxHeaderRules} rules, Pages ignores this rule and every later one`);
				rule = null;
				break;
			}
			const absolute = /^https:\/\/([^/]+)(\/.*)?$/.exec(line);
			if(/^[^/]/.test(line) && !absolute)problems.push(`line ${i + 1}: absolute rule URLs must start with https:// (${line})`);
			if(absolute && /:\d+$/.test(absolute[1]))problems.push(`line ${i + 1}: ports are not supported in rule URLs (${line})`);
			if((line.match(/\*/g) ?? []).length > 1)problems.push(`line ${i + 1}: only one splat is allowed (${line})`);
			if(line.includes('*') && line.includes(':splat'))problems.push(`line ${i + 1}: a splat and :splat cannot be combined (${line})`);
			rule = {path: line, line: i + 1, set: {}, unset: []};
			rules.push(rule);
			continue;
		}
		if(!rule){
			problems.push(`line ${i + 1}: header before any path (${line})`);
			continue;
		}
		if(line.startsWith('!')){
			const name = line.slice(1).trim().toLowerCase();
			if(name)rule.unset.push(name);
			else problems.push(`line ${i + 1}: detach without a header name`);
			continue;
		}
		const colon = line.indexOf(':');
		if(colon === -1){
			problems.push(`line ${i + 1}: expected "name: value" (${line})`);
			continue;
		}
		const name = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		if(!name || /\s/.test(name)){
			problems.push(`line ${i + 1}: invalid header name (${line})`);
			continue;
		}
		if(!value){
			problems.push(`line ${i + 1}: header ${name} has no value`);
			continue;
		}
		rule.set[name] = rule.set[name] ? `${rule.set[name]}, ${value}` : value;
	}
	if(rule && !Object.keys(rule.set).length && !rule.unset.length)problems.push(`line ${rule.line}: rule ${rule.path} has no headers`);
	return {rules, problems};
};

// the Pages rules engine: escape, then :placeholder -> one segment, * -> splat
const compileRule = (path) => {
	const absolute = /^https:\/\/([^/]+)(\/.*)?$/.exec(path);
	const host = absolute ? absolute[1] : null;
	const pathname = absolute ? absolute[2] ?? '/' : path;
	const pattern = (value, segment) => value
		.replace(/[-/\\^$+?.()|[\]{}]/g, '\\$&')
		.replace(/:(\w+)/g, `(?<$1>${segment})`)
		.replace(/\*/g, '(?<splat>.*)');
	return {
		host: host ? new RegExp(`^${pattern(host, '[^.]+')}$`) : null,
		path: new RegExp(`^${pattern(pathname, '[^/]+')}$`),
	};
};

const parseRedirectsFile = (text) => {
	const rules = [];
	const problems = [];
	const seen = new Set();
	let staticCount = 0;
	let dynamicCount = 0;
	const lines = text.split(/\r?\n/);
	for(let i = 0; i < lines.length; i++){
		const line = lines[i].trim();
		if(!line || line.startsWith('#'))continue;
		if(line.length > maxRedirectLine){
			problems.push(`line ${i + 1} exceeds ${maxRedirectLine} characters and is ignored`);
			continue;
		}
		const tokens = line.split(/\s+/);
		if(tokens.length < 2 || tokens.length > 3){
			problems.push(`line ${i + 1}: expected 2 or 3 tokens (${line})`);
			continue;
		}
		const [from, to, code = '302'] = tokens;
		const status = Number(code);
		if(![200, 301, 302, 303, 307, 308].includes(status)){
			problems.push(`line ${i + 1}: status ${code} is not supported`);
			continue;
		}
		const relativeTo = !/^https?:\/\//.test(to);
		if(relativeTo && (from.endsWith('/*') && /\/index(\.html)?$/.test(to) || from.endsWith('/') && /\/index(\.html)?$/.test(to))){
			problems.push(`line ${i + 1}: "${line}" is ignored by Pages ("Infinite loop detected in this rule and has been ignored")`);
			continue;
		}
		if(status === 200 && !relativeTo){
			problems.push(`line ${i + 1}: proxy (200) rules can only point to relative paths`);
			continue;
		}
		if(seen.has(from)){
			problems.push(`line ${i + 1}: duplicate rule for ${from} is ignored`);
			continue;
		}
		seen.add(from);
		const dynamic = from.includes('*') || /:\w/.test(from);
		if(dynamic && ++dynamicCount > maxDynamicRedirects){
			problems.push(`line ${i + 1}: more than ${maxDynamicRedirects} dynamic redirects, the rest of the file is skipped`);
			break;
		}
		if(!dynamic && ++staticCount > maxStaticRedirects){
			problems.push(`line ${i + 1}: more than ${maxStaticRedirects} static redirects, line skipped`);
			continue;
		}
		rules.push({from, to, status, dynamic, line: i + 1, matcher: compileRule(from)});
	}
	return {rules, problems};
};

// effective _headers for one request, the way the asset server applies them:
// in file order, detaches first, a header set by several rules joined with ", "
const applyHeaderRules = (rules, pathname, host, base = {}) => {
	const headers = {...base};
	const fromRules = new Set();
	const matched = [];
	for(const rule of rules){
		if(rule.matcher.host && !rule.matcher.host.test(host ?? ''))continue;
		if(!rule.matcher.host && rule.path.startsWith('https://'))continue;
		if(!rule.matcher.path.test(pathname))continue;
		matched.push(rule.path);
		for(const name of rule.unset)delete headers[name];
		for(const [name, value] of Object.entries(rule.set)){
			headers[name] = fromRules.has(name) && headers[name] ? `${headers[name]}, ${value}` : value;
			fromRules.add(name);
		}
	}
	return {headers, matched};
};

// a header value as a browser parses it: a single structured-field token,
// optionally with parameters; a joined list is not a valid COOP or COEP
const policyToken = (value) => {
	if(value == null)return null;
	const match = /^\s*([a-z-]+)\s*(;[^,]*)?$/.exec(value);
	return match ? match[1] : 'invalid';
};
const coepIsolates = (value) => ['require-corp', 'credentialless'].includes(policyToken(value));

// the Pages asset server: redirects, HTML handling, single-page fallback ------

let headerRules = [];
let redirectRules = [];
const has404 = () => [...files.keys()].some((path) => path === '404.html' || path.endsWith('/404.html'));
const resolveRequest = (rawPath, search) => {
	let pathname;
	try {
		pathname = decodeURIComponent(rawPath);
	} catch {
		pathname = rawPath;
	}
	const redirect = (location) => ({kind: 'redirect', status: 308, location: location + search});
	for(const rule of redirectRules){
		const match = rule.matcher.path.exec(pathname);
		if(!match)continue;
		const groups = match.groups ?? {};
		const to = rule.to.replace(/:(\w+)/g, (all, name) => groups[name] ?? all);
		if(rule.status !== 200)return {kind: 'redirect', status: rule.status, location: to};
		pathname = new URL(to, 'http://pages.invalid').pathname;
		break;
	}
	const asset = (path) => existsInDist(path.slice(1)) ? path.slice(1) : null;
	let found;
	if(pathname.endsWith('/')){
		if((found = asset(`${pathname}index.html`)))return {kind: 'asset', path: found};
		if(pathname.endsWith('/index/'))return redirect(pathname.slice(0, -'index/'.length));
		if(pathname !== '/' && asset(`${pathname.slice(0, -1)}.html`))return redirect(pathname.slice(0, -1));
		return {kind: 'missing'};
	}
	if((found = asset(pathname))){
		if(!pathname.endsWith('.html'))return {kind: 'asset', path: found};
		const extensionless = pathname.slice(0, -'.html'.length);
		if(extensionless.endsWith('/index'))return redirect(extensionless.slice(0, -'index'.length));
		if(asset(extensionless) || extensionless === '/')return {kind: 'asset', path: found};
		return redirect(extensionless);
	}
	if(pathname.endsWith('/index'))return redirect(pathname.slice(0, -'index'.length));
	if((found = asset(`${pathname}.html`)))return {kind: 'asset', path: found};
	if(asset(`${pathname}/index.html`))return redirect(`${pathname}/`);
	return {kind: 'missing'};
};
// final document for a URL path, following Pages redirects (max 5)
const servedDocument = (pathname) => {
	let current = pathname;
	for(let hop = 0; hop < 5; hop++){
		const result = resolveRequest(current, '');
		if(result.kind === 'redirect'){
			current = new URL(result.location, 'http://pages.invalid' + current).pathname;
			continue;
		}
		if(result.kind === 'asset')return {path: result.path, url: current};
		if(!has404() && existsInDist('index.html'))return {path: 'index.html', url: current, fallback: true};
		return {path: null, url: current};
	}
	return {path: null, url: current, loop: true};
};

const serverLog = {spaAssetMisses: new Map(), rangeRequests: 0, requests: 0};
const startServer = async (port = 0) => {
	const server = createServer(async (request, response) => {
		serverLog.requests++;
		const url = new URL(request.url, 'http://127.0.0.1');
		const send = (status, headers, body) => {
			response.writeHead(status, headers);
			response.end(request.method === 'HEAD' ? undefined : body);
		};
		if(request.method !== 'GET' && request.method !== 'HEAD'){
			send(405, {'content-type': 'text/plain; charset=utf-8'}, 'Method Not Allowed');
			return;
		}
		if(request.headers.range)serverLog.rangeRequests++;
		let result = resolveRequest(url.pathname, url.search);
		let status = 200;
		if(result.kind === 'missing'){
			const notFound = (() => {
				let directory = posix.dirname(url.pathname.endsWith('/') ? url.pathname + 'x' : url.pathname);
				while(true){
					const candidate = posix.join(directory, '404.html').slice(1);
					if(existsInDist(candidate))return candidate;
					if(directory === '/')return null;
					directory = posix.dirname(directory);
				}
			})();
			if(notFound){
				result = {kind: 'asset', path: notFound};
				status = 404;
			}
			else if(existsInDist('index.html')){
				// single-page application mode: no 404.html anywhere
				if(extensionOf(url.pathname))serverLog.spaAssetMisses.set(url.pathname, (serverLog.spaAssetMisses.get(url.pathname) ?? 0) + 1);
				result = {kind: 'asset', path: 'index.html'};
			}
			else {
				send(404, {'content-type': 'text/plain; charset=utf-8'}, 'Not Found');
				return;
			}
		}
		const base = {
			'access-control-allow-origin': '*',
			'referrer-policy': 'strict-origin-when-cross-origin',
		};
		if(result.kind === 'redirect'){
			const {headers} = applyHeaderRules(headerRules, url.pathname, null, {...base, location: result.location});
			send(result.status, headers);
			return;
		}
		const file = files.get(result.path);
		// the modification time stands in for the content hash of the Pages
		// ETag, so a rebuilt file with the same size is not answered 304
		const etag = '"' + createHash('sha1').update(`${result.path}:${file.size}:${file.mtime}`).digest('hex').slice(0, 16) + '"';
		const {headers} = applyHeaderRules(headerRules, url.pathname, null, {
			...base,
			'content-type': contentTypeOf(result.path),
			'x-content-type-options': 'nosniff',
			'etag': etag,
			'cache-control': 'public, max-age=0, must-revalidate',
			'content-length': String(file.size),
		});
		if(request.headers['if-none-match'] === etag){
			delete headers['content-length'];
			send(304, headers);
			return;
		}
		response.writeHead(status, headers);
		if(request.method === 'HEAD'){
			response.end();
			return;
		}
		createReadStream(file.full).pipe(response);
	});
	await new Promise((done, reject) => {
		server.once('error', reject);
		server.listen(port, '127.0.0.1', done);
	});
	return server;
};

// wasm: does a module import or define shared (threads) memory -------------

const wasmSharedMemory = (bytes) => {
	if(bytes.length < 8 || bytes.readUInt32LE(0) !== 0x6d736100)return null;
	let offset = 8;
	const leb = () => {
		let result = 0;
		let shift = 0;
		while(true){
			const byte = bytes[offset++];
			result += (byte & 0x7f) * 2 ** shift;
			shift += 7;
			if((byte & 0x80) === 0)return result;
		}
	};
	const name = () => {
		const length = leb();
		offset += length;
	};
	const limits = () => {
		const flags = bytes[offset++];
		leb();
		if(flags & 1)leb();
		return (flags & 2) !== 0;
	};
	while(offset < bytes.length){
		const id = bytes[offset++];
		const size = leb();
		const end = offset + size;
		if(id === 2){
			const count = leb();
			for(let i = 0; i < count; i++){
				name();
				name();
				const kind = bytes[offset++];
				if(kind === 0)leb();
				else if(kind === 1){
					offset++;
					limits();
				}
				else if(kind === 2){
					if(limits())return true;
				}
				else if(kind === 3)offset += 2;
				else if(kind === 4){
					offset++;
					leb();
				}
				else return false;
			}
		}
		else if(id === 5){
			const count = leb();
			for(let i = 0; i < count; i++)if(limits())return true;
			return false;
		}
		offset = end;
	}
	return false;
};

// asset references --------------------------------------------------------------

let rootLiteralPattern = null;
const rootLiteral = () => {
	if(!rootLiteralPattern){
		const tops = [...new Set([...files.keys()].filter((path) => path.includes('/')).map((path) => path.slice(0, path.indexOf('/'))))];
		const escaped = tops.map((top) => top.replace(/[-/\\^$+?.()|[\]{}*]/g, '\\$&')).join('|');
		rootLiteralPattern = new RegExp(`(["'\`])(\\/(?:${escaped})\\/[^"'\`\\s$]*\\.(?:png|svg|gif|jpe?g|webp|ico|cur|ani|wasm|data|js|mjs|css|json|html|img|iso|bin|mp3|woff2?|ttf))\\1`, 'g');
	}
	return new RegExp(rootLiteralPattern.source, 'g');
};
const skipUrl = (value) => !value || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\{|\$)/i.test(value) || value.includes('${') || value.includes('{{');
const resolveRef = (value, fromPath) => {
	const base = new URL('/' + fromPath, 'http://dist.invalid');
	const target = new URL(value, base);
	return target.origin === 'http://dist.invalid' ? target.pathname : null;
};
const referenceResolves = (pathname) => {
	const result = servedDocument(pathname);
	return result.path != null && !result.fallback;
};
const collectRefs = async (path) => {
	const ext = extensionOf(path);
	const text = await readText(path);
	const refs = [];
	const add = (value, kind) => {
		const trimmed = value.trim().replace(/&amp;/g, '&');
		if(skipUrl(trimmed))return;
		refs.push({value: trimmed, kind});
	};
	const external = [];
	if(ext === 'html' || ext === 'htm'){
		for(const tag of text.matchAll(/<(script|link|img|iframe|source|audio|video|embed|object|track|input|a|use|image)\b([^>]*)>/gi)){
			for(const attr of tag[2].matchAll(/\s(src|href|poster|data|xlink:href)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)){
				const value = attr[3] ?? attr[4] ?? attr[5] ?? '';
				if(/^https?:\/\//.test(value) && tag[1].toLowerCase() !== 'a')external.push({value, tag: tag[1].toLowerCase()});
				if(tag[1].toLowerCase() === 'a' && !/\.[a-z0-9]{2,5}([?#].*)?$/i.test(value))continue;
				add(value, `<${tag[1].toLowerCase()} ${attr[1]}>`);
			}
			for(const attr of tag[2].matchAll(/\ssrcset\s*=\s*"([^"]*)"/gi)){
				for(const candidate of attr[1].split(','))add(candidate.trim().split(/\s+/)[0], `<${tag[1].toLowerCase()} srcset>`);
			}
		}
		for(const style of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)){
			for(const match of style[1].matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g))add(match[2], 'inline css url()');
		}
	}
	if(ext === 'css' || ext === 'html'){
		const css = ext === 'css' ? text : '';
		for(const match of css.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)){
			if(/^https?:\/\//.test(match[2]))external.push({value: match[2], tag: 'css url()'});
			add(match[2], 'css url()');
		}
		for(const match of css.matchAll(/@import\s+(["'])([^"']+)\1/g)){
			if(/^https?:\/\//.test(match[2]))external.push({value: match[2], tag: 'css @import'});
			add(match[2], 'css @import');
		}
	}
	if(ext === 'js' || ext === 'mjs'){
		const specifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*|\bimportScripts\s*\(\s*)(["'`])((?:\.{1,2}\/|\/)[^"'`\s]+?)\1/g;
		for(const match of text.matchAll(specifier))add(match[2], 'js import');
		for(const match of text.matchAll(/new\s+URL\(\s*(["'`])([^"'`]+)\1\s*,\s*import\.meta\.url\s*\)/g))add(match[2], 'new URL(import.meta.url)');
		// complete root-relative literals into a top-level dist directory
		for(const match of text.matchAll(rootLiteral()))add(match[2], 'js root-relative string');
	}
	return {refs, external};
};

// browser: Chrome DevTools Protocol over Node's WebSocket ------------------------

class Session {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.listeners = [];
		socket.addEventListener('message', ({data}) => {
			const message = JSON.parse(data);
			if(message.method)for(const listener of this.listeners)listener(message);
			if(!message.id || !this.pending.has(message.id))return;
			const {resolve: done, reject, timer} = this.pending.get(message.id);
			clearTimeout(timer);
			this.pending.delete(message.id);
			if(message.error)reject(Error(JSON.stringify(message.error)));
			else done(message.result);
		});
	}
	static async connect(url) {
		const socket = new WebSocket(url);
		await new Promise((done, reject) => {
			socket.addEventListener('open', done, {once: true});
			socket.addEventListener('error', reject, {once: true});
		});
		return new Session(socket);
	}
	on(listener) {
		this.listeners.push(listener);
	}
	send(method, params = {}, sessionId = undefined, timeout = 60000) {
		const id = ++this.id;
		return new Promise((done, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(Error('CDP timeout: ' + method));
			}, timeout);
			this.pending.set(id, {resolve: done, reject, timer});
			this.socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
		});
	}
	async eval(expression, contextId) {
		const reply = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true, ...(contextId ? {contextId} : {})});
		if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
		return reply.result.value;
	}
	async until(expression, label, timeout = 30000, context = () => undefined) {
		const deadline = Date.now() + timeout;
		let last;
		while(Date.now() < deadline){
			last = await this.eval(expression, context()).catch((error) => 'error: ' + error.message);
			if(last && !String(last).startsWith('error: '))return last;
			await pause(150);
		}
		throw Error(`timeout waiting for ${label}: ${JSON.stringify(last)}`);
	}
}

const featureProbe = `(async () => {
	const result = {
		userAgent: navigator.userAgent,
		secureContext: isSecureContext,
		crossOriginIsolated: globalThis.crossOriginIsolated === true,
		sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
		wasmThreads: false,
		opfs: false,
		webLocks: false,
		moveBefore: typeof Element.prototype.moveBefore === 'function',
		cssHas: typeof CSS !== 'undefined' && CSS.supports('selector(:has(a))'),
		serviceWorker: 'serviceWorker' in navigator,
	};
	try { result.wasmThreads = new WebAssembly.Memory({initial: 1, maximum: 1, shared: true}).buffer instanceof SharedArrayBuffer; } catch {}
	try { await navigator.storage.getDirectory(); result.opfs = true; } catch {}
	try { result.webLocks = await navigator.locks.request('vibeos-production-check', () => true); } catch {}
	return result;
})()`;

const launchChromium = async () => {
	if(!existsSync(chromePath))throw Error(`Chromium not found at ${chromePath}`);
	const probe = await fetch(`http://127.0.0.1:${cdpPort}/json/version`).then(() => true, () => false);
	if(probe)throw Error(`CDP port ${cdpPort} is already in use; pass --cdp-port`);
	const profile = await mkdtemp('/tmp/vibeos-prodcheck-chromium-');
	const child = spawn(chromePath, [
		'--headless=new',
		'--remote-debugging-address=127.0.0.1',
		`--remote-debugging-port=${cdpPort}`,
		`--user-data-dir=${profile}`,
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-extensions',
		'--disable-gpu',
		'--noerrdialogs',
		'--ozone-platform=headless',
		'--window-size=1280,800',
		'about:blank',
	], {stdio: ['ignore', 'ignore', 'pipe']});
	let stderr = '';
	child.stderr.on('data', (chunk) => {
		stderr = (stderr + chunk).slice(-4000);
	});
	const deadline = Date.now() + 20000;
	let version = null;
	while(Date.now() < deadline && child.exitCode == null){
		version = await fetch(`http://127.0.0.1:${cdpPort}/json/version`).then((r) => r.json(), () => null);
		if(version)break;
		await pause(200);
	}
	if(!version){
		child.kill('SIGKILL');
		rmSync(profile, {recursive: true, force: true});
		throw Error('Chromium did not open its CDP port: ' + stderr.trim().split('\n').slice(-3).join(' | '));
	}
	const stop = async () => {
		try {
			const browser = await Session.connect(version.webSocketDebuggerUrl);
			await browser.send('Browser.close', {}, undefined, 5000).catch(() => {});
			browser.socket.close();
		} catch {}
		const exited = await Promise.race([
			new Promise((done) => child.exitCode != null ? done(true) : child.once('exit', () => done(true))),
			pause(5000).then(() => false),
		]);
		if(!exited)child.kill('SIGKILL');
		await pause(200);
		rmSync(profile, {recursive: true, force: true});
		return {pid: child.pid, profile, exited: child.exitCode != null || child.signalCode != null};
	};
	return {version, stop, pid: child.pid, profile};
};

const runChromium = async (origin) => {
	const chrome = await launchChromium();
	info('chromium', `${chrome.version.Browser} pid ${chrome.pid} on CDP 127.0.0.1:${cdpPort}, profile ${chrome.profile}`);
	const phase = {name: 'boot'};
	const consoleErrors = [];
	const blocked = [];
	const responses = [];
	const contexts = new Map();
	const workerUrls = new Map();
	let tab;
	try {
		const created = await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, {method: 'PUT'});
		const target = await created.json();
		tab = await Session.connect(target.webSocketDebuggerUrl);
		const sessionNames = new Map();
		tab.on((message) => {
			const where = message.sessionId ? sessionNames.get(message.sessionId) ?? 'worker' : 'page';
			const params = message.params ?? {};
			if(message.method === 'Runtime.exceptionThrown'){
				consoleErrors.push({phase: phase.name, where, text: params.exceptionDetails.exception?.description?.split('\n')[0] ?? params.exceptionDetails.text});
			}
			if(message.method === 'Runtime.consoleAPICalled' && (params.type === 'error' || params.type === 'assert')){
				consoleErrors.push({phase: phase.name, where, text: params.args.map((arg) => arg.value ?? arg.description ?? '').join(' ').split('\n')[0]});
			}
			if(message.method === 'Log.entryAdded' && params.entry.level === 'error'){
				consoleErrors.push({phase: phase.name, where, text: `${params.entry.source}: ${params.entry.text}${params.entry.url ? ' ' + params.entry.url : ''}`});
			}
			if(message.method === 'Network.responseReceived'){
				const headers = Object.fromEntries(Object.entries(params.response.headers).map(([k, v]) => [k.toLowerCase(), v]));
				responses.push({phase: phase.name, url: params.response.url, type: params.type, mimeType: params.response.mimeType, status: params.response.status, corp: headers['cross-origin-resource-policy'] ?? null, acao: headers['access-control-allow-origin'] ?? null, coep: headers['cross-origin-embedder-policy'] ?? null});
			}
			if(message.method === 'Network.loadingFailed' && (params.blockedReason || params.corsErrorStatus)){
				blocked.push({phase: phase.name, where, reason: params.blockedReason ?? params.corsErrorStatus?.corsError, type: params.type, error: params.errorText, requestId: params.requestId});
			}
			if(message.method === 'Runtime.executionContextCreated' && !message.sessionId)contexts.set(params.context.id, params.context);
			if(message.method === 'Runtime.executionContextDestroyed' && !message.sessionId)contexts.delete(params.executionContextId);
			if(message.method === 'Runtime.executionContextsCleared' && !message.sessionId)contexts.clear();
			if(message.method === 'Target.attachedToTarget'){
				const {sessionId, targetInfo} = params;
				sessionNames.set(sessionId, `${targetInfo.type} ${targetInfo.url.replace(origin, '/')}`);
				if(targetInfo.type === 'worker')workerUrls.set(sessionId, {url: targetInfo.url, alive: true});
				void (async () => {
					await tab.send('Runtime.enable', {}, sessionId).catch(() => {});
					await tab.send('Network.enable', {}, sessionId).catch(() => {});
					await tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true}, sessionId).catch(() => {});
				})();
			}
			if(message.method === 'Target.detachedFromTarget' && workerUrls.has(params.sessionId))workerUrls.get(params.sessionId).alive = false;
		});
		await tab.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
		await tab.send('Page.enable');
		await tab.send('Runtime.enable');
		await tab.send('Log.enable');
		await tab.send('Network.enable');
		await tab.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 800, deviceScaleFactor: 1, mobile: false});

		// boot at / --------------------------------------------------------
		const booted = Date.now();
		await tab.send('Page.navigate', {url: origin});
		await tab.until('document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'desktop boot', 60000);
		const features = await tab.eval(featureProbe);
		pass('chromium.boot', `desktop booted at / in ${Date.now() - booted} ms`);
		if(features.crossOriginIsolated && features.sharedArrayBuffer)pass('chromium.isolation', 'crossOriginIsolated true and SharedArrayBuffer available on /');
		else fail('chromium.isolation', 'desktop is not cross-origin isolated', features);
		const missing = ['secureContext', 'crossOriginIsolated', 'sharedArrayBuffer', 'wasmThreads', 'opfs', 'webLocks', 'moveBefore', 'cssHas', 'serviceWorker'].filter((key) => !features[key]);
		info('chromium.features', missing.length ? `missing: ${missing.join(', ')}` : 'SharedArrayBuffer, wasm threads, OPFS, Web Locks, moveBefore, CSS :has, service workers all present', features);
		await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		await pause(2500);

		// deep link through the single-page fallback -------------------------
		phase.name = 'deep-link';
		await tab.send('Page.navigate', {url: origin + 'vibeos/production/check?deep=1'});
		await tab.until('document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'deep link boot', 60000);
		const deep = await tab.eval('({path: location.pathname, isolated: crossOriginIsolated})');
		if(deep.isolated && deep.path === '/vibeos/production/check')pass('chromium.deep-link', 'a deep link boots through the single-page fallback, cross-origin isolated, URL kept');
		else fail('chromium.deep-link', 'deep link boot is not isolated or lost its path', deep);
		await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		await tab.send('Page.navigate', {url: origin});
		await tab.until('document.querySelector("#vibeos-root")?.dataset.booted === "true"', 'desktop boot', 60000);
		await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');

		const openApp = (labels, windowTest) => tab.eval(`(() => {
			const menu = document.querySelector('.vo-application-menu');
			if(!menu || menu.hidden)document.querySelector('.vo-applications').click();
			for(const label of ${JSON.stringify(labels)}){
				const entry = [...document.querySelectorAll('.vo-application-menu .vo-menu-entry')]
					.find(node => node.querySelector(':scope > .vo-menu-item > span:not(.vo-menu-arrow)')?.textContent.trim() === label);
				if(!entry)throw Error('menu entry missing: ' + label);
				entry.querySelector(':scope > .vo-menu-item').click();
			}
			return true;
		})()`).then(() => tab.until(windowTest, labels.join(' > ') + ' window', 20000));

		// native XFCE shell --------------------------------------------------
		phase.name = 'native-gtk';
		if(lite){
			// the lite variant must not offer native entries at all
			const entries = await tab.eval(`(() => {
				const menu = document.querySelector('.vo-application-menu');
				if(!menu || menu.hidden)document.querySelector('.vo-applications').click();
				// the native session's upstream files and the vibeOS entries that run it
				const nativeIds = /^(vibeos-native-.*|vibeos-test-notification|thunar|thunar-settings|org\.xfce\.mousepad|xfce4-terminal|xfce4-appfinder|xfce4-settings-manager|xfce4-notifyd-config)\.desktop$/;
				const items = [...document.querySelectorAll('.vo-application-menu .vo-menu-item')];
				const labels = items.map(node => node.querySelector(':scope > span:not(.vo-menu-arrow)')?.textContent.trim() ?? '');
				const ids = items.map(node => node.dataset.desktopId ?? '').filter(Boolean);
				document.querySelector('.vo-applications').click();
				return {entries: ids.length, native: [...labels.filter(label => /\(native\)|Native runtime/.test(label)), ...ids.filter(id => nativeIds.test(id))]};
			})()`);
			if(entries.entries && !entries.native.length)pass('chromium.native-gtk', `lite build: the applications menu has ${entries.entries} entries and no native ones`);
			else fail('chromium.native-gtk', 'lite build: the applications menu lists native entries (or none at all)', entries);
		}
		else try {
			const started = Date.now();
			const shell = await tab.until(`(async () => {
				const api = window.vibeosNativeShell;
				if(api?.state() !== 'native')return null;
				for(const frame of document.querySelectorAll('iframe')){
					try {
						const session = frame.contentWindow.vibeosSession;
						const daemon = frame.contentWindow.vibeosDaemon;
						const display = frame.contentWindow.vibeosDisplay;
						// The all-JS boot defers broadwayd until a wasm GTK program
						// starts (fast-boot, train 6), so a session with JS ports only
						// has no daemon or display; its panel and desktop are the JS
						// docks and desktop below.
						if(!session)return null;
						return {
							base: new URL('.', frame.src).pathname,
							processes: session.processes().map(proc => proc.name),
							tops: display ? JSON.parse(await display.toplevels()) : daemon ? JSON.parse(daemon.UTF8ToString(daemon._broadway_wasm_toplevels_json())) : [],
							// the JS xfdesktop port's desktop surface (default on); the
							// wasm xfdesktop is the Broadway DESKTOP toplevel instead
							jsDesktop: (() => { const e = document.querySelector('.vgtk-xfdesktop-monitor'); if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { width: r.width, height: r.height, js: true } : null; })(),
							// the JS xfce4-panel (native-panel, default on) docks are WM dock mounts
							jsDocks: [...document.querySelectorAll('[data-wm-kind="dock"] [data-vgtk-shell-painted="panel"]')].filter(node => node.getClientRects().length).map(node => {const r = node.getBoundingClientRect(); return {type_hint: 6, visible: true, js: true, x: r.x, y: r.y, width: r.width, height: r.height};}),
						};
					}catch{}
				}
				return null;
			})()`, 'native XFCE shell takeover', 120000);
			const panels = [...shell.tops, ...shell.jsDocks].filter(top => top.type_hint === 6 && top.visible);
			const desktop = shell.tops.find(top => top.type_hint === 7 && top.visible) ?? shell.jsDesktop;
			const panelCount = shell.processes.filter(name => name === 'xfce4-panel').length;
			const desktopCount = shell.processes.filter(name => name === 'xfdesktop').length;
			const live = [...workerUrls.values()].filter(entry => entry.alive && entry.url.startsWith(new URL(shell.base, origin).href));
			if(panelCount === 1 && desktopCount === 1 && panels.length === 2 && desktop && desktop.width >= 1200 && desktop.height >= 700){
				pass('chromium.native-gtk', `native XFCE shell running in ${Date.now() - started} ms: one xfce4-panel and xfdesktop in ${shell.base}, two panels and desktop ${desktop.width}x${desktop.height}, ${live.length} live native worker targets`);
			}else{
				fail('chromium.native-gtk', 'native shell did not provide its real panel and desktop surfaces', {processes: shell.processes, panels, desktop});
			}
		} catch (error) {
			fail('chromium.native-gtk', 'native XFCE shell did not run: ' + error.message);
		}

		// a native XFCE app (Mousepad by default): an application of the shared
		// session (src/dom/nativeSession.ts), whose GTK window is a vibeOS
		// window ---------------------------------------------------------------
		phase.name = 'native-app';
		if(lite)info('chromium.native-app', 'skipped: the lite build has no native runtimes');
		else try {
			const started = Date.now();
			const before = await tab.eval('[...document.querySelectorAll(".vo-window")].map(node => node.dataset.windowId)');
			await openApp(nativeAppPath, 'true');
			const opened = await tab.until(`(() => {
				const fresh = [...document.querySelectorAll('.vo-window')].filter(node => !${JSON.stringify(before)}.includes(node.dataset.windowId));
				const message = fresh.find(node => node.querySelector('.vo-native-gtk-message'));
				if(message)return {kind: 'message', id: message.dataset.windowId, text: message.querySelector('.vo-native-gtk-message').textContent};
				const gtk = fresh.find(node => node.dataset.gtkProgram && node.querySelector('.vo-gtk-holder canvas'));
				if(gtk)return {kind: 'session', id: gtk.dataset.windowId, program: gtk.dataset.gtkProgram, pid: Number(gtk.dataset.gtkPid)};
				// a JS port (the default since train 6) is a vgtk window: the desktop
				// marks data-window-program and data-gtk-pid, and it has no GDK canvas
				const port = fresh.find(node => node.dataset.windowProgram && node.dataset.gtkPid);
				return port ? {kind: 'port', id: port.dataset.windowId, program: port.dataset.windowProgram, pid: Number(port.dataset.gtkPid)} : null;
			})()`, `${nativeAppLabel} window`, 180000);
			const win = `document.querySelector('.vo-window[data-window-id="${opened.id}"]')`;
			if(opened.kind === 'message')throw Error(opened.text);
			const sessionBase = await tab.eval(`new URL('.', document.querySelector('iframe.vo-native-session-frame').src).pathname`);
			const tree = await tab.send('Page.getFrameTree');
			// Pages HTML handling serves .../index.html as the directory URL
			const frame = (tree.frameTree.childFrames ?? []).find((entry) => new URL(entry.frame.url).pathname.startsWith(sessionBase));
			if(!frame)throw Error(`no ${sessionBase} frame in the frame tree`);
			const frameContext = () => [...contexts.values()].find((entry) => entry.auxData?.frameId === frame.frame.id && entry.auxData?.isDefault)?.id;
			const isolated = await tab.until('({isolated: crossOriginIsolated, sab: typeof SharedArrayBuffer === "function"})', 'native frame context', 30000, frameContext);
			// the session's GTK surface is in the vibeOS window: a GDK canvas for a
			// wasm program, the window's own painted client area for a JS port
			const canvases = opened.kind === 'port'
				? `[${win}?.querySelector('.vo-window-content')].filter(Boolean)`
				: `[...document.querySelectorAll(${JSON.stringify(`.vo-window[data-window-id="${opened.id}"] .vo-gtk-holder canvas`)})]`;
			const surface = await tab.until(`(() => {
				const all = ${canvases}.filter(e => getComputedStyle(e).display !== 'none').map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }).filter(([w, h]) => w >= 200 && h >= 100);
				return all.length ? all : null;
			})()`, `${nativeAppLabel} surface`, 60000);
			const live = [...workerUrls.values()].filter((entry) => entry.alive && entry.url.startsWith(new URL(sessionBase, origin).href));
			const what = `${opened.program}[${opened.pid}] in the shared session (${sessionBase}), its window a vibeOS window`;
			if(isolated.isolated && isolated.sab)pass('chromium.native-app', `${nativeAppLabel} (${what}) running in ${Date.now() - started} ms: frame crossOriginIsolated, surface ${surface.map((e) => e.join('x')).join(', ')}, ${live.length} live worker targets`);
			else fail('chromium.native-app', `${nativeAppLabel} frame is not isolated`, isolated);
			await tab.eval(`${win}.querySelector('.vo-window-close').click()`);
			await tab.until(`!${win}`, `${nativeAppLabel} window closed`, 10000);
			// the close button closed the GTK window: its last one, so the program exits
			await tab.until(`!document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession.processes().some(p => p.pid === ${opened.pid})`, `${opened.program} to exit`, 30000);
			await pause(1000);
		} catch (error) {
			fail('chromium.native-app', `${nativeAppLabel} did not run: ` + error.message);
		}

		// v86 emulator (FreeDOS from a local floppy image) -----------------
		phase.name = 'emulator';
		try {
			const started = Date.now();
			const emulatorWindow = 'document.querySelector(".vibe-emulator-status") ? true : null';
			// both builds list it under System: the full build's menu holds native
			// programs plus the HTML apps none replaces (src/dom/apps.ts)
			await openApp(['System', 'Emulator'], emulatorWindow);
			// "Loading FreeDOS..." comes first; v86's emulator-started event sets
			// "Running FreeDOS", and a window closed before that logs a v86 error
			const status = await tab.until('(() => { const s = document.querySelector(".vibe-emulator-status")?.textContent ?? ""; return /^Running FreeDOS/.test(s.trim()) ? s : null; })()', 'FreeDOS boot', 60000);
			const canvas = await tab.eval('(() => { const c = document.querySelector(".vibe-emulator-screen canvas"); return c ? [c.width, c.height] : null; })()');
			pass('chromium.emulator', `v86 booted FreeDOS in ${Date.now() - started} ms ("${status.trim()}", canvas ${canvas?.join('x')})`);
			const closeEmulator = '[...document.querySelectorAll(".vo-window")].find(w => w.querySelector(".vibe-emulator-status"))?.querySelector(".vo-window-close")?.click()';
			await tab.eval(closeEmulator);
			await tab.until('document.querySelector(".vibe-emulator-status") ? null : true', 'Emulator window close', 10000);
			// a window closed while its machine loads cancels the load; v86's
			// destroy () threw a TypeError there before the machine existed
			await openApp(['System', 'Emulator'], emulatorWindow);
			await tab.eval(closeEmulator);
			// errors raised while the emulator shuts down belong to this phase
			await pause(3000);
		} catch (error) {
			fail('chromium.emulator', 'emulator did not boot: ' + error.message);
		}

		// vibeBrowser: a Stomp proxied page (cross-origin content inside the isolated desktop)
		phase.name = 'stomp-proxy';
		if(offline)info('chromium.stomp', 'skipped (--offline)');
		else {
			try {
				await openApp(['Internet', 'vibeBrowser'], 'document.querySelector(".vibe-browser .vibe-browser-address") ? true : null');
				await tab.eval(`(() => {
					const browser = [...document.querySelectorAll('.vibe-browser')].at(-1);
					const address = browser.querySelector('.vibe-browser-address');
					address.value = 'https://example.com/';
					browser.querySelector('.vibe-browser-toolbar').requestSubmit();
					return true;
				})()`);
				const proxied = await tab.until(`(() => {
					const browser = [...document.querySelectorAll('.vibe-browser')].at(-1);
					const frame = [...browser.querySelectorAll('iframe')].find(f => !f.hidden && f.src && f.src.includes('/scripts/stomp/'));
					if(!frame)return null;
					let doc = null;
					try { doc = frame.contentDocument; } catch {}
					if(!doc)return {accessible: false, src: frame.src};
					if(doc.readyState !== 'complete' || !doc.title)return null;
					return {accessible: true, src: frame.src.slice(0, 120), title: doc.title, isolated: frame.contentWindow.crossOriginIsolated, text: (doc.body?.innerText ?? '').slice(0, 80)};
				})()`, 'proxied page', 45000);
				const coepBlocks = blocked.filter((entry) => entry.phase === 'stomp-proxy' && /coep|corp|coop/i.test(String(entry.reason)));
				if(!proxied.accessible){
					const reasons = [...new Set(blocked.filter((entry) => entry.phase === 'stomp-proxy' && entry.type === 'Document').map((entry) => entry.reason))];
					fail('chromium.stomp', `proxied frame is not a same-origin document (${reasons.join(', ') || 'blocked or error page'}); the Stomp service worker answers without a COEP header`, proxied);
				}
				else if(coepBlocks.length)fail('chromium.stomp', 'COEP/CORP blocked requests while loading the proxied page', coepBlocks);
				else if(/Example Domain/.test(proxied.title))pass('chromium.stomp', `Stomp proxied https://example.com/ inside the desktop: title "${proxied.title}", proxied frame crossOriginIsolated ${proxied.isolated}`);
				else warn('chromium.stomp', `proxied frame loaded and is not blocked by COEP, but the remote page did not arrive (relay or network): "${proxied.title}"`, proxied);
			} catch (error) {
				warn('chromium.stomp', 'proxied page check incomplete (needs the public wisp relay): ' + error.message);
			}
		}
		await pause(1000);
	} finally {
		try {
			tab?.socket.close();
		} catch {}
		const stopped = await chrome.stop();
		info('chromium.stop', `Chromium pid ${stopped.pid} ${stopped.exited ? 'exited' : 'was killed'}, profile ${stopped.profile} removed`);
	}

	// results that need the whole session --------------------------------------
	const byPhase = (name) => consoleErrors.filter((entry) => entry.phase === name);
	for(const name of ['boot', 'deep-link', ...(lite ? [] : ['native-gtk', 'native-app']), 'emulator', 'stomp-proxy']){
		const entries = byPhase(name);
		const id = `chromium.console.${name}`;
		const unique = [...new Set(entries.map((entry) => `[${entry.where}] ${entry.text}`))];
		if(!entries.length)pass(id, 'no console errors or uncaught exceptions');
		else if(name === 'stomp-proxy')warn(id, `${entries.length} console errors while the proxy talks to the remote relay`, unique);
		else fail(id, `${entries.length} console errors`, unique);
	}
	const isolationBlocks = blocked.filter((entry) => /coep|corp|coop/i.test(String(entry.reason)));
	if(isolationBlocks.length)fail('chromium.blocked', `${isolationBlocks.length} requests blocked by COEP/CORP`, isolationBlocks);
	else pass('chromium.blocked', 'no request blocked by COEP, CORP or COOP');
	const own = responses.filter((entry) => entry.url.startsWith(origin));
	const badScripts = own.filter((entry) => entry.type === 'Script' && !jsTypes.has(baseType(entry.mimeType)));
	const badWasm = own.filter((entry) => /\.wasm($|\?)/.test(entry.url) && baseType(entry.mimeType) !== 'application/wasm');
	const badCss = own.filter((entry) => entry.type === 'Stylesheet' && baseType(entry.mimeType) !== 'text/css');
	if(badScripts.length || badWasm.length || badCss.length)fail('chromium.mime', 'responses with a Content-Type the browser rejects under nosniff', [...badScripts, ...badWasm, ...badCss]);
	else pass('chromium.mime', `${own.length} same-origin responses, scripts JavaScript, wasm application/wasm, stylesheets text/css (${own.filter((entry) => /\.wasm($|\?)/.test(entry.url)).length} wasm fetches)`);
	const crossOrigin = responses.filter((entry) => !entry.url.startsWith(origin) && /^https?:/.test(entry.url));
	const hosts = [...new Set(crossOrigin.map((entry) => new URL(entry.url).host))];
	const noCorp = crossOrigin.filter((entry) => !entry.corp && !entry.acao);
	info('chromium.cross-origin', `${crossOrigin.length} cross-origin responses from ${hosts.join(', ') || 'no host'}; ${noCorp.length} carry neither CORP nor CORS (they would fail under COEP require-corp)`, noCorp.map((entry) => `${entry.type} ${entry.url.slice(0, 140)}`));
	const misses = [...serverLog.spaAssetMisses.entries()];
	if(misses.length)fail('chromium.missing-assets', `${misses.length} requested asset paths do not exist in dist (answered by the single-page fallback with index.html)`, misses.map(([path, count]) => `${path} (${count}x)`));
	else pass('chromium.missing-assets', `every requested asset path exists in dist (${serverLog.requests} requests)`);
	info('chromium.range', `${serverLog.rangeRequests} Range requests during the run (the check server answers 200 with the full body)`);
};

// optional Playwright Firefox and WebKit (only when the CLI is already installed)
const runPlaywright = async (origin) => {
	const candidates = ['playwright', 'playwright-core'].map((name) => join(root, 'node_modules', name, 'index.js'));
	const entry = candidates.find((path) => existsSync(path));
	if(!entry){
		warn('playwright', 'no playwright package in node_modules: Firefox and WebKit were not run (see docs/PRODUCTION_CHECKS.md)');
		return;
	}
	const {firefox, webkit} = await import(pathToFileURL(entry).href);
	for(const [name, type] of [['firefox', firefox], ['webkit', webkit]]){
		let browser;
		try {
			browser = await type.launch({headless: true});
		} catch (error) {
			warn(`${name}.launch`, `could not launch Playwright ${name}: ${error.message.split('\n')[0]}`);
			continue;
		}
		try {
			const page = await browser.newPage({viewport: {width: 1280, height: 800}});
			const errors = [];
			page.on('pageerror', (error) => errors.push(String(error.message).split('\n')[0]));
			page.on('console', (message) => {
				if(message.type() === 'error')errors.push(message.text().split('\n')[0]);
			});
			await page.goto(origin);
			await page.waitForFunction('document.querySelector("#vibeos-root")?.dataset.booted === "true"', null, {timeout: 60000});
			const features = await page.evaluate(featureProbe);
			pass(`${name}.boot`, `${browser.version()} booted the desktop`);
			const missing = ['crossOriginIsolated', 'sharedArrayBuffer', 'wasmThreads', 'opfs', 'webLocks', 'moveBefore', 'cssHas'].filter((key) => !features[key]);
			(features.crossOriginIsolated ? info : fail)(`${name}.features`, missing.length ? `missing: ${missing.join(', ')}` : 'all probed features present', features);
			await page.waitForTimeout(2500);
			if(errors.length)fail(`${name}.console`, `${errors.length} console errors`, [...new Set(errors)]);
			else pass(`${name}.console`, 'no console errors');
		} catch (error) {
			fail(`${name}.boot`, error.message.split('\n')[0]);
		} finally {
			await browser.close();
		}
	}
};

// main --------------------------------------------------------------------------

if(!existsSync(join(distRoot, 'index.html'))){
	console.error(`No build in ${distRoot}: run npm run build first.`);
	process.exit(1);
}
await walk(distRoot);
const headersText = headersOverride ? await readFile(resolve(headersOverride), 'utf8') : files.has('_headers') ? await readFile(files.get('_headers').full, 'utf8') : '';
const redirectsText = files.has('_redirects') ? await readFile(files.get('_redirects').full, 'utf8') : '';
const parsedHeaders = parseHeadersFile(headersText);
headerRules = parsedHeaders.rules.map((rule) => ({...rule, matcher: compileRule(rule.path)}));
const parsedRedirects = parseRedirectsFile(redirectsText);
redirectRules = parsedRedirects.rules;

if(serveOnly){
	const server = await startServer(Number(option('--port', '0')));
	console.log(`Serving ${relative(root, distRoot) || distRoot} like Cloudflare Pages on http://127.0.0.1:${server.address().port}/ (Ctrl+C stops)`);
	process.on('SIGINT', () => server.close(() => process.exit(0)));
	await new Promise(() => {});
}

console.log(`vibeOS production check (${lite ? 'lite' : 'full'} variant): ${distRoot}${headersOverride ? ` with candidate headers from ${resolve(headersOverride)}` : ''}\n`);

// limits
const served = [...files.entries()].filter(([path]) => !configFiles.has(path));
const totalBytes = served.reduce((sum, [, file]) => sum + file.size, 0);
const largest = [...served].sort((a, b) => b[1].size - a[1].size).slice(0, 20);
const oversized = served.filter(([, file]) => file.size > maxFileBytes);
if(oversized.length)fail('limits.file-size', `${oversized.length} files over 25 MiB`, oversized.map(([path, file]) => `/${path} ${formatMiB(file.size)}`));
else pass('limits.file-size', `no file over 25 MiB (largest /${largest[0][0]} ${formatMiB(largest[0][1].size)})`);
const countMessage = `${served.length} served files (+${files.size - served.length} Pages config files), ${formatMiB(totalBytes)} total; Free plan limit ${maxFiles}`;
if(served.length >= maxFiles)fail('limits.file-count', countMessage);
else if(served.length > comfortableFiles)warn('limits.file-count', countMessage + `, above the ${comfortableFiles} headroom mark`);
else pass('limits.file-count', countMessage);
info('limits.largest', 'largest 20 files', largest.map(([path, file], i) => `${String(i + 1).padStart(2)}. ${formatMiB(file.size).padStart(10)}  /${path}`));
const perTop = new Map();
for(const [path] of served){
	const top = path.includes('/') ? path.slice(0, path.indexOf('/') + 1) : '(root)';
	perTop.set(top, (perTop.get(top) ?? 0) + 1);
}
info('limits.by-directory', [...perTop.entries()].sort((a, b) => b[1] - a[1]).map(([dir, count]) => `${dir} ${count}`).join(', '));
if(symlinks.length)warn('limits.symlinks', `${symlinks.length} symlinks in dist (Pages uploads the target content)`, symlinks);

// leaks
const maps = served.filter(([path]) => extensionOf(path) === 'map');
if(maps.length)fail('leaks.source-maps', `${maps.length} source map files in dist`, maps.map(([path]) => '/' + path));
else pass('leaks.source-maps', 'no .map files in dist');
const dotPaths = served.filter(([path]) => path.split('/').some((segment) => segment.startsWith('.')));
const parityPaths = dotPaths.filter(([path]) => path.split('/').includes('.parity'));
if(parityPaths.length)fail('leaks.parity-files', `${parityPaths.length} files under a .parity directory`, parityPaths.map(([path]) => '/' + path));
if(dotPaths.length > parityPaths.length)warn('leaks.dotfiles', 'dotfiles in dist', dotPaths.filter(([path]) => !parityPaths.some(([p]) => p === path)).map(([path]) => '/' + path));
const parityContent = [];
const hostPaths = [];
const danglingMaps = [];
const inlineMaps = [];
const localRoots = [...new Set([root, homedir()])].filter((value) => value.length > 1);
for(const [path, file] of served){
	if(file.size > maxFileBytes)continue;
	const ext = extensionOf(path);
	const isText = textExtensions.has(ext);
	const isBinary = ['wasm', 'data', 'bin'].includes(ext);
	if(!isText && !isBinary)continue;
	const content = isText ? await readText(path) : (await readFile(file.full)).toString('latin1');
	const contexts = [];
	for(const match of content.matchAll(/[^\s"'`\0]{0,60}\.parity\/[^\s"'`\0]{0,60}/g)){
		contexts.push(match[0]);
		if(contexts.length >= 2)break;
	}
	if(contexts.length){
		const count = content.split('.parity/').length - 1;
		parityContent.push(`/${path}: ${count}x, e.g. ${contexts[0]}`);
	}
	for(const local of localRoots){
		const count = content.split(local + '/').length - 1;
		if(count){
			hostPaths.push(`/${path}: ${count}x ${local}/...`);
			break;
		}
	}
	if(ext === 'js' || ext === 'mjs' || ext === 'css'){
		for(const match of content.matchAll(/(?:\/\/|\/\*)[#@] sourceMappingURL=([^\s'"`*\\]+)/g)){
			if(match[1].startsWith('data:')){
				inlineMaps.push(`/${path}`);
				continue;
			}
			const target = resolveRef(match[1], path);
			if(target && existsInDist(target.slice(1)))continue;
			danglingMaps.push(`/${path} -> ${match[1]}`);
		}
	}
}
if(parityContent.length)fail('leaks.parity-paths', `${parityContent.length} served files contain .parity/ build paths`, parityContent);
else pass('leaks.parity-paths', 'no served file mentions a .parity/ path');
if(inlineMaps.length)fail('leaks.inline-source-maps', `${inlineMaps.length} files embed an inline source map`, inlineMaps);
else pass('leaks.inline-source-maps', 'no inline (data:) source maps');
if(danglingMaps.length)warn('leaks.dangling-source-map-urls', `${danglingMaps.length} sourceMappingURL comments point to maps that are not deployed (DevTools gets index.html from the fallback)`, danglingMaps);
if(hostPaths.length)warn('leaks.build-host-paths', `${hostPaths.length} served files contain absolute paths of the build machine (${localRoots.join(', ')})`, hostPaths);
else pass('leaks.build-host-paths', 'no absolute build-machine paths in served files');

// _headers and _redirects syntax and limits
if(!files.has('_headers') && !headersOverride)fail('headers.present', 'dist/_headers is missing: Pages would send no COOP/COEP');
else {
	const longest = Math.max(0, ...headersText.split(/\r?\n/).map((line) => line.length));
	const message = `${parsedHeaders.rules.length}/${maxHeaderRules} rules, longest line ${longest}/${maxHeaderLine} characters`;
	if(parsedHeaders.problems.length)fail('headers.syntax', message, parsedHeaders.problems);
	else pass('headers.syntax', message);
	const absolute = parsedHeaders.rules.filter((rule) => rule.path.startsWith('https://'));
	if(absolute.length)info('headers.absolute-rules', 'host-specific rules are only matched for their host; this check serves 127.0.0.1', absolute.map((rule) => rule.path));
}
if(files.has('_redirects')){
	if(parsedRedirects.problems.length)warn('redirects.syntax', `${parsedRedirects.rules.length} active rules; Pages ignores or rejects these lines`, parsedRedirects.problems);
	else pass('redirects.syntax', `${parsedRedirects.rules.length} rules, all valid`);
}
if(has404())info('pages.fallback', 'a 404.html exists: unknown paths get 404 instead of the single-page fallback');
else pass('pages.fallback', 'no 404.html: Pages serves / for unknown paths (single-page mode), so deep links reach the desktop');

// build variant
const nativeServed = served.filter(([path]) => path.startsWith('native/'));
if(lite && nativeServed.length)fail('variant.native', `lite build serves ${nativeServed.length} files under /native/`, nativeServed.slice(0, 25).map(([path]) => '/' + path));
else if(lite)pass('variant.native', 'lite build: no /native/ runtimes');
else info('variant.native', `full build: ${nativeServed.length} files under /native/, ${formatMiB(nativeServed.reduce((sum, [, file]) => sum + file.size, 0))}`);

// cross-origin isolation per path
const thread = {wasm: [], js: []};
for(const [path] of served){
	const ext = extensionOf(path);
	if(ext === 'wasm' && wasmSharedMemory(await readFile(files.get(path).full)))thread.wasm.push(path);
	if((ext === 'js' || ext === 'mjs') && /\bSharedArrayBuffer\b|Atomics\.wait/.test(await readText(path)))thread.js.push(path);
}
const threadDirs = [...new Set([...thread.wasm, ...thread.js].map((path) => posix.dirname(path) + '/'))].sort();
info('isolation.thread-users', `shared-memory wasm: ${thread.wasm.map((path) => '/' + path).join(', ') || 'none'}; SharedArrayBuffer users in ${threadDirs.length} directories`, threadDirs.map((dir) => '/' + dir));
const checkHeaders = (pathname) => applyHeaderRules(headerRules, pathname, null, {}).headers;
const isolationProblems = [];
const embedProblems = [];
const topLevel = ['/', '/index.html', '/vibeos/deep/link'];
for(const pathname of topLevel){
	const doc = servedDocument(pathname);
	const headers = checkHeaders(doc.url);
	if(policyToken(headers['cross-origin-opener-policy']) !== 'same-origin')isolationProblems.push(`${pathname} (served as ${doc.url}): COOP is ${JSON.stringify(headers['cross-origin-opener-policy'] ?? null)}, needs same-origin`);
	if(!coepIsolates(headers['cross-origin-embedder-policy']))isolationProblems.push(`${pathname} (served as ${doc.url}): COEP is ${JSON.stringify(headers['cross-origin-embedder-policy'] ?? null)}, needs credentialless or require-corp`);
	if(['/', '/vibeos/deep/link'].includes(pathname) && policyToken(headers['cross-origin-embedder-policy']) === 'require-corp'){
		embedProblems.push(`${pathname}: COEP require-corp blocks every no-cors cross-origin subresource that sends no Cross-Origin-Resource-Policy (for example remote icons of user-added web apps); credentialless loads them without credentials`);
	}
}
const documents = served.filter(([path]) => ['html', 'htm'].includes(extensionOf(path)));
const scripts = served.filter(([path]) => ['js', 'mjs'].includes(extensionOf(path)));
for(const [path] of documents){
	const doc = servedDocument('/' + path);
	const headers = checkHeaders(doc.url);
	if(!coepIsolates(headers['cross-origin-embedder-policy']))isolationProblems.push(`/${path} (served as ${doc.url}): frame document without an isolating COEP (${JSON.stringify(headers['cross-origin-embedder-policy'] ?? null)}) is blocked inside the isolated desktop`);
}
for(const [path] of scripts){
	const headers = checkHeaders('/' + path);
	const needed = threadDirs.some((dir) => path.startsWith(dir)) || /worker/i.test(path);
	if(needed && !coepIsolates(headers['cross-origin-embedder-policy']))isolationProblems.push(`/${path}: worker-capable script without an isolating COEP (${JSON.stringify(headers['cross-origin-embedder-policy'] ?? null)})`);
}
for(const dir of threadDirs){
	const headers = checkHeaders('/' + dir + 'x.js');
	if(!coepIsolates(headers['cross-origin-embedder-policy']))isolationProblems.push(`/${dir}*: thread directory without an isolating COEP`);
}
const joined = new Set();
for(const [path] of served){
	const headers = checkHeaders('/' + path);
	for(const name of ['cross-origin-embedder-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy', 'content-type']){
		if(headers[name]?.includes(','))joined.add(`${name}: "${headers[name]}" on /${path} (several rules set it; Pages joins them with a comma)`);
	}
}
if(isolationProblems.length)fail('isolation.headers', `${isolationProblems.length} paths lack the COOP/COEP they need`, isolationProblems);
else pass('isolation.headers', `COOP same-origin and an isolating COEP on / and the single-page fallback; isolating COEP on all ${documents.length} HTML documents, every worker script and the ${threadDirs.length} thread directories`);
if(joined.size)fail('isolation.joined-values', 'headers set by more than one rule turn into invalid joined values', [...joined]);
else pass('isolation.joined-values', 'no header is set twice by overlapping rules');
if(embedProblems.length)warn('isolation.cross-origin-embeds', 'COEP require-corp on the desktop can break cross-origin content (see chromium.cross-origin for what this run loaded)', embedProblems);
else if(coepIsolates(checkHeaders('/')['cross-origin-embedder-policy']))pass('isolation.cross-origin-embeds', `/ and deep links use COEP ${policyToken(checkHeaders('/')['cross-origin-embedder-policy'])}: no-cors cross-origin subresources still load without credentials (Stomp proxied frames are service worker responses, which _headers cannot reach: see chromium.stomp)`);
else info('isolation.cross-origin-embeds', '/ sends no isolating COEP, so cross-origin embeds are unaffected (and the desktop is not isolated)');
const matchedPaths = new Set();
for(const rule of headerRules){
	const hit = rule.matcher.host ? null : [...files.keys()].some((path) => rule.matcher.path.test('/' + path)) || rule.matcher.path.test('/') || rule.matcher.path.test('/vibeos/deep/link');
	if(!hit && !rule.matcher.host)matchedPaths.add(`${rule.path} (line ${rule.line}) matches no file in dist`);
}
if(matchedPaths.size)warn('headers.dead-rules', 'rules that match nothing in this build', [...matchedPaths]);

// asset references
const missingFirst = [];
const missingVendored = [];
const externalRefs = new Map();
let refCount = 0;
for(const [path] of served){
	if(!['html', 'htm', 'css', 'js', 'mjs'].includes(extensionOf(path)))continue;
	const {refs, external} = await collectRefs(path);
	for(const entry of external){
		const host = new URL(entry.value).host;
		if(!externalRefs.has(host))externalRefs.set(host, new Set());
		externalRefs.get(host).add(`${entry.tag} in /${path}`);
	}
	for(const ref of refs){
		const target = resolveRef(ref.value, path);
		if(target == null)continue;
		refCount++;
		if(referenceResolves(target))continue;
		const line = `/${path}: ${ref.kind} ${ref.value}`;
		(isVendored(path) ? missingVendored : missingFirst).push(line);
	}
}
if(missingFirst.length)fail('assets.references', `${missingFirst.length} of ${refCount} asset references from first-party files do not resolve inside dist`, missingFirst);
else pass('assets.references', `${refCount} asset references from built HTML, CSS and JavaScript checked; all first-party ones resolve inside dist`);
if(missingVendored.length)warn('assets.vendored-references', `${missingVendored.length} references inside vendored trees do not resolve (upstream code, left as is)`, missingVendored);
if(externalRefs.size)info('assets.external', 'cross-origin URLs referenced from built HTML and CSS', [...externalRefs.entries()].map(([host, where]) => `${host}: ${[...where].slice(0, 3).join(', ')}`));

// content types
const byExt = new Map();
for(const [path] of served){
	const ext = extensionOf(path);
	byExt.set(ext, (byExt.get(ext) ?? 0) + 1);
}
const typeProblems = [];
const assumed = [];
for(const [ext, count] of byExt){
	const type = mimeTypes[ext];
	if(!type)assumed.push(`${ext ? '.' + ext : '(no extension)'} x${count} -> application/octet-stream`);
	if(['js', 'mjs'].includes(ext) && !jsTypes.has(type))typeProblems.push(`.${ext} served as ${type}`);
	if(ext === 'wasm' && type !== 'application/wasm')typeProblems.push(`.wasm served as ${type}`);
	if(ext === 'css' && type !== 'text/css')typeProblems.push(`.css served as ${type}`);
}
for(const [path] of served){
	const headers = checkHeaders('/' + path);
	if(headers['content-type'] && baseType(headers['content-type']) !== baseType(contentTypeOf(path)))typeProblems.push(`/${path}: _headers overrides Content-Type to ${headers['content-type']}`);
}
if(typeProblems.length)fail('mime.types', 'files whose Content-Type breaks loading under X-Content-Type-Options: nosniff', typeProblems);
else pass('mime.types', `${[...byExt.keys()].length} extensions: .js/.mjs text/javascript, .wasm application/wasm, .css text/css, .json application/json, .html text/html`);
if(assumed.length)info('mime.octet-stream', 'extensions without a registered type (fetched as data, never as script)', assumed);

// browser
if(!skipBrowser){
	const server = await startServer();
	const origin = `http://127.0.0.1:${server.address().port}/`;
	info('server', `serving dist with Pages semantics on ${origin}`);
	try {
		if(!lite){
			const pointerPath = join(distRoot, 'native/session.json');
			const base = existsSync(pointerPath) ? JSON.parse(await readFile(pointerPath, 'utf8')).base : '/native/session/';
			const {entry} = JSON.parse(await readFile(join(distRoot, base, 'manifest.json'), 'utf8'));
			const path = base + entry;
			const probe = await fetch(new URL(path, origin), {redirect: 'manual'});
			info('server.html-handling', `${path} -> ${probe.status} ${probe.headers.get('location')}`);
		}
		await runChromium(origin);
		await runPlaywright(origin);
	} catch (error) {
		fail('browser', error.message);
	} finally {
		await new Promise((done) => {
			server.closeAllConnections?.();
			server.close(done);
		});
		info('server.stop', `check server on ${origin} closed`);
	}
}

const counts = {PASS: 0, FAIL: 0, WARN: 0, INFO: 0};
for(const entry of results)counts[entry.status]++;
console.log(`\n${counts.FAIL ? 'FAIL' : 'PASS'} production check: ${counts.PASS} passed, ${counts.FAIL} failed, ${counts.WARN} warnings`);
if(jsonOut)await writeFile(resolve(jsonOut), JSON.stringify({dist: distRoot, date: new Date().toISOString(), counts, results}, null, '\t') + '\n');
process.exit(counts.FAIL ? 1 : 0);
