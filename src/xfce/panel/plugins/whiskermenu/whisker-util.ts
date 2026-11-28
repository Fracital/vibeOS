// The GLib, libxfce4util and libxfce4ui calls Whisker Menu 2.10.1 makes, over
// the guest file system: XfceRc reading and writing (xfce-rc-simple.c,
// xfce-rc-config.c), xfce_resource_lookup/_lookup_all/_save_location
// (xfce-resource.c), g_find_program_in_path (gutils.c) and
// g_uri_escape_string (guri.c). LGPL-2.0-or-later (libxfce4util, GLib).
import type {FileSystem} from '../../../../vgtk/platform/types.ts';

// xfce_rc_simple_open: groups of key=value lines, '#' comments, entries
// before the first [group] belong to the NULL group
export class XfceRc {
	readonly groups=new Map<string,Map<string,string>>();
	private group:Map<string,string>;
	constructor(text=''){
		this.group=new Map();
		this.groups.set('',this.group);
		for(const raw of text.split('\n')){
			const line=raw.trim();
			if(!line||line.startsWith('#'))continue;
			if(line.startsWith('[')&&line.endsWith(']')){this.setGroup(line.slice(1,-1));continue;}
			const eq=line.indexOf('=');
			if(eq<=0)continue;
			this.group.set(line.slice(0,eq).trim(),line.slice(eq+1).trim());
		}
		this.setGroup(null);
	}
	// xfce_rc_set_group: NULL is the default group
	setGroup(name:string|null):void{
		const key=name??'';
		let group=this.groups.get(key);
		if(!group)this.groups.set(key,group=new Map());
		this.group=group;
	}
	hasGroup(name:string):boolean{return this.groups.has(name);}
	hasEntry(key:string):boolean{return this.group.has(key);}
	readEntry(key:string,fallback:string|null):string|null{return this.group.get(key)??fallback;}
	readBoolEntry(key:string,fallback:boolean):boolean{
		const value=this.group.get(key);
		if(value===undefined)return fallback;
		const lower=value.toLowerCase();
		return lower==='true'||lower==='on'||lower==='yes';
	}
	// strtol without an end check, then the gint cast
	readIntEntry(key:string,fallback:number):number{
		const value=this.group.get(key);
		if(value===undefined)return fallback;
		const match=/^\s*([+-]?\d+)/.exec(value);
		return match?Number(BigInt.asIntN(32,BigInt(match[1]))):0;
	}
	readListEntry(key:string,delimiter=','):string[]|null{
		const value=this.group.get(key);
		return value===undefined?null:value.split(delimiter);
	}
	writeEntry(key:string,value:string):void{this.group.set(key,value);}
	writeBoolEntry(key:string,value:boolean):void{this.writeEntry(key,value?'true':'false');}
	// xfce_rc_simple_flush: the NULL group first, then each group with a blank line between
	toString():string{
		const parts:string[]=[];
		for(const [name,entries] of this.groups){
			if(!entries.size&&name)continue;
			const lines=[...entries].map(([k,v])=>k+'='+v);
			if(!name){if(lines.length)parts.push(lines.join('\n'));continue;}
			parts.push('['+name+']'+(lines.length?'\n'+lines.join('\n'):''));
		}
		return parts.join('\n\n')+'\n';
	}
}

type Env=Readonly<Record<string,string|undefined>>;
const home=(env:Env)=>env.HOME||'/';
const split=(value:string|undefined,fallback:string)=>(value||fallback).split(':').filter(Boolean);

// the XFCE_RESOURCE_CONFIG and XFCE_RESOURCE_DATA search lists, save directory first
export function resourceDirs(env:Env,type:'config'|'data'):string[]{
	if(type==='config')return [env.XDG_CONFIG_HOME||home(env)+'/.config',...split(env.XDG_CONFIG_DIRS,'/etc/xdg')];
	const dirs=[env.XDG_DATA_HOME||home(env)+'/.local/share',...split(env.XDG_DATA_DIRS,'/usr/local/share:/usr/share')];
	if(!dirs.includes('/usr/share'))dirs.push('/usr/share');
	return dirs;
}
const strip=(dir:string)=>dir.replace(/\/+$/,'');

async function exists(fs:FileSystem,path:string,directory:boolean):Promise<boolean>{
	try{return (await fs.stat(path)).directory===directory;}catch{return false;}
}

// xfce_resource_lookup: the first directory holding the resource
export async function resourceLookup(fs:FileSystem,env:Env,type:'config'|'data',resource:string):Promise<string|null>{
	for(const path of await resourceLookupAll(fs,env,type,resource))return path;
	return null;
}

