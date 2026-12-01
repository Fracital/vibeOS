// Live behavior differential: fastfetch.wasm against the JS port in one
// session page of a built dist, same argv, environment, terminal or pipes,
// parent process and kernel state, comparing stdout and stderr bytes and
// the raw wait status. Each case runs the wasm program and then the port,
// back to back: the page boots with native-fastfetch=1 and the harness
// takes "fastfetch" out of the kernel's CLI route for the wasm run, which
// is what native-fastfetch=0 does to the route, so both see the same clock,
// /proc and xfconf. A pair that differs runs again (up to FF_RETRIES more
// times, default 2) and passes only on a byte-identical retry: Uptime,
// Memory and the clock move between two runs.
//
// FF_BROWSER=Chromium|Firefox, FF_DIST=<built dist> (default dist),
// FF_BATCH=oracle,modules,help,cli,colors,units (default all),
// FF_ONLY=<regex on case ids>, FF_OUT=<dir> (default .parity/fastfetch-live).
// Firefox runs headed: VIBEOS_FIREFOX_HEADED=1 under xvfb-run -a.
import { createServer } from 'node:http';
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve, extname, join } from 'node:path';
import { createServer as createTCP } from 'node:net';
import assert from 'node:assert/strict';
import { launchBrowser, openPage, pause } from '../../../../tooling/cdp-browser.mjs';
import { startFirefox } from '../../../../tooling/xfwm-firefox-bidi.mjs';
import { liveCases } from './live-cases.mjs';

const browser = process.env.FF_BROWSER;
assert.ok(['Chromium', 'Firefox'].includes(browser));
const root = resolve(process.env.FF_DIST ?? 'dist');
const outDir = resolve(process.env.FF_OUT ?? '.parity/fastfetch-live');
const retries = Number(process.env.FF_RETRIES ?? 2);
const wanted = (process.env.FF_BATCH ?? 'oracle,modules,help,cli,colors,units').split(',');
const only = process.env.FF_ONLY ? new RegExp(process.env.FF_ONLY) : null;
const { batches, files } = liveCases(resolve('.parity/fastfetch-wasm/src/fastfetch-2.71.0/doc/help.json'));
const cases = wanted.flatMap(b => { assert.ok(batches[b], 'no batch ' + b); return batches[b].map(e => ({ ...e, batch: b })); }).filter(e => !only || only.test(e.id));
mkdirSync(outDir, { recursive: true });

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.data': 'application/octet-stream', '.gz': 'application/octet-stream' };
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

let host, page;
const S = 'document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession';
async function boot(query, fresh = false) {
	const url = site + '/' + query;
	// a reboot gets a new tab in Chromium: the renderer of a page that ran
	// some hundred processes failed to start the next session within 120 s
	if (fresh && browser === 'Chromium') { await page.close(); page = await openPage(host.endpoint, { width: 1280, height: 900 }); }
	await (browser === 'Chromium' ? page.goto(url) : host.send('browsingContext.navigate', { context: host.context, url, wait: 'none' }));
	const start = Date.now();
	for (;;) {
		try { if (await page.eval(`(async()=>{const s=${S};if(!s)return false;await s.ready;return true;})()`)) break; } catch {}
		if (Date.now() - start > 240000) throw Error('session did not start for ' + query);
		await pause(250);
	}
	// the boot splash takes clicks until it fades; a slow read counts as covered
	const covered = () => page.eval('(()=>{const l=document.getElementById("vo-loader");return !!l&&l.getClientRects().length>0&&getComputedStyle(l).opacity!=="0";})()').catch(() => true);
	for (const until = Date.now() + 180000; await covered();) {
		if (Date.now() > until) throw Error('boot splash did not clear for ' + query);
		await pause(250);
	}
	// the new session writes its first files into the home (xfconfd's channel
	// files 5 s after a change, WRITE_TIMEOUT, and the desktop's own) during
	// the first 20 s; settle past them, so Disk used does not grow by 4 KiB
	// between the wasm run and the port's run of the next case
	await pause(20000);
	return page.eval(`(()=>{const s=${S};return {ports:(s.services.nativePorts??[]).map(p=>p.id),worker:!!s.kernel.spawnPage,cli:!!s.kernel.cliNames?.has('fastfetch')};})()`);
}

