// The worker side of the application chooser dialog (thunar-chooser-model.ts
// and thunar-chooser-dialog.ts) over an in-memory guest file system and a
// fake association service: the model's categories, the header, the accept
// response with its GIO calls and error dialogs, Remove Launcher, Forget
// Association, Browse, and the window's dialog list.
// Run: node --test src/xfce/thunar/tests/chooser-dialog.test.mjs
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
const M=await import('../thunar-chooser-model.ts');
const D=await import('../thunar-chooser-dialog.ts');
const {gStrescape}=await import('../thunar-gobject-extensions.ts');

const enc=new TextEncoder();
const tick=(ms=0)=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(check,what)=>{for(let i=0;i<400;i++){if(check())return;await tick(2);}assert.fail('timed out waiting for '+what);};

function guestFs(){
	const entries=new Map();
	const add=(path,entry)=>entries.set(path,{mtime:1,...entry});
	for(const dir of ['/','/usr','/usr/bin','/usr/share','/usr/share/mime','/usr/share/mime/text','/home','/home/user'])add(dir,{dir:true});
	const file=(path,text,extra={})=>add(path,{data:enc.encode(text),...extra});
	file('/usr/share/mime/globs2','50:text/plain:*.txt\n');
	file('/usr/share/mime/generic-icons','text/plain:text-x-generic\n');
	file('/usr/share/mime/text/plain.xml','<?xml version="1.0"?>\n<mime-type type="text/plain">\n  <comment>plain text document</comment>\n</mime-type>\n');
	file('/usr/bin/mousepad','',{executable:true});
	file('/home/user/notes.txt','hello');
	file('/home/user/a <b>.txt','x');
	const enoent=path=>Object.assign(Error('ENOENT: '+path),{code:'ENOENT'});
	const info=path=>{const e=entries.get(path);if(!e)throw enoent(path);return {size:e.dir?4096:e.data.length,mtime:e.mtime,directory:!!e.dir,kind:e.dir?'directory':'regular',executable:!!e.executable};};
	return {
		entries,add,file,
		async stat(path){return info(path);},
		async readDir(path){const prefix=path==='/'?'/':path+'/';return [...entries.keys()].filter(p=>p!==path&&p.startsWith(prefix)&&!p.slice(prefix.length).includes('/')).map(p=>p.slice(prefix.length));},
		async readFile(path){const e=entries.get(path);if(!e||e.dir)throw enoent(path);return e.data;},
		watch(){return ()=>{};},
	};
}
const app=(id,name,extra={})=>({id,name,displayName:name,description:'',icon:id.replace('.desktop',''),executable:id.replace('.desktop',''),commandline:id.replace('.desktop','')+' %F',supportsFiles:true,supportsUris:false,shouldShow:true,thunarShouldShow:true,...extra});
// an association service; calls records what the dialog asked GIO to do
function service({defaultApp=null,recommended=[],all=[],full=true,launch=true}={}){
	const calls=[];
	const s={
		calls,
		async defaultForType(type){calls.push(['default',type]);return defaultApp;},
		async allForType(){return [...recommended];},
		async queryDefaultHandler(){return null;},
		async launchAppInfo(a,uris){calls.push(['launch',a.id||a.commandline,uris]);if(launch instanceof Error)throw launch;return launch;},
	};
	if(full)Object.assign(s,{
		async getAll(){return [...all];},
		async setAsDefaultForType(a,type){calls.push(['set-default',a.id||a.commandline,type]);},
		async setAsLastUsedForType(a,type){calls.push(['last-used',a.id||a.commandline,type]);},
		async removeSupportsType(a,type){calls.push(['remove-type',a.id,type]);},
		canRemoveSupportsType(){return true;},
		canDelete(a){return a.id.startsWith('userapp-');},
		async delete(a){calls.push(['delete',a.id]);return true;},
	});
	return s;
}
async function chooser(appInfo,{path='/home/user/notes.txt',open=true,preselect=false,answer=()=>-7}={}){
	const fs=guestFs();
	const files=new ThunarFileCache(fs);
	const icons={async lookup(name,size){return name==='missing'?undefined:{url:'icon:'+name+':'+size,path:'/'+name,size,scale:1,symbolic:false};},setTheme(){},subscribe(){return ()=>{};}};
	const env={HOME:'/home/user',XDG_DATA_DIRS:'/usr/share',PATH:'/usr/local/bin:/usr/bin'};
	const metadata=new ThunarFileMetadata(fs,icons,env);
	const sent=[],asked=[];
	let dialog;
	const services={files,metadata,icons,scale:()=>1,fs,env,appInfo};
	dialog=new D.ThunarChooserDialog(services,(type,payload)=>{
		sent.push([type,payload]);
		if(type==='ask'){asked.push(payload.spec);const response=answer(payload.spec);queueMicrotask(()=>void dialog.receive({type:'answer',request:payload.request,response}));}
	});
	const file=await files.getForUri(path);
	let changed=0;file.connect('changed',()=>changed++);
	await dialog.show(file,open,preselect,true);
	const state=()=>sent.find(([type])=>type==='open')?.[1];
	return {dialog,sent,asked,state,file,files,changed:()=>changed,fs};
}
const names=rows=>rows.map(row=>[row.name,row.children.map(child=>child.name)]);

