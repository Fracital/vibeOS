// The worker side of the file properties dialog (thunar-properties-dialog.ts
// and thunar-permissions-chooser.ts) over an in-memory guest file system:
// title, kind, sizes and the deep count, permission bits to combo state and
// back, the chmod and chown jobs with their questions, emblems and rename.
// Run: node --test src/xfce/thunar/tests/properties-dialog.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';

registerHooks({resolve(specifier,context,next){
	if(/^\.\.?\//.test(specifier)&&!/\.[cm]?[jt]s$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier+'.ts',context.parentURL);
		if(existsSync(url))return {url:url.href,shortCircuit:true};
	}
	// TypeScript sources that name a sibling module by its emitted .js name
	if(/^\.\.?\/.*\.js$/.test(specifier)&&context.parentURL?.endsWith('.ts')){
		const url=new URL(specifier.replace(/\.js$/,'.ts'),context.parentURL);
		if(!existsSync(new URL(specifier,context.parentURL))&&existsSync(url))return {url:url.href,shortCircuit:true};
	}
	return next(specifier,context);
},load(url,context,next){
	if(!url.startsWith('file:')||!url.endsWith('.ts'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
const {ThunarFileCache}=await import('../thunar-file.ts');
const {ThunarFileMetadata}=await import('../thunar-file-metadata.ts');
const {ThunarPreferences}=await import('../thunar-preferences.ts');
const P=await import('../thunar-properties-dialog.ts');
const C=await import('../thunar-permissions-chooser.ts');

const enc=new TextEncoder();
const tick=(ms=0)=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(check,what)=>{for(let i=0;i<400;i++){if(check())return;await tick(2);}assert.fail('timed out waiting for '+what);};

// a guest file system: entries by path with mode (type bits included), uid, gid
function guestFs(){
	const entries=new Map();
	const add=(path,entry)=>entries.set(path,{uid:1000,gid:1000,mtime:Date.UTC(2026,0,2,3,4,5),...entry});
	add('/',{dir:true,mode:0o40755,uid:0,gid:0});
	for(const dir of ['/etc','/usr','/usr/share','/usr/share/mime','/usr/share/mime/text','/home'])add(dir,{dir:true,mode:0o40755,uid:0,gid:0});
	add('/home/user',{dir:true,mode:0o40700});
	const file=(path,text,extra={})=>add(path,{data:enc.encode(text),mode:0o100644,...extra});
	file('/etc/passwd','root:x:0:0:root:/root:/bin/sh\nuser:x:1000:1000:Jane & Doe,,,:/home/user:/bin/sh\nother:x:1001:1001::/home/other:/bin/sh\n',{uid:0,gid:0});
	file('/etc/group','root:x:0:\nwheel:x:10:user\nuser:x:1000:\nstaff:x:200:user,other\nother:x:1001:\naudio:x:29:user\n',{uid:0,gid:0});
	file('/usr/share/mime/globs2','50:text/plain:*.txt\n',{uid:0,gid:0});
	file('/usr/share/mime/text/plain.xml','<?xml version="1.0"?>\n<mime-type type="text/plain">\n  <comment>plain text document</comment>\n</mime-type>\n',{uid:0,gid:0});
	const enoent=path=>Object.assign(Error('ENOENT: '+path),{code:'ENOENT'});
	const info=path=>{
		const e=entries.get(path);if(!e)throw enoent(path);
		return {size:e.dir?4096:e.data.length,mtime:e.mtime,atime:e.mtime,directory:!!e.dir,kind:e.dir?'directory':'regular',mode:e.mode,uid:e.uid,gid:e.gid,
			executable:(e.mode&0o111)!==0,hidden:path.split('/').pop().startsWith('.'),canRename:true,filesystemId:'rootfs'};
	};
	const chmods=[],chowns=[];
	const fs={
		entries,chmods,chowns,add,file,
		async stat(path){return info(path);},
		async lstat(path){return info(path);},
		async readDir(path){
			const e=entries.get(path);if(!e)throw enoent(path);
			if(e.unreadable)throw Object.assign(Error('EACCES: '+path),{code:'EACCES'});
			const prefix=path==='/'?'/':path+'/';
			return [...entries.keys()].filter(p=>p!==path&&p.startsWith(prefix)&&!p.slice(prefix.length).includes('/')).map(p=>p.slice(prefix.length));
		},
		async readFile(path){const e=entries.get(path);if(!e||e.dir)throw enoent(path);return e.data;},
		async renameNoReplace(from,to){
			if(entries.has(to))throw Object.assign(Error('EEXIST'),{code:'EEXIST'});
			const e=entries.get(from);if(!e)throw enoent(from);
			entries.delete(from);entries.set(to,e);
		},
		async statfs(){return {type:'ext4',filesystemId:'rootfs',totalBytes:1000000,freeBytes:400000,availableBytes:300000};},
		watch(){return ()=>{};},
	};
	return fs;
}
// an xfconf channel kept in memory
function channel(values={}){
	return {
		values:new Map(Object.entries(values).map(([k,v])=>['/'+k,v])),
		async getProperty(path){return this.values.get(path);},getCached(path){return this.values.get(path);},
		async setProperty(path,value){this.values.set(path,value);},async resetProperty(path){this.values.delete(path);},
		async hasProperty(path){return this.values.has(path);},async prefetch(){},connect(){return 1;},disconnect(){},
	};
}
// a dialog with its worker services; asks are answered by answer(kind)
async function dialog(fs,paths,{prefs={},answer=()=>-6,highlight=true,extra={}}={}){
	const files=new ThunarFileCache(fs);
	const icons={async lookup(name,size){return {url:'icon:'+name+':'+size,path:'/'+name,size,scale:1,symbolic:false};},setTheme(){},subscribe(){return ()=>{};}};
	const env={HOME:'/home/user',USER:'user',XDG_DATA_DIRS:'/usr/share'};
	const metadata=new ThunarFileMetadata(fs,icons,env);
	const preferences=new ThunarPreferences(channel({'last-view':'ThunarIconView',...prefs}),{trash:false,metadata:false});
	await preferences.init();
	const sent=[],asked=[];
	const services={fs,files,metadata,preferences,icons,env,scale:()=>1,
		launcher:{async spawn(){return 1;},async openUri(){}},
		iconTheme:async()=>'Test',iconRoots:['/usr/share/icons'],
		userDatabase:async()=>C.parseUserDatabase(new TextDecoder().decode(await fs.readFile('/etc/passwd')),new TextDecoder().decode(await fs.readFile('/etc/group'))),
		...extra,
	};
	let d;
	d=new P.ThunarPropertiesDialog(services,highlight,(type,payload)=>{
		sent.push([type,payload]);
		if(type==='ask'){asked.push(payload.ask);const response=answer(payload.ask);queueMicrotask(()=>void d.receive({type:'answer',request:payload.request,...(typeof response==='object'?response:{response})}));}
	});
	const list=await Promise.all(paths.map(path=>files.getForUri(path)));
	await d.setFiles(list);
	const last=()=>[...sent].reverse().find(([type])=>type==='state')?.[1];
	return {d,sent,asked,last,files,list,preferences};
}

test('the title names the file, its basename when the display name differs, or just Properties',()=>{
	assert.equal(P.propertiesTitle([{getDisplayName:()=>'notes.txt',getBasename:()=>'notes.txt'}]),'notes.txt - Properties');
	assert.equal(P.propertiesTitle([{getDisplayName:()=>'File System',getBasename:()=>'/'}]),'File System (/) - Properties');
	assert.equal(P.propertiesTitle([{getDisplayName:()=>'a',getBasename:()=>'a'},{getDisplayName:()=>'b',getBasename:()=>'b'}]),'Properties');
	// the name entry selects the part before the extension (thunar_util_str_get_extension)
	assert.equal(P.nameSelection('notes.txt'),5);
	assert.equal(P.nameSelection('archive.tar.gz'),7);
	assert.equal(P.nameSelection('.hidden'),0);
	assert.equal(P.nameSelection('README'),0);
});

test('a single regular file: kind, sizes, dates, location and no filesystem rows',async()=>{
	const fs=guestFs();
	fs.file('/home/user/notes.txt','hello');
	const {d,last}=await dialog(fs,['/home/user/notes.txt']);
	const s=last();
	assert.equal(s.title,'notes.txt - Properties');
	assert.equal(s.singleBox,true);
	assert.equal(s.name,'notes.txt');assert.equal(s.nameSelect,5);assert.equal(s.nameEditable,true);
	assert.deepEqual([s.kind.text,s.kind.tooltip],['plain text document','text/plain']);
	assert.equal(s.location.text,'/home/user');assert.equal(s.location.visible,true);
	assert.equal(s.link.visible,false);assert.equal(s.origin.visible,false);assert.equal(s.volume.visible,false);
	assert.equal(s.created.text,'Unknown');
	assert.equal(s.deleted.visible,false);
	// a non-executable regular file shows the Open With button; without an
	// association service there is no default application
	assert.equal(s.openWith.visible,true);
	assert.deepEqual(s.openWith.rows.map(r=>r.name),['No application selected',null,'Other Application...']);
	assert.equal(s.openWith.active,0);
	assert.equal(s.openWith.tooltip,'The selected application is used to open this and other files of type "plain text document".');
	assert.deepEqual(s.size,{text:'5 bytes',tooltip:null,spinner:false});
	// the guest FileInfo has no allocated size
	assert.equal(s.sizeOnDisk.text,'unknown');
	assert.equal(s.contentVisible,false);
	assert.deepEqual([s.fsSeparator,s.filesystem.visible,s.capacity.visible,s.freespace.visible],[false,false,false,false]);
	assert.equal(s.permissionsVisible,true);
	assert.equal(s.highlight,true);assert.equal(s.metadataSupported,false);
	d.dispose();
});

test('"Other Application..." runs the chooser dialog; any response but accept resets the button',async()=>{
	const fs=guestFs();
	fs.file('/home/user/notes.txt','hello');
	const runs=[];
	const {d,last}=await dialog(fs,['/home/user/notes.txt'],{extra:{chooserDialog:async file=>{runs.push(file.uri);return -6;}}});
	const states=()=>last();
	await d.receive({type:'open-with',index:2});
	assert.deepEqual(runs,['file:///home/user/notes.txt']);
	assert.equal(states().openWith.active,0);
	// the insensitive "No application selected" row runs nothing
	await d.receive({type:'open-with',index:0});
	assert.equal(runs.length,1);
	d.dispose();
});

test('a folder: deep count of the three size labels, filesystem type, capacity and usage',async()=>{
	const fs=guestFs();
	fs.add('/home/user/d',{dir:true,mode:0o40755});
	fs.file('/home/user/d/a.txt','12345');
	fs.file('/home/user/d/b','1234567890');
	fs.add('/home/user/d/sub',{dir:true,mode:0o40755});
	const {d,last}=await dialog(fs,['/home/user/d']);
	await until(()=>last()&&!last().size.spinner,'the deep count');
	const s=last();
	assert.equal(s.size.text,'15 bytes');
	assert.equal(s.sizeOnDisk.text,'unknown');
	// the job file itself is one of the folders
	assert.equal(s.content.text,'4 items (2 files, 2 folders)');
	assert.equal(s.contentVisible,true);
	assert.equal(s.filesystem.text,'ext4');
	// total 1000000, f_bavail 300000, used f_blocks - f_bfree = 600000, usable 900000
	assert.equal(s.capacity.text,'976.6 KiB (878.9 KiB usable)');
	assert.equal(s.freespace.text,'585.9 KiB used (67%)  |  293.0 KiB free (33%)');
	assert.equal(s.freespace.fraction,0.66);
	assert.equal(s.openWith.visible,false);
	d.dispose();
});

test('deep count: unreadable folders, a lone unreadable job file and the status texts',async()=>{
	const fs=guestFs();
	fs.add('/x',{dir:true,mode:0o40755});
	fs.add('/x/locked',{dir:true,mode:0o40000,unreadable:true});
	fs.file('/x/f','abc');
	const statuses=[];
	await P.deepCount(fs,['/x'],{cancelled:()=>false,status:s=>statuses.push(s)});
	assert.deepEqual(statuses.at(-1),{totalSize:3,totalSizeOnDisk:-1,fileCount:1,directoryCount:1,unreadableDirectoryCount:1});
	assert.equal(P.sizeLabelStatusText('content',statuses.at(-1),true),'3 items (1 file, 1 folder)\n(some contents unreadable)');
	await assert.rejects(P.deepCount(fs,['/x/locked'],{cancelled:()=>false,status(){}}),{message:'Error opening directory \u201c/x/locked\u201d: Permission denied'});
	// two job files: the unreadable one is counted, not fatal
	const two=[];
	await P.deepCount(fs,['/x/locked','/x/f'],{cancelled:()=>false,status:s=>two.push(s)});
	assert.equal(P.sizeLabelStatusText('size',two.at(-1),false),'3 bytes\n(some contents unreadable)');
	assert.equal(P.sizeLabelStatusText('size',{totalSize:0,totalSizeOnDisk:0,fileCount:0,directoryCount:0,unreadableDirectoryCount:1},false),'unreadable');
	assert.equal(P.sizeLabelStatusText('size-on-disk',{totalSize:2048,totalSizeOnDisk:4096,fileCount:1,directoryCount:0,unreadableDirectoryCount:0},false),'4.1 kB (4096 bytes)');
	assert.equal(P.sizeLabelSingleText('size',{getSize:()=>1,getSizeOnDisk:()=>-1},true),'1 byte');
});

test('multiple files: names, mixed kind, shared location, link targets and the Content row',async()=>{
	const fs=guestFs();
	fs.file('/home/user/a.txt','a');
	fs.file('/home/user/b.txt','bb');
	fs.add('/home/user/c',{dir:true,mode:0o40755});
	const {d,last}=await dialog(fs,['/home/user/a.txt','/home/user/b.txt']);
	await until(()=>last()&&!last().size.spinner,'the count');
	let s=last();
	assert.equal(s.title,'Properties');
	assert.equal(s.singleBox,false);
	assert.deepEqual([s.names.text,s.names.tooltip],['a.txt, b.txt','a.txt, b.txt']);
	assert.equal(s.kind.text,'plain text document');
	assert.equal(s.location.text,'/home/user');
	assert.equal(s.size.text,'3 bytes');
	assert.equal(s.content.text,'2 items (2 files, 0 folders)');
	assert.equal(s.contentVisible,true);
	for(const key of ['created','modified','accessed','deleted','capacity','freespace','origin','link'])assert.equal(s[key].visible,false,key);
	assert.equal(s.openWith.visible,false);
	// thunar_properties_dialog_update_multiple leaves the separator and the
	// Filesystem row as constructed
	assert.equal(s.fsSeparator,true);assert.equal(s.filesystem.visible,true);assert.equal(s.filesystem.text,'');
	d.dispose();
	const mixed=await dialog(fs,['/home/user/a.txt','/home/user/c']);
	s=mixed.last();
	assert.equal(s.kind.text,'mixed');
	mixed.d.dispose();
});

test('permission bits map to the access combos and back to chmod masks',()=>{
	assert.deepEqual(C.accessModes(0o754),[2,2,3]);
	assert.deepEqual(C.accessModes(0o620),[0,1,3]);
	assert.deepEqual(C.accessStoreRows(4),['None','Write only','Read only','Read & Write','Varying (no change)']);
	assert.deepEqual(C.accessChangeMasks(2,3,false),{dirMask:0o600,dirMode:0o600,fileMask:0o600,fileMode:0o600});
	// a folder keeps the exec bit in sync with read
	assert.deepEqual(C.accessChangeMasks(1,2,true),{dirMask:0o070,dirMode:0o050,fileMask:0o060,fileMode:0o040});
	assert.deepEqual(C.accessChangeMasks(0,1,true),{dirMask:0o007,dirMode:0o002,fileMask:0o006,fileMode:0o002});
	assert.equal(C.accessChangeMasks(0,4,true),null);
	assert.equal(C.chmodMode(0o100644,0o600,0o400),0o444);
	assert.equal(C.fixedDirectoryMode(0o40644),0o511);
	assert.equal(C.fixedDirectoryMode(0o40600),0o500);
});

test('owner label and group store: primary first, separators, system groups last',()=>{
	const db=C.parseUserDatabase('root:x:0:0:root:/root:/bin/sh\nuser:x:1000:1000:Jane & Doe,,,:/home/user:/bin/sh\nanna:x:1002:1002:&,1:/home/anna:/bin/sh\n','root:x:0:\nwheel:x:10:user\nuser:x:1000:\nstaff:x:200:user\nAudio:x:29:user\nbeta:x:300:user\n');
	assert.equal(C.sessionUid(db,{USER:'user'}),1000);
	assert.equal(C.sessionUid(db,{HOME:'/home/anna'}),1002);
	assert.equal(C.sessionUid(db,{USER:'nobody'}),-1);
	assert.deepEqual(C.thunarUser(db,1000),{id:1000,name:'user',realName:'Jane User Doe',primaryGroup:1000});
	assert.equal(C.thunarUser(db,1000).realName,'Jane User Doe');
	assert.equal(C.thunarUser(db,1002).realName,'Anna');
	assert.deepEqual(C.thunarUser(db,77),{id:77,name:'77',realName:null,primaryGroup:null});
	const groups=C.userGroups(db,C.thunarUser(db,1000),1000);
	assert.deepEqual(groups,[1000,10,200,29,300]);
	// another user's groups are only the primary one
	assert.deepEqual(C.userGroups(db,C.thunarUser(db,1002),1000),[1002]);
	const store=C.groupStore(db,groups,1000);
	assert.deepEqual(store.rows.map(r=>r.name),['user',null,'beta','staff',null,'Audio','wheel']);
	assert.equal(store.active,0);
	// a file group outside the user's groups is added and sorted first
	assert.deepEqual(C.groupStore(db,groups,0).rows.map(r=>r.name),['root',null,'beta','staff','user',null,'Audio','wheel']);
	// without a common group there are no separators and no active row
	assert.deepEqual(C.groupStore(db,groups,null),{rows:['beta','staff','user','Audio','wheel'].map(name=>({name,gid:{beta:300,staff:200,user:1000,Audio:29,wheel:10}[name]})),active:-1});
});

test('the chooser state for one file, mixed files and a fixable folder',async()=>{
	const fs=guestFs();
	fs.file('/home/user/run.sh','#!/bin/sh\n',{mode:0o100754});
	fs.file('/home/user/other.txt','x',{mode:0o100640,uid:1001,gid:1001});
	fs.add('/home/user/bad',{dir:true,mode:0o40644});
	let {d,last}=await dialog(fs,['/home/user/run.sh']);
	let p=last().permissions;
	assert.equal(p.userLabel,'Jane User Doe (user)');
	assert.deepEqual(p.access.map(a=>a.active),[2,2,3]);
	assert.deepEqual(p.groupRows.map(r=>r.name),['user',null,'staff',null,'audio','wheel']);
	assert.equal(p.groupActive,0);
	assert.deepEqual([p.programVisible,p.programActive,p.fixpermVisible,p.mutable],[true,true,false,true]);
	d.dispose();
	({d,last}=await dialog(fs,['/home/user/run.sh','/home/user/other.txt']));
	p=last().permissions;
	assert.equal(p.userLabel,'Mixed file owners');
	assert.deepEqual(p.access.map(a=>a.active),[4,2,3]);
	assert.equal(p.access[0].rows.length,5);
	// not every file belongs to the session user
	assert.equal(p.mutable,false);
	d.dispose();
	({d,last}=await dialog(fs,['/home/user/bad']));
	p=last().permissions;
	assert.deepEqual([p.programVisible,p.fixpermVisible],[false,true]);
	d.dispose();
});

test('changing access without chmod in the guest service asks to skip with the GIO error, then hides the progress',async()=>{
	const fs=guestFs();
	fs.file('/home/user/a.txt','a');
	const {d,last,asked}=await dialog(fs,['/home/user/a.txt'],{answer:ask=>ask.kind==='message'&&ask.spec.title==='Attention'?C.THUNAR_JOB_RESPONSE_SKIP:-6});
	await d.receive({type:'access',n:1,active:3});
	await until(()=>asked.length===1&&last().permissions.progressVisible===false,'the job');
	assert.deepEqual(asked[0].spec,{title:'Attention',messageType:'question',text:'Failed to change the permissions of "a.txt".',
		secondaryText:'Error setting permissions: Operation not supported.\n\nDo you want to skip it?',
		buttons:[['S_kip All',C.THUNAR_JOB_RESPONSE_SKIP_ALL],['_Skip',C.THUNAR_JOB_RESPONSE_SKIP],['_Retry',C.THUNAR_JOB_RESPONSE_RETRY],['_Cancel',-6]],defaultResponse:-6});
	assert.equal(last().permissions.access[1].active,3);
	assert.equal(last().permissions.gridSensitive,true);
	d.dispose();
});

test('a folder asks to apply recursively; the job collects children first and chmods with the masks',async()=>{
	const fs=guestFs();
	fs.chmod=async(path,mode)=>{fs.chmods.push([path,mode.toString(8)]);const e=fs.entries.get(path);e.mode=(e.mode&~0o7777)|mode;};
	fs.add('/home/user/d',{dir:true,mode:0o40700});
	fs.file('/home/user/d/f','x',{mode:0o100600});
	fs.add('/home/user/d/s',{dir:true,mode:0o40700});
	fs.file('/home/user/d/s/g','y',{mode:0o100600});
	const {d,asked,preferences}=await dialog(fs,['/home/user/d'],{answer:ask=>ask.kind==='recursive'?{response:-8,check:true}:-6});
	// group: read only
	await d.receive({type:'access',n:1,active:2});
	await until(()=>fs.chmods.length===4,'the recursive chmod');
	assert.equal(asked[0].kind,'recursive');
	assert.equal(preferences.getProperty('misc-recursive-permissions'),'THUNAR_RECURSIVE_PERMISSIONS_ALWAYS');
	assert.deepEqual(fs.chmods,[['/home/user/d/s/g','640'],['/home/user/d/s','750'],['/home/user/d/f','640'],['/home/user/d','750']]);
	d.dispose();
	// cancelling the question resets the combos to the files
	const again=await dialog(fs,['/home/user/d'],{prefs:{'misc-recursive-permissions':'THUNAR_RECURSIVE_PERMISSIONS_ASK'},answer:()=>-6});
	await again.d.receive({type:'access',n:0,active:3});
	assert.equal(again.last().permissions.access[0].active,0);
	again.d.dispose();
});

test('collect order and the group job without chown',async()=>{
	const fs=guestFs();
	fs.add('/t',{dir:true,mode:0o40755});
	fs.file('/t/1','1');fs.file('/t/2','2');
	fs.add('/t/3',{dir:true,mode:0o40755});fs.file('/t/3/4','4');
	assert.deepEqual(await C.collectNofollow(fs,['/t','/home/user'],{cancelled:()=>false}),['/home/user','/t/3/4','/t/3','/t/2','/t/1','/t']);
	const asked=[];
	await C.changeGroupJob(fs,['/t/1','/t/2'],200,false,{cancelled:()=>false,cancel(){},ask:async(message,choices)=>{asked.push([message,choices]);return C.THUNAR_JOB_RESPONSE_SKIP_ALL;}});
	// "Skip All" answers the later questions
	assert.deepEqual(asked,[['Failed to change the group of "1": Error setting owner: Operation not supported.\n\nDo you want to skip it?',C.THUNAR_JOB_RESPONSE_SKIP|C.THUNAR_JOB_RESPONSE_SKIP_ALL|C.THUNAR_JOB_RESPONSE_CANCEL|C.THUNAR_JOB_RESPONSE_RETRY]]);
	assert.deepEqual(C.jobAskDialogText('Copying "a": b.\n\nDo you want to skip it?'),{primary:'Copying "a".',secondary:'b.\n\nDo you want to skip it?'});
	assert.deepEqual(C.jobAskDialogText('No colon.\n\nQuestion?'),{primary:'No colon.',secondary:'Question?'});
});

test('the fix button corrects a folder after the confirmation',async()=>{
	const fs=guestFs();
	fs.chmod=async(path,mode)=>{fs.chmods.push([path,mode.toString(8)]);};
	fs.add('/home/user/bad',{dir:true,mode:0o40644});
	const {d,asked}=await dialog(fs,['/home/user/bad'],{answer:ask=>ask.spec?.title==='Folder permissions'?-5:-6});
	await d.receive({type:'fixperm'});
	await until(()=>fs.chmods.length===1,'the fix');
	assert.equal(asked[0].spec.text,'Correct folder permissions automatically?');
	// mask 0511: the owner bits r-x and the exec bits follow read
	assert.deepEqual(fs.chmods,[['/home/user/bad','755']]);
	d.dispose();
});

test('rename on activate, and the error dialog with the entry reset on failure',async()=>{
	const fs=guestFs();
	fs.file('/home/user/a.txt','a');
	fs.file('/home/user/taken.txt','t');
	const {d,sent,asked,last,list}=await dialog(fs,['/home/user/a.txt'],{answer:()=>-7});
	await d.receive({type:'name',text:'a.txt'});
	assert.equal(asked.length,0);
	await d.receive({type:'name',text:'b.txt'});
	await until(()=>last().title==='b.txt - Properties','the renamed title');
	assert.equal(list[0].path,'/home/user/b.txt');
	assert.ok(fs.entries.has('/home/user/b.txt'));
	await d.receive({type:'name',text:'taken.txt'});
	await until(()=>asked.length===1,'the error');
	assert.deepEqual(sent.filter(([type])=>type==='name-reset').map(([,value])=>value),['b.txt']);
	assert.deepEqual(asked[0].spec,{title:'Error',messageType:'error',text:'Failed to rename "b.txt".',secondaryText:'Error renaming file: File exists.',buttons:[['_Close',-7]],defaultResponse:-7});
	d.dispose();
});

test('emblems: the theme Emblems context, counts per file and the four-emblem limit',async()=>{
	const fs=guestFs();
	for(const dir of ['/usr/share/icons','/usr/share/icons/Test','/usr/share/icons/Test/emblems','/usr/share/icons/hicolor','/usr/share/icons/hicolor/e'])fs.add(dir,{dir:true,mode:0o40755,uid:0,gid:0});
	fs.file('/usr/share/icons/Test/index.theme','[Icon Theme]\nName=Test\nInherits=hicolor\nDirectories=emblems\n\n[emblems]\nSize=32\nContext=Emblems\n');
	fs.file('/usr/share/icons/hicolor/index.theme','[Icon Theme]\nName=Hicolor\nDirectories=e\n\n[e]\nSize=16\nContext=Emblems\n');
	for(const name of ['emblem-favorite.png','emblem-important.svg','emblem-symbolic-link.png','Emblem-B.png','emblem-urgent-symbolic.symbolic.png','notes.txt'])fs.file('/usr/share/icons/Test/emblems/'+name,'');
	fs.file('/usr/share/icons/hicolor/e/emblem-new.png','');
	fs.file('/usr/share/icons/hicolor/e/emblem-photos.png','');
	assert.deepEqual(await P.listIconsInContext(fs,['/usr/share/icons'],'Test','Emblems'),['Emblem-B','emblem-favorite','emblem-important','emblem-new','emblem-photos','emblem-symbolic-link','emblem-urgent-symbolic']);
	fs.file('/home/user/a.txt','a');
	const {d,last,asked,list}=await dialog(fs,['/home/user/a.txt'],{answer:()=>-7});
	assert.deepEqual(last().emblems.map(e=>[e.emblem,e.tooltip,e.active]),[['Emblem-B','Emblem-B',false],['emblem-favorite','favorite',false],['emblem-important','important',false],['emblem-new','new',false],['emblem-photos','photos',false],['emblem-urgent-symbolic','urgent-symbolic',false]]);
	for(const emblem of ['emblem-favorite','emblem-important','emblem-new','emblem-photos'])await d.receive({type:'emblem',emblem,active:true});
	// the in-memory info carries them, as thunar_g_file_set_metadata_setting does
	assert.deepEqual(list[0].getInfo().emblems,['emblem-favorite','emblem-important','emblem-new','emblem-photos']);
	await d.receive({type:'emblem',emblem:'Emblem-B',active:true});
	await until(()=>asked.length===1,'the warning');
	assert.equal(asked[0].spec.primary,'Too many emblems selected');
	assert.equal(asked[0].spec.secondary,'A maximum of 4 emblems is supported per file.');
	assert.equal(last().emblems[0].active,false);
	await d.receive({type:'emblem',emblem:'emblem-new',active:false});
	assert.deepEqual(list[0].getInfo().emblems,['emblem-favorite','emblem-important','emblem-photos']);
	d.dispose();
});

test('a deleted file destroys the dialog; Help asks to read the manual online',async()=>{
	const fs=guestFs();
	fs.file('/home/user/a.txt','a');
	const {d,sent,asked,files,list}=await dialog(fs,['/home/user/a.txt'],{answer:()=>-9});
	await d.receive({type:'help'});
	assert.equal(asked[0].kind,'xfce');
	assert.equal(asked[0].spec.primary,'Do you want to read the manual online?');
	files.signalDestroy(list[0]);
	assert.deepEqual(sent.at(-1),['destroy',undefined]);
});
