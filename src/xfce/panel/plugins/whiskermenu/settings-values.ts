// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/settings.cpp (Boolean,
// Integer, String, StringList) and icon-size.cpp (IconSize::load and set).
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// Each value stores through its owner, the Settings object that upstream
// reaches as the wm_settings global. An xfconf value of undefined is
// G_TYPE_INVALID, the property was reset.
import {IconSizeValue,iconSizeGetSize} from './icon-size.ts';
import type {XfceRc} from './whisker-util.ts';

export type SettingValue=boolean|number|string|bigint|SettingValue[]|undefined;
export interface SettingsOwner {
	// wm_settings->channel
	readonly hasChannel:boolean;
	// xfconf_channel_set_* inside begin/end_property_update
	store(property:string,value:boolean|number|string|string[],signature:'b'|'i'|'s'|'as'):void;
}
const clamp=(value:number,min:number,max:number)=>Math.min(Math.max(value,min),max);
const holdsInt=(value:SettingValue):value is number=>typeof value==='number'&&Number.isInteger(value);

export class BooleanSetting {
	private defaultValue:boolean;
	private data:boolean;
	constructor(private readonly owner:SettingsOwner,readonly property:string,data:boolean){this.defaultValue=data;this.data=data;}
	get value():boolean{return this.data;}
	// operator=
	assign(data:boolean):void{this.set(data,true);}
	loadRc(rc:XfceRc,isDefault:boolean):void{
		this.set(rc.readBoolEntry(this.property.slice(1),this.data),!isDefault);
		if(isDefault)this.defaultValue=this.data;
	}
	load(property:string,value:SettingValue):boolean{
		if(this.property!==property)return false;
		this.set(typeof value==='boolean'?value:this.defaultValue,false);
		return true;
	}
	private set(data:boolean,store:boolean):void{
		if(this.data===data)return;
		this.data=data;
		if(store&&this.owner.hasChannel)this.owner.store(this.property,this.data,'b');
	}
}

export class IntegerSetting {
	private defaultValue:number;
	private data:number;
	constructor(private readonly owner:SettingsOwner,readonly property:string,data:number,readonly min:number,readonly max:number){
		this.defaultValue=clamp(data,min,max);this.data=this.defaultValue;
	}
	get value():number{return this.data;}
	assign(data:number):void{this.set(data,true);}
	loadRc(rc:XfceRc,isDefault:boolean):void{
		this.set(rc.readIntEntry(this.property.slice(1),this.data),!isDefault);
		if(isDefault)this.defaultValue=this.data;
	}
	load(property:string,value:SettingValue):boolean{
		if(this.property!==property)return false;
		this.set(holdsInt(value)?value:this.defaultValue,false);
		return true;
	}
	private set(data:number,store:boolean):void{
		data=clamp(Math.trunc(data),this.min,this.max);
		if(this.data===data)return;
		this.data=data;
		if(store&&this.owner.hasChannel)this.owner.store(this.property,this.data,'i');
	}
}

export class IconSizeSetting {
	private defaultValue:number;
	private size:number;
	constructor(private readonly owner:SettingsOwner,readonly property:string,size:number){
		this.defaultValue=clamp(size,IconSizeValue.None,IconSizeValue.Largest);this.size=this.defaultValue;
	}
	get value():number{return this.size;}
	getSize():number{return iconSizeGetSize(this.size);}
	assign(size:number):void{this.set(size,true);}
	loadRc(rc:XfceRc,isDefault:boolean):void{
		this.set(rc.readIntEntry(this.property.slice(1),this.size),!isDefault);
		if(isDefault)this.defaultValue=this.size;
	}
	load(property:string,value:SettingValue):boolean{
		if(this.property!==property)return false;
		this.set(holdsInt(value)?value:this.defaultValue,false);
		return true;
	}
	private set(size:number,store:boolean):void{
		size=clamp(Math.trunc(size),IconSizeValue.None,IconSizeValue.Largest);
		if(this.size===size)return;
		this.size=size;
		if(store&&this.owner.hasChannel)this.owner.store(this.property,this.size,'i');
	}
}

