// GtkSourceView 4.8.4, gtksourceview/gtksourcemarkssequence.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
// GSequence/qdata replaced with stable sorted array and identity.
// No temporary text marks needed for numeric offset binary searches.
import {GObject} from '../../../vgtk/object';
import {GtkTextBuffer,GtkTextIter,GtkTextMark} from '../../../vgtk/widgets/textBuffer';

export class GtkSourceMarksSequence<T extends GtkTextMark=GtkTextMark> extends GObject{
	private seq:T[]=[];
	private buffer:GtkTextBuffer|null;
	private handlers:number[]=[];
	constructor(buffer:GtkTextBuffer){
		super();this.buffer=buffer;
		this.handlers=[
			buffer.connect('mark-set',(_b,_i,mark:T)=>this.markSetCb(mark)),
			buffer.connect('mark-deleted',(_b,mark:T)=>this.markDeletedCb(mark)),
			buffer.connect('source-buffer-disposing',()=>this.dispose()),
		];
	}
	private compareMarks(a:T,b:T):number{return this.buffer!.getIterAtMark(a).compare(this.buffer!.getIterAtMark(b));}
	private markSetCb(mark:T):void{if(this.seq.includes(mark))this.seq.sort((a,b)=>this.compareMarks(a,b));}
	private markDeletedCb(mark:T):void{this.remove(mark);}
	override dispose():void{
		if(this.buffer)for(const id of this.handlers)this.buffer.disconnect(id);
		this.buffer=null;this.seq=[];this.handlers=[];super.dispose();
	}
	isEmpty():boolean{return this.seq.length===0;}
	add(mark:T):void{
		if(this.seq.includes(mark))return;
		const iter=this.buffer!.getIterAtMark(mark);
		this.seq.splice(this.search(iter,true),0,mark);
	}
	remove(mark:T):void{const i=this.seq.indexOf(mark);if(i>=0)this.seq.splice(i,1);}
	next(mark:T):T|null{const i=this.seq.indexOf(mark);return i<0?null:this.seq[i+1]??null;}
	prev(mark:T):T|null{const i=this.seq.indexOf(mark);return i<=0?null:this.seq[i-1];}
	private search(iter:GtkTextIter,upper:boolean):number{
		if(iter.buffer!==this.buffer)throw Error('Mark sequence buffer mismatch');
		let lo=0,hi=this.seq.length;
		while(lo<hi){
			const mid=(lo+hi)>>>1,cmp=this.buffer!.getIterAtMark(this.seq[mid]).compare(iter);
			if(cmp<0||upper&&cmp===0)lo=mid+1;else hi=mid;
		}
		return lo;
	}
	forwardIter(iter:GtkTextIter):boolean{
		const i=this.search(iter,true);
		if(i===this.seq.length)return false;
		iter.revalidate(this.buffer!.getIterAtMark(this.seq[i]).getOffset());return true;
	}
	backwardIter(iter:GtkTextIter):boolean{
		const i=this.search(iter,false)-1;
		if(i<0)return false;
		iter.revalidate(this.buffer!.getIterAtMark(this.seq[i]).getOffset());return true;
	}
	getMarksInRange(a:GtkTextIter,b:GtkTextIter):T[]{
		const [start,end]=a.compare(b)<=0?[a,b]:[b,a];
		return this.seq.slice(this.search(start,false),this.search(end,true)).reverse();
	}
	getMarksAtIter(iter:GtkTextIter):T[]{return this.getMarksInRange(iter,iter);}
}
