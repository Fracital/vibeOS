import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorker, xfceAboutInfo, aboutWindow, docsUrl, docsUrlSlug, readRcBool, writeRcBool, parseRc, serializeRc } from '../main.worker.ts';
import { xfceContributors } from '../contributors.ts';
import { aboutDialog } from '../xfce4-about-dialog.ts';

test('upstream component, contributor and license data', () => {
	assert.equal(xfceAboutInfo.length, 11);
	assert.equal(xfceContributors.length, 7);
	assert.equal(xfceContributors.filter(group => group.contributors === null).length, 1);
	assert.deepEqual(aboutWindow, {title: 'About the Xfce Desktop Environment', width: 500, height: 480});
	assert.deepEqual(Object.keys(aboutDialog.licenses).sort(), ['BSD', 'GPL', 'LGPL']);
	assert.match(aboutDialog.licenses.GPL, /GNU GENERAL PUBLIC LICENSE/);
});

test('worker resolves icons, keeps links inert like the wasm build, and unsubscribes', async () => {
	const lookups = [], messages = [], opened = [], spawned = [], warnings = [];
	let unsubscribed = false, displayUnsubscribed = false, aborted = 0;
	const files = new Map();
	const worker = await createWorker({services: {env: {HOME: '/home/user', LANG: 'C.UTF-8', PATH: '/usr/bin:/bin'}, fs: {
		async readFile(path) { if (!files.has(path)) throw Error('not found'); return files.get(path); },
		async stat(path) { if (path !== '/usr/bin/xfce-open') throw Error('ENOENT'); return {}; },
		async mkdir() {},
		async writeFileAtomic(path, bytes) { files.set(path, bytes); },
	}, display: {
		monitors() { return [{ id: 'primary', scale: 2 }]; },
		activeMonitor() { return 'primary'; },
		subscribe() { return () => { displayUnsubscribed = true; }; },
	}, icons: {
		async lookup(name, size, scale) { lookups.push([name, size, scale]); return {url: '/icons/' + name}; },
		subscribe() { return () => { unsubscribed = true; }; },
	}, launcher: {async openUri(uri) { opened.push(uri); }, async spawnCapture(argv) { spawned.push(argv); return {stdout: new Uint8Array(), stderr: new Uint8Array(), status: 0}; }}}, send(type, payload) { messages.push({type, payload}); }},
	{ stdout: () => {}, stderr: bytes => warnings.push(new TextDecoder().decode(bytes)), abort: () => aborted++, prgname: 'xfce4-about', pid: 7, color: false, fatalWarnings: true });
	await worker.receive({type: 'ready'});
	assert.equal(lookups.length, 15);
	assert.ok(lookups.every(([, , scale]) => scale === 2));
	assert.equal(messages[0].type, 'icons');
	assert.equal(messages[0].payload['xfce4-logo'], '/icons/xfce4-logo');
	const uri = docsUrl + 'xfwm4' + docsUrlSlug;
	await worker.receive({type: 'open-uri', payload: uri});
	assert.deepEqual(opened, []);
	assert.match(warnings[0], /^\n\(xfce4-about:7\): Gtk-WARNING \*\*: \d\d:\d\d:\d\d\.\d{3}: Unable to show 'https:\/\/docs\.xfce\.org\/xfce\/xfwm4\/start': Operation not supported\n$/);
	assert.equal(aborted, 1);
	await worker.receive({type: 'help'});
	assert.equal(messages.at(-1).type, 'help-confirm');
	await worker.receive({type: 'help-auto', payload: true});
	assert.equal(new TextDecoder().decode(files.get('/home/user/.config/xfce4/help.rc')), 'auto-online=true\n\n');
	await worker.receive({type: 'help-response', payload: true});
	await worker.receive({type: 'help'});
	const help = ['/usr/bin/xfce-open', '--launch', 'WebBrowser', 'https://docs.xfce.org/help.php?version=4.21&locale=C'];
	assert.deepEqual(spawned, [help, help]);
	assert.match(warnings.at(-1), /^libxfce4ui-Message: \d\d:\d\d:\d\d\.\d{3}: startup notification not supported for wayland sessions\n$/);
	await worker.receive({type: 'help-response', payload: false});
	assert.equal(new TextDecoder().decode(files.get('/home/user/.config/xfce4/help.rc')), 'auto-online=false\n\n');
	await worker.receive({type: 'help'});
	assert.equal(messages.at(-1).type, 'help-confirm');
	worker.dispose();
	assert.equal(unsubscribed, true);
	assert.equal(displayUnsubscribed, true);
});

test('help.rc follows XfceRcSimple groups, booleans and flush format', () => {
	assert.equal(readRcBool('auto-online = Yes\n', 'auto-online'), true);
	assert.equal(readRcBool('auto-online=ON', 'auto-online'), true);
	assert.equal(readRcBool('auto-online=1', 'auto-online'), false);
	assert.equal(readRcBool('auto-online=true\n[Group]\nx=1\n', 'auto-online'), undefined);
	assert.equal(readRcBool('[Group]\nauto-online=true\n', 'auto-online'), true);
	assert.equal(writeRcBool('', 'auto-online', true), 'auto-online=true\n\n');
	// simple_parse_line rejects one-character keys; comments are not kept.
	assert.equal(writeRcBool('# note\nxx = a b \\ \nz=1\nauto-online=true\n[G]\nyy=2\n', 'auto-online', false), 'xx=a b\\ \\ \nauto-online=true\n\n[G]\nyy=2\nauto-online=false\n\n');
	assert.equal(writeRcBool('auto-online=true\n', 'auto-online', false), 'auto-online=false\n\n');
	assert.equal(serializeRc(parseRc('kk=\\ lead\\ttab\\\\x\n')), 'kk=\\ lead\\ttab\\\\x\n\n');
});
