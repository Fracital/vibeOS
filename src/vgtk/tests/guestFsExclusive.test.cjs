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
		['copy','/tmp/a',{destination:'/tmp/b',overwrite:false,mode:0o640}],
		['create','/tmp/a',{exclusive:true,bytes:undefined,mode:undefined}],
	]);
	fs.dispose();
});
