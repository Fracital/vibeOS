// Typed XML value parsing, write-back and lock flags: the real unchanged
// wasm xfconfd (wasm32, so C long is 32 bits) against the native port.
// Requires the dbus-wasm www files and .parity/xfconfd-test (see xfconfd.test.cjs).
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
const { startNativeXfconfd } = require(resolve(root, '.parity/xfconfd-test/xfce/xfconfd/xfconfd.worker.js'));
const busMode = process.argv.includes('--wasm-bus') ? 'wasm' : 'js';
const config = '/home/xfce/.config';
const stem = 'xfce4/xfconf/xfce-perchannel-xml';
const service = 'org.xfce.Xfconf';
const tmp = await mkdtemp(resolve(root, '.parity/xfconfd-values-'));
const call = (peer, member, signature, values) => peer.call({ destination: service, path: '/org/xfce/Xfconf', interface: service, member, signature, values });
const v = (signature, value) => ({ signature, value });
const doc = (name, body, attrs = '') => '<?xml version="1.0" encoding="UTF-8"?>\n<channel name="' + name + '" version="1.0"' + attrs + '>\n' + body + '<property name="after" type="int" value="7"/>\n</channel>\n';
const prop = (name, type, value) => '<property name="' + name + '" type="' + type + '"' + (value === undefined ? '' : ' value="' + value + '"') + '/>\n';

// One channel per case, so a value that aborts its file cannot hide the next case.
const scalars = {
	int: ['0', '-0', '+5', ' 5', '&#x9;5', '&#xB;5', '&#xC;5', '5 ', '0x', '0x1g', '0X1F', '08', '077', '2147483647', '2147483648', '-2147483648', '-2147483649',
		'3000000000', '-3000000000', '4294967296', '99999999999999999999', '', '-', '1e3'],
	uint: ['0', '-1', '-4294967295', '-4294967296', '4294967295', '4294967296', '5000000000', '18446744073709551615', '18446744073709551616', '0xffffffff', '-0x1', '+7'],
	uchar: ['0', '255', '256', '-1', '0xff', '-0'],
	char: ['0', '127', '128', '-128', '-129', '0x7f'],
	uint16: ['0', '65535', '65536', '-1', '0xffff'],
	int16: ['32767', '32768', '-32768', '-32769'],
	int64: ['9223372036854775807', '9223372036854775808', '-9223372036854775809', '0x7fffffffffffffff', '-0', ' 1', '&#xB;1', '&#xC;1', '0x', '+-1'],
	uint64: ['18446744073709551615', '18446744073709551616', '-1', '-18446744073709551616', '0x10', '077', '&#xB;1', '0x', '08'],
	double: ['0', '-0', '-nan', '&#xB;1.5', '0x.8', '1e+', '0x1p', 'infin', 'nan(', '1.000000000000000111022302462515654042363166809082031250000001', '1e-400', '-1e-400', '1e400', '0x1p-1100', '0x0.001p1034', '0x1.fffffffffffff8p1023', 'inf', '-infinity', 'nan', 'NAN(abc)', '.5', '5.', '1e', '0x', '1.7976931348623157e308',
		'2.2250738585072014e-308', '4.9e-324', '2.4703282292062327e-324', '2.4703282292062328e-324', '123456789012345678901234567890', '0x123456789abcdef123p0'],
	float: ['0', '1', '-1.5', '1e-39', '1.17549435e-38', '1.1754943508222875e-38', '3.4028234663852886e38', '3.5e38', 'inf', 'nan', '-0', '1e-400'],
	bool: ['true', 'false', 'TRUE', '1', ''],
	string: ['', 'x'],
};
const cases = {};
let n = 0;
for (const [type, inputs] of Object.entries(scalars)) {
	for (const input of inputs) cases['v' + n++ + '-' + type] = doc('c', prop('probe', type, input) + '<property name="array" type="array"><value type="' + type + '" value="' + input + '"/><value type="int" value="1"/></property>\n');
}
Object.assign(cases, {
	'string-no-value': doc('c', prop('probe', 'string')),
	'array-string-no-value': doc('c', '<property name="probe" type="array"><value type="string"/><value type="int" value="1"/></property>\n'),
	'empty-with-value': doc('c', prop('probe', 'empty', '5')),
	'array-with-value': doc('c', '<property name="probe" type="array" value="5"><value type="int" value="1"/></property>\n'),
	'unknown-type': doc('c', prop('probe', 'bogus', '5')),
	'array-in-array': doc('c', '<property name="probe" type="array"><value type="array"/></property>\n'),
	'strv-type': doc('c', prop('probe', 'strv', 'a')),
	// Enough keys to resize the g_str_hash table of GetAllProperties twice.
	'many-keys': doc('c', Array.from({ length: 60 }, (_, i) => prop('k' + i * 7919, 'int', String(i))).join('') +
		'<property name="tree" type="empty">' + Array.from({ length: 20 }, (_, i) => prop('leaf' + i, 'string', 'x' + i)).join('') + '</property>\n'),
});
// Lock flags: checked through IsPropertyLocked and SetProperty results.
const systemCases = {
	'lock-late-parent': doc('c', '<property name="a" type="empty"><property name="b" type="int" value="1"/></property>\n' + prop('a', 'int', '2'), ' locked="*"'),
	'lock-child-first': doc('c', '<property name="a/b" type="int" value="1"/>\n' + prop('a', 'int', '2'), ' locked="*"'),
	'lock-attr-user-file': doc('c', prop('a', 'int', '1') + prop('x', 'int', '1')),
	'lock-empty-list': doc('c', '<property name="a" type="int" value="1" locked=""/>\n'),
	'unlock-empty-list': doc('c', '<property name="a" type="int" value="1" unlocked=""/>\n'),
	'lock-semicolons': doc('c', '<property name="a" type="int" value="1" locked=";;"/>\n'),
	'lock-self': doc('c', '<property name="a" type="int" value="1" locked="somebody"/>\n'),
	'unlock-self': doc('c', '<property name="a" type="int" value="1" unlocked="somebody"/>\n'),
	'lock-star-group': doc('c', '<property name="a" type="int" value="1" locked="@nogroup"/>\n'),
	'system-also-user': doc('c', prop('a', 'int', '1') + prop('b', 'int', '1')),
};
const userOverlays = {
	'lock-attr-user-file': doc('c', prop('a', 'int', '9') + '<property name="a" type="int" value="3" locked="nobody"/>\n'),
	'system-also-user': doc('c', prop('a', 'int', '5')),
	'lock-late-parent': doc('c', prop('a', 'int', '8')),
};
const json = value => JSON.stringify(value, (key, x) => typeof x === 'bigint' ? x + 'n' : x);

