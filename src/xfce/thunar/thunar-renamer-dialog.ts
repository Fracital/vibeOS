// Thunar 4.21.7 c5787ce8, thunar/thunar-renamer-dialog.c (worker side):
// thunar_renamer_dialog_init's renamer and renamerrc setup, _response,
// _save, _help, the actions (add files, remove files, clear), the name
// column sort, _selection_changed, _row_activated, the geometry timer and
// thunar_show_renamer_dialog.
// Copyright (c) 2005-2007 Benedikt Meurer <benny@xfce.org>
// Copyright (c) 2009 Jannis Pohlmann <jannis@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The dialog keeps the model, the renamers and the progress; it sends the
// widget state to thunar-renamer-dialog.view.ts, which builds the GtkDialog.
// gtk_dialog_run of the progress error dialog and of the help questions go
// to the view as "renamer-ask" requests.
import type { CloneValue, ProgramMessage } from '../../vgtk/shell';
import type { IconLookup } from '../../vgtk/platform/types';
import type { GuestFileEntry } from '../../vgtk/platform/choosers';
import { XfceRcConfig, type RcEnv, type RcFiles } from '../libxfce4ui/xfce-rc';
import { showHelp, type HelpHost, type XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs';
import type { AppMessageDialogSpec } from './thunar-dialogs.view';
import { GioError, compareByName as compareByNameImpl, type ThunarFile, type ThunarFileCache } from './thunar-file';
import { renameFile } from './thunar-io-jobs';
import type { ThunarPreferences } from './thunar-preferences';
import type { ThunarxRenamer, RenamerValue } from './thunarx-renamer';
import { ThunarSbrProvider } from './thunar-sbr-provider';
import { ThunarRenamerModel, renamerModeValues, THUNAR_RENAMER_MODE_BOTH, GTK_SORT_ASCENDING, GTK_SORT_DESCENDING } from './thunar-renamer-model';
import { ThunarRenamerProgress } from './thunar-renamer-progress';
import { renamerPairNew, type ThunarRenamerPair } from './thunar-renamer-pair';

// GtkResponseType
export const GTK_RESPONSE_DELETE_EVENT=-4,GTK_RESPONSE_APPLY=-10;
// THUNAR_RENAMER_ACTION_* icons and the help button image
export const RENAMER_ICONS:readonly [string,number][]=[['list-add',16],['list-remove',16],['edit-clear',16],['help-about',16],['help-browser',16],['document-properties',16],['dialog-error',48]];

export interface RenamerDialogRenamer {
	typeName:string;name:string;
	props:Record<string,RenamerValue>;
	// the "error" style class of thunar_sbr_number_renamer_update and
	// thunar_sbr_remove_renamer_update
	invalid:boolean;
	// gtk_widget_set_sensitive (button, utf8_regexp_supported)
	regexpSupported:boolean;
}
export interface RenamerDialogRow {id:number;oldName:string;newName:string;conflict:boolean;iconUrl:string}
export interface RenamerDialogState {
	title:string;standalone:boolean;
	width:number;height:number;maximized:boolean;
	renamers:RenamerDialogRenamer[];active:number;
	mode:number;modes:string[];
	rows:RenamerDialogRow[];canRename:boolean;
	sortIndicator:boolean;sortOrder:number;
	progress:{visible:boolean;text:string;fraction:number};
	iconUrls:Record<string,string>;
	// the "current-directory" the Add Files chooser starts in
	currentFolder:string|null;
}
// a dialog the view runs modally and answers
export type RenamerAsk=
	|{kind:'message';spec:AppMessageDialogSpec}
	|{kind:'xfce';spec:XfceMessageDialogSpec;icons:Record<string,string>};

export interface RenamerDialogServices {
	files:ThunarFileCache;
	preferences:ThunarPreferences;
	icons:IconLookup;
	scale():number;
	env:RcEnv&Readonly<Record<string,string|undefined>>;
	// XfceRc file access in the guest, for Thunar/renamerrc and help.rc
	rc:RcFiles;
	// the file icon of the Name column (ThunarIconRenderer, size 16)
	fileIcon(file:ThunarFile):Promise<string|undefined>;
	// thunar_file_rename, with the XDG special folder update
	rename(file:ThunarFile,name:string):Promise<void>;
	// the folder listing the Add Files chooser shows
	listFolder(path:string):Promise<GuestFileEntry[]>;
	// thunar_action_manager_action_properties and
	// thunar_action_manager_activate_selected_files (OPEN_AS_NEW_WINDOW)
	properties(files:ThunarFile[]):void|Promise<void>;
	activate(files:ThunarFile[]):void|Promise<void>;
	// the parts of the help host that need the guest
	help:Pick<HelpHost,'isExecutable'|'spawn'|'showUri'>;
}
export type RenamerSend=(type:'open'|'state'|'props'|'ask'|'folder'|'destroy',payload?:CloneValue)=>void;

// thunar_file_rename (file, name, NULL, FALSE) as the progress calls it:
// g_local_file_set_display_name lstats the target first, so an existing
// name (the file's own name included) fails with this G_IO_ERROR_EXISTS
const EXISTS_MESSAGE='Can\u2019t rename file, filename already exists';
export async function renamerFileRename(files:ThunarFileCache,file:ThunarFile,name:string,updateSpecialDir?:(oldPath:string,newPath:string)=>Promise<void>):Promise<void>{
	if(file.getBasename()===name)throw new GioError('EXISTS',EXISTS_MESSAGE);
	try{await renameFile(files,file,name,undefined,undefined,updateSpecialDir)}
	catch(error){
		if(error instanceof GioError&&error.code==='EXISTS')throw new GioError('EXISTS',EXISTS_MESSAGE);
		throw error;
	}
}

// trd_renamer_compare: g_utf8_collate is wcscoll on musl, code point order
const collate=(a:string,b:string)=>{
	const x=Array.from(a,c=>c.codePointAt(0)!),y=Array.from(b,c=>c.codePointAt(0)!);
	for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];
	return x.length-y.length;
};

