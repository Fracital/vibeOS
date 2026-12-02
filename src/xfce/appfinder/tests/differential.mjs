// Behavior differential: the same keyboard input to the wasm xfce4-appfinder
// (native-appfinder=0) and the JS port (native-appfinder=1) in the real
// production session, comparing what each launches (argv, environment), the
// files it writes (history, frecency) and the xfconf channel afterwards.
// Inputs reach the page as real key events, through Alt+F2 and Alt+F3.
//
//   APPFINDER_SITE=<dist> APPFINDER_BROWSER=Chromium|Firefox APPFINDER_SCALE=1|2 \
//     node src/xfce/appfinder/tests/differential.mjs
// Firefox runs headed under xvfb-run with APPFINDER_FIREFOX_HEADED=1.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile, readFile } from 'node:fs/promises';
import { resolve, join, sep, extname } from 'node:path';
import { spawn } from 'node:child_process';
import { openPage, pause, chromePath } from '../../../../tooling/cdp-browser.mjs';

const root = resolve(process.env.APPFINDER_SITE ?? 'dist');
const out = resolve(process.env.APPFINDER_OUTPUT ?? '.parity/appfinder-differential');
const engine = process.env.APPFINDER_BROWSER ?? 'Chromium';
const dpr = Number(process.env.APPFINDER_SCALE ?? 1);
const closeTimeout = engine === 'Chromium' && dpr === 2 ? 45000 : 15000;
const headed = engine === 'Firefox' && process.env.APPFINDER_FIREFOX_HEADED === '1';
const modes = (process.env.APPFINDER_MODES ?? 'wasm,native').split(',');
await mkdir(out, { recursive: true });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
	res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
	res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
	res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
	res.setHeader('Cache-Control', 'no-store');
	try {
		const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
		let file = resolve(root, '.' + path);
		if (file !== root && !file.startsWith(root + sep)) throw Error('invalid path');
		let info = await stat(file);
		if (info.isDirectory()) { file = join(file, 'index.html'); info = await stat(file); }
		res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
		res.setHeader('Content-Length', info.size);
		if (req.method === 'HEAD') return res.end();
		createReadStream(file).on('error', () => res.destroy()).pipe(res);
	} catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + server.address().port + '/';
const session = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow.vibeosSession';

async function privatePort() {
	const listener = netServer();
	await new Promise(done => listener.listen(0, '127.0.0.1', done));
	const port = listener.address().port;
	await new Promise(done => listener.close(done));
	assert.ok(port !== 9357 && port !== 4321);
	return port;
}
async function poll(label, fn, accept = Boolean, timeout = 90000) {
	const end = Date.now() + timeout;
	let last;
	do {
		try { last = await fn(); if (accept(last)) return last; } catch (error) { last = String(error); }
		await pause(200);
	} while (Date.now() < end);
	throw Error('Timed out ' + label + ': ' + JSON.stringify(last));
}

