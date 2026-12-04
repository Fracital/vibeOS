// Real upstream daemon and the current js-dbus-bus onClose peer, not a mock.
// Stage the peer and its wire module from js-dbus-bus in .parity/dbus-onclose/.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const base = pathToFileURL(resolve(root, '.parity/dbus-wasm/www') + '/');
const current = pathToFileURL(resolve(root, '.parity/dbus-onclose') + '/');
const { Session } = await import(new URL('dbus-wasm-scenario.mjs', base));
const { DBusClient } = await import(new URL('dbus-js-client.mjs', current));
const { readBody } = await import(new URL('dbus-wire.mjs', current));
const require = createRequire(import.meta.url);
const { startNativeXfconfd } = require(resolve(root, '.parity/xfconfd-test/xfce/xfconfd/xfconfd.worker.js'));
const busMode = process.argv.includes('--wasm-bus') ? 'wasm' : 'js';
const config = '/home/xfce/.config';
const relative = 'xfce4/xfconf/xfce-perchannel-xml/disconnect.xml';
const service = 'org.xfce.Xfconf';
const path = '/org/xfce/Xfconf';
const tmp = await mkdtemp(resolve(root, '.parity/xfconfd-disconnect-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const original = '<?xml version="1.1"?><channel name="disconnect" version="1.0"><property name="old" type="string" value="old"/></channel>';
const variant = {signature:'s', value:'pending at disconnect'};
const call = (peer, member, signature, values) => peer.call({destination:service,path,interface:service,member,signature,values});

async function run(mode) {
	const dir = join(tmp, mode);
	const filename = join(dir, relative);
	await mkdir(resolve(filename, '..'), {recursive:true});
	await writeFile(filename, original);
	let writes = 0;
	const map = path => {
		if (!path.startsWith(config + '/')) throw Object.assign(new Error('missing'), {code:'ENOENT'});
		return join(dir, path.slice(config.length+1));
	};
	const fs = {
		readFile: path => readFile(map(path)), readDir: path => readdir(map(path)),
		mkdir: (path,recursive) => mkdir(map(path),{recursive}),
		writeFile: (path,data) => { writes++; return writeFile(map(path),data); },
		rename: (a,b) => rename(map(a),map(b)), unlink: path => unlink(map(path)),
	};
	const makeSession = () => new Session({base,persist:{mount:config,nodeDir:dir},busMode});
	let session = makeSession();
	let proc, owner, peer, handle, busStopped = false;
	const start = async () => {
		await session.startBus();
		busStopped = false;
		if (mode === 'wasm') ({proc} = await session.startXfconfd());
		else {
			owner = await DBusClient.connect(session.router);
			assert.equal(typeof owner.onClose, 'function');
			handle = await startNativeXfconfd({peer:owner,readBody,fs,configHome:config,configDirs:['/etc/xdg'],user:{name:'xfce',groups:[]},search:'?native-xfconfd=1'});
		}
		peer = await DBusClient.connect(session.router);
	};
	const stopBus = async () => {
		busStopped = true;
		session.bus.raise(15);
		await session.bus.exited;
	};
	const cleanup = async () => {
		peer?.close(); peer = undefined;
		if (handle) { await handle.dispose(); handle = undefined; }
		owner?.close(); owner = undefined;
		if (proc) { proc.raise(15); await proc.exited; proc = undefined; }
		if (!busStopped) await stopBus();
	};
	try {
		await start();
		await call(peer,'SetProperty','ssv',['disconnect','/added',variant]);
		assert.equal(await readFile(filename,'utf8'),original, 'write must be pending');
		// Kill the bus rather than invoke explicit native dispose or daemon SIGTERM.
		await stopBus();
		let after = original;
		for (let i = 0; i < 100; i++) {
			after = await readFile(filename,'utf8');
			if (after !== original) break;
			await delay(10);
		}
		assert.notEqual(after,original,mode + ': no flush on disconnect within 1 second (save timer is 5 seconds)');
		if (mode === 'wasm') {
			const exit = await Promise.race([proc.exited,delay(1000).then(() => null)]);
			assert.notEqual(exit,null,'wasm daemon failed to exit on name loss');
			proc = undefined;
		} else {
			assert.equal(owner.closed,true);
			assert.equal(writes,1);
			await Promise.all([handle.dispose(),handle.dispose()]);
			assert.equal(writes,1,'disconnect and explicit disposal must share one flush');
			handle = undefined;
		}
		await cleanup();
		session = makeSession();
		await start();
		assert.deepEqual(await call(peer,'GetProperty','ss',['disconnect','/added']),[variant]);
		assert.deepEqual(await call(peer,'GetProperty','ss',['disconnect','/old']),[{signature:'s',value:'old'}]);
		return Buffer.from(after);
	} finally { await cleanup(); }
}

try {
	assert.deepEqual(await run('native'),await run('wasm'));
	console.log('PASS real bus disconnect flush before timer, byte-identical XML, idempotent teardown and reload on ' + busMode + ' bus');
	process.exitCode = 0;
} finally { await rm(tmp,{recursive:true,force:true}); }