// ThunarRenamerDialog
export class ThunarRenamerDialog {
	private readonly services:RenamerDialogServices;
	private readonly send:RenamerSend;
	readonly model:ThunarRenamerModel;
	private readonly progress:ThunarRenamerProgress<ThunarFile>;
	private renamers:ThunarxRenamer[]=[];
	private readonly renamerSignals:[ThunarxRenamer,number][]=[];
	// the values the view last showed, so its own edits are not echoed back
	private readonly viewValues=new Map<ThunarxRenamer,Map<string,RenamerValue>>();
	private currentDirectory:ThunarFile|null=null;
	private selectedFiles:ThunarFile[]=[];
	private standalone=false;
	private title='Rename Multiple Files';
	private sortIndicator=false;
	private sortOrder=GTK_SORT_ASCENDING;
	private progressState={visible:false,text:'',fraction:0};
	private readonly iconUrls:Record<string,string>={};
	private readonly rowIcons=new Map<number,string>();
	private readonly asks=new Map<number,{resolve:(response:number)=>void;toggled?:(active:boolean)=>void}>();
	private askSerial=0;
	private publishQueued=false;
	private opened=false;
	private disposed=false;
	private geometryTimer?:ReturnType<typeof setTimeout>;
	private width:number;
	private height:number;
	private maximized:boolean;
	constructor(services:RenamerDialogServices,send:RenamerSend){
		this.services=services;this.send=send;
		// allocate a new bulk rename model
		this.model=new ThunarRenamerModel({
			watch:file=>services.files.watch(file as ThunarFile),
			unwatch:file=>services.files.unwatch(file as ThunarFile),
			compareByName:(a,b)=>this.compareByName(a as ThunarFile,b as ThunarFile),
		});
		this.model.connect('rows-changed',()=>this.queuePublish());
		this.model.connect('notify::can-rename',()=>this.queuePublish());
		this.progress=new ThunarRenamerProgress<ThunarFile>({
			rename:(file,name)=>services.rename(file,name),
			compare:(a,b)=>this.compareByName(a,b),
			progress:(text,fraction)=>{this.progressState={...this.progressState,text,fraction};this.queuePublish()},
			ask:async spec=>(await this.ask({kind:'message',spec})),
		});
		// initialize the dialog from the preferences
		const prefs=services.preferences;
		this.width=prefs.getProperty<number>('last-renamer-dialog-width');
		this.height=prefs.getProperty<number>('last-renamer-dialog-height');
		this.maximized=prefs.getProperty<boolean>('last-renamer-dialog-maximized');
	}
	// thunar_file_compare_by_name with the cached smart-sort preference
	private compareByName(a:ThunarFile,b:ThunarFile):number{
		return compareByNameImpl(a,b,true,this.services.preferences.getProperty<boolean>('smart-sort'));
	}

