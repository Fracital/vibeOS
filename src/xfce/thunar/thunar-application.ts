// Thunar 4.21.7 c5787ce8, thunar/thunar-application.c: option_entries,
// class_init, init, dbus_init, startup, shutdown, handle_local_options,
// command_line, dbus_register, activate, quit, get_daemon, set_daemon,
// close_all_windows, get_windows, has_windows, open_window, bulk_rename,
// process_files_finish, process_files and process_filenames; main.c.
// Copyright (c) 2005-2007 Benedikt Meurer <benny@xfce.org>
// Copyright (c) 2005 Jeff Franks <jcfranks@xfce.org>
// Copyright (c) 2009-2011 Jannis Pohlmann <jannis@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The GApplication D-Bus side is src/vgtk/platform/gapplication.ts and the
// window, launcher and display glue is thunar-application-host.ts. Session
// management, udev volume management, libcanberra and the accel map are
// compiled out of the wasm build or not ported; the dialogs and jobs the
// operations below need are named in the GError each one returns.
import { ThunarFileCache, GioError, fileLocation, localLocation, type ThunarFile } from './thunar-file';
import { copyTo, copyInto, moveInto, linkInto, type TransferFileSystem } from './thunar-transfer-job';
import { trashFile, unlinkFiles, type TrashFileSystem } from './thunar-io-jobs';
import type { AppMessageDialogSpec } from './thunar-dialogs.view';
import { pokeFile, type BrowserMountOperations } from './thunar-browser';
import { ThunarDBusService, type ThunarDBusApplication, type ThunarDBusWindow, type ThunarScreen } from './thunar-dbus-service';
import type { ThunarPreferences } from './thunar-preferences';
import { GProcessExit, canonicalizePath, lookupPlatformData, readBytestring, type GApplication, type GApplicationClass, type GApplicationCommandLine, type ParseCommandLine, type PlatformData } from '../../vgtk/platform/gapplication';
import { gOptionParser } from '../../vgtk/platform/gapplicationHost';
import { gtk_application_add_gtk_option_group } from '../../vgtk/platform/gtkOptions';
import { g_application_add_main_option_entries, g_application_set_option_context_parameter_string, g_application_set_option_context_summary } from '../../vgtk/platform/gapplicationOptions';
import { G_OPTION_ARG_FILENAME_ARRAY, G_OPTION_ARG_NONE, G_OPTION_ARG_STRING, G_OPTION_FLAG_HIDDEN, G_OPTION_REMAINING, type GOptionBox, type GOptionEntry } from '../../vgtk/platform/goption';
import type { Bus, Unsubscribe } from '../../vgtk/platform/types';
import { ThunarSessionClient } from './thunar-session-client';
import type { XfceSessionClientServices } from '../xfdesktop/xfce-session-client';

