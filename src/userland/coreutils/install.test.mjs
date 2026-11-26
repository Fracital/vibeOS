import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod, stat, lstat, open, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { need_copy, extra_mode } from './install.ts';

test('install -C decision against GNU install', async t => {
	const dir = await mkdtemp(join(tmpdir(), 'vibe-install-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const src = join(dir, 'src'), dest = join(dir, 'dest');
	const handles = new Map();
	const io = {
		stat: p => stat(p, { bigint: true }).then(s => ({ ...s, mode: Number(s.mode), uid: Number(s.uid), gid: Number(s.gid) })),
		lstat: p => lstat(p, { bigint: true }).then(s => ({ ...s, mode: Number(s.mode), uid: Number(s.uid), gid: Number(s.gid) })),
		open: async p => { const f = await open(p, 'r'); handles.set(f.fd, f); return f.fd; },
		full_read: async (fd,n) => {const b = Buffer.alloc(n); const {bytesRead} = await handles.get(fd).read(b); return b.subarray(0,bytesRead);},
		close: async fd => {await handles.get(fd).close(); handles.delete(fd);},
		getuid: async () => process.getuid(), getgid: async () => process.getgid(),
	};
	for (const [name, a, b, mode] of [ ['same', 'a', 'a', 0o755], ['different', 'a', 'b', 0o755], ['size', 'ab', 'a', 0o755], ['mode', 'a','a',0o600], ['multi-block', 'a'.repeat(4100), 'a'.repeat(4099)+'b',0o755]]) await t.test(name, async () => {
		await writeFile(src,a); await writeFile(dest,b); await chmod(dest,mode);
		const decision = await need_copy(src,dest,0o755,-1,-1,false,io);
		const before = await stat(dest,{bigint:true});
		const native = spawnSync('install',['-C',src,dest],{env:{...process.env,LC_ALL:'C'}});
		assert.equal(native.status,0,native.stderr.toString());
		const after = await stat(dest,{bigint:true});
		assert.equal(decision, before.ino !== after.ino || before.mtimeNs !== after.mtimeNs);
		assert.equal(handles.size,0);
	});
	assert.equal(extra_mode(0o4755),true);
	assert.equal(extra_mode(0o100755),false);
	await rm(dest); await symlink(src,dest);
	assert.equal(await need_copy(src,dest,0o755,-1,-1,false,io),true);
});
