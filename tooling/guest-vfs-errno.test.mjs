// mkdir(2) and rename(2) errors of src/dom/guestVfs.ts against Linux: an
// existing name in a read-only area is EEXIST (mkdir -p and
// xdg-user-dirs-update's mkdir_all walk /home), and the memory area keeps a
// rename from replacing a directory with a file or the reverse. Linux answers
// come from this host: /usr (existing, not writable) and a temporary
// directory. The guest filesystem comes from guest-vfs-fixture.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as host from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootGuest } from './guest-vfs-fixture.mjs';

const caller = { pid: 42 };
const codeOf = async (operation) => {
	try {
		await operation();
		return 'ok';
	} catch (error) {
		return error.code;
	}
};
const hostCode = (operation) => codeOf(async () => operation());

test('mkdir of an existing name in a read-only area is EEXIST, a new one EACCES', async () => {
	const { layout } = await bootGuest();
	const linuxExisting = await hostCode(() => host.mkdirSync('/usr'));
	const linuxNew = await hostCode(() => host.mkdirSync('/usr/vibe-guest-vfs-errno-test'));
	assert.deepEqual([linuxExisting, linuxNew], ['EEXIST', 'EACCES']);
	assert.equal(await codeOf(() => layout.mkdir('/home', {}, caller)), linuxExisting);
	assert.equal(await codeOf(() => layout.mkdir('/proc', {}, caller)), linuxExisting);
	assert.equal(await codeOf(() => layout.mkdir('/home/other', {}, caller)), linuxNew);
	assert.equal(await codeOf(() => layout.mkdir('/home', { recursive: true }, caller)), 'ok');
	assert.equal(await codeOf(() => layout.mkdir('/home/user', {}, caller)), linuxExisting);
});

test('memory-area rename keeps directories and files apart as rename(2) does', async (t) => {
	const { layout } = await bootGuest();
	const scratch = host.mkdtempSync(join(tmpdir(), 'vibe-rename-'));
	t.after(() => host.rmSync(scratch, { recursive: true, force: true }));
	let serial = 0;
	// each case: what exists at the source and destination before rename
	const cases = [
		['file', 'dir'],
		['dir', 'file'],
		['dir', 'full'],
		['dir', 'dir'],
		['file', 'file'],
		['file', null],
		['dir', null],
	];
	const make = {
		host: (path, kind) => {
			if (kind === 'file') host.writeFileSync(path, 'x');
			if (kind === 'dir' || kind === 'full') host.mkdirSync(path);
			if (kind === 'full') host.writeFileSync(path + '/inner', 'x');
		},
		guest: async (path, kind) => {
			if (kind === 'file') await layout.writeFile(path, 'x', caller);
			if (kind === 'dir' || kind === 'full') await layout.mkdir(path, {}, caller);
			if (kind === 'full') await layout.writeFile(path + '/inner', 'x', caller);
		},
	};
	await layout.mkdir('/tmp/rename', {}, caller);
	for (const [source, destination] of cases) {
		const name = String(serial++);
		const hostFrom = join(scratch, name + 'a'), hostTo = join(scratch, name + 'b');
		const guestFrom = '/tmp/rename/' + name + 'a', guestTo = '/tmp/rename/' + name + 'b';
		make.host(hostFrom, source);
		make.host(hostTo, destination);
		await make.guest(guestFrom, source);
		await make.guest(guestTo, destination);
		const expected = await hostCode(() => host.renameSync(hostFrom, hostTo));
		assert.equal(await codeOf(() => layout.rename(guestFrom, guestTo, caller)), expected, source + ' over ' + destination);
		assert.equal(await layout.exists(guestFrom, caller), host.existsSync(hostFrom), source + ' over ' + destination);
	}
});
