// Thunar 4.21.7 c5787ce8, thunar/thunar-chooser-dialog.c (worker side):
// set_file, set_open, update_header, response, action_remove,
// action_forget, the file name part of browse_clicked and
// thunar_show_chooser_dialog. GPL-2.0-or-later; see THUNAR.LICENSE.
// The dialog keeps the state upstream mutates (header, the chooser model,
// the open flag) and sends it to thunar-chooser-dialog.view.ts, which builds
// the GtkDialog and runs the tree selection, the expander and the accept
// sensitivity itself. Dialogs the C code runs with gtk_dialog_run go to the
// view as "chooser-ask" requests and resolve with the view's answer.
import type { CloneValue, ProgramMessage, WorkerContext } from '../../vgtk/shell';
import type { FileSystem, Garcon, IconLookup } from '../../vgtk/platform/types';
import type { AppInfo } from '../../dom/appInfoModel';
import { listGuestDirectory } from '../../vgtk/platform/choosers';
import { GioError, type ThunarFile, type ThunarFileCache } from './thunar-file';
import type { ThunarFileMetadata } from './thunar-file-metadata';
import type { AppMessageDialogSpec } from './thunar-dialogs.view';
import { gStrescape } from './thunar-gobject-extensions';
import {
	ThunarChooserModel, appInfoCanDelete, appInfoCanRemoveSupportsType, appInfoCreateFromCommandline, appInfoGetAll,
	appInfoGetDefaultForType, appInfoRemoveSupportsType, appInfoSetAsDefaultForType, appInfoSetAsLastUsedForType,
	pathGetBasename, type ChooserAppInfoService, type ChooserModelRow,
} from './thunar-chooser-model';

// GtkResponseType
export const GTK_RESPONSE_DELETE_EVENT=-4,GTK_RESPONSE_ACCEPT=-3,GTK_RESPONSE_CANCEL=-6,GTK_RESPONSE_YES=-8,GTK_RESPONSE_CLOSE=-7;
// thunar-chooser-dialog.c:954, BINDIR of the wasm build (meson prefix /usr)
export const CHOOSER_BINDIR='/usr/bin';
// GTK_ICON_SIZE_DIALOG and the "size" of the XfceCellRendererIcon
const HEADER_ICON_SIZE=48,ROW_ICON_SIZE=24;

// one row of the GtkTreeView as the view builds it; app is whether
// THUNAR_CHOOSER_MODEL_COLUMN_APPLICATION is set
export interface ChooserViewRow {
	name:string;iconUrl:string;italic:boolean;weight:number;
	app:boolean;
	// g_app_info_get_executable, the custom command a selection puts in the entry
	executable:string|null;
	// g_app_info_can_delete and g_app_info_can_remove_supports_type: the
	// sensitivity of "Remove Launcher" and "Forget Association"
	canDelete:boolean;canRemove:boolean;
	children:ChooserViewRow[];
}
export interface ChooserState {
	title:string;
	// the "open" property: the accept label and the default button's visibility
	open:boolean;
	// thunar_show_chooser_dialog: modal and transient only for a widget parent
	modal:boolean;
	// preselect_default_checkbox
	defaultActive:boolean;
	// thunar_chooser_dialog_update_header: null markup clears the header
	iconUrl:string;markup:string|null;browseTooltip:string|null;defaultTooltip:string|null;
	rows:ChooserViewRow[];
}
// the accept response with what the view's widgets hold at that moment
export interface ChooserResponse {
	response:number;
	// the selected row (the selection function only allows application rows)
	path:number[]|null;
	expanded:boolean;command:string;makeDefault:boolean;
}
export type ChooserSend=(type:'open'|'remove'|'ask'|'browse'|'directory'|'entry'|'destroy',payload?:CloneValue)=>void;

export interface ChooserDialogServices {
	files:Pick<ThunarFileCache,'watch'|'unwatch'>;
	metadata:Pick<ThunarFileMetadata,'contentType'|'description'|'contentTypeIconNames'>;
	icons:IconLookup;
	scale():number;
	fs:Pick<FileSystem,'stat'|'readDir'>;
	env:Readonly<Record<string,string>>;
	appInfo?:ChooserAppInfoService;
	garcon?:Pick<Garcon,'listApplications'>;
}

