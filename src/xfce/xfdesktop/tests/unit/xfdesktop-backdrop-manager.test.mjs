import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { XfconfChannel, variantFor } from '../../../../vgtk/platform/xfconfChannel.ts';
import { XfdesktopBackdropManager, GetImageMode, xfwMonitorGetConnector } from '../../backdrop/xfdesktop-backdrop-manager.ts';
import { ColorStyle, ImageStyle, G_IO_ERROR, G_IO_ERROR_CANCELLED } from '../../backdrop/types.ts';

const fixture = JSON.parse(readFileSync('src/xfce/xfdesktop/tests/unit/xfdesktop-backdrop-renderer.fixture.json', 'utf8'));
const png = new Uint8Array(Buffer.from(fixture.pngs['rgb-7x5.png'], 'base64'));

class MemoryTransport {
	constructor(entries) { this.store = new Map(entries.map(([path, value]) => [path, variantFor(value)])); }
	async get(_c, path) { return structuredClone(this.store.get(path)); }
	async getAll() { return Object.fromEntries([...this.store].map(([path, value]) => [path, structuredClone(value)])); }
	async set(_c, path, value) { this.store.set(path, value); }
	async reset(_c, path) { this.store.delete(path); }
	subscribe() { return () => {}; }
}

const flush = async () => {
	for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
};

function monitor(id, x, width, height, scale = 1) {
	return { id, x, y: 0, width, height, scale, primary: x === 0, workarea: { x, y: 0, width, height } };
}

async function setup(entries, monitors = [monitor('viewport', 0, 4, 3)]) {
	const channel = new XfconfChannel('xfce4-desktop', new MemoryTransport(entries));
	await channel.prefetch('/');
	const reads = [];
	const listeners = [];
	const screen = {
		display: {
			monitors: () => monitors.map(m => ({ ...m })),
			subscribe: callback => { listeners.push(callback); return () => listeners.splice(listeners.indexOf(callback), 1); },
			activeMonitor: () => monitors[0]?.id,
		},
		windows: { listWorkspaces: () => [{ id: 0, name: 'One' }, { id: 1, name: 'Two' }] },
		fs: {
			readFile: async path => { reads.push(path); if (path === '/wall/a.png' || path === '/wall/b.png') return png; throw Object.assign(Error('No such file'), { gioDomain: 'g-io-error-quark', gioCode: 1 }); },
			readDir: async () => ['a.png', 'b.png'],
			stat: async path => ({ size: 1, mtime: 0, directory: false, mimeType: path.endsWith('.png') ? 'image/png' : 'text/plain' }),
			watch: () => () => {},
		},
	};
	const manager = new XfdesktopBackdropManager(screen, channel);
	const changed = [];
	manager.connect('backdrop-changed', (_m, mon, ws) => changed.push([mon.id, ws.id]));
	const setMonitors = next => { monitors = next; for (const listener of [...listeners]) listener(next); };
	return { channel, manager, changed, reads, screen, setMonitors };
}

function fetch(manager, mon, ws, mode = GetImageMode.ImageGetCached, signal = new AbortController().signal) {
	return new Promise(resolve => manager.getImageSurface(mon, ws, signal, (bmedia, region, imageFile, error, data) => resolve({ bmedia, region, imageFile, error, data }), mode, 'data'));
}

const prefix = '/backdrop/screen0/monitorBroadway-0/workspace0';
const ws0 = { id: 0, name: 'One' };

test('get_image_surface renders, caches and invalidates on a setting change', async () => {
	const { channel, manager, changed } = await setup([
		[prefix + '/color-style', ColorStyle.Solid],
		[prefix + '/rgba1', [0.2, 0.4, 0.6, 1]],
		[prefix + '/image-style', ImageStyle.None],
	]);
	const mon = monitor('viewport', 0, 4, 3);
	assert.equal(xfwMonitorGetConnector(mon), 'Broadway-0');
	const first = await fetch(manager, mon, ws0);
	assert.equal(first.error, null);
	assert.equal(first.data, 'data');
	assert.equal(first.imageFile, null);
	assert.deepEqual(first.region, { x: 0, y: 0, width: 4, height: 3 });
	assert.deepEqual([...first.bmedia.getImageSurface().data.subarray(0, 4)], [51, 102, 153, 255]);
	const second = await fetch(manager, mon, ws0);
	assert.equal(second.bmedia, first.bmedia);
	channel.receive(prefix + '/rgba1', variantFor([1, 0, 0, 1], 'av', 'd'));
	assert.deepEqual(changed, [['viewport', 0]]);
	const third = await fetch(manager, mon, ws0);
	assert.notEqual(third.bmedia, first.bmedia);
	assert.deepEqual([...third.bmedia.getImageSurface().data.subarray(0, 4)], [255, 0, 0, 255]);
	// a prefix whose monitor the manager never saw is not parsed
	channel.receive('/backdrop/screen0/monitorHDMI-1/workspace0/rgba1', variantFor([1, 1, 1, 1], 'av', 'd'));
	assert.equal(changed.length, 1);
	manager.dispose();
});

