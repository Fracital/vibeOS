const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {createFiles,childPath}=require('../thunar-io-jobs.ts');
const {copyInto}=require('../thunar-transfer-job.ts');
const {ThunarClipboardManager}=require('../thunar-clipboard-manager.ts');
const {nextNewFileNameRaw,filenameExtension}=require('../thunar-util.ts');
async function fixture(){
	const {KernelFs,OP}=await import('../../../../wasm/xfce/session-wasm/www/kernel-fs.mjs');
	const kernel=new KernelFs({quota:1024});await kernel.start();
	for(const dir of ['/tmp/source','/tmp/dest'])kernel.page('mkdir',dir);
	const info=p=>{const st=kernel.page('stat',p);return {...st,directory:st.type==='dir',symlink:st.type==='link',kind:st.type==='dir'?'directory':st.type==='link'?'symbolic-link':'regular'}};
	const fs={async stat(p){return info(p)},async lstat(p){return info(p)},async readDir(p){return kernel.page('list',p)},async readFile(p){return kernel.page('read',p)},async createExclusive(p,bytes,mode){kernel.page('create',p,{exclusive:true,bytes,mode})},async copyNoReplace(a,b,mode){kernel.page('copy',a,{destination:b,overwrite:false,mode})}};
	return {kernel,fs,OP};
}
test('upstream duplicate names preserve compressed and template extensions',()=>{
	assert.equal(filenameExtension('archive.tar.gz'),'.tar.gz');
	assert.equal(filenameExtension('Makefile.am.in.in'),'.am.in.in');
	assert.equal(filenameExtension('.bashrc'),'');
	assert.equal(nextNewFileNameRaw(new Set(['a.tar.gz','a (copy 1).tar.gz']),'a.tar.gz','copy'),'a (copy 2).tar.gz');
	assert.equal(nextNewFileNameRaw(new Set(['a','a 1']),'a','new'),'a 2');
	assert.equal(nextNewFileNameRaw(new Set(['dir.foo']),'dir.foo','copy',true),'dir.foo (copy 1)');
	assert.throws(()=>childPath('/tmp','../escape'),{code:'INVALID_FILENAME'});
	assert.equal(childPath('/tmp','a:b'),'/tmp/a:b');
});
test('create files writes empty or template bytes, reports only successful files, never overwrites',async()=>{
	const {fs}=await fixture();
	await fs.createExclusive('/tmp/template',Uint8Array.of(0,255));
	const created=[];
	await createFiles(fs,['/tmp/source/empty'],undefined,undefined,p=>created.push(p));
	assert.deepEqual(await fs.readFile('/tmp/source/empty'),new Uint8Array());
	await createFiles(fs,['/tmp/source/first','/tmp/source/second'],'/tmp/template',undefined,p=>created.push(p));
	assert.deepEqual(await fs.readFile('/tmp/source/second'),Uint8Array.of(0,255));
	await assert.rejects(createFiles(fs,['/tmp/source/empty'],'/tmp/template'),{code:'EXISTS'});
	assert.deepEqual(await fs.readFile('/tmp/source/empty'),new Uint8Array());
	assert.equal(created.length,3);
});
test('copy into uses real no-replace and duplicates same directory, conflict rename and skip',async()=>{
	const {fs}=await fixture();
	await fs.createExclusive('/tmp/source/a.tar.gz',Uint8Array.of(3,9),0o600);
	await fs.createExclusive('/tmp/dest/a.tar.gz',Uint8Array.of(99));
	const original=await fs.readFile('/tmp/dest/a.tar.gz');
	assert.deepEqual(await copyInto(fs,['/tmp/source/a.tar.gz'],'/tmp/source'),['/tmp/source/a (copy 1).tar.gz']);
	assert.deepEqual(await copyInto(fs,['/tmp/source/a.tar.gz'],'/tmp/dest',{ask:async()=> 'skip'}),[]);
	assert.deepEqual(await copyInto(fs,['/tmp/source/a.tar.gz'],'/tmp/dest',{ask:async()=> 'rename'}),['/tmp/dest/a (copy 1).tar.gz']);
	assert.deepEqual(await fs.readFile('/tmp/dest/a.tar.gz'),original);
	assert.deepEqual(await fs.readFile('/tmp/dest/a (copy 1).tar.gz'),Uint8Array.of(3,9));
	assert.equal((await fs.stat('/tmp/dest/a (copy 1).tar.gz')).mode&0o777,0o600);
	await assert.rejects(copyInto(fs,['/tmp/source/a.tar.gz'],'/tmp/dest'),{code:'EXISTS'});
});
test('copy rejects symbolic links and directories before mutations, including dangling symlinks',async()=>{
	const {fs,kernel,OP}=await fixture();
	await fs.createExclusive('/tmp/source/a',Uint8Array.of(1));
	const dir=kernel.page('stat','/tmp/source').ino;
	kernel.run(0,OP.SYMLINK,0,0,{dir,name:'link',target:'a'},null);
	await assert.rejects(copyInto(fs,['/tmp/source/a','/tmp/source/link'],'/tmp/dest'),{code:'NOT_SUPPORTED'});
	await assert.rejects(copyInto(fs,['/tmp/source'],'/tmp/dest'),{code:'NOT_SUPPORTED'});
	assert.deepEqual(await fs.readDir('/tmp/dest'),[]);
});
test('duplicate name selection remains safe if another writer wins the kernel race',async()=>{
	const {fs}=await fixture();
	await fs.createExclusive('/tmp/source/a',Uint8Array.of(3));
	const copy=fs.copyNoReplace;
	let raced=false;
	fs.copyNoReplace=async(a,b)=>{if(!raced){raced=true;await fs.createExclusive(b,Uint8Array.of(99))}return copy(a,b)};
	assert.deepEqual(await copyInto(fs,['/tmp/source/a'],'/tmp/source'),['/tmp/source/a (copy 2)']);
	assert.deepEqual(await fs.readFile('/tmp/source/a (copy 1)'),Uint8Array.of(99));
});
test('clipboard manager reads shared selection at paste time, never clears another owner',async()=>{
	const {fs}=await fixture();
	await fs.createExclusive('/tmp/source/a',Uint8Array.of(3));
	let selection=null,changed=0;
	const clipboard={async get(){return selection},async set(paths,cut){selection={paths:[...paths],cut}},subscribe(cb){changed++;return()=>changed--}};
	const writer=new ThunarClipboardManager(clipboard,fs),reader=new ThunarClipboardManager(clipboard,fs);
	assert.equal(await reader.getCanPaste(),false);
	await writer.copyFiles(['file:///tmp/source/a']);
	assert.deepEqual(selection,{paths:['/tmp/source/a'],cut:false});
	assert.equal(await reader.getCanPaste(),true);
	assert.deepEqual(await reader.pasteFiles('/tmp/dest'),['/tmp/dest/a']);
	selection={paths:['/tmp/source/a'],cut:true};
	await assert.rejects(reader.pasteFiles('/tmp/dest'),{code:'NOT_SUPPORTED'});
	assert.equal(selection.cut,true);
});
