// Chromium smoke for the wasm D-Bus session bus. Serves .parity/dbus-wasm/www
// with cross-origin isolation (pthreads need SharedArrayBuffer), starts its
// own headless Playwright Chromium on CDP port 9413 with a scratch profile,
// runs phase one of dbus-wasm-scenario.mjs, then navigates again (every wasm
// module and the JS router are gone) and runs phase two, which must find the
// xfconfd settings in IndexedDB through IDBFS. It never touches another
// browser instance.
//
// Usage: node wasm/xfce/dbus-wasm/smoke-dbus-browser.mjs [--keep]
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const work = resolve(here, '../../../.parity/dbus-wasm');
const www = join(work, 'www');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.DBUS_CDP_PORT ?? 9413);
const busMode = process.argv.includes('--wasm') ? 'wasm' : 'js';
const keep = process.argv.includes('--keep');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };

function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = join(www, path === '/' ? 'index.html' : path);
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
		this.console = [];
		socket.on('message', (data) => {
			const msg = JSON.parse(data);
			if (msg.method === 'Runtime.exceptionThrown') {
				this.errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
			}
			if (msg.method === 'Runtime.consoleAPICalled') {
				this.console.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
			}
			if (!msg.id || !this.pending.has(msg.id)) return;
			const { ok, fail } = this.pending.get(msg.id);
			this.pending.delete(msg.id);
			if (msg.error) fail(Error(JSON.stringify(msg.error)));
			else ok(msg.result);
		});
	}

	send(method, params = {}) {
		const id = ++this.id;
		return new Promise((ok, fail) => {
			this.pending.set(id, { ok, fail });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}

	async eval(expression) {
		const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
		if (res.exceptionDetails) throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		return res.result.value;
	}
}

async function runPhase(cdp, url, phase, printed) {
	await cdp.send('Page.navigate', { url: `${url}?phase=${phase}&bus=${busMode}` });
	const end = Date.now() + 180000;
	for (;;) {
		await pause(250);
		let state = null;
		try {
			state = await cdp.eval('({ done: window.dbusDone === true, results: window.dbusResults || [], isolated: self.crossOriginIsolated })');
		} catch {
			continue;
		}
		for (const line of state.results.slice(printed.count)) console.log(line);
		printed.count = state.results.length;
		if (state.done) return state;
		if (Date.now() > end) throw Error(`phase ${phase} timed out`);
	}
}

async function main() {
	if (!existsSync(join(www, 'xfconfd.wasm'))) throw Error('build first: bash wasm/xfce/dbus-wasm/build-dbus-wasm.sh');
	if (!existsSync(chrome)) throw Error(`Chromium not found at ${chrome}`);
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	const profile = join(work, `chrome-profile-${process.pid}`);
	rmSync(profile, { recursive: true, force: true });
	mkdirSync(profile, { recursive: true });
	const browser = spawn(
		chrome,
		['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'],
		{ stdio: 'ignore' },
	);
	let failed = 0;
	let passed = 0;
	try {
		let target;
		for (let i = 0; i < 100 && !target; i++) {
			try {
				const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
				target = list.find((e) => e.type === 'page');
			} catch {
				await pause(100);
			}
		}
		if (!target) throw Error('Chromium did not expose a page target');
		const socket = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
		await new Promise((ok, fail) => {
			socket.once('open', ok);
			socket.once('error', fail);
		});
		const cdp = new CDP(socket);
		await cdp.send('Runtime.enable');
		await cdp.send('Page.enable');
		const version = await cdp.send('Browser.getVersion');
		const started = Date.now();

		const logs = [];
		for (const phase of ['first', 'second']) {
			console.log(`INFO page load ?phase=${phase}`);
			const printed = { count: 0 };
			const state = await runPhase(cdp, url, phase, printed);
			if (!state.isolated) throw Error('page is not crossOriginIsolated');
			passed += state.results.filter((l) => l.startsWith('PASS ')).length;
			failed += state.results.filter((l) => l.startsWith('FAIL ')).length;
			logs.push(...(await cdp.eval('window.dbusLog || []')));
		}
		writeFileSync(join(work, 'browser-log.txt'), logs.join('\n') + '\n');
		const criticals = logs.filter((l) => /CRITICAL|WARNING \*\*/.test(l) && !/g_value_get_u?int: assertion/.test(l));
		if (cdp.errors.length || criticals.length) {
			failed++;
			console.log(`FAIL page errors ${JSON.stringify(cdp.errors)} unexpected GLib criticals/warnings ${JSON.stringify(criticals.slice(0, 5))}`);
		} else {
			passed++;
			console.log('PASS no uncaught page errors and no GLib criticals or warnings besides the two upstream uint16/int16 ones');
		}
		console.log(
			`${failed ? 'FAIL' : 'PASS'} ${passed} checks passed, ${failed} failed in ${((Date.now() - started) / 1000).toFixed(1)} s in ${version.product} (headless, CDP port ${cdpPort})`,
		);
		if (keep) {
			console.log(`serving ${url} (Ctrl+C to stop)`);
			await new Promise(() => {});
		}
		socket.close();
	} finally {
		browser.kill('SIGTERM');
		server.close();
		await pause(500);
		rmSync(profile, { recursive: true, force: true });
	}
	process.exit(failed ? 1 : 0);
}

main().catch((error) => {
	console.log(`FAIL ${error.stack ?? error}`);
	process.exit(1);
});
