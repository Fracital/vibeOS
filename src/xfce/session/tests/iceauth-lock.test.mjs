import test from 'node:test';
import assert from 'node:assert/strict';
import { createIceAuthLocks } from '../iceauth-lock.ts';

test('exclusive ICE lock rejects competitors, expires stale lock and releases both paths', async () => {
	const files = new Map();
	const fs = {
		async stat(p) { if (!files.has(p)) throw Error('ENOENT'); return files.get(p); },
		async create(p,options) { if (options.exclusive && files.has(p)) throw Error('EEXIST'); files.set(p,{ctime:1000}); },
		async unlink(p) { files.delete(p); },
	};
	let time = 1000, waits = 0;
	const lock = createIceAuthLocks(fs,()=>time,async()=>{waits++;});
	const off = await lock.acquire('/auth',10,2,600);
	assert.deepEqual([...files.keys()],['/auth-c','/auth-l']);
	await assert.rejects(lock.acquire('/auth',2,2,600),/timeout/);
	assert.equal(waits,2);
	await off();
	assert.equal(files.size,0);
	await lock.acquire('/auth',10,2,600);
	time += 601000;
	const next = await lock.acquire('/auth',10,2,600);
	await next();
	assert.equal(files.size,0);
	await assert.rejects(lock.acquire('/'+ 'x'.repeat(1023),10,2,600),/error/);
});
