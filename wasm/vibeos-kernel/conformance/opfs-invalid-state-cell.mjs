// Browser cell for the OPFS "InvalidStateError" session-start race, in real
// headless Chromium against real OPFS (not the Node mock the unit test uses).
//
//   node wasm/vibeos-kernel/conformance/opfs-invalid-state-cell.mjs \
//        [--guestfs PATH] [--chrome PATH] [--iterations N]
//
// --guestfs runs the cell with another src/dom/guestFs.ts, e.g. the one before
// the fix:  --guestfs <(git show origin/master:src/dom/guestFs.ts)  is not a
// real path, so instead:  git show origin/master:src/dom/guestFs.ts > /tmp/old.ts
// then  --guestfs /tmp/old.ts .
//
// Transpiles guestFs.ts to an ES module, serves it with the COOP/COEP headers
// over 127.0.0.1, and drives a page that:
//   scenario 1 (mechanism): writes an OPFS file, takes a getFile() snapshot,
//     overwrites the file, then reads the stale snapshot. Chromium throws
//     DOMException InvalidStateError here, proving the race is a real browser
//     behaviour and not an artefact of the Node mock.
//   scenario 2 (the fix): drives createGuestFsBackend's readFileBytes on one
//     file while a concurrent writer that does NOT hold the backend's Web Lock
//     (the stand-in for a reloading tab's unwaited flush in another realm)
//     rewrites the same file underneath it, for --iterations rounds. With the
//     fix, readSnapshot re-fetches the snapshot and every read returns a value
//     that was really written, and no InvalidStateError escapes. Before the
//     fix the single getFile().arrayBuffer() surfaces the error (as EIO) and
//     escapes are counted.
// Exit status 0 when scenario 1 reproduced the throw and scenario 2 had zero
// escapes; 1 otherwise.

import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const kernelDir = resolve(here, '..');
const repo = resolve(kernelDir, '../..');
const argValue = (name, fallback) => {
	const i = process.argv.indexOf(name);
	return i > 0 ? process.argv[i + 1] : fallback;
};
const modulesDir = () => {
	const own = join(repo, 'node_modules');
	if (existsSync(join(own, 'typescript'))) return own;
	const common = execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
		encoding: 'utf8',
	}).trim();
	return join(dirname(common), 'node_modules');
};
const modules = modulesDir();
const ts = createRequire(import.meta.url)(join(modules, 'typescript/lib/typescript.js'));

const guestFsSource = resolve(argValue('--guestfs', join(repo, 'src/dom/guestFs.ts')));
const chrome = argValue('--chrome', join(process.env.HOME, '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'));
const iterations = Number(argValue('--iterations', '300'));

const served = join(kernelDir, 'build/opfs-cell-' + process.pid);
mkdirSync(served, { recursive: true });
const { outputText } = ts.transpileModule(readFileSync(guestFsSource, 'utf8'), {
	compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
	fileName: 'guestFs.ts',
});
writeFileSync(join(served, 'guestFs.mjs'), outputText);
writeFileSync(join(served, 'cell.mjs'), cellPage());
writeFileSync(join(served, 'index.html'), '<!doctype html><meta charset=utf-8><title>opfs cell</title><script type=module src=./cell.mjs></script>');

const types = { '.html': 'text/html', '.mjs': 'text/javascript' };
const server = createServer((req, res) => {
	const name = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/+/, '') || 'index.html';
	const file = resolve(served, name);
	if (file !== served && !file.startsWith(served + '/')) {
		res.writeHead(404);
		return res.end();
	}
	if (!existsSync(file)) {
		res.writeHead(404);
		return res.end();
	}
	res.writeHead(200, {
		'Content-Type': types['.' + name.split('.').pop()] ?? 'application/octet-stream',
		'Cross-Origin-Opener-Policy': 'same-origin',
		'Cross-Origin-Embedder-Policy': 'require-corp',
		'Cache-Control': 'no-store',
	});
	res.end(readFileSync(file));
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

const profile = join(served, 'profile');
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
browser.stderr.on('data', (chunk) => (browserLog += chunk));

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const finish = async (code) => {
	browser.kill('SIGTERM');
	await Promise.race([new Promise((ok) => browser.once('exit', ok)), sleep(3000)]);
	if (browser.exitCode === null) browser.kill('SIGKILL');
	server.close();
	rmSync(served, { recursive: true, force: true });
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
			if (text.startsWith('cell:') || message.params.type === 'error') console.log('page: ' + text);
		} else if (message.method === 'Runtime.exceptionThrown') {
			console.log('page exception: ' + JSON.stringify(message.params.exceptionDetails).slice(0, 1200));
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
	await send('Page.navigate', { url: 'http://127.0.0.1:' + httpPort + '/?iterations=' + iterations });
	const deadline = Date.now() + 300000;
	let done = false;
	while (!done && Date.now() < deadline) {
		await sleep(300);
		const r = await send('Runtime.evaluate', { expression: 'window.__done === true', returnByValue: true });
		done = r.result?.result?.value === true;
	}
	if (!done) throw new Error('the cell page did not finish in time\n' + browserLog.slice(-2000));
	const r = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__result)', returnByValue: true });
	const result = JSON.parse(r.result.result.value);
	ws.close();
	report(result);
	await finish(result.pass ? 0 : 1);
} catch (error) {
	console.error(error);
	await finish(2);
}

