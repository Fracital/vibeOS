// Real wasm daemon differential: malformed inputs, filesystem faults and restart.
// Faults are injected at NODEFS/host filesystem boundaries, not at D-Bus.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { inspect } from 'node:util';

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
const tmp = await mkdtemp(resolve(root, '.parity/xfconfd-fail-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const call = (peer, member, signature, values) => peer.call({ destination: service, path: '/org/xfce/Xfconf', interface: service, member, signature, values });
const prop = (name, value) => '<property name="' + name + '" type="string" value="' + value + '"/>';
const open = '<channel name="test" version="1.0">';
const good = prop('before', 'preserved');
const after = prop('after', 'tail') + '</channel>';
const bad = Buffer.from([0xff]);
const bytes = (...parts) => Buffer.concat(parts.map(x => Buffer.from(x)));
const malformed = {
	empty: '',
	'cut-root': '<channel name="test"',
	'cut-close': open + good + '</chan',
	'cut-attribute': open + good + '<property name="cut" type="string" value="abc',
	'cut-array': open + good + '<property name="arr" type="array"><value type="string" value="one"/>',
	'cut-slash': open + good + '<property name="cut" type="string" value="x"/',
	'bad-value-utf8': bytes(open, good, '<property name="bad" type="string" value="', bad, '"/>', after),
	'bad-name-utf8': bytes(open, good, '<property name="', bad, '" type="string" value="x"/>', after),
	'bad-tag-utf8': bytes(open, good, '<', bad, '/>', after),
	'bad-text-utf8': bytes(open, good, bad, after),
	'bad-comment-utf8': bytes(open, good, '<!--', bad, '-->', after),
	'bad-cdata-utf8': bytes(open, good, '<![CDATA[', bad, ']]>', after),
	'valid-replacement': open + good + prop('replacement', '\uFFFD') + after,
	'embedded-nul': open + good + prop('bad', 'a\0b') + after,
	'unknown-tag': open + good + '<unknown/>' + after,
	'unknown-attribute': open + good + '<property name="bad" type="string" value="x" unknown="y"/>' + after,
	'duplicate-attribute': open + good + '<property name="bad" name="other" type="string" value="x"/>' + after,
	'unknown-entity': open + good + prop('bad', '&unknown;') + after,
	'bad-number-entity': open + good + prop('bad', '&#0;') + after,
	'mismatched-close': open + good + '<property name="nested" type="string" value="x"></wrong>' + after,
	'trailing-root': open + good + '</channel>' + open + after,
	'doctype': '<!DOCTYPE channel>' + open + good + after,
	'bom': '\uFEFF' + open + good + after,
	'raw-angle': open + good + prop('angle', '<') + after,
	'no-space-attrs': open + good + '<property name="adjacent"type="string"value="x"/>' + after,
};
// Every byte boundary of a representative document, including a multibyte
// scalar, entity, nested array, close tag, comment and declaration.
const truncation = Buffer.from('<?xml version="1.1"?>' + open + prop('first','a&amp;b\u00e9') +
	'<property name="arr" type="array"><value type="string" value="\u6c34"/></property><!--tail--></channel>');
for (let i = 0; i < truncation.length; i++) malformed['truncate-' + i] = truncation.subarray(0, i);
for (const [name, badBytes] of Object.entries({
	'overlong': [0xc0,0xaf], 'surrogate': [0xed,0xa0,0x80], 'out-of-range': [0xf4,0x90,0x80,0x80],
	'continuation': [0x80], 'incomplete': [0xe2,0x82],
})) malformed['utf8-' + name] = bytes(open, good, '<property name="bad" type="string" value="', Buffer.from(badBytes), '"/>', after);
Object.assign(malformed, {
	'doctype-subset': '<!DOCTYPE channel [<!ELEMENT channel ANY><!ELEMENT property ANY>]>' + open + good + after,
	'invalid-tag-name': open + good + '<propertyname="bad" type="string" value="x"/>' + after,
	'invalid-slash': open + good + '<property name="partial" type="string" value="x"/ >' + after,
	'unknown-nested': open + good + '<property name="branch" type="empty"><unknown/></property>' + after,
	'nonascii-whitespace': open + good + '<property\u00a0name="bad" type="string" value="x"/>' + after,
});

const errno = (code) => Object.assign(new Error(code), { code });
// WASI errno values used by the actual Emscripten NODEFS layer.
const resetErrnos = { EACCES: 2, EPERM: 63, ENOENT: 44, ENOTDIR: 54, EISDIR: 31, EIO: 29, EROFS: 69, ENOSPC: 51, EEXIST: 20, ENAMETOOLONG: 37, ELOOP: 32, EBUSY: 10, EXDEV: 75, ENFILE: 41, EMFILE: 33, EFBIG: 22, EDQUOT: 19 };
async function run(mode) {
	const dir = join(tmp, mode);
	const channelDir = join(dir, stem);
	await mkdir(channelDir, { recursive: true });
	for (const [name, xml] of Object.entries(malformed)) await writeFile(join(channelDir, name + '.xml'), xml);
	const original = open + prop('old', 'original') + '</channel>';
	for (const name of ['readonly', 'readonly-save', 'full', 'full-zero', 'denied', 'restart', 'healthy', 'rename', ...Object.keys(resetErrnos).map(code => 'reset-' + code.toLowerCase())]) await writeFile(join(channelDir, name + '.xml'), original);
	const session = new Session({ base, persist: { mount: config, nodeDir: dir }, busMode });
	let fault = '';
	let faults = 0;
	const trace = {};
	const setFault = value => { fault = value; faults = 0; };
	const record = async (name, member, sig, args) => {
		try {
			const result = await call(peer, member, sig, args);
			trace[name] = result;
		} catch (e) { trace[name] = { name: e.name, message: e.message }; }
	};
	const snapshot = async (name, stage = '') => {
		for (const ext of ['.xml', '.xml.new']) {
			try { trace[stage + name + ext] = (await readFile(join(channelDir, name + ext))).toString('hex'); }
			catch (e) { trace[stage + name + ext] = e.code; }
		}
	};
	const map = path => {
		if (!path.startsWith(config + '/')) throw errno('ENOENT');
		return join(dir, path.slice(config.length + 1));
	};
	const nativeFs = {
		readFile: path => { if (fault === 'denied' && path.startsWith(config + '/' + stem + '/')) { faults++; throw errno('EACCES'); } return readFile(map(path)); },
		readDir: path => { if (fault === 'denied' && path === config + '/' + stem) { faults++; throw errno('EACCES'); } return readdir(map(path)); },
		mkdir: (path, recursive) => mkdir(map(path), { recursive }),
		async writeFile(path, data) {
			if (fault === 'readonly' && path.startsWith(config + '/' + stem + '/')) { faults++; throw errno('EROFS'); }
			if (fault === 'full' && /\/full(?:-zero)?\.xml\.new$/.test(path)) {
				faults++;
				await writeFile(map(path), data.subarray(0, path.endsWith('/full-zero.xml.new') ? 0 : 40));
				throw errno('ENOSPC');
			}
			return writeFile(map(path), data);
		},
		rename: (a,b) => { if (fault === 'full' && a.endsWith('/rename.xml.new')) { faults++; throw errno('EACCES'); } return rename(map(a),map(b)); },
		unlink: path => { if (fault === 'readonly' && path.endsWith('/readonly.xml')) { faults++; throw errno('EROFS'); } if (fault in resetErrnos && path.endsWith('/reset-' + fault.toLowerCase() + '.xml')) { faults++; throw errno(fault); } return unlink(map(path)); },
	};
	if (mode === 'wasm') {
		const factory = await session.factory('xfconfd');
		session.factories.set('xfconfd', options => {
			options.preRun.push(() => {
				const fs = options.FS, node = options.NODEFS.node_ops, stream = options.NODEFS.stream_ops;
				const wrap = (obj, key, fn) => { const orig = obj[key]; obj[key] = (...args) => fn(orig, args); };
				const fail = code => { faults++; throw new fs.ErrnoError(code); };
				wrap(node, 'readdir', (orig, args) => fault === 'denied' && fs.getPath(args[0]) === config + '/' + stem ? fail(2) : orig(...args));
				wrap(node, 'mknod', (orig, args) => fault === 'readonly' && fs.getPath(args[0]) === config + '/' + stem ? fail(69) : orig(...args));
				wrap(node, 'unlink', (orig, args) => {
					if (fault === 'readonly' && args[1] === 'readonly.xml') return fail(69);
					if (fault in resetErrnos && args[1] === 'reset-' + fault.toLowerCase() + '.xml') return fail(resetErrnos[fault]);
					return orig(...args);
				});
				wrap(node, 'rename', (orig, args) => fault === 'full' && args[0].name === 'rename.xml.new' ? fail(2) : orig(...args));
				wrap(stream, 'open', (orig,args) => fault === 'denied' && fs.getPath(args[0].node).startsWith(config + '/' + stem + '/') ? fail(2) : orig(...args));
				wrap(stream, 'write', (orig,args) => {
					if (fault !== 'full' || !/^full(?:-zero)?\.xml\.new$/.test(args[0].node.name)) return orig(...args);
					const limit = args[0].node.name === 'full-zero.xml.new' ? 0 : 40;
					const position = args[4] ?? args[0].position;
					if (position >= limit) return fail(51);
					return orig(...args.slice(0,3), Math.min(args[3],limit-position),position);
				});
			});
			return factory(options);
		});
	}
	let proc, handle, owner, peer, observer;
	let previousOwner;
	let starts = 0;
	const transitions = [];
	const start = async () => {
		if (mode === 'wasm') ({ proc } = await session.startXfconfd());
		else {
			owner = await DBusClient.connect(session.router);
			handle = await startNativeXfconfd({ peer: owner, readBody, fs: nativeFs, configHome: config, configDirs: ['/etc/xdg'], user: { name:'xfce', groups:[] }, search:'?native-xfconfd=1' });
		}
		peer = await DBusClient.connect(session.router);
		const [currentOwner] = await observer.busCall('GetNameOwner', 's', [service]);
		assert.match(currentOwner, /^:/);
		assert.notEqual(currentOwner, previousOwner, mode + ': stale owner after restart');
		previousOwner = currentOwner;
		trace['owner:start:' + ++starts] = await observer.busCall('NameHasOwner', 's', [service]);
	};
	const stop = async () => {
		peer?.close(); peer = undefined;
		if (handle) { await handle.dispose(); handle = undefined; }
		owner?.close(); owner = undefined;
		if (proc) { proc.raise(15); assert.equal(await proc.exited, 0); proc = undefined; }
		if (observer) {
			for (let i = 0; i < 100; i++) {
				if (!(await observer.busCall('NameHasOwner', 's', [service]))[0]) return;
				await delay(10);
			}
			assert.fail(mode + ': daemon still owns its name after shutdown');
		}
	};
	const set = (name, val) => record(name + ':set', 'SetProperty', 'ssv', [name, '/added', {signature:'s',value:val}]);
	const get = name => record(name + ':get', 'GetAllProperties', 'ss', [name,'/']);
	await session.startBus();
	try {
		observer = await DBusClient.connect(session.router);
		await observer.busCall('AddMatch', 's', ["type='signal',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='" + service + "'"]);
		observer.onSignal(signal => {
			if (signal.member === 'NameOwnerChanged' && signal.values[0] === service) {
				const [, oldOwner, newOwner] = signal.values;
				transitions.push(oldOwner ? (newOwner ? 'replaced' : 'released') : 'acquired');
			}
		});
		await start();
		for (const name of Object.keys(malformed)) { await get(name); await set(name,'repaired'); }
		setFault('denied');
		await get('denied');
		await record('denied:list','ListChannels','',[]);
		assert(faults > 1, mode + ': denied open/readdir faults not both reached');
		setFault('');
		await set('restart','pending');
		assert.equal(await readFile(join(channelDir,'restart.xml'),'utf8'), original, 'write must still be pending');
		await stop();
		for (const name of [...Object.keys(malformed),'restart']) await snapshot(name);
		await start();
		await record('restart:reloaded','GetProperty','ss',['restart','/added']);
		setFault('readonly');
		await get('readonly-save');
		await set('readonly-save','not persisted');
		await delay(6500);
		assert(faults > 0, mode + ': readonly save fault not reached');
		await snapshot('readonly-save', 'failed:');
		assert.equal(trace['failed:readonly-save.xml'], Buffer.from(original).toString('hex'));
		assert.equal(trace['failed:readonly-save.xml.new'], 'ENOENT');
		await record('readonly-save:cached','GetProperty','ss',['readonly-save','/added']);
		await get('readonly');
		await set('readonly','not persisted');
		await record('readonly:reset','ResetProperty','ssb',['readonly','/',true]);
		assert(faults > 0, mode + ': readonly fault not reached');
		for (const code of Object.keys(resetErrnos)) {
			const name = 'reset-' + code.toLowerCase();
			await get(name);
			setFault(code);
			await record(name + ':reset', 'ResetProperty','ssb',[name,'/',true]);
			assert(faults > 0, mode + ': reset fault not reached: ' + code);
			await snapshot(name);
			setFault('');
		}
		setFault('full');
		await set('rename','not persisted');
		await set('full','not persisted');
		await set('full-zero','not persisted');
		await set('healthy','persisted');
		await delay(6500);
		assert(faults >= 2, mode + ': ENOSPC faults not both reached');
		await snapshot('full','failed:');
		await snapshot('full-zero','failed:');
		await snapshot('healthy','failed:');
		await snapshot('rename','failed:');
		assert.equal(trace['failed:rename.xml'], Buffer.from(original).toString('hex'));
		assert.ok(trace['failed:rename.xml.new'].length > 100);
		assert.equal(trace['failed:full.xml'], Buffer.from(original).toString('hex'));
		assert.equal(trace['failed:full.xml.new'].length, 80);
		assert.equal(trace['failed:full-zero.xml'], Buffer.from(original).toString('hex'));
		assert.equal(trace['failed:full-zero.xml.new'], '');
		assert.notEqual(trace['failed:healthy.xml'], Buffer.from(original).toString('hex'));
		await record('full:cached','GetProperty','ss',['full','/added']);
		setFault('');
		await stop();
		await snapshot('full','stopped:');
		await snapshot('rename','stopped:');
		await snapshot('full-zero','stopped:');
		await snapshot('readonly-save','stopped:');
		await snapshot('readonly','stopped:');
		for (const name of ['full','full-zero','readonly-save','rename']) {
			for (const ext of ['.xml','.xml.new']) assert.equal(trace['stopped:' + name + ext],trace['failed:' + name + ext],mode + ': failed dirty channel retried on stop');
		}
		await start();
		await record('full:reloaded','GetProperty','ss',['full','/added']);
		await record('readonly:reloaded','GetProperty','ss',['readonly','/added']);
		await record('readonly-save:reloaded','GetProperty','ss',['readonly-save','/added']);
		await record('full-zero:reloaded','GetProperty','ss',['full-zero','/added']);
		await record('healthy:reloaded','GetProperty','ss',['healthy','/added']);
		await record('rename:reloaded','GetProperty','ss',['rename','/added']);
	} finally {
		await stop();
		// The observer stays connected throughout all three lifetimes.
		await observer?.busCall('GetId');
		trace['owner:transitions'] = transitions;
		observer?.close();
		session.bus.raise(15); await session.bus.exited;
	}
	assert.deepEqual(transitions, ['acquired','released','acquired','released','acquired','released']);
	return trace;
}

// Real startup failure when a file occupies the channel directory or its parent.
async function startupFailure(mode, parentFile) {
	const dir = join(tmp, mode + '-startup-' + parentFile);
	const blocked = join(dir, parentFile ? 'xfce4/xfconf' : stem);
	await mkdir(resolve(blocked, '..'), { recursive: true });
	await writeFile(blocked, 'not a directory');
	const session = new Session({ base, persist: { mount: config, nodeDir: dir }, busMode });
	await session.startBus();
	let peer;
	try {
		peer = await DBusClient.connect(session.router);
		let message;
		// Only the pid and the wall clock time of a GLib log line may differ.
		const stable = text => text.replace(/\((xfconfd):\d+\)/g, '($1:PID)').replace(/\d\d:\d\d:\d\d\.\d\d\d/g, 'TIME');
		if (mode === 'wasm') {
			const proc = await session.start('xfconfd', [], { persist: session.persist });
			assert.equal(await proc.exited, 1);
			message = stable(proc.lines.filter(line => line.stream === 'stderr').map(line => line.text + '\n').join(''));
			assert.match(message, /Unable to create configuration directory "[^"\n]*"/, inspect(proc.lines));
		} else {
			const owner = await DBusClient.connect(session.router);
			let stderr = '';
			try {
				// Emscripten reports its stderr as a terminal, so GLib colors its log lines.
				await startNativeXfconfd({ peer: owner, readBody, fs: { mkdir: (path, recursive) => mkdir(join(dir, path.slice(config.length+1)), {recursive}) }, configHome: config, configDirs: ['/etc/xdg'], user: {name:'xfce',groups:[]}, search:'?native-xfconfd=1', isatty: true, onStderr: text => { stderr += text; } });
				assert.fail('startup should fail');
			} catch (error) { assert.equal(error.message, 'Native xfconfd exited with status 1'); }
			finally { owner.close(); }
			message = stable(stderr);
		}
		assert.deepEqual(await peer.busCall('NameHasOwner','s',[service]),[false]);
		return message;
	} finally { peer?.close(); session.bus.raise(15); await session.bus.exited; }
}

try {
	for (const parentFile of [false,true]) {
		const reference = await startupFailure('wasm',parentFile);
		const native = await startupFailure('native',parentFile);
		assert.equal(native, reference, 'startup failure: ' + parentFile);
	}
	console.log('2/2 blocked-directory startup observations');
	if (!process.argv.includes('--startup-only')) {
		const reference = await run('wasm');
		const native = await run('native');
		let failed = 0;
		for (const [key, expected] of Object.entries(reference)) {
			try { assert.deepEqual(native[key], expected); }
			catch { failed++; console.error('FAIL', key, '\nwasm:', inspect(expected,{depth:8}), '\nnative:', inspect(native[key],{depth:8})); }
		}
		console.log((Object.keys(reference).length - failed) + '/' + Object.keys(reference).length + ' differential observations on ' + busMode + ' bus');
		if (failed) throw new Error(failed + ' differential observations differed');
	}
	// Emscripten's in-process bus termination sets Node's global exitCode
	// to 143; only test assertions should decide the harness result.
	process.exitCode = 0;
} finally { await rm(tmp,{recursive:true,force:true}); }
