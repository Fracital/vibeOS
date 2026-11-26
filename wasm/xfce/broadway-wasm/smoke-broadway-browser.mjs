// Chromium smoke for upstream GTK 3 + broadwayd on wasm32 (vibeOS host).
// Serves .parity/broadway-wasm/www with cross-origin isolation, launches its
// own headless Chromium, and drives real input through CDP. It never touches
// another Chromium instance.
//
// Phase 1 (index.html): one module, GTK client and broadwayd on the browser
// main thread, gtk_main () suspending through Asyncify.
// Phase 2 (split.html): broadwayd in its own module on the page and two GTK
// client modules in two workers, one display.
//
// usage: node wasm/xfce/broadway-wasm/smoke-broadway-browser.mjs [--keep] [--only=single|split]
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
const www = join(repo, '.parity/broadway-wasm/www');
const shots = join(repo, '.parity/broadway-wasm/screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.BROADWAY_CDP_PORT ?? 9411);
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.data': 'application/octet-stream'};
const results = [];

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
			if(msg.method === 'Runtime.exceptionThrown')this.errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
			if(!msg.id || !this.pending.has(msg.id))return;
			const {ok, fail} = this.pending.get(msg.id);
			this.pending.delete(msg.id);
			if(msg.error)fail(Error(JSON.stringify(msg.error)));
			else ok(msg.result);
		});
	}
	send(method, params = {}) {
		const id = ++this.id;
		return new Promise((ok, fail) => {
			this.pending.set(id, {ok, fail});
			this.socket.send(JSON.stringify({id, method, params}));
		});
	}
	async eval(expression) {
		const res = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
		if(res.exceptionDetails)throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		return res.result.value;
	}
	async until(expression, label, timeout = 60000) {
		const end = Date.now() + timeout;
		while(Date.now() < end){
			const value = await this.eval(expression);
			if(value)return value;
			await pause(100);
		}
		const log = await this.eval('(window.vibeosGtkLog || []).filter(e => !/: tick /.test(e)).slice(-40).join("\\n")');
		throw Error(`timeout waiting for ${label}\n${log}`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
	}
	async mouse(type, x, y, button = 'left', clickCount = 1) {
		await this.send('Input.dispatchMouseEvent', {type, x, y, button, clickCount, buttons: type === 'mouseReleased' ? 0 : 1});
	}
	async click(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
		await this.mouse('mousePressed', x, y);
		await this.mouse('mouseReleased', x, y);
	}
	async type(text) {
		for(const ch of text){
			const code = ch >= 'a' && ch <= 'z' ? `Key${ch.toUpperCase()}` : '';
			await this.send('Input.dispatchKeyEvent', {type: 'keyDown', key: ch, text: ch, code, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0)});
			await this.send('Input.dispatchKeyEvent', {type: 'keyUp', key: ch, code, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0)});
		}
	}
}

const logOf = cdp => cdp.eval('(window.vibeosGtkLog || []).join("\\n")');

// renderer CPU time (page, its workers and their pthreads) from the browser
// target, per process id so a renderer that exits mid-window does not count
async function rendererCpu(browserCdp) {
	const {processInfo} = await browserCdp.send('SystemInfo.getProcessInfo');
	return new Map(processInfo.filter(e => e.type === 'renderer').map(e => [e.id, e.cpuTime]));
}

function cpuDelta(before, after) {
	let used = 0;
	after.forEach((v, k) => {
		if(before.has(k))used += v - before.get(k);
	});
	return used;
}

// V8 recompiles hot wasm functions with TurboFan in background threads
// (dynamic tier-up). That happens in bursts of about a second for a while
// after load, also while the page is idle, and is not main loop work
// (Chromium with --js-flags=--no-wasm-tier-up shows no bursts). So a window
// is measured up to three times and the quietest one counts: a spinning
// main loop could not produce a single quiet 3 s window.
async function idleCpu(browserCdp, ms, poll = async () => 0) {
	let best = null;
	for(let attempt = 1; attempt <= 3; attempt++){
		const calls = await poll();
		const before = await rendererCpu(browserCdp);
		const t0 = Date.now();
		await pause(ms);
		const used = cpuDelta(before, await rendererCpu(browserCdp));
		const sample = {percent: 100 * used * 1000 / (Date.now() - t0), used, attempt, calls: await poll() - calls};
		if(best == null || sample.percent < best.percent)best = sample;
		if(best.percent < 5)break;
	}
	return best;
}

