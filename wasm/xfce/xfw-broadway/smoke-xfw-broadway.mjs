// Chromium smoke for the libxfce4windowing Broadway backend (vibeOS).
// Serves .parity/xfw-broadway/www with cross-origin isolation, launches its
// own headless Playwright Chromium with its own profile and CDP port (9412
// unless XFW_CDP_PORT is set), clicks the tasklist built on the
// libxfce4windowing public API and checks both what libxfce4windowing
// reports and what the managed GTK windows report about themselves. It never
// touches another Chromium instance.
//
// usage: node wasm/xfce/xfw-broadway/smoke-xfw-broadway.mjs [--keep]
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createReadStream, existsSync, statSync} from 'node:fs';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir, tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import WebSocket from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const out = join(repo, '.parity/xfw-broadway');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.XFW_CDP_PORT ?? 9412);
const width = 1000;
const height = 700;
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.data': 'application/octet-stream'};
const results = [];
// the page console as CDP reports it, kept here so that it can still be
// shown when the page is blocked
const consoleLines = [];

// XfwWindowState bits (xfw-window.h)
const ACTIVE = 1 << 0, MINIMIZED = 1 << 1, MAXIMIZED = 1 << 2, SKIP_TASKLIST = 1 << 5;
const XFW_WINDOWING_BROADWAY = 3;

function pass(line) {
	results.push(line);
	console.log(`PASS ${line}`);
}

function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = join(www, path === '/' ? 'index.html' : path);
		if(!file.startsWith(www) || !existsSync(file) || !statSync(file).isFile()){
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
	return new Promise(done => server.listen(0, '127.0.0.1', () => done(server)));
}

class CDP {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.errors = [];
		socket.on('message', data => {
			const msg = JSON.parse(data);
			if(msg.method === 'Runtime.consoleAPICalled')consoleLines.push(msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
			if(msg.method === 'Runtime.exceptionThrown')this.errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
			if(!msg.id || !this.pending.has(msg.id))return;
			const {ok, fail} = this.pending.get(msg.id);
			this.pending.delete(msg.id);
			if(msg.error)fail(Error(JSON.stringify(msg.error)));
			else ok(msg.result);
		});
	}
	// a page whose main thread never returns to the event loop would leave
	// a CDP call pending forever, so every call has a deadline
	send(method, params = {}, timeout = 15000) {
		const id = ++this.id;
		return new Promise((ok, fail) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				fail(Error(`CDP ${method} got no reply in ${timeout} ms: the page main thread is blocked`));
			}, timeout);
			this.pending.set(id, {ok: v => {clearTimeout(timer); ok(v);}, fail: e => {clearTimeout(timer); fail(e);}});
			this.socket.send(JSON.stringify({id, method, params}));
		});
	}
	async eval(expression) {
		const res = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
		if(res.exceptionDetails)throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		return res.result.value;
	}
	async snapshot() {
		return JSON.parse(await this.eval('window.vibeosGtk ? window.vibeosGtk.UTF8ToString(window.vibeosGtk._vibeos_xfw_snapshot()) : "null"'));
	}
	async until(predicate, label, timeout = 20000) {
		const end = Date.now() + timeout;
		let last = null;
		while(Date.now() < end){
			last = await this.snapshot();
			if(last && predicate(last))return last;
			await pause(100);
		}
		const log = await this.eval('(window.vibeosGtkLog || []).slice(-30).join("\\n")');
		throw Error(`timeout waiting for ${label}\nsnapshot: ${JSON.stringify(last)}\nlog:\n${log}`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
	}
	async click([x, y]) {
		assert.ok(x >= 0 && y >= 0, `button not mapped (${x},${y})`);
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1});
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0});
	}
}

const win = (s, name) => s.windows.find(w => w.name === name);
const row = (s, name) => s.rows.find(r => r.name.replace(/^\* /, '') === name);
const gtk = (s, label) => s.gtk.find(g => g.label === label);

