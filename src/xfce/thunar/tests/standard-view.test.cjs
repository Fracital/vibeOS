const {registerHooks}=require('node:module');
const {test}=require('node:test');
const assert=require('node:assert/strict');
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e}}});
const {ThunarFileCache}=require('../thunar-file.ts');
const {ThunarFolderCache}=require('../thunar-folder.ts');
const {ThunarPreferences}=require('../thunar-preferences.ts');
const {ThunarStandardView}=require('../thunar-standard-view.ts');
const {ThunarFileMetadata}=require('../thunar-file-metadata.ts');
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(beforeStat=async()=>{}){
	const children={'/home/xfce':['Folder','file10','file2','.hidden'],'/home/xfce/Folder':['inner'],'/home':['xfce'],'/':['home']};
	const filesSet=new Set(Object.entries(children).flatMap(([dir,names])=>names.map(name=>dir.replace(/\/$/,'')+'/'+name)));
	const fs={async readDir(path){if(!children[path])throw Error('not directory');return [...children[path]]},async stat(path){await beforeStat(path);if(!children[path]&&!filesSet.has(path))throw Object.assign(Error('missing'),{code:'ENOENT'});return {directory:!!children[path],size:42,mtime:1}}};
	const files=new ThunarFileCache(fs),folders=new ThunarFolderCache(fs,files),preferences=new ThunarPreferences(null,{trash:false,metadata:false});
	const errors=[],launched=[];
	const view=new ThunarStandardView({files,folders,preferences,metadata:{async describe(){return {description:'folder',iconUrl:'guest-icon'}},async icon(){return 'guest-icon'}},home:'/home/xfce',scale:()=>2,launch:async uri=>{launched.push(uri)},error:e=>errors.push(e)});
	return {view,errors,launched,children,dispose(){view.dispose();folders.dispose();files.dispose();preferences.dispose()}};
}
test('standard view navigates, binds loading, restores child selection from back and forward history',async()=>{
	const f=fixture(),v=f.view;
	try{
		await v.navigate('/home/xfce');await tick();
		assert.equal(v.getLoading(),false);assert.deepEqual(v.snapshot().rows.map(r=>r.uri),['file:///home/xfce/Folder','file:///home/xfce/file2','file:///home/xfce/file10']);
		await v.activate('file:///home/xfce/Folder');await tick();
		assert.equal(v.getCurrentDirectory().path,'/home/xfce/Folder');assert.equal(v.snapshot().canBack,true);
		await v.back();await tick();
		assert.equal(v.getCurrentDirectory().path,'/home/xfce');
		assert.deepEqual(v.getSelectedFiles(),['file:///home/xfce/Folder']);
		await v.forward();await tick();
		assert.equal(v.getCurrentDirectory().path,'/home/xfce/Folder');
		assert.equal(v.snapshot().rows.length,1);
		await v.up();await tick();
		assert.deepEqual(v.getSelectedFiles(),['file:///home/xfce/Folder']);
		await v.activate('file:///home/xfce/file2');
		assert.deepEqual(f.launched,['file:///home/xfce/file2']);assert.deepEqual(f.errors,[]);
	}finally{f.dispose()}
});
test('selection accepts only visible files and reload removes deleted selections',async()=>{
	const f=fixture(),v=f.view;
	try{
		await v.navigate('/home/xfce');await tick();
		v.setSelectedFiles(['file:///home/xfce/file2','file:///home/xfce/.hidden','file:///missing']);
		assert.deepEqual(v.getSelectedFiles(),['file:///home/xfce/file2']);
		f.children['/home/xfce']=f.children['/home/xfce'].filter(x=>x!=='file2');
		await v.reload();await tick();
		assert.equal(v.snapshot().rows.length,2);assert.deepEqual(v.getSelectedFiles(),[]);
	}finally{f.dispose()}
});
test('metadata resolves MIME description, icon, owner, group from guest files',async()=>{
	const contents={
		'/usr/share/mime/globs2':'50:text/plain:*.txt\n60:application/x-special:*.special.txt\n',
		'/usr/share/mime/text/plain.xml':'<mime-type><comment>plain &amp; text</comment></mime-type>',
		'/usr/share/mime/generic-icons':'text/plain:text-x-generic\n',
		'/etc/passwd':'xfce:x:1000:1000:Test User:/home/xfce:/bin/sh\n',
		'/etc/group':'users:x:1000:\n',
	};
	const fs={async readFile(p){if(!(p in contents))throw Error('missing');return new TextEncoder().encode(contents[p])},async readDir(){return []}};
	const icons={async lookup(name,size,scale){if(name==='text-x-generic')return {url:'guest-icon',size,scale}},setTheme(){},subscribe(){return()=>{}}};
	const cache=new ThunarFileCache({async stat(){return {directory:false,size:1,mtime:1,uid:1000,gid:1000}}});
	const file=await cache.getForUri('/home/xfce/A.TXT');
	const m=new ThunarFileMetadata(fs,icons,{HOME:'/home/xfce',XDG_DATA_DIRS:'/usr/share'});
	assert.deepEqual(await m.describe(file,24,2,false),{description:'plain & text',owner:'Test User (xfce)',ownerName:'xfce',group:'users',itemCount:undefined,iconUrl:'guest-icon'});
	assert.equal(file.getContentType(),'text/plain');cache.dispose();
});
test('special directory icons use guest XDG paths and desktop fallback, not basename heuristics',async()=>{
	const {parseUserDirs}=require('../thunar-file-metadata.ts');
	assert.deepEqual([...parseUserDirs('XDG_DOCUMENTS_DIR="$HOME/Work Files"\nXDG_MUSIC_DIR="/mnt/Music"\nXDG_DOWNLOAD_DIR="$(touch unsafe)"\n','/home/user')],[['DOCUMENTS','/home/user/Work Files'],['MUSIC','/mnt/Music'],['DESKTOP','/home/user/Desktop']]);
	const fs={async readFile(p){if(p==='/home/user/.config/user-dirs.dirs')return new TextEncoder().encode('XDG_DOCUMENTS_DIR="$HOME/Work Files"');throw Error('missing')},async readDir(){return []}};
	const icons={async lookup(name){return {url:name}},setTheme(){},subscribe(){return()=>{}}};
	const files=new ThunarFileCache({stat:async()=>({size:0,mtime:0,directory:true})});
	const m=new ThunarFileMetadata(fs,icons,{HOME:'/home/user'});
	assert.equal(await m.icon(await files.getForUri('/home/user/Work Files'),48,1),'folder-documents');
	assert.equal(await m.icon(await files.getForUri('/home/user/Documents'),48,1),'folder');
	assert.equal(await m.icon(await files.getForUri('/home/user/Desktop'),48,1),'user-desktop');
	assert.equal(await m.icon(await files.getForUri('/home/user/Documents'),48,1,'drop'),'folder-drag-accept');
	assert.equal(await m.icon(await files.getForUri('/home/user'),48,1),'user-home');
	files.dispose();
});
test('desktop icons honor executable permission and system data dirs, keep actual filename without GVfs',async()=>{
	const {desktopIcon}=require('../thunar-file-metadata.ts');
	assert.equal(desktopIcon('[Desktop Entry]\nName=Launcher\nIcon=foo.svg\nExec=ignored'),'foo');
	assert.equal(desktopIcon('[Desktop Entry]\nIcon=/icons/test.png'),'/icons/test.png');
	const fs={async readFile(p){if(p.endsWith('.desktop'))return new TextEncoder().encode('[Desktop Entry]\nName=Launcher\nIcon=custom.svg');throw Error('missing')},async readDir(){return []}};
	const icons={async lookup(name){return {url:name}},setTheme(){},subscribe(){return()=>{}}};
	const files=new ThunarFileCache({stat:async p=>({size:0,mtime:0,directory:false,mimeType:'application/x-desktop',executable:p.includes('allowed')})});
	const m=new ThunarFileMetadata(fs,icons,{HOME:'/home/user',XDG_DATA_DIRS:'/usr/share'});
	assert.equal(await m.icon(await files.getForUri('/usr/share/applications/x.desktop'),48,1),'custom');
	const allowed=await files.getForUri('/home/user/allowed.desktop');
	assert.equal(await m.icon(allowed,48,1),'custom');assert.equal(allowed.displayName,'allowed.desktop');
	assert.equal(await m.icon(await files.getForUri('/home/user/blocked.desktop'),48,1),'application-x-desktop');
	files.dispose();
});
test('statusbar counts all folder contents including hidden files; selection uses selected rows',async()=>{
	const f=fixture(),v=f.view;
	try{
		await v.navigate('/home/xfce');await tick();
		assert.equal(v.snapshot().statusbarText,'1 folder  |  3 files: 126 bytes');
		v.setSelectedFiles(['file:///home/xfce/Folder']);
		assert.equal(v.snapshot().statusbarText,'"Folder"  |  folder');
		v.setSelectedFiles(['file:///home/xfce/file2','file:///home/xfce/file10']);
		assert.equal(v.snapshot().statusbarText,'Selection: 2 files: 84 bytes');
	}finally{f.dispose()}
});
test('bookmarks preserve encoded paths, labels and invalid URI rejection',()=>{
	const {parseBookmarks}=require('../thunar-shortcuts-model.ts');
	assert.deepEqual(parseBookmarks('file:///home/user/Work%20Files Work Files\nfile:///tmp\n\nfile://server/x Invalid\n'),[
		{uri:'file:///home/user/Work%20Files',label:'Work Files'},{uri:'file:///tmp',label:undefined}
	]);
});
test('view type changes preserve directory and selected URI, bind per-view zoom',async()=>{
	const f=fixture(),v=f.view;
	try{
		await v.navigate('/home/xfce');await tick();
		v.setSelectedFiles(['file:///home/xfce/Folder']);
		assert.equal(v.snapshot().viewType,'ThunarDetailsView');
		assert.equal(v.snapshot().iconSize,24);
		v.setViewType('ThunarIconView');await tick();
		assert.equal(v.snapshot().iconSize,64);
		assert.equal(v.snapshot().zoomLevel,'THUNAR_ZOOM_LEVEL_100_PERCENT');
		assert.deepEqual(v.snapshot().selected,['file:///home/xfce/Folder']);
		assert.equal(v.snapshot().directory,'file:///home/xfce');
		v.setViewType('ThunarCompactView');await tick();
		assert.equal(v.snapshot().iconSize,16);
		assert.deepEqual(v.snapshot().selected,['file:///home/xfce/Folder']);
	}finally{f.dispose()}
});
test('icon view upstream wrap widths and compact layout parameters',()=>{
	const {iconViewWrapWidth,iconViewLayout}=require('../thunar-icon-view.ts');
	const {compactViewLayout}=require('../thunar-compact-view.ts');
	assert.deepEqual([25,38,50,75,100,1600].map(n=>iconViewWrapWidth('THUNAR_ZOOM_LEVEL_'+n+'_PERCENT')),[48,64,72,112,128,128]);
	assert.deepEqual(iconViewLayout('THUNAR_ZOOM_LEVEL_150_PERCENT',true),{orientation:'horizontal',width:-1,margin:5,layout:'rows',wrapWidth:128,maxChars:0,iconPadding:1,rowSpacing:6,columnSpacing:6,textXalign:0,textYalign:0.5,textAlignment:'left',textEllipsize:'none',textWrapMode:'word-char'});
	assert.deepEqual(iconViewLayout('THUNAR_ZOOM_LEVEL_25_PERCENT',false,5,6),{orientation:'vertical',width:52,margin:3,layout:'rows',wrapWidth:48,maxChars:0,iconPadding:1,rowSpacing:6,columnSpacing:6,textXalign:0.5,textYalign:0,textAlignment:'center',textEllipsize:'none',textWrapMode:'word-char'});
	assert.deepEqual(compactViewLayout(100),{orientation:'horizontal',width:-1,margin:3,layout:'columns',wrapWidth:-1,maxChars:100,iconPadding:2,rowSpacing:0,columnSpacing:6,textXalign:0,textYalign:0.5,textAlignment:'center',textEllipsize:'middle',textWrapMode:'none'});
	assert.equal(compactViewLayout(-1).maxChars,0);
});

