// Thunar 4.21.7 c5787ce8, thunar-transfer-job.c (copy_file, copy_node,
// move_file and move_file_with_rename); thunar-io-jobs.c (link_file).
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Exclusive destinations. Replace, merge, cross-filesystem move fallback,
// progress/undo, and recursive directory race safety remain pending.
// Regular copies use the kernel noFollowSource operation.
import type { FileSystem, FileInfo } from '../../vgtk/platform/types';
import { GioError, localLocation, queryError } from './thunar-file';
import { childPath, isExists, type ExclusiveTreeOperations } from './thunar-io-jobs';
import { nextNewFileNameRaw } from './thunar-util';
export type ConflictResponse='rename'|'skip'|'cancel';
export interface TransferOptions {
	signal?:AbortSignal;
	ask?:(source:string,destination:string)=>Promise<ConflictResponse>;
	onCopied?:(source:string,destination:string)=>void;
}
export type TransferFileSystem=Pick<FileSystem,'stat'|'lstat'|'readDir'|'readlink'>&ExclusiveTreeOperations&{copyNoReplace?(from:string,to:string,mode?:number,noFollowSource?:boolean):Promise<void>};
type TransferKind='copy'|'move'|'link';
interface TransferNode {source:string;info:FileInfo;children:TransferNode[];linkTarget?:string}
const symlink=(info:FileInfo)=>info.symlink===true||info.kind==='symbolic-link';
function check(options:TransferOptions):void{
	if(options.signal?.aborted)throw new GioError('CANCELLED','Operation was cancelled');
}
async function collectNode(fs:TransferFileSystem,source:string,info:FileInfo,options:TransferOptions):Promise<TransferNode>{
	check(options);
	const node:TransferNode={source,info,children:[]};
	if(symlink(info)){
		if(!fs.symlinkExclusive||(!fs.readlink&&info.symlinkTarget===undefined))
			throw new GioError('NOT_SUPPORTED','Copying symbolic links is not supported yet');
		node.linkTarget=info.symlinkTarget??await fs.readlink!(source);
	}else if(info.directory){
		if(!fs.mkdirExclusive)throw new GioError('NOT_SUPPORTED','Copying folders is not supported yet');
		for(const name of await fs.readDir(source)){
			const child=childPath(source,name);
			node.children.push(await collectNode(fs,child,await fs.lstat!(child),options));
		}
	}else if(info.kind&&info.kind!=='regular'){
		throw new GioError('NOT_SUPPORTED','Copying special files is not supported yet');
	}
	return node;
}
async function copyNode(fs:TransferFileSystem,node:TransferNode,destination:string,options:TransferOptions,rootCreated:()=>void):Promise<void>{
	check(options);
	// Verify source type again, but do not turn a link into a dereferenced
	// copy. Regular files are additionally checked atomically by the kernel.
	const current=await fs.lstat!(node.source);
	if(symlink(current)!==symlink(node.info)||current.directory!==node.info.directory||
		(node.info.filesystemId!==undefined&&current.filesystemId!==undefined&&node.info.filesystemId!==current.filesystemId)||
		(node.info.inode!==undefined&&current.inode!==undefined&&node.info.inode!==current.inode))
		throw new GioError('FAILED','Source changed during transfer');
	if(symlink(node.info)){
		await fs.symlinkExclusive!(node.linkTarget!,destination);rootCreated();
	}else if(node.info.directory){
		await fs.mkdirExclusive!(destination,node.info.mode===undefined?undefined:node.info.mode&0o777);rootCreated();
		for(const child of node.children){
			const target=childPath(destination,child.source.slice(child.source.lastIndexOf('/')+1));
			await copyNode(fs,child,target,options,()=>{});
		}
	}else{
		await fs.copyNoReplace!(node.source,destination,undefined,true);rootCreated();
	}
}
async function transferInto(fs:TransferFileSystem,sources:readonly string[],directory:string,kind:TransferKind,options:TransferOptions):Promise<string[]>{
	if(!fs.lstat||(kind==='copy'&&!fs.copyNoReplace)||(kind==='move'&&!fs.renameNoReplace)||(kind==='link'&&!fs.symlinkExclusive))
		throw new GioError('NOT_SUPPORTED','Exclusive '+kind+' is not supported yet');
	const target=localLocation(directory).path;
	if(!(await fs.stat(target)).directory)throw new GioError('NOT_DIRECTORY','Not a directory');
	const paths=[...new Set(sources.map(path=>localLocation(path).path))],nodes:TransferNode[]=[];
	// Collect source nodes before creating any targets. This also prevents
	// partial writes for unsupported node types in the selected source set.
	for(const source of paths){
		check(options);
		const info=await fs.lstat(source);
		if(source==='/')throw new GioError('NOT_SUPPORTED','The filesystem root cannot be transferred');
		if(kind!=='link'&&info.directory&&!symlink(info)){
			if(target===source||target.startsWith(source+'/'))throw new GioError('INVALID_ARGUMENT','Cannot transfer a folder into itself');
			// A target path can traverse a symlink. Compare ancestor identities
			// where provided rather than relying only on the spelling of paths.
			if(info.inode!==undefined){
				for(let p=target;;p=p.slice(0,p.lastIndexOf('/'))||'/'){
					const ancestor=await fs.stat(p);
					if(ancestor.inode===info.inode&&
						(ancestor.filesystemId===undefined||info.filesystemId===undefined||ancestor.filesystemId===info.filesystemId))
						throw new GioError('INVALID_ARGUMENT','Cannot transfer a folder into itself');
					if(p==='/')break;
				}
			}
		}
		nodes.push(kind==='copy'?await collectNode(fs,source,info,options):{source,info,children:[]});
	}
	const completed:string[]=[];
	for(const node of nodes){
		check(options);
		const source=node.source,name=source.slice(source.lastIndexOf('/')+1);
		let destination=childPath(target,name),rename=destination===source;
		if(kind==='move'&&rename)continue; // same directory cut/paste is a no-op
		const reserved=new Set<string>();
		for(;;){
			check(options);
			if(rename){
				const names=new Set(await fs.readDir(target));
				names.add(name);for(const n of reserved)names.add(n);
				destination=childPath(target,nextNewFileNameRaw(names,name,kind==='link'?'link':'copy',node.info.directory&&!symlink(node.info)));
			}
			let created=false;
			try{
				if(kind==='move')await fs.renameNoReplace!(source,destination);
				else if(kind==='link')await fs.symlinkExclusive!(source,destination);
				else await copyNode(fs,node,destination,options,()=>{created=true});
				completed.push(destination);options.onCopied?.(source,destination);break;
			}catch(error){
				// A child failure after mkdir is NOT a root name collision.
				// Never retry the whole directory or erase an existing subtree.
				if(created||!isExists(error,destination))throw queryError(error,destination);
				reserved.add(destination.slice(destination.lastIndexOf('/')+1));
				if(rename)continue;
				const choice=await options.ask?.(source,destination)??'cancel';
				check(options);
				if(choice==='skip')break;
				if(choice==='rename'){rename=true;continue}
				throw queryError(error,destination);
			}
		}
	}
	return completed;
}
export function copyInto(fs:TransferFileSystem,sources:readonly string[],directory:string,options:TransferOptions={}):Promise<string[]>{
	return transferInto(fs,sources,directory,'copy',options);
}
export function moveInto(fs:TransferFileSystem,sources:readonly string[],directory:string,options:TransferOptions={}):Promise<string[]>{
	return transferInto(fs,sources,directory,'move',options);
}
export function linkInto(fs:TransferFileSystem,sources:readonly string[],directory:string,options:TransferOptions={}):Promise<string[]>{
	return transferInto(fs,sources,directory,'link',options);
}
// thunar_io_jobs_copy_files with an explicit target per source
// (thunar_application_copy_to, FileManager.CopyTo). A target equal to its
// source gets the next "copy of" name, as thunar_transfer_job_copy_file does.
export async function copyTo(fs:TransferFileSystem,sources:readonly string[],targets:readonly string[],options:TransferOptions={}):Promise<string[]>{
	if(sources.length!==targets.length)throw new GioError('INVALID_ARGUMENT','The number of source and target filenames must be the same');
	if(!fs.lstat||!fs.copyNoReplace)throw new GioError('NOT_SUPPORTED','Exclusive copy is not supported yet');
	const pairs=sources.map((source,i)=>[localLocation(source).path,localLocation(targets[i]).path] as const);
	const nodes:TransferNode[]=[];
	for(const [source] of pairs){
		check(options);
		if(source==='/')throw new GioError('NOT_SUPPORTED','The filesystem root cannot be transferred');
		nodes.push(await collectNode(fs,source,await fs.lstat(source),options));
	}
	const completed:string[]=[];
	for(let i=0;i<pairs.length;i++){
		const [source,target]=pairs[i],node=nodes[i];
		const directory=target.slice(0,target.lastIndexOf('/'))||'/',name=target.slice(target.lastIndexOf('/')+1);
		let destination=target,rename=destination===source;
		for(;;){
			check(options);
			if(rename){
				const names=new Set(await fs.readDir(directory));names.add(name);
				destination=childPath(directory,nextNewFileNameRaw(names,name,'copy',node.info.directory&&!symlink(node.info)));
			}
			let created=false;
			try{await copyNode(fs,node,destination,options,()=>{created=true});completed.push(destination);options.onCopied?.(source,destination);break;}
			catch(error){
				if(created||!isExists(error,destination))throw queryError(error,destination);
				if(rename)continue;
				const choice=await options.ask?.(source,destination)??'cancel';
				check(options);
				if(choice==='skip')break;
				if(choice==='rename'){rename=true;continue}
				throw queryError(error,destination);
			}
		}
	}
	return completed;
}
