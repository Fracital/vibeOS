// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-application.c and main.c.
// SPDX-License-Identifier: GPL-2.0-or-later
// GtkApplication org.xfce.mousepad: option entries, handle_local_options,
// command_line, activate, open, the opening modes and action_quit. The
// GApplication D-Bus side (unique instance, remote command line, actions)
// is src/vgtk/platform/gapplication.ts. The setting actions and the
// preferences dialog action are translated; session restore, plugin
// loading and accels are not, and their option paths say so instead of
// faking them.
import {MousepadDocument} from './mousepad-document';
import {MousepadWindow,type CloseDocument} from './mousepad-window';
import type {GApplication,GApplicationClass,GApplicationCommandLine,PlatformData} from '../../vgtk/platform/gapplication';
import {lookupPlatformData,readBytestring} from '../../vgtk/platform/gapplication';
import type {GActionEntry,GSimpleAction,GSimpleActionGroup,GVariant} from '../../vgtk/platform/gaction';
import {MOUSEPAD_SETTING,G_CONNECT_SWAPPED,mousepadSettingConnect,mousepadSettingDisconnect,mousepadSettingGetStrv,mousepadSettingGetVariant,mousepadSettingSetBoolean,mousepadSettingSetStrv,mousepadSettingSetVariant} from './mousepad-settings';
import {MOUSEPAD_PLUGIN_PROVIDERS} from './mousepad-prefs-dialog-ui';

export const MOUSEPAD_ID='org.xfce.mousepad';
export const MOUSEPAD_NAME='Mousepad';
export const VERSION_FULL='0.7.0';
// meson.build copyright_year of e9b6bebf
export const COPYRIGHT_YEAR='2026';
// meson.build: https://gitlab.xfce.org/<namespace>/<project>/-/issues
export const PACKAGE_BUGREPORT='https://gitlab.xfce.org/apps/mousepad/-/issues';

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
	// mousepad_application_action_preferences: create the one dialog if
	// there is none, make it transient for window (none when undefined) and
	// present it. response runs when the user closes it.
	presentPreferences?(window:MousepadWindow|undefined,response:()=>void):Promise<void>;
	// gtk_widget_destroy (application->prefs_dialog) in shutdown
	destroyPreferences?():Promise<void>;
}

// GtkSourceSpaceLocationFlags
export const GTK_SOURCE_SPACE_LOCATION_LEADING=1<<0,GTK_SOURCE_SPACE_LOCATION_INSIDE_TEXT=1<<1,GTK_SOURCE_SPACE_LOCATION_TRAILING=1<<2;
export const GTK_SOURCE_SPACE_LOCATION_ALL=GTK_SOURCE_SPACE_LOCATION_LEADING|GTK_SOURCE_SPACE_LOCATION_INSIDE_TEXT|GTK_SOURCE_SPACE_LOCATION_TRAILING;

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
	// application->prefs_dialog != NULL and prefs_dialog_standalone
	prefsDialog=false;
	prefsDialogStandalone=false;
	// the "space-location" property, GTK_SOURCE_SPACE_LOCATION_ALL by default
	spaceLocationFlags=GTK_SOURCE_SPACE_LOCATION_ALL;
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

// mousepad_action_get_state_boolean
const stateBoolean=(action:GSimpleAction)=>action.state?.value===true;
const FALSE:GVariant={signature:'b',value:false};

// mousepad_application_toggle_activate: save the setting, the action state
// follows from mousepad_application_action_update
function toggleActivate(action:GSimpleAction):void{
	mousepadSettingSetBoolean(action.name,!stateBoolean(action));
}
// mousepad_application_radio_activate
function radioActivate(action:GSimpleAction,parameter:GVariant|null):void{
	if(parameter)mousepadSettingSetVariant(action.name,parameter);
}
const toggle=(name:string,changeState?:GActionEntry['changeState']):GActionEntry=>({name,activate:toggleActivate,state:FALSE,...(changeState?{changeState}:{})});