export interface ApplicationOptions {
	bulkRename:boolean;forceNewWindow:boolean;daemon:boolean;quit:boolean;version:boolean;
	smClientId:string|null;filenames:string[];
}
// A standalone reading of option_entries, for callers that have no
// GApplication; the process itself parses through thunarOptionParser.
export function parseApplicationOptions(argv:readonly string[]):ApplicationOptions {
	const result:ApplicationOptions={bulkRename:false,forceNewWindow:false,daemon:false,quit:false,version:false,smClientId:null,filenames:[]};
	const long:Record<string,'bulkRename'|'forceNewWindow'|'daemon'|'quit'|'version'>={'bulk-rename':'bulkRename',window:'forceNewWindow',daemon:'daemon',quit:'quit',version:'version'};
	const short:Record<string,keyof typeof long>={B:'bulk-rename',w:'window',q:'quit',V:'version'};
	let literal=false;
	for(let i=1;i<argv.length;i++){
		const arg=argv[i];
		if(literal||arg==='-'||!arg.startsWith('-')){result.filenames.push(arg);continue}
		if(arg==='--'){literal=true;continue}
		if(arg==='--sm-client-id'||arg.startsWith('--sm-client-id=')){
			if(arg.includes('='))result.smClientId=arg.slice('--sm-client-id='.length);
			else if(i+1<argv.length)result.smClientId=argv[++i];
			else throw new Error('Missing argument for --sm-client-id');
			continue;
		}
		if(arg.startsWith('--')){
			const key=Object.hasOwn(long,arg.slice(2))?long[arg.slice(2)]:undefined;
			if(!key)throw new Error('Unknown option '+arg);
			result[key]=true;
		}else{
			for(const letter of arg.slice(1)){
				const name=Object.hasOwn(short,letter)?short[letter]:undefined;
				if(!name)throw new Error('Unknown option -'+letter);
				result[long[name]]=true;
			}
		}
	}
	return result;
}
export interface ApplicationWindow {
	showAndSelectFiles(uris:readonly string[]):Promise<void>|void;
}
export interface ApplicationHost {
	openWindow(directory:ThunarFile,startupId:string|null,forceNewWindow:boolean):Promise<ApplicationWindow>;
	launchFile(file:ThunarFile,startupId:string|null):Promise<void>;
	// title is the full dialog text; without it the dialog says Failed to open "name"
	showOpenError(fileName:string,error:unknown,title?:string):Promise<void>|void;
	setDaemon(value:boolean):Promise<void>|void;
	quit():Promise<void>|void;
	bulkRename(cwd:string,filenames:readonly string[],standalone:boolean):Promise<void>;
	printVersion():Promise<void>|void;
	// g_application_hold and release around each file that is poked
	hold?():void;
	release?():void;
}
export type ProcessAction='launch'|'select';
// Resolve every argument before processing any: upstream aborts the whole
// request if the first pass cannot get a ThunarFile for one of its filenames.
export async function resolveFilenames(files:ThunarFileCache,host:ApplicationHost,cwd:string,filenames:readonly string[]):Promise<ThunarFile[]>{
	const queue:ThunarFile[]=[];
	for(const filename of filenames){
		try{
			// GIO accepts absolute filenames and syntactically valid URIs;
			// relative names are resolved against the invoking guest cwd.
			queue.push(await files.getForUri(filename,cwd));
		}catch(error){
			await host.showOpenError(filename,error);
			const message='Failed to open "'+filename+'": '+(error instanceof Error?error.message:String(error));
			throw error instanceof GioError?new GioError(error.code,message,error.domain):new Error(message);
		}
	}
	return queue;
}
// thunar_application_process_files and process_files_finish for one queue
export async function processFiles(files:ThunarFileCache,host:ApplicationHost,queue:readonly ThunarFile[],action:ProcessAction,startupId:string|null=null,forceNewWindow=false,mounts?:BrowserMountOperations,consumeForceNewWindow?:()=>void):Promise<void>{
	for(const file of queue){
		host.hold?.();
		try{
			let target:ThunarFile;
			try{target=(await pokeFile(files,file,mounts)).target}
			catch(error){
				if(!(error instanceof GioError&&error.code==='CANCELLED')){
					const differs=file.displayName!==file.getBasename();
					const name=differs?file.displayName+' ('+file.getBasename()+')':file.displayName;
					await host.showOpenError(name,error,differs?'Failed to open "'+file.displayName+'" ('+file.getBasename()+')':undefined);
				}
				return;
			}
			if(action==='launch')await host.launchFile(target,startupId);
			else if(file.isDirectory())await host.openWindow(file,startupId,forceNewWindow);
			else{
				// for security reasons files passed on the command line are not
				// executed: the containing directory opens with the file selected
				const parent=await files.getParent(file).catch(()=>null);
				if(parent){
					const window=await host.openWindow(parent,startupId,forceNewWindow);
					await window.showAndSelectFiles([file.uri]);
				}
			}
			// Upstream invokes the next poke before clearing force_new_window.
			// Asynchronous queue dispatch consumes the override on the first item.
			forceNewWindow=false;
			consumeForceNewWindow?.();
		}finally{host.release?.()}
	}
}
export async function processFilenames(files:ThunarFileCache,host:ApplicationHost,cwd:string,filenames:readonly string[],action:ProcessAction,startupId:string|null=null,forceNewWindow=false,mounts?:BrowserMountOperations):Promise<void>{
	const queue=await resolveFilenames(files,host,cwd,filenames);
	await processFiles(files,host,queue,action,startupId,forceNewWindow,mounts);
}
export async function commandLine(files:ThunarFileCache,host:ApplicationHost,argv:readonly string[],cwd:string,mounts?:BrowserMountOperations):Promise<number>{
	try{
		const options=parseApplicationOptions(argv);
		if(options.version)await host.printVersion();
		else if(options.quit)await host.quit();
		else if(options.daemon)await host.setDaemon(true);
		else if(options.bulkRename)await host.bulkRename(cwd,options.filenames,true);
		else await processFilenames(files,host,cwd,options.filenames.length?options.filenames:['.'],'select',null,options.forceNewWindow,mounts);
		return 0;
	}catch{return 1}
}

// PACKAGE_NAME, VERSION_FULL, COPYRIGHT_YEAR, PACKAGE_BUGREPORT (meson.build)
// and xfce_version_string () of the linked libxfce4ui 4.21
export const THUNAR_APPLICATION_ID='org.xfce.Thunar';
export const PACKAGE_NAME='thunar',VERSION_FULL='4.21.7',COPYRIGHT_YEAR='2026';
export const PACKAGE_BUGREPORT='https://gitlab.xfce.org/xfce/thunar/-/issues';
const XFCE_VERSION='4.21';