// xfce_resource_lookup_all: a resource ending in '/' names a directory
export async function resourceLookupAll(fs:FileSystem,env:Env,type:'config'|'data',resource:string):Promise<string[]>{
	const directory=resource.endsWith('/');
	const found:string[]=[];
	for(const dir of resourceDirs(env,type)){
		const path=strip(dir)+'/'+resource;
		if(await exists(fs,directory?path.replace(/\/+$/,''):path,directory))found.push(path);
	}
	return found;
}

// xfce_resource_save_location: create makes the parent directory
export async function resourceSaveLocation(fs:FileSystem,env:Env,type:'config'|'data',resource:string,create:boolean):Promise<string>{
	const path=strip(resourceDirs(env,type)[0])+'/'+resource;
	if(create){
		const parent=path.slice(0,path.lastIndexOf('/'));
		try{await fs.mkdir(parent,true);}catch{/* xfce_mkdirhier failure leaves the path */}
	}
	return path;
}

async function readText(fs:FileSystem,path:string):Promise<string|null>{
	try{return new TextDecoder().decode(await fs.readFile(path));}catch{return null;}
}

// xfce_rc_simple_open (path, TRUE): NULL when the file cannot be read
export async function rcSimpleOpen(fs:FileSystem,path:string|null):Promise<XfceRc|null>{
	if(!path)return null;
	const text=await readText(fs,path);
	return text===null?null:new XfceRc(text);
}

// xfce_rc_config_open: every file of the resource merged, the save
// location last so the user values win; NULL when none can be read
export async function rcConfigOpen(fs:FileSystem,env:Env,type:'config'|'data',resource:string,readonly:boolean):Promise<{rc:XfceRc;close():Promise<void>}|null>{
	const paths=(await resourceLookupAll(fs,env,type,resource)).reverse();
	const rc=new XfceRc();
	let read=false;
	for(const path of paths){
		const text=await readText(fs,path);
		if(text===null)continue;
		read=true;
		for(const [name,entries] of new XfceRc(text).groups){
			rc.setGroup(name||null);
			for(const [key,value] of entries)rc.writeEntry(key,value);
		}
	}
	rc.setGroup(null);
	if(!read&&readonly)return null;
	return {rc,async close(){
		if(readonly)return;
		const save=await resourceSaveLocation(fs,env,type,resource,true);
		await fs.writeFileAtomic(save,new TextEncoder().encode(rc.toString()));
	}};
}

// g_find_program_in_path: a name with a slash is tested as is, otherwise
// each PATH element (empty means the current directory) in order
export async function findProgramInPath(fs:FileSystem,env:Env,program:string):Promise<string|null>{
	const executable=async(path:string)=>{
		try{const info=await fs.stat(path);return !info.directory&&info.executable!==false;}catch{return false;}
	};
	if(program.includes('/'))return await executable(program)?program:null;
	for(const dir of (env.PATH??'/bin:/usr/bin:.').split(':')){
		const path=(dir||'.')+'/'+program;
		if(await executable(path))return path;
	}
	return null;
}

// g_uri_escape_string (unescaped, NULL, allow_utf8 TRUE)
export function uriEscapeString(text:string):string{
	let out='';
	for(const c of text){
		const code=c.codePointAt(0)!;
		if(code>0x7f||/[A-Za-z0-9\-._~]/.test(c))out+=c;
		else out+='%'+code.toString(16).toUpperCase().padStart(2,'0');
	}
	return out;
}

// g_strstrip: ASCII whitespace from both ends
export const strStrip=(text:string)=>text.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g,'');

// g_get_user_special_dir (G_USER_DIRECTORY_DESKTOP): XDG_DESKTOP_DIR of
// user-dirs.dirs with $HOME expanded, otherwise $HOME/Desktop
export async function userDesktopDir(fs:FileSystem,env:Env):Promise<string>{
	const text=await readText(fs,strip(resourceDirs(env,'config')[0])+'/user-dirs.dirs');
	for(const line of text?.split('\n')??[]){
		const match=/^\s*XDG_DESKTOP_DIR\s*=\s*"([^"]*)"/.exec(line);
		if(!match)continue;
		let value=match[1];
		if(value.startsWith('$HOME'))value=strip(home(env))+value.slice(5);
		else if(!value.startsWith('/'))continue;
		return strip(value)||'/';
	}
	return strip(home(env))+'/Desktop';
}
