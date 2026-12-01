// thunar-preferences-dialog.ts: the binding transforms against upstream's
// enum classes, the widget tree of thunar_preferences_dialog_init in the
// wasm runtime (no GVfs) and with GVfs, and the controller's messages.
// Run: node --test src/xfce/thunar/tests/preferences-dialog.test.cjs
const { registerHooks } = require('node:module');
const { test } = require('node:test');
const assert = require('node:assert/strict');
registerHooks({resolve(specifier,context,next){
	try{return next(specifier,context)}
	catch(e){if(specifier.startsWith('.')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);throw e;}
}});
const {ThunarPreferences}=require('../thunar-preferences.ts');
const D=require('../thunar-preferences-dialog.ts');

function fixture(initial={}){
	const store=new Map(Object.entries(initial)),calls=[],handlers=new Map();
	let next=1;
	const emit=(path,value)=>{for(const fn of handlers.values())fn(channel,path,value)};
	const channel={
		async getProperty(p){return store.get(p)},getCached(p){return store.get(p)},
		async setProperty(p,v,s){calls.push(['set',p,v,s]);store.set(p,v);emit(p,v)},
		async resetProperty(p){store.delete(p);emit(p,undefined)},
		async hasProperty(p){return store.has(p)},async prefetch(){},
		connect(_name,fn){handlers.set(next,fn);return next++},disconnect(id){handlers.delete(id)}
	};
	return {channel,store,calls,remote(p,v){store.set(p,v);emit(p,v)}};
}
async function prefsWith(initial){
	const f=fixture({'/last-view':'ThunarIconView',...initial});
	const p=new ThunarPreferences(f.channel,{trash:false,metadata:false});
	await p.init();
	return {f,p};
}
function controller(p,extra={}){
	const sent=[],spawned=[],opened=[];
	const files=new Map(extra.files??[]);
	const c=new D.ThunarPreferencesDialogs({
		preferences:p,send:(type,payload)=>sent.push([type,payload]),
		launcher:{async spawn(argv,o){spawned.push([argv,o]);if(extra.spawnError)throw Error(extra.spawnError);return 7},async openUri(uri){opened.push(uri)}},
		fs:{async readFile(path){if(!files.has(path))throw Error('ENOENT');return new TextEncoder().encode(files.get(path))},async writeFileAtomic(path,data){files.set(path,new TextDecoder().decode(data))},async mkdir(){},
			async stat(path){if(extra.executables?.includes(path))return {directory:false,executable:true};throw Error('ENOENT')}},
		env:{HOME:'/home/user',PATH:'/usr/bin:/bin',LANG:'C.UTF-8',...extra.env},
		accelMap:extra.accelMap??new Map(),now:()=>Date.UTC(2026,0,15,12,0,0),
		...(extra.supportedSchemes?{supportedSchemes:extra.supportedSchemes}:{}),
		appDone:token=>sent.push(['app-request-done',{token}]),
	});
	return {c,sent,spawned,opened,files};
}
const walk=(spec,fn)=>{const visit=w=>{fn(w);if(w.type==='box')w.children.forEach(c=>visit(c.child));if(w.type==='grid')w.cells.forEach(c=>visit(c.child));if(w.type==='infobar')visit(w.child)};for(const page of spec.pages)for(const frame of page.frames)visit(frame.child)};
const find=(spec,pred)=>{let found;walk(spec,w=>{if(!found&&pred(w))found=w});return found};

