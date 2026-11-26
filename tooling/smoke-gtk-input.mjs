// Real input on the native XFCE session, in Chromium or Firefox.
// Run through slot browser, with VIBEOS_TEST_URL and VIBEOS_CDP_PORT set.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const firefox = process.argv.includes('--firefox');
const inspect = process.argv.includes('--inspect');
const panelOnly = process.argv.includes('--panel-only');
const extraOnly = process.argv.includes('--extra-only');
const extras = extraOnly || process.argv.includes('--extras');
const port = Number(process.env.VIBEOS_CDP_PORT);
const url = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const shots = new URL('../.parity/gtk-input/', import.meta.url).pathname;
const engine = firefox ? 'firefox' : 'chromium';
assert.ok(port && port !== 9357, 'set a private VIBEOS_CDP_PORT');
await mkdir(shots, { recursive: true });

async function firefoxPage() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-gtk-input-firefox-'));
	await writeFile(join(profile, 'user.js'), 'user_pref("gfx.webrender.software", true);\nuser_pref("layers.acceleration.disabled", true);\n');
	const child = spawn(process.env.VIBEOS_FIREFOX ?? '/usr/bin/firefox-esr', [
		'--headless', '--no-remote', '--profile', profile,
		`--remote-debugging-port=${port}`, 'about:blank',
	], { stdio: 'ignore' });
	let socket;
	const close = async () => {
		socket?.close();
		if (child.exitCode === null) {
			child.kill('SIGTERM');
			await Promise.race([new Promise(resolve => child.once('exit', resolve)), pause(3000)]);
			if (child.exitCode === null) child.kill('SIGKILL');
		}
		await rm(profile, { recursive: true, force: true });
	};
	try {
		for (let i = 0; i < 100; i++) {
			socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
			const opened = await new Promise(resolve => {
				socket.addEventListener('open', () => resolve(true), { once: true });
				socket.addEventListener('error', () => resolve(false), { once: true });
			});
			if (opened) break;
			await pause(100);
		}
		assert.equal(socket.readyState, WebSocket.OPEN, 'Firefox BiDi socket');
		let id = 0;
		const pending = new Map();
		const errors = [];
		socket.addEventListener('message', ({data}) => {
			const msg = JSON.parse(data);
			if (msg.method === 'log.entryAdded' && msg.params.type === 'javascript' && msg.params.level === 'error')
				errors.push(msg.params.text);
			if (!pending.has(msg.id)) return;
			const { resolve, reject, timer } = pending.get(msg.id);
			pending.delete(msg.id);
			clearTimeout(timer);
			if (msg.type === 'error') reject(Error(JSON.stringify(msg)));
			else resolve(msg.result);
		});
		const send = (method, params = {}) => new Promise((resolve, reject) => {
			const n = ++id;
			const timer = setTimeout(() => {
				pending.delete(n);
				reject(Error('BiDi timeout: ' + method));
			}, 90000);
			pending.set(n, { resolve, reject, timer });
			socket.send(JSON.stringify({ id: n, method, params }));
		});
		await send('session.new', { capabilities: {} });
		const context = (await send('browsingContext.getTree')).contexts[0].context;
		await send('browsingContext.setViewport', { context, viewport: { width: 1280, height: 800 }, devicePixelRatio: 1 });
		await send('session.subscribe', { events: ['log.entryAdded'] });
		const action = (type, actions) => send('input.performActions', { context, actions: [{
			type, id: type, ...(type === 'pointer' ? { parameters: { pointerType: 'mouse' } } : {}), actions,
		}] });
		return {
			errors, close,
			goto: url => send('browsingContext.navigate', { context, url, wait: 'none' }),
			async eval(expression) {
				const r = await send('script.evaluate', {
					expression: `(async()=>JSON.stringify(await (${expression})))()`,
					target: { context }, awaitPromise: true,
				});
				if (r.type === 'exception') throw Error(r.exceptionDetails.text);
				return JSON.parse(r.result.value ?? 'null');
			},
			async click(x, y) {
				await action('pointer', [{ type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 },
					{ type: 'pointerUp', button: 0 }]);
			},
			async drag(x, y, dx, dy) {
				await action('pointer', [
					{ type: 'pointerMove', x, y }, { type: 'pointerDown', button: 0 },
					...Array.from({ length: 12 }, (_, i) => ({
						type: 'pointerMove', x: Math.round(x + dx * (i + 1) / 12), y: Math.round(y + dy * (i + 1) / 12), duration: 60,
					})), { type: 'pause', duration: 350 }, { type: 'pointerUp', button: 0 },
				]);
			},
			async key(key) {
				const value = ({ Enter: '\uE007', Escape: '\uE00C', ArrowDown: '\uE015', Meta: '\uE03D' })[key] ?? key;
				await action('key', [{ type: 'keyDown', value }, { type: 'keyUp', value }]);
			},
			async screenshot(file) {
				const { data } = await send('browsingContext.captureScreenshot', { context });
				await writeFile(file, Buffer.from(data, 'base64'));
			},
		};
	} catch (error) {
		await close();
		throw error;
	}
}

