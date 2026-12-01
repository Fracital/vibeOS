const { test }=require('node:test');
const assert=require('node:assert/strict');
const {registerHooks}=require('node:module');
const {readFileSync}=require('node:fs');
const ts=require('typescript');
registerHooks({
	resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}},
	load(url,c,n){
		if(url.endsWith('.ts')&&url.includes('/src/vgtk/')){
			return {format:'commonjs',source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,shortCircuit:true};
		}
		return n(url,c);
	},
});
const {GuestFileSystem}=require('../platform/guestFs.ts');
test('exclusive operations use one guest RPC each, forward bytes and errno',async()=>{
	const calls=[];
	const exists=Object.assign(Error('EEXIST'),{code:'EEXIST',errno:20});
	const fs=new GuestFileSystem(async(...args)=>{calls.push(args);if(calls.length===3)throw exists;return 0});
	const bytes=Uint8Array.of(0,255);
	await fs.createExclusive('/tmp/a',bytes,0o600);
	await fs.copyNoReplace('/tmp/a','/tmp/b',0o640);
	await assert.rejects(fs.createExclusive('/tmp/a'),e=>e===exists);
	assert.deepEqual(calls,[
		['create','/tmp/a',{exclusive:true,bytes,mode:0o600}],
		['copy','/tmp/a',{destination:'/tmp/b',overwrite:false,mode:0o640,noFollowSource:undefined}],
		['create','/tmp/a',{exclusive:true,bytes:undefined,mode:undefined}],
	]);
	fs.dispose();
});

test('canonical copyNoReplace forwards explicit no-follow source in one RPC',async()=>{
	const calls=[];
	const fs=new GuestFileSystem(async(...args)=>{calls.push(args);return 0});
	await fs.copyNoReplace('/tmp/source','/tmp/destination',0o600,true);
	assert.deepEqual(calls,[['copy','/tmp/source',{destination:'/tmp/destination',overwrite:false,mode:0o600,noFollowSource:true}]]);
	fs.dispose();
});

test('GIO poll file monitor reports creation, deletion, change, and done hints without inventing replacements',async t=>{
	t.mock.timers.enable({apis:['setTimeout']});
	let info={mtime:1000,size:2,mode:0o100644,ino:1};
	const fs=new GuestFileSystem(async(op,path)=>{
		if(op==='lstat'){if(!info)throw Object.assign(Error('missing'),{code:'ENOENT'});return {...info};}
		if(op==='read')return new Uint8Array();
		throw Error(op+' '+path);
	});
	const events=[];
	const settle=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
	const stop=fs.watchFile('/tmp/history',event=>events.push(event));
	await settle();
	assert.deepEqual(events,[]);
	const tick=async()=>{t.mock.timers.tick(5000);await settle();};
	info={...info,ino:2};await tick();assert.deepEqual(events,[]);
	info={...info,mtime:2000};await tick();assert.deepEqual(events,['changed','changes-done-hint']);
	info=null;await tick();assert.equal(events.at(-1),'deleted');
	info={mtime:3000,size:3,mode:0o100644,ino:3};await tick();assert.deepEqual(events.slice(-2),['created','changes-done-hint']);
	stop();info=null;await tick();assert.equal(events.length,5);
	fs.dispose();
});

test('GLib contents translates each phase and bare close error from the descriptor transaction',async()=>{
	const path='/home/user/.cache/xfce4/appfinder/history',temp=path+'.ABC123';
	for(const [phase,errno,message] of [
		['create',2,'Failed to create file “'+temp+'”: Permission denied'],
		['create',48,'Failed to create file “'+temp+'”: Out of memory'],
		['chmod',2,'Failed to set permissions of “'+temp+'”: Permission denied'],
		['write',51,'Failed to write file “'+temp+'”: write() failed: No space left on device'],
		['sync',29,'Failed to write file “'+temp+'”: fsync() failed: I/O error'],
		['close',29,'I/O error'],
		['rename',31,'Failed to rename file “'+temp+'” to “'+path+'”: g_rename() failed: Is a directory'],
		[null,0,null],
	]){
		const data=Uint8Array.of(1,2),calls=[];
		const fs=new GuestFileSystem(async(...args)=>{calls.push(args);return phase?{phase,temp,errno}:null;});
		if(phase)await assert.rejects(fs.writeGFileContents(path,data),{message,errno});
		else await fs.writeGFileContents(path,data);
		assert.deepEqual(calls,[['g-file-contents',path,data]]);
		fs.dispose();
	}
});