// option_entries; version and sm-client-id keep their own storage and are
// not packed into the options dictionary
export interface ThunarOptionValues {version:GOptionBox<boolean>;smClientId:GOptionBox<string|null>}
function optionEntries(values:ThunarOptionValues):GOptionEntry[]{
	const entry=(longName:string,shortName:string,flags:number,arg:number,argData:GOptionBox|null,description:string|null):GOptionEntry=>({longName,shortName,flags,arg,argData,description,argDescription:null});
	return [
		entry('bulk-rename','B',0,G_OPTION_ARG_NONE,null,'Open the bulk rename dialog'),
		entry('window','w',0,G_OPTION_ARG_NONE,null,'Force open in a new window'),
		entry('daemon','',0,G_OPTION_ARG_NONE,null,'Run in daemon mode'),
		entry('sm-client-id','',G_OPTION_FLAG_HIDDEN,G_OPTION_ARG_STRING,values.smClientId,null),
		entry('quit','q',0,G_OPTION_ARG_NONE,null,'Quit a running Thunar instance'),
		entry('version','V',0,G_OPTION_ARG_NONE,values.version,'Print version information and exit'),
		entry(G_OPTION_REMAINING,'',0,G_OPTION_ARG_FILENAME_ARRAY,null,null),
	];
}
// thunar_application_init's option setup and main.c's g_set_prgname ("Thunar"):
// GLib names the program in help and errors after the prgname, not argv[0]
export function thunarOptionParser(app:ThunarApplication):ParseCommandLine{
	const parse=gOptionParser(options=>{
		app.optionValues={version:{value:false},smClientId:{value:null}};
		g_application_add_main_option_entries(options,optionEntries(app.optionValues));
		gtk_application_add_gtk_option_group(options);
		g_application_set_option_context_parameter_string(options,'[URL \u2026]');
		// there is no better idea for formatting the 'Arguments:' section
		g_application_set_option_context_summary(options,'Arguments:\n'+'  '+'URL'+'                        '+'Location to open');
	});
	return (gapp,argv)=>{
		const result=parse(gapp,argv.length?['Thunar',...argv.slice(1)]:argv);
		if('argv' in result&&argv.length)result.argv[0]=argv[0];
		return result;
	};
}

export type ThunarParent=ThunarWindowHandle|ThunarScreen|null;
export interface ThunarWindowHandle extends ApplicationWindow,ThunarDBusWindow {
	readonly kind:'window';
}
// What GTK, GDK and the ported window give the application in this process.
export interface ThunarApplicationPlatform {
	readonly files:ThunarFileCache;
	// the guest file system the transfer and trash jobs run on
	readonly fs:TransferFileSystem&TrashFileSystem;
	// g_get_home_dir and g_get_user_data_dir, for the home trash
	readonly home:string;
	readonly dataHome:string;
	// g_get_current_dir
	readonly cwd:string;
	// gdk_display_get_name of the one display, or null without a display
	readonly displayName:string|null;
	stderr(text:string):void|Promise<void>;
	// thunar_preferences_get
	createPreferences():Promise<ThunarPreferences>;
	// what libxfce4session-client reads from this process (getpid, its
	// environment and file system) on the session connection BUS; absent
	// where no session manager can be reached (unit tests)
	sessionClientServices?(bus:Bus):XfceSessionClientServices;
	// gtk_application_get_windows: most recently focused first
	windows():readonly ThunarWindowHandle[];
	// g_object_new (THUNAR_TYPE_WINDOW), take_window, gtk_widget_show and
	// thunar_window_set_current_directory
	newWindow(directory:ThunarFile|null,startupId:string|null):Promise<ThunarWindowHandle>;
	// thunar_window_notebook_add_new_tab (THUNAR_NEW_TAB_BEHAVIOR_SWITCH)
	addTab(window:ThunarWindowHandle,directory:ThunarFile):Promise<void>;
	// gtk_window_present and gtk_window_close
	present(window:ThunarWindowHandle):void;
	closeWindow(window:ThunarWindowHandle):Promise<void>;
	// thunar_dialogs_show_error
	showError(parent:ThunarParent,error:unknown,title:string):void|Promise<void>;
	// thunar_file_launch and thunar_file_execute
	launchFile(app:ThunarApplication,file:ThunarFile,parent:ThunarParent,startupId:string|null):Promise<void>;
	executeFile(app:ThunarApplication,file:ThunarFile,workingDirectory:string|null,parent:ThunarParent,inTerminal:boolean,files:readonly string[],startupId:string|null):Promise<void>;
	// whether g_chdir into path would succeed
	isDirectory(path:string):Promise<boolean>;
	// gtk_dialog_run on a modal GtkMessageDialog: the response id
	messageDialog(parent:ThunarParent,spec:AppMessageDialogSpec):Promise<number>;
	// run a dialog of the topmost window's worker until it is answered
	windowRequest(parent:ThunarParent,type:'app-rename-file'|'app-create-file'|'app-preferences-dialog'|'app-properties'|'app-chooser-dialog'|'app-bulk-rename',payload:Record<string,string|boolean|string[]>):Promise<void>;
}