test('the model: default, recommended and other applications as thunar_chooser_model_reload builds them',async()=>{
	const editor=app('mousepad.desktop','Mousepad'),vim=app('vim.desktop','Vim'),browser=app('web.desktop','Browser'),hidden=app('kde.desktop','KWrite',{thunarShouldShow:false});
	const zed=app('zed.desktop','zed'),second=app('second.desktop','Browser');
	const model=new M.ThunarChooserModel('text/plain',service({defaultApp:editor,recommended:[vim,editor,hidden],all:[editor,vim,browser,zed,second,hidden]}));
	await model.reload();
	// recommended sorted by name; other is get_all without the recommended,
	// prepended then sorted stably (two "Browser" rows keep the reversed order)
	assert.deepEqual(names(model.rows),[
		['Default Application',['Mousepad']],
		['Recommended Applications',['Mousepad','Vim']],
		['Other Applications',['Browser','Browser','zed']],
	]);
	assert.equal(model.rows[2].children[0].app,second);
	assert.deepEqual(model.rows.map(row=>[row.icon,row.weight]),[['org.xfce.settings.default-applications',700],['org.xfce.settings.default-applications',700],['gnome-applications',700]]);
	assert.deepEqual(model.rows[1].children.map(row=>[row.icon,row.weight,row.italic]),[['mousepad',400,false],['vim',400,false]]);
	// no default: no Default category; empty categories say so in italics
	const empty=new M.ThunarChooserModel('text/plain',service());
	await empty.reload();
	assert.deepEqual(names(empty.rows),[['Recommended Applications',['None available']],['Other Applications',['None available']]]);
	assert.deepEqual([empty.rows[0].children[0].italic,empty.rows[0].children[0].app],[true,null]);
	// no association service at all
	const none=new M.ThunarChooserModel('text/plain',undefined);
	await none.reload();
	assert.deepEqual(names(none.rows),[['Recommended Applications',['None available']],['Other Applications',['None available']]]);
	// a default application hidden by OnlyShowIn shows "None available"
	const hiddenDefault=new M.ThunarChooserModel('text/plain',service({defaultApp:hidden}));
	await hiddenDefault.reload();
	assert.deepEqual(names(hiddenDefault.rows)[0],['Default Application',['None available']]);
	// g_utf8_collate orders by code point after NFKC
	assert.ok(M.utf8Collate('Zeta','alpha')<0);
	assert.equal(M.utf8Collate('ﬁle','file'),0);
});

