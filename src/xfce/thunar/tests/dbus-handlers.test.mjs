// Every method of org.xfce.FileManager, org.xfce.Trash, org.xfce.Thunar and
// org.freedesktop.FileManager1 (thunar-dbus-service.ts) called over the JS
// session bus on a Thunar --daemon primary: argument validation, the GError
// names and messages, and the handlers that open windows or launch for real.
// Run: node --test src/xfce/thunar/tests/dbus-handlers.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';
import {GDBusDaemon} from '../../../../wasm/xfce/dbus-wasm/gdbus-daemon.mjs';
import {DBusWasmRouter} from '../../../../wasm/xfce/dbus-wasm/dbus-wasm-host.mjs';
import {DBusClient} from '../../../../wasm/xfce/dbus-wasm/dbus-js-client.mjs';
import {readBody} from '../../../../wasm/xfce/dbus-wasm/dbus-wire.mjs';

// sources use bundler-style extensionless imports and, in places, parameter
// properties that Node's strip-only loader rejects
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
const {NativeBus}=await import('../../../vgtk/platform/bus.ts');
const {runThunar}=await import('../thunar-application-host.ts');

const tick=(ms=10)=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(check,what)=>{for(let i=0;i<300;i++){if(check())return;await tick(5);}assert.fail('timed out waiting for '+what);};
const decoder=new TextDecoder();

function session(services=[],onActivate=null){
	const router=new DBusWasmRouter(),daemon=new GDBusDaemon({services,onActivate:onActivate&&(request=>onActivate(request))});
	router.registerBus('session',peer=>daemon.accept(peer));
	const peers=[];
	return {
		router,
		process(){return {async connectBus(){const peer=await DBusClient.connect(router);peers.push(peer);const bus=new NativeBus(peer,readBody);await bus.initialize();return bus;}};},
		async client(){const peer=await DBusClient.connect(router);peers.push(peer);return peer;},
		close(){for(const peer of peers)try{peer.close();}catch{}},
	};
}
// guest fs: directories and regular files by path
function guestFs(entries={}){
	const paths=new Map([['/',{directory:true}],['/home',{directory:true}],['/home/user',{directory:true}],['/tmp',{directory:true}],['/tmp/file',{directory:false}],
		...Object.entries(entries)]);
	const enoent=path=>Object.assign(Error('ENOENT: '+path),{code:'ENOENT'});
	return {
		paths,
		async stat(path){const entry=paths.get(path);if(!entry)throw enoent(path);return {size:0,mtime:1,kind:entry.directory?'directory':'regular',...entry};},
		async readDir(path){const prefix=path==='/'?'/':path+'/';return [...paths.keys()].filter(p=>p!==path&&p.startsWith(prefix)&&!p.slice(prefix.length).includes('/')).map(p=>p.slice(prefix.length));},
		async readFile(path){const entry=paths.get(path);if(!entry||entry.text===undefined)throw enoent(path);return new TextEncoder().encode(entry.text);},
		watch(){return ()=>{};},
	};
}
// the view host: one record per WM toplevel; a mapped view sends window-init
function viewHost(){
	const windows=[];
	let next=1;
	return {
		windows,
		host:{
			async open(){throw Error('Thunar maps toplevels with openWindow');},
			send(){},async close(){},
			async openWindow(options,receive,onClose){
				const window={id:'cli:'+next++,options,sent:[],titles:[],closed:false,receive,
					send(type,payload){window.sent.push([type,payload]);
						// the view closes an application dialog (thunar_dialogs_show_error) at once
						if(type==='app-message-dialog')queueMicrotask(()=>void receive({type:'app-message-dialog-response',payload:{id:payload.id,response:-7}}));},
					async setTitle(title){window.titles.push(title);},
					async close(){window.closed=true;},
					userClose(){return onClose();},
				};
				windows.push(window);
				queueMicrotask(()=>void receive({type:'window-init'}));
				return window;
			},
		},
	};
}
// the window worker: records what the application tells it
function workers(){
	const list=[];
	return {
		list,
		async create(context,setTitle){
			const worker={context,received:[],disposed:false,tab:0,
				async receive(message){
					worker.received.push(message);
					if(message.type==='window-init'){worker.tab++;context.send('tabs',{pages:[{id:worker.tab}],activeId:worker.tab});await setTitle?.('Thunar window');}
					if(message.type==='new-tab'){worker.tab++;context.send('tabs',{pages:[],activeId:worker.tab});}
					// the window shows the properties dialog and answers at once
					// every application dialog the window runs answers at once
					if(message.type.startsWith('app-')&&typeof message.payload?.token==='number')context.send('app-request-done',{token:message.payload.token});
				},
				dispose(){worker.disposed=true;},
			};
			list.push(worker);
			return worker;
		},
	};
}
function services(fs,launched=[]){
	return {
		fs,env:{HOME:'/home/user',LANG:'C.UTF-8'},
		xfconf:{channel(){return null;}},
		icons:{async lookup(){return undefined;},setTheme(){},subscribe(){return ()=>{};}},
		launcher:{
			async spawn(argv,options){launched.push(['spawn',argv,options?.cwd??null]);return 42;},
			async openUri(uri){launched.push(['open',uri]);},
			async launch(){},async spawnCapture(){throw Error('unused');},
		},
	};
}
function invocation(argv,{cwd='/home/user',pid=100}={}){
	const out={stdout:'',stderr:''},controller=new AbortController();
	return {
		out,controller,
		io:{pid,argv,cwd,env:{HOME:'/home/user'},signal:controller.signal,stdin:(async function*(){})(),
			async stdout(bytes){out.stdout+=decoder.decode(bytes);},async stderr(bytes){out.stderr+=decoder.decode(bytes);},
			isatty(){return false;},terminalSize(){return undefined;},onSignal(){return ()=>{};}},
	};
}
function thunar(s,argv,{fs=guestFs(),view=viewHost(),worker=workers(),launched=[],cwd,display=true}={}){
	const call=invocation(argv,{cwd});
	const done=runThunar(call.io,services(fs,launched),display?view.host:undefined,s.process(),{createWorker:worker.create});
	return {...call,done,view,worker,launched,fs};
}