// "<prefix>tick N at T ms" lines printed by the demo's g_timeout_add_seconds ()
function ticks(log, prefix) {
	return log.split('\n').map(e => e.match(new RegExp(`^${prefix.replace(/[[\]]/g, '\\$&')}tick (\\d+) at (\\d+) ms$`))).filter(Boolean).map(e => ({n: Number(e[1]), at: Number(e[2])}));
}

function checkTicks(list, label) {
	assert.ok(list.length >= 3, `${label}: only ${list.length} GLib timeout ticks`);
	const gaps = list.slice(1).map((e, i) => e.at - list[i].at);
	const recent = gaps.slice(-3);
	assert.ok(recent.every(e => e >= 900 && e <= 1100), `${label}: tick intervals ${gaps.join(',')} ms`);
	list.forEach((e, i) => assert.equal(e.n, i + 1, `${label}: tick numbering`));
	return recent;
}

const gtkState = `(() => {
	const g = window.vibeosGtk;
	if(!g)return null;
	return {
		clicks: g._vibeos_gtk_clicks(),
		keys: g._vibeos_gtk_key_presses(),
		configures: g._vibeos_gtk_configures(),
		width: g._vibeos_gtk_width(),
		height: g._vibeos_gtk_height(),
		focus: g._vibeos_gtk_focus_ins(),
		destroyed: g._vibeos_gtk_destroyed(),
		entry: g.UTF8ToString(g._vibeos_gtk_entry_text()),
	};
})()`;

// broadway.js gives each GDK surface its own absolutely positioned canvas
const surfaces = `[...document.querySelectorAll('canvas')].filter(e => e.offsetParent !== null || e.style.display !== 'none').map(e => {
	const r = e.getBoundingClientRect();
	return {x: r.x, y: r.y, w: r.width, h: r.height, visible: getComputedStyle(e).display !== 'none'};
})`;

const only = process.argv.find(e => e.startsWith('--only='))?.slice(7);

async function connect(wsUrl) {
	const socket = new WebSocket(wsUrl, {perMessageDeflate: false});
	await new Promise((ok, fail) => {socket.once('open', ok); socket.once('error', fail);});
	return new CDP(socket);
}

async function openPage(cdp, url) {
	await cdp.send('Emulation.setDeviceMetricsOverride', {width: 900, height: 600, deviceScaleFactor: 1, mobile: false});
	await cdp.send('Page.navigate', {url});
}

async function checkClean(cdp, file) {
	const log = await logOf(cdp);
	await writeFile(join(repo, '.parity/broadway-wasm', file), log);
	const failures = log.split('\n').filter(e => e.includes('FAIL') || e.includes('thread pool is exhausted') || /Gtk-CRITICAL|Gdk-CRITICAL|GLib-CRITICAL|GLib-GObject-CRITICAL/.test(e));
	assert.deepEqual(failures, [], 'GTK/GDK/GLib criticals or host failures');
	assert.deepEqual(cdp.errors, [], 'uncaught page errors');
}

