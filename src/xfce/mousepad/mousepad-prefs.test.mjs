// Mousepad 0.7.0 e9b6bebf: the preferences dialog's setting logic
// (mousepad-prefs-dialog.c), the application setting actions
// (mousepad-application.c), --preferences and the window bar settings.
// Run: node --test src/xfce/mousepad/mousepad-prefs.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';
import {GDBusDaemon} from '../../../wasm/xfce/dbus-wasm/gdbus-daemon.mjs';
import {DBusWasmRouter} from '../../../wasm/xfce/dbus-wasm/dbus-wasm-host.mjs';
import {DBusClient} from '../../../wasm/xfce/dbus-wasm/dbus-js-client.mjs';
import {readBody} from '../../../wasm/xfce/dbus-wasm/dbus-wire.mjs';

// vgtk sources use extensionless imports and parameter properties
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
	if(!url.endsWith('.ts')||!url.includes('/src/'))return next(url,context);
	return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText};
}});
const ms=await import('./mousepad-settings.ts');
const ui=await import('./mousepad-prefs-dialog-ui.ts');
const {MousepadPrefsDialog}=await import('./mousepad-prefs-dialog.ts');
const {MousepadApplication,mousepadApplicationAddSettingActions,mousepadApplicationAddPluginActions}=await import('./mousepad-application.ts');
const {GSimpleActionGroup}=await import('../../vgtk/platform/gaction.ts');
const {MOUSEPAD_N_ENCODINGS,mousepad_encoding_get_charset,mousepad_encoding_find}=await import('./mousepad-encoding.ts');
const {runMousepad}=await import('./mousepad.worker.ts');
const {NativeBus}=await import('../../vgtk/platform/bus.ts');
const S=ms.MOUSEPAD_SETTING;

const tick=(ms=10)=>new Promise(r=>setTimeout(r,ms));
async function until(predicate,label){
	for(let i=0;i<500;i++){if(predicate())return;await tick(10);}
	throw Error('timed out waiting for '+label);
}
function memoryFs(files=new Map()){
	const dirs=new Set(['/','/home','/home/user']);
	const bytes=path=>{const v=files.get(path);return v instanceof Uint8Array?v:new TextEncoder().encode(v);};
	return {files,fs:{
		async readDir(path){const prefix=path.replace(/\/$/,'')+'/';const names=[...files.keys()].filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length).split('/')[0]);if(!names.length)throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return [...new Set(names)];},
		async readFile(path){if(!files.has(path))throw Object.assign(Error('No such file or directory: '+path),{code:'ENOENT'});return bytes(path);},
		async writeFileAtomic(path,data){files.set(path,new TextDecoder().decode(data));},
		async writeFile(path,data){files.set(path,new TextDecoder().decode(data));},
		async stat(path){
			if(files.has(path))return {size:bytes(path).length,mtime:0,directory:false,mode:0o100644,uid:1000,gid:1000,kind:'regular'};
			if(dirs.has(path))return {size:0,mtime:0,directory:true,mode:0o40755,uid:1000,gid:1000,kind:'directory'};
			throw Object.assign(Error('ENOENT: no such file or directory, stat '+path),{code:'ENOENT'});
		},
		async mkdir(path){let at='';for(const part of path.split('/').filter(Boolean)){at+='/'+part;dirs.add(at);}},
		watch(){return()=>{};},
	}};
}
const encodings=Array.from({length:MOUSEPAD_N_ENCODINGS-1},(_,i)=>mousepad_encoding_get_charset(i+1));