test('concurrent requests share one render; force reload and cancellation follow upstream', async () => {
	const { manager, reads } = await setup([
		[prefix + '/image-style', ImageStyle.Zoomed],
		[prefix + '/last-image', '/wall/a.png'],
		[prefix + '/color-style', ColorStyle.Solid],
	], [monitor('viewport', 0, 4, 3, 2)]);
	const mon = monitor('viewport', 0, 4, 3, 2);
	const [a, b] = await Promise.all([fetch(manager, mon, ws0), fetch(manager, mon, ws0)]);
	assert.equal(a.bmedia, b.bmedia);
	assert.deepEqual(reads, ['/wall/a.png']);
	assert.equal(a.imageFile, '/wall/a.png');
	assert.deepEqual(a.region, { x: 0, y: 0, width: 8, height: 6 });
	assert.deepEqual([a.bmedia.getImageSurface().width, a.bmedia.getImageSurface().height], [8, 6]);
	const reloaded = await fetch(manager, mon, ws0, GetImageMode.ImageForceReload);
	assert.notEqual(reloaded.bmedia, a.bmedia);
	assert.equal(reads.length, 2);
	const controller = new AbortController();
	controller.abort();
	const cancelled = await fetch(manager, mon, { id: 1, name: 'Two' }, GetImageMode.ImageGetCached, controller.signal);
	assert.equal(cancelled.bmedia, null);
	assert.ok(cancelled.error.matches(G_IO_ERROR, G_IO_ERROR_CANCELLED));
	manager.dispose();
});

test('spanning uses the first monitor prefix and the union geometry', async () => {
	const { channel, manager, changed } = await setup([
		[prefix + '/image-style', ImageStyle.SpanningScreens],
		[prefix + '/last-image', '/wall/a.png'],
	], [monitor('viewport', 0, 4, 3), monitor('second', 4, 6, 2)]);
	const left = await fetch(manager, monitor('viewport', 0, 4, 3), ws0);
	const right = await fetch(manager, monitor('second', 4, 6, 2), ws0);
	assert.equal(left.bmedia, right.bmedia);
	assert.deepEqual([left.bmedia.getImageSurface().width, left.bmedia.getImageSurface().height], [10, 3]);
	assert.deepEqual(left.region, { x: 0, y: 0, width: 4, height: 3 });
	assert.deepEqual(right.region, { x: 4, y: 0, width: 6, height: 2 });
	channel.receive(prefix + '/color-style', variantFor(ColorStyle.Solid));
	assert.deepEqual(changed, [['viewport', 0], ['second', 0]]);
	manager.dispose();
});

test('cycling, monitor changes and monitor removal reach the cached backdrops', async () => {
	const second = '/backdrop/screen0/monitorsecond/workspace0';
	const { channel, manager, changed, setMonitors } = await setup([
		[prefix + '/image-style', ImageStyle.Zoomed],
		[prefix + '/last-image', '/wall/a.png'],
		[prefix + '/backdrop-cycle-enable', true],
		[prefix + '/backdrop-cycle-timer', 0],
		[second + '/image-style', ImageStyle.None],
	], [monitor('viewport', 0, 4, 3), monitor('second', 4, 6, 2)]);
	const mon = monitor('viewport', 0, 4, 3);
	assert.equal(manager.canCycleBackdrop(mon, ws0), false);
	await fetch(manager, mon, ws0);
	await fetch(manager, monitor('second', 4, 6, 2), ws0);
	await flush();
	assert.equal(manager.canCycleBackdrop(mon, ws0), true);
	manager.cycleBackdrop(mon, ws0);
	await flush();
	assert.equal(channel.getCached(prefix + '/last-image'), '/wall/b.png');
	assert.deepEqual(changed, [['viewport', 0]]);
	manager.monitorChanged(monitor('second', 4, 6, 2));
	assert.deepEqual(changed, [['viewport', 0], ['second', 0]]);
	assert.ok(manager.backdrops.has(second));
	setMonitors([monitor('viewport', 0, 4, 3)]);
	assert.equal(manager.backdrops.has(second), false);
	assert.equal(manager.monitors.length, 1);
	manager.dispose();
	assert.equal(manager.backdrops.size, 0);
});
