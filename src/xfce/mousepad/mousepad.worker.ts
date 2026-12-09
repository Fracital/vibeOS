// Worker adapter for Mousepad 0.7.0, mousepad-application.c/window.c.
// The process is a kernel CLI invocation running g_application_run: a
// primary maps one WM toplevel per MousepadWindow, a remote forwards its
// command line to the running primary over the session bus. Window model
// and guest file I/O live here; GtkSourceBuffer and GtkTextView on the page.
import type {NativeCliInvocation,NativeCliProcess,NativeCliResult,NativeCliViewHost,NativeCliWindow} from '../../vgtk/platform/cli';
import type {PlatformServices} from '../../vgtk/platform/index';
import type {NativePortContext,NativePortHost,NativePortHandle} from '../../vgtk/platform/nativePorts';
import type {ProgramMessage,CloneValue} from '../../vgtk/shell';
import {guestPath,listGuestDirectory} from '../../vgtk/platform/choosers';
import {GApplication,GProcessExit,G_APPLICATION_HANDLES_COMMAND_LINE,G_APPLICATION_HANDLES_OPEN,G_APPLICATION_NON_UNIQUE} from '../../vgtk/platform/gapplication';
import {mousepadOptionParser,type MousepadEncodings} from './mousepad-options';
import {GSimpleActionGroup} from '../../vgtk/platform/gaction';
import {processEnvironment} from '../../vgtk/platform/gapplicationHost';
import {MousepadApplication,MOUSEPAD_ID,mousepadApplicationClass,type MousepadWindowHost,type OpenRequest} from './mousepad-application';
import type {MousepadDocument} from './mousepad-document';
import type {MousepadWindow} from './mousepad-window';
import {loadDocumentFile,saveDocumentFile,documentFileVersion,sameFileVersion,defaultFileFormat,G_IO_ERROR_WRONG_ETAG,G_IO_ERROR_PERMISSION_DENIED,G_IO_ERROR_READ_ONLY,type MousepadFileSettings} from './mousepad-file';
import {mousepadCursorOffset} from './mousepad-cursor';
import {MousepadEncodingDialogs,mousepadWindowOpenFile,ENCODING_DIALOG_MESSAGES,type EncodingDialogEnv} from './mousepad-encoding-dialog';
import {mousepad_encoding_get_system,mousepad_encoding_find,mousepad_encoding_get_default,mousepad_encoding_get_charset,MOUSEPAD_N_ENCODINGS,MOUSEPAD_ENCODING_UTF_8,MOUSEPAD_ENCODING_UTF_7,MOUSEPAD_ENCODING_UTF_16LE,MOUSEPAD_ENCODING_UTF_16BE,MOUSEPAD_ENCODING_UTF_32LE,MOUSEPAD_ENCODING_UTF_32BE} from './mousepad-encoding';
import {MOUSEPAD_SETTING,mousepadSettingsInit,mousepadSettingsFinalize,mousepadSettingGetBoolean,mousepadSettingGetUint,mousepadSettingGetString,mousepadSettingGetEnum,mousepadSettingConnect,mousepadSettingDisconnect,mousepadSettingGetStrv,mousepadSettingSetBoolean,mousepadSettingSetUint,mousepadSettingSetStrv,mousepadSettingReset} from './mousepad-settings';
import {MousepadSearchSettingsHost} from './mousepad-search-settings';
import {MousepadPrefsController} from './mousepad-prefs-dialog';
import {PREFS_DIALOG_ICON,PREFS_DIALOG_TITLE,PREFS_VIEW_MESSAGES} from './mousepad-prefs-dialog-ui';
import {MousepadWindowBars} from './mousepad-window-bars';
import {GtkSourceStyleSchemeManager} from './gtksourceview/gtksourcestyleschememanager';

