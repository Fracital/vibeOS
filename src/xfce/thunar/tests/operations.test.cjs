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

// Contract tests for the coordinator-approved tree-operation adapters.
// Kernel-backed tests above cover create/copy; these deliberately do not
// claim kernel coverage for not-yet-landed exclusive rename/mkdir/symlink.
function treeContract(){
	const nodes=new Map([['/',{directory:true,kind:'directory'}],['/src',{directory:true,kind:'directory'}],['/dst',{directory:true,kind:'directory'}]]);
	const calls=[];
	const error=(errno)=>Object.assign(Error('guest errno '+errno),{errno});
	const reserve=(p,info)=>{if(nodes.has(p))throw error(20);nodes.set(p,info)};
	const fs={
		async lstat(p){const info=nodes.get(p);if(!info)throw error(44);return info},
		async stat(p){return fs.lstat(p)},
		async readDir(p){return [...nodes.keys()].filter(n=>n.startsWith(p+'/')&&!n.slice(p.length+1).includes('/')).map(n=>n.slice(p.length+1))},
		async mkdirExclusive(p,mode){calls.push(['mkdir',p,mode]);reserve(p,{directory:true,kind:'directory',mode})},
		async symlinkExclusive(target,p){calls.push(['symlink',target,p]);reserve(p,{directory:false,kind:'symbolic-link',symlink:true,symlinkTarget:target})},
		async copyNoReplace(a,b,mode,nofollow){calls.push(['copy',a,b,mode,nofollow]);reserve(b,{...await fs.lstat(a)})},
		async renameNoReplace(a,b){calls.push(['rename',a,b]);reserve(b,await fs.lstat(a));nodes.delete(a)},
	};
	return {fs,nodes,calls};
}
test('exclusive mkdir refuses existing destination and reports successful paths only',async()=>{
	const {makeDirectories}=require('../thunar-io-jobs.ts'),{fs,nodes,calls}=treeContract();
	const created=[];
	await assert.rejects(makeDirectories(fs,['/dst/new','/dst'],undefined,p=>created.push(p)),{code:'EXISTS'});
	assert.deepEqual(created,['/dst/new']);
	assert.equal(nodes.get('/dst').directory,true);
	assert.deepEqual(calls,[['mkdir','/dst/new',undefined],['mkdir','/dst',undefined]]);
});
test('recursive copy preserves link targets and directory contents, does not follow links or overwrite',async()=>{
	const {fs,nodes,calls}=treeContract();
	nodes.set('/src/folder',{directory:true,kind:'directory',mode:0o40750});
	nodes.set('/src/folder/a',{directory:false,kind:'regular',mode:0o100600});
	nodes.set('/src/folder/link',{directory:false,kind:'symbolic-link',symlink:true,symlinkTarget:'../missing'});
	assert.deepEqual(await copyInto(fs,['/src/folder'],'/dst'),['/dst/folder']);
	assert.deepEqual(calls,[['mkdir','/dst/folder',0o750],['copy','/src/folder/a','/dst/folder/a',undefined,true],['symlink','../missing','/dst/folder/link']]);
	await assert.rejects(copyInto(fs,['/src/folder'],'/src/folder'),{code:'INVALID_ARGUMENT'});
	await assert.rejects(copyInto(fs,['/src/folder'],'/dst'),{code:'EXISTS'});
	assert.equal(nodes.get('/dst/folder/link').symlinkTarget,'../missing');
});
test('recursive child collision is not mistaken for root collision or replaced',async()=>{
	const {fs,nodes}=treeContract();
	nodes.set('/src/folder',{directory:true,kind:'directory'});
	nodes.set('/src/folder/a',{directory:false,kind:'regular'});
	const mkdir=fs.mkdirExclusive;
	fs.mkdirExclusive=async(p,m)=>{await mkdir(p,m);nodes.set(p+'/a',{directory:false,kind:'regular',data:'competing write'})};
	let asks=0;
	await assert.rejects(copyInto(fs,['/src/folder'],'/dst',{ask:async()=>{asks++;return 'rename'}}),{code:'EXISTS'});
	assert.equal(asks,0);assert.equal(nodes.get('/dst/folder/a').data,'competing write');
	assert.equal(nodes.has('/dst/folder (copy 1)'),false);
});
test('cut/paste uses atomic rename only and revision-scoped clear; links use absolute target',async()=>{
	const {moveInto,linkInto}=require('../thunar-transfer-job.ts'),{fs,nodes,calls}=treeContract();
	nodes.set('/src/a',{directory:false,kind:'regular'});nodes.set('/dst/a',{directory:false,kind:'regular',data:'existing'});
	assert.deepEqual(await moveInto(fs,['/src/a'],'/src'),[]);
	assert.deepEqual(await moveInto(fs,['/src/a'],'/dst',{ask:async()=> 'rename'}),['/dst/a (copy 1)']);
	assert.equal(nodes.has('/src/a'),false);assert.equal(nodes.get('/dst/a').data,'existing');
	nodes.set('/src/b',{directory:false,kind:'regular'});
	assert.deepEqual(await linkInto(fs,['/src/b'],'/src'),['/src/link to b']);
	assert.equal(nodes.get('/src/link to b').symlinkTarget,'/src/b');
	let selection,cleared;
	const clipboard={async get(){return selection},async set(paths,cut){selection={paths:[...paths],cut,revision:7}},subscribe(){return()=>{}},async clearIfOwned(revision){cleared=revision;if(selection.revision===revision)selection=null}};
	const manager=new ThunarClipboardManager(clipboard,fs);
	await manager.copyFiles(['file:///src/b'],true);assert.equal(await manager.getCanPaste(),true);
	assert.deepEqual(await manager.pasteFiles('/dst'),['/dst/b']);assert.equal(cleared,7);
	assert.deepEqual(calls.at(-1),['rename','/src/b','/dst/b']);
	assert.equal(selection,null);
});
test('directory identities distinguish equal inode numbers on different mounts',async()=>{
	const {fs,nodes}=treeContract();
	nodes.set('/src/folder',{directory:true,kind:'directory',inode:42,filesystemId:'packed'});
	nodes.set('/dst',{directory:true,kind:'directory',inode:42,filesystemId:'opfs'});
	assert.deepEqual(await copyInto(fs,['/src/folder'],'/dst'),['/dst/folder']);
	nodes.set('/dst',{directory:true,kind:'directory',inode:42,filesystemId:'packed'});
	await assert.rejects(copyInto(fs,['/src/folder'],'/dst'),{code:'INVALID_ARGUMENT'});
});
test('source replacement on a different mount is rejected even with unchanged inode',async()=>{
	const {fs,nodes,calls}=treeContract();
	nodes.set('/src/a',{directory:false,kind:'regular',inode:1,filesystemId:'packed'});
	const lstat=fs.lstat;let observed=0;
	fs.lstat=async p=>{const info=await lstat(p);if(p==='/src/a'&&++observed>1)return {...info,filesystemId:'opfs'};return info};
	await assert.rejects(copyInto(fs,['/src/a'],'/dst'),{code:'FAILED'});
	assert.deepEqual(calls,[]);
});
