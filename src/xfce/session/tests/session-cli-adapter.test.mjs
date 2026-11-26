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
test('iceauth caught SIGINT, SIGHUP and SIGTERM abort edits and unlock without stdin EOF',async()=>{
	for(const signal of [2,1,15]){
		const kernel=new KernelFs({home:'/home/user'});await kernel.start();
		const io=invocation(['iceauth','-f','auth','-v'],[],true);
		let notify, release, listening=true, received=false;
		const dispositions=[];
		io.setSignalDisposition=async (number,disposition)=>dispositions.push([number,disposition]);
		io.onSignal=cb=>{notify=cb;return ()=>{listening=false;};};
		io.stdin=(async function*(){
			yield new TextEncoder().encode('add ICE "" net MIT-MAGIC-COOKIE-1 00ff\n');
			received=true;
			await new Promise(resolve=>{release=resolve;});
		})();
		const result=sessionCli.run(io,{guestAuthorityFs:()=>kernel});
		while(!received) await new Promise(resolve=>setImmediate(resolve));
		notify(signal);
		try {
			assert.deepEqual(await result,{code:0});
			assert.equal(listening,false);
			assert.deepEqual(dispositions,[[1,'catch'],[2,'catch'],[15,'catch']]);
			assert.equal(kernel.page('exists','/tmp/auth'),false);
			assert.equal(kernel.page('exists','/tmp/auth-c'),false);
			assert.equal(kernel.page('exists','/tmp/auth-l'),false);
			assert.match(new TextDecoder().decode(Uint8Array.from(io.errors)),/\r\n\nAborting changes to authority file auth\n$/);
		} finally { release(); }
	}
});
test('logout error dialog is owned by the CLI invocation and waits for response',async()=>{
	const io=invocation(['xfce4-session-logout']);
	const messages=[];
	let receive,wmClose,closed=0,finished=false;
	const view={
		open:async(options,handler,onClose)=>{assert.equal(options.kind,'window');receive=handler;wmClose=onClose;await receive({type:'ready'});},
		send:(type,payload)=>messages.push({type,payload}),
		close:async()=>{closed++;},
	};
	const services={bus:{call:async()=>{throw Error('No session manager');}},icons:{lookup:async name=>({url:name})}};
	const result=sessionCli.run(io,services,view).then(value=>{finished=true;return value;});
	while(!receive)await new Promise(resolve=>setImmediate(resolve));
	assert.equal(finished,false);
	assert.deepEqual(messages,[{type:'cli-error-model',payload:{message:'Received error while trying to log out',detail:'No session manager',icon:'dialog-error',closeIcon:'window-close-symbolic'}}]);
	await receive({type:'cli-error-close'});
	assert.deepEqual(await result,{code:1});assert.equal(closed,1);assert.deepEqual(io.errors,[]);
	const again=sessionCli.run(invocation(['xfce4-session-logout']),services,view);
	await new Promise(resolve=>setImmediate(resolve));
	await wmClose();
	assert.deepEqual(await again,{code:1});assert.equal(closed,2);
});

test('explicit manager command has real invocation signal disposition and no second daemon',async()=>{
	const make=(args,env)=>{const io=invocation(['xfce4-session',...args],[],true);io.env={DBUS_SESSION_BUS_ADDRESS:'wasm:bus=session',...env};io.signals=[];io.setSignalDisposition=async(...v)=>io.signals.push(v);return io;};
	const calls=[];
	const services={
		fs:{stat:async()=>{throw Error('ENOENT');}},
		xfconf:{channel:()=>({getProperty:async(_key,fallback)=>fallback})},
		bus:{call:async(...args)=>{calls.push(args);return [true];}}
	};
	const duplicate=make(['--help'],{SESSION_MANAGER:'existing'});
	assert.deepEqual(await sessionCli.run(duplicate,services),{code:1});
	assert.deepEqual(duplicate.signals,[[13,'ignore']]);
	assert.match(new TextDecoder().decode(Uint8Array.from(duplicate.errors)),/Another session manager is already running/);
	assert.equal(duplicate.bytes.length,0);
	const version=make(['-V'],{SESSION_MANAGER:'',XFSM_VERBOSE:'1'});
	assert.deepEqual(await sessionCli.run(version,services),{code:0});
	assert.match(new TextDecoder().decode(Uint8Array.from(version.bytes)),/xfce4-session\/-\/issues/);
	assert.doesNotMatch(new TextDecoder().decode(Uint8Array.from(version.bytes)),/verbose mode/);
	assert.match(new TextDecoder().decode(Uint8Array.from(version.errors)),/No GPG agent found[\s\S]*No SSH authentication agent found/);
	assert.deepEqual(calls,[]);
	const start=make([], {SESSION_MANAGER:''});
	assert.deepEqual(await sessionCli.run(start,services),{code:0});
	assert.deepEqual(calls[0],['org.freedesktop.DBus','/org/freedesktop/DBus','org.freedesktop.DBus','NameHasOwner','s',['org.xfce.SessionManager']]);
	const noBus=make(['-V'],{DBUS_SESSION_BUS_ADDRESS:'',SESSION_MANAGER:''});
	assert.deepEqual(await sessionCli.run(noBus,services),{code:1});
	assert.match(new TextDecoder().decode(Uint8Array.from(noBus.errors)),/Unable to contact settings server: The given address is empty/);
});