function report(result) {
	if (result.error) {
		console.log('cell: page failed: ' + result.error);
		return;
	}
	const s1 = result.scenario1;
	const s2 = result.scenario2;
	console.log('cell: guestfs = ' + guestFsSource);
	console.log(
		'cell: scenario 1 (real-OPFS snapshot race): ' +
			(s1.threw ? 'threw ' + s1.threw : 'did NOT throw (snapshot read succeeded)')
	);
	console.log(
		'cell: scenario 2 (backend vs unlocked writer, ' +
			s2.rounds +
			' rounds): ' +
			s2.escapes +
			' InvalidState/read escapes, ' +
			s2.wrongValue +
			' wrong-value reads, ' +
			s2.ok +
			' good reads'
	);
	if (s2.sample.length) console.log('cell: sample escapes: ' + s2.sample.join(' | '));
	console.log('cell: ' + (result.pass ? 'PASS' : 'FAIL'));
}

// the page module, served to the browser
function cellPage() {
	return `
import { createGuestFsBackend } from './guestFs.mjs';

const enc = new TextEncoder();
const dec = new TextDecoder();
const result = { scenario1: null, scenario2: null, pass: false };

const freshDir = async (name) => {
	const root = await navigator.storage.getDirectory();
	await root.removeEntry(name, { recursive: true }).catch(() => {});
	return root.getDirectoryHandle(name, { create: true });
};

async function scenario1() {
	// prove real Chromium throws InvalidStateError on a stale File snapshot
	const dir = await freshDir('cell-raw');
	const h = await dir.getFileHandle('f', { create: true });
	let w = await h.createWritable();
	await w.write(enc.encode('A'.repeat(4096)));
	await w.close();
	const snap = await h.getFile();
	w = await h.createWritable();
	await w.write(enc.encode('B'.repeat(16384)));
	await w.close();
	let threw = null;
	try {
		await snap.arrayBuffer();
	} catch (e) {
		threw = (e && e.name ? e.name : 'Error') + ': ' + (e && e.message ? e.message.slice(0, 80) : '');
	}
	return { threw };
}

async function scenario2(rounds) {
	// a backend read vs a writer that does NOT take the backend's Web Lock,
	// the stand-in for a reloading tab's unwaited flush in another realm
	const dir = await freshDir('cell-backend');
	const backend = await createGuestFsBackend({ root: dir, lockName: 'opfs-cell-' + Math.random() });
	const known = new Set();
	const value = (n) => 'v' + n + '-' + 'x'.repeat((n % 7) * 2048);
	let first = value(0);
	known.add(first);
	await backend.writeFileBytes('/race', enc.encode(first));

	let escapes = 0;
	let wrongValue = 0;
	let ok = 0;
	const sample = [];
	for (let i = 1; i <= rounds; i++) {
		const text = value(i);
		known.add(text);
		// the unlocked writer rewrites the same OPFS file, not awaited, so its
		// createWritable close lands during the backend read's getFile gap
		const raw = (async () => {
			const h = await dir.getFileHandle('race', { create: true });
			const w = await h.createWritable();
			await w.write(enc.encode(text));
			await w.close();
		})();
		try {
			const bytes = await backend.readFileBytes('/race');
			const got = dec.decode(bytes);
			if (known.has(got)) ok++;
			else {
				wrongValue++;
				if (sample.length < 5) sample.push('wrong value len ' + got.length);
			}
		} catch (e) {
			escapes++;
			if (sample.length < 5) sample.push((e && e.code ? e.code : e && e.name ? e.name : 'err') + ': ' + (e && e.message ? e.message.slice(0, 70) : ''));
		}
		await raw.catch(() => {});
		// keep only two sizes alive so the set does not grow unbounded
		if (known.size > 4) {
			known.clear();
			known.add(text);
		}
	}
	return { rounds, escapes, wrongValue, ok, sample };
}

try {
	const params = new URLSearchParams(location.search);
	const rounds = Number(params.get('iterations') || '300');
	result.scenario1 = await scenario1();
	result.scenario2 = await scenario2(rounds);
	// PASS: the browser really throws the race (scenario 1) and the backend
	// survives it with no escaped error and no torn value (scenario 2)
	result.pass = !!result.scenario1.threw && result.scenario2.escapes === 0 && result.scenario2.wrongValue === 0;
	console.log('cell: scenario1 ' + JSON.stringify(result.scenario1));
	console.log('cell: scenario2 ' + JSON.stringify({ ...result.scenario2, sample: undefined }));
} catch (e) {
	result.error = (e && e.stack) ? e.stack : String(e);
	console.log('cell: ERROR ' + result.error);
}
window.__result = result;
window.__done = true;
`;
}
