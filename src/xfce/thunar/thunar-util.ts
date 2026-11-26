// Thunar 4.21.7 c5787ce8, thunar/thunar-util.c: humanize_file_time.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial: C.UTF-8 English date formatting for the reference session.
// Arbitrary locale and the full GLib strftime extension set are pending.
// Input timestamps are milliseconds from vgtk FileInfo, not GLib seconds.
const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const two = (number: number) => String(number).padStart(2,'0');
function dateFormat(date: Date, format: string): string {
	const year = date.getFullYear(), month = date.getMonth(), day = date.getDate();
	const hour = date.getHours(), minute = date.getMinutes(), second = date.getSeconds();
	const dateText = two(month+1)+'/'+two(day)+'/'+two(year%100);
	const timeText = two(hour)+':'+two(minute)+':'+two(second);
	const values: Record<string,string> = {
		'%':'%',Y:String(year),y:two(year%100),m:two(month+1),d:two(day),e:String(day).padStart(2,' '),
		H:two(hour),I:two(hour%12||12),M:two(minute),S:two(second),p:hour<12?'AM':'PM',
		A:days[date.getDay()],a:days[date.getDay()].slice(0,3),B:months[month],b:months[month].slice(0,3),
		x:dateText,X:timeText,c:days[date.getDay()].slice(0,3)+' '+months[month].slice(0,3)+' '+String(day).padStart(2,' ')+' '+timeText+' '+year,
		F:String(year)+'-'+two(month+1)+'-'+two(day),T:timeText,R:two(hour)+':'+two(minute),
	};
	return format.replace(/%([%A-Za-z])/g,(token,key) => values[key] ?? token);
}
export function humanizeFileTime(ms: number | undefined, dateStyle: string, dateCustomStyle: string | null, now = new Date()): string {
	if (!ms || !Number.isFinite(ms)) return 'Unknown';
	const file = new Date(ms);
	if (!Number.isFinite(file.getTime())) return 'Unknown';
	const style = dateStyle.replace('THUNAR_DATE_STYLE_','');
	if (style === 'SIMPLE' || style === 'SHORT' || style === 'CUSTOM_SIMPLE') {
		const diff = (Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()) - Date.UTC(file.getFullYear(),file.getMonth(),file.getDate())) / 86400000;
		if (diff === 0 || diff === 1) {
			const day = diff === 0 ? 'Today' : 'Yesterday';
			return style === 'SHORT' ? day+' at '+dateFormat(file,'%X') : day;
		}
		if (style === 'CUSTOM_SIMPLE') return dateFormat(file,dateCustomStyle ?? '');
		const weekday = diff > 1 && diff < 7;
		return dateFormat(file,style === 'SIMPLE' ? weekday?'%A':'%x' : weekday?'%A at %X':'%x at %X');
	}
	if (style === 'LONG') return dateFormat(file,'%c');
	if (style === 'YYYYMMDD') return dateFormat(file,'%Y-%m-%d %H:%M:%S');
	if (style === 'MMDDYYYY') return dateFormat(file,'%m-%d-%Y %H:%M:%S');
	if (style === 'DDMMYYYY') return dateFormat(file,'%d-%m-%Y %H:%M:%S');
	return dateFormat(file,dateCustomStyle ?? '');
}