	// thunar_renamer_dialog_init: the renamers, sorted by name, with their
	// renamerrc settings; the last active mode and renamer
	async init():Promise<void>{
		const scale=this.services.scale();
		for(const [name,size] of RENAMER_ICONS){
			const icon=await this.services.icons.lookup(name,size,scale).catch(()=>undefined);
			if(icon)this.iconUrls[name]=icon.url;
		}
		const renamers=new ThunarSbrProvider().getRenamers().sort((a,b)=>collate(a.getName(),b.getName()));
		// open the config file, xfce_rc_config_open() should never return NULL
		const rc=await XfceRcConfig.open(this.services.rc,this.services.env,'Thunar/renamerrc',true);
		rc.setGroup('Configuration');
		let activeStr=rc.readEntry('LastActiveMode',false)??'';
		let active=0;
		renamerModeValues.forEach((value,n)=>{if(activeStr===value.name)active=n});
		this.model.setMode(active);
		activeStr=rc.readEntry('LastActiveRenamer',false)??'';
		active=0;
		renamers.forEach((renamer,n)=>{
			if(renamer.typeName===activeStr)active=n;
			// try to load the settings for the renamer
			const entries=rc.getEntries(renamer.typeName);
			if(entries!==undefined){
				rc.setGroup(renamer.typeName);
				const settings=new Map<string,string>();
				for(const entry of entries){const value=rc.readEntry(entry,false);if(value!==undefined)settings.set(entry,value)}
				renamer.load(settings);
			}
		});
		await rc.close();
		this.renamers=renamers;
		for(const renamer of renamers){
			const values=new Map<string,RenamerValue>();
			for(const spec of renamer.propertySpecs)values.set(spec.name,renamer.getProperty(spec.name));
			this.viewValues.set(renamer,values);
			this.renamerSignals.push([renamer,renamer.connect('notify',(_sender,name:string)=>this.renamerNotify(renamer,name))]);
		}
		// the notebook page follows the renamer combo
		this.model.setRenamer(renamers[active]??null);
	}
	// a renamer property the view does not show yet (a setter normalized
	// the view's value, or the validity of the number or remove settings)
	private renamerNotify(renamer:ThunarxRenamer,name:string):void{
		const index=this.renamers.indexOf(renamer);
		if(index<0||this.disposed)return;
		if(name==='start-invalid'||name==='offsets-invalid'){this.queuePublish();return}
		const values=this.viewValues.get(renamer);
		if(!values?.has(name))return;
		const value=renamer.getProperty<RenamerValue>(name);
		if(values.get(name)===value)return;
		values.set(name,value);
		if(this.opened)this.send('props',{index,name,value});
	}