// g_find_program_in_path: PATH (GLib's default "/bin:/usr/bin:." when it is
// unset), the first regular executable. A name with a slash or a relative
// PATH element needs the process working directory, which a window worker
// does not have, so those find nothing here.
export async function findProgramInPath(fs:Pick<FileSystem,'stat'>,env:Readonly<Record<string,string>>,program:string):Promise<string|null>{
	if(program.includes('/'))return null;
	for(const element of (env.PATH??'/bin:/usr/bin:.').split(':')){
		if(!element.startsWith('/'))continue;
		const candidate=element.replace(/\/+$/,'')+'/'+program;
		try{
			const info=await fs.stat(candidate);
			if(info.executable===true&&!info.directory)return candidate;
		}catch{/* not there */}
	}
	return null;
}

// thunar_dialogs_show_error's message dialog
export function errorDialogSpec(title:string,error:unknown):AppMessageDialogSpec{
	const spec:AppMessageDialogSpec={title:'Error',messageType:'error',text:title+'.',buttons:[['_Close',GTK_RESPONSE_CLOSE]],defaultResponse:GTK_RESPONSE_CLOSE};
	if(error!==null&&error!==undefined)spec.secondaryText=(error instanceof Error?error.message:String(error))+'.';
	return spec;
}

// ThunarChooserDialog
export class ThunarChooserDialog {
	private readonly services:ChooserDialogServices;
	private readonly send:ChooserSend;
	private file:ThunarFile|null=null;
	private destroySignal=0;
	private model:ThunarChooserModel|null=null;
	private open=false;
	private readonly asks=new Map<number,(response:number)=>void>();
	private askSerial=0;
	private disposed=false;
	readonly state:ChooserState;
	constructor(services:ChooserDialogServices,send:ChooserSend){
		this.services=services;this.send=send;
		// thunar_chooser_dialog_init
		this.state={title:'Open With',open:false,modal:false,defaultActive:false,iconUrl:'',markup:null,browseTooltip:null,defaultTooltip:null,rows:[]};
	}
	get currentFile():ThunarFile|null{return this.file;}

	// thunar_show_chooser_dialog: g_object_new with "file" and "open", the
	// preselect title and check button, then gtk_widget_show
	async show(file:ThunarFile,open:boolean,preselectDefaultCheckbox:boolean,modal:boolean):Promise<void>{
		this.setOpen(open);
		await this.setFile(file);
		if(preselectDefaultCheckbox){
			this.state.title='Set Default Application';
			this.state.defaultActive=true;
		}
		this.state.modal=modal;
		// thunar_chooser_dialog_realize: update the dialog header
		await this.updateHeader();
		if(!this.disposed)this.send('open',this.state as unknown as CloneValue);
	}

	// thunar_chooser_dialog_set_open: the accept label and the default
	// button follow the property in the view
	private setOpen(open:boolean):void{this.open=open;this.state.open=open;}

	// thunar_chooser_dialog_set_file
	private async setFile(file:ThunarFile|null):Promise<void>{
		// disconnect from the previous file
		if(this.file){
			this.model=null;this.state.rows=[];
			this.file.disconnect(this.destroySignal);
			try{this.services.files.unwatch(this.file)}catch{/* already gone */}
		}
		this.file=file;
		if(!file)return;
		// watch the file for changes
		this.services.files.watch(file);
		// destroy the chooser dialog if the file is deleted
		this.destroySignal=file.connect('destroy',()=>this.destroy());
		// allocate the new chooser model; thunar_chooser_dialog_expand runs in the view
		const model=new ThunarChooserModel(await this.services.metadata.contentType(file),this.services.appInfo,this.services.garcon,this.services.env,file.uri);
		await model.reload();
		if(this.file!==file)return;
		this.model=model;
		this.state.rows=await this.viewRows(model.rows);
	}
	private async viewRows(rows:readonly ChooserModelRow[]):Promise<ChooserViewRow[]>{
		const {icons,scale,appInfo}=this.services;
		return await Promise.all(rows.map(async row=>({
			name:row.name,
			iconUrl:row.icon?(await icons.lookup(row.icon,ROW_ICON_SIZE,scale()).catch(()=>undefined))?.url??'':'',
			italic:row.italic,weight:row.weight,app:row.app!==null,
			executable:row.app?row.app.executable:null,
			canDelete:row.app?appInfoCanDelete(appInfo,row.app):false,
			canRemove:row.app?appInfoCanRemoveSupportsType(appInfo,row.app):false,
			children:await this.viewRows(row.children),
		})));
	}

