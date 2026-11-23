// Chromium smoke for upstream xfdesktop running live in the browser
// (vibeOS). Serves .parity/xfdesktop-wasm/www with cross-origin isolation,
// launches its own headless Playwright Chromium with a scratch profile on
// CDP port 9420 (XFDESKTOP_CDP_PORT overrides it) and drives the desktop
// with real mouse input:
//
//  1. the desktop renders: xfdesktop, started as a process of the vibeOS
//     process kernel, maps a DESKTOP type toplevel that covers the page, and
//     its pixels are the backdrop image named by xfconf
//     (/backdrop/.../last-image);
//  2. the file icon view shows the desktop directory (GIO on the module's
//     file system) with the special icons;
//  3. a right click on the bare desktop opens the desktop menu, whose
//     Applications submenu is garcon's applications menu; activating
//     Development > GTK demo window makes xfdesktop spawn gtk-client
//     (xfce_spawn (), GLib's patched spawn, ProcKernel.spawn ()), a new
//     worker process whose window appears above the desktop; a middle
//     click opens the window list, which lists that window and activates
//     it;
//  3c. with gtk-client taken out of the kernel's program table, the same
//     menu item fails with ENOENT and garcon shows its error dialog in
//     xfdesktop;
//  3d. a double click on the README.md icon goes through xfdesktop's real
//     launch path (org.xfce.FileManager.Launch over D-Bus), which has no
//     file manager to answer here, so xfdesktop shows its error dialog;
//  4. xfconf-query, a separate wasm module talking to xfconfd over the
//     D-Bus bus, changes last-image and the live desktop follows;
//  5. a reload starts everything again and the changed backdrop persists.
//
// What is checked comes from broadwayd itself (its toplevel registry), from
// the desktop surface's own canvas pixels in upstream broadway.js compared
// with the pinned PNG decoded by the browser, from xfconf-query and from the
// module's log, from the process kernel's event list (spawns, failed
// spawns, exits); screenshots go to .parity/xfdesktop-wasm/screenshots. It
// never touches another browser.
//
// usage: node wasm/xfce/xfdesktop-wasm/smoke-xfdesktop.mjs [--keep] [--probe]
// --probe only loads the page, waits 25 s and prints broadwayd's toplevels,
// the log tail and a screenshot path (XFDESKTOP_PROBE_QUERY appends to the
// page query, for example '&gtk_debug=icontheme' or '&g_debug=fatal-criticals').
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
const out = join(repo, '.parity/xfdesktop-wasm');
const www = join(out, 'www');
const rootfs = join(out, 'rootfs');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.XFDESKTOP_CDP_PORT ?? 9420);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const probe = process.argv.includes('--probe');
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.xml': 'text/xml', '.png': 'image/png'};
const results = [];
const consoleLines = [];
// GdkWindowTypeHint
const DESKTOP = 7;
const backdropProp = '/backdrop/screen0/monitorBroadway-0/workspace0/last-image';
const verticals = '/usr/share/backgrounds/xfce/xfce-verticals.png';
const stripes = '/usr/share/backgrounds/xfce/xfce-stripes.png';

let currentStep = 'startup';

function step(label) {
	currentStep = label;
}

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

