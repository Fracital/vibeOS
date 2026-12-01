import type { FileSystem, FileInfo, FileUrl,GuestStatFs,ExclusiveCreateOptions,CopyOptions,RenameOptions,FileMonitorEvent } from './types';
import { guestPath } from './choosers';
import { GuestMimeGlobs,parseMimeAliases } from './guestMime';
// GLib gioerror.c and gfileutils.c: preserve the kernel errno and expose
// G_IO_ERROR domain/code separately, including EXDEV for caller fallback.
export function mapGuestGioError(error:unknown):unknown{
	if(!(error instanceof Error))return error;
	const code=(error as Error&{code?:string}).code;
	const mapping:Record<string,[string,number]>={ENOENT:['NOT_FOUND',1],EEXIST:['EXISTS',2],EISDIR:['IS_DIRECTORY',3],ENOTDIR:['NOT_DIRECTORY',4],ENOTEMPTY:['NOT_EMPTY',5],ENAMETOOLONG:['FILENAME_TOO_LONG',9],ELOOP:['TOO_MANY_LINKS',11],ENOSPC:['NO_SPACE',12],EINVAL:['INVALID_ARGUMENT',13],EACCES:['PERMISSION_DENIED',14],EPERM:['PERMISSION_DENIED',14],ENOTSUP:['NOT_SUPPORTED',15],EROFS:['READ_ONLY',21]};
	const [name,value]=mapping[code??'']??['FAILED',0];
	return Object.assign(error,{gioDomain:'g-io-error-quark',gioCode:value,gioName:'G_IO_ERROR_'+name});
}
// WASI errno values, not Linux errno values, from the native guest ABI.
const wasiFileErrors:Record<number,[string,string]>={1:['E2BIG','Argument list too long'],2:['EACCES','Permission denied'],6:['EAGAIN','Resource temporarily unavailable'],8:['EBADF','Bad file descriptor'],10:['EBUSY','Resource busy'],19:['EDQUOT','Quota exceeded'],20:['EEXIST','File exists'],22:['EFBIG','File too large'],27:['EINTR','Interrupted system call'],28:['EINVAL','Invalid argument'],29:['EIO','I/O error'],31:['EISDIR','Is a directory'],32:['ELOOP','Symbolic link loop'],33:['EMFILE','No file descriptors available'],37:['ENAMETOOLONG','Filename too long'],41:['ENFILE','Too many open files in system'],48:['ENOMEM','Out of memory'],44:['ENOENT','No such file or directory'],52:['ENOSYS','Function not implemented'],51:['ENOSPC','No space left on device'],54:['ENOTDIR','Not a directory'],55:['ENOTEMPTY','Directory not empty'],58:['ENOTSUP','Not supported'],59:['ENOTTY','Not a tty'],63:['EPERM','Operation not permitted'],69:['EROFS','Read-only file system'],75:['EXDEV','Cross-device link']};
type GFileContentsFailure={phase:'create'|'chmod'|'write'|'sync'|'close'|'rename';temp:string;errno:number};
function glibFileError(path:string,result:GFileContentsFailure):Error{
	const [code,message]=wasiFileErrors[result.errno]??['E'+result.errno,'No error information'];
	const temp='“'+result.temp+'”';
	const prefixes={create:'Failed to create file '+temp+': ',chmod:'Failed to set permissions of '+temp+': ',write:'Failed to write file '+temp+': write() failed: ',sync:'Failed to write file '+temp+': fsync() failed: ',close:'',rename:'Failed to rename file '+temp+' to “'+path+'”: g_rename() failed: '};
	return Object.assign(Error(prefixes[result.phase]+message),{code,errno:result.errno});
}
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
		type Attr={size:number;mtime:number|null;mode:number;uid?:number;gid?:number;type?:string;atime?:number|null;ctime?:number|null;ino?:number;inode?:number;nlink?:number;target?:string;filesystemId?:string};
		const link=await this.fileOperation('lstat',original) as Attr;
		const symlink=(link.mode&0o170000)===0o120000;
		const value=follow&&symlink?await this.fileOperation('stat',original,{follow:true}) as Attr:link;
		const mode=value.mode&0o170000;
		const kind:FileInfo['kind']=mode===0o040000?'directory':mode===0o100000?'regular':mode===0o120000?'symbolic-link':mode?'special':'unknown';
		const name=original.split('/').at(-1)??'';
		const mimeType=kind==='directory'?'inode/directory':kind==='symbolic-link'?'inode/symlink':kind==='regular'?await this.contentType(name):undefined;
		return {size:value.size,mtime:value.mtime,directory:kind==='directory',mimeType,mode:value.mode,atime:value.atime,ctime:value.ctime,inode:value.inode??value.ino,nlink:value.nlink,filesystemId:value.filesystemId,kind,symlink,symlinkTarget:link.target,executable:!!(value.mode&0o111),readonly:!(value.mode&0o222),hidden:name.startsWith('.'),uid:value.uid,gid:value.gid};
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
	async writeFileAtomic(path:string,data:Uint8Array):Promise<void>{
		path=guestPath(path);
		const tmp=path+'.vgtk-'+crypto.randomUUID()+'.new';
		try{await this.writeFile(tmp,data);await this.rename(tmp,path);}
		catch(error){await this.unlink(tmp).catch(()=>{});throw error;}
	}
	// gfileutils.c: g_file_set_contents_full(CONSISTENT|ONLY_EXISTING).
	// The page holds the guest descriptor for the full sequence; errors
	// identify the actual failing phase and temporary filename.
	async writeGFileContents(path:string,data:Uint8Array):Promise<void>{
		path=guestPath(path);
		const failure=await this.call('g-file-contents',path,data) as GFileContentsFailure|null;
		if(failure!==null)throw glibFileError(path,failure);
	}
	async mkdir(path:string,recursive=false):Promise<void>{
		path=guestPath(path);
		if(!recursive){
			const parent=path.slice(0,path.lastIndexOf('/'))||'/';
			if(!(await this.stat(parent)).directory)throw Error('ENOTDIR: '+parent);
		}
		await this.call('mkdir',path);
	}
	async rename(from:string,to:string,options?:RenameOptions):Promise<void>{await this.fileOperation('rename',guestPath(from),options?{...options,destination:guestPath(to)}:guestPath(to));}
	async unlink(path:string):Promise<void>{await this.call('unlink',guestPath(path));}
	async create(path:string,options:ExclusiveCreateOptions):Promise<void>{await this.fileOperation('create',guestPath(path),options);}
	async copy(from:string,to:string,options?:CopyOptions):Promise<void>{if(!options){await this.writeFile(to,await this.readFile(from));return;}await this.fileOperation('copy',guestPath(from),{...options,destination:guestPath(to)});}
	async createExclusive(path:string,bytes?:Uint8Array,mode?:number):Promise<void>{await this.create(path,{exclusive:true,bytes,mode});}
	async mkdirExclusive(path:string,mode?:number):Promise<void>{await this.fileOperation('mkdir',guestPath(path),{exclusive:true,mode});}
	async symlinkExclusive(target:string,path:string):Promise<void>{await this.fileOperation('symlink',guestPath(path),{exclusive:true,target});}
	async copyNoReplace(from:string,to:string,mode?:number,noFollowSource?:boolean):Promise<void>{await this.copy(from,to,{overwrite:false,mode,noFollowSource});}
	async renameNoReplace(from:string,to:string):Promise<void>{await this.rename(from,to,{overwrite:false});}
	async statfs(path:string):Promise<GuestStatFs>{return await this.fileOperation('statfs',guestPath(path)) as GuestStatFs;}
	private async fileOperation(op:string,path:string,data?:unknown):Promise<unknown>{
		try{return await this.call(op,path,data);}catch(error){throw mapGuestGioError(error);}
	}
	async openUrl(path:string):Promise<FileUrl>{
		const data=await this.readFile(path);
		const url=URL.createObjectURL(new Blob([new Uint8Array(data)],{type:types[path.split('.').at(-1)?.toLowerCase()??'']??'application/octet-stream'}));
		const releaseId=String(this.next++);this.urls.set(releaseId,url);return {url,releaseId};
	}
	releaseUrl(id:string):void{const url=this.urls.get(id);if(url){URL.revokeObjectURL(url);this.urls.delete(id);}}
	// The shipped WASM GIO has no inotify backend: g_file_monitor_file
	// falls back to GLib 2.86 gio/gpollfilemonitor.c (5 seconds).
	// Match calc_event_type using the local-file etag (mtime) and size.
	// Replacing an existing file between polls is CHANGED, not CREATED.
	watchFile(path:string,callback:(event:FileMonitorEvent)=>void):()=>void{
		path=guestPath(path);
		let dead=false, timer:ReturnType<typeof setTimeout>|undefined;
		let last:FileInfo|null;
		const query=async()=>{try{return await this.stat(path);}catch{return null;}};
		const arm=()=>{if(!dead)timer=setTimeout(()=>void poll(),5000);};
		const poll=async()=>{
			const next=await query();
			if(dead)return;
			const event:FileMonitorEvent|undefined=last===null
				?(next===null?undefined:'created')
				:next===null?'deleted'
				:last.mtime!==next.mtime||last.size!==next.size?'changed':undefined;
			last=next;
			if(event){
				callback(event);
				if(!dead&&event!=='deleted')callback('changes-done-hint');
			}
			arm();
		};
		void query().then(info=>{last=info;arm();});
		const stop=()=>{if(dead)return;dead=true;clearTimeout(timer);this.watches.delete(stop);};
		this.watches.add(stop);return stop;
	}
	watch(path:string,callback:()=>void):()=>void{
		path=guestPath(path);
		let dead=false,last:string|undefined,reading=false;
		const check=async()=>{
			if(dead||reading)return;reading=true;
			let current:string;
			try{
				// a missing path (an XDG menu or applications directory that
				// does not exist yet) is polled with exists, which answers
				// false: a stat would reject with ENOENT every 500 ms, and the
				// one in flight when the session page goes away is reported
				// as an uncaught error on the vibeOS page
				if(await this.call('exists',path)===false)current='missing';
				else{
					const stat=await this.stat(path);
					current=JSON.stringify(stat.directory?await Promise.all((await this.readDir(path)).map(async name=>[name,await this.stat(path+'/'+name).catch(()=>null)])):stat);
				}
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
