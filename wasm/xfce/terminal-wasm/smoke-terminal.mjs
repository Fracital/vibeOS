// Chromium smoke for the vibeOS terminal runtime (docs/XFCE_TERMINAL_WASM.md).
// Serves .parity/terminal-wasm/www with cross-origin isolation, launches its
// own headless Playwright Chromium with a scratch profile under /tmp on CDP
// port 9428 (TERMINAL_CDP_PORT overrides it) and runs:
//
//  pty       the two-module pty test (pty.html): pty-test, a terminal
//            emulator, starts pty-child over a pty with vfork ()/execve ()
//            and checks the line discipline, sessions, SIGWINCH, VINTR and
//            pipes; every PASS/FAIL line comes from the programs;
//  shell     BusyBox sh over a pty whose master the page holds (pty.html
//            ?test=shell): typed commands, ls /, a pipeline, Ctrl+C on
//            sleep 100, stty size after a resize;
//  terminal  upstream xfce4-terminal with VTE over the runtime (terminal.html):
//            smoke-terminal-gtk.mjs (terminalChecks ()).
//
// Screenshots go to .parity/terminal-wasm/screenshots, results to
// .parity/terminal-wasm/smoke.txt. It never touches another browser.
// usage: node smoke-terminal.mjs [--keep] [--only=pty,shell,terminal]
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
const out = join(repo, '.parity/terminal-wasm');
const www = join(out, 'www');
const shots = join(out, 'screenshots');
const chrome = process.env.VIBEOS_CHROME ?? join(homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome');
const cdpPort = Number(process.env.TERMINAL_CDP_PORT ?? 9428);
const width = 1200;
const height = 800;
const keep = process.argv.includes('--keep');
const only = ((process.argv.find(a => a.startsWith('--only=')) ?? '').slice(7) || 'pty,shell,terminal').split(',');
const pause = ms => new Promise(done => setTimeout(done, ms));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.xml': 'text/xml'};
export const results = [];

export function pass(line) {
	results.push(`PASS ${line}`);
	console.log(`PASS ${line}`);
}

export function blocked(line) {
	results.push(`BLOCKED ${line}`);
	console.log(`BLOCKED ${line}`);
}

function serve() {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = join(www, path === '/' ? 'terminal.html' : path);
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

export class CDP {
	constructor(socket) {
		this.socket = socket;
		this.id = 0;
		this.pending = new Map();
		this.console = [];
		socket.on('message', data => {
			const msg = JSON.parse(data);
			if(msg.method === 'Runtime.consoleAPICalled')this.console.push(msg.params.args.map(a => a.value ?? a.description).join(' '));
			if(msg.method === 'Runtime.exceptionThrown')this.console.push(`exception: ${msg.params.exceptionDetails?.exception?.description}`);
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
				fail(Error(`CDP ${method} got no reply in ${timeout} ms`));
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
	async shot(name) {
		const {data} = await this.send('Page.captureScreenshot', {format: 'png'});
		await writeFile(join(shots, name), Buffer.from(data, 'base64'));
		return join('.parity/terminal-wasm/screenshots', name);
	}
	// a key as Chromium delivers a real keystroke
	async key(text, {code, key, keyCode, modifiers = 0} = {}) {
		const k = key ?? text;
		const params = {modifiers, key: k, code: code ?? '', windowsVirtualKeyCode: keyCode ?? (k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0)};
		await this.send('Input.dispatchKeyEvent', {type: text && !modifiers ? 'keyDown' : 'rawKeyDown', text: modifiers ? undefined : text, unmodifiedText: text, ...params});
		await this.send('Input.dispatchKeyEvent', {type: 'keyUp', ...params});
	}
	async typeText(text) {
		for(const ch of text){
			if(ch === '\n')await this.key('\r', {key: 'Enter', code: 'Enter', keyCode: 13});
			else await this.key(ch, {code: /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : '', keyCode: /[a-z0-9]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : (ch === ' ' ? 32 : 0)});
			await pause(15);
		}
	}
	async mouse(type, x, y, extra = {}) {
		await this.send('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0, ...extra});
	}
	async click(x, y, extra = {}) {
		await this.mouse('mouseMoved', x, y);
		await pause(50);
		await this.mouse('mousePressed', x, y, extra);
		await pause(50);
		await this.mouse('mouseReleased', x, y, extra);
	}
}

export async function poll(label, read, accept, timeout = 60000) {
	const end = Date.now() + timeout;
	let value;
	for(;;){
		value = await read();
		if(accept(value))return value;
		if(Date.now() >= end)throw Error(`timeout after ${timeout} ms waiting for ${label}; last value: ${JSON.stringify(value)?.slice(-3000)}`);
		await pause(200);
	}
}

const shown = s => s.replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\x1b/g, '\\e');

async function ptyChecks(cdp, url) {
	await cdp.send('Page.navigate', {url: `${url}pty.html`});
	let done;
	try {
		done = await poll('pty-test to finish', () => cdp.eval('window.vibeosPty && window.vibeosPty.done'), d => d != null, 90000);
	} catch(err) {
		const diag = await cdp.eval('JSON.stringify(window.vibeosPty ? {lines: window.vibeosPty.lines, events: window.vibeosPty.kernel?.events} : null)');
		await writeFile(join(out, 'pty-diag.txt'), `${diag}\n${cdp.console.join('\n')}\n`);
		throw err;
	}
	const lines = await cdp.eval('window.vibeosPty.lines');
	await writeFile(join(out, 'pty-test-log.txt'), `${lines.join('\n')}\n`);
	const checks = lines.map(l => /(PASS|FAIL) .*/.exec(l)?.[0]).filter(Boolean);
	checks.forEach(l => console.log(`  pty-test: ${l}`));
	const failed = checks.filter(l => l.startsWith('FAIL'));
	assert.equal(failed.length, 0, `pty-test failures:\n${failed.join('\n')}\nlog: ${lines.slice(-30).join('\n')}`);
	assert.ok(done.status === 0 && checks.length >= 25, `pty-test exited with wait status ${done.status} after ${checks.length} checks`);
	pass(`two-module pty test in Chromium: pty-test (terminal side) and pty-child, two wasm modules in two workers over one kernel pty, ${checks.length} checks pass (posix_openpt/grantpt/unlockpt/ptsname, vfork + execve with setsid and TIOCSCTTY, echo, canonical mode with VERASE/VKILL, raw mode, TIOCSWINSZ + SIGWINCH, VINTR -> SIGINT to the foreground group, EIO on hangup, a pipe between processes, exec failure in the vfork child); log .parity/terminal-wasm/pty-test-log.txt`);
}

async function shellChecks(cdp, url) {
	await cdp.send('Page.navigate', {url: `${url}pty.html?test=shell&rows=24&cols=80`});
	const screen = () => cdp.eval('window.vibeosPty ? window.vibeosPty.output : ""');
	const typeAndWait = async (text, want, label, timeout = 20000) => {
		const before = (await screen()).length;
		await cdp.eval(`window.vibeosPty.type(${JSON.stringify(text)})`);
		return poll(label, async () => (await screen()).slice(before), s => want.test(s), timeout);
	};
	try {
		await poll('the shell prompt', screen, s => /[$#] $/.test(s), 60000);
	} catch(err) {
		const diag = await cdp.eval('JSON.stringify({lines: window.vibeosPty.lines, events: window.vibeosPty.kernel.events, done: window.vibeosPty.done})');
		await writeFile(join(out, 'shell-diag.txt'), `${diag}\n${cdp.console.join('\n')}\n`);
		throw err;
	}
	let s = await typeAndWait('echo hello\r', /hello\r\n.*[$#] $/s, 'echo hello');
	pass(`BusyBox sh over a kernel pty: "echo hello" echoed by BusyBox line editing on the raw-mode pty and answered: ${shown(s)}`);
	s = await typeAndWait('ls /\r', /bin.*[$#] $/s, 'ls /');
	pass(`ls / (BusyBox ls, a separate process started by vfork () + execve ()) lists the module file system: ${shown(s).slice(0, 300)}`);
	s = await typeAndWait('echo one two three | wc -w\r', /\b3\r\n.*[$#] $/s, 'a pipeline');
	pass(`a pipeline between two processes over a kernel pipe: ${shown(s)}`);
	const t0 = Date.now();
	await cdp.eval(`window.vibeosPty.type("sleep 100\\r")`);
	await poll('sleep to start', () => cdp.eval('window.vibeosPty.kernel.events.filter(e => e.kind === "exec" && e.argv[0] === "sleep").length'), n => n > 0, 20000);
	await pause(500);
	s = await typeAndWait('\x03', /\^C.*[$#] $/s, 'Ctrl+C to end sleep 100');
	const killed = await cdp.eval('window.vibeosPty.kernel.events.filter(e => e.kind === "exit" && e.signal === 2).map(e => e.name)');
	assert.ok(Date.now() - t0 < 30000 && killed.length > 0, `sleep was killed by SIGINT: ${JSON.stringify(killed)}`);
	pass(`Ctrl+C interrupts sleep 100 after ${Date.now() - t0} ms: VINTR sent SIGINT to the foreground process group, killed ${JSON.stringify(killed)}; the shell prompts again: ${shown(s)}`);
	s = await typeAndWait('stty size\r', /24 80\r\n.*[$#] $/s, 'stty size');
	await cdp.eval('window.vibeosPty.resize(33, 101)');
	const s2 = await typeAndWait('stty size\r', /33 101\r\n.*[$#] $/s, 'stty size after resize');
	pass(`stty size reads the pty size: ${shown(s).trim()}, after TIOCSWINSZ 33x101 on the master: ${shown(s2).trim()}`);
	await writeFile(join(out, 'shell-transcript.txt'), await screen());
}

let terminalChecks = null;
try {
	// TERMINAL_GTK_MODULE swaps in another terminalChecks () (a debugging aid)
	({terminalChecks} = await import(process.env.TERMINAL_GTK_MODULE ?? './smoke-terminal-gtk.mjs'));
} catch(err) {
	if(err.code !== 'ERR_MODULE_NOT_FOUND')throw err;
}

async function main() {
	assert.ok(existsSync(join(www, 'pty-test.wasm')), 'build first: bash wasm/xfce/terminal-wasm/build-terminal-wasm.sh');
	assert.ok(existsSync(chrome), `Chromium not found at ${chrome}`);
	await mkdir(shots, {recursive: true});
	const server = await serve();
	const url = `http://127.0.0.1:${server.address().port}/`;
	const profile = `/tmp/vs-term-${process.pid}`;
	const browser = spawn(chrome, [
		'--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
		'--no-first-run', '--no-default-browser-check', `--window-size=${width},${height}`, 'about:blank',
	], {stdio: 'ignore'});
	let failure = null;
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
		const cdp = new CDP(socket);
		await cdp.send('Runtime.enable');
		await cdp.send('Page.enable');
		await cdp.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
		for(const name of only){
			try {
				if(name === 'pty')await ptyChecks(cdp, url);
				if(name === 'shell')await shellChecks(cdp, url);
				if(name === 'terminal' && terminalChecks)await terminalChecks(cdp, url, {pass, blocked, poll, out, shots});
			} catch(err) {
				failure = err;
				console.log(`FAIL ${name}: ${err.stack ?? err}`);
				results.push(`FAIL ${name}: ${String(err.message ?? err).split('\n')[0]}`);
				try {
					await cdp.shot(`failure-${name}.png`);
					const lines = await cdp.eval('(window.vibeosPty && window.vibeosPty.lines || window.vibeosTerminalLog || []).join("\\n")');
					await writeFile(join(out, `failure-${name}-log.txt`), `${lines}\n--- console\n${cdp.console.join('\n')}\n`);
				} catch {}
			}
		}
		if(keep){
			console.log(`kept running: ${url} (CDP ${cdpPort}); Ctrl+C ends it`);
			await new Promise(() => {});
		}
		socket.close();
	} finally {
		browser.kill('SIGKILL');
		server.close();
		await pause(300);
		await rm(profile, {recursive: true, force: true});
		await writeFile(join(out, 'smoke.txt'), `${results.join('\n')}\n`);
	}
	if(failure)process.exit(1);
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
