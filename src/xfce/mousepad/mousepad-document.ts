// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-document.c.
// SPDX-License-Identifier: GPL-2.0-or-later
// Document naming and file snapshot. Encoding dialog, autosave, printing,
// language detection and external-change notifications are not translated.
import type {MousepadFileFormat,MousepadFileVersion} from './mousepad-file';
import {MOUSEPAD_ENCODING_UTF_8} from './mousepad-encoding';
export interface DocumentState {id:number;path:string|null;basename:string;text:string;modified:boolean;revision:number;cursorOffset?:number;format:MousepadFileFormat;readOnly:boolean}
export class MousepadDocument{
	format:MousepadFileFormat={encoding:MOUSEPAD_ENCODING_UTF_8,line_ending:0,write_bom:false};
	readOnly=false;
	version:MousepadFileVersion={etag:null,exists:false};
	constructor(readonly id:number,private untitled:number,public path:string|null=null,public text='',public modified=false,public revision=0,public cursorOffset?:number){}
	getBasename():string{return this.path?.split('/').at(-1)||'Untitled '+this.untitled;}
	snapshot():DocumentState{return {id:this.id,path:this.path,basename:this.getBasename(),text:this.text,modified:this.modified,revision:this.revision,format:{...this.format},readOnly:this.readOnly,...(this.cursorOffset===undefined?{}:{cursorOffset:this.cursorOffset})};}
}
