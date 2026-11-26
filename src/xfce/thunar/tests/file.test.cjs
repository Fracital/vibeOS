const { registerHooks } = require('node:module');
const { test } = require('node:test');
const assert = require('node:assert/strict');
registerHooks({resolve(specifier, context, next) {
	try { return next(specifier, context); }
	catch (e) { if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context); throw e; }
}});
const { localLocation, ThunarFileCache } = require('../thunar-file.ts');
test('local locations canonicalize guest paths without URL query or fragment interpretation', () => {
	assert.deepEqual(localLocation('a #?.txt', '/home/user'), {path:'/home/user/a #?.txt',uri:'file:///home/user/a%20%23%3F.txt'});
	assert.deepEqual(localLocation('file://localhost/home//a/../b'), {path:'/home/b',uri:'file:///home/b'});
	assert.deepEqual(localLocation('/../../'), {path:'/',uri:'file:///'});
	for (const input of ['trash:///','file://remote/x','file:///x%2Fy','file:///x%00','file:///x?y','file:///x#y']) assert.throws(()=>localLocation(input));
});
test('same guest file has shared identity even with concurrent lookups', async () => {
	let calls=0;
	const cache=new ThunarFileCache({stat:async path=>{calls++; assert.equal(path,'/home/a b'); return {size:42,mtime:1,directory:false};}});
	const [first,second]=await Promise.all([cache.getForUri('/home/a b'),cache.getForUri('file:///home/a%20b')]);
	assert.equal(first,second); assert.equal(calls,1);
	assert.equal(first.getSize(),42); assert.equal(first.displayName,'a b');
	assert.equal(first.directory,false); assert.equal(first.mounted,true);
	assert.equal(cache.getWithInfo(localLocation('/home/a b'),{size:0,mtime:0,directory:true}),first);
});
test('hidden and backup names, explicit metadata, reload and eviction', async () => {
	let info={size:3,mtime:1,directory:false};
	const cache=new ThunarFileCache({stat:async()=>{if(!info)throw Error('missing');return info;}});
	const file=await cache.getForUri('/a~');
	assert.equal(file.isHidden(),true);
	assert.equal((await cache.getForUri('/.hidden')).isHidden(),true);
	const events=[];
	file.connect('changed',()=>events.push('changed'));
	file.connect('destroy',()=>events.push('destroy'));
	info={size:9,mtime:2,directory:true};
	await cache.reload(file);
	assert.equal(file.getSize(),9); assert.equal(file.directory,true);
	info=null;
	await assert.rejects(cache.reload(file),/missing/);
	assert.deepEqual(events,['changed','destroy']);
	assert.equal(cache.cacheLookup(localLocation('/a~')),null);
	await assert.rejects(cache.getForUri('/a~'),/missing/);
	info={size:1,mtime:3,directory:false};
	assert.notEqual(await cache.getForUri('/a~'),file);
});
const { GioError, fileLocation, queryError } = require('../thunar-file.ts');
const meta = (extra={}) => ({size:5,mtime:1,directory:false,...extra});
const missing = () => Object.assign(Error('ENOENT: no such file or directory'),{code:'ENOENT'});
test('GIO local query errors retain domain, errno mapping and original path', async () => {
	const cache=new ThunarFileCache({stat:async()=>{throw missing()}});
	await assert.rejects(cache.getForUri('/a b'),{name:'GioError',code:'NOT_FOUND',domain:'g-io-error-quark',message:'Error when getting information for file \u201c/a b\u201d: No such file or directory'});
	const opaque=Error('connection lost');assert.equal(queryError(opaque,'/a'),opaque);
	assert.equal(queryError(Error('EACCES: /private'),'/private').code,'PERMISSION_DENIED');
});
test('file metadata follows links but preserves link identity and broken symlink kind',async()=>{
	const cache=new ThunarFileCache({
		lstat:async p=>meta({symlink:true,kind:'symbolic-link',symlinkTarget:p==='/broken'?'gone':'docs'}),
		stat:async p=>{if(p==='/broken')throw missing();return meta({directory:true,kind:'directory',mode:0o40755});}
	});
	const link=await cache.getForUri('/link');
	assert.equal(link.isSymlink(),true);assert.equal(link.getSymlinkTarget(),'docs');assert.equal(link.isDirectory(),true);
	assert.equal(link.getMode(),0o40755);assert.equal(link.getContentType(),'inode/directory');
	assert.equal(link.uri,'file:///link');
	const broken=await cache.getForUri('/broken');assert.equal(broken.getKind(),'symbolic-link');assert.equal(broken.getContentType(),'inode/symlink');assert.equal(broken.getSymlinkTarget(),'gone');
});
test('root names, special content type, parent and ancestor rules',async()=>{
	const cache=new ThunarFileCache({stat:async p=>meta({directory:p!=='/proc/kmsg'})});
	const root=await cache.getForUri('/');
	assert.equal(root.getDisplayName(),'File System');assert.equal(root.getBasename(),'/');
	await assert.rejects(cache.getParent(root),{code:'NOENT',domain:'g-file-error-quark',message:'The root folder has no parent'});
	const kmsg=await cache.getForUri('/proc/kmsg');assert.equal(kmsg.getContentType(),'application/octet-stream');
	const proc=await cache.getParent(kmsg);assert.equal(proc.isParent(kmsg),true);assert.equal(kmsg.isAncestor(root),true);assert.equal(root.isAncestor(root),false);
});
test('trash URI is unsupported without a real VFS, and actual URI metadata is retained when provided',async()=>{
	const unsupported=new ThunarFileCache({stat:async()=>{throw Error('local stat not allowed')}});
	await assert.rejects(unsupported.getForUri('trash:///'),{code:'NOT_SUPPORTED',message:'Operation not supported'});
	const cache=new ThunarFileCache({
		stat:async()=>{throw Error('local stat not allowed')},
		queryUri:async uri=>uri==='trash:///'?meta({directory:true,trashItemCount:2}):uri==='sftp://host/'?Promise.reject(new GioError('NOT_MOUNTED','Not mounted')):meta({displayName:'report.txt',trashOriginalPath:'/home/u/report.txt',trashDeletionDate:'2026-11-25T12:00:00'})
	});
	const trash=await cache.getForUri('trash:///');assert.equal(trash.getDisplayName(),'Trash');assert.equal(trash.getTrashItemCount(),2);
	const item=await cache.getForUri('trash:///report.txt');assert.equal(item.isTrash(),false);assert.equal(item.isTrashed(),true);assert.equal(item.getOriginalPath(),'/home/u/report.txt');assert.equal(item.getDeletionDate(),'2026-11-25T12:00:00');
	assert.equal(await cache.getParent(item),trash);
	const remote=await cache.getForUri('sftp://host/');assert.equal(remote.mounted,false);assert.equal(remote.getKind(),'unknown');
	assert.equal(cache.cacheLookup(fileLocation('sftp://host/')),null);
});
test('watch reference count, child events, reconnect and deletion',async()=>{
	const watches=new Map();const stopped=[];let size=5;
	const cache=new ThunarFileCache({stat:async()=>meta({directory:true,size}),watchFile(path,cb){watches.set(path,cb);return()=>{stopped.push(path);watches.delete(path)}}});
	const file=await cache.getForUri('/a');let changed=0,destroyed=0;
	file.connect('changed',()=>changed++);file.connect('destroy',()=>destroyed++);
	cache.watch(file);cache.watch(file);assert.equal(watches.size,1);
	watches.get('/a')({path:'/a/child',type:'deleted'});assert.equal(destroyed,0);
	cache.unwatch(file);assert.equal(watches.size,1);
	cache.replaceFile(file,fileLocation('/b'));assert.deepEqual(stopped,['/a']);assert.equal(cache.cacheLookup(fileLocation('/b')),file);
	size=9;watches.get('/b')({path:'/b',type:'attribute-changed'});await new Promise(r=>setImmediate(r));
	assert.equal(file.getSize(),9);assert.equal(changed,1);
	watches.get('/b')({path:'/b',type:'deleted'});assert.equal(destroyed,1);assert.equal(watches.size,0);
	assert.equal(cache.cacheLookup(fileLocation('/b')),null);
	file.dispose();cache.dispose();
});
test('coarse watch rechecks actual metadata, ignores unchanged child event, stops on unwatch',async()=>{
	let callback, size=5, stopped=0;
	const cache=new ThunarFileCache({stat:async()=>meta({directory:true,size}),watch(path,cb){callback=cb;return()=>stopped++}});
	const file=await cache.getForUri('/a');let changed=0;file.connect('changed',()=>changed++);
	cache.watch(file);callback();await new Promise(r=>setImmediate(r));assert.equal(changed,0);
	size=6;callback();await new Promise(r=>setImmediate(r));assert.equal(changed,1);
	cache.unwatch(file);assert.equal(stopped,1);size=7;callback();await new Promise(r=>setImmediate(r));assert.equal(file.getSize(),6);
	file.dispose();
});
test('changed signals coalesce repeated events into one trailing emission',async()=>{
	const cache=new ThunarFileCache({stat:async()=>meta()});
	const file=await cache.getForUri('/a');let count=0;file.connect('changed',()=>count++);
	file.changed();file.changed();file.changed();assert.equal(count,1);
	await new Promise(r=>setTimeout(r,120));assert.equal(count,2);file.dispose();
});
test('recursive symlink resolution handles relative target and parent symlink, absolute target, loop and missing target',async()=>{
	const links={'/entry':'/dir/next','/dir':'/real','/dir/next':'next2','/real/next2':'/result','/real/next':'/result','/loop':'/loop','/broken':'missing'};
	const cache=new ThunarFileCache({
		lstat:async p=>p in links?meta({symlink:true,symlinkTarget:links[p]}):p==='/missing'?Promise.reject(missing()):meta({directory:p==='/'||p==='/real'}),
		stat:async p=>p==='/broken'?Promise.reject(missing()):meta({directory:p==='/dir'||p==='/'||p==='/real'})
	});
	// GIO resolves a symlink parent before resolving a relative link.
	assert.equal((await cache.resolveSymlink(localLocation('/entry'))).path,'/result');
	assert.equal((await cache.resolveSymlink(localLocation('/real/next'))).path,'/result');
	assert.equal(await cache.resolveSymlink(localLocation('/loop')),null);
	assert.equal(await cache.resolveSymlink(localLocation('/broken')),null);
	cache.dispose();
});
test('folder count caches against mtime, coalesces jobs and includes hidden names without a fontconfig exception',async()=>{
	let mtime=10,reads=0,names=['.fontconfig','Documents'];
	const file=new (require('../thunar-file.ts').ThunarFile)(localLocation('/home/user'),meta({directory:true,mtime}));
	const fs={stat:async()=>meta({directory:true,mtime}),readDir:async()=>{reads++;return names}};
	assert.equal(file.getFileCount(),0);
	assert.deepEqual(await Promise.all([file.countFiles(fs,()=>20),file.countFiles(fs,()=>20)]),[2,2]);
	assert.equal(reads,1);assert.equal(file.getFileCount(),2);
	assert.equal(await file.countFiles(fs,()=>30),2);assert.equal(reads,1);
	mtime=25;names=['Documents'];assert.equal(await file.countFiles(fs,()=>30),1);assert.equal(reads,2);
	file.dispose();
});
test('rename uses atomic no-replace, updates identity, and does not signal job-driven changes',async()=>{
	const entries=new Map([['/old',meta()],['/exists',meta()]]);
	const cache=new ThunarFileCache({
		stat:async p=>{if(!entries.has(p))throw missing();return entries.get(p)},
		renameNoReplace:async(a,b)=>{if(entries.has(b))throw Object.assign(Error('exists'),{code:'EEXIST'});entries.set(b,entries.get(a));entries.delete(a)}
	});
	const file=await cache.getForUri('/old');let changed=0;file.connect('changed',()=>changed++);
	await assert.rejects(cache.rename(file,'exists'),{code:'EXISTS'});assert.equal(file.path,'/old');
	let dirs;await cache.rename(file,'a:b',true,async(a,b)=>{dirs=[a,b]});
	assert.deepEqual(dirs,['/old','/a:b']);assert.equal(file.path,'/a:b');assert.equal(file.displayName,'a:b');
	assert.equal(cache.cacheLookup(localLocation('/old')),null);assert.equal(await cache.getForUri('/a:b'),file);assert.equal(changed,0);
	await cache.rename(file,'next');assert.equal(changed,1);
	file.dispose();cache.dispose();
});
test('drop negotiation follows GDK masks, same-filesystem move and remote no-IO rule',async()=>{
	const {DragAction:A}=require('../thunar-file.ts');
	const cache=new ThunarFileCache({stat:async p=>meta({directory:p!=='/source/file',filesystemId:p==='/other'?'b':'a',writable:true}),queryUri:async()=>{throw Error('remote query must not happen')}});
	const dest=await cache.getForUri('/dest');
	assert.deepEqual(await cache.acceptsDrop(dest,[localLocation('/source/file')],A.Copy|A.Move,A.Copy,async()=>false),{actions:A.Copy|A.Move,suggested:A.Move});
	assert.deepEqual(await cache.acceptsDrop(dest,[fileLocation('sftp://server/file')],A.Copy|A.Move,A.Copy,async()=>false),{actions:A.Copy|A.Move,suggested:A.Copy});
	assert.deepEqual(await cache.acceptsDrop(dest,[localLocation('/dest')],A.Copy|A.Move,A.Copy,async()=>false),{actions:0,suggested:0});
	assert.deepEqual(await cache.acceptsDrop(dest,[localLocation('/source/file')],A.Copy|A.Ask,A.Copy,async()=>false),{actions:A.Copy|A.Ask,suggested:A.Ask});
	const trash=cache.getWithInfo(fileLocation('trash:///'),meta({directory:true,writable:true}));
	assert.deepEqual(await cache.acceptsDrop(trash,[localLocation('/source/file')],A.Copy|A.Move|A.Link,A.Copy,async()=>false),{actions:A.Move,suggested:A.Move});
	assert.deepEqual(await cache.acceptsDrop(trash,[fileLocation('trash:///old')],A.Move,A.Move,async()=>false),{actions:0,suggested:0});
	cache.dispose();
});
test('execute eligibility uses content type, shell preference, data dirs and trusted metadata',async()=>{
	const cache=new ThunarFileCache({stat:async p=>meta({executable:!p.startsWith('/usr/share'),trusted:p.includes('trusted'),mimeType:p.endsWith('.sh')?'application/x-shellscript':p.endsWith('.json')?'application/json':p.endsWith('.txt')?'text/plain':'application/x-executable'})});
	const policy={systemDataDirs:['/usr/share'],metadataSupported:true,shellScripts:'ask',contentType:async f=>f.getContentType(),contentTypeCanExecute:()=>true,contentTypeIsA:(type,other)=>type==='application/x-shellscript'&&other==='text/plain',contentTypeEquals:(a,b)=>a===b};
	const can=async p=>cache.canExecute(await cache.getForUri(p),policy);
	assert.deepEqual(await can('/x.sh'),{canExecute:true,ask:true});
	assert.equal((await cache.canExecute(await cache.getForUri('/x.sh'),{...policy,shellScripts:'never'})).canExecute,false);
	assert.equal((await can('/x.json')).canExecute,false);
	assert.equal((await can('/x.txt')).canExecute,false);
	assert.equal((await can('/usr/share/applications/x.desktop')).canExecute,true);
	assert.equal((await can('/home/user/x.desktop')).canExecute,false);
	assert.equal((await can('/home/user/trusted.desktop')).canExecute,true);
	assert.equal((await can('/bin/program')).canExecute,true);
	cache.dispose();
});
test('emblem ordering and directory traverse permission match upstream',()=>{
	const {ThunarFile}=require('../thunar-file.ts');
	const f=new ThunarFile(localLocation('/folder'),meta({directory:true,uid:1000,gid:1000,mode:0o40644,symlink:true,writable:false,mountpoint:true,mountIconName:'drive',emblems:['custom']}));
	assert.deepEqual(f.getEmblemNames(1000,[1000]),['drive','emblem-unreadable','emblem-symbolic-link','custom']);
	assert.deepEqual(f.getEmblemNames(0,[]),['drive','emblem-symbolic-link','custom']);
	f.updateInfo(meta({uid:1000,writable:false,emblems:['custom']}));assert.deepEqual(f.getEmblemNames(1000,[]),['emblem-readonly','custom']);f.dispose();
});
test('directory metadata settings use only real writer and clear exactly upstream keys',async()=>{
	const {ThunarFile}=require('../thunar-file.ts');
	const f=new ThunarFile(localLocation('/folder'),meta({directory:true,metadata:{'thunar-sort-column':'name','emblems':'custom'}}));
	const writes=[],writer={async set(...args){writes.push(args)}};
	assert.equal(f.hasDirectorySpecificSettings(),true);
	await f.setMetadataSetting('thunar-view-type','ThunarDetailsView',writer);
	assert.equal(f.getMetadataSetting('thunar-view-type'),'ThunarDetailsView');
	await f.clearDirectorySpecificSettings(writer);
	assert.equal(f.hasDirectorySpecificSettings(),false);assert.equal(f.getMetadataSetting('emblems'),'custom');
	assert.equal(writes.length,9);assert.equal(writes[1][2],null);f.dispose();
});
test('thumbnail request states, missing ready cache entry and in-flight reset semantics',async()=>{
	const {ThunarFile}=require('../thunar-file.ts');
	const f=new ThunarFile(localLocation('/image.png'),meta()),size='normal';
	let count=0;f.connect('thumbnail-updated',()=>count++);
	assert.equal(f.getThumbState(size),'unknown');f.requestThumbnail(size,()=>9);assert.equal(f.getThumbState(size),'loading');
	f.resetThumbnail(size);assert.equal(f.getThumbState(size),'loading');
	await f.updateThumbnail('ready',size,async()=>null);assert.equal(f.getThumbState(size),'unknown');assert.equal(count,0);
	f.thumbnailingFinished(9);f.requestThumbnail(size,()=>10);
	await f.updateThumbnail('ready',size,async()=>'/cache/thumbnail.png');
	assert.equal(f.getThumbState(size),'ready');assert.equal(count,1);
	assert.equal(await f.getThumbnailPath(size,async()=>{throw Error('cached')}),'/cache/thumbnail.png');
	f.thumbnailingFinished(10);await f.updateThumbnail('none',size,async()=>null);
	assert.equal(await f.getThumbnailPath(size,async()=>{throw Error('none')}),null);assert.equal(count,1);
	f.resetThumbnail(size);assert.equal(f.getThumbState(size),'unknown');
	f.setIsThumbnail(true);assert.equal(await f.getThumbnailPath(size,async()=>null),'/image.png');f.dispose();
});
test('structured guest WASI errno maps to the GIO query error domain',()=>{
	const cases=[
		[44,'NOT_FOUND','No such file or directory'],[54,'NOT_DIRECTORY','Not a directory'],
		[20,'EXISTS','File exists'],[31,'IS_DIRECTORY','Is a directory'],
		[55,'NOT_EMPTY','Directory not empty'],[51,'NO_SPACE','No space left on device'],
		[69,'READ_ONLY','Read-only file system'],[10,'BUSY','Device or resource busy'],
		[75,'FAILED','Invalid cross-device link'],[19,'FAILED','Disk quota exceeded'],
		[6,'WOULD_BLOCK','Resource temporarily unavailable']
	];
	for(const [errno,code,message] of cases){
		const mapped=queryError(Object.assign(new Error('guest error'),{errno:-errno}),'/file');
		assert.equal(mapped.code,code);
		assert.equal(mapped.message,'Error when getting information for file \u201c/file\u201d: '+message);
	}
	const named=queryError(Object.assign(new Error('guest error'),{code:'ENOENT',errno:2}),'/file');
	assert.equal(named.code,'NOT_FOUND');
});
test('human-readable, long and exact size getters share the GLib formatting path',()=>{
	const {ThunarFile}=require('../thunar-file.ts');
	const file=new ThunarFile(localLocation('/report'),meta({size:1024}));
	assert.equal(file.getSizeString(),'1.0 kB');
	assert.equal(file.getSizeStringFormatted(true),'1.0 KiB');
	assert.equal(file.getSizeStringLong(true),'1.0 KiB (1024 bytes)');
	assert.equal(file.getSizeInBytesString(),'1024');
	file.dispose();
});
test('cached display name does not query guest storage and uses GIO fallback',async()=>{
	let calls=0;
	const cache=new ThunarFileCache({stat:async()=>{calls++;return meta({displayName:'Override'})}});
	assert.equal(cache.cachedDisplayName(localLocation('/')),'File System');
	assert.equal(cache.cachedDisplayName(fileLocation('trash:///')),'Trash');
	assert.equal(cache.cachedDisplayName(localLocation('/a b')),'a b');
	assert.equal(calls,0);
	const file=await cache.getForUri('/a b');
	assert.equal(cache.cachedDisplayName(localLocation('/a b')),'Override');
	assert.equal(calls,1);
	file.dispose();cache.dispose();
});

