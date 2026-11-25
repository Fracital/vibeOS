// GtkSourceView 4.8.4, gtksourceview/gtksourcemark.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
// GtkTextMark.getBuffer is not yet exposed by vgtk; attach/detach via
// GtkSourceBuffer's mark-set and mark-deleted handlers.
import {GtkTextMark} from '../../../vgtk/widgets/textBuffer';
import type {GtkSourceBuffer} from './gtksourcebuffer';

export class GtkSourceMark extends GtkTextMark{
	private sourceBuffer:GtkSourceBuffer|null=null;
	constructor(name:string|null,private category:string){
		super(name,true);
		if(typeof category!=='string')throw Error('Mark category required');
	}
	getCategory():string{return this.category;}
	getBuffer():GtkSourceBuffer|null{return this.getDeleted()?null:this.sourceBuffer;}
	setSourceBuffer(buffer:GtkSourceBuffer|null):void{this.sourceBuffer=buffer;}
	next(category:string|null=null):GtkSourceMark|null{return this.getBuffer()?.sourceMarkNext(this,category)??null;}
	prev(category:string|null=null):GtkSourceMark|null{return this.getBuffer()?.sourceMarkPrev(this,category)??null;}
}
