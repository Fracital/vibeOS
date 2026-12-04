// libxfce4session-client D-Bus backend: a recording fake bus that plays the
// session manager, then the real JS xfce4-session D-Bus handlers
// (src/xfce/session/xfsm-dbus.ts) on the JS GDBus daemon, reached through
// the platform NativeBus.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
	XfceSessionClient,
	XfceSessionClientExit,
	XfceSessionClientPriority,
	XfceSessionClientState,
	xfceSessionClientGetOptionGroup,
} from '../../xfce-session-client.ts';

const SM = 'org.xfce.SessionManager';
const SM_PATH = '/org/xfce/SessionManager';
const MANAGER = 'org.xfce.Session.Manager';
const CLIENT = 'org.xfce.Session.Client';
const CLIENT2 = 'org.xfce.Session.Client2';
const DBUS = 'org.freedesktop.DBus';
const DESKTOP_FILE = '/usr/share/xfce4/applications/xfdesktop.desktop';
// xfdesktop 37729c47 src/xfdesktop.desktop.in, untranslated
const DESKTOP_ENTRY = '[Desktop Entry]\nVersion=1.0\nName=Xfce Desktop Manager\n' +
	'Comment=Displays desktop background, menu, and icons\nExec=xfdesktop\nIcon=org.xfce.xfdesktop\n' +
	'Terminal=false\nType=Application\nCategories=XFCE;GTK;\nOnlyShowIn=\n';

// the library's DBG and g_debug lines (state changes) would drown the report
console.debug = () => {};

const remote = (name, message) => Object.assign(new Error(message), { name });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function waitFor(predicate, what, timeout = 2000) {
	const end = Date.now() + timeout;
	while (!predicate()) {
		if (Date.now() > end) throw new Error('timed out waiting for ' + what);
		await new Promise(resolve => setTimeout(resolve, 2));
	}
}

function fakeFs(files) {
	const encoder = new TextEncoder();
	return {
		async readFile(path) {
			if (!files.has(path)) throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
			return encoder.encode(files.get(path));
		},
		async stat(path) {
			if (!files.has(path)) throw Object.assign(new Error('ENOENT: ' + path), { code: 'ENOENT' });
			return { size: files.get(path).length, mtime: null, directory: false, kind: 'regular' };
		},
		async mkdir() {},
	};
}

// the process every client of these tests belongs to (getpid)
const PID = 42;
function services(bus, extra = {}) {
	return {
		bus,
		env: { HOME: '/home/user', USER: 'user', LANG: 'C', PWD: '/home/user' },
		fs: fakeFs(new Map([[DESKTOP_FILE, DESKTOP_ENTRY]])),
		prgname: 'xfdesktop',
		pid: PID,
		...extra,
	};
}

// A session bus with dbus-daemon's StartServiceByName and GetNameOwner
// replies, and a session manager whose methods the test supplies.
class FakeBus {
	constructor() {
		this.calls = [];
		this.subscriptions = new Set();
		this.owners = new Map();
		this.methods = new Map();
		this.startError = null;
	}
	setOwner(name, unique) {
		const old = this.owners.get(name) ?? '';
		if (unique) this.owners.set(name, unique);
		else this.owners.delete(name);
		this.deliver({ sender: DBUS, path: '/org/freedesktop/DBus', interfaceName: DBUS, member: 'NameOwnerChanged', signature: 'sss', args: [name, old, unique ?? ''] });
	}
	async call(destination, path, interfaceName, member, signature, args) {
		this.calls.push({ destination, path, interfaceName, member, signature, args: structuredClone(args) });
		await Promise.resolve();
		if (destination === DBUS) {
			if (member === 'StartServiceByName') {
				if (this.startError) throw this.startError;
				if (this.owners.has(args[0])) return [2];
				throw remote(DBUS + '.Error.ServiceUnknown', 'The name ' + args[0] + ' was not provided by any .service files');
			}
			if (member === 'GetNameOwner') {
				const owner = this.owners.get(args[0]);
				if (!owner) throw remote(DBUS + '.Error.NameHasNoOwner', "Could not get owner of name '" + args[0] + "': no such name");
				return [owner];
			}
		}
		const owner = destination.startsWith(':') ? destination : this.owners.get(destination);
		if (!owner) throw remote(DBUS + '.Error.ServiceUnknown', 'The name ' + destination + ' was not provided by any .service files');
		const method = this.methods.get(interfaceName + '.' + member);
		if (!method) throw remote(DBUS + '.Error.UnknownMethod', 'No such interface "' + interfaceName + '" with method "' + member + '"');
		return method(args, path);
	}
	subscribe(match, callback) {
		const record = { match, callback };
		this.subscriptions.add(record);
		return () => this.subscriptions.delete(record);
	}
	deliver(signal) {
		for (const { match, callback } of [...this.subscriptions]) {
			if (match.sender && signal.sender !== match.sender && signal.sender !== this.owners.get(match.sender)) continue;
			if (match.path && match.path !== signal.path) continue;
			if (match.interfaceName && match.interfaceName !== signal.interfaceName) continue;
			if (match.member && match.member !== signal.member) continue;
			callback(signal);
		}
	}
	exportObject() { throw new Error('not used'); }
	emitSignal() {}
	async requestName() {}
	async releaseName() {}
	members() {
		return this.calls.map(call => call.member);
	}
}

