import test from 'node:test';
import assert from 'node:assert/strict';
import { runIceAuth } from '../iceauth.ts';
import { readAuthEntries, writeAuthEntries } from '../iceauth-file.ts';
import { iceAuthority } from '../ice-layer.ts';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';

function memory() {
	const files = new Map(), events = [];
	const fs = {
		async stat(p) { if (!files.has(p)) throw Error('ENOENT'); return {}; },
		async readFile(p) { if (!files.has(p)) throw Error('ENOENT'); return files.get(p).slice(); },
		async writeFile(p,b) { files.set(p,b.slice()); },
		async writeFileAtomic(p,b) { files.set(p,b.slice()); },
	};
	const locks = {
		async acquire(path,...args) { events.push(['lock',path,...args.slice(0,3)]); return () => events.push(['unlock',path]); },
		async break(path) { events.push(['break',path]); },
	};
	return {files,events,fs,locks};
}
async function invoke(services, argv, stdin = '', env = { HOME: '/home/user' }, cwd = '/') {
	const out = [], err = [];
	const io = {argv:['iceauth',...argv],env,cwd,stdin:async()=>typeof stdin==='string'?new TextEncoder().encode(stdin):stdin,
		stdout:b=>out.push(b),stderr:b=>err.push(b),isatty:()=>false};
	const status = await runIceAuth(io,services);
	return {status,stdout:Buffer.concat(out),stderr:Buffer.concat(err)};
}
test('ICE authority binary matches native session cookie encoding', () => {
	const bytes = iceAuthority('wasm/emscripten:/tmp/.ICE-wasm/test', Uint8Array.from({length:16},(_,i)=>i));
	assert.deepEqual(writeAuthEntries(readAuthEntries(bytes)),bytes);
	assert.deepEqual(readAuthEntries(bytes).map(e=>e.protocolName),['ICE','XSMP']);
	assert.equal(readAuthEntries(bytes.slice(0,-1)).length,1);
});
test('add/list/filter/extract/merge/remove and lock flags', async () => {
	const f = memory(), path = '/home/user/.ICEauthority';
	const add = await invoke(f,['add','ICE','""','network','MIT-MAGIC-COOKIE-1','012345']);
	assert.equal(add.status,0);
	assert.match(add.stderr.toString(),/creating new authority file/);
	assert.deepEqual(f.events,[['lock',path,10,2,600],['unlock',path]]);
	const list = await invoke(f,['list']);
	assert.equal(list.stdout.toString(),'ICE "" network MIT-MAGIC-COOKIE-1 012345\n');
	assert.equal((await invoke(f,['list','netid=other'])).stdout.length,0);
	const extracted = await invoke(f,['extract','-','protoname=ICE']);
	assert.deepEqual(new Uint8Array(extracted.stdout),f.files.get(path));
	const merged = await invoke(f,['-f','/second','merge','-'],extracted.stdout);
	assert.equal(merged.status,0);
	assert.deepEqual(f.files.get('/second'),f.files.get(path));
	await invoke(f,['-b','-i','remove','netid=network']);
	assert.equal(f.files.get(path).length,0);
	assert.deepEqual(f.events.at(-1),['break',path]);
});
test('source quit rolls back and exit commits, bad commands retain preceding changes', async () => {
	const f=memory(), path='/home/user/.ICEauthority';
	const add='add ICE "" net MIT-MAGIC-COOKIE-1 aabb\n';
	assert.equal((await invoke(f,[],add+'quit\n')).status,0);
	assert.equal(f.files.has(path),false);
	assert.equal((await invoke(f,[],add+'bad\nexit\n')).status,1);
	assert.equal(readAuthEntries(f.files.get(path)).length,1);
	assert.equal((await invoke(f,['add','ICE','""','net','MIT-MAGIC-COOKIE-1','abc'])).status,1);
	assert.equal((await invoke(f,['--version'])).stdout.toString(),'iceauth 1.0.11\n');
});
const nativeReference = process.env.ICEAUTH_NATIVE_REFERENCE ?? '/usr/bin/iceauth';
const wasmReference = resolve(process.env.ICEAUTH_WASM_REFERENCE ?? '.parity/iceauth-reference/iceauth.cjs');
test('native C iceauth differential (same command/file format)', {skip: !existsSync(nativeReference)}, async t => {
	const root = resolve('.parity');
	await mkdir(root,{recursive:true});
	const dir = await mkdtemp(join(root,'iceauth-diff-'));
	t.after(()=>rm(dir,{recursive:true,force:true}));
	const f = memory();
	const nativePath = join(dir,'native'), jsPath = join(dir,'js');
	const cases = [
		['add','ICE','""','network','MIT-MAGIC-COOKIE-1','012345'],
		['list'], ['info'], ['list','netid=network'],
		['add','ICE','""','network','MIT-MAGIC-COOKIE-1','012345'],
		['list'], ['add','ICE','""','network','MIT-MAGIC-COOKIE-1','abcd'], ['list'],
		['extract','-','protoname=ICE'], ['remove','netid=not-found'],
		['-v','remove','netid=network'], ['list'], ['help','add'], ['?'],
		['add','ICE','abc','net','MIT-MAGIC-COOKIE-1','1234'],
		['merge','missing'], ['extract','-','netid=not-found'], ['unknown'],
	];
	for (const args of cases) {
		// Move leading flags ahead of the command for both implementations.
		const native = spawnSync(nativeReference,['-f',nativePath,...args],{cwd:dir,argv0:'iceauth'});
		assert.equal(native.error,undefined);
		const js = await invoke(f,['-f',jsPath,...args],'',{},dir);
		const normalize = b => b.toString().replaceAll(nativePath,'AUTH').replaceAll(jsPath,'AUTH');
		assert.equal(js.status,native.status,args.join(' ')+' status');
		assert.equal(normalize(js.stdout),normalize(native.stdout),args.join(' ')+' stdout');
		assert.equal(normalize(js.stderr),normalize(native.stderr),args.join(' ')+' stderr');
		const c = await readFile(nativePath).catch(()=>undefined);
		assert.deepEqual(f.files.has(jsPath)?Buffer.from(f.files.get(jsPath)):undefined,c,args.join(' ')+' file bytes');
	}
});