test('thunar_chooser_model_remove: remove_supports_type, then g_app_info_delete for a launcher; errors keep the row',async()=>{
	const custom=app('userapp-tool-ABC123.desktop','tool');
	const s=service({recommended:[custom]});
	const model=new M.ThunarChooserModel('text/plain',s);
	await model.reload();
	await model.remove([0,0],true);
	assert.deepEqual(s.calls.filter(c=>c[0]!=='default'),[['remove-type','userapp-tool-ABC123.desktop','text/plain'],['delete','userapp-tool-ABC123.desktop']]);
	// the category keeps no rows; "None available" is only added on reload
	assert.deepEqual(names(model.rows)[0],['Recommended Applications',[]]);
	// a service without remove_supports_type fails as GIO does
	const partial=new M.ThunarChooserModel('text/plain',service({recommended:[custom],full:false}));
	await partial.reload();
	await assert.rejects(partial.remove([0,0],false),{code:'NOT_SUPPORTED',message:'g_app_info_remove_supports_type not supported yet'});
	assert.deepEqual(names(partial.rows)[0],['Recommended Applications',['tool']]);
	// header and placeholder rows have no application: nothing to remove
	await model.remove([1,0],false);
});

test('g_app_info_create_from_commandline, g_path_get_basename and thunar_g_strescape',()=>{
	const custom=M.appInfoCreateFromCommandline('/opt/tool --flag',M.pathGetBasename('/opt/tool --flag'));
	assert.deepEqual({...custom},{id:'',name:'tool --flag',displayName:'tool --flag',description:'Custom definition for tool --flag',icon:'',executable:'/opt/tool',commandline:'/opt/tool --flag %f',supportsFiles:true,supportsUris:false,shouldShow:false,thunarShouldShow:true});
	assert.equal(M.pathGetBasename('/usr/bin/'),'bin');
	assert.equal(M.pathGetBasename('///'),'/');
	assert.equal(M.pathGetBasename(''),'.');
	// id-less applications only equal themselves
	assert.equal(M.chooserAppInfoEqual(custom,{...custom}),false);
	assert.equal(M.chooserAppInfoEqual(custom,custom),true);
	assert.equal(gStrescape('/opt/My Tools/run "x"\tb\\é'),'/opt/My\\ Tools/run\\ \\"x\\"\\tb\\\\\\303\\251');
});

test('show: title, accept label, default check button and the header as thunar_show_chooser_dialog leaves them',async()=>{
	const editor=app('mousepad.desktop','Mousepad');
	const c=await chooser(service({defaultApp:editor,recommended:[editor]}));
	const s=c.state();
	assert.deepEqual([s.title,s.open,s.modal,s.defaultActive],['Open With',true,true,false]);
	assert.equal(s.markup,'Open <i>notes.txt</i> and other files of type "plain text document" with:');
	assert.equal(s.iconUrl,'icon:text-plain:48');
	assert.equal(s.browseTooltip,'Browse the file system to select an application to open files of type "plain text document".');
	assert.equal(s.defaultTooltip,'Change the default application for files of type "plain text document" to the selected application.');
	assert.deepEqual(s.rows.map(row=>row.name),['Default Application','Recommended Applications','Other Applications']);
	assert.deepEqual(s.rows[0].children[0],{name:'Mousepad',iconUrl:'icon:mousepad:24',italic:false,weight:400,app:true,executable:'mousepad',canDelete:false,canRemove:true,children:[]});
	assert.deepEqual(s.rows[2].children[0],{name:'None available',iconUrl:'',italic:true,weight:400,app:false,executable:null,canDelete:false,canRemove:false,children:[]});
	// preselect_default_checkbox retitles the dialog and checks the button
	const p=await chooser(service(),{preselect:true,open:false});
	assert.deepEqual([p.state().title,p.state().open,p.state().defaultActive],['Set Default Application',false,true]);
	// names go into the markup unescaped, as upstream does
	const odd=await chooser(service(),{path:'/home/user/a <b>.txt'});
	assert.equal(odd.state().markup,'Open <i>a <b>.txt</i> and other files of type "plain text document" with:');
});

