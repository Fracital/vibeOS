// Thunar 4.21.7 c5787ce8: the process side of thunar/main.c and the GTK, GDK
// and launcher pieces ThunarApplication uses: one WM toplevel per ThunarWindow
// (gtk_application_add_window), thunar_file_launch and thunar_file_execute
// (thunar-file.c), thunar_dialogs_show_error and
// g_spawn_async's G_SPAWN_ERROR for a failed exec (glib/gspawn.c
// exec_err_to_g_error): the launcher reports a missing program or an errno
const spawnErrors:Record<string,[string,string]>={
	ENOENT:['NOENT','No such file or directory'],EACCES:['ACCES','Permission denied'],EPERM:['PERM','Operation not permitted'],
	ENOEXEC:['NOEXEC','Exec format error'],ENOTDIR:['NOTDIR','Not a directory'],EISDIR:['ISDIR','Is a directory'],
	ENAMETOOLONG:['NAMETOOLONG','File name too long'],ELOOP:['LOOP','Too many levels of symbolic links'],
};
export function spawnError(program:string,error:unknown):GioError{
	const text=error instanceof Error?error.message:String(error);
	const errno=(error as {code?:unknown})?.code;
	const key=typeof errno==='string'&&spawnErrors[errno]?errno:/no program|not found|ENOENT/i.test(text)?'ENOENT':/EACCES|permission denied/i.test(text)?'EACCES':undefined;
	if(!key)return new GioError('FAILED','Failed to execute child process \u201c'+program+'\u201d ('+text+')','g-exec-error-quark');
	const [code,message]=spawnErrors[key];
	return new GioError(code,'Failed to execute child process \u201c'+program+'\u201d ('+message+')','g-exec-error-quark');
}

// xfce_expand_desktop_entry_field_codes (libxfce4util).
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Each window runs the worker of thunar-window.ts against its own view id.
import type {NativeCliInvocation,NativeCliProcess,NativeCliResult,NativeCliViewHost,NativeCliWindow} from '../../vgtk/platform/cli';
import type {PlatformServices} from '../../vgtk/platform/index';
import type {CloneValue,ProgramMessage,WorkerContext,WorkerProgram} from '../../vgtk/shell';
import {GApplication,G_APPLICATION_HANDLES_COMMAND_LINE} from '../../vgtk/platform/gapplication';
import {GtkApplicationWindows,processEnvironment,type GtkWindowRecord} from '../../vgtk/platform/gapplicationHost';
import {shellArgv} from '../session/guest-spawn';
import {parseDesktopFile,stringValue,rawValue,localeValue,booleanValue} from '../../dom/desktopEntry';
import {ThunarFileCache,GioError,localLocation,type ExecutePolicy,type ThunarFile} from './thunar-file';
import {withLocalTrashFs} from './thunar-folder';
import {ThunarFileMetadata} from './thunar-file-metadata';
import {ThunarContentTypes} from './thunar-content-types';
import {ThunarPreferences,readLegacyConfiguration} from './thunar-preferences';
import {associationSource,getDefaultHandler,type AppInfo} from './thunar-file-applications';
import {createThunarWindowWorker,type NewWindowState,type ThunarWindowProgram} from './thunar-window';
import {ThunarApplication,THUNAR_APPLICATION_ID,notPorted,thunarApplicationClass,thunarOptionParser,type ThunarApplicationPlatform,type ThunarParent,type ThunarWindowHandle} from './thunar-application';

export type ThunarWorkerFactory=(context:WorkerContext,setTitle?:(title:string)=>void|Promise<void>,openNewWindow?:(uri:string,state?:NewWindowState)=>Promise<void>)=>Promise<ThunarWindowProgram>;
export interface ThunarRunOptions {createWorker?:ThunarWorkerFactory}

// the GAppInfo association service the window's Open With also probes for
interface AppInfoLauncher {
	defaultForType(mime:string,mustSupportUris?:boolean):Promise<AppInfo|null>;
	allForType(mime:string):Promise<AppInfo[]>;
	queryDefaultHandler(uri:string):Promise<AppInfo|null>;
	launchAppInfo(app:AppInfo,uris:readonly string[]):Promise<boolean>;
}

interface HostWindow extends ThunarWindowHandle {
	record:GtkWindowRecord|undefined;
	worker:ThunarWindowProgram|undefined;
	activeTab:number|null;
	pendingSelect:((tab:number)=>void)[];
	closed:boolean;
}

