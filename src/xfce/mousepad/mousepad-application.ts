// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-application.c and main.c.
// SPDX-License-Identifier: GPL-2.0-or-later
// GtkApplication org.xfce.mousepad: option entries, handle_local_options,
// command_line, activate, open, the opening modes and action_quit. The
// GApplication D-Bus side (unique instance, remote command line, actions)
// is src/vgtk/platform/gapplication.ts. Settings default to their schema
// values until the settings store (mousepad-settings-store.c) is ported;
// session restore, plugins, accels and the preferences dialog are not
// translated and their option paths say so instead of faking them.
import {MousepadDocument} from './mousepad-document';
import {MousepadWindow,type CloseDocument} from './mousepad-window';
import type {GApplication,GApplicationClass,GApplicationCommandLine,PlatformData} from '../../vgtk/platform/gapplication';
import {lookupPlatformData,readBytestring} from '../../vgtk/platform/gapplication';
import type {GSimpleActionGroup} from '../../vgtk/platform/gaction';

export const MOUSEPAD_ID='org.xfce.mousepad';
export const MOUSEPAD_NAME='Mousepad';
export const VERSION_FULL='0.7.0';
export const COPYRIGHT_YEAR='2025';
export const PACKAGE_BUGREPORT='https://gitlab.xfce.org/apps/mousepad';

// opening mode provided on the command line
export const TAB=0,WINDOW=1,MIXED=2;
export type OpeningMode=typeof TAB|typeof WINDOW|typeof MIXED;
const openingModes:Record<string,OpeningMode>={tab:TAB,window:WINDOW,mixed:MIXED};

// option_entries plus the opening-mode option added in mousepad_application_init
export interface MousepadOptionEntry {longName:string;shortName:string;arg:'none'|'int'|'string'|'filename-array'|'callback-optional';description?:string;argDescription?:string;flags?:number}
export const optionEntries:readonly MousepadOptionEntry[]=[
	{longName:'opening-mode',shortName:'o',arg:'string',description:'File opening mode: "tab", "window" or "mixed" (open tabs in a new window)',argDescription:'MODE'},
	{longName:'encoding',shortName:'e',arg:'callback-optional',description:'Encoding to be used to open files (leave empty to open files in the encoding dialog)',argDescription:'ENCODING'},
	{longName:'list-encodings',shortName:'',arg:'none',description:'Display a list of possible encodings to open files'},
	{longName:'line',shortName:'l',arg:'int',description:'Line number the cursor to position to (LINE > 0 from top, LINE < 0 from bottom)',argDescription:'LINE'},
	{longName:'column',shortName:'c',arg:'int',description:'Column number the cursor to position to (COLUMN >= 0 from start, COLUMN < 0 from end)',argDescription:'COLUMN'},
	{longName:'preferences',shortName:'',arg:'none',description:'Open the preferences dialog'},
	{longName:'disable-server',shortName:'',arg:'none',description:'Do not register with the D-BUS session message bus'},
	{longName:'quit',shortName:'q',arg:'none',description:'Quit a running Mousepad primary instance'},
	{longName:'version',shortName:'v',arg:'none',description:'Print version information and exit'},
	{longName:'',shortName:'',arg:'filename-array',argDescription:'[FILES...]'},
];

export interface OpenRequest {path:string;encoding:number;userSetEncoding:boolean;userSetCursor:boolean;line:number;column:number;mustExist?:boolean}
// The window and file side the application drives: mousepad-window.c and
// the view host. Each returns what its C counterpart returns.
export interface MousepadWindowHost {
	createWindow():Promise<MousepadWindow>;
	// mousepad_window_open_files: number of files opened, negative on error
	openFiles(window:MousepadWindow,files:readonly OpenRequest[]):Promise<number>;
	newDocument(window:MousepadWindow):Promise<void>;
	present(window:MousepadWindow):Promise<void>;
	destroy(window:MousepadWindow):Promise<void>;
	// win.file.close-window: false when the user cancels a save prompt
	closeWindow(window:MousepadWindow):Promise<boolean>;
	listEncodings?():readonly string[];
	defaultEncoding?():number;
	findEncoding?(charset:string):number;
}

export class MousepadApplication{
	readonly windows:MousepadWindow[]=[];
	private nextId=1;
	private untitled=0;
	quitting=false;
	openingMode:OpeningMode=TAB;
	encoding=0;
	line=0;
	column=0;
	userSetEncoding=false;
	// mousepad-settings: schema defaults until the settings store is ported
	settingOpeningMode:OpeningMode=TAB;
	constructor(private readonly saveSession:()=>void=()=>{}){}
	// gtk_application_get_active_window: the most recently focused window
	get activeWindow():MousepadWindow|undefined{return this.windows[0];}
	focusWindow(window:MousepadWindow):void{const i=this.windows.indexOf(window);if(i>0){this.windows.splice(i,1);this.windows.unshift(window);}}
	createWindow(close:CloseDocument):MousepadWindow{
		const window=new MousepadWindow(close,()=>{const i=this.windows.indexOf(window);if(i>=0)this.windows.splice(i,1);});
		this.windows.unshift(window);return window;
	}
	createDocument(path:string|null=null,text=''):MousepadDocument{return new MousepadDocument(this.nextId++,path?0:++this.untitled,path,text);}
	async actionQuit():Promise<boolean>{
		this.quitting=true;
		for(const window of [...this.windows]){
			// Equivalent to g_object_ref(close) before activation in 231192f.
			const close=window.lookupCloseAction();
			if(!close)continue;
			await close.activate();
			if(!close.getState()){
				this.quitting=false;this.saveSession();return false;
			}
		}
		return true;
	}
	dispose():void{for(const window of [...this.windows])window.destroy();}
}

