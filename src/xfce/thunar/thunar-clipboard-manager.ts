// Thunar 4.21.7 c5787ce8, thunar-clipboard-manager.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Shared selection owner; never a local clipboard. Port-vgtk supplies the
// session clipboard service backed by guestFileOwner.
import { GioError, localLocation } from './thunar-file';
import { copyInto, moveInto, linkInto, type TransferOptions, type TransferFileSystem } from './thunar-transfer-job';
export interface FileClipboard {
	get():Promise<{paths:string[];cut:boolean;revision?:number|string}|null>;
	set(paths:readonly string[],cut:boolean):Promise<void>;
	subscribe(callback:()=>void):()=>void;
	clearIfOwned?(revision:number|string):Promise<void>;
}
export class ThunarClipboardManager {
	private clipboard:FileClipboard;
	private fs:TransferFileSystem;
	constructor(clipboard:FileClipboard,fs:TransferFileSystem){
		this.clipboard=clipboard;this.fs=fs;
	}
	async getCanPaste():Promise<boolean>{
		const entry=await this.clipboard.get();return !!entry?.paths.length&&(entry.cut?!!this.fs.renameNoReplace:!!this.fs.copyNoReplace);
	}
	async getCanPasteAsLink():Promise<boolean>{return !!this.fs.symlinkExclusive&&!!(await this.clipboard.get())?.paths.length}
	subscribe(callback:()=>void):()=>void{return this.clipboard.subscribe(callback)}
	async copyFiles(uris:readonly string[],cut=false):Promise<void>{
		const paths=[...new Set(uris.map(uri=>localLocation(uri).path))];
		if(paths.length)await this.clipboard.set(paths,cut);
	}
	async pasteFiles(directory:string,options:TransferOptions={},asLink=false):Promise<string[]>{
		const entry=await this.clipboard.get();
		if(!entry?.paths.length)throw new GioError('FAILED','There is nothing on the clipboard to paste');
		if(asLink&&!this.fs.symlinkExclusive||entry.cut&&!asLink&&!this.fs.renameNoReplace)
			throw new GioError('NOT_SUPPORTED','Exclusive file transfer is not supported yet');
		// GTK clears the current owned cut selection at dispatch time, never
		// after an asynchronous transfer (which might clear a newer selection).
		if(entry.cut&&entry.revision!==undefined)await this.clipboard.clearIfOwned?.(entry.revision);
		return asLink?linkInto(this.fs,entry.paths,directory,options):entry.cut?moveInto(this.fs,entry.paths,directory,options):copyInto(this.fs,entry.paths,directory,options);
	}
}
