// The JS Mousepad and Thunar as GtkApplication processes in a real native
// session, in Chromium (CDP) or Firefox (WebDriver BiDi), with
// ?native-mousepad=1&native-thunar=1. Checks, through the session frame's
// vibeosSession and the WM's windows:
// - the first mousepad is a kernel process that maps a native window;
// - a second `mousepad FILE` opens a tab in that window and exits 0, and
//   --opening-mode=window maps a second window in the same process;
// - `mousepad --version` prints the upstream text without a window;
// - `mousepad --quit` closes the primary, which exits with status 0;
// - the first `Thunar DIR` owns org.xfce.FileManager and maps a window, a
//   DisplayFolder call over the session bus opens a second one, and
//   `Thunar --quit` ends it with status 0.
// It fails on a worker error, a FAIL line in the session log or an
// uncaught page error.
//
//   VIBEOS_CDP_PORT=9652 node tooling/smoke-gapplication-ports.mjs
//   VIBEOS_CDP_PORT=9653 xvfb-run -a node tooling/smoke-gapplication-ports.mjs --firefox
//
// VIBEOS_TEST_URL (default http://127.0.0.1:4321/) is a server with the
// staged session runtime; VIBEOS_CDP_PORT (required, never 9357) is the
// debugging port of the browser the smoke starts; VIBEOS_SCALE=2 sets the
// device pixel ratio; VIBEOS_NATIVE_SLOW=2 doubles the timeouts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const firefox = process.argv.includes('--firefox');
const base = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4321/';
const url = base + (base.includes('?') ? '&' : '?') + 'native-mousepad=1&native-thunar=1';
const port = Number(process.env.VIBEOS_CDP_PORT);
const scale = Number(process.env.VIBEOS_SCALE ?? '1') || 1;
const slow = Number(process.env.VIBEOS_NATIVE_SLOW ?? '1') || 1;
const T = (ms) => Math.round(ms * slow);
assert.ok(port && port !== 9357, 'set a private VIBEOS_CDP_PORT');

const hook = `() => {
	if (window.__vibeosErrors) return;
	window.__vibeosErrors = [];
	window.addEventListener('error', (event) => window.__vibeosErrors.push(location.pathname + ': ' + String(event.message).slice(0, 2000)));
	window.addEventListener('unhandledrejection', (event) => window.__vibeosErrors.push(location.pathname + ': unhandled rejection ' + String(event.reason && (event.reason.stack || event.reason)).slice(0, 2000)));
}`;