// The session manager half the fake bus plays: RegisterClient2 and the
// client methods, recording what the client sets.
function fakeSessionManager(bus, options = {}) {
	const sm = { unique: ':1.7', path: '/org/xfce/SessionClients/fake_0', properties: new Map(), responses: [], saved: [], requests: [] };
	bus.setOwner(SM, sm.unique);
	if (!options.lacksClient2) {
		bus.methods.set(MANAGER + '.RegisterClient2', ([id]) => [id || options.generatedId || 'generated-id', sm.path, Boolean(options.resumed)]);
	}
	bus.methods.set(MANAGER + '.RegisterClient', ([, id]) => { sm.registeredId = id; return [sm.path]; });
	bus.methods.set(MANAGER + '.UnregisterClient', ([path]) => {
		if (path !== sm.path) throw remote('org.xfce.SessionManager.Error.General', "Client with id of '" + path + "' was not found");
		sm.unregistered = true;
		return [];
	});
	for (const member of ['Logout', 'Shutdown', 'Restart']) bus.methods.set(MANAGER + '.' + member, args => { sm.requests.push([member, ...args]); return []; });
	bus.methods.set(CLIENT + '.GetID', () => [options.getId ?? sm.registeredId]);
	bus.methods.set(CLIENT + '.SetSmProperties', ([entries]) => { for (const [name, value] of entries) sm.properties.set(name, value); return []; });
	bus.methods.set(CLIENT + '.DeleteSmProperties', ([names]) => { for (const name of names) sm.properties.delete(name); return []; });
	bus.methods.set(CLIENT + '.EndSessionResponse', args => { sm.responses.push(args); return []; });
	bus.methods.set(CLIENT2 + '.StateSaved', args => { sm.saved.push(args); return []; });
	sm.signal = (interfaceName, member, signature = '', args = []) =>
		bus.deliver({ sender: sm.unique, path: sm.path, interfaceName, member, signature, args });
	return sm;
}

afterEach(() => {
	for (let client = XfceSessionClient.get(PID); client; client = XfceSessionClient.get(PID)) client.dispose();
});