	// thunar_show_renamer_dialog after g_object_new: the files, the mode for
	// folders only, and the standalone title
	async show(currentDirectory:ThunarFile|null,files:readonly ThunarFile[],standalone:boolean):Promise<void>{
		this.currentDirectory=currentDirectory;
		// thunar_renamer_dialog_set_standalone
		if(standalone!==this.standalone){
			this.standalone=standalone;
			this.title=standalone?'Bulk Rename - Rename Multiple Files':'Rename Multiple Files';
		}
		for(const file of files)this.model.append(file);
		// if there are only directories selected change the mode to both
		if(files.length&&files.every(file=>file.isDirectory()))this.model.setMode(THUNAR_RENAMER_MODE_BOTH);
		this.model.connect('notify::mode',()=>this.queuePublish());
		this.model.connect('notify::renamer',()=>this.queuePublish());
		this.opened=true;
		this.send('open',this.state() as unknown as CloneValue);
	}

	state():RenamerDialogState{
		const renamers=this.renamers.map(renamer=>{
			const props:Record<string,RenamerValue>={};
			for(const spec of renamer.propertySpecs)props[spec.name]=renamer.getProperty(spec.name);
			const check=renamer as ThunarxRenamer&{startInvalid?():boolean;offsetsInvalid?():boolean;utf8RegexpSupported?:boolean};
			return {typeName:renamer.typeName,name:renamer.getName(),props,invalid:check.startInvalid?.()??check.offsetsInvalid?.()??false,regexpSupported:check.utf8RegexpSupported??true};
		});
		const rows=this.model.rows().map(row=>({...row,iconUrl:this.rowIcons.get(row.id)??''}));
		return {
			title:this.title,standalone:this.standalone,width:this.width,height:this.height,maximized:this.maximized,
			renamers,active:Math.max(0,this.renamers.indexOf(this.model.getRenamer()!)),
			mode:this.model.getMode(),modes:renamerModeValues.map(value=>value.nick),
			rows,canRename:this.model.getCanRename(),sortIndicator:this.sortIndicator,sortOrder:this.sortOrder,
			progress:{...this.progressState},iconUrls:{...this.iconUrls},currentFolder:this.currentDirectory?.path??null,
		};
	}
	private queuePublish():void{
		if(this.publishQueued||this.disposed)return;
		this.publishQueued=true;
		queueMicrotask(()=>{
			this.publishQueued=false;
			if(this.disposed||!this.opened)return;
			void this.loadRowIcons();
			this.send('state',this.state() as unknown as CloneValue);
		});
	}
	// the ThunarIconRenderer of the Name column
	private async loadRowIcons():Promise<void>{
		let added=false;
		for(const item of this.model.getItems()){
			if(this.rowIcons.has(item.id))continue;
			this.rowIcons.set(item.id,'');
			const url=await this.services.fileIcon(item.file as ThunarFile).catch(()=>undefined);
			if(url){this.rowIcons.set(item.id,url);added=true}
		}
		if(added)this.queuePublish();
	}
	private filesFor(ids:unknown):ThunarFile[]{
		const wanted=Array.isArray(ids)?ids:[];
		return this.model.getItems().filter(item=>wanted.includes(item.id)).map(item=>item.file as ThunarFile);
	}

	// thunar_renamer_dialog_response
	private async response(response:number):Promise<void>{
		if(response===GTK_RESPONSE_APPLY){
			// save the current settings
			await this.save();
			// display the rename progress bar: the model is frozen
			this.setProgressVisible(true);
			// g_list_prepend: the pairs are renamed from the last row up
			const pairs:ThunarRenamerPair<ThunarFile>[]=[];
			const rows=this.model.rows(),items=this.model.getItems();
			rows.forEach((row,index)=>{if(row.newName!=='')pairs.unshift(renamerPairNew(items[index].file as ThunarFile,row.newName))});
			// perform the rename (returns when done)
			await this.progress.run(pairs);
			// hide the rename progress bar (unless the dialog has been destroyed)
			if(!this.disposed)this.setProgressVisible(false);
		}else if(this.progress.running()){
			// cancel the rename operation
			this.progress.cancel();
		}else this.destroy();
	}
	// the "visible" bindings of the progress bar: the renamer box, the file
	// list, the toolbar and the frame, and the model's "frozen"
	private setProgressVisible(visible:boolean):void{
		this.progressState={...this.progressState,visible};
		this.model.setFrozen(visible);
		this.queuePublish();
	}

