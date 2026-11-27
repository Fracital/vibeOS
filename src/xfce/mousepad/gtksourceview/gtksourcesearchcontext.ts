// GtkSourceView 4.8.4, gtksourceview/gtksourcesearchcontext.c.
// Copyright (C) 2013-2016 Sebastien Wilmet
// SPDX-License-Identifier: LGPL-2.1-or-later
// Partial translation: settings and public search/replace APIs, found tags,
// non-overlapping occurrence scan, cancellable async navigation.
// Single-line literal searches use mark-backed dirty regions, line batches
// and high-priority visible-range scans. Multiline/hidden/regex use the
// conservative full-subject scanner. Pending:
// GRegex/PCRE partial matches and complete replacement syntax, Unicode
// casefold, GType dispatch, weak GObject refs and scheme priority handling.
// JS RegExp is a provisional subset, not GLib regex parity.
import {GObject} from '../../../vgtk/object';
import {GtkTextIter, GtkTextTag} from '../../../vgtk/widgets/textBuffer';
import {GtkSourceBuffer} from './gtksourcebuffer';
import {GtkSourceSearchSettings} from './gtksourcesearchsettings';
import {startsExtraNaturalWord,endsExtraNaturalWord} from './gtksourceiter';
import {SourceTextIter} from './textIterAdapter';
import {GtkSourceRegion} from './gtksourceregion';
import type {GtkTextMark} from '../../../vgtk/widgets/textBuffer';

interface Occurrence {start:number;end:number;captures?:RegExpExecArray}
export interface SearchResult {found:boolean;hasWrappedAround:boolean;matchStart?:GtkTextIter;matchEnd?:GtkTextIter}
interface ScanState {subject:string;offsets:number[];regex:RegExp;literal:boolean}
const escapeRegex=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const SCAN_BATCH=128;
const SCAN_BATCH_SIZE=100; // upstream line batch

export class GtkSourceSearchContext extends GObject {
	private buffer:GtkSourceBuffer|null;
	private settings:GtkSourceSearchSettings;
	private bufferHandlers:number[]=[];
	private settingsHandler:number;
	private foundTag:GtkTextTag;
	private appliedStyle:Record<string,unknown>={};
	private regex:RegExp|null=null;
	private regexError:Error|null=null;
	private occurrences:Occurrence[]=[];
	private scan:ScanState|null=null;
	private scanRegion:GtkSourceRegion|null=null;
	private highPriorityRegion:GtkSourceRegion|null=null;
	private literalRegions=false;
	private editRange:{start:GtkTextMark;end:GtkTextMark;oldEnd:number;oldCount:number}|null=null;
	private idleScan:ReturnType<typeof setTimeout>|undefined;
	private generation=0;
	private taskGeneration=0;
	private replacingAll=false;