describe('XfceSessionClient on a recording bus', () => {
	test('connect makes the proxy and registration calls of the C backend, in order', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		xfceSessionClientGetOptionGroup(['xfdesktop'], PID);
		const client = new XfceSessionClient(services(bus));
		await client.setRestartStyle('immediately');
		await client.setPriority(XfceSessionClientPriority.Desktop);
		await client.setDesktopFile(DESKTOP_FILE);
		assert.deepEqual(bus.calls, [], 'no proxy exists before connect');

		const result = await client.connectToSessionManager();
		assert.deepEqual(result, { ok: true });
		assert.deepEqual(bus.calls.map(call => [call.interfaceName, call.member, call.path]), [
			[DBUS, 'StartServiceByName', '/org/freedesktop/DBus'],
			[DBUS, 'GetNameOwner', '/org/freedesktop/DBus'],
			[DBUS + '.Properties', 'GetAll', SM_PATH],
			[MANAGER, 'RegisterClient2', SM_PATH],
			[DBUS, 'StartServiceByName', '/org/freedesktop/DBus'],
			[DBUS, 'GetNameOwner', '/org/freedesktop/DBus'],
			[DBUS + '.Properties', 'GetAll', sm.path],
			[DBUS, 'StartServiceByName', '/org/freedesktop/DBus'],
			[DBUS, 'GetNameOwner', '/org/freedesktop/DBus'],
			[DBUS + '.Properties', 'GetAll', sm.path],
			[CLIENT, 'SetSmProperties', sm.path],
		]);
		// calls go to the unique owner once the proxy knows it
		assert.equal(bus.calls[3].destination, sm.unique);
		assert.deepEqual(bus.calls[3].args, ['']);
		assert.deepEqual(bus.calls.at(-1).args[0], [
			['UserID', { signature: 's', value: 'user' }],
			['RestartStyleHint', { signature: 'y', value: 2 }],
			['ProcessID', { signature: 's', value: '42' }],
			['CurrentDirectory', { signature: 's', value: '/home/user' }],
			['_GSM_Priority', { signature: 'y', value: 35 }],
			['Program', { signature: 's', value: 'xfdesktop' }],
			['_GSM_DesktopFile', { signature: 's', value: DESKTOP_FILE }],
			['CloneCommand', { signature: 'as', value: ['xfdesktop'] }],
			['RestartCommand', { signature: 'as', value: ['xfdesktop', '--sm-client-id', 'generated-id'] }],
		]);
		assert.equal(client.getClientId(), 'generated-id');
		assert.equal(client.isConnected(), true);
		assert.equal(client.isResumed(), false);
		assert.equal(client.getState(), XfceSessionClientState.Idle);
	});

	test('setters after connect send one SM property each, and commands go out as a set', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		assert.equal((await client.connectToSessionManager()).ok, true);
		const notified = [];
		client.connect('notify::priority', () => notified.push('priority'));
		bus.calls.length = 0;
		await client.setPriority(40);
		await client.setPriority(40);
		await client.setCurrentDirectory(null);
		await client.setCurrentDirectory('/tmp');
		await client.setRestartCommand(['xfdesktop', '--sm-client-id=old']);
		assert.deepEqual(notified, ['priority']);
		assert.deepEqual(bus.calls.map(call => [call.member, call.args]), [
			['SetSmProperties', [[['_GSM_Priority', { signature: 'y', value: 40 }]]]],
			['SetSmProperties', [[['CurrentDirectory', { signature: 's', value: '/tmp' }]]]],
			['DeleteSmProperties', [['DiscardCommand']]],
			['SetSmProperties', [[
				['CloneCommand', { signature: 'as', value: ['xfdesktop'] }],
				['RestartCommand', { signature: 'as', value: ['xfdesktop', '--sm-client-id', 'generated-id'] }],
			]]],
		]);
		assert.deepEqual(sm.properties.get('RestartCommand').value, ['xfdesktop', '--sm-client-id', 'generated-id']);
	});

	test('an SM without RegisterClient2 gets RegisterClient with the app id, then GetID', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus, { lacksClient2: true, getId: 'resumed-id' });
		const group = xfceSessionClientGetOptionGroup(['xfdesktop', '--sm-client-id', 'resumed-id'], PID);
		assert.deepEqual(group.parse(['xfdesktop', '--sm-client-id', 'resumed-id']), ['xfdesktop']);
		const client = new XfceSessionClient(services(bus));
		await client.setDesktopFile(DESKTOP_FILE);
		assert.equal(client.getClientId(), 'resumed-id');
		assert.deepEqual(await client.connectToSessionManager(), { ok: true });
		const members = bus.members();
		assert.deepEqual(members.filter(m => m.startsWith('Register') || m === 'GetID'), ['RegisterClient2', 'RegisterClient', 'GetID']);
		assert.equal(sm.registeredId, 'resumed-id');
		assert.deepEqual(bus.calls.find(call => call.member === 'RegisterClient').args, ['xfdesktop', 'resumed-id']);
		// no Client2 proxy: one GetAll for the manager and one for the client
		assert.equal(members.filter(m => m === 'GetAll').length, 2);
		assert.equal(client.isResumed(), true);
	});

	test('RegisterClient with no client id and no desktop file sends a random UUID', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus, { lacksClient2: true, getId: 'assigned' });
		const client = new XfceSessionClient(services(bus));
		assert.deepEqual(await client.connectToSessionManager(), { ok: true });
		const [appId, id] = bus.calls.find(call => call.member === 'RegisterClient').args;
		assert.equal(appId, '');
		assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		assert.equal(sm.registeredId, id);
		assert.equal(client.getClientId(), 'assigned');
		assert.equal(client.isResumed(), false);
	});

	test('with no owner of org.xfce.SessionManager, connect fails with the GDBus error and does not retry', async () => {
		const bus = new FakeBus();
		const client = new XfceSessionClient(services(bus));
		await client.setAutoReconnectInterval(5);
		const result = await client.connectToSessionManager();
		assert.equal(result.ok, false);
		assert.equal(result.error, 'GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name org.xfce.SessionManager was not provided by any .service files');
		assert.deepEqual(bus.members(), ['StartServiceByName', 'GetNameOwner', 'RegisterClient2']);
		assert.equal(client.getState(), XfceSessionClientState.Disconnected);
		assert.equal(client.isConnected(), false);
		await new Promise(resolve => setTimeout(resolve, 30));
		assert.equal(bus.calls.length, 3, 'a failed connect starts no auto-reconnect');
		// no manager proxy: request_shutdown and disconnect send nothing
		await client.requestShutdown('ask');
		await client.disconnectFromSessionManager();
		assert.equal(bus.calls.length, 3);
	});

	test('a proxy init error is prefixed the way GLib prefixes StartServiceByName failures', async () => {
		const bus = new FakeBus();
		bus.startError = remote(DBUS + '.Error.AccessDenied', 'denied');
		const client = new XfceSessionClient(services(bus));
		assert.deepEqual(await client.connectToSessionManager(), {
			ok: false,
			error: 'Error calling StartServiceByName for org.xfce.SessionManager: GDBus.Error:org.freedesktop.DBus.Error.AccessDenied: denied',
		});
	});

	test('QueryEndSession asks quit-requested; TRUE cancels with the desktop file name', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.setDesktopFile(DESKTOP_FILE);
		await client.connectToSessionManager();
		const handlers = [];
		client.connect('quit-requested', () => { handlers.push('first'); return true; });
		client.connect('quit-requested', () => { handlers.push('second'); return false; });
		sm.signal(CLIENT, 'QueryEndSession', 'u', [1]);
		await waitFor(() => sm.responses.length === 1, 'EndSessionResponse');
		assert.deepEqual(handlers, ['first'], 'the true-handled accumulator stops the emission');
		assert.deepEqual(sm.responses[0], [false, "Application 'Xfce Desktop Manager' cancelled logout"]);

		// a forced end session (mode 0) does not ask
		sm.signal(CLIENT, 'QueryEndSession', 'u', [0]);
		await waitFor(() => sm.responses.length === 2, 'second EndSessionResponse');
		assert.deepEqual(handlers, ['first']);
		assert.deepEqual(sm.responses[1], [true, '']);
	});

	test('without a desktop file the cancel reason names the program', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.connectToSessionManager();
		client.connect('quit-requested', () => true);
		sm.signal(CLIENT, 'QueryEndSession', 'u', [1]);
		await waitFor(() => sm.responses.length === 1, 'EndSessionResponse');
		assert.deepEqual(sm.responses[0], [false, "Application 'xfdesktop' cancelled logout"]);
	});

	test('CancelEndSession emits quit-cancelled only after quit-requested', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.connectToSessionManager();
		const events = [];
		client.connect('quit-requested', () => { events.push('quit-requested'); return false; });
		client.connect('quit-cancelled', () => events.push('quit-cancelled'));
		sm.signal(CLIENT, 'QueryEndSession', 'u', [0]);
		sm.signal(CLIENT, 'CancelEndSession');
		await waitFor(() => sm.responses.length === 1, 'response');
		await tick();
		assert.deepEqual(events, []);
		sm.signal(CLIENT, 'QueryEndSession', 'u', [1]);
		sm.signal(CLIENT, 'CancelEndSession');
		sm.signal(CLIENT, 'CancelEndSession');
		await waitFor(() => events.length === 2, 'quit-cancelled');
		await tick();
		assert.deepEqual(events, ['quit-requested', 'quit-cancelled']);
		assert.equal(client.getState(), XfceSessionClientState.Idle);
	});

	test('EndSession saves state, freezes and answers; RequestSaveState answers StateSaved', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.connectToSessionManager();
		let saves = 0;
		client.connect('save-state', () => { saves++; });
		sm.signal(CLIENT2, 'RequestSaveState');
		await waitFor(() => sm.saved.length === 1, 'StateSaved');
		assert.deepEqual(sm.saved[0], [true]);
		assert.equal(client.getState(), XfceSessionClientState.Idle);
		sm.signal(CLIENT, 'EndSession', 'u', [1]);
		await waitFor(() => sm.responses.length === 1, 'EndSessionResponse');
		assert.deepEqual(sm.responses[0], [true, '']);
		assert.equal(saves, 2);
		assert.equal(client.getState(), XfceSessionClientState.Frozen);
	});

	test('signals from another sender or with the wrong signature are dropped', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.connectToSessionManager();
		bus.deliver({ sender: ':1.99', path: sm.path, interfaceName: CLIENT, member: 'QueryEndSession', signature: 'u', args: [1] });
		sm.signal(CLIENT, 'QueryEndSession', 's', ['1']);
		await tick();
		await tick();
		assert.deepEqual(sm.responses, []);
	});

	test('Stop emits quit, or calls exit (0) when nothing handles quit', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const exits = [];
		const client = new XfceSessionClient(services(bus, { exit: status => exits.push(status) }));
		await client.connectToSessionManager();
		sm.signal(CLIENT, 'Stop');
		await waitFor(() => exits.length === 1, 'exit');
		assert.deepEqual(exits, [0]);
		assert.equal(client.getState(), XfceSessionClientState.Frozen);

		let quits = 0;
		client.connect('quit', () => { quits++; });
		sm.signal(CLIENT, 'Stop');
		await waitFor(() => quits === 1, 'quit');
		assert.deepEqual(exits, [0]);
	});

	test('Stop without services.exit reports XfceSessionClientExit', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const reported = [];
		const client = new XfceSessionClient(services(bus, { reportError: error => reported.push(error) }));
		await client.connectToSessionManager();
		sm.signal(CLIENT, 'Stop');
		await waitFor(() => reported.length === 1, 'report');
		assert.ok(reported[0] instanceof XfceSessionClientExit);
		assert.equal(reported[0].status, 0);
	});

	test('request_shutdown maps each hint to Logout, Shutdown or Restart', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.connectToSessionManager();
		for (const hint of ['ask', 'logout', 'halt', 'reboot']) await client.requestShutdown(hint);
		assert.deepEqual(sm.requests, [['Logout', true, true], ['Logout', false, true], ['Shutdown', true], ['Restart', true]]);
	});

	test('discard sets RestartStyleHint to RestartNever, unregisters and clears the client id', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.connectToSessionManager();
		bus.calls.length = 0;
		await client.discard();
		assert.deepEqual(bus.calls.map(call => [call.member, call.args]), [
			['SetSmProperties', [[['RestartStyleHint', { signature: 'y', value: 3 }]]]],
			['UnregisterClient', [sm.path]],
		]);
		assert.equal(sm.unregistered, true);
		assert.equal(client.getClientId(), null);
		assert.equal(client.isConnected(), false);
		assert.equal(client.getState(), XfceSessionClientState.Disconnected);
	});

	test('losing the SM name tears down, retries on the auto-reconnect interval, and reconnects', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.setAutoReconnectInterval(5);
		await client.connectToSessionManager();
		bus.setOwner(SM, null);
		await waitFor(() => client.getState() === XfceSessionClientState.Disconnected, 'teardown');
		assert.equal(client.isConnected(), false);
		const before = bus.members().filter(m => m === 'RegisterClient2').length;
		await waitFor(() => bus.members().filter(m => m === 'RegisterClient2').length >= before + 2, 'two failed retries');
		bus.setOwner(SM, sm.unique);
		await waitFor(() => client.isConnected(), 'reconnect');
		const registrations = bus.calls.filter(call => call.member === 'RegisterClient2');
		assert.deepEqual(registrations.at(-1).args, ['generated-id'], 'the reconnect keeps the client id');
	});

	test('Replaced disconnects; the replaced handler decides whether to reconnect', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const client = new XfceSessionClient(services(bus));
		await client.connectToSessionManager();
		let answer = false;
		const replaced = [];
		client.connect('replaced', () => { replaced.push(answer); return answer; });
		sm.signal(CLIENT2, 'Replaced');
		await waitFor(() => sm.unregistered === true && replaced.length === 1, 'UnregisterClient');
		assert.deepEqual(replaced, [false]);
		assert.equal(client.isConnected(), false);
		assert.equal(client.getClientId(), 'generated-id');

		await client.connectToSessionManager();
		answer = true;
		sm.signal(CLIENT2, 'Replaced');
		await waitFor(() => replaced.length === 2 && client.isConnected(), 'reconnect');
		const registrations = bus.calls.filter(call => call.member === 'RegisterClient2');
		assert.deepEqual(registrations.at(-1).args, [''], 'a replaced client reconnects with a fresh id');
	});

	test('--sm-client-disable makes connect succeed without touching the bus', async () => {
		const bus = new FakeBus();
		const argv = ['xfdesktop', '--sm-client-disable'];
		xfceSessionClientGetOptionGroup(argv, PID).parse(argv);
		const client = new XfceSessionClient(services(bus));
		assert.deepEqual(await client.connectToSessionManager(), { ok: true });
		await client.requestShutdown('ask');
		await client.discard();
		assert.deepEqual(bus.calls, []);
	});

	test('parse_argv: a relative argv0 gets the cwd, and the clone command loses the client id', async () => {
		const bus = new FakeBus();
		const client = XfceSessionClient.newWithArgv(services(bus, { cwd: '/opt' }),
			['./bin/xfdesktop', '--sm-client-id', 'abc', '-Q'], 'immediately', XfceSessionClientPriority.Desktop);
		assert.equal(client.getClientId(), 'abc');
		assert.equal(client.getRestartStyle(), 'immediately');
		assert.equal(client.getPriority(), 35);
		assert.deepEqual(client.getRestartCommand(), ['/opt/./bin/xfdesktop', '--sm-client-id', 'abc', '-Q']);
		assert.deepEqual(client.getCloneCommand(), ['/opt/./bin/xfdesktop', '-Q']);
		const sm = fakeSessionManager(bus);
		await client.connectToSessionManager();
		assert.deepEqual(sm.properties.get('RestartCommand').value, ['/opt/./bin/xfdesktop', '-Q', '--sm-client-id', 'abc']);
		assert.deepEqual(sm.properties.get('CloneCommand').value, ['/opt/./bin/xfdesktop', '-Q']);
	});

	test('xfce_session_client_new is a reference-counted singleton', () => {
		const bus = new FakeBus();
		const first = new XfceSessionClient(services(bus));
		const second = new XfceSessionClient(services(bus));
		assert.equal(first, second);
		assert.equal(XfceSessionClient.get(PID), first);
		first.dispose();
		assert.equal(XfceSessionClient.get(PID), first);
		second.dispose();
		assert.equal(XfceSessionClient.get(PID), null);
		assert.notEqual(new XfceSessionClient(services(bus)), first);
	});

	// Every JS port process shares the port worker's one module instance
	// (src/vgtk/platform/worker.ts), so session_client_singleton and
	// startup_options are per process there, as they are per address space
	// in C. Before, Thunar --daemon got xfdesktop's client and ID.
	test('two processes in one module get their own client, options and ID', async () => {
		const bus = new FakeBus();
		const sm = fakeSessionManager(bus);
		const ids = new Map();
		bus.methods.set(MANAGER + '.RegisterClient2', ([id]) => {
			const next = id || 'generated-' + (ids.size + 1);
			ids.set(next, true);
			return [next, sm.path + '_' + next, Boolean(id)];
		});
		const restart = new Map();
		bus.methods.set(CLIENT + '.SetSmProperties', ([entries], path) => {
			for (const [name, value] of entries) if (name === 'RestartCommand') restart.set(path, value.value);
			return [];
		});
		xfceSessionClientGetOptionGroup(['xfdesktop'], 101);
		xfceSessionClientGetOptionGroup(['Thunar', '--sm-client-id', 'thunar-old', '--daemon'], 102).parse(['Thunar', '--sm-client-id', 'thunar-old', '--daemon']);
		const desktop = new XfceSessionClient(services(bus, { pid: 101 }));
		const thunar = new XfceSessionClient(services(bus, { pid: 102, prgname: 'Thunar' }));
		try {
			assert.notEqual(desktop, thunar);
			assert.equal(XfceSessionClient.get(101), desktop);
			assert.equal(XfceSessionClient.get(102), thunar);
			assert.equal(XfceSessionClient.get(PID), null);
			assert.deepEqual(await desktop.connectToSessionManager(), { ok: true });
			assert.deepEqual(await thunar.connectToSessionManager(), { ok: true });
			assert.equal(desktop.getClientId(), 'generated-1');
			assert.equal(thunar.getClientId(), 'thunar-old');
			assert.deepEqual(restart.get(sm.path + '_generated-1'), ['xfdesktop', '--sm-client-id', 'generated-1']);
			// command_with_client_id appends the ID to the process's own argv
			assert.deepEqual(restart.get(sm.path + '_thunar-old'), ['Thunar', '--daemon', '--sm-client-id', 'thunar-old']);
			// --sm-client-disable in one process leaves the other connected
			xfceSessionClientGetOptionGroup(['xfdesktop', '--sm-client-disable'], 103).parse(['xfdesktop', '--sm-client-disable']);
			const disabled = new XfceSessionClient(services(bus, { pid: 103 }));
			try {
				const before = bus.calls.length;
				assert.deepEqual(await disabled.connectToSessionManager(), { ok: true });
				assert.equal(bus.calls.length, before, 'a disabled client makes no calls');
				assert.equal(disabled.isConnected(), false);
			} finally { disabled.dispose(); }
			// the last unref of one process resets only that process
			desktop.dispose();
			assert.equal(XfceSessionClient.get(101), null);
			assert.equal(XfceSessionClient.get(102), thunar);
			assert.equal(thunar.isConnected(), true);
		} finally {
			XfceSessionClient.get(101)?.dispose();
			thunar.dispose();
		}
	});

	test('set_desktop_file resolves a relative name in XDG_DATA_DIRS and rejects files without a Desktop Entry group', async () => {
		const bus = new FakeBus();
		const files = new Map([
			['/usr/local/share/applications/xfdesktop.desktop', DESKTOP_ENTRY],
			['/tmp/broken.desktop', 'Name=broken\n'],
		]);
		const names = [];
		const icons = [];
		const client = new XfceSessionClient(services(bus, {
			env: { HOME: '/home/user', XDG_DATA_DIRS: '/usr/local/share:/usr/share' },
			fs: fakeFs(files),
			applicationName: { get: () => names.at(-1) ?? null, set: name => names.push(name) },
			defaultIcon: { has: () => icons.length > 0, setName: name => icons.push(name), setFromFile: path => icons.push('file:' + path) },
		}));
		const warn = console.warn;
		const warnings = [];
		console.warn = message => warnings.push(message);
		try {
			await client.setDesktopFile('/tmp/broken.desktop');
			await client.setDesktopFile('missing.desktop');
		} finally { console.warn = warn; }
		assert.deepEqual(warnings, ['File "/tmp/broken.desktop" is not a valid .desktop file', 'Cannot find file "missing.desktop" in the standard search path']);
		assert.equal(client.getProperty('desktop-file'), null);
		await client.setDesktopFile('xfdesktop.desktop');
		assert.equal(client.getProperty('desktop-file'), '/usr/local/share/applications/xfdesktop.desktop');
		assert.deepEqual(names, ['Xfce Desktop Manager']);
		assert.deepEqual(icons, ['org.xfce.xfdesktop']);
		assert.deepEqual(client.getCloneCommand(), ['xfdesktop']);
	});
});

