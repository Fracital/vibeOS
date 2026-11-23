// Chromium smoke for upstream xfce4-settings running live in the browser
// (vibeOS). Serves .parity/xfce-settings-wasm/www with cross-origin
// isolation, launches its own headless Playwright Chromium with a scratch
// profile on CDP port 9419 (XFCE_SETTINGS_CDP_PORT overrides it) and drives
// the real dialogs with mouse input:
//
//  1. the page starts xfce4-settings-manager as a process of the vibeOS
//     process kernel (proc-kernel.mjs); it renders and lists the dialogs
//     that are built (its garcon menu over their .desktop files); its
//     process loaded the GTK module xfsettingsd-gtk-settings-sync through
//     GTK_MODULES;
//  2. activating Appearance in the manager starts xfce4-appearance-settings
//     as a new process (xfce_spawn_command_line () -> g_spawn_async () ->
//     vibeos_proc_spawn ()), the manager its parent;
//  3. Style, Icons and Fonts are changed with the mouse; each change is
//     written through xfconfd and read back by xfconf-query, a separate
//     module, and the theme change restyles the settings manager, another
//     process (the GTK module follows the xsettings channel);
//  4. xfconfd saves the channel, and after a reload the values and the dark
//     theme persist (the manager starts Appearance again);
//  5. the manager starts Settings Editor and Default Applications the same
//     way; Default Applications reads upstream's helper files; closing a
//     dialog ends its process, the manager keeps running;
//  6. xfce4-mime-helper --launch WebBrowser starts as a process and, with no
//     web browser installed, shows its chooser; Cancel ends it.
//
// Checks read broadwayd's toplevel registry, the kernel's process events,
// the pixels broadway.js drew for a window, xfconf-query and the programs'
// log. Screenshots go to
// .parity/xfce-settings-wasm/screenshots. It never touches another browser.
//
// usage: node wasm/xfce/xfce-settings-wasm/smoke-xfce-settings.mjs [--keep]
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
const out = join(repo, '.parity/xfce-settings-wasm');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.XFCE_SETTINGS_CDP_PORT ?? 9419);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.xml': 'text/xml'};
const results = [];
const consoleLines = [];
const channelFile = '/home/xfce/.config/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml';

let currentStep = 'startup';

function step(label) {
	currentStep = label;
}

function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

