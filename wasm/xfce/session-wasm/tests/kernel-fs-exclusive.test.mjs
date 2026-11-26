import assert from 'node:assert/strict';
import {test} from 'node:test';
import {KernelFs,OP} from '../www/kernel-fs.mjs';

test('exclusive create and copy publish only new regular files and preserve existing bytes',async()=>{
	const fs=new KernelFs({quota:16});
	await fs.start();
	const create=(name,options={})=>fs.page('create','/tmp/'+name,{exclusive:true,...options});
	assert.equal(create('source',{bytes:Uint8Array.of(0,255,1),mode:0o600}),0);
	assert.equal(fs.page('stat','/tmp/source').mode&0o777,0o600);
	assert.throws(()=>create('source',{bytes:Uint8Array.of(9)}),{errno:20,code:'EEXIST'});
	assert.equal(fs.page('copy','/tmp/source',{destination:'/tmp/dest',overwrite:false}),0);
	assert.deepEqual(fs.page('read','/tmp/dest'),Uint8Array.of(0,255,1));
	assert.equal(fs.page('stat','/tmp/dest').mode&0o777,0o600);
	assert.throws(()=>fs.page('copy','/tmp/source',{destination:'/tmp/dest',overwrite:false}),{errno:20});
	assert.throws(()=>create('missing/new'),{errno:44});
	assert.throws(()=>create('source/new'),{errno:54});
	assert.throws(()=>create('huge',{bytes:new Uint8Array(16)}),{errno:51});
	assert.equal(fs.page('exists','/tmp/huge'),false);
	const dir=fs.page('stat','/tmp').ino;
	fs.run(0,OP.SYMLINK,0,0,{dir,name:'dangling',target:'missing'},null);
	assert.throws(()=>create('dangling'),{errno:20});
	assert.equal(fs.page('exists','/tmp/missing'),false);
	assert.throws(()=>fs.page('copy','/tmp/source',{destination:'/tmp/dangling',overwrite:false}),{errno:20});
	const results=await Promise.allSettled(Array.from({length:8},(_,i)=>Promise.resolve().then(()=>create('race',{bytes:Uint8Array.of(i)}))));
	assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
	assert.ok(results.filter(r=>r.status==='rejected').every(r=>r.reason.errno===20));
	assert.deepEqual(fs.page('read','/tmp/source'),Uint8Array.of(0,255,1));
});