// The real JS session manager. test-models.sh compiles only what the
// xfdesktop roots import, so its D-Bus handlers and the platform NativeBus
// are compiled here into the same output tree when missing or stale.
const outRoot = new URL('../../../../', import.meta.url);
const repoRoot = process.cwd();
const interopRoots = ['xfce/session/xfsm-dbus', 'xfce/session/xfsm-manager', 'xfce/session/xfsm-client', 'vgtk/platform/bus'];
function compileInterop() {
	const stale = interopRoots.some(root => {
		const output = fileURLToPath(new URL(root + '.js', outRoot));
		// template literals keep test-models.sh from rewriting these paths to .js
		return !existsSync(output) || statSync(output).mtimeMs < statSync(join(repoRoot, `src/${root}.ts`)).mtimeMs;
	});
	if (!stale) return;
	execFileSync(join(repoRoot, 'node_modules/.bin/tsc'), [
		'--strict', '--target', 'ES2022', '--module', 'CommonJS', '--moduleResolution', 'Node',
		'--rewriteRelativeImportExtensions', '--skipLibCheck', '--outDir', fileURLToPath(outRoot), '--rootDir', 'src',
		...interopRoots.map(root => `src/${root}.ts`),
	], { cwd: repoRoot, stdio: 'inherit' });
}
compileInterop();
const load = async url => { const module = await import(url); return module.default ?? module; };
const { XfsmDbus } = await load(new URL('xfce/session/xfsm-dbus.js', outRoot));
const { XfsmManager, ManagerState } = await load(new URL('xfce/session/xfsm-manager.js', outRoot));
const { NativeBus } = await load(new URL('vgtk/platform/bus.js', outRoot));
const dbusWasm = pathToFileURL(join(repoRoot, 'wasm/xfce/dbus-wasm') + '/');
const { DBusClient } = await import(new URL('dbus-js-client.mjs', dbusWasm));
const { GDBusDaemon } = await import(new URL('gdbus-daemon.mjs', dbusWasm));
const { DBusWasmRouter } = await import(new URL('dbus-wasm-host.mjs', dbusWasm));
const { readBody } = await import(new URL('dbus-wire.mjs', dbusWasm));