const cdpKeys = { Escape: [27, 'Escape'], Enter: [13, 'Enter'], F2: [113, 'F2'], F3: [114, 'F3'], Down: [40, 'ArrowDown'], Up: [38, 'ArrowUp'], Left: [37, 'ArrowLeft'], Right: [39, 'ArrowRight'] };
// Ctrl chords for the window keys (Ctrl+1/2 view, Ctrl+plus icon size):
// CDP key, code and virtual key code, and the WebDriver BiDi value.
const chordKeys = { '1': ['1', 'Digit1', 49, '1'], '2': ['2', 'Digit2', 50, '2'], plus: ['+', 'NumpadAdd', 107, '\uE025'] };
const bidiKeys = { Escape: '\uE00C', F2: '\uE032', F3: '\uE033', Enter: '\uE007', Down: '\uE015', Up: '\uE013', Left: '\uE012', Right: '\uE014' };
async function browser() {
	const profile = await mkdtemp(join(out, engine + '-'));
	const port = engine === 'Firefox' ? await privatePort() : 0;
	const command = engine === 'Firefox' ? (process.env.FIREFOX ?? 'firefox') : chromePath;
	const args = engine === 'Firefox'
		? [...(headed ? [] : ['--headless']), '--no-remote', '--profile', profile, '--remote-debugging-port', String(port), 'about:blank']
		: ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--no-proxy-server', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--user-data-dir=' + profile, '--remote-debugging-port=0', 'about:blank'];
	const child = spawn(command, args, { stdio: 'ignore' });
	let socket, page;
	const cleanup = async () => {
		socket?.close();
		if (child.exitCode === null && child.signalCode === null) {
			const done = new Promise(resolve => child.once('exit', resolve));
			child.kill('SIGTERM');
			await Promise.race([done, pause(3000)]);
			if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await done; }
		}
		await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	};
	try {
		if (engine === 'Chromium') {
			const debugPort = await poll('CDP port', async () => Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), p => p > 1024 && p !== 9357 && p !== 4321, 45000);
			page = await openPage('http://127.0.0.1:' + debugPort, { width: 1280, height: 800 });
			await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: dpr, mobile: false });
			const key = async (type, params) => page.send('Input.dispatchKeyEvent', { type, ...params });
			page.key = async (name, alt = false) => {
				const [code, keyName] = cdpKeys[name];
				if (alt) await key('rawKeyDown', { key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 1 });
				await key('rawKeyDown', { key: keyName, code: keyName, windowsVirtualKeyCode: code, modifiers: alt ? 1 : 0, ...(name === 'Enter' ? { text: '\r' } : {}) });
				if (name === 'Enter') await key('char', { key: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
				await key('keyUp', { key: keyName, code: keyName, windowsVirtualKeyCode: code, modifiers: alt ? 1 : 0 });
				if (alt) await key('keyUp', { key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 });
			};
			page.ctrl = async name => {
				const [keyName, code, vk] = chordKeys[name];
				await key('rawKeyDown', { key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 2 });
				await key('rawKeyDown', { key: keyName, code, windowsVirtualKeyCode: vk, modifiers: 2 });
				await key('keyUp', { key: keyName, code, windowsVirtualKeyCode: vk, modifiers: 2 });
				await key('keyUp', { key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17 });
			};
			page.type = async text => {
				for (const ch of text) {
					const upper = ch.toUpperCase();
					const vk = /[A-Z0-9]/.test(upper) ? upper.charCodeAt(0) : 0;
					await key('keyDown', { key: ch, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: vk });
					await key('keyUp', { key: ch, windowsVirtualKeyCode: vk });
					await pause(150);
				}
			};
			return { page, close: async () => { try { await page.close(); } finally { await cleanup(); } } };
		}
		for (let i = 0; i < 180 && !socket; i++) {
			try {
				const ws = new WebSocket('ws://127.0.0.1:' + port + '/session');
				await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
				socket = ws;
			} catch { await pause(150); }
		}
		assert.ok(socket, 'Firefox BiDi connection');
		let id = 0;
		const pending = new Map();
		socket.addEventListener('message', ({ data }) => {
			const m = JSON.parse(data), p = pending.get(m.id);
			if (!p) return;
			pending.delete(m.id);
			if (m.type === 'error') p.reject(Error(JSON.stringify(m))); else p.resolve(m.result);
		});
		const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); socket.send(JSON.stringify({ id: n, method, params })); });
		await send('session.new', { capabilities: { alwaysMatch: {} } });
		const { contexts } = await send('browsingContext.getTree');
		const context = contexts[0].context;
		await send('browsingContext.setViewport', { context, viewport: { width: 1280, height: 800 }, devicePixelRatio: dpr });
		const keys = bidiKeys;
		const act = actions => send('input.performActions', { context, actions: [{ type: 'key', id: 'keyboard', actions }] }).then(() => send('input.releaseActions', { context }));
		page = {
			async eval(expression) {
				const r = await send('script.evaluate', { expression: '(async()=>JSON.stringify(await (' + expression + ')))()', target: { context }, awaitPromise: true });
				if (r.type === 'exception') throw Error(JSON.stringify(r.exceptionDetails));
				return r.result.type === 'undefined' ? undefined : JSON.parse(r.result.value);
			},
			async goto(url) { await send('browsingContext.navigate', { context, url, wait: 'interactive' }); },
			async key(name, alt = false) {
				await act([...(alt ? [{ type: 'keyDown', value: '' }] : []), { type: 'keyDown', value: keys[name] }, { type: 'keyUp', value: keys[name] }, ...(alt ? [{ type: 'keyUp', value: '' }] : [])]);
			},
			async ctrl(name) {
				const value = chordKeys[name][3];
				await act([{ type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value }, { type: 'keyUp', value }, { type: 'keyUp', value: '\uE009' }]);
			},
			async type(text) {
				for (const ch of text) { await act([{ type: 'keyDown', value: ch }, { type: 'keyUp', value: ch }]); await pause(150); }
			},
		};
		if (headed) {
			const helper = await import('../../../../tooling/firefox-x11-focus.mjs');
			page.focusContent = async () => {
				await helper.focusFirefoxWindow(child.pid);
				await helper.focusFirefoxContent(page.eval.bind(page));
			};
		}
		return { page, close: async () => { try { await send('session.end'); } finally { await cleanup(); } } };
	} catch (error) { await cleanup(); throw error; }
}

