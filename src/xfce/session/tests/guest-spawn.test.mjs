import test from 'node:test';
import assert from 'node:assert/strict';
import { iceSystem, shellArgv, spawnWait } from '../guest-spawn.ts';

test('ice_system parses GLib quoting without running a host shell and returns the raw POSIX status',async()=>{
	const calls=[];
	let release;
	const child=new Promise(resolve=>{release=resolve;});
	const launcher={spawn:async(argv,opts)=>{calls.push([argv,opts]);return 42;},waitForExit:pid=>{assert.equal(pid,42);return child;}};
	let finished=false;
	const pending=iceSystem("iceauth source '/tmp/authority file'",launcher,assert.fail).then(status=>{finished=true;return status;});
	await Promise.resolve();await Promise.resolve();
	assert.equal(finished,false);
	assert.deepEqual(calls,[[['iceauth','source','/tmp/authority file'],undefined]]);
	release(7<<8);
	assert.equal(await pending,1792);
	assert.equal(await iceSystem('iceauth source file',{...launcher,waitForExit:async()=>0},assert.fail),0);
	assert.equal(await iceSystem('iceauth source file',{...launcher,waitForExit:async()=>15},assert.fail),15);
});
test('ice_system warns and returns -1 on parse, spawn or wait failure',async()=>{
	const warnings=[];
	const launcher={spawn:async()=>{throw Error('ENOENT');},waitForExit:async()=>0};
	assert.equal(await iceSystem('missing',launcher,msg=>warnings.push(msg)),-1);
	assert.equal(await iceSystem("iceauth '",launcher,msg=>warnings.push(msg)),-1);
	assert.equal(await iceSystem('iceauth',{spawn:async()=>{throw Error('must not spawn');}},msg=>warnings.push(msg)),-1);
	assert.match(warnings[0],/Failed to run "missing": ENOENT/);
	assert.match(warnings[1],/matching quote/);
	assert.match(warnings[2],/Guest child wait is unavailable/);
	assert.deepEqual(shellArgv('iceauth "" a\\ b "x\\q" # comment\n next'),['iceauth','','a b','x\\q','next']);
});
test('spawnWait passes guest cwd and environment and does not mistake spawn acknowledgement for exit',async()=>{
	const opts={cwd:'/home/user',env:{FOO:'bar'}};
	assert.equal(await spawnWait({spawn:async(argv,options)=>{assert.deepEqual(argv,['discard']);assert.deepEqual(options,opts);return 7;},waitForExit:async pid=>{assert.equal(pid,7);return 256;}},['discard'],opts),256);
});
