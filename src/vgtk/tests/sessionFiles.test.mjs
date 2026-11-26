import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {createSessionFiles} from '../platform/sessionFiles.mjs';
test('page facade owns root operations, extended stat and atomic copy',async()=>{
	const root={index:{links:[['/usr/share/b','a'],['/etc/mtab','/proc/self/mounts']]}};
	const calls=[];
	const fs=createSessionFiles(root,{page(...args){calls.push(args);return 'facade';}}, {},'/home/user');
	const options={destination:'/tmp/new',overwrite:false,noFollowSource:true};
	assert.equal(await fs('copy','/usr/share/b',options),'facade');
	assert.equal(await fs('statfs','/usr/share/b'),'facade');
	assert.equal(await fs('stat','/usr/share/b',{follow:true}),'facade');
	assert.equal(await fs('lstat','/usr/share/b'),'facade');
	assert.equal(await fs('create','/home/user/a',{exclusive:true}),'facade');
	assert.deepEqual(calls,[['copy','/usr/share/b',options],['statfs','/usr/share/b',undefined],['stat','/usr/share/b',{follow:true}],['lstat','/usr/share/b',undefined],['create','/home/user/a',{exclusive:true}]]);
});
test('worker procfs facade receives the registered caller PID, also for packed alias',async()=>{
	const calls=[];
	const fs=createSessionFiles({index:{links:[['/etc/mtab','/proc/self/mounts']]}}, {page(){throw Error('unexpected generic call');}}, {
		readProc:async(...args)=>{calls.push(args);return new Uint8Array([65]);},
	},'/home/guest');
	assert.deepEqual(await fs('read','/proc/self/status',undefined,321),new Uint8Array([65]));
	assert.equal(await fs('text','/etc/mtab',undefined,321),'A');
	assert.deepEqual(calls,[['read','/proc/self/status',321],['read','/proc/self/mounts',321]]);
});

test('guest bytes returned by iframe filesystem are copied into page realm without coercing nonbyte results',async()=>{
	const bytes=runInNewContext('Uint8Array.of(0,255,12)');
	const info={mode:0o100644,mtime:null,filesystemId:'rootfs'};
	const fs=createSessionFiles({index:{links:[]}}, {page(op){return op==='read'?bytes:info;}}, {},'/home/user');
	const actual=await fs('read','/usr/share/fonts/a.ttf');
	assert(actual instanceof Uint8Array);assert.deepEqual(actual,Uint8Array.of(0,255,12));assert.equal(await fs('stat','/usr/share/fonts/a.ttf'),info);
});