test('accept: a listed application becomes the default when there is none, is launched, and the file changes',async()=>{
	const editor=app('mousepad.desktop','Mousepad');
	const s=service({recommended:[editor],all:[editor]});
	const c=await chooser(s);
	await c.dialog.response({response:-3,path:[0,0],expanded:false,command:'mousepad',makeDefault:false});
	assert.deepEqual(s.calls.filter(call=>call[0]!=='default'),[['set-default','mousepad.desktop','text/plain'],['launch','mousepad.desktop',['file:///home/user/notes.txt']]]);
	assert.equal(c.changed(),1);
	assert.deepEqual(c.asked,[]);
	// with a default, the choice is only remembered as last used
	const d=service({defaultApp:editor,recommended:[editor],all:[editor]});
	const c2=await chooser(d,{open:false});
	await c2.dialog.response({response:-3,path:[1,0],expanded:false,command:'',makeDefault:false});
	assert.deepEqual(d.calls.filter(call=>call[0]!=='default'),[['last-used','mousepad.desktop','text/plain']]);
	// the check button forces set_as_default_for_type
	await c2.dialog.response({response:-3,path:[1,0],expanded:false,command:'',makeDefault:true});
	assert.deepEqual(d.calls.filter(call=>call[0]!=='default').at(-1),['set-default','mousepad.desktop','text/plain']);
	// a non-accept response, or no selection, does nothing
	const before=d.calls.length;
	await c2.dialog.response({response:-6,path:[1,0],expanded:false,command:'',makeDefault:true});
	await c2.dialog.response({response:-3,path:null,expanded:false,command:'',makeDefault:true});
	await c2.dialog.response({response:-3,path:[0],expanded:false,command:'',makeDefault:true});
	assert.deepEqual(d.calls.slice(before).filter(call=>call[0]!=='default'),[]);
});

test('accept: a custom command reuses a known application with the same name and command line',async()=>{
	const known=app('userapp-tool --x-ABC.desktop','tool --x',{commandline:'/opt/tool --x %f'});
	const s=service({all:[known]});
	const c=await chooser(s);
	await c.dialog.response({response:-3,path:null,expanded:true,command:'/opt/tool --x',makeDefault:false});
	assert.deepEqual(s.calls.filter(call=>call[0]!=='default'),[['set-default','userapp-tool --x-ABC.desktop','text/plain'],['launch','userapp-tool --x-ABC.desktop',['file:///home/user/notes.txt']]]);
	// a new command makes an id-less application from the command line
	const t=service();
	const c2=await chooser(t);
	await c2.dialog.response({response:-3,path:[0,0],expanded:true,command:'/opt/other',makeDefault:false});
	assert.deepEqual(t.calls.filter(call=>call[0]!=='default'),[['set-default','/opt/other %f','text/plain'],['launch','/opt/other %f',['file:///home/user/notes.txt']]]);
});

test('accept: the error dialogs of thunar_chooser_dialog_response',async()=>{
	// a service without set_as_default_for_type fails as GIO does; nothing launches
	const s=service({full:false});
	const c=await chooser(s);
	await c.dialog.response({response:-3,path:null,expanded:true,command:'tool',makeDefault:false});
	assert.deepEqual(c.asked,[{title:'Error',messageType:'error',text:'Failed to set default application for "notes.txt".',secondaryText:'Setting default applications not supported yet.',buttons:[['_Close',-7]],defaultResponse:-7}]);
	assert.deepEqual(s.calls.filter(call=>call[0]==='launch'),[]);
	assert.equal(c.changed(),0);
	// set_as_last_used_for_type failures are not shown and the launch goes on
	const editor=app('mousepad.desktop','Mousepad');
	const l=service({defaultApp:editor,full:false});
	const c2=await chooser(l);
	await c2.dialog.response({response:-3,path:[0,0],expanded:false,command:'',makeDefault:false});
	assert.deepEqual(c2.asked,[]);
	assert.deepEqual(l.calls.filter(call=>call[0]==='launch'),[['launch','mousepad.desktop',['file:///home/user/notes.txt']]]);
	// a launch failure names the application
	const f=service({defaultApp:editor,launch:Object.assign(Error('Failed to execute child process \u201cmousepad\u201d (No such file or directory)'),{})});
	const c3=await chooser(f);
	await c3.dialog.response({response:-3,path:[0,0],expanded:false,command:'',makeDefault:false});
	assert.deepEqual(c3.asked.map(spec=>[spec.text,spec.secondaryText]),[['Failed to execute application "Mousepad".','Failed to execute child process \u201cmousepad\u201d (No such file or directory).']]);
});