async function main() {
	assert.ok(existsSync(join(www, 'gtk-broadway.wasm')), 'build first: bash wasm/xfce/xfw-broadway/build-xfw-broadway.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	const profile = join(tmpdir(), `vibeos-xfw-chrome-${process.pid}`);
	const browser = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', `--window-size=${width},${height}`, 'about:blank',
	], {stdio: 'ignore'});
	let cdp;
	try {
		let target;
		for(let i = 0; i < 100 && !target; i++){
			try {
				const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
				target = list.find(e => e.type === 'page');
			} catch {
				await pause(100);
			}
		}
		assert.ok(target, 'Chromium did not expose a page target');
		const socket = new WebSocket(target.webSocketDebuggerUrl, {perMessageDeflate: false});
		await new Promise((ok, fail) => {socket.once('open', ok); socket.once('error', fail);});
		cdp = new CDP(socket);
		await cdp.send('Runtime.enable');
		await cdp.send('Page.enable');
		await cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
		const started = Date.now();
		await cdp.send('Page.navigate', {url});

		const end = Date.now() + 120000;
		while(Date.now() < end && !(await cdp.eval('(window.vibeosGtkLog || []).some(e => e.startsWith("vibeos-xfw: ready") || e.includes("FAIL"))')))await pause(200);
		const boot = await cdp.eval('(window.vibeosGtkLog || []).join("\\n")');
		assert.ok(/vibeos-xfw: ready/.test(boot) && !/FAIL/.test(boot), `startup failed:\n${boot}`);
		pass(`xfw_screen_get_default () opened its own broadwayd client connection in Chromium (${Date.now() - started} ms): ${boot.split('\n').find(l => l.includes('vibeos-xfw: ready'))}`);

		// 1. every toplevel of the GTK client, from the separate xfw manager connection alone
		// broadway.js reports the page size once it has connected
		let s = await cdp.until(s => s.rows.length === 3 && s.rows.every(r => r.activate[0] >= 0)
			&& s.monitors.length === 1 && s.monitors[0].width === width && s.windows.every(w => w.monitors === 1),
			'three tasklist rows and the page-sized monitor');
		assert.equal(s.windowing, XFW_WINDOWING_BROADWAY, 'xfw_windowing_get ()');
		for(const name of ['Alpha window', 'Beta window', 'Gamma window', 'xfw tasklist'])assert.ok(win(s, name), `xfw window ${name} in ${JSON.stringify(s.windows)}`);
		assert.ok(win(s, 'xfw tasklist').state & SKIP_TASKLIST, 'tasklist publishes skip-taskbar');
		assert.equal(win(s, 'xfw tasklist').type, 2, 'tasklist type hint DOCK reaches XfwWindowType');
		assert.deepEqual(s.rows.map(r => r.name.replace(/^\* /, '')).sort(), ['Alpha window', 'Beta window', 'Gamma window']);
		pass(`XFW_WINDOWING_BROADWAY: ${s.windows.length} windows listed (${s.windows.map(w => w.name).join(', ')}), stacking ${JSON.stringify(s.stacked)}, active "${s.active}"`);

		const alpha = win(s, 'Alpha window'), gamma = win(s, 'Gamma window');
		assert.deepEqual(alpha.class_ids, ['xfw-broadway-demo', 'Xfw-broadway-demo'], 'class ids from g_get_prgname/gdk_get_program_class');
		assert.equal(alpha.app_class, 'xfw-broadway-demo');
		assert.equal(gamma.app_instances, 1, 'one GDK client connection is one application instance');
		assert.equal(alpha.instance_windows, 4);
		pass(`XfwApplication "${alpha.app}" (class "${alpha.app_class}"; no desktop file, so the Wayland backend's capitalized-id fallback name) has ${alpha.app_windows} windows in ${alpha.app_instances} instance (pid ${alpha.instance_pid})`);
		assert.equal(alpha.icon_fallback, false, 'Alpha icon');
		pass(`window icon published by gtk_window_set_icon () reached XfwWindow (icon_is_fallback=false for Alpha)`);
		assert.equal(s.monitors.length, 1, JSON.stringify(s.monitors));
		assert.equal(s.monitors[0].connector, 'Broadway-0');
		assert.equal(s.monitors[0].width, width, JSON.stringify(s.monitors));
		assert.equal(s.monitors[0].height, height);
		assert.ok(s.monitors[0].gdk && s.monitors[0].primary);
		assert.deepEqual(s.seats, ['broadway']);
		assert.equal(s.workspaces, 1);
		assert.ok(s.windows.every(w => w.on_workspace && w.monitors === 1), `workspace and monitor of every window ${JSON.stringify(s.windows)}`);
		pass(`XfwMonitor ${s.monitors[0].connector} ${s.monitors[0].width}x${s.monitors[0].height} ("${s.monitors[0].description}", GdkMonitor found), XfwSeat "${s.seats[0]}", ${s.workspaces} dummy workspace holding every window`);
		await pause(300);
		await cdp.shot('01-tasklist.png');

		// 2. activate through the tasklist
		const before = s.counts.active_changed;
		await cdp.click(row(s, 'Beta window').activate);
		s = await cdp.until(s => s.active === 'Beta window' && s.stacked.at(-1) === 'Beta window', 'Beta active and on top');
		assert.ok(s.counts.active_changed > before);
		assert.ok(win(s, 'Beta window').state & ACTIVE);
		pass(`xfw_window_activate (): active-window-changed to "${s.active}", stacking now ${JSON.stringify(s.stacked)}`);

		// 3. minimize and restore
		await cdp.click(row(s, 'Alpha window').minimize);
		s = await cdp.until(s => (win(s, 'Alpha window').state & MINIMIZED) && gtk(s, 'Alpha').iconified, 'Alpha minimized');
		await pause(300);
		await cdp.shot('02-alpha-minimized.png');
		pass(`xfw_window_set_minimized (TRUE): GTK reports GDK_WINDOW_STATE_ICONIFIED, xfw state 0x${win(s, 'Alpha window').state.toString(16)}, capabilities 0x${win(s, 'Alpha window').caps.toString(16)}`);
		await cdp.click(row(s, 'Alpha window').activate);
		s = await cdp.until(s => !(win(s, 'Alpha window').state & MINIMIZED) && !gtk(s, 'Alpha').iconified && s.active === 'Alpha window', 'Alpha restored and active');
		pass('xfw_window_activate () on a minimized window: deiconified by its GDK client and focused by broadwayd');

		// 4. maximize and unmaximize
		await cdp.click(row(s, 'Gamma window').maximize);
		s = await cdp.until(s => (win(s, 'Gamma window').state & MAXIMIZED) && gtk(s, 'Gamma').maximized && win(s, 'Gamma window').w >= width - 2, 'Gamma maximized');
		await pause(300);
		await cdp.shot('03-gamma-maximized.png');
		pass(`xfw_window_set_maximized (TRUE): gtk_window_is_maximized, geometry ${win(s, 'Gamma window').w}x${win(s, 'Gamma window').h}`);
		await cdp.click(row(s, 'Gamma window').maximize);
		s = await cdp.until(s => !(win(s, 'Gamma window').state & MAXIMIZED) && !gtk(s, 'Gamma').maximized && win(s, 'Gamma window').w < width - 100, 'Gamma unmaximized');
		pass(`xfw_window_set_maximized (FALSE): restored to ${win(s, 'Gamma window').w}x${win(s, 'Gamma window').h}`);

		// 5. move and resize
		const geometryBefore = s.counts.geometry_changed;
		await cdp.click(row(s, 'Beta window').move);
		// XfwWindow geometry is the GDK toplevel, which includes the
		// client-side decoration shadow (as wnck reports CSD windows on X11);
		// gtk_window_get_position () reports the frame inside it, so the GTK
		// position is the requested one plus the shadow offset of an
		// untouched window (Gamma)
		const shadow = [gtk(s, 'Gamma').x - win(s, 'Gamma window').x, gtk(s, 'Gamma').y - win(s, 'Gamma window').y];
		s = await cdp.until(s => {
			const b = win(s, 'Beta window'), g = gtk(s, 'Beta');
			return b.x === 30 && b.y === 330 && b.w === 520 && b.h === 200 && g.x === 30 + shadow[0] && g.y === 330 + shadow[1];
		}, 'Beta moved');
		assert.ok(s.counts.geometry_changed > geometryBefore);
		pass(`xfw_window_set_geometry (30,330 520x200): GDK toplevel moved and resized, gtk_window_get_position () ${gtk(s, 'Beta').x},${gtk(s, 'Beta').y} (CSD shadow offset ${shadow}), geometry-changed emitted (${s.counts.geometry_changed} so far)`);

		// 6. a title change inside the application
		await cdp.click(s.buttons.rename);
		s = await cdp.until(s => win(s, 'Alpha renamed') && row(s, 'Alpha renamed'), 'Alpha renamed');
		pass(`gtk_window_set_title () in the client: XfwWindow::name-changed, tasklist row now "${row(s, 'Alpha renamed').name}"`);

		// 7. a window opened later
		const opened = s.counts.opened;
		await cdp.click(s.buttons.new);
		s = await cdp.until(s => win(s, 'Delta window') && row(s, 'Delta window') && row(s, 'Delta window').activate[0] >= 0, 'Delta opened');
		assert.ok(s.counts.opened > opened);
		pass(`XfwScreen::window-opened for a window created after the screen ("Delta window", ${s.windows.length} windows now)`);

		// 8. close through the tasklist
		const closed = s.counts.closed;
		await cdp.click(row(s, 'Beta window').close);
		s = await cdp.until(s => gtk(s, 'Beta').destroyed && !win(s, 'Beta window') && !row(s, 'Beta window'), 'Beta closed');
		assert.equal(gtk(s, 'Beta').delete_events, 1);
		assert.ok(s.counts.closed > closed);
		await pause(300);
		await cdp.shot('04-beta-closed.png');
		pass('xfw_window_close (): GTK delete-event, the window destroyed itself, XfwScreen::window-closed removed its row');

		// 9. show desktop and back
		await cdp.click(s.buttons.desktop);
		s = await cdp.until(s => s.show_desktop && s.rows.every(r => win(s, r.name.replace(/^\* /, '')).state & MINIMIZED), 'desktop shown');
		assert.ok(!(win(s, 'xfw tasklist').state & MINIMIZED), 'the dock stays');
		await pause(300);
		await cdp.shot('05-show-desktop.png');
		pass(`xfw_screen_set_show_desktop (TRUE): ${s.rows.length} windows minimized, the dock-type tasklist stays`);
		await cdp.click(s.buttons.desktop);
		s = await cdp.until(s => !s.show_desktop && s.rows.every(r => !(win(s, r.name.replace(/^\* /, '')).state & MINIMIZED)), 'desktop hidden');
		pass('xfw_screen_set_show_desktop (FALSE): every window restored');

		const log = await cdp.eval('(window.vibeosGtkLog || []).join("\\n")');
		await writeFile(join(out, 'browser-log.txt'), log);
		// gtkmodules.c probes g_module_open (NULL), which wasm32 has no
		// dlopen for; the same two GModule criticals appear in the plain
		// GTK Broadway demo (.parity/broadway-wasm/browser-log.txt)
		const known = /GModule-.*(g_module_symbol|g_module_close): assertion 'module != NULL' failed/;
		const failures = log.split('\n').filter(e => !known.test(e) && (e.includes('FAIL') || /CRITICAL|-WARNING|failed:/.test(e)));
		assert.deepEqual(failures, [], 'criticals, warnings or failed xfw actions');
		assert.equal(s.counts.action_errors, 0);
		assert.deepEqual(cdp.errors, [], 'uncaught page errors');
		pass('no GTK/GDK/GLib/libxfce4windowing criticals or warnings, no failed actions, no page errors');

		if(process.argv.includes('--keep')){
			console.log(`serving ${url} with CDP on ${cdpPort}; Ctrl+C to stop`);
			await new Promise(() => {});
		}
	} finally {
		if(!process.argv.includes('--keep')){
			cdp?.socket.close();
			browser.kill('SIGTERM');
			server.close();
			await pause(300);
			await rm(profile, {recursive: true, force: true});
		}
	}
}

main().then(() => {
	console.log(`PASS ${results.length} checks`);
	process.exit(0);
}, err => {
	console.error(`FAIL ${err.stack ?? err}`);
	if(consoleLines.length)console.error(`last page console lines:\n${consoleLines.slice(-40).join('\n')}`);
	process.exit(1);
});
