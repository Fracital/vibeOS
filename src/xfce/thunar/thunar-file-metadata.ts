// Worker adapter for GIO content types, thunar-user.c lookups and the
// thunar-icon-factory.c lookup chain. Guest shared-mime-info and passwd/group
// are authoritative. Magic sniffing, thumbnails and emblem composition pending.
import type { FileSystem, IconLookup } from '../../vgtk/platform/types';
import type { ThunarFile } from './thunar-file';
import type { FileRowMetadata } from './thunar-tree-view-model';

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
export class ThunarFileMetadata {
	private readonly fs:Pick<FileSystem,'readFile'|'readDir'> & Partial<Pick<FileSystem,'stat'>>;
	private readonly icons:IconLookup;
	private readonly home:string;
	private readonly roots:string[];
	private index?:Promise<void>;
	private globs:Glob[]=[];
	private genericIcons=new Map<string,string>();
	private namedIcons=new Map<string,string>();
	private users=new Map<number,{name:string;real:string}>();
	private groups=new Map<number,string>();
	private descriptions=new Map<string,Promise<string>>();
	constructor(fs:Pick<FileSystem,'readFile'|'readDir'> & Partial<Pick<FileSystem,'stat'>>,icons:IconLookup,env:Readonly<Record<string,string>>) {
		this.fs=fs;this.icons=icons;this.home=env.HOME??'/home/user';
		const dataHome=env.XDG_DATA_HOME??this.home+'/.local/share';
		this.roots=[dataHome,...(env.XDG_DATA_DIRS??'/usr/local/share:/usr/share').split(':')].filter(p=>p.startsWith('/')).map(p=>p.replace(/\/$/,'')+'/mime');
	}
	private async text(path:string):Promise<string> {
		try{return new TextDecoder().decode(await this.fs.readFile(path))}catch{return ''}
	}
	private async load():Promise<void> {
		if (!this.index) this.index=(async()=>{
			for (const root of this.roots) {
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
	async contentType(file:ThunarFile):Promise<string> {
		await this.load();
		const type=file.getContentType();if(type)return type;
		const mime=this.globs.find(g=>g.pattern.test(file.getBasename()))?.mime??'application/octet-stream';
		file.setContentType(mime);return mime;
	}
	private description(mime:string):Promise<string> {
		let result=this.descriptions.get(mime);
		if(!result){
			result=(async()=>{
				if(!/^[a-z0-9_.+-]+\/[a-z0-9_.+-]+$/i.test(mime))return mime;
				for(const root of this.roots){
					const xml=await this.text(root+'/'+mime+'.xml');
					const match=/<comment\s*>([^<]*)<\/comment>/.exec(xml);
					if(match)return decodeXml(match[1]);
				}
				return mime==='inode/directory'?'folder':mime==='application/octet-stream'?'unknown':mime+' type';
			})();
			this.descriptions.set(mime,result);
		}
		return result;
	}
	async icon(file:ThunarFile,size:number,scale:number):Promise<string|undefined> {
		const mime=await this.contentType(file);
		const names:string[]=[];
		const custom=file.getCustomIcon();if(custom&&!custom.includes('/'))names.push(custom);
		if(file.isHome(this.home))names.push('user-home');
		if(file.isTrash())names.push(file.getTrashItemCount()?'user-trash-full':'user-trash');
		if(file.path==='/')names.push('drive-harddisk');
		if(file.isDirectory())names.push(file.isLocal()?'folder':'folder-remote');
		const named=this.namedIcons.get(mime);if(named)names.push(named);
		names.push(mime.replace('/','-'));
		const generic=this.genericIcons.get(mime);if(generic)names.push(generic);
		names.push(mime.split('/')[0]+'-x-generic','text-x-generic');
		for(const name of new Set(names)){
			const icon=await this.icons.lookup(name,size,scale).catch(()=>undefined);
			if(icon)return icon.url;
		}
		return undefined;
	}
	async describe(file:ThunarFile,size:number,scale:number,countFolders:boolean):Promise<FileRowMetadata> {
		const mime=await this.contentType(file),info=file.getInfo();
		const user=info?.uid===undefined?undefined:this.users.get(info.uid);
		const owner=user?(user.real&&user.real!==user.name?user.real+' ('+user.name+')':user.name):undefined;
		const group=info?.gid===undefined?undefined:this.groups.get(info.gid);
		const count=countFolders&&file.isDirectory()&&file.path!==null
			?file.countFiles(this.fs):Promise.resolve(undefined);
		const [description,iconUrl,itemCount]=await Promise.all([this.description(mime),this.icon(file,size,scale),count]);
		return {description,owner,ownerName:user?.name,group,itemCount,iconUrl};
	}
}
