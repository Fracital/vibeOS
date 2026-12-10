// Thunar 4.21.7 c5787ce8: the process side of thunar/main.c and the GTK, GDK
// and launcher pieces ThunarApplication uses: one WM toplevel per ThunarWindow
// (gtk_application_add_window), thunar_file_launch and thunar_file_execute
// (thunar-file.c), thunar_dialogs_show_error and
// g_spawn_async's G_SPAWN_ERROR for a failed exec (glib/gspawn.c
// exec_err_to_g_error): the launcher reports a missing program or an errno.
// xfce_expand_desktop_entry_field_codes (libxfce4util).
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Each window runs the worker of thunar-window.ts against its own view id.
import type {NativeCliInvocation,NativeCliProcess,NativeCliResult,NativeCliViewHost,NativeCliWindow} from '../../vgtk/platform/cli';
import type {PlatformServices} from '../../vgtk/platform/index';
import type {CloneValue,ProgramMessage,WorkerContext,WorkerProgram} from '../../vgtk/shell';
import {GApplication,G_APPLICATION_HANDLES_COMMAND_LINE} from '../../vgtk/platform/gapplication';
import {GtkApplicationWindows,processEnvironment,type GtkWindowRecord} from '../../vgtk/platform/gapplicationHost';
import {ThunarFileCache,GioError,type ExecutePolicy,type ThunarFile} from './thunar-file';
import {withLocalTrashFs} from './thunar-folder';
import {ThunarFileMetadata} from './thunar-file-metadata';
import {ThunarContentTypes} from './thunar-content-types';
import {ThunarPreferences,ensureDefaultThumbnailMode,readLegacyConfiguration} from './thunar-preferences';
import {associationSource,getDefaultHandler,type AppInfo} from './thunar-file-applications';
import {createThunarWindowWorker,type NewWindowState,type ThunarWindowProgram} from './thunar-window';
import {ThunarApplication,THUNAR_APPLICATION_ID,notPorted,thunarApplicationClass,thunarOptionParser,type ThunarApplicationPlatform,type ThunarParent,type ThunarWindowHandle} from './thunar-application';
import {createExecutePolicy,executeThunarFile,expandDesktopEntryFieldCodes,shellQuote,spawnError} from './thunar-launcher';
export {expandDesktopEntryFieldCodes,shellQuote,spawnError};

export type ThunarWorkerFactory=(context:WorkerContext,setTitle?:(title:string)=>void|Promise<void>,openNewWindow?:(uri:string,state?:NewWindowState)=>Promise<void>,setIcon?:(icon:string)=>void|Promise<void>)=>Promise<ThunarWindowProgram>;
export interface ThunarRunOptions {createWorker?:ThunarWorkerFactory}

// the GAppInfo association service the window's Open With also probes for
interface AppInfoLauncher {
	defaultForType(mime:string,mustSupportUris?:boolean):Promise<AppInfo|null>;
	allForType(mime:string):Promise<AppInfo[]>;
	queryDefaultHandler(uri:string):Promise<AppInfo|null>;
	defaultForUri?(uri:string,mime?:string|null,mustSupportUris?:boolean):Promise<AppInfo|null>;
	recommendedForUri?(uri:string,mime?:string|null):Promise<AppInfo[]>;
	launchAppInfo(app:AppInfo,uris:readonly string[]):Promise<boolean>;
}

interface HostWindow extends ThunarWindowHandle {
	record:GtkWindowRecord|undefined;
	worker:ThunarWindowProgram|undefined;
	activeTab:number|null;
	pendingSelect:((tab:number)=>void)[];
	closed:boolean;
}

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
	const policy=async():Promise<ExecutePolicy>=>createExecutePolicy({env:services.env,prefs:app.preferences??undefined,metadata,types});

	// thunar_file_execute
	const executeFile=async(file:ThunarFile,workingDirectory:string|null,_parent:ThunarParent,inTerminal:boolean,fileList:readonly string[],_startupId:string|null)=>{
		await executeThunarFile({files,fs:services.fs,env:services.env,launcher:services.launcher,policy:await policy()},file,workingDirectory,inTerminal,fileList);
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
			const configHome=services.env.XDG_CONFIG_HOME??home+'/.config';
			try{
				await preferences.init(()=>readLegacyConfiguration(services.fs,[configHome,...(services.env.XDG_CONFIG_DIRS??'/etc/xdg').split(':')]));
				await ensureDefaultThumbnailMode(preferences,services.fs,configHome);
			}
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
			// the view may map and report its first title/icon before openWindow returns
			let earlyTitle:string|undefined,earlyIcon:string|undefined;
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
			},async icon=>{
				if(handle.closed)return;
				if(native)await native.setIcon?.(icon);else earlyIcon=icon;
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
				if(earlyIcon!==undefined)await native.setIcon?.(earlyIcon);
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
