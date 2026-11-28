// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-settings-store.c, and the schema
// of mousepad/org.xfce.mousepad.gschema.xml as a table.
// SPDX-License-Identifier: GPL-2.0-or-later
import {GKeyfileSettingsBackend,GSettings,GSettingsSchemaSource,type KeyfileFileSystem,type SchemaEnums,type SchemaOverrides,type SchemaTableEntry,type Warn} from './gsettings-keyfile';

export const MOUSEPAD_ID='org.xfce.mousepad';
export const MOUSEPAD_ID_LEN=MOUSEPAD_ID.length;
export const MOUSEPAD_NAME='Mousepad';
// mousepad-private.h:48
export const MOUSEPAD_SETTINGS_RELPATH=MOUSEPAD_NAME+'/settings.conf';

// generated from mousepad/org.xfce.mousepad.gschema.xml (653 lines, upstream
// e9b6bebf) in document order; mousepad-settings.test.mjs re-parses the XML
// and checks this table. Defaults and ranges stay GVariant text, parsed by
// GSettingsSchemaSource as glib-compile-schemas parses them.
export const MOUSEPAD_SCHEMA_ENUMS:Record<string,[string,number][]>={
	'org.xfce.mousepad.SessionRestore':[['never',0],['after-a-crash',1],['unsaved-documents',2],['saved-documents',3],['always',4]],
	'org.xfce.mousepad.SmartHomeEnd':[['disabled',0],['before',1],['after',2],['always',3]],
	'org.xfce.mousepad.ToolbarStyle':[['icons',0],['text',1],['both',2],['both-horiz',3]],
	'org.xfce.mousepad.IconSize':[['menu',1],['small-toolbar',2],['large-toolbar',3],['button',4],['dnd',5],['dialog',6]],
	'org.xfce.mousepad.OpeningMode':[['tab',0],['window',1],['mixed',2]],
	'org.xfce.mousepad.ShowInFullscreen':[['auto',0],['no',1],['yes',2]],
};
export const MOUSEPAD_SCHEMAS:SchemaTableEntry[]=[
	{id:'org.xfce.mousepad',path:'/org/xfce/mousepad/',children:[['preferences','org.xfce.mousepad.preferences'],['state','org.xfce.mousepad.state']],keys:[]},
	{id:'org.xfce.mousepad.preferences',path:'/org/xfce/mousepad/preferences/',children:[['file','org.xfce.mousepad.preferences.file'],['view','org.xfce.mousepad.preferences.view'],['window','org.xfce.mousepad.preferences.window']],keys:[]},
	{id:'org.xfce.mousepad.state',path:'/org/xfce/mousepad/state/',children:[['application','org.xfce.mousepad.state.application'],['search','org.xfce.mousepad.state.search'],['window','org.xfce.mousepad.state.window']],keys:[]},
	{id:'org.xfce.mousepad.preferences.file',path:'/org/xfce/mousepad/preferences/file/',children:[],keys:[
		{name:'default-encoding',type:'s',default:"'UTF-8'"},
		{name:'add-last-end-of-line',type:'b',default:'false'},
		{name:'make-backup',type:'b',default:'false'},
		{name:'monitor-changes',type:'b',default:'true'},
		{name:'monitor-disabling-timer',type:'u',default:'500',range:['0','10000']},
		{name:'auto-reload',type:'b',default:'false'},
		{name:'session-restore',type:'s',default:"'after-a-crash'",enum:'org.xfce.mousepad.SessionRestore'},
		{name:'autosave-timer',type:'u',default:'30',range:['0','600']},
	]},
	{id:'org.xfce.mousepad.preferences.view',path:'/org/xfce/mousepad/preferences/view/',children:[['show-whitespace','org.xfce.mousepad.preferences.view.show-whitespace']],keys:[
		{name:'auto-indent',type:'b',default:'false'},
		{name:'font-name',type:'s',default:"'Monospace 10'"},
		{name:'use-default-monospace-font',type:'b',default:'true'},
		{name:'show-whitespace',type:'b',default:'false'},
		{name:'show-line-endings',type:'b',default:'false'},
		{name:'highlight-current-line',type:'b',default:'false'},
		{name:'indent-on-tab',type:'b',default:'true'},
		{name:'indent-width',type:'i',default:'-1',range:['-1','32']},
		{name:'insert-spaces',type:'b',default:'false'},
		{name:'right-margin-position',type:'u',default:'80',range:['1','1000']},
		{name:'show-line-marks',type:'b',default:'false'},
		{name:'show-line-numbers',type:'b',default:'false'},
		{name:'show-right-margin',type:'b',default:'false'},
		{name:'smart-backspace',type:'b',default:'false'},
		{name:'smart-home-end',type:'s',default:"'disabled'",enum:'org.xfce.mousepad.SmartHomeEnd'},
		{name:'tab-width',type:'u',default:'8',range:['1','32']},
		{name:'word-wrap',type:'b',default:'false'},
		{name:'match-braces',type:'b',default:'false'},
		{name:'color-scheme',type:'s',default:"'none'"},
	]},
	{id:'org.xfce.mousepad.preferences.view.show-whitespace',path:'/org/xfce/mousepad/preferences/view/show-whitespace/',children:[],keys:[
		{name:'leading',type:'b',default:'true'},
		{name:'inside',type:'b',default:'true'},
		{name:'trailing',type:'b',default:'true'},
	]},
	{id:'org.xfce.mousepad.preferences.window',path:'/org/xfce/mousepad/preferences/window/',children:[],keys:[
		{name:'toolbar-style',type:'s',default:"'icons'",enum:'org.xfce.mousepad.ToolbarStyle'},
		{name:'toolbar-icon-size',type:'s',default:"'small-toolbar'",enum:'org.xfce.mousepad.IconSize'},
		{name:'always-show-tabs',type:'b',default:'false'},
		{name:'expand-tabs',type:'b',default:'true'},
		{name:'cycle-tabs',type:'b',default:'false'},
		{name:'opening-mode',type:'s',default:"'tab'",enum:'org.xfce.mousepad.OpeningMode'},
		{name:'default-tab-sizes',type:'s',default:"'2,3,4,8'"},
		{name:'path-in-title',type:'b',default:'true'},
		{name:'app-name-in-title',type:'b',default:'true'},
		{name:'recent-menu-items',type:'u',default:'10',range:['0','100']},
		{name:'remember-size',type:'b',default:'true'},
		{name:'remember-position',type:'b',default:'false'},
		{name:'remember-state',type:'b',default:'true'},
		{name:'menubar-visible',type:'b',default:'true'},
		{name:'toolbar-visible',type:'b',default:'false'},
		{name:'statusbar-visible',type:'b',default:'false'},
		{name:'menubar-visible-in-fullscreen',type:'s',default:"'auto'",enum:'org.xfce.mousepad.ShowInFullscreen'},
		{name:'toolbar-visible-in-fullscreen',type:'s',default:"'auto'",enum:'org.xfce.mousepad.ShowInFullscreen'},
		{name:'statusbar-visible-in-fullscreen',type:'s',default:"'auto'",enum:'org.xfce.mousepad.ShowInFullscreen'},
		{name:'old-style-menu',type:'b',default:'true'},
		{name:'client-side-decorations',type:'b',default:'false'},
	]},
	{id:'org.xfce.mousepad.state.application',path:'/org/xfce/mousepad/state/application/',children:[],keys:[
		{name:'enabled-plugins',type:'as',default:'[]'},
		{name:'session',type:'as',default:'[]'},
	]},
	{id:'org.xfce.mousepad.state.search',path:'/org/xfce/mousepad/state/search/',children:[],keys:[
		{name:'direction',type:'u',default:'1',range:['0','1']},
		{name:'wrap-around',type:'b',default:'true'},
		{name:'match-case',type:'b',default:'false'},
		{name:'enable-regex',type:'b',default:'false'},
		{name:'match-whole-word',type:'b',default:'false'},
		{name:'replace-all',type:'b',default:'false'},
		{name:'replace-all-location',type:'u',default:'1',range:['0','2']},
		{name:'highlight-all',type:'b',default:'false'},
		{name:'incremental',type:'b',default:'false'},
		{name:'history-size',type:'u',default:'20',range:['0','100']},
		{name:'search-history',type:'as',default:'[]'},
		{name:'replace-history',type:'as',default:'[]'},
	]},
	{id:'org.xfce.mousepad.state.window',path:'/org/xfce/mousepad/state/window/',children:[],keys:[
		{name:'height',type:'u',default:'480'},
		{name:'width',type:'u',default:'640'},
		{name:'top',type:'u',default:'0'},
		{name:'left',type:'u',default:'0'},
		{name:'maximized',type:'b',default:'false'},
		{name:'fullscreen',type:'b',default:'false'},
	]},
];
// the wasm build's vendor override, 50_vibeos-mousepad.gschema.override
// (wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh): wasm32 GLib polls file
// monitors every 5 s, so own saves need 7000 ms to not show as external
// changes. The JS port uses the same default so both builds agree.
export const VIBEOS_MOUSEPAD_OVERRIDES:SchemaOverrides={
	'org.xfce.mousepad.preferences.file':{'monitor-disabling-timer':'7000'},
};
// the wasm build installs no plugin schema: the shortcuts plugin has none and
// gspell is not built, so add_root for a plugin finds nothing unless the
// caller passes the plugin's table in extraSchemas
export const mousepadSchemaSource=(overrides:SchemaOverrides=VIBEOS_MOUSEPAD_OVERRIDES,extraSchemas:SchemaTableEntry[]=[],extraEnums:SchemaEnums={}):GSettingsSchemaSource=>
	new GSettingsSchemaSource([...MOUSEPAD_SCHEMAS,...extraSchemas],{...MOUSEPAD_SCHEMA_ENUMS,...extraEnums},overrides);