async function single(cdp, browserCdp, url) {
	const started = Date.now();
	await openPage(cdp, url + (process.env.BROADWAY_QUERY ?? ''));

	await cdp.until('crossOriginIsolated && (window.vibeosGtkLog || []).some(e => e.startsWith("vibeos-gtk: ready"))', 'gtk_init and window', 120000);
	pass(`gtk_init_check opened GdkDisplay ":wasm" in Chromium (${Date.now() - started} ms)`);
	await cdp.until('(window.vibeosGtkLog || []).includes("vibeos-host: websocket handshake accepted by broadwayd")', 'broadwayd handshake');
	pass('upstream broadway.js completed a real RFC 6455 handshake with upstream broadwayd');

	const drawn = await cdp.until(`(() => { const s = ${surfaces}; return s.some(e => e.visible && e.w >= 200 && e.h >= 100) ? s : null; })()`, 'GTK surface canvas');
	pass(`GTK toplevel rendered as browser surface ${JSON.stringify(drawn.filter(e => e.w >= 200))}`);
	await pause(500);
	await cdp.shot('01-initial.png');

	// pixels must contain GTK theme content, not an empty canvas
	const painted = await cdp.eval(`(() => {
		const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
		const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
		const colors = new Set();
		for(let i = 0; i < d.length; i += 4 * 7)colors.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
		return colors.size;
	})()`);
	if(painted <= 20)console.log(await logOf(cdp));
	assert.ok(painted > 20, `surface has only ${painted} colors`);
	pass(`surface contains ${painted} distinct sampled colors from GTK rendering`);

	const before = await cdp.eval(gtkState);
	assert.ok(before.configures > 0 && before.width > 0, 'no configure event');
	pass(`configure-event delivered ${before.width}x${before.height}`);

	// the page no longer drives GLib: gtk_main () sleeps in the poll function
	const polls = '({calls: window.vibeosGtk._broadway_wasm_poll_calls(), sleeps: window.vibeosGtk._broadway_wasm_poll_sleeps(), jsSleeps: window.vibeosGtkHost.sleeps})';
	const cpu = await idleCpu(browserCdp, 3000, () => cdp.eval(`${polls}.calls`));
	assert.ok(cpu.percent < 5, `idle renderer CPU ${cpu.percent.toFixed(2)}%, ${cpu.calls} poll calls`);
	assert.ok(cpu.calls < 60, `${cpu.calls} GLib poll calls in 3 s of idle`);
	pass(`idle: renderer CPU ${cpu.percent.toFixed(2)}% over 3 s (${(cpu.used * 1000).toFixed(0)} ms, window ${cpu.attempt}), ${cpu.calls} gtk_main poll calls`);

	const gaps = checkTicks(ticks(await logOf(cdp), 'vibeos-gtk: '), 'single module');
	pass(`GLib g_timeout_add_seconds (1) fired on schedule inside gtk_main (): last intervals ${gaps.join(', ')} ms`);

	// window content sits inside the client-side shadow; the CSD frame is
	// at (40,40) as requested by gtk_window_move ()
	await cdp.click(220, 131);
	await cdp.type('vibe');
	await pause(500);
	const typed = await cdp.until(`(() => { const s = ${gtkState}; return s.entry === 'vibe' ? s : null; })()`, 'typed text in GtkEntry');
	assert.ok(typed.keys >= 4, 'key-press-event count');
	pass(`keyboard: GtkEntry text "${typed.entry}" from ${typed.keys} GDK key presses, focus-in ${typed.focus}`);

	await cdp.click(220, 172);
	await cdp.click(220, 172);
	await cdp.until(`${gtkState}.clicks === 2`, 'two button clicks');
	await pause(300);
	await cdp.shot('02-input.png');
	pass('pointer: GtkButton clicked 2 times through browser mouse events');

	await cdp.click(348, 57);
	const maxed = await cdp.until(`(() => { const s = ${gtkState}; return s.width >= 880 ? s : null; })()`, 'maximize via CSD button');
	await pause(300);
	await cdp.shot('03-maximized.png');
	pass(`CSD maximize button resized the toplevel to ${maxed.width}x${maxed.height}`);

	await cdp.send('Emulation.setDeviceMetricsOverride', {width: 700, height: 480, deviceScaleFactor: 1, mobile: false});
	const shrunk = await cdp.until(`(() => { const s = ${gtkState}; return s.width > 0 && s.width <= 700 ? s : null; })()`, 'browser viewport resize');
	await pause(300);
	await cdp.shot('04-viewport-700.png');
	pass(`browser viewport resize reached GTK: maximized window now ${shrunk.width}x${shrunk.height}`);

	await cdp.click(shrunk.width - 19, 17);
	await cdp.until(`${gtkState}.destroyed === 1`, 'close via CSD close button');
	// broadwayd sends BROADWAY_OP_DESTROY_SURFACE; no large surface may stay visible
	await cdp.until(`!(${surfaces}).some(e => e.visible && e.w >= 200)`, 'surface removed from page', 10000);
	await pause(300);
	await cdp.shot('05-closed.png');
	pass('CSD close button: delete-event destroyed the GtkWindow and broadwayd removed its browser surface');

	// gtk_main_quit () from the destroy handler: gtk_main () returns, main () ends
	await cdp.until('(window.vibeosGtkLog || []).includes("vibeos-gtk: gtk_main returned")', 'gtk_main () return', 10000);
	const q0 = await cdp.eval(polls);
	await pause(1000);
	const q1 = await cdp.eval(polls);
	assert.equal(q1.calls, q0.calls, 'the GLib poll function still runs after gtk_main () returned');
	pass(`clean quit: gtk_main_quit () returned from gtk_main (), main () ended, no poll calls in the next second (total ${q1.calls} calls, ${q1.sleeps} sleeps)`);

	await checkClean(cdp, 'browser-log.txt');
	pass('no uncaught page errors, no GTK/GDK/GLib criticals, no host failures');
}