// Installed in the page once per boot; each run is its own evaluation so no
// single CDP or BiDi call outlives its timeout.
const install = async function (files) {
	const s = document.querySelector('iframe.vo-native-session-frame').contentWindow.vibeosSession;
	const ready = await s.ready;
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const k = s.kernel;
	for (const [path, source] of Object.entries(files)) await (ready.fs ?? s.fs)('write', path, source);
	const gpuOriginal = k.procfs.gpu;
	// "Native CLI PID: message" reaches the console of the page that hosts
	// the port runtime
	const errors = [];
	for (const w of [window, document.querySelector('iframe.vo-native-session-frame').contentWindow]) {
		const original = w.console.error.bind(w.console);
		w.console.error = (...a) => { errors.push(a.map(String).join(' ')); original(...a); };
	}
	let shellPid = 0;
	async function terminalShell() {
		if (shellPid && k.procs.get(shellPid) && !k.procs.get(shellPid).exited) return shellPid;
		const terminalPid = s.spawn(['xfce4-terminal', '--disable-server']).pid;
		for (let n = 0; n < 120 && !shellPid; n++) {
			await sleep(250);
			const child = (ready.processes ?? s.processes).call(ready.processes ? ready : s).find(p => p.ppid === terminalPid && /sh|busybox/.test(p.name));
			if (child) shellPid = child.pid;
		}
		if (!shellPid) throw Error('terminal shell not found');
		return shellPid;
	}
	window.__ff = {
		async run(entry, mode) {
			if (mode === 'wasm') k.cliNames.delete('fastfetch'); else k.cliNames.add('fastfetch');
			k.procfs.gpu = entry.gpu ? 'ANGLE (Oracle GPU, WebGL Renderer)' : gpuOriginal;
			const ppid = entry.terminalParent ? await terminalShell() : 0;
			const out = [], err = [];
			const logStart = errors.length;
			const options = entry.tty ? { tty: { rows: 24, cols: 80, onData: b => out.push(...b) } } : { pipe: (fd, b) => (fd === 2 ? err : out).push(...b) };
			const { pid } = s.spawn(['fastfetch', ...entry.args], { ...options, ...(ppid ? { ppid } : {}), env: { TERM: 'xterm-256color', ...entry.env } });
			const status = await Promise.race([k.exited(pid), sleep(60000).then(() => null)]);
			// the tty side delivers its last bytes after the exit
			await sleep(entry.tty ? 150 : 30);
			k.procfs.gpu = gpuOriginal;
			const runtime = k.events.find(e => e.kind === 'spawn' && e.pid === pid)?.runtime ?? null;
			const text = a => new TextDecoder().decode(Uint8Array.from(a));
			// console errors of this run name a port failure that wrote nothing
			const log = errors.slice(logStart).slice(0, 8);
			return status == null ? { timeout: true, pid, runtime, stdout: text(out), stderr: text(err), log } : { status, pid, runtime, stdout: text(out), stderr: text(err), log };
		},
		reset() { k.cliNames.add('fastfetch'); },
	};
	return true;
};