	// thunar_renamer_dialog_save
	private async save():Promise<void>{
		const rc=await XfceRcConfig.open(this.services.rc,this.services.env,'Thunar/renamerrc',false);
		const renamer=this.model.getRenamer();
		if(renamer!==null){
			// save general settings first
			rc.setGroup('Configuration');
			const value=renamerModeValues.find(item=>item.value===this.model.getMode());
			if(value)rc.writeEntry('LastActiveMode',value.name);
			rc.writeEntry('LastActiveRenamer',renamer.typeName);
			// save the renamer's settings
			const settings=new Map<string,string|null>();
			rc.deleteGroup(renamer.typeName,true);
			rc.setGroup(renamer.typeName);
			renamer.save(settings);
			// trd_save_foreach: xfce_rc_write_entry refuses a NULL value
			for(const [key,entry] of settings)if(entry!==null)rc.writeEntry(key,entry);
		}
		await rc.close();
	}

	// thunar_renamer_dialog_help: no thunar-sbr renamer sets a help URL
	private async help():Promise<void>{
		const renamer=this.model.getRenamer();
		const helpUrl=renamer?.getHelpUrl()??null;
		const {rc,env,help}=this.services;
		const host:HelpHost={
			readFile:path=>rc.readFile(path),writeFileAtomic:(path,text)=>rc.writeFileAtomic(path,text),mkdir:path=>rc.mkdir(path),
			env,isExecutable:path=>help.isExecutable(path),spawn:(argv,childEnv)=>help.spawn(argv,childEnv),showUri:uri=>help.showUri(uri),
			question:async(spec,toggled)=>this.ask({kind:'xfce',spec,icons:await this.dialogIcons(spec)},toggled),
			message:async spec=>this.ask({kind:'xfce',spec,icons:await this.dialogIcons(spec)}),
		};
		if(helpUrl===null){
			// open the general documentation if no specific URL
			await showHelp(host,{component:'thunar',page:'bulk-renamer/start',applicationName:'Thunar',prgname:'Thunar',parent:true});
			return;
		}
		try{await help.showUri(helpUrl)}
		catch(error){
			// thunar_dialogs_show_error
			await this.ask({kind:'message',spec:{title:'Error',messageType:'error',text:'Failed to open the documentation browser.',secondaryText:(error instanceof Error?error.message:String(error))+'.',buttons:[['_Close',-7]],defaultResponse:-7}});
		}
	}
	private async dialogIcons(spec:XfceMessageDialogSpec):Promise<Record<string,string>>{
		const icons:Record<string,string>={},scale=this.services.scale();
		const wanted:[string,number][]=[...(spec.icon?[[spec.icon,48] as [string,number]]:[]),...spec.buttons.filter(button=>button.icon).map(button=>[button.icon!,16] as [string,number])];
		for(const [name,size] of wanted){const icon=await this.services.icons.lookup(name,size,scale).catch(()=>undefined);if(icon)icons[name]=icon.url}
		return icons;
	}
	// gtk_dialog_run on a dialog the view shows; a destroyed renamer dialog
	// answers GTK_RESPONSE_DELETE_EVENT
	private ask(ask:RenamerAsk,toggled?:(active:boolean)=>void):Promise<number>{
		if(this.disposed)return Promise.resolve(GTK_RESPONSE_DELETE_EVENT);
		const request=++this.askSerial;
		return new Promise(resolve=>{
			this.asks.set(request,{resolve,toggled});
			this.send('ask',{request,ask} as unknown as CloneValue);
		});
	}

