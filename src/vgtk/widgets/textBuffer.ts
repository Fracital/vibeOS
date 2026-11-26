// GTK gtktextbuffer.c, gtktextiter.c, gtktextmark.c, gtktexttag.c.
// Character offsets are Unicode scalar offsets, not JS UTF-16 indexes.
// GtkTextBTree, pixbufs, child anchors and full tag editability are not ported.
import {GObject} from '../object';

export class GtkTextTag extends GObject {
	constructor(readonly name:string|null=null,properties:Record<string,unknown>={}){super(properties);}
}
export class GtkTextTagTable extends GObject {
	private readonly tags:GtkTextTag[]=[];
	add(tag:GtkTextTag):boolean{
		if(this.tags.includes(tag)||(tag.name!==null&&this.lookup(tag.name)))return false;
		this.tags.push(tag);this.emit('tag-added',tag);return true;
	}
	remove(tag:GtkTextTag):void{
		const index=this.tags.indexOf(tag);if(index<0)return;
		this.tags.splice(index,1);this.emit('tag-removed',tag);
	}
	lookup(name:string):GtkTextTag|undefined{return this.tags.find(t=>t.name===name);}
	getSize():number{return this.tags.length;}
	priority(tag:GtkTextTag):number{return this.tags.indexOf(tag);}
}
// The GTK mark segment holds a non-owning reference to its text tree.
// Keep ownership private to GtkTextBuffer; an externally retained mark
// must not keep a finalized buffer alive.
const markBuffers=new WeakMap<GtkTextMark,WeakRef<GtkTextBuffer>>();
const markBuffer=(mark:GtkTextMark):GtkTextBuffer|null=>markBuffers.get(mark)?.deref()??null;
export class GtkTextMark extends GObject {
	get deleted():boolean{return markBuffer(this)===null;}
	offset=0;
	constructor(readonly name:string|null=null,readonly leftGravity=false){super({visible:false});}
	getName():string|null{return this.name;}
	getLeftGravity():boolean{return this.leftGravity;}
	getDeleted():boolean{return this.deleted;}
	getBuffer():GtkTextBuffer|null{return markBuffer(this);}
}
/** Pango paragraph boundaries used by GtkTextBTree: CRLF is one delimiter. */
export interface TextParagraph {start:number;end:number;next:number}
export function textParagraphs(chars:readonly string[]):TextParagraph[]{
	const result:TextParagraph[]=[];
	let start=0;
	for(let i=0;i<chars.length;i++){
		const ch=chars[i];
		if(ch!=='\r'&&ch!=='\n'&&ch!=='\u2029')continue;
		const next=i+(ch==='\r'&&chars[i+1]==='\n'?2:1);
		result.push({start,end:i,next});start=next;i=next-1;
	}
	result.push({start,end:chars.length,next:chars.length});
	return result;
}
export class GtkTextIter {
	constructor(readonly buffer:GtkTextBuffer,private offset:number,private stamp=buffer.revision){}
	/** Buffer mutation revalidates only the iterators supplied to that operation. */
	check():void{if(this.stamp!==this.buffer.revision)throw Error('Invalid GtkTextIter after buffer mutation');}
	revalidate(offset:number):void{this.offset=offset;this.stamp=this.buffer.revision;}
	getBuffer():GtkTextBuffer{return this.buffer;}
	getOffset():number{this.check();return this.offset;}
	copy():GtkTextIter{return new GtkTextIter(this.buffer,this.getOffset());}
	compare(other:GtkTextIter):number{if(other.buffer!==this.buffer)throw Error('GtkTextIter buffer mismatch');return Math.sign(this.getOffset()-other.getOffset());}
	equal(other:GtkTextIter):boolean{return this.compare(other)===0;}
	getChar():string{this.check();return this.buffer.charAt(this.offset);}
	getLine():number{return this.buffer.lineForOffset(this.getOffset());}
	getLineOffset():number{return this.getOffset()-this.buffer.getIterAtLine(this.getLine()).getOffset();}
	getLineIndex():number{return new TextEncoder().encode(this.buffer.getText(this.buffer.getIterAtLine(this.getLine()),this)).length;}
	isStart():boolean{return this.getOffset()===0;}
	isEnd():boolean{return this.getOffset()===this.buffer.getCharCount();}
	forwardChar():boolean{return this.forwardChars(1);}
	backwardChar():boolean{return this.backwardChars(1);}
	forwardChars(count:number):boolean{
		this.check();const old=this.offset;this.offset=Math.max(0,Math.min(this.buffer.getCharCount(),old+Math.trunc(count)));return old!==this.offset&&this.offset<this.buffer.getCharCount();
	}
	backwardChars(count:number):boolean{
		this.check();const old=this.offset;this.offset=Math.max(0,Math.min(this.buffer.getCharCount(),old-Math.trunc(count)));return old!==this.offset&&this.offset<this.buffer.getCharCount();
	}
	getText(end:GtkTextIter):string{return this.buffer.getText(this,end);}
	getTags():GtkTextTag[]{return this.buffer.tagsAt(this);}
}
interface TagRange {tag:GtkTextTag;start:number;end:number}
export class GtkTextBuffer extends GObject {
	private text:string[]=[];
	private marks=new Set<GtkTextMark>();
	private marksDisposed=false;
	private named=new Map<string,GtkTextMark>();
	private ranges:TagRange[]=[];
	private table:GtkTextTagTable;
	private tagRemoved:number;
	private actions=0;
	private insertMark:GtkTextMark;
	private selectionMark:GtkTextMark;
	revision=0;
	constructor(properties:Record<string,unknown>={}){
		super({'modified':false,'has-selection':false,'cursor-position':0,...properties});
		this.table=(properties['tag-table'] as GtkTextTagTable|undefined)??new GtkTextTagTable();
		this.tagRemoved=this.table.connect('tag-removed',(_table,tag:GtkTextTag)=>{this.ranges=this.ranges.filter(r=>r.tag!==tag);this.emit('tags-changed');});
		this.insertMark=new GtkTextMark('insert',false);
		this.selectionMark=new GtkTextMark('selection_bound',false);
		for(const mark of [this.insertMark,this.selectionMark]){markBuffers.set(mark,new WeakRef(this));this.marks.add(mark);this.named.set(mark.name!,mark);}
		this.setDefaultHandler('changed',()=>{this.setModified(true);this.notify('text');});
		this.setDefaultHandler('mark-set',(_b,_iter,mark:GtkTextMark)=>{if(mark===this.insertMark||mark===this.selectionMark)this.updateSelection();});
		this.setDefaultHandler('insert-text',(_b,iter:GtkTextIter,text:string)=>this.realInsert(iter,text));
		this.setDefaultHandler('delete-range',(_b,start:GtkTextIter,end:GtkTextIter)=>this.realDelete(start,end));
		this.setDefaultHandler('apply-tag',(_b,tag:GtkTextTag,start:GtkTextIter,end:GtkTextIter)=>this.realTag(tag,start,end,true));
		this.setDefaultHandler('remove-tag',(_b,tag:GtkTextTag,start:GtkTextIter,end:GtkTextIter)=>this.realTag(tag,start,end,false));
		if(typeof properties.text==='string')this.setText(properties.text);
	}
	getTagTable():GtkTextTagTable{return this.table;}
	getCharCount():number{return this.text.length;}
	getLineCount():number{return textParagraphs(this.text).length;}
	charAt(offset:number):string{return this.text[offset]??'\0';}
	lineForOffset(offset:number):number{const paragraphs=textParagraphs(this.text);let line=0;while(line+1<paragraphs.length&&paragraphs[line+1].start<=offset)line++;return line;}
	getIterAtOffset(offset:number):GtkTextIter{return new GtkTextIter(this,offset<0?this.text.length:Math.min(this.text.length,Math.max(0,Math.trunc(offset))));}
	getIterAtLine(line:number):GtkTextIter{
		const paragraphs=textParagraphs(this.text);
		return this.getIterAtOffset(paragraphs[Math.max(0,Math.trunc(line))]?.start??this.text.length);
	}
	getIterAtLineOffset(line:number,offset:number):GtkTextIter{
		const paragraph=textParagraphs(this.text)[Math.max(0,Math.trunc(line))];
		return this.getIterAtOffset(paragraph?Math.min(paragraph.start+Math.max(0,offset),paragraph.end):this.text.length);
	}
	getStartIter():GtkTextIter{return this.getIterAtOffset(0);}
	getEndIter():GtkTextIter{return this.getIterAtOffset(-1);}
	getBounds():[GtkTextIter,GtkTextIter]{return [this.getStartIter(),this.getEndIter()];}
	private offset(iter:GtkTextIter):number{if(iter.buffer!==this)throw Error('GtkTextIter buffer mismatch');return iter.getOffset();}
	getText(start=this.getStartIter(),end=this.getEndIter(),includeHidden=true):string{
		const a=this.offset(start),b=this.offset(end),lo=Math.min(a,b),hi=Math.max(a,b);
		return this.text.slice(lo,hi).filter((_c,i)=>includeHidden||!this.tagsAt(this.getIterAtOffset(lo+i)).some(t=>t.getProperty('invisible')===true)).join('');
	}
	getSlice(start:GtkTextIter,end:GtkTextIter,includeHidden=true):string{return this.getText(start,end,includeHidden);}
	setText(value:string,length=-1):void{const [start,end]=this.getBounds();this.delete(start,end);this.insert(this.getStartIter(),value,length);}
	insert(iter:GtkTextIter,value:string,length=-1):void{
		this.offset(iter);
		const bytes=new TextEncoder().encode(value);
		const n=length<0?bytes.length:length;
		if(n>bytes.length)throw Error('UTF-8 length exceeds text');
		const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,n));
		if(text)this.emit('insert-text',iter,text,n);
	}
	private changed():void{this.emit('changed');this.updateSelection();}
	private realInsert(iter:GtkTextIter,value:string):void{
		const at=this.offset(iter),chars=Array.from(value),n=chars.length;
		this.text=[...this.text.slice(0,at),...chars,...this.text.slice(at)];
		for(const mark of this.marks)if(mark.offset>at||mark.offset===at&&!mark.leftGravity)mark.offset+=n;
		for(const range of this.ranges){
			// Insertion within an applied interval inherits that tag; its end
			// boundary is not extended by text inserted outside the interval.
			if(range.start>=at)range.start+=n;
			if(range.end>at)range.end+=n;
		}
		this.revision++;iter.revalidate(at+n);this.changed();
	}
	insertAtCursor(value:string,length=-1):void{this.insert(this.getIterAtMark(this.insertMark),value,length);}
	delete(start:GtkTextIter,end:GtkTextIter):void{
		const a=this.offset(start),b=this.offset(end);if(a===b)return;
		if(a>b){start.revalidate(b);end.revalidate(a);}
		this.emit('delete-range',start,end);
	}
	private realDelete(start:GtkTextIter,end:GtkTextIter):void{
		const a=this.offset(start),b=this.offset(end);
		const move=(offset:number)=>offset<=a?offset:offset>=b?offset-(b-a):a;
		this.text.splice(a,b-a);
		for(const mark of this.marks)mark.offset=move(mark.offset);
		for(const range of this.ranges){range.start=move(range.start);range.end=move(range.end);}
		this.ranges=this.ranges.filter(r=>r.start<r.end);
		this.revision++;start.revalidate(a);end.revalidate(a);this.changed();
	}
	createMark(name:string|null,iter:GtkTextIter,leftGravity=false):GtkTextMark{
		const mark=new GtkTextMark(name,leftGravity);this.addMark(mark,iter);return mark;
	}
	addMark(mark:GtkTextMark,iter:GtkTextIter):void{
		if(this.marksDisposed)throw Error('GtkTextBuffer is disposed');
		if(markBuffer(mark)!==null||mark.name!==null&&this.named.has(mark.name))throw Error('GtkTextMark already exists');
		mark.offset=this.offset(iter);markBuffers.set(mark,new WeakRef(this));this.marks.add(mark);
		if(mark.name!==null)this.named.set(mark.name,mark);
		this.emit('mark-set',iter.copy(),mark);
	}
	getMark(name:string):GtkTextMark|undefined{return this.named.get(name);}
	getInsert():GtkTextMark{return this.insertMark;}
	getSelectionBound():GtkTextMark{return this.selectionMark;}
	getIterAtMark(mark:GtkTextMark):GtkTextIter{if(!this.marks.has(mark))throw Error('GtkTextMark buffer mismatch');return this.getIterAtOffset(mark.offset);}
	moveMark(mark:GtkTextMark,iter:GtkTextIter):void{
		if(!this.marks.has(mark))throw Error('GtkTextMark buffer mismatch');
		mark.offset=this.offset(iter);this.emit('mark-set',iter.copy(),mark);this.updateSelection();
	}
	deleteMark(mark:GtkTextMark):void{
		if(!this.marks.has(mark)||mark===this.insertMark||mark===this.selectionMark)return;
		this.marks.delete(mark);if(mark.name!==null)this.named.delete(mark.name);markBuffers.delete(mark);this.emit('mark-deleted',mark);
	}
	private updateSelection():void{
		this.setProperty('cursor-position',this.insertMark.offset);
		this.setProperty('has-selection',this.insertMark.offset!==this.selectionMark.offset);
	}
	selectRange(ins:GtkTextIter,bound:GtkTextIter):void{
		this.insertMark.offset=this.offset(ins);this.selectionMark.offset=this.offset(bound);
		this.emit('mark-set',ins.copy(),this.insertMark);this.emit('mark-set',bound.copy(),this.selectionMark);this.updateSelection();
	}
	placeCursor(iter:GtkTextIter):void{this.selectRange(iter,iter);}
	getSelectionBounds():[GtkTextIter,GtkTextIter]|undefined{
		const a=this.insertMark.offset,b=this.selectionMark.offset;
		return a===b?undefined:[this.getIterAtOffset(Math.min(a,b)),this.getIterAtOffset(Math.max(a,b))];
	}
	getHasSelection():boolean{return this.insertMark.offset!==this.selectionMark.offset;}
	deleteSelection(interactive=false,defaultEditable=true):boolean{
		const selected=this.getSelectionBounds();if(!selected||interactive&&!defaultEditable)return false;
		if(interactive)this.beginUserAction();
		try{this.delete(...selected);}finally{if(interactive)this.endUserAction();}
		return true;
	}
	beginUserAction():void{if(++this.actions===1)this.emit('begin-user-action');}
	endUserAction():void{if(!this.actions)throw Error('Unbalanced GtkTextBuffer user action');if(--this.actions===0)this.emit('end-user-action');}
	getModified():boolean{return this.getProperty('modified');}
	setModified(value:boolean):void{if(value!==this.getModified()){this.setProperty('modified',value);this.emit('modified-changed');}}
	createTag(name:string|null,properties:Record<string,unknown>={}):GtkTextTag{
		const tag=new GtkTextTag(name,properties);if(!this.table.add(tag))throw Error('Duplicate GtkTextTag '+name);return tag;
	}
	applyTag(tag:GtkTextTag,start:GtkTextIter,end:GtkTextIter):void{this.emit('apply-tag',tag,start,end);}
	removeTag(tag:GtkTextTag,start:GtkTextIter,end:GtkTextIter):void{this.emit('remove-tag',tag,start,end);}
	private realTag(tag:GtkTextTag,start:GtkTextIter,end:GtkTextIter,apply:boolean):void{
		if(this.table.priority(tag)<0)throw Error('GtkTextTag is not in the tag table');
		const a=this.offset(start),b=this.offset(end),lo=Math.min(a,b),hi=Math.max(a,b);if(lo===hi)return;
		const keep:TagRange[]=[];
		for(const r of this.ranges){
			if(r.tag!==tag||r.end<=lo||r.start>=hi){keep.push(r);continue;}
			if(r.start<lo)keep.push({tag,start:r.start,end:lo});if(r.end>hi)keep.push({tag,start:hi,end:r.end});
		}
		if(apply)keep.push({tag,start:lo,end:hi});
		this.ranges=keep;this.emit('tags-changed');
	}
	tagsAt(iter:GtkTextIter):GtkTextTag[]{
		const at=this.offset(iter);return [...new Set(this.ranges.filter(r=>r.start<=at&&at<r.end).map(r=>r.tag))].sort((a,b)=>this.table.priority(a)-this.table.priority(b));
	}
	override dispose():void{
		if(this.marksDisposed)return;
		this.marksDisposed=true;
		this.table.disconnect(this.tagRemoved);
		// gtk_text_buffer_finalize releases the BTree and all mark segments.
		// Detach retained marks without emitting mark-deleted on finalization.
		for(const mark of this.marks)markBuffers.delete(mark);
		this.marks.clear();this.named.clear();super.dispose();
	}
}