export class StringSetting {
	private defaultValue:string;
	private data:string;
	constructor(private readonly owner:SettingsOwner,readonly property:string,data=''){this.defaultValue=data;this.data=data;}
	get value():string{return this.data;}
	empty():boolean{return !this.data;}
	// operator==: a null string equals the empty string
	equals(data:string|null):boolean{return data!==null?this.data===data:!this.data;}
	assign(data:string|null):void{this.set(data??'',true);}
	loadRc(rc:XfceRc,isDefault:boolean):void{
		this.set(rc.readEntry(this.property.slice(1),this.data)??'',!isDefault);
		if(isDefault)this.defaultValue=this.data;
	}
	load(property:string,value:SettingValue):boolean{
		if(this.property!==property)return false;
		this.set(typeof value==='string'?value:this.defaultValue,false);
		return true;
	}
	private set(data:string,store:boolean):void{
		if(this.data===data)return;
		this.data=data;
		if(store&&this.owner.hasChannel)this.owner.store(this.property,this.data,'s');
	}
}

// the exo helper ids that Whisker Menu 2 renamed
const renamed:Record<string,string>={
	'exo-web-browser.desktop':'xfce4-web-browser.desktop',
	'exo-mail-reader.desktop':'xfce4-mail-reader.desktop',
	'exo-file-manager.desktop':'xfce4-file-manager.desktop',
	'exo-terminal-emulator.desktop':'xfce4-terminal-emulator.desktop',
};

export class StringList {
	private defaultValue:string[];
	private data:string[];
	private modified=false;
	private saved=false;
	private orderUnchanged=false;
	constructor(private readonly owner:SettingsOwner|null,readonly property:string,data:readonly string[]){
		this.defaultValue=[...data];this.data=[...data];
	}
	empty():boolean{return !this.data.length;}
	values():readonly string[]{return this.data;}
	at(pos:number):string{return this.data[pos];}
	size():number{return this.data.length;}
	indexOf(value:string):number{return this.data.indexOf(value);}
	includes(value:string):boolean{return this.data.includes(value);}
	isModified():boolean{return this.modified;}
	clear():void{this.data=[];this.modified=true;this.orderUnchanged=false;}
	erase(pos:number):void{this.data.splice(pos,1);this.modified=true;this.orderUnchanged=false;}
	insert(pos:number,value:string):void{this.data.splice(pos,0,value);this.modified=true;this.orderUnchanged=false;}
	pushBack(value:string):void{this.data.push(value);this.modified=true;this.orderUnchanged=false;}
	// std::vector::resize: new elements are empty strings
	resize(count:number):void{
		if(count<this.data.length)this.data.length=count;
		else while(this.data.length<count)this.data.push('');
		this.modified=true;this.orderUnchanged=false;
	}
	setAt(pos:number,value:string):void{this.data[pos]=value;this.modified=true;this.orderUnchanged=false;}
	isOrderUnchanged():boolean{return this.orderUnchanged;}
	setOrderUnchanged(value=true):void{this.orderUnchanged=value;}
	loadRc(rc:XfceRc,isDefault:boolean):void{
		const key=this.property.slice(1);
		if(!rc.hasEntry(key))return;
		const data=rc.readListEntry(key,',');
		if(!data)return;
		this.set(data,!isDefault);
		if(isDefault)this.defaultValue=[...this.data];
	}
	// returns [handled, reload_menu]
	load(property:string,value:SettingValue):[boolean,boolean]{
		if(this.property!==property)return [false,true];
		// ignore own changes to prevent extra menu reload
		if(this.saved){this.saved=false;return [true,false];}
		// handle resetting to default
		if(value===undefined){
			this.modified=false;this.orderUnchanged=false;
			this.data=[...this.defaultValue];
			return [true,true];
		}
		// convert GValue to string list
		const strings:string[]=[];
		if(Array.isArray(value)){for(const item of value)if(typeof item==='string')strings.push(item);}
		else if(typeof value==='string')strings.push(value);
		// load string list
		this.set(strings,false);
		return [true,true];
	}
	save():void{
		if(!this.modified||!this.owner?.hasChannel)return;
		this.owner.store(this.property,[...this.data],'as');
		this.saved=true;
		this.modified=false;
	}
	// the view's copy of the list replaces this one; the view tracks what
	// FavoritesPage and RecentPage changed and sends it before a save
	replace(data:readonly string[],modified:boolean):void{
		this.data=[...data];
		if(modified){this.modified=true;this.orderUnchanged=false;}
	}
	// the view's lists after their save was sent
	markSaved():void{this.modified=false;}
	private set(data:readonly string[],store:boolean):void{
		this.data=[];
		for(let id of data){
			id=renamed[id]??id;
			if(!this.data.includes(id))this.data.push(id);
		}
		this.modified=store;
		this.orderUnchanged=false;
	}
}