async function sessionBus() {
	const router = new DBusWasmRouter();
	const daemon = new GDBusDaemon();
	router.registerBus('session', socket => daemon.accept(socket));
	const peers = [];
	return {
		router,
		async peer() {
			const peer = await DBusClient.connect(router);
			peers.push(peer);
			return peer;
		},
		async nativeBus() {
			const bus = new NativeBus(await this.peer(), readBody);
			await bus.initialize();
			return bus;
		},
		close() {
			for (const peer of peers) peer.close();
			daemon.close();
		},
	};
}

// xfce4-session's D-Bus side as session-runtime.ts wires it.
async function startSessionManager(bus) {
	const owner = await bus.peer();
	const events = [];
	let daemon;
	const manager = new XfsmManager({
		pid: 1,
		clientRegistered: client => daemon.clientRegistered(client),
		finalized: client => daemon.clientFinalized(client),
		stateChanged: (client, old, state) => daemon.clientStateChanged(client, old, state),
		stateChangedManager: (state, old) => daemon.managerStateChanged(state, old),
		propertyChanged: (client, name, deleted) => daemon.propertyChanged(client, name, deleted),
		quit: type => events.push(['quit', type]),
	});
	const actions = { capabilities: async () => ({}), invoke: async () => {} };
	daemon = new XfsmDbus(owner, manager, readBody, {
		actions,
		env: () => ({}),
		logout: async (prompt, save) => { events.push(['logout', prompt, save]); },
		shutdown: async (type, save) => { events.push([type, save]); },
		checkpoint: name => events.push(['checkpoint', name]),
		report: error => events.push(['error', error]),
	});
	await daemon.start();
	manager.signalStartupDone();
	return {
		manager, daemon, events,
		client: () => manager.runningClients[0],
		async stop() {
			manager.dispose();
			await daemon.dispose();
		},
	};
}

