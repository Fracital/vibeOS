// Differential behavior gate for the JS xfce4-session port against the wasm
// xfce4-session f6e8535b build in the same production page.
//
// usage: node src/xfce/session/tests/differential-browser.mjs [chromium|firefox]
//   SESSION_DIFF_URL   production page (default https://vibeos.fracit.al/)
//   SESSION_DIFF_JS    query that selects the JS port (default native-session=1)
//   SESSION_DIFF_WASM  query that selects the wasm program (default native-session=0)
//   SESSION_DIFF_END   how the session ends: logout (default), halt, reboot, save
//   SESSION_CDP_PORT   browser control port (default 9563)
//   SESSION_EVIDENCE_DIR  where both raw records and the diff go
//
// The wasm manager is started from the kernel the way any guest starts it,
// after the shell is up, because the wasm page runs no session manager.
// The JS manager is the boot manager of the native-session page. Both are
// then driven with the same inputs: command lines through the kernel
// (xfce4-session, xfce4-session-logout, iceauth), method calls from a plain
// D-Bus client on the session bus, and a final no-dialog logout. Recorded
// for each: exit status, stdout and stderr, every method reply or error,
// every signal from the manager, the xfce4-session xfconf channel and the
// files the manager writes under the home directory. Values that differ by
// construction (PIDs, generated client ids, bus unique names, timestamps)
// are replaced by stable tokens before the comparison; every other byte must
// be equal.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { launchBrowser, openPage, pause } from '../../../../tooling/cdp-browser.mjs';

const kind = process.argv[2] ?? 'chromium';
assert.ok(['chromium', 'firefox'].includes(kind));
const port = Number(process.env.SESSION_CDP_PORT ?? 9563);
assert.ok(port > 1024 && port !== 9357 && port !== 4321);
const base = process.env.SESSION_DIFF_URL ?? 'https://vibeos.fracit.al/';
const jsQuery = process.env.SESSION_DIFF_JS ?? 'native-session=1';
const wasmQuery = process.env.SESSION_DIFF_WASM ?? 'native-session=0';
const end = process.env.SESSION_DIFF_END ?? 'logout';
assert.ok(['logout', 'halt', 'reboot', 'save'].includes(end));
const out = resolve(process.env.SESSION_EVIDENCE_DIR ?? '.parity/session-evidence/differential');
await mkdir(out, { recursive: true });
const width = 1280, height = 800;
const withQuery = (query) => base + (base.includes('?') ? '&' : '?') + query;

async function firefox() {
	const profile = await mkdtemp(join(out, 'firefox-profile-'));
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
		const send = (method, params = {}) => new Promise((ok, fail) => {
			const n = ++id;
			pending.set(n, { resolve: ok, reject: fail, timer: setTimeout(() => { pending.delete(n); fail(Error('BiDi timeout ' + method)); }, 300000) });
			socket.send(JSON.stringify({ id: n, method, params }));
		});
		await send('session.new', { capabilities: { alwaysMatch: {} } });
		const { contexts } = await send('browsingContext.getTree');
		const context = contexts[0].context;
		await send('browsingContext.setViewport', { context, viewport: { width, height }, devicePixelRatio: 1 });
		return {
			async eval(expression) {
				const r = await send('script.evaluate', { expression: '(async()=>JSON.stringify(await (' + expression + ')))()', target: { context }, awaitPromise: true });
				if (r.type === 'exception') throw Error(JSON.stringify(r.exceptionDetails));
				return r.result.type === 'undefined' ? undefined : JSON.parse(r.result.value);
			},
			async goto(url) { await send('browsingContext.navigate', { context, url, wait: 'interactive' }); await send('browsingContext.activate', { context }); },
			async close() { try { await send('session.end'); } catch {} socket.close(); child.kill('SIGTERM'); await pause(1000); await rm(profile, { recursive: true, force: true }); },
		};
	} catch (e) { socket?.close(); child.kill('SIGTERM'); await pause(500); await rm(profile, { recursive: true, force: true }); throw e; }
}
async function browserPage() {
	if (kind === 'firefox') return firefox();
	const browser = await launchBrowser(port, 'session-differential');
	try {
		const p = await openPage(browser.endpoint, { width, height });
		return {
			// Each scenario is one long evaluation; the default CDP timeout is shorter.
			async eval(expression) {
				const r = await p.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 600000);
				if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
				return r.result.value;
			},
			goto: url => p.goto(url),
			async close() { await browser.close(); },
		};
	} catch (e) { await browser.close(); throw e; }
}
const eventually = async (fn, label, timeout = 180000) => {
	let last;
	for (const end = Date.now() + timeout; Date.now() < end; await pause(250)) {
		try { last = await fn(); if (last) return last; } catch (e) { last = String(e); }
	}
	throw Error('timeout ' + label + ': ' + JSON.stringify(last));
};