test('Remove Launcher and Forget Association ask first, then update the model and the view',async()=>{
	const launcher=app('userapp-tool-ABC.desktop','tool'),editor=app('mousepad.desktop','Mousepad');
	const s=service({recommended:[launcher,editor]});
	const c=await chooser(s,{answer:spec=>spec.title==='Remove application launcher'?-8:-6});
	// Remove Launcher is only sensitive for userapp launchers
	assert.deepEqual(c.state().rows[0].children.map(row=>[row.name,row.canDelete,row.canRemove]),[['Mousepad',false,true],['tool',true,true]]);
	await c.dialog.receive({type:'remove',path:[0,1]});
	assert.deepEqual(c.asked[0],{title:'Remove application launcher',messageType:'question',text:'Are you sure that you want to remove "tool"?',
		secondaryText:'This will remove the application launcher that appears in the file context menu, but will not uninstall the application itself.\n\nYou can only remove application launchers that were created using the custom command box in the "Open With" dialog of the file manager.',
		buttons:[['_Cancel',-6],['_Remove',-8]],defaultResponse:-8});
	assert.deepEqual(s.calls.filter(call=>call[0]==='remove-type'||call[0]==='delete'),[['remove-type','userapp-tool-ABC.desktop','text/plain'],['delete','userapp-tool-ABC.desktop']]);
	assert.deepEqual(c.sent.filter(([type])=>type==='remove').map(([,p])=>p),[{path:[0,1]}]);
	assert.equal(c.changed(),1);
	// Remove Launcher on an application that cannot be deleted does nothing
	await c.dialog.receive({type:'remove',path:[0,0]});
	assert.equal(c.asked.length,1);
	// Forget Association: cancelled, then confirmed (remove_supports_type twice, as upstream)
	await c.dialog.receive({type:'forget',path:[0,0]});
	assert.deepEqual([c.asked[1].title,c.asked[1].text,c.asked[1].buttons],['Forget application launcher','Are you sure that you want to forget "Mousepad"?',[['_Cancel',-6],['_Forget',-8]]]);
	assert.equal(c.sent.filter(([type])=>type==='remove').length,1);
	const f=await chooser(service({recommended:[editor]}),{answer:()=>-8});
	await f.dialog.receive({type:'forget',path:[0,0]});
	assert.deepEqual(f.sent.filter(([type])=>type==='remove').map(([,p])=>p),[{path:[0,0]}]);
	// a failing removal shows "Failed to forget"
	const failing=service({recommended:[editor]});
	failing.removeSupportsType=async()=>{throw Object.assign(Error('Permission denied'),{});};
	const g=await chooser(failing,{answer:spec=>spec.messageType==='question'?-8:-7});
	await g.dialog.receive({type:'forget',path:[0,0]});
	assert.deepEqual(g.asked.map(spec=>[spec.text,spec.secondaryText??null]),[['Are you sure that you want to forget "Mousepad"?','This will dissociate the application launcher for this file type, but will not uninstall or remove the application launcher itself.'],['Failed to forget "Mousepad".','Permission denied.']]);
	assert.equal(g.sent.filter(([type])=>type==='remove').length,0);
});

test('Browse: the first argument looked up in PATH, BINDIR otherwise; the chosen file is escaped into the entry',async()=>{
	const c=await chooser(service());
	await c.dialog.receive({type:'browse',command:'mousepad --new'});
	await c.dialog.receive({type:'browse',command:'missing-tool'});
	await c.dialog.receive({type:'browse',command:'/opt/x y'});
	await c.dialog.receive({type:'browse',command:''});
	assert.deepEqual(c.sent.filter(([type])=>type==='browse').map(([,p])=>p),[
		{folder:'/usr/bin',filename:'/usr/bin/mousepad'},{folder:'/usr/bin',filename:null},{folder:'/usr/bin',filename:'/opt/x'},{folder:'/usr/bin',filename:null},
	]);
	await c.dialog.receive({type:'list',path:'/usr/bin',generation:3});
	assert.deepEqual(c.sent.filter(([type])=>type==='directory').map(([,p])=>p),[{path:'/usr/bin',generation:3,entries:[{name:'mousepad',path:'/usr/bin/mousepad',directory:false,size:0,mtime:1,executable:true}]}]);
	await c.dialog.receive({type:'browse-chosen',filename:'/opt/My App/run'});
	assert.deepEqual(c.sent.filter(([type])=>type==='entry').map(([,p])=>p),[{text:'/opt/My\\ App/run'}]);
	assert.equal(await D.findProgramInPath(c.fs,{},'mousepad'),'/usr/bin/mousepad');
	assert.equal(await D.findProgramInPath(c.fs,{PATH:'/usr/local/bin'},'mousepad'),null);
});

