// Thunar 4.21.7 c5787ce8, thunar/thunar-properties-dialog.c (worker side),
// with the worker side of thunar-size-label.c, thunar-deep-count-job.c,
// thunar-emblem-chooser.c and thunar-chooser-button.c, and
// gtk_icon_theme_list_icons (GTK 3.24 gtk/gtkicontheme.c) for the emblems.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The dialog keeps the widget state upstream mutates (texts, visibility,
// stores) and sends it whole to thunar-properties-dialog.view.ts, which
// builds the GtkDialog. Dialogs the C code runs with gtk_dialog_run go to the
// view as "properties-ask" requests and resolve with the view's answer.
import type { CloneValue, ProgramMessage, WorkerContext } from '../../vgtk/shell';
import type { FileInfo, FileSystem, IconLookup, Launcher } from '../../vgtk/platform/types';
import type { AppInfo } from '../../dom/appInfoModel';
import { GioError, localLocation, queryError, type ExecutePolicy, type ThunarFile, type ThunarFileCache, type ThunarFileInfo } from './thunar-file';
import type { ThunarFileMetadata } from './thunar-file-metadata';
import type { ThunarThumbnailer } from './thunar-thumbnailer';
import type { ThunarPreferences } from './thunar-preferences';
import { ThunarContentTypes } from './thunar-content-types';
import { formatSize, filenameExtension } from './thunar-util';
import { getFsSpace, getFreeSpaceString, type FileSystemInfoSource, type FilesystemSpace } from './thunar-gio-extensions';
import { renameFile } from './thunar-io-jobs';
import { updateUserSpecialDir } from './thunar-special-dirs';
import { ini } from '../../vgtk/platform/guestIcons';
import { showHelp, type HelpHost, type XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs';
import type { AppMessageDialogSpec } from './thunar-dialogs.view';
import {
	ThunarPermissionsChooser, parseUserDatabase, sessionUid, userGroups, thunarUser, jobAskDialogText, jobAskButtons,
	GTK_RESPONSE_CANCEL, GTK_RESPONSE_DELETE_EVENT, GTK_RESPONSE_OK, type ChangeFileSystem, type PermissionsState, type UserDatabase,
} from './thunar-permissions-chooser';

// thunar-util.h
export const MAX_EMBLEMS_PER_FILE=4;
// thunar-enum-types.h
const THUNAR_ICON_SIZE_DIALOG=48;

// thunar_properties_dialog_update_single and _update_multiple: the title
export function propertiesTitle(files:readonly Pick<ThunarFile,'getDisplayName'|'getBasename'>[]):string{
	if(files.length!==1)return 'Properties';
	const display=files[0].getDisplayName(),basename=files[0].getBasename();
	return display!==basename?display+' ('+basename+') - Properties':display+' - Properties';
}
// the pre-dot part of the name the name entry selects, in UTF-16 units
export function nameSelection(name:string):number{
	const extension=filenameExtension(name);
	return extension===''?0:name.length-extension.length;
}

// thunar-deep-count-job.c status
export interface DeepCountStatus {totalSize:number;totalSizeOnDisk:number;fileCount:number;directoryCount:number;unreadableDirectoryCount:number}
export interface DeepCountHooks {
	cancelled():boolean;
	status(status:DeepCountStatus):void;
	// g_get_real_time in microseconds
	now?():number;
}
const isLink=(info:FileInfo)=>info.symlink===true||info.kind==='symbolic-link';
// thunar_deep_count_job_execute with G_FILE_QUERY_INFO_NOFOLLOW_SYMLINKS:
// rejects with the GError of an unreadable job file
export async function deepCount(fs:Pick<FileSystem,'stat'|'readDir'>&{lstat?:FileSystem['lstat']},paths:readonly string[],hooks:DeepCountHooks):Promise<void>{
	const now=hooks.now??(()=>Date.now()*1000);
	const status:DeepCountStatus={totalSize:0,totalSizeOnDisk:0,fileCount:0,directoryCount:0,unreadableDirectoryCount:0};
	let lastTime=0;
	const update=()=>hooks.status({...status});
	const query=async(path:string)=>{try{return fs.lstat?await fs.lstat(path):await fs.stat(path)}catch(error){throw queryError(error,path)}};
	// thunar_deep_count_job_process
	const process=async(path:string,fileInfo:FileInfo|null,toplevelFsId:string|null):Promise<boolean>=>{
		const toplevelFile=toplevelFsId===null;
		if(hooks.cancelled())return false;
		const info=fileInfo??await query(path);
		if(hooks.cancelled())return false;
		// only check files on the same filesystem so no remote mounts or
		// dummy filesystems are counted
		const fsId=info.filesystemId??'';
		if(toplevelFsId===null)toplevelFsId=fsId;
		else if(fsId!==toplevelFsId)return true;
		let success=true;
		if(info.directory&&!isLink(info)){
			let names:string[]|null=null,openError:unknown;
			try{names=await fs.readDir(path)}catch(error){openError=error}
			if(!hooks.cancelled()){
				if(names===null){
					// directory was unreadable
					status.unreadableDirectoryCount++;
					// we only bail out if the job file is unreadable
					if(toplevelFile&&paths.length<2){
						success=false;
						const mapped=queryError(openError,path);
						const message=mapped instanceof Error?mapped.message:String(mapped);
						throw new GioError(mapped instanceof GioError?mapped.code:'FAILED','Error opening directory \u201c'+path+'\u201d: '+message.slice(message.lastIndexOf(': ')+2));
					}
				}else{
					status.directoryCount++;
					for(const name of names){
						if(hooks.cancelled())break;
						if(name==='.'||name==='..')continue;
						const child=(path==='/'?'':path)+'/'+name;
						let childInfo:FileInfo;
						try{childInfo=await query(child)}catch{continue}
						if(!hooks.cancelled())await process(child,childInfo,toplevelFsId).catch(()=>false);
					}
				}
			}
			// emit status update whenever we've finished a directory,
			// but not more than four times per second
			const realTime=now();
			if(realTime>=lastTime){
				if(lastTime!==0)update();
				lastTime=realTime+1000000/4;
			}
		}else{
			// we have a regular file or at least not a directory
			status.fileCount++;
			status.totalSize+=info.size;
			if(status.totalSizeOnDisk!==-1){
				const allocated=(info as ThunarFileInfo).allocatedSize;
				if(allocated!==undefined)status.totalSizeOnDisk+=allocated;
				else status.totalSizeOnDisk=-1;
			}
		}
		return !hooks.cancelled()&&success;
	};
	if(hooks.cancelled())throw new GioError('CANCELLED','Operation was cancelled');
	let success=true;
	for(const path of paths){
		success=await process(path,null,null);
		if(!success)break;
	}
	if(!success){
		if(hooks.cancelled())throw new GioError('CANCELLED','Operation was cancelled');
	}else if(!hooks.cancelled())update();
}

// thunar-size-label.c ThunarSizeLabelType
export type SizeLabelType='size'|'size-on-disk'|'content';
// g_format_size_full with G_FORMAT_SIZE_LONG_FORMAT (and IEC units)
const longSize=(size:number,binary:boolean)=>formatSize(size,binary,true);
// thunar_size_label_files_changed for a single non-folder
export function sizeLabelSingleText(type:SizeLabelType,file:Pick<ThunarFile,'getSize'|'getSizeOnDisk'>,binary:boolean):string{
	const size=type==='size-on-disk'?file.getSizeOnDisk():file.getSize();
	return size!==-1?longSize(size,binary):'unknown';
}
// thunar_size_label_status_update
export function sizeLabelStatusText(type:SizeLabelType,status:DeepCountStatus,binary:boolean):string{
	const {totalSize,totalSizeOnDisk,fileCount,directoryCount,unreadableDirectoryCount}=status;
	const n=fileCount+directoryCount+unreadableDirectoryCount;
	if(!(n>unreadableDirectoryCount))return 'unreadable';
	let text:string;
	if(type==='size')text=longSize(totalSize,binary);
	else if(type==='size-on-disk')text=totalSizeOnDisk!==-1?longSize(totalSizeOnDisk,binary):'unknown';
	else text=n+(n===1?' item':' items')+' ('+fileCount+(fileCount===1?' file':' files')+', '+directoryCount+(directoryCount===1?' folder':' folders')+')';
	if(unreadableDirectoryCount>0)text+='\n(some contents unreadable)';
	return text;
}

// gtk_icon_theme_list_icons (icon_theme, context): every icon of the
// directories with that Context in the theme, its parents, Adwaita, gnome
// and hicolor, sorted by thunar_emblem_chooser_create_buttons
export async function listIconsInContext(fs:Pick<FileSystem,'readFile'|'readDir'>,roots:readonly string[],theme:string,context:string):Promise<string[]>{
	const names=new Set<string>(),seen=new Set<string>();
	const safe=(name:string)=>!!name&&!/[/\\\0]/.test(name)&&name!=='.'&&name!=='..';
	// insert_theme
	const insert=async(name:string):Promise<void>=>{
		if(!safe(name)||seen.has(name))return;
		seen.add(name);
		let index:Map<string,Map<string,string>>|undefined;
		for(const root of roots){
			try{index=ini(new TextDecoder().decode(await fs.readFile(root+'/'+name+'/index.theme')));break}catch{}
		}
		if(!index)return;
		const header=index.get('Icon Theme');
		const split=(value:string|undefined)=>(value??'').split(',').map(v=>v.trim()).filter(Boolean);
		for(const sub of [...split(header?.get('Directories')),...split(header?.get('ScaledDirectories'))]){
			if(index.get(sub)?.get('Context')?.trim()!==context||sub.split('/').some(part=>!safe(part)))continue;
			for(const root of roots){
				let entries:string[];
				try{entries=await fs.readDir(root+'/'+name+'/'+sub)}catch{continue}
				// strip_suffix for the suffixes suffix_from_name accepts
				for(const entry of entries){
					if(entry.endsWith('.symbolic.png'))names.add(entry.slice(0,-13));
					else if(/\.(png|svg|xpm)$/.test(entry))names.add(entry.slice(0,entry.lastIndexOf('.')));
				}
			}
		}
		for(const parent of split(header?.get('Inherits')))await insert(parent);
	};
	for(const name of [theme,'Adwaita','gnome','hicolor'])await insert(name);
	const lower=(s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
	return [...names].sort((a,b)=>{const x=lower(a),y=lower(b);return x<y?-1:x>y?1:0});
}
// the emblems thunar_emblem_chooser_create_buttons skips
const specialEmblems=new Set(['emblem-symbolic-link','emblem-unreadable','emblem-readonly','emblem-desktop']);

// GAppInfo association service, when the session provides one
export interface AppInfoLauncher {
	defaultForType(mime:string,mustSupportUris?:boolean):Promise<AppInfo|null>;
	allForType(mime:string):Promise<AppInfo[]>;
	defaultForUri?(uri:string,mime?:string|null,mustSupportUris?:boolean):Promise<AppInfo|null>;
	recommendedForUri?(uri:string,mime?:string|null):Promise<AppInfo[]>;
	setAsDefaultForType?(app:AppInfo,mime:string):Promise<void>;
}

export interface LabelState {visible:boolean;text:string;tooltip:string|null}
export interface SizeLabelState {text:string;tooltip:string|null;spinner:boolean}
// THUNAR_CHOOSER_BUTTON_STORE: a null name is a separator row
export interface ChooserRow {name:string|null;iconUrl:string;sensitive:boolean;italic:boolean;app:string|null}
export interface EmblemButtonState {emblem:string;tooltip:string;iconUrl:string;active:boolean;inconsistent:boolean}
export interface PropertiesState {
	title:string;
	// dialog->single_box (the names box shows when it is hidden)
	singleBox:boolean;
	iconUrl:string;
	// the basename; the view resets the name entry when it differs
	name:string;nameEditable:boolean;nameSelect:number;
	names:LabelState;
	kind:LabelState;
	openWith:{visible:boolean;rows:ChooserRow[];active:number;tooltip:string|null};
	linkLabel:string;link:LabelState;origin:LabelState;location:LabelState;
	volume:LabelState&{iconUrl:string};
	created:LabelState;modified:LabelState;accessed:LabelState;deleted:LabelState;
	size:SizeLabelState;sizeOnDisk:SizeLabelState;content:SizeLabelState;contentVisible:boolean;
	fsSeparator:boolean;filesystem:LabelState;capacity:LabelState;freespace:LabelState&{fraction:number};
	permissionsVisible:boolean;permissions:PermissionsState;
	emblems:EmblemButtonState[];
	// URIs of the inspected files so the view can read/write GVfs metadata
	fileUris:string[];
	// the Highlight tab (THUNAR_PROPERTIES_DIALOG_SHOW_HIGHLIGHT) and whether
	// thunar_g_vfs_metadata_is_supported
	highlight:boolean;metadataSupported:boolean;
	// themed icons the widgets show: name to image URL
	iconUrls:Record<string,string>;
}
// a dialog the view runs modally and answers
export type PropertiesAsk=
	|{kind:'message';spec:AppMessageDialogSpec}
	|{kind:'xfce';spec:XfceMessageDialogSpec;icons:Record<string,string>}
	|{kind:'recursive';iconUrl:string};
export interface PropertiesAnswer {response:number;check?:boolean}

export interface PropertiesDialogServices {
	fs:FileSystem&ChangeFileSystem;
	files:ThunarFileCache;
	metadata:ThunarFileMetadata;
	thumbnailer?:Pick<ThunarThumbnailer,'peek'|'thumbnail'>;
	preferences:ThunarPreferences;
	icons:IconLookup;
	launcher:Pick<Launcher,'spawn'|'openUri'|'waitForExit'>;
	env:Readonly<Record<string,string>>;
	scale():number;
	appInfo?:AppInfoLauncher;
	// thunar_chooser_button_chooser_dialog: runs the modal chooser dialog
	// ("open" FALSE) for the file and resolves with its response
	chooserDialog?(file:ThunarFile):Promise<number>;
	// xsettings /Net/IconThemeName and the GtkIconTheme search path
	iconTheme():Promise<string>;
	iconRoots:readonly string[];
	userDatabase():Promise<UserDatabase>;
}
export type PropertiesSend=(type:'state'|'name-reset'|'ask'|'destroy',payload?:CloneValue)=>void;

const label=(text='',visible=true):LabelState=>({visible,text,tooltip:null});
const sizeLabel=():SizeLabelState=>({text:'Calculating...',tooltip:null,spinner:true});

// ThunarPropertiesDialog
export class ThunarPropertiesDialog {
	private readonly services:PropertiesDialogServices;
	private readonly send:PropertiesSend;
	private files:ThunarFile[]=[];
	private readonly fileSignals:number[][]=[];
	private readonly prefSignals:number[];
	private readonly permissions:ThunarPermissionsChooser;
	private readonly asks=new Map<number,{resolve:(answer:PropertiesAnswer)=>void;toggled?:(active:boolean)=>void}>();
	private askSerial=0;
	private disposed=false;
	private generation=0;
	private sizeJob:{cancelled:boolean}|null=null;
	private readonly sizeListening:Record<SizeLabelType,boolean>={size:false,'size-on-disk':false,content:false};
	private emblemNames:string[]=[];
	private chooserApps:(AppInfo|null)[]=[];
	private euid=-1;
	private db:UserDatabase={accounts:[],groups:[]};
	private readonly types:ThunarContentTypes;
	private stopIcons?:()=>void;
	readonly state:PropertiesState;
	constructor(services:PropertiesDialogServices,showHighlight:boolean,send:PropertiesSend){
		this.services=services;this.send=send;
		this.types=new ThunarContentTypes(services,services.metadata);
		// thunar_properties_dialog_constructed: the widgets as shown at first
		this.state={
			title:'',singleBox:false,iconUrl:'',name:'',nameEditable:true,nameSelect:0,
			names:label(''),kind:label(''),
			openWith:{visible:true,rows:[],active:-1,tooltip:null},
			linkLabel:'Link Target:',link:label(),origin:label(),location:label(),volume:{...label(),iconUrl:''},
			created:label(),modified:label(),accessed:label(),deleted:label(),
			size:sizeLabel(),sizeOnDisk:sizeLabel(),content:sizeLabel(),contentVisible:true,
			fsSeparator:true,filesystem:label(),capacity:label(),freespace:{...label(),fraction:0},
			permissionsVisible:true,permissions:undefined as unknown as PermissionsState,
			emblems:[],fileUris:[],highlight:showHighlight,metadataSupported:true,iconUrls:{},
		};
		const dialog=this;
		this.permissions=new ThunarPermissionsChooser({
			fs:services.fs,
			get db(){return dialog.db},
			get euid(){return dialog.euid},
			getPreference:name=>services.preferences.getProperty<string>(name),
			setPreference:(name,value)=>services.preferences.set(name,value),
			askRecursive:async()=>{
				const icon=await services.icons.lookup('dialog-question',THUNAR_ICON_SIZE_DIALOG,services.scale()).catch(()=>undefined);
				const answer=await this.ask({kind:'recursive',iconUrl:icon?.url??''});
				return {response:answer.response,remember:answer.check===true};
			},
			confirmFixPermissions:async()=>(await this.ask({kind:'message',spec:{
				title:'Folder permissions',messageType:'question',text:'Correct folder permissions automatically?',
				secondaryText:'The folder permissions will be reset to a consistent state. Only users allowed to read the contents of this folder will be allowed to enter the folder afterwards.',
				buttons:[['_Cancel',GTK_RESPONSE_CANCEL],['Correct _folder permissions',GTK_RESPONSE_OK]],defaultResponse:GTK_RESPONSE_OK,
			}})).response,
			jobAsk:async(question,choices)=>{
				const {primary,secondary}=jobAskDialogText(question);
				const {buttons,defaultResponse}=jobAskButtons(choices);
				return (await this.ask({kind:'message',spec:{title:'Attention',messageType:'question',text:primary,...(secondary!==''?{secondaryText:secondary}:{}),buttons,defaultResponse}})).response;
			},
			showError:(primary,error)=>this.xfceDialog(primary,error instanceof Error?error.message:String(error),'dialog-error'),
			changed:()=>this.publish(),
		});
		this.state.permissions=this.permissions.state;
		// thunar_properties_dialog_init: "misc-date-style" and
		// "misc-file-size-binary" reload the files; the size labels recount
		const prefs=services.preferences;
		this.prefSignals=[
			prefs.connect('notify::misc-date-style',()=>void this.reload()),
			prefs.connect('notify::misc-file-size-binary',()=>{void this.reload();this.sizeFilesChanged()}),
		];
		this.stopIcons=services.icons.subscribe(()=>void this.createEmblemButtons());
	}
	private binary():boolean{return this.services.preferences.getProperty<boolean>('misc-file-size-binary')}

	// thunar_properties_dialog_set_files
	async setFiles(files:readonly ThunarFile[]):Promise<void>{
		this.db=await this.services.userDatabase().catch(()=>({accounts:[],groups:[]}));
		this.euid=sessionUid(this.db,this.services.env);
		await this.types.load().catch(()=>{});
		// the fixed icons of the dialog, the permissions chooser, the size
		// labels' spinner and the highlight tab, at their GtkIconSize
		const scale=this.services.scale();
		for(const [name,size] of [['dialog-warning',24],['process-working-symbolic',16],['text-x-generic',THUNAR_ICON_SIZE_DIALOG],['go-previous',16]] as const){
			const icon=await this.services.icons.lookup(name,size,scale,name.endsWith('-symbolic')?{symbolic:true}:undefined).catch(()=>undefined);
			if(icon)this.state.iconUrls[name]=icon.url;
		}
		if(this.disposed)return;
		this.files=[...files];
		this.state.fileUris=this.files.map(file=>file.uri);
		for(const file of this.files){
			// watch the file for changes
			this.services.files.watch(file);
			this.fileSignals.push([
				file.connect('changed',()=>this.filesChanged()),
				file.connect('destroy',()=>this.destroy()),
			]);
		}
		if(!this.files.length)return;
		// the bound children: size labels, emblem chooser, permissions chooser
		this.sizeFilesChanged();
		this.permissions.setFiles(this.files);
		await this.createEmblemButtons();
		await this.update();
	}
	// every "changed" handler upstream connects to the files
	private filesChanged():void{
		if(this.disposed)return;
		void this.update();
		this.sizeFilesChanged();
		this.emblemFilesChanged();
		this.publish();
	}
	publish():void{
		if(this.disposed||!this.files.length||!this.state.title)return;
		this.send('state',this.state as unknown as CloneValue);
	}

	// thunar_properties_dialog_update
	private async update():Promise<void>{
		const id=++this.generation;
		const files=this.files;
		for(const file of files)await this.services.metadata.contentType(file).catch(()=>null);
		if(this.disposed||id!==this.generation)return;
		const ui=this.state;
		if(files.length===1){
			// show single file name box
			ui.singleBox=true;
			await this.updateSingle(files[0],id);
		}else{
			// show multiple files box
			ui.singleBox=false;
			await this.updateMultiple(files,id);
		}
		if(this.disposed||id!==this.generation)return;
		ui.contentVisible=!(files.length===1&&!files[0].isDirectory());
		this.publish();
	}
	private dateStyle():[string,string|null]{
		const prefs=this.services.preferences;
		return [prefs.getProperty<string>('misc-date-style'),prefs.getProperty<string|null>('misc-date-custom-style')];
	}
	private async describe(type:string):Promise<string>{return this.services.metadata.description(type)}

	// thunar_properties_dialog_update_single
	private async updateSingle(file:ThunarFile,id:number):Promise<void>{
		const {metadata,thumbnailer,icons,scale}=this.services,ui=this.state;
		const current=()=>!this.disposed&&id===this.generation;
		// hide the permissions chooser for trashed files
		ui.permissionsVisible=!file.isTrashed();
		const [dateStyle,dateCustomStyle]=this.dateStyle();
		ui.title=propertiesTitle([file]);
		const cachedThumb=thumbnailer?.peek(file);
		ui.iconUrl=cachedThumb??(await metadata.icon(file,THUNAR_ICON_SIZE_DIALOG,scale()).catch(()=>undefined)??'');
		if(!current())return;
		if(thumbnailer&&cachedThumb===undefined){
			void thumbnailer.thumbnail(file).then(url=>{
				if(url&&current()){ui.iconUrl=url;this.publish();}
			}).catch(()=>{});
		}
		// the name entry: editable when renameable, reset by the view
		ui.nameEditable=file.isRenameable();
		ui.name=file.getBasename();
		ui.nameSelect=nameSelection(ui.name);
		// the content type
		const type=file.getContentType();
		if(type!==null){
			const description=await this.describe(type);
			if(!current())return;
			ui.kind.tooltip=type;
			ui.kind.text=file.getContentTypeDesc(()=>description,false);
		}else ui.kind.text='unknown';
		// the application chooser (shown only for non-executable regular files)
		const executable=file.isRegular()?await this.canExecute(file):false;
		if(!current())return;
		const showChooser=file.isRegular()&&!executable;
		ui.openWith.visible=showChooser;
		if(showChooser)await this.chooserFileChanged(file);
		if(!current())return;
		// the link target
		const target=file.isSymlink()?file.getSymlinkTarget():null;
		ui.link=target!==null?{visible:true,text:target,tooltip:target}:{...ui.link,visible:false};
		// the original path
		const original=file.getOriginalPath();
		ui.origin=original!==null?{visible:true,text:original,tooltip:original}:{...ui.origin,visible:false};
		// the file or folder location (parent)
		const parent=await this.services.files.getParent(file).catch(()=>null);
		if(!current())return;
		if(parent!==null){const name=parent.path??parent.uri;ui.location={visible:true,text:name,tooltip:name}}
		else ui.location={...ui.location,visible:false};
		// thunar_file_get_volume: GIO has no volume monitor here
		ui.volume={...ui.volume,visible:false};
		// the created, deleted, modified and accessed times
		ui.created={...ui.created,visible:true,text:file.getDateString('created',dateStyle,dateCustomStyle)};
		const deleted=file.getDeletionDate();
		ui.deleted=deleted!==null?{...ui.deleted,visible:true,text:file.getDateString('deleted',dateStyle,dateCustomStyle)}:{...ui.deleted,visible:false};
		ui.modified={...ui.modified,visible:true,text:file.getDateString('modified',dateStyle,dateCustomStyle)};
		ui.accessed={...ui.accessed,visible:true,text:file.getDateString('accessed',dateStyle,dateCustomStyle)};
		// the capacity and the free space (only for folders)
		if(file.isDirectory()){
			const binary=this.binary();
			const [space,type]=await this.filesystemInfo(file);
			if(!current())return;
			ui.filesystem.text=type??'Unknown';
			// capacity (space of containing volume)
			const total=space.total!==undefined?formatSize(Number(space.total),binary):null;
			const usable=space.usable!==undefined?formatSize(Number(space.usable),binary):null;
			// show "usable" only, if it differs from total; the C struct leaves
			// unread values uninitialized, taken as 0 here
			ui.capacity.text=((space.total??0n)!==(space.usable??0n)?strconcat(total,' (',usable,' ','usable',')'):total)??'';
			// free/used space
			const free=getFreeSpaceString(space,binary);
			const fraction=space.usable!==undefined&&space.usable>0n&&space.used!==undefined?Number(space.used*100n/space.usable):0;
			if(free!==null)ui.freespace={...ui.freespace,visible:true,text:free,fraction:fraction/100};
			else ui.freespace={...ui.freespace,visible:false};
		}else{
			ui.fsSeparator=false;
			ui.filesystem.visible=false;
			ui.capacity.visible=false;
			ui.freespace={...ui.freespace,visible:false};
		}
	}
	// thunar_properties_dialog_update_multiple
	private async updateMultiple(files:readonly ThunarFile[],id:number):Promise<void>{
		const ui=this.state;
		ui.title='Properties';
		// widgets not used with > 1 file selected
		for(const key of ['created','deleted','modified','accessed','capacity','origin','link'] as const)ui[key]={...ui[key],visible:false};
		ui.freespace={...ui.freespace,visible:false};
		ui.openWith.visible=false;
		const names:string[]=[],resolved:string[]=[];
		let contentType:string|null=null,parent:string|null=null,first=true,trashed=false;
		for(const file of files){
			const target=file.isSymlink()?file.getSymlinkTarget():null;
			if(target!==null){
				// a single symlink makes the row visible as "Link Targets"
				ui.link={...ui.link,visible:true};
				ui.linkLabel='Link Targets:';
				resolved.push(file.getBasename()+': '+target);
			}
			names.push(file.getBasename());
			if(first)contentType=file.getContentType();
			else if(contentType!==null){
				const type=file.getContentType();
				if(type===null||!this.types.equals(contentType,type))contentType=null;
			}
			// check if all files have the same parent
			const location=file.getParentLocation();
			if(first)parent=location?.uri??null;
			else if(location!==null&&parent!==null&&parent!==location.uri)parent=null;
			if(file.isTrashed())trashed=true;
			first=false;
		}
		const text=names.join(', ');
		ui.names={visible:true,text,tooltip:text};
		// hide the permissions chooser for trashed files
		ui.permissionsVisible=!trashed;
		if(contentType!==null&&!this.types.equals(contentType,'inode/symlink')){
			const description=await this.describe(contentType);
			if(this.disposed||id!==this.generation)return;
			ui.kind.tooltip=contentType;ui.kind.text=description;
		}else ui.kind.text='mixed';
		if(resolved.length){const value=resolved.join(', ');ui.link={visible:true,text:value,tooltip:value}}
		else ui.link={...ui.link,visible:false};
		// the location, through the parent ThunarFile that thunar_file_get_parent loads
		const parentFile=parent===null?null:await this.services.files.getForUri(parent).catch(()=>null);
		if(this.disposed||id!==this.generation)return;
		if(parentFile!==null){const name=parentFile.path??parentFile.uri;ui.location={visible:true,text:name,tooltip:name}}
		else ui.location={...ui.location,visible:false};
		ui.volume={...ui.volume,visible:false};
	}
	// thunar_g_file_get_fs_space and thunar_g_file_get_fs_type over statfs
	private async filesystemInfo(file:ThunarFile):Promise<[FilesystemSpace,string|null]>{
		const statfs=this.services.fs.statfs;
		const source:FileSystemInfoSource={queryFilesystemInfo:async uri=>{
			if(!statfs)return null;
			const result=await statfs.call(this.services.fs,localLocation(uri).path);
			// GLib: filesystem::free is f_bavail, filesystem::used is f_blocks - f_bfree
			const used=result.usedBytes??(result.totalBytes!==null&&result.freeBytes!==null?result.totalBytes-result.freeBytes:undefined);
			return {type:result.type,totalBytes:result.totalBytes??undefined,freeBytes:result.availableBytes??undefined,usedBytes:used};
		}};
		if(file.path===null)return [{},null];
		const info=await source.queryFilesystemInfo(file.uri).catch(()=>null);
		return [await getFsSpace(file.uri,source),info?.type??null];
	}
	// thunar_file_can_execute (file, NULL)
	private async canExecute(file:ThunarFile):Promise<boolean>{
		const {metadata,preferences,env}=this.services;
		const scripts:Record<string,ExecutePolicy['shellScripts']>={THUNAR_EXECUTE_SHELL_SCRIPT_NEVER:'never',THUNAR_EXECUTE_SHELL_SCRIPT_ASK:'ask',THUNAR_EXECUTE_SHELL_SCRIPT_ALWAYS:'always'};
		const policy:ExecutePolicy={
			systemDataDirs:(env.XDG_DATA_DIRS??'/usr/local/share:/usr/share').split(':').filter(dir=>dir.startsWith('/')),
			// no GVfs metadata in this runtime
			metadataSupported:false,
			shellScripts:scripts[preferences.getProperty<string>('misc-exec-shell-scripts-by-default')]??'never',
			contentType:f=>metadata.contentType(f),
			contentTypeCanExecute:type=>this.types.canBeExecutable(type),
			contentTypeIsA:(type,supertype)=>this.types.isA(type,supertype),
			contentTypeEquals:(a,b)=>this.types.equals(a,b),
		};
		return (await this.services.files.canExecute(file,policy).catch(()=>({canExecute:false}))).canExecute;
	}

	// thunar_chooser_button_file_changed
	private async chooserFileChanged(file:ThunarFile):Promise<void>{
		const rows:ChooserRow[]=[],apps:(AppInfo|null)[]=[];
		let active=-1,hasDefault=false,tooltip=this.state.openWith.tooltip;
		const type=file.getContentType(),service=this.services.appInfo;
		const icon=async(app:AppInfo)=>app.icon?(await this.services.icons.lookup(app.icon,16,this.services.scale()).catch(()=>undefined))?.url??'':'';
		if(type!==null){
			tooltip='The selected application is used to open this and other files of type "'+await this.describe(type)+'".';
			const preferred=service
				?(service.defaultForUri
					?await service.defaultForUri(file.uri,type,false).catch(()=>null)
					:await service.defaultForType(type,false).catch(()=>null))
				:null;
			if(preferred){
				const all=service!.recommendedForUri
					?[...await service!.recommendedForUri(file.uri,type).catch(()=>[] as AppInfo[])]
					:[...await service!.allForType(type).catch(()=>[] as AppInfo[])].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
				for(const app of all){
					// thunar_g_app_info_should_show (dom/appInfoModel.ts thunarAppInfoShouldShow)
					if(!app.thunarShouldShow)continue;
					rows.push({name:app.name,iconUrl:await icon(app),sensitive:true,italic:false,app:app.id});apps.push(app);
					// pre-select the default application
					if(app.id===preferred.id)active=rows.length-1;
				}
				hasDefault=true;
			}
		}
		if(type===null||!hasDefault){
			rows.unshift({name:'No application selected',iconUrl:'',sensitive:false,italic:true,app:null});apps.unshift(null);
			active=0;
		}
		// an empty row that appears as a separator, then "Other Application..."
		rows.push({name:null,iconUrl:'',sensitive:false,italic:false,app:null},{name:'Other Application...',iconUrl:'',sensitive:true,italic:false,app:null});
		apps.push(null,null);
		this.chooserApps=apps;
		this.state.openWith={visible:this.state.openWith.visible,rows,active,tooltip};
	}
	// thunar_chooser_button_changed
	private async chooserChanged(index:number):Promise<void>{
		const file=this.files.length===1?this.files[0]:null;
		const row=this.state.openWith.rows[index];
		if(!file||!row||row.name===null)return;
		const app=this.chooserApps[index];
		if(!app){
			// "Other Application...": thunar_chooser_button_chooser_dialog; an
			// accepted dialog emits "changed" on the file, which updates the
			// button, any other response resets it
			if(row.sensitive&&this.services.chooserDialog&&await this.services.chooserDialog(file)===-3)return;
			if(this.disposed)return;
			await this.chooserFileChanged(file);this.publish();
			return;
		}
		this.state.openWith.active=index;
		const type=file.getContentType()??'';
		try{
			// g_app_info_set_as_default_for_type
			if(!this.services.appInfo?.setAsDefaultForType)throw new GioError('NOT_SUPPORTED','Operation not supported');
			await this.services.appInfo.setAsDefaultForType(app,type);
			// emit "changed" on the file, so everybody updates its state
			file.changed();
		}catch(error){
			const display=file.getDisplayName(),basename=file.getBasename();
			await this.showError(display!==basename?'Failed to set default application for "'+display+'" ('+basename+')':'Failed to set default application for "'+display+'"',error);
		}
	}

	// thunar_emblem_chooser_create_buttons
	private async createEmblemButtons():Promise<void>{
		const {services}=this;
		const theme=await services.iconTheme().catch(()=>'Tango');
		const names=(await listIconsInContext(services.fs,services.iconRoots,theme,'Emblems').catch(()=>[] as string[])).filter(name=>!specialEmblems.has(name));
		const buttons:EmblemButtonState[]=[];
		for(const emblem of names){
			// thunar_emblem_chooser_create_button: 32px, GTK_ICON_LOOKUP_FORCE_SIZE
			const icon=await services.icons.lookup(emblem,32,services.scale()).catch(()=>undefined);
			if(!icon)continue;
			buttons.push({emblem,tooltip:emblem.startsWith('emblem-')?emblem.slice(7):emblem,iconUrl:icon.url,active:false,inconsistent:false});
		}
		if(this.disposed)return;
		this.emblemNames=buttons.map(button=>button.emblem);
		this.state.emblems=buttons;
		if(this.files.length)this.emblemFilesChanged();
		this.publish();
	}
	// thunar_emblem_chooser_file_changed
	private emblemFilesChanged():void{
		const counts=new Map<string,number>();
		const groups=userGroups(this.db,thunarUser(this.db,this.euid),this.euid);
		for(const file of this.files){
			// dont load more emblems than we can display
			for(const name of file.getEmblemNames(this.euid,groups).slice(0,MAX_EMBLEMS_PER_FILE))counts.set(name,(counts.get(name)??0)+1);
		}
		const n=this.files.length;
		for(const button of this.state.emblems){
			const count=counts.get(button.emblem);
			if(count===undefined||count===n){button.inconsistent=false;button.active=count!==undefined}
			else button.inconsistent=true;
		}
	}
	// thunar_emblem_chooser_button_toggled
	private async emblemToggled(emblem:string,active:boolean):Promise<void>{
		const button=this.state.emblems.find(item=>item.emblem===emblem);
		if(!button||!this.files.length)return;
		// once clicked, it is active or inactive
		button.inconsistent=false;button.active=active;
		const names=this.state.emblems.filter(item=>item.active).map(item=>item.emblem);
		// limit the number of selectable emblems
		if(names.length>MAX_EMBLEMS_PER_FILE){
			button.active=false;this.publish();
			await this.xfceDialog('Too many emblems selected','A maximum of '+MAX_EMBLEMS_PER_FILE+' emblems is supported per file.','dialog-warning');
			return;
		}
		this.publish();
		// thunar_io_jobs_set_metadata_for_files / _clear_metadata_for_files:
		// the in-memory info changes; without GVfs nothing is stored
		for(const file of this.files)file.setInfoEmblems(names.length?names.join(';').split(';'):null);
	}

	// thunar_size_label_files_changed, once for the three labels
	private sizeFilesChanged():void{
		if(!this.files.length)return;
		if(this.sizeJob)this.sizeJob.cancelled=true;
		this.sizeJob=null;
		const ui=this.state,keys:[SizeLabelType,'size'|'sizeOnDisk'|'content'][]=[['size','size'],['size-on-disk','sizeOnDisk'],['content','content']];
		const binary=this.binary();
		if(this.files.length>1||this.files[0].isDirectory()){
			const job={cancelled:false};this.sizeJob=job;
			for(const [type,key] of keys){this.sizeListening[type]=true;ui[key]={text:'Calculating...',tooltip:null,spinner:true}}
			const paths=this.files.map(file=>file.path).filter((path):path is string=>path!==null);
			void deepCount(this.services.fs,paths,{
				cancelled:()=>job.cancelled||this.disposed,
				status:status=>{
					if(job!==this.sizeJob)return;
					const current=this.binary();
					for(const [type,key] of keys)if(this.sizeListening[type])ui[key].text=sizeLabelStatusText(type,status,current);
					this.publish();
				},
			}).catch(error=>{
				if(job!==this.sizeJob||error instanceof GioError&&error.code==='CANCELLED')return;
				// thunar_size_label_error
				const message=error instanceof Error?error.message:String(error);
				for(const [type,key] of keys)if(this.sizeListening[type])ui[key]={...ui[key],text:'unreadable',tooltip:message};
			}).finally(()=>{
				if(job!==this.sizeJob)return;
				// thunar_size_label_finished
				for(const [type,key] of keys)if(this.sizeListening[type]){ui[key].spinner=false;this.sizeListening[type]=false}
				this.sizeJob=null;
				this.publish();
			});
		}else{
			// this is going to be quick, stop and hide the spinner
			for(const [type,key] of keys){this.sizeListening[type]=false;ui[key]={text:sizeLabelSingleText(type,this.files[0],binary),tooltip:null,spinner:false}}
		}
	}
	// thunar_size_label_button_press_event: button 1 on a label's spinner
	private sizeCancel(type:SizeLabelType):void{
		const key=type==='size'?'size':type==='size-on-disk'?'sizeOnDisk':'content';
		this.sizeListening[type]=false;
		if(this.sizeJob&&!Object.values(this.sizeListening).some(Boolean)){this.sizeJob.cancelled=true;this.sizeJob=null}
		this.state[key]={...this.state[key],spinner:false,text:'Calculation aborted'};
		this.publish();
	}

	// thunar_properties_dialog_reload: F5 and Ctrl+R
	private async reload():Promise<void>{
		for(const file of this.files)await this.services.files.reload(file).catch(()=>{});
	}
	// thunar_properties_dialog_name_activate (activate and focus-out)
	private async nameActivate(text:string):Promise<void>{
		if(this.files.length!==1)return;
		const file=this.files[0];
		if(text===file.getBasename())return;
		const {files,metadata,launcher}=this.services;
		try{
			const xdgName=file.isDirectory()?metadata.getXdgName(file):undefined;
			await renameFile(files,file,text,undefined,undefined,xdgName?async(_oldPath,newPath)=>{
				await updateUserSpecialDir(launcher,xdgName,newPath,async()=>{await metadata.reloadSpecialDirs()},message=>console.warn(message));
			}:undefined);
		}catch(error){
			if(this.disposed||this.files[0]!==file)return;
			// thunar_properties_dialog_rename_error: reset the entry so the focus
			// out does not trigger the rename again, then report
			this.send('name-reset',file.getBasename());
			const display=file.getDisplayName(),basename=file.getBasename();
			await this.showError(display!==basename?'Failed to rename "'+display+'" ('+basename+')':'Failed to rename "'+basename+'"',error);
		}
	}
	// thunar_properties_dialog_response: GTK_RESPONSE_HELP
	private async help():Promise<void>{
		const {fs,launcher,env}=this.services,encoder=new TextEncoder();
		const host:HelpHost={
			env,
			async readFile(path){try{return new TextDecoder().decode(await fs.readFile(path))}catch{return undefined}},
			async writeFileAtomic(path,text){await fs.writeFileAtomic(path,encoder.encode(text))},
			async mkdir(path){await fs.mkdir(path,true)},
			async isExecutable(path){try{const info=await fs.stat(path);return !info.directory&&(info.executable??((info.mode??0)&0o111)!==0)}catch{return false}},
			async spawn(argv,childEnv){await launcher.spawn(argv,{env:childEnv})},
			showUri:uri=>launcher.openUri(uri),
			question:async(spec,toggled)=>(await this.ask({kind:'xfce',spec,icons:await this.dialogIcons(spec)},toggled)).response,
			message:async spec=>(await this.ask({kind:'xfce',spec,icons:await this.dialogIcons(spec)})).response,
		};
		await showHelp(host,{component:'thunar',page:'working-with-files-and-folders',offset:'file_properties',applicationName:'Thunar',prgname:'Thunar',parent:true});
	}

	// thunar_dialogs_show_error: GtkMessageDialog, both texts end in a period
	private async showError(primary:string,error:unknown):Promise<void>{
		if(error instanceof GioError&&error.code==='FAILED_HANDLED')return;
		const message=error instanceof Error?error.message:String(error);
		await this.ask({kind:'message',spec:{title:'Error',messageType:'error',text:primary+'.',secondaryText:message+'.',buttons:[['_Close',-7]],defaultResponse:-7}});
	}
	// xfce_dialog_show_error and xfce_dialog_show_warning
	private async xfceDialog(primary:string,secondary:string|undefined,icon:'dialog-error'|'dialog-warning'):Promise<void>{
		const spec:XfceMessageDialogSpec={icon,primary,secondary,buttons:[{type:'mixed',icon:'window-close-symbolic',label:'Close',response:-7}],modal:true};
		await this.ask({kind:'xfce',spec,icons:await this.dialogIcons(spec)});
	}
	private async dialogIcons(spec:XfceMessageDialogSpec):Promise<Record<string,string>>{
		const icons:Record<string,string>={},scale=this.services.scale();
		const wanted:[string,number][]=[...(spec.icon?[[spec.icon,48] as [string,number]]:[]),...spec.buttons.filter(button=>button.icon).map(button=>[button.icon!,16] as [string,number])];
		for(const [name,size] of wanted){const icon=await this.services.icons.lookup(name,size,scale).catch(()=>undefined);if(icon)icons[name]=icon.url}
		return icons;
	}
	// gtk_dialog_run on a dialog the view shows; a destroyed properties
	// dialog answers GTK_RESPONSE_DELETE_EVENT
	private ask(ask:PropertiesAsk,toggled?:(active:boolean)=>void):Promise<PropertiesAnswer>{
		if(this.disposed)return Promise.resolve({response:GTK_RESPONSE_DELETE_EVENT});
		const request=++this.askSerial;
		return new Promise(resolve=>{
			this.asks.set(request,{resolve,toggled});
			this.send('ask',{request,ask} as unknown as CloneValue);
		});
	}

	// events from the view
	async receive(event:{type?:string;[key:string]:unknown}):Promise<void>{
		if(this.disposed)return;
		switch(event.type){
			case 'answer':{
				const pending=this.asks.get(Number(event.request));
				if(!pending)return;
				this.asks.delete(Number(event.request));
				pending.resolve({response:typeof event.response==='number'?event.response:GTK_RESPONSE_DELETE_EVENT,check:event.check===true});
				return;
			}
			case 'toggled':this.asks.get(Number(event.request))?.toggled?.(event.active===true);return;
			case 'help':await this.help();return;
			case 'reload':await this.reload();return;
			case 'name':if(typeof event.text==='string')await this.nameActivate(event.text);return;
			case 'size-cancel':if(event.label==='size'||event.label==='size-on-disk'||event.label==='content')this.sizeCancel(event.label);return;
			case 'open-with':if(typeof event.index==='number')await this.chooserChanged(event.index);return;
			case 'emblem':if(typeof event.emblem==='string')await this.emblemToggled(event.emblem,event.active===true);return;
			case 'access':if(typeof event.n==='number'&&typeof event.active==='number')await this.permissions.accessChanged(event.n,event.active);return;
			case 'group':if(typeof event.index==='number')await this.permissions.groupChanged(event.index);return;
			case 'program':await this.permissions.programToggled(event.active===true);return;
			case 'fixperm':await this.permissions.fixpermClicked();return;
			case 'job-cancel':this.permissions.jobCancel();return;
		}
	}
	// "destroy" of a displayed file: gtk_widget_destroy (dialog)
	destroy():void{
		if(this.disposed)return;
		this.send('destroy');
		this.dispose();
	}
	// thunar_properties_dialog_dispose and _finalize
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;this.generation++;
		if(this.sizeJob){this.sizeJob.cancelled=true;this.sizeJob=null}
		this.permissions.dispose();
		this.files.forEach((file,index)=>{
			// a destroyed file already lost its watch in thunar_file_monitor
			try{this.services.files.unwatch(file)}catch{}
			for(const id of this.fileSignals[index]??[])file.disconnect(id);
		});
		this.files=[];
		for(const id of this.prefSignals)this.services.preferences.disconnect(id);
		this.stopIcons?.();
		for(const pending of this.asks.values())pending.resolve({response:GTK_RESPONSE_DELETE_EVENT});
		this.asks.clear();
	}
}
// g_strconcat stops at the first NULL argument
function strconcat(...parts:(string|null)[]):string|null{
	const end=parts.indexOf(null);
	if(end===0)return null;
	return (end<0?parts:parts.slice(0,end)).join('');
}

// The dialogs of one Thunar window: thunar_action_manager_action_properties
// and the D-Bus DisplayFileProperties and ShowItemProperties requests
export class ThunarPropertiesDialogs {
	private readonly dialogs=new Map<number,ThunarPropertiesDialog>();
	private serial=0;
	private readonly services:PropertiesDialogServices;
	private readonly send:(type:string,payload?:CloneValue)=>void;
	constructor(services:PropertiesDialogServices,send:(type:string,payload?:CloneValue)=>void){this.services=services;this.send=send}
	// thunar_properties_dialog_new and thunar_properties_dialog_set_files;
	// the view maps the dialog (gtk_widget_show) on the first state
	async open(files:readonly ThunarFile[],showHighlight:boolean):Promise<number>{
		const id=++this.serial;
		let opened=false;
		const dialog=new ThunarPropertiesDialog(this.services,showHighlight,(type,payload)=>{
			if(type==='state'&&!opened){opened=true;this.send('properties-open',{id,state:payload??null});return}
			if(type==='destroy'){this.dialogs.delete(id);this.send('properties-destroy',{id});return}
			if(type==='ask'){
				// a dialog that was never mapped cannot parent a question
				if(!opened)return;
				this.send('properties-ask',{id,...(payload as Record<string,CloneValue>)});
				return;
			}
			this.send('properties-'+type,{id,value:payload??null});
		});
		this.dialogs.set(id,dialog);
		await dialog.setFiles(files);
		return id;
	}
	// "properties-event" from the view; "closed" is gtk_widget_destroy from
	// the Close button, the window manager or the close key bindings
	async receive(message:ProgramMessage):Promise<boolean>{
		if(message.type!=='properties-event')return false;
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

// the services of a window worker the dialogs use
export function propertiesDialogServices(context:WorkerContext,resources:{files:ThunarFileCache;metadata:ThunarFileMetadata;thumbnailer?:Pick<ThunarThumbnailer,'peek'|'thumbnail'>;preferences:ThunarPreferences;scale():number}):PropertiesDialogServices{
	const {services}=context,env=services.env,home=env.HOME??'/home/user';
	const dataDirs=[env.XDG_DATA_HOME||home+'/.local/share',...(env.XDG_DATA_DIRS||'/usr/share').split(':')];
	const decoder=new TextDecoder();
	const text=async(path:string)=>{try{return decoder.decode(await services.fs.readFile(path))}catch{return ''}};
	return {
		fs:services.fs,files:resources.files,metadata:resources.metadata,thumbnailer:resources.thumbnailer,preferences:resources.preferences,
		icons:services.icons,launcher:services.launcher,env,scale:resources.scale,
		appInfo:(services as {appInfo?:AppInfoLauncher}).appInfo,
		async iconTheme(){
			let channel;
			try{channel=services.xfconf.channel('xsettings')}catch{return 'Tango'}
			return (await channel.getProperty<string>('/Net/IconThemeName').catch(()=>undefined))||'Tango';
		},
		// the GuestIconLookup search path of vgtk/platform/worker.ts
		iconRoots:[home+'/.icons',...dataDirs.map(dir=>dir+'/icons'),'/usr/share/pixmaps'],
		userDatabase:async()=>parseUserDatabase(await text('/etc/passwd'),await text('/etc/group')),
	};
}