// thunar_util_get_statusbar_text_for_files and _for_single_file, C.UTF-8.
// The folder caller must pass the full model, not just visible rows.
import type { ThunarFile } from './thunar-file';
export interface StatusbarOptions {
	active:number;
	showHidden:boolean;
	binary:boolean;
	dateStyle:string;
	dateCustomStyle:string|null;
}
export function formatSize(size:number,binary:boolean,long=false):string {
	const base=binary?1024:1000;
	if(size<base)return size+(size===1?' byte':' bytes');
	const units=binary?['KiB','MiB','GiB','TiB','PiB','EiB']:['kB','MB','GB','TB','PB','EB'];
	let value=size/base,unit=0;
	while(value>=base&&unit<units.length-1){value/=base;unit++}
	const formatted=value.toFixed(1)+' '+units[unit];
	return long?formatted+' ('+size+' bytes)':formatted;
}
const joinStatus=(parts:string[])=>parts.join('  |  ');
export function getStatusbarTextForFiles(files:readonly ThunarFile[],options:StatusbarOptions):string {
	let folders=0,hiddenFolders=0,count=0,hiddenFiles=0,size=0,modified:number|undefined;
	for(const file of files){
		if(file.isDirectory()){folders++;if(file.isHidden())hiddenFolders++}
		else{count++;if(file.isHidden())hiddenFiles++;size+=file.getSize()}
		const date=file.getDate('modified');
		if(date!==undefined&&(modified===undefined||date>=modified))modified=date;
	}
	const hidden=(n:number)=>options.active&32&&!options.showHidden&&n>0?' ('+n+' hidden)':'';
	const parts:string[]=[];
	if(folders)parts.push(folders+(folders===1?' folder':' folders')+hidden(hiddenFolders));
	if(count)parts.push(count+(count===1?' file':' files')+hidden(hiddenFiles)+(options.active&1?': '+formatSize(size,options.binary,!!(options.active&2)):''));
	if(!parts.length)parts.push('0 items');
	if(options.active&16&&modified!==undefined)parts.push('Last Modified: '+humanizeFileTime(modified,options.dateStyle,options.dateCustomStyle));
	return joinStatus(parts);
}
export function getStatusbarTextForSingleFile(file:ThunarFile,options:StatusbarOptions,description:string):string {
	const parts:string[]=[];
	if(options.active&8)parts.push('"'+file.displayName+'"'+(file.displayName!==file.getBasename()?' ('+file.getBasename()+')':''));
	if(options.active&1&&(file.isRegular()||file.isSymlink()))parts.push(formatSize(file.getSize(),options.binary,!!(options.active&2)));
	if(options.active&4){
		const type=file.getContentType();
		const value=type==='inode/symlink'?'broken link':file.isSymlink()?'link to '+file.getSymlinkTarget():file.isShortcut()?'shortcut':file.isMountable()?'mountable':file.isMountpoint()?'mount point':description;
		if(value)parts.push(value);
	}
	const original=file.getOriginalPath();
	if(original!==null)parts.push('Original Path: '+original);
	// Image dimensions require the guest image-info service (GdkPixbuf).
	if(options.active&16)parts.push('Last Modified: '+file.getDateString('modified',options.dateStyle,options.dateCustomStyle));
	return joinStatus(parts);
}

// thunar_util_str_get_extension and thunar_util_next_new_file_name_raw.
export function filenameExtension(name:string):string {
	let dot=name.lastIndexOf('.');
	if(dot<=0||dot===name.length-1)return '';
	const ext=name.slice(dot+1).toLowerCase();
	if(['gz','bz2','lzma','lrz','rpm','lzo','xz','z'].includes(ext)){
		const prior=name.lastIndexOf('.',dot-1);
		if(prior>0&&dot-prior-1>=2&&dot-prior-1<=5)dot=prior;
	}else if(ext==='in'){
		for(let count=0;count<3;count++){
			const prior=name.lastIndexOf('.',dot-1);
			if(prior<=0||dot-prior-1<2)break;
			const again=name.slice(prior+1,dot).toLowerCase()==='in';
			dot=prior;if(!again)break;
		}
	}
	return name.slice(dot);
}
export function nextNewFileNameRaw(names:ReadonlySet<string>,name:string,mode:'new'|'copy'|'link',directory=false):string{
	const ext=directory?'':filenameExtension(name),stem=name.slice(0,name.length-ext.length);
	let candidate=name,count=0;
	while(names.has(candidate)){
		count++;
		candidate=mode==='new'?stem+' '+count+ext:mode==='copy'?stem+' (copy '+count+')'+ext:(count===1?'link to ':'link '+count+' to ')+stem+ext;
	}
	return candidate;
}

// thunar_util_get_search_prefix / is_a_search_query; the caller supplies
// the localized "Search:" string, matching gettext in the C reference.
export function getSearchPrefix(localized='Search:'):string{return localized+' '}
export function isSearchQuery(text:string,localized='Search:'):boolean{return text.startsWith(getSearchPrefix(localized))}

// g_regex_split("\\s+") uses PCRE2_UCP in GLib 2.86, including NEL and
// Unicode separator characters, but not the JS-specific BOM whitespace.
export function splitSearchQuery(normalized:string):string[]{return normalized.split(/\p{White_Space}+/u)}
export function searchTermsMatch(terms:readonly string[],normalized:string):boolean{return terms.every(term=>normalized.includes(term))}

// thunar_util_strjoin_list skips both NULL and empty strings.
export function strjoinList(values:readonly (string|null|undefined)[],separator:string|null):string{
	return values.filter((value):value is string=>typeof value==='string'&&value!=='').join(separator??'');
}

// thunar_util_accel_path_to_id: return the suffix after the last slash.
// Malformed paths with no slash are rejected rather than dereferencing NULL.
export function accelPathToId(path:string|null):string|null{
	if(path===null)return null;
	const slash=path.lastIndexOf('/');
	return slash<0?null:path.slice(slash+1);
}