// Copy the upstream Node launcher as iceauth.cjs and its iceauth.wasm
// to .parity/iceauth-reference, or set ICEAUTH_WASM_REFERENCE.
test('wasm iceauth 1.0.11 differential: process output and status', {skip: !existsSync(wasmReference)}, async () => {
	const ref = wasmReference;
	const path = '/tmp/iceauth-compare';
	const add = 'add ICE "" net MIT-MAGIC-COOKIE-1 012345\n';
	const scripts = [
		add+'list\ninfo\nexit\n',
		add+'add ICE 0102 other MIT-MAGIC-COOKIE-1 aabb\nlist netid=other\nextract /tmp/extracted protoname=ICE\nexit\n',
		// The C duplicate path leaves a dangling list node in a single process.
		// JS rejects duplicates without reading freed memory; tested above.
		add+'add ICE "" net MIT-MAGIC-COOKIE-1 abcd\nlist\nexit\n',
		add+'remove netid=net\ninfo\nquit\n',
		add+'unknown\nexit\n',
		add+'help add\n?\nlist\nquit\n',
		'add ICE abc net MIT-MAGIC-COOKIE-1 abcd\n',
		'merge missing\nextract - netid=no\n',
		'info\nno-newline',
	];
	for (const script of scripts) {
		const argv = ['-q','-f',path,'source','-'];
		const wasm = spawnSync(process.execPath,[ref,...argv],{input:script,timeout:10000});
		assert.equal(wasm.error,undefined);
		const js = await invoke(memory(),argv,script);
		assert.equal(js.status,wasm.status,script);
		assert.deepEqual(js.stdout,wasm.stdout,script+' stdout bytes');
		assert.equal(js.stderr.toString(),wasm.stderr.toString().replaceAll(ref,'iceauth'),script+' stderr');
	}
	for (const argv of [['-V'], ['--help'], ['--version'], ['-f'], ['-z']]) {
		const wasm = spawnSync(process.execPath,[ref,...argv],{timeout:10000});
		const js = await invoke(memory(),argv);
		assert.equal(js.status,wasm.status,argv.join(' '));
		assert.deepEqual(js.stdout,wasm.stdout);
		assert.equal(js.stderr.toString(),wasm.stderr.toString().replaceAll(ref,'iceauth'));
	}
});

test('authority filename follows ICEAUTHORITY and XDG_RUNTIME_DIR before HOME', async () => {
	const f=memory();
	await invoke(f,['add','ICE','""','net','cookie','abcd'],'',{HOME:'/home/user',XDG_RUNTIME_DIR:'/run/user/1000'});
	assert.ok(f.files.has('/run/user/1000/ICEauthority'));
	await invoke(f,['add','ICE','""','net','cookie','abcd'],'',{HOME:'/home/user',XDG_RUNTIME_DIR:'/run/user/1000',ICEAUTHORITY:'auth'},'/tmp');
	assert.ok(f.files.has('/tmp/auth'));
});

test('interactive source consumes chunks without waiting for EOF, prompts before read', async () => {
	const f = memory(), text = [];
	let closed = false;
	const io = {
		argv:['iceauth','-v'],env:{HOME:'/home/user'},cwd:'/',
		stdin:async()=>{ throw Error('bulk reader must not be used'); },
		async *stdinChunks() {
			try {
				assert.match(text.join(''),/iceauth> $/);
				yield new TextEncoder().encode('add ICE "" net cookie ab');
				yield new TextEncoder().encode('cd\nlist\n');
				assert.match(text.join(''),/ICE "" net cookie abcd\niceauth> $/);
				yield new TextEncoder().encode('exit\n');
				throw Error('exit must not wait for more input');
			} finally { closed = true; }
		},
		isatty:()=>true, stdout:b=>text.push(new TextDecoder().decode(b)),stderr:()=>{},
	};
	assert.equal(await runIceAuth(io,f),0);
	assert.equal(closed,true);
	assert.equal(readAuthEntries(f.files.get('/home/user/.ICEauthority')).length,1);
});
test('source applies the wasm musl fgets buffer size in bytes', async () => {
	const f=memory();
	assert.equal((await invoke(f,['source','-'],'list '+'x'.repeat(1017)+'\n')).status,0);
	const tooLong=await invoke(f,['source','-'],'list '+'x'.repeat(1018)+'\n');
	assert.equal(tooLong.status,1);
	assert.match(tooLong.stderr.toString(),/line too long/);
});