// the GError an operation returns when its dialog or job is not ported
export const notPorted=(what:string)=>new GioError('NOT_SUPPORTED',what+' is not ported to vibeOS');
// thunar_file_cached_display_name of a local target folder
const displayName=(location:string)=>{try{const path=localLocation(location).path;return path==='/'?'/':path.slice(path.lastIndexOf('/')+1);}catch{return location;}};
const errorMessage=(error:unknown)=>error instanceof Error?error.message:String(error);

// ThunarApplication
export class ThunarApplication implements ThunarDBusApplication {
	gapp!:GApplication;
	readonly platform:ThunarApplicationPlatform;
	preferences:ThunarPreferences|null=null;
	dbusService:ThunarDBusService|null=null;
	sessionClient:ThunarSessionClient|null=null;
	daemon=false;
	forceNewWindow=false;
	processFileAction:ProcessAction='select';
	optionValues:ThunarOptionValues={version:{value:false},smClientId:{value:null}};
	private ownerIds:Unsubscribe[]=[];
	// gtk_init's exit (1) without a display
	exitStatus:number|undefined;
	constructor(platform:ThunarApplicationPlatform){this.platform=platform;}
	get files():ThunarFileCache{return this.platform.files;}

	// thunar_application_dbus_init: g_bus_own_name with
	// G_BUS_NAME_OWNER_FLAGS_NONE on the application's session connection
	private async dbusInit(bus:Bus):Promise<void>{
		const own=async(name:string)=>{
			const lost=()=>console.warn("Name '"+name+"' lost on the message dbus.");
			const unsubscribe=bus.subscribe({sender:'org.freedesktop.DBus',path:'/org/freedesktop/DBus',interfaceName:'org.freedesktop.DBus',member:'NameLost'},signal=>{if(signal.args[0]===name)lost();});
			this.ownerIds.push(unsubscribe);
			// RequestName replies: 1 primary owner, 2 in queue, 3 exists, 4 already owner
			const [reply]=await bus.call('org.freedesktop.DBus','/org/freedesktop/DBus','org.freedesktop.DBus','RequestName','su',[name,0]);
			if(reply===3)lost();
		};
		// the replies are awaited so the names are held before the first
		// command line or method call runs; GLib sends both requests in this
		// order on the same connection
		await Promise.all([own('org.xfce.FileManager'),own('org.freedesktop.FileManager1')]);
	}

	// thunar_application_startup
	async startup(gapp:GApplication):Promise<void>{
		this.preferences=await this.platform.createPreferences();
		const bus=gapp.dbusConnection;
		if(bus)await this.dbusInit(bus);
		// gtk_application_startup: gtk_init exits when there is no display
		if(this.platform.displayName===null){
			await this.platform.stderr('Gtk-WARNING **: cannot open display: \n');
			this.exitStatus=1;
			throw new GProcessExit(1);
		}
		// connect to the session manager. thunar_session_client_new is
		// synchronous in C, so registration finishes before startup returns.
		if(bus&&this.platform.sessionClientServices)
			this.sessionClient=await ThunarSessionClient.create(this.platform.sessionClientServices(bus),{
				windowCount:()=>this.platform.windows().length,
				quit:()=>this.quitApplication(),
			},this.optionValues.smClientId.value);
		// the accel map and uca plugin are not ported; the application CSS
		// is applied by each window view
	}

	// thunar_application_finalize: disconnect from the session manager
	async finalize():Promise<void>{
		const client=this.sessionClient;this.sessionClient=null;
		await client?.finalize();
	}

	// thunar_application_shutdown
	shutdown():void{
		this.forceNewWindow=false;
		this.preferences?.dispose();this.preferences=null;
		this.dbusService?.dispose();this.dbusService=null;
		for(const unsubscribe of this.ownerIds.splice(0))unsubscribe();
	}

	// thunar_application_handle_local_options
	async handleLocalOptions(gapp:GApplication):Promise<number>{
		if(this.optionValues.version.value){
			await gapp.environment.output.stdout(PACKAGE_NAME+' '+VERSION_FULL+' (Xfce '+XFCE_VERSION+')\n\n'+
				'Copyright (c) 2004-'+COPYRIGHT_YEAR+'\n'+
				'\tThe Thunar development team. All rights reserved.\n\n'+
				'Written by Benedikt Meurer <benny@xfce.org>.\n\n'+
				'Please report bugs to <'+PACKAGE_BUGREPORT+'>.'+'\n');
			return 0;
		}
		// continue processing on the primary instance
		return -1;
	}

