// GtkSourceView 4.8.4, gtksourceview/gtksourcemark.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
import {GtkTextMark} from '../../../vgtk/widgets/textBuffer';
import type {GtkSourceBuffer} from './gtksourcebuffer';

export class GtkSourceMark extends GtkTextMark{
	constructor(name:string|null,private category:string){
		super(name,true);
		if(typeof category!=='string')throw Error('Mark category required');
	}
	getCategory():string{return this.category;}
	next(category:string|null=null):GtkSourceMark|null{return (this.getBuffer() as GtkSourceBuffer|null)?.sourceMarkNext(this,category)??null;}
	prev(category:string|null=null):GtkSourceMark|null{return (this.getBuffer() as GtkSourceBuffer|null)?.sourceMarkPrev(this,category)??null;}
}