test('prefs dialog: bindings, combo handlers and the recent history question follow mousepad_prefs_dialog_init',async()=>{
	const {fs}=memoryFs();
	const warnings=[];
	await ms.mousepadSettingsInit({fs,configDir:'/c',warn:m=>warnings.push(m)});
	try{
		let clear=false;const asked=[];
		const dialog=new MousepadPrefsDialog({clearRecent:async()=>{asked.push(true);return clear;}},[['classic','Classic'],['kate','Kate']],encodings);
		const changes=[];dialog.watch((object,property,value)=>changes.push([object,property,value]));
		const spin=id=>dialog.spin(id).getValue(),combo=id=>dialog.combo(id).getActive();
		// initial values come from the settings, over the .ui values
		assert.equal(spin(ui.WID_TAB_WIDTH_SPIN),8);
		assert.equal(spin(ui.WID_RIGHT_MARGIN_SPIN),80);
		assert.equal(spin(ui.WID_RECENT_SPIN),10);
		assert.equal(spin(ui.WID_SEARCH_SPIN),20);
		assert.equal(dialog.font.getProperty('font'),'Monospace 10');
		assert.equal(combo(ui.WID_SCHEME_COMBO),0);
		assert.equal(combo(ui.WID_TAB_MODE_COMBO),0);
		assert.equal(combo(ui.WID_ENCODING_COMBO),mousepad_encoding_find('UTF-8')-1);
		assert.equal(dialog.combo(ui.WID_OPENING_MODE_COMBO).getActiveId(),'tab');
		assert.equal(dialog.combo(ui.WID_SMART_HOME_END_COMBO).getActiveId(),'disabled');
		assert.equal(dialog.combo(ui.WID_TOOLBAR_ICON_SIZE_COMBO).getActiveId(),'small-toolbar');
		assert.equal(dialog.combo(ui.WID_SESSION_COMBO).getActiveId(),'after-a-crash');
		assert.deepEqual(dialog.schemes(),[['classic','Classic'],['kate','Kate']]);
		// G_SETTINGS_BIND_DEFAULT spins, both ways
		dialog.setFromView(ui.WID_TAB_WIDTH_SPIN,'value',4);
		assert.equal(ms.mousepadSettingGetUint(S.TAB_WIDTH),4);
		ms.mousepadSettingSetUint(S.TAB_WIDTH,2);
		assert.equal(spin(ui.WID_TAB_WIDTH_SPIN),2);
		// the adjustment clamps before the binding sees the value
		dialog.setFromView(ui.WID_TAB_WIDTH_SPIN,'value',99);
		assert.equal(ms.mousepadSettingGetUint(S.TAB_WIDTH),32);
		// right margin: the adjustment allows 0-9999, the key 1-1000
		dialog.setFromView(ui.WID_RIGHT_MARGIN_SPIN,'value',1001);
		assert.equal(spin(ui.WID_RIGHT_MARGIN_SPIN),1001);
		assert.equal(ms.mousepadSettingGetUint(S.RIGHT_MARGIN_POSITION),80);
		assert.ok(warnings.some(m=>m.includes("out of schema-specified range for key 'right-margin-position'")));
		// tab mode combo: 0 is tabs, 1 is spaces
		dialog.setFromView(ui.WID_TAB_MODE_COMBO,'active',1);
		assert.equal(ms.mousepadSettingGetBoolean(S.INSERT_SPACES),true);
		ms.mousepadSettingSetBoolean(S.INSERT_SPACES,false);
		assert.equal(combo(ui.WID_TAB_MODE_COMBO),0);
		// color schemes: "None", then the manager's schemes
		ms.mousepadSettingSetString(S.COLOR_SCHEME,'kate');
		assert.equal(combo(ui.WID_SCHEME_COMBO),2);
		dialog.setFromView(ui.WID_SCHEME_COMBO,'active',1);
		assert.equal(ms.mousepadSettingGetString(S.COLOR_SCHEME),'classic');
		ms.mousepadSettingSetString(S.COLOR_SCHEME,'no-such-scheme');
		assert.equal(combo(ui.WID_SCHEME_COMBO),1);
		// encodings: row n is encoding n + 1
		const latin9=mousepad_encoding_find('ISO-8859-15');
		dialog.setFromView(ui.WID_ENCODING_COMBO,'active',latin9-1);
		assert.equal(ms.mousepadSettingGetString(S.DEFAULT_ENCODING),'ISO-8859-15');
		ms.mousepadSettingSetString(S.DEFAULT_ENCODING,'bogus');
		assert.equal(combo(ui.WID_ENCODING_COMBO),-1);
		// "active-id" bindings of the enum keys
		dialog.setFromView(ui.WID_OPENING_MODE_COMBO,'active',2);
		assert.equal(ms.mousepadSettingGetEnum(S.OPENING_MODE),2);
		ms.mousepadSettingSetString(S.TOOLBAR_STYLE,'both');
		assert.equal(dialog.combo(ui.WID_TOOLBAR_STYLE_COMBO).getActiveId(),'both');
		// the font button
		dialog.setFromView(ui.WID_FONT_BUTTON,'font','Sans 12');
		assert.equal(ms.mousepadSettingGetString(S.FONT),'Sans 12');
		// the recent spin is bound GET only and writes through its handler
		dialog.setFromView(ui.WID_RECENT_SPIN,'value',5);
		assert.equal(ms.mousepadSettingGetUint(S.RECENT_MENU_ITEMS),5);
		assert.equal(asked.length,0);
		// 0 asks first: a refusal resets the setting, which the binding shows
		dialog.setFromView(ui.WID_RECENT_SPIN,'value',0);
		await until(()=>spin(ui.WID_RECENT_SPIN)===10,'recent reset');
		assert.equal(asked.length,1);
		assert.equal(ms.mousepadSettingGetUint(S.RECENT_MENU_ITEMS),10);
		clear=true;
		dialog.setFromView(ui.WID_RECENT_SPIN,'value',0);
		await until(()=>ms.mousepadSettingGetUint(S.RECENT_MENU_ITEMS)===0,'recent cleared');
		assert.equal(asked.length,2);
		// every crossing property change was reported
		assert.ok(changes.some(([o,p,v])=>o===ui.WID_TAB_WIDTH_SPIN&&p==='value'&&v===2));
		assert.ok(changes.some(([o,p,v])=>o===ui.WID_SCHEME_COMBO&&p==='active'&&v===2));
		assert.ok(changes.some(([o,p,v])=>o===ui.WID_FONT_BUTTON&&p==='font'&&v==='Sans 12'));
		// a finalized dialog no longer follows the settings
		dialog.dispose();
		ms.mousepadSettingSetUint(S.TAB_WIDTH,6);
		assert.equal(spin(ui.WID_TAB_WIDTH_SPIN),32);
	}finally{await ms.mousepadSettingsFinalize();}
});