async function chromiumPage() {
	const browser = await launchBrowser(port, 'gtk-input');
	try {
		const page = await openPage(browser.endpoint);
		return {
			...page,
			async close() { await page.close(); await browser.close(); },
			async drag(x, y, dx, dy) {
				await page.mouse('mouseMoved', x, y, 'none', 0);
				await page.mouse('mousePressed', x, y);
				for (let i = 1; i <= 12; i++) {
					await page.mouse('mouseMoved', x + dx * i / 12, y + dy * i / 12);
					await pause(60);
				}
				await pause(350);
				await page.mouse('mouseReleased', x + dx, y + dy);
			},
			async key(key) {
				const code = ({ Enter: 'Enter', Escape: 'Escape', ArrowDown: 'ArrowDown', Meta: 'MetaLeft', '-': 'Minus' })[key]
					?? (/\d/.test(key) ? 'Digit' + key : 'Key' + key.toUpperCase());
				const vk = ({ Enter: 13, Escape: 27, ArrowDown: 40, Meta: 91, '-': 189 })[key] ?? key.toUpperCase().charCodeAt(0);
				const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
				await page.send('Input.dispatchKeyEvent', { type: key.length === 1 ? 'keyDown' : 'rawKeyDown', ...base,
					...(key.length === 1 ? { text: key, unmodifiedText: key } : {}), modifiers: key === 'Meta' ? 4 : 0 });
				await pause(40);
				await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, modifiers: 0 });
			},
		};
	} catch (error) {
		await browser.close();
		throw error;
	}
}

const page = await (firefox ? firefoxPage() : chromiumPage());
const screenshot = name => page.screenshot(join(shots, engine + '-' + name + '.png'));
const poll = async (label, fn, accept = Boolean, timeout = 90000) => {
	const end = Date.now() + timeout;
	let value;
	while (Date.now() < end) {
		value = await fn();
		if (accept(value)) return value;
		await pause(300);
	}
	throw Error(label + ': ' + JSON.stringify(value));
};
const session = js => page.eval(`(async () => {
	const w = document.querySelector('iframe.vo-native-session-frame')?.contentWindow;
	return w?.vibeosSession ? await (${js})(w.vibeosSession, w) : null;
})()`);
const tops = () => session('(s,w)=>JSON.parse(w.vibeosDaemon.UTF8ToString(w.vibeosDaemon._broadway_wasm_toplevels_json()))');
const windowRect = title => page.eval(`(() => {
	const win = [...document.querySelectorAll('.vo-window[data-gtk-surface]')].find(w =>
		!w.hidden && w.querySelector('.vo-window-title')?.textContent === ${JSON.stringify(title)});
	const c = win?.querySelector('.vo-gtk-holder canvas');
	if (!c) return null;
	const r = c.getBoundingClientRect();
	return { id: win.dataset.gtkSurface, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
})()`);
const closeWindow = id => page.eval(`document.querySelector('.vo-window[data-gtk-surface="${id}"] .vo-window-close')?.click()`);
const launch = argv => session(`(s)=>{s.spawn(${JSON.stringify(argv)});return true;}`);
const ids = async () => {
	const result = await session(`s=>s.xfconfQuery(['-c','xfce4-panel','-p','/panels/panel-1/plugin-ids'])`);
	assert.equal(result?.code, 0, JSON.stringify(result));
	return result.stdout.split('\n').filter(line => /^\d+$/.test(line.trim())).map(Number);
};