test('the window list: shown once, closed by the view, destroyed with the file, run for the properties dialog',async()=>{
	const fs=guestFs();
	const files=new ThunarFileCache(fs);
	const icons={async lookup(name,size){return {url:'icon:'+name+':'+size,path:'/'+name,size,scale:1,symbolic:false};},setTheme(){},subscribe(){return ()=>{};}};
	const env={HOME:'/home/user',XDG_DATA_DIRS:'/usr/share'};
	const metadata=new ThunarFileMetadata(fs,icons,env);
	const sent=[];
	const list=new D.ThunarChooserDialogs({files,metadata,icons,scale:()=>1,fs,env,appInfo:service({recommended:[app('mousepad.desktop','Mousepad')]})},(type,payload)=>sent.push([type,payload]));
	const file=await files.getForUri('/home/user/notes.txt');
	const id=await list.open(file,true,false,false);
	assert.deepEqual(sent.map(([type,p])=>[type,p.id]),[['chooser-open',id]]);
	assert.equal(sent[0][1].modal,false);
	// an accept response destroys the dialog once it is handled
	await list.receive({type:'chooser-event',payload:{id,type:'response',response:-3,path:[0,0],expanded:false,command:'',makeDefault:false}});
	await until(()=>sent.some(([type])=>type==='chooser-destroy'),'the destroy');
	// a later event for that dialog is ignored
	assert.equal(await list.receive({type:'chooser-event',payload:{id,type:'browse',command:''}}),true);
	assert.equal(sent.filter(([type])=>type==='chooser-browse').length,0);
	// the properties dialog's run resolves with the response the view closed it with
	const running=list.run(file);
	await until(()=>sent.filter(([type])=>type==='chooser-open').length===2,'the second dialog');
	const second=sent.filter(([type])=>type==='chooser-open')[1][1];
	assert.deepEqual([second.open,second.modal,second.title],[false,true,'Open With']);
	await list.receive({type:'chooser-event',payload:{id:second.id,type:'closed',response:-6}});
	assert.equal(await running,-6);
	// a deleted file destroys the dialog
	const third=await list.open(file,true,false,true);
	file.signalDestroy();
	assert.deepEqual(sent.at(-1),['chooser-destroy',{id:third}]);
	assert.equal(await list.receive({type:'other'}),false);
	list.dispose();
});

