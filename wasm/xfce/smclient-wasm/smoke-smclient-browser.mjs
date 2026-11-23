// Chromium smoke for XfceSMClient (libxfce4ui 4.21.9 on Broadway with the
// wasm32 libSM and libICE) against upstream xfce4-session.
//
// Serves .parity/smclient-wasm/www (build-smclient-wasm.sh) with
// cross-origin isolation, starts its own headless Playwright Chromium on
// CDP port 9417 (XFCE_SMCLIENT_CDP_PORT) with a scratch profile under /tmp
// that it deletes afterwards, and never touches another browser.
//
// 1. smclient.html starts broadwayd, the D-Bus bus and xfconfd on the page
//    and xfce4-session in a worker. Its minimal failsafe session starts
//    xfce-smclient-test (a GTK window) in another worker; the program
//    registers with xfce_sm_client_connect () over the wasm ICE transport.
// 2. The program asks xfce4-session for a checkpoint over D-Bus; the
//    session's SaveYourself (save both, no shutdown) reaches it as
//    XfceSMClient::save-state, and it writes its state file.
// 3. xfce4-session-logout asks for a logout; the smoke clicks Log Out in
//    xfce4-session's dialog. The SaveYourself (shutdown) reaches the program
//    as quit-requested (and save-state when the session is saved), Die as
//    quit; it leaves gtk_main () and exits 0, then xfce4-session exits 0.
//
// usage: node wasm/xfce/smclient-wasm/smoke-smclient-browser.mjs [--keep]
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const out = join(repo, '.parity/smclient-wasm');
const www = join(out, 'www');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.XFCE_SMCLIENT_CDP_PORT ?? 9417);
const keep = process.argv.includes('--keep');
// the Log Out button inside xfce4-session's logout dialog, relative to the
// dialog's Broadway surface (session-wasm/smoke-session-scenario.mjs clicks
// it at 65,92 because there the dialog is the only window, at 0,0)
const logoutButton = { x: Number(process.env.XFCE_SESSION_LOGOUT_X ?? 65), y: Number(process.env.XFCE_SESSION_LOGOUT_Y ?? 92) };
// warnings every GTK process of the session prints, documented in
// docs/XFCE_SESSION_WASM.md ("Known gaps"): g_module_open (NULL) fails in a
// static wasm program. getpwuid () is no longer noise: every process runs as
// xfce (uid 1000) and finds it in the /etc/passwd it loads
const knownNoise = [/GModule-.*CRITICAL.*g_module_(symbol|close): assertion 'module != NULL' failed/];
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

function info(line) {
	results.push(`INFO ${line}`);
	console.log(`INFO ${line}`);
}

function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = join(www, path === '/' ? 'smclient.html' : path);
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
	// Chromium's singleton socket path must fit in a sockaddr_un: keep the
	// profile and Chromium's TMPDIR under /tmp
	const profile = mkdtempSync('/tmp/vibeos-smclient-chrome-');
	const proc = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1100,760',
		'--enable-features=SharedArrayBuffer', 'about:blank',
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

