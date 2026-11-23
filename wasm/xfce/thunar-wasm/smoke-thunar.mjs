// Chromium smoke for upstream Thunar running live in the browser (vibeOS).
// Serves .parity/thunar-wasm/www with cross-origin isolation, launches its
// own headless Playwright Chromium with a scratch profile under /tmp on CDP
// port 9426 (THUNAR_CDP_PORT overrides it) and drives Thunar with real mouse
// and keyboard input through upstream broadway.js. See docs/THUNAR_WASM.md
// for the checks.
//
// What is checked comes from broadwayd itself (its toplevel registry: window
// titles, sizes, popups), from the pixels upstream broadway.js drew for
// Thunar's window, from the Thunar process's own file system (read by the
// page through thunar-client-worker.js, as a second process would), from
// xfconf-query (a separate wasm module talking to xfconfd over D-Bus) and
// from the module's log. Screenshots go to .parity/thunar-wasm/screenshots.
// It never touches another browser.
//
// usage: node wasm/xfce/thunar-wasm/smoke-thunar.mjs [--keep] [--probe]
// --probe only loads the page, waits, prints broadwayd's toplevels and the
// log tail and writes a screenshot (THUNAR_PROBE_QUERY appends to the query).
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createReadStream, existsSync, statSync} from 'node:fs';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import WebSocket from 'ws';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const out = join(repo, '.parity/thunar-wasm');
const www = join(out, 'www');
const rootfs = join(out, 'rootfs');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.THUNAR_CDP_PORT ?? 9426);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const probe = process.argv.includes('--probe');
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.xml': 'text/xml', '.png': 'image/png'};
const results = [];
const home = '/home/xfce';

let currentStep = 'startup';

function step(label) {
	currentStep = label;
	console.log(`-- ${label}`);
}

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

function blocked(line) {
	results.push(`BLOCKED ${line}`);
	console.log(`BLOCKED ${line}`);
}

