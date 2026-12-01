const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ThunarWindowTabs,tabTitle}=require('../thunar-window-tabs.ts');
const make=name=>({name,closed:0,getCurrentDirectory(){return {uri:'file:///'+name}},snapshot(){return {displayName:name,fullParsedPath:'/'+name,loading:false}},dispose(){this.closed++}});
test('new tab is inserted after current and switch behavior follows preference',()=>{
	const switches=[],t=new ThunarWindowTabs(v=>switches.push(v?.name));
	const a=make('a'),b=make('b'),c=make('c'),d=make('d');
	t.insertAfterCurrent(a,'stay',false);assert.equal(t.getActiveView(),a);assert.equal(t.showTabs(false),false);
	t.insertAfterCurrent(b,'follow-preference',false);assert.equal(t.getActiveView(),a);
	t.insertAfterCurrent(c,'switch',false);assert.equal(t.getActiveView(),c);
	t.insertAfterCurrent(d,'follow-preference',true);assert.equal(t.getActiveView(),d);
	assert.deepEqual(t.getPages().map(x=>x.view.name),['a','c','d','b']);
	assert.deepEqual(switches,['a','c','d']);assert.equal(t.showTabs(false),true);
	t.dispose();for(const v of [a,b,c,d])assert.equal(v.closed,1);
});
test('tab navigation wraps, reordering and inactive removal preserve identity',()=>{
	const t=new ThunarWindowTabs(()=>{}),a=make('a'),b=make('b'),c=make('c');
	const p=t.insertAfterCurrent(a,'switch',true);
	const q=t.insertAfterCurrent(b,'switch',true);
	const r=t.insertAfterCurrent(c,'switch',true);
	t.next();assert.equal(t.getActiveView(),a);
	t.previous();assert.equal(t.getActiveView(),c);
	t.setCurrentPage(10);assert.equal(t.getActiveView(),c);
	t.reorder(r.id,0);assert.equal(t.getCurrentPage(),0);
	t.remove(q.id);assert.equal(t.getActiveView(),c);assert.equal(b.closed,1);
	t.remove(r.id);assert.equal(t.getActiveView(),a);
	assert.deepEqual(t.getDirectories(),{uris:['file:///a'],activePage:0});
	t.remove(p.id);assert.equal(t.getCurrentPage(),-1);assert.equal(t.getActiveView(),null);
	t.dispose();assert.equal(a.closed,1);assert.equal(c.closed,1);
});
test('tab title follows display-name/full-parsed-path bindings and loading',()=>{
	const state={displayName:'Documents',fullParsedPath:'/home/user/Documents',loading:true};
	assert.deepEqual(tabTitle(state,false),{label:'Documents',tooltip:'/home/user/Documents',ellipsize:'end',loading:true});
	assert.deepEqual(tabTitle(state,true),{label:'/home/user/Documents',tooltip:'/home/user/Documents',ellipsize:'start',loading:true});
});

test('directory-specific view type overrides last view only when enabled and valid',()=>{
	const {registerHooks}=require('node:module');
	const hook=registerHooks({resolve(specifier, context, next) {
		try{return next(specifier,context)}catch(e){if(specifier.startsWith('.')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);throw e}
	}});
	try{
		const {viewTypeForDirectory,windowTitle}=require('../thunar-window.ts');
		const state={directory:'file:///home/user/Documents',displayName:'Documents',fullParsedPath:'/home/user/Documents'};
		for(const [style,title] of Object.entries({FOLDER_NAME_WITH_THUNAR_SUFFIX:'Documents - Thunar',FOLDER_NAME_WITHOUT_THUNAR_SUFFIX:'Documents',FULL_PATH_WITH_THUNAR_SUFFIX:'/home/user/Documents - Thunar',FULL_PATH_WITHOUT_THUNAR_SUFFIX:'/home/user/Documents'}))assert.equal(windowTitle(state,'THUNAR_WINDOW_TITLE_STYLE_'+style),title);
		const dir={getMetadataSetting:key=>key==='thunar-view-type'?'ThunarCompactView':null};
		assert.equal(viewTypeForDirectory(dir,true,'ThunarDetailsView'),'ThunarCompactView');
		assert.equal(viewTypeForDirectory(dir,false,'ThunarDetailsView'),'ThunarDetailsView');
		assert.equal(viewTypeForDirectory({getMetadataSetting:()=> 'void'},true,'ThunarDetailsView'),'ThunarDetailsView');
		assert.equal(viewTypeForDirectory(null,true,'void'),'ThunarIconView');
	}finally{hook.deregister()}
});