test('latest directory intent wins when earlier stat resolves late',async()=>{
	let unblock;
	const gate=new Promise(resolve=>{unblock=resolve});
	const f=fixture(path=>path==='/home/xfce/Folder'?gate:Promise.resolve()),v=f.view;
	try{
		const slow=v.navigate('/home/xfce/Folder');
		await tick();
		await v.navigate('/home');await tick();
		unblock();await slow;await tick();
		assert.equal(v.getCurrentDirectory().path,'/home');
		assert.deepEqual(v.snapshot().rows.map(row=>row.uri),['file:///home/xfce']);
	}finally{unblock();f.dispose()}
});
test('selection actions apply to visible rows and replace selection',async()=>{
	const f=fixture(),v=f.view;
	try{
		await v.navigate('/home/xfce');await tick();
		v.selectAllFiles();
		assert.deepEqual(v.getSelectedFiles(),v.snapshot().rows.map(row=>row.uri));
		v.invertSelection();assert.deepEqual(v.getSelectedFiles(),[]);
		v.setSelectionFromView(['file:///home/xfce/file2','file:///home/xfce/.hidden']);
		v.invertSelection();assert.deepEqual(v.getSelectedFiles(),['file:///home/xfce/Folder','file:///home/xfce/file10']);
		v.unselectAllFiles();assert.deepEqual(v.getSelectedFiles(),[]);
	}finally{f.dispose()}
});