// mousepad_settings_init and _finalize run once per process in C; the
// processes of this worker share one store over the same settings.conf,
// as separate GSettings over one keyfile would after its file monitor
let settingsUsers=0;
async function settingsAcquire(fs:PlatformServices['fs'],env:Readonly<Record<string,string>>):Promise<void>{
	settingsUsers++;
	try{await mousepadSettingsInit({fs,configDir:env.XDG_CONFIG_HOME||(env.HOME??'/')+'/.config'});}
	catch(error){settingsUsers--;throw error;}
}
async function settingsRelease():Promise<void>{if(--settingsUsers===0)await mousepadSettingsFinalize();}
const fileSettings:MousepadFileSettings={
	getBoolean:key=>mousepadSettingGetBoolean('preferences.file.'+key),
	getUint:key=>mousepadSettingGetUint('preferences.file.'+key),
	getString:key=>mousepadSettingGetString('preferences.file.'+key)??'',
};

const defaultEncodings:MousepadEncodings={
	getDefault:()=>mousepad_encoding_get_default(fileSettings.getString('default-encoding')),
	find:mousepad_encoding_find,
	list:()=>Array.from({length:MOUSEPAD_N_ENCODINGS-1},(_,i)=>mousepad_encoding_get_charset(i+1)!),
};
const viewOptions={desktopId:'org.xfce.mousepad.desktop',iconName:MOUSEPAD_ID,width:640,height:480};

// one WM toplevel bound to one MousepadWindow
interface DialogAnswer {choice?:string;path?:string;encoding?:number}
interface Bound {window:MousepadWindow;native:NativeCliWindow;busy:boolean;pending?:{request:number;resolve:(answer:DialogAnswer)=>void}}
const bomEncodings=new Set([MOUSEPAD_ENCODING_UTF_7,MOUSEPAD_ENCODING_UTF_8,MOUSEPAD_ENCODING_UTF_16LE,MOUSEPAD_ENCODING_UTF_16BE,MOUSEPAD_ENCODING_UTF_32LE,MOUSEPAD_ENCODING_UTF_32BE]);
const validEncoding=(value:unknown):value is number=>typeof value==='number'&&Number.isInteger(value)&&value>0&&value<MOUSEPAD_N_ENCODINGS;


