// Thunar 4.21.7 c5787ce8, thunar-path-entry.c (parse, changed, match_func,
// common_prefix_lookup/append and match_selected), thunar-util.c expand_filename.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Worker-side path resolution, guest directory completion and icon selection.
// Search and remote VFS remain pending.
import { casefoldUnicode as casefold, normalizeUnicode } from './thunar-unicode';
import type { FileSystem } from '../../vgtk/platform/types';
import { GioError, ThunarFileCache, type FileLocation, localLocation, fileLocation, parentLocation, compareByName, type ThunarFile } from './thunar-file';

export interface ParsedPathEntry { file:FileLocation; folder:FileLocation|null }
export interface CompletionMatch { name:string; text:string; directory:boolean; displayName:string; iconUrl:string }
export interface PathEntryResult { text:string;matches:CompletionMatch[];completedText:string|null;iconUrl:string }
export async function expandFilename(text:string,workingDirectory:string|null,env:Readonly<Record<string,string>>,readUsers:()=>Promise<string>):Promise<string>{
	if(!text||text.includes('\0'))throw new GioError('INVAL','Invalid path','g-file-error-quark');
	const home=env.HOME??'/home/user';
	if(text.startsWith('~')){
		const [user,...rest]=text.slice(1).split('/');
		let replacement=home;
		if(user){
			const fields=(await readUsers()).split('\n').map(line=>line.split(':')).find(fields=>fields[0]===user);
			if(!fields?.[5])throw new GioError('INVAL','Unknown user "'+user+'"','g-file-error-quark');
			replacement=fields[5];
		}
		return replacement+(rest.length?'/'+rest.join('/'):'');
	}
	if(text.startsWith('$')){
		const [name,...rest]=text.slice(1).split('/');
		const replacement=env[name];
		if(replacement===undefined)throw new GioError('INVAL','Invalid path','g-file-error-quark');
		return replacement+(rest.length?'/'+rest.join('/'):'');
	}
	if(text.startsWith('.')&&workingDirectory){
		// The upstream routine strips the first dot and calls g_build_filename
		// with a final separator. Preserve that behavior rather than shell expansion.
		return text==='.'?workingDirectory:workingDirectory+'/'+text.slice(1).replace(/^\/+/, '')+'/';
	}
	return text;
}
export async function parsePathEntry(text:string,workingDirectory:string|null,env:Readonly<Record<string,string>>,readUsers:()=>Promise<string>):Promise<ParsedPathEntry>{
	if(/^[a-z][a-z0-9+.-]*:/i.test(text)){
		const file=fileLocation(text);
		return {file,folder:text.endsWith('/')?file:parentLocation(file)};
	}
	const expanded=await expandFilename(text,workingDirectory,env,readUsers);
	const home=env.HOME??'/home/user';
	const file=localLocation(expanded,home);
	return {file,folder:expanded.endsWith('/')?file:parentLocation(file)};
}
const matchesPrefix=(name:string,prefix:string)=>casefold(normalizeUnicode(name,'NFKD')).startsWith(casefold(normalizeUnicode(prefix,'NFKD')));
export function commonPrefix(names:readonly string[]):string|null{
	if(!names.length)return null;
	const prefix=[...names[0]];
	for(const name of names.slice(1)){
		const chars=[...name];let i=0;
		while(i<prefix.length&&i<chars.length&&prefix[i]===chars[i])i++;
		prefix.length=i;
	}
	return prefix.join('');
}
export function pathEntryText(file:ThunarFile|null):string{
	if(!file)return '';
	let text=file.path??file.uri;
	if(file.path===null)try{text=decodeURIComponent(text)}catch{}
	return file.isDirectory()&&!text.endsWith('/')?text+'/':text;
}

export class ThunarPathEntry {
	private readonly fs:Pick<FileSystem,'readFile'|'readDir'>;
	private readonly files:ThunarFileCache;
	private readonly env:Readonly<Record<string,string>>;
	private readonly icon:(file:ThunarFile|null)=>Promise<string>;
	constructor(fs:Pick<FileSystem,'readFile'|'readDir'>,files:ThunarFileCache,env:Readonly<Record<string,string>>,icon:(file:ThunarFile|null)=>Promise<string>){
		this.fs=fs;this.files=files;this.env=env;this.icon=icon;
	}
	parse(text:string,workingDirectory:string|null):Promise<ParsedPathEntry>{
		return parsePathEntry(text,workingDirectory,this.env,async()=>new TextDecoder().decode(await this.fs.readFile('/etc/passwd')));
	}
	async changed(text:string,workingDirectory:string|null):Promise<PathEntryResult>{
		const empty:PathEntryResult={text,matches:[],completedText:null,iconUrl:''};
		const parsed=await this.parse(text,workingDirectory).catch(()=>null);
		if(!parsed)return {...empty,iconUrl:await this.icon(null)};
		const [file,folder]=await Promise.all([
			this.files.get(parsed.file).catch(()=>null),
			parsed.folder?this.files.get(parsed.folder).catch(()=>null):Promise.resolve(null),
		]);
		const iconUrl=await this.icon(file??folder);
		if(!folder?.isDirectory()||folder.path===null)return {...empty,iconUrl};
		const offset=text.lastIndexOf('/')+1,part=text.slice(offset),prefix=text.slice(0,offset);
		const names=await this.fs.readDir(folder.path).catch(()=>[]);
		const entries:ThunarFile[]=[];
		// Match by normalized prefix before stat. Trailing slash hides hidden entries.
		const candidates=names.filter(name=>part?matchesPrefix(name,part):!name.startsWith('.')&&!name.endsWith('~'));
		for(let i=0;i<candidates.length;i+=16){
			const batch=await Promise.all(candidates.slice(i,i+16).map(name=>this.files.getForUri(folder.path+'/'+name).catch(()=>null)));
			for(const item of batch)if(item&&(part||!item.isHidden()))entries.push(item);
		}
		entries.sort((a,b)=>a.isDirectory()!==b.isDirectory()?a.isDirectory()?-1:1:compareByName(a,b,false,true));
		const matches=await Promise.all(entries.map(async item=>({name:item.getBasename(),displayName:item.getDisplayName(),text:prefix+item.getBasename()+(item.isDirectory()?'/':''),directory:item.isDirectory(),iconUrl:await this.icon(item).catch(()=> '')})));
		const common=part?commonPrefix(entries.filter(item=>casefold(item.getBasename()).startsWith(casefold(part))).map(item=>item.getBasename())):null;
		const append=common===null?null:common+(entries.length===1&&entries[0].isDirectory()&&entries[0]!==file?'/':'');
		const completedText=append!==null&&[...append].length>[...part].length?prefix+append:null;
		return {text,matches,completedText,iconUrl};
	}
}
