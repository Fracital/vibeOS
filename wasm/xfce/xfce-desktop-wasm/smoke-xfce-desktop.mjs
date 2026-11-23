// Chromium smoke for the vibeOS native desktop: upstream xfce4-session as
// the first process of the process kernel, upstream xfce4-panel as its
// session client, live in the browser. Serves .parity/xfce-native-desktop/www
// with cross-origin isolation, launches its own headless Playwright Chromium
// with a scratch profile on CDP port 9416 (XFCE_DESKTOP_CDP_PORT overrides
// it) and drives the desktop with real mouse input:
//
//  1. xfconfd serves the vibeOS session (FailsafeSessionName=vibeOS);
//  2. xfce4-session is pid 100 with no parent; it starts xfce4-panel and
//     the XSMP client as its children (kernel spawn events);
//  3. both panels of the default layout are mapped Broadway toplevels of
//     the panel's worker;
//  4. the panel registered with xfce4-session over D-Bus (RegisterClient2;
//     libxfce4session-client picks D-Bus on Broadway) and the XSMP client
//     over XSMP, both in xfce4-session's own XFSM_VERBOSE log;
//  5. the user database: no kiosk warning (getpwuid (), getgroups () and
//     getgrgid () answer from /etc/passwd and /etc/group);
//  6. the Action Buttons menu of the panel ("vibeOS User") opens; Log Out...
//     asks xfce4-session over D-Bus, which shows its logout dialog;
//  7. Log Out in that dialog: the XSMP client gets SaveYourself (shutdown)
//     and Die, the panel is told to quit over D-Bus and exits, and
//     xfce4-session exits with status 0.
//
// What is checked comes from broadwayd's toplevel registry, the kernel's
// event list and the processes' own logs; screenshots go to
// .parity/xfce-native-desktop/screenshots. It never touches another browser.
//
// usage: node wasm/xfce/xfce-desktop-wasm/smoke-xfce-desktop.mjs [--keep]
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const out = join(repo, '.parity/xfce-native-desktop');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.XFCE_DESKTOP_CDP_PORT ?? 9416);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const pause = (ms)=>new Promise((done)=>setTimeout(done, ms));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.data': 'application/octet-stream', '.xml': 'text/xml' };
// GDK_WINDOW_TYPE_HINT_DOCK
const DOCK = 6;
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
	const server = createServer((req, res)=>{
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = join(www, path === '/' ? 'desktop.html' : path);
		if(!file.startsWith(www) || !existsSync(file) || !statSync(file).isFile()) {
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, {
			'Content-Type': types[extname(file)] ?? 'application/octet-stream',
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'require-corp',
			'Cache-Control': 'no-store'
		});
		createReadStream(file).pipe(res);
	});
	return new Promise((done)=>server.listen(0, '127.0.0.1', ()=>done(server)));
}