test('rename job keeps identity and emits change only for successful actual rename',async()=>{
	const {renameFile}=require('../thunar-io-jobs.ts');
	const entries=new Map([['/old',meta()],['/exists',meta()]]);
	const calls=[],notifies=[];
	const cache=new ThunarFileCache({stat:async p=>{if(!entries.has(p))throw missing();return entries.get(p)},renameNoReplace:async(a,b)=>{calls.push([a,b]);if(entries.has(b))throw Object.assign(Error('exists'),{errno:20});entries.set(b,entries.get(a));entries.delete(a)}});
	try{
		const file=await cache.getForUri('/old');let changed=0;file.connect('changed',()=>changed++);
		const controller=new AbortController();controller.abort();
		await assert.rejects(renameFile(cache,file,'new',controller.signal),{code:'CANCELLED'});
		await renameFile(cache,file,'old');assert.equal(calls.length,0);
		await assert.rejects(renameFile(cache,file,'exists'),{code:'EXISTS'});assert.equal(file.path,'/old');assert.equal(changed,0);
		await renameFile(cache,file,'new',undefined,(a,b)=>notifies.push([a,b]));
		assert.equal(changed,1);assert.deepEqual(notifies,[['file:///old','file:///new']]);
		assert.equal(await cache.getForUri('/new'),file);
		file.dispose();
	}finally{cache.dispose()}
});
