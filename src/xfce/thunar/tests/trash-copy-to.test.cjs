const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {trashFile,escapeTrashPath}=require('../thunar-io-jobs.ts');
const {copyTo}=require('../thunar-transfer-job.ts');
async function fixture(){
	const {KernelFs}=await import('../../../../wasm/xfce/session-wasm/www/kernel-fs.mjs');
	const kernel=new KernelFs({quota:1024});await kernel.start();
	for(const dir of ['/home','/home/user','/home/user/d'])kernel.page('mkdir',dir);
	const info=p=>{const st=kernel.page('stat',p);return {...st,directory:st.type==='dir',symlink:st.type==='link',kind:st.type==='dir'?'directory':st.type==='link'?'symbolic-link':'regular'}};
	const fs={
		async stat(p){return info(p)},async lstat(p){return info(p)},async readDir(p){return kernel.page('list',p)},async readFile(p){return kernel.page('read',p)},
		async createExclusive(p,bytes,mode){kernel.page('create',p,{exclusive:true,bytes,mode})},
		async copyNoReplace(a,b,mode){kernel.page('copy',a,{destination:b,overwrite:false,mode})},
		async mkdir(p,recursive){if(recursive){let cur='';for(const part of p.split('/').filter(Boolean)){cur+='/'+part;try{kernel.page('mkdir',cur)}catch{}}}else kernel.page('mkdir',p)},
		async rename(a,b){kernel.page('rename',a,b)},
		// the session page's unlink removes a file or an empty folder (nativeFs.ts layout.rm)
		async unlink(p){kernel.page(kernel.page('lstat',p).type==='dir'?'rmdir':'unlink',p)},
	};
	return {kernel,fs};
}
const text=bytes=>new TextDecoder().decode(bytes);
test('g_uri_escape_string keeps unreserved characters and slashes',()=>{
	assert.equal(escapeTrashPath('/home/user/a b/é~x.txt'),'/home/user/a%20b/%C3%A9~x.txt');
});
test('home trash writes info then moves, and numbers a second file of the same name',async()=>{
	const {fs}=await fixture();
	const now=new Date(2026,11,1,4,5,6);
	await fs.createExclusive('/home/user/d/t.txt',new TextEncoder().encode('one'));
	assert.equal(await trashFile(fs,'file:///home/user/d/t.txt','/home/user','/home/user/.local/share',now),'/home/user/.local/share/Trash/files/t.txt');
	assert.equal(text(await fs.readFile('/home/user/.local/share/Trash/info/t.txt.trashinfo')),'[Trash Info]\nPath=/home/user/d/t.txt\nDeletionDate=2026-12-01T04:05:06\n');
	await fs.createExclusive('/home/user/d/t.txt',new TextEncoder().encode('two'));
	assert.equal(await trashFile(fs,'/home/user/d/t.txt','/home/user','/home/user/.local/share',now),'/home/user/.local/share/Trash/files/t.2.txt');
	assert.equal(text(await fs.readFile('/home/user/.local/share/Trash/files/t.2.txt')),'two');
	assert.deepEqual((await fs.readDir('/home/user/d')).filter(n=>n!=='.'&&n!=='..'),[]);
	await assert.rejects(trashFile(fs,'/etc/x','/home/user','/home/user/.local/share',now),{code:'NOT_SUPPORTED'});
	await assert.rejects(trashFile(fs,'/home/user/d/missing','/home/user','/home/user/.local/share',now),{code:'NOT_FOUND'});
});
test('copy to explicit targets, a duplicate name for a self copy, a count mismatch fails',async()=>{
	const {fs}=await fixture();
	await fs.createExclusive('/home/user/d/a.txt',new TextEncoder().encode('alpha'));
	assert.deepEqual(await copyTo(fs,['/home/user/d/a.txt'],['/home/user/d/b.txt']),['/home/user/d/b.txt']);
	assert.equal(text(await fs.readFile('/home/user/d/b.txt')),'alpha');
	assert.deepEqual(await copyTo(fs,['/home/user/d/a.txt'],['/home/user/d/a.txt']),['/home/user/d/a (copy 1).txt']);
	await assert.rejects(copyTo(fs,['/home/user/d/a.txt'],['/home/user/d/b.txt']),{code:'EXISTS'});
	await assert.rejects(copyTo(fs,['/home/user/d/a.txt'],[]),{code:'INVALID_ARGUMENT'});
});
test('unlink deletes a tree children first and leaves siblings',async()=>{
	const {fs}=await fixture();
	const {unlinkFiles}=require('../thunar-io-jobs.ts');
	await fs.mkdir('/home/user/d/tree/inner',true);
	await fs.createExclusive('/home/user/d/tree/inner/x',new TextEncoder().encode('x'));
	await fs.createExclusive('/home/user/d/tree/y',new TextEncoder().encode('y'));
	await fs.createExclusive('/home/user/d/keep',new TextEncoder().encode('k'));
	const removed=[];const spy={...fs,async unlink(p){removed.push(p);return fs.unlink(p)}};
	await unlinkFiles(spy,['file:///home/user/d/tree']);
	assert.deepEqual(removed,['/home/user/d/tree/inner/x','/home/user/d/tree/inner','/home/user/d/tree/y','/home/user/d/tree']);
	assert.deepEqual((await fs.readDir('/home/user/d')).filter(n=>n!=='.'&&n!=='..'),['keep']);
	await assert.rejects(unlinkFiles(fs,['/home/user/d/none']),{code:'NOT_FOUND'});
});