const fileError=code=>'org.gtk.GDBus.UnmappedGError.Quark._g_2dfile_2derror_2dquark.Code'+code;
const ioError=code=>'org.gtk.GDBus.UnmappedGError.Quark._g_2dio_2derror_2dquark.Code'+code;
const INVAL=fileError(17),DISPLAY=fileError(24),NOT_FOUND=ioError(1),NOT_SUPPORTED=ioError(15);
const notPorted=what=>({name:NOT_SUPPORTED,message:what+' is not ported to vibeOS'});
const badDisplay={name:DISPLAY,message:'Failed to open display "nowhere"'};
const missingFile=path=>({name:NOT_FOUND,message:'Error when getting information for file \u201c'+path+'\u201d: No such file or directory'});

async function daemon(){
	const s=session();
	const fs=guestFs({
		'/home/user/notes.txt':{directory:false,mimeType:'text/plain'},
		'/usr/bin/tool':{directory:false,executable:true,mimeType:'application/x-executable'},
		'/home/user/app.desktop':{directory:false,executable:true,text:'[Desktop Entry]\nType=Application\nName=App\nIcon=app-icon\nExec=app --name %c %F\n'},
		'/home/user/link.desktop':{directory:false,executable:true,text:'[Desktop Entry]\nType=Link\nURL=https://xfce.org/\n'},
		'/home/user/plain.desktop':{directory:false,text:'[Desktop Entry]\nType=Application\nExec=app\n'},
		'/home/user/noexec.desktop':{directory:false,executable:true,text:'[Desktop Entry]\nType=Application\n'},
		'/home/user/dir.desktop':{directory:false,executable:true,text:'[Desktop Entry]\nType=Directory\n'},
	});
	const run=thunar(s,['Thunar','--daemon'],{fs,cwd:'/home/user'});
	const client=await s.client();
	for(let i=0;i<200;i++){if((await client.busCall('NameHasOwner','s',['org.freedesktop.FileManager1']))[0])break;await tick(5);}
	const call=(iface,member,signature,values,path=iface==='org.freedesktop.FileManager1'?'/org/freedesktop/FileManager1':'/org/xfce/FileManager',destination=iface==='org.freedesktop.FileManager1'?'org.freedesktop.FileManager1':'org.xfce.FileManager')=>
		client.call({destination,path,interface:iface,member,signature,values});
	const fm=(member,signature,...values)=>call('org.xfce.FileManager',member,signature,values);
	const trash=(member,signature,...values)=>call('org.xfce.Trash',member,signature,values);
	const fdo=(member,...values)=>call('org.freedesktop.FileManager1',member,'ass',values);
	const opened=()=>run.worker.list.map(w=>w.received[0]?.payload);
	return {s,run,client,call,fm,trash,fdo,opened,async stop(){await call('org.xfce.Thunar','Terminate','',[]);assert.deepEqual(await run.done,{code:0});s.close();}};
}