test('setting actions: toggles, the color scheme radio, whitespace flags and the plugin action',async()=>{
	const {fs}=memoryFs();
	await ms.mousepadSettingsInit({fs,configDir:'/c'});
	try{
		const app=new MousepadApplication(),actions=new GSimpleActionGroup();
		ms.mousepadSettingSetBoolean(S.MENUBAR_VISIBLE,false);
		const plugins=mousepadApplicationAddPluginActions(app,actions);
		const settings=mousepadApplicationAddSettingActions(app,actions);
		const state=name=>actions.lookupAction(name).state.value;
		// every check button of the dialog names one
		for(const name of ui.PREFS_CHECK_ACTIONS)assert.equal(actions.hasAction(name),true,name);
		assert.equal(state(S.REMEMBER_SIZE),true);
		assert.equal(state(S.SHOW_LINE_NUMBERS),false);
		await actions.activateAction(S.SHOW_LINE_NUMBERS,null);
		assert.equal(ms.mousepadSettingGetBoolean(S.SHOW_LINE_NUMBERS),true);
		assert.equal(state(S.SHOW_LINE_NUMBERS),true);
		ms.mousepadSettingSetBoolean(S.SHOW_LINE_NUMBERS,false);
		assert.equal(state(S.SHOW_LINE_NUMBERS),false);
		await actions.activateAction(S.COLOR_SCHEME,{signature:'s',value:'kate'});
		assert.equal(ms.mousepadSettingGetString(S.COLOR_SCHEME),'kate');
		assert.equal(state(S.COLOR_SCHEME),'kate');
		ms.mousepadSettingSetBoolean(S.SHOW_WHITESPACE_INSIDE,false);
		assert.equal(app.spaceLocationFlags,5);
		await actions.activateAction('mousepad-plugin-shortcuts',null);
		assert.deepEqual(ms.mousepadSettingGetStrv(S.ENABLED_PLUGINS),['mousepad-plugin-shortcuts']);
		assert.equal(state('mousepad-plugin-shortcuts'),true);
		ms.mousepadSettingSetStrv(S.ENABLED_PLUGINS,[]);
		assert.equal(state('mousepad-plugin-shortcuts'),false);
		settings();plugins();
		ms.mousepadSettingSetBoolean(S.SHOW_LINE_NUMBERS,true);
		assert.equal(state(S.SHOW_LINE_NUMBERS),false);
	}finally{await ms.mousepadSettingsFinalize();}
});

