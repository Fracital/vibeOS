// Thunar 4.21.7 c5787ce8, plugins/thunar-sbr/thunar-sbr-number-renamer.c.
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// LGPL-2.0-or-later; see THUNAR.LICENSE.
import { gUnicharTolower } from '../mousepad/gtksourceview/gunicode';
import { ThunarxRenamer, strtoul, type RenamerFile, type RenamerPropertySpec, type RenamerValue } from './thunarx-renamer';
import {
	numberModeValues, textModeValues, THUNAR_SBR_NUMBER_MODE_123, THUNAR_SBR_NUMBER_MODE_010203, THUNAR_SBR_NUMBER_MODE_001002003,
	THUNAR_SBR_NUMBER_MODE_000100020003, THUNAR_SBR_NUMBER_MODE_000010000200003, THUNAR_SBR_NUMBER_MODE_ABC,
	THUNAR_SBR_TEXT_MODE_OTN, THUNAR_SBR_TEXT_MODE_NTO, THUNAR_SBR_TEXT_MODE_TN, THUNAR_SBR_TEXT_MODE_NT,
} from './thunar-sbr-enum-types';

const a=0x61,z=0x7a,A=0x41,Z=0x5a;

// the "start" check of thunar_sbr_number_renamer_process and _update:
// a whole strtoul number below ABC, a single letter for ABC
export function numberStart(mode:number,start:string|null):{invalid:boolean;start:number}{
	const text=start??'';
	if(mode<THUNAR_SBR_NUMBER_MODE_ABC){
		// "start" must be a positive number
		const {value,end}=strtoul(text);
		return {invalid:end===0||end!==text.length,start:value};
	}
	if(mode===THUNAR_SBR_NUMBER_MODE_ABC){
		// strlen counts bytes: one ASCII letter, 'a' to 'z' after g_unichar_tolower
		const first=text.length?text.charCodeAt(0):0;
		const lower=gUnicharTolower(first);
		return {invalid:new TextEncoder().encode(text).length!==1||lower<a||lower>z,start:first};
	}
	return {invalid:true,start:0};
}

// ThunarSbrNumberRenamer
export class ThunarSbrNumberRenamer extends ThunarxRenamer {
	readonly typeName='ThunarSbrNumberRenamer';
	readonly propertySpecs:readonly RenamerPropertySpec[]=[
		{name:'mode',type:'enum',enumValues:numberModeValues},
		{name:'start',type:'string'},
		{name:'text',type:'string'},
		{name:'text-mode',type:'enum',enumValues:textModeValues},
	];
	private mode=THUNAR_SBR_NUMBER_MODE_123;
	private start:string|null=null;
	private text:string|null=null;
	private textMode=THUNAR_SBR_TEXT_MODE_OTN;
	// thunar_sbr_number_renamer_new; "start" ("1"), "text" (". ") and
	// "text-mode" (NTO) are G_PARAM_CONSTRUCT
	constructor(){
		super('Numbering');
		this.setStart('1');this.setText('. ');this.setTextMode(THUNAR_SBR_TEXT_MODE_NTO);
		this.constructed();
	}
	override getProperty<T=RenamerValue>(name:string):T{
		switch(name){
			case 'mode':return this.mode as T;
			case 'start':return this.start as T;
			case 'text':return this.text as T;
			case 'text-mode':return this.textMode as T;
		}
		throw Error('invalid property '+name);
	}
	override setProperty(name:string,value:unknown):void{
		switch(name){
			case 'mode':this.setMode(Number(value));break;
			case 'start':this.setStart(value===null?null:String(value));break;
			case 'text':this.setText(value===null?null:String(value));break;
			case 'text-mode':this.setTextMode(Number(value));break;
		}
	}
	// the setters run thunar_sbr_number_renamer_update, then notify
	setMode(mode:number):void{if(this.mode===mode)return;this.mode=mode;this.update();this.notify('mode')}
	setStart(start:string|null):void{if(this.start===start)return;this.start=start;this.update();this.notify('start')}
	setText(text:string|null):void{if(this.text===text)return;this.text=text;this.update();this.notify('text')}
	setTextMode(textMode:number):void{if(this.textMode===textMode)return;this.textMode=textMode;this.update();this.notify('text-mode')}
	// thunar_sbr_number_renamer_update: the view puts the "error" style
	// class on the start entry while this is TRUE
	startInvalid():boolean{return numberStart(this.mode,this.start).invalid}
	private update():void{this.notify('start-invalid');this.changed()}

	// thunar_sbr_number_renamer_process
	protected override realProcess(_file:RenamerFile,text:string,index:number):string{
		const {invalid,start}=numberStart(this.mode,this.start);
		if(invalid)return text;
		// guint arithmetic: start + idx wraps at 2^32
		const n=(start+index)>>>0;
		let number:string;
		switch(this.mode){
			case THUNAR_SBR_NUMBER_MODE_123:number=String(n);break;
			case THUNAR_SBR_NUMBER_MODE_010203:number=String(n).padStart(2,'0');break;
			case THUNAR_SBR_NUMBER_MODE_001002003:number=String(n).padStart(3,'0');break;
			case THUNAR_SBR_NUMBER_MODE_000100020003:number=String(n).padStart(4,'0');break;
			case THUNAR_SBR_NUMBER_MODE_000010000200003:number=String(n).padStart(5,'0');break;
			case THUNAR_SBR_NUMBER_MODE_ABC:
				if(start>=a&&start<=z)number=String.fromCharCode(Math.min(n,z));
				else if(start>=A&&start<=Z)number=String.fromCharCode(Math.min(n,Z));
				else throw Error('g_assert_not_reached: number renamer start');
				break;
			default:throw Error('g_assert_not_reached: number renamer mode '+this.mode);
		}
		// g_strconcat stops at a NULL text
		const t=this.text;
		switch(this.textMode){
			case THUNAR_SBR_TEXT_MODE_OTN:return t===null?text:text+t+number;
			case THUNAR_SBR_TEXT_MODE_NTO:return t===null?number:number+t+text;
			case THUNAR_SBR_TEXT_MODE_TN:return t===null?'':t+number;
			case THUNAR_SBR_TEXT_MODE_NT:return t===null?number:number+t;
			default:throw Error('g_assert_not_reached: number renamer text mode '+this.textMode);
		}
	}
}