	// thunar_renamer_dialog_action_add_files: the chooser's URIs are appended
	// and its folder becomes the current directory
	private async addFiles(uris:readonly string[],folder:string|null):Promise<void>{
		for(const uri of uris){
			let file:ThunarFile;
			try{file=await this.services.files.getForUri(uri)}catch{continue}
			if(this.disposed)return;
			this.model.append(file);
			// unset sort order
			this.sortIndicator=false;
		}
		if(folder!==null){
			try{this.currentDirectory=await this.services.files.getForUri(folder)}catch{}
		}
		this.queuePublish();
	}
	// thunar_renamer_dialog_action_remove_files: the selected rows
	private removeFiles(ids:unknown):void{
		for(const file of this.filesFor(ids)){
			const index=this.model.getItems().findIndex(item=>item.file===file);
			if(index>=0)this.model.remove(index);
		}
	}
	// thunar_renamer_dialog_name_column_clicked
	private nameColumnClicked():void{
		let order=GTK_SORT_ASCENDING;
		if(!this.sortIndicator)this.sortIndicator=true;
		else order=this.sortOrder===GTK_SORT_ASCENDING?GTK_SORT_DESCENDING:GTK_SORT_ASCENDING;
		this.sortOrder=order;
		this.model.sort(order);
		this.queuePublish();
	}
	// thunar_renamer_configure_event and thunar_util_save_geometry_timer:
	// one second after the last size change
	private configure(width:number,height:number,maximized:boolean):void{
		if(width===this.width&&height===this.height&&maximized===this.maximized)return;
		clearTimeout(this.geometryTimer);
		this.geometryTimer=setTimeout(()=>{
			this.geometryTimer=undefined;
			const prefs=this.services.preferences;
			if(this.disposed||!prefs.getProperty<boolean>('misc-remember-geometry'))return;
			if(!maximized){
				this.width=width;this.height=height;this.maximized=false;
				void prefs.set('last-renamer-dialog-width',width).then(()=>prefs.set('last-renamer-dialog-height',height)).then(()=>prefs.set('last-renamer-dialog-maximized',false)).catch(()=>{});
			}else{this.maximized=true;void prefs.set('last-renamer-dialog-maximized',true).catch(()=>{})}
		},1000);
	}

