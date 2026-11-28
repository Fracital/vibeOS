import test from 'node:test';
import assert from 'node:assert/strict';
import { XfdesktopClipboardManager } from '../../xfdesktop-clipboard-manager.ts';

// The shared guest file clipboard: one selection with a revision, an owner
// change broadcast on every set or clear, and clearIfOwned for cut data.
function fakeClipboard() {
	const listeners = new Set();
	const clipboard = {
		current: null,
		revision: 0,
		sets: [],
		clears: [],
		async get() {
			return clipboard.current && { ...clipboard.current, paths: [...clipboard.current.paths] };
		},
		async set(paths, cut) {
			clipboard.sets.push([[...paths], cut]);
			clipboard.current = { paths: [...paths], cut, revision: ++clipboard.revision };
			clipboard.changed();
		},
		subscribe(callback) {
			listeners.add(callback);
			return () => listeners.delete(callback);
		},
		async clearIfOwned(revision) {
			clipboard.clears.push(revision);
			if (clipboard.current?.revision === revision) {
				clipboard.current = null;
				clipboard.changed();
			}
		},
		changed() {
			for (const callback of [...listeners]) callback();
		},
		listeners,
	};
	return clipboard;
}

function fakeFileUtils() {
	const calls = [];
	return { calls, async transferFiles(action, sources, targets, eventTime) { calls.push([action, [...sources], [...targets], eventTime]); } };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

// XfdesktopFileIcon fakes: identity plus xfdesktop_file_icon_peek_file.
const icon = path => ({ peekFile: () => path });

test('get_for_display returns one referenced manager per clipboard and finalize unsubscribes', () => {
	const clipboard = fakeClipboard();
	const utils = fakeFileUtils();
	const a = XfdesktopClipboardManager.getForDisplay(clipboard, utils);
	const b = XfdesktopClipboardManager.getForDisplay(clipboard, utils);
	assert.equal(a, b);
	assert.equal(clipboard.listeners.size, 1);
	a.unref();
	assert.equal(clipboard.listeners.size, 1);
	b.unref();
	assert.equal(clipboard.listeners.size, 0);
	const c = XfdesktopClipboardManager.getForDisplay(clipboard, utils);
	assert.notEqual(c, a);
	c.unref();
});

test('copy publishes prepended paths, emits changed and can-paste', async () => {
	const clipboard = fakeClipboard();
	const manager = XfdesktopClipboardManager.getForDisplay(clipboard, fakeFileUtils());
	let changed = 0, notified = 0;
	manager.connect('changed', () => changed++);
	manager.connect('notify::can-paste', () => notified++);
	assert.equal(manager.getCanPaste(), false);
	assert.equal(manager.getProperty('can-paste'), false);
	const one = icon('/home/u/Desktop/one'), two = icon('/home/u/Desktop/two'), trash = icon(null);
	await manager.copyFiles([one, trash, two]);
	await settle();
	assert.deepEqual(clipboard.sets, [[['/home/u/Desktop/two', '/home/u/Desktop/one'], false]]);
	// one owner-change from the clipboard, one faked for Broadway
	assert.equal(changed, 2);
	assert.equal(notified, 2);
	assert.equal(manager.getCanPaste(), true);
	assert.equal(manager.getProperty('can-paste'), true);
	assert.equal(manager.hasCuttedFile(one), false);
	assert.equal(manager.getCallback(1), 'copy\nfile:///home/u/Desktop/two\nfile:///home/u/Desktop/one');
	assert.equal(manager.getCallback(0), 'file:///home/u/Desktop/two\r\nfile:///home/u/Desktop/one\r\n');
	assert.equal(manager.getCallback(2), '/home/u/Desktop/two\n/home/u/Desktop/one');
	manager.unref();
});

test('cut marks files, a new owner releases them, file_destroyed drops one', async () => {
	const clipboard = fakeClipboard();
	const manager = XfdesktopClipboardManager.getForDisplay(clipboard, fakeFileUtils());
	const one = icon('/d/one'), two = icon('/d/two');
	await manager.cutFiles([one, two]);
	await settle();
	assert.equal(manager.hasCuttedFile(one), true);
	assert.equal(manager.hasCuttedFile(icon('/d/one')), false);
	manager.fileDestroyed(one);
	assert.equal(manager.hasCuttedFile(one), false);
	assert.equal(manager.hasCuttedFile(two), true);
	assert.equal(manager.getCallback(1), 'cut\nfile:///d/two');
	// another application takes the selection
	clipboard.current = { paths: ['/other'], cut: false, revision: 99 };
	clipboard.changed();
	await settle();
	assert.equal(manager.hasCuttedFile(two), false);
	assert.equal(manager.getCanPaste(), true);
	clipboard.current = null;
	clipboard.changed();
	await settle();
	assert.equal(manager.getCanPaste(), false);
	manager.unref();
});

test('paste copies into children of the target and keeps the clipboard', async () => {
	const clipboard = fakeClipboard();
	const utils = fakeFileUtils();
	const manager = XfdesktopClipboardManager.getForDisplay(clipboard, utils);
	clipboard.current = { paths: ['/src/a.txt', '/src/dir/'], cut: false, revision: 7 };
	let changed = 0;
	manager.connect('changed', () => changed++);
	await manager.pasteFiles('/home/u/Desktop');
	await settle();
	assert.deepEqual(utils.calls, [['copy', ['/src/a.txt', '/src/dir/'], ['/home/u/Desktop/a.txt', '/home/u/Desktop/dir'], 0]]);
	assert.deepEqual(clipboard.clears, []);
	assert.equal(changed, 1);
	manager.unref();
});

test('paste of our own cut moves into the target and clears the selection', async () => {
	const clipboard = fakeClipboard();
	const utils = fakeFileUtils();
	const manager = XfdesktopClipboardManager.getForDisplay(clipboard, utils);
	const one = icon('/src/one'), two = icon('/src/two');
	await manager.cutFiles([one, two]);
	await settle();
	await manager.pasteFiles('/dest');
	await settle();
	assert.deepEqual(utils.calls, [['move', ['/src/two', '/src/one'], ['/dest', '/dest'], 0]]);
	assert.deepEqual(clipboard.clears, [1]);
	assert.equal(clipboard.current, null);
	assert.equal(manager.hasCuttedFile(one), false);
	assert.equal(manager.getCanPaste(), false);
	manager.unref();
});

test('paste of a foreign cut moves but leaves the other owner selection', async () => {
	const clipboard = fakeClipboard();
	const utils = fakeFileUtils();
	const manager = XfdesktopClipboardManager.getForDisplay(clipboard, utils);
	clipboard.current = { paths: ['/src/one'], cut: true, revision: 4 };
	await manager.pasteFiles('/dest');
	assert.deepEqual(utils.calls, [['move', ['/src/one'], ['/dest'], 0]]);
	assert.deepEqual(clipboard.clears, []);
	manager.unref();
});

test('paste with an empty clipboard transfers nothing and emits nothing', async () => {
	const clipboard = fakeClipboard();
	const utils = fakeFileUtils();
	const manager = XfdesktopClipboardManager.getForDisplay(clipboard, utils);
	let changed = 0;
	manager.connect('changed', () => changed++);
	await manager.pasteFiles('/dest');
	await settle();
	assert.deepEqual(utils.calls, []);
	assert.equal(changed, 0);
	manager.unref();
	assert.equal(clipboard.listeners.size, 0);
});

test('transfer errors reach the paste caller after the cut is cleared', async () => {
	const clipboard = fakeClipboard();
	const manager = XfdesktopClipboardManager.getForDisplay(clipboard, {
		async transferFiles() { throw Object.assign(Error('Transfer Error'), { code: 'X' }); },
	});
	await manager.cutFiles([icon('/src/one')]);
	await settle();
	await assert.rejects(manager.pasteFiles('/dest'), { message: 'Transfer Error' });
	assert.equal(clipboard.current, null);
	manager.unref();
});

test('a pending targets request keeps the manager alive past the last unref', async () => {
	const clipboard = fakeClipboard();
	const manager = XfdesktopClipboardManager.getForDisplay(clipboard, fakeFileUtils());
	let changed = 0;
	manager.connect('changed', () => changed++);
	clipboard.current = { paths: ['/x'], cut: false, revision: 3 };
	clipboard.changed();
	manager.unref();
	assert.equal(clipboard.listeners.size, 1);
	await settle();
	assert.equal(changed, 1);
	assert.equal(clipboard.listeners.size, 0);
});
