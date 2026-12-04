// Compare the actual unchanged xfconf 4.21.2 wasm daemon with the native port.
// Requires the dbus-wasm www files in the private .parity directory.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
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
const state = await mkdtemp(resolve(root, '.parity/xfconfd-diff-'));
const reference = join(state, 'wasm');
const native = join(state, 'native');
const config = '/home/xfce/.config';
const channel = 'native-differential';
const file = 'xfce4/xfconf/xfce-perchannel-xml/' + channel + '.xml';
const service = 'org.xfce.Xfconf';
const objectPath = '/org/xfce/Xfconf';
const v = (signature, value) => ({ signature, value });
const values = [
	['/branch/z', v('s', '<&>"\'\r\n\t')],
	['/branch', v('b', true)],
	['/branch/a', v('av', [v('i', -7), v('u', 4294967295), v('t', 18446744073709551615n), v('x', -9223372036854775808n), v('s', 'a&b')])],
	['/empty', v('av', [])],
	['/double', v('d', 0.1)],
	['/double-tiny', v('d', 0.000000001)],
	['/double-large', v('d', 1e18)],
	['/double-tie-even', v('d', 1 + 2 ** -17)],
	['/double-tie-odd', v('d', 1 + 3 * 2 ** -17)],
	['/double-min-normal', v('d', 2 ** -1022)],
	['/double-max', v('d', Number.MAX_VALUE)],
	['/byte', v('y', 255)],
	['/strv', v('as', ['a', 'b&c'])],
	['/remove', v('s', 'removed')],
];
const call = (peer, member, signature, args) => peer.call({
	destination: service, path: objectPath, interface: service, member, signature, values: args,
});
async function writeValues(peer) {
	for (const [path, value] of values) await call(peer, 'SetProperty', 'ssv', [channel, path, value]);
	await call(peer, 'ResetProperty', 'ssb', [channel, '/remove', false]);
	assert.deepEqual(await call(peer, 'PropertyExists', 'ss', [channel, '/remove']), [false]);
}
function fsAt(dir) {
	const map = path => {
		if (!path.startsWith(config + '/')) throw new Error('missing ' + path);
		return join(dir, path.slice(config.length + 1));
	};
	return {
		readFile: path => readFile(map(path)),
		readDir: path => readdir(map(path)),
		writeFile: (path, data) => writeFile(map(path), data),
		mkdir: (path, recursive) => mkdir(map(path), { recursive }),
		rename: (a, b) => rename(map(a), map(b)),
		unlink: path => unlink(map(path)),
	};
}
async function withDaemon(dir, mode, operation, { busMode: modeOfBus = busMode, configDirs = ['/etc/xdg'] } = {}) {
	await mkdir(dir, { recursive: true });
	const session = new Session({ base, persist: { mount: config, nodeDir: dir }, busMode: modeOfBus });
	session.env.XDG_CONFIG_DIRS = configDirs.join(':');
	let proc, handle, owner, peer;
	await session.startBus();
	try {
		if (mode === 'wasm') {
			({ proc } = await session.startXfconfd());
		} else {
			owner = await DBusClient.connect(session.router);
			handle = await startNativeXfconfd({
				peer: owner, readBody, fs: fsAt(dir), configHome: config, configDirs,
				user: { name: 'xfce', groups: [] }, search: '?native-xfconfd=1',
			});
		}
		peer = await DBusClient.connect(session.router);
		await operation(peer, session);
	} finally {
		peer?.close();
		await handle?.dispose();
		owner?.close();
		if (proc) {
			proc.raise(15);
			await proc.exited;
		}
		session.bus.raise(15);
		await session.bus.exited;
	}
}
const xml = (name, body, attributes = '') => '<?xml version="1.1" encoding="UTF-8"?>\n\n<channel name="' + name + '" version="1.0"' + attributes + '>\n' + body + '</channel>\n';
const prop = (name, type, value, lock = '') => '<property name="' + name + '" type="' + type + '" value="' + value + '"' + lock + '/>';
const branch = (name, children) => '<property name="' + name + '" type="empty">' + children + '</property>';
const stem = 'xfce4/xfconf/xfce-perchannel-xml/';
async function fixture(dir) {
	for (const prefix of ['', 'system/', 'lower/']) await mkdir(join(dir, prefix, stem), { recursive: true });
	const put = (prefix, name, contents) => writeFile(join(dir, prefix, stem, name + '.xml'), contents);
	await put('lower/', 'kiosk', xml('kiosk', prop('lower', 'int', '1') + prop('free', 'int', '2') + prop('lock', 'int', '3')));
	await put('system/', 'kiosk', xml('kiosk',
		prop('lock', 'int', '4', ' unlocked="nobody"') + prop('free', 'int', '5') +
		branch('child', prop('default', 'string', 'abc') + prop('both', 'int', '11'))));
	await put('', 'kiosk', xml('kiosk', prop('lock', 'int', '9') + prop('free', 'int', '8') +
		branch('child', prop('local', 'int', '7') + prop('both', 'int', '12'))));
	await put('lower/', 'locked', xml('locked', prop('discard', 'int', '7')));
	await put('system/', 'locked', xml('locked', prop('one', 'int', '1'), ' unlocked="nobody"'));
	await put('', 'locked', xml('locked', prop('one', 'int', '2') + prop('user', 'int', '3')));
	await put('', 'legacy', xml('legacy', prop('char', 'char', '-128') + prop('float', 'float', '1.25') +
		prop('uint16', 'uint16', '65000') + prop('int16', 'int16', '-1234') +
		prop('octal', 'int', '077') + prop('hex', 'uint', '0xff') +
		prop('bad', 'int', 'nonsense') + prop('after', 'int', '2')));
	await put('', 'tree', xml('tree', branch('empty', '') + branch('branch', prop('a', 'int', '1') +
		branch('inner', prop('b', 'int', '2'))) + prop('keep', 'bool', 'true')));
	await put('', 'unrelated', xml('unrelated', prop('value', 'int', '1')));
	await put('', 'whole', xml('whole', prop('value', 'int', '1')));
	await put('', 'legacy-array', xml('legacy-array', prop('ok', 'int', '1') +
		'<property name="array" type="array"><value type="uint16" value="65000"/></property>'));
	await put('', 'text', xml('text', '<property name="name" type="string" value="&lt;&amp;&#xA;"/>ignored text<![CDATA[ignored]]>'));
	await put('system/', 'locked-array', xml('locked-array',
		'<property name="arr" type="array" unlocked="nobody"><value type="int" value="1"/></property>'));
	await put('', 'locked-array', xml('locked-array',
		'<property name="arr" type="array"><value type="int" value="9"/></property>'+prop('after','int','2')));
	await put('', 'xml-path', xml('xml-path',
		prop('a/b','int','1')+prop('after','int','2')+prop('odd!name','int','3')));
	await put('', 'array-state', xml('array-state',
		'<property name="arr" type="array"><value type="int" value="1"/>'+prop('child','int','2')+
		'<value type="int" value="3"/></property>'+prop('after','int','4')));
	await put('', 'long-path', xml('long-path', prop('a'.repeat(4100),'int','1')));

}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function edgeTrace(peer) {
	const results = [];
	const signals = [];
	await peer.busCall('AddMatch', 's', ["type='signal',interface='org.xfce.Xfconf'"]);
	const off = peer.onSignal(signal => {
		if (signal.interface === service) signals.push([signal.member, signal.values]);
	});
	const invoke = async (method, signature, args, extra = {}) => {
		let result;
		try {
			result = await peer.call({ destination: service, path: objectPath, interface: service, member: method, signature, values: args, ...extra });
		} catch (error) { result = { name: error.name, message: error.message }; }
		// GMainLoop idles run after the method reply. Drain signals for each
		// isolated operation so the order comparison is not scheduler-dependent.
		await delay(60);
		results.push({ method, args, result, signals: signals.splice(0) });
	};
	const get = (...args) => invoke('GetProperty', 'ss', args);
	const all = (...args) => invoke('GetAllProperties', 'ss', args);
	const set = (...args) => invoke('SetProperty', 'ssv', args);
	const reset = (...args) => invoke('ResetProperty', 'ssb', args);
	try {
		for (const args of [['missing','/x'], ['','/x'], ['bad/name','/x'], ['kiosk','bad'], ['kiosk','/'],
			['kiosk','/a!'], ['kiosk','/a//b'], ['kiosk','/a/'], ['kiosk','/bad'], ['kiosk','']]) await get(...args);
		for (const method of ['PropertyExists','IsPropertyLocked','GetAllProperties']) {
			for (const args of [['missing','/x'],['missing','/'],['kiosk','/bad'],['kiosk','/'],['kiosk',''],['kiosk','/child'],
				['kiosk','/lock'],['','/x'],['bad/name','/x']]) await invoke(method,'ss',args);
		}
		for(const c of ['locked-array','xml-path','array-state','long-path']) await all(c,'/');

		await all('kiosk','/');
		await all('locked','/');
		await invoke('ListChannels','',[]);
		await set('kiosk','/lock',v('i',10));
		await set('locked','/one',v('i',10));
		await set('locked','/new',v('i',10));
		await invoke('IsPropertyLocked','ss',['locked','/new']);
		await set('new','/scalar',v('i',1));
		await set('new','/scalar',v('i',1));
		await set('new','/arr',v('av',[v('q',65000),v('n',-1234),v('y',255),v('t',18446744073709551615n),v('x',-9223372036854775808n),v('b',true),v('d',0.1),v('s','x')]));
		await get('new','/arr');
		await set('new','/arr',v('av',[v('q',65000),v('n',-1234),v('y',255),v('t',18446744073709551615n),v('x',-9223372036854775808n),v('b',true),v('d',0.1),v('s','x')]));
		await set('new','/empty',v('av',[]));
		await set('new','/sv',v('as',['a']));
		await set('new','/sv',v('as',['a']));
		await set('new','/unsupported',v('o','/x'));
		await set('new','/nested',v('av',[v('av',[v('i',1)]),v('o','/x'),v('s','kept')]));
		await get('new','/nested');
		await reset('new','/nested',false);
		await reset('kiosk','/lock',false);
		await reset('kiosk','/child',true);
		await all('kiosk','/');
		await reset('kiosk','/free',false);
		await reset('kiosk','/free',false);
		await reset('kiosk','/',false);
		await reset('kiosk','',false);
		await reset('kiosk','',true);
		await reset('missing','/',true);
		await reset('tree','/branch/inner',true);
		await all('tree','/');
		await all('tree','/empty');
		await reset('tree','/branch',true);
		await all('tree','/');
		await reset('whole','/',true);
		await all('whole','/');
		await reset('new','/',true);
		await reset('locked','/',true);
		await all('locked','/');
		for (const key of ['char','float','uint16','int16','octal','hex','bad','after']) await get('legacy','/'+key);
		await all('legacy','/');
		await get('text','/name');
		await set('legacy','/extra',v('i',1));
		await set('legacy-array','/extra',v('i',1));
		await set('nested','/x',v('av',[v('i',1),v('av',[v('s','inner')])]));
		await get('nested','/x');
		await set('controls','/x',v('s','a\x01\x02\x07\x0b\x1f\x7f\x85\x86\x9f'));
		await set('nan','/x',v('d',NaN));
		await set('nan','/x',v('d',NaN));
		await invoke('Introspect','',[],{interface:'org.freedesktop.DBus.Introspectable'});
		await invoke('Introspect','s',['arg'],{interface:'org.freedesktop.DBus.Introspectable'});
		await invoke('Ping','',[],{interface:'org.freedesktop.DBus.Peer'});
		await invoke('GetMachineId','',[],{interface:'org.freedesktop.DBus.Peer'});
		await invoke('Ping','s',['arg'],{interface:'org.freedesktop.DBus.Peer'});
		for (const [member, sig, args] of [
			['GetAll','s',[service]], ['Get','ss',[service,'foo']], ['Set','ssv',[service,'foo',v('i',1)]],
			['GetAll','s',['bogus']], ['Get','ss',['bogus','foo']], ['Set','ssv',['bogus','foo',v('i',1)]],
			['GetAll','ss',[service,'extra']],
		]) await invoke(member,sig,args,{interface:'org.freedesktop.DBus.Properties'});
		await invoke('GetProperty','ss',['legacy','/char'],{interface:'bogus.valid'});
		await invoke('GetProperty','ss',['legacy','/char'],{interface:undefined});
		await invoke('Bogus','',[]);
		await invoke('GetProperty','s',['legacy']);
		await invoke('GetProperty','ss',['legacy','/char'],{path:'/bogus'});
		await invoke('ListChannels','',[]);
	} finally { off(); }
	return results;
}

