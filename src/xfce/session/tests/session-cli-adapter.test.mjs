import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionCli } from '../session-cli-adapter.ts';
import { KernelFs } from '../../../../wasm/xfce/session-wasm/www/kernel-fs.mjs';
import { readAuthEntries } from '../iceauth-file.ts';

function invocation(argv,stdin=[],tty=false){
	const bytes=[],errors=[];
	return {pid:321,argv,cwd:'/tmp',env:{},signal:new AbortController().signal,
		stdin:(async function*(){yield* stdin;})(),
		stdout:async b=>{bytes.push(...b);},stderr:async b=>{errors.push(...b);},
		isatty:()=>tty,onSignal:()=>()=>{},bytes,errors};
}
test('session CLI adapter uses real guest FS and returns raw pipe bytes and exit code',async()=>{
	const kernel=new KernelFs({home:'/home/user'});
	await kernel.start();
	const seen=[];
	const services={guestAuthorityFs:pid=>{seen.push(pid);return kernel;}};
	const add=invocation(['iceauth','-f','auth','add','ICE','""','net','MIT-MAGIC-COOKIE-1','00ff']);
	assert.deepEqual(await sessionCli.run(add,services),{code:0});
	const extract=invocation(['iceauth','-f','auth','extract','-','protoname=ICE']);
	assert.deepEqual(await sessionCli.run(extract,services),{code:0});
	assert.deepEqual(seen,[321,321]);
	assert.deepEqual(Uint8Array.from(extract.bytes),kernel.page('read','/tmp/auth'));
	assert.deepEqual([...readAuthEntries(Uint8Array.from(extract.bytes))[0].authData],[0,255]);
});
test('interactive prompt flushes to stdout before reading next chunk',async()=>{
	const kernel=new KernelFs({home:'/home/user'});await kernel.start();
	const io=invocation(['iceauth','-f','auth','-v'],[],true);
	io.stdin=(async function*(){
		assert.ok(new TextDecoder().decode(Uint8Array.from(io.bytes)).endsWith('iceauth> '));
		yield new TextEncoder().encode('quit\n');
	})();
	assert.deepEqual(await sessionCli.run(io,{guestAuthorityFs:()=>kernel}),{code:0});
});
test('logout CLI calls the real service contract with fast flag',async()=>{
	const calls=[];
	const io=invocation(['xfce4-session-logout','-lf']);
	assert.deepEqual(await sessionCli.run(io,{bus:{call:async(...args)=>{calls.push(args);return [];}}}),{code:0});
	assert.deepEqual(calls[0].slice(3),['Logout','bb',[false,false]]);
});
