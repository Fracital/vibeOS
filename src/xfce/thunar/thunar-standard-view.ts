// Thunar 4.21.7 c5787ce8, thunar/thunar-standard-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Worker-side current-directory, history, folder/loading binding, selection,
// reload, activation and shared model. UI scroll/selection is represented by
// URI messages. Search, DnD, file operation actions and recursive expansion
// remain pending.
import { GObject } from '../../vgtk/object';
import type { CloneValue, ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/shell';
import { ThunarFile, ThunarFileCache, GioError, fileLocation, localLocation } from './thunar-file';
import { ThunarFolderCache, withLocalTrashFs, type ThunarFolder } from './thunar-folder';
import { ThunarHistory, isHistoryMenuRequest, sameHistoryMenuRequest, type HistoryMenuRequest, type HistoryMenuServices } from './thunar-history';
import { ThunarTreeViewModel, type FileRow, type FileRowMetadata } from './thunar-tree-view-model';
import { ThunarColumnModel } from './thunar-column-model';
import {launchDefaultHandler} from './thunar-file-applications';
import { createGvfsMetadataWriter, ThunarFileMetadata } from './thunar-file-metadata';
import { ThunarContentTypes } from './thunar-content-types';
import { createExecutePolicy, executeThunarFile } from './thunar-launcher';
import { ThunarPreferences, ensureDefaultThumbnailMode, readLegacyConfiguration } from './thunar-preferences';
import { ThunarThumbnailer } from './thunar-thumbnailer';
import { columns, zoomLevelToIconSize, zoomLevels, type ThunarColumn } from './thunar-enum-types';
import { formatSize, getStatusbarTextForFiles, getStatusbarTextForSingleFile } from './thunar-util';
import type { NavigatorFile, ThunarNavigator } from './thunar-navigator';

export type ThunarViewType='ThunarDetailsView'|'ThunarIconView'|'ThunarCompactView';
export const isThunarViewType=(value:unknown):value is ThunarViewType=>value==='ThunarDetailsView'||value==='ThunarIconView'||value==='ThunarCompactView';
export interface DetailsColumnState { column:ThunarColumn; visible:boolean; width:number }
export interface ViewScrollRequest {
	serial:number; uri:string; useAlign:boolean; rowAlign:number; colAlign:number;
}
export interface ViewCursorRequest {serial:number;uri:string}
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
	scrollRequest?:ViewScrollRequest;
	cursorRequest?:ViewCursorRequest;
}
interface StandardViewServices {
	files:ThunarFileCache;
	folders:ThunarFolderCache;
	preferences:ThunarPreferences;
	metadata:Pick<ThunarFileMetadata,'describe'|'icon'>;
	thumbnailer?:Pick<ThunarThumbnailer,'shouldThumbnail'|'peek'|'thumbnail'>;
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
	// thunar_standard_view_scroll_position_save: GFile directory -> first visible GFile.
	private readonly scrollToFiles=new Map<string,string>();
	private visibleAnchor?:{directory:string;uri:string;viewType:ThunarViewType};
	private scrollSerial=0;
	private scrollRequest?:ViewScrollRequest;
	private cursorRequest?:ViewCursorRequest;
	private deferredScroll?:{uri:string;select:boolean;useAlign:boolean;rowAlign:number;colAlign:number};
	private historyReadyGeneration=-1;
	private previousHistoryFile:NavigatorFile|null=null;
	private restoreAfterLoad=false;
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
		for(const name of ['last-details-view-zoom-level','last-icon-view-zoom-level','last-compact-view-zoom-level','misc-folder-item-count','last-show-hidden','misc-thumbnail-mode','misc-thumbnail-max-file-size']){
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
	private directoryRetention?:()=>void;
	private disconnectDirectory():void {
		this.directoryRetention?.();this.directoryRetention=undefined;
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
		this.scrollRequest=undefined;this.cursorRequest=undefined;this.deferredScroll=undefined;
		this.historyReadyGeneration=-1;this.previousHistoryFile=null;this.restoreAfterLoad=true;
		this.disconnectDirectory();
		this.selectedFiles=[];this.visibleAnchor=undefined;
		this.currentDirectory=directory;this.freeBytes=undefined;this.refreshFreeSpace();
		if(!directory){this.setLoading(false);this.notify('current-directory');this.publish();return}
		this.directoryRetention=this.services.files.retain(directory);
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
		this.historyReadyGeneration=generation;
		this.finishScrollRestore();
		this.requestMetadata();this.publish();
	}
	private async restoreSelectionFromHistory(directory:ThunarFile,generation:number):Promise<void> {
		const forward=await this.history.peekForward();
		if(this.viewDisposed||generation!==this.directoryGeneration)return;
		const forwardIsChild=forward instanceof ThunarFile&&directory.isParent(forward);
		// Selection tries back if forward is not a child. Scroll restoration
		// uses forward whenever it exists, even if it is not a child.
		const back=forwardIsChild?null:await this.history.peekBack();
		if(this.viewDisposed||generation!==this.directoryGeneration)return;
		this.previousHistoryFile=forward??back;
		const selected=forwardIsChild?forward:back;
		if(selected instanceof ThunarFile&&directory.isParent(selected))this.setSelectedFiles([selected.uri]);
	}
	// A visible range report comes from the actual active tree/icon widget.
	recordVisibleRange(directory:string,firstUri:string,viewType:ThunarViewType):void{
		if(this.viewDisposed||directory!==this.currentDirectory?.uri||viewType!==this.viewType)return;
		if(this.model.getFiles().some(file=>file.uri===firstUri)){
			this.scrollToFiles.set(directory,firstUri);
			this.visibleAnchor={directory,uri:firstUri,viewType};
		}
	}
	getFirstVisibleFile():string|null{
		const a=this.visibleAnchor;
		return a&&a.directory===this.currentDirectory?.uri&&a.viewType===this.viewType&&this.model.getFiles().some(file=>file.uri===a.uri)?a.uri:null;
	}
	private requestScroll(uri:string,useAlign:boolean,rowAlign:number,colAlign:number):void{
		this.scrollRequest={serial:++this.scrollSerial,uri,useAlign,rowAlign,colAlign};
		this.publish();
	}
	private requestCursor(uri:string):void{
		this.cursorRequest={serial:++this.scrollSerial,uri};
		this.publish();
	}
	// thunar_standard_view_scroll_to_file: defer while loading, replace the
	// previous request, locate the file by URI, optionally replace selection.
	scrollToFile(uri:string,select=false,useAlign=false,rowAlign=0,colAlign=0):void{
		this.deferredScroll=undefined;
		if(this.loading){this.deferredScroll={uri,select,useAlign,rowAlign,colAlign};return}
		if(!this.model.getFiles().some(file=>file.uri===uri))return;
		if(select)this.setSelectionFromView([uri]);
		this.requestScroll(uri,useAlign,rowAlign,colAlign);
	}
	private finishScrollRestore():void{
		if(this.loading||!this.restoreAfterLoad||this.historyReadyGeneration!==this.directoryGeneration)return;
		this.restoreAfterLoad=false;
		const pending=this.deferredScroll;this.deferredScroll=undefined;
		if(pending){
			this.scrollToFile(pending.uri,pending.select,pending.useAlign,pending.rowAlign,pending.colAlign);
			return;
		}
		// thunar_standard_view_set_loading restores the saved anchor only in
		// details view, and only when navigating to a parent of the history file.
		const directory=this.currentDirectory,previous=this.previousHistoryFile;
		if(this.viewType!=='ThunarDetailsView'||!directory||!(previous instanceof ThunarFile)||!directory.isParent(previous))return;
		const firstUri=this.scrollToFiles.get(directory.uri);
		if(firstUri&&this.services.files.cacheLookup(fileLocation(firstUri)))this.scrollToFile(firstUri,false,true,0,0);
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
		if(loading)this.restoreAfterLoad=true;
		if(!loading&&this.filesToSelect){
			const files=this.filesToSelect;this.filesToSelect=null;this.setSelectedFiles(files);
		}
		if(!loading)this.finishScrollRestore();
		this.notify('loading');this.publish();
	}
	setSelectedFiles(uris:readonly string[]):void {
		if(this.loading){this.filesToSelect=[...new Set(uris)];return}
		this.setSelectionFromView(uris);
		const first=this.selectedFiles[0];
		if(first){this.requestCursor(first);this.requestScroll(first,false,0,0)}
	}
	// Pattern results are in reverse tree traversal order. Upstream positions
	// the cursor at the last path (the first displayed match) before selection.
	selectByPattern(pattern:string,caseSensitive=false,matchDiacritics=false):void{
		const extended=/[*?]/.test(pattern)?pattern:'*'+pattern+'*';
		const matches=this.model.getPathsForPattern(extended,caseSensitive,matchDiacritics);
		this.setSelectionFromView(matches);
		const first=matches.at(-1);
		if(first){this.requestCursor(first);this.requestScroll(first,false,0,0)}
	}
	// The widget actions affect currently available rows, not a later folder load.
	setSelectionFromView(uris:readonly string[]):void{
		this.filesToSelect=null;
		const requested=new Set(uris);
		const next=this.model.getFiles().filter(file=>requested.has(file.uri)).map(file=>file.uri);
		if(next.length===this.selectedFiles.length&&next.every((uri,i)=>uri===this.selectedFiles[i]))return;
		this.scrollRequest=undefined;this.cursorRequest=undefined;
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
	async activateHistoryMenu(type:'back'|'forward',id:number):Promise<void>{await this.history.activateMenu(type,id);await this.navigation;this.publish()}
	async up():Promise<void>{
		const parent=this.currentDirectory?.getParentLocation();if(parent)await this.navigate(parent.uri);
	}
	async activate(uri:string):Promise<void>{
		const file=this.model.getFiles().find(f=>f.uri===uri);if(!file)return;
		if(file.isDirectory())await this.setCurrentDirectory(file);
		else await this.services.launch(file.uri);
	}
	async reload():Promise<void>{await this.folder?.folder.reload(true);this.refreshFreeSpace()}
	refreshFreeSpace():void {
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
		this.viewType=type;this.scrollRequest=undefined;this.cursorRequest=undefined;this.requestMetadata();this.publish();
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
		const thumbnailer=this.services.thumbnailer;
		void(async()=>{
			for(let offset=0;offset<files.length;offset+=16){
				if(this.viewDisposed||generation!==this.metadataGeneration)return;
				const entries=await Promise.all(files.slice(offset,offset+16).map(async file=>{
					const meta:FileRowMetadata=await this.services.metadata.describe(file,size,scale,count).catch(()=>({}));
					const cachedThumb=thumbnailer?.peek(file);
					if(cachedThumb){
						meta.iconUrl=cachedThumb;
						void file.updateThumbnail('ready','normal',async()=>cachedThumb);
					}
					return [file,meta] as const;
				}));
				if(this.viewDisposed||generation!==this.metadataGeneration)return;
				this.model.setMetadata(new Map<ThunarFile,FileRowMetadata>(entries));
			}
			if(!thumbnailer||this.viewDisposed||generation!==this.metadataGeneration)return;
			const pendingThumbs=this.model.getFiles().filter(file=>thumbnailer.shouldThumbnail(file)&&thumbnailer.peek(file)===undefined);
			for(let offset=0;offset<pendingThumbs.length;offset+=4){
				if(this.viewDisposed||generation!==this.metadataGeneration)return;
				const batch=pendingThumbs.slice(offset,offset+4);
				const updates=new Map<ThunarFile,Partial<FileRowMetadata>>();
				await Promise.all(batch.map(async file=>{
					const url=await thumbnailer.thumbnail(file).catch(()=>null);
					if(url){
						updates.set(file,{iconUrl:url});
						await file.updateThumbnail('ready','normal',async()=>url);
					}else{
						await file.updateThumbnail('none','normal',async()=>null);
					}
				}));
				if(this.viewDisposed||generation!==this.metadataGeneration)return;
				if(updates.size)this.model.patchMetadata(updates);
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
			scrollRequest:this.scrollRequest?{...this.scrollRequest}:undefined,cursorRequest:this.cursorRequest?{...this.cursorRequest}:undefined,
		};
	}
	private publish():void {
		if(this.publishQueued||this.viewDisposed)return;
		this.publishQueued=true;queueMicrotask(()=>{this.publishQueued=false;if(!this.viewDisposed)this.emit('state-changed',this.snapshot())});
	}
	override dispose():void {
		if(this.viewDisposed)return;
		this.viewDisposed=true;this.metadataGeneration++;this.directoryGeneration++;
		this.scrollToFiles.clear();this.deferredScroll=undefined;
		this.disconnectDirectory();
		for(const id of this.prefSignals)this.services.preferences.disconnect(id);
		this.model.dispose();this.columnModel.disconnect(this.columnSignal);this.releaseColumnModel();this.history.dispose();super.dispose();
	}
}

// The window owner shares the upstream file/folder caches and preferences
// across its views; each session owns its navigation and selection state.
export interface StandardViewResources {
	readonly files:ThunarFileCache;
	readonly folders:ThunarFolderCache;
	readonly preferences:ThunarPreferences;
	readonly metadata:ThunarFileMetadata;
	readonly metadataWriter:ReturnType<typeof createGvfsMetadataWriter>;
	readonly thumbnailer:ThunarThumbnailer;
	readonly types:ThunarContentTypes;
	readonly home:string;
	readonly scale:()=>number;
	// set by the window: shows the application chooser for a file without a
	// default handler (thunar_action_manager_open_files) and says whether it did
	chooserForFile?:(file:ThunarFile)=>Promise<boolean>;
	dispose():void;
}
export interface StandardViewSession extends WorkerProgram {
	readonly view:ThunarStandardView;
	readonly resources:StandardViewResources;
	readonly files:ThunarFileCache;
	readonly folders:ThunarFolderCache;
	readonly preferences:ThunarPreferences;
	readonly metadata:ThunarFileMetadata;
	readonly metadataWriter:ReturnType<typeof createGvfsMetadataWriter>;
	readonly thumbnailer:ThunarThumbnailer;
	readonly types:ThunarContentTypes;
	readonly home:string;
	readonly scale:()=>number;
	receive(message:ProgramMessage):Promise<void>;
	dispose():void;
}
interface PoolLifetime {services:WorkerContext['services']; refs:number; closed:boolean; finalize:()=>void}
const resourceLifetimes=new WeakMap<StandardViewResources,PoolLifetime>();
export async function createStandardViewResources(context:WorkerContext):Promise<StandardViewResources>{
	const {services}=context;
	const home=services.env.HOME??'/home/user';
	const configHome=services.env.XDG_CONFIG_HOME??home+'/.config';
	const preferences=new ThunarPreferences(services.xfconf.channel('thunar'),{trash:false,metadata:false});
	try{
		await preferences.init(()=>readLegacyConfiguration(services.fs,[configHome,...(services.env.XDG_CONFIG_DIRS??'/etc/xdg').split(':')]));
		await ensureDefaultThumbnailMode(preferences,services.fs,configHome);
	}catch(error){preferences.dispose();throw error}
	const dataHome=services.env.XDG_DATA_HOME||home+'/.local/share';
	const trashFs=withLocalTrashFs(services.fs,dataHome);
	const files=new ThunarFileCache(trashFs),folders=new ThunarFolderCache(trashFs,files);
	const metadata=new ThunarFileMetadata(services.fs,services.icons,services.env);
	const metadataWriter=createGvfsMetadataWriter();
	const thumbnailer=new ThunarThumbnailer(trashFs,preferences);
	const types=new ThunarContentTypes(services,metadata);
	const scale=()=>services.display.monitors().find(m=>m.id===services.display.activeMonitor())?.scale??1;
	const lifetime:PoolLifetime={services,refs:0,closed:false,finalize:()=>{thumbnailer.dispose();folders.dispose();files.dispose();preferences.dispose()}};
	const resources:StandardViewResources={files,folders,preferences,metadata,metadataWriter,thumbnailer,types,home,scale,dispose(){
		if(lifetime.closed)return;
		lifetime.closed=true;
		if(!lifetime.refs)lifetime.finalize();
	}};
	resourceLifetimes.set(resources,lifetime);
	return resources;
}

// One-argument callers retain the isolated worker behavior.
export async function createStandardViewSession(context:WorkerContext,shared?:StandardViewResources):Promise<StandardViewSession>{
	const {services}=context;
	const resources=shared??await createStandardViewResources(context);
	const lifetime=resourceLifetimes.get(resources);
	if(!lifetime||lifetime.closed||lifetime.services!==services)throw Error('Invalid or closed Thunar view resources');
	lifetime.refs++;
	const {files,folders,preferences,metadata,thumbnailer,home,scale}=resources;
	let disposed=false;
	const send=(type:string,payload?:CloneValue)=>{if(!disposed)context.send(type,payload)};
	const error=(error:unknown)=>send('error',error instanceof Error?error.message:String(error));
	const statfs=services.fs.statfs;
	const view=new ThunarStandardView({files,folders,preferences,metadata,thumbnailer,home,scale,launch:async uri=>{
		const file=await files.getForUri(uri);
		const policy=await createExecutePolicy({env:services.env,prefs:preferences,metadata,types:resources.types});
		const executable=await files.canExecute(file,policy);
		if(executable.canExecute){
			await executeThunarFile({files,fs:services.fs,env:services.env,launcher:services.launcher,policy},file,null,false,[]);
			return;
		}
		if(services.appInfo){
			if(await resources.chooserForFile?.(file))return;
			await launchDefaultHandler(file,services.appInfo,{contentType:f=>metadata.contentType(f),contentTypeEquals:(a,b)=>metadata.contentTypeEquals(a,b)});
		}else await services.launcher.openUri(uri);
	},error,freeSpace:statfs?async path=>{const value=(await statfs.call(services.fs,path)).freeBytes;return value===null?undefined:value}:undefined});
	view.connect('state-changed',(_sender,state:StandardViewState)=>send('state',state as unknown as CloneValue));
	const stopScale=services.display.subscribe(()=>view.requestMetadata());
	const stopIcons=services.icons.subscribe(()=>view.requestMetadata());
	let historyMenuGeneration=0,pendingHistory:{request:HistoryMenuRequest;ids:Set<number>}|undefined;
	view.connect('notify::current-directory',()=>{historyMenuGeneration++;pendingHistory=undefined});
	const menus:HistoryMenuServices={
		homeUri:localLocation(home).uri,
		parseName:uri=>{try{return fileLocation(uri).path??uri}catch{return uri}},
		cachedFileIcon:async(uri,size,scale)=>{
			const file=files.cacheLookupRetained(fileLocation(uri));return file?metadata.icon(file,size,scale):undefined;
		},
		lookupIcon:async(name,size,scale)=>(await services.icons.lookup(name,size,scale))?.url,
	};
	return {
		view,resources,preferences,files,folders,metadata,metadataWriter:resources.metadataWriter,thumbnailer,types:resources.types,home,scale,
		async receive(message:ProgramMessage){
			if(disposed)return;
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
					case 'select-by-pattern':{
						const data=payload as {pattern?:unknown;caseSensitive?:unknown;matchDiacritics?:unknown}|undefined;
						if(typeof data?.pattern==='string')view.selectByPattern(data.pattern,data.caseSensitive===true,data.matchDiacritics===true);
						break;
					}
					case 'visible-range':{
						const data=payload as {directory?:unknown;firstUri?:unknown;viewType?:unknown}|undefined;
						if(typeof data?.directory==='string'&&typeof data.firstUri==='string'&&isThunarViewType(data.viewType))view.recordVisibleRange(data.directory,data.firstUri,data.viewType);
						break;
					}
					case 'scroll-to-file':{
						const data=payload as {uri?:unknown;select?:unknown;useAlign?:unknown;rowAlign?:unknown;colAlign?:unknown}|undefined;
						if(typeof data?.uri==='string'){
							const align=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?Math.max(0,Math.min(1,v)):0;
							view.scrollToFile(data.uri,data.select===true,data.useAlign===true,align(data.rowAlign),align(data.colAlign));
						}
						break;
					}
					case 'sort':if(typeof payload==='string'&&columns.includes(payload as ThunarColumn))await view.sort(payload as ThunarColumn);break;
					case 'column-order':if(Array.isArray(payload)&&payload.every(x=>typeof x==='string'))await view.columnModel.saveColumnOrder(payload as ThunarColumn[]);break;
					case 'show-hidden':if(typeof payload==='boolean')await preferences.set('last-show-hidden',payload);break;
					case 'history-menu':{
						if(!isHistoryMenuRequest(payload)||payload.directory!==view.getCurrentDirectory()?.uri)break;
						const generation=++historyMenuGeneration;pendingHistory=undefined;
						const entries=await view.history.prepareMenu(payload.type,scale(),menus);
						if(disposed||generation!==historyMenuGeneration||payload.directory!==view.getCurrentDirectory()?.uri)break;
						pendingHistory={request:payload,ids:new Set(entries.map(entry=>entry.id))};
						send('history-menu',{...payload,entries} as unknown as CloneValue);break;
					}
					case 'history-activate':{
						const data=payload as {request?:unknown;id?:unknown}|undefined;
						if(!isHistoryMenuRequest(data?.request)||!pendingHistory||!sameHistoryMenuRequest(pendingHistory.request,data.request)||data.request.directory!==view.getCurrentDirectory()?.uri||typeof data.id!=='number'||!pendingHistory.ids.has(data.id))break;
						pendingHistory=undefined;historyMenuGeneration++;await view.activateHistoryMenu(data.request.type,data.id);break;
					}
				}
			}catch(err){error(err)}
		},
		dispose(){
			if(disposed)return;
			disposed=true;
			stopScale();stopIcons();view.dispose();
			if(!shared)resources.dispose();
			if(--lifetime.refs===0&&lifetime.closed)lifetime.finalize();
		},
	};
}

export async function createStandardViewWorker(context:WorkerContext):Promise<WorkerProgram>{return createStandardViewSession(context)}