test('enum transforms follow the GEnumClass order, aliases and fallbacks',()=>{
	// transform_string_to_enum: an unknown name reads as the last entry
	assert.equal(D.enumFromString('THUNAR_TYPE_DATE_STYLE','THUNAR_DATE_STYLE_ISO'),3);
	assert.equal(D.enumFromString('THUNAR_TYPE_DATE_STYLE','bogus'),3);
	assert.equal(D.enumFromString('THUNAR_TYPE_ICON_SIZE','bogus'),48);
	assert.equal(D.enumFromString('THUNAR_TYPE_PARALLEL_COPY_MODE','bogus'),0);
	assert.equal(D.enumFromString('THUNAR_TYPE_RECURSIVE_SEARCH','THUNAR_RECURSIVE_SEARCH_LOCAL'),1);
	// enum to string takes the first entry of a value
	assert.equal(D.enumToString('THUNAR_TYPE_DATE_STYLE',3),'THUNAR_DATE_STYLE_YYYYMMDD');
	assert.equal(D.enumToString('THUNAR_TYPE_ICON_SIZE',48),'THUNAR_ICON_SIZE_48');
	assert.equal(D.enumToString('THUNAR_TYPE_THUMBNAIL_MODE',9),'9');
	// the parallel copy combo lists the class order: ALWAYS is row 0, NEVER row 4
	assert.equal(D.transformEnumValueToIndex('THUNAR_TYPE_PARALLEL_COPY_MODE',4),0);
	assert.equal(D.transformEnumValueToIndex('THUNAR_TYPE_PARALLEL_COPY_MODE',0),4);
	assert.equal(D.transformIndexToEnumValue('THUNAR_TYPE_PARALLEL_COPY_MODE',0),4);
	assert.equal(D.transformIconSizeToIndex(48),3);
	assert.equal(D.transformIndexToIconSize(11),1024);
	assert.equal(D.transformViewStringToIndex('void'),3);
	assert.equal(D.transformViewStringToIndex('ThunarCompactView'),2);
	assert.equal(D.transformViewIndexToString(3),'void');
	// "%ld" on wasm32 prints the low 32 bits
	assert.equal(D.transformUint64ToString(1073741824n),'1073741824');
	assert.equal(D.transformUint64ToString(10737418240n),'-2147483648');
	assert.equal(D.transformStringToUint64('10737418240'),10737418240n);
	assert.equal(D.transformStringToUint64(' 12abc'),12n);
	assert.equal(D.transformStringToUint64('x'),0n);
	assert.equal(D.transformStringToUint64('-1'),18446744073709551615n);
	assert.equal(D.transformStringToUint64('99999999999999999999999'),18446744073709551615n);
});

test('the widget tree in the wasm runtime: no Context Menu frame, the gvfs warning, five tabs',async()=>{
	const {p}=await prefsWith({});
	const {c}=controller(p);
	const spec=D.preferencesDialogSpec(c.environment(true));
	assert.equal(spec.title,'Thunar Preferences');
	assert.equal(spec.iconName,'org.xfce.thunar');
	assert.equal(spec.resizable,false);
	assert.deepEqual(spec.buttons,[['_Close','window-close-symbolic',-7],['_Help','help-browser',-11]]);
	assert.deepEqual(spec.pages.map(page=>page.label),['Display','Side Pane','Behavior','Advanced','Shortcuts']);
	assert.deepEqual(spec.pages.map(page=>page.frames.map(frame=>frame.label)),[
		['Window Settings','View Settings','Thumbnails','Icon View','Date'],
		['Shortcuts Pane','Tree Pane','Icon Style','Image Preview'],
		['Mouse Interactions','Tabs and Windows'],
		['File Transfer','Search','Folder Permissions','Security','Volume Management','Missing dependencies'],
		[undefined],
	]);
	assert.equal(find(spec,w=>w.bind?.property==='misc-show-delete-action'),undefined);
	const remember=find(spec,w=>w.bind?.property==='misc-directory-specific-settings');
	assert.equal(remember.sensitive,false);
	assert.equal(remember.tooltip,'gvfs metadata support is required');
	// the View Settings rows continue from the Window Settings counter
	const view=spec.pages[0].frames[1].child.cells.map(c=>[c.left,c.top]);
	assert.deepEqual(view,[[0,1],[1,1],[0,2],[0,3]]);
	const dates=find(spec,w=>w.id==='date-style').items.map(([,t])=>t);
	assert.deepEqual(dates.slice(0,2),['Today','Today at '+new Date(Date.UTC(2026,0,15,12)).toTimeString().slice(0,8)]);
	assert.deepEqual(dates.slice(6),['Custom','Today / Custom']);
	assert.equal(dates.length,8);
	const editor=spec.pages[4].frames[0];
	assert.equal(editor.shadow,'in');assert.equal(editor.expand,true);
	assert.deepEqual(editor.child.sections.map(s=>s.name),['Window','View','List View','Launcher','Status Bar']);
	assert.equal(editor.child.accels['<Actions>/ThunarWindow/new-tab'],'<Primary>t');
	// with every GVfs backend: the Context Menu frame, no warning
	const full=D.preferencesDialogSpec({...c.environment(false),trash:true,computer:true,sftp:true,metadata:true});
	assert.deepEqual(full.pages[2].frames.map(f=>f.label),['Mouse Interactions','Tabs and Windows','Context Menu']);
	assert.equal(full.pages[3].frames.length,5);
	assert.equal(find(full,w=>w.bind?.property==='misc-directory-specific-settings').sensitive,undefined);
	assert.equal(D.preferencesDialogSpec({...c.environment(false),shortcuts:null}).pages[4].frames[0].child.label,'The Shortcuts Editor requires a Thunar window to be present.');
});

