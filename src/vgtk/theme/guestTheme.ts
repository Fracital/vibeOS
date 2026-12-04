// GTK named CSS providers load gtk.gresource beside the chosen stylesheet.
// A resource registry belongs to each compile, so simultaneous theme
// requests cannot accidentally resolve another theme's same resource path.
import type { FileSystem } from '../platform/types';
import { GResource } from './gresource';
import type { ThemeSource } from './engine';
const media:Record<string,string>={png:'image/png',svg:'image/svg+xml',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'};
export class GuestThemeSource implements ThemeSource {
	private urls=new Set<string>();
	private archives=new Map<string,Promise<GResource|undefined>>();
	constructor(private readonly fs:FileSystem,private readonly builtin?:GResource){}
	async exists(path:string):Promise<boolean>{
		if(path.startsWith('resource:///'))return (await this.builtin?.read(path.slice('resource://'.length)))!==undefined;
		try{return !(await this.fs.stat(path)).directory;}catch{return false;}
	}
	async readText(path:string):Promise<string>{return new TextDecoder().decode(await this.fs.readFile(path));}
	async resolveUrl(path:string):Promise<string|undefined>{
		try{return (await this.fs.openUrl(path)).url;}catch{return undefined;}
	}
	async forEntry(entry:string):Promise<ThemeSource>{
		const directory=entry.slice(0,entry.lastIndexOf('/'));
		const archivePath=directory+'/gtk.gresource';
		let archivePromise=this.archives.get(archivePath);
		if(!archivePromise){
			archivePromise=(!entry.startsWith('resource:///')?this.exists(archivePath).then(ok=>ok?this.fs.readFile(archivePath).then(b=>new GResource(b)):undefined):Promise.resolve(undefined));
			this.archives.set(archivePath,archivePromise);
		}
		const archive=await archivePromise;
		const readResource=async(path:string)=>{
			const name=path.slice('resource://'.length);
			return await archive?.read(name)??await this.builtin?.read(name);
		};
		return {
			readText:async path=>{
				if(!path.startsWith('resource:///'))return this.readText(path);
				const bytes=await readResource(path);
				if(!bytes)throw Error('Missing GTK resource '+path);
				return new TextDecoder().decode(bytes);
			},
			resolveUrl:async path=>{
				if(!path.startsWith('resource:///'))return this.resolveUrl(path);
				const bytes=await readResource(path);
				if(!bytes)return;
				const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:media[path.split('.').at(-1)?.toLowerCase()??'']??'application/octet-stream'}));
				this.urls.add(url);return url;
			},
		};
	}
	dispose():void{for(const url of this.urls)URL.revokeObjectURL(url);this.urls.clear();}
}
export function guestThemeRoots(env:Record<string,string>):string[]{
	return [...new Set([env.XDG_DATA_HOME||env.HOME+'/.local/share',...(env.XDG_DATA_DIRS||'/usr/local/share:/usr/share').split(':')].map(p=>p+'/themes'))].flatMap((p,i)=>i===0?[p,env.HOME+'/.themes']:[p]);
}