test('org.xfce.FileManager window, launch and execute handlers', async()=>{
	const d=await daemon();
	try{
		const {fm,run}=d;
		// a parse error leaves DisplayFolder unhandled for the generated skeleton
		await assert.rejects(fm('DisplayFolder','sss','file:///none','',''),{name:'org.freedesktop.DBus.Error.UnknownMethod',message:'Method DisplayFolder is not implemented on interface org.xfce.FileManager'});
		await assert.rejects(fm('DisplayFolder','sss','file:///tmp','nowhere',''),{name:'org.freedesktop.DBus.Error.UnknownMethod'});
		await fm('DisplayFolder','sss','file:///tmp','Broadway','id_TIME5');
		// the short notation of a display name also matches
		await fm('DisplayFolder','sss','/home','Broad','');
		await until(()=>run.worker.list.length===2&&run.worker.list[1].received.length,'two windows');
		assert.deepEqual(d.opened(),['file:///tmp','file:///home']);

		for(const name of ['','a/b'])await assert.rejects(fm('DisplayFolderAndSelect','ssss','file:///tmp',name,'',''),{name:INVAL,message:'Invalid filename "'+name+'"'});
		await assert.rejects(fm('DisplayFolderAndSelect','ssss','file:///none','x','',''),missingFile('/none'));
		await fm('DisplayFolderAndSelect','ssss','file:///tmp','file','','');
		await until(()=>run.worker.list[2]?.received.length>=2,'the selection');
		assert.deepEqual(run.worker.list[2].received[1].payload.payload,{uri:'file:///tmp/file',select:true,useAlign:true,rowAlign:0.1,colAlign:0.1});

		// Launch: folders open a window, files go to their default handler,
		// executables run in their own directory
		await assert.rejects(fm('Launch','sss','/home/user/none','',''),missingFile('/home/user/none'));
		await assert.rejects(fm('Launch','sss','/home/user','nowhere',''),badDisplay);
		await fm('Launch','sss','notes.txt','','');
		await fm('Launch','sss','file:///usr/bin/tool','','');
		await fm('Launch','sss','/home/user','','');
		assert.deepEqual(run.launched,[['open','file:///home/user/notes.txt'],['spawn',['/usr/bin/tool'],'/usr/bin']]);
		await until(()=>run.worker.list.length===4,'the launched folder');

		// Execute resolves relative files in the working directory
		run.launched.length=0;
		await fm('Execute','ssasss','/tmp','/usr/bin/tool',['file','/home/user/notes.txt'],'','');
		await fm('Execute','ssasss','','/home/user/app.desktop',['file:///tmp/file'],'','');
		await fm('Execute','ssasss','/home/user','/home/user/link.desktop',[],'','');
		assert.deepEqual(run.launched,[
			['spawn',['/usr/bin/tool','/tmp/file','/home/user/notes.txt'],'/tmp'],
			['spawn',['app','--name','App','/tmp/file'],'/home/user'],
			['spawn',['xfce-open','https://xfce.org/'],'/home/user'],
		]);
		await assert.rejects(fm('Execute','ssasss','','/home/user/noexec.desktop',[],'',''),{name:INVAL,message:'No Exec field specified'});
		await assert.rejects(fm('Execute','ssasss','','/home/user/dir.desktop',[],'',''),{name:INVAL,message:'Invalid desktop file'});
		await assert.rejects(fm('Execute','ssasss','','/home/user/plain.desktop',[],'',''),notPorted('The untrusted application launcher dialog (thunar_dialogs_show_insecure_program)'));
		await assert.rejects(fm('Execute','ssasss','','/none',[],'',''),missingFile('/none'));

		// LaunchFiles validates, then processes the names asynchronously
		await assert.rejects(fm('LaunchFiles','sasss','tmp',['file'],'',''),{name:INVAL,message:'The working directory must be an absolute path'});
		await assert.rejects(fm('LaunchFiles','sasss','/tmp',[],'',''),{name:INVAL,message:'At least one filename must be specified'});
		await assert.rejects(fm('LaunchFiles','sasss','/tmp',['file'],'nowhere',''),badDisplay);
		await assert.rejects(fm('LaunchFiles','sasss','/tmp',['file','gone'],'',''),{name:NOT_FOUND,message:'Failed to open "gone": Error when getting information for file \u201c/tmp/gone\u201d: No such file or directory'});
		run.launched.length=0;
		await fm('LaunchFiles','sasss','/home/user',['notes.txt'],'','');
		await until(()=>run.launched.length,'the launched file');
		assert.deepEqual(run.launched,[['open','file:///home/user/notes.txt']]);

		// a wrong signature never reaches a handler
		await assert.rejects(fm('Launch','s','x'),{name:'org.freedesktop.DBus.Error.InvalidArgs'});
		const [xml]=await d.call('org.freedesktop.DBus.Introspectable','Introspect','',[]);
		for(const name of ['org.xfce.FileManager','org.xfce.Trash','org.xfce.Thunar'])assert.ok(xml.includes('<interface name="'+name+'">'),name);
		assert.ok(!xml.includes('org.freedesktop.FileManager1'));
	}finally{await d.stop();}
});

