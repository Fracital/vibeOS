// Behavior differential of one build: the wasm xfconfd (?native-xfconfd=0)
// against the JS port (?native-xfconfd=1) in the real vibeOS session, same
// D-Bus calls from a client on the session bus, comparing replies, error
// names and messages, PropertyChanged and PropertyRemoved signals, the
// channel files on disk byte for byte, the 5 s write timeout, the peer and
// introspection interfaces, an xfconf-query client and SIGTERM. Each side
// starts by removing the test channels this suite writes.
//
// XFCONFD_BROWSER=Chromium|Firefox, XFCONFD_DIST=<built dist> (default
// dist), XFCONFD_OUT=<dir> for the JSON results (default .parity),
// XFCONFD_QUERY=<extra query> added to both URLs (for example
// native-xfconf-query=0). Firefox runs headed: VIBEOS_FIREFOX_HEADED=1
// under xvfb-run -a.
import {createServer} from 'node:http';
import {createReadStream, mkdirSync, writeFileSync} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve, extname, join} from 'node:path';
import {createServer as createTCP} from 'node:net';
import assert from 'node:assert/strict';
import {launchBrowser, openPage, pause} from '../../../../tooling/cdp-browser.mjs';
import {startFirefox} from '../../../../tooling/xfwm-firefox-bidi.mjs';

const browser = process.env.XFCONFD_BROWSER;
assert.ok(['Chromium', 'Firefox'].includes(browser));
const root = resolve(process.env.XFCONFD_DIST ?? 'dist');
const outDir = resolve(process.env.XFCONFD_OUT ?? '.parity');
const extra = process.env.XFCONFD_QUERY ?? '';
mkdirSync(outDir, {recursive: true});
const mime = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.wasm':'application/wasm','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.data':'application/octet-stream','.gz':'application/octet-stream'};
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
async function boot(query) {
	const url = site + '/' + query;
	await (browser === 'Chromium' ? page.goto(url) : host.send('browsingContext.navigate', {context: host.context, url, wait: 'none'}));
	const start = Date.now();
	for (;;) {
		try { if (await page.eval(`(async()=>{const s=${S};if(!s)return false;await s.ready;return true;})()`)) break; } catch {}
		if (Date.now() - start > 120000) {
			const tail = await page.eval(`(()=>{const f=document.querySelector("iframe.vo-native-session-frame");const s=f?.contentWindow?.vibeosSession;return JSON.stringify({frame:!!f,src:f?.src??null,session:!!s,shell:document.getElementById("vibeos-root")?.getAttribute("data-native-shell")??null,lines:s?s.lines.slice(-60):null});})()`).catch(error => String(error));
			console.error('session tail', tail);
			throw Error('session did not start for ' + query);
		}
		await pause(250);
	}
	// A failed read under load counts as "still covered" until the deadline.
	const covered = () => page.eval('(()=>{const l=document.getElementById("vo-loader");return !!l&&l.getClientRects().length>0&&getComputedStyle(l).opacity!=="0";})()').catch(() => true);
	for (const until = Date.now() + 180000; await covered();) {
		if (Date.now() > until) throw Error('boot splash did not clear for ' + query);
		await pause(250);
	}
	await pause(1500);
	return page.eval(`(()=>{const s=${S};return {ports:(s.services.nativePorts??[]).map(p=>p.id),xfconfd:s.processes().filter(p=>p.name==='xfconfd').map(p=>p.runtime)};})()`);
}