class CDP {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.errors = [];
		socket.addEventListener('message', (event)=>{
			const msg = JSON.parse(event.data);
			if(msg.method === 'Runtime.exceptionThrown')this.errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
			if(!msg.id || !this.pending.has(msg.id))return;
			const { ok, no } = this.pending.get(msg.id);
			this.pending.delete(msg.id);
			if(msg.error)no(Error(JSON.stringify(msg.error)));
			else ok(msg.result);
		});
	}
	send(method, params = {}) {
		const id = ++this.id;
		return new Promise((ok, no)=>{
			this.pending.set(id, { ok, no });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}
	async eval(expression) {
		const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
		if(res.exceptionDetails)throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		return res.result.value;
	}
	// polls READ until ACCEPT takes its value; a timeout names LABEL and
	// the last value read
	async until(label, read, accept, timeout = 60000) {
		const end = Date.now() + timeout;
		let last;
		while(Date.now() < end) {
			last = await read();
			const got = accept(last);
			if(got)return got;
			await pause(150);
		}
		throw Error(`timeout waiting for ${label}; last: ${JSON.stringify(last)?.slice(0, 600)}`);
	}
	async shot(name) {
		const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
	}
	async click(x, y) {
		await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
		await pause(80);
		await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
		await pause(80);
		await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 });
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
	}
	// every toplevel broadwayd knows about
	async toplevels() {
		return JSON.parse(await this.eval('window.vibeosDaemon ? window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()) : "[]"'));
	}
	log() {
		return this.eval('(window.vibeosDesktopLog || []).join("\\n")');
	}
	// the display's log: broadway-split.js's stream lines and every process
	displayLog() {
		return this.eval('(window.vibeosGtkLog || []).join("\\n")');
	}
	events() {
		return this.eval('window.vibeosDesktop ? window.vibeosDesktop.kernel.events : []');
	}
	// xfce4-session's XFSM_VERBOSE log, collected from the running session
	// (or as it handed its home directory over at its exit)
	async verbose() {
		await this.eval('window.vibeosDesktop.pid && window.vibeosDesktop.kernel.collect(window.vibeosDesktop.pid)');
		await pause(500);
		return this.eval(`(() => {
			const bytes = window.vibeosDesktop.kernel.sharedFiles.get('/home/xfce/.xfce4-session.verbose-log');
			return bytes ? new TextDecoder().decode(bytes) : '';
		})()`);
	}
}

async function launch() {
	const profile = mkdtempSync('/tmp/xfce-desktop-chrome-');
	const proc = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', '--disable-gpu', `--window-size=${width},${height}`,
		'--enable-features=SharedArrayBuffer', 'about:blank'
	], { stdio: 'ignore', env: { ...process.env, TMPDIR: '/tmp' } });
	let version = null;
	for(let i = 0; i < 300 && version == null; i++) {
		await pause(100);
		try {
			version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
		} catch {}
	}
	if(version == null)throw Error(`Chromium did not open CDP port ${cdpPort}`);
	return { proc, profile, version };
}

async function openPage(url) {
	const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
	const page = targets.find((t)=>t.type === 'page');
	const socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((ok, no)=>{
		socket.addEventListener('open', ok);
		socket.addEventListener('error', no);
	});
	const cdp = new CDP(socket);
	await cdp.send('Runtime.enable');
	await cdp.send('Page.enable');
	await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
	await cdp.send('Page.navigate', { url });
	return cdp;
}

// one check: a thrown error is that check's FAIL line, and the smoke goes on
async function check(label, body) {
	try {
		const line = await body();
		if(line)pass(line);
		return true;
	} catch (err) {
		fail(`${label}: ${err.message}`);
		return false;
	}
}