test('the window worker: Open With entries, the D-Bus request and a double click without a handler open the chooser',async()=>{
	const {createThunarWindowWorker}=await import('../thunar-window.ts');
	const tick=()=>new Promise(r=>setImmediate(r));
	const children={'/home/xfce':['file2','notes.txt']};
	const entries=new Set(Object.entries(children).flatMap(([dir,names])=>names.map(name=>dir+'/'+name)));
	const values=new Map([['/last-view','ThunarDetailsView']]);
	const channel={
		async hasProperty(key){return values.has(key)},getCached(key){return values.get(key)},
		async getProperty(key){return values.get(key)},async prefetch(){},
		async setProperty(key,value){values.set(key,value)},connect(){return 1},disconnect(){},
	};
	const editor=app('mousepad.desktop','Mousepad');
	const appInfo=service({all:[editor]});
	// notes.txt has no handler, file2 has Mousepad
	appInfo.defaultForType=async()=>null;
	appInfo.allForType=async()=>[editor];
	appInfo.queryDefaultHandler=async uri=>uri.endsWith('file2')?editor:null;
	const messages=[];
	const services={
		env:{HOME:'/home/xfce'},
		fs:{async stat(path){if(!children[path]&&!entries.has(path))throw Object.assign(Error('missing'),{code:'ENOENT'});return {directory:!!children[path],size:42,mtime:1}},async readDir(path){if(!children[path])throw Error('not directory');return children[path]},async readFile(){throw Error('missing')},watch(){return()=>{}}},
		xfconf:{channel:()=>channel},
		display:{monitors:()=>[{id:'m',scale:1}],activeMonitor:()=>'m',subscribe:()=>()=>{}},
		icons:{lookup:async()=>undefined,subscribe:()=>()=>{}},
		launcher:{openUri:async()=>{}},
		appInfo,
	};
	const worker=await createThunarWindowWorker({id:'test-window',services,send:(type,payload)=>messages.push({type,payload})});
	try{
		const receive=async(type,payload)=>{await worker.receive({type,payload});await tick();await tick()};
		const opened=()=>messages.filter(m=>m.type==='chooser-open').map(m=>m.payload);
		await receive('window-init','/home/xfce');
		const tab=messages.filter(m=>m.type==='tabs').at(-1).payload.activeId;
		await receive('tab-event',{id:tab,type:'select-by-pattern',payload:{pattern:'notes.txt'}});
		// one selected file: the submenu gets the two chooser entries
		await receive('request-open-with',7);
		assert.deepEqual(messages.filter(m=>m.type==='open-with-applications').at(-1).payload,{id:7,apps:[{id:'mousepad.desktop',label:'Mousepad'}],single:true});
		await receive('open-with-other');
		await receive('set-default-app');
		assert.deepEqual(opened().map(s=>[s.title,s.open,s.modal,s.defaultActive]),[['Open With',true,true,false],['Set Default Application',true,true,true]]);
		// the D-Bus request: not modal, answered once the dialog is shown
		await receive('app-chooser-dialog',{token:5,uri:'file:///home/xfce/file2',open:false,preselect:false,modal:false});
		assert.deepEqual([opened().at(-1).modal,opened().at(-1).open],[false,false]);
		assert.deepEqual(messages.filter(m=>m.type==='app-request-done').map(m=>m.payload),[{token:5}]);
		// activating a file without a default handler shows the chooser with
		// the default check button set (thunar_action_manager_open_files)
		await receive('tab-event',{id:tab,type:'activate',payload:'file:///home/xfce/notes.txt'});
		await until(()=>opened().length===4,'the activated chooser');
		assert.deepEqual([opened()[3].title,opened()[3].defaultActive],['Set Default Application',true]);
		assert.deepEqual(appInfo.calls.filter(c=>c[0]==='launch'),[]);
		// with a handler it launches
		await receive('tab-event',{id:tab,type:'activate',payload:'file:///home/xfce/file2'});
		await until(()=>appInfo.calls.some(c=>c[0]==='launch'),'the launch');
		assert.equal(opened().length,4);
		// the view's events reach the dialog: a cancel closes it
		const id=opened()[0].id;
		await receive('chooser-event',{id,type:'closed',response:-6});
		await receive('chooser-event',{id,type:'browse',command:''});
		assert.equal(messages.filter(m=>m.type==='chooser-browse').length,0);
	}finally{worker.dispose()}
});