// Runs in the page. Each step is its own evaluation so no single CDP or
// BiDi call outlives its timeout; results come back as JSON text.
const install = async function () {
	const frame = document.querySelector('iframe.vo-native-session-frame');
	const s = frame.contentWindow.vibeosSession;
	const {DBusClient} = await import(new URL('dbus-js-client.mjs', frame.contentWindow.location.href).href);
	const service = 'org.xfce.Xfconf', objectPath = '/org/xfce/Xfconf';
	const dir = '/home/user/.config/xfce4/xfconf/xfce-perchannel-xml/';
	const prefix = 'xfconfd-diff-';
	const sleep = ms => new Promise(r => setTimeout(r, ms));
	const peer = await DBusClient.connect(s.services.bus.router);
	const signals = [];
	await peer.busCall('AddMatch', 's', ["type='signal',interface='org.xfce.Xfconf'"]);
	peer.onSignal(signal => {
		if (signal.interface === service && String(signal.values?.[0]).startsWith(prefix)) signals.push([signal.member, signal.values]);
	});
	const owner = [];
	await peer.busCall('AddMatch', 's', ["type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged',arg0='org.xfce.Xfconf'"]);
	peer.onSignal(signal => { if (signal.member === 'NameOwnerChanged' && signal.values?.[0] === service) owner.push(signal.values[2] ? 'gained' : 'lost'); });
	const json = value => JSON.stringify(value, (key, v) =>
		typeof v === 'bigint' ? {bigint: String(v)} : v instanceof Map ? {map: [...v]} : v instanceof Uint8Array ? {bytes: [...v]} : v);
	const fs = (op, path, data) => s.fs(op, path, data);
	const exists = async name => { try { return await fs('exists', dir + name + '.xml'); } catch (error) { return 'error ' + error.message; } };
	const text = async name => { try { return await fs('text', dir + name + '.xml'); } catch (error) { return {error: error.message}; } };
	const invoke = async (member, signature, values, iface = service) => {
		let result;
		try { result = await peer.call({destination: service, path: objectPath, interface: iface, member, signature, values}); }
		catch (error) { result = {name: error.name, message: error.message}; }
		// GMainLoop idles run after the method reply; collect each call's
		// signals until none has arrived for 150 ms (at most 3 s). A fixed
		// 150 ms let the wasm daemon's three PropertyRemoved signals of a
		// ResetProperty land on the next call in Firefox on 2026-12-02.
		await sleep(150);
		for (let seen = signals.length, waited = 0; waited < 3000; waited += 150) {
			await sleep(150);
			if (signals.length === seen) break;
			seen = signals.length;
		}
		return {member, values, result, signals: signals.splice(0)};
	};
	const xfconfdPid = () => s.processes().find(p => p.name === 'xfconfd')?.pid;
	window.__xfconfd = {
		json, invoke, exists, text, sleep, peer, owner, fs, dir, prefix, xfconfdPid,
		async clean() {
			let names = [];
			try { names = await fs('list', dir); } catch {}
			for (const name of names) if (name.startsWith(prefix)) await fs('unlink', dir + name);
			return names.filter(name => name.startsWith(prefix));
		},
		async put(name, body) { await fs('write', dir + name + '.xml', body); },
		async query(args) {
			const buffers = {1: [], 2: []};
			const {pid} = s.spawn(['xfconf-query', ...args], {pipe(fd, bytes) { buffers[fd].push(...bytes); }});
			const status = await Promise.race([s.kernel.exited(pid), sleep(60000).then(() => null)]);
			const t = fd => new TextDecoder().decode(Uint8Array.from(buffers[fd]));
			return status == null ? {timeout: true, stdout: t(1), stderr: t(2)} : {status, stdout: t(1), stderr: t(2)};
		},
		async term(name) {
			const pid = xfconfdPid();
			const set = await invoke('SetProperty', 'ssv', [name, '/pending', {signature: 's', value: 'flushed by SIGTERM'}]);
			const before = await exists(name);
			s.kill(pid, 15);
			const status = await Promise.race([s.kernel.exited(pid), sleep(30000).then(() => null)]);
			await sleep(500);
			const [has] = await peer.busCall('NameHasOwner', 's', [service]);
			return {set, before, status, after: await text(name), owned: has, running: s.processes().filter(p => p.name === 'xfconfd').length};
		},
	};
	return true;
};

