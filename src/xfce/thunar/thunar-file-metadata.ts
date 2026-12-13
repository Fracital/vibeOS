// Thunar 4.21.7 c5787ce8: thunar-file.c (info reload, icon lookup, metadata writer),
// thunar-user.c and thunar-icon-factory.c worker adapter. Guest shared-mime-info and passwd/group
// are authoritative. Magic sniffing, thumbnails, GVfs metadata writer and emblem composition wired.
import {parseMimeAliases} from '../../vgtk/platform/guestMime';
import {
	BUILTIN_MIME_ALIASES,
	BUILTIN_MIME_DESCRIPTIONS,
	lookupBuiltinMimeType,
	shouldPreferBuiltinOverGlobs2,
} from '../../vgtk/platform/mimeRegistry';
import type { FileSystem, IconLookup } from '../../vgtk/platform/types';
import {
	GVFS_META_EMBLEMS,
	gvfsMetadata,
	type GVfsMetadataStore,
} from '../../gvfs/metadata';
import { localLocation, type FileMetadataWriter, type ThunarFile } from './thunar-file';
import type { FileRowEmblem, FileRowMetadata } from './thunar-tree-view-model';
import { extractPePrimaryIconDataUrl } from '../../nt/x86hle/peIconExtractor';

export const MAX_EMBLEMS_PER_FILE = 4;

// Bridges ThunarFile.setMetadataSetting / clearMetadataSetting to gvfsd-metadata.
export function createGvfsMetadataWriter(store: Pick<GVfsMetadataStore, 'setMetadata' | 'unsetMetadata'> = gvfsMetadata): FileMetadataWriter {
	return {
		async set(uri: string, name: string, value: string | null): Promise<void> {
			const key = name.startsWith('metadata::') ? name : `metadata::${name}`;
			if (value === null || value === '') {
				store.unsetMetadata(uri, key);
				return;
			}
			if (key === GVFS_META_EMBLEMS) {
				const list = value.split(',').map((item) => item.trim()).filter(Boolean);
				if (list.length) store.setMetadata(uri, key, list);
				else store.unsetMetadata(uri, key);
				return;
			}
			store.setMetadata(uri, key, value);
		},
	};
}

export function readFileMetadataSettings(
	uri: string,
	store: Pick<GVfsMetadataStore, 'getAllMetadata'> = gvfsMetadata,
): Record<string, string> {
	const raw = store.getAllMetadata(uri);
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw)) {
		const shortKey = key.startsWith('metadata::') ? key.slice('metadata::'.length) : key;
		out[shortKey] = Array.isArray(value) ? value.join(',') : value;
	}
	return out;
}

export function getFileEmblemNames(
	file: Pick<ThunarFile, 'uri' | 'getEmblemNames'>,
	effectiveUid = 1000,
	groupIds: readonly number[] = [1000],
	store: Pick<GVfsMetadataStore, 'getMetadata'> = gvfsMetadata,
): string[] {
	const merged: string[] = [];
	const pushUnique = (name: string): void => {
		if (!name || merged.includes(name) || merged.length >= MAX_EMBLEMS_PER_FILE) return;
		merged.push(name);
	};
	for (const name of file.getEmblemNames(effectiveUid, groupIds)) pushUnique(name);
	const stored = store.getMetadata(file.uri, GVFS_META_EMBLEMS);
	if (Array.isArray(stored)) {
		for (const name of stored) pushUnique(name);
	} else if (typeof stored === 'string' && stored) {
		pushUnique(stored);
	}
	return merged;
}