// broadway.js surfaces, largest first, with their window position
const windows = `[...document.querySelectorAll('canvas')].filter(e => getComputedStyle(e).display !== 'none').map(e => {
	const r = e.getBoundingClientRect();
	return {x: Math.round(r.x), y: Math.round(r.y), w: r.width, h: r.height};
}).filter(e => e.w >= 200 && e.h >= 100).sort((a, b) => a.x - b.x)`;

async function split(cdp, browserCdp, url) {
	const started = Date.now();
	await openPage(cdp, url + 'split.html' + (process.env.BROADWAY_QUERY ?? ''));
	const has = line => `(window.vibeosGtkLog || []).includes(${JSON.stringify(line)})`;
	const entry = name => `(() => { const l = (window.vibeosGtkLog || []).filter(e => e.startsWith('vibeos-gtk[${name}]: entry ')); return l.length ? JSON.parse(l[l.length - 1].slice(${`vibeos-gtk[${name}]: entry `.length})) : ''; })()`;
	const count = (name, what) => `(window.vibeosGtkLog || []).filter(e => e.startsWith('vibeos-gtk[${name}]: ${what}')).length`;

	await cdp.until(`crossOriginIsolated && ${has('vibeos-gtk[A]: ready Broadway')} && ${has('vibeos-gtk[B]: ready Broadway')}`, 'two GTK client modules', 120000);
	const modules = await cdp.eval(`(() => ({
		workers: window.vibeosClients.size,
		daemonPages: window.vibeosDaemon.wasmMemory.buffer.byteLength / 65536,
		memories: [...window.vibeosClients.values()].map(e => e.memory.buffer.byteLength / 65536),
		distinct: new Set([...window.vibeosClients.values()].map(e => e.memory)).size,
	}))()`);
	assert.equal(modules.distinct, 2, 'two client linear memories');
	pass(`split: broadwayd.wasm on the page and 2 gtk-client.wasm instances in 2 workers, 3 separate linear memories, both clients connected (${Date.now() - started} ms)`);

	const both = await cdp.until(`(() => { const s = ${windows}; return s.length === 2 ? s : null; })()`, 'two toplevel surfaces');
	await pause(500);
	await cdp.shot('11-split-initial.png');
	pass(`split: one broadway.js page shows both clients' toplevels ${JSON.stringify(both)}`);

	// inspect the wire, not just GDK's eventual event filtering: the ring
	// head advances synchronously only for the target client.
	const routed = await cdp.eval(`(() => {
		const head = name => [...window.vibeosClients.get(name).streams.values()]
			.reduce((n, stream) => n + (Atomics.load(stream.header, 1) >>> 0), 0);
		const [a, b] = Object.values(window.surfaces)
			.filter(s => s.canvas.width >= 200 && s.canvas.height >= 100)
			.sort((a, b) => a.x - b.x);
		const move = surface => {
			const before = [head('A'), head('B')];
			window.sendInput('m', [surface.id, surface.id, surface.x + 10, surface.y + 10, 10, 10, 0]);
			return [head('A') - before[0], head('B') - before[1]];
		};
		return {a: move(a), b: move(b)};
	})()`);
	assert.ok(routed.a[0] > 0 && routed.a[1] === 0, 'motion A must not wake B: ' + JSON.stringify(routed));
	assert.ok(routed.b[1] > 0 && routed.b[0] === 0, 'motion B must not wake A: ' + JSON.stringify(routed));
	pass(`split wire routing: A motion ${routed.a.join('/')} bytes to A/B, B motion ${routed.b.join('/')} bytes to A/B`);

	// window A at (40,40) as in phase 1, window B at (470,80)
	const dx = 430, dy = 40;
	await cdp.click(220, 131);
	await cdp.type('aa');
	await cdp.until(`${entry('A')} === 'aa'`, 'typing into client A');
	await cdp.click(220 + dx, 131 + dy);
	await cdp.type('bb');
	await cdp.until(`${entry('B')} === 'bb'`, 'typing into client B');
	// GtkEntry selects its text when its window regains focus, so 'c' replaces it
	await cdp.click(220, 131);
	await cdp.type('c');
	await cdp.until(`${entry('A')} === 'c'`, 'typing into client A again');
	const focus = await cdp.eval(`({a: ${count('A', 'focus-in')}, b: ${count('B', 'focus-in')}, aKeys: ${count('A', 'key ')}, bKeys: ${count('B', 'key ')}, bEntry: ${entry('B')}})`);
	assert.equal(focus.bEntry, 'bb', 'keys leaked into client B');
	assert.ok(focus.a >= 2 && focus.b >= 1, 'focus-in events');
	assert.equal(focus.aKeys, 3, 'client A key presses');
	assert.equal(focus.bKeys, 2, 'client B key presses');
	await pause(300);
	await cdp.shot('12-split-typed.png');
	pass(`split: clicks moved focus A -> B -> A (focus-in A ${focus.a}, B ${focus.b}); keys went only to the focused module: A "aa" then "c" (3 keys), B "bb" (2 keys)`);

	const cpu = await idleCpu(browserCdp, 3000);
	assert.ok(cpu.percent < 5, `idle renderer CPU ${cpu.percent.toFixed(2)}%`);
	pass(`split idle: renderer CPU ${cpu.percent.toFixed(2)}% over 3 s (${(cpu.used * 1000).toFixed(0)} ms, window ${cpu.attempt}) with broadwayd and two gtk_main () loops asleep in Atomics.wait`);
	const log = await logOf(cdp);
	const gapsA = checkTicks(ticks(log, 'vibeos-gtk[A]: '), 'client A');
	const gapsB = checkTicks(ticks(log, 'vibeos-gtk[B]: '), 'client B');
	pass(`split: both workers' g_timeout_add_seconds (1) on schedule: A ${gapsA.join(', ')} ms, B ${gapsB.join(', ')} ms`);

	// B's CSD close button, then A must keep working
	await cdp.click(both[1].x + both[1].w - 46, both[1].y + 40);
	await cdp.until(`${has('vibeos-gtk[B]: gtk_main returned')} && ${has('vibeos-host: client B exited')}`, 'client B quit', 15000);
	const left = await cdp.until(`(() => { const s = ${windows}; return s.length === 1 ? s : null; })()`, 'B surface removed', 10000);
	assert.equal(left[0].x, both[0].x, 'client A surface remains');
	const ticksBefore = ticks(await logOf(cdp), 'vibeos-gtk[A]: ').length;
	await cdp.click(220, 131);
	await cdp.type('d');
	await cdp.until(`${entry('A')} === 'cd'`, 'typing into client A after B quit');
	await cdp.until(`${count('A', 'tick ')} > ${ticksBefore}`, 'client A ticking after B quit', 3000);
	await pause(300);
	await cdp.shot('13-split-b-closed.png');
	pass('split: closing B ran gtk_main_quit (), B\'s main () returned and its worker ended, broadwayd removed only B\'s surface; A still takes keys ("cd") and ticks');

	await checkClean(cdp, 'browser-log-split.txt');
	pass('split: no uncaught page errors, no GTK/GDK/GLib criticals, no host failures');
}

