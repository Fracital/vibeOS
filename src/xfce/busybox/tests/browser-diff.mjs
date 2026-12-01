// Browser differential of the default-on JS BusyBox: the same `busybox
// APPLET ...` commands run through window.vibeosSession.run on the production
// page twice, once as served (the session kernel routes certified.ts applets
// to busybox-js.js) and once with ?native-busybox=0 (busybox.wasm runs every
// applet). code, signal, stdout and stderr must be equal; /proc/self/status
// must name the runtime each URL promises (VibeosRuntime js, then wasm).
// usage: node browser-diff.mjs URL chromium|firefox CDP_PORT
// Run it through /home/dev/.cache/vibeos-coord/heavy and slot browser.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, openPage, pause } from '../../../../tooling/cdp-browser.mjs';

const [base, kind = 'chromium', portArg = '5420'] = process.argv.slice(2);
assert.ok(base && ['chromium', 'firefox'].includes(kind), 'usage: browser-diff.mjs URL chromium|firefox CDP_PORT');
const port = Number(portArg);
assert.ok(port > 1024 && port !== 9357 && port !== 4321);
const width = 1280, height = 800;

const eventually = async (fn, label, timeout = 180000) => {
	let last;
	for (const end = Date.now() + timeout; Date.now() < end; await pause(250)) {
		try { last = await fn(); if (last) return last; } catch (e) { last = String(e); }
	}
	throw Error('timeout ' + label + ': ' + JSON.stringify(last));
};

async function firefox() {
	const profile = await mkdtemp(join(tmpdir(), 'vibeos-busybox-firefox-'));
	const child = spawn(process.env.VIBEOS_FIREFOX ?? 'firefox', ['--no-remote', '--profile', profile, '--remote-debugging-port', String(port), 'about:blank'], { stdio: 'ignore' });
	let socket;
	try {
		for (let i = 0; i < 200; i++) {
			try {
				socket = new WebSocket('ws://127.0.0.1:' + port + '/session');
				await new Promise((ok, fail) => { socket.addEventListener('open', ok, { once: true }); socket.addEventListener('error', fail, { once: true }); });
				break;
			} catch { socket = null; await pause(150); }
		}
		assert.ok(socket, 'Firefox BiDi connection');
		let id = 0;
		const pending = new Map();
		socket.addEventListener('message', ({ data }) => {
			const m = JSON.parse(data), p = pending.get(m.id);
			if (!p) return;
			pending.delete(m.id); clearTimeout(p.timer);
			if (m.type === 'error') p.reject(Error(JSON.stringify(m))); else p.resolve(m.result);
		});
		const send = (method, params = {}) => new Promise((resolve, reject) => {
			const n = ++id;
			pending.set(n, { resolve, reject, timer: setTimeout(() => { pending.delete(n); reject(Error('BiDi timeout ' + method)); }, 120000) });
			socket.send(JSON.stringify({ id: n, method, params }));
		});
		await send('session.new', { capabilities: { alwaysMatch: {} } });
		const { contexts } = await send('browsingContext.getTree');
		const context = contexts[0].context;
		await send('browsingContext.setViewport', { context, viewport: { width, height } });
		return {
			async eval(expression) {
				const r = await send('script.evaluate', { expression: '(async()=>JSON.stringify(await (' + expression + ')))()', target: { context }, awaitPromise: true });
				if (r.type === 'exception') throw Error(JSON.stringify(r.exceptionDetails));
				return r.result.type === 'undefined' ? undefined : JSON.parse(r.result.value);
			},
			async goto(url) { await send('browsingContext.navigate', { context, url, wait: 'interactive' }); },
			async close() { try { await send('session.end'); } catch {} socket.close(); child.kill('SIGTERM'); await pause(1000); await rm(profile, { recursive: true, force: true }); },
		};
	} catch (e) { socket?.close(); child.kill('SIGTERM'); await pause(500); await rm(profile, { recursive: true, force: true }); throw e; }
}

async function chromium() {
	const browser = await launchBrowser(port, 'busybox-diff');
	try {
		const p = await openPage(browser.endpoint, { width, height });
		return {
			eval: (expression) => p.eval(expression),
			goto: (url) => p.goto(url),
			async close() { try { await p.close(); } finally { await browser.close(); } },
		};
	} catch (e) { await browser.close(); throw e; }
}

const getSession = '(document.querySelector("iframe.vo-native-session-frame")?.contentWindow ?? window)';
const call = (js) => '(async()=>{const w=' + getSession + ';const s=w.vibeosSession;return await (' + js + ')(s,w)})()';

