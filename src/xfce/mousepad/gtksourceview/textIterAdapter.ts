// Temporary bridge from GtkSourceView 4.8.4 iterator operations to real vgtk
// GtkTextIter. GTK/Pango operations missing at ac2fa40 are isolated here;
// do not claim Pango or hidden-text parity. Remove as toolkit APIs land.
import {GtkTextIter} from '../../../vgtk/widgets/textBuffer';
import type {TextIter} from './gtksourceiter';

export class SourceTextIter implements TextIter {
	constructor(readonly iter: GtkTextIter) {}
	private get offset(): number { return this.iter.getOffset(); }
	private get chars(): string[] { return Array.from(this.iter.buffer.getText()); }
	private at(offset: number): SourceTextIter {
		return new SourceTextIter(this.iter.buffer.getIterAtOffset(offset));
	}
	private move(offset: number): void {
		this.iter.revalidate(offset);
	}
	copy(): SourceTextIter { return new SourceTextIter(this.iter.copy()); }
	assign(other: TextIter): void {
		if (!(other instanceof SourceTextIter)) throw Error('Expected SourceTextIter');
		this.iter.compare(other.iter);
		this.move(other.offset);
	}
	compare(other: TextIter): number {
		if (!(other instanceof SourceTextIter)) throw Error('Expected SourceTextIter');
		return this.iter.compare(other.iter);
	}
	getChar(): string { return this.iter.getChar(); }
	isStart(): boolean { return this.iter.isStart(); }
	isEnd(): boolean { return this.iter.isEnd(); }
	forwardChar(): boolean { return this.iter.forwardChar(); }
	backwardChar(): boolean { return this.iter.backwardChar(); }
	private visible(offset: number): boolean {
		const tags = this.iter.buffer.tagsAt(this.iter.buffer.getIterAtOffset(offset));
		return !tags.some(tag => tag.getProperty('invisible') === true);
	}
	private cursorBoundaries(): number[] {
		const chars = this.chars;
		const result = [0];
		let offset = 0;
		for (const {segment} of new Intl.Segmenter(undefined, {granularity:'grapheme'}).segment(chars.join(''))) {
			offset += Array.from(segment).length;
			result.push(offset);
		}
		return result;
	}
	forwardVisibleCursorPosition(): boolean {
		const next = this.cursorBoundaries().find(offset => offset > this.offset && this.visible(offset));
		this.move(next ?? this.iter.buffer.getCharCount());
		return !this.isEnd();
	}
	backwardVisibleCursorPosition(): boolean {
		const prev = this.cursorBoundaries().reverse().find(offset => offset < this.offset && this.visible(offset));
		if (prev === undefined) return false;
		this.move(prev);
		return true;
	}
	backwardCursorPosition(): boolean {
		const prev = this.cursorBoundaries().reverse().find(offset => offset < this.offset);
		if (prev === undefined) return false;
		this.move(prev);
		return true;
	}
	// Intl word segmentation is not Pango; underscores are handled separately
	// by gtksourceiter.c. This boundary fallback is deliberately isolated.
	private wordRanges(): [number,number][] {
		const ranges: [number,number][] = [];
		let start = 0;
		const text = this.chars.join('').replaceAll('_',' ');
		for (const {segment,isWordLike} of new Intl.Segmenter(undefined,{granularity:'word'}).segment(text)) {
			const end = start + Array.from(segment).length;
			if (isWordLike) ranges.push([start,end]);
			start = end;
		}
		return ranges;
	}
	startsWord(): boolean { return this.wordRanges().some(([start]) => start === this.offset); }
	endsWord(): boolean { return this.wordRanges().some(([,end]) => end === this.offset); }
	forwardVisibleWordEnd(): boolean {
		const next = this.wordRanges().find(([,end]) => end > this.offset && this.visible(end-1));
		if (!next) return false;
		this.move(next[1]);
		return !this.isEnd();
	}
	backwardVisibleWordStart(): boolean {
		const prev = this.wordRanges().reverse().find(([start]) => start < this.offset && this.visible(start));
		if (!prev) return false;
		this.move(prev[0]);
		return true;
	}
	private search(text:string, limit:TextIter|undefined, forward:boolean): {start:TextIter;end:TextIter}|undefined {
		const chars = this.chars, query = Array.from(text);
		const bound = limit instanceof SourceTextIter ? limit.offset : forward ? chars.length : 0;
		const lo = forward ? this.offset : bound;
		const hi = forward ? bound : this.offset;
		const candidates: number[] = [];
		for (let i=lo;i+query.length<=hi;i++) {
			if (query.every((ch,j) => chars[i+j]===ch && this.visible(i+j))) candidates.push(i);
		}
		const found = forward ? candidates[0] : candidates.at(-1);
		return found === undefined ? undefined : {start:this.at(found),end:this.at(found+query.length)};
	}
	forwardSearch(text:string,limit?:TextIter) { return this.search(text,limit,true); }
	backwardSearch(text:string,limit?:TextIter) { return this.search(text,limit,false); }
	private lineStarts(): number[] {
		const chars = this.chars, starts = [0];
		for (let i=0;i<chars.length;i++) {
			if (chars[i]==='\n' || chars[i]==='\r' && chars[i+1]!=='\n' || chars[i]==='\u2029') starts.push(i+1);
		}
		return starts;
	}
	getLine(): number { return this.lineStarts().filter(start => start<=this.offset).length-1; }
	setLineOffset(offset:number): void { this.move(this.lineStarts()[this.getLine()]+offset); }
	endsLine(): boolean { return this.isEnd() || /^[\r\n\u2029]$/.test(this.getChar()); }
	startsLine(): boolean { return this.lineStarts().includes(this.offset); }
	forwardToLineEnd(): void { while (!this.endsLine()) this.forwardChar(); }
	forwardToEnd(): void { this.move(this.iter.buffer.getCharCount()); }
}