test('shared sessions own independent tab state and retain one pool until the last close',async()=>{
	const {createStandardViewResources,createStandardViewSession}=require('../thunar-standard-view.ts');
	const children={'/home/xfce':['Folder','file'],'/home/xfce/Folder':['inner']};
	const entries=new Set(Object.entries(children).flatMap(([dir,names])=>names.map(name=>dir+'/'+name)));
	const values=new Map([['/last-view','ThunarDetailsView']]),listeners=new Map();
	let nextId=0;
	const channel={
		async hasProperty(key){return values.has(key)},getCached(key){return values.get(key)},
		async getProperty(key){return values.get(key)},async prefetch(){},
		async setProperty(key,value){values.set(key,value);for(const fn of listeners.values())fn(channel,key,value)},
		connect(_signal,fn){listeners.set(++nextId,fn);return nextId},disconnect(id){listeners.delete(id)},
	};
	const displaySubscribers=new Set(),iconSubscribers=new Set();
	const subscribe=(set,fn)=>{set.add(fn);return()=>set.delete(fn)};
	const services={
		env:{HOME:'/home/xfce'},
		fs:{async stat(path){if(!children[path]&&!entries.has(path))throw Object.assign(Error('missing'),{code:'ENOENT'});return {directory:!!children[path],size:42,mtime:1}},async readDir(path){if(!children[path])throw Error('not directory');return children[path]},async readFile(){throw Error('missing')}},
		xfconf:{channel:()=>channel},
		display:{monitors:()=>[{id:'m',scale:2}],activeMonitor:()=>'m',subscribe:fn=>subscribe(displaySubscribers,fn)},
		icons:{lookup:async()=>undefined,subscribe:fn=>subscribe(iconSubscribers,fn)},
		launcher:{openUri:async()=>{}}
	};
	const contexts=['a','b'].map(id=>({id,services,messages:[],send(type,payload){this.messages.push({type,payload})}}));
	const pool=await createStandardViewResources(contexts[0]);
	const a=await createStandardViewSession(contexts[0],pool),b=await createStandardViewSession(contexts[1],pool);
	try{
		assert.equal(listeners.size,1);
		for(const key of ['files','folders','preferences','metadata','resources'])assert.equal(a[key],b[key]);
		assert.notEqual(a.view,b.view);assert.notEqual(a.view.history,b.view.history);assert.notEqual(a.view.model,b.view.model);
		assert.equal(a.view.columnModel,b.view.columnModel);
		await a.receive({type:'open',payload:'/home/xfce'});await b.receive({type:'open',payload:'/home/xfce'});await tick();
		assert.equal(a.view.getCurrentDirectory(),b.view.getCurrentDirectory());
		assert.equal(a.view.model.getFolder(),b.view.model.getFolder());
		await a.receive({type:'selection',payload:['file:///home/xfce/file']});await tick();
		assert.deepEqual(a.view.getSelectedFiles(),['file:///home/xfce/file']);assert.deepEqual(b.view.getSelectedFiles(),[]);
		await a.receive({type:'activate',payload:'file:///home/xfce/Folder'});await tick();
		assert.equal(a.view.snapshot().canBack,true);assert.equal(b.view.snapshot().canBack,false);
		assert.equal(b.view.snapshot().directory,'file:///home/xfce');
		assert.equal(contexts[1].messages.some(m=>m.type==='state'&&m.payload.directory==='file:///home/xfce/Folder'),false);
		a.dispose();a.dispose();
		assert.equal(displaySubscribers.size,1);assert.equal(iconSubscribers.size,1);assert.equal(listeners.size,1);
		pool.dispose();
		await assert.rejects(createStandardViewSession(contexts[0],pool),/closed/);
		await b.receive({type:'select-all'});await tick();assert.equal(b.view.getSelectedFiles().length,2);
		b.dispose();b.dispose();
		assert.equal(displaySubscribers.size,0);assert.equal(iconSubscribers.size,0);assert.equal(listeners.size,0);
		const privateSession=await createStandardViewSession(contexts[0]);assert.equal(listeners.size,1);
		privateSession.dispose();assert.equal(listeners.size,0);
	}finally{a.dispose();b.dispose();pool.dispose()}
});

