const { test } = require('node:test');
const assert = require('node:assert/strict');
const { port } = require('../../../.parity/taskmanager-tests/xfce/taskmanager/port.js');
const { NativePortRegistry, NativePortRuntime, nativePortIds } = require('../../../.parity/taskmanager-tests/vgtk/platform/nativePorts.js');

function fixture(search) {
	const values = new Map([['/window-width', 500], ['/window-height', 650], ['/window-maximized', true]]);
	const events = [];
	const handlers = new Map();
	const encoder = new TextEncoder();
	const channel = {
		async prefetch() {},
		async getProperty(path, fallback) { return values.get(path) ?? fallback; },
		async setProperty(path, value, signature) {
			values.set(path, value);
			events.push(['setting', path, value, signature]);
		},
		async resetProperty(path) { values.delete(path); },
		connect() { return 1; },
		disconnect() { events.push(['disconnect']); },
	};
	const services = {
		xfconf: { channel(name) { assert.equal(name, 'xfce4-taskmanager'); return channel; } },
		fs: {
			async readDir() { return ['self']; },
			async readFile(path) {
				const files = {
					'/proc/stat': 'cpu  10 0 0 90\ncpu0 10 0 0 90\n',
					'/proc/meminfo': 'MemTotal: 1024 kB\nMemAvailable: 512 kB\n',
					'/proc/self/status': 'Uid: 1000 1000 1000 1000\n',
					'/etc/passwd': 'user:x:1000:1000::/home/user:/bin/sh\n',
				};
				if (!(path in files)) throw Error('ENOENT');
				return encoder.encode(files[path]);
			},
		},
		icons: { async lookup() {}, subscribe() { return () => events.push(['icon-unsubscribe']); } },
		bus: {
			async requestName(name) { events.push(['request', name]); },
			async releaseName(name) { events.push(['release', name]); },
			exportObject(path, iface, methods) {
				handlers.set(iface, methods);
				events.push(['export', path, iface]);
				return () => handlers.delete(iface);
			},
		},
	};
	const registry = new NativePortRegistry([port]);
	const runtime = new NativePortRuntime(registry, search, {
		services,
		async openView(id, options) { events.push(['open', id, options]); },
		async closeView(id) { events.push(['close', id]); },
		send(id, message) { events.push(['message', id, message.type]); },
	});
	return { registry, runtime, values, events, handlers };
}

test('real taskmanager descriptor is opt-in and starts only on demand', async () => {
	const off = fixture('');
	assert.equal(await off.runtime.launch(['xfce4-taskmanager']), false);
	await off.runtime.dispose();
	const { runtime, events, handlers } = fixture('?native-taskmanager=1');
	try {
		await runtime.startBoot();
		assert.equal(runtime.ready('taskmanager'), false);
		assert.equal(await runtime.launch(['/usr/bin/xfce4-taskmanager']), true);
		assert.equal(runtime.ready('taskmanager'), true);
		assert.deepEqual(events.find(e => e[0] === 'open')[2], {
			title: 'Task Manager', kind: 'window', width: 500, height: 650, maximized: true,
			desktopId: 'xfce4-taskmanager.desktop', iconName: 'org.xfce.taskmanager', program: '/usr/bin/xfce4-taskmanager',
		});
		assert.equal(events.filter(e => e[0] === 'request').length, 1);
		await runtime.launch(['xfce4-taskmanager']);
		await handlers.get('org.freedesktop.Application').Activate([]);
		await runtime.launch(['xfce4-taskmanager', '--start-hidden']);
		assert.equal(events.filter(e => e[0] === 'open').length, 3);
		assert.equal(events.filter(e => e[0] === 'request').length, 1);
		await runtime.viewClosed('taskmanager', { width: 700, height: 800, maximized: false, fullscreen: false });
		assert.equal(runtime.ready('taskmanager'), false);
		assert.deepEqual(events.filter(e => e[0] === 'setting'), [
			['setting', '/window-maximized', false, 'b'],
			['setting', '/window-width', 700, 'i'],
			['setting', '/window-height', 800, 'i'],
		]);
		assert.ok(events.some(e => e[0] === 'disconnect'));
		assert.ok(events.some(e => e[0] === 'icon-unsubscribe'));
		assert.ok(events.some(e => e[0] === 'release'));
		assert.equal(handlers.size, 0);
		await runtime.launch(['xfce4-taskmanager']);
		assert.equal(events.filter(e => e[0] === 'open').at(-1)[2].width, 700);
	} finally { await runtime.dispose(); }
});

test('maximized close does not replace stored normal window size', async () => {
	const { runtime, values, events } = fixture('?native-taskmanager=1');
	try {
		await runtime.launch(['xfce4-taskmanager']);
		await runtime.viewClosed('taskmanager', { width: 1920, height: 1080, maximized: true, fullscreen: false });
		assert.equal(values.get('/window-width'), 500);
		assert.equal(values.get('/window-height'), 650);
		assert.equal(events.filter(e => e[0] === 'setting').length, 1);
	} finally { await runtime.dispose(); }
});

test('Identify opt-in is forwarded only for enabled native Task Manager', () => {
	const registry = new NativePortRegistry([port]);
	const page = new URLSearchParams('taskmanager-identify=1&unrelated=1');
	const allWithOthersDisabled = 'native-all=1&' + nativePortIds.filter(id => id !== 'taskmanager').map(id => 'native-' + id + '=0').join('&');
	for (const [search,expected] of [['native-taskmanager=1','1'],[allWithOthersDisabled,'1'],['native-taskmanager=0',null],['',null]]) {
		const session = new URLSearchParams(search);
		registry.forwardOptIns(page,session);
		assert.equal(session.get('taskmanager-identify'),expected);
		assert.equal(session.has('unrelated'),false);
	}
	const session = new URLSearchParams('native-taskmanager=1');
	registry.forwardOptIns(new URLSearchParams('taskmanager-identify=0'),session);
	assert.equal(session.has('taskmanager-identify'),false);
});