test('live window worker routes tagged scroll/pattern/navigation to the correct session and releases one shared pool',async()=>{
	const {registerHooks}=require('node:module');
	const hook=registerHooks({resolve(specifier,context,next){try{return next(specifier,context)}catch(e){if(specifier.startsWith('.')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);throw e}}});
	const tick=()=>new Promise(r=>setImmediate(r));
	const children={'/home/xfce':['Folder','Folder2','file2','file10'],'/home/xfce/Folder':['inner'],'/home/xfce/Folder2':[]};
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
	const messages=[],iconLookups=[],titles=[],newWindows=[];
	const services={
		env:{HOME:'/home/xfce'},
		fs:{async stat(path){if(!children[path]&&!entries.has(path))throw Object.assign(Error('missing'),{code:'ENOENT'});return {directory:!!children[path],size:42,mtime:1}},async readDir(path){if(!children[path])throw Error('not directory');return children[path]},async readFile(){throw Error('missing')},watch(){return()=>{}}},
		xfconf:{channel:()=>channel},
		display:{monitors:()=>[{id:'m',scale:2}],activeMonitor:()=>'m',subscribe:fn=>subscribe(displaySubscribers,fn)},
		icons:{lookup:async(name,size,scale,options)=>{iconLookups.push({name,size,scale,options});if(name==='go-previous'||name==='go-previous-symbolic')return {path:'/icons/back.png',url:'blob:back',size,scale,symbolic:true,surface:{scale,factor:1.5}};return undefined},subscribe:fn=>subscribe(iconSubscribers,fn)},
		launcher:{openUri:async()=>{}}
	};
	let worker;
	try{
		const {createThunarWindowWorker}=require('../thunar-window.ts');
		worker=await createThunarWindowWorker({id:'test-window',services,send:(type,payload)=>messages.push({type,payload})},async title=>{titles.push(title)},async (uri,state)=>{newWindows.push({uri,state})});
		const receive=async(type,payload)=>{await worker.receive({type,payload});await tick();await tick()};
		const lastTabs=()=>messages.filter(m=>m.type==='tabs').at(-1)?.payload;
		const state=id=>messages.filter(m=>m.type==='tab-state'&&m.payload.id===id).at(-1)?.payload.state;
		const route=(id,type,payload)=>receive('tab-event',{id,type,payload});
		await receive('window-init','/home/xfce');
		assert.equal(titles.at(-1),'xfce - Thunar');
		const a=lastTabs().activeId;assert.equal(lastTabs().pages.length,1);assert.equal(lastTabs().showTabs,false);
		const toolbar=messages.filter(m=>m.type==='window-settings').at(-1)?.payload;assert.equal(toolbar.icons.back,'blob:back');assert.deepEqual(toolbar.toolbarIconSurfaces.back,{scale:2,factor:1.5});assert.equal(toolbar.toolbarIconSymbolic.back,true);
		assert.ok(iconLookups.some(r=>r.name.startsWith('go-previous')&&r.options?.natural===true));assert.ok(iconLookups.some(r=>r.name==='window-close-symbolic'&&!r.options?.natural));
		assert.equal(listeners.size,1);
		await route(a,'select-by-pattern',{pattern:'file2'});assert.deepEqual(state(a).selected,['file:///home/xfce/file2']);
		assert.equal(state(a).cursorRequest.uri,'file:///home/xfce/file2');
		await route(a,'visible-range',{directory:'file:///home/xfce',firstUri:'file:///home/xfce/file2',viewType:'ThunarDetailsView'});
		await receive('new-tab');const b=lastTabs().activeId;assert.notEqual(a,b);assert.equal(lastTabs().showTabs,true);assert.deepEqual(state(b).selected,[]);
		assert.equal(listeners.size,1);
		await route(b,'scroll-to-file',{uri:'file:///home/xfce/file10',select:true,useAlign:true,rowAlign:0.5,colAlign:0});
		assert.deepEqual(state(b).selected,['file:///home/xfce/file10']);
		assert.equal(state(b).scrollRequest.uri,'file:///home/xfce/file10');
		assert.deepEqual(state(a).selected,['file:///home/xfce/file2']);
		await route(b,'activate','file:///home/xfce/Folder');assert.equal(state(b).directory,'file:///home/xfce/Folder');assert.equal(state(a).directory,'file:///home/xfce');assert.equal(titles.at(-1),'Folder - Thunar');
		await channel.setProperty('/misc-window-title-style','THUNAR_WINDOW_TITLE_STYLE_FULL_PATH_WITHOUT_THUNAR_SUFFIX');await tick();assert.equal(titles.at(-1),'/home/xfce/Folder');
		await receive('new-window');assert.equal(newWindows[0].uri,'file:///home/xfce/Folder');assert.equal(newWindows[0].state.history.back[0].uri,'file:///home/xfce');
		await receive('switch-tab',a);assert.equal(titles.at(-1),'/home/xfce');
		await receive('new-window');assert.equal(newWindows[1].uri,'file:///home/xfce');assert.equal(newWindows[1].state.firstVisible,'file:///home/xfce/file2');assert.equal(lastTabs().pages.length,2);
		// The target window has its own cache and selection, and receives the
		// source lists and scroll anchor without holding source file objects.
		const targetMessages=[];
		const target=await createThunarWindowWorker({id:'new-window',services,send:(type,payload)=>targetMessages.push({type,payload})});
		try{
			await target.receive({type:'window-init',payload:newWindows[1].uri});
			await target.receive({type:'inherit-new-window',payload:{directory:newWindows[1].uri,state:{...newWindows[1].state,history:{back:[],forward:[{uri:'file:///home/xfce/Folder',displayName:'Folder'}]}}}});
			await tick();await tick();
			const targetState=()=>targetMessages.filter(m=>m.type==='tab-state').at(-1)?.payload.state;
			assert.equal(targetState().canForward,true);
			assert.deepEqual(targetState().selected,[]);
			assert.equal(targetState().scrollRequest.uri,'file:///home/xfce/file2');
			assert.equal(targetState().scrollRequest.rowAlign,0.1);
			const targetId=targetMessages.filter(m=>m.type==='tabs').at(-1).payload.activeId;
			await target.receive({type:'tab-event',payload:{id:targetId,type:'forward'}});
			await tick();await tick();
			assert.equal(targetState().directory,'file:///home/xfce/Folder');
			assert.equal(state(a).directory,'file:///home/xfce');
		}finally{target.dispose()}
		await channel.setProperty('/misc-window-title-style','THUNAR_WINDOW_TITLE_STYLE_FOLDER_NAME_WITH_THUNAR_SUFFIX');await tick();assert.equal(titles.at(-1),'xfce - Thunar');assert.equal(lastTabs().activeId,a);assert.deepEqual(state(a).selected,['file:///home/xfce/file2']);
		await route(a,'activate','file:///home/xfce/Folder');await route(a,'back');
		assert.equal(state(a).scrollRequest.uri,'file:///home/xfce/file2');
		const request={requestId:1,tab:a,directory:'file:///home/xfce',type:'forward'};
		const menus=()=>messages.filter(m=>m.type==='history-menu');
		await receive('history-menu',{...request,tab:b});assert.equal(menus().length,0);
		await receive('history-menu',request);assert.equal(menus().length,1);
		const reply=menus()[0].payload;assert.equal(reply.requestId,1);assert.equal(reply.tab,a);assert.equal(reply.entries.length,1);assert.equal(reply.entries[0].uri,'file:///home/xfce/Folder');
		const id=reply.entries[0].id;
		await receive('history-activate',{request:{...request,requestId:2},id});assert.equal(state(a).directory,request.directory);
		await receive('history-activate',{request,id:id+100});assert.equal(state(a).directory,request.directory);
		await receive('switch-tab',b);await receive('history-activate',{request,id});assert.equal(state(a).directory,request.directory);await receive('switch-tab',a);
		await receive('history-activate',{request,id});assert.equal(state(a).directory,'file:///home/xfce/Folder');assert.equal(titles.at(-1),'Folder - Thunar');
		await receive('history-activate',{request,id});assert.equal(state(a).directory,'file:///home/xfce/Folder');assert.equal(titles.at(-1),'Folder - Thunar');
		await route(a,'back');assert.equal(state(a).directory,request.directory);
		await receive('reorder-tab',{id:b,position:0});assert.deepEqual(lastTabs().pages.map(p=>p.id),[b,a]);assert.equal(lastTabs().activeId,a);
		await receive('close-tab',b);assert.equal(lastTabs().pages.length,1);assert.equal(lastTabs().activeId,a);assert.equal(listeners.size,1);
		await route(b,'open','/home/xfce/Folder');assert.equal(lastTabs().pages.length,1);
		// Explicit folder actions do not duplicate the origin's history for new
		// windows, respect the tab switch setting, and require confirmation for
		// multiple windows (cancel/stale replies must never create a window).
		await route(a,'selection',['file:///home/xfce/file2','file:///home/xfce/Folder']);
		await receive('open-in-new-tabs');assert.equal(lastTabs().pages.length,1);
		await route(a,'selection',['file:///home/xfce/Folder','file:///home/xfce/Folder2']);
		await receive('open-in-new-windows');
		const dialog=()=>messages.filter(m=>m.type==='open-folders-dialog').at(-1).payload;
		assert.equal(dialog().count,2);
		const old=dialog().id;
		await receive('open-folders-response',{id:old,accepted:false});
		assert.equal(newWindows.length,2);
		await receive('open-in-new-windows');
		await receive('open-folders-response',{id:old,accepted:true});assert.equal(newWindows.length,2);
		await receive('open-folders-response',{id:dialog().id,accepted:true});
		assert.deepEqual(newWindows.slice(2).map(item=>[item.uri,item.state]),[['file:///home/xfce/Folder',undefined],['file:///home/xfce/Folder2',undefined]]);
		await channel.setProperty('/misc-switch-to-new-tab',false);
		await receive('open-in-new-tabs');assert.equal(lastTabs().activeId,a);assert.equal(lastTabs().pages.length,3);
		for(const page of lastTabs().pages.filter(page=>page.id!==a))await receive('close-tab',page.id);
		await channel.setProperty('/misc-switch-to-new-tab',true);
		await route(a,'selection',['file:///home/xfce/Folder']);
		await receive('open-in-new-tabs');assert.notEqual(lastTabs().activeId,a);
		assert.equal(state(lastTabs().activeId).directory,'file:///home/xfce/Folder');
		await receive('close-tab',lastTabs().activeId);
		await receive('open-in-new-windows');
		assert.equal(newWindows.at(-1).uri,'file:///home/xfce/Folder');assert.equal(newWindows.at(-1).state,undefined);

		await receive('close-tab',a);assert.equal(messages.some(m=>m.type==='close-window'),true);
		assert.equal(messages.some(m=>m.type==='error'),false);
	}finally{worker?.dispose();hook.deregister()}
	assert.equal(listeners.size,0);assert.equal(displaySubscribers.size,0);assert.equal(iconSubscribers.size,0);
});