async function scenario(cdp) {
	const lines = async () => cdp.eval('window.vibeosSessionLog || []');
	const find = async (re) => (await lines()).find((l) => re.test(l));
	const has = (re) => `(window.vibeosSessionLog || []).some((l) => ${re}.test(l))`;
	const step = async (re, label, timeout) => {
		try {
			await cdp.until(has(re), label, timeout);
			return await find(re);
		} catch (err) {
			fail(err.message);
			return null;
		}
	};
	const client = /^xfce-smclient-test\[\d+\]: smclient: /;

	if (await step(/xfconfd ready/, 'xfconfd', 60000)) pass('xfconfd serves the xfce4-session channel (smclient-session.xml over upstream defaults)');
	if (await step(/started xfce4-session as pid/, 'xfce4-session start', 30000)) pass('xfce4-session started in its own worker');
	const spawned = await step(/^kernel: spawn xfce-smclient-test pid \d+ \(parent \d+\)/, 'xfce4-session to start the client', 120000);
	if (spawned) pass(`xfce4-session started the session client: ${spawned.replace(/^kernel: /, '')}`);
	const connected = await step(/^xfce-smclient-test\[\d+\]: smclient: connected=1 client-id=\S+/, 'xfce_sm_client_connect ()', 120000);
	let clientId = null;
	if (connected) {
		clientId = connected.match(/client-id=(\S+)/)[1];
		pass(`XfceSMClient registered with xfce4-session over XSMP: ${connected.replace(client, '')}`);
	}
	const checkpoint = await step(/smclient: Checkpoint accepted/, 'the D-Bus checkpoint', 60000);
	if (checkpoint) pass(`org.xfce.Session.Manager.Checkpoint over the wasm D-Bus bus: ${checkpoint.replace(client, '')}`);
	const saved = await step(/smclient: save-state 1 state-file=\S+ written=1 verified=1/, 'save-state', 60000);
	if (saved) pass(`the checkpoint's SaveYourself reached the program as XfceSMClient::save-state: ${saved.replace(client, '')}`);
	await pause(1500);
	await cdp.shot('smclient-running.png');

	const before = await cdp.eval('Object.keys(surfaces)');
	await cdp.eval('window.vibeosSession.logout()');
	await pause(Number(process.env.XFCE_SESSION_DIALOG_WAIT ?? 8000));
	await cdp.shot('smclient-logout-dialog.png');
	// the dialog is the visible surface that appeared after the logout
	// request (broadway.js keeps every surface in its global surfaces); it
	// is a temporary (override-redirect) surface, like the session smoke's
	const dialog = await cdp.eval(`(() => {
		const before = new Set(${JSON.stringify(before)});
		const fresh = Object.values(surfaces).filter((s) => s.visible && !before.has(String(s.id)));
		fresh.sort((a, b) => b.width * b.height - a.width * a.height);
		return fresh.length ? { id: fresh[0].id, x: fresh[0].x, y: fresh[0].y, width: fresh[0].width, height: fresh[0].height } : null;
	})()`);
	if (dialog) pass(`xfce4-session's logout dialog is on the display: Broadway surface ${dialog.id} at ${dialog.x},${dialog.y} (${dialog.width}x${dialog.height})`);
	else {
		fail('no logout dialog surface appeared');
		info(`surfaces before ${JSON.stringify(before)}, now ${JSON.stringify(await cdp.eval('Object.values(surfaces).map((s) => [s.id, s.x, s.y, s.width, s.height, s.visible, s.isTemp])'))}, canvases ${JSON.stringify(await cdp.eval('[...document.querySelectorAll("canvas")].map((c) => [c.style.left, c.style.top, c.width, c.height, c.style.display])'))}`);
	}
	const at = { x: (dialog ? dialog.x : 0) + logoutButton.x, y: (dialog ? dialog.y : 0) + logoutButton.y };
	await cdp.click(at.x, at.y);
	const quit = await step(/smclient: quit after \d+ save-state signals, connected=0/, 'XfceSMClient::quit', 60000);
	if (quit) pass(`Die after Log Out reached the program as XfceSMClient::quit: ${quit.replace(client, '')}`);
	const requested = await find(/smclient: quit-requested/);
	const saves = quit ? Number(quit.match(/quit after (\d+)/)[1]) : 0;
	if (requested) pass(`the logout's SaveYourself (shutdown) reached the program as XfceSMClient::quit-requested before quit: ${requested.replace(client, '')}`);
	else fail('no XfceSMClient::quit-requested for the logout');
	info(saves > 1
		? `the logout saved the session: save-state ran again before quit (${saves} in all)`
		: 'the logout did not save the session (SaveYourself with SmSaveGlobal: XfceSMClient emits save-state only for local saves; the checkpoint above is the local save)');
	const exited = await step(/^kernel: xfce-smclient-test\[\d+\] exited with status 0/, 'the client to exit', 60000);
	if (exited) pass(`the program left gtk_main () and exited: ${exited.replace(/^kernel: /, '')}`);
	if (await step(/xfce4-session exited with wait status/, 'xfce4-session exit', 60000)) {
		const done = await cdp.eval('window.vibeosSession.done');
		if (done && done.status === 0) pass('xfce4-session exited with status 0 after the logout');
		else fail(`xfce4-session ended with ${JSON.stringify(done)}`);
	}
	await pause(1000);
	await cdp.shot('smclient-after-logout.png');

	// the files the processes handed to the kernel at their exit: the
	// program's state file and xfce4-session's XFSM_VERBOSE log
	const files = await cdp.eval(`(() => {
		const decode = (bytes) => new TextDecoder().decode(bytes);
		const out = {};
		window.vibeosSession.kernel.sharedFiles.forEach((bytes, file) => {
			if (/\\.state$|xfce4-session\\.verbose-log$/.test(file)) out[file] = decode(bytes);
		});
		return out;
	})()`);
	const stateFile = saved ? saved.match(/state-file=(\S+)/)[1] : null;
	if (stateFile && files[stateFile] && /^saves=\d+$/m.test(files[stateFile])) pass(`the state file survived the process: ${stateFile} = ${JSON.stringify(files[stateFile])}`);
	else fail(`state file ${stateFile} not handed to the kernel (${Object.keys(files).join(', ')})`);
	const verbose = files['/home/xfce/.xfce4-session.verbose-log'] ?? '';
	await writeFile(join(out, 'smclient-session-verbose-log.txt'), verbose);
	if (clientId && verbose.includes(clientId)) pass(`xfce4-session's own XFSM_VERBOSE log names the client id ${clientId}`);
	else fail(`xfce4-session's verbose log does not name the client id ${clientId}`);
}