test('ICE entries use independent cookies and host-based authentication is always refused',async()=>{
	const {iceAuthEntry,iceHostAuth}=await import('../ice-layer.ts');
	const ice=iceAuthEntry('ICE','network',new Uint8Array(16).fill(1));
	const xsmp=iceAuthEntry('XSMP','network',new Uint8Array(16).fill(2));
	assert.deepEqual(readAuthEntries(iceAuthority('network',ice.authData,xsmp.authData)),[ice,xsmp]);
	assert.equal(iceHostAuth('localhost'),false);
	assert.equal(iceHostAuth('vibeos'),false);
});
test('malformed ICE connection logs I/O error and removes stream watches', async()=>{
	const {IceConnection}=await import('../ice-layer.ts');
	const {SmLayer}=await import('../sm-layer.ts');
	const {XfsmManager}=await import('../xfsm-manager.ts');
	let receive, offData=0, offClose=0, closed=0;
	const errors=[], messages=[];
	const manager=new XfsmManager({pid:1});
	const connection=new IceConnection({
		send:bytes=>messages.push(bytes),close:()=>closed++,
		onData:fn=>{receive=fn;return ()=>offData++;},
		onClose:()=>()=>offClose++,
	},new SmLayer(manager),'vibeos',new Uint8Array(16),undefined,msg=>errors.push(msg));
	try{
		receive(Uint8Array.of(0,99,0,0,0,0,0,0));
		assert.deepEqual([closed,offData,offClose],[1,1,1]);
		assert.match(errors[0],/ICE I\/O error on connection: Expected ICE byte order/);
		receive(new Uint8Array(8));
		assert.equal(errors.length,1);
	} finally {connection.close();manager.dispose();}
});

test('IceGetAuthFileEntry selects first complete matching record and handles missing files',async()=>{
 const {getAuthFileEntry}=await import('../iceauth-file.ts');
 const first={protocolName:'ICE',protocolData:Uint8Array.of(0),networkId:'net',authName:'cookie',authData:Uint8Array.of(1)};
 const second={...first,authData:Uint8Array.of(2)};
 const f=memory();
 f.files.set('/tmp/auth',writeAuthEntries([first,second]));
 assert.deepEqual(await getAuthFileEntry(f.fs,{ICEAUTHORITY:'auth'},'/tmp','ICE','net','cookie'),first);
 assert.equal(await getAuthFileEntry(f.fs,{ICEAUTHORITY:'auth'},'/tmp','XSMP','net','cookie'),undefined);
 assert.equal(await getAuthFileEntry(f.fs,{ICEAUTHORITY:'absent'},'/tmp','ICE','net','cookie'),undefined);
});
test('merge preserves the upstream multi-file head linkage (not an invented all-records merge)',async()=>{
 const f=memory();
 const row=id=>({protocolName:'ICE',protocolData:new Uint8Array(),networkId:id,authName:'cookie',authData:Uint8Array.of(1)});
 f.files.set('/one',writeAuthEntries([row('a'),row('b')]));
 f.files.set('/two',writeAuthEntries([row('c'),row('d')]));
 f.files.set('/three',writeAuthEntries([row('e'),row('f')]));
 const result=await invoke(f,['-v','-f','/out','merge','/one','/two','/three']);
 assert.equal(result.status,0);
 assert.deepEqual(readAuthEntries(f.files.get('/out')).map(e=>e.networkId),['a','c','e','f']);
 assert.match(result.stdout.toString(),/4 entries read in:  4 new, 0 replacements/);
});
test('authority finalization distinguishes temporary-open and install failures',async()=>{
 const {AuthorityWriteError}=await import('../iceauth.ts');
 const f=memory();
 const args=['-f','/auth','add','ICE','""','net','cookie','abcd'];
 f.replaceAuthority=async()=>{throw new AuthorityWriteError('open',Error('EACCES'))};
 let r=await invoke(f,args);
 assert.equal(r.status,0);
 assert.match(r.stderr.toString(),/unable to open tmp file "\/auth-n"\niceauth:  unable to write authority file \/auth-n/);
 f.replaceAuthority=async()=>{throw new AuthorityWriteError('replace',Error('EACCES'))};
 r=await invoke(f,args);
 assert.equal(r.status,0);
 assert.match(r.stderr.toString(),/unable to link authority file \/auth, use \/auth-n/);
 assert.equal(f.events.at(-1)[0],'unlock');
 const long='/'+ 'x'.repeat(1022);
 r=await invoke(f,['-i','-f',long,...args.slice(2)]);
 assert.match(r.stderr.toString(),/unable to write authority file filename too long/);
});
