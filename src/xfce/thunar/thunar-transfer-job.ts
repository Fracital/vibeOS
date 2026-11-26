// Thunar 4.21.7 c5787ce8, thunar-transfer-job.c (copy_file and copy_node).
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Regular-file G_FILE_COPY_NOFOLLOW_SYMLINKS + no-overwrite path. Recursive
// directory/symlink transfer and overwrite/merge require actual guest APIs.
// A duplicate in its source directory gets Thunar's "(copy N)" name.
import type { FileSystem } from '../../vgtk/platform/types';
import { GioError, localLocation, queryError } from './thunar-file';
import { childPath, isExists } from './thunar-io-jobs';
import { nextNewFileNameRaw } from './thunar-util';
export type ConflictResponse='rename'|'skip'|'cancel';
export interface TransferOptions {
	signal?:AbortSignal;
	ask?:(source:string,destination:string)=>Promise<ConflictResponse>;
	onCopied?:(source:string,destination:string)=>void;
}
export async function copyInto(fs:Pick<FileSystem,'stat'|'lstat'|'readDir'|'copyNoReplace'>,sources:readonly string[],directory:string,options:TransferOptions={}):Promise<string[]>{
	if(!fs.copyNoReplace||!fs.lstat)throw new GioError('NOT_SUPPORTED','No-overwrite file copying is not supported');
	const target=localLocation(directory).path;
	if(!(await fs.stat(target)).directory)throw new GioError('NOT_DIRECTORY','Not a directory');
	const paths=[...new Set(sources.map(path=>localLocation(path).path))];
	// The current kernel primitive is regular-only; reject unsupported source
	// types before mutating anything instead of dereferencing a symbolic link.
	for(const source of paths){
		const info=await fs.lstat(source);
		if(source==='/'||info.directory||info.symlink||info.kind&&info.kind!=='regular')
			throw new GioError('NOT_SUPPORTED','Copying folders, symbolic links or special files is not supported yet');
	}
	const copied:string[]=[];
	const check=()=>{if(options.signal?.aborted)throw new GioError('CANCELLED','Operation was cancelled')};
	for(const source of paths){
		check();
		const name=source.slice(source.lastIndexOf('/')+1);
		let destination=childPath(target,name),rename=destination===source;
		const reserved=new Set<string>();
		for(;;){
			check();
			if(rename){
				const names=new Set(await fs.readDir(target));
				names.add(name);for(const n of reserved)names.add(n);
				destination=childPath(target,nextNewFileNameRaw(names,name,'copy'));
			}
			try{
				await fs.copyNoReplace(source,destination);
				copied.push(destination);options.onCopied?.(source,destination);break;
			}catch(error){
				if(!isExists(error,destination))throw queryError(error,destination);
				reserved.add(destination.slice(destination.lastIndexOf('/')+1));
				if(rename)continue;
				const choice=await options.ask?.(source,destination)??'cancel';
				check();
				if(choice==='skip')break;
				if(choice==='rename'){rename=true;continue}
				throw queryError(error,destination);
			}
		}
	}
	return copied;
}
