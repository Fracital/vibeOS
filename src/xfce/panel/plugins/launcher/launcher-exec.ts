// xfce4-panel e801d6e2, plugins/launcher/launcher.c (launcher_plugin_item_exec,
// launcher_plugin_uri_list_extract), with the library code those functions
// call: libxfce4util 4.21.0 xfce_expand_desktop_entry_field_codes
// (xfce-miscutils.c:498), GLib g_shell_quote and g_shell_parse_argv
// (gshell.c), g_uri_list_extract_uris and g_markup_escape_text.
// GPL-2.0-or-later (launcher.c), LGPL-2.0-or-later (libxfce4util, GLib).
// Also the text of the launcher.c query-tooltip handlers.
import {LauncherArrow,type LauncherItemState,type LauncherState} from './launcher.ts';

// g_markup_escape_text: the five XML specials
export function markupEscape(text:string):string{
	return text.replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\'':'&#39;','"':'&quot;'}[c]!));
}

// g_markup_printf_escaped ("<b>%s</b>\n%s") and ("<b>%s</b>")
export function itemMarkup(name:string,comment:string):string{
	return comment?'<b>'+markupEscape(name)+'</b>\n'+markupEscape(comment):'<b>'+markupEscape(name)+'</b>';
}

// the GtkTooltip calls of the query-tooltip handlers (vgtk GtkTooltip)
export interface LauncherTooltip {
	setMarkup(markup:string):void;
	setText(text:string):void;
	setIconFromGicon(url:string|null,size:'dnd'):void;
}
// launcher_plugin_item_query_tooltip (launcher.c:2402): the bold name and
// the comment, or the name alone, with the item icon at GTK_ICON_SIZE_DND.
// launcher_plugin_tooltip_icon's GIcon is the snapshot's 32px dialogIcon
// lookup (a file URL for an absolute name, else the themed icon).
export function itemQueryTooltip(tooltip:LauncherTooltip,item:LauncherItemState):boolean{
	// require atleast an item name
	if(!item.name)return false;
	if(item.comment)tooltip.setMarkup(itemMarkup(item.name,item.comment));
	else tooltip.setText(item.name);
	tooltip.setIconFromGicon(item.dialogIcon||null,'dnd');
	return true;
}
// launcher_plugin_button_query_tooltip (launcher.c:2012)
export function buttonQueryTooltip(tooltip:LauncherTooltip,state:Pick<LauncherState,'items'|'disableTooltips'|'arrow'>):boolean{
	if(state.disableTooltips)return false;
	// check if we show tooltips
	if(state.arrow===LauncherArrow.Internal||!state.items.length)return false;
	return itemQueryTooltip(tooltip,state.items[0]);
}

// g_shell_quote, which xfce_g_string_append_quoted appends
export function shellQuote(text:string):string{
	return '\''+text.replace(/'/g,'\'\\\'\'')+'\'';
}

export class ShellError extends Error {}

// gshell.c tokenize_command_line and g_shell_unquote: blanks split words,
// a backslash escapes one character (backslash-newline vanishes), single
// quotes are literal, double quotes only escape $ ` " \ and newline, and an
// unquoted # at the start of a word comments out the rest of the line.
export function shellParseArgv(command:string):string[]{
	const argv:string[]=[];
	let word='',inWord=false;
	for(let i=0;i<command.length;i++){
		const c=command[i];
		if(!inWord&&c==='#'){
			while(i<command.length&&command[i]!=='\n')i++;
			continue;
		}
		if(c===' '||c==='\t'||c==='\n'){
			if(inWord){argv.push(word);word='';inWord=false;}
			continue;
		}
		inWord=true;
		if(c==='\\'){
			if(i+1>=command.length)throw new ShellError('Text ended just after a "\\" character. (The text was "'+command+'")');
			const next=command[++i];
			if(next!=='\n')word+=next;
			continue;
		}
		if(c==='\''){
			const end=command.indexOf('\'',i+1);
			if(end<0)throw new ShellError('Text ended before matching quote was found for \'. (The text was "'+command+'")');
			word+=command.slice(i+1,end);i=end;
			continue;
		}
		if(c==='"'){
			let j=i+1,closed=false;
			for(;j<command.length;j++){
				const d=command[j];
				if(d==='"'){closed=true;break;}
				if(d==='\\'&&j+1<command.length&&'$`"\\\n'.includes(command[j+1])){
					if(command[j+1]!=='\n')word+=command[j+1];
					j++;continue;
				}
				word+=d;
			}
			if(!closed)throw new ShellError('Text ended before matching quote was found for ". (The text was "'+command+'")');
			i=j;
			continue;
		}
		word+=c;
	}
	if(inWord)argv.push(word);
	if(!argv.length)throw new ShellError('Text was empty (or contained only whitespace)');
	return argv;
}