async function run(mode, configDirs) {
	const dir = join(tmp, mode);
	const user = join(dir, stem);
	const system = join(dir, 'system', stem);
	await mkdir(user, { recursive: true });
	await mkdir(system, { recursive: true });
	for (const [name, xml] of Object.entries(cases)) await writeFile(join(user, name + '.xml'), xml);
	for (const [name, xml] of Object.entries(systemCases)) await writeFile(join(system, name + '.xml'), xml);
	for (const [name, xml] of Object.entries(userOverlays)) await writeFile(join(user, name + '.xml'), xml);
	const session = new Session({ base, persist: { mount: config, nodeDir: dir }, busMode });
	session.env.XDG_CONFIG_DIRS = configDirs.join(':');
	const map = path => {
		if (!path.startsWith(config + '/')) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
		return join(dir, path.slice(config.length + 1));
	};
	const fs = {
		readFile: path => readFile(map(path)), readDir: path => readdir(map(path)),
		mkdir: (path, recursive) => mkdir(map(path), { recursive }), writeFile: (path, data) => writeFile(map(path), data),
		rename: (a, b) => rename(map(a), map(b)), unlink: path => unlink(map(path)),
	};
	const trace = {};
	let proc, owner, handle;
	await session.startBus();
	if (mode === 'wasm') ({ proc } = await session.startXfconfd());
	else {
		owner = await DBusClient.connect(session.router);
		// The dbus-wasm build has no passwd or group database: GLib falls back to
		// the user name "somebody" and getgrent finds no groups.
		handle = await startNativeXfconfd({ peer: owner, readBody, fs, configHome: config, configDirs, user: { name: 'somebody', groups: [] }, search: '?native-xfconfd=1' });
	}
	const peer = await DBusClient.connect(session.router);
	const signals = [];
	await peer.busCall('AddMatch', 's', ["type='signal',interface='org.xfce.Xfconf'"]);
	peer.onSignal(signal => { if (signal.interface === service) signals.push([signal.member, signal.values]); });
	const record = async (key, member, sig, args) => {
		try { trace[key] = await call(peer, member, sig, args); }
		catch (e) { trace[key] = { name: e.name, message: e.message }; }
	};
	for (const name of Object.keys(cases)) {
		await record(name + ' all', 'GetAllProperties', 'ss', [name, '/']);
		await record(name + ' get', 'GetProperty', 'ss', [name, '/probe']);
	}
	for (const name of Object.keys(systemCases)) {
		await record(name + ' all', 'GetAllProperties', 'ss', [name, '/']);
		for (const path of ['/a', '/a/b', '/x', '/b']) {
			await record(name + ' locked ' + path, 'IsPropertyLocked', 'ss', [name, path]);
			await record(name + ' set ' + path, 'SetProperty', 'ssv', [name, path, v('i', 42)]);
		}
	}
	// SetProperty of "" over a NULL string must change the value and emit.
	await record('null-string set', 'SetProperty', 'ssv', ['string-no-value', '/probe', v('s', '')]);
	await new Promise(resolve => setTimeout(resolve, 100));
	trace.signals = signals.splice(0).filter(([member, values]) => values[0] === 'string-no-value');
	// Touch every case channel so the save writes it back.
	for (const name of Object.keys(cases)) await record(name + ' touch', 'SetProperty', 'ssv', [name, '/touched', v('i', 1)]);
	if (mode === 'wasm') { proc.raise(15); await proc.exited; }
	else await handle.dispose();
	peer.close();
	owner?.close();
	session.bus.raise(15);
	await session.bus.exited;
	for (const name of [...Object.keys(cases), ...Object.keys(systemCases)]) {
		try { trace[name + ' xml'] = await readFile(join(user, name + '.xml'), 'utf8'); }
		catch (e) { trace[name + ' xml'] = e.code; }
	}
	return trace;
}

let failed = false;
try {
	const configDirs = [config + '/system'];
	const expected = await run('wasm', configDirs);
	const actual = await run('native', configDirs);
	let failures = 0;
	const keys = Object.keys(expected);
	for (const key of keys) {
		try { assert.deepEqual(actual[key], expected[key]); }
		catch {
			failures++;
			console.log('FAIL ' + key + '\n  wasm   ' + json(expected[key]) + '\n  native ' + json(actual[key]));
		}
	}
	console.log((keys.length - failures) + '/' + keys.length + ' value observations on ' + busMode + ' bus');
	if (failures) failed = true;
} finally {
	await rm(tmp, { recursive: true, force: true });
}
// Emscripten sets process.exitCode to the wasm bus exit status (143 after SIGTERM).
process.exit(failed ? 1 : 0);