try {
	await withDaemon(reference, 'wasm', writeValues);
	await withDaemon(native, 'native', writeValues);
	const oldXml = await readFile(join(reference, file), 'utf8');
	const newXml = await readFile(join(native, file), 'utf8');
	assert.equal(newXml, oldXml, 'on-disk XML must be byte-for-byte identical');
	console.log('PASS byte-identical XML from identical D-Bus calls to wasm and native daemons');
	const readValues = async (peer, session) => {
		for (const [path, value] of values.slice(0, -1)) {
			const expected = value.signature === 'as' ? v('av', value.value.map(item => v('s', item))) : value;
			assert.deepEqual(await call(peer, 'GetProperty', 'ss', [channel, path]), [expected]);
		}
		const result = await session.run('xfconf-query', ['-c', channel, '-p', '/branch']);
		assert.equal(result.code, 0);
		assert.deepEqual(result.stdout, ['true']);
	};
	await withDaemon(reference, 'native', readValues);
	await withDaemon(native, 'wasm', readValues);
	console.log('PASS native reads wasm XML, wasm reads native XML, unchanged wasm xfconf-query works against both');
	await withDaemon(native, 'native', async (peer, session) => {
		const result = await session.run('xfconf-query', ['-c', channel, '-p', '/from-cli', '-n', '-t', 'string', '-s', 'wasm client']);
		assert.equal(result.code, 0);
		assert.deepEqual(await call(peer, 'GetProperty', 'ss', [channel, '/from-cli']), [v('s', 'wasm client')]);
	});
	await withDaemon(native, 'wasm', async peer => {
		assert.deepEqual(await call(peer, 'GetProperty', 'ss', [channel, '/from-cli']), [v('s', 'wasm client')]);
	});
	console.log('PASS unchanged wasm client writes native daemon, wasm fallback reloads its value');
	const typedChannel = 'native-probe';
	for (const [dir, mode] of [[reference, 'wasm'], [native, 'native']]) {
		await withDaemon(dir, mode, async (peer, session) => {
			const watcher = await session.start('xfconf-probe', ['watch', typedChannel, '10', '10000']);
			try {
				await watcher.waitFor(/^READY /);
				const set = await session.run('xfconf-probe', ['set-typed', typedChannel]);
				assert.equal(set.code, 0, set.stdout.join('\n'));
				assert.equal(await watcher.exited, 0, watcher.output().join('\n'));
				const get = await session.run('xfconf-probe', ['get-typed', typedChannel]);
				assert.equal(get.code, 0, get.stdout.join('\n'));
			} finally {
				watcher.raise(15);
			}
		});
	}
	const typedFile = 'xfce4/xfconf/xfce-perchannel-xml/' + typedChannel + '.xml';
	assert.equal(await readFile(join(native, typedFile), 'utf8'), await readFile(join(reference, typedFile), 'utf8'));
	console.log('PASS unchanged libxfconf typed probe and 10 change signals on both daemons; XML identical');
	const edgeReference = join(state, 'edge-wasm');
	const edgeNative = join(state, 'edge-native');
	const options = { configDirs: [config + '/system', config + '/lower'] };
	await fixture(edgeReference);
	await fixture(edgeNative);
	let expected, actual;
	await withDaemon(edgeReference, 'wasm', async peer => { expected = await edgeTrace(peer); }, options);
	await withDaemon(edgeNative, 'native', async peer => { actual = await edgeTrace(peer); }, options);
	for (let i = 0; i < expected.length; i++) assert.deepEqual(actual[i], expected[i], 'edge operation ' + i + ': ' + expected[i].method + ' ' + String(expected[i].args[0]));
	console.log('PASS ' + expected.length + ' differential edge operations, including error names/messages and ordered change/removal signals on ' + busMode + ' bus');
	for (const name of ['kiosk.xml', 'tree.xml', 'legacy.xml', 'legacy-array.xml', 'legacy-array.xml.new', 'nested.xml.new', 'controls.xml', 'nan.xml']) {
		assert.equal(await readFile(join(edgeNative, stem, name), 'utf8'), await readFile(join(edgeReference, stem, name), 'utf8'), name + ' edge XML');
	}
	await assert.rejects(readFile(join(edgeNative, stem, 'nested.xml')), { code: 'ENOENT' });
	console.log('PASS edge fixture XML identical after writes and resets');
} finally {
	await rm(state, { recursive: true, force: true });
}
process.exit(0);