const P = 'xfconfd-diff-';
const v = (signature, value) => ({signature, value});
const big = n => ({__big: String(n)});
const xml = (name, body, attributes = '') => '<?xml version="1.1" encoding="UTF-8"?>\n\n<channel name="' + name + '" version="1.0"' + attributes + '>\n' + body + '</channel>\n';
const prop = (name, type, value, attrs = '') => '<property name="' + name + '" type="' + type + '" value="' + value + '"' + attrs + '/>';
const branch = (name, children) => '<property name="' + name + '" type="empty">' + children + '</property>';
// Channel files placed in the user's directory before the daemon loads them.
const fixtures = {
	[P + 'values']: xml(P + 'values', prop('int', 'int', '-42') + prop('uint', 'uint', '4000000000') + prop('int64', 'int64', '-9223372036854775808') +
		prop('uint64', 'uint64', '18446744073709551615') + prop('double', 'double', '0.10000000000000001') + prop('true', 'bool', 'true') +
		prop('false', 'bool', 'false') + prop('string', 'string', '&lt;&amp;&gt;&quot;&#x9;') + prop('char', 'char', '-128') + prop('uchar', 'uchar', '255') +
		prop('int16', 'int16', '-1234') + prop('uint16', 'uint16', '65000') + prop('float', 'float', '1.25') + prop('octal', 'int', '077') +
		prop('hex', 'uint', '0xff') + prop('bad', 'int', 'nonsense') + prop('after', 'int', '2') +
		'<property name="array" type="array"><value type="int" value="1"/><value type="string" value="two"/><value type="bool" value="true"/><value type="double" value="2.5"/></property>' +
		'<property name="strv" type="array"><value type="string" value="a"/><value type="string" value="b&amp;c"/></property>' +
		branch('branch', prop('a', 'int', '1') + branch('inner', prop('b', 'string', 'deep'))) + branch('empty', '')),
	[P + 'text']: xml(P + 'text', '<property name="name" type="string" value="&lt;&amp;&#xA;"/>ignored text<![CDATA[ignored]]>' + prop('after', 'int', '3')),
	[P + 'broken']: xml(P + 'broken', prop('ok', 'int', '1') + '<property name="cut" type="int" value="2"').slice(0, -20),
	[P + 'locks']: xml(P + 'locks', prop('locked', 'int', '1', ' locked="*"') + prop('free', 'int', '2'), ' locked="*"'),
	[P + 'paths']: xml(P + 'paths', prop('a/b', 'int', '1') + prop('odd!name', 'int', '3') + prop('after', 'int', '2')),
};
// [name, member, signature, values], run in order on both sides.
const calls = [];
const add = (member, signature, ...values) => calls.push([member, signature, values]);
for (const [c, p] of [['missing', '/x'], ['', '/x'], ['bad/name', '/x'], [P + 'values', 'bad'], [P + 'values', '/'], [P + 'values', '/a!'], [P + 'values', '/a//b'], [P + 'values', '/a/'], [P + 'values', '']])
	add('GetProperty', 'ss', c, p);
for (const p of ['/int', '/uint', '/int64', '/uint64', '/double', '/true', '/false', '/string', '/char', '/uchar', '/int16', '/uint16', '/float', '/octal', '/hex', '/bad', '/after', '/array', '/strv', '/branch', '/branch/a', '/branch/inner/b', '/empty'])
	add('GetProperty', 'ss', P + 'values', p);
for (const member of ['PropertyExists', 'IsPropertyLocked', 'GetAllProperties'])
	for (const [c, p] of [['missing', '/x'], [P + 'values', '/bad'], [P + 'values', '/'], [P + 'values', ''], [P + 'values', '/branch'], [P + 'values', '/float'], [P + 'locks', '/locked'], [P + 'locks', '/free'], ['', '/x'], ['bad/name', '/x']])
		add(member, 'ss', c, p);