test('handlers validate first; jobs reply at once, a daemon runs dialogs in its hidden dialog host', async()=>{
	const d=await daemon();
	try{
		const {fm,trash,call}=d;
		// a daemon without windows runs each dialog in its hidden dialog host
		await assert.rejects(fm('DisplayApplicationChooserDialog','sbbss','/none',true,false,'',''),missingFile('/none'));
		await assert.rejects(fm('DisplayApplicationChooserDialog','sbbss','/tmp/file',true,false,'nowhere',''),badDisplay);
		// the chooser is shown by the topmost window; a daemon has none
		assert.deepEqual(await fm('DisplayApplicationChooserDialog','sbbss','/tmp/file',true,false,'',''),[]);
		await assert.rejects(fm('DisplayFileProperties','sss','/none','',''),missingFile('/none'));
		await assert.rejects(fm('DisplayFileProperties','sss','/tmp/file','nowhere',''),badDisplay);
		// the properties dialog is shown by the topmost window; a daemon has none
		assert.deepEqual(await fm('DisplayFileProperties','sss','/tmp/file','',''),[]);
		await assert.rejects(fm('DisplayPreferencesDialog','ss','nowhere',''),badDisplay);
		// the dialog is built by the topmost window; a daemon has none
		assert.deepEqual(await fm('DisplayPreferencesDialog','ss','',''),[]);

		// the transfer jobs are queued and the call returns at once, as
		// thunar_application_launch does; a job error goes to the error dialog
		await assert.rejects(fm('CopyTo','sasasss','',[],[],'',''),{name:INVAL,message:'At least one source filename must be specified'});
		await assert.rejects(fm('CopyTo','sasasss','',['a'],[],'',''),{name:INVAL,message:'The number of source and target filenames must be the same'});
		await assert.rejects(fm('CopyTo','sasasss','',['a'],['b'],'nowhere',''),badDisplay);
		assert.deepEqual(await fm('CopyTo','sasasss','/tmp',['file'],['copy'],'',''),[]);
		for(const member of ['CopyInto','MoveInto','LinkInto']){
			await assert.rejects(fm(member,'sassss','',[],'/tmp','',''),{name:INVAL,message:'At least one source filename must be specified'},member);
			await assert.rejects(fm(member,'sassss','',['/tmp/file'],'/home','nowhere',''),badDisplay,member);
			assert.deepEqual(await fm(member,'sassss','',['/tmp/file'],'/home','',''),[],member);
		}

		await assert.rejects(fm('UnlinkFiles','sasss','',[],'',''),{name:INVAL,message:'At least one filename must be specified'});
		await assert.rejects(fm('UnlinkFiles','sasss','',['/tmp/file'],'nowhere',''),badDisplay);
		await assert.rejects(fm('UnlinkFiles','sasss','/tmp',['nope'],'',''),missingFile('/tmp/nope'));
		// the confirmation is transient for the topmost window; a daemon has none
		assert.deepEqual(await fm('UnlinkFiles','sasss','/tmp',['file'],'',''),[]);

		await assert.rejects(fm('RenameFile','sss','/none','',''),missingFile('/none'));
		assert.deepEqual(await fm('RenameFile','sss','/tmp/file','',''),[]);
		const create=notPorted('The create file dialog without a Thunar window (thunar_dialogs_show_create)');
		await assert.rejects(fm('CreateFile','ssss','/none','','',''),missingFile('/none'));
		assert.deepEqual(await fm('CreateFile','ssss','/tmp','','',''),[]);
		await assert.rejects(fm('CreateFileFromTemplate','ssss','/tmp','/none','',''),missingFile('/none'));
		await assert.rejects(fm('CreateFileFromTemplate','ssss','/tmp','/tmp/file','nowhere',''),badDisplay);
		await assert.rejects(fm('CreateFileFromTemplate','ssss','/tmp','/tmp/file','',''),create);

		// without GVfs there is no trash:/// to connect to
		const noTrash={name:NOT_SUPPORTED,message:'Operation not supported'};
		await assert.rejects(trash('DisplayTrash','ss','',''),noTrash);
		await assert.rejects(trash('QueryTrash','',),noTrash);
		await assert.rejects(trash('EmptyTrash','ss','nowhere',''),badDisplay);
		assert.deepEqual(await trash('EmptyTrash','ss','',''),[]);
		await assert.rejects(trash('MoveToTrash','asss',['/tmp/file'],'nowhere',''),badDisplay);
		await assert.rejects(trash('MoveToTrash','asss',['/none'],'',''),missingFile('/none'));
		// an empty list fails thunar_application_trash_files's precondition only
		assert.deepEqual(await trash('MoveToTrash','asss',[],'',''),[]);
		assert.deepEqual(await trash('MoveToTrash','asss',['/tmp/file'],'',''),[]);

		await assert.rejects(call('org.xfce.Thunar','BulkRename','sasbss',['/tmp',['file'],true,'nowhere','']),badDisplay);
		await assert.rejects(call('org.xfce.Thunar','BulkRename','sasbss',['/tmp',['gone'],true,'','']),missingFile('/tmp/gone'));
		// the dialog is built in the topmost window; a daemon has none
		assert.deepEqual(await call('org.xfce.Thunar','BulkRename','sasbss',['',['file:///tmp/file'],false,'','']),[]);
		// one hidden dialog host for every dialog, and no Thunar window
		assert.equal(d.run.worker.list.length,1);
		assert.deepEqual(d.run.view.windows.map(w=>w.options.kind),['dock']);
	}finally{await d.stop();}
});