async function poll(label, read, accept, timeout = 15000) {
	const end = Date.now() + timeout;
	let value;
	for(;;){
		value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value)}`);
		await pause(200);
	}
}

function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		// /reference/ serves the module's staged Tango PNGs, for the icon
		// comparison only
		const ref = path.startsWith('/reference/');
		const base = ref ? join(rootfs, 'usr/share/icons/Tango') : www;
		const file = join(base, ref ? path.slice('/reference/'.length) : path === '/' ? 'index.html' : path);
		if(!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()){
			res.writeHead(404).end();
			return;
		}
		res.writeHead(200, {
			'Content-Type': types[extname(file)] ?? 'application/octet-stream',
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'require-corp',
			'Cross-Origin-Resource-Policy': 'same-origin',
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
		const res = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, 60000);
		if(res.exceptionDetails)throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
		return res.result.value;
	}
	async log() {
		return (await this.eval('(window.vibeosGtkLog || []).join("\\n")')) ?? '';
	}
	async toplevels() {
		return JSON.parse(await this.eval('window.vibeosDaemon ? window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json()) : "[]"'));
	}
	async until(predicate, label, timeout = 30000) {
		const end = Date.now() + timeout;
		let last = null;
		while(Date.now() < end){
			last = await this.toplevels();
			const hit = predicate(last);
			if(hit)return hit;
			await pause(150);
		}
		throw Error(`timeout waiting for ${label}\ntoplevels: ${JSON.stringify(last)}\nlog:\n${await this.logTail(30)}`);
	}
	async logTail(n) {
		return (await this.log()).split('\n').filter(l => !/tick \d+ at/.test(l)).slice(-n).join('\n');
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/thunar-wasm/screenshots', name);
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	}
	async click(x, y, button = 'left', clickCount = 1) {
		const buttons = {left: 1, right: 2, middle: 4}[button];
		await this.move(x, y);
		await pause(60);
		for(let i = 1; i <= clickCount; i++){
			await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, clickCount: i, buttons});
			await pause(50);
			await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, clickCount: i, buttons: 0});
			await pause(50);
		}
	}
	// one key: KEY is a DOM key name ('Enter', 'F2', 'Delete', 'a'), MODS
	// a CDP modifier mask (2 Ctrl, 8 Shift, 1 Alt)
	async key(key, mods = 0) {
		const named = {
			Enter: {code: 'Enter', keyCode: 13, text: '\r'}, Escape: {code: 'Escape', keyCode: 27}, Tab: {code: 'Tab', keyCode: 9},
			Delete: {code: 'Delete', keyCode: 46}, Backspace: {code: 'Backspace', keyCode: 8}, F2: {code: 'F2', keyCode: 113},
			F5: {code: 'F5', keyCode: 116}, BrowserBack: {code: 'BrowserBack', keyCode: 166},
			ArrowLeft: {code: 'ArrowLeft', keyCode: 37}, ArrowUp: {code: 'ArrowUp', keyCode: 38},
			ArrowRight: {code: 'ArrowRight', keyCode: 39}, ArrowDown: {code: 'ArrowDown', keyCode: 40},
			Home: {code: 'Home', keyCode: 36}, End: {code: 'End', keyCode: 35},
		}[key];
		let info = named;
		if(info == null){
			const upper = key.toUpperCase();
			info = {code: /[a-z]/i.test(key) ? `Key${upper}` : /[0-9]/.test(key) ? `Digit${key}` : '', keyCode: upper.charCodeAt(0), text: mods & 2 ? undefined : key};
		}
		const base = {key, code: info.code, windowsVirtualKeyCode: info.keyCode, nativeVirtualKeyCode: info.keyCode, modifiers: mods};
		await this.send('Input.dispatchKeyEvent', {type: info.text ? 'keyDown' : 'rawKeyDown', ...base, ...(info.text ? {text: info.text, unmodifiedText: info.text} : {})});
		await pause(30);
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...base});
		await pause(30);
	}
	async type(text) {
		for(const ch of text)await this.key(ch);
	}
	async fs(op, path, extra = {}) {
		return this.eval(`window.vibeosThunar.fs(${JSON.stringify(op)}, ${JSON.stringify(path)}, ${JSON.stringify(extra)})`);
	}
	async xfconfQuery(args) {
		return this.eval(`window.vibeosThunar.xfconfQuery(${JSON.stringify(args)}).then(r => ({code: r.code, stdout: r.stdout.join('\\n'), stderr: r.stderr.join('\\n')}))`);
	}
	// statistics of the canvas broadway.js drew for surface ID, in a
	// rectangle of page coordinates: mean luminance, the share of "ink"
	// pixels (luminance below 128) and of coloured pixels, a digest, and the
	// rightmost ink column
	async region(id, rect) {
		return this.eval(`(() => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${id});
			if(!canvas)return {error: 'no canvas for surface ${id}'};
			const box = canvas.getBoundingClientRect();
			const p = ${JSON.stringify(rect)};
			const r = {x: Math.round(p.x - box.left), y: Math.round(p.y - box.top), w: p.w, h: p.h};
			const d = canvas.getContext('2d').getImageData(r.x, r.y, r.w, r.h).data;
			let right = -1;
			for(let i = 0; i < d.length; i += 4){
				const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
				const x = (i / 4) % r.w;
				if(d[i + 3] > 200 && l < 110 && x > right)right = x;
			}
			let sum = 0, ink = 0, colour = 0, hash = 0;
			for(let i = 0; i < d.length; i += 4){
				const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
				sum += l;
				if(l < 128)ink++;
				if(Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 40)colour++;
				hash = (hash * 31 + (l >> 4)) >>> 0;
			}
			const n = d.length / 4;
			return {mean: +(sum / n).toFixed(1), ink: +(ink / n).toFixed(4), colour: +(colour / n).toFixed(4), hash, right: right < 0 ? -1 : p.x + right};
		})()`);
	}
	// rows of surface ID's canvas that are mostly (at least half their
	// pixels within 4 per channel) the colour RGB: a full width bar such as
	// Thunar's root warning (an infobar.warning, #f1e6d9 in Adwaita)
	async bands(id, rgb) {
		return this.eval(`(() => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${id});
			if(!canvas)return {error: 'no canvas for surface ${id}'};
			const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
			const want = ${JSON.stringify(rgb)};
			const rows = [];
			for(let y = 0; y < canvas.height; y++){
				let n = 0;
				for(let x = 0; x < canvas.width; x++){
					const i = (y * canvas.width + x) * 4;
					if(Math.abs(d[i] - want[0]) <= 4 && Math.abs(d[i + 1] - want[1]) <= 4 && Math.abs(d[i + 2] - want[2]) <= 4)n++;
				}
				if(n * 2 >= canvas.width)rows.push(y);
			}
			return {height: canvas.height, rows};
		})()`);
	}
	// how well the icon drawn around page point (CX, CY) on surface ID's
	// canvas matches each reference Tango PNG (decoded by the browser, drawn
	// over the view's white background at each of SIZES px): the smallest
	// mean absolute channel difference over positions within 14 px
	async iconMatch(id, cx, cy, refs, sizes = [32, 48, 64]) {
		return this.eval(`(async () => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${id});
			if(!canvas)return {error: 'no canvas for surface ${id}'};
			const box = canvas.getBoundingClientRect();
			const cx = Math.round(${cx} - box.left), cy = Math.round(${cy} - box.top);
			const big = 100;
			const got = canvas.getContext('2d').getImageData(cx - big / 2, cy - big / 2, big, big).data;
			const out = {};
			for(const ref of ${JSON.stringify(refs)}){
				const img = await createImageBitmap(await (await fetch('/reference/' + ref)).blob());
				let best = Infinity, at = null;
				for(const size of ${JSON.stringify(sizes)}){
					const off = new OffscreenCanvas(size, size);
					const o = off.getContext('2d');
					o.fillStyle = '#ffffff';
					o.fillRect(0, 0, size, size);
					o.imageSmoothingQuality = 'high';
					o.drawImage(img, 0, 0, size, size);
					const want = o.getImageData(0, 0, size, size).data;
					for(let oy = 0; oy + size <= big; oy++)for(let ox = 0; ox + size <= big; ox++){
						if(Math.abs(ox + size / 2 - big / 2) > 14 || Math.abs(oy + size / 2 - big / 2) > 14)continue;
						let sum = 0;
						for(let y = 0; y < size; y++)for(let x = 0; x < size; x++){
							const a = ((oy + y) * big + ox + x) * 4, b = (y * size + x) * 4;
							sum += Math.abs(got[a] - want[b]) + Math.abs(got[a + 1] - want[b + 1]) + Math.abs(got[a + 2] - want[b + 2]);
						}
						const diff = sum / (size * size * 3);
						if(diff < best){
							best = diff;
							at = {size, x: ox, y: oy};
						}
					}
				}
				out[ref] = {diff: +best.toFixed(2), ...at};
			}
			return out;
		})()`);
	}
}

const titled = (list, re) => list.find(t => re.test(t.title ?? '') && t.visible);
const popups = list => list.filter(t => t.temp && t.visible && t.x + t.width > 0 && t.y + t.height > 0);
const fresh = (list, before) => list.filter(t => t.visible && !before.some(b => b.id === t.id));

async function waitForThunar(cdp, label, titleRe = /^xfce - Thunar$/) {
	const end = Date.now() + 120000;
	while(Date.now() < end){
		const log = await cdp.log();
		if(/vibeos-thunar: FAIL|vibeos-host: FAIL/.test(log))break;
		const w = titled(await cdp.toplevels(), titleRe);
		if(w)return w;
		await pause(250);
	}
	throw Error(`${label}: the Thunar window did not come up\n${await cdp.logTail(50)}`);
}

async function main() {
	assert.ok(existsSync(join(www, 'thunar.wasm')), 'build first: bash wasm/xfce/thunar-wasm/build-thunar-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await rm(shots, {recursive: true, force: true});
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	// a short path: Chromium aborts on long socket paths in the profile
	const profile = `/tmp/vbthunar-${process.pid}`;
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

		await cdp.send('Page.navigate', {url: `${url}?fresh=1${probe ? process.env.THUNAR_PROBE_QUERY ?? '' : ''}`});
		if(probe){
			await pause(Number(process.env.THUNAR_PROBE_WAIT ?? 25000));
			console.log(JSON.stringify(await cdp.toplevels(), null, 1));
			console.log(await cdp.logTail(Number(process.env.THUNAR_PROBE_LINES ?? 80)));
			console.log(await cdp.shot('probe.png'));
			if(keep){
				console.log(`kept running: ${url} (CDP ${cdpPort}); Ctrl-C stops`);
				await new Promise(() => {});
			}
			return;
		}
		await scenario(cdp, url);
		const log = await cdp.log();
		await writeFile(join(out, 'browser-log.txt'), log);
		if(keep){
			console.log(`kept running: ${url} (CDP ${cdpPort}); Ctrl-C stops`);
			await new Promise(() => {});
		}
	} catch (err) {
		console.log(`FAIL ${currentStep}: ${err.stack ?? err}`);
		if(cdp){
			try {
				await writeFile(join(out, 'browser-log.txt'), await cdp.log());
				console.log(await cdp.shot('failure.png'));
			} catch {}
		}
		process.exitCode = 1;
	} finally {
		await writeFile(join(out, 'smoke.txt'), results.join('\n') + '\n');
		browser.kill('SIGTERM');
		await new Promise(done => browser.once('exit', done).once('error', done));
		server.close();
		await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200});
	}
}

async function scenario(cdp, url) {
	// the coordinates below were measured with the window at broadwayd's
	// default place (100,100); P () moves them with the window. Thunar runs
	// as uid 1000 (session-wasm/proc/vibeos-user.c), so the window has no
	// root warning bar: the side pane and the view start right under the
	// location bar
	let win;
	const P = (x, y) => [x - 100 + win.x, y - 100 + win.y];
	const clickAt = (x, y, button = 'left', n = 1) => cdp.click(...P(x, y), button, n);
	const title = re => cdp.until(list => titled(list, re), `a window titled ${re}`, 20000);
	const homeList = () => cdp.fs('list', home);
	const viewRect = () => {
		const [x, y] = P(300, 230);
		return {x, y, w: 450, h: 350};
	};

	step('1. Thunar renders the home directory');
	const t0 = Date.now();
	win = await waitForThunar(cdp, 'first load');
	await pause(1500);
	const icons = {
		Documents: [500, 263, '32x32/places/folder-documents.png'],
		Music: [364, 356, '32x32/places/folder-music.png'],
		Pictures: [500, 356, '32x32/places/folder-pictures.png'],
		Desktop: [364, 263, '32x32/places/user-desktop.png'],
	};
	const refs = Object.values(icons).map(e => e[2]);
	const matches = [];
	for(const [name, [x, y, ref]] of Object.entries(icons)){
		const m = await poll(`the ${name} icon`, () => cdp.iconMatch(win.id, ...P(x, y), refs), r => r[ref] && r[ref].diff < 5 && Object.entries(r).every(([k, v]) => k === ref || v.diff > 2 * r[ref].diff + 1), 20000);
		const others = Object.entries(m).filter(([k]) => k !== ref).map(([, v]) => v.diff);
		matches.push(`${name} ${m[ref].diff} at ${m[ref].size} px (other Tango icons >= ${Math.min(...others)})`);
	}
	const entries = await homeList();
	// Thunar adds its root warning bar when geteuid () == 0
	// (thunar-window.c); every vibeOS process runs as xfce, uid 1000
	const warning = await cdp.bands(win.id, [241, 230, 217]);
	assert.ok(!warning.error && warning.rows.length === 0, `Thunar shows its root warning bar: ${JSON.stringify(warning)}`);
	pass(`Thunar renders in Chromium (${Date.now() - t0} ms): "${win.title}" ${win.width}x${win.height}, Broadway client ${win.client} in its own worker; the icon view shows ${home} of the module's file system (${entries.filter(e => !e.startsWith('.')).join(', ')}) with Tango icons: drawn icon vs pinned Tango PNG, mean channel difference ${matches.join('; ')}; screenshot ${await cdp.shot('01-home.png')}`);
	pass(`no root warning: Thunar runs as uid 1000 (xfce), its ${warning.height} px high window has no row of the warning bar colour #f1e6d9, and the view starts right under the location bar (the icons above sit where they do without the 32 px bar)`);

	step('2. navigate into a folder and back');
	await clickAt(500, 263, 'left', 2);
	await title(/^Documents - Thunar$/);
	const docs = await cdp.fs('list', `${home}/Documents`);
	const docShot = await cdp.shot('02-documents.png');
	await clickAt(147, 205);
	await title(/^xfce - Thunar$/);
	pass(`double click on Documents opened ${home}/Documents ("Documents - Thunar", ${docs.join(', ')}; screenshot ${docShot}); the Back button returned to "xfce - Thunar"`);

	step('3. File > Create Folder');
	await clickAt(143, 171);
	const fileMenu = await cdp.until(list => popups(list).find(t => t.width > 250 && t.height > 300), 'the File menu');
	await cdp.click(fileMenu.x + 81, fileMenu.y + 65);
	const createDialog = await title(/^Create New Folder$/);
	await pause(400);
	await cdp.type('Projects');
	await pause(300);
	await cdp.shot('03-create-folder-dialog.png');
	await cdp.key('Enter');
	await cdp.until(list => !titled(list, /^Create New Folder$/), 'the dialog to close');
	const projects = await poll('Projects in the file system', () => cdp.fs('stat', `${home}/Projects`).catch(() => null), st => st && st.dir);
	pass(`File > Create Folder... opened Thunar's "${createDialog.title}" dialog (${createDialog.width}x${createDialog.height}); typing "Projects" and Enter created ${home}/Projects (a directory in the Thunar process's file system, read by the page); screenshot ${await cdp.shot('03-created.png')}`);

	step('4. rename a file');
	await clickAt(636, 449);
	await pause(400);
	await cdp.key('F2');
	const renameDialog = await title(/^Rename "README\.md"$/);
	await pause(400);
	await cdp.type('NOTES');
	await pause(300);
	await cdp.shot('04-rename-dialog.png');
	await cdp.key('Enter');
	await cdp.until(list => !titled(list, /^Rename /), 'the rename dialog to close');
	const renamed = await poll('NOTES.md in the file system', homeList, l => l.includes('NOTES.md') && !l.includes('README.md'));
	const notes = await cdp.fs('read', `${home}/NOTES.md`);
	pass(`F2 on README.md opened "${renameDialog.title}" with the base name selected; typing "NOTES" and Enter renamed it: ${home} now holds ${renamed.filter(e => !e.startsWith('.')).join(', ')} (NOTES.md, ${notes.length} bytes, starts "${notes.split('\n')[0].slice(0, 40)}"); screenshot ${await cdp.shot('04-renamed.png')}`);

	step('5. copy and paste');
	await cdp.key('c', 2);
	await pause(400);
	await clickAt(636, 356, 'left', 2);
	await title(/^Projects - Thunar$/);
	await pause(500);
	await cdp.key('v', 2);
	const pasted = await poll('Projects/NOTES.md', () => cdp.fs('list', `${home}/Projects`), l => l.includes('NOTES.md'));
	assert.equal(await cdp.fs('read', `${home}/Projects/NOTES.md`), notes, 'the pasted copy differs from the original');
	assert.ok((await homeList()).includes('NOTES.md'), 'the original is gone after a copy');
	pass(`Ctrl+C on NOTES.md, a double click on the new Projects folder ("Projects - Thunar", which shows that Thunar listed the folder it created) and Ctrl+V copied it through Thunar's transfer job: ${home}/Projects holds ${pasted.join(', ')} with the same ${notes.length} bytes, the original stays; screenshot ${await cdp.shot('05-pasted.png')}`);

	step('6. move to trash');
	await clickAt(364, 263);
	await pause(400);
	await cdp.key('Delete');
	await poll('Projects to be empty', () => cdp.fs('list', `${home}/Projects`), l => l.length === 0);
	const trashDir = `${home}/.local/share/Trash`;
	const trashed = await cdp.fs('list', `${trashDir}/files`);
	const infos = await cdp.fs('list', `${trashDir}/info`);
	const info = await cdp.fs('read', `${trashDir}/info/${infos[0]}`);
	assert.ok(trashed.includes('NOTES.md') && info.includes(`Path=${home}/Projects/NOTES.md`), `trash: ${trashed} ${info}`);
	pass(`Delete moved the pasted file to the trash with GLib's own local g_file_trash () (no gvfs): ${trashDir}/files holds ${trashed.join(', ')}, info/${infos[0]} says ${info.trim().split('\n').slice(1).join(', ')}; screenshot ${await cdp.shot('06-trashed.png')}`);

	step('7. side pane');
	await clickAt(204, 340);
	await title(/^File System - Thunar$/);
	const rootShot = await cdp.shot('07-side-pane-file-system.png');
	await clickAt(182, 264);
	await title(/^xfce - Thunar$/);
	pass(`side pane: "File System" opened / ("File System - Thunar", screenshot ${rootShot}), "xfce" (Home) returned to "xfce - Thunar"`);

	step('8. location bar');
	await cdp.key('l', 2);
	await pause(500);
	const target = '/usr/share/icons/Tango/32x32/places';
	await cdp.type(target);
	await pause(500);
	await cdp.key('Enter');
	await title(/^places - Thunar$/);
	await pause(800);
	const placesShot = await cdp.shot('08-location-bar.png');
	await clickAt(259, 205);
	await title(/^xfce - Thunar$/);
	pass(`location bar: Ctrl+L, typing ${target} and Enter opened it ("places - Thunar", ${(await cdp.fs('list', target)).length} Tango PNGs; screenshot ${placesShot}); the Home button returned`);

	step('9. thunarx plugins');
	await clickAt(500, 356, 'left', 2);
	await title(/^Pictures - Thunar$/);
	await pause(800);
	await clickAt(500, 263, 'right');
	const menu = await cdp.until(list => popups(list).find(t => t.width > 200 && t.height > 200), 'the file context menu');
	await pause(300);
	const menuShot = await cdp.shot('09-context-menu.png');
	await cdp.click(menu.x + 86, menu.y + 218);
	const desktopChannel = await poll('the wallpaper in xfconf', () => cdp.xfconfQuery(['-c', 'xfce4-desktop', '-l', '-v']), r => r.code === 0 && r.stdout.includes(`${home}/Pictures/user-home.png`));
	const props = desktopChannel.stdout.split('\n').filter(l => l.includes('user-home.png')).map(l => l.split(/\s+/)[0]);
	await clickAt(500, 263, 'right');
	const menu2 = await cdp.until(list => popups(list).find(t => t.width > 200 && t.height > 200), 'the file context menu');
	await pause(300);
	await cdp.click(menu2.x + 72, menu2.y + 243);
	const dialog = await title(/^user-home\.png - Properties$/);
	await pause(1200);
	const tabs = await cdp.region(dialog.id, {x: dialog.x + 40, y: dialog.y + 78, w: dialog.width - 100, h: 16});
	const propShot = await cdp.shot('09-properties.png');
	// Permissions, the last built-in page, ends about 380 px in; Image about 450
	assert.ok(tabs.right > dialog.x + 400 && tabs.right < dialog.x + dialog.width - 70, `the Properties dialog's tab row ends at ${tabs.right - dialog.x}: no Image page`);
	// the Image tab (thunar-apr's ThunarAprImagePage), then Close
	await cdp.click(dialog.x + 429, dialog.y + 86);
	await pause(1200);
	const imageShot = await cdp.shot('09-properties-image.png');
	await cdp.click(dialog.x + 487, dialog.y + 524);
	await cdp.until(list => !titled(list, /Properties$/), 'the Properties dialog to close');
	await clickAt(147, 205);
	await title(/^xfce - Thunar$/);
	pass(`thunarx plugins (upstream thunar-wallpaper, thunar-apr, thunar-sbr linked into the program, loaded by thunarx's own loader from /usr/lib/thunarx-3): the context menu of an image has "Set as wallpaper" (screenshot ${menuShot}), which wrote ${props.join(', ')} = ${home}/Pictures/user-home.png through xfconfd (read back by xfconf-query); Properties shows thunar-apr's "Image" page after General, Emblems, Highlight and Permissions (tab row ends ${tabs.right - dialog.x} px into the dialog; screenshots ${propShot}, ${imageShot})`);

	step('9b. bulk rename (thunar-sbr)');
	await clickAt(500, 263, 'left', 2);
	await title(/^Documents - Thunar$/);
	await pause(800);
	await clickAt(364, 263);
	await pause(300);
	await cdp.key('a', 2);
	await pause(500);
	await cdp.key('F2');
	const bulk = await title(/^Rename Multiple Files$/);
	await pause(1000);
	// thunar-sbr's "Insert / Overwrite" renamer is the first one: its Text
	// entry, then Rename
	await cdp.click(bulk.x + 377, bulk.y + 437);
	await pause(300);
	await cdp.type('sbr');
	await pause(800);
	const bulkShot = await cdp.shot('09b-bulk-rename.png');
	await cdp.click(bulk.x + 531, bulk.y + 530);
	const bulkDone = await poll('the bulk rename', () => cdp.fs('list', `${home}/Documents`), l => l.length === 3 && l.every(n => n.startsWith('sbr')));
	await cdp.click(bulk.x + 436, bulk.y + 530);
	await cdp.until(list => !titled(list, /^Rename Multiple Files$/), 'the bulk rename dialog to close');
	await clickAt(147, 205);
	await title(/^xfce - Thunar$/);
	pass(`F2 on three selected files opened Thunar's "Rename Multiple Files" with thunar-sbr's Insert / Overwrite renamer; inserting "sbr" and Rename renamed them all: ${home}/Documents holds ${bulkDone.join(', ')}; screenshot ${bulkShot}`);

	step('10. external changes need a reload');
	await pause(1500);
	const before = await cdp.region(win.id, viewRect());
	await cdp.fs('write', `${home}/EXTERNAL.txt`, {data: 'written by the page, not by Thunar\n'});
	await pause(4000);
	const stale = await cdp.region(win.id, viewRect());
	assert.equal(stale.hash, before.hash, 'Thunar changed its view without a file monitor');
	await clickAt(223, 171);
	const viewMenu = await cdp.until(list => popups(list).find(t => t.width > 250 && t.height > 350), 'the View menu');
	await cdp.click(viewMenu.x + 55, viewMenu.y + 16);
	const fresh = await poll('the view to change after View > Reload', () => cdp.region(win.id, viewRect()), r => r.hash !== before.hash, 10000);
	pass(`a file written into ${home} by another party (the page, through the Thunar process's file system) does not appear by itself (view digest unchanged after 4 s: GLib has no local file monitor on wasm32, so Thunar's folder has none and refreshes only after its own jobs); View > Reload shows it (digest ${before.hash} -> ${fresh.hash}); screenshot ${await cdp.shot('10-external-reload.png')}`);

	step('11. view settings in xfconf');
	const viewProp = async () => (await cdp.xfconfQuery(['-c', 'thunar', '-p', '/last-view'])).stdout.trim();
	// the list view draws Music as a small Tango icon in its fourth row
	// (P (311, 349)); the icon view has nothing there. (Not Documents: Back
	// from Documents leaves that row selected.)
	const smallRefs = ['16x16/places/folder-music.png', '22x22/places/folder-music.png', '24x24/places/folder-music.png'];
	const listRow = async () => {
		const m = await cdp.iconMatch(win.id, ...P(311, 349), smallRefs, [16, 22, 24]);
		return Math.min(...Object.values(m).map(v => v.diff));
	};
	const iconRow = await listRow();
	const chooseView = async (dy, want) => {
		await clickAt(223, 171);
		const m = await cdp.until(list => popups(list).find(t => t.width > 250 && t.height > 350), 'the View menu');
		await cdp.click(m.x + 61, m.y + dy);
		return poll(`/last-view = ${want}`, viewProp, v => v === want);
	};
	await chooseView(382, 'ThunarCompactView');
	await pause(800);
	const compactShot = await cdp.shot('11-compact-view.png');
	await chooseView(358, 'ThunarDetailsView');
	await pause(1200);
	const detailsRow = await listRow();
	assert.ok(detailsRow < 6 && iconRow > 3 * detailsRow + 10, `list view row icon ${detailsRow}, icon view ${iconRow}`);
	const listShot = await cdp.shot('11-list-view.png');
	pass(`View > Compact View and View > List View switch the real views (screenshots ${compactShot}, ${listShot}; the list view's fourth row shows Tango's small folder-music icon, mean difference ${detailsRow}, where the icon view had ${iconRow}) and write /last-view to the xfconf channel "thunar" (xfconf-query reads ThunarCompactView, then ThunarDetailsView)`);
	const channel = '/home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/thunar.xml';
	const savedAt = Date.now();
	while(!(await cdp.eval(`window.vibeosThunar.processes.xfconfd.readFile(${JSON.stringify(channel)}) || ''`)).includes('value="ThunarDetailsView"')){
		assert.ok(Date.now() - savedAt < 20000, `xfconfd did not write ${channel}`);
		await pause(250);
	}
	const synced = await cdp.eval('window.vibeosThunar.processes.xfconfd.sync()');
	assert.equal(synced, null, `IDBFS sync answered ${JSON.stringify(synced)}`);
	pass(`xfconfd wrote ${channel} with last-view ThunarDetailsView after ${Date.now() - savedAt} ms and the page synced it to IndexedDB`);

	step('12. reload');
	await writeFile(join(out, 'browser-log-first-load.txt'), await cdp.log());
	const reloadStart = Date.now();
	await cdp.send('Page.navigate', {url});
	await pause(1000);
	win = await waitForThunar(cdp, 'reload');
	const persisted = await viewProp();
	assert.equal(persisted, 'ThunarDetailsView');
	const again = await poll('the list view after the reload', listRow, d => d < 6, 20000);
	pass(`reload (${Date.now() - reloadStart} ms): the bus, xfconfd and Thunar started again; /last-view is still ${persisted} (xfconfd's IndexedDB store) and Thunar opened ${home} in the list view (fourth row: Tango folder-music, mean difference ${again}); the file system is the module's fresh one again (README.md, no Projects); screenshot ${await cdp.shot('12-reload-list-view.png')}`);
	const afterReload = await homeList();
	assert.ok(afterReload.includes('README.md') && !afterReload.includes('Projects'), `home after reload: ${afterReload}`);

	step('13. page health');
	assert.deepEqual(cdp.errors, [], 'uncaught page exceptions');
	const log = await cdp.log();
	const bad = log.split('\n').filter(l => /vibeos-host: FAIL|vibeos-thunar: FAIL|Cannot convert|RuntimeError|abort/.test(l));
	assert.deepEqual(bad, [], 'failures in the log');
	pass('no uncaught page exceptions and no host, worker or runtime failures in either page load');
	pass(`${results.length} checks`);
}

main();