// Seed two actual application entries in a fresh browser profile, then
// reorder their native GtkTreeView rows and read the persisted xfconf data.
async function testExtraLists() {
	const config = async (args) => {
		const r = await session(`s=>s.xfconfQuery(${JSON.stringify(['-c','xfce4-panel',...args])})`);
		assert.equal(r?.code, 0, JSON.stringify(r));
		return r.stdout.trim();
	};
	const items = '/plugins/plugin-13/items';
	await config(['-p',items,'-a','-t','string','-s','xfce4-terminal-emulator.desktop','-t','string','-s','xfce4-file-manager.desktop']);
	const launcherOrder = async () => (await config(['-p',items])).split('\n').filter(v=>v.endsWith('.desktop'));
	await pause(700);
	console.log('launcher initial',await launcherOrder());
	await launch(['xfce4-panel','--preferences=2']);
	const pref = await poll('Panel Preferences',()=>windowRect('Panel Preferences'));
	await pause(700);
	await page.click(pref.x + 237,pref.y + 72);
	await pause(500);
	await screenshot('launcher-panel-items');
	await page.click(pref.x + 112,pref.y + 169);
	await page.click(pref.x + 132,pref.y + 462);
	const launcher = await poll('Launcher dialog',()=>windowRect('Launcher'));
	await pause(600);
	console.log('Launcher dialog',launcher,'order',await launcherOrder());
	await screenshot('launcher-items');
	if (!inspect) {
		const [x,y,dx,dy] = [112,64,0,56];
		const before = await launcherOrder();
		assert.equal(before.length, 2);
		await page.drag(launcher.x+x,launcher.y+y,dx,dy);
		const after = await poll('launcher order changed',launcherOrder,v=>JSON.stringify(v)!==JSON.stringify(before),15000);
		assert.deepEqual(after,[before[1],before[0],...before.slice(2)]);
		console.log('PASS launcher',before,after);
		await screenshot('launcher-reordered');
	}
	await closeWindow(launcher.id);
	await closeWindow(pref.id);
	await launch(['xfce4-panel','--add=whiskermenu']);
	await pause(900);
	await screenshot('whisker-choose-panel');
	const choose = await poll('Add New Item',()=>windowRect('Add New Item'));
	await page.click(choose.x+242,choose.y+88);
	const newId = await poll('Whisker plugin added',async()=>{
		const all=(await config(['-p','/panels/panel-1/plugin-ids'])).split('\n').filter(v=>/^\d+$/.test(v));
		for(const id of all.filter(x=>Number(x)>18)) {
			if ((await config(['-p','/plugins/plugin-'+id])) === 'whiskermenu')return id;
		}
		return null;
	});
	console.log('whisker plugin',newId);
	const favorites='/plugins/plugin-'+newId+'/favorites';
	await config(['-p',favorites,'-n','-a','-t','string','-s','xfce4-terminal-emulator.desktop','-t','string','-s','xfce4-file-manager.desktop']);
	await config(['-p','/plugins/plugin-'+newId+'/view-mode','-n','-t','int','-s','1']);
	// Open the native plugin through its popup command, not a fixed panel
	// coordinate that can toggle the menu during the panel's relayout.
	await launch(['xfce4-popup-whiskermenu']);
	const menu=await poll('Whisker menu',async()=> (await tops())?.find(t=>t.visible && t.title === 'Whisker Menu'));
	console.log('whisker menu',menu,'favorites',await config(['-p',favorites]));
	await screenshot('whisker-favorites');
	if (!inspect) {
		const favoriteOrder=async()=> (await config(['-p',favorites])).split('\n').filter(v=>v.endsWith('.desktop'));
		const before=await favoriteOrder();
		assert.deepEqual(before,['xfce4-terminal-emulator.desktop','xfce4-file-manager.desktop']);
		await page.drag(menu.x+110,menu.y+108,0,54);
		await pause(700);
		await screenshot('whisker-reordered');
		await page.key('Escape');
		const after=await poll('Whisker favorites reordered',favoriteOrder,v=>JSON.stringify(v)!==JSON.stringify(before),15000);
		assert.deepEqual(after,[before[1],before[0],...before.slice(2)]);
		console.log('PASS whisker favorites',before,after);
	}

}