test('org.freedesktop.FileManager1 handlers', async()=>{
	const d=await daemon();
	try{
		const {fdo,run}=d;
		// plain paths are no URIs to g_file_new_for_uri; files and missing entries are skipped
		await fdo('ShowFolders',['file:///tmp','/home','file:///tmp/file','file:///none'],'');
		await until(()=>run.worker.list[0]?.received.length,'the folder');
		assert.deepEqual(d.opened(),['file:///tmp']);
		// ShowItems answers the first error but still opens the other items
		await assert.rejects(fdo('ShowItems',['/none','/tmp/file','/'],''),missingFile('/none'));
		await until(()=>run.worker.list[1]?.received.length>=2,'the item');
		assert.equal(run.worker.list.length,2);
		assert.deepEqual(run.worker.list[1].received.map(m=>m.type),['window-init','tab-event']);
		assert.equal(run.worker.list[1].received[1].payload.payload.uri,'file:///tmp/file');
		assert.deepEqual(await fdo('ShowItemProperties',['/tmp/file','file:///none'],''),[]);
		// the topmost window shows the dialog for the files that load, and
		// the call returns once it is shown (gtk_window_present, no gtk_dialog_run)
		assert.deepEqual(await fdo('ShowItemProperties',['file:///tmp/file','file:///none','file:///home'],''),[]);
		const asked=run.worker.list.flatMap(w=>w.received).filter(m=>m.type==='app-properties');
		assert.equal(asked.length,1);
		assert.deepEqual(asked[0].payload.uris,['file:///tmp/file','file:///home']);
		await d.fm('DisplayFileProperties','sss','/tmp','','');
		const second=run.worker.list.flatMap(w=>w.received).filter(m=>m.type==='app-properties');
		assert.deepEqual(second[1].payload.uris,['file:///tmp']);
		// BulkRename: an empty working directory is the process cwd; the
		// standalone flag goes to the dialog
		const thunarCall=(...values)=>d.call('org.xfce.Thunar','BulkRename','sasbss',values);
		assert.deepEqual(await thunarCall('',['/tmp/file'],false,'',''),[]);
		assert.deepEqual(await thunarCall('/tmp',['file'],true,'',''),[]);
		await assert.rejects(thunarCall('/tmp',['gone'],true,'',''),missingFile('/tmp/gone'));
		const bulk=run.worker.list.flatMap(w=>w.received).filter(m=>m.type==='app-bulk-rename').map(m=>({...m.payload,token:0}));
		assert.deepEqual(bulk,[
			{token:0,directory:'file:///home/user',uris:['file:///tmp/file'],standalone:false},
			{token:0,directory:'file:///tmp',uris:['file:///tmp/file'],standalone:true},
		]);
	}finally{await d.stop();}
});