// g_shell_quote
export const shellQuote=(value:string)=>"'"+value.replace(/'/g,"'\\''")+"'";
const uriToPath=(uri:string):string|null=>{
	if(uri.startsWith('/'))return uri;
	if(!/^file:/i.test(uri))return null;
	try{return localLocation(uri).path;}catch{return null;}
};
const toUri=(location:string)=>location.startsWith('/')?localLocation(location).uri:location;

// xfce_expand_desktop_entry_field_codes
export function expandDesktopEntryFieldCodes(command:string,uriList:readonly string[],icon:string|null,name:string|null,uri:string|null,requiresTerminal:boolean):string{
	let string=requiresTerminal?'xfce-open --launch TerminalEmulator ':'';
	for(let p=0;p<command.length;p++){
		if(command[p]!=='%'||p+1>=command.length){string+=command[p];continue;}
		const code=command[++p];
		switch(code){
			case 'f':case 'F':{
				const paths=uriList.map(uriToPath);
				for(let i=0;i<paths.length;i++){
					const filename=paths[i];
					if(filename!==null)string+=shellQuote(filename);
					if(code==='f')break;
					if(i+1<paths.length)string+=' ';
				}
				break;
			}
			case 'u':case 'U':
				for(let i=0;i<uriList.length;i++){
					string+=shellQuote(uriList[i]);
					if(code==='u')break;
					if(i+1<uriList.length)string+=' ';
				}
				break;
			case 'i':if(icon)string+='--icon '+shellQuote(icon);break;
			case 'c':if(name)string+=shellQuote(name);break;
			case 'k':if(uri)string+=shellQuote(uri);break;
			case '%':string+='%';break;
		}
	}
	return string;
}
// g_shell_parse_argv with its GShellError codes
function shellParseArgv(command:string):string[]{
	try{return shellArgv(command);}
	catch(error){
		const message=error instanceof Error?error.message:String(error);
		throw new GioError(/empty/i.test(message)?'EMPTY_STRING':/quote|backslash/i.test(message)?'BAD_QUOTING':'FAILED',message,'g-shell-error-quark');
	}
}

const shellScriptPolicy:Record<string,ExecutePolicy['shellScripts']>={
	THUNAR_EXECUTE_SHELL_SCRIPT_NEVER:'never',THUNAR_EXECUTE_SHELL_SCRIPT_ASK:'ask',THUNAR_EXECUTE_SHELL_SCRIPT_ALWAYS:'always',
};

// main () for one kernel invocation of Thunar or thunar
export async function runThunar(io:NativeCliInvocation,services:PlatformServices,view?:NativeCliViewHost,process?:NativeCliProcess,options:ThunarRunOptions={}):Promise<NativeCliResult>{
	const createWorker=options.createWorker??createThunarWindowWorker;
	const environment=await processEnvironment(io,process);
	const dataHome=services.env.XDG_DATA_HOME||(services.env.HOME??'/home/user')+'/.local/share';
	const files=new ThunarFileCache(withLocalTrashFs(services.fs,dataHome));
	const metadata=new ThunarFileMetadata(services.fs,services.icons,services.env);
	const types=new ThunarContentTypes(services,metadata);
	const bound=new Map<GtkWindowRecord,HostWindow>();
	// gtk_dialog_run replies, by request id
	const dialogs=new Map<number,(response:number)=>void>();
	let dialogId=0;
	let windows!:GtkApplicationWindows;
	let app!:ThunarApplication;
	const encoder=new TextEncoder();

	// gtk_widget_destroy on a ThunarWindow: unmap it and drop the hold
	const destroy=async(window:HostWindow)=>{
		if(window.closed)return;
		window.closed=true;
		try{await window.worker?.dispose?.();}
		finally{
			const record=window.record;
			if(record){bound.delete(record);await windows.remove(record);}
		}
	};
	// A dialog upstream maps as its own toplevel when the application has no
	// window (thunar_util_find_associated_window returns NULL: a --daemon
	// primary answering D-Bus). The port mounts dialogs through a window's
	// worker and view, so a daemon gets one hidden worker and view (an
	// unmapped dock surface, not a GtkApplication window: it holds nothing
	// and get_windows does not list it) whose dialogs map as toplevels.
	interface DialogTarget {send(type:string,payload?:CloneValue):void;worker:WorkerProgram;closed:boolean}
	let dialogHost:Promise<DialogTarget>|undefined;
	const answer=(id:number|undefined,response:number)=>{
		const pending=id===undefined?undefined:dialogs.get(id);
		if(pending){dialogs.delete(id!);pending(response);}
	};
	const openDialogHost=async():Promise<DialogTarget>=>{
		if(!view?.openWindow)throw notPorted('A Thunar dialog without a display');
		let native:NativeCliWindow|undefined;
		const early:[string,CloneValue|undefined][]=[];
		const target:DialogTarget={closed:false,worker:undefined as unknown as WorkerProgram,send(type,payload){if(native)native.send(type,payload);else early.push([type,payload]);}};
		const context:WorkerContext={id:'thunar:'+io.pid+':dialogs',services,send:(type,payload)=>{
			if(target.closed)return;
			if(type==='app-request-done'){answer((payload as {token?:number}|undefined)?.token,0);return;}
			// the hidden surface has no tabs to close and no title to set
			if(type==='close-window')return;
			target.send(type,payload);
		}};
		target.worker=await createWorker(context,undefined,async uri=>{await app.openWindow(await app.fileGet(uri),null,null,true);});
		try{
			native=await view.openWindow({kind:'dock',title:'Thunar',iconName:'org.xfce.thunar'},(message:ProgramMessage)=>{
				if(message.type==='app-message-dialog-response'){const reply=message.payload as {id?:number;response?:number}|undefined;answer(reply?.id,typeof reply?.response==='number'?reply.response:-4);return;}
				return target.worker.receive(message);
			},()=>{});
			for(const [type,payload] of early.splice(0))native.send(type,payload);
		}catch(error){target.closed=true;await target.worker.dispose?.();throw error;}
		return target;
	};
	const closeDialogHost=async()=>{
		const pending=dialogHost;dialogHost=undefined;
		const target=await pending?.catch(()=>undefined);
		if(!target||target.closed)return;
		target.closed=true;
		// the invocation's end unmaps the surface
		await target.worker.dispose?.();
	};
	// the topmost Thunar window, or the hidden dialog host
	const dialogTarget=async():Promise<DialogTarget>=>{
		const record=windows.activeWindow,handle=record&&bound.get(record);
		if(record&&handle&&!handle.closed&&handle.worker){const worker=handle.worker;return {send:(type,payload)=>record.window.send(type,payload),worker,get closed(){return handle.closed;}};}
		dialogHost??=openDialogHost();
		try{return await dialogHost;}catch(error){dialogHost=undefined;throw error;}
	};
	const policy=async():Promise<ExecutePolicy>=>{
		await types.load();
		return {
			// desktop files in XDG_DATA_DIRS need no executable bit
			systemDataDirs:(services.env.XDG_DATA_DIRS??'/usr/local/share:/usr/share').split(':').filter(dir=>dir.startsWith('/')),
			// no GVfs metadata in this runtime
			metadataSupported:false,
			shellScripts:shellScriptPolicy[app.preferences?.getProperty<string>('misc-exec-shell-scripts-by-default')??'']??'never',
			contentType:file=>metadata.contentType(file),
			contentTypeCanExecute:type=>types.canBeExecutable(type),
			contentTypeIsA:(type,supertype)=>types.isA(type,supertype),
			contentTypeEquals:(a,b)=>types.equals(a,b),
		};
	};
	const location=(file:ThunarFile)=>file.path??file.uri;

	// thunar_file_execute
	const executeFile=async(file:ThunarFile,workingDirectory:string|null,_parent:ThunarParent,inTerminal:boolean,fileList:readonly string[],_startupId:string|null)=>{
		const uriList=fileList.map(toUri);
		let argv:string[]|null=null,directory:string|null=null;
		if(file.isDesktopFile()){
			const secure=(await files.canExecute(file,await policy())).canExecute;
			let text:string;
			try{
				if(file.path===null)throw new GioError('NOT_SUPPORTED','Operation not supported');
				text=new TextDecoder().decode(await services.fs.readFile(file.path));
			}catch(error){throw new GioError('INVAL','Failed to parse the desktop file: '+(error instanceof Error?error.message:String(error)),'g-file-error-quark');}
			const keyFile=parseDesktopFile(text),group='Desktop Entry';
			const type=stringValue(keyFile,group,'Type');
			if(type==='Application'){
				// load exec property but ignore escape sequences
				const exec=rawValue(keyFile,group,'Exec');
				if(exec===undefined)throw new GioError('INVAL','No Exec field specified','g-file-error-quark');
				if(!secure)throw notPorted('The untrusted application launcher dialog (thunar_dialogs_show_insecure_program)');
				const name=localeValue(keyFile,group,'Name',services.env.LANG??'C')??null;
				const icon=stringValue(keyFile,group,'Icon')??null;
				directory=stringValue(keyFile,group,'Path')??null;
				const terminal=booleanValue(keyFile,group,'Terminal');
				// expand the field codes and parse the execute command
				argv=shellParseArgv(expandDesktopEntryFieldCodes(exec,uriList,icon,name,location(file),terminal));
			}else if(type==='Link'){
				const url=stringValue(keyFile,group,'URL');
				if(url===undefined)throw new GioError('INVAL','No URL field specified','g-file-error-quark');
				if(!secure)throw notPorted('The untrusted link launcher dialog (thunar_dialogs_show_insecure_program)');
				// pass the URL to the web browser
				argv=['xfce-open',url];
			}else throw new GioError('INVAL','Invalid desktop file','g-file-error-quark');
		}else{
			// fake the Exec line
			let command=expandDesktopEntryFieldCodes(shellQuote(location(file))+' %F',uriList,null,null,null,false);
			if(inTerminal)command='xfce-open --launch TerminalEmulator '+shellQuote(command);
			argv=shellParseArgv(command);
		}
		// use another directory if the Path from the desktop file was not set
		if(!directory){
			if(workingDirectory!==null)directory=uriToPath(workingDirectory);
			else if(fileList.length){
				const path=uriToPath(fileList[0]);
				directory=path===null?null:path.slice(0,path.lastIndexOf('/'))||'/';
			}else{
				const parent=file.getParentLocation();
				directory=parent===null?null:parent.path??parent.uri;
			}
		}
		// xfce_spawn: startup notification has no WM counterpart here
		try{await services.launcher.spawn(argv,directory?{cwd:directory}:undefined);}
		catch(error){throw spawnError(argv[0]??'',error);}
	};

	// thunar_file_launch
	const launchFile=async(application:ThunarApplication,file:ThunarFile,parent:ThunarParent,startupId:string|null)=>{
		// check if we have a folder here
		if(file.isDirectory()){await application.openWindow(file,null,startupId,false);return;}
		// check if we should execute the file
		const executable=await files.canExecute(file,await policy());
		if(executable.canExecute){
			if(executable.ask)throw notPorted('The execute question dialog (thunar_dialog_ask_execute)');
			await executeFile(file,null,parent,false,[],null);
			return;
		}
		const appInfo=(services as PlatformServices&{appInfo?:AppInfoLauncher}).appInfo;
		if(!appInfo){
			// no GAppInfo association service in this session: the launcher's
			// default handler opens the file, as the window's activate does
			await services.launcher.openUri(file.uri);
			return;
		}
		const handler=await getDefaultHandler(file,associationSource(appInfo as never),{contentType:f=>metadata.contentType(f),contentTypeEquals:(a,b)=>types.equals(a,b)});
		// no application is defined for this type, or it is a file manager,
		// possibly ourselves: thunar_show_chooser_dialog (parent, file, TRUE,
		// FALSE), modal only for a widget parent; launching returns once it is shown
		if(handler===null||handler.id==='xfce-file-manager.desktop'||handler.id==='thunar.desktop'||handler.name==='xfce-file-manager'){
			await platform.windowRequest(parent,'app-chooser-dialog',{uri:file.uri,open:true,preselect:false,modal:(parent as {kind?:string}|null)?.kind==='window'});
			return;
		}
		if(!await appInfo.launchAppInfo(handler,[file.uri]))throw new GioError('FAILED','Failed to launch '+handler.displayName);
	};

	const platform:ThunarApplicationPlatform={
		files,
		fs:services.fs as ThunarApplicationPlatform['fs'],
		home:services.env.HOME??'/home/user',
		dataHome:services.env.XDG_DATA_HOME||(services.env.HOME??'/home/user')+'/.local/share',
		cwd:io.cwd,
		displayName:view?.openWindow?services.env.VIBEOS_SESSION_DISPLAY_NAME||'Broadway':null,
		stderr:text=>environment.output.stderr(text),
		// g_get_prgname is argv[0]'s basename after option parsing; getpid
		// is the kernel PID of this invocation
		sessionClientServices:bus=>({bus,env:services.env,fs:services.fs,prgname:io.argv[0]?.slice(io.argv[0].lastIndexOf('/')+1)||'Thunar',pid:io.pid,cwd:io.cwd,
			reportError:error=>console.error('Thunar session client',error)}),
		async createPreferences(){
			let channel:ConstructorParameters<typeof ThunarPreferences>[0]=null;
			try{channel=services.xfconf.channel('thunar') as unknown as typeof channel;}catch{channel=null;}
			const preferences=new ThunarPreferences(channel??null,{trash:false,metadata:false});
			const home=services.env.HOME??'/home/user';
			try{await preferences.init(()=>readLegacyConfiguration(services.fs,[services.env.XDG_CONFIG_HOME??home+'/.config',...(services.env.XDG_CONFIG_DIRS??'/etc/xdg').split(':')]));}
			catch(error){preferences.dispose();throw error;}
			return preferences;
		},
		windows:()=>windows.windows.map(record=>bound.get(record)).filter((window):window is HostWindow=>window!==undefined),
		async newWindow(directory,_startupId){
			const uri=directory?.uri??null;
			let native:NativeCliWindow|undefined;
			const early:[string,CloneValue][]=[];
			const handle:HostWindow={
				kind:'window',record:undefined,worker:undefined,activeTab:null,pendingSelect:[],closed:false,
				// thunar_window_show_and_select_files: every caller passes one file
				showAndSelectFiles(uris){
					if(!uris.length)return;
					const select=(tab:number)=>{void handle.worker?.receive({type:'tab-event',payload:{id:tab,type:'scroll-to-file',payload:{uri:uris[0],select:true,useAlign:true,rowAlign:0.1,colAlign:0.1}}});};
					if(handle.activeTab!==null)select(handle.activeTab);else handle.pendingSelect.push(select);
				},
			};
			const route=(type:string,payload?:CloneValue)=>{
				if(handle.closed)return;
				// the last tab closed: thunar_window_notebook_page_removed destroys the window
				if(type==='close-window'){void destroy(handle);return;}
				if(type==='app-request-done'){
					const token=(payload as {token?:number}|undefined)?.token;
					const pending=token===undefined?undefined:dialogs.get(token);
					if(pending){dialogs.delete(token!);pending(0);}
					return;
				}
				// thunar_action_manager_action_move_to_trash and _delete call
				// thunar_application_trash_files and _unlink_files with the window
				if(type==='app-trash-files'||type==='app-unlink-files'){
					const uris=(payload as {uris?:unknown}|undefined)?.uris;
					const list=Array.isArray(uris)?uris.filter((uri):uri is string=>typeof uri==='string'):[];
					void (async()=>{
						const fileList=await Promise.all(list.map(uri=>app.fileGet(uri)));
						if(type==='app-trash-files')await app.trashFiles(handle,fileList);else await app.unlinkFiles(handle,fileList);
					})().catch(error=>platform.showError(handle,error,type==='app-trash-files'?'Failed to move files to the trash':'Failed to delete files'));
					return;
				}
				if(type==='tabs'){
					const active=(payload as {activeId?:number|null}|undefined)?.activeId??null;
					handle.activeTab=active;
					if(active!==null)for(const select of handle.pendingSelect.splice(0))select(active);
				}
				if(native)native.send(type,payload);else early.push([type,payload]);
			};
			const context:WorkerContext={id:'thunar:'+io.pid,services,send:route};
			// the view may map and report its first title before openWindow returns
			let earlyTitle:string|undefined;
			handle.worker=await createWorker(context,async title=>{
				if(handle.closed)return;
				if(native)await native.setTitle(title);else earlyTitle=title;
			},async (uri,state)=>{
				if(handle.closed)return;
				const directory=await app.fileGet(uri);
				if(handle.closed)return;
				const target=await app.openWindow(directory,null,null,true) as HostWindow;
				if(!state)return;
				const inherit=()=>{void target.worker?.receive({type:'inherit-new-window',payload:{directory:uri,state} as unknown as CloneValue});};
				if(target.activeTab!==null)inherit();else target.pendingSelect.push(inherit);
			});
			try{
				const record=await windows.open({title:'Thunar',iconName:'org.xfce.thunar',width:640,height:480,...(handle.worker.clientDecorated?{clientDecorated:true}:{})},(message:ProgramMessage)=>{
					// thunar_window_set_current_directory once the view is mapped
					if(message.type==='window-init'&&uri)return handle.worker?.receive({...message,payload:uri});
					if(message.type==='app-message-dialog-response'){
						const reply=message.payload as {id?:number;response?:number}|undefined;
						const pending=reply?.id===undefined?undefined:dialogs.get(reply.id);
						if(pending){dialogs.delete(reply!.id!);pending(typeof reply!.response==='number'?reply!.response:-4);}
						return;
					}
					return handle.worker?.receive(message);
				},()=>destroy(handle));
				handle.record=record;native=record.window;context.id=native.id;
				bound.set(record,handle);
				for(const [type,payload] of early.splice(0))native.send(type,payload);
				if(earlyTitle!==undefined)await native.setTitle(earlyTitle);
			}catch(error){handle.closed=true;await handle.worker.dispose?.();throw error;}
			return handle;
		},
		async addTab(window,directory){
			const handle=window as HostWindow;
			if(handle.closed||!handle.worker)return;
			const before=handle.activeTab;
			await handle.worker.receive({type:'new-tab'});
			const id=handle.activeTab;
			if(id!==null&&id!==before)await handle.worker.receive({type:'tab-event',payload:{id,type:'open',payload:directory.uri}});
		},
		present(window){const record=(window as HostWindow).record;if(record)windows.focused(record);},
		closeWindow:window=>destroy(window as HostWindow),
		// thunar_dialogs_show_error: a modal GtkMessageDialog run on the
		// topmost Thunar window (thunar_util_find_associated_window). With no
		// window the port has no standalone dialog, so the text goes to stderr.
		async showError(parent,error,title){
			if(error instanceof GioError&&error.code==='FAILED_HANDLED')return;
			const message=error instanceof Error?error.message:String(error);
			if(view?.openWindow){
				await platform.messageDialog(parent,{title:'Error',messageType:'error',text:title+'.',...(error!==undefined&&error!==null?{secondaryText:message+'.'}:{}),buttons:[['_Close',-7]],defaultResponse:-7});
				return;
			}
			await io.stderr(encoder.encode('Thunar: '+title+': '+message+'\n'));
		},
		// gtk_dialog_run on a GtkMessageDialog transient for the topmost
		// Thunar window; a window that goes away answers GTK_RESPONSE_DELETE_EVENT
		async messageDialog(_parent,spec){
			const target=await dialogTarget();
			const id=++dialogId;
			return await new Promise<number>(resolve=>{
				dialogs.set(id,resolve);
				target.send('app-message-dialog',{id,spec} as unknown as CloneValue);
				const watch=setInterval(()=>{if(target.closed&&dialogs.get(id)===resolve){dialogs.delete(id);clearInterval(watch);resolve(-4);}else if(!dialogs.has(id))clearInterval(watch);},500);
			});
		},
		// a window dialog run for the application (RenameFile, CreateFile):
		// resolves once the dialog is answered or its window goes away
		async windowRequest(_parent,type,payload){
			const target=await dialogTarget();
			const token=++dialogId;
			await new Promise<void>(resolve=>{
				dialogs.set(token,()=>resolve());
				void target.worker.receive({type,payload:{...payload,token} as unknown as CloneValue});
				const watch=setInterval(()=>{if(target.closed&&dialogs.has(token)){dialogs.delete(token);clearInterval(watch);resolve();}else if(!dialogs.has(token))clearInterval(watch);},500);
			});
		},
		launchFile,
		executeFile:(_app,file,workingDirectory,parent,inTerminal,fileList,startupId)=>executeFile(file,workingDirectory,parent,inTerminal,fileList,startupId),
		async isDirectory(path){return (await services.fs.stat(path)).directory;},
	};
	app=new ThunarApplication(platform);
	const gapp=new GApplication(THUNAR_APPLICATION_ID,G_APPLICATION_HANDLES_COMMAND_LINE,thunarApplicationClass(app),null,environment,thunarOptionParser(app));
	app.gapp=gapp;
	windows=new GtkApplicationWindows(gapp,view);
	const stop=()=>gapp.quit();
	io.signal.addEventListener('abort',stop,{once:true});
	try{await gapp.run(io.argv);}
	finally{
		io.signal.removeEventListener('abort',stop);
		for(const window of [...bound.values()])await destroy(window).catch(()=>{});
		await closeDialogHost().catch(()=>{});
		// a remote never ran shutdown: finalize drops the exported skeletons
		app.dbusService?.dispose();app.dbusService=null;
		await app.finalize().catch(error=>console.error('Thunar session client',error));
		files.dispose();
		// process exit closes the session bus connection
		(environment.bus as {dispose?():void}|null)?.dispose?.();
	}
	// main () returns EXIT_SUCCESS whatever g_application_run returned;
	// only gtk_init's exit (1) without a display ends the process otherwise
	return {code:app.exitStatus??0};
}
