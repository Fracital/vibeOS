// Thunar 4.21.7 c5787ce8, plugins/thunar-sbr/thunar-sbr-case-renamer.c, with
// g_utf8_strdown, g_utf8_strup, g_unichar_isspace and g_unichar_isalpha of
// GLib 2.86 glib/guniprop.c for the LOCALE_NORMAL case (the wasm libc
// reports a C.UTF-8 or en locale; only az, tr and lt change the mapping).
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// Copyright (C) 1999 Tom Tromey, Copyright (C) 2000 Red Hat, Inc. (GLib)
// LGPL-2.0-or-later and LGPL-2.1-or-later; see THUNAR.LICENSE and GLIB.LICENSE.
// Character types and the special-casing expansions come from the JS
// engine's Unicode tables, as in src/xfce/mousepad/gtksourceview/gunicode.ts.
import { gUnicharToupper, gUnicharTolower } from '../mousepad/gtksourceview/gunicode';
import { ThunarxRenamer, type RenamerFile, type RenamerPropertySpec, type RenamerValue } from './thunarx-renamer';
import { caseRenamerModeValues, THUNAR_SBR_CASE_RENAMER_MODE_LOWER, THUNAR_SBR_CASE_RENAMER_MODE_UPPER, THUNAR_SBR_CASE_RENAMER_MODE_TITLE, THUNAR_SBR_CASE_RENAMER_MODE_FIRST_UPPER } from './thunar-sbr-enum-types';

const lowerOrTitle=/^[\p{Ll}\p{Lt}]$/u;
const upperOrTitle=/^[\p{Lu}\p{Lt}]$/u;
const alpha=/^\p{L}$/u;
const mark=/^\p{M}$/u;
const separator=/^[\p{Zs}\p{Zl}\p{Zp}]$/u;

// g_unichar_isspace: TAB, LF, CR and FF are special-cased, VT is not
export function gUnicharIsspace(c:string):boolean{
	return c==='\t'||c==='\n'||c==='\r'||c==='\f'||separator.test(c);
}
// g_unichar_isalpha: Lu, Ll, Lt, Lm and Lo
export function gUnicharIsalpha(c:string):boolean{return alpha.test(c)}

// real_toupper with LOCALE_NORMAL: U+0345 moves after the following marks
// as U+0399; lowercase and titlecase letters take their full uppercase
// (special casing such as U+00DF to "SS"); everything else is copied
export function gUtf8Strup(text:string):string{
	const chars=Array.from(text);
	let result='';
	for(let i=0;i<chars.length;i++){
		const c=chars[i];
		if(c==='ͅ'){
			// output_marks (remove_dot FALSE)
			while(i+1<chars.length&&mark.test(chars[i+1]))result+=chars[++i];
			result+='Ι';
		}else if(lowerOrTitle.test(c))result+=c.toUpperCase();
		else result+=c;
	}
	return result;
}
// real_tolower with LOCALE_NORMAL: a capital sigma is final unless a letter
// follows it; uppercase and titlecase letters take their full lowercase
// (U+0130 to "i" with a combining dot); everything else is copied
export function gUtf8Strdown(text:string):string{
	const chars=Array.from(text);
	let result='';
	for(let i=0;i<chars.length;i++){
		const c=chars[i];
		if(c==='Σ')result+=i+1<chars.length&&alpha.test(chars[i+1])?'σ':'ς';
		else if(upperOrTitle.test(c))result+=c.toLowerCase();
		else result+=c;
	}
	return result;
}

// tscr_utf8_strcase: the first letter (of each space separated word with
// title_case) is uppercased with g_unichar_toupper, the rest lowercased
export function tscrUtf8Strcase(text:string,titleCase:boolean):string{
	let upper=true,result='';
	for(const t of text){
		let c=t.codePointAt(0)!;
		if(titleCase&&gUnicharIsspace(t))upper=true;
		else if(upper&&gUnicharIsalpha(t)){c=gUnicharToupper(c);upper=false}
		else c=gUnicharTolower(c);
		result+=String.fromCodePoint(c);
	}
	return result;
}

// ThunarSbrCaseRenamer
export class ThunarSbrCaseRenamer extends ThunarxRenamer {
	readonly typeName='ThunarSbrCaseRenamer';
	readonly propertySpecs:readonly RenamerPropertySpec[]=[{name:'mode',type:'enum',enumValues:caseRenamerModeValues}];
	private mode=THUNAR_SBR_CASE_RENAMER_MODE_LOWER;
	// thunar_sbr_case_renamer_new
	constructor(){super('Uppercase / Lowercase');this.constructed()}
	override getProperty<T=RenamerValue>(name:string):T{
		if(name==='mode')return this.mode as T;
		throw Error('invalid property '+name);
	}
	override setProperty(name:string,value:unknown):void{
		if(name==='mode')this.setMode(Number(value));
	}
	getMode():number{return this.mode}
	// thunar_sbr_case_renamer_set_mode: notify, then "changed"
	setMode(mode:number):void{
		if(this.mode===mode)return;
		this.mode=mode;
		this.notify('mode');
		this.changed();
	}
	// thunar_sbr_case_renamer_process
	protected override realProcess(_file:RenamerFile,text:string):string{
		switch(this.mode){
			case THUNAR_SBR_CASE_RENAMER_MODE_LOWER:return gUtf8Strdown(text);
			case THUNAR_SBR_CASE_RENAMER_MODE_UPPER:return gUtf8Strup(text);
			case THUNAR_SBR_CASE_RENAMER_MODE_TITLE:return tscrUtf8Strcase(text,true);
			case THUNAR_SBR_CASE_RENAMER_MODE_FIRST_UPPER:return tscrUtf8Strcase(text,false);
			default:throw Error('g_assert_not_reached: case renamer mode '+this.mode);
		}
	}
}
