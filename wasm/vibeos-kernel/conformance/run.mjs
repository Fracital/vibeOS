// Runs the conformance page in headless Chromium and prints what differs
// between the JS kernel's filesystem and the C kernel's.
//
//   node wasm/vibeos-kernel/conformance/run.mjs [--chrome PATH] [--typescript PATH] [--native-fs PATH]
//
// --native-fs runs the JS side with another nativeFs.ts (see build.mjs).
//
// Serves wasm/vibeos-kernel at /k and Dusk's lib directory at /dusk, with
// the COOP and COEP headers SharedArrayBuffer needs, on 127.0.0.1. Chromium
// gets a DevTools port in 9522 to 9530 that is free when the run starts, and
// a profile directory under build/conformance that is removed afterwards.
// The full result goes to build/conformance/result.json.

import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const kernelDir = resolve(here, '..');
const repo = resolve(kernelDir, '../..');
const argValue = (name, fallback) => {
	const i = process.argv.indexOf(name);
	return i > 0 ? process.argv[i + 1] : fallback;
};

// node_modules of this checkout, or of the main checkout when this is a worktree
const modulesDir = () => {
	const own = join(repo, 'node_modules');
	if (existsSync(join(own, '@nightnetwork/dusk'))) return own;
	const common = execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
	return join(dirname(common), 'node_modules');
};
const modules = modulesDir();
const duskDir = join(modules, '@nightnetwork/dusk/lib');
const chrome = argValue('--chrome', join(process.env.HOME, '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'));
const typescript = argValue('--typescript', join(modules, 'typescript/lib/typescript.js'));
const outDir = join(kernelDir, 'build/conformance');