async function scenario(cdp) {
	const spawned = (events, name, ppid)=>events.find((e)=>e.kind === 'spawn' && e.name === name && (ppid == null || e.ppid === ppid));
	const exitOf = (events, pid)=>events.find((e)=>e.kind === 'exit' && e.pid === pid);
	let session = null;
	let panel = null;
	let client = null;

	await check('xfconfd', async ()=>{
		const line = await cdp.until('xfconfd', ()=>cdp.log(), (log)=>log.split('\n').find((l)=>/desktop-page: xfconfd ready/.test(l)));
		return `xfconfd serves the vibeOS session: ${line.replace(/^desktop-page: xfconfd ready: /, '')}`;
	});

	await check('process tree', async ()=>{
		const events = await cdp.until('xfce4-session to start xfce4-panel and the XSMP client', ()=>cdp.events(), (ev)=>{
			const s = spawned(ev, 'xfce4-session', 0);
			return s && spawned(ev, 'xfce4-panel', s.pid) && spawned(ev, 'xsmp-client', s.pid) ? ev : null;
		}, 90000);
		session = spawned(events, 'xfce4-session', 0);
		panel = spawned(events, 'xfce4-panel', session.pid);
		client = spawned(events, 'xsmp-client', session.pid);
		const iceauth = spawned(events, 'iceauth', session.pid);
		return `xfce4-session is pid ${session.pid} (parent ${session.ppid}, the first process); it started ${iceauth ? `iceauth (pid ${iceauth.pid}), ` : ''}xfce4-panel (pid ${panel.pid}, argv ${JSON.stringify(panel.argv)}) and the XSMP client (pid ${client.pid}) as its children`;
	});

	let panels = null;
	await check('panel renders', async ()=>{
		const started = Date.now();
		panels = await cdp.until('both panels mapped', ()=>cdp.toplevels(), (list)=>{
			// GTK may map a panel at (100,100) before xfce4-panel moves it into
			// place: wait for panel-1 at the top edge and panel-2 at the bottom
			const docks = list.filter((t)=>t.type_hint === DOCK && t.visible && t.title === 'xfce4-panel' && t.width > 0).sort((a, b)=>a.y - b.y);
			return docks.length >= 2 && docks[0].x === 0 && docks[0].y === 0 && docks[0].width === width &&
				docks[1].y + docks[1].height === height && docks[1].width > 100 ? docks : null;
		}, 90000);
		const log = await cdp.displayLog();
		const name = `xfce4-panel[${panel.pid}]`;
		if(!new RegExp(`client ${name.replace(/[[\]]/g, '\\$&')} stream \\d+ connected`).test(log))throw Error(`${name} has no Broadway stream`);
		await pause(1500);
		await cdp.shot('01-desktop.png');
		const [top, bottom] = panels;
		return `the session's xfce4-panel renders (${Date.now() - started} ms): panel-1 ${top.width}x${top.height} at (${top.x},${top.y}) and panel-2 ${bottom.width}x${bottom.height} at (${bottom.x},${bottom.y}) are DOCK toplevels of Broadway client ${top.client}`;
	});

	await check('registration', async ()=>{
		await cdp.until('the XSMP client to register', ()=>cdp.log(), (log)=>/xsmp-client\[\d+\]: client: SaveYourself 1 /.test(log), 60000);
		const verbose = await cdp.until('the panel to register over D-Bus', ()=>cdp.verbose(), (v)=>/dbus_client_id found/.test(v) && v, 60000);
		const exported = verbose.split('\n').filter((l)=>/exported on \/org\/xfce\/SessionClients\//.test(l)).map((l)=>l.replace(/^.*exported on /, ''));
		if(exported.length < 2)throw Error(`expected two exported session clients, got ${JSON.stringify(exported)}`);
		return `both clients are registered with xfce4-session: xfce4-panel over D-Bus (RegisterClient2, "dbus_client_id found" in xfce4-session's verbose log) and the XSMP client over XSMP (it answered the initial SaveYourself); session clients ${exported.join(', ')}`;
	});

	await check('user database', async ()=>{
		const log = await cdp.log();
		const kiosk = log.split('\n').filter((l)=>/kiosk protected features|Unable to determine/.test(l));
		if(kiosk.length)throw Error(kiosk.join(' | '));
		return 'no process reports an unknown user or group: getpwuid (), getgroups () and getgrgid () answer from /etc/passwd (xfce:x:1000:1000:vibeOS User) and /etc/group, so libxfce4util\'s kiosk is active';
	});

	let menu = null;
	await check('actions menu', async ()=>{
		const top = panels[0];
		// the Action Buttons plugin is the last item of panel-1 ("vibeOS User");
		// it packs its button once org.xfce.SessionManager answered
		await cdp.until('the Action Buttons plugin to ask xfce4-session', ()=>cdp.verbose(), (v)=>/xfsm_manager_dbus_can_hybrid_sleep/.test(v), 30000);
		await pause(1000);
		await cdp.click(top.x + top.width - 35, top.y + Math.floor(top.height / 2));
		// the menu opens below the button, at the right edge of the screen
		menu = await cdp.until('the Action Buttons menu', ()=>cdp.toplevels(), (list)=>list.find((t)=>t.visible && t.temp && t.transient_for === top.id && t.width > 50 && t.height > 50 && t.x > top.width / 2), 15000);
		await pause(800);
		await cdp.shot('02-actions-menu.png');
		return `the panel's Action Buttons menu opens: ${menu.width}x${menu.height} at (${menu.x},${menu.y}), transient for panel-1`;
	});

	let dialog = null;
	await check('logout dialog', async ()=>{
		if(menu == null)throw Error('no menu');
		const before = (await cdp.toplevels()).map((t)=>t.id);
		// Log Out... is the last item of the menu
		await cdp.move(menu.x + 50, menu.y + menu.height - 30);
		await pause(200);
		await cdp.click(menu.x + 50, menu.y + menu.height - 18);
		// GTK maps the dialog first and then centers it on the monitor, and
		// focus follows: click only once the dialog is mapped and focused and
		// its geometry has been the same for a second of polls
		let last = null;
		let since = 0;
		dialog = await cdp.until('xfce4-session\'s logout dialog, mapped, focused and in place', ()=>cdp.toplevels(), (list)=>{
			const d = list.find((t)=>t.visible && !before.includes(t.id) && t.width > 200 && t.height > 100);
			const key = d && `${d.x},${d.y},${d.width},${d.height},${d.focused}`;
			if(key !== last) {
				last = key;
				since = Date.now();
				return null;
			}
			return d && d.focused && Date.now() - since >= 1000 ? d : null;
		}, 60000);
		await pause(500);
		await cdp.shot('03-logout-dialog.png');
		const log = await cdp.displayLog();
		const clients = [...log.matchAll(/client (xfce4-session\[\d+\]) stream \d+ connected to broadwayd as client (\d+)/g)].map((m)=>Number(m[2]));
		if(!clients.includes(dialog.client))throw Error(`dialog belongs to Broadway client ${dialog.client}, xfce4-session has ${JSON.stringify(clients)}`);
		return `Log Out... in the panel asks xfce4-session over D-Bus; xfce4-session shows its logout dialog (${dialog.width}x${dialog.height} at (${dialog.x},${dialog.y}), Broadway client ${dialog.client} of xfce4-session)`;
	});

	await check('logout', async ()=>{
		if(dialog == null)throw Error('no dialog');
		// the dialog's Log Out button (the session smoke's offset, measured
		// on the dialog's screenshot)
		const x = dialog.x + Number(process.env.XFCE_DESKTOP_LOGOUT_X ?? 65);
		const y = dialog.y + Number(process.env.XFCE_DESKTOP_LOGOUT_Y ?? 92);
		await cdp.click(x, y);
		await cdp.until(`SaveYourself (shutdown) and Die for the XSMP client after a click at (${x},${y})`, ()=>cdp.log(), (log)=>/xsmp-client\[\d+\]: client: SaveYourself 2 .*shutdown 1/.test(log) && /xsmp-client\[\d+\]: client: Die after 2 saves/.test(log), 60000).catch(async (err)=>{
			await cdp.shot('03b-logout-click.png');
			throw err;
		});
		const events = await cdp.until('xfce4-session to exit', ()=>cdp.events(), (ev)=>exitOf(ev, session.pid) ? ev : null, 60000);
		const done = await cdp.until('the page to see the exit', ()=>cdp.eval('window.vibeosDesktop.done'), (d)=>d, 10000);
		const panelExit = exitOf(events, panel.pid);
		const clientExit = exitOf(events, client.pid);
		const sessionExit = exitOf(events, session.pid);
		if(panelExit == null)throw Error(`xfce4-panel (pid ${panel.pid}) did not exit`);
		if(clientExit == null)throw Error(`the XSMP client (pid ${client.pid}) did not exit`);
		if(panelExit.code !== 0 || panelExit.signal)throw Error(`xfce4-panel ended with ${JSON.stringify(panelExit)}`);
		if(done.status !== 0)throw Error(`xfce4-session ended with ${JSON.stringify(done)}`);
		// the panel's side of the logout, in xfce4-session's own log: it
		// answered QueryEndSession and EndSession over D-Bus and was then
		// sent Stop
		// the log as xfce4-session handed it over at its exit
		const responsesIn = (v)=>(v.match(/xfsm_client_dbus_end_session_response\(\): got response for client/g) || []).length;
		const verbose = await cdp.until('the panel\'s EndSession responses and its Stop in xfce4-session\'s log', ()=>cdp.verbose(),
			(v)=>responsesIn(v) >= 2 && /xfsm_client_terminate\(\): emitting stop signal/.test(v) ? v : null, 10000)
			.catch(async ()=>{
				const v = await cdp.verbose();
				throw Error(`xfce4-session's log lacks the panel's EndSession responses (${responsesIn(v)}) or its Stop`);
			});
		const responses = responsesIn(verbose);
		await pause(1000);
		const left = (await cdp.toplevels()).filter((t)=>t.visible);
		await cdp.shot('04-after-logout.png');
		if(left.length)throw Error(`toplevels still mapped after the logout: ${JSON.stringify(left)}`);
		return `Log Out in the dialog ends the session: the XSMP client got SaveYourself (shutdown) and Die and exited (code ${clientExit.code}), xfce4-panel answered QueryEndSession and EndSession over D-Bus, got Stop and exited with code ${panelExit.code}, xfce4-session exited with status ${done.status} (kernel exit code ${sessionExit.code}) and no toplevel is left on the display`;
	});
}

async function main() {
	if(!existsSync(join(www, 'desktop.html')))throw Error(`missing ${www}: run build-xfce-desktop-wasm.sh first`);
	await mkdir(shots, { recursive: true });
	const server = await serve();
	const base = `http://127.0.0.1:${server.address().port}`;
	const { proc, profile, version } = await launch();
	console.log(`INFO ${version.Browser} headless on CDP port ${cdpPort}, serving ${base}`);
	let cdp = null;
	try {
		cdp = await openPage(`${base}/desktop.html`);
		await scenario(cdp);
	} catch (err) {
		fail(err.stack ?? String(err));
	}
	if(cdp) {
		try {
			const log = await cdp.log();
			await writeFile(join(out, 'desktop-log.txt'), `${log}\n`);
			await writeFile(join(out, 'desktop-display-log.txt'), `${await cdp.eval('(window.vibeosGtkLog || []).join("\\n")')}\n`);
			await writeFile(join(out, 'desktop-verbose-log.txt'), await cdp.verbose());
			await writeFile(join(out, 'desktop-events.json'), `${JSON.stringify(await cdp.events(), null, 1)}\n`);
			log.split('\n').filter((l)=>/\bFAIL\b/.test(l)).forEach((l)=>fail(`page: ${l}`));
			if(cdp.errors.length)fail(`page errors ${JSON.stringify(cdp.errors)}`);
		} catch (err) {
			fail(`collecting logs: ${err.message}`);
		}
	}
	if(keep) {
		console.log(`INFO --keep: ${base} served, Chromium on ${cdpPort}; Ctrl-C to stop`);
		return;
	}
	if(cdp)cdp.socket.close();
	proc.kill('SIGTERM');
	await new Promise((done)=>proc.once('exit', done));
	rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
	server.close();
	const summary = `${failed === 0 ? 'PASS' : 'FAIL'} ${results.length - failed} checks passed, ${failed} failed in ${version.Browser} (headless, CDP port ${cdpPort})`;
	console.log(summary);
	await writeFile(join(out, 'desktop-smoke.txt'), `${results.join('\n')}\n${summary}\n`);
	process.exit(failed === 0 ? 0 : 1);
}

main().catch((err)=>{
	console.error(err);
	process.exit(1);
});
