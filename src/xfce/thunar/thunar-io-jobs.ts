// Thunar 4.21.7 c5787ce8, thunar-io-jobs.c (_thunar_io_jobs_create).
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Exclusive regular-file creation through G_FILE_CREATE_NONE equivalent.
// Existing-file replacement, job history, cancellation of in-flight kernel IO
// and upstream progress/error dialogs are not yet implemented.
import type { FileSystem } from '../../vgtk/platform/types';
import { GioError, localLocation, queryError, type ThunarFile, type ThunarFileCache } from './thunar-file';

// Coordinator-approved vgtk adapter shapes, optional until port-vgtk lands them.
export interface ExclusiveTreeOperations {
	mkdirExclusive?(path:string,mode?:number):Promise<void>;
	renameNoReplace?(from:string,to:string):Promise<void>;
	symlinkExclusive?(target:string,path:string):Promise<void>;
}
export function childPath(directory:string,name:string):string{
	if(!directory.startsWith('/')||directory.includes('\0')||!name||name==='.'||name==='..'||name.includes('/')||name.includes('\0'))
		throw new GioError('INVALID_FILENAME','Invalid filename');
	return localLocation(directory+'/'+name).path;
}
export function isExists(error:unknown,path:string):boolean{
	const mapped=queryError(error,path);
	return mapped instanceof GioError&&mapped.code==='EXISTS';
}
export async function createFiles(fs:Pick<FileSystem,'createExclusive'|'readFile'>,paths:readonly string[],templatePath?:string,signal?:AbortSignal,onCreated?:(path:string)=>void):Promise<string[]>{
	if(!fs.createExclusive)throw new GioError('NOT_SUPPORTED','Exclusive file creation is not supported');
	const bytes=templatePath===undefined?undefined:await fs.readFile(templatePath);
	const created:string[]=[];
	for(const path of paths){
		if(signal?.aborted)throw new GioError('CANCELLED','Operation was cancelled');
		try{await fs.createExclusive(localLocation(path).path,bytes)}
		catch(error){throw queryError(error,path)}
		created.push(path);onCreated?.(path);
	}
	return created;
}

// _thunar_io_jobs_mkdir: no recursive mkdir or existence preflight.
// The kernel's exclusive operation is the only authority on collisions.
export async function makeDirectories(fs:ExclusiveTreeOperations,paths:readonly string[],signal?:AbortSignal,onCreated?:(path:string)=>void):Promise<string[]>{
	if(!fs.mkdirExclusive)throw new GioError('NOT_SUPPORTED','Exclusive directory creation is not supported');
	const created:string[]=[];
	for(const input of paths){
		if(signal?.aborted)throw new GioError('CANCELLED','Operation was cancelled');
		const path=localLocation(input).path;
		try{await fs.mkdirExclusive(path)}catch(error){throw queryError(error,path)}
		created.push(path);onCreated?.(path);
	}
	return created;
}

// _thunar_io_jobs_rename and _thunar_io_jobs_rename_notify.
// Job history is intentionally not recorded until the actual history owner
// exists; this is the real GIO no-replace operation and notification slice.
export async function renameFile(files:ThunarFileCache,file:ThunarFile,name:string,signal?:AbortSignal,notify?:(oldUri:string,newUri:string)=>void,updateSpecialDir?:(oldPath:string,newPath:string)=>Promise<void>):Promise<void>{
	if(signal?.aborted)throw new GioError('CANCELLED','Operation was cancelled');
	if(file.getBasename()===name)return;
	const oldUri=file.uri;
	await files.rename(file,name,true,updateSpecialDir);
	file.changed();
	notify?.(oldUri,file.uri);
}