for (const c of [P + 'values', P + 'text', P + 'broken', P + 'locks', P + 'paths']) add('GetAllProperties', 'ss', c, '/');
add('GetAllProperties', 'ss', P + 'values', '/branch');
add('IsPropertyLocked', 'ss', 'xfwm4', '/general/theme');
add('IsPropertyLocked', 'ss', 'xsettings', '/Net/ThemeName');
add('SetProperty', 'ssv', P + 'locks', '/locked', v('i', 5));
add('SetProperty', 'ssv', P + 'locks', '/new', v('i', 5));
add('SetProperty', 'ssv', P + 'values', '/int', v('i', 7));
add('SetProperty', 'ssv', P + 'values', '/int', v('i', 7));
add('SetProperty', 'ssv', P + 'values', '/int', v('s', 'now text'));
add('SetProperty', 'ssv', P + 'values', '/float', v('d', 0.5));
add('SetProperty', 'ssv', P + 'new', '/scalar', v('i', 1));
add('SetProperty', 'ssv', P + 'new', '/types', v('av', [v('q', 65000), v('n', -1234), v('y', 255), v('t', big(18446744073709551615n)), v('x', big(-9223372036854775808n)), v('b', true), v('d', 0.1), v('s', 'x'), v('u', 4294967295), v('i', -7)]));
add('GetProperty', 'ss', P + 'new', '/types');
add('SetProperty', 'ssv', P + 'new', '/empty', v('av', []));
add('SetProperty', 'ssv', P + 'new', '/strv', v('as', ['a', 'b&c']));
add('SetProperty', 'ssv', P + 'new', '/strv', v('as', ['a', 'b&c']));
add('GetProperty', 'ss', P + 'new', '/strv');
add('SetProperty', 'ssv', P + 'new', '/escape', v('s', '<&>"\'\r\n\t'));
add('SetProperty', 'ssv', P + 'new', '/doubles', v('av', [v('d', 1e18), v('d', 1e-9), v('d', 1 + 2 ** -17), v('d', Number.MAX_VALUE), v('d', 2 ** -1022)]));
add('SetProperty', 'ssv', P + 'new', '/unsupported', v('o', '/x'));
add('SetProperty', 'ssv', P + 'new', '/nested', v('av', [v('av', [v('i', 1)]), v('o', '/x'), v('s', 'kept')]));
add('GetProperty', 'ss', P + 'new', '/nested');
add('SetProperty', 'ssv', P + 'new', '/tree/a', v('i', 1));
add('SetProperty', 'ssv', P + 'new', '/tree/b/c', v('b', false));
add('SetProperty', 'ssv', P + 'new', '/bad name', v('i', 1));
add('SetProperty', 'ssv', '', '/x', v('i', 1));
add('SetProperty', 'ss', P + 'new', '/x');
add('GetAllProperties', 'ss', P + 'new', '/');
add('ResetProperty', 'ssb', P + 'new', '/nested', false);
add('ResetProperty', 'ssb', P + 'new', '/tree', false);
add('ResetProperty', 'ssb', P + 'new', '/tree', true);
add('ResetProperty', 'ssb', P + 'new', '/missing', false);
add('ResetProperty', 'ssb', P + 'new', '/', false);
add('ResetProperty', 'ssb', P + 'new', '', true);
add('ResetProperty', 'ssb', P + 'values', '/branch', true);
add('ResetProperty', 'ssb', P + 'values', '/strv', false);
add('ResetProperty', 'ssb', 'missing', '/', true);
add('ResetProperty', 'ssb', P + 'paths', '/', true);
add('NoSuchMethod', '', );
add('Ping', '', );
calls.push(['Ping', '', [], 'org.freedesktop.DBus.Peer'], ['GetMachineId', '', [], 'org.freedesktop.DBus.Peer'], ['Introspect', '', [], 'org.freedesktop.DBus.Introspectable'],
	['Get', 'ss', [service(), 'x'], 'org.freedesktop.DBus.Properties'], ['GetAll', 's', [service()], 'org.freedesktop.DBus.Properties'], ['GetAll', 's', ['org.example.None'], 'org.freedesktop.DBus.Properties']);
function service() { return 'org.xfce.Xfconf'; }