	// thunar_chooser_dialog_update_header
	private async updateHeader():Promise<void>{
		const file=this.file,state=this.state;
		if(!file){state.iconUrl='';state.markup=null;return;}
		const {metadata,icons,scale}=this.services;
		const contentType=await metadata.contentType(file);
		const description=await metadata.description(contentType);
		// g_content_type_get_icon at GTK_ICON_SIZE_DIALOG
		state.iconUrl='';
		for(const name of await metadata.contentTypeIconNames(contentType)){
			const icon=await icons.lookup(name,HEADER_ICON_SIZE,scale()).catch(()=>undefined);
			if(icon){state.iconUrl=icon.url;break;}
		}
		// gtk_label_set_markup with the names as they are: upstream does not escape them
		const display=file.getDisplayName(),basename=file.getBasename();
		state.markup=display!==basename
			?'Open <i>'+display+' ('+basename+')</i> and other files of type "'+description+'" with:'
			:'Open <i>'+display+'</i> and other files of type "'+description+'" with:';
		state.browseTooltip='Browse the file system to select an application to open files of type "'+description+'".';
		state.defaultTooltip='Change the default application for files of type "'+description+'" to the selected application.';
	}

	// gtk_dialog_run of a message dialog transient for the chooser
	private ask(spec:AppMessageDialogSpec):Promise<number>{
		if(this.disposed)return Promise.resolve(GTK_RESPONSE_DELETE_EVENT);
		const request=++this.askSerial;
		return new Promise(resolve=>{
			this.asks.set(request,resolve);
			this.send('ask',{request,spec} as unknown as CloneValue);
		});
	}
	// thunar_dialogs_show_error with the chooser as parent
	private async showError(title:string,error:unknown):Promise<void>{
		if(error instanceof GioError&&error.code==='FAILED_HANDLED')return;
		await this.ask(errorDialogSpec(title,error));
	}
	private failedDefaultTitle(file:ThunarFile):string{
		const display=file.getDisplayName(),basename=file.getBasename();
		return display!==basename?'Failed to set default application for "'+display+'" ('+basename+')':'Failed to set default application for "'+display+'"';
	}

	// thunar_chooser_dialog_response for GTK_RESPONSE_ACCEPT
	async response(answer:ChooserResponse):Promise<void>{
		// no special processing for non-accept responses
		if(answer.response!==GTK_RESPONSE_ACCEPT)return;
		const file=this.file,model=this.model,service=this.services.appInfo;
		if(!file||!model)return;
		// determine the content type for the file
		const contentType=model.contentType;
		let appInfo:AppInfo|null=null;
		// determine the application that was chosen by the user
		if(!answer.expanded){
			if(answer.path)appInfo=model.row(answer.path)?.app??null;
		}else{
			const customCommand=answer.command;
			// determine the name of the custom command
			const name=pathGetBasename(customCommand);
			// try to add an application for the custom command
			appInfo=appInfoCreateFromCommandline(customCommand,name);
			// check if that application already exists in our list
			const all=await appInfoGetAll(service).catch(()=>[] as AppInfo[]);
			const existing=all.find(app=>app.name===appInfo!.name&&app.commandline===appInfo!.commandline);
			// re-use the existing app-info instead of adding the same one again
			if(existing)appInfo=existing;
		}
		// verify that we have a valid application
		if(!appInfo)return;
		const defaultApp=await appInfoGetDefaultForType(service,contentType,false).catch(()=>null);
		let succeed=true;
		// set the application as default when asked to, or when it is the
		// first application opened for this type
		if(answer.makeDefault||defaultApp===null){
			try{await appInfoSetAsDefaultForType(service,appInfo,contentType);}
			catch(error){
				succeed=false;
				await this.showError(this.failedDefaultTitle(file),error);
			}
			// emit "changed" on the file if we successfully changed the default application
			if(succeed)file.changed();
		}else{
			// simply try to set the app as last used for this type (no errors shown)
			try{await appInfoSetAsLastUsedForType(service,appInfo,contentType);file.changed();}
			catch{/* not shown upstream */}
		}
		// check if we should also execute the application
		if(succeed&&this.open){
			let launched=false,failure:unknown=null;
			try{launched=service?await service.launchAppInfo(appInfo,[file.uri]):false;}
			catch(error){failure=error;}
			// thunar_file_add_to_recent needs GtkRecentManager, which is not ported
			if(!launched)await this.showError('Failed to execute application "'+appInfo.name+'"',failure);
		}
	}