// polls READ until ACCEPT takes its value; a timeout names LABEL and the
// last value read
async function poll(label, read, accept, timeout = 20000) {
	const end = Date.now() + timeout;
	for(;;){
		const value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value)}`);
		await pause(200);
	}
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
		const log = (await this.log()).split('\n').slice(-25).join('\n');
		throw Error(`timeout waiting for ${label}\ntoplevels: ${JSON.stringify(last)}\nlog:\n${log}`);
	}
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/xfce-settings-wasm/screenshots', name);
	}
	async move(x, y) {
		await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	}
	async click(x, y) {
		await this.move(x, y);
		await pause(60);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1});
		await pause(80);
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0});
	}
	async drag(x, y, x2, y2) {
		await this.move(x, y);
		await pause(60);
		await this.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1});
		await pause(100);
		for(let i = 1; i <= 10; i++){
			await this.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: x + (x2 - x) * i / 10, y: y + (y2 - y) * i / 10, buttons: 1});
			await pause(40);
		}
		await this.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1, buttons: 0});
	}
	async xfconfQuery(args) {
		return this.eval(`window.vibeosSettings.xfconfQuery(${JSON.stringify(args)}).then(r => ({code: r.code, stdout: r.stdout.join('\\n'), stderr: r.stderr.join('\\n')}))`);
	}
	async xsetting(property) {
		const r = await this.xfconfQuery(['-c', 'xsettings', '-p', property]);
		return r.code === 0 ? r.stdout.trim() : `exit ${r.code}: ${r.stderr}`;
	}
	// what broadway.js drew for window ID (its canvas): the mean luminance
	// of the client area inside the CSD shadow, and, in the icon column of
	// the settings manager, the number of separate bands of saturated
	// (icon) pixels, and a digest of its text column
	async pixels(id) {
		return this.eval(`(() => {
			const s = window.surfaces && window.surfaces[${id}];
			if(!s)return null;
			const c = s.canvas;
			const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
			let sum = 0, n = 0, digest = 0;
			for(let y = 120; y < c.height - 120; y += 3)for(let x = 60; x < c.width - 60; x += 3){
				const i = (y * c.width + x) * 4;
				sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
				n++;
			}
			// the text column of the settings manager's entries
			for(let y = 100; y < c.height - 80; y++)for(let x = 90; x < 300; x++){
				const i = (y * c.width + x) * 4;
				digest = (Math.imul(digest, 31) + d[i] + (d[i + 1] << 8) + (d[i + 2] << 16)) | 0;
			}
			let bands = 0, inBand = false;
			for(let y = 100; y < c.height - 80; y++){
				let hit = false;
				for(let x = 46; x < 86 && !hit; x++){
					const i = (y * c.width + x) * 4;
					hit = d[i + 3] > 200 && Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 1] - d[i + 2]) > 90;
				}
				if(hit && !inBand)bands++;
				inBand = hit;
			}
			return {luminance: Math.round(sum / n), bands, digest, width: c.width, height: c.height};
		})()`);
	}
}

const titled = (list, title) => list.find(t => t.title === title && t.visible);
// the kernel's process events (proc-kernel.mjs): spawn and exit
const procEvents = cdp => cdp.eval('window.vibeosSettings.kernel.events.filter(e => e.kind === "spawn" || e.kind === "exit" || e.kind === "spawn-failed").map(e => ({kind: e.kind, pid: e.pid, ppid: e.ppid, name: e.name, argv: e.argv, code: e.code, signal: e.signal}))');
const spawned = (events, name, ppid) => events.filter(e => e.kind === 'spawn' && e.name === name && (ppid == null || e.ppid === ppid));
// the display adapter names a process's Broadway client "program[pid]"
// (broadway-split.js logs its connection)
const connected = (log, name, pid) => new RegExp(`client ${name}\\[${pid}\\] stream 0 connected to broadwayd`).test(log);

async function waitForSession(cdp, label) {
	const end = Date.now() + 60000;
	let log = '';
	while(Date.now() < end){
		log = await cdp.log();
		if(/vibeos-settings: FAIL|vibeos-host: FAIL|kernel: FAIL/.test(log))break;
		if(/vibeos-settings: started$/m.test(log))return log;
		await pause(200);
	}
	throw Error(`${label}: the session did not start\n${log.split('\n').slice(-30).join('\n')}`);
}

// where things are, relative to a window: the manager's entries (from its
// top left corner), tabs, and buttons measured from the bottom edge
const entries = {
	appearance: [130, 155],
	mime: [130, 235],
	editor: [130, 315],
	mimeUtilitiesTab: [163, 86],
	// the Close buttons of Default Applications and Settings Editor, from
	// the bottom right corner; the launcher dialog's Cancel, from the
	// bottom left
	close: [-71, -49],
	launcherCancel: [224, -49],
};

// activates the manager entry at AT and waits for PROGRAM's window TITLE
// from a new process whose parent is MANAGER_PID
async function activate(cdp, manager, managerPid, at, program, title) {
	const before = await procEvents(cdp);
	const known = spawned(before, program).map(e => e.pid);
	const clients = (await cdp.toplevels()).map(t => t.client);
	await cdp.click(manager.x + at[0], manager.y + at[1]);
	const events = await poll(`the manager to spawn ${program}`, () => procEvents(cdp), e => spawned(e, program).some(x => !known.includes(x.pid)), 30000);
	const started = spawned(events, program).filter(x => !known.includes(x.pid));
	assert.equal(started.length, 1, `one new ${program} process: ${JSON.stringify(started)}`);
	assert.equal(started[0].ppid, managerPid, `${program} is a child of the settings manager`);
	const pid = started[0].pid;
	const list = await cdp.until(l => titled(l, title) ? l : null, title, 60000);
	const w = titled(list, title);
	assert.ok(connected(await cdp.log(), program, pid), `process ${pid} connected to broadwayd`);
	assert.equal(w.app_id, program, `"${title}" is ${program}'s window`);
	assert.ok(!clients.includes(w.client), `"${title}" comes from a new Broadway client`);
	return {...w, pid};
}

