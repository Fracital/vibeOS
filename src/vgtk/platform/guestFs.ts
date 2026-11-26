import type { FileSystem, FileInfo, FileUrl } from './types';
import { guestPath } from './choosers';
import { GuestMimeGlobs,parseMimeAliases } from './guestMime';
export type FsCall = (op:string,path:string,data?:unknown)=>Promise<unknown>;
const types:Record<string,string>={png:'image/png',svg:'image/svg+xml',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',ttf:'font/ttf',otf:'font/otf',woff2:'font/woff2',ogg:'audio/ogg',wav:'audio/wav'};
export class GuestFileSystem implements FileSystem {
	private readonly urls=new Map<string,string>();
	private readonly watches=new Set<()=>void>();
	private next=1;
	private mime?:Promise<GuestMimeGlobs>;
	constructor(private readonly call:FsCall){}
	async readFile(path:string):Promise<Uint8Array>{
		const bytes=await this.call('read',guestPath(path));
		if(!(bytes instanceof Uint8Array))throw Error('Guest FS returned non-bytes');
		return bytes;
	}
	async readDir(path:string):Promise<string[]>{return await this.call('list',guestPath(path)) as string[];}
	private async metadata(path:string,follow:boolean):Promise<FileInfo>{
		const original=guestPath(path);
		path=original;
		type Attr={size:number;mtime:number;mode:number;uid?:number;gid?:number;type?:string;atime?:number;ctime?:number;ino?:number;nlink?:number;target?:string};
		let value=await this.call('stat',path) as Attr;
		let link:Attr|undefined;
		for(let i=0;follow&&(value.mode&0o170000)===0o120000;i++){
			if(i>=40)throw Object.assign(Error('Too many symbolic links: '+original),{code:'ELOOP',path:original});
			link??=value;
			if(!value.target)throw Object.assign(Error('Unreadable symbolic link: '+path),{code:'ENOENT',path});
			path=guestPath(value.target.startsWith('/')?value.target:path.slice(0,path.lastIndexOf('/')+1)+value.target);
			value=await this.call('stat',path) as Attr;
		}
		const mode=value.mode&0o170000;
		const kind:FileInfo['kind']=mode===0o040000?'directory':mode===0o100000?'regular':mode===0o120000?'symbolic-link':mode?'special':'unknown';
		const symlink=Boolean(link)||kind==='symbolic-link';
		const name=original.split('/').at(-1)??'';
		const mimeType=kind==='directory'?'inode/directory':kind==='symbolic-link'?'inode/symlink':kind==='regular'?await this.contentType(name):undefined;
		return {size:value.size,mtime:value.mtime,directory:kind==='directory',mimeType,mode:value.mode,atime:value.atime,ctime:value.ctime,inode:value.ino,nlink:value.nlink,kind,symlink,symlinkTarget:link?.target??value.target,executable:!!(value.mode&0o111),readonly:!(value.mode&0o222),hidden:name.startsWith('.'),uid:value.uid,gid:value.gid};
	}
	private async contentType(name:string):Promise<string|undefined>{
		this.mime??=(async()=>{
			const decoder=new TextDecoder();
			const globs=decoder.decode(await this.readFile('/usr/share/mime/globs2'));
			const aliases=decoder.decode(await this.readFile('/usr/share/mime/aliases').catch(()=>new Uint8Array()));
			return new GuestMimeGlobs(globs,parseMimeAliases(aliases));
		})();
		return (await this.mime.catch(()=>undefined))?.match(name);
	}
	async stat(path:string):Promise<FileInfo>{return this.metadata(path,true);}
	async lstat(path:string):Promise<FileInfo>{return this.metadata(path,false);}
	async readlink(path:string):Promise<string>{
		const info=await this.lstat(path);
		if(!info.symlink||info.symlinkTarget===undefined)throw Object.assign(Error('Not a symbolic link: '+path),{code:'EINVAL',path});
		return info.symlinkTarget;
	}

	async writeFile(path:string,data:Uint8Array):Promise<void>{await this.call('write',guestPath(path),data);}
	async createExclusive(path:string,bytes?:Uint8Array,mode?:number):Promise<void>{await this.call('create',guestPath(path),{exclusive:true,bytes,mode});}
	async writeFileAtomic(path:string,data:Uint8Array):Promise<void>{
		path=guestPath(path);
		const tmp=path+'.vgtk-'+crypto.randomUUID()+'.new';
		try{await this.writeFile(tmp,data);await this.rename(tmp,path);}
		catch(error){await this.unlink(tmp).catch(()=>{});throw error;}
	}
	async mkdir(path:string,recursive=false):Promise<void>{
		path=guestPath(path);
		if(!recursive){
			const parent=path.slice(0,path.lastIndexOf('/'))||'/';
			if(!(await this.stat(parent)).directory)throw Error('ENOTDIR: '+parent);
		}
		await this.call('mkdir',path);
	}
	async rename(from:string,to:string):Promise<void>{await this.call('rename',guestPath(from),guestPath(to));}
	async unlink(path:string):Promise<void>{await this.call('unlink',guestPath(path));}
	async copy(from:string,to:string):Promise<void>{await this.writeFile(to,await this.readFile(from));}
	async copyNoReplace(from:string,to:string,mode?:number):Promise<void>{await this.call('copy',guestPath(from),{destination:guestPath(to),overwrite:false,mode});}
	async openUrl(path:string):Promise<FileUrl>{
		const data=await this.readFile(path);
		const url=URL.createObjectURL(new Blob([new Uint8Array(data)],{type:types[path.split('.').at(-1)?.toLowerCase()??'']??'application/octet-stream'}));
		const releaseId=String(this.next++);this.urls.set(releaseId,url);return {url,releaseId};
	}
	releaseUrl(id:string):void{const url=this.urls.get(id);if(url){URL.revokeObjectURL(url);this.urls.delete(id);}}
	watch(path:string,callback:()=>void):()=>void{
		path=guestPath(path);
		let dead=false,last:string|undefined,reading=false;
		const check=async()=>{
			if(dead||reading)return;reading=true;
			let current:string;
			try{
				const stat=await this.stat(path);
				current=JSON.stringify(stat.directory?await Promise.all((await this.readDir(path)).map(async name=>[name,await this.stat(path+'/'+name).catch(()=>null)])):stat);
			}catch(error){current=String(error);}
			finally{reading=false;}
			if(dead)return;
			const previous=last;last=current;
			if(previous!==undefined&&previous!==current)callback();
		};
		const timer=setInterval(()=>void check(),500);
		void check();
		const stop=()=>{if(dead)return;dead=true;clearInterval(timer);this.watches.delete(stop);};
		this.watches.add(stop);return stop;
	}
	dispose():void{for(const stop of this.watches)stop();for(const id of this.urls.keys())this.releaseUrl(id);}
}