async function chromiumPage() {
	const browser = await launchBrowser(port, 'gapplication-ports');
	const page = await openPage(browser.endpoint);
	if (scale !== 1) await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: scale, mobile: false });
	await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${hook})()` });
	return {
		engine: `Chromium ${browser.version} at ${scale}x`,
		goto: (to) => page.goto(to),
		eval: async (expression) => JSON.parse((await page.eval(`Promise.resolve(${expression}).then((v) => JSON.stringify(v))`)) ?? 'null'),
		async f5(){
			await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'F5',code:'F5',windowsVirtualKeyCode:116});
			await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'F5',code:'F5',windowsVirtualKeyCode:116});
		},
		async ctrlKey(key,shift=false) {
			const special=key==='PageUp'||key==='PageDown';const vk=special?(key==='PageUp'?33:34):key.toUpperCase().charCodeAt(0),code=special?key:'Key'+key.toUpperCase(),modifiers=shift?10:2;
			await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Control',code:'ControlLeft',modifiers:2,windowsVirtualKeyCode:17});
			if(shift)await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Shift',code:'ShiftLeft',modifiers,windowsVirtualKeyCode:16});
			await page.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:shift?key.toUpperCase():key,code,modifiers,windowsVirtualKeyCode:vk});
			await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:shift?key.toUpperCase():key,code,modifiers,windowsVirtualKeyCode:vk});
			if(shift)await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Shift',code:'ShiftLeft',modifiers:2,windowsVirtualKeyCode:16});
			await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Control',code:'ControlLeft',modifiers:0,windowsVirtualKeyCode:17});
		},
		uncaught: () => page.errors,
		close: async () => { await page.close(); await browser.close(); },
	};
}

async function firefoxPage() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-gapplication-firefox-'));
	await writeFile(join(profile, 'user.js'), `user_pref("layout.css.devPixelsPerPx", "${scale}.0");\n`);
	const child = spawn(process.env.VIBEOS_FIREFOX ?? 'firefox', [
		...(process.env.DISPLAY ? [] : ['--headless']),
		'--no-remote', '--profile', profile, '--width=1280', '--height=800',
		`--remote-debugging-port=${port}`, '--remote-allow-hosts=127.0.0.1', 'about:blank',
	], { stdio: 'ignore' });
	let socket = null;
	for (let i = 0; i < 200 && !socket; i++) {
		try {
			socket = await new Promise((resolve, reject) => {
				const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
				ws.addEventListener('open', () => resolve(ws), { once: true });
				ws.addEventListener('error', reject, { once: true });
			});
		} catch { await pause(200); }
	}
	const close = async () => {
		socket?.close();
		if (child.exitCode === null) {
			child.kill('SIGTERM');
			await Promise.race([new Promise((resolve) => child.once('exit', resolve)), pause(3000)]);
			if (child.exitCode === null) child.kill('SIGKILL');
		}
		await rm(profile, { recursive: true, force: true });
	};
	if (!socket) { await close(); throw Error(`Firefox did not open BiDi port ${port}`); }
	let id = 0;
	const pending = new Map(), uncaught = [];
	socket.addEventListener('message', ({ data }) => {
		const message = JSON.parse(data);
		if (message.method === 'log.entryAdded') {
			const entry = message.params;
			if (entry.type === 'javascript' && entry.level === 'error') uncaught.push(String(entry.text).slice(0, 2000));
			return;
		}
		const request = pending.get(message.id);
		if (!request) return;
		pending.delete(message.id);
		if (message.type === 'error') request.reject(Error(`${message.error}: ${message.message}`));
		else request.resolve(message.result);
	});
	const send = (method, params = {}) => new Promise((resolve, reject) => {
		const n = ++id;
		pending.set(n, { resolve, reject });
		socket.send(JSON.stringify({ id: n, method, params }));
	});
	const session = await send('session.new', { capabilities: {} });
	await send('session.subscribe', { events: ['log.entryAdded'] });
	await send('script.addPreloadScript', { functionDeclaration: hook });
	const context = (await send('browsingContext.getTree', {})).contexts[0].context;
	return {
		engine: `Firefox ${session.capabilities.browserVersion} at ${scale}x`,
		goto: (to) => send('browsingContext.navigate', { context, url: to, wait: 'none' }),
		eval: async (expression) => {
			const result = await send('script.evaluate', { expression: `Promise.resolve(${expression}).then((v) => JSON.stringify(v))`, target: { context }, awaitPromise: true });
			if (result.type === 'exception') throw Error(result.exceptionDetails.text);
			return JSON.parse(result.result.value ?? 'null');
		},
		async f5(){
			await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions:[{type:'keyDown',value:'\uE035'},{type:'keyUp',value:'\uE035'}]}]});
		},
		async ctrlKey(key,shift=false){
			const value=key==='PageUp'?'\uE00E':key==='PageDown'?'\uE00F':shift?key.toUpperCase():key;
			await send('input.performActions',{context,actions:[{type:'key',id:'keyboard',actions:[{type:'keyDown',value:'\uE009'},...(shift?[{type:'keyDown',value:'\uE008'}]:[]),{type:'keyDown',value},{type:'keyUp',value},...(shift?[{type:'keyUp',value:'\uE008'}]:[]),{type:'keyUp',value:'\uE009'}]}]});
		},
		uncaught: () => uncaught,
		close,
	};
}

const page = await (firefox ? firefoxPage() : chromiumPage());
const frame = `document.querySelector('iframe[data-gtk-wm-app="native-session"]')`;
const inSession = (body) => `(async () => { const f = ${frame}; const s = f && f.contentWindow.vibeosSession; if (!s) return null; ${body} })()`;
const sessionLog = async () => (await page.eval(`(() => { const f = ${frame}; return f ? [...(f.contentWindow.vibeosGtkLog || [])].map(String) : []; })()`)) ?? [];
const failures = async () => {
	const log = (await sessionLog()).filter((line) => /worker sent an error| FAIL /.test(` ${line}`));
	const events = (await page.eval(`[...(window.__vibeosErrors || []), ...((${frame}?.contentWindow.__vibeosErrors) || [])]`)) ?? [];
	return [...log, ...events, ...page.uncaught().map((text) => 'uncaught: ' + text)];
};
const poll = async (label, read, timeout) => {
	const deadline = Date.now() + timeout;
	for (;;) {
		assert.deepEqual(await failures(), [], `a worker error while waiting for ${label}`);
		const value = await read().catch(() => null);
		if (value != null && value !== false) return value;
		if (Date.now() > deadline) throw Error(`timed out waiting for ${label}`);
		await pause(250);
	}
};
// the WM toplevels a native port maps, with the pid sessionPage records
const windows = (portId) => page.eval(`[...document.querySelectorAll('.vo-window[data-app-id="native-${portId}"]')].map((e) => ({ pid: Number(e.dataset.gtkPid || 0), title: e.querySelector('.vo-window-title')?.textContent ?? '' }))`);
const run = (argv) => page.eval(inSession(`return await s.run(${JSON.stringify(argv)});`));
// the kernel names a process by its argv[0] basename
const exitLine = (pid) => poll(`pid ${pid} to exit`, async () => (await sessionLog()).find((line) => new RegExp(`^kernel: [^\\[ ]+\\[${pid}\\] (exited with status|killed by signal) `).test(line)), T(30000));

let failed = false;
try {
	await page.goto(url);
	await poll('the native shell to take over', () => page.eval(`performance.getEntriesByName('vibeos:shell-native').length > 0 || null`), T(180000));
	await page.eval(inSession(`await s.ready; await s.fs('write', '/home/user/gapp-a.txt', new TextEncoder().encode('alpha\\n\\t😀xyz\\n')); await s.fs('write', '/home/user/gapp-b.txt', new TextEncoder().encode('beta\\r\\n')); await s.fs('mkdir','/home/user/gapp-folders'); await s.fs('mkdir','/home/user/gapp-folders/One'); await s.fs('mkdir','/home/user/gapp-folders/Two'); return true;`));

	// The desktop and panel launch path (openNativeSessionApp uses these).
	// Regression: native-mousepad=1 in Firefox at 2x threw from launchNative.
	assert.equal(await page.eval(inSession(`return s.replacesNative('mousepad');`)), true, 'replacesNative mousepad');
	const launched = await page.eval(inSession(`try { return { ok: await s.launchNative(['mousepad', '/home/user/gapp-a.txt'], { XDG_DATA_DIRS: '/home/user/.local/share/vibeos:/usr/local/share:/usr/share' }) }; } catch (error) { return { error: String(error && (error.stack || error.message || error)) }; }`));
	assert.deepEqual(launched.error, undefined, 'launchNative threw: ' + JSON.stringify(launched.error));
	assert.equal(launched.ok, true, 'launchNative returned true');
	const launchedWindow = await poll('the launchNative Mousepad window', async () => (await windows('mousepad')).find((w) => /gapp-a\.txt - Mousepad$/.test(w.title)), T(60000));
	// close it so the pid-tracked checks below start clean
	await page.eval(inSession(`return s.kill(${launchedWindow.pid}, 'SIGTERM');`));
	await poll('the launchNative window to close', async () => (await windows('mousepad')).length === 0, T(30000));

	// Mousepad
	const primary = await page.eval(inSession(`return s.spawn(['mousepad', '--line=2', '--column=9', '/home/user/gapp-a.txt']).pid;`));
	assert.ok(Number.isInteger(primary), 'spawn returned a pid: ' + JSON.stringify(primary));
	await poll('the Mousepad window', async () => (await windows('mousepad')).find((w) => w.pid === primary && /gapp-a\.txt - Mousepad$/.test(w.title)), T(60000));
	// The real page selection is the CLI cursor; count Unicode scalars, not
	// UTF-16 code units. Then open the signed Go To dialog with a trusted key.
	const editor = '.vo-window[data-app-id="native-mousepad"] .g-text[contenteditable]';
	const cursor = () => page.eval(`(() => {const e=document.querySelector(${JSON.stringify(editor)}),s=document.getSelection();if(!e||!s?.focusNode||!e.contains(s.focusNode))return null;const r=document.createRange();r.setStart(e,0);r.setEnd(s.focusNode,s.focusOffset);return Array.from(r.toString()).length;})()`);
	await poll('CLI caret at the requested line and visual column', async () => await cursor()===8, T(30000));
	await page.ctrlKey('l');
	await poll('Go To dialog', () => page.eval(`[...document.querySelectorAll('.vo-window[data-app-id="native-mousepad"]')].some(e=>e.querySelector('.vo-window-title')?.textContent==='Go To')`), T(15000));
	const initial = await page.eval(`(() => {const w=[...document.querySelectorAll('.vo-window')].find(e=>e.querySelector('.vo-window-title')?.textContent==='Go To');return [...w.querySelectorAll('input[role=spinbutton]')].map(e=>Number(e.value));})()`);
	assert.deepEqual(initial,[2,9],'Go To initial line and visual column');
	await page.eval(`(() => {const w=[...document.querySelectorAll('.vo-window')].find(e=>e.querySelector('.vo-window-title')?.textContent==='Go To');const [line,col]=w.querySelectorAll('input[role=spinbutton]');line.value='-2';line.dispatchEvent(new Event('change',{bubbles:true}));col.value='-1';col.dispatchEvent(new Event('change',{bubbles:true}));[...w.querySelectorAll('button')].find(e=>e.textContent.trim()==='Jump to').click();return true;})()`);
	await poll('Go To caret at signed line and column', async () => await cursor()===11, T(15000));
	console.log(`PASS ${page.engine}: Mousepad CLI caret and Go To signed coordinates`);
	const editorText=()=>page.eval(`document.querySelector(${JSON.stringify(editor)})?.textContent??null`);
	const beforeEdit=await editorText();
	await page.ctrlKey('a');await page.ctrlKey('x');
	await poll('Cut clears the selected text',async()=>await editorText()==='',T(15000));
	await page.ctrlKey('v');
	await poll('Paste restores the clipboard text',async()=>await editorText()===beforeEdit,T(15000));
	await page.ctrlKey('s');
	await poll('Save clears the modified title',async()=>{const list=await windows('mousepad');return list.length===1&&!list[0].title.startsWith('*');},T(15000));
	console.log(`PASS ${page.engine}: Mousepad shared clipboard Cut/Paste and Save`);

	// Untitled Save opens the real guest chooser. Verify bytes from the guest
	// filesystem, not just the title or a successful dialog response.
	const hasDialog=title=>page.eval(`[...document.querySelectorAll('.vo-window')].some(e=>e.querySelector('.vo-window-title')?.textContent===${JSON.stringify(title)})`);
	const focusEditor=()=>poll('active Mousepad editor focus',()=>page.eval(`(() => {const w=[...document.querySelectorAll('.vo-window[data-app-id="native-mousepad"]')].find(e=>e.querySelector('.vo-window-title')?.textContent.endsWith(' - Mousepad'));const e=[...w?.querySelectorAll('.g-text[contenteditable]')??[]].find(e=>e.getBoundingClientRect().width>0&&getComputedStyle(e).visibility==='visible'&&!e.closest('[inert]'));e?.focus();return document.activeElement===e;})()`),T(10000));
	const clickButton=(title,label)=>page.eval(`(() => {const w=[...document.querySelectorAll('.vo-window')].find(e=>e.querySelector('.vo-window-title')?.textContent===${JSON.stringify(title)});const b=[...w?.querySelectorAll('button')??[]].find(e=>e.textContent.trim()===${JSON.stringify(label)}&&!e.disabled);if(!b)return false;b.click();return true;})()`);
	const nameFile=async name=>{
		await poll('Save As dialog',()=>hasDialog('Save As'),T(15000));
		await page.eval(`(() => {const w=[...document.querySelectorAll('.vo-window')].find(e=>e.querySelector('.vo-window-title')?.textContent==='Save As');const e=w.querySelector('input[aria-label="Name"]');e.value=${JSON.stringify(name)};e.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
		await poll('Save As directory ready',()=>page.eval(`(() => {const w=[...document.querySelectorAll('.vo-window')].find(e=>e.querySelector('.vo-window-title')?.textContent==='Save As');return [...w?.querySelectorAll('button')??[]].some(b=>b.textContent.trim()==='Save'&&!b.disabled);})()`),T(20000));
		assert.ok(await clickButton('Save As','Save'));
	};
	// The window title follows the worker; the page's notebook follows a
	// later state message. Paste only once the visible editor is the new,
	// empty Untitled document, or the keys land in the previous tab.
	const untitledFocused=()=>poll('the new Untitled editor',()=>page.eval(`(() => {const w=[...document.querySelectorAll('.vo-window[data-app-id="native-mousepad"]')].find(e=>/Untitled \\d+ - Mousepad$/.test(e.querySelector('.vo-window-title')?.textContent??''));const e=[...w?.querySelectorAll('.g-text[contenteditable]')??[]].find(e=>e.getBoundingClientRect().width>0&&getComputedStyle(e).visibility==='visible'&&!e.closest('[inert]'));if(!e||e.textContent!=='')return false;e.focus();return document.activeElement===e;})()`),T(15000));
	const readGuest=path=>page.eval(inSession(`return Array.from(await s.fs('read',${JSON.stringify(path)}));`));
	const expected=Array.from(new TextEncoder().encode(beforeEdit));
	await focusEditor();await page.ctrlKey('n');
	await poll('untitled tab',async()=> (await windows('mousepad')).some(w=>/Untitled \d+ - Mousepad$/.test(w.title)),T(15000));
	await untitledFocused();await page.ctrlKey('v');
	await poll('untitled modified',async()=> (await windows('mousepad')).some(w=>/^\*Untitled \d+ - Mousepad$/.test(w.title)),T(15000));
	await page.ctrlKey('s');await nameFile('gapp-save-as.txt');
	await poll('Save As title',async()=> (await windows('mousepad')).some(w=>w.title==='~/gapp-save-as.txt - Mousepad'),T(20000));
	assert.deepEqual(await readGuest('/home/user/gapp-save-as.txt'),expected);
	await focusEditor();await page.ctrlKey('s',true);await nameFile('gapp-b.txt');
	await poll('overwrite confirmation',()=>hasDialog('Confirm Replace'),T(15000));
	assert.ok(await clickButton('Confirm Replace','Cancel'));
	await poll('overwrite canceled',async()=>!(await hasDialog('Confirm Replace')),T(10000));
	assert.deepEqual(await readGuest('/home/user/gapp-b.txt'),Array.from(new TextEncoder().encode('beta\r\n')));
	await focusEditor();await page.ctrlKey('w');
	await poll('original tab restored',async()=> (await windows('mousepad')).some(w=>w.title==='~/gapp-a.txt - Mousepad'),T(15000));
	await focusEditor();await page.ctrlKey('n');
	await poll('second untitled',async()=> (await windows('mousepad')).some(w=>/Untitled \d+ - Mousepad$/.test(w.title)),T(15000));
	await untitledFocused();await page.ctrlKey('v');
	await poll('second untitled modified',async()=> (await windows('mousepad')).some(w=>/^\*Untitled \d+ - Mousepad$/.test(w.title)),T(15000));
	await page.ctrlKey('w');
	await poll('Save Changes dialog',()=>hasDialog('Save Changes'),T(15000));
	assert.ok(await clickButton('Save Changes','Save'));
	await nameFile('gapp-save-close.txt');
	await poll('Save on close returns to original tab',async()=> (await windows('mousepad')).length===1&&(await windows('mousepad'))[0].title==='~/gapp-a.txt - Mousepad',T(20000));
	assert.deepEqual(await readGuest('/home/user/gapp-save-close.txt'),expected);
	console.log(`PASS ${page.engine}: Mousepad Save As guest bytes, overwrite cancel and Save on Close`);
	// WM-close is a separate path from Ctrl+W; a canceled delete event must
	// retain the same mounted view and accept a second close request.
	assert.equal((await run(['mousepad','--opening-mode=window','/home/user/gapp-save-close.txt'])).code,0);
	const closeTitle='~/gapp-save-close.txt - Mousepad';
	const closeWindowId=await poll('separate window for WM-close',()=>page.eval(`[...document.querySelectorAll('.vo-window[data-app-id="native-mousepad"]')].find(w=>w.querySelector('.vo-window-title')?.textContent===${JSON.stringify(closeTitle)})?.dataset.windowId??null`),T(30000));
	const closeSelector=`[data-window-id="${closeWindowId}"]`;
	await poll('second window editor focus',()=>page.eval(`(() => {const e=document.querySelector(${JSON.stringify(closeSelector+' .g-text[contenteditable]')});e?.focus();return document.activeElement===e;})()`),T(15000));
	await page.ctrlKey('a');await page.ctrlKey('x');
	await poll('second window modified',async()=> (await windows('mousepad')).some(w=>w.title==='*'+closeTitle),T(15000));
	const clickWmClose=()=>page.eval(`(() => {const b=document.querySelector(${JSON.stringify(closeSelector+' .vo-window-close')});b?.click();return !!b;})()`);
	assert.ok(await clickWmClose());await poll('WM Save Changes',()=>hasDialog('Save Changes'),T(15000));
	assert.ok(await clickButton('Save Changes','Cancel'));
	await poll('WM close canceled',async()=> !(await hasDialog('Save Changes'))&&(await windows('mousepad')).some(w=>w.title==='*'+closeTitle),T(15000));
	await poll('WM close rearmed',async()=>{await clickWmClose();return await hasDialog('Save Changes');},T(15000));
	assert.ok(await clickButton('Save Changes',"Don't Save"));
	await poll('WM close discarded document',()=>page.eval(`!document.querySelector(${JSON.stringify(closeSelector)})`),T(15000));
	assert.deepEqual(await readGuest('/home/user/gapp-save-close.txt'),expected);
	console.log(`PASS ${page.engine}: Mousepad WM-close cancel retains original view and re-arms close`);

	// F5 reopens the changed guest file, rather than reloading the browser.
	await focusEditor();
	await page.eval(inSession(`await s.fs('write','/home/user/gapp-a.txt',new TextEncoder().encode('disk update\\n'));return true;`));
	await page.f5();
	await poll('F5 reloads guest document',async()=>await editorText()==='disk update\n',T(15000));
	await focusEditor();await page.ctrlKey('a');await page.ctrlKey('v');
	await poll('reload target modified',async()=> (await windows('mousepad')).some(w=>w.title==='*~/gapp-a.txt - Mousepad'),T(15000));
	await page.f5();await poll('reload confirmation',()=>hasDialog('Save Changes'),T(15000));
	assert.ok(await clickButton('Save Changes','Cancel'));await poll('reload canceled',async()=>!(await hasDialog('Save Changes')),T(10000));
	await focusEditor();await page.f5();await poll('reload confirmation again',()=>hasDialog('Save Changes'),T(15000));
	assert.ok(await clickButton('Save Changes','Revert'));
	await poll('revert restores disk',async()=> await editorText()==='disk update\n'&&(await windows('mousepad')).some(w=>w.title==='~/gapp-a.txt - Mousepad'),T(15000));
	await page.eval(inSession(`await s.fs('write','/home/user/gapp-a.txt',Uint8Array.from(${JSON.stringify(expected)}));return true;`));
	await focusEditor();await page.f5();await poll('restore original guest bytes',async()=>await editorText()===beforeEdit,T(15000));
	console.log(`PASS ${page.engine}: Mousepad F5 reload, cancel and revert`);


	const tab = await run(['mousepad', '/home/user/gapp-b.txt']);
	assert.equal(tab.code, 0, 'a remote mousepad exits 0: ' + JSON.stringify(tab));
	await poll('the second file as a tab of the same window', async () => {
		const list = await windows('mousepad');
		return list.length === 1 && list[0].pid === primary && /gapp-b\.txt - Mousepad$/.test(list[0].title);
	}, T(30000));
	await page.ctrlKey('PageUp');
	await poll('previous Mousepad tab',async()=>{const list=await windows('mousepad');return list.length===1&&/gapp-a\.txt - Mousepad$/.test(list[0].title);},T(15000));
	await page.ctrlKey('PageUp');
	assert.match((await windows('mousepad'))[0].title,/gapp-a\.txt - Mousepad$/,'default cycle-tabs=false stays at first tab');
	await page.ctrlKey('PageDown');
	await poll('next Mousepad tab',async()=>{const list=await windows('mousepad');return list.length===1&&/gapp-b\.txt - Mousepad$/.test(list[0].title);},T(15000));
	console.log(`PASS ${page.engine}: Mousepad previous/next tabs and non-cycling first tab`);
	const second = await run(['mousepad', '--opening-mode=window', '/home/user/gapp-a.txt']);
	assert.equal(second.code, 0, '--opening-mode=window exits 0');
	await poll('a second Mousepad window in the primary process', async () => {
		const list = await windows('mousepad');
		return list.length === 2 && list.every((w) => w.pid === primary);
	}, T(30000));
	const version = await run(['mousepad', '--version']);
	assert.equal(version.code, 0);
	assert.match(version.stdout, /^Mousepad 0\.7\.0\b/, '--version text');
	const quit = await run(['mousepad', '--quit']);
	assert.equal(quit.code, 0, '--quit exits 0');
	assert.equal(await exitLine(primary), `kernel: mousepad[${primary}] exited with status 0`);
	await poll('the Mousepad windows to close', async () => (await windows('mousepad')).length === 0, T(15000));
	console.log(`PASS ${page.engine}: mousepad[${primary}] primary, remote tab and window, --version, --quit`);

	// Thunar
	// The JS session's failsafe session starts `Thunar --daemon`, which is
	// then the primary: this launch forwards its command line and exits, and
	// the window belongs to the primary, as with the wasm Thunar.
	const thunarLaunch = await page.eval(inSession(`return s.spawn(['Thunar', '/home/user/gapp-folders']).pid;`));
	assert.ok(Number.isInteger(thunarLaunch), 'spawn returned a pid: ' + JSON.stringify(thunarLaunch));
	const first = await poll('the Thunar window', async () => (await windows('thunar')).find((w) => w.title === 'gapp-folders - Thunar'), T(60000));
	const thunar = first.pid;
	await page.eval(`(() => {const w=document.querySelector('.vo-window[data-app-id="native-thunar"]');const focus=w.querySelector('[tabindex="0"]');focus?.focus();return true;})()`);
	await page.ctrlKey('n');
	await poll('Ctrl+N maps another primary-owned Thunar window',async()=>{const list=await windows('thunar');return list.length===2&&list.every(w=>w.pid===thunar);},T(30000));
	// Both selected folders require one confirmation before any window opens.
	await poll('two folders visible',()=>page.eval(`[...document.querySelectorAll('.vo-window[data-app-id="native-thunar"] .thunar')].some(w=>w.textContent.includes('One')&&w.textContent.includes('Two'))`),T(15000));
	// Mapping the new frame is asynchronous. Wait for its actual file view,
	// focus it, and wait for the worker's selection snapshot before the next action.
	const folderView=`[...document.querySelectorAll('.vo-window[data-app-id="native-thunar"] .thunar')].at(-1)`;
	await poll('new window file rows',()=>page.eval(`(() => {const w=${folderView};return !!w&&w.textContent.includes('One')&&w.textContent.includes('Two')&&!!w.querySelector('[aria-selected="false"]');})()`),T(15000));
	await page.eval(`(() => {const w=${folderView};const view=[...w.querySelectorAll('.g-iconview,.g-treeview')].find(e=>e.getBoundingClientRect().width>0&&e.textContent.includes('One')&&e.textContent.includes('Two'));view?.focus();return document.activeElement===view;})()`);
	await page.ctrlKey('a');
	await poll('both folder rows selected',()=>page.eval(`(() => {const w=${folderView};const rows=[...w.querySelectorAll('[aria-selected="true"]')];return rows.some(e=>e.textContent.includes('One'))&&rows.some(e=>e.textContent.includes('Two'));})()`),T(15000));
	await poll('selected file view focus',()=>page.eval(`(() => {const w=${folderView};const view=[...w.querySelectorAll('.g-iconview,.g-treeview')].find(e=>e.getBoundingClientRect().width>0&&e.textContent.includes('One')&&e.textContent.includes('Two'));if(!view)return false;view.focus();return document.activeElement===view;})()`),T(10000));
	await page.eval(`(() => {window.__folderKeys=[];document.addEventListener('keydown',e=>window.__folderKeys.push({key:e.key,ctrl:e.ctrlKey,shift:e.shiftKey,target:e.target.className,tag:e.target.tagName,window:e.target.closest?.('.vo-window')?.querySelector('.vo-window-title')?.textContent}),{capture:true});return true;})()`);
	await page.ctrlKey('o',true);
	const folderDialog=()=>page.eval(`[...document.querySelectorAll('.vo-window')].some(e=>e.querySelector('.vo-window-title')?.textContent==='Open folders')`);
	try{await poll('Open folders confirmation',folderDialog,T(5000));}
	catch(error){
		const keys=await page.eval('window.__folderKeys');
		console.error('Shortcut diagnostics:',JSON.stringify(keys));
		if(keys.some(k=>k.ctrl&&k.shift&&k.key.toLowerCase()==='o'))throw error;
		console.log('Browser intercepted Ctrl+Shift+O; testing the File menu independently');
		await page.eval(`(() => {const w=${folderView};const heading=[...w.querySelectorAll('.g-menubar .g-menuitem')].find(e=>e.textContent.trim()==='File');heading?.click();return !!heading;})()`);
		await poll('Open in New Window menu item',()=>page.eval(`[...document.querySelectorAll('.g-menuitem')].some(e=>e.textContent.trim()==='Open in New Window'&&e.getBoundingClientRect().width>0)`),T(10000));
		await page.eval(`(() => {const item=[...document.querySelectorAll('.g-menuitem')].find(e=>e.textContent.trim()==='Open in New Window'&&e.getBoundingClientRect().width>0);item.click();return true;})()`);
		await poll('Open folders confirmation from menu',folderDialog,T(10000));
	}
	await page.eval(`(() => {const w=[...document.querySelectorAll('.vo-window')].find(e=>e.querySelector('.vo-window-title')?.textContent==='Open folders');[...w.querySelectorAll('button')].find(e=>e.textContent.trim()==='Open 2 New Windows').click();return true;})()`);
	await poll('both selected folders mapped in the same primary',async()=>{const list=await windows('thunar');return list.length===4&&list.every(w=>w.pid===thunar)&&list.some(w=>w.title==='One - Thunar')&&list.some(w=>w.title==='Two - Thunar');},T(30000));
	console.log(`PASS ${page.engine}: Thunar Ctrl+N and selected-folder multiwindow confirmation`);
	const owner = await page.eval(inSession(`
		const { DBusClient } = await import(new URL('dbus-js-client.mjs', f.contentWindow.location.href).href);
		const client = await DBusClient.connect(s.kernel.dbusRouter);
		try {
			const [has] = await client.busCall('NameHasOwner', 's', ['org.xfce.FileManager']);
			await client.call({ destination: 'org.xfce.FileManager', path: '/org/xfce/FileManager', interface: 'org.xfce.FileManager', member: 'DisplayFolder', signature: 'sss', values: ['file:///tmp', '', ''] });
			return has;
		} finally { client.close(); }`));
	assert.equal(owner, true, 'Thunar owns org.xfce.FileManager');
	await poll('the DisplayFolder window', async () => (await windows('thunar')).length === 5, T(30000));
	const tquit = await run(['Thunar', '--quit']);
	assert.equal(tquit.code, 0, 'Thunar --quit exits 0');
	assert.match(await exitLine(thunar), new RegExp(`^kernel: (Thunar|thunar)\\[${thunar}\\] exited with status 0$`));
	await pause(T(1000));
	assert.deepEqual(await failures(), [], 'a worker error after the run');
	console.log(`PASS ${page.engine}: Thunar[${thunar}] primary, D-Bus DisplayFolder window, --quit`);
} catch (error) {
	failed = true;
	console.error(`FAIL ${page.engine}: ${error.message}`);
	for (const line of (await failures().catch(() => [])).slice(0, 20)) console.error(`  ${line.slice(0, 600)}`);
	for (const line of (await sessionLog().catch(() => [])).filter((l) => /mousepad|thunar|Thunar|native/.test(l)).slice(-30)) console.error(`  log: ${line.slice(0, 300)}`);
} finally {
	await page.close();
}
process.exit(failed ? 1 : 0);