// dialog_actions, menubar_actions and whitespace_actions, in this order
// (setting_actions); the action name is the setting name
export const MOUSEPAD_DIALOG_ACTIONS:readonly string[]=[
	// "View" tab
	MOUSEPAD_SETTING.SHOW_LINE_NUMBERS,MOUSEPAD_SETTING.SHOW_WHITESPACE,MOUSEPAD_SETTING.SHOW_LINE_ENDINGS,
	MOUSEPAD_SETTING.SHOW_RIGHT_MARGIN,MOUSEPAD_SETTING.HIGHLIGHT_CURRENT_LINE,MOUSEPAD_SETTING.MATCH_BRACES,
	MOUSEPAD_SETTING.WORD_WRAP,MOUSEPAD_SETTING.USE_DEFAULT_FONT,MOUSEPAD_SETTING.COLOR_SCHEME,
	// "Editor" tab
	MOUSEPAD_SETTING.INSERT_SPACES,MOUSEPAD_SETTING.AUTO_INDENT,MOUSEPAD_SETTING.INDENT_ON_TAB,MOUSEPAD_SETTING.SMART_BACKSPACE,
	// "Window" tab
	MOUSEPAD_SETTING.CLIENT_SIDE_DECORATIONS,MOUSEPAD_SETTING.PATH_IN_TITLE,MOUSEPAD_SETTING.APP_NAME_IN_TITLE,
	MOUSEPAD_SETTING.REMEMBER_SIZE,MOUSEPAD_SETTING.REMEMBER_POSITION,MOUSEPAD_SETTING.REMEMBER_STATE,
	MOUSEPAD_SETTING.TOOLBAR_VISIBLE,MOUSEPAD_SETTING.ALWAYS_SHOW_TABS,MOUSEPAD_SETTING.EXPAND_TABS,MOUSEPAD_SETTING.CYCLE_TABS,
	// "File" tab
	MOUSEPAD_SETTING.ADD_LAST_EOL,MOUSEPAD_SETTING.MAKE_BACKUP,MOUSEPAD_SETTING.MONITOR_CHANGES,MOUSEPAD_SETTING.AUTO_RELOAD,
];
const MENUBAR_ACTIONS=[MOUSEPAD_SETTING.SEARCH_INCREMENTAL,MOUSEPAD_SETTING.SEARCH_HIGHLIGHT_ALL];
const WHITESPACE_ACTIONS=[MOUSEPAD_SETTING.SHOW_WHITESPACE_LEADING,MOUSEPAD_SETTING.SHOW_WHITESPACE_INSIDE,MOUSEPAD_SETTING.SHOW_WHITESPACE_TRAILING];

// The setting actions of mousepad_application_startup: add them, keep each
// state in sync with its setting and initialize it. Returns the disconnect
// that g_signal_connect_object does when the application is finalized.
export function mousepadApplicationAddSettingActions(app:MousepadApplication,actions:GSimpleActionGroup):()=>void{
	// mousepad_application_action_whitespace: done once here, then every view
	// takes its space location flags from the application
	const whitespace=(action:GSimpleAction,state:GVariant)=>{
		action.setState(state);
		const flag=1<<WHITESPACE_ACTIONS.indexOf(action.name as typeof WHITESPACE_ACTIONS[number]);
		app.spaceLocationFlags=state.value===true?app.spaceLocationFlags|flag:app.spaceLocationFlags&~flag;
	};
	const entries:GActionEntry[]=[
		...MOUSEPAD_DIALOG_ACTIONS.map(name=>name===MOUSEPAD_SETTING.COLOR_SCHEME?{name,activate:radioActivate,parameterType:'s',state:{signature:'s',value:'none'}}:toggle(name)),
		...MENUBAR_ACTIONS.map(name=>toggle(name)),
		...WHITESPACE_ACTIONS.map(name=>toggle(name,whitespace)),
	];
	actions.addActionEntries(entries);
	// mousepad_application_action_update: the setting name is the action name
	const handlers:[string,(a:unknown,key:string)=>void][]=[];
	for(const {name} of entries){
		const sync=()=>{
			const state=mousepadSettingGetVariant(name);
			if(state)void actions.changeActionState(name,state);
		};
		const handler=(_app:unknown,_key:string)=>sync();
		mousepadSettingConnect(name,handler,app,G_CONNECT_SWAPPED);
		handlers.push([name,handler]);
		sync();
	}
	return ()=>{for(const [name,handler] of handlers)mousepadSettingDisconnect(name,handler,app);};
}