async function main() {
	assert.ok(existsSync(join(www, 'gtk-broadway.wasm')), 'build first: bash wasm/xfce/broadway-wasm/build-broadway-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	const profile = join(tmpdir(), `vibeos-broadway-chrome-${process.pid}`);
	const browser = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', '--window-size=900,600', 'about:blank',
	], {stdio: 'ignore'});
	let cdp, browserCdp;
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
		const version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
		browserCdp = await connect(version.webSocketDebuggerUrl);
		cdp = await connect(target.webSocketDebuggerUrl);
		await cdp.send('Runtime.enable');
		await cdp.send('Page.enable');

		if(only !== 'split')await single(cdp, browserCdp, url);
		if(only !== 'single'){
			cdp.errors.length = 0;
			await split(cdp, browserCdp, url);
		}

		if(process.argv.includes('--keep')){
			console.log(`serving ${url} with CDP on ${cdpPort}; Ctrl+C to stop`);
			await new Promise(() => {});
		}
	} finally {
		if(!process.argv.includes('--keep')){
			cdp?.socket.close();
			browserCdp?.socket.close();
			browser.kill('SIGTERM');
			if(browser.exitCode === null)await new Promise(done => browser.once('exit', done));
			server.close();
			// Chromium's helper processes may still be writing the profile
			await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 300}).catch(err => console.error(`cleanup: ${err.message}`));
		}
	}
}

main().then(() => {
	console.log(`PASS ${results.length} checks`);
	process.exit(0);
}, err => {
	console.error(`FAIL ${err.stack ?? err}`);
	process.exit(1);
});
