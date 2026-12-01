// Behavior differential: the same user actions on the wasm xfce4-about
// (?native-about=0) and the JS port (default URL) of one build, comparing
// what a user or another program can observe: process wait status, kernel
// spawns, stdout/stderr bytes, ~/.config/xfce4/help.rc, clipboard writes,
// and which windows exist. Spawns count the About process's descendants
// and xfce-open (the JS port's help launch reports parent 0, see
// PORT_STATUS.md); the shared desktop runtime's helpers are not the
// program's. Pixels are not compared here (compare-real-session.mjs).
//
// QUERY_BROWSER=Chromium|Firefox, QUERY_DIST=<built dist> (default dist).
// Firefox runs headed: VIBEOS_FIREFOX_HEADED=1 under xvfb-run -a.
// Optional QUERY_OUT=<dir> for the JSON results (default .parity).
import {createServer} from 'node:http';
import {createReadStream, mkdirSync, writeFileSync} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve, extname, join} from 'node:path';
import {createServer as createTCP} from 'node:net';
import assert from 'node:assert/strict';
import {launchBrowser, openPage, pause} from '../../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../../tooling/xfwm-firefox-bidi.mjs';

const browser = process.env.QUERY_BROWSER;
assert.ok(['Chromium', 'Firefox'].includes(browser));
const root = resolve(process.env.QUERY_DIST ?? 'dist');
const outDir = resolve(process.env.QUERY_OUT ?? '.parity');
mkdirSync(outDir, {recursive: true});
const mime = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.data':'application/octet-stream','.gz':'application/octet-stream'};
const server = createServer(async (req, res) => {
	res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
	res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
	res.setHeader('Cache-Control', 'no-store');
	try {
		let file = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
		if (!file.startsWith(root + '/') && file !== root) throw Error('bad path');
		let s = await stat(file);
		if (s.isDirectory()) { file = resolve(file, 'index.html'); s = await stat(file); }
		res.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream');
		res.setHeader('Content-Length', s.size);
		createReadStream(file).pipe(res);
	} catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const site = 'http://127.0.0.1:' + server.address().port;
async function freePort() {
	const s = createTCP(); await new Promise(r => s.listen(0, '127.0.0.1', r));
	const p = s.address().port; await new Promise(r => s.close(r));
	return p === 4321 || p === 9357 ? freePort() : p;
}

const title = 'About the Xfce Desktop Environment';
// Points on the wasm window, measured from its outer frame at 1x on the
// default theme (GtkBuilder layout of xfce4-about-dialog.glade).
const wasmAt = {
	About: [48, 55], Credits: [122, 55], Copyright: [208, 55], logo: [275, 100],
	link: [245, 341], help: [44, 610], close: [505, 610],
	GPL: [190, 563], LGPL: [275, 563], BSD: [360, 563], copyrightText: [235, 165],
};
const wasmMenu = {'Open Link': [64, 17], 'Copy Link Address': [90, 42], 'Select All': [61, 118], Copy: [47, 42]};
const wasmHelp = {Cancel: [152, 174], 'Read Online': [456, 174], always: [278, 127]};
const wasmLicense = {Close: [450, 305]};

let host, page;
const S = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession';
const ev = async (body) => page.eval(`(async()=>{const s=${S};${body}})()`);
const sleep = ms => pause(ms);
async function key(k, mods = 0) {
	if (browser === 'Chromium') {
		const code = k.length === 1 ? 'Key' + k.toUpperCase() : k;
		const vk = {Escape: 27, Enter: 13}[k] ?? k.toUpperCase().charCodeAt(0);
		for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {type, key: k, code, modifiers: mods, windowsVirtualKeyCode: vk});
	} else await host.key(k, mods);
	await sleep(400);
}
async function click(x, y, button = 'left') {
	if (browser === 'Chromium') {
		await page.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
		await page.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, buttons: button === 'left' ? 1 : 2, clickCount: 1});
		await page.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1});
	} else {
		await host.move(x, y);
		await host.pointer([{type: 'pointerDown', button: button === 'left' ? 0 : 2}, {type: 'pointerUp', button: button === 'left' ? 0 : 2}]);
	}
	await sleep(500);
}
const windowRect = name => page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].filter(w=>!w.hidden&&w.getClientRects().length).find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(name)});if(!w)return null;const r=w.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()`);
const windows = () => page.eval(`[...document.querySelectorAll('.vo-window')].filter(w=>!w.hidden&&w.getClientRects().length&&!w.classList.contains('vo-minimized')).map(w=>w.querySelector('.vo-window-title')?.textContent).filter(t=>t&&t!=='Getting Started with vibeOS').sort()`);
// The visible leaf element of the JS port whose text is exactly LABEL.
const domPoint = (label, within) => page.eval(`(()=>{const roots=${within ? `[...document.querySelectorAll('.vo-window')].filter(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(within)})` : '[document.body]'};for(const root of roots){const all=[...root.querySelectorAll('*')].filter(e=>e.getClientRects().length&&e.textContent.trim()===${JSON.stringify(label)}&&![...e.children].some(c=>c.textContent.trim()===${JSON.stringify(label)}));const e=all.at(-1);if(e){const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};}}return null;})()`);
async function target(native, what) {
	const r = await windowRect(title);
	if (!native) { const [dx, dy] = wasmAt[what]; return {x: r.x + dx, y: r.y + dy}; }
	const label = {link: 'xfwm4', help: 'Help', close: 'Close', copyrightText: null, logo: null}[what] ?? what;
	if (what === 'logo' || what === 'copyrightText') return page.eval(`(()=>{const root=document.querySelector('[data-native-port="about"]');const e=${what === 'logo' ? "root.querySelector('img,.g-image')" : "[...root.querySelectorAll('.g-textview')].find(e=>e.getClientRects().length)"};const r=e.getBoundingClientRect();return {x:r.x+Math.min(r.width/2,40),y:r.y+Math.min(r.height/2,40)};})()`);
	const p = await domPoint(label, title);
	if (!p) throw Error('missing JS target ' + what);
	return p;
}
async function hit(native, what, button) { const p = await target(native, what); await click(p.x, p.y, button); return p; }
async function menuItem(native, label, at) {
	if (!native) { const [dx, dy] = wasmMenu[label]; return click(at.x + dx, at.y + dy); }
	const p = await domPoint(label);
	if (!p) throw Error('missing JS menu item ' + label);
	return click(p.x, p.y);
}
async function dialogButton(native, name, label, table) {
	const r = await windowRect(name);
	if (!r) throw Error('no window ' + name);
	if (!native) { const [dx, dy] = table[label]; return click(r.x + dx, r.y + dy); }
	const p = await domPoint(label === 'always' ? 'Always go directly to the online documentation' : label, name);
	if (!p) throw Error('missing JS dialog control ' + label);
	return click(p.x, p.y);
}
async function wmClose(name) {
	await page.eval(`[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(name)})?.querySelector('.vo-window-close')?.click()`);
	await sleep(800);
}

// Clipboard writes from any document of the page, recorded as text.
const hookClipboard = `(()=>{window.__aboutClip=[];const hook=w=>{const c=w.navigator.clipboard;if(!c||c.__aboutHooked)return;c.__aboutHooked=true;const wt=c.writeText?.bind(c),wr=c.write?.bind(c);c.writeText=async t=>{window.__aboutClip.push(String(t));try{return await wt(t);}catch{}};c.write=async items=>{for(const i of items)if(i.types.includes('text/plain'))window.__aboutClip.push(await (await i.getType('text/plain')).text());try{return await wr(items);}catch{}};};hook(window);for(const f of document.querySelectorAll('iframe'))try{hook(f.contentWindow);}catch{}return true;})()`;

async function boot(query) {
	await (browser === 'Chromium' ? page.send('Page.navigate', {url: site + '/' + query}) : host.send('browsingContext.navigate', {context: host.context, url: site + '/' + query, wait: 'none'}));
	const start = Date.now();
	for (;;) {
		try { if (await page.eval(`(async()=>{const s=${S};if(!s)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()`)) break; } catch {}
		if (Date.now() - start > 120000) throw Error('session did not start for ' + query);
		await sleep(250);
	}
	// The boot splash covers the desktop and takes its clicks until it fades.
	for (const until = Date.now() + 180000; await page.eval('(()=>{const l=document.getElementById("vo-loader");return !!l&&l.getClientRects().length>0&&getComputedStyle(l).opacity!=="0";})()');) {
		if (Date.now() > until) throw Error('boot splash did not clear for ' + query);
		await pause(250);
	}
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	if (browser === 'Firefox') await host.focusContent();
	await sleep(1500);
	await page.eval(hookClipboard);
	return ev('return s.services.nativePorts?.map(p=>p.id)??[]');
}

const norm = text => text.replace(/\d\d:\d\d:\d\d\.\d{3}/g, 'HH:MM:SS.mmm').replace(/\((\S+):\d+\)/g, '($1:PID)');
async function launch(args = []) {
	const pid = await ev(`globalThis.__aboutOut={1:[],2:[]};const {pid}=s.spawn(['xfce4-about',...${JSON.stringify(args)}],{pipe(fd,bytes){globalThis.__aboutOut[fd].push(...bytes);}});globalThis.__aboutPid=pid;globalThis.__aboutEvents=s.kernel.events.length;globalThis.__aboutStatus=null;s.kernel.exited(pid).then(st=>{globalThis.__aboutStatus=st;});return pid;`);
	for (let i = 0; i < 80 && !(await windowRect(title)); i++) await sleep(250);
	await sleep(2500);
	return pid;
}
const observe = async () => {
	const kernel = await ev(`const text=fd=>new TextDecoder().decode(Uint8Array.from(globalThis.__aboutOut[fd]));const st=globalThis.__aboutStatus;return {status:st==null?'running':{code:(st>>8)&255,signal:st&127},stdout:text(1),stderr:text(2),spawns:(()=>{const family=new Set([globalThis.__aboutPid]);return s.kernel.events.slice(globalThis.__aboutEvents).filter(e=>e.kind==='spawn'&&(family.has(e.ppid)||e.name==='xfce-open')&&family.add(e.pid)).map(e=>[e.name,e.argv]);})()};`);
	return {...kernel, stdout: norm(kernel.stdout), stderr: norm(kernel.stderr), windows: await windows(), clipboard: await page.eval('window.__aboutClip.splice(0)')};
};
const helpRc = () => ev(`const r=await s.run(['cat','/home/user/.config/xfce4/help.rc']);return r.code?null:r.stdout;`);
async function settle() {
	// Close what a case opened: kill every About and any browser it started,
	// then wait for the window list to come back to just the desktop so a
	// stale window never bleeds into the next case.
	await ev(`for(const p of s.processes().filter(p=>p.name==='xfce4-about'||p.name==='browser'||p.name?.startsWith('xfce-open')))s.kill(p.pid,9);await s.run(['rm','-f','/home/user/.config/xfce4/help.rc']);return 1;`);
	for (let i = 0; i < 40; i++) {
		const open = await windows();
		if (!open.length) break;
		for (const name of open) await wmClose(name);
		await sleep(300);
	}
	await page.eval('window.__aboutClip.splice(0)');
}
async function dialogShown(name = 'Read the manual') {
	for (let i = 0; i < 40 && !(await windowRect(name)); i++) await sleep(250);
	await sleep(1000);
}
// The title of the window holding the keyboard focus: the wasm About is a
// GTK surface, the JS port DOM widgets, so only the owning window compares.
const focusWindow = () => page.eval(`document.activeElement?.closest?.('.vo-window')?.querySelector('.vo-window-title')?.textContent ?? null`);
// A dialog's keyboard response can take over a second in the wasm build at
// devbox load; wait for the dialog to go instead of a fixed pause.
async function dialogGone(name = 'Read the manual', ms = 6000) { for (let t = 0; t < ms && (await windows()).includes(name); t += 200) await sleep(200); await sleep(300); }
async function waitExit(ms = 15000) { for (let t = 0; t < ms && await ev('return globalThis.__aboutStatus==null'); t += 200) await sleep(200); }

const cliCases = [
	['-V'], ['--version'], ['--version=x'], ['-V', '--'], ['-V', 'extra'], ['--help'], ['-h'], ['-?'], ['-hV'], ['-Vh'],
	['--help-all'], ['--help-gtk'], ['--help', '--bogus'], ['--bogus', '--help'], ['--bogus'], ['-x'], ['-x', '-V'], ['-V', '-x'],
	['--help-gapplication'], ['--class'], ['--class=foo', '-V'], ['--name', 'n', '-V'], ['--name=', '-V'], ['--gtk-class=Foo', '-V'],
	['--display=:0', '-V'], ['--display', '-V'], ['--display=', '-V'], ['--gtk-module', 'm', '-V'], ['--gtk-module=a:b', '-V'],
	['--gtk-module=', '-V'], ['--gtk-module=gail:atk-bridge', '-V'], ['--gtk-module=xfsettingsd-gtk-settings-sync', '-V'], ['--g-fatal-warnings', '-V'],
	['--gdk-debug=x', '-V'], ['--gdk-debug=help', '-V'], ['--gdk-debug=all', '-V'], ['--gdk-debug=events:nograbs', '-V'], ['--gdk-debug=', '-V'],
	['--gdk-no-debug=bogus', '-V'], ['--gdk-no-debug=misc', '-V'], ['--gtk-debug=bogus', '-V'], ['--gtk-debug=help', '-V'], ['--gtk-no-debug=all', '-V'],
];

async function suite(native) {
	const out = {};
	const run = async (name, fn) => {
		try { out[name] = await fn(); }
		catch (error) { out[name] = {error: String(error.message ?? error)}; }
		finally { await settle(); }
	};
	for (const args of cliCases) {
		out['cli ' + args.join(' ')] = await ev(`const b={1:[],2:[]};const {pid}=s.spawn(['xfce4-about',...${JSON.stringify(args)}],{pipe(fd,bytes){b[fd].push(...bytes);}});const st=await Promise.race([s.kernel.exited(pid),new Promise(r=>setTimeout(()=>r(null),10000))]);if(st==null)s.kill(pid,9);const t=fd=>new TextDecoder().decode(Uint8Array.from(b[fd]));return st==null?'TIMEOUT':{code:(st>>8)&255,signal:st&127,stdout:t(1),stderr:t(2)};`).then(r => typeof r === 'string' ? r : {...r, stderr: norm(r.stderr)});
	}
	await run('launch', async () => {
		await launch();
		const r = await windowRect(title);
		const procs = await ev(`return s.processes().filter(p=>p.pid===globalThis.__aboutPid).map(p=>({name:p.name,argv:p.argv,ppid:p.ppid}))`);
		return {procs, size: [r.width, r.height], ...(await observe())};
	});
	await run('close button', async () => { await launch(); await hit(native, 'close'); await waitExit(); return observe(); });
	await run('escape', async () => { await launch(); await hit(native, 'logo'); await key('Escape'); await waitExit(); return observe(); });
	await run('alt+c', async () => { await launch(); await hit(native, 'logo'); await key('c', 1); await waitExit(); return observe(); });
	await run('wm close', async () => { await launch(); await wmClose(title); await waitExit(); return observe(); });
	for (const signal of [1, 2, 9, 15]) await run('signal ' + signal, async () => { await launch(); await ev(`s.kill(globalThis.__aboutPid,${signal});return 1`); await waitExit(); return observe(); });
	await run('link click', async () => { await launch(); await hit(native, 'link'); await hit(native, 'link'); return observe(); });
	await run('link menu copy', async () => { await launch(); const at = await hit(native, 'link', 'right'); await sleep(1000); await menuItem(native, 'Copy Link Address', at); await sleep(800); return observe(); });
	await run('link menu open', async () => { await launch(); const at = await hit(native, 'link', 'right'); await sleep(1000); await menuItem(native, 'Open Link', at); return observe(); });
	await run('fatal warnings link', async () => { await launch(['--g-fatal-warnings']); await hit(native, 'link'); await waitExit(); return observe(); });
	await run('name link', async () => { await launch(['--name=bar']); await hit(native, 'link'); return observe(); });
	await run('help cancel', async () => {
		await launch(); await hit(native, 'help'); await dialogShown(); const opened = await windows();
		await dialogButton(native, 'Read the manual', 'Cancel', wasmHelp); await dialogGone();
		return {opened, rc: await helpRc(), focus: await focusWindow(), ...(await observe())};
	});
	await run('help always read online', async () => {
		await launch(); await hit(native, 'help'); await dialogShown();
		await dialogButton(native, 'Read the manual', 'always', wasmHelp);
		const rc1 = await helpRc();
		await dialogButton(native, 'Read the manual', 'Read Online', wasmHelp);
		await sleep(1500);
		const first = await observe();
		await hit(native, 'help'); await sleep(1500);
		return {rc1, rc2: await helpRc(), first, second: await observe()};
	});
	await run('help mnemonics', async () => {
		await launch(); await hit(native, 'logo'); await key('h', 1); await dialogShown(); const opened = await windows();
		await key('a', 1); await sleep(800); const rc1 = await helpRc(); await key('c', 1); await dialogGone();
		return {opened, rc1, rc2: await helpRc(), focus: await focusWindow(), ...(await observe())};
	});
	await run('help escape', async () => {
		await launch(); await hit(native, 'help'); await dialogShown(); await key('Escape'); await dialogGone();
		return {rc: await helpRc(), focus: await focusWindow(), ...(await observe())};
	});
	await run('help read online mnemonic', async () => {
		await launch(); await hit(native, 'help'); await dialogShown(); await key('r', 1); await sleep(2000);
		return {rc: await helpRc(), ...(await observe())};
	});
	await run('licenses', async () => {
		await launch(); await hit(native, 'Copyright');
		const steps = [];
		const lic = async (button, close) => {
			await hit(native, button); await dialogShown('License');
			const shown = await windows();
			if (close === 'button') await dialogButton(native, 'License', 'Close', wasmLicense);
			else if (close === 'escape') await key('Escape');
			else if (close === 'alt+c') await key('c', 1);
			else await wmClose('License');
			await dialogGone('License');
			steps.push({button, close, shown, after: await windows(), focus: await focusWindow()});
		};
		await lic('GPL', 'button'); await lic('LGPL', 'escape'); await lic('BSD', 'alt+c'); await lic('GPL', 'wm');
		return {steps, ...(await observe())};
	});
	await run('copyright select all copy', async () => {
		await launch(); await hit(native, 'Copyright');
		const at = await hit(native, 'copyrightText', 'right'); await sleep(1000);
		await menuItem(native, 'Select All', at); await sleep(400);
		await key('c', 2); await sleep(800);
		return observe();
	});
	await run('credits ctrl+a ctrl+c', async () => {
		await launch(); await hit(native, 'Credits'); await hit(native, 'copyrightText');
		await key('a', 2); await key('c', 2); await sleep(800);
		return observe();
	});
	for (const license of ['GPL', 'LGPL', 'BSD']) await run('license text ' + license, async () => {
		await launch(); await hit(native, 'Copyright'); await hit(native, license); await dialogShown('License');
		const r = await windowRect('License');
		const p = native ? await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='License');const e=w.querySelector('.g-textview');const r=e.getBoundingClientRect();return {x:r.x+40,y:r.y+40};})()`) : {x: r.x + 250, y: r.y + 150};
		await click(p.x, p.y); await key('a', 2); await key('c', 2); await sleep(800);
		return observe();
	});
	await run('copyright ctrl+a ctrl+c', async () => {
		await launch(); await hit(native, 'Copyright'); await hit(native, 'copyrightText');
		await key('a', 2); await key('c', 2); await sleep(800);
		return observe();
	});
	return out;
}

