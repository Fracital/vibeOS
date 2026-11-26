const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {ThunarPathEntry,expandFilename,parsePathEntry,pathEntryText,commonPrefix}=require('../thunar-path-entry.ts');
const {activateLocation}=require('../thunar-location-entry.ts');
const {ThunarFileCache}=require('../thunar-file.ts');
const env={HOME:'/home/user',PROJECT:'/tmp/project'};
const users=async()=> 'user:x:1000:1000:User:/home/user:/bin/sh\nother:x:1001:1001:Other:/home/other:/bin/sh\n';
test('upstream filename expansion reads guest passwd and env, not host or shell',async()=>{
	assert.equal(await expandFilename('~other/Documents',null,env,users),'/home/other/Documents');
	assert.equal(await expandFilename('~/Downloads',null,env,users),'/home/user/Downloads');
	assert.equal(await expandFilename('$PROJECT/src',null,env,users),'/tmp/project/src');
	assert.equal(await expandFilename('.', '/tmp/project',env,users),'/tmp/project');
	assert.equal(await expandFilename('./dir','/tmp/project',env,users),'/tmp/project/dir/');
	await assert.rejects(expandFilename('~missing',null,env,users),{code:'INVAL',message:'Unknown user "missing"'});
	await assert.rejects(expandFilename('$MISSING/file',null,env,users),{code:'INVAL'});
	assert.equal((await parsePathEntry('Document','/tmp/project',env,users)).file.path,'/home/user/Document');
	assert.equal((await parsePathEntry('file:///tmp/a%20b','/tmp/project',env,users)).file.path,'/tmp/a b');
	assert.equal((await parsePathEntry('/home/user/','/tmp/project',env,users)).folder.path,'/home/user');
});
function fixture(){
	const names=['Documents','Downloads','Document.txt','.hidden','file~','Folder'];
	const fs={async readDir(path){if(path==='/home/user')return names;throw Error('not found')},
		async stat(path){if(path==='/home/user'||['/home/user/Documents','/home/user/Downloads','/home/user/Folder'].includes(path))return {directory:true,mtime:1,size:0};
			if(names.includes(path.split('/').pop()))return {directory:false,mtime:1,size:3};
			throw Object.assign(Error('ENOENT: '+path),{code:'ENOENT'})},
		async readFile(){return new TextEncoder().encode(await users())}};
	const files=new ThunarFileCache(fs);
	const entry=new ThunarPathEntry(fs,files,env,async file=>file?file.uri:'error');
	return {files,entry};
}
test('path completion uses guest names, directory-first, hidden prefix, common prefix and trailing slash',async()=>{
	const {files,entry}=fixture();
	try{
		const all=await entry.changed('/home/user/',null);
		assert.deepEqual(all.matches.map(x=>x.name),['Documents','Downloads','Folder','Document.txt']);
		assert.equal(all.completedText,null);
		assert.deepEqual(all.matches[0],{name:'Documents',displayName:'Documents',text:'/home/user/Documents/',directory:true,iconUrl:'file:///home/user/Documents'});
		const docs=await entry.changed('/home/user/doc',null);
		assert.deepEqual(docs.matches.map(x=>x.name),['Documents','Document.txt']);
		assert.equal(docs.completedText,'/home/user/Document');
		const one=await entry.changed('/home/user/Down',null);
		assert.equal(one.completedText,'/home/user/Downloads/');
		assert.deepEqual((await entry.changed('/home/user/.h',null)).matches.map(x=>x.name),['.hidden']);
		assert.equal((await entry.changed('/home/user/nonexistent',null)).iconUrl,'file:///home/user');
		assert.equal(commonPrefix(['😀foo','😀bar']),'😀');
	}finally{files.dispose()}
});
test('location entry navigates to parent and selects a regular file without launching it',async()=>{
	const {files,entry}=fixture();
	try{
		let current=null,selected=[];
		const view={getCurrentDirectory:()=>current,async setCurrentDirectory(file){current=file},setSelectedFiles(uris){selected=uris}};
		await activateLocation('/home/user/Document.txt',entry,files,view);
		assert.equal(current.path,'/home/user');assert.deepEqual(selected,['file:///home/user/Document.txt']);
		assert.equal(pathEntryText(current),'/home/user/');
		await activateLocation('~/Downloads',entry,files,view);
		assert.equal(current.path,'/home/user/Downloads');assert.deepEqual(selected,[]);
	}finally{files.dispose()}
});