test('details restores the first visible URI only on return to a parent',async()=>{
	const f=fixture(),v=f.view;
	try{
		await v.navigate('/home/xfce');await tick();
		const directory='file:///home/xfce',child=directory+'/Folder',first=directory+'/file2';
		v.recordVisibleRange(directory,first,'ThunarDetailsView');
		// Reports from the wrong directory/view or missing rows cannot overwrite it.
		v.recordVisibleRange(directory,directory+'/missing','ThunarDetailsView');
		v.recordVisibleRange(directory,child,'ThunarIconView');
		await v.navigate(child);await tick();
		await v.back();await tick();
		assert.deepEqual(v.getSelectedFiles(),[child]);
		assert.equal(v.snapshot().cursorRequest.uri,child);
		assert.deepEqual({...v.snapshot().scrollRequest,serial:0},{serial:0,uri:first,useAlign:true,rowAlign:0,colAlign:0});
		await v.navigate('/home');await tick();
		await v.navigate(directory);await tick();
		assert.equal(v.snapshot().scrollRequest,undefined);
	}finally{f.dispose()}
});
test('scroll-to-file defers until loading, with most recent explicit target winning',async()=>{
	let unblock,hold=false;
	const gate=new Promise(resolve=>{unblock=resolve});
	const f=fixture(path=>hold&&path.endsWith('/file2')?gate:Promise.resolve()),v=f.view;
	try{
		hold=true;
		await v.navigate('/home/xfce');
		assert.equal(v.getLoading(),true);
		v.scrollToFile('file:///home/xfce/file10',true,true,0.25,0.5);
		v.scrollToFile('file:///home/xfce/file2',true,true,0.75,0.25);
		assert.equal(v.snapshot().scrollRequest,undefined);
		unblock();await tick();await tick();
		assert.equal(v.getLoading(),false);
		assert.deepEqual(v.getSelectedFiles(),['file:///home/xfce/file2']);
		assert.deepEqual({...v.snapshot().scrollRequest,serial:0},{serial:0,uri:'file:///home/xfce/file2',useAlign:true,rowAlign:0.75,colAlign:0.25});
	}finally{unblock();f.dispose()}
});
test('pattern selection places cursor on the first displayed match',async()=>{
	const f=fixture(),v=f.view;
	try{
		await v.navigate('/home/xfce');await tick();
		v.selectByPattern('file');
		assert.deepEqual(v.getSelectedFiles(),['file:///home/xfce/file2','file:///home/xfce/file10']);
		assert.equal(v.snapshot().cursorRequest.uri,'file:///home/xfce/file2');
		assert.equal(v.snapshot().scrollRequest.uri,'file:///home/xfce/file2');
		v.selectByPattern('no-match');
		assert.deepEqual(v.getSelectedFiles(),[]);
		assert.equal(v.snapshot().cursorRequest,undefined);
	}finally{f.dispose()}
});