const option=(options:PlatformData,key:string)=>lookupPlatformData(options,key);

// The GApplicationClass of MousepadApplication. Encoding lookups come from
// the host (mousepad-encoding.c); without them --encoding and
// --list-encodings fail as an unknown encoding would.
export function mousepadApplicationClass(app:MousepadApplication,host:MousepadWindowHost,actions:GSimpleActionGroup,setNonUnique:(gapp:GApplication)=>void):GApplicationClass{
	// mousepad_application_get_window_for_files
	const windowForFiles=async()=>(app.openingMode===TAB?app.activeWindow:undefined)??await host.createWindow();
	return {
		startup(gapp){
			// stateless_actions; preferences has no dialog in this port yet
			// mousepad_application_action_quit: close every window, stop at the
			// first one the user keeps; the last window's release ends the run
			actions.addActionEntries([{name:'quit',activate:async()=>{
				app.quitting=true;
				try{for(const window of [...app.windows])if(!await host.closeWindow(window))return;}
				finally{app.quitting=false;}
			}}]);
			app.encoding=host.defaultEncoding?.()??0;
		},
		// mousepad_application_handle_local_options
		async handleLocalOptions(gapp,options){
			const out=gapp.environment.output;
			if(option(options,'version')){
				await out.stdout(MOUSEPAD_NAME+' '+VERSION_FULL+'\n\n');
				await out.stdout('Copyright (C) 2005-'+COPYRIGHT_YEAR+'\n');
				await out.stdout('\tThe Mousepad developers. All rights reserved.\n\n');
				await out.stdout('Please report bugs to <'+PACKAGE_BUGREPORT+'>.');
				await out.stdout('\n');
				return 0;
			}
			if(option(options,'list-encodings')){
				const list=host.listEncodings?.();
				if(!list)throw Error('Mousepad encoding table is not available');
				for(const charset of list)await out.stdout(charset+'\n');
				return 0;
			}
			if(option(options,'quit')){
				try{await gapp.register();}
				catch(error){await out.stderr((error instanceof Error?error.message:String(error))+'\n');return 1;}
				if(!gapp.isRemote){await out.stderr('Failed to find a running Mousepad primary instance\n');return 1;}
				gapp.activateAction('quit',null);
				return 0;
			}
			if(option(options,'disable-server'))setNonUnique(gapp);
			// transfer encoding from remote to primary instance via the options dictionary
			options.push(['encoding',{signature:'u',value:app.encoding}],['user-set-encoding',{signature:'b',value:app.userSetEncoding}]);
			return -1;
		},
		// mousepad_application_command_line
		async commandLine(gapp,cmdline:GApplicationCommandLine){
			const options=cmdline.getOptionsDict();
			if(option(options,'preferences')){
				await cmdline.printerr('Mousepad: the preferences dialog is not available in this build\n');
				return 1;
			}
			const encoding=option(options,'encoding');if(encoding)app.encoding=Number(encoding.value);
			const userSetEncoding=!!option(options,'user-set-encoding')?.value;
			const mode=option(options,'opening-mode');
			if(mode){
				const name=String(mode.value);
				if(Object.hasOwn(openingModes,name))app.openingMode=openingModes[name];
				else{app.openingMode=app.settingOpeningMode;await cmdline.printerr("Invalid opening mode '"+name+"': ignored\n");}
			}else app.openingMode=app.settingOpeningMode;
			let userSetCursor=false;
			const line=option(options,'line');
			if(!line)app.line=0;
			else{
				userSetCursor=true;app.line=Number(line.value);
				// for user line starts from 1 but for gtk line starts from 0
				if(app.line>0)--app.line;
			}
			const column=option(options,'column');
			if(!column)app.column=0;else{userSetCursor=true;app.column=Number(column.value);}
			const remaining=option(options,'');
			const filenames=remaining?(remaining.value as unknown[]).map(readBytestring):[];
			if(filenames.length){
				const files=filenames.map(name=>({path:uriToPath(cmdline.createFileForArg(name)),encoding:app.encoding,userSetEncoding,userSetCursor,line:app.line,column:app.column}));
				pendingOpen=files;
				await gapp.open(files.map(file=>'file://'+file.path),'');
			}else await gapp.activate();
			// restore opening mode from the settings if it was overridden from the command line
			app.openingMode=app.settingOpeningMode;
			return 0;
		},
		// mousepad_application_activate
		async activate(){
			const window=await windowForFiles();
			await host.newDocument(window);
			await host.present(window);
		},
		// mousepad_application_open
		async open(_gapp,uris){
			const files=pendingOpen??uris.map(uri=>({path:uriToPath(uri),encoding:app.encoding,userSetEncoding:false,userSetCursor:false,line:app.line,column:app.column}));
			pendingOpen=undefined;
			if(app.openingMode!==WINDOW){
				const window=await windowForFiles();
				const opened=await host.openFiles(window,files);
				if(opened>0)await host.present(window);
				else if(opened<0&&app.windows.includes(window)&&!window.documents.length)await host.destroy(window);
				return;
			}
			for(const file of files){
				const window=await host.createWindow();
				const opened=await host.openFiles(window,[file]);
				if(opened>0)await host.present(window);
				else if(app.windows.includes(window))await host.destroy(window);
			}
		},
		shutdown(){app.dispose();},
	};
	// g_application_open carries GFiles; the per-file user-set flags
	// travel as object data in C, here beside the call
	var pendingOpen:OpenRequest[]|undefined;
}
// g_file_get_path for the file:// URIs createFileForArg produces
export function uriToPath(uri:string):string{
	if(!uri.startsWith('file://'))throw Error('Mousepad can only open local files: '+uri);
	return decodeURIComponent(uri.slice('file://'.length));
}
