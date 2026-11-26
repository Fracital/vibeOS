// Thunar 4.21.7 c5787ce8, thunar-location-entry.c (open_or_select,
// activate, poke_file_finish). GPL-2.0-or-later; see THUNAR.LICENSE.
// Local mounted file handling; mount/device and recent-file writes need
// the upstream guest services, not synthetic URIs.
import { GioError, ThunarFileCache, type ThunarFile } from './thunar-file';
import { pokeFile, type BrowserMountOperations } from './thunar-browser';
import type { ThunarPathEntry } from './thunar-path-entry';
import type { ThunarStandardView } from './thunar-standard-view';

export async function openOrSelect(file:ThunarFile,files:ThunarFileCache,view:Pick<ThunarStandardView,'setCurrentDirectory'|'setSelectedFiles'>):Promise<void>{
	if(!file.isMounted())throw new GioError('NOT_FOUND','File does not exist');
	if(file.isDirectory()){
		await view.setCurrentDirectory(file,true);
		view.setSelectedFiles([]);
	}else{
		const parent=await files.getParent(file);
		await view.setCurrentDirectory(parent,true);
		view.setSelectedFiles([file.uri]);
	}
}
export async function activateLocation(text:string,pathEntry:ThunarPathEntry,files:ThunarFileCache,view:Pick<ThunarStandardView,'getCurrentDirectory'|'setCurrentDirectory'|'setSelectedFiles'>,mounts?:BrowserMountOperations):Promise<void>{
	const parsed=await pathEntry.parse(text,view.getCurrentDirectory()?.path??null);
	const file=await files.get(parsed.file);
	await openOrSelect((await pokeFile(files,file,mounts)).target,files,view);
}