	// thunar_chooser_dialog_action_remove
	private async actionRemove(path:number[]):Promise<void>{
		const model=this.model,service=this.services.appInfo;
		const app=model?.row(path)?.app;
		if(!model||!app||!appInfoCanDelete(service,app))return;
		const name=app.name;
		// ask the user whether to remove the application launcher
		const response=await this.ask({
			title:'Remove application launcher',messageType:'question',
			text:'Are you sure that you want to remove "'+name+'"?',
			secondaryText:'This will remove the application launcher that appears in the file context menu, but will not uninstall the application itself.\n\nYou can only remove application launchers that were created using the custom command box in the "Open With" dialog of the file manager.',
			buttons:[['_Cancel',GTK_RESPONSE_CANCEL],['_Remove',GTK_RESPONSE_YES]],defaultResponse:GTK_RESPONSE_YES,
		});
		if(response!==GTK_RESPONSE_YES)return;
		// try to delete the application from the model
		try{await model.remove(path,true);}
		catch(error){await this.showError('Failed to remove "'+name+'"',error);return;}
		this.send('remove',{path} as unknown as CloneValue);
		// emit "changed" for the file, so the context menu is updated
		this.file?.changed();
	}

	// thunar_chooser_dialog_action_forget
	private async actionForget(path:number[]):Promise<void>{
		const model=this.model,service=this.services.appInfo;
		const app=model?.row(path)?.app;
		if(!model||!app||!appInfoCanRemoveSupportsType(service,app))return;
		const name=app.name;
		// ask the user whether to forget the application launcher
		const response=await this.ask({
			title:'Forget application launcher',messageType:'question',
			text:'Are you sure that you want to forget "'+name+'"?',
			secondaryText:'This will dissociate the application launcher for this file type, but will not uninstall or remove the application launcher itself.',
			buttons:[['_Cancel',GTK_RESPONSE_CANCEL],['_Forget',GTK_RESPONSE_YES]],defaultResponse:GTK_RESPONSE_YES,
		});
		if(response!==GTK_RESPONSE_YES)return;
		// dont support this mime-type any more with that application
		await appInfoRemoveSupportsType(service,app,model.contentType).catch(()=>{});
		// try to delete the application from the model
		try{await model.remove(path,false);}
		catch(error){await this.showError('Failed to forget "'+name+'"',error);return;}
		this.send('remove',{path} as unknown as CloneValue);
		this.file?.changed();
	}

	// thunar_chooser_dialog_browse_clicked up to gtk_dialog_run: the folder
	// and the file the GtkFileChooserDialog starts with
	private async browse(command:string):Promise<void>{
		let filename:string|null=null;
		// use only the first argument
		let first=command;
		const space=first.indexOf(' ');
		if(space>=0)first=first.slice(0,space);
		if(first!==''){
			// try to lookup a relative file name in $PATH
			if(!first.startsWith('/'))first=await findProgramInPath(this.services.fs,this.services.env,first)??first;
			if(first.startsWith('/'))filename=first;
		}
		if(!this.disposed)this.send('browse',{folder:CHOOSER_BINDIR,filename} as unknown as CloneValue);
	}

	// "chooser-event" from the view
	async receive(event:{type?:string;[key:string]:unknown}):Promise<boolean>{
		switch(event.type){
			case 'answer':{
				const resolve=this.asks.get(Number(event.request));
				if(resolve){this.asks.delete(Number(event.request));resolve(typeof event.response==='number'?event.response:GTK_RESPONSE_DELETE_EVENT);}
				return false;
			}
			case 'response':
				await this.response(event as unknown as ChooserResponse);
				// g_signal_connect_after (dialog, "response", gtk_widget_destroy)
				return true;
			case 'remove':if(Array.isArray(event.path))await this.actionRemove(event.path as number[]);return false;
			case 'forget':if(Array.isArray(event.path))await this.actionForget(event.path as number[]);return false;
			case 'browse':await this.browse(typeof event.command==='string'?event.command:'');return false;
			case 'list':{
				// the GtkFileChooserDialog's folder listing
				const path=String(event.path??'/'),generation=Number(event.generation);
				let entries:CloneValue=[],error:string|undefined;
				try{entries=(await listGuestDirectory(this.services.fs as FileSystem,path)).map(e=>({name:e.name,path:e.path,directory:e.directory,size:e.size,mtime:e.mtime,executable:e.executable===true})) as unknown as CloneValue;}
				catch(e){error=e instanceof Error?e.message:String(e);}
				if(!this.disposed)this.send('directory',{path,generation,entries,...(error!==undefined?{error}:{})} as unknown as CloneValue);
				return false;
			}
			case 'browse-chosen':
				// the accepted file, escaped by thunar_g_strescape into the entry
				if(typeof event.filename==='string'&&!this.disposed)this.send('entry',{text:gStrescape(event.filename)} as unknown as CloneValue);
				return false;
		}
		return false;
	}