	// thunar_application_command_line
	async commandLine(gapp:GApplication,commandLine:GApplicationCommandLine):Promise<number>{
		const cwd=commandLine.getCwd()??this.platform.cwd;
		const options=commandLine.getOptionsDict();
		const lookupBoolean=(key:string)=>{const value=lookupPlatformData(options as PlatformData,key);return value?.signature==='b'?value.value===true:undefined;};
		const bulkRename=lookupBoolean('bulk-rename')??false;
		const window=lookupBoolean('window');
		if(window!==undefined)this.forceNewWindow=window;
		const quit=lookupBoolean('quit')??false;
		const daemon=lookupBoolean('daemon')??false;
		const remaining=lookupPlatformData(options as PlatformData,G_OPTION_REMAINING);
		const filenames=remaining?.signature==='aay'?(remaining.value as unknown[]).map(readBytestring):null;
		let error:unknown;
		out:{
			// FIXME: --quit should be named --suicide
			if(quit){gapp.quit();break out;}
			// check whether we should daemonize
			if(daemon){this.setDaemon(true);break out;}
			const openFirstWindow=this.getWindows().length===0;
			// check if we should open the bulk rename dialog
			if(bulkRename){
				try{await this.bulkRename(cwd,filenames??[],true,null,null);}
				catch(e){error=e;await commandLine.printerr('Thunar: Failed to open bulk rename: '+errorMessage(e)+'\n');}
				break out;
			}
			// if no filenames are provided, open current directory as default
			try{await this.processFilenames(cwd,filenames??['.'],null,null,'select');}
			catch(e){error=e;await commandLine.printerr('Thunar: '+errorMessage(e)+'\n');}
			// reopen tabs if desired and this is the first thunar window we open
			const restoreTabs=this.preferences?.getProperty<boolean>('last-restore-tabs')??false;
			if(restoreTabs&&openFirstWindow&&this.getWindows().length)
				console.warn('Thunar: last-restore-tabs needs thunar_window_notebook_set_current_tab and the split view, which are not ported');
		}
		return error!==undefined?1:0;
	}

	// thunar_application_dbus_register
	dbusRegister(_gapp:GApplication,bus:Bus):void{
		if(this.dbusService)return;
		const service=new ThunarDBusService(this);
		service.exportOnConnection(bus);
		this.dbusService=service;
	}

	// thunar_application_quit: leave daemon mode, close the windows, quit
	async quitApplication():Promise<void>{
		this.setDaemon(false);
		await this.closeAllWindows();
		this.gapp.quit();
	}
	getDaemon():boolean{return this.daemon;}
	// thunar_application_set_daemon
	setDaemon(daemonize:boolean):void{
		if(this.daemon===daemonize)return;
		this.daemon=daemonize;
		if(daemonize)this.gapp.hold();
		else this.gapp.release();
	}
	// thunar_application_close_all_windows
	async closeAllWindows():Promise<void>{
		for(const window of [...this.platform.windows()])await this.platform.closeWindow(window);
	}
	// thunar_application_get_windows: prepending reverses the GTK order,
	// so the last element is the most recently focused window
	getWindows():ThunarWindowHandle[]{return [...this.platform.windows()].reverse();}
	hasWindows():boolean{return this.platform.windows().length>0;}

	// thunar_application_open_window
	async openWindow(directory:ThunarFile|null,_screen:ThunarScreen|null,startupId:string|null,forceNewWindow:boolean):Promise<ThunarWindowHandle>{
		const windowList=this.getWindows();
		const preferences=this.preferences;
		// open as tab instead, if preferred
		const openNewWindowAsTab=preferences?.getProperty<boolean>('misc-open-new-window-as-tab')??false;
		if(!forceNewWindow&&openNewWindowAsTab&&windowList.length){
			// this will be the topmost window
			const data=windowList[windowList.length-1];
			if(directory)await this.platform.addTab(data,directory);
			// bring the window to front
			this.platform.present(data);
			return data;
		}
		// the session role, session client and accel map are compiled out
		const window=await this.platform.newWindow(directory,startupId);
		if(preferences){
			// migrate old "misc-open-new-windows-in-split-view" preference; drop for or after 4.22
			if(await preferences.hasProperty('/misc-open-new-windows-in-split-view')&&!await preferences.hasProperty('/misc-always-enable-split-view'))
				await preferences.set('misc-always-enable-split-view',preferences.getProperty<boolean>('misc-open-new-windows-in-split-view'));
			const alwaysSplit=preferences.getProperty<boolean>('misc-always-enable-split-view');
			const restoreTabs=preferences.getProperty<boolean>('last-restore-tabs');
			// do not force split view for the first window if tabs restore is active
			if(alwaysSplit&&(windowList.length||!restoreTabs))
				console.warn('Thunar: misc-always-enable-split-view needs thunar_window_notebook_toggle_split_view, which is not ported');
		}
		return window;
	}

