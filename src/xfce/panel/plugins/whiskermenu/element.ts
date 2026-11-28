// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/element.h and element.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
import type {PlatformServices} from '../../../../vgtk/platform/index.ts';
import {markupEscape,shellParseArgv} from '../launcher/launcher-exec.ts';
import {NO_MATCH,type Query} from './query.ts';

// a GThemedIcon or a GFileIcon
export type ElementIcon={kind:'themed';name:string}|{kind:'file';path:string};

// the services an element runs with, and the dialogs it shows through the view
export interface ElementContext {
	services:Pick<PlatformServices,'fs'|'launcher'|'env'>;
	// xfce_dialog_show_error: primary text and the GError message
	error(primary:string,secondary:string):void;
	// xfce_dialog_confirm: the confirm button label, secondary and primary text
	confirm(request:{icon:string|null;confirmLabel:string;secondary:string;primary:string}):Promise<boolean>;
}

// Element::set_icon: a themed name without a known image suffix, or a file
export function elementIcon(icon:string|null|undefined):ElementIcon|undefined{
	if(icon==null)return undefined;
	if(icon.startsWith('/'))return {kind:'file',path:icon};
	const pos=icon.lastIndexOf('.');
	if(pos<0)return {kind:'themed',name:icon};
	const suffix=icon.slice(pos).toLowerCase();
	if(suffix==='.png'||suffix==='.xpm'||suffix==='.svg'||suffix==='.svgz')return {kind:'themed',name:icon.slice(0,pos)};
	return {kind:'themed',name:icon};
}

// g_utf8_collate_key: NFKC, then strxfrm, which musl (the wasm libc)
// implements as a copy, so keys order by code point
const collateKey=(text:string)=>text.normalize('NFKC');

export abstract class Element {
	private icon:ElementIcon|undefined;
	private text:string|null=null;
	private tooltip:string|null=null;
	private sortKey:string|null=null;
	getIcon():ElementIcon|undefined{return this.icon;}
	getText():string|null{return this.text;}
	getTooltip():string|null{return this.tooltip;}
	run(_ctx:ElementContext):Promise<void>{return Promise.resolve();}
	search(_query:Query):number{return NO_MATCH;}
	// g_strcmp0 (lhs->m_sort_key, rhs->m_sort_key) < 0
	static lessThan(lhs:Element,rhs:Element):boolean{return Element.compare(lhs,rhs)<0;}
	static compare(lhs:Element,rhs:Element):number{
		const a=lhs.sortKey,b=rhs.sortKey;
		if(a===b)return 0;
		if(a===null)return -1;
		if(b===null)return 1;
		return a<b?-1:1;
	}
	protected setIcon(icon:string|null|undefined):void{this.icon=elementIcon(icon);}
	protected setText(text:string):void{this.text=text;this.sortKey=collateKey(text);}
	protected setTooltip(tooltip:string|null|undefined):void{this.tooltip=tooltip?markupEscape(tooltip):null;}
	// Element::spawn: g_shell_parse_argv, then xfce_spawn with
	// G_SPAWN_SEARCH_PATH; the Broadway build has no startup notification
	protected async spawn(ctx:ElementContext,command:string,workingDirectory:string|null,_startupNotify:boolean,_iconName:string|null):Promise<void>{
		let argv:string[];
		try{argv=shellParseArgv(command);}
		catch(error){ctx.error('Failed to execute command "'+command+'".',String((error as Error).message));return;}
		let cwd=workingDirectory??undefined;
		if(cwd!==undefined){
			let directory=false;
			try{directory=(await ctx.services.fs.stat(cwd)).directory;}catch{/* missing */}
			// xfce_spawn drops a working directory that does not exist
			if(!directory){console.warn('Working directory "'+cwd+'" does not exist. It won\'t be used when spawning "'+argv[0]+'".');cwd=undefined;}
		}
		try{await ctx.services.launcher.spawn(argv,{cwd});}
		catch(error){ctx.error('Failed to execute command "'+command+'".',String((error as Error)?.message??error));}
	}
}
