// Thunar 4.21.7 c5787ce8, thunar/thunar-renamer-model.c.
// Copyright (c) 2005-2006 Benedikt Meurer <benny@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The GtkTreeModel interface becomes a row list: the dialog reads rows()
// after "rows-changed", which stands for row-inserted, row-deleted,
// row-changed and rows-reordered. The low priority idle source is a
// setTimeout chain (scheduler injectable for tests).
import { GObject } from '../../vgtk/object';
import type { GEnumValue, RenamerFile, ThunarxRenamer } from './thunarx-renamer';
import type { ThunarFile } from './thunar-file';
import { filenameExtension } from './thunar-util';

// ThunarRenamerMode (thunar-enum-types.c)
export const THUNAR_RENAMER_MODE_NAME=0,THUNAR_RENAMER_MODE_EXTENSION=1,THUNAR_RENAMER_MODE_BOTH=2;
export const renamerModeValues:readonly GEnumValue[]=[
	{value:THUNAR_RENAMER_MODE_NAME,name:'THUNAR_RENAMER_MODE_NAME',nick:'Name only'},
	{value:THUNAR_RENAMER_MODE_EXTENSION,name:'THUNAR_RENAMER_MODE_EXTENSION',nick:'Extension only'},
	{value:THUNAR_RENAMER_MODE_BOTH,name:'THUNAR_RENAMER_MODE_BOTH',nick:'Name and Extension'},
];
// GtkSortType
export const GTK_SORT_ASCENDING=0,GTK_SORT_DESCENDING=1;

// what the model uses of a ThunarFile
export type RenamerModelFile=RenamerFile&Pick<ThunarFile,'getBasename'|'getParentLocation'|'connect'|'disconnect'>;
export interface RenamerModelServices {
	// thunar_file_watch and thunar_file_unwatch
	watch(file:RenamerModelFile):void;
	unwatch(file:RenamerModelFile):void;
	// thunar_file_compare_by_name (a, b, TRUE)
	compareByName(a:RenamerModelFile,b:RenamerModelFile):number;
	// g_idle_add_full (G_PRIORITY_LOW): returns the source remover
	idle?(callback:()=>void):()=>void;
}

// ThunarRenamerModelItem
export interface RenamerModelItem {
	readonly id:number;
	readonly file:RenamerModelFile;
	name:string|null;
	dateChanged:number|null;
	changed:boolean;
	conflict:boolean;
	dirty:boolean;
	signals:number[];
}
// one row of the view: the columns of thunar_renamer_model_get_value
export interface RenamerModelRow {id:number;oldName:string;newName:string;conflict:boolean}

// THUNAR_FILE_DATE_CHANGED (G_FILE_ATTRIBUTE_TIME_CHANGED)
const dateChanged=(file:RenamerModelFile)=>file.getInfo()?.ctime??null;
// thunar_util_str_get_extension: the dot, or -1
const extensionDot=(name:string)=>{const extension=filenameExtension(name);return extension?name.length-extension.length:-1};

let itemSerial=0;

// ThunarRenamerModel
export class ThunarRenamerModel extends GObject {
	private mode=THUNAR_RENAMER_MODE_NAME;
	private renamer:ThunarxRenamer|null=null;
	private renamerChanged=0;
	private items:RenamerModelItem[]=[];
	private frozen=false;
	private updateIdle:(()=>void)|null=null;
	private readonly services:RenamerModelServices;
	constructor(services:RenamerModelServices){super();this.services=services}

	// the GtkTreeModel view of the items
	rows():RenamerModelRow[]{
		return this.items.map(item=>({id:item.id,oldName:item.file.getBasename(),conflict:item.conflict,
			// THUNAR_RENAMER_MODEL_COLUMN_NEWNAME: a conflicting unchanged
			// item shows its current name
			newName:item.name!==null?item.name:item.conflict?item.file.getBasename():''}));
	}
	getItems():readonly RenamerModelItem[]{return this.items}
	getFiles():RenamerModelFile[]{return this.items.map(item=>item.file)}
	private rowsChanged():void{this.emit('rows-changed')}

