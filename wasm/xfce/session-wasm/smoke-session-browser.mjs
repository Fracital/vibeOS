// Chromium smokes for the wasm XSMP stack and upstream xfce4-session.
//
// Serves .parity/xfce-session-wasm/www with cross-origin isolation (the
// modules share memory with the page), starts its own headless Playwright
// Chromium on CDP port 9415 (XFCE_SESSION_CDP_PORT) with a scratch profile
// under the temporary directory (TMPDIR) that it deletes afterwards, and
// never touches another browser.
//
//   --only=xsmp      libICE/libSM between two processes (xsmp.html)
//   --only=session   xfce4-session with the D-Bus bus, xfconfd, broadwayd
//                    and an XSMP client, logout through the real dialog
//   --keep           leave the page served and the browser running
//
// usage: node wasm/xfce/session-wasm/smoke-session-browser.mjs [--only=...] [--keep]
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const out = join(repo, '.parity/xfce-session-wasm');
const www = join(out, 'www');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.XFCE_SESSION_CDP_PORT ?? 9415);
const args = process.argv.slice(2);
const only = (args.find((a) => a.startsWith('--only=')) ?? '--only=xsmp,session').slice(7).split(',');
const keep = args.includes('--keep');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.data': 'application/octet-stream', '.xml': 'text/xml' };
const results = [];
let failed = 0;

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

function fail(line) {
	failed++;
	results.push(`FAIL ${line}`);
	console.log(`FAIL ${line}`);
}

function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = join(www, path === '/' ? 'session.html' : path);
		if (!file.startsWith(www) || !existsSync(file) || !statSync(file).isFile()) {
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, {
			'Content-Type': types[extname(file)] ?? 'application/octet-stream',
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'require-corp',
			'Cache-Control': 'no-store',
		});
		createReadStream(file).pipe(res);
	});
	return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

class CDP {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.errors = [];
		socket.addEventListener('message', (event) => {
			const msg = JSON.parse(event.data);
			if (msg.method === 'Runtime.exceptionThrown') this.errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
			if (!msg.id || !this.pending.has(msg.id)) return;
			const { ok, no } = this.pending.get(msg.id);
			this.pending.delete(msg.id);
			if (msg.error) no(Error(JSON.stringify(msg.error)));
			else ok(msg.result);
		});
	}
	send(method, params = {}) {
		const id = ++this.id;
		return new Promise((ok, no) => {
			this.pending.set(id, { ok, no });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}
	async eval(expression) {
		const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
		if (res.exceptionDetails) throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		return res.result.value;
	}
	async until(expression, label, timeout = 60000) {
		const end = Date.now() + timeout;
		while (Date.now() < end) {
			if (await this.eval(expression)) return true;
			await pause(100);
		}
		throw Error(`timeout waiting for ${label}`);
	}
	async shot(name) {
		const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
		await writeFile(join(out, name), Buffer.from(data, 'base64'));
	}
	async click(x, y) {
		await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
		await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
		await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 });
	}
}

async function launch() {
	const profile = mkdtempSync(join(tmpdir(), 'xfce-session-chrome-'));
	const proc = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1100,760',
		'--enable-features=SharedArrayBuffer', 'about:blank',
	// Chromium's singleton socket lives under TMPDIR and its path must fit in
	// a sockaddr_un, so Chromium keeps the system default /tmp for it
	], { stdio: 'ignore', env: { ...process.env, TMPDIR: '/tmp' } });
	let version = null;
	for (let i = 0; i < 300 && version == null; i++) {
		await pause(100);
		try {
			version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
		} catch {}
	}
	if (version == null) throw Error(`Chromium did not open CDP port ${cdpPort}`);
	return { proc, profile, version };
}

async function openPage(url) {
	const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
	const page = targets.find((t) => t.type === 'page');
	const socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((ok, no) => {
		socket.addEventListener('open', ok);
		socket.addEventListener('error', no);
	});
	const cdp = new CDP(socket);
	await cdp.send('Runtime.enable');
	await cdp.send('Page.enable');
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
	await cdp.send('Page.navigate', { url });
	return cdp;
}

const logOf = (cdp) => cdp.eval('(window.vibeosSessionLog || []).join("\\n")');

async function smokeXsmp(base) {
	const cdp = await openPage(`${base}/xsmp.html`);
	try {
		await cdp.until('window.vibeosDone != null', 'the XSMP manager to exit', 90000);
	} catch (err) {
		fail(`xsmp: ${err.message}`);
	}
	const log = await logOf(cdp);
	await writeFile(join(out, 'xsmp-browser-log.txt'), `${log}\n`);
	await cdp.shot('xsmp-smoke.png');
	const lines = log.split('\n');
	const passes = lines.filter((l) => /: PASS /.test(l));
	const fails = lines.filter((l) => /\bFAIL\b/.test(l));
	passes.forEach((l) => pass(`xsmp: ${l.replace(/^.*?: PASS /, '')}`));
	fails.forEach((l) => fail(`xsmp: ${l}`));
	const status = await cdp.eval('window.vibeosDone && window.vibeosDone.status');
	const clientLines = lines.filter((l) => /^xsmp-client\[/.test(l));
	if (clientLines.some((l) => /SaveYourself 2 .*shutdown 1/.test(l)) && clientLines.some((l) => /Die after 2 saves/.test(l))) {
		pass('xsmp: client process received SaveYourself (shutdown) and Die over the wasm ICE transport');
	} else {
		fail(`xsmp: client lines ${JSON.stringify(clientLines)}`);
	}
	if (status === 0) pass('xsmp: manager process exit status 0');
	else fail(`xsmp: manager exit status ${status}`);
	if (cdp.errors.length) fail(`xsmp: page errors ${JSON.stringify(cdp.errors)}`);
	cdp.socket.close();
}

async function main() {
	if (!existsSync(join(www, 'proc-kernel.mjs'))) throw Error(`missing ${www}: run build-session-wasm.sh first`);
	const server = await serve();
	const base = `http://127.0.0.1:${server.address().port}`;
	const { proc, profile, version } = await launch();
	console.log(`INFO ${version.Browser} headless on CDP port ${cdpPort}, serving ${base}`);
	try {
		if (only.includes('xsmp')) await smokeXsmp(base);
		if (only.includes('session')) {
			const { smokeSession } = await import('./smoke-session-scenario.mjs');
			await smokeSession({ openPage, logOf, pass, fail, base, out, pause });
		}
	} catch (err) {
		fail(err.stack ?? String(err));
	}
	if (keep) {
		console.log(`INFO --keep: ${base} served, Chromium on ${cdpPort}; Ctrl-C to stop`);
		return;
	}
	proc.kill('SIGTERM');
	await new Promise((done) => proc.once('exit', done));
	rmSync(profile, { recursive: true, force: true });
	server.close();
	const summary = `${failed === 0 ? 'PASS' : 'FAIL'} ${results.length - failed} checks passed, ${failed} failed in ${version.Browser} (headless, CDP port ${cdpPort})`;
	console.log(summary);
	await writeFile(join(out, `browser-smoke-${only.join('-')}.txt`), `${results.join('\n')}\n${summary}\n`);
	process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