// The provider part of mousepad_application_load_plugins: one stateful
// action per plugin, kept in sync with the enabled-plugins setting. The
// wasm build links the shortcuts plugin in; this port has its action and
// setting, not the plugin itself (no XfceShortcutsEditor port).
export function mousepadApplicationAddPluginActions(app:MousepadApplication,actions:GSimpleActionGroup):()=>void{
	const disconnects:(()=>void)[]=[];
	for(const provider of MOUSEPAD_PLUGIN_PROVIDERS){
		const plugins=mousepadSettingGetStrv(MOUSEPAD_SETTING.ENABLED_PLUGINS)??[];
		// mousepad_application_plugin_activate
		const [action]=actions.addActionEntries([{name:provider.name,state:FALSE,activate:a=>{
			const enabled=!stateBoolean(a);
			const list=mousepadSettingGetStrv(MOUSEPAD_SETTING.ENABLED_PLUGINS)??[];
			const contained=list.includes(a.name);
			let needUpdate=false;
			if(enabled&&!contained){needUpdate=true;list.push(a.name);}
			else if(!enabled&&contained){needUpdate=true;list.splice(list.indexOf(a.name),1);}
			if(needUpdate)mousepadSettingSetStrv(MOUSEPAD_SETTING.ENABLED_PLUGINS,list);
		}}]);
		// mousepad_application_plugin_update, for this provider
		const update=()=>{
			const contained=(mousepadSettingGetStrv(MOUSEPAD_SETTING.ENABLED_PLUGINS)??[]).includes(action.name);
			const enabled=stateBoolean(action);
			if(enabled!==contained)void action.changeState({signature:'b',value:!enabled});
		};
		mousepadSettingConnect(MOUSEPAD_SETTING.ENABLED_PLUGINS,update,app,G_CONNECT_SWAPPED);
		disconnects.push(()=>mousepadSettingDisconnect(MOUSEPAD_SETTING.ENABLED_PLUGINS,update,app));
		if(plugins.includes(provider.name))action.setState({signature:'b',value:true});
	}
	return ()=>{for(const disconnect of disconnects)disconnect();};
}

// The GApplicationClass of MousepadApplication. Encoding lookups come from
// the host (mousepad-encoding.c); without them --encoding and
// --list-encodings fail as an unknown encoding would.
export function mousepadApplicationClass(app:MousepadApplication,host:MousepadWindowHost,actions:GSimpleActionGroup,setNonUnique:(gapp:GApplication)=>void):GApplicationClass{
	// mousepad_application_get_window_for_files
	const windowForFiles=async()=>(app.openingMode===TAB?app.activeWindow:undefined)??await host.createWindow();
	// mousepad_application_prefs_dialog_standalone: drop the use count that
	// --preferences took, if it took one
	const prefsDialogStandalone=(gapp:GApplication)=>{
		if(app.prefsDialogStandalone){gapp.release();app.prefsDialogStandalone=false;}
	};
	let disconnectSettings:(()=>void)|undefined;
	return {
		startup(gapp){
			// load plugins (their actions; see mousepadApplicationAddPluginActions)
			const plugins=mousepadApplicationAddPluginActions(app,actions);
			// stateless_actions
			actions.addActionEntries([
				// mousepad_application_action_preferences
				{name:'preferences',activate:async()=>{
					app.prefsDialog=true;
					await host.presentPreferences?.(app.activeWindow,()=>{
						// mousepad_application_prefs_dialog_response
						app.prefsDialog=false;
						prefsDialogStandalone(gapp);
					});
				}},
				// mousepad_application_action_quit: close every window, stop at the
				// first one the user keeps; the last window's release ends the run
				{name:'quit',activate:async()=>{
					app.quitting=true;
					try{for(const window of [...app.windows])if(!await host.closeWindow(window))break;}
					finally{app.quitting=false;}
					prefsDialogStandalone(gapp);
				}},
			]);
			const settings=mousepadApplicationAddSettingActions(app,actions);
			disconnectSettings=()=>{plugins();settings();};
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
			// see if the prefs dialog is to be opened
			if(option(options,'preferences')){
				await gapp.activateAction('preferences',null);
				// increase application use count to keep the prefs dialog alive
				if(!app.prefsDialogStandalone){
					gapp.hold();
					app.prefsDialogStandalone=true;
				}
				return 0;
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
				const uris=filenames.map(name=>cmdline.createFileForArg(name));
				const files=uris.map(uri=>({path:uriToPath(uri),encoding:app.encoding,userSetEncoding,userSetCursor,line:app.line,column:app.column}));
				pendingOpen=files;
				await gapp.open(uris,'');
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
		// mousepad_application_shutdown
		async shutdown(){
			if(app.prefsDialog){app.prefsDialog=false;await host.destroyPreferences?.();}
			app.dispose();
			disconnectSettings?.();disconnectSettings=undefined;
		},
	};
	// g_application_open carries GFiles; the per-file user-set flags
	// travel as object data in C, here beside the call
	var pendingOpen:OpenRequest[]|undefined;
}
// g_file_get_path for the file:// URIs createFileForArg produces
export function uriToPath(uri:string):string{
	if(!uri.startsWith('file://'))throw Error('Mousepad can only open local files: '+uri);
	const raw=uri.replace(/^file:\/\/(?:localhost)?/i,'');
	try{return decodeURIComponent(raw);}catch{return raw;}
}
