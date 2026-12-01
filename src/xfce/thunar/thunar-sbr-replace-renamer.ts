// Thunar 4.21.7 c5787ce8, plugins/thunar-sbr/thunar-sbr-replace-renamer.c.
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// LGPL-2.0-or-later; see THUNAR.LICENSE.
// The wasm build is configured with -Dpcre2=disabled, so HAVE_PCRE2 is
// undefined: utf8_regexp_supported stays FALSE, the "Regular Expression"
// check button is insensitive, set_regexp normalizes every value to FALSE
// and process always runs the plain tsrr_replace search.
import { gUnicharToupper } from '../mousepad/gtksourceview/gunicode';
import { ThunarxRenamer, type RenamerFile, type RenamerPropertySpec, type RenamerValue } from './thunarx-renamer';

// tsrr_replace: every match of pattern (compared character by character,
// through g_unichar_toupper unless case sensitive) becomes replacement
export function tsrrReplace(text:string,pattern:string,replacement:string|null,caseSensitive:boolean):string{
	const t=Array.from(text),p=Array.from(pattern);
	let result='',i=0;
	while(i<t.length){
		let k=0;
		for(;k<p.length&&i+k<t.length;k++){
			const pc=p[k].codePointAt(0)!,tc=t[i+k].codePointAt(0)!;
			if(pc!==tc&&(caseSensitive||gUnicharToupper(pc)!==gUnicharToupper(tc)))break;
		}
		if(k===p.length){
			// g_string_append of a NULL replacement appends nothing
			result+=replacement??'';
			i+=k;
		}else result+=t[i++];
	}
	return result;
}

// ThunarSbrReplaceRenamer
export class ThunarSbrReplaceRenamer extends ThunarxRenamer {
	readonly typeName='ThunarSbrReplaceRenamer';
	readonly propertySpecs:readonly RenamerPropertySpec[]=[
		{name:'case-sensitive',type:'boolean'},
		{name:'pattern',type:'string'},
		{name:'replacement',type:'string'},
		{name:'regexp',type:'boolean'},
	];
	private caseSensitive=false;
	private regexp=false;
	private pattern:string|null=null;
	private replacement:string|null=null;
	// TRUE if PCRE is available and supports UTF-8: never without HAVE_PCRE2
	readonly utf8RegexpSupported=false;
	// thunar_sbr_replace_renamer_new; the pattern and replacement entry
	// bindings (G_BINDING_SYNC_CREATE from empty entries) set both to ""
	constructor(){super('Search & Replace');this.setPattern('');this.setReplacement('');this.constructed()}
	override getProperty<T=RenamerValue>(name:string):T{
		switch(name){
			case 'case-sensitive':return this.caseSensitive as T;
			case 'pattern':return this.pattern as T;
			case 'replacement':return this.replacement as T;
			case 'regexp':return this.regexp as T;
		}
		throw Error('invalid property '+name);
	}
	override setProperty(name:string,value:unknown):void{
		switch(name){
			case 'case-sensitive':this.setCaseSensitive(Boolean(value));break;
			case 'pattern':this.setPattern(value===null?null:String(value));break;
			case 'replacement':this.setReplacement(value===null?null:String(value));break;
			case 'regexp':this.setRegexp(Boolean(value));break;
		}
	}
	// the setters emit "changed", then notify
	setCaseSensitive(value:boolean):void{if(this.caseSensitive===value)return;this.caseSensitive=value;this.changed();this.notify('case-sensitive')}
	setPattern(value:string|null):void{if(this.pattern===value)return;this.pattern=value;this.changed();this.notify('pattern')}
	setReplacement(value:string|null):void{if(this.replacement===value)return;this.replacement=value;this.changed();this.notify('replacement')}
	// thunar_sbr_replace_renamer_set_regexp: TRUE only with UTF-8 PCRE
	setRegexp(value:boolean):void{
		const regexp=value&&this.utf8RegexpSupported;
		if(this.regexp===regexp){
			// the view's check button was toggled to a value the renamer
			// refused: the binding's own notify does not reach it here
			if(regexp!==value)this.notify('regexp');
			return;
		}
		this.regexp=regexp;this.changed();this.notify('regexp');
	}
	// thunar_sbr_replace_renamer_process
	protected override realProcess(_file:RenamerFile,text:string):string{
		// nothing to replace if we don't have a pattern
		if(this.pattern===null||this.pattern==='')return text;
		// without HAVE_PCRE2 the regexp branch falls through to tsrr_replace
		return tsrrReplace(text,this.pattern,this.replacement,this.caseSensitive);
	}
}