let failed = 0;
try {
	const port = await freePort();
	if (browser === 'Chromium') {
		host = await launchBrowser(port, 'about-behavior');
		page = await openPage(host.endpoint, {width: 1280, height: 900});
		await page.send('Browser.grantPermissions', {origin: site, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']}).catch(() => {});
	} else {
		host = await startFirefox({port, width: 1280, height: 900, onError: () => {}});
		page = {eval: host.evaluate};
	}
	const refPorts = await boot('?native-about=0');
	assert.ok(!refPorts.includes('about'), 'reference must run the wasm xfce4-about');
	const reference = await suite(false);
	const candPorts = await boot('');
	assert.ok(candPorts.includes('about'), 'candidate must run the JS xfce4-about by default');
	const candidate = await suite(true);
	writeFileSync(join(outDir, 'about-behavior-' + browser + '.json'), JSON.stringify({browser, refPorts, candPorts, reference, candidate}, null, 2));
	for (const [name, expected] of Object.entries(reference)) {
		const same = JSON.stringify(expected) === JSON.stringify(candidate[name]);
		if (!same) { failed++; console.log('DIFF', name, JSON.stringify({wasm: expected, js: candidate[name]})); }
		else console.log('PASS', name);
	}
	const total = Object.keys(reference).length;
	console.log(browser, (total - failed) + '/' + total, 'behavior cases match');
} catch (error) {
	console.error(error); failed++;
} finally {
	if (browser === 'Chromium') { await page?.close(); await host?.close(); } else await host?.stop();
	server.close();
}
process.exitCode = failed ? 1 : 0;