test('misc-open-new-window-as-tab adds a tab to the topmost window unless forced', async()=>{
	const s=session();
	const channel={
		values:new Map([['/misc-open-new-window-as-tab',true],['/last-view','ThunarIconView']]),
		async getProperty(path){return this.values.get(path);},getCached(path){return this.values.get(path);},
		async setProperty(path,value){this.values.set(path,value);},async resetProperty(){},
		async hasProperty(path){return this.values.has(path);},async prefetch(){},connect(){return 1;},disconnect(){},
	};
	const call=invocation(['thunar','/tmp']),view=viewHost(),worker=workers();
	const svc={...services(guestFs()),xfconf:{channel:()=>channel}};
	const done=runThunar(call.io,svc,view.host,s.process(),{createWorker:worker.create});
	try{
		await until(()=>worker.list[0]?.received.length,'the window');
		const client=await s.client();
		await client.call({destination:'org.xfce.FileManager',path:'/org/xfce/FileManager',interface:'org.xfce.FileManager',member:'DisplayFolder',signature:'sss',values:['/home','','']});
		assert.equal(view.windows.length,1);
		assert.deepEqual(worker.list[0].received.slice(1),[{type:'new-tab'},{type:'tab-event',payload:{id:2,type:'open',payload:'file:///home'}}]);
		const forced=thunar(s,['thunar','-w','/'],{view:viewHost()});
		assert.deepEqual(await forced.done,{code:0});
		await until(()=>view.windows.length===2,'the forced window');
		for(const window of [...view.windows])await window.userClose();
		assert.deepEqual(await done,{code:0});
	}finally{s.close();}
});

test('DisplayApplicationChooserDialog runs in the topmost window, not modal, and replies once it is shown', async()=>{
	const s=session();
	const call=invocation(['thunar','/tmp']),view=viewHost(),list=[];
	// a window worker that shows the chooser a little later, then answers
	const create=async(context)=>{
		const worker={received:[],async receive(message){
			worker.received.push(message);
			if(message.type==='window-init')context.send('tabs',{pages:[{id:1}],activeId:1});
			if(message.type==='app-chooser-dialog')setTimeout(()=>{worker.shown=true;context.send('chooser-open',{id:1});context.send('app-request-done',{token:message.payload.token});},30);
		},dispose(){}};
		list.push(worker);return worker;
	};
	const done=runThunar(call.io,services(guestFs()),view.host,s.process(),{createWorker:create});
	try{
		await until(()=>list[0]?.received.length,'the window');
		const client=await s.client();
		const fm=(...values)=>client.call({destination:'org.xfce.FileManager',path:'/org/xfce/FileManager',interface:'org.xfce.FileManager',member:'DisplayApplicationChooserDialog',signature:'sbbss',values});
		await assert.rejects(fm('/tmp/file',true,false,'nowhere',''),{name:'org.gtk.GDBus.UnmappedGError.Quark._g_2dfile_2derror_2dquark.Code24'});
		assert.deepEqual(await fm('/tmp/file',true,true,'',''),[]);
		assert.equal(list[0].shown,true);
		const request=list[0].received.find(m=>m.type==='app-chooser-dialog');
		assert.equal(typeof request.payload.token,'number');
		// thunar_show_chooser_dialog with a GdkScreen parent: open and
		// preselect_default_checkbox pass through, the dialog is not modal
		assert.deepEqual({...request.payload,token:0},{uri:'file:///tmp/file',open:true,preselect:true,modal:false,token:0});
		assert.ok(view.windows[0].sent.some(([type])=>type==='chooser-open'));
		assert.deepEqual(await fm('file:///tmp/file',false,false,'',''),[]);
		const second=list[0].received.filter(m=>m.type==='app-chooser-dialog')[1];
		assert.deepEqual([second.payload.open,second.payload.preselect],[false,false]);
		for(const window of [...view.windows])await window.userClose();
		assert.deepEqual(await done,{code:0});
	}finally{s.close();}
});