// the C kernel's code never asks for persistence (Firefox would leave the
// promise pending until the user answers a prompt); comments may name it
const persistUse = [];
for (const dir of ['js', 'src']) {
	for (const name of readdirSync(join(kernelDir, dir))) {
		const lines = readFileSync(join(kernelDir, dir, name), 'utf8').split('\n');
		lines.forEach((line, i) => {
			if (!/^\s*\/\//.test(line) && /\.persist\s*\(/.test(line)) persistUse.push(dir + '/' + name + ':' + (i + 1));
		});
	}
}
if (persistUse.length) {
	console.log('conformance: navigator.storage.persist () is called at ' + persistUse.join(', '));
	process.exit(1);
}

const nativeFs = argValue('--native-fs', null);
execFileSync(process.execPath, [join(here, 'build.mjs'), typescript, ...(nativeFs ? ['--native-fs', nativeFs] : [])], {
	stdio: 'inherit',
});
for (const need of ['build/vibeos-kfs.mjs', 'build/vibeos-kfs.wasm'])
	if (!existsSync(join(kernelDir, need))) throw new Error('missing ' + need + '; build it first (BUILD.txt)');

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
const serveFrom = (base, rest, res) => {
	const file = resolve(base, '.' + decodeURIComponent(rest));
	if (file !== base && !file.startsWith(base + sep)) return false;
	if (!existsSync(file) || !statSync(file).isFile()) return false;
	res.writeHead(200, {
		'Content-Type': types[extname(file)] ?? 'application/octet-stream',
		'Cross-Origin-Opener-Policy': 'same-origin',
		'Cross-Origin-Embedder-Policy': 'require-corp',
		'Cross-Origin-Resource-Policy': 'same-origin',
		'Cache-Control': 'no-store',
	});
	res.end(readFileSync(file));
	return true;
};
const server = createServer((req, res) => {
	const url = new URL(req.url, 'http://127.0.0.1');
	let done = false;
	if (url.pathname.startsWith('/k/')) done = serveFrom(kernelDir, url.pathname.slice(2), res);
	else if (url.pathname.startsWith('/dusk/')) done = serveFrom(duskDir, url.pathname.slice(5), res);
	if (!done) {
		res.writeHead(404);
		res.end();
	}
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const httpPort = server.address().port;

const portFree = (port) =>
	new Promise((ok) => {
		const probe = createNetServer();
		probe.once('error', () => ok(false));
		probe.listen(port, '127.0.0.1', () => probe.close(() => ok(true)));
	});
let cdpPort = 0;
for (let port = 9522; port <= 9530 && !cdpPort; port++) if (await portFree(port)) cdpPort = port;
if (!cdpPort) throw new Error('no free DevTools port in 9522 to 9530');

const profile = join(outDir, 'profile-' + process.pid);
mkdirSync(profile, { recursive: true });
const browser = spawn(
	chrome,
	[
		'--headless=new',
		'--remote-debugging-address=127.0.0.1',
		'--remote-debugging-port=' + cdpPort,
		'--user-data-dir=' + profile,
		'--no-first-run',
		'--no-default-browser-check',
		'--disable-extensions',
		'--disable-gpu',
		'about:blank',
	],
	{ stdio: ['ignore', 'ignore', 'pipe'] }
);
let browserLog = '';
browser.stderr.on('data', (chunk) => {
	browserLog += chunk;
});

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const finish = async (code) => {
	browser.kill('SIGTERM');
	await Promise.race([new Promise((ok) => browser.once('exit', ok)), sleep(3000)]);
	if (browser.exitCode === null) browser.kill('SIGKILL');
	server.close();
	rmSync(profile, { recursive: true, force: true });
	process.exit(code);
};

try {
	let version = null;
	for (let i = 0; i < 100 && !version; i++) {
		await sleep(100);
		version = await fetch('http://127.0.0.1:' + cdpPort + '/json/version').then((r) => r.json(), () => null);
	}
	if (!version) throw new Error('Chromium did not open DevTools on ' + cdpPort + '\n' + browserLog.slice(-2000));
	const targets = await fetch('http://127.0.0.1:' + cdpPort + '/json/list').then((r) => r.json());
	const page = targets.find((t) => t.type === 'page');
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((ok, fail) => {
		ws.onopen = ok;
		ws.onerror = fail;
	});
	let nextId = 1;
	const pending = new Map();
	ws.onmessage = ({ data }) => {
		const message = JSON.parse(data);
		if (message.id && pending.has(message.id)) {
			pending.get(message.id)(message);
			pending.delete(message.id);
		} else if (message.method === 'Runtime.consoleAPICalled') {
			const text = message.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
			if (text.startsWith('conformance:') || message.params.type === 'error') console.log('page: ' + text);
		} else if (message.method === 'Runtime.exceptionThrown') {
			console.log('page exception: ' + JSON.stringify(message.params.exceptionDetails).slice(0, 2000));
		}
	};
	const send = (method, params = {}) =>
		new Promise((ok) => {
			const id = nextId++;
			pending.set(id, ok);
			ws.send(JSON.stringify({ id, method, params }));
		});
	await send('Runtime.enable');
	await send('Page.enable');
	await send('Page.navigate', { url: 'http://127.0.0.1:' + httpPort + '/k/conformance/page.html' });
	const deadline = Date.now() + 600000;
	let done = false;
	while (!done && Date.now() < deadline) {
		await sleep(500);
		const r = await send('Runtime.evaluate', { expression: 'window.__done === true', returnByValue: true });
		done = r.result?.result?.value === true;
	}
	if (!done) throw new Error('the conformance page did not finish in time');
	const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__result)', returnByValue: true });
	const result = JSON.parse(r.result.result.value);
	mkdirSync(outDir, { recursive: true });
	writeFileSync(join(outDir, 'result.json'), JSON.stringify(result, null, 1));
	ws.close();
	if (result.error) {
		console.log('conformance: the page failed\n' + result.error);
		await finish(2);
	}
	report(result);
	await finish(result.diffs.some((d) => d.only !== 'ino') ? 1 : 0);
} catch (error) {
	console.error(error);
	await finish(2);
}

function report(result) {
	console.log('conformance: ' + result.steps + ' steps; requests ' + result.requests.js + ' (JS) and ' + result.requests.c + ' (C)');
	for (const run of ['A-B', 'A-C', 'A-D', 'A-L']) {
		const rows = Object.entries(result.ops[run]);
		const pass = rows.filter(([, v]) => v.differ === 0).map(([k, v]) => k + (v.inoOnly ? '(' + v.inoOnly + ' ino only)' : ''));
		const fail = rows.filter(([, v]) => v.differ > 0).map(([k, v]) => k + ' ' + v.differ + '/' + v.steps);
		console.log('\n' + run + ' same: ' + pass.join(', '));
		console.log(run + ' differ: ' + (fail.length ? fail.join(', ') : 'none'));
	}
	console.log('\nL late notifies: mount ' + result.runs.mountL + ', ' + result.runs.lateSeconds + ' s for the steps');
	const checks = Object.entries(result.adapter ?? {});
	console.log('\nD native-fs.mjs checks: ' + checks.filter(([, v]) => v === 'ok').length + '/' + checks.length + ' ok' + checks.filter(([, v]) => v !== 'ok').map(([k, v]) => '\n  FAIL ' + k + ': ' + JSON.stringify(v)).join(''));
	for (const [side, list] of Object.entries(result.mtime ?? {})) {
		const rows = Object.entries(list);
		console.log('M times on the ' + side + ' server: ' + rows.filter(([, v]) => v === 'ok').length + '/' + rows.length + ' ok' + rows.filter(([, v]) => v !== 'ok').map(([k, v]) => '\n  FAIL ' + k + ': ' + JSON.stringify(v)).join(''));
	}
	const persist = result.diffs.filter((d) => d.op === 'persist');
	console.log('\npersistence diffs: ' + persist.length);
	console.log('persistence not granted: persisted () said ' + result.persisted + '; mounts ' + JSON.stringify(result.runs.noPersist) + '; persist () calls ' + JSON.stringify(result.persistCalls));
	console.log('\ndiffs (' + result.diffs.length + ', ino only: ' + result.diffs.filter((d) => d.only === 'ino').length + '):');
	for (const d of result.diffs) {
		console.log('- [' + d.run + ' ' + d.only + '] #' + (d.i ?? '') + ' ' + d.step);
		for (const f of d.found.slice(0, 4)) console.log('    ' + f.path + ': js ' + JSON.stringify(f.js)?.slice(0, 160) + ' / c ' + JSON.stringify(f.c)?.slice(0, 160));
	}
	if (result.jsLogs?.length) console.log('\nJS server log:\n' + result.jsLogs.join('\n'));
}