// Named residuals, each a property of running two processes and not of the
// port: "memory", the /proc/meminfo of the session kernel counts the heap of
// every live wasm process, the wasm program's own included (accepted by vida
// on 2026-12-01, PORT_STATUS.md); "clock", Uptime, bootTime and the Disk age
// format arguments (days to milliseconds since creation) read the clock at a
// different moment, and so does DateTime; "pid", each run is its own
// process; "self", the invoking process: fastfetch.wasm has its own pthreads
// and a /proc/PID/statm, so Processes counts its threads and Top lists it,
// while the port's process has one thread and no statm; "sampling", Top's
// CPU percentages are rates over each run's own sampling window, and the
// list is ordered by them. A pair is a
// residual only when masking exactly those fields makes it byte-identical;
// it never counts as a match.
function namedResiduals(wasm, js) {
	if (wasm.status !== js.status || wasm.stderr !== js.stderr) return [];
	const masks = {
		// JSON result objects first, then a text line from its key to its end
		memory: t => t.replace(/("type": "Memory",\s*"result": \{)([^}]*)\}/g, (_, a, b) => a + b.replace(/\d+/g, '#') + '}').split('\n').map(l => /"type": "Memory"/.test(l) ? l : l.replace(/(Memory|RAM|\uefc5).*$/, '$1#')).join('\n'),
		// --stat prints each module's run time in ms at the line end
		clock: t => t.replace(/\x1b\[6D[\d.]+ms/g, '\x1b[6D#ms').replace(/("type": "DateTime",\s*"result": )"[^"]*"/g, '$1#').replace(/Date & Time.*$/gm, 'Date & Time#').replace(/"uptime": \d+/g, '"uptime": #').replace(/"bootTime": "[^"]*"/g, '"bootTime": #').split('\n').map(l => /"type": "Uptime"/.test(l) ? l : l.replace(/Uptime.*$/, 'Uptime#').replace(/(Disk.*\|)\d+\|\d+\|\d+\|\d+\|\d+(\|\/)/, '$1#|#|#|#|#$2')).join('\n'),
	};
	// Top without the invoking process, renumbered; Processes without its threads
	const selfMask = pid => t => {
		let n = 0;
		t = t.split('\n').filter(l => !new RegExp('Top Processes.*\\(' + pid + '\\)').test(l)).map(l => l.replace(/(Top Processes )\d+/, (_, key) => key + (++n))).join('\n');
		t = t.replace(/\{\s*"name": "[^"]*",\s*"pid": (\d+),[^}]*\},?\s*/g, (m, p) => Number(p) === pid ? '' : m).replace(/,(\s*\])/g, '$1');
		return t.replace(/(Processes.*\()\d+( threads\))/g, '$1#$2').replace(/("type": "Processes",\s*"result": \{[^}]*"threads": )\d+/g, '$1#');
	};
	const pidMask = pid => t => t.replace(new RegExp('(?<![\\d.])' + pid + '(?![\\d.])', 'g'), 'PID');
	const used = [];
	let a = selfMask(wasm.pid)(wasm.stdout), b = selfMask(js.pid)(js.stdout);
	if ((a !== wasm.stdout || b !== js.stdout) && wasm.stdout !== js.stdout) used.push('self');
	const pa = pidMask(wasm.pid)(a), pb = pidMask(js.pid)(b);
	if ((pa !== a || pb !== b) && a !== b) used.push('pid');
	a = pa; b = pb;
	// Top as a set of processes with their memory and I/O, without the CPU
	// rates and the order the rates gave
	const sampling = t => {
		const lines = t.split('\n'), top = lines.filter(l => /Top Processes \d+/.test(l)).map(l => l.replace(/^\x1b\[m\x1b\[\?7l/, '').replace(/Top Processes \d+/, 'Top Processes').replace(/CPU (\x1b\[[0-9;]*m)?[\d.]+%/, 'CPU #')).sort();
		if (top.length) t = [...lines.filter(l => !/Top Processes \d+/.test(l)), ...top].join('\n');
		return t.replace(/("type": "Top",\s*"result": \[)([\s\S]*?)(\n    \])/g, (_, head, body, tail) => head + (body.match(/\{[^}]*\}/g) ?? []).map(e => e.replace(/"cpuPercent": [\d.e+-]+/, '"cpuPercent": #')).sort().join(',') + tail);
	};
	{
		const sa = sampling(a), sb = sampling(b);
		if ((sa !== a || sb !== b) && a !== b) used.push('sampling');
		a = sa; b = sb;
	}
	for (const [name, mask] of Object.entries(masks)) {
		const ma = mask(a), mb = mask(b);
		if (ma !== a || mb !== b) { if (a !== b) used.push(name); a = ma; b = mb; }
	}
	return a === b ? used : [];
}

let failed = 0;
const t0 = Date.now();
const results = [];
try {
	const port = await freePort();
	if (browser === 'Chromium') {
		host = await launchBrowser(port, 'fastfetch-behavior');
		page = await openPage(host.endpoint, { width: 1280, height: 900 });
	} else {
		host = await startFirefox({ port, width: 1280, height: 900, onError: () => {} });
		page = { eval: host.evaluate };
	}
	const state = await boot('?native-fastfetch=1');
	assert.ok(state.ports.includes('fastfetch'), 'the JS port did not start: ' + JSON.stringify(state));
	assert.equal(state.worker, false, 'the default URL runs the page kernel');
	assert.ok(state.cli, 'fastfetch is not on the kernel CLI route');
	await page.eval('(' + install.toString() + ')(' + JSON.stringify(files) + ')');
	const run = (entry, mode) => page.eval('window.__ff.run(' + JSON.stringify(entry) + ',' + JSON.stringify(mode) + ')');
	// After some tens of runs fastfetch.wasm starts exiting 1 at once with no
	// byte on either stream (a wasm process start failure of the session, not
	// a fastfetch result: every fastfetch error path writes stderr). A fresh
	// session page runs it again; the case is repeated there.
	const wasmDead = r => r.runtime === 'wasm' && r.status === 256 && !r.stdout && !r.stderr;
	let reboots = 0;
	const reboot = async () => {
		reboots++;
		try { await boot('?native-fastfetch=1', true); } catch { await boot('?native-fastfetch=1', true); }
		await page.eval('(' + install.toString() + ')(' + JSON.stringify(files) + ')');
	};
	const key = r => JSON.stringify([r.status, r.stdout, r.stderr]);
	let pass = 0, residual = 0;
	for (const entry of cases) {
		console.error('case', Date.now() - t0, entry.id);
		let tries = 0, wasm, js, rebooted = false;
		for (;;) {
			wasm = await run(entry, 'wasm');
			if (wasmDead(wasm) && !rebooted) { rebooted = true; await reboot(); continue; }
			js = await run(entry, 'js');
			if (key(wasm) === key(js) || tries >= retries) break;
			tries++;
		}
		let same = key(wasm) === key(js);
		let named = same ? [] : namedResiduals(wasm, js);
		// a session page that ran some hundred processes gets slow enough for
		// a child's --version to miss the 5 s processing timeout on one side;
		// a real difference also shows in a fresh page
		if (!same && !named.length && !rebooted) {
			await reboot();
			wasm = await run(entry, 'wasm'); js = await run(entry, 'js');
			same = key(wasm) === key(js);
			named = same ? [] : namedResiduals(wasm, js);
		}
		const runtimes = wasm.runtime === 'wasm' && js.runtime === 'js';
		results.push({ ...entry, tries, same, residual: named, wasm, js });
		if (same && runtimes) { pass++; console.log('PASS', entry.batch, entry.id + (tries ? ' (retry ' + tries + ')' : '')); }
		else if (runtimes && named.length) { residual++; console.log('RESIDUAL', entry.batch, entry.id, named.join(',')); }
		else { failed++; console.log('DIFF', entry.batch, entry.id, JSON.stringify({ runtimes: [wasm.runtime, js.runtime], wasm, js })); }
	}
	console.log(browser, pass + '/' + cases.length, 'byte/status matches,', residual, 'named residuals only,', failed, 'differences,', reboots, 'session reboots');
} catch (error) {
	console.error(error); failed++;
} finally {
	writeFileSync(join(outDir, 'fastfetch-behavior-' + browser + '.json'), JSON.stringify(results, null, 1));
	if (browser === 'Chromium') { await page?.close(); await host?.close(); } else await host?.stop();
	server.close();
}
process.exitCode = failed ? 1 : 0;