// Composites up to 4 emblem icons onto a base icon in upstream Thunar corner order
// (bottom-right, bottom-left, top-right, top-left) when browser canvas APIs exist.
export async function compositeIconWithEmblems(
	baseIconUrl: string,
	emblemIconUrls: readonly string[],
	size: number,
): Promise<string | null> {
	const activeEmblems = emblemIconUrls.filter(Boolean).slice(0, MAX_EMBLEMS_PER_FILE);
	if (!baseIconUrl || activeEmblems.length === 0) return null;
	if (typeof fetch !== 'function' || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
		return null;
	}
	const dim = Math.max(16, Math.round(size));
	const emblemDim = Math.max(8, Math.min(24, Math.round(dim / 2)));
	const positions: readonly [number, number][] = [
		[dim - emblemDim, dim - emblemDim],
		[0, dim - emblemDim],
		[dim - emblemDim, 0],
		[0, 0],
	];
	const loadBitmap = async (url: string): Promise<ImageBitmap | null> => {
		try {
			const res = await fetch(url);
			if (!res.ok) return null;
			return await createImageBitmap(await res.blob());
		} catch {
			return null;
		}
	};
	const bitmaps = await Promise.all([loadBitmap(baseIconUrl), ...activeEmblems.map(loadBitmap)]);
	const base = bitmaps[0];
	if (!base) {
		for (const bmp of bitmaps) bmp?.close();
		return null;
	}
	try {
		const canvas = new OffscreenCanvas(dim, dim);
		const ctx = canvas.getContext('2d');
		if (!ctx) return null;
		ctx.drawImage(base, 0, 0, dim, dim);
		for (let i = 0; i < activeEmblems.length; i++) {
			const emblem = bitmaps[i + 1];
			if (!emblem) continue;
			const [x, y] = positions[i];
			ctx.drawImage(emblem, x, y, emblemDim, emblemDim);
		}
		const blob = await canvas.convertToBlob({ type: 'image/png' });
		if (blob.size > 0 && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
			return URL.createObjectURL(blob);
		}
		return null;
	} catch {
		return null;
	} finally {
		for (const bmp of bitmaps) bmp?.close();
	}
}

const specialDirs = [
	['DESKTOP','user-desktop'],['DOCUMENTS','folder-documents'],['DOWNLOAD','folder-download'],
	['MUSIC','folder-music'],['PICTURES','folder-pictures'],['PUBLICSHARE','folder-publicshare'],
	['TEMPLATES','folder-templates'],['VIDEOS','folder-videos'],
] as const;

// GLib's XDG user-dirs parser reads double-quoted paths, expands only the
// leading HOME token, and unescapes backslashes. Never evaluate shell code.
export function parseUserDirs(text:string, home:string):Map<string,string> {
	const paths=new Map<string,string>();
	for(const line of text.split('\n')){
		const m=/^\s*XDG_([A-Z]+)_DIR\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(line);
		if(!m)continue;
		let path=m[2];
		if(path==='$HOME'||path.startsWith('$HOME/'))path=home+path.slice(5);
		else if(!path.startsWith('/'))continue;
		path=path.replace(/\\(.)/g,'$1');
		paths.set(m[1],localLocation(path).path);
	}
	if(!paths.has('DESKTOP'))paths.set('DESKTOP',localLocation(home+'/Desktop').path);
	return paths;
}