async function main() {
	if (!existsSync(join(www, 'xfce-smclient-test.wasm'))) throw Error(`missing ${www}: run build-smclient-wasm.sh first`);
	const server = await serve();
	const base = `http://127.0.0.1:${server.address().port}`;
	const { proc, profile, version } = await launch();
	console.log(`INFO ${version.Browser} headless on CDP port ${cdpPort}, serving ${base}`);
	let cdp = null;
	try {
		cdp = await openPage(`${base}/smclient.html`);
		await scenario(cdp);
	} catch (err) {
		fail(err.stack ?? String(err));
	}
	if (cdp) {
		const log = await cdp.eval('(window.vibeosSessionLog || []).join("\\n")').catch(() => '');
		const gtk = await cdp.eval('(window.vibeosGtkLog || []).join("\\n")').catch(() => '');
		await writeFile(join(out, 'smclient-browser-log.txt'), `${log}\n`);
		await writeFile(join(out, 'smclient-display-log.txt'), `${gtk}\n`);
		log.split('\n').filter((l) => /\bFAIL\b/.test(l)).forEach((l) => fail(`page log: ${l}`));
		const warnings = log.split('\n').filter((l) => /^xfce-smclient-test\[\d+\]: .*(CRITICAL|WARNING)/.test(l));
		const known = warnings.filter((l) => knownNoise.some((re) => re.test(l)));
		warnings.filter((l) => !known.includes(l)).forEach((l) => fail(`client: ${l}`));
		if (known.length) info(`client: ${known.length} known GModule warnings of every GTK process here (docs/XFCE_SESSION_WASM.md, Known gaps)`);
		if (warnings.length === known.length) pass('the client printed no other GLib/GTK/libxfce4ui warning or critical');
		if (cdp.errors.length) fail(`page errors ${JSON.stringify(cdp.errors)}`);
		cdp.socket.close();
	}
	if (keep) {
		console.log(`INFO --keep: ${base} served, Chromium on ${cdpPort}; Ctrl-C to stop`);
		return;
	}
	proc.kill('SIGTERM');
	await new Promise((done) => proc.once('exit', done));
	rmSync(profile, { recursive: true, force: true });
	server.close();
	const summary = `${failed === 0 ? 'PASS' : 'FAIL'} ${results.filter((r) => r.startsWith('PASS')).length} checks passed, ${failed} failed in ${version.Browser} (headless, CDP port ${cdpPort})`;
	console.log(summary);
	await writeFile(join(out, 'browser-smoke-smclient.txt'), `${results.join('\n')}\n${summary}\n`);
	process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