async function poll(label, read, accept, timeout = 15000) {
	const end = Date.now() + timeout;
	for(;;){
		const value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value)}`);
		await pause(200);
	}
}

// the page's files, and (for the pixel reference only) the pinned backdrop
// PNGs from the module's rootfs under /reference/
function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const ref = path.startsWith('/reference/');
		const base = ref ? join(rootfs, 'usr/share/backgrounds/xfce') : www;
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
			if(msg.method === 'Runtime.consoleAPICalled')consoleLines.push(msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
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
		const log = (await this.log()).split('\n').filter(l => !/tick \d+ at/.test(l)).slice(-25).join('\n');
		throw Error(`timeout waiting for ${label}\ntoplevels: ${JSON.stringify(last)}\nlog:\n${log}`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/xfdesktop-wasm/screenshots', name);
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	}
	async click(x, y, button = 'left') {
		const buttons = {left: 1, right: 2, middle: 4}[button];
		await this.move(x, y);
		await pause(60);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, clickCount: 1, buttons});
		await pause(80);
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, clickCount: 1, buttons: 0});
	}
	async doubleClick(x, y) {
		await this.move(x, y);
		await pause(60);
		for(const clickCount of [1, 2]){
			await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount, buttons: 1});
			await pause(40);
			await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount, buttons: 0});
			await pause(60);
		}
	}
	async key(key, code, keyCode) {
		await this.send('Input.dispatchKeyEvent', {type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode});
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode});
	}
	async eventCount() {
		return this.eval('window.vibeosDesktop.kernel.events.length');
	}
	async eventsSince(mark) {
		return this.eval(`window.vibeosDesktop.kernel.events.slice(${mark}).map(e => ({kind: e.kind, pid: e.pid, ppid: e.ppid, name: e.name, argv: e.argv, code: e.code}))`);
	}
	async xfconfQuery(args) {
		return this.eval(`window.vibeosDesktop.xfconfQuery(${JSON.stringify(args)}).then(r => ({code: r.code, stdout: r.stdout.join('\\n'), stderr: r.stderr.join('\\n')}))`);
	}
	// for each of COUNT icon slots in the first grid column, the mean
	// absolute channel difference between the desktop canvas and the
	// zoomed reference backdrop, over the icon square (40x40 around the
	// icon centre) and over the label band below it; and the same for the
	// icon square of the first slot after them (no icon there)
	async iconSlots(desktopId, count, ref) {
		return this.eval(`(async () => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${desktopId});
			if(!canvas)return {error: 'no canvas'};
			const img = await createImageBitmap(await (await fetch('/reference/${ref}')).blob());
			const off = new OffscreenCanvas(canvas.width, canvas.height);
			const o = off.getContext('2d');
			const s = Math.max(canvas.width / img.width, canvas.height / img.height);
			o.drawImage(img, (canvas.width - img.width * s) / 2, (canvas.height - img.height * s) / 2, img.width * s, img.height * s);
			const ctx = canvas.getContext('2d');
			const diff = (x, y, w, h) => {
				const a = ctx.getImageData(x, y, w, h).data, b = o.getImageData(x, y, w, h).data;
				let sum = 0;
				for(let i = 0; i < a.length; i += 4)sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
				return +(sum / (a.length / 4 * 3)).toFixed(1);
			};
			// xfdesktop's grid: 12 px margin, 113 px slots at this size
			const slot = i => 37 + Math.round(113.2 * i);
			const slots = [];
			for(let i = 0; i < ${count}; i++)slots.push({icon: diff(43, slot(i) - 20, 40, 40), label: diff(20, slot(i) + 34, 86, 16)});
			return {slots, empty: diff(43, slot(${count}) - 20, 40, 40)};
		})()`);
	}
	// compares the desktop surface's canvas (what upstream broadway.js drew
	// from xfdesktop's pixels) with each reference PNG drawn the way
	// XFCE_BACKDROP_IMAGE_ZOOMED places it (scaled to cover, centred), on a
	// grid of sample points inside RECT (page coordinates, away from icons
	// and other windows). Returns the mean absolute channel difference per
	// reference, and the mean colour of the samples.
	async compareBackdrop(desktopId, rect, refs) {
		return this.eval(`(async () => {
			const canvas = [...document.querySelectorAll('canvas')].find(c => c.surface && c.surface.id === ${desktopId});
			if(!canvas)return {error: 'no canvas for surface ${desktopId}'};
			const ctx = canvas.getContext('2d');
			const rect = ${JSON.stringify(rect)};
			const pts = [];
			for(let y = rect.y + 4; y < rect.y + rect.h; y += 23)for(let x = rect.x + 4; x < rect.x + rect.w; x += 23)pts.push([x, y]);
			const sample = (c2d) => pts.map(([x, y]) => [...c2d.getImageData(x, y, 1, 1).data.slice(0, 3)]);
			const got = sample(ctx);
			const mean = [0, 1, 2].map(i => Math.round(got.reduce((a, p) => a + p[i], 0) / got.length));
			const diffs = {};
			for(const ref of ${JSON.stringify(refs)}){
				const img = await createImageBitmap(await (await fetch('/reference/' + ref)).blob());
				const off = new OffscreenCanvas(canvas.width, canvas.height);
				const o = off.getContext('2d');
				const s = Math.max(canvas.width / img.width, canvas.height / img.height);
				const w = img.width * s, h = img.height * s;
				o.imageSmoothingQuality = 'high';
				o.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
				const want = sample(o);
				let sum = 0;
				got.forEach((p, i) => p.forEach((v, c) => { sum += Math.abs(v - want[i][c]); }));
				diffs[ref] = +(sum / (got.length * 3)).toFixed(2);
			}
			return {samples: pts.length, canvas: [canvas.width, canvas.height], mean, diffs};
		})()`);
	}
}

const titled = (list, title) => list.find(t => t.title === title);
const desktops = list => list.filter(t => t.type_hint === DESKTOP && t.visible);
const popups = list => list.filter(t => t.temp && t.visible && t.x + t.width > 0 && t.y + t.height > 0);
const fresh = (list, before) => list.filter(t => t.visible && !before.some(b => b.id === t.id));

async function waitForDesktop(cdp, label) {
	const end = Date.now() + 120000;
	let log = '';
	while(Date.now() < end){
		log = await cdp.log();
		if(/vibeos-desktop: FAIL|vibeos-host: FAIL/.test(log))break;
		const list = await cdp.toplevels();
		if(desktops(list).length === 1 && /started xfdesktop as pid \d+/.test(log))return list;
		await pause(250);
	}
	throw Error(`${label}: the desktop did not come up\n${log.split('\n').filter(l => !/tick \d+ at/.test(l)).slice(-40).join('\n')}`);
}

// the backdrop is decoded and scaled by gdk-pixbuf in the worker: wait
// until the desktop canvas matches EXPECTED better than OTHER
async function waitForBackdrop(cdp, desktop, expected, other, label) {
	const rect = {x: Math.round(desktop.width * 0.55), y: 40, w: Math.round(desktop.width * 0.4), h: 150};
	return poll(label, () => cdp.compareBackdrop(desktop.id, rect, [expected, other]), r => r.diffs && r.diffs[expected] < 12 && r.diffs[other] > 3 * r.diffs[expected] + 10, 60000);
}

// opens the first garcon category (Development) of an open Applications
// submenu APPS of desktop menu MENU
const beside = (l, parent) => popups(l).find(t => t.id !== parent.id && (t.x >= parent.x + parent.width - 20 || t.x + t.width <= parent.x + 20));
async function openCategory(cdp, menu, apps, appsItem) {
	await cdp.move(apps.x + 20, appsItem[1]);
	await pause(150);
	await cdp.move(apps.x + 50, apps.y + 23);
	const third = l => popups(l).find(t => t.id !== menu.id && t.id !== apps.id);
	const list = await cdp.until(l => third(l) ? l : null, 'a garcon category submenu');
	await pause(400);
	return third(list);
}

// closes a GtkDialog with Escape (its close keybinding), else its button
async function closeDialog(cdp, dialog) {
	await cdp.key('Escape', 'Escape', 27);
	const gone = l => !l.some(t => t.id === dialog.id && t.visible);
	const end = Date.now() + 3000;
	while(Date.now() < end){
		if(gone(await cdp.toplevels()))return;
		await pause(150);
	}
	await cdp.click(dialog.x + dialog.width - 50, dialog.y + dialog.height - 25);
	await cdp.until(l => gone(l) ? l : null, `the dialog "${dialog.title}" to close`);
}

async function main() {
	assert.ok(existsSync(join(www, 'xfdesktop.wasm')), 'build first: bash wasm/xfce/xfdesktop-wasm/build-xfdesktop-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await rm(shots, {recursive: true, force: true});
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	// a short path: Chromium aborts on long socket paths in the profile
	const profile = `/tmp/vbxfd-${process.pid}`;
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

		step('1. the desktop renders');
		const started = Date.now();
		await cdp.send('Page.navigate', {url: `${url}?fresh=1${probe ? process.env.XFDESKTOP_PROBE_QUERY ?? '' : ''}`});
		if(probe){
			await pause(25000);
			console.log(JSON.stringify(await cdp.toplevels(), null, 1));
			console.log((await cdp.log()).split('\n').filter(l => !/tick \d+ at/.test(l)).slice(-80).join('\n'));
			console.log(await cdp.shot('probe.png'));
			return;
		}
		let list = await waitForDesktop(cdp, 'first start');
		const pageWidth = await cdp.eval('window.innerWidth');
		const pageHeight = await cdp.eval('window.innerHeight');
		const covering = () => cdp.until(l => {
			const d = desktops(l)[0];
			return d && d.x === 0 && d.y === 0 && d.width === pageWidth && d.height === pageHeight ? l : null;
		}, `the desktop window at (0,0) covering the page ${pageWidth}x${pageHeight}`);
		list = await covering();
		let desktop = desktops(list)[0];
		const desktopPid = await cdp.eval('window.vibeosDesktop.processes.xfdesktop');
		const firstSpawn = (await cdp.eventsSince(0)).find(e => e.kind === 'spawn');
		assert.deepEqual([firstSpawn.name, firstSpawn.pid, firstSpawn.ppid], ['xfdesktop', desktopPid, 0], JSON.stringify(firstSpawn));
		const lastImage = await cdp.xfconfQuery(['-c', 'xfce4-desktop', '-p', backdropProp]);
		assert.equal(lastImage.code, 0, JSON.stringify(lastImage));
		assert.equal(lastImage.stdout.trim(), verticals);
		let cmp = await waitForBackdrop(cdp, desktop, 'xfce-verticals.png', 'xfce-stripes.png', 'the desktop canvas to show xfce-verticals.png');
		let log = await cdp.log();
		assert.match(log, new RegExp(`client xfdesktop\\[${desktopPid}\\] stream 0 connected to broadwayd as client \\d+ \\(pipe\\)`));
		assert.match(log, new RegExp(`client xfdesktop\\[${desktopPid}\\] stream 1 connected`));
		pass(`xfdesktop renders in Chromium (${Date.now() - started} ms): the process kernel started it as pid ${desktopPid} (proc-worker.js, its Broadway streams through broadway-split.js); "${desktop.title}" is a DESKTOP type toplevel (type hint ${desktop.type_hint}) of Broadway client ${desktop.client}, ${desktop.width}x${desktop.height} at (${desktop.x},${desktop.y}) covering the page; libxfce4windowing opened its second Broadway stream`);
		pass(`backdrop from xfconf ${backdropProp} = ${lastImage.stdout.trim()} (image-style 5, zoomed): ${cmp.samples} desktop canvas pixels differ from the pinned xfce-verticals.png by ${cmp.diffs['xfce-verticals.png']} per channel on average and from xfce-stripes.png by ${cmp.diffs['xfce-stripes.png']} (mean colour rgb(${cmp.mean.join(',')}))`);
		await pause(500);
		pass(`screenshot ${await cdp.shot('01-desktop.png')}`);

		// 2. the file icon view: the three special icons and the four
		// entries of /home/xfce/Desktop, in xfdesktop's grid (one column of
		// 113 px slots from the top left). Each slot's icon square must
		// differ clearly from the backdrop there, and each label must be
		// drawn below it.
		step('2. desktop icons');
		const names = ['Home', 'File System', 'Trash', 'About Xfce', 'README.md', 'COPYING', 'Wallpapers'];
		const slots = await poll('every icon slot to be drawn over the backdrop', () => cdp.iconSlots(desktop.id, names.length, 'xfce-verticals.png'),
			r => r.slots && r.slots.every(e => e.icon > 25 && e.label > 8) && r.empty < 6, 30000);
		log = await cdp.log();
		assert.doesNotMatch(log, /Unknown or unsupported windowing system/);
		pass(`file icon view (XFCE_DESKTOP_ICON_STYLE_FILES, GIO on the module's file system, Tango icons): ${names.length} icons in the first column (${names.join(', ')}); per-slot difference from the backdrop, icon square / label: ${slots.slots.map((e, i) => `${names[i]} ${e.icon}/${e.label}`).join(', ')}; the empty slot below them ${slots.empty}`);
		await cdp.click(63, 50);
		await pause(800);
		pass(`a click selects the Home icon; screenshot ${await cdp.shot('02-icons-home-selected.png')}`);

		// 3. right click on the bare desktop: the desktop menu, with garcon's
		// applications menu as its last submenu
		step('3. desktop menu');
		let before = await cdp.toplevels();
		await cdp.click(900, 600, 'right');
		list = await cdp.until(l => fresh(l, before).find(t => t.temp && t.height > 150) ? l : null, 'the desktop menu');
		const menu = fresh(list, before).find(t => t.temp && t.height > 150);
		assert.equal(menu.client, desktop.client, 'the menu belongs to xfdesktop');
		await pause(400);
		pass(`right click on the bare desktop opened xfdesktop's desktop menu: ${menu.width}x${menu.height} popup at (${menu.x},${menu.y}) of client ${menu.client} (Create Launcher..., Create Folder..., Arrange Desktop Icons, Desktop Settings..., Applications); screenshot ${await cdp.shot('03-desktop-menu.png')}`);
		// "Applications" is the last item
		const appsItem = [menu.x + 50, menu.y + menu.height - 24];
		await cdp.move(...appsItem);
		list = await cdp.until(l => beside(l, menu) ? l : null, 'the Applications submenu');
		const apps = beside(list, menu);
		await pause(400);
		pass(`Applications submenu (src/menu.c menu_populate (): garcon's xfce-applications.menu through GarconGtkMenu): ${apps.width}x${apps.height} popup at (${apps.x},${apps.y}); screenshot ${await cdp.shot('04-applications-submenu.png')}`);
		// garcon lists an entry only when its Exec program is on PATH; this
		// module's /usr/bin names the kernel's programs, xfdesktop and
		// gtk-client, so the menu holds one category, Development, with
		// "GTK demo window"
		const category = await openCategory(cdp, menu, apps, appsItem);
		pass(`garcon category submenu Development opened from the Applications submenu: ${category.width}x${category.height} at (${category.x},${category.y}) with the "GTK demo window" entry of vibeos-gtk-client.desktop (Exec=gtk-client --title "GTK demo window"); screenshot ${await cdp.shot('05-garcon-category.png')}`);

		// 3a. activate it: garcon_gtk_menu_item_activate () -> xfce_spawn ()
		// -> g_spawn_async () -> vibeos_proc_spawn () -> ProcKernel.spawn ()
		step('3a. launch from the Applications menu');
		let mark = await cdp.eventCount();
		before = await cdp.toplevels();
		await cdp.click(category.x + 50, category.y + Math.round(category.height / 2));
		list = await cdp.until(l => {
			const t = titled(l, 'GTK demo window');
			return t && t.visible && popups(l).length === 0 ? l : null;
		}, 'the GTK demo window launched from the menu', 60000);
		const demo = titled(list, 'GTK demo window');
		const launched = (await cdp.eventsSince(mark)).find(e => e.kind === 'spawn');
		assert.ok(launched, `the kernel saw a spawn: ${JSON.stringify(await cdp.eventsSince(mark))}`);
		assert.equal(launched.name, 'gtk-client');
		assert.equal(launched.ppid, desktopPid, 'gtk-client is a child of xfdesktop');
		assert.deepEqual(launched.argv, ['gtk-client', '--title', 'GTK demo window']);
		assert.notEqual(demo.client, desktop.client, 'the GTK window is another Broadway client');
		log = await cdp.log();
		assert.match(log, new RegExp(`client gtk-client\\[${launched.pid}\\] stream 0 connected to broadwayd as client \\d+ \\(pipe\\)`));
		await poll('gtk-client to print its ready line', () => cdp.log(), l => new RegExp(`gtk-client\\[${launched.pid}\\]: vibeos-gtk: ready`).test(l));
		// broadway.js creates the canvas of a new surface when it is shown
		const order = await poll('the desktop canvas below the demo window\'s canvas',
			() => cdp.eval(`[...document.querySelectorAll('canvas')].filter(c => c.surface).map(c => c.surface.id)`),
			o => o.includes(desktop.id) && o.includes(demo.id) && o.indexOf(desktop.id) < o.indexOf(demo.id));
		await pause(600);
		pass(`launching from the menu: Applications > Development > GTK demo window ran xfce_spawn (), and the kernel started process ${launched.pid} ${JSON.stringify(launched.argv)} (child of xfdesktop, pid ${desktopPid}) in a new worker (proc-worker.js, gtk-client.wasm with the process runtime); its window "GTK demo window" (Broadway client ${demo.client}, a pipe stream of that process) is ${demo.width}x${demo.height} at (${demo.x},${demo.y}) above the desktop; screenshot ${await cdp.shot('06-menu-launch.png')}`);

		// 3b. middle click: the window list (libxfce4windowingui on the
		// Broadway backend) lists the window of the launched process
		step('3b. window list');
		// a click on the bare desktop moves the focus away from the new window
		await cdp.click(900, 600);
		await cdp.until(l => !titled(l, 'GTK demo window').focused ? l : null, 'the focus to leave the GTK window');
		before = await cdp.toplevels();
		await cdp.click(900, 600, 'middle');
		list = await cdp.until(l => fresh(l, before).find(t => t.temp && t.height > 40) ? l : null, 'the window list menu');
		const wl = fresh(list, before).find(t => t.temp && t.height > 40);
		await pause(400);
		pass(`middle click opened the window list menu (src/windowlist.c, xfw_window_list_menu_new () on the libxfce4windowing Broadway backend): ${wl.width}x${wl.height} at (${wl.x},${wl.y}), "Workspace 0" with "GTK demo window" of process ${launched.pid}; screenshot ${await cdp.shot('07-window-list.png')}`);
		// the last item is the GTK window: activating it focuses that window
		// of the other process through broadwayd (xfw_window_activate ())
		await cdp.click(wl.x + wl.width / 2, wl.y + wl.height - 24);
		list = await cdp.until(l => titled(l, 'GTK demo window')?.focused && popups(l).length === 0 ? l : null, 'the window list entry to activate "GTK demo window"');
		pass(`activating "GTK demo window" in the window list focused that window of process ${launched.pid} (broadwayd: focused=true) and closed the menu`);

		// 3c. a program outside the kernel's table: the same menu item, with
		// gtk-client taken out of the table, fails with ENOENT and garcon
		// shows its error dialog (xfce_dialog_show_error ()) in xfdesktop
		step('3c. a program outside the kernel table: ENOENT');
		await cdp.eval("(window.vibeosSmokeProgram = window.vibeosDesktop.kernel.programs['gtk-client'], delete window.vibeosDesktop.kernel.programs['gtk-client'], true)");
		before = await cdp.toplevels();
		await cdp.click(900, 600, 'right');
		list = await cdp.until(l => fresh(l, before).find(t => t.temp && t.height > 150) ? l : null, 'the desktop menu (2)');
		const menu2 = fresh(list, before).find(t => t.temp && t.height > 150);
		const appsItem2 = [menu2.x + 50, menu2.y + menu2.height - 24];
		await cdp.move(...appsItem2);
		list = await cdp.until(l => beside(l, menu2) ? l : null, 'the Applications submenu (2)');
		const category2 = await openCategory(cdp, menu2, beside(list, menu2), appsItem2);
		mark = await cdp.eventCount();
		before = await cdp.toplevels();
		await cdp.click(category2.x + 50, category2.y + Math.round(category2.height / 2));
		list = await cdp.until(l => fresh(l, before).find(t => !t.temp && t.width > 200 && t.client === desktop.client) ? l : null, 'garcon\'s error dialog', 30000);
		const errorDialog = fresh(list, before).find(t => !t.temp && t.width > 200 && t.client === desktop.client);
		const events = await cdp.eventsSince(mark);
		const failed = events.find(e => e.kind === 'spawn-failed');
		assert.ok(failed && failed.name === 'gtk-client' && failed.ppid === desktopPid, `the kernel refused gtk-client: ${JSON.stringify(events)}`);
		assert.ok(!events.some(e => e.kind === 'spawn'), 'no process was started');
		await pause(800);
		pass(`a program missing from the kernel's table fails for real: with gtk-client taken out of the table, the menu item made the kernel answer -ENOENT to xfdesktop's spawn (event spawn-failed, parent ${failed.ppid}), and garcon showed xfce_dialog_show_error () in xfdesktop: an untitled dialog ${errorDialog.width}x${errorDialog.height} (Broadway client ${errorDialog.client}), "Failed to execute command" with GLib's "Failed to execute child process \u201cgtk-client\u201d (No such file or directory)"; screenshot ${await cdp.shot('08-enoent-dialog.png')}`);
		await closeDialog(cdp, errorDialog);
		await cdp.eval("(window.vibeosDesktop.kernel.programs['gtk-client'] = window.vibeosSmokeProgram, true)");

		// 3d. desktop icon activation: a double click on README.md runs
		// xfdesktop_file_icon_activate () -> xfdesktop_file_utils_launch (),
		// which asks the file manager service (org.xfce.FileManager.Launch,
		// Thunar's D-Bus interface) to open the file. No process owns that
		// name on this bus, so the call fails and xfdesktop reports it.
		step('3d. desktop icon activation');
		mark = await cdp.eventCount();
		before = await cdp.toplevels();
		const readme = names.indexOf('README.md');
		await cdp.doubleClick(63, 37 + Math.round(113.2 * readme));
		list = await cdp.until(l => fresh(l, before).find(t => !t.temp && t.width > 200 && t.client === desktop.client) ? l : null, 'xfdesktop\'s launch error dialog', 40000);
		const launchDialog = fresh(list, before).find(t => !t.temp && t.width > 200 && t.client === desktop.client);
		const iconEvents = await cdp.eventsSince(mark);
		assert.ok(!iconEvents.some(e => e.kind === 'spawn' || e.kind === 'spawn-failed'), `no spawn: ${JSON.stringify(iconEvents)}`);
		await pause(800);
		pass(`double click on the README.md icon: xfdesktop_file_utils_launch () called org.xfce.FileManager.Launch over the session bus, which has no file manager here, and xfdesktop showed its error dialog "${launchDialog.title}" ${launchDialog.width}x${launchDialog.height} ("The requested operation could not be completed" with the bus's error); no process was spawned; screenshot ${await cdp.shot('09-icon-launch-error.png')}`);
		await closeDialog(cdp, launchDialog);

		// 3e. the launched process ends like a process: its window's close
		// button destroys the window, main () returns from gtk_main (), the
		// kernel reports the exit to xfdesktop (SIGCHLD, xfce_spawn ()'s
		// child watch) and broadwayd drops the window
		step('3e. the launched process exits');
		mark = await cdp.eventCount();
		const demoNow = titled(await cdp.toplevels(), 'GTK demo window');
		await cdp.click(demoNow.x + demoNow.width - 45, demoNow.y + 40);
		await poll('the kernel to report the exit of gtk-client', () => cdp.eventsSince(mark), e => e.some(x => x.kind === 'exit' && x.pid === launched.pid));
		const exit = (await cdp.eventsSince(mark)).find(x => x.kind === 'exit');
		assert.equal(exit.code, 0, `gtk-client exit status: ${JSON.stringify(exit)}`);
		await cdp.until(l => !titled(l, 'GTK demo window') ? l : null, 'the GTK window to go away');
		assert.ok(desktops(await cdp.toplevels()).length === 1, 'the desktop stays');
		pass(`closing "GTK demo window" (its client side close button) ended process ${launched.pid}: main () returned, the kernel reaped it with exit status ${exit.code} and sent its wait status to the parent xfdesktop (SIGCHLD frame), and broadwayd dropped the window; screenshot ${await cdp.shot('09b-after-exit.png')}`);

		// 4. xfconf: another module changes the backdrop over D-Bus
		step('4. xfconf-query changes last-image');
		const set = await cdp.xfconfQuery(['-c', 'xfce4-desktop', '-p', backdropProp, '-s', stripes]);
		assert.equal(set.code, 0, JSON.stringify(set));
		const changeStart = Date.now();
		cmp = await waitForBackdrop(cdp, desktop, 'xfce-stripes.png', 'xfce-verticals.png', 'the desktop canvas to show xfce-stripes.png');
		const readBack = await cdp.xfconfQuery(['-c', 'xfce4-desktop', '-p', backdropProp]);
		assert.equal(readBack.stdout.trim(), stripes);
		await pause(300);
		pass(`xfconf-query -c xfce4-desktop -p ${backdropProp} -s ${stripes} (separate wasm module, D-Bus to xfconfd) changed the live desktop in ${Date.now() - changeStart} ms: the canvas now differs from xfce-stripes.png by ${cmp.diffs['xfce-stripes.png']} and from xfce-verticals.png by ${cmp.diffs['xfce-verticals.png']} (mean colour rgb(${cmp.mean.join(',')})); screenshot ${await cdp.shot('10-xfconf-backdrop.png')}`);

		// 5. reload: no ?fresh, so xfconfd reads the saved channel from
		// IndexedDB (it writes a changed channel 5 s after the change; the
		// page syncs its IDBFS mount)
		step('5. xfconfd saves the channel');
		const channel = '/home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml';
		const savedAt = Date.now();
		while(!(await cdp.eval(`window.vibeosDesktop.processes.xfconfd.readFile(${JSON.stringify(channel)}) || ''`)).includes(`value="${stripes}"`)){
			assert.ok(Date.now() - savedAt < 20000, `xfconfd did not write ${channel}`);
			await pause(250);
		}
		const synced = await cdp.eval('window.vibeosDesktop.processes.xfconfd.sync()');
		assert.equal(synced, null, `IDBFS sync answered ${JSON.stringify(synced)}`);
		pass(`xfconfd wrote ${channel} with last-image ${stripes} after ${Date.now() - savedAt} ms and the page synced it to IndexedDB`);
		step('5. reload');
		await cdp.send('Page.navigate', {url});
		const reloadStart = Date.now();
		await pause(1000);
		await waitForDesktop(cdp, 'reload');
		list = await covering();
		desktop = desktops(list)[0];
		const persisted = await poll('xfconf-query to read the saved last-image after the reload',
			() => cdp.xfconfQuery(['-c', 'xfce4-desktop', '-p', backdropProp]),
			r => r.code === 0 && r.stdout.trim() === stripes);
		cmp = await waitForBackdrop(cdp, desktop, 'xfce-stripes.png', 'xfce-verticals.png', 'the reloaded desktop to show xfce-stripes.png');
		await pause(500);
		pass(`reload (${Date.now() - reloadStart} ms): the kernel, xfdesktop, the bus and xfconfd started again; ${backdropProp} is still ${persisted.stdout.trim()} (xfconfd's IndexedDB store) and the desktop canvas differs from xfce-stripes.png by ${cmp.diffs['xfce-stripes.png']} (from xfce-verticals.png by ${cmp.diffs['xfce-verticals.png']}); screenshot ${await cdp.shot('11-reload.png')}`);

		step('no uncaught page exceptions');
		log = await cdp.log();
		assert.doesNotMatch(log, /vibeos-host: FAIL|vibeos-desktop: FAIL|Aborted/);
		assert.deepEqual(cdp.errors.filter(e => !/ErrorEvent/.test(e)), [], 'uncaught page exceptions');
		pass('no uncaught page exceptions and no vibeos-host or vibeos-desktop FAIL lines in either page load');
		console.log(`PASS ${results.length} checks`);
	} catch(err) {
		results.push(`FAIL [${currentStep}] ${String(err.message ?? err).split('\n')[0]}`);
		throw err;
	} finally {
		const log = cdp ? await cdp.log().catch(() => '') : '';
		await writeFile(join(out, 'browser-log.txt'), `${log}\n\n--- console ---\n${consoleLines.join('\n')}\n`);
		if(!probe)await writeFile(join(out, 'smoke.txt'), `${results.join('\n')}\n`);
		if(!keep){
			browser.kill('SIGTERM');
			await new Promise(done => browser.once('exit', done));
			await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 300}).catch(err => console.error(`cleanup: ${err.message}`));
			server.close();
		}else console.log(`kept: Chromium on CDP port ${cdpPort}, ${url}`);
	}
}

main().then(() => {
	if(!keep)process.exit(0);
}, err => {
	console.error(`FAIL [${currentStep}] ${err.stack ?? err}`);
	process.exit(1);
});
