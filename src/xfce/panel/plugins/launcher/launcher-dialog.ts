// xfce4-panel e801d6e2, plugins/launcher/launcher-dialog.c: the parts of the
// dialog that need no widgets. GPL-2.0-or-later.
import {markupEscape} from './launcher-exec.ts';

// g_utf8_normalize (G_NORMALIZE_ALL) then g_utf8_casefold
export const casefold=(text:string)=>text.normalize('NFKD').toLowerCase();

// launcher_dialog_add_visible_function (launcher-dialog.c:112): the search
// text against the escaped, normalized and casefolded name markup
export function addVisible(search:string,markup:string):boolean{
	if(!search)return true;
	return casefold(markupEscape(markup)).includes(casefold(search));
}

// launcher_dialog_item_remove_items (launcher-dialog.c:902) question
export function removeQuestion(names:readonly string[]):string{
	if(names.length===1)return 'Are you sure you want to remove "'+(names[0]||'Unnamed item')+'"?';
	return 'Are you sure that you want to remove these '+names.length+' items?';
}

// garcon_menu_item_get_name for a row: the bold part of its markup
export function markupName(markup:string):string{
	const match=/^<b>([\s\S]*?)<\/b>/.exec(markup);
	return (match?.[1]??'').replace(/&(amp|lt|gt|quot|#39);/g,(_,e:string)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':'\''}[e]!));
}