describe('XfceSessionClient against the JS xfce4-session D-Bus handlers', () => {
	// The client goes first, so its proxies unsubscribe while the bus is open.
	function cleanup(t, sm, bus) {
		t.after(async () => {
			XfceSessionClient.get(PID)?.dispose();
			// lets the proxies' RemoveMatch replies arrive before the peers close
			await new Promise(resolve => setTimeout(resolve, 20));
			await sm().stop();
			bus.close();
		});
	}

	async function connected(t, extra = {}) {
		const bus = await sessionBus();
		const sm = await startSessionManager(bus);
		cleanup(t, () => sm, bus);
		xfceSessionClientGetOptionGroup(['xfdesktop'], PID);
		const client = new XfceSessionClient(services(await bus.nativeBus(), extra));
		await client.setRestartStyle('immediately');
		await client.setPriority(XfceSessionClientPriority.Desktop);
		await client.setDesktopFile(DESKTOP_FILE);
		assert.deepEqual(await client.connectToSessionManager(), { ok: true });
		return { bus, sm, client };
	}

	test('registration leaves the SM properties xfdesktop sets', async t => {
		const { sm, client } = await connected(t);
		assert.equal(sm.manager.runningClients.length, 1);
		const server = sm.client();
		assert.equal(server.client2, true);
		assert.equal(server.id, client.getClientId());
		const props = server.properties;
		assert.equal(props.get('RestartStyleHint'), 2);
		assert.equal(props.get('_GSM_Priority'), 35);
		assert.equal(props.getString('_GSM_DesktopFile'), DESKTOP_FILE);
		assert.equal(props.getString('Program'), 'xfdesktop');
		assert.equal(props.getString('UserID'), 'user');
		assert.equal(props.getString('ProcessID'), '42');
		assert.equal(props.getString('CurrentDirectory'), '/home/user');
		assert.deepEqual(props.getStrv('CloneCommand'), ['xfdesktop']);
		assert.deepEqual(props.getStrv('RestartCommand'), ['xfdesktop', '--sm-client-id', client.getClientId()]);
		assert.equal(client.isConnected(), true);
		await client.setPriority(40);
		assert.equal(props.get('_GSM_Priority'), 40);
	});

	test('a checkpoint runs save-state and StateSaved', async t => {
		const { sm, client } = await connected(t);
		let saves = 0;
		client.connect('save-state', () => { saves++; });
		sm.manager.saveYourselfGlobal({ saveType: 2, shutdown: false, interactStyle: 0, fast: false }, 'logout', true);
		assert.equal(sm.manager.state, ManagerState.Checkpoint);
		// the SM completes on the StateSaved call; the client goes idle on its reply
		await waitFor(() => sm.manager.state === ManagerState.Idle && client.getState() === XfceSessionClientState.Idle, 'checkpoint completion');
		assert.equal(saves, 1);
	});

	test('a logout runs QueryEndSession, the save round and EndSession to the quit', async t => {
		const { sm, client } = await connected(t);
		const events = [];
		client.connect('quit-requested', () => { events.push('quit-requested'); return false; });
		client.connect('save-state', () => events.push('save-state'));
		client.connect('quit', () => events.push('quit'));
		sm.manager.saveYourselfGlobal({ saveType: 2, shutdown: true, interactStyle: 2, fast: false }, 'logout', true);
		// phase 2 closes the D-Bus client with force, which sends Stop
		await waitFor(() => sm.events.some(event => event[0] === 'quit') && events.includes('quit'), 'session quit');
		assert.deepEqual(sm.events, [['quit', 'logout']]);
		assert.deepEqual(events, ['quit-requested', 'save-state', 'save-state', 'quit']);
		assert.equal(client.getState(), XfceSessionClientState.Frozen);
	});

	test('Terminate sends Stop, which emits quit', async t => {
		const { sm, client } = await connected(t);
		let quits = 0;
		client.connect('quit', () => { quits++; });
		assert.equal(sm.manager.terminateClient(sm.client()), true);
		await waitFor(() => quits === 1, 'quit');
		assert.equal(client.getState(), XfceSessionClientState.Frozen);
	});

	test('request_shutdown reaches the SM Logout, Shutdown and Restart handlers', async t => {
		const { sm, client } = await connected(t);
		const expected = [['logout', true, true], ['logout', false, true], ['shutdown', true], ['restart', true]];
		const hints = ['ask', 'logout', 'halt', 'reboot'];
		for (let i = 0; i < hints.length; i++) {
			await client.requestShutdown(hints[i]);
			await waitFor(() => sm.events.length === i + 1, hints[i]);
		}
		assert.deepEqual(sm.events, expected);
	});

	test('another instance registering the same id replaces this client', async t => {
		const { bus, sm, client } = await connected(t);
		const id = client.getClientId();
		const replaced = [];
		client.connect('replaced', () => { replaced.push(id); return false; });
		const other = await bus.peer();
		const [, path, resumed] = await other.call({ destination: SM, path: SM_PATH, interface: MANAGER, member: 'RegisterClient2', signature: 's', values: [id] });
		assert.equal(resumed, true);
		await waitFor(() => replaced.length === 1 && client.getState() === XfceSessionClientState.Disconnected, 'replaced');
		assert.equal(client.isConnected(), false);
		assert.equal(sm.manager.runningClients.length, 1);
		assert.equal(sm.client().objectPath, path);
	});

	test('a replaced client whose handler returns TRUE registers again with a fresh id', async t => {
		const { bus, sm, client } = await connected(t);
		const id = client.getClientId();
		client.connect('replaced', () => true);
		const other = await bus.peer();
		await other.call({ destination: SM, path: SM_PATH, interface: MANAGER, member: 'RegisterClient2', signature: 's', values: [id] });
		await waitFor(() => sm.manager.runningClients.length === 2 && client.getState() === XfceSessionClientState.Idle, 'second registration');
		assert.notEqual(client.getClientId(), id);
		assert.ok(sm.manager.runningClients.some(server => server.id === client.getClientId()));
	});

	test('discard removes the client from the session', async t => {
		const { sm, client } = await connected(t);
		const server = sm.client();
		await client.discard();
		assert.equal(sm.manager.runningClients.length, 0);
		assert.equal(server.state, 7, 'the SM client is disconnected');
		assert.equal(client.getClientId(), null);
		assert.equal(client.isConnected(), false);
	});

	test('when the SM leaves the bus the client reconnects to the next one', async t => {
		const bus = await sessionBus();
		let sm = await startSessionManager(bus);
		cleanup(t, () => sm, bus);
		const client = new XfceSessionClient(services(await bus.nativeBus()));
		await client.setAutoReconnectInterval(10);
		assert.deepEqual(await client.connectToSessionManager(), { ok: true });
		const id = client.getClientId();
		await sm.stop();
		await waitFor(() => client.getState() === XfceSessionClientState.Disconnected, 'teardown');
		sm = await startSessionManager(bus);
		await waitFor(() => client.getState() === XfceSessionClientState.Idle, 'reconnect');
		assert.equal(client.isConnected(), true);
		assert.equal(sm.client().id, id);
	});

	test('with no SM on the bus, connect reports the daemon error', async t => {
		const bus = await sessionBus();
		t.after(async () => {
			XfceSessionClient.get(PID)?.dispose();
			// lets the proxies' RemoveMatch replies arrive before the peers close
			await new Promise(resolve => setTimeout(resolve, 20));
			bus.close();
		});
		const nativeBus = await bus.nativeBus();
		const calls = [];
		const call = nativeBus.call.bind(nativeBus);
		nativeBus.call = (...args) => { calls.push(args[3]); return call(...args); };
		const client = new XfceSessionClient(services(nativeBus));
		const result = await client.connectToSessionManager();
		assert.equal(result.ok, false);
		assert.match(result.error, /^GDBus\.Error:org\.freedesktop\.DBus\.Error\.ServiceUnknown: /);
		assert.deepEqual(calls, ['StartServiceByName', 'GetNameOwner', 'RegisterClient2']);
		await client.requestShutdown('ask');
		assert.equal(calls.length, 3);
		assert.equal(client.getState(), XfceSessionClientState.Disconnected);
	});
});