const findWindow = `(()=>{
	const w=[...document.querySelectorAll('.vo-window')].find(w=>!w.hidden&&w.querySelector('.vo-window-title')?.textContent==='Application Finder');
	if(!w)return null;
	const r=w.getBoundingClientRect();
	return {id:w.dataset.windowId,active:w.classList.contains('vo-active'),native:!!w.querySelector('[data-native-port="appfinder"]'),height:r.height};
})()`;
// The JS view's selected item rows, cursor row and focused element.
const viewState = `(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='Application Finder');const root=w?.querySelector('[data-native-port="appfinder"]');if(!root)return null;const rows=[...root.querySelectorAll('tr.g-row')];return {selected:rows.filter(r=>r.classList.contains('selected')||r.getAttribute('aria-selected')==='true').map(r=>r.textContent.trim().slice(0,60)),rows:rows.length,focus:document.activeElement?.tagName+'.'+(document.activeElement?.className||'').slice(0,40)};})()`;
const sh = command => `(async()=>{const s=${session};const r=await s.run(['sh','-c',${JSON.stringify(command)}]);return r;})()`;

async function scenario(mode) {
	const b = await browser();
	const page = b.page;
	const result = { mode, engine, dpr, steps: [] };
	try {
		await page.goto(base + '?native-appfinder=' + (mode === 'wasm' ? '0' : '1'));
		await poll('desktop boot', () => page.eval('document.querySelector("#vibeos-root")?.dataset.booted'), v => v === 'true');
		await page.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		// Only the wasm run starts a GTK display session. Since train 6 every
		// GTK program defaults to its JS port, so the JS run has no
		// vibeosGtkWm session and waiting for one timed out in all four cells
		// (2026-12-02).
		await poll('session ready', () => page.eval(`(async()=>{const s=${session};if(!s)return 'no session frame';await s.ready;if(${mode === 'wasm'}&&!window.vibeosGtkWm?.sessions().length)return 'no GTK WM session';return true;})()`), v => v === true);
		await poll('loader removed', () => page.eval('!document.getElementById("vo-loader")'));
		if (headed) await page.focusContent();
		await pause(1500);
		const q = args => page.eval(`(async()=>{const s=${session};return await s.xfconfQuery(${JSON.stringify(args)});})()`);
		// Custom actions written before the first launch: a regex action that
		// saves and a prefix action that does not.
		const setup = [
			['-c', 'xfce4-appfinder', '-p', '/actions', '-n', '-a', '-t', 'int', '-s', '6', '-t', 'int', '-s', '7'],
			['-c', 'xfce4-appfinder', '-p', '/actions/action-6/type', '-n', '-t', 'int', '-s', '1'],
			['-c', 'xfce4-appfinder', '-p', '/actions/action-6/pattern', '-n', '-t', 'string', '-s', '^z (\\d+)( (?<w>\\w+))?$'],
			['-c', 'xfce4-appfinder', '-p', '/actions/action-6/command', '-n', '-t', 'string', '-s', 'sh -c "sleep 600; :" \\1 \\U\\g<w>'],
			['-c', 'xfce4-appfinder', '-p', '/actions/action-6/save', '-n', '-t', 'bool', '-s', 'true'],
			['-c', 'xfce4-appfinder', '-p', '/actions/action-7/type', '-n', '-t', 'int', '-s', '0'],
			['-c', 'xfce4-appfinder', '-p', '/actions/action-7/pattern', '-n', '-t', 'string', '-s', 'q'],
			['-c', 'xfce4-appfinder', '-p', '/actions/action-7/command', '-n', '-t', 'string', '-s', 'sleep %s'],
			['-c', 'xfce4-appfinder', '-p', '/actions/action-7/save', '-n', '-t', 'bool', '-s', 'false'],
			// With popup completion on, the wasm GTK drops typed keys while the
			// completion popup maps under Broadway (seen as "slep" for
			// "sleep" at 30 and 150 ms per key), so the typed-command steps
			// run with the popup off on both sides.
			['-c', 'xfce4-appfinder', '-p', '/disable-completion', '-n', '-t', 'bool', '-s', 'true'],
		];
		for (const args of setup) assert.equal((await q(args)).code, 0, 'xfconf setup ' + args.join(' '));
		// A launched command lingers as sleep, or as sh running sleep (sh -c
		// "sleep 600; :" keeps sh from exec'ing it, so sh's argv shows the
		// expanded arguments).
		const sleeps = () => page.eval(`(()=>{const s=${session};return s.processes().filter(p=>(p.name==='sleep'||p.name==='sh')&&p.argv.some(a=>/^(30\\d|600; :|sleep 600; :)$/.test(a))).map(p=>({pid:p.pid,name:p.name,argv:p.argv}));})()`);
		const run = async (label, key, text, expectClose = true) => {
			await page.key(key, true);
			const w = await poll(label + ' window', () => page.eval(findWindow), v => v && v.active, 30000);
			if (mode === 'native') assert.ok(w.native, 'JS port window');
			else assert.ok(!w.native, 'wasm window');
			await pause(1200);
			await page.type(text);
			await pause(800);
			const before = new Set((await sleeps()).map(p => p.pid));
			const enterAt = Date.now();
			await page.key('Enter');
			let closed = false;
			try { await poll(label + ' closes', () => page.eval(findWindow), v => v === null, expectClose ? closeTimeout : 3000); closed = true; } catch {}
			await pause(1500);
			const step = { label, text, closed, closeElapsedMs: Date.now() - enterAt, sleeps: (await sleeps()).filter(p => !before.has(p.pid) && p.name === (p.argv[0] === 'sh' ? 'sh' : 'sleep')).map(p => ({ pid: p.pid, argv: p.argv })) };
			// The process tree around each launch: xfce_spawn with
			// child_process TRUE makes the command a direct child of
			// xfce4-appfinder, and sh's own children follow from its script.
			step.tree = await page.eval(`(()=>{const s=${session};const all=s.processes();const pids=${JSON.stringify(step.sleeps.map(p => p.pid))};return pids.map(pid=>{const p=all.find(e=>e.pid===pid);const parent=all.find(e=>e.pid===p?.ppid);return {parent:parent?parent.name:null,children:all.filter(e=>e.ppid===pid).map(e=>e.argv)};});})()`);
			if (!closed) {
				step.windowAtDeadline = await page.eval(findWindow);
				step.inputAtDeadline = await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='Application Finder');const input=w?.querySelector('[data-native-port="appfinder"] input');return input?{value:input.value,focused:document.activeElement===input}:null;})()`);
				step.tooltip = await page.eval(`(()=>{const w=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vo-window-title')?.textContent==='Application Finder');const i=w?.querySelector('[data-native-port="appfinder"] .vgtk-entry-icon.left');return i&&!i.hidden?i.title:null;})()`);
				step.stderr = await page.eval(`(()=>{const s=${session};return s.lines.filter(l=>/xfce4-appfinder: failed to execute/.test(l)).slice(-1)[0]??null;})()`);
				await page.key('Escape');
				await poll(label + ' escape', () => page.eval(findWindow), v => v === null, 15000);
			}
			result.steps.push(step);
			console.log(mode, JSON.stringify(step));
			return step;
		};
		const quoting = 'sh -c "sleep 600; :" 300 "a b" c';
		const quoted = await run('argv quoting', 'F2', quoting);
		assert.ok(quoted.closed, 'quoted command closes');
		assert.deepEqual(quoted.sleeps.map(p => p.argv), [['sh', '-c', 'sleep 600; :', '300', 'a b', 'c']], 'actual quoted argv');
		// Guest procfs has no environ entry. Read a file written by the
		// launched process itself, without expanding $FOO in appfinder.
		const env = await run('environment', 'F2', 'FOO=bar sh -c "printenv FOO > /tmp/appfinder-env; sleep 600; :" 301');
		assert.ok(env.sleeps[0]?.pid, 'environment launch PID');
		env.environ = await poll('launched environment output', () => page.eval(`(async()=>{const s=${session};return String(await s.fs('text','/tmp/appfinder-env')).trim();})()`), value => value === 'bar', 15000);
		await run('variables', 'F2', 'sh -c "sleep 600; :" 302 $HOME ~/x');
		await run('regex action', 'F2', 'z 303 abc');
		await run('prefix action', 'F2', 'q 304');
		await run('missing program', 'F2', 'nonexistent-appfinder-x', false);
		await run('shell syntax error', 'F2', 'sleep "305', false);
		// Expanded mode launches the first matching desktop entry.
		await page.key('F3', true);
		await poll('expanded window', () => page.eval(findWindow), v => v && v.active && v.height > 200, 30000);
		await pause(2500);
		await page.type('about xfce');
		await pause(1500);
		await page.key('Enter');
		await poll('expanded closes', () => page.eval(findWindow), v => v === null, 15000);
		await pause(3000);
		// xfce_appfinder_model_execute uses xfce_spawn with child_process
		// TRUE, so the launched program (the JS xfce4-about port, or the wasm
		// one) reports xfce4-appfinder as its parent.
		result.desktopLaunch = await page.eval(`(()=>{const s=${session};const all=s.processes();return all.filter(p=>/about/.test(p.name)).map(p=>({name:p.name,argv:p.argv,parent:all.find(q=>q.pid===p.ppid)?.name??null}));})()`);
		// Keyboard navigation (entry_key_press_event, treeview_key_press_event,
		// key_press_event): Down in the collapsed window expands it, Ctrl+1,
		// Ctrl+plus and Ctrl+2 write /icon-view and the icon size, Escape
		// closes it. Then Down into the list, Left to the categories, two
		// Downs to Commands History, Right back and Return launches the row
		// under the cursor.
		const keys = async (label, open, sequence, expectClose) => {
			const before = new Set((await sleeps()).map(p => p.pid));
			await page.key(open, true);
			await poll(label + ' window', () => page.eval(findWindow), v => v && v.active, 30000);
			await pause(2500);
			const step = { label, heights: [] };
			let lastKeyAt = 0;
			for (const [i, k] of sequence.entries()) {
				const last = i === sequence.length - 1;
				// Timeline of the final key, timing only (not compared): the
				// JS view's selected rows and focus before it, then every
				// 100 ms the window and any new guest process until it closes.
				let pids;
				if (last) {
					step.beforeLast = await page.eval(viewState);
					pids = new Set(await page.eval(`(()=>{const s=${session};return s.processes().map(p=>p.pid);})()`));
				}
				if (k.startsWith('ctrl+')) await page.ctrl(k.slice(5)); else await page.key(k);
				lastKeyAt = Date.now();
				if (last) {
					step.timeline = [];
					for (let t = 0; t < 150; t++) {
						const sample = await page.eval(`(()=>{const s=${session};const w=${findWindow};return {open:!!w,spawned:s.processes().filter(p=>!${JSON.stringify([...pids])}.includes(p.pid)).map(p=>p.argv.join(' '))};})()`);
						const entry = { ms: Date.now() - lastKeyAt, ...sample };
						const prev = step.timeline.at(-1);
						if (!prev || prev.open !== entry.open || prev.spawned.length !== entry.spawned.length) step.timeline.push(entry);
						if (!entry.open) break;
						await pause(100);
					}
					step.timeline.push({ ms: Date.now() - lastKeyAt, end: true });
				}
				await pause(Math.max(0, 900 - (Date.now() - lastKeyAt)));
				const w = await page.eval(findWindow);
				step.heights.push(w ? (w.height > 200 ? 'expanded' : 'collapsed') : 'closed');
			}
			let closed = false;
			try { await poll(label + ' closes', () => page.eval(findWindow), v => v === null, expectClose ? closeTimeout : 3000); closed = true; } catch {}
			// From the last key to the poll that saw the window gone; timing
			// only, not part of the compared view.
			step.closeElapsedMs = Date.now() - lastKeyAt;
			await pause(1500);
			step.closed = closed;
			step.sleeps = (await sleeps()).filter(p => !before.has(p.pid) && p.name === (p.argv[0] === 'sh' ? 'sh' : 'sleep')).map(p => ({ pid: p.pid, argv: p.argv }));
			if (!closed) {
				await page.key('Escape');
				await poll(label + ' escape', () => page.eval(findWindow), v => v === null, 15000);
			}
			step.xfconf = (await q(['-c', 'xfce4-appfinder', '-l', '-v'])).stdout.split('\n').filter(line => !/^\/last\/window-(width|height)\s/.test(line)).join('\n');
			console.log(mode, JSON.stringify(step));
			return step;
		};
		result.navigation = [
			await keys('collapsed Down expands, view keys', 'F2', ['Down', 'ctrl+1', 'ctrl+plus', 'ctrl+2', 'Escape'], true),
			await keys('category keys launch a history row', 'F3', ['Down', 'Left', 'Down', 'Down', 'Right', 'Enter'], true),
		];
		const history = await page.eval(sh('cat "$HOME/.cache/xfce4/appfinder/history"'));
		assert.equal(history.code, 0, 'history file readable: ' + history.stderr);
		result.history = history.stdout;
		assert.ok(result.history.includes(quoting), 'history contains launched command');
		const frecency = await page.eval(sh('cat "$HOME/.cache/xfce4/appfinder/frecency"'));
		assert.equal(frecency.code, 0, 'frecency file readable: ' + frecency.stderr);
		result.frecency = frecency.stdout.replace(/:(\d+):\d+$/gm, ':$1:<time>');
		result.xfconf = (await q(['-c', 'xfce4-appfinder', '-l', '-v'])).stdout;
		result.finalProcesses = await sleeps();
		await page.eval(`(()=>{const s=${session};for(const p of s.processes())if(p.name==='sleep'||(p.name==='sh'&&p.argv.some(a=>/sleep 600; :/.test(a))))s.kill(p.pid,9);return true;})()`);
	} catch (error) {
		result.error = String(error.stack ?? error);
		console.error(mode, error);
	} finally { await b.close(); }
	return result;
}

