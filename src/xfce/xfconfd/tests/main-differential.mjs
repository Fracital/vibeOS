// xfconfd main (): command line, signals, name loss, --daemon, backend
// lists and (with --idle) the 300 s idle shutdown, the real unchanged wasm
// xfconfd against the native main (). Requires the dbus-wasm www files and
// .parity/xfconfd-test (see xfconfd.test.cjs).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const base = pathToFileURL(resolve(root, '.parity/dbus-wasm/www') + '/');
const { Session } = await import(new URL('dbus-wasm-scenario.mjs', base));
const { DBusClient } = await import(new URL('dbus-js-client.mjs', base));
const { readBody } = await import(new URL('dbus-wire.mjs', base));
const require = createRequire(import.meta.url);
const { startXfconfd } = require(resolve(root, '.parity/xfconfd-test/xfce/xfconfd/xfconfd-main.js'));
const busMode = process.argv.includes('--wasm-bus') ? 'wasm' : 'js';
const idle = process.argv.includes('--idle');
const config = '/home/xfce/.config';
const stem = 'xfce4/xfconf/xfce-perchannel-xml';
const service = 'org.xfce.Xfconf';
const tmp = await mkdtemp(resolve(root, '.parity/xfconfd-main-'));
const delay = ms => new Promise(done => setTimeout(done, ms));
const v = (signature, value) => ({ signature, value });
const call = (peer, member, signature, values) => peer.call({ destination: service, path: '/org/xfce/Xfconf', interface: service, member, signature, values });
// Only the pid and the wall clock time of a GLib log line may differ.
const stable = text => text.replace(/\((xfconfd|libxfce4util):\d+\)/g, '($1:PID)').replace(/\d\d:\d\d:\d\d\.\d\d\d/g, 'TIME');

