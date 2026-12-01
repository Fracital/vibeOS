// Thunar 4.21.7 c5787ce8, plugins/thunar-sbr/thunar-sbr-insert-renamer.c.
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// LGPL-2.0-or-later; see THUNAR.LICENSE.
import { ThunarxRenamer, type RenamerFile, type RenamerPropertySpec, type RenamerValue } from './thunarx-renamer';
import { insertModeValues, offsetModeValues, THUNAR_SBR_INSERT_MODE_INSERT, THUNAR_SBR_INSERT_MODE_OVERWRITE, THUNAR_SBR_OFFSET_MODE_LEFT } from './thunar-sbr-enum-types';

// ThunarSbrInsertRenamer
export class ThunarSbrInsertRenamer extends ThunarxRenamer {
	readonly typeName='ThunarSbrInsertRenamer';
	readonly propertySpecs:readonly RenamerPropertySpec[]=[
		{name:'mode',type:'enum',enumValues:insertModeValues},
		{name:'offset',type:'uint'},
		{name:'offset-mode',type:'enum',enumValues:offsetModeValues},
		{name:'text',type:'string'},
	];
	private mode=THUNAR_SBR_INSERT_MODE_INSERT;
	// the "offset" pspec default is 1, but the property is not
	// G_PARAM_CONSTRUCT: the instance starts at 0
	private offset=0;
	private offsetMode=THUNAR_SBR_OFFSET_MODE_LEFT;
	private text:string|null=null;
	// thunar_sbr_insert_renamer_new; the "text" entry binding
	// (G_BINDING_SYNC_CREATE from the empty entry) sets the text to ""
	constructor(){super('Insert / Overwrite');this.setText('');this.constructed()}
	override getProperty<T=RenamerValue>(name:string):T{
		switch(name){
			case 'mode':return this.mode as T;
			case 'offset':return this.offset as T;
			case 'offset-mode':return this.offsetMode as T;
			case 'text':return this.text as T;
		}
		throw Error('invalid property '+name);
	}
	override setProperty(name:string,value:unknown):void{
		switch(name){
			case 'mode':this.setMode(Number(value));break;
			case 'offset':this.setOffset(Number(value)>>>0);break;
			case 'offset-mode':this.setOffsetMode(Number(value));break;
			case 'text':this.setText(value===null?null:String(value));break;
		}
	}
	// the setters emit "changed", then notify
	setMode(mode:number):void{if(this.mode===mode)return;this.mode=mode;this.changed();this.notify('mode')}
	setOffset(offset:number):void{if(this.offset===offset)return;this.offset=offset;this.changed();this.notify('offset')}
	setOffsetMode(offsetMode:number):void{if(this.offsetMode===offsetMode)return;this.offsetMode=offsetMode;this.changed();this.notify('offset-mode')}
	setText(text:string|null):void{if(this.text===text)return;this.text=text;this.changed();this.notify('text')}

	// thunar_sbr_insert_renamer_process
	protected override realProcess(_file:RenamerFile,text:string):string{
		// check if we have any text to insert/overwrite
		if(this.text===null||this.text==='')return text;
		const chars=Array.from(text),textLength=chars.length;
		// the offset is unsigned: a right offset beyond the text wraps around
		const offset=this.offsetMode===THUNAR_SBR_OFFSET_MODE_LEFT?this.offset:(textLength-this.offset)>>>0;
		if(offset>textLength)return text;
		let s=offset;
		// skip over as many input characters as the overwrite text has
		if(this.mode===THUNAR_SBR_INSERT_MODE_OVERWRITE)s=Math.min(textLength,offset+Array.from(this.text).length);
		return chars.slice(0,offset).join('')+this.text+chars.slice(s).join('');
	}
}
