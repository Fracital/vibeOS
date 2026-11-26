// Thunar 4.21.7 c5787ce8, thunar-clipboard-manager.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Shared selection owner; never a local clipboard. Port-vgtk supplies the
// session clipboard service backed by guestFileOwner.
import type { FileSystem } from '../../vgtk/platform/types';
import { GioError, localLocation } from './thunar-file';
import { copyInto, type TransferOptions } from './thunar-transfer-job';
export interface FileClipboard {
	get():Promise<{paths:string[];cut:boolean}|null>;
	set(paths:readonly string[],cut:boolean):Promise<void>;
	subscribe(callback:()=>void):()=>void;
	clearIfOwned?():Promise<void>;
}
export class ThunarClipboardManager {
	private clipboard:FileClipboard;
	private fs:Pick<FileSystem,'stat'|'lstat'|'readDir'|'copyNoReplace'>;
	constructor(clipboard:FileClipboard,fs:Pick<FileSystem,'stat'|'lstat'|'readDir'|'copyNoReplace'>){
		this.clipboard=clipboard;this.fs=fs;
	}
	async getCanPaste():Promise<boolean>{
		const entry=await this.clipboard.get();return !!entry?.paths.length&&!entry.cut;
	}
	subscribe(callback:()=>void):()=>void{return this.clipboard.subscribe(callback)}
	async copyFiles(uris:readonly string[]):Promise<void>{
		const paths=[...new Set(uris.map(uri=>localLocation(uri).path))];
		if(paths.length)await this.clipboard.set(paths,false);
	}
	async pasteFiles(directory:string,options:TransferOptions={}):Promise<string[]>{
		const entry=await this.clipboard.get();
		if(!entry?.paths.length)throw new GioError('FAILED','There is nothing on the clipboard to paste');
		if(entry.cut)throw new GioError('NOT_SUPPORTED','Moving files without replacing existing files is not supported yet');
		return copyInto(this.fs,entry.paths,directory,options);
	}
}
