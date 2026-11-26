// Thunar 4.21.7 c5787ce8, thunar-application.c option_entries,
// process_filenames, process_files and process_files_finish.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Window creation/presentation, daemon and bulk renamer are host operations.
// This module does not acquire bus names or fabricate windows.
import { ThunarFileCache, GioError, type ThunarFile } from './thunar-file';
import { pokeFile, type BrowserMountOperations } from './thunar-browser';

export interface ApplicationOptions {
	bulkRename:boolean;forceNewWindow:boolean;daemon:boolean;quit:boolean;version:boolean;
	smClientId:string|null;filenames:string[];
}
export function parseApplicationOptions(argv:readonly string[]):ApplicationOptions {
	const result:ApplicationOptions={bulkRename:false,forceNewWindow:false,daemon:false,quit:false,version:false,smClientId:null,filenames:[]};
	const long:Record<string,'bulkRename'|'forceNewWindow'|'daemon'|'quit'|'version'>={'bulk-rename':'bulkRename',window:'forceNewWindow',daemon:'daemon',quit:'quit',version:'version'};
	const short:Record<string,keyof typeof long>={B:'bulk-rename',w:'window',q:'quit',V:'version'};
	let literal=false;
	for(let i=1;i<argv.length;i++){
		const arg=argv[i];
		if(literal||arg==='-'||!arg.startsWith('-')){result.filenames.push(arg);continue}
		if(arg==='--'){literal=true;continue}
		if(arg==='--sm-client-id'||arg.startsWith('--sm-client-id=')){
			if(arg.includes('='))result.smClientId=arg.slice('--sm-client-id='.length);
			else if(i+1<argv.length)result.smClientId=argv[++i];
			else throw new Error('Missing argument for --sm-client-id');
			continue;
		}
		if(arg.startsWith('--')){
			const key=Object.hasOwn(long,arg.slice(2))?long[arg.slice(2)]:undefined;
			if(!key)throw new Error('Unknown option '+arg);
			result[key]=true;
		}else{
			for(const letter of arg.slice(1)){
				const name=Object.hasOwn(short,letter)?short[letter]:undefined;
				if(!name)throw new Error('Unknown option -'+letter);
				result[long[name]]=true;
			}
		}
	}
	return result;
}
export interface ApplicationWindow {
	showAndSelectFiles(uris:readonly string[]):Promise<void>|void;
}
export interface ApplicationHost {
	openWindow(directory:ThunarFile,startupId:string|null,forceNewWindow:boolean):Promise<ApplicationWindow>;
	launchFile(file:ThunarFile,startupId:string|null):Promise<void>;
	showOpenError(fileName:string,error:unknown):Promise<void>|void;
	setDaemon(value:boolean):Promise<void>|void;
	quit():Promise<void>|void;
	bulkRename(cwd:string,filenames:readonly string[],standalone:boolean):Promise<void>;
	printVersion():Promise<void>|void;
}
export type ProcessAction='launch'|'select';
// Resolve every argument before processing any: upstream aborts the whole
// request if the first pass cannot get a ThunarFile for one of its filenames.
export async function processFilenames(files:ThunarFileCache,host:ApplicationHost,cwd:string,filenames:readonly string[],action:ProcessAction,startupId:string|null=null,forceNewWindow=false,mounts?:BrowserMountOperations):Promise<void>{
	const queue:ThunarFile[]=[];
	for(const filename of filenames){
		try{
			// GIO accepts absolute filenames and syntactically valid URIs;
			// relative names are resolved against the invoking guest cwd.
			queue.push(await files.getForUri(filename,cwd));
		}catch(error){
			await host.showOpenError(filename,error);
			const message='Failed to open "'+filename+'": '+(error instanceof Error?error.message:String(error));
			throw error instanceof GioError?new GioError(error.code,message,error.domain):new Error(message);
		}
	}
	for(const file of queue){
		let target:ThunarFile;
		try{target=(await pokeFile(files,file,mounts)).target}
		catch(error){
			if(!(error instanceof GioError&&error.code==='CANCELLED')){
				const name=file.displayName===file.getBasename()?file.displayName:file.displayName+' ('+file.getBasename()+')';
				await host.showOpenError(name,error);
			}
			return;
		}
		if(action==='launch')await host.launchFile(target,startupId);
		else if(file.isDirectory())await host.openWindow(file,startupId,forceNewWindow);
		else{
			const parent=await files.getParent(file).catch(()=>null);
			if(parent){
				const window=await host.openWindow(parent,startupId,forceNewWindow);
				await window.showAndSelectFiles([file.uri]);
			}
		}
		// Upstream invokes the next poke before clearing force_new_window.
		// Asynchronous queue dispatch consumes the override on the first item.
		forceNewWindow=false;
	}
}
export async function commandLine(files:ThunarFileCache,host:ApplicationHost,argv:readonly string[],cwd:string,mounts?:BrowserMountOperations):Promise<number>{
	try{
		const options=parseApplicationOptions(argv);
		if(options.version)await host.printVersion();
		else if(options.quit)await host.quit();
		else if(options.daemon)await host.setDaemon(true);
		else if(options.bulkRename)await host.bulkRename(cwd,options.filenames,true);
		else await processFilenames(files,host,cwd,options.filenames.length?options.filenames:['.'],'select',null,options.forceNewWindow,mounts);
		return 0;
	}catch{return 1}
}
