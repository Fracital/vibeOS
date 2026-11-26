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
