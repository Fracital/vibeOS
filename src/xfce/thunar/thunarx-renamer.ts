// Thunar 4.21.7 c5787ce8, thunarx/thunarx-renamer.c, thunarx-renamer-provider.c,
// thunarx_param_spec_get_option_name (thunarx/thunarx-private.c) and the
// string transforms thunar_g_initialize_transformations registers
// (thunar/thunar-gobject-extensions.c), which thunarx_renamer_real_load
// reaches through g_value_transform.
// Copyright (c) 2005-2006 Benedikt Meurer <benny@xfce.org>
// LGPL-2.0-or-later (thunarx) and GPL-2.0-or-later (thunar); see THUNAR.LICENSE.
// GObject has no property introspection in vgtk: each renamer lists its own
// properties (the ones g_object_class_list_properties returns for its class
// minus the ThunarxRenamer ones) with the value type the transforms need.
import { GObject } from '../../vgtk/object';
import type { ThunarFile } from './thunar-file';

// a GEnumValue: value, value_name, value_nick
export interface GEnumValue {readonly value:number;readonly name:string;readonly nick:string}
export type RenamerPropertyType='boolean'|'uint'|'string'|'enum';
export interface RenamerPropertySpec {
	// the GParamSpec name, for example "offset-mode"
	readonly name:string;
	readonly type:RenamerPropertyType;
	readonly enumValues?:readonly GEnumValue[];
}
export type RenamerValue=boolean|number|string|null;
// what thunarx_file_info_get_file_info and thunarx_file_info_get_uri give a
// renamer for the file it processes
export type RenamerFile=Pick<ThunarFile,'getInfo'|'uri'>;

// thunarx_param_spec_get_option_name: "offset-mode" becomes "OffsetMode"
export function paramSpecGetOptionName(name:string):string{
	let upper=true,result='';
	for(const c of name){
		if(c==='-')upper=true;
		else if(upper){result+=c>='a'&&c<='z'?c.toUpperCase():c;upper=false}
		else result+=c;
	}
	return result;
}

// strtoul (base 10) of the wasm32 libc, where unsigned long has 32 bits:
// leading isspace, an optional sign (a minus negates modulo 2^32), the digit
// run; ULONG_MAX on overflow. end is the index after the digits, or 0 when
// there are none (endptr == nptr).
export const ULONG_MAX=0xffffffff;
export function strtoul(text:string):{value:number;end:number}{
	let i=0;
	while(i<text.length&&' \t\n\v\f\r'.includes(text[i]))i++;
	let negative=false;
	if(text[i]==='+'||text[i]==='-'){negative=text[i]==='-';i++}
	const start=i;
	let value=0n,overflow=false;
	while(i<text.length&&text[i]>='0'&&text[i]<='9'){
		value=value*10n+BigInt(text.charCodeAt(i)-48);
		if(value>BigInt(ULONG_MAX))overflow=true;
		i++;
	}
	if(i===start)return {value:0,end:0};
	if(overflow)return {value:ULONG_MAX,end:i};
	const result=Number(value);
	return {value:negative?(0x100000000-result)%0x100000000:result,end:i};
}

// g_value_transform to G_TYPE_STRING: value_transform_bool_string,
// value_transform_uint_string, value_transform_string_string and
// value_transform_enum_string (g_enum_to_string: the value name, or the
// number for a value outside the enum)
export function renamerValueToString(spec:RenamerPropertySpec,value:RenamerValue):string|null{
	switch(spec.type){
		case 'boolean':return value?'TRUE':'FALSE';
		case 'uint':return String(Number(value)>>>0);
		case 'string':return value===null?null:String(value);
		case 'enum':return spec.enumValues?.find(item=>item.value===value)?.name??String(value);
	}
}
// g_value_transform from G_TYPE_STRING: thunar-gobject-extensions.c
// transform_string_to_boolean (anything but "FALSE" is TRUE),
// transform_string_to_uint (strtoul) and transform_string_to_enum, which
// ends on the last value when no value name matches
export function renamerValueFromString(spec:RenamerPropertySpec,text:string):RenamerValue{
	switch(spec.type){
		case 'boolean':return text!=='FALSE';
		case 'uint':return strtoul(text).value;
		case 'string':return text;
		case 'enum':{
			let value=0;
			for(const item of spec.enumValues??[]){
				value=item.value;
				if(item.name===text)break;
			}
			return value;
		}
	}
}

// ThunarxRenamer
export abstract class ThunarxRenamer extends GObject {
	private helpUrl:string|null=null;
	private name:string;
	// G_OBJECT_TYPE_NAME, the renamerrc group and LastActiveRenamer value
	abstract readonly typeName:string;
	// the properties the class adds to ThunarxRenamer, in installation order
	abstract readonly propertySpecs:readonly RenamerPropertySpec[];
	constructor(name:string|null){
		super();
		this.name=name??'';
	}
	// thunarx_renamer_constructor: the type name stands in for a missing name
	protected constructed():void{if(!this.name)this.name=this.typeName}
	getHelpUrl():string|null{return this.helpUrl}
	setHelpUrl(helpUrl:string|null):void{this.helpUrl=helpUrl;this.notify('help-url')}
	getName():string{return this.name}
	setName(name:string):void{this.name=name;this.notify('name')}
	// g_object_get_property and g_object_set_property for the class's own
	// properties; the setters notify and emit "changed" as upstream does
	abstract override getProperty<T=RenamerValue>(name:string):T;
	abstract override setProperty(name:string,value:unknown):void;

	// thunarx_renamer_real_process: a copy of text
	protected realProcess(_file:RenamerFile,text:string,_index:number):string{return text}
	// thunarx_renamer_process
	process(file:RenamerFile,text:string,index:number):string{return this.realProcess(file,text,index)}

	// thunarx_renamer_real_load: each property with a setting is transformed
	// from its string and set
	load(settings:ReadonlyMap<string,string>):void{
		for(const spec of this.propertySpecs){
			const setting=settings.get(paramSpecGetOptionName(spec.name));
			if(setting!==undefined)this.setProperty(spec.name,renamerValueFromString(spec,setting));
		}
	}
	// thunarx_renamer_real_save: every property as a string; a NULL string
	// value is kept as null, which xfce_rc_write_entry then refuses
	save(settings:Map<string,string|null>):void{
		for(const spec of this.propertySpecs)settings.set(paramSpecGetOptionName(spec.name),renamerValueToString(spec,this.getProperty(spec.name)));
	}
	// thunarx_renamer_real_get_menu_items: none for the thunar-sbr renamers
	getMenuItems(_files:readonly RenamerFile[]):{name:string;label:string}[]{return []}
	// thunarx_renamer_changed
	changed():void{this.emit('changed')}
}

// thunarx_renamer_provider_get_renamers
export interface ThunarxRenamerProvider {getRenamers():ThunarxRenamer[]}
