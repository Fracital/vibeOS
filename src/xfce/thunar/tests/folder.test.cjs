const { registerHooks } = require('node:module');
const { test } = require('node:test');
const assert = require('node:assert/strict');
registerHooks({resolve(specifier,context,next){
	try{return next(specifier,context)}
	catch(e){if(specifier.startsWith('.')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);throw e;}
}});
const { ThunarFileCache }=require('../thunar-file.ts');
const { ThunarFolder, ThunarFolderCache }=require('../thunar-folder.ts');
const info=(directory=false,size=1)=>({directory,size,mtime:1});
const next=()=>new Promise(r=>setImmediate(r));
async function fixture(){
	const tree=new Map([['/home',info(true)],['/home/a',info()],['/home/b',info(true)]]);
	let callback, stops=0;
	const fs={
		async stat(path){if(!tree.has(path))throw Object.assign(Error('ENOENT: '+path),{code:'ENOENT'});return tree.get(path)},
		async readDir(path){return [...tree.keys()].filter(p=>p.startsWith(path+'/')&&!p.slice(path.length+1).includes('/')).map(p=>p.slice(path.length+1))},
		watch(path,cb){callback=cb;return()=>{stops++;callback=undefined}},
	};
	const files=new ThunarFileCache(fs),directory=await files.getForUri('/home');
	return {tree,fs,files,directory,change:()=>callback?.(),stops:()=>stops};
}
test('folder reload diffs membership, preserves cached identity and loading transitions',async()=>{
	const f=await fixture(), folder=new ThunarFolder(f.directory,f.fs,f.files);
	const events=[];
	folder.connect('notify::loading',()=>events.push(['loading',folder.getLoading()]));
	for(const name of ['files-added','files-removed'])folder.connect(name,(_,files)=>events.push([name,files.map(x=>x.getBasename())]));
	await folder.reload(false);
	const a=await f.files.getForUri('/home/a');
	assert.ok(folder.getFiles().has(a));
	assert.deepEqual(events,[['loading',true],['files-added',['a','b']],['loading',false]]);
	f.tree.delete('/home/b');f.tree.set('/home/c',info());f.tree.set('/home/a',info(false,9));
	events.length=0;await folder.reload(true);
	assert.deepEqual(events,[['loading',true],['files-added',['c']],['files-removed',['b']],['loading',false]]);
	assert.equal(a.getSize(),9);assert.ok(folder.getFiles().has(a));
	folder.dispose();assert.equal(f.stops(),1);f.files.dispose();
});
test('one folder and monitor shared by concurrent standard views',async()=>{
	const f=await fixture(), folders=new ThunarFolderCache(f.fs,f.files);
	const a=folders.getForFile(f.directory),b=folders.getForFile(f.directory);
	assert.equal(a.folder,b.folder);await next();
	assert.equal(a.folder.getLoading(),false);assert.equal(a.folder.getFiles().size,2);
	a.release();assert.equal(f.stops(),0);
	f.tree.set('/home/c',info());f.change();await next();
	assert.equal(b.folder.getFiles().size,3);
	b.release();assert.equal(f.stops(),1);b.release();folders.dispose();f.files.dispose();
});
test('late enumeration cannot repopulate disposed folder',async()=>{
	const f=await fixture();let release;
	f.fs.readDir=()=>new Promise(r=>release=r);
	const folder=new ThunarFolder(f.directory,f.fs,f.files);
	const active=folder.reload(false);folder.dispose();release(['a']);await active;
	assert.equal(folder.getFiles().size,0);assert.equal(f.stops(),1);
});
test('folder errors emitted and loading completes without synthetic files',async()=>{
	const f=await fixture();f.fs.readDir=async()=>{throw Error('read failure')};
	const folder=new ThunarFolder(f.directory,f.fs,f.files);let err;
	folder.connect('error',(_,e)=>err=e);await folder.reload(false);
	assert.equal(err.message,'read failure');assert.equal(folder.getLoading(),false);assert.equal(folder.getFiles().size,0);
	folder.dispose();f.files.dispose();
});
test('history cache uses logical file references, not GC timing',async()=>{
	const f=await fixture(),folders=new ThunarFolderCache(f.fs,f.files);
	const child=await f.files.getForUri('/home/b'),location={path:child.path,uri:child.uri};
	assert.equal(f.files.cacheLookup(location),child);
	assert.equal(f.files.cacheLookupRetained(location),null);
	const a=folders.getForFile(f.directory),b=folders.getForFile(f.directory);
	await next();assert.equal(f.files.cacheLookupRetained(location),child);
	const bookmark=f.files.retain(child);
	a.release();assert.equal(f.files.cacheLookupRetained(location),child);
	b.release();assert.equal(f.files.cacheLookupRetained(location),child);
	bookmark();bookmark();assert.equal(f.files.cacheLookupRetained(location),null);
	assert.equal(f.files.cacheLookup(location),child);
	folders.dispose();f.files.dispose();
});