// g_uri_escape_string (path, "/", FALSE): unreserved characters and "/"
// stay, every other UTF-8 byte is %XX with upper case hex.
export function escapeTrashPath(path:string):string{
	let out='';
	for(const byte of new TextEncoder().encode(path)){
		const c=String.fromCharCode(byte);
		out+=/[A-Za-z0-9\-._~/]/.test(c)?c:'%'+byte.toString(16).toUpperCase().padStart(2,'0');
	}
	return out;
}
// g_date_time_format (local, "%Y-%m-%dT%H:%M:%S")
function deletionDate(now:Date):string{
	const p=(n:number)=>String(n).padStart(2,'0');
	return now.getFullYear()+'-'+p(now.getMonth()+1)+'-'+p(now.getDate())+'T'+p(now.getHours())+':'+p(now.getMinutes())+':'+p(now.getSeconds());
}
export type TrashFileSystem=Pick<FileSystem,'stat'|'mkdir'|'rename'|'unlink'>&{createExclusive?:FileSystem['createExclusive'];renameNoReplace?:FileSystem['renameNoReplace']};
// GLib 2.84 g_local_file_trash for a file under the home directory: the
// home trash $XDG_DATA_HOME/Trash with info/ and files/ (0700), the first
// free "NAME" or "NAME.N" (N from 2) claimed by an exclusive .trashinfo,
// then the rename; the info file is removed again if the rename fails.
// Files outside the home directory need the per-mount .Trash-UID
// directories, which the vibeOS guest does not have: G_IO_ERROR_NOT_SUPPORTED
// as GLib reports when no trash directory can be used.
export async function trashFile(fs:TrashFileSystem,path:string,home:string,dataHome:string,now=new Date()):Promise<string>{
	const local=localLocation(path).path;
	if(local==='/'||!(local.startsWith(home.replace(/\/+$/,'')+'/')))
		throw new GioError('NOT_SUPPORTED','Unable to find or create trash directory for '+local);
	if(local.startsWith(dataHome.replace(/\/+$/,'')+'/Trash/')||local===dataHome.replace(/\/+$/,'')+'/Trash')
		throw new GioError('NOT_SUPPORTED','Unable to trash file '+local+': trashing the trash is not supported');
	if(!fs.createExclusive)throw new GioError('NOT_SUPPORTED','Exclusive file creation is not supported');
	try{await fs.stat(local)}catch(error){
		const mapped=queryError(error,local);
		if(mapped instanceof GioError)throw new GioError(mapped.code,'Error trashing file '+local+': '+mapped.message.slice(mapped.message.lastIndexOf(': ')+2));
		throw mapped;
	}
	const trash=dataHome.replace(/\/+$/,'')+'/Trash';
	for(const dir of [trash,trash+'/info',trash+'/files'])await fs.mkdir(dir,true).catch(()=>{});
	const basename=local.slice(local.lastIndexOf('/')+1);
	const data=new TextEncoder().encode('[Trash Info]\nPath='+escapeTrashPath(local)+'\nDeletionDate='+deletionDate(now)+'\n');
	// get_unique_filename: the number goes before the first dot
	const dot=basename.indexOf('.');
	for(let i=1;;i++){
		const name=i===1?basename:dot>=0?basename.slice(0,dot)+'.'+i+basename.slice(dot):basename+'.'+i;
		const info=trash+'/info/'+name+'.trashinfo';
		try{await fs.createExclusive(info,data,0o600)}
		catch(error){if(isExists(error,info)&&i<1000)continue;throw queryError(error,info)}
		const target=trash+'/files/'+name;
		try{
			if(fs.renameNoReplace)await fs.renameNoReplace(local,target);else await fs.rename(local,target);
		}catch(error){
			await fs.unlink(info).catch(()=>{});
			const mapped=queryError(error,local);
			throw new GioError(mapped instanceof GioError?mapped.code:'FAILED','Unable to trash file '+local+': '+(error instanceof Error?error.message:String(error)));
		}
		return target;
	}
}

export type UnlinkFileSystem=Pick<FileSystem,'lstat'|'readDir'|'unlink'>;
// _thunar_io_jobs_unlink: collect each tree without following symlinks
// (_tij_collect_nofollow), then delete children before their folder.
export async function unlinkFiles(fs:UnlinkFileSystem,paths:readonly string[],signal?:AbortSignal):Promise<void>{
	if(!fs.lstat)throw new GioError('NOT_SUPPORTED','Deleting files is not supported');
	const order:string[]=[];
	const collect=async(path:string)=>{
		if(signal?.aborted)throw new GioError('CANCELLED','Operation was cancelled');
		let info;
		try{info=await fs.lstat!(path)}catch(error){throw queryError(error,path)}
		if(info.directory&&!(info.symlink===true||info.kind==='symbolic-link'))
			for(const name of await fs.readDir(path))if(name!=='.'&&name!=='..')await collect(childPath(path,name));
		order.push(path);
	};
	for(const path of paths)await collect(localLocation(path).path);
	for(const path of order){
		if(signal?.aborted)throw new GioError('CANCELLED','Operation was cancelled');
		try{await fs.unlink(path)}catch(error){throw queryError(error,path)}
	}
}