test('open: values of every binding, the metadata reset, live updates and writes',async()=>{
	const {f,p}=await prefsWith({'/misc-directory-specific-settings':true,'/misc-parallel-copy-mode':'THUNAR_PARALLEL_COPY_MODE_NEVER','/misc-thumbnail-max-file-size':10737418240n,'/shortcuts-icon-size':'THUNAR_ICON_SIZE_SMALLER','/misc-date-style':'THUNAR_DATE_STYLE_ISO'});
	const {c,sent}=controller(p);
	assert.equal(await c.receive({type:'request-preferences'}),true);
	// gtk_toggle_button_set_active (FALSE) went through the binding
	assert.deepEqual(f.calls.find(call=>call[1]==='/misc-directory-specific-settings'),['set','/misc-directory-specific-settings',false,'b']);
	const [type,{id,spec,values}]=sent.find(([t])=>t==='preferences-dialog');
	assert.equal(type,'preferences-dialog');
	assert.equal(spec.centerOnParent,true);
	assert.equal(values['misc-directory-specific-settings'],false);
	assert.equal(values['misc-parallel-copy-mode'],4);
	assert.equal(values['misc-thumbnail-max-file-size'],'-2147483648');
	assert.equal(values['shortcuts-icon-size'],1);
	assert.equal(values['misc-date-style'],3);
	assert.equal(values['default-view'],3);
	assert.equal(values['misc-single-click'],false);
	assert.equal(values['misc-single-click-timeout'],500);
	assert.equal(values['misc-image-preview-mode'],1);
	assert.equal(values['misc-recursive-search'],0);
	assert.equal(values['misc-exec-shell-scripts-by-default'],0);
	assert.equal(values['shortcuts-disk-space-usage-warning-percent'],90);
	assert.equal(values['misc-date-custom-style'],'%Y-%m-%d %H:%M:%S');
	assert.equal(Object.keys(values).length,34);

	// the widget to preference half
	const set=async(name,value)=>{sent.length=0;await c.receive({type:'preferences-set',payload:{id,name,value}});};
	await set('misc-parallel-copy-mode',0);
	assert.equal(p.getProperty('misc-parallel-copy-mode'),'THUNAR_PARALLEL_COPY_MODE_ALWAYS');
	assert.deepEqual(sent,[['preferences-values',{id,values:{'misc-parallel-copy-mode':0}}]]);
	await set('default-view',1);assert.equal(p.getProperty('default-view'),'ThunarDetailsView');
	await set('default-view',3);assert.equal(p.getProperty('default-view'),'void');
	await set('shortcuts-icon-size',5);assert.equal(p.getProperty('shortcuts-icon-size'),'THUNAR_ICON_SIZE_96');
	await set('misc-date-style',7);assert.equal(p.getProperty('misc-date-style'),'THUNAR_DATE_STYLE_CUSTOM_SIMPLE');
	await set('misc-thumbnail-max-file-size','1048576');assert.equal(p.getProperty('misc-thumbnail-max-file-size'),1048576n);
	await set('misc-single-click-timeout',1234.7);assert.equal(p.getProperty('misc-single-click-timeout'),1234);
	await set('misc-image-preview-mode',0);assert.equal(p.getProperty('misc-image-preview-mode'),'THUNAR_IMAGE_PREVIEW_MODE_STANDALONE');
	await set('misc-transfer-verify-file',1);assert.equal(p.getProperty('misc-transfer-verify-file'),'THUNAR_VERIFY_FILE_MODE_REMOTE');
	await set('misc-recursive-permissions',2);assert.equal(p.getProperty('misc-recursive-permissions'),'THUNAR_RECURSIVE_PERMISSIONS_NEVER');
	await set('misc-date-custom-style','%d');assert.equal(p.getProperty('misc-date-custom-style'),'%d');
	await set('misc-single-click',true);assert.equal(p.getProperty('misc-single-click'),true);
	// a property the dialog does not bind is not written
	await set('last-view','ThunarDetailsView');assert.equal(p.getProperty('last-view'),'ThunarIconView');
	await set('misc-file-drag-mode','x');assert.equal(p.getProperty('misc-file-drag-mode'),'THUNAR_FILE_DRAG_MODE_MENU_ALWAYS');

	// another window or xfconf-query changes a preference
	sent.length=0;f.remote('/misc-text-beside-icons',true);
	assert.deepEqual(sent,[['preferences-values',{id,values:{'misc-text-beside-icons':true}}]]);
	// closing drops the bindings
	await c.receive({type:'preferences-closed',payload:{id}});
	sent.length=0;f.remote('/misc-text-beside-icons',false);
	assert.deepEqual(sent,[]);
	c.dispose();
});

