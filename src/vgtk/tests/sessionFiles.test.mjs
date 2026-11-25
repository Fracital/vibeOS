import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createSessionFiles} from '../platform/sessionFiles.mjs';
test('live session FS shares mutable files and reads the packed root without writes',async()=>{
	const buffer=new TextEncoder().encode('hello').buffer;
	const entry=['/usr/share/a',0o100444,0,5];
	const root={buffer,index:{dirs:[['/usr',0o40555],['/usr/share',0o40555]],links:[['/usr/share/b',0o120777,'a']]},byPath:new Map([[entry[0],entry]])};
	const calls=[];
	const fs=createSessionFiles(root,{page(...args){calls.push(args);return 'live';}}, {},'/home/user');
	assert.equal(await fs('text','/usr/share/b'),'hello');
	assert.deepEqual(await fs('list','/usr/share'),['a','b']);
	await assert.rejects(fs('write','/usr/share/a','no'),/EROFS/);
	assert.equal(await fs('write','/home/user/a','yes'),'live');
	assert.deepEqual(calls,[['write','/home/user/a','yes']]);
});

test('worker procfs facade receives the registered caller PID',async()=>{
	const calls=[];
	const fs=createSessionFiles({index:{dirs:[],links:[]},byPath:new Map()}, {}, {
		readProc:async(...args)=>{calls.push(args);return new Uint8Array([1]);},
	},'/home/guest');
	assert.deepEqual(await fs('read','/proc/self/status',undefined,321),new Uint8Array([1]));
	assert.deepEqual(calls,[['read','/proc/self/status',321]]);
});