function harness(){
	const router=new DBusWasmRouter(),daemon=new GDBusDaemon();
	router.registerBus('session',port=>daemon.accept(port));
	const peers=[];
	const {files,fs}=memoryFs(new Map([['/home/user/a.txt','alpha\n']]));
	let nextPid=100;
	const launch=(argv)=>{
		const pid=nextPid++,controller=new AbortController(),out={stdout:'',stderr:''},mine=[];
		const view={
			async openWindow(options,receive,onClose){
				const w={pid,options,title:options.title,sent:[],receive,onClose,closed:false};
				mine.push(w);
				return {id:'cli:'+pid+':'+mine.length,send:(type,payload)=>{if(!w.closed)w.sent.push([type,structuredClone(payload)]);},setTitle:async t=>{w.title=t;},close:async()=>{w.closed=true;}};
			},
		};
		const process={async connectBus(){const peer=await DBusClient.connect(router);peers.push(peer);const bus=new NativeBus(peer,readBody);await bus.initialize();return Object.assign(bus,{dispose:()=>peer.close()});}};
		const io={pid,argv,cwd:'/home/user',env:{HOME:'/home/user',LANG:'C.UTF-8'},signal:controller.signal,
			stdout:async b=>{out.stdout+=new TextDecoder().decode(b);},stderr:async b=>{out.stderr+=new TextDecoder().decode(b);}};
		const done=runMousepad(io,{fs,env:io.env},view,process);
		return {pid,done,out,windows:mine,kill:()=>controller.abort(Error('SIGTERM'))};
	};
	return {launch,files,close:()=>{for(const peer of peers)try{peer.close();}catch{}}};
}
const sent=(w,type)=>w.sent.filter(([t])=>t===type).map(([,p])=>p);
const last=(w,type)=>sent(w,type).at(-1);

test('mousepad --preferences shows the dialog alone and holds the application until it closes',async()=>{
	const h=harness();
	try{
	const p=h.launch(['mousepad','--preferences']);
	await until(()=>p.windows[0]&&last(p.windows[0],'prefs-open'),'prefs dialog');
	const surface=p.windows[0];
	// no Mousepad window: a dock surface whose only mapped toplevel is the dialog
	assert.equal(p.windows.length,1);
	assert.equal(surface.options.kind,'dock');
	assert.equal(surface.options.title,'Mousepad Preferences');
	assert.equal(surface.options.iconName,'preferences-desktop');
	const snapshot=last(surface,'prefs-open');
	assert.equal(snapshot.page,0);
	assert.equal(snapshot.properties[ui.WID_TAB_WIDTH_SPIN].value,8);
	assert.equal(snapshot.properties[ui.WID_FONT_BUTTON].font,'Monospace 10');
	assert.equal(snapshot.actions['preferences.view.show-line-numbers'],false);
	assert.equal(snapshot.actions['preferences.window.remember-size'],true);
	assert.deepEqual(snapshot.plugins.map(p=>p.name),['mousepad-plugin-shortcuts']);
	assert.equal(snapshot.encodings.length,MOUSEPAD_N_ENCODINGS-1);
	assert.equal(sent(surface,'prefs-present').length,1);
	// a check button activates its app action and gets the new state back
	await surface.receive({type:'prefs-activate',payload:{name:'preferences.view.show-line-numbers'}});
	assert.deepEqual(last(surface,'prefs-action'),{name:'preferences.view.show-line-numbers',state:true});
	// a spin edit writes the setting; the echo keeps the widget in step
	await surface.receive({type:'prefs-property',payload:{object:ui.WID_TAB_WIDTH_SPIN,property:'value',value:4}});
	assert.deepEqual(last(surface,'prefs-property'),{object:ui.WID_TAB_WIDTH_SPIN,property:'value',value:4});
	// an unknown action name is not activated
	await surface.receive({type:'prefs-activate',payload:{name:'quit'}});
	// the recent spin's question goes to the view
	await surface.receive({type:'prefs-property',payload:{object:ui.WID_RECENT_SPIN,property:'value',value:0}});
	await until(()=>last(surface,'prefs-clear-recent'),'clear recent question');
	await surface.receive({type:'prefs-clear-recent-answer',payload:{request:last(surface,'prefs-clear-recent').request,clear:true}});
	await until(()=>last(surface,'prefs-property')?.object===ui.WID_RECENT_SPIN,'recent echo');
	// still held after the command line returned
	await tick(30);
	assert.equal(surface.closed,false);
	// the dialog closes: the hold goes and so does the process
	await surface.receive({type:'prefs-response',payload:{response:-4}});
	assert.deepEqual(await p.done,{code:0});
	assert.equal(surface.closed,true);
	const conf=h.files.get('/home/user/.config/Mousepad/settings.conf');
	assert.match(conf,/show-line-numbers=true/);
	assert.match(conf,/tab-width=4\n/);
	assert.match(conf,/recent-menu-items=0\n/);
	}finally{h.close();}
});