// g_file_new_for_uri and g_file_get_path: only file URIs have a local path
export function pathFromUri(uri:string):string|undefined{
	try{
		const url=new URL(uri);
		if(url.protocol!=='file:')return undefined;
		return decodeURIComponent(url.pathname);
	}catch{return undefined;}
}

// g_filename_to_uri: GLib leaves !$&'()*+,;=:@/ and the unreserved set as is
export function uriFromPath(path:string):string{
	let out='file://';
	for(const byte of new TextEncoder().encode(path)){
		const c=String.fromCharCode(byte);
		out+=/[A-Za-z0-9\-._~!$&'()*+,;=:@/]/.test(c)?c:'%'+byte.toString(16).toUpperCase().padStart(2,'0');
	}
	return out;
}

// g_uri_is_valid (G_URI_FLAGS_NONE): a scheme followed by ':'
export function uriIsValid(text:string):boolean{
	if(!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(text))return false;
	try{new URL(text);return true;}catch{return false;}
}

export interface FieldCodeContext {uriList:readonly string[];icon?:string;name?:string;uri?:string;requiresTerminal:boolean;terminalOpener:string}

// xfce_expand_desktop_entry_field_codes; terminalOpener is "xfce-open" when
// g_find_program_in_path finds it, otherwise "exo-open"
export function expandFieldCodes(command:string,context:FieldCodeContext):string{
	let string='';
	if(context.requiresTerminal)string+=context.terminalOpener+' --launch TerminalEmulator ';
	for(let i=0;i<command.length;i++){
		if(command[i]==='%'&&i+1<command.length){
			const code=command[++i];
			switch(code){
				case 'f':case 'F':
					for(const [n,uri] of context.uriList.entries()){
						const filename=pathFromUri(uri);
						if(filename!==undefined)string+=shellQuote(filename);
						if(code==='f')break;
						if(n+1<context.uriList.length)string+=' ';
					}
					break;
				case 'u':case 'U':
					for(const [n,uri] of context.uriList.entries()){
						string+=shellQuote(uri);
						if(code==='u')break;
						if(n+1<context.uriList.length)string+=' ';
					}
					break;
				case 'i':
					if(context.icon)string+='--icon '+shellQuote(context.icon);
					break;
				case 'c':
					if(context.name)string+=shellQuote(context.name);
					break;
				case 'k':
					if(context.uri)string+=shellQuote(context.uri);
					break;
				case '%':
					string+='%';
					break;
			}
		}else string+=command[i];
	}
	return string;
}

// g_uri_list_extract_uris: lines of a text/uri-list, comments dropped and
// surrounding whitespace trimmed
function uriListExtractUris(data:string):string[]{
	const uris:string[]=[];
	for(const line of data.split(/\r\n|\n|\r/)){
		if(line.startsWith('#'))continue;
		const trimmed=line.trim();
		if(trimmed)uris.push(trimmed);
	}
	return uris;
}

// launcher.c:266 drop_targets, in the order launcher_plugin_supported_drop tests
export const dropTargets=['text/uri-list','STRING','UTF8_STRING','text/plain'] as const;

// launcher_plugin_supported_drop (launcher.c:2071): the first offered target
// that is in drop_targets; nothing while control is held
export function supportedDrop(offered:readonly string[],control:boolean):string|undefined{
	if(control)return undefined;
	return offered.find(target=>(dropTargets as readonly string[]).includes(target));
}

// launcher_plugin_uri_list_extract (launcher.c:2574)
export function uriListExtract(target:string,data:string):string[]{
	if(!data.length)return [];
	if(target==='text/uri-list')return uriListExtractUris(data);
	const list:string[]=[];
	for(const line of data.split(/[\n\r]/)){
		if(!line)continue;
		let uri:string|undefined;
		if(line.startsWith('/'))uri=uriFromPath(line);
		else if(uriIsValid(line))uri=line;
		if(uri!==undefined)list.push(uri);
	}
	return list;
}

// launcher_plugin_item_exec (launcher.c:2505): one instance per URI when the
// command takes no list (%F or %U)
export function execBatches(command:string,uriList:readonly string[]):string[][]{
	if(uriList.length&&!command.includes('%F')&&!command.includes('%U'))return uriList.map(uri=>[uri]);
	return [[...uriList]];
}
