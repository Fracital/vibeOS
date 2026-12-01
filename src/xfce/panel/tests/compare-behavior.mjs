// Behavior differential: the same user actions on the wasm xfce4-panel
// (?native-panel=0) and the JS port (?native-panel=1) of one build, each in
// a fresh browser profile so neither run sees the other's xfconf or files.
// Compared per case: the kernel spawns since the case began (name and argv),
// the windows that exist and which are minimized, the open menus and popup
// windows, the xfconf-query -lv listing of the xfce4-panel channel as a
// diff against the case start, and, for command cases, the exit status and
// output of the xfce4-panel client. Pixels are not compared here.
//
// The JS run goes first and records where each plugin and menu item is
// (DOM rectangles); the wasm run clicks the same points, since the port
// keeps the panel geometry. A point that lands on something else in the
// wasm panel shows up as a difference, which is how geometry bugs surface.
//
// QUERY_BROWSER=Chromium|Firefox, QUERY_DIST=<built dist> (default dist) or
// QUERY_SITE=<origin> to drive a served site instead,
// QUERY_OUT=<dir> (default .parity/panel-behavior), QUERY_ONLY=<case,...>.
// Firefox runs headed: VIBEOS_FIREFOX_HEADED=1 under xvfb-run -a.
// PANEL_DIFF_PROBE=1 boots each mode once and dumps the DOM, toplevels,
// processes and xfconf listing instead of running the cases.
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
const outDir = resolve(process.env.QUERY_OUT ?? '.parity/panel-behavior');
const only = process.env.QUERY_ONLY ? new Set(process.env.QUERY_ONLY.split(',')) : null;
const probe = process.env.PANEL_DIFF_PROBE === '1';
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
const site = (process.env.QUERY_SITE ?? 'http://127.0.0.1:' + server.address().port).replace(/\/$/, '');
async function freePort() {
	const s = createTCP(); await new Promise(r => s.listen(0, '127.0.0.1', r));
	const p = s.address().port; await new Promise(r => s.close(r));
	return p === 4321 || p === 9357 ? freePort() : p;
}

let host, page;
const S = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession';
const F = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const ev = async (body) => page.eval(`(async()=>{const s=${S};${body}})()`);
const sleep = ms => pause(ms);
const KEYS = {Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38, ArrowRight: 39, ArrowLeft: 37, Tab: 9, F10: 121};
const ARROWS = {Down: 'ArrowDown', Up: 'ArrowUp', Right: 'ArrowRight', Left: 'ArrowLeft'};
async function key(k, mods = 0) {
	const name = ARROWS[k] ?? k;
	if (browser === 'Chromium') {
		const code = name.length === 1 ? 'Key' + name.toUpperCase() : name;
		const vk = KEYS[name] ?? name.toUpperCase().charCodeAt(0);
		for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', {type, key: name, code, modifiers: mods, windowsVirtualKeyCode: vk});
	} else await host.key(name, mods);
	await sleep(400);
}
async function move(x, y) {
	if (browser === 'Chromium') await page.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
	else await host.move(x, y);
}
async function click(x, y, button = 'left', wait = 700) {
	const b = {left: 0, middle: 1, right: 2}[button];
	if (browser === 'Chromium') {
		// a widget sees the pointer enter before the press, and the press
		// before the release, as with a person's click (smoke-xfce-shell.mjs)
		await page.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
		await sleep(60);
		await page.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, buttons: [1, 4, 2][b], clickCount: 1});
		await sleep(70);
		await page.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, buttons: 0, clickCount: 1});
	} else {
		await host.move(x, y);
		await sleep(60);
		await host.pointer([{type: 'pointerDown', button: b}, {type: 'pause', duration: 70}, {type: 'pointerUp', button: b}]);
	}
	await sleep(wait);
}
async function wheel(x, y, dy) {
	if (browser === 'Chromium') await page.send('Input.dispatchMouseEvent', {type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy});
	else await host.send('input.performActions', {context: host.context, actions: [{type: 'wheel', id: 'wheel', actions: [{type: 'scroll', x: Math.round(x), y: Math.round(y), deltaX: 0, deltaY: dy}]}]});
	await sleep(700);
}

