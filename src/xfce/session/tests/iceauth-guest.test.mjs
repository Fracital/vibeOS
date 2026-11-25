import test from 'node:test';
import assert from 'node:assert/strict';
import { KernelFs } from '../../../../wasm/xfce/session-wasm/www/kernel-fs.mjs';
import { createIceAuthGuestServices } from '../iceauth-guest.ts';
import { runIceAuth } from '../iceauth.ts';
import { runSessionCommand } from '../session-commands.ts';

test('iceauth uses real guest MKNOD locks and writes private authority inodes', async () => {
	const kernel = new KernelFs({home:'/home/user'});
	await kernel.start();
	const services = createIceAuthGuestServices(kernel,123);
	const path = '/tmp/auth';
	const io = argv => ({
		argv:['iceauth','-f',path,...argv], cwd:'/tmp', env:{}, stdin:async()=>new Uint8Array(),
		isatty:()=>false, stdout:()=>{},stderr:()=>{},
	});
	assert.equal(await runIceAuth(io(['add','ICE','""','network','MIT-MAGIC-COOKIE-1','012345']),services),0);
	assert.equal(kernel.page('stat',path).mode & 0o777,0o600);
	assert.equal(kernel.page('exists',path+'-c'),false);
	assert.equal(kernel.page('exists',path+'-l'),false);
	assert.equal(kernel.page('exists',path+'-n'),false);
	const first = await services.locks.acquire(path,1,0,600);
	await assert.rejects(services.locks.acquire(path,1,0,600),/timeout/);
	await first();
	assert.equal(await runSessionCommand(io(['extract','exported','protoname=ICE']),{...services,bus:{call:async()=>[]}}),0);
	assert.equal(kernel.page('stat','/tmp/exported').mode & 0o777,0o600);
	assert.deepEqual(kernel.page('read',path),kernel.page('read','/tmp/exported'));
});