	// thunar_renamer_model_file_changed
	private fileChanged(file:RenamerModelFile):void{
		const item=this.items.find(candidate=>candidate.file===file);
		if(!item)return;
		// the change date stops renamers that touch the file from looping;
		// a guest file system without ctime always counts as a change
		const date=dateChanged(file);
		if(date!==null&&item.dateChanged===date)return;
		if(!this.frozen){
			item.changed=true;
			item.dateChanged=date;
			this.invalidateItem(item);
			return;
		}
		// emit "row-changed" to display up2date file name
		this.rowsChanged();
	}
	// thunar_renamer_model_file_destroyed
	private fileDestroyed(file:RenamerModelFile):void{
		const index=this.items.findIndex(item=>item.file===file);
		if(index<0)return;
		this.releaseItem(this.items[index]);
		this.items.splice(index,1);
		this.rowsChanged();
		this.invalidateAll();
	}
	// thunar_renamer_model_invalidate_all
	private invalidateAll():void{for(const item of this.items)this.invalidateItem(item)}
	// thunar_renamer_model_invalidate_item
	private invalidateItem(item:RenamerModelItem):void{
		item.dirty=true;
		if(this.updateIdle===null&&!this.frozen){
			const schedule=this.services.idle??(callback=>{const id=setTimeout(callback,0);return()=>clearTimeout(id)});
			let remove:()=>void=()=>{};
			const run=()=>{
				if(this.updateIdle!==remover)return;
				if(this.updateIdleStep())remove=schedule(run);
				else this.updateIdleDestroy();
			};
			const remover=()=>{remove();this.updateIdleDestroy()};
			this.updateIdle=remover;
			remove=schedule(run);
			// notify listeners that we're updating
			this.notify('can-rename');
		}
	}
	// thunar_renamer_model_update_idle_destroy
	private updateIdleDestroy():void{
		if(this.updateIdle===null)return;
		this.updateIdle=null;
		this.notify('can-rename');
	}
	// trm_same_directory
	private static sameDirectory(a:RenamerModelFile,b:RenamerModelFile):boolean{
		const parentA=a.getParentLocation(),parentB=b.getParentLocation();
		return parentA!==null&&parentB!==null&&parentA.uri===parentB.uri;
	}
	// thunar_renamer_model_conflict_item: also flags the other items it
	// conflicts with (they are never unflagged here)
	private conflictItem(item:RenamerModelItem):boolean{
		let conflict=false;
		for(const other of this.items){
			if(other===item||other.dirty)continue;
			const name=item.name,otherName=other.name;
			if(ThunarRenamerModel.sameDirectory(item.file,other.file)
				&&((name!==null&&otherName===null&&name===other.file.getBasename())
					||(name===null&&otherName!==null&&item.file.getBasename()===otherName)
					||(name!==null&&otherName!==null&&name===otherName))){
				if(!other.conflict){
					other.conflict=true;
					this.rowsChanged();
				}
				conflict=true;
			}
		}
		return conflict;
	}
	// thunar_renamer_model_process_item: null when the name stays the same
	processItem(item:RenamerModelItem,index:number):string|null{
		const renamer=this.renamer;
		if(renamer===null)return null;
		const fileName=item.file.getBasename();
		const dot=extensionDot(fileName);
		let name:string|null=null;
		// without a dot no "Extension only" rename can take place
		if(dot>=0||this.mode!==THUNAR_RENAMER_MODE_EXTENSION){
			// "Name only" without a dot treats everything as the name
			const mode=this.mode===THUNAR_RENAMER_MODE_NAME&&dot<0?THUNAR_RENAMER_MODE_BOTH:this.mode;
			switch(mode){
				case THUNAR_RENAMER_MODE_NAME:
					name=renamer.process(item.file,fileName.slice(0,dot),index)+fileName.slice(dot);
					break;
				case THUNAR_RENAMER_MODE_EXTENSION:
					name=fileName.slice(0,dot+1)+renamer.process(item.file,fileName.slice(dot+1),index);
					break;
				case THUNAR_RENAMER_MODE_BOTH:
					name=renamer.process(item.file,fileName,index);
					break;
				default:throw Error('_thunar_assert_not_reached: renamer mode '+mode);
			}
		}
		return name===fileName?null:name;
	}
	// one run of thunar_renamer_model_update_idle: processes dirty items
	// until one changed; TRUE keeps the idle source
	private updateIdleStep():boolean{
		let changed=false;
		if(this.frozen)return false;
		for(let index=0;!changed&&index<this.items.length;index++){
			const item=this.items[index];
			if(!item.dirty)continue;
			changed=item.changed;
			// mark as valid, since we're updating right now
			item.changed=false;
			item.dirty=false;
			const name=this.processItem(item,index);
			if(item.name!==name){item.name=name;changed=true}
			const conflict=this.conflictItem(item);
			if(item.conflict!==conflict){item.conflict=conflict;changed=true}
			if(changed)this.rowsChanged();
		}
		return changed;
	}
	// runs the pending update idle to completion at once
	flush():void{
		while(this.updateIdle!==null){
			const remover=this.updateIdle;
			if(!this.updateIdleStep()){remover();break}
		}
	}

