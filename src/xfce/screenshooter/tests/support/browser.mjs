// Fresh-profile Chromium (CDP) and Firefox (BiDi) drivers for the screenshooter
// differential. Serves a built dist with cross-origin isolation. Invoke the
// callers through slot browser; Firefox headed only under xvfb-run.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve, join, extname } from 'node:path';

export const pause = ms => new Promise(done => setTimeout(done, ms));
export async function poll(read, label, timeout = 90000) {
	const end = Date.now() + timeout;
	let last;
	while (Date.now() < end) {
		try { if (last = await read()) return last; } catch (error) { last = error.message; }
		await pause(250);
	}
	throw Error('Timed out: ' + label + ': ' + JSON.stringify(last));
}
const types = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.woff':'font/woff','.jpg':'image/jpeg','.webp':'image/webp'};
export async function serve(root) {
	const dist = resolve(root);
	const server = createServer(async (req, res) => {
		try {
			const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
			let file = resolve(dist, '.' + path);
			if (file !== dist && !file.startsWith(dist + '/')) throw Error('outside dist');
			if ((await stat(file)).isDirectory()) {
				if (!path.endsWith('/')) { res.writeHead(308, {location: path + '/'}); res.end(); return; }
				file = join(file, 'index.html');
			}
			const info = await stat(file);
			res.writeHead(200, {'content-type': types[extname(file)] ?? 'application/octet-stream', 'content-length': info.size,
				'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless', 'cache-control': 'no-cache'});
			createReadStream(file).pipe(res);
		} catch { res.writeHead(404); res.end('not found'); }
	});
	await new Promise(done => server.listen(0, '127.0.0.1', done));
	return {origin: 'http://127.0.0.1:' + server.address().port, close: () => server.close()};
}
class Protocol {
	constructor(socket) {
		this.socket = socket; this.next = 0; this.pending = new Map(); this.events = [];
		socket.addEventListener('message', event => {
			const msg = JSON.parse(event.data), pending = this.pending.get(msg.id);
			if (msg.method) { this.events.push(msg); if (this.events.length > 2000) this.events.shift(); }
			if (!pending) return;
			clearTimeout(pending.timer); this.pending.delete(msg.id);
			if (msg.error || msg.type === 'error') pending.reject(Error(JSON.stringify(msg)));
			else pending.resolve(msg.result);
		});
	}
	static async open(url) {
		const ws = new WebSocket(url);
		await new Promise((ok, fail) => { ws.addEventListener('open', ok, {once: true}); ws.addEventListener('error', fail, {once: true}); });
		return new Protocol(ws);
	}
	call(method, params = {}, timeout = 60000) {
		const id = ++this.next;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.pending.delete(id); reject(Error('Protocol timeout ' + method)); }, timeout);
			this.pending.set(id, {resolve, reject, timer});
			this.socket.send(JSON.stringify({id, method, params}));
		});
	}
	close() { this.socket.close(); }
}
// CDP key descriptions and the WebDriver key code points for the same keys.
const keys = {
	Enter: ['Enter', 13, '', '\r'], Escape: ['Escape', 27, ''], Tab: ['Tab', 9, ''], ' ': ['Space', 32, '', ' '],
	ArrowDown: ['ArrowDown', 40, ''], ArrowUp: ['ArrowUp', 38, ''], ArrowLeft: ['ArrowLeft', 37, ''], ArrowRight: ['ArrowRight', 39, ''],
	F1: ['F1', 112, ''], PrintScreen: ['PrintScreen', 44, null], Shift: ['ShiftLeft', 16, ''], Alt: ['AltLeft', 18, ''], Control: ['ControlLeft', 17, ''],
};
export async function openBrowser(browser, scale, {width = 1280, height = 800, headed = false} = {}) {
	const profile = await mkdtemp(join(process.env.SCREENSHOOTER_PROFILES ?? '/tmp', 'screenshooter-profile-'));
	let child, protocol, commands, output = '';
	if (browser === 'chromium') {
		const executable = process.env.CHROMIUM ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
		child = spawn(executable, [...(headed ? [] : ['--headless=new']), '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--remote-debugging-port=0', '--window-size=' + width + ',' + height, '--force-device-scale-factor=' + scale, '--user-data-dir=' + profile, 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
		child.stderr.on('data', bytes => output += bytes);
		const port = await poll(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0], 'Chromium private port', 15000);
		const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
		protocol = await Protocol.open(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
		await protocol.call('Page.enable'); await protocol.call('Runtime.enable');
		await protocol.call('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: scale, mobile: false});
		const mouse = async (type, x, y, extra = {}) => protocol.call('Input.dispatchMouseEvent', {type, x, y, ...extra});
		commands = {
			navigate: url => protocol.call('Page.navigate', {url}),
			eval: async expression => {
				const result = await protocol.call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
				if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails).slice(0, 2000));
				return result.result.value;
			},
			key: async (key, modifiers = []) => {
				const bits = {Alt: 1, Control: 2, Meta: 4, Shift: 8}, mods = modifiers.reduce((sum, m) => sum | bits[m], 0);
				for (const m of modifiers) await protocol.call('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: m, code: keys[m][0], windowsVirtualKeyCode: keys[m][1], modifiers: mods});
				const [code, vk, , text] = keys[key] ?? [/^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase() : /^[0-9]$/.test(key) ? 'Digit' + key : '', key.toUpperCase().charCodeAt(0), null, key];
				const insert = text && !modifiers.some(m => m === 'Control' || m === 'Alt');
				await protocol.call('Input.dispatchKeyEvent', {type: insert ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(insert ? {text, unmodifiedText: text} : {})});
				await protocol.call('Input.dispatchKeyEvent', {type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: mods});
				for (const m of [...modifiers].reverse()) await protocol.call('Input.dispatchKeyEvent', {type: 'keyUp', key: m, code: keys[m][0], windowsVirtualKeyCode: keys[m][1], modifiers: 0});
			},
			move: (x, y) => mouse('mouseMoved', x, y),
			click: async (x, y) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, {button: 'left', buttons: 1, clickCount: 1}); await mouse('mouseReleased', x, y, {button: 'left', buttons: 0, clickCount: 1}); },
			drag: async (x, y, x2, y2, steps = 8) => {
				await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, {button: 'left', buttons: 1, clickCount: 1});
				for (let i = 1; i <= steps; i++) { await mouse('mouseMoved', x + (x2 - x) * i / steps, y + (y2 - y) * i / steps, {button: 'left', buttons: 1}); await pause(20); }
				await mouse('mouseReleased', x2, y2, {button: 'left', buttons: 0, clickCount: 1});
			},
			shot: async () => (await protocol.call('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false})).data,
		};
	} else {
		await writeFile(join(profile, 'user.js'), 'user_pref("layout.css.devPixelsPerPx", "' + scale + '.0");\n');
		child = spawn(process.env.FIREFOX ?? 'firefox', [...(headed ? [] : ['--headless']), '--no-remote', '--profile', profile, '--remote-debugging-port', '0', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
		child.stdout.on('data', bytes => output += bytes); child.stderr.on('data', bytes => output += bytes);
		const endpoint = await poll(() => output.match(/WebDriver BiDi listening on (ws:\/\/[^\s]+)/)?.[1], 'Firefox private BiDi', 20000);
		protocol = await Protocol.open(endpoint + '/session');
		await protocol.call('session.new', {capabilities: {alwaysMatch: {acceptInsecureCerts: true}}});
		const {contexts} = await protocol.call('browsingContext.getTree', {maxDepth: 0});
		const context = contexts[0].context;
		await protocol.call('browsingContext.setViewport', {context, viewport: {width, height}, devicePixelRatio: scale});
		const actions = list => protocol.call('input.performActions', {context, actions: list});
		const value = key => keys[key]?.[2] ?? key;
		commands = {
			navigate: url => protocol.call('browsingContext.navigate', {context, url, wait: 'interactive'}),
			eval: async expression => {
				const result = await protocol.call('script.evaluate', {expression, target: {context}, awaitPromise: true});
				if (result.type === 'exception') throw Error(JSON.stringify(result).slice(0, 2000));
				return result.result.value;
			},
			key: async (key, modifiers = []) => {
				if (key === 'PrintScreen') throw Error('WebDriver has no PrintScreen key');
				const down = [...modifiers.map(m => ({type: 'keyDown', value: value(m)})), {type: 'keyDown', value: value(key)}];
				const up = [{type: 'keyUp', value: value(key)}, ...[...modifiers].reverse().map(m => ({type: 'keyUp', value: value(m)}))];
				await actions([{type: 'key', id: 'keyboard', actions: [...down, ...up]}]);
			},
			move: (x, y) => actions([{type: 'pointer', id: 'mouse', parameters: {pointerType: 'mouse'}, actions: [{type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 0}]}]),
			click: (x, y) => actions([{type: 'pointer', id: 'mouse', parameters: {pointerType: 'mouse'}, actions: [{type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 0}, {type: 'pointerDown', button: 0}, {type: 'pointerUp', button: 0}]}]),
			drag: (x, y, x2, y2) => actions([{type: 'pointer', id: 'mouse', parameters: {pointerType: 'mouse'}, actions: [{type: 'pointerMove', x: Math.round(x), y: Math.round(y), duration: 0}, {type: 'pointerDown', button: 0}, {type: 'pointerMove', x: Math.round(x2), y: Math.round(y2), duration: 200}, {type: 'pointerUp', button: 0}]}]),
			shot: async () => (await protocol.call('browsingContext.captureScreenshot', {context, origin: 'viewport', format: {type: 'image/png'}})).data,
		};
	}
	commands.output = () => output;
	commands.close = async () => {
		protocol?.close();
		if (child && child.exitCode === null) {
			const exited = new Promise(done => child.once('exit', done));
			child.kill('SIGTERM');
			await Promise.race([exited, pause(3000)]);
			if (child.exitCode === null) { child.kill('SIGKILL'); await exited; }
		}
		await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200});
	};
	return commands;
}
// The page helpers below run inside the desktop page.
export const sessionExpr = `[...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession}catch{return false}}).contentWindow.vibeosSession`;
export async function bootDesktop(page, url) {
	await page.navigate(url);
	await poll(() => page.eval('document.readyState === "complete" && !!document.querySelector("#vibeos-root")'), 'page document', 30000);
	await page.eval('window.dispatchEvent(new Event("resize")); true');
	await poll(() => page.eval(`(async()=>{const root=document.querySelector('#vibeos-root');const frame=[...document.querySelectorAll('iframe')].find(f=>{try{return !!f.contentWindow.vibeosSession}catch{return false}});if(!frame||document.getElementById('vo-loader')||root?.dataset.nativeShell!=='native')return null;const p=await frame.contentWindow.vibeosSession.processes();return p.some(x=>x.name==='xfdesktop')&&p.some(x=>x.name==='xfce4-panel');})()`), 'native desktop', 150000);
	await pause(1500);
	const welcome = await page.eval(`(()=>{const e=document.querySelector('.vo-welcome-primary');if(!e)return null;const r=e.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2});})()`);
	if (welcome) { const {x, y} = JSON.parse(welcome); await page.click(x, y); await pause(500); }
}
// Runs an expression that returns a promise, without holding the protocol
// call open (WebDriver BiDi times out long awaits).
export async function task(page, expression, label, timeout = 60000) {
	const id = 'screenshooterTask' + Math.random().toString(36).slice(2);
	await page.eval(`(()=>{window.${id}=null;Promise.resolve().then(()=>${expression}).then(value=>window.${id}=JSON.stringify({value}),error=>window.${id}=JSON.stringify({error:String(error&&error.stack||error)}));return true;})()`);
	const result = JSON.parse(await poll(() => page.eval(`window.${id}`), label, timeout));
	await page.eval(`delete window.${id}; true`);
	if (result.error) throw Error(label + ': ' + result.error);
	return result.value;
}