// GKeyFile strings in the Desktop Entry group, no Exec evaluation.
export function desktopIcon(text:string):string|undefined {
	let group='';
	for(const line of text.split(/\r?\n/)){
		const header=/^\s*\[([^\]]+)\]\s*$/.exec(line);
		if(header){group=header[1];continue}
		const m=/^\s*Icon\s*=\s*(.*)$/.exec(line);
		if(group!=='Desktop Entry'||!m)continue;
		let icon=m[1].replace(/\\([sntr\\])/g,(_,c:string)=>({s:' ',n:'\n',t:'\t',r:'\r','\\':'\\'}[c]??c));
		if(!icon)return undefined;
		if(!icon.startsWith('/'))icon=icon.replace(/\.(png|xpm|svg)$/,'');
		return icon||undefined;
	}
	return undefined;
}
interface Glob { weight:number; mime:string; glob:string; pattern:RegExp }
function globPattern(glob:string,caseSensitive:boolean):RegExp {
	let pattern='^';
	for (const char of glob) {
		if (char==='*') pattern+='.*';
		else if (char==='?') pattern+='.';
		else pattern+=char.replace(/[.*+?^${}()|\[\]\\]/g,'\\$&');
	}
	return new RegExp(pattern+'$',caseSensitive?'u':'iu');
}
const decodeXml = (value:string) => value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi,(_match,key:string)=>{
	if (key.startsWith('#')) {
		const code=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10);
		return code>0&&code<=0x10ffff?String.fromCodePoint(code):'\ufffd';
	}
	return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"} as Record<string,string>)[key]??_match;
});
const SYSTEM_BIN_DIRS = ['/bin/', '/usr/bin/', '/sbin/', '/usr/sbin/', '/usr/local/bin/', '/usr/local/sbin/'] as const;
const MAX_SNIFF_BYTES = 2 * 1024 * 1024;
const fallbackDescriptions: Readonly<Record<string, string>> = BUILTIN_MIME_DESCRIPTIONS;
export function isInSystemBinDir(path: string | null): boolean {
	return path !== null && SYSTEM_BIN_DIRS.some(dir => path.startsWith(dir));
}
export function sniffMagicContentType(bytes: Uint8Array): string | null {
	if (bytes.length >= 4) {
		// ELF executable header (\x7fELF)
		if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return 'application/x-executable';
		// WebAssembly binary module (\0asm)
		if (bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) return 'application/x-executable';
		// Windows / MS-DOS MZ executable (PE/NE/LE/MZ)
		if (bytes[0] === 0x4d && bytes[1] === 0x5a) return 'application/x-ms-dos-executable';
	}
	if (bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21) {
		const limit = Math.min(bytes.length, 256);
		let end = limit;
		for (let i = 2; i < limit; i++) {
			if (bytes[i] === 0x0a || bytes[i] === 0x0d) { end = i; break; }
		}
		const line = new TextDecoder().decode(bytes.subarray(2, end)).trim();
		const tokens = line.split(/\s+/);
		let interp = tokens[0]?.split('/').pop() ?? '';
		if (interp === 'env') {
			const next = tokens.slice(1).find(token => !token.startsWith('-') && !token.includes('='));
			interp = next?.split('/').pop() ?? '';
		}
		if (/^python3(\.\d+)?$/.test(interp)) return 'text/x-python3';
		if (/^python(2(\.\d+)?)?$/.test(interp)) return 'text/x-python';
		if (/^(sh|bash|dash|dsh|ash|ksh|zsh|mksh|busybox)$/.test(interp)) return 'application/x-shellscript';
		if (/^(node|nodejs|deno|bun)$/.test(interp)) return 'application/javascript';
		if (/^perl(\d.*)?$/.test(interp)) return 'application/x-perl';
		if (/^ruby(\d.*)?$/.test(interp)) return 'application/x-ruby';
		if (/^lua(\d.*)?$/.test(interp)) return 'text/x-lua';
		if (/^(awk|gawk|mawk|nawk)$/.test(interp)) return 'application/x-awk';
		if (/^php(\d.*)?$/.test(interp)) return 'application/x-php';
		return 'application/x-shellscript';
	}
	return null;
}
function looksBinary(bytes: Uint8Array): boolean {
	const limit = Math.min(bytes.length, 512);
	for (let i = 0; i < limit; i++) {
		const b = bytes[i];
		if (b === 0x00 || b < 0x07 || (b > 0x0d && b < 0x1b) || (b > 0x1b && b < 0x20)) return true;
	}
	return false;
}
export class ThunarFileMetadata {
	private readonly fs:Pick<FileSystem,'readFile'|'readDir'> & Partial<Pick<FileSystem,'stat'>>;
	private readonly icons:IconLookup;
	private readonly home:string;
	private readonly roots:string[];
	private readonly dataDirs:string[];
	private readonly configHome:string;
	private userDirs=new Map<string,string>();
	private index?:Promise<void>;
	private globs:Glob[]=[];
	private aliases=new Map<string,string>();
	private genericIcons=new Map<string,string>();
	private namedIcons=new Map<string,string>();
	private users=new Map<number,{name:string;real:string}>();
	private groups=new Map<number,string>();
	private descriptions=new Map<string,Promise<string>>();
	private peIconCache=new Map<string,Promise<string|null>>();
	private peIconInflight=0;
	private peIconQueue:Array<()=>void>=[];
	constructor(fs:Pick<FileSystem,'readFile'|'readDir'> & Partial<Pick<FileSystem,'stat'>>,icons:IconLookup,env:Readonly<Record<string,string>>) {
		this.fs=fs;this.icons=icons;this.home=env.HOME??'/home/user';
		const dataHome=env.XDG_DATA_HOME??this.home+'/.local/share';
		this.dataDirs=(env.XDG_DATA_DIRS??'/usr/local/share:/usr/share').split(':').filter(p=>p.startsWith('/'));
		this.configHome=env.XDG_CONFIG_HOME??this.home+'/.config';
		this.roots=[dataHome,...this.dataDirs].filter(p=>p.startsWith('/')).map(p=>p.replace(/\/$/,'')+'/mime');
	}
	private async text(path:string):Promise<string> {
		try{return new TextDecoder().decode(await this.fs.readFile(path))}catch{return ''}
	}
	private async load():Promise<void> {
		if (!this.index) this.index=(async()=>{
			this.userDirs=parseUserDirs(await this.text(this.configHome+'/user-dirs.dirs'),this.home);
			for (const root of this.roots) {
				for(const [from,to] of parseMimeAliases(await this.text(root+'/aliases')))if(!this.aliases.has(from))this.aliases.set(from,to);
				for (const line of (await this.text(root+'/globs2')).split('\n')) {
					const match=/^(\d+):([^:]+):(.+?)(:cs)?$/.exec(line);
					if (!match) continue;
					try{this.globs.push({weight:Number(match[1]),mime:match[2],glob:match[3],pattern:globPattern(match[3],!!match[4])})}catch{}
				}
				for (const [file,map] of [['generic-icons',this.genericIcons],['icons',this.namedIcons]] as const) {
					for (const line of (await this.text(root+'/'+file)).split('\n')) {
						const index=line.indexOf(':'); if(index<1||line.startsWith('#'))continue;
						const key=line.slice(0,index);if(!map.has(key))map.set(key,line.slice(index+1).trim());
					}
				}
			}
			for (const [from, to] of Object.entries(BUILTIN_MIME_ALIASES)) {
				if (!this.aliases.has(from)) this.aliases.set(from, to);
			}
			this.globs.sort((a,b)=>b.weight-a.weight||b.glob.length-a.glob.length);
			for (const line of (await this.text('/etc/passwd')).split('\n')) {
				const [name,,uid,,gecos]=line.split(':');
				if(uid&&/^\d+$/.test(uid))this.users.set(Number(uid),{name,real:(gecos??'').split(',')[0].replaceAll('&',name.charAt(0).toUpperCase()+name.slice(1))});
			}
			for (const line of (await this.text('/etc/group')).split('\n')) {
				const [name,,gid]=line.split(':');if(gid&&/^\d+$/.test(gid))this.groups.set(Number(gid),name);
			}
		})();
		await this.index;
	}
	contentTypeEquals(a:string,b:string):boolean{
		const canonical=(type:string)=>{const seen=new Set<string>();while(this.aliases.has(type)&&!seen.has(type)){seen.add(type);type=this.aliases.get(type)!}return type};
		return canonical(a)===canonical(b);
	}
	async contentType(file:ThunarFile):Promise<string> {
		await this.load();
		const type=file.getContentType();if(type)return type;
		const basename=file.getBasename();
		if(shouldPreferBuiltinOverGlobs2(basename)){
			const preferred=lookupBuiltinMimeType(basename);
			if(preferred){file.setContentType(preferred);return preferred;}
		}
		const globMime=this.globs.find(g=>g.pattern.test(basename))?.mime;
		if(globMime){file.setContentType(globMime);return globMime;}
		const builtinMime=lookupBuiltinMimeType(basename);
		if(builtinMime){file.setContentType(builtinMime);return builtinMime;}
		if(file.path!==null&&file.isRegular()){
			const inBin=isInSystemBinDir(file.path);
			const execBit=file.hasExecuteBit();
			let bytes:Uint8Array|null=null;
			if(file.getSize()<=MAX_SNIFF_BYTES){
				try{bytes=await this.fs.readFile(file.path);}catch{bytes=null;}
			}
			if(bytes){
				const magic=sniffMagicContentType(bytes);
				if(magic){file.setContentType(magic);return magic;}
			}
			if(inBin){file.setContentType('application/x-executable');return 'application/x-executable';}
			if(execBit&&(file.getSize()>MAX_SNIFF_BYTES||(bytes!==null&&bytes.length>0&&looksBinary(bytes)))){
				file.setContentType('application/x-executable');return 'application/x-executable';
			}
			if(!execBit&&bytes!==null&&!looksBinary(bytes)){
				const textMime=bytes.length===0?'application/x-zerosize':'text/plain';
				file.setContentType(textMime);return textMime;
			}
		}
		file.setContentType('application/octet-stream');return 'application/octet-stream';
	}
	// g_content_type_get_description
	description(mime:string):Promise<string> {
		let result=this.descriptions.get(mime);
		if(!result){
			result=(async()=>{
				if(!/^[a-z0-9_.+-]+\/[a-z0-9_.+-]+$/i.test(mime))return mime;
				for(const root of this.roots){
					const xml=await this.text(root+'/'+mime+'.xml');
					const match=/<comment\s*>([^<]*)<\/comment>/.exec(xml);
					if(match)return decodeXml(match[1]);
				}
				return fallbackDescriptions[mime]??mime+' type';
			})();
			this.descriptions.set(mime,result);
		}
		return result;
	}
	// g_content_type_get_icon: the xdgmime icon, the type with '/' turned into
	// '-', then the generic icon or <media>-x-generic, as one GThemedIcon
	async contentTypeIconNames(mime:string):Promise<string[]> {
		await this.load();
		const names:string[]=[];
		const named=this.namedIcons.get(mime);if(named)names.push(named);
		names.push(mime.replaceAll('/','-'));
		names.push(this.genericIcons.get(mime)??mime.split('/')[0]+'-x-generic');
		return names;
	}
	getXdgName(file:ThunarFile):string|undefined {
		for(const [key] of specialDirs)if(file.path===this.userDirs.get(key))return key;
		return undefined;
	}
	async getSpecialDirs():Promise<ReadonlyMap<string,string>> { await this.load();return new Map(this.userDirs); }
	async reloadSpecialDirs():Promise<ReadonlyMap<string,string>> {
		await this.load();
		this.userDirs=parseUserDirs(await this.text(this.configHome+'/user-dirs.dirs'),this.home);
		return new Map(this.userDirs);
	}
	private async readPeIcon(path:string,size:number):Promise<string|null> {
		let pending=this.peIconCache.get(path);
		if(!pending){
			pending=(async()=>{
				if(this.peIconInflight>=6){
					await new Promise<void>(resolve=>this.peIconQueue.push(resolve));
				}
				this.peIconInflight++;
				try{
					const bytes=await this.fs.readFile(path);
					return extractPePrimaryIconDataUrl(bytes,{size:Math.max(16,Math.min(48,size))})??null;
				}catch{
					return null;
				}finally{
					this.peIconInflight--;
					const next=this.peIconQueue.shift();
					if(next)next();
				}
			})();
			this.peIconCache.set(path,pending);
		}
		return pending;
	}
	async icon(file:ThunarFile,size:number,scale:number,state:'default'|'drop'|'open'='default'):Promise<string|undefined> {
		const mime=await this.contentType(file);
		if(!file.isDirectory()&&file.path!==null){
			const lowerPath=file.path.toLowerCase();
			if(lowerPath.endsWith('.exe')||lowerPath.endsWith('.scr')){
				const fileSize=file.getSize();
				if(fileSize>64&&fileSize<=8*1024*1024){
					const dataUrl=await this.readPeIcon(file.path,size);
					if(dataUrl)return dataUrl;
				}
			}
		}
		const names:string[]=[];
		let custom=file.getCustomIcon();
		// The wasm reference has no GVfs. An executable desktop file (or one
		// in system XDG_DATA_DIRS) provides its Icon, but not a trusted Name.
		if(file.isDesktopFile()&&file.path!==null){
			const path=file.path;
			const allowed=file.getInfo()?.executable===true||this.dataDirs.some(dir=>path.startsWith(dir));
			custom=allowed?desktopIcon(await this.text(path))??null:null;
		}
		if(custom&&!custom.includes('/'))names.push(custom);
		if(file.isDirectory()){
			if(file.path==='/')names.push('drive-harddisk');
			else if(file.isHome(this.home))names.push('user-home');
			else if(file.isLocal()){
				const xdg=this.getXdgName(file);
				const special=specialDirs.find(([key])=>key===xdg);
				if(special)names.push(special[1]);
			}else if(!file.getParentLocation()){
				if(file.isTrash())names.push(file.getTrashItemCount()?'user-trash-full':'user-trash','user-trash');
				else if(file.isRecent())names.push('document-open-recent');
				else if(file.uri.startsWith('network:'))names.push('network-workgroup');
				else if(file.uri.startsWith('computer:'))names.push('computer');
			}
			names.push('folder');
		}
		const named=this.namedIcons.get(mime);if(named)names.push(named);
		names.push(mime.replace('/','-'));
		if(mime==='text/x-python3')names.push('text-x-python');
		else if(mime==='application/x-shellscript')names.push('text-x-script');
		else if(mime==='application/x-ms-dos-executable'||mime==='application/vnd.microsoft.portable-executable'||(file.path!==null&&/\.(exe|com|msi|scr)$/i.test(file.path))){
			names.push('application-x-ms-dos-executable','application-x-executable','exec','application-x-sharedlib');
		}
		const generic=this.genericIcons.get(mime);if(generic)names.push(generic);
		names.push(mime.split('/')[0]+'-x-generic','text-x-generic');
		for(const name of new Set(names)){
			const lookupName=(name==='folder'||name==='inode-directory')&&state!=='default'?(state==='drop'?'folder-drag-accept':'folder-open'):name;
			const icon=await this.icons.lookup(lookupName,size,scale).catch(()=>undefined);
			if(icon)return icon.url;
		}
		return undefined;
	}
	async resolveEmblems(file:ThunarFile,size:number,scale:number):Promise<FileRowEmblem[]> {
		const names=getFileEmblemNames(file);
		if(!names.length)return [];
		const emblemSize=Math.max(8,Math.min(24,Math.round(size/2)));
		return Promise.all(names.map(async name=>{
			const icon=await this.icons.lookup(name,emblemSize,scale).catch(()=>undefined);
			return icon?.url?{name,iconUrl:icon.url}:{name};
		}));
	}
	async describe(file:ThunarFile,size:number,scale:number,countFolders:boolean):Promise<FileRowMetadata> {
		const mime=await this.contentType(file),info=file.getInfo();
		const user=info?.uid===undefined?undefined:this.users.get(info.uid);
		const owner=user?(user.real&&user.real!==user.name?user.real+' ('+user.name+')':user.name):undefined;
		const group=info?.gid===undefined?undefined:this.groups.get(info.gid);
		const count=countFolders&&file.isDirectory()&&file.path!==null
			?file.countFiles(this.fs):Promise.resolve(undefined);
		const [rawDescription,iconUrl,itemCount,emblems]=await Promise.all([this.description(mime),this.icon(file,size,scale),count,this.resolveEmblems(file,size,scale)]);
		const description=file.getContentTypeDesc(()=>rawDescription,true)||rawDescription;
		return emblems.length?{description,owner,ownerName:user?.name,group,itemCount,iconUrl,emblems}:{description,owner,ownerName:user?.name,group,itemCount,iconUrl};
	}
}