	// thunar_renamer_model_item_new
	private itemNew(file:RenamerModelFile):RenamerModelItem{
		const item:RenamerModelItem={id:++itemSerial,file,name:null,dateChanged:dateChanged(file),changed:false,conflict:false,dirty:true,signals:[]};
		this.services.watch(file);
		item.signals.push(file.connect('changed',()=>this.fileChanged(file)),file.connect('destroy',()=>this.fileDestroyed(file)));
		return item;
	}
	// thunar_renamer_model_release_item
	private releaseItem(item:RenamerModelItem):void{
		try{this.services.unwatch(item.file)}catch{}
		for(const id of item.signals)item.file.disconnect(id);
		item.signals=[];
	}

	// thunar_renamer_model_get_can_rename: atleast one new name, no conflict,
	// not frozen and not updating
	getCanRename():boolean{
		let canRename=false;
		if(this.renamer!==null&&!this.frozen&&this.updateIdle===null){
			for(const item of this.items){
				if(item.conflict)return false;
				if(item.name!==null)canRename=true;
			}
		}
		return canRename;
	}
	getFrozen():boolean{return this.frozen}
	// thunar_renamer_model_set_frozen
	setFrozen(frozen:boolean):void{
		if(this.frozen===frozen)return;
		this.frozen=frozen;
		// cancel any pending update idle source, or thaw by updating all items
		if(frozen)this.updateIdle?.();
		else this.invalidateAll();
		this.freezeNotify();
		this.notify('can-rename');
		this.notify('frozen');
		this.thawNotify();
	}
	getMode():number{return this.mode}
	// thunar_renamer_model_set_mode
	setMode(mode:number):void{
		if(this.mode===mode)return;
		this.mode=mode;
		this.invalidateAll();
		this.notify('mode');
	}
	getRenamer():ThunarxRenamer|null{return this.renamer}
	// thunar_renamer_model_set_renamer
	setRenamer(renamer:ThunarxRenamer|null):void{
		if(this.renamer===renamer)return;
		if(this.renamer!==null)this.renamer.disconnect(this.renamerChanged);
		this.renamer=renamer;
		if(renamer!==null)this.renamerChanged=renamer.connect('changed',()=>this.invalidateAll());
		this.invalidateAll();
		this.notify('renamer');
	}
	// thunar_renamer_model_insert: 0 prepends, -1 (or past the end) appends
	insert(file:RenamerModelFile,position:number):void{
		if(this.items.some(item=>item.file===file))return;
		const item=this.itemNew(file);
		// g_list_insert
		if(position<0||position>this.items.length)this.items.push(item);
		else this.items.splice(position,0,item);
		this.rowsChanged();
		this.invalidateItem(item);
	}
	// thunar_renamer_model_append
	append(file:RenamerModelFile):void{this.insert(file,-1)}
	// thunar_renamer_model_reorder: with paths, moves those rows to position;
	// without, sorts by name with position as the GtkSortType
	reorder(paths:readonly number[]|null,position:number):void{
		const nItems=this.items.length;
		if(nItems<=1)return;
		if(paths!==null&&(position===-1||position>nItems))position=nItems;
		const sortArray:{offset:number;position:number;item:RenamerModelItem}[]=[];
		for(let n=0,m=0;n<nItems;n++,m++){
			// leave a hole in the sort position for the drop items
			if(paths!==null&&m===position)m++;
			sortArray.push({offset:n,item:this.items[n],position:m});
		}
		for(const path of paths??[])sortArray[Math.max(0,Math.min(nItems-1,path))].position=position;
		// g_qsort_with_data is a stable merge sort, as Array.prototype.sort
		if(paths!==null)sortArray.sort((a,b)=>a.position===b.position?a.offset-b.offset:a.position-b.position);
		else sortArray.sort((a,b)=>{
			const result=this.services.compareByName(a.item.file,b.item.file);
			return position===GTK_SORT_ASCENDING?result:-result;
		});
		this.items=sortArray.map(tuple=>tuple.item);
		this.rowsChanged();
		this.invalidateAll();
	}
	// thunar_renamer_model_sort
	sort(order:number):void{this.reorder(null,order)}
	// thunar_renamer_model_clear: the "file-destroyed" handler on each first item
	clear():void{
		this.freezeNotify();
		while(this.items.length)this.fileDestroyed(this.items[0].file);
		this.thawNotify();
	}
	// thunar_renamer_model_remove
	remove(index:number):void{
		const item=this.items[index];
		if(!item)return;
		this.releaseItem(item);
		this.items.splice(index,1);
		this.rowsChanged();
		this.invalidateAll();
	}
	// thunar_renamer_model_finalize
	override dispose():void{
		this.setRenamer(null);
		for(const item of this.items)this.releaseItem(item);
		this.items=[];
		const idle=this.updateIdle;this.updateIdle=null;
		idle?.();
		super.dispose();
	}
}
