// Thunar 4.21.7 c5787ce8, thunar/thunar-tree-view-model.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Flat directory root, sort/filter and value dispatch. Expansion nodes,
// dummy rows, incremental GTK reorder signals and search roots remain pending.
import { utf8NormalizeForSearch, patternMatch } from './thunar-gobject-extensions';
import { GObject } from '../../vgtk/object';
import { ThunarFile, compareByName, compareUtf8 } from './thunar-file';
import type { ThunarFolder } from './thunar-folder';
import type { ThunarPreferences } from './thunar-preferences';
import { columns, type ThunarColumn } from './thunar-enum-types';

export interface FileRowEmblem {
	name: string;
	iconUrl?: string;
}
export interface FileRowMetadata {
	description?: string;
	owner?: string;
	ownerName?: string;
	group?: string;
	itemCount?: number;
	iconUrl?: string;
	emblems?: FileRowEmblem[];
}
export interface FileRow {
	uri: string;
	values: string[];
	iconUrl: string;
	directory: boolean;
	emblems?: FileRowEmblem[];
}
const dateColumns = {
	THUNAR_COLUMN_DATE_CREATED:'created',THUNAR_COLUMN_DATE_ACCESSED:'accessed',
	THUNAR_COLUMN_DATE_MODIFIED:'modified',THUNAR_COLUMN_DATE_DELETED:'deleted',
	THUNAR_COLUMN_RECENCY:'recency',
} as const;
type DateColumn = keyof typeof dateColumns;
const modelPrefs = ['last-sort-column','last-sort-order','last-show-hidden','smart-sort',
	'misc-case-sensitive','misc-folders-first','misc-hidden-last','misc-folder-item-count',
	'misc-date-style','misc-date-custom-style','misc-file-size-binary'];
const textCompare = (a:string,b:string,caseSensitive:boolean) =>
	compareUtf8(caseSensitive?a:a.toLowerCase(),caseSensitive?b:b.toLowerCase());
const numCompare = (a:number,b:number) => a<b?-1:a>b?1:0;