test('Other Applications falls back to garcon.listApplications() when appInfo lacks getAll',async()=>{
	const garcon={
		async listApplications(){
			return [
				{id:'org.xfce.mousepad.desktop',path:'/usr/share/applications/org.xfce.mousepad.desktop',name:'Mousepad',icon:'org.xfce.mousepad',exec:'mousepad %F',categories:['Utility'],keywords:[]},
				{id:'xfce4-about.desktop',path:'/usr/share/applications/xfce4-about.desktop',name:'About Xfce',icon:'org.xfce.about',exec:'xfce4-about',categories:['System'],keywords:[]},
				{id:'hidden.desktop',path:'/usr/share/applications/hidden.desktop',name:'Hidden App',icon:'hidden',exec:'hidden',categories:[],keywords:[],hidden:true},
				{id:'nodisplay.desktop',path:'/usr/share/applications/nodisplay.desktop',name:'NoDisplay App',icon:'nd',exec:'nd',categories:[],keywords:[],noDisplay:true},
				{id:'kde-only.desktop',path:'/usr/share/applications/kde-only.desktop',name:'KDE Only',icon:'kde',exec:'kde',categories:[],keywords:[],onlyShowIn:['KDE']},
				{id:'no-xfce.desktop',path:'/usr/share/applications/no-xfce.desktop',name:'Not XFCE',icon:'noxfce',exec:'noxfce',categories:[],keywords:[],notShowIn:['XFCE']},
				{id:'terminal.desktop',path:'/usr/share/applications/terminal.desktop',name:'Terminal',icon:'utilities-terminal',exec:'xfce4-terminal',categories:['System'],keywords:[]},
			];
		},
	};
	const editor=app('org.xfce.mousepad.desktop','Mousepad');
	const partial=service({recommended:[editor],full:false});
	const model=new M.ThunarChooserModel('text/plain',partial,garcon,{XDG_CURRENT_DESKTOP:'XFCE'});
	await model.reload();
	assert.deepEqual(names(model.rows),[
		['Recommended Applications',['Mousepad']],
		['Other Applications',['About Xfce','Terminal']],
	]);
	assert.deepEqual(model.rows[1].children.map(r=>r.icon),['org.xfce.about','utilities-terminal']);
	// also works when appInfo service is completely absent
	const noService=new M.ThunarChooserModel('application/x-sharedlib',undefined,garcon,{XDG_CURRENT_DESKTOP:'XFCE'});
	await noService.reload();
	assert.deepEqual(names(noService.rows),[
		['Recommended Applications',['None available']],
		['Other Applications',['About Xfce','Mousepad','Terminal']],
	]);
});

test('the window worker updates the window icon to match the current directory',async()=>{
	const {createThunarWindowWorker}=await import('../thunar-window.ts');
	const tick=()=>new Promise(r=>setImmediate(r));
	const children={'/home/xfce':['plugins'],'/home/xfce/plugins':[]};
	const values=new Map([['/last-view','ThunarDetailsView']]);
	const channel={
		async hasProperty(key){return values.has(key)},getCached(key){return values.get(key)},
		async getProperty(key){return values.get(key)},async prefetch(){},
		async setProperty(key,value){values.set(key,value)},connect(){return 1},disconnect(){},
	};
	const windowIcons=[],messages=[];
	const services={
		env:{HOME:'/home/xfce'},
		fs:{async stat(path){if(!children[path])throw Object.assign(Error('missing'),{code:'ENOENT'});return {directory:true,size:4096,mtime:1}},async readDir(path){if(!children[path])throw Error('not directory');return children[path]},async readFile(){throw Error('missing')},watch(){return()=>{}}},
		xfconf:{channel:()=>channel},
		display:{monitors:()=>[{id:'m',scale:1}],activeMonitor:()=>'m',subscribe:()=>()=>{}},
		icons:{lookup:async(name,size)=>({url:'icon:'+name+':'+size,path:'/'+name,size,scale:1,symbolic:false}),subscribe:()=>()=>{}},
		launcher:{openUri:async()=>{}},
	};
	const worker=await createThunarWindowWorker({id:'test-icon-window',services,send:(type,payload)=>messages.push({type,payload})},undefined,undefined,async icon=>{windowIcons.push(icon)});
	try{
		await worker.receive({type:'window-init',payload:'/home/xfce'});
		await until(()=>windowIcons.includes('icon:user-home:16'),'home folder window icon');
		const tab=messages.filter(m=>m.type==='tabs').at(-1).payload.activeId;
		await worker.receive({type:'tab-event',payload:{id:tab,type:'open',payload:'file:///home/xfce/plugins'}});
		await tick();
		await until(()=>windowIcons.includes('icon:folder:16'),'subfolder window icon');
		assert.deepEqual(windowIcons,['icon:user-home:16','icon:folder:16']);
	}finally{worker.dispose()}
});