export async function runMousepad(io:NativeCliInvocation,services:PlatformServices,view?:NativeCliViewHost,process?:NativeCliProcess,encodings:MousepadEncodings=defaultEncodings):Promise<NativeCliResult>{
	const fs=services.fs,home=io.env.HOME??'/';
	const app=new MousepadApplication();
	const bound=new Map<MousepadWindow,Bound>();
	let acquiredSettings=false;
	const settingsInit=settingsAcquire(fs,io.env).then(()=>{acquiredSettings=true;});
	let environment:Awaited<ReturnType<typeof processEnvironment>>;
	try{
		[environment]=await Promise.all([processEnvironment(io,process),settingsInit]);
	}catch(error){
		await settingsInit.catch(()=>{});
		if(acquiredSettings)await settingsRelease();
		throw error;
	}
	const actions=new GSimpleActionGroup();
	let gapp!:GApplication,requestSerial=0,lastSaveFolder=home,searchSettings:MousepadSearchSettingsHost|undefined;
	let prefs:MousepadPrefsController|undefined,bars:MousepadWindowBars|undefined;
	const createDocument=()=>{const d=app.createDocument();d.format=defaultFileFormat(fileSettings);return d;};
	// mousepad-encoding-dialog.c and mousepad_dialogs_confirm_encoding, whose
	// parent is gtk_application_get_active_window
	const encodingEnv:EncodingDialogEnv={fs,settings:fileSettings,defaultEncoding:()=>encodings.getDefault(),systemEncoding:()=>mousepad_encoding_get_system()};
	const encodingDialogs=new MousepadEncodingDialogs(encodingEnv);
	const confirmEncoding=(charset:string,userCharset:string|null)=>encodingDialogs.confirmEncoding(app.activeWindow&&bound.get(app.activeWindow)?.native,charset,userCharset);
	const state=(entry:Bound)=>entry.native.send('state',{documents:entry.window.documents.map(d=>({...d.snapshot()})),active:entry.window.active,home,tabWidth:mousepadSettingGetUint(MOUSEPAD_SETTING.TAB_WIDTH),alwaysShowTabs:mousepadSettingGetBoolean(MOUSEPAD_SETTING.ALWAYS_SHOW_TABS),expandTabs:mousepadSettingGetBoolean(MOUSEPAD_SETTING.EXPAND_TABS),cycleTabs:mousepadSettingGetBoolean(MOUSEPAD_SETTING.CYCLE_TABS)} as unknown as CloneValue);
	const retitle=(entry:Bound)=>void entry.native.setTitle(entry.window.getTitle()).catch(()=>{});
	const refresh=(entry:Bound)=>{if(bound.get(entry.window)===entry){state(entry);retitle(entry);}};
	// gtk_widget_destroy on a MousepadWindow: unmap and drop the app hold
	const destroy=async(window:MousepadWindow)=>{
		const entry=bound.get(window);
		window.destroy();
		if(!entry)return;
		bound.delete(window);entry.pending?.resolve({choice:'cancel'});entry.pending=undefined;encodingDialogs.closeAll(entry.native);
		bars?.detach(entry.native);await prefs?.windowClosed(entry.native);
		try{await entry.native.close();}finally{gapp.release();}
	};
	// Dialog replies are independently routed even while an action is waiting.
	// Request IDs bind a reply to exactly one prompt in exactly one window.
	const live=(entry:Bound,doc:MousepadDocument)=>bound.get(entry.window)===entry&&entry.window.documents.includes(doc);
	const ask=(entry:Bound,doc:MousepadDocument,type:string,extra:Record<string,CloneValue>={})=>new Promise<DialogAnswer>(resolve=>{
		if(!live(entry,doc)){resolve({choice:'cancel'});return;}
		entry.pending?.resolve({choice:'cancel'});
		const request=++requestSerial;
		entry.pending={request,resolve};
		entry.native.send(type,{request,id:doc.id,basename:doc.getBasename(),...extra} as CloneValue);
	});
	const save=async(entry:Bound,doc:MousepadDocument,as=false):Promise<boolean>=>{
		if(!live(entry,doc))return false;
		let path=doc.path,format={...doc.format},version=doc.version;
		let choose=as||!path,savingAs=choose;
		for(;;){
			if(choose){
				savingAs=true;
				const reply=await ask(entry,doc,'save-as-dialog',{path:doc.path,folder:doc.path?doc.path.slice(0,doc.path.lastIndexOf('/'))||'/':lastSaveFolder,encoding:doc.format.encoding});
				if(!live(entry,doc)||reply.choice!=='save'||!reply.path||!validEncoding(reply.encoding))return false;
				path=guestPath(reply.path);format={...doc.format,encoding:reply.encoding};
				if(format.write_bom&&!bomEncodings.has(format.encoding))format.write_bom=false;
				version=await documentFileVersion(fs,path);
				if(version.exists){
					const answer=await ask(entry,doc,'replace-dialog',{path});
					if(!live(entry,doc)||answer.choice!=='replace')return false;
				}
			}
			if(!path||!live(entry,doc))return false;
			// Snapshot after the prompt; edits arriving during the actual I/O
			// must remain modified, and a stale Save As must not rename a closed tab.
			const revision=doc.revision,originalFormat=doc.format;
			try{
				const result=await saveDocumentFile(fs,path,doc.text,format,version,fileSettings);
				if(!live(entry,doc))return false;
				doc.path=path;doc.version=result.version;doc.readOnly=false;
				if(doc.format===originalFormat)doc.format=result.format;
				if(doc.revision===revision){doc.text=result.text;doc.modified=false;}
				// Save As changes location even if a newer text edit is unsaved.
				entry.native.send('saved',{id:doc.id,revision,document:doc.snapshot()} as unknown as CloneValue);
				if(savingAs)lastSaveFolder=path.slice(0,path.lastIndexOf('/'))||'/';
				retitle(entry);
				return doc.revision===revision;
			}catch(error){
				const code=(error as {gioCode?:number}).gioCode;
				if(code===G_IO_ERROR_WRONG_ETAG){
					const currentVersion=await documentFileVersion(fs,path);
					const answer=await ask(entry,doc,'external-change-dialog',{path});
					if(!live(entry,doc))return false;
					if(answer.choice==='save-as'){choose=true;continue;}
					if(answer.choice!=='replace')return false;
					version=currentVersion;choose=false;continue;
				}
				if(code===G_IO_ERROR_PERMISSION_DENIED||code===G_IO_ERROR_READ_ONLY){
					const answer=await ask(entry,doc,'readonly-save-dialog',{path});
					if(!live(entry,doc)||answer.choice!=='save-as')return false;
					choose=true;continue;
				}
				throw error;
			}
		}
	};
	const closeDocument=async(entry:Bound,doc:MousepadDocument):Promise<boolean>=>{
		if(!doc.modified){if(!doc.path|| (await documentFileVersion(fs,doc.path)).exists)return true;doc.modified=true;}
		entry.window.select(doc.id);refresh(entry);
		const answer=await ask(entry,doc,'confirm-close',{readOnly:doc.readOnly});
		if(!live(entry,doc))return false;
		if(answer.choice==='discard')return true;
		return (answer.choice==='save'||answer.choice==='save-as')&&await save(entry,doc,answer.choice==='save-as');
	};
	const runAction=async(entry:Bound,action:()=>Promise<boolean>):Promise<boolean>=>{
		if(entry.busy)return false;
		entry.busy=true;
		try{return await action();}
		catch(error){if(bound.get(entry.window)===entry)entry.native.send('error',String(error));return false;}
		finally{entry.busy=false;}
	};
	// mousepad-window.c close-window: every document, then the window.
	const closeWindow=async(entry:Bound):Promise<boolean>=>runAction(entry,async()=>{
		const close=entry.window.lookupCloseAction();
		if(!close)return true;
		await close.activate();
		if(!close.getState()){refresh(entry);return false;}
		await destroy(entry.window);
		return true;
	});
	// mousepad-window.c save-all: fast path named documents first; queue
	// untitled/conflicting documents in reverse notebook order, restoring
	// the original tab only after all saves succeed.
	const saveAll=async(entry:Bound):Promise<boolean>=>{
		const original=entry.window.active,queued:MousepadDocument[]=[];
		for(const doc of [...entry.window.documents]){
			if(!doc.modified)continue;
			if(!doc.path||doc.readOnly||!sameFileVersion(doc.version,await documentFileVersion(fs,doc.path))){queued.unshift(doc);continue;}
			if(!await save(entry,doc)){entry.window.select(doc.id);refresh(entry);return false;}
		}
		for(const doc of queued){
			if(!live(entry,doc))continue;
			entry.window.select(doc.id);refresh(entry);
			if(!await save(entry,doc,doc.readOnly))return false;
		}
		if(original!==null)entry.window.select(original);
		refresh(entry);return true;
	};
	// Reload keeps the cursor's logical line and visual column. Load into
	// a temporary buffer first, so an I/O/encoding error does not erase edits.
	const reload=async(entry:Bound,doc:MousepadDocument,line:number,column:number):Promise<boolean>=>{
		if(!live(entry,doc)||!doc.path)return false;
		if(doc.modified){
			const reply=await ask(entry,doc,'reload-dialog');
			if(!live(entry,doc))return false;
			if(reply.choice==='save-as')return save(entry,doc,true);
			if(reply.choice!=='reload')return false;
		}
		const previousRevision=doc.revision;
		const loaded=await loadDocumentFile(fs,doc.path,fileSettings,{mustExist:true,encoding:doc.format.encoding,userSetEncoding:true,confirmEncoding});
		if(!live(entry,doc)||doc.revision!==previousRevision)return false;
		doc.text=loaded.text;doc.modified=loaded.modified;doc.format=loaded.format;doc.version=loaded.version;doc.readOnly=loaded.readOnly;
		doc.revision++;doc.cursorOffset=mousepadCursorOffset(doc.text,line,column,mousepadSettingGetUint(MOUSEPAD_SETTING.TAB_WIDTH));
		entry.native.send('reloaded',{previousRevision,document:doc.snapshot()} as unknown as CloneValue);
		retitle(entry);return true;
	};
	const receive=(get:()=>Bound|undefined)=>async(message:ProgramMessage)=>{
		const entry=get();if(!entry)return;
		const win=entry.window;
		try{
			if(encodingDialogs.receive(message))return;
			if(await prefs?.receive(entry.native,message))return;
			const p=(message.payload??{}) as {group?:string;name?:string;id?:number;path?:string;text?:string;modified?:boolean;revision?:number;generation?:number;index?:number;request?:number;choice?:string;encoding?:number;lineEnding?:number;writeBom?:boolean;line?:number;column?:number;tabWidth?:number};
			const doc=win.documents.find(d=>d.id===p.id);
			switch(message.type){
				case 'focus':app.focusWindow(win);return;
				// a menu item or accelerator of an app. or win. action
				case 'gaction':
					if(p.group==='win'&&typeof p.name==='string')bars?.activate(p.name);
					else if(p.group==='app'&&typeof p.name==='string'){app.focusWindow(win);await actions.activateAction(p.name,null);}
					return;
				case 'edit':if(doc&&typeof p.text==='string'&&typeof p.modified==='boolean'&&typeof p.revision==='number'&&p.revision>=doc.revision){const was=doc.modified;doc.text=p.text;doc.modified=p.modified;doc.revision=p.revision;if(was!==doc.modified)retitle(entry);}return;
				case 'select':if(doc)win.select(doc.id);retitle(entry);return;
				case 'reorder-tab':if(doc&&typeof p.index==='number')win.reorder(doc.id,p.index);break;
				case 'previous-tab':case 'next-tab':win.stepTab(message.type==='previous-tab'?-1:1,mousepadSettingGetBoolean(MOUSEPAD_SETTING.CYCLE_TABS));break;
				case 'go-to-tab':if(typeof p.index==='number')win.goToTab(p.index);break;
				case 'new':win.addDocument(createDocument());break;
				case 'new-window':{const next=await host.createWindow();await host.newDocument(next);await host.present(next);return;}
				case 'open':if(p.path){
					const rawPath=p.path.startsWith('file://')?decodeURIComponent(p.path.replace(/^file:\/\/(?:localhost)?/i,'')):p.path;
					await host.openFiles(win,[{path:rawPath,encoding:encodings.getDefault(),userSetEncoding:false,userSetCursor:false,line:0,column:0,mustExist:true}]);
				}break;
				case 'save':case 'save-as':
					if(doc)await runAction(entry,()=>save(entry,doc,message.type==='save-as'));return;
				case 'save-all':await runAction(entry,()=>saveAll(entry));return;
				case 'reload':if(doc)await runAction(entry,()=>reload(entry,doc,Math.max(0,Math.trunc(p.line??0)),Math.max(0,Math.trunc(p.column??0))));return;
				case 'file-format':{
					if(!doc||typeof p.revision!=='number'||p.revision<doc.revision||typeof p.text!=='string')return;
					const format={...doc.format};
					if(p.lineEnding===0||p.lineEnding===1||p.lineEnding===2)format.line_ending=p.lineEnding;
					if(typeof p.writeBom==='boolean'&&p.writeBom!==format.write_bom){format.write_bom=p.writeBom;if(!bomEncodings.has(format.encoding))format.encoding=MOUSEPAD_ENCODING_UTF_8;}
					doc.format=format;doc.revision=p.revision;doc.text=p.text;doc.modified=true;refresh(entry);return;
				}
				case 'directory':
					if(p.path){
						const identity={path:p.path,...(p.request===undefined?{}:{request:p.request}),generation:p.generation};
						try{entry.native.send('directory',{...identity,entries:(await listGuestDirectory(fs,p.path)).map(e=>({name:e.name,path:e.path,directory:e.directory,size:e.size,mtime:e.mtime}))} as unknown as CloneValue);}
						catch(error){if(p.request===undefined)throw error;entry.native.send('directory',{...identity,entries:[],error:String(error)} as unknown as CloneValue);}
					}return;
				case 'dialog-answer':{
					const pending=entry.pending;
					if(pending&&pending.request===p.request){entry.pending=undefined;pending.resolve(p);}
					return;
				}
				case 'close-tab':
					await runAction(entry,async()=>{
						if(doc&&!await win.removeDocument(doc))return false;
						if(!win.documents.length){await destroy(win);return true;}
						refresh(entry);return true;
					});return;
				case 'close-other-tabs':
					await runAction(entry,async()=>{
						const keepId=p.id;
						for(const other of [...win.documents]){
							if(other.id===keepId)continue;
							if(!await win.removeDocument(other)){refresh(entry);return false;}
						}
						if(typeof keepId==='number'&&win.documents.some(d=>d.id===keepId))win.select(keepId);
						refresh(entry);return true;
					});return;
				case 'set-tab-width':
					if(typeof p.tabWidth==='number'&&p.tabWidth>=1&&p.tabWidth<=32){
						mousepadSettingSetUint(MOUSEPAD_SETTING.TAB_WIDTH,p.tabWidth);
						for(const b of bound.values())state(b);
					}
					return;
				case 'close-window':await closeWindow(entry);return;
				case 'quit':await actions.activateAction('quit',null);return;
				// the search widgets' GSettings writes and history insertions
				case 'search-setting':{const q=message.payload as {key?:unknown;value?:unknown}|undefined;searchSettings?.set(q?.key,q?.value);return;}
				case 'search-history':searchSettings?.insert(message.payload);return;
				default:return;
			}
			refresh(entry);
		}catch(error){entry.native.send('error',String(error));}
	};
	const resolveCanonicalPath=async(rawPath:string):Promise<string>=>{
		let current=guestPath(rawPath.startsWith('/')?rawPath:io.cwd+'/'+rawPath);
		if(typeof fs.readlink!=='function')return current;
		const seen=new Set<string>([current]);
		for(let depth=0;depth<16;depth++){
			let target:string;
			try{target=await fs.readlink(current);}catch{return current;}
			if(!target)return current;
			const base=current.slice(0,current.lastIndexOf('/'))||'/';
			const next=guestPath(target.startsWith('/')?target:base+'/'+target);
			if(seen.has(next))return current;
			seen.add(next);current=next;
		}
		return current;
	};
	const canonicalPaths=new WeakMap<MousepadDocument,string>();
	const findOpenDocumentSync=(window:MousepadWindow,normalizedPath:string,canonicalPath:string):MousepadDocument|undefined=>
		window.documents.find(d=>d.path===normalizedPath||d.path===canonicalPath||(d.path!==null&&canonicalPaths.get(d)===canonicalPath));
	const findOpenDocument=async(window:MousepadWindow,normalizedPath:string,canonicalPath:string):Promise<MousepadDocument|undefined>=>{
		const direct=findOpenDocumentSync(window,normalizedPath,canonicalPath);
		if(direct)return direct;
		if(typeof fs.readlink!=='function')return undefined;
		for(const d of window.documents){
			if(!d.path)continue;
			const resolved=await resolveCanonicalPath(d.path);
			canonicalPaths.set(d,resolved);
			if(resolved===canonicalPath)return d;
		}
		return undefined;
	};
	const host:MousepadWindowHost={
		async createWindow(){
			let entry:Bound|undefined;
			const window=app.createWindow(async document=>{
				return entry?await closeDocument(entry,document):false;
			});
			window.home=home;
			try{
				const native=await view!.openWindow!({...viewOptions,title:window.getTitle()},receive(()=>entry),async()=>{if(entry)await closeWindow(entry);},['dialog-answer','directory','search-setting','search-history',...PREFS_VIEW_MESSAGES,...ENCODING_DIALOG_MESSAGES]);
				entry={window,native,busy:false};
				bound.set(window,entry);gapp.hold();bars?.attach(native);
				if(searchSettings)native.send('search-settings',searchSettings.snapshot() as unknown as CloneValue);
			}catch(error){window.destroy();throw error;}
			return window;
		},
		// mousepad_window_open_files: the encoding dialog runs on this window,
		// and the count is the tabs gained, -1 for a window left without any
		async openFiles(window,files:readonly OpenRequest[]){
			const tabsIn=window.documents.length;
			let selectedExisting=false;
			for(const file of files){
				const entry=bound.get(window);if(!entry)break;
				try{
					let rawPath=file.path;
					if(rawPath.startsWith('file://')){
						const stripped=rawPath.replace(/^file:\/\/(?:localhost)?/i,'');
						try{rawPath=decodeURIComponent(stripped);}catch{rawPath=stripped;}
					}
					const path=guestPath(rawPath.startsWith('/')?rawPath:io.cwd+'/'+rawPath);
					const canonicalPath=await resolveCanonicalPath(path);
					const existing=await findOpenDocument(window,path,canonicalPath);
					if(existing){window.select(existing.id);selectedExisting=true;continue;}
					const opened=await mousepadWindowOpenFile(encodingDialogs,encodingEnv,entry.native,confirmEncoding,{path,encoding:file.encoding,userSetEncoding:file.userSetEncoding,mustExist:file.mustExist??false});
					if(opened.kind==='cancelled')continue;
					if(opened.kind==='failed')throw Error(opened.error?.message??'Failed to open the document');
					// the window may be gone, e.g. by app.quit during the dialog
					if(bound.get(window)!==entry)break;
					// Re-check synchronously right before addDocument so concurrent opens cannot race
					const existingAfter=findOpenDocumentSync(window,path,canonicalPath);
					if(existingAfter){window.select(existingAfter.id);selectedExisting=true;continue;}
					const loaded=opened.document;
					const document=app.createDocument(path,loaded.text);
					canonicalPaths.set(document,canonicalPath);
					document.modified=loaded.modified;document.format=loaded.format;document.version=loaded.version;document.readOnly=loaded.readOnly;
					if(file.userSetCursor)document.cursorOffset=mousepadCursorOffset(loaded.text,file.line,file.column,mousepadSettingGetUint(MOUSEPAD_SETTING.TAB_WIDTH));
					window.addDocument(document);
				}
				catch(error){bound.get(window)?.native.send('error',String(error));}
			}
			const entry=bound.get(window);if(!entry)return -1;
			refresh(entry);
			const tabsOut=window.documents.length;
			const gained=tabsOut-tabsIn;
			return tabsOut>0?(gained>0?gained:(selectedExisting?1:0)):-1;
		},
		async newDocument(window){window.addDocument(createDocument());const entry=bound.get(window);if(entry)refresh(entry);},
		async present(window){app.focusWindow(window);const entry=bound.get(window);if(entry){refresh(entry);entry.native.send('present');}},
		destroy,
		listEncodings:encodings&&(()=>encodings.list()),
		defaultEncoding:encodings&&(()=>encodings.getDefault()),
		closeWindow:async window=>{const entry=bound.get(window);return entry?closeWindow(entry):true;},
		presentPreferences:async(window,response)=>{await prefs?.present(window,response);},
		destroyPreferences:async()=>{await prefs?.destroy();},
	};
	const klass=mousepadApplicationClass(app,host,actions,g=>{g.flags|=G_APPLICATION_NON_UNIQUE;});
	gapp=new GApplication(MOUSEPAD_ID,G_APPLICATION_HANDLES_COMMAND_LINE|G_APPLICATION_HANDLES_OPEN,klass,actions,environment,mousepadOptionParser(app,encodings));
	// gtk_application_startup runs gtk_init, which exits 1 without a
	// display; local options (--version, --list-encodings) still work
	const needsDisplay=klass.startup;
	klass.startup=async g=>{
		if(!view?.openWindow){await environment.output.stderr('Gtk-WARNING **: cannot open display: \n');throw new GProcessExit(1);}
		await needsDisplay?.(g);
	};
	// mousepad_history_search_init, and the state.search keys every window's search widgets bind
	searchSettings=new MousepadSearchSettingsHost({
		getBoolean:mousepadSettingGetBoolean,getUint:mousepadSettingGetUint,getStrv:mousepadSettingGetStrv,
		setBoolean:mousepadSettingSetBoolean,setUint:mousepadSettingSetUint,setStrv:mousepadSettingSetStrv,reset:mousepadSettingReset,
		connect:(key,callback)=>{const f=()=>callback();mousepadSettingConnect(key,f);return ()=>mousepadSettingDisconnect(key,f);},
	},()=>{const snapshot=searchSettings?.snapshot() as unknown as CloneValue;for(const entry of bound.values())entry.native.send('search-settings',snapshot);});
	app.encoding=encodings.getDefault();
	// _gtk_source_utils_get_default_dirs ("styles"): the user data dir, then
	// the system data dirs, as GLib reads them from the environment
	const dataDirs=[io.env.XDG_DATA_HOME||home+'/.local/share',...(io.env.XDG_DATA_DIRS||'/usr/local/share/:/usr/share/').split(':').filter(Boolean)];
	let schemeManager:GtkSourceStyleSchemeManager|undefined;
	prefs=new MousepadPrefsController({
		surfaceOf:window=>bound.get(window)?.native,
		openStandalone:receive=>view!.openWindow!({kind:'dock',title:PREFS_DIALOG_TITLE,iconName:PREFS_DIALOG_ICON},receive,()=>{},PREFS_VIEW_MESSAGES),
		schemes:async()=>{
			schemeManager??=new GtkSourceStyleSchemeManager(fs,dataDirs.map(dir=>(dir+'/gtksourceview-4/styles').replace(/\/+/g,'/')));
			const ids=await schemeManager.getSchemeIds();
			const schemes=await Promise.all(ids.map(id=>schemeManager!.getScheme(id)));
			const rows:[string,string][]=[];
			for(const scheme of schemes){if(scheme)rows.push([scheme.getId(),scheme.getName()]);}
			return rows;
		},
		fonts:async()=>(await services.fonts?.list()??[]) as unknown as CloneValue,
		encodings:encodings.list(),
		actions,
		alive:()=>app.windows.length>0||app.prefsDialogStandalone,
	});
	bars=new MousepadWindowBars(()=>mousepad_encoding_get_charset(encodings.getDefault())??'');
	// keep the opening mode in sync for the open dialog
	const syncMode=()=>{app.settingOpeningMode=mousepadSettingGetEnum(MOUSEPAD_SETTING.OPENING_MODE) as typeof app.settingOpeningMode;};
	syncMode();
	mousepadSettingConnect(MOUSEPAD_SETTING.OPENING_MODE,syncMode);
	const syncViewSettings=()=>{for(const entry of bound.values())state(entry);};
	const viewSettings=[MOUSEPAD_SETTING.TAB_WIDTH,MOUSEPAD_SETTING.ALWAYS_SHOW_TABS,MOUSEPAD_SETTING.EXPAND_TABS,MOUSEPAD_SETTING.CYCLE_TABS];
	for(const key of viewSettings)mousepadSettingConnect(key,syncViewSettings);
	const stop=()=>gapp.quit();
	io.signal.addEventListener('abort',stop,{once:true});
	try{
		const status=await gapp.run(io.argv);
		return {code:status&0xff};
	}finally{
		io.signal.removeEventListener('abort',stop);
		for(const window of [...bound.keys()])await destroy(window).catch(()=>{});
		prefs?.dispose();bars?.dispose();
		mousepadSettingDisconnect(MOUSEPAD_SETTING.OPENING_MODE,syncMode);
		for(const key of viewSettings)mousepadSettingDisconnect(key,syncViewSettings);
		searchSettings?.dispose();
		await settingsRelease();
	}
}

// The per-launch controller path predates kernel CLI routing. GUI launches
// of mousepad route to runMousepad through the descriptor's cli entry.
export async function startMousepad(_host:NativePortHost,_ctx:NativePortContext):Promise<NativePortHandle>{
	throw Error('Mousepad runs as a kernel process; launch it through exec');
}