// visible WM windows (the welcome window is the page's own)
const windows = () => page.eval(`[...document.querySelectorAll('.vo-window')].filter(w=>!w.hidden&&w.getClientRects().length).map(w=>({title:w.querySelector('.vo-window-title')?.textContent??'',minimized:w.classList.contains('vo-minimized')})).filter(w=>w.title&&w.title!=='Getting Started with vibeOS').map(w=>w.title+(w.minimized?' (minimized)':'')).sort()`);
const windowRect = name => page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].filter(w=>!w.hidden&&w.getClientRects().length).find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(name)});if(!w)return null;const r=w.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()`);
// Open menus and popups. The JS panel's are vgtk DOM: menu surfaces and
// popup roots. The wasm panel's are Broadway toplevels of the panel's
// client that are neither the dock windows nor listed (WM) windows.
async function popups(native) {
	if (native) return page.eval(`(()=>{const vis=e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
		const menus=[...document.querySelectorAll('.vgtk-menu-surface')].filter(vis).length;
		const popovers=[...document.querySelectorAll('.g-popover')].filter(vis).length;
		const windows=[...document.querySelectorAll('[data-vgtk-popup-window],.vgtk-popup-window')].filter(vis).length;
		return {menus:menus+popovers,windows};})()`);
	return page.eval(`(()=>{const d=${F}?.vibeosDaemon;if(!d)return null;const all=JSON.parse(d.UTF8ToString(d._broadway_wasm_toplevels_json()));
		const vis=all.filter(t=>t.visible&&!t.listed&&t.type_hint!==6&&t.width>1&&t.height>1&&t.x+t.width>0&&t.y+t.height>0);
		return {menus:vis.filter(t=>t.temp).length,windows:vis.filter(t=>!t.temp).length};})()`);
}
async function rawToplevels() {
	return page.eval(`(()=>{const d=${F}?.vibeosDaemon;if(!d)return null;return JSON.parse(d.UTF8ToString(d._broadway_wasm_toplevels_json()));})()`);
}
const xfconf = () => ev(`const r=await s.run(['xfconf-query','-c','xfce4-panel','-lv']);return r.stdout;`);
function xfconfDiff(before, after) {
	// launcher items are copies named by the time they were made (launcher.c
	// launcher_plugin_unique_filename), different in every run
	const parse = t => new Map(String(t ?? '').replace(/\b\d{8,}\.desktop\b/g, 'N.desktop').split('\n').filter(Boolean).map(l => { const m = /^(\S+)\s+(.*)$/.exec(l); return m ? [m[1], m[2]] : [l, '']; }));
	const a = parse(before), b = parse(after), out = [];
	for (const [k, v] of b) if (!a.has(k)) out.push('+ ' + k + ' ' + v); else if (a.get(k) !== v) out.push('~ ' + k + ' ' + a.get(k) + ' -> ' + v);
	for (const k of a.keys()) if (!b.has(k)) out.push('- ' + k);
	return out.sort();
}
const norm = text => String(text ?? '').replace(/\d\d:\d\d:\d\d(\.\d+)?/g, 'HH:MM:SS').replace(/\((\S+):\d+\)/g, '($1:PID)');

async function boot(query) {
	await (browser === 'Chromium' ? page.send('Page.navigate', {url: site + '/' + query}) : host.send('browsingContext.navigate', {context: host.context, url: site + '/' + query, wait: 'none'}));
	const start = Date.now();
	for (;;) {
		try { if (await page.eval(`(async()=>{const s=${S};if(!s)return false;await s.ready;return !!window.vibeosGtkWm?.sessions().length;})()`)) break; } catch {}
		if (Date.now() - start > 180000) throw Error('session did not start for ' + query);
		await sleep(250);
	}
	for (const until = Date.now() + 180000; await page.eval('(()=>{const l=document.getElementById("vo-loader");return !!l&&l.getClientRects().length>0&&getComputedStyle(l).opacity!=="0";})()');) {
		if (Date.now() > until) throw Error('boot splash did not clear for ' + query);
		await sleep(250);
	}
	await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	if (browser === 'Firefox') await host.focusContent();
	await move(640, 400);
	// the panel settles (plugins load, the bottom panel autohides) after the splash
	await sleep(6000);
	return ev('return s.services.nativePorts?.map(p=>p.id)??[]');
}

// Plugin rectangles of the JS panel: each XfcePanelPlugin widget is named
// "<module>-<id>" (xfce_panel_plugin_set_property PROP_UNIQUE_ID), which
// vgtk maps to the element id.
// A plugin whose widget keeps its own name (the Applications Menu, clock and
// tray buttons) gets the gap between its neighbors in the default layout.
const panelOrder = [['applicationsmenu-1','tasklist-2','separator-3','pager-4','separator-5','systray-6','separator-7','clock-8','separator-9','actions-10'],
	['showdesktop-11','separator-12','launcher-13','launcher-14','launcher-15','launcher-16','separator-17','directorymenu-18']];
const pluginRects = async () => {
	const out = await namedPluginRects();
	for (const order of panelOrder) for (let i = 0; i < order.length; i++) {
		if (out[order[i]]) continue;
		const prev = out[order[i - 1]], next = out[order[i + 1]], ref = prev ?? next;
		if (!ref) continue;
		const left = prev ? prev.x + prev.width : 0, right = next ? next.x : left + ref.height;
		if (right - left >= 1) out[order[i]] = {x: left, y: ref.y, width: right - left, height: ref.height};
	}
	return out;
};
const namedPluginRects = () => page.eval(`(()=>{const out={};for(const e of document.querySelectorAll('[id]')){const m=/^([a-z-]+)-(\\d+)$/.exec(e.id);if(!m||!e.getClientRects().length)continue;const r=e.getBoundingClientRect();if(r.width<2||r.height<2)continue;out[e.id]={x:r.x,y:r.y,width:r.width,height:r.height};}return out;})()`);
// A visible JS menu item by its label, for the point the wasm run reuses
const menuItemPoint = label => page.eval(`(()=>{const items=[...document.querySelectorAll('.vgtk-menu-surface [role=menuitem]')].filter(e=>e.getClientRects().length);const e=items.find(e=>e.textContent.replace(/\\s+/g,' ').trim()===${JSON.stringify(label)})??items.find(e=>e.textContent.replace(/\\s+/g,' ').trim().startsWith(${JSON.stringify(label)}));if(!e)return null;const r=e.getBoundingClientRect();return {x:Math.round(r.x+Math.min(r.width/2,60)),y:Math.round(r.y+r.height/2)};})()`);
const menuLabels = () => page.eval(`[...document.querySelectorAll('.vgtk-menu-surface')].filter(e=>e.getClientRects().length&&getComputedStyle(e).display!=='none').map(m=>[...m.querySelectorAll('[role=menuitem]')].filter(e=>e.getClientRects().length).map(e=>e.textContent.replace(/\\s+/g,' ').trim()))`);
// A control of a JS window by its label text
const controlPoint = (label, within) => page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(within)});if(!w)return null;const all=[...w.querySelectorAll('*')].filter(e=>e.getClientRects().length&&e.textContent.trim()===${JSON.stringify(label)}&&![...e.children].some(c=>c.textContent.trim()===${JSON.stringify(label)}));const e=all.at(-1);if(!e)return null;const r=e.getBoundingClientRect(),o=w.getBoundingClientRect();return {dx:Math.round(r.x+r.width/2-o.x),dy:Math.round(r.y+r.height/2-o.y)};})()`);

