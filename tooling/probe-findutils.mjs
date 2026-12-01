// Browser check of the GNU findutils 4.10.0 find and xargs ports on a
// built dist: find / typed into the native session's terminal must show
// its first lines while the walk is still running (the Dusk built-in it
// replaces printed everything at the end), and find and xargs run in the
// session's dsh must give GNU's results on a small tree.
//   DIST=dist PORTBASE=5510 node tooling/probe-findutils.mjs
// Writes .parity/findutils-probe/result.json and a screenshot.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { once } from 'node:events';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const root = resolve(process.env.DIST || 'dist');
const portBase = Number(process.env.PORTBASE || 5510);
assert.ok(portBase !== 9357 && portBase !== 4321);
const out = resolve(process.env.FINDUTILS_OUT || '.parity/findutils-probe');
mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const server = createServer((req, res) => {
	let file = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
	if (!file.startsWith(root + '/') && file !== root) { res.writeHead(403).end(); return; }
	if (existsSync(file) && statSync(file).isDirectory()) file += '/index.html';
	if (!existsSync(file)) { res.writeHead(404).end(); return; }
	res.writeHead(200, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Content-Type': types[extname(file)] || 'application/octet-stream' });
	createReadStream(file).pipe(res);
});
server.listen(portBase + 6, '127.0.0.1');
await once(server, 'listening');

const frame = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const result = { dist: root, checks: [] };
let tab, chrome, phase = 'boot';
const session = body => tab.eval(`(async()=>{const w=${frame},s=w?.vibeosSession;if(!s)return null;${body}})()`);
const wait = async (fn, label, ms = 20000) => {
	let last;
	const until = Date.now() + ms;
	while (Date.now() < until) {
		try { last = await fn(); if (last) return last; } catch (e) { last = String(e); }
		await pause(100);
	}
	throw Error(label + ': ' + JSON.stringify(last));
};
const dsh = async script => session(`const r=await s.run(["dsh","-c",${JSON.stringify(script)}],{cwd:"/home/user"});return {stdout:String(r.stdout??''),stderr:String(r.stderr??''),code:r.code};`);
const ptys = () => session('return [...s.kernel.ptys.values()].map(p=>({index:p.index,transcript:s.kernel.transcriptText(p.transcript)}));');
const rect = () => tab.eval(`(()=>{const e=document.querySelector('.vo-window[data-app-id="native-terminal"]');if(!e)return null;const r=e.getBoundingClientRect(),c=e.querySelector('canvas'),g=c?.getBoundingClientRect();if(!g)return null;return {x:r.x,y:r.y,w:r.width,h:r.height,gx:g.x,gy:g.y,gw:g.width,gh:g.height};})()`);
const key = async name => {
	const code = name === '-' ? 'Minus' : name === '/' ? 'Slash' : name === 'Enter' ? 'Enter' : name === ' ' ? 'Space' : /^[a-z]$/i.test(name) ? 'Key' + name.toUpperCase() : /^\d$/.test(name) ? 'Digit' + name : 'Unidentified';
	const n = name === '-' ? 189 : name === '/' ? 191 : name === 'Enter' ? 13 : name === ' ' ? 32 : name.toUpperCase().charCodeAt(0);
	const text = name === 'Enter' ? '\r' : name;
	await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode: n, nativeVirtualKeyCode: n, text, unmodifiedText: text });
	await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: n, nativeVirtualKeyCode: n });
	await pause(45);
};
const check = (name, ok, detail) => {
	result.checks.push({ name, ok: !!ok, detail });
	console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(detail).slice(0, 2000)));
};