// every case runs through the busybox launcher, since on the default URL dsh
// publishes its own commands under most applet names
const T = '/tmp/busybox-browser-diff';
const cases = [
	['echo', '-e', 'a\\tb\\x41'], ['printf', '%05.1f|%s|%x\\n', '3.14159', 'str', '255'], ['seq', '-s', ',', '-w', '1', '3', '11'],
	['true'], ['false'], ['test', '-d', '/etc'], ['[', '1', '-lt', '2', ']'], ['printenv', 'NOPE'],
	['basename', '/a/b/c.txt', '.txt'], ['dirname', '/a/b/c'], ['pwd'], ['uname', '-snm'], ['id'], ['whoami'], ['tty'],
	['cat', '-n', '/etc/passwd'], ['head', '-n', '2', '/etc/passwd'], ['tail', '-c', '20', '/etc/passwd'], ['cut', '-d:', '-f1,6', '/etc/passwd'],
	['wc', '/etc/passwd'], ['md5sum', '/etc/passwd'], ['sha256sum', '/etc/passwd'], ['stat', '-c', '%n %s %A %U', '/etc/passwd'],
	['du', '-s', '/etc'], ['date', '-u', '-d', '@1000000000'], ['date', '-d', '2001-02-03 04:05:06', '+%Y %j %A'],
	['readlink', '-f', '/etc/../etc/passwd'], ['realpath', '/etc/./profile'], ['which', 'busybox'], ['env', '-i', 'A=1', 'B=2'],
	['ls', '-l', '/etc/passwd'], ['ls', '/etc'], ['sort', '-r', '/etc/passwd'], ['od', '-c', '/etc/hostname'], ['hexdump', '-C', '/etc/passwd'],
	['mkdir', '-p', T + '/d/e'], ['touch', T + '/d/f'], ['cp', '-a', T + '/d', T + '/c'], ['ls', '-lR', T],
	['mv', T + '/c/f', T + '/c/g'], ['ln', '-s', 'g', T + '/c/h'], ['ls', '-l', T + '/c'], ['chmod', '600', T + '/c/g'], ['stat', '-c', '%a', T + '/c/g'],
	['rm', '-rf', T + '/c'], ['rmdir', T + '/d/e'], ['rm', '-r', T], ['ls', T],
	['sh', '-c', 'busybox seq 1 40 | busybox sort -n -r | busybox head -3 | busybox tr 0-9 a-j | busybox xargs busybox echo'],
	['grep', '-n', 'root', '/etc/passwd'], ['grep', '-c', '-E', '^[a-z]+:', '/etc/passwd'], ['egrep', '-o', '[0-9]+', '/etc/passwd'],
	['fgrep', '-v', 'x', '/etc/hostname'], ['sed', '-n', 's/:.*//p', '/etc/passwd'], ['sed', '-E', 's/([a-z]+):x:([0-9]+).*/\\2 \\1/', '/etc/passwd'],
	['expr', 'root:x:0', ':', '\\([a-z]*\\)'], ['expr', 'length', 'abcdef'], ['find', '/etc', '-maxdepth', '1', '-name', 'p*'], ['vi', '--help'],
	['nosuchapplet'], ['cat', '/nonexistent'], ['sleep', 'x'], ['cp'], ['--list'],
];

async function runAll(p, url) {
	await p.goto(url);
	await eventually(() => p.eval('document.querySelector("#vibeos-root")?.dataset.booted==="true" || !!window.vibeosSession'), 'desktop');
	await p.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
	await eventually(() => p.eval(call('(s)=>s&&Promise.race([s.ready.then(()=>true),new Promise(r=>setTimeout(()=>r(false),250))])')), 'session ready');
	const status = await p.eval(call('async s=>(await s.run(["busybox","cat","/proc/self/status"])).stdout'));
	const runtime = /VibeosRuntime:\t(\w+)/.exec(status)?.[1] ?? null;
	const sleeper = await p.eval(call(`async s=>{
		const pending=s.run(["busybox","sleep","2"]);
		let seen=null;
		for(let i=0;i<40&&!seen;i++){await new Promise(r=>setTimeout(r,50));seen=s.processes().find(x=>x.name==="busybox"&&x.argv[1]==="sleep")?.runtime??null;}
		await pending;return seen;
	}`));
	// one evaluation per command: a CDP evaluation times out after 90 s
	const results = [];
	for (const argv of cases) {
		results.push(await p.eval(call(`async s=>{const argv=${JSON.stringify(argv)};const r=await s.run(["busybox",...argv]);return {argv,code:r.code,signal:r.signal,stdout:r.stdout,stderr:r.stderr};}`)));
	}
	return { runtime, sleeper, results };
}

// The two URLs boot separate sessions with live clocks, so a file either
// session writes (/etc/passwd at boot, the files the cases make) carries
// that session's minute, and ls -l differed when a run crossed a minute
// (train 3, 2026-12-01). touch has no -d or -r in this build, so the mtime
// column of ls -l output is masked before comparing; the Node corpus
// (tests/differential/corpus/ls.json) checks it under a frozen clock.
const mtime = /^([-dlcbps][-rwxsStT]{9}.*? )[A-Z][a-z]{2} [ \d]\d (?:\d\d:\d\d| \d{4}) /gm;
const comparable = (r) => r.argv[0] === 'ls' && r.argv.some((a) => /^-[a-zA-Z]*l/.test(a))
	? JSON.stringify({ ...r, stdout: r.stdout.replace(mtime, '$1<mtime> ') }) : JSON.stringify(r);

const p = kind === 'firefox' ? await firefox() : await chromium();
let failed = 0;
try {
	const js = await runAll(p, base);
	const wasm = await runAll(p, base + (base.includes('?') ? '&' : '?') + 'native-busybox=0');
	const check = (ok, line) => { console.log((ok ? 'PASS ' : 'FAIL ') + line); if (!ok) failed++; };
	check(js.runtime === 'js', `default URL: busybox cat /proc/self/status runs as ${js.runtime}`);
	check(js.sleeper === 'js', `default URL: busybox sleep is a ${js.sleeper} process`);
	check(wasm.runtime === 'wasm', `native-busybox=0: busybox cat /proc/self/status runs as ${wasm.runtime}`);
	check(wasm.sleeper === 'wasm', `native-busybox=0: busybox sleep is a ${wasm.sleeper} process`);
	js.results.forEach((r, i) => {
		const w = wasm.results[i];
		const same = comparable(r) === comparable(w);
		check(same, `busybox ${r.argv.join(' ')}` + (same ? '' : `\n  js   ${JSON.stringify(r)}\n  wasm ${JSON.stringify(w)}`));
	});
	console.log(`${kind}: ${js.results.length - js.results.filter((r, i) => comparable(r) !== comparable(wasm.results[i])).length}/${js.results.length} commands equal`);
} finally {
	await p.close();
}
console.log(failed ? `FAIL ${failed}` : 'PASS all');
process.exit(failed ? 1 : 0);