async function wmClose(name) {
	await page.eval(`[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(name)})?.querySelector('.vo-window-close')?.click()`);
	await sleep(800);
}
async function waitWindow(name, ms = 15000) { for (let t = 0; t < ms && !(await windowRect(name)); t += 250) await sleep(250); await sleep(800); }

// Targets the JS run records and the wasm run reuses
let targets = {};
const center = r => ({x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)});

async function mark() {
	const listing = await xfconf();
	await ev('globalThis.__panelEvents=s.kernel.events.length;return 1');
	return {xfconf: listing};
}
// What one case left behind, against its mark
async function observe(native, base, extra = {}) {
	// a tooltip is a temp toplevel in the wasm panel and a DOM node in the
	// JS one: move the pointer off the panel so neither counts as a popup
	await move(900, 400); await sleep(400);
	const spawns = await ev(`return s.kernel.events.slice(globalThis.__panelEvents).filter(e=>e.kind==='spawn'&&JSON.stringify(e.argv)!=='["xfconf-query","-c","xfce4-panel","-lv"]').map(e=>[e.name,e.argv])`);
	return {spawns, windows: await windows(), popups: await popups(native), xfconf: xfconfDiff(base.xfconf, await xfconf()), ...extra};
}
// Back to the desktop: close menus, kill what a case started, close windows
async function settle(native) {
	for (let i = 0; i < 3; i++) { const p = await popups(native); if (!p || p.menus + p.windows === 0) break; await key('Escape'); }
	await ev(`const keep=new Set(['xfce4-panel','xfwm4','xfdesktop','xfconfd','xfce4-session','xfsettingsd','xfce4-notifyd','dbus-daemon','vibeos-session','wrapper-2.0']);for(const p of s.processes().filter(p=>globalThis.__panelBoot&&!globalThis.__panelBoot.has(p.pid)&&!keep.has(p.name)))s.kill(p.pid,9);return 1;`);
	for (let i = 0; i < 30; i++) {
		const open = await page.eval(`[...document.querySelectorAll('.vo-window')].filter(w=>!w.hidden&&w.getClientRects().length).map(w=>w.querySelector('.vo-window-title')?.textContent).filter(t=>t&&t!=='Getting Started with vibeOS')`);
		if (!open.length) break;
		for (const name of open) await wmClose(name);
		await sleep(300);
	}
	await move(640, 400);
	await sleep(500);
}
async function cli(args, ms = 15000) {
	return ev(`const b={1:[],2:[]};const {pid}=s.spawn(['xfce4-panel',...${JSON.stringify(args)}],{pipe(fd,bytes){b[fd].push(...bytes);}});const st=await Promise.race([s.kernel.exited(pid),new Promise(r=>setTimeout(()=>r(null),${ms}))]);if(st==null)s.kill(pid,9);const t=fd=>new TextDecoder().decode(Uint8Array.from(b[fd]));return st==null?'TIMEOUT':{code:(st>>8)&255,signal:st&127,stdout:t(1),stderr:t(2)};`).then(r => typeof r === 'string' ? r : {...r, stdout: norm(r.stdout), stderr: norm(r.stderr)});
}
// the plugin point: JS records it, wasm reuses it
async function pluginPoint(native, id) {
	if (native) {
		const rects = await pluginRects();
		if (!rects[id]) throw Error('no JS plugin ' + id + ' in ' + Object.keys(rects).join(','));
		targets['plugin:' + id] = center(rects[id]);
	}
	const p = targets['plugin:' + id];
	if (!p) throw Error('no recorded point for ' + id);
	return p;
}
async function menuPoint(native, name, label) {
	if (native) {
		const p = await menuItemPoint(label);
		if (!p) throw Error('no JS menu item ' + label + ' in ' + JSON.stringify(await menuLabels()));
		targets['menu:' + name] = p;
	}
	const p = targets['menu:' + name];
	if (!p) throw Error('no recorded menu point ' + name);
	return p;
}
async function control(native, name, label, within) {
	const r = await windowRect(within);
	if (!r) throw Error('no window ' + within);
	if (native) {
		const p = await controlPoint(label, within);
		if (!p) throw Error('no JS control ' + label + ' in ' + within);
		targets['control:' + name] = p;
	}
	const d = targets['control:' + name];
	if (!d) throw Error('no recorded control ' + name);
	return {x: r.x + d.dx, y: r.y + d.dy};
}
// the bottom panel autohides intelligently: point at the screen edge first
async function revealBottom() { await move(640, 799); await sleep(1200); }