const results = [];
try {
	for (const mode of modes) results.push(await scenario(mode));
} finally {
	server.close();
	await writeFile(join(out, engine + '-' + dpr + 'x.json'), JSON.stringify(results, null, 2));
}
assert.ok(results.every(r => !r.error), 'scenario failed');
if (results.length === 2) {
	const [wasm, native] = results;
	const view = r => ({
		steps: r.steps.map(s => ({ label: s.label, closed: s.closed, argv: s.sleeps.map(p => p.argv), tree: s.tree, environ: s.environ })),
		desktop: r.desktopLaunch.map(p => ({ argv: p.argv, parent: p.parent })),
		navigation: r.navigation.map(n => ({ label: n.label, heights: n.heights, closed: n.closed, argv: n.sleeps.map(p => p.argv), xfconf: n.xfconf })),
		history: r.history, frecency: r.frecency,
		xfconf: r.xfconf.split('\n').filter(line => !/^\/last\/window-(width|height)\s/.test(line)).join('\n'),
	});
	const diffs = [];
	for (const key of Object.keys(view(wasm))) {
		if (JSON.stringify(view(wasm)[key]) !== JSON.stringify(view(native)[key])) diffs.push({ key, wasm: view(wasm)[key], native: view(native)[key] });
	}
	// The error text: wasm prints it on stderr, the JS port shows it as the
	// entry tooltip.
	for (const [i, step] of wasm.steps.entries()) {
		if (step.closed) continue;
		const message = step.stderr?.replace(/^.*xfce4-appfinder: failed to execute: /, '');
		if (message !== native.steps[i].tooltip) diffs.push({ key: 'error ' + step.label, wasm: message, native: native.steps[i].tooltip });
	}
	await writeFile(join(out, engine + '-' + dpr + 'x-diff.json'), JSON.stringify(diffs, null, 2));
	console.log('DIFFERENCES', diffs.length, JSON.stringify(diffs, null, 2));
	assert.deepEqual(diffs, []);
}