	// thunar_application_bulk_rename
	async bulkRename(workingDirectory:string,filenames:readonly string[],standalone:boolean,parent:ThunarParent,_startupId:string|null):Promise<void>{
		// determine the file for the working directory
		const currentDirectory=await this.fileGet(this.commandlineArg(workingDirectory,this.platform.cwd));
		// try to process all filenames and convert them to the appropriate file objects
		const files:ThunarFile[]=[];
		for(const filename of filenames){
			const absolute=filename.startsWith('/')||/^[A-Za-z][A-Za-z0-9+.-]*:/.test(filename);
			files.push(await this.fileGet(this.commandlineArg(absolute?filename:workingDirectory.replace(/\/+$/,'')+'/'+filename,this.platform.cwd)));
		}
		// thunar_show_renamer_dialog: built by the topmost Thunar window, or
		// by the hidden dialog host when the application has none
		await this.platform.windowRequest(parent,'app-bulk-rename',{directory:currentDirectory.uri,uris:files.map(file=>file.uri),standalone});
	}

	private host(parent:ThunarParent):ApplicationHost{
		return {
			openWindow:(directory,startupId,force)=>this.openWindow(directory,null,startupId,force),
			launchFile:async(file,startupId)=>{
				// process_files_finish passes its own GError location, which
				// nobody reads afterwards: a failed launch is not reported
				try{await this.platform.launchFile(this,file,parent,startupId);}
				catch(error){console.warn('Thunar: failed to launch '+file.uri+': '+errorMessage(error));}
			},
			showOpenError:(name,error,title)=>this.platform.showError(parent,error,title??'Failed to open "'+name+'"'),
			setDaemon:value=>this.setDaemon(value),
			quit:()=>this.gapp.quit(),
			bulkRename:(cwd,filenames,standalone)=>this.bulkRename(cwd,filenames,standalone,parent,null),
			printVersion:()=>undefined,
			hold:()=>this.gapp.hold(),
			release:()=>this.gapp.release(),
		};
	}

	// thunar_application_process_filenames: resolve every name now, then
	// poke and open them one after the other while holding the application
	async processFilenames(workingDirectory:string,filenames:readonly string[],parent:ThunarParent,startupId:string|null,action:ProcessAction):Promise<void>{
		const host=this.host(parent);
		const queue=await resolveFilenames(this.files,host,workingDirectory,filenames);
		if(!queue.length)return;
		this.processFileAction=action;
		const id=startupId!==null&&startupId!==''?startupId:null;
		void processFiles(this.files,host,queue,action,id,this.forceNewWindow,undefined,()=>{this.forceNewWindow=false;})
			.catch(error=>console.warn('Thunar: '+errorMessage(error)));
	}

