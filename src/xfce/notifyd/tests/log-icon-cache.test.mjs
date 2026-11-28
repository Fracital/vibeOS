// common/xfce-notify-log-util.c xfce_notify_log_cache_icon edge cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cacheLogIcon } from '../xfce-notify-log-util.ts';

const icons = '/home/user/.cache/xfce4/notifyd/icons';

function guestFs(dirs, files = new Map()) {
	return {
		files,
		mkdir: async () => { throw Error('the daemon never creates the icon folder'); },
		stat: async (p) => { if (!files.has(p) && !dirs.has(p)) throw Error('ENOENT ' + p); return { size: 0 }; },
		readFile: async (p) => { if (!files.has(p)) throw Error('ENOENT ' + p); return files.get(p); },
		writeFileAtomic: async (p, bytes) => {
			if (!dirs.has(p.slice(0, p.lastIndexOf('/')))) throw Error('ENOENT ' + p);
			files.set(p, bytes.slice());
		},
	};
}
const cache = (fs, ...args) => cacheLogIcon(fs, { HOME: '/home/user' }, ...args, async () => null);
const sha1 = (hex) => createHash('sha1').update(Buffer.from(hex, 'hex')).digest('hex');

test('a missing icon folder fails the save but still returns the SHA1 id', async (t) => {
	t.mock.method(console, 'warn', () => {});
	const fs = guestFs(new Set(['/tmp']), new Map([['/tmp/chrome.png', Uint8Array.of(9, 9)]]));
	const image = [1, 1, 3, false, 8, 3, [10, 20, 30]];
	const id = await cache(fs, image, null, '', null);
	assert.equal(id, sha1('010000000100000003000000000000000800000003000000' + '0a141e'));
	assert.equal(await cache(fs, null, '/tmp/chrome.png', '', null), sha1('0909'));
	assert.deepEqual([...fs.files.keys()], ['/tmp/chrome.png']);
});

test('well-typed image data that GdkPixbuf rejects is hashed but not saved', async (t) => {
	t.mock.method(console, 'warn', () => {});
	const fs = guestFs(new Set([icons]));
	// one byte short of (height - 1) * rowstride + width * channels
	const short = [1, 1, 3, false, 8, 3, [10, 20]];
	assert.equal(await cache(fs, short, null, 'ignored', null), sha1('010000000100000003000000000000000800000003000000' + '0a14'));
	const deep = [1, 1, 6, false, 16, 3, [1, 2, 3, 4, 5, 6]];
	assert.equal(await cache(fs, deep, null, '', null), sha1('010000000100000006000000000000001000000003000000' + '010203040506'));
	// any other hint type: hashed as received, never decoded as pixels
	assert.equal(await cache(fs, { signature: 's', value: 'oops' }, '/tmp/x.png', '', null), sha1('6f6f707300'));
	assert.equal(await cache(fs, { signature: '(iiibiiay)', value: [1, 1, 3, false, 8, 3, [10, 20, 30]] }, null, '', null),
		sha1('010000000100000003000000000000000800000003000000' + '0a141e'));
	assert.equal(fs.files.size, 1);
});

test('/tmp images follow g_path_get_dirname and unreadable ones give no icon', async (t) => {
	t.mock.method(console, 'warn', () => {});
	const fs = guestFs(new Set([icons, '/tmp']), new Map([['/tmp//a.png', Uint8Array.of(1)], ['/tmp/sub/b.png', Uint8Array.of(2)]]));
	const id = await cache(fs, null, '/tmp//a.png', '', null);
	assert.equal(id, sha1('01'));
	assert.deepEqual(fs.files.get(icons + '/' + id + '.png'), Uint8Array.of(1));
	assert.equal(await cache(fs, null, '/tmp/sub/b.png', '', null), '/tmp/sub/b.png');
	assert.equal(await cache(fs, null, '/tmp/missing.png', 'app-icon', null), null);
	assert.equal(await cache(fs, null, '/tmp/', '', null), null);
});
