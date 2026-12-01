// common/xfdesktop-thumbnailer.ts over a fake session bus: the wasm
// guest's path (no tumbler) and a tumbler that answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { XfdesktopThumbnailer, resetXfdesktopThumbnailerStatics } from '../../common/xfdesktop-thumbnailer.ts';
import { gComputeChecksumMd5 } from '../../common/gchecksum.ts';

function serviceUnknown(name) {
	return Object.assign(Error('The name ' + name + ' is unknown'), { name: 'org.freedesktop.DBus.Error.ServiceUnknown' });
}

class FakeBus {
	calls = [];
	subscriptions = [];
	constructor(tumbler) { this.tumbler = tumbler; }
	async call(destination, path, iface, method, signature, args) {
		this.calls.push([destination, method, signature, args]);
		if (!this.tumbler) throw serviceUnknown(destination);
		return this.tumbler(method, args);
	}
	subscribe(match, callback) {
		const record = { match, callback };
		this.subscriptions.push(record);
		return () => { this.subscriptions = this.subscriptions.filter(item => item !== record); };
	}
	signal(member, args) {
		for (const { match, callback } of [...this.subscriptions]) if (match.member === member) callback({ ...match, signature: '', args });
	}
}

const files = new Set(['/home/xfce/Desktop/a.png', '/home/xfce/Desktop/b.png', '/home/xfce/Desktop/c.txt']);
const fs = {
	async stat(path) {
		if (!files.has(path)) throw Error('ENOENT: ' + path);
		return { size: 1, mtime: 0, directory: false, mimeType: path.endsWith('.png') ? 'image/png' : 'text/plain' };
	},
	async readFile() { throw Error('ENOENT'); },
};
const env = { HOME: '/home/xfce' };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('without tumbler nothing is supported and GetFlavors is reported', async () => {
	resetXfdesktopThumbnailerStatics();
	const bus = new FakeBus(null);
	const warnings = [];
	const warn = console.warn;
	console.warn = message => warnings.push(message);
	try {
		const thumbnailer = XfdesktopThumbnailer.new({ bus, fs, env });
		assert.equal(XfdesktopThumbnailer.new({ bus, fs, env }), thumbnailer);
		await thumbnailer.ready;
		assert.equal(thumbnailer.serviceAvailable(), true);
		assert.equal(await thumbnailer.queueThumbnail('/home/xfce/Desktop/a.png'), false);
		await thumbnailer.deleteThumbnail('/home/xfce/Desktop/a.png');
		assert.deepEqual(bus.calls.map(call => call[1]), ['GetSupported', 'GetFlavors', 'Delete']);
		assert.deepEqual(bus.calls[2], ['org.freedesktop.thumbnails.Cache1', 'Delete', 'as', [['file:///home/xfce/Desktop/a.png']]]);
		thumbnailer.unref();
		thumbnailer.unref();
		assert.equal(bus.subscriptions.length, 0);
	} finally {
		console.warn = warn;
	}
	assert.deepEqual(warnings, [
		'Thumbnailer failed calling GetFlavors',
		'DBUS-call failed:GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name org.freedesktop.thumbnails.Cache1 is unknown',
	]);
});

test('with tumbler the queue goes out after 300 ms and Ready emits thumbnail-ready', async () => {
	resetXfdesktopThumbnailerStatics();
	const cached = '/home/xfce/.cache/thumbnails/normal/' + gComputeChecksumMd5('file:///home/xfce/Desktop/b.png') + '.png';
	files.add(cached);
	const bus = new FakeBus(async method => {
		switch (method) {
			case 'GetSupported': return [['file'], ['image/png']];
			// only "large": g_strcmp0 is 0, so big thumbnails stay off
			case 'GetFlavors': return [['large']];
			case 'Queue': return [7];
			case 'Dequeue': return [];
		}
		return [];
	});
	const thumbnailer = XfdesktopThumbnailer.new({ bus, fs, env });
	const ready = [];
	thumbnailer.connect('thumbnail-ready', (_t, file, thumbnail) => ready.push([file, thumbnail]));
	assert.equal(await thumbnailer.queueThumbnail('/home/xfce/Desktop/c.txt'), false);
	assert.equal(await thumbnailer.queueThumbnail('/home/xfce/Desktop/a.png'), true);
	assert.equal(await thumbnailer.queueThumbnail('/home/xfce/Desktop/b.png'), true);
	// the caller's string never matches a queued copy
	await thumbnailer.dequeueThumbnail('/home/xfce/Desktop/b.png');
	await wait(350);
	const queue = bus.calls.filter(call => call[1] === 'Queue');
	assert.deepEqual(queue, [['org.freedesktop.thumbnails.Thumbnailer1', 'Queue', 'asasssu', [
		['file:///home/xfce/Desktop/b.png', 'file:///home/xfce/Desktop/a.png'], ['image/png', 'image/png'], 'normal', 'default', 0,
	]]]);
	bus.signal('Ready', [7, ['file:///home/xfce/Desktop/b.png', 'file:///home/xfce/Desktop/a.png']]);
	await wait(10);
	// a.png has no thumbnail file, so only b.png is announced
	assert.deepEqual(ready, [['/home/xfce/Desktop/b.png', cached]]);
	bus.signal('Finished', [7]);
	thumbnailer.unref();
});

// xfdesktop_file_icon_model_reload dequeues every icon in one go; upstream
// keeps one timer through the burst and sends one Queue. The port's
// dequeues interleave on awaits and once sent one Queue per icon.
test('a burst of dequeues sends one Queue with the upstream signature', async () => {
	resetXfdesktopThumbnailerStatics();
	const bus = new FakeBus(async method => {
		switch (method) {
			case 'GetSupported': return [['file'], ['image/png']];
			case 'GetFlavors': return [['normal']];
			case 'Queue': return [0];
		}
		return [];
	});
	const thumbnailer = XfdesktopThumbnailer.new({ bus, fs, env });
	await thumbnailer.ready;
	await Promise.all(['/a', '/b', '/c', '/d', '/e'].map(file => thumbnailer.dequeueThumbnail(file)));
	await wait(350);
	const queue = bus.calls.filter(call => call[1] === 'Queue');
	assert.equal(queue.length, 1);
	assert.equal(queue[0][2], 'asasssu');
	thumbnailer.unref();
});