export class ThunarTreeViewModel extends GObject {
	private folder: ThunarFolder | null = null;
	private folderSignals: number[] = [];
	private prefSignals: number[];
	private metadata = new Map<ThunarFile,FileRowMetadata>();
	private files: ThunarFile[] = [];
	private preferences: ThunarPreferences;
	constructor(preferences: ThunarPreferences) {
		super(); this.preferences = preferences;
		this.prefSignals = modelPrefs.map(name => preferences.connect('notify::'+name,()=>this.refresh()));
	}
	setFolder(folder: ThunarFolder | null): void {
		if (folder === this.folder) return;
		for (const id of this.folderSignals) this.folder?.disconnect(id);
		this.folderSignals = []; this.folder = folder; this.metadata.clear();
		if (folder) {
			for (const signal of ['files-added','files-removed','files-changed']) {
				this.folderSignals.push(folder.connect(signal,()=>{
					for (const file of this.metadata.keys()) if (!folder.getFiles().has(file)) this.metadata.delete(file);
					this.refresh();
				}));
			}
			this.folderSignals.push(folder.connect('notify::loading',()=>this.notify('loading')));
		}
		this.refresh(); this.notify('loading'); this.notify('folder');
	}
	getFolder(): ThunarFolder | null { return this.folder; }
	getLoading(): boolean { return this.folder?.getLoading() ?? false; }
	getFiles(): readonly ThunarFile[] { return this.files; }
	// Upstream prepends each matching path during tree-model traversal.
	getPathsForPattern(pattern:string,caseSensitive:boolean,matchDiacritics:boolean):string[]{
		const normalized=utf8NormalizeForSearch(pattern,!matchDiacritics,!caseSensitive);
		if(normalized===null)return [];
		const matches:string[]=[];
		for(const file of this.files){
			const name=utf8NormalizeForSearch(file.displayName,!matchDiacritics,!caseSensitive);
			if(name!==null&&patternMatch(normalized,name))matches.push(file.uri);
		}
		return matches.reverse();
	}
	getAllFiles(): readonly ThunarFile[] { return [...(this.folder?.getFiles() ?? [])]; }
	getSortColumn(): ThunarColumn {
		const value = this.preferences.getProperty<ThunarColumn>('last-sort-column');
		return columns.includes(value) ? value : 'THUNAR_COLUMN_NAME';
	}
	getSortOrder(): 'ascending'|'descending' {
		return this.preferences.getProperty<string>('last-sort-order') === 'GTK_SORT_DESCENDING'?'descending':'ascending';
	}
	async setSortColumnId(column:ThunarColumn,order:'ascending'|'descending'):Promise<void> {
		if (!columns.includes(column)) throw Error('Invalid sort column');
		await this.preferences.set('last-sort-column',column);
		await this.preferences.set('last-sort-order',order==='ascending'?'GTK_SORT_ASCENDING':'GTK_SORT_DESCENDING');
	}
	setMetadata(entries: ReadonlyMap<ThunarFile,FileRowMetadata>):void {
		for (const [file,metadata] of entries) if (this.folder?.getFiles().has(file)) this.metadata.set(file,metadata);
		this.refresh();
	}
	patchMetadata(entries: ReadonlyMap<ThunarFile,Partial<FileRowMetadata>>):void {
		let changed=false;
		for (const [file,patch] of entries) {
			if (!this.folder?.getFiles().has(file)) continue;
			const prev=this.metadata.get(file);
			this.metadata.set(file,prev?{...prev,...patch}:{...patch});
			changed=true;
		}
		if (changed) this.refresh();
	}
	private countFolders(): boolean {
		return this.preferences.getProperty<string>('misc-folder-item-count') !== 'THUNAR_FOLDER_ITEM_COUNT_NEVER';
	}
	private compare(a:ThunarFile,b:ThunarFile):number {
		if (this.preferences.getProperty<boolean>('misc-folders-first') && a.isDirectory()!==b.isDirectory()) return a.isDirectory()?-1:1;
		if (this.preferences.getProperty<boolean>('misc-hidden-last') && a.isHidden()!==b.isHidden()) return a.isHidden()?1:-1;
		const column=this.getSortColumn(), am=this.metadata.get(a), bm=this.metadata.get(b);
		const sensitive=this.preferences.getProperty<boolean>('misc-case-sensitive');
		let result=0;
		if (column in dateColumns) result=numCompare(a.getDate(dateColumns[column as DateColumn])||0,b.getDate(dateColumns[column as DateColumn])||0);
		else switch(column) {
			case 'THUNAR_COLUMN_LOCATION':
				return textCompare(a.getParentLocation()?.uri??'',b.getParentLocation()?.uri??'',false)*(this.getSortOrder()==='ascending'?1:-1);
			case 'THUNAR_COLUMN_GROUP':
				result=am?.group!==undefined&&bm?.group!==undefined?textCompare(am.group,bm.group,sensitive):numCompare(a.getInfo()?.gid??0,b.getInfo()?.gid??0); break;
			case 'THUNAR_COLUMN_OWNER':
				result=am?.ownerName!==undefined&&bm?.ownerName!==undefined?textCompare(am.ownerName,bm.ownerName,sensitive):numCompare(a.getInfo()?.uid??0,b.getInfo()?.uid??0); break;
			case 'THUNAR_COLUMN_MIME_TYPE': result=textCompare(a.getContentType()??'',b.getContentType()??'',false); break;
			case 'THUNAR_COLUMN_PERMISSIONS': result=numCompare(a.getMode(),b.getMode()); break;
			case 'THUNAR_COLUMN_SIZE':
				result=this.countFolders()&&a.isDirectory()&&b.isDirectory()?numCompare(am?.itemCount??-1,bm?.itemCount??-1):numCompare(a.getSize(),b.getSize()); break;
			case 'THUNAR_COLUMN_SIZE_IN_BYTES': result=numCompare(a.getSize(),b.getSize()); break;
			case 'THUNAR_COLUMN_TYPE': result=textCompare(this.getValue(a,column),this.getValue(b,column),sensitive); break;
		}
		if (result===0) result=compareByName(a,b,sensitive,this.preferences.getProperty<boolean>('smart-sort'));
		return result*(this.getSortOrder()==='ascending'?1:-1);
	}
	private refresh():void {
		const hidden=this.preferences.getProperty<boolean>('last-show-hidden');
		this.files=this.getAllFiles().filter(file=>hidden||!file.isHidden()).sort((a,b)=>this.compare(a,b));
		this.emit('rows-changed'); this.notify('num-files');
	}
	getValue(file:ThunarFile,column:ThunarColumn,now?:Date):string {
		const meta=this.metadata.get(file);
		if (column in dateColumns) return file.getDateString(dateColumns[column as DateColumn],this.preferences.getProperty<string>('misc-date-style'),this.preferences.getProperty<string>('misc-date-custom-style'),now);
		switch(column) {
			case 'THUNAR_COLUMN_LOCATION': {
				const parent=file.getParentLocation(), dir=this.folder?.getCorrespondingFile();
				if (!parent) return '';
				if (dir) {
					if (parent.uri===dir.uri) return dir.getBasename();
					const prefix=dir.uri.endsWith('/')?dir.uri:dir.uri+'/';
					if (parent.uri.startsWith(prefix)) return dir.getBasename().replace(/\/$/,'')+'/'+decodeURIComponent(parent.uri.slice(prefix.length));
				}
				return parent.path??parent.uri;
			}
			case 'THUNAR_COLUMN_GROUP': return meta?.group??'';
			case 'THUNAR_COLUMN_MIME_TYPE': return file.getContentType()??'';
			case 'THUNAR_COLUMN_NAME': return file.displayName;
			case 'THUNAR_COLUMN_OWNER': return meta?.owner??'';
			case 'THUNAR_COLUMN_PERMISSIONS': return file.getModeString();
			case 'THUNAR_COLUMN_SIZE': {
				if (file.isMountable()) return '';
				if (file.isDirectory()) {
					const policy=this.preferences.getProperty<string>('misc-folder-item-count');
					if (policy==='THUNAR_FOLDER_ITEM_COUNT_NEVER') return '';
					if (policy==='THUNAR_FOLDER_ITEM_COUNT_ALWAYS'||file.isLocal()) {
						const count=meta?.itemCount??-1;
						return count<0?'unknown':count+(count===1?' item':' items');
					}
				}
				return file.getSizeStringFormatted(this.preferences.getProperty<boolean>('misc-file-size-binary'));
			}
			case 'THUNAR_COLUMN_SIZE_IN_BYTES': return file.getSizeInBytesString();
			case 'THUNAR_COLUMN_TYPE': return file.getContentTypeDesc(mime=>meta?.description??mime,true);
			default: return '';
		}
	}
	snapshot(now?:Date):FileRow[] {
		return this.files.map(file=>{
			const meta=this.metadata.get(file);
			const row:FileRow={uri:file.uri,values:columns.map(c=>this.getValue(file,c,now)),iconUrl:meta?.iconUrl??'',directory:file.isDirectory()};
			if(meta?.emblems?.length)row.emblems=meta.emblems;
			return row;
		});
	}
	override dispose():void {
		this.setFolder(null);
		for (const id of this.prefSignals) this.preferences.disconnect(id);
		super.dispose();
	}
}