async function suite(side) {
	const out = {};
	await page.eval('(' + install.toString() + ')()');
	out.cleaned = await page.eval('window.__xfconfd.clean()');
	for (const [name, body] of Object.entries(fixtures)) await page.eval('window.__xfconfd.put(' + JSON.stringify(name) + ',' + JSON.stringify(body) + ')');
	const revive = 'JSON.parse(' + '%s' + ',(k,x)=>x&&typeof x==="object"&&"__big" in x?BigInt(x.__big):x)';
	for (const [i, [member, signature, values, iface]] of calls.entries()) {
		const args = revive.replace('%s', JSON.stringify(JSON.stringify(values)));
		const key = String(i).padStart(3, '0') + ' ' + (iface ? iface.split('.').pop() + '.' : '') + member + ' ' + JSON.stringify(values);
		out[key] = JSON.parse(await page.eval('window.__xfconfd.invoke(' + JSON.stringify(member) + ',' + JSON.stringify(signature) + ',' + args + (iface ? ',' + JSON.stringify(iface) : '') + ').then(window.__xfconfd.json)'));
		console.error(side, key.slice(0, 100));
	}
	// The 5 s write timeout: a first change to a new channel is on disk after
	// WRITE_TIMEOUT, not before. schedule_save () adds the timer only when
	// none is pending (save_id == 0), so a save left by the SetProperty calls
	// above would write the timer channel early, at whatever point those
	// calls reached. Wait it out first. On 2026-12-02 the wasm daemon wrote
	// the channel before the 3 s read in Chromium and after it in Firefox.
	await page.eval('window.__xfconfd.sleep(6000).then(()=>true)');
	out['timer set'] = JSON.parse(await page.eval('window.__xfconfd.invoke("SetProperty","ssv",["' + P + 'timer","/x",{signature:"i",value:1}]).then(window.__xfconfd.json)'));
	out['timer 1 s'] = await page.eval('window.__xfconfd.sleep(1000).then(()=>window.__xfconfd.exists("' + P + 'timer"))');
	out['timer 3 s'] = await page.eval('window.__xfconfd.sleep(2000).then(()=>window.__xfconfd.exists("' + P + 'timer"))');
	out['timer 9 s'] = await page.eval('window.__xfconfd.sleep(6000).then(()=>window.__xfconfd.exists("' + P + 'timer"))');
	// The channel writer drops int16 and uint16 values in place, so a listing
	// right after the resets above depends on whether the 5 s save has run.
	// About 40 calls of 150 ms each put it at that boundary, and the wasm
	// daemon fell on either side from run to run (2026-12-02: after the save
	// in Chromium, before it in Firefox). Every save has run by now.
	out['GetAllProperties values after the saves'] = JSON.parse(await page.eval('window.__xfconfd.invoke("GetAllProperties","ss",["' + P + 'values","/"]).then(window.__xfconfd.json)'));
	for (const name of ['values', 'text', 'broken', 'locks', 'paths', 'new', 'timer']) out['file ' + name] = await page.eval('window.__xfconfd.text("' + P + name + '")');
	out['ListChannels test channels'] = JSON.parse(await page.eval('window.__xfconfd.invoke("ListChannels","",[]).then(r=>window.__xfconfd.json(r.result.filter?r.result[0].filter(c=>c.startsWith("' + P + '")).sort():r.result))'));
	out['xfconf-query list'] = await page.eval('window.__xfconfd.query(["-c","' + P + 'values","-l","-v"])');
	out['xfconf-query get'] = await page.eval('window.__xfconfd.query(["-c","' + P + 'new","-p","/types"])');
	out['xfconf-query set'] = await page.eval('window.__xfconfd.query(["-c","' + P + 'new","-p","/scalar","-s","9"])');
	out['xfconf-query read back'] = JSON.parse(await page.eval('window.__xfconfd.invoke("GetProperty","ss",["' + P + 'new","/scalar"]).then(window.__xfconfd.json)'));
	out['SIGTERM'] = JSON.parse(await page.eval('window.__xfconfd.term("' + P + 'term").then(window.__xfconfd.json)'));
	out['owner changes'] = await page.eval('window.__xfconfd.owner.slice()');
	await page.eval('window.__xfconfd.clean()');
	return out;
}

let failed = 0;
const t0 = Date.now();
try {
	const port = await freePort();
	if (browser === 'Chromium') {
		host = await launchBrowser(port, 'xfconfd-behavior');
		page = await openPage(host.endpoint, {width: 1280, height: 900});
	} else {
		host = await startFirefox({port, width: 1280, height: 900, onError: () => {}});
		page = {eval: host.evaluate};
	}
	const q = id => '?native-xfconfd=' + id + (extra ? '&' + extra : '');
	console.error('boot wasm', Date.now() - t0);
	const refState = await boot(q(0));
	assert.ok(!refState.ports.includes('xfconfd'));
	assert.deepEqual(refState.xfconfd, ['wasm']);
	const expected = await suite('wasm');
	console.error('boot js', Date.now() - t0);
	const candState = await boot(q(1));
	assert.ok(candState.ports.includes('xfconfd'));
	assert.deepEqual(candState.xfconfd, ['js']);
	const actual = await suite('js');
	writeFileSync(join(outDir, 'xfconfd-behavior-' + browser + '.json'), JSON.stringify({browser, refState, candState, expected, actual}, null, 2));
	for (const [name, value] of Object.entries(expected)) {
		if (name === 'cleaned') continue;
		if (JSON.stringify(value) === JSON.stringify(actual[name])) console.log('PASS', name);
		else { failed++; console.log('DIFF', name, JSON.stringify({wasm: value, js: actual[name]})); }
	}
	const total = Object.keys(expected).length - 1;
	console.log(browser, (total - failed) + '/' + total, 'observations match');
} catch (error) {
	console.error(error); failed++;
} finally {
	if (browser === 'Chromium') { await page?.close(); await host?.close(); } else await host?.stop();
	server.close();
}
process.exitCode = failed ? 1 : 0;