	// events from the view
	async receive(event:{type?:string;[key:string]:unknown}):Promise<void>{
		if(this.disposed)return;
		switch(event.type){
			case 'answer':{
				const pending=this.asks.get(Number(event.request));
				if(!pending)return;
				this.asks.delete(Number(event.request));
				pending.resolve(typeof event.response==='number'?event.response:GTK_RESPONSE_DELETE_EVENT);
				return;
			}
			case 'toggled':this.asks.get(Number(event.request))?.toggled?.(event.active===true);return;
			case 'response':await this.response(Number(event.response));return;
			// thunar_renamer_dialog_notify_page
			case 'renamer':{const renamer=this.renamers[Number(event.index)];if(renamer)this.model.setRenamer(renamer);return}
			case 'mode':if(typeof event.mode==='number'&&event.mode>=0&&event.mode<renamerModeValues.length)this.model.setMode(event.mode);return;
			case 'prop':{
				const renamer=this.renamers[Number(event.index)];
				if(!renamer||typeof event.name!=='string'||!renamer.propertySpecs.some(spec=>spec.name===event.name))return;
				const value=event.value as RenamerValue;
				this.viewValues.get(renamer)?.set(event.name,value);
				renamer.setProperty(event.name,value);
				return;
			}
			case 'add-files':await this.addFiles(Array.isArray(event.uris)?event.uris.filter((uri):uri is string=>typeof uri==='string'):[],typeof event.folder==='string'?event.folder:null);return;
			case 'remove':this.removeFiles(event.ids);return;
			// thunar_renamer_dialog_action_clear
			case 'clear':this.model.clear();return;
			case 'sort':this.nameColumnClicked();return;
			// thunar_renamer_dialog_selection_changed
			case 'selection':this.selectedFiles=this.filesFor(event.ids);return;
			case 'help':await this.help();return;
			// the Properties item of the context menu: the selected files, or
			// the current directory when none is selected
			case 'properties':{
				const files=this.filesFor(event.ids);
				const list=files.length?files:this.currentDirectory?[this.currentDirectory]:[];
				if(list.length)await this.services.properties(list);
				return;
			}
			// thunar_renamer_dialog_row_activated
			case 'activate':{const files=this.filesFor(event.ids);if(files.length)await this.services.activate(files);return}
			case 'chooser-folder':{
				const path=String(event.path??''),generation=Number(event.generation);
				try{this.send('folder',{path,generation,entries:await this.services.listFolder(path)} as unknown as CloneValue)}
				catch(error){this.send('folder',{path,generation,error:error instanceof Error?error.message:String(error)})}
				return;
			}
			case 'configure':if(typeof event.width==='number'&&typeof event.height==='number')this.configure(Math.round(event.width),Math.round(event.height),event.maximized===true);return;
		}
	}
	getSelectedFiles():readonly ThunarFile[]{return this.selectedFiles}
	getCurrentDirectory():ThunarFile|null{return this.currentDirectory}
	// gtk_widget_destroy (dialog): the view drops its widgets
	destroy():void{
		if(this.disposed)return;
		this.send('destroy');
		this.dispose();
	}
	// thunar_renamer_dialog_dispose and _finalize; the progress "destroy"
	// handler cancels a running rename
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;
		clearTimeout(this.geometryTimer);
		this.progress.cancel();
		for(const [renamer,id] of this.renamerSignals)renamer.disconnect(id);
		this.model.dispose();
		this.currentDirectory=null;
		for(const pending of this.asks.values())pending.resolve(GTK_RESPONSE_DELETE_EVENT);
		this.asks.clear();
	}
}

// the renamer dialogs of one Thunar window: Edit > Rename with several files
// selected, and the BulkRename D-Bus method and -B through the topmost window
export class ThunarRenamerDialogs {
	private readonly dialogs=new Map<number,ThunarRenamerDialog>();
	private serial=0;
	private readonly services:RenamerDialogServices;
	private readonly send:(type:string,payload?:CloneValue)=>void;
	constructor(services:RenamerDialogServices,send:(type:string,payload?:CloneValue)=>void){this.services=services;this.send=send}
	// thunar_show_renamer_dialog: not modal, transient for the window
	async open(currentDirectory:ThunarFile|null,files:readonly ThunarFile[],standalone:boolean):Promise<number>{
		const id=++this.serial;
		const dialog=new ThunarRenamerDialog(this.services,(type,payload)=>{
			if(type==='destroy')this.dialogs.delete(id);
			this.send('renamer-'+type,{id,value:payload??null});
		});
		this.dialogs.set(id,dialog);
		try{
			await dialog.init();
			await dialog.show(currentDirectory,files,standalone);
		}catch(error){this.dialogs.delete(id);dialog.dispose();throw error}
		return id;
	}
	// "renamer-event" from the view; "closed" is gtk_widget_destroy from the
	// window manager or a parent window that went away
	async receive(message:ProgramMessage):Promise<boolean>{
		if(message.type!=='renamer-event')return false;
		const data=message.payload as {id?:number;type?:string}|undefined;
		const dialog=typeof data?.id==='number'?this.dialogs.get(data.id):undefined;
		if(!dialog)return true;
		if(data!.type==='closed'){this.dialogs.delete(data!.id!);dialog.dispose();return true}
		// not awaited: a handler may wait for an "answer" event of a later message
		void dialog.receive(data as {type?:string}).catch(error=>console.warn('Thunar: '+(error instanceof Error?error.message:String(error))));
		return true;
	}
	dispose():void{
		for(const dialog of this.dialogs.values())dialog.dispose();
		this.dialogs.clear();
	}
}