	// the ThunarDBusApplication side, used by thunar-dbus-service.ts
	screenOpen(display:string):ThunarScreen{
		const name=this.platform.displayName;
		if(display==='')return this.defaultScreen();
		// the short notation ":0" also matches the long notation ":0.0"
		if(name!==null&&(name.startsWith(display)||display.startsWith(name)))return {displayName:name};
		throw new GioError('FAILED','Failed to open display "'+display+'"','g-file-error-quark');
	}
	defaultScreen():ThunarScreen{return {displayName:this.platform.displayName??''};}
	currentDir():string{return this.platform.cwd;}
	async changeWorkingDirectory(directory:string):Promise<string|null>{
		const path=directory.startsWith('/')?directory:this.platform.cwd.replace(/\/+$/,'')+'/'+directory;
		return await this.platform.isDirectory(path).catch(()=>false)?path:null;
	}
	// g_file_new_for_commandline_arg_and_cwd: a path is canonicalized
	commandlineArg(arg:string,cwd:string):string{
		if(/^[A-Za-z][A-Za-z0-9+.-]*:/.test(arg))return arg;
		return canonicalizePath(arg.startsWith('/')?arg:cwd+'/'+arg);
	}
	fileGet(location:string):Promise<ThunarFile>{return this.files.get(fileLocation(location));}
	watchFile(file:ThunarFile,changed:()=>void):()=>void{
		this.files.watch(file);
		const id=file.connect('changed',changed);
		// thunar_file_reload_idle
		this.files.reloadIdle(file);
		return ()=>{file.disconnect(id);this.files.unwatch(file);};
	}
	fileLaunch(file:ThunarFile,screen:ThunarScreen,startupId:string|null):Promise<void>{
		return this.platform.launchFile(this,file,screen,startupId);
	}
	fileExecute(file:ThunarFile,workingDirectory:string|null,screen:ThunarScreen,inTerminal:boolean,files:readonly string[],startupId:string|null):Promise<void>{
		return this.platform.executeFile(this,file,workingDirectory,screen,inTerminal,files,startupId);
	}
	// thunar_dbus_service_display_app_chooser_dialog: thunar_show_chooser_dialog
	// on the screen (not modal, gtk_widget_show), then the reply; the dialog is
	// built by the topmost window, which answers once it is shown
	async showChooserDialog(screen:ThunarScreen,file:ThunarFile,open:boolean,preselectDefaultCheckbox:boolean,_startupId:string|null):Promise<void>{
		await this.platform.windowRequest(screen,'app-chooser-dialog',{uri:file.uri,open,preselect:preselectDefaultCheckbox,modal:false});
	}
	// thunar_dbus_service_display_file_properties and _show_item_properties:
	// a dialog without the Highlight tab, shown by the topmost window, which
	// answers once the dialog is up (it is not run modally)
	async showPropertiesDialog(screen:ThunarScreen,files:readonly ThunarFile[],_startupId:string|null):Promise<void>{
		await this.platform.windowRequest(screen,'app-properties',{uris:files.map(file=>file.uri)});
	}
	// thunar_dbus_service_display_preferences_dialog: thunar_preferences_dialog_new
	// (NULL), gtk_widget_show and thunar_application_take_window, then the reply;
	// the dialog is built by the topmost window, which answers once it is shown
	async showPreferencesDialog(screen:ThunarScreen,_startupId:string|null):Promise<void>{
		await this.platform.windowRequest(screen,'app-preferences-dialog',{});
	}
	// thunar_application_rename_file: the launcher question and the rename dialog
	// (the "Rename Launcher Options" question for a .desktop file is not ported)
	async renameFile(file:ThunarFile,screen:ThunarScreen,_startupId:string|null):Promise<void>{
		await this.platform.windowRequest(screen,'app-rename-file',{uri:file.uri});
	}
	// thunar_application_create_file and create_file_from_template
	async createFile(parentDirectory:ThunarFile,contentType:string,screen:ThunarScreen,_startupId:string|null):Promise<void>{
		const folder=contentType==='inode/directory';
		const path=parentDirectory.path;
		if(!path)throw new GioError('NOT_SUPPORTED','Operation not supported');
		await this.platform.windowRequest(screen,'app-create-file',{directory:path,folder,name:folder?'New Folder':'New File',title:folder?'Create New Folder':'Create New File'});
	}
	async createFileFromTemplate():Promise<void>{throw notPorted('The create file dialog without a Thunar window (thunar_dialogs_show_create)');}
	// thunar_application_launch: the D-Bus method returns once the job is
	// queued; the job runs on, and its errors go where the progress dialog
	// would show them (thunar_dialogs_show_job_error)
	private launchJob(parent:ThunarParent,title:string,job:()=>Promise<unknown>):void{
		void job().catch(error=>this.platform.showError(parent,error,title));
	}
	// thunar_application_collect_and_launch: TARGET/basename per source, an
	// error for the root node; thunar_application_drop_descendant_files_from_list
	private collectTargets(sources:readonly string[]):string[]{
		const paths=sources.map(source=>localLocation(source).path);
		const kept=paths.filter(path=>!paths.some(other=>other!==path&&path.startsWith(other.replace(/\/+$/,'')+'/')));
		if(kept.some(path=>path==='/'))throw new GioError('INVAL','Invalid argument','g-file-error-quark');
		return kept;
	}
	// thunar_application_copy_to
	async copyTo(screen:ThunarScreen,sources:readonly string[],targets:readonly string[]):Promise<void>{
		if(sources.length!==targets.length)return;
		this.launchJob(screen,'Copying files...',()=>copyTo(this.platform.fs,sources,targets));
	}
	// thunar_application_copy_into
	async copyInto(screen:ThunarScreen,sources:readonly string[],target:string):Promise<void>{
		if(!sources.length)return;
		let list:string[];
		try{list=this.collectTargets(sources);}catch(error){await this.platform.showError(screen,error,'Failed to launch operation');return;}
		this.launchJob(screen,'Copying files to "'+displayName(target)+'"...',()=>copyInto(this.platform.fs,list,target));
	}
	// thunar_application_move_into
	async moveInto(screen:ThunarScreen,sources:readonly string[],target:string):Promise<void>{
		if(!sources.length)return;
		let list:string[];
		try{list=this.collectTargets(sources);}catch(error){await this.platform.showError(screen,error,'Failed to launch operation');return;}
		this.launchJob(screen,'Moving files into "'+displayName(target)+'"...',()=>moveInto(this.platform.fs,list,target));
	}
	// thunar_application_link_into
	async linkInto(screen:ThunarScreen,sources:readonly string[],target:string):Promise<void>{
		if(!sources.length)return;
		let list:string[];
		try{list=this.collectTargets(sources);}catch(error){await this.platform.showError(screen,error,'Failed to launch operation');return;}
		this.launchJob(screen,'Creating symbolic links in "'+displayName(target)+'"...',()=>linkInto(this.platform.fs,list,target));
	}
	// thunar_application_unlink_files: confirmation dialog, then the unlink job
	async unlinkFiles(screen:ThunarParent,files:readonly ThunarFile[]):Promise<void>{
		if(!files.length)return;
		// thunar_application_drop_descendant_files_from_list
		const paths=this.collectTargets(files.map(file=>file.uri));
		if(!await this.confirmFileRemoval(screen,files.filter(file=>paths.includes(localLocation(file.uri).path)),true))return;
		this.launchJob(screen,'Deleting files...',()=>unlinkFiles(this.platform.fs,paths));
	}
	// _thunar_application_confirm_file_removal
	private async confirmFileRemoval(parent:ThunarParent,files:readonly ThunarFile[],willUnlink:boolean):Promise<boolean>{
		let message:string;
		if(files.length===1){
			const basename=files[0].getBasename(),display=files[0].getDisplayName?.()??basename;
			const match=basename===display;
			message=willUnlink
				?(match?'Are you sure that you want to\npermanently delete "'+display+'"?':'Are you sure that you want to\npermanently delete "'+display+'" ('+basename+')?')
				:(match?'Are you sure that you want to\nmove "'+display+'" to trash ?':'Are you sure that you want to\nmove "'+display+'" ('+basename+') to trash ?');
		}else{
			const n=files.length;
			message=willUnlink
				?(n===1?'Are you sure that you want to permanently\ndelete the selected file?':'Are you sure that you want to permanently\ndelete the '+n+' selected files?')
				:(n===1?'Are you sure that you want to\nmove the selected file to trash?':'Are you sure that you want to\nmove the '+n+' selected files to trash?');
		}
		const response=await this.platform.messageDialog(parent,{
			title:'Attention',messageType:'question',text:message,
			...(willUnlink?{secondaryText:'If you delete a file, it is permanently lost.'}:{}),
			buttons:[['_Cancel',-6],[willUnlink?'_Delete':'Move to Trash',-8]],defaultResponse:-8,
		});
		return response===-8;
	}
	// thunar_application_trash_files: an empty list fails its precondition
	// and does nothing; _thunar_io_jobs_trash runs g_file_trash per file
	async trashFiles(screen:ThunarParent,files:readonly ThunarFile[]):Promise<void>{
		if(!files.length)return;
		// `misc-confirm-move-to-trash` asks first (default off)
		if(this.preferences?.getProperty<boolean>('misc-confirm-move-to-trash')&&!await this.confirmFileRemoval(screen,files,false))return;
		const {fs,home,dataHome}=this.platform;
		this.launchJob(screen,'Moving files into the trash...',async()=>{
			for(const file of files)await trashFile(fs,file.uri,home,dataHome);
		});
	}
	// thunar_application_empty_trash
	async emptyTrash(screen:ThunarScreen,_startupId:string|null):Promise<void>{
		const response=await this.platform.messageDialog(screen,{
			title:'Empty Trash',messageType:'question',text:'Remove all files and folders from the Trash?',
			secondaryText:'If you choose to empty the Trash, all items in it will be permanently lost. Please note that you can also delete them separately.',
			buttons:[['_Cancel',-6],['_Empty Trash',-8]],defaultResponse:-8,
		});
		if(response!==-8)return;
		// unlink_stub on trash:///, which needs GVfs: the job fails as in the
		// wasm build, where GIO has no trash backend either
		this.launchJob(screen,'Emptying the Trash...',async()=>{throw new GioError('NOT_SUPPORTED','Operation not supported');});
	}
	quit():void{this.gapp.quit();}
}

// thunar_application_class_init
export function thunarApplicationClass(app:ThunarApplication):GApplicationClass{
	return {
		startup:gapp=>app.startup(gapp),
		shutdown:()=>app.shutdown(),
		// thunar_application_activate is a TODO upstream; overriding the vfunc
		// keeps g_application_real_activate from warning
		activate:()=>undefined,
		handleLocalOptions:gapp=>app.handleLocalOptions(gapp),
		commandLine:(gapp,commandLine)=>app.commandLine(gapp,commandLine),
		dbusRegister:(gapp,bus)=>app.dbusRegister(gapp,bus),
	};
}
