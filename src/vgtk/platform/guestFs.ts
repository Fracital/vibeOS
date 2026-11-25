import type { FileSystem, FileInfo, FileUrl } from './types';
import { guestPath } from './choosers';
export type FsCall = (op:string,path:string,data?:unknown)=>Promise<unknown>;
const types:Record<string,string>={png:'image/png',svg:'image/svg+xml',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',ttf:'font/ttf',otf:'font/otf',woff2:'font/woff2',ogg:'audio/ogg',wav:'audio/wav'};
export class GuestFileSystem implements FileSystem {
	private readonly urls=new Map<string,string>();
	private readonly watches=new Set<()=>void>();
	private next=1;
	constructor(private readonly call:FsCall){}
	async readFile(path:string):Promise<Uint8Array>{
		const bytes=await this.call('read',guestPath(path));
		if(!(bytes instanceof Uint8Array))throw Error('Guest FS returned non-bytes');
		return bytes;
	}
	async readDir(path:string):Promise<string[]>{return await this.call('list',guestPath(path)) as string[];}
	async stat(path:string):Promise<FileInfo>{
		const value=await this.call('stat',guestPath(path)) as {size:number;mtime:number;mode:number;uid?:number;gid?:number;type?:string};
		return {size:value.size,mtime:value.mtime,directory:value.type==='dir'||(value.mode&0o170000)===0o040000,executable:!!(value.mode&0o111),readonly:!(value.mode&0o222),hidden:path.split('/').at(-1)?.startsWith('.'),uid:value.uid,gid:value.gid};
	}
	async writeFile(path:string,data:Uint8Array):Promise<void>{await this.call('write',guestPath(path),data);}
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