try {
	chrome = await launchBrowser(portBase + 7, 'findutils-probe');
	tab = await openPage(chrome.endpoint, { width: 1280, height: 850 });
	await tab.goto(`http://127.0.0.1:${portBase + 6}/`);
	await wait(() => tab.eval('document.querySelector("#vibeos-root")?.dataset.nativeShell==="native"&&!document.getElementById("vo-loader")'), 'native shell', 180000);
	const welcome = await tab.eval('(()=>{const r=document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.getBoundingClientRect();return r&&{x:r.x+r.width/2,y:r.y+r.height/2};})()');
	if (welcome) await tab.click(welcome.x, welcome.y);
	await wait(() => session('return !!s.kernel'), 'session kernel', 90000);
	// The userland publishes after the session; give its first resolve time.
	await pause(3000);

	// PROBE_EXTRA: a JSON list of dsh scripts to run and print first.
	for (const cmd of JSON.parse(process.env.PROBE_EXTRA || '[]')) console.log('EXTRA ' + JSON.stringify(cmd) + ' => ' + JSON.stringify(await dsh(cmd)));
	if (process.env.PROBE_EXTRA_ONLY) throw Error('extra only');

	phase = 'dsh';
	const which = await dsh('ls -l /usr/bin/find /usr/bin/xargs; head -c 2 /usr/bin/find; echo; find --version | head -1; xargs --version | head -1');
	check('find and xargs are the registered ports', which.stdout.includes('find (GNU findutils) 4.10.0') && which.stdout.includes('xargs (GNU findutils) 4.10.0') && which.stdout.includes('#!'), which);
	const count = await dsh('find / -maxdepth 3 2>/dev/null | wc -l');
	check('find / -maxdepth 3 | wc -l counts files', Number(count.stdout.trim()) > 50, count);
	const tree = 'rm -rf /tmp/ft; mkdir -p /tmp/ft/a/b /tmp/ft/c; echo hi > /tmp/ft/a/one.txt; echo x > /tmp/ft/a/b/two.c; : > /tmp/ft/c/empty; cd /tmp/ft; ';
	const cases = [
		['find . -name "*.txt"', './a/one.txt\n'],
		['find . -type d | sort', '.\n./a\n./a/b\n./c\n'],
		['find . -type f -empty', './c/empty\n'],
		['find . -mindepth 2 -type f -printf "%d %f %s\\n" | sort', '2 empty 0\n2 one.txt 3\n3 two.c 2\n'],
		['find . -path ./a -prune -o -type f -print', './c/empty\n'],
		['find . -name "*.c" -exec cat {} \\;', 'x\n'],
		['find . -type f -print0 | xargs -0 -n1 echo | sort', './a/b/two.c\n./a/one.txt\n./c/empty\n'],
		['printf "a b\\nc\\n" | xargs -n 2 echo', 'a b\nc\n'],
		['echo 1 2 3 | xargs -I X echo [X]', '[1 2 3]\n'],
		['find . -maxdepth 1 -newer /tmp/ft/a/one.txt -name zz; echo $?', '0\n'],
		['find /nonexistent 2>&1; echo $?', "find: '/nonexistent': No such file or directory\n1\n"],
		['find . -bogus 2>&1; echo $?', "find: unknown predicate `-bogus'\n1\n"],
		['find . -type f -exec echo {} + | tr " " "\\n" | sort', './a/b/two.c\n./a/one.txt\n./c/empty\n'],
		['find a -type f -execdir pwd \\; | sort', '/tmp/ft/a\n/tmp/ft/a/b\n'],
		['echo x | xargs sh -c "exit 255"; echo $?', '124\n'],
		['echo x | xargs false; echo $?', '123\n'],
		['echo x | xargs nosuchcommand 2>&1; echo $?', 'xargs: nosuchcommand: No such file or directory\n127\n'],
		['printf "1\\n2\\n3\\n4\\n" | xargs -P 2 -n 1 echo | sort', '1\n2\n3\n4\n'],
		['find . -name "*.txt" -delete; find . -name "*.txt" | wc -l', '0\n'],
	];
	for (const [cmd, want] of cases) {
		const r = await dsh(tree + cmd);
		// The session's run() drops the final newline of the output.
		check('dsh: ' + cmd, r.stdout === want.replace(/\n$/, ''), { want, got: r });
	}

	phase = 'terminal';
	await tab.click(45, 13);
	await pause(500);
	await tab.click(65, 68);
	let r = await wait(rect, 'terminal window', 30000);
	const initial = await wait(async () => (await ptys())?.find(p => p.transcript.output.endsWith('$ ')), 'terminal prompt', 30000);
	const read = async () => ((await ptys()) ?? []).find(p => p.index === initial.index);
	r = await rect();
	await tab.click(r.gx + Math.min(25, r.gw / 2), r.gy + Math.min(25, r.gh / 2));
	await pause(200);
	for (const c of 'find /') await key(c);
	await wait(async () => (await read())?.transcript.input.includes('find /'), 'typed find /');
	const start = Date.now();
	await key('Enter');
	const base = initial.transcript.output.length;
	const samples = [];
	for (;;) {
		const p = await read();
		const text = p.transcript.output.slice(base);
		const lines = text.split('\r\n').length - 1;
		const done = /\r\n[^\r\n]*\$ $/.test(text) && lines > 2;
		samples.push({ ms: Date.now() - start, lines, done });
		if (done || Date.now() - start > 300000) break;
		await pause(50);
	}
	await tab.screenshot(resolve(out, 'terminal-find.png'));
	const first = samples.find(s => s.lines >= 20);
	const end = samples.at(-1);
	result.streaming = { firstLinesMs: first?.ms, doneMs: end.ms, totalLines: end.lines, samples: samples.length, growth: samples.filter((s, i) => i && s.lines > samples[i - 1].lines).length };
	check('terminal: find / shows lines while it walks', first && !first.done && end.done && first.ms < end.ms * 0.5 && result.streaming.growth >= 5, result.streaming);
} catch (e) {
	result.error = String(e);
	result.phase = phase;
	console.error('ERROR', phase, String(e));
	try { await tab?.screenshot(resolve(out, 'failure.png')); } catch { /* none */ }
} finally {
	writeFileSync(resolve(out, 'result.json'), JSON.stringify(result, null, 2));
	await tab?.close();
	await chrome?.close();
	server.closeAllConnections();
	server.close();
}
const failed = result.error || result.checks.some(c => !c.ok);
console.log((failed ? 'FAIL' : 'PASS') + ' findutils probe ' + result.checks.filter(c => c.ok).length + '/' + result.checks.length);
if (failed) process.exitCode = 1;
