// GuestSystemService answers against the session kernel's own ProcFs and
// KernelFs (wasm/xfce/session-wasm/www), the objects a wasm program's
// uname () and statvfs () reach.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { ProcFs } from '../../../wasm/xfce/session-wasm/www/kernel-proc.mjs';
import { KernelFs } from '../../../wasm/xfce/session-wasm/www/kernel-fs.mjs';
const require = createRequire(import.meta.url);
const { guestStatvfs, guestUname } = require('../../../.parity/vgtk-tests/platform/guestSystem.js');

async function kernel() {
	const fs = new KernelFs({ home: '/home/user', quota: 64 * 1024 * 1024 });
	await fs.start();
	const k = { fs, uname: { sysname: 'vibeOS', nodename: 'vibeos', release: '0.1.0', version: '#1 Browser Worker Userspace', machine: 'wasm32', extra: 'not copied' }, procs: new Map() };
	k.procfs = new ProcFs(k, { uname: k.uname });
	return k;
}

test('uname copies the five utsname fields of the kernel', async () => {
	assert.deepEqual(guestUname(await kernel()), { sysname: 'vibeOS', nodename: 'vibeos', release: '0.1.0', version: '#1 Browser Worker Userspace', machine: 'wasm32' });
});

test('statvfs resolves the innermost kernel mount and returns its statfs reply', async () => {
	const k = await kernel();
	const [[home, homeIno], [tmp, tmpIno]] = k.fs.mounts();
	assert.equal(home, '/home/user');
	assert.equal(tmp, '/tmp');
	// no browser storage estimate in Node: the home mount takes the fs quota
	assert.deepEqual(guestStatvfs(k, '/home/user/Desktop/../x'), k.procfs.statfs(homeIno));
	assert.equal(guestStatvfs(k, '/home/user').blocks, 64 * 1024 * 1024 / 4096);
	assert.deepEqual(guestStatvfs(k, '/tmp'), k.procfs.statfs(tmpIno));
	const proc = guestStatvfs(k, '/proc/self');
	assert.deepEqual([proc.blocks, proc.bfree, proc.flags], [0, 0, 2]);
	assert.equal(guestStatvfs(k, '/sys/class').flags, 3);
});

test('statvfs is null off the kernel mounts (the process keeps Emscripten placeholders)', async () => {
	const k = await kernel();
	assert.equal(guestStatvfs(k, '/'), null);
	assert.equal(guestStatvfs(k, '/usr/share'), null);
	assert.equal(guestStatvfs(k, '/home/userx'), null);
	assert.throws(() => guestStatvfs(k, 'relative'), /Invalid guest path/);
});
