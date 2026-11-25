// xfce4-settings/dialogs/mime-settings/xfce-mime-window.c, aacc6077e924fc.
// Translate mime_user and mime_model against registered guest MIME types;
// default lookup is injected from the eventual shared GAppInfo service.
import {ini} from '../../../vgtk/platform/guestIcons';
export interface MimeRow {type:string;application?:string;userSet:boolean}
export function mimeUser(text:string):Set<string>{
	const groups=ini(text);
	return new Set(['Added Associations','Default Applications'].flatMap(g=>[...(groups.get(g)?.keys()??[])]));
}
export async function mimeModel(types:Iterable<string>,user:Set<string>,lookup:(type:string)=>Promise<string|undefined>):Promise<MimeRow[]>{
	const rows:MimeRow[]=[];
	for(const type of [...new Set(types)].sort())rows.push({type,application:await lookup(type),userSet:user.has(type)});
	return rows;
}
export function filterMime(rows:MimeRow[],query:string):MimeRow[]{
	const fold=(s:string)=>s.toLowerCase().replaceAll('ß','ss');
	return rows.filter(row=>fold(row.type).includes(fold(query)));
}
