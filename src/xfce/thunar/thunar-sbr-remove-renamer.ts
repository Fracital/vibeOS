// Thunar 4.21.7 c5787ce8, plugins/thunar-sbr/thunar-sbr-remove-renamer.c.
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// LGPL-2.0-or-later; see THUNAR.LICENSE.
import { ThunarxRenamer, type RenamerFile, type RenamerPropertySpec, type RenamerValue } from './thunarx-renamer';
import { offsetModeValues, THUNAR_SBR_OFFSET_MODE_LEFT } from './thunar-sbr-enum-types';

const G_MAXUINT=0xffffffff;

// ThunarSbrRemoveRenamer
export class ThunarSbrRemoveRenamer extends ThunarxRenamer {
	readonly typeName='ThunarSbrRemoveRenamer';
	readonly propertySpecs:readonly RenamerPropertySpec[]=[
		{name:'end-offset',type:'uint'},
		{name:'end-offset-mode',type:'enum',enumValues:offsetModeValues},
		{name:'start-offset',type:'uint'},
		{name:'start-offset-mode',type:'enum',enumValues:offsetModeValues},
	];
	private endOffset=0;
	private endOffsetMode=THUNAR_SBR_OFFSET_MODE_LEFT;
	private startOffset=0;
	private startOffsetMode=THUNAR_SBR_OFFSET_MODE_LEFT;
	// thunar_sbr_remove_renamer_new; "end-offset" is G_PARAM_CONSTRUCT with 1
	constructor(){super('Remove Characters');this.setEndOffset(1);this.constructed()}
	override getProperty<T=RenamerValue>(name:string):T{
		switch(name){
			case 'end-offset':return this.endOffset as T;
			case 'end-offset-mode':return this.endOffsetMode as T;
			case 'start-offset':return this.startOffset as T;
			case 'start-offset-mode':return this.startOffsetMode as T;
		}
		throw Error('invalid property '+name);
	}
	override setProperty(name:string,value:unknown):void{
		switch(name){
			case 'end-offset':this.setEndOffset(Number(value)>>>0);break;
			case 'end-offset-mode':this.setEndOffsetMode(Number(value));break;
			case 'start-offset':this.setStartOffset(Number(value)>>>0);break;
			case 'start-offset-mode':this.setStartOffsetMode(Number(value));break;
		}
	}
	// the setters run thunar_sbr_remove_renamer_update, then notify
	setEndOffset(value:number):void{if(this.endOffset===value)return;this.endOffset=value;this.update();this.notify('end-offset')}
	setEndOffsetMode(value:number):void{if(this.endOffsetMode===value)return;this.endOffsetMode=value;this.update();this.notify('end-offset-mode')}
	setStartOffset(value:number):void{if(this.startOffset===value)return;this.startOffset=value;this.update();this.notify('start-offset')}
	setStartOffsetMode(value:number):void{if(this.startOffsetMode===value)return;this.startOffsetMode=value;this.update();this.notify('start-offset-mode')}
	// thunar_sbr_remove_renamer_update: the view puts the "error" style class
	// on both spin buttons while the offsets make no sense
	offsetsInvalid():boolean{
		const end=this.endOffsetMode===THUNAR_SBR_OFFSET_MODE_LEFT?this.endOffset:(G_MAXUINT-this.endOffset)>>>0;
		const start=this.startOffsetMode===THUNAR_SBR_OFFSET_MODE_LEFT?this.startOffset:(G_MAXUINT-this.startOffset)>>>0;
		return start>=end;
	}
	private update():void{this.notify('offsets-invalid');this.changed()}

	// thunar_sbr_remove_renamer_process: guint offsets, so a right offset
	// beyond the text wraps around and nothing is removed
	protected override realProcess(_file:RenamerFile,text:string):string{
		const chars=Array.from(text),textLength=chars.length;
		const end=this.endOffsetMode===THUNAR_SBR_OFFSET_MODE_LEFT?this.endOffset:(textLength-this.endOffset)>>>0;
		const start=this.startOffsetMode===THUNAR_SBR_OFFSET_MODE_LEFT?this.startOffset:(textLength-this.startOffset)>>>0;
		if(start>=end||end>textLength)return text;
		return chars.slice(0,start).join('')+chars.slice(end).join('');
	}
}
