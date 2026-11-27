// GtkSourceView 4.8.4, gtksourceview/gtksourceregion.c.
// SPDX-License-Identifier: LGPL-2.1-or-later
// GList nodes represented by array indices. WeakRef and deleted insert mark
// bridge the weak buffer pointer until vgtk exposes GObject weak notification.
import {GObject} from '../../../vgtk/object';
import {GtkTextBuffer,GtkTextIter,GtkTextMark} from '../../../vgtk/widgets/textBuffer';

interface Subregion {start:GtkTextMark;end:GtkTextMark}
export class GtkSourceRegion extends GObject{
	private readonly bufferRef:WeakRef<GtkTextBuffer>;
	private subregions:Subregion[]=[];
	private timestamp=0;
	private regionDisposed=false;
	constructor(buffer:GtkTextBuffer){super();this.bufferRef=new WeakRef(buffer);}
	private findNearestSubregion(iter:GtkTextIter,begin:number,leftmost:boolean,includeEdges:boolean):number{
		const b=this.getBuffer()!;
		let result=begin-1;
		for(let i=begin;i<this.subregions.length;i++){
			const sr=this.subregions[i],cmp=iter.compare(b.getIterAtMark(leftmost?sr.start:sr.end));
			if(!leftmost){if(cmp<0||cmp===0&&includeEdges){result=i;break;}}
			else if(cmp>0||cmp===0&&includeEdges)result=i;
			else break;
		}
		return result;
	}
	override dispose():void{
		const b=this.getBuffer();
		if(b)for(const sr of this.subregions){b.deleteMark(sr.start);b.deleteMark(sr.end);}
		this.subregions=[];this.regionDisposed=true;this.timestamp++;super.dispose();
	}
	getBuffer():GtkTextBuffer|null{
		const b=this.bufferRef.deref();
		return this.regionDisposed||!b||b.getInsert().getBuffer()!==b?null:b;
	}
	private clearZeroLengthSubregions():void{
		const b=this.getBuffer()!;
		for(let i=0;i<this.subregions.length;){
			const sr=this.subregions[i];
			if(b.getIterAtMark(sr.start).equal(b.getIterAtMark(sr.end))){
				b.deleteMark(sr.start);b.deleteMark(sr.end);this.subregions.splice(i,1);this.timestamp++;
			}else i++;
		}
	}
	addSubregion(a:GtkTextIter,z:GtkTextIter):void{
		const b=this.getBuffer();if(!b)return;
		const [start,end]=a.compare(z)<=0?[a,z]:[z,a];
		if(start.equal(end))return;
		const first=this.findNearestSubregion(start,0,false,true);
		const last=this.findNearestSubregion(end,Math.max(first,0),true,true);
		if(first<0||last<0||last===first-1){
			const sr={start:b.createMark(null,start,true),end:b.createMark(null,end,false)};
			this.subregions.splice(first<0?this.subregions.length:last<0?0:first,0,sr);
		}else{
			const sr=this.subregions[first];
			if(first!==last){
				b.deleteMark(sr.end);
				for(let i=first+1;i<last;i++){b.deleteMark(this.subregions[i].start);b.deleteMark(this.subregions[i].end);}
				const q=this.subregions[last];b.deleteMark(q.start);sr.end=q.end;
				this.subregions.splice(first+1,last-first);
			}
			if(b.getIterAtMark(sr.start).compare(start)>0)b.moveMark(sr.start,start);
			if(b.getIterAtMark(sr.end).compare(end)<0)b.moveMark(sr.end,end);
		}
		this.timestamp++;
	}
	addRegion(other:GtkSourceRegion|null):void{
		if(!other)return;
		if(this.getBuffer()!==other.getBuffer())throw Error('GtkSourceRegion buffer mismatch');
		if(!this.getBuffer()||other===this)return;
		for(const i=other.getStartRegionIter();!i.isEnd();i.next()){
			const sr=i.getSubregion();if(!sr)break;this.addSubregion(...sr);
		}
	}
	subtractSubregion(a:GtkTextIter,z:GtkTextIter):void{
		const b=this.getBuffer();if(!b)return;
		const [start,end]=a.compare(z)<=0?[a,z]:[z,a];
		const first=this.findNearestSubregion(start,0,false,false);
		const last=this.findNearestSubregion(end,Math.max(first,0),true,false);
		if(first<0||last<0||last===first-1)return;
		let startOutside=false,endOutside=false,sr=this.subregions[first];
		let lo=b.getIterAtMark(sr.start),hi=b.getIterAtMark(sr.end);
		const inRange=(x:GtkTextIter)=>x.compare(lo)>=0&&x.compare(hi)<0;
		if(inRange(start)&&!start.equal(lo)){
			if(inRange(end)){
				const q={start:b.createMark(null,end,true),end:sr.end};
				this.subregions.splice(first+1,0,q);
				sr.end=b.createMark(null,start,false);
				// Invalidate indices after split; C 4.8.4 omits the timestamp here.
				this.timestamp++;return;
			}
			b.moveMark(sr.end,start);
		}else startOutside=true;
		if(first!==last){sr=this.subregions[last];lo=b.getIterAtMark(sr.start);hi=b.getIterAtMark(sr.end);}
		if(inRange(end))b.moveMark(sr.start,end);else endOutside=true;
		for(let i=last;i>=first;i--){
			if(i===first&&!startOutside||i===last&&!endOutside)continue;
			sr=this.subregions[i];b.deleteMark(sr.start);b.deleteMark(sr.end);this.subregions.splice(i,1);
		}
		this.timestamp++;this.clearZeroLengthSubregions();
	}
	subtractRegion(other:GtkSourceRegion|null):void{
		if(!other)return;
		if(this.getBuffer()!==other.getBuffer())throw Error('GtkSourceRegion buffer mismatch');
		if(!this.getBuffer())return;
		if(other===this){const bounds=this.getBounds();if(bounds)this.subtractSubregion(...bounds);return;}
		for(const i=other.getStartRegionIter();!i.isEnd();i.next()){
			const sr=i.getSubregion();if(!sr)break;this.subtractSubregion(...sr);
		}
	}
	isEmpty():boolean{
		for(const i=this.getStartRegionIter();!i.isEnd();i.next()){
			const sr=i.getSubregion();if(!sr)return true;if(!sr[0].equal(sr[1]))return false;
		}
		return true;
	}
	getBounds():[GtkTextIter,GtkTextIter]|null{
		const b=this.getBuffer();if(!b||this.isEmpty())return null;
		return [b.getIterAtMark(this.subregions[0].start),b.getIterAtMark(this.subregions[this.subregions.length-1].end)];
	}
	intersectSubregion(a:GtkTextIter,z:GtkTextIter):GtkSourceRegion|null{
		const b=this.getBuffer();if(!b)return null;
		const [start,end]=a.compare(z)<=0?[a,z]:[z,a];
		const first=this.findNearestSubregion(start,0,false,false);
		const last=this.findNearestSubregion(end,Math.max(first,0),true,false);
		if(first<0||last<0||last===first-1)return null;
		const result=new GtkSourceRegion(b);
		for(let i=first;i<=last;i++){
			const sr=this.subregions[i],lo=b.getIterAtMark(sr.start),hi=b.getIterAtMark(sr.end);
			result.subregions.push({start:b.createMark(null,start.compare(lo)>0?start:lo,true),end:b.createMark(null,end.compare(hi)<0?end:hi,false)});
		}
		return result;
	}
	intersectRegion(other:GtkSourceRegion|null):GtkSourceRegion|null{
		if(!other)return this;
		if(this.getBuffer()!==other.getBuffer())throw Error('GtkSourceRegion buffer mismatch');
		if(!this.getBuffer())return null;
		let full:GtkSourceRegion|null=null;
		for(const i=other.getStartRegionIter();!i.isEnd();i.next()){
			const sr=i.getSubregion();if(!sr)break;
			const part=this.intersectSubregion(...sr);
			if(!full)full=part;
			else {full.addRegion(part);part?.dispose();}
		}
		return full;
	}
	getStartRegionIter():GtkSourceRegionIter{return new GtkSourceRegionIter(this,this.timestamp);}
	iteratorValid(stamp:number):boolean{return this.timestamp===stamp;}
	iteratorEnd(index:number):boolean{return index>=this.subregions.length;}
	iteratorSubregion(index:number):[GtkTextIter,GtkTextIter]|null{
		const b=this.getBuffer(),sr=this.subregions[index];
		return b&&sr?[b.getIterAtMark(sr.start),b.getIterAtMark(sr.end)]:null;
	}
	toString():string{
		const b=this.getBuffer();if(!b)return '';
		return 'Subregions:'+this.subregions.map(sr=>' '+b.getIterAtMark(sr.start).getOffset()+'-'+b.getIterAtMark(sr.end).getOffset()).join('');
	}
}
export class GtkSourceRegionIter{
	private index=0;
	constructor(private readonly region:GtkSourceRegion,private readonly stamp:number){}
	private checkIterator():boolean{return this.region.iteratorValid(this.stamp);}
	isEnd():boolean{return this.checkIterator()&&this.region.iteratorEnd(this.index);}
	next():boolean{
		if(!this.checkIterator()||this.region.iteratorEnd(this.index))return false;
		this.index++;return true;
	}
	getSubregion():[GtkTextIter,GtkTextIter]|null{return this.checkIterator()?this.region.iteratorSubregion(this.index):null;}
}
