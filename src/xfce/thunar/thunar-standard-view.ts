// Thunar 4.21.7 c5787ce8, thunar/thunar-standard-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Worker-side current-directory, history, folder/loading binding, selection,
// reload, activation and shared model. UI scroll/selection is represented by
// URI messages. Search, DnD, file operation actions and recursive expansion
// remain pending.
import { GObject } from '../../vgtk/object';
import type { CloneValue, ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/shell';
import { ThunarFile, ThunarFileCache, GioError, fileLocation, localLocation } from './thunar-file';
import { ThunarFolderCache, type ThunarFolder } from './thunar-folder';
import { ThunarHistory, type HistoryMenuServices } from './thunar-history';
import { ThunarTreeViewModel, type FileRow, type FileRowMetadata } from './thunar-tree-view-model';
import { ThunarColumnModel } from './thunar-column-model';
import { ThunarFileMetadata } from './thunar-file-metadata';
import { ThunarPreferences, readLegacyConfiguration } from './thunar-preferences';
import { columns, zoomLevelToIconSize, zoomLevels, type ThunarColumn } from './thunar-enum-types';
import { formatSize, getStatusbarTextForFiles, getStatusbarTextForSingleFile } from './thunar-util';
import type { NavigatorFile, ThunarNavigator } from './thunar-navigator';

export type ThunarViewType='ThunarDetailsView'|'ThunarIconView'|'ThunarCompactView';
export const isThunarViewType=(value:unknown):value is ThunarViewType=>value==='ThunarDetailsView'||value==='ThunarIconView'||value==='ThunarCompactView';
export interface DetailsColumnState { column:ThunarColumn; visible:boolean; width:number }
export interface StandardViewState {
	directory:string|null;
	displayName:string;
	fullParsedPath:string;
	loading:boolean;
	rows:FileRow[];
	selected:string[];
	columns:DetailsColumnState[];
	sortColumn:ThunarColumn;
	sortOrder:'ascending'|'descending';
	iconSize:number;
	fixedColumns:boolean;
	singleClick:boolean;
	canBack:boolean;
	canForward:boolean;
	statusbarText:string;
	viewType:ThunarViewType;
	zoomLevel:string;
	textBesideIcons:boolean;
	compactMaxChars:number;
}
interface StandardViewServices {
	files:ThunarFileCache;
	folders:ThunarFolderCache;
	preferences:ThunarPreferences;
	metadata:Pick<ThunarFileMetadata,'describe'|'icon'>;
	home:string;
	scale:()=>number;
	launch:(uri:string)=>Promise<void>;
	error:(error:unknown)=>void;
	freeSpace?:(path:string)=>Promise<number|undefined>;
}
export class ThunarStandardView extends GObject implements ThunarNavigator {
	readonly history:ThunarHistory;
	readonly model:ThunarTreeViewModel;
	readonly columnModel:ThunarColumnModel;
	private readonly releaseColumnModel:()=>void;
	private readonly columnSignal:number;
	private readonly services:StandardViewServices;
	private currentDirectory:ThunarFile|null=null;
	private folder?:{folder:ThunarFolder;release:()=>void};
	private dirSignals:number[]=[];
	private folderSignals:number[]=[];
	private prefSignals:number[]=[];
	private selectedFiles:string[]=[];
	private filesToSelect:string[]|null=null;
	private metadataGeneration=0;
	private directoryGeneration=0;
	private navigationIntent=0;
	private navigation?:Promise<void>;
	private publishQueued=false;
	private viewDisposed=false;
	private loading=false;
	private viewType:ThunarViewType='ThunarDetailsView';
	private freeBytes:number|undefined;
	private freeGeneration=0;
	constructor(services:StandardViewServices) {
		super();this.services=services;
		this.history=new ThunarHistory({
			lookup:file=>services.files.getForUri(file.uri).catch(()=>null),
			errorNotFound:file=>services.error(new GioError('NOT_FOUND','Failed to open directory "'+file.displayName+'"')),
		});
		this.model=new ThunarTreeViewModel(services.preferences);
		const columnLease=ThunarColumnModel.acquire(services.preferences,services.error);
		this.columnModel=columnLease.model;this.releaseColumnModel=columnLease.release;
		this.history.connect('change-directory',(_sender,file:NavigatorFile)=>{
			const task=this.setCurrentDirectory(file,true);this.navigation=task;
			void task.catch(services.error).finally(()=>{if(this.navigation===task)this.navigation=undefined});
		});
		this.history.connect('history-changed',()=>this.publish());
		this.model.connect('rows-changed',()=>{this.reconcileSelection();this.publish()});
		this.model.connect('notify::loading',()=>this.setLoading(this.model.getLoading()));
		this.columnSignal=this.columnModel.connect('columns-changed',()=>this.publish());
		for(const name of ['last-details-view-zoom-level','last-icon-view-zoom-level','last-compact-view-zoom-level','misc-folder-item-count','last-show-hidden']){
			this.prefSignals.push(services.preferences.connect('notify::'+name,()=>this.requestMetadata()));
		}
		for(const name of ['last-details-view-fixed-columns','misc-single-click','misc-status-bar-active-info','misc-date-style','misc-date-custom-style','misc-file-size-binary','misc-text-beside-icons','misc-compact-view-max-chars']){
			this.prefSignals.push(services.preferences.connect('notify::'+name,()=>this.publish()));
		}
	}
	getCurrentDirectory():ThunarFile|null{return this.currentDirectory}
	getLoading():boolean{return this.loading}
	getSelectedFiles():readonly string[]{return [...this.selectedFiles]}
	override getProperty<T>(name:string):T {
		switch(name){
			case 'current-directory':return this.currentDirectory as T;
			case 'loading':return this.loading as T;
			case 'selected-files':return this.getSelectedFiles() as T;
			case 'display-name':return (this.currentDirectory?.displayName??'') as T;
			case 'full-parsed-path':return (this.currentDirectory?.path??this.currentDirectory?.uri??'') as T;
			default:return super.getProperty<T>(name);
		}
	}
	override setProperty(name:string,value:unknown):void {
		if(name==='current-directory'){
			const task=this.setCurrentDirectory(value as NavigatorFile|null,true);this.navigation=task;
			void task.catch(this.services.error).finally(()=>{if(this.navigation===task)this.navigation=undefined});return;
		}
		if(name==='selected-files'){this.setSelectedFiles(value as string[]);return}
		super.setProperty(name,value);
	}
	private disconnectDirectory():void {
		for(const id of this.dirSignals)this.currentDirectory?.disconnect(id);
		this.dirSignals=[];
		if(this.folder){
			for(const id of this.folderSignals)this.folder.folder.disconnect(id);
			this.folderSignals=[];this.model.setFolder(null);
			this.folder.release();this.folder=undefined;
		}
	}
	async setCurrentDirectory(file:NavigatorFile|null,_grabFocus=true):Promise<void> {
		const intent=++this.navigationIntent;
		if(this.viewDisposed)return;
		let directory:ThunarFile|null;
		try{directory=file===null?null:file instanceof ThunarFile?file:await this.services.files.getForUri(file.uri)}
		catch(error){if(intent===this.navigationIntent&&!this.viewDisposed)throw error;return}
		await this.applyCurrentDirectory(directory,intent);
	}
	private async applyCurrentDirectory(directory:ThunarFile|null,intent:number):Promise<void>{
		if(this.viewDisposed||intent!==this.navigationIntent||this.currentDirectory===directory)return;
		if(directory&&!directory.isDirectory())throw new GioError('NOT_DIRECTORY','Not a directory');
		const generation=++this.directoryGeneration;
		this.metadataGeneration++;
		this.filesToSelect=null;
		this.disconnectDirectory();
		this.selectedFiles=[];
		this.currentDirectory=directory;this.freeBytes=undefined;this.refreshFreeSpace();
		if(!directory){this.setLoading(false);this.notify('current-directory');this.publish();return}
		this.dirSignals=[
			directory.connect('destroy',()=>{void this.loadFallbackDirectory(directory).catch(this.services.error)}),
			directory.connect('changed',()=>{this.notify('display-name');this.notify('full-parsed-path');this.publish()}),
		];
		await this.history.setCurrentDirectory(directory,true);
		if(this.viewDisposed||generation!==this.directoryGeneration)return;
		const folder=this.services.folders.getForFile(directory);
		this.folder=folder;
		for(const name of ['files-added','files-removed','files-changed'])this.folderSignals.push(folder.folder.connect(name,()=>this.requestMetadata()));
		this.folderSignals.push(folder.folder.connect('error',(_sender,error)=>this.services.error(error)));
		this.model.setFolder(folder.folder);
		this.setLoading(folder.folder.getLoading());
		this.notify('current-directory');this.notify('display-name');this.notify('full-parsed-path');
		this.emit('directory-changed',directory);
		await this.restoreSelectionFromHistory(directory,generation);
		if(this.viewDisposed||generation!==this.directoryGeneration)return;
		this.requestMetadata();this.publish();
	}
	private async restoreSelectionFromHistory(directory:ThunarFile,generation:number):Promise<void> {
		for(const peek of [()=>this.history.peekForward(),()=>this.history.peekBack()]){
			const file=await peek();
			if(this.viewDisposed||generation!==this.directoryGeneration)return;
			if(file instanceof ThunarFile&&directory.isParent(file)){this.setSelectedFiles([file.uri]);return}
		}
	}
	private async loadFallbackDirectory(previous:ThunarFile):Promise<void> {
		if(this.currentDirectory!==previous||this.viewDisposed)return;
		let parent=previous.getParentLocation();
		while(parent){
			const file=await this.services.files.get(parent).catch(()=>null);
			if(this.currentDirectory!==previous||this.viewDisposed)return;
			if(file?.isDirectory()){await this.setCurrentDirectory(file);return}
			parent=file?file.getParentLocation():parent.path!==null&&parent.path!=='/'?localLocation(parent.path.slice(0,parent.path.lastIndexOf('/'))||'/'):null;
		}
		if(this.currentDirectory===previous)await this.navigate(this.services.home);
	}
	private setLoading(loading:boolean):void {
		if(this.loading===loading)return;
		this.loading=loading;
		if(!loading&&this.filesToSelect){
			const files=this.filesToSelect;this.filesToSelect=null;this.setSelectedFiles(files);
		}
		this.notify('loading');this.publish();
	}
	setSelectedFiles(uris:readonly string[]):void {
		if(this.loading){this.filesToSelect=[...new Set(uris)];return}
		this.setSelectionFromView(uris);
	}
	// The widget actions affect currently available rows, not a later folder load.
	setSelectionFromView(uris:readonly string[]):void{
		this.filesToSelect=null;
		const requested=new Set(uris);
		const next=this.model.getFiles().filter(file=>requested.has(file.uri)).map(file=>file.uri);
		if(next.length===this.selectedFiles.length&&next.every((uri,i)=>uri===this.selectedFiles[i]))return;
		this.selectedFiles=next;this.notify('selected-files');this.publish();
	}
	selectAllFiles():void{this.setSelectionFromView(this.model.getFiles().map(file=>file.uri))}
	unselectAllFiles():void{this.setSelectionFromView([])}
	invertSelection():void{
		const selected=new Set(this.selectedFiles);
		this.setSelectionFromView(this.model.getFiles().filter(file=>!selected.has(file.uri)).map(file=>file.uri));
	}
	private reconcileSelection():void {
		// Do not replace a pending selection requested while a folder is loading.
		const selected=new Set(this.selectedFiles);
		const next=this.model.getFiles().filter(file=>selected.has(file.uri)).map(file=>file.uri);
		if(next.length!==this.selectedFiles.length||next.some((uri,i)=>uri!==this.selectedFiles[i])){this.selectedFiles=next;this.notify('selected-files')}
	}
	async navigate(uri:string):Promise<void> {
		const intent=++this.navigationIntent;
		if(this.viewDisposed)return;
		let file:ThunarFile;
		try{file=await this.services.files.getForUri(uri,this.currentDirectory?.path??this.services.home)}
		catch(error){if(intent===this.navigationIntent&&!this.viewDisposed)throw error;return}
		await this.applyCurrentDirectory(file,intent);
	}
	async back():Promise<void>{await this.history.actionBack();await this.navigation;this.publish()}
	async forward():Promise<void>{await this.history.actionForward();await this.navigation;this.publish()}
	async up():Promise<void>{
		const parent=this.currentDirectory?.getParentLocation();if(parent)await this.navigate(parent.uri);
	}
	async activate(uri:string):Promise<void>{
		const file=this.model.getFiles().find(f=>f.uri===uri);if(!file)return;
		if(file.isDirectory())await this.setCurrentDirectory(file);
		else await this.services.launch(file.uri);
	}
	async reload():Promise<void>{await this.folder?.folder.reload(true);this.refreshFreeSpace()}
	private refreshFreeSpace():void {
		const generation=++this.freeGeneration,path=this.currentDirectory?.path;
		if(!path||!this.services.freeSpace)return;
		void this.services.freeSpace(path).then(bytes=>{
			if(!this.viewDisposed&&generation===this.freeGeneration){this.freeBytes=bytes;this.publish()}
		}).catch(()=>{});
	}
	statusbarText():string {
		const prefs=this.services.preferences;
		if(this.loading)return 'Loading folder contents...';
		const options={active:prefs.getProperty<number>('misc-status-bar-active-info'),showHidden:prefs.getProperty<boolean>('last-show-hidden'),binary:prefs.getProperty<boolean>('misc-file-size-binary'),dateStyle:prefs.getProperty<string>('misc-date-style'),dateCustomStyle:prefs.getProperty<string|null>('misc-date-custom-style')};
		const selected=this.model.getFiles().filter(file=>this.selectedFiles.includes(file.uri));
		if(selected.length===1)return getStatusbarTextForSingleFile(selected[0],options,this.model.getValue(selected[0],'THUNAR_COLUMN_TYPE'));
		if(selected.length>1)return 'Selection: '+getStatusbarTextForFiles(selected,options);
		const text=getStatusbarTextForFiles(this.model.getAllFiles(),options);
		return this.freeBytes===undefined?text:text+'  |  Free space: '+formatSize(this.freeBytes,options.binary);
	}
	getViewType():ThunarViewType{return this.viewType}
	setViewType(type:ThunarViewType):void{
		if(this.viewType===type)return;
		this.viewType=type;this.requestMetadata();this.publish();
	}
	private zoomProperty():'last-details-view-zoom-level'|'last-icon-view-zoom-level'|'last-compact-view-zoom-level'{
		return this.viewType==='ThunarIconView'?'last-icon-view-zoom-level':this.viewType==='ThunarCompactView'?'last-compact-view-zoom-level':'last-details-view-zoom-level';
	}
	private zoomLevel():string{return this.services.preferences.getProperty(this.zoomProperty())}
	async zoom(delta:-1|0|1):Promise<void>{
		const levels=zoomLevels.map(n=>'THUNAR_ZOOM_LEVEL_'+n+'_PERCENT');
		const index=levels.indexOf(this.zoomLevel());
		const defaultLevel=this.viewType==='ThunarIconView'?100:this.viewType==='ThunarCompactView'?25:38;
		const next=delta===0?'THUNAR_ZOOM_LEVEL_'+defaultLevel+'_PERCENT':levels[Math.min(levels.length-1,Math.max(0,index+delta))];
		await this.services.preferences.set(this.zoomProperty(),next);
	}
	private iconSize():number{return zoomLevelToIconSize(this.zoomLevel())}
	requestMetadata():void {
		const generation=++this.metadataGeneration;
		const files=this.model.getAllFiles(),size=this.iconSize(),scale=this.services.scale();
		const count=this.services.preferences.getProperty<string>('misc-folder-item-count')!=='THUNAR_FOLDER_ITEM_COUNT_NEVER';
		void(async()=>{
			for(let offset=0;offset<files.length;offset+=16){
				if(this.viewDisposed||generation!==this.metadataGeneration)return;
				const entries=await Promise.all(files.slice(offset,offset+16).map(async file=>[file,await this.services.metadata.describe(file,size,scale,count).catch(()=>({}))] as const));
				if(this.viewDisposed||generation!==this.metadataGeneration)return;
				this.model.setMetadata(new Map<ThunarFile,FileRowMetadata>(entries));
			}
		})().catch(this.services.error);
	}
	async sort(column:ThunarColumn):Promise<void>{
		const order=column===this.model.getSortColumn()&&this.model.getSortOrder()==='ascending'?'descending':'ascending';
		await this.model.setSortColumnId(column,order);
	}
	snapshot():StandardViewState {
		const directory=this.currentDirectory;
		return {
			directory:directory?.uri??null,displayName:directory?.displayName??'',fullParsedPath:directory?.path??directory?.uri??'',
			loading:this.loading,rows:this.model.snapshot(),selected:[...this.selectedFiles],
			columns:this.columnModel.getColumnOrder().map(column=>({
				column,width:this.columnModel.getColumnWidth(column),
				visible:column==='THUNAR_COLUMN_DATE_DELETED'?directory?.isTrashed()??false:
					column==='THUNAR_COLUMN_RECENCY'||column==='THUNAR_COLUMN_LOCATION'?directory?.isRecent()??false:
					this.columnModel.getColumnVisible(column),
			})),
			sortColumn:this.model.getSortColumn(),sortOrder:this.model.getSortOrder(),iconSize:this.iconSize(),
			fixedColumns:this.services.preferences.getProperty('last-details-view-fixed-columns'),
			singleClick:this.services.preferences.getProperty('misc-single-click'),
			canBack:this.history.hasBack(),canForward:this.history.hasForward(),statusbarText:this.statusbarText(),viewType:this.viewType,zoomLevel:this.zoomLevel(),
			textBesideIcons:this.services.preferences.getProperty('misc-text-beside-icons'),compactMaxChars:this.services.preferences.getProperty('misc-compact-view-max-chars'),
		};
	}
	private publish():void {
		if(this.publishQueued||this.viewDisposed)return;
		this.publishQueued=true;queueMicrotask(()=>{this.publishQueued=false;if(!this.viewDisposed)this.emit('state-changed',this.snapshot())});
	}
	override dispose():void {
		if(this.viewDisposed)return;
		this.viewDisposed=true;this.metadataGeneration++;this.directoryGeneration++;
		this.disconnectDirectory();
		for(const id of this.prefSignals)this.services.preferences.disconnect(id);
		this.model.dispose();this.columnModel.disconnect(this.columnSignal);this.releaseColumnModel();this.history.dispose();super.dispose();
	}
}

// Isolated worker factory, also used by the eventual persistent window owner.
// No registration/activation suppression until the entire port passes.
export async function createStandardViewSession(context:WorkerContext){
	const {services}=context;
	const home=services.env.HOME??'/home/user';
	const preferences=new ThunarPreferences(services.xfconf.channel('thunar'),{trash:false,metadata:false});
	await preferences.init(()=>readLegacyConfiguration(services.fs,[services.env.XDG_CONFIG_HOME??home+'/.config',...(services.env.XDG_CONFIG_DIRS??'/etc/xdg').split(':')]));
	const files=new ThunarFileCache(services.fs),folders=new ThunarFolderCache(services.fs,files);
	const metadata=new ThunarFileMetadata(services.fs,services.icons,services.env);
	const error=(error:unknown)=>context.send('error',error instanceof Error?error.message:String(error));
	const scale=()=>services.display.monitors().find(m=>m.id===services.display.activeMonitor())?.scale??1;
	const statfs=(services.fs as typeof services.fs & {statfs?(path:string):Promise<{freeBytes:number|bigint}>}).statfs;
	const view=new ThunarStandardView({files,folders,preferences,metadata,home,scale,launch:uri=>services.launcher.openUri(uri),error,freeSpace:statfs?async path=>Number((await statfs.call(services.fs,path)).freeBytes):undefined});
	view.connect('state-changed',(_sender,state:StandardViewState)=>context.send('state',state as unknown as CloneValue));
	const stopScale=services.display.subscribe(()=>view.requestMetadata());
	const stopIcons=services.icons.subscribe(()=>view.requestMetadata());
	const menus:HistoryMenuServices={
		homeUri:localLocation(home).uri,
		parseName:uri=>{try{return fileLocation(uri).path??uri}catch{return uri}},
		cachedFileIcon:async(uri,size,scale)=>{
			const file=files.cacheLookup(fileLocation(uri));return file?metadata.icon(file,size,scale):undefined;
		},
		lookupIcon:async(name,size,scale)=>(await services.icons.lookup(name,size,scale))?.url,
	};
	return {
		view,preferences,files,metadata,home,scale,
		async receive(message:ProgramMessage){
			try{
				const payload=message.payload;
				switch(message.type){
					case 'open':if(typeof payload==='string')await view.navigate(payload);break;
					case 'back':await view.back();break;
					case 'forward':await view.forward();break;
					case 'up':await view.up();break;
					case 'reload':await view.reload();break;
					case 'activate':if(typeof payload==='string')await view.activate(payload);break;
					case 'selection':if(Array.isArray(payload)&&payload.every(x=>typeof x==='string'))view.setSelectionFromView(payload as string[]);break;
					case 'select-all':view.selectAllFiles();break;
					case 'select-none':view.unselectAllFiles();break;
					case 'invert-selection':view.invertSelection();break;
					case 'sort':if(typeof payload==='string'&&columns.includes(payload as ThunarColumn))await view.sort(payload as ThunarColumn);break;
					case 'column-order':if(Array.isArray(payload)&&payload.every(x=>typeof x==='string'))await view.columnModel.saveColumnOrder(payload as ThunarColumn[]);break;
					case 'show-hidden':if(typeof payload==='boolean')await preferences.set('last-show-hidden',payload);break;
					case 'history-menu':if(payload==='back'||payload==='forward')context.send('history-menu',{type:payload,entries:await view.history.prepareMenu(payload,scale(),menus)} as unknown as CloneValue);break;
					case 'history-activate':{
						const data=payload as {type?:unknown;id?:unknown}|undefined;
						if(data&&(data.type==='back'||data.type==='forward')&&typeof data.id==='number')await view.history.activateMenu(data.type,data.id);
						break;
					}
				}
			}catch(err){error(err)}
		},
		dispose(){stopScale();stopIcons();view.dispose();folders.dispose();files.dispose();preferences.dispose()},
	};
}

export async function createStandardViewWorker(context:WorkerContext):Promise<WorkerProgram>{return createStandardViewSession(context)}
