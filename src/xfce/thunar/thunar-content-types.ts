// GIO 2.86 gio/gcontenttype-fdo.c as Thunar 4.21.7 c5787ce8 calls it
// (g_content_type_equals, g_content_type_is_a,
// g_content_type_can_be_executable), over the guest's shared-mime-info.
// LGPL-2.1-or-later. Shared by the application (thunar_file_launch) and the
// window's properties dialog (thunar_file_can_execute).
import type { FileSystem } from '../../vgtk/platform/types';
import type { ThunarFileMetadata } from './thunar-file-metadata';

// Built-in shared-mime-info fallback subclasses for executable scripts and binaries
// when /usr/share/mime/subclasses is absent or incomplete.
const builtinSubclasses:Readonly<Record<string,readonly string[]>>={
	'application/x-shellscript':['application/x-executable','text/plain'],
	'application/javascript':['application/x-executable','text/plain'],
	'text/javascript':['application/x-executable','text/plain'],
	'application/x-perl':['application/x-executable','text/plain'],
	'application/x-ruby':['application/x-executable','text/plain'],
	'application/x-awk':['application/x-executable','text/plain'],
	'application/x-php':['text/plain'],
	'application/x-sharedlib':['application/x-executable'],
	'application/wasm':['application/x-executable'],
};

// the xdgmime subclass rules g_content_type_is_a follows
export class ThunarContentTypes {
	private parents:Map<string,string[]>|undefined;
	private readonly metadata:ThunarFileMetadata;
	private readonly services:{fs:Pick<FileSystem,'readFile'>;env:Readonly<Record<string,string>>};
	constructor(services:{fs:Pick<FileSystem,'readFile'>;env:Readonly<Record<string,string>>},metadata:ThunarFileMetadata){this.services=services;this.metadata=metadata;}
	async load():Promise<void>{
		if(this.parents)return;
		const parents=new Map<string,string[]>(),env=this.services.env;
		const home=env.HOME??'/home/user';
		const roots=[env.XDG_DATA_HOME??home+'/.local/share',...(env.XDG_DATA_DIRS??'/usr/local/share:/usr/share').split(':')].filter(root=>root.startsWith('/'));
		for(const root of roots){
			let text='';
			try{text=new TextDecoder().decode(await this.services.fs.readFile(root.replace(/\/$/,'')+'/mime/subclasses'));}catch{continue;}
			for(const line of text.split('\n')){
				const [child,parent]=line.trim().split(/\s+/);
				if(child&&parent)parents.set(child,[...(parents.get(child)??[]),parent]);
			}
		}
		this.parents=parents;
	}
	equals(a:string,b:string):boolean{return this.metadata.contentTypeEquals(a,b);}
	isA(type:string,supertype:string):boolean{
		const seen=new Set<string>(),queue=[type];
		while(queue.length){
			const current=queue.shift()!;
			if(this.equals(current,supertype))return true;
			if(seen.has(current))continue;
			seen.add(current);
			if(supertype==='text/plain'&&current.startsWith('text/'))return true;
			if(supertype==='application/octet-stream'&&!current.startsWith('inode/'))return true;
			queue.push(...(this.parents?.get(current)??[]),...(builtinSubclasses[current]??[]));
		}
		return false;
	}
	// g_content_type_can_be_executable on unix
	canBeExecutable(type:string):boolean{return this.isA(type,'application/x-executable')||this.isA(type,'text/plain');}
}
