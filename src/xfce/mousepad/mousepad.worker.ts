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
import type {MousepadWindow} from './mousepad-window';
import {loadFile,saveFile,type MousepadFileSettings} from './mousepad-file';
import {MOUSEPAD_SETTING,mousepadSettingsInit,mousepadSettingsFinalize,mousepadSettingGetBoolean,mousepadSettingGetUint,mousepadSettingGetString,mousepadSettingGetEnum,mousepadSettingConnect,mousepadSettingDisconnect} from './mousepad-settings';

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

const viewOptions={desktopId:'org.xfce.mousepad.desktop',iconName:MOUSEPAD_ID,width:640,height:480};

// one WM toplevel bound to one MousepadWindow
interface Bound {window:MousepadWindow;native:NativeCliWindow;discard:boolean;pendingClose?:(discard:boolean)=>void}

export async function runMousepad(io:NativeCliInvocation,services:PlatformServices,view?:NativeCliViewHost,process?:NativeCliProcess,encodings?:MousepadEncodings):Promise<NativeCliResult>{
	const fs=services.fs,home=io.env.HOME??'/';
	const app=new MousepadApplication();
	const bound=new Map<MousepadWindow,Bound>();
	const environment=await processEnvironment(io,process);
	const actions=new GSimpleActionGroup();
	let gapp!:GApplication;
	const state=(entry:Bound)=>entry.native.send('state',{documents:entry.window.documents.map(d=>({...d.snapshot()})),active:entry.window.active,home} as unknown as CloneValue);
	const retitle=(entry:Bound)=>void entry.native.setTitle(entry.window.getTitle()).catch(()=>{});
	const refresh=(entry:Bound)=>{if(bound.get(entry.window)===entry){state(entry);retitle(entry);}};
	const load=async(path:string)=>loadFile(fs,guestPath(path.startsWith('/')?path:io.cwd+'/'+path),fileSettings);
	// gtk_widget_destroy on a MousepadWindow: unmap and drop the app hold
	const destroy=async(window:MousepadWindow)=>{
		const entry=bound.get(window);
		window.destroy();
		if(!entry)return;
		bound.delete(window);
		try{await entry.native.close();}finally{gapp.release();}
	};
	// mousepad-window.c close-window: every document, then the window
	const closeWindow=async(entry:Bound):Promise<boolean>=>{
		const close=entry.window.lookupCloseAction();
		if(!close)return true;
		await close.activate();
		if(!close.getState())return false;
		await destroy(entry.window);
		return true;
	};
	// a modified document asks its own window; the view answers with discard or cancel
	const askDiscard=(entry:Bound)=>new Promise<boolean>(resolve=>{
		entry.pendingClose?.(false);
		entry.pendingClose=discard=>{entry.pendingClose=undefined;resolve(discard);};
		entry.native.send('confirm-close');
	});
	const receive=(get:()=>Bound|undefined)=>async(message:ProgramMessage)=>{
		const entry=get();if(!entry)return;
		const win=entry.window;
		try{
			const p=(message.payload??{}) as {id?:number;path?:string;text?:string;modified?:boolean;revision?:number;generation?:number;discard?:boolean};
			const doc=win.documents.find(d=>d.id===p.id);
			switch(message.type){
				case 'focus':app.focusWindow(win);return;
				case 'edit':if(doc&&typeof p.text==='string'&&typeof p.modified==='boolean'&&typeof p.revision==='number'&&p.revision>=doc.revision){const was=doc.modified;doc.text=p.text;doc.modified=p.modified;doc.revision=p.revision;if(was!==doc.modified)retitle(entry);}return;
				case 'select':if(doc)win.select(doc.id);retitle(entry);return;
				case 'new':win.addDocument(app.createDocument());break;
				case 'new-window':{const next=await host.createWindow();await host.newDocument(next);await host.present(next);return;}
				case 'open':if(p.path)await host.openFiles(win,[{path:p.path,encoding:app.encoding,userSetEncoding:false,userSetCursor:false,line:0,column:0}]);break;
				case 'save':
					if(doc&&doc.path){const revision=doc.revision;await saveFile(fs,doc.path,doc.text,fileSettings);if(doc.revision===revision){doc.modified=false;entry.native.send('saved',{id:doc.id,revision});retitle(entry);}}return;
				case 'directory':
					if(p.path)entry.native.send('directory',{path:p.path,generation:p.generation,entries:(await listGuestDirectory(fs,p.path)).map(e=>({name:e.name,path:e.path,directory:e.directory,size:e.size,mtime:e.mtime}))} as unknown as CloneValue);return;
				case 'close-answer':entry.pendingClose?.(!!p.discard);return;
				case 'close-tab':
					if(doc){entry.discard=!!p.discard;try{await win.removeDocument(doc);}finally{entry.discard=false;}}
					if(!win.documents.length){await destroy(win);return;}break;
				case 'close-window':await closeWindow(entry);return;
				case 'quit':await actions.activateAction('quit',null);return;
				default:return;
			}
			refresh(entry);
		}catch(error){entry.native.send('error',String(error));}
	};
	const host:MousepadWindowHost={
		async createWindow(){
			let entry:Bound|undefined;
			const window=app.createWindow(async document=>{
				if(!document.modified||entry?.discard)return true;
				return entry?await askDiscard(entry):false;
			});
			try{
				const native=await view!.openWindow!({...viewOptions,title:window.getTitle()},receive(()=>entry),async()=>{if(entry)await closeWindow(entry);});
				entry={window,native,discard:false};
				bound.set(window,entry);gapp.hold();
			}catch(error){window.destroy();throw error;}
			return window;
		},
		async openFiles(window,files:readonly OpenRequest[]){
			let opened=0;
			for(const file of files){
				const existing=window.documents.find(d=>d.path===file.path);
				if(existing){window.select(existing.id);opened++;continue;}
				try{window.addDocument(app.createDocument(file.path,await load(file.path)));opened++;}
				catch(error){const entry=bound.get(window);entry?.native.send('error',String(error));if(!opened)opened=-1;}
			}
			const entry=bound.get(window);if(entry)refresh(entry);
			return opened;
		},
		async newDocument(window){window.addDocument(app.createDocument());const entry=bound.get(window);if(entry)refresh(entry);},
		async present(window){app.focusWindow(window);const entry=bound.get(window);if(entry){refresh(entry);entry.native.send('present');}},
		destroy,
		listEncodings:encodings&&(()=>encodings.list()),
		defaultEncoding:encodings&&(()=>encodings.getDefault()),
		closeWindow:async window=>{const entry=bound.get(window);return entry?closeWindow(entry):true;},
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
	await settingsAcquire(fs,io.env);
	// keep the opening mode in sync for the open dialog
	const syncMode=()=>{app.settingOpeningMode=mousepadSettingGetEnum(MOUSEPAD_SETTING.OPENING_MODE) as typeof app.settingOpeningMode;};
	syncMode();
	mousepadSettingConnect(MOUSEPAD_SETTING.OPENING_MODE,syncMode);
	const stop=()=>gapp.quit();
	io.signal.addEventListener('abort',stop,{once:true});
	try{
		const status=await gapp.run(io.argv);
		return {code:status&0xff};
	}finally{
		io.signal.removeEventListener('abort',stop);
		for(const window of [...bound.keys()])await destroy(window).catch(()=>{});
		mousepadSettingDisconnect(MOUSEPAD_SETTING.OPENING_MODE,syncMode);
		await settingsRelease();
	}
}

// The per-launch controller path predates kernel CLI routing. GUI launches
// of mousepad route to runMousepad through the descriptor's cli entry.
export async function startMousepad(_host:NativePortHost,_ctx:NativePortContext):Promise<NativePortHandle>{
	throw Error('Mousepad runs as a kernel process; launch it through exec');
}