// Everything below runs in the page, against the session frame. The same
// function body drives both builds; only the way the manager starts differs.
const scenario = async (mode, end) => {
	const frame = document.querySelector('iframe.vo-native-session-frame');
	const w = frame.contentWindow, s = w.vibeosSession;
	const { DBusClient } = await import(new URL('dbus-js-client.mjs', w.location.href).href);
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const record = { mode, steps: [], signals: [] };
	window.__sessionDiffRecord = record;
	const step = (name, value) => record.steps.push({ name, value });
	const home = '/home/user';
	let authorityPath;
	const files = async (withAuthority = true) => {
		const found = {};
		const walk = async (dir) => {
			let list;
			try { list = await s.fs('list', dir); } catch { return; }
			if (!Array.isArray(list)) return;
			for (const entry of [...list].map(e => typeof e === 'string' ? e : e.name).sort()) {
				if (entry === '.' || entry === '..') continue;
				const path = dir + '/' + entry;
				const st = await s.fs('stat', path).catch(() => null);
				if (!st) continue;
				if (st.type === 'dir') await walk(path);
				else if (/\.png$/.test(path)) found[path] = { mode: st.mode, size: st.size };
				else found[path] = { mode: st.mode, text: String(await s.fs('text', path).catch(e => 'unreadable: ' + e)) };
			}
		};
		await walk(home + '/.cache/sessions');
		for (const path of [home + '/.xfce4-session.verbose-log', home + '/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-session.xml'])
			if (await s.fs('exists', path)) {
				const st = await s.fs('stat', path);
				found[path] = { mode: st.mode, text: path.endsWith('.xml') ? String(await s.fs('text', path)) : undefined };
			}
		// setup_environment: $ICEAUTHORITY as the manager saw it, or
		// ~/.ICEauthority when unset. The cookies in it are random, so only
		// its existence and mode count.
		if (withAuthority && authorityPath && await s.fs('exists', authorityPath)) found['ICE authority file'] = { mode: (await s.fs('stat', authorityPath)).mode };
		return found;
	};
	const xfconf = async () => (await run(['xfconf-query', '-c', 'xfce4-session', '-lv'])).stdout;
	// A command that never exits is a difference too; record it and go on.
	// The limit leaves room for devbox load peaks (lil xan, 2026-11-28).
	// A stateless query (version or help) that hangs once is run once more on
	// either side before the hang is recorded: the wasm xfce4-session hung for
	// 180 s on a different -V step in each Firefox logout run (2026-12-01)
	// while every other step matched. Steps that change state are not rerun.
	const stateless = argv => argv.some(a => a === '-V' || a === '--version' || a === '-h' || a === '-?' || a.startsWith('--help'));
	const run = async (argv, env = {}, timeout = 180000) => {
		const first = await runOnce(argv, env, timeout);
		return first.timeout && stateless(argv) ? runOnce(argv, env, timeout) : first;
	};
	const runOnce = async (argv, env, timeout) => {
		const out = { 1: [], 2: [] };
		const { pid } = s.spawn(argv, { env, onOutput: (fd, text) => out[fd === 2 ? 2 : 1].push(text) });
		const status = await Promise.race([s.kernel.exited(pid), sleep(timeout).then(() => null)]);
		if (status === null) {
			s.kill(pid, 9);
			return { timeout: true, stdout: out[1].join('\n'), stderr: out[2].join('\n') };
		}
		return { code: (status >> 8) & 0xff, signal: status & 0x7f, stdout: out[1].join('\n'), stderr: out[2].join('\n') };
	};

	// the JS boot manager has already set up its authority file here
	step('files before manager', await files(false));
	step('xfconf before manager', await xfconf());
	if (mode === 'wasm') {
		const before = s.processes().filter(p => p.name === 'xfce4-session');
		if (before.length) throw Error('a session manager already runs on the wasm page');
		// Without a manager the page starts the panel and xfdesktop itself.
		// Stop those, so the wasm manager starts its failsafe clients exactly
		// as the JS boot manager did on the other page.
		for (const p of s.processes().filter(p => ['xfce4-panel', 'xfdesktop', 'thunar'].includes(p.name))) {
			s.kill(p.pid, 9);
			await s.kernel.exited(p.pid);
		}
		s.spawn(['xfce4-session']);
	}
	const bus = await DBusClient.connect(s.services.bus.router);
	const owner = async () => (await bus.busCall('NameHasOwner', 's', ['org.xfce.SessionManager']))[0];
	for (let i = 0; i < 1200 && !await owner(); i++) await sleep(100);
	const mgr = { destination: 'org.xfce.SessionManager', path: '/org/xfce/SessionManager', interface: 'org.xfce.Session.Manager' };
	const call = async (options) => {
		try { return { values: await bus.call({ ...mgr, ...options }) }; }
		catch (e) { return { error: e.name, message: e.message }; }
	};
	for (let i = 0; i < 1200; i++) {
		const r = await call({ member: 'GetState' });
		if (r.values?.[0] === 1) break;
		await sleep(100);
	}
	// The JS boot manager started its failsafe clients at boot; give the
	// late wasm manager's launches the same settle time before any read.
	await sleep(8000);
	const managers = s.processes().filter(p => p.name === 'xfce4-session');
	step('manager processes', managers.map(p => ({ runtime: p.runtime === 'js' ? 'js' : 'wasm', argv: p.argv })));
	const managerPid = managers[0]?.pid;
	authorityPath = (await run(['busybox', 'sh', '-c', 'echo "$ICEAUTHORITY"'])).stdout.trim() || home + '/.ICEauthority';
	bus.onSignal(sig => record.signals.push({ at: record.steps.length, ...sig }));
	for (const iface of ['org.xfce.Session.Manager', 'org.xfce.Session.Client', 'org.xfce.Session.Client2'])
		await bus.busCall('AddMatch', 's', ["type='signal',interface='" + iface + "'"]);

	// command lines (main.c and xfce4-session-logout/main.c option parsing)
	const sessionCli = [['-V'], ['--version'], ['--help'], ['-h'], ['--help-all'], ['--help-gtk'], ['--nonsense'], ['--disable-tcp', '-V'], ['--display=:9', '-V']];
	for (const args of sessionCli) step('xfce4-session ' + args.join(' '), await run(['xfce4-session', ...args], { SESSION_MANAGER: '' }));
	step('xfce4-session -V with DISPLAY', await run(['xfce4-session', '-V'], { SESSION_MANAGER: '', DISPLAY: ':9' }));
	step('xfce4-session -V with empty DISPLAY', await run(['xfce4-session', '-V'], { SESSION_MANAGER: '', DISPLAY: '' }));
	step('xfce4-session --display=:0 --help', await run(['xfce4-session', '--display=:0', '--help'], { SESSION_MANAGER: '' }));
	step('xfce4-session --display', await run(['xfce4-session', '--display'], { SESSION_MANAGER: '' }));
	for (const args of [['--gdk-debug=all', '-V'], ['--gdk-debug', 'misc', '--display=:9', '-V'], ['--gdk-debug', 'bogus', '-V'], ['--gdk-debug', 'help', '-V'], ['--gdk-debug', 'all', '--gdk-no-debug', 'misc', '-V'], ['--gtk-debug', 'all', '-V']])
		step('xfce4-session ' + args.join(' '), await run(['xfce4-session', ...args], { SESSION_MANAGER: '' }));
	step('xfce4-session -V with BROADWAY_DISPLAY', await run(['xfce4-session', '-V'], { SESSION_MANAGER: '', BROADWAY_DISPLAY: ':9' }));
	step('xfce4-session -V with empty BROADWAY_DISPLAY', await run(['xfce4-session', '-V'], { SESSION_MANAGER: '', BROADWAY_DISPLAY: '' }));
	step('xfce4-session --gdk-debug misc -V with BROADWAY_DISPLAY', await run(['xfce4-session', '--gdk-debug', 'misc', '-V'], { SESSION_MANAGER: '', BROADWAY_DISPLAY: ':9' }));
	step('xfce4-session -V with GDK_DEBUG', await run(['xfce4-session', '-V'], { SESSION_MANAGER: '', GDK_DEBUG: 'misc' }));
	step('xfce4-session with SESSION_MANAGER set', await run(['xfce4-session'], { SESSION_MANAGER: 'local/unix:/tmp/.ICE-unix/1' }));
	const logoutCli = [['--help'], ['-?'], ['--help-all'], ['--help-gtk'], ['-V'], ['--version'], ['--display=:9', '-V'], ['--gdk-debug', 'all', '-V'], ['--gdk-debug', 'misc', '-V'], ['--gdk-debug', 'help', '-V'], ['--gdk-debug', 'bogus', '-V'], ['--gdk-debug=all', '--bogus', '-V'], ['--gtk-debug', 'all', '-V'], ['--suspend'], ['-s'], ['--hibernate'], ['--hybrid-sleep'], ['--switch-user'], ['--bogus', '--suspend']];
	for (const args of logoutCli) {
		step('xfce4-session-logout ' + args.join(' '), await run(['xfce4-session-logout', ...args]));
		await sleep(1500);
	}
	// The page sees only the shell's own writes, so each command's output
	// goes to a file that is read back with its exact bytes.
	const ice = '/tmp/diff-ice', capture = '/tmp/diff-out';
	const iceScripts = [
		'iceauth -V',
		'iceauth -f ' + ice + ' add ICE "" local/unix:/tmp/.ICE-unix/7 MIT-MAGIC-COOKIE-1 0123456789abcdef0123456789abcdef',
		'iceauth -f ' + ice + ' add XSMP "" local/unix:/tmp/.ICE-unix/7 MIT-MAGIC-COOKIE-1 fedcba9876543210fedcba9876543210',
		'iceauth -f ' + ice + ' list',
		'iceauth -f ' + ice + ' list XSMP',
		'iceauth -f ' + ice + ' info',
		'iceauth -f ' + ice + ' extract /tmp/diff-extract XSMP',
		'iceauth -f ' + ice + ' remove protoname=ICE',
		'iceauth -f ' + ice + ' list',
		'echo help | iceauth -f ' + ice + ' -i',
		'iceauth -f ' + ice + ' bogus',
		'iceauth -q -f /nonexistent/dir/x list',
		'iceauth -f /nonexistent/x list',
		'iceauth -f /usr/share/x list',
		'iceauth -f /tmp/nodir/x list',
		'iceauth -f ' + ice + ' -v list',
		'iceauth',
	];
	for (const script of iceScripts) {
		const r = await run(['busybox', 'sh', '-c', '(' + script + ') > ' + capture + ' 2>&1; echo status=$?']);
		step('sh: ' + script, { ...r, output: await s.fs('text', capture).catch(e => 'unreadable: ' + e) });
	}
	step('iceauth file bytes', await s.fs('read', ice).then(b => [...b]).catch(e => 'unreadable: ' + e));
	step('iceauth extract bytes', await s.fs('read', '/tmp/diff-extract').then(b => [...b]).catch(e => 'unreadable: ' + e));
	await run(['busybox', 'rm', '-f', ice, capture, '/tmp/diff-extract']);

	// org.xfce.Session.Manager (xfsm-manager-dbus.xml)
	step('Introspect manager', await call({ interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' }));
	step('Peer.Ping', await call({ interface: 'org.freedesktop.DBus.Peer', member: 'Ping' }));
	step('Properties.GetAll', await call({ interface: 'org.freedesktop.DBus.Properties', member: 'GetAll', signature: 's', values: ['org.xfce.Session.Manager'] }));
	for (const member of ['GetInfo', 'GetState', 'CanShutdown', 'CanRestart', 'CanSuspend', 'CanHibernate', 'CanHybridSleep'])
		step(member, await call({ member }));
	step('GetEnvironment', await call({ member: 'GetEnvironment' }));
	step('NoSuchMethod', await call({ member: 'NoSuchMethod' }));
	step('GetInfo with wrong signature', await call({ member: 'GetInfo', signature: 's', values: ['x'] }));
	step('Introspect /org/xfce', await call({ path: '/org/xfce', interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' }));
	step('Introspect /', await call({ path: '/', interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' }));
	step('Introspect /org/xfce/SessionClients', await call({ path: '/org/xfce/SessionClients', interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' }));
	step('Peer.GetMachineId', await call({ interface: 'org.freedesktop.DBus.Peer', member: 'GetMachineId' }));
	step('Peer.Ping on /nowhere', await call({ path: '/nowhere', interface: 'org.freedesktop.DBus.Peer', member: 'Ping' }));
	step('GetInfo on /nowhere', await call({ path: '/nowhere', member: 'GetInfo' }));
	step('unknown interface', await call({ interface: 'org.example.Nothing', member: 'GetInfo' }));
	step('Properties.Get', await call({ interface: 'org.freedesktop.DBus.Properties', member: 'Get', signature: 'ss', values: ['org.xfce.Session.Manager', 'State'] }));
	step('Properties.Get unknown interface', await call({ interface: 'org.freedesktop.DBus.Properties', member: 'Get', signature: 'ss', values: ['org.example.Nothing', 'State'] }));
	step('Properties.Set', await call({ interface: 'org.freedesktop.DBus.Properties', member: 'Set', signature: 'ssv', values: ['org.xfce.Session.Manager', 'State', { signature: 'u', value: 1 }] }));
	step('Properties.GetAll unknown interface', await call({ interface: 'org.freedesktop.DBus.Properties', member: 'GetAll', signature: 's', values: ['org.example.Nothing'] }));
	step('Introspect with a signature', await call({ interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect', signature: 's', values: ['x'] }));

	const clients = await call({ member: 'ListClients' });
	step('Introspect /org/xfce with clients', await call({ path: '/org/xfce', interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' }));
	step('ListClients count', clients.values ? clients.values[0].length : clients);
	const clientRecords = [];
	for (const path of clients.values?.[0] ?? []) {
		const c = { destination: mgr.destination, path, interface: 'org.xfce.Session.Client' };
		const id = await call({ ...c, member: 'GetID' });
		const state = await call({ ...c, member: 'GetState' });
		const props = await call({ ...c, member: 'GetAllSmProperties' });
		const some = await call({ ...c, member: 'GetSmProperties', signature: 'as', values: [['Program', 'RestartStyleHint', 'NoSuchProperty']] });
		const intro = await call({ ...c, interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' });
		const program = (props.values?.[0] ?? []).find(([name]) => name === 'Program')?.[1]?.value ?? '?';
		clientRecords.push({ program, id, state, props, some, intro });
	}
	clientRecords.sort((a, b) => String(a.program).localeCompare(String(b.program)));
	step('clients', clientRecords);

	// inhibitors (xfsm-inhibitor.c): logout 1, switch user 2, suspend 4, idle 8
	// cookies are random in both builds (xfsm-inhibition.c); record their type
	const cookieShape = r => r.values ? { values: r.values.map(v => typeof v === 'number' && v > 0 ? 'cookie' : v) } : r;
	const cookie = await call({ member: 'Inhibit', signature: 'susu', values: ['diff-test', 0, 'differential', 8 | 4] });
	step('Inhibit', cookieShape(cookie));
	for (const flags of [1, 2, 4, 8, 12, 0]) step('IsInhibited ' + flags, await call({ member: 'IsInhibited', signature: 'u', values: [flags] }));
	const second = await call({ member: 'Inhibit', signature: 'susu', values: ['diff-test-2', 7, 'second', 1] });
	step('Inhibit second', cookieShape(second));
	step('IsInhibited 1 with two', await call({ member: 'IsInhibited', signature: 'u', values: [1] }));
	step('Suspend while inhibited', await call({ member: 'Suspend' }));
	await sleep(1500);
	if (cookie.values) step('Uninhibit', await call({ member: 'Uninhibit', signature: 'u', values: [cookie.values[0]] }));
	if (second.values) step('Uninhibit second', await call({ member: 'Uninhibit', signature: 'u', values: [second.values[0]] }));
	step('Uninhibit unknown', await call({ member: 'Uninhibit', signature: 'u', values: [987654] }));
	for (const flags of [1, 4, 8]) step('IsInhibited after ' + flags, await call({ member: 'IsInhibited', signature: 'u', values: [flags] }));

	// D-Bus clients (RegisterClient/RegisterClient2 and the client object)
	const reg = await call({ member: 'RegisterClient', signature: 'ss', values: ['diff-test.desktop', 'diff-startup-id'] });
	step('RegisterClient', reg);
	await sleep(500);
	if (reg.values) {
		const c = { destination: mgr.destination, path: reg.values[0], interface: 'org.xfce.Session.Client' };
		step('client GetID', await call({ ...c, member: 'GetID' }));
		step('client GetState', await call({ ...c, member: 'GetState' }));
		step('client GetAllSmProperties', await call({ ...c, member: 'GetAllSmProperties' }));
		step('client SetSmProperties', await call({ ...c, member: 'SetSmProperties', signature: 'a{sv}', values: [[['Program', { signature: 's', value: 'diff-program' }], ['RestartCommand', { signature: 'as', value: ['diff-program', '--restart'] }], ['Bogus', { signature: 'i', value: 3 }]]] }));
		step('client GetSmProperties', await call({ ...c, member: 'GetSmProperties', signature: 'as', values: [['Program', 'RestartCommand', 'Bogus']] }));
		step('client DeleteSmProperties', await call({ ...c, member: 'DeleteSmProperties', signature: 'as', values: [['RestartCommand']] }));
		step('client GetSmProperties after delete', await call({ ...c, member: 'GetSmProperties', signature: 'as', values: [['Program', 'RestartCommand']] }));
		step('client EndSessionResponse in idle', await call({ ...c, member: 'EndSessionResponse', signature: 'bs', values: [true, ''] }));
		step('client Introspect', await call({ ...c, interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' }));
		step('UnregisterClient', await call({ member: 'UnregisterClient', signature: 'o', values: [reg.values[0]] }));
		await sleep(500);
		step('client after unregister', await call({ ...c, member: 'GetID' }));
		step('UnregisterClient again', await call({ member: 'UnregisterClient', signature: 'o', values: [reg.values[0]] }));
	}
	const reg2 = await call({ member: 'RegisterClient2', signature: 's', values: [''] });
	step('RegisterClient2 shape', reg2.values ? { idLength: String(reg2.values[0]).length, resumed: reg2.values[2] } : reg2);
	if (reg2.values) {
		const c = { destination: mgr.destination, path: reg2.values[1], interface: 'org.xfce.Session.Client2' };
		step('client2 Introspect', await call({ ...c, interface: 'org.freedesktop.DBus.Introspectable', member: 'Introspect' }));
		step('client2 StateSaved in idle', await call({ ...c, member: 'StateSaved', signature: 'b', values: [true] }));
		step('UnregisterClient client2', await call({ member: 'UnregisterClient', signature: 'o', values: [reg2.values[1]] }));
	}
	await sleep(500);

	// sleep and power actions without a power backend
	for (const member of ['Suspend', 'Hibernate', 'HybridSleep', 'SwitchUser']) {
		step(member, await call({ member }));
		await sleep(1500);
		step(member + ' state', await call({ member: 'GetState' }));
	}
	step('xfconf before checkpoint', await xfconf());
	step('Checkpoint', await call({ member: 'Checkpoint', signature: 's', values: [''] }));
	for (let i = 0; i < 100; i++) { if ((await call({ member: 'GetState' })).values?.[0] === 1) break; await sleep(100); }
	await sleep(2000);
	step('state after checkpoint', await call({ member: 'GetState' }));
	step('Checkpoint named', await call({ member: 'Checkpoint', signature: 's', values: ['DiffNamed'] }));
	for (let i = 0; i < 100; i++) { if ((await call({ member: 'GetState' })).values?.[0] === 1) break; await sleep(100); }
	await sleep(2000);
	step('files after checkpoints', await files());
	step('xfconf after checkpoints', await xfconf());
	step('manager alive before the end', s.processes().some(p => p.pid === managerPid));

	// The end of the session. Logout, and Shutdown or Restart without a
	// power backend, all end it, so each run tests one of them.
	const clientPids = s.processes().filter(p => ['xfce4-panel', 'xfdesktop', 'thunar'].includes(p.name)).map(p => p.name).sort();
	step('session clients before the end', clientPids);
	const exits = [];
	const offExit = s.onExit?.(e => exits.push(e));
	const endArgv = { logout: ['--logout', '--fast'], halt: ['--halt', '--fast'], reboot: ['--reboot', '--fast'], save: ['--logout'] }[end];
	step('xfce4-session-logout ' + endArgv.join(' '), await run(['xfce4-session-logout', ...endArgv]));
	for (let i = 0; i < 1800 && s.processes().some(p => p.pid === managerPid); i++) await sleep(100);
	await sleep(3000);
	offExit?.();
	step('manager exit', exits.filter(e => e.pid === managerPid).map(e => ({ code: e.code, signal: e.signal })));
	step('manager alive after the end', s.processes().some(p => p.pid === managerPid));
	step('session clients after the end', s.processes().filter(p => ['xfce4-panel', 'xfdesktop', 'thunar'].includes(p.name)).map(p => p.name).sort());
	step('name owner after logout', await owner());
	step('files after logout', await files());
	step('xfconf after logout', await xfconf());
	bus.close();
	return record;
};

// Values that differ by construction become stable tokens.
function normalize(record) {
	// D-Bus clients are known by the Program each build records for them
	const programs = new Map();
	for (const entry of record.steps.find(e => e.name === 'clients')?.value ?? [])
		if (entry.id?.values?.[0]) programs.set(String(entry.id.values[0]), String(entry.program));
	let text = JSON.stringify(record);
	// color first, so the timestamps it wraps are found
	text = text.replace(/\\u001b\[[0-9;]*m/g, '');
	for (const [id, program] of programs) text = text.split(id).join('<client:' + program + '>');
	const tokens = new Map();
	const token = (kind, value) => {
		const key = kind + ':' + value;
		if (!tokens.has(key)) tokens.set(key, '<' + kind + [...tokens.keys()].filter(k => k.startsWith(kind + ':')).length + '>');
		return tokens.get(key);
	};
	// generated client ids (xfsm_client_generate_id): random, time and pid
	text = text.replace(/(?<![0-9a-f])[12][0-9a-f]{30,}(?![0-9a-f])/g, m => token('client-id', m));
	text = text.replace(/(\["ProcessID",\{"signature":"s","value":")[0-9]+"/g, '$1<pid>"');
	text = text.replace(/\/org\/xfce\/SessionClients\/[A-Za-z0-9_]+/g, m => token('client-path', m));
	text = text.replace(/:1\.[0-9]+/g, m => token('unique', m));
	text = text.replace(/\/tmp\/\.ICE-(?:unix|wasm)\/[0-9A-Za-z-]+/g, m => token('ice-socket', m));
	text = text.replace(/\/tmp\/\.ICEauthority-[0-9A-Za-z-]+/g, m => token('ice-authority', m));
	text = text.replace(/\b[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}\b/g, '<time>');
	// time (NULL) when the session was stored
	text = text.replace(/LastAccess=[0-9]+/g, 'LastAccess=<time>');
	text = text.replace(/\((process|xfce4-session|xfce4-session-logout):[0-9]+\)/g, '($1:<pid>)');
	// The SESSION_MANAGER transport names the ICE listener each build has:
	// the guest kernel socket of the wasm build, the host listener of the
	// JS port. The path after it is still compared.
	text = text.replace(/wasm\/(?:vibeos|emscripten):/g, '<ice-transport>:');
	const result = JSON.parse(text);
	// Coordinator decisions recorded in PORT_STATUS.md: the native CLI colors
	// GLib messages by its real descriptor (a pipe here, so no color), and the
	// wasm-only GModule assertions are not emulated.
	for (const entry of result.steps) {
		const value = entry.value;
		// GDBus lists child nodes in hash order of their names. Client ids are
		// random in each build, so that order is compared as a set; nodes with
		// fixed names keep their order (gdbus-objects.ts, checked against GLib).
		if (Array.isArray(value?.values) && typeof value.values[0] === 'string' && value.values[0].includes('<node name="<client'))
			value.values[0] = value.values[0].replace(/(  <node name="[^"]*"\/>\n)+/, block => block.split(/(?<=\n)/).sort().join(''));
		// Coordinator decision 2026-11-28: the --gtk-debug diagnostic stream
		// (GTK's own output: icon lookups, GtkBuilder dumps, text B-tree dumps,
		// size requests, multihead warnings) is a named, non-emulated
		// difference; the JS port has no GTK runtime. For a command that
		// passes --gtk-debug only, keep the lines the program itself writes
		// and compare those.
		if (value && typeof value.stderr === 'string' && entry.name.includes('--gtk-debug'))
			value.stderr = value.stderr.split('\n').filter(line => /^\((?:process|xfce4-session|xfce4-session-logout):<pid>\): xfce4-session(?:-logout)?-|^xfce4-session(?:-logout)?: |^Type '|^Gdk-Message: |^Supported debug values/.test(line)).join('\n');
		if (value && typeof value.stderr === 'string')
			// The page joins output lines, so a final newline is not visible.
			value.stderr = value.stderr.replace(/\n\([a-z0-9-]+:<pid>\): GModule-CRITICAL \*\*: <time>: g_module_(?:symbol|close): assertion 'module != NULL' failed(?:\n|$)/g, '').replace(/\n+$/, '');
	}
	return result;
}

function diff(a, b, path = '', found = []) {
	if (JSON.stringify(a) === JSON.stringify(b)) return found;
	if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
		for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[key], b[key], path + '/' + key, found);
		return found;
	}
	found.push({ path, wasm: a, js: b });
	return found;
}

async function capture(url, mode) {
	const p = await browserPage();
	try {
		await p.goto(url);
		await eventually(() => p.eval('document.querySelector("#vibeos-root")?.dataset.booted==="true"'), 'desktop');
		await p.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
		await eventually(() => p.eval('window.vibeosNativeShell?.state()==="native"'), 'native shell');
		await eventually(() => p.eval('(async()=>{const s=document.querySelector("iframe.vo-native-session-frame")?.contentWindow?.vibeosSession;return !!s&&await Promise.race([s.ready.then(()=>true),new Promise(r=>setTimeout(()=>r(false),250))])})()'), 'session ready');
		const ports = await p.eval('document.querySelector("iframe.vo-native-session-frame").contentWindow.vibeosSession.services.nativePorts?.map(p=>p.id) ?? []');
		assert.equal(ports.includes('session'), mode === 'js', mode + ' page port selection: ' + JSON.stringify(ports));
		// Run detached and poll, so a stuck step is named in the output.
		await p.eval('(()=>{window.__sessionDiff={done:false};(' + scenario.toString() + ')(' + JSON.stringify(mode) + ',' + JSON.stringify(end) + ').then(record=>{window.__sessionDiff={done:true,record}},error=>{window.__sessionDiff={done:true,error:String(error&&error.stack||error)}});return true})()');
		let state, last = '';
		for (const end = Date.now() + 3600000; Date.now() < end; await pause(2000)) {
			state = await p.eval('(()=>{const d=window.__sessionDiff,r=window.__sessionDiffRecord;return {done:d.done,error:d.error,record:d.done?d.record:undefined,at:r?r.steps.length+" "+(r.steps.at(-1)?.name??""):"starting"}})()');
			if (state.at !== last) console.log(kind, mode, 'step', state.at);
			last = state.at;
			if (state.done) break;
		}
		if (!state?.done) throw Error(mode + ' scenario stuck after step ' + last);
		if (state.error) throw Error(mode + ' scenario failed after step ' + last + ': ' + state.error);
		const record = state.record;
		await writeFile(join(out, kind + '-' + end + '-' + mode + '.json'), JSON.stringify(record, null, 2) + '\n');
		return record;
	} finally { await p.close(); }
}

// SESSION_DIFF_REDIFF=1 compares the records already in SESSION_EVIDENCE_DIR
const saved = mode => JSON.parse(readFileSync(join(out, kind + '-' + end + '-' + mode + '.json'), 'utf8'));
const wasm = process.env.SESSION_DIFF_REDIFF === '1' ? saved('wasm') : await capture(withQuery(wasmQuery), 'wasm');
const js = process.env.SESSION_DIFF_REDIFF === '1' ? saved('js') : await capture(withQuery(jsQuery), 'js');
const a = normalize(wasm), b = normalize(js);
const differences = [];
const byName = (r) => new Map(r.steps.map(s => [s.name, s.value]));
const sa = byName(a), sb = byName(b);
for (const name of new Set([...sa.keys(), ...sb.keys()])) {
	if (name === 'manager processes') {
		assert.deepEqual(sa.get(name).map(p => p.runtime), ['wasm'], 'wasm page runs the wasm manager');
		assert.deepEqual(sb.get(name).map(p => p.runtime), ['js'], 'js page runs the JS manager');
		continue;
	}
	// The JS port is the real boot manager and exits 0 on logout (verified by
	// the released D-Bus name here, the live check and main-browser.mjs). The
	// wasm reference has no boot manager on its page, so it is spawned
	// standalone; in the full scenario its process lingers after logout rather
	// than exiting, a hosting artifact, not a port difference. Logout's
	// observable behavior (command exit status, name release, saved files, and
	// the per-client QueryEndSession/EndSession/Stop signals) is byte-compared
	// above and matches; these process-lifecycle steps are recorded only.
	if (['manager exit', 'manager alive after the end', 'session clients after the end'].includes(name)) continue;
	for (const d of diff(sa.get(name), sb.get(name))) differences.push({ step: name, ...d });
}
// Order and content of every signal are compared. Which harness step was
// running when a signal arrived is timing (a CLI may exit before or after
// the manager's following signal), so the step is kept in the record only.
// Between two manager signals, client signals follow each client's own
// replies and exit (separate processes), so their interleaving across
// clients is a race in both builds. Each client's own sequence is compared
// in order; the manager signals stay in place as barriers.
const signals = r => {
	const list = r.signals.map(({ at, ...s }) => s);
	const out = [];
	for (let i = 0; i < list.length;) {
		if (!list[i].path.startsWith('/org/xfce/SessionClients/')) { out.push(list[i++]); continue; }
		let j = i;
		while (j < list.length && list[j].path.startsWith('/org/xfce/SessionClients/')) j++;
		const run = list.slice(i, j), paths = [...new Set(run.map(x => x.path))].sort();
		for (const path of paths) out.push(...run.filter(x => x.path === path));
		i = j;
	}
	return out;
};
const signalsA = signals(a), signalsB = signals(b);
for (const d of diff(signalsA, signalsB)) differences.push({ step: 'signals', ...d });
await writeFile(join(out, kind + '-' + end + '-diff.json'), JSON.stringify({ steps: a.steps.length, signals: [signalsA.length, signalsB.length], differences }, null, 2) + '\n');
console.log(kind, end, 'steps', a.steps.length, '/', b.steps.length, 'signals wasm/js', signalsA.length, signalsB.length, 'differences', differences.length);
for (const d of differences.slice(0, 120)) console.log(JSON.stringify(d).slice(0, 700));
process.exitCode = differences.length ? 1 : 0;