	constructor(buffer:GtkSourceBuffer,settings:GtkSourceSearchSettings|null=null) {
		super({highlight:true,'match-style':null,'occurrences-count':0});
		this.buffer=buffer;
		this.settings=settings??new GtkSourceSearchSettings();
		this.foundTag=buffer.createTag(null);
		this.setBuffer(buffer);
		this.settingsHandler=this.settings.connect('notify',()=>this.update());
		this.connect('notify::highlight',()=>this.syncFoundTag());
		this.connect('notify::match-style',()=>this.syncFoundTag());
		this.update();
	}
	private syncFoundTag():void {
		if (!this.buffer) return;
		const style=this.getHighlight()?this.getMatchStyle():null;
		for (const key of Object.keys(this.appliedStyle)) this.foundTag.setProperty(key,undefined);
		this.appliedStyle=style??{};
		for (const [key,value] of Object.entries(this.appliedStyle)) this.foundTag.setProperty(key,value);
		this.buffer.emit('tags-changed');
	}
	private clearTask():void { this.taskGeneration++; }
	private clearSearch():void {
		if (this.idleScan!==undefined) clearTimeout(this.idleScan);
		this.idleScan=undefined;
		this.scan=null;
		this.scanRegion?.dispose();this.scanRegion=null;
		this.highPriorityRegion?.dispose();this.highPriorityRegion=null;
		this.clearEditRange();
		this.literalRegions=false;
		this.generation++;
		this.clearTask();
		this.occurrences=[];
		if (this.buffer) this.buffer.removeTag(this.foundTag,...this.buffer.getBounds());
	}
	// Use source scalar offsets rather than UTF-16 positions. Invisible text is
	// omitted from the subject as in GTK_TEXT_SEARCH_VISIBLE_ONLY.
	private makeSubject(start=0,end=this.buffer!.getCharCount()):{subject:string;offsets:number[]} {
		const b=this.buffer!;
		let subject='';
		const offsets:number[]=[];
		for (let i=start;i<end;i++) {
			const iter=b.getIterAtOffset(i);
			if (iter.getTags().some(tag=>tag.getProperty('invisible')===true)) continue;
			const ch=iter.getChar();
			for (let j=0;j<ch.length;j++) offsets.push(i);
			subject+=ch;
		}
		offsets.push(end);
		return {subject,offsets};
	}
	private basicForwardSearch(scan:ScanState):Occurrence|undefined {
		const b=this.buffer;
		if (!b) return undefined;
		let match:RegExpExecArray|null;
		while ((match=scan.regex.exec(scan.subject))!==null) {
			if (match[0]==='') {
				// G_REGEX_MATCH_NOTEMPTY; advance one Unicode scalar.
				const cp=scan.subject.codePointAt(match.index);
				if (cp===undefined) return undefined;
				scan.regex.lastIndex=match.index+(cp>0xffff?2:1);
				continue;
			}
			const start=scan.offsets[match.index];
			const last=scan.offsets[match.index+match[0].length-1];
			const end=last+1;
			if (scan.literal&&this.settings.getAtWordBoundaries()) {
				if (!startsExtraNaturalWord(new SourceTextIter(b.getIterAtOffset(start)),false)||
					!endsExtraNaturalWord(new SourceTextIter(b.getIterAtOffset(end)),false)) continue;
			}
			return {start,end,captures:scan.literal?undefined:match};
		}
		return undefined;
	}
	private smartForwardSearch(offset:number):Occurrence|undefined {
		this.finishScan();
		return this.occurrences.find(o=>o.start>=offset);
	}
	private smartBackwardSearch(offset:number):Occurrence|undefined {
		this.finishScan();
		for (let i=this.occurrences.length-1;i>=0;i--) {
			if (this.occurrences[i].end<=offset) return this.occurrences[i];
		}
		return undefined;
	}
	private hasPending():boolean{return this.scan!==null||!!this.scanRegion&&!this.scanRegion.isEmpty();}
	private addSubregionToScan(start:GtkTextIter,end:GtkTextIter):void{
		if(!this.buffer||start.equal(end))return;
		this.scanRegion??=new GtkSourceRegion(this.buffer);
		this.scanRegion.addSubregion(start,end);
		this.setProperty('occurrences-count',-1);
	}
	private getFirstSubregion(region:GtkSourceRegion|null):[GtkTextIter,GtkTextIter]|null{
		if(!region)return null;
		for(const i=region.getStartRegionIter();!i.isEnd();i.next()){
			const sr=i.getSubregion();if(!sr)break;if(!sr[0].equal(sr[1]))return sr;
		}
		return null;
	}
	private removeOccurrencesInRange(start:GtkTextIter,end:GtkTextIter):void{
		const lo=start.getOffset(),hi=end.getOffset();
		this.occurrences=this.occurrences.filter(o=>o.end<=lo||o.start>=hi);
		this.buffer!.removeTag(this.foundTag,start,end);
	}
	private scanSubregion(start:GtkTextIter,end:GtkTextIter):void{
		const b=this.buffer!;
		if(start.compare(end)>=0||!this.regex)return;
		this.removeOccurrencesInRange(start,end);
		const scan={...this.makeSubject(start.getOffset(),end.getOffset()),regex:new RegExp(this.regex.source,this.regex.flags),literal:true};
		for(let occurrence=this.basicForwardSearch(scan);occurrence;occurrence=this.basicForwardSearch(scan)){
			this.occurrences.push(occurrence);
			b.applyTag(this.foundTag,b.getIterAtOffset(occurrence.start),b.getIterAtOffset(occurrence.end));
		}
		this.occurrences.sort((a,b)=>a.start-b.start);
		this.scanRegion?.subtractSubregion(start,end);
	}
	private scanAllRegion(region:GtkSourceRegion):void{
		// Snapshot bounds before subtracting from the underlying scan region.
		for(const i=region.getStartRegionIter();!i.isEnd();i.next()){
			const sr=i.getSubregion();if(!sr)break;this.scanSubregion(...sr);
		}
	}
	private scanRegionForward():void{
		const b=this.buffer!;
		const range=this.getFirstSubregion(this.scanRegion);
		if(!range)return;
		const [start,end]=range;
		const limit=b.getIterAtLine(start.getLine()+SCAN_BATCH_SIZE);
		this.scanSubregion(start,limit.compare(end)<0?limit:end);
	}
	private completeRegionScan():void{
		if(!this.scanRegion||!this.scanRegion.isEmpty())return;
		this.scanRegion.dispose();this.scanRegion=null;
		this.setProperty('occurrences-count',this.occurrences.length);
	}
	private clearEditRange():void{
		if(this.editRange&&this.buffer){
			this.buffer.deleteMark(this.editRange.start);this.buffer.deleteMark(this.editRange.end);
		}
		this.editRange=null;
	}
	private canScanLiteralRegions():boolean{
		const b=this.buffer!,text=this.settings.getSearchText();
		return !!text&&!this.settings.getRegexEnabled()&&!/[\r\n\u2029\u2028]/.test(text)&&
			b.getText()===b.getText(b.getStartIter(),b.getEndIter(),false);
	}
	private beforeEdit(start:GtkTextIter,end:GtkTextIter):void{
		this.clearTask();
		if(!this.literalRegions||this.replacingAll||!this.buffer)return;
		const b=this.buffer;
		// Include adjacent lines, as deletion can join paragraphs and
		// word boundaries can change at the edit. Marks track the new range.
		const lo=b.getIterAtLine(Math.max(0,start.getLine()-1));
		const hi=b.getIterAtLine(end.getLine()+2);
		this.clearEditRange();
		this.editRange={start:b.createMark(null,lo,true),end:b.createMark(null,hi,false),oldEnd:hi.getOffset(),oldCount:b.getCharCount()};
		this.removeOccurrencesInRange(lo,hi);
	}
	private afterEdit():void{
		if(this.replacingAll||!this.buffer)return;
		const b=this.buffer,edit=this.editRange;
		if(!this.literalRegions||!edit||!this.canScanLiteralRegions()){this.update();return;}
		const delta=b.getCharCount()-edit.oldCount;
		for(const o of this.occurrences)if(o.start>=edit.oldEnd){o.start+=delta;o.end+=delta;}
		const start=b.getIterAtMark(edit.start),end=b.getIterAtMark(edit.end);
		this.clearEditRange();
		this.highPriorityRegion?.dispose();this.highPriorityRegion=null;
		this.addSubregionToScan(start,end);
		this.completeRegionScan();
		if(!this.hasPending())this.setProperty('occurrences-count',this.occurrences.length);
		this.installIdleScan();
	}
	private idleScanNormalSearch():void {
		if(!this.buffer)return;
		if(this.literalRegions){
			if(this.highPriorityRegion){
				this.scanAllRegion(this.highPriorityRegion);this.highPriorityRegion.dispose();this.highPriorityRegion=null;
			}else this.scanRegionForward();
			this.completeRegionScan();return;
		}
		if (!this.scan) return;
		for (let i=0;i<SCAN_BATCH;i++) {
			const occurrence=this.basicForwardSearch(this.scan);
			if (!occurrence) {
				this.scan=null;
				this.setProperty('occurrences-count',this.occurrences.length);
				return;
			}
			this.occurrences.push(occurrence);
			this.buffer.applyTag(this.foundTag,this.buffer.getIterAtOffset(occurrence.start),this.buffer.getIterAtOffset(occurrence.end));
		}
	}
	private installIdleScan():void {
		if (this.idleScan!==undefined||!this.hasPending()) return;
		const generation=this.generation;
		this.idleScan=setTimeout(()=>{
			this.idleScan=undefined;
			if (generation!==this.generation) return;
			this.idleScanNormalSearch();
			this.installIdleScan();
		},0);
	}
	private finishScan():void {
		if (this.idleScan!==undefined) clearTimeout(this.idleScan);
		this.idleScan=undefined;
		while (this.hasPending()) this.idleScanNormalSearch();
	}
	private updateRegex():void {
		const previous=this.regexError;
		this.regex=null;
		this.regexError=null;
		const text=this.settings.getSearchText();
		if (text!==null) {
			let pattern=this.settings.getRegexEnabled()?text:escapeRegex(text);
			if (this.settings.getRegexEnabled()&&this.settings.getAtWordBoundaries()) pattern='\\b'+pattern+'\\b';
			try { this.regex=new RegExp(pattern,'gmu'+(this.settings.getCaseSensitive()?'':'i')); }
			catch (error) { this.regexError=error instanceof Error?error:Error(String(error)); }
		}
		if (previous!==this.regexError) this.notify('regex-error');
	}
	private update():void {
		if (!this.buffer||this.replacingAll) return;
		this.clearSearch();
		this.updateRegex();
		if (!this.regex||this.buffer.getCharCount()===0) {
			this.setProperty('occurrences-count',0);
			return;
		}
		this.literalRegions=this.canScanLiteralRegions();
		if(this.literalRegions)this.addSubregionToScan(...this.buffer.getBounds());
		else this.scan={...this.makeSubject(),regex:this.regex,literal:!this.settings.getRegexEnabled()};
		this.setProperty('occurrences-count',-1);
		this.buffer.emit('search-start',this);
		this.installIdleScan();
	}
	private setBuffer(buffer:GtkSourceBuffer):void {
		this.bufferHandlers=[
			buffer.connect('insert-text',(_b,where:GtkTextIter)=>this.beforeEdit(where,where)),
			buffer.connect('insert-text',()=>this.afterEdit(),{after:true}),
			buffer.connect('delete-range',(_b,start:GtkTextIter,end:GtkTextIter)=>this.beforeEdit(start,end)),
			buffer.connect('delete-range',()=>this.afterEdit(),{after:true}),
			buffer.connect('apply-tag',(_b,tag:GtkTextTag)=>{if(tag!==this.foundTag&&tag.getProperty('invisible')===true)this.update();},{after:true}),
			buffer.connect('remove-tag',(_b,tag:GtkTextTag)=>{if(tag!==this.foundTag&&tag.getProperty('invisible')===true)this.update();},{after:true}),
			buffer.connect('notify::style-scheme',()=>this.syncFoundTag()),
			buffer.connect('source-buffer-disposing',()=>this.detachBuffer()),
		];
		this.syncFoundTag();
	}
	private detachBuffer():void {
		const buffer=this.buffer;
		if (!buffer) return;
		this.clearSearch();
		for (const handler of this.bufferHandlers) buffer.disconnect(handler);
		buffer.getTagTable().remove(this.foundTag);
		this.bufferHandlers=[];
		this.buffer=null;
		this.setProperty('occurrences-count',0);
	}
	override dispose():void {
		this.detachBuffer();
		this.settings.disconnect(this.settingsHandler);
		super.dispose();
	}
	getBuffer():GtkSourceBuffer|null { return this.buffer; }
	getSettings():GtkSourceSearchSettings { return this.settings; }
	getHighlight():boolean { return this.getProperty('highlight'); }
	setHighlight(value:boolean):void { this.setProperty('highlight',Boolean(value)); }
	getMatchStyle():Record<string,unknown>|null { return this.getProperty('match-style'); }
	setMatchStyle(style:Record<string,unknown>|null):void { this.setProperty('match-style',style); }
	getRegexError():Error|null { return this.regexError; }
	getOccurrencesCount():number { return this.hasPending()?-1:this.occurrences.length; }
	getOccurrencePosition(start:GtkTextIter,end:GtkTextIter):number {
		if (!this.buffer||this.hasPending()) return -1;
		return this.occurrences.findIndex(o=>o.start===start.getOffset()&&o.end===end.getOffset())+1;
	}
	private result(occurrence:Occurrence|undefined,wrapped:boolean):SearchResult {
		const b=this.buffer;
		return occurrence&&b?{found:true,hasWrappedAround:wrapped,matchStart:b.getIterAtOffset(occurrence.start),matchEnd:b.getIterAtOffset(occurrence.end)}:{found:false,hasWrappedAround:wrapped};
	}
	forward(iter:GtkTextIter):SearchResult {
		if (!this.buffer) return this.result(undefined,false);
		let occurrence=this.smartForwardSearch(iter.getOffset());
		let wrapped=false;
		if (!occurrence&&this.settings.getWrapAround()) {
			occurrence=this.smartForwardSearch(0);
			wrapped=true;
		}
		return this.result(occurrence,wrapped);
	}
	private async searchAsync(iter:GtkTextIter,forward:boolean,signal?:AbortSignal):Promise<SearchResult> {
		const generation=++this.taskGeneration;
		const offset=iter.getOffset();
		do{
			await new Promise<void>(resolve=>setTimeout(resolve,0));
			if(signal?.aborted||generation!==this.taskGeneration||!this.buffer)throw new DOMException('Search cancelled','AbortError');
			if(this.hasPending())this.idleScanNormalSearch();
		}while(this.hasPending());
		return forward?this.forward(this.buffer.getIterAtOffset(offset)):this.backward(this.buffer.getIterAtOffset(offset));
	}
	forwardAsync(iter:GtkTextIter,signal?:AbortSignal):Promise<SearchResult> { return this.searchAsync(iter,true,signal); }
	backward(iter:GtkTextIter):SearchResult {
		if (!this.buffer) return this.result(undefined,false);
		let occurrence=this.smartBackwardSearch(iter.getOffset());
		let wrapped=false;
		if (!occurrence&&this.settings.getWrapAround()) {
			occurrence=this.smartBackwardSearch(this.buffer.getCharCount());
			wrapped=true;
		}
		return this.result(occurrence,wrapped);
	}
	backwardAsync(iter:GtkTextIter,signal?:AbortSignal):Promise<SearchResult> { return this.searchAsync(iter,false,signal); }
	private regexReplace(occurrence:Occurrence,replace:string):string {
		const captures=occurrence.captures;
		if (!captures) return replace;
		// GLib's common numeric/named backreferences and escapes. Remaining
		// case conversion/control escapes are explicitly unsupported.
		return replace.replace(/\\(g<([^>]+)>|[0-9]+|[nrt\\]|.)/g,(_whole:string,escape:string,name:string|undefined)=>{
			if (name!==undefined) return /^\d+$/.test(name)?captures[Number(name)]??'':captures.groups?.[name]??'';
			if (/^\d+$/.test(escape)) return captures[Number(escape)]??'';
			switch(escape) {
				case 'n':return '\n';case 'r':return '\r';case 't':return '\t';case '\\':return '\\';
				default:throw Error('Unsupported GLib regex replacement escape: '+escape);
			}
		});
	}
	replace(matchStart:GtkTextIter,matchEnd:GtkTextIter,replace:string,replaceLength=-1):boolean {
		const buffer=this.buffer;
		if (!buffer) return false;
		const occurrence=this.smartForwardSearch(matchStart.getOffset());
		if (!occurrence||occurrence.start!==matchStart.getOffset()||occurrence.end!==matchEnd.getOffset()) return false;
		const start=buffer.getIterAtOffset(occurrence.start),end=buffer.getIterAtOffset(occurrence.end);
		const replacement=this.settings.getRegexEnabled()?this.regexReplace(occurrence,replace):replace;
		const startMark=buffer.createMark(null,start,true);
		buffer.beginUserAction();
		try {
			buffer.delete(start,end);
			buffer.insert(end,replacement,this.settings.getRegexEnabled()?-1:replaceLength);
			matchStart.revalidate(buffer.getIterAtMark(startMark).getOffset());
			matchEnd.revalidate(end.getOffset());
		} finally {
			buffer.endUserAction();
			buffer.deleteMark(startMark);
		}
		return true;
	}
	replaceAll(replace:string,replaceLength=-1):number {
		const buffer=this.buffer;
		if (!buffer) return 0;
		this.finishScan();
		const occurrences=this.occurrences.map(o=>({occurrence:o,replacement:this.settings.getRegexEnabled()?this.regexReplace(o,replace):replace}));
		const highlight=buffer.getHighlightMatchingBrackets();
		let offsetDelta=0,count=0;
		this.replacingAll=true;
		buffer.setHighlightMatchingBrackets(false);
		buffer.saveAndClearSelection();
		buffer.beginUserAction();
		try {
			for (const {occurrence,replacement} of occurrences) {
				const start=buffer.getIterAtOffset(occurrence.start+offsetDelta),end=buffer.getIterAtOffset(occurrence.end+offsetDelta);
				buffer.delete(start,end);
				buffer.insert(end,replacement,this.settings.getRegexEnabled()?-1:replaceLength);
				offsetDelta=end.getOffset()-occurrence.end;
				count++;
			}
		} finally {
			buffer.endUserAction();
			buffer.restoreSelection();
			buffer.setHighlightMatchingBrackets(highlight);
			this.replacingAll=false;
			this.update();
		}
		return count;
	}
	// Visible-range highlighting is prioritized for independent literal
	// lines. Regex/multiline/hidden text must retain ordered scan semantics.
	updateHighlight(start:GtkTextIter,end:GtkTextIter,synchronous:boolean):void{
		const b=this.buffer;
		if(!b||!this.hasPending())return;
		if(!this.literalRegions){if(synchronous)this.finishScan();else this.installIdleScan();return;}
		const lo=b.getIterAtLine(start.getLine()),hi=b.getIterAtLine(end.getLine()+1);
		const part=this.scanRegion?.intersectSubregion(lo,hi);
		if(!part)return;
		if(synchronous){this.scanAllRegion(part);part.dispose();this.completeRegionScan();}
		else{
			this.highPriorityRegion??=new GtkSourceRegion(b);
			this.highPriorityRegion.addRegion(part);part.dispose();
		}
		this.installIdleScan();
	}
}