try {
	await page.goto(url);
	await poll('native shell', () => page.eval("document.querySelector('#vibeos-root')?.dataset.nativeShell"), v => v === 'native', 180000);
	await page.eval("document.querySelector('.vo-welcome .vo-welcome-button.vo-welcome-primary')?.click()");
	console.log('PASS', engine, 'native shell booted');
	if (!panelOnly && !extraOnly) {
		await launch(['xfrun4']);
		const run = await poll('run dialog', async () => (await tops())?.find(t => t.visible && !t.temp && (t.app_id === 'xfce4-appfinder' || t.app_id === 'xfrun4')));
		const runRect = await poll('run dialog canvas', () => windowRect(run.title));
		await page.click(runRect.x + 100, runRect.y + 30);
		await pause(500);
		for (const key of 'xfce4-about') {
			await page.key(key);
			await pause(350);
		}
		await page.key('Enter');
		const about = await poll('xfce4-about launched by xfrun4', async () => (await tops())?.find(t => t.visible && !t.temp && (t.app_id === 'xfce4-about' || /About Xfce/i.test(t.title))));
		await screenshot('completion');
		await closeWindow(about.id);
		await poll('about closed', async () => !(await tops())?.some(t => t.id === about.id && t.visible));
		console.log('PASS', engine, 'xfrun4 typed xfce4-about and Return launched About Xfce', run.id, about.id);

		await page.eval("window.vibeosApps.open(window.vibeosApps.list().find(a=>a.name==='vibeBrowser').id)");
		await pause(1000);
		const visibleMenu = async () => (await tops())?.find(t => t.temp && t.visible && t.x < 60 && t.height > 100);
		await page.key('Meta');
		await poll('native menu with HTML browser active', visibleMenu);
		await page.key('ArrowDown');
		await page.key('ArrowDown');
		await screenshot('menu-keys');
		await page.key('Escape');
		await poll('native menu dismissed', async () => !(await visibleMenu()));
		console.log('PASS', engine, 'native menu takes keys over HTML browser and Escape dismisses it');

		await launch(['thunar']);
		const thunar = await poll('Thunar', async () => (await tops())?.find(t => t.visible && !t.temp && /thunar/i.test(t.app_id ?? '')));
		const thunarRect = await poll('Thunar surface', () => windowRect(thunar.title));
		await page.click(thunarRect.x + 18, thunarRect.y + 12);
		await poll('File menu', async () => (await tops())?.find(t => t.temp && t.visible && t.transient_for === thunar.id));
		await page.key('Escape');
		await poll('File menu dismissed', async () => !(await tops())?.some(t => t.temp && t.visible && t.transient_for === thunar.id));
		await closeWindow(thunar.id);
		console.log('PASS', engine, 'Thunar File menu Escape');
	}

	if (!extraOnly) {
		await launch(['xfce4-panel', '--preferences']);
		const pref = await poll('Panel Preferences', () => windowRect('Panel Preferences'));
		await pause(500);
		console.log('Panel Preferences canvas', pref);
		await screenshot('panel-preferences');
		// Offsets are relative to the native content (not the vibeOS titlebar).
		await page.click(pref.x + 237, pref.y + 72);
		await pause(700);
		await screenshot('items-before');
		const before = await ids();
		assert.ok(before.length > 2, JSON.stringify(before));
		console.log('Panel plugin order before drag', before);
		if (!inspect) {
			// Record the real and grabbed surface IDs for diagnostics. This wraps
			// the input stream without changing any event or window state.
			await session(`(s,w)=>{
				const send = w.sendInput;
				w.gtkInputTrace = [];
				w.sendInput = function(type,args) {
					if (['m','b','B','e','l'].includes(type)) {
						w.gtkInputTrace.push([type,...args]);
						if (w.gtkInputTrace.length > 100) w.gtkInputTrace.shift();
					}
					return send.call(this,type,args);
				};
				return true;
			}`);
			await page.drag(pref.x + 112, pref.y + 117, 0, 35);
			await screenshot('items-after');
			const after = await poll('panel order changed by dragging a row', ids, v => JSON.stringify(v) !== JSON.stringify(before), 12000);
			assert.deepEqual(after, [before[1], before[0], ...before.slice(2)], 'first row moves after second row');
			await page.drag(pref.x + 112, pref.y + 117, 0, 35);
			await poll('reverse drag restores order', ids, v => JSON.stringify(v) === JSON.stringify(before), 12000);
			console.log('PASS', engine, 'panel order changed by drag', before, '->', after, 'and restored');
		}
		await closeWindow(pref.id);
	}
	if (extras) await testExtraLists();
	assert.deepEqual(page.errors, [], 'uncaught browser errors');
	assert.doesNotMatch((await session('(s,w)=>w.vibeosGtkLog?.join("\\n")')) ?? '', /vibeos-host: FAIL|RuntimeError|gdk_window_get_screen: assertion|gdk_screen_get_root_window: assertion/, 'native drag worker errors');
} catch (error) {
	await screenshot('failure').catch(() => {});
	console.error('FAIL', engine, error);
	console.error('toplevels', await tops().catch(() => null));
	console.error('GTK log', await session('(s,w)=>w.vibeosGtkLog?.slice(-60)').catch(() => null));
	console.error('pointer trace', await session('(s,w)=>w.gtkInputTrace').catch(() => null));
	process.exitCode = 1;
} finally {
	await page.close();
}