async function suite(native) {
	const out = {};
	const run = async (name, fn) => {
		if (only && !only.has(name)) return;
		let base;
		try { base = await mark(); out[name] = await fn(base); }
		catch (error) { out[name] = {error: String(error.message ?? error)}; }
		finally { await settle(native).catch(() => {}); }
		console.log((native ? 'js   ' : 'wasm ') + name + ' ' + JSON.stringify(out[name]).slice(0, 300));
	};
	await ev('globalThis.__panelBoot=new Set(s.processes().map(p=>p.pid));return 1');
	await run('boot', async base => ({
		processes: await ev(`return s.processes().filter(p=>/panel|wrapper/.test(p.name)).map(p=>p.name).sort()`),
		...(await observe(native, base)),
	}));
	for (const args of [['--version'], ['-V'], ['--help'], ['-h'], ['--bogus'], ['--plugin-event=bogus:x:bool:true'], ['--plugin-event=clock'], ['--save']])
		await run('cli ' + args.join(' '), async base => observe(native, base, {result: await cli(args)}));
	await run('cli --preferences', async base => { const result = await cli(['--preferences']); await waitWindow('Panel'); return observe(native, base, {result}); });
	await run('cli --preferences=2', async base => { const result = await cli(['--preferences=2']); await waitWindow('Panel'); return observe(native, base, {result}); });
	await run('cli --add-items', async base => { const result = await cli(['--add-items']); await waitWindow('Add New Items'); return observe(native, base, {result}); });
	await run('applications menu', async base => {
		const p = await pluginPoint(native, 'applicationsmenu-1');
		await click(p.x, p.y, 'left', 1500);
		const open = await observe(native, base);
		if (native) targets.appsLabels = await menuLabels();
		await key('Escape');
		return {open, closed: await popups(native)};
	});
	await run('applications menu about', async base => {
		const p = await pluginPoint(native, 'applicationsmenu-1');
		await click(p.x, p.y, 'left', 1500);
		const item = await menuPoint(native, 'apps-about', 'About Xfce');
		await click(item.x, item.y, 'left', 1500);
		await waitWindow('About the Xfce Desktop Environment');
		return observe(native, base);
	});
	for (const [name, label] of [['apps-terminal', 'Terminal Emulator'], ['apps-files', 'File Manager'], ['apps-run', 'Run Program...']])
		await run('applications menu ' + label, async base => {
			const p = await pluginPoint(native, 'applicationsmenu-1');
			await click(p.x, p.y, 'left', 1500);
			const item = await menuPoint(native, name, label);
			await click(item.x, item.y, 'left', 1500);
			await sleep(2500);
			return observe(native, base);
		});
	await run('applications menu keyboard', async base => {
		const p = await pluginPoint(native, 'applicationsmenu-1');
		await click(p.x, p.y, 'left', 1500);
		await key('Up'); await key('Enter'); await sleep(2500);
		return observe(native, base);
	});
	for (const id of [13, 14, 15, 16]) await run('launcher ' + id, async base => {
		await revealBottom();
		const p = await pluginPoint(native, 'launcher-' + id);
		await click(p.x, p.y, 'left', 3000);
		return observe(native, base);
	});
	await run('showdesktop', async base => {
		await ev(`s.spawn(['xfce4-about']);return 1`);
		await waitWindow('About the Xfce Desktop Environment');
		await revealBottom();
		const p = await pluginPoint(native, 'showdesktop-11');
		await click(p.x, p.y, 'left', 1500);
		const minimized = await windows();
		await revealBottom();
		await click(p.x, p.y, 'left', 1500);
		return observe(native, base, {minimized});
	});
	await run('tasklist', async base => {
		await ev(`s.spawn(['xfce4-about']);return 1`);
		await waitWindow('About the Xfce Desktop Environment');
		await sleep(1000);
		const tl = await pluginPoint(native, 'tasklist-2');
		// the first window button sits at the start of the tasklist
		if (native) targets.taskButton = await page.eval(`(()=>{const t=document.getElementById('tasklist-2');const b=[...t.querySelectorAll('.g-button,button')].find(e=>e.getClientRects().length&&e.getBoundingClientRect().width>8);if(!b)return null;const r=b.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
		const b = targets.taskButton ?? tl;
		await click(b.x, b.y, 'left', 1200);
		const afterFirst = await windows();
		await click(b.x, b.y, 'left', 1200);
		const afterSecond = await windows();
		await click(b.x, b.y, 'right', 1200);
		const menu = await popups(native);
		await key('Escape');
		await click(b.x, b.y, 'middle', 1200);
		return observe(native, base, {afterFirst, afterSecond, menu});
	});
	await run('pager', async base => {
		const p = await pluginPoint(native, 'pager-4');
		await click(p.x, p.y, 'left', 1000);
		await wheel(p.x, p.y, 120);
		await wheel(p.x, p.y, -120);
		return observe(native, base);
	});
	await run('clock', async base => {
		const p = await pluginPoint(native, 'clock-8');
		await click(p.x, p.y, 'left', 1500);
		const open = await popups(native);
		await click(p.x, p.y, 'left', 1500);
		return observe(native, base, {open});
	});
	await run('clock properties', async base => {
		const p = await pluginPoint(native, 'clock-8');
		await click(p.x, p.y, 'right', 1500);
		const item = await menuPoint(native, 'clock-props', 'Properties...');
		await click(item.x, item.y, 'left', 2000);
		await waitWindow('Clock');
		return observe(native, base);
	});
	await run('actions', async base => {
		const p = await pluginPoint(native, 'actions-10');
		await click(p.x, p.y, 'left', 2500);
		return observe(native, base);
	});
	await run('systray menu', async base => {
		const p = await pluginPoint(native, 'systray-6');
		await click(p.x, p.y, 'right', 1500);
		return observe(native, base, {menu: native ? await menuLabels() : undefined});
	});
	await run('panel menu preferences', async base => {
		const p = await pluginPoint(native, 'separator-3');
		await click(p.x, p.y, 'right', 1500);
		const item = await menuPoint(native, 'panel-prefs', 'Panel Preferences...');
		await click(item.x, item.y, 'left', 2000);
		await waitWindow('Panel');
		return observe(native, base);
	});
	await run('preferences lock panel', async base => {
		await cli(['--preferences']); await waitWindow('Panel');
		const c = await control(native, 'lock', 'Lock panel', 'Panel');
		await click(c.x, c.y, 'left', 1200);
		const first = xfconfDiff(base.xfconf, await xfconf());
		await click(c.x, c.y, 'left', 1200);
		return observe(native, base, {first});
	});
	await run('preferences add panel', async base => {
		await cli(['--preferences']); await waitWindow('Panel');
		const c = await control(native, 'addpanel', '+', 'Panel').catch(() => null);
		if (!c) return {error: 'no add panel button'};
		await click(c.x, c.y, 'left', 2500);
		return observe(native, base);
	});
	await run('cli --add=separator', async base => observe(native, base, {result: await cli(['--add=separator'])}));
	await run('cli --add=launcher', async base => observe(native, base, {result: await cli(['--add=launcher'])}));
	await run('cli --add=bogus', async base => observe(native, base, {result: await cli(['--add=bogus'])}));
	await run('cli --add=whiskermenu', async base => observe(native, base, {result: await cli(['--add=whiskermenu'])}));
	await run('cli --add=windowmenu', async base => observe(native, base, {result: await cli(['--add=windowmenu'])}));
	return out;
}

async function openBrowser() {
	const port = await freePort();
	if (browser === 'Chromium') {
		host = await launchBrowser(port, 'panel-behavior');
		page = await openPage(host.endpoint, {width: 1280, height: 800});
	} else {
		host = await startFirefox({port, width: 1280, height: 800, onError: () => {}});
		page = {eval: host.evaluate};
	}
}
async function closeBrowser() {
	if (browser === 'Chromium') { await page?.close(); await host?.close(); } else await host?.stop();
}

let failed = 0;
try {
	if (probe) {
		const dump = {};
		for (const [mode, query] of [['js', '?native-panel=1'], ['wasm', '?native-panel=0']]) {
			await openBrowser();
			try {
				const ports = await boot(query);
				dump[mode] = {
					ports, plugins: await pluginRects(), toplevels: await rawToplevels(), windows: await windows(),
					processes: await ev(`return s.processes().map(p=>({pid:p.pid,ppid:p.ppid,name:p.name,argv:p.argv}))`),
					xfconf: await xfconf(), popups: await popups(mode === 'js'),
					events: await ev(`return s.kernel.events.slice(-5)`),
				};
				const p = dump[mode].plugins['applicationsmenu-1'] ?? {x: 2, y: 2, width: 60, height: 20};
				await click(p.x + p.width / 2, p.y + p.height / 2, 'left', 2000);
				dump[mode].menuOpen = {popups: await popups(mode === 'js'), toplevels: await rawToplevels(), labels: await menuLabels(),
					dom: await page.eval(`[...document.querySelectorAll('[class*=menu],[class*=popup]')].filter(e=>e.getClientRects().length).slice(0,10).map(e=>({cls:String(e.className),rect:e.getBoundingClientRect().toJSON()}))`)};
				if (browser === 'Chromium') writeFileSync(join(outDir, 'probe-' + mode + '.png'), Buffer.from((await page.send('Page.captureScreenshot', {format: 'png'})).data, 'base64'));
			} finally { await closeBrowser(); }
		}
		writeFileSync(join(outDir, 'probe-' + browser + '.json'), JSON.stringify(dump, null, 2));
		console.log('probe written');
	} else {
		await openBrowser();
		let candidate, candPorts;
		try {
			candPorts = await boot('?native-panel=1');
			assert.ok(candPorts.includes('panel'), 'candidate must run the JS xfce4-panel');
			candidate = await suite(true);
		} finally { await closeBrowser(); }
		await openBrowser();
		let reference, refPorts;
		try {
			refPorts = await boot('?native-panel=0');
			assert.ok(!refPorts.includes('panel'), 'reference must run the wasm xfce4-panel');
			reference = await suite(false);
		} finally { await closeBrowser(); }
		writeFileSync(join(outDir, 'panel-behavior-' + browser + '.json'), JSON.stringify({browser, refPorts, candPorts, targets, reference, candidate}, null, 2));
		for (const [name, expected] of Object.entries(reference)) {
			const same = JSON.stringify(expected) === JSON.stringify(candidate[name]);
			if (!same) { failed++; console.log('DIFF', name, JSON.stringify({wasm: expected, js: candidate[name]})); }
			else console.log('PASS', name);
		}
		const total = Object.keys(reference).length;
		console.log(browser, (total - failed) + '/' + total, 'behavior cases match');
	}
} catch (error) {
	console.error(error); failed++;
	await closeBrowser().catch(() => {});
} finally {
	server.close();
}
process.exitCode = failed ? 1 : 0;