// One running xfconfd process, wasm or native, with the same observable surface.
async function spawn(mode, session, dir, args) {
	if (mode === 'wasm') {
		const proc = await session.start('xfconfd', args, { persist: session.persist });
		return {
			raise: signal => proc.raise(signal),
			exited: proc.exited,
			output: () => ({
				stdout: proc.lines.filter(line => line.stream === 'stdout').map(line => line.text + '\n').join(''),
				stderr: stable(proc.lines.filter(line => line.stream === 'stderr').map(line => line.text + '\n').join('')),
			}),
		};
	}
	const map = path => {
		if (path === config) return dir;
		if (!path.startsWith(config + '/')) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
		return join(dir, path.slice(config.length + 1));
	};
	const fs = {
		readFile: path => readFile(map(path)), readDir: path => readdir(map(path)),
		mkdir: (path, recursive) => mkdir(map(path), { recursive }), writeFile: (path, data) => writeFile(map(path), data),
		rename: (a, b) => rename(map(a), map(b)), unlink: path => unlink(map(path)),
	};
	let stdout = '', stderr = '';
	const decoder = new TextDecoder();
	const handlers = new Set();
	const dispositions = new Map();
	const env = { ...session.env };
	// The harness fs maps only the persisted configuration directory.
	for (const name of ['XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) env[name] = config;
	const proc = {
		pid: 42, argv: ['xfconfd', ...args], env,
		stdout: async bytes => { stdout += decoder.decode(bytes); },
		stderr: async bytes => { stderr += decoder.decode(bytes); },
		// Emscripten reports its standard streams as terminals.
		isatty: () => true,
		setSignalDisposition: async (signal, disposition) => { dispositions.set(signal, disposition); },
		onSignal: handler => { handlers.add(handler); return () => handlers.delete(handler); },
	};
	const peers = [];
	const started = await startXfconfd(proc, {
		fs, readBody, user: { name: 'somebody', groups: [] },
		connectDBus: async () => { const peer = await DBusClient.connect(session.router); peers.push(peer); return peer; },
	});
	let exitCode;
	const exited = 'code' in started ? Promise.resolve(started.code) : started.exited;
	void exited.then(code => { exitCode = code; });
	return {
		raise(signal) {
			const disposition = dispositions.get(signal) ?? 'default';
			if (disposition === 'ignore') return;
			if (disposition === 'catch') for (const handler of handlers) handler(signal);
			else {
				// default action of a terminating signal: no teardown, the
				// kernel closes the connection.
				for (const peer of peers) peer.close();
				exitCode = 128 + signal;
			}
		},
		exited,
		output: () => ({ stdout, stderr: stable(stderr) }),
		get exitCode() { return exitCode; },
	};
}

async function owner(peer) {
	try { return (await peer.busCall('GetNameOwner', 's', [service]))[0] !== undefined; }
	catch { return false; }
}
async function waitFor(check, ms = 10000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return true;
		await delay(50);
	}
	return false;
}

async function run(mode) {
	const dir = join(tmp, mode);
	await mkdir(join(dir, stem), { recursive: true });
	await writeFile(join(dir, stem, 'kept.xml'), '<?xml version="1.0"?>\n<channel name="kept" version="1.0"><property name="a" type="int" value="1"/></channel>\n');
	const trace = {};
	const session = new Session({ base, persist: { mount: config, nodeDir: dir }, busMode });
	await session.startBus();
	const peer = await DBusClient.connect(session.router);
	const changes = [];
	await peer.busCall('AddMatch', 's', ["type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0='" + service + "'"]);
	peer.onSignal(signal => { if (signal.member === 'NameOwnerChanged') changes.push(signal.values[1] ? 'gained' : 'lost'); });
	const finished = async (key, args) => {
		const proc = await spawn(mode, session, dir, args);
		const code = await Promise.race([proc.exited, delay(15000).then(() => 'running')]);
		if (code === 'running') {
			proc.raise(15);
			trace[key] = { running: true, code: await proc.exited, ...proc.output() };
		} else trace[key] = { code, ...proc.output() };
		await waitFor(async () => !await owner(peer), 5000);
	};
	for (const args of [['--version'], ['-V'], ['--help'], ['-h'], ['-?'], ['--help-all'], ['-Vh'], ['--help-application'], ['--bogus'], ['-x'], ['-Vx'],
		['-b'], ['--backends'], ['-bfoo'], ['-bb', 'x', 'y'], ['--backends=foo'], ['-b', 'foo'], ['-b', 'foo', '-b', 'bar'], ['--backends='],
		['--version', 'extra'], ['extra', '--version'], ['--version=1'], ['--back=foo'], ['-Vb', 'foo'], ['-V', '--bogus'], ['--bogus', '-V'],
		['--help', '--bogus'], ['--bogus', '--help'], ['--daemon=1'], ['--daemon'], ['-', '-V'], ['--', '-V']]) {
		await finished('args ' + JSON.stringify(args), args);
	}
	trace['name changes after short runs'] = changes.splice(0);

	// A running daemon: signals, a second instance and two backends.
	const signalRun = async (signal, args = []) => {
		const proc = await spawn(mode, session, dir, args);
		await waitFor(() => owner(peer));
		await call(peer, 'SetProperty', 'ssv', ['pending', '/signal', v('i', signal)]);
		proc.raise(signal);
		const code = await Promise.race([proc.exited, delay(1500).then(() => 'running')]);
		// The bus drops an exited owner's name once it sees the connection close.
		const entry = { code, owned: code === 'running' ? await owner(peer) : !await waitFor(async () => !await owner(peer), 3000) };
		if (code === 'running') {
			proc.raise(15);
			entry.after = await proc.exited;
		}
		try { entry.xml = await readFile(join(dir, stem, 'pending.xml'), 'utf8'); }
		catch (error) { entry.xml = error.code; }
		await rm(join(dir, stem, 'pending.xml'), { force: true });
		Object.assign(entry, proc.output());
		await waitFor(async () => !await owner(peer), 5000);
		return entry;
	};
	for (const signal of [15, 2, 1, 3, 10, 13]) trace['signal ' + signal] = await signalRun(signal);
	trace['name changes after signals'] = changes.splice(0);

	const first = await spawn(mode, session, dir, []);
	await waitFor(() => owner(peer));
	await finished('second instance', []);
	trace['first still owns'] = await owner(peer);
	first.raise(15);
	trace['first exit'] = await first.exited;
	await waitFor(async () => !await owner(peer), 5000);
	trace['name changes after second instance'] = changes.splice(0);

	// XFCONF_RUN_IN_TEST_MODE: the daemon owns org.xfce.XfconfTest instead.
	session.env.XFCONF_RUN_IN_TEST_MODE = '';
	const testMode = await spawn(mode, session, dir, []);
	const testOwner = async () => {
		try { return (await peer.busCall('GetNameOwner', 's', ['org.xfce.XfconfTest']))[0] !== undefined; }
		catch { return false; }
	};
	trace['test mode owns XfconfTest'] = await waitFor(testOwner);
	// The wasm module copies its environment in preRun, after start returns.
	delete session.env.XFCONF_RUN_IN_TEST_MODE;
	trace['test mode owns Xfconf'] = await owner(peer);
	try { trace['test mode call'] = await peer.call({ destination: 'org.xfce.XfconfTest', path: '/org/xfce/Xfconf', interface: service, member: 'GetProperty', signature: 'ss', values: ['kept', '/a'] }); }
	catch (error) { trace['test mode call'] = { name: error.name, message: error.message }; }
	testMode.raise(15);
	trace['test mode exit'] = await testMode.exited;
	trace['test mode output'] = testMode.output();
	await waitFor(async () => !await testOwner(), 5000);

	const twice = await spawn(mode, session, dir, ['-b', 'xfce-perchannel-xml', '-b', 'xfce-perchannel-xml']);
	await waitFor(() => owner(peer));
	const record = async (key, member, signature, args) => {
		try { trace[key] = await call(peer, member, signature, args); }
		catch (error) { trace[key] = { name: error.name, message: error.message }; }
	};
	await record('two backends list', 'ListChannels', '', []);
	await record('two backends get', 'GetAllProperties', 'ss', ['kept', '/']);
	await record('two backends set', 'SetProperty', 'ssv', ['kept', '/b', v('s', 'x')]);
	await record('two backends reset', 'ResetProperty', 'ssb', ['kept', '/a', false]);
	await record('two backends after', 'GetAllProperties', 'ss', ['kept', '/']);
	twice.raise(15);
	trace['two backends exit'] = await twice.exited;
	trace['two backends output'] = twice.output();
	trace['two backends xml'] = await readFile(join(dir, stem, 'kept.xml'), 'utf8');
	await waitFor(async () => !await owner(peer), 5000);

	if (idle) {
		const daemon = await spawn(mode, session, dir, []);
		await waitFor(() => owner(peer));
		await call(peer, 'SetProperty', 'ssv', ['idle', '/x', v('i', 1)]);
		const start = Date.now();
		// A Ping is not an Xfconf method and must not keep the daemon alive.
		const pinger = setInterval(() => { peer.call({ destination: service, path: '/org/xfce/Xfconf', interface: 'org.freedesktop.DBus.Peer', member: 'Ping' }).catch(() => {}); }, 20000);
		const code = await Promise.race([daemon.exited, delay(330000).then(() => 'running')]);
		clearInterval(pinger);
		const seconds = Math.round((Date.now() - start) / 1000);
		trace['idle exit'] = { code, inWindow: seconds >= 299 && seconds <= 305 };
		trace['idle xml'] = await readFile(join(dir, stem, 'idle.xml'), 'utf8').catch(error => error.code);
		trace['idle output'] = daemon.output();
		if (code === 'running') { daemon.raise(15); await daemon.exited; }
	}
	peer.close();
	session.bus.raise(15);
	await session.bus.exited;
	return trace;
}

let failed = false;
try {
	const expected = await run('wasm');
	const actual = await run('native');
	let failures = 0;
	const keys = Object.keys(expected);
	for (const key of keys) {
		try { assert.deepEqual(actual[key], expected[key]); }
		catch {
			failures++;
			console.log('FAIL ' + key + '\n  wasm   ' + JSON.stringify(expected[key]) + '\n  native ' + JSON.stringify(actual[key]));
		}
	}
	console.log((keys.length - failures) + '/' + keys.length + ' main () observations on ' + busMode + ' bus' + (idle ? ' with idle shutdown' : ''));
	if (failures) failed = true;
} finally {
	await rm(tmp, { recursive: true, force: true });
}
// Emscripten sets process.exitCode to the wasm bus exit status (143 after SIGTERM).
process.exit(failed ? 1 : 0);
