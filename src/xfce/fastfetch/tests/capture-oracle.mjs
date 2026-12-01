// Run under an approved browser slot. WWW is a PRIVATE snapshot of the
// existing session artifacts, not the main checkout's mutable build directory.
// Firefox: run this script under xvfb-run -a, with FASTFETCH_BROWSER=Firefox.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve, join, extname } from 'node:path';
import { homedir } from 'node:os';
const privateDir = resolve('.parity/fastfetch-oracle');
const www = join(privateDir, 'www');
const fixture = new URL('./oracle-page.mjs', import.meta.url);
const browser = process.env.FASTFETCH_BROWSER ?? 'Chromium';
const batch = process.env.FASTFETCH_BATCH ?? 'positive';
// FASTFETCH_CASES: a JSON file {batches:{name:[case...]},files:{path:text}}
// whose batches the page runs like its own (each case: id, args, tty, env).
const casesFile = process.env.FASTFETCH_CASES;
const timeoutMs = Number(process.env.FASTFETCH_TIMEOUT_MS ?? 180000);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
let complete;
const result = new Promise(resolve => { complete = resolve; });
const server = createServer(async (req, res) => {
	try {
		const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
		if (path === '/oracle-result' && req.method === 'POST') {
			const chunks = [];
			for await (const chunk of req) chunks.push(chunk);
			res.end('ok');
			complete(JSON.parse(Buffer.concat(chunks)));
			return;
		}
		res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
		res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
		res.setHeader('Cache-Control', 'no-store');
		if (path === '/') {
			res.setHeader('Content-Type', 'text/html');
			res.end((await readFile(join(www, 'index.html'), 'utf8')).replace('</body>', '<script src="/oracle-cases.js"></script><script type="module" src="/oracle-page.mjs"></script></body>'));
			return;
		}
		if (path === '/oracle-cases.js') {
			const spec = casesFile ? JSON.parse(await readFile(casesFile, 'utf8')) : {};
			res.setHeader('Content-Type', 'text/javascript');
			res.end('globalThis.ffOracleBatches=' + JSON.stringify(spec.batches ?? {}) + ';globalThis.ffOracleFiles=' + JSON.stringify(spec.files ?? {}) + ';');
			return;
		}
		if (path === '/oracle-page.mjs') {
			res.setHeader('Content-Type', 'text/javascript');
			res.end(await readFile(fixture));
			return;
		}
		const file = resolve(www, '.' + path);
		if (path.endsWith('/fastfetch.js')) {
			const source = await readFile(file, 'utf8');
			const marker = 'var _emscripten_date_now = () => Date.now();';
			if (!source.includes(marker)) throw Error('clock import marker missing');
			const replacement = 'var _emscripten_date_now = () => { const ms=Date.now(); globalThis.ffClock ??= new BroadcastChannel("fastfetch-clock-oracle"); globalThis.ffClock.postMessage({ms,pid:Module.vibeosProc?.pid,stack:new Error().stack}); return ms; };';
			res.setHeader('Content-Type', 'text/javascript');
			res.end(source.replace(marker,replacement));
			return;
		}
		if (!file.startsWith(www + '/') || !(await stat(file)).isFile()) throw Error('not found');
		res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
		createReadStream(file).pipe(res);
	} catch {
		res.statusCode = 404;
		res.end();
	}
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const profile = await mkdtemp(join(privateDir, browser + '-'));
let child, timer;
try {
	const url = 'http://127.0.0.1:' + server.address().port + '/?fresh=1&batch='+encodeURIComponent(batch);
	const firefox = browser === 'Firefox';
	child = spawn(firefox ? '/usr/bin/firefox-esr' : join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'), [
		...(firefox ? ['--no-remote', '--profile', profile] : ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--user-data-dir=' + profile, '--window-size=1400,900']),
		url
	], { stdio: 'ignore' });
	const failure = new Promise((_, reject) => {
		child.once('error', reject);
		child.once('exit', code => reject(Error('browser exited: ' + code)));
		timer = setTimeout(() => reject(Error('oracle timed out')), timeoutMs);
	});
	const data = await Promise.race([result, failure]);
	await writeFile(join(privateDir, browser + '-'+batch+'.json'), JSON.stringify(data, null, 2));
	if (data.error) throw Error(data.error);
	for (const c of data.results) console.log(c.id, c.status, c.stdout.length, c.stderr.length);
} finally {
	clearTimeout(timer);
	if (child && child.exitCode === null && child.signalCode === null) {
		const exited = new Promise(resolve => child.once('exit', resolve));
		child.kill('SIGTERM');
		await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
		if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
	}
	await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	server.close();
}
