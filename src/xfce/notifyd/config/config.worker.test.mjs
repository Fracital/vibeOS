import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createConfigWorker } from './config.worker.ts';

function fixture({ initial = [['/log-max-size-enabled', true], ['/theme', 'Default'], ['/applications/known_applications', ['demo']]], themes = ['Default', 'Smoke'], files = new Map(), notifyFails = false, spawnFails = false } = {}) {
	const values = new Map(initial);
	const writes = [], calls = [], messages = [], subscriptions = new Set(), spawns = [], opened = [];
	let change;
	const channel = {
		getProperty: async (path, fallback) => values.get(path) ?? fallback,
		hasProperty: async path => values.has(path),
		setProperty: async (path, value, signature) => { values.set(path, value); writes.push([path, value, signature]); change?.(channel, path, value); },
		resetProperty: async path => { values.delete(path); change?.(channel, path, undefined); },
		prefetch: async () => {},
		connect: (_, cb) => { change = cb; return 42; },
		disconnect: id => { assert.equal(id, 42); change = undefined; },
	};
	const bus = {
		async call(destination, path, iface, method, signature, args) {
			calls.push([destination, method, signature, args]);
			switch (method) {
				case 'NameHasOwner': return [true];
				case 'GetCapabilities': return [['body', 'sound']];
				case 'GetServerInformation': return ['Xfce Notify Daemon', 'Xfce', '0.9.7', '1.2'];
				case 'GetAppIdCounts': return [[['demo', 3]]];
				case 'List': return [[['id', 1000000n, 'UTC', 'demo', 'Demo', '', 'Title', 'Body', [], -1, false]]];
				case 'HasUnread': return [true];
				case 'Notify': if (notifyFails) throw Error('The name org.freedesktop.Notifications was not provided by any .service files'); return [7];
				default: return [];
			}
		},
		subscribe(match, cb) { subscriptions.add(cb); return () => subscriptions.delete(cb); },
	};
	const fs = {
		readDir: async path => { if (path !== '/usr/share/themes') throw Error('ENOENT'); return themes; },
		stat: async () => ({ directory: false }),
		readFile: async path => { if (!files.has(path)) throw Error('ENOENT'); return new TextEncoder().encode(files.get(path)); },
		writeFile: async (path, bytes) => { files.set(path, new TextDecoder().decode(bytes)); },
		mkdir: async () => {},
	};
	let garconSubscribed = false;
	const services = { bus, xfconf: { channel: name => { assert.equal(name, 'xfce4-notifyd'); return channel; } }, fs,
		env: { HOME: '/home/u', LANG: 'de_DE.UTF-8' },
		garcon: { listApplications: async () => [{ id: 'demo.desktop', name: 'Demo', icon: 'demo' }], subscribe: () => { garconSubscribed = true; return () => {}; } },
		icons: { lookup: async () => ({ url: 'blob:demo' }) },
		launcher: { openUri: async uri => { opened.push(uri); }, spawn: async argv => { if (spawnFails) throw Error('xfce-open: not found'); spawns.push(argv); return 5; } } };
	const ctx = { id: 'config', pid: 31, send: (type, payload) => messages.push([type, structuredClone(payload)]), services };
	return { values, writes, calls, messages, subscriptions, spawns, opened, files, ctx, channel, garcon: () => garconSubscribed };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('settings worker uses guest xfconf and log bus, reacts to property signals, cleans up', async () => {
	const f = fixture();
	const worker = await createConfigWorker(f.ctx);
	await worker.receive({ type: 'ready' });
	assert.deepEqual(f.messages.find(([type]) => type === 'daemon')[1], { running: true, sound: true });
	const apps = f.messages.find(([type]) => type === 'applications')[1];
	assert.equal(apps.rebuild, true);
	assert.equal(apps.rows[0].count, 3);
	assert.equal(f.messages.filter(([type]) => type === 'history').at(-1)[1].entries[0].timestamp, 1000000n);
	await worker.receive({ type: 'set-property', payload: { path: '/theme', value: 'Smoke' } });
	await worker.receive({ type: 'application-toggle', payload: { id: 'demo', toggle: 'mute', active: true } });
	await worker.receive({ type: 'history-read', payload: { ids: ['id'] } });
	await flush();
	assert.ok(f.writes.some(([path, value, sig]) => path === '/theme' && value === 'Smoke' && sig === 's'));
	assert.ok(f.writes.some(([path, value, sig]) => path === '/applications/muted_applications' && value[0] === 'demo' && sig === 'av'));
	const notify = f.calls.find(([, method]) => method === 'Notify');
	assert.deepEqual(notify[3][6], [['image-path', { signature: 's', value: 'org.xfce.notification' }], ['sender-pid', { signature: 'x', value: 31n }]]);
	assert.ok(f.calls.some(([, method, sig, args]) => method === 'MarkRead' && sig === 'as' && args[0][0] === 'id'));
	assert.ok(!f.messages.some(([type]) => type === 'config-error'));
	await worker.dispose();
	assert.equal(f.subscriptions.size, 0);
	assert.equal(f.garcon(), false, 'desktop file changes do not rebuild the list');
});

test('startup stores the custom date default like gtk_entry_set_text on the bound entry', async () => {
	const f = fixture();
	await createConfigWorker(f.ctx);
	assert.deepEqual(f.writes.find(([path]) => path === '/date-time-custom-format'), ['/date-time-custom-format', '%a %H:%M:%S', 's']);
	const g = fixture({ initial: [['/date-time-custom-format', '%T'], ['/log-max-size-enabled', true]] });
	await createConfigWorker(g.ctx);
	assert.ok(!g.writes.some(([path]) => path === '/date-time-custom-format'));
});

test('theme preview only for listed themes; unlisted themes join the list; preview failure reaches the view', async () => {
	const f = fixture({ notifyFails: true });
	const worker = await createConfigWorker(f.ctx);
	await worker.receive({ type: 'ready' });
	assert.deepEqual(f.messages.find(([type]) => type === 'config')[1].themes, ['Default', 'Smoke']);
	await f.channel.setProperty('/theme', 'Missing', 's'); await flush(); await flush();
	assert.ok(!f.calls.some(([, method]) => method === 'Notify'), 'no preview for an unlisted theme');
	assert.deepEqual(f.messages.filter(([type]) => type === 'config').at(-1)[1].themes, ['Default', 'Smoke', 'Missing']);
	await f.channel.setProperty('/theme', 'Smoke', 's'); await flush(); await flush();
	assert.deepEqual(f.messages.filter(([type]) => type === 'config').at(-1)[1].themes, ['Default', 'Smoke', 'Missing']);
	assert.match(f.messages.find(([type]) => type === 'preview-error')[1], /not provided by any \.service files/);
	await worker.receive({ type: 'preview' });
	assert.equal(f.messages.filter(([type]) => type === 'preview-error').length, 2);
	await worker.dispose();
});

test('counts are fetched for known_applications changes only; switch lists update rows in place', async () => {
	const f = fixture();
	const worker = await createConfigWorker(f.ctx);
	await worker.receive({ type: 'ready' });
	const counts = () => f.calls.filter(([, method]) => method === 'GetAppIdCounts').length;
	assert.equal(counts(), 1);
	await f.channel.setProperty('/applications/excluded-from-log', ['demo'], 'av'); await flush();
	assert.equal(counts(), 1);
	const update = f.messages.filter(([type]) => type === 'applications').at(-1)[1];
	assert.equal(update.rebuild, false);
	assert.equal(update.rows[0].includeInLog, false);
	for (const cb of f.subscriptions) cb({ member: 'RowAdded', args: ['id'] });
	await flush();
	assert.equal(counts(), 1, 'log signals do not refetch counts');
	await worker.receive({ type: 'application-forget', payload: { id: 'demo' } }); await flush();
	assert.equal(counts(), 2);
	assert.deepEqual(f.messages.filter(([type]) => type === 'applications').at(-1)[1], { rows: [], rebuild: true });
	await worker.dispose();
});

test('help asks first, stores auto-online and opens the versioned help.php URI with xfce-open', async () => {
	const f = fixture();
	const worker = await createConfigWorker(f.ctx);
	await worker.receive({ type: 'help' });
	assert.equal(f.messages.at(-1)[0], 'help-prompt');
	assert.equal(f.spawns.length, 0);
	await worker.receive({ type: 'help-auto', payload: { active: true } });
	assert.equal(f.files.get('/home/u/.config/xfce4/help.rc'), 'auto-online=true\n');
	await worker.receive({ type: 'help-open' });
	await worker.receive({ type: 'help' });
	assert.deepEqual(f.spawns, Array(2).fill(['xfce-open', '--launch', 'WebBrowser', 'https://docs.xfce.org/help.php?version=4.21&locale=de_DE&component=notifyd&page=start']));
	await worker.receive({ type: 'open-link', payload: { uri: 'https://example.org/' } });
	await worker.receive({ type: 'open-link', payload: { uri: 'javascript:alert(1)' } });
	assert.deepEqual(f.opened, ['https://example.org/']);
	await worker.dispose();
	const g = fixture({ spawnFails: true, files: new Map([['/home/u/.config/xfce4/help.rc', 'auto-online=yes\n']]) });
	const other = await createConfigWorker(g.ctx);
	await other.receive({ type: 'help' });
	assert.deepEqual(g.messages.at(-1), ['help-error', 'xfce-open: not found']);
	await other.dispose();
});

test('LC_ALL overrides LC_TIME in the settings snapshot', async () => {
	const f = fixture();
	Object.assign(f.ctx.services.env, { LC_ALL: 'C.UTF-8', LC_TIME: 'fr_FR.UTF-8' });
	const worker = await createConfigWorker(f.ctx);
	await worker.receive({ type: 'ready' });
	assert.equal(f.messages.find(([type]) => type === 'config')[1].locale, 'C.UTF-8');
	await worker.dispose();
});

test('settings snapshot carries actual guest TZif instead of a browser zone approximation', async () => {
	const f = fixture();
	f.ctx.services.env.TZ = 'Europe/Paris';
	const archive = JSON.parse(readFileSync(new URL('../../../../wasm/xfce/vibeos-session-wasm/tzdata/zoneinfo.json', import.meta.url)));
	const read = f.ctx.services.fs.readFile;
	f.ctx.services.fs.readFile = async path => path === '/usr/share/zoneinfo/Europe/Paris'
		? Buffer.from(archive.files[archive.zones['Europe/Paris']], 'base64') : read(path);
	const worker = await createConfigWorker(f.ctx);
	await worker.receive({ type: 'ready' });
	const data = f.messages.find(([type]) => type === 'config')[1];
	assert.equal(data.timezone, 'Europe/Paris');
	assert.ok(data.zone.types.some(t => t.abbreviation === 'CEST'));
	assert.ok(data.zone.transitions.length > 0);
	await worker.dispose();
});