interface MousepadSettingKey {name:string;settings:GSettings}
export interface MousepadSettingsStoreOptions {
	fs:KeyfileFileSystem;
	// g_get_user_config_dir (): $XDG_CONFIG_HOME, else ~/.config
	configDir:string;
	// replaces GSETTINGS_SCHEMA_DIR, which mousepad_settings_store_update_env sets in C
	schemaSource?:GSettingsSchemaSource;
	defaultsDir?:string;
	warn?:Warn;
}

export class MousepadSettingsStore {
	backend:GKeyfileSettingsBackend;
	roots:GSettings[]=[];
	keys=new Map<string,MousepadSettingKey>();
	readonly source:GSettingsSchemaSource;
	private readonly warn:Warn;
	private constructor(backend:GKeyfileSettingsBackend,source:GSettingsSchemaSource,warn:Warn){
		this.backend=backend;
		this.source=source;
		this.warn=warn;
	}
	// mousepad_settings_store_new (); the init function reads the file, so it is async here
	static async create(options:MousepadSettingsStoreOptions):Promise<MousepadSettingsStore>{
		const warn=options.warn??console.warn;
		const confFile=options.configDir.replace(/\/+$/,'')+'/'+MOUSEPAD_SETTINGS_RELPATH;
		const backend=await GKeyfileSettingsBackend.create(options.fs,confFile,'/',null,{defaultsDir:options.defaultsDir,warn});
		const self=new MousepadSettingsStore(backend,options.schemaSource??mousepadSchemaSource(),warn);
		self.addRoot(MOUSEPAD_ID);
		return self;
	}
	private addKey(setting:string,keyName:string,settings:GSettings):void{
		this.keys.set(setting,{name:keyName,settings});
	}
	private addSettings(schemaId:string,settings:GSettings):void{
		// map each key's setting name to its GSettings
		const schema=this.source.lookup(schemaId,true)!;
		const prefix=schemaId.slice(MOUSEPAD_ID_LEN+1);
		for(const key of schema.listKeys())this.addKey(prefix+'.'+key,key,settings);
		// then the child schemas
		for(const child of schema.listChildren()){
			this.addSettings(schemaId+'.'+child,settings.getChild(child));
		}
	}
	addRoot(schemaId:string):void{
		const schema=this.source.lookup(schemaId,true);
		// exit silently if no schema is found: plugins may have settings or not
		if(schema==null)return;
		const root=new GSettings(schema,this.backend,null,this.warn);
		this.roots.unshift(root);
		this.addSettings(schemaId,root);
	}
	lookupKeyName(setting:string):string|null{
		return this.keys.get(setting)?.name??null;
	}
	lookupSettings(setting:string):GSettings|null{
		return this.keys.get(setting)?.settings??null;
	}
	lookup(setting:string):MousepadSettingKey|null{
		return this.keys.get(setting)??null;
	}
	finalize():void{
		for(const key of this.keys.values())key.settings.dispose();
		for(const root of this.roots)root.dispose();
		this.backend.dispose();
		this.roots=[];
		this.keys.clear();
	}
}