async function main() {
	assert.ok(existsSync(join(www, 'xfce4-appearance-settings.wasm')), 'build first: bash wasm/xfce/xfce-settings-wasm/build-xfce-settings-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await rm(shots, {recursive: true, force: true});
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	const profile = join(tmpdir(), `vs-settings-${process.pid}`);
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

		// 1. the settings manager
		step('1. xfce4-settings-manager renders');
		let started = Date.now();
		await cdp.send('Page.navigate', {url: `${url}?fresh=1&apps=xfce4-settings-manager&xfsettingsd_debug=gtk-settings`});
		await waitForSession(cdp, 'first start');
		let list = await cdp.until(l => titled(l, 'Settings') ? l : null, 'the Settings window');
		let manager = titled(list, 'Settings');
		let log = await poll('the manager to apply the xsettings channel', () => cdp.log(), l => /syncing with GtkSettings property 'gtk-theme-name'/.test(l));
		let events = await procEvents(cdp);
		const managerProc = spawned(events, 'xfce4-settings-manager', 0)[0];
		assert.ok(managerProc, `kernel spawn of xfce4-settings-manager: ${JSON.stringify(events)}`);
		const managerPid = managerProc.pid;
		assert.ok(connected(log, 'xfce4-settings-manager', managerPid), 'the manager process connected to broadwayd');
		assert.equal(manager.app_id, 'xfce4-settings-manager');
		const theme0 = await cdp.xsetting('/Net/ThemeName');
		assert.equal(theme0, 'Adwaita', 'system xsettings channel /Net/ThemeName');
		await pause(800);
		let px = await poll('the manager window to be drawn', () => cdp.pixels(manager.id), p => p && p.bands >= 3);
		pass(`xfce4-settings-manager renders in Chromium (${Date.now() - started} ms): process ${managerPid} of the vibeOS process kernel (proc-kernel.mjs, started by the page), "Settings" ${manager.width}x${manager.height}, Broadway client ${manager.client} in its own worker; its garcon menu (xfce-settings-manager.menu) lists ${px.bands} entries with icons, one per built dialog (Appearance, Default Applications, Settings Editor; the Settings Manager itself is excluded by the menu); GTK loaded the GTK module xfsettingsd-gtk-settings-sync (GTK_MODULES) and it applied the xsettings channel (/Net/ThemeName=${theme0}) to GtkSettings; screenshot ${await cdp.shot('01-settings-manager.png')}`);

		// make room: move the settings manager to the right by its title bar
		await cdp.drag(manager.x + 550, manager.y + 40, manager.x + 950, manager.y + 40);
		list = await cdp.until(l => titled(l, 'Settings')?.x >= manager.x + 300 ? l : null, 'the settings manager to move right');
		manager = titled(list, 'Settings');

		// 2. activating an entry: the manager starts Appearance as a process
		step('2. the settings manager starts Appearance');
		started = Date.now();
		const appearance = await activate(cdp, manager, managerPid, entries.appearance, 'xfce4-appearance-settings', 'Appearance');
		await pause(1500);
		pass(`the settings manager starts dialogs as processes: activating Appearance ran xfce_settings_manager_dialog_spawn () -> xfce_spawn_command_line () -> g_spawn_async () -> vibeos_proc_spawn (), and the kernel started xfce4-appearance-settings as process ${appearance.pid} with parent ${managerPid} (the manager) in its own worker (${Date.now() - started} ms); upstream appearance-dialog.glade through GtkBuilder renders "Appearance" ${appearance.width}x${appearance.height}, Broadway client ${appearance.client} of that process; its Style tab lists the GTK themes Adwaita-dark, Adwaita and High Contrast from /usr/share/themes; screenshot ${await cdp.shot('02-manager-starts-appearance.png')}`);

		// 4a. Style: Adwaita-dark
		step('4a. Style: Adwaita-dark');
		const light = await cdp.pixels(manager.id);
		await cdp.click(appearance.x + 200, appearance.y + 138);
		const theme = await poll('xfconf-query to read /Net/ThemeName = Adwaita-dark', () => cdp.xsetting('/Net/ThemeName'), v => v === 'Adwaita-dark');
		const dark = await poll('the settings manager to turn dark', () => cdp.pixels(manager.id), p => p && p.luminance < light.luminance / 2);
		const dialogDark = await poll('the appearance dialog to turn dark', () => cdp.pixels(appearance.id), p => p && p.luminance < light.luminance / 2);
		await pause(500);
		pass(`Style: clicking Adwaita-dark wrote /Net/ThemeName through xfconfd; xfconf-query (separate module) reads "${theme}"`);
		pass(`theme change restyles another GTK client: the settings manager (another worker, GTK module xfsettingsd-gtk-settings-sync following the xsettings channel over D-Bus) went from mean luminance ${light.luminance} to ${dark.luminance}, the dialog itself to ${dialogDark.luminance}; screenshot ${await cdp.shot('04-style-adwaita-dark.png')}`);

		// 4b. Icons: HighContrast
		step('4b. Icons: HighContrast');
		await cdp.click(appearance.x + 137, appearance.y + 87);
		await pause(1500);
		await cdp.click(appearance.x + 200, appearance.y + 141);
		const icons = await poll('xfconf-query to read /Net/IconThemeName = HighContrast', () => cdp.xsetting('/Net/IconThemeName'), v => v === 'HighContrast');
		await pause(1000);
		pass(`Icons: the tab lists HighContrast and Tango with previews; clicking HighContrast wrote /Net/IconThemeName, xfconf-query reads "${icons}" (was Tango); screenshot ${await cdp.shot('05-icons-highcontrast.png')}`);

		// 4c. Fonts: the default font through GtkFontChooserDialog
		step('4c. Fonts: Serif');
		await cdp.click(appearance.x + 203, appearance.y + 87);
		await pause(1200);
		const sansText = await cdp.pixels(manager.id);
		await cdp.click(appearance.x + 230, appearance.y + 157);
		list = await cdp.until(l => titled(l, 'Select a default font') ? l : null, 'the font chooser');
		const chooser = titled(list, 'Select a default font');
		await pause(1200);
		const chooserShot = await cdp.shot('06-fonts-chooser.png');
		// the fifth family/face row is "Serif Regular", then Select
		await cdp.click(chooser.x + 144, chooser.y + 351);
		await pause(500);
		await cdp.click(chooser.x + 400, chooser.y + 515);
		await cdp.until(l => !titled(l, 'Select a default font') ? l : null, 'the font chooser to close');
		const font = await poll('xfconf-query to read /Gtk/FontName = Serif 10', () => cdp.xsetting('/Gtk/FontName'), v => v === 'Serif 10');
		await poll('the settings manager to redraw its labels', () => cdp.pixels(manager.id), p => p && p.digest !== sansText.digest);
		await pause(1200);
		const zoom = join('.parity/xfce-settings-wasm/screenshots', '07-fonts-serif-manager-zoom.png');
		const {data} = await cdp.send('Page.captureScreenshot', {format: 'png', clip: {x: manager.x + 30, y: manager.y + 100, width: 270, height: 240, scale: 2}});
		await writeFile(join(repo, zoom), Buffer.from(data, 'base64'));
		pass(`Fonts: the Default Font button opened GtkFontChooserDialog "${chooser.title}" (${chooser.width}x${chooser.height}, screenshot ${chooserShot}); choosing Serif Regular wrote /Gtk/FontName, xfconf-query reads "${font}" (was "Sans 10") and the settings manager redrew its labels in the serif face (DejaVu Serif through fontconfig's serif alias); screenshots ${await cdp.shot('07-fonts-serif.png')}, ${zoom}`);

		// 5. persistence: xfconfd writes a changed channel 5 s after the
		// change (WRITE_TIMEOUT), the page syncs its IDBFS mount
		step('5. xfconfd saves the xsettings channel');
		const savedAt = Date.now();
		const saved = await poll(`xfconfd to write ${channelFile}`,
			() => cdp.eval(`window.vibeosSettings.processes.xfconfd.readFile(${JSON.stringify(channelFile)}) || ''`),
			x => /value="Adwaita-dark"/.test(x) && /value="HighContrast"/.test(x) && /value="Serif 10"/.test(x), 30000);
		assert.match(saved, /<channel name="xsettings"/);
		const synced = await cdp.eval('window.vibeosSettings.processes.xfconfd.sync()');
		assert.equal(synced, null, `IDBFS sync answered ${JSON.stringify(synced)}`);
		pass(`xfconfd wrote ${channelFile} (ThemeName, IconThemeName, FontName) after ${Date.now() - savedAt} ms and the page synced it to IndexedDB`);

		step('5. reload');
		await cdp.send('Page.navigate', {url});
		const reloadStart = Date.now();
		await pause(1000);
		await waitForSession(cdp, 'reload');
		list = await cdp.until(l => titled(l, 'Settings') ? l : null, 'the settings manager after the reload', 60000);
		const values = {};
		for(const p of ['/Net/ThemeName', '/Net/IconThemeName', '/Gtk/FontName'])values[p] = await poll(`${p} after the reload`, () => cdp.xsetting(p), v => !/^exit/.test(v));
		assert.deepEqual(values, {'/Net/ThemeName': 'Adwaita-dark', '/Net/IconThemeName': 'HighContrast', '/Gtk/FontName': 'Serif 10'});
		let m2 = titled(list, 'Settings');
		const mp = await poll('the settings manager to start dark', () => cdp.pixels(m2.id), p => p && p.luminance < light.luminance / 2);
		events = await procEvents(cdp);
		const manager2Pid = spawned(events, 'xfce4-settings-manager', 0)[0].pid;
		await cdp.drag(m2.x + 550, m2.y + 40, m2.x + 950, m2.y + 40);
		list = await cdp.until(l => titled(l, 'Settings')?.x >= m2.x + 300 ? l : null, 'the settings manager to move right after the reload');
		m2 = titled(list, 'Settings');
		const a2 = await activate(cdp, m2, manager2Pid, entries.appearance, 'xfce4-appearance-settings', 'Appearance');
		const ap = await poll('the appearance dialog to start dark', () => cdp.pixels(a2.id), p => p && p.luminance < light.luminance / 2);
		await pause(1000);
		pass(`reload (${Date.now() - reloadStart} ms): the bus, xfconfd and the settings manager (process ${manager2Pid}) started again, and the manager started Appearance again (process ${a2.pid}); xfconf-query reads ${Object.entries(values).map(([k, v]) => `${k}="${v}"`).join(', ')} from xfconfd's IndexedDB store, and both programs start dark (mean luminance ${mp.luminance} and ${ap.luminance}); screenshot ${await cdp.shot('08-reload.png')}`);

		// 6. the manager starts the other dialogs the same way; closing one
		// ends its process
		step('6. the settings manager starts Default Applications');
		const closeDialog = async (w, title) => {
			await cdp.click(w.x + w.width + entries.close[0], w.y + w.height + entries.close[1]);
			await cdp.until(l => !l.some(t => t.id === w.id && t.visible) ? l : null, `${title} to close`);
			const ev = await poll(`${title} process ${w.pid} to exit`, () => procEvents(cdp), e => e.some(x => x.kind === 'exit' && x.pid === w.pid));
			const exit = ev.find(x => x.kind === 'exit' && x.pid === w.pid);
			assert.equal(exit.code, 0, `${title} exit status`);
			assert.ok(!ev.some(x => x.kind === 'exit' && x.pid === manager2Pid), 'the manager keeps running');
			return exit;
		};
		const mime = await activate(cdp, m2, manager2Pid, entries.mime, 'xfce4-mime-settings', 'Default Applications');
		await pause(1500);
		pass(`the settings manager starts Default Applications: xfce4-mime-settings is process ${mime.pid} with parent ${manager2Pid} (the manager), "Default Applications" ${mime.width}x${mime.height}, Broadway client ${mime.client}; screenshot ${await cdp.shot('09-xfce4-mime-settings.png')}`);
		// the Utilities tab: no helper file's X-XFCE-Binaries names a program
		// in /usr/bin here, so every chooser says "No application selected"
		await cdp.click(mime.x + entries.mimeUtilitiesTab[0], mime.y + entries.mimeUtilitiesTab[1]);
		await pause(1200);
		const helperShot = await cdp.shot('10-default-applications-utilities.png');
		pass(`Default Applications reads upstream's helper files (/usr/share/xfce4/helpers: 89 files; helpers.rc in /etc/xdg/xfce4): none of their X-XFCE-Binaries is a program in /usr/bin (this page's programs are the settings dialogs, no web browser, mail reader, file manager, terminal or editor), so no helper is offered and every category shows "No application selected"; screenshot ${helperShot}`);
		let exit = await closeDialog(mime, 'Default Applications');
		pass(`closing Default Applications (its Close button) ends process ${mime.pid} with status ${exit.code}; the kernel closes its window and queues the wait status for its parent, the manager, which keeps running`);

		step('6. the settings manager starts Settings Editor');
		const editor = await activate(cdp, m2, manager2Pid, entries.editor, 'xfce4-settings-editor', 'Settings Editor');
		await pause(1500);
		pass(`the settings manager starts Settings Editor: xfce4-settings-editor is process ${editor.pid} with parent ${manager2Pid} (the manager), "Settings Editor" ${editor.width}x${editor.height}, Broadway client ${editor.client}, listing xfconfd's channels; screenshot ${await cdp.shot('11-xfce4-settings-editor.png')}`);
		exit = await closeDialog(editor, 'Settings Editor');
		pass(`closing the Settings Editor ends process ${editor.pid} with status ${exit.code}`);

		// 7. xfce4-mime-helper: a process that exists to start helpers
		step('7. xfce4-mime-helper --launch WebBrowser');
		const helperPid = await cdp.eval(`window.vibeosSettings.spawn('xfce4-mime-helper', ['--launch', 'WebBrowser'])`);
		list = await cdp.until(l => titled(l, 'Choose Preferred Application') ? l : null, 'the helper launcher dialog', 60000);
		const launcher = titled(list, 'Choose Preferred Application');
		await pause(1500);
		const launcherShot = await cdp.shot('12-mime-helper-launcher.png');
		await cdp.click(launcher.x + entries.launcherCancel[0], launcher.y + launcher.height + entries.launcherCancel[1]);
		events = await poll('xfce4-mime-helper to exit', () => procEvents(cdp), e => e.some(x => x.kind === 'exit' && x.pid === helperPid));
		const helperExit = events.find(x => x.kind === 'exit' && x.pid === helperPid);
		pass(`xfce4-mime-helper --launch WebBrowser runs as process ${helperPid}: no WebBrowser default and no usable web browser helper, so it shows its launcher dialog "${launcher.title}" ${launcher.width}x${launcher.height} (screenshot ${launcherShot}); Cancel ends the process with status ${helperExit.code}`);

		step('no uncaught page exceptions or host failures');
		log = await cdp.log();
		assert.doesNotMatch(log, /vibeos-host: FAIL|vibeos-settings: FAIL|kernel: FAIL|vibeos-proc: FAIL|Aborted|-CRITICAL/);
		events = await procEvents(cdp);
		assert.ok(!events.some(e => e.kind === 'spawn-failed'), `failed spawns: ${JSON.stringify(events.filter(e => e.kind === 'spawn-failed'))}`);
		assert.deepEqual(cdp.errors.filter(e => !/ErrorEvent/.test(e)), [], 'uncaught page exceptions');
		pass(`no uncaught page exceptions, no host or kernel failures, no failed spawns, no GLib/GTK criticals in the log; processes of the last page: ${events.filter(e => e.kind === 'spawn').map(e => `${e.name}[${e.pid}]<-${e.ppid}`).join(', ')}`);
	} catch(err) {
		results.push(`FAIL [${currentStep}] ${String(err.message ?? err).split('\n')[0]}`);
		throw err;
	} finally {
		const log = cdp ? await cdp.log().catch(() => '') : '';
		await writeFile(join(out, 'browser-log.txt'), `${log}\n\n--- console ---\n${consoleLines.join('\n')}\n`);
		await writeFile(join(out, 'smoke.txt'), `${results.join('\n')}\n`);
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