test('D-Bus request: no parent, answered after the dialog is sent; each call makes a dialog',async()=>{
	const {p}=await prefsWith({});
	const {c,sent}=controller(p);
	await c.receive({type:'app-preferences-dialog',payload:{token:5}});
	await c.receive({type:'app-preferences-dialog',payload:{token:6}});
	assert.deepEqual(sent.map(([t,d])=>t==='preferences-dialog'?[t,d.id,d.spec.centerOnParent]:[t,d.token]),[['preferences-dialog',1,false],['app-request-done',5],['preferences-dialog',2,false],['app-request-done',6]]);
	c.dispose();
});

test('Configure: thunar-volman is not in PATH, so the error dialog names g_spawn_async\'s error',async()=>{
	const {p}=await prefsWith({});
	const missing=controller(p);
	await missing.c.receive({type:'request-preferences'});
	await missing.c.receive({type:'preferences-configure',payload:{id:1}});
	assert.deepEqual(missing.spawned,[]);
	assert.deepEqual(missing.sent.at(-1),['preferences-error',{id:1,primary:'Failed to display the volume management settings.',secondary:'Failed to execute child process \u201cthunar-volman\u201d (No such file or directory).'}]);
	const present=controller(p,{executables:['/usr/bin/thunar-volman']});
	await present.c.receive({type:'request-preferences'});
	await present.c.receive({type:'preferences-configure',payload:{id:1}});
	assert.deepEqual(present.spawned,[[['thunar-volman','--configure'],undefined]]);
	assert.equal(present.sent.at(-1)[0],'preferences-dialog');
	missing.c.dispose();present.c.dispose();
});

test('Help asks to read the manual online, then runs xfce-open; links open their URI; shortcut edits stay in the process map',async()=>{
	const {p}=await prefsWith({});
	const accelMap=new Map();
	const {c,sent,spawned,opened,files}=controller(p,{executables:['/usr/bin/xfce-open'],accelMap});
	await c.receive({type:'request-preferences'});
	const help=c.receive({type:'preferences-help',payload:{id:1}});
	for(let i=0;i<50&&!sent.some(([t])=>t==='preferences-message');i++)await new Promise(r=>setTimeout(r,1));
	const [,question]=sent.find(([t])=>t==='preferences-message');
	assert.equal(question.spec.title,'Read the manual');
	assert.equal(question.spec.primary,'Do you want to read the manual online?');
	await c.receive({type:'preferences-message-toggled',payload:{qid:question.qid,active:true}});
	await c.receive({type:'preferences-message-response',payload:{qid:question.qid,response:-8}});
	await help;
	assert.deepEqual(spawned[0][0],['/usr/bin/xfce-open','--launch','WebBrowser','https://docs.xfce.org/help.php?version=4.21&locale=C&component=thunar&page=preferences']);
	assert.match(files.get('/home/user/.config/xfce4/help.rc'),/auto-online=true/);
	await c.receive({type:'preferences-open-uri',payload:{uri:'https://wiki.gnome.org/Projects/gvfs'}});
	assert.deepEqual(opened,['https://wiki.gnome.org/Projects/gvfs']);
	await c.receive({type:'preferences-accel-changed',payload:{path:'<Actions>/ThunarWindow/new-tab',accel:'<Primary>y'}});
	assert.equal(c.environment(true).shortcuts.accels['<Actions>/ThunarWindow/new-tab'],'<Primary>y');
	assert.equal(await c.receive({type:'something-else'}),false);
	c.dispose();
});