test('Edit > Preferences is one dialog per application, transient for the active window; a held dialog outlives it',async()=>{
	const h=harness();
	try{
		const p=h.launch(['mousepad','a.txt']);
		await until(()=>p.windows[0]&&last(p.windows[0],'state')?.documents.length,'window');
		const w=p.windows[0];
		// the bars of a new window follow the settings
		assert.deepEqual(last(w,'window-settings'),{menubarVisible:true,toolbarVisible:false,statusbarVisible:false,showLineNumbers:false,defaultEncoding:'UTF-8'});
		await w.receive({type:'gaction',payload:{group:'win',name:'preferences.window.statusbar-visible'}});
		assert.equal(last(w,'window-settings').statusbarVisible,true);
		await w.receive({type:'gaction',payload:{group:'win',name:'preferences.window.menubar-visible'}});
		assert.equal(last(w,'window-settings').menubarVisible,false);
		await w.receive({type:'gaction',payload:{group:'app',name:'preferences.view.show-line-numbers'}});
		assert.equal(last(w,'window-settings').showLineNumbers,true);
		// Edit > Preferences: the dialog maps in this window's view
		await w.receive({type:'gaction',payload:{group:'app',name:'preferences'}});
		assert.equal(sent(w,'prefs-open').length,1);
		assert.equal(last(w,'prefs-open').actions['preferences.view.show-line-numbers'],true);
		await w.receive({type:'prefs-page',payload:{page:3}});
		// again: the same dialog is presented, not a second one
		await w.receive({type:'gaction',payload:{group:'app',name:'preferences'}});
		assert.equal(sent(w,'prefs-open').length,1);
		assert.equal(sent(w,'prefs-present').length,2);
		// a remote --preferences presents it and holds the primary
		const remote=h.launch(['mousepad','--preferences']);
		assert.deepEqual(await remote.done,{code:0});
		assert.equal(remote.windows.length,0);
		assert.equal(sent(w,'prefs-open').length,1);
		assert.equal(sent(w,'prefs-present').length,3);
		// the parent window closes: the held dialog goes on without a parent,
		// on the page it showed
		await w.onClose();
		assert.equal(w.closed,true);
		await until(()=>p.windows.some(x=>x.options.kind==='dock'&&last(x,'prefs-open')),'parentless dialog');
		const dock=p.windows.find(x=>x.options.kind==='dock');
		assert.equal(last(dock,'prefs-open').page,3);
		// closing it releases the hold
		await dock.receive({type:'prefs-response',payload:{response:-4}});
		assert.deepEqual(await p.done,{code:0});
		assert.equal(dock.closed,true);
		assert.match(h.files.get('/home/user/.config/Mousepad/settings.conf'),/statusbar-visible=true/);
	}finally{h.close();}
});

test('without --preferences the dialog goes with the last window, as shutdown destroys it',async()=>{
	const h=harness();
	try{
		const p=h.launch(['mousepad','a.txt']);
		await until(()=>p.windows[0]&&last(p.windows[0],'state')?.documents.length,'window');
		const w=p.windows[0];
		await w.receive({type:'gaction',payload:{group:'app',name:'preferences'}});
		assert.equal(sent(w,'prefs-open').length,1);
		await w.onClose();
		assert.deepEqual(await p.done,{code:0});
		assert.equal(p.windows.length,1);
		// a closed dialog's late reply is ignored
		await w.receive({type:'prefs-response',payload:{response:-4}});
	}finally{h.close();}
});