test('thunar_file_launch shows the chooser for a file without a default handler', async()=>{
	const s=session();
	const call=invocation(['thunar','/tmp']),view=viewHost(),list=[],launched=[];
	const create=async(context)=>{
		const worker={received:[],async receive(message){
			worker.received.push(message);
			if(message.type==='window-init')context.send('tabs',{pages:[{id:1}],activeId:1});
			if(message.type==='app-chooser-dialog')context.send('app-request-done',{token:message.payload.token});
		},dispose(){}};
		list.push(worker);return worker;
	};
	// an association service that knows no handler for anything
	const svc={...services(guestFs({'/home/user/notes.txt':{directory:false,mimeType:'text/plain'}}),launched),
		appInfo:{async defaultForType(){return null;},async allForType(){return [];},async queryDefaultHandler(){return null;},async launchAppInfo(){launched.push(['app']);return true;}}};
	const done=runThunar(call.io,svc,view.host,s.process(),{createWorker:create});
	try{
		await until(()=>list[0]?.received.length,'the window');
		const client=await s.client();
		assert.deepEqual(await client.call({destination:'org.xfce.FileManager',path:'/org/xfce/FileManager',interface:'org.xfce.FileManager',member:'Launch',signature:'sss',values:['/home/user/notes.txt','','']}),[]);
		const request=list[0].received.find(m=>m.type==='app-chooser-dialog');
		assert.deepEqual({...request.payload,token:0},{uri:'file:///home/user/notes.txt',open:true,preselect:false,modal:false,token:0});
		assert.deepEqual(launched,[]);
		for(const window of [...view.windows])await window.userClose();
		assert.deepEqual(await done,{code:0});
	}finally{s.close();}
});

test('DisplayPreferencesDialog runs in the topmost window and replies once it is shown', async()=>{
	const s=session();
	const call=invocation(['thunar','/tmp']),view=viewHost(),list=[];
	// a window worker that shows the dialog a little later, as the real one
	// does after building the spec, then answers the application request
	const create=async(context)=>{
		const worker={received:[],async receive(message){
			worker.received.push(message);
			if(message.type==='window-init')context.send('tabs',{pages:[{id:1}],activeId:1});
			if(message.type==='app-preferences-dialog')setTimeout(()=>{worker.shown=true;context.send('preferences-dialog',{id:1});context.send('app-request-done',{token:message.payload.token});},30);
		},dispose(){}};
		list.push(worker);return worker;
	};
	const done=runThunar(call.io,services(guestFs()),view.host,s.process(),{createWorker:create});
	try{
		await until(()=>list[0]?.received.length,'the window');
		const client=await s.client();
		const fm=(...values)=>client.call({destination:'org.xfce.FileManager',path:'/org/xfce/FileManager',interface:'org.xfce.FileManager',member:'DisplayPreferencesDialog',signature:'ss',values});
		await assert.rejects(fm('nowhere',''),{name:'org.gtk.GDBus.UnmappedGError.Quark._g_2dfile_2derror_2dquark.Code24'});
		assert.deepEqual(await fm('','id_1'),[]);
		assert.equal(list[0].shown,true);
		const request=list[0].received.find(m=>m.type==='app-preferences-dialog');
		assert.equal(typeof request.payload.token,'number');
		// the view got the dialog through the window's own channel
		assert.ok(view.windows[0].sent.some(([type])=>type==='preferences-dialog'));
		// a second call makes a second dialog: upstream keeps no single instance
		assert.deepEqual(await fm('',''),[]);
		assert.equal(list[0].received.filter(m=>m.type==='app-preferences-dialog').length,2);
		for(const window of [...view.windows])await window.userClose();
		assert.deepEqual(await done,{code:0});
	}finally{s.close();}
});