	// "destroy" of the file: gtk_widget_destroy (dialog)
	destroy():void{
		if(this.disposed)return;
		this.send('destroy');
		this.dispose();
	}
	// thunar_chooser_dialog_dispose: drop the reference on the file
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;
		void this.setFile(null);
		for(const resolve of this.asks.values())resolve(GTK_RESPONSE_DELETE_EVENT);
		this.asks.clear();
	}
}

// The chooser dialogs of one Thunar window: the Open With entries of the
// window, thunar_file_launch and the D-Bus DisplayApplicationChooserDialog
export class ThunarChooserDialogs {
	private readonly dialogs=new Map<number,ThunarChooserDialog>();
	private readonly closed=new Map<number,(response:number)=>void>();
	private serial=0;
	private readonly services:ChooserDialogServices;
	private readonly send:(type:string,payload?:CloneValue)=>void;
	constructor(services:ChooserDialogServices,send:(type:string,payload?:CloneValue)=>void){this.services=services;this.send=send;}
	// thunar_show_chooser_dialog: resolves once the dialog is shown
	async open(file:ThunarFile,open:boolean,preselectDefaultCheckbox:boolean,modal:boolean):Promise<number>{
		const id=++this.serial;
		const dialog=new ThunarChooserDialog(this.services,(type,payload)=>{
			if(type==='destroy'){this.finish(id,GTK_RESPONSE_DELETE_EVENT);this.send('chooser-destroy',{id});return;}
			this.send('chooser-'+type,{id,...(payload as Record<string,CloneValue>|undefined??{})});
		});
		this.dialogs.set(id,dialog);
		await dialog.show(file,open,preselectDefaultCheckbox,modal);
		return id;
	}
	// thunar_chooser_button_chooser_dialog: gtk_dialog_run of a modal dialog
	// with "open" FALSE; resolves with the response once it is destroyed
	async run(file:ThunarFile):Promise<number>{
		let resolve!:(response:number)=>void;
		const done=new Promise<number>(r=>{resolve=r;});
		const id=this.serial+1;
		this.closed.set(id,resolve);
		await this.open(file,false,false,true);
		return await done;
	}
	private finish(id:number,response:number):void{
		this.dialogs.get(id)?.dispose();
		this.dialogs.delete(id);
		const resolve=this.closed.get(id);
		this.closed.delete(id);
		resolve?.(response);
	}
	// "chooser-event" from the view; "closed" is a non-accept response or the
	// window manager closing the dialog
	async receive(message:ProgramMessage):Promise<boolean>{
		if(message.type!=='chooser-event')return false;
		const data=message.payload as {id?:number;type?:string;response?:number}|undefined;
		const id=data?.id;
		const dialog=typeof id==='number'?this.dialogs.get(id):undefined;
		if(!dialog)return true;
		if(data!.type==='closed'){this.finish(id!,typeof data!.response==='number'?data!.response:GTK_RESPONSE_DELETE_EVENT);return true;}
		// not awaited: a handler may wait for an "answer" event of a later message
		void dialog.receive(data as {type?:string}).then(destroy=>{
			if(!destroy||!this.dialogs.has(id!))return;
			this.finish(id!,data!.response??GTK_RESPONSE_ACCEPT);
			this.send('chooser-destroy',{id:id!});
		}).catch(error=>console.warn('Thunar: '+(error instanceof Error?error.message:String(error))));
		return true;
	}
	dispose():void{
		for(const id of [...this.dialogs.keys()])this.finish(id,GTK_RESPONSE_DELETE_EVENT);
	}
}

// the services of a window worker the chooser dialogs use
export function chooserDialogServices(context:WorkerContext,resources:{files:ThunarFileCache;metadata:ThunarFileMetadata;scale():number}):ChooserDialogServices{
	const {services}=context;
	return {
		files:resources.files,metadata:resources.metadata,icons:services.icons,scale:resources.scale,
		fs:services.fs,env:services.env,
		appInfo:(services as {appInfo?:ChooserAppInfoService}).appInfo,
		garcon:services.garcon,
	};
}
